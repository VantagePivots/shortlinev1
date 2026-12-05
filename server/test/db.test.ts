import { createPool, encodingProblem } from '../src/db.js';
import { inspect } from 'node:util';
import { loadConfig } from '../src/config.js';

const URL = process.env.TEST_DATABASE_URL ?? 'postgres://shortline:shortline@localhost:5432/shortline';

test('an error emitted on the pool is passed to the handler and does not throw', async () => {
  const seen: Error[] = [];
  const pool = createPool(URL, (err) => seen.push(err));
  try {
    const err = new Error('terminating connection due to administrator command');
    expect(() => pool.emit('error', err)).not.toThrow();
    expect(seen).toEqual([err]);
  } finally {
    await pool.end();
  }
});

test('without a handler a pool error is written as one console line', async () => {
  const lines: unknown[][] = [];
  const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { lines.push(args); });
  const pool = createPool(URL);
  try {
    expect(() => pool.emit('error', new Error('connection reset'))).not.toThrow();
    expect(lines).toEqual([['Database connection error: connection reset']]);
  } finally {
    spy.mockRestore();
    await pool.end();
  }
});

test('a failing query still rejects its own promise', async () => {
  const pool = createPool(URL, () => undefined);
  try {
    await expect(pool.query('select * from no_such_table_here')).rejects.toMatchObject({ code: '42P01' });
  } finally {
    await pool.end();
  }
});

test('the database must be UTF8: anything else is named in one line saying what goes wrong', async () => {
  const asked: string[] = [];
  const answering = (encoding: string) => ({
    query: async (sql: string) => { asked.push(sql); return { rows: [{ server_encoding: encoding }] }; },
  });
  expect(await encodingProblem(answering('UTF8'))).toBeNull();
  expect(await encodingProblem(answering('SQL_ASCII')))
    .toBe('Shortline needs a UTF8 database; this one is SQL_ASCII. Text lengths, case and sorting will be wrong.');
  expect(asked).toEqual(['show server_encoding', 'show server_encoding']);
  const pool = createPool(URL);
  try {
    expect(await encodingProblem(pool)).toBeNull();
  } finally {
    await pool.end();
  }
});

test('a pool with a statement timeout runs every connection with it and with JIT off; a pool without one has none', async () => {
  const timed = createPool(URL, () => undefined, { statementTimeoutMs: 1000 });
  const plain = createPool(URL, () => undefined);
  try {
    // Several connections at once, so the settings are seen on more than the first one the pool opens.
    const clients = await Promise.all([0, 1, 2, 3].map(() => timed.connect()));
    try {
      const pids = new Set<number>();
      for (const c of clients) {
        const { rows } = await c.query<{ t: string; j: string; pid: number }>(
          "select current_setting('statement_timeout') as t, current_setting('jit') as j, pg_backend_pid() as pid");
        expect(rows[0]).toMatchObject({ t: '1s', j: 'off' });
        pids.add(rows[0]!.pid);
      }
      expect(pids.size).toBe(4);
    } finally {
      for (const c of clients) c.release();
    }
    expect((await timed.query('show statement_timeout')).rows[0]).toEqual({ statement_timeout: '1s' });
    expect((await timed.query('show jit')).rows[0]).toEqual({ jit: 'off' });
    await expect(timed.query('select pg_sleep(3)')).rejects.toMatchObject({ code: '57014' });
    // The connection that was cut off is usable afterwards.
    expect((await timed.query('select 1 as one')).rows[0]).toEqual({ one: 1 });
    expect((await plain.query('show statement_timeout')).rows[0]).toEqual({ statement_timeout: '0' });
  } finally {
    await timed.end();
    await plain.end();
  }
});

test('STATEMENT_TIMEOUT_MS is a whole number of milliseconds from 1000 to 120000, 15000 when not set', () => {
  const base = { DATABASE_URL: URL, SHORTLINE_DEV: '1' };
  expect(loadConfig(base).statementTimeoutMs).toBe(15000);
  expect(loadConfig({ ...base, STATEMENT_TIMEOUT_MS: '5000' }).statementTimeoutMs).toBe(5000);
  expect(loadConfig({ ...base, STATEMENT_TIMEOUT_MS: '1000' }).statementTimeoutMs).toBe(1000);
  expect(loadConfig({ ...base, STATEMENT_TIMEOUT_MS: '120000' }).statementTimeoutMs).toBe(120000);
  for (const bad of ['0', 'abc', '999', '120001', '1.5', '-5000', ' 5000', '5e3']) {
    expect(() => loadConfig({ ...base, STATEMENT_TIMEOUT_MS: bad }), bad)
      .toThrowError('STATEMENT_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 120000');
  }
});

/** What a pool was built with: node-postgres keeps its settings on `options`. */
const settingsOf = (pool: unknown) => (pool as { options: Record<string, unknown> }).options;

test('a socket URL with a user and an empty host is read as node-postgres reads it, and gains the start-up settings', async () => {
  const pool = createPool('postgres://shortline:s3cretpw@/shortline?host=/var/run/postgresql', () => undefined, { statementTimeoutMs: 2000 });
  try {
    expect(settingsOf(pool)).toMatchObject({
      host: '/var/run/postgresql', user: 'shortline', database: 'shortline', options: '-c jit=off -c statement_timeout=2000',
    });
  } finally {
    await pool.end();
  }
});

test('options a URL already carries are kept, and the start-up settings come after them', async () => {
  const pool = createPool(`${URL}?options=-c%20search_path%3Dx`, () => undefined, { statementTimeoutMs: 1000 });
  try {
    expect(settingsOf(pool).options).toBe('-c search_path=x -c jit=off -c statement_timeout=1000');
    const { rows } = await pool.query<{ s: string; t: string; j: string }>(
      "select current_setting('search_path') as s, current_setting('statement_timeout') as t, current_setting('jit') as j");
    expect(rows[0]).toEqual({ s: 'x', t: '1s', j: 'off' });
  } finally {
    await pool.end();
  }
});

test('a database URL that cannot be read is refused with an error that carries nothing from it', () => {
  for (const bad of ['postgres://dbuser:s3cretpw@db-host.example:notaport/shortline', 'postgres://dbuser:s3cretpw@[db-host.example/shortline']) {
    let caught: unknown;
    try {
      createPool(bad, () => undefined, { statementTimeoutMs: 1000 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('DATABASE_URL could not be read');
    const everything = `${inspect(caught, { depth: 5 })} ${JSON.stringify(caught)} ${(caught as Error).stack}`;
    for (const part of ['s3cretpw', 'db-host', 'dbuser', 'notaport']) expect(everything).not.toContain(part);
  }
});
