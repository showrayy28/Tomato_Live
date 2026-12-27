import { Job, Worker } from 'bullmq';
import { config } from '../config.js';
import { logger } from '../api/middleware/logging.js';
import { expireOffer } from '../modules/offers/service.js';
import {
  TIMEOUT_QUEUE_NAME,
  TimeoutJobData,
  bullmqConnection,
} from './queues.js';

/**
 * Starts the BullMQ timeout worker that expires overdue PENDING offers
 * and triggers re-dispatch through the outbox.
 */
export function startTimeoutWorker(): Worker<TimeoutJobData> {
  const worker = new Worker<TimeoutJobData>(
    TIMEOUT_QUEUE_NAME,
    async (job: Job<TimeoutJobData>) => {
      const result = await expireOffer(job.data.offer_id);
      logger.info(
        {
          job_id: job.id,
          offer_id: job.data.offer_id,
          expired: result.expired,
          ...(result.expired
            ? { order_id: result.orderId, requeued: result.requeued }
            : { reason: result.reason }),
        },
        'Processed offer timeout job'
      );
    },
    {
      connection: bullmqConnection,
      concurrency: config.WORKER_CONCURRENCY,
    }
  );

  worker.on('failed', (job: Job<TimeoutJobData> | undefined, err: Error) => {
    logger.error(
      { job_id: job?.id, offer_id: job?.data.offer_id, err },
      'Timeout job failed'
    );
  });

  worker.on('error', (err: Error) => {
    logger.error({ err }, 'Timeout worker error');
  });

  logger.info({ queue: TIMEOUT_QUEUE_NAME }, 'Timeout worker started');

  return worker;
}
