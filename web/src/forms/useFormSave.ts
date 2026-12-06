import { useEffect, useRef, useState } from 'react';
import type { FormDef, TableDef } from '@shortline/shared';
import { formInputs } from '@shortline/shared/forms';
import { useSaveFailure } from '../tables/saveFailure';
import { focusField } from './FormFields';

/**
 * Saving a whole form: one save at a time (a second press while one is out sends nothing), the messages under inputs
 * (each cleared when its input changes), and what to show and offer after a failure, by the shared `useSaveFailure`. After
 * a failure with messages, the first field with one, in form order, is focused and brought into view. `record` says
 * whether the form shows a saved record (false for a new entry).
 */
export function useFormSave(form: FormDef, table: TableDef, { record }: { record: boolean }) {
  const failed = useSaveFailure({ form: true, record });
  const out = useRef(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A field to focus once the page has drawn the failure and its inputs take typing again.
  const [focusOn, setFocusOn] = useState<{ fieldId: string } | null>(null);
  const inputIds = formInputs(form.fields, table).map(({ field }) => field.id);

  useEffect(() => {
    if (focusOn) focusField(focusOn.fieldId, true);
  }, [focusOn]);

  /** Sends one save; resolves true when it went through. */
  async function run(send: () => Promise<void>): Promise<boolean> {
    if (out.current) return false;
    out.current = true;
    setBusy(true);
    setErrors({});
    failed.sending();
    try {
      await send();
      failed.succeeded();
      return true;
    } catch (err) {
      const offer = failed.failed(err, inputIds);
      setErrors(offer.fields);
      const first = inputIds.find((id) => id in offer.fields);
      if (first !== undefined) setFocusOn({ fieldId: first });
      return false;
    } finally {
      out.current = false;
      setBusy(false);
    }
  }

  function edited(fieldId: string) {
    setErrors(({ [fieldId]: _gone, ...rest }) => rest);
    failed.edited();
  }

  /** The page fetched its form (and record) again: nothing shown, and the count of refusals starts again. */
  function reloaded() {
    setErrors({});
    failed.reloaded();
  }

  return { busy, errors, offer: failed.offer, run, edited, reloaded };
}

/** A page's reload as offered after a failed save: its button text and what it does. */
export interface ReloadAction { label: string; run(): Promise<void> }
