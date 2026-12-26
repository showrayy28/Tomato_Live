# Tomato Live: Product Requirements v2

Revised 26 December 2026. Submission: 27 December, 11:59 PM IST.

This follows the official problem statement, keeps its paths and test hooks exactly, and settles the contradictions in v1.0. Anything marked **Assumed** is not specified by the official brief.

## 1. Product and success criteria

Tomato Live is a single-city food-order dispatch backend. A customer orders and pays, the restaurant prepares, a rider is offered the job for 30 seconds, and the customer tracks it live. PostgreSQL holds business truth, Redis holds live location and fan-out, and a worker runs dispatch.

The product is judged on these:

- One order is never assigned twice, and a rider never exceeds capacity.
- A repeated order request creates one order. A changed payload under the same key gets 409.
- Forged, stale and replayed payment webhooks change nothing.
- A rider silent for more than 60 seconds is never offered an order.
- Support answers only from database and Redis facts.
- `/docs` and the live deployment work from an incognito window.

## 2. Scope

| Tier | Contents | Rule |
| --- | --- | --- |
| Mandatory | M1 to M7, `/docs`, deployment | Build first |
| Good to have | G1 race tests, G2 simulator | Race tests ship with each feature |
| Bonus | Rate limiting, then surge-aware assignment, then 2-order batching | Each behind a flag, live only if tests stay green |
| Optional | Web console | The API is what is tested; build last |
| Out | Multi-city, real payment provider | Future design only |

Rate limiting comes first because it is the cheapest working bonus. Batching comes last because stop ordering adds the most risk.

## 3. Problems found in v1.0 and the roadmap

| Problem | Decision |
| --- | --- |
| The roadmap says ACCEPTED may require an assigned rider, but dispatch starts at READY | ACCEPTED needs payment only. No rider is needed until PICKED\_UP |
| Heartbeat is rechecked inside the dispatch transaction, yet no Redis calls are allowed under SQL locks | Check heartbeat just before BEGIN. Recheck capacity and enabled flag under lock |
| Payment must match a pending payment record, but nothing creates one | Order creation inserts the PENDING payment in the same transaction |
| Capacity is capped at 1 or 2 by the schema, while the fixture passes it as input | Validate 1 to 10 in the API; the database checks `capacity >= 1` |
| Job key `dispatch:offer:{id}:timeout` contains colons | BullMQ rejects most custom IDs with colons. Use `timeout-{offerId}` |
| A fixed per-order job ID would make retries vanish, since BullMQ ignores an ID it already holds | Use one ID per attempt: `dispatch-{outboxId}` |
| The nearest rider who ignores an offer would be picked again | Exclude riders who declined or expired for that order; reset after all are tried |
| A lost Redis job leaves an offer PENDING or an order stuck | A reconciler in the worker scans SQL every 5 seconds |
| Browser `EventSource` cannot send an Authorization header | The console reads SSE with `fetch` streaming. No tokens in URLs |
| 100 riders with capacity 2 give 200 slots for 300 orders | The simulator must also pick up and deliver, or at least 100 orders wait |
| v1.0 contains the webhook secret value | Keep both PDFs out of the public repo |

## 4. Roles

| Role | May | May not |
| --- | --- | --- |
| Customer | Create, read, track and ask about own orders | See others’ orders or set status |
| Restaurant | Accept and mark ready its own paid orders | Assign riders |
| Rider | Ping location, handle own offers, pick up and deliver assigned orders | Touch another rider’s offers |
| Admin | Cancel with a reason | Change anything without an audit event |

Every route checks both role and ownership.

## 5. API contract

| Endpoint | Input | Result and errors |
| --- | --- | --- |
| POST `/api/orders` | `Idempotency-Key`; **Assumed** `{restaurant_id, total, items?, delivery:{lat,lng}}` | 201 `{id,status,total}`; 409 on changed payload |
| GET `/api/orders/:id` | Participant token | `{id,status,total}`; 404 if not yours |
| POST `/api/orders/:id/status` | **Assumed** `{status, reason?}` | 409 on illegal transition or unpaid |
| POST `/api/riders/:id/location` | **Assumed** `{lat,lng,timestamp?}` | 202; 403 for another rider |
| GET `/api/riders/:id/offers` | Rider token | Exactly `{offers:[{offer_id,order_id}]}`, pending and unexpired only |
| POST `/api/riders/:id/offers/:offerId/accept` | Rider token | 200; 409 if expired or closed |
| GET `/api/orders/:id/track` | Participant token | SSE: `snapshot`, `status`, `location`, `eta` |
| POST `/api/payments/webhook` | Raw body, `X-Signature` | 200; 401 bad or stale; 409 duplicate; 422 mismatch |
| POST `/api/support/ask` | **Assumed** `{order_id, question}` | `{answer, category, evidence}` |
| POST `/api/eval/actors` | Fixture body from v1.0 | Exact v1.0 response; 404 when flag is off |
| GET `/docs` | None | Swagger UI |

Additions that do not rename anything: POST `.../offers/:offerId/decline`, POST `/api/auth/login` for the demo, GET `/health` and `/ready`.

Errors use `{error:{code,message,request_id,details}}`. `total` is rupees in the API and integer paise in the database.

## 6. State rules

| From | To | Actor and condition |
| --- | --- | --- |
| PLACED | ACCEPTED | Restaurant owner; payment SUCCEEDED |
| ACCEPTED | READY | Restaurant owner; writes a dispatch outbox row |
| READY | PICKED\_UP | Assigned rider |
| PICKED\_UP | DELIVERED | Assigned rider; frees one capacity slot |
| PLACED, ACCEPTED, READY | CANCELLED | Customer while PLACED, admin otherwise; frees any reservation |

Offers go from PENDING to exactly one of ACCEPTED, DECLINED or EXPIRED. These are final. **Assumed:** cancelling a paid order records that a refund is due; no refund is sent.

## 7. Dispatch design

1. The READY transaction writes the status, an order event and an outbox row together.
2. The publisher reads unpublished rows with `FOR UPDATE SKIP LOCKED` and queues a job. Publishing twice is harmless.
3. The worker finds riders within 5 km (configurable), filters by heartbeat and past offers, and tries the nearest first.
4. In one transaction it locks the order then the rider, checks capacity, increments `reserved_offers` and creates a 30-second offer.
5. Accept and timeout both lock order, offer, rider in that order, then read `clock_timestamp()`. Accept needs time before expiry; timeout needs time at or after it.
6. Accept moves one slot from reserved to active and inserts the assignment.

Use `clock_timestamp()` for `expires_at` too, because `now()` is frozen at transaction start and lock waits would shorten the offer.

Three database guards back this up: unique `assignments.order_id`, a partial unique index for one PENDING offer per order, and `CHECK(active_orders + reserved_offers <= capacity)`.

## 8. Payments, location, tracking and support

- Webhook: verify HMAC-SHA256 of `<t>.<raw bytes>` with a timing-safe compare and a 5-minute window. Insert the event ID and update payment in one transaction, so a rejected event leaves no trace.
- Location: GEOADD (longitude first), heartbeat with 60-second expiry, latest-location hash. No SQL write per ping.
- Tracking: send a snapshot on every connect, then Pub/Sub events and a keepalive every 15 seconds.
- ETA: Haversine distance at an assumed 20 km/h, labelled approximate. Before pickup it covers both legs; after pickup, rider to customer. No ETA if the location is stale.
- Delay category, first match wins: PAYMENT\_PENDING, RIDER\_NOT\_ASSIGNED (READY over 2 minutes), RESTAURANT\_PREPARATION\_DELAY (ACCEPTED over 20 minutes), RIDER\_LOCATION\_STALE, TRAVEL\_ETA\_EXCEEDED, UNKNOWN. CUSTOMER\_ACTION\_REQUIRED stays unused until a real rule exists.
- A language model answers through real tool calls, as M7 asks. Code computes the category, and a template answers if the model is unavailable. Ops reads delay reasons from GET \`/api/ops/delays\`.

## 9. Non-functional requirements and risks

- Secrets come from environment variables. Logs hide tokens, signatures and exact coordinates.
- Claim only measured results. 50,000 orders a day is a design target, not a tested figure.
- Hosting must run the worker continuously and keep the database alive through 31 January. A free database that expires after 30 days, created today, would expire before then.
- Redis needs the `noeviction` policy for BullMQ. The reconciler covers lost jobs after a restart.

## 10. Unspecified in the official brief

The brief gives no request bodies for order creation, status or location, so accept tolerant input and keep output strict:

- Orders: accept `restaurant_id` or `restaurantId`, and `total` or `amount`, or sum `items` of price times quantity. A missing delivery point defaults near the restaurant.
- Status: `{status}`, sent with a restaurant, rider, customer or admin token as the transition allows.
- Location: `{lat,lng}`, also accepting `{latitude,longitude}`.
- Duplicate webhook: 409. `total` is rupees.

## 11. Where the points are

| Area | Points | What earns them |
| --- | --- | --- |
| Dispatch under concurrency (M4) | 20 | Locks, constraints, simulator evidence |
| State machine and idempotency (M2) | 15 | Transition tests, parallel duplicate test |
| Realtime tracking and ETA (M5) | 15 | SSE snapshot, live events, changing ETA |
| API design and auth (M1) | 10 | Roles, validation, one error shape, `/docs` |
| Location store (M3) | 10 | Redis GEO, TTL offline detection |
| Payment webhook (M6) | 10 | Forged, stale, replayed all rejected |
| AI support (M7) | 10 | Tool calls, no invented status |
| Engineering (G1, G2) | 10 | Race tests, live deployment, docs |
| Bonus | +30 | Any bonus feature, working live |

## 12. Bonus design

- **Rate limiting:** Redis sliding window in Lua, keyed by user. Limits stay well above the evaluator’s load; the eval hook is exempt. Returns 429 with `Retry-After`.
- **Surge-aware assignment:** zone is a grid cell of about 1 km. Surge is waiting orders divided by free slots. Score riders by distance plus a load penalty; during surge, lower the penalty and widen the radius from 5 to 8 km. GET `/api/ops/surge` shows it working.
- **Batching:** a rider with one order not yet picked up is preferred for a second when restaurants are within 1 km and drops within 2 km. Stops are pickup, pickup, drop, drop, shown at GET `/api/riders/:id/route`. Capacity checks are unchanged.

The simulator runs both loads: 100 riders with 300 orders in 2 minutes (evaluator) and 200 orders with 100 moving riders (G2).
