// A table's custom forms: design metadata in core.forms and core.form_fields, locked and checked like tables and
// fields. The default form is worked out from the table (`defaultForm`) and never stored, so it cannot be changed or
// deleted; its summary heads every list. Every call confines a form or table id to the caller's app before anything
// else, so another app's or account's form answers exactly as a missing one does. Writes hold the table's core.tables
// row and then the form row (the design lock order), and read the table's fields only once those are held.
import { randomUUID } from 'node:crypto';
import type { FieldDef, FormDef, FormField, FormFieldInput, FormSummary, LinkValue, TableDef } from '@shortline/shared';
import { DEFAULT_FORM_ID, DEFAULT_FORM_NAME, FORM_LIMITS, formDesignProblems, isFormInputField } from '@shortline/shared/forms';
import { authorize, type AccessContext } from '../access/authorize.js';
import type { Pool, PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { checkName, isUniqueViolation, isUuid, notFound } from '../lib/common.js';
import type { RecordStore } from '../records/store.js';
import { checkValue, type Checked } from '../records/validate.js';
import { getTable, getTables, type Queryable } from '../schema/load.js';
import { designTransaction, lockTables, requireDesign } from '../schema/service.js';
import { isCalculatedType } from '../schema/fieldTypes.js';

const NOT_A_LIST = "Give the form's fields as a list";
const NOT_OF_TABLE = 'Choose fields of this table';
const ONCE = 'A field can be on a form only once';
const RECORD_GONE = 'That record no longer exists';
const TODAY = 'today';

const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const nameTaken = (name: string) => new AppError('conflict', `A form named "${name}" already exists`);

/** An entry as sent, with its missing properties filled in. A number default is kept until its field's check reads it. */
interface SentEntry extends Omit<FormFieldInput, 'default'> { default: string | boolean | number | null }

/** An entry ready to store: its default as `checkValue` writes it, or 'today' for a date. */
type StoredEntry = FormFieldInput;

/** What a form body sent: each key only when it was sent. `fields` is null when it is not a list of entries. */
interface SentForm { name?: ReturnType<typeof checkName>; fields?: SentEntry[] | null }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const flag = (v: unknown): boolean | null => (v === undefined ? false : typeof v === 'boolean' ? v : null);

/**
 * A `fields` value as entries, every missing property filled in (hidden, required and keep false; default null), or
 * null when it is not a list of objects each with a text `fieldId` and properties of the right kinds. This is the first
 * check of a form body: the shared form rules assume entries of this shape.
 */
function sentEntries(raw: unknown): SentEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SentEntry[] = [];
  for (const item of raw) {
    if (!isObject(item) || typeof item.fieldId !== 'string') return null;
    const [hidden, required, keep] = [flag(item.hidden), flag(item.required), flag(item.keep)];
    if (hidden === null || required === null || keep === null) return null;
    const d = item.default === undefined ? null : item.default;
    if (d !== null && typeof d !== 'string' && typeof d !== 'boolean' && typeof d !== 'number') return null;
    const fieldId = isUuid(item.fieldId) ? item.fieldId.toLowerCase() : item.fieldId;
    out.push({ fieldId, hidden, required, keep, default: d });
  }
  return out;
}

function sentForm(body: unknown, mode: 'create' | 'update'): SentForm {
  const b = isObject(body) ? body : {};
  const out: SentForm = {};
  if (mode === 'create' || b.name !== undefined) out.name = checkName(b.name, 'Form');
  if (mode === 'create' || b.fields !== undefined) out.fields = sentEntries(b.fields);
  return out;
}

/** The link target of a link field, or null. */
const targetOf = (field: FieldDef): string | null => (field.config?.kind === 'link' ? field.config.targetTableId : null);

/**
 * The names of these records of each target table, read through the record store with one read per target table.
 * A target the caller cannot see, or that is gone, names none of them.
 */
async function recordNames(
  pool: Queryable, store: RecordStore, ctx: AccessContext, wanted: Map<string, Set<string>>,
): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (wanted.size === 0) return out;
  const tables = await getTables(pool, [...wanted.keys()]);
  for (const [targetId, ids] of wanted) {
    const target = tables.get(targetId);
    const names = new Map<string, string>();
    out.set(targetId, names);
    if (!target || target.appId !== ctx.appId) continue;
    try {
      for (const record of await store.getMany(ctx, target, [...ids])) names.set(record.id, record.label);
    } catch (err) {
      if (err instanceof AppError && (err.code === 'not_found' || err.code === 'forbidden')) continue;
      throw err;
    }
  }
  return out;
}

/**
 * For each sent link default that reads as a record id, whether that record is one of its target table's, by field
 * id. Read before the design transaction (a field's link target never changes), so no second connection is taken
 * while the transaction holds one.
 */
async function sentLinksFound(
  pool: Pool, store: RecordStore, ctx: AccessContext, table: TableDef, entries: SentEntry[] | null | undefined,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!entries) return found;
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const wanted = new Map<string, Set<string>>();
  const asked: [fieldId: string, targetId: string, recordId: string][] = [];
  for (const e of entries) {
    const field = byId.get(e.fieldId);
    const target = field ? targetOf(field) : null;
    if (!field || !target || e.default === null) continue;
    const checked = checkValue(field, e.default);
    if (!('value' in checked) || typeof checked.value !== 'string') continue;
    wanted.set(target, (wanted.get(target) ?? new Set()).add(checked.value));
    asked.push([field.id, target, checked.value]);
  }
  const names = await recordNames(pool, store, ctx, wanted);
  for (const [fieldId, target, recordId] of asked) if (names.get(target)?.has(recordId)) found.set(fieldId, recordId);
  return found;
}

/** A sent default as it is stored, or its field message. `found` holds the link defaults found as records. */
function storedDefault(field: FieldDef, raw: string | boolean | number, found: Map<string, string>): Checked {
  if (field.type === 'date' && raw === TODAY) return { value: TODAY };
  const checked = checkValue(field, raw);
  if ('error' in checked) return checked;
  const v = checked.value;
  if (field.type === 'text' && typeof v === 'string' && v.trim() === '') return { value: null };
  if (field.type === 'link' && v !== null && found.get(field.id) !== v) return { error: RECORD_GONE };
  return checked;
}

/**
 * The entries to store for this table, or every problem with them keyed by field id, or `fields` for the list as a
 * whole: fields of this table, each once; then the shared design rules; then each default by its field's kind.
 */
function checkEntries(
  sent: SentEntry[], table: TableDef, found: Map<string, string>,
): { entries: StoredEntry[] } | { problems: Record<string, string> } {
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  if (sent.some((e) => !byId.has(e.fieldId))) return { problems: { fields: NOT_OF_TABLE } };
  if (new Set(sent.map((e) => e.fieldId)).size !== sent.length) return { problems: { fields: ONCE } };
  const defaults = new Map<string, Checked>();
  for (const e of sent) {
    const field = byId.get(e.fieldId)!;
    if (e.default !== null && isFormInputField(field)) defaults.set(field.id, storedDefault(field, e.default, found));
  }
  // The design rules see each default as it would be stored, so a blank text default is no default.
  const entries: StoredEntry[] = sent.map((e) => {
    const d = defaults.get(e.fieldId);
    const value = d && 'value' in d ? d.value : typeof e.default === 'number' ? String(e.default) : e.default;
    return { ...e, default: value };
  });
  const problems = formDesignProblems(entries, table);
  for (const [fieldId, d] of defaults) if ('error' in d && !(fieldId in problems)) problems[fieldId] = d.error;
  return Object.keys(problems).length > 0 ? { problems } : { entries };
}

/** The checked name and entries of a form body, or every problem with them together as field messages. */
function checkForm(sent: SentForm, table: TableDef, found: Map<string, string>): { name?: string; entries?: StoredEntry[] } {
  const problems: Record<string, string> = {};
  const out: { name?: string; entries?: StoredEntry[] } = {};
  if (sent.name) {
    if ('problem' in sent.name) problems.name = sent.name.problem;
    else out.name = sent.name.name;
  }
  if (sent.fields === null) problems.fields = NOT_A_LIST;
  else if (sent.fields !== undefined) {
    const checked = checkEntries(sent.fields, table, found);
    if ('problems' in checked) Object.assign(problems, checked.problems);
    else out.entries = checked.entries;
  }
  if (Object.keys(problems).length > 0) throw invalid(problems);
  return out;
}

/**
 * Replaces a form's entries with these, in their order. One insert binds one array per column, so the bound values do
 * not grow with the number of entries.
 */
async function writeEntries(client: PoolClient, formId: string, entries: StoredEntry[], replacing: boolean): Promise<void> {
  if (replacing) await client.query('delete from core.form_fields where form_id = $1', [formId]);
  await client.query(
    `insert into core.form_fields (form_id, field_id, position, required, default_value, keep, hidden)
     select $1, u.field_id, u.position, u.required, u.default_value::jsonb, u.keep, u.hidden
     from unnest($2::uuid[], $3::integer[], $4::boolean[], $5::text[], $6::boolean[], $7::boolean[])
       as u(field_id, position, required, default_value, keep, hidden)`,
    [formId, entries.map((e) => e.fieldId), entries.map((_, i) => i), entries.map((e) => e.required),
      entries.map((e) => (e.default === null ? null : JSON.stringify(e.default))), entries.map((e) => e.keep), entries.map((e) => e.hidden)],
  );
}

/** The table, when it is one of the caller's app; not_found otherwise, a malformed id included. */
async function ownTable(pool: Pool, ctx: AccessContext, tableId: string): Promise<TableDef> {
  const table = isUuid(tableId) ? await getTable(pool, tableId) : null;
  if (!table || table.appId !== ctx.appId) throw notFound();
  return table;
}

/** The form's name and table, when the form is one of a table of the caller's app; not_found otherwise. */
async function ownForm(pool: Pool, ctx: AccessContext, formId: string): Promise<{ id: string; tableId: string; name: string }> {
  if (!isUuid(formId)) throw notFound();
  const { rows } = await pool.query<{ id: string; table_id: string; name: string }>(
    `select f.id, f.table_id, f.name from core.forms f join core.tables t on t.id = f.table_id
     where f.id = $1 and t.app_id = $2`, [formId, ctx.appId],
  );
  const row = rows[0];
  if (!row) throw notFound();
  return { id: row.id, tableId: row.table_id, name: row.name };
}

async function requireView(ctx: AccessContext, tableId: string): Promise<void> {
  const decision = await authorize(ctx, 'view', tableId);
  if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this table");
}

/** Locks the form's table row and then the form row; not_found when either is gone or no longer the caller's app's. */
async function lockForm(client: PoolClient, ctx: AccessContext, formId: string, tableId: string): Promise<void> {
  if (!(await lockTables(client, ctx.appId, [tableId])).has(tableId)) throw notFound();
  const form = await client.query('select 1 from core.forms where id = $1 and table_id = $2 for update', [formId, tableId]);
  if (!form.rowCount) throw notFound();
}

/** The table a form belongs to, so a route can resolve access from a form id. Null when malformed or unknown. */
export async function tableIdOfForm(pool: Pool, formId: string): Promise<string | null> {
  if (!isUuid(formId)) return null;
  const { rows } = await pool.query<{ table_id: string }>('select table_id from core.forms where id = $1', [formId]);
  return rows[0]?.table_id ?? null;
}

/** The table's forms: the default form's summary first, then its custom forms by position. */
export async function listForms(pool: Pool, ctx: AccessContext, tableId: string): Promise<FormSummary[]> {
  if (!isUuid(tableId)) throw notFound();
  const { rows: [table] } = await pool.query<{ id: string; app_id: string }>('select id, app_id from core.tables where id = $1', [tableId]);
  if (!table || table.app_id !== ctx.appId) throw notFound();
  await requireView(ctx, table.id);
  const { rows } = await pool.query<{ id: string; name: string }>(
    'select id, name from core.forms where table_id = $1 order by position, id', [table.id],
  );
  return [{ id: DEFAULT_FORM_ID, tableId: table.id, name: DEFAULT_FORM_NAME }, ...rows.map((r) => ({ id: r.id, tableId: table.id, name: r.name }))];
}

interface EntryRow { field_id: string; required: boolean; default_value: unknown; keep: boolean; hidden: boolean }

/**
 * A custom form with its table. Each default reads as it is valid now: a link default as its record's id and name,
 * looked up with one read per target table, or null when the record is gone or out of sight; any other default as its
 * field's check reads it, or null when that refuses it (a choice no longer listed, a value stored in an older shape).
 * Nothing is written when a default is dropped, and nothing stored can make the read fail.
 */
export async function readForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string,
): Promise<{ form: FormDef; table: TableDef }> {
  const own = await ownForm(pool, ctx, formId);
  await requireView(ctx, own.tableId);
  const table = await getTable(pool, own.tableId);
  if (!table) throw notFound();
  const { rows } = await pool.query<EntryRow>(
    `select field_id, required, default_value, keep, hidden from core.form_fields where form_id = $1 order by position, field_id`,
    [own.id],
  );
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const read: { row: EntryRow; field: FieldDef; value: string | boolean | null }[] = [];
  const wanted = new Map<string, Set<string>>();
  for (const row of rows) {
    const field = byId.get(row.field_id);
    if (!field) continue;   // a field added to the table after it was read
    let value: string | boolean | null = null;
    if (row.default_value !== null && !isCalculatedType(field.type)) {
      const raw = row.default_value;
      if (field.type === 'date' && raw === TODAY) value = TODAY;
      else if (typeof raw === 'string' || typeof raw === 'boolean') {
        const checked = checkValue(field, raw);
        value = 'value' in checked ? checked.value : null;
      }
      const target = targetOf(field);
      if (target && typeof value === 'string') wanted.set(target, (wanted.get(target) ?? new Set()).add(value));
    }
    read.push({ row, field, value });
  }
  const names = await recordNames(pool, store, ctx, wanted);
  const fields: FormField[] = read.map(({ row, field, value }) => {
    let shown: string | boolean | LinkValue | null = value;
    const target = targetOf(field);
    if (target && typeof value === 'string') {
      const label = names.get(target)?.get(value);
      shown = label === undefined ? null : { id: value, label };
    }
    return { fieldId: field.id, hidden: row.hidden, required: row.required, default: shown, keep: row.keep };
  });
  return { form: { id: own.id, tableId: table.id, name: own.name, fields }, table };
}

export async function createForm(pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, input: unknown): Promise<FormDef> {
  const before = await ownTable(pool, ctx, tableId);
  await requireDesign(ctx, before.id);
  const sent = sentForm(input, 'create');
  const found = await sentLinksFound(pool, store, ctx, before, sent.fields);
  const id = randomUUID();
  await designTransaction(pool, async (client) => {
    if (!(await lockTables(client, ctx.appId, [before.id])).has(before.id)) throw notFound();
    const { rows } = await client.query<{ n: number; next: number }>(
      'select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.forms where table_id = $1', [before.id],
    );
    if (rows[0]!.n >= FORM_LIMITS.maxForms) throw new AppError('invalid', `A table can have up to ${FORM_LIMITS.maxForms} forms`);
    const { name, entries } = checkForm(sent, (await getTable(client, before.id))!, found);
    try {
      await client.query('insert into core.forms (id, table_id, name, position) values ($1, $2, $3, $4)', [id, before.id, name!, rows[0]!.next]);
    } catch (err) {
      if (isUniqueViolation(err)) throw nameTaken(name!);
      throw err;
    }
    await writeEntries(client, id, entries!, false);
  });
  return (await readForm(pool, store, ctx, id)).form;
}

/**
 * Changes a form's name, its entries, or both; the entries are replaced whole. A change with neither changes nothing
 * and returns the form. A refused change leaves the form as it was.
 */
export async function updateForm(pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, patch: unknown): Promise<FormDef> {
  const own = await ownForm(pool, ctx, formId);
  await requireDesign(ctx, own.tableId);
  const sent = sentForm(patch, 'update');
  if (sent.name === undefined && sent.fields === undefined) return (await readForm(pool, store, ctx, own.id)).form;
  const before = await ownTable(pool, ctx, own.tableId);
  const found = await sentLinksFound(pool, store, ctx, before, sent.fields);
  await designTransaction(pool, async (client) => {
    await lockForm(client, ctx, own.id, own.tableId);
    const { name, entries } = checkForm(sent, (await getTable(client, own.tableId))!, found);
    if (name !== undefined) {
      try {
        await client.query('update core.forms set name = $2 where id = $1', [own.id, name]);
      } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken(name);
        throw err;
      }
    }
    if (entries !== undefined) await writeEntries(client, own.id, entries, true);
  });
  return (await readForm(pool, store, ctx, own.id)).form;
}

/** Deletes a custom form and its entries. Records saved through it are not touched. */
export async function deleteForm(pool: Pool, ctx: AccessContext, formId: string): Promise<void> {
  const own = await ownForm(pool, ctx, formId);
  await requireDesign(ctx, own.tableId);
  await designTransaction(pool, async (client) => {
    await lockForm(client, ctx, own.id, own.tableId);
    await client.query('delete from core.forms where id = $1', [own.id]);
  });
}
