<div align="center">

<img src="./docs/assets/banner.svg" alt="Tomato Live: order dispatch and live tracking backend" width="100%">

<br>

[![TypeScript](https://img.shields.io/badge/TypeScript-7.1-3178C6?style=flat-square)](./tsconfig.json)
[![Express](https://img.shields.io/badge/Express-5.3-000000?style=flat-square)](./package.json)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?style=flat-square)](./src/db/migrations/001_init.sql)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=flat-square)](./src/redis/keys.ts)
[![BullMQ](https://img.shields.io/badge/BullMQ-6.9-1F2937?style=flat-square)](./src/worker/queues.ts)
[![Live API](https://img.shields.io/badge/Live%20API-Render%20Singapore-0F766E?style=flat-square)](https://tomato-live-api-txwt.onrender.com/docs)

**[Live API (Swagger)](https://tomato-live-api-txwt.onrender.com/docs)** &nbsp;·&nbsp; **[Health /ready](https://tomato-live-api-txwt.onrender.com/ready)** &nbsp;·&nbsp; **[Architecture](./ARCHITECTURE.md)** &nbsp;·&nbsp; **[AI Usage](./docs/AI_USAGE.md)**

[Evaluator guide](#evaluator-guide) &nbsp;|&nbsp; [How it works](#how-it-works) &nbsp;|&nbsp; [Guarantees](#guarantees) &nbsp;|&nbsp; [Evidence](#evidence) &nbsp;|&nbsp; [Run it](#run-it) &nbsp;|&nbsp; [Limitations](#limitations)

</div>

---

Tomato Live is the backend for a single-city food delivery service. A customer orders and pays, the restaurant prepares, the nearest free rider gets a 30-second offer, and the customer follows the rider live with an ETA.

It is built with Node.js, TypeScript, Express 5, PostgreSQL, Redis and BullMQ. **PostgreSQL decides** everything that must be correct. **Redis carries** what changes every few seconds.

<table>
<tr>
<td width="33%" valign="top">

### Safe dispatch
Row locks plus database constraints stop double assignment and over-capacity.

</td>
<td width="33%" valign="top">

### Live tracking
Redis GEO for rider pings, Server-Sent Events for status, location and ETA.

</td>
<td width="33%" valign="top">

### Trusted payments
Signed webhooks with replay protection gate order acceptance.

</td>
</tr>
</table>

## Evaluator guide

| Brief item | Status | Code | Tests |
| --- | --- | --- | --- |
| M1 Auth, roles, validation, one error format | Built | [auth](./src/api/middleware/auth.ts), [errors](./src/errors.ts) | [auth](./tests/auth.test.ts) |
| M2 State machine, idempotent orders | Built | [state machine](./src/modules/orders/stateMachine.ts), [orders](./src/modules/orders/service.ts) | [states](./tests/stateMachine.test.ts), [orders](./tests/orders.test.ts) |
| M3 Rider locations, 60s offline | Built | [location](./src/modules/riders/location.ts) | [location](./tests/location.test.ts) |
| M4 Dispatch under concurrency | Built | [dispatch](./src/modules/dispatch/service.ts), [offers](./src/modules/offers/service.ts) | [dispatch](./tests/dispatch.test.ts), [offer race](./tests/offerRace.test.ts) |
| M5 Live tracking and ETA (SSE) | Built | [tracking](./src/modules/tracking) | [tracking](./tests/tracking.test.ts) |
| M6 Signed payment webhook | Built | [webhook](./src/modules/payments/webhook.ts) | [webhook](./tests/webhook.test.ts) |
| M7 AI support and delay reasons | Built; uses a deterministic fallback when no model key is set | [support](./src/modules/support) | [support](./tests/support.test.ts) |
| G1 Dispatch race tests | Built | [tests](./tests) | [offer race](./tests/offerRace.test.ts) |
| G2 Simulator | Built; configurable riders and orders | [simulator](./scripts/simulator.ts) | [results](#benchmarks) |
| Bonus: rate limiting | Built | [Lua script](./src/redis/scripts/ratelimit.lua) | [rate limit](./tests/ratelimit.test.ts) |

The three walkthrough questions are answered in [ARCHITECTURE.md](./ARCHITECTURE.md#walkthrough-answers).

## How it works

### System map

<p align="center"><img src="./docs/assets/architecture.svg" alt="architecture diagram" width="100%"></p>

### Order lifecycle

<p align="center"><img src="./docs/assets/lifecycle.svg" alt="lifecycle diagram" width="100%"></p>

### From ready to assigned

<p align="center"><img src="./docs/assets/dispatch.svg" alt="dispatch diagram" width="100%"></p>

### Order journey through the API

| Step | Who | Call |
| :-: | --- | --- |
| 1 | Test harness | `POST /api/eval/actors` returns IDs and tokens |
| 2 | Customer | `POST /api/orders` with `Idempotency-Key` and `restaurant_id`, `total`, `delivery` |
| 3 | Payment | `POST /api/payments/webhook` with a signed `payment.succeeded` event |
| 4 | Restaurant | `POST /api/orders/:id/status` with `ACCEPTED`, then `READY` |
| 5 | Rider | `GET /api/riders/:id/offers`, then `POST .../offers/:offerId/accept` within 30 s |
| 6 | Customer | `GET /api/orders/:id/track` (SSE) |
| 7 | Rider | `POST /api/orders/:id/status` with `PICKED_UP`, then `DELIVERED` |

<details>
<summary><b>How to sign a webhook (bash)</b></summary>

```bash
BODY='{"id":"evt_001","type":"payment.succeeded","data":{"order_id":"<order-uuid>","amount":499}}'
T=$(date +%s)
SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $NF}')
curl -X POST "$BASE_URL/api/payments/webhook" -H "Content-Type: application/json" \
  -H "X-Signature: t=$T,v1=$SIG" -d "$BODY"
```

</details>

## Guarantees

- **Zero double-assignment & capacity safety:** Enforced in PostgreSQL via `UNIQUE(assignments.order_id)`, partial unique index `offers_pending_unique`, and `CHECK(active_orders + reserved_offers <= capacity)` with fixed `orders -> offers -> riders` lock ordering.
- **Reliable async dispatch:** Transitioning an order to `READY` inserts a `dispatch_outbox` row atomically; a 3-phase 500ms poller enqueues idempotent BullMQ jobs outside SQL locks, schedules 30-second offer timeouts, and recovers stuck state via a 5-second reconciler using `clock_timestamp()`.
- **Hot/cold geospatial ingestion:** Rider GPS pings write strictly to Redis (`GEOADD city:1:riders:geo`, 60s heartbeat TTL, 90s location TTL) with zero PostgreSQL reads or writes on 5-second updates.
- **Real-time SSE tracking & ETA:** `GET /api/orders/:id/track` authenticates before sending headers, subscribes to Redis Pub/Sub prior to reading the snapshot, streams live `location`/`eta`/`status` events with 15-second keep-alives, and computes 2-leg pre-pickup / 1-leg post-pickup Haversine ETA.
- **Hardened payment webhooks:** Raw UTF-8 HMAC-SHA256 verification (`crypto.timingSafeEqual`) before JSON parsing, 300-second replay window, atomic `event_id` deduplication, exact integer paise validation, and terminal `SUCCEEDED` payment guards.
- **Grounded AI support & sliding-window rate limiting:** `POST /api/support/ask` enforces ownership (`404`), binds `order_id` server-side across all DB/Redis tools with deterministic fallback, and protects routes via an atomic Redis Lua sliding-window limiter (`429 RATE_LIMITED` + `Retry-After`).

> [!TIP]
> The reasoning behind each one, including what happens when a rider accepts too late, is in the [walkthrough answers](./ARCHITECTURE.md#walkthrough-answers).

### Feature status

| Capability | Status | Key Endpoints / Notes |
| --- | --- | --- |
| Authentication & RBAC | Implemented | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` (JWT `HS256`, 4 roles, prod admin self-register guard) |
| Idempotent Orders & State Machine | Implemented | `POST /api/orders` (`Idempotency-Key` + SHA-256 fingerprint), `GET /api/orders/:id`, `POST /api/orders/:id/status` |
| Geospatial Location & Offline Detection | Implemented | `POST /api/riders/:id/location` (Redis-only `202`, self-ownership `403`, 60s heartbeat TTL) |
| Async Dispatch & Atomic Offers | Implemented | `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, `decline` (30s timeout + 5s reconciler) |
| Live SSE Tracking & ETA | Implemented | `GET /api/orders/:id/track` (`text/event-stream`, snapshot-first, 15s keep-alive, 20 km/h Haversine ETA) |
| Signed Payment Webhooks | Implemented | `POST /api/payments/webhook` (nested `{ id, type, data }` and flat payloads; gates `PLACED -> ACCEPTED`) |
| Grounded AI Support & Ops Delays | Implemented | `POST /api/support/ask` (max 3 tool rounds + deterministic fallback), `GET /api/ops/delays` (admin only) |
| Redis Lua Rate Limiting | Implemented | Flag-gated via `RATE_LIMITING_ENABLED`; exempts `/api/eval/*`, `/health`, `/ready`, `/docs`, `/api/payments/webhook` |
| Evaluation Seeding Hook | Implemented | `POST /api/eval/actors` (gated by `ENABLE_EVAL_HOOKS`; count mode returning JWTs and array mode) |
| Multi-city federation | Out of scope | Single city GEO index (`city:1:riders:geo`) |
| Surge-aware assignment | Out of scope | Flag reserved (`SURGE_ENABLED=false`) |
| Two-order route batching | Out of scope | Schema table reserved (`route_stops`), flag reserved (`BATCHING_ENABLED=false`) |
| Web / mobile frontend UI | Out of scope | Backend API and Swagger UI only |

## Evidence

### Live end-to-end verification

Verified against `https://tomato-live-api-txwt.onrender.com` after aligning `PAYMENT_WEBHOOK_SECRET` in the Render dashboard (`/health` `200`, `/ready` `200` connected):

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

<a id="benchmarks"></a>

### Load simulation

> [!IMPORTANT]
> No duplicate assignments or capacity violations were found in either run. The 100-rider burst did **not** complete on the free tier: the report shows 246 of 300 orders created and 4627 request errors.

Both runs executed against live Render (`700bce3`, Singapore free tier, 0.1 vCPU) and Supabase PostgreSQL (Singapore) strictly through public HTTP APIs, with SQL invariants queried directly after drain:

| Profile | Config | Throughput | Latency (p50 / p95) | Errors | SQL Invariants | Report |
| --- | --- | --- | --- | --- | --- | --- |
| Clean free-tier load check | `30` riders, `60` orders, `120s`, `ignore_rate=0.3` (`184.1s` elapsed) | `60` created, `60` paid, `60` ready, `62` accepted, `20` ignored, `61` delivered | `1626 ms` / `61704 ms` (`58` samples) | `0` | `0` duplicate assignments, `0` capacity violations | [simulator-clean-output.txt](./docs/benchmarks/simulator-clean-output.txt) |
| High-burst stress run | `100` riders, `300` orders, `120s`, `ignore_rate=0.3` (`397.15s` elapsed) | `246` created, `237` paid, `205` ready, `207` accepted, `81` ignored, `150` delivered | `9782 ms` / `77670 ms` (`204` samples) | `4627` (`fetch failed`) | `0` duplicate assignments, `0` capacity violations | [simulator-output.txt](./docs/benchmarks/simulator-output.txt) |

Under the 100-rider / 300-order burst, ~70+ req/s of concurrent GPS pings, offer polls, order transitions, and embedded worker jobs saturated the single 0.1 vCPU container and caused client-side `fetch failed` errors; PostgreSQL invariants remained intact at `0` duplicate assignments and `0` capacity violations across both runs. (In the clean run, client-side accepted/delivered counters reached `62`/`61` from overlapping concurrent poll ticks while authoritative SQL invariants verified `0` duplicate assignments.)

<details>
<summary>Raw simulator summary snippets (UTF-8 reports in <code>docs/benchmarks/</code>)</summary>

Clean free-tier run ([docs/benchmarks/simulator-clean-output.txt](./docs/benchmarks/simulator-clean-output.txt)):

```text
Commit: 700bce3
Environment: production (Render)
Config: riders=30, orders=60, duration=120s, ignore_rate=0.3
Elapsed: 184.1s
Orders created: 60 | paid: 60 | ready: 60 | accepted: 62 | ignored: 20 | delivered: 61 | Errors: 0
Dispatch Latency: samples=58, p50=1626 ms, p95=61704 ms
SQL Invariants: Duplicate assignments: 0 | Capacity violations: 0
```

High-burst stress run ([docs/benchmarks/simulator-output.txt](./docs/benchmarks/simulator-output.txt)):

```text
Commit: 700bce3
Environment: production (Render)
Config: riders=100, orders=300, duration=120s, ignore_rate=0.3
Elapsed: 397.15s
Orders created: 246 | paid: 237 | ready: 205 | accepted: 207 | ignored: 81 | delivered: 150 | Errors: 4627
Dispatch Latency: samples=204, p50=9782 ms, p95=77670 ms
SQL Invariants: Duplicate assignments: 0 | Capacity violations: 0
Error Samples: fetch failed (x5)
```

</details>

## Run it

<details>
<summary>Local setup, migrations, build & test commands</summary>

Prerequisites: Node.js 20+ (tested on 24.x), npm 9+, PostgreSQL 17, and Redis 7 (or Docker Compose via `docker-compose.yml`).

```bash
git clone https://github.com/showrayy28/Tomato_Live.git
cd Tomato_Live

npm install
cp .env.example .env      # populate local DB, Redis, JWT, and webhook values

docker compose up -d      # optional: starts local PostgreSQL and Redis
npm run migrate           # applies src/db/migrations/*.sql idempotently

# Terminal 1: API server
npm run dev:api

# Terminal 2: Background worker (omit when RUN_EMBEDDED_WORKER=true)
npm run dev:worker
```

Verification and production scripts:

```bash
npm run build         # Strict TypeScript compile to dist/
npm test              # Run Vitest unit & concurrency suite (16 files, 134 tests)
npm run start         # Run compiled API (dist/api/server.js)
npm run start:worker  # Run compiled standalone worker (dist/worker/index.js)
npm run migrate       # Run SQL migrations (src/db/migrations/runner.ts)
npm run simulator     # Run HTTP load simulator (scripts/simulator.ts)
```

Live end-to-end verification (never commit or paste secrets):

```powershell
$env:PAYMENT_WEBHOOK_SECRET = "<your-render-payment-webhook-secret>"
npx tsx scripts/verify-live.ts --base-url https://tomato-live-api-txwt.onrender.com
```

</details>

<details>
<summary>Full <code>.env.example</code> environment variable reference</summary>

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

</details>

<details>
<summary>End-to-end <code>curl</code> quick-start journey</summary>

1. Seed actors (requires `ENABLE_EVAL_HOOKS=true`):

```bash
curl -s -X POST http://localhost:3000/api/eval/actors \
  -H "Content-Type: application/json" \
  -d '{"riders":2,"restaurants":1,"customers":2,"near":{"lat":28.61,"lng":77.20},"rider_capacity":2}'
```

2. Authenticate an existing user:

```bash
curl -s -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@example.com","password":"your-password"}'
```

3. Create an idempotent order:

```bash
curl -s -X POST http://localhost:3000/api/orders \
  -H "Authorization: Bearer <customer-jwt>" \
  -H "Idempotency-Key: order-001" \
  -H "Content-Type: application/json" \
  -d '{"restaurant_id":"<restaurant-uuid>","total":499,"delivery":{"lat":28.62,"lng":77.21}}'
```

4. Poll pending rider offers (after signed payment webhook and restaurant `ACCEPTED` -> `READY`):

```bash
curl -s http://localhost:3000/api/riders/<rider-uuid>/offers \
  -H "Authorization: Bearer <rider-jwt>"
```

5. Stream live SSE tracking updates and ETA:

```bash
curl -N http://localhost:3000/api/orders/<order-uuid>/track \
  -H "Authorization: Bearer <customer-jwt>" \
  -H "Accept: text/event-stream"
```

</details>

## AI usage

Development used **Google Antigravity**, **Gemini**, and **ChatGPT** for architecture review, implementation workflows, debugging, and documentation. All generated artifacts were manually reviewed and validated via automated tests and live deployment checks. See [docs/AI_USAGE.md](./docs/AI_USAGE.md) for details.

## Limitations

- Surge-aware assignment and two-order batching are not implemented.
- The 100-rider / 300-order burst did not complete on the free tier (see [benchmarks](#benchmarks)).
- Single-city Redis GEO index (`city:1:riders:geo`) without geographic sharding.
- Approximate ETA computed from Haversine distance at a constant 20 km/h rather than road-network traffic data.
- Single-process free-tier hosting (0.1 vCPU) limits peak concurrent burst throughput; horizontal scaling requires setting `RUN_EMBEDDED_WORKER=false` and deploying dedicated worker replicas as detailed in [ARCHITECTURE.md](./ARCHITECTURE.md).

---

<div align="center">

ISC License &nbsp;·&nbsp; Built by [showrayy28](https://github.com/showrayy28) &nbsp;·&nbsp; [Back to top](#evaluator-guide)

</div>
