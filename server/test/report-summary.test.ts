import type { SummaryGroup, SummaryParts, ReportBody } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { addField, updateField } from '../src/schema/service.js';
import { columnName, formulaAlias, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';
import { byTable, hide } from './shop.js';
import { NOW, buildWorkshop, checkBoundValues, list, plant, summary, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const NEEDS_FIXING = 'This report needs changing before it can run.';
const TOO_SLOW = 'This report took too long to run. Narrow its filter and try again.';

async function loads() {
  const s = await buildHauling(makeHarness);
  checkBoundValues(s.h.pool);
  const store = new RecordStore(s.h.pool, authorize, { now: () => NOW });
  const load = (ticket: string, unit: string, date: string, gross: string, tare: string) =>
    store.create(s.ctx, s.loads, { [s.f.ticket]: ticket, [s.f.unit]: unit, [s.f.truck]: s.r.truck1.id, [s.f.date]: date, [s.f.gross]: gross, [s.f.tare]: tare });
  await load('T-1', s.r.north.id, '2026-12-01', '80000.1', '30000');
  await load('T-2', s.r.north.id, '2026-12-01', '79000.2', '30000');
  await load('T-3', s.r.north.id, '2026-12-03', '81000', '30000');
  await load('T-4', s.r.south.id, '2026-12-02', '60000', '29000.5');
  await load('T-5', s.r.south.id, '2026-11-30', '70000', '30000');   // last month: left out
  return { s, store };
}

/** Loads this month by farm unit: the count, the sum of Net weight and its average. */
const thisMonth = (s: Hauling, groups: SummaryParts['groups']): ReportBody & SummaryParts => summary({
  filter: { match: 'all', conditions: [{ fieldId: s.f.date, op: 'is', value: { period: 'thisMonth' } }] },
  groups, values: [{ fieldId: s.f.net, fn: 'sum' }, { fieldId: s.f.net, fn: 'avg' }],
});

const rows = (groups: SummaryGroup[]): unknown[] => groups.map((g) => [g.label, g.count, ...g.values, ...(g.groups ? [rows(g.groups)] : [])]);

test('loads this month by farm unit: each unit with its count, sum and average of Net weight, and a grand total', async () => {
  const { s, store } = await loads();
  const r = await store.summarise(s.ctx, s.loads, thisMonth(s, [{ fieldId: s.f.unit, bucket: null, dir: 'asc' }]));
  expect(rows(r.groups)).toEqual([['North 40', 3, '150000.3', '50000.1'], ['South 80', 1, '30999.5', '30999.5']]);
  expect(r.groups.map((g) => g.value)).toEqual([s.r.north.id, s.r.south.id]);
  expect([r.total, r.truncated]).toEqual([{ count: 4, values: ['180999.8', '45249.95'] }, false]);
});

test('a second grouping by day nests the days under each farm unit, and each unit keeps its own totals', async () => {
  const { s, store } = await loads();
  const r = await store.summarise(s.ctx, s.loads, thisMonth(s, [{ fieldId: s.f.unit, bucket: null, dir: 'asc' }, { fieldId: s.f.date, bucket: 'day', dir: 'desc' }]));
  expect(rows(r.groups)).toEqual([
    ['North 40', 3, '150000.3', '50000.1', [['2026-12-03', 1, '51000', '51000'], ['2026-12-01', 2, '99000.3', '49500.15']]],
    ['South 80', 1, '30999.5', '30999.5', [['2026-12-02', 1, '30999.5', '30999.5']]],
  ]);
  expect(r.total.count).toBe(4);
});

test('groups by month, by yes and no, by choice in the field\'s order, and (empty) last in either direction', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Done', due: '2026-11-03', done: true, cost: '0.1' });
  await w.order({ title: 'b', status: 'Open', due: '2026-12-31', cost: '0.2' });
  await w.order({ title: 'c', status: null, due: null, cost: '0.3' });
  await w.order({ title: 'd', status: 'Waiting', due: '2026-12-01', cost: '0.4' });
  const run = (groups: SummaryParts['groups']) => w.store.summarise(w.ctx, w.workOrders, summary({ groups, values: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  expect(rows((await run([{ fieldId: w.f.due, bucket: 'month', dir: 'asc' }])).groups))
    .toEqual([['November 2026', 1, '0.1'], ['December 2026', 2, '0.6'], ['(empty)', 1, '0.3']]);
  expect(rows((await run([{ fieldId: w.f.due, bucket: 'month', dir: 'desc' }])).groups).map((g) => (g as unknown[])[0]))
    .toEqual(['December 2026', 'November 2026', '(empty)']);
  expect(rows((await run([{ fieldId: w.f.done, bucket: null, dir: 'asc' }])).groups)).toEqual([['No', 3, '0.9'], ['Yes', 1, '0.1']]);
  expect(rows((await run([{ fieldId: w.f.status, bucket: null, dir: 'asc' }])).groups).map((g) => (g as unknown[])[0]))
    .toEqual(['Open', 'Waiting', 'Done', '(empty)']);
  expect(rows((await run([{ fieldId: w.f.doubled, bucket: null, dir: 'desc' }])).groups).map((g) => (g as unknown[])[0]))
    .toEqual(['0.8', '0.6', '0.4', '0.2']);
  expect(rows((await run([{ fieldId: w.f.machineMake, bucket: null, dir: 'asc' }])).groups)).toEqual([['(empty)', 4, '1']]);
  const total = (await run([{ fieldId: w.f.status, bucket: null, dir: 'asc' }])).total;
  expect(total).toEqual({ count: 4, values: ['1'] });
});

test('sums of money with cents and of very large numbers are exact decimal text', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const cost of ['0.1', '0.2', '999999999999999.999999', '999999999999999.999999']) await w.order({ title: 'x', cost });
  const r = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }, { fieldId: w.f.cost, fn: 'min' }, { fieldId: w.f.cost, fn: 'max' }] }));
  expect(r.total.values).toEqual(['2000000000000000.299998', '500000000000000.075', '0.1', '999999999999999.999999']);
});

test('at most 1,000 groups come back, the rest said to be left out; the totals still count every record', async () => {
  const w = await buildWorkshop(makeHarness);
  const col = (id: string) => quoteIdent(columnName(id));
  await w.h.pool.query(`insert into ${qualified(w.ctx.accountId, w.workOrders.id)} (created_by, updated_by, ${col(w.f.title)}, ${col(w.f.cost)})
    select $1, $1, 'WO ' || lpad(i::text, 4, '0'), 1 from generate_series(1, 1001) as i`, [w.ctx.userId]);
  const r = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  expect([r.groups.length, r.groups.at(-1)!.label, r.truncated, r.total]).toEqual([1000, 'WO 1000', true, { count: 1001, values: ['1001'] }]);
  await w.h.pool.query(`delete from ${qualified(w.ctx.accountId, w.workOrders.id)} where ${col(w.f.title)} = 'WO 1001'`);
  const exactly = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }] }));
  expect([exactly.groups.length, exactly.truncated]).toEqual([1000, false]);
});

test('no record matches: no groups, a count of 0', async () => {
  const { s, store } = await loads();
  const r = await store.summarise(s.ctx, s.loads, { ...thisMonth(s, [{ fieldId: s.f.unit, bucket: null, dir: 'asc' }]),
    filter: { match: 'all', conditions: [{ fieldId: s.f.date, op: 'is', value: { period: 'lastYear' } }] } });
  expect([r.groups, r.total, r.truncated]).toEqual([[], { count: 0, values: ['0', null] }, false]);
});

test('a summary of a table of another app is not found', async () => {
  const w = await buildWorkshop(makeHarness);
  const other = await buildWorkshop(async () => w.h);
  await expect(w.store.summarise(w.ctx, other.workOrders, summary({ groups: [{ fieldId: other.f.status, bucket: null, dir: 'asc' }] })))
    .rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
});

test('50,000 work orders: the first page, the deepest page and a two-level summary each answer inside the statement time limit', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 15_000 }));
  const machines = [w.m.jd.id, w.m.kubota.id, w.m.case.id, null];
  await plant(w, 50_000, (i) => ({ machine: machines[i % 4]!, status: ['Open', 'Waiting', 'Done', null][i % 7 % 4]!,
    due: `2026-${String(1 + (Math.floor(i / 4) % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, cost: `${i % 1000}.25` }));
  const body = list({ filter: { match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '10' }] },
    columns: [w.f.title, w.f.cost, w.f.doubled, w.f.machineMake], sort: [{ fieldId: w.f.due, dir: 'asc' }, { fieldId: w.f.doubled, dir: 'desc' }],
    groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'avg' }] });
  const timed = async <T>(run: () => Promise<T>) => {
    const at = performance.now();
    const value = await run();
    return { value, ms: performance.now() - at };
  };
  // Each read must answer: a statement past the 15 s limit would be refused as `busy` and fail the test here.
  const first = await timed(() => w.store.reportPage(w.ctx, w.workOrders, body, 1));
  const deepest = await timed(() => w.store.reportPage(w.ctx, w.workOrders, body, first.value.pages));
  const summed = await timed(() => w.store.summarise(w.ctx, w.workOrders, summary({ filter: body.filter,
    groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }, { fieldId: w.f.due, bucket: 'month', dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'avg' }] })));
  console.log(`50,000 records: page 1 ${first.ms.toFixed(0)} ms, page ${first.value.pages} ${deepest.ms.toFixed(0)} ms, summary ${summed.ms.toFixed(0)} ms`);
  expect([deepest.value.page, deepest.value.records.length > 0]).toEqual([first.value.pages, true]);
  expect(summed.value.groups.map((g) => g.groups!.length)).toEqual([12, 12, 12, 12]);
  expect(summed.value.total.count).toBe(first.value.total);
}, 120_000);

describe('two levels and (empty)', () => {
  /** Six work orders by status and machine, each cost a power of two so every sum names its records. */
  async function sixOrders(w: Workshop) {
    await w.order({ title: 'a', status: 'Open', machine: w.m.jd.id, cost: '1' });
    await w.order({ title: 'b', status: 'Open', cost: '2' });
    await w.order({ title: 'c', machine: w.m.jd.id, cost: '4' });
    await w.order({ title: 'd', cost: '8' });
    await w.order({ title: 'e', machine: w.m.kubota.id, cost: '16' });
    await w.order({ title: 'f', status: 'Done', machine: w.m.kubota.id, cost: '32' });
  }
  const byStatusThenMachine = (w: Workshop, first: 'asc' | 'desc', second: 'asc' | 'desc') => summary({
    groups: [{ fieldId: w.f.status, bucket: null, dir: first }, { fieldId: w.f.machine, bucket: null, dir: second }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }] });

  test('an (empty) first-level group has its own second-level groups, an (empty) second-level group sits under a named one, and none is taken for a subtotal', async () => {
    const w = await buildWorkshop(makeHarness);
    await sixOrders(w);
    const r = await w.store.summarise(w.ctx, w.workOrders, byStatusThenMachine(w, 'asc', 'desc'));
    expect(rows(r.groups)).toEqual([
      ['Open', 2, '3', [['JD 8245R', 1, '1'], ['(empty)', 1, '2']]],
      ['Done', 1, '32', [['Kubota M7', 1, '32']]],
      ['(empty)', 3, '28', [['Kubota M7', 1, '16'], ['JD 8245R', 1, '4'], ['(empty)', 1, '8']]],
    ]);
    expect(r.groups.map((g) => [g.value, g.groups!.map((x) => x.value)])).toEqual([
      ['Open', [w.m.jd.id, null]], ['Done', [w.m.kubota.id]], [null, [w.m.kubota.id, w.m.jd.id, null]]]);
    expect([r.total, r.truncated]).toEqual([{ count: 6, values: ['63'] }, false]);
    const desc = await w.store.summarise(w.ctx, w.workOrders, byStatusThenMachine(w, 'desc', 'asc'));
    expect(rows(desc.groups)).toEqual([
      ['Done', 1, '32', [['Kubota M7', 1, '32']]],
      ['Open', 2, '3', [['JD 8245R', 1, '1'], ['(empty)', 1, '2']]],
      ['(empty)', 3, '28', [['JD 8245R', 1, '4'], ['Kubota M7', 1, '16'], ['(empty)', 1, '8']]],
    ]);
  });

  test('links by record name, two records of one name two groups; a group with nothing to total sums to 0 and has no average, smallest or largest', async () => {
    const w = await buildWorkshop(makeHarness);
    const twin = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'JD 8245R', [w.f.make]: 'Deere' });
    await w.order({ title: 'a', machine: w.m.jd.id, cost: '1' });
    await w.order({ title: 'b', machine: twin.id });
    await w.order({ title: 'c', machine: w.m.case.id, cost: '1' });
    await w.order({ title: 'd', machine: w.m.case.id, cost: '1' });
    await w.order({ title: 'e', machine: w.m.case.id, cost: '2' });
    await w.order({ title: 'f', cost: '0.00005' });
    const r = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }],
      values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }, { fieldId: w.f.cost, fn: 'min' }, { fieldId: w.f.cost, fn: 'max' }] }));
    expect(r.groups.map((g) => [g.label, g.value, g.count, ...g.values])).toEqual([
      ['Case 340', w.m.case.id, 3, '4', '1.3333', '1', '2'],
      ['JD 8245R', w.m.jd.id, 1, '1', '1', '1', '1'],
      ['JD 8245R', twin.id, 1, '0', null, null, null],
      ['(empty)', null, 1, '0.00005', '0.0001', '0.00005', '0.00005'],
    ]);
    expect(r.total).toEqual({ count: 6, values: ['5.00005', '1', '0.00005', '2'] });
  });

  test('the same date by month and then by day nests the days in their months; the same grouping twice does not break', async () => {
    const w = await buildWorkshop(makeHarness);
    for (const [due, cost] of [['2026-11-20', '1'], ['2026-12-01', '2'], ['2026-11-03', '4'], ['2026-12-01', '8'], [null, '16']] as const) {
      await w.order({ title: 'x', due, cost });
    }
    const run = (groups: SummaryParts['groups']) => w.store.summarise(w.ctx, w.workOrders, summary({ groups, values: [{ fieldId: w.f.cost, fn: 'sum' }] }));
    expect(rows((await run([{ fieldId: w.f.due, bucket: 'month', dir: 'desc' }, { fieldId: w.f.due, bucket: 'day', dir: 'asc' }])).groups)).toEqual([
      ['December 2026', 2, '10', [['2026-12-01', 2, '10']]],
      ['November 2026', 2, '5', [['2026-11-03', 1, '4'], ['2026-11-20', 1, '1']]],
      ['(empty)', 1, '16', [['(empty)', 1, '16']]],
    ]);
    expect(rows((await run([{ fieldId: w.f.due, bucket: 'month', dir: 'asc' }, { fieldId: w.f.due, bucket: 'month', dir: 'asc' }])).groups)).toEqual([
      ['November 2026', 2, '5', [['November 2026', 2, '5']]],
      ['December 2026', 2, '10', [['December 2026', 2, '10']]],
      ['(empty)', 1, '16', [['(empty)', 1, '16']]],
    ]);
    expect(rows((await run([{ fieldId: w.f.status, bucket: null, dir: 'asc' }, { fieldId: w.f.status, bucket: null, dir: 'desc' }])).groups))
      .toEqual([['(empty)', 5, '31', [['(empty)', 5, '31']]]]);
  });

  test('the same field grouped at both levels, for every kind of key, nests each group under itself alone, in either direction', async () => {
    const w = await buildWorkshop(makeHarness);
    await w.order({ title: 'a', machine: w.m.jd.id, status: 'Open', cost: '1', due: '2026-11-03', done: true });
    await w.order({ title: 'b', machine: w.m.kubota.id, status: 'Done', cost: '2', due: '2026-12-01' });
    await w.order({ title: 'a', machine: w.m.jd.id, status: 'Open', cost: '1', due: '2026-11-20' });
    await w.order({ title: 'c' });
    await w.order({ title: 'b', machine: w.m.kubota.id, status: 'Done', cost: '2', due: '2026-12-05' });
    const kinds = [['link', w.f.machine, null], ['text', w.f.title, null], ['choice', w.f.status, null], ['number', w.f.cost, null],
      ['date', w.f.due, 'month'], ['checkbox', w.f.done, null], ['lookup', w.f.machineMake, null], ['formula', w.f.doubled, null]] as const;
    for (const [kind, fieldId, bucket] of kinds) {
      for (const second of ['asc', 'desc'] as const) {
        const one = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId, bucket, dir: 'asc' }] }));
        const two = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId, bucket, dir: 'asc' }, { fieldId, bucket, dir: second }] }));
        const self = (g: SummaryGroup) => [g.label, g.value, g.count];
        expect.soft([kind, second, two.groups.map((g) => [...self(g), g.groups!.map(self)])])
          .toEqual([kind, second, one.groups.map((g) => [...self(g), [self(g)]])]);
        expect(one.groups.length).toBeGreaterThan(1);
      }
    }
  });

  test('1,000 group rows of both levels together: ten groups of 99 all come back; one more of either level is left out and said to be', async () => {
    const w = await buildWorkshop(makeHarness);
    const t = qualified(w.ctx.accountId, w.workOrders.id);
    const col = (id: string) => quoteIdent(columnName(id));
    await w.h.pool.query(`insert into ${t} (created_by, updated_by, ${col(w.f.title)}, ${col(w.f.cost)})
      select $1, $1, 'G' || lpad(((i - 1) / 99)::text, 2, '0'), (i - 1) % 99 + 1 from generate_series(1, 990) as i`, [w.ctx.userId]);
    const body = summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }, { fieldId: w.f.cost, bucket: null, dir: 'asc' }],
      values: [{ fieldId: w.f.cost, fn: 'sum' }] });
    const shape = (groups: SummaryGroup[]) => groups.map((g) => [g.label, g.count, g.values[0], g.groups!.length, g.groups!.at(-1)!.label]);
    const ten = Array.from({ length: 10 }, (_, n) => [`G0${n}`, 99, '4950', 99, '99']);
    const exactly = await w.store.summarise(w.ctx, w.workOrders, body);
    expect([shape(exactly.groups), exactly.truncated, exactly.total]).toEqual([ten, false, { count: 990, values: ['49500'] }]);
    // A 100th second-level group in the last first-level group: the 1,001st row. The group keeps its whole count and sum.
    await w.h.pool.query(`insert into ${t} (created_by, updated_by, ${col(w.f.title)}, ${col(w.f.cost)}) values ($1, $1, 'G09', 100)`, [w.ctx.userId]);
    const deeper = await w.store.summarise(w.ctx, w.workOrders, body);
    expect([shape(deeper.groups), deeper.truncated, deeper.total])
      .toEqual([[...ten.slice(0, 9), ['G09', 100, '5050', 99, '99']], true, { count: 991, values: ['49600'] }]);
    // An eleventh first-level group instead: its row is the 1,001st, so it is left out whole.
    await w.h.pool.query(`update ${t} set ${col(w.f.title)} = 'G10', ${col(w.f.cost)} = 1 where ${col(w.f.cost)} = 100`);
    const wider = await w.store.summarise(w.ctx, w.workOrders, body);
    expect([shape(wider.groups), wider.truncated, wider.total]).toEqual([ten, true, { count: 991, values: ['49501'] }]);
    // In the other direction the eleventh comes first: G10 and its one, G09 to G01 with 99 each (902 rows), then G00 with
    // the 97 that fit, its count and sum still its whole group's.
    const reversed = await w.store.summarise(w.ctx, w.workOrders, { ...body, groups: [{ ...body.groups[0]!, dir: 'desc' }, body.groups[1]!] });
    const last = reversed.groups.at(-1)!;
    expect([reversed.groups.length, reversed.groups[0]!.label, reversed.groups[0]!.groups!.length, last.label, last.count, last.values[0],
      last.groups!.length, last.groups!.at(-1)!.label, reversed.truncated]).toEqual([11, 'G10', 1, 'G00', 99, '4950', 97, '97', true]);
  });
});

test('the record filter of the view decision applies to every record a summary counts and totals', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Mine', status: 'Open', cost: '1' });
  await w.order({ title: 'Theirs', status: 'Open', cost: '100' });
  await w.order({ title: 'Theirs', status: 'Done', cost: '100' });
  const store = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.title))} = ?`, params: ['Mine'] } } }), { now: () => NOW });
  const r = await store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  expect([rows(r.groups), r.total]).toEqual([[['Open', 1, '1']], { count: 1, values: ['1'] }]);
});

test('a summary whose field changed after it was saved does not run, and says which part to fix', async () => {
  const w = await buildWorkshop(makeHarness);
  const body = summary({ filter: { match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '1' }] },
    groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'sum' }] });
  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '"x" & [Cost]' } });
  await w.reload();
  await expect(w.store.summarise(w.ctx, w.workOrders, body)).rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING,
    fields: { 'filter.0': 'Choose a condition that fits this field', 'values.1': 'Only a field that holds numbers can be totalled' } });
  // A field this reader may not see is as good as gone.
  const blind = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: hide([w.f.status]) }), { now: () => NOW });
  await expect(blind.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }, { fieldId: w.f.status, bucket: null, dir: 'asc' }] })))
    .rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING, fields: { 'groups.1': "Records can't be grouped by this field" } });
  // A list is not a summary.
  await expect(w.store.summarise(w.ctx, w.workOrders, list({ columns: [w.f.title] }) as never))
    .rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING, fields: { kind: 'Choose a list or a summary' } });
});

test('a calculated field that is a condition, a value and both groupings is worked out once in the one statement a summary sends', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id, cost: '3' });
  await w.order({ title: 'b', machine: w.m.kubota.id, cost: '7' });
  await w.order({ title: 'c', machine: w.m.jd.id, cost: '3' });
  await w.order({ title: 'd', machine: w.m.case.id, cost: '0.75' });
  const table = qualified(w.ctx.accountId, w.workOrders.id);
  const connect = vi.spyOn(w.h.pool, 'connect');
  const spy = vi.spyOn(w.h.pool, 'query');
  try {
    const r = await w.store.summarise(w.ctx, w.workOrders, summary({
      filter: { match: 'all', conditions: [
        { fieldId: w.f.doubled, op: 'gt', value: '1' }, { fieldId: w.f.doubled, op: 'lt', value: '16' },
        { fieldId: w.f.machineMake, op: 'notEmpty', value: null }, { fieldId: w.f.machineMake, op: 'isNot', value: 'kubota' }] },
      groups: [{ fieldId: w.f.machineMake, bucket: null, dir: 'desc' }, { fieldId: w.f.doubled, bucket: null, dir: 'desc' }],
      values: [{ fieldId: w.f.doubled, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'max' }] }));
    expect(rows(r.groups)).toEqual([['Deere', 2, '12', '6', [['6', 2, '12', '6']]], ['Case', 1, '1.5', '1.5', [['1.5', 1, '1.5', '1.5']]]]);
    expect(r.total).toEqual({ count: 3, values: ['13.5', '6'] });
    const sent = spy.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes(table));
    expect(sent).toHaveLength(1);
    const count = (marker: string) => sent[0]!.split(marker).length - 1;
    expect([count(`${quoteIdent(formulaAlias(w.f.doubled))}.v`), count(`${qualified(w.ctx.accountId, w.equipment.id)} as t`)]).toEqual([1, 1]);
    // `pool.query` takes a connection for each statement and gives it back; nothing else takes one.
    expect(connect.mock.calls.length).toBe(spy.mock.calls.length);
  } finally {
    spy.mockRestore();
    connect.mockRestore();
  }
});

test('a table with no records at all: a grand total of 0 and no groups', async () => {
  const w = await buildWorkshop(makeHarness);
  const r = await w.store.summarise(w.ctx, w.workOrders, summary({
    groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }, { fieldId: w.f.machine, bucket: null, dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'max' }] }));
  expect([r.kind, r.groups, r.total, r.truncated]).toEqual(['summary', [], { count: 0, values: ['0', null] }, false]);
});

describe('grouped by lookups and rollups whose statements bind values', () => {
  test('a lookup of a formula holding text, as both groupings and as a condition', async () => {
    const w = await buildWorkshop(makeHarness);
    const called = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Called', type: 'formula', config: { expression: '[Name] & " (" & [Make] & ")"' } })).id;
    const machineCalled = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Machine called', type: 'lookup', config: { linkFieldId: w.f.machine, targetFieldId: called } })).id;
    await w.reload();
    await w.order({ title: 'a', status: 'Open', machine: w.m.jd.id });
    await w.order({ title: 'b', machine: w.m.kubota.id });
    await w.order({ title: 'c', status: 'Open', machine: w.m.jd.id });
    await w.order({ title: 'd' });
    const groups = [{ fieldId: machineCalled, bucket: null, dir: 'asc' as const }, { fieldId: w.f.status, bucket: null, dir: 'asc' as const }];
    expect(rows((await w.store.summarise(w.ctx, w.workOrders, summary({ groups }))).groups)).toEqual([
      ['JD 8245R (Deere)', 2, [['Open', 2]]], ['Kubota M7 (Kubota)', 1, [['(empty)', 1]]], ['(empty)', 1, [['(empty)', 1]]]]);
    const used = summary({ filter: { match: 'all', conditions: [{ fieldId: machineCalled, op: 'contains', value: ' (' }] }, groups: [groups[0]!, { ...groups[0]!, dir: 'desc' }] });
    expect(rows((await w.store.summarise(w.ctx, w.workOrders, used)).groups)).toEqual([
      ['JD 8245R (Deere)', 2, [['JD 8245R (Deere)', 2]]], ['Kubota M7 (Kubota)', 1, [['Kubota M7 (Kubota)', 1]]]]);
  });

  test('a rollup over a table under a record filter, as the grouping and as a value', async () => {
    const w = await buildWorkshop(makeHarness);
    const spent = (await addField(w.h.pool, w.ctx, w.equipment.id, {
      name: 'Spent', type: 'rollup', config: { childTableId: w.workOrders.id, linkFieldId: w.f.machine, fn: 'sum', targetFieldId: w.f.cost } })).id;
    await w.reload();
    await w.order({ title: 'a', machine: w.m.jd.id, cost: '1.5' });
    await w.order({ title: 'hidden', machine: w.m.jd.id, cost: '100' });
    await w.order({ title: 'b', machine: w.m.kubota.id, cost: '1.50' });
    await w.order({ title: 'hidden', machine: w.m.case.id, cost: '7' });
    const store = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.title))} <> ?`, params: ['hidden'] } } }), { now: () => NOW });
    const r = await store.summarise(w.ctx, w.equipment, summary({
      groups: [{ fieldId: spent, bucket: null, dir: 'desc' }, { fieldId: w.f.name, bucket: null, dir: 'asc' }], values: [{ fieldId: spent, fn: 'sum' }] }));
    expect(rows(r.groups)).toEqual([['1.5', 2, '3', [['JD 8245R', 1, '1.5'], ['Kubota M7', 1, '1.5']]], ['0', 1, '0', [['Case 340', 1, '0']]]]);
    expect(r.total).toEqual({ count: 3, values: ['3'] });
  });
});

test('a summary cut off by the statement timeout answers busy in its own words and logs as reports', async () => {
  const warned: { details: unknown; message: string }[] = [];
  const w = await buildWorkshop(makeHarness);
  const store = new RecordStore(w.h.pool, authorize, { log: { warn: (details, message) => { warned.push({ details, message }); } } });
  const query = w.h.pool.query.bind(w.h.pool) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(w.h.pool, 'query').mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]).includes('group by rollup')) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    return query(...args);
  }) as never);
  try {
    await expect(store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }] })))
      .rejects.toMatchObject({ code: 'busy', message: TOO_SLOW });
  } finally {
    spy.mockRestore();
  }
  expect(warned).toEqual([{ details: { pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, message: 'reports answered busy' }]);
});
