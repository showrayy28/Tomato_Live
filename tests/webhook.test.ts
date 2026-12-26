import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createHmac, randomUUID } from 'crypto';

const {
  webhookSecret,
  mockOrders,
  mockPayments,
  mockPaymentEvents,
  mockOrderEvents,
  lockOrder,
  mockWithTx,
} = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret-hmac-key';

  interface MockOrder {
    id: string;
    status: string;
    payment_status: string;
  }

  interface MockPayment {
    id: string;
    order_id: string;
    amount_paise: number;
    status: string;
  }

  interface MockPaymentEvent {
    event_id: string;
    payment_id: string | null;
    raw_payload: unknown;
  }

  interface MockOrderEvent {
    order_id: string;
    status: string;
    actor_id: string | null;
    reason: string | null;
  }

  const orders = new Map<string, MockOrder>();
  const payments = new Map<string, MockPayment>();
  const paymentEvents = new Map<string, MockPaymentEvent>();
  const orderEvents: MockOrderEvent[] = [];
  const locks: string[] = [];

  const withTxFn = vi.fn(
    async <T>(
      fn: (client: {
        query: (
          sql: string,
          params?: readonly unknown[]
        ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
      }) => Promise<T>
    ): Promise<T> => {
      const ordersBackup = new Map(
        Array.from(orders.entries()).map(([k, v]) => [k, { ...v }])
      );
      const paymentsBackup = new Map(
        Array.from(payments.entries()).map(([k, v]) => [k, { ...v }])
      );
      const paymentEventsBackup = new Map(
        Array.from(paymentEvents.entries()).map(([k, v]) => [k, { ...v }])
      );
      const orderEventsBackup = [...orderEvents];

      const query = async (
        sql: string,
        params: readonly unknown[] = []
      ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
        const normalized = sql.replace(/\s+/g, ' ').trim();

        if (normalized.startsWith('INSERT INTO payment_events')) {
          const eventId = String(params[0]);
          if (paymentEvents.has(eventId)) {
            return { rows: [], rowCount: 0 };
          }
          paymentEvents.set(eventId, {
            event_id: eventId,
            payment_id: null,
            raw_payload: JSON.parse(String(params[1])),
          });
          return { rows: [{ event_id: eventId }], rowCount: 1 };
        }

        if (normalized.includes('FROM orders WHERE id = $1')) {
          const orderId = String(params[0]);
          if (normalized.includes('FOR UPDATE')) {
            locks.push(`orders:${orderId}`);
          }
          const order = orders.get(orderId);
          return order
            ? { rows: [{ ...order }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }

        if (normalized.includes('FROM payments WHERE order_id = $1')) {
          const orderId = String(params[0]);
          if (normalized.includes('FOR UPDATE')) {
            locks.push(`payments:${orderId}`);
          }
          const found = Array.from(payments.values()).find((p) => p.order_id === orderId);
          return found
            ? { rows: [{ ...found }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }

        if (normalized.startsWith('UPDATE payments SET status = $2')) {
          const paymentId = String(params[0]);
          const payment = payments.get(paymentId);
          if (payment) {
            payment.status = String(params[1]);
          }
          return { rows: [], rowCount: payment ? 1 : 0 };
        }

        if (normalized.startsWith('UPDATE orders SET payment_status = $2')) {
          const orderId = String(params[0]);
          const order = orders.get(orderId);
          if (order) {
            order.payment_status = String(params[1]);
          }
          return { rows: [], rowCount: order ? 1 : 0 };
        }

        if (normalized.startsWith('UPDATE payment_events SET payment_id = $2')) {
          const eventId = String(params[0]);
          const event = paymentEvents.get(eventId);
          if (event) {
            event.payment_id = String(params[1]);
          }
          return { rows: [], rowCount: event ? 1 : 0 };
        }

        if (normalized.startsWith('INSERT INTO order_events')) {
          orderEvents.push({
            order_id: String(params[0]),
            status: String(params[1]),
            actor_id: params[2] === null ? null : String(params[2]),
            reason: params[3] === null ? null : String(params[3]),
          });
          return { rows: [], rowCount: 1 };
        }

        throw new Error(`Unexpected SQL query in webhook.test.ts: ${normalized}`);
      };

      try {
        return await fn({ query });
      } catch (error) {
        orders.clear();
        for (const [k, v] of ordersBackup) orders.set(k, v);
        payments.clear();
        for (const [k, v] of paymentsBackup) payments.set(k, v);
        paymentEvents.clear();
        for (const [k, v] of paymentEventsBackup) paymentEvents.set(k, v);
        orderEvents.length = 0;
        orderEvents.push(...orderEventsBackup);
        throw error;
      }
    }
  );

  return {
    webhookSecret: process.env.WEBHOOK_SECRET,
    mockOrders: orders,
    mockPayments: payments,
    mockPaymentEvents: paymentEvents,
    mockOrderEvents: orderEvents,
    lockOrder: locks,
    mockWithTx: withTxFn,
  };
});

vi.mock('../src/db/transaction.js', () => ({
  withTx: mockWithTx,
}));

import { createApp } from '../src/api/app.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import { verifyWebhookSignature } from '../src/modules/payments/webhook.js';

function signRawBody(
  rawBody: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
  secret: string = webhookSecret
): string {
  const sig = createHmac('sha256', secret)
    .update(`${timestampSeconds}.`, 'utf8')
    .update(Buffer.from(rawBody, 'utf8'))
    .digest('hex');
  return `t=${timestampSeconds},v1=${sig}`;
}

describe('C09: Signed Payment Webhook Verification', () => {
  const app = createApp();
  let orderId: string;
  let paymentId: string;

  beforeEach(() => {
    mockOrders.clear();
    mockPayments.clear();
    mockPaymentEvents.clear();
    mockOrderEvents.length = 0;
    lockOrder.length = 0;
    mockWithTx.mockClear();

    orderId = randomUUID();
    paymentId = randomUUID();

    mockOrders.set(orderId, {
      id: orderId,
      status: 'PLACED',
      payment_status: 'PENDING',
    });
    mockPayments.set(paymentId, {
      id: paymentId,
      order_id: orderId,
      amount_paise: 24950,
      status: 'PENDING',
    });
  });

  it('verifies exact raw UTF-8 bytes (preserving whitespace), locks orders before payments, and updates records atomically', async () => {
    // Non-canonical whitespace proves express.raw() ran BEFORE express.json()
    const rawJson = `{  "event_id": "evt_raw_1",   "order_id": "${orderId}", "amount_paise": 24950, "status": "SUCCEEDED"  }`;
    const signature = signRawBody(rawJson);

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signature)
      .send(rawJson);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      event_id: 'evt_raw_1',
      order_id: orderId,
      payment_status: 'SUCCEEDED',
    });

    // Global lock ordering invariant: orders -> payments
    expect(lockOrder).toEqual([`orders:${orderId}`, `payments:${orderId}`]);
    expect(mockPayments.get(paymentId)?.status).toBe('SUCCEEDED');
    expect(mockOrders.get(orderId)?.payment_status).toBe('SUCCEEDED');
    expect(mockPaymentEvents.get('evt_raw_1')?.payment_id).toBe(paymentId);
    expect(mockOrderEvents).toHaveLength(1);
    expect(mockOrderEvents[0].status).toBe('PAYMENT_SUCCEEDED');
  });

  it('rejects missing, forged, tampered, and stale/future signatures with uniform 401 and leaves no DB trace', async () => {
    const rawJson = JSON.stringify({
      event_id: 'evt_bad_1',
      order_id: orderId,
      amount_paise: 24950,
    });

    const missing = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .send(rawJson);
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('INVALID_SIGNATURE');
    expect(typeof missing.body.error.request_id).toBe('string');

    const forged = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson, Math.floor(Date.now() / 1000), 'wrong-secret'))
      .send(rawJson);
    expect(forged.status).toBe(401);
    expect(forged.body.error.code).toBe('INVALID_SIGNATURE');

    const tamperedBody = JSON.stringify({
      event_id: 'evt_bad_1',
      order_id: orderId,
      amount_paise: 100, // tampered!
    });
    const tampered = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson))
      .send(tamperedBody);
    expect(tampered.status).toBe(401);
    expect(tampered.body.error.code).toBe('INVALID_SIGNATURE');

    const staleTimestamp = Math.floor(Date.now() / 1000) - 301;
    const stale = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson, staleTimestamp))
      .send(rawJson);
    expect(stale.status).toBe(401);
    expect(stale.body.error.code).toBe('INVALID_SIGNATURE');

    const futureTimestamp = Math.floor(Date.now() / 1000) + 301;
    const future = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson, futureTimestamp))
      .send(rawJson);
    expect(future.status).toBe(401);
    expect(future.body.error.code).toBe('INVALID_SIGNATURE');

    expect(mockPaymentEvents.size).toBe(0);
    expect(mockPayments.get(paymentId)?.status).toBe('PENDING');
  });

  it('handles malformed short signature hex safely without throwing RangeError', () => {
    const raw = Buffer.from('{"test":true}', 'utf8');
    const result = verifyWebhookSignature(raw, 't=1700000000,v1=deadbeef', webhookSecret);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('MALFORMED_HEADER');
  });

  it('rejects duplicate event_id replays with 409 DUPLICATE_EVENT', async () => {
    const rawJson = JSON.stringify({
      event_id: 'evt_replay_1',
      order_id: orderId,
      amount_paise: 24950,
    });
    const sig = signRawBody(rawJson);

    const first = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sig)
      .send(rawJson);
    expect(first.status).toBe(200);

    const second = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', sig)
      .send(rawJson);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DUPLICATE_EVENT');
    expect(mockOrderEvents).toHaveLength(1);
  });

  it('rejects amount mismatch with 422 and rolls back payment_events insert', async () => {
    const rawJson = JSON.stringify({
      event_id: 'evt_mismatch_1',
      order_id: orderId,
      amount_paise: 10000,
    });

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson))
      .send(rawJson);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AMOUNT_MISMATCH');
    expect(mockPaymentEvents.size).toBe(0);
    expect(mockPayments.get(paymentId)?.status).toBe('PENDING');
    expect(mockOrders.get(orderId)?.payment_status).toBe('PENDING');
  });

  it('rejects webhook for cancelled order with 422 and rolls back payment_events insert', async () => {
    mockOrders.get(orderId)!.status = 'CANCELLED';

    const rawJson = JSON.stringify({
      event_id: 'evt_cancelled_1',
      order_id: orderId,
      amount_paise: 24950,
    });

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson))
      .send(rawJson);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ORDER_CANCELLED');
    expect(mockPaymentEvents.size).toBe(0);
  });

  it('handles FAILED webhook status cleanly and documents endpoint in OpenAPI spec', async () => {
    const rawJson = JSON.stringify({
      event_id: 'evt_failed_1',
      order_id: orderId,
      amount: 249.5,
      status: 'FAILED',
    });

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawJson))
      .send(rawJson);

    expect(res.status).toBe(200);
    expect(res.body.payment_status).toBe('FAILED');
    expect(mockPayments.get(paymentId)?.status).toBe('FAILED');
    expect(mockOrders.get(orderId)?.payment_status).toBe('FAILED');
    expect(mockOrderEvents[0].status).toBe('PAYMENT_FAILED');

    expect(openApiSpec.paths).toHaveProperty('/api/payments/webhook');
    expect(openApiSpec.components.schemas).toHaveProperty('PaymentWebhookRequest');
    expect(openApiSpec.components.schemas).toHaveProperty('PaymentWebhookResponse');
  });

  it('rejects late FAILED or second SUCCEEDED webhooks with a new event_id when already SUCCEEDED (409 ALREADY_PAID rollback)', async () => {
    const firstRaw = JSON.stringify({
      event_id: 'evt_paid_1',
      order_id: orderId,
      amount_paise: 24950,
      status: 'SUCCEEDED',
    });
    const first = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(firstRaw))
      .send(firstRaw);
    expect(first.status).toBe(200);

    const lateFailedRaw = JSON.stringify({
      event_id: 'evt_late_failed_2',
      order_id: orderId,
      amount_paise: 24950,
      status: 'FAILED',
    });
    const lateFailed = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(lateFailedRaw))
      .send(lateFailedRaw);

    expect(lateFailed.status).toBe(409);
    expect(lateFailed.body.error.code).toBe('ALREADY_PAID');
    expect(mockPayments.get(paymentId)?.status).toBe('SUCCEEDED');
    expect(mockOrders.get(orderId)?.payment_status).toBe('SUCCEEDED');
    expect(mockPaymentEvents.has('evt_late_failed_2')).toBe(false);
    expect(mockOrderEvents).toHaveLength(1);
  });

  it('accepts official nested contest webhook shape (payment.succeeded / payment.failed) and rejects unknown event type', async () => {
    const rawSucceeded = JSON.stringify({
      id: 'evt_official_1',
      type: 'payment.succeeded',
      data: {
        order_id: orderId,
        amount: 249.5,
      },
    });
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawSucceeded))
      .send(rawSucceeded);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      received: true,
      event_id: 'evt_official_1',
      order_id: orderId,
      payment_status: 'SUCCEEDED',
    });
    expect(mockPayments.get(paymentId)?.status).toBe('SUCCEEDED');
    expect(mockOrders.get(orderId)?.payment_status).toBe('SUCCEEDED');

    const rawUnknown = JSON.stringify({
      id: 'evt_official_unknown',
      type: 'payment.refunded',
      data: { order_id: orderId, amount: 249.5 },
    });
    const bad = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signRawBody(rawUnknown))
      .send(rawUnknown);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('accepts official PAYMENT_WEBHOOK_SECRET in config.ts with precedence over legacy WEBHOOK_SECRET', async () => {
    const prevOfficial = process.env.PAYMENT_WEBHOOK_SECRET;
    const prevLegacy = process.env.WEBHOOK_SECRET;
    try {
      delete process.env.WEBHOOK_SECRET;
      process.env.PAYMENT_WEBHOOK_SECRET = 'official-only-secret';
      vi.resetModules();
      const fresh = await import('../src/config.js');
      expect(fresh.config.PAYMENT_WEBHOOK_SECRET).toBe('official-only-secret');
      expect(fresh.config.WEBHOOK_SECRET).toBe('official-only-secret');

      process.env.WEBHOOK_SECRET = 'legacy-secret';
      vi.resetModules();
      const both = await import('../src/config.js');
      expect(both.config.PAYMENT_WEBHOOK_SECRET).toBe('official-only-secret');
      expect(both.config.WEBHOOK_SECRET).toBe('official-only-secret');
    } finally {
      if (prevOfficial === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
      else process.env.PAYMENT_WEBHOOK_SECRET = prevOfficial;
      if (prevLegacy === undefined) delete process.env.WEBHOOK_SECRET;
      else process.env.WEBHOOK_SECRET = prevLegacy;
    }
  });
});
