import { pool } from '../../db/pool.js';
import { withTx } from '../../db/transaction.js';
import { redis } from '../../redis/client.js';
import { RIDERS_GEO_KEY, riderHeartbeatKey } from '../riders/location.js';

export const DISPATCH_RADIUS_KM = 5;
export const OFFER_TIMEOUT_SECONDS = 30;
export const OFFER_TIMEOUT_MS = OFFER_TIMEOUT_SECONDS * 1000;
export const OFFERED_MARKER_TTL_SECONDS = 86_400; // 24 hours

export function offeredRiderKey(orderId: string, riderId: string): string {
  return `dispatch:offered:${orderId}:${riderId}`;
}

export type ReserveOfferResult =
  | {
      status: 'RESERVED';
      offerId: string;
      riderId: string;
      expiresAt: string;
    }
  | {
      status: 'ORDER_NOT_ELIGIBLE';
    }
  | {
      status: 'RIDER_UNAVAILABLE';
    };

interface LockedOrderRow {
  id: string;
  status: string;
  payment_status: string;
}

interface LockedRiderRow {
  id: string;
  capacity: number;
  active_orders: number;
  reserved_offers: number;
  is_enabled: boolean;
}

interface InsertedOfferRow {
  id: string;
  expires_at: Date | string;
}

export interface OrderRestaurantCoordsRow {
  id: string;
  status: string;
  payment_status: string;
  lat: number | string;
  lng: number | string;
}

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined;
  }
  return undefined;
}

/**
 * Fetches order status and restaurant coordinates before opening any SQL lock.
 */
export async function getOrderDispatchContext(
  orderId: string
): Promise<OrderRestaurantCoordsRow | null> {
  const result = await pool.query<OrderRestaurantCoordsRow>(
    `SELECT o.id, o.status, o.payment_status, r.lat, r.lng
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId]
  );
  return result.rows[0] ?? null;
}

/**
 * Finds online nearby riders sorted by distance ascending.
 *
 * Architecture invariant:
 * Runs strictly OUTSIDE any SQL transaction (never hold Postgres locks during Redis I/O).
 * Excludes riders without a 60s heartbeat and riders already offered this order.
 * If every online nearby rider has already been offered once, resets their offered
 * markers so the order can be retried instead of starving indefinitely.
 */
export async function findCandidates(
  orderId: string,
  restaurantLat: number,
  restaurantLng: number,
  radiusKm: number = DISPATCH_RADIUS_KM
): Promise<string[]> {
  // Redis GEOSEARCH strictly takes longitude FIRST, then latitude
  const rawResults = await redis.geosearch(
    RIDERS_GEO_KEY,
    'FROMLONLAT',
    restaurantLng,
    restaurantLat,
    'BYRADIUS',
    radiusKm,
    'km',
    'ASC'
  );

  const nearbyRiderIds = rawResults.filter(
    (entry): entry is string => typeof entry === 'string' && entry.length > 0
  );

  if (nearbyRiderIds.length === 0) {
    return [];
  }

  const pipeline = redis.multi();
  for (const riderId of nearbyRiderIds) {
    pipeline.exists(riderHeartbeatKey(riderId));
    pipeline.exists(offeredRiderKey(orderId, riderId));
  }

  const pipelineResults = await pipeline.exec();
  if (!pipelineResults) {
    return [];
  }

  const onlineIds: string[] = [];
  const freshOnlineIds: string[] = [];

  for (let i = 0; i < nearbyRiderIds.length; i += 1) {
    const riderId = nearbyRiderIds[i];
    const [hbErr, hbVal] = pipelineResults[i * 2] ?? [null, 0];
    const [offErr, offVal] = pipelineResults[i * 2 + 1] ?? [null, 0];

    if (hbErr || offErr) {
      continue;
    }

    const isOnline = Number(hbVal) === 1;
    const alreadyOffered = Number(offVal) === 1;

    if (isOnline) {
      onlineIds.push(riderId);
      if (!alreadyOffered) {
        freshOnlineIds.push(riderId);
      }
    }
  }

  if (freshOnlineIds.length > 0) {
    return freshOnlineIds;
  }

  // All online nearby riders were already tried; reset markers for clean retry round
  if (onlineIds.length > 0) {
    const resetPipeline = redis.multi();
    for (const riderId of onlineIds) {
      resetPipeline.del(offeredRiderKey(orderId, riderId));
    }
    await resetPipeline.exec();
    return onlineIds;
  }

  return [];
}

/**
 * Atomically reserves a 30-second PENDING offer for (orderId, riderId).
 *
 * Concurrency invariants:
 * - Strict lock order: orders -> riders (prevents deadlocks across all code paths).
 * - Uses clock_timestamp() (not now()) so lock waits never shorten offer expiry.
 * - Zero Redis/network calls inside withTx.
 * - Backed by DB guards: offers_pending_unique (23505) and capacity_check (23514).
 */
export async function tryReserveOffer(
  orderId: string,
  riderId: string
): Promise<ReserveOfferResult> {
  try {
    return await withTx(async (client) => {
      // 1. Lock orders row FIRST
      const orderResult = await client.query<LockedOrderRow>(
        `SELECT id, status, payment_status
         FROM orders
         WHERE id = $1
         FOR UPDATE`,
        [orderId]
      );

      const order = orderResult.rows[0];
      if (!order || order.status !== 'READY' || order.payment_status !== 'SUCCEEDED') {
        return { status: 'ORDER_NOT_ELIGIBLE' };
      }

      // 2. Skip if already assigned or already has a PENDING offer
      const busyResult = await client.query<{ one: number }>(
        `SELECT 1 AS one FROM assignments WHERE order_id = $1
         UNION ALL
         SELECT 1 AS one FROM offers WHERE order_id = $1 AND status = 'PENDING'
         LIMIT 1`,
        [orderId]
      );

      if ((busyResult.rowCount ?? 0) > 0) {
        return { status: 'ORDER_NOT_ELIGIBLE' };
      }

      // 3. Lock riders row SECOND
      const riderResult = await client.query<LockedRiderRow>(
        `SELECT id, capacity, active_orders, reserved_offers, is_enabled
         FROM riders
         WHERE id = $1
         FOR UPDATE`,
        [riderId]
      );

      const rider = riderResult.rows[0];
      if (
        !rider ||
        !rider.is_enabled ||
        rider.active_orders + rider.reserved_offers >= rider.capacity
      ) {
        return { status: 'RIDER_UNAVAILABLE' };
      }

      // 4. Reserve one capacity slot
      await client.query(
        `UPDATE riders
         SET reserved_offers = reserved_offers + 1
         WHERE id = $1`,
        [riderId]
      );

      // 5. Insert PENDING offer using wall-clock clock_timestamp()
      const offerResult = await client.query<InsertedOfferRow>(
        `INSERT INTO offers (order_id, rider_id, status, expires_at)
         VALUES ($1, $2, 'PENDING', clock_timestamp() + interval '30 seconds')
         RETURNING id, expires_at`,
        [orderId, riderId]
      );

      const offer = offerResult.rows[0];
      return {
        status: 'RESERVED',
        offerId: offer.id,
        riderId,
        expiresAt:
          offer.expires_at instanceof Date
            ? offer.expires_at.toISOString()
            : offer.expires_at,
      };
    });
  } catch (error: unknown) {
    const code = getPgErrorCode(error);
    if (code === '23505') {
      // Partial unique index offers_pending_unique caught a concurrent duplicate offer
      return { status: 'ORDER_NOT_ELIGIBLE' };
    }
    if (code === '23514') {
      // CHECK constraint capacity_check prevented rider overflow
      return { status: 'RIDER_UNAVAILABLE' };
    }
    throw error;
  }
}

/**
 * Marks a rider as already offered for this order (EX 24h) after SQL commit.
 */
export async function markRiderOffered(
  orderId: string,
  riderId: string
): Promise<void> {
  await redis.set(
    offeredRiderKey(orderId, riderId),
    '1',
    'EX',
    OFFERED_MARKER_TTL_SECONDS
  );
}
