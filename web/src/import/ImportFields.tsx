import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  IMPORT_LIMITS, IMPORT_MESSAGES, NEW_FIELD_KIND_NAMES, NEW_FIELD_KINDS, type NewField, type NewFieldKind,
} from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { TextField } from '../ui';
import { ARRIVED, checkImport, importCheckPage, importKey, importStartPage, readImportAgain, type ImportViewWithSeparator } from './api';
import {
  CHECKING, columnValues, examplesText, FirstLines, KEPT, keptByName, letGo, placeOf, sourceKey, versionOf,
} from './ImportMatch';
import { ImportSource, REMATCHED } from './ImportSource';

/** The longest a choice may be, as the designer allows. */
const MAX_CHOICE_CHARS = 80;
export const CHOICE_TOO_LONG = `A value in this column is longer than ${MAX_CHOICE_CHARS} characters, so it can't be a choice list. Make it text.`;
/** Asked before the page is left once the person has changed the table's name or a field. */
export const LEAVE_FIELDS = 'Leave this page? The table name and fields you changed will be lost.';

/**
 * Why a column's values, as its first lines show them, cannot be a choice list: one longer than a choice may be, or more
 * different values than a list may hold (compared as the designer compares choices); null when they can.
 */
export function choiceProblem(values: readonly string[]): string | null {
  const choices = values.map((v) => v.trim()).filter((v) => v !== '');
  if (choices.some((v) => v.length > MAX_CHOICE_CHARS)) return CHOICE_TOO_LONG;
  if (new Set(choices.map((v) => v.toLowerCase())).size > IMPORT_LIMITS.maxChoices) return IMPORT_MESSAGES.tooManyChoices;
  return null;
}

/** A column as a field, and whether the person changed it (rather than it being proposed). */
interface Entry extends NewField { own: boolean }
/** The new table and the source it was made for: the columns' names and how the file was read. */
interface Made { source: string; version: number | undefined; columns: readonly string[]; name: string; nameOwn: boolean; entries: Entry[] }

/** The view's own proposal: a field for each column, in order; a column it proposes nothing for is text of its name. */
function madeFor(view: ImportViewWithSeparator): Made {
  const entries = view.source.columns.map((columnName, column) => {
    const proposed = view.newTable?.fields.find((f) => f.column === column);
    return { column, skip: proposed?.skip ?? false, name: proposed?.name ?? columnName, kind: proposed?.kind ?? 'text', own: false };
  });
  return { source: sourceKey(view), version: view.sourceVersion, columns: view.source.columns, name: view.newTable?.name ?? '', nameOwn: false, entries };
}

/**
 * The fields for the view's source, made from those for another: the person's own changes are kept for every column
 * whose name is in both files exactly once, wherever it now stands, and a table name they typed is kept; the rest is
 * what the view proposes. `kept` says whether any column's change was kept.
 */
function remade(previous: Made, view: ImportViewWithSeparator): { made: Made; kept: boolean } {
  const fresh = madeFor(view);
  const kept = keptByName(previous.columns, previous.entries, fresh.columns);
  const entries = fresh.entries.map((e) => kept.get(e.column) ?? e);
  const name = previous.nameOwn ? { name: previous.name, nameOwn: true } : {};
  return { made: { ...fresh, ...name, entries }, kept: kept.size > 0 };
}

/** The server's messages of a refused check: the table's name, each column's, and the rest. */
interface Messages { name?: string; columns: Record<number, string> }
const NO_MESSAGES: Messages = { columns: {} };

/**
 * A new table from a file: how the file is read, the table's name, a part for each column with the field it becomes (its
 * name and kind, or skipped), the file's first lines, and Check. The fields belong to the source they were made for: when
 * the import shows another (read again here or anywhere else), they are made again for it.
 */
export function ImportFields({ view }: { view: ImportViewWithSeparator }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const statusId = useId();
  const bar = useBarPadding();
  const form = useRef<HTMLFormElement>(null);
  const [made, setMade] = useState(() => madeFor(view));
  // The fields as last made, for a read again answered before the page draws.
  const current = useRef(made);
  const put = (change: (all: Made) => Made) => {
    current.current = change(current.current);
    setMade(current.current);
  };
  // What the last change of source said.
  const lastRead = useRef(REMATCHED);
  // The line under the list: the file read again. Each is a new piece of text, so the same words are said again.
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);
  const [sending, setSending] = useState<'check' | 'discard' | null>(null);
  const out = useRef(false);
  const [reading, setReading] = useState(false);
  const [messages, setMessages] = useState<Messages>(NO_MESSAGES);
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);
  // Counts refusals with messages at their places: each puts focus on the first of them.
  const [refused, setRefused] = useState(0);

  useEffect(() => {
    if (refused > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);

  /**
   * Makes the fields again for a view of another source, and returns what that says; a view of the same source changes
   * nothing. The line under the list says it only for a source that came from elsewhere (`announce`): the page's own
   * read of the file is said by the part that read it.
   */
  function adopt(next: ImportViewWithSeparator, announce = true): string {
    if (current.current.source === sourceKey(next)) return lastRead.current;
    const { made: again, kept } = remade(current.current, next);
    put(() => again);
    lastRead.current = kept ? KEPT : REMATCHED;
    setMessages(NO_MESSAGES);
    setFailure(null);
    if (announce) setNotice((last) => ({ text: lastRead.current, n: (last?.n ?? 0) + 1 }));
    else setNotice(null);
    return lastRead.current;
  }
  // However another source came under the import's key, the fields follow it.
  // Judged against the import as last seen, not against the fields: the page's own read is taken before the import's
  // readers see it, so a draw in between still shows the import as it was.
  const seen = useRef(sourceKey(view));
  if (sourceKey(view) !== seen.current) {
    seen.current = sourceKey(view);
    adopt(view);
  }

  const { entries } = made;
  const leave = useLeaveGuard(made.nameOwn || entries.some((e) => e.own), LEAVE_FIELDS);
  const held = sending !== null;
  const locked = held || reading;
  const allSkipped = entries.every((e) => e.skip);
  const status = sending === 'check' ? CHECKING : allSkipped ? IMPORT_MESSAGES.newNothing : '';

  function rename(name: string) {
    if (locked) return;
    put((all) => ({ ...all, name, nameOwn: true }));
    setMessages((all) => ({ columns: all.columns }));
  }

  function change(column: number, to: Partial<NewField>) {
    if (locked) return;
    put((all) => ({ ...all, entries: all.entries.map((e) => (e.column === column ? { ...e, ...to, own: true } : e)) }));
    setMessages((all) => ({ ...all, columns: Object.fromEntries(Object.entries(all.columns).filter(([key]) => Number(key) !== column)) }));
  }

  /** `madeFor` is the source the failed request was made for: messages about its columns are dropped once it has gone. */
  function failed(err: unknown, fieldMessages: boolean, madeFor = current.current.source) {
    // A session that ended says nothing here: the sign-in dialog is over the page, and Check can be pressed again after.
    if (isSessionEnded(err)) return;
    const placed: Messages = { columns: {} };
    const others: string[] = [];
    if (fieldMessages && err instanceof ApiFailure && madeFor === current.current.source) {
      for (const [key, message] of Object.entries(err.fields ?? {})) {
        const at = /^fields\.(\d+)$/.exec(key);
        const entry = at ? entries.find((e) => e.column === Number(at[1])) : undefined;
        if (key === 'name') placed.name = message;
        // A skipped column has no name to put its message under.
        else if (entry && !entry.skip) placed.columns[entry.column] = message;
        else others.push(message);
      }
      setMessages(placed);
      if (placed.name !== undefined || Object.keys(placed.columns).length > 0) setRefused((n) => n + 1);
    }
    failures.current += 1;
    setFailure({ message: others.length > 0 ? others.join(' ') : failureMessage(err), n: failures.current });
  }

  function check(e: FormEvent) {
    e.preventDefault();
    if (out.current || reading || allSkipped) return;
    out.current = true;
    setSending('check');
    const sentFor = current.current;
    const fields = sentFor.entries.map(({ column, skip, name, kind }) => ({ column, skip, name, kind }));
    checkImport(view.id, { ...versionOf(sentFor.version), newTable: { name: sentFor.name, fields } }).then(async (answer) => {
      // A read of the import still out would put the import as it was back over the answer.
      await queryClient.cancelQueries({ queryKey: importKey(view.id) });
      queryClient.setQueryData(importKey(view.id), answer);
      leave.allowLeave();
      navigate(importCheckPage(view.id), { state: ARRIVED });
    }, async (err: unknown) => {
      // The file was read again since the fields were made: the import is read again, the fields made again for it (the
      // person's changes kept by name), and the server's words said.
      if (err instanceof ApiFailure && err.code === 'conflict') {
        const fresh = await readImportAgain(queryClient, view.id);
        if (fresh) adopt(fresh);
      }
      failed(err, true, sentFor.source);
    }).finally(() => {
      out.current = false;
      setSending(null);
    });
  }

  /** Lets the import go and goes back to choosing a file for the same app; one already gone counts as let go. */
  function chooseAnother() {
    if (out.current || reading) return;
    out.current = true;
    setSending('discard');
    letGo(view, queryClient, () => {
      leave.allowLeave();
      navigate(importStartPage(placeOf(view)), { state: ARRIVED });
    }).catch((err: unknown) => failed(err, false)).finally(() => {
      out.current = false;
      setSending(null);
    });
  }

  return (
    <>
      <ImportSource view={view} held={held} onRead={(next) => adopt(next, false)} onReading={setReading} />
      <form ref={form} className="import-fields" noValidate onSubmit={check}>
        <TextField label="Table name" type="text" autoComplete="off" value={made.name} error={messages.name} readOnly={locked}
          onChange={(e) => rename(e.target.value)} />
        <ol className="design-lines">
          {view.source.columns.map((columnName, column) => {
            const entry = entries[column] ?? { column, skip: false, name: columnName, kind: 'text' as const };
            const values = columnValues(view.source.sample, column);
            return (
              <li key={column}>
                <FieldPart columnName={columnName} examples={examplesText(values)} entry={entry}
                  choiceProblem={entry.kind === 'choice' ? choiceProblem(values) : null} message={messages.columns[column]} held={locked}
                  onChange={(to) => change(column, to)} />
              </li>
            );
          })}
        </ol>
        <p role="status" className="hint">{notice ? <span key={notice.n}>{notice.text}</span> : null}</p>
        <FirstLines view={view} />
        <div ref={bar} className="design-actions">
          {failure ? <p key={failure.n} role="alert" className="form-alert save-alert">{failure.message}</p> : null}
          <p id={statusId} role="status" className="hint list-problem">{status}</p>
          <div className="actions">
            <button type="submit" className="primary" aria-describedby={allSkipped ? statusId : undefined} {...holdProps(locked || allSkipped)}>Check</button>
            <button type="button" {...holdProps(locked)} onClick={chooseAnother}>Choose another file</button>
          </div>
        </div>
      </form>
      {leave.prompt}
    </>
  );
}

interface FieldPartProps {
  columnName: string;
  examples: string;
  entry: NewField;
  /** Why the column's first lines cannot make a choice list, when it is one. */
  choiceProblem: string | null;
  /** The server's message about this field, from the last check. */
  message: string | undefined;
  /** A request is out: the controls keep focus but take no change. */
  held: boolean;
  onChange(to: Partial<NewField>): void;
}

/** One column: its name, examples of its values, whether it is skipped, and the name and kind of the field it becomes. */
function FieldPart({ columnName, examples, entry, choiceProblem: problem, message, held, onChange }: FieldPartProps) {
  const id = useId();
  const messageId = `${id}-message`;
  const problemId = `${id}-choices`;
  const hold = holdProps(held);
  return (
    <fieldset className="design-line import-column">
      <legend>{columnName}</legend>
      <p className="hint">{examples}</p>
      <label className="check">
        <input type="checkbox" checked={entry.skip} {...hold} onChange={(e) => { if (!held) onChange({ skip: e.target.checked }); }} />
        Skip this column
      </label>
      {entry.skip ? null : (
        <>
          <div className="field">
            <label htmlFor={`${id}-name`}>Field name</label>
            <input id={`${id}-name`} type="text" autoComplete="off" value={entry.name} readOnly={held}
              aria-invalid={message ? true : undefined} aria-describedby={message ? messageId : undefined}
              onChange={(e) => { if (!held) onChange({ name: e.target.value }); }} />
            {message ? <p id={messageId} className="field-error">{message}</p> : null}
          </div>
          <div className="field">
            <label htmlFor={`${id}-kind`}>Kind</label>
            <select id={`${id}-kind`} value={entry.kind} aria-describedby={problem ? problemId : undefined} {...hold}
              onChange={(e) => { if (!held) onChange({ kind: e.target.value as NewFieldKind }); }}>
              {NEW_FIELD_KINDS.map((kind) => <option key={kind} value={kind}>{NEW_FIELD_KIND_NAMES[kind]}</option>)}
            </select>
            <p id={problemId} role="status" className="field-error">{problem}</p>
          </div>
        </>
      )}
    </fieldset>
  );
}
