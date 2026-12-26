import { logger } from '../api/middleware/logging.js';
import { pool } from '../db/pool.js';
import { expireOffer } from '../modules/offers/service.js';

export const RECONCILE_INTERVAL_MS = 5_000;
export const RECONCILE_BATCH_LIMIT = 50;

export interface ReconcileSummary {
  expiredOffers: number;
  requeuedOrders: number;
}

export interface ReconcilerHandle {
  stop: () => void;
}

/**
 * Runs one idempotent reconciliation cycle:
 * 1. Finds overdue PENDING offers (expires_at <= clock_timestamp()) and expires each
 *    via expireOffer() (NEVER via a naked UPDATE that would leak riders.reserved_offers).
 * 2. Finds stuck unassigned READY paid orders with no PENDING offer, no assignment,
 *    and no unpublished dispatch_outbox row, and atomically inserts a dispatch_outbox row.
 */
export async function reconcileOnce(
  limit: number = RECONCILE_BATCH_LIMIT
): Promise<ReconcileSummary> {
  const overdueResult = await pool.query<{ id: string }>(
    `SELECT id
     FROM offers
     WHERE status = 'PENDING'
       AND expires_at <= clock_timestamp()
     ORDER BY expires_at ASC
     LIMIT $1`,
    [limit]
  );

  let expiredOffers = 0;
  for (const row of overdueResult.rows) {
    const result = await expireOffer(row.id);
    if (result.expired) {
      expiredOffers += 1;
    }
  }

  const stuckResult = await pool.query<{ id: string }>(
    `SELECT o.id
     FROM orders o
     WHERE o.status = 'READY'
       AND o.payment_status = 'SUCCEEDED'
       AND o.assigned_rider_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM offers ofr
         WHERE ofr.order_id = o.id AND ofr.status = 'PENDING'
       )
       AND NOT EXISTS (
         SELECT 1 FROM assignments a
         WHERE a.order_id = o.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM dispatch_outbox d
         WHERE d.order_id = o.id AND d.published_at IS NULL
       )
     ORDER BY o.updated_at ASC
     LIMIT $1`,
    [limit]
  );

  let requeuedOrders = 0;
  for (const row of stuckResult.rows) {
    const inserted = await pool.query(
      `INSERT INTO dispatch_outbox (order_id)
       SELECT $1
       WHERE NOT EXISTS (
         SELECT 1 FROM dispatch_outbox
         WHERE order_id = $1 AND published_at IS NULL
       )`,
      [row.id]
    );
    if ((inserted.rowCount ?? 0) > 0) {
      requeuedOrders += 1;
    }
  }

  return { expiredOffers, requeuedOrders };
}

/**
 * Starts the 5-second reconciler loop with an overlap guard so slow ticks never stack.
 */
export function startReconciler(
  intervalMs: number = RECONCILE_INTERVAL_MS
): ReconcilerHandle {
  let isRunning = false;

  const timer = setInterval(() => {
    if (isRunning) {
      return;
    }

    isRunning = true;
    void reconcileOnce()
      .then((summary) => {
        if (summary.expiredOffers > 0 || summary.requeuedOrders > 0) {
          logger.info(summary, 'Reconciler cycle recovered pending state');
        }
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'Reconciler cycle failed');
      })
      .finally(() => {
        isRunning = false;
      });
  }, intervalMs);

  logger.info({ interval_ms: intervalMs }, 'Reconciler started');

  return {
    stop: () => {
      clearInterval(timer);
      logger.info('Reconciler stopped');
    },
  };
}
