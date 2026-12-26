import { Request, Response } from 'express';
import { pool } from '../../db/pool.js';
import { AppError } from '../../errors.js';
import { createSubscriber } from '../../redis/client.js';
import { orderEventsChannel } from '../../redis/keys.js';
import { TokenPayload } from '../../utils/jwt.js';
import { OrderIdParamSchema } from '../orders/types.js';
import { getRiderLocation, RiderLocationPoint } from '../riders/location.js';
import { EtaResult, calculateEta } from './eta.js';
import { TrackingEventPayload } from './publisher.js';

export const SSE_KEEPALIVE_INTERVAL_MS = 15_000;

interface TrackableOrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  assigned_rider_id: string | null;
  status: string;
  payment_status: string;
  delivery_lat: number | string;
  delivery_lng: number | string;
  restaurant_lat: number | string;
  restaurant_lng: number | string;
}

export interface TrackingSnapshot {
  order_id: string;
  status: string;
  payment_status: string;
  assigned_rider_id: string | null;
  location: RiderLocationPoint | null;
  eta: EtaResult | null;
}

function isParticipant(order: TrackableOrderRow, user: TokenPayload): boolean {
  if (user.role === 'admin') {
    return true;
  }
  return (
    order.customer_id === user.sub ||
    order.restaurant_id === user.sub ||
    order.assigned_rider_id === user.sub
  );
}

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Loads authoritative order tracking snapshot from PostgreSQL + rider's Redis location + ETA.
 * Throws 404 ORDER_NOT_FOUND for missing or non-participant callers (prevents ID enumeration).
 */
export async function loadTrackingSnapshot(
  orderId: string,
  actor: TokenPayload
): Promise<TrackingSnapshot> {
  const result = await pool.query<TrackableOrderRow>(
    `SELECT o.id, o.customer_id, o.restaurant_id, o.assigned_rider_id,
            o.status, o.payment_status, o.delivery_lat, o.delivery_lng,
            r.lat AS restaurant_lat, r.lng AS restaurant_lng
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId]
  );

  const order = result.rows[0];
  if (!order || !isParticipant(order, actor)) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
  }

  const location = order.assigned_rider_id
    ? await getRiderLocation(order.assigned_rider_id)
    : null;

  const eta = calculateEta({
    orderStatus: order.status,
    restaurant: {
      lat: Number(order.restaurant_lat),
      lng: Number(order.restaurant_lng),
    },
    delivery: {
      lat: Number(order.delivery_lat),
      lng: Number(order.delivery_lng),
    },
    riderLocation: location,
  });

  return {
    order_id: order.id,
    status: order.status,
    payment_status: order.payment_status,
    assigned_rider_id: order.assigned_rider_id,
    location,
    eta,
  };
}

/**
 * Streams real-time order updates over Server-Sent Events (text/event-stream).
 *
 * Guarantees:
 * - Auth & participant ownership checked BEFORE sending SSE headers (clean JSON 404).
 * - Dedicated Redis Pub/Sub subscriber created and subscribed BEFORE snapshot read.
 * - Immediate `snapshot` event sent on connect (compensates for non-durable Pub/Sub).
 * - `: keepalive\n\n` sent every 15s to keep idle connections alive through proxies.
 * - Deterministic cleanup (timer clear + unsubscribe + disconnect) on client close.
 */
export async function streamOrderUpdates(
  req: Request,
  res: Response,
  rawOrderId: unknown,
  actor: TokenPayload
): Promise<void> {
  const orderId = OrderIdParamSchema.parse(rawOrderId);
  const channel = orderEventsChannel(orderId);

  // Verify access & build snapshot BEFORE writing SSE headers (keeps JSON 404 envelope)
  const initialSnapshot = await loadTrackingSnapshot(orderId, actor);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const subscriber = createSubscriber();
  let closed = false;
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined;

  const onMessage = (msgChannel: string, rawMessage: string): void => {
    if (closed || msgChannel !== channel) {
      return;
    }

    try {
      const parsed = JSON.parse(rawMessage) as Partial<TrackingEventPayload>;
      const eventName =
        typeof parsed.type === 'string' && parsed.type.length > 0
          ? parsed.type
          : 'message';
      res.write(formatSseEvent(eventName, parsed.data ?? parsed));
    } catch {
      req.log?.warn({ order_id: orderId }, 'Skipping malformed tracking Pub/Sub payload');
    }
  };

  const cleanup = (): void => {
    if (closed) {
      return;
    }
    closed = true;

    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = undefined;
    }

    subscriber.removeListener('message', onMessage);
    void subscriber
      .unsubscribe(channel)
      .catch(() => {})
      .finally(() => {
        subscriber.disconnect();
      });
  };

  res.on('close', cleanup);

  try {
    await subscriber.subscribe(channel);
  } catch (err: unknown) {
    req.log?.error({ err, order_id: orderId }, 'Failed to subscribe to tracking channel');
    cleanup();
    res.end();
    return;
  }

  subscriber.on('message', onMessage);

  // Send immediate authoritative snapshot after subscribing
  res.write(formatSseEvent('snapshot', initialSnapshot));

  // Periodic keepalive comment prevents proxies/browsers from closing silent streams
  keepaliveTimer = setInterval(() => {
    if (!closed) {
      res.write(': keepalive\n\n');
    }
  }, SSE_KEEPALIVE_INTERVAL_MS);
}
