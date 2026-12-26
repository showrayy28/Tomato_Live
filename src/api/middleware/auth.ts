import { Request, Response, NextFunction, RequestHandler } from 'express';
import { TokenPayload, UserRole, verifyToken } from '../../utils/jwt.js';
import { AppError } from '../../errors.js';

// Extend Express Request with strictly typed authenticated user payload
declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
    }
  }
}

/**
 * Verifies Authorization: Bearer <token> header and attaches typed req.user.
 * Throws uniform 401 AppError when missing, malformed, tampered, or expired.
 */
export function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;

  if (!header) {
    throw new AppError(401, 'NO_TOKEN', 'Authorization header required');
  }

  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || parts[1].length === 0) {
    throw new AppError(
      401,
      'INVALID_TOKEN',
      'Authorization header must be in Bearer <token> format'
    );
  }

  req.user = verifyToken(parts[1]);
  next();
}

/**
 * Alias matching PLAN.md/DESIGN.md naming while preserving authenticate export.
 */
export const requireAuth: RequestHandler = authenticate;

/**
 * Role-based authorization middleware.
 * Must be mounted after authenticate().
 */
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new AppError(401, 'NO_TOKEN', 'Authentication required');
    }

    if (!roles.includes(req.user.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Insufficient permissions');
    }

    next();
  };
}

/**
 * Ownership check helper: returns true when user owns the resource or is an admin.
 */
export function isOwnerOrAdmin(user: TokenPayload, ownerId: string): boolean {
  return user.role === 'admin' || user.sub === ownerId;
}
