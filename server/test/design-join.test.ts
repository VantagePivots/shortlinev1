import { authorize, type AccessContext } from '../src/access/authorize.js';
import { readHome, saveHome } from '../src/apps/home.js';
import { createApp } from '../src/apps/service.js';
import { inTransaction, transactionOn, withTransaction, type PoolClient } from '../src/db.js';
import { createForm, listAppForms } from '../src/forms/service.js';
import { RecordStore } from '../src/records/store.js';
import { createReport, listAppReports } from '../src/reports/service.js';
import { addField, createTable, designTransaction, updateTable } from '../src/schema/service.js';
import { schemaName } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';
import { list, watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();

async function setup() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize);
  return { h, owner, store };
}
/** What the account holds: its apps, and the record tables in its own area of the database. */
async function held(h: Harness, accountId: string) {
  const apps = (await h.pool.query<{ name: string }>('select name from core.apps where account_id = $1 order by name', [accountId])).rows.map((r) => r.name);
  const { rows } = await h.pool.query<{ n: number }>('select count(*)::int as n from pg_tables where schemaname = $1', [schemaName(accountId)]);
  const design = (await h.pool.query<{ n: number }>(
    `select (select count(*) from core.tables) + (select count(*) from core.fields) + (select count(*) from core.forms)
          + (select count(*) from core.reports) + (select count(*) from core.app_home_reports) as n`)).rows[0]!.n;
  return { apps, recordTables: rows[0]!.n, designRows: Number(design) };
}
/** An app with Equipment and Work Orders, a link, a lookup, a rollup, a formula, a record name, a form, a report and a home list, all made on `db`. */
async function shop(db: Parameters<typeof createApp>[0], store: RecordStore, owner: { userId: string; accountId: string }, name = 'Shop') {
  const app = await createApp(db, owner.accountId, name);
  const ctx: AccessContext = { userId: owner.userId, accountId: owner.accountId, appId: app.id, role: 'owner' };
  const equipment = await createTable(db, ctx, 'Equipment');
  const orders = await createTable(db, ctx, 'Work Orders');
  const machineName = await addField(db, ctx, equipment.id, { name: 'Name', type: 'text', required: true });
  const serial = await addField(db, ctx, equipment.id, { name: 'Serial number', type: 'text' });
  const title = await addField(db, ctx, orders.id, { name: 'Title', type: 'text', required: true });
  const machine = await addField(db, ctx, orders.id, { name: 'Equipment', type: 'link', config: { targetTableId: equipment.id } });
  const cost = await addField(db, ctx, orders.id, { name: 'Cost', type: 'number' });
  await addField(db, ctx, orders.id, { name: 'Serial number', type: 'lookup', config: { linkFieldId: machine.id, targetFieldId: serial.id } });
  await addField(db, ctx, orders.id, { name: 'Doubled', type: 'formula', config: { expression: '[Cost] * 2' } });
  await addField(db, ctx, equipment.id, { name: 'Total cost', type: 'rollup', config: { childTableId: orders.id, linkFieldId: machine.id, fn: 'sum', targetFieldId: cost.id } });
  await updateTable(db, ctx, equipment.id, { labelFieldId: serial.id });
  await createForm(db, store, ctx, orders.id, { name: 'New work order', fields: [
    { fieldId: title.id, hidden: false, required: false, default: null, keep: false }, { fieldId: machine.id, hidden: false, required: false, default: null, keep: true }] });
  const report = await createReport(db, store, ctx, orders.id, { name: 'Work orders', ...list({ columns: [title.id, cost.id] }) });
  await saveHome(db, ctx, { reportIds: [report.id], version: 1 });
  return { app, ctx, equipment, orders, machineName, report };
}

test('one design transaction holds an app, its tables, every kind of field, a form, a report and its home list; thrown out of, it leaves nothing', async () => {
  const { h, owner, store } = await setup();
  await expect(designTransaction(h.pool, async (client) => {
    expect(inTransaction(client)).toBe(true);
    const made = await shop(client, store, owner);
    // Inside the transaction everything is there to read on its client; nobody else sees any of it.
    expect((await client.query<{ name: string }>('select name from core.tables where app_id = $1 order by name', [made.app.id])).rows.map((r) => r.name))
      .toEqual(['Equipment', 'Work Orders']);
    expect(await held(h, owner.accountId)).toEqual({ apps: [], recordTables: 0, designRows: 0 });
    throw new Error('stop');
  })).rejects.toThrow('stop');
  expect(await held(h, owner.accountId)).toEqual({ apps: [], recordTables: 0, designRows: 0 });
});

test('committed, the same change is an app like any other, and every statement of it was sent on one connection', async () => {
  const { h, owner, store } = await setup();
  const watch = watchConnections({ h });
  const direct = vi.spyOn(h.pool, 'query');
  let made: Awaited<ReturnType<typeof shop>>;
  try {
    made = await designTransaction(h.pool, (client) => shop(client, store, owner));
    // One connection was taken, for the whole change, and nothing was sent past it; `begin` and `commit` were sent once each.
    expect([watch.released.length, direct.mock.calls.length]).toEqual([1, 0]);
    expect(watch.sent.filter((sql) => /^(begin|commit|rollback)$/i.test(sql.trim()))).toEqual(['begin', 'commit']);
  } finally {
    direct.mockRestore();
    watch.restore();
  }
  expect(await held(h, owner.accountId)).toMatchObject({ apps: ['Shop'], recordTables: 2 });
  expect((await listAppForms(h.pool, made.ctx)).map((f) => f.name)).toEqual(['New work order']);
  expect((await listAppReports(h.pool, made.ctx)).map((r) => r.name)).toEqual(['Work orders']);
  expect(await readHome(h.pool, made.ctx)).toEqual({ reportIds: [made.report.id], version: 2 });
  // The ordinary routes work on it: a record is added and read back with its rollup.
  const added = await h.app.inject({ method: 'POST', url: `/api/tables/${made.equipment.id}/records`, headers: { cookie: owner.cookie }, payload: { values: { [made.machineName.id]: 'JD 8245R' } } });
  expect(added.statusCode).toBe(201);
});

test('a refusal inside (a table name taken within the same change) is the answer the call gives alone, and the whole change is undone', async () => {
  const { h, owner, store } = await setup();
  await shop(h.pool, store, owner, 'Kept');
  await expect(designTransaction(h.pool, async (client) => {
    const made = await shop(client, store, owner, 'Second');
    await createTable(client, made.ctx, 'equipment');
  })).rejects.toMatchObject({ code: 'conflict', message: 'A table named "equipment" already exists' });
  await expect(designTransaction(h.pool, (client) => shop(client, store, owner, 'kept')))
    .rejects.toMatchObject({ code: 'conflict', message: 'An app named "kept" already exists' });
  expect(await held(h, owner.accountId)).toMatchObject({ apps: ['Kept'], recordTables: 2 });
});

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
