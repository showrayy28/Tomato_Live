import { Router, Request, Response } from 'express';
import { AppError } from '../../errors.js';
import { orderService } from '../../modules/orders/service.js';
import { authenticate, requireRole } from '../middleware/auth.js';

export const ordersRouter = Router();

/**
 * POST /api/orders
 * Creates a new order idempotently using the Idempotency-Key header.
 * Strictly restricted to authenticated customers.
 */
ordersRouter.post(
  '/',
  authenticate,
  requireRole('customer'),
  async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    const idempotencyKey = req.header('Idempotency-Key');
    const result = await orderService.createOrderIdempotent(
      req.user.sub,
      idempotencyKey,
      req.body
    );

    if (result.replayed) {
      res.setHeader('Idempotency-Replayed', 'true');
    }

    res.status(result.status).json(result.body);
  }
);
