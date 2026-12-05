import { useState } from 'react';
import type { CellValue, FormDef, RecordDto, TableDef } from '@shortline/shared';
import { formInputs } from '@shortline/shared/forms';
import { ApiFailure } from '../api/client';
import { sameValue, toWire, type WireValue } from '../tables/values';
import { FormFields } from './FormFields';
import { FormFrame, SaveAlert } from './FormFrame';
import { useFormSave } from './useFormSave';

const GENERIC = 'Something went wrong. Try again.';

export interface FormEditProps {
  table: TableDef;
  form: FormDef;
  record: RecordDto;
  justSaved: boolean;
  back: { to: string; label: string };
  update(version: number, values: Record<string, WireValue>): Promise<RecordDto>;
  /** Fetches the record again; the page then shows the fresh copy. */
  reload(): Promise<unknown>;
}

/**
 * A saved record through a form. The record shown is the one this page opened with or last saved; a copy of it fetched
 * later is not shown here, so it can never replace what is being typed (Reload starts a new edit from the fresh copy).
 */
export function FormEdit({ table, form, record, justSaved, back, update, reload }: FormEditProps) {
  const [saved, setSaved] = useState(record);
  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...record.values }));
  const [showSaved, setShowSaved] = useState(justSaved);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const save = useFormSave(form, table);
  const { offer, busy } = save;

  function change(fieldId: string, value: CellValue) {
    setValues((all) => ({ ...all, [fieldId]: value }));
    setShowSaved(false);
    save.edited(fieldId);
  }

  async function submit() {
    if (offer.lock) return;
    const changed: Record<string, WireValue> = {};
    for (const { field } of formInputs(form.fields, table)) {
      const value = values[field.id] ?? null;
      if (!sameValue(value, saved.values[field.id] ?? null)) changed[field.id] = toWire(value);
    }
    setShowSaved(false);
    setReloadError(null);
    const ok = await save.run(async () => {
      if (Object.keys(changed).length === 0) return;
      const next = await update(saved.version, changed);
      setSaved(next);
      setValues({ ...next.values });
    });
    if (ok) setShowSaved(true);
  }

  async function runReload() {
    setReloadError(null);
    try {
      await reload();
      save.reloaded();
    } catch (err) {
      setReloadError(err instanceof ApiFailure ? err.message : GENERIC);
    }
  }

  // After a version conflict Reload fetches the saved record and replaces what was typed. A refusal seen twice
  // (offer.reload 'keep') gets only its message here.
  const reloadAction = offer.reload === 'replace' ? { label: 'Reload', run: runReload } : null;

  return (
    <FormFrame table={table} form={form} back={back} status={showSaved ? 'Saved' : ''} onSubmit={() => void submit()}
      alert={<SaveAlert offer={offer} message={reloadError} busy={busy} onTryAgain={() => void submit()} reload={reloadAction} />}>
      <FormFields table={table} form={form} values={values} errors={save.errors} onChange={change} saved={saved} disabled={offer.lock} readOnly={busy} />
      <button type="submit" className="primary" disabled={busy || offer.lock}>Save</button>
    </FormFrame>
  );
}
