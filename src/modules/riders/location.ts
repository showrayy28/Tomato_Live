import { z } from 'zod';
import { AppError } from '../../errors.js';
import { redis } from '../../redis/client.js';
import {
  HEARTBEAT_TTL_SECONDS,
  LOCATION_TTL_SECONDS,
  RIDERS_GEO_KEY,
  riderHeartbeatKey,
  riderLocationKey,
} from '../../redis/keys.js';
import { calculateEta } from '../tracking/eta.js';
import { getRiderActiveOrders, publishOrderEvent } from '../tracking/publisher.js';

export {
  HEARTBEAT_TTL_SECONDS,
  LOCATION_TTL_SECONDS,
  RIDERS_GEO_KEY,
  riderHeartbeatKey,
  riderLocationKey,
};

export const MAX_TIMESTAMP_DRIFT_MS = 24 * 60 * 60 * 1000; // ±24 hours

export interface RiderLocationPoint {
  lat: number;
  lng: number;
  timestamp: number;
}

export interface LocationPingResult {
  accepted: true;
  rider_id: string;
  timestamp: number;
}

export const RiderIdParamSchema = z.string().uuid('Rider id must be a valid UUID');

const TimestampSchema = z
  .number()
  .finite('timestamp must be a finite number')
  .int('timestamp must be an integer')
  .positive('timestamp must be positive')
  .refine(
    (ts) => Math.abs(Date.now() - ts) <= MAX_TIMESTAMP_DRIFT_MS,
    'timestamp must be within 24 hours of server time'
  )
  .optional();

const LatLngPingSchema = z.object({
  lat: z.number().finite().min(-90, 'lat must be >= -90').max(90, 'lat must be <= 90'),
  lng: z.number().finite().min(-180, 'lng must be >= -180').max(180, 'lng must be <= 180'),
  timestamp: TimestampSchema,
});

const LatitudeLongitudePingSchema = z
  .object({
    latitude: z
      .number()
      .finite()
      .min(-90, 'latitude must be >= -90')
      .max(90, 'latitude must be <= 90'),
    longitude: z
      .number()
      .finite()
      .min(-180, 'longitude must be >= -180')
      .max(180, 'longitude must be <= 180'),
    timestamp: TimestampSchema,
  })
  .transform(({ latitude, longitude, timestamp }) => ({
    lat: latitude,
    lng: longitude,
    timestamp,
  }));

export const LocationPingSchema = z.union([LatLngPingSchema, LatitudeLongitudePingSchema]);

/**
 * Hot-path rider GPS ingest.
 *
 * Architecture invariant (Hot/Cold split):
 * Writes strictly to Redis via one atomic pipeline — ZERO PostgreSQL writes.
 * - GEOADD city:1:riders:geo lng lat riderId  (longitude FIRST)
 * - SET rider:<id>:heartbeat <ts> EX 60       (strict online eligibility check)
 * - HSET rider:<id>:location {lat,lng,ts} + EXPIRE 90 (lenient ETA cache)
 */
export async function updateRiderLocation(
  riderId: string,
  rawBody: unknown
): Promise<LocationPingResult> {
  const input = LocationPingSchema.parse(rawBody);
  const timestamp = input.timestamp ?? Date.now();

  const heartbeatKey = riderHeartbeatKey(riderId);
  const locationKey = riderLocationKey(riderId);

  const pipeline = redis.multi();
  // Redis GEOADD strictly takes longitude FIRST, then latitude
  pipeline.geoadd(RIDERS_GEO_KEY, input.lng, input.lat, riderId);
  pipeline.set(heartbeatKey, String(timestamp), 'EX', HEARTBEAT_TTL_SECONDS);
  pipeline.hset(locationKey, {
    lat: String(input.lat),
    lng: String(input.lng),
    ts: String(timestamp),
  });
  pipeline.expire(locationKey, LOCATION_TTL_SECONDS);

  const results = await pipeline.exec();
  if (!results) {
    throw new AppError(503, 'REDIS_UNAVAILABLE', 'Failed to store rider location');
  }

  for (const [err] of results) {
    if (err) {
      throw err;
    }
  }

  // Hot/cold split: fan out location + recalculated ETA strictly from Redis cache (zero SQL)
  const activeOrders = await getRiderActiveOrders(riderId);
  if (activeOrders.length > 0) {
    const locationPayload: RiderLocationPoint = {
      lat: input.lat,
      lng: input.lng,
      timestamp,
    };

    for (const order of activeOrders) {
      await publishOrderEvent(order.order_id, 'location', locationPayload);

      const eta = calculateEta({
        orderStatus: order.status,
        restaurant: { lat: order.restaurant_lat, lng: order.restaurant_lng },
        delivery: { lat: order.delivery_lat, lng: order.delivery_lng },
        riderLocation: locationPayload,
        nowMs: timestamp,
      });

      if (eta) {
        await publishOrderEvent(order.order_id, 'eta', eta);
      }
    }
  }

  return {
    accepted: true,
    rider_id: riderId,
    timestamp,
  };
}

/**
 * Checks whether a rider has a fresh heartbeat (within 60s TTL) in Redis.
 */
export async function isRiderOnline(riderId: string): Promise<boolean> {
  const exists = await redis.exists(riderHeartbeatKey(riderId));
  return exists === 1;
}

/**
 * Fetches a rider's latest cached location hash from Redis (returns null if expired/missing).
 */
export async function getRiderLocation(
  riderId: string
): Promise<RiderLocationPoint | null> {
  const raw = await redis.hgetall(riderLocationKey(riderId));
  if (!raw.lat || !raw.lng || !raw.ts) {
    return null;
  }

  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  const timestamp = Number(raw.ts);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(timestamp)) {
    return null;
  }

  return { lat, lng, timestamp };
}
