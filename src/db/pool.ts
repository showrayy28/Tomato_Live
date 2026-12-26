import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

// Create PostgreSQL connection pool
export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: 20, // Maximum number of clients in the pool
  idleTimeoutMillis: 30000, // Close idle clients after 30s
  connectionTimeoutMillis: 2000, // Fail fast if connection takes > 2s
  ssl: config.NODE_ENV === 'production' 
    ? { rejectUnauthorized: false } // Required for many cloud providers
    : undefined
});

// Handle pool errors
pool.on('error', (err) => {
  console.error('❌ Unexpected error on idle PostgreSQL client', err);
  process.exit(-1);
});

// Log pool connection
pool.on('connect', () => {
  console.log('✅ PostgreSQL client connected to pool');
});

console.log('📦 PostgreSQL pool initialized');
