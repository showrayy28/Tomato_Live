import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';

const { mockOutboxRows, capturedSql, addCalledInTx, mockAdd, mockWithTx } = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface MockOutboxRow {
    id: string;
    order_id: string;
    published_at: Date | null;
    created_at: Date;
  }

  const rows: MockOutboxRow[] = [];
  const sqlLog: string[] = [];
  let inTx = false;
  const enqueueInTx: string[] = [];

  const addFn = vi.fn(
    async (
      _name: string,
      _data: { order_id: string },
      _opts: { jobId?: string; removeOnComplete?: boolean; removeOnFail?: number }
    ) => {
      if (inTx && _opts.jobId) {
        enqueueInTx.push(_opts.jobId);
      }
      return { id: _opts.jobId };
    }
  );

  const withTxFn = vi.fn(
    async <T>(
      fn: (client: {
        query: (
          sql: string,
          params?: readonly unknown[]
        ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
      }) => Promise<T>
    ): Promise<T> => {
      const backup = rows.map((r) => ({ ...r }));

      const query = async (
        sql: string,
        params: readonly unknown[] = []
      ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        sqlLog.push(normalized);

        if (normalized.startsWith('SELECT id, order_id FROM dispatch_outbox')) {
          const limit = Number(params[0] ?? 50);
          const unpublished = rows
            .filter((r) => r.published_at === null)
            .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
            .slice(0, limit);
          return {
            rows: unpublished.map((r) => ({ id: r.id, order_id: r.order_id })),
            rowCount: unpublished.length,
          };
        }

        if (normalized.startsWith('UPDATE dispatch_outbox SET published_at = now()')) {
          const id = String(params[0]);
          const row = rows.find((r) => r.id === id);
          if (row) {
            row.published_at = new Date();
          }
          return { rows: [], rowCount: row ? 1 : 0 };
        }

        throw new Error(`Unexpected SQL query in outbox.test.ts: ${normalized}`);
      };

      try {
        inTx = true;
        return await fn({ query });
      } catch (error) {
        rows.length = 0;
        rows.push(...backup);
        throw error;
      } finally {
        inTx = false;
      }
    }
  );

  return {
    mockOutboxRows: rows,
    capturedSql: sqlLog,
    addCalledInTx: enqueueInTx,
    mockAdd: addFn,
    mockWithTx: withTxFn,
  };
});

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

vi.mock('../src/worker/queues.js', () => ({
  DISPATCH_QUEUE_NAME: 'dispatch',
  TIMEOUT_QUEUE_NAME: 'timeout',
  bullmqConnection: { url: 'redis://localhost:6379', maxRetriesPerRequest: null },
  dispatchJobId: (outboxId: string) => `dispatch-${outboxId}`,
  timeoutJobId: (offerId: string) => `timeout-${offerId}`,
  dispatchQueue: { add: mockAdd, close: vi.fn() },
  timeoutQueue: { add: vi.fn(), close: vi.fn() },
}));

import { publishOutboxBatch, startOutboxPublisher } from '../src/worker/outbox.js';
import { dispatchJobId, timeoutJobId } from '../src/worker/queues.js';

describe('C11: Outbox Publisher to BullMQ', () => {
  beforeEach(() => {
    mockOutboxRows.length = 0;
    capturedSql.length = 0;
    addCalledInTx.length = 0;
    mockAdd.mockReset();
    mockAdd.mockImplementation(async (_name, _data, opts) => {
      return { id: opts.jobId };
    });
    mockWithTx.mockClear();
  });

  it('generates colon-free BullMQ job IDs for dispatch and timeout jobs', () => {
    const outboxId = randomUUID();
    const offerId = randomUUID();

    const dId = dispatchJobId(outboxId);
    const tId = timeoutJobId(offerId);

    expect(dId).toBe(`dispatch-${outboxId}`);
    expect(dId).not.toContain(':');
    expect(tId).toBe(`timeout-${offerId}`);
    expect(tId).not.toContain(':');
  });

  it('polls unpublished rows with FOR UPDATE SKIP LOCKED, enqueues to BullMQ, and marks published_at', async () => {
    const outbox1 = {
      id: randomUUID(),
      order_id: randomUUID(),
      published_at: null,
      created_at: new Date('2026-12-26T15:00:00Z'),
    };
    const outbox2 = {
      id: randomUUID(),
      order_id: randomUUID(),
      published_at: null,
      created_at: new Date('2026-12-26T15:00:01Z'),
    };
    mockOutboxRows.push(outbox2, outbox1);

    const count = await publishOutboxBatch(50);

    expect(count).toBe(2);
    expect(capturedSql[0]).toContain('WHERE published_at IS NULL');
    expect(capturedSql[0]).toContain('FOR UPDATE SKIP LOCKED');

    expect(mockAdd).toHaveBeenCalledTimes(2);
    expect(mockAdd).toHaveBeenNthCalledWith(
      1,
      'dispatch',
      { order_id: outbox1.order_id },
      expect.objectContaining({ jobId: `dispatch-${outbox1.id}` })
    );
    expect(mockAdd).toHaveBeenNthCalledWith(
      2,
      'dispatch',
      { order_id: outbox2.order_id },
      expect.objectContaining({ jobId: `dispatch-${outbox2.id}` })
    );

    expect(outbox1.published_at).toBeInstanceOf(Date);
    expect(outbox2.published_at).toBeInstanceOf(Date);

    // Zero BullMQ/Redis enqueue calls while holding Postgres row locks
    expect(addCalledInTx).toHaveLength(0);

    // Subsequent poll finds nothing left to publish
    const secondCount = await publishOutboxBatch(50);
    expect(secondCount).toBe(0);
    expect(mockAdd).toHaveBeenCalledTimes(2);
  });

  it('rolls back published_at updates if BullMQ enqueue fails so the next tick retries', async () => {
    const outbox1 = {
      id: randomUUID(),
      order_id: randomUUID(),
      published_at: null,
      created_at: new Date(),
    };
    const outbox2 = {
      id: randomUUID(),
      order_id: randomUUID(),
      published_at: null,
      created_at: new Date(Date.now() + 10),
    };
    mockOutboxRows.push(outbox1, outbox2);

    mockAdd
      .mockResolvedValueOnce({ id: `dispatch-${outbox1.id}` })
      .mockRejectedValueOnce(new Error('Redis temporarily unavailable'));

    await expect(publishOutboxBatch()).rejects.toThrow('Redis temporarily unavailable');

    // Atomic rollback guarantees neither row in the table was marked published
    expect(mockOutboxRows.find((r) => r.id === outbox1.id)?.published_at).toBeNull();
    expect(mockOutboxRows.find((r) => r.id === outbox2.id)?.published_at).toBeNull();
  });

  it('starts interval poller and stops cleanly via handle.stop()', async () => {
    vi.useFakeTimers();
    try {
      mockOutboxRows.push({
        id: randomUUID(),
        order_id: randomUUID(),
        published_at: null,
        created_at: new Date(),
      });

      const handle = startOutboxPublisher(100);
      await vi.advanceTimersByTimeAsync(150);

      expect(mockAdd).toHaveBeenCalledTimes(1);

      handle.stop();
      mockOutboxRows.push({
        id: randomUUID(),
        order_id: randomUUID(),
        published_at: null,
        created_at: new Date(),
      });

      await vi.advanceTimersByTimeAsync(300);
      expect(mockAdd).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
