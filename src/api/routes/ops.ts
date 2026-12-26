import { Router, Request, Response } from 'express';
import { listActiveOrderDelays } from '../../modules/support/tools.js';
import { authenticate, requireRole } from '../middleware/auth.js';

export const opsRouter = Router();

/**
 * GET /api/ops/delays
 * Admin-only operations view classifying delay causes for active (non-terminal) orders.
 */
opsRouter.get(
  '/delays',
  authenticate,
  requireRole('admin'),
  async (_req: Request, res: Response): Promise<void> => {
    const delays = await listActiveOrderDelays();
    res.status(200).json({ delays });
  }
);
