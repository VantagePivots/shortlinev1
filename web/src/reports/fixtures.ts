// Work Orders and Equipment, Loads and Farm Units, their reports and results, for the report tests.
import type { FieldDef, ListResult, RecordDto, ReportDef, ReportView, SummaryResult, TableDef } from '@shortline/shared';
import { loads } from '../forms/fixtures';
import { field } from '../tables/fixtures';

const withChoices = (f: FieldDef, options: string[]): FieldDef => ({ ...f, options });

export const equipment: TableDef = { id: 't21', appId: 'app1', name: 'Equipment', labelFieldId: null, fields: [field('f_name', 't21', 'Name', 'text', null, 0)] };
export const workOrders: TableDef = { id: 't20', appId: 'app1', name: 'Work Orders', labelFieldId: null, fields: [
  field('f_title', 't20', 'Title', 'text', null, 0),
  field('f_machine', 't20', 'Equipment', 'link', { kind: 'link', targetTableId: 't21' }, 1),
  withChoices(field('f_status', 't20', 'Status', 'choice', null, 2), ['Open', 'Waiting', 'Done']),
  field('f_due', 't20', 'Due', 'date', null, 3),
  field('f_cost', 't20', 'Cost', 'number', null, 4),
  field('f_done', 't20', 'Done', 'checkbox', null, 5),
  field('f_photos', 't20', 'Photos', 'attachment', null, 6),
] };
export const farmUnits: TableDef = { id: 't10', appId: 'app1', name: 'Farm Units', labelFieldId: null, fields: [field('f_unitname', 't10', 'Name', 'text', null, 0)] };
export const appTables: TableDef[] = [equipment, farmUnits, loads, workOrders];

export const JD = { id: '1', label: 'JD 8245R' };
export const KUBOTA = { id: '2', label: 'Kubota M7' };

/** Open work orders by machine, as saved. */
export const openByMachine: ReportDef = {
  id: 'rp1', tableId: 't20', version: 3, name: 'Open work orders by machine', kind: 'list',
  filter: { match: 'all', conditions: [{ fieldId: 'f_status', op: 'isNot', value: 'Done' }] },
  columns: ['f_title', 'f_due', 'f_cost'], sort: [{ fieldId: 'f_due', dir: 'asc' }],
  groupBy: { fieldId: 'f_machine', bucket: null, dir: 'asc' }, totals: [{ fieldId: 'f_cost', fn: 'sum' }],
};
export const openView: ReportView = { report: openByMachine, table: workOrders, timeZone: 'America/Los_Angeles' };

export function order(n: number, title: string, due: string, cost: number | null, machine = JD): RecordDto {
  return { id: `${n}`, version: 1, label: title, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    values: { f_title: title, f_machine: machine, f_status: 'Open', f_due: due, f_cost: cost, f_done: false, f_photos: [] } };
}

/** Page 1 of 2 of Open work orders by machine: JD 8245R's three orders, then the first of Kubota M7's two. */
export const openPage1: ListResult = {
  kind: 'list', columns: ['f_title', 'f_due', 'f_cost'], total: 104, page: 1, pages: 2, pageSize: 100,
  records: [order(11, 'Belt', '2026-11-20', 1250.5), order(12, 'Filter', '2026-12-02', 0.2), order(13, 'Seat', '2026-12-03', null),
    ...Array.from({ length: 97 }, (_, i) => order(100 + i, `Kubota job ${i + 1}`, '2026-12-04', 1, KUBOTA))],
  groups: [
    { value: '1', label: 'JD 8245R', count: 3, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '1250.7' }], start: 0, size: 3, continued: false },
    { value: '2', label: 'Kubota M7', count: 101, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '101' }], start: 3, size: 97, continued: false },
  ],
  totals: [{ fieldId: 'f_cost', fn: 'sum', value: '1351.7' }],
};
export const openPage2: ListResult = {
  ...openPage1, page: 2, records: [order(300, 'Kubota job 98', '2026-12-05', 1, KUBOTA), order(301, 'Kubota job 99', '2026-12-06', 1, KUBOTA),
    order(302, 'Kubota job 100', '2026-12-07', 1, KUBOTA), order(303, 'Kubota job 101', '2026-12-08', 1, KUBOTA)],
  groups: [{ value: '2', label: 'Kubota M7', count: 101, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '101' }], start: 0, size: 4, continued: true }],
};

/** Loads this month by farm unit, by day. */
export const loadsThisMonth: ReportDef = {
  id: 'rp2', tableId: 't12', version: 1, name: 'Loads this month by farm unit', kind: 'summary',
  filter: { match: 'all', conditions: [{ fieldId: 'f_date', op: 'is', value: { period: 'thisMonth' } }] },
  groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' }, { fieldId: 'f_date', bucket: 'day', dir: 'asc' }],
  values: [{ fieldId: 'f_net', fn: 'sum' }, { fieldId: 'f_net', fn: 'avg' }],
};
export const loadsView: ReportView = { report: loadsThisMonth, table: loads, timeZone: 'America/Los_Angeles' };
export const loadsResult: SummaryResult = {
  kind: 'summary', truncated: false, total: { count: 4, values: ['180999.8', '45249.95'] },
  groups: [
    { value: '1', label: 'North 40', count: 3, values: ['150000.3', '50000.1'], groups: [
      { value: '2026-12-01', label: '2026-12-01', count: 2, values: ['99000.3', '49500.15'], groups: null },
      { value: '2026-12-03', label: '2026-12-03', count: 1, values: ['51000', '51000'], groups: null }] },
    { value: '3', label: 'South 80', count: 1, values: ['30999.5', '30999.5'], groups: [
      { value: '2026-12-02', label: '2026-12-02', count: 1, values: ['30999.5', '30999.5'], groups: null }] },
  ],
};

/** Loads this month by farm unit with one grouping, drawn as a bar chart of the sum of Net weight. */
export const loadsByUnit: ReportDef = {
  id: 'rp3', tableId: 't12', version: 1, name: 'Loads this month by farm unit', kind: 'summary',
  filter: { match: 'all', conditions: [{ fieldId: 'f_date', op: 'is', value: { period: 'thisMonth' } }] },
  groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' }],
  values: [{ fieldId: 'f_net', fn: 'sum' }, { fieldId: 'f_net', fn: 'avg' }],
  chart: { type: 'bar', value: 1 },
};
export const loadsByUnitView: ReportView = { report: loadsByUnit, table: loads, timeZone: 'America/Los_Angeles' };
export const loadsByUnitResult: SummaryResult = {
  kind: 'summary', truncated: false, total: { count: 4, values: ['180999.8', '45249.95'] },
  groups: [
    { value: '1', label: 'North 40', count: 3, values: ['150000.3', '50000.1'], groups: null },
    { value: '3', label: 'South 80', count: 1, values: ['30999.5', '30999.5'], groups: null },
  ],
};
/** A summary result of `n` groups named `G1` to `Gn`, the nth with the count n and the one value `value(n)`. */
export const manyGroups = (n: number, value: (i: number) => string | null = (i) => String(i)): SummaryResult => ({
  kind: 'summary', truncated: false, total: { count: (n * (n + 1)) / 2, values: [null] },
  groups: Array.from({ length: n }, (_, i) => ({ value: `g${i + 1}`, label: `G${i + 1}`, count: i + 1, values: [value(i + 1)], groups: null })),
});
