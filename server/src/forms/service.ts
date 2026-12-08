// A table's custom forms: design metadata in core.forms and core.form_fields, locked and checked like tables and
// fields. The default form is worked out from the table (`defaultForm`) and never stored, so it cannot be changed or
// deleted; its summary heads every list. Every call confines a form or table id to the caller's app before anything
// else, so another app's or account's form answers exactly as a missing one does. Writes hold the table's core.tables
// row and then the form row (the design lock order), read the table's fields only once those are held, and build the
// form they answer with inside the same transaction, so a write and its answer succeed or fail together. Database
// errors a person can meet are answered plainly (`busy`, `not_found`, or a field message) and logged.
import { randomUUID } from 'node:crypto';
import type { AppFormSummary, FieldDef, FormDef, FormField, FormFieldInput, FormSummary, LinkValue, TableDef } from '@shortline/shared';
import { DEFAULT_FORM_ID, DEFAULT_FORM_NAME, FORM_LIMITS, TODAY_DEFAULT, formDesignProblems, isFormInputField } from '@shortline/shared/forms';
import { authorize, type AccessContext, type Decision } from '../access/authorize.js';
import { seenTable } from '../access/seen.js';
import type { Pool, PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { checkName, isUniqueViolation, isUuid, notFound, pgCode } from '../lib/common.js';
import { recordByNumber } from '../records/readPlan.js';
import { storeError, type RecordStore, type StoreLog } from '../records/store.js';
import { checkValue, type Checked } from '../records/validate.js';
import { getTable, getTables, type Queryable } from '../schema/load.js';
import { designTransaction, lockTables, requireDesign } from '../schema/service.js';
import { isCalculatedType } from '../schema/fieldTypes.js';

export { formsLacking } from './lacking.js';

const NOT_A_LIST = "Give the form's fields as a list";
const NOT_OF_TABLE = 'Choose fields of this table';
const ONCE = 'A field can be on a form only once';
const RECORD_GONE = 'That record no longer exists';

const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const nameTaken = (name: string) => new AppError('conflict', `A form named "${name}" already exists`);
const NO_LOG: StoreLog = { warn: () => undefined };

/**
 * Whose words `plainly` answers in: the log line's source, what a write the database cannot read answers, and what a
 * statement cut off at the time limit answers (the record store's words when not given).
 */
export interface PlainWords { source: string; refused: () => AppError; slow?: () => AppError }

const FORM_WORDS: PlainWords = { source: 'forms', refused: () => invalid({ fields: NOT_A_LIST }) };

/**
 * Runs a form read or write, answering a database error as the record store does (a statement cut off at the time
 * limit or a deadlock is `busy`, a table gone is `not_found`) and logging it. In a write, a value the database cannot
 * read (class 22) is the body's fault: it answers the list's field message and is logged too. Another design object
 * (reports) gives its own `words`, so its answers and log lines are its own.
 */
export async function plainly<T>(log: StoreLog, mode: 'read' | 'write', run: () => Promise<T>, words: PlainWords = FORM_WORDS): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const code = pgCode(err);
    if (mode === 'write' && code !== undefined && code.startsWith('22')) {
      log.warn({ pgCode: code, pgMessage: String((err as { message?: unknown }).message ?? '') }, `${words.source} answered invalid`);
      throw words.refused();
    }
    throw storeError(err, log, words.source, words.slow);
  }
}

/** An entry as sent, with its missing properties filled in. A number default is kept until its field's check reads it. */
interface SentEntry extends Omit<FormFieldInput, 'default'> { default: string | boolean | number | null }

/** An entry ready to store: its default as `checkValue` writes it, or 'today' for a date. */
type StoredEntry = FormFieldInput;

/** What a form body sent: each key only when it was sent. `fields` is null when it is not a list of entries. */
interface SentForm { name?: ReturnType<typeof checkName>; fields?: SentEntry[] | null }

/** Record names by target table id, then record id. */
export type Names = Map<string, Map<string, string>>;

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

/** What is wrong with the list as a whole: a field not of this table, or one field twice. Null when neither. */
function listProblem(sent: SentEntry[], table: TableDef): string | null {
  const ids = new Set(table.fields.map((f) => f.id));
  if (sent.some((e) => !ids.has(e.fieldId))) return NOT_OF_TABLE;
  if (new Set(sent.map((e) => e.fieldId)).size !== sent.length) return ONCE;
  return null;
}

/**
 * Refuses a body whose list is malformed or wrong as a whole, with its name's problem if it has one, before any record
 * is read for it. Checked against the table as read before the lock; the full check runs again under the lock.
 */
function refuseEarly(sent: SentForm, table: TableDef): void {
  if (sent.fields === undefined) return;
  const problem = sent.fields === null ? NOT_A_LIST : listProblem(sent.fields, table);
  if (problem === null) return;
  throw invalid({ ...(sent.name && 'problem' in sent.name ? { name: sent.name.problem } : {}), fields: problem });
}

/** The link target of a link field, or null. */
const targetOf = (field: FieldDef): string | null => (field.config?.kind === 'link' ? field.config.targetTableId : null);

const want = (wanted: Map<string, Set<string>>, target: string, id: string) =>
  wanted.set(target, (wanted.get(target) ?? new Set()).add(id));

/**
 * The names of these records of each target table, read through the record store with one read per target table.
 * A target the caller cannot see, or that is gone, names none of them.
 */
export async function recordNames(pool: Queryable, store: RecordStore, ctx: AccessContext, wanted: Map<string, Set<string>>): Promise<Names> {
  const out: Names = new Map();
  if (wanted.size === 0) return out;
  const tables = await getTables(pool, [...wanted.keys()]);
  for (const [targetId, ids] of wanted) {
    const target = tables.get(targetId);
    const names = new Map<string, string>();
    out.set(targetId, names);
    if (!target || target.appId !== ctx.appId) continue;
    try {
      for (const record of await store.getMany(ctx, target, [...ids], { files: false })) names.set(record.id, record.label);
    } catch (err) {
      if (err instanceof AppError && (err.code === 'not_found' || err.code === 'forbidden')) continue;
      throw err;
    }
  }
  return out;
}

/** Adds to `wanted` the record ids the sent link defaults name, by target table, for those that read as a record id. */
function sentLinks(table: TableDef, entries: SentEntry[] | null | undefined, wanted: Map<string, Set<string>>): void {
  if (!entries) return;
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  for (const e of entries) {
    const field = byId.get(e.fieldId);
    const target = field ? targetOf(field) : null;
    if (!field || !target || e.default === null) continue;
    const checked = checkValue(field, e.default);
    if ('value' in checked && typeof checked.value === 'string') want(wanted, target, checked.value);
  }
}

/** A sent default as it is stored, or its field message. A link default must be among the records `names` found. */
function storedDefault(field: FieldDef, raw: string | boolean | number, names: Names): Checked {
  if (field.type === 'date' && raw === TODAY_DEFAULT) return { value: TODAY_DEFAULT };
  const checked = checkValue(field, raw);
  if ('error' in checked) return checked;
  const v = checked.value;
  if (field.type === 'text' && typeof v === 'string' && v.trim() === '') return { value: null };
  const target = targetOf(field);
  if (target && typeof v === 'string' && !names.get(target)?.has(v)) return { error: RECORD_GONE };
  return checked;
}

/**
 * The entries to store for this table, or every problem with them keyed by field id, or `fields` for the list as a
 * whole: fields of this table, each once; then the shared design rules; then each default by its field's kind.
 */
function checkEntries(sent: SentEntry[], table: TableDef, names: Names): { entries: StoredEntry[] } | { problems: Record<string, string> } {
  const problem = listProblem(sent, table);
  if (problem !== null) return { problems: { fields: problem } };
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const defaults = new Map<string, Checked>();
  for (const e of sent) {
    const field = byId.get(e.fieldId)!;
    if (e.default !== null && isFormInputField(field)) defaults.set(field.id, storedDefault(field, e.default, names));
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
function checkForm(sent: SentForm, table: TableDef, names: Names): { name?: string; entries?: StoredEntry[] } {
  const problems: Record<string, string> = {};
  const out: { name?: string; entries?: StoredEntry[] } = {};
  if (sent.name) {
    if ('problem' in sent.name) problems.name = sent.name.problem;
    else out.name = sent.name.name;
  }
  if (sent.fields === null) problems.fields = NOT_A_LIST;
  else if (sent.fields !== undefined) {
    const checked = checkEntries(sent.fields, table, names);
    if ('problems' in checked) Object.assign(problems, checked.problems);
    else out.entries = checked.entries;
  }
  if (Object.keys(problems).length > 0) throw invalid(problems);
  return out;
}

/**
 * Replaces a form's entries with these, in their order. One insert binds one array per column, so the bound values do
 * not grow with the number of entries. Text defaults travel as text and become JSON in the database (`to_jsonb`), so
 * the driver writes them exactly as it writes a record's text.
 */
async function writeEntries(client: PoolClient, formId: string, entries: StoredEntry[], replacing: boolean): Promise<void> {
  if (replacing) await client.query('delete from core.form_fields where form_id = $1', [formId]);
  await client.query(
    `insert into core.form_fields (form_id, field_id, position, required, default_value, keep, hidden)
     select $1, u.field_id, u.position, u.required,
       case when u.flag is not null then to_jsonb(u.flag) when u.text is not null then to_jsonb(u.text) end, u.keep, u.hidden
     from unnest($2::uuid[], $3::integer[], $4::boolean[], $5::text[], $6::boolean[], $7::boolean[], $8::boolean[])
       as u(field_id, position, required, text, flag, keep, hidden)`,
    [formId, entries.map((e) => e.fieldId), entries.map((_, i) => i), entries.map((e) => e.required),
      entries.map((e) => (typeof e.default === 'string' ? e.default : null)),
      entries.map((e) => (typeof e.default === 'boolean' ? e.default : null)),
      entries.map((e) => e.keep), entries.map((e) => e.hidden)],
  );
}

interface EntryRow { field_id: string; required: boolean; default_value: unknown; keep: boolean; hidden: boolean }
interface ReadEntry { row: EntryRow; field: FieldDef; value: string | boolean | null }

const entryRows = async (q: Queryable, formId: string): Promise<EntryRow[]> => (await q.query<EntryRow>(
  'select field_id, required, default_value, keep, hidden from core.form_fields where form_id = $1 order by position, field_id',
  [formId],
)).rows;

/**
 * Stored entries as read against the table: each default as its field's check reads it now, or null when that refuses
 * it (a choice no longer listed, a value stored in an older shape). Adds the link defaults' record ids to `wanted`.
 */
function readEntries(table: TableDef, rows: EntryRow[], wanted: Map<string, Set<string>>): ReadEntry[] {
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const out: ReadEntry[] = [];
  for (const row of rows) {
    const field = byId.get(row.field_id);
    if (!field) continue;   // a field added to the table after it was read
    let value: string | boolean | null = null;
    const raw = row.default_value;
    if (raw !== null && !isCalculatedType(field.type)) {
      if (field.type === 'date' && raw === TODAY_DEFAULT) value = TODAY_DEFAULT;
      else if (typeof raw === 'string' || typeof raw === 'boolean') {
        const checked = checkValue(field, raw);
        value = 'value' in checked ? checked.value : null;
      }
      const target = targetOf(field);
      if (target && typeof value === 'string') want(wanted, target, value);
    }
    out.push({ row, field, value });
  }
  return out;
}

/** The form as answered: a link default as its record's id and name, or null when `names` did not find it. */
function assemble(own: { id: string; name: string }, table: TableDef, read: ReadEntry[], names: Names): FormDef {
  const fields: FormField[] = read.map(({ row, field, value }) => {
    let shown: string | boolean | LinkValue | null = value;
    const target = targetOf(field);
    if (target && typeof value === 'string') {
      const label = names.get(target)?.get(value);
      shown = label === undefined ? null : { id: value, label };
    }
    return { fieldId: field.id, hidden: row.hidden, required: row.required, default: shown, keep: row.keep };
  });
  return { id: own.id, tableId: table.id, name: own.name, fields };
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

async function requireView(ctx: AccessContext, tableId: string): Promise<Decision> {
  const decision = await authorize(ctx, 'view', tableId);
  if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this table");
  return decision;
}

/**
 * Locks the form's table row and then the form row, and returns the form's name as it is now; not_found when either
 * is gone or no longer the caller's app's.
 */
async function lockForm(client: PoolClient, ctx: AccessContext, formId: string, tableId: string): Promise<string> {
  if (!(await lockTables(client, ctx.appId, [tableId])).has(tableId)) throw notFound();
  const { rows } = await client.query<{ name: string }>(
    'select name from core.forms where id = $1 and table_id = $2 for update', [formId, tableId],
  );
  if (!rows[0]) throw notFound();
  return rows[0].name;
}

/** The table a form belongs to, so a route can resolve access from a form id. Null when malformed or unknown. */
export async function tableIdOfForm(pool: Pool, formId: string): Promise<string | null> {
  if (!isUuid(formId)) return null;
  const { rows } = await pool.query<{ table_id: string }>('select table_id from core.forms where id = $1', [formId]);
  return rows[0]?.table_id ?? null;
}

/** The table's forms: the default form's summary first, then its custom forms by position. */
export async function listForms(pool: Pool, ctx: AccessContext, tableId: string, log: StoreLog = NO_LOG): Promise<FormSummary[]> {
  return plainly(log, 'read', async () => {
    if (!isUuid(tableId)) throw notFound();
    const { rows: [table] } = await pool.query<{ id: string; app_id: string }>(
      'select id, app_id from core.tables where id = $1', [tableId],
    );
    if (!table || table.app_id !== ctx.appId) throw notFound();
    await requireView(ctx, table.id);
    const { rows } = await pool.query<{ id: string; name: string }>(
      'select id, name from core.forms where table_id = $1 order by position, id', [table.id],
    );
    return [
      { id: DEFAULT_FORM_ID, tableId: table.id, name: DEFAULT_FORM_NAME },
      ...rows.map((r) => ({ id: r.id, tableId: table.id, name: r.name })),
    ];
  });
}

/**
 * The custom forms of every table of the app the caller may view, in one query: tables by lower(name), then id (as the
 * table list), each table's forms by position, then id.
 */
export async function listAppForms(pool: Pool, ctx: AccessContext, log: StoreLog = NO_LOG): Promise<AppFormSummary[]> {
  return plainly(log, 'read', async () => {
    const decision = await authorize(ctx, 'view', null);
    if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this app");
    const { rows } = await pool.query<{ id: string; table_id: string; name: string; table_name: string }>(
      `select f.id, f.table_id, f.name, t.name as table_name
         from core.forms f join core.tables t on t.id = f.table_id
        where t.app_id = $1
        order by lower(t.name), t.id, f.position, f.id`, [ctx.appId],
    );
    const viewed = new Map<string, boolean>();
    for (const r of rows) if (!viewed.has(r.table_id)) viewed.set(r.table_id, (await authorize(ctx, 'view', r.table_id)).allowed);
    return rows.filter((r) => viewed.get(r.table_id))
      .map((r) => ({ id: r.id, tableId: r.table_id, name: r.name, tableName: r.table_name }));
  });
}

/**
 * What `readForm` gives: the form, its table, the entries whose stored default no longer reads (`lapsed`), and those of
 * them the form hides (`stale`).
 */
export interface ReadForm { form: FormDef; table: TableDef; stale: ReadonlySet<string>; lapsed: ReadonlySet<string> }

/**
 * The fields of entries that were given a default which no longer reads: a link default whose record is gone (or, in a
 * read under a person's sight, one they cannot see), a choice no longer listed. Such an entry reads with no default; a
 * hidden one (`stale`) is then taken by a form as an input.
 */
function lapsedDefaults(rows: EntryRow[], form: FormDef): { lapsed: Set<string>; stale: Set<string> } {
  const stored = new Map(rows.map((r) => [r.field_id, r.default_value]));
  const lapsed = form.fields.filter((e) => e.default === null && (stored.get(e.fieldId) ?? null) !== null);
  return { lapsed: new Set(lapsed.map((e) => e.fieldId)), stale: new Set(lapsed.filter((e) => e.hidden).map((e) => e.fieldId)) };
}

/**
 * The record ids among `wanted` that exist, by target table, with the app's whole sight: a hidden default is the
 * designer's value, saved whatever its writer may see. The names are not read (a whole read is never sent).
 */
async function existingDefaults(pool: Pool, store: RecordStore, ctx: AccessContext, wanted: Map<string, Set<string>>): Promise<Names> {
  const out: Names = new Map();
  if (wanted.size === 0) return out;
  const tables = await getTables(pool, [...wanted.keys()]);
  for (const [targetId, ids] of wanted) {
    const target = tables.get(targetId);
    const names = new Map<string, string>();
    out.set(targetId, names);
    if (!target || target.appId !== ctx.appId) continue;
    for (const id of await store.existingIds(ctx, target, [...ids])) names.set(id, '');
  }
  return out;
}

/**
 * A link default on an entry the form shows, of a field the reader may not change, whose record exists but is out of
 * their sight: the app gives it, so the form names it as a link out of sight reads on their records, by its number
 * (`recordByNumber`), never by its name. Added to `names`; a record that is gone stays unnamed (no default).
 */
async function unseenGiven(pool: Pool, store: RecordStore, ctx: AccessContext, read: ReadEntry[], names: Names,
  readOnly: ReadonlySet<string>): Promise<void> {
  const unseen = new Map<string, Set<string>>();
  for (const { row, field, value } of read) {
    const target = targetOf(field);
    if (target && !row.hidden && readOnly.has(field.id) && typeof value === 'string' && !names.get(target)?.has(value)) want(unseen, target, value);
  }
  for (const [target, ids] of await existingDefaults(pool, store, ctx, unseen)) {
    const named = names.get(target) ?? new Map<string, string>();
    names.set(target, named);
    for (const id of ids.keys()) named.set(id, recordByNumber(id));
  }
}

/**
 * A custom form with its table, as the caller may see them: no entry of a field hidden from them, and the table as
 * `seenTable` gives it. For a reader who does not design the table, a hidden entry whose default they cannot read (a
 * link default's record out of their sight, or a default that no longer reads) is left out, so it is never taken for an
 * input and tells nothing of the record; and an entry on a field they may not change is not required of them, and
 * keeps its default, which a save through the form gives the record (`createThroughForm`).
 *
 * The form's own saves read it `whole`: every entry and the table with every field, since a hidden default is saved
 * whether or not its writer sees the field. A whole read takes a link default by its record's id whenever that record
 * exists, whatever the writer may see (its name is not read, and a whole read is never sent).
 *
 * Each default reads as it is valid now (see `readEntries`); in a read that is sent, a link default as its record's id
 * and name, looked up with one read per target table, or null when the record is gone or out of sight. Nothing is
 * written when a default is dropped, and nothing stored can make the read fail. Database errors are logged through the
 * store's log.
 */
export async function readForm(
  pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, opts: { whole?: boolean } = {},
): Promise<ReadForm> {
  return plainly(store.log, 'read', async () => {
    const own = await ownForm(pool, ctx, formId);
    const view = await requireView(ctx, own.tableId);
    const table = await getTable(pool, own.tableId);
    if (!table) throw notFound();
    const hidden = opts.whole ? new Set<string>() : view.hiddenFieldIds;
    const rows = (await entryRows(pool, own.id)).filter((row) => !hidden.has(row.field_id));
    const wanted = new Map<string, Set<string>>();
    const read = readEntries(table, rows, wanted);
    if (opts.whole) {
      const form = assemble(own, table, read, await existingDefaults(pool, store, ctx, wanted));
      return { form, table, ...lapsedDefaults(rows, form) };
    }
    const names = await recordNames(pool, store, ctx, wanted);
    const designs = (await authorize(ctx, 'design', table.id)).allowed;
    if (!designs) await unseenGiven(pool, store, ctx, read, names, view.readOnlyFieldIds);
    const form = assemble(own, table, read, names);
    const { stale, lapsed } = lapsedDefaults(rows, form);
    if (!designs) {
      const readOnly = view.readOnlyFieldIds;
      form.fields = form.fields.filter((e) => !stale.has(e.fieldId)).map((e) => (readOnly.has(e.fieldId) ? { ...e, required: false } : e));
    }
    return { form, table: await seenTable(ctx, table), stale, lapsed };
  });
}

/**
 * Makes a form. The body's shape is checked first; the sent link defaults' records are then read through the store,
 * before the transaction, and those names serve both the check and the answer, which is built from the stored entries
 * inside the transaction.
 */
export async function createForm(pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, input: unknown): Promise<FormDef> {
  return plainly(store.log, 'write', async () => {
    const before = await ownTable(pool, ctx, tableId);
    await requireDesign(ctx, before.id);
    const sent = sentForm(input, 'create');
    refuseEarly(sent, before);
    const wanted = new Map<string, Set<string>>();
    sentLinks(before, sent.fields, wanted);
    const names = await recordNames(pool, store, ctx, wanted);
    const id = randomUUID();
    return designTransaction(pool, async (client) => {
      if (!(await lockTables(client, ctx.appId, [before.id])).has(before.id)) throw notFound();
      const { rows } = await client.query<{ n: number; next: number }>(
        'select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.forms where table_id = $1', [before.id],
      );
      if (rows[0]!.n >= FORM_LIMITS.maxForms) throw new AppError('invalid', `A table can have up to ${FORM_LIMITS.maxForms} forms`);
      const table = (await getTable(client, before.id))!;
      const { name, entries } = checkForm(sent, table, names);
      try {
        await client.query('insert into core.forms (id, table_id, name, position) values ($1, $2, $3, $4)', [id, before.id, name!, rows[0]!.next]);
      } catch (err) {
        if (isUniqueViolation(err)) throw nameTaken(name!);
        throw err;
      }
      await writeEntries(client, id, entries!, false);
      return assemble({ id, name: name! }, table, readEntries(table, await entryRows(client, id), new Map()), names);
    });
  });
}

/**
 * Changes a form's name, its entries, or both; the entries are replaced whole. A change with neither changes nothing
 * and returns the form. A refused change leaves the form as it was. The names of link defaults in the answer are read
 * before the transaction: the sent ones, or, when the entries are kept, the stored ones.
 */
export async function updateForm(pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, patch: unknown): Promise<FormDef> {
  return plainly(store.log, 'write', async () => {
    const own = await ownForm(pool, ctx, formId);
    await requireDesign(ctx, own.tableId);
    const sent = sentForm(patch, 'update');
    if (sent.name === undefined && sent.fields === undefined) return (await readForm(pool, store, ctx, own.id)).form;
    const before = await ownTable(pool, ctx, own.tableId);
    refuseEarly(sent, before);
    const wanted = new Map<string, Set<string>>();
    if (sent.fields === undefined) readEntries(before, await entryRows(pool, own.id), wanted);
    else sentLinks(before, sent.fields, wanted);
    const names = await recordNames(pool, store, ctx, wanted);
    return designTransaction(pool, async (client) => {
      const current = await lockForm(client, ctx, own.id, own.tableId);
      const table = (await getTable(client, own.tableId))!;
      const { name, entries } = checkForm(sent, table, names);
      if (name !== undefined) {
        try {
          await client.query('update core.forms set name = $2 where id = $1', [own.id, name]);
        } catch (err) {
          if (isUniqueViolation(err)) throw nameTaken(name);
          throw err;
        }
      }
      if (entries !== undefined) await writeEntries(client, own.id, entries, true);
      const read = readEntries(table, await entryRows(client, own.id), new Map());
      return assemble({ id: own.id, name: name ?? current }, table, read, names);
    });
  });
}

/** Deletes a custom form and its entries. Records saved through it are not touched. */
export async function deleteForm(pool: Pool, ctx: AccessContext, formId: string, log: StoreLog = NO_LOG): Promise<void> {
  await plainly(log, 'write', async () => {
    const own = await ownForm(pool, ctx, formId);
    await requireDesign(ctx, own.tableId);
    await designTransaction(pool, async (client) => {
      await lockForm(client, ctx, own.id, own.tableId);
      await client.query('delete from core.forms where id = $1', [own.id]);
    });
  });
}
