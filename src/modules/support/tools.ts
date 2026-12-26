import { pool } from '../../db/pool.js';
import { AppError } from '../../errors.js';
import { LOCATION_MAX_AGE_MS } from '../../redis/keys.js';
import { TokenPayload } from '../../utils/jwt.js';
import { getRiderLocation, RiderLocationPoint } from '../riders/location.js';

export const DELAY_CATEGORIES = [
  'PAYMENT_PENDING',
  'RIDER_NOT_ASSIGNED',
  'RESTAURANT_PREPARATION_DELAY',
  'RIDER_LOCATION_STALE',
  'TRAVEL_ETA_EXCEEDED',
  'UNKNOWN',
] as const;

export type DelayCategory = (typeof DELAY_CATEGORIES)[number];

export const RIDER_UNASSIGNED_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes
export const RESTAURANT_PREP_THRESHOLD_MS = 20 * 60 * 1000; // 20 minutes
export const TRAVEL_DELAY_THRESHOLD_MS = 45 * 60 * 1000; // 45 minutes

export interface OrderStatusToolResult {
  order_id: string;
  status: string;
  payment_status: string;
  assigned_rider_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderTimelineEvent {
  status: string;
  actor_id: string | null;
  reason: string | null;
  created_at: string;
}

export interface OpsDelayItem {
  order_id: string;
  status: string;
  category: DelayCategory;
  created_at: string;
}

interface OrderDbRow {
  id: string;
  customer_id: string;
  status: string;
  payment_status: string;
  assigned_rider_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface OrderEventDbRow {
  status: string;
  actor_id: string | null;
  reason: string | null;
  created_at: Date | string;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function toEpochMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * Verifies the order exists and belongs to the requesting customer (or caller is admin).
 * Returns uniform 404 ORDER_NOT_FOUND to prevent order ID enumeration.
 */
export async function assertOrderSupportAccess(
  orderId: string,
  actor: TokenPayload
): Promise<void> {
  const result = await pool.query<{ id: string; customer_id: string }>(
    `SELECT id, customer_id FROM orders WHERE id = $1`,
    [orderId]
  );

  const row = result.rows[0];
  if (!row || (actor.role !== 'admin' && row.customer_id !== actor.sub)) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
  }
}

export async function getOrderStatus(
  orderId: string
): Promise<OrderStatusToolResult | null> {
  const result = await pool.query<OrderDbRow>(
    `SELECT id, customer_id, status, payment_status, assigned_rider_id, created_at, updated_at
     FROM orders
     WHERE id = $1`,
    [orderId]
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    order_id: row.id,
    status: row.status,
    payment_status: row.payment_status,
    assigned_rider_id: row.assigned_rider_id,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

export async function getOrderTimeline(
  orderId: string
): Promise<OrderTimelineEvent[]> {
  const result = await pool.query<OrderEventDbRow>(
    `SELECT status, actor_id, reason, created_at
     FROM order_events
     WHERE order_id = $1
     ORDER BY created_at ASC`,
    [orderId]
  );

  return result.rows.map((row) => ({
    status: row.status,
    actor_id: row.actor_id,
    reason: row.reason,
    created_at: toIsoString(row.created_at),
  }));
}

/**
 * Fetches latest rider location from Redis, returning null if unassigned, missing, or stale (>90s).
 */
export async function getLatestRiderLocation(
  orderId: string,
  nowMs: number = Date.now()
): Promise<RiderLocationPoint | null> {
  const status = await getOrderStatus(orderId);
  if (!status?.assigned_rider_id) {
    return null;
  }

  const location = await getRiderLocation(status.assigned_rider_id);
  if (!location) {
    return null;
  }

  if (nowMs - location.timestamp > LOCATION_MAX_AGE_MS) {
    return null;
  }

  return location;
}

/**
 * Pure deterministic delay classifier matching Tomato Live priority order (first match wins):
 * 1. PAYMENT_PENDING
 * 2. RIDER_NOT_ASSIGNED (READY > 2 min)
 * 3. RESTAURANT_PREPARATION_DELAY (ACCEPTED > 20 min)
 * 4. RIDER_LOCATION_STALE (assigned non-terminal order with missing/stale location)
 * 5. TRAVEL_ETA_EXCEEDED (PICKED_UP > 45 min)
 * 6. UNKNOWN
 */
export function classifyDelayFromFacts(
  status: OrderStatusToolResult,
  riderLocation: RiderLocationPoint | null,
  stateEnteredAtMs: number,
  nowMs: number = Date.now()
): DelayCategory {
  const ageMs = Math.max(0, nowMs - stateEnteredAtMs);

  if (status.payment_status !== 'SUCCEEDED') {
    return 'PAYMENT_PENDING';
  }

  if (
    status.status === 'READY' &&
    status.assigned_rider_id === null &&
    ageMs > RIDER_UNASSIGNED_THRESHOLD_MS
  ) {
    return 'RIDER_NOT_ASSIGNED';
  }

  if (status.status === 'ACCEPTED' && ageMs > RESTAURANT_PREP_THRESHOLD_MS) {
    return 'RESTAURANT_PREPARATION_DELAY';
  }

  if (
    status.assigned_rider_id !== null &&
    status.status !== 'DELIVERED' &&
    status.status !== 'CANCELLED' &&
    riderLocation === null
  ) {
    return 'RIDER_LOCATION_STALE';
  }

  if (status.status === 'PICKED_UP' && ageMs > TRAVEL_DELAY_THRESHOLD_MS) {
    return 'TRAVEL_ETA_EXCEEDED';
  }

  return 'UNKNOWN';
}

export async function classifyDelay(
  orderId: string,
  nowMs: number = Date.now()
): Promise<DelayCategory> {
  const status = await getOrderStatus(orderId);
  if (!status) {
    return 'UNKNOWN';
  }

  const timeline = await getOrderTimeline(orderId);
  const matchingEvent = [...timeline]
    .reverse()
    .find((event) => event.status === status.status);
  const stateEnteredAtMs = matchingEvent
    ? toEpochMs(matchingEvent.created_at)
    : toEpochMs(status.updated_at);

  const location =
    status.assigned_rider_id &&
    status.status !== 'DELIVERED' &&
    status.status !== 'CANCELLED'
      ? await getLatestRiderLocation(orderId, nowMs)
      : null;

  return classifyDelayFromFacts(status, location, stateEnteredAtMs, nowMs);
}

/**
 * Lists active (non-terminal) orders with their deterministic delay classification for ops.
 */
export async function listActiveOrderDelays(
  limit: number = 100
): Promise<OpsDelayItem[]> {
  const result = await pool.query<OrderDbRow>(
    `SELECT id, customer_id, status, payment_status, assigned_rider_id, created_at, updated_at
     FROM orders
     WHERE status NOT IN ('DELIVERED', 'CANCELLED')
     ORDER BY created_at ASC
     LIMIT $1`,
    [limit]
  );

  const items: OpsDelayItem[] = [];
  for (const row of result.rows) {
    const category = await classifyDelay(row.id);
    items.push({
      order_id: row.id,
      status: row.status,
      category,
      created_at: toIsoString(row.created_at),
    });
  }

  return items;
}
