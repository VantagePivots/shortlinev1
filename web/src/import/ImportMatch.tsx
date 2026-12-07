import { useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  cannotText, columnName, echoCell, IMPORT_MESSAGES, requiredUnmatchedText, type ColumnMatch, type ImportCheckInput, type ImportField,
} from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import {
  ARRIVED, checkImport, discardImport, importCheckPage, importKey, importStartPage, readImportAgain, SOURCE_CHANGED, type ImportCheckInputWithVersion,
  type ImportPlace, type ImportViewWithSeparator,
} from './api';
import { ImportSource, REMATCHED, separatorOf } from './ImportSource';

export const CHECKING = 'Checking every line...';
const EXAMPLES_SHOWN = 3;

/** A column's first values that are not empty, as examples: `For example: T-1001, T-1002, T-1003`. */
export const examplesText = (values: readonly string[]): string => {
  const shown = values.filter((v) => v.trim() !== '').slice(0, EXAMPLES_SHOWN).map(echoCell);
  return shown.length > 0 ? `For example: ${shown.join(', ')}` : 'No values in the first lines.';
};
/** Said when the file was read again and some of the person's own choices were kept. */
export const KEPT = 'The file was read again. Your choices are kept for columns with the same name; check the others.';
/** Asked before the page is left once the person has changed a choice. */
export const LEAVE_MATCH = 'Leave this page? The columns you matched will be lost.';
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

/** A column's match, and whether the person chose it (rather than it being proposed). */
interface Entry extends ColumnMatch { own: boolean }
/** The match and the source it was made for: the columns' names, how the file was read, and the source's version. */
export interface Matched { source: string; version: number | undefined; columns: readonly string[]; entries: Entry[] }

/** What a match belongs to: the source's version, the sheet, the first-line choice, the separator and the columns' names. */
export const sourceKey = (view: ImportViewWithSeparator): string =>
  JSON.stringify([view.sourceVersion ?? null, view.source.sheet, view.source.firstLineNames, separatorOf(view), view.source.columns]);

/** The view's own proposal, for its source. */
export const matchedFor = (view: ImportViewWithSeparator): Matched => ({
  source: sourceKey(view), version: view.sourceVersion, columns: view.source.columns,
  entries: startingMatch(view).map((m) => ({ ...m, own: false })),
});

/** What a check sends of the source its match or fields were made for: its version, when the import gives one. */
export const versionOf = (version: number | undefined) => (version === undefined ? {} : { sourceVersion: version });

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
export function rematch(previous: Matched, view: ImportViewWithSeparator): { matched: Matched; kept: boolean } {
  const fresh = matchedFor(view);
  const offered = new Map(fieldsOf(view).map((f) => [f.id, f]));
  // A choice is kept only of a field the view still offers, and a link's way of finding its record only while offered.
  const kept = new Map([...keptByName(previous.columns, previous.entries, fresh.columns)].flatMap(([column, entry]) => {
    if (entry.fieldId === null) return [[column, entry] as const];
    const field = offered.get(entry.fieldId);
    if (!field) return [];
    const by = entry.by !== null && field.link?.by.some((b) => b.fieldId === entry.by) ? entry.by : null;
    return [[column, { ...entry, by }] as const];
  }));
  const keptFields = new Set([...kept.values()].flatMap((e) => (e.fieldId === null ? [] : [e.fieldId])));
  const entries = fresh.entries.map((e) => kept.get(e.column)
    ?? (e.fieldId !== null && keptFields.has(e.fieldId) ? { ...e, fieldId: null, by: null } : e));
  return { matched: { ...fresh, entries }, kept: kept.size > 0 };
}

const without = (all: Record<number, string>, column: number): Record<number, string> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => Number(key) !== column));

/** How a link column's text finds its record, as the field now offers it: a way no longer offered is the record's name (null). */
export const offeredBy = (field: ImportField | undefined, by: string | null): string | null =>
  (by !== null && field?.link?.by.some((b) => b.fieldId === by) ? by : null);

/**
 * A failed check's alert once the page holds another source: its messages were about the old columns, so it says only
 * that the check did not go through.
 */
export const checkedForAnother = <F extends { message: string }>(failure: F | null): F | null =>
  (failure ? { ...failure, message: SOURCE_CHANGED } : null);

const fieldsOf = (view: ImportViewWithSeparator): ImportField[] => (view.target.kind === 'table' ? view.target.fields : []);

/** Where `Choose another file` goes: choosing a file again for the same table, or the same app's new table. */
export const placeOf = (view: ImportViewWithSeparator): ImportPlace =>
  (view.target.kind === 'table' ? { tableId: view.target.tableId } : { appId: view.appId });

/**
 * Lets the import go (`Choose another file`) and forgets it, so going back to its address reads it instead of drawing it
 * from memory; then `go`. One already gone counts as let go. Any other failure rejects, and nothing is forgotten.
 */
export function letGo(view: ImportViewWithSeparator, queryClient: QueryClient, go: () => void): Promise<void> {
  const gone = () => {
    queryClient.removeQueries({ queryKey: importKey(view.id) });
    go();
  };
  return discardImport(view.id).then(gone, (err: unknown) => {
    if (err instanceof ApiFailure && err.code === 'not_found') gone();
    else throw err;
  });
}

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

/** What a page made for one source of the file holds about it: the source's key and version, and its columns' names. */
export interface SourceBound { source: string; version: number | undefined; columns: readonly string[] }

/** How a page's own state is made for a source, made again for another, and judged; what it asks before it is left. */
export interface SourceBoundWays<S extends SourceBound> {
  /** The view's own proposal, for its source. */
  make(view: ImportViewWithSeparator): S;
  /** The state for the view's source, made from one for another; `kept` says whether any of the person's own changes was kept. */
  remake(previous: S, view: ImportViewWithSeparator): { made: S; kept: boolean };
  /** The state was made again for another source: what the page said about the old one (messages, its alert) goes. */
  onAdopt(): void;
  /** Whether the person changed anything, so leaving asks `leaveQuestion` first. */
  dirty(state: S): boolean;
  leaveQuestion: string;
}

/**
 * A page's state tied to the source of the file it was made for, as both an import's pages hold it.
 * - However another source came under the import's key (the page's own read of the file, or anywhere else), the state is
 *   made again for it (`remake`), once, and said: in the line under the list (`notice`) for a source from elsewhere, in
 *   the source part for the page's own read.
 * - `put` changes the state ahead of the draw, so a read's answer drawn before its state is made again from the latest.
 * - `check` sends a check of the state as it now stands with its source's version, held while out or while the file is
 *   read again. Its answer is put under the import's key (after any read still out) and the page goes to the check. A
 *   `conflict` (the file read again meanwhile) reads the import again and adopts it. A failure is given to the page's
 *   handler with whether the state is still the one the check was made for, so messages about its places are put only then.
 * - `chooseAnother` lets the import go and goes back to choosing a file.
 * - Leaving after a change asks first (`prompt`); the two moves above go through unasked on success only.
 */
export function useSourceBound<S extends SourceBound>(view: ImportViewWithSeparator, ways: SourceBoundWays<S>) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [state, setState] = useState(() => ways.make(view));
  // The state as last made, ahead of the draw when a read's answer is drawn before the state that goes with it.
  const current = useRef(state);
  const put = (change: (all: S) => S) => {
    current.current = change(current.current);
    setState(current.current);
  };
  // What the last change of source said.
  const lastRead = useRef(REMATCHED);
  // The line under the list. Each is a new piece of text, so the same words are said again.
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);
  const say = (text: string) => setNotice((last) => ({ text, n: (last?.n ?? 0) + 1 }));
  const [sending, setSending] = useState<'check' | 'discard' | null>(null);
  const out = useRef(false);
  const [reading, setReading] = useState(false);
  // Counts the sources adopted from elsewhere, so the source part drops its words about its own earlier read.
  const [elsewhere, setElsewhere] = useState(0);

  /**
   * Makes the state again for a view of another source, and returns what that says; a view of the same source changes
   * nothing. The line under the list says it only for a source that came from elsewhere (`announce`): the page's own read
   * of the file is said by the part that read it.
   */
  function adopt(next: ImportViewWithSeparator, announce = true): string {
    if (current.current.source === sourceKey(next)) return lastRead.current;
    const { made, kept } = ways.remake(current.current, next);
    put(() => made);
    lastRead.current = kept ? KEPT : REMATCHED;
    ways.onAdopt();
    if (announce) {
      say(lastRead.current);
      setElsewhere((n) => n + 1);
    } else setNotice(null);
    return lastRead.current;
  }
  // However another source came under the import's key, the state follows it.
  // Judged against the import as last seen, not against the state: the page's own read is taken before the import's
  // readers see it, so a draw in between still shows the import as it was.
  const seen = useRef(sourceKey(view));
  if (sourceKey(view) !== seen.current) {
    seen.current = sourceKey(view);
    adopt(view);
  }

  const leave = useLeaveGuard(ways.dirty(state), ways.leaveQuestion);
  const held = sending !== null;

  function check(body: (made: S) => ImportCheckInput, failed: (err: unknown, stillCurrent: boolean) => void) {
    if (out.current || reading) return;
    out.current = true;
    setSending('check');
    const made = current.current;
    const input: ImportCheckInputWithVersion = { ...versionOf(made.version), ...body(made) };
    checkImport(view.id, input).then(async (answer) => {
      // A read of the import still out would put the import as it was back over the answer.
      await queryClient.cancelQueries({ queryKey: importKey(view.id) });
      queryClient.setQueryData(importKey(view.id), answer);
      leave.allowLeave();
      navigate(importCheckPage(view.id), { state: ARRIVED });
    }, async (err: unknown) => {
      // The file was read again since the state was made: the import is read again, the state made again for it (the
      // person's changes kept by name), and the server's words said.
      if (err instanceof ApiFailure && err.code === 'conflict') {
        const fresh = await readImportAgain(queryClient, view.id);
        if (fresh) adopt(fresh);
      }
      failed(err, made.source === current.current.source);
    }).finally(() => {
      out.current = false;
      setSending(null);
    });
  }

  /** Lets the import go and goes back to choosing a file for its place; one already gone counts as let go. */
  function chooseAnother(failed: (err: unknown) => void) {
    if (out.current || reading) return;
    out.current = true;
    setSending('discard');
    letGo(view, queryClient, () => {
      leave.allowLeave();
      navigate(importStartPage(placeOf(view)), { state: ARRIVED });
    }).catch(failed).finally(() => {
      out.current = false;
      setSending(null);
    });
  }

  return {
    state, put, notice, say, sending, reading,
    /** A check, a discard or a read of the file again is out: the page's controls keep focus but take no change. */
    locked: held || reading,
    /** What the source part is given: held while a check or discard is out; its reads adopted and said there. */
    sourceProps: { held, onRead: (next: ImportViewWithSeparator) => adopt(next, false), onReading: setReading, elsewhere },
    check, chooseAnother, prompt: leave.prompt,
  };
}

/**
 * Matching a file's columns to a table's fields: how the file is read, a part for each column with where it goes, the
 * fields that take none, the file's first lines, and Check. A field goes to one column at most. The match belongs to the
 * source it was made for: when the import shows another (read again here or anywhere else), it is made again for it.
 */
export function ImportMatch({ view }: { view: ImportViewWithSeparator }) {
  const statusId = useId();
  const bar = useBarPadding();
  const [messages, setMessages] = useState<Record<number, string>>({});
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);
  const bound = useSourceBound(view, {
    make: matchedFor, remake: (previous, next) => { const { matched, kept } = rematch(previous, next); return { made: matched, kept }; },
    onAdopt: () => { setMessages({}); setFailure(checkedForAnother); },
    dirty: (made) => made.entries.some((m) => m.own), leaveQuestion: LEAVE_MATCH,
  });
  const { state: matched, put, say, notice, locked } = bound;

  const match = matched.entries;
  const fields = fieldsOf(view);
  const cannot = view.target.kind === 'table' ? view.target.cannot : [];
  const byId = new Map(fields.map((f) => [f.id, f]));
  const allSkipped = match.every((m) => m.fieldId === null);
  const unmatched = fields.filter((f) => f.required && !match.some((m) => m.fieldId === f.id)).map((f) => f.name);
  const status = bound.sending === 'check' ? CHECKING
    : allSkipped ? IMPORT_MESSAGES.nothingMatched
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
    setFailure({ message: forAnother ? SOURCE_CHANGED : others.length > 0 ? others.join(' ') : failureMessage(err), n: failures.current });
  }

  function check(e: FormEvent) {
    e.preventDefault();
    if (allSkipped) return;
    // Only fields the page offers are sent, as the lists show them.
    bound.check((made) => ({ match: made.entries.map((m) => {
      const field = m.fieldId === null ? undefined : byId.get(m.fieldId);
      return { column: m.column, fieldId: field ? field.id : null, by: offeredBy(field, m.by) };
    }) }), (err, stillCurrent) => failed(err, true, stillCurrent));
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
            <button type="button" {...holdProps(locked)} onClick={() => bound.chooseAnother((err) => failed(err, false, true))}>Choose another file</button>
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
