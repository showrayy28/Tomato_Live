import { Job, Worker } from 'bullmq';
import { logger } from '../api/middleware/logging.js';
import {
  DISPATCH_QUEUE_NAME,
  DispatchJobData,
  bullmqConnection,
} from './queues.js';

/**
 * Starts the BullMQ dispatch worker.
 * C11 implements the stub processor; C12 replaces it with atomic offer reservation.
 */
export function startDispatchWorker(): Worker<DispatchJobData> {
  const worker = new Worker<DispatchJobData>(
    DISPATCH_QUEUE_NAME,
    async (job: Job<DispatchJobData>) => {
      logger.info(
        { job_id: job.id, order_id: job.data.order_id },
        'Processing dispatch job (stub)'
      );
    },
    {
      connection: bullmqConnection,
      concurrency: 10,
    }
  );

  worker.on('failed', (job: Job<DispatchJobData> | undefined, err: Error) => {
    logger.error(
      { job_id: job?.id, order_id: job?.data.order_id, err },
      'Dispatch job failed'
    );
  });

  worker.on('error', (err: Error) => {
    logger.error({ err }, 'Dispatch worker error');
  });

  logger.info({ queue: DISPATCH_QUEUE_NAME }, 'Dispatch worker started');

  return worker;
}
