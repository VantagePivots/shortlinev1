import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { IMPORT_LIMITS, IMPORT_MESSAGES, NEW_FIELD_KIND_NAMES, NEW_FIELD_KINDS, type ImportView, type NewField, type NewFieldKind } from '@shortline/shared/import';
import { recordNameField } from '@shortline/shared/formula';
import type { FieldDef } from '@shortline/shared';
import { ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { holdProps, holdTick } from '../tables/hold';
import { TextField } from '../ui';
import { importFailureText, IMPORTING } from './api';
import { CHECK_WAITS, CHECKING, columnValues, DISCARDING, examplesText, FirstLines, keptByName } from './ImportMatch';
import { ImportSource } from './ImportSource';
import type { Unread } from './reading';
import { isColumn, isRecord } from './draft';
import { sourceKey } from './sourceControl';
import { useSourceBound, type SourceBound } from './useSourceBound';

/** Asked before the page is left once the person has changed the table's name or a field. */
export const LEAVE_FIELDS = 'Leave this page? The table name and fields you changed will be lost.';
/** Under the list: the field the new table's records will be named by. */
export const recordNamedByText = (field: string): string => `Each record will be named by its ${field}. You can change this later in the table's design.`;
export const NAMED_BY_NUMBER = 'Records will be named by their number until a text field is added.';

/** Why a column's values, as its first lines show them, cannot be a choice list (one is longer than a choice may be); null when they can. */
export function choiceProblem(values: readonly string[]): string | null {
  return values.some((v) => v.trim().length > IMPORT_LIMITS.maxChoiceChars) ? IMPORT_MESSAGES.choiceTooLong : null;
}

/**
 * A column as a field; whether the person changed it (rather than it being proposed); and whether that change was kept
 * through the file's last read again, until the person changes it once more.
 */
interface Entry extends NewField { own: boolean; kept: boolean }
/** The new table and the source it was made for. */
interface Made extends SourceBound { name: string; nameOwn: boolean; entries: Entry[] }

/**
 * The view's new table: a field for each column, in order; a column it proposes nothing for is text of its name. Once it
 * was checked, the table is what the person sent with Check, which is hers and is kept as hers through a read of the file
 * again.
 */
function madeFor(view: ImportView): Made {
  const own = view.check !== null;
  const entries = view.source.columns.map((columnName, column) => {
    const proposed = view.newTable?.fields.find((f) => f.column === column);
    return { column, skip: proposed?.skip ?? false, name: proposed?.name ?? columnName, kind: proposed?.kind ?? 'text', own, kept: false };
  });
  return { source: sourceKey(view), version: view.sourceVersion, columns: view.source.columns, name: view.newTable?.name ?? '', nameOwn: own, entries };
}

/** Whether the page's table differs from what the view holds for the same source: only then is there anything to lose. */
function tableChanged(made: Made, view: ImportView): boolean {
  const held = madeFor(view);
  if (made.source !== held.source) return made.nameOwn || made.entries.some((e) => e.own);
  return made.name !== held.name || made.entries.some((e, i) => {
    const h = held.entries[i];
    return !h || e.skip !== h.skip || e.name !== h.name || e.kind !== h.kind;
  });
}

/**
 * The fields for the view's source, made from those for another: the person's own changes are kept for every column
 * whose name is in both files exactly once, wherever it now stands, and a table name they typed is kept; the rest is
 * what the view proposes. `kept` says whether any column's change was kept.
 */
function remade(previous: Made, view: ImportView): { made: Made; kept: boolean } {
  const fresh = madeFor(view);
  const kept = keptByName(previous.columns, previous.entries, fresh.columns);
  const entries = fresh.entries.map((e) => { const k = kept.get(e.column); return k ? { ...k, kept: true } : e; });
  const name = previous.nameOwn ? { name: previous.name, nameOwn: true } : {};
  return { made: { ...fresh, ...name, entries }, kept: kept.size > 0 };
}

/**
 * What the person chose of a new table, as the tab keeps it: only what differs from what the view holds for the same
 * source (its proposal, or after a check the table she sent): the table's name if she typed another, and for each column
 * she changed, only the skip, name or kind that differs. A column's name from the file, or a table name made from the
 * file's name, is never kept: neither differs from what the view holds.
 */
const tableChoices = (made: Made, view: ImportView): unknown => {
  const held = madeFor(view);
  const entries = made.entries.flatMap((e, i) => {
    const h = held.entries[i];
    const changed = {
      ...(!h || e.skip !== h.skip ? { skip: e.skip } : {}),
      ...(!h || e.name !== h.name ? { name: e.name } : {}),
      ...(!h || e.kind !== h.kind ? { kind: e.kind } : {}),
    };
    return Object.keys(changed).length > 0 ? [{ column: e.column, ...changed }] : [];
  });
  return { ...(made.nameOwn && made.name !== held.name ? { name: made.name } : {}), entries };
};

/**
 * The view's new table with the changes the tab kept for its source put back, each column changed the person's own. Null
 * when any of them does not fit the view as the server now gives it (a column it no longer has, a kind it does not offer):
 * then none is.
 */
function restoredTable(view: ImportView, kept: unknown): Made | null {
  if (!isRecord(kept) || !Array.isArray(kept.entries) || (kept.name !== undefined && typeof kept.name !== 'string')) return null;
  const fresh = madeFor(view);
  const chosen = new Map<number, Entry>();
  for (const e of kept.entries as unknown[]) {
    if (!isRecord(e) || !isColumn(e.column, fresh.columns.length) || chosen.has(e.column)) return null;
    const { skip, name, kind } = e;
    if ((skip !== undefined && typeof skip !== 'boolean') || (name !== undefined && typeof name !== 'string')
      || (kind !== undefined && !(NEW_FIELD_KINDS as readonly unknown[]).includes(kind))) return null;
    const proposed = fresh.entries[e.column]!;
    chosen.set(e.column, { ...proposed, ...(skip === undefined ? {} : { skip }), ...(name === undefined ? {} : { name }),
      ...(kind === undefined ? {} : { kind: kind as NewFieldKind }), own: true, kept: false });
  }
  const name = typeof kept.name === 'string' ? { name: kept.name, nameOwn: true } : {};
  return { ...fresh, ...name, entries: fresh.entries.map((e) => chosen.get(e.column) ?? e) };
}

/** How two field names are told apart, as the server tells them: without case and white space at either end. */
const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * The columns whose field takes a name another field that is not skipped has: of each set of the same name, all but one.
 * The one is the first whose name was kept through the file's last read again, so a name the person gave wins over a
 * proposal that read brought; otherwise the first, so a name being typed says so when it takes another's.
 */
export function sameNames(entries: readonly Entry[]): Set<number> {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.skip || nameKey(e.name) === '') continue;
    groups.set(nameKey(e.name), [...(groups.get(nameKey(e.name)) ?? []), e]);
  }
  const taken = new Set<number>();
  for (const group of groups.values()) {
    const keeps = group.find((e) => e.kept) ?? group[0]!;
    for (const e of group) if (e !== keeps) taken.add(e.column);
  }
  return taken;
}

/**
 * The line saying which field names the records: the one the table will name them by (the first kept field of a kind that
 * can, as the designer chooses when none is chosen), as it now stands. A kept field whose name is still blank cannot be
 * named in words, and Check will refuse it: the line passes over it.
 */
function recordNameText(entries: readonly NewField[]): string {
  const fields: FieldDef[] = entries.filter((e) => !e.skip && e.name.trim() !== '').map((e, position) => (
    { id: String(e.column), tableId: '', name: e.name.trim(), type: e.kind, required: false, position, options: null, config: null }));
  const field = recordNameField(fields, null);
  return field ? recordNamedByText(field.name) : NAMED_BY_NUMBER;
}

/** The server's messages of a refused check: the table's name, each column's, and the rest. */
interface Messages { name?: string; columns: Record<number, string> }
const NO_MESSAGES: Messages = { columns: {} };

/**
 * A new table from a file: how the file is read, the table's name, a part for each column with the field it becomes (its
 * name and kind, or skipped), which field will name the records, the file's first lines, and Check. The fields belong to
 * the source they were made for (`useSourceBound`). Two kept fields may not share a name.
 */
export function ImportFields({ view, unread }: { view: ImportView; unread: Unread | null }) {
  const statusId = useId();
  const bar = useBarPadding();
  const form = useRef<HTMLFormElement>(null);
  const [messages, setMessages] = useState<Messages>(NO_MESSAGES);
  const [failure, setFailure] = useState<{ message: string; n: number } | null>(null);
  const failures = useRef(0);
  // Counts the times focus is to go to the first place with a message.
  const [refused, setRefused] = useState(0);
  const bound = useSourceBound(view, {
    make: madeFor, remake: remade,
    // What was said of the old columns goes; a check then out says what became of it when it is answered.
    onAdopt: () => { setMessages(NO_MESSAGES); setFailure(null); },
    dirty: (made) => tableChanged(made, view), leaveQuestion: LEAVE_FIELDS, choices: tableChoices, restore: restoredTable,
    checkFailed: (err, stillCurrent) => failed(err, true, stillCurrent), discardFailed: (err) => failed(err, false, true),
  }, unread);
  const { state: made, put, notice, locked } = bound;

  useEffect(() => {
    if (refused > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);

  const { entries } = made;
  const taken = sameNames(entries);
  const allSkipped = entries.every((e) => e.skip);
  const status = bound.importing ? IMPORTING : bound.sending === 'check' ? CHECKING : bound.sending === 'discard' ? DISCARDING
    : bound.inDoubt ? CHECK_WAITS : allSkipped ? IMPORT_MESSAGES.newNothing : '';

  function rename(name: string) {
    if (locked) return;
    put((all) => ({ ...all, name, nameOwn: true }));
    setMessages((all) => ({ columns: all.columns }));
  }

  function change(column: number, to: Partial<NewField>) {
    if (locked) return;
    put((all) => ({ ...all, entries: all.entries.map((e) => (e.column === column ? { ...e, ...to, own: true, kept: false } : e)) }));
    setMessages((all) => ({ ...all, columns: Object.fromEntries(Object.entries(all.columns).filter(([key]) => Number(key) !== column)) }));
  }

  /** `stillCurrent` says the failed request was made for the source the page holds now: messages about its places are dropped otherwise. */
  function failed(err: unknown, fieldMessages: boolean, stillCurrent: boolean) {
    // A session that ended says nothing here: the sign-in dialog is over the page, and Check can be pressed again after.
    if (isSessionEnded(err)) return;
    const placed: Messages = { columns: {} };
    const others: string[] = [];
    if (fieldMessages && err instanceof ApiFailure && stillCurrent) {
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
    // Messages about columns the page no longer holds: the check did not go through, and that is all that is said.
    const forAnother = fieldMessages && !stillCurrent && err instanceof ApiFailure && err.fields !== undefined;
    setFailure({ message: forAnother ? IMPORT_MESSAGES.sourceChanged : others.length > 0 ? others.join(' ') : importFailureText(err), n: failures.current });
  }

  function check(e: FormEvent) {
    e.preventDefault();
    if (allSkipped || locked) return;
    // Two fields of the same name: nothing is sent, and focus goes to the first that says so.
    if (taken.size > 0) {
      setRefused((n) => n + 1);
      return;
    }
    // What a check before it failed with goes as this one goes out.
    setFailure(null);
    bound.check((sent) => ({ newTable: { name: sent.name, fields: sent.entries.map(({ column, skip, name, kind }) => ({ column, skip, name, kind })) } }));
  }

  return (
    <>
      <ImportSource view={view} {...bound.sourceProps} />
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
                  choiceProblem={entry.kind === 'choice' ? choiceProblem(values) : null}
                  message={messages.columns[column] ?? (taken.has(column) ? IMPORT_MESSAGES.newName : undefined)} held={locked}
                  onChange={(to) => change(column, to)} />
              </li>
            );
          })}
        </ol>
        <p className="hint import-record-name">{recordNameText(entries)}</p>
        <p role="status" className="hint">{notice ? <span key={notice.n}>{notice.text}</span> : null}</p>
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
        <input type="checkbox" checked={entry.skip} {...holdTick(held)} onChange={(e) => { if (!held) onChange({ skip: e.target.checked }); }} />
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
            <p id={problemId} role="status" className="hint">{problem}</p>
          </div>
        </>
      )}
    </fieldset>
  );
}
