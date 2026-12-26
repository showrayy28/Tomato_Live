import { logger } from '../api/middleware/logging.js';
import { withTx } from '../db/transaction.js';
import { dispatchJobId, dispatchQueue } from './queues.js';

export const OUTBOX_POLL_INTERVAL_MS = 500;
export const OUTBOX_BATCH_LIMIT = 50;

export interface OutboxRow {
  id: string;
  order_id: string;
}

export interface OutboxPublisherHandle {
  stop: () => void;
}

/**
 * Polls up to 50 unpublished dispatch_outbox rows using FOR UPDATE SKIP LOCKED,
 * enqueues each as an idempotent BullMQ job (dispatch-{outbox.id}), and marks
 * published_at = now().
 *
 * Crash safety:
 * - If enqueue fails, transaction rolls back and row remains unpublished for retry.
 * - If process crashes after enqueue but before COMMIT, next tick re-enqueues the
 *   exact same jobId, which BullMQ deduplicates harmlessly.
 */
export async function publishOutboxBatch(
  limit: number = OUTBOX_BATCH_LIMIT
): Promise<number> {
  return withTx(async (client) => {
    const result = await client.query<OutboxRow>(
      `SELECT id, order_id
       FROM dispatch_outbox
       WHERE published_at IS NULL
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );

    for (const row of result.rows) {
      await dispatchQueue.add(
        'dispatch',
        { order_id: row.order_id },
        {
          jobId: dispatchJobId(row.id),
          removeOnComplete: true,
          removeOnFail: 100,
        }
      );

      await client.query(
        `UPDATE dispatch_outbox
         SET published_at = now()
         WHERE id = $1`,
        [row.id]
      );
    }

    return result.rows.length;
  });
}

/**
 * Starts the 500ms outbox poller loop with an overlap guard so slow ticks never stack.
 */
export function startOutboxPublisher(
  intervalMs: number = OUTBOX_POLL_INTERVAL_MS
): OutboxPublisherHandle {
  let isPolling = false;

  const timer = setInterval(() => {
    if (isPolling) {
      return;
    }

    isPolling = true;
    void publishOutboxBatch()
      .then((count) => {
        if (count > 0) {
          logger.info({ published_count: count }, 'Published dispatch outbox batch');
        }
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'Outbox publisher batch failed');
      })
      .finally(() => {
        isPolling = false;
      });
  }, intervalMs);

  logger.info({ interval_ms: intervalMs }, 'Outbox publisher started');

  return {
    stop: () => {
      clearInterval(timer);
      logger.info('Outbox publisher stopped');
    },
  };
}
