import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { AppMember, RoleSummary } from '@shortline/shared';
import { ADMIN_ROLE_NAME } from '@shortline/shared/roles';
import { ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { peopleKey } from '../people/api';
import { holdProps } from '../tables/hold';
import { failureMessage, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { lostDesign, useAppsAgainOn, useDesignGate } from '../designGate';
import { fetchMembers, fetchRoles, membersKey, rolesKey, setMemberRole } from './api';
import { rolesPath } from './RolesPage';

/** At the top of the People page. */
export const PEOPLE_HINT = 'The owner and App admins can change everything in this app. Everyone else needs a role to open it.';
/** The People page of an app with no roles, beside a link to New role. */
export const NO_ROLES_YET = 'Make a role first, then give it to people here.';
/** Said before the failure when the people shown are the ones read before. */
export const PEOPLE_STALE = "The people couldn't be read again, so this list may be out of date.";
/** Said before the failure when the roles offered are the ones read before. */
export const PEOPLE_ROLES_STALE = "The roles couldn't be read again, so the roles offered may be out of date.";
/** In a person's list while the role they hold is one the page has not read yet (it is read again). */
export const ROLE_BEING_READ = 'Role being read...';
/** The status line when a save found the person gone from the account and their line went. */
export const personLeftText = (person: string) => `${person} is no longer in this account.`;
const LOADING = 'Loading people...';

/** What a select on the page holds: no role, App admin, or a role's id. */
const NO_ROLE = '';
const ADMIN = 'admin';

/** A person's place in an app after a save: App admin, a role (by its name, null when the page has not read it), or none. */
export type SavedPlace = 'admin' | { role: string | null } | null;

/** The status line after a person's place is saved. */
export const roleSavedText = (person: string, place: SavedPlace) =>
  place === 'admin' ? `${person} is now an ${ADMIN_ROLE_NAME}.`
    : place === null ? `${person} now has no role in this app.`
      : place.role === null ? `${person} now has a role in this app.`
        : `${person} now has the role ${place.role}.`;

/**
 * What the page could not read, said over what it still shows: the people or the roles, with the failure, or no failure
 * when a role a person holds was in neither read again. `at` keys its alert, so each new one is said.
 */
interface Unread { error: Error | null; at: number; of: 'people' | 'roles' }

/** A role id a member holds that the roles list as read does not name. */
const unreadRole = (role: string | null, roles: readonly RoleSummary[]) =>
  role !== null && role !== 'owner' && role !== ADMIN && !roles.some((r) => r.id === role);

/** After a person's place is saved or refused: the app's members, its roles (their counts) and its people (person pickers) are read again. */
function refreshPeople(queryClient: QueryClient, appId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: membersKey(appId) }),
    queryClient.invalidateQueries({ queryKey: rolesKey(appId) }),
    queryClient.invalidateQueries({ queryKey: peopleKey(appId) }),
  ]);
}

/** A person as the page names them: their name, and their email beside it when someone else of the account has the same name. */
export function namesOf(members: readonly AppMember[]): Map<string, string> {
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
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [lostSeen, setLostSeen] = useState(false);
  const gate = useDesignGate(appId, { title: 'People', focus: lostSeen });
  const { design, app } = gate;
  // Design routes: asked for only once the apps say the reader may design this app.
  const members = useQuery({ queryKey: membersKey(appId), queryFn: () => fetchMembers(appId), enabled: design });
  const roles = useQuery({ queryKey: rolesKey(appId), queryFn: () => fetchRoles(appId), enabled: design });
  // The last save, keyed so the same words said twice are heard twice.
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  const say = (text: string | null) => setSaid((last) => (text === null ? null : { text, n: (last?.n ?? 0) + 1 }));
  // What Try again is asking about again (a read that failed, or a role neither read brought): it stays on screen, with its
  // button held, until the reads are answered.
  const [retrying, setRetrying] = useState<Unread | null>(null);
  const focusOnPage = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  // Set once the page is drawn after the apps list's Try again (its button is gone): the heading takes focus.
  const [afterGate, setAfterGate] = useState(false);
  // A person whose save found them gone from the account: once the people read again leave them out, the page says so.
  const [leaving, setLeaving] = useState<{ userId: string; who: string } | null>(null);
  // The role ids the roles, and then the people, were read again for, because a person holds a role the list did not name.
  const [rolesAskedFor, setRolesAskedFor] = useState<readonly string[]>([]);
  const [membersAskedFor, setMembersAskedFor] = useState<readonly string[]>([]);
  const fetching = members.isFetching || roles.isFetching;
  const unread = members.isError ? members : roles.isError ? roles : null;
  // Refused: the reader may have lost their place in the app. The gate answers once the apps are read again, and asking
  // for the page again could not work, so it is not offered.
  const lost = unread !== null && lostDesign(unread.error);
  useAppsAgainOn(lost ? unread.errorUpdatedAt : 0);
  if (lost && !lostSeen) setLostSeen(true);
  const list = members.data;
  const roleList = roles.data;
  const ready = list !== undefined && roleList !== undefined;
  const unknown = ready ? [...new Set(list.map((m) => m.role).filter((r): r is string => unreadRole(r, roleList)))] : [];
  // A role held that the roles, and then the people, were read again for and still did not bring: the page says the roles
  // offered may be out of date, and Try again reads both again.
  const unbrought = !fetching && unknown.length > 0 && unknown.every((id) => rolesAskedFor.includes(id) && membersAskedFor.includes(id));

  // A role held that the list does not name was made after the list was read: the roles are read again, once. If that read
  // does not bring it either, the role is gone and the people list is the older one: the people are read again, once.
  useEffect(() => {
    if (unknown.length === 0 || fetching) return;
    const forRoles = unknown.filter((id) => !rolesAskedFor.includes(id));
    if (forRoles.length > 0) {
      setRolesAskedFor((asked) => [...asked, ...forRoles]);
      void queryClient.invalidateQueries({ queryKey: rolesKey(appId) });
      return;
    }
    const forMembers = unknown.filter((id) => !membersAskedFor.includes(id));
    if (forMembers.length > 0) {
      setMembersAskedFor((asked) => [...asked, ...forMembers]);
      void queryClient.invalidateQueries({ queryKey: membersKey(appId) });
    }
  });

  if (gate.retried && !afterGate && !gate.element) setAfterGate(true);
  // Once the page is drawn after the apps list's Try again, its heading takes focus.
  useEffect(() => {
    if (afterGate) heading.current?.focus();
  }, [afterGate]);

  // Only when the retry worked and focus is still where the press left it: a failure again keeps focus on Try again.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusOnPage.current && !unread && !unbrought && stayed) heading.current?.focus();
    focusOnPage.current = false;
  });

  // A person gone from the account: their line, and the select or alert that had focus, went with the people read again.
  useLayoutEffect(() => {
    if (!leaving || !list || list.some((m) => m.userId === leaving.userId)) return;
    setLeaving(null);
    say(personLeftText(leaving.who));
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  });

  const gone = [members.error, roles.error].some((err) => err instanceof ApiFailure && err.code === 'not_found');
  if (gone) return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" />;
  if (gate.element) return gate.element;

  /** Asks again for what could not be read; while it is asked for, the button is held (focus stays on it). */
  const rerunning = retrying !== null && fetching;
  const failure: Unread | null = rerunning ? retrying
    : unread && !isSessionEnded(unread.error) ? { error: unread.error, at: unread.errorUpdatedAt, of: unread === members ? 'people' : 'roles' }
      : unbrought ? { error: null, at: members.dataUpdatedAt + roles.dataUpdatedAt, of: 'roles' } : null;

  /** Asks again for what could not be read, or for both when a role held was in neither; once for each press. */
  function tryAgain() {
    if (retrying || fetching || !failure) return;
    focusOnPage.current = true;
    setRetrying(failure);
    if (unbrought || members.isError) void members.refetch();
    if (unbrought || roles.isError) void roles.refetch();
  }

  const loading = gate.waiting || (design && !ready && !failure) || rerunning;
  const stale = failure?.of === 'roles' ? PEOPLE_ROLES_STALE : PEOPLE_STALE;
  const failureText = failure === null ? '' : failure.error === null ? stale : ready ? `${stale} ${failureMessage(failure.error)}` : failureMessage(failure.error);
  const names = list ? namesOf(list) : new Map<string, string>();
  const isOwner = me?.isOwner === true;

  return (
    <section className="page people-page">
      <Link className="back" to={`/apps/${encodeURIComponent(appId)}`}>{app ? `Back to ${app.name}` : 'Back to the app'}</Link>
      <h1 ref={heading} tabIndex={-1}>People</h1>
      <p className="hint">{PEOPLE_HINT}</p>
      {design ? (
        <div className="actions people-links">
          <Link className="button" to={rolesPath(appId)}>Roles</Link>
        </div>
      ) : null}
      <p role="status" className="hint">{loading ? LOADING : said ? <span key={said.n}>{said.text}</span> : null}</p>
      {failure ? (
        <div className="people-unread">
          <p key={failure.at} role="alert" className="form-alert">{failureText}</p>
          {lost && !rerunning ? null : <button ref={retryButton} type="button" className="tap" {...holdProps(rerunning)} onClick={tryAgain}>Try again</button>}
        </div>
      ) : null}
      {ready && roleList.length === 0 ? (
        <>
          <p className="hint">{NO_ROLES_YET}</p>
          <div className="actions">
            <Link className="button" to={`${rolesPath(appId)}/new`}>New role</Link>
          </div>
        </>
      ) : null}
      {ready ? (
        <ul className="people-list">
          {list.map((member) => {
            const who = names.get(member.userId) ?? member.name;
            return (
              <PersonLine key={member.userId} appId={appId} member={member} who={who} roles={roleList} byOwner={isOwner}
                onSaved={say} onRefused={() => say(null)} onGone={() => setLeaving({ userId: member.userId, who })} />
            );
          })}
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
  /** The save found the person no longer in the account. */
  onGone(): void;
}

/** One person: their name, email and badges, and the place they hold, saved as soon as it is chosen. */
function PersonLine({ appId, member, who, roles, byOwner, onSaved, onRefused, onGone }: PersonLineProps) {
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
  // A role the page has not read yet: shown as being read, and held, until the roles are read again (never as No role).
  const unnamed = unreadRole(member.role, roles);

  const save = useMutation({
    mutationFn: (value: string) => setMemberRole(appId, member.userId, value === NO_ROLE ? null : value),
    onSuccess: (answer, value) => {
      queryClient.setQueryData<AppMember[]>(membersKey(appId), (list) => list?.map((m) => (m.userId === answer.userId ? answer : m)));
      setFailure(null);
      const held = answer.role ?? NO_ROLE;
      const role = roles.find((r) => r.id === held) ?? (held === value ? roles.find((r) => r.id === value) : undefined);
      onSaved(roleSavedText(who, held === NO_ROLE ? null : held === ADMIN ? 'admin' : { role: role?.name ?? null }));
    },
    onError: (err, value) => {
      setFailure((last) => ({ message: notSaved(refusalOf(err)), n: (last?.n ?? 0) + 1, again: mayGoThroughAgain(err) ? value : null }));
      onRefused();
      if (err instanceof ApiFailure && err.code === 'not_found') onGone();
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
    if (out !== null || unnamed) return;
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
    ...(unnamed ? [{ value: stored, label: ROLE_BEING_READ }] : []),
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
          <select ref={select} id={id} value={out ?? stored} {...holdProps(out !== null || unnamed)}
            onChange={(e) => { if (out === null && !unnamed) send(e.target.value); }}>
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
