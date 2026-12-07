import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReportSummary, TableDef } from '@shortline/shared';
import { rightsOf } from '../access';
import { ApiFailure } from '../api/client';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { failureMessage } from '../tables/saveFailure';
import { deleteReport, fetchReports, forgetReport, refreshReports, reportsKey } from './api';

const LOADING = 'Loading reports...';
/** Said before the failure when the list shown is the one read before. */
const STALE = "The reports couldn't be read again, so this list may be out of date.";

/** A table's reports, each to open, and for someone who may design the table, to change or delete, and the way to make a new one. */
export function ReportsSection({ table }: { table: TableDef }) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [deleting, setDeleting] = useState<ReportSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  const reports = useQuery({ queryKey: reportsKey(table.id), queryFn: () => fetchReports(table.id) });
  const design = rightsOf(table).design;
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  // Set by Try again: once the list it asked for has come, its button is gone and focus goes to the heading.
  const focusOnList = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const fetching = reports.isFetching;

  // The deleted report's buttons are gone, so focus goes to the section's heading once the dialog has closed.
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

  // Only when the retry worked and focus is still where the press left it (the button, or the page once the button has
  // gone): a failure again keeps focus on Try again, and a person who has moved on keeps their place.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusOnList.current && reports.data && !reports.isError && stayed) heading.current?.focus();
    focusOnList.current = false;
  });

  const remove = useMutation({
    mutationFn: async (report: ReportSummary) => {
      try {
        await deleteReport(report.id);
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (!(err instanceof ApiFailure && err.code === 'not_found')) throw err;
      }
    },
    onSuccess: async (_answer, report) => {
      forgetReport(queryClient, report.id);
      await refreshReports(queryClient, table);
      setDeleting(null);
      setRefocus((n) => n + 1);
    },
    // Delete is offered again after any failure, as the other delete dialogs do.
    onError: (err) => setDeleteError(failureMessage(err)),
  });

  function confirm() {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    remove.mutate(deleting);
  }

  /** Asks for the list again; while it is asked for, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !reports.error) return;
    focusOnList.current = true;
    setRetrying({ error: reports.error, at: reports.errorUpdatedAt });
    void reports.refetch();
  }

  const rerunning = retrying !== null && fetching;
  // The last read failed: said whether or not a list is shown. A list already shown stays beneath, said to be out of date.
  const failure = rerunning ? retrying : reports.isError ? { error: reports.error, at: reports.errorUpdatedAt } : null;
  const loading = rerunning || (reports.isPending && failure === null);

  return (
    <section className="forms-section reports-section" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Reports</h2>
      <p role="status" className="hint">{loading ? LOADING : ''}</p>
      {failure ? (
        <>
          <p key={failure.at} role="alert" className="hint">{reports.data ? `${STALE} ${failure.error.message}` : failure.error.message}</p>
          <button ref={retryButton} type="button" aria-disabled={rerunning || undefined} onClick={tryAgain}>Try again</button>
        </>
      ) : null}
      {reports.data && reports.data.length === 0 ? <p className="hint">No reports yet.</p> : null}
      {reports.data && reports.data.length > 0 ? (
        <ul className="form-list">
          {reports.data.map((report) => (
            <li key={report.id}>
              <span className="form-name">{report.name}</span>
              <span className="form-row-actions">
                <Link className="button" to={`/reports/${report.id}`} aria-label={`Open ${report.name}`}>Open</Link>
                {design ? (
                  <>
                    <Link className="button" to={`/reports/${report.id}/edit`} aria-label={`Edit ${report.name}`}>Edit</Link>
                    <button type="button" className="danger" aria-label={`Delete ${report.name}`} onClick={() => { setDeleteError(null); setDeleting(report); }}>Delete</button>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {design ? <Link className="button" to={`/tables/${table.id}/reports/new`}>New report</Link> : null}

      {design && deleting ? (
        <ConfirmDialog question={deleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError} onConfirm={confirm} onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
