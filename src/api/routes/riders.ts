import { Router, Request, Response } from 'express';
import { AppError } from '../../errors.js';
import {
  RiderIdParamSchema,
  updateRiderLocation,
} from '../../modules/riders/location.js';
import { authenticate, requireRole } from '../middleware/auth.js';

export const ridersRouter = Router();

/**
 * POST /api/riders/:id/location
 * High-frequency rider GPS ping handler (Redis-only; zero Postgres writes).
 * Enforces rider role and self-ownership (403 if :id !== req.user.sub).
 */
ridersRouter.post(
  '/:id/location',
  authenticate,
  requireRole('rider'),
  async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    const riderId = RiderIdParamSchema.parse(req.params.id);
    if (riderId !== req.user.sub) {
      throw new AppError(403, 'FORBIDDEN', 'Cannot update another rider location');
    }

    const result = await updateRiderLocation(riderId, req.body);
    res.status(202).json(result);
  }
);
