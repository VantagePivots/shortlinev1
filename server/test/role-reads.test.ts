import type { TableDef } from '@shortline/shared';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { addAdmin } from '../src/apps/service.js';
import { saveHome } from '../src/apps/home.js';
import { createForm, readForm } from '../src/forms/service.js';
import { createReport } from '../src/reports/service.js';
import { createRole } from '../src/roles/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { getTable, listTables, updateField } from '../src/schema/service.js';
import { buildCrew } from './crew.js';
import { jpeg, upload } from './files.js';
import { entry } from './hauling.js';
import { trackHarnesses } from './harness.js';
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
    form: (await readForm(w.h.pool, w.store, w.ctx, form, { whole: true })).form,
  };
  expect(JSON.parse(before.tables).map((t: TableDef) => t.name)).toEqual(['Equipment', 'Work Orders']);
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
  const viewOnly = await upload(w.h, k.people.miguel.cookie, w.equipment.id, manuals, { name: 'm.jpg', bytes: jpeg() });
  expect([viewOnly.statusCode, viewOnly.json().error.message]).toEqual([403, "Your role can't change records in this table."]);
  expect((await k.as(k.people.miguel)('GET', `/api/tables/${wo}/files/count`)).json()).toEqual({ error: { code: 'forbidden', message: "You don't have access to this app" } });
});
