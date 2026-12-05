import { randomUUID } from 'node:crypto';
import type { FieldDef, RecordDto } from '@shortline/shared';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

async function setup() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const headers = { cookie: owner.cookie };
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE') => (url: string, payload?: object) =>
    h.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const get = call('GET'), post = call('POST'), patch = call('PATCH'), del = call('DELETE');
  const appId = (await post('/api/apps', { name: 'Shop' })).json().id as string;
  const table = async (name: string) => (await post(`/api/apps/${appId}/tables`, { name })).json().id as string;
  const field = async (tableId: string, name: string) =>
    (await post(`/api/tables/${tableId}/fields`, { name, type: 'text' })).json().id as string;
  const eq = await table('Equipment');
  const wo = await table('Work Orders');
  const name = await field(eq, 'Name');
  const title = await field(wo, 'Title');

  // A second account with a table, and optionally a link field, that the first must never see.
  const otherTable = async (withLink: boolean) => {
    const other = await h.signUpVerified(`other-${randomUUID()}@example.com`, 'Other Farm');
    const oh = { cookie: other.cookie };
    const oApp = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: oh, payload: { name: 'Theirs' } })).json().id as string;
    const mk = async (n: string) =>
      (await h.app.inject({ method: 'POST', url: `/api/apps/${oApp}/tables`, headers: oh, payload: { name: n } })).json().id as string;
    const a = await mk('A');
    if (!withLink) return a;
    const b = await mk('B');
    const res = await h.app.inject({
      method: 'POST', url: `/api/tables/${b}/fields`, headers: oh,
      payload: { name: 'Link', type: 'link', config: { targetTableId: a } },
    });
    return res.json().id as string;
  };
  return {
    eq, wo, name, title, get, post, patch, del,
    otherAccountTableId: () => otherTable(false),
    otherAccountLinkFieldId: () => otherTable(true),
  };
}

test('fields with settings are added over HTTP and come back on the table', async () => {
  const s = await setup();
  const res = await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { kind: 'link', targetTableId: s.eq } });
  expect(res.statusCode).toBe(201);
  expect(res.json().config).toEqual({ kind: 'link', targetTableId: s.eq });
  const table = (await s.get(`/api/tables/${s.wo}`)).json();
  expect(table.fields.find((f: FieldDef) => f.name === 'Equipment').config).toEqual({ kind: 'link', targetTableId: s.eq });
  const patch = await s.patch(`/api/fields/${res.json().id}`, { config: { targetTableId: s.wo } });
  expect([patch.statusCode, patch.json().error.message]).toEqual([422, "A field's settings can't be changed"]);
});

test('settings sent with other valid changes are refused and nothing changes', async () => {
  const s = await setup();
  const res = await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { targetTableId: s.eq } });
  const patch = await s.patch(`/api/fields/${res.json().id}`, { name: 'Machine', config: { targetTableId: s.wo } });
  expect([patch.statusCode, patch.json().error.message]).toEqual([422, "A field's settings can't be changed"]);
  const table = (await s.get(`/api/tables/${s.wo}`)).json();
  expect(table.fields.find((f: FieldDef) => f.id === res.json().id)).toMatchObject({ name: 'Equipment', config: { targetTableId: s.eq } });
});

test("another account's table in field settings is refused like a missing one", async () => {
  const s = await setup();
  const theirs = await s.otherAccountTableId();
  for (const targetTableId of [theirs, randomUUID()]) {
    const res = await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { targetTableId } });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: { code: 'invalid', message: 'Some fields need attention', fields: { targetTableId: 'Choose a table in this app' } } });
  }
});

test("another account's table in the path answers 404", async () => {
  const s = await setup();
  const theirs = await s.otherAccountTableId();
  const res = await s.post(`/api/tables/${theirs}/fields`, { name: 'X', type: 'text' });
  expect(res.statusCode).toBe(404);
  expect((await s.get(`/api/tables/${theirs}/records?search=a`)).statusCode).toBe(404);
});

test('the record list takes search, linkField and linkedTo', async () => {
  const s = await setup();
  const link = (await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { targetTableId: s.eq } })).json().id;
  const jd = (await s.post(`/api/tables/${s.eq}/records`, { values: { [s.name]: 'JD 8245R' } })).json();
  await s.post(`/api/tables/${s.eq}/records`, { values: { [s.name]: 'Kubota M7' } });
  await s.post(`/api/tables/${s.wo}/records`, { values: { [s.title]: 'Leak', [link]: jd.id } });
  const found = (await s.get(`/api/tables/${s.eq}/records?search=jd&limit=20`)).json();
  expect(found.items.map((r: RecordDto) => r.label)).toEqual(['JD 8245R']);
  const linked = (await s.get(`/api/tables/${s.wo}/records?linkField=${link}&linkedTo=${jd.id}`)).json();
  expect(linked.items.map((r: RecordDto) => r.values[link])).toEqual([{ id: jd.id, label: 'JD 8245R' }]);
  const twice = await s.get(`/api/tables/${s.eq}/records?search=a&search=b`);
  expect([twice.statusCode, twice.json().error.message]).toEqual([422, 'Search must be text']);
  const del = await s.del(`/api/tables/${s.eq}/records/${jd.id}`);
  expect([del.statusCode, del.json().error.message]).toEqual([409, 'This record is linked from 1 record in Work Orders. Remove those links first.']);
  const drop = await s.del(`/api/tables/${s.eq}`);
  expect([drop.statusCode, drop.json().error.message]).toEqual([409, 'Other fields depend on this table: Work Orders.Equipment']);
});

test("another account's link field cannot list this table's records", async () => {
  const s = await setup();
  const theirs = await s.otherAccountLinkFieldId();
  const res = await s.get(`/api/tables/${s.wo}/records?linkField=${theirs}&linkedTo=1`);
  expect([res.statusCode, res.json().error.message]).toEqual([422, "Can't list records by that field"]);
});

test('PATCH a table with labelFieldId chooses the field its records are named by', async () => {
  const s = await setup();
  const serial = (await s.post(`/api/tables/${s.eq}/fields`, { name: 'Serial', type: 'text' })).json().id as string;
  const link = (await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { targetTableId: s.eq } })).json().id as string;
  const fieldMessage = {
    error: { code: 'invalid', message: 'Some fields need attention', fields: { labelFieldId: 'Choose a field of this table that is not a link or a calculated field' } },
  };

  const chosen = await s.patch(`/api/tables/${s.eq}`, { labelFieldId: serial });
  expect([chosen.statusCode, chosen.json().labelFieldId, chosen.json().name]).toEqual([200, serial, 'Equipment']);

  const refused = await s.patch(`/api/tables/${s.wo}`, { labelFieldId: link });
  expect([refused.statusCode, refused.json()]).toEqual([422, fieldMessage]);
  for (const bad of [42, { id: serial }]) {
    const res = await s.patch(`/api/tables/${s.eq}`, { labelFieldId: bad });
    expect([res.statusCode, res.json()]).toEqual([422, fieldMessage]);
  }

  const both = await s.patch(`/api/tables/${s.eq}`, { name: 'Machines', labelFieldId: s.name });
  expect([both.statusCode, both.json().name, both.json().labelFieldId]).toEqual([200, 'Machines', s.name]);
  const neither = await s.patch(`/api/tables/${s.eq}`, { name: 'Tractors', labelFieldId: link });
  expect([neither.statusCode, neither.json()]).toEqual([422, fieldMessage]);
  const after = (await s.get(`/api/tables/${s.eq}`)).json();
  expect([after.name, after.labelFieldId]).toEqual(['Machines', s.name]);

  const cleared = await s.patch(`/api/tables/${s.eq}`, { labelFieldId: null });
  expect([cleared.statusCode, cleared.json().labelFieldId]).toEqual([200, null]);
  const empty = await s.patch(`/api/tables/${s.eq}`, {});
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { name: "Table name can't be blank" }]);

  const theirs = await s.otherAccountTableId();
  const other = await s.patch(`/api/tables/${theirs}`, { labelFieldId: null });
  expect(other.statusCode).toBe(404);
});
