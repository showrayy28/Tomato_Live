import { Job, Worker } from 'bullmq';
import { config } from '../config.js';
import { logger } from '../api/middleware/logging.js';
import {
  DISPATCH_RADIUS_KM,
  OFFER_TIMEOUT_MS,
  findCandidates,
  getOrderDispatchContext,
  markRiderOffered,
  tryReserveOffer,
} from '../modules/dispatch/service.js';
import {
  DISPATCH_QUEUE_NAME,
  DispatchJobData,
  bullmqConnection,
  timeoutJobId,
  timeoutQueue,
} from './queues.js';

export type DispatchOrderResult =
  | {
      dispatched: true;
      offerId: string;
      riderId: string;
    }
  | {
      dispatched: false;
      reason: 'ORDER_NOT_FOUND' | 'ORDER_NOT_ELIGIBLE' | 'NO_AVAILABLE_CANDIDATES';
    };

/**
 * Executes a single dispatch attempt for an order.
 *
 * Flow:
 * 1. Read order + restaurant coordinates outside any SQL lock.
 * 2. Find online, un-offered nearby candidates in Redis GEO outside any SQL lock.
 * 3. Attempt atomic reservation (orders -> riders FOR UPDATE) per candidate.
 * 4. Strictly after SQL commit, enqueue delayed 30s timeout job and mark rider offered.
 */
export async function dispatchOrder(orderId: string): Promise<DispatchOrderResult> {
  const ctx = await getOrderDispatchContext(orderId);
  if (!ctx) {
    return { dispatched: false, reason: 'ORDER_NOT_FOUND' };
  }

  if (ctx.status !== 'READY' || ctx.payment_status !== 'SUCCEEDED') {
    return { dispatched: false, reason: 'ORDER_NOT_ELIGIBLE' };
  }

  const candidates = await findCandidates(
    orderId,
    Number(ctx.lat),
    Number(ctx.lng),
    DISPATCH_RADIUS_KM
  );

  for (const riderId of candidates) {
    const reservation = await tryReserveOffer(orderId, riderId);

    if (reservation.status === 'ORDER_NOT_ELIGIBLE') {
      return { dispatched: false, reason: 'ORDER_NOT_ELIGIBLE' };
    }

    if (reservation.status === 'RIDER_UNAVAILABLE') {
      continue;
    }

    // Strictly AFTER SQL commit: schedule 30s timeout job & record offered marker
    await timeoutQueue.add(
      'timeout',
      { offer_id: reservation.offerId },
      {
        jobId: timeoutJobId(reservation.offerId),
        delay: OFFER_TIMEOUT_MS,
        removeOnComplete: true,
        removeOnFail: 100,
      }
    );

    await markRiderOffered(orderId, reservation.riderId);

    return {
      dispatched: true,
      offerId: reservation.offerId,
      riderId: reservation.riderId,
    };
  }

  // All candidates exhausted; leave order READY for reconciler retry
  return { dispatched: false, reason: 'NO_AVAILABLE_CANDIDATES' };
}

/**
 * Starts the BullMQ dispatch worker.
 */
export function startDispatchWorker(): Worker<DispatchJobData> {
  const worker = new Worker<DispatchJobData>(
    DISPATCH_QUEUE_NAME,
    async (job: Job<DispatchJobData>) => {
      const result = await dispatchOrder(job.data.order_id);
      logger.info(
        {
          job_id: job.id,
          order_id: job.data.order_id,
          dispatched: result.dispatched,
          ...(result.dispatched
            ? { offer_id: result.offerId, rider_id: result.riderId }
            : { reason: result.reason }),
        },
        'Processed dispatch job'
      );
    },
    {
      connection: bullmqConnection,
      concurrency: config.WORKER_CONCURRENCY,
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
