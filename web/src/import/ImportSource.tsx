import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import {
  importKey, READING_FILE, readImportAgain, setImportSource, SOURCE_UNSURE, type CsvSeparator, type ImportViewWithSeparator,
} from './api';

export const REMATCHED = 'The file was read again and its columns matched afresh.';
/** What a CSV file was read with, in words, and the choices of another. */
export const SEPARATOR_TEXT: Record<CsvSeparator, string> = {
  ',': 'Values in this file are separated by commas.',
  ';': 'Values in this file are separated by semicolons.',
  '\t': 'Values in this file are separated by tabs.',
};
export const SEPARATED_BY = 'Separated by';
const SEPARATOR_NAMES: [CsvSeparator, string][] = [[',', 'Commas'], [';', 'Semicolons'], ['\t', 'Tabs']];

/** How the file is read, as the person last asked for it. */
interface Reading { sheet: number; firstLineNames: boolean; separator: CsvSeparator | null }

/** A refusal's words: the messages it gives for the request's own values when it gives any, else its message. */
function refusalText(err: unknown): string {
  const fields = err instanceof ApiFailure ? Object.values(err.fields ?? {}) : [];
  return fields.length > 0 ? fields.join(' ') : failureMessage(err);
}

/** A refusal the server stated in its own words: the file was not read again. Anything else may have been. */
const statedRefusal = (err: unknown): boolean => err instanceof ApiFailure && err.status >= 400 && err.status < 500;

/** The separator a CSV file was read with; null for a workbook, and for an answer that leaves it out. */
export const separatorOf = (view: ImportViewWithSeparator): CsvSeparator | null =>
  (view.source.format === 'csv' ? view.source.separator ?? null : null);

/**
 * How the file is read: which sheet, whether its first line is names, and for a CSV file what its values are separated
 * by. A change reads the file again. `onRead` is given the new view and returns what the status line says of it
 * (`REMATCHED` when it returns nothing); `onReading` is told when a read starts and ends. While a read is out (or `held`),
 * every control is held and keeps focus; a refusal is said in a fresh alert and the controls go back to what the import
 * still is. A session that ends meanwhile keeps what was asked for, and the read is sent again once signed in.
 */
export function ImportSource({ view, held, onRead, onReading, elsewhere = 0 }: {
  view: ImportViewWithSeparator; held: boolean; onRead(view: ImportViewWithSeparator): string | void; onReading?(reading: boolean): void;
  /** Counts the sources that came from elsewhere: each takes away what the status line said of this part's own read. */
  elsewhere?: number;
}) {
  const queryClient = useQueryClient();
  const { sessionEnded } = useAuth();
  const id = useId();
  const { source } = view;
  const separator = separatorOf(view);
  // What was asked for while its read is out, or while it waits for the person to sign in again; the controls show it.
  const [asked, setAsked] = useState<Reading | null>(null);
  // A read answered by a session that ended: sent again once, when the session is back (seen ended, then not).
  const [waiting, setWaiting] = useState<{ reading: Reading; seenEnded: boolean } | null>(null);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);
  const out = useRef(false);
  // After a read of the file again whose answer was lost: the import being read again (`out`), or that read failed.
  // A failed read of the import again is said under `n`; `Try again` reads it once more.
  const [unsure, setUnsureState] = useState<{ out: boolean; n: number | null } | null>(null);
  // The same, ahead of the draw: whether a read sent now was sent while the source was unsure.
  const unsureNow = useRef(false);
  const setUnsure = (next: { out: boolean; n: number | null } | null | ((last: { out: boolean; n: number | null } | null) => { out: boolean; n: number | null })) => {
    unsureNow.current = typeof next === 'function' ? true : next !== null;
    setUnsureState(next);
  };
  const tick = useRef<HTMLInputElement>(null);

  const shown: Reading = asked ?? { sheet: source.sheet, firstLineNames: source.firstLineNames, separator };
  const hold = holdProps(held || asked !== null || unsure?.out === true);

  const heard = useRef(elsewhere);
  useEffect(() => {
    if (heard.current === elsewhere) return;
    heard.current = elsewhere;
    setStatus('');
  }, [elsewhere]);

  useEffect(() => {
    if (!waiting) return;
    if (sessionEnded) {
      if (!waiting.seenEnded) setWaiting({ ...waiting, seenEnded: true });
    } else if (waiting.seenEnded) {
      setWaiting(null);
      send(waiting.reading);
    }
  }, [sessionEnded, waiting]);

  function send(reading: Reading) {
    out.current = true;
    setAsked(reading);
    setFailure(null);
    setStatus(READING_FILE);
    onReading?.(true);
    // Unsure which source the server holds: only an answer that gives the import clears that.
    const wasUnsure = unsureNow.current;
    const input = { sheet: reading.sheet, firstLineNames: reading.firstLineNames, ...(reading.separator !== null ? { separator: reading.separator } : {}) };
    void (async () => {
      // A session that ended keeps what was asked for, held; a lost answer holds the page until the import is read again.
      let keepAsked = false;
      let keepReading = false;
      try {
        const answer = await setImportSource(view.id, input);
        // A read of the import still out would put the source it had back over this one.
        await queryClient.cancelQueries({ queryKey: importKey(view.id) });
        // The page takes the answer before the import's other readers see it, so it is taken as this part's own read.
        const said = onRead(answer) || REMATCHED;
        queryClient.setQueryData(importKey(view.id), answer);
        setUnsure(null);
        setStatus(said);
      } catch (err) {
        setStatus('');
        if (isSessionEnded(err)) {
          // Nothing is said here: the sign-in dialog is over the page.
          keepAsked = true;
          keepReading = true;
          setWaiting({ reading, seenEnded: false });
          return;
        }
        failures.current += 1;
        setFailure({ message: refusalText(err), n: failures.current });
        // No answer, or one the server did not explain: the file may have been read again all the same. Until the
        // import is read again, nothing can tell which columns a match is for.
        // A stated refusal says only that this read was not made: one before it, unanswered, may have been.
        if (!statedRefusal(err) || wasUnsure) {
          setAsked(null);
          keepReading = !(await readAgain());
        }
      } finally {
        out.current = false;
        if (!keepAsked) setAsked(null);
        if (!keepReading) onReading?.(false);
      }
    })();
  }

  /** Reads the import again after an answer that was lost; true once it has been. Until then Check is held. */
  async function readAgain(): Promise<boolean> {
    setUnsure((last) => ({ out: true, n: last?.n ?? null }));
    setStatus(READING_FILE);
    const fresh = await readImportAgain(queryClient, view.id);
    setStatus('');
    if (fresh) {
      setUnsure(null);
      return true;
    }
    failures.current += 1;
    setUnsure({ out: false, n: failures.current });
    return false;
  }

  /** `Try again` beside the alert: reads the import again; once read, the page may check, and focus goes to the tick. */
  function tryReading() {
    if (!unsure || unsure.out) return;
    void readAgain().then((read) => {
      if (!read) return;
      tick.current?.focus();
      onReading?.(false);
    });
  }

  function read(next: Partial<Reading>) {
    if (held || out.current || asked !== null || unsure?.out) return;
    send({ ...shown, ...next });
  }

  return (
    <fieldset className="import-source">
      <legend>The file</legend>
      {source.sheets.length > 1 ? (
        <div className="field">
          <label htmlFor={`${id}-sheet`}>Sheet</label>
          <select id={`${id}-sheet`} value={shown.sheet} {...hold} onChange={(e) => read({ sheet: Number(e.target.value) })}>
            {source.sheets.map((name, index) => <option key={index} value={index}>{name}</option>)}
          </select>
        </div>
      ) : null}
      {separator !== null && shown.separator !== null ? (
        <div className="field">
          <p className="hint">{SEPARATOR_TEXT[separator]}</p>
          <label htmlFor={`${id}-separator`}>{SEPARATED_BY}</label>
          <select id={`${id}-separator`} value={shown.separator} {...hold} onChange={(e) => read({ separator: e.target.value as CsvSeparator })}>
            {SEPARATOR_NAMES.map(([value, name]) => <option key={name} value={value}>{name}</option>)}
          </select>
        </div>
      ) : null}
      <label className="check">
        <input ref={tick} type="checkbox" checked={shown.firstLineNames} {...hold} onChange={(e) => read({ firstLineNames: e.target.checked })} />
        The first line holds the names of the columns
      </label>
      {failure ? <p key={failure.n} role="alert" className="form-alert">{failure.message}</p> : null}
      {unsure && unsure.n !== null ? (
        // The button stays the same element through a failure again, so focus stays on it.
        <div className="form-alert grid-alert import-alert">
          <span key={unsure.n} role="alert">{SOURCE_UNSURE}</span>
          <button type="button" {...holdProps(unsure.out)} onClick={tryReading}>Try again</button>
        </div>
      ) : null}
      <p role="status" className="hint">{status}</p>
    </fieldset>
  );
}
