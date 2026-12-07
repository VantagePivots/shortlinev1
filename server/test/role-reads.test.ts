import type { TableDef } from '@shortline/shared';
import { GIVEN_VALUE_BROKEN, NOT_ON_FORM } from '@shortline/shared/forms';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { addAdmin } from '../src/apps/service.js';
import { saveHome } from '../src/apps/home.js';
import { createForm, readForm } from '../src/forms/service.js';
import { createReport } from '../src/reports/service.js';
import { createRole } from '../src/roles/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { addField, createTable, getTable, listTables, updateField } from '../src/schema/service.js';
import { buildCrew } from './crew.js';
import { blobNames, jpeg, upload } from './files.js';
import { entry } from './hauling.js';
import { trackHarnesses } from './harness.js';
import { qualified as qualifiedName } from '../src/tenant/names.js';
import { list, summary } from './reporting.js';

const makeHarness = trackHarnesses();
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };
const FULL = { design: true, add: true, change: true, delete: true, export: true, readOnly: [], ruled: false };

/** The crew's app with the foreman's reports and a form, the first three reports on the home page. */
async function setup() {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const make = (body: object) => createReport(w.h.pool, w.store, w.ctx, wo, body).then((r) => r.id);
  const byMachine = await make({ name: 'Open work orders by machine', ...summary({ filter: { match: 'all', conditions: [{ fieldId: f.status, op: 'isNot', value: 'Done' }] },
    groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [] }) });
  const shows = await make({ name: 'Work orders', ...list({ columns: [f.title, f.cost, f.due], sort: [{ fieldId: f.title, dir: 'asc' }] }) });
  const byCost = await make({ name: 'Dearest first', ...list({ columns: [f.title], sort: [{ fieldId: f.cost, dir: 'desc' }] }) });
  const costs = await make({ name: 'Costs by machine', ...summary({ groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [{ fieldId: f.cost, fn: 'sum' }] }) });
  const onlyCost = await make({ name: 'Costs', ...list({ columns: [f.cost] }) });
  await saveHome(w.h.pool, w.ctx, { reportIds: [costs, byMachine, shows], version: 1 });
  const form = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'New job', fields: [entry(f.title, { required: true }), entry(f.cost), entry(f.due),
    entry(f.status, { hidden: true, default: 'Open' })] })).id;
  return { k, w, f, wo, r: { byMachine, shows, byCost, costs, onlyCost }, form };
}

test('a hidden field is in no answer: records, table definitions, forms or a message', async () => {
  const { k, w, f, wo, form } = await setup();
  const miguel = k.as(k.people.miguel);
  const secret = [f.cost, f.doubled, k.totalCost, 'Cost', 'Doubled', '1250.5'];   // ids, names and a value; none is text an id could hold by chance
  const urls = [`/api/apps/${w.appId}/tables`, `/api/tables/${wo}`, `/api/tables/${w.equipment.id}`, `/api/tables/${wo}/records?limit=200`, `/api/tables/${wo}/records/${k.o.leak.id}`,
    `/api/tables/${w.equipment.id}/records`, `/api/apps/${w.appId}/forms`, `/api/tables/${wo}/forms`, `/api/forms/${form}`, `/api/apps/${w.appId}/people`];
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
  // A value sent for a hidden field is answered as one for a field that does not exist.
  const sent = async (fieldId: string) => (await miguel('PATCH', `/api/tables/${wo}/records/${k.o.leak.id}`, { version: 1, values: { [fieldId]: 5 } })).json();
  expect(await sent(f.cost)).toEqual({ error: { code: 'invalid', message: 'Some fields need attention', fields: { [f.cost]: 'Unknown field' } } });
  expect((await sent('00000000-0000-4000-8000-000000000000')).error.fields).toEqual({ '00000000-0000-4000-8000-000000000000': 'Unknown field' });
  // Office sees all of it.
  expect((await k.as(k.people.rosa)('GET', `/api/apps/${w.appId}/reports`)).json()).toHaveLength(5);
  expect((await k.as(k.people.rosa)('GET', `/api/tables/${wo}`)).json().fields.map((x: { name: string }) => x.name)).toContain('Cost');
});

test('the owner and an App admin are told what they were told before, with every right', async () => {
  const { k, w, wo, form } = await setup();
  await addAdmin(w.h.pool, w.appId, k.people.nobody.userId);
  const whole = async (id: string) => ({ ...(await getTable(w.h.pool, id))!, access: FULL });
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
  const only = await createRole(w.h.pool, w.ctx, { name: 'Counter', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: {}, records: null } } });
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
  // Another role sees Equipment without its Name: every machine is named by its number, in the link and in a group.
  await k.as(w)('PATCH', `/api/tables/${w.equipment.id}`, { name: 'Equipment', labelFieldId: f.name });
  const noName = await createRole(w.h.pool, w.ctx, { name: 'Nameless', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: {}, records: null },
    [w.equipment.id]: { add: false, change: false, delete: false, export: true, fields: { [f.name]: 'hidden' }, records: null } } });
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: noName.id });
  expect((await counter('GET', `/api/tables/${wo}/records/${k.o.leak.id}`)).json().values[f.machine]).toEqual({ id: w.m.jd.id, label: `Record ${w.m.jd.id}` });
  expect((await k.as(w)('GET', `/api/tables/${w.equipment.id}`)).json().labelFieldId).toBe(f.name);
  expect((await counter('GET', `/api/tables/${w.equipment.id}`)).json().labelFieldId).toBeNull();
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
  const ownerSave = await owner('POST', `/api/forms/${gone}/records`, { values: { [f.title]: 'Pump' } });
  expect([ownerSave.statusCode, ownerSave.json().values[f.machine]]).toEqual([201, null]);
  const ownerGives = await owner('POST', `/api/forms/${gone}/records`, { values: { [f.title]: 'Pump', [f.machine]: w.m.jd.id } });
  expect([ownerGives.statusCode, ownerGives.json().values[f.machine]]).toEqual([201, { id: w.m.jd.id, label: 'JD 8245R' }]);
  expect((await miguel('GET', `/api/forms/${gone}`)).json().form.fields.map((e: { fieldId: string }) => e.fieldId)).toEqual([f.title]);
  const count = async () => (await w.h.pool.query(`select count(*)::int as n from ${qualifiedWo(w)}`)).rows[0].n as number;
  const before = await count();
  const broken = await miguel('POST', `/api/forms/${gone}/records`, { values: { [f.title]: 'Pump' } });
  expect([broken.statusCode, broken.body]).toEqual([422, JSON.stringify({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN } })]);
  const withOthers = await miguel('POST', `/api/forms/${gone}/records`, { values: { [f.title]: '', [f.machine]: w.m.jd.id } });
  expect(withOthers.json()).toEqual({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { [f.title]: 'This field is required', [f.machine]: NOT_ON_FORM } } });
  expect(await count()).toBe(before);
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
  const refused = await miguel('POST', `/api/forms/${job}/records`, { values: { [f.title]: 'Belt', [f.status]: 'Lost', [f.machine]: w.m.kubota.id } });
  expect([refused.statusCode, refused.json().error.fields]).toEqual([422, { [f.status]: 'Pick one of the listed choices', [f.machine]: 'That record no longer exists' }]);
  // Due is read-only for him: his form does not ask it of him; the owner's does.
  const required = async (who: Parameters<typeof k.as>[0]) => (await k.as(who)('GET', `/api/forms/${job}`)).json().form.fields.map((e: { required: boolean }) => e.required);
  expect(await required(k.people.miguel)).toEqual([true, false, false, false]);
  expect(await required(w)).toEqual([true, false, true, false]);
  // His fields are numbered without gaps; the owner's as stored.
  const positions = async (who: Parameters<typeof k.as>[0]) => (await k.as(who)('GET', `/api/tables/${wo}`)).json().fields.map((x: { position: number }) => x.position);
  expect(await positions(k.people.miguel)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(await positions(w)).toEqual((await getTable(w.h.pool, wo))!.fields.map((x) => x.position));
  expect((await miguel('GET', `/api/apps/${w.appId}/tables`)).json()[1].fields.map((x: { position: number }) => x.position)).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

test('a form of a table the role does not name answers as one that does not exist, and a save without the right is refused before its values are looked at', async () => {
  const { k, w, f, wo, form } = await setup();
  const machines = (await createForm(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'New machine', fields: [entry(f.name)] })).id;
  const only = await createRole(w.h.pool, w.ctx, { name: 'Counter', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: { [f.cost]: 'hidden' }, records: null } } });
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

const qualifiedWo = (w: { ctx: { accountId: string }; workOrders: { id: string } }) => `${qualifiedName(w.ctx.accountId, w.workOrders.id)}`;
