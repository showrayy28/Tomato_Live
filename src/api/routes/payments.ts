import express, { Router, Request, Response } from 'express';
import { processPaymentWebhook } from '../../modules/payments/service.js';

export const paymentsRouter = Router();

/**
 * POST /api/payments/webhook
 * Must be mounted BEFORE express.json() so HMAC-SHA256 is verified over raw UTF-8 bytes.
 */
paymentsRouter.post(
  '/webhook',
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req: Request, res: Response): Promise<void> => {
    const signature = req.header('X-Signature');
    const result = await processPaymentWebhook(req.body, signature);
    res.status(200).json(result);
  }
);
