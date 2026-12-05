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

/**
 * Why this database can't hold Shortline's data correctly, or null when it can. Text is counted, compared, cased and
 * sorted by Postgres, which needs the database's encoding to be UTF8 for any of that to be right.
 */
export async function encodingProblem(q: { query(sql: string): Promise<{ rows: unknown[] }> }): Promise<string | null> {
  const { rows } = await q.query('show server_encoding');
  const encoding = (rows[0] as { server_encoding?: unknown } | undefined)?.server_encoding;
  if (encoding === 'UTF8') return null;
  return `Shortline needs a UTF8 database; this one is ${String(encoding)}. Text lengths, case and sorting will be wrong.`;
}
