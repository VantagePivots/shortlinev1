import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { Page } from '../ui';
import { usePausedWords } from '../account/api';
import { MembersPanel } from './MembersPanel';

export const APPS_KEY = ['apps'] as const;
/** The app list of a member of the account who holds no role in any app. */
export const NO_APPS_MEMBER = "You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.";

export function AppListPage() {
  const { me } = useAuth();
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const isOwner = me?.isOwner === true;
  const paused = usePausedWords() !== null;

  return (
    <Page title="Your apps">
      {apps.isPending ? <p role="status">Loading your apps...</p> : null}
      {apps.isError ? <p role="alert" className="form-alert">{apps.error.message}</p> : null}
      {apps.data && apps.data.length === 0 ? (
        isOwner ? (paused ? null : <p>You have no apps yet. Use New app to make your first one.</p>) : <p>{NO_APPS_MEMBER}</p>
      ) : null}
      {apps.data && apps.data.length > 0 ? (
        <ul className="cards">
          {apps.data.map((app) => (
            <li key={app.id}><Link className="card" to={`/apps/${app.id}`}>{app.name}</Link></li>
          ))}
        </ul>
      ) : null}

      {isOwner && !paused ? <Link className="button primary" to="/apps/new">New app</Link> : null}

      {isOwner ? <MembersPanel apps={apps.data ?? []} /> : null}
    </Page>
  );
}
