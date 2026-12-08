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

/**
 * The pool, or a client inside a transaction `withTransaction` or `transactionOn` opened: what a call that may be part
 * of a larger change is given.
 */
export type Db = Pool | PoolClient;

/** The clients `transactionOn` holds a transaction open on, for `withTransaction` or for a caller's own connection. */
const open = new WeakSet<PoolClient>();
const isPool = (db: Db): db is Pool => db instanceof pg.Pool;

/** Whether `db` is a client inside a transaction `withTransaction` or `transactionOn` opened. */
export const inTransaction = (db: Db): boolean => !isPool(db) && open.has(db);

/** The clients whose last rollback failed, with its error: a connection that may still be in a transaction. */
const unsound = new WeakMap<PoolClient, Error>();

/**
 * Why the last rollback `transactionOn` made on this client failed, once, or undefined when it did not: a caller that
 * holds its own connection gives it back with this error (`client.release(err)`), so the pool closes it.
 */
export function rollbackFailure(client: PoolClient): Error | undefined {
  const failed = unsound.get(client);
  unsound.delete(client);
  return failed;
}

/**
 * Runs `fn` in a transaction on a connection the caller holds and that is in no transaction: begun here, committed when
 * `fn` resolves, rolled back when it throws. The connection stays the caller's, with whatever its session holds (an
 * advisory lock). `withTransaction` given that client while `fn` runs joins the transaction.
 *
 * A statement that failed inside aborts the transaction even when `fn` caught its error and resolved: Postgres then
 * answers the commit by rolling back, and this throws, so nothing is reported kept that was not. A rollback that itself
 * fails leaves the connection in doubt; what `fn` threw is still what is thrown, and `withTransaction` gives such a
 * connection back to the pool to be closed, not reused.
 */
export async function transactionOn<T>(client: PoolClient, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  if (open.has(client)) throw new Error('a transaction is already open on this client');
  await client.query('begin');
  open.add(client);
  try {
    const result = await fn(client);
    open.delete(client);
    const ended = await client.query('commit');
    if (ended.command !== 'COMMIT') throw new Error('The transaction was rolled back: a statement in it had failed');
    return result;
  } catch (err) {
    open.delete(client);
    await client.query('rollback').catch((failed: unknown) => {
      unsound.set(client, failed instanceof Error ? failed : new Error('the rollback failed'));
    });
    throw err;
  }
}

/**
 * Runs `fn` in a transaction. Given the pool, it opens one on a connection of its own, commits when `fn` resolves and
 * rolls back when it throws. Given a client that is inside a transaction this function or `transactionOn` opened, it
 * joins it: `fn` runs on that client, nothing is begun or committed, and what `fn` throws is thrown on, for the
 * transaction's owner to roll back. A client that is not inside such a transaction is refused: its statements would
 * each commit on their own.
 */
export async function withTransaction<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  if (!isPool(db)) {
    if (!open.has(db)) throw new Error('a client outside a transaction was given where a transaction is joined');
    return fn(db);
  }
  const client = await db.connect();
  try {
    return await transactionOn(client, fn);
  } finally {
    // Released with an error, the pool closes the connection instead of giving it out again.
    client.release(rollbackFailure(client));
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
