import type { ListResult, SummaryResult } from '@tabulary/shared';
import { readFile } from 'node:fs/promises';
import { setMemberRole } from '../src/accounts/people.js';
import { ReadGate } from '../src/records/readGate.js';
import { exportReport } from '../src/reports/export.js';
import { createReport } from '../src/reports/service.js';
import { createRole } from '../src/roles/service.js';
import { buildCrew } from './crew.js';
import { trackHarnesses } from './harness.js';
import { NOW, list, plant, summary } from './reporting.js';

const makeHarness = trackHarnesses();

/** The crew's work orders: four, over two machines and three statuses, and a list and a summary report of them. */
async function setup() {
  const c = await buildCrew(makeHarness);
  const { w } = c;
  const owner = c.as({ cookie: w.cookie });
  const listBody = { name: 'All orders', ...list({ columns: [w.f.title, w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }) };
  const sumBody = { name: 'By status', ...summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] }) };
  const listId = (await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, listBody)).id;
  const sumId = (await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, sumBody)).id;
  const run = async (id: string, query: string, as = owner) => as('GET', `/api/reports/${id}/run?${query}`);
  const titles = (r: ListResult) => r.records.map((x) => x.values[w.f.title]).sort();
  return { c, w, owner, listId, sumId, run, titles };
}
const q = (pairs: [string, string][]) => new URLSearchParams(pairs).toString();

test('each control narrows the rows and the totals, the words say what is on, and a summary follows', async () => {
  const { c, w, listId, sumId, run, titles } = await setup();
  const ok = async (query: string) => {
    const res = await run(listId, query);
    expect(res.statusCode).toBe(200);
    return res.json() as ListResult;
  };
  expect((await ok('')).filtered).toBeUndefined();
  const status = await ok(q([[`f.${w.f.status}`, 'Open']]));
  expect([titles(status), status.total, status.totals[0]!.value, status.filtered]).toEqual([['Hydraulic leak', 'Seat cushion'], 2, '1250.6', 'Filtered: Status is Open']);
  const two = await ok(q([[`f.${w.f.status}`, 'Open'], [`f.${w.f.status}`, 'Done']]));
  expect([two.total, two.filtered]).toEqual([3, 'Filtered: Status is Open or Done']);
  const links = await ok(q([[`f.${w.f.machine}`, w.m.jd.id], [`f.${w.f.machine}`, w.m.kubota.id]]));
  expect([links.total, links.filtered]).toEqual([4, 'Filtered: Equipment is JD 8245R or Kubota M7']);
  const one = await ok(q([[`f.${w.f.machine}`, w.m.kubota.id]]));
  expect([titles(one), one.totals[0]!.value]).toEqual([['Seat cushion', 'Tyres'], '400.1']);
  const person = await ok(q([[`f.${c.assigned}`, c.people.dana.userId]]));
  expect([titles(person), person.filtered]).toEqual([['Seat cushion'], 'Filtered: Assigned To is Dana Reyes']);
  await w.order({ title: 'Paid', done: true });
  expect((await ok(q([[`f.${w.f.done}`, 'yes']]))).total).toBe(1);
  expect((await ok(q([[`f.${w.f.done}`, 'no']]))).total).toBe(4);
  // Dates: both ends, open-ended either way.
  const both = await ok(q([['date', w.f.due], ['from', '2026-12-10'], ['to', '2026-12-12']]));
  expect([titles(both), both.filtered]).toEqual([['Hydraulic leak', 'Seat cushion'], 'Filtered: Due from 10 Dec 2026 to 12 Dec 2026']);
  expect(titles(await ok(q([['date', w.f.due], ['from', '2026-12-12']])))).toEqual(['Replace filter', 'Seat cushion']);
  expect(titles(await ok(q([['date', w.f.due], ['to', '2026-11-30']])))).toEqual(['Tyres']);
  // All of it at once.
  const all = await ok(q([[`f.${w.f.status}`, 'Open'], [`f.${w.f.machine}`, w.m.jd.id], ['date', w.f.due], ['to', '2026-12-31']]));
  expect([titles(all), all.filtered]).toEqual([['Hydraulic leak'], 'Filtered: Due up to 31 Dec 2026; Equipment is JD 8245R; Status is Open']);
  // A summary: groups and grand total follow.
  const s = (await run(sumId, q([[`f.${w.f.machine}`, w.m.kubota.id]]))).json() as SummaryResult;
  expect([s.groups.map((g) => [g.label, g.count, g.values[0]]), s.total.count, s.total.values[0]]).toEqual([[['Open', 1, '0.1'], ['Done', 1, '400']], 2, '400.1']);
  expect(s.filtered).toBe('Filtered: Equipment is Kubota M7');
});

test('they are ANDed with the report\'s own filter, even an any-of one', async () => {
  const { w, run, titles } = await setup();
  const body = { name: 'Open or waiting', ...list({ columns: [w.f.title], filter: { match: 'any', conditions: [
    { fieldId: w.f.status, op: 'is', value: 'Open' }, { fieldId: w.f.status, op: 'is', value: 'Waiting' }] } }) };
  const id = (await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body)).id;
  const r = (await run(id, q([[`f.${w.f.machine}`, w.m.jd.id]]))).json() as ListResult;
  expect(titles(r)).toEqual(['Hydraulic leak', 'Replace filter']);
  const r2 = (await run(id, q([[`f.${w.f.machine}`, w.m.kubota.id]]))).json() as ListResult;
  expect(titles(r2)).toEqual(['Seat cushion']);
});

test('paging counts follow the filter', async () => {
  const { w, listId, run } = await setup();
  await plant(w, 250, (i) => ({ machine: w.m.case.id, status: i % 2 === 0 ? 'Open' : 'Done', due: '2026-12-01', cost: '1' }));
  const p = `${q([[`f.${w.f.machine}`, w.m.case.id], [`f.${w.f.status}`, 'Open']])}&page=2`;
  const r = (await run(listId, p)).json() as ListResult;
  expect([r.total, r.pages, r.page, r.records.length]).toEqual([125, 2, 2, 25]);
});

test('a file and a print read the same filtered records', async () => {
  const { w, listId } = await setup();
  const file = await exportReport(w.h.pool, w.store, w.ctx, listId, 'csv', {
    dir: w.h.exportDir, now: () => NOW,
    filters: { date: null, picks: [{ fieldId: w.f.machine, values: [w.m.kubota.id] }] },
  });
  const text = (await readFile(file.path)).toString('utf8');
  await file.remove();
  expect(text).toContain('Seat cushion');
  expect(text).toContain('Tyres');
  expect(text).not.toContain('Hydraulic leak');
  // Over HTTP the file takes the same names.
  const res = await w.h.app.inject({ method: 'GET', url: `/api/reports/${listId}/export?${q([['format', 'csv'], [`f.${w.f.status}`, 'Done']])}`, headers: { cookie: w.cookie } });
  expect(res.statusCode).toBe(200);
  expect(res.body).toContain('Tyres');
  expect(res.body).not.toContain('Seat cushion');
});

test('a field that is hidden, foreign, missing or not filterable is refused in the same words; bad dates and too many values are refused', async () => {
  const { c, w, listId, run } = await setup();
  const blind = await createRole(w.h.pool, w.ctx, { name: 'Blind', tables: {
    [w.workOrders.id]: { add: false, change: false, delete: false, export: false, records: null, fields: { [w.f.status]: 'hidden' } },
  } }, new ReadGate());
  await setMemberRole(w.h.pool, w.ctx, c.people.nobody.userId, { role: blind.id });
  const as = c.as(c.people.nobody);
  const message = { error: { code: 'invalid', message: "These filters can't be used", fields: { 'filters.0': "Choose a field of this report's table" } } };
  const refused = async (query: string, who = as) => {
    const res = await run(listId, query, who);
    return [res.statusCode, res.json()];
  };
  expect((await run(listId, q([[`f.${w.f.status}`, 'Open']]), c.as({ cookie: w.cookie })) ).statusCode).toBe(200);
  expect(await refused(q([[`f.${w.f.status}`, 'Open']]))).toEqual([422, message]);
  expect(await refused(q([['f.2f0c1d9e-0000-4000-8000-000000000000', 'Open']]))).toEqual([422, message]);
  expect(await refused(q([[`f.${w.f.name}`, 'x']]))).toEqual([422, message]);
  expect(await refused(q([[`f.${w.f.title}`, 'x']]))).toEqual([422, message]);
  const bad = async (query: string) => (await run(listId, query)).json().error.fields as Record<string, string>;
  for (const query of [q([['date', w.f.due], ['from', '2026-02-30']]), q([['date', w.f.due], ['from', '2026-12-05'], ['to', '2026-12-01']]), q([['date', w.f.due], ['to', 'soon']])]) {
    expect(await bad(query)).toEqual({ 'filters.0': 'Enter real dates, the start no later than the end' });
  }
  expect(await bad(q([['from', '2026-12-01']]))).toEqual({ 'filters.0': "Choose a field of this report's table" });
  expect(await bad(q([['date', w.f.title], ['from', '2026-12-01']]))).toEqual({ 'filters.0': "Choose a field of this report's table" });
  const many = Array.from({ length: 51 }, (_, i) => [`f.${w.f.status}`, `v${i}`] as [string, string]);
  expect(await bad(q(many))).toEqual({ 'filters.0': 'Choose up to 50 values for a field' });
  const fields = Array.from({ length: 13 }, (_, i) => [`f.2f0c1d9e-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`, 'x'] as [string, string]);
  expect(await bad(q(fields))).toEqual({ filters: 'Filter by up to 12 fields' });
  expect(await bad(q([[`f.${w.f.done}`, 'maybe']]))).toEqual({ 'filters.0': 'Choose yes or no' });
});
