import type { ListParts, ListResult, ReportBody } from '@shortline/shared';
import { RecordStore } from '../src/records/store.js';
import { addField, setLabelField, updateField } from '../src/schema/service.js';
import { SPACE } from '../src/records/filterSql.js';
import { columnName, formulaAlias, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable } from './shop.js';
import { buildWorkshop, checkStatement, list, NOW, plant, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** Open work orders by machine: Status is not Done, grouped by Equipment, sorted by Due, Cost totalled. */
const openByMachine = (w: Workshop, extra: ReportBody['filter']['conditions'] = []) => list({
  filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'isNot', value: 'Done' }, ...extra] },
  columns: [w.f.title, w.f.due, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'asc' }],
  groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }],
});

const heads = (r: ListResult) => r.groups!.map((g) => [g.label, g.count, g.totals.map((t) => t.value), g.start, g.size, g.continued]);
const titlesOf = (w: Workshop, r: ListResult) => r.records.map((x) => x.values[w.f.title]);

test('open work orders by machine: each machine a group with its count and totals, (empty) last, and the whole report totalled', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.kubota.id, status: 'Open', due: '2026-12-10', cost: '0.1' });
  await w.order({ title: 'Filter', machine: w.m.jd.id, status: 'Open', due: '2026-12-02', cost: '0.2' });
  await w.order({ title: 'Belt', machine: w.m.jd.id, status: 'Waiting', due: '2026-11-20', cost: '1250.50' });
  await w.order({ title: 'Tyres', machine: w.m.jd.id, status: 'Done', due: '2026-11-01', cost: '400' });
  await w.order({ title: 'Seat', status: 'Open', due: '2026-12-01', cost: null });
  const r = await w.store.reportPage(w.ctx, w.workOrders, openByMachine(w), 1);
  expect(r.columns).toEqual([w.f.title, w.f.due, w.f.cost]);
  expect(titlesOf(w, r)).toEqual(['Belt', 'Filter', 'Leak', 'Seat']);
  expect(heads(r)).toEqual([
    ['JD 8245R', 2, ['1250.7', '625.35'], 0, 2, false],
    ['Kubota M7', 1, ['0.1', '0.1'], 2, 1, false],
    ['(empty)', 1, ['0', null], 3, 1, false]]);
  expect(r.groups!.map((g) => g.value)).toEqual([w.m.jd.id, w.m.kubota.id, null]);
  expect([r.total, r.page, r.pages]).toEqual([4, 1, 1]);
  expect(r.totals).toEqual([{ fieldId: w.f.cost, fn: 'sum', value: '1250.8' }, { fieldId: w.f.cost, fn: 'avg', value: '416.9333' }]);
  // Overdue work orders: a second condition, Due is on or before today (2026-12-08).
  const overdue = await w.store.reportPage(w.ctx, w.workOrders, openByMachine(w, [{ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } }]), 1);
  expect([titlesOf(w, overdue), heads(overdue).map((g) => g[0])]).toEqual([['Belt', 'Filter', 'Seat'], ['JD 8245R', '(empty)']]);
});

test("groups by choice in the field's order, by date bucket and by yes and no, each in its own direction with (empty) last", async () => {
  const w = await buildWorkshop(makeHarness);
  for (const [title, status, due, done] of [['a', 'Open', '2026-12-01', false], ['b', 'Waiting', '2026-11-30', true], ['c', 'Done', null, false], ['d', null, '2026-12-31', false]] as const) {
    await w.order({ title, status, due, done });
  }
  const groupsBy = async (groupBy: ListParts['groupBy']) =>
    heads(await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'asc' }], groupBy }), 1))
      .map((g) => [g[0], g[1]]);
  expect(await groupsBy({ fieldId: w.f.status, bucket: null, dir: 'desc' })).toEqual([['Done', 1], ['Waiting', 1], ['Open', 1], ['(empty)', 1]]);
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'month', dir: 'asc' })).toEqual([['November 2026', 1], ['December 2026', 2], ['(empty)', 1]]);
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'week', dir: 'desc' })).toEqual([['Week of 2026-12-27', 1], ['Week of 2026-11-29', 2], ['(empty)', 1]]);
  expect(await groupsBy({ fieldId: w.f.done, bucket: null, dir: 'asc' })).toEqual([['No', 3], ['Yes', 1]]);
});

test('250 records grouped: a group across two pages keeps its whole count and totals on each, and says it continues', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 250, (i) => ({ machine: i < 150 ? w.m.jd.id : w.m.kubota.id, status: 'Open', due: '2026-12-01', cost: '0.1' }));
  const body = list({ columns: [w.f.title, w.f.cost], groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const pages = await Promise.all([1, 2, 3].map((n) => w.store.reportPage(w.ctx, w.workOrders, body, n)));
  expect(new Set(pages.flatMap((p) => p.records.map((r) => r.id))).size).toBe(250);
  expect(pages.map(heads)).toEqual([
    [['JD 8245R', 150, ['15'], 0, 100, false]],
    [['JD 8245R', 150, ['15'], 0, 50, true], ['Kubota M7', 100, ['10'], 50, 50, false]],
    [['Kubota M7', 100, ['10'], 0, 50, true]]]);
  expect(pages.map((p) => p.totals[0]!.value)).toEqual(['25', '25', '25']);
});

test('a page that begins exactly at a group\'s first record does not say it continues; groups and sorts page with no repeats or gaps', async () => {
  const w = await buildWorkshop(makeHarness);
  // 100 on the JD, then 50 on the Kubota with costs that tie, sorted by cost descending within each machine.
  await plant(w, 150, (i) => ({ machine: i < 100 ? w.m.jd.id : w.m.kubota.id, status: 'Open', due: null, cost: String(i % 4) }));
  const body = list({ columns: [w.f.title], groupBy: { fieldId: w.f.machine, bucket: null, dir: 'desc' }, sort: [{ fieldId: w.f.cost, dir: 'desc' }] });
  const pages = await Promise.all([1, 2].map((n) => w.store.reportPage(w.ctx, w.workOrders, body, n)));
  expect(pages.map(heads)).toEqual([[['Kubota M7', 50, [], 0, 50, false], ['JD 8245R', 100, [], 50, 50, false]], [['JD 8245R', 100, [], 0, 50, true]]]);
  const ids = pages.flatMap((p) => p.records.map((r) => r.id));
  expect(new Set(ids).size).toBe(150);
  // Within each machine: cost descending, then record id.
  const costs = pages.flatMap((p) => p.records.map((r) => [r.values[w.f.machine] && (r.values[w.f.machine] as { id: string }).id, r.values[w.f.cost], Number(r.id)]));
  const sorted = [...costs].sort((x, y) => (x[0] === y[0] ? 0 : x[0] === w.m.kubota.id ? -1 : 1) || (y[1] as number) - (x[1] as number) || (x[2] as number) - (y[2] as number));
  expect(costs).toEqual(sorted);
  const start = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } }), 2);
  expect(heads(start)).toEqual([['Kubota M7', 50, [], 0, 50, false]]);
});

test('text by its exact value with only spaces as empty; numbers by exact value; a removed choice after the current ones in either direction', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'y', status: 'Waiting', cost: '1.0' });
  await w.order({ title: '  ', status: 'Open', cost: '1' });
  await w.order({ title: 'x', status: 'Done', cost: '2.50' });
  await w.order({ title: 'y', status: null, cost: null });
  await w.order({ title: null, status: 'Open', cost: '-0.000001' });
  await updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Done'] });
  await w.reload();
  const groupsBy = async (fieldId: string, dir: 'asc' | 'desc') => {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy: { fieldId, bucket: null, dir } }), 1);
    return r.groups!.map((g) => [g.label, g.value, g.count]);
  };
  expect(await groupsBy(w.f.title, 'asc')).toEqual([['x', 'x', 1], ['y', 'y', 2], ['(empty)', null, 2]]);
  // 1.0 and 1 are one group, named 1.
  expect(await groupsBy(w.f.cost, 'asc')).toEqual([['-0.000001', '-0.000001', 1], ['1', '1', 2], ['2.5', '2.5', 1], ['(empty)', null, 1]]);
  expect(await groupsBy(w.f.cost, 'desc')).toEqual([['2.5', '2.5', 1], ['1', '1', 2], ['-0.000001', '-0.000001', 1], ['(empty)', null, 1]]);
  // Waiting is no longer a choice but records still hold it: after Open and Done, before (empty), either way.
  expect(await groupsBy(w.f.status, 'asc')).toEqual([['Open', 'Open', 2], ['Done', 'Done', 1], ['Waiting', 'Waiting', 1], ['(empty)', null, 1]]);
  expect(await groupsBy(w.f.status, 'desc')).toEqual([['Done', 'Done', 1], ['Open', 'Open', 2], ['Waiting', 'Waiting', 1], ['(empty)', null, 1]]);
  // A page past the last counts the same records, the choices' order bound with them, then answers the last.
  const past = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy: { fieldId: w.f.status, bucket: null, dir: 'asc' } }), 5);
  expect([past.page, past.groups!.map((g) => g.label)]).toEqual([1, ['Open', 'Done', 'Waiting', '(empty)']]);
});

test('dates by day, quarter and year, a stored date outside years 1 to 9999 as empty; lookups and formulas by their result', async () => {
  const w = await buildWorkshop(makeHarness);
  const owned = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Owned', type: 'checkbox' })).id;
  const ownedHere = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Owned', type: 'lookup', config: { linkFieldId: w.f.machine, targetFieldId: owned } })).id;
  await w.reload();
  await w.store.update(w.ctx, w.equipment, w.m.jd.id, w.m.jd.version, { [owned]: true });
  await w.order({ title: 'a', machine: w.m.jd.id, due: '2026-03-31', cost: '2' });
  await w.order({ title: 'b', machine: w.m.kubota.id, due: '2026-04-01', cost: '1' });
  await w.order({ title: 'c', machine: w.m.jd.id, due: '2026-04-01', cost: '1.00' });
  await w.order({ title: 'd', due: '2027-01-01' });
  const far = await w.order({ title: 'e', machine: w.m.case.id });
  await w.h.pool.query(`update ${qualified(w.ctx.accountId, w.workOrders.id)} set ${quoteIdent(columnName(w.f.due))} = $1::date where id = $2::bigint`, ['10000-01-01', far.id]);
  const groupsBy = async (groupBy: ListParts['groupBy']) => {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy }), 1);
    return r.groups!.map((g) => [g.label, g.value, g.count]);
  };
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'day', dir: 'asc' }))
    .toEqual([['2026-03-31', '2026-03-31', 1], ['2026-04-01', '2026-04-01', 2], ['2027-01-01', '2027-01-01', 1], ['(empty)', null, 1]]);
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'quarter', dir: 'desc' }))
    .toEqual([['2027 Q1', '2027-01-01', 1], ['2026 Q2', '2026-04-01', 2], ['2026 Q1', '2026-01-01', 1], ['(empty)', null, 1]]);
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'year', dir: 'asc' })).toEqual([['2026', '2026-01-01', 3], ['2027', '2027-01-01', 1], ['(empty)', null, 1]]);
  // A lookup of a checkbox: a work order with no machine has no value, so it is (empty), not No.
  expect(await groupsBy({ fieldId: ownedHere, bucket: null, dir: 'asc' })).toEqual([['No', false, 2], ['Yes', true, 2], ['(empty)', null, 1]]);
  expect(await groupsBy({ fieldId: ownedHere, bucket: null, dir: 'desc' })).toEqual([['Yes', true, 2], ['No', false, 2], ['(empty)', null, 1]]);
  // A lookup of text and a formula of numbers.
  expect(await groupsBy({ fieldId: w.f.machineMake, bucket: null, dir: 'asc' })).toEqual([['Case', 'Case', 1], ['Deere', 'Deere', 2], ['Kubota', 'Kubota', 1], ['(empty)', null, 1]]);
  expect(await groupsBy({ fieldId: w.f.doubled, bucket: null, dir: 'desc' })).toEqual([['4', '4', 1], ['2', '2', 2], ['(empty)', null, 2]]);
});

test('the session time zone never moves a stored date into another group', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', due: '2026-12-31' });
  await w.order({ title: 'b', due: '2027-01-01' });
  await w.order({ title: 'c', due: '2026-11-29' });
  const body = (bucket: 'week' | 'month' | 'year') => list({ columns: [w.f.title], groupBy: { fieldId: w.f.due, bucket, dir: 'asc' } });
  const original = w.h.pool.query;
  // Every statement of these reports runs in a session far from UTC, as an account's own database session could.
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    w.h.pool.query = async function (this: typeof w.h.pool, ...args: unknown[]) {
      // The bound-values guard stays on for the report's own statements.
      checkStatement(args[0], args[1]);
      const c = await w.h.pool.connect();
      try {
        await c.query(`set time zone '${zone}'`);
        return await (c.query as (...a: unknown[]) => unknown).apply(c, args);
      } finally {
        await c.query('reset time zone');
        c.release();
      }
    } as unknown as typeof original;
    try {
      const labels = async (bucket: 'week' | 'month' | 'year') =>
        (await w.store.reportPage(w.ctx, w.workOrders, body(bucket), 1)).groups!.map((g) => [g.label, g.count]);
      expect(await labels('week'), zone).toEqual([['Week of 2026-11-29', 1], ['Week of 2026-12-27', 2]]);
      expect(await labels('month'), zone).toEqual([['November 2026', 1], ['December 2026', 1], ['January 2027', 1]]);
      expect(await labels('year'), zone).toEqual([['2026', 2], ['2027', 1]]);
    } finally {
      w.h.pool.query = original;
    }
  }
});

describe('grouped by a link, whatever names the linked table and whatever the reader may see of it', () => {
  test('named by its record name, two records of one name two groups, and the linked table named by a formula holding text', async () => {
    const w = await buildWorkshop(makeHarness);
    const called = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Called', type: 'formula', config: { expression: '[Name] & " (" & [Make] & ")"' } })).id;
    await setLabelField(w.h.pool, w.ctx, w.equipment.id, called);
    await w.reload();
    const twin = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'JD 8245R', [w.f.make]: 'Deere' });
    await w.order({ title: 'a', machine: w.m.jd.id, cost: '1' });
    await w.order({ title: 'b', machine: twin.id, cost: '2' });
    await w.order({ title: 'c', machine: w.m.case.id, cost: '3' });
    await w.order({ title: 'd', machine: w.m.jd.id, cost: '4' });
    await w.order({ title: 'e', cost: '5' });
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({
      filter: { match: 'all', conditions: [{ fieldId: w.f.machine, op: 'isNot', value: { id: w.m.kubota.id, label: null } }] },
      columns: [w.f.title, w.f.cost], sort: [{ fieldId: w.f.machine, dir: 'desc' }, { fieldId: w.f.title, dir: 'desc' }],
      groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'max' }] }), 1);
    expect(r.groups!.map((g) => [g.label, g.value, g.count, g.totals[0]!.value])).toEqual([
      ['Case 340 (Case)', w.m.case.id, 1, '3'], ['JD 8245R (Deere)', w.m.jd.id, 2, '4'], ['JD 8245R (Deere)', twin.id, 1, '2'], ['(empty)', null, 1, '5']]);
    expect(titlesOf(w, r)).toEqual(['c', 'd', 'a', 'b', 'e']);
  });

  test('a linked record the reader may not see is named as the records show it', async () => {
    const w = await buildWorkshop(makeHarness);
    await w.order({ title: 'a', machine: w.m.case.id });
    await w.order({ title: 'b', machine: w.m.jd.id });
    await w.order({ title: 'c', machine: w.m.case.id });
    const store = new RecordStore(w.h.pool, byTable({ [w.equipment.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.make))} <> ?`, params: ['Case'] } } }), { now: () => NOW });
    const r = await store.reportPage(w.ctx, w.workOrders, list({
      filter: { match: 'all', conditions: [{ fieldId: w.f.machine, op: 'notEmpty', value: null }] },
      columns: [w.f.title, w.f.machine], sort: [{ fieldId: w.f.title, dir: 'asc' }], groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } }), 1);
    const shown = (r.records[1]!.values[w.f.machine] as { label: string }).label;
    expect(shown).toBe(`Record ${w.m.case.id}`);
    // The Case is named by its number, as its records show it; that sorts after the JD's name.
    expect(r.groups!.map((g) => [g.label, g.count])).toEqual([['JD 8245R', 1], [shown, 2]]);
    expect(titlesOf(w, r)).toEqual(['b', 'a', 'c']);
  });
});

test('a calculated field that is a condition, a sort, a total and the grouping is worked out once in the statement that chooses', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id, cost: '3' });
  await w.order({ title: 'b', machine: w.m.kubota.id, cost: '7' });
  await w.order({ title: 'c', machine: w.m.jd.id, cost: '3' });
  await w.order({ title: 'd', machine: w.m.case.id, cost: '0.75' });
  const doubledAt = `${quoteIdent(formulaAlias(w.f.doubled))}.v`;
  const lookupAt = `${qualified(w.ctx.accountId, w.equipment.id)} as t`;
  const filter = { match: 'all' as const, conditions: [
    { fieldId: w.f.doubled, op: 'gt' as const, value: '1' }, { fieldId: w.f.doubled, op: 'lt' as const, value: '16' },
    { fieldId: w.f.machineMake, op: 'notEmpty' as const, value: null }, { fieldId: w.f.machineMake, op: 'isNot' as const, value: 'kubota' }] };
  for (const [groupBy, expected] of [
    [w.f.doubled, [['6', 2, '12'], ['1.5', 1, '1.5']]],
    [w.f.machineMake, [['Deere', 2, '12'], ['Case', 1, '1.5']]]] as const) {
    const spy = vi.spyOn(w.h.pool, 'query');
    try {
      const r = await w.store.reportPage(w.ctx, w.workOrders, list({
        filter, columns: [w.f.title, w.f.doubled], sort: [{ fieldId: w.f.machineMake, dir: 'asc' }, { fieldId: w.f.doubled, dir: 'desc' }],
        groupBy: { fieldId: groupBy, bucket: null, dir: 'desc' }, totals: [{ fieldId: w.f.doubled, fn: 'sum' }] }), 1);
      expect(r.groups!.map((g) => [g.label, g.count, g.totals[0]!.value])).toEqual(expected);
      const choose = spy.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes(' offset ') && sql.includes(qualified(w.ctx.accountId, w.workOrders.id)))!;
      const count = (marker: string) => choose.split(marker).length - 1;
      expect([count(doubledAt), count(lookupAt)]).toEqual([1, 1]);
    } finally {
      spy.mockRestore();
    }
  }
});

test('a record deleted between choosing the page and reading it is in none of the page\'s groups', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id });
  const b = await w.order({ title: 'b', machine: w.m.jd.id });
  await w.order({ title: 'c', machine: w.m.kubota.id });
  const query = w.h.pool.query.bind(w.h.pool) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(w.h.pool, 'query').mockImplementation((async (...args: unknown[]) => {
    if (String(args[0]).includes('r.id = any(')) await query(`delete from ${qualified(w.ctx.accountId, w.workOrders.id)} where id = $1`, [b.id]);
    return query(...args);
  }) as never);
  try {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'asc' }], groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } }), 1);
    expect(titlesOf(w, r)).toEqual(['a', 'c']);
    // The counts are of the records chosen; where each group's records are is where the page shows them.
    expect(heads(r)).toEqual([['JD 8245R', 2, [], 0, 1, false], ['Kubota M7', 1, [], 1, 1, false]]);
  } finally {
    spy.mockRestore();
  }
});

test('a text group is its value without white space at either end, case kept; white space is what trim() removes, and only that is (empty)', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const [title, cost] of [['a', '1'], ['a ', '2'], ['a\u00a0', '4'], [' a', '8'], ['A', '16'], ['b', '32'], ['\u00a0', '64'], [' \t', '128'], ['\u3000\ufeff', '256']] as const) {
    await w.order({ title, cost });
  }
  const r = await w.store.reportPage(w.ctx, w.workOrders, list({
    columns: [w.f.title, w.f.cost], groupBy: { fieldId: w.f.title, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }] }), 1);
  const found = r.groups!.map((g) => [g.label, g.value, g.count, g.totals[0]!.value]);
  // `a` and `A` stay two groups; which comes first is the database's text order, so only the set is compared.
  expect(found.slice(0, -1).sort()).toEqual([['A', 'A', 1, '16'], ['a', 'a', 4, '15'], ['b', 'b', 1, '32']].sort());
  // Only a no-break space, only a space and a tab, only an ideographic and a zero-width no-break space: all empty.
  expect(found.at(-1)).toEqual(['(empty)', null, 3, '448']);
  // The filter's empty agrees with the (empty) group.
  const empty = await w.store.reportPage(w.ctx, w.workOrders, list({
    filter: { match: 'all', conditions: [{ fieldId: w.f.title, op: 'empty', value: null }] }, columns: [w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }), 1);
  expect([empty.total, empty.totals[0]!.value]).toEqual([3, '448']);
});

test('the database\'s white space is exactly what trim() removes, for every character of the basic plane', async () => {
  const h = await makeHarness();
  const chars: string[] = [];
  for (let c = 1; c <= 0xffff; c++) if (c < 0xd800 || c > 0xdfff) chars.push(String.fromCharCode(c));
  const { rows } = await h.pool.query<{ c: string; s: boolean }>(`select c, c ~ '^${SPACE}$' as s from unnest($1::text[]) as c`, [chars]);
  expect(rows.length).toBe(chars.length);
  expect(rows.filter((r) => r.s !== (r.c.trim() === '')).map((r) => r.c.charCodeAt(0).toString(16))).toEqual([]);
});

describe('grouped by lookups and rollups whose statements bind values', () => {
  /** A formula holding text names each machine: `JD 8245R (Deere)`. Work Orders look it up through Equipment. */
  async function named(w: Workshop) {
    const called = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Called', type: 'formula', config: { expression: '[Name] & " (" & [Make] & ")"' } })).id;
    const machineCalled = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Machine called', type: 'lookup', config: { linkFieldId: w.f.machine, targetFieldId: called } })).id;
    await w.reload();
    return machineCalled;
  }
  const groupsOf = (r: ListResult) => [r.page, r.groups!.map((g) => [g.label, g.count])];

  test('a lookup of a formula holding text: alone, and as a condition and a sort as well, and on a page past the last', async () => {
    const w = await buildWorkshop(makeHarness);
    const machineCalled = await named(w);
    await w.order({ title: 'a', machine: w.m.jd.id });
    await w.order({ title: 'b', machine: w.m.kubota.id });
    await w.order({ title: 'c', machine: w.m.jd.id });
    await w.order({ title: 'd' });
    const groupBy = { fieldId: machineCalled, bucket: null, dir: 'asc' as const };
    const alone = list({ columns: [w.f.title], groupBy });
    const all = [['JD 8245R (Deere)', 2], ['Kubota M7 (Kubota)', 1], ['(empty)', 1]];
    expect(groupsOf(await w.store.reportPage(w.ctx, w.workOrders, alone, 1))).toEqual([1, all]);
    expect(groupsOf(await w.store.reportPage(w.ctx, w.workOrders, alone, 4))).toEqual([1, all]);
    const used = list({
      filter: { match: 'all', conditions: [{ fieldId: machineCalled, op: 'contains', value: ' (' }] },
      columns: [w.f.title], sort: [{ fieldId: machineCalled, dir: 'desc' }, { fieldId: w.f.title, dir: 'desc' }], groupBy });
    for (const page of [1, 4]) {
      const r = await w.store.reportPage(w.ctx, w.workOrders, used, page);
      expect(groupsOf(r)).toEqual([1, [['JD 8245R (Deere)', 2], ['Kubota M7 (Kubota)', 1]]]);
      expect(titlesOf(w, r)).toEqual(['c', 'a', 'b']);
    }
  });

  test('a rollup over a table under a record filter, as the grouping and as a total, and on a page past the last', async () => {
    const w = await buildWorkshop(makeHarness);
    const spent = (await addField(w.h.pool, w.ctx, w.equipment.id, {
      name: 'Spent', type: 'rollup', config: { childTableId: w.workOrders.id, linkFieldId: w.f.machine, fn: 'sum', targetFieldId: w.f.cost } })).id;
    await w.reload();
    await w.order({ title: 'a', machine: w.m.jd.id, cost: '1.5' });
    await w.order({ title: 'hidden', machine: w.m.jd.id, cost: '100' });
    await w.order({ title: 'b', machine: w.m.kubota.id, cost: '1.50' });
    await w.order({ title: 'hidden', machine: w.m.case.id, cost: '7' });
    // The reader may not see work orders titled `hidden`, so their costs are in no total.
    const store = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.title))} <> ?`, params: ['hidden'] } } }), { now: () => NOW });
    const body = list({ columns: [w.f.name, spent], sort: [{ fieldId: w.f.name, dir: 'asc' }], groupBy: { fieldId: spent, bucket: null, dir: 'desc' }, totals: [{ fieldId: spent, fn: 'sum' }] });
    for (const page of [1, 9]) {
      const r = await store.reportPage(w.ctx, w.equipment, body, page);
      expect([r.page, r.groups!.map((g) => [g.label, g.count, g.totals[0]!.value]), r.totals[0]!.value]).toEqual([1, [['1.5', 2, '3'], ['0', 1, '0']], '3']);
      expect(r.records.map((x) => x.values[w.f.name])).toEqual(['JD 8245R', 'Kubota M7', 'Case 340']);
    }
  });

  test('lookups through a link whose linked table is under a record filter', async () => {
    const w = await buildWorkshop(makeHarness);
    const machineCalled = await named(w);
    await w.order({ title: 'a', machine: w.m.jd.id });
    await w.order({ title: 'b', machine: w.m.case.id });
    await w.order({ title: 'c', machine: w.m.kubota.id });
    // The reader may not see the Case: what is looked up through it is empty, as its records show it.
    const store = new RecordStore(w.h.pool, byTable({ [w.equipment.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.make))} <> ?`, params: ['Case'] } } }), { now: () => NOW });
    const run = async (fieldId: string, page: number) => groupsOf(await store.reportPage(w.ctx, w.workOrders, list({
      filter: { match: 'all', conditions: [{ fieldId: w.f.machine, op: 'notEmpty', value: null }] }, columns: [w.f.title], groupBy: { fieldId, bucket: null, dir: 'asc' } }), page));
    for (const page of [1, 3]) {
      expect(await run(w.f.machineMake, page)).toEqual([1, [['Deere', 1], ['Kubota', 1], ['(empty)', 1]]]);
      expect(await run(machineCalled, page)).toEqual([1, [['JD 8245R (Deere)', 1], ['Kubota M7 (Kubota)', 1], ['(empty)', 1]]]);
    }
  });
});
