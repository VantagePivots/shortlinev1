import { randomUUID } from 'node:crypto';
import { ReadGate } from '../src/records/readGate.js';
import pg from 'pg';
import { rolesUseChoice } from '@shortline/shared/roles';
import type { Condition, Filter, RoleBody, RoleDef, TableRule } from '@shortline/shared';
import { createRole, deleteRole, listRoles, readRole, updateRole } from '../src/roles/service.js';
import { addField, createTable, deleteField, deleteTable, updateField } from '../src/schema/service.js';
import { buildCrew, type Crew } from './crew.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, watchConnections, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const CHANGED = 'Someone else saved this role while you were changing it.';
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const rule = (...conditions: Condition[]): Filter => ({ match: 'all', conditions });
const none: TableRule = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const stored = async (w: Workshop, id: string) =>
  (await w.h.pool.query<{ definition: RoleBody; version: number }>('select definition, version from core.roles where id = $1', [id])).rows[0]!;

/** Shop crew as the stage's example has it, for the workshop's tables. */
const crew = (w: Workshop, over: Partial<TableRule> = {}): RoleBody => ({ tables: {
  [w.workOrders.id]: { ...none, change: true, fields: { [w.f.cost]: 'hidden', [w.f.due]: 'readOnly' }, records: rule(c(w.f.status, 'isNot', 'Done')), ...over },
  [w.equipment.id]: none,
} });

test('a role is made, read, listed with how many people hold it, changed from its version and deleted', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: '  Shop crew ', ...crew(w) }, new ReadGate());
  expect(made).toEqual({ id: expect.any(String), appId: w.appId, version: 1, name: 'Shop crew', ...crew(w) });
  expect(await readRole(w.h.pool, w.ctx, made.id, new ReadGate())).toEqual(made);
  const office = await createRole(w.h.pool, w.ctx, { name: 'office', tables: {} }, new ReadGate());
  const member = await w.h.invitedMember(w.cookie, 'miguel@example.com');
  await w.h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [w.appId, member.userId, made.id]);
  expect(await listRoles(w.h.pool, w.ctx)).toEqual([{ id: office.id, name: 'office', people: 0 }, { id: made.id, name: 'Shop crew', people: 1 }]);
  const next = await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', ...crew(w, { delete: true }), version: 1 }, new ReadGate());
  expect([next.version, next.name, next.tables[w.workOrders.id]!.delete]).toEqual([2, 'Crew', true]);
  // A save from the old version is told before anything about its body, and writes nothing.
  await expect(updateRole(w.h.pool, w.ctx, made.id, { name: '', tables: 'x', version: 1 }, new ReadGate())).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  for (const version of [undefined, 0, 1.5, '2']) await refused(updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', tables: {}, version }, new ReadGate()), { version: CHANGED });
  expect((await stored(w, made.id)).version).toBe(2);
  await deleteRole(w.h.pool, w.ctx, made.id);
  expect((await w.h.pool.query('select 1 from core.app_members')).rowCount).toBe(0);
  await expect(readRole(w.h.pool, w.ctx, made.id, new ReadGate())).rejects.toMatchObject({ code: 'not_found' });
});

test('a name must be given, free and not the built-in one; a body is checked against the app as it is; an app has at most 50 roles', async () => {
  const w = await buildWorkshop(makeHarness);
  await createRole(w.h.pool, w.ctx, { name: 'Office', tables: {} }, new ReadGate());
  await expect(createRole(w.h.pool, w.ctx, { name: 'OFFICE', tables: {} }, new ReadGate())).rejects.toMatchObject({ code: 'conflict', message: 'A role named "OFFICE" already exists' });
  await refused(createRole(w.h.pool, w.ctx, { name: ' ', tables: {} }, new ReadGate()), { name: "Role name can't be blank" });
  for (const name of ['App admin', 'app ADMIN']) await refused(createRole(w.h.pool, w.ctx, { name, tables: {} }, new ReadGate()), { name: 'App admin is the built-in role. Choose another name.' });
  // Every problem comes together, each at its place; a table of another app is no table of this one.
  const other = await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } });
  expect(other.statusCode).toBe(201);
  await refused(createRole(w.h.pool, w.ctx, { name: '', tables: { [w.workOrders.id]: { ...none, fields: { [w.f.cost]: 'secret' }, records: rule(c(w.f.doubled, 'gt', '1')) } } }, new ReadGate()), {
    name: "Role name can't be blank", [`tables.${w.workOrders.id}.fields.${w.f.cost}`]: 'Choose shown, read-only or hidden',
    [`tables.${w.workOrders.id}.records.0`]: 'A rule can use a text, number, date, checkbox, choice, link or person field' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'X', tables: { [randomUUID()]: none } }, new ReadGate()), { tables: 'Choose tables of this app' });
  // A table of the account's other app, and a field of another table, are refused as no table or field of this one.
  const yardCtx = { ...w.ctx, appId: other.json().id as string };
  const sheds = await createTable(w.h.pool, yardCtx, 'Sheds');
  const shedName = (await addField(w.h.pool, yardCtx, sheds.id, { name: 'Name', type: 'text' })).id;
  await refused(createRole(w.h.pool, w.ctx, { name: 'X', tables: { [sheds.id]: none } }, new ReadGate()), { tables: 'Choose tables of this app' });
  for (const fieldId of [w.f.name, shedName]) {
    await refused(createRole(w.h.pool, w.ctx, { name: 'X', tables: { [w.workOrders.id]: { ...none, fields: { [fieldId]: 'hidden' } } } }, new ReadGate()),
      { [`tables.${w.workOrders.id}.fields`]: 'Choose fields of this table' });
  }
  await refused(createRole(w.h.pool, w.ctx, { name: 'X', tables: { [w.workOrders.id]: { ...none, records: rule(c(shedName, 'notEmpty')) } } }, new ReadGate()),
    { [`tables.${w.workOrders.id}.records.0`]: 'Choose a field of this table' });
  for (const body of [undefined, null, 'x', []]) await refused(createRole(w.h.pool, w.ctx, body, new ReadGate()), { name: "Role name can't be blank", tables: 'Choose tables of this app' });
  await w.h.pool.query(`insert into core.roles (id, app_id, name, definition) select gen_random_uuid(), $1, 'R' || g, '{"tables":{}}' from generate_series(1, 49) g`, [w.appId]);
  await expect(createRole(w.h.pool, w.ctx, { name: 'One too many', tables: {} }, new ReadGate())).rejects.toMatchObject({ code: 'invalid', message: 'An app can have up to 50 roles' });
});

test('two creates at once in an app with no tables cannot pass the 50-role limit: the second waits for the first and counts its role', async () => {
  const w = await buildWorkshop(makeHarness);
  const yard = (await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } })).json().id as string;
  const ctx = { ...w.ctx, appId: yard };
  await w.h.pool.query(`insert into core.roles (id, app_id, name, definition) select gen_random_uuid(), $1, 'R' || g, '{"tables":{}}' from generate_series(1, 49) g`, [yard]);
  const answer = (p: Promise<RoleDef>) => p.then((r) => r.name, (err: { code: string; message: string }) => ({ code: err.code, message: err.message }));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let reached!: () => void;
  const atInsert = new Promise<void>((r) => { reached = r; });
  let held = false;
  // The first create is held just before its insert, with its count read and its locks taken.
  const watch = watchConnections(w, async (sql) => {
    if (!held && sql.startsWith('insert into core.roles')) {
      held = true;
      reached();
      await gate;
    }
  });
  try {
    const first = answer(createRole(w.h.pool, ctx, { name: 'First', tables: {} }, new ReadGate()));
    await atInsert;
    let settled = false;
    const second = answer(createRole(w.h.pool, ctx, { name: 'Second', tables: {} }, new ReadGate())).finally(() => { settled = true; });
    // The second waits on the app's row until the first is done (a second that did not wait would settle first).
    for (;;) {
      if (settled) break;
      const { rows } = await w.h.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1`, ['select 1 from core.apps where id = $1 for%']);
      if (rows[0]!.n > 0) break;
      await new Promise((r) => setImmediate(r));
    }
    release();
    expect([await first, await second]).toEqual(['First', { code: 'invalid', message: 'An app can have up to 50 roles' }]);
  } finally {
    release();
    watch.restore();
  }
  expect((await w.h.pool.query('select count(*)::int as n from core.roles where app_id = $1', [yard])).rows[0].n).toBe(50);
});

test('two saves from one version racing 20 times: one wins and the other is told', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', ...crew(w) }, new ReadGate());
  for (let round = 0; round < 20; round++) {
    const version = 1 + round;
    const results = await Promise.allSettled(['A', 'B'].map((n) => updateRole(w.h.pool, w.ctx, made.id, { name: `Crew ${n}${round}`, ...crew(w), version }, new ReadGate())));
    const won = results.filter((r): r is PromiseFulfilledResult<RoleDef> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect([won.length, lost.map((r) => [(r.reason as { code: string }).code, (r.reason as Error).message])]).toEqual([1, [['conflict', CHANGED]]]);
    expect((await readRole(w.h.pool, w.ctx, made.id, new ReadGate())).version).toBe(version + 1);
  }
});

test("a field a role's rule uses can't be deleted, naming the roles; a field a role only limits, and a table a role names, leave the role with them", async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await createRole(w.h.pool, w.ctx, { name: 'beta', ...crew(w) }, new ReadGate());
  const b = await createRole(w.h.pool, w.ctx, { name: 'Alpha', ...crew(w) }, new ReadGate());
  await createRole(w.h.pool, w.ctx, { name: 'Elsewhere', tables: { [w.equipment.id]: none } }, new ReadGate());
  await expect(deleteField(w.h.pool, w.ctx, w.f.status)).rejects.toMatchObject({ code: 'conflict', message: 'Roles depend on this field: Alpha, beta' });
  expect((await stored(w, a.id)).version).toBe(1);
  // Due is only read-only for the two roles: it goes, and each role is written back without it, as someone else's save.
  await deleteField(w.h.pool, w.ctx, w.f.due);
  for (const id of [a.id, b.id]) expect(await stored(w, id)).toEqual({ version: 2, definition: { tables: { ...crew(w).tables, [w.workOrders.id]: { ...crew(w).tables[w.workOrders.id]!, fields: { [w.f.cost]: 'hidden' } } } } });
  // A table no other field depends on is deleted, and leaves every role that named it.
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  await addField(w.h.pool, w.ctx, parts.id, { name: 'Name', type: 'text' });
  const withParts = await createRole(w.h.pool, w.ctx, { name: 'Parts desk', tables: { [parts.id]: none, [w.equipment.id]: none } }, new ReadGate());
  await deleteTable(w.h.pool, w.ctx, parts.id);
  expect(await stored(w, withParts.id)).toEqual({ version: 2, definition: { tables: { [w.equipment.id]: none } } });
});

test('a role save racing the delete of a field its rule names, 20 times, never deadlocks: the delete is refused after the save or the save after the delete', async () => {
  const w = await buildWorkshop(makeHarness);
  for (let round = 0; round < 20; round++) {
    const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Extra ${round}`, type: 'text' })).id;
    const body = { name: `Role ${round}`, tables: { [w.workOrders.id]: { ...none, records: rule(c(extra, 'notEmpty')) } } };
    const [saved, deleted] = await Promise.allSettled([createRole(w.h.pool, w.ctx, body, new ReadGate()), deleteField(w.h.pool, w.ctx, extra)]);
    const outcome = [saved.status, deleted.status].join(' ');
    expect(['fulfilled rejected', 'rejected fulfilled'], outcome).toContain(outcome);
    if (saved.status === 'rejected') expect((saved.reason as { fields?: unknown }).fields).toEqual({ [`tables.${w.workOrders.id}.records.0`]: 'Choose a field of this table' });
    else expect((deleted as PromiseRejectedResult).reason).toMatchObject({ code: 'conflict', message: `Roles depend on this field: Role ${round}` });
  }
});

test("the built-in name is refused in any capitals and spacing; a name too long or with a character that can't be used is refused at name", async () => {
  const w = await buildWorkshop(makeHarness);
  for (const name of [' app  ADMIN ', 'App\u00a0 Admin', 'APP ADMIN']) await refused(createRole(w.h.pool, w.ctx, { name, tables: {} }, new ReadGate()), { name: 'App admin is the built-in role. Choose another name.' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'x'.repeat(81), tables: {} }, new ReadGate()), { name: 'Keep the name under 80 characters' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'Crew\u0007', tables: {} }, new ReadGate()), { name: "Role name contains a character that can't be used" });
  // Names that only contain the built-in one are free.
  expect((await createRole(w.h.pool, w.ctx, { name: 'App admins', tables: {} }, new ReadGate())).name).toBe('App admins');
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', tables: {} }, new ReadGate());
  await refused(updateRole(w.h.pool, w.ctx, made.id, { name: 'app admin', tables: {}, version: 1 }, new ReadGate()), { name: 'App admin is the built-in role. Choose another name.' });
  await expect(updateRole(w.h.pool, w.ctx, made.id, { name: 'APP ADMINS', tables: {}, version: 1 }, new ReadGate())).rejects.toMatchObject({ code: 'conflict', message: 'A role named "APP ADMINS" already exists' });
  expect(await stored(w, made.id)).toEqual({ version: 1, definition: { tables: {} } });
});

test("a role of another app of the account answers as one that is not there; two creates of one name at once: one is made, the other is told", async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', tables: {} }, new ReadGate());
  const yard = await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } });
  const elsewhere = { ...w.ctx, appId: yard.json().id as string };
  // Each call is started only when it is awaited, so none is refused before its refusal is listened for.
  for (const call of [() => readRole(w.h.pool, elsewhere, made.id, new ReadGate()), () => updateRole(w.h.pool, elsewhere, made.id, { name: 'X', tables: {}, version: 1 }, new ReadGate()), () => deleteRole(w.h.pool, elsewhere, made.id)]) {
    await expect(call()).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  }
  expect(await listRoles(w.h.pool, elsewhere)).toEqual([]);
  expect(await stored(w, made.id)).toEqual({ version: 1, definition: { tables: {} } });
  await expect(deleteRole(w.h.pool, w.ctx, randomUUID())).rejects.toMatchObject({ code: 'not_found' });

  const results = await Promise.allSettled(['Office', 'OFFICE'].map((name) => createRole(w.h.pool, w.ctx, { name, tables: {} }, new ReadGate())));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const lost = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!;
  expect(lost.reason).toMatchObject({ code: 'conflict', message: expect.stringMatching(/^A role named "(Office|OFFICE)" already exists$/) });
});

test('a stored body damaged since it was saved is read without what is out of shape, and field and table deletes pass it by', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', ...crew(w) }, new ReadGate());
  const damaged = { tables: {
    [w.workOrders.id]: { ...none, fields: 'x', records: rule(c(w.f.status, 'isNot', 'Done')) },
    [w.equipment.id]: { ...none, records: { match: 'all', conditions: 'x' } },
    [randomUUID()]: none,
  } };
  const kept = { tables: { [w.equipment.id]: { ...none, fields: { [w.f.name]: 'hidden', [randomUUID()]: 'readOnly' } } } };
  for (const definition of [damaged, kept, { tables: [] }, 'x', null, { tables: { [w.equipment.id]: { ...none, add: 'yes' } } }]) {
    await w.h.pool.query('update core.roles set definition = $2::jsonb where id = $1', [made.id, JSON.stringify(definition)]);
    const read = await readRole(w.h.pool, w.ctx, made.id, new ReadGate());
    // Out of shape, of no table of the app or no field of the table: left out.
    expect(read.tables).toEqual(definition === kept ? { [w.equipment.id]: { ...none, fields: { [w.f.name]: 'hidden' } } } : {});
    const res = await w.h.app.inject({ method: 'GET', url: `/api/roles/${made.id}`, headers: { cookie: w.cookie } });
    expect(res.statusCode).toBe(200);
  }
  await w.h.pool.query('update core.roles set definition = $2::jsonb where id = $1', [made.id, JSON.stringify(damaged)]);
  // A damaged rule still keeps its field: what it names is read from its conditions, whatever else is wrong.
  await expect(deleteField(w.h.pool, w.ctx, w.f.status)).rejects.toMatchObject({ code: 'conflict', message: 'Roles depend on this field: Crew' });
  await deleteField(w.h.pool, w.ctx, w.f.done);
  await w.h.pool.query('update core.roles set definition = $2::jsonb where id = $1', [made.id, '"x"']);
  await deleteField(w.h.pool, w.ctx, w.f.title);
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  await deleteTable(w.h.pool, w.ctx, parts.id);
  expect(await stored(w, made.id)).toEqual({ version: 1, definition: 'x' });
  // Saving it again stores it whole.
  const saved = await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', tables: { [w.equipment.id]: none }, version: 1 }, new ReadGate());
  expect(await readRole(w.h.pool, w.ctx, made.id, new ReadGate())).toEqual(saved);
});

test('a role save racing the delete of a field it limits, or of a table it names, 20 times, never leaves the role naming what is gone', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', tables: { [w.workOrders.id]: none } }, new ReadGate());
  for (let round = 0; round < 20; round++) {
    const { version } = await stored(w, made.id);
    const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Extra ${round}`, type: 'text' })).id;
    const fieldBody = { name: 'Crew', tables: { [w.workOrders.id]: { ...none, fields: { [extra]: 'hidden' } } }, version };
    const [saved, deleted] = await Promise.allSettled([updateRole(w.h.pool, w.ctx, made.id, fieldBody, new ReadGate()), deleteField(w.h.pool, w.ctx, extra)]);
    expect(deleted.status).toBe('fulfilled');
    if (saved.status === 'rejected') expect((saved.reason as { fields?: unknown }).fields).toEqual({ [`tables.${w.workOrders.id}.fields`]: 'Choose fields of this table' });
    expect((await stored(w, made.id)).definition).toEqual({ tables: { [w.workOrders.id]: none } });

    const parts = await createTable(w.h.pool, w.ctx, `Parts ${round}`);
    const tableBody = { name: `Parts desk ${round}`, tables: { [parts.id]: none } };
    const [made2, dropped] = await Promise.allSettled([createRole(w.h.pool, w.ctx, tableBody, new ReadGate()), deleteTable(w.h.pool, w.ctx, parts.id)]);
    expect(dropped.status).toBe('fulfilled');
    if (made2.status === 'rejected') expect((made2.reason as { fields?: unknown }).fields).toEqual({ tables: 'Choose tables of this app' });
    else expect((await stored(w, made2.value.id)).definition).toEqual({ tables: {} });
  }
});

test('a role made while its app is deleted, 10 times, never deadlocks: the role is made and goes with the app, or the app is already gone', async () => {
  const w = await buildWorkshop(makeHarness);
  for (let round = 0; round < 10; round++) {
    const made = await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: `Yard ${round}` } });
    const ctx = { ...w.ctx, appId: made.json().id as string };
    const tables = [await createTable(w.h.pool, ctx, 'A'), await createTable(w.h.pool, ctx, 'B')];
    const body = { name: 'Crew', tables: Object.fromEntries(tables.map((t) => [t.id, none])) };
    const [saved, gone] = await Promise.allSettled([
      createRole(w.h.pool, ctx, body, new ReadGate()),
      w.h.app.inject({ method: 'DELETE', url: `/api/apps/${ctx.appId}`, headers: { cookie: w.cookie } }),
    ]);
    expect(gone.status === 'fulfilled' && gone.value.statusCode).toBe(204);
    if (saved.status === 'rejected') expect(saved.reason).toMatchObject({ code: 'not_found' });
    expect((await w.h.pool.query('select 1 from core.roles where app_id = $1', [ctx.appId])).rowCount).toBe(0);
  }
});

describe('taking a choice off a field a role\'s record rule names', () => {
  const patchField = (k: Crew, fieldId: string, payload: object) => k.as(k.w)('PATCH', `/api/fields/${fieldId}`, payload);
  /** Shop crew's rule asks for Status Open or Waiting as well; Office's, for Status not Waiting. */
  async function ruled() {
    const k = await buildCrew(makeHarness);
    const { w } = k;
    const wo = w.workOrders.id;
    const crew = await updateRole(w.h.pool, w.ctx, k.roles.crew.id, { ...k.roles.crew, tables: { ...k.roles.crew.tables, [wo]: { ...k.roles.crew.tables[wo]!,
      records: rule(c(k.assigned, 'isMe'), c(w.f.status, 'anyOf', ['Open', 'Waiting'])) } } }, new ReadGate());
    const office = await updateRole(w.h.pool, w.ctx, k.roles.office.id, { ...k.roles.office, tables: { ...k.roles.office.tables, [wo]: { ...k.roles.office.tables[wo]!,
      records: rule(c(w.f.status, 'isNot', 'Waiting')) } } }, new ReadGate());
    return { k, w, wo, crew, office };
  }

  test('is refused, naming the roles, and changes nothing; once the rules no longer name it, it is taken off', async () => {
    const { k, w, wo, crew, office } = await ruled();
    const field = async () => (await w.h.pool.query('select options from core.fields where id = $1', [w.f.status])).rows[0].options as string[];
    const roleRows = async () => (await w.h.pool.query('select id, version, definition from core.roles order by id')).rows;
    const before = [await field(), await roleRows()];
    const refused = await patchField(k, w.f.status, { options: ['Open', 'Done'] });
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: { code: 'conflict', message: rolesUseChoice(['Office', 'Shop crew']) } }]);
    expect([await field(), await roleRows()]).toEqual(before);
    // Its people still see their records.
    expect((await k.as(k.people.miguel)('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(2);
    // With Office's rule mended, only Shop crew is named.
    await updateRole(w.h.pool, w.ctx, office.id, { ...office, tables: { ...office.tables, [wo]: { ...office.tables[wo]!, records: null } } }, new ReadGate());
    const one = await patchField(k, w.f.status, { options: ['Open', 'Done'] });
    expect([one.statusCode, one.json()]).toEqual([409, { error: { code: 'conflict', message: rolesUseChoice(['Shop crew']) } }]);
    // A choice no rule names, adding one, and a new name go through as before.
    const done = await patchField(k, w.f.status, { options: ['Open', 'Waiting'] });
    expect([done.statusCode, done.json().options]).toEqual([200, ['Open', 'Waiting']]);
    expect((await patchField(k, w.f.status, { options: ['Open', 'Waiting', 'Parked'], name: 'State' })).statusCode).toBe(200);
    // The designer changes the rule; then the choice is taken off, and his records are still his to see.
    await updateRole(w.h.pool, w.ctx, crew.id, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, records: rule(c(k.assigned, 'isMe')) } } }, new ReadGate());
    const off = await patchField(k, w.f.status, { options: ['Open', 'Parked'] });
    expect([off.statusCode, off.json().options]).toEqual([200, ['Open', 'Parked']]);
    expect((await k.as(k.people.miguel)('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(2);
  });

  test('in an app with no roles, taking a choice off costs no statement more than renaming the field', async () => {
    const w = await buildWorkshop(makeHarness);
    const statements = async (payload: object) => {
      const sent = vi.spyOn(pg.Client.prototype, 'query');
      try {
        const res = await w.h.app.inject({ method: 'PATCH', url: `/api/fields/${w.f.status}`, headers: { cookie: w.cookie }, payload });
        return [res.statusCode, sent.mock.calls.length];
      } finally {
        sent.mockRestore();
      }
    };
    const renamed = await statements({ name: 'State' });
    expect(await statements({ options: ['Open', 'Done'] })).toEqual(renamed);
  });

  test('a role saved naming the choice while it is being taken off: one of the two is refused, never both through', async () => {
    for (const first of ['field', 'role'] as const) {
      const { k, w, wo } = await ruled();
      await updateRole(w.h.pool, w.ctx, k.roles.office.id, { ...(await readRole(w.h.pool, w.ctx, k.roles.office.id, new ReadGate())), tables: {} }, new ReadGate());
      const crew = await readRole(w.h.pool, w.ctx, k.roles.crew.id, new ReadGate());
      await updateRole(w.h.pool, w.ctx, crew.id, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, records: null } } }, new ReadGate());
      const settle = (p: Promise<unknown>) => p.then(() => 'done', (err: { code: string }) => err.code);
      // The first is held just after it has taken the work orders' table row; the second then waits for that row.
      const held = first === 'field' ? /^select id, name, definition from core\.roles where app_id = \$1 order by id for update/ : /^select version from core\.roles where id = \$1 and app_id = \$2 for update/;
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      let reached!: () => void;
      const holding = new Promise<void>((r) => { reached = r; });
      let once = false;
      const watch = watchConnections(w, async (sql) => {
        if (!once && held.test(sql)) {
          once = true;
          reached();
          await gate;
        }
      });
      const takeOff = () => settle(updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Done'] }));
      const now = await readRole(w.h.pool, w.ctx, crew.id, new ReadGate());
      const save = () => settle(updateRole(w.h.pool, w.ctx, crew.id, { ...now, tables: { ...now.tables, [wo]: { ...now.tables[wo]!,
        records: rule(c(w.f.status, 'is', 'Waiting')) } } }, new ReadGate()));
      try {
        const one = first === 'field' ? takeOff() : save();
        await holding;
        const two = first === 'field' ? save() : takeOff();
        for (;;) {
          const { rows } = await w.h.pool.query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1`, ['select % from core.tables where id = $1%']);
          if (rows[0]!.n > 0) break;
          await new Promise((r) => setImmediate(r));
        }
        release();
        const [a, b] = await Promise.all([one, two]);
        expect([first, a, b]).toEqual([first, 'done', first === 'field' ? 'invalid' : 'conflict']);
      } finally {
        release();
        watch.restore();
      }
    }
  });
});

test('a rule that names a person or a record is answered with their names when read, made and changed; a name is null only for one that is gone', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const baler = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'Old baler' });
  const named = (person: string, machine: string) => ({ tables: {
    [w.workOrders.id]: { ...none, records: rule(c(k.assigned, 'is', { id: person, label: null }), c(w.f.machine, 'is', { id: machine, label: null }),
      c(w.f.machine, 'isNot', { id: baler.id, label: null })) },
    [w.equipment.id]: none,
  } });
  const labels = (role: RoleDef) => role.tables[w.workOrders.id]!.records!.conditions.map((x) => (x.value as { id: string; label: string | null }));
  const made = await createRole(w.h.pool, w.ctx, { name: 'Danas', ...named(k.people.dana.userId, w.m.jd.id) }, new ReadGate());
  const expected = [{ id: k.people.dana.userId, label: 'Dana Reyes' }, { id: w.m.jd.id, label: 'JD 8245R' }, { id: baler.id, label: 'Old baler' }];
  expect(labels(made)).toEqual(expected);
  expect(labels(await readRole(w.h.pool, w.ctx, made.id, new ReadGate()))).toEqual(expected);
  const route = await k.as(w)('GET', `/api/roles/${made.id}`);
  expect(labels(route.json())).toEqual(expected);
  // What is stored keeps no name: a name is read each time, so a renamed record reads with its new one.
  expect(JSON.stringify((await stored(w, made.id)).definition)).not.toContain('Dana Reyes');
  await w.store.update(w.ctx, w.equipment, w.m.jd.id, w.m.jd.version, { [w.f.name]: 'JD 8245R II' });
  const changed = await updateRole(w.h.pool, w.ctx, made.id, { name: 'Danas', ...named(k.people.dana.userId, w.m.jd.id), version: 1 }, new ReadGate());
  expect(labels(changed)).toEqual([expected[0], { id: w.m.jd.id, label: 'JD 8245R II' }, expected[2]]);
  // Dana taken out of the app and the baler deleted: those two are gone, and only they read without a name.
  await w.h.pool.query('delete from core.app_members where app_id = $1 and user_id = $2', [w.appId, k.people.dana.userId]);
  await w.store.delete(w.ctx, w.equipment, baler.id);
  expect(labels(await readRole(w.h.pool, w.ctx, made.id, new ReadGate()))).toEqual([{ id: k.people.dana.userId, label: null }, { id: w.m.jd.id, label: 'JD 8245R II' }, { id: baler.id, label: null }]);
});

test("every statement that writes a role names the role's app as well as its id", async () => {
  const w = await buildWorkshop(makeHarness);
  const notes = await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' });
  await w.reload();
  const watch = watchConnections(w);
  try {
    const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', ...crew(w) }, new ReadGate());
    await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', ...crew(w, { fields: { [notes.id]: 'hidden' } }), version: 1 }, new ReadGate());
    await deleteField(w.h.pool, w.ctx, notes.id);                                          // the role is written back without Notes
    const parts = await createTable(w.h.pool, w.ctx, 'Parts');
    await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', tables: { ...crew(w).tables, [parts.id]: none }, version: 3 }, new ReadGate());
    await deleteTable(w.h.pool, w.ctx, parts.id);                                           // and without Parts
    await deleteRole(w.h.pool, w.ctx, made.id);
  } finally {
    watch.restore();
  }
  const writes = watch.sent.filter((sql) => /^\s*(update|delete from) core\.roles\b/i.test(sql));
  expect(writes.length).toBe(5);
  for (const sql of writes) expect(sql).toMatch(/\bapp_id = \$\d/);
});
