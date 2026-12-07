import { useEffect, useId, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkedText, firstProblemsText, IMPORT_LIMITS, IMPORT_MESSAGES, importButtonText, linesText, problemText, roundedText, type ImportCheckInput,
} from '@shortline/shared/import';
import { ApiFailure, saveDownload } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { EXPORT_PREPARING, EXPORT_STARTED } from '../reports/ReportExport';
import { holdProps } from '../tables/hold';
import { failureMessage, mayGoThroughAgain } from '../tables/saveFailure';
import { Page } from '../ui';
import {
  ARRIVED, arrivedSaying, checkImport, downloadProblems, fetchImport, importDonePage, importKey, importPage, readImportAgain, runImport, SOURCE_CHANGED,
  versionOf, type ImportViewWithSeparator,
} from './api';
import { LOADING_IMPORT } from './ImportPage';
import { CHECKING } from './ImportMatch';
import { ReadFailure, useArrived, useFocusOnce, useReadAgain } from './reading';

export const IMPORTING = 'Importing...';
export const NOTHING_READY = 'No line is ready to import.';
/** Said before why an import did not go through, once it is known that nothing was added. */
export const NOTHING_ADDED = 'No record was added.';
/** Said when the answer to Import was lost and the import could not be read since. */
export const IMPORT_UNSURE = "Shortline couldn't be reached to find out whether the records were added. Press Try again: they are never added twice.";

const grouped = (n: number): string => n.toLocaleString('en-US');

/**
 * The button that fetches an import's problem file whole and hands it to the browser, with its own status line and alert, as the report page's Export does.
 */
export function ProblemsDownload({ importId }: { importId: string }) {
  // True while the file is being fetched: the button is held (it keeps focus) and a press sends nothing.
  const [out, setOut] = useState(false);
  const outNow = useRef(false);
  // Each message and each failure is a new element (keyed by a count), so the same words are announced again.
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  const [failure, setFailure] = useState<{ error: unknown; n: number } | null>(null);
  const count = useRef(0);
  // The address of the last file handed over, given up when the next one is handed over and when the page is left.
  const address = useRef<string | null>(null);
  // Stops the file being fetched when the page is left.
  const leaving = useRef<AbortController | null>(null);

  useEffect(() => {
    const left = new AbortController();
    leaving.current = left;
    return () => {
      left.abort();
      if (address.current) URL.revokeObjectURL(address.current);
      address.current = null;
    };
  }, []);

  async function start() {
    const left = leaving.current;
    if (outNow.current || !left || left.signal.aborted) return;
    outNow.current = true;
    setOut(true);
    setFailure(null);
    setSaid({ text: EXPORT_PREPARING, n: ++count.current });
    try {
      const file = await downloadProblems(importId, left.signal);
      if (left.signal.aborted) return;
      if (address.current) URL.revokeObjectURL(address.current);
      address.current = saveDownload(file);
      setSaid({ text: EXPORT_STARTED, n: ++count.current });
    } catch (error) {
      if (left.signal.aborted) return;
      setSaid(null);
      // A session that ended opens the sign-in dialog over the page; once signed in the person presses again.
      if (!isSessionEnded(error)) setFailure({ error, n: ++count.current });
    } finally {
      outNow.current = false;
      if (!left.signal.aborted) setOut(false);
    }
  }

  return (
    <div className="import-download">
      <button type="button" onClick={() => void start()} {...holdProps(out)}>Download the problem lines</button>
      <p role="status" className="hint">{said ? <span key={said.n}>{said.text}</span> : null}</p>
      {failure ? <p key={failure.n} role="alert" className="form-alert">{failureMessage(failure.error)}</p> : null}
    </div>
  );
}

/** The check of an import (`/imports/:importId/check`): what is ready and what is not, and Import. */
export function ImportCheck() {
  const { importId = '' } = useParams();
  return <CheckRead key={importId} importId={importId} />;
}

function CheckRead({ importId }: { importId: string }) {
  const query = useQuery({ queryKey: importKey(importId), queryFn: () => fetchImport(importId) });
  const read = useReadAgain(query);
  const arrived = useArrived();
  const view = query.data;
  if (view) return <CheckShell view={view} focusHeading={arrived || read.retried} />;
  if (query.error instanceof ApiFailure && query.error.code === 'not_found') {
    return (
      <Page title="Import">
        <p>{IMPORT_MESSAGES.gone}</p>
        <Link className="button" to="/">Back to your apps</Link>
      </Page>
    );
  }
  if (read.failure) return <ReadFailure title="Import" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_IMPORT}</p>;
}

/** What the bar's alert offers: sending the import again, checking the file again, the way back to matching, or nothing. */
type Offer = 'retry' | 'check' | 'back' | 'none';
interface Failure { message: string; offer: Offer; n: number }

/**
 * The page of a checked import. Import sends the number of ready lines shown and the version of the source the check was
 * made for, so the server imports only the lines this page showed; pressed twice it sends once. Whatever the answer, the
 * page ends knowing whether the records were added: a refusal says nothing was; a lost answer reads the import again.
 */
function CheckShell({ view, focusHeading }: { view: ImportViewWithSeparator; focusHeading: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const bar = useBarPadding();
  useFocusOnce(heading, focusHeading);
  const [sending, setSending] = useState<'run' | 'check' | null>(null);
  // Set from the press until the answer is dealt with, so a second press before the page draws again sends nothing.
  const out = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const failures = useRef(0);
  // The page was left: a request still out goes on, its answer is kept, and nobody is moved from where they went.
  const left = useRef(false);
  useEffect(() => () => { left.current = true; }, []);
  // The page is on its way elsewhere: it stays as it is, held, until it is gone.
  const going = useRef(false);
  // The check shown, kept while a request is dealt with, so the page does not go elsewhere under it.
  const shown = useRef(view.check);
  if (view.check) shown.current = view.check;

  const id = view.id;
  const check = view.check ?? shown.current;
  // A read of the import may show it is at another step; while a request is dealt with, the request decides where to go.
  if (sending === null && !out.current && !going.current) {
    if (view.state === 'imported') return <Navigate to={importDonePage(id)} replace />;
    if (!view.check) return <Navigate to={importPage(id)} replace />;
  }
  if (!check) return null;

  const none = check.ready === 0;
  const held = sending !== null;
  const status = sending === 'run' ? IMPORTING : sending === 'check' ? CHECKING : none ? NOTHING_READY : '';

  const fail = (message: string, offer: Offer) => {
    failures.current += 1;
    setFailure({ message, offer, n: failures.current });
  };
  /** Leaves for the result, or for matching with the server's words; nowhere once the page was left. */
  const go = (to: string, state: unknown) => {
    if (left.current) return;
    going.current = true;
    navigate(to, { state });
  };
  /** The import as read again shows it imported, or at another source than the check shown: the page goes there. */
  const settled = (fresh: ImportViewWithSeparator | null, words: string): boolean => {
    if (fresh?.state === 'imported') {
      go(importDonePage(id), ARRIVED);
      return true;
    }
    if (fresh && (!fresh.check || fresh.sourceVersion !== view.sourceVersion)) {
      go(importPage(id), arrivedSaying(words));
      return true;
    }
    return false;
  };
  const begin = (what: 'run' | 'check'): boolean => {
    if (out.current) return false;
    out.current = true;
    setSending(what);
    setFailure(null);
    return true;
  };
  const end = () => {
    if (going.current) return;
    out.current = false;
    if (!left.current) setSending(null);
  };
  /** An alert's button goes with the alert: focus goes to Import first, held while the request is out. */
  const fromAlert = (then: () => void) => {
    button.current?.focus();
    then();
  };

  /**
   * A request refused as a conflict added nothing. The import is read again: it may have been imported already (an
   * answer lost before), or its file read again since the check (`SOURCE_CHANGED`), which sends the person back to
   * matching with the server's words; otherwise the words are said here, with Check again.
   */
  async function conflicted(err: ApiFailure) {
    const fresh = await readImportAgain(queryClient, id);
    if (err.message === SOURCE_CHANGED && fresh?.state !== 'imported') go(importPage(id), arrivedSaying(err.message));
    else if (!settled(fresh, err.message)) fail(err.message, 'check');
  }

  async function importReady() {
    if (none || !check || !begin('run')) return;
    try {
      const answer = await runImport(id, { ready: check.ready, ...versionOf(view.sourceVersion) });
      await queryClient.cancelQueries({ queryKey: importKey(id) });
      queryClient.setQueryData(importKey(id), answer);
      // Records, reports, home tiles and the app's tables may all have changed.
      await queryClient.invalidateQueries({ predicate: (q) => !(q.queryKey[0] === 'import' && q.queryKey[1] === id), refetchType: 'none' });
      go(importDonePage(id), ARRIVED);
    } catch (err) {
      await importFailed(err);
    } finally {
      end();
    }
  }

  async function importFailed(err: unknown) {
    // A session that ended was refused before anything was done: the sign-in dialog says so, and Import goes again after.
    if (isSessionEnded(err)) return;
    if (err instanceof ApiFailure && err.code === 'conflict') {
      await conflicted(err);
      return;
    }
    // The server said why, and did nothing: busy, or a refusal sending again cannot help.
    if (err instanceof ApiFailure && err.status !== 0 && (err.status < 500 || err.code === 'busy')) {
      const offer: Offer = mayGoThroughAgain(err) ? 'retry' : err.code === 'forbidden' ? 'none' : 'back';
      fail(`${NOTHING_ADDED} ${messageOf(err)}`, offer);
      return;
    }
    // The answer was lost, or is not the server's: whether the records were added is read from the import itself.
    const fresh = await readImportAgain(queryClient, id);
    if (fresh === null) fail(IMPORT_UNSURE, 'retry');
    else if (!settled(fresh, `${NOTHING_ADDED} ${failureMessage(err)}`)) fail(`${NOTHING_ADDED} ${failureMessage(err)}`, 'retry');
  }

  /** Checks the file again with the import's own match (or new table), for the source the check shown was made for. */
  async function checkAgain() {
    const body: ImportCheckInput | null = view.match ? { match: view.match } : view.newTable ? { newTable: view.newTable } : null;
    if (body === null) {
      go(importPage(id), ARRIVED);
      return;
    }
    if (!begin('check')) return;
    try {
      const answer = await checkImport(id, { ...versionOf(view.sourceVersion), ...body });
      await queryClient.cancelQueries({ queryKey: importKey(id) });
      queryClient.setQueryData(importKey(id), answer);
      if (!left.current) heading.current?.focus();
    } catch (err) {
      if (isSessionEnded(err)) return;
      if (err instanceof ApiFailure && err.code === 'conflict') {
        await conflicted(err);
        return;
      }
      fail(messageOf(err), mayGoThroughAgain(err) ? 'check' : err instanceof ApiFailure && err.code === 'forbidden' ? 'none' : 'back');
    } finally {
      end();
    }
  }

  const problems = check.problemLines > 0;
  return (
    <section className="page import-check">
      <Link className="back" to={importPage(id)}>Back to matching</Link>
      <h1 ref={heading} tabIndex={-1}>Check</h1>
      <p className="import-file">{`${view.source.fileName}, ${linesText(view.source.lines)}`}</p>
      <p role="status">{checkedText(check)}</p>
      {check.monthFirst ? <p className="hint">{IMPORT_MESSAGES.monthFirst}</p> : null}
      {check.rounded > 0 ? <p className="hint">{roundedText(check.rounded)}</p> : null}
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
        {failure ? (
          <div key={failure.n} role="alert" className="form-alert save-alert import-alert">
            <p>{failure.message}</p>
            {failure.offer === 'retry' ? <button type="button" onClick={() => fromAlert(() => void importReady())}>Try again</button> : null}
            {failure.offer === 'check' ? <button type="button" onClick={() => fromAlert(() => void checkAgain())}>Check again</button> : null}
            {failure.offer === 'back' ? <Link className="button" to={importPage(id)}>Back to matching</Link> : null}
          </div>
        ) : null}
        <p id={statusId} role="status" className="hint list-problem">{status}</p>
        <div className="actions">
          <button ref={button} type="button" className="primary" aria-describedby={none ? statusId : undefined}
            onClick={() => void importReady()} {...holdProps(held || none)}>{importButtonText(check.ready)}</button>
        </div>
      </div>
    </section>
  );
}

/** A refusal's words: the messages it gives under named parts, else its own. */
function messageOf(err: unknown): string {
  if (err instanceof ApiFailure && err.fields && Object.keys(err.fields).length > 0) return Object.values(err.fields).join(' ');
  return failureMessage(err);
}
