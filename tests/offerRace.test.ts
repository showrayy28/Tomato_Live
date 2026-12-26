import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';

const {
  mockOrders,
  mockOffers,
  mockRiders,
  mockAssignments,
  mockOutbox,
  locksObserved,
  sqlObserved,
  clockState,
  mockPoolQuery,
  mockWithTx,
} = await vi.hoisted(async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface MockOrder {
    id: string;
    status: string;
    payment_status: string;
    assigned_rider_id: string | null;
    updated_at: Date;
  }

  interface MockOffer {
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
    expires_at: Date;
    created_at: Date;
  }

  interface MockRider {
    id: string;
    capacity: number;
    active_orders: number;
    reserved_offers: number;
  }

  interface MockAssignment {
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
  }

  interface MockOutbox {
    id: string;
    order_id: string;
    published_at: Date | null;
  }

  const orders = new Map<string, MockOrder>();
  const offers = new Map<string, MockOffer>();
  const riders = new Map<string, MockRider>();
  const assignments = new Map<string, MockAssignment>();
  const outbox: MockOutbox[] = [];
  const locks: string[] = [];
  const sqls: string[] = [];
  const clock = { nowMs: Date.now() };

  let txQueue: Promise<void> = Promise.resolve();

  const runQuery = async (
    sql: string,
    params: readonly unknown[] = []
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    sqls.push(normalized);

    if (normalized.startsWith('SELECT id AS offer_id, order_id FROM offers')) {
      const riderId = String(params[0]);
      const matched = Array.from(offers.values())
        .filter(
          (o) =>
            o.rider_id === riderId &&
            o.status === 'PENDING' &&
            o.expires_at.getTime() > clock.nowMs
        )
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
        .map((o) => ({ offer_id: o.id, order_id: o.order_id }));
      return { rows: matched, rowCount: matched.length };
    }

    if (normalized.startsWith('SELECT id FROM offers WHERE status = \'PENDING\' AND expires_at <= clock_timestamp()')) {
      const limit = Number(params[0] ?? 50);
      const overdue = Array.from(offers.values())
        .filter((o) => o.status === 'PENDING' && o.expires_at.getTime() <= clock.nowMs)
        .sort((a, b) => a.expires_at.getTime() - b.expires_at.getTime())
        .slice(0, limit)
        .map((o) => ({ id: o.id }));
      return { rows: overdue, rowCount: overdue.length };
    }

    if (normalized.startsWith('SELECT o.id FROM orders o WHERE o.status = \'READY\'')) {
      const limit = Number(params[0] ?? 50);
      const stuck = Array.from(orders.values())
        .filter((o) => {
          if (o.status !== 'READY' || o.payment_status !== 'SUCCEEDED' || o.assigned_rider_id !== null) {
            return false;
          }
          const hasPendingOffer = Array.from(offers.values()).some(
            (of) => of.order_id === o.id && of.status === 'PENDING'
          );
          const hasAssignment = Array.from(assignments.values()).some(
            (a) => a.order_id === o.id
          );
          const hasUnpublishedOutbox = outbox.some(
            (d) => d.order_id === o.id && d.published_at === null
          );
          return !hasPendingOffer && !hasAssignment && !hasUnpublishedOutbox;
        })
        .sort((a, b) => a.updated_at.getTime() - b.updated_at.getTime())
        .slice(0, limit)
        .map((o) => ({ id: o.id }));
      return { rows: stuck, rowCount: stuck.length };
    }

    if (normalized.startsWith('SELECT order_id FROM offers WHERE id = $1')) {
      const offer = offers.get(String(params[0]));
      return offer ? { rows: [{ order_id: offer.order_id }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM orders WHERE id = $1')) {
      const orderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`orders:${orderId}`);
      }
      const order = orders.get(orderId);
      return order ? { rows: [{ ...order }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM offers WHERE id = $1')) {
      const offerId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`offers:${offerId}`);
      }
      const offer = offers.get(offerId);
      return offer ? { rows: [{ ...offer }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized.includes('FROM riders WHERE id = $1')) {
      const riderId = String(params[0]);
      if (normalized.includes('FOR UPDATE')) {
        locks.push(`riders:${riderId}`);
      }
      const rider = riders.get(riderId);
      return rider ? { rows: [{ ...rider }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (normalized === 'SELECT clock_timestamp() AS now') {
      return { rows: [{ now: new Date(clock.nowMs) }], rowCount: 1 };
    }

    if (normalized.startsWith("UPDATE offers SET status = '")) {
      const offerId = String(params[0]);
      const match = normalized.match(/SET status = '([A-Z]+)'/);
      const offer = offers.get(offerId);
      if (offer && match) {
        offer.status = match[1];
      }
      return { rows: [], rowCount: offer ? 1 : 0 };
    }

    if (normalized.startsWith('UPDATE riders SET reserved_offers = GREATEST(reserved_offers - 1, 0), active_orders = active_orders + 1')) {
      const rider = riders.get(String(params[0]));
      if (rider) {
        const nextReserved = Math.max(rider.reserved_offers - 1, 0);
        const nextActive = rider.active_orders + 1;
        if (nextReserved + nextActive > rider.capacity) {
          throw Object.assign(new Error('check constraint capacity_check'), { code: '23514' });
        }
        rider.reserved_offers = nextReserved;
        rider.active_orders = nextActive;
      }
      return { rows: [], rowCount: rider ? 1 : 0 };
    }

    if (normalized.startsWith('UPDATE riders SET reserved_offers = GREATEST(reserved_offers - 1, 0) WHERE id = $1')) {
      const rider = riders.get(String(params[0]));
      if (rider) {
        rider.reserved_offers = Math.max(rider.reserved_offers - 1, 0);
      }
      return { rows: [], rowCount: rider ? 1 : 0 };
    }

    if (normalized.startsWith('INSERT INTO assignments')) {
      const orderId = String(params[0]);
      const riderId = String(params[1]);
      if (Array.from(assignments.values()).some((a) => a.order_id === orderId)) {
        throw Object.assign(new Error('duplicate key assignments_order_id_key'), { code: '23505' });
      }
      const id = crypto.randomUUID();
      assignments.set(id, { id, order_id: orderId, rider_id: riderId, status: 'ACTIVE' });
      return { rows: [{ id }], rowCount: 1 };
    }

    if (normalized.startsWith('UPDATE orders SET assigned_rider_id = $2')) {
      const order = orders.get(String(params[0]));
      if (order) {
        order.assigned_rider_id = String(params[1]);
        order.updated_at = new Date(clock.nowMs);
      }
      return { rows: [], rowCount: order ? 1 : 0 };
    }

    if (normalized.startsWith('INSERT INTO dispatch_outbox (order_id) SELECT $1')) {
      const orderId = String(params[0]);
      const existsUnpublished = outbox.some((d) => d.order_id === orderId && d.published_at === null);
      if (existsUnpublished) {
        return { rows: [], rowCount: 0 };
      }
      outbox.push({ id: crypto.randomUUID(), order_id: orderId, published_at: null });
      return { rows: [], rowCount: 1 };
    }

    if (normalized.startsWith('INSERT INTO dispatch_outbox (order_id) VALUES ($1)')) {
      outbox.push({ id: crypto.randomUUID(), order_id: String(params[0]), published_at: null });
      return { rows: [], rowCount: 1 };
    }

    throw new Error(`Unexpected SQL query in offerRace.test.ts: ${normalized}`);
  };

  const poolQuery = vi.fn(runQuery);

  // Serialized tx queue simulates Postgres row-level locking on orders -> offers -> riders
  const withTxFn = vi.fn(
    async <T>(fn: (client: { query: typeof runQuery }) => Promise<T>): Promise<T> => {
      const prev = txQueue;
      let release!: () => void;
      txQueue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;

      const ordersBackup = new Map(Array.from(orders.entries()).map(([k, v]) => [k, { ...v }]));
      const offersBackup = new Map(Array.from(offers.entries()).map(([k, v]) => [k, { ...v }]));
      const ridersBackup = new Map(Array.from(riders.entries()).map(([k, v]) => [k, { ...v }]));
      const assignmentsBackup = new Map(Array.from(assignments.entries()).map(([k, v]) => [k, { ...v }]));
      const outboxBackup = outbox.map((d) => ({ ...d }));

      try {
        return await fn({ query: runQuery });
      } catch (error) {
        orders.clear();
        for (const [k, v] of ordersBackup) orders.set(k, v);
        offers.clear();
        for (const [k, v] of offersBackup) offers.set(k, v);
        riders.clear();
        for (const [k, v] of ridersBackup) riders.set(k, v);
        assignments.clear();
        for (const [k, v] of assignmentsBackup) assignments.set(k, v);
        outbox.length = 0;
        outbox.push(...outboxBackup);
        throw error;
      } finally {
        release();
      }
    }
  );

  return {
    mockOrders: orders,
    mockOffers: offers,
    mockRiders: riders,
    mockAssignments: assignments,
    mockOutbox: outbox,
    locksObserved: locks,
    sqlObserved: sqls,
    clockState: clock,
    mockPoolQuery: poolQuery,
    mockWithTx: withTxFn,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: { query: mockPoolQuery },
}));

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

vi.mock('../src/redis/client.js', () => ({
  redis: { multi: vi.fn(), exists: vi.fn(), hgetall: vi.fn() },
  createSubscriber: vi.fn(),
}));

vi.mock('../src/modules/tracking/publisher.js', () => ({
  publishOrderEvent: vi.fn(async () => {}),
  cacheRiderActiveOrder: vi.fn(async () => {}),
  removeRiderActiveOrder: vi.fn(async () => {}),
  getRiderActiveOrders: vi.fn(async () => []),
}));

import { createApp } from '../src/api/app.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import { acceptOffer, expireOffer } from '../src/modules/offers/service.js';
import { reconcileOnce } from '../src/worker/reconciler.js';
import { signToken } from '../src/utils/jwt.js';

describe('C13: Offer Accept, Decline, Timeout & Reconciler', () => {
  const app = createApp();
  const riderId = randomUUID();
  const otherRiderId = randomUUID();
  const riderToken = signToken(riderId, 'rider');
  const otherRiderToken = signToken(otherRiderId, 'rider');

  function seedScenario(opts?: {
    orderStatus?: string;
    paymentStatus?: string;
    offerStatus?: string;
    expiresInMs?: number;
    reservedOffers?: number;
    activeOrders?: number;
    capacity?: number;
    offerRiderId?: string;
  }) {
    const orderId = randomUUID();
    const offerId = randomUUID();
    const targetRiderId = opts?.offerRiderId ?? riderId;

    mockOrders.set(orderId, {
      id: orderId,
      status: opts?.orderStatus ?? 'READY',
      payment_status: opts?.paymentStatus ?? 'SUCCEEDED',
      assigned_rider_id: null,
      updated_at: new Date(clockState.nowMs),
    });

    mockRiders.set(targetRiderId, {
      id: targetRiderId,
      capacity: opts?.capacity ?? 2,
      active_orders: opts?.activeOrders ?? 0,
      reserved_offers: opts?.reservedOffers ?? 1,
    });

    mockOffers.set(offerId, {
      id: offerId,
      order_id: orderId,
      rider_id: targetRiderId,
      status: opts?.offerStatus ?? 'PENDING',
      expires_at: new Date(clockState.nowMs + (opts?.expiresInMs ?? 30_000)),
      created_at: new Date(clockState.nowMs),
    });

    return { orderId, offerId, riderId: targetRiderId };
  }

  beforeEach(() => {
    mockOrders.clear();
    mockOffers.clear();
    mockRiders.clear();
    mockAssignments.clear();
    mockOutbox.length = 0;
    locksObserved.length = 0;
    sqlObserved.length = 0;
    clockState.nowMs = Date.now();
    mockPoolQuery.mockClear();
    mockWithTx.mockClear();
  });

  it('GET /api/riders/:id/offers returns verbatim unexpired PENDING offers and enforces self-ownership', async () => {
    const active = seedScenario({ expiresInMs: 20_000 });
    seedScenario({ expiresInMs: -1_000 }); // expired
    seedScenario({ offerStatus: 'DECLINED', expiresInMs: 20_000 }); // closed
    seedScenario({ offerRiderId: otherRiderId, expiresInMs: 20_000 }); // other rider

    const unauth = await request(app).get(`/api/riders/${riderId}/offers`);
    expect(unauth.status).toBe(401);
    expect(unauth.body.error.code).toBe('NO_TOKEN');

    const cross = await request(app)
      .get(`/api/riders/${otherRiderId}/offers`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(cross.status).toBe(403);
    expect(cross.body.error.code).toBe('FORBIDDEN');

    const res = await request(app)
      .get(`/api/riders/${riderId}/offers`)
      .set('Authorization', `Bearer ${riderToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      offers: [{ offer_id: active.offerId, order_id: active.orderId }],
    });
  });

  it('accept vs timeout race has strictly ONE winner (accept wins before expiry, lock order orders -> offers -> riders)', async () => {
    const { orderId, offerId } = seedScenario({ expiresInMs: 100 });

    const [acceptResult, timeoutResult] = await Promise.allSettled([
      acceptOffer(offerId, riderId),
      expireOffer(offerId),
    ]);

    expect(acceptResult.status).toBe('fulfilled');
    expect(timeoutResult.status).toBe('fulfilled');
    if (timeoutResult.status === 'fulfilled') {
      expect(timeoutResult.value).toEqual({ expired: false, reason: 'ALREADY_CLOSED' });
    }

    expect(mockOffers.get(offerId)?.status).toBe('ACCEPTED');
    expect(mockRiders.get(riderId)?.reserved_offers).toBe(0);
    expect(mockRiders.get(riderId)?.active_orders).toBe(1);
    expect(mockOrders.get(orderId)?.assigned_rider_id).toBe(riderId);
    expect(mockAssignments.size).toBe(1);
    expect(mockOutbox).toHaveLength(0);

    // Both transactions strictly locked orders -> offers -> riders
    expect(locksObserved.slice(0, 3)).toEqual([
      `orders:${orderId}`,
      `offers:${offerId}`,
      `riders:${riderId}`,
    ]);
    expect(locksObserved.slice(3, 6)).toEqual([
      `orders:${orderId}`,
      `offers:${offerId}`,
      `riders:${riderId}`,
    ]);
    expect(sqlObserved.some((s) => s.includes('clock_timestamp()'))).toBe(true);
  });

  it('accept vs timeout race at expiry boundary lets timeout win and rejects late accept with 409 OFFER_CLOSED', async () => {
    const { orderId, offerId } = seedScenario({ expiresInMs: 10 });
    clockState.nowMs += 10; // exact expiry boundary: now >= expires_at

    const [timeoutResult, acceptResult] = await Promise.allSettled([
      expireOffer(offerId),
      acceptOffer(offerId, riderId),
    ]);

    expect(timeoutResult.status).toBe('fulfilled');
    if (timeoutResult.status === 'fulfilled') {
      expect(timeoutResult.value).toEqual({
        expired: true,
        offerId,
        orderId,
        requeued: true,
      });
    }
    expect(acceptResult.status).toBe('rejected');

    expect(mockOffers.get(offerId)?.status).toBe('EXPIRED');
    expect(mockRiders.get(riderId)?.reserved_offers).toBe(0);
    expect(mockRiders.get(riderId)?.active_orders).toBe(0);
    expect(mockAssignments.size).toBe(0);
    expect(mockOutbox).toHaveLength(1);
    expect(mockOutbox[0].order_id).toBe(orderId);
  });

  it('POST /api/riders/:id/offers/:offerId/accept enforces expiry (409), ownership (403), READY check (409), and 23505 guard', async () => {
    const expired = seedScenario({ expiresInMs: -500 });
    const lateRes = await request(app)
      .post(`/api/riders/${riderId}/offers/${expired.offerId}/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(lateRes.status).toBe(409);
    expect(lateRes.body.error.code).toBe('OFFER_EXPIRED');
    expect(mockAssignments.size).toBe(0);

    const foreign = seedScenario({ offerRiderId: otherRiderId });
    const forbiddenRes = await request(app)
      .post(`/api/riders/${riderId}/offers/${foreign.offerId}/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.body.error.code).toBe('FORBIDDEN');

    const cancelledOrder = seedScenario({ orderStatus: 'CANCELLED' });
    const notReadyRes = await request(app)
      .post(`/api/riders/${riderId}/offers/${cancelledOrder.offerId}/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(notReadyRes.status).toBe(409);
    expect(notReadyRes.body.error.code).toBe('ORDER_NOT_READY');

    const badUuid = await request(app)
      .post(`/api/riders/${riderId}/offers/not-a-uuid/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(badUuid.status).toBe(400);
    expect(badUuid.body.error.code).toBe('VALIDATION_ERROR');

    // Existing assignment triggers 23505 -> 409 ALREADY_ASSIGNED rollback
    const dup = seedScenario({ expiresInMs: 20_000 });
    mockAssignments.set(randomUUID(), {
      id: randomUUID(),
      order_id: dup.orderId,
      rider_id: otherRiderId,
      status: 'ACTIVE',
    });
    const dupRes = await request(app)
      .post(`/api/riders/${riderId}/offers/${dup.offerId}/accept`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('ALREADY_ASSIGNED');
    expect(mockOffers.get(dup.offerId)?.status).toBe('PENDING');
    expect(mockRiders.get(riderId)?.reserved_offers).toBe(1);
  });

  it('POST /api/riders/:id/offers/:offerId/decline releases reserved_offers, re-queues outbox, and blocks replay', async () => {
    const scenario = seedScenario({ expiresInMs: 25_000 });

    const forbidden = await request(app)
      .post(`/api/riders/${otherRiderId}/offers/${scenario.offerId}/decline`)
      .set('Authorization', `Bearer ${otherRiderToken}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');

    const first = await request(app)
      .post(`/api/riders/${riderId}/offers/${scenario.offerId}/decline`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ declined: true, offer_id: scenario.offerId });
    expect(mockOffers.get(scenario.offerId)?.status).toBe('DECLINED');
    expect(mockRiders.get(riderId)?.reserved_offers).toBe(0);
    expect(mockOutbox).toHaveLength(1);
    expect(mockOutbox[0].order_id).toBe(scenario.orderId);

    const replay = await request(app)
      .post(`/api/riders/${riderId}/offers/${scenario.offerId}/decline`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe('OFFER_CLOSED');
    expect(mockOutbox).toHaveLength(1);
  });

  it('reconcileOnce expires overdue offers via expireOffer (no reserved_offers leak) and recovers stuck READY orders without spam', async () => {
    // 1. Overdue offer (simulates lost BullMQ timeout job)
    const overdue = seedScenario({ expiresInMs: -5_000, reservedOffers: 1 });

    // 2. Stuck READY paid order with no offer, assignment, or outbox row
    const stuckOrderId = randomUUID();
    mockOrders.set(stuckOrderId, {
      id: stuckOrderId,
      status: 'READY',
      payment_status: 'SUCCEEDED',
      assigned_rider_id: null,
      updated_at: new Date(clockState.nowMs - 10_000),
    });

    // 3. READY order that already has an unpublished outbox row (must NOT spam)
    const queuedOrderId = randomUUID();
    mockOrders.set(queuedOrderId, {
      id: queuedOrderId,
      status: 'READY',
      payment_status: 'SUCCEEDED',
      assigned_rider_id: null,
      updated_at: new Date(clockState.nowMs - 10_000),
    });
    mockOutbox.push({ id: randomUUID(), order_id: queuedOrderId, published_at: null });

    const summary = await reconcileOnce(50);

    expect(summary).toEqual({ expiredOffers: 1, requeuedOrders: 1 });
    expect(mockOffers.get(overdue.offerId)?.status).toBe('EXPIRED');
    expect(mockRiders.get(riderId)?.reserved_offers).toBe(0);
    expect(mockOutbox.map((d) => d.order_id).sort()).toEqual(
      [overdue.orderId, queuedOrderId, stuckOrderId].sort()
    );

    // Running reconciler immediately again must be a clean no-op
    const secondSummary = await reconcileOnce(50);
    expect(secondSummary).toEqual({ expiredOffers: 0, requeuedOrders: 0 });
  });

  it('documents offer endpoints and schemas in OpenAPI spec', () => {
    expect(openApiSpec.paths).toHaveProperty('/api/riders/{id}/offers');
    expect(openApiSpec.paths).toHaveProperty('/api/riders/{id}/offers/{offerId}/accept');
    expect(openApiSpec.paths).toHaveProperty('/api/riders/{id}/offers/{offerId}/decline');
    expect(openApiSpec.components.schemas).toHaveProperty('OfferItem');
    expect(openApiSpec.components.schemas).toHaveProperty('RiderOffersResponse');
    expect(openApiSpec.components.schemas).toHaveProperty('AcceptOfferResponse');
    expect(openApiSpec.components.schemas).toHaveProperty('DeclineOfferResponse');
  });
});
