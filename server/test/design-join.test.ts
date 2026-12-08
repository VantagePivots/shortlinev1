import { authorize } from '../src/access/authorize.js';
import { inTransaction, transactionOn, withTransaction } from '../src/db.js';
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
  await withTransaction(h.pool, async (c) => { kept = c; });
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
