import type { Condition, LinkRef, ListResult, RecordDto, SortLevel } from '@shortline/shared';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable, setLabelField, updateField } from '../src/schema/service.js';
import { columnName, formulaAlias, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide } from './shop.js';
import { buildWorkshop, list, NOW, plant, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const NEEDS_FIXING = 'This report needs changing before it can run.';
const titlesOf = (r: ListResult, title: string) => r.records.map((x) => x.values[title]);

test('three sort levels, each with blanks last in either direction, then record id', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const [title, status, cost] of [['a', 'Open', '5'], ['b', 'Open', null], ['c', 'Done', '5'], ['d', null, '1'], ['e', 'Open', '5']] as const) {
    await w.order({ title, status, cost, due: '2026-12-01' });
  }
  const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title],
    sort: [{ fieldId: w.f.due, dir: 'asc' }, { fieldId: w.f.cost, dir: 'desc' }, { fieldId: w.f.status, dir: 'asc' }] }), 1);
  expect(titlesOf(r, w.f.title)).toEqual(['c', 'a', 'e', 'd', 'b']);
  const descending = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'desc' }] }), 1);
  expect(titlesOf(descending, w.f.title)).toEqual(['e', 'd', 'c', 'b', 'a']);
  expect([r.groups, r.columns, r.totals]).toEqual([null, [w.f.title], []]);
});

test('250 records page as 100, 100 and 50 in record order with no repeats; a page past the last answers the last; page 0 is refused', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 250, () => ({ machine: w.m.jd.id, status: 'Open', due: '2026-12-01', cost: '0.1' }));
  const body = list({ columns: [w.f.title] });
  const pages = [1, 2, 3].map((n) => w.store.reportPage(w.ctx, w.workOrders, body, n));
  const got = await Promise.all(pages);
  expect(got.map((p) => [p.records.length, p.page, p.pages, p.total, p.pageSize])).toEqual([[100, 1, 3, 250, 100], [100, 2, 3, 250, 100], [50, 3, 3, 250, 100]]);
  const ids = got.flatMap((p) => p.records.map((r) => r.id));
  expect(new Set(ids).size).toBe(250);
  expect(ids).toEqual([...ids].sort((a, b) => Number(a) - Number(b)));
  const past = await w.store.reportPage(w.ctx, w.workOrders, body, 9);
  expect([past.page, past.records.length, past.records[0]!.id]).toEqual([3, 50, ids[200]]);
  await expect(w.store.reportPage(w.ctx, w.workOrders, body, 0)).rejects.toMatchObject({ code: 'invalid', message: 'Choose a page number from 1' });
});

test('no record matches: no records, page 1 of 1, a sum of nothing is 0 and an average of nothing is blank', async () => {
  const w = await buildWorkshop(makeHarness);
  const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }] }), 4);
  expect([r.records, r.total, r.page, r.pages, r.totals.map((t) => t.value)]).toEqual([[], 0, 1, 1, ['0', null]]);
});

test('only the calculated fields the filter, sorts, grouping and totals need are worked out for every record; the rest for the page only', async () => {
  const w = await buildWorkshop(makeHarness);
  const unused = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Unused', type: 'formula', config: { expression: '[Cost] * 3' } })).id;
  await w.reload();
  await w.order({ title: 'Leak', machine: w.m.jd.id, cost: '2' });
  const spy = vi.spyOn(w.h.pool, 'query');
  try {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({ filter: { match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '1' }] },
      columns: [w.f.title, unused] }), 1);
    expect(r.records[0]!.values[unused]).toBe(6);
    const reads = spy.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes(qualified(w.ctx.accountId, w.workOrders.id)));
    expect(reads).toHaveLength(2);
    const [choose, page] = reads as [string, string];
    expect([choose.includes(formulaAlias(w.f.doubled)), choose.includes(formulaAlias(unused)), choose.includes('_label'), choose.includes(' offset ')])
      .toEqual([true, false, false, true]);
    expect([page.includes(formulaAlias(w.f.doubled)), page.includes(formulaAlias(unused)), page.includes('_label'), page.includes('= any(')])
      .toEqual([true, true, true, true]);
  } finally {
    spy.mockRestore();
  }
});

test('a report whose field changed after it was saved does not run, and says which part to fix', async () => {
  const w = await buildWorkshop(makeHarness);
  const body = list({ filter: { match: 'all', conditions: [{ fieldId: w.f.title, op: 'notEmpty', value: null }, { fieldId: w.f.doubled, op: 'gt', value: '1' }] },
    columns: [w.f.title, w.f.doubled], sort: [{ fieldId: w.f.doubled, dir: 'asc' }], totals: [{ fieldId: w.f.doubled, fn: 'sum' }] });
  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '"x" & [Cost]' } });
  await w.reload();
  await expect(w.store.reportPage(w.ctx, w.workOrders, body, 1)).rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING,
    fields: { 'filter.1': 'Choose a condition that fits this field', 'totals.0': 'Only a field that holds numbers can be totalled' } });
  // A field this reader may not see is as good as gone: it cannot be sorted by, and as a shown field it is left out.
  const blind = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: hide([w.f.cost]) }));
  await expect(blind.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.cost, dir: 'asc' }] }), 1))
    .rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING, fields: { 'sort.0': "Records can't be sorted by this field" } });
  expect((await blind.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title, w.f.cost] }), 1)).columns).toEqual([w.f.title]);
});

test('the record filter of the view decision applies to every record a report counts and totals', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Mine', cost: '1' });
  await w.order({ title: 'Theirs', cost: '100' });
  const store = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.title))} = ?`, params: ['Mine'] } } }));
  const r = await store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title, w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }), 1);
  expect([titlesOf(r, w.f.title), r.total, r.totals[0]!.value]).toEqual([['Mine'], 1, '1']);
});

test('a report on a table of another app is not found', async () => {
  const w = await buildWorkshop(makeHarness);
  const other = await buildWorkshop(async () => w.h);
  await expect(w.store.reportPage(w.ctx, other.workOrders, list({ columns: [other.f.title] }), 1)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
});

test('a report too heavy for the statement time limit answers busy with its own message, and the pool reads again afterwards', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 200 }));
  const slow = await createTable(w.h.pool, w.ctx, 'Slow');
  const t = (await addField(w.h.pool, w.ctx, slow.id, { name: 'T', type: 'text' })).id;
  const joined = (await addField(w.h.pool, w.ctx, slow.id, { name: 'S', type: 'formula', config: { expression: Array(250).fill('[T]').join('&') } })).id;
  // Written straight into the table: 20 records of 10,000 characters, each joined to itself 250 times by S.
  await w.h.pool.query(`insert into ${qualified(w.ctx.accountId, slow.id)} (created_by, updated_by, ${quoteIdent(columnName(t))})
    select $1, $1, $2 from generate_series(1, 20)`, [w.ctx.userId, '€'.repeat(10000)]);
  const table = (await getTable(w.h.pool, slow.id))!;
  await expect(w.store.reportPage(w.ctx, table, list({ filter: { match: 'all', conditions: [{ fieldId: joined, op: 'contains', value: 'x' }] }, columns: [t] }), 1))
    .rejects.toMatchObject({ code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  expect((await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title] }), 1)).total).toBe(0);
});

test('a calculated field used by several conditions, a sort and a total is worked out once per record in the statement that chooses', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id, cost: '3' });
  await w.order({ title: 'b', machine: w.m.kubota.id, cost: '7' });
  await w.order({ title: 'c', machine: w.m.case.id, cost: '5' });
  await w.order({ title: 'd', machine: w.m.jd.id, cost: '0.25' });
  await w.order({ title: 'e', cost: '9' });
  const spy = vi.spyOn(w.h.pool, 'query');
  try {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({
      filter: { match: 'all', conditions: [
        { fieldId: w.f.doubled, op: 'gt', value: '1' }, { fieldId: w.f.doubled, op: 'lt', value: '16' },
        { fieldId: w.f.machineMake, op: 'notEmpty', value: null }, { fieldId: w.f.machineMake, op: 'isNot', value: 'case' }] },
      columns: [w.f.title, w.f.doubled], sort: [{ fieldId: w.f.machineMake, dir: 'asc' }, { fieldId: w.f.doubled, dir: 'desc' }],
      totals: [{ fieldId: w.f.doubled, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'max' }] }), 1);
    expect([titlesOf(r, w.f.title), r.total, r.totals.map((t) => t.value)]).toEqual([['a', 'b'], 2, ['20', '14']]);
    const choose = spy.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes(' offset ') && sql.includes(qualified(w.ctx.accountId, w.workOrders.id)))!;
    const count = (marker: string) => choose.split(marker).length - 1;
    // The formula's value is read from its subquery once, and the lookup's subquery over Equipment is written once.
    expect([count(`${quoteIdent(formulaAlias(w.f.doubled))}.v`), count(`${qualified(w.ctx.accountId, w.equipment.id)} as t`)]).toEqual([1, 1]);
  } finally {
    spy.mockRestore();
  }
});

test('paging by a calculated field with many ties never repeats or skips a record, blanks last', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 250, (i) => ({ machine: null, status: null, due: null, cost: i % 7 === 0 ? null : String(i % 3) }));
  for (const dir of ['asc', 'desc'] as const) {
    const body = list({ columns: [w.f.title, w.f.doubled], sort: [{ fieldId: w.f.doubled, dir }] });
    const got = await Promise.all([1, 2, 3].map((n) => w.store.reportPage(w.ctx, w.workOrders, body, n)));
    expect(got.map((p) => p.records.length)).toEqual([100, 100, 50]);
    const records = got.flatMap((p) => p.records);
    expect(new Set(records.map((r) => r.id)).size).toBe(250);
    const key = (v: unknown) => (v === null ? Infinity : (dir === 'asc' ? 1 : -1) * (v as number));
    const expected = [...records].sort((a, b) => key(a.values[w.f.doubled]) - key(b.values[w.f.doubled]) || Number(a.id) - Number(b.id));
    expect(records.map((r) => r.id)).toEqual(expected.map((r) => r.id));
  }
});

test('a record deleted between choosing the page and reading it is left out of the page', async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await w.order({ title: 'a' });
  await w.order({ title: 'b' });
  const query = w.h.pool.query.bind(w.h.pool) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(w.h.pool, 'query').mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]).includes('r.id = any(')) await query(`delete from ${qualified(w.ctx.accountId, w.workOrders.id)} where id = $1`, [a.id]);
    return query(...args);
  }) as never);
  try {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title] }), 1);
    expect([titlesOf(r, w.f.title), r.total]).toEqual([['b'], 2]);
  } finally {
    spy.mockRestore();
  }
});

test('a report cut off by the statement timeout answers busy in its own words and logs as reports', async () => {
  const warned: { details: unknown; message: string }[] = [];
  const w = await buildWorkshop(makeHarness);
  const store = new RecordStore(w.h.pool, (await import('../src/access/authorize.js')).authorize, { log: { warn: (details, message) => { warned.push({ details, message }); } } });
  const query = w.h.pool.query.bind(w.h.pool) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(w.h.pool, 'query').mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]).includes(' offset ')) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    return query(...args);
  }) as never);
  try {
    await expect(store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title] }), 1))
      .rejects.toMatchObject({ code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  } finally {
    spy.mockRestore();
  }
  expect(warned).toEqual([{ details: { pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, message: 'reports answered busy' }]);
});

describe('a condition on a link, whatever names the linked table and whatever the reader may see of it', () => {
  /** The work orders of the filter tests: A and B on the JD, C on the Kubota, D on nothing, E on the Case. */
  async function orders(w: Workshop) {
    await w.order({ title: 'A', machine: w.m.jd.id });
    await w.order({ title: 'B', machine: w.m.jd.id });
    await w.order({ title: 'C', machine: w.m.kubota.id });
    await w.order({ title: 'D' });
    await w.order({ title: 'E', machine: w.m.case.id });
  }
  const run = async (w: Workshop, store: RecordStore, conditions: Condition[], page = 1, sort: SortLevel[] = [{ fieldId: w.f.title, dir: 'asc' }]) => {
    const r = await store.reportPage(w.ctx, w.workOrders, list({ filter: { match: 'all', conditions }, columns: [w.f.title], sort }), page);
    return [titlesOf(r, w.f.title), r.page];
  };
  const jd = (w: Workshop): LinkRef => ({ id: w.m.jd.id, label: null });

  test('the linked table named by a formula holding text', async () => {
    const w = await buildWorkshop(makeHarness);
    const named = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Called', type: 'formula', config: { expression: '[Name] & " (" & [Make] & ")"' } })).id;
    await setLabelField(w.h.pool, w.ctx, w.equipment.id, named);
    await w.reload();
    await orders(w);
    const m = w.f.machine;
    expect(await run(w, w.store, [{ fieldId: m, op: 'is', value: jd(w) }])).toEqual([['A', 'B'], 1]);
    expect(await run(w, w.store, [{ fieldId: m, op: 'isNot', value: jd(w) }])).toEqual([['C', 'D', 'E'], 1]);
    expect(await run(w, w.store, [{ fieldId: m, op: 'empty', value: null }])).toEqual([['D'], 1]);
    expect(await run(w, w.store, [{ fieldId: m, op: 'notEmpty', value: null }])).toEqual([['A', 'B', 'C', 'E'], 1]);
    // A page past the last counts the same records, then answers the last.
    expect(await run(w, w.store, [{ fieldId: m, op: 'is', value: jd(w) }], 5)).toEqual([['A', 'B'], 1]);
    expect(await run(w, w.store, [{ fieldId: m, op: 'empty', value: null }], 5)).toEqual([['D'], 1]);
    // The same link filtered and sorted by: sorted by the linked record's name.
    expect(await run(w, w.store, [{ fieldId: m, op: 'notEmpty', value: null }], 1, [{ fieldId: m, dir: 'asc' }, { fieldId: w.f.title, dir: 'desc' }]))
      .toEqual([['E', 'B', 'A', 'C'], 1]);
    expect(await run(w, w.store, [{ fieldId: w.f.machineMake, op: 'is', value: 'deere' }, { fieldId: m, op: 'notEmpty', value: null }], 3))
      .toEqual([['A', 'B'], 1]);
  });

  test('the linked table under a record filter of the reader\'s view decision', async () => {
    const w = await buildWorkshop(makeHarness);
    await orders(w);
    const store = new RecordStore(w.h.pool, byTable({ [w.equipment.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.make))} <> ?`, params: ['Case'] } } }), { now: () => NOW });
    const m = w.f.machine;
    expect(await run(w, store, [{ fieldId: m, op: 'is', value: jd(w) }])).toEqual([['A', 'B'], 1]);
    expect(await run(w, store, [{ fieldId: m, op: 'isNot', value: jd(w) }])).toEqual([['C', 'D', 'E'], 1]);
    expect(await run(w, store, [{ fieldId: m, op: 'empty', value: null }])).toEqual([['D'], 1]);
    expect(await run(w, store, [{ fieldId: m, op: 'notEmpty', value: null }], 4)).toEqual([['A', 'B', 'C', 'E'], 1]);
    // The Case is not one this reader may see, so it is named by its number, which sorts after the others' names.
    expect(await run(w, store, [{ fieldId: m, op: 'notEmpty', value: null }], 1, [{ fieldId: m, dir: 'asc' }, { fieldId: w.f.title, dir: 'asc' }]))
      .toEqual([['A', 'B', 'C', 'E'], 1]);
    expect(await run(w, store, [{ fieldId: w.f.machineMake, op: 'empty', value: null }, { fieldId: m, op: 'isNot', value: jd(w) }], 2))
      .toEqual([['D', 'E'], 1]);
  });
});

test('reading a page\'s records twice from one start binds only what each read uses', async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await w.order({ title: 'a' });
  const b = await w.order({ title: 'b' });
  const store = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.title))} <> ?`, params: ['z'] } } }));
  const inner = store as unknown as {
    reportStart(ctx: unknown, table: unknown, body: unknown): Promise<unknown>;
    readInOrder(ctx: unknown, table: unknown, start: unknown, ids: string[]): Promise<RecordDto[]>;
  };
  const start = await inner.reportStart(w.ctx, w.workOrders, list({ columns: [w.f.title] }));
  for (const ids of [[b.id, a.id], [a.id, b.id]]) {
    expect((await inner.readInOrder(w.ctx, w.workOrders, start, ids)).map((r) => r.id)).toEqual(ids);
  }
});

test('a page of a chosen size: the first records in the report\'s order, with the whole count and totals; sizes outside 1 to 100 are refused', async () => {
  const w = await buildWorkshop(makeHarness);
  const machines = [w.m.jd.id, w.m.kubota.id];
  await plant(w, 12, (i) => ({ machine: machines[i % 2]!, status: 'Open', due: `2026-12-${String(12 - i).padStart(2, '0')}`, cost: '0.1' }));
  const body = list({ columns: [w.f.title, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'asc' }], totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const first = await w.store.reportPage(w.ctx, w.workOrders, body, 1, 5);
  expect([titlesOf(first, w.f.title), first.total, first.page, first.pages, first.pageSize, first.totals[0]!.value])
    .toEqual([['WO 12', 'WO 11', 'WO 10', 'WO 9', 'WO 8'], 12, 1, 3, 5, '1.2']);
  const rest = [await w.store.reportPage(w.ctx, w.workOrders, body, 2, 5), await w.store.reportPage(w.ctx, w.workOrders, body, 3, 5)];
  expect(rest.map((r) => titlesOf(r, w.f.title))).toEqual([['WO 7', 'WO 6', 'WO 5', 'WO 4', 'WO 3'], ['WO 2', 'WO 1']]);
  // A page past the last is the last page of that size.
  expect((await w.store.reportPage(w.ctx, w.workOrders, body, 9, 5)).page).toBe(3);
  // A group cut by a small page still has its whole count and total.
  const grouped = await w.store.reportPage(w.ctx, w.workOrders, { ...body, groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } }, 1, 5);
  expect(grouped.groups!.map((g) => [g.label, g.count, g.totals[0]!.value, g.size])).toEqual([['JD 8245R', 6, '0.6', 5]]);
  // With no size given a page is the full 100.
  expect((await w.store.reportPage(w.ctx, w.workOrders, body, 1)).pageSize).toBe(100);
  expect([(await w.store.reportPage(w.ctx, w.workOrders, body, 1, 1)).records.length, (await w.store.reportPage(w.ctx, w.workOrders, body, 1, 100)).records.length]).toEqual([1, 12]);
  for (const size of [0, 101, -1, 2.5, Number.NaN]) {
    await expect(w.store.reportPage(w.ctx, w.workOrders, body, 1, size)).rejects.toMatchObject({ code: 'invalid', message: 'Choose a page size from 1 to 100' });
  }
});

test('a text group that ignores capitals keeps one name across the break between two small pages', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const title of ['Corn', 'corn', 'corn', 'Wheat']) await w.order({ title, cost: '1' });
  const body = list({ columns: [w.f.title, w.f.cost], groupBy: { fieldId: w.f.title, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const [one, two] = [await w.store.reportPage(w.ctx, w.workOrders, body, 1, 2), await w.store.reportPage(w.ctx, w.workOrders, body, 2, 2)];
  expect([one.pages, one.groups!.map((g) => [g.label, g.value, g.count, g.continued])]).toEqual([2, [['corn', 'corn', 3, false]]]);
  expect(two.groups!.map((g) => [g.label, g.value, g.count, g.totals[0]!.value, g.continued]))
    .toEqual([['corn', 'corn', 3, '3', true], ['Wheat', 'wheat', 1, '1', false]]);
});
