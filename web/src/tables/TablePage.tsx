import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TableDef } from '@tabulary/shared';
import { rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { buildPath } from '../apps/buildPath';
import { importStartPage } from '../import/api';
import { AppScope } from '../people/api';
import { FormAlert, Page, TextField } from '../ui';
import { AddFieldDialog } from './AddFieldDialog';
import { formsOfDeletedTable, refreshForms } from '../forms/api';
import { FormsSection } from '../forms/FormsSection';
import { reportsOfDeletedTable, refreshReports } from '../reports/api';
import { ReportsSection } from '../reports/ReportsSection';
import { ConfirmDialog, ConfirmWithFilesDialog, deleteQuestion } from './Dialogs';
import { RecordGrid } from './RecordGrid';
import { fetchTable, recordsKey, tableKey, tablePath, tablesKey } from './useRecords';

export { tablesKey };

export function NotFound({ what, backTo, backLabel, takeFocus = false }: {
  what: string;
  backTo: string;
  backLabel: string;
  /** Put focus on the heading once, as the page is drawn (it took the place of a control that had focus). */
  takeFocus?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // As first drawn: a heading that took focus stays one that can hold it.
  const [focusing] = useState(takeFocus);
  useEffect(() => {
    if (focusing) heading.current?.focus();
  }, []); // once, as the page is drawn
  return (
    <Page title="Not found" headingRef={focusing ? heading : undefined}>
      <p>{`This ${what} doesn't exist or you don't have access to it.`}</p>
      <Link className="button" to={backTo}>{backLabel}</Link>
    </Page>
  );
}

function RenameForm({ table, onDone }: { table: TableDef; onDone(): void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(table.name);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const rename = useMutation({
    mutationFn: () => api<TableDef>('PATCH', tablePath(table.id), { name }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: tableKey(table.id) }),
        queryClient.invalidateQueries({ queryKey: tablesKey(table.appId) }),
        refreshForms(queryClient, table),
        refreshReports(queryClient, table),
      ]);
      onDone();
    },
    onError: (err) => {
      const failure = err instanceof ApiFailure ? err : null;
      const forName = failure?.fields?.name ?? (failure?.code === 'conflict' ? failure.message : undefined);
      setFieldError(forName);
      setGeneral(forName ? null : (failure?.message ?? 'Something went wrong. Try again.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFieldError(undefined);
    setGeneral(null);
    rename.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="panel">
      <TextField label="Table name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={rename.isPending}>Save</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

export function TablePage() {
  const { tableId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const [renaming, setRenaming] = useState(false);
  const [addingField, setAddingField] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  // The id of the table deleted, set as the page leaves; cleared once its table and records are dropped.
  const deleted = useRef<string | null>(null);

  const remove = useMutation({
    // The table deleted and its app, as they were when Delete was pressed: the page may have moved on by the answer.
    mutationFn: ({ id }: { id: string; appId: string }) => api<void>('DELETE', tablePath(id)),
    onSuccess: async (_answer, { id, appId }) => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: tablesKey(appId) }), formsOfDeletedTable(queryClient, { id, appId }),
        reportsOfDeletedTable(queryClient, { id, appId })]);
      deleted.current = id;
      navigate(buildPath(appId), { replace: true });
    },
    onError: (err) => setDeleteError(err instanceof ApiFailure ? err.message : 'Something went wrong. Try again.'),
  });

  // The table and its records went with it; both are dropped once the page that showed them has gone, or has moved on to
  // another table. Dropped any sooner (the delete's answer is handled before the navigation away finishes), the page still
  // on screen would read the table again, draw its grid afresh and ask for its records again. The table dropped is the one
  // deleted, never the one the page shows by then.
  useEffect(() => () => {
    const id = deleted.current;
    if (id === null) return;
    deleted.current = null;
    queryClient.removeQueries({ queryKey: tableKey(id) });
    queryClient.removeQueries({ queryKey: recordsKey(id) });
  }, [queryClient, tableId]);

  if (table.isPending) return <p role="status" className="page">Loading table...</p>;
  if (table.error instanceof ApiFailure && table.error.code === 'not_found') {
    return <NotFound what="table" backTo="/apps" backLabel="Back to your apps" />;
  }
  if (!table.data) {
    return (
      <Page title="Table">
        <p role="alert" className="form-alert">{table.error?.message ?? 'Something went wrong. Try again.'}</p>
        <Link className="button" to="/apps">Back to your apps</Link>
      </Page>
    );
  }

  const def = table.data;
  const rights = rightsOf(def);
  const holdsFiles = def.fields.some((f) => f.type === 'attachment');
  // The page opened from Build to change the table's fields (`?fields=1`): only for someone who may design the table; for
  // anyone else the query does nothing.
  const editing = rights.design && params.get('fields') === '1';

  function askDelete() {
    setDeleteError(null);
    setDeleting(true);
  }
  return (
    <AppScope.Provider value={def.appId}>
      <section className="page wide">
        <Link className="back" to={editing ? buildPath(def.appId) : `/apps/${def.appId}`}>{editing ? 'Back to Build' : 'Back to tables'}</Link>
        {editing ? (
          <div className="fields-notice">
            <p>You are editing this table&apos;s fields.</p>
            <Link className="button" to={buildPath(def.appId)}>Done</Link>
          </div>
        ) : null}
        {editing && renaming ? (
          <RenameForm table={def} onDone={() => setRenaming(false)} />
        ) : (
          <div className="title-row">
            <h1>
              {editing ? (
                <button type="button" className="title-button" aria-label={`Rename table ${def.name}`} onClick={() => setRenaming(true)}>{def.name}</button>
              ) : def.name}
            </h1>
          </div>
        )}
        {editing || rights.add ? (
          <div className="actions toolbar">
            {editing ? <button type="button" onClick={() => setAddingField(true)}>Add field</button> : null}
            {rights.add ? <button type="button" className="primary" onClick={() => navigate(`/tables/${def.id}/records/new`)}>New record</button> : null}
            {rights.add ? <Link className="button" to={importStartPage({ tableId: def.id })}>Import records</Link> : null}
          </div>
        ) : null}
        <RecordGrid key={def.id} table={def} editing={editing} />
        {/* Without the right to add, no form has anything to offer. */}
        {rights.add ? <FormsSection key={`forms-${def.id}`} table={def} /> : null}
        <ReportsSection key={`reports-${def.id}`} table={def} />
        {editing ? (
          <div className="danger-zone">
            <button type="button" className="danger" onClick={askDelete}>Delete table</button>
          </div>
        ) : null}

        {editing && addingField ? <AddFieldDialog tableId={def.id} appId={def.appId} onClose={() => setAddingField(false)} /> : null}
        {deleting && holdsFiles ? (
          <ConfirmWithFilesDialog name={def.name} tableId={def.id} filesOf={(counts) => counts.total} busy={remove.isPending} error={deleteError}
            onConfirm={() => remove.mutate({ id: def.id, appId: def.appId })} onCancel={() => setDeleting(false)} />
        ) : null}
        {deleting && !holdsFiles ? (
          <ConfirmDialog question={deleteQuestion(def.name)} busy={remove.isPending} error={deleteError} onConfirm={() => remove.mutate({ id: def.id, appId: def.appId })} onCancel={() => setDeleting(false)} />
        ) : null}
      </section>
    </AppScope.Provider>
  );
}

