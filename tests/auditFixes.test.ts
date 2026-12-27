import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { pathToFileURL } from 'url';

const { mockPoolQuery, mockRedisPing } = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  return {
    mockPoolQuery: vi.fn(async () => ({ rows: [{ '?column?': 1 }], rowCount: 1 })),
    mockRedisPing: vi.fn(async () => 'PONG'),
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: {
    query: mockPoolQuery,
    connect: vi.fn(),
    end: vi.fn(),
    on: vi.fn(),
  },
}));

vi.mock('../src/redis/client.js', () => ({
  redis: {
    ping: mockRedisPing,
    status: 'ready',
    quit: vi.fn(),
    disconnect: vi.fn(),
  },
  createSubscriber: vi.fn(),
}));

import { createApp } from '../src/api/app.js';
import { isDirectExecution } from '../src/db/migrations/runner.js';
import {
  HEARTBEAT_TTL_SECONDS as KEYS_HB_TTL,
  LOCATION_TTL_SECONDS as KEYS_LOC_TTL,
  OFFERED_MARKER_TTL_SECONDS as KEYS_OFFERED_TTL,
  RIDERS_GEO_KEY as KEYS_GEO_KEY,
  offeredRiderKey as keysOfferedRiderKey,
  riderHeartbeatKey as keysHeartbeatKey,
  riderLocationKey as keysLocationKey,
} from '../src/redis/keys.js';
import {
  HEARTBEAT_TTL_SECONDS as EVAL_HB_TTL,
  LOCATION_TTL_SECONDS as EVAL_LOC_TTL,
  RIDERS_GEO_KEY as EVAL_GEO_KEY,
} from '../src/modules/eval/service.js';
import {
  HEARTBEAT_TTL_SECONDS as LOC_HB_TTL,
  LOCATION_TTL_SECONDS as LOC_LOC_TTL,
  RIDERS_GEO_KEY as LOC_GEO_KEY,
  riderHeartbeatKey as locHeartbeatKey,
  riderLocationKey as locLocationKey,
} from '../src/modules/riders/location.js';
import {
  OFFERED_MARKER_TTL_SECONDS as DISPATCH_OFFERED_TTL,
  offeredRiderKey as dispatchOfferedRiderKey,
} from '../src/modules/dispatch/service.js';

describe('Audit fixes regression suite (C06–C12)', () => {
  const app = createApp();

  beforeEach(() => {
    mockPoolQuery.mockReset();
    mockPoolQuery.mockResolvedValue({ rows: [{ '?column?': 1 }], rowCount: 1 });
    mockRedisPing.mockReset();
    mockRedisPing.mockResolvedValue('PONG');
  });

  it('isDirectExecution matches resolved paths across platforms safely', () => {
    const absPath = resolve('src/db/migrations/runner.ts');
    const fileUrl = pathToFileURL(absPath).href;

    expect(isDirectExecution(fileUrl, absPath)).toBe(true);
    expect(isDirectExecution(fileUrl, 'src/db/migrations/runner.ts')).toBe(true);
    expect(isDirectExecution(fileUrl, resolve('src/api/server.ts'))).toBe(false);
    expect(isDirectExecution(fileUrl, undefined)).toBe(false);
    expect(isDirectExecution(fileUrl, '')).toBe(false);
  });

  it('GET / returns 200 JSON service info', async () => {
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toEqual({
      service: 'Tomato Live API',
      status: 'ok',
      docs: '/docs',
      health: '/health',
      ready: '/ready',
    });
  });

  it('returns uniform JSON 404 envelope for unknown routes instead of HTML', async () => {
    const res = await request(app).get('/api/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.message).toContain('GET /api/does-not-exist');
    expect(typeof res.body.error.request_id).toBe('string');
  });

  it('GET /ready reuses shared pool and redis instances and returns 503 when a dependency fails', async () => {
    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({
      status: 'ready',
      postgres: 'connected',
      redis: 'connected',
    });
    expect(mockPoolQuery).toHaveBeenCalledWith('SELECT 1');
    expect(mockRedisPing).toHaveBeenCalledTimes(1);

    mockRedisPing.mockRejectedValueOnce(new Error('redis down'));
    const degraded = await request(app).get('/ready');
    expect(degraded.status).toBe(503);
    expect(degraded.body).toEqual({
      status: 'not_ready',
      postgres: 'connected',
      redis: 'disconnected',
    });
  });

  it('shares identical Redis key builders and TTL constants from src/redis/keys.ts', () => {
    expect(EVAL_GEO_KEY).toBe(KEYS_GEO_KEY);
    expect(LOC_GEO_KEY).toBe(KEYS_GEO_KEY);
    expect(EVAL_HB_TTL).toBe(KEYS_HB_TTL);
    expect(LOC_HB_TTL).toBe(KEYS_HB_TTL);
    expect(EVAL_LOC_TTL).toBe(KEYS_LOC_TTL);
    expect(LOC_LOC_TTL).toBe(KEYS_LOC_TTL);
    expect(DISPATCH_OFFERED_TTL).toBe(KEYS_OFFERED_TTL);
    expect(locHeartbeatKey('r1')).toBe(keysHeartbeatKey('r1'));
    expect(locLocationKey('r1')).toBe(keysLocationKey('r1'));
    expect(dispatchOfferedRiderKey('o1', 'r1')).toBe(keysOfferedRiderKey('o1', 'r1'));
  });

  it('uses trust proxy = 1 and configures render.yaml for 31-Jan survival (external Supabase DB + Render free Redis)', () => {
    expect(app.get('trust proxy')).toBe(1);

    const yaml = readFileSync(resolve('render.yaml'), 'utf8');
    const servicesIdx = yaml.indexOf('services:');
    const redisIdx = yaml.indexOf('- type: redis');

    expect(servicesIdx).toBeGreaterThanOrEqual(0);
    expect(redisIdx).toBeGreaterThan(servicesIdx);
    expect(yaml).not.toMatch(/\r?\ndatabases:/);
    expect(yaml).not.toMatch(/generateValue:\s*true\s*\r?\n\s*sync:\s*false/);
    expect(yaml).toMatch(/key:\s*DATABASE_URL\s*\r?\n\s*sync:\s*false/);
    expect(yaml).toMatch(/RUN_EMBEDDED_WORKER\s*\r?\n\s*value:\s*true/);
    expect(yaml).toMatch(/ENABLE_EVAL_HOOKS\s*\r?\n\s*value:\s*true/);
    expect(yaml).toMatch(/RATE_LIMITING_ENABLED\s*\r?\n\s*value:\s*true/);
    expect(yaml).toContain('PAYMENT_WEBHOOK_SECRET');
    expect(yaml).toContain('PG_POOL_MAX');
    expect(yaml).toContain('LLM_BASE_URL');
  });
});
