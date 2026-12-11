import type { AutomationInput, ListResult } from '@tabulary/shared';
import { automationContext } from '../src/access/context.js';
import { previewReport } from '../src/reports/service.js';
import type { WriteCause } from '../src/records/watch.js';
import { addField, deleteField, getTable } from '../src/schema/service.js';
import { autoNumberIndexName, columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { readAutoNumberConfig } from '@tabulary/shared/autonumber';
import { buildFarm } from './farm.js';
import { trackHarnesses, type Harness } from './harness.js';
import { importing } from './importing.js';
import { csvOf } from './sheets.js';

const makeHarness = trackHarnesses();
const READ_ONLY = "You can't change this field";

type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => Promise<{ statusCode: number; json(): any }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

/** An owner, an app Shop and a table Orders with a Title; `numbered` adds the Automatic number field "PO no." as given. */
async function shop(config: object = { prefix: 'PO-', digits: 4, next: 1001 }, make: () => Promise<Harness> = makeHarness) {
  const h = await make();
  const o = await h.signUpVerified();
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Orders' })).json().id as string;
  const title = (await call('POST', `/api/tables/${table}/fields`, { name: 'Title', type: 'text' })).json().id as string;
  const numbered = await call('POST', `/api/tables/${table}/fields`, { name: 'PO no.', type: 'autonumber', config });
  expect(numbered.statusCode).toBe(201);
  const no = numbered.json().id as string;
  const add = (t = 'x', values: object = {}) => call('POST', `/api/tables/${table}/records`, { values: { [title]: t, ...values } });
  const records = async () => (await call('GET', `/api/tables/${table}/records?limit=200`)).json().items as { id: string; values: Record<string, unknown> }[];
  const numbers = async () => (await records()).map((r) => r.values[no]);
  const settings = async () => readAutoNumberConfig((await getTable(h.pool, table))!.fields.find((f) => f.id === no)!);
  return { h, o, call, appId, table, title, no, add, records, numbers, settings };
}

test('the field is made with its settings, a column with a unique index, and its settings read back with the next number', async () => {
  const s = await shop();
  expect(numbered(await s.call('GET', `/api/apps/${s.appId}/tables`))).toEqual({ kind: 'autonumber', prefix: 'PO-', digits: 4, next: 1001 });
  const col = await s.h.pool.query<{ data_type: string; is_nullable: string }>(
    `select data_type, is_nullable from information_schema.columns where table_schema = 'acct_' || replace($1, '-', '') and column_name = $2`, [s.o.accountId, columnName(s.no)]);
  expect(col.rows).toEqual([{ data_type: 'text', is_nullable: 'NO' }]);
  const index = await s.h.pool.query<{ indexdef: string }>('select indexdef from pg_indexes where indexname = $1', [autoNumberIndexName(s.no)]);
  expect(index.rows[0]!.indexdef).toMatch(/^CREATE UNIQUE INDEX /);
  // Two raw inserts of one number: the index is the last defence.
  const own = qualified(s.o.accountId, s.table);
  const put = () => s.h.pool.query(`insert into ${own} (created_by, updated_by, ${quoteIdent(columnName(s.no))}) values ($1, $1, 'PO-X')`, [s.o.userId]);
  await put();
  await expect(put()).rejects.toMatchObject({ code: '23505' });
  // The defaults are no prefix, 4 digits, from 1 (the table's one record, made above, takes the first number).
  const plain = await s.call('POST', `/api/tables/${s.table}/fields`, { name: 'Plain', type: 'autonumber' });
  expect(plain.json().config).toEqual({ kind: 'autonumber', prefix: '', digits: 4, next: 2 });
  // And a field is deleted with its column, index and counter.
  await deleteField(s.h.pool, await ctxOf(s), plain.json().id);
  expect((await s.h.pool.query('select count(*)::int as n from core.field_counters where field_id = $1', [plain.json().id])).rows[0].n).toBe(0);
});

const numbered = (res: { json(): any }) => res.json().find((t: any) => t.name === 'Orders').fields.find((f: any) => f.type === 'autonumber').config;
async function ctxOf(s: Awaited<ReturnType<typeof shop>>) {
  const { resolveAppContext } = await import('../src/access/context.js');
  return resolveAppContext(s.h.pool, { userId: s.o.userId, email: 'x@example.com', accountId: s.o.accountId, accountName: 'Test Farm', isOwner: true }, s.appId);
}

test('settings are checked: the prefix, the digits and the next number, each as its own message', async () => {
  const s = await shop();
  const bad = async (config: unknown) => {
    const r = await s.call('POST', `/api/tables/${s.table}/fields`, { name: `X${Math.random()}`, type: 'autonumber', config });
    expect(r.statusCode).toBe(422);
    return r.json().error.fields;
  };
  expect(await bad({ prefix: 'A'.repeat(13) })).toEqual({ prefix: 'Keep the start of the number to 12 characters or fewer' });
  expect(await bad({ prefix: 'PO:' })).toEqual({ prefix: 'The start of the number can use letters, digits, spaces and - _ . # / only' });
  expect(await bad({ prefix: 5 })).toEqual({ prefix: 'The start of the number must be text' });
  expect(await bad({ digits: 0 })).toEqual({ digits: 'Digits must be a whole number from 1 to 10' });
  expect(await bad({ digits: 11 })).toEqual({ digits: 'Digits must be a whole number from 1 to 10' });
  expect(await bad({ digits: 2.5 })).toEqual({ digits: 'Digits must be a whole number from 1 to 10' });
  expect(await bad({ next: 0 })).toEqual({ next: 'The next number must be a whole number from 1 to 9,999,999,999' });
  expect(await bad({ next: 10_000_000_000 })).toEqual({ next: 'The next number must be a whole number from 1 to 9,999,999,999' });
  expect(await bad('PO-')).toMatchObject({ prefix: expect.any(String) });
  // The edges are fine.
  for (const config of [{ prefix: 'A b-_.#/9', digits: 10, next: 9_999_999_999 }, { prefix: 'é', digits: 1, next: 1 }]) {
    expect((await s.call('POST', `/api/tables/${s.table}/fields`, { name: `Y${Math.random()}`, type: 'autonumber', config })).statusCode).toBe(201);
  }
  // It is never required, and never has choices.
  expect((await s.call('POST', `/api/tables/${s.table}/fields`, { name: 'Z', type: 'autonumber', required: true })).json().error.fields)
    .toEqual({ required: "An automatic number can't be required" });
  expect((await s.call('POST', `/api/tables/${s.table}/fields`, { name: 'Z', type: 'autonumber', options: ['a'] })).statusCode).toBe(422);
  // A field's type can't be changed to or from it.
  expect((await s.call('PATCH', `/api/fields/${s.no}`, { type: 'text' })).json().error.message).toBe("A field's type can't be changed");
  expect((await s.call('PATCH', `/api/fields/${s.title}`, { type: 'autonumber' })).json().error.message).toBe("A field's type can't be changed");
  expect((await s.call('PATCH', `/api/fields/${s.no}`, { required: true })).json().error.fields).toEqual({ required: "An automatic number can't be required" });
});

test('twenty records made at once are given twenty different numbers in a row', async () => {
  const s = await shop();
  const made = await Promise.all(Array.from({ length: 20 }, (_, i) => s.add(`order ${i}`)));
  expect(made.map((r) => r.statusCode)).toEqual(Array(20).fill(201));
  const given = made.map((r) => r.json().values[s.no] as string).sort();
  expect(given).toEqual(Array.from({ length: 20 }, (_, i) => `PO-${1001 + i}`));
  expect(new Set(await s.numbers()).size).toBe(20);
  expect((await s.settings())!.next).toBe(1021);
});

test('a create that fails leaves no gap, and a deleted record\'s number is not given again', async () => {
  const s = await shop({ prefix: 'PO-', digits: 4, next: 1 });
  await s.h.pool.query('update core.billing set record_cap = 1 where account_id = $1', [s.o.accountId]);
  const first = await s.add('one');
  expect(first.json().values[s.no]).toBe('PO-0001');
  // At the cap the add is refused after the record is written, in the same transaction: its number goes back.
  const refused = await s.add('two');
  expect(refused.statusCode).toBe(403);
  expect((await s.settings())!.next).toBe(2);
  await s.call('DELETE', `/api/tables/${s.table}/records/${first.json().id}`);
  const second = await s.add('three');
  expect(second.json().values[s.no]).toBe('PO-0002');
  await s.call('DELETE', `/api/tables/${s.table}/records/${second.json().id}`);
  expect((await s.add('four')).json().values[s.no]).toBe('PO-0003');
});

test('a number longer than its digits is shown whole, and a prefix or digits changed later applies to new records only', async () => {
  const s = await shop({ prefix: 'WO-', digits: 4, next: 9998 });
  for (const t of ['a', 'b', 'c']) await s.add(t);
  expect(await s.numbers()).toEqual(['WO-9998', 'WO-9999', 'WO-10000']);
  const changed = await s.call('PATCH', `/api/fields/${s.no}`, { config: { prefix: 'PO-', digits: 6 } });
  expect(changed.statusCode).toBe(200);
  expect(changed.json().config).toEqual({ kind: 'autonumber', prefix: 'PO-', digits: 6, next: 10001 });
  await s.add('d');
  expect(await s.numbers()).toEqual(['WO-9998', 'WO-9999', 'WO-10000', 'PO-010001']);
  // A rename in the same patch, and a patch of the name alone, change nothing of the numbers.
  expect((await s.call('PATCH', `/api/fields/${s.no}`, { name: 'Order no.' })).json()).toMatchObject({ name: 'Order no.', config: { prefix: 'PO-', digits: 6, next: 10002 } });
});

test('the next number can be raised, and never set to a number already given', async () => {
  const s = await shop({ prefix: 'PO-', digits: 4, next: 5 });
  await s.add('a');
  await s.add('b');   // PO-0005, PO-0006
  const set = (next: unknown) => s.call('PATCH', `/api/fields/${s.no}`, { config: { next } });
  const lower = await set(6);
  expect([lower.statusCode, lower.json().error.fields]).toEqual([422, { next: 'The next number must be higher than 6, which has been given already' }]);
  expect((await set(1)).json().error.fields.next).toBe('The next number must be higher than 6, which has been given already');
  expect((await set(0)).json().error.fields.next).toBe('The next number must be a whole number from 1 to 9,999,999,999');
  expect((await set(7)).statusCode).toBe(200);
  const raised = await set(500);
  expect(raised.json().config.next).toBe(500);
  expect((await s.add('c')).json().values[s.no]).toBe('PO-0500');
  // The deleted record's number counts as given too.
  const last = (await s.records()).at(-1)!;
  await s.call('DELETE', `/api/tables/${s.table}/records/${last.id}`);
  expect((await set(500)).statusCode).toBe(422);
  expect((await s.add('d')).json().values[s.no]).toBe('PO-0501');
  // A settings patch that is not an object, or names nothing it may change, is refused.
  expect((await s.call('PATCH', `/api/fields/${s.no}`, { config: 'PO-' })).statusCode).toBe(422);
  expect((await s.call('PATCH', `/api/fields/${s.title}`, { config: { next: 3 } })).statusCode).toBe(422);
});

test('a table that already has records is numbered, oldest first, in the transaction that adds the field', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Orders' })).json().id as string;
  const title = (await call('POST', `/api/tables/${table}/fields`, { name: 'Title', type: 'text' })).json().id as string;
  for (const t of ['first made', 'second made', 'third made']) await call('POST', `/api/tables/${table}/records`, { values: { [title]: t } });
  // The record made last is the oldest, and two share a moment: creation time, then id.
  await h.pool.query(`update ${qualified(o.accountId, table)} set created_at = '2026-01-01' where id = 3`);
  await h.pool.query(`update ${qualified(o.accountId, table)} set created_at = '2026-02-01' where id in (1, 2)`);
  const made = await call('POST', `/api/tables/${table}/fields`, { name: 'WO no.', type: 'autonumber', config: { prefix: 'WO-', digits: 4, next: 10 } });
  const no = made.json().id as string;
  expect(made.json().config).toEqual({ kind: 'autonumber', prefix: 'WO-', digits: 4, next: 13 });
  const rows = (await call('GET', `/api/tables/${table}/records?sort=${no}`)).json().items;
  expect(rows.map((r: any) => [r.values[title], r.values[no]])).toEqual([['third made', 'WO-0010'], ['first made', 'WO-0011'], ['second made', 'WO-0012']]);
  expect((await call('POST', `/api/tables/${table}/records`, { values: { [title]: 'next' } })).json().values[no]).toBe('WO-0013');
  // A start too high for the records already there is refused, and the field is not made.
  const tooHigh = await call('POST', `/api/tables/${table}/fields`, { name: 'Big', type: 'autonumber', config: { next: 9_999_999_999 } });
  expect([tooHigh.statusCode, Object.keys(tooHigh.json().error.fields)]).toEqual([422, ['next']]);
  expect(((await call('GET', `/api/apps/${appId}/tables`)).json()[0].fields as { name: string }[]).map((f) => f.name)).toEqual(['Title', 'WO no.']);
});

test('a number is never typed: the API refuses it on a new record and on a change, in the usual words', async () => {
  const s = await shop();
  const made = await s.add('a');
  const rec = made.json();
  const typed = await s.add('b', { [s.no]: 'PO-0001' });
  expect([typed.statusCode, typed.json().error.fields]).toEqual([422, { [s.no]: READ_ONLY }]);
  const empty = await s.add('b', { [s.no]: null });
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { [s.no]: READ_ONLY }]);
  const change = await s.call('PATCH', `/api/tables/${s.table}/records/${rec.id}`, { version: rec.version, values: { [s.no]: 'PO-9' } });
  expect([change.statusCode, change.json().error.fields]).toEqual([422, { [s.no]: READ_ONLY }]);
  // A change of the record's other fields leaves it as given.
  const ok = await s.call('PATCH', `/api/tables/${s.table}/records/${rec.id}`, { version: rec.version, values: { [s.title]: 'renamed' } });
  expect(ok.json().values[s.no]).toBe('PO-1001');
  expect(await s.numbers()).toEqual(['PO-1001']);
});

test('a form numbers its record, and the number can be read like text: in a report column, sorted and filtered', async () => {
  const s = await shop();
  const form = (await s.call('POST', `/api/tables/${s.table}/forms`, { name: 'Entry', fields: [
    { fieldId: s.no, hidden: false, required: false, default: null, keep: false },
    { fieldId: s.title, hidden: false, required: false, default: null, keep: false }] }));
  expect(form.statusCode).toBe(201);
  const saved = await s.call('POST', `/api/forms/${form.json().id}/records`, { values: { [s.title]: 'via form' } });
  expect([saved.statusCode, saved.json().values[s.no]]).toEqual([201, 'PO-1001']);
  const typed = await s.call('POST', `/api/forms/${form.json().id}/records`, { values: { [s.title]: 'v', [s.no]: 'PO-1' } });
  expect(typed.statusCode).toBe(422);
  await s.add('plain');
  await s.add('third');
  const ctx = await ctxOf(s);
  const { RecordStore } = await import('../src/records/store.js');
  const { authorize } = await import('../src/access/authorize.js');
  const store = new RecordStore(s.h.pool, authorize);
  const body = (conditions: object[], dir: 'asc' | 'desc' = 'asc') => ({
    name: 'By number', kind: 'list', columns: [s.no, s.title], sort: [{ fieldId: s.no, dir }], groupBy: null, totals: [],
    filter: { match: 'all', conditions } });
  const run = async (conditions: object[], dir?: 'asc' | 'desc') => ((await previewReport(s.h.pool, store, ctx, s.table, body(conditions, dir), 1)) as ListResult).records.map((r) => r.values[s.no]);
  expect(await run([], 'desc')).toEqual(['PO-1003', 'PO-1002', 'PO-1001']);
  expect(await run([{ fieldId: s.no, op: 'startsWith', value: 'PO-100' }])).toEqual(['PO-1001', 'PO-1002', 'PO-1003']);
  expect(await run([{ fieldId: s.no, op: 'contains', value: '1002' }])).toEqual(['PO-1002']);
  expect(await run([{ fieldId: s.no, op: 'is', value: 'po-1003' }])).toEqual(['PO-1003']);
  expect(await run([{ fieldId: s.no, op: 'notEmpty', value: null }])).toHaveLength(3);
  // It can name the table's records.
  const named = await s.call('PATCH', `/api/tables/${s.table}`, { labelFieldId: s.no });
  expect(named.statusCode).toBe(200);
  expect((await s.records()).map((r: any) => r.label)).toEqual(['PO-1001', 'PO-1002', 'PO-1003']);
  // And a formula can read it as text.
  const f = await s.call('POST', `/api/tables/${s.table}/fields`, { name: 'Tag', type: 'formula', config: { expression: 'upper([PO no.]) & "!"' } });
  expect(f.statusCode).toBe(201);
  expect((await s.records())[0]!.values[f.json().id]).toBe('PO-1001!');
});

test('a person whose role hides the field does not see it, and the records are still numbered', async () => {
  const s = await shop();
  // A member whose role may add records here and sees every field but the number.
  const { ReadGate } = await import('../src/records/readGate.js');
  const { createRole } = await import('../src/roles/service.js');
  const { setMemberRole } = await import('../src/accounts/people.js');
  const ctx = await ctxOf(s);
  const made = await s.h.invitedMember(s.o.cookie, 'crew@example.com');
  const rule = (fields: Record<string, 'hidden' | 'readOnly'>) => ({ add: true, change: true, delete: false, export: true, fields, records: null });
  const hides = await createRole(s.h.pool, ctx, { name: 'Hides', tables: { [s.table]: rule({ [s.no]: 'hidden' }) } }, new ReadGate());
  await setMemberRole(s.h.pool, ctx, made.userId, { role: hides.id });
  const crew = as(s.h, made.cookie);
  const added = await crew('POST', `/api/tables/${s.table}/records`, { values: { [s.title]: 'by crew' } });
  expect(added.statusCode).toBe(201);
  expect(Object.keys(added.json().values)).toEqual([s.title]);
  expect(added.json().label).not.toMatch(/PO-/);
  const seen = (await crew('GET', `/api/tables/${s.table}/records`)).json().items;
  expect(seen.map((r: any) => Object.keys(r.values))).toEqual([[s.title]]);
  expect((await crew('GET', `/api/apps/${s.appId}/tables`)).json()[0].fields.map((f: any) => f.name)).toEqual(['Title']);
  // The owner sees the number the crew's record was given, and the next one carries on from it.
  expect(await s.numbers()).toEqual(['PO-1001']);
  expect((await s.add('by owner')).json().values[s.no]).toBe('PO-1002');
  // Sending the hidden field is refused as an unknown/read-only field, and a filter on it is not offered.
  const sent = await crew('POST', `/api/tables/${s.table}/records`, { values: { [s.title]: 'x', [s.no]: 'PO-1' } });
  expect(sent.statusCode).toBe(422);
});

test('an import numbers every record it adds, one after another, in the transaction that adds them', async () => {
  const base = await importing(makeHarness);
  const { s, upload, check, call } = base;
  const no = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Load no.', type: 'autonumber', config: { prefix: 'L-', digits: 3, next: 7 } })).id;
  await s.reload();
  const names = ['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Paid', 'Grade', 'Notes'];
  const lines = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'].map((t) => [t, '2025-10-03', 'North 40', 'Truck 1', '80000', '30000', 'yes', 'no. 2', 'ok']);
  const view = await upload(csvOf(names, lines));
  const checked = await check(view);
  expect(checked.json().check).toMatchObject({ ready: 5 });
  // The column of the number is not offered as a target, and the file's columns are not matched to it.
  expect(checked.json().match.map((m: any) => m.fieldId)).not.toContain(no);
  const ran = await call('POST', `/api/imports/${view.id}/run`, { ready: 5, sourceVersion: view.sourceVersion });
  expect([ran.statusCode, ran.json().result.added]).toEqual([200, 5]);
  const rows = (await s.store.list(s.ctx, s.loads, { limit: 50 })).items;
  expect(rows.map((r) => r.values[no])).toEqual(['L-007', 'L-008', 'L-009', 'L-010', 'L-011']);
  expect((await getTable(s.h.pool, s.loads.id))!.fields.find((f) => f.id === no)!.config).toMatchObject({ next: 12 });
});

test('a record an automation makes is numbered, once however often its action is delivered', async () => {
  const m = await buildFarm(makeHarness);
  const no = (await addField(m.h.pool, m.ctx, m.units.id, { name: 'Unit no.', type: 'autonumber', config: { prefix: 'U-', digits: 2 } })).id;
  await m.reload();
  const a = await m.automate(m.loads, 'Add a unit', { trigger: { kind: 'added' }, actions: [
    { id: 'a1', kind: 'add', tableId: m.units.id, values: [{ fieldId: m.f.unitName, source: { from: 'fixed', value: 'Made by automation' } }] }] } as Pick<AutomationInput, 'trigger' | 'actions'>);
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const run = (await m.h.pool.query<{ id: string }>(
    `insert into core.automation_runs (automation_id, app_id, record_id, event, depth, status, claimed_at) values ($1, $2, null, 'added', 1, 'running', now()) returning id::text as id`,
    [a.id, m.appId])).rows[0]!.id;
  const cause: WriteCause = { runId: run, actionId: 'a1', automationId: a.id, depth: 1, forRecord: null };
  const made = await m.store.createFor(auto, m.units, { [m.f.unitName]: 'Made by automation' }, cause);
  expect(made.already).toBe(false);
  const read = async (id: string) => (await m.store.readExact(m.ctx, m.units, id)).values[no];
  // The farm's two units were there before the field: numbered at once, oldest first; the automation's is the third.
  expect(await read(m.r.north.id)).toBe('U-01');
  expect(await read(m.r.south.id)).toBe('U-02');
  expect(await read(made.id)).toBe('U-03');
  expect((await m.store.createFor(auto, m.units, { [m.f.unitName]: 'Made by automation' }, cause)).already).toBe(true);
  expect((await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'By hand' })).values[no]).toBe('U-04');
  // An automation can't be told to write the number: the field is no target of a setting.
  await expect(m.store.createFor(auto, m.units, { [m.f.unitName]: 'x', [no]: 'U-99' }, { ...cause, actionId: 'a2' }))
    .rejects.toMatchObject({ code: 'invalid', fields: { [no]: READ_ONLY } });
});

test('a person who may not design the app is refused the settings, and the counter stays where it was', async () => {
  const s = await shop();
  const crew = await s.h.invitedMember(s.o.cookie, 'crew@example.com');
  const r = await as(s.h, crew.cookie)('PATCH', `/api/fields/${s.no}`, { config: { next: 5000 } });
  expect([403, 404]).toContain(r.statusCode);
  expect((await s.settings())!.next).toBe(1001);
});
