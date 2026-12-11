import { useId } from 'react';
import type { CellValue, FieldDef, FormDef, FormField, RecordDto, TableDef } from '@tabulary/shared';
import { AUTONUMBER_MESSAGES } from '@tabulary/shared/autonumber';
import { formInputs, formShows, isRequiredOn } from '@tabulary/shared/forms';
import { rightsOf } from '../access';
import { AttachmentFiles, AttachmentInput } from '../files/AttachmentInput';
import type { Uploads } from '../files/useUploads';
import { CellEditor } from '../tables/CellEditor';
import { LinkPicker } from '../tables/LinkPicker';
import { displayText, filesOf, isLinkValue } from '../tables/values';

/** A choice field with at most this many choices is a row of buttons; with more it is a list to pick from. */
const MAX_CHOICE_BUTTONS = 6;

export interface FormFieldsProps {
  table: TableDef;
  form: FormDef;
  values: Record<string, CellValue>;
  errors: Record<string, string>;
  onChange(fieldId: string, value: CellValue): void;
  /** Whose calculated lines to show; null on a new entry, which shows none but an Automatic number's: Given when saved. */
  saved: RecordDto | null;
  /**
   * On a new entry, what each field starts with (its default): a field the reader's role makes read-only shows this, the
   * value the app gives the new record, never what was typed in it before a reload made it read-only.
   */
  starting?: Record<string, CellValue>;
  /** Locks every line (after a version conflict, until Reload). */
  disabled?: boolean;
  /**
   * A save is out: what is shown must stay what was sent, without taking focus from whatever holds it (a disabled control
   * loses focus, which closes a phone's keyboard). Text boxes are read-only; buttons, lists and link picks change nothing.
   */
  readOnly?: boolean;
  /** The page's uploads; a file added on an attachment line is uploaded through them. */
  uploads: Uploads;
}

type Line = { entry: FormField; field: FieldDef; input: boolean };

/**
 * The form's inputs the reader may set: those their role does not make read-only. Whether they may add or change records
 * at all is the page's to say.
 */
export function writableInputs(form: FormDef, table: TableDef): { entry: FormField; field: FieldDef }[] {
  const { readOnly } = rightsOf(table);
  return formInputs(form.fields, table).filter(({ field }) => !readOnly.includes(field.id));
}

/**
 * The inputs the reader may set and, for a saved record, its calculated lines and the fields their role makes read-only
 * (shown as calculated ones are), in form order. A new entry shows a read-only field only when the form gives it a
 * default, which is what the app saves in it.
 */
function linesOf(form: FormDef, table: TableDef, withCalculated: boolean): Line[] {
  const byId = new Map<string, Line>();
  for (const { entry, field } of formInputs(form.fields, table)) {
    if (withCalculated || entry.default !== null) byId.set(field.id, { entry, field, input: false });
  }
  for (const { entry, field } of writableInputs(form, table)) byId.set(field.id, { entry, field, input: true });
  for (const { entry, field } of formShows(form.fields, table)) {
    // A new entry has no number to show yet, but says it will be given one.
    if (withCalculated || field.type === 'autonumber') byId.set(field.id, { entry, field, input: false });
  }
  return form.fields.flatMap((entry) => byId.get(entry.fieldId) ?? []);
}

/** One line per field, labels above inputs, in one column; each message sits under its input and describes it. */
export function FormFields({ table, form, values, errors, onChange, saved, starting, disabled = false, readOnly = false, uploads }: FormFieldsProps) {
  const lines = linesOf(form, table, saved !== null);
  // Only the first person line says while the app's people are read and why they could not be; the others are quiet.
  const speaker = lines.find((l) => l.input && l.field.type === 'user')?.field.id;
  return (
    <fieldset disabled={disabled} className="record-lock form-lines">
      {lines.map(({ entry, field, input }) => (
        <div className="field" data-field-id={field.id} key={field.id}>
          {input ? (
            <InputLine field={field} required={isRequiredOn(entry, field)} value={values[field.id] ?? null} error={errors[field.id]}
              readOnly={readOnly} quiet={field.id !== speaker} uploads={uploads} onChange={(v) => { if (!readOnly) onChange(field.id, v); }} />
          ) : (
            <ShownLine field={field} value={(saved ? saved.values : starting ?? values)[field.id] ?? null} fresh={saved === null} />
          )}
        </div>
      ))}
    </fieldset>
  );
}

/** The field's name above its input, and `Required` beside it (with `requiredId`, so a group can be described by it). */
function Head({ field, required, htmlFor, requiredId }: { field: FieldDef; required: boolean; htmlFor?: string; requiredId?: string }) {
  return (
    <div className="field-head">
      {htmlFor ? <label className="field-label" htmlFor={htmlFor}>{field.name}</label> : <span className="field-label">{field.name}</span>}
      {required ? <span id={requiredId} className="required-mark">Required</span> : null}
    </div>
  );
}

/** A value the reader cannot change: as text, or for files, each one to open. */
function ShownLine({ field, value, fresh }: { field: FieldDef; value: CellValue; fresh: boolean }) {
  const files = field.type === 'attachment' ? filesOf(value) : [];
  if (files.length === 0) return <CalculatedLine field={field} value={value} fresh={fresh} />;
  return (
    <>
      <Head field={field} required={false} />
      <AttachmentFiles files={files} label={field.name} />
    </>
  );
}

function CalculatedLine({ field, value, fresh }: { field: FieldDef; value: CellValue; fresh: boolean }) {
  const id = useId();
  // On a new entry an Automatic number has no value yet: it is given when the record is saved.
  const text = fresh && field.type === 'autonumber' ? AUTONUMBER_MESSAGES.given : displayText(value, field);
  return (
    <>
      <Head field={field} required={false} htmlFor={id} />
      <output id={id} className="calculated">{text}</output>
    </>
  );
}

interface InputProps {
  field: FieldDef;
  required: boolean;
  value: CellValue;
  error: string | undefined;
  readOnly: boolean;
  /** A person line that says nothing about reading the app's people (another line says it). */
  quiet: boolean;
  uploads: Uploads;
  onChange(value: CellValue): void;
}

function InputLine({ field, required, value, error, readOnly, quiet, uploads, onChange }: InputProps) {
  const id = useId();
  // A button group has no input to carry aria-required, so it is described by the Required mark.
  const requiredId = `${id}-required`;
  const groupHead = <Head field={field} required={required} requiredId={requiredId} />;
  const describedBy = required ? requiredId : undefined;
  if (field.type === 'link') {
    return (
      <>
        <Head field={field} required={required} />
        <LinkPicker field={field} value={isLinkValue(value) ? value : null} label={field.name} required={required} readOnly={readOnly} error={error} onCommit={onChange} />
      </>
    );
  }
  if (field.type === 'attachment') {
    return (
      <>
        {groupHead}
        <AttachmentInput field={field} label={field.name} value={filesOf(value)} uploads={uploads} error={error} describedBy={describedBy}
          readOnly={readOnly} onChange={onChange} />
      </>
    );
  }
  if (field.type === 'checkbox') {
    const choices: [string, boolean][] = [['Yes', true], ['No', false]];
    return (
      <>
        {groupHead}
        <ButtonGroup name={field.name} describedBy={describedBy} error={error} readOnly={readOnly}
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
        {groupHead}
        <ButtonGroup name={field.name} describedBy={describedBy} error={error} readOnly={readOnly}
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
      <CellEditor live id={id} required={required} readOnly={readOnly} quiet={quiet} field={field} value={value} error={error} onCommit={onChange} />
    </>
  );
}

function ButtonGroup({ name, describedBy, error, readOnly, buttons }: {
  name: string;
  describedBy: string | undefined;
  error: string | undefined;
  /** The buttons say they are unavailable and do nothing, keeping focus (a disabled button would lose it). */
  readOnly: boolean;
  buttons: { text: string; pressed: boolean; press(): void }[];
}) {
  const errorId = `${useId()}-error`;
  const description = [describedBy, error ? errorId : undefined].filter(Boolean).join(' ');
  return (
    <div className="cell">
      <div role="group" aria-label={name} aria-describedby={description || undefined} className="choice-group">
        {buttons.map((b) => <button type="button" key={b.text} aria-pressed={b.pressed} aria-disabled={readOnly ? true : undefined}
          onClick={() => { if (!readOnly) b.press(); }}>{b.text}</button>)}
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
