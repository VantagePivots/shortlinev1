import { useState } from 'react';
import type { CellValue, FormDef, RecordDto, TableDef } from '@shortline/shared';
import { TODAY_DEFAULT, formInputs, todayIn } from '@shortline/shared/forms';
import { isLinkValue, toWire, type WireValue } from '../tables/values';
import { FormFields } from './FormFields';
import { FormFrame, SaveAlert } from './FormFrame';
import { useFormSave } from './useFormSave';

export interface FormEntryProps {
  table: TableDef;
  form: FormDef;
  timeZone: string;
  /** What the first entry starts with, over the form's defaults. */
  initial?: Record<string, CellValue>;
  back: { to: string; label: string };
  create(values: Record<string, WireValue>): Promise<RecordDto>;
  /** After Save. */
  onSaved(record: RecordDto): void;
}

/**
 * Each input's starting value from its default as read: a date's 'today' is today in the account's time zone, a number
 * (stored as a decimal string) is a number, a link is its record's id and name.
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

/** The inputs that hold a value, as the request carries them; an empty input is left out. */
function entryToSend(form: FormDef, table: TableDef, values: Record<string, CellValue>): Record<string, WireValue> {
  const sent: Record<string, WireValue> = {};
  for (const { field } of formInputs(form.fields, table)) {
    const value = values[field.id] ?? null;
    if (value !== null && value !== '') sent[field.id] = toWire(value);
  }
  return sent;
}

/** A new entry through a form. Nothing typed is changed by a failed save; the inputs take nothing while a save is out. */
export function FormEntry({ table, form, timeZone, initial, back, create, onSaved }: FormEntryProps) {
  const [values, setValues] = useState<Record<string, CellValue>>(() => ({ ...startingValues(form, table, timeZone, new Date()), ...initial }));
  const save = useFormSave(form, table);
  const { offer, busy } = save;

  function change(fieldId: string, value: CellValue) {
    setValues((all) => ({ ...all, [fieldId]: value }));
    save.edited(fieldId);
  }

  async function submit() {
    const sent = entryToSend(form, table, values);
    await save.run(async () => {
      const record = await create(sent);
      onSaved(record);
    });
  }

  return (
    <FormFrame table={table} form={form} back={back} status="" onSubmit={() => void submit()}
      // A refusal seen twice (offer.reload 'keep') gets only its message here. A new entry is never locked: a lock waits for
      // a saved record to be fetched again, and there is none.
      alert={<SaveAlert offer={offer} busy={busy} onTryAgain={() => void submit()} />}>
      <FormFields table={table} form={form} values={values} errors={save.errors} onChange={change} saved={null} readOnly={busy} />
      <button type="submit" className="primary" disabled={busy}>Save</button>
    </FormFrame>
  );
}
