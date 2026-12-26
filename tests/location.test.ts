import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'crypto';

const { mockRedisOps, mockStrings, mockHashes, mockRedis, mockPoolQuery } = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  const ops: Array<{ op: string; args: readonly unknown[] }> = [];
  const strings = new Map<string, string>();
  const hashes = new Map<string, Record<string, string>>();

  const redisMock = {
    multi: vi.fn(() => {
      const pipeline = {
        geoadd: (...args: readonly unknown[]) => {
          ops.push({ op: 'geoadd', args });
          return pipeline;
        },
        set: (...args: readonly unknown[]) => {
          ops.push({ op: 'set', args });
          strings.set(String(args[0]), String(args[1]));
          return pipeline;
        },
        hset: (...args: readonly unknown[]) => {
          ops.push({ op: 'hset', args });
          hashes.set(String(args[0]), args[1] as Record<string, string>);
          return pipeline;
        },
        expire: (...args: readonly unknown[]) => {
          ops.push({ op: 'expire', args });
          return pipeline;
        },
        exec: async () => ops.map(() => [null, 'OK'] as const),
      };
      return pipeline;
    }),
    exists: vi.fn(async (key: string) => (strings.has(key) ? 1 : 0)),
    hgetall: vi.fn(async (key: string) => hashes.get(key) ?? {}),
    publish: vi.fn(async () => 0),
  };

  const poolQuery = vi.fn(async () => {
    throw new Error('Hot-path location pings MUST NOT query PostgreSQL');
  });

  return {
    mockRedisOps: ops,
    mockStrings: strings,
    mockHashes: hashes,
    mockRedis: redisMock,
    mockPoolQuery: poolQuery,
  };
});

vi.mock('../src/redis/client.js', () => ({
  redis: mockRedis,
  createSubscriber: vi.fn(),
}));

vi.mock('../src/db/pool.js', () => ({
  pool: { query: mockPoolQuery },
}));

import { createApp } from '../src/api/app.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import {
  HEARTBEAT_TTL_SECONDS,
  LOCATION_TTL_SECONDS,
  RIDERS_GEO_KEY,
  getRiderLocation,
  isRiderOnline,
  riderHeartbeatKey,
  riderLocationKey,
} from '../src/modules/riders/location.js';
import { signToken } from '../src/utils/jwt.js';

describe('C10: Rider Location Pings with Heartbeat', () => {
  const app = createApp();
  const riderId = randomUUID();
  const otherRiderId = randomUUID();
  const riderToken = signToken(riderId, 'rider');
  const customerToken = signToken(randomUUID(), 'customer');

  beforeEach(() => {
    mockRedisOps.length = 0;
    mockStrings.clear();
    mockHashes.clear();
    mockRedis.multi.mockClear();
    mockRedis.exists.mockClear();
    mockRedis.hgetall.mockClear();
    mockPoolQuery.mockClear();
  });

  it('requires authentication and rider role', async () => {
    const noAuth = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .send({ lat: 12.9716, lng: 77.5946 });
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe('NO_TOKEN');

    const wrongRole = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ lat: 12.9716, lng: 77.5946 });
    expect(wrongRole.status).toBe(403);
    expect(wrongRole.body.error.code).toBe('FORBIDDEN');
  });

  it('returns 403 FORBIDDEN when a rider tries to update another rider location', async () => {
    const res = await request(app)
      .post(`/api/riders/${otherRiderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.9716, lng: 77.5946 });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(mockRedis.multi).not.toHaveBeenCalled();
  });

  it('rejects malformed UUID and out-of-range coordinates with 400 VALIDATION_ERROR', async () => {
    const badId = await request(app)
      .post('/api/riders/not-a-uuid/location')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.97, lng: 77.59 });
    expect(badId.status).toBe(400);
    expect(badId.body.error.code).toBe('VALIDATION_ERROR');

    const badLat = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 95, lng: 77.59 });
    expect(badLat.status).toBe(400);
    expect(badLat.body.error.code).toBe('VALIDATION_ERROR');

    const badLng = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.97, lng: -185 });
    expect(badLng.status).toBe(400);
    expect(badLng.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('writes GEOADD (lng first), EX 60 heartbeat, and EX 90 location hash in Redis with zero SQL writes', async () => {
    const ts = Date.now();
    const res = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.9716, lng: 77.5946, timestamp: ts });

    expect(res.status).toBe(202);
    expect(res.body).toEqual({
      accepted: true,
      rider_id: riderId,
      timestamp: ts,
    });

    // Hot/Cold invariant: ZERO PostgreSQL calls
    expect(mockPoolQuery).not.toHaveBeenCalled();

    expect(mockRedisOps).toEqual([
      { op: 'geoadd', args: [RIDERS_GEO_KEY, 77.5946, 12.9716, riderId] },
      { op: 'set', args: [riderHeartbeatKey(riderId), String(ts), 'EX', HEARTBEAT_TTL_SECONDS] },
      {
        op: 'hset',
        args: [
          riderLocationKey(riderId),
          { lat: '12.9716', lng: '77.5946', ts: String(ts) },
        ],
      },
      { op: 'expire', args: [riderLocationKey(riderId), LOCATION_TTL_SECONDS] },
    ]);

    expect(await isRiderOnline(riderId)).toBe(true);
    expect(await getRiderLocation(riderId)).toEqual({
      lat: 12.9716,
      lng: 77.5946,
      timestamp: ts,
    });
  });

  it('accepts tolerant {latitude, longitude} alias and defaults timestamp', async () => {
    const before = Date.now();
    const res = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ latitude: 12.98, longitude: 77.6 });
    const after = Date.now();

    expect(res.status).toBe(202);
    expect(res.body.timestamp).toBeGreaterThanOrEqual(before);
    expect(res.body.timestamp).toBeLessThanOrEqual(after);
    expect(mockRedisOps[0]).toEqual({
      op: 'geoadd',
      args: [RIDERS_GEO_KEY, 77.6, 12.98, riderId],
    });
  });

  it('reports offline when heartbeat expires while preserving location cache independently', async () => {
    const ts = Date.now();
    await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.9716, lng: 77.5946, timestamp: ts });

    // Simulate 60s heartbeat expiry while 90s location hash is still present
    mockStrings.delete(riderHeartbeatKey(riderId));

    expect(await isRiderOnline(riderId)).toBe(false);
    expect(await getRiderLocation(riderId)).toEqual({
      lat: 12.9716,
      lng: 77.5946,
      timestamp: ts,
    });

    // Simulate 90s location expiry
    mockHashes.delete(riderLocationKey(riderId));
    expect(await getRiderLocation(riderId)).toBeNull();
  });

  it('rejects stale or far-future client timestamps outside ±24 hours with 400 VALIDATION_ERROR', async () => {
    const twentyFiveHoursMs = 25 * 60 * 60 * 1000;

    const stale = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.9716, lng: 77.5946, timestamp: Date.now() - twentyFiveHoursMs });
    expect(stale.status).toBe(400);
    expect(stale.body.error.code).toBe('VALIDATION_ERROR');

    const future = await request(app)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 12.9716, lng: 77.5946, timestamp: Date.now() + twentyFiveHoursMs });
    expect(future.status).toBe(400);
    expect(future.body.error.code).toBe('VALIDATION_ERROR');
    expect(mockRedis.multi).not.toHaveBeenCalled();
  });

  it('documents POST /api/riders/{id}/location in OpenAPI spec', () => {
    expect(openApiSpec.paths).toHaveProperty('/api/riders/{id}/location');
    expect(openApiSpec.components.schemas).toHaveProperty('LocationPingRequest');
  });
});
