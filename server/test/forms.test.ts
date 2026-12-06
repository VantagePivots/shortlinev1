import type { FormDef, Me } from '@shortline/shared';
import pg from 'pg';
import type { AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { authorize } from '../src/access/authorize.js';
import { AppError } from '../src/errors.js';
import { createForm, deleteForm, listForms, readForm, tableIdOfForm, updateForm } from '../src/forms/service.js';
import { RecordStore, type StoreLog } from '../src/records/store.js';
import { addField, createTable, deleteField, getTable, updateField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, entry, loadEntry, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const create = (s: Hauling, input: unknown, tableId = s.loads.id) => createForm(s.h.pool, s.store, s.ctx, tableId, input);
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const formCount = async (s: Hauling) => (await s.h.pool.query('select count(*)::int as n from core.forms')).rows[0].n as number;

afterEach(() => {
  vi.restoreAllMocks();
});

test('a form stores its entries in order and reads them back', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, loadEntry(s));
  expect(form).toEqual({ id: expect.stringMatching(UUID), tableId: s.loads.id, name: 'Load entry', fields: [
    entry(f.unit, { keep: true }), entry(f.truck, { keep: true }), entry(f.ticket), entry(f.gross, { required: true }),
    entry(f.tare), entry(f.net), entry(f.date, { hidden: true, default: 'today' })] });
  const rows = (await s.h.pool.query('select field_id, position, default_value from core.form_fields where form_id = $1 order by position', [form.id])).rows;
  expect(rows.map((r) => [r.field_id, r.position, r.default_value])).toEqual([
    [f.unit, 0, null], [f.truck, 1, null], [f.ticket, 2, null], [f.gross, 3, null], [f.tare, 4, null], [f.net, 5, null], [f.date, 6, 'today']]);
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form).toEqual(form);
});

test('defaults are kept in stored form and read back by kind; a link default reads with its record name', async () => {
  const s = await buildHauling(makeHarness);
  const { f, r } = s;
  const form = await create(s, { name: 'Defaults', fields: [entry(f.unit, { default: r.north.id }), entry(f.truck, { default: r.truck1.id }),
    entry(f.ticket, { default: 'T-' }), { ...entry(f.tare), default: 30000 }, entry(f.gross, { default: '80000.50' }),
    entry(f.date, { default: '2026-12-05' }), entry(f.notes, { default: '' })] });
  expect(form.fields.map((e) => e.default)).toEqual([{ id: r.north.id, label: 'North 40' }, { id: r.truck1.id, label: 'Truck 1' },
    'T-', '30000', '80000.50', '2026-12-05', null]);
  const stored = (await s.h.pool.query('select default_value from core.form_fields where form_id = $1 order by position', [form.id])).rows;
  expect(stored.map((x) => x.default_value)).toEqual([r.north.id, r.truck1.id, 'T-', '30000', '80000.50', '2026-12-05', null]);
});

test('a default whose record or choice is gone reads as no default, and nothing is written', async () => {
  const s = await buildHauling(makeHarness);
  const { f, r } = s;
  const status = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Status', type: 'choice', options: ['Full', 'Partial'] })).id;
  const form = await create(s, { name: 'Defaults', fields: [entry(f.unit, { default: r.south.id }), entry(f.truck, { hidden: true, default: r.truck2.id }),
    entry(status, { default: 'Partial' })] });
  await s.store.delete(s.ctx, s.units, r.south.id);
  await s.store.delete(s.ctx, s.trucks, r.truck2.id);
  await updateField(s.h.pool, s.ctx, status, { options: ['Full'] });
  const read = (await readForm(s.h.pool, s.store, s.ctx, form.id)).form;
  expect(read.fields.map((e) => [e.fieldId, e.hidden, e.default])).toEqual([[f.unit, false, null], [f.truck, true, null], [status, false, null]]);
  const stored = (await s.h.pool.query('select default_value from core.form_fields where form_id = $1 order by position', [form.id])).rows;
  expect(stored.map((x) => x.default_value)).toEqual([r.south.id, r.truck2.id, 'Partial']);
});

test('link defaults are named with one read per target table, however many there are', async () => {
  const s = await buildHauling(makeHarness);
  const { f, r } = s;
  const unit2 = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Unit 2', type: 'link', config: { targetTableId: s.units.id } })).id;
  const form = await create(s, { name: 'Links', fields: [entry(f.unit, { default: r.north.id }), entry(f.truck, { default: r.truck1.id }),
    entry(unit2, { default: r.south.id })] });
  const get = vi.spyOn(s.store, 'get');
  const many = vi.spyOn(s.store, 'getMany');
  const read = (await readForm(s.h.pool, s.store, s.ctx, form.id)).form;
  expect(read.fields.map((e) => e.default)).toEqual([
    { id: r.north.id, label: 'North 40' }, { id: r.truck1.id, label: 'Truck 1' }, { id: r.south.id, label: 'South 80' }]);
  expect(get).not.toHaveBeenCalled();
  expect(many.mock.calls.map(([, table, ids]) => [table.id, [...ids].sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual(
    [[s.units.id, [r.north.id, r.south.id].sort()], [s.trucks.id, [r.truck1.id]]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
});

test('reading a form never fails because of what is stored in it', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, { name: 'Odd', fields: [entry(f.unit), entry(f.truck), entry(f.gross), entry(f.date), entry(f.ticket)] });
  const put = (fieldId: string, json: string) =>
    s.h.pool.query('update core.form_fields set default_value = $3::jsonb where form_id = $1 and field_id = $2', [form.id, fieldId, json]);
  await put(f.unit, '{"id": 1}');
  await put(f.truck, '"not-a-record"');
  await put(f.gross, '"heavy"');
  await put(f.date, '[1, 2]');
  await put(f.ticket, '12');
  const read = (await readForm(s.h.pool, s.store, s.ctx, form.id)).form;
  expect(read.fields.map((e) => e.default)).toEqual([null, null, null, null, null]);
});

test('the default form comes first in the list, then custom forms by position', async () => {
  const s = await buildHauling(makeHarness);
  const b = await create(s, loadEntry(s, 'Quick load'));
  const a = await create(s, loadEntry(s, 'A load'));
  expect(await listForms(s.h.pool, s.ctx, s.loads.id)).toEqual([
    { id: 'default', tableId: s.loads.id, name: 'All fields' },
    { id: b.id, tableId: s.loads.id, name: 'Quick load' },
    { id: a.id, tableId: s.loads.id, name: 'A load' }]);
  expect(await listForms(s.h.pool, s.ctx, s.units.id)).toEqual([{ id: 'default', tableId: s.units.id, name: 'All fields' }]);
});

test('a change replaces the name, or the entries whole, or both; a delete removes the form and its entries', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, loadEntry(s));
  const renamed = await updateForm(s.h.pool, s.store, s.ctx, form.id, { name: '  Scale ticket ' });
  expect([renamed.name, renamed.fields]).toEqual(['Scale ticket', form.fields]);
  const short = [entry(f.truck), entry(f.unit), entry(f.notes, { keep: true })];
  const changed = await updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: short });
  expect([changed.name, changed.fields]).toEqual(['Scale ticket', short]);
  expect(await updateForm(s.h.pool, s.store, s.ctx, form.id, {})).toEqual(changed);
  await deleteForm(s.h.pool, s.ctx, form.id);
  await expect(readForm(s.h.pool, s.store, s.ctx, form.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await s.h.pool.query('select 1 from core.form_fields where form_id = $1', [form.id])).rowCount).toBe(0);
});

test('a refused change leaves the form as it was', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, loadEntry(s));
  const other = await create(s, loadEntry(s, 'Other'));
  await refused(updateForm(s.h.pool, s.store, s.ctx, form.id, { name: 'Renamed', fields: [entry(f.ticket)] }),
    { fields: 'Fields the table requires must be on the form: Farm unit, Truck' });
  await expect(updateForm(s.h.pool, s.store, s.ctx, form.id, { name: 'other', fields: [entry(f.unit), entry(f.truck)] }))
    .rejects.toMatchObject({ code: 'conflict', message: 'A form named "other" already exists' });
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form).toEqual(form);
  expect((await readForm(s.h.pool, s.store, s.ctx, other.id)).form).toEqual(other);
});

test('a form body is checked, every problem answered together, and nothing is stored', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const other = await createTable(s.h.pool, s.ctx, 'Other');
  const elsewhere = (await addField(s.h.pool, s.ctx, other.id, { name: 'X', type: 'text' })).id;
  const base = loadEntry(s).fields;
  await refused(create(s, { name: ' ', fields: base }), { name: "Form name can't be blank" });
  await refused(create(s, { name: 'x'.repeat(81), fields: base }), { name: 'Keep the name under 80 characters' });
  await refused(create(s, { name: 'A', fields: 'all' }), { fields: "Give the form's fields as a list" });
  await refused(create(s, { name: 'A', fields: [...base, { fieldId: f.notes, keep: 'yes' }] }), { fields: "Give the form's fields as a list" });
  await refused(create(s, { name: 'A', fields: [...base, entry(elsewhere)] }), { fields: 'Choose fields of this table' });
  await refused(create(s, { name: 'A', fields: [...base, entry('not-a-uuid')] }), { fields: 'Choose fields of this table' });
  await refused(create(s, { name: 'A', fields: [...base, entry(f.ticket)] }), { fields: 'A field can be on a form only once' });
  await refused(create(s, { name: '', fields: [entry(f.ticket), entry(f.net, { keep: true }), entry(f.gross, { hidden: true })] }), {
    name: "Form name can't be blank",
    fields: 'Fields the table requires must be on the form: Farm unit, Truck',
    [f.net]: 'A calculated field can only be shown',
    [f.gross]: 'A field that is not shown needs a default',
  });
  await refused(create(s, { name: 'A', fields: [entry(f.unit, { default: '999999' }), entry(f.truck, { default: 'Truck 1' }),
    entry(f.gross, { default: 'heavy' }), entry(f.date, { default: 'tomorrow' }), entry(f.ticket, { default: 'x'.repeat(10001) })] }), {
    [f.unit]: 'That record no longer exists',
    [f.truck]: 'Pick a record from the list',
    [f.gross]: 'Enter a number',
    [f.date]: 'Enter a real date',
    [f.ticket]: 'Keep this under 10,000 characters',
  });
  expect(await formCount(s)).toBe(0);
});

test('a malformed body is refused with a message, never thrown as an error of its own', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const base = loadEntry(s).fields;
  const list = { fields: "Give the form's fields as a list" };
  for (const bad of [null, 5, 'x', [], [f.notes], { default: 'x' }, { fieldId: 7 }]) {
    await refused(create(s, { name: 'A', fields: [...base, bad] }), list);
  }
  for (const bad of [{}, null, 5, undefined]) await refused(create(s, { name: 'A', fields: bad }), list);
  for (const bad of [{ default: [] }, { default: {} }, { hidden: 1 }, { required: 'true' }]) {
    await refused(create(s, { name: 'A', fields: [...base, { fieldId: f.notes, ...bad }] }), list);
  }
  await refused(create(s, { name: 'A', fields: [entry(f.unit), entry(f.truck), { fieldId: f.notes, hidden: true }] }),
    { [f.notes]: 'A field that is not shown needs a default' });
  await refused(create(s, { name: 'A', fields: [entry(f.unit), entry(f.truck), entry(f.notes, { hidden: true, default: '  ' })] }),
    { [f.notes]: 'A field that is not shown needs a default' });
  for (const body of [null, 'x', 7, []]) {
    await refused(create(s, body), { name: "Form name can't be blank", ...list });
  }
  const form = await create(s, { name: 'Bare', fields: [{ fieldId: f.unit }, { fieldId: f.truck.toUpperCase() }] });
  expect(form.fields).toEqual([entry(f.unit), entry(f.truck)]);
  await refused(updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: { 0: entry(f.unit) } }), list);
  expect(await formCount(s)).toBe(1);
});

test('names are unique in a table ignoring case, and a table can have 50 forms', async () => {
  const s = await buildHauling(makeHarness);
  await create(s, loadEntry(s));
  await expect(create(s, loadEntry(s, 'LOAD ENTRY'))).rejects.toMatchObject({ code: 'conflict', message: 'A form named "LOAD ENTRY" already exists' });
  for (let i = 1; i < 50; i++) await create(s, loadEntry(s, `Form ${i}`));
  await expect(create(s, loadEntry(s, 'One more'))).rejects.toMatchObject({ code: 'invalid', message: 'A table can have up to 50 forms' });
  expect(await formCount(s)).toBe(50);
});

test('two forms made with one name at once: one is stored, the other answers that the name is taken', async () => {
  const s = await buildHauling(makeHarness);
  for (let round = 0; round < 5; round++) {
    const name = `Same ${round}`;
    const results = await Promise.allSettled([create(s, loadEntry(s, name)), create(s, loadEntry(s, name.toUpperCase()))]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((x): x is PromiseRejectedResult => x.status === 'rejected')!;
    expect(failed.reason).toBeInstanceOf(AppError);
    expect(failed.reason).toMatchObject({ code: 'conflict', message: expect.stringMatching(/^A form named ".*" already exists$/) });
  }
  expect(await formCount(s)).toBe(5);
});

test('a form change racing the delete of a field on it leaves only fields that exist', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, loadEntry(s));
  for (let round = 0; round < 6; round++) {
    const extra = (await addField(s.h.pool, s.ctx, s.loads.id, { name: `Extra ${round}`, type: 'text' })).id;
    await updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: [entry(f.unit), entry(f.truck), entry(extra)] });
    const change = updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: [entry(f.unit), entry(f.truck), entry(extra, { keep: true })] });
    const results = await Promise.allSettled([change, deleteField(s.h.pool, s.ctx, extra)]);
    for (const x of results) if (x.status === 'rejected') expect(x.reason).toBeInstanceOf(AppError);
    const stored = (await s.h.pool.query(
      `select ff.field_id from core.form_fields ff left join core.fields fd on fd.id = ff.field_id where ff.form_id = $1 and fd.id is null`,
      [form.id])).rows;
    expect(stored).toEqual([]);
    const read = (await readForm(s.h.pool, s.store, s.ctx, form.id)).form;
    const fieldIds = new Set((await getTable(s.h.pool, s.loads.id))!.fields.map((x) => x.id));
    expect(read.fields.every((e) => fieldIds.has(e.fieldId))).toBe(true);
  }
});

test('a form with every field of a 200-field table is stored with one statement', async () => {
  const s = await buildHauling(makeHarness);
  const wide = await createTable(s.h.pool, s.ctx, 'Wide');
  for (let i = 0; i < 200; i++) await addField(s.h.pool, s.ctx, wide.id, { name: `F${i}`, type: 'text' });
  const fields = (await getTable(s.h.pool, wide.id))!.fields.map((x) => entry(x.id, { default: 'x', keep: true }));
  const sent: string[] = [];
  const query = pg.Client.prototype.query;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = args[0];
    sent.push(typeof text === 'string' ? text : String((text as { text?: unknown })?.text));
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
  await create(s, { name: 'One', fields: fields.slice(0, 1) }, wide.id);
  const forOne = sent.splice(0);
  const form: FormDef = await create(s, { name: 'Everything', fields }, wide.id);
  expect(form.fields).toHaveLength(200);
  expect(sent).toHaveLength(forOne.length);
  expect(sent.filter((q) => /insert into core\.form_fields/.test(q))).toHaveLength(1);
}, 60_000);

test('forms of another app or account, and malformed ids, are not found', async () => {
  const s = await buildHauling(makeHarness);
  const form = await create(s, loadEntry(s));
  const otherApp = await contextOf(s, s.cookie, 'Other app');
  const stranger = await contextOf(s, (await s.h.signUpVerified()).cookie, 'Theirs');
  for (const ctx of [otherApp, stranger]) {
    for (const id of [form.id, 'default', 'not-a-uuid', '00000000-0000-0000-0000-000000000000']) {
      await expect(readForm(s.h.pool, s.store, ctx, id)).rejects.toMatchObject({ code: 'not_found' });
      await expect(updateForm(s.h.pool, s.store, ctx, id, { name: 'Mine' })).rejects.toMatchObject({ code: 'not_found' });
      await expect(deleteForm(s.h.pool, ctx, id)).rejects.toMatchObject({ code: 'not_found' });
    }
    await expect(createForm(s.h.pool, s.store, ctx, s.loads.id, loadEntry(s))).rejects.toMatchObject({ code: 'not_found' });
    await expect(listForms(s.h.pool, ctx, s.loads.id)).rejects.toMatchObject({ code: 'not_found' });
  }
  for (const id of ['default', 'not-a-uuid']) {
    await expect(readForm(s.h.pool, s.store, s.ctx, id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(updateForm(s.h.pool, s.store, s.ctx, id, { name: 'Mine' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(deleteForm(s.h.pool, s.ctx, id)).rejects.toMatchObject({ code: 'not_found' });
  }
  expect(await tableIdOfForm(s.h.pool, form.id)).toBe(s.loads.id);
  expect([await tableIdOfForm(s.h.pool, 'not-a-uuid'), await tableIdOfForm(s.h.pool, '00000000-0000-0000-0000-000000000000')]).toEqual([null, null]);
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form.name).toBe('Load entry');
});

/** A new app of the account signed in with this cookie, as an access context. */
async function contextOf(s: Hauling, cookie: string, appName: string): Promise<AccessContext> {
  const me = (await s.h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json() as Me;
  const made = await s.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: { name: appName } });
  return resolveAppContext(s.h.pool, me, made.json().id as string);
}

/** A store whose mapped database errors are kept, for the forms service to log through. */
function loggingStore(s: Hauling) {
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  return { store: new RecordStore(s.h.pool, authorize, { log }), log, lines };
}

/** Throws `error` from the first statement whose text matches, and lets every other statement through. */
function failFirst(match: RegExp, error: object) {
  const query = pg.Client.prototype.query;
  let thrown = false;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (!thrown && match.test(text)) {
      thrown = true;
      const err = Object.assign(new Error('planted'), error);
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        queueMicrotask(() => (callback as (e: Error) => void)(err));
        return undefined;
      }
      return Promise.reject(err);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
}

test('a text default holds whatever a record could hold, stored as the record would store it', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const odd = 'a\ud800b';
  const record = await s.store.create(s.ctx, s.loads, { [f.unit]: s.r.north.id, [f.truck]: s.r.truck1.id, [f.ticket]: odd });
  const form = await create(s, { name: 'Odd text', fields: [entry(f.unit), entry(f.truck), entry(f.ticket, { default: odd })] });
  expect(form.fields[2]!.default).toBe(record.values[f.ticket]);
  const stored = (await s.h.pool.query('select default_value from core.form_fields where form_id = $1 and field_id = $2', [form.id, f.ticket])).rows;
  expect(stored).toEqual([{ default_value: record.values[f.ticket] }]);
  await expect(s.store.create(s.ctx, s.loads, { [f.unit]: s.r.north.id, [f.truck]: s.r.truck1.id, [f.ticket]: 'a\0b' }))
    .rejects.toMatchObject({ fields: { [f.ticket]: 'Enter text' } });
  await refused(create(s, { name: 'Nul', fields: [entry(f.unit), entry(f.truck), entry(f.ticket, { default: 'a\0b' })] }), { [f.ticket]: 'Enter text' });
});

test('a value the database cannot read in a form write is refused as the list, logged, and nothing is stored', async () => {
  const s = await buildHauling(makeHarness);
  const { store, lines } = loggingStore(s);
  failFirst(/insert into core\.form_fields/, { code: '22P02', message: 'invalid input syntax for type json' });
  await expect(createForm(s.h.pool, store, s.ctx, s.loads.id, loadEntry(s)))
    .rejects.toMatchObject({ code: 'invalid', fields: { fields: "Give the form's fields as a list" } });
  expect(lines).toEqual([[{ pgCode: '22P02', pgMessage: 'invalid input syntax for type json' }, 'forms answered invalid']]);
  expect(await formCount(s)).toBe(0);
});

test('a create whose answer cannot be read back stores nothing', async () => {
  const s = await buildHauling(makeHarness);
  failFirst(/from core\.form_fields where form_id/, { code: '57014', message: 'canceling statement due to statement timeout' });
  await expect(create(s, loadEntry(s))).rejects.toMatchObject({ code: 'busy' });
  expect(await formCount(s)).toBe(0);
  const form = await create(s, loadEntry(s));
  expect(form.name).toBe('Load entry');
});

test('a body with thousands of entries is refused before any record is read', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const many = vi.spyOn(s.store, 'getMany');
  const fields = Array.from({ length: 5000 }, (_, i) => entry(f.unit, { default: String(i + 1) }));
  await refused(create(s, { name: 'Huge', fields }), { fields: 'A field can be on a form only once' });
  await refused(create(s, { name: '', fields: [...fields.slice(0, 1), entry('nope')] }),
    { name: "Form name can't be blank", fields: 'Choose fields of this table' });
  expect(many).not.toHaveBeenCalled();
  expect(await formCount(s)).toBe(0);
});

test('form reads cut off at the time limit answer busy and are logged', async () => {
  const s = await buildHauling(() => makeHarness({ statementTimeoutMs: 300 }));
  const form = await create(s, loadEntry(s));
  const { store, log, lines } = loggingStore(s);
  const holder = await s.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('lock table core.forms in access exclusive mode');
    await expect(listForms(s.h.pool, s.ctx, s.loads.id, log)).rejects.toMatchObject({ code: 'busy' });
    await expect(readForm(s.h.pool, store, s.ctx, form.id)).rejects.toMatchObject({ code: 'busy' });
    await expect(deleteForm(s.h.pool, s.ctx, form.id, log)).rejects.toMatchObject({ code: 'busy' });
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(lines).toHaveLength(3);
  expect(lines.every(([details, message]) => (details as { pgCode: string }).pgCode === '57014' && message === 'forms answered busy')).toBe(true);
  expect((await readForm(s.h.pool, store, s.ctx, form.id)).form.name).toBe('Load entry');
});

test('an attachment field on a form can be shown and required; hidden, kept or given a default it is refused', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const base = loadEntry(s).fields;
  const form = await create(s, { name: 'With ticket', fields: [...base, entry(ticket, { required: true })] });
  expect(form.fields.at(-1)).toEqual(entry(ticket, { required: true }));
  for (const extra of [{ hidden: true }, { keep: true }, { default: 'x' }, { hidden: true, default: 'x' }]) {
    await refused(create(s, { name: 'Bad', fields: [...base, entry(ticket, extra)] }),
      { [ticket]: "An attachment field can't be hidden, kept or given a default" });
  }
  await create(s, loadEntry(s, 'No ticket'));
  await expect(updateField(s.h.pool, s.ctx, ticket, { required: true })).rejects.toMatchObject({
    code: 'invalid', fields: { required: 'These forms would stop working: No ticket' } });
  expect(await formCount(s)).toBe(2);
});
