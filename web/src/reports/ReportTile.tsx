import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ListResult, ReportDef, SummaryResult, TableDef } from '@shortline/shared';
import { REPORT_LIMITS, REPORT_MESSAGES } from '@shortline/shared/reports';
import { rightsOf } from '../access';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { failureMessage } from '../tables/saveFailure';
import { displayText, namesWithNumbers } from '../tables/values';
import { fetchReport, reportKey, reportRunKey, runReport } from './api';
import { ChartView } from './Charts';
import { chartModel } from './chartModel';
import { countText, recordPath, ReportTotals, summaryNames, valueText } from './ReportResult';

const LOADING = 'Loading report...';
const TILE_RECORDS = REPORT_LIMITS.tileRecords;

/** Under a summary's groups on the home page when it has more than are shown: `Showing the first 8 of 23 groups.` */
export const tileGroupsText = (total: number): string => `Showing the first ${REPORT_LIMITS.tileGroups} of ${countText(total)} groups.`;
/**
 * Under a cut-off summary's groups on the home page (the summary has more groups than a report can show, so how many is
 * not known): `Showing the first 8 groups. This report has more than it can show; narrow its filter to see the rest.`
 */
export const tileCutText = (shown: number): string =>
  `${shown === 1 ? 'Showing the first group.' : `Showing the first ${countText(shown)} groups.`} This report has more than it can show; narrow its filter to see the rest.`;

const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** A report that is gone, or that this person may not see: the home page leaves it out. */
const isGone = (err: unknown) => codeOf(err) === 'not_found' || codeOf(err) === 'forbidden';
/** A run refused because the report no longer fits its table: only changing it helps. */
const needsChanging = (err: unknown) => codeOf(err) === 'invalid' && (err as ApiFailure).message === REPORT_MESSAGES.needsFixing;

/**
 * One report on an app's home page, in a list item of its own: its name (opening the report), its table's name, and the
 * start of its result: a list's first records and its count and totals, a summary's chart with its words, or a summary's
 * first groups. It reads the report and its run, a page of five records, for itself, so one slow or failing report never
 * holds the others; while either is out it keeps its space and says it is loading. A report that is gone, or that this
 * person may not see, is not drawn at all, and then calls `onGone`. Everything it shows is text as it arrived.
 */
export function ReportTile({ reportId, onGone }: { reportId: string; onGone?: () => void }) {
  const headingId = useId();
  const tableId = useId();
  const alertId = useId();
  const nameLink = useRef<HTMLAnchorElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLLIElement>(null);
  // Where the tile was among the tiles when Try again was pressed, so that if the answer is that the report is gone, focus
  // can go to a neighbour that is still there.
  const place = useRef<{ list: Element; n: number } | null>(null);
  const view = useQuery({ queryKey: reportKey(reportId), queryFn: () => fetchReport(reportId) });
  const run = useQuery({ queryKey: reportRunKey(reportId, 1, TILE_RECORDS), queryFn: () => runReport(reportId, 1, TILE_RECORDS) });
  // The failure Try again is asking about again: it stays, with its button held, until both reads are answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  // Set by Try again: once what it asked for has come, its button is gone and focus goes to the report's name.
  const focusName = useRef(false);
  const fetching = view.isFetching || run.isFetching;
  // A failure that Try again may mend: not a report that is gone, one that needs changing, or a session that ended (the
  // sign-in dialog is up, and what failed is read again once the person is back).
  const mendable = (err: Error | null) => err !== null && !isGone(err) && !needsChanging(err) && !isSessionEnded(err);
  const failedNow = mendable(view.error) ? view : mendable(run.error) ? run : null;
  const gone = isGone(view.error) || isGone(run.error);

  // Only when the retry worked and focus is still where the press left it (the button, or the page once the button has
  // gone): a failure again keeps focus on Try again, and a person who has moved on keeps their place.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusName.current && stayed) {
      if (gone) neighbourOf(place.current)?.focus();
      else if (failedNow === null) nameLink.current?.focus();
    }
    focusName.current = false;
    place.current = null;
  });
  // Gone on a read in the background, focus inside it lands where the home page says.
  useLayoutEffect(() => {
    if (gone) onGone?.();
  }, [gone, onGone]);

  if (gone) return null;

  /** Reads again whichever failed; while it is out, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !failedNow?.error) return;
    focusName.current = true;
    const list = item.current?.parentElement;
    place.current = list && item.current ? { list, n: Array.prototype.indexOf.call(list.children, item.current) } : null;
    setRetrying({ error: failedNow.error, at: failedNow.errorUpdatedAt });
    if (view.isError) void view.refetch();
    if (run.isError) void run.refetch();
  }

  const rerunning = retrying !== null && fetching;
  const failure = rerunning ? retrying : failedNow?.error ? { error: failedNow.error, at: failedNow.errorUpdatedAt } : null;
  const changing = failure === null && needsChanging(run.error);
  const report = view.data;
  const result = failure === null && !changing ? run.data : undefined;
  // Not yet come (nor failed): the tile holds about a tile's height, so the page does not jump when it arrives.
  const loading = failure === null && !changing && (!report || !result);
  const status = rerunning || loading ? LOADING : '';

  return (
    <li ref={item}>
      {/* Named by its heading once the report has come; a report that could not be read is named by what its alert says. */}
      <article className={loading ? 'tile home-tile tile-loading' : 'tile home-tile'}
        aria-labelledby={report ? headingId : failure ? alertId : undefined} aria-busy={fetching || undefined}>
        {report ? (
          <>
            <h3 id={headingId}>
              <Link ref={nameLink} to={`/reports/${encodeURIComponent(reportId)}`} aria-describedby={tableId}>{report.report.name}</Link>
            </h3>
            <p id={tableId} className="tile-table">{report.table.name}</p>
          </>
        ) : null}
        <p role="status" className="hint">{status}</p>
        {failure ? (
          <>
            <p key={failure.at} id={alertId} role="alert" className="tile-problem">{failureMessage(failure.error)}</p>
            <button ref={retryButton} type="button" aria-disabled={rerunning || undefined} aria-describedby={report ? headingId : undefined}
              onClick={tryAgain}>Try again</button>
          </>
        ) : null}
        {changing ? (
          <>
            <p className="tile-problem">{REPORT_MESSAGES.needsFixing}</p>
            {/* Changing it is offered only to someone who may design its table. */}
            {report && rightsOf(report.table).design ? (
              <p><Link className="button" to={`/reports/${encodeURIComponent(reportId)}/edit`} aria-describedby={headingId}>Edit report</Link></p>
            ) : null}
          </>
        ) : null}
        {report && result ? <TileResult report={report.report} table={report.table} result={result} /> : null}
      </article>
    </li>
  );
}

/**
 * Where focus goes when a tile whose Try again was pressed turns out to be gone: the next tile's name, else the previous
 * one's, else the way to choose the reports. `place` is where the gone tile was among the tiles.
 */
function neighbourOf(place: { list: Element; n: number } | null): HTMLElement | null {
  if (!place || !place.list.isConnected) return null;
  const items = Array.from(place.list.children);
  const nameIn = (li: Element | undefined) => li?.querySelector<HTMLElement>('h3 a') ?? null;
  for (let n = place.n; n < items.length; n += 1) { const name = nameIn(items[n]); if (name) return name; }
  for (let n = place.n - 1; n >= 0; n -= 1) { const name = nameIn(items[n]); if (name) return name; }
  return place.list.closest('.home-tiles')?.querySelector<HTMLElement>('.home-choose') ?? null;
}

function TileResult({ report, table, result }: { report: ReportDef; table: TableDef; result: ListResult | SummaryResult }) {
  if (result.kind === 'list') return <ListTile table={table} result={result} />;
  if (report.kind === 'summary' && report.chart) return <ChartTile report={report} table={table} result={result} />;
  return <SummaryTile report={report} table={table} result={result} />;
}

/**
 * A list's first records, each named by the values of the first two fields it shows that have text for that record (files
 * are left out: `1 file` would name many records alike), or by the record's name when none has; then its count and totals.
 */
function ListTile({ table, result }: { table: TableDef; result: ListResult }) {
  if (result.records.length === 0) return <p className="tile-empty">{REPORT_MESSAGES.noRecords}</p>;
  const fields = result.columns.flatMap((id) => table.fields.filter((f) => f.id === id && f.type !== 'attachment'));
  const names = namesWithNumbers(result.records);
  return (
    <>
      <ol className="tile-records">
        {result.records.slice(0, TILE_RECORDS).map((record) => {
          const words = fields.map((f) => displayText(record.values[f.id] ?? null, f)).filter((text) => text !== '').slice(0, 2).join(' · ');
          return <li key={record.id}><Link to={recordPath(table, record)}>{words || (names.get(record.id) ?? record.label)}</Link></li>;
        })}
      </ol>
      <ReportTotals table={table} result={result} />
    </>
  );
}

/** A summary's chart, drawn narrow, with its description in words beneath (the drawing already says it to a screen reader). */
function ChartTile({ report, table, result }: { report: ReportDef & { kind: 'summary' }; table: TableDef; result: SummaryResult }) {
  const model = chartModel(result, report.chart!, summaryNames(report, table));
  return (
    <>
      <ChartView model={model} name={report.name} narrow />
      {model.kind === 'none' ? null : <p className="chart-words" aria-hidden="true">{model.description}</p>}
      {result.groups.length === 0 ? <p className="tile-empty">{REPORT_MESSAGES.noRecords}</p> : null}
    </>
  );
}

/**
 * A summary's first groups of its first grouping, each with its count and its first value, and the grand total (of every
 * record, so true even when the summary is cut off). A cut-off summary says so without a count of its groups, which is
 * not known.
 */
function SummaryTile({ report, table, result }: { report: ReportDef; table: TableDef; result: SummaryResult }) {
  if (result.groups.length === 0) return <p className="tile-empty">{REPORT_MESSAGES.noRecords}</p>;
  const names = summaryNames(report, table);
  const value = names.values[0];
  return (
    <>
      <table className="tile-groups">
        <caption className="sr-only">{report.name}</caption>
        <thead>
          <tr>
            <th scope="col">{names.groups[0] ?? 'Group'}</th>
            <th scope="col">Count</th>
            {value === undefined ? null : <th scope="col">{value}</th>}
          </tr>
        </thead>
        <tbody>
          {result.groups.slice(0, REPORT_LIMITS.tileGroups).map((group, n) => (
            <tr key={n}>
              <th scope="row">{group.label}</th>
              <td>{countText(group.count)}</td>
              {value === undefined ? null : <td>{valueText(group.values[0] ?? null)}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{countText(result.total.count)}</td>
            {value === undefined ? null : <td>{valueText(result.total.values[0] ?? null)}</td>}
          </tr>
        </tfoot>
      </table>
      {result.truncated ? <p className="tile-note">{tileCutText(Math.min(result.groups.length, REPORT_LIMITS.tileGroups))}</p>
        : result.groups.length > REPORT_LIMITS.tileGroups ? <p className="tile-note">{tileGroupsText(result.groups.length)}</p> : null}
    </>
  );
}
