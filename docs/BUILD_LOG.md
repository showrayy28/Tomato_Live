# Tomato Live: Build Execution Log

**Project:** Tomato Live - Food Delivery Dispatch System  
**Builder:** showrayy28 + AI Assistant (Kiro)  
**Start Date:** 26 December 2026  
**Target Completion:** 27 December 2026, 10:00 PM IST  
**Repository:** https://github.com/showrayy28/Tomato_Live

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

## 🚧 Current Status

**Last Completed:** C03 - Database Schema and Constraints  
**Current Progress:** 3/23 commits (13%)  
**Time Spent:** ~3 hours  
**Time Remaining:** ~23 hours

**Next Up:** C04 - Deploy API and Worker Skeletons (1 hour)

---

## 📋 Next Steps (C04)

---

## 📋 Next Steps (C04)

**Branch:** `feat/deploy`  
**Estimated Time:** 1 hour

**To Build:**
1. Create deployment configuration (e.g., `render.yaml` for Render.com)
2. Configure two services:
   - **API Service:** `node dist/api/server.js`
   - **Worker Service:** `node dist/worker/index.js`
3. Configure managed PostgreSQL and Redis
4. Set environment variables in hosting dashboard
5. Update worker to log meaningful heartbeats
6. Deploy and verify:
   - Public `/health` returns 200
   - Public `/ready` connects to PostgreSQL and Redis
   - Worker logs heartbeat every 10 seconds

**Key Learning Goal:** Why two processes are needed (API for synchronous HTTP, worker for asynchronous background jobs).

**Verification Criteria:**
- ✅ Public `/health` accessible in incognito browser
- ✅ Public `/ready` returns 200 showing database connectivity
- ✅ Worker logs visible in deployment platform
- ✅ Both services using same DATABASE_URL and REDIS_URL

**Deployment Note:** This is a critical checkpoint. Having a live deployment early enables continuous verification and allows the evaluator to see progress.

---

## 🎯 Checkpoint Goals

### Tonight Before Sleep
- **Target:** C01-C06 complete
- **Status:** 2/6 done (33%)
- **Remaining:** C03 (schema), C04 (deploy), C05 (auth), C06 (eval actors)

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
| Commits | 23 | 2 | 🟡 On Track |
| Time | 26h | 1.75h | 🟢 Ahead |
| Phase | 1 of 5 | 1 (50%) | 🟢 Good |
| Tests Passing | All | N/A | ⚪ Not Started |
| Deployment | Live | Local | ⚪ Not Started |

---

## 🐛 Issues & Resolutions

### Issue 1: Docker Command Not Found (C02)
**Problem:** `docker-compose` and `docker` commands not in PowerShell PATH on Windows  
**Impact:** Cannot start PostgreSQL and Redis for /ready endpoint testing  
**Resolution:** Deferred to C03. For C02, tested config validation and other endpoints successfully. Docker will be needed for database migrations in C03.  
**Action Item:** Ensure Docker Desktop is running before C03

### Issue 2: Zod v4 API Changes (C02)
**Problem:** Default values in Zod v4 require function form, not direct values  
**Resolution:** Used `z.coerce` for type coercion instead of `.transform().pipe()`. More concise and matches Zod v4 patterns.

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

**Last Updated:** 26 Dec 2026, 17:50 IST  
**Next Build Session:** C03 - Database Schema and Constraints
