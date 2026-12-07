import { useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { importKey, setImportSource, type CsvSeparator, type ImportViewWithSeparator } from './api';
import { READING_FILE } from './ImportStart';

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

/**
 * How the file is read: which sheet, whether its first line is names, and for a CSV file what its values are separated
 * by. A change reads the file again; `onRead` is given the new view, and `onReading` is told when a read starts and ends. While a read is out (or `held`), every control is
 * held and keeps focus; a refusal is said in a fresh alert and the controls go back to what the import still is.
 */
export function ImportSource({ view, held, onRead, onReading }: {
  view: ImportViewWithSeparator; held: boolean; onRead(view: ImportViewWithSeparator): void; onReading?(reading: boolean): void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const { source } = view;
  // What was asked for while its read is out; the controls show it until the answer.
  const [asked, setAsked] = useState<Reading | null>(null);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);
  const out = useRef(false);

  const shown: Reading = asked ?? { sheet: source.sheet, firstLineNames: source.firstLineNames, separator: source.separator };
  const hold = holdProps(held || asked !== null);

  function read(next: Partial<Reading>) {
    if (held || out.current) return;
    const reading = { ...shown, ...next };
    out.current = true;
    setAsked(reading);
    setFailure(null);
    setStatus(READING_FILE);
    onReading?.(true);
    const input = { sheet: reading.sheet, firstLineNames: reading.firstLineNames, ...(reading.separator !== null ? { separator: reading.separator } : {}) };
    setImportSource(view.id, input).then((answer) => {
      queryClient.setQueryData(importKey(view.id), answer);
      setStatus(REMATCHED);
      onRead(answer);
    }, (err: unknown) => {
      setStatus('');
      // A session that ended says nothing here: the sign-in dialog is over the page.
      if (isSessionEnded(err)) return;
      failures.current += 1;
      setFailure({ message: refusalText(err), n: failures.current });
    }).finally(() => {
      out.current = false;
      setAsked(null);
      onReading?.(false);
    });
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
      {shown.separator !== null ? (
        <div className="field">
          <p className="hint">{SEPARATOR_TEXT[source.separator ?? shown.separator]}</p>
          <label htmlFor={`${id}-separator`}>{SEPARATED_BY}</label>
          <select id={`${id}-separator`} value={shown.separator} {...hold} onChange={(e) => read({ separator: e.target.value as CsvSeparator })}>
            {SEPARATOR_NAMES.map(([value, name]) => <option key={name} value={value}>{name}</option>)}
          </select>
        </div>
      ) : null}
      <label className="check">
        <input type="checkbox" checked={shown.firstLineNames} {...hold} onChange={(e) => read({ firstLineNames: e.target.checked })} />
        The first line holds the names of the columns
      </label>
      {failure ? <p key={failure.n} role="alert" className="form-alert">{failure.message}</p> : null}
      <p role="status" className="hint">{status}</p>
    </fieldset>
  );
}
