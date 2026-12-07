import type { Condition, Filter, SummaryGroup } from '@shortline/shared';
import { addField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, summary, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** The titles of the work orders a filter matches, in title order. */
async function titles(w: Workshop, conditions: Condition[], match: Filter['match'] = 'all'): Promise<string[]> {
  const page = await w.store.reportPage(w.ctx, w.workOrders, list({ filter: { match, conditions }, columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'asc' }] }), 1);
  return page.records.map((r) => r.values[w.f.title] as string);
}

const c = (fieldId: string, op: Condition['op'], value: Condition['value'] = null): Condition => ({ fieldId, op, value });

async function seeded() {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'A leak', machine: w.m.jd.id, status: 'Open', due: '2026-12-01', cost: '0.1', done: false });
  await w.order({ title: 'B filter 50% off_', machine: w.m.jd.id, status: 'Done', due: '2026-12-08', cost: '0.2', done: true });
  await w.order({ title: 'C belt\\guard "x"', machine: w.m.kubota.id, status: 'Waiting', due: '2026-12-09', cost: '1250.50' });
  await w.order({ title: 'D tyres', status: null, due: null, cost: null });
  await w.order({ title: 'E   ', machine: w.m.case.id, status: 'Open', due: '2027-01-15', cost: '999999999999999.999999' });
  return w;
}

test('text compares ignoring case; contains and starts with take %, _, a backslash and quotes as typed', async () => {
  const w = await seeded();
  const t = w.f.title;
  expect(await titles(w, [c(t, 'is', 'a LEAK')])).toEqual(['A leak']);
  expect(await titles(w, [c(t, 'contains', '50% off_')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(t, 'contains', '%')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(t, 'contains', '_')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(t, 'contains', 'belt\\guard "x"')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(t, 'contains', "'")])).toEqual([]);
  expect(await titles(w, [c(t, 'startsWith', 'c BELT')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(t, 'notContains', 'e')])).toEqual(['A leak', 'B filter 50% off_', 'C belt\\guard "x"', 'D tyres', 'E   ']
    .filter((x) => !x.toLowerCase().includes('e')));
});

test('is and is not ignore white space around a record\'s text, as its group does, so is matches exactly the records of that group', async () => {
  const w = await buildWorkshop(makeHarness);
  const t = w.f.title;
  const values: [string, string][] = [['Corn', '1000'], ['Corn ', '2000'], [' Corn', '4000'], ['\u00a0Corn\t', '8000'], ['Wheat', '16000']];
  for (const [title, cost] of values) await w.order({ title, cost });
  const sorted = async (conditions: Condition[]) => (await titles(w, conditions)).sort();
  const groupsOf = async (conditions: Condition[]) => (await w.store.summarise(w.ctx, w.workOrders, summary({
    filter: { match: 'all', conditions }, groups: [{ fieldId: t, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] })))
    .groups.map((g) => [g.label, g.count, g.values[0]]);
  // Every record that reads Corn is in one group, and `is Corn` finds exactly those records, with the same count and total.
  expect(await groupsOf([])).toEqual([['Corn', 4, '15000'], ['Wheat', 1, '16000']]);
  expect(await sorted([c(t, 'is', 'Corn')])).toEqual(['Corn', 'Corn ', ' Corn', '\u00a0Corn\t'].sort());
  expect(await groupsOf([c(t, 'is', 'corn')])).toEqual([['Corn', 4, '15000']]);
  expect(await sorted([c(t, 'isNot', 'Corn')])).toEqual(['Wheat']);
  expect(await groupsOf([c(t, 'isNot', 'Corn')])).toEqual([['Wheat', 1, '16000']]);
  // Starts with also reads the text from its first character that is not white space; contains is unchanged by it.
  expect(await sorted([c(t, 'startsWith', 'co')])).toEqual(['Corn', 'Corn ', ' Corn', '\u00a0Corn\t'].sort());
  expect(await sorted([c(t, 'contains', 'orn')])).toEqual(['Corn', 'Corn ', ' Corn', '\u00a0Corn\t'].sort());
  expect(await sorted([c(t, 'notContains', 'orn')])).toEqual(['Wheat']);
  // White space inside the text still counts.
  expect(await sorted([c(t, 'is', 'Co rn')])).toEqual([]);
});

test('empty is no value or only spaces, and every negated operator also matches records with no value', async () => {
  const w = await seeded();
  const titlesNamed = w.f.title;
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  await w.reload();
  await w.store.update(w.ctx, w.workOrders, (await w.store.list(w.ctx, w.workOrders, {})).items[0]!.id, 1, { [notes]: '   ' });
  expect(await titles(w, [c(notes, 'empty')])).toHaveLength(5);
  expect(await titles(w, [c(notes, 'notEmpty')])).toEqual([]);
  expect(await titles(w, [c(w.f.status, 'isNot', 'Done')])).toEqual(['A leak', 'C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(w.f.status, 'empty')])).toEqual(['D tyres']);
  expect(await titles(w, [c(w.f.cost, 'ne', '0.1')])).toEqual(['B filter 50% off_', 'C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(w.f.machine, 'isNot', { id: w.m.jd.id, label: null })])).toEqual(['C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(w.f.done, 'notChecked')])).toEqual(['A leak', 'C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(titlesNamed, 'empty')])).toEqual([]);
});

test('numbers compare exactly as decimals, never through a float', async () => {
  const w = await seeded();
  expect(await titles(w, [c(w.f.cost, 'eq', '0.1')])).toEqual(['A leak']);
  expect(await titles(w, [c(w.f.cost, 'gt', '999999999999999.999998')])).toEqual(['E   ']);
  expect(await titles(w, [c(w.f.cost, 'lte', '0.2')])).toEqual(['A leak', 'B filter 50% off_']);
  expect(await titles(w, [c(w.f.cost, 'gte', '1250.5'), c(w.f.cost, 'lt', '1250.500001')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(w.f.doubled, 'eq', '0.6')])).toEqual([]);
  expect(await titles(w, [c(w.f.doubled, 'eq', '0.4')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(w.f.cost, 'empty')])).toEqual(['D tyres']);
});

test('dates and named periods: today is the account\'s, and before, after and on-or rules use the period\'s first and last day', async () => {
  const w = await seeded();
  const d = w.f.due;
  // NOW is 2026-12-08 in UTC, the account's zone.
  expect(await titles(w, [c(d, 'is', { period: 'today' })])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(d, 'onOrBefore', { period: 'today' })])).toEqual(['A leak', 'B filter 50% off_']);
  expect(await titles(w, [c(d, 'before', { period: 'today' })])).toEqual(['A leak']);
  expect(await titles(w, [c(d, 'after', { period: 'thisWeek' })])).toEqual(['E   ']);
  expect(await titles(w, [c(d, 'is', { period: 'thisMonth' })])).toEqual(['A leak', 'B filter 50% off_', 'C belt\\guard "x"']);
  expect(await titles(w, [c(d, 'is', { period: 'nextDays', days: 2 })])).toEqual(['B filter 50% off_', 'C belt\\guard "x"']);
  expect(await titles(w, [c(d, 'onOrAfter', { date: '2026-12-09' })])).toEqual(['C belt\\guard "x"', 'E   ']);
  expect(await titles(w, [c(d, 'empty')])).toEqual(['D tyres']);
  // In Auckland it is already 2026-12-09.
  await w.h.pool.query("update core.accounts set time_zone = 'Pacific/Auckland' where id = $1", [w.ctx.accountId]);
  expect(await titles(w, [c(d, 'is', { period: 'today' })])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(d, 'is', { period: 'yesterday' })])).toEqual(['B filter 50% off_']);
});

test('choices, checkboxes, links, lookups and files', async () => {
  const w = await seeded();
  expect(await titles(w, [c(w.f.status, 'anyOf', ['Open', 'Waiting'])])).toEqual(['A leak', 'C belt\\guard "x"', 'E   ']);
  expect(await titles(w, [c(w.f.done, 'checked')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(w.f.machine, 'is', { id: w.m.jd.id, label: null })])).toEqual(['A leak', 'B filter 50% off_']);
  expect(await titles(w, [c(w.f.machine, 'empty')])).toEqual(['D tyres']);
  expect(await titles(w, [c(w.f.machineMake, 'is', 'kubota')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(w.f.machineMake, 'empty')])).toEqual(['D tyres']);
  const photos = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photos', type: 'attachment' })).id;
  await w.reload();
  expect(await titles(w, [c(photos, 'empty')])).toHaveLength(5);
  expect(await titles(w, [c(photos, 'notEmpty')])).toEqual([]);
});

test('all and any', async () => {
  const w = await seeded();
  const open = c(w.f.status, 'is', 'Open');
  const jd = c(w.f.machine, 'is', { id: w.m.jd.id, label: null });
  expect(await titles(w, [open, jd])).toEqual(['A leak']);
  expect(await titles(w, [open, jd], 'any')).toEqual(['A leak', 'B filter 50% off_', 'E   ']);
  expect(await titles(w, [])).toHaveLength(5);
});

test('a choice removed from the field still finds the records that hold it, and a deleted linked record matches nothing', async () => {
  const w = await seeded();
  const { updateField } = await import('../src/schema/service.js');
  await updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Done'] });
  await w.reload();
  expect(await titles(w, [c(w.f.status, 'is', 'Waiting')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(w.f.machine, 'is', { id: '999999', label: null })])).toEqual([]);
});

test('text groups ignore capitals: a group is named by the spelling most of its records use, and is finds exactly its records, in a list and at both levels of a summary', async () => {
  const w = await buildWorkshop(makeHarness);
  const crop = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Crop', type: 'formula', config: { expression: '[Title] & ""' } })).id;
  await w.reload();
  const second = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'JD 6R', [w.f.make]: 'DEERE' });
  const orders: [string | null, string, string][] = [
    ['Corn', w.m.jd.id, '1'], ['corn', w.m.jd.id, '2'], ['CORN ', second.id, '4'], [' corn', w.m.kubota.id, '8'],
    ['Wheat', second.id, '16'], ['wheat', w.m.jd.id, '32'], [null, w.m.jd.id, '64'],
  ];
  for (const [title, machine, cost] of orders) await w.order({ title, machine, cost });
  // Among spellings used equally often the group takes the first in the database's own order, which the database is asked for.
  const firstOf = async (...spellings: string[]) =>
    (await w.h.pool.query<{ x: string }>('select x from unnest($1::text[]) as x order by x limit 1', [spellings])).rows[0]!.x;
  const wheat = await firstOf('Wheat', 'wheat');
  const deere = await firstOf('Deere', 'DEERE');
  const t = w.f.title;
  const sum = [{ fieldId: w.f.cost, fn: 'sum' as const }];

  // A list grouped by the text field, by the formula that holds the same text, and by the lookup.
  const heads = async (fieldId: string, conditions: Condition[] = []) => (await w.store.reportPage(w.ctx, w.workOrders, list({
    filter: { match: 'all', conditions }, columns: [t, w.f.cost], groupBy: { fieldId, bucket: null, dir: 'asc' }, totals: sum }), 1))
    .groups!.map((g) => [g.label, g.value, g.count, g.totals[0]!.value]);
  expect(await heads(t)).toEqual([['corn', 'corn', 4, '15'], [wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]);
  expect(await heads(crop)).toEqual([['corn', 'corn', 4, '15'], [wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]);
  expect(await heads(w.f.machineMake)).toEqual([['Deere', 'deere', 6, '119'], ['Kubota', 'kubota', 1, '8']]);

  // A summary by the text and then the lookup: both levels fold, and each group is named from its own records.
  const rows = (groups: SummaryGroup[]): unknown[] => groups.map((g) => [g.label, g.value, g.count, g.values[0], ...(g.groups ? [rows(g.groups)] : [])]);
  const summed = async (groups: string[], conditions: Condition[] = []) => rows((await w.store.summarise(w.ctx, w.workOrders, summary({
    filter: { match: 'all', conditions }, groups: groups.map((fieldId) => ({ fieldId, bucket: null, dir: 'asc' as const })), values: sum }))).groups);
  expect(await summed([t, w.f.machineMake])).toEqual([
    ['corn', 'corn', 4, '15', [['Deere', 'deere', 3, '7'], ['Kubota', 'kubota', 1, '8']]],
    [wheat, 'wheat', 2, '48', [[deere, 'deere', 2, '48']]],
    ['(empty)', null, 1, '64', [['Deere', 'deere', 1, '64']]],
  ]);
  expect(await summed([w.f.machineMake, crop])).toEqual([
    ['Deere', 'deere', 6, '119', [[await firstOf('Corn', 'corn', 'CORN'), 'corn', 3, '7'], [wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]],
    ['Kubota', 'kubota', 1, '8', [['corn', 'corn', 1, '8']]],
  ]);

  // `is`, with any spelling of the group's name, finds exactly the group's records: the same count and the same total.
  for (const spelling of ['corn', 'Corn', ' CORN']) {
    expect((await titles(w, [c(t, 'is', spelling)])).sort()).toEqual([' corn', 'CORN ', 'Corn', 'corn'].sort());
    expect(await heads(t, [c(t, 'is', spelling)])).toEqual([['corn', 'corn', 4, '15']]);
    expect(await summed([t], [c(t, 'is', spelling)])).toEqual([['corn', 'corn', 4, '15']]);
  }
  expect(await summed([w.f.machineMake], [c(w.f.machineMake, 'is', 'deere')])).toEqual([['Deere', 'deere', 6, '119']]);
  expect(await heads(t, [c(t, 'isNot', 'CORN')])).toEqual([[wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]);
  // A group is named from the records the filter keeps: without the machine JD 8245R the only wheat record left is spelled Wheat.
  expect(await heads(t, [c(w.f.machine, 'isNot', { id: w.m.jd.id, label: null })]))
    .toEqual([[await firstOf('CORN', 'corn'), 'corn', 2, '12'], ['Wheat', 'wheat', 1, '16']]);
});

test('a text group is named by the spelling most of its records use even when another spelling comes first in the database\'s order', async () => {
  const w = await buildWorkshop(makeHarness);
  // The database is asked which spelling it puts first; the records are built so that one is used least.
  const first = (await w.h.pool.query<{ x: string }>('select x from unnest($1::text[]) as x order by x limit 1', [['Corn', 'corn']])).rows[0]!.x;
  const most = first === 'Corn' ? 'corn' : 'Corn';
  for (const [title, cost] of [[most, '1'], [first, '2'], [most, '4']] as const) await w.order({ title, machine: w.m.jd.id, cost });
  const t = w.f.title;
  const sum = [{ fieldId: w.f.cost, fn: 'sum' as const }];
  const page = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [t, w.f.cost], groupBy: { fieldId: t, bucket: null, dir: 'asc' }, totals: sum }), 1);
  expect(page.groups!.map((g) => [g.label, g.value, g.count, g.totals[0]!.value])).toEqual([[most, 'corn', 3, '7']]);
  const rows = (groups: SummaryGroup[]): unknown[] => groups.map((g) => [g.label, g.value, g.count, g.values[0], ...(g.groups ? [rows(g.groups)] : [])]);
  const summed = async (groups: string[]) => rows((await w.store.summarise(w.ctx, w.workOrders, summary({
    groups: groups.map((fieldId) => ({ fieldId, bucket: null, dir: 'asc' as const })), values: sum }))).groups);
  expect(await summed([t])).toEqual([[most, 'corn', 3, '7']]);
  expect(await summed([w.f.machineMake, t])).toEqual([['Deere', 'deere', 3, '7', [[most, 'corn', 3, '7']]]]);
});
