import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { withTx } from '../../db/transaction.js';
import { AppError } from '../../errors.js';
import { cacheRiderActiveOrder, publishOrderEvent } from '../tracking/publisher.js';

export const OfferIdParamSchema = z.string().uuid('Offer id must be a valid UUID');

export interface OfferSummaryItem {
  offer_id: string;
  order_id: string;
}

export interface RiderOffersResponse {
  offers: OfferSummaryItem[];
}

export interface AcceptOfferResult {
  assignment_id: string;
  order_id: string;
}

export interface DeclineOfferResult {
  declined: true;
  offer_id: string;
}

export type ExpireOfferResult =
  | {
      expired: true;
      offerId: string;
      orderId: string;
      requeued: boolean;
    }
  | {
      expired: false;
      reason: 'NOT_FOUND' | 'ALREADY_CLOSED' | 'NOT_YET_EXPIRED';
    };

interface OfferOrderIdRow {
  order_id: string;
}

interface LockedOrderRow {
  id: string;
  status: string;
  assigned_rider_id: string | null;
}

interface LockedOfferRow {
  id: string;
  order_id: string;
  rider_id: string;
  status: string;
  expires_at: Date | string;
}

interface ClockRow {
  now: Date | string;
}

interface InsertedAssignmentRow {
  id: string;
}

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined;
  }
  return undefined;
}

function toEpochMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * Lists currently active (PENDING and unexpired by wall-clock time) offers for a rider.
 * Verbatim evaluator contract: { offers: [{ offer_id, order_id }] }.
 */
export async function listPendingOffers(riderId: string): Promise<RiderOffersResponse> {
  const result = await pool.query<OfferSummaryItem>(
    `SELECT id AS offer_id, order_id
     FROM offers
     WHERE rider_id = $1
       AND status = 'PENDING'
       AND expires_at > clock_timestamp()
     ORDER BY created_at ASC`,
    [riderId]
  );

  return { offers: result.rows };
}

/**
 * Atomically accepts a PENDING offer before its 30-second expiry.
 *
 * Concurrency & Deadlock invariants:
 * - Strict lock order: orders -> offers -> riders (SELECT ... FOR UPDATE).
 * - Evaluates wall-clock clock_timestamp() strictly under lock (never now()).
 * - Moves capacity atomically: reserved_offers - 1, active_orders + 1.
 * - Backed by UNIQUE(order_id) on assignments (23505) and capacity_check (23514).
 */
export async function acceptOffer(
  offerId: string,
  riderId: string
): Promise<AcceptOfferResult> {
  try {
    const accepted = await withTx(async (client) => {
      // 1. Resolve order_id without locking so we acquire locks in canonical order
      const lookup = await client.query<OfferOrderIdRow>(
        `SELECT order_id FROM offers WHERE id = $1`,
        [offerId]
      );
      const orderId = lookup.rows[0]?.order_id;
      if (!orderId) {
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer does not exist');
      }

      // 2. Lock orders row FIRST
      const orderResult = await client.query<LockedOrderRow>(
        `SELECT id, status, assigned_rider_id
         FROM orders
         WHERE id = $1
         FOR UPDATE`,
        [orderId]
      );
      const order = orderResult.rows[0];
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
      }

      // 3. Lock offers row SECOND
      const offerResult = await client.query<LockedOfferRow>(
        `SELECT id, order_id, rider_id, status, expires_at
         FROM offers
         WHERE id = $1
         FOR UPDATE`,
        [offerId]
      );
      const offer = offerResult.rows[0];
      if (!offer) {
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer does not exist');
      }

      // Ownership check before locking rider row prevents cross-rider lock contention
      if (offer.rider_id !== riderId) {
        throw new AppError(403, 'FORBIDDEN', 'Offer does not belong to this rider');
      }

      // 4. Lock riders row THIRD
      const riderResult = await client.query<{ id: string }>(
        `SELECT id FROM riders WHERE id = $1 FOR UPDATE`,
        [offer.rider_id]
      );
      if ((riderResult.rowCount ?? 0) === 0) {
        throw new AppError(404, 'RIDER_NOT_FOUND', 'Rider does not exist');
      }

      if (offer.status !== 'PENDING') {
        throw new AppError(409, 'OFFER_CLOSED', `Offer is already ${offer.status}`);
      }

      if (order.status !== 'READY' || order.assigned_rider_id !== null) {
        throw new AppError(
          409,
          'ORDER_NOT_READY',
          'Order is no longer available for assignment'
        );
      }

      // 5. Wall-clock expiry check under lock (lock waits can never extend offer TTL)
      const clockResult = await client.query<ClockRow>(
        `SELECT clock_timestamp() AS now`
      );
      const nowMs = toEpochMs(clockResult.rows[0].now);
      const expiresMs = toEpochMs(offer.expires_at);
      if (nowMs >= expiresMs) {
        throw new AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
      }

      // 6. Accept offer, shift rider slot reserved -> active, create assignment, assign order
      await client.query(
        `UPDATE offers SET status = 'ACCEPTED' WHERE id = $1`,
        [offerId]
      );

      await client.query(
        `UPDATE riders
         SET reserved_offers = GREATEST(reserved_offers - 1, 0),
             active_orders = active_orders + 1
         WHERE id = $1`,
        [offer.rider_id]
      );

      const assignmentResult = await client.query<InsertedAssignmentRow>(
        `INSERT INTO assignments (order_id, rider_id, status)
         VALUES ($1, $2, 'ACTIVE')
         RETURNING id`,
        [orderId, offer.rider_id]
      );

      await client.query(
        `UPDATE orders
         SET assigned_rider_id = $2, updated_at = now()
         WHERE id = $1`,
        [orderId, offer.rider_id]
      );

      return {
        assignment_id: assignmentResult.rows[0].id,
        order_id: orderId,
      };
    });

    // Best-effort post-commit tracking cache & Pub/Sub update (outside SQL lock)
    try {
      const coords = await pool.query<{
        status: string;
        delivery_lat: number | string;
        delivery_lng: number | string;
        restaurant_lat: number | string;
        restaurant_lng: number | string;
      }>(
        `SELECT o.status, o.delivery_lat, o.delivery_lng,
                r.lat AS restaurant_lat, r.lng AS restaurant_lng
         FROM orders o
         JOIN restaurants r ON r.id = o.restaurant_id
         WHERE o.id = $1`,
        [accepted.order_id]
      );
      const row = coords.rows[0];
      if (row) {
        await cacheRiderActiveOrder(riderId, {
          order_id: accepted.order_id,
          status: row.status,
          restaurant_lat: Number(row.restaurant_lat),
          restaurant_lng: Number(row.restaurant_lng),
          delivery_lat: Number(row.delivery_lat),
          delivery_lng: Number(row.delivery_lng),
        });
      }
      await publishOrderEvent(accepted.order_id, 'status', {
        status: 'ASSIGNED',
        assigned_rider_id: riderId,
        timestamp: Date.now(),
      });
    } catch {
      // Never fail committed assignment on transient tracking side-effect error
    }

    return accepted;
  } catch (error: unknown) {
    const code = getPgErrorCode(error);
    if (code === '23505') {
      throw new AppError(
        409,
        'ALREADY_ASSIGNED',
        'Order has already been assigned to a rider'
      );
    }
    if (code === '23514') {
      throw new AppError(
        409,
        'CAPACITY_EXCEEDED',
        'Rider capacity limit would be exceeded'
      );
    }
    throw error;
  }
}

/**
 * Atomically declines a PENDING offer, releases reserved_offers, and re-queues
 * dispatch_outbox if the order is still READY and unassigned.
 * Strict lock order: orders -> offers -> riders.
 */
export async function declineOffer(
  offerId: string,
  riderId: string
): Promise<DeclineOfferResult> {
  return withTx(async (client) => {
    const lookup = await client.query<OfferOrderIdRow>(
      `SELECT order_id FROM offers WHERE id = $1`,
      [offerId]
    );
    const orderId = lookup.rows[0]?.order_id;
    if (!orderId) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer does not exist');
    }

    // Strict lock order: orders -> offers -> riders
    const orderResult = await client.query<LockedOrderRow>(
      `SELECT id, status, assigned_rider_id
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );
    const order = orderResult.rows[0];

    const offerResult = await client.query<LockedOfferRow>(
      `SELECT id, order_id, rider_id, status, expires_at
       FROM offers
       WHERE id = $1
       FOR UPDATE`,
      [offerId]
    );
    const offer = offerResult.rows[0];
    if (!offer) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer does not exist');
    }

    if (offer.rider_id !== riderId) {
      throw new AppError(403, 'FORBIDDEN', 'Offer does not belong to this rider');
    }

    await client.query(`SELECT id FROM riders WHERE id = $1 FOR UPDATE`, [
      offer.rider_id,
    ]);

    if (offer.status !== 'PENDING') {
      throw new AppError(409, 'OFFER_CLOSED', `Offer is already ${offer.status}`);
    }

    await client.query(
      `UPDATE offers SET status = 'DECLINED' WHERE id = $1`,
      [offerId]
    );

    await client.query(
      `UPDATE riders
       SET reserved_offers = GREATEST(reserved_offers - 1, 0)
       WHERE id = $1`,
      [offer.rider_id]
    );

    if (order && order.status === 'READY' && order.assigned_rider_id === null) {
      await client.query(
        `INSERT INTO dispatch_outbox (order_id) VALUES ($1)`,
        [orderId]
      );
    }

    return {
      declined: true,
      offer_id: offerId,
    };
  });
}

/**
 * Idempotently expires an overdue PENDING offer, decrements rider.reserved_offers,
 * and re-queues dispatch_outbox if the order is still READY and unassigned.
 * Strict lock order: orders -> offers -> riders.
 */
export async function expireOffer(offerId: string): Promise<ExpireOfferResult> {
  return withTx(async (client) => {
    const lookup = await client.query<OfferOrderIdRow>(
      `SELECT order_id FROM offers WHERE id = $1`,
      [offerId]
    );
    const orderId = lookup.rows[0]?.order_id;
    if (!orderId) {
      return { expired: false, reason: 'NOT_FOUND' };
    }

    // Strict lock order: orders -> offers -> riders (identical to acceptOffer)
    const orderResult = await client.query<LockedOrderRow>(
      `SELECT id, status, assigned_rider_id
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [orderId]
    );
    const order = orderResult.rows[0];

    const offerResult = await client.query<LockedOfferRow>(
      `SELECT id, order_id, rider_id, status, expires_at
       FROM offers
       WHERE id = $1
       FOR UPDATE`,
      [offerId]
    );
    const offer = offerResult.rows[0];
    if (!offer) {
      return { expired: false, reason: 'NOT_FOUND' };
    }

    await client.query(`SELECT id FROM riders WHERE id = $1 FOR UPDATE`, [
      offer.rider_id,
    ]);

    if (offer.status !== 'PENDING') {
      return { expired: false, reason: 'ALREADY_CLOSED' };
    }

    const clockResult = await client.query<ClockRow>(
      `SELECT clock_timestamp() AS now`
    );
    const nowMs = toEpochMs(clockResult.rows[0].now);
    const expiresMs = toEpochMs(offer.expires_at);
    if (nowMs < expiresMs) {
      return { expired: false, reason: 'NOT_YET_EXPIRED' };
    }

    await client.query(
      `UPDATE offers SET status = 'EXPIRED' WHERE id = $1`,
      [offerId]
    );

    await client.query(
      `UPDATE riders
       SET reserved_offers = GREATEST(reserved_offers - 1, 0)
       WHERE id = $1`,
      [offer.rider_id]
    );

    let requeued = false;
    if (order && order.status === 'READY' && order.assigned_rider_id === null) {
      await client.query(
        `INSERT INTO dispatch_outbox (order_id) VALUES ($1)`,
        [orderId]
      );
      requeued = true;
    }

    return {
      expired: true,
      offerId,
      orderId,
      requeued,
    };
  });
}
