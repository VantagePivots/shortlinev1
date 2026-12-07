import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type UseQueryResult } from '@tanstack/react-query';
import type { AppDef, RunEntry, RunPage } from '@shortline/shared';
import { AUTOMATION_LIMITS, RESULT_NAMES } from '@shortline/shared/automations';
import { designsApp } from '../access';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { APPS_KEY } from '../apps/AppListPage';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { Page } from '../ui';
import { automationsKey, fetchAutomations, fetchRuns, runAgain, runsKey, type ResultFilter, type RunFilters } from './api';

/** The top of the run log. */
export const RUNS_AS = 'Automations act for the app, not for a person: role limits do not apply to what they change.';
export const NO_RUNS = 'No runs yet.';
export const NO_RUNS_MATCH = 'No runs match.';
/** The status line after `Run again` was taken. */
export const RUN_SET = 'It will run again shortly.';
/** Said before the failure when the runs shown are the ones read before. */
export const RUNS_STALE = "The run log couldn't be read again, so what is shown may be out of date.";
export const notRunAgain = (message: string) => `Not run again. ${message}`;
/** `Run again` was sent but its answer was lost, and the log that would say whether it was taken could not be read either. */
export const RUN_UNSURE = "The answer to Run again was lost and the run log couldn't be read again, so it isn't known yet whether this will run again. Check again to see.";

const LOADING = 'Loading runs...';
const ALL_AUTOMATIONS = 'All automations';
/** The automation the address names, before its name has been read. */
const CHOSEN_AUTOMATION = 'The automation chosen';
const RESULTS: readonly Exclude<ResultFilter, ''>[] = ['done', 'failed', 'stopped', 'waiting'];
const resultName = (result: Exclude<ResultFilter, ''>) => RESULT_NAMES[result === 'waiting' ? 'queued' : result];

type RunPages = InfiniteData<RunPage, string | undefined>;
const seg = encodeURIComponent;
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** An answer that is not the shape it should be is a failure like any other the server gave no words for. */
const garbled = () => new ApiFailure('invalid', UNEXPECTED, undefined, 200);

/** The filters of the address: an automation's id, and a result Shortline knows (anything else is none). */
function filtersOf(params: URLSearchParams): RunFilters {
  const result = params.get('result') ?? '';
  return { automation: params.get('automation') ?? '', result: (RESULTS as readonly string[]).includes(result) ? result as ResultFilter : '' };
}

function isRun(value: unknown): value is RunEntry {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<RunEntry>;
  return typeof r.id === 'string' && typeof r.automationId === 'string' && typeof r.automationName === 'string' && typeof r.tableId === 'string'
    && typeof r.status === 'string' && Object.hasOwn(RESULT_NAMES, r.status) && typeof r.at === 'string' && typeof r.when === 'string'
    && (r.record === null || (typeof r.record === 'object' && r.record !== undefined && typeof r.record.id === 'string'))
    && (r.note === null || typeof r.note === 'string') && Array.isArray(r.outcomes) && typeof r.canRunAgain === 'boolean';
}

/** A page of runs as read; one that is not a page of runs is a failure. */
async function readRuns(appId: string, filters: RunFilters, before?: string): Promise<RunPage> {
  const page = await fetchRuns(appId, filters, before);
  if (typeof page !== 'object' || page === null || !Array.isArray(page.runs) || !page.runs.every(isRun)
    || !(page.next === null || typeof page.next === 'string')) throw garbled();
  return page;
}

/**
 * The run as the log has it now, read from its automation's runs of every result, page by page until it is found; null
 * when the log no longer holds it.
 */
async function findRun(appId: string, run: RunEntry): Promise<RunEntry | null> {
  let before: string | undefined;
  for (let n = 0; n <= AUTOMATION_LIMITS.logRuns / AUTOMATION_LIMITS.logPage; n += 1) {
    const page = await readRuns(appId, { automation: run.automationId, result: '' }, before);
    const found = page.runs.find((r) => r.id === run.id);
    if (found) return found;
    if (page.next === null || page.next === before) return null;
    before = page.next;
  }
  return null;
}

/** Whether the server read `Run again` and turned it down: it was not taken, and its words say why. */
const refused = (err: unknown) => err instanceof ApiFailure && err.status >= 400 && err.status < 500;

/** `/apps/:appId/automations/runs`: the app's runs, newest first, 50 at a time, by automation and by result (`?automation=&result=`). */
export function RunLogPage(): ReactNode {
  const { appId = '' } = useParams();
  return <RunLogGate key={appId} appId={appId} />;
}

/** The run log for someone who may not design the app: as far as they are concerned there is no such page. */
function NoDesign() {
  return <NotFound what="page" backTo="/" backLabel="Back to your apps" />;
}

/** No run is asked for until the apps list says the reader designs the app. */
function RunLogGate({ appId }: { appId: string }) {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  if (!apps.data) return appsWaiting(apps);
  if (!designsApp(apps.data, appId)) return <NoDesign />;
  return <RunLog appId={appId} />;
}

/** What the page shows until the apps list has come: loading, not found, no access, or a failure to try again. */
function appsWaiting(apps: UseQueryResult<AppDef[]>): ReactNode {
  const code = codeOf(apps.error);
  if (code === 'not_found') return <NotFound what="app" backTo="/" backLabel="Back to your apps" />;
  if (code === 'forbidden') return <NoDesign />;
  // Still coming, or a session that ended (the sign-in dialog is over the page, and the read goes again once it closes).
  if (!apps.error || code === 'unauthenticated') return <p role="status" className="page">{LOADING}</p>;
  const fetching = apps.isFetching;
  return (
    <Page title="Run log">
      <p key={apps.errorUpdatedAt} role="alert" className="form-alert">{failureMessage(apps.error)}</p>
      <p role="status" className="hint">{fetching ? LOADING : ''}</p>
      <button type="button" className="tap" onClick={() => { if (!fetching) void apps.refetch(); }} {...holdProps(fetching)}>Try again</button>
    </Page>
  );
}

function RunLog({ appId }: { appId: string }) {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filters = filtersOf(params);
  const key = runsKey(appId, filters);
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
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  // The filters whose runs were last drawn: a later read that fails leaves those runs shown.
  const shownKey = useRef<readonly unknown[] | null>(null);
  if (runs.data && !runs.isPlaceholderData) shownKey.current = key;
  // A Run again on its way: every Run again button is held and a press sends nothing until it is answered.
  const sending = useRef(false);
  const [held, setHeld] = useState(false);
  // Its answer was lost and the log is being read to learn whether it was taken.
  const [checking, setChecking] = useState(false);
  const [runSet, setRunSet] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; n: number } | null>(null);
  // Where focus goes once the page is drawn: a run's article by its id, or the heading (null).
  const [focusOn, setFocusOn] = useState<{ id: string | null; n: number } | null>(null);
  // The first read's failure Try again is asking about again: a read with nothing yet to show clears its failure while it is
  // out, so this keeps it on screen, with its button held, until the read is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);

  useEffect(() => {
    if (!focusOn) return;
    const article = focusOn.id === null ? null : list.current?.querySelector<HTMLElement>(`[data-run="${CSS.escape(focusOn.id)}"] > article`);
    (article ?? heading.current)?.focus();
  }, [focusOn]);
  const focus = (id: string | null) => setFocusOn((last) => ({ id, n: (last?.n ?? 0) + 1 }));

  const data = runs.data ?? (runs.isError && shownKey.current ? queryClient.getQueryData<RunPages>(shownKey.current) : undefined);
  const shown = data?.pages.flatMap((p) => p.runs);
  const reading = runs.isFetching || checking;
  const rerunning = retrying !== null && runs.isFetching;
  const first = data ? null : runs.isError ? { error: runs.error, at: runs.errorUpdatedAt } : rerunning ? retrying : null;
  const firstFailure = first?.error ?? null;
  const firstCode = codeOf(firstFailure);
  if (firstCode === 'not_found') return <NotFound what="app" backTo="/" backLabel="Back to your apps" />;
  if (firstCode === 'forbidden') return <NoDesign />;

  function choose(next: RunFilters) {
    const query = new URLSearchParams();
    if (next.automation) query.set('automation', next.automation);
    if (next.result) query.set('result', next.result);
    setRunSet(false);
    setParams(query, { replace: true });
  }

  /** The newest page read afresh: the older pages read are dropped first, so only it is asked for. */
  function checkAgain() {
    if (runs.isFetching) return;
    setRunSet(false);
    queryClient.setQueryData<RunPages>(key, (d) => d && { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) });
    void runs.refetch();
  }

  /** The first read, again; once it works (and focus is still where the press left it) the heading takes focus. */
  function tryAgain() {
    if (runs.isFetching || !runs.isError) return;
    setRetrying({ error: runs.error, at: runs.errorUpdatedAt });
    void runs.refetch().then((result) => {
      setRetrying(null);
      const active = document.activeElement;
      if (result.isSuccess && (active === null || active === document.body || active === retryButton.current)) focus(null);
    });
  }

  /** The next page under the runs shown; focus goes to the first run it adds (the button may be gone). */
  function older() {
    if (runs.isFetching || !runs.hasNextPage) return;
    setRunSet(false);
    void runs.fetchNextPage().then((result) => {
      if (result.isError || !result.data) return;
      focus(result.data.pages.at(-1)?.runs[0]?.id ?? null);
    });
  }

  /** Draws `run` in the place of the run with its id, wherever the app's runs are held. */
  function draw(run: RunEntry) {
    queryClient.setQueriesData<RunPages>({ queryKey: runsKey(appId, filters).slice(0, 2) }, (d) => d && {
      ...d, pages: d.pages.map((p) => ({ ...p, runs: p.runs.map((r) => (r.id === run.id ? run : r)) })),
    });
  }

  /**
   * Sends Run again once. Taken: the run is drawn from the answer, focus goes to it and the status line says so. Turned
   * down: a fresh alert in the server's words. An answer lost or not understood: the log is read again to say which.
   */
  async function again(run: RunEntry) {
    if (sending.current) return;
    sending.current = true;
    setHeld(true);
    setRunSet(false);
    const say = (message: string) => setRefusal((last) => ({ message, n: (last?.n ?? 0) + 1 }));
    try {
      let taken: RunEntry | null = null;
      let failure: unknown = null;
      try {
        const answer = await runAgain(run.id);
        if (isRun(answer) && answer.id === run.id) taken = answer;
        else failure = garbled();
      } catch (err) {
        failure = err;
      }
      if (!taken && refused(failure)) {
        say(notRunAgain(failureMessage(failure)));
        return;
      }
      if (!taken) {
        setChecking(true);
        let now: RunEntry | null;
        try {
          now = await findRun(appId, run);
        } catch {
          say(RUN_UNSURE);
          return;
        } finally {
          setChecking(false);
        }
        if (!now || now.status === 'failed') {
          say(notRunAgain(failureMessage(failure)));
          return;
        }
        taken = now;
      }
      draw(taken);
      setRefusal(null);
      setRunSet(true);
      focus(taken.id);
    } finally {
      sending.current = false;
      setHeld(false);
    }
  }

  // The automations to choose from: every one as read, and always the one the address names (by its runs' name until the
  // list has come, or when the list cannot be read or no longer holds it).
  const choices = (names.data ?? []).map((a) => ({ id: a.id, name: a.name }));
  if (filters.automation && !choices.some((a) => a.id === filters.automation)) {
    const named = shown?.find((r) => r.automationId === filters.automation)?.automationName;
    choices.push({ id: filters.automation, name: named ?? CHOSEN_AUTOMATION });
  }
  const filtered = filters.automation !== '' || filters.result !== '';
  const unauthenticated = firstCode === 'unauthenticated';

  return (
    <section className="page run-log">
      <Link className="back" to={`/apps/${seg(appId)}`}>Back to the app</Link>
      <h1 ref={heading} tabIndex={-1}>Run log</h1>
      {first && !unauthenticated ? <p key={first.at} role="alert" className="form-alert">{failureMessage(first.error)}</p> : null}
      {data && runs.isError ? <p key={runs.errorUpdatedAt} role="alert" className="form-alert">{`${RUNS_STALE} ${failureMessage(runs.error)}`}</p> : null}
      {refusal ? <p key={refusal.n} role="alert" className="form-alert">{refusal.message}</p> : null}
      <p className="hint">{RUNS_AS}</p>
      <div className="run-filters">
        <div className="field">
          <label htmlFor={automationId}>Automation</label>
          <select id={automationId} value={filters.automation} onChange={(e) => choose({ ...filters, automation: e.target.value })}>
            <option value="">{ALL_AUTOMATIONS}</option>
            {choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={resultId}>Result</label>
          <select id={resultId} value={filters.result} onChange={(e) => choose({ ...filters, result: e.target.value as ResultFilter })}>
            <option value="">Every result</option>
            {RESULTS.map((r) => <option key={r} value={r}>{resultName(r)}</option>)}
          </select>
        </div>
      </div>
      {firstFailure ? null : <button type="button" className="tap" onClick={checkAgain} {...holdProps(runs.isFetching)}>Check again</button>}
      <p role="status" className="hint run-log-status">{reading || unauthenticated ? LOADING : runSet ? RUN_SET : ''}</p>
      {firstFailure && !unauthenticated ? (
        <button ref={retryButton} type="button" className="tap" onClick={tryAgain} {...holdProps(rerunning)}>Try again</button>
      ) : null}
      {shown && shown.length === 0 ? <p className="hint">{filtered ? NO_RUNS_MATCH : NO_RUNS}</p> : null}
      {shown && shown.length > 0 ? (
        <ol ref={list} className="runs">
          {shown.map((run) => (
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
