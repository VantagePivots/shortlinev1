import { randomUUID } from 'node:crypto';
import type { Condition, Filter, RoleBody, RoleDef, TableRule } from '@shortline/shared';
import { createRole, deleteRole, listRoles, readRole, updateRole } from '../src/roles/service.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, type Workshop } from './reporting.js';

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
  const made = await createRole(w.h.pool, w.ctx, { name: '  Shop crew ', ...crew(w) });
  expect(made).toEqual({ id: expect.any(String), appId: w.appId, version: 1, name: 'Shop crew', ...crew(w) });
  expect(await readRole(w.h.pool, w.ctx, made.id)).toEqual(made);
  const office = await createRole(w.h.pool, w.ctx, { name: 'office', tables: {} });
  const member = await w.h.invitedMember(w.cookie, 'miguel@example.com');
  await w.h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [w.appId, member.userId, made.id]);
  expect(await listRoles(w.h.pool, w.ctx)).toEqual([{ id: office.id, name: 'office', people: 0 }, { id: made.id, name: 'Shop crew', people: 1 }]);
  const next = await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', ...crew(w, { delete: true }), version: 1 });
  expect([next.version, next.name, next.tables[w.workOrders.id]!.delete]).toEqual([2, 'Crew', true]);
  // A save from the old version is told before anything about its body, and writes nothing.
  await expect(updateRole(w.h.pool, w.ctx, made.id, { name: '', tables: 'x', version: 1 })).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  for (const version of [undefined, 0, 1.5, '2']) await refused(updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', tables: {}, version }), { version: CHANGED });
  expect((await stored(w, made.id)).version).toBe(2);
  await deleteRole(w.h.pool, w.ctx, made.id);
  expect((await w.h.pool.query('select 1 from core.app_members')).rowCount).toBe(0);
  await expect(readRole(w.h.pool, w.ctx, made.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('a name must be given, free and not the built-in one; a body is checked against the app as it is; an app has at most 50 roles', async () => {
  const w = await buildWorkshop(makeHarness);
  await createRole(w.h.pool, w.ctx, { name: 'Office', tables: {} });
  await expect(createRole(w.h.pool, w.ctx, { name: 'OFFICE', tables: {} })).rejects.toMatchObject({ code: 'conflict', message: 'A role named "OFFICE" already exists' });
  await refused(createRole(w.h.pool, w.ctx, { name: ' ', tables: {} }), { name: "Role name can't be blank" });
  for (const name of ['App admin', 'app ADMIN']) await refused(createRole(w.h.pool, w.ctx, { name, tables: {} }), { name: 'App admin is the built-in role. Choose another name.' });
  // Every problem comes together, each at its place; a table of another app is no table of this one.
  const other = await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } });
  expect(other.statusCode).toBe(201);
  await refused(createRole(w.h.pool, w.ctx, { name: '', tables: { [w.workOrders.id]: { ...none, fields: { [w.f.cost]: 'secret' }, records: rule(c(w.f.doubled, 'gt', '1')) } } }), {
    name: "Role name can't be blank", [`tables.${w.workOrders.id}.fields.${w.f.cost}`]: 'Choose shown, read-only or hidden',
    [`tables.${w.workOrders.id}.records.0`]: 'A rule can use a text, number, date, checkbox, choice, link or person field' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'X', tables: { [randomUUID()]: none } }), { tables: 'Choose tables of this app' });
  for (const body of [undefined, null, 'x', []]) await refused(createRole(w.h.pool, w.ctx, body), { name: "Role name can't be blank", tables: 'Choose tables of this app' });
  await w.h.pool.query(`insert into core.roles (id, app_id, name, definition) select gen_random_uuid(), $1, 'R' || g, '{"tables":{}}' from generate_series(1, 49) g`, [w.appId]);
  await expect(createRole(w.h.pool, w.ctx, { name: 'One too many', tables: {} })).rejects.toMatchObject({ code: 'invalid', message: 'An app can have up to 50 roles' });
});

test('two saves from one version racing 20 times: one wins and the other is told', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', ...crew(w) });
  for (let round = 0; round < 20; round++) {
    const version = 1 + round;
    const results = await Promise.allSettled(['A', 'B'].map((n) => updateRole(w.h.pool, w.ctx, made.id, { name: `Crew ${n}${round}`, ...crew(w), version })));
    const won = results.filter((r): r is PromiseFulfilledResult<RoleDef> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect([won.length, lost.map((r) => [(r.reason as { code: string }).code, (r.reason as Error).message])]).toEqual([1, [['conflict', CHANGED]]]);
    expect((await readRole(w.h.pool, w.ctx, made.id)).version).toBe(version + 1);
  }
});

test("a field a role's rule uses can't be deleted, naming the roles; a field a role only limits, and a table a role names, leave the role with them", async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await createRole(w.h.pool, w.ctx, { name: 'beta', ...crew(w) });
  const b = await createRole(w.h.pool, w.ctx, { name: 'Alpha', ...crew(w) });
  await createRole(w.h.pool, w.ctx, { name: 'Elsewhere', tables: { [w.equipment.id]: none } });
  await expect(deleteField(w.h.pool, w.ctx, w.f.status)).rejects.toMatchObject({ code: 'conflict', message: 'Roles depend on this field: Alpha, beta' });
  expect((await stored(w, a.id)).version).toBe(1);
  // Due is only read-only for the two roles: it goes, and each role is written back without it, as someone else's save.
  await deleteField(w.h.pool, w.ctx, w.f.due);
  for (const id of [a.id, b.id]) expect(await stored(w, id)).toEqual({ version: 2, definition: { tables: { ...crew(w).tables, [w.workOrders.id]: { ...crew(w).tables[w.workOrders.id]!, fields: { [w.f.cost]: 'hidden' } } } } });
  // A table no other field depends on is deleted, and leaves every role that named it.
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  await addField(w.h.pool, w.ctx, parts.id, { name: 'Name', type: 'text' });
  const withParts = await createRole(w.h.pool, w.ctx, { name: 'Parts desk', tables: { [parts.id]: none, [w.equipment.id]: none } });
  await deleteTable(w.h.pool, w.ctx, parts.id);
  expect(await stored(w, withParts.id)).toEqual({ version: 2, definition: { tables: { [w.equipment.id]: none } } });
});

test('a role save racing the delete of a field its rule names, 20 times, never deadlocks: the delete is refused after the save or the save after the delete', async () => {
  const w = await buildWorkshop(makeHarness);
  for (let round = 0; round < 20; round++) {
    const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Extra ${round}`, type: 'text' })).id;
    const body = { name: `Role ${round}`, tables: { [w.workOrders.id]: { ...none, records: rule(c(extra, 'notEmpty')) } } };
    const [saved, deleted] = await Promise.allSettled([createRole(w.h.pool, w.ctx, body), deleteField(w.h.pool, w.ctx, extra)]);
    const outcome = [saved.status, deleted.status].join(' ');
    expect(['fulfilled rejected', 'rejected fulfilled'], outcome).toContain(outcome);
    if (saved.status === 'rejected') expect((saved.reason as { fields?: unknown }).fields).toEqual({ [`tables.${w.workOrders.id}.records.0`]: 'Choose a field of this table' });
    else expect((deleted as PromiseRejectedResult).reason).toMatchObject({ code: 'conflict', message: `Roles depend on this field: Role ${round}` });
  }
});

test("the built-in name is refused in any capitals and spacing; a name too long or with a character that can't be used is refused at name", async () => {
  const w = await buildWorkshop(makeHarness);
  for (const name of [' app  ADMIN ', 'App\u00a0 Admin', 'APP ADMIN']) await refused(createRole(w.h.pool, w.ctx, { name, tables: {} }), { name: 'App admin is the built-in role. Choose another name.' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'x'.repeat(81), tables: {} }), { name: 'Keep the name under 80 characters' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'Crew\u0007', tables: {} }), { name: "Role name contains a character that can't be used" });
  // Names that only contain the built-in one are free.
  expect((await createRole(w.h.pool, w.ctx, { name: 'App admins', tables: {} })).name).toBe('App admins');
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', tables: {} });
  await refused(updateRole(w.h.pool, w.ctx, made.id, { name: 'app admin', tables: {}, version: 1 }), { name: 'App admin is the built-in role. Choose another name.' });
  await expect(updateRole(w.h.pool, w.ctx, made.id, { name: 'APP ADMINS', tables: {}, version: 1 })).rejects.toMatchObject({ code: 'conflict', message: 'A role named "APP ADMINS" already exists' });
  expect(await stored(w, made.id)).toEqual({ version: 1, definition: { tables: {} } });
});

test("a role of another app of the account answers as one that is not there; two creates of one name at once: one is made, the other is told", async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', tables: {} });
  const yard = await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } });
  const elsewhere = { ...w.ctx, appId: yard.json().id as string };
  // Each call is started only when it is awaited, so none is refused before its refusal is listened for.
  for (const call of [() => readRole(w.h.pool, elsewhere, made.id), () => updateRole(w.h.pool, elsewhere, made.id, { name: 'X', tables: {}, version: 1 }), () => deleteRole(w.h.pool, elsewhere, made.id)]) {
    await expect(call()).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  }
  expect(await listRoles(w.h.pool, elsewhere)).toEqual([]);
  expect(await stored(w, made.id)).toEqual({ version: 1, definition: { tables: {} } });
  await expect(deleteRole(w.h.pool, w.ctx, randomUUID())).rejects.toMatchObject({ code: 'not_found' });

  const results = await Promise.allSettled(['Office', 'OFFICE'].map((name) => createRole(w.h.pool, w.ctx, { name, tables: {} })));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const lost = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!;
  expect(lost.reason).toMatchObject({ code: 'conflict', message: expect.stringMatching(/^A role named "(Office|OFFICE)" already exists$/) });
});

test('a stored body damaged since it was saved is read without what is out of shape, and field and table deletes pass it by', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', ...crew(w) });
  const damaged = { tables: {
    [w.workOrders.id]: { ...none, fields: 'x', records: rule(c(w.f.status, 'isNot', 'Done')) },
    [w.equipment.id]: { ...none, records: { match: 'all', conditions: 'x' } },
    [randomUUID()]: none,
  } };
  const kept = { tables: { [w.equipment.id]: { ...none, fields: { [w.f.name]: 'hidden', [randomUUID()]: 'readOnly' } } } };
  for (const definition of [damaged, kept, { tables: [] }, 'x', null, { tables: { [w.equipment.id]: { ...none, add: 'yes' } } }]) {
    await w.h.pool.query('update core.roles set definition = $2::jsonb where id = $1', [made.id, JSON.stringify(definition)]);
    const read = await readRole(w.h.pool, w.ctx, made.id);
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
  const saved = await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', tables: { [w.equipment.id]: none }, version: 1 });
  expect(await readRole(w.h.pool, w.ctx, made.id)).toEqual(saved);
});

test('a role save racing the delete of a field it limits, or of a table it names, 20 times, never leaves the role naming what is gone', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', tables: { [w.workOrders.id]: none } });
  for (let round = 0; round < 20; round++) {
    const { version } = await stored(w, made.id);
    const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Extra ${round}`, type: 'text' })).id;
    const fieldBody = { name: 'Crew', tables: { [w.workOrders.id]: { ...none, fields: { [extra]: 'hidden' } } }, version };
    const [saved, deleted] = await Promise.allSettled([updateRole(w.h.pool, w.ctx, made.id, fieldBody), deleteField(w.h.pool, w.ctx, extra)]);
    expect(deleted.status).toBe('fulfilled');
    if (saved.status === 'rejected') expect((saved.reason as { fields?: unknown }).fields).toEqual({ [`tables.${w.workOrders.id}.fields`]: 'Choose fields of this table' });
    expect((await stored(w, made.id)).definition).toEqual({ tables: { [w.workOrders.id]: none } });

    const parts = await createTable(w.h.pool, w.ctx, `Parts ${round}`);
    const tableBody = { name: `Parts desk ${round}`, tables: { [parts.id]: none } };
    const [made2, dropped] = await Promise.allSettled([createRole(w.h.pool, w.ctx, tableBody), deleteTable(w.h.pool, w.ctx, parts.id)]);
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
      createRole(w.h.pool, ctx, body),
      w.h.app.inject({ method: 'DELETE', url: `/api/apps/${ctx.appId}`, headers: { cookie: w.cookie } }),
    ]);
    expect(gone.status === 'fulfilled' && gone.value.statusCode).toBe(204);
    if (saved.status === 'rejected') expect(saved.reason).toMatchObject({ code: 'not_found' });
    expect((await w.h.pool.query('select 1 from core.roles where app_id = $1', [ctx.appId])).rowCount).toBe(0);
  }
});
