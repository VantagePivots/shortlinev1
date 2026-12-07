import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { AppDef, AppMember, RoleSummary } from '@shortline/shared';
import { ADMIN_ROLE_NAME } from '@shortline/shared/roles';
import { designsApp } from '../access';
import { api, ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { APPS_KEY } from '../apps/AppListPage';
import { APPS_UNREAD } from '../apps/AppPage';
import { peopleKey } from '../people/api';
import { holdProps } from '../tables/hold';
import { failureMessage, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchMembers, fetchRoles, membersKey, rolesKey, setMemberRole } from './api';
import { rolesPath } from './RolesPage';

/** At the top of the People page. */
export const PEOPLE_HINT = 'The owner and App admins can change everything in this app. Everyone else needs a role to open it.';
/** The People page of an app with no roles, beside a link to New role. */
export const NO_ROLES_YET = 'Make a role first, then give it to people here.';
/** Said before the failure when the people shown are the ones read before. */
export const PEOPLE_STALE = "The people couldn't be read again, so this list may be out of date.";
const LOADING = 'Loading people...';

/** What a select on the page holds: no role, App admin, or a role's id. */
const NO_ROLE = '';
const ADMIN = 'admin';

/** A person's place in an app after a save: App admin, a role (by its name), or none. */
export type SavedPlace = 'admin' | { role: string } | null;

/** The status line after a person's place is saved. */
export const roleSavedText = (person: string, place: SavedPlace) =>
  place === 'admin' ? `${person} is now an ${ADMIN_ROLE_NAME}.`
    : place === null ? `${person} now has no role in this app.`
      : `${person} now has the role ${place.role}.`;

/** After a person's place is saved or refused: the app's members, its roles (their counts) and its people (person pickers) are read again. */
function refreshPeople(queryClient: QueryClient, appId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: membersKey(appId) }),
    queryClient.invalidateQueries({ queryKey: rolesKey(appId) }),
    queryClient.invalidateQueries({ queryKey: peopleKey(appId) }),
  ]);
}

/** A person as the page names them: their name, and their email beside it when someone else of the account has the same name. */
function namesOf(members: readonly AppMember[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const m of members) count.set(m.name.toLowerCase(), (count.get(m.name.toLowerCase()) ?? 0) + 1);
  return new Map(members.map((m) => [m.userId, (count.get(m.name.toLowerCase()) ?? 0) > 1 ? `${m.name} (${m.email})` : m.name]));
}

/** `/apps/:appId/people`: every person of the account with their place in this app, each changed on its own line. */
export function PeoplePage() {
  const { appId = '' } = useParams();
  return <People key={appId} appId={appId} />;
}

function People({ appId }: { appId: string }) {
  const { me } = useAuth();
  const heading = useRef<HTMLHeadingElement>(null);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const design = designsApp(apps.data, appId);
  // Design routes: asked for only once the apps say the reader may design this app.
  const members = useQuery({ queryKey: membersKey(appId), queryFn: () => fetchMembers(appId), enabled: design });
  const roles = useQuery({ queryKey: rolesKey(appId), queryFn: () => fetchRoles(appId), enabled: design });
  const app = apps.data?.find((a) => a.id === appId);
  // The last save, keyed so the same words said twice are heard twice.
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  // The read failure Try again is asking about again: it stays on screen, with its button held, until the reads are answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  const focusOnPage = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const fetching = members.isFetching || roles.isFetching;
  const unread = members.isError ? members : roles.isError ? roles : null;

  // Only when the retry worked and focus is still where the press left it: a failure again keeps focus on Try again.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusOnPage.current && !unread && stayed) heading.current?.focus();
    focusOnPage.current = false;
  });

  const gone = [members.error, roles.error].some((err) => err instanceof ApiFailure && err.code === 'not_found');
  if (gone) return <NotFound what="app" backTo="/" backLabel="Back to your apps" />;
  if (apps.data && !design) {
    // An app the reader holds no place in is not there for them; in one they hold a role in, this page is not.
    const held = apps.data.some((a) => a.id === appId);
    return <NotFound what={held ? 'page' : 'app'} backTo="/" backLabel="Back to your apps" />;
  }
  if (apps.isError && !apps.data && !isSessionEnded(apps.error)) {
    return (
      <section className="page">
        <h1>People</h1>
        <p key={apps.errorUpdatedAt} role="alert" className="form-alert">{`${APPS_UNREAD} ${failureMessage(apps.error)}`}</p>
        <button type="button" {...holdProps(apps.isFetching)} onClick={() => { if (!apps.isFetching) void apps.refetch(); }}>Try again</button>
      </section>
    );
  }

  /** Asks again for what could not be read; while it is asked for, the button is held (focus stays on it). */
  function tryAgain() {
    if (retrying || fetching || !unread) return;
    focusOnPage.current = true;
    setRetrying({ error: unread.error, at: unread.errorUpdatedAt });
    if (members.isError) void members.refetch();
    if (roles.isError) void roles.refetch();
  }

  const list = members.data;
  const roleList = roles.data;
  const ready = list !== undefined && roleList !== undefined;
  const rerunning = retrying !== null && fetching;
  const failure = rerunning ? retrying
    : unread && !isSessionEnded(unread.error) ? { error: unread.error, at: unread.errorUpdatedAt } : null;
  const loading = (design && !ready && !failure) || rerunning;
  const names = list ? namesOf(list) : new Map<string, string>();
  const isOwner = me?.isOwner === true;

  return (
    <section className="page people-page">
      <Link className="back" to={`/apps/${encodeURIComponent(appId)}`}>{app ? `Back to ${app.name}` : 'Back to the app'}</Link>
      <h1 ref={heading} tabIndex={-1}>People</h1>
      <p className="hint">{PEOPLE_HINT}</p>
      <div className="actions people-links">
        <Link className="button" to={rolesPath(appId)}>Roles</Link>
      </div>
      <p role="status" className="hint">{loading ? LOADING : said ? <span key={said.n}>{said.text}</span> : null}</p>
      {failure ? (
        <div className="people-unread">
          <p key={failure.at} role="alert" className="form-alert">{ready ? `${PEOPLE_STALE} ${failureMessage(failure.error)}` : failureMessage(failure.error)}</p>
          <button ref={retryButton} type="button" {...holdProps(rerunning)} onClick={tryAgain}>Try again</button>
        </div>
      ) : null}
      {ready && roleList.length === 0 ? (
        <p className="hint">{NO_ROLES_YET} <Link to={`${rolesPath(appId)}/new`}>New role</Link></p>
      ) : null}
      {ready ? (
        <ul className="people-list">
          {list.map((member) => (
            <PersonLine key={member.userId} appId={appId} member={member} who={names.get(member.userId) ?? member.name}
              roles={roleList} byOwner={isOwner}
              onSaved={(text) => setSaid((last) => ({ text, n: (last?.n ?? 0) + 1 }))}
              onRefused={() => setSaid(null)} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

interface PersonLineProps {
  appId: string;
  member: AppMember;
  /** The person as the page names them (with their email when their name is not theirs alone). */
  who: string;
  roles: readonly RoleSummary[];
  /** The reader is the account owner, who alone gives or takes App admin. */
  byOwner: boolean;
  onSaved(text: string): void;
  onRefused(): void;
}

/** One person: their name, email and badges, and the place they hold, saved as soon as it is chosen. */
function PersonLine({ appId, member, who, roles, byOwner, onSaved, onRefused }: PersonLineProps) {
  const queryClient = useQueryClient();
  const id = useId();
  const select = useRef<HTMLSelectElement>(null);
  const nameHeading = useRef<HTMLHeadingElement>(null);
  // The place being saved; the select shows it, held, until the answer comes.
  const [out, setOut] = useState<string | null>(null);
  // The last refusal, keyed so each one is a new alert; `again` is the place to send again when that may go through.
  const [failure, setFailure] = useState<{ message: string; n: number; again: string | null } | null>(null);
  // Set when Try again sent the save: once its button is gone, focus goes back to the select.
  const refocus = useRef(false);

  const owner = member.role === 'owner';
  const admin = member.role === ADMIN;
  const changeable = !owner && (byOwner || !admin);
  const stored = member.role ?? NO_ROLE;

  const save = useMutation({
    mutationFn: (value: string) => setMemberRole(appId, member.userId, value === NO_ROLE ? null : value),
    onSuccess: (answer, value) => {
      queryClient.setQueryData<AppMember[]>(membersKey(appId), (list) => list?.map((m) => (m.userId === answer.userId ? answer : m)));
      setFailure(null);
      const held = answer.role ?? NO_ROLE;
      const role = roles.find((r) => r.id === held) ?? roles.find((r) => r.id === value);
      onSaved(roleSavedText(who, held === NO_ROLE ? null : held === ADMIN ? 'admin' : { role: role?.name ?? '' }));
    },
    onError: (err, value) => {
      setFailure((last) => ({ message: notSaved(refusalOf(err)), n: (last?.n ?? 0) + 1, again: mayGoThroughAgain(err) ? value : null }));
      onRefused();
    },
    onSettled: () => {
      setOut(null);
      void refreshPeople(queryClient, appId);
    },
  });

  // Back to the select once Try again's button has gone (the save went through, or was refused for good).
  useLayoutEffect(() => {
    if (!refocus.current || out !== null || failure?.again) return;
    refocus.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) (select.current ?? nameHeading.current)?.focus();
  });

  function send(value: string) {
    if (out !== null) return;
    setOut(value);
    save.mutate(value);
  }

  function tryAgain() {
    if (out !== null || !failure?.again) return;
    refocus.current = true;
    send(failure.again);
  }

  const offered = [
    { value: NO_ROLE, label: 'No role' },
    ...roles.map((r) => ({ value: r.id, label: r.name })),
    ...(byOwner ? [{ value: ADMIN, label: ADMIN_ROLE_NAME }] : []),
  ];

  return (
    <li className="people-line">
      <div className="people-who">
        <h2 ref={nameHeading} tabIndex={-1} className="people-name">{member.name}</h2>
        {member.email !== member.name ? <p className="people-email">{member.email}</p> : null}
        {owner || member.pending || (admin && !changeable) ? (
          <p className="people-badges">
            {owner ? <span className="badge">Owner</span> : null}
            {admin && !changeable ? <span className="badge">{ADMIN_ROLE_NAME}</span> : null}
            {member.pending ? <span className="badge">Invited</span> : null}
          </p>
        ) : null}
      </div>
      {changeable ? (
        <div className="field people-role">
          <label htmlFor={id}>Role<span className="sr-only"> of {who}</span></label>
          <select ref={select} id={id} value={out ?? stored} {...holdProps(out !== null)}
            onChange={(e) => { if (out === null) send(e.target.value); }}>
            {offered.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      ) : null}
      {failure ? (
        <div className="people-failure">
          <p key={failure.n} role="alert" className="form-alert">{failure.message}</p>
          {failure.again !== null ? <button type="button" {...holdProps(out !== null)} onClick={tryAgain}>Try again</button> : null}
        </div>
      ) : null}
    </li>
  );
}

/** What a refused save says: the server's words about the place chosen when it gave them, otherwise its message. */
function refusalOf(err: unknown): string {
  return err instanceof ApiFailure && err.fields?.role ? err.fields.role : failureMessage(err);
}
