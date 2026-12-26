# Tomato Live: Build and Learning Plan

Prepared 26 December 2026. Submission: 27 December, 11:59 PM IST. Aim to submit by 10 PM.

## 1. The schedule you actually have

The 23 commits below are time-boxed at about 26 hours of your work, 16 of them for the core (C01 to C15). That is very tight for the time left, so the cut order matters. These are estimates, not measurements. Code and commands are in the Step-by-step guide tab.

| Checkpoint | Should be done | If you are behind |
| --- | --- | --- |
| Tonight, before sleep | C01 to C06, including a first deployment | Sleep anyway |
| 27 Dec, 2 PM | C07 to C13, the dispatch core | Drop C22 (console) |
| 27 Dec, 6 PM | C14 to C18, including the first bonus | Drop C20 (batching) |
| 27 Dec, 8 PM | C21 docs done, feature freeze | Drop C19 (surge); fix only blockers |

If the repository has no commits from 23 to 25 December, the roadmap’s five-date history cannot be met. Do not backdate. Commit as you finish, and say so honestly if asked.

## 2. Workflow for every feature

1. Read the concept (5 to 10 minutes).
2. Branch: `git switch -c feat/<name>`.
3. Write the code and its test.
4. Run the check. Do not commit a failing feature.
5. Explain it aloud without looking at the code.
6. Commit, merge into main with `git merge --no-ff`, and push.

Before each commit, read `git diff --staged`. Never stage `.env` or the two planning PDFs.

## 3. Stack decisions

- TypeScript, Express 5, Zod, on a Node LTS release your host supports.
- PostgreSQL through `pg` with plain SQL migrations, replacing Prisma. The critical paths need row locks and partial indexes, so raw SQL is simpler to explain.
- ioredis and BullMQ (`maxRetriesPerRequest: null` for workers).
- One package with `src/api`, `src/worker`, `src/modules`, `src/db`, `tests`, `scripts`, `web`. A monorepo costs setup time you do not have.
- Vitest and Supertest against real PostgreSQL and Redis.

## 4. Phase 1: foundation

| Commit | Build | Check before committing | Explain back | Hours |
| --- | --- | --- | --- | --- |
| C01 `chore: bootstrap TypeScript API` | Express app, `/health`, scripts, `.gitignore`, `.env.example`, README stub | Clean install; `/health` returns 200 | Request lifecycle | 1 |
| C02 `chore: add config, errors, logging and OpenAPI shell` | Docker Compose, env validation, request IDs, error envelope, `/ready`, `/docs` | App refuses to start without required config | Middleware order | 0.75 |
| C03 `feat(db): add schema and constraints` | Migrations from roadmap section 6, with `capacity >= 1` | Fresh migrate works; a second PENDING offer for one order fails | Why constraints beat app checks | 1.25 |
| C04 `chore(deploy): deploy API and worker skeletons` | Two services, managed Postgres and Redis | Public `/health`; worker logs a heartbeat | Why two processes | 1 |

## 5. Phase 2: identity and orders

From here, each commit also adds its endpoint to `/docs`.

| Commit | Build | Check before committing | Explain back | Hours |
| --- | --- | --- | --- | --- |
| C05 `feat(auth): add JWT roles and ownership` | Token signing, login, role guard | No token 401; wrong role 403 | Authentication vs authorization | 0.75 |
| C06 `feat(eval): seed evaluator actors` | Fixture endpoint, Redis GEO and heartbeat, one precomputed password hash | Exact response shape; riders online; 404 when flag off | TTL and GEO | 1 |
| C07 `feat(orders): add idempotent order creation` | Insert key with `ON CONFLICT DO NOTHING` first, then order, payment and event in one transaction | 10 parallel identical requests make 1 order; changed body 409 | Request fingerprint | 1.25 |
| C08 `feat(orders): add retrieval and state machine` | GET order, accept, ready, cancel; READY writes outbox | READY to DELIVERED rejected; unpaid accept 409 | State machines | 1.25 |
| C09 `feat(payments): verify signed webhooks` | `express.raw({type:'*/*'})` on this route, mounted before the JSON parser | Valid 200; tampered, stale, duplicate rejected | HMAC and replay | 1 |

## 6. Phase 3: location and dispatch

| Commit | Build | Check before committing | Explain back | Hours |
| --- | --- | --- | --- | --- |
| C10 `feat(riders): ingest location with heartbeat` | GEOADD, SET EX 60, location hash | Rider is ineligible after expiry | Why pings skip SQL | 0.75 |
| C11 `feat(dispatch): publish outbox to BullMQ` | Publisher and dispatch queue; job ID `dispatch-{outboxId}` | Stop the worker, mark READY, restart: job runs | Dual-write problem | 1 |
| C12 `feat(dispatch): reserve offers atomically` | Candidate search, locks, 30-second offer | 20 parallel jobs give 1 pending offer | Row locks | 1.5 |
| C13 `feat(offers): handle accept, decline and expiry` | Offer list, accept, decline, timeout job `timeout-{offerId}`, reconciler | Accept vs timeout race has one winner; late accept 409; flush Redis and offers still expire | Serialization point | 1.5 |
| C14 `feat(orders): pickup, delivery and release` | Rider transitions; free the slot once | Delivering twice decrements once | Capacity accounting | 0.5 |

## 7. Phase 4: proof, tracking and support

| Commit | Build | Check before committing | Explain back | Hours |
| --- | --- | --- | --- | --- |
| C15 `test: add dispatch simulator` | 100 riders, 300 orders, 120 seconds, pings, ignores, deliveries | 0 duplicate assignments, 0 capacity violations; record p50 and p95 | What the run proves and does not | 1.25 |
| C16 `feat(tracking): stream status, location and ETA` | SSE, Pub/Sub, keepalive, cleanup | Two clients get updates; reconnect gets a snapshot | Pub/Sub is not durable | 1.25 |
| C17 `feat(support): answer from server tools` | Four tools, model tool calling, coded classification, template fallback, ops delay endpoint | Another customer’s order is refused; stale location gives no ETA | Grounding | 1.75 |

## 8. Phase 5: hardening and release

| Commit | Build | Check before committing | Explain back | Hours |
| --- | --- | --- | --- | --- |
| C18 `feat(security): add rate limiting` | Lua sliding window, limits above evaluator load | 429 with `Retry-After`; simulator still passes | Why Lua is atomic | 0.5 |
| C19 `feat(dispatch): add surge-aware ranking` | Zone surge, scored candidates, ops view | Invariants pass with flag on and off | Fairness | 1 |
| C20 `feat(dispatch): batch two orders` | Compatibility rule, stop sequence, route endpoint | No rider above capacity; valid stop order | Detour limits | 2.5 |
| C21 `docs: add architecture and runbook` | README, ARCHITECTURE, AI\_USAGE, limitations | Fresh clone works from README | Trade-offs | 0.75 |
| C22 `feat(web): add demo console` (optional) | Single page with fetch-based SSE | Full journey in incognito | Why the UI holds no rules | 1.5 |
| C23 `chore: release v1.0.0` | Smoke tests, evidence, tag | Release checklist below | 20-minute walkthrough | 1 |

## 9. Deployment warning

On Render’s free tier, web services sleep after 15 idle minutes, there is no free background worker, and free Postgres expires 30 days after creation. A database created today would expire around 25 January. Use a paid always-on worker and a database that lasts past 31 January, or another host with those properties. Check that your Redis plan’s command quota can cope with BullMQ, and set `noeviction`.

## 10. Release checklist

- Public `/docs` and `/health` load in incognito.
- Deployed worker expires an offer after 30 seconds.
- Simulator report committed with its commit hash and where it ran.
- Git history holds no secrets.
- `ENABLE_EVAL_HOOKS=true` only on the contest deployment.
- Submission form filled before 10 PM.

## 11. Walkthrough rehearsal

Answer each in two minutes: two jobs see the same order; accept arrives as the offer times out; Redis restarts; a webhook is replayed; support has no location; traffic grows ten times. Name the lock, constraint or key in every answer.

# Step-by-step guide

Finish one step, run its check, commit, then start the next. Run each commit block on its feature branch, then `git switch main && git merge --no-ff <branch> && git push`.

## Phase 1: foundation (C01 to C04)

### C01 Bootstrap

**Learn:** a request passes through middleware in the order registered, then reaches a route.

```bash
mkdir tomato-live && cd tomato-live && git init -b main && npm init -y
npm i express zod pg ioredis bullmq jsonwebtoken bcryptjs pino swagger-ui-express
npm i -D typescript tsx vitest supertest @types/node @types/express @types/pg @types/jsonwebtoken @types/supertest @types/swagger-ui-express
npx tsc --init
```

Create `src/api/app.ts` (builds the app), `src/api/server.ts` (listens), `src/worker/index.ts`, `.gitignore` (`node_modules`, `.env`, `dist`, `*.pdf`) and `.env.example`. Add `dev:api`, `dev:worker`, `build` and `test` scripts.

**Check:** `curl localhost:3000/health` returns 200. **Commit:** `git add . && git commit -m "chore: bootstrap TypeScript API"`, then create the public GitHub repo and push.

### C02 Config, errors, logging, docs shell

**Learn:** fail at startup on bad config, not during a request.

Add `docker-compose.yml` with `postgres:17` and `redis:7` (`redis-server --maxmemory-policy noeviction`). Parse `process.env` with Zod in `src/config.ts`. Add a request-ID middleware, an `AppError(status, code, message)` class with one final error handler, `/ready` (pings both stores) and Swagger UI at `/docs`.

**Check:** removing `DATABASE_URL` stops startup. **Commit:** `chore: add config, errors, logging and OpenAPI shell`.

### C03 Schema

**Learn:** a constraint holds even when your code has a bug.

Put roadmap section 6 into `src/db/migrations/001_init.sql`, changing the rider capacity check to `capacity >= 1`. Write a tiny runner that applies files in order, and this helper used by every later step:

```ts
export async function withTx<T>(fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
```

**Check:** a second PENDING offer for one order raises a unique violation. **Commit:** `feat(db): add schema and constraints`.

### C04 Deploy early

Deploy two services from the same repo: `node dist/api/server.js` and `node dist/worker/index.js`. Set secrets in the host dashboard.

**Check:** public `/ready` returns 200. **Commit:** `chore(deploy): deploy API and worker skeletons`.

## Phase 2: identity and orders (C05 to C09)

Add each new endpoint to `/docs` in the same commit.

### C05 Auth and roles

**Learn:** authentication says who you are; authorization says what you may touch.

Sign JWTs `{sub, role}` with a 2-hour expiry. Write `requireAuth`, `requireRole(...roles)` and per-resource ownership queries. Add `/api/auth/login`.

**Check:** no token 401, wrong role 403, another customer’s order 404. **Commit:** `feat(auth): add JWT roles and ownership`.

### C06 Eval actors

**Learn:** GEO stores position; a TTL key stores freshness.

When `ENABLE_EVAL_HOOKS=true`, create users, restaurants and riders in one transaction with unique emails and one precomputed password hash. Return exactly the brief’s shape, where `id` is the rider or restaurant ID used in URLs. Place each within 2 km of `near` and write rider locations and heartbeats.

**Check:** calling twice works; flag off gives 404. **Commit:** `feat(eval): seed evaluator actors`.

### C07 Idempotent order creation

**Learn:** the key’s primary-key insert is the lock. A second request waits for the first to commit.

```ts
// inside withTx; hash = sha256 of the body with sorted keys
const ins = await c.query(
  `INSERT INTO idempotency_keys(scope,key,request_sha256,expires_at)
   VALUES($1,$2,$3, now() + interval '24 hours')
   ON CONFLICT DO NOTHING RETURNING key`, [customerId, key, hash]);
if (!ins.rowCount) {
  // SELECT the stored row: different hash -> 409, same hash -> return stored status and body
}
// insert order, PENDING payment, order_event; save the response on the key row
```

Convert rupees with `Math.round(total * 100)`.

**Check:** 10 parallel identical requests give 1 order; a changed body gives 409. **Commit:** `feat(orders): add idempotent order creation`.

### C08 State machine

**Learn:** one table of legal moves is easier to defend than scattered `if`s.

```ts
const NEXT = {
  PLACED: ['ACCEPTED', 'CANCELLED'], ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'], PICKED_UP: ['DELIVERED'],
  DELIVERED: [], CANCELLED: [],
} as const;
```

In one transaction: lock the order `FOR UPDATE`, check the move, the actor and payment, update, insert an event, and for READY insert an outbox row. Add GET order.

**Check:** every illegal pair returns 409. **Commit:** `feat(orders): add retrieval and state machine`.

### C09 Signed webhook

**Learn:** sign the exact bytes received; re-serialized JSON can differ.

```ts
function verify(raw: Buffer, header = '', secret: string, now = Date.now() / 1000) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header);
  if (!m || Math.abs(now - Number(m[1])) > 300) return false;
  const want = createHmac('sha256', secret).update(`${m[1]}.`).update(raw).digest();
  return timingSafeEqual(want, Buffer.from(m[2], 'hex'));
}
```

Then in one transaction: insert the event ID with `ON CONFLICT DO NOTHING` (no row means 409), lock the order, reject cancelled or mismatched amounts, mark both payment and order SUCCEEDED. Throwing rolls back the event ID too.

**Check:** valid, tampered, stale, duplicate, wrong amount. **Commit:** `feat(payments): verify signed webhooks`.

## Phase 3: location and dispatch (C10 to C14)

### C10 Location pings

**Learn:** 100 riders pinging every 5 seconds is 20 writes a second; Redis absorbs them without SQL row churn.

```ts
await redis.multi()
  .geoadd('city:1:riders:geo', lng, lat, riderId)   // longitude first
  .set(`rider:${riderId}:heartbeat`, Date.now(), 'EX', 60)
  .hset(`rider:${riderId}:location`, { lat, lng, ts: Date.now() })
  .expire(`rider:${riderId}:location`, 90)
  .exec();
```

**Check:** after 60 silent seconds the rider is not a candidate. **Commit:** `feat(riders): ingest location with heartbeat`.

### C11 Outbox and queue

**Learn:** you cannot commit to PostgreSQL and Redis atomically, so record the intent in SQL first.

Every 500 ms the worker selects unpublished rows `FOR UPDATE SKIP LOCKED LIMIT 50`, calls `queue.add` with `jobId: 'dispatch-' + row.id`, then sets `published_at`.

**Check:** mark READY with the worker stopped; the job runs after restart. **Commit:** `feat(dispatch): publish outbox to BullMQ`.

### C12 Atomic offer reservation

**Learn:** Redis suggests candidates; PostgreSQL decides.

Run `GEOSEARCH ... BYRADIUS 5 km ASC`, drop riders without a heartbeat or who already had this order, then try each:

```ts
await withTx(async c => {
  const o = (await c.query('SELECT status,payment_status FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
  if (o?.status !== 'READY' || o.payment_status !== 'SUCCEEDED') return 'skip';
  const busy = await c.query(`SELECT 1 FROM assignments WHERE order_id=$1
    UNION ALL SELECT 1 FROM offers WHERE order_id=$1 AND status='PENDING'`, [orderId]);
  if (busy.rowCount) return 'skip';
  const r = await c.query(`UPDATE riders SET reserved_offers = reserved_offers + 1
    WHERE id=$1 AND is_enabled AND active_orders + reserved_offers < capacity`, [riderId]);
  if (!r.rowCount) return 'full';
  const f = await c.query(`INSERT INTO offers(order_id,rider_id,expires_at)
    VALUES($1,$2, clock_timestamp() + interval '30 seconds') RETURNING id`, [orderId, riderId]);
  return f.rows[0].id;
});
```

After commit, add the delayed job `timeout-{offerId}`.

**Check:** 20 parallel calls give one pending offer. **Commit:** `feat(dispatch): reserve offers atomically`.

### C13 Accept, decline, expiry

**Learn:** the row lock is where the race is decided.

Accept: read the offer’s `order_id` without a lock; then lock order, offer, rider. Require order READY, offer PENDING and `clock_timestamp() < expires_at`, evaluated in SQL. Mark ACCEPTED, move one slot from reserved to active, insert the assignment, set `assigned_rider_id`. Otherwise 409.

Timeout and decline use the same locks, release the slot once and write a new dispatch outbox row. The reconciler expires overdue offers and re-queues unassigned READY orders.

```sql
SELECT id AS offer_id, order_id FROM offers
WHERE rider_id=$1 AND status='PENDING' AND expires_at > clock_timestamp();
```

**Check:** accept against timeout has one winner; late accept is 409. **Commit:** `feat(offers): handle accept, decline and expiry`.

### C14 Pickup and delivery

Only the assigned rider may move the order. On DELIVERED, update the assignment `WHERE status='ACTIVE'`; decrement `active_orders` only if that changed a row.

**Check:** delivering twice decrements once. **Commit:** `feat(orders): pickup, delivery and release`.

## Phase 4: proof, tracking and support (C15 to C17)

### C15 Simulator

Make riders, orders and duration command-line options. Use only public endpoints: seed, create, send a signed webhook, accept, ready, then ping, poll offers, ignore some, accept, pick up and deliver. Afterwards assert with SQL:

```sql
SELECT order_id FROM assignments GROUP BY order_id HAVING count(*) > 1;
SELECT id FROM riders WHERE active_orders + reserved_offers > capacity;
```

Run 100 riders, 300 orders, 120 seconds, and 100 riders with 200 orders.

**Check:** both queries return nothing. **Commit:** `test: add dispatch simulator`.

### C16 Live tracking

**Learn:** Pub/Sub forgets; the snapshot is how a reconnect catches up.

Check ownership, send `text/event-stream` headers, subscribe to `order:{id}:events` on a separate Redis connection, then send the snapshot. Publish status changes and pings from assigned riders, each with a recalculated ETA. Send `: keepalive` every 15 seconds and unsubscribe on close.

**Check:** `curl -N` shows the ETA change as the rider moves. **Commit:** `feat(tracking): stream status, location and ETA`.

### C17 AI support

**Learn:** the model chooses tools and words; code supplies every fact.

Use any provider with tool calling. Offer `get_order_status`, `get_order_timeline`, `get_latest_rider_location` and `classify_delay`. Bind the authorized order ID on the server and ignore any ID the model supplies. Allow at most 3 tool rounds with a timeout, then answer from a template. Add GET `/api/ops/delays` for admins.

**Check:** another customer’s order is refused; with the model key removed, a factual answer still returns. **Commit:** `feat(support): answer from server tools`.

## Phase 5: bonuses and release (C18 to C23)

### C18 Rate limiting

```lua
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[1])
return 1
```

Arguments are window in ms, limit and request ID. A 0 becomes 429 with `Retry-After`. Set limits above the simulator’s rates and exempt the eval hook.

**Check:** a burst gets 429; the simulator still passes. **Commit:** `feat(security): add rate limiting`.

### C19 Surge-aware ranking

Behind `SURGE_ENABLED`: surge is waiting orders divided by free slots. Score `distance_km + penalty * (active + reserved)`, penalty 1.0 normally and 0.3 in surge, radius 5 then 8 km. Lowest score is tried first; C12’s checks do not change. Add GET `/api/ops/surge`.

**Check:** simulator passes with the flag on and off. **Commit:** `feat(dispatch): add surge-aware ranking`.

### C20 Two-order batching

Behind `BATCHING_ENABLED`: prefer a rider holding one un-picked order whose restaurant is within 1 km and drop within 2 km. Add `route_stops(batch_id, order_id, kind, seq)` in a new migration, built at accept time as pickup, pickup, drop, drop. If an order is cancelled, remove its stops. Count earlier stops in the ETA.

**Check:** capacity never exceeds 2; each pickup precedes its drop. **Commit:** `feat(dispatch): batch two orders`.

### C21 to C23 Docs, console, release

README holds setup, live URL, curl journey, flags, simulator output and limitations. ARCHITECTURE answers the three walkthrough questions with a request-flow diagram. Build the console only if time remains. Then run the release checklist and `git tag v1.0.0 && git push --tags`.

**Commits:** `docs: add architecture and runbook`, `feat(web): add demo console`, `chore: release v1.0.0`.
