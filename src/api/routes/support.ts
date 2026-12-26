import { Router, Request, Response } from 'express';
import { AppError } from '../../errors.js';
import { answerSupportQuestion } from '../../modules/support/service.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { RATE_LIMIT_CONFIGS, rateLimit } from '../middleware/ratelimit.js';

export const supportRouter = Router();

/**
 * POST /api/support/ask
 * Verbatim evaluator contract: grounded AI customer support with server-bound tools
 * and deterministic fallback when LLM is unavailable.
 */
supportRouter.post(
  '/ask',
  authenticate,
  requireRole('customer', 'admin'),
  rateLimit('support', RATE_LIMIT_CONFIGS.support),
  async (req: Request, res: Response): Promise<void> => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    const result = await answerSupportQuestion(req.body, req.user);
    res.status(200).json(result);
  }
);
