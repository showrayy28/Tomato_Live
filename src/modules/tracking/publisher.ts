import { logger } from '../../api/middleware/logging.js';
import { redis } from '../../redis/client.js';
import { orderEventsChannel, riderActiveOrdersKey } from '../../redis/keys.js';

export type TrackingEventType = 'snapshot' | 'status' | 'location' | 'eta';

export interface TrackingEventPayload<TData = unknown> {
  type: TrackingEventType;
  data: TData;
}

export interface CachedActiveOrder {
  order_id: string;
  status: string;
  restaurant_lat: number;
  restaurant_lng: number;
  delivery_lat: number;
  delivery_lng: number;
}

/**
 * Publishes a tracking event to Redis Pub/Sub channel `order:{orderId}:events`.
 * Best-effort: transient Pub/Sub failures are logged and never fail committed SQL/GPS paths.
 */
export async function publishOrderEvent<TData>(
  orderId: string,
  type: TrackingEventType,
  data: TData
): Promise<void> {
  try {
    const payload: TrackingEventPayload<TData> = { type, data };
    await redis.publish(orderEventsChannel(orderId), JSON.stringify(payload));
  } catch (err: unknown) {
    logger.warn({ err, order_id: orderId, event_type: type }, 'Failed to publish tracking event');
  }
}

/**
 * Caches active tracked order coordinates in Redis so 5s GPS pings can compute ETA
 * and publish Pub/Sub updates strictly from Redis (zero Postgres reads on hot path).
 */
export async function cacheRiderActiveOrder(
  riderId: string,
  order: CachedActiveOrder
): Promise<void> {
  try {
    await redis.hset(
      riderActiveOrdersKey(riderId),
      order.order_id,
      JSON.stringify(order)
    );
  } catch (err: unknown) {
    logger.warn(
      { err, rider_id: riderId, order_id: order.order_id },
      'Failed to cache rider active order for tracking'
    );
  }
}

/**
 * Removes an order from the rider's cached active tracking hash (on DELIVERED / CANCELLED).
 */
export async function removeRiderActiveOrder(
  riderId: string,
  orderId: string
): Promise<void> {
  try {
    await redis.hdel(riderActiveOrdersKey(riderId), orderId);
  } catch (err: unknown) {
    logger.warn(
      { err, rider_id: riderId, order_id: orderId },
      'Failed to remove rider active order from tracking cache'
    );
  }
}

/**
 * Reads all cached active tracked orders for a rider strictly from Redis.
 */
export async function getRiderActiveOrders(
  riderId: string
): Promise<CachedActiveOrder[]> {
  try {
    const rawMap = await redis.hgetall(riderActiveOrdersKey(riderId));
    const orders: CachedActiveOrder[] = [];

    for (const raw of Object.values(rawMap)) {
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<CachedActiveOrder>;
      if (
        typeof parsed.order_id === 'string' &&
        typeof parsed.status === 'string' &&
        typeof parsed.restaurant_lat === 'number' &&
        typeof parsed.restaurant_lng === 'number' &&
        typeof parsed.delivery_lat === 'number' &&
        typeof parsed.delivery_lng === 'number'
      ) {
        orders.push({
          order_id: parsed.order_id,
          status: parsed.status,
          restaurant_lat: parsed.restaurant_lat,
          restaurant_lng: parsed.restaurant_lng,
          delivery_lat: parsed.delivery_lat,
          delivery_lng: parsed.delivery_lng,
        });
      }
    }

    return orders;
  } catch (err: unknown) {
    logger.warn({ err, rider_id: riderId }, 'Failed to read rider active tracking cache');
    return [];
  }
}
