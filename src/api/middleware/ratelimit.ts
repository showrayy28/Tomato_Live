import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { NextFunction, Request, Response } from 'express';
import { config } from '../../config.js';
import { AppError } from '../../errors.js';
import { redis } from '../../redis/client.js';
import { rateLimitKey } from '../../redis/keys.js';

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

/**
 * Simulator-safe sliding-window defaults (comfortably above 100-rider / 300-order load).
 * - orders: 60 req/min per customer (~20x simulator per-customer rate)
 * - location: 60 req/min per rider (5s ping = 12/min, 5x headroom)
 * - support: 30 req/min per user
 * - auth: 300 req/min per IP (allows 120-actor simulator login burst from one IP)
 */
export const RATE_LIMIT_CONFIGS = {
  orders: { limit: 60, windowMs: 60_000 },
  location: { limit: 60, windowMs: 60_000 },
  support: { limit: 30, windowMs: 60_000 },
  auth: { limit: 300, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitRule>;

const EXEMPT_PREFIXES = [
  '/api/eval',
  '/health',
  '/ready',
  '/docs',
  '/api/payments/webhook',
] as const;

let cachedLuaScript: string | null = null;

/**
 * Loads the canonical Lua script from src/redis/scripts/ratelimit.lua.
 * Works under both `tsx` (src/) and compiled production `node dist/api/server.js`.
 */
export function loadRateLimitScript(): string {
  if (cachedLuaScript !== null) {
    return cachedLuaScript;
  }

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(currentDir, '../../redis/scripts/ratelimit.lua'),
    resolve(process.cwd(), 'src/redis/scripts/ratelimit.lua'),
  ];

  for (const scriptPath of candidates) {
    if (existsSync(scriptPath)) {
      cachedLuaScript = readFileSync(scriptPath, 'utf8');
      return cachedLuaScript;
    }
  }

  throw new Error('Could not locate Redis Lua rate limit script (ratelimit.lua)');
}

/**
 * Returns true if a request path is exempt from rate limiting.
 */
export function isRateLimitExempt(rawPath: string): boolean {
  const pathname = rawPath.split('?')[0] ?? rawPath;
  return EXEMPT_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function parseEvalResult(raw: unknown): { allowed: boolean; retryAfterSec: number } {
  if (Array.isArray(raw) && raw.length >= 2) {
    const allowed = Number(raw[0]) === 1;
    const retryAfterSec = Math.max(1, Number(raw[1]) || 1);
    return { allowed, retryAfterSec };
  }
  return { allowed: Number(raw) === 1, retryAfterSec: 1 };
}

/**
 * Creates a flag-gated Redis Lua sliding-window rate limiter middleware.
 * - No-op when RATE_LIMITING_ENABLED=false.
 * - Exempts /api/eval/*, /health, /ready, /docs, and /api/payments/webhook.
 * - Keys by authenticated req.user.sub (falls back to req.ip for public routes).
 * - Fails open on transient Redis errors so cache blips never blackhole the API.
 */
export function rateLimit(scope: string, rule: RateLimitRule) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!config.RATE_LIMITING_ENABLED) {
      next();
      return;
    }

    const requestPath = req.originalUrl || req.path;
    if (isRateLimitExempt(requestPath) || isRateLimitExempt(req.path)) {
      next();
      return;
    }

    const identity = req.user?.sub ?? req.ip ?? 'anonymous';
    const key = rateLimitKey(scope, identity);

    try {
      const script = loadRateLimitScript();
      const rawResult = await redis.eval(
        script,
        1,
        key,
        String(rule.windowMs),
        String(rule.limit),
        req.id || `${Date.now()}-${Math.random()}`
      );

      const { allowed, retryAfterSec } = parseEvalResult(rawResult);
      if (!allowed) {
        res.setHeader('Retry-After', String(retryAfterSec));
        next(
          new AppError(
            429,
            'RATE_LIMITED',
            'Too many requests. Please retry later.'
          )
        );
        return;
      }
    } catch (err: unknown) {
      req.log?.warn({ err, scope, key }, 'Rate limiter failed open due to Redis error');
    }

    next();
  };
}
