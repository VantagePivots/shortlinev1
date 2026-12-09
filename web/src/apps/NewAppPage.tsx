import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { TEMPLATE_MESSAGES, type TemplateId, type TemplateSummary } from '@shortline/shared/templates';
import { api, ApiFailure, refusedByServer, UNEXPECTED } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { usePausedWords } from '../account/api';
import { useReadAgain } from '../reading';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { TextField } from '../ui';
import { APPS_KEY } from './AppListPage';
import { createApp, fetchTemplates, MADE_APP, templatesKey } from './templatesApi';

export const START_EMPTY_ABOUT = 'No tables yet. You add your own.';
export const MAKING_APP = 'Making your app...';
/** Under Create while it is held because a lost answer is not settled: the apps list must say whether the app was made. */
export const CREATE_WAITS = 'Create waits until it is known whether the app was made.';
export const OWNER_ONLY = 'Only the account owner can create apps';
export const LOADING_TEMPLATES = 'Loading templates...';
/** Said when the answer to Create was lost and the apps list, which would say whether the app was made, cannot be read. */
export const APP_UNSURE = "The answer to Create didn't arrive, so it isn't known yet whether the app was made. Press Try again to find out.";
/** Said before why, when nothing was made for certain: the server refused, or Create sent nothing. */
export const APP_NOT_MADE = 'The app was not made.';
/** Said when the answer to Create was lost and the apps list, read again, does not hold the app (yet). */
export const APP_NOT_THERE_YET = "The answer to Create didn't arrive, and the app is not in your apps yet. Try again.";

const fetchApps = () => api<AppDef[]>('GET', '/api/apps');
/** Two app names are one name to the server when they match trimmed and in any case. */
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What one press of Create sent, and the ids of the apps the list held when read just before it. */
interface Sent { name: string; template: TemplateId | null; before: ReadonlySet<string> }

/** The new-app page (`/apps/new`): the app's name, and whether it starts empty or from a template. Only the owner makes apps. */
export function NewAppPage() {
  const { me } = useAuth();
  if (me?.isOwner !== true) {
    return (
      <section className="page new-app">
        <Link className="back" to="/apps">Back to your apps</Link>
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
  | { kind: 'field'; message: string; n: number }
  | { kind: 'failed'; message: string; n: number }
  | { kind: 'unsure'; sent: Sent; err: unknown; n: number };

/** The new-app page of a paused account: why no app can be made, in place of the form; its heading takes focus. */
function CantMake({ words }: { words: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="page new-app">
      <Link className="back" to="/apps">Back to your apps</Link>
      <h1 ref={heading} tabIndex={-1}>New app</h1>
      <p className="limit-words">{words}</p>
    </section>
  );
}

function NewAppForm() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const group = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const templatesRetry = useRef<HTMLButtonElement>(null);
  const paused = usePausedWords();
  const templates = useQuery({ queryKey: templatesKey, queryFn: fetchTemplates, staleTime: Infinity });
  const read = useReadAgain(templates);
  const [name, setName] = useState('');
  // The name the page itself last put in the box, and the template it came from: another template may replace it, a typed
  // one never; and while the box holds it for that template there is nothing typed to lose by leaving.
  const [offered, setOffered] = useState<{ id: TemplateId; name: string } | null>(null);
  const [choice, setChoice] = useState<TemplateId | null>(null);
  const said = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  // For each name (as the server compares names) whose Create's answer was lost and not settled as made: the ids the list
  // held before that first press. A later press refused because the name is taken then finds the app that press made.
  const lost = useRef(new Map<string, ReadonlySet<string>>());
  const leave = useLeaveGuard(name !== '' && !(offered !== null && offered.id === choice && offered.name === name));
  // A Create that is answered after the person has left the page (they were asked first) lands nowhere.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const next = () => {
    said.current += 1;
    return said.current;
  };
  const nameKey = (n: string) => n.trim().toLowerCase();

  async function arrive(id: string, listRead: boolean): Promise<Outcome> {
    leave.allowLeave();
    // The app page decides what the reader may do from the list, so it should hold the new app when the page is drawn.
    if (!listRead) await freshList().catch(() => undefined);
    if (here.current) navigate(`/apps/${encodeURIComponent(id)}`, { state: MADE_APP });
    return { kind: 'made' };
  }

  /** The apps list, read afresh (a read already out is dropped, as it may have started before the app was made). */
  async function freshList(): Promise<AppDef[]> {
    await queryClient.cancelQueries({ queryKey: APPS_KEY });
    return queryClient.fetchQuery({ queryKey: APPS_KEY, queryFn: fetchApps, staleTime: 0 });
  }

  /**
   * The app of `name` in a fresh list that one of `befores` did not hold: null when there is none, 'unknown' when the list
   * cannot be read.
   */
  async function newAppNamed(name: string, befores: readonly ReadonlySet<string>[]): Promise<AppDef | null | 'unknown'> {
    try {
      return (await freshList()).find((a) => sameName(a.name, name) && befores.some((before) => !before.has(a.id))) ?? null;
    } catch {
      return 'unknown';
    }
  }

  /** Settles a Create whose answer was lost: lands on the app it made, says it is not there yet, or says it cannot yet tell. */
  async function settle(sent: Sent, err: unknown): Promise<Outcome> {
    // An earlier press of the name whose answer was also lost may be the one that made it, after this press's list was read.
    const first = lost.current.get(nameKey(sent.name));
    const made = await newAppNamed(sent.name, first ? [sent.before, first] : [sent.before]);
    if (made && made !== 'unknown') return arrive(made.id, true);
    if (!first) lost.current.set(nameKey(sent.name), sent.before);
    if (made === 'unknown') return { kind: 'unsure', sent, err, n: next() };
    return { kind: 'failed', message: APP_NOT_THERE_YET, n: next() };
  }

  /**
   * Reads the apps list, then sends Create once, and says what came of it; never throws. Nothing is sent when the list
   * cannot be read, so the outcome of a press is never unknown for want of knowing what was there before it.
   */
  async function send(input: { name: string; template: TemplateId | null }): Promise<Outcome> {
    let list: AppDef[];
    try {
      list = await freshList();
    } catch (err) {
      if (isSessionEnded(err)) return { kind: 'quiet' };
      return { kind: 'failed', message: `${APP_NOT_MADE} ${failureMessage(err)}`, n: next() };
    }
    const sent: Sent = { ...input, before: new Set(list.map((a) => a.id)) };
    try {
      const answer = await createApp(sent.name, sent.template);
      // A success whose body is not an app is not the server's answer (a network's page, say): what it did is not known.
      if (typeof answer?.id !== 'string' || answer.id === '') throw new ApiFailure('invalid', UNEXPECTED, undefined, 200);
      return await arrive(answer.id, false);
    } catch (err) {
      // Refused before anything was made: the sign-in dialog says so, and Create goes again after.
      if (isSessionEnded(err)) return { kind: 'quiet' };
      if (!refusedByServer(err)) return settle(sent, err);
      // The name is taken: by the app an earlier press made when its answer was lost, if the list now holds an app of the
      // name that was not there before that press.
      const lostBefore = err.code === 'conflict' ? lost.current.get(nameKey(sent.name)) : undefined;
      if (lostBefore) {
        const made = await newAppNamed(sent.name, [lostBefore]);
        if (made && made !== 'unknown') return arrive(made.id, true);
      }
      // A taken name is about the name box, so it shows there even though the server sends no field key for it.
      const forName = err.fields?.name ?? (err.code === 'conflict' ? err.message : undefined);
      if (forName) return { kind: 'field', message: forName, n: next() };
      const others = Object.entries(err.fields ?? {}).filter(([key]) => key !== 'name').map(([, message]) => message);
      return { kind: 'failed', message: `${APP_NOT_MADE} ${others.length > 0 ? others.join(' ') : failureMessage(err)}`, n: next() };
    }
  }

  // Set in the moment Create is pressed, before the mutation's own state reaches the page (a task later), so a second press
  // in that moment sends nothing; let go once the press's outcome is known. While it is unsure Create stays held anyway.
  const pressed = useRef(false);
  const known = (outcome: Outcome) => {
    if (outcome.kind !== 'unsure') pressed.current = false;
    return outcome;
  };
  const create = useMutation({ mutationFn: async (input: { name: string; template: TemplateId | null }) => known(await send(input)) });
  // Try again after a lost answer that the list could not settle: it reads the list again, and never sends the app again.
  const recheck = useMutation({ mutationFn: async (unsure: { sent: Sent; err: unknown }) => known(await settle(unsure.sent, unsure.err)) });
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

  // A refused name: focus goes to the name box, whose description is the message, so it is read out. Any other end that
  // leaves focus nowhere (Try again gone with the doubt) puts it on Create.
  useEffect(() => {
    if (outcome?.kind === 'field') {
      form.current?.querySelector<HTMLInputElement>('.field input')?.focus();
    } else if (outcome?.kind === 'failed') {
      const active = document.activeElement;
      if (active === null || active === document.body || !active.isConnected) createButton.current?.focus();
    }
  }, [outcome]);

  function choose(template: TemplateSummary) {
    setChoice(template.id);
    if (name === '' || name === offered?.name) {
      setName(template.appName);
      setOffered({ id: template.id, name: template.appName });
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    // One press at a time: `pressed` covers the moment after a press, the hold (`holdProps` on the button) what follows.
    if (pressed.current || held) return;
    pressed.current = true;
    create.mutate({ name, template: choice });
  }

  function readListAgain() {
    if (!unsure || reading) return;
    recheck.mutate(unsure);
  }

  const templatesFailure = read.failure;
  // A paused account makes no app: the page says so in place of the form. A form that has been started stays (its refusal
  // says why), so that nothing typed is lost when the standing is read late.
  if (paused !== null && name === '' && choice === null && outcome === undefined) return <CantMake words={paused} />;
  return (
    <section className="page new-app">
      <Link className="back" to="/apps">Back to your apps</Link>
      <h1 ref={heading} tabIndex={-1}>New app</h1>
      <form ref={form} onSubmit={submit} noValidate>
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
        <p role="status" className="hint new-app-status">{sending ? MAKING_APP : unsure !== null ? CREATE_WAITS : ''}</p>
      </form>
      {leave.prompt}
    </section>
  );
}
