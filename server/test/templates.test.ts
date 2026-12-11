import type { ListResult, Me, RecordDto, SummaryGroup, SummaryResult, TableDef } from '@tabulary/shared';
import { examplesRemovedText } from '@tabulary/shared/templates';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { readHome } from '../src/apps/home.js';
import { listRuns } from '../src/automations/log.js';
import { listAutomations, readAutomation, updateAutomation } from '../src/automations/service.js';
import { tickWindow } from '../src/automations/tick.js';
import { createThroughForm } from '../src/forms/records.js';
import { listAppForms, readForm } from '../src/forms/service.js';
import { RecordStore } from '../src/records/store.js';
import { listAppReports, runReport } from '../src/reports/service.js';
import { listTables } from '../src/schema/service.js';
import { applyTemplate, exampleDay, summaryOf } from '../src/templates/apply.js';
import { removeExamples } from '../src/templates/examples.js';
import { TEMPLATES, templateOf } from '../src/templates/index.js';
import type { TemplateDef } from '../src/templates/model.js';
import { schemaName } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
/** 2026-12-08 in UTC, the zone an account has in these tests. */
const NOW = new Date('2026-12-08T20:30:00Z');
const quiet = { warn: () => undefined, error: () => undefined };
/** Every automation run, oldest first. */
const runsOf = async (h: Harness) => (await h.pool.query<{ automation_id: string; record_id: string | null; status: string }>(
  'select automation_id, record_id::text as record_id, status from core.automation_runs order by id')).rows;

async function make(templateId: string, h?: Harness, now: Date = NOW, timeZone?: string) {
  const harness = h ?? await makeHarness();
  const owner = await harness.signUpVerified();
  if (timeZone) await harness.pool.query('update core.accounts set time_zone = $2 where id = $1', [owner.accountId, timeZone]);
  // A store that watches writes, as the app's routes have: the examples a template adds are written through it.
  const store = new RecordStore(harness.pool, authorize, { now: () => now, watch: harness.outbox });
  const template = templateOf(templateId)!;
  const applied = await applyTemplate(harness.pool, store, owner, template, template.appName, { now: () => now });
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const ctx = await resolveAppContext(harness.pool, me, applied.app.id);
  const reports = new Map((await listAppReports(harness.pool, ctx)).map((r) => [r.name, r.id]));
  const forms = new Map((await listAppForms(harness.pool, ctx)).map((f) => [f.name, f.id]));
  const tables = new Map((await listTables(harness.pool, applied.app.id)).map((t) => [t.name, t]));
  const run = (name: string) => runReport(harness.pool, store, ctx, reports.get(name)!, 1);
  const listOf = async (name: string) => {
    const r = await run(name) as ListResult;
    return { total: r.total, totals: r.totals.map((t) => t.value), groups: r.groups?.map((g) => [g.label, g.count, ...g.totals.map((t) => t.value)]) ?? null, records: r.records };
  };
  const groupsOf = (groups: SummaryGroup[]) => groups.map((g) => [g.label, g.count, ...g.values]);
  const summaryOfReport = async (name: string) => {
    const r = await run(name) as SummaryResult;
    return { groups: groupsOf(r.groups), total: [r.total.count, ...r.total.values] };
  };
  const id = (table: TableDef, field: string) => table.fields.find((f) => f.name === field)!.id;
  /** A table's records in id order, each as the values of the named fields. */
  const rows = async (tableName: string, fields: string[]) => {
    const table = tables.get(tableName)!;
    const page = await store.list(ctx, table, { limit: 200 });
    return page.items.map((r: RecordDto) => fields.map((f) => {
      const v = r.values[id(table, f)];
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? v.label : v;
    }));
  };
  return { h: harness, owner, store, template, summary: summaryOf(template), applied, ctx, reports, forms, tables, run, listOf, summaryOfReport, rows, id };
}

test('every template makes its tables with their fields in the order written, its forms, its reports, a home page of four and its example records', async () => {
  for (const template of TEMPLATES) {
    const m = await make(template.id);
    expect([...m.tables.keys()].sort()).toEqual(template.tables.map((t) => t.name).sort());
    for (const t of template.tables) {
      expect(m.tables.get(t.name)!.fields.map((f) => [f.name, f.type, f.required])).toEqual(t.fields.map((f) => [f.name, f.type, f.required ?? false]));
      expect((await m.rows(t.name, [t.fields[0]!.name])).length).toBe(t.examples.length);
    }
    expect([...m.forms.keys()]).toEqual(template.forms.map((f) => f.name));
    expect([...m.reports.keys()].sort()).toEqual(template.reports.map((r) => r.name).sort());
    const home = await readHome(m.h.pool, m.ctx);
    expect(home).toEqual({ reportIds: template.reports.filter((r) => r.home).map((r) => m.reports.get(r.name)), version: 2 });
    expect(home.reportIds).toHaveLength(4);
    expect(m.applied.examples).toBe(template.tables.reduce((n, t) => n + t.examples.length, 0));
    const marked = await m.h.pool.query<{ n: number }>('select count(*)::int as n from core.example_records');
    expect(marked.rows[0]!.n).toBe(m.applied.examples);
    // Every form opens, and every report runs.
    for (const formId of m.forms.values()) expect((await readForm(m.h.pool, m.store, m.ctx, formId)).form.fields.length).toBeGreaterThan(0);
    for (const name of m.reports.keys()) await expect(m.run(name)).resolves.toMatchObject({ kind: template.reports.find((r) => r.name === name)!.kind });
  }
});

test('Equipment and work orders: service due, overdue and cost by machine are worked out, its reports say what a shop asks, and its form saves a work order', async () => {
  const m = await make('equipment');
  expect(await m.rows('Equipment', ['Name', 'Last service', 'Service due', 'Work orders', 'Total cost'])).toEqual([
    ['JD 8245R', '2026-05-22', '2026-11-18', 2, 1336.9],
    ['Kubota M7', '2026-10-24', '2027-04-22', 2, 2622],
    ['MacDon M155 swather', '2026-08-10', '2027-02-06', 1, 318.75]]);
  // Overdue reads the database's own today, whenever this runs: a machine is overdue exactly when its service due day is before it.
  const today = (await m.h.pool.query<{ d: string }>(`select (now() at time zone 'UTC')::date::text as d`)).rows[0]!.d;
  expect(await m.rows('Equipment', ['Service due', 'Overdue'])).toEqual(['2026-11-18', '2027-04-22', '2027-02-06'].map((due) => [due, due < today]));
  expect((await m.rows('Work Orders', ['Title', 'Equipment', 'Serial number']))[0]).toEqual(['Hydraulic leak at the rear remote', 'JD 8245R', '1RW8245RCJD012345']);
  expect(await m.listOf('Open work orders by machine')).toMatchObject({ total: 4, totals: ['1797.65'],
    groups: [['JD 8245R', 2, '1336.9'], ['Kubota M7', 1, '142'], ['MacDon M155 swather', 1, '318.75']] });
  expect(await m.listOf('Overdue work orders')).toMatchObject({ total: 2, totals: ['1392.5'], groups: [['JD 8245R', 1, '1250.5'], ['Kubota M7', 1, '142']] });
  expect(await m.summaryOfReport('Cost by machine this year')).toEqual({
    groups: [['JD 8245R', 2, '1336.9'], ['Kubota M7', 2, '2622'], ['MacDon M155 swather', 1, '318.75']], total: [5, '4277.65'] });
  expect(await m.summaryOfReport('Open work orders by status')).toEqual({ groups: [['Open', 3], ['Waiting', 1]], total: [4] });

  const orders = m.tables.get('Work Orders')!;
  // A person's own work orders: none is anyone's until it is given to someone, and then it is theirs alone.
  expect(await m.listOf('My open work orders')).toMatchObject({ total: 0 });
  const first = (await m.store.list(m.ctx, orders, { limit: 1 })).items[0]!;
  await m.store.update(m.ctx, orders, first.id, first.version, { [m.id(orders, 'Assigned to')]: m.owner.userId });
  const mine = await m.listOf('My open work orders');
  expect([mine.total, mine.records.map((r) => r.values[m.id(orders, 'Title')])]).toEqual([1, ['Hydraulic leak at the rear remote']]);

  const jd = (await m.store.list(m.ctx, m.tables.get('Equipment')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('New work order')!, { [m.id(orders, 'Title')]: 'Oil change', [m.id(orders, 'Equipment')]: jd.id });
  expect([saved.values[m.id(orders, 'Status')], saved.values[m.id(orders, 'Serial number')]]).toEqual(['Open', '1RW8245RCJD012345']);
  // The five example work orders were numbered from 1 as they were made, and the next one a person makes carries on.
  expect(await m.rows('Work Orders', ['Work order no.'])).toEqual([['WO-0001'], ['WO-0002'], ['WO-0003'], ['WO-0004'], ['WO-0005'], ['WO-0006']]);
  expect(saved.values[m.id(orders, 'Work order no.')]).toBe('WO-0006');
  // The form gives a work order to someone, so a shop that only uses the form fills My open work orders.
  const form = (await readForm(m.h.pool, m.store, m.ctx, m.forms.get('New work order')!)).form;
  expect(form.fields.map((e) => orders.fields.find((x) => x.id === e.fieldId)!.name)).toEqual(
    ['Work order no.', 'Equipment', 'Title', 'Assigned to', 'Due', 'Cost', 'Notes', 'Status', 'Serial number']);
  await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('New work order')!,
    { [m.id(orders, 'Title')]: 'Grease the loader pins', [m.id(orders, 'Equipment')]: jd.id, [m.id(orders, 'Assigned to')]: m.owner.userId });
  expect((await m.listOf('My open work orders')).records.map((r) => r.values[m.id(orders, 'Title')])).toEqual(['Hydraulic leak at the rear remote', 'Grease the loader pins']);
  // Overdue is due before today: an open work order due today is not overdue yet.
  await m.store.create(m.ctx, orders, { [m.id(orders, 'Title')]: 'Check the hitch', [m.id(orders, 'Status')]: 'Open', [m.id(orders, 'Due')]: '2026-12-08' });
  expect((await m.listOf('Overdue work orders')).total).toBe(2);
});

/** A summary's groups, each with its groups under it: label, count, values. */
const nested = (groups: SummaryGroup[]): unknown[] => groups.map((g) => [g.label, g.count, ...g.values, ...(g.groups ? [nested(g.groups)] : [])]);

test('Farm units and yield: each harvest\'s tons per acre, yield per acre by unit and crop, what is on hand by crop, and a harvest entry dated today', async () => {
  const m = await make('farm-units');
  expect(m.summary.makes).toEqual(['Tables: Farm Units, Crops, Harvest', 'Form: Harvest entry',
    'Reports: Yield per acre by farm unit and crop, last 12 months, Inventory by crop, Harvest by crop, last 12 months, Harvest by farm unit',
    '11 example records you can remove in one step']);
  expect(await m.rows('Farm Units', ['Name', 'Acres', 'Tons harvested'])).toEqual([
    ['North 40', 40, 136.4], ['South 80', 80, 838.8], ['Circle 12', 125, 4027.75]]);
  expect(await m.rows('Harvest', ['Date', 'Farm unit', 'Crop', 'Tons', 'Acres', 'Tons per acre'])).toEqual([
    ['2026-10-02', 'Circle 12', 'Potatoes', 2187.5, 125, 17.5], ['2026-10-04', 'Circle 12', 'Potatoes', 1840.25, 125, 14.722],
    ['2026-08-20', 'South 80', 'Sweet corn', 742, 80, 9.275], ['2026-07-28', 'North 40', 'Wheat', 136.4, 40, 3.41],
    ['2026-09-12', 'South 80', 'Sweet corn', 96.8, 80, 1.21]]);
  const yields = await m.run('Yield per acre by farm unit and crop, last 12 months') as SummaryResult;
  expect(nested(yields.groups)).toEqual([
    ['Circle 12', 2, '32.222', '4027.75', [['Potatoes', 2, '32.222', '4027.75']]],
    ['North 40', 1, '3.41', '136.4', [['Wheat', 1, '3.41', '136.4']]],
    ['South 80', 2, '10.485', '838.8', [['Sweet corn', 2, '10.485', '838.8']]]]);
  const inventory = await m.listOf('Inventory by crop');
  expect([inventory.total, inventory.totals]).toEqual([3, ['2892.45']]);
  expect(await m.rows('Crops', ['Name', 'Tons harvested', 'Tons sold', 'Tons on hand'])).toEqual([
    ['Potatoes', 4027.75, 1800, 2227.75], ['Sweet corn', 838.8, 310.5, 528.3], ['Wheat', 136.4, null, 136.4]]);
  expect(await m.summaryOfReport('Harvest by crop, last 12 months')).toEqual({
    groups: [['Potatoes', 2, '4027.75'], ['Sweet corn', 2, '838.8'], ['Wheat', 1, '136.4']], total: [5, '5002.95'] });
  expect(await m.listOf('Harvest by farm unit')).toMatchObject({ total: 5, totals: ['5002.95'],
    groups: [['Circle 12', 2, '4027.75'], ['North 40', 1, '136.4'], ['South 80', 2, '838.8']] });

  const harvest = m.tables.get('Harvest')!;
  const unit = (await m.store.list(m.ctx, m.tables.get('Farm Units')!, { limit: 1 })).items[0]!;
  const crop = (await m.store.list(m.ctx, m.tables.get('Crops')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('Harvest entry')!,
    { [m.id(harvest, 'Farm unit')]: unit.id, [m.id(harvest, 'Crop')]: crop.id, [m.id(harvest, 'Tons')]: '12.5' });
  expect(saved.values[m.id(harvest, 'Date')]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('Farm units and yield in its second season: last season\'s harvest is out of the yield, and two crops on one unit read apart', async () => {
  const m = await make('farm-units');
  const harvest = m.tables.get('Harvest')!;
  const named = async (tableName: string, name: string) => (await m.store.list(m.ctx, m.tables.get(tableName)!, { limit: 200 })).items
    .find((r) => r.values[m.id(m.tables.get(tableName)!, 'Name')] === name)!.id;
  const circle = await named('Farm Units', 'Circle 12');
  const add = (date: string, crop: string, tons: string) => m.store.create(m.ctx, harvest,
    { [m.id(harvest, 'Date')]: date, [m.id(harvest, 'Farm unit')]: circle, [m.id(harvest, 'Crop')]: crop, [m.id(harvest, 'Tons')]: tons });
  // Last year's potatoes off Circle 12, and wheat on the same circle this summer, in rotation.
  await add('2025-10-03', await named('Crops', 'Potatoes'), '3900');
  await add('2026-07-30', await named('Crops', 'Wheat'), '250');
  const yields = await m.run('Yield per acre by farm unit and crop, last 12 months') as SummaryResult;
  expect(nested(yields.groups)[0]).toEqual(['Circle 12', 3, '34.222', '4277.75', [['Potatoes', 2, '32.222', '4027.75'], ['Wheat', 1, '2', '250']]]);
  // Every harvest ever entered is still on the unit and on hand by crop: those are totals, not a season's yield.
  expect((await m.rows('Farm Units', ['Name', 'Tons harvested']))[2]).toEqual(['Circle 12', 8177.75]);
  // A harvest's tons per acre is shown to three decimal places: 100.01 t off North 40's 40 acres is 2.5, not 2.50025.
  const north = await named('Farm Units', 'North 40');
  await m.store.create(m.ctx, harvest, { [m.id(harvest, 'Date')]: '2026-08-01', [m.id(harvest, 'Farm unit')]: north,
    [m.id(harvest, 'Crop')]: await named('Crops', 'Wheat'), [m.id(harvest, 'Tons')]: '100.01' });
  expect((await m.rows('Harvest', ['Tons', 'Tons per acre'])).find((r) => r[0] === 100.01)).toEqual([100.01, 2.5]);
  const after = await m.run('Yield per acre by farm unit and crop, last 12 months') as SummaryResult;
  expect(nested(after.groups)[1]).toEqual(['North 40', 2, '5.91', '236.41', [['Wheat', 2, '5.91', '236.41']]]);
});

test('Load sheets: net is worked out, loads this month by farm unit and by month are what the scale said, and the entry form saves a load', async () => {
  const m = await make('load-sheets');
  expect(await m.rows('Loads', ['Ticket', 'Date', 'Farm unit', 'Crop', 'Truck', 'Net (lb)', 'Net (tons)'])).toEqual([
    ['T-1001', '2026-12-08', 'North 40', 'Potatoes', 'Truck 1', 50120, 25.06], ['T-1002', '2026-12-08', 'North 40', 'Potatoes', 'Truck 2', 49380, 24.69],
    ['T-1003', '2026-12-08', 'South 80', 'Sweet corn', 'Truck 1', 31380, 15.69], ['T-0988', '2026-11-20', 'South 80', 'Sweet corn', 'Truck 2', 28840, 14.42]]);
  // Weights are kept in pounds; a farm unit's tons are its pounds total over 2,000, not a sum of rounded loads.
  expect(await m.rows('Farm Units', ['Name', 'Loads', 'Net hauled (lb)', 'Net hauled (tons)'])).toEqual([['North 40', 2, 99500, 49.75], ['South 80', 2, 60220, 30.11]]);
  expect(await m.summaryOfReport('Loads this month by farm unit')).toEqual({ groups: [['North 40', 2, '99500', '49750', '49.75'], ['South 80', 1, '31380', '31380', '15.69']], total: [3, '130880', '43626.6667', '65.44'] });
  expect(await m.summaryOfReport('Loads by month')).toEqual({ groups: [['November 2026', 1, '28840'], ['December 2026', 3, '130880']], total: [4, '159720'] });
  expect(await m.summaryOfReport('Loads by crop')).toEqual({ groups: [['Potatoes', 2, '99500', '49.75'], ['Sweet corn', 2, '60220', '30.11']], total: [4, '159720', '79.86'] });
  const month = await m.listOf('Loads this month');
  const loads = m.tables.get('Loads')!;
  expect([month.total, month.totals, month.records.map((r) => r.values[m.id(loads, 'Ticket')])]).toEqual([3, ['130880'], ['T-1001', 'T-1002', 'T-1003']]);

  const unit = (await m.store.list(m.ctx, m.tables.get('Farm Units')!, { limit: 1 })).items[0]!;
  const truck = (await m.store.list(m.ctx, m.tables.get('Trucks')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('Load entry')!,
    { [m.id(loads, 'Farm unit')]: unit.id, [m.id(loads, 'Truck')]: truck.id, [m.id(loads, 'Gross (lb)')]: '80000', [m.id(loads, 'Tare (lb)')]: '30000' });
  expect(saved.values[m.id(loads, 'Net (lb)')]).toBe(50000);
  expect(saved.values[m.id(loads, 'Net (tons)')]).toBe(25);
  // A load of 80,140 lb gross and 30,020 lb tare is 50,120 lb and 25.06 tons.
  const odd = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('Load entry')!,
    { [m.id(loads, 'Farm unit')]: unit.id, [m.id(loads, 'Truck')]: truck.id, [m.id(loads, 'Gross (lb)')]: '80140', [m.id(loads, 'Tare (lb)')]: '30020' });
  expect([odd.values[m.id(loads, 'Net (lb)')], odd.values[m.id(loads, 'Net (tons)')]]).toEqual([50120, 25.06]);
  // The farm unit's tons follow its pounds total (99,500 + 50,000 + 50,120 = 199,620 lb is 99.81 tons).
  expect(await m.rows('Farm Units', ['Name', 'Net hauled (lb)', 'Net hauled (tons)'])).toEqual([['North 40', 199620, 99.81], ['South 80', 60220, 30.11]]);
  // The entry form shows the net in pounds and then in tons.
  const form = (await readForm(m.h.pool, m.store, m.ctx, m.forms.get('Load entry')!)).form;
  expect(form.fields.map((e) => loads.fields.find((x) => x.id === e.fieldId)!.name)).toEqual(
    ['Farm unit', 'Crop', 'Truck', 'Ticket', 'Gross (lb)', 'Tare (lb)', 'Net (lb)', 'Net (tons)', 'Ticket photo', 'Date']);
});

/** Midday UTC on each day where a day counted from today most easily lands in a month or a year it should not. */
const AWKWARD_DAYS = ['2027-01-01', '2027-01-31', '2027-03-01', '2026-12-31'];

test('on the first and last day of a year and of a month, every template opens on tiles that are full and true: no example in the future, loads in this month and last month only, a season of harvest, work done this year', async () => {
  const h = await makeHarness();
  const month = (day: string) => new Date(`${day.slice(0, 7)}-01T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const lastMonth = (day: string) => month(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 2, 1)).toISOString());
  for (const today of AWKWARD_DAYS) {
    const now = new Date(`${today}T12:00:00Z`);
    for (const template of TEMPLATES) {
      const m = await make(template.id, h, now);
      // Every home tile has something to show.
      for (const r of template.reports.filter((x) => x.home)) {
        const shown = await m.run(r.name);
        const size = shown.kind === 'list' ? (shown as ListResult).total : (shown as SummaryResult).groups.length;
        expect(size, `${template.id} "${r.name}" on ${today}`).toBeGreaterThan(0);
      }
      // No example is dated after today.
      for (const t of template.tables) {
        // A work order may be due later; anything else dated is something that has happened.
        const dates = t.fields.filter((f) => f.type === 'date' && f.name !== 'Due').map((f) => f.name);
        for (const row of await m.rows(t.name, dates)) for (const d of row) if (d !== null) expect(d as string <= today, `${template.id} ${t.name}: ${String(d)} on ${today}`).toBe(true);
      }
      if (template.id === 'load-sheets') {
        expect((await m.summaryOfReport('Loads by month')).groups.map((g) => g[0])).toEqual([lastMonth(today), month(today)]);
        expect((await m.summaryOfReport('Loads this month by farm unit')).total[0]).toBe(3);
      }
      if (template.id === 'farm-units') {
        expect((await m.summaryOfReport('Harvest by crop, last 12 months')).total).toEqual([5, '5002.95']);
        // A season of every unit and crop, each harvest once: the yields of the first day the app is made, whatever day that is.
        const yields = await m.run('Yield per acre by farm unit and crop, last 12 months') as SummaryResult;
        expect(nested(yields.groups).map((g) => (g as unknown[]).slice(0, 3))).toEqual([['Circle 12', 2, '32.222'], ['North 40', 1, '3.41'], ['South 80', 2, '10.485']]);
      }
      if (template.id === 'equipment') {
        // The tires done today are this year's cost on every day of it; the seat cushion, due yesterday, is last year's on 1 January.
        expect((await m.summaryOfReport('Cost by machine this year')).groups.find((g) => g[0] === 'Kubota M7')?.[2]).toBe(today.endsWith('-01-01') ? '2480' : '2622');
        expect((await m.listOf('Overdue work orders')).total).toBe(2);
      }
    }
  }
  // Twenty-four apps are made, each with its examples and automations: past the default 20 s on a busy machine.
}, 90_000);

test('a template\'s examples are dated by the account\'s day, not by UTC\'s: in Los Angeles on the evening of the last day of a month, the loads are that day\'s and the month\'s report holds them', async () => {
  // 2026-12-01 03:00 UTC is 2026-11-30 19:00 in Los Angeles.
  const m = await make('load-sheets', undefined, new Date('2026-12-01T03:00:00Z'), 'America/Los_Angeles');
  expect(await m.rows('Loads', ['Ticket', 'Date'])).toEqual([
    ['T-1001', '2026-11-30'], ['T-1002', '2026-11-30'], ['T-1003', '2026-11-30'], ['T-0988', '2026-10-20']]);
  const month = await m.listOf('Loads this month');
  expect(month.total).toBe(3);
  expect(month.records.map((r) => r.values[m.id(m.tables.get('Loads')!, 'Ticket')])).toEqual(['T-1001', 'T-1002', 'T-1003']);
});

test('an example\'s day at its edges: a yearly day on that very day is today, the day before it is last year\'s, 29 February as today, and a day that is not in every month or year is the template\'s mistake', () => {
  const fail = (why: string): never => {
    throw new Error(why);
  };
  const cases: [Parameters<typeof exampleDay>[0], string, string][] = [
    [{ yearly: '10-02' }, '2026-10-02', '2026-10-02'],
    [{ yearly: '10-02' }, '2026-10-01', '2025-10-02'],
    [{ yearly: '10-02' }, '2026-10-03', '2026-10-02'],
    [{ yearly: '12-31' }, '2027-01-01', '2026-12-31'],
    [{ yearly: '01-01' }, '2027-01-01', '2027-01-01'],
    [{ yearly: '02-28' }, '2028-02-29', '2028-02-28'],
    [{ yearly: '03-01' }, '2028-02-29', '2027-03-01'],
    [{ days: 0 }, '2028-02-29', '2028-02-29'],
    [{ days: 1 }, '2028-02-29', '2028-03-01'],
    [{ days: -365 }, '2028-02-29', '2027-03-01'],
    [{ months: 0, day: 28 }, '2028-02-29', '2028-02-28'],
    [{ months: -1, day: 20 }, '2028-02-29', '2028-01-20'],
    [{ months: -1, day: 1 }, '2027-01-31', '2026-12-01'],
    [{ months: 1, day: 28 }, '2026-12-31', '2027-01-28'],
  ];
  expect(cases.map(([day, today]) => exampleDay(day, today, fail))).toEqual(cases.map(([, , want]) => want));
  for (const mistake of [{ yearly: '02-29' }, { yearly: '02-30' }, { yearly: '13-01' }, { yearly: '2-3' }, { months: 0, day: 29 }, { months: 0, day: 0 }, { months: 0, day: 1.5 }, { months: 0.5, day: 1 }]) {
    expect(() => exampleDay(mistake, '2028-02-29', fail)).toThrow();
  }
});

test('a template that fails at its last step leaves nothing behind: no app, no table in the account\'s area, no row of any kind', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize, { now: () => NOW, watch: h.outbox });
  for (const template of TEMPLATES) {
    await expect(applyTemplate(h.pool, store, owner, template, 'Mine', { now: () => NOW, after: async (client, ctx, made) => {
      // Everything is there to see inside the transaction, examples and all.
      const seen = await client.query<{ n: number }>('select count(*)::int as n from core.example_records');
      expect([made.examples > 0, seen.rows[0]!.n, ctx.appId]).toEqual([true, made.examples, made.app.id]);
      const automations = await client.query<{ n: number }>('select count(*)::int as n from core.automations');
      expect(automations.rows[0]!.n).toBe(template.automations?.length ?? 0);
      throw new Error('stop');
    } })).rejects.toThrow('stop');
    const left = await h.pool.query<{ n: string }>(
      `select (select count(*) from core.apps) + (select count(*) from core.tables) + (select count(*) from core.fields) + (select count(*) from core.forms)
            + (select count(*) from core.reports) + (select count(*) from core.app_home_reports) + (select count(*) from core.example_records)
            + (select count(*) from core.automations) + (select count(*) from core.automation_runs)
            + (select count(*) from pg_tables where schemaname = $1) as n`, [schemaName(owner.accountId)]);
    expect(left.rows[0]!.n).toBe('0');
  }
});

test('a database error in the home list while a template is applied is logged through the store\'s log, and leaves nothing', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const lines: unknown[][] = [];
  const store = new RecordStore(h.pool, authorize, { now: () => NOW, log: { warn: (...args) => { lines.push(args); } } });
  // The home list's statement finds a field gone, as when a design change pulls it away: the home page answers busy.
  await h.pool.query(`create function core.home_fails() returns trigger language plpgsql as $$
    begin raise exception 'column "c1" does not exist' using errcode = '42703'; end $$`);
  await h.pool.query('create trigger home_fails before insert on core.app_home_reports for each statement execute function core.home_fails()');
  await expect(applyTemplate(h.pool, store, owner, templateOf('equipment')!, 'Shop', { now: () => NOW }))
    .rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  expect(lines).toEqual([[{ pgCode: '42703', pgMessage: 'column "c1" does not exist' }, 'home page answered busy']]);
  expect((await h.pool.query('select 1 from core.apps')).rowCount).toBe(0);
});

test('two requests for one name at once make one app, and the other is told the name is taken; a template over an existing name makes nothing', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const post = (payload: object) => h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload });
  const both = await Promise.all([post({ name: 'Shop', template: 'equipment' }), post({ name: 'shop', template: 'load-sheets' })]);
  expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect(both.find((r) => r.statusCode === 409)!.json().error.message).toMatch(/^An app named "(Shop|shop)" already exists$/);
  const again = await post({ name: 'SHOP', template: 'farm-units' });
  expect([again.statusCode, again.json()]).toEqual([409, { error: { code: 'conflict', message: 'An app named "SHOP" already exists' } }]);
  expect((await h.pool.query('select 1 from core.apps')).rowCount).toBe(1);
  const tables = await h.pool.query<{ n: number }>('select count(*)::int as n from core.tables');
  expect([2, 4]).toContain(tables.rows[0]!.n);
});

test('templates over HTTP: the list for anyone signed in; an app from one for the owner only; an unknown template makes nothing; no template is today\'s empty app', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const member = await h.invitedMember(owner.cookie, 'member@example.com');
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const listed = await as(member.cookie)('GET', '/api/templates');
  expect([listed.statusCode, listed.json()]).toEqual([200, TEMPLATES.map(summaryOf)]);
  expect(listed.json()[0]).toEqual({
    id: 'equipment', name: 'Equipment and work orders', appName: 'Shop',
    about: 'Keep a list of your machines and the work done on each, and see what is due, what is overdue and what each machine has cost.',
    makes: ['Tables: Equipment, Work Orders', 'Form: New work order',
      'Reports: Open work orders by machine, Overdue work orders, Cost by machine this year, Open work orders by status, My open work orders',
      'Automation: Tell the shop about overdue work orders',
      '8 example records you can remove in one step'] });
  expect(listed.json().map((t: { makes: string[] }) => t.makes.filter((line) => /^Automations?: /.test(line)))).toEqual([
    ['Automation: Tell the shop about overdue work orders'], [], ['Automation: Add a load to its farm unit\'s inventory']]);
  expect(listed.json().map((t: { makes: string[] }) => t.makes.at(-1))).toEqual([
    '8 example records you can remove in one step', '11 example records you can remove in one step', '10 example records you can remove in one step']);
  expect((await as()('GET', '/api/templates')).statusCode).toBe(401);

  for (const template of ['nope', '', 7, {}, ['equipment'], 'Equipment']) {
    const res = await as(owner.cookie)('POST', '/api/apps', { name: 'Shop', template });
    expect([res.statusCode, res.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { template: 'Choose one of the templates, or start empty' } } }]);
  }
  const blank = await as(owner.cookie)('POST', '/api/apps', { name: ' ', template: 'equipment' });
  expect(blank.json().error.fields).toEqual({ name: "App name can't be blank" });
  const refused = await as(member.cookie)('POST', '/api/apps', { name: 'Shop', template: 'equipment' });
  expect([refused.statusCode, refused.json().error.message]).toEqual([403, 'Only the account owner can create apps']);
  expect((await h.pool.query('select 1 from core.apps')).rowCount).toBe(0);

  const made = await as(owner.cookie)('POST', '/api/apps', { name: 'Shop', template: 'equipment' });
  expect([made.statusCode, Object.keys(made.json()).sort(), made.json().name]).toEqual([201, ['id', 'name'], 'Shop']);
  const tables = await as(owner.cookie)('GET', `/api/apps/${made.json().id}/tables`);
  expect(tables.json().map((t: TableDef) => t.name)).toEqual(['Equipment', 'Work Orders']);
  for (const body of [{ name: 'Empty' }, { name: 'Empty too', template: null }]) {
    const empty = await as(owner.cookie)('POST', '/api/apps', body);
    expect([empty.statusCode, (await as(owner.cookie)('GET', `/api/apps/${empty.json().id}/tables`)).json()]).toEqual([201, []]);
  }
});

test('no template names a record: no form gives a link a default, and no report filters by a link', () => {
  // What a field holds: a lookup holds what the field it shows holds, so a lookup of a link names a record as the link does.
  const kind = (t: TemplateDef, table: string, field: string): string => {
    const own = t.tables.find((x) => x.key === table)!.fields.find((f) => f.name === field)!;
    if (own.type !== 'lookup') return own.type;
    const link = t.tables.find((x) => x.key === table)!.fields.find((f) => f.name === own.link)!;
    return link.type === 'link' ? kind(t, link.to, own.field) : link.type;
  };
  for (const t of TEMPLATES) {
    for (const form of t.forms) for (const e of form.fields) if (e.default !== undefined) expect([t.id, e.field, kind(t, form.table, e.field)]).not.toContain('link');
    for (const r of t.reports) for (const c of r.conditions ?? []) expect([t.id, r.name, kind(t, r.table, c.field)]).not.toContain('link');
    for (const a of t.automations ?? []) for (const c of a.conditions ?? []) expect([t.id, a.name, kind(t, a.table, c.field)]).not.toContain('link');
    // Nor a person: a condition on a person field asks only for the reader, or for none.
    for (const r of t.reports) {
      for (const c of r.conditions ?? []) {
        if (kind(t, r.table, c.field) === 'user') expect([t.id, r.name, c.op]).toEqual([t.id, r.name, expect.stringMatching(/^(isMe|isNotMe|empty|notEmpty)$/)]);
      }
    }
    // An automation is no person, so its conditions on a person field ask only whether it holds anyone.
    for (const a of t.automations ?? []) {
      for (const c of a.conditions ?? []) {
        if (kind(t, a.table, c.field) === 'user') expect([t.id, a.name, c.op]).toEqual([t.id, a.name, expect.stringMatching(/^(empty|notEmpty)$/)]);
      }
    }
    expect(new Set(t.tables.map((x) => x.key)).size).toBe(t.tables.length);
  }
});

test('Load sheets makes its automation on, as one saved by hand: the examples did not set it off, and a load of 50,000 lb net added afterwards leaves its farm unit\'s inventory at 50,000', async () => {
  // The examples go into tables made in the template's own transaction, the one way that reads no automation, each table once.
  const watched = vi.spyOn(RecordStore.prototype, 'bulkAdd');
  const madeHere = vi.spyOn(RecordStore.prototype, 'bulkAddToTableMadeHere');
  const m = await make('load-sheets');
  expect([watched.mock.calls.length, madeHere.mock.calls.length]).toEqual([0, 4]);
  watched.mockRestore();
  madeHere.mockRestore();
  const units = m.tables.get('Farm Units')!;
  const loads = m.tables.get('Loads')!;
  const listed = await listAutomations(m.h.pool, m.ctx);
  expect(listed).toEqual([{ id: expect.any(String), tableId: loads.id, tableName: 'Loads', name: 'Add a load to its farm unit\'s inventory',
    trigger: 'added', enabled: true, offReason: null, failedInARow: 0 }]);
  expect((await readAutomation(m.h.pool, m.store, m.ctx, listed[0]!.id)).automation).toMatchObject({
    trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
    actions: [{ kind: 'update', linkFieldId: m.id(loads, 'Farm unit'), values: [{ fieldId: m.id(units, 'Inventory (lb)'), source: { from: 'increase', fieldId: m.id(loads, 'Net (lb)') } }] }] });
  // Made after the examples, it was not there to be set off by them: the examples came with the app, not into the farm units' inventory.
  expect(await runsOf(m.h)).toEqual([]);
  expect(await m.rows('Farm Units', ['Name', 'Acres', 'Inventory (lb)'])).toEqual([['North 40', 40, null], ['South 80', 80, null]]);

  const north = (await m.store.list(m.ctx, units, { limit: 1 })).items[0]!;
  const truck = (await m.store.list(m.ctx, m.tables.get('Trucks')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('Load entry')!,
    { [m.id(loads, 'Farm unit')]: north.id, [m.id(loads, 'Truck')]: truck.id, [m.id(loads, 'Gross (lb)')]: '80000', [m.id(loads, 'Tare (lb)')]: '30000' });
  expect(saved.values[m.id(loads, 'Net (lb)')]).toBe(50000);
  expect(await runsOf(m.h)).toEqual([{ automation_id: listed[0]!.id, record_id: saved.id, status: 'queued' }]);
  expect(await m.h.worker.drain()).toBe(1);
  expect(await m.rows('Farm Units', ['Name', 'Inventory (lb)'])).toEqual([['North 40', 50000], ['South 80', null]]);
});

test('Remove the example records keeps an example farm unit whose inventory an added load raised, as one that was changed, and says so', async () => {
  const m = await make('load-sheets');
  const units = m.tables.get('Farm Units')!;
  const loads = m.tables.get('Loads')!;
  const trucks = m.tables.get('Trucks')!;
  const north = (await m.store.list(m.ctx, units, { limit: 1 })).items[0]!;
  // The person's own truck, so that the only example the load holds on to is the farm unit it raised.
  const mine = await m.store.create(m.ctx, trucks, { [m.id(trucks, 'Name')]: 'Truck 9' });
  await m.store.create(m.ctx, loads, { [m.id(loads, 'Farm unit')]: north.id, [m.id(loads, 'Truck')]: mine.id, [m.id(loads, 'Gross (lb)')]: '80000', [m.id(loads, 'Tare (lb)')]: '30000' });
  await m.h.worker.drain();
  expect((await m.store.get(m.ctx, units, north.id)).version).toBe(2);
  const ran = await runsOf(m.h);
  expect(ran).toEqual([expect.objectContaining({ status: 'done' })]);
  // An example is unchanged exactly while it is at version 1, whoever changed it: the automation's change counts as a person's would.
  const removed = await removeExamples(m.h.pool, m.store, m.ctx);
  expect(removed).toEqual({ removed: 9, changed: 1, linked: 0 });
  expect(examplesRemovedText(removed)).toBe('Removed 9 example records. 1 was kept because it was changed.');
  // Deleting the example loads sets nothing off, and takes nothing off the inventory: they never added to it.
  expect(await runsOf(m.h)).toEqual(ran);
  expect(await m.h.worker.drain()).toBe(0);
  expect(await m.rows('Farm Units', ['Name', 'Inventory (lb)'])).toEqual([['North 40', 50000]]);
  expect(await m.rows('Trucks', ['Name'])).toEqual([['Truck 9']]);
});

test('Equipment and work orders makes its overdue email off; turned on with one press, each morning at 06:00 it emails the person a late work order is assigned to, and an unassigned one sends nothing and fails nothing', async () => {
  const h = await makeHarness({ now: () => NOW });
  const m = await make('equipment', h);
  const orders = m.tables.get('Work Orders')!;
  const listed = await listAutomations(m.h.pool, m.ctx);
  expect(listed).toEqual([{ id: expect.any(String), tableId: orders.id, tableName: 'Work Orders', name: 'Tell the shop about overdue work orders',
    trigger: 'schedule', enabled: false, offReason: null, failedInARow: 0 }]);
  const made = (await readAutomation(m.h.pool, m.store, m.ctx, listed[0]!.id)).automation;
  expect(made).toMatchObject({ version: 1, enabled: false,
    trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
    filter: { match: 'all', conditions: [
      { fieldId: m.id(orders, 'Due'), op: 'before', value: { period: 'today' } },
      { fieldId: m.id(orders, 'Status'), op: 'isNot', value: 'Done' },
      { fieldId: m.id(orders, 'Assigned to'), op: 'notEmpty', value: null }] },
    actions: [{ kind: 'email', to: [{ kind: 'person', fieldId: m.id(orders, 'Assigned to') }], subject: 'Overdue: {Title}', body: 'Machine: {Equipment}\nDue: {Due}' }] });
  expect(await runsOf(m.h)).toEqual([]);

  // One press: the automation saved again as it is, on.
  const { name, trigger, filter, actions } = made;
  expect(await updateAutomation(m.h.pool, m.store, m.ctx, made.id, { name, enabled: true, trigger, filter, actions, version: 1 })).toMatchObject({ enabled: true, version: 2 });
  // Two work orders are overdue and open: the leak, due three days ago, is given to the owner; the seat cushion, due yesterday, to nobody.
  const leak = (await m.store.list(m.ctx, orders, { limit: 1 })).items[0]!;
  await m.store.update(m.ctx, orders, leak.id, leak.version, { [m.id(orders, 'Assigned to')]: m.owner.userId });
  const email = (await m.h.pool.query<{ email: string }>('select email from core.users where id = $1', [m.owner.userId])).rows[0]!.email;
  const before = m.h.mailer.sent.length;
  expect(await tickWindow(m.h.pool, quiet, new Date('2026-12-09T05:59:00Z'), new Date('2026-12-09T06:00:00Z'), m.ctx.appId)).toBe(1);
  expect(await m.h.worker.drain()).toBe(2);
  expect(m.h.mailer.sent.slice(before)).toEqual([{ to: email, fromName: expect.any(String), subject: 'Overdue: Hydraulic leak at the rear remote',
    text: 'Machine: JD 8245R\nDue: 2026-12-05\n\nSent by the automation "Tell the shop about overdue work orders" in the Shop app.' }]);
  const log = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs;
  expect(log.map((r) => [r.record?.label ?? null, r.status, r.outcomes.map((o) => o.text)])).toEqual([
    ['Hydraulic leak at the rear remote', 'done', [`Sent to ${email}.`]], [null, 'done', ['1 record matched. It has a run of its own.']]]);
});
