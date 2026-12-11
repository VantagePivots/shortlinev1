import { ATTACHMENT_CANT } from './files.js';
import { isCalculatedFieldType, isPlainFieldType } from './formula/fields.js';
import { PERSON_CANT } from './people.js';
import type { FieldDef, FormDef, FormField, FormFieldInput, TableDef } from './types.js';

export const DEFAULT_FORM_ID = 'default';
export const DEFAULT_FORM_NAME = 'All fields';
export const FORM_LIMITS = { maxForms: 50 } as const;
/** The field message for a value sent for a field the form does not take. */
export const NOT_ON_FORM = 'This field is not on this form';
/** The field message for a value sent for a field the table does not have (the record store's answer). */
export const UNKNOWN_FIELD = 'Unknown field';
/**
 * The record store's answer when a value the app gives a new record itself (a form's hidden default) no longer fits a
 * field its writer does not receive: the field is not named, and only someone who designs the app can mend it.
 */
export const GIVEN_VALUE_BROKEN = 'A value this app fills in for you no longer works. Ask the person who set up the app to fix it.';
/** The record store's answer to a save from a version that is no longer the record's, when a person changed it since. */
export const RECORD_CHANGED = 'Someone else changed this record. Reload to see their changes.';
/** The same answer when the record's last change was an automation's. */
export const RECORD_CHANGED_BY_AUTOMATION = 'An automation changed this record after you opened it.';

/** A plain field, a link, an attachment or a person field: a form can take a value for it. */
export function isFormInputField(field: FieldDef): boolean {
  return isPlainFieldType(field.type) || field.type === 'link' || field.type === 'attachment' || field.type === 'user';
}

const byPosition = (a: FieldDef, b: FieldDef): number => a.position - b.position;

/** Every field a form can take, in field order, required as the table says; an Automatic number is there too, as a line that is shown and never filled in. */
export function defaultForm(table: TableDef): FormDef {
  const fields: FormField[] = table.fields.filter((f) => isFormInputField(f) || f.type === 'autonumber').sort(byPosition).map((f) =>
    ({ fieldId: f.id, hidden: false, required: f.required, default: null, keep: false }));
  return { id: DEFAULT_FORM_ID, name: DEFAULT_FORM_NAME, tableId: table.id, fields };
}

export type AnyFormField = FormFieldInput | FormField;

function withFields<E extends AnyFormField>(entries: readonly E[], table: TableDef, keep: (field: FieldDef, entry: E) => boolean) {
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const out: { entry: E; field: FieldDef }[] = [];
  for (const entry of entries) {
    const field = byId.get(entry.fieldId);
    if (field && keep(field, entry)) out.push({ entry, field });
  }
  return out;
}

/**
 * The entries that take a value on a new entry, in form order. A hidden field whose default was dropped (it reads
 * null) is asked for instead of being left empty.
 */
export function formInputs<E extends AnyFormField>(entries: readonly E[], table: TableDef): { entry: E; field: FieldDef }[] {
  return withFields(entries, table, (field, entry) => isFormInputField(field) && (!entry.hidden || entry.default === null));
}

/** The entries whose field is calculated, in form order: shown as read-only lines. */
export function formShows<E extends AnyFormField>(entries: readonly E[], table: TableDef): { entry: E; field: FieldDef }[] {
  return withFields(entries, table, (field) => isCalculatedFieldType(field.type));
}

export function isRequiredOn(entry: AnyFormField, field: FieldDef): boolean {
  return entry.required || field.required;
}

/** The list message for a form none of whose fields takes a value. */
export const NOTHING_TO_FILL = 'Put at least one field on the form that takes a value';

/** An entry that gives its field a value on a new entry: an input field shown, or not shown with a default. */
const takesValue = (entry: FormFieldInput, field: FieldDef | undefined): boolean =>
  field !== undefined && isFormInputField(field) && (!entry.hidden || entry.default !== null);

/**
 * What is wrong with a form's design, keyed by field id, or `fields` for the list as a whole: fields the table requires
 * left off, or else no field that takes a value. Assumes each entry names a different field of the table.
 */
export function formDesignProblems(entries: readonly FormFieldInput[], table: TableDef): Record<string, string> {
  const problems: Record<string, string> = {};
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const present = new Set<string>();
  for (const entry of entries) {
    const field = byId.get(entry.fieldId);
    if (!field) continue;
    present.add(field.id);
    if (isCalculatedFieldType(field.type)) {
      if (entry.hidden || entry.required || entry.keep || entry.default !== null) {
        problems[field.id] = field.type === 'autonumber' ? 'An automatic number can only be shown' : 'A calculated field can only be shown';
      }
    } else if (field.type === 'attachment') {
      if (entry.hidden || entry.keep || entry.default !== null) problems[field.id] = ATTACHMENT_CANT.beHiddenOnForm;
    } else if (field.type === 'user') {
      if (entry.hidden || entry.default !== null) problems[field.id] = PERSON_CANT.beDefaulted;
    } else if (entry.hidden && entry.default === null) {
      problems[field.id] = 'A field that is not shown needs a default';
    }
  }
  const missing = table.fields.filter((f) => isFormInputField(f) && f.required && !present.has(f.id)).sort(byPosition);
  if (missing.length > 0) problems.fields = `Fields the table requires must be on the form: ${missing.map((f) => f.name).join(', ')}`;
  else if (!entries.some((e) => takesValue(e, byId.get(e.fieldId)))) problems.fields = NOTHING_TO_FILL;
  return problems;
}

/** A date entry's default that means the day the form is filled in, in the account's time zone (`todayIn`). */
export const TODAY_DEFAULT = 'today';

/** The calendar date, `YYYY-MM-DD`, in a time zone at an instant; the UTC date for a zone the runtime does not know. */
export function todayIn(timeZone: string, now: Date): string {
  try {
    if (typeof timeZone !== 'string') throw new TypeError('time zone');
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
