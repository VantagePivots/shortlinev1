import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, RoleSummary } from '@shortline/shared';
import { ADMIN_ROLE_NAME } from '@shortline/shared/roles';
import { designsApp } from '../access';
import { api, ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { APPS_KEY } from '../apps/AppListPage';
import { APPS_UNREAD, SAVED_HOME } from '../apps/AppPage';
import { useAuth } from '../auth/AuthProvider';
import { ConfirmDialog } from '../tables/Dialogs';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { deleteRole, fetchMembers, fetchRoles, refreshRoles, roleKey, rolesKey } from './api';
import { seeAs } from './seeAs';

/** Under `App admin`, the built-in role. */
export const ADMIN_LINE = 'Can change everything in this app. Given on the People page.';
export const noRolesText = 'No roles yet. People who are not the owner or an App admin need a role to open this app.';
/** Said before the failure when the list shown is the one read before. */
export const ROLES_STALE = "The roles couldn't be read again, so this list may be out of date.";
const LOADING = 'Loading roles...';

/** How many people hold a role: `No people`, `1 person`, `3 people`. */
export const peopleText = (n: number) => (n === 0 ? 'No people' : n === 1 ? '1 person' : `${n} people`);

/** The question before a role is deleted, saying what becomes of the people who hold it. */
export const deleteRoleQuestion = (name: string, n: number) =>
  n === 0 ? `Delete "${name}"? This can't be undone.`
    : `Delete "${name}"? Its ${peopleText(n)} will have no role in this app and will not be able to open it. This can't be undone.`;

/** The navigation state of arriving from the role editor's Save: the page then puts focus on its heading, once. */
export const SAVED_ROLE: { readonly savedRole: true } = { savedRole: true };
const arrivedFromSave = (state: unknown) => typeof state === 'object' && state !== null && (state as { savedRole?: unknown }).savedRole === true;

export const rolesPath = (appId: string) => `/apps/${encodeURIComponent(appId)}/roles`;

/** `/apps/:appId/roles`: the app's roles, each with how many people hold it, to change or delete, and the way to a new one. */
export function RolesPage() {
  const { appId = '' } = useParams();
  return <Roles key={appId} appId={appId} />;
}

function Roles({ appId }: { appId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const design = designsApp(apps.data, appId);
  // A design route: asked for only once the apps say the reader may design this app.
  const roles = useQuery({ queryKey: rolesKey(appId), queryFn: () => fetchRoles(appId), enabled: design });
  const app = apps.data?.find((a) => a.id === appId);
  const [deleting, setDeleting] = useState<RoleSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { me } = useAuth();
  // The role whose people are being read to see the app as it, and the last failure to read them.
  const [starting, setStarting] = useState<string | null>(null);
  const [seeFailure, setSeeFailure] = useState<{ roleId: string; error: Error; at: number } | null>(null);
  // Set when focus is to go to the heading once it is drawn: arriving from a save, after a delete, after a retried read.
  const [focusHeading, setFocusHeading] = useState(() => arrivedFromSave(location.state));
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  const focusOnList = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const fetching = roles.isFetching;
  const drawn = design && (roles.data !== undefined || roles.isError);

  // The marker of a save is used once, so coming Back to this page, or loading it again, is an ordinary arrival.
  useEffect(() => {
    if (arrivedFromSave(location.state)) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (!focusHeading || !heading.current) return;
    heading.current.focus();
    setFocusHeading(false);
  });

  // Only when the retry worked and focus is still where the press left it: a failure again keeps focus on Try again.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusOnList.current && roles.data && !roles.isError && stayed) heading.current?.focus();
    focusOnList.current = false;
  });

  const remove = useMutation({
    mutationFn: async (role: RoleSummary) => {
      try {
        await deleteRole(role.id);
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (!(err instanceof ApiFailure && err.code === 'not_found')) throw err;
      }
    },
    onSuccess: async (_answer, role) => {
      queryClient.removeQueries({ queryKey: roleKey(role.id) });
      await refreshRoles(queryClient, appId);
      setDeleting(null);
      // The deleted role's buttons are gone: focus goes to the heading once the dialog has closed.
      setFocusHeading(true);
    },
    onError: (err) => setDeleteError(failureMessage(err)),
  });

  if (roles.error instanceof ApiFailure && roles.error.code === 'not_found') {
    return <NotFound what="app" backTo="/" backLabel="Back to your apps" />;
  }
  if (apps.data && !design) {
    // An app the reader holds no place in is not there for them; in one they hold a role in, this page is not.
    const held = apps.data.some((a) => a.id === appId);
    return <NotFound what={held ? 'page' : 'app'} backTo="/" backLabel="Back to your apps" />;
  }
  if (apps.isError && !apps.data && !isSessionEnded(apps.error)) {
    return (
      <section className="page">
        <h1>Roles</h1>
        <p key={apps.errorUpdatedAt} role="alert" className="form-alert">{`${APPS_UNREAD} ${failureMessage(apps.error)}`}</p>
        <button type="button" {...holdProps(apps.isFetching)} onClick={() => { if (!apps.isFetching) void apps.refetch(); }}>Try again</button>
      </section>
    );
  }

  function confirm() {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    remove.mutate(deleting);
  }

  /**
   * Sees the app as `role`: its people are read, the first of them (or the designer, when nobody holds it) is who `is me`
   * stands for, nothing read as the designer is kept, and the app's page opens with its heading focused. While the people
   * are read the button is held; a failure is said on the role's line and nothing starts.
   */
  async function seeAsRole(role: RoleSummary) {
    if (starting !== null || !app || !me) return;
    setStarting(role.id);
    setSeeFailure(null);
    try {
      const members = await fetchMembers(appId);
      // People invited who have not joined yet are not among those to see as.
      const people = members.filter((m) => m.role === role.id && !m.pending).map((m) => ({ userId: m.userId, name: m.name }));
      const first = people[0] ?? null;
      seeAs.start({ appId, appName: app.name, roleId: role.id, roleName: role.name, userId: first?.userId ?? null, userName: first?.name ?? null, people, by: me.userId });
      queryClient.clear();
      navigate(`/apps/${encodeURIComponent(appId)}`, { state: SAVED_HOME });
    } catch (err) {
      setStarting(null);
      if (!isSessionEnded(err)) setSeeFailure({ roleId: role.id, error: err instanceof Error ? err : new Error(String(err)), at: Date.now() });
    }
  }

  /** Asks for the list again; while it is asked for, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !roles.error) return;
    focusOnList.current = true;
    setRetrying({ error: roles.error, at: roles.errorUpdatedAt });
    void roles.refetch();
  }

  const rerunning = retrying !== null && fetching;
  const failure = rerunning ? retrying
    : roles.isError && !isSessionEnded(roles.error) ? { error: roles.error, at: roles.errorUpdatedAt } : null;
  const loading = !drawn || rerunning;
  const list = roles.data;

  return (
    <section className="page roles-page">
      <Link className="back" to={`/apps/${encodeURIComponent(appId)}`}>{app ? `Back to ${app.name}` : 'Back to the app'}</Link>
      <h1 ref={heading} tabIndex={-1}>Roles</h1>
      <p role="status" className="hint">{loading ? LOADING : ''}</p>
      {failure ? (
        <div className="roles-unread">
          <p key={failure.at} role="alert" className="form-alert">{list ? `${ROLES_STALE} ${failureMessage(failure.error)}` : failureMessage(failure.error)}</p>
          <button ref={retryButton} type="button" {...holdProps(rerunning)} onClick={tryAgain}>Try again</button>
        </div>
      ) : null}
      {list ? (
        <>
          <ul className="role-list">
            <li>
              <span className="role-name">{ADMIN_ROLE_NAME}</span>
              <span className="role-about">{ADMIN_LINE}</span>
            </li>
            {list.map((role) => (
              <li key={role.id}>
                <span className="role-name">{role.name}</span>
                <span className="role-about">{peopleText(role.people)}</span>
                <span className="form-row-actions">
                  <Link className="button" to={`/roles/${encodeURIComponent(role.id)}/edit`} aria-label={`Edit ${role.name}`}>Edit</Link>
                  <button type="button" className="danger" aria-label={`Delete ${role.name}`} onClick={() => { setDeleteError(null); setDeleting(role); }}>Delete</button>
                  <button type="button" aria-label={`See the app as ${role.name}`} {...holdProps(starting === role.id)}
                    onClick={() => void seeAsRole(role)}>See the app as this role</button>
                </span>
                {seeFailure?.roleId === role.id ? (
                  <p key={seeFailure.at} role="alert" className="form-alert role-see-failure">{failureMessage(seeFailure.error)}</p>
                ) : null}
              </li>
            ))}
          </ul>
          {list.length === 0 ? <p className="hint">{noRolesText}</p> : null}
        </>
      ) : null}
      {design ? (
        <div className="actions role-links">
          <Link className="button primary" to={`${rolesPath(appId)}/new`}>New role</Link>
          <Link className="button" to={`/apps/${encodeURIComponent(appId)}/people`}>People</Link>
        </div>
      ) : null}
      {deleting ? (
        <ConfirmDialog question={deleteRoleQuestion(deleting.name, deleting.people)} busy={remove.isPending} error={deleteError}
          onConfirm={confirm} onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
