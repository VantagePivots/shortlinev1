import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { FieldDef, ListGroupHead, ListResult, RecordDto, ReportResult, ReportView, TableDef } from '@tabulary/shared';
import { readReportFilters, reportFilterQuery } from '@tabulary/shared/report-filters';
import { REPORT_LIMITS, REPORT_MESSAGES, describeReport, problemPlace } from '@tabulary/shared/reports';
import { ROLE_MESSAGES } from '@tabulary/shared/roles';
import { rightsOf } from '../access';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchTable, tableKey } from '../tables/useRecords';
import { displayText } from '../tables/values';
import { Page } from '../ui';
import { printStateOf, readChosen } from '../tables/bulk';
import { fetchReport, placesOf, reportKey, runChosen, runReport } from './api';
import { ReportTotals, countText, recordsText, totalText } from './ReportResult';
import { usePrintedText } from './print';

const LOADING = 'Loading report...';
/** The last page a print reads: 2,000 records at most. */
const LAST_PAGE = REPORT_LIMITS.maxPrintRecords / REPORT_LIMITS.pageSize;
/** A list showing more fields than this is printed on a landscape sheet. */
const PORTRAIT_FIELDS = 6;
/** Up to this many fields (as many as a landscape sheet holds) a list prints in the page's type; past it, in smaller type. */
const FULL_TYPE_FIELDS = 12;
/**
 * The longest word a value or a field's name of a list with `n` fields keeps whole on paper. Every field gets an equal share of the sheet's
 * width (Letter or A4 with the usual margins: 717 px portrait, 979 px landscape) less its cell's padding, counted in
 * characters of the type (a character taken at 0.55 of its size), so whole words alone can never make a table wider than
 * the sheet. A longer word may break, so long text gives way before short values do.
 */
export function wholeWordLength(n: number): number {
  const sheet = n > PORTRAIT_FIELDS ? 979 : 717;
  const type = n > FULL_TYPE_FIELDS ? 11 : 16;
  return Math.max(3, Math.floor((sheet - 16 * n) / (n * 0.55 * type)));
}
const longestWord = (text: string) => text.split(/\s+/).reduce((most, word) => Math.max(most, word.length), 0);
/** Printed in place of the records when a print is taken before every page is read. */
export const PRINT_UNREAD_TEXT = 'This report was still being read when it was printed. Print it again once it says it is ready.';
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
const ofTotal = (read: number, total: number) => `${countText(read)} of ${countText(total)} ${total === 1 ? 'record' : 'records'}`;

/** The print view's status line while it reads: `Read 300 of 5,430 records...`. */
export const printReadText = (read: number, total: number): string => `Read ${ofTotal(read, total)}...`;
/** The status line once every page to print is read: `All 250 records are ready to print.`, or the first of more. */
export const printReadyText = (read: number, total: number): string => {
  if (read < total) return `The first ${ofTotal(read, total)} are ready to print.`;
  if (total === 0) return 'Ready to print.';
  return total === 1 ? '1 record is ready to print.' : `All ${countText(total)} records are ready to print.`;
};
/** Printed above the records when the report holds more than were read. */
export const printCutText = (read: number, total: number): string => `The first ${ofTotal(read, total)}. Export the report for the rest.`;
/** A group's count under its name: `700 records`, or `The first 600 of 700 records` when a cut print holds part of it. */
export const printGroupCountText = (read: number, count: number): string => (read < count ? `The first ${ofTotal(read, count)}` : recordsText(count));
/** The heading of a group's totals: `Total for wheat`, or `Total for wheat, all 700 records` when a cut print holds part of it. */
export const printGroupTotalText = (label: string, read: number, count: number): string =>
  (read < count ? `Total for ${label}, all ${recordsText(count)}` : `Total for ${label}`);
/** The heading of the totals at the end of a cut print, which are the whole report's: `All 2,100 records`. */
export const printAllText = (total: number): string => `All ${recordsText(total)}`;
/** What a failed read begins with: what was read before it, or that nothing was. The failure's message follows. */
export const printPartText = (read: number, total: number | null): string =>
  read > 0 && total !== null ? `Only the first ${ofTotal(read, total)} were read.` : "The report couldn't be read.";

/**
 * `/reports/:reportId/print`: a list whole, every record (up to 2,000) as tables, read a page at a time, then the
 * browser's print dialog, once. A summary prints from its own page, so its address here leads there.
 */
export function PrintView() {
  const { reportId = '' } = useParams();
  return <PrintScreen key={reportId} reportId={reportId} />;
}

function PrintScreen({ reportId }: { reportId: string }) {
  const view = useQuery({ queryKey: reportKey(reportId), queryFn: () => fetchReport(reportId) });
  if (view.isPending) return <p role="status" className="page">{LOADING}</p>;
  const viewCode = codeOf(view.error);
  if (viewCode === 'not_found') return <NotFound what="report" backTo="/apps" backLabel="Back to your apps" />;
  if (!view.data) {
    // A session that ended: the sign-in dialog is over the page, and the report is read again once it is closed.
    if (viewCode === 'unauthenticated') return <p role="status" className="page">{LOADING}</p>;
    return (
      <Page title="Report">
        <p role="alert" className="form-alert">{view.error?.message ?? UNEXPECTED}</p>
        <button type="button" onClick={() => void view.refetch()}>Try again</button>
      </Page>
    );
  }
  // Printing is a way of taking the records away, as export is: without that right nothing is read for it.
  if (!rightsOf(view.data.table).export) return <CantPrint reportId={reportId} view={view.data} />;
  if (view.data.report.kind !== 'list') return <Navigate to={`/reports/${encodeURIComponent(reportId)}`} replace />;
  return <PrintReport reportId={reportId} view={view.data} />;
}

/**
 * A list report's print: every record, or, when the page was left with rows ticked, only those (their ids are in the
 * navigation's state, never in the address; a print opened without them prints the whole list).
 */
function PrintReport({ reportId, view }: { reportId: string; view: ReportView }) {
  const { report, table, timeZone } = view;
  const [params] = useSearchParams();
  const ticked = printStateOf(useLocation().state)?.ids ?? null;
  // The filters the report page was left with, in this address; they narrow every page read.
  const filterKey = reportFilterQuery(readReportFilters(params));
  const filters = useMemo(() => readReportFilters(new URLSearchParams(filterKey.slice(1))), [filterKey]);
  const tickedKey = ticked === null ? '' : ticked.join(',');
  const source: PrintSource = {
    key: `${reportId}?${filterKey}#${tickedKey}`, table, timeZone, title: report.name, words: describeReport(report, table),
    backTo: `/reports/${encodeURIComponent(reportId)}${filterKey === '' ? '' : `?${filterKey.slice(1)}`}`, backLabel: 'Back to the report',
    editTo: `/reports/${encodeURIComponent(reportId)}/edit`, ticked: ticked?.length ?? null,
    read: (page) => (ticked ? runChosen(reportId, ticked, page, filters) : runReport(reportId, page, undefined, filters)),
  };
  return <PrintList source={source} />;
}

/** `/tables/:tableId/print`: the records ticked on a table's page, as its grid shows them, then the browser's print dialog. */
export function TablePrintView() {
  const { tableId = '' } = useParams();
  return <TablePrintScreen key={tableId} tableId={tableId} />;
}

/** What the table's print says when it was opened without records to print (the address typed, or the history gone). */
export const NOTHING_TO_PRINT = 'Nothing is chosen to print. Go back to the table and tick the records to print.';

function TablePrintScreen({ tableId }: { tableId: string }) {
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const chosen = printStateOf(useLocation().state);
  if (table.isPending) return <p role="status" className="page">{LOADING}</p>;
  const code = codeOf(table.error);
  if (code === 'not_found') return <NotFound what="table" backTo="/apps" backLabel="Back to your apps" />;
  if (!table.data) {
    if (code === 'unauthenticated') return <p role="status" className="page">{LOADING}</p>;
    return (
      <Page title="Table">
        <p role="alert" className="form-alert">{table.error?.message ?? UNEXPECTED}</p>
        <button type="button" onClick={() => void table.refetch()}>Try again</button>
      </Page>
    );
  }
  const def = table.data;
  const back = `/tables/${encodeURIComponent(def.id)}`;
  if (!rightsOf(def).export) {
    return (
      <section className="page wide print-view">
        <Link className="back" to={back}>Back to the table</Link>
        <h1>{def.name}</h1>
        <p role="alert" className="form-alert">{ROLE_MESSAGES.cantExport}</p>
      </section>
    );
  }
  if (!chosen) {
    return (
      <section className="page wide print-view">
        <Link className="back" to={back}>Back to the table</Link>
        <h1>{def.name}</h1>
        <p role="status">{NOTHING_TO_PRINT}</p>
      </section>
    );
  }
  const source: PrintSource = {
    key: `${def.id}#${chosen.ids.join(',')}`, table: def, timeZone: null, title: def.name, words: null,
    backTo: back, backLabel: 'Back to the table', editTo: null, ticked: chosen.ids.length,
    read: (page) => readChosen(def.id, chosen.ids, chosen.columns ?? def.fields.map((f) => f.id), page),
  };
  return <PrintList source={source} />;
}

/** The print view for someone whose role may not export the report's table: it says so, and reads and prints nothing. */
function CantPrint({ reportId, view }: { reportId: string; view: ReportView }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The page takes the place of the reading it would have done: its heading has focus once, as it is reached.
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section className="page wide print-view">
      <Link className="back" to={`/reports/${encodeURIComponent(reportId)}`}>Back to the report</Link>
      <p className="report-of">{view.table.name}</p>
      <h1 ref={heading} tabIndex={-1}>{view.report.name}</h1>
      <p role="alert" className="form-alert">{ROLE_MESSAGES.cantExport}</p>
    </section>
  );
}

/** Where the reading is: still reading (Try again reads on too), stopped by a failure, or done and printed. */
type Phase = 'reading' | 'failed' | 'done';
/** A failed read, with what had been read before it; `key` makes each failure a new alert. */
interface Failure { error: unknown; key: number; read: number; total: number | null }

const recordsIn = (pages: ListResult[]) => pages.reduce((n, p) => n + p.records.length, 0);

/** What a print is made from: the table, how to read a page of its records, and the words round them. */
interface PrintSource {
  /** Changes when what is read changes, so the reading starts again. */
  key: string;
  table: TableDef;
  /** The account's time zone for the stamp; null until a page says (a table's print). */
  timeZone: string | null;
  title: string;
  /** What the list shows, in words, under the title; none for a table's own records. */
  words: string | null;
  backTo: string;
  backLabel: string;
  /** Where a designer may change the report; none for a table. */
  editTo: string | null;
  /** How many records were ticked, when only those are printed. */
  ticked: number | null;
  read(page: number): Promise<ReportResult>;
}

/** Said under the title when only the ticked records are printed. */
export const printTickedText = (n: number): string => `Only the ${n === 1 ? '1 record' : `${countText(n)} records`} ticked.`;

function PrintList({ source }: { source: PrintSource }) {
  const { table, title, words } = source;
  const { me } = useAuth();
  // The latest way of reading a page: the reading below goes on with it, and starts again only when `source.key` changes.
  const reader = useRef(source.read);
  reader.current = source.read;
  // The pages read so far, in order. The ref is what the reading goes on from; the state is what is drawn.
  const read = useRef<ListResult[]>([]);
  const [pages, setPages] = useState<ListResult[]>([]);
  const zone = source.timeZone ?? (pages[0] && 'timeZone' in pages[0] && typeof pages[0].timeZone === 'string' ? pages[0].timeZone : 'UTC');
  const printed = usePrintedText(zone);
  const [phase, setPhase] = useState<Phase>('reading');
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notFound, setNotFound] = useState(false);
  // Each Try again starts one more reading, from the page that failed.
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  // The read that is out. A reading started again before it is answered (a page drawn twice in development's strict
  // mode) waits for it rather than asking a second time.
  const out = useRef<{ n: number; answer: Promise<ReportResult> } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Set by Try again, whose button goes with its alert once the reading is answered: focus then goes to the heading.
  const focusHeading = useRef(false);

  useEffect(() => {
    // This run's reading: it stops when the page is left (or the run is replaced), and only it, uncancelled, prints.
    let cancelled = false;
    const ask = (n: number) => {
      if (out.current?.n !== n) out.current = { n, answer: reader.current(n) };
      return out.current.answer;
    };
    void (async () => {
      for (let n = read.current.length + 1; ; n++) {
        const answer = ask(n);
        let result: ReportResult;
        try {
          result = await answer;
        } catch (error) {
          if (out.current?.answer === answer) out.current = null;
          if (cancelled) return;
          if (codeOf(error) === 'not_found') {
            setNotFound(true);
            return;
          }
          const last = read.current.at(-1);
          setFailure({ error, key: ++failures.current, read: recordsIn(read.current), total: last ? last.total : null });
          setPhase('failed');
          return;
        }
        if (out.current?.answer === answer) out.current = null;
        if (cancelled) return;
        // Answered with another page than the one asked for: the report shrank while it was read, so it stops here.
        if (result.kind !== 'list' || result.page !== n) break;
        read.current = [...read.current, result];
        // The last page is the latest answer's, and never past 2,000 records.
        if (n >= Math.min(result.pages, LAST_PAGE)) break;
        setPages(read.current);
      }
      // Every record is drawn before the browser takes its copy of the page.
      flushSync(() => {
        setPages(read.current);
        setFailure(null);
        setPhase('done');
      });
      if (!cancelled) window.print();
    })();
    return () => {
      cancelled = true;
    };
  }, [source.key, attempt]);

  useLayoutEffect(() => {
    if (phase === 'reading' || !focusHeading.current) return;
    focusHeading.current = false;
    // Unless the person has moved on, focus was on Try again, which has gone with its alert.
    const at = document.activeElement;
    if (at === null || at === document.body) heading.current?.focus();
  }, [phase, failure]);

  if (notFound) return <NotFound what={source.editTo === null ? 'table' : 'report'} backTo="/apps" backLabel="Back to your apps" />;

  /** Reads on from the page that failed; while it reads, its button is held (it keeps focus) and a press does nothing. */
  function tryAgain() {
    if (phase !== 'failed') return;
    focusHeading.current = true;
    setPhase('reading');
    setAttempt((n) => n + 1);
  }

  const readCount = recordsIn(pages);
  const total = pages.at(-1)?.total ?? 0;
  const status = phase === 'failed' ? '' : phase === 'done' ? printReadyText(readCount, total)
    : pages.length === 0 ? LOADING : printReadText(readCount, total);
  const first = pages[0];
  const fields = first ? first.columns.map((id) => table.fields.find((f) => f.id === id)).filter((f): f is FieldDef => f !== undefined) : [];
  const places = failure ? placesOf(failure.error) : null;
  const failureText = failure ? `${printPartText(failure.read, failure.total)} ${failureMessage(failure.error)}` : '';
  const landscape = fields.length > PORTRAIT_FIELDS;
  // Whenever a read is out, the first one or a Try again's, the paper holds no records, only a line saying so.
  const unread = phase === 'reading';
  const cut = phase === 'done' && readCount < total;

  return (
    <section className={`page wide print-view${landscape ? ' print-landscape' : ''}${fields.length > FULL_TYPE_FIELDS ? ' print-dense' : ''}`}>
      <Link className="back" to={source.backTo}>{source.backLabel}</Link>
      <p className="report-of">{table.name}</p>
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      {words !== null ? <p className="report-words">{words}</p> : null}
      {source.ticked !== null ? <p className="print-filtered">{printTickedText(source.ticked)}</p> : null}
      {first?.filtered ? <p className="print-filtered">{first.filtered}</p> : null}
      <p className="print-stamp">{[me?.accountName, printed].filter(Boolean).join(' · ')}</p>
      <p role="status" className="report-range">{status}</p>
      {failure && places ? (
        <div key={failure.key} role="alert" className="form-alert report-problems print-keep">
          <p>{failureText}</p>
          <ul>{places.map(([place, message]) => <li key={place}>{`${problemPlace(place)}: ${message}`}</li>)}</ul>
          {/* Changing it is offered only to someone who may design its table. */}
          {source.editTo !== null && rightsOf(table).design ? <p className="quiet-line"><Link className="quiet-link" to={source.editTo}>Edit this report</Link></p> : null}
        </div>
      ) : null}
      {failure && !places ? (
        <div key={failure.key} role="alert" className="form-alert print-keep">
          <p>{failureText}</p>
          <button type="button" onClick={tryAgain} {...holdProps(phase === 'reading')}>Try again</button>
        </div>
      ) : null}
      {unread ? <p className="print-only print-unread">{PRINT_UNREAD_TEXT}</p> : null}
      {/* While a page is being read the records show on screen as they arrive but are not printed: a list part read
          would pass on paper for the whole of it. After a failure, with no read out, its alert says what was read. */}
      <div className={unread ? 'print-records print-pending' : 'print-records'}>
        {cut ? <p className="print-cut">{printCutText(readCount, total)}</p> : null}
        {phase === 'done' && readCount === 0 ? <p className="report-empty">{REPORT_MESSAGES.noRecords}</p> : null}
        {first && readCount > 0 ? (
          <>
            <PrintRecords fields={fields} pages={pages} name={title} />
            {/* A cut print's totals are the whole report's, and are headed so. */}
            <ReportTotals table={table} result={first} heading={cut ? printAllText(total) : undefined} />
          </>
        ) : null}
      </div>
    </section>
  );
}

/**
 * A group as printed: its head as the server gave it (its whole count and totals) and every record of it that was read.
 * In a cut print the last group may hold fewer records than its count; its heading and totals then say so.
 */
interface PrintGroup { head: ListGroupHead; records: RecordDto[] }

/**
 * The groups of the pages read, in order. A page's first group that continues the last group read (`continued`, with the
 * same value) joins it: a group that runs over several pages is one group. Its count and totals are those of its first
 * head, which the server works out over the whole group, whichever page it is read from; nothing is summed here.
 */
function groupsOf(pages: ListResult[]): PrintGroup[] {
  const groups: PrintGroup[] = [];
  for (const page of pages) {
    for (const head of page.groups ?? []) {
      const records = page.records.slice(head.start, head.start + head.size);
      const last = groups.at(-1);
      if (head.continued && last && last.head.value === head.value) last.records.push(...records);
      else groups.push({ head, records: [...records] });
    }
  }
  return groups;
}

/** Every record read as tables, whatever the screen: one table for a list with no grouping, one per group otherwise. */
function PrintRecords({ fields, pages, name }: { fields: FieldDef[]; pages: ListResult[]; name: string }) {
  if (pages[0]!.groups === null) {
    return (
      <div className="report-scroll print-scroll">
        <table className="report-table print-table" aria-label={name}>
          <thead><FieldNames fields={fields} /></thead>
          <tbody>
            {pages.flatMap((p) => p.records).map((record, n) => <RecordRow key={n} fields={fields} record={record} />)}
          </tbody>
        </table>
      </div>
    );
  }
  return groupsOf(pages).map((group, n) => <PrintGroupSection key={n} fields={fields} group={group} />);
}

/**
 * A group on paper: its heading (name and whole count), then its table. The table's head begins with a row naming the
 * group again, `(continued)`: where the group starts its heading covers that row; on a later sheet, where the browser
 * repeats the head, it is seen.
 */
function PrintGroupSection({ fields, group }: { fields: FieldDef[]; group: PrintGroup }) {
  const id = useId();
  const { head, records } = group;
  return (
    <section className="print-group" aria-labelledby={id}>
      <div className="print-group-head">
        <h2 id={id}>{head.label}</h2>
        <p>{printGroupCountText(records.length, head.count)}</p>
      </div>
      <div className="report-scroll print-scroll">
        <table className="report-table print-table" aria-labelledby={id}>
          <thead>
            {/* Covered by the heading on screen, which names the group already. */}
            <tr className="print-continued" aria-hidden="true">
              {/* The name sits in a box of no width of its own, so however long it is it never widens the table. */}
              <th colSpan={Math.max(1, fields.length)}><span className="print-continued-name">{`${head.label} (continued)`}</span></th>
            </tr>
            <FieldNames fields={fields} />
          </thead>
          <tbody>
            {records.map((record, n) => <RecordRow key={n} fields={fields} record={record} />)}
            {head.totals.length > 0 ? (
              <tr className="total-row">
                {fields.map((f, n) => {
                  const totals = head.totals.filter((t) => t.fieldId === f.id).map((t) => <div key={t.fn}>{totalText(t)}</div>);
                  return n === 0
                    ? <th key={f.id} scope="row"><span className="print-total-name">{printGroupTotalText(head.label, records.length, head.count)}</span>{totals}</th>
                    : <td key={f.id} className="print-words">{totals}</td>;
                })}
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A number, a date or yes/no reads wrongly broken across lines, so its cell keeps it whole; other values wrap. */
const keptWhole = (f: FieldDef) => f.type === 'number' || f.type === 'date' || f.type === 'checkbox' || f.type === 'rollup' || f.type === 'autonumber'
  || (f.config?.kind === 'formula' && f.config.resultType !== 'text');
/** How a value's cell may wrap on paper: kept whole, broken only between words when its words are short, or anywhere. */
function cellClass(f: FieldDef, text: string, wordLength: number) {
  if (keptWhole(f)) return 'print-whole';
  return longestWord(text) <= wordLength ? 'print-short' : undefined;
}

/** The fields' names. On paper a name breaks only between its words, unless a word is longer than the fields leave room for. */
function FieldNames({ fields }: { fields: FieldDef[] }) {
  const wordLength = wholeWordLength(fields.length);
  return <tr>{fields.map((f) => <th key={f.id} scope="col" className={longestWord(f.name) > wordLength ? 'print-long' : undefined}>{f.name}</th>)}</tr>;
}

/** A record's values as the grid shows them, with no link: on paper there is nothing to open. */
function RecordRow({ fields, record }: { fields: FieldDef[]; record: RecordDto }) {
  const wordLength = wholeWordLength(fields.length);
  return (
    <tr>
      {fields.map((f) => {
        const text = displayText(record.values[f.id] ?? null, f);
        return <td key={f.id} className={cellClass(f, text, wordLength)}>{text}</td>;
      })}
    </tr>
  );
}
