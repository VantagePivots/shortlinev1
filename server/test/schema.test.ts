import { randomUUID } from 'node:crypto';
import type { Me } from '@shortline/shared';
import { trackHarnesses, type Harness } from './harness.js';
import type { AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { schemaName, tableName } from '../src/tenant/names.js';
import { PG_TYPE } from '../src/schema/fieldTypes.js';
import { getTables } from '../src/schema/load.js';
import {
  addField, createTable, deleteField, deleteTable, getTable, updateField,
} from '../src/schema/service.js';

const makeHarness = trackHarnesses();

async function setup() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } });
  const appId = made.json().id as string;
  const ctx: AccessContext = await resolveAppContext(h.pool, me, appId);
  return { h, owner, me, appId, ctx };
}

async function columnsOf(h: Harness, accountId: string, tableId: string): Promise<string[]> {
  const { rows } = await h.pool.query<{ column_name: string }>(
    'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
    [schemaName(accountId), tableName(tableId)],
  );
  return rows.map((r) => r.column_name);
}

async function tableExists(h: Harness, accountId: string, tableId: string): Promise<boolean> {
  const { rowCount } = await h.pool.query(
    'select 1 from information_schema.tables where table_schema = $1 and table_name = $2',
    [schemaName(accountId), tableName(tableId)],
  );
  return rowCount === 1;
}

const rejects = (p: Promise<unknown>, code: string, message?: string) =>
  expect(p).rejects.toMatchObject({ code, ...(message ? { message } : {}) });

test('PG_TYPE is the fixed column definition per type', () => {
  expect(PG_TYPE).toEqual({
    text: 'text', number: 'numeric(21,6)', date: 'date', checkbox: 'boolean not null default false', choice: 'text',
  });
});

test('creating a table makes a real table in the account schema', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Equipment');
  const cols = await columnsOf(h, ctx.accountId, t.id);
  expect(cols).toEqual(['id', 'version', 'created_at', 'updated_at', 'created_by', 'updated_by']);
  expect(await getTable(h.pool, t.id)).toEqual({ id: t.id, appId: ctx.appId, name: 'Equipment', labelFieldId: null, fields: [] });
});

test('each field type gets its column type', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Things');
  const specs = [
    ['text', 'text', 'text'], ['number', 'number', 'numeric'], ['date', 'date', 'date'],
    ['checkbox', 'checkbox', 'boolean'], ['choice', 'choice', 'text'],
  ] as const;
  for (const [name, type] of specs) {
    await addField(h.pool, ctx, t.id, { name, type, ...(type === 'choice' ? { options: ['A', 'B'] } : {}) });
  }
  const loaded = await getTable(h.pool, t.id);
  expect(loaded!.fields.map((f) => f.position)).toEqual([0, 1, 2, 3, 4]);
  for (const [i, [, , pgType]] of specs.entries()) {
    const f = loaded!.fields[i]!;
    const { rows } = await h.pool.query<{ data_type: string; is_nullable: string }>(
      'select data_type, is_nullable from information_schema.columns where table_schema = $1 and table_name = $2 and column_name = $3',
      [schemaName(ctx.accountId), tableName(t.id), `f_${f.id.replaceAll('-', '')}`],
    );
    expect(rows[0]!.data_type).toBe(pgType);
    expect(rows[0]!.is_nullable).toBe(f.type === 'checkbox' ? 'NO' : 'YES');
  }
});

test('names with quotes and semicolons are stored as labels', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, `Robert"); drop schema core; --`);
  const f = await addField(h.pool, ctx, t.id, { name: `it's "odd"; ok`, type: 'text' });
  expect((await getTable(h.pool, t.id))!.fields[0]!.name).toBe(`it's "odd"; ok`);
  expect(f.name).toBe(`it's "odd"; ok`);
  expect((await getTable(h.pool, t.id))!.name).toBe(`Robert"); drop schema core; --`);
  expect((await h.pool.query('select 1 from core.accounts')).rowCount).toBeGreaterThan(0);
});

test('duplicate table and field names differing only in case are conflicts', async () => {
  const { h, ctx, owner } = await setup();
  const t = await createTable(h.pool, ctx, 'Equipment');
  await rejects(createTable(h.pool, ctx, 'equipment'), 'conflict', 'A table named "equipment" already exists');
  const other = await createTable(h.pool, ctx, 'Barn');
  const rename = await h.app.inject({ method: 'PATCH', url: `/api/tables/${other.id}`, headers: { cookie: owner.cookie }, payload: { name: 'EQUIPMENT' } });
  expect(rename.statusCode).toBe(409);
  expect(rename.json().error.message).toBe('A table named "EQUIPMENT" already exists');
  await addField(h.pool, ctx, t.id, { name: 'Serial', type: 'text' });
  await rejects(addField(h.pool, ctx, t.id, { name: 'SERIAL', type: 'number' }), 'conflict', 'A field named "SERIAL" already exists');
  const second = await addField(h.pool, ctx, t.id, { name: 'Model', type: 'text' });
  await rejects(updateField(h.pool, ctx, second.id, { name: 'serial' }), 'conflict', 'A field named "serial" already exists');
  // Same field name in a different table is fine.
  await addField(h.pool, ctx, other.id, { name: 'Serial', type: 'text' });
  const res = await h.app.inject({ method: 'POST', url: `/api/tables/${t.id}/fields`, headers: { cookie: owner.cookie }, payload: { name: 'serial', type: 'text' } });
  expect(res.statusCode).toBe(409);
});

test('blank and 81-character table and field names are refused', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'x'.repeat(80));
  await rejects(createTable(h.pool, ctx, '   '), 'invalid');
  await expect(createTable(h.pool, ctx, '')).rejects.toMatchObject({ fields: { name: "Table name can't be blank" } });
  await expect(createTable(h.pool, ctx, 'x'.repeat(81))).rejects.toMatchObject({ fields: { name: 'Keep the name under 80 characters' } });
  await expect(addField(h.pool, ctx, t.id, { name: '  ', type: 'text' })).rejects.toMatchObject({ code: 'invalid', fields: { name: "Field name can't be blank" } });
  await expect(addField(h.pool, ctx, t.id, { name: 'y'.repeat(81), type: 'text' })).rejects.toMatchObject({ fields: { name: 'Keep the name under 80 characters' } });
  expect((await addField(h.pool, ctx, t.id, { name: 'y'.repeat(80), type: 'text' })).name).toHaveLength(80);
});

test('choice needs options; other types refuse them', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice' }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: [] }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: ['  '] }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: ['Red', 'red '] }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: ['x'.repeat(81)] }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: Array.from({ length: 101 }, (_, i) => `o${i}`) }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Name', type: 'text', options: ['a'] }), 'invalid');
  await rejects(addField(h.pool, ctx, t.id, { name: 'Name', type: 'bogus' as never }), 'invalid');
  const ok = await addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: [' Red ', 'x'.repeat(80), ...Array.from({ length: 98 }, (_, i) => `o${i}`)] });
  expect(ok.options).toHaveLength(100);
  expect(ok.options![0]).toBe('Red');
  // Failed attempts left nothing behind.
  expect((await getTable(h.pool, t.id))!.fields).toHaveLength(1);
  // Editing choices: replace the list, other types refuse.
  const narrowed = await updateField(h.pool, ctx, ok.id, { options: ['Red'] });
  expect(narrowed.options).toEqual(['Red']);
  const text = await addField(h.pool, ctx, t.id, { name: 'Name', type: 'text' });
  await rejects(updateField(h.pool, ctx, text.id, { options: ['a'] }), 'invalid');
});

test('removing a choice option leaves existing record values untouched', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  const f = await addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: ['Red', 'Gold'] });
  const col = `f_${f.id.replaceAll('-', '')}`;
  await h.pool.query(
    `insert into "${schemaName(ctx.accountId)}"."${tableName(t.id)}" ("${col}", created_by, updated_by) values ('Gold', $1, $1)`, [ctx.userId],
  );
  await updateField(h.pool, ctx, f.id, { options: ['Red'] });
  const { rows } = await h.pool.query(`select "${col}" as v from "${schemaName(ctx.accountId)}"."${tableName(t.id)}"`);
  expect(rows).toEqual([{ v: 'Gold' }]);
});

test('a field type cannot be changed', async () => {
  const { h, ctx, owner } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  const f = await addField(h.pool, ctx, t.id, { name: 'Name', type: 'text' });
  await expect(updateField(h.pool, ctx, f.id, { type: 'number' } as never)).rejects.toMatchObject({
    code: 'invalid', message: "A field's type can't be changed",
  });
  const res = await h.app.inject({ method: 'PATCH', url: `/api/fields/${f.id}`, headers: { cookie: owner.cookie }, payload: { type: 'number', name: 'Z' } });
  expect(res.statusCode).toBe(422);
  expect(res.json().error.message).toBe("A field's type can't be changed");
  expect((await getTable(h.pool, t.id))!.fields[0]).toMatchObject({ name: 'Name', type: 'text' });
});

test('deleting a field drops its column and leaves the others', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  const a = await addField(h.pool, ctx, t.id, { name: 'A', type: 'text' });
  const b = await addField(h.pool, ctx, t.id, { name: 'B', type: 'number' });
  const c = await addField(h.pool, ctx, t.id, { name: 'C', type: 'date' });
  await deleteField(h.pool, ctx, b.id);
  const cols = await columnsOf(h, ctx.accountId, t.id);
  expect(cols).toContain(`f_${a.id.replaceAll('-', '')}`);
  expect(cols).toContain(`f_${c.id.replaceAll('-', '')}`);
  expect(cols).not.toContain(`f_${b.id.replaceAll('-', '')}`);
  const loaded = await getTable(h.pool, t.id);
  expect(loaded!.fields.map((f) => [f.name, f.position])).toEqual([['A', 0], ['C', 2]]);
  const d = await addField(h.pool, ctx, t.id, { name: 'D', type: 'text' });
  expect(d.position).toBe(3);
  await rejects(deleteField(h.pool, ctx, b.id), 'not_found');
});

test('a failed field add leaves no metadata row and no column', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  await addField(h.pool, ctx, t.id, { name: 'Name', type: 'text' });
  const count = async () => Number((await h.pool.query('select count(*) from core.fields where table_id = $1', [t.id])).rows[0].count);
  const beforeRows = await count();
  const beforeCols = await columnsOf(h, ctx.accountId, t.id);
  await rejects(addField(h.pool, ctx, t.id, { name: 'name', type: 'number' }), 'conflict');
  expect(await count()).toBe(beforeRows);
  expect(await columnsOf(h, ctx.accountId, t.id)).toEqual(beforeCols);
});

test('a table holds at most 200 fields', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Wide');
  const ids = Array.from({ length: 200 }, () => randomUUID());
  await h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) select u, $1, 'f' || i, 'text', i - 1
     from unnest($2::uuid[]) with ordinality as x(u, i)`, [t.id, ids],
  );
  await expect(addField(h.pool, ctx, t.id, { name: 'One more', type: 'text' })).rejects.toMatchObject({
    code: 'invalid', message: 'A table can have up to 200 fields',
  });
});

test('deleting a table drops the real table', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  const f = await addField(h.pool, ctx, t.id, { name: 'Name', type: 'text' });
  expect(await tableExists(h, ctx.accountId, t.id)).toBe(true);
  await deleteTable(h.pool, ctx, t.id);
  expect(await tableExists(h, ctx.accountId, t.id)).toBe(false);
  expect(await getTable(h.pool, t.id)).toBeNull();
  expect((await h.pool.query('select 1 from core.fields where id = $1', [f.id])).rowCount).toBe(0);
});

test('deleting an app drops its record tables', async () => {
  const { h, ctx, owner, appId } = await setup();
  const t1 = await createTable(h.pool, ctx, 'Crops');
  const t2 = await createTable(h.pool, ctx, 'Barns');
  await addField(h.pool, ctx, t1.id, { name: 'Name', type: 'text' });
  const del = await h.app.inject({ method: 'DELETE', url: `/api/apps/${appId}`, headers: { cookie: owner.cookie } });
  expect(del.statusCode).toBe(204);
  expect(await tableExists(h, ctx.accountId, t1.id)).toBe(false);
  expect(await tableExists(h, ctx.accountId, t2.id)).toBe(false);
  expect((await h.pool.query('select 1 from core.tables where app_id = $1', [appId])).rowCount).toBe(0);
  expect((await h.pool.query('select 1 from core.apps where id = $1', [appId])).rowCount).toBe(0);
});

test('design routes work end to end with the right statuses', async () => {
  const { h, owner, appId } = await setup();
  const headers = { cookie: owner.cookie };
  const made = await h.app.inject({ method: 'POST', url: `/api/apps/${appId}/tables`, headers, payload: { name: ' Crops ' } });
  expect(made.statusCode).toBe(201);
  const table = made.json();
  expect(table).toMatchObject({ name: 'Crops', appId, fields: [] });
  const renamed = await h.app.inject({ method: 'PATCH', url: `/api/tables/${table.id}`, headers, payload: { name: 'Plants' } });
  expect(renamed.statusCode).toBe(200);
  expect(renamed.json().name).toBe('Plants');
  const field = await h.app.inject({ method: 'POST', url: `/api/tables/${table.id}/fields`, headers, payload: { name: 'Kind', type: 'choice', options: ['A'], required: true } });
  expect(field.statusCode).toBe(201);
  expect(field.json()).toMatchObject({ tableId: table.id, name: 'Kind', type: 'choice', required: true, position: 0, options: ['A'] });
  const patched = await h.app.inject({ method: 'PATCH', url: `/api/fields/${field.json().id}`, headers, payload: { name: 'Variety', required: false } });
  expect(patched.statusCode).toBe(200);
  expect(patched.json()).toMatchObject({ name: 'Variety', required: false, options: ['A'] });
  const list = await h.app.inject({ method: 'GET', url: `/api/apps/${appId}/tables`, headers });
  expect(list.json()).toEqual([expect.objectContaining({ name: 'Plants', fields: [expect.objectContaining({ name: 'Variety' })] })]);
  expect((await h.app.inject({ method: 'DELETE', url: `/api/fields/${field.json().id}`, headers })).statusCode).toBe(204);
  expect((await h.app.inject({ method: 'DELETE', url: `/api/tables/${table.id}`, headers })).statusCode).toBe(204);
  expect((await h.app.inject({ method: 'GET', url: `/api/apps/${appId}/tables`, headers })).json()).toEqual([]);
  expect((await h.app.inject({ method: 'GET', url: `/api/apps/${appId}/tables` })).statusCode).toBe(401);
});

test('design routes are forbidden to a non-admin member and 404 across accounts', async () => {
  const { h, owner, appId, ctx } = await setup();
  const plain = await h.invitedMember(owner.cookie, 'plain@example.com');
  const other = await h.signUpVerified('other@example.com', 'Other Farm');
  const t = await createTable(h.pool, ctx, 'Crops');
  const f = await addField(h.pool, ctx, t.id, { name: 'Name', type: 'text' });

  const calls: Array<[string, string, object?]> = [
    ['GET', `/api/apps/${appId}/tables`],
    ['POST', `/api/apps/${appId}/tables`, { name: 'X' }],
    ['PATCH', `/api/tables/${t.id}`, { name: 'X' }],
    ['DELETE', `/api/tables/${t.id}`],
    ['POST', `/api/tables/${t.id}/fields`, { name: 'X', type: 'text' }],
    ['PATCH', `/api/fields/${f.id}`, { name: 'X' }],
    ['DELETE', `/api/fields/${f.id}`],
  ];
  for (const [method, url, payload] of calls) {
    const member = await h.app.inject({ method: method as 'GET', url, headers: { cookie: plain.cookie }, ...(payload ? { payload } : {}) });
    expect([method, url, member.statusCode]).toEqual([method, url, 403]);
    expect(member.json().error.message).toBe("You don't have access to this app");
    const across = await h.app.inject({ method: method as 'GET', url, headers: { cookie: other.cookie }, ...(payload ? { payload } : {}) });
    expect([method, url, across.statusCode]).toEqual([method, url, 404]);
  }
  for (const url of ['/api/tables/not-a-uuid', `/api/tables/${randomUUID()}`]) {
    expect((await h.app.inject({ method: 'PATCH', url, headers: { cookie: owner.cookie }, payload: { name: 'X' } })).statusCode).toBe(404);
  }
  for (const url of ['/api/fields/not-a-uuid', `/api/fields/${randomUUID()}`]) {
    expect((await h.app.inject({ method: 'DELETE', url, headers: { cookie: owner.cookie } })).statusCode).toBe(404);
  }
  // Nothing changed.
  expect((await getTable(h.pool, t.id))!.name).toBe('Crops');
  expect(await tableExists(h, ctx.accountId, t.id)).toBe(true);
});

test('a choice containing a NUL character is refused when adding or editing choices', async () => {
  const { h, ctx } = await setup();
  const t = await createTable(h.pool, ctx, 'Crops');
  await expect(addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: ['Red', 'Go\u0000ld'] })).rejects.toMatchObject({
    code: 'invalid', fields: { options: "A choice contains a character that can't be used" },
  });
  const f = await addField(h.pool, ctx, t.id, { name: 'Kind', type: 'choice', options: ['Red'] });
  await expect(updateField(h.pool, ctx, f.id, { options: ['\u0000'] })).rejects.toMatchObject({
    fields: { options: "A choice contains a character that can't be used" },
  });
});

test('plain fields load with null settings, singly and in bulk', async () => {
  const { h, ctx } = await setup();
  const a = await createTable(h.pool, ctx, 'Equipment');
  const b = await createTable(h.pool, ctx, 'Work Orders');
  const name = await addField(h.pool, ctx, a.id, { name: 'Name', type: 'text' });
  expect(name.config).toBeNull();
  expect((await getTable(h.pool, a.id))!.fields[0]!.config).toBeNull();
  const both = await getTables(h.pool, [a.id, b.id, randomUUID(), 'nope']);
  expect([...both.keys()].sort()).toEqual([a.id, b.id].sort());
  expect(both.get(a.id)!.fields.map((f) => f.name)).toEqual(['Name']);
});
