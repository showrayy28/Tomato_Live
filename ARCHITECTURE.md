# Tomato Live Architecture

Tomato Live is a single-city food delivery dispatch and live tracking backend implemented as a modular TypeScript monolith on Express 5, PostgreSQL (`pg`), Redis (`ioredis`), and BullMQ. Authoritative lifecycle state lives in PostgreSQL under strict relational constraints and deterministic row locking; high-frequency geospatial updates, Pub/Sub fan-out, rate limiting, and delayed job scheduling run on Redis.

> [README](./README.md) · [AI usage](./docs/AI_USAGE.md)

**Contents**

1. [Walkthrough Answers](#walkthrough-answers)
2. [System Topology](#system-topology)
3. [Order Lifecycle](#order-lifecycle)
4. [Data Ownership & Database Invariants](#data-ownership--database-invariants)
5. [Concurrency & Serialization Model](#concurrency--serialization-model)
6. [Failure Modes & Recovery](#failure-modes--recovery)
7. [Trade-Offs & Horizontal Scaling Path](#trade-offs--horizontal-scaling-path)

## Walkthrough Answers

### How is double assignment prevented?

Three layers, so one mistake is not enough to break it:

<p align="center"><img src="./docs/assets/safeguards.svg" alt="Three safeguards" width="100%"></p>

1. **Row locks:** reservation locks the order and then the rider; accept locks order, offer, rider. Competing transactions queue and re-read state.
2. **One live offer:** the partial unique index `offers_pending_unique` allows a single `PENDING` offer per order.
3. **Last line:** `UNIQUE(assignments.order_id)` and the capacity `CHECK` reject a bad write even if application logic is wrong.

Redis only suggests candidates. PostgreSQL decides.

### What happens when a rider accepts after the timeout?

The request gets `409`. Accept and timeout take the same locks, then read `clock_timestamp()`. If the timeout wins, the offer is already `EXPIRED`. If the late accept gets the lock first, the time check rejects it and the timeout worker or reconciler releases the reserved slot.

### How do location writes scale?

A ping is a Redis pipeline (`GEOADD`, heartbeat `SET EX 60`, location `HSET` and `EXPIRE`) with no PostgreSQL write. 100 riders at one ping per 5 seconds is about 20 pings per second. That is an arithmetic estimate, not a measured limit. Next steps are to shard GEO keys by city or grid cell, then use Redis Cluster.

### Which riders are offered an order?

Riders within 5 km with a live heartbeat, nearest first, skipping those already offered this order. Once every eligible rider has been offered, the markers reset so the order can be offered again.

## System Topology

The production deployment runs in Singapore on Render (free web service + managed Key Value Redis with `noeviction`) connected to external PostgreSQL on Supabase (Singapore, Session Pooler). Setting `RUN_EMBEDDED_WORKER=true` runs the outbox publisher, BullMQ workers, and reconciler inside the API process; `src/worker/index.ts` remains a standalone entrypoint so workers can be split into independent containers without changing domain logic.

<p align="center"><img src="./docs/assets/architecture.svg" alt="System architecture" width="100%"></p>

### Runtime Entrypoints

- **API server (`src/api/server.ts`):** Configures Express routes, mounts raw-body webhook parsing before `express.json()`, sets `keepAliveTimeout = 65000` and `headersTimeout = 66000` to stay above Render's proxy timeout, optionally boots background loops when `RUN_EMBEDDED_WORKER=true`, and handles `SIGTERM`/`SIGINT` with a 10-second forced-exit safety timer.
- **Standalone worker (`src/worker/index.ts`):** Boots the exact same four loops (`startOutboxPublisher`, `startDispatchWorker`, `startTimeoutWorker`, `startReconciler`) for horizontal split-process deployments.

## Order Lifecycle

<p align="center"><img src="./docs/assets/lifecycle.svg" alt="Order lifecycle" width="100%"></p>

Payment must succeed before `ACCEPTED`. Dispatch starts at `READY`. Cancellation is possible before pickup.

## Data Ownership & Database Invariants

### PostgreSQL vs. Redis Split

| Store | Responsibility | Key Structures / Tables | Durability |
| --- | --- | --- | --- |
| PostgreSQL | Source of truth for identities, orders, payments, offers, assignments, audit trail, idempotency, and outbox | `users`, `riders`, `restaurants`, `orders`, `payments`, `offers`, `assignments`, `idempotency_keys`, `order_events`, `payment_events`, `dispatch_outbox`, `route_stops` (reserved, unused), `schema_migrations` | Persistent ACID |
| Redis | Ephemeral geospatial index, heartbeats, active-order tracking cache, Pub/Sub fan-out, BullMQ queues, sliding-window rate limits, offered-rider markers | `city:1:riders:geo`, `rider:{id}:heartbeat` (`EX 60`), `rider:{id}:location` (`EX 90`), `rider:{id}:active_orders`, `order:{id}:events`, `dispatch:offered:{orderId}:{riderId}` (`EX 86400`), `ratelimit:{scope}:{identity}` | Ephemeral (`noeviction`) |

### Database-Enforced Invariants (`src/db/migrations/001_init.sql`)

Application checks are backed by hard PostgreSQL constraints so concurrent bugs or racing workers cannot corrupt core invariants:

1. **Single Assignment per Order:** `assignments.order_id` carries `UNIQUE NOT NULL REFERENCES orders(id)`. Any concurrent second insert raises PostgreSQL `23505`, guaranteeing zero double-assignments.
2. **Single Pending Offer per Order:** Partial unique index `offers_pending_unique ON offers(order_id) WHERE status = 'PENDING'` prevents dispatching simultaneous competing offers for the same order while allowing unlimited historical `DECLINED` / `EXPIRED` rows.
3. **Rider Capacity Bound:** `CONSTRAINT capacity_check CHECK (active_orders + reserved_offers <= capacity)` on `riders` acts as the last line of defense against over-reservation or over-assignment under parallel dispatch attempts.

Supporting uniqueness guarantees:
- `idempotency_keys` uses `PRIMARY KEY (scope, key)` with canonical SHA-256 request hashing and 24-hour expiry handling.
- `payment_events` uses `event_id TEXT PRIMARY KEY` to enforce atomic webhook deduplication.
- `dispatch_outbox` indexes unpublished rows via `idx_outbox_unpublished ON dispatch_outbox(created_at) WHERE published_at IS NULL`.

## Concurrency & Serialization Model

### Deadlock-Free Row Lock Ordering

Every multi-table mutation acquires `SELECT ... FOR UPDATE` locks inside `withTx` in a strict canonical order to eliminate lock-order inversions and deadlocks:

- **Offer reservation, accept, decline, and expire:** `orders` -> `offers` -> `riders`
- **Order delivery completion:** `orders` -> `assignments` -> `riders`
- **Order cancellation resource release:** `orders` -> `offers` -> `assignments` -> `riders` (rider IDs are sorted lexicographically before locking when releasing slots across multiple riders)
- **Payment webhook application:** `orders` -> `payments`

On delivery, `completeAssignmentById` updates `WHERE id = $1 AND status = 'ACTIVE'` and returns a boolean so concurrent `DELIVERED` calls decrement `riders.active_orders` strictly once.

### Idempotent Order Creation

`POST /api/orders` requires an `Idempotency-Key` header. Inside a single transaction:
1. Compute the SHA-256 fingerprint over `{ restaurant_id, total_amount_paise, items, delivery }`.
2. Reserve `(customer_id, idempotency_key)` in `idempotency_keys` (acts as a row-level lock against parallel retries).
3. Same key + same fingerprint replays the stored `201` response body with `Idempotency-Replayed: true`.
4. Same key + different fingerprint returns `409 IDEMPOTENCY_CONFLICT`.
5. On a new key, the order row, `PENDING` payment row, `PLACED` event, and cached response commit atomically.

### Accept vs. 30-Second Timeout Race (`clock_timestamp()`)

Offer acceptance and timeout expiry contend on the same `orders -> offers -> riders` lock chain:

<p align="center"><img src="./docs/assets/dispatch.svg" alt="Dispatch sequence" width="100%"></p>

<p align="center"><img src="./docs/assets/accept-timeout.svg" alt="Accept versus timeout" width="100%"></p>

**Why `clock_timestamp()` instead of `now()`:** PostgreSQL `now()` freezes at the beginning of the enclosing transaction. If an accept request starts at `t = 29.9s`, blocks on a row lock until `t = 30.5s`, and checks `now() >= expires_at`, it would read `29.9s` and illegally accept an expired offer. Evaluating `SELECT clock_timestamp() AS now` *after* acquiring locks reads true post-wait wall-clock time, guaranteeing strict serialization with the 30-second timeout worker and preventing late accepts (`409 OFFER_EXPIRED`).

## Failure Modes & Recovery

| Failure Scenario | Mitigation & Recovery Path |
| --- | --- |
| Worker crash between `READY` commit and BullMQ enqueue | `dispatch_outbox` commits inside the `READY` transaction. The 500ms poller runs in 3 phases (lock-free Redis enqueue with `jobId = dispatch-{outbox.id}`, then `published_at` update), so crashes before Phase 3 retry safely and BullMQ deduplicates identical job IDs. |
| Redis restart or lost BullMQ delayed job | Every 5 seconds, `src/worker/reconciler.ts` finds overdue `PENDING` offers (`expires_at <= clock_timestamp()`) and expires them through `expireOffer()` (never a raw `UPDATE`, which would leak `riders.reserved_offers`). It also detects paid unassigned `READY` orders lacking any `PENDING` offer, assignment, or unpublished outbox row and inserts a recovery outbox entry with a `NOT EXISTS` guard. |
| Rider disconnects silently (no logout) | Each GPS ping writes `GEOADD city:1:riders:geo lng lat riderId` (zero SQL writes), sets `rider:{id}:heartbeat` with **60s TTL**, and updates `rider:{id}:location` hash with **90s TTL**. Dispatch requires an active 60s heartbeat to exclude offline riders; ETA display tolerates up to 90s before returning `null`. |
| Webhook forgery, replay, or duplicate delivery | `/api/payments/webhook` is mounted via `express.raw({ type: '*/*', limit: '1mb' })` **before** `express.json()`. Signatures verify `HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, "<t>.<rawBytes>")` with `crypto.timingSafeEqual` and a 300s timestamp window. Deduplication uses `INSERT INTO payment_events (event_id) ... ON CONFLICT DO NOTHING` (`409 DUPLICATE_EVENT`), checks exact integer paise (`422 AMOUNT_MISMATCH`), and guards terminal `SUCCEEDED` payments against late overwrites (`409 ALREADY_PAID`). Any error rolls back the entire transaction. |
| Client reconnects or proxy drops idle SSE stream | `GET /api/orders/:id/track` authenticates and checks participant ownership before writing SSE headers (clean JSON `404`). It creates a dedicated Redis subscriber and subscribes **before** reading the PostgreSQL snapshot, immediately emits `event: snapshot`, writes `: keepalive` every 15s, and cleans up timer, subscription, and socket deterministically on client close. |
| LLM outage, missing API key, or prompt injection | `POST /api/support/ask` verifies order ownership (`404`) before contacting any model. Tool execution (`get_order_status`, `get_order_timeline`, `get_latest_rider_location`, `classify_delay`) ignores all LLM-supplied arguments and strictly binds the validated request `order_id`. Tool-calling loops cap at 3 rounds with `AbortSignal.timeout(LLM_TIMEOUT_MS)`. Missing `OPENAI_API_KEY`, non-OK responses, stale GPS (>90s), or timeouts fall back deterministically to a 6-category delay classifier and template answer grounded in real DB/Redis facts. |
| Single-client traffic burst or Redis blip during rate limiting | `src/redis/scripts/ratelimit.lua` executes an atomic sliding-window check using Redis server `TIME`, returning `429 RATE_LIMITED` with `Retry-After`. Limits are keyed by `req.user.sub` (or `req.ip` on auth routes behind `trust proxy = 1`), exempt `/api/eval/*`, `/health`, `/ready`, `/docs`, and `/api/payments/webhook`, and fail open on transient Redis errors so cache blips do not blackhole the API. |

## Trade-Offs & Horizontal Scaling Path

| Decision | Alternative Considered | Rationale | 10x Scale Bottleneck & Migration Path |
| --- | --- | --- | --- |
| Modular monolith with `RUN_EMBEDDED_WORKER=true` toggle | Always-on separate API and worker services | Keeps initial deployment on a single free-tier service with clean module boundaries; `src/worker/index.ts` preserves split-process parity. | Single-core CPU contention between HTTP, bcrypt, and workers. Set `RUN_EMBEDDED_WORKER=false` and autoscale worker replicas independently. |
| PostgreSQL transactional outbox + BullMQ | Direct Redis enqueue in HTTP handler, or Kafka | Eliminates dual-write loss between SQL commits and Redis without operating a Kafka cluster. | 500ms poller query load on `dispatch_outbox`. Add multiple pollers (`FOR UPDATE SKIP LOCKED` is already used), tune batch size, or introduce CDC/Debezium to a partitioned broker. |
| Redis GEO + heartbeat TTL (`city:1:riders:geo`) | PostgreSQL/PostGIS row updates on every 5s GPS ping | Keeps 5s rider GPS traffic completely off PostgreSQL and supports sub-millisecond radius queries. | Single Redis key hot-spot at high city-wide rider density. Shard GEO keys by city or H3 hex cell and add Redis Cluster. |
| SSE + Redis Pub/Sub (`order:{id}:events`) | Bidirectional WebSockets | Order tracking is strictly server-to-client; SSE works cleanly over standard HTTP/TLS proxies with minimal protocol overhead. | One dedicated Redis subscriber connection per open SSE stream. Multiplex order channels across a shared subscriber pool per API instance or move fan-out to a dedicated edge push gateway. |
| Haversine distance at 20 km/h (`src/utils/haversine.ts`) | External road-routing API per ping | Zero external API latency, cost, or rate limits on the hot GPS path; accurately reflects 2-leg pre-pickup vs. 1-leg post-pickup geometry. | Ignores road network topology and live traffic. Add a cached road-routing ETA provider called on coarse movement intervals with Haversine fallback. |

### Single-Instance Free-Tier Tuning (0.1 vCPU)

Running Express, embedded BullMQ workers, outbox polling, reconciliation, and bcrypt in a single 0.1 vCPU container surfaced reverse-proxy `502` responses and connection bursts under heavy load. The following configuration knobs stabilized the deployment without altering transactional logic:

- `server.keepAliveTimeout = 65000` and `server.headersTimeout = 66000` in `src/api/server.ts` (aligns Node keep-alive above Render's proxy timeout vs. Node's 5s default).
- `PG_POOL_MAX = 10` (`2..50` validated) with `connectionTimeoutMillis = 15000` in `src/db/pool.ts` (prevents Supabase Session Pooler saturation and 2s connect timeouts).
- `WORKER_CONCURRENCY` (`1..20` validated, code default `2` in `src/config.ts`; tunable via Render dashboard env, e.g. `4`, to balance job throughput vs. event-loop responsiveness).
- `LOG_LEVEL` (read in `src/api/middleware/logging.ts`, code default `info`; setting `LOG_LEVEL=warn` in production reduces synchronous JSON logging CPU overhead under burst traffic).
- Batched login concurrency (`LOGIN_BATCH_SIZE = 5`) inside `scripts/simulator.ts` to avoid saturating 0.1 vCPU with simultaneous bcrypt hashes.

### Path to 10x Volume

1. Split API and worker processes (`RUN_EMBEDDED_WORKER=false`) and scale `tomato-live-worker` replicas horizontally behind Redis queues.
2. Add PgBouncer transaction pooling or read replicas for read-heavy endpoints (`GET /api/orders/:id`, `GET /api/ops/delays`) while routing all transactional writes to the primary.
3. Partition Redis geospatial keys by city / H3 grid cell and multiplex Redis Pub/Sub subscribers across concurrent SSE clients.
4. Integrate a cached road-routing ETA provider and archive cold `order_events` rows periodically to keep hot indexes compact.
