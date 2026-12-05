import pg from 'pg';
// node-postgres's own connection-string reader, installed with pg.
import { parse } from 'pg-connection-string';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export interface PoolOptions {
  /** When given, every statement on the pool's connections is cancelled once it has run this many milliseconds. */
  statementTimeoutMs?: number;
}

/**
 * The pool emits 'error' when an idle client's connection dies (a database
 * restart, for one). Without a listener that is an unhandled error and ends the
 * process. Queries still reject their own promises; this only reports errors
 * that belong to no query.
 *
 * Every connection starts with Postgres's JIT compiler off: on the large expressions formulas make it multiplies the
 * time and memory of a sorted read. The settings are start-up options, so each new connection has them from its
 * first statement.
 */
export function createPool(databaseUrl: string, onError?: (err: Error) => void, opts: PoolOptions = {}): Pool {
  const settings = ['-c jit=off'];
  if (opts.statementTimeoutMs !== undefined) {
    if (!Number.isInteger(opts.statementTimeoutMs) || opts.statementTimeoutMs < 1) {
      throw new Error('statementTimeoutMs must be a positive whole number');
    }
    settings.push(`-c statement_timeout=${opts.statementTimeoutMs}`);
  }
  const pool = new pg.Pool(withStartupOptions(databaseUrl, settings.join(' ')));
  pool.on('error', onError ?? ((err) => console.error(`Database connection error: ${err.message}`)));
  return pool;
}

/**
 * The connection settings in the database URL, read exactly as node-postgres reads a connection string (socket URLs
 * with an empty host included), with these start-up options added after any the URL already has (a later setting
 * wins). The URL can hold a password, so an error reading it says nothing of what it holds.
 */
function withStartupOptions(databaseUrl: string, options: string): pg.PoolConfig {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL could not be read');
  }
  const own = typeof parsed.options === 'string' && parsed.options !== '' ? parsed.options : null;
  return { ...(parsed as pg.PoolConfig), options: own ? `${own} ${options}` : options };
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
