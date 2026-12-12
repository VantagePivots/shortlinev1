import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReportResult } from '@tabulary/shared';
import { reportFilterParams, reportFilterQuery, readReportFilters, type ReportFilters } from '@tabulary/shared/report-filters';
import { REPORT_MESSAGES, describeReport, problemPlace } from '@tabulary/shared/reports';
import { changesInBulk } from '@tabulary/shared/bulk';
import { mayWrite, rightsOf } from '../access';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { SelectionBar } from '../tables/SelectionBar';
import { useSelection } from '../tables/selection';
import { NotFound } from '../tables/TablePage';
import { Page } from '../ui';
import { fetchReport, placesOf, reportKey, reportPrintPath, reportRunKey, runReport } from './api';
import { usePrintedText } from './print';
import { ReportExport } from './ReportExport';
import { ReportFilterBar } from './ReportFilterBar';
import { ReportResultView, ReportTotals, listPartText, pageText, rangeText } from './ReportResult';

const LOADING = 'Loading report...';
/** Said before the failure when a result read earlier is still drawn beneath it. */
const STALE = "This report couldn't be read again, so what is shown may be out of date.";
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);

/** The navigation state of arriving from the designer's Save: the page then focuses its heading once the report has run. */
export const SAVED_ARRIVAL = { savedReport: true } as const;
const arrivedFromSave = (state: unknown) => typeof state === 'object' && state !== null && (state as { savedReport?: unknown }).savedReport === true;

/** `?page=` as the server takes it: 1 to 9 digits with a value of 1 or more. Anything else is the first page. */
function pageParam(raw: string | null): number {
  return raw !== null && /^\d{1,9}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : 1;
}

/** `/reports/:reportId`: a report's name, what it shows in words, and its result, a page at a time (`?page=`). */
export function ReportPage() {
  const { reportId = '' } = useParams();
  return <ReportScreen key={reportId} reportId={reportId} />;
}

function ReportScreen({ reportId }: { reportId: string }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const page = pageParam(params.get('page'));
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: reportKey(reportId), queryFn: () => fetchReport(reportId) });
  // While another page loads, the last one stays on screen. Every visit runs the report again, so it shows the records
  // as they are now.
  // The page's own filters are in the address and nowhere else; each different set is a run of its own.
  const filters = useMemo(() => readReportFilters(params), [params]);
  const filterKey = reportFilterQuery(filters);
  const run = useQuery({
    queryKey: reportRunKey(reportId, page, undefined, filterKey), queryFn: () => runReport(reportId, page, undefined, filters), placeholderData: keepPreviousData,
  });
  const heading = useRef<HTMLHeadingElement>(null);
  // The records ticked on this report's rows: kept as pages are turned, and emptied when the page's filters change.
  const selection = useSelection();
  const clearSelection = selection.clear;
  useEffect(() => {
    clearSelection();
  }, [filterKey]);
  const { me } = useAuth();
  // Before the report is read the account's zone is not known; the stamp is not drawn until it is.
  const printed = usePrintedText(view.data?.timeZone ?? 'UTC');
  // Set by Previous, Next and Try again, whose buttons may be gone or unavailable once the run they asked for is
  // answered: focus then goes to the heading, whether the run was drawn or failed. A failure is heard from its alert,
  // which is a new element for each failure. Set from the start when the designer's Save brought the person here, whose
  // button is gone with the designer.
  const focusHeading = useRef(arrivedFromSave(location.state));
  // The last result drawn. A run that met a session that ended leaves it on screen while the person signs in again.
  const lastShown = useRef<ReportResult | null>(null);
  // The failure Try again is running again: it stays on screen, with its button, until the run is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  // Read on every draw, so the page is drawn again whenever a run starts or ends (the query tracks what is read).
  const fetching = run.isFetching;
  const settled = run.data !== undefined && !run.isPlaceholderData;
  const runCode = codeOf(run.error);
  // The last run failed, whether or not an earlier result is still held to draw beneath the failure.
  const failedNow = run.isError && runCode !== 'unauthenticated';

  // The marker is used once: coming Back to this page, or loading it again, is an ordinary arrival (the place on the page
  // is kept and focus is not taken). Replacing the entry keeps the address, `?page=` included, so nothing runs again.
  const savedArrival = arrivedFromSave(location.state);
  useEffect(() => {
    if (savedArrival) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [savedArrival, navigate, location.pathname, location.search]);

  useLayoutEffect(() => {
    if (settled) lastShown.current = run.data;
    // Cleared once the run Try again asked for is answered.
    if (retrying && !fetching && (settled || run.isError)) setRetrying(null);
    // A result held from before counts as settled while the run asked for is still out, so wait for that run.
    if (fetching || !(settled || failedNow) || !focusHeading.current || !heading.current) return;
    focusHeading.current = false;
    heading.current.focus();
  });

  // A page past the last is answered with the last; the address then names the page shown.
  const answered = settled && run.data.kind === 'list' ? run.data.page : null;
  useEffect(() => {
    if (answered === null || answered === page) return;
    queryClient.setQueryData(reportRunKey(reportId, answered, undefined, filterKey), run.data);
    setParams((now) => {
      const next = new URLSearchParams(now);
      next.set('page', String(answered));
      return next;
    }, { replace: true });
  }, [answered, page, reportId, filterKey, queryClient, setParams, run.data]);

  if (view.isPending) return <p role="status" className="page">{LOADING}</p>;
  const viewCode = codeOf(view.error);
  if (viewCode === 'not_found' || runCode === 'not_found') return <NotFound what="report" backTo="/apps" backLabel="Back to your apps" />;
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
  const { report, table } = view.data;
  // Changing the report is offered, as a quiet link, to someone who may design its table; printing and export, to someone who may export.
  const rights = rightsOf(table);
  // Ticking is offered on a list's rows where there is something to do with the ticked records.
  const ticking = rights.delete || rights.export || (rights.change && table.fields.some((f) => changesInBulk(f) && mayWrite(rights, f.id)));

  /** Puts other filters on: they replace the ones in the address, and the report is shown from its first page. */
  function filter(next: ReportFilters) {
    setParams((now) => {
      const out = new URLSearchParams();
      for (const [key, value] of now) if (key !== 'date' && key !== 'from' && key !== 'to' && key !== 'page' && !key.startsWith('f.')) out.append(key, value);
      for (const [key, value] of reportFilterParams(next)) out.append(key, value);
      return out;
    }, { replace: true });
  }

  /** Shows another page: the address changes, so Back returns to this one. A press while a page loads waits for it. */
  function goTo(n: number) {
    if (!settled) return;
    focusHeading.current = true;
    setParams((now) => {
      const next = new URLSearchParams(now);
      next.set('page', String(n));
      return next;
    });
  }

  /** Runs the report again; while it runs, its button is unavailable (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !run.error) return;
    focusHeading.current = true;
    setRetrying({ error: run.error, at: run.errorUpdatedAt });
    void run.refetch();
  }

  const rerunning = retrying !== null && fetching;
  const failure = failedNow ? { error: run.error, at: run.errorUpdatedAt } : rerunning ? retrying : null;
  const failed = failure !== null;
  // This page's own result held from an earlier run stays drawn under a failure, said to be out of date. The page shown
  // before, kept only while this one loads, is not: under a failure it would be another page's records.
  const held = failed && run.isPlaceholderData ? undefined : run.data;
  const result = held ?? (runCode === 'unauthenticated' ? lastShown.current : null);
  const places = failure ? placesOf(failure.error) : null;
  const failureText = failure ? (result ? `${STALE} ${failure.error.message}` : failure.error.message) : '';
  // On paper, a page of a list that is not the whole report says which part it is (the range and paging lines are not printed).
  const part = result?.kind === 'list' ? listPartText(result, rights.export) : '';
  const base = rerunning ? LOADING : failed ? '' : !result ? LOADING : result.kind === 'list' ? rangeText(result) : result.truncated ? REPORT_MESSAGES.truncated : '';
  // What the page's own filters are, in words, with the range: `1–25 of 25. Filtered: Farm unit is North 40`.
  const said = result?.filtered && !rerunning && !failed ? result.filtered : '';
  const status = [base, said].filter(Boolean).join('. ');

  return (
    <section className="page wide report-page">
      <Link className="back" to={`/tables/${table.id}`}>{`Back to ${table.name}`}</Link>
      <p className="report-of">{table.name}</p>
      <h1 ref={heading} tabIndex={-1}>{report.name}</h1>
      <p className="report-words">{describeReport(report, table)}</p>
      <p className="print-only print-stamp">{[me?.accountName, printed].filter(Boolean).join(' · ')}</p>
      {part ? <p className="print-only print-part">{part}</p> : null}
      {rights.design ? <p className="quiet-line"><Link className="quiet-link" to={`/reports/${encodeURIComponent(reportId)}/edit`}>Edit this report</Link></p> : null}
      {rights.export ? (
        <div className="report-actions">
          {/* A list prints whole from its print view; a summary, with its chart, prints as this page draws it. */}
          {!rights.export ? null : report.kind === 'list'
            ? <Link className="button" to={reportPrintPath(reportId, filters)}>Print</Link>
            : <button type="button" onClick={() => window.print()}>Print</button>}
          {rights.export ? <ReportExport reportId={reportId} filters={filters} /> : null}
        </div>
      ) : null}
      <ReportFilterBar table={table} report={report} timeZone={view.data.timeZone} filters={filters} onChange={filter} />
      {said ? <p className="print-only print-filtered">{said}</p> : null}
      <p role="status" className="report-range">{status}</p>
      {failure && places ? (
        <div key={failure.at} role="alert" className="form-alert report-problems">
          <p>{failureText}</p>
          <ul>{places.map(([place, message]) => <li key={place}>{`${problemPlace(place)}: ${message}`}</li>)}</ul>
        </div>
      ) : null}
      {failure && !places ? (
        <>
          <p key={failure.at} role="alert" className="form-alert">{failureText}</p>
          <button type="button" aria-disabled={rerunning || undefined} onClick={tryAgain}>Try again</button>
        </>
      ) : null}
      {result ? (
        <>
          {/* Busy while the result shown is being read again (another page, or the same one afresh). */}
          {result.kind === 'list' && ticking ? (
            <SelectionBar table={table} selection={selection} shown={result.records.map((r) => r.id)} columns={result.columns} report={{ id: reportId, filters }} />
          ) : null}
          <div className="report-result" aria-busy={fetching || undefined}>
            <ReportTotals table={table} result={result} />
            <ReportResultView table={table} body={report} result={result} name={report.name} {...(ticking ? { selection } : {})} />
          </div>
          {result.kind === 'list' && result.records.length > 0 ? (
            <nav aria-label="Pages" className="report-paging">
              <p>{rangeText(result)}</p>
              <p>{pageText(result)}</p>
              <div className="actions">
                <button type="button" disabled={result.page <= 1} onClick={() => goTo(result.page - 1)}>Previous</button>
                <button type="button" disabled={result.page >= result.pages} onClick={() => goTo(result.page + 1)}>Next</button>
              </div>
            </nav>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
