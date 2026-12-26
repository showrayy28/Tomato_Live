import { PoolClient } from 'pg';
import { pool } from '../../db/pool.js';
import { OrderItem, OrderStatus, OrderSummaryResponse, PaymentStatus } from './types.js';

export interface RestaurantLocationRow {
  id: string;
  lat: number | string;
  lng: number | string;
}

export interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total_amount_paise: number;
  items: OrderItem[] | null;
  delivery_lat: number | string;
  delivery_lng: number | string;
  assigned_rider_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface IdempotencyKeyRow {
  request_sha256: string;
  response_status: number | null;
  response_body: OrderSummaryResponse | null;
}

export interface CreateOrderRecordInput {
  customer_id: string;
  restaurant_id: string;
  total_amount_paise: number;
  items: OrderItem[] | null;
  delivery_lat: number;
  delivery_lng: number;
}

export interface LockedOfferRow {
  id: string;
  rider_id: string;
}

export interface LockedAssignmentRow {
  id: string;
  rider_id: string;
}

export interface LockedRiderCapacityRow {
  id: string;
  active_orders: number;
  reserved_offers: number;
}

export class OrderRepository {
  async findById(orderId: string, client?: PoolClient): Promise<OrderRow | null> {
    const executor = client ?? pool;
    const result = await executor.query<OrderRow>(
      `SELECT id, customer_id, restaurant_id, status, payment_status,
              total_amount_paise, items, delivery_lat, delivery_lng,
              assigned_rider_id, created_at, updated_at
       FROM orders
       WHERE id = $1`,
      [orderId]
    );
    return result.rows[0] ?? null;
  }

  /**
   * Acquires a row-level lock on the order inside an active transaction.
   * Lock order invariant: always lock orders -> riders.
   */
  async lockById(orderId: string, client: PoolClient): Promise<OrderRow | null> {
    const result = await client.query<OrderRow>(
      `SELECT id, customer_id, restaurant_id, status, payment_status,
              total_amount_paise, items, delivery_lat, delivery_lng,
              assigned_rider_id, created_at, updated_at
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );
    return result.rows[0] ?? null;
  }

  async findPaymentStatusByOrderId(
    orderId: string,
    client: PoolClient
  ): Promise<PaymentStatus | null> {
    const result = await client.query<{ status: PaymentStatus }>(
      `SELECT status
       FROM payments
       WHERE order_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [orderId]
    );
    return result.rows[0]?.status ?? null;
  }

  async updateStatus(
    orderId: string,
    newStatus: OrderStatus,
    client: PoolClient
  ): Promise<void> {
    await client.query(
      `UPDATE orders
       SET status = $2, updated_at = now()
       WHERE id = $1`,
      [orderId, newStatus]
    );
  }

  async insertDispatchOutbox(orderId: string, client: PoolClient): Promise<void> {
    await client.query(
      `INSERT INTO dispatch_outbox (order_id)
       VALUES ($1)`,
      [orderId]
    );
  }

  /**
   * Locks all PENDING offers for an order (lock order: orders -> offers -> assignments -> riders).
   */
  async lockPendingOffersByOrderId(
    orderId: string,
    client: PoolClient
  ): Promise<LockedOfferRow[]> {
    const result = await client.query<LockedOfferRow>(
      `SELECT id, rider_id
       FROM offers
       WHERE order_id = $1 AND status = 'PENDING'
       ORDER BY id ASC
       FOR UPDATE`,
      [orderId]
    );
    return result.rows;
  }

  async expireOffersByIds(offerIds: string[], client: PoolClient): Promise<void> {
    if (offerIds.length === 0) {
      return;
    }
    await client.query(
      `UPDATE offers
       SET status = 'EXPIRED'
       WHERE id = ANY($1::uuid[])`,
      [offerIds]
    );
  }

  /**
   * Locks an ACTIVE assignment for an order (lock order: orders -> offers -> assignments -> riders).
   */
  async lockActiveAssignmentByOrderId(
    orderId: string,
    client: PoolClient
  ): Promise<LockedAssignmentRow | null> {
    const result = await client.query<LockedAssignmentRow>(
      `SELECT id, rider_id
       FROM assignments
       WHERE order_id = $1 AND status = 'ACTIVE'
       FOR UPDATE`,
      [orderId]
    );
    return result.rows[0] ?? null;
  }

  async completeAssignmentById(
    assignmentId: string,
    client: PoolClient
  ): Promise<boolean> {
    const result = await client.query(
      `UPDATE assignments
       SET status = 'COMPLETED', updated_at = now()
       WHERE id = $1 AND status = 'ACTIVE'`,
      [assignmentId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async lockRiderById(
    riderId: string,
    client: PoolClient
  ): Promise<LockedRiderCapacityRow | null> {
    const result = await client.query<LockedRiderCapacityRow>(
      `SELECT id, active_orders, reserved_offers
       FROM riders
       WHERE id = $1
       FOR UPDATE`,
      [riderId]
    );
    return result.rows[0] ?? null;
  }

  async releaseRiderCapacity(
    riderId: string,
    reservedDelta: number,
    activeDelta: number,
    client: PoolClient
  ): Promise<void> {
    await client.query(
      `UPDATE riders
       SET reserved_offers = GREATEST(reserved_offers - $2, 0),
           active_orders = GREATEST(active_orders - $3, 0)
       WHERE id = $1`,
      [riderId, reservedDelta, activeDelta]
    );
  }

  async findRestaurantLocation(
    restaurantId: string,
    client: PoolClient
  ): Promise<{ id: string; lat: number; lng: number } | null> {
    const result = await client.query<RestaurantLocationRow>(
      `SELECT id, lat, lng
       FROM restaurants
       WHERE id = $1`,
      [restaurantId]
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      lat: Number(row.lat),
      lng: Number(row.lng),
    };
  }

  async tryReserveIdempotencyKey(
    scope: string,
    key: string,
    requestSha256: string,
    client: PoolClient
  ): Promise<boolean> {
    const result = await client.query<{ key: string }>(
      `INSERT INTO idempotency_keys (scope, key, request_sha256, expires_at)
       VALUES ($1, $2, $3, now() + interval '24 hours')
       ON CONFLICT (scope, key) DO UPDATE
         SET request_sha256 = EXCLUDED.request_sha256,
             response_status = NULL,
             response_body = NULL,
             expires_at = EXCLUDED.expires_at,
             created_at = now()
         WHERE idempotency_keys.expires_at <= now()
       RETURNING key`,
      [scope, key, requestSha256]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async findIdempotencyKey(
    scope: string,
    key: string,
    client: PoolClient
  ): Promise<IdempotencyKeyRow | null> {
    const result = await client.query<IdempotencyKeyRow>(
      `SELECT request_sha256, response_status, response_body
       FROM idempotency_keys
       WHERE scope = $1 AND key = $2 AND expires_at > now()`,
      [scope, key]
    );
    return result.rows[0] ?? null;
  }

  async saveIdempotencyResponse(
    scope: string,
    key: string,
    responseStatus: number,
    responseBody: OrderSummaryResponse,
    client: PoolClient
  ): Promise<void> {
    await client.query(
      `UPDATE idempotency_keys
       SET response_status = $3, response_body = $4::jsonb
       WHERE scope = $1 AND key = $2`,
      [scope, key, responseStatus, JSON.stringify(responseBody)]
    );
  }

  async createOrder(
    data: CreateOrderRecordInput,
    client: PoolClient
  ): Promise<OrderRow> {
    const result = await client.query<OrderRow>(
      `INSERT INTO orders (
         customer_id,
         restaurant_id,
         status,
         payment_status,
         total_amount_paise,
         items,
         delivery_lat,
         delivery_lng
       )
       VALUES ($1, $2, 'PLACED', 'PENDING', $3, $4::jsonb, $5, $6)
       RETURNING id, customer_id, restaurant_id, status, payment_status,
                 total_amount_paise, items, delivery_lat, delivery_lng,
                 assigned_rider_id, created_at, updated_at`,
      [
        data.customer_id,
        data.restaurant_id,
        data.total_amount_paise,
        data.items ? JSON.stringify(data.items) : null,
        data.delivery_lat,
        data.delivery_lng,
      ]
    );
    return result.rows[0];
  }

  async createPendingPayment(
    orderId: string,
    amountPaise: number,
    client: PoolClient
  ): Promise<void> {
    await client.query(
      `INSERT INTO payments (order_id, amount_paise, status)
       VALUES ($1, $2, 'PENDING')`,
      [orderId, amountPaise]
    );
  }

  async insertOrderEvent(
    orderId: string,
    status: OrderStatus,
    actorId: string | null,
    reason: string | null,
    client: PoolClient
  ): Promise<void> {
    await client.query(
      `INSERT INTO order_events (order_id, status, actor_id, reason)
       VALUES ($1, $2, $3, $4)`,
      [orderId, status, actorId, reason]
    );
  }
}

export const orderRepository = new OrderRepository();
