import { useEffect, useLayoutEffect, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReportResult } from '@shortline/shared';
import { REPORT_MESSAGES, describeReport, problemPlace } from '@shortline/shared/reports';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { NotFound } from '../tables/TablePage';
import { Page } from '../ui';
import { fetchReport, reportKey, reportRunKey, runReport } from './api';
import { ReportResultView, pageText, rangeText } from './ReportResult';

const LOADING = 'Loading report...';
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);

/** `?page=` as the server takes it: 1 to 9 digits with a value of 1 or more. Anything else is the first page. */
function pageParam(raw: string | null): number {
  return raw !== null && /^\d{1,9}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : 1;
}

/** The places a run refused as `invalid` names, each with its message; null for any other failure. */
function placesOf(err: unknown): [string, string][] | null {
  if (!(err instanceof ApiFailure) || err.code !== 'invalid' || !err.fields) return null;
  const places = Object.entries(err.fields);
  return places.length > 0 ? places : null;
}

/** `/reports/:reportId`: a report's name, what it shows in words, and its result, a page at a time (`?page=`). */
export function ReportPage() {
  const { reportId = '' } = useParams();
  return <ReportScreen key={reportId} reportId={reportId} />;
}

function ReportScreen({ reportId }: { reportId: string }) {
  const [params, setParams] = useSearchParams();
  const page = pageParam(params.get('page'));
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: reportKey(reportId), queryFn: () => fetchReport(reportId) });
  // While another page loads, the last one stays on screen.
  const run = useQuery({ queryKey: reportRunKey(reportId, page), queryFn: () => runReport(reportId, page), placeholderData: keepPreviousData });
  const heading = useRef<HTMLHeadingElement>(null);
  // Set by Previous, Next and Try again, whose buttons may be gone or unavailable once the page they asked for is drawn:
  // focus then goes to the heading.
  const focusHeading = useRef(false);
  // The last result drawn. A run that met a session that ended leaves it on screen while the person signs in again.
  const lastShown = useRef<ReportResult | null>(null);
  const settled = run.data !== undefined && !run.isPlaceholderData;
  if (settled) lastShown.current = run.data;

  useLayoutEffect(() => {
    if (!settled || !focusHeading.current || !heading.current) return;
    focusHeading.current = false;
    heading.current.focus();
  });

  // A page past the last is answered with the last; the address then names the page shown.
  const answered = settled && run.data.kind === 'list' ? run.data.page : null;
  useEffect(() => {
    if (answered === null || answered === page) return;
    queryClient.setQueryData(reportRunKey(reportId, answered), run.data);
    setParams((now) => {
      const next = new URLSearchParams(now);
      next.set('page', String(answered));
      return next;
    }, { replace: true });
  }, [answered, page]);

  if (view.isPending) return <p role="status" className="page">{LOADING}</p>;
  const viewCode = codeOf(view.error);
  const runCode = codeOf(run.error);
  if (viewCode === 'not_found' || runCode === 'not_found') return <NotFound what="report" backTo="/" backLabel="Back to your apps" />;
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

  function tryAgain() {
    focusHeading.current = true;
    void run.refetch();
  }

  const failed = run.isError && run.data === undefined && runCode !== 'unauthenticated';
  const result = failed ? null : run.data ?? (runCode === 'unauthenticated' ? lastShown.current : null);
  const places = failed ? placesOf(run.error) : null;
  const status = failed ? '' : !result ? LOADING : result.kind === 'list' ? rangeText(result) : result.truncated ? REPORT_MESSAGES.truncated : '';

  return (
    <section className="page wide report-page">
      <Link className="back" to={`/tables/${table.id}`}>{`Back to ${table.name}`}</Link>
      <p className="report-of">{table.name}</p>
      <h1 ref={heading} tabIndex={-1}>{report.name}</h1>
      <p className="report-words">{describeReport(report, table)}</p>
      {/* Shown to everyone who can open the report until roles decide who may change it. */}
      <p className="report-actions"><Link className="button" to={`/reports/${encodeURIComponent(reportId)}/edit`}>Edit report</Link></p>
      <p role="status" className="report-range">{status}</p>
      {failed && places ? (
        <div role="alert" className="form-alert report-problems">
          <p>{run.error.message}</p>
          <ul>{places.map(([place, message]) => <li key={place}>{`${problemPlace(place)}: ${message}`}</li>)}</ul>
        </div>
      ) : null}
      {failed && !places ? (
        <>
          <p role="alert" className="form-alert">{run.error.message}</p>
          <button type="button" onClick={tryAgain}>Try again</button>
        </>
      ) : null}
      {result ? (
        <>
          <div aria-busy={run.isPlaceholderData || undefined}>
            <ReportResultView table={table} body={report} result={result} name={report.name} />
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
