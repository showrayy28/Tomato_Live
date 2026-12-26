import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';

const {
  mockOrders,
  mockPayments,
  mockOffers,
  mockAssignments,
  mockRiders,
  mockOrderEvents,
  mockOutbox,
  mockPoolQuery,
  mockWithTx,
  lockObserved,
} = vi.hoisted(() => {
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

  interface MockPayment {
    order_id: string;
    status: string;
  }

  interface MockOffer {
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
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

  interface MockOutbox {
    order_id: string;
  }

  const orders = new Map<string, MockOrder>();
  const payments = new Map<string, MockPayment>();
  const offers: MockOffer[] = [];
  const assignments: MockAssignment[] = [];
  const riders = new Map<string, MockRider>();
  const events: MockEvent[] = [];
  const outbox: MockOutbox[] = [];
  const locks: string[] = [];

  const runQuery = async (
    sql: string,
    params: readonly unknown[] = []
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.includes('FROM orders WHERE id = $1')) {
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`orders:${String(params[0])}`);
      }
      const order = orders.get(String(params[0]));
      return order
        ? { rows: [{ ...order }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM payments WHERE order_id = $1')) {
      const payment = payments.get(String(params[0]));
      return payment
        ? { rows: [{ status: payment.status }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith('UPDATE orders SET status = $2')) {
      const order = orders.get(String(params[0]));
      if (order) {
        order.status = String(params[1]);
        order.updated_at = new Date();
      }
      return { rows: [], rowCount: order ? 1 : 0 };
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

    if (normalized.startsWith('INSERT INTO dispatch_outbox')) {
      outbox.push({ order_id: String(params[0]) });
      return { rows: [], rowCount: 1 };
    }

    if (normalized.includes("FROM offers WHERE order_id = $1 AND status = 'PENDING'")) {
      const orderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`offers:${orderId}`);
      }
      const matched = offers
        .filter((o) => o.order_id === orderId && o.status === 'PENDING')
        .sort((a, b) => a.id.localeCompare(b.id));
      return {
        rows: matched.map((o) => ({ id: o.id, rider_id: o.rider_id })),
        rowCount: matched.length,
      };
    }

    if (normalized.startsWith("UPDATE offers SET status = 'EXPIRED'")) {
      const ids = params[0] as string[];
      let updated = 0;
      for (const offer of offers) {
        if (ids.includes(offer.id)) {
          offer.status = 'EXPIRED';
          updated += 1;
        }
      }
      return { rows: [], rowCount: updated };
    }

    if (normalized.includes("FROM assignments WHERE order_id = $1 AND status = 'ACTIVE'")) {
      const orderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`assignments:${orderId}`);
      }
      const found = assignments.find((a) => a.order_id === orderId && a.status === 'ACTIVE');
      return found
        ? { rows: [{ id: found.id, rider_id: found.rider_id }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith("UPDATE assignments SET status = 'COMPLETED'")) {
      const id = String(params[0]);
      const found = assignments.find((a) => a.id === id);
      if (found) {
        found.status = 'COMPLETED';
      }
      return { rows: [], rowCount: found ? 1 : 0 };
    }

    if (normalized.includes('FROM riders WHERE id = $1')) {
      const riderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`riders:${riderId}`);
      }
      const rider = riders.get(riderId);
      return rider
        ? { rows: [{ ...rider }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith('UPDATE riders SET reserved_offers = GREATEST')) {
      const riderId = String(params[0]);
      const reservedDelta = Number(params[1]);
      const activeDelta = Number(params[2]);
      const rider = riders.get(riderId);
      if (rider) {
        rider.reserved_offers = Math.max(rider.reserved_offers - reservedDelta, 0);
        rider.active_orders = Math.max(rider.active_orders - activeDelta, 0);
      }
      return { rows: [], rowCount: rider ? 1 : 0 };
    }

    throw new Error(`Unexpected SQL query in stateMachine.test.ts: ${normalized}`);
  };

  const poolQuery = vi.fn(runQuery);
  const withTxFn = vi.fn(
    async <T>(fn: (client: { query: typeof runQuery }) => Promise<T>): Promise<T> => {
      return fn({ query: runQuery });
    }
  );

  return {
    mockOrders: orders,
    mockPayments: payments,
    mockOffers: offers,
    mockAssignments: assignments,
    mockRiders: riders,
    mockOrderEvents: events,
    mockOutbox: outbox,
    mockPoolQuery: poolQuery,
    mockWithTx: withTxFn,
    lockObserved: locks,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: { query: mockPoolQuery },
}));

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

vi.mock('../src/modules/tracking/publisher.js', () => ({
  publishOrderEvent: vi.fn(async () => {}),
  cacheRiderActiveOrder: vi.fn(async () => {}),
  removeRiderActiveOrder: vi.fn(async () => {}),
  getRiderActiveOrders: vi.fn(async () => []),
}));

import { createApp } from '../src/api/app.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import { signToken } from '../src/utils/jwt.js';

describe('C08: Order Retrieval & State Machine', () => {
  const app = createApp();
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const restaurantId = randomUUID();
  const riderId = randomUUID();
  const adminId = randomUUID();

  const customerToken = signToken(customerId, 'customer');
  const otherCustomerToken = signToken(otherCustomerId, 'customer');
  const restaurantToken = signToken(restaurantId, 'restaurant');
  const riderToken = signToken(riderId, 'rider');
  const adminToken = signToken(adminId, 'admin');

  function seedOrder(overrides?: {
    id?: string;
    status?: string;
    paymentStatus?: string;
    assignedRiderId?: string | null;
  }): string {
    const id = overrides?.id ?? randomUUID();
    const paymentStatus = overrides?.paymentStatus ?? 'SUCCEEDED';
    const now = new Date();
    mockOrders.set(id, {
      id,
      customer_id: customerId,
      restaurant_id: restaurantId,
      status: overrides?.status ?? 'PLACED',
      payment_status: paymentStatus,
      total_amount_paise: 19900,
      items: [{ name: 'Dosa', quantity: 1, price: 199 }],
      delivery_lat: 12.97,
      delivery_lng: 77.59,
      assigned_rider_id: overrides?.assignedRiderId ?? null,
      created_at: now,
      updated_at: now,
    });
    mockPayments.set(id, { order_id: id, status: paymentStatus });
    return id;
  }

  beforeEach(() => {
    mockOrders.clear();
    mockPayments.clear();
    mockOffers.length = 0;
    mockAssignments.length = 0;
    mockRiders.clear();
    mockOrderEvents.length = 0;
    mockOutbox.length = 0;
    lockObserved.length = 0;
    mockPoolQuery.mockClear();
    mockWithTx.mockClear();
  });

  describe('GET /api/orders/:id', () => {
    it('allows customer, restaurant, assigned rider, and admin to read order', async () => {
      const orderId = seedOrder({ assignedRiderId: riderId });

      for (const token of [customerToken, restaurantToken, riderToken, adminToken]) {
        const res = await request(app)
          .get(`/api/orders/${orderId}`)
          .set('Authorization', `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.body.id).toBe(orderId);
        expect(res.body.total).toBe(199);
        expect(res.body.status).toBe('PLACED');
      }
    });

    it('returns 404 (not 403) for non-participant callers to prevent ID enumeration', async () => {
      const orderId = seedOrder();

      const res = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${otherCustomerToken}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
      expect(typeof res.body.error.request_id).toBe('string');
    });

    it('returns 400 VALIDATION_ERROR for malformed order UUID', async () => {
      const res = await request(app)
        .get('/api/orders/not-a-uuid')
        .set('Authorization', `Bearer ${customerToken}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /api/orders/:id/status', () => {
    it('locks order FOR UPDATE, transitions PLACED -> ACCEPTED -> READY, and writes dispatch_outbox on READY', async () => {
      const orderId = seedOrder({ status: 'PLACED', paymentStatus: 'SUCCEEDED' });

      const acceptRes = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'ACCEPTED' });

      expect(acceptRes.status).toBe(200);
      expect(acceptRes.body).toEqual({ id: orderId, status: 'ACCEPTED' });
      expect(lockObserved).toContain(`orders:${orderId}`);
      expect(mockOutbox).toHaveLength(0);

      const readyRes = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'READY' });

      expect(readyRes.status).toBe(200);
      expect(readyRes.body).toEqual({ id: orderId, status: 'READY' });
      expect(mockOutbox).toEqual([{ order_id: orderId }]);
      expect(mockOrderEvents).toHaveLength(2);
    });

    it('rejects accepting an unpaid order with 409 PAYMENT_REQUIRED', async () => {
      const orderId = seedOrder({ status: 'PLACED', paymentStatus: 'PENDING' });

      const res = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'ACCEPTED' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PAYMENT_REQUIRED');
      expect(mockOrders.get(orderId)?.status).toBe('PLACED');
    });

    it('rejects illegal transitions ACCEPTED -> PICKED_UP and READY -> DELIVERED with 409', async () => {
      const acceptedId = seedOrder({ status: 'ACCEPTED', assignedRiderId: riderId });
      const skipPickup = await request(app)
        .post(`/api/orders/${acceptedId}/status`)
        .set('Authorization', `Bearer ${restaurantToken}`)
        .send({ status: 'PICKED_UP' });

      expect(skipPickup.status).toBe(409);
      expect(skipPickup.body.error.code).toBe('ILLEGAL_TRANSITION');

      const readyId = seedOrder({ status: 'READY', assignedRiderId: riderId });
      const skipToDeliver = await request(app)
        .post(`/api/orders/${readyId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: 'DELIVERED' });

      expect(skipToDeliver.status).toBe(409);
      expect(skipToDeliver.body.error.code).toBe('ILLEGAL_TRANSITION');
    });

    it('allows assigned rider to transition READY -> PICKED_UP -> DELIVERED', async () => {
      const orderId = seedOrder({ status: 'READY', assignedRiderId: riderId });

      const pickedUp = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: 'PICKED_UP' });
      expect(pickedUp.status).toBe(200);
      expect(pickedUp.body.status).toBe('PICKED_UP');

      const delivered = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${riderToken}`)
        .send({ status: 'DELIVERED' });
      expect(delivered.status).toBe(200);
      expect(delivered.body.status).toBe('DELIVERED');
    });

    it('enforces cancellation rules: customer only while PLACED, admin anytime with refund-due note if paid', async () => {
      const placedId = seedOrder({ status: 'PLACED', paymentStatus: 'PENDING' });
      const custCancel = await request(app)
        .post(`/api/orders/${placedId}/status`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ status: 'CANCELLED', reason: 'Changed mind' });
      expect(custCancel.status).toBe(200);
      expect(mockOrderEvents[0].reason).toBe('Changed mind');

      const acceptedId = seedOrder({ status: 'ACCEPTED', paymentStatus: 'SUCCEEDED' });
      const lateCustCancel = await request(app)
        .post(`/api/orders/${acceptedId}/status`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ status: 'CANCELLED' });
      expect(lateCustCancel.status).toBe(403);
      expect(lateCustCancel.body.error.code).toBe('FORBIDDEN');

      const adminCancel = await request(app)
        .post(`/api/orders/${acceptedId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'CANCELLED', reason: 'Kitchen closed' });
      expect(adminCancel.status).toBe(200);
      expect(mockOrderEvents[1].reason).toBe('Kitchen closed (refund due)');
    });

    it('returns 404 when a non-participant tries to change order status', async () => {
      const orderId = seedOrder({ status: 'PLACED' });

      const res = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${otherCustomerToken}`)
        .send({ status: 'CANCELLED' });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    });

    it('releases PENDING offers, ACTIVE assignments, and rider capacity on cancellation in strict lock order', async () => {
      const orderId = seedOrder({
        status: 'READY',
        paymentStatus: 'SUCCEEDED',
        assignedRiderId: riderId,
      });
      const pendingRiderId = randomUUID();
      mockRiders.set(pendingRiderId, { id: pendingRiderId, active_orders: 0, reserved_offers: 1 });
      mockRiders.set(riderId, { id: riderId, active_orders: 1, reserved_offers: 0 });
      mockOffers.push({
        id: randomUUID(),
        order_id: orderId,
        rider_id: pendingRiderId,
        status: 'PENDING',
      });
      mockAssignments.push({
        id: randomUUID(),
        order_id: orderId,
        rider_id: riderId,
        status: 'ACTIVE',
      });

      const res = await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'CANCELLED', reason: 'Customer unreachable' });

      expect(res.status).toBe(200);
      expect(mockOffers[0].status).toBe('EXPIRED');
      expect(mockAssignments[0].status).toBe('COMPLETED');
      expect(mockRiders.get(pendingRiderId)?.reserved_offers).toBe(0);
      expect(mockRiders.get(riderId)?.active_orders).toBe(0);

      // Strict deadlock-free lock ordering: orders -> offers -> assignments -> riders (sorted)
      const sortedRiderLocks = [pendingRiderId, riderId].sort().map((id) => `riders:${id}`);
      expect(lockObserved).toEqual([
        `orders:${orderId}`,
        `offers:${orderId}`,
        `assignments:${orderId}`,
        ...sortedRiderLocks,
      ]);
      expect(mockOrderEvents[0].reason).toBe('Customer unreachable (refund due)');
    });

    it('documents GET /api/orders/{id} and POST /api/orders/{id}/status in OpenAPI spec', () => {
      expect(openApiSpec.paths).toHaveProperty('/api/orders/{id}');
      expect(openApiSpec.paths).toHaveProperty('/api/orders/{id}/status');
      expect(openApiSpec.components.schemas).toHaveProperty('OrderDetail');
      expect(openApiSpec.components.schemas).toHaveProperty('TransitionOrderStatusRequest');
    });
  });
});
