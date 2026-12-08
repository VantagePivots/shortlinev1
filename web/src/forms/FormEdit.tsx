import { useEffect, useRef, useState } from 'react';
import type { AttachmentValue, CellValue, FormDef, RecordDto, TableDef } from '@shortline/shared';
import { formInputs } from '@shortline/shared/forms';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { UploadsHold } from '../files/UploadsHold';
import { useUploads, withUploadedFile } from '../files/useUploads';
import { sendAgainIfUntouched } from '../tables/afterChange';
import { fetchRecord } from '../tables/useRecords';
import { sameValue, toWire, type WireValue } from '../tables/values';
import { FormFields, writableInputs } from './FormFields';
import { holdProps } from '../tables/hold';
import { READ_ONLY_NOTE } from '../tables/RecordPage';
import { SaveAlert } from '../tables/SaveAlert';
import { FormFrame } from './FormFrame';
import { useFormSave } from './useFormSave';
import { changedSince, useLeaveGuard } from './useLeaveGuard';

export interface FormEditProps {
  table: TableDef;
  form: FormDef;
  record: RecordDto;
  justSaved: boolean;
  back: { to: string; label: string };
  update(version: number, values: Record<string, WireValue>): Promise<RecordDto>;
  /** Fetches the record again; the page then shows the fresh copy. */
  reload(): Promise<unknown>;
  /** Fetches the form and the record again without starting a new edit; resolves with the fresh record. */
  reloadForm(): Promise<RecordDto>;
}

/**
 * A saved record through a form. The record shown is the one this page opened with or last saved; a copy of it fetched
 * later is not shown here, so it can never replace what is being typed (Reload starts a new edit from the fresh copy).
 * Leaving with changes not yet saved asks first.
 */
export function FormEdit({ table, form, record, justSaved, back, update, reload, reloadForm }: FormEditProps) {
  const [saved, setSaved] = useState(record);
  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...record.values }));
  // Put in after the page is drawn, so the status region is there before its text and the text is announced.
  const [showSaved, setShowSaved] = useState(false);
  useEffect(() => {
    if (justSaved) setShowSaved(true);
  }, []); // once, as the page opens
  const [reloadError, setReloadError] = useState<string | null>(null);
  // Fields a value was typed or picked in since the last save; a fresh copy of the record keeps those and shows the rest.
  const touched = useRef(new Set<string>());
  const save = useFormSave(form, table, { record: true });
  const statusLine = useRef<HTMLParagraphElement>(null);
  const { offer, busy } = save;
  const inputIds = writableInputs(form, table).map(({ field }) => field.id);
  // The reader's role made every field on the form that takes a value read-only: there is nothing for them to save. A
  // form with no such field at all keeps its Save, as the record page does for a table of calculated fields.
  const viewOnly = inputIds.length === 0 && formInputs(form.fields, table).length > 0;
  // A finished upload joins its field's files as they are then, so two finishing together both land.
  const uploads = useUploads(table.id, (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) => {
    touched.current.add(fieldId);
    setValues(withUploadedFile(fieldId, file, laterIds));
    setShowSaved(false);
    save.edited(fieldId);
  });
  // A file picked counts as a change from the moment it is picked, whether it is uploading, failed or uploaded.
  const leave = useLeaveGuard(changedSince(inputIds, values, saved.values) || uploads.items.length > 0);

  function change(fieldId: string, value: CellValue) {
    touched.current.add(fieldId);
    setValues((all) => ({ ...all, [fieldId]: value }));
    setShowSaved(false);
    save.edited(fieldId);
  }

  async function submit() {
    // While a file of the page is uploading nothing is sent (an Enter in a text box included); the status line says why.
    if (busy || offer.lock || uploads.running || viewOnly) return;
    const changed: Record<string, WireValue> = {};
    for (const id of inputIds) {
      const value = values[id] ?? null;
      if (!sameValue(value, saved.values[id] ?? null)) changed[id] = toWire(value);
    }
    setShowSaved(false);
    setReloadError(null);
    const ok = await save.run(async () => {
      if (Object.keys(changed).length === 0) return;
      const send = (version: number) => update(version, changed);
      // Refused because the record changed after it was read (an automation's change, say): sent once more under the new
      // version when none of the fields changed here was changed there, as the record page does.
      const next = await send(saved.version).catch((refusal: unknown) =>
        sendAgainIfUntouched(refusal, saved.version, saved.values, Object.keys(changed), () => fetchRecord(table.id, saved.id), send));
      setSaved(next);
      setValues({ ...next.values });
      touched.current.clear();
    });
    if (ok) setShowSaved(true);
  }

  async function runReload(fetchAgain: () => Promise<unknown>) {
    setReloadError(null);
    try {
      await fetchAgain();
      save.reloaded();
    } catch (err) {
      setReloadError(err instanceof ApiFailure ? err.message : UNEXPECTED);
    }
  }

  /** The fresh record becomes what changes are worked out against; what was typed stays over it. */
  async function keepTyped() {
    const fresh = await reloadForm();
    setSaved(fresh);
    setValues((typed) => {
      const next: Record<string, CellValue> = { ...fresh.values };
      for (const id of touched.current) if (id in typed) next[id] = typed[id] ?? null;
      return next;
    });
  }

  // After a version conflict Reload fetches the saved record and replaces what was typed. After a refusal seen twice, or
  // the form changing under the page, Reload fetches the form and record again and keeps what was typed.
  const reloadAction = offer.reload === 'replace'
    ? { label: 'Reload', run: () => runReload(reload) }
    : offer.reload === 'keep' ? { label: 'Reload', run: () => runReload(keepTyped) } : null;

  return (
    <>
      <FormFrame table={table} form={form} back={back} statusRef={statusLine} status={showSaved ? 'Saved' : ''} arrived={justSaved} onSubmit={() => void submit()}
        alert={<SaveAlert landing={statusLine} offer={offer} message={reloadError} busy={busy} onTryAgain={() => void submit()} reload={reloadAction} />}
        actions={<>
          {/* Held while a save is out, so it keeps focus; off only while it can't be pressed for another reason. */}
          {viewOnly ? null : <button type="submit" className="primary" disabled={offer.lock || uploads.running} {...holdProps(busy)}>Save</button>}
          {/* After Save, which stays right after the alert. */}
          <UploadsHold uploads={uploads} />
        </>}>
        {viewOnly ? <p className="hint">{READ_ONLY_NOTE}</p> : null}
        <FormFields table={table} form={form} values={values} errors={save.errors} onChange={change} saved={saved} disabled={offer.lock} readOnly={busy}
          uploads={uploads} />
      </FormFrame>
      {leave.prompt}
    </>
  );
}
