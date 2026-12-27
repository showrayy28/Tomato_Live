import { execSync } from 'child_process';
import { createHmac, randomBytes, randomUUID } from 'crypto';
import { resolve } from 'path';
import { pathToFileURL } from 'url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

export interface SimulatorOptions {
  baseUrl: string;
  riders: number;
  orders: number;
  durationSeconds: number;
  restaurants: number;
  customers: number;
  ignoreRate: number;
  skipDbCheck: boolean;
  webhookSecret: string;
  databaseUrl?: string;
  pingIntervalMs: number;
  offerPollIntervalMs: number;
  pickupDelayMs: number;
  deliveryDelayMs: number;
  drainMs: number;
}

export type DbInvariantResult =
  | {
      status: 'CHECKED';
      duplicateAssignments: number;
      capacityViolations: number;
    }
  | {
      status: 'SKIPPED';
      reason: string;
    };

export interface SimulatorReport {
  commitHash: string;
  environment: string;
  baseUrl: string;
  options: {
    riders: number;
    orders: number;
    durationSeconds: number;
    restaurants: number;
    customers: number;
    ignoreRate: number;
  };
  ordersCreated: number;
  ordersPaid: number;
  ordersReady: number;
  offersAccepted: number;
  offersIgnored: number;
  ordersDelivered: number;
  errors: number;
  errorSamples: string[];
  dispatchLatencyMs: {
    samples: number;
    p50: number | null;
    p95: number | null;
  };
  invariants: DbInvariantResult;
  elapsedSeconds: number;
}

export interface SimulatorDeps {
  fetchImpl?: typeof fetch;
  randomImpl?: () => number;
  nowImpl?: () => number;
  sleepImpl?: (ms: number) => Promise<void>;
  dbChecker?: (databaseUrl: string) => Promise<DbInvariantResult>;
  getCommitHash?: () => string;
}

interface SeededActor {
  id: string;
  email: string;
}

interface SeedActorsResponse {
  customers: SeededActor[];
  restaurants: SeededActor[];
  riders: SeededActor[];
}

interface LoginResponse {
  token: string;
}

interface CreateOrderResponse {
  id: string;
  status: string;
  total: number;
}

interface RiderOffersResponse {
  offers: Array<{ offer_id: string; order_id: string }>;
}

const DEFAULT_NEAR = { lat: 12.9716, lng: 77.5946 };
export const LOGIN_BATCH_SIZE = 5;

/**
 * Maps items with bounded concurrency (preserves input order) so free-tier CPU
 * and DB connection pools are never flooded by 100+ simultaneous bcrypt logins.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const safeLimit = Math.max(1, concurrency);

  for (let start = 0; start < items.length; start += safeLimit) {
    const end = Math.min(start + safeLimit, items.length);
    const batch: Promise<void>[] = [];

    for (let i = start; i < end; i += 1) {
      batch.push(
        fn(items[i], i).then((value) => {
          results[i] = value;
        })
      );
    }

    await Promise.all(batch);
  }

  return results;
}

function parsePositiveInt(flag: string, raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new Error(`Flag ${flag} requires a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Flag ${flag} must be a positive integer`);
  }
  return value;
}

function parseUnitInterval(flag: string, raw: string | undefined): number {
  if (raw === undefined) {
    throw new Error(`Flag ${flag} requires a numeric value between 0 and 1`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Flag ${flag} must be between 0 and 1`);
  }
  return value;
}

/**
 * Parses CLI flags and required env secrets (zero hardcoded secrets).
 */
export function parseCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): SimulatorOptions {
  let baseUrl = env.API_URL ?? env.SIM_BASE_URL ?? 'http://localhost:3000';
  let riders = 100;
  let orders = 300;
  let durationSeconds = 120;
  let restaurants = 10;
  let customers = 10;
  let ignoreRate = 0.3;
  let skipDbCheck = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    switch (arg) {
      case '--base-url': {
        if (!next) throw new Error('Flag --base-url requires a URL value');
        baseUrl = next;
        i += 1;
        break;
      }
      case '--riders': {
        riders = parsePositiveInt('--riders', next);
        i += 1;
        break;
      }
      case '--orders': {
        orders = parsePositiveInt('--orders', next);
        i += 1;
        break;
      }
      case '--duration': {
        durationSeconds = parsePositiveInt('--duration', next);
        i += 1;
        break;
      }
      case '--restaurants': {
        restaurants = parsePositiveInt('--restaurants', next);
        i += 1;
        break;
      }
      case '--customers': {
        customers = parsePositiveInt('--customers', next);
        i += 1;
        break;
      }
      case '--ignore-rate': {
        ignoreRate = parseUnitInterval('--ignore-rate', next);
        i += 1;
        break;
      }
      case '--skip-db-check': {
        skipDbCheck = true;
        break;
      }
      default: {
        throw new Error(`Unknown simulator argument: ${arg}`);
      }
    }
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid --base-url: ${baseUrl}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`--base-url must use http or https protocol: ${baseUrl}`);
  }

  const webhookSecret =
    env.PAYMENT_WEBHOOK_SECRET?.trim() || env.WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    throw new Error(
      'PAYMENT_WEBHOOK_SECRET (or legacy WEBHOOK_SECRET) environment variable is required to sign webhooks'
    );
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    riders,
    orders,
    durationSeconds,
    restaurants,
    customers,
    ignoreRate,
    skipDbCheck,
    webhookSecret,
    databaseUrl: env.DATABASE_URL,
    pingIntervalMs: 5_000,
    offerPollIntervalMs: 2_000,
    pickupDelayMs: 5_000,
    deliveryDelayMs: 10_000,
    drainMs: 10_000,
  };
}

/**
 * Computes nearest-rank percentile (e.g., 50 for p50, 95 for p95) rounded to 2 decimals.
 */
export function computePercentile(
  values: readonly number[],
  percentile: number
): number | null {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Number(sorted[index].toFixed(2));
}

/**
 * Computes X-Signature header matching Tomato Live's raw-body HMAC-SHA256 contract:
 *   t=<unix_seconds>,v1=<64-hex>
 */
export function buildWebhookSignatureHeader(
  rawBody: Buffer,
  webhookSecret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000)
): string {
  const digest = createHmac('sha256', webhookSecret)
    .update(`${timestampSeconds}.`, 'utf8')
    .update(rawBody)
    .digest('hex');
  return `t=${timestampSeconds},v1=${digest}`;
}

export async function checkDbInvariants(
  databaseUrl: string,
  queryFn?: (sql: string) => Promise<{ rowCount: number | null }>
): Promise<DbInvariantResult> {
  const duplicateSql = `
    SELECT order_id
    FROM assignments
    GROUP BY order_id
    HAVING count(*) > 1
  `;
  const capacitySql = `
    SELECT id
    FROM riders
    WHERE active_orders + reserved_offers > capacity
  `;

  if (queryFn) {
    const dupRes = await queryFn(duplicateSql);
    const capRes = await queryFn(capacitySql);
    return {
      status: 'CHECKED',
      duplicateAssignments: dupRes.rowCount ?? 0,
      capacityViolations: capRes.rowCount ?? 0,
    };
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const dupRes = await client.query(duplicateSql);
    const capRes = await client.query(capacitySql);
    return {
      status: 'CHECKED',
      duplicateAssignments: dupRes.rowCount ?? 0,
      capacityViolations: capRes.rowCount ?? 0,
    };
  } finally {
    await client.end();
  }
}

function defaultGetCommitHash(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

const MAX_ERROR_SAMPLE_LENGTH = 200;

/**
 * Strips style/script blocks and HTML tags, collapses whitespace, and caps length
 * so proxy HTML error pages never bloat simulator reports.
 */
export function sanitizeErrorSample(
  raw: string,
  maxLength: number = MAX_ERROR_SAMPLE_LENGTH
): string {
  const withoutBlocks = raw
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
  const cleaned = withoutBlocks
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  if (maxLength <= 3) {
    return cleaned.slice(0, maxLength);
  }
  return `${cleaned.slice(0, maxLength - 3)}...`;
}

async function postJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<T> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `POST ${url} failed with ${response.status}: ${sanitizeErrorSample(text)}`
    );
  }

  return (await response.json()) as T;
}

async function getJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string> = {}
): Promise<T> {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `GET ${url} failed with ${response.status}: ${sanitizeErrorSample(text)}`
    );
  }

  return (await response.json()) as T;
}

/**
 * Formats a concise human-readable evidence report.
 */
export function formatSimulatorReport(report: SimulatorReport): string {
  const lines: string[] = [
    '=== Tomato Live Dispatch Simulator Report ===',
    `Commit: ${report.commitHash}`,
    `Environment: ${report.environment}`,
    `Base URL: ${report.baseUrl}`,
    `Config: riders=${report.options.riders}, orders=${report.options.orders}, duration=${report.options.durationSeconds}s, ignore_rate=${report.options.ignoreRate}`,
    `Elapsed: ${report.elapsedSeconds}s`,
    '--- Throughput ---',
    `Orders created: ${report.ordersCreated}`,
    `Orders paid: ${report.ordersPaid}`,
    `Orders ready: ${report.ordersReady}`,
    `Offers accepted: ${report.offersAccepted}`,
    `Offers ignored: ${report.offersIgnored}`,
    `Orders delivered: ${report.ordersDelivered}`,
    `Errors: ${report.errors}`,
    '--- Dispatch Latency ---',
    `Samples: ${report.dispatchLatencyMs.samples}`,
    `p50: ${report.dispatchLatencyMs.p50 === null ? 'N/A' : `${report.dispatchLatencyMs.p50} ms`}`,
    `p95: ${report.dispatchLatencyMs.p95 === null ? 'N/A' : `${report.dispatchLatencyMs.p95} ms`}`,
    '--- SQL Invariants ---',
  ];

  if (report.invariants.status === 'SKIPPED') {
    lines.push(`Status: SKIPPED (${report.invariants.reason})`);
  } else {
    lines.push(`Duplicate assignments: ${report.invariants.duplicateAssignments}`);
    lines.push(`Capacity violations: ${report.invariants.capacityViolations}`);
  }

  if (report.errorSamples.length > 0) {
    lines.push('--- Error Samples (max 5) ---');
    for (const sample of report.errorSamples) {
      lines.push(`- ${sanitizeErrorSample(sample)}`);
    }
  }

  return lines.join('\n');
}

/**
 * Drives Tomato Live purely through its public HTTP APIs and verifies SQL invariants.
 */
export async function runSimulation(
  options: SimulatorOptions,
  deps: SimulatorDeps = {}
): Promise<SimulatorReport> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const randomImpl = deps.randomImpl ?? Math.random;
  const nowImpl = deps.nowImpl ?? Date.now;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;
  const dbChecker = deps.dbChecker ?? checkDbInvariants;
  const getCommitHash = deps.getCommitHash ?? defaultGetCommitHash;

  const startMs = nowImpl();
  const runTag = randomUUID().slice(0, 8);
  const ephemeralPassword =
    process.env.SIM_ACTOR_PASSWORD ?? randomBytes(18).toString('base64url');

  const errorSamples: string[] = [];
  let errors = 0;
  const recordError = (err: unknown): void => {
    errors += 1;
    if (errorSamples.length < 5) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      errorSamples.push(sanitizeErrorSample(rawMessage));
    }
  };

  // 1. Seed evaluator actors
  const customersInput = Array.from({ length: options.customers }, (_, i) => ({
    email: `sim-cust-${runTag}-${i}@example.com`,
    password: ephemeralPassword,
    name: `Sim Customer ${i}`,
  }));
  const restaurantsInput = Array.from({ length: options.restaurants }, (_, i) => ({
    email: `sim-rest-${runTag}-${i}@example.com`,
    password: ephemeralPassword,
    name: `Sim Restaurant ${i}`,
  }));
  const ridersInput = Array.from({ length: options.riders }, (_, i) => ({
    email: `sim-rider-${runTag}-${i}@example.com`,
    password: ephemeralPassword,
    name: `Sim Rider ${i}`,
    capacity: 2,
  }));

  const seeded = await postJson<SeedActorsResponse>(
    fetchImpl,
    `${options.baseUrl}/api/eval/actors`,
    {
      near: DEFAULT_NEAR,
      customers: customersInput,
      restaurants: restaurantsInput,
      riders: ridersInput,
    }
  );

  // 2. Authenticate seeded actors
  const loginActor = async (actor: SeededActor): Promise<string> => {
    const res = await postJson<LoginResponse>(
      fetchImpl,
      `${options.baseUrl}/api/auth/login`,
      { email: actor.email, password: ephemeralPassword }
    );
    return res.token;
  };

  const customerTokens = await mapWithConcurrency(
    seeded.customers,
    LOGIN_BATCH_SIZE,
    loginActor
  );
  const restaurantTokens = await mapWithConcurrency(
    seeded.restaurants,
    LOGIN_BATCH_SIZE,
    loginActor
  );
  const riderTokens = await mapWithConcurrency(
    seeded.riders,
    LOGIN_BATCH_SIZE,
    loginActor
  );

  let ordersCreated = 0;
  let ordersPaid = 0;
  let ordersReady = 0;
  let offersAccepted = 0;
  let offersIgnored = 0;
  let ordersDelivered = 0;
  const orderReadyAt = new Map<string, number>();
  const dispatchLatenciesMs: number[] = [];
  const handledOffers = new Set<string>();
  const pendingDeliveries: Promise<void>[] = [];

  const pingRider = async (riderIndex: number): Promise<void> => {
    const rider = seeded.riders[riderIndex];
    const token = riderTokens[riderIndex];
    const lat = DEFAULT_NEAR.lat + (randomImpl() - 0.5) * 0.01;
    const lng = DEFAULT_NEAR.lng + (randomImpl() - 0.5) * 0.01;
    await postJson(
      fetchImpl,
      `${options.baseUrl}/api/riders/${rider.id}/location`,
      { lat, lng, timestamp: nowImpl() },
      { Authorization: `Bearer ${token}` }
    );
  };

  const deliverOrder = async (riderIndex: number, orderId: string): Promise<void> => {
    const token = riderTokens[riderIndex];
    try {
      await sleepImpl(options.pickupDelayMs);
      await postJson(
        fetchImpl,
        `${options.baseUrl}/api/orders/${orderId}/status`,
        { status: 'PICKED_UP' },
        { Authorization: `Bearer ${token}` }
      );
      await sleepImpl(options.deliveryDelayMs);
      await postJson(
        fetchImpl,
        `${options.baseUrl}/api/orders/${orderId}/status`,
        { status: 'DELIVERED' },
        { Authorization: `Bearer ${token}` }
      );
      ordersDelivered += 1;
    } catch (err: unknown) {
      recordError(err);
    }
  };

  const pollRiderOffers = async (riderIndex: number): Promise<void> => {
    const rider = seeded.riders[riderIndex];
    const token = riderTokens[riderIndex];
    const data = await getJson<RiderOffersResponse>(
      fetchImpl,
      `${options.baseUrl}/api/riders/${rider.id}/offers`,
      { Authorization: `Bearer ${token}` }
    );

    for (const offer of data.offers) {
      if (handledOffers.has(offer.offer_id)) {
        continue;
      }
      handledOffers.add(offer.offer_id);

      if (randomImpl() < options.ignoreRate) {
        offersIgnored += 1;
        continue;
      }

      try {
        await postJson(
          fetchImpl,
          `${options.baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
          {},
          { Authorization: `Bearer ${token}` }
        );
        offersAccepted += 1;
        const readyAt = orderReadyAt.get(offer.order_id);
        if (readyAt !== undefined) {
          dispatchLatenciesMs.push(Math.max(0, nowImpl() - readyAt));
        }
        pendingDeliveries.push(deliverOrder(riderIndex, offer.order_id));
      } catch (err: unknown) {
        recordError(err);
      }
    }
  };

  const runOrderLifecycle = async (orderIndex: number): Promise<void> => {
    const customerIdx = orderIndex % seeded.customers.length;
    const restaurantIdx = orderIndex % seeded.restaurants.length;
    const customerToken = customerTokens[customerIdx];
    const restaurant = seeded.restaurants[restaurantIdx];
    const restaurantToken = restaurantTokens[restaurantIdx];

    const total = 150 + (orderIndex % 10) * 25;
    const amountPaise = Math.round(total * 100);

    try {
      const created = await postJson<CreateOrderResponse>(
        fetchImpl,
        `${options.baseUrl}/api/orders`,
        {
          restaurant_id: restaurant.id,
          total,
          delivery: {
            lat: DEFAULT_NEAR.lat + (randomImpl() - 0.5) * 0.01,
            lng: DEFAULT_NEAR.lng + (randomImpl() - 0.5) * 0.01,
          },
        },
        {
          Authorization: `Bearer ${customerToken}`,
          'Idempotency-Key': `sim-${runTag}-order-${orderIndex}`,
        }
      );
      ordersCreated += 1;

      const rawWebhook = Buffer.from(
        JSON.stringify({
          event_id: `sim-${runTag}-evt-${orderIndex}`,
          order_id: created.id,
          amount_paise: amountPaise,
          status: 'SUCCEEDED',
        }),
        'utf8'
      );
      const signature = buildWebhookSignatureHeader(
        rawWebhook,
        options.webhookSecret,
        Math.floor(nowImpl() / 1000)
      );
      const webhookRes = await fetchImpl(`${options.baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Signature': signature,
        },
        body: new Uint8Array(rawWebhook),
      });
      if (!webhookRes.ok) {
        throw new Error(`POST /api/payments/webhook failed with ${webhookRes.status}`);
      }
      ordersPaid += 1;

      await postJson(
        fetchImpl,
        `${options.baseUrl}/api/orders/${created.id}/status`,
        { status: 'ACCEPTED' },
        { Authorization: `Bearer ${restaurantToken}` }
      );

      await postJson(
        fetchImpl,
        `${options.baseUrl}/api/orders/${created.id}/status`,
        { status: 'READY' },
        { Authorization: `Bearer ${restaurantToken}` }
      );
      orderReadyAt.set(created.id, nowImpl());
      ordersReady += 1;
    } catch (err: unknown) {
      recordError(err);
    }
  };

  // Seed initial GPS heartbeat for every rider before creating orders
  await Promise.all(seeded.riders.map((_, idx) => pingRider(idx).catch(recordError)));

  const pingTimer = setInterval(() => {
    void Promise.all(seeded.riders.map((_, idx) => pingRider(idx).catch(recordError)));
  }, options.pingIntervalMs);

  const pollTimer = setInterval(() => {
    void Promise.all(
      seeded.riders.map((_, idx) => pollRiderOffers(idx).catch(recordError))
    );
  }, options.offerPollIntervalMs);

  try {
    const spacingMs =
      options.orders > 1
        ? Math.floor((options.durationSeconds * 1000) / options.orders)
        : 0;

    const orderTasks: Promise<void>[] = [];
    for (let i = 0; i < options.orders; i += 1) {
      orderTasks.push(runOrderLifecycle(i));
      if (spacingMs > 0 && i < options.orders - 1) {
        await sleepImpl(spacingMs);
      }
    }

    await Promise.allSettled(orderTasks);

    // One synchronous offer poll pass before drain so fast runs pick up offers cleanly
    await Promise.all(
      seeded.riders.map((_, idx) => pollRiderOffers(idx).catch(recordError))
    );

    if (options.drainMs > 0) {
      await sleepImpl(options.drainMs);
    }
    await Promise.allSettled(pendingDeliveries);
  } finally {
    clearInterval(pingTimer);
    clearInterval(pollTimer);
  }

  let invariants: DbInvariantResult;
  if (options.skipDbCheck) {
    invariants = { status: 'SKIPPED', reason: '--skip-db-check flag set' };
  } else if (!options.databaseUrl) {
    invariants = { status: 'SKIPPED', reason: 'DATABASE_URL not set' };
  } else {
    invariants = await dbChecker(options.databaseUrl);
  }

  return {
    commitHash: getCommitHash(),
    environment: resolveEnvironmentLabel(options.baseUrl),
    baseUrl: options.baseUrl,
    options: {
      riders: options.riders,
      orders: options.orders,
      durationSeconds: options.durationSeconds,
      restaurants: options.restaurants,
      customers: options.customers,
      ignoreRate: options.ignoreRate,
    },
    ordersCreated,
    ordersPaid,
    ordersReady,
    offersAccepted,
    offersIgnored,
    ordersDelivered,
    errors,
    errorSamples,
    dispatchLatencyMs: {
      samples: dispatchLatenciesMs.length,
      p50: computePercentile(dispatchLatenciesMs, 50),
      p95: computePercentile(dispatchLatenciesMs, 95),
    },
    invariants,
    elapsedSeconds: Number(((nowImpl() - startMs) / 1000).toFixed(2)),
  };
}

export function resolveEnvironmentLabel(baseUrl: string): string {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]'
    ) {
      return process.env.NODE_ENV ?? 'development';
    }
    return 'production (Render)';
  } catch {
    return process.env.NODE_ENV ?? 'development';
  }
}

export function isDirectExecution(
  metaUrl: string,
  argv1: string | undefined
): boolean {
  return (
    typeof argv1 === 'string' &&
    argv1.length > 0 &&
    metaUrl === pathToFileURL(resolve(argv1)).href
  );
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  loadEnv();
  const options = parseCliArgs(process.argv.slice(2), process.env);
  void runSimulation(options)
    .then((report) => {
      console.log(formatSimulatorReport(report));
      if (
        report.invariants.status === 'CHECKED' &&
        (report.invariants.duplicateAssignments > 0 ||
          report.invariants.capacityViolations > 0)
      ) {
        process.exit(1);
      }
      process.exit(0);
    })
    .catch((err: unknown) => {
      console.error('❌ Simulator failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
