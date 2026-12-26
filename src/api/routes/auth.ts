import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { pool } from '../../db/pool.js';
import { AppError } from '../../errors.js';
import {
  comparePassword,
  consumeDummyPasswordCheck,
  hashPassword,
} from '../../utils/crypto.js';
import { USER_ROLES, UserRole, isUserRole, signToken } from '../../utils/jwt.js';
import { authenticate } from '../middleware/auth.js';
import { RATE_LIMIT_CONFIGS, rateLimit } from '../middleware/ratelimit.js';

export const authRouter = Router();

const RegisterSchema = z.object({
  email: z.string().trim().email('Valid email is required').transform((v) => v.toLowerCase()),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must not exceed 72 characters')
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 72, {
      message: 'Password must not exceed 72 UTF-8 bytes',
    }),
  name: z.string().trim().min(1, 'Name is required').max(120, 'Name is too long'),
  role: z.enum(USER_ROLES).default('customer'),
});

const LoginSchema = z.object({
  email: z.string().trim().email('Valid email is required').transform((v) => v.toLowerCase()),
  password: z.string().min(1, 'Password is required'),
});

interface PublicUserRow {
  id: string;
  email: string;
  role: string;
  name: string;
  created_at: Date | string;
}

interface AuthUserRow extends PublicUserRow {
  password_hash: string;
}

export interface PublicUser {
  id: string;
  email: string;
  role: UserRole;
  name: string;
  created_at: string;
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}

function toPublicUser(row: PublicUserRow): PublicUser {
  if (!isUserRole(row.role)) {
    throw new AppError(500, 'INTERNAL_ERROR', 'User role in database is invalid');
  }

  return {
    id: row.id,
    email: row.email,
    role: row.role,
    name: row.name,
    created_at:
      row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

/**
 * POST /api/auth/register
 * Creates a new user with a bcrypt-hashed password and returns a JWT token.
 */
authRouter.post(
  '/register',
  rateLimit('auth', RATE_LIMIT_CONFIGS.auth),
  async (req: Request, res: Response): Promise<void> => {
  const input = RegisterSchema.parse(req.body);

  if (
    input.role === 'admin' &&
    config.NODE_ENV === 'production' &&
    !config.ALLOW_ADMIN_SELF_REGISTER
  ) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Admin self-registration is disabled in production'
    );
  }

  const passwordHash = await hashPassword(input.password);

  let row: PublicUserRow;
  try {
    const result = await pool.query<PublicUserRow>(
      `INSERT INTO users (email, password_hash, role, name)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, role, name, created_at`,
      [input.email, passwordHash, input.role, input.name]
    );
    row = result.rows[0];
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }
    throw error;
  }

  const user = toPublicUser(row);
  const token = signToken(user.id, user.role);

  res.status(201).json({ token, user });
});

/**
 * POST /api/auth/login
 * Authenticates a user by email and password and returns a JWT token.
 */
authRouter.post(
  '/login',
  rateLimit('auth', RATE_LIMIT_CONFIGS.auth),
  async (req: Request, res: Response): Promise<void> => {
  const input = LoginSchema.parse(req.body);

  const result = await pool.query<AuthUserRow>(
    `SELECT id, email, password_hash, role, name, created_at
     FROM users
     WHERE email = $1`,
    [input.email]
  );

  const row = result.rows[0];
  if (!row) {
    await consumeDummyPasswordCheck(input.password);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const isPasswordValid = await comparePassword(input.password, row.password_hash);
  if (!isPasswordValid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const user = toPublicUser(row);
  const token = signToken(user.id, user.role);

  res.status(200).json({ token, user });
});

/**
 * GET /api/auth/me
 * Returns the authenticated user's safe profile (never includes password_hash).
 */
authRouter.get('/me', authenticate, async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    throw new AppError(401, 'NO_TOKEN', 'Authentication required');
  }

  const result = await pool.query<PublicUserRow>(
    `SELECT id, email, role, name, created_at
     FROM users
     WHERE id = $1`,
    [req.user.sub]
  );

  const row = result.rows[0];
  if (!row) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  res.status(200).json({ user: toPublicUser(row) });
});
