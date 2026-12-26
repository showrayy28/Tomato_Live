import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { AppError } from '../errors.js';

export const USER_ROLES = ['customer', 'restaurant', 'rider', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export interface TokenPayload {
  sub: string;
  role: UserRole;
  iat?: number;
  exp?: number;
}

const JWT_ALGORITHM = 'HS256' as const;
export const JWT_EXPIRES_IN = '2h' as const;

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

/**
 * Sign a JWT token for an authenticated user.
 * Explicitly pins HS256 algorithm and 2-hour expiry.
 */
export function signToken(userId: string, role: UserRole): string {
  const payload: TokenPayload = { sub: userId, role };
  return jwt.sign(payload, config.JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    expiresIn: JWT_EXPIRES_IN,
  });
}

/**
 * Verify a JWT token and strictly validate the decoded payload shape.
 * Throws a uniform 401 AppError for missing, malformed, tampered, or expired tokens.
 */
export function verifyToken(token: string): TokenPayload {
  let decoded: string | jwt.JwtPayload;

  try {
    decoded = jwt.verify(token, config.JWT_SECRET, {
      algorithms: [JWT_ALGORITHM],
    });
  } catch {
    throw new AppError(401, 'INVALID_TOKEN', 'Token is invalid or expired');
  }

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.sub !== 'string' ||
    decoded.sub.length === 0 ||
    !isUserRole(decoded.role)
  ) {
    throw new AppError(401, 'INVALID_TOKEN', 'Token payload is invalid');
  }

  return {
    sub: decoded.sub,
    role: decoded.role,
    iat: typeof decoded.iat === 'number' ? decoded.iat : undefined,
    exp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
  };
}
