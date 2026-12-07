import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { TEMPLATE_MESSAGES, type TemplateId, type TemplateSummary } from '@shortline/shared/templates';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { useReadAgain } from '../import/reading';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { TextField } from '../ui';
import { APPS_KEY } from './AppListPage';
import { createApp, fetchTemplates, MADE_APP, refusedByServer, templatesKey } from './templatesApi';

export const START_EMPTY_ABOUT = 'No tables yet. You add your own.';
export const MAKING_APP = 'Making your app...';
export const OWNER_ONLY = 'Only the account owner can create apps';
export const LOADING_TEMPLATES = 'Loading templates...';
/** Said when the answer to Create was lost and the apps list, which would say whether the app was made, cannot be read. */
export const APP_UNSURE = "Shortline couldn't be reached to find out whether the app was made. Press Try again to find out.";
/** Said before why, when the answer to Create was lost and the apps list, read again, does not hold the app. */
export const APP_NOT_MADE = 'The app was not made.';

const fetchApps = () => api<AppDef[]>('GET', '/api/apps');
/** Two app names are one name to the server when they match trimmed and in any case. */
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What one press of Create sent, and the ids of the apps the list held just before it (null when it had not been read). */
interface Sent { name: string; template: TemplateId | null; before: ReadonlySet<string> | null }

/** The new-app page (`/apps/new`): the app's name, and whether it starts empty or from a template. Only the owner makes apps. */
export function NewAppPage() {
  const { me } = useAuth();
  if (me?.isOwner !== true) {
    return (
      <section className="page new-app">
        <Link className="back" to="/">Back to your apps</Link>
        <h1>New app</h1>
        <p>{OWNER_ONLY}</p>
      </section>
    );
  }
  return <NewAppForm />;
}

/** One choice of `Start from`: the whole block is its label, its name names it and every line under the name describes it. */
function Choice({ id, group, label, lines, checked, onChoose }: { id: string; group: string; label: string; lines: string[]; checked: boolean; onChoose(): void }) {
  return (
    <label className="choice" htmlFor={id}>
      <input type="radio" id={id} name={group} checked={checked} onChange={onChoose}
        aria-labelledby={`${id}-name`} aria-describedby={lines.map((_, i) => `${id}-line${i}`).join(' ')} />
      <span className="choice-text">
        <span id={`${id}-name`} className="choice-name">{label}</span>
        {lines.map((line, i) => <span key={i} id={`${id}-line${i}`} className="choice-line">{line}</span>)}
      </span>
    </label>
  );
}

/**
 * How one press of Create, or one read of the list after a lost answer, ended. `made`: the page has gone to the app.
 * `quiet`: a session that ended, which the sign-in dialog says. `field`: a refusal about the name. `failed`: a refusal, or
 * a lost answer the apps list showed made nothing. `unsure`: a lost answer the apps list could not settle. `n` keys what
 * is said, so the same words said again are a new alert.
 */
type Outcome =
  | { kind: 'made' } | { kind: 'quiet' }
  | { kind: 'field'; message: string }
  | { kind: 'failed'; message: string; n: number }
  | { kind: 'unsure'; sent: Sent; err: unknown; n: number };

function NewAppForm() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const group = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const templatesRetry = useRef<HTMLButtonElement>(null);
  const templates = useQuery({ queryKey: templatesKey, queryFn: fetchTemplates, staleTime: Infinity });
  const read = useReadAgain(templates);
  // The apps list, read so that a Create whose answer was lost can be settled by whether a new app of its name is there.
  useQuery({ queryKey: APPS_KEY, queryFn: fetchApps });
  const [name, setName] = useState('');
  // The name the page itself last put in the box from a template: another template may replace it, a typed one never.
  const [offered, setOffered] = useState<string | null>(null);
  const [choice, setChoice] = useState<TemplateId | null>(null);
  const said = useRef(0);
  const out = useRef(false);
  const leave = useLeaveGuard(name !== '');
  // A Create that is answered after the person has left the page (they were asked first) lands nowhere.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  async function arrive(id: string, listRead: boolean): Promise<Outcome> {
    leave.allowLeave();
    if (!listRead) await queryClient.invalidateQueries({ queryKey: APPS_KEY });
    if (here.current) navigate(`/apps/${encodeURIComponent(id)}`, { state: MADE_APP });
    return { kind: 'made' };
  }

  /** Reads the apps list afresh: the app the press made (null when there is none), or 'unknown' when the list cannot be read. */
  async function madeBy(sent: Sent): Promise<AppDef | null | 'unknown'> {
    try {
      await queryClient.cancelQueries({ queryKey: APPS_KEY });
      const list = await queryClient.fetchQuery({ queryKey: APPS_KEY, queryFn: fetchApps, staleTime: 0 });
      return list.find((a) => sameName(a.name, sent.name) && !sent.before?.has(a.id)) ?? null;
    } catch {
      return 'unknown';
    }
  }

  /** Settles a Create whose answer was lost: lands on the app it made, says it made none, or says it cannot yet tell. */
  async function settle(sent: Sent, err: unknown): Promise<Outcome> {
    const made = await madeBy(sent);
    said.current += 1;
    if (made === 'unknown') return { kind: 'unsure', sent, err, n: said.current };
    if (made) return arrive(made.id, true);
    return { kind: 'failed', message: `${APP_NOT_MADE} ${failureMessage(err)}`, n: said.current };
  }

  /** Sends Create once and says what came of it; never throws. */
  async function send(sent: Sent): Promise<Outcome> {
    try {
      const answer = await createApp(sent.name, sent.template);
      // A success whose body is not an app is not the server's answer (a network's page, say): what it did is not known.
      if (typeof answer?.id !== 'string' || answer.id === '') throw new ApiFailure('invalid', UNEXPECTED, undefined, 200);
      return await arrive(answer.id, false);
    } catch (err) {
      // Refused before anything was made: the sign-in dialog says so, and Create goes again after.
      if (isSessionEnded(err)) return { kind: 'quiet' };
      if (!refusedByServer(err)) return settle(sent, err);
      // A taken name is about the name box, so it shows there even though the server sends no field key for it.
      const forName = err.fields?.name ?? (err.code === 'conflict' ? err.message : undefined);
      if (forName) return { kind: 'field', message: forName };
      const others = Object.entries(err.fields ?? {}).filter(([key]) => key !== 'name').map(([, message]) => message);
      said.current += 1;
      return { kind: 'failed', message: others.length > 0 ? others.join(' ') : failureMessage(err), n: said.current };
    } finally {
      out.current = false;
    }
  }

  const create = useMutation({ mutationFn: send });
  // Try again after a lost answer that the list could not settle: it reads the list again, and never sends the app again.
  const recheck = useMutation({ mutationFn: (unsure: { sent: Sent; err: unknown }) => settle(unsure.sent, unsure.err) });
  const last = recheck.submittedAt > create.submittedAt ? recheck : create;
  const outcome = last.data;
  const reading = last === recheck && recheck.isPending;
  // While the list is read again, what it asks about stays on screen with its Try again held.
  const unsure = reading ? recheck.variables as Extract<Outcome, { kind: 'unsure' }> : outcome?.kind === 'unsure' ? outcome : null;
  const sending = create.isPending;
  const held = sending || unsure !== null;
  const fieldError = outcome?.kind === 'field' ? outcome.message : undefined;
  const failure = outcome?.kind === 'failed' ? outcome : null;

  // The templates' Try again, once its read has been answered: its button is gone with the alert on a success, so focus
  // goes to the heading; a failure again is a new alert, whose own Try again takes focus. Unless the person moved on.
  const retryAsked = useRef(false);
  useEffect(() => {
    if (!retryAsked.current || templates.isFetching) return;
    retryAsked.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected && active !== templatesRetry.current) return;
    (templates.isError ? templatesRetry.current : heading.current)?.focus();
  }, [templates.dataUpdatedAt, templates.errorUpdatedAt, templates.isFetching, templates.isError]);

  // Try again found the app not made: its button is gone with the doubt, so focus goes to Create.
  useEffect(() => {
    if (recheck.data?.kind !== 'failed') return;
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) createButton.current?.focus();
  }, [recheck.data]);

  function choose(template: TemplateSummary) {
    setChoice(template.id);
    if (name === '' || name === offered) {
      setName(template.appName);
      setOffered(template.appName);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (out.current || held) return;
    out.current = true;
    const before = queryClient.getQueryData<AppDef[]>(APPS_KEY);
    create.mutate({ name, template: choice, before: before ? new Set(before.map((a) => a.id)) : null });
  }

  function readListAgain() {
    if (!unsure || reading) return;
    recheck.mutate(unsure);
  }

  const templatesFailure = read.failure;
  return (
    <section className="page new-app">
      <Link className="back" to="/">Back to your apps</Link>
      <h1 ref={heading} tabIndex={-1}>New app</h1>
      <form onSubmit={submit} noValidate>
        <TextField label="App name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
        <fieldset className="start-from">
          <legend>Start from</legend>
          <Choice id={`${group}-empty`} group={group} label="Start empty" lines={[START_EMPTY_ABOUT]} checked={choice === null} onChoose={() => setChoice(null)} />
          {(templates.data ?? []).map((t) => (
            <Choice key={t.id} id={`${group}-${t.id}`} group={group} label={t.name} lines={[t.about, ...t.makes]} checked={choice === t.id} onChoose={() => choose(t)} />
          ))}
        </fieldset>
        <p role="status" className="hint templates-status">{templates.isPending ? LOADING_TEMPLATES : ''}</p>
        {templatesFailure ? (
          <div key={templatesFailure.at} role="alert" className="form-alert templates-unread">
            <p>{`${TEMPLATE_MESSAGES.unread} ${failureMessage(templatesFailure.error)}`}</p>
            <button ref={templatesRetry} type="button" onClick={() => { retryAsked.current = true; read.readAgain(); }} {...holdProps(templatesFailure.held)}>
              Try again
            </button>
          </div>
        ) : null}
        {unsure ? (
          <div className="new-app-unsure">
            <p key={unsure.n} role="alert" className="form-alert">{APP_UNSURE}</p>
            <button type="button" onClick={readListAgain} {...holdProps(reading)}>Try again</button>
          </div>
        ) : null}
        {failure ? <p key={failure.n} role="alert" className="form-alert">{failure.message}</p> : null}
        <div className="actions">
          <button ref={createButton} type="submit" className="primary" {...holdProps(held)}>Create</button>
        </div>
        <p role="status" className="hint new-app-status">{sending ? MAKING_APP : ''}</p>
      </form>
      {leave.prompt}
    </section>
  );
}
