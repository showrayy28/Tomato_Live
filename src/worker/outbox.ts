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
 * Polls up to 50 unpublished dispatch_outbox rows, enqueues each as an idempotent
 * BullMQ job (dispatch-{outbox.id}) strictly OUTSIDE any SQL transaction, and then
 * marks published_at = now() in a short follow-up transaction.
 *
 * Crash & Lock safety:
 * - Zero Postgres row locks are held during Redis I/O (BullMQ enqueue).
 * - If enqueue fails, published_at is never updated so the next tick retries every
 *   unpublished row; BullMQ deduplicates identical jobId values harmlessly.
 * - If multiple pollers briefly read the same row before published_at commits,
 *   the colon-free jobId (`dispatch-{outbox.id}`) guarantees idempotent enqueue.
 */
export async function publishOutboxBatch(
  limit: number = OUTBOX_BATCH_LIMIT
): Promise<number> {
  // Phase 1: short read transaction (releases locks immediately before Redis I/O)
  const rows = await withTx(async (client) => {
    const result = await client.query<OutboxRow>(
      `SELECT id, order_id
       FROM dispatch_outbox
       WHERE published_at IS NULL
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );
    return result.rows;
  });

  if (rows.length === 0) {
    return 0;
  }

  // Phase 2: enqueue to BullMQ strictly outside any SQL transaction
  for (const row of rows) {
    await dispatchQueue.add(
      'dispatch',
      { order_id: row.order_id },
      {
        jobId: dispatchJobId(row.id),
        removeOnComplete: true,
        removeOnFail: 100,
      }
    );
  }

  // Phase 3: short commit marking rows published
  await withTx(async (client) => {
    for (const row of rows) {
      await client.query(
        `UPDATE dispatch_outbox
         SET published_at = now()
         WHERE id = $1`,
        [row.id]
      );
    }
  });

  return rows.length;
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
