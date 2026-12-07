// shared/test/reports.test.ts
import { expect, test } from 'vitest';
import {
  CHART_NAMES, CHART_TYPES, COUNT_NAME, EMPTY_GROUP, HOME_MESSAGES, REPORT_LIMITS, REPORT_MESSAGES, TOTAL_NAMES, checkReport, describeReport, groupLabel, problemPlace, reportFieldUses,
  reportNameTaken, reportsUseField,
} from '../src/reports.js';
import type { ReportBody } from '../src/types.js';
import { field, formula, orders, tables, withFields } from './scope.js';

const wo = withFields(orders, field('wo', 'photos', 'Photos', 'attachment', null, 11));
const check = (body: unknown, mode: 'save' | 'run' = 'save') => checkReport(body, wo, tables, mode);
const none = { match: 'all', conditions: [] };
const open: ReportBody = {
  kind: 'list', filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'isNot', value: 'Done' }] },
  columns: ['notes', 'machine', 'opened', 'total'], sort: [{ fieldId: 'opened', dir: 'asc' }],
  groupBy: { fieldId: 'machine', bucket: null, dir: 'asc' }, totals: [{ fieldId: 'total', fn: 'sum' }],
};

test('the limits and messages of reports are stated once', () => {
  expect(REPORT_LIMITS).toEqual({
    maxReports: 100, maxColumns: 30, maxSortLevels: 3, maxTotals: 20, maxGroupLevels: 2, maxValues: 5, maxGroups: 1000, pageSize: 100,
    chartGroups: 50, chartSeries: 8, chartAcross: 12, homeReports: 8, tileRecords: 5, tileGroups: 8,
    maxExportRecords: 50_000, exportBatch: 500, maxPrintRecords: 2_000, exportsAtOnce: 3,
  });
  expect(REPORT_MESSAGES).toEqual({
    kind: 'Choose a list or a summary', columns: 'Choose the fields to show', columnGone: 'A field shown is no longer in this table.',
    columnsTooMany: 'Show up to 30 fields',
    columnOnce: 'A field can be shown only once', sortTooMany: 'Sort by up to 3 fields', sortField: "Records can't be sorted by this field",
    dir: 'Choose ascending or descending', groupField: "Records can't be grouped by this field", bucket: 'Choose day, week, month, quarter or year',
    groupsNeeded: 'Group by one or two fields', totalField: 'Only a field that holds numbers can be totalled',
    totalFn: 'Choose sum, average, smallest or largest', totalsTooMany: 'Add up to 20 totals', totalNotShown: 'Show the field to total it',
    totalOnce: 'Each total can be added only once', valuesTooMany: 'Add up to 5 values', notAList: 'Give these as a list',
    needsFixing: 'This report needs changing before it can run.', tooSlow: 'This report took too long to run. Narrow its filter and try again.',
    changed: 'Someone else saved this report while you were changing it.', tooManyReports: 'A table can have up to 100 reports',
    truncated: 'Showing the first 1,000 groups. Narrow the filter to see the rest.', noRecords: 'No records match this report.',
    order: "Give every one of this table's reports, each once", page: 'Choose a page number from 1',
    chartType: 'Choose a bar, line or pie chart', chartValue: 'Choose what the chart shows',
    chartPieGroups: 'A pie chart needs a summary with one grouping', chartPieValue: 'A pie chart can show the count or a sum',
    chartStack: 'With two groupings a bar chart can show the count or a sum', size: 'Choose a page size from 1 to 100',
    exportFormat: 'Choose a CSV file or an Excel file',
    exportTooMany: 'This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.',
    exportTruncated: "This summary has more than 1,000 groups, so it can't be exported whole. Narrow its filter and try again.",
    exportUnmade: "The file couldn't be made right now. Try again later.",
    exportBusy: 'Other files are being made right now. Try again in a moment.',
  });
  expect(HOME_MESSAGES).toEqual({ reports: 'Choose reports of this app, each once', tooMany: 'Show up to 8 reports on the home page', changed: 'Someone else changed the home page while you were choosing.' });
  expect([CHART_TYPES.map((t) => CHART_NAMES[t]), COUNT_NAME]).toEqual([['Bar chart', 'Line chart', 'Pie chart'], 'Count of records']);
  expect([reportNameTaken('Open work orders'), reportsUseField(['Open work orders', 'Overdue'])])
    .toEqual(['A report named "Open work orders" already exists', 'Reports depend on this field: Open work orders, Overdue']);
  expect(TOTAL_NAMES).toEqual({ sum: 'Sum', avg: 'Average', min: 'Smallest', max: 'Largest' });
});

test('a list report: its fields, up to three sorts, one grouping and totals of the number fields it shows', () => {
  expect(check(open)).toEqual({ ok: true, report: open });
  expect(check({ kind: 'list', filter: none, columns: ['notes'] })).toEqual({ ok: true, report: { kind: 'list', filter: none, columns: ['notes'], sort: [], groupBy: null, totals: [] } });
  expect(check({ ...open, groupBy: { fieldId: 'opened', dir: 'desc' } })).toMatchObject({ ok: true, report: { groupBy: { fieldId: 'opened', bucket: 'day', dir: 'desc' } } });
  expect(check({ ...open, sort: [1, 2, 3].map(() => ({ fieldId: 'hours', dir: 'asc' })) }).ok).toBe(true);
  const refusals: [object, Record<string, string>][] = [
    [{ ...open, columns: [] }, { columns: REPORT_MESSAGES.columns }],
    [{ ...open, columns: ['notes', 'sn'] }, { columns: REPORT_MESSAGES.columnGone }],
    [{ ...open, columns: ['notes', 7] }, { columns: REPORT_MESSAGES.columns }],
    [{ ...open, columns: ['notes', 'notes'], totals: [] }, { columns: REPORT_MESSAGES.columnOnce }],
    [{ ...open, columns: Array.from({ length: 31 }, () => 'notes'), totals: [] }, { columns: REPORT_MESSAGES.columnsTooMany }],
    [{ ...open, sort: [{ fieldId: 'photos', dir: 'asc' }, { fieldId: 'hours', dir: 'up' }] }, { 'sort.0': REPORT_MESSAGES.sortField, 'sort.1': REPORT_MESSAGES.dir }],
    [{ ...open, sort: [1, 2, 3, 4].map(() => ({ fieldId: 'hours', dir: 'asc' })) }, { sort: REPORT_MESSAGES.sortTooMany }],
    [{ ...open, groupBy: { fieldId: 'photos', dir: 'asc' } }, { groupBy: REPORT_MESSAGES.groupField }],
    [{ ...open, groupBy: { fieldId: 'notes', bucket: 'month', dir: 'asc' } }, { groupBy: REPORT_MESSAGES.bucket }],
    [{ ...open, groupBy: { fieldId: 'opened', bucket: 'decade', dir: 'asc' } }, { groupBy: REPORT_MESSAGES.bucket }],
    [{ ...open, totals: [{ fieldId: 'notes', fn: 'sum' }, { fieldId: 'total', fn: 'median' }] }, { 'totals.0': REPORT_MESSAGES.totalField, 'totals.1': REPORT_MESSAGES.totalFn }],
    [{ ...open, totals: [{ fieldId: 'hours', fn: 'sum' }] }, { 'totals.0': REPORT_MESSAGES.totalNotShown }],
    [{ ...open, totals: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'sum' }] }, { totals: REPORT_MESSAGES.totalOnce }],
    [{ ...open, sort: 'opened' }, { sort: REPORT_MESSAGES.notAList }],
    [{ ...open, kind: 'chart' }, { kind: REPORT_MESSAGES.kind }],
    [{ ...open, filter: { match: 'all', conditions: [{ fieldId: 'hours', op: 'eq', value: 'x' }] } }, { 'filter.0': 'Enter a number' }],
  ];
  for (const [body, problems] of refusals) expect(check(body), JSON.stringify(body)).toEqual({ ok: false, problems });
});

test('a summary report: one or two groupings and up to five values', () => {
  const loads = { kind: 'summary', filter: { match: 'all', conditions: [{ fieldId: 'opened', op: 'is', value: { period: 'thisMonth' } }] },
    groups: [{ fieldId: 'machine', dir: 'asc' }, { fieldId: 'opened', dir: 'asc' }],
    values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'avg' }] };
  expect(check(loads)).toEqual({ ok: true, report: { ...loads,
    groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }, { fieldId: 'opened', bucket: 'day', dir: 'asc' }] } });
  expect(check({ ...loads, values: undefined })).toMatchObject({ ok: true, report: { values: [] } });
  const fns = ['sum', 'avg', 'min', 'max'] as const;
  const six = [...fns.map((fn) => ({ fieldId: 'total', fn })), { fieldId: 'hours', fn: 'sum' }, { fieldId: 'hours', fn: 'avg' }];
  expect(check({ ...loads, values: six.slice(0, 5) }).ok).toBe(true);
  expect(check({ ...loads, values: six })).toEqual({ ok: false, problems: { values: REPORT_MESSAGES.valuesTooMany } });
  expect(check({ ...loads, groups: [] })).toEqual({ ok: false, problems: { groups: REPORT_MESSAGES.groupsNeeded } });
  expect(check({ ...loads, groups: [1, 2, 3].map(() => ({ fieldId: 'notes', dir: 'asc' })) })).toEqual({ ok: false, problems: { groups: REPORT_MESSAGES.groupsNeeded } });
  expect(check({ ...loads, groups: [{ fieldId: 'photos', dir: 'asc' }] })).toEqual({ ok: false, problems: { 'groups.0': REPORT_MESSAGES.groupField } });
  expect(check({ ...loads, values: [{ fieldId: 'opened', fn: 'max' }] })).toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField } });
});

test('what a report depends on and what it only shows', () => {
  const uses = reportFieldUses(open);
  expect([[...uses.uses].sort(), [...uses.shows].sort()]).toEqual([['machine', 'opened', 'status', 'total'], ['notes']]);
  const summary: ReportBody = { kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }], values: [{ fieldId: 'hours', fn: 'sum' }] };
  expect([[...reportFieldUses(summary).uses].sort(), [...reportFieldUses(summary).shows]]).toEqual([['hours', 'machine'], []]);
});

test('groups are named as people read them', () => {
  expect([groupLabel(null, 'text', null), groupLabel(true, 'checkbox', null), groupLabel(false, 'checkbox', null), groupLabel('12.5', 'number', null),
    groupLabel('2026-11-01', 'date', 'month'), groupLabel('2026-11-29', 'date', 'week'), groupLabel('2026-11-30', 'date', null)])
    .toEqual([EMPTY_GROUP, 'Yes', 'No', '12.5', 'November 2026', 'Week of 2026-11-29', '2026-11-30']);
  expect(EMPTY_GROUP).toBe('(empty)');
});

test('a person\'s group is never named by their id: the statement that groups names it; given only the id, it is someone no longer in the app', () => {
  const id = '0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
  expect([groupLabel(id, 'user', null), groupLabel(null, 'user', null)]).toEqual(['a person no longer in this app', EMPTY_GROUP]);
});

test('a report in plain words', () => {
  const overdue: ReportBody = { ...open, filter: { match: 'all', conditions: [...open.filter.conditions, { fieldId: 'opened', op: 'onOrBefore', value: { period: 'today' } }] } };
  expect(describeReport(overdue, wo)).toBe('Work Orders where Status is not Done and Opened is on or before today, grouped by Equipment, sorted by Opened');
  expect(describeReport({ kind: 'list', filter: { match: 'all', conditions: [] }, columns: ['notes'], sort: [{ fieldId: 'opened', dir: 'desc' }, { fieldId: 'hours', dir: 'asc' }], groupBy: null, totals: [] }, wo))
    .toBe('Work Orders, sorted by Opened (descending), then Hours');
  expect(describeReport({ kind: 'summary', filter: { match: 'all', conditions: [{ fieldId: 'opened', op: 'is', value: { period: 'thisMonth' } }] },
    groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }, { fieldId: 'opened', bucket: 'day', dir: 'asc' }],
    values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'avg' }] }, wo))
    .toBe('Work Orders where Opened is this month, grouped by Equipment and Opened (by day), showing the count, the sum of Total and the average of Total');
});

test('where a problem is, in words', () => {
  expect(['filter', 'filter.1', 'sort.0', 'groupBy', 'groups.1', 'totals.0', 'values.2', 'columns', 'name'].map(problemPlace))
    .toEqual(['Filter', 'Condition 2', 'Sort 1', 'Grouping', 'Grouping 2', 'Total 1', 'Value 3', 'Fields shown', 'name']);
});

test('nothing throws, whatever is sent, and nothing inherited is found', () => {
  const hostile: unknown[] = [undefined, null, 7, 'list', [], [1], () => 1, JSON.parse('{"__proto__":{"kind":"list"}}'),
    { kind: 'constructor' }, { kind: 7 }, { kind: 'list', columns: 'notes', filter: none }, { kind: 'list', filter: none, columns: ['notes'], sort: [null, 3, 'x'] },
    { kind: 'list', filter: none, columns: ['constructor', '__proto__'] }, { kind: 'list', filter: none, columns: ['notes'], groupBy: 'opened' },
    { kind: 'list', filter: none, columns: ['notes'], totals: [{ fieldId: 'total', fn: 'constructor' }, { fieldId: '__proto__', fn: 'sum' }] },
    { kind: 'summary', filter: none, groups: 'machine' }, { kind: 'summary', filter: none, groups: [null], values: {} },
    { kind: 'summary', filter: null, groups: [{ fieldId: 'opened', dir: 'asc', bucket: 'toString' }], values: [[]] }];
  for (const body of hostile) for (const mode of ['save', 'run'] as const) {
    const out = checkReport(body, wo, tables, mode);
    expect(out.ok).toBe(false);
  }
  expect(check(JSON.parse('{"kind":"list","filter":{"match":"all","conditions":[]},"columns":["notes"],"__proto__":{"sort":7},"extra":1}')))
    .toEqual({ ok: true, report: { kind: 'list', filter: none, columns: ['notes'], sort: [], groupBy: null, totals: [] } });
  expect(check({ kind: 'list', filter: none, columns: ['notes'], extra: 1, groupBy: null, sort: null, totals: undefined })).toMatchObject({ ok: true });
});

test('the limits, at the edge and one past it', () => {
  const extra = [field('wo', 'n0', 'N0', 'number', null, 50)];
  const fields = Array.from({ length: 30 }, (_, n) => field('wo', `x${n}`, `X${n}`, 'text', null, 20 + n));
  const big = withFields(orders, ...fields, ...extra);
  const run = (body: unknown) => checkReport(body, big, tables, 'save');
  const ids = fields.map((f) => f.id);
  const numbers = ['hours', 'rate', 'parts', 'total', 'n0'];
  const twenty = numbers.flatMap((fieldId) => (['sum', 'avg', 'min', 'max'] as const).map((fn) => ({ fieldId, fn })));
  expect(run({ kind: 'list', filter: none, columns: ids }).ok).toBe(true);
  expect(run({ kind: 'list', filter: none, columns: [...ids, 'notes'] })).toEqual({ ok: false, problems: { columns: REPORT_MESSAGES.columnsTooMany } });
  expect(run({ kind: 'list', filter: none, columns: numbers, totals: twenty }).ok).toBe(true);
  expect(run({ kind: 'list', filter: none, columns: numbers, totals: [...twenty, { fieldId: 'hours', fn: 'sum' }] })).toEqual({ ok: false, problems: { totals: REPORT_MESSAGES.totalsTooMany } });
  expect(run({ kind: 'list', filter: none, columns: numbers, totals: [twenty[0], twenty[0]] })).toEqual({ ok: false, problems: { totals: REPORT_MESSAGES.totalOnce } });
  const conditions = Array.from({ length: 21 }, () => ({ fieldId: 'notes', op: 'empty', value: null }));
  expect(run({ kind: 'list', filter: { match: 'all', conditions: conditions.slice(0, 20) }, columns: ['notes'] }).ok).toBe(true);
  expect(run({ kind: 'list', filter: { match: 'all', conditions }, columns: ['notes'] }).ok).toBe(false);
});

test('a stored report against a table that has changed answers with problems under their places', () => {
  const stored: ReportBody = { kind: 'list', filter: { match: 'all', conditions: [{ fieldId: 'gone', op: 'is', value: 'x' }] },
    columns: ['notes', 'total'], sort: [{ fieldId: 'gone', dir: 'asc' }], groupBy: { fieldId: 'gone', bucket: null, dir: 'asc' },
    totals: [{ fieldId: 'total', fn: 'sum' }] };
  expect(check(stored, 'run')).toEqual({ ok: false, problems: { 'filter.0': 'Choose a field of this table', 'sort.0': REPORT_MESSAGES.sortField, groupBy: REPORT_MESSAGES.groupField } });
  const asText = withFields({ ...orders, fields: orders.fields.filter((f) => f.id !== 'total') },
    formula('wo', 'total', 'Total', { k: 'str', v: 'x' }, 'text', '"x"', 10));
  const ok: ReportBody = { ...stored, filter: none as ReportBody['filter'], sort: [], groupBy: null };
  expect(checkReport(ok, asText, tables, 'run')).toEqual({ ok: false, problems: { 'totals.0': REPORT_MESSAGES.totalField } });
  const noColumn: ReportBody = { ...ok, columns: ['notes', 'deleted'] };
  expect(check(noColumn, 'run')).toEqual({ ok: false, problems: { columns: REPORT_MESSAGES.columnGone } });
  const summary: ReportBody = { kind: 'summary', filter: none as ReportBody['filter'], groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }], values: [{ fieldId: 'total', fn: 'sum' }] };
  expect(checkReport(summary, asText, tables, 'run')).toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField } });
});

test('totals are judged against the shown fields only when those are sound', () => {
  expect(check({ ...open, columns: ['notes', 'notes'], totals: [{ fieldId: 'hours', fn: 'sum' }] })).toEqual({ ok: false, problems: { columns: REPORT_MESSAGES.columnOnce } });
});

test('every place a problem can come from has words, and a descending date reads in full', () => {
  const places = ['kind', 'filter', 'filter.0', 'columns', 'sort', 'sort.2', 'groupBy', 'totals', 'totals.19', 'groups', 'groups.1', 'values', 'values.4'];
  expect(places.map(problemPlace)).toEqual(['Kind', 'Filter', 'Condition 1', 'Fields shown', 'Sorting', 'Sort 3', 'Grouping', 'Totals', 'Total 20', 'Groupings', 'Grouping 2', 'Values', 'Value 5']);
  expect(['constructor', '__proto__', 'filter.x'].map(problemPlace)).toEqual(['constructor', '__proto__', 'filter.x']);
  expect(describeReport({ kind: 'summary', filter: { match: 'any', conditions: [] }, groups: [{ fieldId: 'opened', bucket: 'month', dir: 'desc' }, { fieldId: 'zzz', bucket: null, dir: 'asc' }], values: [] }, wo))
    .toBe('Work Orders, grouped by Opened (by month, descending) and A field no longer in this table, showing the count');
  expect(describeReport({ kind: 'summary', filter: none as ReportBody['filter'], groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }], values: [{ fieldId: 'hours', fn: 'min' }, { fieldId: 'hours', fn: 'max' }] }, wo))
    .toBe('Work Orders, grouped by Equipment, showing the count, the smallest of Hours and the largest of Hours');
});

// A summary's chart.
const byMachine = { kind: 'summary', filter: none, groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }],
  values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'avg' }] };
const twoLevels = { ...byMachine, groups: [...byMachine.groups, { fieldId: 'opened', bucket: 'month', dir: 'asc' }] };

test('a summary can be drawn as a bar, line or pie chart of its count or of one of its values', () => {
  for (const type of ['bar', 'line', 'pie'] as const) {
    for (const value of [0, 1]) expect(check({ ...byMachine, chart: { type, value } })).toEqual({ ok: true, report: { ...byMachine, chart: { type, value } } });
  }
  // The average can be a bar or a line; with two groupings a line has one line for each second-level group.
  expect(check({ ...byMachine, chart: { type: 'bar', value: 2 } }).ok).toBe(true);
  expect(check({ ...twoLevels, chart: { type: 'line', value: 2 } }).ok).toBe(true);
  expect(check({ ...twoLevels, chart: { type: 'bar', value: 1 } }).ok).toBe(true);
  // Only the chart's own keys are stored, and a summary with no chart is stored without one.
  expect(check({ ...byMachine, chart: { type: 'bar', value: 0, colour: 'red' } })).toEqual({ ok: true, report: { ...byMachine, chart: { type: 'bar', value: 0 } } });
  for (const chart of [undefined, null]) {
    expect(check({ ...byMachine, chart })).toEqual({ ok: true, report: byMachine });
  }
  // A list has no chart: one sent with it is not kept.
  const out = check({ ...open, chart: { type: 'pie', value: 9 } });
  expect(out).toEqual({ ok: true, report: open });
});

test('a chart that does not fit its summary is refused under the Chart part', () => {
  const refusals: [unknown, unknown, string][] = [
    [byMachine, { type: 'area', value: 0 }, REPORT_MESSAGES.chartType],
    [byMachine, 'bar', REPORT_MESSAGES.chartType],
    [byMachine, ['bar'], REPORT_MESSAGES.chartType],
    [byMachine, 7, REPORT_MESSAGES.chartType],
    [byMachine, { type: 'constructor', value: 0 }, REPORT_MESSAGES.chartType],
    [byMachine, Object.create({ type: 'bar', value: 0 }), REPORT_MESSAGES.chartType],
    [byMachine, { type: 'bar' }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: 3 }, REPORT_MESSAGES.chartValue],       // the summary has two values
    [byMachine, { type: 'bar', value: -1 }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: 1.5 }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: '1' }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: NaN }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: 6 }, REPORT_MESSAGES.chartValue],
    [byMachine, Object.assign(Object.create({ value: 0 }), { type: 'bar' }), REPORT_MESSAGES.chartValue],
    [{ ...byMachine, values: [] }, { type: 'line', value: 1 }, REPORT_MESSAGES.chartValue],
    [twoLevels, { type: 'pie', value: 0 }, REPORT_MESSAGES.chartPieGroups],
    [byMachine, { type: 'pie', value: 2 }, REPORT_MESSAGES.chartPieValue],    // an average
    [{ ...byMachine, values: [{ fieldId: 'total', fn: 'min' }] }, { type: 'pie', value: 1 }, REPORT_MESSAGES.chartPieValue],
    [{ ...byMachine, values: [{ fieldId: 'total', fn: 'max' }] }, { type: 'pie', value: 1 }, REPORT_MESSAGES.chartPieValue],
    [twoLevels, { type: 'bar', value: 2 }, REPORT_MESSAGES.chartStack],       // a stack of averages adds up to nothing
  ];
  for (const [body, chart, message] of refusals) {
    for (const mode of ['save', 'run'] as const) {
      expect(checkReport({ ...(body as object), chart }, wo, tables, mode), JSON.stringify(chart)).toEqual({ ok: false, problems: { chart: message } });
    }
  }
  expect(problemPlace('chart')).toBe('Chart');
});

test('a chart is judged against its groupings and values only where those are sound, and is reported beside their problems', () => {
  // The value the chart draws is not a number field: the value's own problem is given, and the chart's type is still judged.
  expect(check({ ...byMachine, values: [{ fieldId: 'opened', fn: 'sum' }], chart: { type: 'pie', value: 1 } }))
    .toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField } });
  expect(check({ ...byMachine, values: [{ fieldId: 'opened', fn: 'sum' }], chart: { type: 'cake', value: 1 } }))
    .toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField, chart: REPORT_MESSAGES.chartType } });
  expect(check({ ...byMachine, groups: [], chart: { type: 'pie', value: 7 } }))
    .toEqual({ ok: false, problems: { groups: REPORT_MESSAGES.groupsNeeded, chart: REPORT_MESSAGES.chartValue } });
  // A values list with a problem of its own (here a repeat) is not judged against, and nor are unsound groups.
  expect(check({ ...byMachine, values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'sum' }], chart: { type: 'bar', value: 3 } }))
    .toEqual({ ok: false, problems: { values: REPORT_MESSAGES.totalOnce } });
  expect(check({ ...byMachine, groups: [{ fieldId: 'nope', bucket: null, dir: 'asc' }], chart: { type: 'pie', value: 1 } }))
    .toEqual({ ok: false, problems: { 'groups.0': REPORT_MESSAGES.groupField } });
});
