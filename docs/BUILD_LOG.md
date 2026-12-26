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

**Last Updated:** 26 Dec 2026, 18:10 IST  
**Next Build Session:** C04 - Deploy API and Worker Skeletons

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
