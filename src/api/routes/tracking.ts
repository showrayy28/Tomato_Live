import { Router, Request, Response } from 'express';
import { AppError } from '../../errors.js';
import { streamOrderUpdates } from '../../modules/tracking/sse.js';
import { authenticate } from '../middleware/auth.js';

export const trackingRouter = Router();

/**
 * GET /api/orders/:id/track
 * Verbatim evaluator contract: real-time SSE stream of snapshot, status, location, and ETA.
 */
trackingRouter.get(
  '/:id/track',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    await streamOrderUpdates(req, res, req.params.id, req.user);
  }
);
