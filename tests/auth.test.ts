import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express, { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { compare } from 'bcryptjs';

const { jwtSecret, mockUsers, mockQuery } = vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/tomato_test';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-chars-long';
  process.env.WEBHOOK_SECRET = 'test-webhook-secret';

  interface HoistedMockUserRow {
    id: string;
    email: string;
    password_hash: string;
    role: string;
    name: string;
    created_at: Date;
  }

  const users = new Map<string, HoistedMockUserRow>();

  const query = vi.fn(
    async (
      sql: string,
      params: readonly unknown[] = []
    ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> => {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.startsWith('INSERT INTO users')) {
        const email = String(params[0]);
        const passwordHash = String(params[1]);
        const role = String(params[2]);
        const name = String(params[3]);

        for (const existing of users.values()) {
          if (existing.email === email) {
            const dupError = Object.assign(
              new Error('duplicate key value violates unique constraint'),
              { code: '23505' }
            );
            throw dupError;
          }
        }

        const row: HoistedMockUserRow = {
          id: crypto.randomUUID(),
          email,
          password_hash: passwordHash,
          role,
          name,
          created_at: new Date(),
        };
        users.set(row.id, row);

        return {
          rows: [
            {
              id: row.id,
              email: row.email,
              role: row.role,
              name: row.name,
              created_at: row.created_at,
            },
          ],
          rowCount: 1,
        };
      }

      if (normalized.includes('FROM users WHERE email = $1')) {
        const email = String(params[0]);
        const found = Array.from(users.values()).find((u) => u.email === email);
        if (!found) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [
            {
              id: found.id,
              email: found.email,
              password_hash: found.password_hash,
              role: found.role,
              name: found.name,
              created_at: found.created_at,
            },
          ],
          rowCount: 1,
        };
      }

      if (normalized.includes('FROM users WHERE id = $1')) {
        const id = String(params[0]);
        const found = users.get(id);
        if (!found) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [
            {
              id: found.id,
              email: found.email,
              role: found.role,
              name: found.name,
              created_at: found.created_at,
            },
          ],
          rowCount: 1,
        };
      }

      throw new Error(`Unexpected SQL query in auth.test.ts: ${normalized}`);
    }
  );

  return {
    jwtSecret: process.env.JWT_SECRET,
    mockUsers: users,
    mockQuery: query,
  };
});

vi.mock('../src/db/pool.js', () => ({
  pool: {
    query: mockQuery,
  },
}));

import { createApp } from '../src/api/app.js';
import { config } from '../src/config.js';
import { errorHandler } from '../src/errors.js';
import { requestIdMiddleware } from '../src/api/middleware/logging.js';
import { authenticate, isOwnerOrAdmin, requireRole } from '../src/api/middleware/auth.js';
import { openApiSpec } from '../src/api/routes/docs.js';
import { USER_ROLES, signToken, verifyToken } from '../src/utils/jwt.js';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id?: string;
    details?: unknown;
  };
}

function expectUniformError(body: unknown, expectedCode: string): void {
  expect(typeof body).toBe('object');
  expect(body).not.toBeNull();
  const envelope = body as ErrorEnvelope;
  expect(envelope.error).toBeDefined();
  expect(envelope.error.code).toBe(expectedCode);
  expect(typeof envelope.error.message).toBe('string');
  expect(typeof envelope.error.request_id).toBe('string');
  expect((envelope.error.request_id ?? '').length).toBeGreaterThan(0);
}

function createRbacTestApp() {
  const testApp = express();
  testApp.use(requestIdMiddleware);
  testApp.use(express.json());

  testApp.get(
    '/protected/admin',
    authenticate,
    requireRole('admin'),
    (req: Request, res: Response) => {
      res.status(200).json({ ok: true, user: req.user });
    }
  );

  testApp.get(
    '/protected/dispatch',
    authenticate,
    requireRole('rider', 'admin'),
    (req: Request, res: Response) => {
      res.status(200).json({ ok: true, role: req.user?.role });
    }
  );

  testApp.use(errorHandler);
  return testApp;
}

describe('C05: JWT Authentication & RBAC', () => {
  const app = createApp();
  const rbacApp = createRbacTestApp();

  beforeEach(() => {
    mockUsers.clear();
    mockQuery.mockClear();
  });

  describe('POST /api/auth/register', () => {
    it('registers a user with hashed password, returns JWT, and never leaks password_hash', async () => {
      const res = await request(app).post('/api/auth/register').send({
        email: '  Customer@Example.COM ',
        password: 'StrongPassword123!',
        name: 'Aarav Sharma',
        role: 'customer',
      });

      expect(res.status).toBe(201);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user.email).toBe('customer@example.com');
      expect(res.body.user.role).toBe('customer');
      expect(res.body.user.name).toBe('Aarav Sharma');
      expect(res.body.user.password_hash).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain('password_hash');

      const stored = mockUsers.get(res.body.user.id);
      expect(stored).toBeDefined();
      expect(stored?.password_hash).not.toBe('StrongPassword123!');
      expect(await compare('StrongPassword123!', stored?.password_hash ?? '')).toBe(true);

      const decoded = verifyToken(res.body.token);
      expect(decoded.sub).toBe(res.body.user.id);
      expect(decoded.role).toBe('customer');
    });

    it('supports all four strictly defined roles', async () => {
      for (const role of USER_ROLES) {
        const res = await request(app).post('/api/auth/register').send({
          email: `${role}@example.com`,
          password: 'StrongPassword123!',
          name: `${role} user`,
          role,
        });

        expect(res.status).toBe(201);
        expect(res.body.user.role).toBe(role);
      }
    });

    it('blocks admin self-registration in production unless ALLOW_ADMIN_SELF_REGISTER is true', async () => {
      const prevEnv = config.NODE_ENV;
      const prevFlag = config.ALLOW_ADMIN_SELF_REGISTER;
      try {
        config.NODE_ENV = 'production';
        config.ALLOW_ADMIN_SELF_REGISTER = false;

        const blocked = await request(app).post('/api/auth/register').send({
          email: 'blocked-admin@example.com',
          password: 'StrongPassword123!',
          name: 'Blocked Admin',
          role: 'admin',
        });

        expect(blocked.status).toBe(403);
        expectUniformError(blocked.body, 'FORBIDDEN');
        expect(mockUsers.size).toBe(0);

        config.ALLOW_ADMIN_SELF_REGISTER = true;
        const allowed = await request(app).post('/api/auth/register').send({
          email: 'allowed-admin@example.com',
          password: 'StrongPassword123!',
          name: 'Allowed Admin',
          role: 'admin',
        });

        expect(allowed.status).toBe(201);
        expect(allowed.body.user.role).toBe('admin');
      } finally {
        config.NODE_ENV = prevEnv;
        config.ALLOW_ADMIN_SELF_REGISTER = prevFlag;
      }
    });

    it('rejects duplicate emails with uniform 409 error envelope', async () => {
      await request(app).post('/api/auth/register').send({
        email: 'dup@example.com',
        password: 'StrongPassword123!',
        name: 'First User',
      });

      const res = await request(app).post('/api/auth/register').send({
        email: 'DUP@example.com',
        password: 'AnotherPassword123!',
        name: 'Second User',
      });

      expect(res.status).toBe(409);
      expectUniformError(res.body, 'EMAIL_EXISTS');
    });

    it('rejects invalid roles and weak passwords with uniform 400 VALIDATION_ERROR', async () => {
      const res = await request(app).post('/api/auth/register').send({
        email: 'bad@example.com',
        password: 'short',
        name: 'Bad Role User',
        role: 'superadmin',
      });

      expect(res.status).toBe(400);
      expectUniformError(res.body, 'VALIDATION_ERROR');
      expect(Array.isArray(res.body.error.details)).toBe(true);
    });
  });

  describe('POST /api/auth/login', () => {
    it('logs in with valid credentials and returns 200 with JWT and safe user object', async () => {
      await request(app).post('/api/auth/register').send({
        email: 'rider@example.com',
        password: 'RiderPassword123!',
        name: 'Rohan Rider',
        role: 'rider',
      });

      const res = await request(app).post('/api/auth/login').send({
        email: 'RIDER@example.com',
        password: 'RiderPassword123!',
      });

      expect(res.status).toBe(200);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user.email).toBe('rider@example.com');
      expect(res.body.user.role).toBe('rider');
      expect(res.body.user.password_hash).toBeUndefined();
    });

    it('returns uniform 401 INVALID_CREDENTIALS for wrong password', async () => {
      await request(app).post('/api/auth/register').send({
        email: 'user@example.com',
        password: 'CorrectPassword123!',
        name: 'Test User',
      });

      const res = await request(app).post('/api/auth/login').send({
        email: 'user@example.com',
        password: 'WrongPassword123!',
      });

      expect(res.status).toBe(401);
      expectUniformError(res.body, 'INVALID_CREDENTIALS');
    });

    it('returns uniform 401 INVALID_CREDENTIALS for unknown email', async () => {
      const res = await request(app).post('/api/auth/login').send({
        email: 'nobody@example.com',
        password: 'SomePassword123!',
      });

      expect(res.status).toBe(401);
      expectUniformError(res.body, 'INVALID_CREDENTIALS');
    });
  });

  describe('authenticate middleware & GET /api/auth/me', () => {
    it('returns 401 NO_TOKEN when Authorization header is missing', async () => {
      const res = await request(app).get('/api/auth/me');
      expect(res.status).toBe(401);
      expectUniformError(res.body, 'NO_TOKEN');
    });

    it('returns 401 INVALID_TOKEN when header is not Bearer format', async () => {
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Basic abc123');
      expect(res.status).toBe(401);
      expectUniformError(res.body, 'INVALID_TOKEN');
    });

    it('returns 401 INVALID_TOKEN for tampered JWT', async () => {
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not.a.valid.jwt');
      expect(res.status).toBe(401);
      expectUniformError(res.body, 'INVALID_TOKEN');
    });

    it('returns 401 INVALID_TOKEN for expired JWT', async () => {
      const expiredToken = jwt.sign(
        { sub: randomUUID(), role: 'customer' },
        jwtSecret,
        { algorithm: 'HS256', expiresIn: -10 }
      );

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expectUniformError(res.body, 'INVALID_TOKEN');
    });

    it('returns 401 INVALID_TOKEN when JWT payload has unsupported role', async () => {
      const badRoleToken = jwt.sign(
        { sub: randomUUID(), role: 'ghost' },
        jwtSecret,
        { algorithm: 'HS256', expiresIn: '1h' }
      );

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${badRoleToken}`);

      expect(res.status).toBe(401);
      expectUniformError(res.body, 'INVALID_TOKEN');
    });

    it('returns 200 with safe user profile for valid JWT', async () => {
      const regRes = await request(app).post('/api/auth/register').send({
        email: 'me@example.com',
        password: 'MyPassword123!',
        name: 'Me User',
        role: 'restaurant',
      });

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${regRes.body.token}`);

      expect(res.status).toBe(200);
      expect(res.body.user.id).toBe(regRes.body.user.id);
      expect(res.body.user.role).toBe('restaurant');
      expect(res.body.user.password_hash).toBeUndefined();
    });
  });

  describe('requireRole RBAC middleware', () => {
    it('returns 403 FORBIDDEN when user role is not allowed', async () => {
      const customerToken = signToken(randomUUID(), 'customer');

      const res = await request(rbacApp)
        .get('/protected/admin')
        .set('Authorization', `Bearer ${customerToken}`);

      expect(res.status).toBe(403);
      expectUniformError(res.body, 'FORBIDDEN');
    });

    it('returns 200 when user role is explicitly allowed', async () => {
      const adminId = randomUUID();
      const adminToken = signToken(adminId, 'admin');

      const res = await request(rbacApp)
        .get('/protected/admin')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.user.sub).toBe(adminId);
      expect(res.body.user.role).toBe('admin');
    });

    it('returns 200 when role is one of multiple allowed roles', async () => {
      const riderToken = signToken(randomUUID(), 'rider');

      const res = await request(rbacApp)
        .get('/protected/dispatch')
        .set('Authorization', `Bearer ${riderToken}`);

      expect(res.status).toBe(200);
      expect(res.body.role).toBe('rider');
    });
  });

  describe('isOwnerOrAdmin helper and OpenAPI docs', () => {
    it('checks resource ownership and admin override', () => {
      expect(isOwnerOrAdmin({ sub: 'user-1', role: 'customer' }, 'user-1')).toBe(true);
      expect(isOwnerOrAdmin({ sub: 'user-1', role: 'customer' }, 'user-2')).toBe(false);
      expect(isOwnerOrAdmin({ sub: 'admin-1', role: 'admin' }, 'user-2')).toBe(true);
    });

    it('documents auth routes and bearerAuth scheme in OpenAPI spec', () => {
      expect(openApiSpec.components.securitySchemes.bearerAuth.type).toBe('http');
      expect(openApiSpec.components.securitySchemes.bearerAuth.scheme).toBe('bearer');
      expect(openApiSpec.paths).toHaveProperty('/api/auth/register');
      expect(openApiSpec.paths).toHaveProperty('/api/auth/login');
      expect(openApiSpec.paths).toHaveProperty('/api/auth/me');
    });
  });
});
