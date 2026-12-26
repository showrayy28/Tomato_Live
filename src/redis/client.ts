import Redis from 'ioredis';
import { config } from '../config.js';
import { logger } from '../api/middleware/logging.js';

/**
 * Shared Redis client singleton for commands (GEO, heartbeat, location, BullMQ).
 * Uses lazyConnect so importing modules in unit tests does not open sockets eagerly.
 */
export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: null, // Required for BullMQ
  enableReadyCheck: true,
  lazyConnect: true,
});

redis.on('error', (err: Error) => {
  logger.error({ err }, 'Redis client error');
});

redis.on('connect', () => {
  logger.info('Redis client connected');
});

/**
 * Creates a dedicated Redis connection for blocking Pub/Sub subscribers (SSE tracking).
 */
export function createSubscriber(): Redis {
  const subscriber = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  subscriber.on('error', (err: Error) => {
    logger.error({ err }, 'Redis subscriber error');
  });

  return subscriber;
}
