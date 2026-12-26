import { z } from 'zod';
import { config } from '../../config.js';
import { withTx } from '../../db/transaction.js';
import { AppError } from '../../errors.js';
import { verifyWebhookSignature } from './webhook.js';

const FlatWebhookPayloadSchema = z
  .object({
    event_id: z.string().trim().min(1, 'event_id is required').max(255),
    order_id: z.string().uuid('order_id must be a valid UUID'),
    amount_paise: z.number().int().positive('amount_paise must be a positive integer').optional(),
    amount: z.number().finite().positive('amount must be positive').optional(),
    status: z.enum(['SUCCEEDED', 'FAILED']).default('SUCCEEDED'),
  })
  .superRefine((data, ctx) => {
    if (data.amount_paise === undefined && data.amount === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['amount_paise'],
        message: 'Provide amount_paise (integer) or amount (rupees)',
      });
    }
    if (
      data.amount_paise !== undefined &&
      data.amount !== undefined &&
      Math.round(data.amount * 100) !== data.amount_paise
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['amount'],
        message: 'amount and amount_paise must represent the same value',
      });
    }
  });

const OfficialWebhookPayloadSchema = z
  .object({
    id: z.string().trim().min(1, 'id is required').max(255),
    type: z.enum(['payment.succeeded', 'payment.failed']),
    data: z.object({
      order_id: z.string().uuid('data.order_id must be a valid UUID'),
      amount_paise: z.number().int().positive('data.amount_paise must be a positive integer').optional(),
      amount: z.number().finite().positive('data.amount must be positive').optional(),
    }),
  })
  .superRefine((payload, ctx) => {
    if (payload.data.amount_paise === undefined && payload.data.amount === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['data', 'amount'],
        message: 'Provide data.amount (rupees) or data.amount_paise (integer)',
      });
    }
    if (
      payload.data.amount_paise !== undefined &&
      payload.data.amount !== undefined &&
      Math.round(payload.data.amount * 100) !== payload.data.amount_paise
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['data', 'amount'],
        message: 'data.amount and data.amount_paise must represent the same value',
      });
    }
  });

interface NormalizedWebhookPayload {
  event_id: string;
  order_id: string;
  amount_paise: number;
  status: 'SUCCEEDED' | 'FAILED';
}

function parseWebhookPayload(parsedJson: unknown): NormalizedWebhookPayload {
  const isOfficialShape =
    typeof parsedJson === 'object' &&
    parsedJson !== null &&
    ('data' in parsedJson || 'type' in parsedJson);

  if (isOfficialShape) {
    const official = OfficialWebhookPayloadSchema.parse(parsedJson);
    return {
      event_id: official.id,
      order_id: official.data.order_id,
      amount_paise:
        official.data.amount_paise ?? Math.round(official.data.amount! * 100),
      status: official.type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED',
    };
  }

  const flat = FlatWebhookPayloadSchema.parse(parsedJson);
  return {
    event_id: flat.event_id,
    order_id: flat.order_id,
    amount_paise: flat.amount_paise ?? Math.round(flat.amount! * 100),
    status: flat.status,
  };
}

export interface WebhookResult {
  received: true;
  event_id: string;
  order_id: string;
  payment_status: 'SUCCEEDED' | 'FAILED';
}

interface LockedOrderRow {
  id: string;
  status: string;
  payment_status: string;
}

interface LockedPaymentRow {
  id: string;
  order_id: string;
  amount_paise: number;
  status: string;
}

/**
 * Verifies a signed payment webhook on raw UTF-8 bytes and applies it atomically.
 *
 * Security & Concurrency Invariants:
 * 1. HMAC-SHA256 + timingSafeEqual + 300s replay window checked BEFORE parsing JSON.
 * 2. payment_events(event_id) primary key insert guarantees atomic idempotency (409 on replay).
 * 3. Lock order: orders -> payments (consistent with order state machine lock ordering).
 * 4. Any validation error (cancelled order, amount mismatch, duplicate event) rolls back
 *    the entire transaction so rejected webhooks leave no trace in the database.
 */
export async function processPaymentWebhook(
  rawBody: unknown,
  signatureHeader: string | undefined
): Promise<WebhookResult> {
  if (!Buffer.isBuffer(rawBody)) {
    throw new AppError(400, 'INVALID_BODY', 'Webhook payload must be raw bytes');
  }

  const verification = verifyWebhookSignature(
    rawBody,
    signatureHeader,
    config.PAYMENT_WEBHOOK_SECRET
  );

  if (!verification.valid) {
    const message =
      verification.reason === 'STALE_TIMESTAMP'
        ? 'Webhook signature timestamp is outside the allowed 5-minute window'
        : 'Invalid webhook signature';
    throw new AppError(401, 'INVALID_SIGNATURE', message);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Webhook body is not valid JSON');
  }

  const payload = parseWebhookPayload(parsedJson);
  const amountPaise = payload.amount_paise;

  return withTx(async (client) => {
    // 1. Atomic idempotency guard on event_id
    const insertedEvent = await client.query<{ event_id: string }>(
      `INSERT INTO payment_events (event_id, raw_payload)
       VALUES ($1, $2::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [payload.event_id, JSON.stringify(parsedJson)]
    );

    if ((insertedEvent.rowCount ?? 0) === 0) {
      throw new AppError(409, 'DUPLICATE_EVENT', 'Webhook event already processed');
    }

    // 2. Lock orders row FIRST (matches global lock ordering invariant: orders -> ...)
    const orderResult = await client.query<LockedOrderRow>(
      `SELECT id, status, payment_status
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [payload.order_id]
    );

    const order = orderResult.rows[0];
    if (!order) {
      throw new AppError(422, 'ORDER_NOT_FOUND', 'Referenced order does not exist');
    }

    if (order.status === 'CANCELLED') {
      throw new AppError(
        422,
        'ORDER_CANCELLED',
        'Cannot apply payment webhook to a cancelled order'
      );
    }

    // 3. Lock payments row
    const paymentResult = await client.query<LockedPaymentRow>(
      `SELECT id, order_id, amount_paise, status
       FROM payments
       WHERE order_id = $1
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [payload.order_id]
    );

    const payment = paymentResult.rows[0];
    if (!payment) {
      throw new AppError(422, 'PAYMENT_NOT_FOUND', 'Payment record not found for order');
    }

    // 4. Prevent late FAILED or duplicate SUCCEEDED webhooks with a new event_id
    //    from overwriting an already-SUCCEEDED terminal payment state.
    if (payment.status === 'SUCCEEDED' || order.payment_status === 'SUCCEEDED') {
      throw new AppError(
        409,
        'ALREADY_PAID',
        'Order payment has already succeeded and cannot be overwritten'
      );
    }

    // 5. Verify exact integer paise amount match
    if (payment.amount_paise !== amountPaise) {
      throw new AppError(
        422,
        'AMOUNT_MISMATCH',
        'Payment webhook amount does not match expected order total'
      );
    }

    // 6. Update payment, order, event link, and audit trail atomically
    await client.query(
      `UPDATE payments
       SET status = $2, updated_at = now()
       WHERE id = $1`,
      [payment.id, payload.status]
    );

    await client.query(
      `UPDATE orders
       SET payment_status = $2, updated_at = now()
       WHERE id = $1`,
      [payload.order_id, payload.status]
    );

    await client.query(
      `UPDATE payment_events
       SET payment_id = $2
       WHERE event_id = $1`,
      [payload.event_id, payment.id]
    );

    await client.query(
      `INSERT INTO order_events (order_id, status, actor_id, reason)
       VALUES ($1, $2, NULL, $3)`,
      [
        payload.order_id,
        payload.status === 'SUCCEEDED' ? 'PAYMENT_SUCCEEDED' : 'PAYMENT_FAILED',
        `Webhook event ${payload.event_id}`,
      ]
    );

    return {
      received: true,
      event_id: payload.event_id,
      order_id: payload.order_id,
      payment_status: payload.status,
    };
  });
}
