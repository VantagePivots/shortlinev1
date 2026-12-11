import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppFormSummary, AppReportSummary, TableDef } from '@tabulary/shared';
import { api, ApiFailure } from '../api/client';
import { appFormsKey, fetchAppForms, formPath, refreshForms } from '../forms/api';
import { appReportsKey, deleteReport, fetchAppReports, forgetReport, refreshReports } from '../reports/api';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { BuildBox } from './BuildBox';
import { chooseHomePath } from './homeApi';

export const NO_FORMS = 'This app has no forms yet.';
export const NO_REPORTS = 'This app has no reports yet.';
/** When there is no table to make a form or a report of. */
export const NO_FORMS_NO_TABLES = `${NO_FORMS} Make a table first.`;
export const NO_REPORTS_NO_TABLES = `${NO_REPORTS} Make a table first.`;
const LOADING_FORMS = 'Loading forms...';
const LOADING_REPORTS = 'Loading reports...';

interface Item { id: string; name: string; tableId: string }

/** The failure of a list's read, with the way to read it again. */
function Unread({ error, held, onRetry }: { error: Error; held: boolean; onRetry(): void }) {
  return (
    <>
      <p role="alert" className="form-alert">{failureMessage(error)}</p>
      <button type="button" {...holdProps(held)} onClick={() => { if (!held) onRetry(); }}>Try again</button>
    </>
  );
}

/**
 * What a kind of design holds, table by table: each table's heading with its `New ...` link, and under it the items of that
 * table, each to edit or delete. `none` is said once, in one sentence, when no table has any.
 */
function KindLines({ tables, items, none, noTables, newLabel, newPath, editPath, onDelete }: {
  tables: TableDef[];
  items: Item[];
  none: string;
  noTables: string;
  newLabel: string;
  newPath: (tableId: string) => string;
  editPath: (id: string) => string;
  onDelete: (item: Item) => void;
}) {
  const prefix = useId();
  if (tables.length === 0) return <p className="hint">{noTables}</p>;
  return (
    <>
      {items.length === 0 ? <p className="hint">{none}</p> : null}
      {tables.map((table, n) => {
        const mine = items.filter((i) => i.tableId === table.id);
        return (
          <div key={table.id} className="build-group">
            <div className="build-subhead">
              <h3 id={`${prefix}-${n}`}>{table.name}</h3>
              <Link className="button" to={newPath(table.id)} aria-describedby={`${prefix}-${n}`}>{newLabel}</Link>
            </div>
            {mine.length > 0 ? (
              <ul className="form-list build-items" aria-labelledby={`${prefix}-${n}`}>
                {mine.map((item) => (
                  <li key={item.id}>
                    <span className="form-name">{item.name}</span>
                    <span className="form-row-actions">
                      <Link className="button" to={editPath(item.id)} aria-label={`Edit ${item.name}`}>Edit</Link>
                      <button type="button" className="danger" aria-label={`Delete ${item.name}`} onClick={() => onDelete(item)}>Delete</button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** The app's forms, per table, each to edit or delete, and the way to a new one for each table. */
export function BuildForms({ appId, tables }: { appId: string; tables: TableDef[] | undefined }) {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const forms = useQuery({ queryKey: appFormsKey(appId), queryFn: () => fetchAppForms(appId) });
  const [deleting, setDeleting] = useState<AppFormSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

  const remove = useMutation({
    mutationFn: async (form: AppFormSummary) => {
      try {
        await api<void>('DELETE', formPath(form.id));
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (!(err instanceof ApiFailure && err.code === 'not_found')) throw err;
      }
    },
    onSuccess: async (_answer, form) => {
      await refreshForms(queryClient, { id: form.tableId, appId });
      setDeleting(null);
      setRefocus((n) => n + 1);
    },
    // Delete is offered again after any failure, as the other delete dialogs do.
    onError: (err) => setDeleteError(failureMessage(err)),
  });

  return (
    <BuildBox title="Forms" headingRef={heading}>
      {forms.isPending || !tables ? <p role="status" className="hint">{LOADING_FORMS}</p> : null}
      {forms.isError ? <Unread error={forms.error} held={forms.isFetching} onRetry={() => void forms.refetch()} /> : null}
      {forms.data && tables ? (
        <KindLines tables={tables} items={forms.data} none={NO_FORMS} noTables={NO_FORMS_NO_TABLES} newLabel="New form"
          newPath={(id) => `/tables/${id}/forms/new`} editPath={(id) => `/forms/${id}/edit`}
          onDelete={(item) => { setDeleteError(null); setDeleting(forms.data.find((f) => f.id === item.id) ?? null); }} />
      ) : null}
      {deleting ? (
        <ConfirmDialog question={deleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError}
          onConfirm={() => { if (!remove.isPending) { setDeleteError(null); remove.mutate(deleting); } }} onCancel={() => setDeleting(null)} />
      ) : null}
    </BuildBox>
  );
}

/** The app's reports, per table, each to edit or delete, the way to a new one for each table, and the choice of tiles for the app's page. */
export function BuildReports({ appId, tables }: { appId: string; tables: TableDef[] | undefined }) {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId) });
  const [deleting, setDeleting] = useState<AppReportSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

  const remove = useMutation({
    mutationFn: async (report: AppReportSummary) => {
      try {
        await deleteReport(report.id);
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (!(err instanceof ApiFailure && err.code === 'not_found')) throw err;
      }
    },
    onSuccess: async (_answer, report) => {
      forgetReport(queryClient, report.id);
      await refreshReports(queryClient, { id: report.tableId, appId });
      setDeleting(null);
      setRefocus((n) => n + 1);
    },
    onError: (err) => setDeleteError(failureMessage(err)),
  });

  const choose = reports.data && reports.data.length > 0
    ? <Link className="button" to={chooseHomePath(appId)}>Choose reports</Link>
    : null;

  return (
    <BuildBox title="Reports" headingRef={heading} actions={choose}>
      {reports.isPending || !tables ? <p role="status" className="hint">{LOADING_REPORTS}</p> : null}
      {reports.isError ? <Unread error={reports.error} held={reports.isFetching} onRetry={() => void reports.refetch()} /> : null}
      {reports.data && tables ? (
        <KindLines tables={tables} items={reports.data} none={NO_REPORTS} noTables={NO_REPORTS_NO_TABLES} newLabel="New report"
          newPath={(id) => `/tables/${id}/reports/new`} editPath={(id) => `/reports/${encodeURIComponent(id)}/edit`}
          onDelete={(item) => { setDeleteError(null); setDeleting(reports.data.find((r) => r.id === item.id) ?? null); }} />
      ) : null}
      {deleting ? (
        <ConfirmDialog question={deleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError}
          onConfirm={() => { if (!remove.isPending) { setDeleteError(null); remove.mutate(deleting); } }} onCancel={() => setDeleting(null)} />
      ) : null}
    </BuildBox>
  );
}
