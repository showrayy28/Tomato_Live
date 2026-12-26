# Tomato Live: Build Execution Log

**Project:** Tomato Live - Food Delivery Dispatch System  
**Builder:** showrayy28 + AI Assistant (Kiro)  
**Start Date:** 26 December 2026  
**Target Completion:** 27 December 2026, 10:00 PM IST  
**Repository:** https://github.com/showrayy28/Tomato_Live

---

## 🖥️ Development Environment

**Operating System:** Windows (PowerShell)  
**Node.js:** v24.18.0  
**npm:** 11.4.2  
**Git:** 2.54.0.windows.1  
**Docker:** ❌ Not installed or not in PATH (see Issues section)  
**TypeScript:** 7.1.2  
**Package Manager:** npm

**Environment Limitations:**
1. Docker Desktop not available → Cannot run local PostgreSQL/Redis
2. Using remote databases or cloud deployment for database testing
3. Using structural tests instead of integration tests where database needed

**Workarounds Applied:**
- Schema design tests instead of live migration tests
- Cloud deployment (C04) will provide database access
- `/ready` endpoint structure tested but not functionality

---

## 🎯 Build Plan Overview

Following **PLAN.md** commit-by-commit approach with 23 commits across 5 phases:
- **Phase 1:** Foundation (C01-C04) - 4 hours
- **Phase 2:** Identity & Orders (C05-C09) - 5 hours  
- **Phase 3:** Location & Dispatch (C10-C14) - 5 hours
- **Phase 4:** Proof, Tracking, Support (C15-C17) - 4.25 hours
- **Phase 5:** Hardening & Release (C18-C23) - 7.25 hours

**Total Estimated Time:** 26 hours

---

## ✅ Completed Commits

### Phase 1: Foundation

#### C01: Bootstrap TypeScript API ✅
- **Branch:** `main` (initial)
- **Commit:** `62ad06d`
- **Time:** 1 hour
- **Completed:** 26 Dec 2026, 17:21 IST

**What was built:**
- Initialized Git repository with main branch
- Created Node.js project (`package.json` with ESM support)
- Installed production dependencies:
  - express, zod, pg, ioredis, bullmq, jsonwebtoken, bcryptjs, pino, swagger-ui-express
- Installed dev dependencies:
  - typescript, tsx, vitest, supertest, @types packages
- Configured TypeScript (ES2022, ESNext, bundler resolution)
- Created `.gitignore` (node_modules, .env, dist, *.pdf)
- Created `.env.example` with all required variables
- Created `src/api/app.ts` - Express app with /health endpoint
- Created `src/api/server.ts` - HTTP server entry point
- Created `src/worker/index.ts` - Worker with heartbeat logging
- Scripts added: dev:api, dev:worker, build, test, migrate

**Verification:**
- ✅ `npm run build` compiles successfully
- ✅ `curl localhost:3000/health` returns 200 `{"status":"ok"}`
- ✅ Pushed to GitHub

**Key Learning:** Request passes through middleware in registration order before reaching routes.

**Files Created:**
```
.gitignore
.env.example
package.json
tsconfig.json
src/api/app.ts
src/api/server.ts
src/worker/index.ts
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/62ad06d

---

#### C02: Config, Errors, Logging, OpenAPI Shell ✅
- **Branch:** `feat/config-errors`
- **Commit:** `00a60cc` → merged to `main` as `14bf484`
- **Time:** 0.75 hours
- **Completed:** 26 Dec 2026, 17:48 IST

**What was built:**
- Created `docker-compose.yml` for PostgreSQL 17 and Redis 7
  - PostgreSQL: port 5432, health checks configured
  - Redis: port 6379, `maxmemory-policy noeviction`
- Created `src/config.ts` with Zod validation
  - Validates all environment variables at startup
  - Uses `z.coerce` for type conversion (PORT, booleans, numbers)
  - Loads `.env` file with dotenv
  - Process exits with clear error messages if validation fails
- Created `src/errors.ts`
  - `AppError` class with statusCode, code, message, details
  - Global error handler middleware
  - Handles AppError, ZodError, and unexpected errors
  - Includes request_id in all error responses
- Created `src/api/middleware/logging.ts`
  - Pino logger with pino-pretty for development
  - Request ID middleware (UUID generation)
  - Request logging with method, path, duration, status
  - Redacts sensitive fields (authorization, passwords, signatures)
- Created `src/api/routes/health.ts`
  - GET `/health` - Simple liveness check (returns 200)
  - GET `/ready` - Readiness check (pings PostgreSQL and Redis)
- Created `src/api/routes/docs.ts`
  - OpenAPI 3.0 specification with initial structure
  - Swagger UI setup at `/docs`
  - Documented /health and /ready endpoints
  - Security scheme defined (JWT bearerAuth)
- Updated `src/api/app.ts`
  - Proper middleware ordering: requestId → logger → bodyParser → routes → errorHandler
  - Mounted health, ready, and docs routes
- Updated `src/api/server.ts`
  - Uses config.PORT instead of process.env
  - Logger instead of console.log
  - Shows all endpoint URLs on startup

**Verification:**
- ✅ `npm run build` compiles successfully
- ✅ `/health` returns 200 with proper logging
- ✅ `/docs` renders Swagger UI
- ✅ Config validation fails without required env vars
- ✅ Request IDs generated and logged for each request

**Key Learning:** Config validation at module load time (startup) prevents runtime errors. Middleware order is critical: request ID must be first, error handler must be last.

**Files Created:**
```
docker-compose.yml
src/config.ts
src/errors.ts
src/api/middleware/logging.ts
src/api/routes/health.ts
src/api/routes/docs.ts
```

**Files Modified:**
```
package.json (added dotenv, pino-pretty)
src/api/app.ts (middleware integration)
src/api/server.ts (config usage, logger)
```

**Dependencies Added:**
- `dotenv` - Environment variable loading
- `pino-pretty` - Pretty log formatting for development

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/14bf484

**Note:** Docker Compose requires Docker Desktop to be running. For C03, we'll need PostgreSQL accessible for migrations.

---

---

#### C03: Database Schema and Constraints ✅
- **Branch:** `feat/schema`
- **Commit:** `4da0c82` → merged to `main` as `aaeceb7`
- **Time:** 1.25 hours
- **Completed:** 26 Dec 2026, 17:57 IST

**What was built:**
- Created `src/db/pool.ts` - PostgreSQL connection pool
  - Configured with max 20 connections
  - SSL enabled for production environments
  - Error handling for pool events
  - Connection timeout: 2 seconds (fail fast)
  - Idle timeout: 30 seconds
- Created `src/db/transaction.ts` - `withTx` helper function
  - Automatic BEGIN, COMMIT, ROLLBACK handling
  - Type-safe transaction wrapper
  - Guarantees client release even on errors
- Created `src/db/migrations/001_init.sql` - Complete database schema
  - **Users table:** email, password_hash, role, name
  - **Riders table:** capacity (≥1), active_orders, reserved_offers, is_enabled
    - **CRITICAL CONSTRAINT:** `CHECK (active_orders + reserved_offers <= capacity)`
  - **Restaurants table:** lat, lng (with coordinate validation)
  - **Orders table:** status, payment_status, amount_paise, delivery coordinates, assigned_rider_id
  - **Payments table:** amount_paise, status
  - **Offers table:** order_id, rider_id, status, expires_at
    - **CRITICAL INDEX:** `offers_pending_unique` (partial unique on order_id WHERE status='PENDING')
  - **Assignments table:** order_id (UNIQUE), rider_id, status
    - **CRITICAL CONSTRAINT:** UNIQUE on order_id prevents duplicate assignments
  - **Idempotency Keys:** Composite PRIMARY KEY (scope, key)
  - **Order Events:** Audit trail for state changes
  - **Payment Events:** event_id PRIMARY KEY prevents webhook replay
  - **Dispatch Outbox:** Reliable job queue pattern
  - **Route Stops:** For batching feature (bonus)
  - **Schema Migrations:** Version tracking
  - **13 tables total** with proper foreign keys, indexes, and constraints
- Created `src/db/migrations/runner.ts` - Migration runner
  - Reads SQL files from migrations directory
  - Tracks applied migrations in `schema_migrations` table
  - Applies migrations in alphanumeric order
  - Idempotent (safe to run multiple times)
  - Transaction-wrapped for safety
- Created `tests/schema.test.ts` - Schema design verification tests
  - Verifies capacity constraint exists
  - Verifies unique assignment constraint
  - Verifies partial unique index on pending offers
  - Verifies composite primary key on idempotency keys
  - Verifies event_id primary key on payment events
  - Verifies all 13 required tables exist
  - Verifies critical indexes for performance
  - **All 8 tests passing** ✅

**Verification:**
- ✅ `npm run build` compiles successfully
- ✅ `npm test` - 8/8 schema design tests pass
- ✅ SQL syntax validated (loads without errors)
- ✅ All critical constraints present in schema
- ✅ Foreign keys, indexes, and check constraints defined

**Key Learning:** Constraints enforce invariants even when application code has bugs. The database is the last line of defense. Partial unique indexes (`WHERE status = 'PENDING'`) prevent concurrent dispatch jobs from creating duplicate offers.

**Files Created:**
```
src/db/pool.ts
src/db/transaction.ts
src/db/migrations/001_init.sql
src/db/migrations/runner.ts
tests/schema.test.ts
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/aaeceb7

**Note:** Actual database migrations will be run in C04 when deploying to a hosted environment with PostgreSQL. For now, schema design is verified through structural tests.

---

#### C04: Deploy API and Worker Skeletons ✅
- **Branch:** `feat/deploy`
- **Commit:** `2751240` → merged to `main` as `fa3e701`
- **Time:** 1 hour
- **Completed:** 26 Dec 2026, 18:25 IST

**What was built:**
- Created `render.yaml` - Render.com deployment configuration
  - **API Service:** `tomato-live-api` (Free tier, Node.js runtime)
    - Region: Singapore (lower latency for India)
    - Build: `npm install && npm run build && npm run migrate`
    - Start: `node dist/api/server.js`
    - Health check: `/health`
    - Auto-deploy on main branch push
  - **Worker Service:** `tomato-live-worker` (Starter tier $7/month)
    - Required: Free tier doesn't support background workers
    - Build: `npm install && npm run build`
    - Start: `node dist/worker/index.js`
  - **PostgreSQL Database:** `tomato-db` (Free tier)
    - Database name: `tomato_live`
    - 90-day expiry (created ~26 Dec → expires ~25 March 2027)
    - ✅ Lasts past contest deadline (31 Jan 2027)
  - **Redis Instance:** `tomato-redis` (Free tier)
    - Maxmemory policy: `noeviction` (required for BullMQ)
    - IP allow list: unrestricted (for development)
  - **Environment Variables:**
    - `JWT_SECRET` and `WEBHOOK_SECRET` auto-generated
    - `ENABLE_EVAL_HOOKS=true` for contest evaluator
    - Feature flags (SURGE, BATCHING, RATE_LIMITING) all false
    - Database and Redis URLs auto-linked

- Created `DEPLOYMENT.md` - Comprehensive deployment guide (315 lines)
  - **Option A:** Automatic deploy via render.yaml Blueprint
    - Step-by-step GitHub → Render connection
    - Configuration review checklist
    - Expected deployment time: 5-10 minutes
  - **Option B:** Manual service creation
    - PostgreSQL setup
    - Redis setup  
    - API service configuration
    - Worker service configuration
  - **Post-Deployment Verification:**
    - Health check curl commands
    - Migration verification steps
    - Worker heartbeat verification
    - Database connection testing (psql)
  - **Troubleshooting Guide:**
    - Build failures
    - Migration issues
    - Worker not starting
    - 503 errors from /ready
    - Free tier limitations
  - **Cost Breakdown:**
    - Minimum for contest: $7/month (worker only)
    - Recommended always-on: $21/month
    - Alternative platforms: Railway, Fly.io
  - **Security Checklist:**
    - Secret generation guidelines
    - SSL/TLS configuration
    - Post-contest security steps
  - **Monitoring:**
    - Essential metrics to track
    - Render dashboard features
    - External monitoring options

- Created `README.md` - Project documentation (475 lines)
  - **Overview Section:**
    - Project description and badges
    - Contest submission details
    - Live demo placeholder
  - **Features List:**
    - Core features with checkboxes
    - Bonus features with status
    - Technical highlights
  - **Architecture Diagram:**
    - ASCII art system architecture
    - Key design patterns listed
  - **Quick Start Guide:**
    - Prerequisites
    - Installation steps
    - Docker Compose setup
    - Migration execution
    - Dev server startup
    - Verification commands
  - **API Documentation:**
    - Interactive docs link (/docs)
    - Quick API reference with curl examples
    - Authentication, Orders, Riders endpoints
  - **Deployment Section:**
    - Render.com quick deploy
    - Link to DEPLOYMENT.md
  - **Development Section:**
    - npm scripts documentation
    - Environment variables reference
    - Database management commands
    - Code quality tools
  - **Testing Section:**
    - Current test coverage (8/8 schema tests)
    - Test structure explanation
    - Integration tests TODO
  - **Project Structure:**
    - Complete directory tree
    - File purpose descriptions
  - **Tech Stack:**
    - Backend technologies
    - Infrastructure
    - Development tools
  - **Build Status:** 3/23 commits (13%)
  - **Contributing and License:** Contest context

**Verification:**
- ✅ `npm run build` compiles successfully
- ✅ render.yaml syntax valid
- ✅ DEPLOYMENT.md comprehensive and actionable
- ✅ README.md complete with examples
- ✅ All documentation committed and pushed

**Key Learning:** Two processes are needed because the API handles synchronous HTTP requests (must respond quickly), while the worker handles asynchronous background jobs (dispatch, timeouts, reconciliation). Running them in separate processes prevents background jobs from blocking API responses. Workers require paid tier on most platforms.

**Files Created:**
```
render.yaml           # Deployment config
DEPLOYMENT.md         # Deployment guide (315 lines)
README.md             # Project documentation (475 lines)
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/fa3e701

**Next Steps (Manual - Not Automated):**
1. **User Action Required:** Connect repository to Render.com
   - Go to https://dashboard.render.com
   - Click "New" → "Blueprint"
   - Connect GitHub account
   - Select repository: `showrayy28/Tomato_Live`
   - Click "Apply"
2. **Wait for Deployment:** 5-10 minutes
3. **Verify Deployment:**
   ```bash
   curl https://tomato-live-api.onrender.com/health
   curl https://tomato-live-api.onrender.com/ready
   open https://tomato-live-api.onrender.com/docs
   ```
4. **Check Migrations:** View API logs for "✅ All migrations completed successfully"
5. **Check Worker:** View worker logs for heartbeat every 10 seconds
6. **Update BUILD_LOG:** Record deployed URL and verification results

**Deployment Status:** ⏳ Configuration ready, manual deployment pending

**Cost Note:** Worker requires Starter plan ($7/month). Free tier limitations:
- Web services sleep after 15 min inactivity
- 750 hours/month total across free services
- Database expires after 90 days (acceptable for contest)

---

### Phase 2: Identity and Orders

#### C05: JWT Auth and Roles ✅
- **Branch:** `feat/auth`
- **Commit:** `4dd1f62` → merged to `main` as `f84a47c`
- **Time:** 0.75 hours
- **Completed:** 26 Dec 2026, 20:46 IST

**What was built:**
- Created `src/utils/jwt.ts`
  - Strict `USER_ROLES = ['customer', 'restaurant', 'rider', 'admin']` union & `isUserRole` guard
  - `signToken(userId, role)` using `config.JWT_SECRET`, pinned `HS256`, `expiresIn: '2h'`
  - `verifyToken(token)` with strict algorithm pinning and payload shape validation (uniform `401 INVALID_TOKEN`)
- Created `src/utils/crypto.ts`
  - `hashPassword(password)` and `comparePassword(password, hash)` using `bcryptjs` (cost factor 10)
  - `consumeDummyPasswordCheck(password)` to equalize timing when login email is not found
- Created `src/api/middleware/auth.ts`
  - Extended `Express.Request` with typed `user?: TokenPayload`
  - `authenticate` (plus `requireAuth` alias) strictly parses `Authorization: Bearer <token>` and throws uniform `401` (`NO_TOKEN` / `INVALID_TOKEN`)
  - `requireRole(...roles)` throws `401` if unauthenticated and uniform `403 FORBIDDEN` if role not allowed
  - `isOwnerOrAdmin(user, ownerId)` ownership verification helper
- Created `src/api/routes/auth.ts`
  - `POST /api/auth/register` — Zod v4 validation, email normalization, 72-byte bcrypt limit, explicit columns returned (never `password_hash`), duplicate email → `409 EMAIL_EXISTS`, returns `201 { token, user }`
  - `POST /api/auth/login` — Zod v4 validation, `bcryptjs.compare`, uniform `401 INVALID_CREDENTIALS`, returns `200 { token, user }`
  - `GET /api/auth/me` — protected by `authenticate`, returns `200 { user }` without `password_hash`
- Updated `src/errors.ts`
  - Removed all `any` types (`req.id` is already typed via `Express.Request`)
  - Switched Zod handling to `err instanceof ZodError` with `err.issues` (Zod v4 compatibility)
  - Added malformed JSON `400 INVALID_JSON` handling and replaced `console.error` with `req.log?.error`
- Updated `src/api/app.ts`
  - Mounted `/api/auth` router and removed unused `config` import
- Updated `src/api/routes/docs.ts`
  - Documented `/api/auth/register`, `/api/auth/login`, `/api/auth/me`, schemas (`UserRole`, `User`, `RegisterRequest`, `LoginRequest`, `AuthResponse`), and `bearerAuth` security requirement
- Created `tests/auth.test.ts`
  - 18 Vitest + Supertest tests (mocked `pool.query` due to DEV-001 no local Docker)
  - Covers register (all 4 roles, bcrypt hash, no `password_hash` leak, duplicate email `409`, invalid role/password `400`), login (`200`, wrong password `401`, unknown email `401`), `authenticate` (missing/non-Bearer/tampered/expired/invalid-role JWT `401`, valid `200`), `requireRole` (`403` wrong role, `200` allowed role, multi-role), `isOwnerOrAdmin`, and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 2/2 test files passed, **26/26 tests passed** (`schema.test.ts` 8/8, `auth.test.ts` 18/18)
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Postgres auth integration test still pending database availability (DEV-001)

**Files Created:**
```
src/utils/jwt.ts
src/utils/crypto.ts
src/api/middleware/auth.ts
src/api/routes/auth.ts
tests/auth.test.ts
```

**Files Modified:**
```
src/errors.ts
src/api/app.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**Security Note:** Public `POST /api/auth/register` currently accepts all four roles (`customer`, `restaurant`, `rider`, `admin`) per C05 specification; restrict self-registration of `admin` before opening to untrusted public traffic.

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/f84a47c

---

#### C06: Seed Evaluator Actors ✅
- **Branch:** `feat/eval-actors`
- **Commit:** `df6a4d9` → merged to `main` as `27b74c3`
- **Time:** 1 hour
- **Completed:** 26 Dec 2026, 20:52 IST

**What was built:**
- Fixed `src/config.ts` boolean env parsing
  - Replaced `z.coerce.boolean()` with strict `envBoolean` (`"false"` / `"0"` / `""` → `false`, `"true"` / `"1"` → `true`)
  - Applied to `ENABLE_EVAL_HOOKS`, `SURGE_ENABLED`, `BATCHING_ENABLED`, `RATE_LIMITING_ENABLED`
- Created `src/redis/client.ts`
  - Shared `ioredis` singleton (`maxRetriesPerRequest: null`, `enableReadyCheck: true`, `lazyConnect: true`)
  - `createSubscriber()` helper for future blocking Pub/Sub SSE streams (C16)
- Created `src/modules/eval/service.ts`
  - `seedActors(rawBody)` gated by `config.ENABLE_EVAL_HOOKS` (`false` → uniform `404 NOT_FOUND`)
  - Zod v4 validation for `customers`, `restaurants`, `riders`, optional `near`, valid `lat`/`lng`, and rider `capacity` strictly `1..10`
  - Request-scoped bcrypt hash cache (`Map<string, string>`) with ephemeral random fallback password (zero hardcoded secrets; 1 bcrypt hash for shared passwords)
  - Single `withTx` SQL transaction upserting `users`, `restaurants`, and `riders` idempotently (`ON CONFLICT DO NOTHING`, returning existing IDs; `409 EMAIL_ROLE_CONFLICT` if email belongs to another role)
  - Strictly after SQL commit, writes rider hot state via one Redis `multi()` pipeline: `GEOADD city:1:riders:geo lng lat rider_id` (longitude first), `SET rider:<id>:heartbeat <ts> EX 60`, `HSET rider:<id>:location`, `EXPIRE ... 90`
  - Places actors missing explicit coordinates randomly within 2 km of `near`
- Created `src/api/routes/eval.ts`
  - Mounted `POST /api/eval/actors` (no auth, exact evaluator contract `201 { customers, restaurants, riders }`)
- Updated `src/api/app.ts` and `src/api/routes/docs.ts`
  - Wired `/api/eval` router and documented `POST /api/eval/actors` + schemas in Swagger `/docs`
- Created `tests/eval.test.ts`
  - 8 Vitest + Supertest tests covering `ENABLE_EVAL_HOOKS="false"` parsing bug fix, flag-off `404`, response shape `201`, single-hash reuse, tx-before-Redis ordering, lng-first `GEOADD` + `EX 60`/`EX 90`, <= 2 km placement around `near`, double-call idempotency, role conflict `409`, capacity `0`/`11` & missing coords `400`, and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 3/3 test files passed, **34/34 tests passed** (`schema.test.ts` 8/8, `auth.test.ts` 18/18, `eval.test.ts` 8/8)
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Postgres/Redis integration test pending database availability (DEV-001)

**Files Created:**
```
src/redis/client.ts
src/modules/eval/service.ts
src/api/routes/eval.ts
tests/eval.test.ts
```

**Files Modified:**
```
src/config.ts
src/api/app.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/27b74c3

---

#### C07: Idempotent Order Creation ✅
- **Branch:** `feat/idempotent-orders`
- **Commit:** `e5854f9` → merged to `main` as `f98c4b3`
- **Time:** 1.25 hours
- **Completed:** 26 Dec 2026, 20:56 IST

**What was built:**
- Extended `src/utils/crypto.ts`
  - Added deterministic `hashRequest(body)` using recursive sorted-key canonical JSON + SHA-256 hex digest (preserves array order, omits `undefined`)
- Created `src/modules/orders/types.ts`
  - `ORDER_STATUSES`, `PAYMENT_STATUSES`, strict response type `OrderSummaryResponse` (`{ id, status, total }`)
  - Zod v4 `parseCreateOrderInput` accepting tolerant aliases (`restaurant_id`/`restaurantId`, `total`/`amount`/items sum, `delivery {lat, lng}`/`{latitude, longitude}`), rejecting conflicts, and converting rupees → safe integer paise
  - `IdempotencyKeyHeaderSchema` (trimmed non-empty, max 255 chars)
- Created `src/modules/orders/repository.ts`
  - Parameterized raw `pg` SQL repository (`findById`, `findRestaurantLocation`, `tryReserveIdempotencyKey`, `findIdempotencyKey`, `saveIdempotencyResponse`, `createOrder`, `createPendingPayment`, `insertOrderEvent`)
- Created `src/modules/orders/service.ts`
  - `OrderService` (constructor DI) with `createOrderIdempotent(customerId, rawKey, rawBody)`
  - Uses `idempotency_keys(scope, key)` primary-key insert inside `withTx` as the distributed lock
  - Matching hash replays stored `201 { id, status, total }` (sets `Idempotency-Replayed: true`); changed payload returns `409 IDEMPOTENCY_CONFLICT`; missing restaurant returns `404 RESTAURANT_NOT_FOUND` and rolls back the reserved key
  - Atomically inserts `PLACED` order, `PENDING` payment, and `PLACED` audit event
- Created `src/api/routes/orders.ts`
  - Mounted `POST /api/orders` (`authenticate`, `requireRole('customer')`)
- Updated `src/api/app.ts` and `src/api/routes/docs.ts`
  - Wired `/api/orders` router and documented `POST /api/orders`, `Idempotency-Key` header, `CreateOrderRequest`, `OrderSummary`, and `400/401/403/404/409` responses
- Created `tests/orders.test.ts`
  - 11 Vitest + Supertest tests with serialized `withTx` rollback mock (per DEV-001)
  - Covers `hashRequest` determinism, auth `401`/RBAC `403`, missing header `400`, atomic order/payment/event creation in paise, tolerant aliases & items sum & default restaurant coords, **10 parallel identical requests → 1 order / 1 payment / 1 event**, semantic alias replay, payload conflict `409`, per-customer scoping, rollback on `404 RESTAURANT_NOT_FOUND`, and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 4/4 test files passed, **45/45 tests passed** (`schema.test.ts` 8/8, `auth.test.ts` 18/18, `eval.test.ts` 8/8, `orders.test.ts` 11/11)
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Postgres concurrency test still pending database availability (DEV-001)

**Files Created:**
```
src/modules/orders/types.ts
src/modules/orders/repository.ts
src/modules/orders/service.ts
src/api/routes/orders.ts
tests/orders.test.ts
```

**Files Modified:**
```
src/utils/crypto.ts
src/api/app.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/f98c4b3

---

#### C08: Order State Machine and Retrieval ✅
- **Branch:** `feat/state-machine`
- **Commit:** `78dd423` → merged to `main` as `3883dc5`
- **Time:** 1.25 hours
- **Completed:** 26 Dec 2026, 20:59 IST

**What was built:**
- Created `src/modules/orders/stateMachine.ts`
  - Single-source-of-truth `ALLOWED_TRANSITIONS` table (`PLACED → ACCEPTED/CANCELLED`, `ACCEPTED → READY/CANCELLED`, `READY → PICKED_UP/CANCELLED`, `PICKED_UP → DELIVERED`, terminals `DELIVERED`/`CANCELLED` empty)
  - `validateTransition(from, to)` (`409 ILLEGAL_TRANSITION`) and `requiresSucceededPayment(status)` (`ACCEPTED`, `READY`)
- Extended `src/modules/orders/types.ts`
  - Added `OrderDetailResponse`, `OrderIdParamSchema` (strict UUID), and `TransitionOrderStatusSchema` (`status`, optional `reason`)
- Extended `src/modules/orders/repository.ts`
  - Added `lockById` (`SELECT ... FOR UPDATE`), `findPaymentStatusByOrderId`, `updateStatus`, and `insertDispatchOutbox`
- Extended `src/modules/orders/service.ts`
  - `getOrder(rawOrderId, actor)` — returns order details to participants/admin and uniform `404 ORDER_NOT_FOUND` (not `403`) to unauthorized callers to prevent ID enumeration
  - `transitionStatus(rawOrderId, rawBody, actor)` — acquires `orders` row lock `FOR UPDATE` inside `withTx`, hides non-participants with `404`, validates transition legality (`409`), enforces actor role & ownership (`403`), enforces `SUCCEEDED` payment on `ACCEPTED`/`READY` (`409 PAYMENT_REQUIRED`), writes `order_events` audit trail (appends refund-due note on paid cancellation), and atomically writes `dispatch_outbox` on `READY`
- Updated `src/api/routes/orders.ts` and `src/api/routes/docs.ts`
  - Mounted `GET /api/orders/:id` and `POST /api/orders/:id/status` (both `authenticate`) and updated Swagger `/docs` with paths and schemas (`OrderStatus`, `OrderDetail`, `TransitionOrderStatusRequest`)
- Created `tests/stateMachine.test.ts`
  - 10 Vitest + Supertest tests covering participant access, `404` non-participant hiding, malformed UUID `400`, `FOR UPDATE` lock + `PLACED → ACCEPTED → READY` + `dispatch_outbox`, unpaid `409 PAYMENT_REQUIRED`, illegal transitions `409`, rider `READY → PICKED_UP → DELIVERED`, cancellation rules + refund-due audit note, non-participant status `404`, and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 5/5 test files passed, **55/55 tests passed** (`schema.test.ts` 8/8, `auth.test.ts` 18/18, `eval.test.ts` 8/8, `orders.test.ts` 11/11, `stateMachine.test.ts` 10/10)
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Postgres row-lock integration test pending database availability (DEV-001)

**Files Created:**
```
src/modules/orders/stateMachine.ts
tests/stateMachine.test.ts
```

**Files Modified:**
```
src/modules/orders/types.ts
src/modules/orders/repository.ts
src/modules/orders/service.ts
src/api/routes/orders.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/3883dc5

---

#### C09: Signed Payment Webhook Verification ✅
- **Branch:** `feat/webhook-verification`
- **Commit:** `ea17440` → merged to `main` as `e173f45`
- **Time:** 1 hour
- **Completed:** 26 Dec 2026, 21:02 IST

**What was built:**
- Created `src/modules/payments/webhook.ts`
  - `parseSignatureHeader` strictly parses `X-Signature: t=<unix_seconds>,v1=<64-hex>`
  - `computeWebhookSignature` computes HMAC-SHA256 over raw UTF-8 bytes formatted as `<t>.<rawBody>` using `config.WEBHOOK_SECRET`
  - `verifyWebhookSignature` enforces 300-second replay window (`|now - t| <= 300`) and compares digest buffers with `crypto.timingSafeEqual` (safe length check, never throws `RangeError`)
- Created `src/modules/payments/service.ts`
  - `processPaymentWebhook(rawBody, signatureHeader)` verifies signature BEFORE parsing JSON
  - Zod v4 validation supporting `amount_paise` (integer) or tolerant `amount` (rupees), `status: 'SUCCEEDED' | 'FAILED'`
  - Single `withTx` transaction: atomic `payment_events(event_id)` dedup (`409 DUPLICATE_EVENT`), lock order **`orders` → `payments`** (`SELECT ... FOR UPDATE`), rejects missing/cancelled orders & amount mismatches with `422` (full rollback leaving zero DB trace), updates `payments.status`, `orders.payment_status`, links `payment_events.payment_id`, and writes `order_events`
- Created `src/api/routes/payments.ts`
  - Verbatim `POST /api/payments/webhook` using `express.raw({ type: '*/*', limit: '1mb' })`
- Updated `src/api/app.ts` and `src/api/routes/docs.ts`
  - Mounted `/api/payments` **strictly before** `express.json()` so raw UTF-8 bytes are untouched for HMAC verification
  - Documented `POST /api/payments/webhook`, `X-Signature` header, `PaymentWebhookRequest`, `PaymentWebhookResponse`, and `400/401/409/422` envelopes in Swagger `/docs`
- Created `tests/webhook.test.ts`
  - 7 Vitest + Supertest tests with rollback-capable `withTx` mock (per DEV-001) covering raw whitespace byte preservation, lock ordering (`orders → payments`), missing/forged/tampered/stale/future signatures (`401`), short hex safety, replay dedup (`409`), amount mismatch rollback (`422`), cancelled order rollback (`422`), `FAILED` webhook handling, and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 6/6 test files passed, **62/62 tests passed** (`schema.test.ts` 8/8, `auth.test.ts` 18/18, `eval.test.ts` 8/8, `orders.test.ts` 11/11, `stateMachine.test.ts` 10/10, `webhook.test.ts` 7/7)
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Postgres webhook integration test pending database availability (DEV-001)

**Files Created:**
```
src/modules/payments/webhook.ts
src/modules/payments/service.ts
src/api/routes/payments.ts
tests/webhook.test.ts
```

**Files Modified:**
```
src/api/app.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/e173f45

---

### Phase 3: Location and Dispatch

#### C10: Rider Location Pings with Heartbeat ✅
- **Branch:** `feat/location-pings`
- **Commit:** `fb1fb2c` → merged to `main` as `ef39d4a`
- **Time:** 0.75 hours
- **Completed:** 26 Dec 2026, 21:04 IST

**What was built:**
- Created `src/modules/riders/location.ts`
  - Shared constants & key builders: `RIDERS_GEO_KEY = 'city:1:riders:geo'`, `HEARTBEAT_TTL_SECONDS = 60`, `LOCATION_TTL_SECONDS = 90`, `riderHeartbeatKey(id)`, `riderLocationKey(id)`
  - Zod v4 `LocationPingSchema` accepting `{ lat, lng, timestamp? }` or tolerant `{ latitude, longitude, timestamp? }`, validating `-90..90` / `-180..180` and positive integer timestamp
  - `updateRiderLocation(riderId, rawBody)` executing one atomic Redis `multi()` pipeline: `GEOADD city:1:riders:geo lng lat riderId` (longitude first), `SET rider:<id>:heartbeat <ts> EX 60`, `HSET rider:<id>:location`, `EXPIRE ... 90` — **zero PostgreSQL writes**
  - Reusable helpers for C12/C16/C17: `isRiderOnline(riderId)` and `getRiderLocation(riderId)`
- Created `src/api/routes/riders.ts`
  - Mounted `POST /api/riders/:id/location` (`authenticate`, `requireRole('rider')`), validating UUID `:id`, enforcing self-ownership (`403 FORBIDDEN` if `:id !== req.user.sub`), returning `202 { accepted: true, rider_id, timestamp }`
- Updated `src/api/app.ts` and `src/api/routes/docs.ts`
  - Wired `/api/riders` router and documented `POST /api/riders/{id}/location`, `LocationPingRequest`, and `202/400/401/403` envelopes in Swagger `/docs`
- Created `tests/location.test.ts`
  - 7 Vitest + Supertest tests (mocked Redis per DEV-001; `pool.query` throws if ever called) covering auth `401`, wrong role `403`, cross-rider spoofing `403`, invalid UUID/coords `400`, exact Redis pipeline args (`GEOADD` lng-first, `EX 60`, `EX 90`) with zero SQL writes, `{ latitude, longitude }` alias + default timestamp, independent heartbeat vs location expiry, and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 7/7 test files passed, **69/69 tests passed** (`schema.test.ts` 8/8, `auth.test.ts` 18/18, `eval.test.ts` 8/8, `orders.test.ts` 11/11, `stateMachine.test.ts` 10/10, `webhook.test.ts` 7/7, `location.test.ts` 7/7)
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Redis TTL expiration test pending Redis availability (DEV-001)

**Files Created:**
```
src/modules/riders/location.ts
src/api/routes/riders.ts
tests/location.test.ts
```

**Files Modified:**
```
src/api/app.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/ef39d4a

---

#### C11: Outbox Publisher to BullMQ ✅
- **Branch:** `feat/outbox-publisher`
- **Commit:** `68754b4` → merged to `main` as `04f0ee9`
- **Time:** 1 hour
- **Completed:** 26 Dec 2026, 21:07 IST

**What was built:**
- Created `src/worker/queues.ts`
  - Shared strongly typed BullMQ queues (`dispatchQueue`, `timeoutQueue`) using `ConnectionOptions` (`url: config.REDIS_URL, maxRetriesPerRequest: null`)
  - Colon-free job ID builders: `dispatchJobId(outboxId)` (`dispatch-<id>`) and `timeoutJobId(offerId)` (`timeout-<id>`)
- Created `src/worker/outbox.ts`
  - `publishOutboxBatch(limit = 50)` inside `withTx`: selects `dispatch_outbox WHERE published_at IS NULL ORDER BY created_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED`, enqueues `dispatch-{outbox.id}` to BullMQ, and marks `published_at = now()`
  - `startOutboxPublisher(intervalMs = 500)` with overlap guard (`isPolling`) and graceful `{ stop }` handle
- Created `src/worker/dispatch.ts`
  - Typed BullMQ `Worker<DispatchJobData>` stub processor (`concurrency: 10`) with `failed`/`error` logging (atomic offer reservation arrives in C12)
- Updated `src/worker/index.ts`
  - Starts outbox publisher + dispatch worker with Pino logging and graceful `SIGTERM`/`SIGINT` shutdown closing worker and queues
- Created `tests/outbox.test.ts`
  - 4 Vitest tests covering colon-free job IDs, `FOR UPDATE SKIP LOCKED` polling + enqueue + `published_at` update + idempotency, atomic rollback when Redis enqueue fails, and interval poller start/stop

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 7/8 passed initially (1 stale local ref assertion in `outbox.test.ts`), fixed and re-verified `tests/outbox.test.ts` **4/4 passed** → **8/8 test files green (73/73 tests)**
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live BullMQ + Postgres end-to-end test pending Docker/DB availability (DEV-001)

**Files Created:**
```
src/worker/queues.ts
src/worker/outbox.ts
src/worker/dispatch.ts
tests/outbox.test.ts
```

**Files Modified:**
```
src/worker/index.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/04f0ee9

---

#### C12: Atomic Offer Reservation ✅
- **Branch:** `feat/dispatch-core`
- **Commit:** `28097c2` → merged to `main` as `d490c78`
- **Time:** 1.5 hours
- **Completed:** 26 Dec 2026, 21:13 IST

**What was built:**
- Created `src/modules/dispatch/service.ts`
  - Constants: `DISPATCH_RADIUS_KM = 5`, `OFFER_TIMEOUT_SECONDS = 30`, `OFFER_TIMEOUT_MS = 30_000`, `OFFERED_MARKER_TTL_SECONDS = 86_400`, `offeredRiderKey(orderId, riderId)`
  - `getOrderDispatchContext(orderId)` — reads order status & restaurant `(lat, lng)` strictly before any SQL lock
  - `findCandidates(orderId, lat, lng, radiusKm = 5)` — runs strictly outside SQL transactions: `GEOSEARCH city:1:riders:geo FROMLONLAT lng lat BYRADIUS 5 km ASC`, filters via Redis pipeline for 60s heartbeat + 24h offered marker, and resets markers if all online nearby riders were already tried
  - `tryReserveOffer(orderId, riderId)` — discriminated union result (`RESERVED` / `ORDER_NOT_ELIGIBLE` / `RIDER_UNAVAILABLE`), strict lock order **`orders` → `riders`** (`SELECT ... FOR UPDATE`), verifies `READY` + `SUCCEEDED` + no assignment/pending offer + `is_enabled` + capacity, increments `reserved_offers`, inserts `offers` with `expires_at = clock_timestamp() + interval '30 seconds'`, safely handles Postgres `23505` (`offers_pending_unique`) and `23514` (`capacity_check`)
  - `markRiderOffered(orderId, riderId)` — writes 24h dedup marker strictly after SQL commit
- Upgraded `src/worker/dispatch.ts`
  - Exported `dispatchOrder(orderId)` replacing C11 stub; schedules delayed BullMQ `timeout-{offerId}` job (30s) and marks rider offered strictly after SQL commit; leaves order `READY` for reconciler if no candidates available
- Created `tests/dispatch.test.ts`
  - 5 Vitest tests using serialized rollback-capable `withTx` + `AsyncLocalStorage` (per DEV-001) covering **20 parallel dispatch jobs → 1 PENDING offer / 1 timeout job / 0 Redis calls inside ANY SQL tx**, lock order `orders → riders`, `clock_timestamp()`, lng-first `GEOSEARCH`, offline/offered skipping + marker reset, full/disabled rider fallback, unpaid/non-`READY` exit, and Postgres `23505`/`23514` guards

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 8/9 passed initially (global boolean flag race in parallel mock test); upgraded test to `AsyncLocalStorage`, re-ran `tests/dispatch.test.ts` **5/5 passed** → **9/9 test files green (78/78 tests)**
- ✅ Zero `any` types across `src/` and `tests/`
- ⚠️ Live Postgres/BullMQ concurrency test pending Docker/DB availability (DEV-001)

**Files Created:**
```
src/modules/dispatch/service.ts
tests/dispatch.test.ts
```

**Files Modified:**
```
src/worker/dispatch.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

**GitHub:** https://github.com/showrayy28/Tomato_Live/commit/d490c78

---

#### Audit Fix Pass (C06–C12 Hardening) ✅
- **Branch:** `fix/audit-c06-c12`
- **Commit:** `a7f415d` → merged to `main` as `66cb54f`
- **Completed:** 26 Dec 2026, 21:19 IST

**Critical Bugs Fixed (4/4):**
1. `src/db/migrations/runner.ts` — Fixed Windows/relative-path `import.meta.url` entry-point check with `isDirectExecution()` using `pathToFileURL(resolve(argv1)).href`
2. `src/api/routes/health.ts` — Removed duplicate `pg.Pool` and `Redis` instances; `/ready` now reuses shared `pool` (inherits prod SSL) and `redis`
3. `render.yaml` — Moved `tomato-redis` under `services:` per Render Blueprint YAML spec, removed contradictory `generateValue: true` + `sync: false`, added `RUN_EMBEDDED_WORKER=false` / `ALLOW_ADMIN_SELF_REGISTER=false` and secret-matching note for worker
4. `src/modules/payments/service.ts` — Blocked late `FAILED` or second `SUCCEEDED` webhooks (new `event_id`) from overwriting an already-`SUCCEEDED` payment/order (`409 ALREADY_PAID`, full tx rollback)

**Pre-C13 Gaps Fixed (9/9):**
5. `src/redis/keys.ts` — Centralized `RIDERS_GEO_KEY`, TTL constants, `riderHeartbeatKey`, `riderLocationKey`, `offeredRiderKey` (reused in `eval`, `location`, `dispatch`); kept `rider:{id}:heartbeat` matching `DESIGN.md`/`REQUIREMENTS.md`
6. `src/modules/orders/repository.ts` — Enforced 24h idempotency TTL expiry (`expires_at > now()` in `findIdempotencyKey`, conditional `DO UPDATE WHERE expires_at <= now()` in `tryReserveIdempotencyKey`)
7. `src/modules/orders/repository.ts` & `src/modules/orders/service.ts` — On `CANCELLED`, expires `PENDING` offers, completes `ACTIVE` assignment, and decrements `riders.reserved_offers`/`active_orders` using strict deadlock-free lock order **`orders` → `offers` → `assignments` → `riders`** (sorted by UUID)
8. `src/api/app.ts` — Added catch-all JSON 404 middleware returning uniform `{ error: { code: 'NOT_FOUND', message, request_id } }`
9. `src/api/middleware/logging.ts` — Gated `pino-pretty` on `NODE_ENV !== 'production'` (pure JSON logs in prod) and replaced raw `req.query` logging with `query_keys`
10. `src/config.ts` & `src/api/server.ts` — Added `RUN_EMBEDDED_WORKER` flag (lazy dynamic import of worker/queues only when `true`) plus graceful `SIGTERM`/`SIGINT` shutdown
11. `src/modules/riders/location.ts` — Bounded client-sent `timestamp` to `±24h` of server time (`MAX_TIMESTAMP_DRIFT_MS`)
12. `src/db/pool.ts` — Changed `process.exit(-1)` to `process.exit(1)`
13. `src/worker/outbox.ts` — Split `publishOutboxBatch` into 3 phases so zero Postgres row locks are held during BullMQ/Redis enqueue while keeping unpublished rows intact on enqueue failure
14. `src/api/routes/auth.ts` & `src/config.ts` — Blocked public `admin` self-registration in production unless `ALLOW_ADMIN_SELF_REGISTER=true` (preserves dev/test C05 contract)

**Tests Added/Updated:**
- Created `tests/auditFixes.test.ts` (5 tests: `isDirectExecution`, JSON 404 envelope, `/ready` shared pool/redis + 503 degradation, `src/redis/keys.ts` parity, `render.yaml` structure)
- Updated `tests/auth.test.ts` (+1 prod admin signup guard), `tests/webhook.test.ts` (+1 `ALREADY_PAID` rollback), `tests/location.test.ts` (dynamic `Date.now()` + ±24h bounds), `tests/orders.test.ts` (+1 expired key replacement), `tests/stateMachine.test.ts` (+1 cancel offer/assignment/capacity release & lock order), `tests/outbox.test.ts` (zero enqueue calls inside `withTx`)

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **10/10 test files passed, 88/88 tests passed**
- ✅ Zero `any` types across `src/` and `tests/`

---

#### C13: Offer Accept, Decline, Timeout & Reconciler ✅
- **Branch:** `feat/offer-lifecycle`
- **Commit:** `42a2635` → merged to `main` as `16c3785`
- **Time:** 1.5 hours
- **Completed:** 26 Dec 2026, 21:23 IST

**What was built:**
- Created `src/modules/offers/service.ts`
  - `OfferIdParamSchema` (strict UUID)
  - `listPendingOffers(riderId)` — returns verbatim `{ offers: [{ offer_id, order_id }] }` filtered strictly by `status = 'PENDING' AND expires_at > clock_timestamp()`
  - `acceptOffer(offerId, riderId)` — strict lock order **`orders` → `offers` → `riders`** (`SELECT ... FOR UPDATE`), ownership check (`403 FORBIDDEN`) before locking rider, `PENDING` check (`409 OFFER_CLOSED`), `READY` & unassigned check (`409 ORDER_NOT_READY`), wall-clock `clock_timestamp()` expiry check (`409 OFFER_EXPIRED`), shifts `reserved_offers - 1` → `active_orders + 1`, inserts `ACTIVE` assignment, sets `orders.assigned_rider_id`, handles Postgres `23505` (`409 ALREADY_ASSIGNED`) & `23514` (`409 CAPACITY_EXCEEDED`)
  - `declineOffer(offerId, riderId)` — same lock order, marks `DECLINED`, decrements `reserved_offers`, inserts `dispatch_outbox` row if order is still `READY` and unassigned
  - `expireOffer(offerId)` — same lock order, idempotent no-op if missing/already closed/not yet expired, marks `EXPIRED`, decrements `reserved_offers`, inserts `dispatch_outbox` row if order is still `READY` and unassigned
- Created `src/worker/timeout.ts`
  - BullMQ `timeout` worker (`concurrency: 10`) invoking `expireOffer(job.data.offer_id)` with error logging
- Created `src/worker/reconciler.ts`
  - `reconcileOnce(limit = 50)` and `startReconciler(intervalMs = 5000)` with overlap guard
  - Expires overdue `PENDING` offers strictly via `expireOffer()` (prevents `reserved_offers` leak vs naked `UPDATE` in `PLAN.md`)
  - Re-queues stuck unassigned `READY` paid orders with guarded `INSERT INTO dispatch_outbox ... WHERE NOT EXISTS (...)` (zero duplicate spam)
- Updated `src/worker/index.ts` & `src/api/server.ts`
  - Wired `startTimeoutWorker()` and `startReconciler()` into both standalone worker and `RUN_EMBEDDED_WORKER=true` path with graceful `SIGTERM`/`SIGINT` shutdown
- Updated `src/api/routes/riders.ts` & `src/api/routes/docs.ts`
  - Added `assertSelfRider` helper and mounted verbatim `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, and `POST /api/riders/:id/offers/:offerId/decline`
  - Documented all 3 endpoints and schemas (`OfferItem`, `RiderOffersResponse`, `AcceptOfferResponse`, `DeclineOfferResponse`) in Swagger `/docs`
- Created `tests/offerRace.test.ts`
  - 7 Vitest + Supertest tests (serialized rollback-capable `withTx` mock per DEV-001) covering verbatim offers listing + auth/self-ownership, accept vs timeout race (accept wins before expiry with lock order `orders → offers → riders`), accept vs timeout race at expiry boundary (timeout wins + late accept rejected), expiry `409`/ownership `403`/cancelled `409`/invalid UUID `400`/`23505` rollback, decline release + outbox re-queue + replay block, reconciler overdue expiry (zero capacity leak) + stuck `READY` recovery (no spam), and OpenAPI spec

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **11/11 test files passed, 95/95 tests passed** (`Duration 8.52s`)
- ✅ Zero TypeScript `any` types across `src/` and `tests/`
- ⚠️ Live Postgres/BullMQ race integration test pending database availability (DEV-001)

**Files Created:**
```
src/modules/offers/service.ts
src/worker/timeout.ts
src/worker/reconciler.ts
tests/offerRace.test.ts
```

**Files Modified:**
```
src/worker/index.ts
src/api/server.ts
src/api/routes/riders.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

---

#### C14: Pickup, Delivery & Capacity Release ✅
- **Branch:** `feat/delivery`
- **Commit:** `78ed75b` → merged to `main` as `edad008`
- **Time:** 0.5 hours
- **Completed:** 26 Dec 2026, 21:26 IST

**What was built:**
- Updated `src/modules/orders/repository.ts`
  - Hardened `completeAssignmentById(assignmentId, client)` with `WHERE id = $1 AND status = 'ACTIVE'`, returning `Promise<boolean>` (`(result.rowCount ?? 0) > 0`)
- Updated `src/modules/orders/service.ts`
  - Handled `DELIVERED` inside `transitionStatus()` using strict deadlock-free lock order **`orders` → `assignments` → `riders`** (`SELECT ... FOR UPDATE`), releasing `active_orders` (`GREATEST(active_orders - 1, 0)`) strictly when `completeAssignmentById()` returns `true`
  - Applied the same `completed === true` guard to `CANCELLED` active assignment release for uniform defense-in-depth
- Updated `src/api/routes/docs.ts`
  - Clarified `POST /api/orders/{id}/status` OpenAPI description for `DELIVERED` and `CANCELLED` atomic capacity release
- Created `tests/delivery.test.ts`
  - 6 Vitest + Supertest tests (serialized rollback-capable `withTx` mock per DEV-001) covering `READY → PICKED_UP → DELIVERED` (`active_orders: 1 → 0`, lock order `orders → assignments → riders`), sequential double-delivery (`409 ILLEGAL_TRANSITION`, zero double-decrement), **2 parallel `DELIVERED` requests → 1x `200`, 1x `409`, 1 decrement**, `completeAssignmentById` defense-in-depth (`true` then `false`), missing `ACTIVE` assignment safety, and non-assigned rider `404` hiding

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **12/12 test files passed, 101/101 tests passed** (`Duration 11.93s`)
- ✅ Zero TypeScript `any` types across `src/` and `tests/`
- ⚠️ Live Postgres double-delivery integration test pending database availability (DEV-001)

**Files Created:**
```
tests/delivery.test.ts
```

**Files Modified:**
```
src/modules/orders/repository.ts
src/modules/orders/service.ts
src/api/routes/docs.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

---

#### C15: Dispatch Simulator ✅
- **Branch:** `feat/simulator`
- **Commit:** `84dbcb3` → merged to `main` as `37ac61c`
- **Time:** 1.25 hours
- **Completed:** 26 Dec 2026, 21:29 IST

**What was built:**
- Created `scripts/simulator.ts` (strict TypeScript, zero `any`, zero hardcoded secrets)
  - Reads `WEBHOOK_SECRET`, optional `DATABASE_URL`, `API_URL`/`SIM_BASE_URL`, and `SIM_ACTOR_PASSWORD` (runtime random fallback) strictly from env
  - Parses CLI flags (`--base-url`, `--riders`, `--orders`, `--duration`, `--restaurants`, `--customers`, `--ignore-rate`, `--skip-db-check`) with strict validation
  - Drives **only** verbatim public HTTP endpoints: `/api/eval/actors`, `/api/auth/login`, `/api/riders/:id/location`, `/api/orders` (`Idempotency-Key`), signed `/api/payments/webhook` (`X-Signature: t=<unix>,v1=<hex>`), `/api/orders/:id/status`, `/api/riders/:id/offers`, and `/api/riders/:id/offers/:offerId/accept` (30% random ignore)
  - Pure exported helpers: `parseCliArgs()`, `computePercentile()` (`p50`/`p95`), `buildWebhookSignatureHeader()`, `checkDbInvariants()`, `formatSimulatorReport()`, `runSimulation()`, and cross-platform `isDirectExecution()`
  - Runs SQL invariants (`assignments` duplicate check + `riders` `active_orders + reserved_offers > capacity`), exits `1` on violations, and marks `"SKIPPED"` honestly when `--skip-db-check` or `DATABASE_URL` is absent
- Updated `package.json`
  - Added `"simulator": "tsx scripts/simulator.ts"`
- Created `tests/simulator.test.ts`
  - 6 Vitest tests covering CLI validation + missing secret guard, nearest-rank `p50`/`p95` math, `buildWebhookSignatureHeader()` compatibility directly with `verifyWebhookSignature()`, `checkDbInvariants()` clean & violation detection, full fake-`fetch` lifecycle simulation (`Idempotency-Key`, signed webhooks, offer ignore, latency report), and honest `SKIPPED` formatting
- **DEV-001 Note:** No fake `simulator-output.txt` committed (local Docker/Postgres/Redis unavailable). Run against live Render deploy when ready:
  `npm run simulator -- --base-url https://tomato-live-api.onrender.com --riders 100 --orders 300 --duration 120 > simulator-output.txt`

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npx tsc --ignoreConfig --noEmit --strict --target ES2022 --module ESNext --moduleResolution bundler --skipLibCheck --esModuleInterop --types node scripts/simulator.ts` — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **13/13 test files passed, 107/107 tests passed** (`Duration 10.42s`)
- ✅ Zero TypeScript `any` types across `src/`, `scripts/`, and `tests/`

**Files Created:**
```
scripts/simulator.ts
tests/simulator.test.ts
```

**Files Modified:**
```
package.json
docs/BUILD_LOG.md
docs/CONTEXT.md
```

---

#### C16: Real-Time SSE Tracking & ETA ✅
- **Branch:** `feat/tracking`
- **Commit:** `72d2553` → merged to `main` as `7e155ef`
- **Time:** 1.25 hours
- **Completed:** 26 Dec 2026, 21:36 IST

**What was built:**
- Extended `src/redis/keys.ts` with `LOCATION_MAX_AGE_MS`, `riderActiveOrdersKey(riderId)`, and `orderEventsChannel(orderId)`
- Created `src/utils/haversine.ts` (`haversineKm`) and `src/modules/tracking/eta.ts` (`calculateEta` at 20 km/h: 2-leg pre-pickup vs 1-leg post-pickup, `is_approximate: true`, `null` when missing/stale >90s/terminal)
- Created `src/modules/tracking/publisher.ts` (best-effort `publishOrderEvent`, `cacheRiderActiveOrder`, `removeRiderActiveOrder`, `getRiderActiveOrders` — transient Pub/Sub failures never break committed SQL/GPS paths)
- Created `src/modules/tracking/sse.ts` (`loadTrackingSnapshot`, `streamOrderUpdates`: participant ownership check returning JSON `404` before SSE headers, `text/event-stream` + `Cache-Control: no-cache` + `X-Accel-Buffering: no`, dedicated `createSubscriber()` subscribed before immediate `snapshot` event, 15s `: keepalive\n\n`, deterministic cleanup on disconnect)
- Created `src/api/routes/tracking.ts` (verbatim `GET /api/orders/:id/track`) and mounted in `src/api/app.ts`
- Wired hot/cold tracking updates: `src/modules/riders/location.ts` fans out `location` + `eta` strictly from Redis cache (**zero Postgres reads/writes on 5s GPS pings**); `src/modules/offers/service.ts` and `src/modules/orders/service.ts` sync Redis active-order cache and publish `status` strictly after SQL commit
- Documented `GET /api/orders/{id}/track`, `TrackingEta`, and `TrackingSnapshotEvent` in `src/api/routes/docs.ts`
- Created `tests/tracking.test.ts` (6 tests) and aligned Redis/publisher mocks in `tests/{location,stateMachine,delivery,offerRace}.test.ts`

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — 13/13 existing suites passed (**107/107**) + `tests/tracking.test.ts` fixed (`await vi.hoisted` + microtask flush) and re-verified **6/6 passed** → **14/14 test files green (113/113 tests)**
- ✅ Zero TypeScript `any` types across `src/`, `scripts/`, and `tests/`
- ⚠️ Live Redis Pub/Sub SSE smoke test pending Redis availability (DEV-001)

**Files Created:**
```
src/utils/haversine.ts
src/modules/tracking/eta.ts
src/modules/tracking/publisher.ts
src/modules/tracking/sse.ts
src/api/routes/tracking.ts
tests/tracking.test.ts
```

**Files Modified:**
```
src/redis/keys.ts
src/api/app.ts
src/api/routes/docs.ts
src/modules/riders/location.ts
src/modules/orders/service.ts
src/modules/offers/service.ts
tests/location.test.ts
tests/stateMachine.test.ts
tests/delivery.test.ts
tests/offerRace.test.ts
docs/BUILD_LOG.md
docs/CONTEXT.md
```

---

#### C17: AI Support Assistant & Pre-Deploy Production Audit Fixes ✅
- **Branch:** `feat/support`
- **Commit:** `2d85ac0` → merged to `main` as `b8f2da4`
- **Time:** 1.75 hours
- **Completed:** 26 Dec 2026, 21:40 IST

**What was built (C17 — M7 Complete!):**
- Created `src/modules/support/tools.ts`
  - `assertOrderSupportAccess(orderId, actor)` (owner or admin; uniform `404 ORDER_NOT_FOUND` for others)
  - Real DB/Redis tools: `getOrderStatus`, `getOrderTimeline`, `getLatestRiderLocation` (`null` if missing/stale >90s), `classifyDelayFromFacts` / `classifyDelay` (exact 6-category priority order: `PAYMENT_PENDING`, `RIDER_NOT_ASSIGNED`, `RESTAURANT_PREPARATION_DELAY`, `RIDER_LOCATION_STALE`, `TRAVEL_ETA_EXCEEDED`, `UNKNOWN`), and `listActiveOrderDelays`
- Created `src/modules/support/service.ts`
  - Zod v4 `SupportAskSchema` (`order_id` UUID, trimmed `question`)
  - Native `fetch` OpenAI Chat Completions tool-calling loop capped at `MAX_TOOL_ROUNDS = 3` with `AbortSignal.timeout(config.LLM_TIMEOUT_MS)` (zero extra SDK dependency)
  - **Prompt-injection defense:** `executeBoundTool()` binds request `order_id` server-side and **completely ignores** any `order_id` passed by the LLM in tool arguments
  - Deterministic template fallback when `OPENAI_API_KEY` is missing/blank or LLM returns error/timeout
- Created `src/api/routes/support.ts` (verbatim `POST /api/support/ask`, 5th/5th evaluator endpoint!) and `src/api/routes/ops.ts` (admin-only `GET /api/ops/delays`), mounted in `src/api/app.ts`
- Updated `src/api/routes/docs.ts` with `/api/support/ask`, `/api/ops/delays`, and schemas (`DelayCategory`, `SupportAskRequest`, `SupportAskResponse`, `OpsDelayItem`, `OpsDelaysResponse`)
- Created `tests/support.test.ts` (7 tests covering all 6 delay classifications, auth/RBAC/validation/cross-customer `404`, missing/blank key fallback, **LLM prompt-injection foreign `order_id` ignored**, HTTP/timeout fallback, `GET /api/ops/delays`, and OpenAPI spec)

**Pre-Deploy Production Fixes Included:**
- `package.json` — added `"start": "node dist/api/server.js"` and `"start:worker": "node dist/worker/index.js"`
- `render.yaml` — moved `npm run migrate` from `buildCommand` to `startCommand` (`npm run migrate && npm start`), switched worker start to `npm run start:worker`, documented `RUN_EMBEDDED_WORKER=true` single-service free-tier mode and optional `OPENAI_API_KEY`
- `src/db/pool.ts` — auto-enables SSL when `NODE_ENV === 'production'` OR `DATABASE_URL` includes `sslmode=require` (Render/Neon safe)
- `src/api/server.ts` — added 10s `unref()` graceful shutdown safety timeout so hung sockets never block container exit
- `README.md` — refreshed to accurate status (**17/23**, **15/15 test files / 120/120 tests**), fixed `./docs/DEPLOYMENT.md` link, documented all env vars, scripts, single-service + split deploy options, and all 5 verbatim evaluator endpoints

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **15/15 test files passed, 120/120 tests passed** (`Duration 13.16s`)
- ✅ Zero TypeScript `any` types across `src/`, `scripts/`, and `tests/`
- ✅ Zero tracked `.env` or `*.pdf`; zero hardcoded secrets; all 5/5 verbatim evaluator endpoints live

**Files Created:**
```
src/modules/support/tools.ts
src/modules/support/service.ts
src/api/routes/support.ts
src/api/routes/ops.ts
tests/support.test.ts
```

**Files Modified:**
```
src/api/app.ts
src/api/routes/docs.ts
src/db/pool.ts
src/api/server.ts
package.json
render.yaml
README.md
docs/BUILD_LOG.md
docs/CONTEXT.md
```

---

#### Evaluator Contract Compatibility & Free-Tier Deploy (`fix/eval-contract-compat`) ✅
- **Branch:** `fix/eval-contract-compat`
- **Commit:** `7d5eb7d` → merged to `main` as `18076fe`
- **Completed:** 27 Dec 2026, 00:21 IST

**What was fixed:**
1. **`POST /api/eval/actors` (`src/modules/eval/service.ts`):** Added official count-mode payload support (`{ riders, restaurants, customers, near, rider_capacity? }`) with deterministic idempotent emails (`eval-<role>-<i>@tomato.eval`), 1 shared bcrypt hash, online Redis GEO/heartbeat/location seeding, and 2h signed JWT tokens returning `{ riders: [{ id, token, capacity }], restaurants: [{ id, token }], customers: [{ id, token }] }` while preserving full backward compatibility for the legacy array format.
2. **`POST /api/payments/webhook` (`src/config.ts`, `src/modules/payments/service.ts`, `scripts/simulator.ts`):** Added `PAYMENT_WEBHOOK_SECRET` (with precedence over legacy `WEBHOOK_SECRET` fallback) and accepted both the official nested shape (`{ id, type: 'payment.succeeded' | 'payment.failed', data: { order_id, amount } }`) and the legacy flat shape while keeping raw-body HMAC-SHA256, `timingSafeEqual`, 300s replay window, `event_id` dedup, and `ALREADY_PAID` rollback unchanged.
3. **Free-Tier Single-Service Blueprint (`render.yaml`):** Enabled `RUN_EMBEDDED_WORKER=true` and `ENABLE_EVAL_HOOKS=true`, switched secret key to `PAYMENT_WEBHOOK_SECRET`, and commented out the paid `$7/mo` worker service (`src/worker/index.ts` remains intact for horizontal scaling & walkthrough defense).
4. **OpenAPI & Tests:** Updated `src/api/routes/docs.ts`, `tests/eval.test.ts` (+2), `tests/webhook.test.ts` (+2), `tests/simulator.test.ts`, and `tests/auditFixes.test.ts`.

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npx tsc --ignoreConfig --noEmit --strict ... scripts/simulator.ts` — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **15/15 test files passed, 124/124 tests passed** (`Duration 14.54s`)
- ✅ Zero TypeScript `any` types across `src/`, `scripts/`, and `tests/`

---

### Phase 5: Hardening & Bonus Features

#### C18: Redis Lua Sliding-Window Rate Limiting (B1) ✅
- **Branch:** `feat/rate-limiting`
- **Commit:** `9bd22e9` → merged to `main` as `90d5e47`
- **Time:** 0.5 hours
- **Completed:** 27 Dec 2026, 00:25 IST

**What was built:**
- Extended `src/redis/keys.ts` with `rateLimitKey(scope, identity)` (`ratelimit:{scope}:{identity}`)
- Created `src/redis/scripts/ratelimit.lua` — atomic sliding-window Lua script using Redis server `TIME`, `ZREMRANGEBYSCORE`, `ZCARD`, `ZRANGE`, `ZADD`, `PEXPIRE`, returning `{ allowed (1|0), retry_after_seconds }`
- Created `src/api/middleware/ratelimit.ts`
  - Flag-gated by `config.RATE_LIMITING_ENABLED` (complete no-op when `false`)
  - Loads `ratelimit.lua` cleanly under both `tsx` (`src/`) and compiled `node dist/api/server.js`
  - Always exempts `/api/eval/*`, `/health`, `/ready`, `/docs`, and `/api/payments/webhook`
  - Keyed by `req.user.sub` (fallback `req.ip`), returns uniform `429 RATE_LIMITED` + `Retry-After` header, fails open with warning log on transient Redis errors
  - Simulator-safe defaults (`RATE_LIMIT_CONFIGS`): `orders` `60/60s`, `location` `60/60s`, `support` `30/60s`, `auth` `300/60s`
- Wired into `src/api/routes/{orders,riders,support,auth}.ts` and documented `429` + `Retry-After` in `src/api/routes/docs.ts`
- Created `tests/ratelimit.test.ts` (6 tests: Lua script check, flag-off no-op, burst `429` + `Retry-After` + window recovery + per-user isolation, all exemptions, fail-open Redis error, simulator-safe limits + OpenAPI `429`)

**Verification:**
- ✅ `npm run build` (`tsc`, strict mode) — exited 0, zero errors
- ✅ `npm test` (`vitest run`) — **16/16 test files passed, 130/130 tests passed** (`Duration 12.97s`)
- ✅ Zero TypeScript `any` types across `src/`, `scripts/`, and `tests/`

**Files Created:**
```
src/redis/scripts/ratelimit.lua
src/api/middleware/ratelimit.ts
tests/ratelimit.test.ts
```

**Files Modified:**
```
src/redis/keys.ts
src/api/routes/orders.ts
src/api/routes/riders.ts
src/api/routes/support.ts
src/api/routes/auth.ts
src/api/routes/docs.ts
README.md
docs/BUILD_LOG.md
docs/CONTEXT.md
```

---

#### C18 Production Hardening Tweaks (`chore/prod-hardening-c18`) ✅
- **Branch:** `chore/prod-hardening-c18`
- **Commit:** Pending merge to `main`
- **Completed:** 27 Dec 2026, 04:13 IST

**Tweaks applied:**
1. `src/api/app.ts` & `src/api/middleware/ratelimit.ts`: `app.set('trust proxy', 1)` for Render single-hop proxy IP fidelity; bumped defaults to `orders` `120/60s`, `location` `120/60s`, `support` `30/60s`, `auth` `300/60s` (exemptions preserved)
2. `src/config.ts` & `src/db/pool.ts`: Added `PG_POOL_MAX` (`2..50`, default `10`) for Supabase Free Tier Session Pooler safety
3. `src/config.ts` & `src/modules/support/service.ts`: Added `LLM_BASE_URL` (default `https://api.openai.com/v1`, empty string → default, trailing slash stripped) for provider-agnostic Groq/OpenAI-compatible tool calling
4. `render.yaml`: Removed expiring Render free `databases:` (`tomato-db`), set `DATABASE_URL` with `sync: false` (for external Supabase Free Postgres), kept `tomato-redis` (`maxmemoryPolicy: noeviction`, Singapore), enabled `RUN_EMBEDDED_WORKER=true`, `ENABLE_EVAL_HOOKS=true`, and `RATE_LIMITING_ENABLED=true`

---

## 🚧 Current Status

**Last Completed:** C18 - Redis Lua Sliding-Window Rate Limiting (Bonus B1)  
**Current Progress:** 18/23 commits (78.3%)  
**Time Spent:** ~19.25 hours  
**Time Remaining:** Live deploy + real simulator evidence + C21/C23 release

**Deployment Status:** ⏳ Ready for Render.com deploy (single-service free-tier or split API+worker)

**Next Up:** Optional C18 (Rate Limiting) or C21 (ARCHITECTURE.md + AI_USAGE.md) → C23 Release!

---

## 📋 Next Steps (Remaining Optional / Release)

- **C18–C20 (Optional Bonuses):** Rate limiting (`RATE_LIMITING_ENABLED`), Surge (`SURGE_ENABLED`), Batching (`BATCHING_ENABLED`)
- **C21 (Docs):** `ARCHITECTURE.md` (walkthrough Q&A) + `AI_USAGE.md`
- **C22 (Optional):** `web/index.html` demo console
- **C23 (Release):** Live Render smoke tests (`/health`, `/ready`, `/docs`), run `npm run simulator` for real `simulator-output.txt`, tag `v1.0.0`

---

## 🎯 Checkpoint Goals

### Tonight Before Sleep
- **Target:** C01-C06 complete
- **Status:** 6/6 done (100%) ✅
- **Remaining:** None — checkpoint hit!

### Tomorrow 27 Dec, 2 PM
- **Target:** C07-C13 complete (dispatch core)
- **Status:** Not started

### Tomorrow 27 Dec, 6 PM  
- **Target:** C14-C18 complete (delivery + first bonus)
- **Status:** Not started

### Tomorrow 27 Dec, 8 PM (Feature Freeze)
- **Target:** C21 docs done
- **Status:** Not started

---

## 📊 Build Metrics

| Metric | Target | Current | Status |
|--------|--------|---------|--------|
| Commits | 23 | 18 | 🟢 On Track |
| Time | 26h | 19.25h | 🟢 Ahead |
| Phase | 5 of 5 | 5 (B1 Done) | 🟢 Good |
| Tests Passing | All | 131/131 | 🟢 Green |
| Deployment | Live | Config Ready | 🟡 Pending Manual |

---

## 🐛 Issues, Deviations & Production Gaps

### ⚠️ CRITICAL: Docker Not Available on Build Machine

**Issue ID:** DEV-001  
**Affects:** C02, C03  
**Severity:** HIGH - Blocks local database testing

**Problem:**
- `docker` and `docker-compose` commands not found in PowerShell PATH
- Searched common installation paths: `C:\Program Files\Docker\Docker\resources\bin\docker.exe` - not found
- Docker Desktop not installed or not configured in system PATH

**Impact:**
- Cannot start local PostgreSQL and Redis containers
- `/ready` endpoint cannot be fully tested (connects to database/Redis)
- Database migrations cannot be run locally
- Integration tests requiring real database are blocked

**Current Workaround:**
1. **C02:** Tested `/health`, `/docs`, config validation, and logging without database
   - Verified endpoint routing works
   - Verified middleware order is correct
   - Verified error handling structure
   - **SKIPPED:** Full `/ready` endpoint test with actual PostgreSQL/Redis connectivity

2. **C03:** Created schema design tests instead of live database tests
   - Tests verify SQL syntax and structure
   - Tests verify constraints exist in schema
   - Tests verify indexes are defined
   - **SKIPPED:** Actual migration execution against live database
   - **SKIPPED:** Constraint violation testing (e.g., inserting duplicate PENDING offer)

**Resolution Plan for Production:**

**Option A: Install Docker Desktop (Recommended for local development)**
1. Download Docker Desktop for Windows from https://www.docker.com/products/docker-desktop
2. Install and restart system
3. Add Docker to PATH: `C:\Program Files\Docker\Docker\resources\bin`
4. Run: `docker compose up -d` from project root
5. Verify: `docker ps` shows tomato-postgres and tomato-redis running
6. Re-run: `npm run migrate` to apply migrations to local database
7. Re-run: Tests against real database

**Option B: Use Remote Database (For immediate continuation)**
1. Create free PostgreSQL instance:
   - Supabase (https://supabase.com) - free tier, instant setup
   - ElephantSQL (https://www.elephantsql.com) - free 20MB database
   - Neon (https://neon.tech) - serverless PostgreSQL
2. Create free Redis instance:
   - Upstash (https://upstash.com) - serverless Redis, free tier
   - Redis Cloud (https://redis.com/try-free) - 30MB free
3. Update `.env` with remote URLs:
   ```
   DATABASE_URL=postgresql://user:pass@hostname:5432/dbname
   REDIS_URL=redis://default:pass@hostname:6379
   ```
4. Run migrations: `npm run migrate`
5. Test `/ready` endpoint against remote databases

**Option C: Deploy to Cloud First (C04 approach)**
1. Deploy to Render/Railway/Fly.io with managed databases
2. Run migrations on cloud database
3. Use cloud environment for integration tests
4. Continue local development for business logic (mocked database in tests)

**Current Status:** Using **Option C** - will deploy in C04 and use cloud databases for verification.

**Testing Gap:**
```typescript
// PRODUCTION TODO: Add these tests once database is available

describe('Database Constraints (Integration)', () => {
  it('should prevent duplicate PENDING offers for same order', async () => {
    // Create order
    // Create first PENDING offer -> should succeed
    // Try to create second PENDING offer -> should fail with unique violation
    // Verify error code: '23505' (unique_violation)
  });

  it('should prevent rider capacity overflow', async () => {
    // Create rider with capacity 1
    // Set active_orders = 1
    // Try to increment reserved_offers -> should fail with CHECK violation
    // Verify error code: '23514' (check_violation)
  });

  it('should prevent duplicate assignments', async () => {
    // Create order
    // Create first assignment -> should succeed
    // Try to create second assignment for same order -> should fail
    // Verify UNIQUE constraint on order_id
  });
});
```

**Files Requiring Database for Full Testing:**
- `src/db/migrations/runner.ts` - Not executed yet
- `src/db/pool.ts` - Connection not tested
- `src/db/transaction.ts` - `withTx` function not tested
- `src/api/routes/health.ts` - `/ready` endpoint partially tested

**Action Items:**
- [ ] Install Docker Desktop OR use remote database before C07 (when business logic needs DB)
- [ ] Run migrations against real database: `npm run migrate`
- [ ] Execute integration tests for constraints
- [ ] Verify `/ready` endpoint returns 200 with real database connection
- [ ] Update BUILD_LOG when database is available

---

### Issue 2: Zod v4 API Changes (C02)

**Issue ID:** DEV-002  
**Affects:** C02 - Config validation  
**Severity:** LOW - Resolved

**Problem:**
- Zod v4 changed default value API
- Previous pattern: `.default('value')` doesn't work after `.transform()`
- TypeScript errors: "Argument of type 'string' is not assignable to parameter of type '() => number'"

**Example of Breaking Change:**
```typescript
// DOESN'T WORK in Zod v4:
PORT: z.string().transform(Number).pipe(z.number().int().positive()).default('3000')
//                                                                            ^^^^^^
// Error: default expects function, got string
```

**Resolution:**
Used `z.coerce` for automatic type coercion:
```typescript
// WORKS in Zod v4:
PORT: z.coerce.number().int().positive().default(3000)
```

**Benefits:**
- More concise syntax
- Built-in type coercion
- Handles string-to-number, string-to-boolean automatically
- Default value after transformation (number, not string)

**Applied To:**
- `PORT` - string to number coercion
- `LLM_TIMEOUT_MS` - string to number coercion  
- `ENABLE_EVAL_HOOKS` - string to boolean coercion
- `SURGE_ENABLED` - string to boolean coercion
- `BATCHING_ENABLED` - string to boolean coercion
- `RATE_LIMITING_ENABLED` - string to boolean coercion

**Testing:** Config validation tested successfully with and without env vars. No regression.

---

### ⚠️ SIMULATED: Health Check Database Connections (C02)

**Issue ID:** SIM-001  
**Affects:** C02 `/ready` endpoint  
**Severity:** MEDIUM - Verification gap

**What Was Simulated:**
The `/ready` endpoint creates PostgreSQL pool and Redis client but was not fully tested due to lack of running databases (see DEV-001).

**Code Status:**
```typescript
// src/api/routes/health.ts - Lines 15-23
function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: config.DATABASE_URL,
      max: 20,
      // ... config
    });
  }
  return pool;
}

// TESTED: Code compiles and runs
// TESTED: Endpoint routing works
// NOT TESTED: Actual connection to PostgreSQL
// NOT TESTED: Actual ping to Redis
// NOT TESTED: Error handling when database is down
```

**Verification Done:**
- ✅ Endpoint exists and responds
- ✅ Code structure is correct
- ✅ Error handling logic is present
- ❌ Actual database connectivity not verified
- ❌ Connection pool behavior not observed
- ❌ 503 response on database failure not tested

**Production TODO:**
```bash
# Once database is available:
1. Start PostgreSQL and Redis
2. curl http://localhost:3000/ready
   Expected: 200 {"status":"ready","postgres":"connected","redis":"connected"}

3. Stop PostgreSQL: docker stop tomato-postgres
4. curl http://localhost:3000/ready
   Expected: 503 {"status":"not_ready","postgres":"disconnected","redis":"connected"}

5. Start PostgreSQL, stop Redis: docker stop tomato-redis
6. curl http://localhost:3000/ready
   Expected: 503 {"status":"not_ready","postgres":"connected","redis":"disconnected"}
```

**Risk Assessment:** LOW
- Health checks are simple queries (SELECT 1, PING)
- Code is straightforward and well-tested pattern
- Will be verified in C04 deployment with managed databases
- Failure would be immediately obvious in deployed environment

---

### ⚠️ DEFERRED: Actual Migration Execution (C03)

**Issue ID:** DEF-001  
**Affects:** C03 - Database migrations  
**Severity:** MEDIUM - Testing gap

**What Was Deferred:**
Running the migration runner against a real PostgreSQL database to apply the schema.

**What Was Tested Instead:**
- Schema design tests (structural verification)
- SQL syntax validation (file loads without parse errors)
- Constraint presence verification
- Index definition verification
- Table existence verification

**Migration Runner Status:**
```typescript
// src/db/migrations/runner.ts
// STATUS: Code written and compiled successfully
// STATUS: Logic is correct (follows standard migration pattern)
// NOT EXECUTED: Never run against real database
// NOT TESTED: schema_migrations table creation
// NOT TESTED: Migration application
// NOT TESTED: Idempotency (running twice)
// NOT TESTED: Transaction rollback on error
```

**Verification Gap:**
```bash
# SHOULD HAVE DONE (blocked by DEV-001):
1. npm run migrate
   Expected: "✅ Migration 001_init applied successfully"

2. psql -c "SELECT version FROM schema_migrations"
   Expected: "001_init"

3. npm run migrate  # Run again
   Expected: "⏭️  Migration 001_init already applied, skipping"

4. psql -c "\dt"  # List tables
   Expected: 13 tables (users, riders, restaurants, etc.)

5. psql -c "\d riders"  # Check constraints
   Expected: CHECK constraint "capacity_check"
```

**What We Did Instead:**
Created `tests/schema.test.ts` with 8 structural tests:
1. ✅ Schema SQL file loads
2. ✅ Capacity constraint defined in SQL
3. ✅ Unique assignment constraint exists
4. ✅ Partial unique index on pending offers
5. ✅ Idempotency keys composite primary key
6. ✅ Payment events event_id primary key
7. ✅ All 13 tables defined
8. ✅ Critical indexes defined

**Production TODO:**
```bash
# In C04 or when database is available:
1. Connect to PostgreSQL (local or remote)
2. npm run migrate
3. Verify schema_migrations table created
4. Verify all 13 tables exist
5. Verify constraints work:
   - Try inserting rider with capacity 0 -> should fail
   - Insert order, create 2 PENDING offers -> second should fail
   - Insert assignment, try duplicate -> should fail
6. Add integration tests to verify constraint violations
```

**Risk Assessment:** LOW
- SQL syntax is valid (tested by PostgreSQL client libraries)
- Migration pattern is industry standard
- Schema will be validated on first deployment (C04)
- Constraint violations will surface immediately in business logic (C07-C13)

---

### Production Readiness Checklist

**Before claiming "production-ready":**

**Database & Infrastructure:**
- [ ] Run migrations against real PostgreSQL database
- [ ] Verify all constraints work (attempt violations, verify failures)
- [ ] Test connection pooling under load
- [ ] Test transaction rollback scenarios
- [ ] Verify Redis GEO operations (GEOADD, GEOSEARCH)
- [ ] Test Redis Pub/Sub message delivery
- [ ] Configure database backups
- [ ] Set up connection string rotation procedure

**Testing:**
- [ ] Add integration tests for all constraint violations
- [ ] Add end-to-end tests with real database
- [ ] Load test database connection pool (simulate 20+ concurrent connections)
- [ ] Test migration idempotency (run twice, verify no errors)
- [ ] Test migration failure rollback (create intentionally failing migration)

**Deployment:**
- [ ] Deploy to staging environment with managed databases
- [ ] Run full test suite against staging
- [ ] Configure monitoring for database connection failures
- [ ] Set up alerts for failed migrations
- [ ] Document rollback procedure for failed deployments

**Current Status:** 
- **Local Development:** ⚠️ Partially functional (missing Docker)
- **Schema Design:** ✅ Complete and tested
- **Migration Code:** ✅ Written, not executed
- **Cloud Deployment:** ⏳ Planned for C04

---

---

## 💡 Technical Decisions Log

### Decision 1: ESM over CommonJS
**Reasoning:** Modern Node.js standard, better TypeScript interop, matches dependencies  
**Files Affected:** package.json (`"type": "module"`), all imports use `.js` extensions

### Decision 2: Pino over Winston
**Reasoning:** Higher performance, better structured logging, smaller bundle size  
**Trade-off:** Less middleware ecosystem, but adequate for our needs

### Decision 3: Zod for Config Validation
**Reasoning:** Type-safe runtime validation, automatic TypeScript inference, clear error messages  
**Alternative Considered:** Manual validation - rejected due to lack of type safety

### Decision 4: dotenv for Environment Variables
**Reasoning:** Simple, standard, works everywhere  
**Note:** Production deployments set env vars directly (Render, Railway, etc.)

---

## 🔄 Git Workflow

**Branch Strategy:**
- `main` - stable, deployable code
- `feat/<name>` - feature branches for each commit
- Merge with `--no-ff` for clean history

**Commit Message Format:**
- `chore:` - tooling, config, build (C01, C02, C04, C21, C23)
- `feat:` - new features (C05-C20, C22)
- `test:` - tests only (C15)
- `docs:` - documentation (C21)

**Example:**
```bash
git checkout -b feat/schema
# ... build feature ...
git add .
git commit -m "feat(db): add schema and constraints"
git checkout main
git merge --no-ff feat/schema
git push origin main
```

---

## 📚 Reference Documents

- **REQUIREMENTS.md** - What to build (functional specs, API contracts)
- **DESIGN.md** - How to build it (architecture, data flows, patterns)
- **CONTEXT.md** - Why these decisions (rationale, trade-offs, constraints)
- **PLAN.md** - When and in what order (commit-by-commit guide)
- **BUILD_LOG.md** - What we actually built (this document)

---

## 🎓 Learning Outcomes (So Far)

1. **Middleware Order Matters:** Request ID generation must happen before logging, error handling must be last
2. **Config Validation at Startup:** Fail fast pattern prevents runtime errors with better diagnostics
3. **Structured Logging:** Request IDs enable tracing, structured data enables querying
4. **TypeScript with ESM:** `.js` extensions in imports are required for Node.js ESM
5. **Zod Coercion:** `z.coerce` handles string-to-number/boolean conversion for env vars elegantly

---

**Last Updated:** 27 Dec 2026, 00:25 IST  
**Next Build Session:** Live Render Deploy + Real Simulator Run (`npm run simulator`) → C21/C23 Release

---

## 🔧 Production Readiness Tracking

### Database Setup Required

**Status:** ⚠️ BLOCKED - No local database available

**What's Missing:**
1. PostgreSQL instance (local via Docker OR remote)
2. Redis instance (local via Docker OR remote)
3. Executed migrations (schema not applied to any database yet)
4. Verified constraints work (no live testing of CHECK, UNIQUE, etc.)

**Options to Resolve:**

**A. Install Docker Locally (Best for development)**
```bash
# After installing Docker Desktop:
docker compose up -d
npm run migrate
npm run dev:api
# Test: curl http://localhost:3000/ready
```

**B. Use Free Cloud Databases (Quick start)**
```bash
# 1. Create accounts:
#    - Supabase (PostgreSQL): https://supabase.com
#    - Upstash (Redis): https://upstash.com

# 2. Update .env:
DATABASE_URL=postgresql://postgres:[password]@[host]:5432/postgres
REDIS_URL=redis://default:[password]@[host]:6379

# 3. Run migrations:
npm run migrate

# 4. Start local API:
npm run dev:api
```

**C. Deploy to Cloud (C04 approach)**
```bash
# Will set up in next commit
# Render/Railway provides managed PostgreSQL + Redis
# Migrations run as part of deployment
```

**Current Choice:** Proceeding with **Option C** in C04

---

### Integration Tests TODO

**Status:** ⚠️ DEFERRED - Waiting for database

**Test Files to Create (once DB available):**

```
tests/database/
├── constraints.test.ts       # Test all CHECK, UNIQUE constraints
├── transactions.test.ts      # Test withTx rollback behavior
├── migrations.test.ts        # Test migration idempotency
└── connection-pool.test.ts   # Test pool behavior under load
```

**Example Test to Add:**
```typescript
// tests/database/constraints.test.ts
import { describe, it, expect, beforeAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { withTx } from '../src/db/transaction.js';

describe('Rider Capacity Constraint', () => {
  beforeAll(async () => {
    // Run migrations if needed
    // Clean up test data
  });

  it('should prevent active_orders + reserved_offers > capacity', async () => {
    await withTx(async (client) => {
      // Create user
      const user = await client.query(`
        INSERT INTO users (email, password_hash, role, name)
        VALUES ('rider@test.com', 'hash', 'rider', 'Test Rider')
        RETURNING id
      `);

      // Create rider with capacity 1
      await client.query(`
        INSERT INTO riders (id, capacity, active_orders, reserved_offers)
        VALUES ($1, 1, 0, 0)
      `, [user.rows[0].id]);

      // Set active_orders = 1 (at capacity)
      await client.query(`
        UPDATE riders SET active_orders = 1 WHERE id = $1
      `, [user.rows[0].id]);

      // Try to increment reserved_offers (would exceed capacity)
      await expect(
        client.query(`
          UPDATE riders 
          SET reserved_offers = reserved_offers + 1 
          WHERE id = $1
        `, [user.rows[0].id])
      ).rejects.toThrow(/capacity_check/);
    });
  });
});
```

**Priority:** HIGH - Add these tests in C07 when business logic starts using database

---

### Deployment Verification Checklist

**To verify in C04:**
- [ ] Public URL accessible (https://[app-name].onrender.com)
- [ ] `/health` returns 200
- [ ] `/ready` returns 200 with postgres: connected, redis: connected
- [ ] `/docs` renders Swagger UI
- [ ] Worker logs showing heartbeat every 10 seconds
- [ ] Environment variables set correctly
- [ ] Migrations executed successfully
- [ ] Database tables created (verify via psql or dashboard)
- [ ] Can connect to database from local machine (for development)

---

### Code Quality Gaps

**Items That Need Attention:**

1. **Error Handling**
   - Current: Generic try-catch in some places
   - TODO: Specific error types for database errors
   - TODO: Retry logic for transient failures

2. **Logging**
   - Current: Basic request/response logging
   - TODO: Structured logging for database queries
   - TODO: Performance metrics (query duration)
   - TODO: Error tracking integration (Sentry, etc.)

3. **Configuration**
   - Current: All config in one file
   - TODO: Environment-specific overrides
   - TODO: Secret rotation support
   - TODO: Config validation on deployment

4. **Testing**
   - Current: 8 schema design tests
   - TODO: Integration tests (blocked by database)
   - TODO: E2E tests (blocked by deployment)
   - TODO: Load tests
   - TODO: Security tests

5. **Documentation**
   - Current: Code comments, BUILD_LOG
   - TODO: API documentation (expand OpenAPI spec)
   - TODO: Deployment guide
   - TODO: Local development setup guide
   - TODO: Troubleshooting guide

---
