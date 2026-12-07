import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { api, ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { FormAlert, Page, TextField } from '../ui';
import { MembersPanel } from './MembersPanel';

export const APPS_KEY = ['apps'] as const;
/** The app list of a member of the account who holds no role in any app. */
export const NO_APPS_MEMBER = "You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.";

function NewAppForm({ onDone }: { onDone(): void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api<AppDef>('POST', '/api/apps', { name }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: APPS_KEY });
      onDone();
    },
    onError: (err) => {
      const failure = err instanceof ApiFailure ? err : null;
      // A taken name is about the name box, so it shows there even though the server sends no field key for it.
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
      <TextField label="App name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending}>Create</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

export function AppListPage() {
  const { me } = useAuth();
  const [creating, setCreating] = useState(false);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const isOwner = me?.isOwner === true;

  return (
    <Page title="Your apps">
      {apps.isPending ? <p role="status">Loading your apps...</p> : null}
      {apps.isError ? <p role="alert" className="form-alert">{apps.error.message}</p> : null}
      {apps.data && apps.data.length === 0 ? (
        <p>{isOwner ? 'You have no apps yet. Use New app to make your first one.' : NO_APPS_MEMBER}</p>
      ) : null}
      {apps.data && apps.data.length > 0 ? (
        <ul className="cards">
          {apps.data.map((app) => (
            <li key={app.id}><Link className="card" to={`/apps/${app.id}`}>{app.name}</Link></li>
          ))}
        </ul>
      ) : null}

      {isOwner && !creating ? <button type="button" className="primary" onClick={() => setCreating(true)}>New app</button> : null}
      {isOwner && creating ? <NewAppForm onDone={() => setCreating(false)} /> : null}

      {isOwner ? <MembersPanel apps={apps.data ?? []} /> : null}
    </Page>
  );
}
