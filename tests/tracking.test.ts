import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';

const {
  mockOrders,
  mockHashes,
  mockPublished,
  mockSubscriber,
  mockRedis,
  mockPoolQuery,
} = await vi.hoisted(async () => {
  const { EventEmitter: HoistedEventEmitter } = await import('events');
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface MockTrackableOrder {
    id: string;
    customer_id: string;
    restaurant_id: string;
    assigned_rider_id: string | null;
    status: string;
    payment_status: string;
    delivery_lat: number;
    delivery_lng: number;
    restaurant_lat: number;
    restaurant_lng: number;
  }

  const orders = new Map<string, MockTrackableOrder>();
  const hashes = new Map<string, Record<string, string>>();
  const published: Array<{ channel: string; payload: string }> = [];

  class FakeSubscriber extends HoistedEventEmitter {
    subscribe = vi.fn(async (_channel: string) => 1);
    unsubscribe = vi.fn(async (_channel: string) => 1);
    disconnect = vi.fn(() => {});
  }

  const subscriber = new FakeSubscriber();

  const redisMock = {
    multi: vi.fn(() => {
      const ops: Array<() => [null, string]> = [];
      const pipeline = {
        geoadd: () => {
          ops.push(() => [null, '1']);
          return pipeline;
        },
        set: () => {
          ops.push(() => [null, 'OK']);
          return pipeline;
        },
        hset: (key: string, data: Record<string, string>) => {
          ops.push(() => {
            hashes.set(key, { ...(hashes.get(key) ?? {}), ...data });
            return [null, 'OK'];
          });
          return pipeline;
        },
        expire: () => {
          ops.push(() => [null, '1']);
          return pipeline;
        },
        exec: async () => ops.map((fn) => fn()),
      };
      return pipeline;
    }),
    hgetall: vi.fn(async (key: string) => hashes.get(key) ?? {}),
    hset: vi.fn(async (key: string, field: string, value: string) => {
      const existing = hashes.get(key) ?? {};
      existing[field] = value;
      hashes.set(key, existing);
      return 1;
    }),
    hdel: vi.fn(async (key: string, field: string) => {
      const existing = hashes.get(key);
      if (existing) delete existing[field];
      return 1;
    }),
    publish: vi.fn(async (channel: string, payload: string) => {
      published.push({ channel, payload });
      return 1;
    }),
    exists: vi.fn(async () => 1),
  };

  const poolQuery = vi.fn(async (sql: string, params: readonly unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized.includes('FROM orders o JOIN restaurants r')) {
      const order = orders.get(String(params[0]));
      return order ? { rows: [{ ...order }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    throw new Error(`Unexpected SQL query in tracking.test.ts: ${normalized}`);
  });

  return {
    mockOrders: orders,
    mockHashes: hashes,
    mockPublished: published,
    mockSubscriber: subscriber,
    mockRedis: redisMock,
    mockPoolQuery: poolQuery,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: { query: mockPoolQuery, connect: vi.fn(), end: vi.fn(), on: vi.fn() },
}));

vi.mock('../src/redis/client.js', () => ({
  redis: mockRedis,
  createSubscriber: vi.fn(() => mockSubscriber),
}));

import { createApp } from '../src/api/app.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import { updateRiderLocation } from '../src/modules/riders/location.js';
import { calculateEta } from '../src/modules/tracking/eta.js';
import { publishOrderEvent } from '../src/modules/tracking/publisher.js';
import {
  SSE_KEEPALIVE_INTERVAL_MS,
  streamOrderUpdates,
} from '../src/modules/tracking/sse.js';
import {
  orderEventsChannel,
  riderActiveOrdersKey,
  riderLocationKey,
} from '../src/redis/keys.js';
import { haversineKm } from '../src/utils/haversine.js';
import { signToken } from '../src/utils/jwt.js';

function createFakeSseResponse() {
  const emitter = new EventEmitter();
  const headers = new Map<string, string>();
  const chunks: string[] = [];

  const res = Object.assign(emitter, {
    setHeader: vi.fn((name: string, value: string) => {
      headers.set(name, value);
    }),
    flushHeaders: vi.fn(() => {}),
    write: vi.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: vi.fn(() => {}),
  });

  return { res: res as unknown as Response, emitter, headers, chunks };
}

describe('C16: Real-Time SSE Tracking & ETA', () => {
  const app = createApp();
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const restaurantId = randomUUID();
  const riderId = randomUUID();
  const orderId = randomUUID();

  const otherCustomerToken = signToken(otherCustomerId, 'customer');
  const customerToken = signToken(customerId, 'customer');

  beforeEach(() => {
    mockOrders.clear();
    mockHashes.clear();
    mockPublished.length = 0;
    mockPoolQuery.mockClear();
    mockSubscriber.removeAllListeners();
    mockSubscriber.subscribe.mockClear();
    mockSubscriber.unsubscribe.mockClear();
    mockSubscriber.disconnect.mockClear();
    mockRedis.publish.mockReset();
    mockRedis.publish.mockImplementation(async (channel: string, payload: string) => {
      mockPublished.push({ channel, payload });
      return 1;
    });

    mockOrders.set(orderId, {
      id: orderId,
      customer_id: customerId,
      restaurant_id: restaurantId,
      assigned_rider_id: riderId,
      status: 'READY',
      payment_status: 'SUCCEEDED',
      restaurant_lat: 12.9716,
      restaurant_lng: 77.5946,
      delivery_lat: 12.9916,
      delivery_lng: 77.6146,
    });
  });

  it('calculates Haversine distance and 2-leg pre-pickup vs 1-leg post-pickup ETA accurately', () => {
    expect(haversineKm(12.9716, 77.5946, 12.9716, 77.5946)).toBe(0);
    const legKm = haversineKm(12.9716, 77.5946, 12.9916, 77.6146);
    expect(legKm).toBeGreaterThan(2.5);
    expect(legKm).toBeLessThan(3.5);

    const nowMs = Date.now();
    // Rider starts at restaurant -> restaurant leg is 0, total equals 1-leg delivery
    // Rider starts further away -> 2-leg pre-pickup must be strictly larger than 1-leg post-pickup
    const riderLocation = { lat: 12.9516, lng: 77.5746, timestamp: nowMs };
    const prePickup = calculateEta({
      orderStatus: 'READY',
      restaurant: { lat: 12.9716, lng: 77.5946 },
      delivery: { lat: 12.9916, lng: 77.6146 },
      riderLocation,
      nowMs,
    });
    const postPickup = calculateEta({
      orderStatus: 'PICKED_UP',
      restaurant: { lat: 12.9716, lng: 77.5946 },
      delivery: { lat: 12.9916, lng: 77.6146 },
      riderLocation: { lat: 12.9716, lng: 77.5946, timestamp: nowMs },
      nowMs,
    });

    expect(prePickup?.is_approximate).toBe(true);
    expect(postPickup?.is_approximate).toBe(true);
    expect((prePickup?.minutes ?? 0)).toBeGreaterThan(postPickup?.minutes ?? 0);

    // Missing, stale (>90s), or terminal order returns null ETA
    expect(
      calculateEta({
        orderStatus: 'PICKED_UP',
        restaurant: { lat: 12.9716, lng: 77.5946 },
        delivery: { lat: 12.9916, lng: 77.6146 },
        riderLocation: null,
        nowMs,
      })
    ).toBeNull();
    expect(
      calculateEta({
        orderStatus: 'PICKED_UP',
        restaurant: { lat: 12.9716, lng: 77.5946 },
        delivery: { lat: 12.9916, lng: 77.6146 },
        riderLocation: { lat: 12.9716, lng: 77.5946, timestamp: nowMs - 91_000 },
        nowMs,
      })
    ).toBeNull();
    expect(
      calculateEta({
        orderStatus: 'DELIVERED',
        restaurant: { lat: 12.9716, lng: 77.5946 },
        delivery: { lat: 12.9916, lng: 77.6146 },
        riderLocation,
        nowMs,
      })
    ).toBeNull();
  });

  it('enforces auth (401), UUID validation (400), and participant ownership (404 JSON envelope) before SSE headers', async () => {
    const noAuth = await request(app).get(`/api/orders/${orderId}/track`);
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe('NO_TOKEN');

    const badId = await request(app)
      .get('/api/orders/not-a-uuid/track')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(badId.status).toBe(400);
    expect(badId.body.error.code).toBe('VALIDATION_ERROR');

    const forbidden = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set('Authorization', `Bearer ${otherCustomerToken}`);
    expect(forbidden.status).toBe(404);
    expect(forbidden.headers['content-type']).toContain('application/json');
    expect(forbidden.body.error.code).toBe('ORDER_NOT_FOUND');
    expect(mockSubscriber.subscribe).not.toHaveBeenCalled();
  });

  it('streams immediate snapshot, forwards Pub/Sub events, sends 15s keepalive, and cleans up subscriber on disconnect', async () => {
    vi.useFakeTimers();
    try {
      const nowMs = Date.now();
      mockHashes.set(riderLocationKey(riderId), {
        lat: '12.9816',
        lng: '77.6046',
        ts: String(nowMs),
      });

      const { res, emitter, headers, chunks } = createFakeSseResponse();
      const fakeReq = { log: { warn: vi.fn(), error: vi.fn() } } as unknown as Request;

      await streamOrderUpdates(fakeReq, res, orderId, {
        sub: customerId,
        role: 'customer',
      });

      expect(headers.get('Content-Type')).toBe('text/event-stream');
      expect(headers.get('Cache-Control')).toBe('no-cache');
      expect(headers.get('Connection')).toBe('keep-alive');
      expect(headers.get('X-Accel-Buffering')).toBe('no');

      const channel = orderEventsChannel(orderId);
      expect(mockSubscriber.subscribe).toHaveBeenCalledWith(channel);
      expect(chunks[0]).toContain('event: snapshot\n');
      expect(chunks[0]).toContain(`"order_id":"${orderId}"`);
      expect(chunks[0]).toContain('"is_approximate":true');

      // Forward live Pub/Sub event
      mockSubscriber.emit(
        'message',
        channel,
        JSON.stringify({ type: 'location', data: { lat: 12.985, lng: 77.609, timestamp: nowMs } })
      );
      expect(chunks[1]).toContain('event: location\n');
      expect(chunks[1]).toContain('"lat":12.985');

      // 15-second keepalive ping
      await vi.advanceTimersByTimeAsync(SSE_KEEPALIVE_INTERVAL_MS);
      expect(chunks[2]).toBe(': keepalive\n\n');

      // Disconnect cleans up timer, unsubscribes, and disconnects Redis subscriber
      emitter.emit('close');
      expect(mockSubscriber.unsubscribe).toHaveBeenCalledWith(channel);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);

      const countAfterClose = chunks.length;
      await vi.advanceTimersByTimeAsync(SSE_KEEPALIVE_INTERVAL_MS * 2);
      expect(chunks).toHaveLength(countAfterClose);
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes location and ETA from rider GPS pings strictly using Redis cache (zero SQL queries)', async () => {
    const nowMs = Date.now();
    mockHashes.set(riderActiveOrdersKey(riderId), {
      [orderId]: JSON.stringify({
        order_id: orderId,
        status: 'PICKED_UP',
        restaurant_lat: 12.9716,
        restaurant_lng: 77.5946,
        delivery_lat: 12.9916,
        delivery_lng: 77.6146,
      }),
    });

    await updateRiderLocation(riderId, {
      lat: 12.9816,
      lng: 77.6046,
      timestamp: nowMs,
    });

    // Hot/cold invariant: ZERO Postgres reads or writes on 5s GPS pings
    expect(mockPoolQuery).not.toHaveBeenCalled();

    const channel = orderEventsChannel(orderId);
    expect(mockPublished).toHaveLength(2);
    expect(mockPublished[0].channel).toBe(channel);
    expect(JSON.parse(mockPublished[0].payload)).toEqual({
      type: 'location',
      data: { lat: 12.9816, lng: 77.6046, timestamp: nowMs },
    });
    const etaPayload = JSON.parse(mockPublished[1].payload) as {
      type: string;
      data: { minutes: number; is_approximate: boolean };
    };
    expect(etaPayload.type).toBe('eta');
    expect(etaPayload.data.is_approximate).toBe(true);
    expect(etaPayload.data.minutes).toBeGreaterThanOrEqual(1);
  });

  it('publishOrderEvent isolates Redis Pub/Sub errors without throwing', async () => {
    mockRedis.publish.mockRejectedValueOnce(new Error('redis pubsub hiccup'));
    await expect(
      publishOrderEvent(orderId, 'status', { status: 'READY', timestamp: Date.now() })
    ).resolves.toBeUndefined();
  });

  it('documents GET /api/orders/{id}/track and tracking schemas in OpenAPI spec', () => {
    expect(openApiSpec.paths).toHaveProperty('/api/orders/{id}/track');
    expect(openApiSpec.components.schemas).toHaveProperty('TrackingEta');
    expect(openApiSpec.components.schemas).toHaveProperty('TrackingSnapshotEvent');
  });
});
