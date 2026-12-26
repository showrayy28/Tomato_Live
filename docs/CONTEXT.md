# Tomato Live: Project Context

**Version:** 3.5  
**Last Updated:** 27 December 2026 (C18 Rate Limiting Complete + Eval Compat Merged)  
**Purpose:** Complete context and background for the Tomato Live delivery dispatch system

## 1. Project Purpose and Vision

### 1.1 Problem Statement

Food delivery platforms face a critical challenge: **assigning orders to riders in real-time while guaranteeing correctness under high concurrency**. The wrong design can lead to:

- **Duplicate assignments**: One order delivered by two riders (expensive refund)
- **Capacity violations**: Rider overloaded beyond physical capability
- **Race conditions**: Accept/timeout conflicts causing inconsistent state
- **Payment fraud**: Tampered or replayed webhooks changing order status
- **Poor experience**: Stale rider locations, wrong ETAs, unresponsive tracking

**Tomato Live solves these problems with a PostgreSQL + Redis architecture that uses:**
- Database constraints and row locks for correctness
- Redis GEO for sub-millisecond location queries
- Outbox pattern for reliable async dispatch
- Server-Sent Events for real-time customer tracking
- AI-powered support grounded in real data

### 1.2 Business Context

This is a **contest submission project** with the following constraints:

**Deadline:** 27 December 2026, 11:59 PM IST (target 10 PM)  
**Submission includes:**
- Public GitHub repository with clean commit history
- Live deployment (API + worker) accessible from browser
- Interactive `/docs` (OpenAPI/Swagger)
- Simulator evidence (committed output with p50/p95 latencies)
- README with setup instructions and architecture explanation

**Evaluation criteria:**
- **Correctness** (70 points): Concurrency guarantees, state machine, tracking
- **Engineering** (10 points): Tests, deployment, documentation
- **Bonus** (30 points): Rate limiting, surge, batching

**Key success metric:** Zero violations in simulator runs (100 riders, 300 orders, 2 minutes)

### 1.3 Scope Boundaries

**In Scope:**
- Single-city dispatch (city ID hardcoded)
- Order creation, state transitions, tracking
- Rider location pings, offer handling
- Payment webhook verification (simulated gateway)
- Real-time SSE tracking with ETA
- AI support with LLM tool calling
- Bonus: rate limiting, surge-aware dispatch, 2-order batching

**Out of Scope:**
- Multi-city federation (future work)
- Real payment provider integration (Stripe/Razorpay)
- Mobile apps (API-first design)
- Admin dashboard (ops endpoints only)
- Customer refunds (recorded but not processed)
- Route optimization beyond simple batching
- Historical analytics (real-time only)

## 2. Technical Context

### 2.1 Technology Stack Rationale

| Technology | Rationale |
|------------|-----------|
| **TypeScript** | Type safety reduces bugs; mandatory for Express + complex state machines |
| **Express 5** | Industry standard, mature ecosystem, good middleware support |
| **PostgreSQL 17** | ACID guarantees, row-level locks, partial indexes, CHECK constraints for invariants |
| **Redis 7** | Geospatial queries (GEOSEARCH), Pub/Sub, BullMQ queue storage, TTL-based expiry |
| **BullMQ** | Reliable job queue with delayed jobs, Redis-backed, battle-tested |
| **Zod** | Runtime validation matching TypeScript types, better errors than alternatives |
| **Vitest** | Fast test runner, ESM support, better DX than Jest for TS projects |
| **Pino** | High-performance JSON logging, low overhead |

**Why NOT Prisma?**
- Need explicit `FOR UPDATE` locks (Prisma abstracts too much)
- Need `clock_timestamp()` vs `now()` control
- Need partial unique indexes (`WHERE status = 'PENDING'`)
- Raw SQL is more audit-friendly for contest evaluation

**Why NOT NestJS/Fastify?**
- Time-boxed project (26 hours for core features)
- Express is simpler, less boilerplate
- Evaluators understand Express patterns

### 2.2 Architectural Patterns

**1. Outbox Pattern**
- **Problem**: Cannot atomically commit to PostgreSQL AND Redis (BullMQ)
- **Solution**: Write dispatch intent to `dispatch_outbox` table in same transaction as status change
- **Publisher**: Worker polls outbox every 500ms, publishes to BullMQ, marks `published_at`
- **Idempotency**: Job ID = `dispatch-{outbox_id}` deduplicates retries

**2. Idempotency Keys**
- **Problem**: Network retries can duplicate order creation
- **Solution**: Client sends `Idempotency-Key` header; server hashes request body
- **Mechanism**: Primary key insert on `(scope, key)` acts as distributed lock
- **Conflict handling**: Same hash → return stored response; different hash → 409

**3. Event Sourcing (Lite)**
- Every state transition writes to `order_events` table
- Provides audit trail for support and ops
- Enables timeline reconstruction (GET `/api/orders/:id/timeline`)

**4. Saga Pattern (Implicit)**
- Offer lifecycle: Create → (Accept | Decline | Timeout) → Update capacity
- Each step is atomic; rollback handled by explicit compensating transaction
- Example: Timeout decrements `reserved_offers` and queues re-dispatch

**5. CQRS (Soft Separation)**
- **Command side**: REST endpoints, transactions, consistency
- **Query side**: SSE streams, Redis Pub/Sub, eventual consistency for location updates
- Snapshot on SSE connect bridges the gap

### 2.3 Concurrency Control Strategy

**Three Layers of Defense:**

**Layer 1: Database Constraints** (Last line of defense)
```sql
-- Rider capacity
CHECK (active_orders + reserved_offers <= capacity)

-- One assignment per order
UNIQUE (order_id) ON assignments

-- One pending offer per order
UNIQUE INDEX ON offers(order_id) WHERE status = 'PENDING'
```

**Layer 2: Row Locks** (Serialization points)
```sql
-- Lock order before state check
SELECT * FROM orders WHERE id = $1 FOR UPDATE;

-- Lock in consistent order (deadlock prevention)
-- Always: order → offer → rider
```

**Layer 3: Application Logic** (Business rules)
```typescript
// Check transition legality
if (!ALLOWED_TRANSITIONS[currentStatus].includes(newStatus)) {
  throw new AppError(409, 'ILLEGAL_TRANSITION', '...');
}

// Check payment status
if (requiresPayment(newStatus) && payment.status !== 'SUCCEEDED') {
  throw new AppError(409, 'PAYMENT_REQUIRED', '...');
}
```

**Why This Order?**
1. Constraints catch bugs even if code is wrong
2. Locks prevent races at database level
3. Application logic provides clear error messages

### 2.4 Data Flow Philosophy

**Write Path: Consistency First**
- All writes go through PostgreSQL transactions
- Redis writes are **derived** from PostgreSQL state
- If Redis fails, reconciler can rebuild from PostgreSQL

**Read Path: Performance First**
- Location queries hit Redis only (no SQL JOIN on pings)
- Tracking uses Pub/Sub (fire-and-forget, no durability guarantee)
- Snapshot on reconnect compensates for lost Pub/Sub messages

**Critical Insight:**
- PostgreSQL is source of truth for **business state**
- Redis is cache for **ephemeral state** (location, online status)
- Mixing these concerns is the root of most bugs

## 3. Domain Context

### 3.1 Order Lifecycle

```
Customer Journey:
1. Browse menu (out of scope)
2. Create order → PLACED
3. Payment webhook arrives → payment_status = SUCCEEDED
4. Restaurant accepts → ACCEPTED
5. Restaurant marks ready → READY (triggers dispatch)
   
Dispatch Journey:
6. Worker finds riders within 5km
7. Nearest rider gets 30-second offer → PENDING
8. Rider accepts → offer ACCEPTED, assignment created
   (or times out → offer EXPIRED, re-dispatch)

Delivery Journey:
9. Rider arrives at restaurant → PICKED_UP
10. Rider arrives at customer → DELIVERED
11. Capacity freed, assignment COMPLETED

Cancellation Journey:
- Customer can cancel while PLACED
- Admin can cancel at any time (with reason)
- Cancelled order frees reserved_offers or active_orders
```

### 3.2 Rider States

```
Rider has two availability dimensions:

1. Physical Capacity (database)
   - capacity: 1 or 2 (configurable 1-10)
   - active_orders: orders currently held
   - reserved_offers: pending offers not yet accepted
   - Invariant: active_orders + reserved_offers <= capacity

2. Online Status (Redis)
   - Heartbeat key: rider:{id}:heartbeat (TTL 60s)
   - Location: rider:{id}:location (TTL 90s)
   - Rider is "online" if heartbeat exists
   - Rider is "eligible" if online AND capacity available

Why separate TTLs?
- Heartbeat (60s): Strict availability check
- Location (90s): Lenient for ETA calculation after last ping
```

### 3.3 Offer Lifecycle

```
State Machine:
PENDING → ACCEPTED (rider accepts before expiry)
PENDING → DECLINED (rider explicitly declines)
PENDING → EXPIRED (30 seconds pass with no response)

Race Condition at Expiry:
- Accept request arrives at T-5s (5s before expiry)
- Timeout job fires at T+1s (1s after expiry)
- Both lock the offer row (FOR UPDATE)
- clock_timestamp() evaluated under lock decides winner
- Loser sees status already changed, returns 409

Why clock_timestamp() not now()?
- now() is frozen at transaction BEGIN
- If Accept waits 25s for Timeout's lock, now() = BEGIN time
- clock_timestamp() reads wall clock, correctly enforcing expiry
```

### 3.4 Payment Flow

```
1. Order creation inserts PENDING payment record
2. Customer completes payment on gateway (out of scope)
3. Gateway sends webhook: POST /api/payments/webhook
   - Headers: X-Signature: t=<timestamp>,v1=<hmac>
   - Body: {event_id, order_id, amount, status}

4. Server verifies:
   a. Signature: HMAC-SHA256("{t}.{raw_bytes}", secret)
   b. Freshness: |now - t| <= 300 seconds
   c. Idempotency: INSERT event_id (conflict → 409)
   d. Amount: matches payment.amount_paise
   e. Order state: not CANCELLED

5. If all checks pass:
   - UPDATE payments SET status = SUCCEEDED
   - UPDATE orders SET payment_status = SUCCEEDED
   - Restaurant can now accept order

Security Properties:
- Authenticity: HMAC proves message from gateway
- Integrity: Tampered body changes HMAC
- Freshness: 5-minute window prevents replay after key rotation
- Idempotency: Duplicate event_id rolls back entire transaction
```

### 3.5 Dispatch Algorithm

```
Trigger: Order reaches READY status

Step 1: Outbox Write (synchronous)
  - Same transaction as status update
  - Guarantees: status persists ↔ dispatch job eventually runs

Step 2: Publish (asynchronous, 500ms poll)
  - Worker reads unpublished rows (FOR UPDATE SKIP LOCKED)
  - Adds BullMQ job with ID: dispatch-{outbox_id}
  - Marks published_at

Step 3: Find Candidates (dispatch job)
  - GEOSEARCH city:1:riders:geo BYRADIUS 5km ASC
  - Filter: heartbeat exists (online check)
  - Filter: not in dispatch:offered:{order_id}:{rider_id} (Redis SET)
  - Sort by distance ascending

Step 4: Try Candidates (sequential, first success wins)
  For each candidate:
    BEGIN TRANSACTION
      1. Lock order FOR UPDATE
      2. Verify: status = READY, payment_status = SUCCEEDED
      3. Verify: no assignment, no pending offers
      4. Lock rider FOR UPDATE
      5. Verify: is_enabled = true, capacity available
      6. reserved_offers += 1
      7. INSERT offers (expires_at = clock_timestamp() + 30s)
    COMMIT
    
    If success:
      - Add timeout job: timeout-{offer_id} (delayed 30s)
      - Mark dispatch:offered:{order_id}:{rider_id} (EX 24h)
      - BREAK
    
    If failed (capacity full):
      - Try next candidate
  
  If all candidates exhausted:
    - Leave order in READY state
    - Reconciler will retry after 5 seconds

Step 5: Timeout or Accept
  - Rider accepts: move slot from reserved to active
  - Timeout fires: decrement reserved, re-dispatch
```

### 3.6 Real-Time Tracking

```
Customer connects: GET /api/orders/:id/track

Server response:
1. Verify: customer owns order (or is restaurant/rider)
2. Set headers: Content-Type: text/event-stream
3. Create Redis subscriber (separate connection)
4. SUBSCRIBE order:{id}:events
5. Send snapshot event (current state from DB)
6. Stream events:
   - Redis messages → format as SSE
   - 15-second keepalive timer → send ": keepalive\n\n"
7. On client disconnect:
   - UNSUBSCRIBE
   - Close Redis connection

Event sources:
- Status change → PUBLISH {type: 'status', data: ...}
- Rider location ping → PUBLISH {type: 'location', ...} and {type: 'eta', ...}

ETA calculation:
- Before pickup: (restaurant→rider) + (rider→customer)
- After pickup: (rider→customer)
- Haversine distance / 20 km/h
- No ETA if rider location stale (TTL expired)

Why snapshot-first?
- Pub/Sub has no message history
- Client reconnect would miss earlier events
- Snapshot ensures client always has current state
```

## 4. Quality Attributes

### 4.1 Correctness (Primary)

**Invariants that MUST hold:**
1. `SELECT order_id FROM assignments GROUP BY order_id HAVING count(*) > 1` → 0 rows
2. `SELECT id FROM riders WHERE active_orders + reserved_offers > capacity` → 0 rows
3. 10 parallel identical order requests → 1 order created
4. Accept vs timeout race → exactly 1 winner
5. Double delivery → capacity decrements once

**Verification strategy:**
- Unit tests for state machine transitions
- Integration tests for race conditions
- Simulator runs with SQL queries post-execution
- Constraints enforce even if code has bugs

### 4.2 Performance (Secondary)

**Targets:**
- P50 order creation: < 200ms
- P95 order creation: < 500ms
- P50 dispatch: < 1s
- P95 dispatch: < 3s
- 100 riders pinging every 5s: 20 req/s sustained

**Not optimized:**
- Historical queries (out of scope)
- Complex analytics (use separate read replica in production)

### 4.3 Availability (Contest Context)

**Requirements:**
- API publicly accessible during evaluation (11:59 PM, 27 Dec)
- Worker continuously running (not free tier with sleep)
- Database persists past 31 January 2027

**Acceptable:**
- Single point of failure (no HA requirement)
- Manual restarts (no k8s orchestration)
- No load balancer (single instance)

**Degradation modes:**
- LLM unavailable → template responses
- Redis down → 503 on /ready
- PostgreSQL down → 503 on /ready

### 4.4 Security (Basic)

**Implemented (as of C18):**
- JWT authentication (`HS256`, 2h expiry, `{ sub, role }`) via `src/utils/jwt.ts`
- Role-based access control (`customer`, `restaurant`, `rider`, `admin`) via `authenticate` / `requireAuth` and `requireRole` in `src/api/middleware/auth.ts`
- Password hashing with `bcryptjs` (cost factor 10, 72-byte max) and canonical sorted-key SHA-256 `hashRequest` via `src/utils/crypto.ts`; `password_hash` never returned or logged
- Auth routes (`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`) in `src/api/routes/auth.ts` with Zod v4 validation and uniform error envelopes
- Evaluator actor seeding hook (`POST /api/eval/actors`) in `src/modules/eval/service.ts` + `src/api/routes/eval.ts`: flag-gated by strict `envBoolean` `ENABLE_EVAL_HOOKS` (`404` when disabled), atomic SQL upsert before Redis `GEOADD` (lng-first) + `EX 60` heartbeat + `EX 90` location hash, shared `ioredis` client in `src/redis/client.ts`
- Idempotent order creation (`POST /api/orders`), participant retrieval (`GET /api/orders/:id` returning `404` for unauthorized callers to prevent enumeration), and state machine transitions (`POST /api/orders/:id/status` under `FOR UPDATE` lock with `ALLOWED_TRANSITIONS`, payment check, `order_events` audit trail, and atomic `dispatch_outbox` insert on `READY`)
- Signed payment webhook verification (`POST /api/payments/webhook` via `express.raw` mounted before `express.json()`): HMAC-SHA256 on raw UTF-8 bytes, `crypto.timingSafeEqual`, 300s replay window, atomic `payment_events.event_id` dedup (`409`), lock order `orders -> payments`, rollback on `422` errors
- Hot-path rider GPS pings (`POST /api/riders/:id/location`) in `src/modules/riders/location.ts` + `src/api/routes/riders.ts`: rider role & self-ownership (`403`), zero Postgres writes, atomic Redis pipeline (`GEOADD` lng-first, `EX 60` heartbeat, `EX 90` location hash), returns `202`
- Outbox publisher & BullMQ queues (`src/worker/{queues,outbox,dispatch,index}.ts`): colon-free `dispatch-<id>`/`timeout-<id>` job IDs, 500ms `FOR UPDATE SKIP LOCKED` poller with overlap guard and rollback safety, graceful `SIGTERM`/`SIGINT` shutdown
- Atomic offer reservation (`src/modules/dispatch/service.ts` + `src/worker/dispatch.ts`): Redis `GEOSEARCH` (5 km, lng-first) + 60s heartbeat + 24h offered marker reset outside SQL tx; `orders -> riders` `FOR UPDATE` locking with `clock_timestamp() + interval '30 seconds'`, `23505`/`23514` guards, delayed `timeout-{offerId}` job scheduling after commit
- Audit Fix Pass (`fix/audit-c06-c12`): cross-platform migration runner entry check (`isDirectExecution`), shared `/ready` pool+redis, valid `render.yaml` (`tomato-redis` under `services:`), terminal `SUCCEEDED` payment guard (`409 ALREADY_PAID`), centralized `src/redis/keys.ts` (`rider:{id}:heartbeat` retained), 24h idempotency TTL expiry, `CANCELLED` offer/assignment/capacity release (`orders -> offers -> assignments -> riders`), uniform JSON 404 catch-all, prod-safe Pino JSON logging (no `req.query` values), `RUN_EMBEDDED_WORKER` + graceful API shutdown, ±24h location timestamp bounds, lock-free outbox enqueue, and `ALLOW_ADMIN_SELF_REGISTER` prod guard on `POST /api/auth/register`
- Offer lifecycle, timeout worker & reconciler (`src/modules/offers/service.ts`, `src/worker/timeout.ts`, `src/worker/reconciler.ts`, `src/api/routes/riders.ts`): verbatim `GET /api/riders/:id/offers` (`{ offers: [{ offer_id, order_id }] }`), `accept`/`decline` with strict lock order `orders -> offers -> riders` and wall-clock `clock_timestamp()` check, `reserved_offers -> active_orders` atomic slot move, `23505`/`23514` guards, BullMQ `timeout` consumer, and 5s reconciler expiring overdue offers via `expireOffer()` (no capacity leak) + recovering stuck `READY` orders without duplicate outbox spam
- Delivery completion & capacity release (`src/modules/orders/repository.ts`, `src/modules/orders/service.ts`): `PICKED_UP -> DELIVERED` locks `orders -> assignments -> riders`, conditionally marks `assignments.status = 'COMPLETED' WHERE status = 'ACTIVE'` (`boolean`), and decrements `riders.active_orders` strictly once (same guard applied to `CANCELLED`)
- Dispatch simulator (`scripts/simulator.ts`, `package.json` `"simulator"` script, `tests/simulator.test.ts`): strict TS CLI driving only public endpoints (`eval/actors`, `auth/login`, `riders/:id/location`, `orders`, signed `payments/webhook`, `orders/:id/status`, `riders/:id/offers`, `accept`), `p50`/`p95` dispatch latency percentiles, and SQL invariant checks (duplicate assignments + rider capacity) with honest `SKIPPED` state when DB unavailable
- Real-time SSE tracking & ETA (`src/utils/haversine.ts`, `src/modules/tracking/{eta,publisher,sse}.ts`, `src/api/routes/tracking.ts`): verbatim `GET /api/orders/:id/track` (`text/event-stream`), JSON `404` ownership check before headers, dedicated `createSubscriber()` subscribed before immediate `snapshot`, 15s `: keepalive`, Redis-only hot-path fan-out (`rider:{id}:active_orders`), 2-leg pre-pickup vs 1-leg post-pickup Haversine ETA (`is_approximate: true`, `null` when stale/missing/terminal)
- AI support assistant & ops delay view (`src/modules/support/{tools,service}.ts`, `src/api/routes/{support,ops}.ts`): verbatim `POST /api/support/ask` (5/5 evaluator endpoints live), `404` ownership check, server-bound `order_id` ignoring LLM-supplied arguments, native `fetch` OpenAI tool calling (max 3 rounds + timeout), deterministic template fallback, 6-category delay classifier, and admin-only `GET /api/ops/delays`; pre-deploy hardening (`npm start`/`start:worker`, `sslmode=require`, `render.yaml` runtime migrations, 10s shutdown safety timeout, refreshed `README.md`)
- Evaluator contract compatibility (`fix/eval-contract-compat`): count-mode `POST /api/eval/actors` returning JWT tokens + capacity (legacy arrays retained), nested `payment.succeeded`/`payment.failed` webhook shape + `PAYMENT_WEBHOOK_SECRET` (precedence over `WEBHOOK_SECRET`), and ₹0 free-tier `render.yaml` (`RUN_EMBEDDED_WORKER=true`)
- Redis Lua sliding-window rate limiting (`src/redis/scripts/ratelimit.lua`, `src/api/middleware/ratelimit.ts`): flag-gated by `RATE_LIMITING_ENABLED`, atomic server-`TIME` sorted-set window, exempts `/api/eval/*`, `/health`, `/ready`, `/docs`, `/api/payments/webhook`, simulator-safe limits (`orders` 120/min, `location` 120/min, `support` 30/min, `auth` 300/min), `429 RATE_LIMITED` + `Retry-After`, fail-open on Redis error; `trust proxy = 1`, `PG_POOL_MAX` (default 10 for Supabase Nano), provider-agnostic `LLM_BASE_URL`, and `render.yaml` pointing to external Supabase Postgres + Render free Redis (`RATE_LIMITING_ENABLED=true`)
- Uniform error handler (`src/errors.ts`) with strict TypeScript (zero `any`) and `ZodError.issues` support
- Secrets validated at startup from environment variables (`src/config.ts`)

**Planned (Deploy & Release):**
- Live Render deploy + real simulator evidence (`simulator-output.txt`), `ARCHITECTURE.md` / `AI_USAGE.md` (C21), and `v1.0.0` release tag (C23)

**NOT implemented (out of scope):**
- HTTPS termination (delegated to hosting platform)
- CORS (assume same-origin or platform handles)
- SQL injection protection via ORM (using raw pg with params)

### 4.5 Maintainability

**Code organization:**
- Layered architecture: routes → services → repositories
- Dependency injection (constructor params, not singletons)
- Clear module boundaries (orders, riders, payments, dispatch)
- TypeScript for type safety and documentation

**Documentation:**
- Inline comments for non-obvious logic (especially locks)
- README for setup and deployment
- ARCHITECTURE.md for walkthrough questions
- This CONTEXT.md for future maintainers

**Testing:**
- Integration tests over unit tests (more valuable for contest)
- Simulator as executable specification
- Race condition tests as regression suite

## 5. Constraints and Trade-offs

### 5.1 Time Constraints

**Available time:** ~26 hours for core features (C01 to C15)

**Implications:**
- No fancy UI (API-first, optional console last)
- No sophisticated observability (Pino logs, no metrics dashboard)
- No exhaustive unit tests (focus on integration and simulator)
- Monorepo over microservices (less deployment complexity)

**Mitigation:**
- Clear commit plan (C01 to C23 in PLAN.md)
- Feature freeze at 8 PM (27 Dec)
- Drop bonuses if behind schedule

### 5.2 Single-City Limitation

**Current:** `city:1:riders:geo` hardcoded

**Implications:**
- Cannot scale horizontally by city
- All riders in one Redis geospatial index

**Future design:**
- City ID as parameter, sharded Redis keys
- Separate databases per city (federation)
- Dispatch worker per city

**Why acceptable now:**
- Contest scope is proof-of-concept
- Multi-city is explicit "out of scope" in requirements

### 5.3 Simplified ETA

**Current:** Haversine distance / 20 km/h

**Limitations:**
- No traffic awareness
- No road routing (straight-line distance)
- Constant speed assumption
- Labeled "approximate" in response

**Future design:**
- Google Maps Directions API integration
- Historical traffic patterns
- Rider speed profile (actual vs assumed)

**Why acceptable now:**
- Real routing API costs money + API quota
- Contest evaluates dispatch correctness, not ETA accuracy

### 5.4 Payment Simulation

**Current:** Webhook signature verification, no real gateway

**Limitations:**
- No actual Stripe/Razorpay integration
- No refund processing (just recorded)
- Webhook URL not registered with real gateway

**Future design:**
- Stripe Checkout Session for customer flow
- Webhook endpoint registered with Stripe
- Refund API calls for cancellations

**Why acceptable now:**
- Contest brief explicitly uses simulated payments
- Security properties (HMAC, replay prevention) still demonstrated

### 5.5 Pub/Sub Non-Durability

**Current:** Redis Pub/Sub for SSE events

**Risk:** Messages lost if no subscriber connected

**Mitigation:** Snapshot on SSE connect

**Future design:**
- Redis Streams (persistent, replayable)
- Event log in PostgreSQL
- GraphQL subscriptions over WebSocket

**Why acceptable now:**
- Customer sees snapshot immediately
- Event loss only affects live updates (not critical state)
- Simple implementation for contest timeline

## 6. Known Issues and Future Work

### 6.1 Known Limitations

1. **No Multi-City Support**
   - Hardcoded `city:1`
   - Future: city parameter, sharded Redis

2. **No Rider Earnings Calculation**
   - Assignments tracked but not monetized
   - Future: earnings table, payout API

3. **No Customer Refunds**
   - Cancellation recorded but not processed
   - Future: payment gateway refund API

4. **Simplified Batching**
   - Max 2 orders, simple heuristic
   - Future: N-way batching, route optimization (TSP)

5. **No Historical Analytics**
   - Real-time only
   - Future: data warehouse, BI dashboards

### 6.2 Potential Enhancements

**High Priority (Post-Contest):**
- Horizontal scaling: multi-instance API + worker
- Database read replicas for tracking queries
- Redis Cluster for geospatial sharding
- Prometheus metrics + Grafana dashboards
- Structured logging to ElasticSearch

**Medium Priority:**
- GraphQL API for flexible client queries
- Mobile app SDKs (iOS, Android)
- Admin dashboard (React SPA)
- Customer refund workflow
- Rider earnings reports

**Low Priority:**
- Multi-language support (i18n)
- Voice notifications (Twilio)
- In-app chat (customer ↔ rider)
- Scheduled orders (future delivery time)
- Dynamic pricing (time-of-day surge)

### 6.3 Technical Debt Acknowledged

1. **Raw SQL Migration Runner**
   - Works for contest, not production-grade
   - Replace with: Flyway, Liquibase, or Prisma Migrate

2. **No Circuit Breaker for LLM**
   - Direct API calls without retry/backoff
   - Replace with: Polly, circuit-breaker pattern

3. **No Request Deduplication for Pings**
   - Riders can spam location endpoint
   - Add: rate limiting on ping endpoint

4. **No Webhook Replay Buffer**
   - 5-minute window may be too short
   - Add: longer replay window + nonce

5. **No Connection Pool Monitoring**
   - pg pool size hardcoded
   - Add: metrics, auto-scaling

## 7. Learning Objectives

This project demonstrates:

**Concurrency Control:**
- Row-level locks vs application locks
- Optimistic vs pessimistic locking
- Deadlock prevention through lock ordering
- CHECK constraints as last-line defense

**Distributed Systems:**
- Outbox pattern for dual-write problem
- Idempotency for at-least-once delivery
- CAP theorem (choosing CP over AP)
- Eventual consistency in location updates

**Real-Time Systems:**
- Server-Sent Events vs WebSockets
- Redis Pub/Sub limitations and trade-offs
- Snapshot + stream pattern for reconnects
- Keepalive for connection liveness

**Domain Modeling:**
- State machines for order lifecycle
- Event sourcing for audit trails
- Saga pattern for multi-step workflows
- CQRS for read/write separation

**Production Readiness:**
- Health checks (liveness vs readiness)
- Structured logging for observability
- Graceful degradation (LLM fallback)
- Feature flags for safe rollout

## 8. Glossary

**Actor:** User in the system (customer, restaurant, rider, admin)

**Assignment:** Record linking an order to a rider (created when offer accepted)

**Batch:** Two orders assigned to one rider (bonus feature B3)

**Capacity:** Number of simultaneous orders a rider can handle (1-10, typically 2)

**Dispatch:** Process of finding and offering an order to a rider

**ETA:** Estimated Time of Arrival (calculated from Haversine distance)

**Haversine:** Formula for distance between two lat/lng points on a sphere

**Heartbeat:** Redis key with 60s TTL proving rider is online

**Idempotency:** Property that duplicate requests produce same result

**Offer:** 30-second window for rider to accept an order

**Outbox:** Database table recording dispatch jobs to be published

**Reconciler:** Worker process that recovers from crashes and inconsistencies

**SSE:** Server-Sent Events, HTTP-based one-way streaming protocol

**Surge:** High demand period with more orders than available riders

**Zone:** Geographic grid cell (~1km) for surge calculation

---

**Document Control**
- **Audience**: Developers, evaluators, future maintainers
- **Purpose**: Shared understanding of project goals, constraints, and design philosophy
- **Maintenance**: Update when architectural decisions change
