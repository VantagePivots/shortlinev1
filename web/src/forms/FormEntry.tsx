import { useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentValue, CellValue, FormDef, RecordDto, TableDef } from '@shortline/shared';
import { TODAY_DEFAULT, formInputs, todayIn } from '@shortline/shared/forms';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { UploadsHold } from '../files/UploadsHold';
import { useUploads, withUploadedFile } from '../files/useUploads';
import { isFilesValue, isLinkValue, toWire, type WireValue } from '../tables/values';
import { FormFields, focusField, writableInputs } from './FormFields';
import { holdProps } from '../tables/hold';
import { SaveAlert } from '../tables/SaveAlert';
import { FormFrame } from './FormFrame';
import { useFormSave } from './useFormSave';
import { changedSince, useLeaveGuard } from './useLeaveGuard';

/** A new entry that has nothing for the reader to fill in. */
export const NONE_TO_FILL = 'This table has no fields to fill in yet.';
/** A new entry whose every input the reader's role makes read-only. */
export const NONE_TO_FILL_ROLE = 'Your role lets you fill in nothing on this form.';

export interface FormEntryProps {
  table: TableDef;
  form: FormDef;
  timeZone: string;
  /** What every entry starts with, over the form's defaults (and under the values kept from the last entry). */
  initial?: Record<string, CellValue>;
  back: { to: string; label: string };
  create(values: Record<string, WireValue>): Promise<RecordDto>;
  /** After Save. */
  onSaved(record: RecordDto): void;
  /** Fetches the form again; what was typed is kept for the inputs still on it. */
  reloadForm?(): Promise<unknown>;
}

/**
 * Each input's starting value from its default as read: a date's 'today' is today in the account's time zone, a number
 * (stored as a decimal string) is a number, a link is its record's id and name. An input the reader's role makes
 * read-only starts from its default too: it is never sent, and the app gives the new record that default, so the page
 * shows it as what will be saved.
 */
export function startingValues(form: FormDef, table: TableDef, timeZone: string, now: Date): Record<string, CellValue> {
  const values: Record<string, CellValue> = {};
  for (const { entry, field } of formInputs(form.fields, table)) {
    const given = entry.default;
    if (given === null) continue;
    if (field.type === 'date' && given === TODAY_DEFAULT) values[field.id] = todayIn(timeZone, now);
    else if (field.type === 'number' && typeof given === 'string' && Number.isFinite(Number(given))) values[field.id] = Number(given);
    else if (field.type === 'link') values[field.id] = isLinkValue(given) ? given : null;
    else values[field.id] = given;
  }
  return values;
}

/** The inputs that hold a value, as the request carries them; an empty input (an attachment field with no file) is left out. */
function entryToSend(form: FormDef, table: TableDef, values: Record<string, CellValue>): Record<string, WireValue> {
  const sent: Record<string, WireValue> = {};
  for (const { field } of writableInputs(form, table)) {
    const value = values[field.id] ?? null;
    if (value !== null && value !== '' && !(isFilesValue(value) && value.length === 0)) sent[field.id] = toWire(value);
  }
  return sent;
}

/**
 * The entry after one is saved with Save and add another: kept inputs as they were sent, every other from `initial` or its
 * default now. An attachment field is never kept: its files belong to the record just saved.
 */
function nextEntry(form: FormDef, table: TableDef, timeZone: string, initial: Record<string, CellValue> | undefined,
  sent: Record<string, CellValue>): Record<string, CellValue> {
  const next = { ...startingValues(form, table, timeZone, new Date()), ...initial };
  for (const { entry, field } of writableInputs(form, table)) if (entry.keep && field.type !== 'attachment') next[field.id] = sent[field.id] ?? null;
  return next;
}

/** A saved record's name as the app shows it: its label, or `Record <id>` when it has none (the server's rule for a blank name). */
const recordName = (record: RecordDto) => record.label || `Record ${record.id}`;

/**
 * A new entry through a form. Nothing typed is changed by a failed save; the inputs take nothing while a save is out.
 * Save and add another saves and starts the next entry on the same page; leaving with typed values asks first.
 */
export function FormEntry({ table, form, timeZone, initial, back, create, onSaved, reloadForm }: FormEntryProps) {
  // What this entry started with, and what it holds now; they differ once something is typed.
  const [start, setStart] = useState<Record<string, CellValue>>(() => ({ ...startingValues(form, table, timeZone, new Date()), ...initial }));
  const [values, setValues] = useState(start);
  const [status, setStatus] = useState('');
  const [reloadError, setReloadError] = useState<string | null>(null);
  // Increased when a fresh entry is drawn, so the cursor goes to its first empty input once it is.
  const [fresh, setFresh] = useState(0);
  const save = useFormSave(form, table, { record: false });
  const { offer, busy } = save;
  const inputs = writableInputs(form, table);
  // The reader's role made every input of the form read-only: there is nothing for them to fill in or save.
  const nothingToFill = inputs.length === 0 && formInputs(form.fields, table).length > 0;
  const inputIds = inputs.map(({ field }) => field.id);
  // What a line the reader may not change shows: the default the app gives the new record.
  const defaults = useMemo(() => startingValues(form, table, timeZone, new Date()), [form, table, timeZone]);
  // A finished upload joins its field's files as they are then, so two finishing together both land.
  const uploads = useUploads(table.id, (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) => {
    setValues(withUploadedFile(fieldId, file, laterIds));
    save.edited(fieldId);
  });
  // A file picked counts as typed from the moment it is picked, whether it is uploading, failed or uploaded.
  const leave = useLeaveGuard(changedSince(inputIds, values, start) || uploads.items.length > 0);

  // The form and table drawn, and every input this entry has had. When the form is fetched again, an input new to it starts
  // from its default in the same render, so it is never drawn empty first; one that was on it before keeps what it held.
  const [seen, setSeen] = useState(() => ({ form, table, ids: new Set(inputIds) }));
  if (seen.form !== form || seen.table !== table) {
    const added = inputIds.filter((id) => !seen.ids.has(id));
    setSeen({ form, table, ids: new Set([...seen.ids, ...inputIds]) });
    if (added.length > 0) {
      const defaults = startingValues(form, table, timeZone, new Date());
      const withDefaults = (all: Record<string, CellValue>) => ({ ...all, ...Object.fromEntries(added.map((id) => [id, defaults[id] ?? null])) });
      setStart(withDefaults);
      setValues(withDefaults);
    }
  }

  useEffect(() => {
    if (fresh === 0) return;
    const empty = inputIds.find((id) => values[id] === undefined || values[id] === null || values[id] === '');
    if (empty !== undefined) focusField(empty, false);
  }, [fresh]);

  function change(fieldId: string, value: CellValue) {
    setValues((all) => ({ ...all, [fieldId]: value }));
    save.edited(fieldId);
  }

  // Which button made the last save, so Try again repeats that save.
  const lastAnother = useRef(false);
  const statusLine = useRef<HTMLParagraphElement>(null);

  async function submit(another: boolean) {
    // While a file of the page is uploading nothing is sent (an Enter in a text box included); the status line says why.
    if (busy || uploads.running || nothingToFill) return;
    lastAnother.current = another;
    const shown = values;
    const sent = entryToSend(form, table, shown);
    setStatus('');
    setReloadError(null);
    const saved: { record?: RecordDto } = {};
    const ok = await save.run(async () => {
      saved.record = await create(sent);
      if (another) return;
      leave.allowLeave();
      onSaved(saved.record);
    });
    if (!ok || !another || !saved.record) return;
    // Nothing left of this entry's uploads (only failed ones can be left) reaches the next.
    uploads.clear();
    const next = nextEntry(form, table, timeZone, initial, shown);
    setStart(next);
    setValues(next);
    setStatus(`Saved ${recordName(saved.record)}`);
    setFresh((n) => n + 1);
  }

  async function runReload() {
    if (!reloadForm) return;
    setReloadError(null);
    try {
      await reloadForm();
      save.reloaded();
    } catch (err) {
      setReloadError(err instanceof ApiFailure ? err.message : UNEXPECTED);
    }
  }

  // Every reload offered here keeps what was typed: a new entry has no saved record to go back to, and is never locked.
  const reloadAction = offer.reload && reloadForm ? { label: 'Reload the form', run: runReload } : null;

  return (
    <>
      <FormFrame table={table} form={form} back={back} statusRef={statusLine} status={status} onSubmit={() => void submit(false)}
        alert={<SaveAlert landing={statusLine} offer={offer} message={reloadError} busy={busy} onTryAgain={() => void submit(lastAnother.current)} reload={reloadAction} />}
        actions={<>
          {nothingToFill ? null : (
            <div className="actions form-actions">
              {/* Held while an entry is out, so the one pressed keeps focus; off only while uploads are running. */}
              <button type="submit" className="primary" disabled={uploads.running} {...holdProps(busy)}>Save</button>
              {/* Pressing it leaves focus where it was, so a phone's keyboard stays up for the next entry. */}
              <button type="button" disabled={uploads.running} {...holdProps(busy)} onMouseDown={(e) => e.preventDefault()}
                onClick={() => { if (!busy) void submit(true); }}>Save and add another</button>
            </div>
          )}
          <UploadsHold uploads={uploads} />
        </>}>
        {nothingToFill ? <p className="hint">{NONE_TO_FILL_ROLE}</p> : null}
        <FormFields table={table} form={form} values={values} errors={save.errors} onChange={change} saved={null} starting={defaults} readOnly={busy} uploads={uploads} />
      </FormFrame>
      {leave.prompt}
    </>
  );
}
