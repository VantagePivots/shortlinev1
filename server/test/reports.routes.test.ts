import type { AppReportSummary, ListResult, ReportView, SummaryResult } from '@shortline/shared';
import { promises as fs } from 'node:fs';
import { request } from 'node:http';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();

/** App Shop with Work Orders (Title, Status, Cost) over HTTP, and two work orders. */
async function setup() {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const as = (cookie: string) => (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const call = as(o.cookie);
  const app = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const orders = (await call('POST', `/api/apps/${app}/tables`, { name: 'Work Orders' })).json().id as string;
  const title = (await call('POST', `/api/tables/${orders}/fields`, { name: 'Title', type: 'text' })).json().id as string;
  const status = (await call('POST', `/api/tables/${orders}/fields`, { name: 'Status', type: 'choice', options: ['Open', 'Done'] })).json().id as string;
  const cost = (await call('POST', `/api/tables/${orders}/fields`, { name: 'Cost', type: 'number' })).json().id as string;
  for (const [t, s, c] of [['Leak', 'Open', 0.1], ['Filter', 'Done', 0.2]] as const) {
    await call('POST', `/api/tables/${orders}/records`, { values: { [title]: t, [status]: s, [cost]: c } });
  }
  const body = { name: 'Open work orders', kind: 'list', filter: { match: 'all', conditions: [{ fieldId: status, op: 'isNot', value: 'Done' }] },
    columns: [title, cost], sort: [], groupBy: null, totals: [{ fieldId: cost, fn: 'sum' }] };
  return { h, as, call, o, app, orders, title, status, cost, body };
}

test('reports over HTTP: create, list, read with the table and time zone, run, change, reorder and delete', async () => {
  const s = await setup();
  const created = await s.call('POST', `/api/tables/${s.orders}/reports`, s.body);
  expect(created.statusCode).toBe(201);
  const id = created.json().id as string;
  expect((await s.call('GET', `/api/tables/${s.orders}/reports`)).json()).toEqual([
    { id, tableId: s.orders, name: 'Open work orders', kind: 'list', columns: [s.title, s.cost], uses: expect.arrayContaining([s.status, s.cost]) }]);
  const view = (await s.call('GET', `/api/reports/${id}`)).json() as ReportView;
  expect([view.report.name, view.report.version, view.table.id, view.timeZone]).toEqual(['Open work orders', 1, s.orders, 'UTC']);
  const run = (await s.call('GET', `/api/reports/${id}/run`)).json() as ListResult;
  expect([run.total, run.records.map((r) => r.values[s.title]), run.totals[0]!.value]).toEqual([1, ['Leak'], '0.1']);
  expect((await s.call('GET', `/api/reports/${id}/run?page=2`)).json().page).toBe(1);
  const changed = await s.call('PATCH', `/api/reports/${id}`, { ...s.body, name: 'Still open', version: 1 });
  expect([changed.statusCode, changed.json().version]).toEqual([200, 2]);
  const stale = await s.call('PATCH', `/api/reports/${id}`, { ...s.body, version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else saved this report while you were changing it.' } }]);
  const second = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Second' })).json().id as string;
  expect((await s.call('PUT', `/api/tables/${s.orders}/reports/order`, { ids: [second, id] })).json().map((r: { id: string }) => r.id)).toEqual([second, id]);
  expect(((await s.call('GET', `/api/apps/${s.app}/reports`)).json() as AppReportSummary[]).map((r) => [r.name, r.tableName]))
    .toEqual([['Second', 'Work Orders'], ['Still open', 'Work Orders']]);
  expect((await s.call('DELETE', `/api/reports/${id}`)).statusCode).toBe(204);
  expect((await s.call('GET', `/api/reports/${id}`)).statusCode).toBe(404);
});

test('a summary runs, and a preview runs a body that is not saved and stores nothing', async () => {
  const s = await setup();
  const summary = { kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [{ fieldId: s.status, dir: 'asc' }], values: [{ fieldId: s.cost, fn: 'sum' }] };
  const count = async () => (await s.h.pool.query('select count(*)::int as n from core.reports')).rows[0].n as number;
  const preview = await s.call('POST', `/api/tables/${s.orders}/reports/preview`, summary);
  expect(preview.statusCode).toBe(200);
  expect((preview.json() as SummaryResult).groups.map((g) => [g.label, g.count, g.values[0]])).toEqual([['Open', 1, '0.1'], ['Done', 1, '0.2']]);
  const listed = await s.call('POST', `/api/tables/${s.orders}/reports/preview`, s.body);
  expect([listed.statusCode, (listed.json() as ListResult).total]).toEqual([200, 1]);
  const refused = await s.call('POST', `/api/tables/${s.orders}/reports/preview`, { ...summary, groups: [] });
  expect([refused.statusCode, refused.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { groups: 'Group by one or two fields' } } }]);
  expect(await count()).toBe(0);
  expect((await s.call('GET', `/api/tables/${s.orders}/reports`)).json()).toEqual([]);
  for (const page of ['0', 'x', '-1', '1.5']) {
    const bad = await s.call('POST', `/api/tables/${s.orders}/reports/preview?page=${page}`, s.body);
    expect([bad.statusCode, bad.json().error.message]).toEqual([422, 'Choose a page number from 1']);
  }
  expect(await count()).toBe(0);
});

test('a report whose field changed answers 422 with each part to fix; one too heavy answers 503 with its own message, logged', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  await s.call('PATCH', `/api/fields/${s.status}`, { options: ['Open', 'Closed'] });
  expect((await s.call('GET', `/api/reports/${id}/run`)).statusCode).toBe(200);
  const formula = (await s.call('POST', `/api/tables/${s.orders}/fields`, { name: 'Big', type: 'formula', config: { expression: '[Cost] * 2' } })).json().id as string;
  const second = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Big ones', filter: { match: 'all', conditions: [{ fieldId: formula, op: 'gt', value: '0' }] } })).json().id as string;
  await s.call('PATCH', `/api/fields/${formula}`, { config: { expression: '"x"' } });
  const unfit = await s.call('GET', `/api/reports/${second}/run`);
  expect([unfit.statusCode, unfit.json()]).toEqual([422, { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'filter.0': 'Choose a condition that fits this field' } } }]);
  const warned: unknown[] = [];
  const warn = vi.spyOn(s.h.app.log, 'warn').mockImplementation(((details: unknown) => { warned.push(details); }) as never);
  const original = s.h.pool.query.bind(s.h.pool);
  const query = vi.spyOn(s.h.pool, 'query').mockImplementation(((sql: unknown, values?: unknown) =>
    typeof sql === 'string' && sql.includes(' offset ')
      ? Promise.reject(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))
      : original(sql as string, values as unknown[])) as never);
  try {
    const slow = await s.call('GET', `/api/reports/${id}/run`);
    expect([slow.statusCode, slow.json()]).toEqual([503, { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } }]);
    expect(warned).toEqual([{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }]);
  } finally {
    query.mockRestore();
    warn.mockRestore();
  }
});

test('another account gets the same 404 on every report route, and an unknown or malformed id does too', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const stranger = s.as((await s.h.signUpVerified()).cookie);
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const other = (await s.call('POST', '/api/apps', { name: 'Other' })).json().id as string;
  const calls = [
    ['GET', `/api/reports/${id}`], ['GET', `/api/reports/${id}/run`], ['PATCH', `/api/reports/${id}`, { ...s.body, version: 1 }],
    ['DELETE', `/api/reports/${id}`], ['GET', `/api/tables/${s.orders}/reports`], ['POST', `/api/tables/${s.orders}/reports`, s.body],
    ['POST', `/api/tables/${s.orders}/reports/preview`, s.body], ['PUT', `/api/tables/${s.orders}/reports/order`, { ids: [id] }],
    ['GET', `/api/apps/${s.app}/reports`], ['GET', '/api/reports/not-a-uuid'], ['GET', '/api/reports/00000000-0000-4000-8000-000000000000/run'],
    ['GET', '/api/reports/not-a-uuid/run'], ['PATCH', '/api/reports/not-a-uuid', { ...s.body, version: 1 }], ['DELETE', '/api/reports/not-a-uuid'],
    ['GET', '/api/tables/not-a-uuid/reports'], ['POST', '/api/tables/00000000-0000-4000-8000-000000000000/reports/preview', s.body],
  ] as const;
  for (const [method, url, payload] of calls) {
    const res = await stranger(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 404, notFound]);
    // Owner side: the unknown and malformed ids answer the very same body.
    if (!url.includes(id) && !url.includes(s.orders) && !url.includes(s.app)) {
      const own = await s.call(method, url, payload);
      expect([method, url, own.statusCode, own.json()]).toEqual([method, url, 404, notFound]);
    }
  }
  // Another app of the same account: its report is not listed here, and this table's order refuses its id.
  const otherTable = (await s.call('POST', `/api/apps/${other}/tables`, { name: 'Jobs' })).json().id as string;
  const jobTitle = (await s.call('POST', `/api/tables/${otherTable}/fields`, { name: 'Title', type: 'text' })).json().id as string;
  const made = await s.call('POST', `/api/tables/${otherTable}/reports`, { name: 'Jobs list', kind: 'list', filter: { match: 'all', conditions: [] }, columns: [jobTitle], sort: [], groupBy: null, totals: [] });
  expect(made.statusCode).toBe(201);
  const otherId = made.json().id as string;
  expect(((await s.call('GET', `/api/apps/${s.app}/reports`)).json() as AppReportSummary[]).map((r) => r.id)).toEqual([id]);
  const reorder = await s.call('PUT', `/api/tables/${s.orders}/reports/order`, { ids: [id, otherId] });
  expect([reorder.statusCode, reorder.json().error.code]).toEqual([422, 'invalid']);
  expect((await s.call('GET', `/api/tables/${s.orders}/reports`)).json().map((r: { id: string }) => r.id)).toEqual([id]);
  expect((await s.call('GET', `/api/reports/${id}`)).json().report.name).toBe('Open work orders');
});

test('every report route answers 401 without a session', async () => {
  const s = await setup();
  const id = '00000000-0000-4000-8000-000000000000';
  for (const [method, url] of [
    ['GET', `/api/tables/${s.orders}/reports`], ['POST', `/api/tables/${s.orders}/reports`], ['POST', `/api/tables/${s.orders}/reports/preview`],
    ['PUT', `/api/tables/${s.orders}/reports/order`], ['GET', `/api/apps/${s.app}/reports`], ['GET', `/api/reports/${id}`],
    ['GET', `/api/reports/${id}/run`], ['PATCH', `/api/reports/${id}`], ['DELETE', `/api/reports/${id}`],
  ] as const) {
    const res = await s.h.app.inject({ method, url });
    expect([method, url, res.statusCode]).toEqual([method, url, 401]);
  }
});

test('a member who is not an app admin gets 404 on every report route, preview included', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const member = s.as((await s.h.invitedMember(s.o.cookie, 'member@example.com')).cookie);
  for (const [method, url, payload] of [
    ['GET', `/api/tables/${s.orders}/reports`], ['POST', `/api/tables/${s.orders}/reports`, s.body],
    ['POST', `/api/tables/${s.orders}/reports/preview`, s.body], ['PUT', `/api/tables/${s.orders}/reports/order`, { ids: [id] }],
    ['GET', `/api/apps/${s.app}/reports`], ['GET', `/api/reports/${id}`], ['GET', `/api/reports/${id}/run`],
    ['PATCH', `/api/reports/${id}`, { ...s.body, version: 1 }], ['DELETE', `/api/reports/${id}`],
  ] as const) {
    const res = await member(method, url, payload);
    expect([method, url, res.statusCode, res.json().error.code]).toEqual([method, url, 404, 'not_found']);
  }
});

test('?page= is 1 when absent; anything but 1 to 9 digits of 1 or more is refused before any query runs', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const refused = { error: { code: 'invalid', message: 'Choose a page number from 1' } };
  const urls = (page: string) => [['GET', `/api/reports/${id}/run${page}`], ['POST', `/api/tables/${s.orders}/reports/preview${page}`]] as const;
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    for (const page of ['?page=0', '?page=-1', '?page=1.5', '?page=abc', '?page=', '?page=1&page=2', '?page=1234567890', '?page=%201', '?page=1e3']) {
      for (const [method, url] of urls(page)) {
        query.mockClear();
        const res = await s.call(method, url, method === 'POST' ? s.body : undefined);
        expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 422, refused]);
        expect([url, query.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('core.sessions'))]).toEqual([url, []]);
      }
    }
  } finally {
    query.mockRestore();
  }
  for (const page of ['', '?page=1', '?page=000001', '?page=123456789']) {
    for (const [method, url] of urls(page)) {
      const res = await s.call(method, url, method === 'POST' ? s.body : undefined);
      expect([method, url, res.statusCode]).toEqual([method, url, 200]);
    }
  }
});

test('a body that is not an object is an empty one', async () => {
  const s = await setup();
  for (const payload of [[], 'text', 5, null] as const) {
    const res = await s.h.app.inject({ method: 'POST', url: `/api/tables/${s.orders}/reports`, headers: { cookie: s.o.cookie, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
    const empty = await s.call('POST', `/api/tables/${s.orders}/reports`, {});
    expect([res.statusCode, res.json()]).toEqual([empty.statusCode, empty.json()]);
    expect(res.statusCode).toBe(422);
  }
  expect((await s.call('GET', `/api/tables/${s.orders}/reports`)).json()).toEqual([]);
});

test('a database error while a report is looked up answers busy, never a 500', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const original = s.h.pool.query.bind(s.h.pool);
  // A deadlock and a cut-off are the errors the store maps; each answers busy from the report's own lookup.
  for (const code of ['40P01', '57014']) {
    const query = vi.spyOn(s.h.pool, 'query').mockImplementation(((sql: unknown, values?: unknown) =>
      typeof sql === 'string' && sql.includes('select table_id from core.reports')
        ? Promise.reject(Object.assign(new Error('stopped'), { code }))
        : original(sql as string, values as unknown[])) as never);
    try {
      for (const [method, url, payload] of [
        ['GET', `/api/reports/${id}`], ['GET', `/api/reports/${id}/run`], ['PATCH', `/api/reports/${id}`, { ...s.body, version: 1 }], ['DELETE', `/api/reports/${id}`],
      ] as const) {
        const res = await s.call(method, url, payload);
        expect([code, method, url, res.statusCode, res.json().error.code]).toEqual([code, method, url, 503, 'busy']);
      }
    } finally {
      query.mockRestore();
    }
  }
  expect((await s.call('GET', `/api/reports/${id}`)).statusCode).toBe(200);
});

test('the body limit is the server default (1 MiB): a 20-condition report with 200-character values and a 50-choice list fits, a larger body is refused', async () => {
  const s = await setup();
  const choice = (await s.call('POST', `/api/tables/${s.orders}/fields`, { name: 'Kind', type: 'choice', options: Array.from({ length: 50 }, (_, i) => `Kind ${i}`) })).json().id as string;
  const conditions = Array.from({ length: 19 }, (_, i) => ({ fieldId: s.title, op: 'contains', value: String.fromCharCode(97 + (i % 26)).repeat(200) }));
  conditions.push({ fieldId: choice, op: 'anyOf', value: Array.from({ length: 50 }, (_, i) => `Kind ${i}`) } as never);
  const big = { ...s.body, name: 'Big', filter: { match: 'any', conditions } };
  expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThan(1024 * 1024 / 20);
  const ok = await s.call('POST', `/api/tables/${s.orders}/reports`, big);
  expect(ok.json()).toMatchObject({ filter: { conditions: { length: 20 } } });
  expect(ok.statusCode).toBe(201);
  const huge = await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'x'.repeat(1024 * 1024 + 10) });
  expect(huge.statusCode).toBe(413);
});

test('?size= gives a list page of 1 to 100 records, 100 when absent; anything else is refused before any query runs; a summary takes no notice of it', async () => {
  const s = await setup();
  for (const t of ['A', 'B', 'C']) await s.call('POST', `/api/tables/${s.orders}/records`, { values: { [s.title]: t, [s.status]: 'Open', [s.cost]: 1 } });
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const run = async (query: string) => (await s.call('GET', `/api/reports/${id}/run${query}`)).json() as ListResult;
  const two = await run('?size=2');
  expect([two.records.map((r) => r.values[s.title]), two.total, two.pages, two.pageSize, two.totals[0]!.value]).toEqual([['Leak', 'A'], 4, 2, 2, '3.1']);
  expect((await run('?size=2&page=2')).records.map((r) => r.values[s.title])).toEqual(['B', 'C']);
  expect([(await run('')).pageSize, (await run('?size=100')).pageSize, (await run('?size=001')).pageSize]).toEqual([100, 100, 1]);
  const refused = { error: { code: 'invalid', message: 'Choose a page size from 1 to 100' } };
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    for (const size of ['0', '101', '-1', '1.5', 'abc', '', '1&size=2', '1000', '%205', '1e1']) {
      query.mockClear();
      const res = await s.call('GET', `/api/reports/${id}/run?size=${size}`);
      expect([size, res.statusCode, res.json()]).toEqual([size, 422, refused]);
      expect([size, query.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('core.sessions'))]).toEqual([size, []]);
    }
  } finally {
    query.mockRestore();
  }
  const summary = { name: 'By status', kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [{ fieldId: s.status, dir: 'asc' }], values: [] };
  const sid = (await s.call('POST', `/api/tables/${s.orders}/reports`, summary)).json().id as string;
  const summed = await s.call('GET', `/api/reports/${sid}/run?size=1`);
  expect([summed.statusCode, (summed.json() as SummaryResult).groups.map((g) => [g.label, g.count])]).toEqual([200, [['Open', 4], ['Done', 1]]]);
});

test('a report is exported as a file: the whole of it as a download with its name and size, never cached; the file made for it is removed once it is sent', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Open work orders' })).json().id as string;
  const { readdir } = await import('node:fs/promises');
  const csv = await s.call('GET', `/api/reports/${id}/export?format=csv`);
  expect(csv.statusCode).toBe(200);
  expect(csv.body).toBe('﻿Title,Cost\r\nLeak,0.1\r\n');
  expect(csv.headers).toMatchObject({ 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-length': String(csv.rawPayload.length), 'x-file-size': String(csv.rawPayload.length) });
  expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="Open work orders \d{4}-\d{2}-\d{2}\.csv"; filename\*=UTF-8''Open%20work%20orders%20\d{4}-\d{2}-\d{2}\.csv$/);
  const xlsx = await s.call('GET', `/api/reports/${id}/export?format=xlsx`);
  expect([xlsx.statusCode, xlsx.headers['content-type'], xlsx.rawPayload.subarray(0, 4)])
    .toEqual([200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from('PK\u0003\u0004', 'latin1')]);
  expect(xlsx.headers['x-file-size']).toBe(String(xlsx.rawPayload.length));
  await vi.waitFor(async () => expect(await readdir(s.h.exportDir)).toEqual([]));
});

test('an export that cannot be made answers as JSON, never as a file: a format that is not one, a report that needs changing, another account\'s report, no session, a member who is not an app admin', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const { readdir } = await import('node:fs/promises');
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    for (const format of ['', '?format=', '?format=pdf', '?format=CSV', '?format=csv&format=xlsx']) {
      query.mockClear();
      const res = await s.call('GET', `/api/reports/${id}/export${format}`);
      expect([format, res.statusCode, res.json()]).toEqual([format, 422, { error: { code: 'invalid', message: 'Choose a CSV file or an Excel file' } }]);
      expect([format, query.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('core.sessions'))]).toEqual([format, []]);
    }
  } finally {
    query.mockRestore();
  }
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = s.as((await s.h.signUpVerified()).cookie);
  const member = s.as((await s.h.invitedMember(s.o.cookie, 'member@example.com')).cookie);
  for (const url of [`/api/reports/${id}/export?format=csv`, `/api/reports/${id}/export?format=xlsx`]) {
    const other = await stranger('GET', url);
    expect([other.statusCode, other.json(), other.headers['content-disposition']]).toEqual([404, notFound, undefined]);
    expect([(await member('GET', url)).statusCode, (await s.h.app.inject({ method: 'GET', url })).statusCode]).toEqual([404, 401]);
  }
  for (const bad of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    const res = await s.call('GET', `/api/reports/${bad}/export?format=csv`);
    expect([res.statusCode, res.json()]).toEqual([404, notFound]);
  }
  // The Cost field becomes a formula that holds text: the report's total no longer fits it.
  expect((await s.call('DELETE', `/api/reports/${id}`)).statusCode).toBe(204);
  const total = (await s.call('POST', `/api/tables/${s.orders}/fields`, { name: 'Twice', type: 'formula', config: { expression: '[Cost] * 2' } })).json().id as string;
  const made = await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, columns: [s.title, total], totals: [{ fieldId: total, fn: 'sum' }] });
  expect(made.statusCode).toBe(201);
  expect((await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '"x"' } })).statusCode).toBe(200);
  const broken = await s.call('GET', `/api/reports/${made.json().id as string}/export?format=xlsx`);
  expect([broken.statusCode, broken.headers['content-type'], broken.headers['content-disposition'], broken.json()]).toEqual([422, 'application/json; charset=utf-8', undefined,
    { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'totals.0': 'Only a field that holds numbers can be totalled' } } }]);
  expect(await readdir(s.h.exportDir).catch(() => [])).toEqual([]);
});

test('an export whose answer is abandoned after its first part removes its file all the same', async () => {
  const s = await setup();
  const { qualified, columnName, quoteIdent } = await import('../src/tenant/names.js');
  const { readdir } = await import('node:fs/promises');
  const { request } = await import('node:http');
  // 20,000 more open work orders with long titles: a file of several megabytes, more than one part of an answer.
  await s.h.pool.query(
    `insert into ${qualified(s.o.accountId, s.orders)} (created_by, updated_by, ${quoteIdent(columnName(s.title))}, ${quoteIdent(columnName(s.status))})
     select $1, $1, 'Work order ' || i || ' ' || repeat('x', 200), 'Open' from generate_series(1, 20000) as i`, [s.o.userId]);
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  await s.h.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = s.h.app.server.address() as { port: number };
  const first = await new Promise<{ status: number | undefined; size: string; held: string[]; got: number }>((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', path: `/api/reports/${id}/export?format=csv`, headers: { cookie: s.o.cookie } }, (res) => {
      res.once('data', (chunk: Buffer) => {
        // The reader takes no more. The file is there while it is being sent; then the reader goes.
        res.pause();
        void readdir(s.h.exportDir).then((held) => {
          req.destroy();
          resolve({ status: res.statusCode, size: String(res.headers['x-file-size']), held, got: chunk.length });
        }, reject);
      });
    });
    req.on('error', () => undefined);
    req.end();
  });
  expect(first.status).toBe(200);
  expect(Number(first.size)).toBeGreaterThan(4_000_000);
  expect(first.held).toHaveLength(1);
  expect(first.got).toBeLessThan(Number(first.size));
  await vi.waitFor(async () => expect(await readdir(s.h.exportDir)).toEqual([]));
});

test('a file that is gone before it can be sent answers busy as JSON, with none of a file\'s headers, and leaves nothing behind', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const { promises: fs } = await import('node:fs');
  const warned: unknown[] = [];
  const warn = vi.spyOn(s.h.app.log, 'warn').mockImplementation(((...args: unknown[]) => { warned.push(args); }) as never);
  const original = fs.open;
  // The file made for the answer is removed just before it is opened, as a cleaner of the temporary directory might.
  const open = vi.spyOn(fs, 'open').mockImplementation((async (path: string, ...rest: unknown[]) => {
    if (String(path).includes('shortline-export-')) await fs.rm(String(path));
    return (original as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.open);
  try {
    const res = await s.call('GET', `/api/reports/${id}/export?format=csv`);
    expect([res.statusCode, res.headers['content-type'], res.json()]).toEqual([503, 'application/json; charset=utf-8',
      { error: { code: 'busy', message: "The file couldn't be made right now. Try again later." } }]);
    for (const header of ['content-disposition', 'x-file-size', 'cache-control', 'x-content-type-options']) expect([header, res.headers[header]]).toEqual([header, undefined]);
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
    warn.mockRestore();
  }
  expect(warned).toEqual([[{ pgCode: '', pgMessage: 'ENOENT' }, 'reports export answered busy']]);
  expect(await fs.readdir(s.h.exportDir)).toEqual([]);
});

/** Open work orders added straight to the table, `n` of them. */
async function moreOrders(s: Awaited<ReturnType<typeof setup>>, n: number) {
  await s.h.pool.query(
    `insert into ${qualified(s.o.accountId, s.orders)} (created_by, updated_by, ${quoteIdent(columnName(s.title))}, ${quoteIdent(columnName(s.status))}, ${quoteIdent(columnName(s.cost))})
     select $1, $1, 'Work order ' || i, 'Open', 1 from generate_series(1, $2::int) as i`, [s.o.userId, n]);
}

const BEGIN = 'begin transaction isolation level repeatable read read only';
const BUSY_FILES = { error: { code: 'busy', message: 'Other files are being made right now. Try again in a moment.' } };

/** Holds each file's read at its start, until `release`; `waiting` is how many are held. `restore` puts back what it replaced. */
function holdFiles(s: Awaited<ReturnType<typeof setup>>) {
  const waiting: (() => void)[] = [];
  const watch = watchConnections(s, async (sql) => {
    if (sql === BEGIN) await new Promise<void>((resolve) => { waiting.push(resolve); });
  });
  return { watch, waiting, release: () => { for (const go of waiting.splice(0)) go(); } };
}

test('at most three files are made at once: a fourth is answered busy at once, as JSON, reading nothing; once they end new ones are taken', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const url = `/api/reports/${id}/export?format=csv`;
  const hold = holdFiles(s);
  try {
    const three = [s.call('GET', url), s.call('GET', url), s.call('GET', url)];
    await vi.waitFor(() => expect(hold.waiting.length).toBe(3));
    const sent = hold.watch.sent.length;
    const fourth = await s.call('GET', url);
    expect([fourth.statusCode, fourth.headers['content-type'], fourth.json(), fourth.headers['content-disposition']])
      .toEqual([503, 'application/json; charset=utf-8', BUSY_FILES, undefined]);
    // Nothing was read for it on a connection of its own.
    expect(hold.watch.sent.length).toBe(sent);
    hold.release();
    expect((await Promise.all(three)).map((r) => [r.statusCode, r.body])).toEqual(Array.from({ length: 3 }, () => [200, '﻿Title,Cost\r\nLeak,0.1\r\n']));
    // Each file is removed once it is sent.
    await vi.waitFor(async () => expect(await fs.readdir(s.h.exportDir)).toEqual([]));
    const again = [s.call('GET', url), s.call('GET', url), s.call('GET', url)];
    await vi.waitFor(() => expect(hold.waiting.length).toBe(3));
    hold.release();
    expect((await Promise.all(again)).map((r) => r.statusCode)).toEqual([200, 200, 200]);
  } finally {
    hold.watch.restore();
  }
});

test('a file being sent holds no place: three answers held unread by their readers leave room for a fourth, answered whole; three files being made still refuse a fourth', async () => {
  const s = await setup();
  // 30,000 more open work orders with long titles: a file of about 10 MB, more than a stalled connection's buffers take.
  await s.h.pool.query(
    `insert into ${qualified(s.o.accountId, s.orders)} (created_by, updated_by, ${quoteIdent(columnName(s.title))}, ${quoteIdent(columnName(s.status))})
     select $1, $1, 'Work order ' || i || ' ' || repeat('x', 300), 'Open' from generate_series(1, 30000) as i`, [s.o.userId]);
  const big = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const costed = { match: 'all', conditions: [{ fieldId: s.cost, op: 'gt', value: '0' }] };
  const small = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Costed', filter: costed })).json().id as string;
  await s.h.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = s.h.app.server.address() as { port: number };
  const { connect } = await import('node:net');
  const readers: import('node:net').Socket[] = [];
  try {
    // Three readers that take the answer's first part and then read nothing more, with their connections left open.
    const heads = await Promise.all(Array.from({ length: 3 }, () => new Promise<[string, number]>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      readers.push(socket);
      socket.on('error', reject);
      socket.once('connect', () => {
        socket.write(`GET /api/reports/${big}/export?format=csv HTTP/1.1\r\nHost: localhost\r\nCookie: ${s.o.cookie}\r\n\r\n`);
      });
      socket.once('data', (chunk: Buffer) => {
        socket.pause();
        const lines = chunk.toString('latin1').split('\r\n');
        resolve([lines[0]!, Number(lines.find((l) => l.startsWith('x-file-size: '))?.slice(13))]);
      });
    })));
    expect(heads.map(([status]) => status)).toEqual(['HTTP/1.1 200 OK', 'HTTP/1.1 200 OK', 'HTTP/1.1 200 OK']);
    for (const [, size] of heads) expect(size).toBeGreaterThan(9_000_000);
    const fourth = await s.call('GET', `/api/reports/${small}/export?format=csv`);
    expect([fourth.statusCode, fourth.headers['content-disposition'] !== undefined, fourth.rawPayload.length])
      .toEqual([200, true, Number(fourth.headers['x-file-size'])]);
    expect(fourth.body.split('\r\n').slice(1).sort()).toEqual(['', 'Filter,0.2', 'Leak,0.1']);
    // The three are still being sent: each of their files is still there, not yet read to its end.
    await vi.waitFor(async () => expect(await fs.readdir(s.h.exportDir)).toHaveLength(3));
  } finally {
    for (const socket of readers) socket.destroy();
  }
  await vi.waitFor(async () => expect(await fs.readdir(s.h.exportDir)).toEqual([]));
  // A HEAD request is answered and gives its place back as well.
  const head = await s.h.app.inject({ method: 'HEAD', url: `/api/reports/${small}/export?format=csv`, headers: { cookie: s.o.cookie } });
  expect([head.statusCode, head.body]).toEqual([200, '']);
  const url = `/api/reports/${small}/export?format=csv`;
  const hold = holdFiles(s);
  try {
    const three = [s.call('GET', url), s.call('GET', url), s.call('GET', url)];
    await vi.waitFor(() => expect(hold.waiting.length).toBe(3));
    const fourth = await s.call('GET', url);
    expect([fourth.statusCode, fourth.json(), fourth.headers['content-disposition']]).toEqual([503, BUSY_FILES, undefined]);
    hold.release();
    expect((await Promise.all(three)).map((r) => r.statusCode)).toEqual([200, 200, 200]);
  } finally {
    hold.watch.restore();
  }
  await vi.waitFor(async () => expect(await fs.readdir(s.h.exportDir)).toEqual([]));
});

test('every way an export ends gives its place back: a refused format, a report not found, a failed read of the report, a report that needs changing and a file that cannot be opened', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const url = `/api/reports/${id}/export?format=csv`;
  expect((await s.call('GET', `/api/reports/${id}/export?format=pdf`)).statusCode).toBe(422);
  expect((await s.call('GET', '/api/reports/00000000-0000-4000-8000-000000000000/export?format=csv')).statusCode).toBe(404);
  // The report's own read, after it was found, meets a deadlock.
  const query = s.h.pool.query.bind(s.h.pool) as (...a: unknown[]) => Promise<unknown>;
  let failed = false;
  const read = vi.spyOn(s.h.pool, 'query').mockImplementation((async (...a: unknown[]) => {
    if (!failed && String(a[0]).includes('r.definition')) {
      failed = true;
      throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
    }
    return query(...a);
  }) as never);
  try {
    expect((await s.call('GET', url)).json()).toEqual({ error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } });
  } finally {
    read.mockRestore();
  }
  expect(failed).toBe(true);
  const original = fs.open;
  const open = vi.spyOn(fs, 'open').mockImplementation((async (path: string, ...rest: unknown[]) => {
    if (String(path).includes('shortline-export-')) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    return (original as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.open);
  try {
    expect((await s.call('GET', url)).json()).toEqual({ error: { code: 'busy', message: "The file couldn't be made right now. Try again later." } });
  } finally {
    open.mockRestore();
  }
  const total = (await s.call('POST', `/api/tables/${s.orders}/fields`, { name: 'Twice', type: 'formula', config: { expression: '[Cost] * 2' } })).json().id as string;
  const broken = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Twice', columns: [s.title, total], totals: [{ fieldId: total, fn: 'sum' }] })).json().id as string;
  expect((await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '"x"' } })).statusCode).toBe(200);
  expect((await s.call('GET', `/api/reports/${broken}/export?format=csv`)).statusCode).toBe(422);
  // Every place is free: three files are made at once, and a fourth waits for none of them.
  const hold = holdFiles(s);
  try {
    const three = [s.call('GET', url), s.call('GET', url), s.call('GET', url)];
    await vi.waitFor(() => expect(hold.waiting.length).toBe(3));
    expect((await s.call('GET', url)).json()).toEqual(BUSY_FILES);
    hold.release();
    expect((await Promise.all(three)).map((r) => r.statusCode)).toEqual([200, 200, 200]);
  } finally {
    hold.watch.restore();
  }
});

test('an export abandoned while its file is made stops: no batch after the one being read, its read rolled back, its connection and place given back, nothing left and nothing logged above info; one answered in full is not abandoned', async () => {
  const s = await setup();
  await moreOrders(s, 1200);
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const path = `/api/reports/${id}/export?format=csv`;
  await s.h.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = s.h.app.server.address() as { port: number };
  const info = vi.spyOn(s.h.app.log, 'info');
  const louder = (['warn', 'error', 'fatal'] as const).map((level) => vi.spyOn(s.h.app.log, level));
  const batch = (sql: string) => sql.includes('= any(');
  // The client's side of the request asked for, and every connection the server takes.
  let asking: ReturnType<typeof request> | null = null;
  const sockets: import('node:net').Socket[] = [];
  s.h.app.server.on('connection', (socket) => sockets.push(socket));
  const watch = watchConnections(s, async (sql) => {
    if (!batch(sql) || asking === null) return;
    // As the first batch is read, the person goes away: the connection is closed, as the server sees it, before the
    // batch is answered.
    const going = asking;
    asking = null;
    going.destroy();
    await vi.waitFor(() => expect(sockets.at(-1)!.destroyed).toBe(true));
  });
  try {
    // In full first: every byte, read inside one transaction that is committed.
    const whole = await new Promise<{ status: number | undefined; size: number }>((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', path, headers: { cookie: s.o.cookie } }, (res) => {
        let size = 0;
        res.on('data', (chunk: Buffer) => { size += chunk.length; });
        res.on('end', () => resolve({ status: res.statusCode, size }));
      });
      req.on('error', reject);
      req.end();
    });
    expect(whole.status).toBe(200);
    expect(whole.size).toBeGreaterThan(1200 * 10);
    expect([watch.sent.filter(batch).length, watch.sent.at(-1)]).toEqual([3, 'commit']);
    await vi.waitFor(async () => expect(await fs.readdir(s.h.exportDir)).toEqual([]));
    expect(info.mock.calls.filter((c) => c.includes('reports export abandoned'))).toEqual([]);

    watch.sent.length = 0;
    asking = request({ port, host: '127.0.0.1', path, headers: { cookie: s.o.cookie, connection: 'close' } });
    asking.on('error', () => undefined);
    asking.end();
    await vi.waitFor(() => expect(info.mock.calls.filter((c) => c.includes('reports export abandoned'))).toHaveLength(1));
    expect([watch.sent.filter(batch).length, watch.sent.at(-1)]).toEqual([1, 'rollback']);
  } finally {
    watch.restore();
    info.mockRestore();
    for (const spy of louder) spy.mockRestore();
  }
  expect(s.h.pool.totalCount - s.h.pool.idleCount).toBe(0);
  expect(await fs.readdir(s.h.exportDir)).toEqual([]);
  expect(louder.map((spy) => spy.mock.calls)).toEqual([[], [], []]);
  // Its place was given back: three more are made at once.
  const url = path;
  const hold = holdFiles(s);
  try {
    const three = [s.call('GET', url), s.call('GET', url), s.call('GET', url)];
    await vi.waitFor(() => expect(hold.waiting.length).toBe(3));
    expect((await s.call('GET', url)).json()).toEqual(BUSY_FILES);
    hold.release();
    expect((await Promise.all(three)).map((r) => r.statusCode)).toEqual([200, 200, 200]);
  } finally {
    hold.watch.restore();
  }
});
