import { dateRange, isDay } from './dates.js';
import { conditionProblem } from './filter.js';
import type { Condition, FieldDef, Filter, TableDef } from './types.js';

// The filters a person puts on a report while looking at it: a date range and pick-lists. They are not part of the
// report; they live in the page's address and travel with each request that reads the report (a page of it, its file,
// its print), and the server turns them into conditions it ANDs with the report's own filter (`reportFilterOf`).
//
// The address and every request name them the same way:
//   date=<date field id>  from=YYYY-MM-DD  to=YYYY-MM-DD  f.<field id>=<value> (once for each value picked)
// A choice field's values are the choices, a link field's the ids of the records, a person field's the ids of the
// people, a yes/no field's `yes` or `no`.

export const REPORT_FILTER_LIMITS = { maxFields: 12, maxValues: 50, inBar: 6, listRecords: 50 } as const;

export const REPORT_FILTER_MESSAGES = {
  title: "These filters can't be used",
  field: "Choose a field of this report's table",
  date: 'Enter real dates, the start no later than the end',
  yesNo: 'Choose yes or no',
  tooManyFields: `Filter by up to ${REPORT_FILTER_LIMITS.maxFields} fields`,
  tooManyValues: `Choose up to ${REPORT_FILTER_LIMITS.maxValues} values for a field`,
  twice: 'Each field can be filtered only once',
} as const;

/** A date range on one date field; each end is a day as `YYYY-MM-DD`, or null for no limit on that side. */
export interface DateRangeFilter { fieldId: string; from: string | null; to: string | null }
/** The values picked on one field (see the format above); at least one. */
export interface PickFilter { fieldId: string; values: string[] }
export interface ReportFilters { date: DateRangeFilter | null; picks: PickFilter[] }

export const NO_FILTERS: ReportFilters = { date: null, picks: [] };

/** The kind of pick-list a field gets, or null when it gets none. */
export type PickKind = 'choice' | 'link' | 'user' | 'yesno';

export function pickKindOf(field: FieldDef): PickKind | null {
  switch (field.type) {
    case 'choice': return 'choice';
    case 'link': return 'link';
    case 'user': return 'user';
    case 'checkbox': return 'yesno';
    default: return null;
  }
}

/** The fields of a table a date range can be put on, in the table's order. */
export const dateFieldsOf = (table: Pick<TableDef, 'fields'>): FieldDef[] => table.fields.filter((f) => f.type === 'date');
/** The fields of a table that get a pick-list, in the table's order. */
export const pickFieldsOf = (table: Pick<TableDef, 'fields'>): FieldDef[] => table.fields.filter((f) => pickKindOf(f) !== null);

/** Whether nothing is filtered: no pick, and no day on either end of the dates. */
export const noFilters = (f: ReportFilters): boolean => f.picks.length === 0 && (f.date === null || (f.date.from === null && f.date.to === null));

/** How many controls are on: the dates when either end is set, and each field with a pick. */
export function filtersOn(f: ReportFilters): number {
  return f.picks.length + (f.date !== null && (f.date.from !== null || f.date.to !== null) ? 1 : 0);
}

// ---------------------------------------------------------------------------------------------------------------
// The address and the request

const PICK_KEY = 'f.';

/** Reads the filters from the names and values of a query (an address's, or a request's); every other name is left alone. Never throws. */
export function readReportFilters(entries: Iterable<readonly [string, string]>): ReportFilters {
  let date: string | null = null;
  let from: string | null = null;
  let to: string | null = null;
  const picks: PickFilter[] = [];
  for (const [key, value] of entries) {
    if (key === 'date') date = value;
    else if (key === 'from') from = value === '' ? null : value;
    else if (key === 'to') to = value === '' ? null : value;
    else if (key.startsWith(PICK_KEY)) {
      const fieldId = key.slice(PICK_KEY.length);
      if (value === '') continue;
      const have = picks.find((p) => p.fieldId === fieldId);
      if (have) have.values.push(value);
      else picks.push({ fieldId, values: [value] });
    }
  }
  const range = date !== null && date !== '' ? { fieldId: date, from, to } : from !== null || to !== null ? { fieldId: '', from, to } : null;
  return { date: range, picks };
}

/** The same from a request's parsed query, where a name given more than once is a list. */
export function readReportFiltersFrom(query: unknown): ReportFilters {
  const entries: [string, string][] = [];
  if (typeof query === 'object' && query !== null && !Array.isArray(query)) {
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string') entries.push([key, value]);
      else if (Array.isArray(value)) for (const v of value) if (typeof v === 'string') entries.push([key, v]);
    }
  }
  return readReportFilters(entries);
}

/** The names and values that say these filters, in a fixed order; none when nothing is filtered. */
export function reportFilterParams(f: ReportFilters): [string, string][] {
  const out: [string, string][] = [];
  if (f.date && (f.date.from !== null || f.date.to !== null || f.date.fieldId !== '')) {
    if (f.date.fieldId !== '') out.push(['date', f.date.fieldId]);
    if (f.date.from !== null) out.push(['from', f.date.from]);
    if (f.date.to !== null) out.push(['to', f.date.to]);
  }
  for (const p of f.picks) for (const v of p.values) out.push([`${PICK_KEY}${p.fieldId}`, v]);
  return out;
}

/** Those names and values as the part of an address or request that follows its other parameters (`&date=...`); empty when none. */
export function reportFilterQuery(f: ReportFilters): string {
  const params = new URLSearchParams(reportFilterParams(f));
  const text = params.toString();
  return text === '' ? '' : `&${text}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Checking against a table

/** The report's own filter as `match: 'all'` conditions: the dates, then each pick in the table's order. */
export type Checked = { ok: true; filter: Filter; filters: ReportFilters } | { ok: false; problems: Record<string, string> };

/**
 * The conditions these filters stand for on `table` (the fields the asker may read, as they are told of it): each
 * field must be one of the table's, of a kind that has a control (`dateFieldsOf`, `pickFieldsOf`), and each value one
 * its condition takes (`conditionProblem` in run mode, the same check a saved filter's values get). A field that is
 * not there, one the asker may not read and one of another table are the same problem with the same words. At most
 * `REPORT_FILTER_LIMITS.maxFields` fields and `maxValues` values for each. Problems are by place, `filters.<n>` for the
 * nth control in the order checked (the dates first); nothing in a message names a field. `filters` is returned with
 * the picks in the table's order and no value twice.
 */
export function checkReportFilters(raw: ReportFilters, table: Pick<TableDef, 'fields'>): Checked {
  const problems: Record<string, string> = {};
  const scope = { fields: table.fields, tables: new Map() };
  const range = raw.date !== null && raw.date.from === null && raw.date.to === null && raw.date.fieldId === '' ? null : raw.date;
  const total = raw.picks.length + (range ? 1 : 0);
  if (total > REPORT_FILTER_LIMITS.maxFields) return { ok: false, problems: { filters: REPORT_FILTER_MESSAGES.tooManyFields } };
  const conditions: Condition[] = [];
  let place = 0;
  const fail = (message: string): void => {
    problems[`filters.${place}`] = message;
  };
  let date: DateRangeFilter | null = null;
  if (range) {
    const field = table.fields.find((f) => f.id === range.fieldId);
    if (!field || field.type !== 'date') fail(REPORT_FILTER_MESSAGES.field);
    else if (range.from === null && range.to === null) date = { fieldId: field.id, from: null, to: null };
    else {
      const condition = { fieldId: field.id, op: 'between', value: { from: range.from, to: range.to } } as Condition;
      const problem = conditionProblem(condition, scope, 'run');
      if (problem) fail(REPORT_FILTER_MESSAGES.date);
      else {
        conditions.push(condition);
        date = { fieldId: field.id, from: range.from, to: range.to };
      }
    }
    place += 1;
  }
  const seen = new Set<string>();
  const picks: PickFilter[] = [];
  const order = new Map(table.fields.map((f, n) => [f.id, n]));
  const sorted = [...raw.picks].sort((a, b) => (order.get(a.fieldId) ?? Infinity) - (order.get(b.fieldId) ?? Infinity));
  for (const pick of sorted) {
    const field = table.fields.find((f) => f.id === pick.fieldId);
    const kind = field ? pickKindOf(field) : null;
    if (!field || !kind) fail(REPORT_FILTER_MESSAGES.field);
    else if (seen.has(field.id)) fail(REPORT_FILTER_MESSAGES.twice);
    else if (pick.values.length > REPORT_FILTER_LIMITS.maxValues) fail(REPORT_FILTER_MESSAGES.tooManyValues);
    else {
      seen.add(field.id);
      const values = [...new Set(kind === 'user' ? pick.values.map((v) => v.toLowerCase()) : pick.values)];
      const condition = conditionFor(field.id, kind, values);
      const problem = condition ? conditionProblem(condition, scope, 'run') : kind === 'yesno' ? REPORT_FILTER_MESSAGES.yesNo : REPORT_FILTER_MESSAGES.field;
      if (problem) fail(problem);
      else {
        conditions.push(condition!);
        picks.push({ fieldId: field.id, values });
      }
    }
    place += 1;
  }
  if (Object.keys(problems).length > 0) return { ok: false, problems };
  return { ok: true, filter: { match: 'all', conditions }, filters: { date, picks } };
}

/** The condition one pick stands for, or null when its values are not what its kind takes (a yes/no of anything but one `yes` or `no`). */
function conditionFor(fieldId: string, kind: PickKind, values: string[]): Condition | null {
  switch (kind) {
    case 'choice': return { fieldId, op: 'anyOf', value: values };
    case 'link': case 'user': return { fieldId, op: 'anyOf', value: values.map((id) => ({ id, label: null })) };
    case 'yesno':
      if (values.length !== 1 || (values[0] !== 'yes' && values[0] !== 'no')) return null;
      return { fieldId, op: values[0] === 'yes' ? 'checked' : 'notChecked', value: null };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// In words

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A day as people write it: `1 Nov 2026`. */
export function dayWords(day: string): string {
  return `${Number(day.slice(8, 10))} ${SHORT_MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(0, 4))}`;
}

/**
 * What is on, as the page says it: `Filtered: Farm unit is North 40 or South 80; Date from 1 Nov 2026 to 30 Nov 2026`,
 * the dates first and then each pick in the table's order. `nameOf` gives what a link's or a person's value is called
 * (null for one that is gone). Empty text when nothing is on.
 */
export function reportFiltersWords(
  f: ReportFilters, table: Pick<TableDef, 'fields'>, nameOf: (fieldId: string, value: string) => string | null,
): string {
  const parts: string[] = [];
  const name = (id: string): string => table.fields.find((x) => x.id === id)?.name ?? '';
  if (f.date && (f.date.from !== null || f.date.to !== null)) {
    const { from, to } = f.date;
    const span = from !== null && to !== null ? `from ${dayWords(from)} to ${dayWords(to)}` : from !== null ? `from ${dayWords(from)}` : `up to ${dayWords(to!)}`;
    parts.push(`${name(f.date.fieldId)} ${span}`);
  }
  for (const p of f.picks) {
    const field = table.fields.find((x) => x.id === p.fieldId);
    if (!field) continue;
    if (pickKindOf(field) === 'yesno') {
      parts.push(`${field.name} is ${p.values[0] === 'yes' ? 'yes' : 'no'}`);
      continue;
    }
    const names = p.values.map((v) => (pickKindOf(field) === 'choice' ? v : nameOf(p.fieldId, v) ?? 'a record that no longer exists'));
    parts.push(`${field.name} is ${names.join(' or ')}`);
  }
  return parts.length === 0 ? '' : `Filtered: ${parts.join('; ')}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Quick picks

/** The dates a quick pick stands for on `today` (the account's day); `all` is no limit on either side. */
export type QuickPick = 'thisMonth' | 'lastMonth' | 'thisYear' | 'all';

export const QUICK_PICKS: readonly { pick: QuickPick; label: string }[] = [
  { pick: 'thisMonth', label: 'This month' },
  { pick: 'lastMonth', label: 'Last month' },
  { pick: 'thisYear', label: 'This year' },
  { pick: 'all', label: 'All dates' },
];

export function quickRange(pick: QuickPick, today: string): { from: string | null; to: string | null } {
  if (pick === 'all') return { from: null, to: null };
  return dateRange({ period: pick }, today);
}

/** Which quick pick, if any, the range is exactly. */
export function quickPickOf(from: string | null, to: string | null, today: string): QuickPick | null {
  if (!isDay(today)) return null;
  if (from === null && to === null) return 'all';
  for (const { pick } of QUICK_PICKS) {
    const r = quickRange(pick, today);
    if (r.from === from && r.to === to) return pick;
  }
  return null;
}
