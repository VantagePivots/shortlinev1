import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { buildPath } from '../apps/buildPath';
import type {
  ChartType, DateBucket, FieldDef, Filter, ListResult, ReportBody, ReportDef, ReportGroup, ReportInput, ReportKind, ReportResult, ReportTotal,
  ReportView, SortDir, SortLevel, TableDef, TotalFn, ValueKind,
} from '@tabulary/shared';
import { BUCKETS, BUCKET_NAMES } from '@tabulary/shared/dates';
import { FIELD_GONE_NAME } from '@tabulary/shared/filter';
import {
  CHART_NAMES, CHART_TYPES, COUNT_NAME, REPORT_LIMITS, REPORT_MESSAGES, TOTAL_FNS, TOTAL_NAMES, checkReport, problemPlace,
} from '@tabulary/shared/reports';
import { rightsOf } from '../access';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { holdProps, holdTick } from '../tables/hold';
import { bringIntoView } from '../tables/SaveAlert';
import { failureMessage, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchAppTables, fetchTable, tableKey, tablesKey } from '../tables/useRecords';
import { LoadingLine, MoveButtons, Page, TextField } from '../ui';
import { createReport, fetchReport, previewReport, refreshReports, reportKey, updateReport } from './api';
import { AppScope } from '../people/api';
import { FilterBuilder, filterFields } from './FilterBuilder';
import { SAVED_ARRIVAL } from './ReportPage';
import { ReportResultView, valueName } from './ReportResult';

export const LEAVE_REPORT = 'Leave this page? The changes to this report will be lost.';
/** Why Save is off, beside it: the name left blank, or a part with a problem. */
export const REPORT_NAME_NEEDED = 'Give the report a name';
export const FIX_PARTS = 'Fix the parts marked above';
export const PREVIEW_HINT = 'Press Preview to see the report as it stands.';
/** In place of the report's parts, beside Save and in the preview, for a table with no fields at all. */
export const NO_REPORT_FIELDS = 'This table has no fields yet, so a report of it has nothing to show. Add a field in Build first.';
/** In the preview's status line once the design differs from the one the preview shows. */
export const PREVIEW_STALE = 'The report has changed since this preview. Press Preview to see it as it stands now.';
export const PREVIEW_RUNNING = 'Running the preview...';
/** Beside Add sort or Add grouping when no field of the table can order records. */
export const NO_ORDER_FIELDS = 'This table has no field to sort or group records by yet.';
/** Beside Add value, and under Totals, when the table has no field that holds numbers. */
export const NO_NUMBER_FIELDS = 'This table has no field that holds numbers yet.';
/** Under Totals while no field that holds numbers is shown. */
export const TOTALS_HINT = 'Show a field that holds numbers to total it.';
export const COUNT_SHOWN = 'The count of records is always shown.';
/** Beside Save while a save is out. */
export const SAVING_REPORT = 'Saving the report...';
/** After a save or a version fetch answered that the report no longer exists; `Save as a new report` is offered with it. */
export const REPORT_DELETED = 'This report was deleted while you were changing it. Everything here is kept: save it as a new report to keep it.';
/** After `Save as a new report` answered that the report's table no longer exists either. */
export const TABLE_DELETED = "This report's table was deleted too, so the report can't be saved. What you made is still shown here.";

const counted = new Intl.NumberFormat('en-US');
/** A preview is the first page of a list: when the list has more records, it says how many it shows of how many. */
export function previewShowsText(result: ListResult): string {
  if (result.records.length >= result.total) return '';
  return `The preview shows the first ${counted.format(result.records.length)} of ${counted.format(result.total)} records.`;
}

// ---------------------------------------------------------------------------------------------------------------
// The design

/** A line of one of the designer's own lists, with a key that stays with it while lines before it are removed. */
type Keyed<T> = T & { key: number };
let lastKey = 0;
const keyed = <T extends object>(item: T): Keyed<T> => ({ ...item, key: (lastKey += 1) });
const unkeyed = <T extends object>({ key: _key, ...item }: Keyed<T>): T => item as T;

/** A field's place among the fields a list can show, and whether it is shown. */
interface FieldLine { fieldId: string; on: boolean }

/**
 * Everything the designer holds, both kinds at once, so switching between a list and a summary loses nothing. The filter
 * is held exactly as the filter builder last gave it.
 */
interface Design {
  name: string;
  kind: ReportKind;
  filter: Filter;
  fields: FieldLine[];
  sort: Keyed<SortLevel>[];
  groupBy: ReportGroup | null;
  totals: ReportTotal[];
  groups: Keyed<ReportGroup>[];
  values: Keyed<ReportTotal>[];
  /**
   * A summary's chart: no type is Table only; no value key is the count, otherwise the key of the line in `values` the
   * chart shows, so the choice stays with its line while lines before it are removed (a key no line has: its line is gone).
   */
  chart: { type: ChartType | null; valueKey: number | null };
}

const byPosition = (a: FieldDef, b: FieldDef) => a.position - b.position;

/** A new list's fields: every field in position order, the first 30 shown. */
const newFieldLines = (table: TableDef): FieldLine[] =>
  [...table.fields].sort(byPosition).map((f, n) => ({ fieldId: f.id, on: n < REPORT_LIMITS.maxColumns }));

/** The design's field lines against the table as it is: a field new to the table is added at the end, not shown. */
function fieldLinesFor(lines: FieldLine[], table: TableDef): FieldLine[] {
  const have = new Set(lines.map((l) => l.fieldId));
  return [...lines, ...[...table.fields].sort(byPosition).filter((f) => !have.has(f.id)).map((f) => ({ fieldId: f.id, on: false }))];
}

const listOf = <T,>(raw: T[] | null | undefined): T[] => (Array.isArray(raw) ? raw : []);

/** A new report, or a stored one as the designer holds it; a stored list shows its fields first, then the others. */
function startingDesign(table: TableDef, report: ReportDef | null): Design {
  const empty: Design = { name: '', kind: 'list', filter: { match: 'all', conditions: [] }, fields: newFieldLines(table), sort: [], groupBy: null,
    totals: [], groups: [], values: [], chart: { type: null, valueKey: null } };
  if (!report) return empty;
  const design: Design = { ...empty, name: report.name, kind: report.kind, filter: report.filter ?? empty.filter };
  if (report.kind === 'list') {
    const columns = listOf(report.columns);
    return { ...design, fields: fieldLinesFor(columns.map((fieldId) => ({ fieldId, on: true })), table), sort: listOf(report.sort).map(keyed),
      groupBy: report.groupBy ?? null, totals: listOf(report.totals) };
  }
  const values = listOf(report.values).map(keyed);
  const chart = report.chart ?? null;
  // A stored chart's value is the count (0) or a line's place from 1; a place no line has is a line that is gone.
  const valueKey = !chart || chart.value === 0 ? null : (values[chart.value - 1]?.key ?? -1);
  return { ...design, groups: listOf(report.groups).map(keyed), values, chart: { type: chart?.type ?? null, valueKey } };
}

/** What the design would check, preview and save: a list's totals only of fields it shows. */
function bodyOf(d: Design): ReportBody {
  if (d.kind === 'list') {
    const columns = d.fields.filter((l) => l.on).map((l) => l.fieldId);
    return { filter: d.filter, kind: 'list', columns, sort: d.sort.map(unkeyed), groupBy: d.groupBy, totals: d.totals.filter((t) => columns.includes(t.fieldId)) };
  }
  const summary: ReportBody = { filter: d.filter, kind: 'summary', groups: d.groups.map(unkeyed), values: d.values.map(unkeyed) };
  const { type, valueKey } = d.chart;
  if (!type) return summary;
  // The count is 0 and a line its place from 1; a line that is gone is -1, which the check refuses until another is chosen.
  const value = valueKey === null ? 0 : d.values.findIndex((v) => v.key === valueKey) + 1 || -1;
  return { ...summary, chart: { type, value } };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------------------------------------------
// The pages

/** `/tables/:tableId/reports/new` designs a new report of the table; `/reports/:reportId/edit` changes a report. */
export function ReportDesigner() {
  const { tableId, reportId } = useParams();
  return reportId !== undefined ? <EditReportPage key={reportId} reportId={reportId} /> : <NewReportPage key={tableId} tableId={tableId ?? ''} />;
}

/**
 * What the page shows until its design can be drawn: loading, not found, or a failure to try again. A first read asked
 * again has no data and goes back to loading, so the failure Try again asks about stays on screen, its button held and
 * keeping focus, until the read is answered. Once Try again was pressed, what is drawn next takes focus: the loading
 * line, the page that says what is not there, a new failure's Try again; the designer puts it on its heading.
 * `fresh` is false while what the query holds was read before the page opened: it is not drawn, and the page waits for its
 * own read as if it held nothing.
 */
function waiting(query: UseQueryResult<unknown>, what: 'table' | 'report', retry: Retry, name: string, fresh = true): ReactNode {
  if (query.data && fresh) return null;
  const asked = retry.asked[name];
  if (asked && query.isFetching) return <ReadFailure message={asked.message} at={asked.at} fetching retried onRetry={() => undefined} />;
  if (query.isPending && query.fetchStatus !== 'idle') return <LoadingLine text={`Loading ${what}...`} takeFocus={retry.retried} />;
  if (query.error instanceof ApiFailure && query.error.code === 'not_found') return <NotFound what={what} backTo="/apps" backLabel="Back to your apps" takeFocus={retry.retried} />;
  if (query.error instanceof ApiFailure && query.error.code === 'unauthenticated') return <LoadingLine text={`Loading ${what}...`} takeFocus={retry.retried} />;
  if (!query.error) return <LoadingLine text={`Loading ${what}...`} takeFocus={retry.retried} />;
  const failure = { message: query.error.message || UNEXPECTED, at: query.errorUpdatedAt };
  return <ReadFailure message={failure.message} at={failure.at} fetching={query.isFetching} retried={retry.retried}
    onRetry={() => { retry.markRetried(name, failure); void query.refetch(); }} />;
}

function ReadFailure({ message, at, fetching, retried, onRetry }: { message: string; at: number; fetching: boolean; retried: boolean; onRetry(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (retried) button.current?.focus();
  }, []); // once, as the failure is drawn in place of something else
  return (
    <Page title="Report">
      {/* A new alert for each failure, so the same words are said again. */}
      <p key={at} role="alert" className="form-alert">{message}</p>
      <button ref={button} type="button" className="tap" {...holdProps(fetching)} onClick={() => { if (!fetching) onRetry(); }}>Try again</button>
    </Page>
  );
}

/** Whether a Try again of the page's reads was pressed, and the failure each read was asked again about. */
interface Retry {
  retried: boolean;
  asked: Record<string, { message: string; at: number }>;
  markRetried(name: string, failure: { message: string; at: number }): void;
}

function useRetry(): Retry {
  const [asked, setAsked] = useState<Retry['asked'] | null>(null);
  return { retried: asked !== null, asked: asked ?? {}, markRetried: (name, failure) => setAsked((now) => ({ ...now, [name]: failure })) };
}

/** The app's tables, which give lookups and rollups their kinds; the page's own table as it was read stands for itself. */
function useTables(table: TableDef | undefined) {
  const appId = table?.appId ?? '';
  // Read only for someone who may design the table: nobody else is drawn the designer.
  const query = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId), enabled: table !== undefined && rightsOf(table).design });
  return query;
}

function tablesMap(table: TableDef, all: TableDef[]): ReadonlyMap<string, TableDef> {
  return new Map([...all.map((t) => [t.id, t] as const), [table.id, table]]);
}

/** The designer for someone who may not design the table: as far as they are concerned there is no such page. */
function NoDesign({ takeFocus }: { takeFocus: boolean }) {
  return <NotFound what="page" backTo="/apps" backLabel="Back to your apps" takeFocus={takeFocus} />;
}

function NewReportPage({ tableId }: { tableId: string }) {
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const tables = useTables(table.data);
  const retry = useRetry();
  const wait = waiting(table, 'table', retry, 'table');
  if (wait || !table.data) return wait;
  if (!rightsOf(table.data).design) return <NoDesign takeFocus={retry.retried} />;
  const waitTables = waiting(tables, 'table', retry, 'tables');
  if (waitTables || !tables.data) return waitTables;
  return <Designer table={table.data} tables={tablesMap(table.data, tables.data)} report={null} focusHeading={retry.retried}
    save={(input) => createReport(tableId, input)} />;
}

function EditReportPage({ reportId }: { reportId: string }) {
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: reportKey(reportId), queryFn: () => fetchReport(reportId) });
  const tables = useTables(view.data?.table);
  const retry = useRetry();
  // The design, and the version a save is sent under, come only from a read made for this visit, never from a copy an
  // earlier visit left in the cache. Once one has landed the designer stays drawn, whatever a later read of it meets.
  const readThisVisit = useRef(false);
  if (view.isSuccess && view.isFetchedAfterMount) readThisVisit.current = true;
  const fresh = readThisVisit.current;
  const wait = waiting(view, 'report', retry, 'report', fresh);
  if (wait || !view.data) return wait;
  if (!rightsOf(view.data.table).design) return <NoDesign takeFocus={retry.retried} />;
  const waitTables = waiting(tables, 'table', retry, 'tables');
  if (waitTables || !tables.data) return waitTables;
  const { report, table } = view.data;
  return <Designer table={table} tables={tablesMap(table, tables.data)} report={report} focusHeading={retry.retried}
    save={(input, version) => updateReport(reportId, { ...input, version })} create={(input) => createReport(table.id, input)}
    readAgain={() => queryClient.fetchQuery({ queryKey: reportKey(reportId), queryFn: () => fetchReport(reportId), staleTime: 0 })} />;
}

// ---------------------------------------------------------------------------------------------------------------
// Failures

/** The places a save's field messages can name, as the report's check gives them. */
const PART_KEY = /^(kind|filter|columns|sort|groupBy|totals|groups|values|chart)(\.\d+)?$/;

/** What the last failed save shows: messages by place, the alert above Save, and what it offers. */
interface Failure {
  fields: Record<string, string>; alert: string | null; tryAgain: boolean; overwrite: boolean; saveAsNew: boolean;
  /** The table is gone too: nothing can be saved, and the alert leads back to the list of apps. */
  tableGone: boolean;
}

/**
 * Sorts a failed save. One that may go through if sent again says Not saved and offers Try again; another save of the
 * same version offers to save over it; a taken name goes under the name box; a message about a part goes under it; any
 * other refusal is the alert. While a stored report is being changed (`editing`), not found means it was deleted: the
 * design can be saved as a new report.
 */
function failureOf(err: unknown, editing: boolean): Failure {
  const none: Failure = { fields: {}, alert: null, tryAgain: false, overwrite: false, saveAsNew: false, tableGone: false };
  if (!(err instanceof ApiFailure) || mayGoThroughAgain(err)) return { ...none, alert: notSaved(failureMessage(err)), tryAgain: true };
  if (editing && err.code === 'not_found') return { ...none, alert: REPORT_DELETED, saveAsNew: true };
  if (err.code === 'conflict' && err.message === REPORT_MESSAGES.changed) return { ...none, alert: err.message, overwrite: true };
  if (err.code === 'conflict') return { ...none, fields: { name: err.fields?.name ?? err.message } };
  const fields: Record<string, string> = {};
  const others: string[] = [];
  for (const [key, message] of Object.entries(err.fields ?? {})) {
    if (key === 'name' || PART_KEY.test(key)) fields[key] = message;
    else others.push(message);
  }
  const alert = others.length > 0 ? others.join(' ') : Object.keys(fields).length > 0 ? null : err.message;
  return { ...none, fields, alert };
}

/** How a place is said in the line beside Save. */
const placeWords = (key: string) => (key === 'name' ? 'Report name' : problemPlace(key));
const sentence = (text: string) => (text.endsWith('.') ? text : `${text}.`);

/** The preview's last outcome. */
type Preview =
  | { kind: 'none' }
  | { kind: 'problem'; text: string; n: number }
  | { kind: 'failed'; error: unknown; n: number }
  | { kind: 'shown'; body: ReportBody; design: ReportBody; result: ReportResult };

// ---------------------------------------------------------------------------------------------------------------
// The designer

interface DesignerProps {
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  /** The report being changed, or null for a new one. */
  report: ReportDef | null;
  save(input: ReportInput, version: number): Promise<ReportDef>;
  /** Saves the design as a new report of the table, once the report being changed was deleted. */
  create?(input: ReportInput): Promise<ReportDef>;
  /**
   * The report and its table as now saved, for saving over another person's changes; the page then draws the table as
   * it is now.
   */
  readAgain?(): Promise<ReportView>;
  /** Put focus on the heading once, as the page is drawn (it took the place of a Try again that had focus). */
  focusHeading?: boolean;
}

/** What a part's focus target is after an Add, a Remove or a Move, found once the change is drawn. */
type FocusTarget = { selector: string; fallback?: string };

function Designer({ table, tables, report, save, create, readAgain, focusHeading = false }: DesignerProps) {
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, []); // once, as the page is drawn
  const queryClient = useQueryClient();
  const [design, setDesign] = useState(() => startingDesign(table, report));
  // What the page opened with; it asks before leaving only while what it would save differs from this.
  const [opened] = useState(() => {
    const start = startingDesign(table, report);
    return { name: start.name, body: bodyOf(start) };
  });
  const [version, setVersion] = useState(report?.version ?? 0);
  // The report being changed was deleted: Save now saves the design as a new report.
  const [gone, setGone] = useState(false);
  // Saving as a new report found the table gone too: nothing more can be saved from this page.
  const [tableGone, setTableGone] = useState(false);
  // Fields no longer in the table, in the order the stored list shows them: each keeps its number while the page is open.
  const [goneOrder] = useState(() => {
    const ids = new Set(table.fields.map((f) => f.id));
    return report?.kind === 'list' ? listOf(report.columns).filter((id) => !ids.has(id)) : [];
  });
  // While a save is out the page takes no change: what it shows stays what was sent.
  const [saving, setSaving] = useState(false);
  // Set from the press until the answer, so a second press before the page draws again sends nothing.
  const out = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Each failed save, so the page brings its message to the person once it is drawn, and says repeated words again.
  const [failures, setFailures] = useState(0);
  const alertBox = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview>({ kind: 'none' });
  const [previewing, setPreviewing] = useState(false);
  const previewOut = useRef(false);
  const [moved, setMoved] = useState('');
  const [focusTo, setFocusTo] = useState<{ target: FocusTarget; n: number } | null>(null);
  const bar = useBarPadding();

  const fitting = filterFields(table, tables);
  const orderFields = fitting.filter((f) => f.kind !== 'attachment');
  const numberFields = fitting.filter((f) => f.kind === 'number');
  const noFields = table.fields.length === 0;
  const fieldLines = fieldLinesFor(design.fields, table);
  // Fields no longer in the table, still shown by a stored list: numbered by their order in the stored list when there was
  // more than one, so each line has a name of its own and keeps it as lines move or leave.
  const goneIds = fieldLines.filter((l) => !table.fields.some((f) => f.id === l.fieldId)).map((l) => l.fieldId);
  const goneNumbers = [...goneOrder, ...goneIds.filter((id) => !goneOrder.includes(id))];
  const lineName = (fieldId: string) => {
    if (!goneIds.includes(fieldId)) return fieldName(table, fieldId);
    return goneNumbers.length > 1 ? `${FIELD_GONE_NAME} (${goneNumbers.indexOf(fieldId) + 1})` : FIELD_GONE_NAME;
  };
  const body = bodyOf(design);
  const checked = checkReport(body, table, tables, 'save');
  const problems = checked.ok ? {} : checked.problems;
  // The server's words go where the design's own check has none.
  const shownProblems: Record<string, string> = { ...(failure?.fields ?? {}), ...problems };
  const leave = useLeaveGuard(!sameJson({ name: design.name, body }, opened), LEAVE_REPORT);
  const named = design.name.trim() !== '';
  // Save is unavailable for these reasons; while a save is out it is held instead, so it keeps focus.
  const canSave = named && checked.ok && !noFields && !tableGone;
  const reasons = (tableGone ? [TABLE_DELETED] : noFields ? [NO_REPORT_FIELDS] : [named ? null : REPORT_NAME_NEEDED, checked.ok ? null : FIX_PARTS])
    .flatMap((r) => (r ? [sentence(r)] : []));
  const serverSaid = Object.entries(failure?.fields ?? {}).map(([key, message]) => sentence(`${placeWords(key)}: ${message}`));

  // After a failed save: to the name box when its message is there, else to the first part with one, else to the alert
  // in the bar beside Save. While a dialog is over the page (a session that ended) the dialog keeps focus; when it
  // closes it gives focus back to the control it was opened from, and when that control is gone (an alert replaced by
  // this failure's), focus comes here instead of staying on the page body.
  useEffect(() => {
    if (failures === 0 || !failure) return;
    const target = (): HTMLElement | null => {
      if (failure.fields.name) return document.querySelector<HTMLInputElement>('.report-design [data-name] input');
      const first = Object.keys(failure.fields)[0];
      return (first ? placeControl(first) : null) ?? alertBox.current;
    };
    // The page under a dialog is out of reach (`inert`) until the dialog has gone: focus can only be put on it after that.
    const blocked = () => document.querySelector('[aria-modal="true"]') !== null || document.querySelector('.report-design')?.closest('[inert]') != null;
    if (!blocked()) {
      const el = target();
      if (el) bringIntoView(el);
      return;
    }
    const watch = new MutationObserver(() => {
      if (blocked()) return;
      watch.disconnect();
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const el = target();
      if (el) bringIntoView(el);
    });
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
    return () => watch.disconnect();
  }, [failures]);

  // Focus moved by an Add, a Remove or a Move goes to its target once the change is drawn.
  useEffect(() => {
    if (!focusTo) return;
    const { selector, fallback } = focusTo.target;
    const wanted = document.querySelector<HTMLElement>(selector);
    const usable = (el: HTMLElement | null) => el && !(el as HTMLButtonElement).disabled ? el : null;
    (usable(wanted) ?? (fallback ? document.querySelector<HTMLElement>(fallback) : null))?.focus();
  }, [focusTo]);

  const focusLater = (target: FocusTarget) => setFocusTo((last) => ({ target, n: (last?.n ?? 0) + 1 }));

  /** Every change to the design goes through here: nothing while a save is out, and the server's words about parts go. */
  function change(next: (d: Design) => Design, nameOnly = false) {
    if (out.current) return false;
    setDesign(next);
    if (failure) {
      const fields = Object.fromEntries(Object.entries(failure.fields).filter(([key]) => (nameOnly ? key !== 'name' : key === 'name')));
      if (Object.keys(fields).length !== Object.keys(failure.fields).length) setFailure({ ...failure, fields });
    }
    return true;
  }

  /** Where the server's message about a place is shown: the control to bring into view for it. */
  function placeControl(key: string): HTMLElement | null {
    const m = /^(\w+)(?:\.(\d+))?$/.exec(key);
    if (!m) return null;
    const [, part, at] = m;
    const n = at === undefined ? null : Number(at);
    const first = (el: Element | null | undefined) => el?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)') ?? null;
    if (part === 'filter') {
      const builder = document.querySelector('.report-design .filter-builder');
      return n === null ? first(builder) : first(builder?.querySelector(`.design-lines > li:nth-child(${n + 1})`));
    }
    if (part === 'totals' && n !== null) {
      const total = body.kind === 'list' ? body.totals[n] : undefined;
      return total ? first(document.querySelector(`[data-place="totals-of-${CSS.escape(total.fieldId)}"]`)) : null;
    }
    const lists: Record<string, Keyed<object>[]> = { sort: design.sort, groups: design.groups, values: design.values };
    if (n !== null && lists[part!]) {
      const line = lists[part!]![n];
      return line ? first(document.querySelector(`[data-line="${part}-${line.key}"]`)) : null;
    }
    return first(document.querySelector(`[data-place="${part}"]`));
  }

  // ---- The designer's own lists. Add puts focus on the new line's first control; Remove on the next line's, else the
  // previous one's, else the list's Add button.

  function addLine<K extends 'sort' | 'groups' | 'values'>(part: K, line: Design[K][number] | null) {
    if (!line) return;
    if (change((d) => ({ ...d, [part]: [...d[part], line] }))) focusLater({ selector: `[data-line="${part}-${line.key}"] select` });
  }

  function removeLine(part: 'sort' | 'groups' | 'values', n: number) {
    const lines: Keyed<object>[] = design[part];
    const neighbour = lines[n + 1] ?? lines[n - 1];
    // With no line left and Add unavailable (no field fits), the part itself takes focus.
    const target = neighbour ? `[data-line="${part}-${neighbour.key}"] select` : `[data-add="${part}"]`;
    if (change((d) => ({ ...d, [part]: (d[part] as Keyed<object>[]).filter((_, i) => i !== n) }))) {
      focusLater({ selector: target, fallback: `[data-place="${part}"]` });
    }
  }

  function changeLine<K extends 'sort' | 'groups' | 'values'>(part: K, n: number, next: Partial<Design[K][number]>) {
    change((d) => ({ ...d, [part]: (d[part] as Keyed<object>[]).map((l, i) => (i === n ? { ...l, ...next } : l)) }));
  }

  const firstOrder = orderFields[0];
  const newSort = () => (firstOrder ? keyed<SortLevel>({ fieldId: firstOrder.field.id, dir: 'asc' }) : null);
  const newGroup = () => (firstOrder ? keyed<ReportGroup>(groupOn(firstOrder.field.id, firstOrder.kind, null, 'asc')) : null);
  const newValue = () => (numberFields[0] ? keyed<ReportTotal>({ fieldId: numberFields[0].field.id, fn: 'sum' }) : null);

  function moveField(index: number, dir: 'up' | 'down') {
    const to = dir === 'up' ? index - 1 : index + 1;
    if (to < 0 || to >= fieldLines.length) return;
    const order = fieldLines.slice();
    [order[index], order[to]] = [order[to]!, order[index]!];
    const fieldId = fieldLines[index]!.fieldId;
    if (!change((d) => ({ ...d, fields: order }))) return;
    setMoved(`${lineName(fieldId)} moved to position ${to + 1} of ${order.length}`);
    const line = `[data-line="field-${CSS.escape(fieldId)}"]`;
    focusLater({ selector: `${line} button[data-move="${dir}"]`, fallback: `${line} button[data-move="${dir === 'up' ? 'down' : 'up'}"]` });
  }

  function showField(fieldId: string, on: boolean) {
    if (!on && goneIds.includes(fieldId)) {
      // A field no longer in the table can't be shown again: its line leaves the list, and focus goes to a neighbour's Show.
      const index = fieldLines.findIndex((l) => l.fieldId === fieldId);
      const neighbour = fieldLines[index + 1] ?? fieldLines[index - 1];
      if (change((d) => ({ ...d, fields: fieldLinesFor(d.fields, table).filter((l) => l.fieldId !== fieldId) }))) {
        focusLater({ selector: neighbour ? `[data-line="field-${CSS.escape(neighbour.fieldId)}"] input` : '[data-place="columns"]',
          fallback: '[data-place="columns"]' });
      }
      return;
    }
    change((d) => ({ ...d, fields: fieldLinesFor(d.fields, table).map((l) => (l.fieldId === fieldId ? { ...l, on } : l)) }));
  }

  function toggleTotal(fieldId: string, fn: TotalFn, on: boolean) {
    change((d) => ({ ...d, totals: on ? [...d.totals.filter((t) => t.fieldId !== fieldId || t.fn !== fn), { fieldId, fn }]
      : d.totals.filter((t) => t.fieldId !== fieldId || t.fn !== fn) }));
  }

  // ---- Save

  /**
   * After a save answered about a part or by another person's save, the report's table may have changed under the page
   * (a field deleted elsewhere): the page reads it (the report too, when changing one) and the app's tables again, so a
   * field that is gone is drawn as gone and the design is checked against the table as it is now.
   */
  function readTableAgain() {
    void queryClient.invalidateQueries({ queryKey: report ? reportKey(report.id) : tableKey(table.id) });
    void queryClient.invalidateQueries({ queryKey: tablesKey(table.appId) });
  }

  /**
   * Saves the design (`checkedBody`, or the design as this draw checked it): over the stored report with `overVersion`
   * (its version as now saved) or the version it was opened at, or as a new report once the stored one was deleted.
   * While it is out every control is held and keeps focus, and the last failure's alert stays with its buttons held until
   * the answer replaces it.
   */
  async function submit(overVersion?: number, checkedBody?: ReportBody) {
    const sending = checkedBody ?? (canSave && checked.ok ? checked.report : null);
    if (!sending || out.current) return;
    out.current = true;
    setSaving(true);
    const input: ReportInput = { name: design.name, ...sending };
    try {
      const saved = gone && create ? await create(input) : await save(input, overVersion ?? version);
      await refreshReports(queryClient, { id: table.id, appId: table.appId });
      leave.allowLeave();
      navigate(`/reports/${encodeURIComponent(saved.id)}`, { state: SAVED_ARRIVAL });
    } catch (err) {
      if (gone && err instanceof ApiFailure && err.code === 'not_found') {
        setTableGone(true);
        failed({ ...failureOf(err, false), alert: TABLE_DELETED, tableGone: true });
      } else {
        const next = failureOf(err, report !== null && !gone);
        failed(next);
        if (next.overwrite || Object.keys(next.fields).some((key) => key !== 'name')) readTableAgain();
      }
    } finally {
      out.current = false;
    }
  }

  function failed(next: Failure) {
    if (next.saveAsNew) setGone(true);
    setFailure(next);
    setFailures((n) => n + 1);
    setSaving(false);
  }

  /**
   * Reads the report and its table as now saved, checks the same design against that table, and saves it over the
   * report's current version. A design that no longer fits (a field it shows was deleted) is not sent: its parts are
   * marked as a refused save's are, and the next Save goes over the version just read.
   */
  async function saveOver() {
    if (out.current || !readAgain || !named || noFields || tableGone) return;
    out.current = true;
    setSaving(true);
    let now: ReportView;
    try {
      now = await readAgain();
    } catch (err) {
      const next = failureOf(err, true);
      // A fetch that may go through if sent again is offered again as it was asked for.
      failed(next.tryAgain ? { ...next, tryAgain: false, overwrite: true } : next);
      out.current = false;
      return;
    }
    out.current = false;
    setVersion(now.report.version);
    const fresh = checkReport(body, now.table, tablesMap(now.table, [...tables.values()]), 'save');
    if (!fresh.ok) {
      failed({ fields: fresh.problems, alert: null, tryAgain: false, overwrite: false, saveAsNew: false, tableGone: false });
      return;
    }
    await submit(now.report.version, fresh.report);
  }

  // ---- Preview

  async function runPreview() {
    if (out.current || previewOut.current) return;
    if (noFields) {
      setPreview((p) => ({ kind: 'problem', text: NO_REPORT_FIELDS, n: ('n' in p ? p.n : 0) + 1 }));
      return;
    }
    if (!checked.ok) {
      setPreview((p) => ({ kind: 'problem', text: sentence(FIX_PARTS), n: ('n' in p ? p.n : 0) + 1 }));
      return;
    }
    previewOut.current = true;
    setPreviewing(true);
    const sent = checked.report;
    try {
      const result = await previewReport(table.id, sent);
      setPreview({ kind: 'shown', body: sent, design: body, result });
    } catch (error) {
      setPreview((p) => ({ kind: 'failed', error, n: ('n' in p ? p.n : 0) + 1 }));
    } finally {
      previewOut.current = false;
      setPreviewing(false);
    }
  }

  const alert = failure?.alert ?? null;
  const hold = holdProps(saving);
  const held = saving;

  return (
    // A wide page, so the preview has the room the report page gives a result; the parts that are designed keep the
    // width of an ordinary page (styles.css).
    <AppScope.Provider value={table.appId}>
      <section className="page wide report-design">
        <Link className="back" to={buildPath(table.appId)}>Back to Build</Link>
        <h1 ref={heading} tabIndex={-1}>{report ? `Edit ${report.name}` : 'New report'}</h1>
        <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div data-name>
            <TextField label="Report name" value={design.name} error={failure?.fields.name} readOnly={held} autoComplete="off"
              onChange={(e) => { const name = e.target.value; change((d) => ({ ...d, name }), true); }} />
          </div>
          {noFields ? <p className="hint">{NO_REPORT_FIELDS}</p> : (
            <>
              <Part place="kind" message={shownProblems.kind}>
                {(describe) => (
                  <div className="field">
                    <KindSelect value={design.kind} held={held} describe={describe}
                      onChange={(kind) => change((d) => ({ ...d, kind }))} />
                  </div>
                )}
              </Part>
              <FilterBuilder table={table} tables={tables} filter={design.filter} problems={shownProblems} held={held}
                onChange={(filter) => change((d) => ({ ...d, filter }))} />
              {design.kind === 'list' ? (
                <>
                  <fieldset className="design-part" data-place="columns" tabIndex={-1} aria-describedby={shownProblems.columns ? 'columns-problem' : undefined}>
                    <legend>Fields shown</legend>
                    {shownProblems.columns ? <p id="columns-problem" className="field-error">{shownProblems.columns}</p> : null}
                    <p role="status" className="sr-only">{moved}</p>
                    <ol className="design-lines">
                      {fieldLines.map((line, index) => (
                        <li key={line.fieldId} data-line={`field-${line.fieldId}`}>
                          <FieldShownLine name={lineName(line.fieldId)} on={line.on} held={held} first={index === 0}
                            last={index === fieldLines.length - 1} onShow={(on) => showField(line.fieldId, on)}
                            onMove={(dir) => moveField(index, dir)} />
                        </li>
                      ))}
                    </ol>
                  </fieldset>
                  <LinesPart legend="Sorting" part="sort" problem={shownProblems.sort} addLabel="Add sort" held={held}
                    full={design.sort.length >= REPORT_LIMITS.maxSortLevels} fullText={REPORT_MESSAGES.sortTooMany}
                    none={orderFields.length === 0} noneText={NO_ORDER_FIELDS} onAdd={() => addLine('sort', newSort())}>
                    {design.sort.map((level, n) => (
                      <li key={level.key} data-line={`sort-${level.key}`}>
                        <OrderLine legend={`Sort ${n + 1}`} fieldLabel="Sort by" table={table} fields={orderFields} fieldId={level.fieldId}
                          dir={level.dir} problem={shownProblems[`sort.${n}`]} held={held}
                          removeLabel={`Remove sort ${n + 1}`} onRemove={() => removeLine('sort', n)}
                          onChange={(next) => changeLine('sort', n, { fieldId: next.fieldId, dir: next.dir })} />
                      </li>
                    ))}
                  </LinesPart>
                  <fieldset className="design-part" data-place="groupBy" aria-describedby={shownProblems.groupBy ? 'group-by-problem' : undefined}>
                    <legend>Grouping</legend>
                    <GroupControls table={table} fields={orderFields} group={design.groupBy} held={held} allowNone
                      problem={shownProblems.groupBy} problemId="group-by-problem"
                      onChange={(groupBy) => change((d) => ({ ...d, groupBy }))} />
                  </fieldset>
                  <TotalsPart table={table} tables={tables} nameOf={lineName} fieldLines={fieldLines} totals={design.totals} body={body}
                    problems={shownProblems} held={held} anyNumber={numberFields.length > 0} onToggle={toggleTotal} />
                </>
              ) : (
                <>
                  <LinesPart legend="Groupings" part="groups" problem={shownProblems.groups} addLabel="Add grouping" held={held}
                    full={design.groups.length >= REPORT_LIMITS.maxGroupLevels} fullText={REPORT_MESSAGES.groupsNeeded}
                    none={orderFields.length === 0} noneText={NO_ORDER_FIELDS} onAdd={() => addLine('groups', newGroup())}
                    quietFull={shownProblems.groups === REPORT_MESSAGES.groupsNeeded}>
                    {design.groups.map((g, n) => (
                      <li key={g.key} data-line={`groups-${g.key}`}>
                        <GroupLine n={n} table={table} fields={orderFields} group={g} problem={shownProblems[`groups.${n}`]} held={held}
                          onRemove={() => removeLine('groups', n)} onChange={(next) => changeLine('groups', n, next)} />
                      </li>
                    ))}
                  </LinesPart>
                  <LinesPart legend="Values" part="values" problem={shownProblems.values} addLabel="Add value" held={held}
                    full={design.values.length >= REPORT_LIMITS.maxValues} fullText={REPORT_MESSAGES.valuesTooMany}
                    none={numberFields.length === 0} noneText={NO_NUMBER_FIELDS} onAdd={() => addLine('values', newValue())}
                    intro={<p className="hint">{COUNT_SHOWN}</p>}>
                    {design.values.map((v, n) => (
                      <li key={v.key} data-line={`values-${v.key}`}>
                        <ValueLine n={n} table={table} fields={numberFields} value={v} problem={shownProblems[`values.${n}`]} held={held}
                          onRemove={() => removeLine('values', n)} onChange={(next) => changeLine('values', n, next)} />
                      </li>
                    ))}
                  </LinesPart>
                  <ChartPart table={table} chart={design.chart} values={design.values} problem={shownProblems.chart} held={held}
                    onChange={(chart) => change((d) => ({ ...d, chart }))} />
                </>
              )}
            </>
          )}
          <PreviewPart table={table} preview={preview} running={previewing} held={held} stale={preview.kind === 'shown' && !sameJson(preview.design, body)}
            onPreview={() => void runPreview()} hold={hold} />
          <div ref={bar} className="design-actions">
            {/* In the bar, right above Save, so the bar never covers it. */}
            {alert ? (
              <div key={failures} ref={alertBox} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
                <span>{alert}</span>
                {failure?.tryAgain ? <button type="button" {...hold} onClick={() => { if (!saving) void submit(); }}>Try again</button> : null}
                {failure?.overwrite ? <button type="button" {...hold} onClick={() => { if (!saving) void saveOver(); }}>Save over their changes</button> : null}
                {failure?.saveAsNew ? <button type="button" {...hold} onClick={() => { if (!saving) void submit(); }}>Save as a new report</button> : null}
                {failure?.tableGone ? <Link className="button" to="/apps">Back to your apps</Link> : null}
              </div>
            ) : null}
            {/* Says why Save is off as the reason appears or changes, and the server's words about a part after a save; an
                empty region says nothing. */}
            <p role="status" className="field-error list-problem">
              {saving ? SAVING_REPORT : reasons.join(' ')}
              {serverSaid.length > 0 && !saving ? <span key={failures}>{`${reasons.length > 0 ? ' ' : ''}${serverSaid.join(' ')}`}</span> : null}
            </p>
            <button type="submit" className="primary" disabled={!canSave} {...hold}>Save</button>
          </div>
        </form>
        {leave.prompt}
      </section>
    </AppScope.Provider>
  );
}

const fieldName = (table: TableDef, fieldId: string) => table.fields.find((f) => f.id === fieldId)?.name ?? FIELD_GONE_NAME;

/** A grouping on a field: a date's bucket is kept, or day when the field is first chosen; any other field has none. */
function groupOn(fieldId: string, kind: ValueKind, bucket: DateBucket | null, dir: SortDir): ReportGroup {
  return { fieldId, bucket: kind === 'date' ? bucket ?? 'day' : null, dir };
}

/** Ties a part's message to it. */
export type Describe = { 'aria-describedby'?: string; 'aria-invalid'?: true };

export function Part({ place, message, children }: { place: string; message: string | undefined; children(describe: Describe): ReactNode }) {
  const id = useId();
  const describe: Describe = message ? { 'aria-describedby': id, 'aria-invalid': true } : {};
  return (
    <div data-place={place}>
      {children(describe)}
      {message ? <p id={id} className="field-error">{message}</p> : null}
    </div>
  );
}

function KindSelect({ value, held, describe, onChange }: { value: ReportKind; held: boolean; describe: Describe; onChange(kind: ReportKind): void }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>Kind</label>
      <select id={id} value={value} {...holdProps(held)} {...describe}
        onChange={(e) => { if (!held) onChange(e.target.value === 'summary' ? 'summary' : 'list'); }}>
        <option value="list">List</option>
        <option value="summary">Summary</option>
      </select>
    </>
  );
}

/** One field among those a list can show: a group named by the field, with Show and its place in the order. */
function FieldShownLine({ name, on, held, first, last, onShow, onMove }: {
  name: string; on: boolean; held: boolean; first: boolean; last: boolean; onShow(on: boolean): void; onMove(dir: 'up' | 'down'): void;
}) {
  return (
    <fieldset className="design-line">
      <legend>{name}</legend>
      <MoveButtons first={first} last={last} held={held} onMove={onMove} />
      <div className="line-body">
        <label className="check">
          <input type="checkbox" checked={on} {...holdTick(held)} onChange={(e) => { if (!held) onShow(e.target.checked); }} />
          Show
        </label>
      </div>
    </fieldset>
  );
}

/**
 * A part that is a list of lines (sorts, groupings, values): its message, the lines, and its Add button with a status line
 * that says why Add does nothing at the limit.
 */
export function LinesPart({ legend, part, problem, addLabel, held, full, fullText, none, noneText, onAdd, intro, quietFull, children }: {
  legend: string; part: string; problem: string | undefined; addLabel: string; held: boolean; full: boolean; fullText: string;
  none: boolean; noneText: string; onAdd(): void; intro?: ReactNode; quietFull?: boolean; children: ReactNode[];
}) {
  const id = useId();
  const hintId = `${id}-none`;
  return (
    <fieldset className="design-part" data-place={part} tabIndex={-1} aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend>{legend}</legend>
      {intro}
      {problem ? <p id={`${id}-problem`} className="field-error">{problem}</p> : null}
      {children.length > 0 ? <ol className="design-lines">{children}</ol> : null}
      <div className="filter-add">
        <button type="button" data-add={part} {...holdProps(held)} disabled={full || none} aria-describedby={none ? hintId : undefined}
          aria-disabled={!full && !none && held ? true : undefined} onClick={() => { if (!held && !full) onAdd(); }}>{addLabel}</button>
        {none ? <p id={hintId} className="hint">{noneText}</p> : null}
        {/* Says why Add does nothing more; there, empty, before it has anything to say. */}
        <p role="status" className="hint">{full && !quietFull ? fullText : ''}</p>
      </div>
    </fieldset>
  );
}

/** Where a line's message is about: its field, its order, how dates are grouped, or its function. */
function messageAt(message: string | undefined): 'field' | 'dir' | 'bucket' | 'fn' | null {
  if (!message) return null;
  if (message === REPORT_MESSAGES.dir) return 'dir';
  if (message === REPORT_MESSAGES.bucket) return 'bucket';
  if (message === REPORT_MESSAGES.totalFn) return 'fn';
  return 'field';
}

/** A select of fields, with the stored field first when it is not one of them (deleted, or no longer fits). */
function FieldSelect({ id, table, fields, value, none, held, describe, first, onChange }: {
  id: string; table: TableDef; fields: { field: FieldDef; kind: ValueKind }[]; value: string; none: boolean; held: boolean;
  describe: Describe; first?: boolean; onChange(fieldId: string, kind: ValueKind | null): void;
}) {
  const own = fields.some((f) => f.field.id === value);
  return (
    <select id={id} value={value} data-first={first ? '' : undefined} {...holdProps(held)} {...describe}
      onChange={(e) => {
        if (held) return;
        const next = e.target.value;
        if (next === '' && none) onChange('', null);
        const found = fields.find((f) => f.field.id === next);
        if (found) onChange(found.field.id, found.kind);
      }}>
      {none ? <option value="">None</option> : null}
      {!own && value !== '' ? <option value={value}>{fieldName(table, value)}</option> : null}
      {fields.map((f) => <option key={f.field.id} value={f.field.id}>{f.field.name}</option>)}
    </select>
  );
}

function DirSelect({ id, value, held, describe, onChange }: { id: string; value: SortDir; held: boolean; describe: Describe; onChange(dir: SortDir): void }) {
  return (
    <select id={id} value={value} {...holdProps(held)} {...describe} onChange={(e) => { if (!held) onChange(e.target.value === 'desc' ? 'desc' : 'asc'); }}>
      <option value="asc">Ascending</option>
      <option value="desc">Descending</option>
    </select>
  );
}

/** A sort level: a group named by its place, with its field, its order and Remove. */
function OrderLine({ legend, fieldLabel, table, fields, fieldId, dir, problem, held, removeLabel, onRemove, onChange }: {
  legend: string; fieldLabel: string; table: TableDef; fields: { field: FieldDef; kind: ValueKind }[]; fieldId: string; dir: SortDir;
  problem: string | undefined; held: boolean; removeLabel: string; onRemove(): void; onChange(next: SortLevel): void;
}) {
  const id = useId();
  const messageId = `${id}-problem`;
  const at = messageAt(problem);
  const describe = (place: string): Describe => (at === place ? { 'aria-describedby': messageId, 'aria-invalid': true } : {});
  return (
    <fieldset className="design-line report-line" aria-describedby={problem ? messageId : undefined}>
      <legend>{legend}</legend>
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-field`}>{fieldLabel}</label>
          <FieldSelect id={`${id}-field`} table={table} fields={fields} value={fieldId} none={false} held={held} describe={describe('field')} first
            onChange={(next) => onChange({ fieldId: next, dir })} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-dir`}>Order</label>
          <DirSelect id={`${id}-dir`} value={dir} held={held} describe={describe('dir')} onChange={(next) => onChange({ fieldId, dir: next })} />
        </div>
        <div className="line-remove">
          <button type="button" aria-label={removeLabel} {...holdProps(held)} onClick={() => { if (!held) onRemove(); }}>Remove</button>
        </div>
        {problem ? <p id={messageId} className="field-error">{problem}</p> : null}
      </div>
    </fieldset>
  );
}

/**
 * A grouping's controls: Group by (with None first for a list), and once a field is chosen, Group dates by for a date and
 * Order.
 */
function GroupControls({ table, fields, group, held, allowNone, problem, problemId, onChange }: {
  table: TableDef; fields: { field: FieldDef; kind: ValueKind }[]; group: ReportGroup | null; held: boolean; allowNone: boolean;
  problem: string | undefined; problemId: string; onChange(group: ReportGroup | null): void;
}) {
  const id = useId();
  const at = messageAt(problem);
  const describe = (place: string): Describe => (at === place ? { 'aria-describedby': problemId, 'aria-invalid': true } : {});
  const kind = group ? fields.find((f) => f.field.id === group.fieldId)?.kind ?? null : null;
  return (
    <div className="line-body">
      <div className="field">
        <label htmlFor={`${id}-field`}>Group by</label>
        <FieldSelect id={`${id}-field`} table={table} fields={fields} value={group?.fieldId ?? ''} none={allowNone} held={held} describe={describe('field')}
          first onChange={(fieldId, k) => onChange(fieldId === '' || !k ? null : groupOn(fieldId, k, group?.bucket ?? null, group?.dir ?? 'asc'))} />
      </div>
      {group && (kind === 'date' || (group.bucket !== null && kind === null)) ? (
        <div className="field">
          <label htmlFor={`${id}-bucket`}>Group dates by</label>
          <select id={`${id}-bucket`} value={group.bucket ?? ''} {...holdProps(held)} {...describe('bucket')}
            onChange={(e) => {
              const bucket = BUCKETS.find((b) => b === e.target.value);
              if (!held && bucket) onChange({ ...group, bucket });
            }}>
            {group.bucket === null || !BUCKETS.includes(group.bucket) ? <option value={group.bucket ?? ''} /> : null}
            {BUCKETS.map((b) => <option key={b} value={b}>{BUCKET_NAMES[b]}</option>)}
          </select>
        </div>
      ) : null}
      {group ? (
        <div className="field">
          <label htmlFor={`${id}-dir`}>Order</label>
          <DirSelect id={`${id}-dir`} value={group.dir} held={held} describe={describe('dir')} onChange={(dir) => onChange({ ...group, dir })} />
        </div>
      ) : null}
      {problem ? <p id={problemId} className="field-error">{problem}</p> : null}
    </div>
  );
}

/** One of a summary's groupings: a group named by its place, with its controls and Remove. */
function GroupLine({ n, table, fields, group, problem, held, onRemove, onChange }: {
  n: number; table: TableDef; fields: { field: FieldDef; kind: ValueKind }[]; group: ReportGroup; problem: string | undefined; held: boolean;
  onRemove(): void; onChange(next: ReportGroup): void;
}) {
  const id = useId();
  const problemId = `${id}-problem`;
  return (
    <fieldset className="design-line report-line" aria-describedby={problem ? problemId : undefined}>
      <legend>{`Grouping ${n + 1}`}</legend>
      <GroupControls table={table} fields={fields} group={group} held={held} allowNone={false} problem={problem} problemId={problemId}
        onChange={(next) => { if (next) onChange(next); }} />
      <div className="line-remove">
        <button type="button" aria-label={`Remove grouping ${n + 1}`} {...holdProps(held)} onClick={() => { if (!held) onRemove(); }}>Remove</button>
      </div>
    </fieldset>
  );
}

/** One of a summary's values: a group named by its place, with Value (the function), Of (the field) and Remove. */
function ValueLine({ n, table, fields, value, problem, held, onRemove, onChange }: {
  n: number; table: TableDef; fields: { field: FieldDef; kind: ValueKind }[]; value: ReportTotal; problem: string | undefined; held: boolean;
  onRemove(): void; onChange(next: ReportTotal): void;
}) {
  const id = useId();
  const messageId = `${id}-problem`;
  const at = messageAt(problem);
  const describe = (place: string): Describe => (at === place ? { 'aria-describedby': messageId, 'aria-invalid': true } : {});
  const fnFits = TOTAL_FNS.includes(value.fn);
  return (
    <fieldset className="design-line report-line" aria-describedby={problem ? messageId : undefined}>
      <legend>{`Value ${n + 1}`}</legend>
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-fn`}>Value</label>
          <select id={`${id}-fn`} data-first="" value={value.fn} {...holdProps(held)} {...describe('fn')}
            onChange={(e) => {
              const fn = TOTAL_FNS.find((f) => f === e.target.value);
              if (!held && fn) onChange({ ...value, fn });
            }}>
            {fnFits ? null : <option value={value.fn} />}
            {TOTAL_FNS.map((fn) => <option key={fn} value={fn}>{TOTAL_NAMES[fn]}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-field`}>Of</label>
          <FieldSelect id={`${id}-field`} table={table} fields={fields} value={value.fieldId} none={false} held={held} describe={describe('field')}
            onChange={(fieldId) => onChange({ ...value, fieldId })} />
        </div>
        <div className="line-remove">
          <button type="button" aria-label={`Remove value ${n + 1}`} {...holdProps(held)} onClick={() => { if (!held) onRemove(); }}>Remove</button>
        </div>
        {problem ? <p id={messageId} className="field-error">{problem}</p> : null}
      </div>
    </fieldset>
  );
}

/**
 * A summary's chart: Show as (Table only or a kind of chart) and, once a chart is chosen, Chart shows (the count or one of
 * the values, held by its line's key, with an empty choice only while its line is gone). The part's message is tied to
 * Chart shows when it asks what the chart shows, and to Show as otherwise.
 */
function ChartPart({ table, chart, values, problem, held, onChange }: {
  table: TableDef; chart: Design['chart']; values: Keyed<ReportTotal>[]; problem: string | undefined; held: boolean;
  onChange(chart: Design['chart']): void;
}) {
  const id = useId();
  const messageId = `${id}-problem`;
  const tied: Describe = problem ? { 'aria-describedby': messageId, 'aria-invalid': true } : {};
  const aboutValue = problem === REPORT_MESSAGES.chartValue;
  const gone = chart.valueKey !== null && !values.some((v) => v.key === chart.valueKey);
  const shows = chart.valueKey === null ? 'count' : gone ? '' : String(chart.valueKey);
  return (
    <fieldset className="design-part" data-place="chart" tabIndex={-1} aria-describedby={problem ? messageId : undefined}>
      <legend>Chart</legend>
      <div className="line-body">
        <div className="field">
          <label htmlFor={`${id}-type`}>Show as</label>
          <select id={`${id}-type`} value={chart.type ?? ''} {...holdProps(held)} {...(aboutValue ? {} : tied)}
            onChange={(e) => {
              if (held) return;
              const type = CHART_TYPES.find((t) => t === e.target.value) ?? null;
              onChange({ ...chart, type });
            }}>
            <option value="">Table only</option>
            {CHART_TYPES.map((t) => <option key={t} value={t}>{CHART_NAMES[t]}</option>)}
          </select>
        </div>
        {chart.type ? (
          <div className="field">
            <label htmlFor={`${id}-value`}>Chart shows</label>
            <select id={`${id}-value`} value={shows} {...holdProps(held)} {...(aboutValue ? tied : {})}
              onChange={(e) => {
                if (held) return;
                const next = e.target.value;
                if (next === 'count') onChange({ ...chart, valueKey: null });
                const line = values.find((v) => String(v.key) === next);
                if (line) onChange({ ...chart, valueKey: line.key });
              }}>
              {gone ? <option value="" /> : null}
              <option value="count">{COUNT_NAME}</option>
              {values.map((v) => <option key={v.key} value={String(v.key)}>{valueName(v, table)}</option>)}
            </select>
          </div>
        ) : null}
        {problem ? <p id={messageId} className="field-error">{problem}</p> : null}
      </div>
    </fieldset>
  );
}

/**
 * A list's totals: a group for each shown field that holds numbers (or already has a total), each with Sum, Average,
 * Smallest and Largest. A total's message goes under its field's group.
 */
function TotalsPart({ table, tables, nameOf, fieldLines, totals, body, problems, held, anyNumber, onToggle }: {
  table: TableDef; tables: ReadonlyMap<string, TableDef>; nameOf(fieldId: string): string; fieldLines: FieldLine[]; totals: ReportTotal[]; body: ReportBody;
  problems: Record<string, string>; held: boolean; anyNumber: boolean; onToggle(fieldId: string, fn: TotalFn, on: boolean): void;
}) {
  const id = useId();
  const numbers = new Set(filterFields(table, tables).filter((f) => f.kind === 'number').map((f) => f.field.id));
  const sent = body.kind === 'list' ? body.totals : [];
  const lines = fieldLines.filter((l) => l.on && (numbers.has(l.fieldId) || totals.some((t) => t.fieldId === l.fieldId)));
  const whole = problems.totals;
  return (
    <fieldset className="design-part" data-place="totals" aria-describedby={whole ? `${id}-problem` : undefined}>
      <legend>Totals</legend>
      {whole ? <p id={`${id}-problem`} className="field-error">{whole}</p> : null}
      {lines.length === 0 ? <p className="hint">{anyNumber ? TOTALS_HINT : NO_NUMBER_FIELDS}</p> : (
        <ul className="design-lines">
          {lines.map((line) => {
            const messages = sent.flatMap((t, n) => (t.fieldId === line.fieldId && problems[`totals.${n}`] ? [problems[`totals.${n}`]!] : []));
            const message = [...new Set(messages)].join(' ');
            const messageId = `${id}-${line.fieldId}`;
            return (
              <li key={line.fieldId}>
                <fieldset className="design-line report-line" data-place={`totals-of-${line.fieldId}`} aria-describedby={message ? messageId : undefined}>
                  <legend>{`Totals of ${nameOf(line.fieldId)}`}</legend>
                  <div className="line-body totals-fns">
                    {TOTAL_FNS.map((fn) => (
                      <label key={fn} className="check">
                        <input type="checkbox" checked={totals.some((t) => t.fieldId === line.fieldId && t.fn === fn)} {...holdTick(held)}
                          onChange={(e) => { if (!held) onToggle(line.fieldId, fn, e.target.checked); }} />
                        {TOTAL_NAMES[fn]}
                      </label>
                    ))}
                    {message ? <p id={messageId} className="field-error">{message}</p> : null}
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}

/**
 * The preview: a hint until it is pressed; the result drawn with the headings of the design that was run, a status line
 * that says when it is cut off, shows only the first page, or is older than the design; or why nothing was run.
 */
function PreviewPart({ table, preview, running, held, stale, hold, onPreview }: {
  table: TableDef; preview: Preview; running: boolean; held: boolean; stale: boolean; hold: ReturnType<typeof holdProps>; onPreview(): void;
}) {
  const id = useId();
  const shown = preview.kind === 'shown' ? preview : null;
  const notes = running ? [PREVIEW_RUNNING] : shown ? [
    stale ? PREVIEW_STALE : '',
    shown.result.kind === 'list' ? previewShowsText(shown.result) : shown.result.truncated ? REPORT_MESSAGES.truncated : '',
  ] : [];
  const status = notes.filter((n) => n !== '').join(' ');
  const failed = preview.kind === 'failed' ? preview.error : null;
  const places = failed instanceof ApiFailure && failed.code === 'invalid' && failed.fields ? Object.entries(failed.fields) : [];
  return (
    <section className="design-part report-preview" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Preview</h2>
      {preview.kind === 'none' ? <p className="hint">{PREVIEW_HINT}</p> : null}
      <button type="button" {...hold} aria-disabled={held || running ? true : undefined}
        onClick={() => { if (!held && !running) onPreview(); }}>Preview</button>
      <p role="status" className="hint report-range">{status}</p>
      {preview.kind === 'problem' ? <p key={preview.n} role="alert" className="form-alert">{preview.text}</p> : null}
      {preview.kind === 'failed' ? (
        <div key={preview.n} role="alert" className="form-alert report-problems">
          <p>{failureMessage(preview.error)}</p>
          {places.length > 0 ? <ul>{places.map(([place, message]) => <li key={place}>{`${problemPlace(place)}: ${message}`}</li>)}</ul> : null}
        </div>
      ) : null}
      {shown ? (
        <div className="report-result" aria-busy={running || undefined}>
          <ReportResultView table={table} body={shown.body} result={shown.result} />
        </div>
      ) : null}
    </section>
  );
}
