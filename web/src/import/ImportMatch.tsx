import { useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  cannotText, echoCell, IMPORT_MESSAGES, requiredUnmatchedText, type ColumnMatch, type ImportField,
} from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import {
  ARRIVED, checkImport, discardImport, importCheckPage, importKey, importStartPage, type ImportPlace, type ImportViewWithSeparator,
} from './api';
import { ImportSource } from './ImportSource';

export const CHECKING = 'Checking every line...';
const EXAMPLES_SHOWN = 3;

/** A column's first values that are not empty, as examples: `For example: T-1001, T-1002, T-1003`. */
export const examplesText = (values: readonly string[]): string => {
  const shown = values.filter((v) => v.trim() !== '').slice(0, EXAMPLES_SHOWN).map(echoCell);
  return shown.length > 0 ? `For example: ${shown.join(', ')}` : 'No values in the first lines.';
};
export const takenFromText = (field: string, from: string): string => `${field} now takes this column; ${from} is skipped.`;

/** The values of one column in the file's first lines. */
export const columnValues = (sample: readonly (readonly string[])[], column: number): string[] => sample.map((line) => line[column] ?? '');

/** The match the page starts from: one entry for each column, in order, skipped where the view proposes nothing. */
export function startingMatch(view: ImportViewWithSeparator): ColumnMatch[] {
  return view.source.columns.map((_, column) => {
    const proposed = view.match?.find((m) => m.column === column);
    return { column, fieldId: proposed?.fieldId ?? null, by: proposed?.by ?? null };
  });
}

const without = (all: Record<number, string>, column: number): Record<number, string> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => Number(key) !== column));

const fieldsOf = (view: ImportViewWithSeparator): ImportField[] => (view.target.kind === 'table' ? view.target.fields : []);

/** Where `Choose another file` goes: choosing a file again for the same table, or the same app's new table. */
export const placeOf = (view: ImportViewWithSeparator): ImportPlace =>
  (view.target.kind === 'table' ? { tableId: view.target.tableId } : { appId: view.appId });

/** The heading and box of the file's first lines, the column heads its columns' names; the box scrolls inside itself. */
export function FirstLines({ view }: { view: ImportViewWithSeparator }) {
  const id = useId();
  return (
    <>
      <h2 id={id}>First lines of the file</h2>
      <div className="grid-scroll import-lines">
        <table className="grid" aria-labelledby={id}>
          <thead>
            <tr>{view.source.columns.map((name, i) => <th key={i} scope="col">{name}</th>)}</tr>
          </thead>
          <tbody>
            {view.source.sample.map((line, n) => (
              <tr key={n}>{view.source.columns.map((_, i) => <td key={i}>{echoCell(line[i] ?? '')}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/**
 * Matching a file's columns to a table's fields: how the file is read, a part for each column with where it goes, the
 * fields that take none, the file's first lines, and Check. A field goes to one column at most.
 */
export function ImportMatch({ view }: { view: ImportViewWithSeparator }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const statusId = useId();
  const bar = useBarPadding();
  const [match, setMatch] = useState(() => startingMatch(view));
  // The latest field taken from another column, each a new piece of text so the same words are said again.
  const [taken, setTaken] = useState<{ text: string; n: number } | null>(null);
  const [sending, setSending] = useState<'check' | 'discard' | null>(null);
  const out = useRef(false);
  const [reading, setReading] = useState(false);
  const [messages, setMessages] = useState<Record<number, string>>({});
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);

  const fields = fieldsOf(view);
  const cannot = view.target.kind === 'table' ? view.target.cannot : [];
  const byId = new Map(fields.map((f) => [f.id, f]));
  const held = sending !== null;
  const allSkipped = match.every((m) => m.fieldId === null);
  const unmatched = fields.filter((f) => f.required && !match.some((m) => m.fieldId === f.id)).map((f) => f.name);
  const status = sending === 'check' ? CHECKING
    : allSkipped ? IMPORT_MESSAGES.nothingMatched
      : unmatched.length > 0 ? requiredUnmatchedText(unmatched) : '';

  function choose(column: number, fieldId: string | null) {
    if (held) return;
    const from = fieldId === null ? undefined : match.find((m) => m.fieldId === fieldId && m.column !== column);
    setMatch((all) => all.map((m) => {
      if (m.column === column) return { column, fieldId, by: null };
      if (from && m.column === from.column) return { ...m, fieldId: null, by: null };
      return m;
    }));
    if (from) setTaken((last) => ({ text: takenFromText(byId.get(fieldId!)!.name, view.source.columns[from.column] ?? ''), n: (last?.n ?? 0) + 1 }));
    setMessages((all) => without(all, column));
  }

  function chooseBy(column: number, by: string | null) {
    if (held) return;
    setMatch((all) => all.map((m) => (m.column === column ? { ...m, by } : m)));
    setMessages((all) => without(all, column));
  }

  function failed(err: unknown, fieldMessages: boolean) {
    // A session that ended says nothing here: the sign-in dialog is over the page, and Check can be pressed again after.
    if (isSessionEnded(err)) return;
    const atColumns: Record<number, string> = {};
    const others: string[] = [];
    if (fieldMessages && err instanceof ApiFailure) {
      for (const [key, message] of Object.entries(err.fields ?? {})) {
        const column = /^match\.(\d+)$/.exec(key);
        if (column && Number(column[1]) < match.length) atColumns[Number(column[1])] = message;
        else others.push(message);
      }
    }
    if (fieldMessages) setMessages(atColumns);
    failures.current += 1;
    setFailure({ message: others.length > 0 ? others.join(' ') : failureMessage(err), n: failures.current });
  }

  function check(e: FormEvent) {
    e.preventDefault();
    if (out.current || reading || allSkipped) return;
    out.current = true;
    setSending('check');
    const sent = match.map((m) => ({ column: m.column, fieldId: m.fieldId, by: m.fieldId !== null && byId.get(m.fieldId)?.type === 'link' ? m.by : null }));
    checkImport(view.id, { match: sent }).then((answer) => {
      queryClient.setQueryData(importKey(view.id), answer);
      navigate(importCheckPage(view.id), { state: ARRIVED });
    }, (err: unknown) => failed(err, true)).finally(() => {
      out.current = false;
      setSending(null);
    });
  }

  /** Lets the import go and goes back to choosing a file; one already gone counts as let go. */
  function chooseAnother() {
    if (out.current || reading) return;
    out.current = true;
    setSending('discard');
    const leave = () => navigate(importStartPage(placeOf(view)), { state: ARRIVED });
    discardImport(view.id).then(leave, (err: unknown) => {
      if (err instanceof ApiFailure && err.code === 'not_found') leave();
      else failed(err, false);
    }).finally(() => {
      out.current = false;
      setSending(null);
    });
  }

  function read(next: ImportViewWithSeparator) {
    setMatch(startingMatch(next));
    setMessages({});
    setTaken(null);
    setFailure(null);
  }

  return (
    <>
      <ImportSource view={view} held={held} onRead={read} onReading={setReading} />
      <form className="import-match" noValidate onSubmit={check}>
        <ol className="design-lines">
          {view.source.columns.map((name, column) => (
            <li key={column}>
              <ColumnPart name={name} examples={examplesText(columnValues(view.source.sample, column))} fields={fields}
                entry={match[column] ?? { column, fieldId: null, by: null }} message={messages[column]} held={held || reading}
                onField={(fieldId) => choose(column, fieldId)} onBy={(by) => chooseBy(column, by)} />
            </li>
          ))}
        </ol>
        <p role="status" className="hint">{taken ? <span key={taken.n}>{taken.text}</span> : null}</p>
        {cannot.length > 0 ? (
          <ul className="import-cannot">
            {cannot.map((c) => <li key={c.name}>{cannotText(c.name, c.why)}</li>)}
          </ul>
        ) : null}
        <FirstLines view={view} />
        <div ref={bar} className="design-actions">
          {failure ? <p key={failure.n} role="alert" className="form-alert save-alert">{failure.message}</p> : null}
          <p id={statusId} role="status" className="hint list-problem">{status}</p>
          <div className="actions">
            <button type="submit" className="primary" aria-describedby={allSkipped ? statusId : undefined} {...holdProps(held || reading || allSkipped)}>Check</button>
            <button type="button" {...holdProps(held || reading)} onClick={chooseAnother}>Choose another file</button>
          </div>
        </div>
      </form>
    </>
  );
}

interface ColumnPartProps {
  name: string;
  examples: string;
  fields: ImportField[];
  entry: ColumnMatch;
  /** The server's message about this column's match, from the last check. */
  message: string | undefined;
  /** A request is out: the lists keep focus but take no change. */
  held: boolean;
  onField(fieldId: string | null): void;
  onBy(by: string | null): void;
}

/** One column: its name, examples of its values, the field it goes into, and for a link how its text finds the record. */
function ColumnPart({ name, examples, fields, entry, message, held, onField, onBy }: ColumnPartProps) {
  const id = useId();
  const messageId = `${id}-message`;
  const field = entry.fieldId === null ? undefined : fields.find((f) => f.id === entry.fieldId);
  const hold = holdProps(held);
  return (
    <fieldset className="design-line import-column">
      <legend>{name}</legend>
      <p className="hint">{examples}</p>
      <div className="field">
        <label htmlFor={`${id}-field`}>Goes into</label>
        <select id={`${id}-field`} value={entry.fieldId ?? ''} aria-invalid={message ? true : undefined} aria-describedby={message ? messageId : undefined}
          {...hold} onChange={(e) => { if (!held) onField(e.target.value === '' ? null : e.target.value); }}>
          <option value="">Skip this column</option>
          {fields.map((f) => <option key={f.id} value={f.id}>{f.required ? `${f.name} (required)` : f.name}</option>)}
        </select>
        {message ? <p id={messageId} className="field-error">{message}</p> : null}
      </div>
      {field?.link ? (
        <div className="field">
          <label htmlFor={`${id}-by`}>{`Find the ${field.link.tableName} record by`}</label>
          <select id={`${id}-by`} value={entry.by ?? ''} {...hold} onChange={(e) => { if (!held) onBy(e.target.value === '' ? null : e.target.value); }}>
            {field.link.by.map((b) => <option key={b.fieldId ?? ''} value={b.fieldId ?? ''}>{b.name}</option>)}
          </select>
        </div>
      ) : null}
    </fieldset>
  );
}
