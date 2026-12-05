import type { Me } from '@shortline/shared';
import { trackHarnesses, type Harness } from './harness.js';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { AppError } from '../src/errors.js';
import { deleteApp } from '../src/apps/service.js';
import { schemaName } from '../src/tenant/names.js';
import { RecordStore } from '../src/records/store.js';
import { fieldStates } from '../src/schema/formulaDesign.js';
import { getTables } from '../src/schema/load.js';
import { addField, createTable, deleteField, deleteTable, getTable, updateField } from '../src/schema/service.js';
import { buildYard, type Yard } from './yard.js';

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
        expect(['busy', 'conflict']).toContain((r.reason as AppError).code);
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
    expectOnly(results, ['busy', 'conflict', 'invalid']);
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
    expectOnly(results, ['busy', 'conflict']);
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
    expectOnly(results, ['busy', 'conflict', 'not_found']);
    expect(results[0]!.status).toBe('fulfilled');
    expect(results[1]!.status).toBe('fulfilled');
    expect(await getTable(h.pool, w.id)).toBeNull();
    const linkedLeft = (await store.list(ctx, e, {})).items.map((r) => r.id);
    expect(linkedLeft).toEqual(results[2]!.status === 'fulfilled' ? [] : [linked.id]);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
});

test(`record creates on a linking table racing deleteApp ${ROUNDS} times answer only busy, conflict or not_found`, async () => {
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
    expectOnly(results, ['busy', 'conflict', 'not_found']);
    // Either side can be the one Postgres rolls back; an app delete that lost is simply run again.
    if (results[1]!.status === 'rejected') await deleteApp(h.pool, ctx.appId);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test(`record lists and reads on linked tables racing deleteApp ${ROUNDS} times answer only busy, conflict or not_found`, async () => {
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
    expectOnly(results, ['busy', 'conflict', 'not_found']);
    if (results[2]!.status === 'rejected') await deleteApp(h.pool, ctx.appId);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
});

/** Every field of the yard's app, reloaded, is usable. */
async function expectAllUsable(y: Yard): Promise<void> {
  const { rows } = await y.h.pool.query<{ id: string }>('select id from core.tables where app_id = $1', [y.ctx.appId]);
  const tables = [...(await getTables(y.h.pool, rows.map((r) => r.id))).values()];
  const broken = [...fieldStates(tables)].filter(([, state]) => !state.ok).map(([id]) => id);
  expect(broken).toEqual([]);
}

test(`changing a formula racing adding a formula that uses it ${ROUNDS} times leaves no broken formula`, async () => {
  // A = [Hours] * 2 on Work Orders. Each round changes A, to text in odd rounds and to [Hours] * 3 in even ones, while
  // a new formula [A] * 2 is added. Whichever goes second is checked against what the first left: A cannot become text
  // once a number formula uses it, and a new [A] * 2 is refused while A is text, so in odd rounds exactly one of them
  // is done and in even rounds both are. Every refusal is an AppError ('invalid', or 'conflict' for a clash Postgres
  // broke), and no formula is ever left unusable. Each round removes what it added and puts A back, so every round races.
  const y = await buildYard(makeHarness);
  const a = await y.formula(y.workOrders.id, 'A', '[Hours] * 2');
  for (let i = 0; i < ROUNDS; i++) {
    const results = await Promise.allSettled([
      updateField(y.h.pool, y.ctx, a.id, { config: { expression: i % 2 ? '[Hours] & ""' : '[Hours] * 3' } }),
      addField(y.h.pool, y.ctx, y.workOrders.id, { name: `Use ${i}`, type: 'formula', config: { expression: '[A] * 2' } }),
    ]);
    expectOnly(results, ['invalid', 'busy', 'conflict']);
    if (i % 2) expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    await expectAllUsable(y);
    if (results[1]!.status === 'fulfilled') await deleteField(y.h.pool, y.ctx, results[1].value.id);
    await updateField(y.h.pool, y.ctx, a.id, { config: { expression: '[Hours] * 2' } });
  }
});

test(`changing a formula racing adding, on another table, a formula that reaches it through a lookup, ${ROUNDS} times`, async () => {
  // Work Orders has Due, a lookup of Equipment's Service due (a date formula); Overdue, which would stop any change of
  // Service due's kind, is removed. Each round, at once: Service due becomes text, and Work Orders gains [Due] < today().
  // Adding that formula locks only Work Orders, so only the change's lock on every table of the app keeps the two apart.
  // If the change goes first the new formula compares text with a date and is refused; if the add goes first the change
  // would break it and is refused. Exactly one is done, every refusal is an AppError, and nothing is left unusable. Each
  // round puts Service due back and removes the added formula, so every round races.
  const y = await buildYard(makeHarness);
  await deleteField(y.h.pool, y.ctx, y.f.overdue);
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  for (let i = 0; i < ROUNDS; i++) {
    const results = await Promise.allSettled([
      updateField(y.h.pool, y.ctx, y.f.serviceDue, { config: { expression: '[Name] & ""' } }),
      addField(y.h.pool, y.ctx, y.workOrders.id, { name: `Late ${i}`, type: 'formula', config: { expression: '[Due] < today()' } }),
    ]);
    expectOnly(results, ['invalid', 'busy', 'conflict']);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    await expectAllUsable(y);
    if (results[1]!.status === 'fulfilled') await deleteField(y.h.pool, y.ctx, results[1].value.id);
    await updateField(y.h.pool, y.ctx, y.f.serviceDue, { config: { expression: '[Last service] + 180' } });
  }
});

test(`two changes to formulas of one app at once, ${ROUNDS} times, never leave a broken formula`, async () => {
  // A = [Hours] * 2 and B = [Hours] + 1. Each round, at once: A becomes text, and B becomes [A] * 2. Either change alone
  // is fine; together they are not, so one of them must be refused (an AppError, 'invalid' or 'conflict'). Then both are
  // put back for the next round.
  const y = await buildYard(makeHarness);
  const a = await y.formula(y.workOrders.id, 'A', '[Hours] * 2');
  const b = await y.formula(y.workOrders.id, 'B', '[Hours] + 1');
  const edit = (id: string, expression: string) => updateField(y.h.pool, y.ctx, id, { config: { expression } });
  for (let i = 0; i < ROUNDS; i++) {
    const results = await Promise.allSettled([edit(a.id, '[Hours] & ""'), edit(b.id, '[A] * 2')]);
    expectOnly(results, ['invalid', 'busy', 'conflict']);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
    await expectAllUsable(y);
    await edit(b.id, '[Hours] + 1');
    await edit(a.id, '[Hours] * 2');
  }
});

test(`changing a formula racing deleting a field its new text uses ${ROUNDS} times ends with exactly one of them done`, async () => {
  // A = [Hours] * 2. Each round adds a number field Extra i, then at once changes A to [Extra i] * 2 and deletes Extra i.
  // If the change goes first, the delete is refused because A now uses the field ('conflict'); if the delete goes first,
  // the change is refused because there is no such field ('invalid'). Never both, never neither, and nothing is broken.
  const y = await buildYard(makeHarness);
  const a = await y.formula(y.workOrders.id, 'A', '[Hours] * 2');
  for (let i = 0; i < ROUNDS; i++) {
    const extra = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: `Extra ${i}`, type: 'number' });
    const results = await Promise.allSettled([
      updateField(y.h.pool, y.ctx, a.id, { config: { expression: `[Extra ${i}] * 2` } }),
      deleteField(y.h.pool, y.ctx, extra.id),
    ]);
    expectOnly(results, ['invalid', 'busy', 'conflict']);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    await expectAllUsable(y);
    await updateField(y.h.pool, y.ctx, a.id, { config: { expression: '[Hours] * 2' } });
  }
});
