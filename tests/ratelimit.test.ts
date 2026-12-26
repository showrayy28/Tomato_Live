import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express, { Request, Response } from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';

const { mockClock, mockWindows, mockRedisEval } = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';
  process.env.RATE_LIMITING_ENABLED = 'true';

  const clock = { nowMs: 1_700_000_000_000 };
  const windows = new Map<string, Array<{ score: number; member: string }>>();

  // Mirrors the exact atomic Lua sorted-set sliding window algorithm
  const evalFn = vi.fn(
    async (
      _script: string,
      _numKeys: number,
      key: string,
      windowMsRaw: string,
      limitRaw: string,
      member: string
    ): Promise<[number, number]> => {
      const windowMs = Number(windowMsRaw);
      const limit = Number(limitRaw);
      const cutoff = clock.nowMs - windowMs;
      const entries = (windows.get(key) ?? []).filter((e) => e.score > cutoff);

      if (entries.length >= limit) {
        const oldest = entries[0];
        const retryAfterSec = Math.max(
          1,
          Math.ceil((oldest.score + windowMs - clock.nowMs) / 1000)
        );
        windows.set(key, entries);
        return [0, retryAfterSec];
      }

      entries.push({ score: clock.nowMs, member });
      windows.set(key, entries);
      return [1, 0];
    }
  );

  return { mockClock: clock, mockWindows: windows, mockRedisEval: evalFn };
});

vi.mock('../src/redis/client.js', () => ({
  redis: {
    eval: mockRedisEval,
    ping: vi.fn(async () => 'PONG'),
    status: 'ready',
    quit: vi.fn(),
    disconnect: vi.fn(),
  },
  createSubscriber: vi.fn(),
}));

import { config } from '../src/config.js';
import { errorHandler } from '../src/errors.js';
import { requestIdMiddleware } from '../src/api/middleware/logging.js';
import {
  RATE_LIMIT_CONFIGS,
  isRateLimitExempt,
  loadRateLimitScript,
  rateLimit,
} from '../src/api/middleware/ratelimit.js';
import { openApiSpec } from '../src/api/routes/docs.js';

function createTestApp(rule = { limit: 3, windowMs: 60_000 }) {
  const testApp = express();
  testApp.use(requestIdMiddleware);
  testApp.use((req: Request, _res: Response, next) => {
    const userId = req.header('X-Test-User');
    if (userId) {
      req.user = { sub: userId, role: 'customer' };
    }
    next();
  });

  testApp.use(rateLimit('orders', rule));

  testApp.post('/api/orders', (_req: Request, res: Response) => {
    res.status(201).json({ ok: true });
  });
  testApp.post('/api/eval/actors', (_req: Request, res: Response) => {
    res.status(201).json({ ok: true });
  });
  testApp.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok' });
  });
  testApp.get('/ready', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ready' });
  });
  testApp.get('/docs', (_req: Request, res: Response) => {
    res.status(200).send('docs');
  });
  testApp.post('/api/payments/webhook', (_req: Request, res: Response) => {
    res.status(200).json({ received: true });
  });

  testApp.use(errorHandler);
  return testApp;
}

describe('C18: Redis Lua Sliding-Window Rate Limiting', () => {
  beforeEach(() => {
    mockWindows.clear();
    mockRedisEval.mockClear();
    mockClock.nowMs = 1_700_000_000_000;
    config.RATE_LIMITING_ENABLED = true;
  });

  afterEach(() => {
    config.RATE_LIMITING_ENABLED = true;
  });

  it('loads canonical atomic Lua script with sliding-window commands', () => {
    const script = loadRateLimitScript();
    expect(script).toContain("redis.call('TIME')");
    expect(script).toContain("redis.call('ZREMRANGEBYSCORE'");
    expect(script).toContain("redis.call('ZCARD'");
    expect(script).toContain("redis.call('ZRANGE'");
    expect(script).toContain("redis.call('ZADD'");
    expect(script).toContain("redis.call('PEXPIRE'");
  });

  it('is a complete no-op when RATE_LIMITING_ENABLED is false', async () => {
    config.RATE_LIMITING_ENABLED = false;
    const app = createTestApp({ limit: 1, windowMs: 60_000 });
    const userId = randomUUID();

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post('/api/orders')
        .set('X-Test-User', userId);
      expect(res.status).toBe(201);
    }

    expect(mockRedisEval).not.toHaveBeenCalled();
  });

  it('allows up to limit requests, returns uniform 429 with Retry-After on burst, and recovers after window slides', async () => {
    const app = createTestApp({ limit: 3, windowMs: 60_000 });
    const userA = randomUUID();
    const userB = randomUUID();

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app)
        .post('/api/orders')
        .set('X-Test-User', userA);
      expect(res.status).toBe(201);
    }

    const blocked = await request(app)
      .post('/api/orders')
      .set('X-Test-User', userA);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(typeof blocked.body.error.request_id).toBe('string');
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);

    // Different user has independent sliding-window bucket
    const otherUser = await request(app)
      .post('/api/orders')
      .set('X-Test-User', userB);
    expect(otherUser.status).toBe(201);

    // Advance time past the 60s window -> userA allowed again
    mockClock.nowMs += 61_000;
    const recovered = await request(app)
      .post('/api/orders')
      .set('X-Test-User', userA);
    expect(recovered.status).toBe(201);
  });

  it('always exempts /api/eval/*, /health, /ready, /docs, and /api/payments/webhook', async () => {
    const app = createTestApp({ limit: 1, windowMs: 60_000 });

    expect(isRateLimitExempt('/api/eval/actors')).toBe(true);
    expect(isRateLimitExempt('/api/eval/actors?foo=1')).toBe(true);
    expect(isRateLimitExempt('/health')).toBe(true);
    expect(isRateLimitExempt('/ready')).toBe(true);
    expect(isRateLimitExempt('/docs')).toBe(true);
    expect(isRateLimitExempt('/docs/index.html')).toBe(true);
    expect(isRateLimitExempt('/api/payments/webhook')).toBe(true);
    expect(isRateLimitExempt('/api/orders')).toBe(false);

    for (let i = 0; i < 4; i += 1) {
      expect((await request(app).post('/api/eval/actors')).status).toBe(201);
      expect((await request(app).get('/health')).status).toBe(200);
      expect((await request(app).get('/ready')).status).toBe(200);
      expect((await request(app).get('/docs')).status).toBe(200);
      expect((await request(app).post('/api/payments/webhook')).status).toBe(200);
    }

    expect(mockRedisEval).not.toHaveBeenCalled();
  });

  it('fails open when Redis eval throws a transient error', async () => {
    const app = createTestApp({ limit: 1, windowMs: 60_000 });
    mockRedisEval.mockRejectedValueOnce(new Error('Redis connection blip'));

    const res = await request(app)
      .post('/api/orders')
      .set('X-Test-User', randomUUID());
    expect(res.status).toBe(201);
  });

  it('sets simulator-safe limits above 100-rider/300-order load and documents 429 in OpenAPI', () => {
    expect(RATE_LIMIT_CONFIGS.orders.limit).toBeGreaterThanOrEqual(60);
    expect(RATE_LIMIT_CONFIGS.location.limit).toBeGreaterThanOrEqual(60);
    expect(RATE_LIMIT_CONFIGS.support.limit).toBeGreaterThanOrEqual(30);
    expect(RATE_LIMIT_CONFIGS.auth.limit).toBeGreaterThanOrEqual(300);

    expect(openApiSpec.paths['/api/orders'].post.responses).toHaveProperty('429');
    expect(openApiSpec.paths['/api/riders/{id}/location'].post.responses).toHaveProperty('429');
    expect(openApiSpec.paths['/api/support/ask'].post.responses).toHaveProperty('429');
    expect(openApiSpec.paths['/api/auth/login'].post.responses).toHaveProperty('429');
    expect(openApiSpec.paths['/api/auth/register'].post.responses).toHaveProperty('429');
  });
});
