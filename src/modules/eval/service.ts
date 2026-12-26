import { randomBytes } from 'crypto';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { config } from '../../config.js';
import { withTx } from '../../db/transaction.js';
import { AppError } from '../../errors.js';
import { redis } from '../../redis/client.js';
import {
  HEARTBEAT_TTL_SECONDS,
  LOCATION_TTL_SECONDS,
  RIDERS_GEO_KEY,
  riderHeartbeatKey,
  riderLocationKey,
} from '../../redis/keys.js';
import { hashPassword } from '../../utils/crypto.js';
import { UserRole, signToken } from '../../utils/jwt.js';

export { HEARTBEAT_TTL_SECONDS, LOCATION_TTL_SECONDS, RIDERS_GEO_KEY };
const NEAR_RADIUS_KM = 2;
const KM_PER_DEGREE_LAT = 111.32;

const CoordinateSchema = z.object({
  lat: z.number().finite().min(-90, 'lat must be >= -90').max(90, 'lat must be <= 90'),
  lng: z.number().finite().min(-180, 'lng must be >= -180').max(180, 'lng must be <= 180'),
});

const NormalizedEmailSchema = z
  .string()
  .trim()
  .email('Valid email is required')
  .transform((val) => val.toLowerCase());

const PasswordSchema = z
  .string()
  .min(1, 'Password cannot be empty')
  .max(72, 'Password must not exceed 72 characters')
  .refine((val) => Buffer.byteLength(val, 'utf8') <= 72, {
    message: 'Password must not exceed 72 UTF-8 bytes',
  })
  .optional();

const NameSchema = z.string().trim().min(1).max(120).optional();

const SeedCustomerSchema = z.object({
  email: NormalizedEmailSchema,
  password: PasswordSchema,
  name: NameSchema,
});

const SeedRestaurantSchema = z.object({
  email: NormalizedEmailSchema,
  password: PasswordSchema,
  name: NameSchema,
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
});

const SeedRiderSchema = z.object({
  email: NormalizedEmailSchema,
  password: PasswordSchema,
  name: NameSchema,
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  capacity: z
    .number()
    .int('capacity must be an integer')
    .min(1, 'capacity must be between 1 and 10')
    .max(10, 'capacity must be between 1 and 10')
    .default(1),
});

export const SeedActorsSchema = z
  .object({
    near: CoordinateSchema.optional(),
    customers: z.array(SeedCustomerSchema).default([]),
    restaurants: z.array(SeedRestaurantSchema).default([]),
    riders: z.array(SeedRiderSchema).default([]),
  })
  .superRefine((data, ctx) => {
    data.restaurants.forEach((restaurant, index) => {
      const hasLat = restaurant.lat !== undefined;
      const hasLng = restaurant.lng !== undefined;
      if (hasLat !== hasLng) {
        ctx.addIssue({
          code: 'custom',
          path: ['restaurants', index],
          message: 'Both lat and lng must be provided together',
        });
      }
      if (!hasLat && !hasLng && !data.near) {
        ctx.addIssue({
          code: 'custom',
          path: ['restaurants', index],
          message: 'Provide either restaurant lat/lng or top-level near coordinates',
        });
      }
    });

    data.riders.forEach((rider, index) => {
      const hasLat = rider.lat !== undefined;
      const hasLng = rider.lng !== undefined;
      if (hasLat !== hasLng) {
        ctx.addIssue({
          code: 'custom',
          path: ['riders', index],
          message: 'Both lat and lng must be provided together',
        });
      }
      if (!hasLat && !hasLng && !data.near) {
        ctx.addIssue({
          code: 'custom',
          path: ['riders', index],
          message: 'Provide either rider lat/lng or top-level near coordinates',
        });
      }
    });
  });

const MAX_COUNT_PER_ROLE = 500;

export const CountSeedActorsSchema = z
  .object({
    near: CoordinateSchema.optional(),
    customers: z
      .number()
      .int('customers must be an integer')
      .min(0, 'customers must be >= 0')
      .max(MAX_COUNT_PER_ROLE, `customers must be <= ${MAX_COUNT_PER_ROLE}`)
      .default(0),
    restaurants: z
      .number()
      .int('restaurants must be an integer')
      .min(0, 'restaurants must be >= 0')
      .max(MAX_COUNT_PER_ROLE, `restaurants must be <= ${MAX_COUNT_PER_ROLE}`)
      .default(0),
    riders: z
      .number()
      .int('riders must be an integer')
      .min(0, 'riders must be >= 0')
      .max(MAX_COUNT_PER_ROLE, `riders must be <= ${MAX_COUNT_PER_ROLE}`)
      .default(0),
    rider_capacity: z
      .number()
      .int('rider_capacity must be an integer')
      .min(1, 'rider_capacity must be between 1 and 10')
      .max(10, 'rider_capacity must be between 1 and 10')
      .default(1),
  })
  .superRefine((data, ctx) => {
    if ((data.restaurants > 0 || data.riders > 0) && !data.near) {
      ctx.addIssue({
        code: 'custom',
        path: ['near'],
        message: 'near { lat, lng } is required when seeding restaurants or riders by count',
      });
    }
  });

export interface SeededActor {
  id: string;
  email: string;
}

export interface SeededTokenActor {
  id: string;
  token: string;
}

export interface SeededTokenRider {
  id: string;
  token: string;
  capacity: number;
}

export interface ArraySeedActorsResult {
  customers: SeededActor[];
  restaurants: SeededActor[];
  riders: SeededActor[];
}

export interface CountSeedActorsResult {
  customers: SeededTokenActor[];
  restaurants: SeededTokenActor[];
  riders: SeededTokenRider[];
}

export type SeedActorsResult = ArraySeedActorsResult | CountSeedActorsResult;

function isCountPayload(rawBody: unknown): boolean {
  if (typeof rawBody !== 'object' || rawBody === null) {
    return false;
  }
  const obj = rawBody as Record<string, unknown>;
  return (
    typeof obj.riders === 'number' ||
    typeof obj.restaurants === 'number' ||
    typeof obj.customers === 'number' ||
    typeof obj.rider_capacity === 'number'
  );
}

interface UserRow {
  id: string;
  email: string;
  role: string;
}

interface RiderLocationSeed {
  id: string;
  lat: number;
  lng: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function randomPointWithinKm(
  centerLat: number,
  centerLng: number,
  maxKm: number
): { lat: number; lng: number } {
  const distanceKm = maxKm * Math.sqrt(Math.random());
  const bearing = Math.random() * 2 * Math.PI;
  const deltaLat = (distanceKm * Math.cos(bearing)) / KM_PER_DEGREE_LAT;
  const cosLat = Math.max(Math.abs(Math.cos((centerLat * Math.PI) / 180)), 0.01);
  const deltaLng = (distanceKm * Math.sin(bearing)) / (KM_PER_DEGREE_LAT * cosLat);

  return {
    lat: Number(clamp(centerLat + deltaLat, -90, 90).toFixed(6)),
    lng: Number(clamp(centerLng + deltaLng, -180, 180).toFixed(6)),
  };
}

function defaultNameFromEmail(email: string, role: UserRole): string {
  const localPart = email.split('@')[0]?.trim();
  return localPart && localPart.length > 0 ? localPart : `${role}-actor`;
}

async function getOrComputeHash(
  password: string,
  cache: Map<string, string>
): Promise<string> {
  const cached = cache.get(password);
  if (cached) {
    return cached;
  }

  const computed = await hashPassword(password);
  cache.set(password, computed);
  return computed;
}

async function upsertUser(
  client: PoolClient,
  email: string,
  role: UserRole,
  name: string,
  passwordHash: string
): Promise<SeededActor> {
  const inserted = await client.query<UserRow>(
    `INSERT INTO users (email, password_hash, role, name)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, role`,
    [email, passwordHash, role, name]
  );

  if (inserted.rows[0]) {
    return {
      id: inserted.rows[0].id,
      email: inserted.rows[0].email,
    };
  }

  const existingResult = await client.query<UserRow>(
    `SELECT id, email, role FROM users WHERE email = $1`,
    [email]
  );

  const existing = existingResult.rows[0];
  if (!existing) {
    throw new AppError(500, 'INTERNAL_ERROR', 'Failed to resolve seeded user');
  }

  if (existing.role !== role) {
    throw new AppError(
      409,
      'EMAIL_ROLE_CONFLICT',
      `Email ${email} is already registered with role ${existing.role}`
    );
  }

  return {
    id: existing.id,
    email: existing.email,
  };
}

async function writeRiderHotState(riders: RiderLocationSeed[]): Promise<void> {
  if (riders.length === 0) {
    return;
  }

  const nowMs = Date.now();
  const pipeline = redis.multi();

  for (const rider of riders) {
    // Redis GEOADD strictly takes longitude FIRST, then latitude
    pipeline.geoadd(RIDERS_GEO_KEY, rider.lng, rider.lat, rider.id);
    pipeline.set(riderHeartbeatKey(rider.id), String(nowMs), 'EX', HEARTBEAT_TTL_SECONDS);
    pipeline.hset(riderLocationKey(rider.id), {
      lat: String(rider.lat),
      lng: String(rider.lng),
      ts: String(nowMs),
    });
    pipeline.expire(riderLocationKey(rider.id), LOCATION_TTL_SECONDS);
  }

  const results = await pipeline.exec();
  if (!results) {
    throw new AppError(503, 'REDIS_UNAVAILABLE', 'Failed to write rider locations to Redis');
  }

  for (const [err] of results) {
    if (err) {
      throw err;
    }
  }
}

async function seedActorsByCount(rawBody: unknown): Promise<CountSeedActorsResult> {
  const input = CountSeedActorsSchema.parse(rawBody);
  const ephemeralPassword = randomBytes(24).toString('base64url');
  const sharedHash = await hashPassword(ephemeralPassword);

  const { result, riderLocations } = await withTx(async (client) => {
    const seededCustomers: SeededTokenActor[] = [];
    const seededRestaurants: SeededTokenActor[] = [];
    const seededRiders: SeededTokenRider[] = [];
    const locationsToWrite: RiderLocationSeed[] = [];

    for (let i = 0; i < input.customers; i += 1) {
      const email = `eval-customer-${i}@tomato.eval`;
      const actor = await upsertUser(
        client,
        email,
        'customer',
        `Eval Customer ${i}`,
        sharedHash
      );
      seededCustomers.push({
        id: actor.id,
        token: signToken(actor.id, 'customer'),
      });
    }

    for (let i = 0; i < input.restaurants; i += 1) {
      const email = `eval-restaurant-${i}@tomato.eval`;
      const actor = await upsertUser(
        client,
        email,
        'restaurant',
        `Eval Restaurant ${i}`,
        sharedHash
      );
      const coords = randomPointWithinKm(
        input.near!.lat,
        input.near!.lng,
        NEAR_RADIUS_KM
      );

      await client.query(
        `INSERT INTO restaurants (id, lat, lng)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [actor.id, coords.lat, coords.lng]
      );
      seededRestaurants.push({
        id: actor.id,
        token: signToken(actor.id, 'restaurant'),
      });
    }

    for (let i = 0; i < input.riders; i += 1) {
      const email = `eval-rider-${i}@tomato.eval`;
      const actor = await upsertUser(
        client,
        email,
        'rider',
        `Eval Rider ${i}`,
        sharedHash
      );
      const coords = randomPointWithinKm(
        input.near!.lat,
        input.near!.lng,
        NEAR_RADIUS_KM
      );

      const insertedRider = await client.query<{ capacity: number }>(
        `INSERT INTO riders (id, capacity)
         VALUES ($1, $2)
         ON CONFLICT (id) DO NOTHING
         RETURNING capacity`,
        [actor.id, input.rider_capacity]
      );

      let actualCapacity = insertedRider.rows[0]?.capacity;
      if (actualCapacity === undefined) {
        const existingRider = await client.query<{ capacity: number }>(
          `SELECT capacity FROM riders WHERE id = $1`,
          [actor.id]
        );
        actualCapacity = existingRider.rows[0]?.capacity ?? input.rider_capacity;
      }

      seededRiders.push({
        id: actor.id,
        token: signToken(actor.id, 'rider'),
        capacity: Number(actualCapacity),
      });
      locationsToWrite.push({
        id: actor.id,
        lat: coords.lat,
        lng: coords.lng,
      });
    }

    return {
      result: {
        customers: seededCustomers,
        restaurants: seededRestaurants,
        riders: seededRiders,
      },
      riderLocations: locationsToWrite,
    };
  });

  // Hot/cold split: write Redis GEO + TTL heartbeat strictly after SQL commit
  await writeRiderHotState(riderLocations);

  return result;
}

/**
 * Seeds customers, restaurants, and riders idempotently in one SQL transaction,
 * then writes rider geo coordinates and heartbeat TTL keys to Redis after commit.
 * Supports both:
 * 1. Official contest count format: { riders, restaurants, customers, near, rider_capacity? }
 *    returning { riders: [{ id, token, capacity }], restaurants: [{ id, token }], customers: [{ id, token }] }
 * 2. Legacy array format: { near?, customers: [...], restaurants: [...], riders: [...] }
 *    returning { customers: [{ id, email }], restaurants: [{ id, email }], riders: [{ id, email }] }
 * Returns 404 when ENABLE_EVAL_HOOKS is disabled.
 */
export async function seedActors(rawBody: unknown): Promise<SeedActorsResult> {
  if (!config.ENABLE_EVAL_HOOKS) {
    throw new AppError(404, 'NOT_FOUND', 'Evaluator hooks are disabled');
  }

  if (isCountPayload(rawBody)) {
    return seedActorsByCount(rawBody);
  }

  const input = SeedActorsSchema.parse(rawBody);
  const hashCache = new Map<string, string>();
  const ephemeralFallbackPassword = randomBytes(24).toString('base64url');

  // Precompute password hashes before opening SQL transaction (keeps lock time minimal)
  const customerHashes: string[] = [];
  for (const customer of input.customers) {
    customerHashes.push(
      await getOrComputeHash(customer.password ?? ephemeralFallbackPassword, hashCache)
    );
  }

  const restaurantHashes: string[] = [];
  for (const restaurant of input.restaurants) {
    restaurantHashes.push(
      await getOrComputeHash(restaurant.password ?? ephemeralFallbackPassword, hashCache)
    );
  }

  const riderHashes: string[] = [];
  for (const rider of input.riders) {
    riderHashes.push(
      await getOrComputeHash(rider.password ?? ephemeralFallbackPassword, hashCache)
    );
  }

  const { result, riderLocations } = await withTx(async (client) => {
    const seededCustomers: SeededActor[] = [];
    const seededRestaurants: SeededActor[] = [];
    const seededRiders: SeededActor[] = [];
    const locationsToWrite: RiderLocationSeed[] = [];

    for (let i = 0; i < input.customers.length; i += 1) {
      const customer = input.customers[i];
      const actor = await upsertUser(
        client,
        customer.email,
        'customer',
        customer.name ?? defaultNameFromEmail(customer.email, 'customer'),
        customerHashes[i]
      );
      seededCustomers.push(actor);
    }

    for (let i = 0; i < input.restaurants.length; i += 1) {
      const restaurant = input.restaurants[i];
      const actor = await upsertUser(
        client,
        restaurant.email,
        'restaurant',
        restaurant.name ?? defaultNameFromEmail(restaurant.email, 'restaurant'),
        restaurantHashes[i]
      );
      const coords =
        restaurant.lat !== undefined && restaurant.lng !== undefined
          ? { lat: restaurant.lat, lng: restaurant.lng }
          : randomPointWithinKm(
              input.near!.lat,
              input.near!.lng,
              NEAR_RADIUS_KM
            );

      await client.query(
        `INSERT INTO restaurants (id, lat, lng)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        [actor.id, coords.lat, coords.lng]
      );
      seededRestaurants.push(actor);
    }

    for (let i = 0; i < input.riders.length; i += 1) {
      const rider = input.riders[i];
      const actor = await upsertUser(
        client,
        rider.email,
        'rider',
        rider.name ?? defaultNameFromEmail(rider.email, 'rider'),
        riderHashes[i]
      );
      const coords =
        rider.lat !== undefined && rider.lng !== undefined
          ? { lat: rider.lat, lng: rider.lng }
          : randomPointWithinKm(
              input.near!.lat,
              input.near!.lng,
              NEAR_RADIUS_KM
            );

      await client.query(
        `INSERT INTO riders (id, capacity)
         VALUES ($1, $2)
         ON CONFLICT (id) DO NOTHING`,
        [actor.id, rider.capacity]
      );
      seededRiders.push(actor);
      locationsToWrite.push({
        id: actor.id,
        lat: coords.lat,
        lng: coords.lng,
      });
    }

    return {
      result: {
        customers: seededCustomers,
        restaurants: seededRestaurants,
        riders: seededRiders,
      },
      riderLocations: locationsToWrite,
    };
  });

  // Hot/cold split: write Redis GEO + TTL heartbeat strictly after SQL commit
  await writeRiderHotState(riderLocations);

  return result;
}
