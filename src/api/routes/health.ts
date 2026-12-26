import { Request, Response } from 'express';
import pg from 'pg';
import Redis from 'ioredis';
import { config } from '../../config.js';

const { Pool } = pg;

// Create pool and redis instances for health checks
let pool: pg.Pool | null = null;
let redis: Redis | null = null;

function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: config.DATABASE_URL,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000
    });
  }
  return pool;
}

function getRedis(): Redis {
  if (!redis) {
    redis = new Redis(config.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: false
    });
  }
  return redis;
}

// GET /health - Simple liveness check
export async function healthCheck(req: Request, res: Response): Promise<void> {
  res.status(200).json({ status: 'ok' });
}

// GET /ready - Readiness check with dependency validation
export async function readinessCheck(req: Request, res: Response): Promise<void> {
  const checks = {
    postgres: false,
    redis: false
  };

  // Check PostgreSQL
  try {
    const pgPool = getPool();
    await pgPool.query('SELECT 1');
    checks.postgres = true;
  } catch (error) {
    req.log?.error({ error }, 'PostgreSQL health check failed');
  }

  // Check Redis
  try {
    const redisClient = getRedis();
    await redisClient.ping();
    checks.redis = true;
  } catch (error) {
    req.log?.error({ error }, 'Redis health check failed');
  }

  const isReady = checks.postgres && checks.redis;
  const status = isReady ? 200 : 503;

  res.status(status).json({
    status: isReady ? 'ready' : 'not_ready',
    postgres: checks.postgres ? 'connected' : 'disconnected',
    redis: checks.redis ? 'connected' : 'disconnected'
  });
}
