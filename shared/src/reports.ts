import { BUCKETS, bucketLabel, isDay } from './dates.js';
import { FIELD_GONE_NAME, PERSON_GONE_NAME, cleanFilter, fieldValueKind, filterProblems, filterText } from './filter.js';
import type { CheckMode } from './filter.js';
import type {
  ChartType, DateBucket, FieldDef, Filter, GroupValue, ListParts, ReportBody, ReportChart, ReportGroup, ReportTotal, SortDir, SortLevel, SummaryParts, TableDef, TotalFn, ValueKind,
} from './types.js';

// The rules of a report, stated once. `checkReport` takes `unknown`, because what it reads is a request body or a
// report stored before the table's fields last changed; nothing here throws, and a key is only ever read from an
// object that holds it itself.

export const REPORT_LIMITS = {
  maxReports: 100, maxColumns: 30, maxSortLevels: 3, maxTotals: 20, maxGroupLevels: 2, maxValues: 5, maxGroups: 1000, pageSize: 100,
  chartGroups: 50, chartSeries: 8, chartAcross: 12,          // first-level groups drawn; series or slices drawn; the most groups a standing bar chart has
  homeReports: 8, tileRecords: 5, tileGroups: 8,              // reports on a home page; a list tile's records; a summary tile's groups
  maxExportRecords: 50_000, exportBatch: 500, maxPrintRecords: 2_000,
  exportsAtOnce: 3,                                            // files a server process makes at once
} as const;

export const TOTAL_FNS: readonly TotalFn[] = ['sum', 'avg', 'min', 'max'];
export const TOTAL_NAMES: Record<TotalFn, string> = { sum: 'Sum', avg: 'Average', min: 'Smallest', max: 'Largest' };

export const CHART_TYPES: readonly ChartType[] = ['bar', 'line', 'pie'];
export const CHART_NAMES: Record<ChartType, string> = { bar: 'Bar chart', line: 'Line chart', pie: 'Pie chart' };
/** What a chart's value 0 draws. */
export const COUNT_NAME = 'Count of records';

/** The name of the group of records that have no value. */
export const EMPTY_GROUP = '(empty)';

export const REPORT_MESSAGES = {
  kind: 'Choose a list or a summary',
  columns: 'Choose the fields to show',
  columnGone: 'A field shown is no longer in this table.',
  columnsTooMany: `Show up to ${REPORT_LIMITS.maxColumns} fields`,
  columnOnce: 'A field can be shown only once',
  sortTooMany: `Sort by up to ${REPORT_LIMITS.maxSortLevels} fields`,
  sortField: "Records can't be sorted by this field",
  dir: 'Choose ascending or descending',
  groupField: "Records can't be grouped by this field",
  bucket: 'Choose day, week, month, quarter or year',
  groupsNeeded: 'Group by one or two fields',
  totalField: 'Only a field that holds numbers can be totalled',
  totalFn: 'Choose sum, average, smallest or largest',
  totalsTooMany: `Add up to ${REPORT_LIMITS.maxTotals} totals`,
  totalNotShown: 'Show the field to total it',
  totalOnce: 'Each total can be added only once',
  valuesTooMany: `Add up to ${REPORT_LIMITS.maxValues} values`,
  notAList: 'Give these as a list',
  needsFixing: 'This report needs changing before it can run.',
  tooSlow: 'This report took too long to run. Narrow its filter and try again.',
  changed: 'Someone else saved this report while you were changing it.',
  tooManyReports: `A table can have up to ${REPORT_LIMITS.maxReports} reports`,
  truncated: 'Showing the first 1,000 groups. Narrow the filter to see the rest.',
  noRecords: 'No records match this report.',
  order: "Give every one of this table's reports, each once",
  page: 'Choose a page number from 1',
  chartType: 'Choose a bar, line or pie chart',
  chartValue: 'Choose what the chart shows',
  chartPieGroups: 'A pie chart needs a summary with one grouping',
  chartPieValue: 'A pie chart can show the count or a sum',
  chartStack: 'With two groupings a bar chart can show the count or a sum',
  size: 'Choose a page size from 1 to 100',
  exportFormat: 'Choose a CSV file or an Excel file',
  exportTooMany: 'This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.',
  exportTruncated: "This summary has more than 1,000 groups, so it can't be exported whole. Narrow its filter and try again.",
  exportUnmade: "The file couldn't be made right now. Try again later.",
  exportBusy: 'Other files are being made right now. Try again in a moment.',
} as const;

export const HOME_MESSAGES = {
  reports: 'Choose reports of this app, each once',
  tooMany: 'Show up to 8 reports on the home page',
  changed: 'Someone else changed the home page while you were choosing.',
} as const;

export const reportNameTaken = (name: string): string => `A report named "${name}" already exists`;
export const reportsUseField = (names: readonly string[]): string => `Reports depend on this field: ${names.join(', ')}`;

// ---------------------------------------------------------------------------------------------------------------
// Checking

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A key the object holds itself: never one inherited, so `__proto__` or `constructor` read as nothing. */
const own = (o: Obj, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined);
const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && list.includes(v as T);
const DIRS: readonly SortDir[] = ['asc', 'desc'];

interface Scope { fields: readonly FieldDef[]; tables: ReadonlyMap<string, TableDef> }

/** The field the raw level names and the kind of value it holds; null for either when there is none. */
function fieldOf(raw: unknown, scope: Scope): { field: FieldDef | null; kind: ValueKind | null } {
  const id = isObject(raw) ? own(raw, 'fieldId') : undefined;
  const field = typeof id === 'string' ? scope.fields.find((f) => f.id === id) ?? null : null;
  return { field, kind: field ? fieldValueKind(field, scope) : null };
}

type Checked<T> = { problem: string } | { problem: null; value: T };

function sortLevel(raw: unknown, scope: Scope): Checked<SortLevel> {
  const { field, kind } = fieldOf(raw, scope);
  if (!field || !kind || kind === 'attachment') return { problem: REPORT_MESSAGES.sortField };
  const dir = own(raw as Obj, 'dir');
  if (!isOneOf(DIRS, dir)) return { problem: REPORT_MESSAGES.dir };
  return { problem: null, value: { fieldId: field.id, dir } };
}

/** A grouping: its field (not files), its direction (ascending when not given) and, for a date, its bucket (day when not given). */
function grouping(raw: unknown, scope: Scope): Checked<ReportGroup> {
  const { field, kind } = fieldOf(raw, scope);
  if (!field || !kind || kind === 'attachment') return { problem: REPORT_MESSAGES.groupField };
  const o = raw as Obj;
  const dir = own(o, 'dir') ?? 'asc';
  if (!isOneOf(DIRS, dir)) return { problem: REPORT_MESSAGES.dir };
  const bucket = own(o, 'bucket') ?? null;
  if (kind === 'date') {
    if (bucket !== null && !isOneOf(BUCKETS, bucket)) return { problem: REPORT_MESSAGES.bucket };
    return { problem: null, value: { fieldId: field.id, bucket: (bucket as DateBucket | null) ?? 'day', dir } };
  }
  if (bucket !== null) return { problem: REPORT_MESSAGES.bucket };
  return { problem: null, value: { fieldId: field.id, bucket: null, dir } };
}

/** A total or a value: a function of a field that holds numbers. */
function totalOf(raw: unknown, scope: Scope): Checked<ReportTotal> {
  const { field, kind } = fieldOf(raw, scope);
  if (!field || kind !== 'number') return { problem: REPORT_MESSAGES.totalField };
  const fn = own(raw as Obj, 'fn');
  if (!isOneOf(TOTAL_FNS, fn)) return { problem: REPORT_MESSAGES.totalFn };
  return { problem: null, value: { fieldId: field.id, fn } };
}

/** The checked items of an optional list, or the problems under `key` and `key.<n>`; `max` and `tooMany` are the list's own limit. */
function checkList<T>(
  raw: unknown, key: string, max: number, tooMany: string, each: (item: unknown) => Checked<T>, problems: Record<string, string>,
): T[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) { problems[key] = REPORT_MESSAGES.notAList; return null; }
  if (raw.length > max) { problems[key] = tooMany; return null; }
  const items: T[] = [];
  let fits = true;
  raw.forEach((item, n) => {
    const r = each(item);
    if (r.problem !== null) { problems[`${key}.${n}`] = r.problem; fits = false; } else items.push(r.value);
  });
  return fits ? items : null;
}

/**
 * A summary's chart: its own type and value, then the value against the summary's values and the type against its groupings. The
 * groupings and values are read only where they were sound (`groups` and `values` are null otherwise); one message at most.
 */
function checkChart(
  raw: unknown, groups: readonly ReportGroup[] | null, values: readonly ReportTotal[] | null,
): Checked<ReportChart | null> {
  if (raw === undefined || raw === null) return { problem: null, value: null };
  if (!isObject(raw)) return { problem: REPORT_MESSAGES.chartType };
  const type = own(raw, 'type');
  if (!isOneOf(CHART_TYPES, type)) return { problem: REPORT_MESSAGES.chartType };
  const value = own(raw, 'value');
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > REPORT_LIMITS.maxValues) return { problem: REPORT_MESSAGES.chartValue };
  if (values && value > values.length) return { problem: REPORT_MESSAGES.chartValue };
  const shown = values && value > 0 ? values[value - 1]! : null;   // the value drawn; null for the count
  if (type === 'pie') {
    if (groups && groups.length !== 1) return { problem: REPORT_MESSAGES.chartPieGroups };
    if (shown && shown.fn !== 'sum') return { problem: REPORT_MESSAGES.chartPieValue };
  } else if (type === 'bar' && groups && groups.length === 2 && shown && shown.fn !== 'sum') return { problem: REPORT_MESSAGES.chartStack };
  return { problem: null, value: { type, value } };
}

const hasRepeat = (totals: readonly ReportTotal[]): boolean => new Set(totals.map((t) => `${t.fieldId}\0${t.fn}`)).size !== totals.length;

function checkColumns(raw: unknown, scope: Scope, problems: Record<string, string>, maxColumns: number): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) { problems.columns = REPORT_MESSAGES.columns; return null; }
  if (raw.length > maxColumns) { problems.columns = REPORT_MESSAGES.columnsTooMany; return null; }
  if (raw.some((id) => typeof id !== 'string')) { problems.columns = REPORT_MESSAGES.columns; return null; }
  if (raw.some((id) => !scope.fields.some((f) => f.id === id))) { problems.columns = REPORT_MESSAGES.columnGone; return null; }
  if (new Set(raw).size !== raw.length) { problems.columns = REPORT_MESSAGES.columnOnce; return null; }
  return raw as string[];
}

/**
 * The one check of a report body (everything but its name). On success the body as it is stored: defaults filled, only the
 * keys a report has, the filter as `cleanFilter` keeps it. Every problem that can be judged is given, by place.
 * `maxColumns`: how many fields a list may show; only a table's own records (every field it has) are given more.
 */
export function checkReport(
  raw: unknown, table: TableDef, tables: ReadonlyMap<string, TableDef>, mode: CheckMode, maxColumns: number = REPORT_LIMITS.maxColumns,
): { ok: true; report: ReportBody } | { ok: false; problems: Record<string, string> } {
  if (!isObject(raw)) return { ok: false, problems: { kind: REPORT_MESSAGES.kind } };
  const scope: Scope = { fields: table.fields, tables };
  const problems: Record<string, string> = {};
  const kind = own(raw, 'kind');
  if (kind !== 'list' && kind !== 'summary') problems.kind = REPORT_MESSAGES.kind;

  const rawFilter = own(raw, 'filter');
  const filterFound = filterProblems(rawFilter, scope, mode);
  Object.assign(problems, filterFound);

  let body: ListParts | SummaryParts | null = null;
  if (kind === 'list') {
    const columns = checkColumns(own(raw, 'columns'), scope, problems, maxColumns);
    const sort = checkList(own(raw, 'sort'), 'sort', REPORT_LIMITS.maxSortLevels, REPORT_MESSAGES.sortTooMany, (s) => sortLevel(s, scope), problems);
    let groupBy: ReportGroup | null = null;
    let groupFits = true;
    const rawGroup = own(raw, 'groupBy');
    if (rawGroup !== undefined && rawGroup !== null) {
      const g = grouping(rawGroup, scope);
      if (g.problem !== null) { problems.groupBy = g.problem; groupFits = false; } else groupBy = g.value;
    }
    const totals = checkList(own(raw, 'totals'), 'totals', REPORT_LIMITS.maxTotals, REPORT_MESSAGES.totalsTooMany, (t) => totalOf(t, scope), problems);
    if (totals) {
      if (hasRepeat(totals)) problems.totals = REPORT_MESSAGES.totalOnce;
      else if (columns) {   // whether a total's field is shown can be judged only when the shown fields are sound
        totals.forEach((t, n) => { if (!columns.includes(t.fieldId)) problems[`totals.${n}`] = REPORT_MESSAGES.totalNotShown; });
      }
    }
    if (columns && sort && groupFits && totals && Object.keys(problems).length === 0) body = { kind: 'list', columns, sort, groupBy, totals };
  } else if (kind === 'summary') {
    const rawGroups = own(raw, 'groups');
    let groups: ReportGroup[] | null = null;
    if (rawGroups !== undefined && rawGroups !== null && !Array.isArray(rawGroups)) problems.groups = REPORT_MESSAGES.notAList;
    else if (!Array.isArray(rawGroups) || rawGroups.length < 1 || rawGroups.length > REPORT_LIMITS.maxGroupLevels) problems.groups = REPORT_MESSAGES.groupsNeeded;
    else groups = checkList(rawGroups, 'groups', REPORT_LIMITS.maxGroupLevels, REPORT_MESSAGES.groupsNeeded, (g) => grouping(g, scope), problems);
    const values = checkList(own(raw, 'values'), 'values', REPORT_LIMITS.maxValues, REPORT_MESSAGES.valuesTooMany, (v) => totalOf(v, scope), problems);
    const repeated = values !== null && hasRepeat(values);
    if (repeated) problems.values = REPORT_MESSAGES.totalOnce;
    const chart = checkChart(own(raw, 'chart'), groups, repeated ? null : values);
    if (chart.problem !== null) problems.chart = chart.problem;
    if (groups && values && chart.problem === null && Object.keys(problems).length === 0) {
      body = chart.value ? { kind: 'summary', groups, values, chart: chart.value } : { kind: 'summary', groups, values };
    }
  }

  if (!body || Object.keys(problems).length > 0) return { ok: false, problems };
  return { ok: true, report: { filter: cleanFilter(rawFilter as Filter, scope), ...body } as ReportBody };
}

// ---------------------------------------------------------------------------------------------------------------
// What a report depends on

/** `uses`: every field the filter, sorts, grouping or totals name (a field that can't be deleted); `shows`: the fields a list only shows. */
export function reportFieldUses(report: ReportBody): { uses: Set<string>; shows: Set<string> } {
  const uses = new Set<string>();
  for (const c of report.filter?.conditions ?? []) uses.add(c.fieldId);
  const shows = new Set<string>();
  if (report.kind === 'list') {
    for (const s of report.sort ?? []) uses.add(s.fieldId);
    if (report.groupBy) uses.add(report.groupBy.fieldId);
    for (const t of report.totals ?? []) uses.add(t.fieldId);
    for (const id of report.columns ?? []) if (!uses.has(id)) shows.add(id);
  } else {
    for (const g of report.groups ?? []) uses.add(g.fieldId);
    for (const v of report.values ?? []) uses.add(v.fieldId);
  }
  return { uses, shows };
}

// ---------------------------------------------------------------------------------------------------------------
// In words

/** A group's name as people read it: `(empty)` for none, `Yes` or `No` for a checkbox (as `values.ts` words it), a date by its bucket; never a person's id. */
export function groupLabel(value: GroupValue, kind: ValueKind, bucket: DateBucket | null): string {
  if (value === null || value === '') return EMPTY_GROUP;
  // A person's group is named by the person's name, which the statement that groups reads; their id is never shown.
  if (kind === 'user') return PERSON_GONE_NAME;
  if (kind === 'checkbox' && typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (kind === 'date' && isDay(value)) return bucketLabel(value, bucket ?? 'day');
  return String(value);
}

function joinWords(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const FN_WORDS: Record<TotalFn, string> = { sum: 'the sum of', avg: 'the average of', min: 'the smallest of', max: 'the largest of' };

/** A report in plain words; a field no longer in the table reads as `FIELD_GONE_NAME`. */
export function describeReport(report: ReportBody, table: TableDef): string {
  const name = (id: string): string => table.fields.find((f) => f.id === id)?.name ?? FIELD_GONE_NAME;
  const groupText = (g: ReportGroup): string => {
    const notes = [g.bucket ? `by ${g.bucket}` : '', g.dir === 'desc' ? 'descending' : ''].filter((n) => n !== '');
    return notes.length > 0 ? `${name(g.fieldId)} (${notes.join(', ')})` : name(g.fieldId);
  };
  const where = report.filter?.conditions?.length > 0 ? ` where ${filterText(report.filter, table.fields)}` : '';
  const parts = [`${table.name}${where}`];
  if (report.kind === 'list') {
    if (report.groupBy) parts.push(`grouped by ${groupText(report.groupBy)}`);
    const sort = report.sort ?? [];
    if (sort.length > 0) {
      parts.push(`sorted by ${sort.map((s, n) => `${n > 0 ? 'then ' : ''}${name(s.fieldId)}${s.dir === 'desc' ? ' (descending)' : ''}`).join(', ')}`);
    }
  } else {
    parts.push(`grouped by ${joinWords((report.groups ?? []).map(groupText))}`);
    parts.push(`showing ${joinWords(['the count', ...(report.values ?? []).map((v) => `${FN_WORDS[v.fn]} ${name(v.fieldId)}`)])}`);
  }
  return parts.join(', ');
}

const PLACES: Record<string, string> = {
  kind: 'Kind', filter: 'Filter', columns: 'Fields shown', sort: 'Sorting', groupBy: 'Grouping', totals: 'Totals', groups: 'Groupings', values: 'Values', chart: 'Chart', filters: 'Filters',
};
const PLACE_LINES: Record<string, string> = { filter: 'Condition', sort: 'Sort', totals: 'Total', groups: 'Grouping', values: 'Value', filters: 'Filter' };

/** Where a problem is, as the report page words it: `filter.1` is `Condition 2`; a key that is not a place is returned as it is. */
export function problemPlace(key: string): string {
  if (Object.hasOwn(PLACES, key)) return PLACES[key]!;
  const m = /^([a-zA-Z]+)\.(\d+)$/.exec(key);
  if (m && Object.hasOwn(PLACE_LINES, m[1]!)) return `${PLACE_LINES[m[1]!]} ${Number(m[2]) + 1}`;
  return key;
}
