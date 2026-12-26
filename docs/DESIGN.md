# Tomato Live: Technical Design Document

**Version:** 2.0  
**Last Updated:** 27 December 2026  
**Status:** Final Design

## 1. Architecture Overview

### 1.1 System Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         Client Layer                            │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐       │
│  │Customer  │  │Restaurant│  │  Rider   │  │  Admin   │       │
│  │  App     │  │   App    │  │   App    │  │ Console  │       │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘       │
└───────┼─────────────┼─────────────┼─────────────┼──────────────┘
        │             │             │             │
        │  HTTPS + JWT (Authorization header)    │
        └─────────────┴─────────────┴─────────────┘
                              │
        ┌─────────────────────▼─────────────────────┐
        │          API Gateway Layer                │
        │  ┌─────────────────────────────────┐     │
        │  │  Express 5.0 Middleware Stack   │     │
        │  │  - Request ID Generation        │     │
        │  │  - Logging (Pino)               │     │
        │  │  - JWT Authentication           │     │
        │  │  - Role Authorization           │     │
        │  │  - Input Validation (Zod)       │     │
        │  │  - Rate Limiting (optional)     │     │
        │  │  - Error Handling               │     │
        │  └─────────────────────────────────┘     │
        └───────┬───────────────────────────────────┘
                │
    ┌───────────┴─────────────────┐
    │                             │
    ▼                             ▼
┌─────────────────┐     ┌──────────────────┐
│  REST Endpoints │     │   SSE Streaming  │
│                 │     │   (Tracking)     │
│ /api/orders     │     │                  │
│ /api/riders     │     │  ┌────────────┐  │
│ /api/payments   │     │  │ Redis      │  │
│ /api/support    │     │  │ Pub/Sub    │  │
│ /api/eval       │     │  └────────────┘  │
└────────┬────────┘     └──────────────────┘
         │
         ▼
┌──────────────────────────────────────────┐
│         Business Logic Layer             │
│  ┌────────────────────────────────────┐  │
│  │  Modules (Domain Services)         │  │
│  │  - Orders (state machine)          │  │
│  │  - Riders (location, offers)       │  │
│  │  - Payments (webhook verification) │  │
│  │  - Support (LLM integration)       │  │
│  │  - Dispatch (candidate search)     │  │
│  └────────────────────────────────────┘  │
└──────┬───────────────────────────────────┘
       │
       │ Transaction Boundary
       ▼
┌─────────────────────────────────────────────────┐
│            Persistence Layer                    │
│                                                 │
│  ┌──────────────────┐    ┌─────────────────┐   │
│  │   PostgreSQL 17  │    │    Redis 7      │   │
│  │                  │    │                 │   │
│  │ Tables:          │    │ Keys:           │   │
│  │ - users          │    │ - geo           │   │
│  │ - orders         │    │ - heartbeat     │   │
│  │ - riders         │    │ - location      │   │
│  │ - offers         │    │ - pubsub        │   │
│  │ - assignments    │    │ - ratelimit     │   │
│  │ - payments       │    │                 │   │
│  │ - outbox         │    │ BullMQ queues:  │   │
│  │ - events         │    │ - dispatch      │   │
│  │                  │    │ - timeout       │   │
│  └────────┬─────────┘    └────────┬────────┘   │
└───────────┼──────────────────────┼─────────────┘
            │                      │
            └──────────┬───────────┘
                       │
            ┌──────────▼──────────┐
            │   Worker Process    │
            │                     │
            │  ┌───────────────┐  │
            │  │ Outbox        │  │
            │  │ Publisher     │  │
            │  │ (500ms poll)  │  │
            │  └───────────────┘  │
            │                     │
            │  ┌───────────────┐  │
            │  │ Dispatch      │  │
            │  │ Processor     │  │
            │  │ (BullMQ)      │  │
            │  └───────────────┘  │
            │                     │
            │  ┌───────────────┐  │
            │  │ Timeout       │  │
            │  │ Handler       │  │
            │  │ (delayed)     │  │
            │  └───────────────┘  │
            │                     │
            │  ┌───────────────┐  │
            │  │ Reconciler    │  │
            │  │ (5s interval) │  │
            │  └───────────────┘  │
            └─────────────────────┘
```

### 1.2 Deployment Architecture

```
┌────────────────────────────────────────────────────────┐
│                   Deployment Platform                  │
│          (Render / Railway / Fly.io / AWS)             │
│                                                        │
│  ┌──────────────────────┐    ┌────────────────────┐   │
│  │   Web Service        │    │  Worker Service    │   │
│  │   (API Server)       │    │  (Background)      │   │
│  │                      │    │                    │   │
│  │  node dist/api/      │    │  node dist/worker/ │   │
│  │  server.js           │    │  index.js          │   │
│  │                      │    │                    │   │
│  │  Concurrency: 1-4    │    │  Concurrency: 1    │   │
│  │  Port: 3000          │    │  Always-on         │   │
│  │  Health: /ready      │    │                    │   │
│  └──────────┬───────────┘    └──────────┬─────────┘   │
│             │                           │             │
│             └────────────┬──────────────┘             │
│                          │                            │
│                    Both connect to                    │
│                          │                            │
│       ┌──────────────────┴──────────────────┐         │
│       │                                     │         │
│       ▼                                     ▼         │
│  ┌─────────────────┐              ┌──────────────┐   │
│  │  PostgreSQL     │              │   Redis      │   │
│  │  (Managed)      │              │  (Managed)   │   │
│  │                 │              │              │   │
│  │  - Persistent   │              │  - Volatile  │   │
│  │  - Backups      │              │  - noevict   │   │
│  │  - Expires      │              │  - Pub/Sub   │   │
│  │    after 31 Jan │              │              │   │
│  └─────────────────┘              └──────────────┘   │
└────────────────────────────────────────────────────────┘
```

**Critical Deployment Requirements:**
1. Worker MUST be always-on (not free tier with sleep)
2. Database MUST persist past 31 January 2027
3. Redis MUST have `maxmemory-policy noeviction`
4. Both services MUST share same DATABASE_URL and REDIS_URL

## 2. Data Flow Patterns

### 2.1 Order Creation Flow (Idempotent)

```
┌──────────┐
│ Customer │
└────┬─────┘
     │ POST /api/orders
     │ Idempotency-Key: xyz
     │ Body: {restaurant_id, total, delivery}
     ▼
┌─────────────────────────────────────────┐
│  API: POST /api/orders Handler          │
│                                         │
│  1. Parse and validate (Zod)           │
│  2. Hash body: SHA-256(sorted_keys)    │
│  3. BEGIN TRANSACTION                  │
└─────────────────┬───────────────────────┘
                  │
                  ▼
     ┌────────────────────────────────────┐
     │  Try insert idempotency_keys       │
     │  ON CONFLICT DO NOTHING            │
     │                                    │
     │  Key: (customer_id, idempotency)   │
     │  Hash: request_sha256              │
     └──────────┬─────────────────────────┘
                │
       ┌────────┴────────┐
       │                 │
       ▼                 ▼
  [Conflict]        [New Insert]
       │                 │
       ▼                 │
  Fetch stored           │
  request hash           │
       │                 │
  ┌────┴─────┐           │
  │          │           │
  ▼          ▼           ▼
Same?    Different?   Create order
  │          │           │
  │          │           ├─ INSERT orders
  │          │           ├─ INSERT payments (PENDING)
  │          │           ├─ INSERT order_events
  │          │           └─ UPDATE idempotency_keys
  │          │               (save response)
  │          │           │
  ▼          ▼           ▼
Return    Return 409   COMMIT
stored                   │
200                      ▼
                    Return 201
```

**Key Design Decisions:**
- Hash comparison prevents silent data corruption
- Primary key insert acts as distributed lock
- `ON CONFLICT DO NOTHING` makes second request wait for first commit
- Payment created as PENDING immediately (webhook updates later)

### 2.2 Dispatch Flow (Outbox Pattern)

```
┌────────────┐
│ Restaurant │
└──────┬─────┘
       │ POST /api/orders/:id/status
       │ Body: {status: "READY"}
       ▼
┌────────────────────────────────────┐
│  API: Status Transition Handler    │
│                                    │
│  BEGIN TRANSACTION                 │
│    1. Lock order FOR UPDATE        │
│    2. Verify: ACCEPTED → READY     │
│    3. Verify: payment SUCCEEDED    │
│    4. UPDATE orders.status         │
│    5. INSERT order_events          │
│    6. INSERT dispatch_outbox ◄──┐  │
│  COMMIT                         │  │
└─────────────────────────────────┼──┘
                                  │
         Outbox Pattern           │
         (Prevents dual-write)    │
                                  │
       ╔══════════════════════════╧════════════╗
       ║  Worker: Outbox Publisher             ║
       ║  (Runs every 500ms)                   ║
       ║                                       ║
       ║  SELECT id, order_id                  ║
       ║  FROM dispatch_outbox                 ║
       ║  WHERE published_at IS NULL           ║
       ║  ORDER BY created_at                  ║
       ║  LIMIT 50                             ║
       ║  FOR UPDATE SKIP LOCKED               ║
       ╚═══════════════════════════════════════╝
                       │
                       │ For each row:
                       ▼
         ┌─────────────────────────────┐
         │  Add BullMQ job             │
         │  ID: dispatch-{outbox.id}   │
         │  Payload: {order_id}        │
         └────────────┬────────────────┘
                      │
                      ▼
         ┌─────────────────────────────┐
         │  UPDATE dispatch_outbox     │
         │  SET published_at = now()   │
         │  WHERE id = $1              │
         └────────────┬────────────────┘
                      │
                      ▼
         ╔════════════════════════════════╗
         ║  Worker: Dispatch Processor    ║
         ║                                ║
         ║  Processes: dispatch queue     ║
         ╚════════════════════════════════╝
                      │
                      ▼
         ┌────────────────────────────────┐
         │  1. GEOSEARCH 5km from order   │
         │     (Redis: city:1:riders:geo) │
         │                                │
         │  2. Filter candidates:         │
         │     - Has heartbeat key        │
         │     - Not offered before       │
         │                                │
         │  3. Sort by distance ASC       │
         └────────────┬───────────────────┘
                      │
                      │ For each candidate:
                      ▼
         ┌────────────────────────────────┐
         │  BEGIN TRANSACTION             │
         │    a. Lock order FOR UPDATE    │
         │    b. Verify READY + SUCCEEDED │
         │    c. Check no assignment      │
         │    d. Lock rider FOR UPDATE    │
         │    e. Check capacity available │
         │    f. reserved_offers += 1     │
         │    g. INSERT offers            │
         │       expires_at = clock_time  │
         │          + 30 seconds          │
         │  COMMIT                        │
         └────────────┬───────────────────┘
                      │
         ┌────────────┴────────────┐
         │                         │
         ▼                         ▼
    [Success]                 [Failed]
         │                         │
         │                         └─► Try next
         │                            candidate
         ▼
  Add timeout job
  ID: timeout-{offer_id}
  Delay: 30 seconds
         │
         ▼
     [DONE]
```

**Why Outbox Pattern?**
- Cannot atomically commit to PostgreSQL AND publish to Redis (BullMQ)
- Outbox guarantees: status transition persists → job eventually publishes
- Publishing twice is safe (BullMQ job ID deduplication)
- Reconciler recovers from worker crashes

### 2.3 Offer Accept/Timeout Race (Serialization Point)

```
                        ┌─────────────────┐
                        │  Offer Created  │
                        │  expires_at = T │
                        │  status=PENDING │
                        └────────┬────────┘
                                 │
                    ┌────────────┴────────────┐
                    │                         │
       At T-5s      ▼                         ▼       At T+1s
    ┌────────────────────┐             ┌──────────────────┐
    │  Rider clicks      │             │  Timeout job     │
    │  Accept            │             │  fires           │
    └──────────┬─────────┘             └────────┬─────────┘
               │                                │
               │  POST /offers/:id/accept       │
               ▼                                ▼
    ╔═══════════════════════════════════════════════════════╗
    ║            THE SERIALIZATION POINT                    ║
    ║                                                       ║
    ║  BEGIN TRANSACTION                                    ║
    ║                                                       ║
    ║    -- Acquire locks in SAME ORDER (prevents deadlock)║
    ║    1. Lock order FOR UPDATE                           ║
    ║    2. Lock offer FOR UPDATE   ◄──────┐                ║
    ║    3. Lock rider FOR UPDATE          │                ║
    ║                                      │                ║
    ║    4. now = clock_timestamp()     (second waits)      ║
    ║                                      │                ║
    ║    5. Check conditions:              │                ║
    ║       - order.status = READY         │                ║
    ║       - offer.status = PENDING       │                ║
    ║       - Accept: now < expires_at     │                ║
    ║       - Timeout: now >= expires_at   │                ║
    ║                                      │                ║
    ║    6. If Accept:                     │                ║
    ║         offer.status = ACCEPTED      │                ║
    ║         reserved_offers -= 1         │                ║
    ║         active_orders += 1           │                ║
    ║         INSERT assignments           │                ║
    ║                                      │                ║
    ║    7. If Timeout:                    │                ║
    ║         offer.status = EXPIRED       │                ║
    ║         reserved_offers -= 1         │                ║
    ║         INSERT dispatch_outbox       │                ║
    ║                                      │                ║
    ║  COMMIT (first wins)                 │                ║
    ║    │                                 │                ║
    ╚════╪═════════════════════════════════╧════════════════╝
         │                                 │
         ▼                                 ▼
    [Accept: 200]              [Second arrives, sees
                                offer.status changed]
                                        │
                                        ▼
                                   [Returns 409]
```

**Why `clock_timestamp()` not `now()`?**
- `now()` frozen at transaction BEGIN
- If Accept waits 25s for Timeout's lock, `now()` still shows T-5s
- `clock_timestamp()` shows wall-clock time (T+20s), correctly enforcing expiry

**Lock Order (Deadlock Prevention):**
1. Order (most contended)
2. Offer (specific to this race)
3. Rider (many offers, one rider)

### 2.4 Payment Webhook Verification

```
┌─────────────────┐
│ Payment Gateway │
└────────┬────────┘
         │ POST /api/payments/webhook
         │ X-Signature: t=1640000000,v1=abc123...
         │ Body: {"event_id": "evt_xyz", "order_id": "...", "amount": 1500}
         ▼
┌──────────────────────────────────────────┐
│  Webhook Handler                         │
│  (BEFORE json parser middleware)         │
│                                          │
│  1. Read raw bytes: req.body (Buffer)    │
│  2. Parse X-Signature header             │
│     Extract: t (timestamp), v1 (hmac)    │
└──────────────┬───────────────────────────┘
               │
               ▼
     ┌─────────────────────────┐
     │  Verify Timing          │
     │  |now - t| <= 300s      │
     └────┬────────────────┬───┘
          │                │
      [Valid]           [Stale]
          │                │
          │                └──► Return 401
          │
          ▼
     ┌────────────────────────────┐
     │  Compute HMAC-SHA256       │
     │  Input: "{t}.{raw_bytes}"  │
     │  Secret: WEBHOOK_SECRET    │
     └────┬───────────────────────┘
          │
          ▼
     ┌────────────────────────────┐
     │  Timing-safe Compare       │
     │  computed === v1           │
     └────┬────────────────────┬──┘
          │                    │
      [Match]             [Mismatch]
          │                    │
          │                    └──► Return 401
          │
          ▼
     ┌────────────────────────────────┐
     │  BEGIN TRANSACTION             │
     │                                │
     │  1. INSERT payment_events      │
     │     (event_id)                 │
     │     ON CONFLICT DO NOTHING     │
     │                                │
     │  2. If conflict (rowCount=0):  │
     │       ROLLBACK → Return 409    │
     │                                │
     │  3. Lock payment FOR UPDATE    │
     │  4. Lock order FOR UPDATE      │
     │                                │
     │  5. Verify:                    │
     │     - order not CANCELLED      │
     │     - amount matches           │
     │                                │
     │  6. UPDATE payments            │
     │     status = SUCCEEDED         │
     │                                │
     │  7. UPDATE orders              │
     │     payment_status = SUCCEEDED │
     │                                │
     │  8. INSERT order_events        │
     │                                │
     │  COMMIT                        │
     └────────────────────────────────┘
              │
              ▼
         Return 200
```

**Security Properties:**
1. **Authenticity**: HMAC proves message from gateway
2. **Integrity**: Tampered body changes HMAC
3. **Freshness**: 5-minute window prevents replay after timeout
4. **Idempotency**: `event_id` primary key prevents duplicate processing
5. **Atomicity**: Rejected webhooks leave no trace (failed insert rolls back)

### 2.5 Real-Time Tracking Flow

```
┌──────────┐
│ Customer │
└────┬─────┘
     │ GET /api/orders/:id/track
     │ Authorization: Bearer <token>
     ▼
┌─────────────────────────────────────────┐
│  SSE Handler                            │
│                                         │
│  1. Verify: actor is participant        │
│     (customer, restaurant, or assigned  │
│      rider)                             │
│                                         │
│  2. Set headers:                        │
│     Content-Type: text/event-stream     │
│     Cache-Control: no-cache             │
│     Connection: keep-alive              │
│                                         │
│  3. Create Redis subscriber connection  │
│     (separate from main pool)           │
│                                         │
│  4. SUBSCRIBE order:{id}:events         │
└─────────────────┬───────────────────────┘
                  │
                  ▼
     ┌────────────────────────────┐
     │  Send Snapshot Event       │
     │  (current state from DB)   │
     │                            │
     │  event: snapshot\n         │
     │  data: {status, location,  │
     │         eta, ...}\n\n      │
     └────────────┬───────────────┘
                  │
                  │
       ┌──────────┴─────────────┐
       │                        │
       │  Listen for:           │
       │  - Redis messages      │
       │  - 15s keepalive timer │
       │  - Client disconnect   │
       │                        │
       └──────────┬─────────────┘
                  │
                  │
         ┌────────┴────────┐
         │                 │
         ▼                 ▼
    [Redis Msg]      [15s Timer]
         │                 │
         │                 │
         ▼                 ▼
  ┌────────────┐    ┌────────────┐
  │ event: X   │    │ : keepalive│
  │ data: ...  │    │            │
  └────────────┘    └────────────┘
         │                 │
         └────────┬────────┘
                  │
                  ▼
           [Client closes]
                  │
                  ▼
     ┌────────────────────────┐
     │  UNSUBSCRIBE           │
     │  Close Redis connection│
     └────────────────────────┘

─────────────────────────────────────────────

Events Published To Redis:

┌─────────────────┐
│ Order Status    │
│ Changed         │
└────────┬────────┘
         │
         ▼
   PUBLISH order:{id}:events
   {type: 'status', data: {status, timestamp}}

┌─────────────────┐
│ Rider Sends     │
│ Location Ping   │
└────────┬────────┘
         │
         ▼
   If assigned to this order:
     1. Calculate ETA (Haversine)
     2. PUBLISH order:{id}:events
        {type: 'location', data: {lat, lng, ts}}
     3. PUBLISH order:{id}:events
        {type: 'eta', data: {minutes, is_approximate}}
```

**Design Decisions:**
- **Snapshot-first**: Reconnect always gets current state (Pub/Sub has no history)
- **Keepalive**: Browser closes dead connections without keepalive pings
- **Separate connection**: Subscriber blocks, cannot share with API request pool
- **No tokens in URL**: Browser EventSource can't set headers, so use `fetch` streaming

### 2.6 AI Support Architecture

```
┌──────────┐
│ Customer │
└────┬─────┘
     │ POST /api/support/ask
     │ {order_id, question: "Where is my order?"}
     ▼
┌──────────────────────────────────────────────┐
│  Support Handler                             │
│                                              │
│  1. Verify: customer owns order              │
│  2. Bind order_id (server-side)              │
│  3. Initialize conversation                  │
└────────────┬─────────────────────────────────┘
             │
             ▼
   ╔═════════════════════════════════════╗
   ║  LLM Tool Calling Loop              ║
   ║  (Max 3 rounds, 30s timeout)        ║
   ╚═════════════════════════════════════╝
             │
             │ Round 1: Send question + tools
             ▼
   ┌─────────────────────────────────────┐
   │  LLM Responds:                      │
   │  "I'll check the order status"      │
   │                                     │
   │  Tool Calls:                        │
   │  - get_order_status(order_id)       │
   │  - get_order_timeline(order_id)     │
   └────────────┬────────────────────────┘
                │
                ▼
   ┌─────────────────────────────────────┐
   │  Execute Tools (Server-Side)        │
   │                                     │
   │  IGNORE order_id from LLM           │
   │  USE bound order_id from request    │
   │                                     │
   │  get_order_status(BOUND_ID)         │
   │    → {status: "PICKED_UP",          │
   │        payment_status: "SUCCEEDED"} │
   │                                     │
   │  get_order_timeline(BOUND_ID)       │
   │    → [{PLACED, t1}, {ACCEPTED, t2}, │
   │        {READY, t3}, {PICKED_UP, t4}]│
   └────────────┬────────────────────────┘
                │
                │ Round 2: Send tool results
                ▼
   ┌─────────────────────────────────────┐
   │  LLM Responds:                      │
   │  "Let me check the rider location"  │
   │                                     │
   │  Tool Call:                         │
   │  - get_latest_rider_location()      │
   └────────────┬────────────────────────┘
                │
                ▼
   ┌─────────────────────────────────────┐
   │  get_latest_rider_location(BOUND)   │
   │    → {lat: 12.34, lng: 56.78,       │
   │       timestamp: 1640000500}        │
   │                                     │
   │  classify_delay(BOUND)              │
   │    → "TRAVEL_ETA_EXCEEDED"          │
   └────────────┬────────────────────────┘
                │
                │ Round 3: Final answer
                ▼
   ┌─────────────────────────────────────┐
   │  LLM Final Response:                │
   │  "Your order was picked up 15       │
   │   minutes ago and is on the way.    │
   │   The rider's last location was     │
   │   updated 30 seconds ago."          │
   │                                     │
   │  [No more tool calls]               │
   └────────────┬────────────────────────┘
                │
                ▼
   ┌─────────────────────────────────────┐
   │  Return Response:                   │
   │  {                                  │
   │    answer: "Your order was...",     │
   │    category: "TRAVEL_ETA_EXCEEDED", │
   │    evidence: ["status=PICKED_UP",   │
   │               "last_ping=30s ago"]  │
   │  }                                  │
   └─────────────────────────────────────┘

─────────────────────────────────────────────

Fallback Path (LLM Unavailable):

   ┌─────────────────────────────────────┐
   │  LLM API Error / Timeout            │
   └────────────┬────────────────────────┘
                │
                ▼
   ┌─────────────────────────────────────┐
   │  Execute All Tools Directly         │
   │  - get_order_status()               │
   │  - get_order_timeline()             │
   │  - get_latest_rider_location()      │
   │  - classify_delay()                 │
   └────────────┬────────────────────────┘
                │
                ▼
   ┌─────────────────────────────────────┐
   │  Template Response:                 │
   │  "Your order is {status}.           │
   │   {delay_category_explanation}.     │
   │   Last rider update: {time}."       │
   └─────────────────────────────────────┘
```

**Security Design:**
- **Tool Binding**: Server binds `order_id`, LLM cannot access other orders
- **Authorization**: Ownership verified before LLM interaction
- **Grounding**: All facts from DB/Redis, LLM only formats language
- **Fallback**: Template responses ensure functionality without LLM
- **Timeout**: 30s limit prevents hung requests

## 3. Database Design

### 3.1 Core Schema with Constraints

```sql
-- ============================================
--  Critical Constraints (Enforces Invariants)
-- ============================================

-- 1. Rider Capacity Constraint
--    Prevents: rider exceeding capacity
CREATE TABLE riders (
  id UUID PRIMARY KEY,
  capacity INT NOT NULL CHECK (capacity >= 1),
  active_orders INT DEFAULT 0 NOT NULL,
  reserved_offers INT DEFAULT 0 NOT NULL,
  is_enabled BOOLEAN DEFAULT true,
  
  -- THE CRITICAL CHECK
  CONSTRAINT capacity_check CHECK (
    active_orders + reserved_offers <= capacity
  )
);

-- 2. Assignment Uniqueness
--    Prevents: order assigned to multiple riders
CREATE TABLE assignments (
  id UUID PRIMARY KEY,
  order_id UUID UNIQUE NOT NULL,  -- ← UNIQUE constraint
  rider_id UUID NOT NULL,
  status TEXT DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 3. One Pending Offer Per Order
--    Prevents: multiple concurrent offers for same order
CREATE TABLE offers (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL,
  rider_id UUID NOT NULL,
  status TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- THE CRITICAL INDEX
CREATE UNIQUE INDEX offers_pending_unique 
  ON offers(order_id) 
  WHERE status = 'PENDING';

-- 4. Idempotency Key Uniqueness
--    Prevents: duplicate order creation
CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  response_status INT,
  response_body JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  
  PRIMARY KEY (scope, key)  -- ← Composite primary key
);

-- 5. Payment Event Deduplication
--    Prevents: duplicate webhook processing
CREATE TABLE payment_events (
  event_id TEXT PRIMARY KEY,  -- ← From webhook
  payment_id UUID REFERENCES payments(id),
  raw_payload JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);
```

### 3.2 Index Strategy

```sql
-- Query: Find unpublished outbox rows
CREATE INDEX idx_outbox_unpublished 
  ON dispatch_outbox(created_at) 
  WHERE published_at IS NULL;

-- Query: Get rider's pending offers
CREATE INDEX idx_offers_rider_pending 
  ON offers(rider_id, expires_at) 
  WHERE status = 'PENDING';

-- Query: Order events timeline
CREATE INDEX idx_order_events_order_time 
  ON order_events(order_id, created_at DESC);

-- Query: Find unassigned READY orders (reconciler)
CREATE INDEX idx_orders_unassigned_ready 
  ON orders(status, assigned_rider_id) 
  WHERE status = 'READY' AND assigned_rider_id IS NULL;

-- Query: Track participant lookup
CREATE INDEX idx_orders_customer 
  ON orders(customer_id);
CREATE INDEX idx_orders_restaurant 
  ON orders(restaurant_id);
CREATE INDEX idx_orders_assigned_rider 
  ON orders(assigned_rider_id);
```

### 3.3 Lock Acquisition Patterns

```
Operation: Dispatch (Create Offer)
Lock Order: order → rider
Reasoning: Order more contended than individual rider

─────────────────────────────────────────────

Operation: Accept Offer
Lock Order: order → offer → rider
Reasoning: Order most global, offer specific, rider least contended

─────────────────────────────────────────────

Operation: Timeout Offer
Lock Order: offer → rider → order (then re-dispatch)
Reasoning: Offer is the subject, then capacity, then re-queue

─────────────────────────────────────────────

Operation: Delivery (Free Capacity)
Lock Order: order → assignment → rider
Reasoning: Check order state, verify assignment active, then decrement

─────────────────────────────────────────────

General Rule: Lock from most global to most specific
Deadlock Prevention: ALL code paths lock same resources in SAME ORDER
```

## 4. Redis Design

### 4.1 Key Patterns and TTLs

```
Key Pattern                      | Type  | TTL  | Purpose
─────────────────────────────────┼───────┼──────┼─────────────────────────
city:1:riders:geo                | Geo   | None | GEOSEARCH radius queries
rider:{id}:heartbeat             | String| 60s  | Eligibility check
rider:{id}:location              | Hash  | 90s  | Latest location for ETA
order:{id}:events                | PubSub| N/A  | Real-time tracking
ratelimit:{scope}:{user}         | ZSet  | 60s  | Sliding window (optional)
bull:dispatch:*                  | Mixed | Var  | BullMQ internal
bull:timeout:*                   | Mixed | Var  | BullMQ internal
dispatch:offered:{order}:{rider} | String| 24h  | Prevent re-offer

Schema:
  rider:{id}:heartbeat = timestamp (milliseconds)
  rider:{id}:location = {lat: "12.345", lng: "67.890", ts: "1640000000"}
  dispatch:offered:{order_id}:{rider_id} = "1" (exists check)
```

### 4.2 Geospatial Queries

```redis
# Insert rider location (longitude FIRST)
GEOADD city:1:riders:geo 77.5946 12.9716 rider-uuid-1

# Find riders within 5km of order
GEOSEARCH city:1:riders:geo 
  FROMLONLAT 77.6000 12.9800 
  BYRADIUS 5 km 
  ASC 
  WITHCOORD 
  WITHDIST

# Returns:
[
  ["rider-uuid-1", "0.8234", ["77.5946", "12.9716"]],
  ["rider-uuid-2", "2.1456", ["77.5800", "12.9650"]],
  ...
]

# Note: GEOADD does NOT expire; member stays until ZREM
# Heartbeat key is the TTL-based availability check
```

### 4.3 Pub/Sub Event Format

```json
// Status Change Event
{
  "type": "status",
  "data": {
    "status": "PICKED_UP",
    "timestamp": 1640000000
  }
}

// Location Update Event
{
  "type": "location",
  "data": {
    "lat": 12.9716,
    "lng": 77.5946,
    "timestamp": 1640000050
  }
}

// ETA Update Event
{
  "type": "eta",
  "data": {
    "minutes": 12,
    "is_approximate": true
  }
}

// Snapshot Event (sent on connect)
{
  "type": "snapshot",
  "data": {
    "status": "PICKED_UP",
    "payment_status": "SUCCEEDED",
    "assigned_rider_id": "uuid-123",
    "location": {"lat": 12.9716, "lng": 77.5946},
    "eta": {"minutes": 12, "is_approximate": true}
  }
}
```

## 5. Module Design

### 5.1 Project Structure

```
tomato-live/
├── src/
│   ├── api/                   # HTTP layer
│   │   ├── app.ts             # Express app builder
│   │   ├── server.ts          # HTTP server (listen)
│   │   ├── middleware/        # Cross-cutting concerns
│   │   │   ├── auth.ts        # JWT verification
│   │   │   ├── errors.ts      # Error handler
│   │   │   ├── logging.ts     # Request ID, Pino
│   │   │   └── ratelimit.ts   # Redis Lua (optional)
│   │   └── routes/            # Route handlers
│   │       ├── orders.ts
│   │       ├── riders.ts
│   │       ├── payments.ts
│   │       ├── support.ts
│   │       ├── eval.ts
│   │       └── docs.ts
│   ├── worker/                # Background processor
│   │   ├── index.ts           # Worker entry point
│   │   ├── outbox.ts          # Publisher (500ms poll)
│   │   ├── dispatch.ts        # Dispatch job processor
│   │   ├── timeout.ts         # Offer timeout handler
│   │   └── reconciler.ts      # Cleanup (5s poll)
│   ├── modules/               # Business logic
│   │   ├── orders/
│   │   │   ├── service.ts     # State machine logic
│   │   │   ├── repository.ts  # DB queries
│   │   │   └── types.ts       # Zod schemas
│   │   ├── riders/
│   │   │   ├── service.ts     # Offer handling
│   │   │   ├── location.ts    # Redis GEO ops
│   │   │   └── repository.ts
│   │   ├── payments/
│   │   │   ├── webhook.ts     # HMAC verification
│   │   │   └── repository.ts
│   │   ├── dispatch/
│   │   │   ├── service.ts     # Candidate search
│   │   │   ├── scoring.ts     # Surge ranking (optional)
│   │   │   └── batching.ts    # 2-order logic (optional)
│   │   ├── support/
│   │   │   ├── service.ts     # LLM tool calling
│   │   │   ├── tools.ts       # Tool implementations
│   │   │   └── classify.ts    # Delay categories
│   │   └── tracking/
│   │       ├── sse.ts         # SSE stream handler
│   │       ├── publisher.ts   # Redis Pub/Sub
│   │       └── eta.ts         # Haversine calculation
│   ├── db/
│   │   ├── pool.ts            # pg Pool singleton
│   │   ├── transaction.ts     # withTx helper
│   │   └── migrations/
│   │       ├── runner.ts
│   │       └── 001_init.sql
│   ├── redis/
│   │   ├── client.ts          # ioredis singleton
│   │   └── scripts/
│   │       └── ratelimit.lua  # Atomic sliding window
│   ├── config.ts              # Zod env validation
│   ├── errors.ts              # AppError class
│   └── utils/
│       ├── crypto.ts          # HMAC, SHA-256
│       ├── jwt.ts             # Token signing/verify
│       └── haversine.ts       # Distance calc
├── tests/                     # Integration tests
│   ├── setup.ts               # Test DB/Redis
│   ├── orders.test.ts
│   ├── dispatch.test.ts
│   ├── concurrency.test.ts
│   ├── webhooks.test.ts
│   └── simulator.test.ts
├── scripts/
│   ├── migrate.ts
│   └── simulator.ts           # Load test
├── web/                       # Optional console
│   └── index.html
├── .env.example
├── .gitignore
├── docker-compose.yml
├── package.json
├── tsconfig.json
├── vitest.config.ts
└── README.md
```

### 5.2 Dependency Injection Pattern

```typescript
// src/modules/orders/service.ts
export class OrderService {
  constructor(
    private repo: OrderRepository,
    private paymentRepo: PaymentRepository,
    private eventRepo: EventRepository,
    private outboxRepo: OutboxRepository
  ) {}

  async transitionStatus(
    orderId: string,
    newStatus: OrderStatus,
    actorId: string,
    reason?: string
  ): Promise<Order> {
    return withTx(async (client) => {
      // Lock order
      const order = await this.repo.lockById(orderId, client);
      
      // Validate transition
      this.validateTransition(order.status, newStatus);
      
      // Verify payment if needed
      if (this.requiresPayment(newStatus)) {
        const payment = await this.paymentRepo.findByOrderId(
          orderId,
          client
        );
        if (payment.status !== 'SUCCEEDED') {
          throw new AppError(409, 'PAYMENT_REQUIRED', '...');
        }
      }
      
      // Update order
      const updated = await this.repo.updateStatus(
        orderId,
        newStatus,
        client
      );
      
      // Record event
      await this.eventRepo.insert(
        {orderId, status: newStatus, actorId, reason},
        client
      );
      
      // If READY, queue dispatch
      if (newStatus === 'READY') {
        await this.outboxRepo.insert({orderId}, client);
      }
      
      return updated;
    });
  }
}
```

### 5.3 Error Handling Strategy

```typescript
// src/errors.ts
export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

// src/api/middleware/errors.ts
export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        request_id: req.id,
        details: err.details
      }
    });
  }
  
  // Unexpected error
  logger.error({err, request_id: req.id}, 'Unhandled error');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      request_id: req.id
    }
  });
}

// Usage in handlers
if (!order) {
  throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
}

if (order.customerId !== req.user.sub) {
  throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
  // Return 404, not 403, to prevent ID enumeration
}
```

## 6. Concurrency and Performance

### 6.1 Concurrency Control Summary

| Scenario | Mechanism | Verification |
|----------|-----------|--------------|
| Duplicate order creation | Idempotency key primary key insert | 10 parallel requests → 1 order |
| Multiple dispatch jobs | Partial unique index on pending offers | 20 parallel jobs → 1 offer |
| Accept vs Timeout race | FOR UPDATE locks + clock_timestamp() | Accept at T-5s vs timeout at T+1s → 1 winner |
| Capacity overflow | CHECK constraint + row lock | Concurrent accepts → constraint violation if capacity exceeded |
| Double delivery | UPDATE assignment WHERE status=ACTIVE | Second delivery sees 0 rows, doesn't decrement |
| Webhook replay | event_id primary key insert | Duplicate event_id → conflict, rollback |

### 6.2 Query Patterns

```sql
-- Hot Path Queries (< 10ms target)

-- 1. Idempotency check
SELECT request_sha256, response_status, response_body
FROM idempotency_keys
WHERE scope = $1 AND key = $2;
-- Index: PRIMARY KEY (scope, key)

-- 2. Order ownership check
SELECT id, customer_id, restaurant_id, assigned_rider_id
FROM orders
WHERE id = $1;
-- Index: PRIMARY KEY (id)

-- 3. Rider heartbeat check (Redis)
EXISTS rider:{id}:heartbeat
-- O(1) lookup

-- 4. Candidate search (Redis)
GEOSEARCH city:1:riders:geo 
  FROMLONLAT $1 $2 
  BYRADIUS 5000 m ASC;
-- Geospatial index

-- 5. Pending offers for rider
SELECT id, order_id, expires_at
FROM offers
WHERE rider_id = $1 
  AND status = 'PENDING' 
  AND expires_at > clock_timestamp();
-- Index: idx_offers_rider_pending

-- Warm Path Queries (< 50ms target)

-- 6. Outbox poll
SELECT id, order_id
FROM dispatch_outbox
WHERE published_at IS NULL
ORDER BY created_at
LIMIT 50
FOR UPDATE SKIP LOCKED;
-- Index: idx_outbox_unpublished

-- 7. Order timeline
SELECT status, actor_id, reason, created_at
FROM order_events
WHERE order_id = $1
ORDER BY created_at ASC;
-- Index: idx_order_events_order_time
```

### 6.3 Connection Pooling

```typescript
// src/db/pool.ts
import pg from 'pg';
const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 20,              // Max connections
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
  
  // Recommended for serverless
  ssl: process.env.NODE_ENV === 'production' 
    ? { rejectUnauthorized: false }
    : undefined
});

// src/redis/client.ts
import Redis from 'ioredis';

export const redis = new Redis(process.env.REDIS_URL, {
  maxRetriesPerRequest: null,  // Required for BullMQ
  enableReadyCheck: true,
  lazyConnect: false
});

// Separate connection for Pub/Sub (blocking)
export function createSubscriber() {
  return new Redis(process.env.REDIS_URL);
}
```

## 7. Security Design

### 7.1 JWT Structure and Validation

```typescript
// Token Payload
interface TokenPayload {
  sub: string;      // User ID
  role: 'customer' | 'restaurant' | 'rider' | 'admin';
  iat: number;      // Issued at
  exp: number;      // Expires at (iat + 2 hours)
}

// src/utils/jwt.ts
export function signToken(userId: string, role: string): string {
  return jwt.sign(
    { sub: userId, role },
    process.env.JWT_SECRET,
    { expiresIn: '2h' }
  );
}

export function verifyToken(token: string): TokenPayload {
  try {
    return jwt.verify(token, process.env.JWT_SECRET) as TokenPayload;
  } catch (err) {
    throw new AppError(401, 'INVALID_TOKEN', 'Token is invalid or expired');
  }
}

// src/api/middleware/auth.ts
export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw new AppError(401, 'NO_TOKEN', 'Authorization header required');
  }
  
  const token = header.slice(7);
  req.user = verifyToken(token);
  next();
}

export function requireRole(...roles: string[]) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Insufficient permissions');
    }
    next();
  };
}
```

### 7.2 Resource Ownership Checks

```typescript
// Pattern: Return 404 for unauthorized access (not 403)
// Prevents ID enumeration attacks

async function getOrder(orderId: string, userId: string, role: string) {
  const order = await orderRepo.findById(orderId);
  
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
  }
  
  // Participant check
  const isParticipant = 
    order.customerId === userId ||
    order.restaurantId === userId ||
    order.assignedRiderId === userId ||
    role === 'admin';
  
  if (!isParticipant) {
    // Return 404, not 403, to hide existence
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order does not exist');
  }
  
  return order;
}
```

### 7.3 Input Validation

```typescript
// src/modules/orders/types.ts
import { z } from 'zod';

export const CreateOrderSchema = z.object({
  restaurant_id: z.string().uuid()
    .or(z.string().uuid().transform(id => ({ restaurantId: id }))),
  total: z.number().positive()
    .or(z.object({ amount: z.number().positive() })),
  items: z.array(z.object({
    name: z.string(),
    quantity: z.number().int().positive(),
    price: z.number().positive()
  })).optional(),
  delivery: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180)
  }).or(z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180)
  }).transform(({latitude, longitude}) => ({lat: latitude, lng: longitude})))
});

// In route handler
const body = CreateOrderSchema.parse(req.body);
// Throws 400 if validation fails (Zod error handler)
```

## 8. Observability and Operations

### 8.1 Logging Strategy

```typescript
// src/api/middleware/logging.ts
import pino from 'pino';
import { randomUUID } from 'crypto';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      '*.password',
      '*.password_hash',
      '*.signature'
    ],
    remove: true
  }
});

export function requestLogger(req, res, next) {
  req.id = randomUUID();
  req.log = logger.child({ request_id: req.id });
  
  req.log.info({
    method: req.method,
    path: req.path,
    user: req.user?.sub
  }, 'Request started');
  
  res.on('finish', () => {
    req.log.info({
      status: res.statusCode,
      duration_ms: Date.now() - req.startTime
    }, 'Request completed');
  });
  
  next();
}
```

### 8.2 Health Checks

```typescript
// GET /health (liveness)
export async function health(req, res) {
  res.status(200).json({ status: 'ok' });
}

// GET /ready (readiness)
export async function ready(req, res) {
  const checks = await Promise.allSettled([
    pool.query('SELECT 1'),
    redis.ping()
  ]);
  
  const pgOk = checks[0].status === 'fulfilled';
  const redisOk = checks[1].status === 'fulfilled';
  
  if (pgOk && redisOk) {
    return res.status(200).json({
      status: 'ready',
      postgres: 'connected',
      redis: 'connected'
    });
  }
  
  res.status(503).json({
    status: 'not_ready',
    postgres: pgOk ? 'connected' : 'disconnected',
    redis: redisOk ? 'connected' : 'disconnected'
  });
}
```

### 8.3 Metrics to Track

```
Application Metrics:
- orders_created_total (counter)
- offers_created_total (counter)
- offers_accepted_total (counter)
- offers_expired_total (counter)
- dispatch_latency_seconds (histogram)
- order_creation_latency_seconds (histogram)
- sse_active_connections (gauge)

Business Metrics:
- orders_by_status (gauge per status)
- riders_online (gauge, from Redis)
- average_eta_minutes (gauge)
- surge_zones_active (gauge)

Database Metrics:
- pg_pool_size (gauge)
- pg_pool_idle (gauge)
- pg_query_duration_seconds (histogram)

Redis Metrics:
- redis_command_duration_seconds (histogram)
- redis_connected_clients (gauge)
```

## 9. Testing Strategy

### 9.1 Test Pyramid

```
                    ╱╲
                   ╱  ╲
                  ╱ E2E╲         Simulator (1-2 scenarios)
                 ╱──────╲        Full system integration
                ╱        ╲
               ╱Integration╲     API tests (Supertest + real DB/Redis)
              ╱────────────╲     Race condition tests
             ╱              ╲    State machine tests
            ╱                ╲
           ╱      Unit        ╲  Business logic (pure functions)
          ╱────────────────────╲ Utilities (crypto, haversine)
         ╱──────────────────────╲
```

### 9.2 Critical Integration Tests

```typescript
// tests/concurrency.test.ts

describe('Concurrency guarantees', () => {
  test('10 parallel identical orders create 1 order', async () => {
    const body = {restaurant_id: uuid(), total: 100, delivery: {lat: 12, lng: 77}};
    const key = randomUUID();
    
    const promises = Array(10).fill(0).map(() =>
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customerToken}`)
        .set('Idempotency-Key', key)
        .send(body)
    );
    
    const responses = await Promise.all(promises);
    
    // All should return 201
    responses.forEach(r => expect(r.status).toBe(201));
    
    // All should have same order ID
    const orderIds = responses.map(r => r.body.id);
    expect(new Set(orderIds).size).toBe(1);
    
    // DB should have exactly 1 order
    const count = await pool.query(
      'SELECT COUNT(*) FROM orders WHERE id = $1',
      [orderIds[0]]
    );
    expect(count.rows[0].count).toBe('1');
  });
  
  test('20 parallel dispatch jobs create 1 offer', async () => {
    // Setup: 20 riders, 1 READY order
    const orderId = await createReadyOrder();
    await createRiders(20);
    
    // Trigger 20 dispatch jobs
    const promises = Array(20).fill(0).map(() =>
      dispatchQueue.add('dispatch', {orderId})
    );
    
    await Promise.all(promises);
    await waitForJobs(dispatchQueue);
    
    // Verify: exactly 1 pending offer
    const offers = await pool.query(
      `SELECT * FROM offers WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId]
    );
    expect(offers.rowCount).toBe(1);
  });
  
  test('Accept vs timeout race has one winner', async () => {
    const {offerId, orderId, riderId} = await createPendingOffer({
      expiresIn: 100 // 100ms for fast test
    });
    
    await sleep(90); // Near expiry
    
    // Fire both simultaneously
    const [acceptResult, timeoutResult] = await Promise.allSettled([
      acceptOffer(offerId, riderId),
      processTimeoutJob(offerId)
    ]);
    
    // Exactly one succeeds
    const successes = [acceptResult, timeoutResult]
      .filter(r => r.status === 'fulfilled');
    expect(successes.length).toBe(1);
    
    // Offer has final status
    const offer = await pool.query(
      'SELECT status FROM offers WHERE id = $1',
      [offerId]
    );
    expect(['ACCEPTED', 'EXPIRED']).toContain(offer.rows[0].status);
  });
});
```

### 9.3 Simulator Design

```typescript
// scripts/simulator.ts

interface SimulatorConfig {
  riders: number;
  orders: number;
  durationSeconds: number;
  ignoreRate: number; // 0.0 to 1.0
}

async function runSimulator(config: SimulatorConfig) {
  console.log('Seeding actors...');
  const {customers, restaurants, riders} = await seedActors(config);
  
  console.log('Starting location pings...');
  const pingInterval = startLocationPings(riders, 5000); // Every 5s
  
  console.log('Creating orders...');
  const orderInterval = config.durationSeconds * 1000 / config.orders;
  const orders = [];
  
  for (let i = 0; i < config.orders; i++) {
    const order = await createOrder(
      randomChoice(customers),
      randomChoice(restaurants)
    );
    orders.push(order);
    await sleep(orderInterval);
  }
  
  console.log('Simulating rider behavior...');
  riders.forEach(rider => {
    startOfferPolling(rider, {
      pollIntervalMs: 2000,
      ignoreRate: config.ignoreRate,
      onAccept: async (offer) => {
        await acceptOffer(offer.id, rider.id);
        await sleep(randomInt(5000, 10000)); // Travel to restaurant
        await pickupOrder(offer.order_id, rider.id);
        await sleep(randomInt(10000, 20000)); // Travel to customer
        await deliverOrder(offer.order_id, rider.id);
      }
    });
  });
  
  console.log(`Running for ${config.durationSeconds}s...`);
  await sleep(config.durationSeconds * 1000);
  
  clearInterval(pingInterval);
  
  console.log('Verifying invariants...');
  const duplicates = await pool.query(`
    SELECT order_id, COUNT(*) 
    FROM assignments 
    GROUP BY order_id 
    HAVING COUNT(*) > 1
  `);
  
  const violations = await pool.query(`
    SELECT id, capacity, active_orders, reserved_offers
    FROM riders
    WHERE active_orders + reserved_offers > capacity
  `);
  
  console.log({
    duplicateAssignments: duplicates.rowCount,
    capacityViolations: violations.rowCount,
    ordersCreated: orders.length,
    ordersDelivered: await countDelivered()
  });
  
  if (duplicates.rowCount > 0 || violations.rowCount > 0) {
    throw new Error('INVARIANT VIOLATION');
  }
}
```

## 10. Deployment Design

### 10.1 Environment Variables

```bash
# .env.example

# Server
NODE_ENV=production
PORT=3000
LOG_LEVEL=info

# Database
DATABASE_URL=postgresql://user:pass@host:5432/tomato_live

# Redis
REDIS_URL=redis://host:6379

# Auth
JWT_SECRET=<generate with: openssl rand -base64 32>

# Payments
WEBHOOK_SECRET=<from payment gateway>

# AI Support (optional)
OPENAI_API_KEY=sk-...
LLM_MODEL=gpt-4
LLM_TIMEOUT_MS=30000

# Features (flags)
ENABLE_EVAL_HOOKS=false     # true ONLY on contest deployment
SURGE_ENABLED=false
BATCHING_ENABLED=false
RATE_LIMITING_ENABLED=false

# Dispatch
DISPATCH_RADIUS_KM=5
OFFER_TIMEOUT_SECONDS=30
RECONCILER_INTERVAL_MS=5000
OUTBOX_POLL_INTERVAL_MS=500
```

### 10.2 Render Configuration (Example)

```yaml
# render.yaml

services:
  - type: web
    name: tomato-live-api
    env: node
    buildCommand: npm install && npm run build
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
        sync: false  # Set manually
      - key: ENABLE_EVAL_HOOKS
        value: true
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
    plan: standard  # NOT free (expires 30 days)
    
  - name: tomato-redis
    plan: standard
    maxmemoryPolicy: noeviction
```

### 10.3 Migration Strategy

```bash
# scripts/migrate.ts
# Run before first API start

npm run migrate

# In production (Render build command):
npm install && npm run build && npm run migrate
```

**Migration Runner Logic:**
1. Create `schema_migrations` table if not exists
2. Read all `src/db/migrations/*.sql` files
3. For each file, check if already applied
4. Apply unapplied migrations in order
5. Record applied migrations with timestamp

**Rollback Strategy:**
- No automatic rollback (destructive)
- Write reverse migrations manually if needed
- Test migrations on staging first

## 11. Bonus Features Design

### 11.1 Rate Limiting (Lua Script)

```lua
-- src/redis/scripts/ratelimit.lua
local key = KEYS[1]           -- ratelimit:orders:user-123
local window_ms = tonumber(ARGV[1])  -- 60000
local limit = tonumber(ARGV[2])      -- 10
local request_id = ARGV[3]           -- uuid

local now_arr = redis.call('TIME')
local now = now_arr[1] * 1000 + math.floor(now_arr[2] / 1000)

-- Remove expired entries
redis.call('ZREMRANGEBYSCORE', key, 0, now - window_ms)

-- Count current requests
local count = redis.call('ZCARD', key)

if count >= limit then
  return 0  -- Rate limited
end

-- Add new request
redis.call('ZADD', key, now, request_id)
redis.call('PEXPIRE', key, window_ms)

return 1  -- Allowed
```

**Integration:**
```typescript
const allowed = await redis.eval(
  rateLimitScript,
  1,  // 1 key
  `ratelimit:orders:${userId}`,
  60000,  // 60s window
  10,     // 10 requests
  req.id
);

if (!allowed) {
  res.set('Retry-After', '60');
  throw new AppError(429, 'RATE_LIMITED', 'Too many requests');
}
```

### 11.2 Surge-Aware Scoring

```typescript
// src/modules/dispatch/scoring.ts

interface SurgeConfig {
  normalPenalty: number;    // 1.0
  surgePenalty: number;     // 0.3
  normalRadius: number;     // 5 km
  surgeRadius: number;      // 8 km
  surgeThreshold: number;   // 1.5
}

async function calculateSurge(zoneId: string): Promise<number> {
  // Count READY orders in zone
  const waiting = await pool.query(`
    SELECT COUNT(*) FROM orders o
    JOIN restaurants r ON o.restaurant_id = r.id
    WHERE o.status = 'READY'
      AND assigned_rider_id IS NULL
      AND get_zone(r.lat, r.lng) = $1
  `, [zoneId]);
  
  // Count free capacity in zone
  const capacity = await pool.query(`
    SELECT SUM(capacity - active_orders - reserved_offers)
    FROM riders r
    WHERE is_enabled = true
      AND get_zone(last_lat, last_lng) = $1
  `, [zoneId]);
  
  const freeSlots = capacity.rows[0].sum || 1;
  return waiting.rows[0].count / freeSlots;
}

function scoreCandidate(
  distanceKm: number,
  activeOrders: number,
  reservedOffers: number,
  inSurge: boolean,
  config: SurgeConfig
): number {
  const penalty = inSurge ? config.surgePenalty : config.normalPenalty;
  return distanceKm + penalty * (activeOrders + reservedOffers);
}
```

### 11.3 Two-Order Batching

```typescript
// src/modules/dispatch/batching.ts

async function findBatchCandidate(
  newOrderId: string,
  newRestaurantLat: number,
  newRestaurantLng: number,
  newDeliveryLat: number,
  newDeliveryLng: number
): Promise<{riderId: string, existingOrderId: string} | null> {
  // Find riders with 1 active order not yet picked up
  const candidates = await pool.query(`
    SELECT 
      r.id as rider_id,
      o.id as order_id,
      rest.lat as rest_lat,
      rest.lng as rest_lng,
      o.delivery_lat,
      o.delivery_lng
    FROM riders r
    JOIN assignments a ON a.rider_id = r.id AND a.status = 'ACTIVE'
    JOIN orders o ON o.id = a.order_id
    JOIN restaurants rest ON rest.id = o.restaurant_id
    WHERE r.active_orders = 1
      AND r.reserved_offers = 0
      AND o.status IN ('ACCEPTED', 'READY')
  `);
  
  for (const c of candidates.rows) {
    const restDist = haversine(
      c.rest_lat, c.rest_lng,
      newRestaurantLat, newRestaurantLng
    );
    const dropDist = haversine(
      c.delivery_lat, c.delivery_lng,
      newDeliveryLat, newDeliveryLng
    );
    
    if (restDist <= 1 && dropDist <= 2) {
      return {
        riderId: c.rider_id,
        existingOrderId: c.order_id
      };
    }
  }
  
  return null;
}

async function createBatchAssignment(
  batchId: string,
  order1Id: string,
  order2Id: string,
  riderId: string,
  client: PoolClient
) {
  // Insert route stops
  const stops = [
    {order_id: order1Id, kind: 'PICKUP', seq: 1},
    {order_id: order2Id, kind: 'PICKUP', seq: 2},
    {order_id: order1Id, kind: 'DROP', seq: 3},
    {order_id: order2Id, kind: 'DROP', seq: 4},
  ];
  
  for (const stop of stops) {
    await client.query(`
      INSERT INTO route_stops (batch_id, order_id, kind, seq)
      VALUES ($1, $2, $3, $4)
    `, [batchId, stop.order_id, stop.kind, stop.seq]);
  }
  
  // ETA now considers stop sequence
  // Customer 2's ETA = time to (pickup1 → pickup2 → drop1 → drop2)
}
```

---

**Document Control**
- **Approval**: Required before implementation
- **Changes**: Design changes require architecture review
- **Traceability**: Each module references this design doc
