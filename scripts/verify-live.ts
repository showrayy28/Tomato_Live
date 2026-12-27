import { randomUUID } from 'crypto';
import { config as loadEnv } from 'dotenv';
import { computeWebhookSignature } from '../src/modules/payments/webhook.js';

loadEnv();

interface GateResult {
  gate: string;
  name: string;
  status: 'PASS' | 'FAIL';
  details: string[];
}

interface HttpResult {
  status: number;
  headers: Headers;
  text: string;
  elapsedMs: number;
  json: unknown;
}

interface EvalTokenActor {
  id: string;
  token: string;
}

interface EvalTokenRider {
  id: string;
  token: string;
  capacity: number;
}

interface EvalActorsResponse {
  riders: EvalTokenRider[];
  restaurants: EvalTokenActor[];
  customers: EvalTokenActor[];
}

interface OrderSummary {
  id: string;
  status: string;
  total: number;
}

interface OffersResponse {
  offers: Array<{ offer_id: string; order_id: string }>;
}

interface SupportResponse {
  answer: string;
  category: string;
  evidence: string[];
}

interface SseEvent {
  event: string;
  data: string;
}

const DEFAULT_BASE_URL = 'https://tomato-live-api-txwt.onrender.com';
const NEAR = { lat: 28.61, lng: 77.2 };
const OFFER_POLL_TIMEOUT_MS = 25_000;
const OFFER_POLL_INTERVAL_MS = 750;
const OFFER_EXPIRY_WAIT_MS = 31_000;
const SSE_EVENT_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 25_000;
const HEALTH_REQUEST_TIMEOUT_MS = 45_000;
const SUPPORT_BURST_MAX = 40;
const SUPPORT_BURST_BATCH = 5;

function parseBaseUrl(argv: string[]): string {
  const index = argv.indexOf('--base-url');
  const raw =
    index !== -1 && argv[index + 1]
      ? argv[index + 1]
      : process.env.BASE_URL?.trim() || DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, '');
}

function getWebhookSecret(): string {
  const secret =
    process.env.PAYMENT_WEBHOOK_SECRET?.trim() || process.env.WEBHOOK_SECRET?.trim();
  if (!secret) {
    throw new Error(
      'Missing PAYMENT_WEBHOOK_SECRET (or WEBHOOK_SECRET) in environment / .env'
    );
  }
  return secret;
}

function previewBody(text: string, maxLen = 180): string {
  const cleaned = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen)}...`;
}

function tryParseJson(text: string): unknown {
  if (text.trim().length === 0) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function hasUniformErrorEnvelope(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.error)) {
    return false;
  }
  const err = body.error;
  return (
    typeof err.code === 'string' &&
    err.code.length > 0 &&
    typeof err.message === 'string' &&
    err.message.length > 0 &&
    typeof err.request_id === 'string' &&
    err.request_id.length > 0
  );
}

function getErrorCode(body: unknown): string | undefined {
  if (isRecord(body) && isRecord(body.error) && typeof body.error.code === 'string') {
    return body.error.code;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  options: {
    token?: string;
    headers?: Record<string, string>;
    body?: string | Record<string, unknown>;
    timeoutMs?: number;
  } = {}
): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let bodyStr: string | undefined;
  if (typeof options.body === 'string') {
    bodyStr = options.body;
    if (!headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  } else if (options.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    if (!headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: bodyStr,
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  const elapsedMs = Date.now() - startedAt;

  return {
    status: response.status,
    headers: response.headers,
    text,
    elapsedMs,
    json: tryParseJson(text),
  };
}

function signWebhookHeader(rawBody: string, secret: string, timestampSec: number): string {
  const digest = computeWebhookSignature(Buffer.from(rawBody, 'utf8'), timestampSec, secret);
  return `t=${timestampSec},v1=${digest.toString('hex')}`;
}

function assertEvalActorsShape(body: unknown): asserts body is EvalActorsResponse {
  assertCondition(isRecord(body), 'Eval response is not a JSON object');
  assertCondition(Array.isArray(body.riders), 'Eval response missing riders array');
  assertCondition(
    Array.isArray(body.restaurants),
    'Eval response missing restaurants array'
  );
  assertCondition(Array.isArray(body.customers), 'Eval response missing customers array');

  for (const r of body.riders) {
    assertCondition(
      isRecord(r) &&
        typeof r.id === 'string' &&
        typeof r.token === 'string' &&
        typeof r.capacity === 'number',
      'Rider item missing { id, token, capacity }'
    );
  }
  for (const rest of body.restaurants) {
    assertCondition(
      isRecord(rest) && typeof rest.id === 'string' && typeof rest.token === 'string',
      'Restaurant item missing { id, token }'
    );
  }
  for (const cust of body.customers) {
    assertCondition(
      isRecord(cust) && typeof cust.id === 'string' && typeof cust.token === 'string',
      'Customer item missing { id, token }'
    );
  }
}

function assertOrderSummary(body: unknown): asserts body is OrderSummary {
  assertCondition(
    isRecord(body) &&
      typeof body.id === 'string' &&
      typeof body.status === 'string' &&
      typeof body.total === 'number',
    `Expected order summary { id, status, total }, got: ${JSON.stringify(body)}`
  );
}

function assertOffersShape(body: unknown): asserts body is OffersResponse {
  assertCondition(isRecord(body) && Array.isArray(body.offers), 'Expected { offers: [] }');
  for (const offer of body.offers) {
    assertCondition(
      isRecord(offer) &&
        typeof offer.offer_id === 'string' &&
        typeof offer.order_id === 'string',
      `Expected offer item { offer_id, order_id }, got: ${JSON.stringify(offer)}`
    );
  }
}

function assertSupportShape(body: unknown): asserts body is SupportResponse {
  assertCondition(
    isRecord(body) &&
      typeof body.answer === 'string' &&
      typeof body.category === 'string' &&
      Array.isArray(body.evidence) &&
      body.evidence.every((item) => typeof item === 'string'),
    `Expected { answer, category, evidence: string[] }, got: ${JSON.stringify(body)}`
  );
}

async function pollForOrderOffer(
  baseUrl: string,
  riders: EvalTokenRider[],
  targetOrderId: string
): Promise<{ rider: EvalTokenRider; offerId: string; pollMs: number }> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < OFFER_POLL_TIMEOUT_MS) {
    for (const rider of riders) {
      const res = await request(baseUrl, 'GET', `/api/riders/${rider.id}/offers`, {
        token: rider.token,
      });
      if (res.status !== 200) {
        continue;
      }
      assertOffersShape(res.json);
      const match = res.json.offers.find((item) => item.order_id === targetOrderId);
      if (match) {
        return { rider, offerId: match.offer_id, pollMs: Date.now() - startedAt };
      }
    }
    await sleep(OFFER_POLL_INTERVAL_MS);
  }

  throw new Error(
    `No offer arrived for order ${targetOrderId} within ${OFFER_POLL_TIMEOUT_MS}ms`
  );
}

function parseSseChunk(block: string): SseEvent | null {
  let event = 'message';
  const dataLines: string[] = [];

  for (const line of block.split(/\r?\n/)) {
    if (line.length === 0 || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trim());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }
  return { event, data: dataLines.join('\n') };
}

async function createAndPayOrder(
  baseUrl: string,
  webhookSecret: string,
  customer: EvalTokenActor,
  restaurant: EvalTokenActor,
  total: number
): Promise<OrderSummary> {
  const idempotencyKey = `verify-live-${randomUUID()}`;
  const createRes = await request(baseUrl, 'POST', '/api/orders', {
    token: customer.token,
    headers: { 'Idempotency-Key': idempotencyKey },
    body: {
      restaurant_id: restaurant.id,
      total,
      delivery: { lat: 28.62, lng: 77.21 },
    },
  });
  assertCondition(
    createRes.status === 201,
    `Create order expected 201, got ${createRes.status}: ${previewBody(createRes.text)}`
  );
  assertOrderSummary(createRes.json);
  const order = createRes.json;

  const eventId = `evt_live_${randomUUID()}`;
  const rawBody = JSON.stringify({
    id: eventId,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const webhookRes = await request(baseUrl, 'POST', '/api/payments/webhook', {
    headers: { 'X-Signature': signWebhookHeader(rawBody, webhookSecret, nowSec) },
    body: rawBody,
  });
  assertCondition(
    webhookRes.status === 200,
    `Webhook pay expected 200, got ${webhookRes.status}: ${previewBody(webhookRes.text)}`
  );

  const acceptRes = await request(baseUrl, 'POST', `/api/orders/${order.id}/status`, {
    token: restaurant.token,
    body: { status: 'ACCEPTED' },
  });
  assertCondition(
    acceptRes.status === 200,
    `Order accept expected 200, got ${acceptRes.status}: ${previewBody(acceptRes.text)}`
  );

  return order;
}

function recordResult(
  results: GateResult[],
  gate: string,
  name: string,
  status: 'PASS' | 'FAIL',
  details: string[]
): void {
  results.push({ gate, name, status, details });
  console.log(`\n[${status}] ${gate} — ${name}`);
  for (const detail of details) {
    console.log(`  - ${detail}`);
  }
}

function printSummaryTable(results: GateResult[]): void {
  const gateWidth = 6;
  const nameWidth = 44;
  const statusWidth = 8;

  const line = `${'-'.repeat(gateWidth)}+-${'-'.repeat(nameWidth)}-+${'-'.repeat(statusWidth)}`;
  console.log('\n================ LIVE VERIFICATION SUMMARY ================');
  console.log(
    `${'Gate'.padEnd(gateWidth)}| ${'Check'.padEnd(nameWidth)} | ${'Status'.padEnd(statusWidth)}`
  );
  console.log(line);

  let passed = 0;
  for (const row of results) {
    if (row.status === 'PASS') {
      passed += 1;
    }
    console.log(
      `${row.gate.padEnd(gateWidth)}| ${row.name.slice(0, nameWidth).padEnd(nameWidth)} | ${row.status.padEnd(statusWidth)}`
    );
  }
  console.log(line);
  console.log(`TOTAL: ${passed}/${results.length} PASS`);
  console.log('===========================================================');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function run(): Promise<void> {
  const baseUrl = parseBaseUrl(process.argv.slice(2));
  const webhookSecret = getWebhookSecret();
  const results: GateResult[] = [];

  console.log('=== Tomato Live Production Audit ===');
  console.log(`Base URL: ${baseUrl}`);
  console.log(`Timestamp: ${new Date().toISOString()}`);

  let actors: EvalActorsResponse | null = null;
  let order1: OrderSummary | null = null;
  let order1IdempotencyKey = '';
  let order1Payload: Record<string, unknown> = {};
  let order1Rider: EvalTokenRider | null = null;
  let order1OfferId: string | null = null;

  // --- Gate 1 (part A): Health, Readiness, Docs, 401 envelope ---
  const gate1Details: string[] = [];
  let gate1PartAOk = false;
  try {
    const healthRes = await request(baseUrl, 'GET', '/health', {
      timeoutMs: HEALTH_REQUEST_TIMEOUT_MS,
    });
    assertCondition(
      healthRes.status === 200,
      `GET /health expected 200, got ${healthRes.status} (${healthRes.elapsedMs}ms): ${previewBody(healthRes.text)}`
    );
    gate1Details.push(`GET /health -> 200 (${healthRes.elapsedMs}ms)`);

    const readyRes = await request(baseUrl, 'GET', '/ready');
    assertCondition(
      readyRes.status === 200 &&
        isRecord(readyRes.json) &&
        readyRes.json.postgres === 'connected' &&
        readyRes.json.redis === 'connected',
      `GET /ready expected 200 connected, got ${readyRes.status}: ${previewBody(readyRes.text)}`
    );
    gate1Details.push(
      `GET /ready -> 200 postgres=${String(readyRes.json.postgres)} redis=${String(readyRes.json.redis)} (${readyRes.elapsedMs}ms)`
    );

    const docsRes = await request(baseUrl, 'GET', '/docs/');
    assertCondition(
      docsRes.status === 200 && docsRes.text.toLowerCase().includes('swagger'),
      `GET /docs/ expected 200 Swagger HTML, got ${docsRes.status}: ${previewBody(docsRes.text)}`
    );
    gate1Details.push(`GET /docs/ -> 200 Swagger HTML (${docsRes.elapsedMs}ms)`);

    const docsRedirectCheck = await fetch(`${baseUrl}/docs`, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
    });
    const docsRedirectText = await docsRedirectCheck.text();
    assertCondition(
      docsRedirectCheck.status === 200 && docsRedirectText.toLowerCase().includes('swagger'),
      `GET /docs expected 200 Swagger HTML, got ${docsRedirectCheck.status}`
    );
    gate1Details.push(`GET /docs (follow) -> ${docsRedirectCheck.status} Swagger HTML`);

    const unauthRes = await request(baseUrl, 'GET', `/api/orders/${randomUUID()}`);
    assertCondition(
      unauthRes.status === 401 && hasUniformErrorEnvelope(unauthRes.json),
      `Unauthenticated GET /api/orders/:id expected 401 + envelope, got ${unauthRes.status}: ${previewBody(unauthRes.text)}`
    );
    gate1Details.push(
      `Unauth GET /api/orders/:id -> 401 code=${getErrorCode(unauthRes.json)} (envelope OK)`
    );
    gate1PartAOk = true;
  } catch (err: unknown) {
    gate1Details.push(`ERROR: ${errorMessage(err)}`);
  }

  // --- Gate 2: Eval Hook Contract (Official Count Format) ---
  try {
    const details: string[] = [];
    const evalRes = await request(baseUrl, 'POST', '/api/eval/actors', {
      body: {
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: NEAR,
        rider_capacity: 2,
      },
    });
    assertCondition(
      evalRes.status === 201,
      `POST /api/eval/actors expected 201, got ${evalRes.status}: ${previewBody(evalRes.text)}`
    );
    assertEvalActorsShape(evalRes.json);
    assertCondition(
      evalRes.json.riders.length === 2 &&
        evalRes.json.restaurants.length === 1 &&
        evalRes.json.customers.length === 2,
      `Unexpected actor counts: riders=${evalRes.json.riders.length}, restaurants=${evalRes.json.restaurants.length}, customers=${evalRes.json.customers.length}`
    );
    actors = evalRes.json;
    details.push(
      `POST /api/eval/actors -> 201 riders=${actors.riders.length} (caps=${actors.riders.map((r) => r.capacity).join(',')}) restaurants=${actors.restaurants.length} customers=${actors.customers.length} (${evalRes.elapsedMs}ms)`
    );
    details.push('Exact { id, token, capacity } / { id, token } shapes verified');
    recordResult(results, 'G2', 'Eval Hook Contract (Count Mode)', 'PASS', details);
  } catch (err: unknown) {
    recordResult(results, 'G2', 'Eval Hook Contract (Count Mode)', 'FAIL', [
      errorMessage(err),
    ]);
  }

  // --- Gate 1 (part B): Wrong-role 403 + uniform envelope ---
  if (gate1PartAOk && actors) {
    try {
      const wrongRoleRes = await request(baseUrl, 'POST', '/api/orders', {
        token: actors.riders[0].token,
        headers: { 'Idempotency-Key': `verify-wrong-role-${randomUUID()}` },
        body: { restaurant_id: actors.restaurants[0].id, total: 100 },
      });
      assertCondition(
        wrongRoleRes.status === 403 && hasUniformErrorEnvelope(wrongRoleRes.json),
        `Wrong role POST /api/orders expected 403 + envelope, got ${wrongRoleRes.status}: ${previewBody(wrongRoleRes.text)}`
      );
      gate1Details.push(
        `Rider POST /api/orders -> 403 code=${getErrorCode(wrongRoleRes.json)} (envelope OK)`
      );
      recordResult(results, 'G1', 'M1 Health, Ready, Docs & Auth', 'PASS', gate1Details);
    } catch (err: unknown) {
      gate1Details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G1', 'M1 Health, Ready, Docs & Auth', 'FAIL', gate1Details);
    }
  } else {
    if (!actors) {
      gate1Details.push('Skipped 403 check because Gate 2 did not yield actors');
    }
    recordResult(results, 'G1', 'M1 Health, Ready, Docs & Auth', 'FAIL', gate1Details);
  }

  // --- Gate 3: M2 Idempotency & State Machine ---
  if (actors) {
    const details: string[] = [];
    try {
      order1IdempotencyKey = `verify-live-order1-${randomUUID()}`;
      order1Payload = {
        restaurant_id: actors.restaurants[0].id,
        total: 499,
        delivery: { lat: 28.62, lng: 77.21 },
      };

      const createRes = await request(baseUrl, 'POST', '/api/orders', {
        token: actors.customers[0].token,
        headers: { 'Idempotency-Key': order1IdempotencyKey },
        body: order1Payload,
      });
      assertCondition(
        createRes.status === 201,
        `Create order expected 201, got ${createRes.status}: ${previewBody(createRes.text)}`
      );
      assertOrderSummary(createRes.json);
      order1 = createRes.json;
      details.push(
        `POST /api/orders -> 201 id=${order1.id} status=${order1.status} total=${order1.total}`
      );

      const replayRes = await request(baseUrl, 'POST', '/api/orders', {
        token: actors.customers[0].token,
        headers: { 'Idempotency-Key': order1IdempotencyKey },
        body: order1Payload,
      });
      assertCondition(
        (replayRes.status === 200 || replayRes.status === 201) &&
          isRecord(replayRes.json) &&
          replayRes.json.id === order1.id,
        `Replay expected same id ${order1.id}, got ${replayRes.status}: ${previewBody(replayRes.text)}`
      );
      details.push(
        `Repeat same key+body -> ${replayRes.status} replayed id=${String(replayRes.json.id)}`
      );

      const conflictRes = await request(baseUrl, 'POST', '/api/orders', {
        token: actors.customers[0].token,
        headers: { 'Idempotency-Key': order1IdempotencyKey },
        body: { ...order1Payload, total: 599 },
      });
      assertCondition(
        conflictRes.status === 409,
        `Changed body with same key expected 409, got ${conflictRes.status}: ${previewBody(conflictRes.text)}`
      );
      details.push(`Repeat same key+changed body -> 409 (${getErrorCode(conflictRes.json)})`);

      const otherCustomerRes = await request(baseUrl, 'GET', `/api/orders/${order1.id}`, {
        token: actors.customers[1].token,
      });
      assertCondition(
        otherCustomerRes.status === 404,
        `Customer 2 GET /api/orders/:id expected 404, got ${otherCustomerRes.status}: ${previewBody(otherCustomerRes.text)}`
      );
      details.push('Customer 2 GET /api/orders/:id -> 404');

      const unpaidAcceptRes = await request(
        baseUrl,
        'POST',
        `/api/orders/${order1.id}/status`,
        {
          token: actors.restaurants[0].token,
          body: { status: 'ACCEPTED' },
        }
      );
      assertCondition(
        unpaidAcceptRes.status === 409,
        `PLACED->ACCEPTED before payment expected 409, got ${unpaidAcceptRes.status}: ${previewBody(unpaidAcceptRes.text)}`
      );
      details.push(
        `PLACED->ACCEPTED unpaid -> 409 (${getErrorCode(unpaidAcceptRes.json)})`
      );

      const illegalJumpRes = await request(
        baseUrl,
        'POST',
        `/api/orders/${order1.id}/status`,
        {
          token: actors.restaurants[0].token,
          body: { status: 'DELIVERED' },
        }
      );
      assertCondition(
        illegalJumpRes.status === 409,
        `PLACED->DELIVERED expected 409, got ${illegalJumpRes.status}: ${previewBody(illegalJumpRes.text)}`
      );
      details.push(`PLACED->DELIVERED jump -> 409 (${getErrorCode(illegalJumpRes.json)})`);

      recordResult(results, 'G3', 'M2 Idempotency & State Machine', 'PASS', details);
    } catch (err: unknown) {
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G3', 'M2 Idempotency & State Machine', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G3', 'M2 Idempotency & State Machine', 'FAIL', [
      'Skipped: Gate 2 failed',
    ]);
  }

  // --- Gate 4: M6 Signed Payment Webhook (Official Nested Shape) ---
  if (actors && order1) {
    const details: string[] = [];
    try {
      const eventId = `evt_live_${randomUUID()}`;
      const nowSec = Math.floor(Date.now() / 1000);
      const validBody = JSON.stringify({
        id: eventId,
        type: 'payment.succeeded',
        data: { order_id: order1.id, amount: order1.total },
      });

      const badSigRes = await request(baseUrl, 'POST', '/api/payments/webhook', {
        headers: { 'X-Signature': `t=${nowSec},v1=${'0'.repeat(64)}` },
        body: validBody,
      });
      assertCondition(
        badSigRes.status === 401,
        `Bad signature expected 401, got ${badSigRes.status}: ${previewBody(badSigRes.text)}`
      );
      details.push(`Bad X-Signature -> 401 (${getErrorCode(badSigRes.json)})`);

      const staleTs = nowSec - 600;
      const staleRes = await request(baseUrl, 'POST', '/api/payments/webhook', {
        headers: { 'X-Signature': signWebhookHeader(validBody, webhookSecret, staleTs) },
        body: validBody,
      });
      assertCondition(
        staleRes.status === 401,
        `Stale timestamp expected 401, got ${staleRes.status}: ${previewBody(staleRes.text)}`
      );
      details.push(`Stale timestamp (now-600s) -> 401 (${getErrorCode(staleRes.json)})`);

      const wrongAmtBody = JSON.stringify({
        id: `evt_live_amt_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: order1.id, amount: order1.total + 1 },
      });
      const wrongAmtRes = await request(baseUrl, 'POST', '/api/payments/webhook', {
        headers: { 'X-Signature': signWebhookHeader(wrongAmtBody, webhookSecret, nowSec) },
        body: wrongAmtBody,
      });
      assertCondition(
        wrongAmtRes.status === 422,
        `Wrong amount expected 422, got ${wrongAmtRes.status}: ${previewBody(wrongAmtRes.text)}`
      );
      details.push(`Wrong amount -> 422 (${getErrorCode(wrongAmtRes.json)})`);

      const validRes = await request(baseUrl, 'POST', '/api/payments/webhook', {
        headers: { 'X-Signature': signWebhookHeader(validBody, webhookSecret, nowSec) },
        body: validBody,
      });
      assertCondition(
        validRes.status === 200,
        `Valid webhook expected 200, got ${validRes.status}: ${previewBody(validRes.text)}`
      );
      details.push(`Valid payment.succeeded (${eventId}) -> 200`);

      const replayRes = await request(baseUrl, 'POST', '/api/payments/webhook', {
        headers: { 'X-Signature': signWebhookHeader(validBody, webhookSecret, nowSec) },
        body: validBody,
      });
      assertCondition(
        replayRes.status === 409,
        `Replay webhook expected 409, got ${replayRes.status}: ${previewBody(replayRes.text)}`
      );
      details.push(`Replay same event id -> 409 (${getErrorCode(replayRes.json)})`);

      const acceptRes = await request(baseUrl, 'POST', `/api/orders/${order1.id}/status`, {
        token: actors.restaurants[0].token,
        body: { status: 'ACCEPTED' },
      });
      assertCondition(
        acceptRes.status === 200,
        `PLACED->ACCEPTED after payment expected 200, got ${acceptRes.status}: ${previewBody(acceptRes.text)}`
      );
      details.push('PLACED->ACCEPTED after payment -> 200');

      recordResult(results, 'G4', 'M6 Signed Payment Webhook', 'PASS', details);
    } catch (err: unknown) {
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G4', 'M6 Signed Payment Webhook', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G4', 'M6 Signed Payment Webhook', 'FAIL', [
      'Skipped: Gate 2/3 failed',
    ]);
  }

  // --- Gate 5: M3 Location Ping & Spoof Guard ---
  if (actors) {
    const details: string[] = [];
    try {
      const ping1 = await request(
        baseUrl,
        'POST',
        `/api/riders/${actors.riders[0].id}/location`,
        {
          token: actors.riders[0].token,
          body: { lat: 28.6105, lng: 77.2005 },
        }
      );
      assertCondition(
        ping1.status === 202,
        `Rider 1 location ping expected 202, got ${ping1.status}: ${previewBody(ping1.text)}`
      );
      details.push(`Rider 1 ping own URL -> 202 (${ping1.elapsedMs}ms)`);

      const ping2 = await request(
        baseUrl,
        'POST',
        `/api/riders/${actors.riders[1].id}/location`,
        {
          token: actors.riders[1].token,
          body: { lat: 28.611, lng: 77.201 },
        }
      );
      assertCondition(
        ping2.status === 202,
        `Rider 2 location ping expected 202, got ${ping2.status}: ${previewBody(ping2.text)}`
      );
      details.push(`Rider 2 ping own URL -> 202 (${ping2.elapsedMs}ms)`);

      const spoofRes = await request(
        baseUrl,
        'POST',
        `/api/riders/${actors.riders[0].id}/location`,
        {
          token: actors.riders[1].token,
          body: { lat: 28.611, lng: 77.201 },
        }
      );
      assertCondition(
        spoofRes.status === 403,
        `Rider 2 spoofing Rider 1 location expected 403, got ${spoofRes.status}: ${previewBody(spoofRes.text)}`
      );
      details.push(`Rider 2 spoof Rider 1 URL -> 403 (${getErrorCode(spoofRes.json)})`);

      recordResult(results, 'G5', 'M3 Location Ping & Spoof Guard', 'PASS', details);
    } catch (err: unknown) {
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G5', 'M3 Location Ping & Spoof Guard', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G5', 'M3 Location Ping & Spoof Guard', 'FAIL', [
      'Skipped: Gate 2 failed',
    ]);
  }

  // --- Gate 6: M4 Async Dispatch, Offer Shape, Accept & 31s Timeout ---
  if (actors && order1) {
    const details: string[] = [];
    try {
      const readyRes = await request(baseUrl, 'POST', `/api/orders/${order1.id}/status`, {
        token: actors.restaurants[0].token,
        body: { status: 'READY' },
      });
      assertCondition(
        readyRes.status === 200,
        `Order 1 READY expected 200, got ${readyRes.status}: ${previewBody(readyRes.text)}`
      );
      details.push(`Order 1 ACCEPTED->READY -> 200 (${readyRes.elapsedMs}ms)`);

      const offer1 = await pollForOrderOffer(baseUrl, actors.riders, order1.id);
      order1Rider = offer1.rider;
      order1OfferId = offer1.offerId;
      details.push(
        `Offer 1 arrived via GET /api/riders/:id/offers in ${offer1.pollMs}ms (shape OK, offer_id=${offer1.offerId})`
      );

      const accept1 = await request(
        baseUrl,
        'POST',
        `/api/riders/${order1Rider.id}/offers/${order1OfferId}/accept`,
        { token: order1Rider.token }
      );
      assertCondition(
        accept1.status === 200,
        `Offer 1 accept expected 200, got ${accept1.status}: ${previewBody(accept1.text)}`
      );
      details.push(`Offer 1 accept -> 200 (${accept1.elapsedMs}ms)`);

      const repeatAccept = await request(
        baseUrl,
        'POST',
        `/api/riders/${order1Rider.id}/offers/${order1OfferId}/accept`,
        { token: order1Rider.token }
      );
      assertCondition(
        repeatAccept.status === 409,
        `Repeat accept expected 409, got ${repeatAccept.status}: ${previewBody(repeatAccept.text)}`
      );
      details.push(`Offer 1 repeat accept -> 409 (${getErrorCode(repeatAccept.json)})`);

      // Refresh both riders' heartbeats so Order 2 dispatches cleanly
      await request(baseUrl, 'POST', `/api/riders/${actors.riders[0].id}/location`, {
        token: actors.riders[0].token,
        body: { lat: 28.6105, lng: 77.2005 },
      });
      await request(baseUrl, 'POST', `/api/riders/${actors.riders[1].id}/location`, {
        token: actors.riders[1].token,
        body: { lat: 28.611, lng: 77.201 },
      });

      const order2 = await createAndPayOrder(
        baseUrl,
        webhookSecret,
        actors.customers[0],
        actors.restaurants[0],
        349
      );
      const ready2Res = await request(baseUrl, 'POST', `/api/orders/${order2.id}/status`, {
        token: actors.restaurants[0].token,
        body: { status: 'READY' },
      });
      assertCondition(
        ready2Res.status === 200,
        `Order 2 READY expected 200, got ${ready2Res.status}: ${previewBody(ready2Res.text)}`
      );

      const offer2 = await pollForOrderOffer(baseUrl, actors.riders, order2.id);
      details.push(
        `Order 2 (${order2.id}) offer arrived in ${offer2.pollMs}ms (offer_id=${offer2.offerId}); waiting 31s for expiry...`
      );
      console.log('  ...waiting 31 seconds for live embedded worker timeout...');
      await sleep(OFFER_EXPIRY_WAIT_MS);

      const offersAfterExpiry = await request(
        baseUrl,
        'GET',
        `/api/riders/${offer2.rider.id}/offers`,
        { token: offer2.rider.token }
      );
      assertCondition(
        offersAfterExpiry.status === 200,
        `GET offers after expiry expected 200, got ${offersAfterExpiry.status}`
      );
      assertOffersShape(offersAfterExpiry.json);
      const stillVisible = offersAfterExpiry.json.offers.some(
        (item) => item.offer_id === offer2.offerId
      );
      assertCondition(
        !stillVisible,
        `Offer ${offer2.offerId} is still visible in GET /offers after 31s`
      );
      details.push(`Offer 2 absent from GET /offers after 31s`);

      const lateAccept = await request(
        baseUrl,
        'POST',
        `/api/riders/${offer2.rider.id}/offers/${offer2.offerId}/accept`,
        { token: offer2.rider.token }
      );
      assertCondition(
        lateAccept.status === 409,
        `Late accept after 31s expected 409, got ${lateAccept.status}: ${previewBody(lateAccept.text)}`
      );
      details.push(
        `Offer 2 late accept after 31s -> 409 (${getErrorCode(lateAccept.json)})`
      );

      recordResult(results, 'G6', 'M4 Dispatch, Offer & 31s Timeout', 'PASS', details);
    } catch (err: unknown) {
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G6', 'M4 Dispatch, Offer & 31s Timeout', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G6', 'M4 Dispatch, Offer & 31s Timeout', 'FAIL', [
      'Skipped: Gate 2/3/4 failed',
    ]);
  }

  // --- Gate 7: M5 Live SSE Tracking, ETA & Delivery ---
  if (actors && order1 && order1Rider) {
    const details: string[] = [];
    const sseAbort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const nonParticipantRes = await request(
        baseUrl,
        'GET',
        `/api/orders/${order1.id}/track`,
        { token: actors.customers[1].token }
      );
      assertCondition(
        nonParticipantRes.status === 404,
        `Non-participant SSE expected 404, got ${nonParticipantRes.status}: ${previewBody(nonParticipantRes.text)}`
      );
      details.push('Non-participant GET /api/orders/:id/track -> 404');

      const sseRes = await fetch(`${baseUrl}/api/orders/${order1.id}/track`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${actors.customers[0].token}`,
          Accept: 'text/event-stream',
        },
        signal: sseAbort.signal,
      });
      const contentType = sseRes.headers.get('content-type') ?? '';
      assertCondition(
        sseRes.status === 200 && contentType.includes('text/event-stream'),
        `SSE expected 200 text/event-stream, got ${sseRes.status} content-type=${contentType}`
      );
      assertCondition(sseRes.body !== null, 'SSE response body is null');
      details.push(`SSE connected -> 200 (${contentType})`);

      reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let sawSnapshot = false;
      let sawLocation = false;
      let sawEta = false;
      let pingSent = false;
      const deadline = Date.now() + SSE_EVENT_TIMEOUT_MS;

      while (Date.now() < deadline && !(sawSnapshot && sawLocation && sawEta)) {
        const readPromise = reader.read();
        const timeoutPromise = sleep(Math.max(100, deadline - Date.now())).then(() => ({
          done: true as const,
          value: undefined,
        }));
        const chunk = await Promise.race([readPromise, timeoutPromise]);
        if (chunk.done || !chunk.value) {
          break;
        }

        buffer += decoder.decode(chunk.value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          const parsed = parseSseChunk(part);
          if (!parsed) {
            continue;
          }
          if (parsed.event === 'snapshot' && !sawSnapshot) {
            const payload = tryParseJson(parsed.data);
            assertCondition(
              isRecord(payload) && payload.order_id === order1.id,
              `Invalid snapshot payload: ${parsed.data}`
            );
            sawSnapshot = true;
            details.push(`Received SSE event: snapshot (status=${String(payload.status)})`);
            if (!pingSent) {
              pingSent = true;
              const livePing = await request(
                baseUrl,
                'POST',
                `/api/riders/${order1Rider.id}/location`,
                {
                  token: order1Rider.token,
                  body: { lat: 28.6145, lng: 77.2045 },
                }
              );
              assertCondition(
                livePing.status === 202,
                `Live SSE rider ping expected 202, got ${livePing.status}`
              );
            }
          } else if (parsed.event === 'location' && !sawLocation) {
            sawLocation = true;
            details.push(`Received SSE event: location (${previewBody(parsed.data, 100)})`);
          } else if (parsed.event === 'eta' && !sawEta) {
            sawEta = true;
            details.push(`Received SSE event: eta (${previewBody(parsed.data, 120)})`);
          }
        }
      }

      assertCondition(sawSnapshot, 'Did not receive SSE snapshot event');
      assertCondition(sawLocation, 'Did not receive live SSE location event');
      assertCondition(sawEta, 'Did not receive live SSE eta event');

      sseAbort.abort();
      await reader.cancel().catch(() => {});
      reader = null;

      const pickupRes = await request(
        baseUrl,
        'POST',
        `/api/orders/${order1.id}/status`,
        {
          token: order1Rider.token,
          body: { status: 'PICKED_UP' },
        }
      );
      assertCondition(
        pickupRes.status === 200,
        `READY->PICKED_UP expected 200, got ${pickupRes.status}: ${previewBody(pickupRes.text)}`
      );
      details.push('Order 1 READY->PICKED_UP -> 200');

      const deliverRes = await request(
        baseUrl,
        'POST',
        `/api/orders/${order1.id}/status`,
        {
          token: order1Rider.token,
          body: { status: 'DELIVERED' },
        }
      );
      assertCondition(
        deliverRes.status === 200,
        `PICKED_UP->DELIVERED expected 200, got ${deliverRes.status}: ${previewBody(deliverRes.text)}`
      );
      details.push('Order 1 PICKED_UP->DELIVERED -> 200');

      const deliverAgain = await request(
        baseUrl,
        'POST',
        `/api/orders/${order1.id}/status`,
        {
          token: order1Rider.token,
          body: { status: 'DELIVERED' },
        }
      );
      assertCondition(
        deliverAgain.status === 409,
        `Second DELIVERED expected 409, got ${deliverAgain.status}: ${previewBody(deliverAgain.text)}`
      );
      details.push(
        `Order 1 second DELIVERED -> 409 (${getErrorCode(deliverAgain.json)})`
      );

      recordResult(results, 'G7', 'M5 SSE Tracking, ETA & Delivery', 'PASS', details);
    } catch (err: unknown) {
      sseAbort.abort();
      if (reader) {
        await reader.cancel().catch(() => {});
      }
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G7', 'M5 SSE Tracking, ETA & Delivery', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G7', 'M5 SSE Tracking, ETA & Delivery', 'FAIL', [
      'Skipped: Gate 6 did not assign Order 1',
    ]);
  }

  // --- Gate 8: M7 Grounded AI Support & Ops Delays ---
  if (actors && order1) {
    const details: string[] = [];
    try {
      const ownerRes = await request(baseUrl, 'POST', '/api/support/ask', {
        token: actors.customers[0].token,
        body: {
          order_id: order1.id,
          question: 'What is the current status of my order?',
        },
      });
      assertCondition(
        ownerRes.status === 200,
        `Support ask as owner expected 200, got ${ownerRes.status}: ${previewBody(ownerRes.text)}`
      );
      assertSupportShape(ownerRes.json);
      const matchesStatus = ownerRes.json.evidence.some((e) =>
        e.includes('status=DELIVERED')
      );
      assertCondition(
        matchesStatus,
        `Support evidence did not match DELIVERED: ${JSON.stringify(ownerRes.json.evidence)}`
      );
      details.push(
        `Owner POST /api/support/ask -> 200 category=${ownerRes.json.category} evidence=${JSON.stringify(ownerRes.json.evidence)}`
      );

      const otherRes = await request(baseUrl, 'POST', '/api/support/ask', {
        token: actors.customers[1].token,
        body: {
          order_id: order1.id,
          question: 'Show me this order status',
        },
      });
      assertCondition(
        otherRes.status === 404,
        `Customer 2 POST /api/support/ask expected 404, got ${otherRes.status}: ${previewBody(otherRes.text)}`
      );
      details.push('Customer 2 POST /api/support/ask -> 404');

      const opsRes = await request(baseUrl, 'GET', '/api/ops/delays', {
        token: actors.customers[0].token,
      });
      assertCondition(
        opsRes.status === 403,
        `Customer GET /api/ops/delays expected 403, got ${opsRes.status}: ${previewBody(opsRes.text)}`
      );
      details.push(`Customer GET /api/ops/delays -> 403 (${getErrorCode(opsRes.json)})`);

      recordResult(results, 'G8', 'M7 Grounded AI Support & Ops', 'PASS', details);
    } catch (err: unknown) {
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G8', 'M7 Grounded AI Support & Ops', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G8', 'M7 Grounded AI Support & Ops', 'FAIL', [
      'Skipped: Gate 2/3 failed',
    ]);
  }

  // --- Gate 9: B1 Live Rate Limiting (Run LAST on dedicated check) ---
  if (actors && order1) {
    const details: string[] = [];
    try {
      const exemptRes = await request(baseUrl, 'POST', '/api/eval/actors', {
        body: { riders: 0, restaurants: 0, customers: 1, near: NEAR },
      });
      assertCondition(
        exemptRes.status === 201,
        `POST /api/eval/actors should be exempt (201), got ${exemptRes.status}: ${previewBody(exemptRes.text)}`
      );
      details.push('POST /api/eval/actors exempt -> 201');

      // Use Customer 2 against Order 1 (returns fast 404 with zero LLM call, still counts toward 30/min limit)
      let hit429 = false;
      let retryAfter = '';
      let sent = 0;
      let errorCode = '';
      const statusCounts = new Map<number, number>();

      while (sent < SUPPORT_BURST_MAX && !hit429) {
        const batchCount = Math.min(SUPPORT_BURST_BATCH, SUPPORT_BURST_MAX - sent);
        const batchPromises: Array<Promise<HttpResult>> = [];
        for (let i = 0; i < batchCount; i += 1) {
          batchPromises.push(
            request(baseUrl, 'POST', '/api/support/ask', {
              token: actors.customers[1].token,
              body: { order_id: order1.id, question: `rate limit probe ${sent + i}` },
            })
          );
        }
        const batchResults = await Promise.all(batchPromises);
        sent += batchResults.length;

        for (const res of batchResults) {
          statusCounts.set(res.status, (statusCounts.get(res.status) ?? 0) + 1);
          if (res.status === 429) {
            hit429 = true;
            retryAfter = res.headers.get('retry-after') ?? '';
            errorCode = getErrorCode(res.json) ?? '';
          }
        }
      }

      const summary = Array.from(statusCounts.entries())
        .map(([code, count]) => `${code}x${count}`)
        .join(', ');
      assertCondition(
        hit429,
        `Did not hit 429 after ${sent} support requests (statuses: ${summary})`
      );
      assertCondition(
        errorCode === 'RATE_LIMITED',
        `Expected error code RATE_LIMITED, got ${errorCode || 'none'}`
      );
      assertCondition(
        retryAfter.length > 0 && Number(retryAfter) >= 1,
        `Expected valid Retry-After header, got "${retryAfter}"`
      );
      details.push(
        `Support burst (${sent} reqs): statuses=[${summary}] -> 429 code=${errorCode} Retry-After=${retryAfter}s`
      );

      recordResult(results, 'G9', 'B1 Live Rate Limiting', 'PASS', details);
    } catch (err: unknown) {
      details.push(`ERROR: ${errorMessage(err)}`);
      recordResult(results, 'G9', 'B1 Live Rate Limiting', 'FAIL', details);
    }
  } else {
    recordResult(results, 'G9', 'B1 Live Rate Limiting', 'FAIL', [
      'Skipped: Gate 2/3 failed',
    ]);
  }

  printSummaryTable(results);
  const hasFailure = results.some((row) => row.status === 'FAIL');
  if (hasFailure) {
    process.exitCode = 1;
  }
}

run().catch((err: unknown) => {
  console.error('Fatal verification error:', errorMessage(err));
  process.exitCode = 1;
});
