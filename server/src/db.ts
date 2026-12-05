import pg from 'pg';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

/**
 * The pool emits 'error' when an idle client's connection dies (a database
 * restart, for one). Without a listener that is an unhandled error and ends the
 * process. Queries still reject their own promises; this only reports errors
 * that belong to no query.
 */
export function createPool(databaseUrl: string, onError?: (err: Error) => void): Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  pool.on('error', onError ?? ((err) => console.error(`Database connection error: ${err.message}`)));
  return pool;
}

export async function withTransaction<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
