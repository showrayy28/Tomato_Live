import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

const useSsl =
  config.NODE_ENV === 'production' ||
  /sslmode=require/i.test(config.DATABASE_URL);

// Create PostgreSQL connection pool
export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: config.PG_POOL_MAX, // Tunable (default 10) for Supabase Free Session Pooler safety
  idleTimeoutMillis: 30000, // Close idle clients after 30s
  connectionTimeoutMillis: 15000, // 15s allows Render Free + Supabase Session Pooler burst headroom
  ssl: useSsl
    ? { rejectUnauthorized: false } // Required for managed cloud Postgres (Render/Neon)
    : undefined
});

// Handle pool errors
pool.on('error', (err) => {
  console.error('❌ Unexpected error on idle PostgreSQL client', err);
  process.exit(1);
});

// Log pool connection
pool.on('connect', () => {
  console.log('✅ PostgreSQL client connected to pool');
});

console.log('📦 PostgreSQL pool initialized');
