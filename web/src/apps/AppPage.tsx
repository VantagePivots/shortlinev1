import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, TableDef } from '@shortline/shared';
import { api, ApiFailure } from '../api/client';
import { FormAlert, Page, TextField } from '../ui';
import { tablesKey } from '../tables/TablePage';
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

export function AppPage() {
  const { appId = '' } = useParams();
  const [creating, setCreating] = useState(false);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => api<TableDef[]>('GET', `/api/apps/${appId}/tables`) });
  const appName = apps.data?.find((a) => a.id === appId)?.name;

  return (
    <Page title={appName ?? 'App'}>
      <Link className="back" to="/">Back to your apps</Link>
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
    </Page>
  );
}
