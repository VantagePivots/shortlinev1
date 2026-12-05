import { randomUUID } from 'node:crypto';
import type { Me } from '@shortline/shared';
import { trackHarnesses, type Harness } from './harness.js';
import type { AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { columnName, linkConstraintName, linkIndexName, schemaName, tableName } from '../src/tenant/names.js';
import { addField, createTable, getTable, updateField } from '../src/schema/service.js';

const makeHarness = trackHarnesses();

async function signedIn(h: Harness) {
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  return { owner, me };
}

async function appContext(h: Harness, cookie: string, me: Me, name: string): Promise<AccessContext> {
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: { name } });
  return resolveAppContext(h.pool, me, made.json().id as string);
}

async function setup() {
  const h = await makeHarness();
  const { owner, me } = await signedIn(h);
  const ctx = await appContext(h, owner.cookie, me, 'Shop');
  const equipment = await createTable(h.pool, ctx, 'Equipment');
  const workOrders = await createTable(h.pool, ctx, 'Work Orders');
  const name = (await addField(h.pool, ctx, equipment.id, { name: 'Name', type: 'text' })).id;
  const serial = (await addField(h.pool, ctx, equipment.id, { name: 'Serial', type: 'text' })).id;
  const year = (await addField(h.pool, ctx, equipment.id, { name: 'Year', type: 'number' })).id;
  const title = (await addField(h.pool, ctx, workOrders.id, { name: 'Title', type: 'text' })).id;
  const cost = (await addField(h.pool, ctx, workOrders.id, { name: 'Cost', type: 'number' })).id;
  const opened = (await addField(h.pool, ctx, workOrders.id, { name: 'Opened', type: 'date' })).id;
  return { h, owner, me, ctx, equipment, workOrders, name, serial, year, title, cost, opened };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const newApp = (s: Setup, name: string) => appContext(s.h, s.owner.cookie, s.me, name);

/** A table in a second signed-up account. */
async function otherAccountTable(h: Harness): Promise<string> {
  const { owner, me } = await signedIn(h);
  const ctx = await appContext(h, owner.cookie, me, 'Elsewhere');
  return (await createTable(h.pool, ctx, 'Stranger')).id;
}

async function columnsOf(h: Harness, accountId: string, tableId: string): Promise<string[]> {
  const { rows } = await h.pool.query<{ column_name: string }>(
    'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
    [schemaName(accountId), tableName(tableId)],
  );
  return rows.map((r) => r.column_name);
}

async function dataType(h: Harness, accountId: string, tableId: string, fieldId: string): Promise<string | undefined> {
  const { rows } = await h.pool.query<{ data_type: string }>(
    'select data_type from information_schema.columns where table_schema = $1 and table_name = $2 and column_name = $3',
    [schemaName(accountId), tableName(tableId), columnName(fieldId)],
  );
  return rows[0]?.data_type;
}

const field = (h: Harness, ctx: AccessContext, tableId: string, input: object) =>
  addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3]);
const refused = (p: Promise<unknown>, key: string, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [key]: message } });

test('a link field is a bigint column with a restricting foreign key and an index', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  expect(link.config).toEqual({ kind: 'link', targetTableId: s.equipment.id });
  expect(await dataType(s.h, s.ctx.accountId, s.workOrders.id, link.id)).toBe('bigint');
  const fk = await s.h.pool.query(`select confdeltype from pg_constraint where conname = $1`, [linkConstraintName(link.id)]);
  expect(fk.rows).toEqual([{ confdeltype: 'r' }]);
  const ix = await s.h.pool.query(`select 1 from pg_indexes where indexname = $1`, [linkIndexName(link.id)]);
  expect(ix.rowCount).toBe(1);
});

test('lookup and rollup fields add no column and keep their settings', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  const before = await columnsOf(s.h, s.ctx.accountId, s.workOrders.id);
  const look = await field(s.h, s.ctx, s.workOrders.id, { name: 'Serial number', type: 'lookup', config: { linkFieldId: link.id, targetFieldId: s.serial } });
  const roll = await field(s.h, s.ctx, s.equipment.id, { name: 'Total cost', type: 'rollup',
    config: { childTableId: s.workOrders.id, linkFieldId: link.id, fn: 'sum', targetFieldId: s.cost } });
  expect(await columnsOf(s.h, s.ctx.accountId, s.workOrders.id)).toEqual(before);
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields.find((f) => f.id === look.id)!.config)
    .toEqual({ kind: 'lookup', linkFieldId: link.id, targetFieldId: s.serial });
  expect(roll.config).toEqual({ kind: 'rollup', childTableId: s.workOrders.id, linkFieldId: link.id, fn: 'sum', targetFieldId: s.cost });
});

test('a table outside this app is refused the same way as a missing one', async () => {
  const s = await setup();
  const otherApp = await newApp(s, 'Office');
  const elsewhere = await createTable(s.h.pool, otherApp, 'Desks');
  const stranger = await otherAccountTable(s.h);
  for (const targetTableId of [elsewhere.id, stranger, randomUUID(), 'x', undefined]) {
    await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId } }),
      'targetTableId', 'Choose a table in this app');
  }
});

test('lookup settings are checked', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'L', type: 'lookup', config: { linkFieldId: s.title, targetFieldId: s.serial } }),
    'linkFieldId', 'Choose a link field in this table');
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'L', type: 'lookup', config: { linkFieldId: link.id, targetFieldId: s.cost } }),
    'targetFieldId', 'Choose a field in the linked table');
  const back = await field(s.h, s.ctx, s.equipment.id, { name: 'Back', type: 'link', config: { targetTableId: s.workOrders.id } });
  await refused(field(s.h, s.ctx, s.equipment.id, { name: 'L', type: 'lookup', config: { linkFieldId: back.id, targetFieldId: link.id } }),
    'targetFieldId', 'Choose a field in the linked table');           // a link is not a plain field
});

test('rollup settings are checked', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  const base = { childTableId: s.workOrders.id, linkFieldId: link.id };
  const roll = (config: object) => field(s.h, s.ctx, s.equipment.id, { name: 'R', type: 'rollup', config: { ...base, ...config } });
  await refused(roll({ childTableId: randomUUID(), fn: 'count', targetFieldId: null }), 'childTableId', 'Choose a table in this app');
  await refused(roll({ linkFieldId: s.title, fn: 'count', targetFieldId: null }), 'linkFieldId', 'Choose a link field in that table that points here');
  await refused(roll({ fn: 'median', targetFieldId: s.cost }), 'fn', 'Choose count, sum, average, smallest or largest');
  await refused(roll({ fn: 'count', targetFieldId: s.cost }), 'targetFieldId', "Count doesn't use a field");
  await refused(roll({ fn: 'sum', targetFieldId: s.opened }), 'targetFieldId', 'Choose a number field');
  await refused(roll({ fn: 'min', targetFieldId: s.title }), 'targetFieldId', 'Choose a number or date field');
  await refused(roll({ fn: 'max', targetFieldId: s.serial }), 'targetFieldId', 'Choose a number or date field');   // a field of the parent, not the child
  await expect(roll({ fn: 'max', targetFieldId: s.opened })).resolves.toMatchObject({ type: 'rollup' });
});

test('settings on a plain field and missing settings are refused', async () => {
  const s = await setup();
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'N', type: 'text', config: { targetTableId: s.equipment.id } }),
    'config', 'Only link, lookup, rollup and formula fields have settings');
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'N', type: 'link' }), 'config', 'Choose what this field connects to');
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'N', type: 'attachment' as never }), 'type', 'Choose a field type');
});

test('required is allowed on a link and refused on lookup and rollup, when adding and when changing', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', required: true, config: { targetTableId: s.equipment.id } });
  expect(link.required).toBe(true);
  expect((await updateField(s.h.pool, s.ctx, link.id, { required: false })).required).toBe(false);
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'S', type: 'lookup', required: true, config: { linkFieldId: link.id, targetFieldId: s.serial } }),
    'required', "A calculated field can't be required");
  const look = await field(s.h, s.ctx, s.workOrders.id, { name: 'S', type: 'lookup', config: { linkFieldId: link.id, targetFieldId: s.serial } });
  await refused(updateField(s.h.pool, s.ctx, look.id, { required: true }), 'required', "A calculated field can't be required");
});

test("a field's settings can't be changed", async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  await expect(updateField(s.h.pool, s.ctx, link.id, { config: { targetTableId: s.workOrders.id } } as never))
    .rejects.toMatchObject({ code: 'invalid', message: "A field's settings can't be changed" });
});

test('a table can link to itself and roll itself up', async () => {
  const s = await setup();
  const parent = await field(s.h, s.ctx, s.equipment.id, { name: 'Attached to', type: 'link', config: { targetTableId: s.equipment.id } });
  await expect(field(s.h, s.ctx, s.equipment.id, { name: 'Attachments', type: 'rollup',
    config: { childTableId: s.equipment.id, linkFieldId: parent.id, fn: 'count', targetFieldId: null } })).resolves.toBeDefined();
});

/** Another account's linked pair: a table with a number field, and a table that links to it. */
async function otherAccountLinks(h: Harness) {
  const { owner, me } = await signedIn(h);
  const ctx = await appContext(h, owner.cookie, me, 'Elsewhere');
  const parent = await createTable(h.pool, ctx, 'Stranger');
  const child = await createTable(h.pool, ctx, 'Stranger jobs');
  const amount = (await addField(h.pool, ctx, child.id, { name: 'Amount', type: 'number' })).id;
  const label = (await addField(h.pool, ctx, parent.id, { name: 'Label', type: 'text' })).id;
  const link = (await addField(h.pool, ctx, child.id, { name: 'Owner', type: 'link', config: { targetTableId: parent.id } })).id;
  return { parent: parent.id, child: child.id, amount, label, link };
}

/** The field message a promise is refused with. */
async function messageOf(p: Promise<unknown>, key: string): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toMatchObject({ code: 'invalid', message: 'Some fields need attention' });
  return (err as { fields: Record<string, string> }).fields[key]!;
}

test("another account's ids in lookup and rollup settings get the same field message as missing ones", async () => {
  const s = await setup();
  const other = await otherAccountLinks(s.h);
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  const lookup = (config: object) => field(s.h, s.ctx, s.workOrders.id, { name: 'L', type: 'lookup', config });
  const rollup = (config: object) => field(s.h, s.ctx, s.equipment.id, { name: 'R', type: 'rollup',
    config: { childTableId: s.workOrders.id, linkFieldId: link.id, fn: 'sum', targetFieldId: s.cost, ...config } });

  const cases: [string, (id: string) => Promise<unknown>, string[]][] = [
    ['linkFieldId', (id) => lookup({ linkFieldId: id, targetFieldId: s.serial }), [other.link]],
    ['targetFieldId', (id) => lookup({ linkFieldId: link.id, targetFieldId: id }), [other.label, other.amount]],
    ['childTableId', (id) => rollup({ childTableId: id }), [other.child, other.parent]],
    ['linkFieldId', (id) => rollup({ linkFieldId: id }), [other.link]],
    ['targetFieldId', (id) => rollup({ targetFieldId: id }), [other.amount, other.label]],
  ];
  for (const [key, attempt, foreign] of cases) {
    const missing = await messageOf(attempt(randomUUID()), key);
    expect(missing, key).toMatch(/^Choose /);
    for (const id of foreign) expect(await messageOf(attempt(id), key), key).toBe(missing);
  }
});
