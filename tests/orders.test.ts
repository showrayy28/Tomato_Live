import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';

const {
  mockRestaurants,
  mockOrders,
  mockPayments,
  mockOrderEvents,
  mockIdempotencyKeys,
  mockWithTx,
} = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface MockRestaurant {
    id: string;
    lat: number;
    lng: number;
  }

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
    id: string;
    order_id: string;
    amount_paise: number;
    status: string;
  }

  interface MockOrderEvent {
    id: string;
    order_id: string;
    status: string;
    actor_id: string | null;
    reason: string | null;
  }

  interface MockIdempotencyRow {
    scope: string;
    key: string;
    request_sha256: string;
    response_status: number | null;
    response_body: unknown;
    expires_at: Date;
  }

  const restaurants = new Map<string, MockRestaurant>();
  const orders = new Map<string, MockOrder>();
  const payments: MockPayment[] = [];
  const orderEvents: MockOrderEvent[] = [];
  const idempotencyKeys = new Map<string, MockIdempotencyRow>();

  // Serialize transactions to mimic Postgres unique-index lock waiting on (scope, key)
  let txQueue: Promise<void> = Promise.resolve();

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

      // Snapshot state for atomic rollback on error
      const ordersBackup = new Map(orders);
      const paymentsBackup = [...payments];
      const eventsBackup = [...orderEvents];
      const idempotencyBackup = new Map(
        Array.from(idempotencyKeys.entries()).map(([k, v]) => [k, { ...v }])
      );

      const query = async (
        sql: string,
        params: readonly unknown[] = []
      ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
        const normalized = sql.replace(/\s+/g, ' ').trim();

        if (normalized.startsWith('INSERT INTO idempotency_keys')) {
          const scope = String(params[0]);
          const key = String(params[1]);
          const requestSha256 = String(params[2]);
          const compositeKey = `${scope}:${key}`;
          const existing = idempotencyKeys.get(compositeKey);
          const now = Date.now();
          if (existing && existing.expires_at.getTime() > now) {
            return { rows: [], rowCount: 0 };
          }
          idempotencyKeys.set(compositeKey, {
            scope,
            key,
            request_sha256: requestSha256,
            response_status: null,
            response_body: null,
            expires_at: new Date(now + 24 * 60 * 60 * 1000),
          });
          return { rows: [{ key }], rowCount: 1 };
        }

        if (normalized.includes('FROM idempotency_keys WHERE scope = $1 AND key = $2')) {
          if (!normalized.includes('expires_at > now()')) {
            throw new Error('findIdempotencyKey MUST check expires_at > now()');
          }
          const compositeKey = `${String(params[0])}:${String(params[1])}`;
          const row = idempotencyKeys.get(compositeKey);
          if (!row || row.expires_at.getTime() <= Date.now()) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [
              {
                request_sha256: row.request_sha256,
                response_status: row.response_status,
                response_body: row.response_body,
              },
            ],
            rowCount: 1,
          };
        }

        if (normalized.startsWith('UPDATE idempotency_keys')) {
          const compositeKey = `${String(params[0])}:${String(params[1])}`;
          const row = idempotencyKeys.get(compositeKey);
          if (row) {
            row.response_status = Number(params[2]);
            row.response_body = JSON.parse(String(params[3]));
          }
          return { rows: [], rowCount: row ? 1 : 0 };
        }

        if (normalized.includes('FROM restaurants WHERE id = $1')) {
          const restaurant = restaurants.get(String(params[0]));
          if (!restaurant) {
            return { rows: [], rowCount: 0 };
          }
          return {
            rows: [{ id: restaurant.id, lat: restaurant.lat, lng: restaurant.lng }],
            rowCount: 1,
          };
        }

        if (normalized.startsWith('INSERT INTO orders')) {
          const now = new Date();
          const order: MockOrder = {
            id: crypto.randomUUID(),
            customer_id: String(params[0]),
            restaurant_id: String(params[1]),
            status: 'PLACED',
            payment_status: 'PENDING',
            total_amount_paise: Number(params[2]),
            items: params[3] ? JSON.parse(String(params[3])) : null,
            delivery_lat: Number(params[4]),
            delivery_lng: Number(params[5]),
            assigned_rider_id: null,
            created_at: now,
            updated_at: now,
          };
          orders.set(order.id, order);
          return { rows: [{ ...order }], rowCount: 1 };
        }

        if (normalized.startsWith('INSERT INTO payments')) {
          payments.push({
            id: crypto.randomUUID(),
            order_id: String(params[0]),
            amount_paise: Number(params[1]),
            status: 'PENDING',
          });
          return { rows: [], rowCount: 1 };
        }

        if (normalized.startsWith('INSERT INTO order_events')) {
          orderEvents.push({
            id: crypto.randomUUID(),
            order_id: String(params[0]),
            status: String(params[1]),
            actor_id: params[2] === null ? null : String(params[2]),
            reason: params[3] === null ? null : String(params[3]),
          });
          return { rows: [], rowCount: 1 };
        }

        throw new Error(`Unexpected SQL query in orders.test.ts: ${normalized}`);
      };

      try {
        return await fn({ query });
      } catch (error) {
        orders.clear();
        for (const [k, v] of ordersBackup) orders.set(k, v);
        payments.length = 0;
        payments.push(...paymentsBackup);
        orderEvents.length = 0;
        orderEvents.push(...eventsBackup);
        idempotencyKeys.clear();
        for (const [k, v] of idempotencyBackup) idempotencyKeys.set(k, v);
        throw error;
      } finally {
        releaseNext();
      }
    }
  );

  return {
    mockRestaurants: restaurants,
    mockOrders: orders,
    mockPayments: payments,
    mockOrderEvents: orderEvents,
    mockIdempotencyKeys: idempotencyKeys,
    mockWithTx: withTxFn,
  };
});

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

import { createApp } from '../src/api/app.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import { hashRequest } from '../src/utils/crypto.js';
import { signToken } from '../src/utils/jwt.js';

describe('C07: Idempotent Order Creation', () => {
  const app = createApp();
  const restaurantId = randomUUID();
  const customerId = randomUUID();
  const customerToken = signToken(customerId, 'customer');

  beforeEach(() => {
    mockRestaurants.clear();
    mockOrders.clear();
    mockPayments.length = 0;
    mockOrderEvents.length = 0;
    mockIdempotencyKeys.clear();
    mockWithTx.mockClear();

    mockRestaurants.set(restaurantId, {
      id: restaurantId,
      lat: 12.9716,
      lng: 77.5946,
    });
  });

  it('hashRequest sorts nested object keys deterministically', () => {
    const hashA = hashRequest({
      b: 2,
      a: { z: 1, y: 2 },
      items: [{ name: 'Pizza', price: 100 }],
    });
    const hashB = hashRequest({
      a: { y: 2, z: 1 },
      items: [{ price: 100, name: 'Pizza' }],
      b: 2,
    });
    const hashC = hashRequest({
      a: { y: 2, z: 99 },
      items: [{ name: 'Pizza', price: 100 }],
      b: 2,
    });

    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
  });

  it('enforces authentication and customer role on POST /api/orders', async () => {
    const noAuth = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ restaurant_id: restaurantId, total: 100 });
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe('NO_TOKEN');

    const riderToken = signToken(randomUUID(), 'rider');
    const wrongRole = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${riderToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ restaurant_id: restaurantId, total: 100 });
    expect(wrongRole.status).toBe(403);
    expect(wrongRole.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects missing Idempotency-Key with uniform 400 error envelope', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ restaurant_id: restaurantId, total: 100 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');
    expect(typeof res.body.error.request_id).toBe('string');
  });

  it('creates PLACED order, PENDING payment in integer paise, and PLACED event atomically', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'order-key-1')
      .send({
        restaurant_id: restaurantId,
        total: 249.5,
        items: [{ name: 'Paneer Roll', quantity: 2, price: 124.75 }],
        delivery: { lat: 12.98, lng: 77.6 },
      });

    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['id', 'status', 'total']);
    expect(res.body.status).toBe('PLACED');
    expect(res.body.total).toBe(249.5);
    expect(res.headers['idempotency-replayed']).toBeUndefined();

    expect(mockOrders.size).toBe(1);
    const createdOrder = mockOrders.get(res.body.id as string);
    expect(createdOrder?.total_amount_paise).toBe(24950);
    expect(createdOrder?.delivery_lat).toBe(12.98);
    expect(createdOrder?.delivery_lng).toBe(77.6);

    expect(mockPayments).toHaveLength(1);
    expect(mockPayments[0].order_id).toBe(res.body.id);
    expect(mockPayments[0].amount_paise).toBe(24950);
    expect(mockPayments[0].status).toBe('PENDING');

    expect(mockOrderEvents).toHaveLength(1);
    expect(mockOrderEvents[0].status).toBe('PLACED');
    expect(mockOrderEvents[0].actor_id).toBe(customerId);
  });

  it('accepts tolerant aliases, computes total from items, and defaults delivery to restaurant coords', async () => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'alias-key-1')
      .send({
        restaurantId,
        items: [
          { name: 'Biryani', quantity: 1, price: 180 },
          { name: 'Raita', quantity: 2, price: 35 },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.total).toBe(250);

    const createdOrder = mockOrders.get(res.body.id as string);
    expect(createdOrder?.delivery_lat).toBe(12.9716);
    expect(createdOrder?.delivery_lng).toBe(77.5946);
  });

  it('10 parallel identical requests create exactly 1 order, 1 payment, and 1 event', async () => {
    const key = randomUUID();
    const payload = {
      restaurant_id: restaurantId,
      total: 320,
      delivery: { lat: 12.975, lng: 77.599 },
    };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${customerToken}`)
          .set('Idempotency-Key', key)
          .send(payload)
      )
    );

    for (const res of responses) {
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('PLACED');
      expect(res.body.total).toBe(320);
    }

    const uniqueOrderIds = new Set(responses.map((r) => r.body.id as string));
    expect(uniqueOrderIds.size).toBe(1);
    expect(mockOrders.size).toBe(1);
    expect(mockPayments).toHaveLength(1);
    expect(mockOrderEvents).toHaveLength(1);
  });

  it('treats semantically identical alias payload as replay instead of conflict', async () => {
    const key = 'semantic-key-1';

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({
        restaurant_id: restaurantId,
        total: 150,
        delivery: { lat: 12.97, lng: 77.59 },
      });

    const second = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({
        delivery: { longitude: 77.59, latitude: 12.97 },
        amount: 150,
        restaurantId,
      });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(mockOrders.size).toBe(1);
  });

  it('returns 409 IDEMPOTENCY_CONFLICT when payload changes under the same key', async () => {
    const key = 'conflict-key-1';

    await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({ restaurant_id: restaurantId, total: 100 });

    const conflict = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({ restaurant_id: restaurantId, total: 200 });

    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(typeof conflict.body.error.request_id).toBe('string');
    expect(mockOrders.size).toBe(1);
  });

  it('scopes idempotency keys per customer', async () => {
    const otherCustomerToken = signToken(randomUUID(), 'customer');
    const sharedKey = 'shared-across-customers';

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', sharedKey)
      .send({ restaurant_id: restaurantId, total: 120 });

    const second = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${otherCustomerToken}`)
      .set('Idempotency-Key', sharedKey)
      .send({ restaurant_id: restaurantId, total: 120 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.id).not.toBe(second.body.id);
    expect(mockOrders.size).toBe(2);
  });

  it('returns 404 RESTAURANT_NOT_FOUND and rolls back reserved idempotency key', async () => {
    const missingRestaurantId = randomUUID();
    const key = 'rollback-key-1';

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({ restaurant_id: missingRestaurantId, total: 100 });

    expect(first.status).toBe(404);
    expect(first.body.error.code).toBe('RESTAURANT_NOT_FOUND');
    expect(mockIdempotencyKeys.size).toBe(0);
    expect(mockOrders.size).toBe(0);
  });

  it('replaces an expired idempotency key (>24h old) and creates a new order cleanly', async () => {
    const key = 'expiring-key-1';

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({ restaurant_id: restaurantId, total: 100 });
    expect(first.status).toBe(201);

    // Expire the stored idempotency row
    const stored = mockIdempotencyKeys.get(`${customerId}:${key}`);
    expect(stored).toBeDefined();
    stored!.expires_at = new Date(Date.now() - 1000);

    const second = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', key)
      .send({ restaurant_id: restaurantId, total: 250 });

    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.total).toBe(250);
    expect(second.headers['idempotency-replayed']).toBeUndefined();
    expect(mockOrders.size).toBe(2);
  });

  it('documents POST /api/orders in OpenAPI spec', () => {
    expect(openApiSpec.paths).toHaveProperty('/api/orders');
    expect(openApiSpec.components.schemas).toHaveProperty('CreateOrderRequest');
    expect(openApiSpec.components.schemas).toHaveProperty('OrderSummary');
  });
});
