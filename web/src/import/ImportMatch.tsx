import { useId, useRef, useState, type FormEvent } from 'react';
import { cannotText, columnName, echoCell, IMPORT_MESSAGES, requiredUnmatchedText, type ColumnMatch, type ImportField, type ImportView } from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { holdProps } from '../tables/hold';
import { importFailureText, IMPORTING } from './api';
import { ImportSource } from './ImportSource';
import type { Unread } from './reading';
import { isColumn, isRecord } from './draft';
import { sourceKey } from './sourceControl';
import { useSourceBound } from './useSourceBound';

export { KEPT } from './useSourceBound';

export const CHECKING = 'Checking every line...';
/** In the bar while `Choose another file` lets the import go. */
export const DISCARDING = 'Letting go of this file...';
/** In the bar while the page does not know which source the server holds: Check is held until the import is read. */
export const CHECK_WAITS = 'Check waits until the import has been read again.';
const EXAMPLES_SHOWN = 3;

/** A column's first values that are not empty, as examples: `For example: T-1001, T-1002, T-1003`. */
export const examplesText = (values: readonly string[]): string => {
  const shown = values.filter((v) => v.trim() !== '').slice(0, EXAMPLES_SHOWN).map(echoCell);
  return shown.length > 0 ? `For example: ${shown.join(', ')}` : 'No values in the first lines.';
};
/** Asked before the page is left once the person has changed a choice. */
export const LEAVE_MATCH = 'Leave this page? The columns you matched will be lost.';
export const takenFromText = (field: string, from: string): string => `${field} now takes this column; ${from} is skipped.`;

/** The values of one column in the file's first lines. */
export const columnValues = (sample: readonly (readonly string[])[], column: number): string[] => sample.map((line) => line[column] ?? '');

/** The match the page starts from: one entry for each column, in order, skipped where the view proposes nothing. */
export function startingMatch(view: ImportView): ColumnMatch[] {
  return view.source.columns.map((_, column) => {
    const proposed = view.match?.find((m) => m.column === column);
    return { column, fieldId: proposed?.fieldId ?? null, by: proposed?.by ?? null };
  });
}

/** A column's match, and whether the person chose it (rather than it being proposed). */
interface Entry extends ColumnMatch { own: boolean }
/** The match and the source it was made for: the columns' names, how the file was read, and the source's version. */
export interface Matched { source: string; version: number; columns: readonly string[]; entries: Entry[] }

/**
 * The view's match, for its source: its proposal, or once it was checked the match the person sent with Check, which is
 * hers and is kept as hers through a read of the file again.
 */
export const matchedFor = (view: ImportView): Matched => ({
  source: sourceKey(view), version: view.sourceVersion, columns: view.source.columns,
  entries: startingMatch(view).map((m) => ({ ...m, own: view.check !== null })),
});

/** Whether the page's match differs from what the view holds for the same source: only then is there anything to lose. */
export const matchChanged = (matched: Matched, view: ImportView): boolean => {
  const held = matchedFor(view);
  return matched.source !== held.source
    ? matched.entries.some((e) => e.own)
    : matched.entries.some((e, i) => e.fieldId !== held.entries[i]?.fieldId || e.by !== held.entries[i]?.by);
};

/**
 * The person's own entries (`own`) that outlive a read of the file again: those of every column whose name is in both
 * `columns` (before) and `next` (after) exactly once, each moved to its column's new place, by that place. A name that is
 * a column's letter (`Column G` for the seventh) is a place, so nothing is kept by it.
 */
export function keptByName<E extends { column: number; own: boolean }>(
  columns: readonly string[], entries: readonly E[], next: readonly string[],
): Map<number, E> {
  const once = (names: readonly string[], name: string) => names.indexOf(name) !== -1 && names.indexOf(name) === names.lastIndexOf(name);
  const kept = new Map<number, E>();
  for (const entry of entries) {
    const name = columns[entry.column];
    if (!entry.own || name === undefined || !once(columns, name) || !once(next, name)) continue;
    const column = next.indexOf(name);
    // A column's letter (no name in the file, or none given) is its place, not a name: nothing is kept by it.
    if (name === columnName(entry.column) || name === columnName(column)) continue;
    kept.set(column, { ...entry, column });
  }
  return kept;
}

/**
 * A match for the view's source, made from one for another: the person's own choices are kept for every column whose
 * name is in both files exactly once, wherever it now stands, for a field the view still offers; the other columns take
 * what the view proposes, except a
 * field a kept choice already has. `kept` says whether any choice was kept.
 */
export function rematch(previous: Matched, view: ImportView): { matched: Matched; kept: boolean } {
  const fresh = matchedFor(view);
  const offered = new Map(fieldsOf(view).map((f) => [f.id, f]));
  // A choice is kept only of a field the view still offers, and a link's way of finding its record only while offered.
  const kept = new Map([...keptByName(previous.columns, previous.entries, fresh.columns)].flatMap(([column, entry]) => {
    if (entry.fieldId === null) return [[column, entry] as const];
    const field = offered.get(entry.fieldId);
    if (!field) return [];
    return [[column, { ...entry, by: offeredBy(field, entry.by) }] as const];
  }));
  const keptFields = new Set([...kept.values()].flatMap((e) => (e.fieldId === null ? [] : [e.fieldId])));
  const entries = fresh.entries.map((e) => kept.get(e.column)
    ?? (e.fieldId !== null && keptFields.has(e.fieldId) ? { ...e, fieldId: null, by: null } : e));
  return { matched: { ...fresh, entries }, kept: kept.size > 0 };
}

/** What the person chose of a match, as the tab keeps it: the columns she chose for, each with its field and way. */
export const matchChoices = (matched: Matched): unknown =>
  ({ entries: matched.entries.filter((e) => e.own).map(({ column, fieldId, by }) => ({ column, fieldId, by })) });

/**
 * The view's match with the choices the tab kept for its source put back, each the person's own; a field one of them
 * takes is taken from a column it was proposed for, as choosing it would. Null when any of them does not fit the view as
 * the server now gives it (a column it no longer has, a field it no longer offers, a way of finding a link it does not
 * offer, a field chosen twice): then none is put back.
 */
export function restoredMatch(view: ImportView, kept: unknown): Matched | null {
  if (!isRecord(kept) || !Array.isArray(kept.entries)) return null;
  const fresh = matchedFor(view);
  const offered = new Map(fieldsOf(view).map((f) => [f.id, f]));
  const chosen = new Map<number, Entry>();
  const taken = new Set<string>();
  for (const e of kept.entries as unknown[]) {
    if (!isRecord(e) || !isColumn(e.column, fresh.columns.length) || chosen.has(e.column)) return null;
    const { fieldId, by } = e;
    if (fieldId !== null && (typeof fieldId !== 'string' || !offered.has(fieldId) || taken.has(fieldId))) return null;
    if (by !== null && (typeof by !== 'string' || !(fieldId !== null && offered.get(fieldId)!.link?.by.some((b) => b.fieldId === by)))) return null;
    if (fieldId !== null) taken.add(fieldId);
    chosen.set(e.column, { column: e.column, fieldId, by, own: true });
  }
  const entries = fresh.entries.map((e) => chosen.get(e.column)
    ?? (e.fieldId !== null && taken.has(e.fieldId) ? { ...e, fieldId: null, by: null } : e));
  return { ...fresh, entries };
}

const without = (all: Record<number, string>, column: number): Record<number, string> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => Number(key) !== column));

/**
 * How a link column's text finds its record, as the field now offers it: a way it does not offer is the first it does (the
 * record's name, null, unless that name is hidden from the person); null for a field that is not a link.
 */
export const offeredBy = (field: ImportField | undefined, by: string | null): string | null => {
  const ways = field?.link?.by ?? [];
  return ways.some((b) => b.fieldId === by) ? by : ways[0]?.fieldId ?? null;
};

const fieldsOf = (view: ImportView): ImportField[] => (view.target.kind === 'table' ? view.target.fields : []);

/** The heading and box of the file's first lines, the column heads its columns' names; the box scrolls inside itself. */
export function FirstLines({ view }: { view: ImportView }) {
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
 * fields that take none, the file's first lines, and Check. A field goes to one column at most. The match belongs to the
 * source it was made for: when the import shows another (read again here or anywhere else), it is made again for it.
 */
export function ImportMatch({ view, unread }: { view: ImportView; unread: Unread | null }) {
  const statusId = useId();
  const bar = useBarPadding();
  const [messages, setMessages] = useState<Record<number, string>>({});
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);
  const bound = useSourceBound(view, {
    make: matchedFor, remake: (previous, next) => { const { matched, kept } = rematch(previous, next); return { made: matched, kept }; },
    // What was said of the old columns goes; a check then out says what became of it when it is answered.
    onAdopt: () => { setMessages({}); setFailure(null); },
    dirty: (made) => matchChanged(made, view), leaveQuestion: LEAVE_MATCH, choices: matchChoices, restore: restoredMatch,
    checkFailed: (err, stillCurrent) => failed(err, true, stillCurrent), discardFailed: (err) => failed(err, false, true),
  }, unread);
  const { state: matched, put, say, notice, locked } = bound;

  const match = matched.entries;
  const fields = fieldsOf(view);
  const cannot = view.target.kind === 'table' ? view.target.cannot : [];
  const byId = new Map(fields.map((f) => [f.id, f]));
  const allSkipped = match.every((m) => m.fieldId === null);
  const unmatched = fields.filter((f) => f.required && !match.some((m) => m.fieldId === f.id)).map((f) => f.name);
  const status = bound.importing ? IMPORTING : bound.sending === 'check' ? CHECKING : bound.sending === 'discard' ? DISCARDING
    : bound.inDoubt ? CHECK_WAITS : allSkipped ? IMPORT_MESSAGES.nothingMatched
      : unmatched.length > 0 ? requiredUnmatchedText(unmatched) : '';

  function choose(column: number, fieldId: string | null) {
    if (locked) return;
    const from = fieldId === null ? undefined : match.find((m) => m.fieldId === fieldId && m.column !== column);
    put((all) => ({ ...all, entries: all.entries.map((m) => {
      if (m.column === column) return { column, fieldId, by: null, own: true };
      if (from && m.column === from.column) return { ...m, fieldId: null, by: null, own: true };
      return m;
    }) }));
    if (from) say(takenFromText(byId.get(fieldId!)!.name, matched.columns[from.column] ?? ''));
    setMessages((all) => without(from ? without(all, from.column) : all, column));
  }

  function chooseBy(column: number, by: string | null) {
    if (locked) return;
    put((all) => ({ ...all, entries: all.entries.map((m) => (m.column === column ? { ...m, by, own: true } : m)) }));
    setMessages((all) => without(all, column));
  }

  /** `stillCurrent` says the failed request was made for the source the page holds now: messages about its columns are dropped otherwise. */
  function failed(err: unknown, fieldMessages: boolean, stillCurrent: boolean) {
    // A session that ended says nothing here: the sign-in dialog is over the page, and Check can be pressed again after.
    if (isSessionEnded(err)) return;
    const atColumns: Record<number, string> = {};
    const others: string[] = [];
    if (fieldMessages && err instanceof ApiFailure && stillCurrent) {
      for (const [key, message] of Object.entries(err.fields ?? {})) {
        const column = /^match\.(\d+)$/.exec(key);
        if (column && Number(column[1]) < match.length) atColumns[Number(column[1])] = message;
        else others.push(message);
      }
    }
    if (fieldMessages) setMessages(atColumns);
    failures.current += 1;
    const forAnother = fieldMessages && !stillCurrent && err instanceof ApiFailure && err.fields !== undefined;
    setFailure({ message: forAnother ? IMPORT_MESSAGES.sourceChanged : others.length > 0 ? others.join(' ') : importFailureText(err), n: failures.current });
  }

  function check(e: FormEvent) {
    e.preventDefault();
    if (allSkipped || locked) return;
    // What a check before it failed with goes as this one goes out.
    setFailure(null);
    // Only fields the page offers are sent, as the lists show them.
    bound.check((made) => ({ match: made.entries.map((m) => {
      const field = m.fieldId === null ? undefined : byId.get(m.fieldId);
      return { column: m.column, fieldId: field ? field.id : null, by: offeredBy(field, m.by) };
    }) }));
  }

  return (
    <>
      <ImportSource view={view} {...bound.sourceProps} />
      <form className="import-match" noValidate onSubmit={check}>
        <ol className="design-lines">
          {view.source.columns.map((name, column) => (
            <li key={column}>
              <ColumnPart name={name} examples={examplesText(columnValues(view.source.sample, column))} fields={fields}
                entry={match[column] ?? { column, fieldId: null, by: null }} message={messages[column]} held={locked}
                onField={(fieldId) => choose(column, fieldId)} onBy={(by) => chooseBy(column, by)} />
            </li>
          ))}
        </ol>
        <p role="status" className="hint">{notice ? <span key={notice.n}>{notice.text}</span> : null}</p>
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
            <button type="submit" className="primary" aria-describedby={allSkipped ? statusId : undefined} {...holdProps(locked || allSkipped)}>Check</button>
            <button type="button" {...holdProps(locked)} onClick={() => bound.chooseAnother()}>Choose another file</button>
          </div>
        </div>
      </form>
      {bound.prompt}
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
  const by = offeredBy(field, entry.by);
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
          <select id={`${id}-by`} value={by ?? ''} {...hold} onChange={(e) => { if (!held) onBy(e.target.value === '' ? null : e.target.value); }}>
            {field.link.by.map((b) => <option key={b.fieldId ?? ''} value={b.fieldId ?? ''}>{b.name}</option>)}
          </select>
        </div>
      ) : null}
    </fieldset>
  );
}
