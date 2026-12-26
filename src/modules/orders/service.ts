import { withTx } from '../../db/transaction.js';
import { AppError } from '../../errors.js';
import { hashRequest } from '../../utils/crypto.js';
import { TokenPayload } from '../../utils/jwt.js';
import {
  cacheRiderActiveOrder,
  publishOrderEvent,
  removeRiderActiveOrder,
} from '../tracking/publisher.js';
import { OrderRepository, OrderRow, orderRepository } from './repository.js';
import {
  requiresSucceededPayment,
  validateTransition,
} from './stateMachine.js';
import {
  IdempotencyKeyHeaderSchema,
  OrderDetailResponse,
  OrderIdParamSchema,
  OrderStatus,
  OrderSummaryResponse,
  TransitionOrderStatusSchema,
  parseCreateOrderInput,
} from './types.js';

export interface CreateOrderResult {
  status: number;
  body: OrderSummaryResponse;
  replayed: boolean;
}

export interface TransitionOrderResult {
  id: string;
  status: OrderStatus;
}

function isOrderParticipant(order: OrderRow, user: TokenPayload): boolean {
  if (user.role === 'admin') {
    return true;
  }
  return (
    order.customer_id === user.sub ||
    order.restaurant_id === user.sub ||
    order.assigned_rider_id === user.sub
  );
}

function assertActorCanTransition(
  order: OrderRow,
  targetStatus: OrderStatus,
  actor: TokenPayload
): void {
  switch (targetStatus) {
    case 'ACCEPTED':
    case 'READY': {
      if (actor.role !== 'restaurant' || order.restaurant_id !== actor.sub) {
        throw new AppError(
          403,
          'FORBIDDEN',
          `Only the owning restaurant can mark an order as ${targetStatus}`
        );
      }
      return;
    }

    case 'PICKED_UP':
    case 'DELIVERED': {
      if (actor.role !== 'rider' || order.assigned_rider_id !== actor.sub) {
        throw new AppError(
          403,
          'FORBIDDEN',
          `Only the assigned rider can mark an order as ${targetStatus}`
        );
      }
      return;
    }

    case 'CANCELLED': {
      if (actor.role === 'admin') {
        return;
      }
      if (
        actor.role === 'customer' &&
        order.customer_id === actor.sub &&
        order.status === 'PLACED'
      ) {
        return;
      }
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only the customer (while PLACED) or an admin can cancel this order'
      );
    }

    case 'PLACED': {
      throw new AppError(409, 'ILLEGAL_TRANSITION', 'Cannot transition order back to PLACED');
    }
  }
}

function toOrderDetailResponse(order: OrderRow): OrderDetailResponse {
  return {
    id: order.id,
    status: order.status,
    total: Number((order.total_amount_paise / 100).toFixed(2)),
    payment_status: order.payment_status,
    assigned_rider_id: order.assigned_rider_id,
    restaurant_id: order.restaurant_id,
    customer_id: order.customer_id,
    delivery: {
      lat: Number(order.delivery_lat),
      lng: Number(order.delivery_lng),
    },
    items: order.items,
    created_at:
      order.created_at instanceof Date ? order.created_at.toISOString() : order.created_at,
    updated_at:
      order.updated_at instanceof Date ? order.updated_at.toISOString() : order.updated_at,
  };
}

export class OrderService {
  constructor(private readonly repo: OrderRepository = orderRepository) {}

  /**
   * Creates an order idempotently scoped by (customerId, idempotencyKey).
   *
   * Concurrency invariant:
   * Inserting into idempotency_keys(scope, key) acts as a distributed lock in Postgres.
   * Concurrent duplicate requests wait for the first transaction to commit or roll back.
   * - Matching SHA-256 fingerprint returns the stored response (no duplicate order).
   * - Mismatched fingerprint throws 409 IDEMPOTENCY_CONFLICT.
   */
  async createOrderIdempotent(
    customerId: string,
    rawIdempotencyKey: string | undefined,
    rawBody: unknown
  ): Promise<CreateOrderResult> {
    if (!rawIdempotencyKey || rawIdempotencyKey.trim().length === 0) {
      throw new AppError(
        400,
        'MISSING_IDEMPOTENCY_KEY',
        'Idempotency-Key header is required'
      );
    }

    const key = IdempotencyKeyHeaderSchema.parse(rawIdempotencyKey);
    const input = parseCreateOrderInput(rawBody);

    const requestSha256 = hashRequest({
      restaurant_id: input.restaurant_id,
      total_amount_paise: input.total_amount_paise,
      items: input.items ?? null,
      delivery: input.delivery ?? null,
    });

    return withTx(async (client) => {
      const reserved = await this.repo.tryReserveIdempotencyKey(
        customerId,
        key,
        requestSha256,
        client
      );

      if (!reserved) {
        const existing = await this.repo.findIdempotencyKey(customerId, key, client);
        if (!existing) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Unable to resolve existing idempotency record'
          );
        }

        if (existing.request_sha256 !== requestSha256) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency-Key has already been used with a different request payload'
          );
        }

        if (existing.response_status === null || existing.response_body === null) {
          throw new AppError(
            409,
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is still processing'
          );
        }

        return {
          status: existing.response_status,
          body: existing.response_body,
          replayed: true,
        };
      }

      const restaurant = await this.repo.findRestaurantLocation(
        input.restaurant_id,
        client
      );
      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant does not exist');
      }

      const deliveryLat = input.delivery?.lat ?? restaurant.lat;
      const deliveryLng = input.delivery?.lng ?? restaurant.lng;

      const order = await this.repo.createOrder(
        {
          customer_id: customerId,
          restaurant_id: restaurant.id,
          total_amount_paise: input.total_amount_paise,
          items: input.items ?? null,
          delivery_lat: deliveryLat,
          delivery_lng: deliveryLng,
        },
        client
      );

      // Insert PENDING payment record atomically so C09 webhook verification has a row to lock
      await this.repo.createPendingPayment(order.id, order.total_amount_paise, client);

      // Record initial PLACED audit event
      await this.repo.insertOrderEvent(
        order.id,
        'PLACED',
        customerId,
        'Order placed',
        client
      );

      const responseBody: OrderSummaryResponse = {
        id: order.id,
        status: order.status,
        total: Number((order.total_amount_paise / 100).toFixed(2)),
      };

      await this.repo.saveIdempotencyResponse(
        customerId,
        key,
        201,
        responseBody,
        client
      );

      return {
        status: 201,
        body: responseBody,
        replayed: false,
      };
    });
  }

  /**
   * Retrieves an order for participants (customer, restaurant, assigned rider) or admin.
   * Returns 404 (not 403) for unauthorized callers to prevent ID enumeration.
   */
  async getOrder(
    rawOrderId: unknown,
    actor: TokenPayload
  ): Promise<OrderDetailResponse> {
    const orderId = OrderIdParamSchema.parse(rawOrderId);
    const order = await this.repo.findById(orderId);

    if (!order || !isOrderParticipant(order, actor)) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
    }

    return toOrderDetailResponse(order);
  }

  /**
   * Transitions an order status inside a transaction under SELECT ... FOR UPDATE.
   * Order of checks:
   * 1. Lock order row (orders -> riders lock ordering invariant).
   * 2. Hide non-existent or non-participant orders with 404.
   * 3. Validate transition legality via ALLOWED_TRANSITIONS.
   * 4. Enforce actor role and resource ownership for target status.
   * 5. Enforce SUCCEEDED payment for ACCEPTED / READY.
   * 6. Update status, write order_events audit row, and enqueue dispatch_outbox on READY.
   */
  async transitionStatus(
    rawOrderId: unknown,
    rawBody: unknown,
    actor: TokenPayload
  ): Promise<TransitionOrderResult> {
    const orderId = OrderIdParamSchema.parse(rawOrderId);
    const input = TransitionOrderStatusSchema.parse(rawBody);

    const result = await withTx(async (client) => {
      const order = await this.repo.lockById(orderId, client);

      if (!order || !isOrderParticipant(order, actor)) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
      }

      validateTransition(order.status, input.status);
      assertActorCanTransition(order, input.status, actor);

      const paymentStatus = await this.repo.findPaymentStatusByOrderId(orderId, client);
      if (requiresSucceededPayment(input.status) && paymentStatus !== 'SUCCEEDED') {
        throw new AppError(
          409,
          'PAYMENT_REQUIRED',
          'Order payment must be SUCCEEDED before this transition'
        );
      }

      await this.repo.updateStatus(orderId, input.status, client);

      // On cancellation, release any PENDING offers and ACTIVE assignment + rider capacity
      // in strict deadlock-free lock order: orders -> offers -> assignments -> riders.
      if (input.status === 'CANCELLED') {
        const reservedToRelease = new Map<string, number>();
        const activeToRelease = new Map<string, number>();

        const pendingOffers = await this.repo.lockPendingOffersByOrderId(orderId, client);
        if (pendingOffers.length > 0) {
          await this.repo.expireOffersByIds(
            pendingOffers.map((offer) => offer.id),
            client
          );
          for (const offer of pendingOffers) {
            reservedToRelease.set(
              offer.rider_id,
              (reservedToRelease.get(offer.rider_id) ?? 0) + 1
            );
          }
        }

        const activeAssignment = await this.repo.lockActiveAssignmentByOrderId(
          orderId,
          client
        );
        if (activeAssignment) {
          const completed = await this.repo.completeAssignmentById(
            activeAssignment.id,
            client
          );
          if (completed) {
            activeToRelease.set(
              activeAssignment.rider_id,
              (activeToRelease.get(activeAssignment.rider_id) ?? 0) + 1
            );
          }
        }

        const affectedRiderIds = Array.from(
          new Set([...reservedToRelease.keys(), ...activeToRelease.keys()])
        ).sort();

        for (const riderId of affectedRiderIds) {
          const rider = await this.repo.lockRiderById(riderId, client);
          if (rider) {
            await this.repo.releaseRiderCapacity(
              riderId,
              reservedToRelease.get(riderId) ?? 0,
              activeToRelease.get(riderId) ?? 0,
              client
            );
          }
        }
      }

      // On delivery, complete the ACTIVE assignment and decrement rider.active_orders
      // strictly once in deadlock-free lock order: orders -> assignments -> riders.
      if (input.status === 'DELIVERED') {
        const activeAssignment = await this.repo.lockActiveAssignmentByOrderId(
          orderId,
          client
        );
        if (activeAssignment) {
          const completed = await this.repo.completeAssignmentById(
            activeAssignment.id,
            client
          );
          if (completed) {
            const rider = await this.repo.lockRiderById(
              activeAssignment.rider_id,
              client
            );
            if (rider) {
              await this.repo.releaseRiderCapacity(
                activeAssignment.rider_id,
                0,
                1,
                client
              );
            }
          }
        }
      }

      let eventReason: string | null = input.reason ?? null;
      if (input.status === 'CANCELLED' && paymentStatus === 'SUCCEEDED') {
        eventReason = eventReason ? `${eventReason} (refund due)` : 'Refund due';
      }

      await this.repo.insertOrderEvent(
        orderId,
        input.status,
        actor.sub,
        eventReason,
        client
      );

      // Outbox pattern: dispatch intent written atomically in the same transaction as READY
      if (input.status === 'READY') {
        await this.repo.insertDispatchOutbox(orderId, client);
      }

      return {
        id: orderId,
        status: input.status,
        assignedRiderId: order.assigned_rider_id,
        restaurantId: order.restaurant_id,
        deliveryLat: Number(order.delivery_lat),
        deliveryLng: Number(order.delivery_lng),
      };
    });

    // Best-effort post-commit tracking cache sync & Redis Pub/Sub publish (outside SQL tx)
    if (result.assignedRiderId) {
      if (result.status === 'DELIVERED' || result.status === 'CANCELLED') {
        await removeRiderActiveOrder(result.assignedRiderId, orderId);
      } else if (result.status === 'PICKED_UP') {
        await cacheRiderActiveOrder(result.assignedRiderId, {
          order_id: orderId,
          status: result.status,
          restaurant_lat: result.deliveryLat,
          restaurant_lng: result.deliveryLng,
          delivery_lat: result.deliveryLat,
          delivery_lng: result.deliveryLng,
        });
      }
    }

    await publishOrderEvent(orderId, 'status', {
      status: result.status,
      timestamp: Date.now(),
    });

    return {
      id: result.id,
      status: result.status,
    };
  }
}

export const orderService = new OrderService();
