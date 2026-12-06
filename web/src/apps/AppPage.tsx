import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, TableDef } from '@shortline/shared';
import { api, ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { appFormsKey, fetchAppForms } from '../forms/api';
import { appReportsKey, fetchAppReports } from '../reports/api';
import { FormAlert, TextField } from '../ui';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { tablesKey } from '../tables/TablePage';
import { fetchAppTables } from '../tables/useRecords';
import { APPS_KEY } from './AppListPage';

function NewTableForm({ appId, onDone }: { appId: string; onDone(): void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api<TableDef>('POST', `/api/apps/${appId}/tables`, { name }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: tablesKey(appId) });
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
    create.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="panel">
      <TextField label="Table name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending}>Create</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function RenameAppForm({ app, onDone }: { app: AppDef; onDone(): void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(app.name);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const rename = useMutation({
    mutationFn: () => api<AppDef>('PATCH', `/api/apps/${app.id}`, { name }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: APPS_KEY });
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
      <TextField label="App name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={rename.isPending}>Save</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

export function AppPage() {
  const { appId = '' } = useParams();
  const { me } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  // The forms are a convenience above the tables: while they load, or if they cannot, the page shows only the tables.
  const forms = useQuery({ queryKey: appFormsKey(appId), queryFn: () => fetchAppForms(appId) });
  // The reports likewise: shown after the forms once they have come, and left out while they load or if they cannot.
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId) });
  const app = apps.data?.find((a) => a.id === appId);

  const remove = useMutation({
    mutationFn: () => api<void>('DELETE', `/api/apps/${appId}`),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: tablesKey(appId) });
      await queryClient.invalidateQueries({ queryKey: APPS_KEY });
      navigate('/', { replace: true });
    },
    onError: (err) => setDeleteError(err instanceof ApiFailure ? err.message : 'Something went wrong. Try again.'),
  });

  return (
    <section className="page">
      <Link className="back" to="/">Back to your apps</Link>
      {app && renaming ? (
        <RenameAppForm app={app} onDone={() => setRenaming(false)} />
      ) : (
        <div className="title-row">
          <h1>
            {app ? (
              <button type="button" className="title-button" aria-label={`Rename app ${app.name}`} onClick={() => setRenaming(true)}>{app.name}</button>
            ) : 'App'}
          </h1>
        </div>
      )}
      {forms.data && forms.data.length > 0 ? (
        <section aria-labelledby="app-forms-heading">
          <h2 id="app-forms-heading">Forms</h2>
          <ul className="cards">
            {forms.data.map((f) => (
              <li key={f.id}>
                <Link className="card form-card" to={`/forms/${f.id}`} aria-label={`Fill in ${f.name}`} aria-describedby={`form-table-${f.id}`}>
                  <span>{f.name}</span>
                  <span id={`form-table-${f.id}`} className="form-card-table">{f.tableName}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {reports.data && reports.data.length > 0 ? (
        <section aria-labelledby="app-reports-heading">
          <h2 id="app-reports-heading">Reports</h2>
          <ul className="cards">
            {reports.data.map((r) => (
              <li key={r.id}>
                <Link className="card form-card" to={`/reports/${r.id}`} aria-label={`Open ${r.name}`} aria-describedby={`report-table-${r.id}`}>
                  <span>{r.name}</span>
                  <span id={`report-table-${r.id}`} className="form-card-table">{r.tableName}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <h2>Tables</h2>
      {tables.isPending ? <p role="status">Loading your tables...</p> : null}
      {tables.isError ? <p role="alert" className="form-alert">{tables.error.message}</p> : null}
      {tables.data && tables.data.length === 0 ? <p>This app has no tables yet. Use New table to make the first one.</p> : null}
      {tables.data && tables.data.length > 0 ? (
        <ul className="cards">
          {tables.data.map((t) => (
            <li key={t.id}><Link className="card" to={`/tables/${t.id}`}>{t.name}</Link></li>
          ))}
        </ul>
      ) : null}
      {!creating ? <button type="button" className="primary" onClick={() => setCreating(true)}>New table</button> : <NewTableForm appId={appId} onDone={() => setCreating(false)} />}
      {app && me?.isOwner ? (
        <div className="danger-zone">
          <button type="button" className="danger" onClick={() => { setDeleteError(null); setDeleting(true); }}>Delete app</button>
        </div>
      ) : null}

      {app && deleting ? (
        <ConfirmDialog question={deleteQuestion(app.name)} busy={remove.isPending} error={deleteError} onConfirm={() => remove.mutate()} onCancel={() => setDeleting(false)} />
      ) : null}
    </section>
  );
}
