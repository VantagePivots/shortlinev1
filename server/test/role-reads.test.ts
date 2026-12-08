import pg from 'pg';
import { ReadGate } from '../src/records/readGate.js';
import type { Filter, ReportDef, TableDef } from '@shortline/shared';
import { GIVEN_VALUE_BROKEN, NOT_ON_FORM } from '@shortline/shared/forms';
import { reportFieldUses } from '@shortline/shared/reports';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { addAdmin } from '../src/apps/service.js';
import { saveHome } from '../src/apps/home.js';
import { createForm, readForm } from '../src/forms/service.js';
import { createReport } from '../src/reports/service.js';
import { createRole } from '../src/roles/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { addField, createTable, deleteField, getTable, listTables, updateField } from '../src/schema/service.js';
import { buildCrew } from './crew.js';
import { blobNames, jpeg, upload } from './files.js';
import { entry } from './hauling.js';
import { trackHarnesses } from './harness.js';
import { qualified as qualifiedName } from '../src/tenant/names.js';
import { list, summary, watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };
const FULL = { design: true, add: true, change: true, delete: true, export: true, readOnly: [], ruled: false };

/** The crew's app with the foreman's reports and a form, the first three reports on the home page. */
async function setup() {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const defs: ReportDef[] = [];
  const make = (body: object) => createReport(w.h.pool, w.store, w.ctx, wo, body).then((r) => { defs.push(r); return r.id; });
  const byMachine = await make({ name: 'Open work orders by machine', ...summary({ filter: { match: 'all', conditions: [{ fieldId: f.status, op: 'isNot', value: 'Done' }] },
    groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [] }) });
  const shows = await make({ name: 'Work orders', ...list({ columns: [f.title, f.cost, f.due], sort: [{ fieldId: f.title, dir: 'asc' }] }) });
  const byCost = await make({ name: 'Dearest first', ...list({ columns: [f.title], sort: [{ fieldId: f.cost, dir: 'desc' }] }) });
  const costs = await make({ name: 'Costs by machine', ...summary({ groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [{ fieldId: f.cost, fn: 'sum' }] }) });
  const onlyCost = await make({ name: 'Costs', ...list({ columns: [f.cost] }) });
  await saveHome(w.h.pool, w.ctx, { reportIds: [costs, byMachine, shows], version: 1 });
  const form = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'New job', fields: [entry(f.title, { required: true }), entry(f.cost), entry(f.due),
    entry(f.status, { hidden: true, default: 'Open' })] })).id;
  return { k, w, f, wo, r: { byMachine, shows, byCost, costs, onlyCost }, defs, form };
}

test('a hidden field is in no answer: records, table definitions, forms, reports, the home list, an exported file, or a message', async () => {
  const { k, w, f, wo, r, form } = await setup();
  const miguel = k.as(k.people.miguel);
  const secret = [f.cost, f.doubled, k.totalCost, 'Cost', 'Doubled', '1250.5'];   // ids, names and a value; none is text an id could hold by chance
  const urls = [`/api/apps/${w.appId}/tables`, `/api/tables/${wo}`, `/api/tables/${w.equipment.id}`, `/api/tables/${wo}/records?limit=200`, `/api/tables/${wo}/records/${k.o.leak.id}`,
    `/api/tables/${w.equipment.id}/records`, `/api/apps/${w.appId}/forms`, `/api/tables/${wo}/forms`, `/api/forms/${form}`, `/api/apps/${w.appId}/reports`, `/api/tables/${wo}/reports`,
    `/api/apps/${w.appId}/home`, `/api/reports/${r.byMachine}`, `/api/reports/${r.byMachine}/run`, `/api/reports/${r.shows}`, `/api/reports/${r.shows}/run`,
    `/api/reports/${r.shows}/export?format=csv`, `/api/reports/${r.byMachine}/export?format=csv`, `/api/apps/${w.appId}/people`];
  for (const url of urls) {
    const res = await miguel('GET', url);
    expect([url, res.statusCode]).toEqual([url, 200]);
    for (const word of secret) expect([url, word, res.body.includes(word)]).toEqual([url, word, false]);
  }
  // What he does receive: the table with his rights.
  const table = (await miguel('GET', `/api/tables/${wo}`)).json() as TableDef;
  expect(table.fields.map((x) => x.name)).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Done', 'Make', 'Assigned To']);
  expect(table.access).toEqual({ design: false, add: false, change: true, delete: false, export: true, readOnly: [f.due], ruled: true });
  expect((await miguel('GET', `/api/tables/${w.equipment.id}`)).json().access).toEqual({ design: false, add: false, change: false, delete: false, export: false, readOnly: [], ruled: false });
  expect((await k.as(w)('GET', `/api/tables/${wo}`)).json().access).toEqual(FULL);
  expect((await miguel('GET', `/api/apps/${w.appId}/tables`)).json()).toEqual([(await miguel('GET', `/api/tables/${w.equipment.id}`)).json(), table]);
  const view = (await miguel('GET', `/api/forms/${form}`)).json();
  expect(view.form.fields.map((e: { fieldId: string }) => e.fieldId)).toEqual([f.title, f.due, f.status]);
  expect(view.table).toEqual(table);
  // The report that showed Cost, without it; its table as he receives it.
  const report = (await miguel('GET', `/api/reports/${r.shows}`)).json();
  expect([report.report.columns, report.table]).toEqual([[f.title, f.due], table]);
  expect((await miguel('GET', `/api/reports/${r.shows}/run`)).json().columns).toEqual([f.title, f.due]);
  // A report that sorts or totals by Cost, or shows nothing else, does not exist for him: not in a list, on the home page or at its address.
  const listed = (await miguel('GET', `/api/apps/${w.appId}/reports`)).json();
  expect(listed.map((x: { name: string }) => x.name)).toEqual(['Open work orders by machine', 'Work orders']);
  expect(listed[1].columns).toEqual([f.title, f.due]);
  expect((await miguel('GET', `/api/tables/${wo}/reports`)).json()).toEqual(listed.map(({ tableName: _, ...x }: { tableName: string }) => x));
  expect((await miguel('GET', `/api/apps/${w.appId}/home`)).json()).toEqual({ reportIds: [r.byMachine, r.shows], version: 2 });
  for (const id of [r.byCost, r.costs, r.onlyCost]) {
    for (const tail of ['', '/run', '/export?format=csv']) expect([tail, (await miguel('GET', `/api/reports/${id}${tail}`)).json()]).toEqual([tail, NOT_FOUND]);
  }
  // A value sent for a hidden field is answered as one for a field that does not exist.
  const sent = async (fieldId: string) => (await miguel('PATCH', `/api/tables/${wo}/records/${k.o.leak.id}`, { version: 1, values: { [fieldId]: 5 } })).json();
  expect(await sent(f.cost)).toEqual({ error: { code: 'invalid', message: 'Some fields need attention', fields: { [f.cost]: 'Unknown field' } } });
  expect((await sent('00000000-0000-4000-8000-000000000000')).error.fields).toEqual({ '00000000-0000-4000-8000-000000000000': 'Unknown field' });
  // Office sees all of it.
  expect((await k.as(k.people.rosa)('GET', `/api/apps/${w.appId}/reports`)).json()).toHaveLength(5);
  expect((await k.as(k.people.rosa)('GET', `/api/tables/${wo}`)).json().fields.map((x: { name: string }) => x.name)).toContain('Cost');
});

test('the same report gives each person the totals of the records they may see, in a run, a page, an export and a rollup', async () => {
  const { k, w, f, r } = await setup();
  const run = async (who: Parameters<typeof k.as>[0], id: string) => (await k.as(who)('GET', `/api/reports/${id}/run`)).json();
  const groups = async (who: Parameters<typeof k.as>[0], id: string) => {
    const res = await run(who, id);
    return [res.total.count, ...res.groups.map((g: { label: string; count: number; values: string[] }) => [g.label, g.count, ...g.values])];
  };
  // Open work orders by machine: Miguel has two on the JD, Dana one on the Kubota, Rosa and the owner all three.
  expect(await groups(k.people.miguel, r.byMachine)).toEqual([2, ['JD 8245R', 2]]);
  expect(await groups(k.people.dana, r.byMachine)).toEqual([1, ['Kubota M7', 1]]);
  for (const who of [k.people.rosa, w]) expect(await groups(who, r.byMachine)).toEqual([3, ['JD 8245R', 2], ['Kubota M7', 1]]);
  // Costs by machine, which only Office and the owner may run: every record's cost.
  expect(await groups(k.people.rosa, r.costs)).toEqual([4, ['JD 8245R', 2, '1550.5'], ['Kubota M7', 2, '400.1']]);
  // A list: his two, and a file of exactly those.
  const page = await run(k.people.miguel, r.shows);
  expect([page.total, page.records.map((x: { values: Record<string, unknown> }) => x.values[f.title])]).toEqual([2, ['Hydraulic leak', 'Replace filter']]);
  const csv = (await k.as(k.people.miguel)('GET', `/api/reports/${r.shows}/export?format=csv`)).body;
  expect(csv).toBe('\uFEFFTitle,Due\r\nHydraulic leak,2026-12-10\r\nReplace filter,2026-12-20\r\n');
  expect((await k.as(k.people.rosa)('GET', `/api/reports/${r.shows}/export?format=csv`)).body.split('\r\n')).toHaveLength(6);
  // A rollup is worked out over the records its reader may see: a count of work orders on each machine.
  const count = (await k.as(w)('POST', `/api/tables/${w.equipment.id}/fields`, { name: 'Jobs', type: 'rollup',
    config: { childTableId: w.workOrders.id, linkFieldId: f.machine, fn: 'count', targetFieldId: null } })).json().id as string;
  const jobs = async (who: Parameters<typeof k.as>[0]) => Object.fromEntries((await k.as(who)('GET', `/api/tables/${w.equipment.id}/records`)).json().items
    .map((x: { label: string; values: Record<string, unknown> }) => [x.label, x.values[count]]));
  expect(await jobs(k.people.miguel)).toEqual({ 'JD 8245R': 2, 'Kubota M7': 0, 'Case 340': 0 });
  expect(await jobs(k.people.dana)).toEqual({ 'JD 8245R': 0, 'Kubota M7': 1, 'Case 340': 0 });
  expect(await jobs(k.people.rosa)).toEqual({ 'JD 8245R': 2, 'Kubota M7': 2, 'Case 340': 0 });
});

test('the owner and an App admin are told what they were told before, with every right', async () => {
  const { k, w, wo, form } = await setup();
  await addAdmin(w.h.pool, w.appId, k.people.nobody.userId);
  // Every right, and the field records are named by: no record name is chosen, so each table's first plain field.
  const whole = async (id: string) => ({ ...(await getTable(w.h.pool, id))!, access: FULL, nameFieldId: id === wo ? w.f.title : w.f.name });
  const before = {
    tables: JSON.stringify(await Promise.all((await listTables(w.h.pool, w.appId)).map((t) => whole(t.id)))),
    table: JSON.stringify(await whole(wo)),
    form: (await readForm(w.h.pool, w.store, w.ctx, form)).form,
  };
  expect(JSON.parse(before.tables).map((t: TableDef) => t.name)).toEqual(['Equipment', 'Work Orders']);
  // The positions are as stored, gaps and all: a designer sees the table as it is.
  expect(JSON.parse(before.table).fields.map((x: { position: number }) => x.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  for (const who of [w, k.people.nobody]) {
    const as = k.as(who);
    expect((await as('GET', `/api/apps/${w.appId}/tables`)).body).toBe(before.tables);
    expect((await as('GET', `/api/tables/${wo}`)).body).toBe(before.table);
    const view = await as('GET', `/api/forms/${form}`);
    expect(view.body).toBe(JSON.stringify({ form: before.form, table: await whole(wo), timeZone: view.json().timeZone }));
    expect(view.json().form.fields).toHaveLength(4);
  }
});

test('a table a role does not name is absent everywhere, as the far end of a link too; a hidden record-name field names records by their number', async () => {
  const { k, w, f, wo } = await setup();
  await createForm(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'New machine', fields: [entry(f.name), entry(f.make)] });
  const only = await createRole(w.h.pool, w.ctx, { name: 'Counter', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: {}, records: null } } }, new ReadGate());
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: only.id });
  const counter = k.as(k.people.nobody);
  expect((await counter('GET', `/api/apps/${w.appId}/tables`)).json().map((t: TableDef) => t.name)).toEqual(['Work Orders']);
  // No link to Equipment, and no lookup through it.
  const table = (await counter('GET', `/api/tables/${wo}`)).json() as TableDef;
  expect(table.fields.map((x) => x.name)).toEqual(['Title', 'Status', 'Due', 'Cost', 'Done', 'Doubled', 'Assigned To']);
  const leak = (await counter('GET', `/api/tables/${wo}/records/${k.o.leak.id}`)).json();
  expect([Object.keys(leak.values).includes(f.machine), Object.keys(leak.values).includes(f.machineMake)]).toEqual([false, false]);
  for (const url of [`/api/tables/${w.equipment.id}`, `/api/tables/${w.equipment.id}/records`, `/api/tables/${w.equipment.id}/records/${w.m.jd.id}`,
    `/api/tables/${w.equipment.id}/forms`]) {
    expect([url, (await counter('GET', url)).json()]).toEqual([url, NOT_FOUND]);
  }
  expect((await counter('GET', `/api/tables/${wo}/records?linkField=${f.machine}&linkedTo=${w.m.jd.id}`)).json().error.message).toBe("Can't list records by that field");
  // The app's forms are those of the tables he may open.
  expect((await counter('GET', `/api/apps/${w.appId}/forms`)).json().map((x: { name: string }) => x.name)).toEqual(['New job']);
  expect((await k.as(w)('GET', `/api/apps/${w.appId}/forms`)).json().map((x: { name: string }) => x.name)).toEqual(['New machine', 'New job']);
  // Another role sees Equipment without its Name: every machine is named by its number, in the link and in a group. No
  // record-name field is chosen, so Equipment is named by its first plain field, Name: the definition says so to the
  // designer, and names no field to the role's people.
  expect(w.equipment.labelFieldId).toBeNull();
  const noName = await createRole(w.h.pool, w.ctx, { name: 'Nameless', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: {}, records: null },
    [w.equipment.id]: { add: false, change: false, delete: false, export: true, fields: { [f.name]: 'hidden' }, records: null } } }, new ReadGate());
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: noName.id });
  const named = async () => [(await counter('GET', `/api/tables/${wo}/records/${k.o.leak.id}`)).json().values[f.machine],
    (await counter('GET', `/api/tables/${w.equipment.id}/records`)).json().items.map((r: { label: string }) => r.label)];
  const byNumber = [{ id: w.m.jd.id, label: `Record ${w.m.jd.id}` }, [`Record ${w.m.jd.id}`, `Record ${w.m.kubota.id}`, `Record ${w.m.case.id}`]];
  expect(await named()).toEqual(byNumber);
  const definitions = async () => [(await k.as(w)('GET', `/api/tables/${w.equipment.id}`)).json(), (await counter('GET', `/api/tables/${w.equipment.id}`)).json()]
    .map((t: TableDef) => [t.labelFieldId, t.nameFieldId]);
  expect(await definitions()).toEqual([[null, f.name], [null, null]]);
  expect((await k.as(w)('GET', `/api/apps/${w.appId}/tables`)).json().map((t: TableDef) => t.nameFieldId)).toEqual([f.name, f.title]);
  // Chosen, the same.
  await k.as(w)('PATCH', `/api/tables/${w.equipment.id}`, { name: 'Equipment', labelFieldId: f.name });
  expect(await named()).toEqual(byNumber);
  expect(await definitions()).toEqual([[f.name, f.name], [null, null]]);
});

test('a table whose rule no longer fits is closed, and a field that reads it is absent from the definitions of the tables that stay open', async () => {
  const { k, w, wo } = await setup();
  const eq = w.equipment.id;
  const miguel = k.as(k.people.miguel);
  const entry = { add: false, change: true, delete: false, export: true, fields: {}, records: { match: 'all', conditions: [{ fieldId: k.assigned, op: 'isMe', value: null }] } };
  const setEntry = (value: unknown) => w.h.pool.query(`update core.roles set definition = jsonb_set(definition, $2::text[], $3::jsonb) where id = $1`,
    [k.roles.crew.id, ['tables', wo], JSON.stringify(value)]);
  // With Cost shown, Equipment's Total cost reads only what the role opens, and is described to him.
  await setEntry(entry);
  expect((await miguel('GET', `/api/tables/${eq}`)).json().fields.map((x: { id: string }) => x.id)).toContain(k.totalCost);
  await setEntry({ ...entry, records: { match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '1' }] } });
  const open = (await miguel('GET', `/api/tables/${eq}`)).json() as TableDef;
  expect(open.fields.map((x) => x.name)).toEqual(['Name', 'Make']);
  expect((await miguel('GET', `/api/apps/${w.appId}/tables`)).json()).toEqual([open]);
  expect((await miguel('GET', `/api/tables/${wo}`)).json()).toEqual(NOT_FOUND);
});

test('forms and files under a role: a form saves its hidden defaults whatever its writer sees, read-only is refused in the store\'s words, and a role that only adds can attach', async () => {
  const { k, w, f, wo, form } = await setup();
  const crew = k.roles.crew;
  const add = (await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { ...crew.tables,
    [wo]: { ...crew.tables[wo]!, add: true, change: false, fields: { [f.cost]: 'hidden', [f.due]: 'readOnly', [f.status]: 'hidden' } } } })).json();
  expect(add.version).toBe(2);
  const miguel = k.as(k.people.miguel);
  // Status is hidden from him and the form fills it; Assigned To is his by the rule.
  const made = await miguel('POST', `/api/forms/${form}/records`, { values: { [f.title]: 'Belt' } });
  expect(made.statusCode).toBe(201);
  const whole = await w.store.get(w.ctx, w.workOrders, made.json().id as string);
  expect([whole.values[f.status], whole.values[k.assigned]]).toEqual(['Open', { id: k.people.miguel.userId, label: 'Miguel Ortiz' }]);
  // Values for a field he cannot see, and for one he cannot change, each in the words the store uses.
  const refused = await miguel('POST', `/api/forms/${form}/records`, { values: { [f.cost]: 5, [f.due]: '2027-01-01' } });
  expect([refused.statusCode, refused.json().error.fields]).toEqual([422, { [f.cost]: 'This field is not on this form', [f.title]: 'This field is required', [f.due]: "You can't change this field" }]);
  // An attachment field: he may add records, so he may upload to it; Dana's role is the same role.
  const photos = (await k.as(w)('POST', `/api/tables/${wo}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  expect((await upload(w.h, k.people.miguel.cookie, wo, photos, { name: 'belt.jpg', bytes: jpeg() })).statusCode).toBe(201);
  // A role that may neither add nor change is refused before the file is read.
  await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, version: 2, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, add: false, change: false } } });
  const closed = await upload(w.h, k.people.miguel.cookie, wo, photos, { name: 'belt.jpg', bytes: jpeg() });
  expect([closed.statusCode, closed.json().error.message]).toEqual([403, "Your role can't change records in this table."]);
  // Equipment is view only for him: no upload there, and no export of its reports.
  const eqReport = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [f.name] }) });
  expect((await miguel('GET', `/api/reports/${eqReport.id}/run`)).statusCode).toBe(200);
  const noExport = await miguel('GET', `/api/reports/${eqReport.id}/export?format=csv`);
  expect([noExport.statusCode, noExport.json(), noExport.headers['content-disposition']]).toEqual([403, { error: { code: 'forbidden', message: "Your role can't export or print this table's reports." } }, undefined]);
});

test('a form\'s default is saved for a field its writer\'s role makes read-only or hides, whether the form shows the entry or not, and never a value sent for it', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const crew = k.roles.crew;
  // Shop crew adds work orders; Status, Due and Machine are read-only for it, Cost hidden.
  const saved = await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { ...crew.tables,
    [wo]: { ...crew.tables[wo]!, add: true, fields: { [f.cost]: 'hidden', [f.due]: 'readOnly', [f.status]: 'readOnly', [f.machine]: 'readOnly' } } } });
  expect(saved.statusCode).toBe(200);
  const spare = await w.store.create(w.ctx, w.equipment, { [f.name]: 'Spare' });
  const loaner = await w.store.create(w.ctx, w.equipment, { [f.name]: 'Loaner' });
  const fields = (hidden: boolean, machine = spare.id) => [entry(f.title, { required: true }), entry(f.status, { hidden, default: 'Open' }),
    entry(f.due, { hidden, default: 'today' }), entry(f.cost, { hidden, default: '25' }), entry(f.machine, { hidden, default: machine })];
  const shown = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Shown', fields: fields(false) })).id;
  const hidden = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Hidden', fields: fields(true) })).id;
  const stale = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Stale', fields: fields(false, loaner.id) })).id;
  await w.store.delete(w.ctx, w.equipment, loaner.id);
  const miguel = k.as(k.people.miguel);
  // His form shows the defaults he will be given on the entries he may read but not change.
  expect((await miguel('GET', `/api/forms/${shown}`)).json().form.fields.map((e: { default: unknown }) => e.default))
    .toEqual([null, 'Open', 'today', { id: spare.id, label: 'Spare' }]);
  // He sends what he may write, Title alone: the form's defaults are the record's, shown on the form or hidden there alike.
  const stored = async (form: string) => {
    const made = await miguel('POST', `/api/forms/${form}/records`, { values: { [f.title]: 'Belt' } });
    expect(made.statusCode).toBe(201);
    const whole = (await w.store.get(w.ctx, w.workOrders, made.json().id as string)).values;
    return [whole[f.status], whole[f.due], whole[f.cost], whole[f.machine]];
  };
  const fromShown = await stored(shown);
  expect(fromShown).toEqual(['Open', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), 25, { id: spare.id, label: 'Spare' }]);
  expect(await stored(hidden)).toEqual(fromShown);
  // A value sent for such a field is refused, the default sent as it was shown included.
  for (const values of [{ [f.status]: 'Open' }, { [f.status]: 'Done' }, { [f.machine]: w.m.jd.id }]) {
    const sent = await miguel('POST', `/api/forms/${shown}/records`, { values: { [f.title]: 'Belt', ...values } });
    expect([sent.statusCode, sent.json().error.fields]).toEqual([422, { [Object.keys(values)[0]!]: "You can't change this field" }]);
  }
  // A default that can no longer be given tells him the app needs mending; the owner, who fills in the entry, is not stopped.
  const broken = await miguel('POST', `/api/forms/${stale}/records`, { values: { [f.title]: 'Belt' } });
  expect([broken.statusCode, broken.json()]).toEqual([422, { error: { code: 'invalid', message: GIVEN_VALUE_BROKEN } }]);
  // The owner's page sends what it shows; nothing is put in for the owner that was not sent.
  const owner = await k.as(w)('POST', `/api/forms/${stale}/records`, { values: { [f.title]: 'Belt', [f.status]: 'Done' } });
  expect(owner.statusCode).toBe(201);
  expect([owner.json().values[f.status], owner.json().values[f.machine], owner.json().values[f.cost]]).toEqual(['Done', null, null]);
});

test('a form asks its writer only for what they may write: a read-only field is not required of them, and the role fills its person field', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const crew = k.roles.crew;
  await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, add: true } } });
  // Made required after the role was saved, which a save of the role would refuse for Due.
  await updateField(w.h.pool, w.ctx, k.assigned, { required: true });
  await updateField(w.h.pool, w.ctx, f.due, { required: true });
  const job = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }), entry(f.due), entry(k.assigned)] })).id;
  const miguel = k.as(k.people.miguel);
  // Refused for something else: neither Due (read-only for him) nor Assigned To (his by the rule) is asked of him.
  const refused = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: '', [k.assigned]: '' } });
  expect([refused.statusCode, refused.json().error.fields]).toEqual([422, { [f.title]: 'This field is required' }]);
  const made = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt', [k.assigned]: '' } });
  expect(made.statusCode).toBe(201);
  expect([made.json().values[k.assigned], made.json().values[f.due]]).toEqual([{ id: k.people.miguel.userId, label: 'Miguel Ortiz' }, null]);
  // The owner is still asked for both.
  const owner = await k.as(w)('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt' } });
  expect([owner.statusCode, owner.json().error.fields]).toEqual([422, { [f.due]: 'This field is required', [k.assigned]: 'This field is required' }]);
});

test('a refused form save tells a person who is not of the app at once, beside the form\'s own messages', async () => {
  const { k, w, f, wo } = await setup();
  const job = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }), entry(k.assigned)] })).id;
  const stranger = (await w.h.signUpVerified()).userId;
  const owner = k.as(w);
  const made = await owner('POST', `/api/forms/${job}/records`, { values: { [f.title]: '', [k.assigned]: stranger } });
  expect([made.statusCode, made.json().error.fields]).toEqual([422, { [f.title]: 'This field is required', [k.assigned]: PERSON_MESSAGES.pick }]);
  const changed = await owner('PATCH', `/api/forms/${job}/records/${k.o.leak.id}`, { version: 1, values: { [f.title]: ' ', [k.assigned]: stranger } });
  expect([changed.statusCode, changed.json().error.fields]).toEqual([422, { [f.title]: 'This field is required', [k.assigned]: PERSON_MESSAGES.pick }]);
  expect((await w.store.get(w.ctx, w.workOrders, k.o.leak.id)).version).toBe(1);
});

test('an upload needs a right that writes its field: a read-only field is not one, and the count of files stays a designer\'s', async () => {
  const { k, w, wo } = await setup();
  const crew = k.roles.crew;
  const photos = (await k.as(w)('POST', `/api/tables/${wo}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  // Shop crew changes work orders; Photos made read-only for it is as a field that is not there.
  const upPhotos = () => upload(w.h, k.people.miguel.cookie, wo, photos, { name: 'belt.jpg', bytes: jpeg() });
  expect((await upPhotos()).statusCode).toBe(201);
  await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, fields: { ...crew.tables[wo]!.fields, [photos]: 'readOnly' } } } });
  const readOnly = await upPhotos();
  expect([readOnly.statusCode, readOnly.json()]).toEqual([404, NOT_FOUND]);
  // Equipment is view only for him.
  const manuals = (await k.as(w)('POST', `/api/tables/${w.equipment.id}/fields`, { name: 'Manuals', type: 'attachment' })).json().id as string;
  const stored = async () => [(await w.h.pool.query('select count(*)::int as n from core.files')).rows[0].n as number, (await blobNames(w.h)).length];
  const kept = await stored();
  expect(kept).toEqual([1, 1]);
  const viewOnly = await upload(w.h, k.people.miguel.cookie, w.equipment.id, manuals, { name: 'm.jpg', bytes: jpeg() });
  expect([viewOnly.statusCode, viewOnly.json().error.message]).toEqual([403, "Your role can't change records in this table."]);
  // Refused uploads leave nothing behind: no file recorded, nothing stored.
  expect(await stored()).toEqual(kept);
  expect((await k.as(k.people.miguel)('GET', `/api/tables/${wo}/files/count`)).json()).toEqual({ error: { code: 'forbidden', message: "You don't have access to this app" } });
});

test('a hidden default is the designer\'s value whatever its writer may see, and a role holder\'s form tells nothing of a record they cannot see', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const owner = k.as(w);
  // Parts, which Shop crew does not name, and a link to it from Work Orders.
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  const partName = (await addField(w.h.pool, w.ctx, parts.id, { name: 'Part name', type: 'text' })).id;
  const part = (await addField(w.h.pool, w.ctx, wo, { name: 'Part', type: 'link', config: { targetTableId: parts.id } })).id;
  const hose = await w.store.create(w.ctx, (await getTable(w.h.pool, parts.id))!, { [partName]: 'Hose' });
  // Shop crew adds work orders and sees only the JD of the machines.
  const crew = k.roles.crew;
  expect((await owner('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { [wo]: { ...crew.tables[wo]!, add: true },
    [w.equipment.id]: { ...crew.tables[w.equipment.id]!, records: { match: 'all', conditions: [{ fieldId: f.name, op: 'is', value: 'JD 8245R' }] } } } })).statusCode).toBe(200);
  const job = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }),
    entry(part, { hidden: true, default: hose.id }), entry(f.machine, { hidden: true, default: w.m.case.id })] })).id;
  const miguel = k.as(k.people.miguel);
  const table = (await getTable(w.h.pool, wo))!;

  // (a) and (b): his save stores both defaults, the part of a table he cannot open and the machine outside his rule.
  const made = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt' } });
  expect(made.statusCode).toBe(201);
  const stored = await w.store.get(w.ctx, table, made.json().id as string);
  expect([stored.values[part], stored.values[f.machine]]).toEqual([{ id: hose.id, label: 'Hose' }, { id: w.m.case.id, label: 'Case 340' }]);
  // A value sent for the machine is not his to give, as for the owner.
  for (const who of [miguel, owner]) {
    const sent = await who('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt', [f.machine]: w.m.jd.id } });
    expect([sent.statusCode, sent.json().error.fields]).toEqual([422, { [f.machine]: NOT_ON_FORM }]);
  }
  // His form tells nothing of either: no entry, no id, no name.
  const view = await miguel('GET', `/api/forms/${job}`);
  expect(view.json().form.fields.map((e: { fieldId: string }) => e.fieldId)).toEqual([f.title]);
  // Record ids are short numbers, so they are looked for as a default or a link's id would carry them.
  const told = [w.m.case.id, hose.id].flatMap((id) => [`"id":"${id}"`, `"default":"${id}"`]).concat(['Case 340', 'Hose', part, parts.id]);
  for (const word of told) expect([word, view.body.includes(word)]).toEqual([word, false]);
  // The owner's form shows both defaults with their names.
  expect((await owner('GET', `/api/forms/${job}`)).json().form.fields.slice(1).map((e: { default: unknown }) => e.default))
    .toEqual([{ id: hose.id, label: 'Hose' }, { id: w.m.case.id, label: 'Case 340' }]);

  // (c) A default whose record is gone: the owner's form reads it as no default, which he fills in as before; a role
  // holder is told the app needs mending, and nothing of the field.
  const spare = await w.store.create(w.ctx, w.equipment, { [f.name]: 'Spare' });
  const gone = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Gone', fields: [entry(f.title, { required: true }),
    entry(f.machine, { hidden: true, default: spare.id })] })).id;
  await w.store.delete(w.ctx, w.equipment, spare.id);
  expect((await owner('GET', `/api/forms/${gone}`)).json().form.fields[1]).toEqual({ fieldId: f.machine, hidden: true, required: false, default: null, keep: false });
  // Each of the owner's saves answers the record exactly as reading it back does, with the machine empty or his own.
  const asRead = async (res: Awaited<ReturnType<typeof owner>>) => [res.statusCode, res.body,
    (await owner('GET', `/api/tables/${wo}/records/${res.json().id as string}`)).body];
  const ownerSave = await owner('POST', `/api/forms/${gone}/records`, { values: { [f.title]: 'Pump' } });
  const [saveStatus, saveBody, saveRead] = await asRead(ownerSave);
  expect([saveStatus, saveBody, ownerSave.json().values[f.machine]]).toEqual([201, saveRead, null]);
  const ownerGives = await owner('POST', `/api/forms/${gone}/records`, { values: { [f.title]: 'Pump', [f.machine]: w.m.jd.id } });
  const [givesStatus, givesBody, givesRead] = await asRead(ownerGives);
  expect([givesStatus, givesBody, ownerGives.json().values[f.machine]]).toEqual([201, givesRead, { id: w.m.jd.id, label: 'JD 8245R' }]);
  expect((await miguel('GET', `/api/forms/${gone}`)).json().form.fields.map((e: { fieldId: string }) => e.fieldId)).toEqual([f.title]);
  const count = async () => (await w.h.pool.query(`select count(*)::int as n from ${qualifiedWo(w)}`)).rows[0].n as number;
  const before = await count();
  const broken = await miguel('POST', `/api/forms/${gone}/records`, { values: { [f.title]: 'Pump' } });
  expect([broken.statusCode, broken.body]).toEqual([422, JSON.stringify({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN } })]);
  const withOthers = await miguel('POST', `/api/forms/${gone}/records`, { values: { [f.title]: '', [f.machine]: w.m.jd.id } });
  expect(withOthers.json()).toEqual({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { [f.title]: 'This field is required', [f.machine]: NOT_ON_FORM } } });
  expect(await count()).toBe(before);
});

test('a read-only link default naming a record out of the writer\'s sight reads as that link reads on his records: by its number, never its name', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const owner = k.as(w);
  // Shop crew adds work orders, may not change Equipment, and sees only the JD of the machines.
  const crew = k.roles.crew;
  expect((await owner('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: {
    [wo]: { ...crew.tables[wo]!, add: true, fields: { ...crew.tables[wo]!.fields, [f.machine]: 'readOnly' } },
    [w.equipment.id]: { ...crew.tables[w.equipment.id]!, records: { match: 'all', conditions: [{ fieldId: f.name, op: 'is', value: 'JD 8245R' }] } } } })).statusCode).toBe(200);
  const job = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }),
    entry(f.machine, { default: w.m.case.id })] })).id;
  const miguel = k.as(k.people.miguel);
  // His form gives the machine by its number, as the record it makes will show it to him.
  const view = await miguel('GET', `/api/forms/${job}`);
  const given = view.json().form.fields.find((e: { fieldId: string }) => e.fieldId === f.machine).default;
  expect(given).toEqual({ id: w.m.case.id, label: `Record ${w.m.case.id}` });
  expect(view.body.includes('Case 340')).toBe(false);
  const made = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt' } });
  expect(made.statusCode).toBe(201);
  expect(made.json().values[f.machine]).toEqual(given);
  // The owner's form names it.
  expect((await owner('GET', `/api/forms/${job}`)).json().form.fields[1].default).toEqual({ id: w.m.case.id, label: 'Case 340' });
});

test('a link to a record out of the writer\'s sight is told through a form with the save\'s other problems; positions and required tell a role holder nothing', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const crew = k.roles.crew;
  await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { [wo]: { ...crew.tables[wo]!, add: true },
    [w.equipment.id]: { ...crew.tables[w.equipment.id]!, records: { match: 'all', conditions: [{ fieldId: f.name, op: 'is', value: 'JD 8245R' }] } } } });
  const job = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }), entry(f.machine),
    entry(f.due, { required: true }), entry(f.status)] })).id;
  const miguel = k.as(k.people.miguel);
  // The form's own problems (a blank required Title, a value for a field not on the form) refuse the save before the
  // store sees it; the link out of his sight is told with them, as the store would tell it.
  const refused = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: '', [f.done]: true, [f.status]: 'Lost', [f.machine]: w.m.kubota.id } });
  expect([refused.statusCode, refused.json().error.fields]).toEqual([422, { [f.title]: 'This field is required', [f.done]: NOT_ON_FORM,
    [f.status]: 'Pick one of the listed choices', [f.machine]: 'That record no longer exists' }]);
  // Due is read-only for him: his form does not ask it of him; the owner's does.
  const required = async (who: Parameters<typeof k.as>[0]) => (await k.as(who)('GET', `/api/forms/${job}`)).json().form.fields.map((e: { required: boolean }) => e.required);
  expect(await required(k.people.miguel)).toEqual([true, false, false, false]);
  expect(await required(w)).toEqual([true, false, true, false]);
  // His fields are numbered without gaps; the owner's as stored, the gap a deleted field left among them kept.
  await deleteField(w.h.pool, w.ctx, f.done);
  const stored = (await getTable(w.h.pool, wo))!.fields.map((x) => x.position);
  expect(stored).not.toEqual(stored.map((_, i) => i));
  const positions = async (who: Parameters<typeof k.as>[0]) => (await k.as(who)('GET', `/api/tables/${wo}`)).json().fields.map((x: { position: number }) => x.position);
  expect(await positions(k.people.miguel)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(await positions(w)).toEqual(stored);
  expect((await miguel('GET', `/api/apps/${w.appId}/tables`)).json()[1].fields.map((x: { position: number }) => x.position)).toEqual([0, 1, 2, 3, 4, 5]);
  expect((await k.as(w)('GET', `/api/apps/${w.appId}/tables`)).json()[1].fields.map((x: { position: number }) => x.position)).toEqual(stored);
});

test('a hidden choice default no longer listed tells a role holder the app needs mending, and the owner what it always did', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const crew = k.roles.crew;
  await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, add: true } } });
  const job = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }),
    entry(f.status, { hidden: true, default: 'Waiting' })] })).id;
  // The stored default is a choice Status no longer lists, as one taken off the list behind the form would leave it.
  await w.h.pool.query('update core.form_fields set default_value = $3::jsonb where form_id = $1 and field_id = $2', [job, f.status, JSON.stringify('Parked')]);
  const count = async () => (await w.h.pool.query(`select count(*)::int as n from ${qualifiedWo(w)}`)).rows[0].n as number;
  const before = await count();
  const miguel = k.as(k.people.miguel);
  const bare = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt' } });
  expect([bare.statusCode, bare.body]).toEqual([422, JSON.stringify({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN } })]);
  const sent = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt', [f.status]: 'Open' } });
  expect([sent.statusCode, sent.json()]).toEqual([422, { error: { code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { [f.status]: NOT_ON_FORM } } }]);
  expect((await miguel('GET', `/api/forms/${job}`)).json().form.fields.map((e: { fieldId: string }) => e.fieldId)).toEqual([f.title]);
  expect(await count()).toBe(before);
  // The owner's form reads the default as none, and he fills Status in or leaves it, as before.
  const owner = k.as(w);
  expect((await owner('GET', `/api/forms/${job}`)).json().form.fields[1]).toEqual({ fieldId: f.status, hidden: true, required: false, default: null, keep: false });
  const left = await owner('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt' } });
  expect([left.statusCode, left.json().values[f.status]]).toEqual([201, null]);
  const given = await owner('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt', [f.status]: 'Open' } });
  expect([given.statusCode, given.json().values[f.status]]).toEqual([201, 'Open']);
});

test('a form of a table the role does not name answers as one that does not exist, and a save without the right is refused before its values are looked at', async () => {
  const { k, w, f, wo, form } = await setup();
  const machines = (await createForm(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'New machine', fields: [entry(f.name)] })).id;
  const only = await createRole(w.h.pool, w.ctx, { name: 'Counter', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: { [f.cost]: 'hidden' }, records: null } } }, new ReadGate());
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: only.id });
  const counter = k.as(k.people.nobody);
  const missing = '00000000-0000-4000-8000-000000000000';
  for (const [method, tail, body] of [['GET', '', undefined], ['POST', '/records', { values: { [f.name]: 'X' } }], ['PATCH', `/records/${w.m.jd.id}`, { version: 1, values: { [f.name]: 'X' } }]] as const) {
    const theirs = await counter(method, `/api/forms/${machines}${tail}`, body);
    const none = await counter(method, `/api/forms/${missing}${tail}`, body);
    expect([method, theirs.statusCode, theirs.body, theirs.headers['content-type']]).toEqual([method, none.statusCode, none.body, none.headers['content-type']]);
    expect([method, theirs.statusCode]).toEqual([method, 404]);
  }
  // Neither add nor change: 403 whatever the body names, a hidden field, an unknown one or a missing required one.
  const values = { [f.cost]: 5, nope: 1, [f.title]: '' };
  const made = await counter('POST', `/api/forms/${form}/records`, { values });
  expect([made.statusCode, made.json()]).toEqual([403, { error: { code: 'forbidden', message: "Your role can't add records to this table." } }]);
  const changed = await counter('PATCH', `/api/forms/${form}/records/${k.o.leak.id}`, { version: 1, values });
  expect([changed.statusCode, changed.json()]).toEqual([403, { error: { code: 'forbidden', message: "Your role can't change records in this table." } }]);
});

test('the owner and an App admin are told of reports what they were told before: the lists, the home list, each report, its run and its file', async () => {
  const { k, w, wo, r, defs } = await setup();
  await addAdmin(w.h.pool, w.appId, k.people.nobody.userId);
  const whole = { ...(await getTable(w.h.pool, wo))!, access: FULL, nameFieldId: w.f.title };
  const summaryOf = (d: ReportDef) => ({ id: d.id, tableId: d.tableId, name: d.name, kind: d.kind, columns: d.kind === 'list' ? d.columns : [], uses: [...reportFieldUses(d).uses] });
  const before = {
    app: JSON.stringify(defs.map((d) => ({ ...summaryOf(d), tableName: 'Work Orders' }))),
    table: JSON.stringify(defs.map(summaryOf)),
    home: JSON.stringify({ reportIds: [r.costs, r.byMachine, r.shows], version: 2 }),
  };
  const owner = k.as(w);
  const runs = new Map<string, string>();
  for (const d of defs) runs.set(d.id, (await owner('GET', `/api/reports/${d.id}/run`)).body);
  for (const who of [w, k.people.nobody]) {
    const as = k.as(who);
    expect((await as('GET', `/api/apps/${w.appId}/reports`)).body).toBe(before.app);
    expect((await as('GET', `/api/tables/${wo}/reports`)).body).toBe(before.table);
    expect((await as('GET', `/api/apps/${w.appId}/home`)).body).toBe(before.home);
    for (const d of defs) {
      // The definition as it is stored, which is how it was always answered.
      const stored = (await w.h.pool.query('select definition from core.reports where id = $1', [d.id])).rows[0].definition as object;
      const report = { ...stored, id: d.id, tableId: d.tableId, version: d.version, name: d.name };
      const view = await as('GET', `/api/reports/${d.id}`);
      expect(view.body).toBe(JSON.stringify({ report, table: whole, timeZone: view.json().timeZone }));
      const run = await as('GET', `/api/reports/${d.id}/run`);
      expect([d.name, run.statusCode, run.body]).toEqual([d.name, 200, runs.get(d.id)]);
      const file = await as('GET', `/api/reports/${d.id}/export?format=csv`);
      expect([d.name, file.statusCode, file.headers['content-disposition'] !== undefined]).toEqual([d.name, 200, true]);
    }
    const file = (await as('GET', `/api/reports/${r.shows}/export?format=csv`)).body.split('\r\n');
    expect([file[0], file.length]).toEqual(['\uFEFFTitle,Cost,Due', 6]);
  }
});

test('a report that uses a hidden field anywhere does not exist for that reader: its filter, sort, grouping, totals or chart, through a lookup, a rollup or a link to a table the role does not name', async () => {
  const { k, w, f, wo } = await setup();
  const eq = w.equipment.id;
  const make = async (tableId: string, name: string, body: object) => (await createReport(w.h.pool, w.store, w.ctx, tableId, { name, ...body })).id;
  const cond = (fieldId: string, op: string, value: unknown) => ({ match: 'all', conditions: [{ fieldId, op, value }] }) as unknown as Filter;
  // Shop crew hides Cost, so also Doubled (a formula of it) and Equipment's Total cost (a rollup of it).
  const closed = {
    'Filter by cost': await make(wo, 'Filter by cost', list({ columns: [f.title], filter: cond(f.cost, 'gt', '0') })),
    'Filter by doubled': await make(wo, 'Filter by doubled', list({ columns: [f.title], filter: cond(f.doubled, 'gt', '0') })),
    'Grouped by cost': await make(wo, 'Grouped by cost', list({ columns: [f.title], groupBy: { fieldId: f.cost, bucket: null, dir: 'asc' } })),
    'Total of cost': await make(wo, 'Total of cost', list({ columns: [f.title, f.cost], totals: [{ fieldId: f.cost, fn: 'sum' }] })),
    'Summary by cost': await make(wo, 'Summary by cost', summary({ groups: [{ fieldId: f.cost, bucket: null, dir: 'asc' }], values: [] })),
    'Chart of cost': await make(wo, 'Chart of cost', summary({ groups: [{ fieldId: f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: f.cost, fn: 'sum' }],
      chart: { type: 'bar', value: 1 } })),
    'Machines by total cost': await make(eq, 'Machines by total cost', list({ columns: [f.name], sort: [{ fieldId: k.totalCost, dir: 'desc' }] })),
    'Costly machines': await make(eq, 'Costly machines', list({ columns: [f.name], filter: cond(k.totalCost, 'gt', '100') })),
    'Only doubled': await make(wo, 'Only doubled', list({ columns: [f.doubled, f.cost] })),
  };
  const open = await make(eq, 'Machines', list({ columns: [f.name, k.totalCost] }));
  const miguel = k.as(k.people.miguel);
  const names = async (who: ReturnType<typeof k.as>) => (await who('GET', `/api/apps/${w.appId}/reports`)).json().map((x: { name: string }) => x.name);
  expect(await names(miguel)).toEqual(['Machines', 'Open work orders by machine', 'Work orders']);
  expect((await miguel('GET', `/api/tables/${eq}/reports`)).json().map((x: { name: string; columns: string[] }) => [x.name, x.columns])).toEqual([['Machines', [f.name]]]);
  expect((await miguel('GET', `/api/reports/${open}/run`)).json().columns).toEqual([f.name]);
  for (const [name, id] of Object.entries(closed)) {
    for (const tail of ['', '/run', '/export?format=csv']) expect([name, tail, (await miguel('GET', `/api/reports/${id}${tail}`)).json()]).toEqual([name, tail, NOT_FOUND]);
  }
  // The owner sees and runs each of them.
  expect(await names(k.as(w))).toHaveLength(15);
  for (const id of Object.values(closed)) expect((await k.as(w)('GET', `/api/reports/${id}/run`)).statusCode).toBe(200);

  // A role that hides Equipment's Make, and so Work Orders' lookup of it.
  const nobody = k.as(k.people.nobody);
  const all = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
  const noMake = await createRole(w.h.pool, w.ctx, { name: 'No make', tables: { [wo]: all, [eq]: { ...all, fields: { [f.make]: 'hidden' } } } }, new ReadGate());
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: noMake.id });
  const byMake = await make(wo, 'By make', summary({ groups: [{ fieldId: f.machineMake, bucket: null, dir: 'asc' }], values: [] }));
  const deere = await make(wo, 'Deere jobs', list({ columns: [f.title], filter: cond(f.machineMake, 'is', 'Deere') }));
  const withMake = await make(wo, 'Jobs and makes', list({ columns: [f.title, f.machineMake] }));
  const onlyMake = await make(wo, 'Makes', list({ columns: [f.machineMake] }));
  for (const id of [byMake, deere, onlyMake]) expect((await nobody('GET', `/api/reports/${id}`)).json()).toEqual(NOT_FOUND);
  expect((await nobody('GET', `/api/reports/${withMake}`)).json().report.columns).toEqual([f.title]);
  expect((await nobody('GET', `/api/reports/${withMake}/run`)).json().columns).toEqual([f.title]);

  // A role that does not name Equipment: a filter on a machine, a grouping by it, or a lookup through it, does not exist.
  const counter = await createRole(w.h.pool, w.ctx, { name: 'Counter', tables: { [wo]: all } }, new ReadGate());
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: counter.id });
  const onJd = await make(wo, 'On the JD', list({ columns: [f.title], filter: cond(f.machine, 'is', { id: w.m.jd.id, label: null }) }));
  const withMachine = await make(wo, 'Jobs and machines', list({ columns: [f.title, f.machine] }));
  const seen = await names(nobody);
  for (const name of ['On the JD', 'Open work orders by machine', 'By make', 'Deere jobs', 'Makes', 'Machines']) expect([name, seen.includes(name)]).toEqual([name, false]);
  expect(seen).toContain('Jobs and machines');
  for (const id of [onJd, byMake, deere]) expect((await nobody('GET', `/api/reports/${id}/run`)).json()).toEqual(NOT_FOUND);
  expect((await nobody('GET', `/api/reports/${open}`)).json()).toEqual(NOT_FOUND);
  expect((await nobody('GET', `/api/reports/${withMachine}`)).json().report.columns).toEqual([f.title]);
  const file = (await nobody('GET', `/api/reports/${withMachine}/export?format=csv`)).body;
  expect(file.split('\r\n')[0]).toBe('\uFEFFTitle');
});

test('a report whose table\'s rule no longer fits is closed: absent from every list and the home page, not found at its address', async () => {
  const { k, w, r } = await setup();
  const eq = w.equipment.id;
  const machines = (await createReport(w.h.pool, w.store, w.ctx, eq, { name: 'Machines', ...list({ columns: [w.f.name] }) })).id;
  const dearest = (await createReport(w.h.pool, w.store, w.ctx, eq, { name: 'Dearest machines', ...list({ columns: [w.f.name], sort: [{ fieldId: k.totalCost, dir: 'desc' }] }) })).id;
  // Office sees every field; its Work Orders rule is damaged to name a field the rule may not use.
  await w.h.pool.query(`update core.roles set definition = jsonb_set(definition, $2::text[], $3::jsonb) where id = $1`,
    [k.roles.office.id, ['tables', w.workOrders.id, 'records'], JSON.stringify({ match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '1' }] })]);
  const rosa = k.as(k.people.rosa);
  expect((await rosa('GET', `/api/apps/${w.appId}/reports`)).json().map((x: { name: string }) => x.name)).toEqual(['Machines']);
  expect((await rosa('GET', `/api/apps/${w.appId}/home`)).json()).toEqual({ reportIds: [], version: 2 });
  for (const id of [r.byMachine, r.shows, r.costs, dearest]) {
    for (const tail of ['', '/run', '/export?format=csv']) expect([tail, (await rosa('GET', `/api/reports/${id}${tail}`)).json()]).toEqual([tail, NOT_FOUND]);
  }
  expect((await rosa('GET', `/api/reports/${machines}/run`)).json().total).toBe(3);
});

test('the home list keeps its stored version whatever a reader is shown, so the designer\'s next save neither conflicts nor loses a report', async () => {
  const { k, w, r } = await setup();
  const miguel = k.as(k.people.miguel);
  const owner = k.as(w);
  expect((await miguel('GET', `/api/apps/${w.appId}/home`)).json()).toEqual({ reportIds: [r.byMachine, r.shows], version: 2 });
  const home = (await owner('GET', `/api/apps/${w.appId}/home`)).json();
  expect(home).toEqual({ reportIds: [r.costs, r.byMachine, r.shows], version: 2 });
  const saved = await owner('PUT', `/api/apps/${w.appId}/home`, { reportIds: [...home.reportIds, r.onlyCost], version: home.version });
  expect([saved.statusCode, saved.json()]).toEqual([200, { reportIds: [r.costs, r.byMachine, r.shows, r.onlyCost], version: 3 }]);
  expect((await miguel('GET', `/api/apps/${w.appId}/home`)).json()).toEqual({ reportIds: [r.byMachine, r.shows], version: 3 });
  // He may not choose them, whatever version he read.
  const his = await miguel('PUT', `/api/apps/${w.appId}/home`, { reportIds: [r.shows], version: 3 });
  expect([his.statusCode, his.json().error.code]).toEqual([403, 'forbidden']);
  expect((await owner('GET', `/api/apps/${w.appId}/home`)).json().reportIds).toHaveLength(4);
});

test('a report is found once for its file, and a designer\'s change of it reads no more than it did before reports were cut to their reader', async () => {
  const { k, w, r, defs } = await setup();
  const statements = async (who: Parameters<typeof k.as>[0], method: 'GET' | 'PATCH', url: string, payload?: object) => {
    const sent = vi.spyOn(pg.Client.prototype, 'query');
    try {
      const res = await k.as(who)(method, url, payload);
      return [res.statusCode, sent.mock.calls.length];
    } finally {
      sent.mockRestore();
    }
  };
  // The designer's change reads the report once, as before (three statements fewer than finding it to judge it first);
  // a file's report is found and judged once, not again when the file is made.
  const { id: _id, tableId: _table, ...shows } = defs.find((d) => d.id === r.shows)!;
  expect([
    await statements(w, 'PATCH', `/api/reports/${r.shows}`, { ...shows, name: 'Jobs' }),
    await statements(w, 'GET', `/api/reports/${r.shows}/export?format=csv`),
    await statements(k.people.miguel, 'GET', `/api/reports/${r.shows}/export?format=csv`),
  ]).toEqual([[200, 19], [200, 16], [200, 17]]);
});

test('a report its reader may not run answers exactly as one that does not exist, at every address and while files are being made', async () => {
  const { k, w, f, r } = await setup();
  const miguel = k.as(k.people.miguel);
  const missing = '00000000-0000-4000-8000-000000000000';
  const plain = (res: Awaited<ReturnType<typeof miguel>>) => {
    const headers = Object.fromEntries(Object.entries(res.headers).filter(([name]) => name !== 'date' && !name.includes('request-id')));
    return [res.statusCode, headers, res.body];
  };
  const calls: [Parameters<typeof miguel>[0], string, object | undefined][] = [
    ['GET', '', undefined], ['GET', '/run', undefined], ['GET', '/run?page=2&size=5', undefined], ['GET', '/export?format=csv', undefined],
    ['GET', '/export?format=xlsx', undefined], ['PATCH', '', { name: 'X', version: 1, ...list({ columns: [f.title] }) }], ['DELETE', '', undefined],
  ];
  for (const [method, tail, body] of calls) {
    const theirs = plain(await miguel(method, `/api/reports/${r.costs}${tail}`, body));
    expect([method, tail, theirs]).toEqual([method, tail, plain(await miguel(method, `/api/reports/${missing}${tail}`, body))]);
    expect([method, tail, theirs[0]]).toEqual([method, tail, 404]);
  }
  // A report he may run is refused its change in the design's words, as before.
  expect((await miguel('PATCH', `/api/reports/${r.shows}`, { name: 'X', version: 1, ...list({ columns: [f.title] }) })).json().error.code).toBe('forbidden');
  // While three files are being made, his request for a file of a report he may not run is still not found, and one he
  // may not export is still refused for that; neither waits for a place.
  const eqReport = (await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [f.name] }) })).id;
  const waiting: (() => void)[] = [];
  const watch = watchConnections(w, async (sql) => {
    if (sql.startsWith('begin transaction isolation level repeatable read')) await new Promise<void>((resolve) => { waiting.push(resolve); });
  });
  try {
    const three = [1, 2, 3].map(() => k.as(w)('GET', `/api/reports/${r.shows}/export?format=csv`));
    await vi.waitFor(() => expect(waiting.length).toBe(3));
    expect((await k.as(w)('GET', `/api/reports/${r.shows}/export?format=csv`)).json().error.code).toBe('busy');
    expect((await miguel('GET', `/api/reports/${r.costs}/export?format=csv`)).json()).toEqual(NOT_FOUND);
    expect((await miguel('GET', `/api/reports/${eqReport}/export?format=csv`)).json()).toEqual(
      { error: { code: 'forbidden', message: "Your role can't export or print this table's reports." } });
    for (const go of waiting.splice(0)) go();
    expect((await Promise.all(three)).map((x) => x.statusCode)).toEqual([200, 200, 200]);
  } finally {
    for (const go of waiting.splice(0)) go();
    watch.restore();
  }
});

const qualifiedWo = (w: { ctx: { accountId: string }; workOrders: { id: string } }) => `${qualifiedName(w.ctx.accountId, w.workOrders.id)}`;
