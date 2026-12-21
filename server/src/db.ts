import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';

export function createPool(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });
}

export async function applySchema(pool: Pool): Promise<void> {
  const schemaPath = path.resolve(__dirname, '../../db/schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(sql);
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function seedDemoMatch(pool: Pool): Promise<void> {
  await pool.query(
    `INSERT INTO matches (id, name, status, team_a, team_b, overs_limit, current_cycle)
     VALUES ('demo', 'Deccan Comets vs Coastal Mavericks', 'live', 'Deccan Comets', 'Coastal Mavericks', 20, 1)
     ON CONFLICT (id) DO NOTHING`
  );
}
