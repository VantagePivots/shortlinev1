import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type { AppDef, RunEntry, RunPage } from '@tabulary/shared';
import { RESULT_NAMES } from '@tabulary/shared/automations';
import { designsApp } from '../access';
import { designsWhenOpen } from '../designGate';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { APPS_KEY } from '../apps/AppListPage';
import { buildPath } from '../apps/buildPath';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { Page } from '../ui';
import { automationsKey, fetchAutomations, fetchRuns, runAgain, runsKey, type ResultFilter, type RunFilters } from './api';

/** The top of the run log. */
export const RUNS_AS = "An automation acts as the app, not as a person, so it can read and change records that a person's role could not.";
export const NO_RUNS = 'No runs yet.';
export const NO_RUNS_MATCH = 'No runs match.';
/** The status line after `Run again` was taken. */
export const RUN_SET = 'It will run again shortly.';
/** The status line when the run had already been run again (by this press or another) and has a result since. */
export const RUN_AGAIN_ALREADY = 'This run was already run again. What is shown is its latest result.';
/** Said before the failure when the runs shown are the ones read before. */
export const RUNS_STALE = "The run log couldn't be read again, so what is shown may be out of date.";
export const notRunAgain = (message: string) => `Not run again. ${message}`;
/** `Run again` was sent but no answer came, and the run could not be read to learn whether it was taken. */
export const RUN_UNSURE = "Tabulary didn't answer, so it isn't known whether this will run again. Check again to see.";
/** `Run again` was answered (a refusal that the run is not failed, a failure, an answer that is not a run), and the run could not be read to learn what came of it. */
export const RUN_UNKNOWN = "It isn't known whether this will run again. Check again to see.";
/** `Run again` of a run that is no longer there. */
export const RUN_GONE = 'This run or its automation has been deleted.';
/** The status line after `Older runs` found none. */
export const NO_OLDER_RUNS = 'There are no older runs.';
/** The `Automation` select's name for the automation the address names, before the automations have been read. */
export const THIS_AUTOMATION = 'This automation';
/** The same, once the automations have been read and it is not among them. */
export const AUTOMATION_GONE = 'An automation no longer in this app';
/** Under the `Automation` select when the automation the address names is no longer in the app. */
export const CHOOSE_ANOTHER = 'Choose another automation, or All automations.';

const LOADING = 'Loading runs...';
const ALL_AUTOMATIONS = 'All automations';
const RESULTS: readonly Exclude<ResultFilter, ''>[] = ['done', 'failed', 'stopped', 'waiting'];
const resultName = (result: Exclude<ResultFilter, ''>) => RESULT_NAMES[result === 'waiting' ? 'queued' : result];

type RunPages = InfiniteData<RunPage, string | undefined>;
type Failure = { error: Error; at: number };
const seg = encodeURIComponent;
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** An answer that is not the shape it should be is a failure like any other the server gave no words for. */
const garbled = () => new ApiFailure('invalid', UNEXPECTED, undefined, 200);

/** The filters of the address: an automation's id, and a result Tabulary knows (anything else is none). */
function filtersOf(params: URLSearchParams): RunFilters {
  const result = params.get('result') ?? '';
  return { automation: params.get('automation') ?? '', result: (RESULTS as readonly string[]).includes(result) ? result as ResultFilter : '' };
}
function paramsOf(filters: RunFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.automation) query.set('automation', filters.automation);
  if (filters.result) query.set('result', filters.result);
  return query;
}
const sameFilters = (a: RunFilters, b: RunFilters) => a.automation === b.automation && a.result === b.result;

function isRun(value: unknown): value is RunEntry {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<RunEntry>;
  return typeof r.id === 'string' && typeof r.automationId === 'string' && typeof r.automationName === 'string' && typeof r.tableId === 'string'
    && typeof r.status === 'string' && Object.hasOwn(RESULT_NAMES, r.status) && typeof r.at === 'string' && typeof r.when === 'string'
    && (r.record === null || (typeof r.record === 'object' && r.record !== undefined && typeof r.record.id === 'string'))
    && (r.note === null || typeof r.note === 'string') && Array.isArray(r.outcomes) && typeof r.canRunAgain === 'boolean'
    && typeof r.attempt === 'number';
}

/** A page of runs as read; one that is not a page of runs is a failure. */
async function readRuns(appId: string, filters: RunFilters, before?: string): Promise<RunPage> {
  const page = await fetchRuns(appId, filters, before);
  if (typeof page !== 'object' || page === null || !Array.isArray(page.runs) || !page.runs.every(isRun)
    || !(page.next === null || typeof page.next === 'string')) throw garbled();
  return page;
}

/** One run as the log has it now. */
async function readRun(runId: string): Promise<RunEntry> {
  const run = await api<unknown>('GET', `/api/automation-runs/${seg(runId)}`);
  if (!isRun(run) || run.id !== runId) throw garbled();
  return run;
}

/** The server read the request and said, in its own words, why it did not take it. */
const statedRefusal = (err: unknown) => err instanceof ApiFailure && err.fromServer && err.status >= 400 && err.status < 500;
const waitingToRun = (run: RunEntry) => run.status === 'queued' || run.status === 'running';
/** No answer came from Tabulary: the connection was lost, or a gateway in between said it had none. */
const noAnswer = (err: unknown) => !(err instanceof ApiFailure) || err.status === 0 || (!err.fromServer && (err.status === 502 || err.status === 504));

/** `/apps/:appId/automations/runs`: the app's runs, newest first, 50 at a time, by automation and by result (`?automation=&result=`). */
export function RunLogPage(): ReactNode {
  const { appId = '' } = useParams();
  return <RunLogGate key={appId} appId={appId} />;
}

/** The run log for someone who may not design the app: as far as they are concerned there is no such page. */
function NoDesign({ takeFocus = false }: { takeFocus?: boolean }) {
  return <NotFound what="page" backTo="/apps" backLabel="Back to your apps" takeFocus={takeFocus} />;
}

/**
 * No run is asked for until the apps list says the reader designs the app. A list that cannot be read is said with `Try
 * again`, which stays (held, keeping focus) with its failure while it is out; whatever page it leads to takes focus.
 */
function RunLogGate({ appId }: { appId: string }) {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  // A read with nothing yet to show clears its failure while it is out, so the failure Try again asks about is kept here.
  const [retrying, setRetrying] = useState<Failure | null>(null);
  const [retried, setRetried] = useState(false);
  const rerunning = retrying !== null && apps.isFetching;
  if (apps.data) {
    // A paused account's log is still read: the stopped runs say why, and Run again is not offered.
    const app = apps.data.find((a) => a.id === appId);
    if (!designsApp(apps.data, appId) && !(app && designsWhenOpen(app))) return <NoDesign takeFocus={retried} />;
    return <RunLog appId={appId} focusHeading={retried} />;
  }
  const failure = apps.isError ? { error: apps.error, at: apps.errorUpdatedAt } : rerunning ? retrying : null;
  const code = codeOf(failure?.error);
  if (code === 'not_found') return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" takeFocus={retried} />;
  if (code === 'forbidden') return <NoDesign takeFocus={retried} />;
  // Still coming, or a session that ended (the sign-in dialog is over the page, and the read goes again once it closes).
  if (!failure || code === 'unauthenticated') return <p role="status" className="page">{LOADING}</p>;
  function tryAgain() {
    if (rerunning || !apps.isError) return;
    setRetrying({ error: apps.error, at: apps.errorUpdatedAt });
    setRetried(true);
    void apps.refetch().finally(() => setRetrying(null));
  }
  return (
    <Page title="Run log">
      <p key={failure.at} role="alert" className="form-alert">{failureMessage(failure.error)}</p>
      <p role="status" className="hint">{rerunning ? LOADING : ''}</p>
      <button type="button" className="tap" onClick={tryAgain} {...holdProps(rerunning)}>Try again</button>
    </Page>
  );
}

/** What the status line says, besides `Loading runs...` while a read is out. */
type Said = 'set' | 'already' | 'noOlder' | 'filter' | null;

function RunLog({ appId, focusHeading }: { appId: string; focusHeading: boolean }) {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filters = filtersOf(params);
  const key = runsKey(appId, filters);
  const appRuns = key.slice(0, 2);
  const runs = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => readRuns(appId, filters, pageParam),
    getNextPageParam: (last) => last.next ?? undefined,
    // A filter changed: the runs shown stay until the new ones come.
    placeholderData: keepPreviousData,
  });
  const names = useQuery({ queryKey: automationsKey(appId), queryFn: () => fetchAutomations(appId) });
  const automationId = useId();
  const resultId = useId();
  const goneHintId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  // Set while the first read's Try again has focus; cleared only when focus moves to something else, so a Try again taken
  // away under focus leaves it set.
  const retryFocused = useRef(false);
  const automationSelect = useRef<HTMLSelectElement>(null);
  // The filters whose runs were last drawn: a later read that fails leaves those runs shown, and its filters chosen.
  const shown = useRef<{ key: readonly unknown[]; filters: RunFilters } | null>(null);
  if (runs.data && !runs.isPlaceholderData) shown.current = { key, filters };
  // A Run again on its way: every Run again button is held and a press sends nothing until it is answered.
  const sending = useRef(false);
  const [held, setHeld] = useState(false);
  // Its answer did not settle it, and the run is being read to learn whether it was taken.
  const [checking, setChecking] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const [refusal, setRefusal] = useState<{ message: string; n: number } | null>(null);
  // A filter whose read failed: the filters went back to the runs drawn, and this says so over them.
  const [filterFailure, setFilterFailure] = useState<Failure | null>(null);
  // Where focus goes once the page is drawn: a run's article by its id, or the heading (null). `ifGone`: only to the
  // heading, and only when the run's article is no longer drawn.
  const [focusOn, setFocusOn] = useState<{ id: string | null; ifGone: boolean; n: number } | null>(null);
  // The first read's failure Try again is asking about again: a read with nothing yet to show clears its failure while it is
  // out, so this keeps it on screen, with its button held, until the read is answered.
  const [retrying, setRetrying] = useState<Failure | null>(null);
  const [retried, setRetried] = useState(false);

  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, []); // once, as the page is drawn
  useEffect(() => {
    if (!focusOn) return;
    const article = focusOn.id === null ? null : list.current?.querySelector<HTMLElement>(`[data-run="${CSS.escape(focusOn.id)}"] > article`);
    if (focusOn.ifGone) {
      if (!article) heading.current?.focus();
      return;
    }
    (article ?? heading.current)?.focus();
  }, [focusOn]);
  const focus = (id: string | null, ifGone = false) => setFocusOn((last) => ({ id, ifGone, n: (last?.n ?? 0) + 1 }));

  // A filter whose first read failed goes back to the filters whose runs are drawn; the failure is said over them.
  useEffect(() => {
    const back = shown.current;
    if (!runs.isError || runs.data || !back || sameFilters(back.filters, filters)) return;
    setFilterFailure({ error: runs.error, at: runs.errorUpdatedAt });
    setParams(paramsOf(back.filters), { replace: true });
  }, [runs.isError, runs.data, runs.errorUpdatedAt]);

  const automationGone = names.data !== undefined && filters.automation !== '' && !names.data.some((a) => a.id === filters.automation);
  // The first read's Try again is taken away once the automation the address names is known to be gone: focus on it goes to
  // the Automation select, where another can be chosen.
  useEffect(() => {
    if (!automationGone || !retryFocused.current) return;
    retryFocused.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) automationSelect.current?.focus();
  }, [automationGone]);

  const data = runs.data ?? (runs.isError && shown.current ? queryClient.getQueryData<RunPages>(shown.current.key) : undefined);
  const drawn = data?.pages.flatMap((p) => p.runs);
  const reading = runs.isFetching || checking;
  const rerunning = retrying !== null && runs.isFetching;
  const first = data ? null : runs.isError ? { error: runs.error, at: runs.errorUpdatedAt } : rerunning ? retrying : null;
  const firstCode = codeOf(first?.error);
  if (firstCode === 'not_found') return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" takeFocus={retried} />;
  if (firstCode === 'forbidden') return <NoDesign takeFocus={retried} />;

  /** The person starts a new read: what was said about the last one goes. */
  function starting(next: Said = null) {
    setRefusal(null);
    setFilterFailure(null);
    setSaid(next);
  }

  function choose(next: RunFilters) {
    starting('filter');
    setParams(paramsOf(next), { replace: true });
  }

  /** The newest page read afresh: the older pages read are dropped first, so only it is asked for. */
  function checkAgain() {
    if (runs.isFetching) return;
    starting();
    queryClient.setQueryData<RunPages>(key, (d) => d && { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) });
    void runs.refetch();
  }

  /** The first read, again; once it works (and focus is still where the press left it) the heading takes focus. */
  function tryAgain() {
    if (runs.isFetching || !runs.isError) return;
    setRetrying({ error: runs.error, at: runs.errorUpdatedAt });
    setRetried(true);
    void runs.refetch().then((result) => {
      setRetrying(null);
      const active = document.activeElement;
      if (result.isSuccess && (active === null || active === document.body || active === retryButton.current)) focus(null);
    });
  }

  /** The next page under the runs shown; focus goes to the first run it adds, or to the last run when it adds none. */
  function older() {
    if (runs.isFetching || !runs.hasNextPage) return;
    starting();
    void runs.fetchNextPage().then((result) => {
      if (result.isError || !result.data) return;
      const added = result.data.pages.at(-1)?.runs ?? [];
      if (added.length > 0) {
        focus(added[0]!.id);
        return;
      }
      setSaid('noOlder');
      focus(result.data.pages.flatMap((p) => p.runs).at(-1)?.id ?? null);
    });
  }

  /** Draws `run` in the place of the run with its id, wherever the app's runs are held. */
  function draw(run: RunEntry) {
    queryClient.setQueriesData<RunPages>({ queryKey: appRuns }, (d) => d && {
      ...d, pages: d.pages.map((p) => ({ ...p, runs: p.runs.map((r) => (r.id === run.id ? run : r)) })),
    });
  }

  /**
   * Sends Run again once. Taken (the answer is this run at a later attempt, which only this press can have queued, whatever
   * the run has done since): the run is drawn from the answer and the status line says so. Refused in the server's own
   * words: a fresh alert. Any other answer, or the refusal that it was not failed: the run is read and drawn as it is now,
   * and what is said is judged from its attempt against the one shown when it was pressed. Gone: said, and the log read again.
   */
  async function again(run: RunEntry) {
    if (sending.current) return;
    sending.current = true;
    setHeld(true);
    // Not a read of the log: what was said about the last read stays.
    setRefusal(null);
    setSaid(null);
    const alert = (message: string) => setRefusal((last) => ({ message, n: (last?.n ?? 0) + 1 }));
    const gone = async () => {
      alert(RUN_GONE);
      await queryClient.invalidateQueries({ queryKey: appRuns });
      focus(run.id, true);
    };
    try {
      let failure: unknown = null;
      try {
        const answer = await runAgain(run.id);
        // This run at a later attempt was queued by this press; one no longer failed is judged as a run read back is.
        if (isRun(answer) && answer.id === run.id && (answer.attempt > run.attempt || answer.status !== 'failed')) {
          draw(answer);
          setSaid(answer.attempt > run.attempt || waitingToRun(answer) ? 'set' : 'already');
          focus(answer.id);
          return;
        }
        failure = garbled();
      } catch (err) {
        failure = err;
      }
      const stated = statedRefusal(failure);
      if (stated && codeOf(failure) === 'not_found') return await gone();
      if (stated && codeOf(failure) !== 'conflict') {
        alert(notRunAgain(failureMessage(failure)));
        return;
      }
      setChecking(true);
      let now: RunEntry;
      try {
        now = await readRun(run.id);
      } catch (err) {
        if (statedRefusal(err) && codeOf(err) === 'not_found') return await gone();
        // When the server answered, only what came of it is not known.
        alert(noAnswer(failure) ? RUN_UNSURE : RUN_UNKNOWN);
        return;
      } finally {
        setChecking(false);
      }
      draw(now);
      if (now.attempt > run.attempt || now.status !== 'failed') {
        setSaid(waitingToRun(now) ? 'set' : 'already');
        focus(now.id);
        return;
      }
      // The same attempt, still failed: the server's refusal in its words, or the lost answer's own message.
      alert(notRunAgain(failureMessage(failure)));
      if (!now.canRunAgain) focus(now.id);
    } finally {
      sending.current = false;
      setHeld(false);
    }
  }

  // The automations to choose from: every one as read, and always the one the address names: by its runs' name until the
  // automations have been read, and said to be gone once they have been and do not hold it.
  const choices = (names.data ?? []).map((a) => ({ id: a.id, name: a.name }));
  if (filters.automation && !choices.some((a) => a.id === filters.automation)) {
    const named = drawn?.find((r) => r.automationId === filters.automation)?.automationName;
    choices.push({ id: filters.automation, name: automationGone ? AUTOMATION_GONE : named ?? THIS_AUTOMATION });
  }
  const filtered = filters.automation !== '' || filters.result !== '';
  const unauthenticated = firstCode === 'unauthenticated';
  // A later read that failed, said over the runs still drawn: the newest of a filter's and the list's own.
  const listFailure = data && runs.isError ? { error: runs.error, at: runs.errorUpdatedAt } : null;
  const stale = [filterFailure, listFailure].filter((f): f is Failure => f !== null).sort((a, b) => b.at - a.at)[0] ?? null;
  const saidText = said === 'set' ? RUN_SET : said === 'already' ? RUN_AGAIN_ALREADY : said === 'noOlder' ? NO_OLDER_RUNS
    : said === 'filter' && drawn?.length === 0 ? (filtered ? NO_RUNS_MATCH : NO_RUNS) : '';
  const statusText = reading || unauthenticated ? LOADING : saidText;
  const emptyText = filtered ? NO_RUNS_MATCH : NO_RUNS;

  return (
    <section className="page run-log">
      <Link className="back" to={buildPath(appId)}>Back to Build</Link>
      <h1 ref={heading} tabIndex={-1}>Run log</h1>
      {first && !unauthenticated ? <p key={first.at} role="alert" className="form-alert">{failureMessage(first.error)}</p> : null}
      {stale ? <p key={stale.at} role="alert" className="form-alert">{`${RUNS_STALE} ${failureMessage(stale.error)}`}</p> : null}
      {refusal ? <p key={refusal.n} role="alert" className="form-alert">{refusal.message}</p> : null}
      <p className="hint">{RUNS_AS}</p>
      <div className="run-filters">
        <div className="field">
          <label htmlFor={automationId}>Automation</label>
          <select ref={automationSelect} id={automationId} value={filters.automation} aria-describedby={automationGone ? goneHintId : undefined}
            onChange={(e) => choose({ ...filters, automation: e.target.value })}>
            <option value="">{ALL_AUTOMATIONS}</option>
            {choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {automationGone ? <p id={goneHintId} className="hint run-filter-hint">{CHOOSE_ANOTHER}</p> : null}
        </div>
        <div className="field">
          <label htmlFor={resultId}>Result</label>
          <select id={resultId} value={filters.result} onChange={(e) => choose({ ...filters, result: e.target.value as ResultFilter })}>
            <option value="">Every result</option>
            {RESULTS.map((r) => <option key={r} value={r}>{resultName(r)}</option>)}
          </select>
        </div>
      </div>
      {first ? null : <button type="button" className="tap" onClick={checkAgain} {...holdProps(runs.isFetching)}>Check again</button>}
      <p role="status" className="hint run-log-status">{statusText}</p>
      {/* Reading the same filters again cannot help when the automation they name is gone. */}
      {first && !unauthenticated && !automationGone ? (
        <button ref={retryButton} type="button" className="tap" onClick={tryAgain} {...holdProps(rerunning)}
          onFocus={() => { retryFocused.current = true; }}
          onBlur={(e) => { if (e.relatedTarget instanceof Node) retryFocused.current = false; }}>Try again</button>
      ) : null}
      {/* Not said twice: after a filter change the status line says it. */}
      {drawn && drawn.length === 0 && statusText !== emptyText ? <p className="hint">{emptyText}</p> : null}
      {drawn && drawn.length > 0 ? (
        <ol ref={list} className="runs">
          {drawn.map((run) => (
            <li key={run.id} data-run={run.id}>
              <RunCard run={run} held={held} onRunAgain={() => void again(run)} />
            </li>
          ))}
        </ol>
      ) : null}
      {runs.data && runs.hasNextPage ? <button type="button" className="tap" onClick={older} {...holdProps(runs.isFetching)}>Older runs</button> : null}
    </section>
  );
}

/** One run: its automation, when, its result, its record, its note and what each action did; `Run again` when it may be. */
function RunCard({ run, held, onRunAgain }: { run: RunEntry; held: boolean; onRunAgain(): void }) {
  return (
    <article tabIndex={-1} className="run-card" aria-label={`${run.automationName}, ${run.when}`}>
      <h2>{run.automationName}</h2>
      <p className="run-when">
        <time dateTime={run.at}>{run.when}</time>{' '}
        <span className="run-status" data-status={run.status}>{RESULT_NAMES[run.status]}</span>
      </p>
      {run.record && run.record.label !== null ? (
        <Link className="record-link" to={`/tables/${seg(run.tableId)}/records/${seg(run.record.id)}`}>{`Open ${run.record.label}`}</Link>
      ) : null}
      {run.record && run.record.label === null ? <p className="run-record">{`Record ${run.record.id}, which is no longer there or is not yours to see`}</p> : null}
      {run.note !== null ? <p className="run-note">{run.note}</p> : null}
      {run.outcomes.length > 0 ? (
        <ul className="run-outcomes">
          {run.outcomes.map((o, n) => <li key={`${o.actionId}-${n}`} data-status={o.status}>{`${o.status === 'done' ? 'Done' : 'Failed'}: ${o.text}`}</li>)}
        </ul>
      ) : null}
      {run.canRunAgain ? <button type="button" onClick={onRunAgain} {...holdProps(held)}>Run again</button> : null}
    </article>
  );
}
