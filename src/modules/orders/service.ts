import { withTx } from '../../db/transaction.js';
import { AppError } from '../../errors.js';
import { hashRequest } from '../../utils/crypto.js';
import { OrderRepository, orderRepository } from './repository.js';
import {
  IdempotencyKeyHeaderSchema,
  OrderSummaryResponse,
  parseCreateOrderInput,
} from './types.js';

export interface CreateOrderResult {
  status: number;
  body: OrderSummaryResponse;
  replayed: boolean;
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
}

export const orderService = new OrderService();
