import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReportSummary, TableDef } from '@shortline/shared';
import { ApiFailure } from '../api/client';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { failureMessage } from '../tables/saveFailure';
import { deleteReport, fetchReports, refreshReports, reportsKey } from './api';

/** A table's reports, each to open, change or delete, and the way to make a new one. */
export function ReportsSection({ table }: { table: TableDef }) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [deleting, setDeleting] = useState<ReportSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  const reports = useQuery({ queryKey: reportsKey(table.id), queryFn: () => fetchReports(table.id) });

  // The deleted report's buttons are gone, so focus goes to the section's heading once the dialog has closed.
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

  const remove = useMutation({
    mutationFn: async (report: ReportSummary) => {
      try {
        await deleteReport(report.id);
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (!(err instanceof ApiFailure && err.code === 'not_found')) throw err;
      }
    },
    onSuccess: async () => {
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

  return (
    <section className="forms-section" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Reports</h2>
      {reports.isPending ? <p role="status" className="hint">Loading reports...</p> : null}
      {reports.isError ? (
        <>
          <p role="alert" className="hint">{reports.error.message}</p>
          <button type="button" onClick={() => void reports.refetch()}>Try again</button>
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
                <Link className="button" to={`/reports/${report.id}/edit`} aria-label={`Edit ${report.name}`}>Edit</Link>
                <button type="button" className="danger" aria-label={`Delete ${report.name}`} onClick={() => { setDeleteError(null); setDeleting(report); }}>Delete</button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Link className="button" to={`/tables/${table.id}/reports/new`}>New report</Link>

      {deleting ? (
        <ConfirmDialog question={deleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError} onConfirm={confirm} onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
