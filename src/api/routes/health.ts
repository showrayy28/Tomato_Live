import { Request, Response } from 'express';
import { pool } from '../../db/pool.js';
import { redis } from '../../redis/client.js';

// GET / - Root service info endpoint
export async function rootServiceInfo(_req: Request, res: Response): Promise<void> {
  res.status(200).json({
    service: 'Tomato Live API',
    status: 'ok',
    docs: '/docs',
    health: '/health',
    ready: '/ready'
  });
}

// GET /health - Simple liveness check
export async function healthCheck(_req: Request, res: Response): Promise<void> {
  res.status(200).json({ status: 'ok' });
}

// GET /ready - Readiness check with dependency validation (reuses shared pool & redis)
export async function readinessCheck(req: Request, res: Response): Promise<void> {
  const checks = {
    postgres: false,
    redis: false
  };

  // Check PostgreSQL
  try {
    await pool.query('SELECT 1');
    checks.postgres = true;
  } catch (error) {
    req.log?.error({ error }, 'PostgreSQL health check failed');
  }

  // Check Redis
  try {
    await redis.ping();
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
