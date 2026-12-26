import { Router, Request, Response } from 'express';
import { seedActors } from '../../modules/eval/service.js';

export const evalRouter = Router();

/**
 * POST /api/eval/actors
 * Evaluator seeding hook (no auth; returns 404 when ENABLE_EVAL_HOOKS=false).
 */
evalRouter.post('/actors', async (req: Request, res: Response): Promise<void> => {
  const result = await seedActors(req.body);
  res.status(201).json(result);
});
