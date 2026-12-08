import { authorize } from '../src/access/authorize.js';
import { inTransaction, transactionOn, withTransaction, type PoolClient } from '../src/db.js';
import { RecordStore } from '../src/records/store.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

async function setup() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize);
  return { h, owner, store };
}

test('a client that is not inside a transaction is refused, and a transaction that has ended is no longer joined', async () => {
  const { h } = await setup();
  const client = await h.pool.connect();
  try {
    await expect(withTransaction(client, async () => 1)).rejects.toThrow('a client outside a transaction was given where a transaction is joined');
    expect(inTransaction(client)).toBe(false);
  } finally {
    client.release();
  }
  let kept: Parameters<Parameters<typeof withTransaction>[1]>[0] | undefined;
  await withTransaction(h.pool, async (c) => {
    expect(inTransaction(c)).toBe(true);
    kept = c;
  });
  expect(inTransaction(kept!)).toBe(false);
  expect(inTransaction(h.pool)).toBe(false);
});

test('a transaction on a connection the caller holds commits and rolls back on it, and leaves it the caller\'s to use', async () => {
  const { h } = await setup();
  await h.pool.query('create table joined_notes (n integer not null)');
  const count = async () => (await h.pool.query<{ n: number }>('select count(*)::int as n from joined_notes')).rows[0]!.n;
  const client = await h.pool.connect();
  try {
    expect(inTransaction(client)).toBe(false);
    // Committed: another connection sees the row, and what `fn` answered is answered.
    expect(await transactionOn(client, async (c) => {
      expect(c).toBe(client);
      expect(inTransaction(client)).toBe(true);
      await c.query('insert into joined_notes (n) values (1)');
      // Work given the same client joins the transaction rather than opening another.
      expect(await withTransaction(client, async (j) => { await j.query('insert into joined_notes (n) values (2)'); return 'joined'; })).toBe('joined');
      await expect(transactionOn(client, async () => undefined)).rejects.toThrow('a transaction is already open on this client');
      expect(await count()).toBe(0);
      return 'done';
    })).toBe('done');
    expect(inTransaction(client)).toBe(false);
    expect(await count()).toBe(2);
    // Thrown out of: nothing of it is kept, and what was thrown is thrown on.
    await expect(transactionOn(client, async (c) => {
      await c.query('insert into joined_notes (n) values (3)');
      throw new Error('stop');
    })).rejects.toThrow('stop');
    expect(inTransaction(client)).toBe(false);
    expect(await count()).toBe(2);
    // The connection is still the caller's, in no transaction: a statement on it commits on its own.
    await client.query('insert into joined_notes (n) values (4)');
    expect(await count()).toBe(3);
    await expect(withTransaction(client, async () => 1)).rejects.toThrow('a client outside a transaction was given where a transaction is joined');
  } finally {
    client.release();
  }
});

test('work that joins a transaction the pool opened is kept with it, and a failed statement in it undoes all of it', async () => {
  const { h } = await setup();
  await h.pool.query('create table joined_notes (n integer not null)');
  const count = async () => (await h.pool.query<{ n: number }>('select count(*)::int as n from joined_notes')).rows[0]!.n;
  await withTransaction(h.pool, async (c) => {
    await c.query('insert into joined_notes (n) values (1)');
    await withTransaction(c, (j) => j.query('insert into joined_notes (n) values (2)'));
  });
  expect(await count()).toBe(2);
  const released: unknown[] = [];
  const connect = h.pool.connect.bind(h.pool) as () => Promise<PoolClient>;
  const spy = vi.spyOn(h.pool, 'connect').mockImplementation((async () => {
    const client = await connect();
    const release = client.release.bind(client);
    client.release = (err?: Error | boolean) => { released.push(err); release(err); };
    return client;
  }) as never);
  try {
    // The statement's own error reaches the caller, and everything before it is rolled back.
    await expect(withTransaction(h.pool, async (c) => {
      await c.query('insert into joined_notes (n) values (3)');
      await withTransaction(c, (j) => j.query('select 1/0'));
    })).rejects.toMatchObject({ code: '22012' });
    expect(released).toEqual([undefined]);
  } finally {
    spy.mockRestore();
  }
  expect(await count()).toBe(2);
  expect((await h.pool.query<{ n: number }>('select 1 as n')).rows[0]!.n).toBe(1);
});

test('a transaction Postgres rolled back because a statement in it failed is refused, though the work caught the error', async () => {
  const { h } = await setup();
  await h.pool.query('create table joined_notes (n integer not null)');
  const count = async () => (await h.pool.query<{ n: number }>('select count(*)::int as n from joined_notes')).rows[0]!.n;
  const swallowing = async (c: PoolClient) => {
    await c.query('insert into joined_notes (n) values (1)');
    await withTransaction(c, (j) => j.query('select 1/0')).catch(() => undefined);
    return 'done';
  };
  await expect(withTransaction(h.pool, swallowing)).rejects.toThrow('The transaction was rolled back: a statement in it had failed');
  const client = await h.pool.connect();
  try {
    await expect(transactionOn(client, swallowing)).rejects.toThrow('The transaction was rolled back: a statement in it had failed');
    expect(inTransaction(client)).toBe(false);
    expect((await client.query<{ n: number }>('select 1 as n')).rows[0]!.n).toBe(1);
  } finally {
    client.release();
  }
  expect(await count()).toBe(0);
});

test('a connection whose rollback failed is not given back to the pool for use, and the caller sees the error that caused the rollback', async () => {
  const { h } = await setup();
  const released: unknown[] = [];
  const connect = h.pool.connect.bind(h.pool) as () => Promise<PoolClient>;
  const spy = vi.spyOn(h.pool, 'connect').mockImplementation((async () => {
    const client = await connect();
    const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
    client.query = (async (...a: unknown[]) => {
      if (a[0] === 'rollback') throw new Error('the connection could not roll back');
      return query(...a);
    }) as never;
    const release = client.release.bind(client);
    client.release = (err?: Error | boolean) => { released.push(err); release(err); };
    return client;
  }) as never);
  try {
    await expect(withTransaction(h.pool, async () => { throw new Error('stop'); })).rejects.toThrow('stop');
  } finally {
    spy.mockRestore();
  }
  expect(released).toHaveLength(1);
  expect(released[0]).toBeInstanceOf(Error);
  expect((released[0] as Error).message).toBe('the connection could not roll back');
  // The pool dropped the connection rather than keep it, and serves the next caller on a sound one.
  expect(h.pool.totalCount).toBe(0);
  expect((await h.pool.query<{ n: number }>('select 1 as n')).rows[0]!.n).toBe(1);
});
