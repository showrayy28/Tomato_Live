# Tomato Live: Requirements Specification

**Version:** 2.0  
**Last Updated:** 27 December 2026  
**Status:** Final for Submission

## 1. Executive Summary

Tomato Live is a production-grade, single-city food delivery dispatch system that handles real-time order assignment, rider coordination, and live tracking. The system must guarantee zero duplicate assignments, maintain rider capacity constraints, and provide real-time customer tracking through Server-Sent Events.

**Core Business Invariants:**
- One order is never assigned to multiple riders simultaneously
- A rider never exceeds their configured capacity
- Payment verification prevents unauthorized state transitions
- Location staleness prevents rider selection after 60 seconds of silence

## 2. System Context

### 2.1 Actors

| Actor | Description | Primary Interactions |
|-------|-------------|---------------------|
| **Customer** | Places orders, pays, tracks delivery | Create orders, view status, receive real-time updates, ask support questions |
| **Restaurant** | Receives orders, prepares food | Accept paid orders, mark orders ready for pickup |
| **Rider** | Delivers orders | Send location pings, view/accept/decline offers, pick up and deliver orders |
| **Admin** | Operations oversight | Cancel orders with reasons, view surge metrics, monitor delays |
| **System (Worker)** | Background processor | Publish dispatch jobs, timeout expired offers, reconcile inconsistencies |
| **Payment Gateway** | External service | Send webhook notifications for payment status |
| **Evaluator** | Contest testing system | Seed test actors, trigger high-concurrency scenarios |

### 2.2 Integration Points

```
┌─────────────┐
│   Client    │
│ (Customer/  │
│ Restaurant/ │
│   Rider)    │
└──────┬──────┘
       │ HTTPS + JWT
       ▼
┌─────────────────────────────────┐
│      Express API Server         │
│  - REST endpoints               │
│  - SSE for tracking             │
│  - OpenAPI documentation        │
└────┬────────────────────┬───────┘
     │                    │
     │ SQL                │ Redis Protocol
     ▼                    ▼
┌─────────────┐    ┌──────────────┐
│ PostgreSQL  │    │    Redis     │
│  - Orders   │    │  - GEO data  │
│  - Riders   │    │  - Pub/Sub   │
│  - State    │    │  - BullMQ    │
└─────────────┘    └──────┬───────┘
                          │
                          │ Job Queue
                          ▼
                   ┌──────────────┐
                   │    Worker    │
                   │  - Dispatch  │
                   │  - Timeout   │
                   │  - Reconcile │
                   └──────────────┘
```

## 3. Functional Requirements

### 3.1 Mandatory Features (M1-M7)

#### M1: API Design and Authentication

**REQ-M1-001: Role-Based Access Control**
- System MUST support four roles: Customer, Restaurant, Rider, Admin
- System MUST issue JWT tokens with `{sub, role}` claims
- Tokens MUST expire after 2 hours
- Each endpoint MUST verify both role eligibility and resource ownership

**REQ-M1-002: Standardized Error Responses**
- All errors MUST follow format: `{error: {code, message, request_id, details}}`
- 401 for missing/invalid authentication
- 403 for insufficient authorization
- 404 for non-existent or unauthorized resources
- 409 for state conflicts
- 422 for business rule violations
- 429 for rate limit exceeded

**REQ-M1-003: API Documentation**
- System MUST expose interactive OpenAPI documentation at `/docs`
- Documentation MUST be accessible without authentication
- Each endpoint MUST document request/response schemas and error codes

**REQ-M1-004: Health Endpoints**
- `/health` MUST return 200 when server is running
- `/ready` MUST verify PostgreSQL and Redis connectivity before returning 200

#### M2: Order Management and State Machine

**REQ-M2-001: Idempotent Order Creation**
```
Endpoint: POST /api/orders
Headers: Idempotency-Key (required), Authorization
Body: {
  restaurant_id: string,
  total: number (rupees),
  items?: Array<{name, quantity, price}>,
  delivery: {lat: number, lng: number}
}
Response: 201 {id, status, total}
```
- System MUST accept either `restaurant_id`/`restaurantId` and `total`/`amount`
- System MUST hash request body (sorted keys) with SHA-256
- Identical requests (same key, same hash) MUST return the original order
- Changed body under same key MUST return 409
- System MUST create order, PENDING payment, and order_event in one transaction
- Idempotency keys MUST expire after 24 hours

**REQ-M2-002: State Transition Enforcement**
```
State Machine:
PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED
   ↓         ↓        ↓
   └─────────┴────────┴──→ CANCELLED
```

| Transition | Actor | Preconditions |
|-----------|-------|---------------|
| PLACED → ACCEPTED | Restaurant | payment_status = SUCCEEDED |
| ACCEPTED → READY | Restaurant | payment_status = SUCCEEDED |
| READY → PICKED_UP | Assigned Rider | Assignment exists |
| PICKED_UP → DELIVERED | Assigned Rider | Same rider |
| Any → CANCELLED | Customer (PLACED only), Admin (others) | Reason provided |

**REQ-M2-003: Order Retrieval**
```
Endpoint: GET /api/orders/:id
Response: {id, status, total, payment_status, assigned_rider_id?, created_at, updated_at}
```
- System MUST return 404 for orders not owned by the requesting actor

**REQ-M2-004: Status Update**
```
Endpoint: POST /api/orders/:id/status
Body: {status: OrderStatus, reason?: string}
Response: 200 {id, status}
Errors: 409 (illegal transition, unpaid)
```
- System MUST lock order FOR UPDATE before state check
- System MUST insert order_event record for audit trail
- READY transition MUST insert outbox row for dispatch

#### M3: Location Management

**REQ-M3-001: Rider Location Ping**
```
Endpoint: POST /api/riders/:id/location
Body: {lat, lng, timestamp?} or {latitude, longitude, timestamp?}
Response: 202 Accepted
```
- System MUST accept either `lat`/`lng` or `latitude`/`longitude`
- System MUST execute Redis pipeline atomically:
  - GEOADD to `city:1:riders:geo` (longitude first)
  - SET `rider:{id}:heartbeat` with 60-second TTL
  - HSET `rider:{id}:location` with 90-second TTL
- System MUST NOT write to PostgreSQL on each ping
- System MUST return 403 if rider ID doesn't match JWT subject

**REQ-M3-002: Heartbeat-Based Availability**
- Dispatch candidate search MUST exclude riders without valid heartbeat
- Heartbeat key absence means rider is offline
- System MUST check heartbeat immediately before attempting offer

#### M4: Dispatch and Assignment

**REQ-M4-001: Outbox Publisher**
- Worker MUST poll `dispatch_outbox` every 500ms
- SELECT MUST use `FOR UPDATE SKIP LOCKED LIMIT 50`
- Each row MUST become BullMQ job with ID `dispatch-{outbox_id}`
- System MUST set `published_at` after successful queue addition
- Duplicate publishing MUST be harmless (job ID deduplication)

**REQ-M4-002: Atomic Offer Creation**
```
Algorithm:
1. GEOSEARCH city:1:riders:geo BYRADIUS 5km ASC
2. Filter: heartbeat exists AND not previously offered this order
3. For each candidate:
   BEGIN TRANSACTION
     a. Lock order FOR UPDATE
     b. Verify: status=READY, payment_status=SUCCEEDED
     c. Verify: no assignment, no pending offers
     d. Lock rider FOR UPDATE
     e. Verify: is_enabled=true, active_orders + reserved_offers < capacity
     f. UPDATE riders SET reserved_offers = reserved_offers + 1
     g. INSERT INTO offers (order_id, rider_id, expires_at)
        VALUES ($1, $2, clock_timestamp() + interval '30 seconds')
   COMMIT
   h. Add BullMQ delayed job `timeout-{offer_id}` for 30 seconds
   i. BREAK on success
```
- System MUST use `clock_timestamp()` not `now()` for expiry (lock wait compensation)
- 20 parallel dispatch jobs MUST result in exactly 1 pending offer
- Failed capacity check MUST try next candidate
- All candidates exhausted MUST leave order in READY state

**REQ-M4-003: Offer Retrieval**
```
Endpoint: GET /api/riders/:id/offers
Response: {offers: Array<{offer_id, order_id}>}
```
- System MUST return only PENDING offers with `expires_at > clock_timestamp()`
- System MUST filter by rider_id from JWT

**REQ-M4-004: Offer Acceptance**
```
Endpoint: POST /api/riders/:id/offers/:offerId/accept
Response: 200 {assignment_id, order_id}
Errors: 409 (expired, already assigned)
```
```
Algorithm:
BEGIN TRANSACTION
  1. Lock order FOR UPDATE
  2. Lock offer FOR UPDATE
  3. Lock rider FOR UPDATE
  4. Verify: order.status = READY
  5. Verify: offer.status = PENDING
  6. Verify: clock_timestamp() < offer.expires_at
  7. UPDATE offers SET status = ACCEPTED
  8. UPDATE riders SET reserved_offers = reserved_offers - 1,
                       active_orders = active_orders + 1
  9. INSERT INTO assignments (order_id, rider_id)
  10. UPDATE orders SET assigned_rider_id = rider_id
COMMIT
```
- Race between accept and timeout MUST have exactly one winner
- Late accept (after expiry) MUST return 409

**REQ-M4-005: Offer Decline**
```
Endpoint: POST /api/riders/:id/offers/:offerId/decline
Response: 200
```
- System MUST set offer.status = DECLINED
- System MUST decrement reserved_offers
- System MUST insert new outbox row for re-dispatch

**REQ-M4-006: Offer Timeout**
```
Job: timeout-{offerId} delayed by 30 seconds
```
- System MUST lock offer, verify PENDING status
- System MUST verify `clock_timestamp() >= expires_at`
- If expired: set EXPIRED, decrement reserved_offers, queue re-dispatch
- If accepted already: no-op

**REQ-M4-007: Reconciliation**
- Worker MUST run reconciler every 5 seconds
- Expire offers: `UPDATE offers SET status='EXPIRED' WHERE status='PENDING' AND expires_at < clock_timestamp()`
- Re-queue unassigned READY orders: `SELECT id FROM orders WHERE status='READY' AND assigned_rider_id IS NULL`
- System MUST handle Redis job loss (crash/restart) through reconciliation

**REQ-M4-008: Capacity Accounting**
```
Endpoint: POST /api/orders/:id/status (PICKED_UP → DELIVERED)
```
```
Algorithm:
BEGIN TRANSACTION
  1. Lock order FOR UPDATE
  2. Lock assignment FOR UPDATE WHERE order_id = $1 AND status = ACTIVE
  3. Verify: order.status = PICKED_UP
  4. UPDATE orders SET status = DELIVERED
  5. UPDATE assignments SET status = COMPLETED WHERE (rowcount from step 2)
  6. If assignment updated: UPDATE riders SET active_orders = active_orders - 1
COMMIT
```
- Delivering twice MUST decrement capacity exactly once
- Cancelled orders MUST free reserved_offers or active_orders appropriately

#### M5: Real-Time Tracking

**REQ-M5-001: Server-Sent Events Stream**
```
Endpoint: GET /api/orders/:id/track
Headers: Authorization
Response: text/event-stream
```
- System MUST verify actor is participant (customer, restaurant, assigned rider)
- System MUST send snapshot event immediately with current state
- System MUST subscribe to `order:{id}:events` Redis channel
- System MUST send `: keepalive\n\n` every 15 seconds
- System MUST unsubscribe and close Redis connection on client disconnect

**REQ-M5-002: Event Types**
```
Snapshot: {type: 'snapshot', data: {status, payment_status, assigned_rider_id, location?, eta?}}
Status: {type: 'status', data: {status, timestamp}}
Location: {type: 'location', data: {lat, lng, timestamp}}
ETA: {type: 'eta', data: {minutes, is_approximate: true}}
```

**REQ-M5-003: ETA Calculation**
```
Formula: Haversine distance / 20 km/h
Before pickup: (restaurant → rider) + (rider → customer)
After pickup: (rider → customer)
No ETA: if rider location TTL expired
```
- System MUST label all ETAs as approximate
- System MUST recalculate ETA on each rider location update
- System MUST publish updated ETA to Redis Pub/Sub

#### M6: Payment Webhook Verification

**REQ-M6-001: Webhook Signature Verification**
```
Endpoint: POST /api/payments/webhook
Headers: X-Signature: t=<timestamp>,v1=<hmac_hex>
Body: Raw JSON bytes (not parsed yet)
Response: 200 (success), 401 (invalid signature), 409 (duplicate), 422 (amount mismatch)
```
```
Algorithm:
1. Parse header: extract timestamp t and signature v1
2. Verify: |current_time - t| <= 300 seconds
3. Compute: HMAC-SHA256(webhook_secret, "{t}.{raw_body_bytes}")
4. Compare: timing-safe equality check
5. If valid:
   BEGIN TRANSACTION
     a. INSERT INTO payment_events (event_id) ON CONFLICT DO NOTHING
     b. If conflict: ROLLBACK, return 409
     c. Lock payment FOR UPDATE
     d. Lock order FOR UPDATE
     e. Verify: order not CANCELLED, payment.amount_paise matches webhook
     f. UPDATE payments SET status = SUCCEEDED
     g. UPDATE orders SET payment_status = SUCCEEDED
     h. INSERT INTO order_events
   COMMIT
```
- Tampered signature MUST return 401
- Stale timestamp (> 5 min) MUST return 401
- Duplicate event_id MUST return 409 (idempotency)
- Amount mismatch MUST return 422

**REQ-M6-002: Amount Conversion**
- API accepts `total` in rupees (decimal)
- Database stores `amount_paise` as integer: `Math.round(total * 100)`
- Webhook verification MUST compare paise values

#### M7: AI-Powered Support

**REQ-M7-001: Support Query Endpoint**
```
Endpoint: POST /api/support/ask
Body: {order_id: string, question: string}
Response: {answer: string, category: DelayCategory, evidence: Array<string>}
```
- System MUST verify actor owns the order
- System MUST use LLM with function calling (if available)
- System MUST bind order_id server-side (ignore LLM-supplied IDs)
- System MUST limit to 3 tool call rounds with timeout
- System MUST fall back to template response if LLM unavailable

**REQ-M7-002: Support Tools**
```
1. get_order_status(order_id) → {status, payment_status, assigned_rider_id}
2. get_order_timeline(order_id) → Array<{status, timestamp, actor}>
3. get_latest_rider_location(order_id) → {lat, lng, timestamp} | null
4. classify_delay(order_id) → DelayCategory
```
- LLM MUST NOT see other customers' orders
- Tools MUST return only database/Redis facts
- Tools MUST NOT invent or hallucinate data

**REQ-M7-003: Delay Classification**
```
Categories (first match wins):
1. PAYMENT_PENDING: payment_status != SUCCEEDED
2. RIDER_NOT_ASSIGNED: status = READY for > 2 minutes
3. RESTAURANT_PREPARATION_DELAY: status = ACCEPTED for > 20 minutes
4. RIDER_LOCATION_STALE: assigned but location TTL expired
5. TRAVEL_ETA_EXCEEDED: (implementation-specific threshold)
6. UNKNOWN: default fallback
```

### 3.2 Good-to-Have Features (G1-G2)

#### G1: Race Condition Tests

**REQ-G1-001: Concurrent Idempotency Test**
- Test MUST send 10 parallel identical requests with same Idempotency-Key
- Assertion: Exactly 1 order created
- Assertion: All 10 responses have same order ID and 201 status

**REQ-G1-002: Concurrent Dispatch Test**
- Test MUST trigger 20 parallel dispatch jobs for same order
- Assertion: Exactly 1 PENDING offer created
- Assertion: Query `SELECT * FROM offers WHERE order_id = $1` returns 1 row

**REQ-G1-003: Accept vs Timeout Race Test**
- Test MUST trigger accept and timeout simultaneously at expiry boundary
- Assertion: Exactly one succeeds (ACCEPTED or EXPIRED, not both)
- Assertion: Rider capacity changes exactly once

**REQ-G1-004: Double Delivery Test**
- Test MUST call DELIVERED endpoint twice for same order
- Assertion: `riders.active_orders` decrements exactly once
- Assertion: Second call returns 409

#### G2: Dispatch Simulator

**REQ-G2-001: Simulator Scenarios**
```
Scenario 1: Evaluator Load
- 100 riders (capacity 2 each)
- 300 orders over 120 seconds
- Riders ping every 5 seconds
- Riders ignore 30% of offers randomly
- Riders pick up and deliver (trip time ~15-30s)

Scenario 2: Moderate Load
- 100 riders
- 200 orders over 120 seconds
- Same behavior as Scenario 1
```

**REQ-G2-002: Simulator Invariants**
```sql
-- Zero duplicate assignments
SELECT order_id FROM assignments
GROUP BY order_id HAVING count(*) > 1;
-- Must return 0 rows

-- Zero capacity violations
SELECT id FROM riders
WHERE active_orders + reserved_offers > capacity;
-- Must return 0 rows
```

**REQ-G2-003: Simulator Evidence**
- Simulator output MUST be committed to repository
- Output MUST include commit hash where it ran
- Output MUST include p50 and p95 assignment latency
- Output MUST state deployment environment (local/staging/production)

### 3.3 Bonus Features (Behind Feature Flags)

#### B1: Rate Limiting

**REQ-B1-001: Sliding Window Implementation**
```lua
-- Atomic Lua script in Redis
local now = redis.call('TIME')  -- [seconds, microseconds]
local window_ms = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local request_id = ARGV[3]

redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window_ms)
local count = redis.call('ZCARD', KEYS[1])
if count >= limit then
  return 0  -- Rate limited
end
redis.call('ZADD', KEYS[1], now, request_id)
redis.call('PEXPIRE', KEYS[1], window_ms)
return 1  -- Allowed
```

**REQ-B1-002: Rate Limit Configuration**
- Limits MUST be set above simulator rates (300 orders / 120s = 2.5/s)
- Example: 10 requests/second for order creation
- Evaluator hook endpoint MUST be exempt from rate limiting
- 429 response MUST include `Retry-After` header in seconds

#### B2: Surge-Aware Ranking

**REQ-B2-001: Surge Detection**
```
Zone: Grid cell ~1km x 1km (derived from lat/lng)
Surge Metric: waiting_orders / free_capacity
Free Capacity: SUM(capacity - active_orders - reserved_offers) for riders in zone
Surge Threshold: ratio > 1.5
```

**REQ-B2-002: Candidate Scoring**
```
Normal Mode:
  score = distance_km + 1.0 * (active_orders + reserved_offers)
  search_radius = 5 km

Surge Mode:
  score = distance_km + 0.3 * (active_orders + reserved_offers)
  search_radius = 8 km
```
- Lower penalty encourages distributing load to busy riders
- Wider radius finds more candidates
- Lowest score tried first (sort ascending)

**REQ-B2-003: Operations Visibility**
```
Endpoint: GET /api/ops/surge
Response: {zones: Array<{zone_id, waiting_orders, free_capacity, surge_ratio, in_surge}>}
```

#### B3: Two-Order Batching

**REQ-B3-001: Batch Eligibility**
```
Rider is eligible if:
  - active_orders = 1
  - Existing order status = ACCEPTED or READY (not picked up yet)
  - restaurant_distance(order1, order2) <= 1 km
  - delivery_distance(order1, order2) <= 2 km
```

**REQ-B3-002: Stop Sequence**
```
Table: route_stops (batch_id, order_id, kind, seq)
Kind: 'PICKUP' | 'DROP'
Sequence: Always [PICKUP, PICKUP, DROP, DROP]
```
- Batch assignment MUST create 4 route_stop rows
- Cancelled order MUST remove its 2 stops and renumber remaining

**REQ-B3-003: ETA with Batching**
```
Customer 2's ETA = time to (pickup1 → pickup2 → drop1 → drop2)
System MUST count stops before customer's drop in sequence
```

**REQ-B3-004: Route Visibility**
```
Endpoint: GET /api/riders/:id/route
Response: {stops: Array<{order_id, kind, seq, location, completed}>}
```

**REQ-B3-005: Capacity Invariant**
- Batching MUST NOT change capacity logic
- Maximum 2 orders per rider (capacity constraint unchanged)
- Simulator MUST pass with BATCHING_ENABLED=true

### 3.4 Optional Features

#### O1: Web Console

**REQ-O1-001: Demo Interface**
- Single HTML page with vanilla JS
- Fetch-based SSE (not EventSource, to send Authorization header)
- Full customer journey: create order → track → delivery
- Works in incognito mode (no localStorage auth persistence required)

**REQ-O1-002: Scope**
- Console is demo-only, not evaluated
- Build ONLY if time remains after C21 (documentation)

### 3.5 Evaluator Integration

**REQ-EVAL-001: Actor Seeding**
```
Endpoint: POST /api/eval/actors
Enabled: ENABLE_EVAL_HOOKS=true
Body: {
  customers: Array<{email, password, name}>,
  restaurants: Array<{email, password, name, lat, lng}>,
  riders: Array<{email, password, name, lat, lng, capacity}>
}
Response: {
  customers: Array<{id, email}>,
  restaurants: Array<{id, email}>,
  riders: Array<{id, email}>
}
```
- All actors MUST be created in one transaction
- Emails MUST be unique (conflict returns 409)
- Passwords MUST use ONE precomputed bcrypt hash (performance)
- Riders MUST be placed within 2km of `near` parameter
- Rider locations MUST be written to Redis GEO
- Rider heartbeats MUST be set with 60s TTL
- Rider capacity MUST be validated: 1 <= capacity <= 10
- Database schema MUST enforce: `capacity >= 1`
- Flag false MUST return 404

**REQ-EVAL-002: Idempotency**
- Calling seeding endpoint multiple times MUST succeed
- Existing actors MUST be returned (not recreated)

## 4. Non-Functional Requirements

### 4.1 Performance

**REQ-NFR-001: Throughput Target**
- System SHOULD handle 50,000 orders per day (design target)
- Peak: ~1 order/second sustained
- Claim ONLY measured results in documentation

**REQ-NFR-002: Latency Targets**
- P50 order creation: < 200ms
- P95 order creation: < 500ms
- P50 dispatch (offer creation): < 1s
- P95 dispatch: < 3s
- SSE event delivery: < 100ms from publish

**REQ-NFR-003: Location Ping Rate**
- System MUST handle 100 riders pinging every 5 seconds (20 req/s)
- Redis MUST absorb pings without SQL row churn

### 4.2 Availability and Reliability

**REQ-NFR-004: Worker Uptime**
- Deployment MUST use always-on worker (not free tier with sleep)
- Worker restart MUST NOT lose jobs (reconciler recovers)

**REQ-NFR-005: Database Durability**
- PostgreSQL instance MUST remain active through 31 January 2027
- Free tier databases expiring before this date are UNACCEPTABLE

**REQ-NFR-006: Redis Persistence**
- Redis MUST use `maxmemory-policy noeviction`
- BullMQ worker MUST set `maxRetriesPerRequest: null`

**REQ-NFR-007: Graceful Degradation**
- LLM unavailable: support falls back to template responses
- Redis unavailable: API returns 503 on /ready
- PostgreSQL unavailable: API returns 503 on /ready

### 4.3 Security

**REQ-NFR-008: Secrets Management**
- All secrets MUST come from environment variables
- `.env` file MUST be gitignored
- `.env.example` MUST NOT contain real secrets
- Planning PDFs MUST NOT be committed to public repository

**REQ-NFR-009: Logging Safety**
- Logs MUST NOT contain JWT tokens
- Logs MUST NOT contain webhook signatures
- Logs MUST NOT contain exact coordinates (round to 3 decimals)

**REQ-NFR-010: Input Validation**
- All request bodies MUST be validated with Zod schemas
- SQL queries MUST use parameterized queries (never string interpolation)
- Coordinates MUST be validated: -90 <= lat <= 90, -180 <= lng <= 180

**REQ-NFR-011: Rate Limiting (if implemented)**
- System MUST NOT block legitimate traffic
- Limits MUST be set above evaluator load
- Evaluator endpoints MUST be exempt

### 4.4 Observability

**REQ-NFR-012: Structured Logging**
- Use Pino for JSON logs
- Every request MUST have unique request_id
- Log levels: error (500s), warn (400s), info (success), debug (trace)

**REQ-NFR-013: Request Tracing**
- request_id MUST propagate through async boundaries
- Errors MUST include request_id in response body

**REQ-NFR-014: Operational Endpoints**
- GET `/api/ops/delays` - admin-only delay reasons
- GET `/api/ops/surge` - admin-only surge metrics (if B2 enabled)
- GET `/health` - simple liveness check
- GET `/ready` - dependency health check

### 4.5 Testability

**REQ-NFR-015: Test Environment**
- Tests MUST run against real PostgreSQL and Redis
- Tests MUST NOT use mocks for database layer
- Vitest + Supertest for integration tests

**REQ-NFR-016: Test Isolation**
- Each test suite MUST clean up its data
- Migrations MUST be idempotent

**REQ-NFR-017: Verification Before Commit**
- Every commit MUST pass its "Check" criteria
- Never commit failing features
- Run `git diff --staged` before every commit

## 5. Data Requirements

### 5.1 Database Schema

**REQ-DATA-001: Core Tables**
```sql
-- Users (customers, restaurants, riders, admins)
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Riders
CREATE TABLE riders (
  id UUID PRIMARY KEY REFERENCES users(id),
  capacity INT NOT NULL CHECK (capacity >= 1),
  active_orders INT DEFAULT 0 NOT NULL,
  reserved_offers INT DEFAULT 0 NOT NULL,
  is_enabled BOOLEAN DEFAULT true,
  CONSTRAINT capacity_check CHECK (active_orders + reserved_offers <= capacity)
);

-- Restaurants
CREATE TABLE restaurants (
  id UUID PRIMARY KEY REFERENCES users(id),
  lat DECIMAL(10, 8) NOT NULL,
  lng DECIMAL(11, 8) NOT NULL
);

-- Orders
CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES users(id),
  restaurant_id UUID NOT NULL REFERENCES restaurants(id),
  status TEXT NOT NULL CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status TEXT NOT NULL,
  total_amount_paise INT NOT NULL,
  items JSONB,
  delivery_lat DECIMAL(10, 8) NOT NULL,
  delivery_lng DECIMAL(11, 8) NOT NULL,
  assigned_rider_id UUID REFERENCES riders(id),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Payments
CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  amount_paise INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','SUCCEEDED','FAILED')),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Offers
CREATE TABLE offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  rider_id UUID NOT NULL REFERENCES riders(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING','ACCEPTED','DECLINED','EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE UNIQUE INDEX offers_pending_unique ON offers(order_id) WHERE status = 'PENDING';

-- Assignments
CREATE TABLE assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID UNIQUE NOT NULL REFERENCES orders(id),
  rider_id UUID NOT NULL REFERENCES riders(id),
  status TEXT DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED')),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Idempotency Keys
CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  response_status INT,
  response_body JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (scope, key)
);

-- Order Events
CREATE TABLE order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  status TEXT NOT NULL,
  actor_id UUID REFERENCES users(id),
  reason TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Payment Events
CREATE TABLE payment_events (
  event_id TEXT PRIMARY KEY,
  payment_id UUID REFERENCES payments(id),
  raw_payload JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Dispatch Outbox
CREATE TABLE dispatch_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_outbox_unpublished ON dispatch_outbox(created_at) WHERE published_at IS NULL;
```

**REQ-DATA-002: Bonus Tables (if features enabled)**
```sql
-- Route Stops (batching)
CREATE TABLE route_stops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL,
  order_id UUID NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('PICKUP','DROP')),
  seq INT NOT NULL,
  completed BOOLEAN DEFAULT false,
  UNIQUE(batch_id, order_id, kind)
);
```

### 5.2 Redis Data Structures

**REQ-DATA-003: Redis Keys**
```
Geospatial:
  city:1:riders:geo -> GEOADD (lng, lat, rider_id)

Heartbeats:
  rider:{id}:heartbeat -> SET (timestamp) EX 60

Latest Location:
  rider:{id}:location -> HASH {lat, lng, ts} EX 90

Pub/Sub:
  order:{id}:events -> PUBLISH {type, data}

Rate Limiting (if B1):
  ratelimit:{scope}:{user_id} -> ZSET (timestamp, request_id)

BullMQ:
  bull:dispatch:* -> BullMQ internal keys
  bull:timeout:* -> BullMQ internal keys
```

## 6. API Specification Summary

### 6.1 Authentication Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/auth/login | Public | Issue JWT token |

### 6.2 Order Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/orders | Customer | Create order (idempotent) |
| GET | /api/orders/:id | Participant | Get order details |
| POST | /api/orders/:id/status | Restaurant/Rider/Admin | Transition order state |
| GET | /api/orders/:id/track | Participant | SSE stream of updates |

### 6.3 Rider Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/riders/:id/location | Rider | Ping location + heartbeat |
| GET | /api/riders/:id/offers | Rider | List pending offers |
| POST | /api/riders/:id/offers/:offerId/accept | Rider | Accept offer |
| POST | /api/riders/:id/offers/:offerId/decline | Rider | Decline offer |
| GET | /api/riders/:id/route | Rider | Get batch route (if B3) |

### 6.4 Payment Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/payments/webhook | System | Verify and process payment |

### 6.5 Support Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/support/ask | Customer | Ask question about order |

### 6.6 Operations Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | /api/ops/delays | Admin | View delay classifications |
| GET | /api/ops/surge | Admin | View surge metrics (if B2) |

### 6.7 Evaluator Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/eval/actors | System | Seed test actors (flag-gated) |

### 6.8 System Endpoints

| Method | Path | Role | Description |
|--------|------|------|-------------|
| GET | /health | Public | Liveness check |
| GET | /ready | Public | Readiness check |
| GET | /docs | Public | OpenAPI documentation |

## 7. Constraints and Trade-offs

### 7.1 Acknowledged Limitations

1. **Single City**: No multi-city support (future work)
2. **Real Payment Provider**: Webhook simulation only
3. **ETA Accuracy**: Haversine + constant speed (no traffic, routing)
4. **Surge Zones**: Simple grid, not geographic boundaries
5. **Batching Complexity**: 2-order maximum (not N-way optimization)
6. **Redis Durability**: Pub/Sub messages not persisted
7. **LLM Dependency**: Graceful degradation to templates

### 7.2 Scaling Considerations

**Current Design Supports:**
- 100 concurrent riders
- 300 orders per 2 minutes
- Single PostgreSQL instance
- Single Redis instance
- Single worker process

**Future Scaling Needs:**
- Horizontal worker scaling (BullMQ supports multiple consumers)
- PostgreSQL read replicas for tracking queries
- Redis Cluster for geospatial sharding
- CDC-based outbox instead of polling

### 7.3 Cost vs. Benefit Decisions

| Decision | Rationale |
|----------|-----------|
| Raw SQL over ORM | Row locks and partial indexes need explicit control |
| Outbox pattern | Cannot atomically commit to PG + Redis |
| Reconciler | Redis job loss from crash must not block dispatch |
| `clock_timestamp()` | Lock wait time must not shorten offer duration |
| Template fallback | LLM unavailability must not break support |
| Free console last | API is evaluated, UI is demo-only |

## 8. Acceptance Criteria

### 8.1 Core System

- [ ] All M1-M7 endpoints implemented and documented in `/docs`
- [ ] Deployment publicly accessible at submitted URL
- [ ] `/health` and `/ready` return 200 in incognito browser
- [ ] Worker expires offer after exactly 30 seconds (observed live)

### 8.2 Concurrency Guarantees

- [ ] 10 parallel identical order requests → 1 order created
- [ ] 20 parallel dispatch jobs → 1 pending offer
- [ ] Accept vs timeout race → exactly 1 winner
- [ ] Double delivery → capacity decrements once

### 8.3 Security

- [ ] Forged webhook signature → 401
- [ ] Stale webhook (> 5 min) → 401
- [ ] Duplicate webhook event_id → 409
- [ ] Wrong role for endpoint → 403
- [ ] Another customer's order → 404

### 8.4 Simulator Evidence

- [ ] 100 riders, 300 orders, 120s run → 0 violations
- [ ] Query: duplicate assignments → 0 rows
- [ ] Query: capacity violations → 0 rows
- [ ] Simulator output committed with commit hash
- [ ] p50 and p95 latencies recorded

### 8.5 Repository Hygiene

- [ ] No secrets in git history
- [ ] No `.env` committed
- [ ] No planning PDFs committed
- [ ] README documents setup and live deployment
- [ ] `ENABLE_EVAL_HOOKS=true` only on contest deployment

### 8.6 Bonus (if implemented)

- [ ] Rate limiting: simulator passes with limits enabled
- [ ] Surge: invariants hold with flag on and off
- [ ] Batching: no rider above capacity, valid stop sequence

## 9. Out of Scope

The following are explicitly excluded from this release:

1. **Multi-city support**: Future federation design
2. **Real payment integration**: Stripe/Razorpay SDKs
3. **Mobile apps**: API-first, client-agnostic
4. **Admin dashboard**: Operations endpoints only
5. **Customer refunds**: Recorded but not processed
6. **Rider earnings**: Assignment tracking only
7. **Restaurant menu management**: Static fixtures
8. **Dynamic pricing**: Fixed `total` from customer
9. **Route optimization**: Simple batching heuristic
10. **Historical analytics**: Real-time only

## 10. Success Metrics

### 10.1 Functional Correctness (70 points)

- Dispatch concurrency: 20 points
- State machine + idempotency: 15 points
- Real-time tracking + ETA: 15 points
- API design + auth: 10 points
- Location store: 10 points
- Payment webhook: 10 points
- AI support: 10 points

### 10.2 Engineering Quality (10 points)

- Race condition tests
- Simulator with evidence
- Live deployment
- Documentation

### 10.3 Bonus Features (+30 points max)

- Any working bonus feature
- Must be behind feature flag
- Must not break core tests

**Total Possible: 110 points**

---

**Document Control**
- **Approval**: Required before C01 implementation
- **Changes**: Any REQ modification requires version bump
- **Traceability**: Each commit references REQ-* identifiers in tests
