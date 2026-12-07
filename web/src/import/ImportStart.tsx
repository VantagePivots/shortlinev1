import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { fileExtension, formatBytes } from '@shortline/shared/files';
import { IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { designsApp, rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { APPS_KEY } from '../apps/AppListPage';
import { isSessionEnded } from '../auth/session';
import { postFile, UploadCancelled } from '../files/transport';
import { holdProps } from '../tables/hold';
import { failureMessage, mayGoThroughAgain } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchTable, tableKey } from '../tables/useRecords';
import { ARRIVED, importKey, importPage, importUploadPath, type ImportPlace, type ImportViewWithSeparator } from './api';
import { ReadFailure, useArrived, useFocusOnce, useReadAgain } from './ImportPage';

export const IMPORT_HINT = `Choose a .csv or .xlsx file of up to ${IMPORT_LIMITS.maxFileBytes / 1_048_576} MB and ${
  IMPORT_LIMITS.maxLines.toLocaleString('en-US')} lines. Nothing is added until you have checked it.`;
export const READING_FILE = 'Reading the file...';
export const uploadingText = (percent: number): string => `Uploading... ${percent}%`;
/** Said while a file is sent where the browser cannot keep the screen on, or will not: a locked phone stops the upload. */
export const KEEP_SCREEN_ON = 'Keep this page open and the screen on until the upload has finished.';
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
  if (table.data) {
    const def = table.data;
    const back = { to: `/tables/${seg(def.id)}`, label: `Back to ${def.name}` };
    return (
      <StartPage back={back} title={`Import records into ${def.name}`} focusHeading={arrived || read.retried}>
        {rightsOf(def).add ? <UploadForm place={{ tableId: def.id }} /> : <p>{ROLE_MESSAGES.cantAdd}</p>}
      </StartPage>
    );
  }
  if (table.error instanceof ApiFailure && table.error.code === 'not_found') return <NotFound what="table" backTo="/" backLabel="Back to your apps" />;
  if (read.failure) return <ReadFailure title="Import records" failure={read.failure} onRetry={read.readAgain} />;
  return <p role="status" className="page">{LOADING_TABLE}</p>;
}

/** A new table of an app: for someone who may design it, judged from the apps list as every design page is. */
function AppStart({ appId, arrived }: { appId: string; arrived: boolean }) {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const read = useReadAgain(apps);
  if (apps.data) {
    if (!designsApp(apps.data, appId)) {
      // An app the reader holds no place in is not there for them; in one they hold a role in, this page is not.
      const held = apps.data.some((a) => a.id === appId);
      return <NotFound what={held ? 'page' : 'app'} backTo="/" backLabel="Back to your apps" />;
    }
    const app = apps.data.find((a) => a.id === appId);
    const back = { to: `/apps/${seg(appId)}`, label: app ? `Back to ${app.name}` : 'Back to the app' };
    return (
      <StartPage back={back} title="New table from a file" focusHeading={arrived || read.retried}>
        <UploadForm place={{ appId }} />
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

interface ScreenLock { release(): Promise<void> }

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

const letGo = (lock: Promise<ScreenLock | null> | null) => {
  void lock?.then((held) => held?.release().catch(() => undefined));
};

/** One upload while it is out: stopped by its controller, and the screen lock it asked for. */
interface Attempt { controller: AbortController; lock: Promise<ScreenLock | null> | null }

/**
 * The file input and Upload. While the file is sent, Upload and the input are held, the status line says how much has
 * gone and then that the file is being read, and `Cancel upload` stops it. Leaving the page stops it too. A failure is a
 * fresh alert, with `Try again` when the same file may go through again; the file stays chosen.
 */
function UploadForm({ place }: { place: ImportPlace }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const inputId = useId();
  const problemId = `${inputId}-problem`;
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Bytes sent of how many while the file is out; null otherwise.
  const [sending, setSending] = useState<{ sent: number; total: number } | null>(null);
  const [screenKept, setScreenKept] = useState(false);
  const [failure, setFailure] = useState<{ message: string; retry: boolean; n: number } | null>(null);
  // Each failure is a new alert element, so the same words are said again.
  const failures = useRef(0);
  const attempt = useRef<Attempt | null>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);

  // Leaving the page stops the upload and lets the screen go.
  useEffect(() => () => {
    const current = attempt.current;
    if (!current) return;
    attempt.current = null;
    current.controller.abort();
    letGo(current.lock);
  }, []);

  function finish(current: Attempt) {
    attempt.current = null;
    letGo(current.lock);
    setSending(null);
  }

  function send(chosen: File) {
    if (attempt.current) return;
    const current: Attempt = { controller: new AbortController(), lock: keepScreenOn() };
    attempt.current = current;
    setFailure(null);
    setSending({ sent: 0, total: chosen.size });
    setScreenKept(current.lock !== null);
    void current.lock?.then((held) => { if (!held && attempt.current === current) setScreenKept(false); });
    postFile<ImportViewWithSeparator>(importUploadPath(place), chosen, null, {
      signal: current.controller.signal,
      onProgress: (sent, total) => { if (attempt.current === current) setSending({ sent, total }); },
    }).then((view) => {
      if (attempt.current !== current) return;
      finish(current);
      queryClient.setQueryData(importKey(view.id), view);
      navigate(importPage(view.id), { state: ARRIVED });
    }, (err: unknown) => {
      // Cancelled, or the page left: nothing is said.
      if (attempt.current !== current) return;
      finish(current);
      if (err instanceof UploadCancelled || isSessionEnded(err)) return;
      failures.current += 1;
      setFailure({ message: failureMessage(err), retry: mayGoThroughAgain(err), n: failures.current });
    });
  }

  function choose(e: ChangeEvent<HTMLInputElement>) {
    if (attempt.current) return;
    const next = e.target.files?.[0] ?? null;
    setFile(next);
    setProblem(next ? fileProblem(next) : null);
    setFailure(null);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (attempt.current) return;
    if (!file) {
      setProblem(IMPORT_MESSAGES.noFile);
      return;
    }
    if (fileProblem(file) === null) send(file);
  }

  /** Sends the same file again from the alert, which goes with it: focus goes to Upload, held while the file is out. */
  function tryAgain() {
    uploadButton.current?.focus();
    if (file) send(file);
  }

  /** Stops the upload with nothing said; Cancel goes with it, so focus goes to Upload. */
  function cancel() {
    const current = attempt.current;
    if (!current) return;
    uploadButton.current?.focus();
    finish(current);
    current.controller.abort();
  }

  const held = sending !== null;
  const percent = sending && sending.total > 0 ? Math.floor((Math.min(sending.sent, sending.total) / sending.total) * 100) : 0;
  const status = sending === null ? '' : sending.total > 0 && sending.sent >= sending.total ? READING_FILE : uploadingText(percent);

  return (
    <>
      <p className="hint">{IMPORT_HINT}</p>
      <form noValidate onSubmit={submit}>
        <div className="field">
          <label htmlFor={inputId}>File</label>
          <input id={inputId} type="file" accept={ACCEPT} aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined}
            {...holdProps(held)} onChange={choose} />
          {problem ? <p id={problemId} className="field-error">{problem}</p> : null}
          {file ? <p className="import-file">{`${file.name}, ${formatBytes(file.size)}`}</p> : null}
        </div>
        {failure ? (
          <div key={failure.n} role="alert" className="form-alert grid-alert import-alert">
            <span>{failure.message}</span>
            {failure.retry ? <button type="button" onClick={tryAgain}>Try again</button> : null}
          </div>
        ) : null}
        <p role="status" className="hint">{status}</p>
        {held && !screenKept ? <p className="hint">{KEEP_SCREEN_ON}</p> : null}
        <div className="actions">
          <button ref={uploadButton} type="submit" className="primary" {...holdProps(held)}>Upload</button>
          {held ? <button type="button" onClick={cancel}>Cancel upload</button> : null}
        </div>
      </form>
    </>
  );
}
