import type { AppFormSummary, FormView } from '@shortline/shared';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const entry = (fieldId: string, extra: object = {}) => ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

/** App Hauling with Farm Units (Name, required) and Loads (Ticket, Farm unit link required, Gross), over HTTP. */
async function setup() {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const as = (cookie: string) => (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const call = as(o.cookie);
  const app = (await call('POST', '/api/apps', { name: 'Hauling' })).json().id as string;
  const units = (await call('POST', `/api/apps/${app}/tables`, { name: 'Farm Units' })).json().id as string;
  const loads = (await call('POST', `/api/apps/${app}/tables`, { name: 'Loads' })).json().id as string;
  const unitName = (await call('POST', `/api/tables/${units}/fields`, { name: 'Name', type: 'text', required: true })).json().id as string;
  const ticket = (await call('POST', `/api/tables/${loads}/fields`, { name: 'Ticket', type: 'text' })).json().id as string;
  const unit = (await call('POST', `/api/tables/${loads}/fields`, { name: 'Farm unit', type: 'link', required: true, config: { targetTableId: units } })).json().id as string;
  const gross = (await call('POST', `/api/tables/${loads}/fields`, { name: 'Gross', type: 'number' })).json().id as string;
  const north = (await call('POST', `/api/tables/${units}/records`, { values: { [unitName]: 'North 40' } })).json().id as string;
  const body = { name: 'Load entry', fields: [entry(unit, { keep: true, default: north }), entry(ticket), entry(gross, { required: true })] };
  return { h, as, call, app, units, loads, unitName, ticket, unit, gross, north, body };
}

test('forms over HTTP: create, list, open for filling in, change and delete', async () => {
  const s = await setup();
  const created = await s.call('POST', `/api/tables/${s.loads}/forms`, s.body);
  expect(created.statusCode).toBe(201);
  const id = created.json().id as string;
  expect(created.json().fields[0]).toEqual(entry(s.unit, { keep: true, default: { id: s.north, label: 'North 40' } }));
  expect((await s.call('GET', `/api/tables/${s.loads}/forms`)).json()).toEqual([
    { id: 'default', tableId: s.loads, name: 'All fields' }, { id, tableId: s.loads, name: 'Load entry' }]);
  const view = (await s.call('GET', `/api/forms/${id}`)).json() as FormView;
  expect([view.form.name, view.table.id, view.table.name, view.timeZone]).toEqual(['Load entry', s.loads, 'Loads', 'UTC']);
  expect(view.table.fields.map((f) => f.name)).toEqual(['Ticket', 'Farm unit', 'Gross']);
  expect(view.table).toEqual((await s.call('GET', `/api/tables/${s.loads}`)).json());
  const changed = await s.call('PATCH', `/api/forms/${id}`, { name: 'Scale ticket' });
  expect([changed.statusCode, changed.json().name]).toEqual([200, 'Scale ticket']);
  expect((await s.call('GET', `/api/apps/${s.app}/forms`)).json() as AppFormSummary[]).toEqual([
    { id, tableId: s.loads, name: 'Scale ticket', tableName: 'Loads' }]);
  expect((await s.call('DELETE', `/api/forms/${id}`)).statusCode).toBe(204);
  expect((await s.call('GET', `/api/forms/${id}`)).statusCode).toBe(404);
  expect((await s.call('GET', `/api/apps/${s.app}/forms`)).json()).toEqual([]);
});

test('refusals answer in the ApiError shape with their status', async () => {
  const s = await setup();
  const missing = await s.call('POST', `/api/tables/${s.loads}/forms`, { name: 'Bad', fields: [entry(s.ticket)] });
  expect([missing.statusCode, missing.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { fields: 'Fields the table requires must be on the form: Farm unit' } } }]);
  await s.call('POST', `/api/tables/${s.loads}/forms`, s.body);
  const taken = await s.call('POST', `/api/tables/${s.loads}/forms`, { ...s.body, name: 'load ENTRY' });
  expect([taken.statusCode, taken.json().error]).toEqual([409, { code: 'conflict', message: 'A form named "load ENTRY" already exists' }]);
  expect((await s.call('PATCH', '/api/forms/default', { name: 'X' })).statusCode).toBe(404);
  const notes = (await s.call('POST', `/api/tables/${s.loads}/fields`, { name: 'Notes', type: 'text' })).json().id as string;
  const required = await s.call('PATCH', `/api/fields/${notes}`, { required: true });
  expect([required.statusCode, required.json().error.fields]).toEqual([422, { required: 'These forms would stop working: Load entry' }]);
});

test('another account sees none of it', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.loads}/forms`, s.body)).json().id as string;
  const stranger = s.as((await s.h.signUpVerified()).cookie);
  for (const [method, url, payload] of [
    ['GET', `/api/forms/${id}`], ['PATCH', `/api/forms/${id}`, { name: 'Mine' }], ['DELETE', `/api/forms/${id}`],
    ['GET', `/api/tables/${s.loads}/forms`], ['POST', `/api/tables/${s.loads}/forms`, s.body], ['GET', `/api/apps/${s.app}/forms`],
    ['GET', '/api/forms/not-a-uuid'], ['GET', '/api/forms/default'], ['PATCH', '/api/forms/not-a-uuid', { name: 'Mine' }],
    ['DELETE', '/api/forms/default'],
  ] as const) {
    const res = await stranger(method, url, payload);
    expect([method, url, res.statusCode, res.json().error.code]).toEqual([method, url, 404, 'not_found']);
  }
  const absent = await s.call('GET', '/api/forms/00000000-0000-4000-8000-000000000000');
  expect([absent.statusCode, absent.json().error.code]).toEqual([404, 'not_found']);
  expect((await s.call('GET', `/api/forms/${id}`)).json().form.name).toBe('Load entry');
});

test('a body that is not an object is treated as empty', async () => {
  const s = await setup();
  const o = await s.h.signUpVerified();
  const cookie = { cookie: o.cookie, 'content-type': 'application/json' };
  const appId = (await s.as(o.cookie)('POST', '/api/apps', { name: 'Mine' })).json().id as string;
  const tableId = (await s.as(o.cookie)('POST', `/api/apps/${appId}/tables`, { name: 'Things' })).json().id as string;
  const url = `/api/tables/${tableId}/forms`;
  for (const payload of ['[1,2]', '"text"', '5', 'null']) {
    const res = await s.h.app.inject({ method: 'POST', url, headers: cookie, payload });
    expect([payload, res.statusCode, res.json().error.code, res.json().error.fields?.name])
      .toEqual([payload, 422, 'invalid', "Form name can't be blank"]);
  }
});

test('the forms of an app come by table name, then position, whatever order they were made in', async () => {
  const s = await setup();
  // Tables: Farm Units and Loads exist. Add Barns (sorts first) and give every table two forms, made out of order.
  const barns = (await s.call('POST', `/api/apps/${s.app}/tables`, { name: 'Barns' })).json().id as string;
  const barnName = (await s.call('POST', `/api/tables/${barns}/fields`, { name: 'Label', type: 'text' })).json().id as string;
  const make = async (tableId: string, name: string, fields: object[]) =>
    (await s.call('POST', `/api/tables/${tableId}/forms`, { name, fields })).json().id as string;
  const loadsSecond = await make(s.loads, 'Zeta', s.body.fields);
  const loadsFirst = await make(s.loads, 'Alpha', s.body.fields);
  const unitsSecond = await make(s.units, 'Yankee', [entry(s.unitName, { required: true })]);
  const unitsFirst = await make(s.units, 'Bravo', [entry(s.unitName, { required: true })]);
  const barnsSecond = await make(barns, 'Xray', [entry(barnName)]);
  const barnsFirst = await make(barns, 'Charlie', [entry(barnName)]);
  const got = (await s.call('GET', `/api/apps/${s.app}/forms`)).json() as AppFormSummary[];
  // Tables by name: Barns, Farm Units, Loads; within each, the form made first comes first (position), not the name.
  expect(got.map((f) => [f.tableName, f.name])).toEqual([
    ['Barns', 'Xray'], ['Barns', 'Charlie'], ['Farm Units', 'Yankee'], ['Farm Units', 'Bravo'], ['Loads', 'Zeta'], ['Loads', 'Alpha']]);
  expect(got.map((f) => f.id)).toEqual([barnsSecond, barnsFirst, unitsSecond, unitsFirst, loadsSecond, loadsFirst]);
  expect(got.map((f) => f.tableId)).toEqual([barns, barns, s.units, s.units, s.loads, s.loads]);
});

test('the form list of an app holds only that app\'s forms', async () => {
  const s = await setup();
  const mine = async (call: typeof s.call, appName: string) => {
    const app = (await call('POST', '/api/apps', { name: appName })).json().id as string;
    const table = (await call('POST', `/api/apps/${app}/tables`, { name: 'Things' })).json().id as string;
    const field = (await call('POST', `/api/tables/${table}/fields`, { name: 'Label', type: 'text' })).json().id as string;
    const form = (await call('POST', `/api/tables/${table}/forms`, { name: `${appName} form`, fields: [entry(field)] })).json().id as string;
    return { app, summary: { id: form, tableId: table, name: `${appName} form`, tableName: 'Things' } };
  };
  const second = await mine(s.call, 'Second app');
  const otherCall = s.as((await s.h.signUpVerified()).cookie);
  const other = await mine(otherCall, 'Other account');
  await s.call('POST', `/api/tables/${s.loads}/forms`, s.body);
  const own = (await s.call('GET', `/api/apps/${s.app}/forms`)).json() as AppFormSummary[];
  expect(own.map((f) => f.name)).toEqual(['Load entry']);
  expect((await s.call('GET', `/api/apps/${second.app}/forms`)).json()).toEqual([second.summary]);
  expect((await otherCall('GET', `/api/apps/${other.app}/forms`)).json()).toEqual([other.summary]);
});

test('a form with no field that takes a value is refused on create and on change', async () => {
  const s = await setup();
  const trucks = (await s.call('POST', `/api/apps/${s.app}/tables`, { name: 'Trucks' })).json().id as string;
  const plate = (await s.call('POST', `/api/tables/${trucks}/fields`, { name: 'Plate', type: 'text' })).json().id as string;
  const nothing = { error: { code: 'invalid', message: 'Some fields need attention', fields: { fields: 'Put at least one field on the form that takes a value' } } };
  const empty = await s.call('POST', `/api/tables/${trucks}/forms`, { name: 'Empty', fields: [] });
  expect([empty.statusCode, empty.json()]).toEqual([422, nothing]);
  const made = await s.call('POST', `/api/tables/${trucks}/forms`, { name: 'Plates', fields: [entry(plate, { hidden: true, default: 'NEW' })] });
  expect(made.statusCode).toBe(201);
  const emptied = await s.call('PATCH', `/api/forms/${made.json().id as string}`, { fields: [] });
  expect([emptied.statusCode, emptied.json()]).toEqual([422, nothing]);
  expect((await s.call('GET', `/api/forms/${made.json().id as string}`)).json().form.fields).toEqual([entry(plate, { hidden: true, default: 'NEW' })]);
});
