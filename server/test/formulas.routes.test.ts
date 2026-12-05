import type { FieldDef, RecordDto } from '@shortline/shared';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

/** App Shop with table Work Orders and number fields Hours and Rate, over HTTP with the owner's cookie. */
async function setup() {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: { cookie: o.cookie }, ...(payload ? { payload } : {}) });
  const app = (await call('POST', '/api/apps', { name: 'Shop' })).json();
  const wo = (await call('POST', `/api/apps/${app.id}/tables`, { name: 'Work Orders' })).json().id as string;
  const hours = (await call('POST', `/api/tables/${wo}/fields`, { name: 'Hours', type: 'number' })).json().id as string;
  const rate = (await call('POST', `/api/tables/${wo}/fields`, { name: 'Rate', type: 'number' })).json().id as string;
  return { h, call, appId: app.id as string, wo, hours, rate };
}
const formulaOf = (fields: FieldDef[], id: string) => fields.find((f) => f.id === id)!.config;

test('formula fields over HTTP: add, read the text back, change it, rename what it uses', async () => {
  const s = await setup();
  const added = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[hours]*[rate]' } });
  expect(added.statusCode).toBe(201);
  const total = added.json().id as string;
  expect(added.json().config).toEqual({ kind: 'formula', resultType: 'number', expression: '[Hours] * [Rate]',
    ast: { k: 'op', op: '*', a: { k: 'field', id: s.hours }, b: { k: 'field', id: s.rate } } });
  expect(formulaOf((await s.call('GET', `/api/tables/${s.wo}`)).json().fields, total)).toMatchObject({ expression: '[Hours] * [Rate]' });
  const changed = await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '[Hours] * [Rate] * 2' } });
  expect([changed.statusCode, changed.json().config.expression]).toEqual([200, '[Hours] * [Rate] * 2']);
  await s.call('PATCH', `/api/fields/${s.hours}`, { name: 'Hours worked' });
  const tables = (await s.call('GET', `/api/apps/${s.appId}/tables`)).json() as { fields: FieldDef[] }[];
  expect(formulaOf(tables[0]!.fields, total)).toMatchObject({ expression: '[Hours worked] * [Rate] * 2' });
});

test('formula problems answer 422 under expression with their position', async () => {
  const s = await setup();
  const res = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hrs] * 2' } });
  expect([res.statusCode, res.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { expression: 'There is no field named "Hrs" (at character 1)' } } }]);
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours]' } })).json().id;
  await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Twice', type: 'formula', config: { expression: '[Total] * 2' } });
  const bad = await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '"x"' } });
  expect([bad.statusCode, bad.json().error.fields]).toEqual([422,
    { expression: 'Other fields depend on this formula and would stop working: Work Orders.Twice' }]);
  const hoursSettings = await s.call('PATCH', `/api/fields/${s.hours}`, { config: { expression: '1' } });
  expect([hoursSettings.statusCode, hoursSettings.json().error.message]).toEqual([422, "A field's settings can't be changed"]);
});

test('records over HTTP: formulas are read, sorted and name records, and are never written', async () => {
  const s = await setup();
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours] * [Rate]' } })).json().id as string;
  const write = await s.call('POST', `/api/tables/${s.wo}/records`, { values: { [total]: 5 } });
  expect([write.statusCode, write.json().error.fields]).toEqual([422, { [total]: 'This field is calculated' }]);
  for (const [h, r] of [[2, 3], [1, 1]]) await s.call('POST', `/api/tables/${s.wo}/records`, { values: { [s.hours]: h, [s.rate]: r } });
  expect((await s.call('PATCH', `/api/tables/${s.wo}`, { labelFieldId: total })).json().labelFieldId).toBe(total);
  const page = (await s.call('GET', `/api/tables/${s.wo}/records?sort=${total}&dir=desc`)).json() as { items: RecordDto[] };
  expect(page.items.map((r) => [r.values[total], r.label])).toEqual([[6, '6'], [1, '1']]);
  const del = await s.call('DELETE', `/api/fields/${s.hours}`);
  expect([del.statusCode, del.json().error.message]).toEqual([409, 'Other fields depend on this field: Work Orders.Total']);
});

test('a formula config that is not the expected shape answers 422 under expression, never 500', async () => {
  const s = await setup();
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours]' } })).json().id as string;
  const configs: unknown[] = [{}, { expression: 5 }, { expression: null }, { expression: ['[Hours]'] }, { expression: { a: 1 } },
    { expression: '' }, { expression: '1+'.repeat(3000) + '1' }, ['[Hours]'], 'text', 7, null];
  for (const config of configs) {
    for (const [method, url, body] of [
      ['POST', `/api/tables/${s.wo}/fields`, { name: 'Bad', type: 'formula', config }],
      ['PATCH', `/api/fields/${total}`, { config }],
    ] as const) {
      const res = await s.call(method, url, body);
      expect([JSON.stringify(config).slice(0, 40), res.statusCode, res.json().error.code, typeof res.json().error.fields?.expression])
        .toEqual([JSON.stringify(config).slice(0, 40), 422, 'invalid', 'string']);
    }
  }
  const fields = (await s.call('GET', `/api/tables/${s.wo}`)).json().fields as FieldDef[];
  expect(fields.map((f) => f.name)).toEqual(['Hours', 'Rate', 'Total']);
  expect(formulaOf(fields, total)).toMatchObject({ expression: '[Hours]' });
});

test('a successful add or change answers with the rebuilt expression, not the text sent', async () => {
  const s = await setup();
  const added = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '  [HOURS]   *\t[rate]  ' } });
  expect([added.statusCode, added.json().config.expression]).toEqual([201, '[Hours] * [Rate]']);
  const changed = await s.call('PATCH', `/api/fields/${added.json().id}`, { config: { expression: ' [rate]+  [HOURS] ' } });
  expect([changed.statusCode, changed.json().config.expression]).toEqual([200, '[Rate] + [Hours]']);
});

test('another account cannot reach a formula field or its table, and learns nothing about them', async () => {
  const s = await setup();
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours]' } })).json().id as string;
  const other = await s.h.signUpVerified();
  const asOther = (method: 'POST' | 'PATCH', url: string, payload: object) =>
    s.h.app.inject({ method, url, headers: { cookie: other.cookie }, payload });
  const missing = '00000000-0000-4000-8000-000000000000';
  const reach = [
    await asOther('PATCH', `/api/fields/${total}`, { config: { expression: '[Rate]' } }),
    await asOther('PATCH', `/api/fields/${missing}`, { config: { expression: '[Rate]' } }),
  ];
  expect(reach.map((r) => [r.statusCode, r.json()])).toEqual(reach.map(() => [404, reach[0]!.json()]));
  const add = [
    await asOther('POST', `/api/tables/${s.wo}/fields`, { name: 'T2', type: 'formula', config: { expression: '[Hours]' } }),
    await asOther('POST', `/api/tables/${missing}/fields`, { name: 'T2', type: 'formula', config: { expression: '[Hours]' } }),
  ];
  expect(add.map((r) => [r.statusCode, r.json()])).toEqual(add.map(() => [404, add[0]!.json()]));
  const label = await asOther('PATCH', `/api/tables/${s.wo}`, { labelFieldId: total });
  expect(label.statusCode).toBe(404);
  expect(formulaOf((await s.call('GET', `/api/tables/${s.wo}`)).json().fields, total)).toMatchObject({ expression: '[Hours]' });
});

test('extra keys beside the expression are ignored: only the checked tree is stored', async () => {
  const s = await setup();
  const added = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula',
    config: { expression: '[Hours]', kind: 'lookup', resultType: 'text', ast: { k: 'num', v: '1' }, extra: 1 } });
  expect([added.statusCode, added.json().config]).toEqual([201,
    { kind: 'formula', resultType: 'number', expression: '[Hours]', ast: { k: 'field', id: s.hours } }]);
});

test('half of a surrogate pair in a formula answers 422 under expression on add and on change, and nothing is stored', async () => {
  const s = await setup();
  const cut = '"Tractor \ud83d" & [Hours]';
  const message = "The formula contains a character that can't be used (at character 10)";
  const added = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Label', type: 'formula', config: { expression: cut } });
  expect([added.statusCode, added.json().error.fields]).toEqual([422, { expression: message }]);
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours]' } })).json().id;
  const changed = await s.call('PATCH', `/api/fields/${total}`, { config: { expression: cut } });
  expect([changed.statusCode, changed.json().error.fields]).toEqual([422, { expression: message }]);
  const fields = (await s.call('GET', `/api/tables/${s.wo}`)).json().fields as FieldDef[];
  expect(fields.map((f) => f.name)).toEqual(['Hours', 'Rate', 'Total']);
  expect(formulaOf(fields, total)).toMatchObject({ expression: '[Hours]' });
});

test('a problem after an emoji is placed by characters as a person counts them', async () => {
  const s = await setup();
  const res = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Label', type: 'formula', config: { expression: '"🚜🚜" & [Hrs]' } });
  expect([res.statusCode, res.json().error.fields]).toEqual([422, { expression: 'There is no field named "Hrs" (at character 8)' }]);
  const long = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Long', type: 'formula', config: { expression: `"${'🚜'.repeat(500)}"` } });
  expect([long.statusCode, long.json().error.fields]).toEqual([422, { expression: 'Keep the formula under 1,000 characters (at character 501)' }]);
});

test('another account\'s formula is answered exactly as a missing field, as a record name and as a sort key', async () => {
  const s = await setup();
  const other = await s.h.signUpVerified();
  const theirCall = (method: 'POST', url: string, payload: object) => s.h.app.inject({ method, url, headers: { cookie: other.cookie }, payload });
  const theirApp = (await theirCall('POST', '/api/apps', { name: 'Theirs' })).json().id as string;
  const theirTable = (await theirCall('POST', `/api/apps/${theirApp}/tables`, { name: 'T' })).json().id as string;
  await theirCall('POST', `/api/tables/${theirTable}/fields`, { name: 'N', type: 'number' });
  const theirs = (await theirCall('POST', `/api/tables/${theirTable}/fields`, { name: 'F', type: 'formula', config: { expression: '[N] * 2' } })).json().id as string;
  const missing = '00000000-0000-4000-8000-000000000000';

  const asName = await s.call('PATCH', `/api/tables/${s.wo}`, { labelFieldId: theirs });
  const asNameMissing = await s.call('PATCH', `/api/tables/${s.wo}`, { labelFieldId: missing });
  expect(asName.statusCode).toBe(422);
  expect(asName.json()).toEqual(asNameMissing.json());
  const sorted = await s.call('GET', `/api/tables/${s.wo}/records?sort=${theirs}`);
  const sortedMissing = await s.call('GET', `/api/tables/${s.wo}/records?sort=${missing}`);
  expect([sorted.statusCode, sorted.json()]).toEqual([sortedMissing.statusCode, sortedMissing.json()]);
  expect(sorted.json().error.message).toBe("Can't sort by that field");
});

test('the text of a formula is rebuilt in the answers to a table change and to renaming the formula', async () => {
  const s = await setup();
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[hours]*[RATE]' } })).json().id as string;
  await s.call('PATCH', `/api/fields/${s.hours}`, { name: 'Hours worked' });
  const table = await s.call('PATCH', `/api/tables/${s.wo}`, { name: 'Jobs', labelFieldId: total });
  expect(table.statusCode).toBe(200);
  expect(formulaOf(table.json().fields, total)).toMatchObject({ kind: 'formula', resultType: 'number', expression: '[Hours worked] * [Rate]' });
  const renamed = await s.call('PATCH', `/api/fields/${total}`, { name: 'Job total' });
  expect([renamed.statusCode, renamed.json().name]).toEqual([200, 'Job total']);
  expect(renamed.json().config).toMatchObject({ kind: 'formula', resultType: 'number', expression: '[Hours worked] * [Rate]' });
});
