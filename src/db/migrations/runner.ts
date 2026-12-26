import { readdir, readFile } from 'fs/promises';
import { join, dirname, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { pool } from '../pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Run all pending database migrations.
 * Migrations are SQL files in this directory, executed in alphanumeric order.
 * Tracks applied migrations in schema_migrations table.
 */
export async function runMigrations(): Promise<void> {
  console.log('🔄 Starting database migrations...');
  
  const client = await pool.connect();
  
  try {
    // Create schema_migrations table if it doesn't exist
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    
    // Get all SQL files in migrations directory
    const files = await readdir(__dirname);
    const sqlFiles = files
      .filter(f => f.endsWith('.sql'))
      .sort(); // Alphanumeric sort ensures correct order
    
    console.log(`📁 Found ${sqlFiles.length} migration file(s)`);
    
    for (const file of sqlFiles) {
      const version = file.replace('.sql', '');
      
      // Check if migration already applied
      const result = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        [version]
      );
      
      if (result.rowCount && result.rowCount > 0) {
        console.log(`⏭️  Migration ${version} already applied, skipping`);
        continue;
      }
      
      // Read and execute migration
      console.log(`⚙️  Applying migration ${version}...`);
      const sql = await readFile(join(__dirname, file), 'utf-8');
      
      await client.query('BEGIN');
      try {
        // Execute the migration SQL
        await client.query(sql);
        
        // Record migration (if not already recorded by the SQL itself)
        await client.query(`
          INSERT INTO schema_migrations (version)
          VALUES ($1)
          ON CONFLICT (version) DO NOTHING
        `, [version]);
        
        await client.query('COMMIT');
        console.log(`✅ Migration ${version} applied successfully`);
      } catch (error) {
        await client.query('ROLLBACK');
        console.error(`❌ Migration ${version} failed:`, error);
        throw error;
      }
    }
    
    console.log('✅ All migrations completed successfully');
  } finally {
    client.release();
    await pool.end(); // Close pool after migrations
  }
}

export function isDirectExecution(
  metaUrl: string,
  argv1: string | undefined
): boolean {
  return typeof argv1 === 'string' && argv1.length > 0 && metaUrl === pathToFileURL(resolve(argv1)).href;
}

// Run migrations if this file is executed directly (cross-platform Windows/POSIX safe)
if (isDirectExecution(import.meta.url, process.argv[1])) {
  runMigrations()
    .then(() => {
      console.log('✅ Migration runner finished');
      process.exit(0);
    })
    .catch((error) => {
      console.error('❌ Migration runner failed:', error);
      process.exit(1);
    });
}
