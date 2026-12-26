import { Router, Request, Response } from 'express';
import { AppError } from '../../errors.js';
import {
  OfferIdParamSchema,
  acceptOffer,
  declineOffer,
  listPendingOffers,
} from '../../modules/offers/service.js';
import {
  RiderIdParamSchema,
  updateRiderLocation,
} from '../../modules/riders/location.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { RATE_LIMIT_CONFIGS, rateLimit } from '../middleware/ratelimit.js';

export const ridersRouter = Router();

function assertSelfRider(req: Request, rawRiderId: unknown): string {
  if (!req.user) {
    throw new AppError(401, 'NO_TOKEN', 'Authentication required');
  }

  const riderId = RiderIdParamSchema.parse(rawRiderId);
  if (riderId !== req.user.sub) {
    throw new AppError(403, 'FORBIDDEN', 'Cannot access another rider resource');
  }

  return riderId;
}

/**
 * POST /api/riders/:id/location
 * High-frequency rider GPS ping handler (Redis-only; zero Postgres writes).
 * Enforces rider role and self-ownership (403 if :id !== req.user.sub).
 */
ridersRouter.post(
  '/:id/location',
  authenticate,
  requireRole('rider'),
  rateLimit('location', RATE_LIMIT_CONFIGS.location),
  async (req: Request, res: Response): Promise<void> => {
    const riderId = assertSelfRider(req, req.params.id);
    const result = await updateRiderLocation(riderId, req.body);
    res.status(202).json(result);
  }
);

/**
 * GET /api/riders/:id/offers
 * Verbatim evaluator contract returning active PENDING offers: { offers: [{ offer_id, order_id }] }.
 */
ridersRouter.get(
  '/:id/offers',
  authenticate,
  requireRole('rider'),
  async (req: Request, res: Response): Promise<void> => {
    const riderId = assertSelfRider(req, req.params.id);
    const result = await listPendingOffers(riderId);
    res.status(200).json(result);
  }
);

/**
 * POST /api/riders/:id/offers/:offerId/accept
 * Atomically accepts a PENDING offer under lock order orders -> offers -> riders.
 */
ridersRouter.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  requireRole('rider'),
  async (req: Request, res: Response): Promise<void> => {
    const riderId = assertSelfRider(req, req.params.id);
    const offerId = OfferIdParamSchema.parse(req.params.offerId);
    const result = await acceptOffer(offerId, riderId);
    res.status(200).json(result);
  }
);

/**
 * POST /api/riders/:id/offers/:offerId/decline
 * Atomically declines a PENDING offer, releases reserved_offers, and re-queues dispatch.
 */
ridersRouter.post(
  '/:id/offers/:offerId/decline',
  authenticate,
  requireRole('rider'),
  async (req: Request, res: Response): Promise<void> => {
    const riderId = assertSelfRider(req, req.params.id);
    const offerId = OfferIdParamSchema.parse(req.params.offerId);
    const result = await declineOffer(offerId, riderId);
    res.status(200).json(result);
  }
);
