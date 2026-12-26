import { Router, Request, Response } from 'express';
import { AppError } from '../../errors.js';
import { orderService } from '../../modules/orders/service.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { RATE_LIMIT_CONFIGS, rateLimit } from '../middleware/ratelimit.js';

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
  rateLimit('orders', RATE_LIMIT_CONFIGS.orders),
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

/**
 * GET /api/orders/:id
 * Retrieves an order for participants (customer, restaurant, assigned rider) or admin.
 * Returns 404 for unauthorized callers to prevent ID enumeration.
 */
ordersRouter.get(
  '/:id',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    const order = await orderService.getOrder(req.params.id, req.user);
    res.status(200).json(order);
  }
);

/**
 * POST /api/orders/:id/status
 * Transitions order status under FOR UPDATE lock with state machine, role, ownership,
 * and payment enforcement. Writes dispatch_outbox atomically on READY.
 */
ordersRouter.post(
  '/:id/status',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    const updated = await orderService.transitionStatus(
      req.params.id,
      req.body,
      req.user
    );
    res.status(200).json(updated);
  }
);
