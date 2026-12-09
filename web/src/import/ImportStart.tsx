import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { fileExtension, formatBytes } from '@shortline/shared/files';
import { IMPORT_LIMITS, IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { designsApp, rightsOf } from '../access';
import { usePausedWords } from '../account/api';
import { PausedDesignPage, designsWhenOpen } from '../designGate';
import { api, ApiFailure, refusedByServer } from '../api/client';
import { APPS_KEY } from '../apps/AppListPage';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { postFile, UploadCancelled } from '../files/transport';
import { useSeeingAs } from '../roles/seeAs';
import { holdProps } from '../tables/hold';
import { failureMessage, mayGoThroughAgain } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchTable, tableKey } from '../tables/useRecords';
import { ARRIVED, ReadFailure, useArrived, useFocusOnce, useReadAgain } from '../reading';
import { sameCache } from './kept';
import { importKey, READING_FILE, importPage, importUploadPath, type ImportPlace } from './api';

export const IMPORT_HINT = `Choose a .csv or .xlsx file of up to ${IMPORT_LIMITS.maxFileBytes / 1_048_576} MB and ${
  IMPORT_LIMITS.maxLines.toLocaleString('en-US')} lines. Nothing is added until you have checked it.`;
/** In the status line while the file is sent; how much has gone is shown by the progress bar beside it. */
export const UPLOADING = 'Uploading...';
/** The progress bar's name while a file is sent. */
export const uploadingName = (fileName: string): string => `Uploading ${fileName}`;
/** Said when an upload failed and the chosen file can no longer be read: it was saved again, moved or removed since. */
export const FILE_CHANGED = 'This file changed after you chose it. Choose it again.';
/** Said while a file is sent where the browser cannot keep the screen on, or will not: a locked phone stops the upload. */
export const KEEP_SCREEN_ON = 'Keep this page open and the screen on until the upload has finished.';
/** In the status line once a person whose session ended during an upload has signed in again: the file did not go. */
export const NOT_SENT = 'The file was not sent. Press Upload to send it again.';
/** An upload answered as not found: the table, or the app, went away or out of the person's reach meanwhile. */
export const TABLE_GONE = "This table no longer exists or you no longer have access to it, so nothing can be imported into it.";
export const APP_GONE = "This app no longer exists or you no longer have access to it, so no table can be made in it.";
/** Whether the browser can still read the chosen file; one saved again since it was chosen cannot be read, nor sent. */
async function stillReadable(chosen: File): Promise<boolean> {
  try {
    await chosen.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

const LOADING_TABLE = 'Loading table...';
const LOADING_APPS = 'Loading your apps...';

const KINDS = ['csv', 'xlsx'];
// The extensions, and the types some phones' file pickers go by instead.
const ACCEPT = '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const seg = encodeURIComponent;

/** What is wrong with a chosen file that the page can tell before sending it; null when nothing is. */
export function fileProblem(file: File): string | null {
  if (!KINDS.includes(fileExtension(file.name))) return IMPORT_MESSAGES.kind;
  if (file.size > IMPORT_LIMITS.maxFileBytes) return IMPORT_MESSAGES.tooLarge;
  if (file.size === 0) return IMPORT_MESSAGES.empty;
  return null;
}

/** Choosing a file to import: into a table (`/tables/:tableId/import`) or as a new table of an app (`/apps/:appId/import`). */
export function ImportStart() {
  const { tableId, appId = '' } = useParams();
  // Reached from an import let go (`Choose another file`): the heading takes focus once it is drawn.
  const arrived = useArrived();
  return tableId !== undefined ? <TableStart key={tableId} tableId={tableId} arrived={arrived} /> : <AppStart key={appId} appId={appId} arrived={arrived} />;
}

/** Into a table: for someone whose role may add its records. */
function TableStart({ tableId, arrived }: { tableId: string; arrived: boolean }) {
  const table = useQuery({ queryKey: tableKey(tableId), queryFn: () => fetchTable(tableId) });
  const read = useReadAgain(table);
  // While the account is paused nothing can be added, and the page says so in place of the role's words.
  const paused = usePausedWords();
  if (table.data) {
    const def = table.data;
    const back = { to: `/tables/${seg(def.id)}`, label: `Back to ${def.name}` };
    return (
      <StartPage back={back} title={`Import records into ${def.name}`} focusHeading={arrived || read.retried}>
        {rightsOf(def).add ? <UploadForm place={{ tableId: def.id }} appId={def.appId} /> : <p>{paused ?? ROLE_MESSAGES.cantAdd}</p>}
      </StartPage>
    );
  }
  if (table.error instanceof ApiFailure && table.error.code === 'not_found') return <NotFound what="table" backTo="/apps" backLabel="Back to your apps" />;
  if (read.failure) return <ReadFailure title="Import records" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_TABLE}</p>;
}

/** A new table of an app: for someone who may design it, judged from the apps list as every design page is. */
function AppStart({ appId, arrived }: { appId: string; arrived: boolean }) {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const read = useReadAgain(apps);
  if (apps.data) {
    const found = apps.data.find((a) => a.id === appId);
    // Someone who designs the app but not while the account is paused is told that.
    if (found && designsWhenOpen(found)) return <PausedDesignPage title="New table from a file" app={found} takeFocus={arrived || read.retried} />;
    if (!designsApp(apps.data, appId)) {
      // An app the reader holds no place in is not there for them; in one they hold a role in, this page is not.
      const held = apps.data.some((a) => a.id === appId);
      return <NotFound what={held ? 'page' : 'app'} backTo="/apps" backLabel="Back to your apps" />;
    }
    const app = apps.data.find((a) => a.id === appId);
    const back = { to: `/apps/${seg(appId)}`, label: app ? `Back to ${app.name}` : 'Back to the app' };
    return (
      <StartPage back={back} title="New table from a file" focusHeading={arrived || read.retried}>
        <UploadForm place={{ appId }} appId={appId} />
      </StartPage>
    );
  }
  if (read.failure) return <ReadFailure title="New table from a file" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_APPS}</p>;
}

function StartPage({ back, title, focusHeading, children }: { back: { to: string; label: string }; title: string; focusHeading: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnce(heading, focusHeading);
  return (
    <section className="page import-start">
      <Link className="back" to={back.to}>{back.label}</Link>
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      {children}
    </section>
  );
}

/** A screen wake lock as the browser grants it; `released` once let go, by the page or by the browser (a hidden tab). */
interface ScreenLock { readonly released?: boolean; release(): Promise<void>; addEventListener?(type: 'release', listener: () => void): void }

/** Asks the browser to keep the screen on: null where it has no way to, a lock that is null where it would not. */
function keepScreenOn(): Promise<ScreenLock | null> | null {
  const wakeLock = (navigator as { wakeLock?: { request(type: 'screen'): Promise<ScreenLock> } }).wakeLock;
  if (!wakeLock) return null;
  try {
    return wakeLock.request('screen').catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

const letGo = (lock: ScreenLock | null) => {
  if (lock && !lock.released) lock.release().catch(() => undefined);
};

/**
 * One upload while it is out: stopped by its controller; the screen lock it holds, and whether one is being asked for;
 * and what it does when the tab is shown again.
 */
interface Attempt { controller: AbortController; lock: ScreenLock | null; asking: boolean; onShown(): void }

/**
 * The file input and Upload. While the file is sent, Upload and the input are held, the status line says so once, a
 * progress bar shows how much has gone and then the status line says the file is being read; `Cancel upload` stops it.
 * Leaving the page stops it too. A failure is a fresh alert, with `Try again` when the same file may go through again;
 * the file stays chosen, unless it can no longer be read (saved again since): then it must be chosen again. What the page
 * can tell is wrong with a file is said under the input as a fresh alert each time Upload is pressed, with focus on it.
 */
function UploadForm({ place, appId }: { place: ImportPlace; appId: string }) {
  const navigate = useNavigate();
  // While the tab sees the app as a role nothing can be changed in it: a file is not sent only to be refused.
  const seeing = useSeeingAs()?.appId === appId;
  const queryClient = useQueryClient();
  const inputId = useId();
  const problemId = `${inputId}-problem`;
  const [file, setFile] = useState<File | null>(null);
  // What the page can tell is wrong with the file, under the input; each time it is said is a new alert (`n`).
  const [problem, setProblem] = useState<{ message: string; n: number } | null>(null);
  const problems = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  // Bytes sent of how many while the file is out; null otherwise.
  const [sending, setSending] = useState<{ sent: number; total: number } | null>(null);
  const [screenKept, setScreenKept] = useState(false);
  const [failure, setFailure] = useState<{ message: string; retry: boolean; gone: boolean; n: number } | null>(null);
  // The file the page holds, as last chosen: a check of an earlier one that ends late changes nothing.
  const lastChosen = useRef<File | null>(null);
  const left = useRef(false);
  // Set when a session ended during the upload: once signed in again, the status line says the file did not go.
  const [notSent, setNotSent] = useState(false);
  const { sessionEnded } = useAuth();
  // Each failure is a new alert element, so the same words are said again.
  const failures = useRef(0);
  const attempt = useRef<Attempt | null>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);

  /** The attempt is no longer the page's: the tab is no longer watched for it, and its screen lock is let go. */
  function end(current: Attempt) {
    attempt.current = null;
    document.removeEventListener('visibilitychange', current.onShown);
    letGo(current.lock);
  }

  // Leaving the page stops the upload and lets the screen go.
  useEffect(() => () => {
    left.current = true;
    const current = attempt.current;
    if (!current) return;
    end(current);
    current.controller.abort();
  }, []);

  function finish(current: Attempt) {
    end(current);
    setSending(null);
  }

  /**
   * Asks for the screen to be kept on for the attempt. `screenKept` follows what is held: false where the browser has no
   * lock, will not give one, or lets it go (as it does when the tab is hidden), so the person is asked to keep it on.
   */
  function askScreen(current: Attempt) {
    const asked = keepScreenOn();
    if (!asked) {
      setScreenKept(false);
      return;
    }
    current.asking = true;
    void asked.then((lock) => {
      current.asking = false;
      // Granted after the upload ended: let go at once.
      if (attempt.current !== current) {
        letGo(lock);
        return;
      }
      current.lock = lock;
      setScreenKept(lock !== null && !lock.released);
      lock?.addEventListener?.('release', () => { if (attempt.current === current && current.lock === lock) setScreenKept(false); });
    });
  }

  function send(chosen: File) {
    if (attempt.current) return;
    const current: Attempt = {
      controller: new AbortController(), lock: null, asking: false,
      // The browser lets a screen lock go whenever the tab is hidden: shown again, the upload asks for another.
      onShown() {
        if (document.visibilityState !== 'visible' || attempt.current !== current || current.asking) return;
        if (current.lock && !current.lock.released) return;
        askScreen(current);
      },
    };
    attempt.current = current;
    const held = sameCache(queryClient, 'tableId' in place ? tableKey(place.tableId) : APPS_KEY);
    setFailure(null);
    setNotSent(false);
    setSending({ sent: 0, total: chosen.size });
    setScreenKept(true);
    askScreen(current);
    document.addEventListener('visibilitychange', current.onShown);
    postFile<ImportView>(importUploadPath(place), chosen, null, {
      signal: current.controller.signal,
      onProgress: (sent, total) => { if (attempt.current === current) setSending({ sent, total }); },
    }).then((view) => {
      if (attempt.current !== current) return;
      finish(current);
      // Not put in a cache cleared while it was sent (someone signed out or in): the page's own read tells.
      if (held()) queryClient.setQueryData(importKey(view.id), view);
      navigate(importPage(view.id), { state: ARRIVED });
    }, (err: unknown) => {
      // Cancelled, or the page left: nothing is said.
      if (attempt.current !== current) return;
      finish(current);
      if (err instanceof UploadCancelled) return;
      if (isSessionEnded(err)) {
        setNotSent(true);
        return;
      }
      const fail = () => {
        failures.current += 1;
        const gone = err instanceof ApiFailure && err.code === 'not_found';
        const message = gone ? ('tableId' in place ? TABLE_GONE : APP_GONE) : failureMessage(err);
        setFailure({ message, retry: mayGoThroughAgain(err), gone, n: failures.current });
      };
      if (refusedByServer(err)) {
        fail();
        return;
      }
      // Not the server's word: the file may have changed since it was chosen, which no Try again can mend.
      void stillReadable(chosen).then((readable) => {
        if (left.current || attempt.current || lastChosen.current !== chosen) return;
        if (readable) {
          fail();
          return;
        }
        lastChosen.current = null;
        setFile(null);
        if (input.current) input.current.value = '';
        failures.current += 1;
        setFailure({ message: FILE_CHANGED, retry: false, gone: false, n: failures.current });
        input.current?.focus();
      });
    });
  }

  function choose(e: ChangeEvent<HTMLInputElement>) {
    // A change while the file is out (a drop that got through) is let go of: the line under the input says what is sent.
    if (attempt.current) {
      e.target.value = '';
      return;
    }
    const next = e.target.files?.[0] ?? null;
    // A picker closed without a choice keeps the file chosen before.
    if (!next) return;
    lastChosen.current = next;
    setFile(next);
    say(fileProblem(next));
    setFailure(null);
    setNotSent(false);
    if (seeing) sayFailure(ROLE_MESSAGES.seeingAs);
  }

  /** A failure no request was sent for, as a fresh alert with nothing to try again. */
  function sayFailure(message: string) {
    failures.current += 1;
    setFailure({ message, retry: false, gone: false, n: failures.current });
  }

  /**
   * Held, the picker does not open. Otherwise the input lets go of what it held first, so choosing the same name again
   * (a file saved again since) is reported as a change and the file as it is now is the one sent.
   */
  function openPicker(e: MouseEvent<HTMLInputElement>) {
    if (attempt.current) e.preventDefault();
    else e.currentTarget.value = '';
  }

  /** Says what is wrong with the file under the input, as a new alert; null says nothing. */
  function say(message: string | null) {
    problems.current += 1;
    setProblem(message === null ? null : { message, n: problems.current });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (attempt.current) return;
    const wrong = file ? fileProblem(file) : IMPORT_MESSAGES.noFile;
    if (file && wrong === null) {
      if (seeing) sayFailure(ROLE_MESSAGES.seeingAs);
      else send(file);
      return;
    }
    // Said again, and focus goes to the file control, whose description it is.
    say(wrong);
    setFailure(null);
    input.current?.focus();
  }

  /** Sends the same file again from the alert, which goes with it: focus goes to Upload, held while the file is out. */
  function tryAgain() {
    uploadButton.current?.focus();
    if (seeing) sayFailure(ROLE_MESSAGES.seeingAs);
    else if (file) send(file);
  }

  /** Stops the upload with nothing said; Cancel goes with it, so focus goes to Upload. */
  function cancel() {
    const current = attempt.current;
    if (!current) return;
    uploadButton.current?.focus();
    finish(current);
    current.controller.abort();
  }

  const out = sending !== null;
  const percent = sending && sending.total > 0 ? Math.floor((Math.min(sending.sent, sending.total) / sending.total) * 100) : 0;
  const read = sending !== null && sending.total > 0 && sending.sent >= sending.total;
  const status = sending === null ? (notSent && !sessionEnded ? NOT_SENT : '') : read ? READING_FILE : UPLOADING;

  return (
    <>
      <p className="hint">{IMPORT_HINT}</p>
      <form noValidate onSubmit={submit}>
        <div className="field">
          <label htmlFor={inputId}>File</label>
          <input ref={input} id={inputId} type="file" accept={ACCEPT} aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined}
            {...holdProps(out)} onClick={openPicker} onDrop={out ? (e) => e.preventDefault() : undefined} onChange={choose} />
          {problem ? <p key={problem.n} id={problemId} role="alert" className="field-error">{problem.message}</p> : null}
          {file ? <p className="import-file">{`${file.name}, ${formatBytes(file.size)}`}</p> : null}
        </div>
        {failure ? (
          <div key={failure.n} role="alert" className="form-alert grid-alert import-alert">
            <span>{failure.message}</span>
            {failure.retry ? <button type="button" onClick={tryAgain}>Try again</button> : null}
            {failure.gone ? <Link className="button" to="/apps">Back to your apps</Link> : null}
          </div>
        ) : null}
        <p role="status" className="hint">{status}</p>
        {sending !== null && file ? (
          <p className="upload-status">
            <progress aria-label={uploadingName(file.name)} max={sending.total > 0 ? sending.total : 1} value={sending.total > 0 ? Math.min(sending.sent, sending.total) : 0} />
            <span>{`${percent}%`}</span>
          </p>
        ) : null}
        {out && !screenKept ? <p className="hint">{KEEP_SCREEN_ON}</p> : null}
        <div className="actions">
          <button ref={uploadButton} type="submit" className="primary" {...holdProps(out)}>Upload</button>
          {out ? <button type="button" onClick={cancel}>Cancel upload</button> : null}
        </div>
      </form>
    </>
  );
}
