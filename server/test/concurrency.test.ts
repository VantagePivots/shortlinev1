import type { Me } from '@shortline/shared';
import { trackHarnesses, type Harness } from './harness.js';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { AppError } from '../src/errors.js';
import { deleteApp } from '../src/apps/service.js';
import { schemaName } from '../src/tenant/names.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, deleteField, deleteTable, getTable } from '../src/schema/service.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;

async function owner(h: Harness) {
  const o = await h.signUpVerified();
  const me: Me = { userId: o.userId, email: 'x@example.com', accountId: o.accountId, accountName: 'Test Farm', isOwner: true };
  return { ...o, me };
}

async function newApp(h: Harness, cookie: string, me: Me, name: string): Promise<AccessContext> {
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: { name } });
  return resolveAppContext(h.pool, me, made.json().id as string);
}

/** Every outcome must be success or an AppError; a Postgres error (deadlock 40P01 and the like) fails the test. */
function expectClean(results: PromiseSettledResult<unknown>[]): void {
  for (const r of results) {
    if (r.status === 'rejected') {
      expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
      expect((r.reason as AppError).code).toBe('not_found');
    }
  }
}

/** Record tables in the account schema that have no core.tables row. */
async function orphanTables(h: Harness, accountId: string): Promise<string[]> {
  const { rows } = await h.pool.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = $1
       and not exists (select 1 from core.tables t where 't_' || replace(t.id::text, '-', '') = table_name)`,
    [schemaName(accountId)],
  );
  return rows.map((r) => r.table_name);
}

test(`addField racing deleteApp ${ROUNDS} times never deadlocks or leaves a record table behind`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  for (let i = 0; i < ROUNDS; i++) {
    const ctx = await newApp(h, o.cookie, o.me, `App ${i}`);
    const t1 = await createTable(h.pool, ctx, 'Crops');
    const t2 = await createTable(h.pool, ctx, 'Barns');
    const results = await Promise.allSettled([
      addField(h.pool, ctx, t1.id, { name: 'Name', type: 'text' }),
      deleteApp(h.pool, ctx.appId),
      addField(h.pool, ctx, t2.id, { name: 'Size', type: 'number' }),
    ]);
    expectClean(results);
    expect(results[1]!.status).toBe('fulfilled');
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test(`deleteField racing deleteTable ${ROUNDS} times never deadlocks or leaves a record table behind`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const ctx = await newApp(h, o.cookie, o.me, 'Shop');
  for (let i = 0; i < ROUNDS; i++) {
    const t = await createTable(h.pool, ctx, `Table ${i}`);
    const a = await addField(h.pool, ctx, t.id, { name: 'A', type: 'text' });
    const b = await addField(h.pool, ctx, t.id, { name: 'B', type: 'date' });
    const results = await Promise.allSettled([
      deleteField(h.pool, ctx, a.id),
      deleteTable(h.pool, ctx, t.id),
      deleteField(h.pool, ctx, b.id),
    ]);
    expectClean(results);
    expect(results[1]!.status).toBe('fulfilled');
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test('createTable after its app is deleted mid-request answers not_found', async () => {
  const h = await makeHarness();
  const o = await owner(h);
  for (let i = 0; i < ROUNDS; i++) {
    const ctx = await newApp(h, o.cookie, o.me, `App ${i}`);
    const results = await Promise.allSettled([deleteApp(h.pool, ctx.appId), createTable(h.pool, ctx, 'Crops')]);
    expectClean(results);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test(`adding a link field racing record writes ${ROUNDS} times never fails with a database error`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const ctx = await newApp(h, o.cookie, o.me, 'Shop');
  const store = new RecordStore(h.pool, authorize);
  const equipmentDef = await createTable(h.pool, ctx, 'Equipment');
  const name = await addField(h.pool, ctx, equipmentDef.id, { name: 'Name', type: 'text' });
  const workOrdersDef = await createTable(h.pool, ctx, 'Work Orders');
  const title = await addField(h.pool, ctx, workOrdersDef.id, { name: 'Title', type: 'text' });
  const equipment = (await getTable(h.pool, equipmentDef.id))!;
  const workOrders = (await getTable(h.pool, workOrdersDef.id))!;
  const records: string[] = [];
  for (let i = 0; i <= ROUNDS; i++) records.push((await store.create(ctx, equipment, { [name.id]: `Tractor ${i}` })).id);
  for (let i = 0; i < ROUNDS; i++) {
    const results = await Promise.allSettled([
      addField(h.pool, ctx, workOrders.id, { name: `Equipment ${i}`, type: 'link', config: { targetTableId: equipment.id } }),
      store.delete(ctx, equipment, records[i]!),
      store.create(ctx, workOrders, { [title.id]: `Job ${i}` }),
    ]);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
        expect((r.reason as AppError).code).toBe('conflict');
      }
    }
  }
});

/** Every rejection is an AppError with one of these codes; a Postgres error fails the test. */
function expectOnly(results: PromiseSettledResult<unknown>[], codes: string[]): void {
  for (const r of results) {
    if (r.status === 'rejected') {
      expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
      expect(codes).toContain((r.reason as AppError).code);
    }
  }
}

test(`adding a link racing deleting its target table ${ROUNDS} times ends clean`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const ctx = await newApp(h, o.cookie, o.me, 'Shop');
  for (let i = 0; i < ROUNDS; i++) {
    const a = await createTable(h.pool, ctx, `Jobs ${i}`);
    const b = await createTable(h.pool, ctx, `Machines ${i}`);
    const results = await Promise.allSettled([
      addField(h.pool, ctx, a.id, { name: 'Machine', type: 'link', config: { targetTableId: b.id } }),
      deleteTable(h.pool, ctx, b.id),
    ]);
    expectOnly(results, ['conflict', 'invalid']);
    // One of the two always wins: either the link was added and the table stayed, or the table went and the link was refused.
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const linkAdded = (await getTable(h.pool, a.id))!.fields.length === 1;
    const targetKept = (await getTable(h.pool, b.id)) !== null;
    expect(targetKept).toBe(linkAdded);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
});

test(`deleting a link field racing deleting its target table ${ROUNDS} times ends clean`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const ctx = await newApp(h, o.cookie, o.me, 'Shop');
  for (let i = 0; i < ROUNDS; i++) {
    const a = await createTable(h.pool, ctx, `Jobs ${i}`);
    const b = await createTable(h.pool, ctx, `Machines ${i}`);
    const link = await addField(h.pool, ctx, a.id, { name: 'Machine', type: 'link', config: { targetTableId: b.id } });
    const results = await Promise.allSettled([deleteField(h.pool, ctx, link.id), deleteTable(h.pool, ctx, b.id)]);
    expectOnly(results, ['conflict']);
    expect(results[0]!.status).toBe('fulfilled');
    expect((await getTable(h.pool, a.id))!.fields).toHaveLength(0);
    expect((await getTable(h.pool, b.id)) !== null).toBe(results[1]!.status === 'rejected');
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
});

test(`deleting a linking table racing record deletes on its target ${ROUNDS * 3} times never fails with a database error`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const ctx = await newApp(h, o.cookie, o.me, 'Shop');
  const store = new RecordStore(h.pool, authorize);
  for (let i = 0; i < ROUNDS * 3; i++) {
    const eDef = await createTable(h.pool, ctx, `Machines ${i}`);
    const name = await addField(h.pool, ctx, eDef.id, { name: 'Name', type: 'text' });
    const wDef = await createTable(h.pool, ctx, `Jobs ${i}`);
    const link = await addField(h.pool, ctx, wDef.id, { name: 'Machine', type: 'link', config: { targetTableId: eDef.id } });
    const e = (await getTable(h.pool, eDef.id))!;
    const w = (await getTable(h.pool, wDef.id))!;
    const linked = await store.create(ctx, e, { [name.id]: 'Swather' });
    const unlinked = await store.create(ctx, e, { [name.id]: 'Baler' });
    await store.create(ctx, w, { [link.id]: linked.id });
    const results = await Promise.allSettled([
      store.delete(ctx, e, unlinked.id),
      deleteTable(h.pool, ctx, w.id),
      store.delete(ctx, e, linked.id),
    ]);
    expectOnly(results, ['conflict', 'not_found']);
    expect(results[0]!.status).toBe('fulfilled');
    expect(results[1]!.status).toBe('fulfilled');
    expect(await getTable(h.pool, w.id)).toBeNull();
    const linkedLeft = (await store.list(ctx, e, {})).items.map((r) => r.id);
    expect(linkedLeft).toEqual(results[2]!.status === 'fulfilled' ? [] : [linked.id]);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
});

test(`record creates on a linking table racing deleteApp ${ROUNDS} times answer only conflict or not_found`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const store = new RecordStore(h.pool, authorize);
  for (let i = 0; i < ROUNDS; i++) {
    const ctx = await newApp(h, o.cookie, o.me, `App ${i}`);
    const eDef = await createTable(h.pool, ctx, 'Machines');
    const wDef = await createTable(h.pool, ctx, 'Jobs');
    const link = await addField(h.pool, ctx, wDef.id, { name: 'Machine', type: 'link', config: { targetTableId: eDef.id } });
    const e = (await getTable(h.pool, eDef.id))!;
    const w = (await getTable(h.pool, wDef.id))!;
    const target = await store.create(ctx, e, {});
    const results = await Promise.allSettled([
      store.create(ctx, w, { [link.id]: target.id }),
      deleteApp(h.pool, ctx.appId),
      store.create(ctx, w, { [link.id]: target.id }),
      store.create(ctx, w, { [link.id]: target.id }),
    ]);
    // A create that only starts after the app's tables are gone finds no table to insert into: that is not_found.
    expectOnly(results, ['conflict', 'not_found']);
    // Either side can be the one Postgres rolls back; an app delete that lost is simply run again.
    if (results[1]!.status === 'rejected') await deleteApp(h.pool, ctx.appId);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test(`record lists and reads on linked tables racing deleteApp ${ROUNDS} times answer only conflict or not_found`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const store = new RecordStore(h.pool, authorize);
  for (let i = 0; i < ROUNDS; i++) {
    const ctx = await newApp(h, o.cookie, o.me, `App ${i}`);
    const eDef = await createTable(h.pool, ctx, 'Machines');
    const wDef = await createTable(h.pool, ctx, 'Jobs');
    await addField(h.pool, ctx, eDef.id, { name: 'Name', type: 'text' });
    const link = await addField(h.pool, ctx, wDef.id, { name: 'Machine', type: 'link', config: { targetTableId: eDef.id } });
    await addField(h.pool, ctx, eDef.id, { name: 'Jobs', type: 'rollup', config: { childTableId: wDef.id, linkFieldId: link.id, fn: 'count', targetFieldId: null } });
    const e = (await getTable(h.pool, eDef.id))!;
    const w = (await getTable(h.pool, wDef.id))!;
    const machine = await store.create(ctx, e, {});
    const job = await store.create(ctx, w, { [link.id]: machine.id });
    const results = await Promise.allSettled([
      store.list(ctx, e, {}),
      store.get(ctx, w, job.id),
      deleteApp(h.pool, ctx.appId),
      store.list(ctx, w, {}),
      store.get(ctx, e, machine.id),
      store.list(ctx, w, { linkField: link.id, linkedTo: machine.id }),
    ]);
    expectOnly(results, ['conflict', 'not_found']);
    if (results[2]!.status === 'rejected') await deleteApp(h.pool, ctx.appId);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
});
