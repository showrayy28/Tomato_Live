import { Queue, ConnectionOptions } from 'bullmq';
import { config } from '../config.js';

export const DISPATCH_QUEUE_NAME = 'dispatch' as const;
export const TIMEOUT_QUEUE_NAME = 'timeout' as const;

export interface DispatchJobData {
  order_id: string;
}

export interface TimeoutJobData {
  offer_id: string;
}

/**
 * Shared BullMQ connection options.
 * Uses URL-based Redis options with maxRetriesPerRequest: null as required by BullMQ.
 */
export const bullmqConnection: ConnectionOptions = {
  url: config.REDIS_URL,
  maxRetriesPerRequest: null,
};

/**
 * BullMQ custom job IDs must not contain colons (use dashes instead).
 * One job ID per outbox row makes retries idempotent without suppressing re-dispatch.
 */
export function dispatchJobId(outboxId: string): string {
  return `dispatch-${outboxId}`;
}

/**
 * BullMQ custom job ID for delayed 30-second offer timeout jobs.
 */
export function timeoutJobId(offerId: string): string {
  return `timeout-${offerId}`;
}

export const dispatchQueue = new Queue<DispatchJobData>(DISPATCH_QUEUE_NAME, {
  connection: bullmqConnection,
});

export const timeoutQueue = new Queue<TimeoutJobData>(TIMEOUT_QUEUE_NAME, {
  connection: bullmqConnection,
});
