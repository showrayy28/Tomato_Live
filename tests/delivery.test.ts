import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';

const {
  mockOrders,
  mockPayments,
  mockAssignments,
  mockRiders,
  mockOrderEvents,
  locksObserved,
  sqlObserved,
  mockWithTx,
} = await vi.hoisted(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface MockOrder {
    id: string;
    customer_id: string;
    restaurant_id: string;
    status: string;
    payment_status: string;
    total_amount_paise: number;
    items: unknown;
    delivery_lat: number;
    delivery_lng: number;
    assigned_rider_id: string | null;
    created_at: Date;
    updated_at: Date;
  }

  interface MockAssignment {
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
  }

  interface MockRider {
    id: string;
    active_orders: number;
    reserved_offers: number;
  }

  interface MockEvent {
    order_id: string;
    status: string;
    actor_id: string | null;
    reason: string | null;
  }

  const orders = new Map<string, MockOrder>();
  const payments = new Map<string, string>();
  const assignments = new Map<string, MockAssignment>();
  const riders = new Map<string, MockRider>();
  const events: MockEvent[] = [];
  const locks: string[] = [];
  const sqls: string[] = [];

  let txQueue: Promise<void> = Promise.resolve();

  const runQuery = async (
    sql: string,
    params: readonly unknown[] = []
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    sqls.push(normalized);

    if (normalized.includes('FROM orders WHERE id = $1')) {
      const orderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`orders:${orderId}`);
      }
      const order = orders.get(orderId);
      return order ? { rows: [{ ...order }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM payments WHERE order_id = $1')) {
      const status = payments.get(String(params[0]));
      return status ? { rows: [{ status }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith('UPDATE orders SET status = $2')) {
      const order = orders.get(String(params[0]));
      if (order) {
        order.status = String(params[1]);
        order.updated_at = new Date();
      }
      return { rows: [], rowCount: order ? 1 : 0 };
    }

    if (normalized.includes("FROM assignments WHERE order_id = $1 AND status = 'ACTIVE'")) {
      const orderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`assignments:${orderId}`);
      }
      const found = Array.from(assignments.values()).find(
        (a) => a.order_id === orderId && a.status === 'ACTIVE'
      );
      return found
        ? { rows: [{ id: found.id, rider_id: found.rider_id }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith("UPDATE assignments SET status = 'COMPLETED'")) {
      const assignmentId = String(params[0]);
      const found = assignments.get(assignmentId);
      if (found && (!normalized.includes("status = 'ACTIVE'") || found.status === 'ACTIVE')) {
        found.status = 'COMPLETED';
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM riders WHERE id = $1')) {
      const riderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`riders:${riderId}`);
      }
      const rider = riders.get(riderId);
      return rider ? { rows: [{ ...rider }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith('UPDATE riders SET reserved_offers = GREATEST')) {
      const rider = riders.get(String(params[0]));
      const reservedDelta = Number(params[1]);
      const activeDelta = Number(params[2]);
      if (rider) {
        rider.reserved_offers = Math.max(rider.reserved_offers - reservedDelta, 0);
        rider.active_orders = Math.max(rider.active_orders - activeDelta, 0);
      }
      return { rows: [], rowCount: rider ? 1 : 0 };
    }

    if (normalized.startsWith('INSERT INTO order_events')) {
      events.push({
        order_id: String(params[0]),
        status: String(params[1]),
        actor_id: params[2] === null ? null : String(params[2]),
        reason: params[3] === null ? null : String(params[3]),
      });
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`Unexpected SQL query in delivery.test.ts: ${normalized}`);
  };

  // Serialized tx queue simulates Postgres FOR UPDATE lock serialization on orders
  const withTxFn = vi.fn(
    async <T>(fn: (client: { query: typeof runQuery }) => Promise<T>): Promise<T> => {
      const prev = txQueue;
      let release!: () => void;
      txQueue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;

      const ordersBackup = new Map(Array.from(orders.entries()).map(([k, v]) => [k, { ...v }]));
      const assignmentsBackup = new Map(
        Array.from(assignments.entries()).map(([k, v]) => [k, { ...v }])
      );
      const ridersBackup = new Map(Array.from(riders.entries()).map(([k, v]) => [k, { ...v }]));
      const eventsBackup = [...events];

      try {
        return await fn({ query: runQuery });
      } catch (error) {
        orders.clear();
        for (const [k, v] of ordersBackup) orders.set(k, v);
        assignments.clear();
        for (const [k, v] of assignmentsBackup) assignments.set(k, v);
        riders.clear();
        for (const [k, v] of ridersBackup) riders.set(k, v);
        events.length = 0;
        events.push(...eventsBackup);
        throw error;
      } finally {
        release();
      }
    }
  );

  return {
    mockOrders: orders,
    mockPayments: payments,
    mockAssignments: assignments,
    mockRiders: riders,
    mockOrderEvents: events,
    locksObserved: locks,
    sqlObserved: sqls,
    mockWithTx: withTxFn,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: { query: vi.fn(), connect: vi.fn(), end: vi.fn(), on: vi.fn() },
}));

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

vi.mock('../src/redis/client.js', () => ({
  redis: { ping: vi.fn(), status: 'ready', quit: vi.fn(), disconnect: vi.fn() },
  createSubscriber: vi.fn(),
}));

vi.mock('../src/modules/tracking/publisher.js', () => ({
  publishOrderEvent: vi.fn(async () => {}),
  cacheRiderActiveOrder: vi.fn(async () => {}),
  removeRiderActiveOrder: vi.fn(async () => {}),
  getRiderActiveOrders: vi.fn(async () => []),
}));

import { PoolClient } from 'pg';
import { createApp } from '../src/api/app.js';
import { orderRepository } from '../src/modules/orders/repository.js';
import { signToken } from '../src/utils/jwt.js';

describe('C14: Pickup, Delivery & Capacity Release', () => {
  const app = createApp();
  const customerId = randomUUID();
  const restaurantId = randomUUID();
  const riderId = randomUUID();
  const otherRiderId = randomUUID();
  const riderToken = signToken(riderId, 'rider');
  const otherRiderToken = signToken(otherRiderId, 'rider');

  function seedAssignedOrder(opts?: {
    status?: string;
    activeOrders?: number;
    withAssignment?: boolean;
  }) {
    const orderId = randomUUID();
    const assignmentId = randomUUID();
    const now = new Date();

    mockOrders.set(orderId, {
      id: orderId,
      customer_id: customerId,
      restaurant_id: restaurantId,
      status: opts?.status ?? 'READY',
      payment_status: 'SUCCEEDED',
      total_amount_paise: 29900,
      items: null,
      delivery_lat: 12.97,
      delivery_lng: 77.59,
      assigned_rider_id: riderId,
      created_at: now,
      updated_at: now,
    });
    mockPayments.set(orderId, 'SUCCEEDED');
    mockRiders.set(riderId, {
      id: riderId,
      active_orders: opts?.activeOrders ?? 1,
      reserved_offers: 0,
    });

    if (opts?.withAssignment ?? true) {
      mockAssignments.set(assignmentId, {
        id: assignmentId,
        order_id: orderId,
        rider_id: riderId,
        status: 'ACTIVE',
      });
    }

    return { orderId, assignmentId };
  }

  beforeEach(() => {
    mockOrders.clear();
    mockPayments.clear();
    mockAssignments.clear();
    mockRiders.clear();
    mockOrderEvents.length = 0;
    locksObserved.length = 0;
    sqlObserved.length = 0;
    mockWithTx.mockClear();
  });

  it('transitions READY -> PICKED_UP -> DELIVERED, completes assignment, and decrements active_orders once in orders -> assignments -> riders order', async () => {
    const { orderId, assignmentId } = seedAssignedOrder({ status: 'READY', activeOrders: 1 });

    const pickup = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ status: 'PICKED_UP' });

    expect(pickup.status).toBe(200);
    expect(pickup.body).toEqual({ id: orderId, status: 'PICKED_UP' });
    expect(mockAssignments.get(assignmentId)?.status).toBe('ACTIVE');
    expect(mockRiders.get(riderId)?.active_orders).toBe(1);

    locksObserved.length = 0;

    const deliver = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ status: 'DELIVERED' });

    expect(deliver.status).toBe(200);
    expect(deliver.body).toEqual({ id: orderId, status: 'DELIVERED' });
    expect(mockAssignments.get(assignmentId)?.status).toBe('COMPLETED');
    expect(mockRiders.get(riderId)?.active_orders).toBe(0);
    expect(locksObserved).toEqual([
      `orders:${orderId}`,
      `assignments:${orderId}`,
      `riders:${riderId}`,
    ]);
    expect(
      sqlObserved.some((s) =>
        s.includes("UPDATE assignments SET status = 'COMPLETED'") && s.includes("AND status = 'ACTIVE'")
      )
    ).toBe(true);
    expect(mockOrderEvents.map((e) => e.status)).toEqual(['PICKED_UP', 'DELIVERED']);
  });

  it('rejects sequential double delivery with 409 ILLEGAL_TRANSITION without decrementing active_orders again', async () => {
    const { orderId, assignmentId } = seedAssignedOrder({ status: 'PICKED_UP', activeOrders: 2 });

    const first = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ status: 'DELIVERED' });
    expect(first.status).toBe(200);
    expect(mockAssignments.get(assignmentId)?.status).toBe('COMPLETED');
    expect(mockRiders.get(riderId)?.active_orders).toBe(1);

    const second = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ status: 'DELIVERED' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ILLEGAL_TRANSITION');
    expect(mockRiders.get(riderId)?.active_orders).toBe(1);
    expect(mockOrderEvents).toHaveLength(1);
  });

  it('2 parallel DELIVERED requests succeed exactly once and decrement active_orders exactly once', async () => {
    const { orderId, assignmentId } = seedAssignedOrder({ status: 'PICKED_UP', activeOrders: 1 });

    const [resA, resB] = await Promise.all([
      request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: 'DELIVERED' }),
      request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: 'DELIVERED' }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    expect(mockAssignments.get(assignmentId)?.status).toBe('COMPLETED');
    expect(mockRiders.get(riderId)?.active_orders).toBe(0);
    expect(mockOrderEvents).toHaveLength(1);
  });

  it('completeAssignmentById returns false when assignment is already COMPLETED (defense-in-depth)', async () => {
    const { assignmentId } = seedAssignedOrder({ status: 'PICKED_UP', activeOrders: 1 });

    await mockWithTx(async (client: PoolClient) => {
      const first = await orderRepository.completeAssignmentById(assignmentId, client);
      const second = await orderRepository.completeAssignmentById(assignmentId, client);
      expect(first).toBe(true);
      expect(second).toBe(false);
    });
  });

  it('does not decrement active_orders if no ACTIVE assignment row exists on DELIVERED', async () => {
    const { orderId } = seedAssignedOrder({
      status: 'PICKED_UP',
      activeOrders: 1,
      withAssignment: false,
    });

    const res = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ status: 'DELIVERED' });

    expect(res.status).toBe(200);
    expect(mockRiders.get(riderId)?.active_orders).toBe(1);
  });

  it('hides non-assigned riders with 404 ORDER_NOT_FOUND on PICKED_UP and DELIVERED', async () => {
    const { orderId } = seedAssignedOrder({ status: 'PICKED_UP', activeOrders: 1 });

    const res = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${otherRiderToken}`)
      .send({ status: 'DELIVERED' });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    expect(mockRiders.get(riderId)?.active_orders).toBe(1);
  });
});
