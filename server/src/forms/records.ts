// Records created or changed through a custom form. The form decides which values a request may carry and which it
// must; everything else about the record (kinds of values, links, the table's own required fields, versions, access)
// is the record store's, which every save here ends in. The form is read, then the record written: should the form or
// a field change in between, the store answers from the table as it then is (a field gone is the plain `busy` clash,
// a link default's record gone is that field's message), and the next try reads the form afresh.
import type { FieldDef, FormDef, FormField, LinkValue, RecordDto, TableDef } from '@shortline/shared';
import { NOT_ON_FORM, TODAY_DEFAULT, formInputs, isFormInputField, isRequiredOn } from '@shortline/shared/forms';
import type { AccessContext, Decision } from '../access/authorize.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import type { RecordStore } from '../records/store.js';
import { FIELD_REQUIRED, isMissingInput, validateRecordInput } from '../records/validate.js';
import { plainly, readForm } from './service.js';

export type FormValues = { ok: true; values: Record<string, unknown> } | { ok: false; fields: Record<string, string> };

/** The form's entries on input fields that are not its inputs: hidden, they carry a default instead (see `formInputs`). */
function hiddenDefaults(form: FormDef, table: TableDef): { entry: FormField; field: FieldDef }[] {
  const inputs = new Set(formInputs(form.fields, table).map(({ entry }) => entry));
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  return form.fields.flatMap((entry) => {
    const field = byId.get(entry.fieldId);
    return field && isFormInputField(field) && !inputs.has(entry) ? [{ entry, field }] : [];
  });
}

const isToday = (entry: FormField, field: FieldDef) => field.type === 'date' && entry.default === TODAY_DEFAULT;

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
 * What the form's writer may do with the table's fields: those their role hides from them, and those it lets them see
 * but not change. `fills` are the person fields a new record is given its maker in when the writer sets no one there
 * (`Decision.fill`), so a form does not ask for them. A writer who sees and may change everything has empty sets.
 */
export interface FormWriter { hidden: ReadonlySet<string>; readOnly: ReadonlySet<string>; fills?: ReadonlySet<string> }

const EVERYTHING: FormWriter = { hidden: new Set(), readOnly: new Set() };

/** Left out of a save, or sent as nothing. */
const leftEmpty = (values: ReadonlyMap<string, unknown>, id: string): boolean => {
  const v = values.get(id);
  return v === undefined || v === null || v === '';
};

/**
 * The values a form passes on to the record store, or every field message at once. `form` is as `readForm` gives it
 * whole. `today` is the account's date, needed only on create when the form has a hidden 'today' default. The form's
 * inputs are its entries on fields the writer receives; a value for anything else is not on the form. Required is not
 * asked of a field the writer may not change, nor of one their role fills with them on a new record.
 */
export function formValues(
  form: FormDef, table: TableDef, input: Record<string, unknown>, mode: 'create' | 'update', today: string | null,
  writer: FormWriter = EVERYTHING,
): FormValues {
  const inputs = formInputs(form.fields, table).filter(({ field }) => !writer.hidden.has(field.id));
  const inputIds = new Set(inputs.map(({ field }) => field.id));
  const fills = mode === 'create' ? writer.fills ?? new Set<string>() : new Set<string>();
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
    if (!isRequiredOn(entry, field) || writer.readOnly.has(field.id)) continue;
    if (mode === 'update' && !rest.has(field.id)) continue;
    if (fills.has(field.id) && leftEmpty(rest, field.id)) continue;
    if (isMissingInput(field, rest.get(field.id))) {
      problems.set(field.id, FIELD_REQUIRED);
      rest.delete(field.id);
    }
  }
  const defaults = mode === 'create' ? hiddenDefaults(form, table) : [];
  if (problems.size === 0) {
    // Defaults are for new entries only: a change through a form never overwrites a hidden field.
    for (const { entry, field } of defaults) rest.set(field.id, defaultValue(entry, field, today));
    return { ok: true, values: Object.fromEntries(rest) };
  }
  // So that one answer carries every message, the sent values left are checked as the store would check them: against
  // the fields the writer receives, with those they may not change, those the form gives and those the role fills with
  // them (when left empty) not asked to be filled in.
  const sent = new Map(rest);
  const given = new Set([...writer.readOnly, ...defaults.map(({ field }) => field.id)]);
  for (const id of fills) {
    if (!leftEmpty(sent, id)) continue;
    sent.delete(id);
    given.add(id);
  }
  const fields = table.fields.filter((f) => !writer.hidden.has(f.id));
  const checked = validateRecordInput(fields, Object.fromEntries(sent), mode, given);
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

/** What a writer's decision lets them do with the table's fields, for `formValues`. */
const writerOf = (decision: Decision): FormWriter => ({
  hidden: decision.hiddenFieldIds, readOnly: decision.readOnlyFieldIds, fills: new Set(decision.fill?.fieldIds ?? []),
});

/**
 * A refused form save, with every message the store would add: a person sent who is not one of the app's people is
 * told now, beside the form's own messages, not on the next try.
 */
async function refusal(
  store: RecordStore, ctx: AccessContext, table: TableDef, writer: FormWriter, input: Record<string, unknown>, fields: Record<string, string>,
): Promise<AppError> {
  const shown = table.fields.filter((f) => !writer.hidden.has(f.id));
  const people = await store.unknownPeople(ctx, shown, input, new Set(Object.keys(fields)));
  return refused({ ...fields, ...people });
}

/**
 * Makes a record through a custom form. The writer's own values go to the store as their input; the form's hidden
 * defaults go as values the server gives (`set`), saved whether or not the writer sees or may change their fields.
 */
export async function createThroughForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, input: Record<string, unknown>,
): Promise<RecordDto> {
  const { form, table } = await readForm(pool, store, ctx, formId, { whole: true });
  const writer = writerOf(await store.decide(ctx, table, 'add'));
  const defaults = hiddenDefaults(form, table);
  const needsToday = defaults.some(({ entry, field }) => isToday(entry, field));
  const today = needsToday ? await accountToday(pool, store, ctx.accountId) : null;
  const checked = formValues(form, table, input, 'create', today, writer);
  if (!checked.ok) throw await refusal(store, ctx, table, writer, input, checked.fields);
  const given = new Set(defaults.map(({ field }) => field.id));
  const own: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(checked.values)) (given.has(id) ? set : own)[id] = value;
  return store.create(ctx, table, own, { set });
}

/** Changes a record through a custom form: only the form's inputs, and only those sent. */
export async function updateThroughForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, recordId: string,
  version: number, input: Record<string, unknown>,
): Promise<RecordDto> {
  const { form, table } = await readForm(pool, store, ctx, formId, { whole: true });
  const writer = writerOf(await store.decide(ctx, table, 'change'));
  const checked = formValues(form, table, input, 'update', null, writer);
  if (!checked.ok) throw await refusal(store, ctx, table, writer, input, checked.fields);
  return store.update(ctx, table, recordId, version, checked.values);
}
