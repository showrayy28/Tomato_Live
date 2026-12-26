# Tomato Live: Build Plan

**Version:** 2.0  
**Last Updated:** 27 December 2026  
**Deadline:** 27 December 2026, 11:59 PM IST (target 10 PM)

## 1. Executive Summary

This plan breaks down the Tomato Live build into **23 commits across 5 phases**, time-boxed at approximately **26 hours total** (16 hours for core C01-C15). Each checkpoint includes build steps, verification criteria, and "explain back" prompts to ensure understanding.

**Critical Path:**
- C01-C06: Foundation + auth (tonight, before sleep)
- C07-C13: Dispatch core (27 Dec, 2 PM)
- C14-C18: Delivery + first bonus (27 Dec, 6 PM)
- C19-C21: Documentation freeze (27 Dec, 8 PM)
- C22-C23: Optional console + release (27 Dec, 10 PM)

**Cut Strategy:**
- Behind by 2 PM → Drop C22 (console)
- Behind by 6 PM → Drop C20 (batching)
- Behind by 8 PM → Drop C19 (surge), fix only blockers

## 2. Workflow for Every Commit

```bash
# 1. Create feature branch
git switch -c feat/<feature-name>

# 2. Write code and tests
# ... implement feature ...

# 3. Run verification check
npm run build && npm test  # (or specific check from table)

# 4. Review staged changes
git diff --staged

# 5. Commit with conventional commit message
git add <files>  # Stage specific files, NOT git add .
git commit -m "<type>(<scope>): <description>"

# 6. Merge to main (no fast-forward for clean history)
git switch main
git merge --no-ff feat/<feature-name>

# 7. Push immediately
git push origin main

# 8. Explain back (aloud or in notes)
# Answer the "Explain back" question without looking at code
```

**Safety Checks:**
- Never stage `.env` files
- Never stage planning PDFs
- Review `git diff --staged` before every commit
- Never commit failing tests
- Push after every merge (don't batch pushes)

## 3. Phase-by-Phase Timeline

### Phase 1: Foundation (C01-C04) — 4 hours
**Goal:** Working API skeleton, database schema, deployed to production

| Commit | Estimated Time | Cumulative Time |
|--------|----------------|-----------------|
| C01 | 1h | 1h |
| C02 | 0.75h | 1.75h |
| C03 | 1.25h | 3h |
| C04 | 1h | 4h |

**Checkpoint:** Tonight before sleep  
**Deliverable:** Public `/health` endpoint returning 200

### Phase 2: Identity and Orders (C05-C09) — 5 hours
**Goal:** Order creation, state machine, payment verification

| Commit | Estimated Time | Cumulative Time |
|--------|----------------|-----------------|
| C05 | 0.75h | 4.75h |
| C06 | 1h | 5.75h |
| C07 | 1.25h | 7h |
| C08 | 1.25h | 8.25h |
| C09 | 1h | 9.25h |

**Checkpoint:** 27 Dec, 10 AM  
**Deliverable:** 10 parallel idempotent requests create 1 order

### Phase 3: Location and Dispatch (C10-C14) — 5 hours
**Goal:** Atomic offer creation, timeout handling, capacity accounting

| Commit | Estimated Time | Cumulative Time |
|--------|----------------|-----------------|
| C10 | 0.75h | 10h |
| C11 | 1h | 11h |
| C12 | 1.5h | 12.5h |
| C13 | 1.5h | 14h |
| C14 | 0.5h | 14.5h |

**Checkpoint:** 27 Dec, 2 PM  
**Deliverable:** 20 parallel dispatch jobs create 1 offer

### Phase 4: Proof, Tracking, Support (C15-C17) — 4.25 hours
**Goal:** Simulator passes, real-time tracking works, AI support answers

| Commit | Estimated Time | Cumulative Time |
|--------|----------------|-----------------|
| C15 | 1.25h | 15.75h |
| C16 | 1.25h | 17h |
| C17 | 1.75h | 18.75h |

**Checkpoint:** 27 Dec, 6 PM  
**Deliverable:** Simulator evidence with 0 violations

### Phase 5: Hardening and Release (C18-C23) — 7.25 hours
**Goal:** One bonus feature, documentation, optional console, release

| Commit | Estimated Time | Cumulative Time |
|--------|----------------|-----------------|
| C18 | 0.5h | 19.25h |
| C19 | 1h | 20.25h |
| C20 | 2.5h | 22.75h |
| C21 | 0.75h | 23.5h |
| C22 | 1.5h | 25h |
| C23 | 1h | 26h |

**Checkpoint:** 27 Dec, 8 PM (feature freeze)  
**Deliverable:** README, ARCHITECTURE.md, AI_USAGE.md

## 4. Detailed Commit Plan

---

## Phase 1: Foundation (C01-C04)

### C01: Bootstrap TypeScript API (1 hour)

**Branch:** `feat/bootstrap`

**Learn:** A request passes through middleware in the order registered, then reaches a route.

**Build Steps:**

```bash
# 1. Initialize project
mkdir tomato-live
cd tomato-live
git init -b main
npm init -y

# 2. Install dependencies
npm install express zod pg ioredis bullmq jsonwebtoken bcryptjs pino swagger-ui-express
npm install --save-dev typescript tsx vitest supertest @types/node @types/express @types/pg @types/jsonwebtoken @types/supertest @types/swagger-ui-express

# 3. Initialize TypeScript
npx tsc --init
# Edit tsconfig.json:
# - "target": "ES2022"
# - "module": "ESNext"
# - "moduleResolution": "node"
# - "outDir": "./dist"
# - "rootDir": "./src"
# - "strict": true

# 4. Create .gitignore
cat > .gitignore <<EOF
node_modules
.env
dist
*.pdf
.DS_Store
EOF

# 5. Create .env.example
cat > .env.example <<EOF
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://user:password@localhost:5432/tomato_live
REDIS_URL=redis://localhost:6379
JWT_SECRET=change_me_in_production
WEBHOOK_SECRET=change_me_in_production
EOF

# 6. Create package.json scripts
# Add to package.json:
{
  "type": "module",
  "scripts": {
    "dev:api": "tsx watch src/api/server.ts",
    "dev:worker": "tsx watch src/worker/index.ts",
    "build": "tsc",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}

# 7. Create source files
mkdir -p src/api src/worker

# src/api/app.ts
# - Create Express app
# - Add body parsers (express.json())
# - Add GET /health route (returns {status: 'ok'})
# - Export app

# src/api/server.ts
# - Import app
# - const PORT = process.env.PORT || 3000
# - app.listen(PORT, () => console.log(`API listening on ${PORT}`))

# src/worker/index.ts
# - console.log('Worker started')
# - Add interval that logs heartbeat every 10 seconds

# 8. Test locally
npm run dev:api
# In another terminal:
curl http://localhost:3000/health
# Expected: {"status":"ok"}
```

**Directory Structure After C01:**
```
tomato-live/
├── .gitignore
├── .env.example
├── package.json
├── tsconfig.json
└── src/
    ├── api/
    │   ├── app.ts
    │   └── server.ts
    └── worker/
        └── index.ts
```

**Check Before Committing:**
- `npm run build` succeeds with no errors
- `curl localhost:3000/health` returns 200 with `{"status":"ok"}`

**Explain Back:**
"A request arrives at the server, passes through middleware like body parsers that run in registration order, then reaches the `/health` route handler which sends a JSON response."

**Commit:**
```bash
git add .
git commit -m "chore: bootstrap TypeScript API"
```

**Post-Commit:**
```bash
# Create GitHub repo (do NOT initialize with README)
gh repo create tomato-live --public --source=. --push

# Or manually:
# 1. Create repo on GitHub
# 2. git remote add origin <url>
# 3. git push -u origin main
```

---

### C02: Config, Errors, Logging, Docs Shell (0.75 hours)

**Branch:** `feat/config-errors`

**Learn:** Fail at startup on bad config, not during a request.

**Build Steps:**

```bash
# 1. Create docker-compose.yml
cat > docker-compose.yml <<EOF
version: '3.8'
services:
  postgres:
    image: postgres:17
    environment:
      POSTGRES_DB: tomato_live
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
  
  redis:
    image: redis:7
    command: redis-server --maxmemory-policy noeviction
    ports:
      - "6379:6379"

volumes:
  pgdata:
EOF

# 2. Start local services
docker-compose up -d

# 3. Create config validation
# src/config.ts
# - Import Zod
# - Define ConfigSchema with:
#   - NODE_ENV: 'development' | 'production'
#   - PORT: number
#   - DATABASE_URL: string
#   - REDIS_URL: string
#   - JWT_SECRET: string (min 32 chars)
#   - WEBHOOK_SECRET: string
# - Parse process.env, throw on failure
# - Export validated config object

# 4. Create error handling
# src/errors.ts
# - Export class AppError extends Error
#   - constructor(statusCode, code, message, details?)
# - Export error handler middleware:
#   - Catches AppError → structured JSON response
#   - Catches unknown errors → 500 with request_id

# 5. Create request ID middleware
# src/api/middleware/logging.ts
# - Import pino
# - Export requestId middleware: req.id = randomUUID()
# - Export Pino logger instance
# - Export request logger middleware

# 6. Add /ready endpoint
# src/api/routes/health.ts
# - GET /health → {status: 'ok'}
# - GET /ready → ping postgres and redis
#   - If both ok: 200 {status: 'ready', postgres: 'connected', redis: 'connected'}
#   - If either fails: 503 {status: 'not_ready', ...}

# 7. Add OpenAPI shell
# src/api/routes/docs.ts
# - Import swagger-ui-express
# - Define OpenAPI 3.0 spec object (minimal, will expand per commit)
# - Serve at GET /docs

# 8. Update app.ts
# - Import config (triggers validation at startup)
# - Add request ID middleware
# - Add request logger middleware
# - Add routes: /health, /ready, /docs
# - Add error handler middleware LAST

# 9. Test
npm run build

# In .env:
# Remove JWT_SECRET to test validation
npm run dev:api
# Should exit with Zod validation error

# Restore JWT_SECRET
npm run dev:api
curl http://localhost:3000/ready
# Expected: 200 {status: 'ready', ...}
```

**Check Before Committing:**
- Removing `DATABASE_URL` from `.env` causes startup failure (not runtime error)
- `/ready` returns 200 when both stores are up
- `/docs` renders Swagger UI

**Explain Back:**
"Config validation happens at module load time (top-level). If environment variables are missing or invalid, the process exits before starting the HTTP server, preventing requests from hitting a misconfigured app."

**Commit:**
```bash
git add .
git commit -m "chore: add config, errors, logging and OpenAPI shell"
git switch main
git merge --no-ff feat/config-errors
git push
```

---

### C03: Database Schema and Constraints (1.25 hours)

**Branch:** `feat/schema`

**Learn:** A constraint holds even when your code has a bug.

**Build Steps:**

```bash
# 1. Create migration directory
mkdir -p src/db/migrations

# 2. Create 001_init.sql
# Copy schema from requirements doc, section 7
# Key tables:
# - users (id, email, password_hash, role, name)
# - riders (id FK users, capacity CHECK >= 1, active_orders, reserved_offers, CHECK capacity)
# - restaurants (id FK users, lat, lng)
# - orders (id, customer_id, restaurant_id, status, payment_status, total_amount_paise, delivery_lat, delivery_lng, assigned_rider_id)
# - payments (id, order_id, amount_paise, status)
# - offers (id, order_id, rider_id, status, expires_at)
#   - CREATE UNIQUE INDEX offers_pending_unique ON offers(order_id) WHERE status = 'PENDING'
# - assignments (id, order_id UNIQUE, rider_id, status)
# - idempotency_keys (scope, key, request_sha256, response_status, response_body, expires_at, PRIMARY KEY (scope, key))
# - order_events (id, order_id, status, actor_id, reason, created_at)
# - payment_events (event_id PRIMARY KEY, payment_id, raw_payload, created_at)
# - dispatch_outbox (id, order_id, published_at, created_at)

# 3. Create migration runner
# src/db/migrations/runner.ts
# - Create table: schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ)
# - Read all .sql files in migrations/
# - For each file:
#   - Check if version already in schema_migrations
#   - If not: execute SQL, INSERT version
# - Export runMigrations() function

# 4. Create database utilities
# src/db/pool.ts
# - Import pg
# - Export new Pool({connectionString: config.DATABASE_URL, max: 20})

# src/db/transaction.ts
# - Export withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T>
#   - const client = await pool.connect()
#   - try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
#   - catch (e) { await client.query('ROLLBACK'); throw e; }
#   - finally { client.release(); }

# 5. Add migration script
# package.json scripts:
# "migrate": "tsx src/db/migrations/runner.ts"

# 6. Run migration
npm run migrate

# 7. Write test to verify constraint
# tests/schema.test.ts
# - Create test order in READY state
# - Create test rider with capacity 1
# - Create first pending offer: should succeed
# - Try to create second pending offer for same order: should throw unique violation
#   - Expect error.code === '23505' (unique_violation)

npm test tests/schema.test.ts
```

**Check Before Committing:**
- `npm run migrate` succeeds on fresh database
- Running `npm run migrate` twice is idempotent (no errors)
- Test: second PENDING offer for same order raises unique constraint violation

**Explain Back:**
"The partial unique index `offers_pending_unique` on `(order_id) WHERE status = 'PENDING'` prevents two concurrent dispatch jobs from creating multiple pending offers. Even if application code has a race condition, the database rejects the second INSERT."

**Commit:**
```bash
git add .
git commit -m "feat(db): add schema and constraints"
git switch main
git merge --no-ff feat/schema
git push
```

---

### C04: Deploy API and Worker Skeletons (1 hour)

**Branch:** `feat/deploy`

**Learn:** Why two processes (API and worker) are needed.

**Build Steps:**

```bash
# 1. Choose hosting platform (Render, Railway, Fly.io, AWS)
# This example uses Render

# 2. Create render.yaml
cat > render.yaml <<EOF
services:
  - type: web
    name: tomato-live-api
    env: node
    buildCommand: npm install && npm run build && npm run migrate
    startCommand: node dist/api/server.js
    envVars:
      - key: NODE_ENV
        value: production
      - key: DATABASE_URL
        fromDatabase:
          name: tomato-db
          property: connectionString
      - key: REDIS_URL
        fromService:
          type: redis
          name: tomato-redis
          property: connectionString
      - key: JWT_SECRET
        generateValue: true
      - key: WEBHOOK_SECRET
        generateValue: true
    healthCheckPath: /ready

  - type: worker
    name: tomato-live-worker
    env: node
    buildCommand: npm install && npm run build
    startCommand: node dist/worker/index.js
    envVars:
      - key: NODE_ENV
        value: production
      - key: DATABASE_URL
        fromDatabase:
          name: tomato-db
          property: connectionString
      - key: REDIS_URL
        fromService:
          type: redis
          name: tomato-redis
          property: connectionString

databases:
  - name: tomato-db
    plan: standard  # NOT free tier (expires 30 days)

  - name: tomato-redis
    plan: standard
    maxmemoryPolicy: noeviction
EOF

# 3. Update worker to log heartbeat
# src/worker/index.ts
# - Add setInterval that logs: "Worker heartbeat at <timestamp>"
# - Interval: 10 seconds

# 4. Push to GitHub
git add render.yaml
git commit -m "chore(deploy): add deployment configuration"
git push

# 5. Deploy on Render
# - Connect GitHub repo
# - Render reads render.yaml
# - Wait for deployment (~5 minutes)

# 6. Verify deployment
# In Render dashboard, copy API URL
curl https://tomato-live-api.onrender.com/health
# Expected: {"status":"ok"}

curl https://tomato-live-api.onrender.com/ready
# Expected: {"status":"ready", "postgres":"connected", "redis":"connected"}

# 7. Check worker logs
# In Render dashboard, check worker logs
# Expected: "Worker heartbeat at ..." every 10 seconds
```

**Directory Structure After C04:**
```
tomato-live/
├── .gitignore
├── .env.example
├── docker-compose.yml
├── package.json
├── render.yaml
├── tsconfig.json
├── src/
│   ├── api/
│   │   ├── app.ts
│   │   ├── server.ts
│   │   ├── middleware/
│   │   │   └── logging.ts
│   │   └── routes/
│   │       ├── health.ts
│   │       └── docs.ts
│   ├── db/
│   │   ├── pool.ts
│   │   ├── transaction.ts
│   │   └── migrations/
│   │       ├── runner.ts
│   │       └── 001_init.sql
│   ├── worker/
│   │   └── index.ts
│   ├── config.ts
│   └── errors.ts
└── tests/
    └── schema.test.ts
```

**Check Before Committing:**
- Public `/health` returns 200 in incognito browser
- Public `/ready` returns 200
- Worker logs show heartbeat in deployment platform

**Explain Back:**
"Two processes are needed because the API handles synchronous HTTP requests (must respond quickly), while the worker handles asynchronous background jobs (dispatch, timeouts, reconciliation). Running them in separate processes prevents background jobs from blocking API responses."

**Commit:**
```bash
git add .
git commit -m "chore(deploy): deploy API and worker skeletons"
git switch main
git merge --no-ff feat/deploy
git push
```

**🎯 Checkpoint: Tonight Before Sleep**
- C01-C04 complete: 4 hours elapsed
- Public `/health` endpoint live
- Database schema deployed
- Sleep, resume tomorrow morning

---

## Phase 2: Identity and Orders (C05-C09)

### C05: JWT Auth and Roles (0.75 hours)

**Branch:** `feat/auth`

**Learn:** Authentication says who you are; authorization says what you may touch.

**Build Steps:**

```bash
# 1. Create JWT utilities
# src/utils/jwt.ts
# - Export signToken(userId: string, role: string): string
#   - jwt.sign({sub: userId, role}, config.JWT_SECRET, {expiresIn: '2h'})
# - Export verifyToken(token: string): {sub: string, role: string}
#   - try jwt.verify(token, config.JWT_SECRET)
#   - catch → throw AppError(401, 'INVALID_TOKEN', 'Token expired or invalid')

# 2. Create auth middleware
# src/api/middleware/auth.ts
# - Export requireAuth(req, res, next)
#   - Parse Authorization header: "Bearer <token>"
#   - Call verifyToken, attach to req.user = {sub, role}
#   - If no header: throw AppError(401, 'NO_TOKEN', '...')
# - Export requireRole(...roles: string[])
#   - Return middleware that checks req.user.role in roles
#   - If not: throw AppError(403, 'FORBIDDEN', 'Insufficient permissions')

# 3. Create login endpoint
# src/api/routes/auth.ts
# - POST /api/auth/login
#   - Body: {email, password}
#   - Query user by email
#   - Verify password with bcrypt.compare
#   - Return {token: signToken(user.id, user.role), user: {id, email, role}}
#   - If invalid: throw AppError(401, 'INVALID_CREDENTIALS', '...')

# 4. Add routes to app
# src/api/app.ts
# - Mount /api/auth routes

# 5. Write tests
# tests/auth.test.ts
# - Create test user (customer)
# - POST /api/auth/login with correct password → 200 with token
# - POST /api/auth/login with wrong password → 401
# - GET protected route without token → 401
# - GET protected route with wrong role → 403
```

**Check Before Committing:**
- Login with correct credentials returns token
- Endpoint with `requireAuth` returns 401 without token
- Endpoint with `requireRole('admin')` returns 403 for customer token

**Explain Back:**
"Authentication verifies identity (is this token valid? who does it belong to?). Authorization verifies permission (is this user allowed to access this resource?). They're separate: a valid token (authenticated) can still lack permission (not authorized)."

**Commit:**
```bash
git add .
git commit -m "feat(auth): add JWT roles and ownership"
git switch main
git merge --no-ff feat/auth
git push
```

---

### C06: Seed Evaluator Actors (1 hour)

**Branch:** `feat/eval-actors`

**Learn:** GEO stores position; a TTL key stores freshness.

**Build Steps:**

```bash
# 1. Add config flag
# src/config.ts
# - Add ENABLE_EVAL_HOOKS: z.boolean().optional()
#   - Parse: process.env.ENABLE_EVAL_HOOKS === 'true'

# 2. Create Redis client
# src/redis/client.ts
# - Import ioredis
# - Export new Redis(config.REDIS_URL, {maxRetriesPerRequest: null})

# 3. Precompute password hash
# In a temporary script or REPL:
const bcrypt = require('bcryptjs');
const hash = bcrypt.hashSync('password123', 10);
console.log(hash);  # Copy this hash

# 4. Create evaluator module
# src/modules/eval/service.ts
# - Export seedActors(body)
#   - If !config.ENABLE_EVAL_HOOKS: throw AppError(404, 'NOT_FOUND', '...')
#   - Validate body schema (customers, restaurants, riders arrays)
#   - For each rider: validate 1 <= capacity <= 10
#   - Use ONE precomputed hash for all passwords
#   - In transaction:
#     - INSERT users ON CONFLICT (email) DO NOTHING
#     - INSERT restaurants
#     - INSERT riders
#   - For each rider:
#     - Place within 2km of body.near (random offset)
#     - GEOADD city:1:riders:geo lng lat rider_id (longitude FIRST)
#     - SET rider:{id}:heartbeat timestamp EX 60
#     - HSET rider:{id}:location {lat, lng, ts} EX 90
#   - Return exact shape from requirements:
#     - {customers: [{id, email}], restaurants: [{id, email}], riders: [{id, email}]}

# 5. Create route
# src/api/routes/eval.ts
# - POST /api/eval/actors (no auth)
#   - Call seedActors(req.body)
#   - Return 201

# 6. Write test
# tests/eval.test.ts
# - Set ENABLE_EVAL_HOOKS=true
# - POST /api/eval/actors with fixture
# - Verify response shape
# - Verify riders in Redis GEO
# - Verify heartbeat keys exist
# - Set ENABLE_EVAL_HOOKS=false
# - POST /api/eval/actors → 404
```

**Check Before Committing:**
- Calling seeding endpoint twice succeeds (upsert behavior)
- Riders appear in Redis GEOSEARCH
- Setting flag to false returns 404

**Explain Back:**
"Redis GEO index stores rider positions for fast radius queries (5km search in <1ms). Heartbeat is a separate key with TTL because GEOADD members don't expire—we need TTL to track online status independently from geo data."

**Commit:**
```bash
git add .
git commit -m "feat(eval): seed evaluator actors"
git switch main
git merge --no-ff feat/eval-actors
git push
```

---

### C07: Idempotent Order Creation (1.25 hours)

**Branch:** `feat/idempotent-orders`

**Learn:** Request fingerprint prevents silent data corruption.

**Build Steps:**

```bash
# 1. Create crypto utilities
# src/utils/crypto.ts
# - Export hashRequest(body: object): string
#   - Sort keys recursively
#   - SHA-256 hash of JSON.stringify(sorted)
#   - Return hex digest

# 2. Create order module
# src/modules/orders/types.ts
# - Define OrderStatus enum
# - Define CreateOrderSchema (Zod)
#   - restaurant_id or restaurantId (normalize to restaurant_id)
#   - total or amount (normalize to total in rupees)
#   - items optional
#   - delivery {lat, lng} or {latitude, longitude}

# src/modules/orders/repository.ts
# - Export findById(orderId, client?)
# - Export create(data, client)

# src/modules/orders/service.ts
# - Export createOrderIdempotent(customerId, key, body)
#   - Validate body with CreateOrderSchema
#   - Hash body: const hash = hashRequest(body)
#   - return withTx(async (client) => {
#       // Try to insert idempotency key
#       const inserted = await client.query(`
#         INSERT INTO idempotency_keys (scope, key, request_sha256, expires_at)
#         VALUES ($1, $2, $3, now() + interval '24 hours')
#         ON CONFLICT (scope, key) DO NOTHING
#         RETURNING key
#       `, [customerId, key, hash]);
#       
#       if (inserted.rowCount === 0) {
#         // Key already exists, fetch it
#         const existing = await client.query(`
#           SELECT request_sha256, response_status, response_body
#           FROM idempotency_keys
#           WHERE scope = $1 AND key = $2
#         `, [customerId, key]);
#         
#         const stored = existing.rows[0];
#         if (stored.request_sha256 !== hash) {
#           throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Request body changed');
#         }
#         
#         return {
#           status: stored.response_status,
#           body: stored.response_body
#         };
#       }
#       
#       // Create order
#       const order = await client.query(`
#         INSERT INTO orders (customer_id, restaurant_id, status, payment_status, total_amount_paise, delivery_lat, delivery_lng, items)
#         VALUES ($1, $2, 'PLACED', 'PENDING', $3, $4, $5, $6)
#         RETURNING *
#       `, [customerId, body.restaurant_id, Math.round(body.total * 100), body.delivery.lat, body.delivery.lng, JSON.stringify(body.items)]);
#       
#       // Create PENDING payment
#       await client.query(`
#         INSERT INTO payments (order_id, amount_paise, status)
#         VALUES ($1, $2, 'PENDING')
#       `, [order.rows[0].id, Math.round(body.total * 100)]);
#       
#       // Record event
#       await client.query(`
#         INSERT INTO order_events (order_id, status, actor_id)
#         VALUES ($1, 'PLACED', $2)
#       `, [order.rows[0].id, customerId]);
#       
#       const response = {
#         id: order.rows[0].id,
#         status: order.rows[0].status,
#         total: body.total
#       };
#       
#       // Store response
#       await client.query(`
#         UPDATE idempotency_keys
#         SET response_status = 201, response_body = $3
#         WHERE scope = $1 AND key = $2
#       `, [customerId, key, JSON.stringify(response)]);
#       
#       return {status: 201, body: response};
#     });

# 3. Create route
# src/api/routes/orders.ts
# - POST /api/orders (requireAuth, requireRole('customer'))
#   - Get Idempotency-Key header (required)
#   - Call createOrderIdempotent(req.user.sub, key, req.body)
#   - Return status and body from result

# 4. Write tests
# tests/orders.test.ts
# - Create customer
# - Send 10 parallel identical requests (same key, same body)
# - Assert: all return 201
# - Assert: all have same order_id
# - Assert: DB has exactly 1 order
# - Send request with same key but changed body → 409
```

**Check Before Committing:**
- 10 parallel identical requests create 1 order
- All 10 responses have same order ID
- Changed body under same key returns 409

**Explain Back:**
"The idempotency key's primary key acts as a distributed lock. The first request inserts the key and creates the order. Concurrent requests wait for the first transaction to commit. If the hash matches, they return the stored response (201 with order ID). If the hash differs, they return 409 to alert the client of potential data corruption."

**Commit:**
```bash
git add .
git commit -m "feat(orders): add idempotent order creation"
git switch main
git merge --no-ff feat/idempotent-orders
git push
```

---

### C08: Order State Machine (1.25 hours)

**Branch:** `feat/state-machine`

**Learn:** One table of legal moves is easier to defend than scattered ifs.

**Build Steps:**

```bash
# 1. Define state machine
# src/modules/orders/stateMachine.ts
# - Export ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]>
#   - PLACED: [ACCEPTED, CANCELLED]
#   - ACCEPTED: [READY, CANCELLED]
#   - READY: [PICKED_UP, CANCELLED]
#   - PICKED_UP: [DELIVERED]
#   - DELIVERED: []
#   - CANCELLED: []
# - Export validateTransition(from, to): throws if illegal

# 2. Update order service
# src/modules/orders/service.ts
# - Export transitionStatus(orderId, newStatus, actorId, actorRole, reason?)
#   - return withTx(async (client) => {
#       // Lock order
#       const order = await client.query(`
#         SELECT * FROM orders WHERE id = $1 FOR UPDATE
#       `, [orderId]);
#       
#       if (!order.rowCount) throw AppError(404, 'ORDER_NOT_FOUND', '...');
#       const current = order.rows[0];
#       
#       // Verify ownership/role
#       // - ACCEPTED: must be restaurant owner
#       // - PICKED_UP, DELIVERED: must be assigned rider
#       // - CANCELLED: customer (if PLACED) or admin (others)
#       
#       // Verify transition
#       validateTransition(current.status, newStatus);
#       
#       // Verify payment if needed
#       if (['ACCEPTED', 'READY'].includes(newStatus)) {
#         const payment = await client.query(`
#           SELECT status FROM payments WHERE order_id = $1
#         `, [orderId]);
#         if (payment.rows[0]?.status !== 'SUCCEEDED') {
#           throw AppError(409, 'PAYMENT_REQUIRED', 'Order must be paid');
#         }
#       }
#       
#       // Update order
#       await client.query(`
#         UPDATE orders SET status = $1, updated_at = now()
#         WHERE id = $2
#       `, [newStatus, orderId]);
#       
#       // Record event
#       await client.query(`
#         INSERT INTO order_events (order_id, status, actor_id, reason)
#         VALUES ($1, $2, $3, $4)
#       `, [orderId, newStatus, actorId, reason]);
#       
#       // If READY, insert outbox
#       if (newStatus === 'READY') {
#         await client.query(`
#           INSERT INTO dispatch_outbox (order_id)
#           VALUES ($1)
#         `, [orderId]);
#       }
#       
#       return {id: orderId, status: newStatus};
#     });

# 3. Create route
# src/api/routes/orders.ts
# - POST /api/orders/:id/status (requireAuth)
#   - Parse body: {status, reason?}
#   - Call transitionStatus(id, status, req.user.sub, req.user.role, reason)
#   - Return 200 {id, status}

# - GET /api/orders/:id (requireAuth)
#   - Verify ownership (customer, restaurant, assigned rider, or admin)
#   - Return order details

# 4. Write tests
# tests/stateMachine.test.ts
# - Create paid order (PLACED, payment SUCCEEDED)
# - Transition PLACED → ACCEPTED (restaurant) → success
# - Transition ACCEPTED → PICKED_UP (restaurant) → 409 (must go through READY)
# - Transition READY → DELIVERED (rider) → 409 (must go through PICKED_UP)
# - Try to accept unpaid order → 409
```

**Check Before Committing:**
- All legal transitions succeed with correct actor
- All illegal transitions return 409
- Unpaid order cannot be accepted (409)

**Explain Back:**
"The state machine enforces business rules: an order cannot skip states (e.g., ACCEPTED → DELIVERED bypassing READY and PICKED_UP). The `ALLOWED_TRANSITIONS` table is the single source of truth. Locking the order `FOR UPDATE` prevents race conditions where two actors try to transition simultaneously."

**Commit:**
```bash
git add .
git commit -m "feat(orders): add retrieval and state machine"
git switch main
git merge --no-ff feat/state-machine
git push
```

---

### C09: Signed Webhook Verification (1 hour)

**Branch:** `feat/webhook-verification`

**Learn:** HMAC and replay prevention ensure webhook authenticity.

**Build Steps:**

```bash
# 1. Create webhook verification utility
# src/modules/payments/webhook.ts
# - Import crypto (timingSafeEqual, createHmac)
# - Export verifyWebhookSignature(rawBody: Buffer, header: string, secret: string): boolean
#   - Parse header: "t=<timestamp>,v1=<hmac_hex>"
#   - Extract timestamp and signature
#   - Check freshness: |now - timestamp| <= 300 seconds
#   - Compute HMAC: createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest()
#   - Timing-safe compare: timingSafeEqual(computed, Buffer.from(signature, 'hex'))
#   - Return true if valid, false otherwise

# 2. Create webhook handler
# src/modules/payments/service.ts
# - Export processWebhook(rawBody: Buffer, signature: string)
#   - Verify signature (throw AppError(401, 'INVALID_SIGNATURE', '...') if fails)
#   - Parse body as JSON
#   - return withTx(async (client) => {
#       // Insert event_id (idempotency)
#       const inserted = await client.query(`
#         INSERT INTO payment_events (event_id, raw_payload)
#         VALUES ($1, $2)
#         ON CONFLICT (event_id) DO NOTHING
#         RETURNING event_id
#       `, [body.event_id, body]);
#       
#       if (!inserted.rowCount) {
#         throw AppError(409, 'DUPLICATE_EVENT', 'Webhook already processed');
#       }
#       
#       // Lock payment
#       const payment = await client.query(`
#         SELECT * FROM payments WHERE order_id = $1 FOR UPDATE
#       `, [body.order_id]);
#       
#       if (!payment.rowCount) throw AppError(422, 'PAYMENT_NOT_FOUND', '...');
#       const pmt = payment.rows[0];
#       
#       // Lock order
#       const order = await client.query(`
#         SELECT status FROM orders WHERE id = $1 FOR UPDATE
#       `, [body.order_id]);
#       
#       // Verify order not cancelled
#       if (order.rows[0].status === 'CANCELLED') {
#         throw AppError(422, 'ORDER_CANCELLED', 'Cannot process payment for cancelled order');
#       }
#       
#       // Verify amount
#       if (pmt.amount_paise !== body.amount_paise) {
#         throw AppError(422, 'AMOUNT_MISMATCH', 'Payment amount does not match');
#       }
#       
#       // Update payment
#       await client.query(`
#         UPDATE payments SET status = 'SUCCEEDED' WHERE id = $1
#       `, [pmt.id]);
#       
#       // Update order
#       await client.query(`
#         UPDATE orders SET payment_status = 'SUCCEEDED' WHERE id = $1
#       `, [body.order_id]);
#       
#       // Record event
#       await client.query(`
#         INSERT INTO order_events (order_id, status, actor_id)
#         VALUES ($1, 'PAYMENT_SUCCEEDED', NULL)
#       `, [body.order_id]);
#       
#       await client.query(`
#         UPDATE payment_events SET payment_id = $1 WHERE event_id = $2
#       `, [pmt.id, body.event_id]);
#     });

# 3. Create route
# src/api/routes/payments.ts
# - POST /api/payments/webhook (NO AUTH, special raw body middleware)
#   - Mount BEFORE express.json() middleware
#   - Use express.raw({type: '*/*'}) for this route only
#   - Get X-Signature header
#   - Call processWebhook(req.body, signature)
#   - Return 200

# 4. Update app.ts middleware order
# - Mount /api/payments/webhook route BEFORE express.json()
# - Then mount express.json()
# - Then mount other routes

# 5. Write tests
# tests/webhook.test.ts
# - Create order with PENDING payment
# - Compute valid signature
# - POST webhook with valid signature → 200
# - POST webhook with tampered body → 401
# - POST webhook with stale timestamp (> 5 min) → 401
# - POST webhook with same event_id twice → 409 on second
# - POST webhook with wrong amount → 422
```

**Check Before Committing:**
- Valid webhook signature returns 200 and updates payment
- Tampered signature returns 401
- Stale timestamp (> 5 min) returns 401
- Duplicate event_id returns 409
- Amount mismatch returns 422

**Explain Back:**
"HMAC signature proves the webhook came from the payment gateway (authenticity) and wasn't tampered with (integrity). The timestamp prevents replay attacks after the secret is rotated. Inserting the event_id with ON CONFLICT ensures duplicate webhooks are rejected atomically—if the insert fails, the entire transaction rolls back, leaving no trace."

**Commit:**
```bash
git add .
git commit -m "feat(payments): verify signed webhooks"
git switch main
git merge --no-ff feat/webhook-verification
git push
```

**🎯 Checkpoint: 27 Dec, 10 AM**
- C05-C09 complete: 9.25 hours elapsed
- Idempotent order creation working
- State machine enforced
- Payment webhooks verified

---

## Phase 3: Location and Dispatch (C10-C14)

### C10: Location Pings with Heartbeat (0.75 hours)

**Branch:** `feat/location-pings`

**Learn:** Why pings skip SQL to handle high write volume.

**Build Steps:**

```bash
# 1. Create rider location module
# src/modules/riders/location.ts
# - Export updateLocation(riderId, lat, lng, timestamp?)
#   - Validate coordinates: -90 <= lat <= 90, -180 <= lng <= 180
#   - const now = timestamp || Date.now()
#   - Execute Redis pipeline:
#     await redis.multi()
#       .geoadd('city:1:riders:geo', lng, lat, riderId)  // LONGITUDE FIRST
#       .set(`rider:${riderId}:heartbeat`, now, 'EX', 60)
#       .hset(`rider:${riderId}:location`, {lat, lng, ts: now})
#       .expire(`rider:${riderId}:location`, 90)
#       .exec()

# 2. Create route
# src/api/routes/riders.ts
# - POST /api/riders/:id/location (requireAuth, requireRole('rider'))
#   - Verify: req.params.id === req.user.sub (rider can only update own location)
#   - Parse body: {lat, lng, timestamp?} or {latitude, longitude, timestamp?}
#   - Call updateLocation(id, lat, lng, timestamp)
#   - Return 202 Accepted

# 3. Write tests
# tests/location.test.ts
# - Create rider
# - POST location → 202
# - Verify: GEOSEARCH finds rider
# - Verify: heartbeat key exists with TTL ~60s
# - Verify: location hash has correct data
# - Wait 61 seconds
# - Verify: heartbeat key gone
# - Verify: location hash still exists (90s TTL)
```

**Check Before Committing:**
- Location ping returns 202
- Rider appears in GEOSEARCH
- Heartbeat expires after 60 seconds
- Location expires after 90 seconds

**Explain Back:**
"Pings bypass SQL because 100 riders pinging every 5 seconds = 20 writes/second. Writing to PostgreSQL would create row churn and lock contention. Redis absorbs these writes easily. The separate heartbeat key (60s) is stricter than location (90s) because eligibility checks must be conservative, but ETA calculation can tolerate slightly stale data."

**Commit:**
```bash
git add .
git commit -m "feat(riders): ingest location with heartbeat"
git switch main
git merge --no-ff feat/location-pings
git push
```

---

### C11: Outbox Publisher (1 hour)

**Branch:** `feat/outbox-publisher`

**Learn:** The dual-write problem and why outbox pattern solves it.

**Build Steps:**

```bash
# 1. Setup BullMQ
# src/worker/queues.ts
# - Import BullMQ (Queue, Worker)
# - Export dispatchQueue = new Queue('dispatch', {connection: redis})
# - Export timeoutQueue = new Queue('timeout', {connection: redis})

# 2. Create outbox publisher
# src/worker/outbox.ts
# - Export startOutboxPublisher()
#   - setInterval(async () => {
#       const rows = await pool.query(`
#         SELECT id, order_id
#         FROM dispatch_outbox
#         WHERE published_at IS NULL
#         ORDER BY created_at
#         LIMIT 50
#         FOR UPDATE SKIP LOCKED
#       `);
#       
#       for (const row of rows.rows) {
#         await dispatchQueue.add(
#           'dispatch',
#           {order_id: row.order_id},
#           {jobId: `dispatch-${row.id}`}
#         );
#         
#         await pool.query(`
#           UPDATE dispatch_outbox
#           SET published_at = now()
#           WHERE id = $1
#         `, [row.id]);
#       }
#     }, 500);  // Every 500ms

# 3. Create dispatch job processor (stub)
# src/worker/dispatch.ts
# - Export startDispatchWorker()
#   - new Worker('dispatch', async (job) => {
#       console.log('Processing dispatch job:', job.data.order_id);
#       // Will implement in C12
#     }, {connection: redis});

# 4. Update worker entry point
# src/worker/index.ts
# - Import startOutboxPublisher, startDispatchWorker
# - Call both on startup
# - Remove old heartbeat interval

# 5. Write tests
# tests/outbox.test.ts
# - Create READY order (creates outbox row)
# - Stop worker
# - Wait 1 second
# - Verify: outbox row has published_at = NULL
# - Start worker
# - Wait 1 second
# - Verify: outbox row has published_at != NULL
# - Verify: BullMQ job exists with ID dispatch-{outbox.id}
```

**Check Before Committing:**
- Marking order READY creates outbox row
- Worker publishes outbox row to BullMQ within 1 second
- Job ID format: `dispatch-{outbox_id}`

**Explain Back:**
"You cannot atomically commit to PostgreSQL and Redis (BullMQ). If you update the order status and then call queue.add(), a crash between the two leaves the order stuck in READY. The outbox pattern writes the dispatch intent to PostgreSQL in the same transaction as the status change. The publisher polls the outbox and publishes jobs idempotently. Even if the worker crashes, the reconciler can republish unpublished rows."

**Commit:**
```bash
git add .
git commit -m "feat(dispatch): publish outbox to BullMQ"
git switch main
git merge --no-ff feat/outbox-publisher
git push
```

---

### C12: Atomic Offer Reservation (1.5 hours)

**Branch:** `feat/dispatch-core`

**Learn:** Row locks serialize concurrent dispatch attempts.

**Build Steps:**

```bash
# 1. Create dispatch service
# src/modules/dispatch/service.ts
# - Export findCandidates(orderLat, orderLng, radiusKm): Promise<string[]>
#   - const result = await redis.geosearch(
#       'city:1:riders:geo',
#       'FROMLONLAT', orderLng, orderLat,
#       'BYRADIUS', radiusKm, 'km',
#       'ASC'
#     );
#   - Filter: await redis.exists(`rider:${riderId}:heartbeat`) === 1
#   - Filter: await redis.exists(`dispatch:offered:${orderId}:${riderId}`) === 0
#   - Return rider IDs

# - Export tryReserveOffer(orderId, riderId): Promise<{success: boolean, offerId?: string}>
#   - return withTx(async (client) => {
#       // Lock order
#       const order = await client.query(`
#         SELECT status, payment_status FROM orders
#         WHERE id = $1
#         FOR UPDATE
#       `, [orderId]);
#       
#       if (!order.rowCount) return {success: false};
#       const o = order.rows[0];
#       
#       // Verify order state
#       if (o.status !== 'READY' || o.payment_status !== 'SUCCEEDED') {
#         return {success: false};
#       }
#       
#       // Check no existing assignment or pending offer
#       const busy = await client.query(`
#         SELECT 1 FROM assignments WHERE order_id = $1
#         UNION ALL
#         SELECT 1 FROM offers WHERE order_id = $1 AND status = 'PENDING'
#       `, [orderId]);
#       
#       if (busy.rowCount > 0) return {success: false};
#       
#       // Lock rider
#       const rider = await client.query(`
#         SELECT id, capacity, active_orders, reserved_offers, is_enabled
#         FROM riders
#         WHERE id = $1
#         FOR UPDATE
#       `, [riderId]);
#       
#       if (!rider.rowCount) return {success: false};
#       const r = rider.rows[0];
#       
#       // Check capacity
#       if (!r.is_enabled || r.active_orders + r.reserved_offers >= r.capacity) {
#         return {success: false};
#       }
#       
#       // Reserve offer
#       await client.query(`
#         UPDATE riders
#         SET reserved_offers = reserved_offers + 1
#         WHERE id = $1
#       `, [riderId]);
#       
#       // Create offer
#       const offer = await client.query(`
#         INSERT INTO offers (order_id, rider_id, status, expires_at)
#         VALUES ($1, $2, 'PENDING', clock_timestamp() + interval '30 seconds')
#         RETURNING id, expires_at
#       `, [orderId, riderId]);
#       
#       return {success: true, offerId: offer.rows[0].id};
#     });

# 2. Update dispatch worker
# src/worker/dispatch.ts
# - new Worker('dispatch', async (job) => {
#     const {order_id} = job.data;
#     
#     // Get order location
#     const order = await pool.query(`
#       SELECT restaurant_id FROM orders WHERE id = $1
#     `, [order_id]);
#     
#     const restaurant = await pool.query(`
#       SELECT lat, lng FROM restaurants WHERE id = $1
#     `, [order.rows[0].restaurant_id]);
#     
#     const {lat, lng} = restaurant.rows[0];
#     
#     // Find candidates
#     const candidates = await findCandidates(lat, lng, 5);
#     
#     // Try each candidate
#     for (const riderId of candidates) {
#       const result = await tryReserveOffer(order_id, riderId);
#       
#       if (result.success) {
#         // Add timeout job
#         await timeoutQueue.add(
#           'timeout',
#           {offer_id: result.offerId},
#           {
#             jobId: `timeout-${result.offerId}`,
#             delay: 30000  // 30 seconds
#           }
#         );
#         
#         // Mark as offered (prevent retry)
#         await redis.set(
#           `dispatch:offered:${order_id}:${riderId}`,
#           '1',
#           'EX', 86400  // 24 hours
#         );
#         
#         return;  // Success, stop trying
#       }
#     }
#     
#     // All candidates failed, leave order in READY
#     // Reconciler will retry
#   }, {connection: redis, concurrency: 10});

# 3. Write tests
# tests/dispatch.test.ts
# - Create 20 riders with capacity 2
# - Create 1 READY paid order
# - Trigger 20 parallel dispatch jobs (same order_id)
# - Wait for all jobs to complete
# - Verify: SELECT * FROM offers WHERE order_id = $1 AND status = 'PENDING'
#   - Exactly 1 row
# - Verify: timeout job exists with ID timeout-{offer_id}
```

**Check Before Committing:**
- 20 parallel dispatch jobs create exactly 1 pending offer
- Timeout job is scheduled for 30 seconds
- Second dispatch (after first succeeds) finds "busy" and skips

**Explain Back:**
"The order lock serializes all dispatch attempts. The first transaction locks the order, verifies no offer exists, locks the rider, checks capacity, increments reserved_offers, and inserts the offer. Concurrent attempts wait for the lock. When they acquire it, they see the offer already exists and return success:false. The partial unique index on offers(order_id WHERE status='PENDING') is the final guard: even if code has a bug, the database prevents duplicate offers."

**Commit:**
```bash
git add .
git commit -m "feat(dispatch): reserve offers atomically"
git switch main
git merge --no-ff feat/dispatch-core
git push
```

---

### C13: Accept, Decline, Timeout (1.5 hours)

**Branch:** `feat/offer-lifecycle`

**Learn:** clock_timestamp() under lock enforces expiry correctly.

**Build Steps:**

```bash
# 1. Update offers module
# src/modules/offers/service.ts
# - Export acceptOffer(offerId, riderId)
#   - return withTx(async (client) => {
#       // Get offer's order_id (no lock yet)
#       const offerRow = await client.query(`
#         SELECT order_id FROM offers WHERE id = $1
#       `, [offerId]);
#       
#       if (!offerRow.rowCount) throw AppError(404, 'OFFER_NOT_FOUND', '...');
#       const orderId = offerRow.rows[0].order_id;
#       
#       // Lock order
#       const order = await client.query(`
#         SELECT status FROM orders WHERE id = $1 FOR UPDATE
#       `, [orderId]);
#       
#       // Lock offer
#       const offer = await client.query(`
#         SELECT status, rider_id, expires_at
#         FROM offers
#         WHERE id = $1
#         FOR UPDATE
#       `, [offerId]);
#       
#       const o = offer.rows[0];
#       
#       // Lock rider
#       await client.query(`
#         SELECT 1 FROM riders WHERE id = $1 FOR UPDATE
#       `, [o.rider_id]);
#       
#       // Verify conditions
#       if (o.rider_id !== riderId) {
#         throw AppError(403, 'FORBIDDEN', 'Not your offer');
#       }
#       
#       if (o.status !== 'PENDING') {
#         throw AppError(409, 'OFFER_CLOSED', `Offer is ${o.status}`);
#       }
#       
#       if (order.rows[0].status !== 'READY') {
#         throw AppError(409, 'ORDER_NOT_READY', '...');
#       }
#       
#       // Check expiry with clock_timestamp()
#       const now = await client.query(`SELECT clock_timestamp() as now`);
#       if (now.rows[0].now >= o.expires_at) {
#         throw AppError(409, 'OFFER_EXPIRED', 'Offer has expired');
#       }
#       
#       // Accept offer
#       await client.query(`
#         UPDATE offers SET status = 'ACCEPTED' WHERE id = $1
#       `, [offerId]);
#       
#       // Move slot from reserved to active
#       await client.query(`
#         UPDATE riders
#         SET reserved_offers = reserved_offers - 1,
#             active_orders = active_orders + 1
#         WHERE id = $1
#       `, [o.rider_id]);
#       
#       // Create assignment
#       const assignment = await client.query(`
#         INSERT INTO assignments (order_id, rider_id, status)
#         VALUES ($1, $2, 'ACTIVE')
#         RETURNING id
#       `, [orderId, o.rider_id]);
#       
#       // Update order
#       await client.query(`
#         UPDATE orders SET assigned_rider_id = $1 WHERE id = $2
#       `, [o.rider_id, orderId]);
#       
#       return {assignment_id: assignment.rows[0].id, order_id: orderId};
#     });

# - Export declineOffer(offerId, riderId)
#   - Similar to accept, but set status = DECLINED
#   - Decrement reserved_offers
#   - Insert new outbox row for re-dispatch

# - Export expireOffer(offerId)
#   - Lock offer, verify PENDING and clock_timestamp() >= expires_at
#   - Set status = EXPIRED
#   - Decrement reserved_offers
#   - Insert outbox row

# 2. Create timeout worker
# src/worker/timeout.ts
# - new Worker('timeout', async (job) => {
#     const {offer_id} = job.data;
#     await expireOffer(offer_id);
#   }, {connection: redis});

# 3. Create reconciler
# src/worker/reconciler.ts
# - Export startReconciler()
#   - setInterval(async () => {
#       // Expire overdue offers
#       await pool.query(`
#         UPDATE offers
#         SET status = 'EXPIRED'
#         WHERE status = 'PENDING'
#           AND expires_at < clock_timestamp()
#       `);
#       
#       // Find unassigned READY orders
#       const stuck = await pool.query(`
#         SELECT o.id
#         FROM orders o
#         LEFT JOIN offers of ON of.order_id = o.id AND of.status = 'PENDING'
#         WHERE o.status = 'READY'
#           AND o.assigned_rider_id IS NULL
#           AND of.id IS NULL
#       `);
#       
#       // Re-queue
#       for (const row of stuck.rows) {
#         await pool.query(`
#           INSERT INTO dispatch_outbox (order_id)
#           VALUES ($1)
#           ON CONFLICT DO NOTHING
#         `, [row.id]);
#       }
#     }, 5000);  // Every 5 seconds

# 4. Update worker entry point
# src/worker/index.ts
# - Import startReconciler, timeout worker
# - Start all workers

# 5. Create routes
# src/api/routes/riders.ts
# - GET /api/riders/:id/offers (requireAuth, requireRole('rider'))
#   - Verify: req.params.id === req.user.sub
#   - Query: SELECT id as offer_id, order_id FROM offers
#            WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > clock_timestamp()
#   - Return: {offers: [{offer_id, order_id}]}

# - POST /api/riders/:id/offers/:offerId/accept
#   - Call acceptOffer(offerId, req.user.sub)
#   - Return 200 {assignment_id, order_id}

# - POST /api/riders/:id/offers/:offerId/decline
#   - Call declineOffer(offerId, req.user.sub)
#   - Return 200

# 6. Write tests
# tests/offerRace.test.ts
# - Create pending offer with 100ms expiry
# - Wait 90ms
# - Fire accept and timeout simultaneously
# - Exactly one succeeds
# - Offer has final status (ACCEPTED or EXPIRED)
# - Late accept returns 409
```

**Check Before Committing:**
- Accept vs timeout race has exactly one winner
- Late accept returns 409 OFFER_EXPIRED
- Flush Redis and restart worker: expired offers are cleaned up by reconciler

**Explain Back:**
"The race is decided by the offer row lock. Both accept and timeout lock order→offer→rider in that order. The first to acquire the locks evaluates clock_timestamp() under lock. If accept arrives first and timestamp is before expiry, it succeeds. The timeout arrives second, sees status=ACCEPTED, and exits. If timeout wins, it sets EXPIRED, and accept sees that status and returns 409. clock_timestamp() is critical because now() would be frozen at transaction BEGIN, incorrectly allowing an expired offer to be accepted."

**Commit:**
```bash
git add .
git commit -m "feat(offers): handle accept, decline and expiry"
git switch main
git merge --no-ff feat/offer-lifecycle
git push
```

---

### C14: Pickup, Delivery, Capacity Release (0.5 hours)

**Branch:** `feat/delivery`

**Learn:** Delivering twice must decrement capacity exactly once.

**Build Steps:**

```bash
# 1. Update order service
# src/modules/orders/service.ts
# - Update transitionStatus to handle DELIVERED
#   - After updating order status to DELIVERED:
#     
#     // Update assignment
#     const updated = await client.query(`
#       UPDATE assignments
#       SET status = 'COMPLETED'
#       WHERE order_id = $1 AND status = 'ACTIVE'
#     `, [orderId]);
#     
#     // Decrement capacity ONLY if assignment was updated
#     if (updated.rowCount > 0) {
#       await client.query(`
#         UPDATE riders
#         SET active_orders = active_orders - 1
#         WHERE id = (SELECT rider_id FROM assignments WHERE order_id = $1)
#       `, [orderId]);
#     }

# 2. Write tests
# tests/delivery.test.ts
# - Create order, assign to rider, mark PICKED_UP
# - Verify: rider.active_orders = 1
# - Mark DELIVERED
# - Verify: rider.active_orders = 0
# - Try to mark DELIVERED again (should fail transition validation)
# - Manually call delivery logic twice:
#   - Verify: rider.active_orders still 0 (not -1)
```

**Check Before Committing:**
- Delivering order decrements active_orders once
- Second delivery attempt doesn't decrement again

**Explain Back:**
"The UPDATE assignments WHERE status='ACTIVE' returns rowCount=1 on first delivery and rowCount=0 on second. We only decrement active_orders if rowCount > 0. This prevents double-decrement bugs that would violate the capacity invariant."

**Commit:**
```bash
git add .
git commit -m "feat(orders): pickup, delivery and release"
git switch main
git merge --no-ff feat/delivery
git push
```

**🎯 Checkpoint: 27 Dec, 2 PM**
- C10-C14 complete: 14.5 hours elapsed
- Dispatch core working
- Offer lifecycle complete
- Capacity accounting correct

---

## Phase 4: Proof, Tracking, Support (C15-C17)

### C15: Dispatch Simulator (1.25 hours)

**Branch:** `feat/simulator`

**Learn:** What the simulator proves and what it doesn't.

**Build Steps:**

```bash
# 1. Create simulator script
# scripts/simulator.ts
# - Accept CLI args: --riders, --orders, --duration
# - Use only public endpoints (seed, create, webhook, location, offers, accept, status)
# - Algorithm:
#   
#   1. Seed actors (100 riders, 10 restaurants, 10 customers)
#   2. Start location ping interval for each rider (every 5s)
#   3. Start offer polling interval for each rider (every 2s)
#      - Randomly ignore 30% of offers
#      - Accept remaining offers
#      - After accept: pick up (5-10s delay), deliver (10-20s delay)
#   4. Create orders over time (spread evenly over duration)
#   5. For each order:
#      - Create order (idempotent key)
#      - Simulate payment webhook (compute valid signature)
#      - Restaurant accepts
#      - Restaurant marks ready
#   6. Wait for duration
#   7. Stop intervals
#   8. Run invariant queries:
#      - SELECT order_id FROM assignments GROUP BY order_id HAVING count(*) > 1
#      - SELECT id FROM riders WHERE active_orders + reserved_offers > capacity
#   9. Report:
#      - Orders created
#      - Orders delivered
#      - p50 and p95 dispatch latency
#      - Duplicate assignments (must be 0)
#      - Capacity violations (must be 0)

# 2. Add script to package.json
# "simulator": "tsx scripts/simulator.ts"

# 3. Run simulator locally
npm run simulator -- --riders 100 --orders 300 --duration 120

# 4. Run simulator on deployment
# SSH or use deployment platform CLI
npm run simulator -- --riders 100 --orders 300 --duration 120 > simulator-output.txt

# 5. Commit output
git add simulator-output.txt
git commit -m "test: add dispatch simulator with evidence"

# 6. Run second scenario
npm run simulator -- --riders 100 --orders 200 --duration 120 > simulator-output-2.txt
git add simulator-output-2.txt
```

**Check Before Committing:**
- Simulator runs to completion
- Duplicate assignment query returns 0 rows
- Capacity violation query returns 0 rows
- Output includes p50 and p95 latencies
- Output includes commit hash and environment

**Explain Back:**
"The simulator proves that under realistic load (100 riders, 300 orders, concurrent requests), the dispatch algorithm and constraints maintain correctness: no duplicate assignments, no capacity violations. It does NOT prove the system handles 50,000 orders/day (that's extrapolation, not measurement). It tests correctness, not throughput."

**Commit:**
```bash
git add .
git commit -m "test: add dispatch simulator"
git switch main
git merge --no-ff feat/simulator
git push
```

---

### C16: Real-Time Tracking (1.25 hours)

**Branch:** `feat/tracking`

**Learn:** Pub/Sub is not durable; snapshot compensates.

**Build Steps:**

```bash
# 1. Create SSE handler
# src/modules/tracking/sse.ts
# - Export streamOrderUpdates(orderId, userId, role)
#   - Verify: user is participant (customer, restaurant, assigned rider, admin)
#   - Create Redis subscriber connection
#   - SUBSCRIBE order:{orderId}:events
#   - Set response headers:
#     - Content-Type: text/event-stream
#     - Cache-Control: no-cache
#     - Connection: keep-alive
#   - Send snapshot event:
#     - Query order, rider location, calculate ETA
#     - Write: event: snapshot\ndata: {json}\n\n
#   - Listen for Redis messages:
#     - On message: format as SSE event
#   - Setup keepalive timer (15s):
#     - Write: : keepalive\n\n
#   - On client disconnect:
#     - UNSUBSCRIBE
#     - Close Redis connection
#     - Clear timers

# 2. Create publisher
# src/modules/tracking/publisher.ts
# - Export publishOrderEvent(orderId, type, data)
#   - await redis.publish(
#       `order:${orderId}:events`,
#       JSON.stringify({type, data})
#     );

# 3. Create ETA calculator
# src/utils/haversine.ts
# - Export haversine(lat1, lng1, lat2, lng2): number (km)
#   - Standard Haversine formula

# src/modules/tracking/eta.ts
# - Export calculateETA(order, riderLocation)
#   - If !riderLocation or stale (ts > 90s ago): return null
#   - If status < PICKED_UP:
#     - leg1 = haversine(restaurant, rider)
#     - leg2 = haversine(rider, customer)
#     - return (leg1 + leg2) / 20 * 60  // minutes
#   - Else:
#     - dist = haversine(rider, customer)
#     - return dist / 20 * 60

# 4. Update status transitions
# src/modules/orders/service.ts
# - After order status update, publish event:
#   await publishOrderEvent(orderId, 'status', {status: newStatus, timestamp: Date.now()});

# 5. Update location pings
# src/modules/riders/location.ts
# - After updateLocation, if rider has assigned order:
#   - Get assigned order
#   - Calculate new ETA
#   - Publish location and ETA events

# 6. Create route
# src/api/routes/tracking.ts
# - GET /api/orders/:id/track (requireAuth)
#   - Call streamOrderUpdates(id, req.user.sub, req.user.role)

# 7. Write test (manual or curl)
curl -N -H "Authorization: Bearer <token>" \
  http://localhost:3000/api/orders/<id>/track

# Should see:
# event: snapshot
# data: {"status":"PICKED_UP","location":{...},"eta":{"minutes":12}}
#
# event: location
# data: {"lat":12.34,"lng":56.78}
#
# : keepalive
```

**Check Before Committing:**
- SSE connection sends snapshot immediately
- Rider location update triggers location and ETA events
- Keepalive sent every 15 seconds
- Reconnect gets fresh snapshot

**Explain Back:**
"Pub/Sub messages are fire-and-forget. If a client isn't connected when an event is published, that message is lost. The snapshot sent on every connection ensures the client always has current state. The keepalive prevents browsers from closing the connection due to inactivity (some proxies close silent streams after 60s)."

**Commit:**
```bash
git add .
git commit -m "feat(tracking): stream status, location and ETA"
git switch main
git merge --no-ff feat/tracking
git push
```

---

### C17: AI Support (1.75 hours)

**Branch:** `feat/support`

**Learn:** Grounding LLM responses in real data.

**Build Steps:**

```bash
# 1. Add config
# src/config.ts
# - OPENAI_API_KEY: z.string().optional()
# - LLM_MODEL: z.string().default('gpt-4')
# - LLM_TIMEOUT_MS: z.number().default(30000)

# 2. Create support tools
# src/modules/support/tools.ts
# - Export getOrderStatus(orderId)
#   - Query: SELECT status, payment_status, assigned_rider_id FROM orders WHERE id = $1
# - Export getOrderTimeline(orderId)
#   - Query: SELECT status, actor_id, reason, created_at FROM order_events WHERE order_id = $1 ORDER BY created_at
# - Export getLatestRiderLocation(orderId)
#   - Get order's assigned_rider_id
#   - HGETALL rider:{id}:location
#   - Check TTL, return null if stale
# - Export classifyDelay(orderId)
#   - Get order status, payment status, timestamps
#   - Return first match:
#     - PAYMENT_PENDING
#     - RIDER_NOT_ASSIGNED (READY > 2 min)
#     - RESTAURANT_PREPARATION_DELAY (ACCEPTED > 20 min)
#     - RIDER_LOCATION_STALE
#     - TRAVEL_ETA_EXCEEDED
#     - UNKNOWN

# 3. Create LLM service
# src/modules/support/service.ts
# - Export async answerQuestion(orderId, question, userId)
#   - Verify: user owns order
#   - If !config.OPENAI_API_KEY: return templateResponse(orderId)
#   - 
#   - Define tool schemas for OpenAI function calling
#   - const tools = [
#       {name: 'get_order_status', description: '...', parameters: {}},
#       {name: 'get_order_timeline', ...},
#       {name: 'get_latest_rider_location', ...},
#       {name: 'classify_delay', ...}
#     ];
#   - 
#   - Call OpenAI API with tools, max 3 rounds
#   - For each tool call:
#     - IGNORE order_id from LLM
#     - USE bound orderId parameter
#     - Execute tool function
#     - Return result to LLM
#   - 
#   - Get final answer from LLM
#   - const category = await classifyDelay(orderId)
#   - const evidence = [tool results used]
#   - 
#   - return {answer, category, evidence}

# - Export templateResponse(orderId)
#   - Execute all tools directly
#   - Format canned response:
#     "Your order is {status}. {delay_explanation}. Last rider location updated {time} ago."

# 4. Create ops endpoint
# src/api/routes/ops.ts
# - GET /api/ops/delays (requireAuth, requireRole('admin'))
#   - Query: SELECT o.id, o.status, o.created_at, classify_delay(o.id) as category
#            FROM orders o WHERE o.status NOT IN ('DELIVERED', 'CANCELLED')
#   - Return: {delays: [{order_id, status, category, created_at}]}

# 5. Create route
# src/api/routes/support.ts
# - POST /api/support/ask (requireAuth, requireRole('customer'))
#   - Parse body: {order_id, question}
#   - Call answerQuestion(order_id, question, req.user.sub)
#   - Return 200 {answer, category, evidence}

# 6. Write tests
# tests/support.test.ts
# - Create order for customer A
# - Ask question as customer A → 200 with answer
# - Ask about order as customer B → 404 (not your order)
# - Temporarily unset OPENAI_API_KEY
# - Ask question → 200 with template response
# - Restore OPENAI_API_KEY
```

**Check Before Committing:**
- Customer can ask about own order
- Another customer's order returns 404
- LLM unavailable → template response still works
- Answer contains only facts from database/Redis (no hallucination)

**Explain Back:**
"The LLM chooses tools and formats language, but code supplies every fact. The server binds the order_id from the request and ignores any ID the LLM supplies in tool calls. This prevents the LLM from accessing other customers' orders. If the LLM API is down, the template response executes all tools directly and returns a simple formatted answer, ensuring the support endpoint always works."

**Commit:**
```bash
git add .
git commit -m "feat(support): answer from server tools"
git switch main
git merge --no-ff feat/support
git push
```

**🎯 Checkpoint: 27 Dec, 6 PM**
- C15-C17 complete: 18.75 hours elapsed
- Simulator passes with 0 violations
- Real-time tracking works
- AI support answers correctly

---

## Phase 5: Hardening and Release (C18-C23)

### C18: Rate Limiting (0.5 hours)

**Branch:** `feat/rate-limiting`

**Learn:** Why Lua is atomic in Redis.

**Build Steps:**

```bash
# 1. Create Lua script
# src/redis/scripts/ratelimit.lua
# - See DESIGN.md section 11.1 for script

# 2. Create rate limit middleware
# src/api/middleware/ratelimit.ts
# - Load Lua script
# - Export rateLimit(scope: string, limitPerMinute: number)
#   - Return middleware that:
#     - Skip if req.path.includes('/eval') (exempt evaluator)
#     - const key = `ratelimit:${scope}:${req.user.sub}`
#     - const allowed = await redis.eval(script, 1, key, 60000, limitPerMinute, req.id)
#     - If !allowed:
#       - res.set('Retry-After', '60')
#       - throw AppError(429, 'RATE_LIMITED', 'Too many requests')

# 3. Add to routes
# src/api/app.ts
# - If config.RATE_LIMITING_ENABLED:
#   - Apply rateLimit('orders', 10) to POST /api/orders
#   - Apply rateLimit('location', 20) to POST /api/riders/:id/location

# 4. Add config
# src/config.ts
# - RATE_LIMITING_ENABLED: z.boolean().default(false)

# 5. Write tests
# tests/ratelimit.test.ts
# - Set RATE_LIMITING_ENABLED=true
# - Send 11 order requests in < 60s
# - 11th request → 429 with Retry-After header
# - Wait 60s
# - Send another request → 200
# - Run simulator with rate limiting enabled → passes
```

**Check Before Committing:**
- Burst of 11 requests → 11th returns 429
- Simulator still passes with rate limiting enabled
- Evaluator endpoints exempt from rate limiting

**Explain Back:**
"The Lua script runs atomically in Redis: remove expired entries, count current, add new entry if under limit. No race conditions because Redis executes Lua scripts as a single atomic operation. This is cheaper and more reliable than application-level distributed locks."

**Commit:**
```bash
git add .
git commit -m "feat(security): add rate limiting"
git switch main
git merge --no-ff feat/rate-limiting
git push
```

---

### C19-C20: Surge and Batching (Optional Bonuses)

**If time permits, implement following the design in DESIGN.md sections 11.2 and 11.3.**

**Surge: 1 hour**
- Behind `SURGE_ENABLED` flag
- Calculate zone surge ratio
- Adjust candidate scoring and radius
- Verify simulator passes with flag on/off

**Batching: 2.5 hours**
- Behind `BATCHING_ENABLED` flag
- Create route_stops table
- Modify dispatch to prefer batch candidates
- Ensure capacity checks unchanged
- Verify stop sequence correctness

---

### C21: Documentation (0.75 hours)

**Branch:** `docs/architecture`

**Build Steps:**

```bash
# 1. Create README.md
# - Project description
# - Features list
# - Setup instructions:
#   - Prerequisites (Node 20+, Postgres, Redis)
#   - Install dependencies
#   - Configure .env
#   - Run migrations
#   - Start API and worker
# - Live deployment URL
# - API documentation link (/docs)
# - Example curl journey (create → pay → track)
# - Feature flags
# - Simulator output (embedded or linked)
# - Limitations section

# 2. Create ARCHITECTURE.md
# - System overview diagram
# - Request flow for key operations:
#   - Order creation (idempotency)
#   - Dispatch (outbox → offer)
#   - Accept vs timeout race
# - Walkthrough questions:
#   Q: "Two jobs see the same order. What prevents duplicate offers?"
#   A: "Partial unique index offers_pending_unique on (order_id) WHERE status='PENDING'. First INSERT succeeds, second gets unique violation."
#   
#   Q: "Accept arrives as the offer times out. Who wins?"
#   A: "Both lock order→offer→rider. First to acquire locks evaluates clock_timestamp(). If accept wins and timestamp < expires_at, offer becomes ACCEPTED. If timeout wins and timestamp >= expires_at, offer becomes EXPIRED. Second sees status changed, returns 409."
#   
#   Q: "Redis restarts. How does dispatch recover?"
#   A: "Outbox pattern: dispatch intent is in PostgreSQL dispatch_outbox. Publisher re-publishes unpublished rows. Reconciler also scans for READY orders without pending offers and re-queues them."
#   
#   Q: "A webhook is replayed. What prevents duplicate processing?"
#   A: "event_id primary key on payment_events. Second INSERT returns ON CONFLICT DO NOTHING with rowCount=0. Transaction rolls back, returning 409."
#   
#   Q: "Support has no location. What happens?"
#   A: "get_latest_rider_location returns null. LLM uses this in answer: 'Rider location not available.' Template response also handles null location gracefully."
#   
#   Q: "Traffic grows 10x. What breaks first?"
#   A: "PostgreSQL connection pool exhaustion. Scale horizontally: more API instances, increase pool size, add read replicas for tracking queries."

# 3. Create AI_USAGE.md
# - List AI tools used (GitHub Copilot, ChatGPT, Claude, etc.)
# - What AI helped with:
#   - Boilerplate code generation
#   - SQL query optimization
#   - Test case ideas
# - What was manually written:
#   - Core concurrency logic
#   - Lock ordering decisions
#   - State machine rules
# - Declaration: AI was assistive, not autonomous

# 4. Update .gitignore
# - Ensure *.pdf in .gitignore
# - Verify planning PDFs not in git history:
#   git log --all --full-history -- "*.pdf"
#   # Should return nothing
```

**Check Before Committing:**
- Fresh clone: `git clone → npm install → migrate → dev` works
- README describes all setup steps
- ARCHITECTURE answers walkthrough questions
- No secrets in git history

**Commit:**
```bash
git add README.md ARCHITECTURE.md AI_USAGE.md
git commit -m "docs: add architecture and runbook"
git switch main
git merge --no-ff docs/architecture
git push
```

**🎯 Checkpoint: 27 Dec, 8 PM (Feature Freeze)**
- C18-C21 complete
- Documentation done
- Fix only blockers from here

---

### C22: Web Console (Optional, 1.5 hours)

**Only if time remains and core is solid.**

**Build Steps:**

```bash
# Create web/index.html
# - Single HTML page, vanilla JS
# - Forms for:
#   - Login
#   - Create order
#   - Track order (fetch-based SSE with Authorization header)
# - Display order status, location on simple map, ETA
# - Works in incognito mode

# Update app.ts
# - Serve static files: app.use(express.static('web'))
```

**Commit:**
```bash
git add web/
git commit -m "feat(web): add demo console"
git switch main
git merge --no-ff feat/web-console
git push
```

---

### C23: Release (1 hour)

**Branch:** `release/v1.0.0`

**Build Steps:**

```bash
# 1. Run release checklist
# - Public /docs loads in incognito: ✓
# - Public /health returns 200: ✓
# - Deployed worker expires offer after 30s (check logs): ✓
# - Simulator output committed: ✓
# - Git history has no secrets: ✓
# - ENABLE_EVAL_HOOKS=true only on contest deployment: ✓

# 2. Run smoke tests on deployment
curl https://tomato-live-api.onrender.com/health
curl https://tomato-live-api.onrender.com/ready
curl https://tomato-live-api.onrender.com/docs

# 3. Final simulator run on production
# Record commit hash and environment
npm run simulator -- --riders 100 --orders 300 --duration 120 | tee simulator-evidence.txt
# Add commit hash to file:
echo "Commit: $(git rev-parse HEAD)" >> simulator-evidence.txt
echo "Environment: Production (Render)" >> simulator-evidence.txt

git add simulator-evidence.txt
git commit -m "chore: add production simulator evidence"

# 4. Create git tag
git tag -a v1.0.0 -m "Release v1.0.0: Tomato Live dispatch system"
git push --tags

# 5. Fill submission form
# - GitHub repo URL
# - Live deployment URL
# - /docs URL
# - Simulator evidence (link to file in repo)
# - Features implemented (checklist)
# - Known limitations
# - Submit before 10 PM IST
```

**Commit:**
```bash
git add .
git commit -m "chore: release v1.0.0"
git switch main
git merge --no-ff release/v1.0.0
git push
```

---

## 5. Emergency Procedures

### Behind Schedule at 2 PM (after C13)

**Action:** Drop C22 (web console)

**Rationale:** Console is optional demo, not evaluated. API is what matters.

**New timeline:**
- 2-6 PM: C14-C18 (tracking, support, rate limiting)
- 6-8 PM: C21 (documentation)
- 8-10 PM: C23 (release and evidence)

### Behind Schedule at 6 PM (after C17)

**Action:** Drop C20 (batching)

**Rationale:** Batching is most complex bonus (2.5h). Rate limiting is simpler (0.5h) and still earns bonus points.

**New timeline:**
- 6-7 PM: C18 (rate limiting)
- 7-8 PM: C21 (documentation)
- 8-10 PM: C23 (release and evidence)

### Behind Schedule at 8 PM (after C18)

**Action:** Drop C19 (surge)

**Rationale:** Surge is 1h bonus. Documentation and release are mandatory.

**New timeline:**
- 8-9 PM: C21 (documentation)
- 9-10 PM: C23 (release and submission)

### Critical Bug Found After Feature Freeze

**Action:**
1. Assess severity: Does it violate a core invariant? (duplicates, capacity violations)
2. If YES: Fix immediately (1-2 file edit max)
3. If NO: Document as known limitation

**Do NOT:**
- Rewrite large sections of code
- Add new features to fix bugs
- Spend more than 30 minutes on a single bug

### Simulator Fails After C15

**Action:**
1. Check logs: What is the failure? (SQL error, timeout, assertion?)
2. If capacity violation: Review C12-C14 locks
3. If duplicate assignment: Review C13 unique index
4. Fix the specific issue, re-run simulator
5. If still failing after 2 attempts: Document failure and move on

**Rationale:** Simulator is proof, not requirement. If core logic is sound and tests pass, partial credit is better than missing submission.

---

## 6. Final Pre-Submission Checklist

**20 minutes before deadline:**

```bash
# 1. Verify deployment
curl https://<your-deployment>/health  # 200
curl https://<your-deployment>/ready   # 200
curl https://<your-deployment>/docs    # Renders UI

# 2. Verify repository
git log --oneline | head -20  # Clean commit history
git log --all -- .env  # Should be empty
git log --all -- "*.pdf"  # Should be empty

# 3. Verify files
ls -la | grep -E '(README|ARCHITECTURE|simulator.*\.txt)'  # Present

# 4. Verify config
# In deployment platform, check env vars:
# ENABLE_EVAL_HOOKS=true  # ONLY on contest deployment
# NODE_ENV=production

# 5. Final test
# Create order, send webhook, verify status change

# 6. Submit form
# - Repo URL
# - Deployment URL
# - /docs URL
# - Confirm all checkboxes
# - SUBMIT
```

---

**Document Control**
- **Purpose**: Executable plan for building Tomato Live in 26 hours
- **Usage**: Follow commit-by-commit, verify at each checkpoint
- **Maintenance**: Update estimates after each phase for future reference
