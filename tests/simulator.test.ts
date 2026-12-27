import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'crypto';
import {
  LOGIN_BATCH_SIZE,
  buildWebhookSignatureHeader,
  checkDbInvariants,
  computePercentile,
  formatSimulatorReport,
  mapWithConcurrency,
  parseCliArgs,
  resolveEnvironmentLabel,
  runSimulation,
  sanitizeErrorSample,
} from '../scripts/simulator.js';
import { verifyWebhookSignature } from '../src/modules/payments/webhook.js';

describe('C15: Dispatch Simulator', () => {
  it('parses CLI arguments and rejects invalid flags or missing WEBHOOK_SECRET', () => {
    const opts = parseCliArgs(
      [
        '--base-url',
        'https://tomato-live-api.onrender.com/',
        '--riders',
        '100',
        '--orders',
        '300',
        '--duration',
        '120',
        '--ignore-rate',
        '0.3',
        '--skip-db-check',
      ],
      { WEBHOOK_SECRET: 'test-sim-secret', DATABASE_URL: 'postgresql://u:p@localhost:5432/db' }
    );

    expect(opts.baseUrl).toBe('https://tomato-live-api.onrender.com');
    expect(opts.riders).toBe(100);
    expect(opts.orders).toBe(300);
    expect(opts.durationSeconds).toBe(120);
    expect(opts.ignoreRate).toBe(0.3);
    expect(opts.skipDbCheck).toBe(true);

    expect(() => parseCliArgs([], {})).toThrow(/PAYMENT_WEBHOOK_SECRET/);
    expect(
      parseCliArgs([], { PAYMENT_WEBHOOK_SECRET: 'official-sim-secret' }).webhookSecret
    ).toBe('official-sim-secret');
    expect(
      parseCliArgs([], {
        PAYMENT_WEBHOOK_SECRET: 'official-sim-secret',
        WEBHOOK_SECRET: 'legacy-sim-secret',
      }).webhookSecret
    ).toBe('official-sim-secret');
    expect(() =>
      parseCliArgs(['--riders', '0'], { WEBHOOK_SECRET: 's' })
    ).toThrow(/--riders/);
    expect(() =>
      parseCliArgs(['--ignore-rate', '1.5'], { WEBHOOK_SECRET: 's' })
    ).toThrow(/--ignore-rate/);
    expect(() =>
      parseCliArgs(['--base-url', 'ftp://bad.host'], { WEBHOOK_SECRET: 's' })
    ).toThrow(/http or https/);
    expect(() =>
      parseCliArgs(['--unknown-flag'], { WEBHOOK_SECRET: 's' })
    ).toThrow(/Unknown simulator argument/);
  });

  it('computes nearest-rank p50 and p95 percentiles accurately', () => {
    expect(computePercentile([], 50)).toBeNull();
    expect(computePercentile([42], 95)).toBe(42);
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(computePercentile(values, 50)).toBe(50);
    expect(computePercentile(values, 95)).toBe(95);
  });

  it('signs webhook payloads identically to verifyWebhookSignature()', () => {
    const secret = 'super-secret-webhook-key';
    const raw = Buffer.from(
      JSON.stringify({ event_id: 'evt_1', order_id: randomUUID(), amount_paise: 15000 }),
      'utf8'
    );
    const nowMs = Date.now();
    const header = buildWebhookSignatureHeader(raw, secret, Math.floor(nowMs / 1000));

    expect(verifyWebhookSignature(raw, header, secret, nowMs)).toEqual({ valid: true });
    expect(verifyWebhookSignature(raw, header, 'wrong-secret', nowMs).valid).toBe(false);
  });

  it('checkDbInvariants reports duplicate assignments and capacity violations', async () => {
    const clean = await checkDbInvariants('postgresql://unused', async () => ({
      rowCount: 0,
    }));
    expect(clean).toEqual({
      status: 'CHECKED',
      duplicateAssignments: 0,
      capacityViolations: 0,
    });

    let call = 0;
    const violated = await checkDbInvariants('postgresql://unused', async () => {
      call += 1;
      return { rowCount: call === 1 ? 2 : 1 };
    });
    expect(violated).toEqual({
      status: 'CHECKED',
      duplicateAssignments: 2,
      capacityViolations: 1,
    });
  });

  it('runs full public-API lifecycle with fake fetch, signed webhooks, 30% ignore, and latency/invariant report', async () => {
    const secret = 'sim-test-webhook-secret';
    const calls: string[] = [];
    const createdOrders: string[] = [];
    const pendingOffers = new Map<string, Array<{ offer_id: string; order_id: string }>>();
    const seenIdempotencyKeys = new Set<string>();
    const riderIds: string[] = [];
    let currentTime = 1_700_000_000_000;

    const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const parsedUrl = new URL(url);
      calls.push(`${method} ${parsedUrl.pathname}`);

      const jsonResponse = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });

      if (method === 'POST' && parsedUrl.pathname === '/api/eval/actors') {
        const body = JSON.parse(String(init?.body)) as {
          customers: Array<{ email: string }>;
          restaurants: Array<{ email: string }>;
          riders: Array<{ email: string }>;
        };
        const riders = body.riders.map((r) => {
          const id = randomUUID();
          riderIds.push(id);
          pendingOffers.set(id, []);
          return { id, email: r.email };
        });
        return jsonResponse(
          {
            customers: body.customers.map((c) => ({ id: randomUUID(), email: c.email })),
            restaurants: body.restaurants.map((r) => ({ id: randomUUID(), email: r.email })),
            riders,
          },
          201
        );
      }

      if (method === 'POST' && parsedUrl.pathname === '/api/auth/login') {
        return jsonResponse({ token: 'fake-jwt-token' }, 200);
      }

      if (method === 'POST' && parsedUrl.pathname.endsWith('/location')) {
        return jsonResponse({ accepted: true }, 202);
      }

      if (method === 'POST' && parsedUrl.pathname === '/api/orders') {
        const headers = new Headers(init?.headers);
        const key = headers.get('Idempotency-Key');
        expect(key).toBeTruthy();
        expect(seenIdempotencyKeys.has(key ?? '')).toBe(false);
        seenIdempotencyKeys.add(key ?? '');

        const orderId = randomUUID();
        createdOrders.push(orderId);
        return jsonResponse({ id: orderId, status: 'PLACED', total: 150 }, 201);
      }

      if (method === 'POST' && parsedUrl.pathname === '/api/payments/webhook') {
        const headers = new Headers(init?.headers);
        const sig = headers.get('X-Signature') ?? undefined;
        const rawBytes = Buffer.from(init?.body as Uint8Array);
        const check = verifyWebhookSignature(rawBytes, sig, secret, currentTime);
        expect(check.valid).toBe(true);
        return jsonResponse({ received: true }, 200);
      }

      if (method === 'POST' && /^\/api\/orders\/[^/]+\/status$/.test(parsedUrl.pathname)) {
        const orderId = parsedUrl.pathname.split('/')[3];
        const body = JSON.parse(String(init?.body)) as { status: string };
        if (body.status === 'READY') {
          const targetRider = riderIds[(createdOrders.indexOf(orderId)) % riderIds.length];
          pendingOffers.get(targetRider)?.push({
            offer_id: randomUUID(),
            order_id: orderId,
          });
          currentTime += 120;
        }
        return jsonResponse({ id: orderId, status: body.status }, 200);
      }

      if (method === 'GET' && /^\/api\/riders\/[^/]+\/offers$/.test(parsedUrl.pathname)) {
        const riderId = parsedUrl.pathname.split('/')[3];
        return jsonResponse({ offers: pendingOffers.get(riderId) ?? [] }, 200);
      }

      if (method === 'POST' && /^\/api\/riders\/[^/]+\/offers\/[^/]+\/accept$/.test(parsedUrl.pathname)) {
        const orderId = createdOrders[0];
        return jsonResponse({ assignment_id: randomUUID(), order_id: orderId }, 200);
      }

      throw new Error(`Unexpected fakeFetch call: ${method} ${parsedUrl.pathname}`);
    });

    // Random sequence causes first offer to be ignored (<0.3), second accepted (>=0.3)
    const seq = [0.5, 0.5, 0.5, 0.5, 0.1, 0.8];
    let seqIdx = 0;

    const report = await runSimulation(
      {
        baseUrl: 'http://localhost:3000',
        riders: 2,
        orders: 2,
        durationSeconds: 1,
        restaurants: 1,
        customers: 1,
        ignoreRate: 0.3,
        skipDbCheck: false,
        webhookSecret: secret,
        databaseUrl: 'postgresql://unused',
        pingIntervalMs: 60_000,
        offerPollIntervalMs: 60_000,
        pickupDelayMs: 0,
        deliveryDelayMs: 0,
        drainMs: 0,
      },
      {
        fetchImpl: fakeFetch as typeof fetch,
        randomImpl: () => {
          const value = seq[seqIdx % seq.length];
          seqIdx += 1;
          return value;
        },
        nowImpl: () => currentTime,
        sleepImpl: async () => {},
        dbChecker: async () => ({
          status: 'CHECKED',
          duplicateAssignments: 0,
          capacityViolations: 0,
        }),
        getCommitHash: () => 'abc1234',
      }
    );

    expect(report.commitHash).toBe('abc1234');
    expect(report.ordersCreated).toBe(2);
    expect(report.ordersPaid).toBe(2);
    expect(report.ordersReady).toBe(2);
    expect(report.offersIgnored + report.offersAccepted).toBe(2);
    expect(report.errors).toBe(0);
    expect(report.invariants).toEqual({
      status: 'CHECKED',
      duplicateAssignments: 0,
      capacityViolations: 0,
    });
    expect(calls).toContain('POST /api/eval/actors');
    expect(calls).toContain('POST /api/orders');
    expect(calls).toContain('POST /api/payments/webhook');

    const text = formatSimulatorReport(report);
    expect(text).toContain('Commit: abc1234');
    expect(text).toContain('Duplicate assignments: 0');
    expect(text).toContain('Capacity violations: 0');
  });

  it('bounds login concurrency via mapWithConcurrency (max LOGIN_BATCH_SIZE = 5) and preserves order', async () => {
    expect(LOGIN_BATCH_SIZE).toBe(5);
    const items = Array.from({ length: 14 }, (_, i) => i);
    let inFlight = 0;
    let maxInFlight = 0;

    const results = await mapWithConcurrency(items, LOGIN_BATCH_SIZE, async (value) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return value * 10;
    });

    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(maxInFlight).toBe(5);
    expect(results).toEqual(items.map((i) => i * 10));
  });

  it('reports production (Render) for remote base URLs and local NODE_ENV for localhost', () => {
    expect(resolveEnvironmentLabel('https://tomato-live-api-txwt.onrender.com')).toBe(
      'production (Render)'
    );
    expect(resolveEnvironmentLabel('http://localhost:3000')).toBe(
      process.env.NODE_ENV ?? 'development'
    );
    expect(resolveEnvironmentLabel('http://127.0.0.1:3000')).toBe(
      process.env.NODE_ENV ?? 'development'
    );
  });

  it('clearly marks SQL invariants SKIPPED when --skip-db-check is set (never fakes zero)', () => {
    const text = formatSimulatorReport({
      commitHash: 'def5678',
      environment: 'test',
      baseUrl: 'http://localhost:3000',
      options: {
        riders: 10,
        orders: 20,
        durationSeconds: 30,
        restaurants: 2,
        customers: 2,
        ignoreRate: 0.3,
      },
      ordersCreated: 20,
      ordersPaid: 20,
      ordersReady: 20,
      offersAccepted: 14,
      offersIgnored: 6,
      ordersDelivered: 14,
      errors: 0,
      errorSamples: [],
      dispatchLatencyMs: { samples: 14, p50: 120, p95: 380 },
      invariants: { status: 'SKIPPED', reason: '--skip-db-check flag set' },
      elapsedSeconds: 31.2,
    });

    expect(text).toContain('Status: SKIPPED (--skip-db-check flag set)');
    expect(text).not.toContain('Duplicate assignments: 0');
  });

  it('strips HTML/style blocks, collapses whitespace, and caps error samples at 200 chars', () => {
    const html502 = `<!DOCTYPE html><html><head><style>@font-face { src: url("data:font/woff2;base64,${'A'.repeat(400)}"); }</style><script>alert(1)</script></head><body>  <h1>502   Bad\nGateway</h1>   <p>${'x'.repeat(260)}</p></body></html>`;
    const cleaned = sanitizeErrorSample(html502);

    expect(cleaned).not.toContain('<');
    expect(cleaned).not.toContain('font-face');
    expect(cleaned).not.toContain('alert(1)');
    expect(cleaned).toContain('502 Bad Gateway');
    expect(cleaned.length).toBeLessThanOrEqual(200);
    expect(cleaned.endsWith('...')).toBe(true);

    const reportText = formatSimulatorReport({
      commitHash: 'abc9999',
      environment: 'production (Render)',
      baseUrl: 'https://tomato-live-api-txwt.onrender.com',
      options: {
        riders: 10,
        orders: 10,
        durationSeconds: 30,
        restaurants: 1,
        customers: 1,
        ignoreRate: 0.3,
      },
      ordersCreated: 10,
      ordersPaid: 10,
      ordersReady: 10,
      offersAccepted: 7,
      offersIgnored: 3,
      ordersDelivered: 7,
      errors: 1,
      errorSamples: [html502],
      dispatchLatencyMs: { samples: 7, p50: 250, p95: 900 },
      invariants: { status: 'CHECKED', duplicateAssignments: 0, capacityViolations: 0 },
      elapsedSeconds: 32.1,
    });

    const sampleLine = reportText
      .split('\n')
      .find((line) => line.startsWith('- '));
    expect(sampleLine).toBeDefined();
    expect(sampleLine!.slice(2).length).toBeLessThanOrEqual(200);
    expect(sampleLine).not.toContain('<!DOCTYPE');
  });
});
