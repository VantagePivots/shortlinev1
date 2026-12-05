import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { CellValue, FieldDef, FormDef, FormField, RecordDto, TableDef } from '@shortline/shared';
import { formInputs, formShows, isRequiredOn } from '@shortline/shared/forms';
import { CellEditor } from '../tables/CellEditor';
import { LinkPicker } from '../tables/LinkPicker';
import { useSaveFailure, type SaveOffer } from '../tables/saveFailure';
import { displayText, isLinkValue } from '../tables/values';

/** A choice field with at most this many choices is a row of buttons; with more it is a list to pick from. */
const MAX_CHOICE_BUTTONS = 6;

export interface FormFieldsProps {
  table: TableDef;
  form: FormDef;
  values: Record<string, CellValue>;
  errors: Record<string, string>;
  onChange(fieldId: string, value: CellValue): void;
  /** Whose calculated lines to show; null on a new entry, which shows none. */
  saved: RecordDto | null;
  disabled?: boolean;
}

type Line = { entry: FormField; field: FieldDef; input: boolean };

/** The form's inputs and, for a saved record, its calculated lines, in form order. */
function linesOf(form: FormDef, table: TableDef, withCalculated: boolean): Line[] {
  const byId = new Map<string, Line>();
  for (const { entry, field } of formInputs(form.fields, table)) byId.set(field.id, { entry, field, input: true });
  if (withCalculated) for (const { entry, field } of formShows(form.fields, table)) byId.set(field.id, { entry, field, input: false });
  return form.fields.flatMap((entry) => byId.get(entry.fieldId) ?? []);
}

/** One line per field, labels above inputs, in one column; each message sits under its input and describes it. */
export function FormFields({ table, form, values, errors, onChange, saved, disabled = false }: FormFieldsProps) {
  return (
    <fieldset disabled={disabled} className="record-lock form-lines">
      {linesOf(form, table, saved !== null).map(({ entry, field, input }) => (
        <div className="field" data-field-id={field.id} key={field.id}>
          {input ? (
            <InputLine field={field} required={isRequiredOn(entry, field)} value={values[field.id] ?? null} error={errors[field.id]}
              onChange={(v) => onChange(field.id, v)} />
          ) : (
            <CalculatedLine field={field} value={saved?.values[field.id] ?? null} />
          )}
        </div>
      ))}
    </fieldset>
  );
}

function Head({ field, required, htmlFor }: { field: FieldDef; required: boolean; htmlFor?: string }) {
  return (
    <div className="field-head">
      {htmlFor ? <label className="field-label" htmlFor={htmlFor}>{field.name}</label> : <span className="field-label">{field.name}</span>}
      {required ? <span className="required-mark">Required</span> : null}
    </div>
  );
}

function CalculatedLine({ field, value }: { field: FieldDef; value: CellValue }) {
  const id = useId();
  return (
    <>
      <Head field={field} required={false} htmlFor={id} />
      <output id={id} className="calculated">{displayText(value, field)}</output>
    </>
  );
}

interface InputProps {
  field: FieldDef;
  required: boolean;
  value: CellValue;
  error: string | undefined;
  onChange(value: CellValue): void;
}

function InputLine({ field, required, value, error, onChange }: InputProps) {
  const id = useId();
  if (field.type === 'link') {
    return (
      <>
        <Head field={field} required={required} />
        <LinkPicker field={field} value={isLinkValue(value) ? value : null} label={field.name} error={error} onCommit={onChange} />
      </>
    );
  }
  if (field.type === 'checkbox') {
    const choices: [string, boolean][] = [['Yes', true], ['No', false]];
    return (
      <>
        <Head field={field} required={required} />
        <ButtonGroup name={field.name} error={error}
          buttons={choices.map(([text, meaning]) => ({ text, pressed: value === meaning, press: () => { if (value !== meaning) onChange(meaning); } }))} />
      </>
    );
  }
  const options = field.options ?? [];
  if (field.type === 'choice' && options.length <= MAX_CHOICE_BUTTONS) {
    // A value no longer among the choices is still shown, pressed, until another is chosen.
    const shown = typeof value === 'string' && value !== '' && !options.includes(value) ? [...options, value] : options;
    return (
      <>
        <Head field={field} required={required} />
        <ButtonGroup name={field.name} error={error}
          buttons={shown.map((option) => ({
            text: option,
            pressed: value === option,
            // Pressing the chosen one again clears it, unless the field must have a value.
            press: () => {
              if (value !== option) onChange(option);
              else if (!required) onChange(null);
            },
          }))} />
      </>
    );
  }
  return (
    <>
      <Head field={field} required={required} htmlFor={id} />
      <CellEditor live id={id} required={required} field={field} value={value} error={error} onCommit={onChange} />
    </>
  );
}

function ButtonGroup({ name, error, buttons }: { name: string; error: string | undefined; buttons: { text: string; pressed: boolean; press(): void }[] }) {
  const errorId = `${useId()}-error`;
  return (
    <div className="cell">
      <div role="group" aria-label={name} aria-describedby={error ? errorId : undefined} className="choice-group">
        {buttons.map((b) => <button type="button" key={b.text} aria-pressed={b.pressed} onClick={b.press}>{b.text}</button>)}
      </div>
      {error ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
    </div>
  );
}

/** Puts focus on the first input, select or button on a field's line of the open form, and when `scroll`, brings it to the middle of the screen. */
export function focusField(fieldId: string, scroll: boolean): void {
  const line = [...document.querySelectorAll('.form-fill [data-field-id]')].find((el) => el.getAttribute('data-field-id') === fieldId);
  const target = line?.querySelector<HTMLElement>('input, select, button');
  if (!target) return;
  target.focus({ preventScroll: scroll });
  if (scroll && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' });
}

/**
 * Saving a whole form: one save at a time (a second press while one is out sends nothing), the messages under inputs
 * (each cleared when its input changes), and what to show and offer after a failure, by the shared `useSaveFailure`. After
 * a failure with messages, the first field with one, in form order, is focused and brought into view.
 */
export function useFormSave(form: FormDef, table: TableDef) {
  const failed = useSaveFailure();
  const out = useRef(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A field to focus once the page has drawn the failure (its inputs are disabled until then).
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

  return { busy, errors, offer: failed.offer, run, edited, reloaded: failed.reloaded };
}

/** A page's reload as offered after a failed save: its button text and what it does. */
export interface ReloadAction { label: string; run(): Promise<void> }

/** The alert above a form after a failed save, with `Try again` and the page's reload when the offer has them. */
export function SaveAlert({ offer, message, busy, onTryAgain, reload }: {
  offer: SaveOffer;
  /** Shown in place of the offer's alert (a reload that failed). */
  message?: string | null;
  busy: boolean;
  onTryAgain(): void;
  reload?: ReloadAction | null;
}) {
  const text = message ?? offer.alert;
  if (text === null) return null;
  return (
    <div role="alert" className="form-alert grid-alert">
      <span>{text}</span>
      {offer.tryAgain ? <button type="button" disabled={busy} onClick={onTryAgain}>Try again</button> : null}
      {reload ? <button type="button" onClick={() => void reload.run()}>{reload.label}</button> : null}
    </div>
  );
}

/** The page a form is filled in on: back link, table name, the form's name, the Saved line, the alert, then the form. */
export function FormFrame({ table, form, back, status, alert, onSubmit, children }: {
  table: TableDef;
  form: FormDef;
  back: { to: string; label: string };
  status: string;
  alert: ReactNode;
  onSubmit(): void;
  children: ReactNode;
}) {
  return (
    <section className="page form-page">
      <Link className="back" to={back.to}>{back.label}</Link>
      <p className="form-table">{table.name}</p>
      <h1>{form.name}</h1>
      <p role="status" className="saved">{status}</p>
      {alert}
      <form className="form-fill" noValidate onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {children}
      </form>
    </section>
  );
}
