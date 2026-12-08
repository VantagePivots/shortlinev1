// Records created or changed through a custom form. The form decides which values a request may carry and which it
// must; everything else about the record (kinds of values, links, the table's own required fields, versions, access)
// is the record store's, which every save here ends in. The form is read, then the record written: should the form or
// a field change in between, the store answers from the table as it then is (a field gone is the plain `busy` clash,
// a link default's record gone is that field's message), and the next try reads the form afresh.
import type { FieldDef, FormDef, FormField, LinkValue, RecordDto, TableDef } from '@shortline/shared';
import { GIVEN_VALUE_BROKEN, NOT_ON_FORM, TODAY_DEFAULT, formInputs, isFormInputField, isRequiredOn } from '@shortline/shared/forms';
import { authorize, type AccessContext, type Decision } from '../access/authorize.js';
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

/**
 * The form's shown entries with a default whose field the writer's role hides or lets them see but not change: they
 * cannot give that field a value, so the form's default is the value it is given (see `createThroughForm`).
 */
function roleDefaults(form: FormDef, table: TableDef, writer: FormWriter): { entry: FormField; field: FieldDef }[] {
  const onForm = new Set(hiddenDefaults(form, table).map(({ entry }) => entry));
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  return form.fields.flatMap((entry) => {
    const field = byId.get(entry.fieldId);
    if (!field || !isFormInputField(field) || onForm.has(entry) || entry.default === null) return [];
    return writer.hidden.has(field.id) || writer.readOnly.has(field.id) ? [{ entry, field }] : [];
  });
}

const isToday = (entry: FormField, field: FieldDef) => field.type === 'date' && entry.default === TODAY_DEFAULT;

/** An entry's default as a value to save: today for a date's 'today', the record id for a link. */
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

/**
 * What a writer's decision lets them do with the table's fields, for `formValues`. For a writer who does not design the
 * table, a hidden entry whose default no longer reads (`stale`) is not an input either: the designer hid the field, and
 * only the designer can mend its default.
 */
const writerOf = (decision: Decision, stale: ReadonlySet<string>): FormWriter => ({
  hidden: new Set([...decision.hiddenFieldIds, ...stale]), readOnly: decision.readOnlyFieldIds,
  fills: new Set(decision.fill?.fieldIds ?? []),
});

/**
 * A refused form save, with every message the store would add (a person who is not of the app, a link to a record the
 * writer may not see), so all of them are told now, beside the form's own, not on the next try. With `broken` (a hidden
 * default no longer reads, for a writer who cannot mend it) the answer's message is `GIVEN_VALUE_BROKEN`, as the store's
 * is, with `fields` only when there are messages under fields the writer receives.
 */
async function refusal(
  store: RecordStore, ctx: AccessContext, table: TableDef, decision: Decision, input: Record<string, unknown>,
  fields: Record<string, string>, broken = false,
): Promise<AppError> {
  const problems = { ...fields, ...(await store.sentProblems(ctx, table, decision, input, new Set(Object.keys(fields)))) };
  if (!broken) return refused(problems);
  return Object.keys(problems).length > 0 ? new AppError('invalid', GIVEN_VALUE_BROKEN, problems) : new AppError('invalid', GIVEN_VALUE_BROKEN);
}

/** Whether the person designs the table: a designer mends a stale hidden default, anyone else is told to ask them. */
const designs = async (ctx: AccessContext, table: TableDef): Promise<boolean> => (await authorize(ctx, 'design', table.id)).allowed;

/**
 * Makes a record through a custom form. The writer's own values go to the store as their input. The form's defaults go
 * as values the server gives (`set`), saved whether or not the writer sees or may change their fields: those of entries
 * the form hides, and those of entries it shows on a field the writer's role hides or makes read-only, which the
 * writer cannot give another value (a value they send for one is refused by the store, as for any read-only field). A
 * hidden default that no longer reads is, for its designer, no default (the field is taken as an input, as it always
 * was); anyone else is refused with `GIVEN_VALUE_BROKEN`, together with the other messages of the save, and so is a
 * shown one on a field their role keeps them from giving a value.
 */
export async function createThroughForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, input: Record<string, unknown>,
): Promise<RecordDto> {
  const { form, table, stale, lapsed } = await readForm(pool, store, ctx, formId, { whole: true });
  const decision = await store.decide(ctx, table, 'add');
  const designer = await designs(ctx, table);
  const roleFixed = (id: string) => decision.hiddenFieldIds.has(id) || decision.readOnlyFieldIds.has(id);
  const broken = !designer && [...lapsed].some((id) => stale.has(id) || roleFixed(id));
  const writer = writerOf(decision, broken ? stale : new Set());
  const defaults = hiddenDefaults(form, table);
  const byRole = roleDefaults(form, table, writer);
  const needsToday = [...defaults, ...byRole].some(({ entry, field }) => isToday(entry, field));
  const today = needsToday ? await accountToday(pool, store, ctx.accountId) : null;
  const checked = formValues(form, table, input, 'create', today, writer);
  if (!checked.ok || broken) throw await refusal(store, ctx, table, decision, input, checked.ok ? {} : checked.fields, broken);
  const given = new Set(defaults.map(({ field }) => field.id));
  const own: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(checked.values)) (given.has(id) ? set : own)[id] = value;
  for (const { entry, field } of byRole) set[field.id] = defaultValue(entry, field, today);
  return store.create(ctx, table, own, { set });
}

/**
 * Changes a record through a custom form: only the form's inputs, and only those sent. A hidden entry whose default
 * no longer reads is an input only for its designer.
 */
export async function updateThroughForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, recordId: string,
  version: number, input: Record<string, unknown>,
): Promise<RecordDto> {
  const { form, table, stale } = await readForm(pool, store, ctx, formId, { whole: true });
  const decision = await store.decide(ctx, table, 'change');
  const writer = writerOf(decision, stale.size > 0 && !(await designs(ctx, table)) ? stale : new Set());
  const checked = formValues(form, table, input, 'update', null, writer);
  if (!checked.ok) throw await refusal(store, ctx, table, decision, input, checked.fields);
  return store.update(ctx, table, recordId, version, checked.values);
}
