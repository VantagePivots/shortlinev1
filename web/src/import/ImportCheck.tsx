import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useIsMutating, useMutation, useMutationState, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { buildPath } from '../apps/buildPath';
import {
  automationsText, checkedText, firstProblemsText, IMPORT_LIMITS, IMPORT_MESSAGES, importButtonText, linesText, problemText, roundedText, type ImportView,
} from '@tabulary/shared/import';
import { importRoomText } from '@tabulary/shared/billing';
import { ApiFailure, refusedByServer } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { useFileDownload } from '../files/useFileDownload';
import { holdProps } from '../tables/hold';
import { failureMessage, mayGoThroughAgain } from '../tables/saveFailure';
import { ARRIVED, ReadFailure, useArrived, useFocusOnce, useReadAgain } from '../reading';
import {
  arrivedSaying, checkImport, downloadProblems, fetchImport, importDonePage, importFailureText, importGone, IMPORT_UNSURE, IMPORTING, NOTHING_ADDED, importKey, importPage, readImportAgain, runImport, runKey,
  type CheckBody,
} from './api';
import { ImportGone, ImportRefused, LOADING_IMPORT, refusedRead } from './ImportPage';
import { CHECKING } from './ImportMatch';
import { markRunUnsure, runUnsureState, sameImport, settleRunUnsure, subscribeRunUnsure } from './kept';
import { unreadOver, useDataNow, type Unread } from './reading';

export const NOTHING_READY = 'No line is ready to import.';
export { NOTHING_ADDED } from './api';
/** Said when an import that was running is found stopped short: the server added nothing. */
export const RUN_UNFINISHED = 'The import did not finish. No record was added.';
/** How often an import that is running is read again, to follow it to its end. */
export const POLL_MS = 3000;
/**
 * How many times a run told that the import is being added reads it while it still shows checked: another run of it is
 * reading the file before it starts adding. A reading is timed by its own work, so on a loaded server it can take longer
 * than these reads; they are bounded only so the page cannot say `Importing...` for ever. A run that outlasts them leaves
 * the server's own words with Try again, and Try again imports once.
 */
const FOLLOW_READS = Math.ceil(IMPORT_LIMITS.readMs / POLL_MS) + 1;
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
export { IMPORT_UNSURE } from './api';

const grouped = (n: number): string => n.toLocaleString('en-US');

/**
 * The button that fetches an import's problem file whole and hands it to the browser, with its own status line and alert, as the report page's Export does.
 * An import has one problem file, its newest check's: the import is read first, so the page shows the counts of the
 * check whose file it hands over, even when the file was checked again elsewhere since the page drew it.
 */
export function ProblemsDownload({ importId }: { importId: string }) {
  const queryClient = useQueryClient();
  const { out, said, failure, start } = useFileDownload(async (signal) => {
    await queryClient.cancelQueries({ queryKey: importKey(importId) });
    const fresh = await queryClient.fetchQuery({ queryKey: importKey(importId), queryFn: () => fetchImport(importId), staleTime: 0 });
    // Read again since its check (elsewhere): there is no problem file, and the page goes back to matching.
    if (!fresh.check) throw new ApiFailure('conflict', IMPORT_MESSAGES.sourceChanged, undefined, 409);
    return downloadProblems(importId, signal);
  });
  return (
    <div className="import-download">
      <button type="button" onClick={() => void start()} {...holdProps(out)}>Download the problem lines</button>
      <p role="status" className="hint">{said ? <span key={said.n}>{said.text}</span> : null}</p>
      {failure ? <p key={failure.n} role="alert" className="form-alert">{importFailureText(failure.error)}</p> : null}
    </div>
  );
}

/** The check of an import (`/imports/:importId/check`): what is ready and what is not, and Import. */
export function ImportCheck() {
  const { importId = '' } = useParams();
  return <CheckRead key={importId} importId={importId} />;
}

function CheckRead({ importId }: { importId: string }) {
  const query = useQuery({
    queryKey: importKey(importId), queryFn: () => fetchImport(importId),
    // A running import is read again until it ends; not after a failed read (Try again reads it) or a session that ended.
    refetchInterval: (q) => (q.state.data?.state === 'importing' && q.state.status !== 'error' ? POLL_MS : false),
  });
  const read = useReadAgain(query);
  const arrived = useArrived();
  const view = useDataNow<ImportView>(importKey(importId));
  if (refusedRead(query.error)) return <ImportRefused error={query.error} view={view} />;
  // A read that failed over a view drawn, a 404 included, is said over it by the page: whether records were added is
  // not known from it. The page for an import no longer kept is for a first load only.
  if (view) return <CheckShell view={view} focusHeading={arrived || read.retried} unread={unreadOver(query)} />;
  if (query.error instanceof ApiFailure && query.error.code === 'not_found') return <ImportGone focusHeading={false} />;
  if (read.failure) return <ReadFailure title="Import" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_IMPORT}</p>;
}

/** What the bar's alert offers: sending the import again, checking the file again, the way back to matching, or nothing. */
type Offer = 'retry' | 'check' | 'back' | 'none';
interface Failure { message: string; offer: Offer; n: number }

/**
 * How a run ended, as far as the page can know it. The records were added (`done`, the import under its key says so);
 * the import is still running (`running`, followed by reading it again); its file was read again since the check, so the
 * person goes back to matching with these words (`moved`); nothing was added (`failed`); it is not known, because the
 * import could not be read again (`unsure`: only a read is offered until one succeeds); or a session that ended, which
 * the sign-in dialog says (`quiet`).
 */
type RunOutcome =
  | { kind: 'done' } | { kind: 'running' } | { kind: 'quiet' } | { kind: 'unsure' }
  | { kind: 'moved'; words: string }
  | { kind: 'failed'; message: string; offer: Offer };

/** Where an import read again stands against the check a run was sent for. */
function whereIs(fresh: ImportView, version: number): 'imported' | 'importing' | 'moved' | 'same' {
  if (fresh.state === 'imported') return 'imported';
  if (fresh.state === 'importing') return 'importing';
  return !fresh.check || fresh.sourceVersion !== version ? 'moved' : 'same';
}

/** A 409 about the check itself: checking the file again is what helps. */
const aboutTheCheck = (message: string) => message === IMPORT_MESSAGES.changed || message === IMPORT_MESSAGES.notChecked;

/**
 * Sends the run and settles what happened, so the page never says a thing it does not know. Its answer goes under the
 * import's key. A refusal in the server's own words added nothing. Any other failure (a lost answer, a body cut short, a
 * proxy's page) reads the import again, and the import says whether the records were added.
 */
async function runAndSettle(queryClient: QueryClient, id: string, ready: number, version: number): Promise<RunOutcome> {
  const settle = (fresh: ImportView, moved: string): RunOutcome | null => {
    const where = whereIs(fresh, version);
    return where === 'imported' ? { kind: 'done' } : where === 'importing' ? { kind: 'running' } : where === 'moved' ? { kind: 'moved', words: moved } : null;
  };
  // An answer that lands after the cache was cleared (someone signed out or in) is not this cache's: nothing is written,
  // read or marked, and nothing is said.
  const held = sameImport(queryClient, id);
  const gone: RunOutcome = { kind: 'quiet' };
  try {
    const answer = await runImport(id, { ready, sourceVersion: version });
    if (!held()) return gone;
    await queryClient.cancelQueries({ queryKey: importKey(id) });
    if (!held()) return gone;
    queryClient.setQueryData(importKey(id), answer);
    // Records, reports, home tiles and the app's tables may all have changed.
    await queryClient.invalidateQueries({ predicate: (q) => !(q.queryKey[0] === 'import' && q.queryKey[1] === id), refetchType: 'none' });
    return settle(answer, IMPORT_MESSAGES.sourceChanged) ?? { kind: 'done' };
  } catch (err) {
    // A session that ended was refused before anything was done: the sign-in dialog says so, and Import goes again after.
    if (isSessionEnded(err) || !held()) return gone;
    if (refusedByServer(err)) {
      if (err.code === 'conflict' && err.message === IMPORT_MESSAGES.importing) {
        // Another run of the import is under way (another tab, or this press sent again after a lost answer): this one
        // follows it. While that run reads the file the import still shows checked, so it is read until it shows the
        // run adding, its end, or the file read again. Nothing is said of what was added until a read says it.
        for (let reads = 0; reads < FOLLOW_READS; reads += 1) {
          if (reads > 0) await pause(POLL_MS);
          if (!held()) return gone;
          const fresh = await readImportAgain(queryClient, id, held);
          if (!held()) return gone;
          if (!fresh) return { kind: 'unsure' };
          const settled = settle(fresh, IMPORT_MESSAGES.sourceChanged);
          if (settled) return settled;
        }
        // Still not adding once a reading must have ended: the server's words, and Import may be sent again.
        return { kind: 'failed', message: err.message, offer: 'retry' };
      }
      if (err.code === 'conflict') {
        // Nothing was added by this run. The import is read again: imported already (an answer lost before), running,
        // or read again from its file since the check.
        const fresh = await readImportAgain(queryClient, id, held);
        if (!held()) return gone;
        const settled = fresh ? settle(fresh, err.message) : null;
        if (settled && settled.kind !== 'moved') return settled;
        if (settled || err.message === IMPORT_MESSAGES.sourceChanged) return { kind: 'moved', words: err.message };
        if (aboutTheCheck(err.message)) return { kind: 'failed', message: err.message, offer: 'check' };
        // No line was ready for the server: neither sending it again nor checking the same match can help, the matching can.
        if (err.message === IMPORT_MESSAGES.noneReady) return { kind: 'failed', message: err.message, offer: 'back' };
        // Another conflict (the app being changed, or the import already running) whose import could not be read: the
        // run may be under way, so nothing but a read is offered until one says.
        return fresh ? { kind: 'failed', message: err.message, offer: 'retry' } : { kind: 'unsure' };
      }
      if (importGone(err)) {
        // The import is no longer kept: its read says so over the page, with the way to the table. Said here only when
        // that read could not tell.
        const fresh = await readImportAgain(queryClient, id, held);
        if (!held()) return gone;
        if (fresh) return settle(fresh, NOTHING_ADDED) ?? { kind: 'failed', message: `${NOTHING_ADDED} ${IMPORT_MESSAGES.gone}`, offer: 'none' };
        return importGone(queryClient.getQueryState(importKey(id))?.error) ? gone : { kind: 'failed', message: `${NOTHING_ADDED} ${IMPORT_MESSAGES.gone}`, offer: 'none' };
      }
      return { kind: 'failed', message: `${NOTHING_ADDED} ${messageOf(err)}`, offer: mayGoThroughAgain(err) ? 'retry' : err.code === 'forbidden' ? 'none' : 'back' };
    }
    // The answer was lost or is not the server's word: the import itself says whether the records were added.
    const fresh = await readImportAgain(queryClient, id, held);
    if (!held()) return gone;
    if (fresh === null) return { kind: 'unsure' };
    const notAdded = `${NOTHING_ADDED} ${failureMessage(err)}`;
    return settle(fresh, notAdded) ?? { kind: 'failed', message: notAdded, offer: 'retry' };
  }
}

interface CheckShellProps {
  view: ImportView;
  focusHeading: boolean;
  /** A read of the import that failed over the view drawn. */
  unread: Unread | null;
}

/**
 * The page of a checked import. Import sends the number of ready lines shown and the version of the source the check was
 * made for, so the server imports only the lines this page showed. The run is one mutation of the import: while it is
 * out, in whichever copy of the page, Import is held and the page says so; it goes on when the page is left, and a copy
 * of the page that sees it out follows it to its end. An import the server says is running is read again until it ends.
 */
function CheckShell({ view, focusHeading, unread }: CheckShellProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const bar = useBarPadding();
  useFocusOnce(heading, focusHeading);
  const id = view.id;

  const run = useMutation({
    mutationKey: runKey(id),
    mutationFn: async (vars: { ready: number; version: number }) => {
      const outcome = await runAndSettle(queryClient, id, vars.ready, vars.version);
      // Kept beside the run, not in the page: a page drawn later, by any way back, still holds Import and offers a read.
      if (outcome.kind === 'unsure') markRunUnsure(queryClient, id);
      return outcome;
    },
  });
  const running = useIsMutating({ mutationKey: runKey(id) }) > 0;
  const runs = useMutationState({
    filters: { mutationKey: runKey(id) },
    select: (m) => ({ id: m.mutationId, status: m.state.status, at: m.state.submittedAt, outcome: m.state.data as RunOutcome | undefined }),
  });
  // The runs this copy of the page saw out, or sent (one sent from here may end before the page draws it out): only
  // their ends move it or are said here.
  const mountedAt = useRef(Date.now());
  const seen = useRef(new Set<number>());
  for (const r of runs) if (r.status === 'pending' || r.at >= mountedAt.current) seen.current.add(r.id);
  const last = runs.at(-1);
  const ended = last && last.status === 'success' && seen.current.has(last.id) ? { id: last.id, outcome: last.outcome } : null;

  const [checking, setChecking] = useState(false);
  const checkOut = useRef(false);
  // Check again found the file read again since the check: the person goes back to matching with the server's words.
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const failures = useRef(0);
  const fail = (message: string, offer: Offer) => {
    failures.current += 1;
    setFailure({ message, offer, n: failures.current });
  };
  // The page was left: Check again's answer is kept, and nobody is moved from where they went.
  const left = useRef(false);
  // Set again on every mount: StrictMode mounts, cleans up and mounts a page once, and the page is not left.
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; };
  }, []);
  // This copy saw the import at work (a run out, or the server's `importing`): its end moves the page with focus.
  const acted = useRef(false);
  const drawn = useRef(false);
  if (seen.current.size > 0 || view.state === 'importing' || checking) acted.current = true;
  // The check shown, kept while a request is dealt with, so the page does not change under it.
  const shown = useRef(view.check);
  if (view.check) shown.current = view.check;

  // A run whose end is not known (`markRunUnsure`): Import is held and only a read is offered, until a read of the import
  // made since settles it. Kept beside the run, so leaving and coming back does not forget it.
  const doubt = useSyncExternalStore(subscribeRunUnsure, () => runUnsureState(queryClient, id));
  const unsure = doubt !== undefined;
  const readSince = doubt === 'read';
  const [readingNow, setReadingNow] = useState(false);
  const readOut = useRef(false);
  // A run that ended without adding anything says so; one that ended moving the page is drawn below.
  useEffect(() => {
    if (ended?.outcome?.kind === 'failed') fail(ended.outcome.message, ended.outcome.offer);
    if (ended?.outcome?.kind === 'unsure') setFailure(null);
  }, [ended?.id]);
  /** A read of the import made since the run's end was found not known: it says what became of the run, once. */
  const settleDoubt = (fresh: ImportView) => {
    if (!settleRunUnsure(queryClient, id)) return;
    const where = whereIs(fresh, view.sourceVersion);
    if (where === 'moved') setMovedTo(NOTHING_ADDED);
    else if (where === 'same') fail(NOTHING_ADDED, 'none');
  };
  // However the import was read since (the page's first read on coming back, or another page's), it settles the run.
  useEffect(() => {
    if (readSince) settleDoubt(view);
  }, [readSince]);
  // An import the server said was running and now is not, and not imported: the run stopped short and added nothing.
  const wasImporting = useRef(view.state === 'importing');
  useEffect(() => {
    if (wasImporting.current && view.state === 'checked') fail(RUN_UNFINISHED, 'none');
    // Running, however the page learned it: what was said before (its offers among them) no longer holds.
    if (view.state === 'importing') setFailure(null);
    wasImporting.current = view.state === 'importing';
  }, [view.state]);

  const words = movedTo ?? (ended?.outcome?.kind === 'moved' ? ended.outcome.words : null);
  // Drawn once, the page is replaced under the person when the import is found imported: focus goes to the result.
  useEffect(() => { drawn.current = true; }, []);
  if (words !== null) return <Navigate to={importPage(id)} state={arrivedSaying(words)} />;
  // An import imported meanwhile shows its result. A copy that did not see it at work (an answer that came while the
  // person was elsewhere) goes there as any arrival by address does, with no focus moved.
  if (view.state === 'imported') return <Navigate to={importDonePage(id)} replace state={acted.current || drawn.current ? ARRIVED : undefined} />;
  if (!running && !checking && view.state !== 'importing' && !view.check) return <Navigate to={importPage(id)} replace />;
  const check = view.check ?? shown.current;
  if (!check) return null;

  const importing = running || view.state === 'importing';
  const none = check.ready === 0;
  // The account's plan cannot hold the ready lines: the server would refuse the run whole, so none is offered.
  const noRoom = check.room !== undefined;
  // A read failed over the drawn view while the import runs, after a run whose end is not known, or as not found: the
  // page says it does not know, holds Import, and offers a read.
  const gone = unread !== null && importGone(unread.error);
  const asksRead = unsure || gone || (view.state === 'importing' && unread !== null);
  const held = importing || checking || asksRead;
  const status = importing ? IMPORTING : checking ? CHECKING : none ? NOTHING_READY : '';

  /** An alert's button goes with the alert: focus goes to Import first (the heading when none is offered), held while the request is out. */
  const fromAlert = (then: () => void) => {
    (button.current ?? heading.current)?.focus();
    then();
  };

  /**
   * Reads the import again, once per press: never the run. While it is out its button is held and keeps focus; a failure
   * is a fresh alert beside the same button. A read that succeeds takes the alert away, so focus goes to Import first,
   * and the page settles as the import now says: imported, running, moved, or (after a run whose end was not known)
   * nothing added.
   */
  async function readAgain() {
    if (readOut.current) return;
    readOut.current = true;
    setReadingNow(true);
    const fresh = await readImportAgain(queryClient, id, sameImport(queryClient, id));
    readOut.current = false;
    if (left.current) return;
    setReadingNow(false);
    if (!fresh) return;
    (button.current ?? heading.current)?.focus();
    settleDoubt(fresh);
  }

  function importReady() {
    // The mutation cache is asked, not the draw: a second press before the page draws again sends nothing.
    if (none || noRoom || !check || checkOut.current || asksRead || view.state === 'importing' || queryClient.isMutating({ mutationKey: runKey(id) }) > 0) return;
    setFailure(null);
    run.mutate({ ready: check.ready, version: view.sourceVersion });
  }

  /** Checks the file again with the import's own match (or new table), for the source the check shown was made for. */
  async function checkAgain() {
    const body: CheckBody | null = view.match ? { match: view.match } : view.newTable ? { newTable: view.newTable } : null;
    if (body === null) {
      navigate(importPage(id), { state: ARRIVED });
      return;
    }
    if (checkOut.current || held) return;
    checkOut.current = true;
    setChecking(true);
    // A failure's alert stays through the check, with its button held; what the check settles is taken away unless it is a new failure.
    let failedAgain = false;
    const failAgain = (message: string, offer: Offer) => {
      failedAgain = true;
      // The alert it replaces held the focus: it goes to Import, as for any alert's button.
      (button.current ?? heading.current)?.focus();
      fail(message, offer);
    };
    // Its answer is written only into the cache it was sent from.
    const sentHere = sameImport(queryClient, id);
    try {
      const answer = await checkImport(id, { ...body, sourceVersion: view.sourceVersion });
      if (!sentHere()) return;
      await queryClient.cancelQueries({ queryKey: importKey(id) });
      if (!sentHere()) return;
      queryClient.setQueryData(importKey(id), answer);
      if (!left.current) heading.current?.focus();
    } catch (err) {
      if (left.current || isSessionEnded(err) || !sentHere()) return;
      if (refusedByServer(err) && err.code === 'conflict') {
        const fresh = await readImportAgain(queryClient, id, sentHere);
        const where = fresh ? whereIs(fresh, view.sourceVersion) : null;
        if (where === 'imported' || where === 'importing') return;
        if (where === 'moved' || err.message === IMPORT_MESSAGES.sourceChanged) setMovedTo(err.message);
        else failAgain(err.message, aboutTheCheck(err.message) ? 'check' : 'retry');
        return;
      }
      // An import no longer kept: its read says so over the page, with the way to the table.
      if (importGone(err)) void readImportAgain(queryClient, id, sentHere);
      failAgain(messageOf(err), mayGoThroughAgain(err) ? 'check' : importGone(err) || (err instanceof ApiFailure && err.code === 'forbidden') ? 'none' : 'back');
    } finally {
      checkOut.current = false;
      if (!left.current) {
        setChecking(false);
        if (!failedAgain) setFailure(null);
      }
    }
  }

  const problems = check.problemLines > 0;
  return (
    <section className="page import-check">
      {/* One way back: an alert that offers it (a refused run or check) holds it beside the words that say why. */}
      {importing || asksRead || failure?.offer === 'back' ? null : <Link className="back" to={importPage(id)}>Back to matching</Link>}
      <h1 ref={heading} tabIndex={-1}>Check</h1>
      <p className="import-file">{`${view.source.fileName}, ${linesText(view.source.lines)}`}</p>
      <p role="status">{checkedText(check)}</p>
      {check.monthFirst ? <p className="hint">{IMPORT_MESSAGES.monthFirst}</p> : null}
      {check.rounded > 0 ? <p className="hint">{roundedText(check.rounded)}</p> : null}
      {check.automationCount > 0 ? <p className="hint">{automationsText(check.automationCount, check.automations)}</p> : null}
      {problems ? (
        <>
          {check.first.length > 0 ? (
            <ol className="import-problems">
              {check.first.map((p, i) => <li key={i}>{`Line ${grouped(p.line)}: ${problemText(p)}`}</li>)}
            </ol>
          ) : null}
          {check.first.length === IMPORT_LIMITS.problemsShown ? <p className="hint">{firstProblemsText(check.first.length, check.problemLines)}</p> : null}
          <ProblemsDownload importId={id} />
        </>
      ) : null}
      <div ref={bar} className="design-actions">
        {gone ? (
          // The import is no longer kept: reading it again answers the same for ever, so the way to its table is offered.
          <div className="import-alert">
            <p key={unread.n} role="alert" className="form-alert">{IMPORT_MESSAGES.gone}</p>
            <Link className="button" to={tableOf(view).to}>{tableOf(view).label}</Link>
          </div>
        ) : asksRead ? (
          // Whether records were added is not known: said over the page, and Try again reads the import (never the run).
          <div className="import-alert">
            <p key={unread?.n ?? 0} role="alert" className="form-alert">{IMPORT_UNSURE}</p>
            <button type="button" onClick={() => void readAgain()} {...holdProps(readingNow)}>Try again</button>
          </div>
        ) : null}
        {failure && !gone ? (
          <div key={failure.n} role="alert" className="form-alert save-alert import-alert">
            <p>{failure.message}</p>
            {failure.offer === 'retry' ? <button type="button" onClick={() => fromAlert(importReady)}>Try again</button> : null}
            {failure.offer === 'check' ? <button type="button" onClick={() => void checkAgain()} {...holdProps(held)}>Check again</button> : null}
            {failure.offer === 'back' ? <Link className="button" to={importPage(id)}>Back to matching</Link> : null}
          </div>
        ) : null}
        {noRoom ? (
          <div className="import-alert">
            <p role="alert" className="form-alert">{importRoomText(check.ready, check.room ?? 0)}</p>
            {/* The alert stays through the check, so its button stays too: held, and still holding focus. */}
            <button type="button" onClick={() => void checkAgain()} {...holdProps(held)}>Check again</button>
          </div>
        ) : null}
        <p id={statusId} role="status" className="hint list-problem">{status}</p>
        {/* With no line ready, or no room for them, the server would refuse a run, so none is offered: the status or the alert says why. */}
        {none || noRoom ? null : (
          <div className="actions">
            <button ref={button} type="button" className="primary" aria-describedby={importing ? statusId : undefined}
              onClick={importReady} {...holdProps(held)}>{importButtonText(check.ready)}</button>
          </div>
        )}
      </div>
    </section>
  );
}

/** A refusal's words: the messages it gives under named parts, else its own (an import gone said in the server's sentence). */
function messageOf(err: unknown): string {
  if (err instanceof ApiFailure && err.fields && Object.keys(err.fields).length > 0) return Object.values(err.fields).join(' ');
  return importFailureText(err);
}

/** Where an import's records are: its table, or for a new table the app it was to be made in. */
const tableOf = (view: ImportView): { to: string; label: string } => (view.target.kind === 'table'
  ? { to: `/tables/${encodeURIComponent(view.target.tableId)}`, label: `Open ${view.target.tableName}` }
  : { to: buildPath(view.appId), label: 'Back to Build' });
