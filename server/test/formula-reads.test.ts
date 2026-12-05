import { randomUUID } from 'node:crypto';
import type { TableDef } from '@shortline/shared';
import type { Decision } from '../src/access/authorize.js';
import { Params } from '../src/records/params.js';
import { buildReadPlan, type ReadPlan, type RelatedTable } from '../src/records/readPlan.js';
import { addField } from '../src/schema/service.js';
import { RecordStore } from '../src/records/store.js';
import { columnName, formulaAlias, formulaStepAlias, quoteIdent } from '../src/tenant/names.js';
import { buildCalc } from './calc.js';
import { trackHarnesses, type Harness } from './harness.js';
import { byTable, hide, pageAll } from './shop.js';
import { buildYard, seedYard, type Yard } from './yard.js';

const makeHarness = trackHarnesses();

test('the three examples read their values', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const get = async (t: keyof Pick<typeof y, 'equipment' | 'workOrders' | 'loads'>, id: string) => (await y.store.get(y.ctx, y[t], id)).values;
  expect((await get('workOrders', s.w1.id))[y.f.total]).toBe(320.75);
  expect((await get('workOrders', s.w2.id))[y.f.total]).toBe(80);
  const l1 = await get('loads', s.l1.id);
  expect([l1[y.f.net], l1[y.f.loadName]]).toEqual([50000, '2026-10-01 T-100']);
  expect((await get('loads', s.l2.id))[y.f.net]).toBe(41000.5);
  const jd = await get('equipment', s.jd.id);
  expect([jd[y.f.serviceDue], jd[y.f.overdue]]).toEqual(['2020-06-29', true]);
  const kubota = await get('equipment', s.kubota.id);
  expect([kubota[y.f.serviceDue], kubota[y.f.overdue]]).toEqual(['2099-06-30', false]);
  expect(s.w1.values[y.f.total]).toBe(320.75);                       // the write read-back computes it too
});

test('numbers and dates at the edges give blanks, never errors', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    '[Num] / 0': null, '[Num] / [Other]': null, '999999999999999 * 999999999999999': null, '999999999999999 + 1': null,
    '-999999999999999 - 1': null, '0.000001 / 1000000': 0, '[Num] * 0.000001 * 1000000': 3, '1 / 3': 0.333333,
    'text(1 / 3)': '0.333333', 'text(0.1 + 0.2)': '0.3', '2 / 3 * 3': 2,
    'round(2.5)': 3, 'round(-2.5)': -3, 'round(1.2345, 2)': 1.23, 'round(1234.5, -2)': 1200, 'round(1, 999999999)': 1,
    'round(123, -999999999)': 0,
    'date(2026, 2, 31)': null, 'date(2024, 2, 29)': '2024-02-29', 'date(2026.5, 1, 1)': null, 'date(0, 1, 1)': null,
    'date(10000, 1, 1)': null, 'date(-1, -1, -1)': null,
    '[Day] + 999999999999999': null, 'date(1, 1, 1) - 1': null, 'date(9999, 12, 31) + 1': null,
    'date(9999, 12, 31) - date(1, 1, 1)': 3652058, '[Day] - 1.9': '2026-02-28', '[Day] + 180': '2026-08-28',
    'left("abc", -1)': null, 'right("abc", 99)': 'abc', 'left([Txt], 999999999999999)': 'x'.repeat(10000), 'len([Txt] & [Txt])': 10000,
  };
  expect(await c.values(Object.keys(expected), { num: 3, other: null, day: '2026-03-01', txt: 'x'.repeat(10000) })).toEqual(expected);
});

test('blanks: arithmetic and comparison give blank, & reads blank as empty text, if reads a blank condition as no', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    '[Num] + 1': null, '[Num] > 1': null, '[Txt] & "-" & [Num] & "-" & [Day]': '--', 'if([Num] > 1, "big", "small")': 'small',
    'isblank([Num])': true, 'isblank([Txt])': true, 'isblank("")': true, 'isblank([Flag])': false, 'not ([Num] > 1)': null,
    'min([Num], 4)': 4, 'max([Day], [Later])': '2026-01-02', 'len([Txt])': null, 'upper([Txt])': null,
    '[Flag] & ""': 'No', 'text([Flag])': 'No', '[Pick] = "A"': null, 'isblank([Pick])': true,
    '[Num] > 1 and false': false, '[Num] > 1 or true': true, '[Num] > 1 and true': null,
  };
  expect(await c.values(Object.keys(expected), { num: null, txt: null, day: null, later: '2026-01-02', flag: false, pick: null })).toEqual(expected);
});

test('text: numbers without trailing zeros, dates as YYYY-MM-DD, yes/no as Yes or No, quotes and backslashes as typed', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    '[Num] & ""': '12.5', '[Other] & ""': '12', 'text([Day])': '2026-10-01', '"say ""hi"""': 'say "hi"', '"100% \\ done"': '100% \\ done',
    '[Txt] & "!"': 'a"b%c\\d!', 'upper([Txt])': 'A"B%C\\D', 'trim("  a b  ")': 'a b', 'left([Txt], 2) & right([Txt], 2)': 'a"\\d',
    'year([Day]) * 10000 + month([Day]) * 100 + day([Day])': 20261001, '[Flag] & ""': 'Yes', '[Pick] & [Pick]': 'BB', '""': null,
  };
  expect(await c.values(Object.keys(expected), { num: 12.5, other: 12, day: '2026-10-01', txt: 'a"b%c\\d', flag: true, pick: 'B' })).toEqual(expected);
});

test('sorting by a formula puts blanks last both ways, and paging through ties returns every record once', async () => {
  const y = await buildYard(makeHarness);
  for (let i = 0; i < 30; i++) {
    await y.store.create(y.ctx, y.workOrders, { [y.f.hours]: i % 4 === 3 ? null : i % 3, [y.f.rate]: 10, [y.f.parts]: 0 });
  }
  for (const dir of ['asc', 'desc'] as const) {
    const all = (await y.store.list(y.ctx, y.workOrders, { limit: 200, sort: y.f.total, dir })).items;
    const keys = all.map((r) => r.values[y.f.total] as number | null);
    const filled = keys.filter((k): k is number => k !== null);
    expect(filled).toEqual([...filled].sort((a, b) => (dir === 'asc' ? a - b : b - a)));
    expect(keys.slice(filled.length).every((k) => k === null)).toBe(true);
    const paged = (await pageAll(y.store, y.ctx, y.workOrders, { limit: 4, sort: y.f.total, dir })).flat();
    expect(paged).toEqual(all.map((r) => r.id));
  }
});

test('the record filter applies to records read with formulas', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const store = new RecordStore(y.h.pool, byTable({ [y.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(y.f.hours))} > ?`, params: [2] } } }));
  expect((await store.list(y.ctx, y.workOrders, { sort: y.f.total })).items.map((r) => [r.id, r.values[y.f.total]])).toEqual([[s.w1.id, 320.75]]);
});

const zoneDate = async (h: Harness, zone: string) =>
  (await h.pool.query('select (now() at time zone $1)::date::text as d', [zone])).rows[0].d as string;

test("today() is the date in the account's time zone, and a zone Postgres doesn't know reads as UTC", async () => {
  const y = await buildYard(makeHarness);
  const today = await y.formula(y.equipment.id, 'Today', 'today()');
  const rec = await y.store.create(y.ctx, y.equipment, { [y.f.name]: 'X' });
  const read = async () => (await y.store.get(y.ctx, y.equipment, rec.id)).values[today.id];
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
    await y.h.pool.query('update core.accounts set time_zone = $1 where id = $2', [zone, y.ctx.accountId]);
    const before = await zoneDate(y.h, zone);
    const got = await read();
    expect([before, await zoneDate(y.h, zone)], zone).toContain(got);
  }
  await y.h.pool.query("update core.accounts set time_zone = 'Nope/Zone' where id = $1", [y.ctx.accountId]);
  const before = await zoneDate(y.h, 'UTC');
  expect([before, await zoneDate(y.h, 'UTC')]).toContain(await read());
});

/** 1 + 1 + … with `ops` additions, as a stored tree. */
const chainOf = (ops: number): object => (ops === 0 ? { k: 'num', v: '1' } : { k: 'op', op: '+', a: chainOf(ops - 1), b: { k: 'num', v: '1' } });

test('a damaged stored formula makes only that field unreadable', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  const late = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const bad: unknown[] = [
    null, 'garbage', { kind: 'formula', ast: { k: 'field', id: 'not-a-field' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'op', op: '+', a: { k: 'field', id: y.f.hours }, b: { k: 'num', v: '1' } }, resultType: 'text' },
    { kind: 'formula', ast: { k: 'num', v: '1; drop table core.accounts' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'fn', fn: 'pg_sleep', args: [{ k: 'num', v: '10' }] }, resultType: 'number' },
    { kind: 'formula', ast: chainOf(600), resultType: 'number' },
    { kind: 'formula', ast: { k: 'field', id: y.f.total }, resultType: 'number' },                   // uses itself
    { kind: 'formula', ast: { k: 'field', id: y.f.machine }, resultType: 'number' },                  // a link
  ];
  for (const config of bad) {
    await y.h.pool.query('update core.fields set config = $2::jsonb where id = $1', [y.f.total, JSON.stringify(config)]);
    await y.reload();
    const items = (await y.store.list(y.ctx, y.workOrders, { sort: y.f.hours })).items;
    expect(items.map((r) => r.values[y.f.hours]), JSON.stringify(config)).toEqual([1, 2.5]);
    expect(Object.keys(items[0]!.values)).not.toContain(y.f.total);
    expect(Object.keys(items[0]!.values)).not.toContain(late.id);
    await expect(y.store.list(y.ctx, y.workOrders, { sort: y.f.total })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  }
});

test('a formula added to a table that has records has values for them at once', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const hours = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Days', type: 'formula', config: { expression: '[Hours] / 8' } });
  await y.reload();
  expect((await y.store.get(y.ctx, y.workOrders, s.w2.id)).values[hours.id]).toBe(0.125);
});

// ---------------------------------------------------------------------------------------------------------------
// Unreadable formulas, access and the read plan

const allowAll = (): Decision => ({ allowed: true, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null });

/** The read plan for a table of the yard as the owner sees it. */
async function planOf(y: Yard, table: TableDef): Promise<ReadPlan> {
  const related = new Map<string, RelatedTable>();
  for (const t of [y.equipment, y.workOrders, y.loads, y.deliveries]) related.set(t.id, { table: t, decision: allowAll() });
  return buildReadPlan(y.ctx.accountId, table, allowAll(), related, new Params(), { timeZone: 'UTC' });
}

const plant = async (y: Yard, fieldId: string, config: unknown) => {
  await y.h.pool.query('update core.fields set config = $2::jsonb where id = $1', [fieldId, JSON.stringify(config)]);
  await y.reload();
};

/** Reads the table and checks which of the given formula fields have values and which can be sorted by. */
async function expectReadable(y: Yard, store: RecordStore, table: TableDef, readable: string[], unreadable: string[]): Promise<void> {
  const items = (await store.list(y.ctx, table, {})).items;
  expect(items.length).toBeGreaterThan(0);
  for (const r of items) {
    for (const id of readable) expect(Object.keys(r.values)).toContain(id);
    for (const id of unreadable) expect(Object.keys(r.values)).not.toContain(id);
  }
  for (const id of readable) await store.list(y.ctx, table, { sort: id });
  for (const id of unreadable) {
    await expect(store.list(y.ctx, table, { sort: id })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  }
}

test('formulas that use each other in a loop are unreadable, and the plan has no subquery for them', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  const twice = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const after = await y.formula(y.workOrders.id, 'After', '[Twice] + 1');
  const plain = await y.formula(y.workOrders.id, 'Double rate', '[Rate] * 2');
  await plant(y, y.f.total, { kind: 'formula', ast: { k: 'field', id: twice.id }, resultType: 'number' });
  await expectReadable(y, y.store, y.workOrders, [plain.id], [y.f.total, twice.id, after.id]);
  const plan = await planOf(y, y.workOrders);
  expect(plan.from).toContain(quoteIdent(formulaAlias(plain.id)));
  for (const id of [y.f.total, twice.id, after.id]) expect(plan.from).not.toContain(formulaAlias(id));
  expect(plan.from.match(/cross join lateral/g)).toHaveLength(1);
});

test('a formula that uses a field that no longer exists is unreadable; with no formula left the plan adds nothing', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  await y.h.pool.query('delete from core.fields where id = $1', [y.f.parts]);
  await y.reload();
  await expectReadable(y, y.store, y.workOrders, [], [y.f.total]);
  expect((await planOf(y, y.workOrders)).from).toBe('');
});

test('a table without formulas reads with no formula subqueries, and each formula is worked out once per record', async () => {
  const y = await buildYard(makeHarness);
  expect((await planOf(y, y.deliveries)).from).toBe('');
  const twice = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const thrice = await y.formula(y.workOrders.id, 'Thrice', '[Total] * 3 + [Twice]');
  const plan = await planOf(y, y.workOrders);
  expect(plan.from.match(/cross join lateral/g)).toHaveLength(3);
  // Hours is read once by Total's subquery; Twice and Thrice use Total's result.
  expect(plan.from.split(`r.${quoteIdent(columnName(y.f.hours))}`)).toHaveLength(2);
  expect(plan.from.indexOf(formulaAlias(y.f.total))).toBeLessThan(plan.from.indexOf(formulaAlias(twice.id)));
  expect(plan.from.indexOf(formulaAlias(twice.id))).toBeLessThan(plan.from.indexOf(formulaAlias(thrice.id)));
});

test('a stored kind that no longer matches what the formula works out to makes it unreadable', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  const machineName = (await addField(y.h.pool, y.ctx, y.workOrders.id,
    { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } })).id;
  const shout = await y.formula(y.workOrders.id, 'Shout', 'upper([Machine name])');
  const copy = await y.formula(y.workOrders.id, 'Copy', '[Machine name]');
  await expectReadable(y, y.store, y.workOrders, [shout.id, copy.id], []);
  // The lookup's target becomes a date field, as a target deleted and replaced while the formula was added could leave it.
  const lookupConfig = { kind: 'lookup', linkFieldId: y.f.machine, targetFieldId: y.f.lastService };
  await plant(y, machineName, lookupConfig);
  await expectReadable(y, y.store, y.workOrders, [machineName], [shout.id, copy.id]);
  // A stored kind planted wrong over a target that still matches.
  await plant(y, machineName, { ...lookupConfig, targetFieldId: y.f.name });
  await plant(y, copy.id, { kind: 'formula', ast: { k: 'field', id: machineName }, resultType: 'date' });
  await expectReadable(y, y.store, y.workOrders, [shout.id], [copy.id]);
});

test('a lookup or rollup whose link, table or target is gone is unreadable, and so is a formula that uses it', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  const machineName = (await addField(y.h.pool, y.ctx, y.workOrders.id,
    { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } })).id;
  const shout = await y.formula(y.workOrders.id, 'Shout', 'upper([Machine name])');
  const rollup = (name: string, fn: string, targetFieldId: string | null) => addField(y.h.pool, y.ctx, y.equipment.id,
    { name, type: 'rollup', config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId } });
  const jobs = (await rollup('Jobs', 'count', null)).id;
  const spent = (await rollup('Spent', 'sum', y.f.parts)).id;
  const most = (await rollup('Most hours', 'max', y.f.hours)).id;
  const jobsTwice = await y.formula(y.equipment.id, 'Jobs twice', '[Jobs] * 2');
  const spentTwice = await y.formula(y.equipment.id, 'Spent twice', '[Spent] * 2');
  const mostTwice = await y.formula(y.equipment.id, 'Most twice', '[Most hours] * 2');
  await expectReadable(y, y.store, y.workOrders, [machineName, shout.id], []);
  await expectReadable(y, y.store, y.equipment, [jobs, spent, most, jobsTwice.id, spentTwice.id, mostTwice.id], []);

  const gone = randomUUID();
  const lookup = { kind: 'lookup', linkFieldId: y.f.machine, targetFieldId: y.f.name };
  for (const broken of [{ ...lookup, linkFieldId: gone }, { ...lookup, targetFieldId: gone }]) {
    await plant(y, machineName, broken);
    await expectReadable(y, y.store, y.workOrders, [y.f.total], [machineName, shout.id]);
  }
  await plant(y, machineName, lookup);

  const configOf = (fn: string, targetFieldId: string | null) =>
    ({ kind: 'rollup', childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId });
  const rollups: [string, string, string, string | null][] = [
    [jobs, jobsTwice.id, 'count', null], [spent, spentTwice.id, 'sum', y.f.parts], [most, mostTwice.id, 'max', y.f.hours],
  ];
  for (const [id, uses, fn, target] of rollups) {
    const good = configOf(fn, target);
    const broken = [{ ...good, childTableId: gone }, { ...good, linkFieldId: gone }, ...(target ? [{ ...good, targetFieldId: gone }] : [])];
    for (const config of broken) {
      await plant(y, id, config);
      await expectReadable(y, y.store, y.equipment, [y.f.serviceDue], [id, uses]);
    }
    await plant(y, id, good);
  }
});

test('a reader who may not see a field a formula uses, directly or through other fields, gets neither the formula nor a sort by it', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  const twice = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const doubleRate = await y.formula(y.workOrders.id, 'Double rate', '[Rate] * 2');
  const machineName = (await addField(y.h.pool, y.ctx, y.workOrders.id,
    { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } })).id;
  const shout = await y.formula(y.workOrders.id, 'Shout', 'upper([Machine name])');
  const jobs = (await addField(y.h.pool, y.ctx, y.equipment.id,
    { name: 'Jobs', type: 'rollup', config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'count', targetFieldId: null } })).id;
  const jobsTwice = await y.formula(y.equipment.id, 'Jobs twice', '[Jobs] * 2');
  await y.reload();
  const as = (rules: Record<string, Partial<Decision>>) => new RecordStore(y.h.pool, byTable(rules));

  await expectReadable(y, as({ [y.workOrders.id]: hide([y.f.hours]) }), y.workOrders,
    [doubleRate.id, shout.id], [y.f.total, twice.id]);
  await expectReadable(y, as({ [y.workOrders.id]: hide([y.f.total]) }), y.workOrders, [doubleRate.id], [twice.id]);
  await expectReadable(y, as({ [y.equipment.id]: hide([y.f.name]) }), y.workOrders, [twice.id], [machineName, shout.id]);
  await expectReadable(y, as({ [y.equipment.id]: { allowed: false } }), y.workOrders, [twice.id], [machineName, shout.id]);
  await expectReadable(y, as({ [y.workOrders.id]: hide([y.f.machine]) }), y.workOrders, [twice.id], [machineName, shout.id]);
  await expectReadable(y, as({ [y.workOrders.id]: hide([y.f.machine]) }), y.equipment, [y.f.overdue], [jobs, jobsTwice.id]);
  await expectReadable(y, as({ [y.workOrders.id]: { allowed: false } }), y.equipment, [y.f.overdue], [jobs, jobsTwice.id]);
  await expectReadable(y, as({ [y.equipment.id]: hide([y.f.lastService]) }), y.equipment, [jobsTwice.id], [y.f.serviceDue, y.f.overdue]);
});

test('formula text and the time zone are bound alongside a record filter, a search and a cursor', async () => {
  const y = await buildYard(makeHarness);
  const label = await y.formula(y.workOrders.id, 'Label', '"WO-" & [Hours] & if([Rate] > 0, " paid", "")');
  const due = await y.formula(y.workOrders.id, 'Due', 'today() + [Hours]');
  for (const hours of [1, 2, 3, 4, 5, 12, 22]) await y.store.create(y.ctx, y.workOrders, { [y.f.hours]: hours, [y.f.rate]: 0 });
  const store = new RecordStore(y.h.pool, byTable({ [y.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(y.f.hours))} > ?`, params: [1] } } }));
  const all = (await store.list(y.ctx, y.workOrders, { search: '2', sort: label.id, dir: 'desc' })).items;
  expect(all.map((r) => r.values[label.id])).toEqual(['WO-22', 'WO-2', 'WO-12']);
  const today = (await y.h.pool.query("select (now() at time zone 'UTC')::date::text as d")).rows[0].d as string;
  expect(all.every((r) => typeof r.values[due.id] === 'string' && (r.values[due.id] as string) > today)).toBe(true);
  for (const sort of [label.id, due.id]) {
    const paged = (await pageAll(store, y.ctx, y.workOrders, { limit: 1, search: '2', sort, dir: 'desc' })).flat();
    const once = (await store.list(y.ctx, y.workOrders, { search: '2', sort, dir: 'desc' })).items.map((r) => r.id);
    expect(paged).toEqual(once);
  }
});

test('a long formula is worked out in steps of its own, so no SQL expression nests deeper than a step', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    [`${'1+'.repeat(499)}1`]: 500,
    [`[Day]${'+1'.repeat(497)}`]: '2027-07-11',
    [`[Day]${'-[Num]'.repeat(165)}`]: '2025-04-05',
    [`left(${Array(160).fill('[Txt]').join('&')}, 3)`]: 'abc',
    [`${'not '.repeat(31)}[Flag]`]: false,
  };
  expect(await c.values(Object.keys(expected), { num: 2, day: '2026-03-01', txt: 'abc', flag: true })).toEqual(expected);

  const y = await buildYard(makeHarness);
  const long = await y.formula(y.workOrders.id, 'Long', `[Hours]${'+1'.repeat(120)}`);
  const plan = await planOf(y, y.workOrders);
  expect(plan.from).toContain(` as ${quoteIdent(formulaStepAlias(long.id, 2))}`);
  expect(plan.from).not.toContain(formulaStepAlias(long.id, 3));
  expect(plan.from.indexOf(formulaStepAlias(long.id, 2))).toBeLessThan(plan.from.indexOf(` as ${quoteIdent(formulaAlias(long.id))}`));
  const made = await y.store.create(y.ctx, y.workOrders, { [y.f.hours]: 1.5 });
  expect(made.values[long.id]).toBe(121.5);
});
