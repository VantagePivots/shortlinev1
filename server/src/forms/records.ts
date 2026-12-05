// Records created or changed through a custom form. The form decides which values a request may carry and which it
// must; everything else about the record (kinds of values, links, the table's own required fields, versions, access)
// is the record store's, which every save here ends in. The form is read, then the record written: should the form or
// a field change in between, the store answers from the table as it then is (a field gone is the plain `busy` clash,
// a link default's record gone is that field's message), and the next try reads the form afresh.
import type { FieldDef, FormDef, FormField, LinkValue, RecordDto, TableDef } from '@shortline/shared';
import { NOT_ON_FORM, formInputs, isFormInputField, isRequiredOn } from '@shortline/shared/forms';
import type { AccessContext } from '../access/authorize.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import type { RecordStore } from '../records/store.js';
import { isMissingInput, validateRecordInput } from '../records/validate.js';
import { plainly, readForm } from './service.js';

export type FormValues = { ok: true; values: Record<string, unknown> } | { ok: false; fields: Record<string, string> };

const REQUIRED = 'This field is required';
const TODAY = 'today';

/** The form's hidden entries that carry a default rather than asking for a value (see `formInputs`). */
function hiddenDefaults(form: FormDef, table: TableDef): { entry: FormField; field: FieldDef }[] {
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const out: { entry: FormField; field: FieldDef }[] = [];
  for (const entry of form.fields) {
    const field = byId.get(entry.fieldId);
    if (field && isFormInputField(field) && entry.hidden && entry.default !== null) out.push({ entry, field });
  }
  return out;
}

const isToday = (entry: FormField, field: FieldDef) => field.type === 'date' && entry.default === TODAY;

/** A hidden entry's default as a value to save: today for a date's 'today', the record id for a link. */
function defaultValue(entry: FormField, field: FieldDef, today: string | null): unknown {
  if (isToday(entry, field)) {
    if (today === null) throw new Error('A form with a hidden today default needs today');
    return today;
  }
  const d = entry.default;
  return typeof d === 'object' && d !== null ? (d as LinkValue).id : d;
}

/**
 * The values a form passes on to the record store, or every field message at once. `form` is as `readForm` gives it.
 * `today` is the account's date, needed only on create when the form has a hidden 'today' default.
 */
export function formValues(
  form: FormDef, table: TableDef, input: Record<string, unknown>, mode: 'create' | 'update', today: string | null,
): FormValues {
  const inputs = formInputs(form.fields, table);
  const inputIds = new Set(inputs.map(({ field }) => field.id));
  const problems = new Map<string, string>();
  // A form takes from a request only its shown inputs. Hidden fields are never taken from a request, whatever is sent
  // for them: their defaults are added by the server below, after the sent values are checked.
  const rest = new Map<string, unknown>();
  for (const [id, raw] of Object.entries(input)) {
    if (raw === undefined) continue;
    if (inputIds.has(id)) rest.set(id, raw);
    else problems.set(id, NOT_ON_FORM);
  }
  for (const { entry, field } of inputs) {
    if (!isRequiredOn(entry, field)) continue;
    if (mode === 'update' && !rest.has(field.id)) continue;
    if (isMissingInput(field, rest.get(field.id))) {
      problems.set(field.id, REQUIRED);
      rest.delete(field.id);
    }
  }
  // Defaults are for new entries only: a change through a form never overwrites a hidden field.
  if (mode === 'create') {
    for (const { entry, field } of hiddenDefaults(form, table)) rest.set(field.id, defaultValue(entry, field, today));
  }
  if (problems.size === 0) return { ok: true, values: Object.fromEntries(rest) };
  // So that one answer carries every message, what is left is checked as the store would check it.
  const checked = validateRecordInput(table.fields, Object.fromEntries(rest), mode, new Set());
  if (!checked.ok) {
    for (const [id, message] of Object.entries(checked.fields)) if (!problems.has(id)) problems.set(id, message);
  }
  return { ok: false, fields: Object.fromEntries(problems) };
}

/** The account's date now, as the database works it out for formulas, in the account's zone. */
async function accountToday(pool: Pool, store: RecordStore, accountId: string): Promise<string> {
  return plainly(store.log, 'read', async () => {
    const zone = await accountTimeZone(pool, accountId);
    const { rows } = await pool.query<{ d: string }>('select core.formula_today($1)::text as d', [zone]);
    return rows[0]!.d;
  });
}

const refused = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);

/** Makes a record through a custom form. */
export async function createThroughForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, input: Record<string, unknown>,
): Promise<RecordDto> {
  const { form, table } = await readForm(pool, store, ctx, formId);
  const needsToday = hiddenDefaults(form, table).some(({ entry, field }) => isToday(entry, field));
  const today = needsToday ? await accountToday(pool, store, ctx.accountId) : null;
  const checked = formValues(form, table, input, 'create', today);
  if (!checked.ok) throw refused(checked.fields);
  return store.create(ctx, table, checked.values);
}

/** Changes a record through a custom form: only the form's inputs, and only those sent. */
export async function updateThroughForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, recordId: string,
  version: number, input: Record<string, unknown>,
): Promise<RecordDto> {
  const { form, table } = await readForm(pool, store, ctx, formId);
  const checked = formValues(form, table, input, 'update', null);
  if (!checked.ok) throw refused(checked.fields);
  return store.update(ctx, table, recordId, version, checked.values);
}
