import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';

const {
  mockOrders,
  mockRestaurants,
  mockRiders,
  mockOffers,
  mockAssignments,
  mockGeoRiders,
  mockRedisStrings,
  mockTimeoutAdd,
  mockPoolQuery,
  mockWithTx,
  mockRedis,
  locksObserved,
  sqlObserved,
  redisDuringTx,
} = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('async_hooks');
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface MockOrder {
    id: string;
    restaurant_id: string;
    status: string;
    payment_status: string;
  }

  interface MockRestaurant {
    id: string;
    lat: number;
    lng: number;
  }

  interface MockRider {
    id: string;
    capacity: number;
    active_orders: number;
    reserved_offers: number;
    is_enabled: boolean;
  }

  interface MockOffer {
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
    expires_at: Date;
  }

  const orders = new Map<string, MockOrder>();
  const restaurants = new Map<string, MockRestaurant>();
  const riders = new Map<string, MockRider>();
  const offers: MockOffer[] = [];
  const assignments = new Set<string>();
  const geoRiders: string[] = [];
  const redisStrings = new Map<string, string>();
  const locks: string[] = [];
  const sqls: string[] = [];
  const redisInTx: string[] = [];
  const context = new AsyncLocalStorage<boolean>();

  let txQueue: Promise<void> = Promise.resolve();

  const timeoutAdd = vi.fn(
    async (
      _name: string,
      _data: { offer_id: string },
      _opts: { jobId?: string; delay?: number; removeOnComplete?: boolean; removeOnFail?: number }
    ) => ({ id: _opts.jobId })
  );

  const poolQuery = vi.fn(
    async (
      sql: string,
      params: readonly unknown[] = []
    ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM orders o JOIN restaurants r')) {
        const order = orders.get(String(params[0]));
        if (!order) return { rows: [], rowCount: 0 };
        const restaurant = restaurants.get(order.restaurant_id);
        if (!restaurant) return { rows: [], rowCount: 0 };
        return {
          rows: [
            {
              id: order.id,
              status: order.status,
              payment_status: order.payment_status,
              lat: restaurant.lat,
              lng: restaurant.lng,
            },
          ],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected pool.query in dispatch.test.ts: ${normalized}`);
    }
  );

  const withTxFn = vi.fn(
    async <T>(
      fn: (client: {
        query: (
          sql: string,
          params?: readonly unknown[]
        ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
      }) => Promise<T>
    ): Promise<T> => {
      const releasePrev = txQueue;
      let releaseNext!: () => void;
      txQueue = new Promise<void>((resolve) => {
        releaseNext = resolve;
      });

      await releasePrev;

      const ridersBackup = new Map(
        Array.from(riders.entries()).map(([k, v]) => [k, { ...v }])
      );
      const offersBackup = offers.map((o) => ({ ...o }));

      const query = async (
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

        if (normalized.includes('FROM assignments WHERE order_id = $1')) {
          const orderId = String(params[0]);
          const hasAssignment = assignments.has(orderId);
          const hasPendingOffer = offers.some(
            (o) => o.order_id === orderId && o.status === 'PENDING'
          );
          return hasAssignment || hasPendingOffer
            ? { rows: [{ one: 1 }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }

        if (normalized.includes('FROM riders WHERE id = $1')) {
          const riderId = String(params[0]);
          if (normalized.includes('FOR UPDATE')) {
            locks.push(`riders:${riderId}`);
          }
          const rider = riders.get(riderId);
          return rider ? { rows: [{ ...rider }], rowCount: 1 } : { rows: [], rowCount: 0 };
        }

        if (normalized.startsWith('UPDATE riders SET reserved_offers = reserved_offers + 1')) {
          const riderId = String(params[0]);
          const rider = riders.get(riderId);
          if (rider) {
            if (rider.active_orders + rider.reserved_offers + 1 > rider.capacity) {
              throw Object.assign(new Error('check constraint capacity_check'), {
                code: '23514',
              });
            }
            rider.reserved_offers += 1;
          }
          return { rows: [], rowCount: rider ? 1 : 0 };
        }

        if (normalized.startsWith('INSERT INTO offers')) {
          const orderId = String(params[0]);
          const riderId = String(params[1]);
          const duplicatePending = offers.some(
            (o) => o.order_id === orderId && o.status === 'PENDING'
          );
          if (duplicatePending) {
            throw Object.assign(new Error('unique index offers_pending_unique'), {
              code: '23505',
            });
          }
          const offer: MockOffer = {
            id: crypto.randomUUID(),
            order_id: orderId,
            rider_id: riderId,
            status: 'PENDING',
            expires_at: new Date(Date.now() + 30_000),
          };
          offers.push(offer);
          return { rows: [{ id: offer.id, expires_at: offer.expires_at }], rowCount: 1 };
        }

        throw new Error(`Unexpected tx.query in dispatch.test.ts: ${normalized}`);
      };

      try {
        return await context.run(true, () => fn({ query }));
      } catch (error) {
        riders.clear();
        for (const [k, v] of ridersBackup) riders.set(k, v);
        offers.length = 0;
        offers.push(...offersBackup);
        throw error;
      } finally {
        releaseNext();
      }
    }
  );

  const redisMock = {
    geosearch: vi.fn(async (..._args: readonly unknown[]) => {
      if (context.getStore()) redisInTx.push('geosearch');
      return [...geoRiders];
    }),
    set: vi.fn(async (key: string, value: string, ..._rest: readonly unknown[]) => {
      if (context.getStore()) redisInTx.push('set');
      redisStrings.set(key, value);
      return 'OK';
    }),
    multi: vi.fn(() => {
      const commands: Array<() => [null, number]> = [];
      const pipeline = {
        exists: (key: string) => {
          commands.push(() => [null, redisStrings.has(key) ? 1 : 0]);
          return pipeline;
        },
        del: (key: string) => {
          commands.push(() => [null, redisStrings.delete(key) ? 1 : 0]);
          return pipeline;
        },
        exec: async () => {
          if (context.getStore()) redisInTx.push('multi.exec');
          return commands.map((cmd) => cmd());
        },
      };
      return pipeline;
    }),
  };

  return {
    mockOrders: orders,
    mockRestaurants: restaurants,
    mockRiders: riders,
    mockOffers: offers,
    mockAssignments: assignments,
    mockGeoRiders: geoRiders,
    mockRedisStrings: redisStrings,
    mockTimeoutAdd: timeoutAdd,
    mockPoolQuery: poolQuery,
    mockWithTx: withTxFn,
    mockRedis: redisMock,
    locksObserved: locks,
    sqlObserved: sqls,
    redisDuringTx: redisInTx,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: { query: mockPoolQuery },
}));

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

vi.mock('../src/redis/client.js', () => ({
  redis: mockRedis,
  createSubscriber: vi.fn(),
}));

vi.mock('../src/worker/queues.js', () => ({
  DISPATCH_QUEUE_NAME: 'dispatch',
  TIMEOUT_QUEUE_NAME: 'timeout',
  bullmqConnection: { url: 'redis://localhost:6379', maxRetriesPerRequest: null },
  dispatchJobId: (outboxId: string) => `dispatch-${outboxId}`,
  timeoutJobId: (offerId: string) => `timeout-${offerId}`,
  dispatchQueue: { add: vi.fn(), close: vi.fn() },
  timeoutQueue: { add: mockTimeoutAdd, close: vi.fn() },
}));

import {
  OFFER_TIMEOUT_MS,
  OFFERED_MARKER_TTL_SECONDS,
  findCandidates,
  offeredRiderKey,
  tryReserveOffer,
} from '../src/modules/dispatch/service.js';
import { RIDERS_GEO_KEY, riderHeartbeatKey } from '../src/modules/riders/location.js';
import { dispatchOrder } from '../src/worker/dispatch.js';

describe('C12: Atomic Offer Reservation', () => {
  let orderId: string;
  let restaurantId: string;

  beforeEach(() => {
    mockOrders.clear();
    mockRestaurants.clear();
    mockRiders.clear();
    mockOffers.length = 0;
    mockAssignments.clear();
    mockGeoRiders.length = 0;
    mockRedisStrings.clear();
    locksObserved.length = 0;
    sqlObserved.length = 0;
    redisDuringTx.length = 0;
    mockTimeoutAdd.mockClear();
    mockPoolQuery.mockClear();
    mockWithTx.mockClear();
    mockRedis.geosearch.mockClear();
    mockRedis.set.mockClear();
    mockRedis.multi.mockClear();

    restaurantId = randomUUID();
    orderId = randomUUID();

    mockRestaurants.set(restaurantId, { id: restaurantId, lat: 12.9716, lng: 77.5946 });
    mockOrders.set(orderId, {
      id: orderId,
      restaurant_id: restaurantId,
      status: 'READY',
      payment_status: 'SUCCEEDED',
    });
  });

  function addRider(opts?: {
    capacity?: number;
    activeOrders?: number;
    reservedOffers?: number;
    isEnabled?: boolean;
    online?: boolean;
  }): string {
    const id = randomUUID();
    mockRiders.set(id, {
      id,
      capacity: opts?.capacity ?? 2,
      active_orders: opts?.activeOrders ?? 0,
      reserved_offers: opts?.reservedOffers ?? 0,
      is_enabled: opts?.isEnabled ?? true,
    });
    mockGeoRiders.push(id);
    if (opts?.online ?? true) {
      mockRedisStrings.set(riderHeartbeatKey(id), String(Date.now()));
    }
    return id;
  }

  it('20 parallel dispatch jobs create exactly 1 PENDING offer, 1 timeout job, and zero Redis calls inside SQL tx', async () => {
    for (let i = 0; i < 20; i += 1) {
      addRider({ capacity: 2 });
    }

    const results = await Promise.all(
      Array.from({ length: 20 }, () => dispatchOrder(orderId))
    );

    const successes = results.filter((r) => r.dispatched);
    const skipped = results.filter((r) => !r.dispatched && r.reason === 'ORDER_NOT_ELIGIBLE');

    expect(successes).toHaveLength(1);
    expect(skipped).toHaveLength(19);
    expect(mockOffers).toHaveLength(1);
    expect(mockOffers[0].status).toBe('PENDING');

    const winner = successes[0];
    if (!winner.dispatched) throw new Error('Expected dispatched winner');
    expect(mockRiders.get(winner.riderId)?.reserved_offers).toBe(1);

    // Delayed timeout job scheduled with colon-free ID and 30s delay
    expect(mockTimeoutAdd).toHaveBeenCalledTimes(1);
    expect(mockTimeoutAdd).toHaveBeenCalledWith(
      'timeout',
      { offer_id: winner.offerId },
      expect.objectContaining({
        jobId: `timeout-${winner.offerId}`,
        delay: OFFER_TIMEOUT_MS,
      })
    );

    // Offered marker stored with 24h TTL
    expect(mockRedis.set).toHaveBeenCalledWith(
      offeredRiderKey(orderId, winner.riderId),
      '1',
      'EX',
      OFFERED_MARKER_TTL_SECONDS
    );

    // Strict lock ordering invariant: orders -> riders
    expect(locksObserved[0]).toBe(`orders:${orderId}`);
    expect(locksObserved[1]).toBe(`riders:${winner.riderId}`);

    // Wall-clock clock_timestamp() used for expiry
    expect(sqlObserved.some((s) => s.includes("clock_timestamp() + interval '30 seconds'"))).toBe(
      true
    );

    // Zero Redis calls executed while inside SQL transaction
    expect(redisDuringTx).toHaveLength(0);

    // GEOSEARCH strictly uses longitude FIRST
    expect(mockRedis.geosearch).toHaveBeenCalledWith(
      RIDERS_GEO_KEY,
      'FROMLONLAT',
      77.5946,
      12.9716,
      'BYRADIUS',
      5,
      'km',
      'ASC'
    );
  });

  it('skips offline riders and already-offered riders, then resets markers when all online riders were tried', async () => {
    const offlineRider = addRider({ online: false });
    const riderA = addRider({ online: true });
    const riderB = addRider({ online: true });

    // Mark riderA already offered
    mockRedisStrings.set(offeredRiderKey(orderId, riderA), '1');

    const first = await findCandidates(orderId, 12.9716, 77.5946, 5);
    expect(first).toEqual([riderB]);
    expect(first).not.toContain(offlineRider);

    // Now mark riderB offered too → should reset markers and return both online riders
    mockRedisStrings.set(offeredRiderKey(orderId, riderB), '1');

    const resetRound = await findCandidates(orderId, 12.9716, 77.5946, 5);
    expect(resetRound).toEqual([riderA, riderB]);
    expect(mockRedisStrings.has(offeredRiderKey(orderId, riderA))).toBe(false);
    expect(mockRedisStrings.has(offeredRiderKey(orderId, riderB))).toBe(false);
  });

  it('skips full or disabled riders and reserves the next available candidate', async () => {
    const fullRider = addRider({ capacity: 1, activeOrders: 1 });
    const disabledRider = addRider({ capacity: 2, isEnabled: false });
    const healthyRider = addRider({ capacity: 2, activeOrders: 0 });

    const res = await dispatchOrder(orderId);

    expect(res.dispatched).toBe(true);
    if (!res.dispatched) throw new Error('Expected dispatched result');
    expect(res.riderId).toBe(healthyRider);
    expect(mockRiders.get(fullRider)?.reserved_offers).toBe(0);
    expect(mockRiders.get(disabledRider)?.reserved_offers).toBe(0);
    expect(mockRiders.get(healthyRider)?.reserved_offers).toBe(1);
  });

  it('returns ORDER_NOT_ELIGIBLE for unpaid or non-READY orders without reserving riders', async () => {
    addRider({ capacity: 2 });
    mockOrders.get(orderId)!.payment_status = 'PENDING';

    const unpaid = await dispatchOrder(orderId);
    expect(unpaid).toEqual({ dispatched: false, reason: 'ORDER_NOT_ELIGIBLE' });
    expect(mockOffers).toHaveLength(0);
    expect(mockTimeoutAdd).not.toHaveBeenCalled();

    mockOrders.get(orderId)!.payment_status = 'SUCCEEDED';
    mockOrders.get(orderId)!.status = 'ACCEPTED';

    const notReady = await dispatchOrder(orderId);
    expect(notReady).toEqual({ dispatched: false, reason: 'ORDER_NOT_ELIGIBLE' });
    expect(mockOffers).toHaveLength(0);
  });

  it('gracefully handles Postgres 23505 (offers_pending_unique) and 23514 (capacity_check)', async () => {
    const riderId = addRider({ capacity: 2 });

    // Force 23505 from INSERT INTO offers
    mockWithTx.mockRejectedValueOnce(
      Object.assign(new Error('duplicate pending offer'), { code: '23505' })
    );
    const dupRes = await tryReserveOffer(orderId, riderId);
    expect(dupRes).toEqual({ status: 'ORDER_NOT_ELIGIBLE' });

    // Force 23514 from capacity_check
    mockWithTx.mockRejectedValueOnce(
      Object.assign(new Error('capacity_check violated'), { code: '23514' })
    );
    const capRes = await tryReserveOffer(orderId, riderId);
    expect(capRes).toEqual({ status: 'RIDER_UNAVAILABLE' });
  });
});
