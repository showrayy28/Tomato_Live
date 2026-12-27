# Tomato Live

Tomato Live is a single-city food delivery dispatch and live order tracking backend built with Node.js, TypeScript, Express 5, PostgreSQL (`pg`), Redis (`ioredis`), and BullMQ. It prioritizes database-enforced dispatch correctness, low-latency geospatial tracking via a hot/cold Redis/PostgreSQL split, raw-body webhook authentication, and deterministic recovery under concurrency and worker restarts.

- **Live API:** https://tomato-live-api-txwt.onrender.com
- **OpenAPI / Swagger UI:** https://tomato-live-api-txwt.onrender.com/docs
- **Health:** https://tomato-live-api-txwt.onrender.com/health
- **Readiness (Postgres + Redis):** https://tomato-live-api-txwt.onrender.com/ready
- **System Architecture:** [ARCHITECTURE.md](./ARCHITECTURE.md)

## Core Engineering Guarantees

- **Zero double-assignment & capacity safety:** Enforced at the PostgreSQL layer via `UNIQUE(assignments.order_id)`, partial unique index `offers_pending_unique`, and `CHECK(active_orders + reserved_offers <= capacity)` alongside fixed `orders -> offers -> riders` row-lock ordering.
- **Reliable async dispatch:** Marking an order `READY` writes a `dispatch_outbox` row atomically; a 3-phase 500ms poller enqueues idempotent BullMQ jobs outside SQL locks, schedules 30-second offer timeouts, and recovers stuck state via a 5-second reconciler using `clock_timestamp()`.
- **Hot/cold geospatial ingestion:** Rider GPS pings write strictly to Redis (`GEOADD city:1:riders:geo`, 60s heartbeat TTL, 90s location TTL) with zero PostgreSQL reads or writes on 5-second updates.
- **Real-time SSE tracking & ETA:** `GET /api/orders/:id/track` authenticates before sending headers, subscribes to Redis Pub/Sub prior to reading the initial snapshot, streams live `location`/`eta`/`status` events with 15-second keep-alives, and computes 2-leg pre-pickup / 1-leg post-pickup Haversine ETA.
- **Hardened payment webhooks:** Raw UTF-8 HMAC-SHA256 verification (`crypto.timingSafeEqual`) before JSON parsing, 300-second replay window, atomic `event_id` deduplication, exact integer paise validation, and terminal `SUCCEEDED` payment guards.
- **Grounded AI support & sliding-window rate limiting:** `POST /api/support/ask` enforces ownership (`404`), binds `order_id` server-side across all DB/Redis tools with deterministic fallback, and protects routes using an atomic Redis Lua sliding-window limiter (`429 RATE_LIMITED` + `Retry-After`).

## Feature Status

| Capability | Status | Key Endpoints / Notes |
| --- | --- | --- |
| Authentication & RBAC | Implemented | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` (JWT `HS256`, 4 roles, prod admin self-register guard) |
| Idempotent Orders & State Machine | Implemented | `POST /api/orders` (`Idempotency-Key` + SHA-256 fingerprint), `GET /api/orders/:id`, `POST /api/orders/:id/status` |
| Geospatial Location & Offline Detection | Implemented | `POST /api/riders/:id/location` (Redis-only `202`, self-ownership `403`, 60s heartbeat TTL) |
| Async Dispatch & Atomic Offers | Implemented | `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, `decline` (30s timeout + 5s reconciler) |
| Live SSE Tracking & ETA | Implemented | `GET /api/orders/:id/track` (`text/event-stream`, snapshot-first, 15s keep-alive, 20 km/h Haversine ETA) |
| Signed Payment Webhooks | Implemented | `POST /api/payments/webhook` (supports nested `{ id, type, data }` and flat payloads; gates `PLACED -> ACCEPTED`) |
| Grounded AI Support & Ops Delays | Implemented | `POST /api/support/ask` (max 3 tool rounds + deterministic fallback), `GET /api/ops/delays` (admin only) |
| Redis Lua Rate Limiting | Implemented | Flag-gated via `RATE_LIMITING_ENABLED`; exempts `/api/eval/*`, `/health`, `/ready`, `/docs`, `/api/payments/webhook` |
| Evaluation Seeding Hook | Implemented | `POST /api/eval/actors` (gated by `ENABLE_EVAL_HOOKS`; supports count mode returning JWTs and array mode) |
| Multi-city federation | Out of scope | Single city GEO index (`city:1:riders:geo`) |
| Surge pricing & dynamic ranking | Out of scope | Flag reserved (`SURGE_ENABLED=false`) |
| Two-order route batching | Out of scope | Schema table reserved (`route_stops`), flag reserved (`BATCHING_ENABLED=false`) |
| Web / mobile frontend UI | Out of scope | Backend API and Swagger UI only |

## Verification & Load Testing

### Live End-to-End Verification (`scripts/verify-live.ts`)

After aligning `PAYMENT_WEBHOOK_SECRET` in the Render dashboard, all end-to-end checks passed against `https://tomato-live-api-txwt.onrender.com`:

| Check | Verified Behavior |
| --- | --- |
| Health, Readiness, Docs & Auth | `/health` `200`, `/ready` `200` (`187ms`, Postgres + Redis connected), `/docs` Swagger HTML, missing token `401`, wrong role `403` with uniform `{ error: { code, message, request_id } }` envelope |
| Actor Seeding Contract | `POST /api/eval/actors` count mode returns `201` with `{ id, token, capacity }` riders and `{ id, token }` restaurants/customers |
| Idempotency & State Machine | Duplicate `Idempotency-Key` replays same order `id`; changed payload returns `409`; unpaid `ACCEPTED` and illegal jumps return `409`; non-participant read returns `404` |
| Signed Payment Webhook | Bad signature / stale timestamp `401`, wrong amount `422`, valid `payment.succeeded` `200`, replay `409`, subsequent `PLACED -> ACCEPTED` `200` |
| Rider Location & Spoof Guard | Own location ping `202`; cross-rider spoof `403` |
| Async Dispatch & 30s Timeout | `READY` returns fast, offer arrives via `GET /api/riders/:id/offers` in `~1.3s`, accept `200`, repeat accept `409`, 31s wait expires offer and late accept returns `409` |
| Live SSE Tracking & Delivery | `text/event-stream` delivers `snapshot`, live `location`, and `eta` events; non-participant gets `404`; double `DELIVERED` returns `409` |
| AI Support & Ops Access | Owner `POST /api/support/ask` returns grounded `{ answer, category, evidence }` matching DB status; non-owner gets `404`; customer on `GET /api/ops/delays` gets `403` |
| Rate Limiting | `/api/eval/actors` exempt (`201`); burst on `POST /api/support/ask` triggers `429 RATE_LIMITED` with `Retry-After` |

Re-run against any target deployment (never commit or paste secrets):

```powershell
$env:PAYMENT_WEBHOOK_SECRET = "<your-render-payment-webhook-secret>"
npx tsx scripts/verify-live.ts --base-url https://tomato-live-api-txwt.onrender.com
```

### Load Simulation (`scripts/simulator.ts`)

`scripts/simulator.ts` drives the system strictly through public HTTP APIs, enforces batched login concurrency (`LOGIN_BATCH_SIZE = 5`), strips HTML/caps error samples at 200 characters, measures `p50`/`p95` dispatch latency, and checks SQL invariants directly when `DATABASE_URL` is provided.

| Profile | Config | Throughput | Latency (p50 / p95) | Errors | SQL Invariants | Evidence File |
| --- | --- | --- | --- | --- | --- | --- |
| Clean free-tier load check | `30` riders, `60` orders, `120s`, `ignore_rate=0.3` (`184.1s` elapsed) | `60` created, `60` paid, `60` ready, `62` accepted, `20` ignored, `61` delivered | `1626 ms` / `61704 ms` (`58` samples) | `0` | `0` duplicate assignments, `0` capacity violations | [simulator-clean-output.txt](./simulator-clean-output.txt) |
| High-burst stress run | `100` riders, `300` orders, `120s`, `ignore_rate=0.3` (`397.15s` elapsed) | `246` created, `237` paid, `205` ready, `207` accepted, `81` ignored, `150` delivered | `9782 ms` / `77670 ms` (`204` samples) | `4627` (`fetch failed`) | `0` duplicate assignments, `0` capacity violations | [simulator-output.txt](./simulator-output.txt) |

Both runs executed against live Render (`700bce3`, Singapore free tier, 0.1 vCPU) and Supabase PostgreSQL (Singapore). Under the 100-rider / 300-order burst, ~70+ req/s of concurrent GPS pings, offer polls, order transitions, and embedded worker jobs saturated the single 0.1 vCPU container and caused client-side `fetch failed` errors; PostgreSQL invariants remained intact at `0` duplicate assignments and `0` capacity violations across both runs. (In the clean run, client-side accepted/delivered counters reached `62`/`61` from overlapping concurrent poll ticks while authoritative SQL invariants verified `0` duplicate assignments.)

## Local Setup, Environment & Quick Start

### Prerequisites

- Node.js 20+ (tested on 24.x) and npm 9+
- PostgreSQL 17 and Redis 7 (local install or Docker Compose via `docker-compose.yml`)

### Install, Configure & Run

```bash
git clone https://github.com/showrayy28/Tomato_Live.git
cd Tomato_Live

npm install
cp .env.example .env      # fill in local DB, Redis, JWT, and webhook values

docker compose up -d      # optional: starts local PostgreSQL and Redis
npm run migrate           # applies src/db/migrations/*.sql idempotently

# Terminal 1: API server
npm run dev:api

# Terminal 2: Background worker (not needed when RUN_EMBEDDED_WORKER=true)
npm run dev:worker
```

### Environment Variables (`.env.example`)

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | Runtime mode (`development` \| `production` \| `test`) |
| `PORT` | No | `3000` | Express HTTP listen port |
| `LOG_LEVEL` | No | `info` | Pino log level (`warn` recommended under burst traffic) |
| `DATABASE_URL` | Yes | — | PostgreSQL connection URL (auto-SSL in prod or `sslmode=require`) |
| `PG_POOL_MAX` | No | `10` | Max `pg` pool connections (`2..50`) |
| `REDIS_URL` | Yes | — | Redis or TLS `rediss://` URL (`noeviction` recommended) |
| `JWT_SECRET` | Yes | — | HS256 JWT signing secret (minimum 32 characters) |
| `PAYMENT_WEBHOOK_SECRET` | Yes | — | Raw-body HMAC-SHA256 webhook secret (`WEBHOOK_SECRET` legacy alias accepted) |
| `WORKER_CONCURRENCY` | No | `2` | BullMQ dispatch/timeout worker concurrency (`1..20`) |
| `RUN_EMBEDDED_WORKER` | No | `false` | Set `true` to run background workers inside the API process |
| `ENABLE_EVAL_HOOKS` | No | `false` | Gates `POST /api/eval/actors` (`404` when `false`) |
| `ALLOW_ADMIN_SELF_REGISTER` | No | `false` | Keep `false` in production |
| `RATE_LIMITING_ENABLED` | No | `false` | Enables Redis Lua sliding-window rate limiting |
| `SURGE_ENABLED` | No | `false` | Reserved feature flag (not active) |
| `BATCHING_ENABLED` | No | `false` | Reserved feature flag (not active) |
| `OPENAI_API_KEY` | No | `""` | Optional OpenAI-compatible key; blank uses deterministic fallback |
| `LLM_BASE_URL` | No | `https://api.openai.com/v1` | OpenAI/Groq-compatible chat completions base URL |
| `LLM_MODEL` | No | `gpt-4o-mini` | Model identifier for `POST /api/support/ask` |
| `LLM_TIMEOUT_MS` | No | `30000` | Abort timeout for LLM requests in milliseconds |

### Scripts

```bash
npm run build         # Strict TypeScript compile to dist/
npm test              # Run Vitest unit & concurrency suite
npm run start         # Run compiled API (dist/api/server.js)
npm run start:worker  # Run compiled standalone worker (dist/worker/index.js)
npm run migrate       # Run SQL migrations (src/db/migrations/runner.ts)
npm run simulator     # Run HTTP load simulator (scripts/simulator.ts)
```

### Quick-Start `curl` Examples

Seed actors (requires `ENABLE_EVAL_HOOKS=true`):

```bash
curl -s -X POST http://localhost:3000/api/eval/actors \
  -H "Content-Type: application/json" \
  -d '{"riders":2,"restaurants":1,"customers":2,"near":{"lat":28.61,"lng":77.20},"rider_capacity":2}'
```

Authenticate an existing user:

```bash
curl -s -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@example.com","password":"your-password"}'
```

Create an idempotent order:

```bash
curl -s -X POST http://localhost:3000/api/orders \
  -H "Authorization: Bearer <customer-jwt>" \
  -H "Idempotency-Key: order-001" \
  -H "Content-Type: application/json" \
  -d '{"restaurant_id":"<restaurant-uuid>","total":499,"delivery":{"lat":28.62,"lng":77.21}}'
```

## AI Usage

Development used **Google Antigravity**, **Gemini**, and **ChatGPT** for architecture review, implementation workflows, debugging, and documentation. All generated artifacts were reviewed and validated via automated tests and live deployment checks. See [AI_USAGE.md](./AI_USAGE.md) for details.

## Known Limitations

- Single-city Redis GEO index (`city:1:riders:geo`) without geographic sharding.
- Approximate ETA computed from Haversine distance at a constant 20 km/h rather than road-network traffic data.
- Single-process free-tier hosting (0.1 vCPU) limits peak concurrent burst throughput; horizontal scaling requires setting `RUN_EMBEDDED_WORKER=false` and deploying dedicated worker replicas as detailed in [ARCHITECTURE.md](./ARCHITECTURE.md).

## License

ISC
