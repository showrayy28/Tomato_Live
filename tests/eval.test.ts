import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';

const {
  mockUsersByEmail,
  mockRestaurants,
  mockRiders,
  mockRedisOps,
  mockWithTx,
  mockRedis,
  mockHash,
  callOrder,
} = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';
  process.env.ENABLE_EVAL_HOOKS = 'true';

  interface MockUser {
    id: string;
    email: string;
    password_hash: string;
    role: string;
    name: string;
  }

  interface MockRestaurant {
    id: string;
    lat: number;
    lng: number;
  }

  interface MockRider {
    id: string;
    capacity: number;
  }

  const usersByEmail = new Map<string, MockUser>();
  const restaurants = new Map<string, MockRestaurant>();
  const riders = new Map<string, MockRider>();
  const redisOps: Array<{ op: string; args: readonly unknown[] }> = [];
  const order: string[] = [];

  const hashFn = vi.fn(async (password: string, _rounds: number): Promise<string> => {
    return `hashed:${password}`;
  });

  const query = vi.fn(
    async (
      sql: string,
      params: readonly unknown[] = []
    ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.startsWith('INSERT INTO users')) {
        const email = String(params[0]);
        const passwordHash = String(params[1]);
        const role = String(params[2]);
        const name = String(params[3]);

        if (usersByEmail.has(email)) {
          return { rows: [], rowCount: 0 };
        }

        const user: MockUser = {
          id: crypto.randomUUID(),
          email,
          password_hash: passwordHash,
          role,
          name,
        };
        usersByEmail.set(email, user);
        return {
          rows: [{ id: user.id, email: user.email, role: user.role }],
          rowCount: 1,
        };
      }

      if (normalized.startsWith('SELECT id, email, role FROM users WHERE email = $1')) {
        const email = String(params[0]);
        const found = usersByEmail.get(email);
        if (!found) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [{ id: found.id, email: found.email, role: found.role }],
          rowCount: 1,
        };
      }

      if (normalized.startsWith('INSERT INTO restaurants')) {
        const id = String(params[0]);
        const lat = Number(params[1]);
        const lng = Number(params[2]);
        if (!restaurants.has(id)) {
          restaurants.set(id, { id, lat, lng });
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      if (normalized.startsWith('INSERT INTO riders')) {
        const id = String(params[0]);
        const capacity = Number(params[1]);
        if (!riders.has(id)) {
          riders.set(id, { id, capacity });
          return { rows: [{ capacity }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      if (normalized.startsWith('SELECT capacity FROM riders WHERE id = $1')) {
        const found = riders.get(String(params[0]));
        if (!found) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [{ capacity: found.capacity }], rowCount: 1 };
      }

      throw new Error(`Unexpected SQL query in eval.test.ts: ${normalized}`);
    }
  );

  const withTxFn = vi.fn(
    async <T>(fn: (client: { query: typeof query }) => Promise<T>): Promise<T> => {
      order.push('tx:start');
      const result = await fn({ query });
      order.push('tx:commit');
      return result;
    }
  );

  const redisMock = {
    multi: vi.fn(() => {
      const pipeline = {
        geoadd: (...args: readonly unknown[]) => {
          redisOps.push({ op: 'geoadd', args });
          return pipeline;
        },
        set: (...args: readonly unknown[]) => {
          redisOps.push({ op: 'set', args });
          return pipeline;
        },
        hset: (...args: readonly unknown[]) => {
          redisOps.push({ op: 'hset', args });
          return pipeline;
        },
        expire: (...args: readonly unknown[]) => {
          redisOps.push({ op: 'expire', args });
          return pipeline;
        },
        exec: async () => {
          order.push('redis:exec');
          return redisOps.map(() => [null, 'OK'] as const);
        },
      };
      return pipeline;
    }),
  };

  return {
    mockUsersByEmail: usersByEmail,
    mockRestaurants: restaurants,
    mockRiders: riders,
    mockRedisOps: redisOps,
    mockWithTx: withTxFn,
    mockRedis: redisMock,
    mockHash: hashFn,
    callOrder: order,
  };
});

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

vi.mock('../src/redis/client.js', () => ({
  redis: mockRedis,
  createSubscriber: vi.fn(),
}));

vi.mock('bcryptjs', () => ({
  hash: mockHash,
  compare: vi.fn(async () => true),
}));

import { createApp } from '../src/api/app.js';
import { config } from '../src/config.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import {
  HEARTBEAT_TTL_SECONDS,
  LOCATION_TTL_SECONDS,
  RIDERS_GEO_KEY,
} from '../src/modules/eval/service.js';
import { verifyToken } from '../src/utils/jwt.js';

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

describe('C06: Evaluator Actor Seeding', () => {
  const app = createApp();

  beforeEach(() => {
    mockUsersByEmail.clear();
    mockRestaurants.clear();
    mockRiders.clear();
    mockRedisOps.length = 0;
    callOrder.length = 0;
    mockWithTx.mockClear();
    mockRedis.multi.mockClear();
    mockHash.mockClear();
    config.ENABLE_EVAL_HOOKS = true;
  });

  it('parses ENABLE_EVAL_HOOKS="false" as false instead of true', async () => {
    const previous = process.env.ENABLE_EVAL_HOOKS;
    process.env.ENABLE_EVAL_HOOKS = 'false';
    vi.resetModules();

    const freshConfigModule = await import('../src/config.js');
    expect(freshConfigModule.config.ENABLE_EVAL_HOOKS).toBe(false);

    process.env.ENABLE_EVAL_HOOKS = previous;
  });

  it('returns uniform 404 when ENABLE_EVAL_HOOKS is false', async () => {
    config.ENABLE_EVAL_HOOKS = false;

    const res = await request(app).post('/api/eval/actors').send({
      customers: [{ email: 'c1@example.com', name: 'C1' }],
    });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(typeof res.body.error.request_id).toBe('string');
    expect(mockWithTx).not.toHaveBeenCalled();
    expect(mockRedis.multi).not.toHaveBeenCalled();
  });

  it('seeds actors in one tx, hashes shared password once, and writes Redis GEO lng-first with TTLs after commit', async () => {
    const near = { lat: 12.9716, lng: 77.5946 };

    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        near,
        customers: [
          { email: 'Cust1@Example.COM', password: 'shared-eval-password', name: 'Cust 1' },
          { email: 'cust2@example.com', password: 'shared-eval-password', name: 'Cust 2' },
        ],
        restaurants: [
          {
            email: 'rest1@example.com',
            password: 'shared-eval-password',
            name: 'Rest 1',
            lat: 12.972,
            lng: 77.595,
          },
        ],
        riders: [
          {
            email: 'rider1@example.com',
            password: 'shared-eval-password',
            name: 'Rider 1',
            lat: 12.973,
            lng: 77.596,
            capacity: 2,
          },
          {
            email: 'rider2@example.com',
            password: 'shared-eval-password',
            name: 'Rider 2',
            capacity: 3,
          },
        ],
      });

    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['customers', 'restaurants', 'riders']);
    expect(res.body.customers).toHaveLength(2);
    expect(res.body.customers[0].email).toBe('cust1@example.com');
    expect(res.body.restaurants).toHaveLength(1);
    expect(res.body.riders).toHaveLength(2);

    // Performance invariant: ONE bcrypt hash for all actors sharing the same password
    expect(mockHash).toHaveBeenCalledTimes(1);

    // Hot/cold split invariant: Redis pipeline executes strictly AFTER SQL transaction commits
    expect(callOrder).toEqual(['tx:start', 'tx:commit', 'redis:exec']);

    // Verify Redis GEOADD uses longitude FIRST, plus heartbeat EX 60 & location EX 90
    const rider1Id = res.body.riders[0].id as string;
    const rider2Id = res.body.riders[1].id as string;

    const geoaddOps = mockRedisOps.filter((o) => o.op === 'geoadd');
    expect(geoaddOps).toHaveLength(2);
    expect(geoaddOps[0].args).toEqual([RIDERS_GEO_KEY, 77.596, 12.973, rider1Id]);

    const rider2Lng = Number(geoaddOps[1].args[1]);
    const rider2Lat = Number(geoaddOps[1].args[2]);
    expect(geoaddOps[1].args[3]).toBe(rider2Id);
    expect(haversineKm(near.lat, near.lng, rider2Lat, rider2Lng)).toBeLessThanOrEqual(2.01);

    const setOps = mockRedisOps.filter((o) => o.op === 'set');
    expect(setOps[0].args[0]).toBe(`rider:${rider1Id}:heartbeat`);
    expect(setOps[0].args[2]).toBe('EX');
    expect(setOps[0].args[3]).toBe(HEARTBEAT_TTL_SECONDS);

    const expireOps = mockRedisOps.filter((o) => o.op === 'expire');
    expect(expireOps[0].args).toEqual([`rider:${rider1Id}:location`, LOCATION_TTL_SECONDS]);
  });

  it('is idempotent when called twice and returns the same actor IDs', async () => {
    const payload = {
      near: { lat: 12.9716, lng: 77.5946 },
      customers: [{ email: 'repeat-c@example.com', name: 'Repeat Customer' }],
      restaurants: [{ email: 'repeat-r@example.com', name: 'Repeat Restaurant' }],
      riders: [{ email: 'repeat-d@example.com', name: 'Repeat Rider', capacity: 2 }],
    };

    const first = await request(app).post('/api/eval/actors').send(payload);
    const second = await request(app).post('/api/eval/actors').send(payload);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(mockUsersByEmail.size).toBe(3);
  });

  it('returns 409 EMAIL_ROLE_CONFLICT when an email is already bound to another role', async () => {
    await request(app)
      .post('/api/eval/actors')
      .send({
        customers: [{ email: 'collision@example.com', name: 'Customer' }],
      });

    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        near: { lat: 12.9716, lng: 77.5946 },
        riders: [{ email: 'collision@example.com', name: 'Rider', capacity: 2 }],
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ROLE_CONFLICT');
    expect(typeof res.body.error.request_id).toBe('string');
  });

  it('rejects rider capacity outside 1..10 with uniform 400 VALIDATION_ERROR', async () => {
    const low = await request(app)
      .post('/api/eval/actors')
      .send({
        near: { lat: 12.9716, lng: 77.5946 },
        riders: [{ email: 'cap0@example.com', capacity: 0 }],
      });
    const high = await request(app)
      .post('/api/eval/actors')
      .send({
        near: { lat: 12.9716, lng: 77.5946 },
        riders: [{ email: 'cap11@example.com', capacity: 11 }],
      });

    expect(low.status).toBe(400);
    expect(low.body.error.code).toBe('VALIDATION_ERROR');
    expect(high.status).toBe(400);
    expect(high.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects actors without explicit coords when near is omitted', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: [{ email: 'nocord@example.com', capacity: 2 }],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('supports official count format returning signed JWT tokens, rider capacity, and online Redis state', async () => {
    const near = { lat: 28.61, lng: 77.2 };

    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 3,
        restaurants: 2,
        customers: 2,
        near,
        rider_capacity: 2,
      });

    expect(res.status).toBe(201);
    expect(res.body.riders).toHaveLength(3);
    expect(res.body.restaurants).toHaveLength(2);
    expect(res.body.customers).toHaveLength(2);
    expect(mockHash).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['tx:start', 'tx:commit', 'redis:exec']);

    for (const rider of res.body.riders as Array<{ id: string; token: string; capacity: number }>) {
      expect(rider.capacity).toBe(2);
      const claims = verifyToken(rider.token);
      expect(claims.sub).toBe(rider.id);
      expect(claims.role).toBe('rider');
    }
    for (const restaurant of res.body.restaurants as Array<{ id: string; token: string }>) {
      const claims = verifyToken(restaurant.token);
      expect(claims.sub).toBe(restaurant.id);
      expect(claims.role).toBe('restaurant');
    }
    for (const customer of res.body.customers as Array<{ id: string; token: string }>) {
      const claims = verifyToken(customer.token);
      expect(claims.sub).toBe(customer.id);
      expect(claims.role).toBe('customer');
    }

    const geoaddOps = mockRedisOps.filter((o) => o.op === 'geoadd');
    expect(geoaddOps).toHaveLength(3);
    const second = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 3, restaurants: 2, customers: 2, near, rider_capacity: 5 });
    expect(second.status).toBe(201);
    expect(second.body.riders.map((r: { id: string }) => r.id)).toEqual(
      res.body.riders.map((r: { id: string }) => r.id)
    );
    // Existing DB capacity is preserved safely without violating capacity_check
    expect(second.body.riders[0].capacity).toBe(2);
  });

  it('rejects count format without near when seeding restaurants or riders', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 2, rider_capacity: 2 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('documents POST /api/eval/actors in OpenAPI spec', () => {
    expect(openApiSpec.paths).toHaveProperty('/api/eval/actors');
    expect(openApiSpec.components.schemas).toHaveProperty('SeedActorsRequest');
    expect(openApiSpec.components.schemas).toHaveProperty('SeedActorsResponse');
  });
});
