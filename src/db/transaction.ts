import { PoolClient } from 'pg';
import { pool } from './pool.js';

/**
 * Execute a function within a database transaction.
 * Automatically handles BEGIN, COMMIT, and ROLLBACK.
 * 
 * @param fn - Function to execute within transaction. Receives PoolClient.
 * @returns The result of the function
 * @throws Re-throws any error after rolling back the transaction
 * 
 * @example
 * const result = await withTx(async (client) => {
 *   await client.query('INSERT INTO users ...');
 *   await client.query('INSERT INTO orders ...');
 *   return { success: true };
 * });
 */
export async function withTx<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
