// An app's automations: their definitions in core.automations, checked like reports and locked in the design order.
// Every call first asks whether the caller may design the app (`requireDesign`), then confines an automation or table id
// to the caller's app, so another app's or account's automation answers exactly as a missing one does. A definition is
// stored as `checkAutomation` returns it (templates as parts, a fixed link and a link or person condition as
// `{ id, label: null }`) with what it uses (`automationUses`): the tables a save locks and the fields a delete is stopped
// by. An answer prints its templates with the fields' names now and names the records and people it names (null for one
// that is gone, out of sight or no longer of the app). The records and people a body names are looked up before the
// transaction, so no write waits for a second connection while holding the first; the check runs again under the locks
// against the tables as they are then. A save takes the app's row (a create and a reorder), the core.tables row of every
// table the automation reads or writes in id order, then its own row. Database errors a person can meet are answered
// plainly (`busy`, `not_found`, or a field message) and logged as the automations'.
import { randomUUID } from 'node:crypto';
import type { AutomationBody, AutomationDef, AutomationSummary, Condition, FieldDef, OffReason, TableDef, TriggerKind } from '@shortline/shared';
import {
  AUTOMATION_LIMITS, AUTOMATION_MESSAGES, automationNameTaken, automationUses, checkAutomation, shownAutomation,
  type StoredAction, type StoredAutomation,
} from '@shortline/shared/automations';
import { FILTER_MESSAGES, filterLinks, filterPeople } from '@shortline/shared/filter';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { authorize, type AccessContext } from '../access/authorize.js';
import { seenTable } from '../access/seen.js';
import { namesInApp } from '../accounts/people.js';
import type { Db, Pool, PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { plainly, recordNames, type Names, type PlainWords } from '../forms/service.js';
import { appChanging, checkName, isUniqueViolation, isUuid, notFound } from '../lib/common.js';
import type { RecordStore, StoreLog } from '../records/store.js';
import { checkValue } from '../records/validate.js';
import { getTable, type Queryable } from '../schema/load.js';
import { designTransaction, listTables, lockTables, requireDesign } from '../schema/service.js';

const M = AUTOMATION_MESSAGES;
const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const NO_LOG: StoreLog = { warn: () => undefined };

/**
 * The automations' own words for `plainly`. Every text a body holds is checked before anything is written (`checked`),
 * so a value the database still cannot read is answered as its name's.
 */
const AUTOMATION_WORDS: PlainWords = {
  source: 'automations', refused: () => invalid({ name: "Automation name contains a character that can't be used" }),
};

/** Runs an automation read or write with database errors answered plainly in the automations' words (`plainly`). */
export const plainlyAutomations = <T>(log: StoreLog, mode: 'read' | 'write', run: () => Promise<T>): Promise<T> =>
  plainly(log, mode, run, AUTOMATION_WORDS);

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: unknown, key: string): unknown => (isObject(o) && Object.hasOwn(o, key) ? o[key] : undefined);

interface AutomationRow {
  id: string; app_id: string; table_id: string; name: string; enabled: boolean; off_reason: OffReason | null;
  definition: StoredAutomation; version: number;
}
const AUTOMATION_COLUMNS = 'a.id, a.app_id, a.table_id, a.name, a.enabled, a.off_reason, a.definition, a.version';

interface SummaryRow {
  id: string; table_id: string; table_name: string; name: string; trigger_kind: TriggerKind; enabled: boolean;
  off_reason: OffReason | null; failed_in_a_row: number;
}

/** The app's tables by id, as `checkAutomation` takes them. */
const byId = (tables: readonly TableDef[]): Map<string, TableDef> => new Map(tables.map((t) => [t.id, t]));

// ---------------------------------------------------------------------------------------------------------------
// What a body names: records and people

/** The people of the app a body's person conditions name, by user id, with their names (`namesInApp`). */
type People = Map<string, string>;
interface Named { names: Names; people: People }

type Scope = { fields: readonly FieldDef[]; tables: ReadonlyMap<string, TableDef> };
const scopeOf = (table: TableDef, tables: ReadonlyMap<string, TableDef>): Scope => ({ fields: table.fields, tables });

/** The record a condition names and the table it is in, when the condition is on a link field; null otherwise. */
function linkOf(c: Condition, table: TableDef, scope: Scope): { target: string; id: string } | null {
  const link = filterLinks({ match: 'all', conditions: [c] }, scope)[0];
  if (!link) return null;
  const field = table.fields.find((f) => f.id === link.fieldId);
  return field?.config?.kind === 'link' ? { target: field.config.targetTableId, id: link.id } : null;
}

/** The person a condition names, when the condition is on a person field; null otherwise. */
const personOf = (c: Condition, scope: Scope): string | null =>
  filterPeople({ match: 'all', conditions: [c] }, scope)[0]?.id.toLowerCase() ?? null;

/** The table an action writes: the one it adds to, the automation's own, or the one its link field points to. */
function writtenTable(action: StoredAction, table: TableDef, tables: ReadonlyMap<string, TableDef>): TableDef | undefined {
  if (action.kind === 'email') return undefined;
  if (action.kind === 'add') return tables.get(action.tableId);
  if (action.linkFieldId === null) return table;
  const link = table.fields.find((f) => f.id === action.linkFieldId);
  return link?.config?.kind === 'link' ? tables.get(link.config.targetTableId) : undefined;
}

/** A setting's typed link: the record it names and the table that record is in; null for any other setting. */
function fixedLinkOf(field: FieldDef | undefined, source: unknown): { target: string; id: string } | null {
  if (field?.config?.kind !== 'link' || own(source, 'from') !== 'fixed') return null;
  const id = own(own(source, 'value'), 'id');
  return typeof id === 'string' ? { target: field.config.targetTableId, id } : null;
}

/** Each typed value of each action that writes, with its place and the field it is given to. */
function* fixedValues(a: StoredAutomation, table: TableDef, tables: ReadonlyMap<string, TableDef>) {
  for (let n = 0; n < a.actions.length; n++) {
    const action = a.actions[n]!;
    if (action.kind === 'email') continue;
    const target = writtenTable(action, table, tables);
    for (let m = 0; m < action.values.length; m++) {
      const { fieldId, source } = action.values[m]!;
      if (source.from !== 'fixed') continue;
      yield { place: `actions.${n}.values.${m}`, field: target?.fields.find((f) => f.id === fieldId), source };
    }
  }
}

/** The records a body names (its link conditions and its typed links), by target table. */
function wantedOf(a: StoredAutomation, table: TableDef, tables: ReadonlyMap<string, TableDef>): Map<string, Set<string>> {
  const wanted = new Map<string, Set<string>>();
  const want = (named: { target: string; id: string } | null) => {
    if (named) wanted.set(named.target, (wanted.get(named.target) ?? new Set()).add(named.id));
  };
  const scope = scopeOf(table, tables);
  for (const c of a.filter.conditions) want(linkOf(c, table, scope));
  for (const { field, source } of fixedValues(a, table, tables)) want(fixedLinkOf(field, source));
  return wanted;
}

/**
 * What a body names, as looked up under the caller's context: its records, one read per target table, and its people.
 * The records are read by the store, on its own pool, so a record made in a transaction that `pool` (a client) is inside is not found.
 */
async function lookUp(pool: Queryable, store: RecordStore, ctx: AccessContext, a: StoredAutomation, table: TableDef, tables: ReadonlyMap<string, TableDef>): Promise<Named> {
  const scope = scopeOf(table, tables);
  const people = a.filter.conditions.map((c) => personOf(c, scope)).filter((id): id is string => id !== null);
  return {
    names: await recordNames(pool, store, ctx, wantedOf(a, table, tables)),
    people: await namesInApp(pool, ctx.accountId, ctx.appId, people),
  };
}

/**
 * The automation as the designer shows it (`shownAutomation`), with each link condition's and each typed link's record
 * named as `named` found it and each person condition's person likewise, or null when they were not found.
 */
function labelled(a: StoredAutomation, table: TableDef, tables: ReadonlyMap<string, TableDef>, named: Named): AutomationBody {
  const shown = shownAutomation(a, table);
  const scope = scopeOf(table, tables);
  const conditions = shown.filter.conditions.map((c): Condition => {
    const link = linkOf(c, table, scope);
    if (link) return { ...c, value: { id: link.id, label: named.names.get(link.target)?.get(link.id) ?? null } };
    const person = personOf(c, scope);
    return person ? { ...c, value: { id: person, label: named.people.get(person) ?? null } } : c;
  });
  const actions = shown.actions.map((action, n) => {
    if (action.kind === 'email') return action;
    const target = writtenTable(a.actions[n]!, table, tables);
    const values = action.values.map((setting) => {
      const link = fixedLinkOf(target?.fields.find((f) => f.id === setting.fieldId), setting.source);
      return link ? { ...setting, source: { from: 'fixed' as const, value: { id: link.id, label: named.names.get(link.target)?.get(link.id) ?? null } } } : setting;
    });
    return { ...action, values };
  });
  return { ...shown, filter: { ...shown.filter, conditions }, actions };
}

// ---------------------------------------------------------------------------------------------------------------
// The one save check

interface Checked { problems: Record<string, string>; name: string; enabled: boolean; automation: StoredAutomation | null }

/**
 * Every problem of a sent automation, by place, in the page's order: its name (`checkName`), whether it is on (true when
 * not sent), its body (`checkAutomation` in save mode against its table and every table of the app) and, once the body
 * fits and `named` is given, each condition naming a record that was not found or a person not of the app, then each
 * typed value the record store refuses (`checkValue`; a link's as its id) or whose record was not found.
 * `automation` is the body as it is stored, null when it does not fit.
 */
function checked(raw: unknown, table: TableDef, tables: ReadonlyMap<string, TableDef>, named: Named | null): Checked {
  const problems: Record<string, string> = {};
  let name = '';
  const n = checkName(own(raw, 'name'), 'Automation');
  if ('problem' in n) problems.name = n.problem;
  else name = n.name;
  const sentEnabled = own(raw, 'enabled');
  const enabled = sentEnabled === undefined ? true : sentEnabled === true;
  if (sentEnabled !== undefined && typeof sentEnabled !== 'boolean') problems.enabled = M.enabled;
  const body = checkAutomation(raw, table, tables, 'save');
  if (!body.ok) return { problems: { ...problems, ...body.problems }, name, enabled, automation: null };
  if (named) {
    const scope = scopeOf(table, tables);
    body.automation.filter.conditions.forEach((c, i) => {
      const link = linkOf(c, table, scope);
      if (link && !named.names.get(link.target)?.has(link.id)) problems[`filter.${i}`] = FILTER_MESSAGES.recordGone;
      const person = personOf(c, scope);
      if (person && !named.people.has(person)) problems[`filter.${i}`] = PERSON_MESSAGES.gone;
    });
    for (const { place, field, source } of fixedValues(body.automation, table, tables)) {
      if (!field || source.value === null) continue;
      const link = fixedLinkOf(field, source);
      const value = checkValue(field, link ? link.id : source.value);
      if ('error' in value) problems[place] = value.error;
      else if (link && !named.names.get(link.target)?.has(link.id)) problems[place] = FILTER_MESSAGES.recordGone;
    }
  }
  return { problems, name, enabled, automation: body.automation };
}

const refuseIf = (c: Checked): void => {
  if (Object.keys(c.problems).length > 0) throw invalid(c.problems);
};

/**
 * Checks a sent automation against its table and the app's tables as read before any lock, and looks up the records and
 * people it names, with every problem together. What was found serves the check under the locks and the answer; what the
 * body uses says which tables the save locks.
 */
async function prepare(pool: Queryable, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown): Promise<{ named: Named; uses: Set<string> }> {
  const tables = byId(await listTables(pool, ctx.appId));
  const table = tables.get(tableId);
  if (!table) throw notFound();
  const first = checked(raw, table, tables, null);
  if (!first.automation) throw invalid(first.problems);
  const named = await lookUp(pool, store, ctx, first.automation, table, tables);
  const second = checked(raw, table, tables, named);
  refuseIf(second);
  return { named, uses: automationUses(second.automation!, table, tables).tables };
}

/**
 * The same check again inside the transaction, once the rows of the tables the body uses are held (`locked`), against
 * the tables as they are now. A table the body now uses that was not locked means the app changed under the save.
 */
async function checkUnderLock(client: PoolClient, ctx: AccessContext, tableId: string, raw: unknown, named: Named, locked: ReadonlySet<string>) {
  const tables = byId(await listTables(client, ctx.appId));
  const table = tables.get(tableId);
  if (!table) throw notFound();
  const c = checked(raw, table, tables, named);
  refuseIf(c);
  const automation = c.automation!;
  const uses = automationUses(automation, table, tables);
  if ([...uses.tables].some((id) => !locked.has(id))) throw appChanging();
  // Each new action gets an id of its own, which every later save keeps.
  const actions = automation.actions.map((a) => (a.id === '' ? { ...a, id: randomUUID() } : a));
  return { table, tables, name: c.name, enabled: c.enabled, automation: { ...automation, actions }, uses };
}

/** The columns a save writes from a checked automation: what sets it off, its definition, and what it uses, in id order. */
const savedColumns = (a: StoredAutomation, uses: { fields: Set<string>; tables: Set<string> }) =>
  [a.trigger.kind, JSON.stringify(a), [...uses.tables].sort(), [...uses.fields].sort()];

// ---------------------------------------------------------------------------------------------------------------
// Confinement and answers

/** The table's id, when it is one of the caller's app; not_found otherwise, a malformed id before any query. */
async function ownTableId(pool: Queryable, ctx: AccessContext, tableId: string): Promise<string> {
  if (!isUuid(tableId)) throw notFound();
  const { rows } = await pool.query<{ id: string }>('select id from core.tables where id = $1 and app_id = $2', [tableId, ctx.appId]);
  if (!rows[0]) throw notFound();
  return rows[0].id;
}

/** The automation, when it is one of the caller's app; not_found otherwise, a malformed id before any query. */
async function ownAutomation(pool: Pool, ctx: AccessContext, automationId: string): Promise<AutomationRow> {
  if (!isUuid(automationId)) throw notFound();
  const { rows } = await pool.query<AutomationRow>(
    `select ${AUTOMATION_COLUMNS} from core.automations a where a.id = $1 and a.app_id = $2`, [automationId, ctx.appId],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** The automation as answered: its body as shown, its name and whether it is on, its app, table and version. */
const toDef = (row: Pick<AutomationRow, 'id' | 'app_id' | 'table_id' | 'name' | 'enabled' | 'off_reason' | 'version'>, body: AutomationBody): AutomationDef => ({
  id: row.id, appId: row.app_id, tableId: row.table_id, version: row.version, offReason: row.off_reason,
  name: row.name, enabled: row.enabled, ...body,
});

const toSummary = (r: SummaryRow): AutomationSummary => ({
  id: r.id, tableId: r.table_id, tableName: r.table_name, name: r.name, trigger: r.trigger_kind,
  enabled: r.enabled, offReason: r.off_reason, failedInARow: r.failed_in_a_row,
});

/** The app's automations in their order (position, then id), each with its table's name, in one statement. */
async function summaries(q: Queryable, appId: string): Promise<AutomationSummary[]> {
  const { rows } = await q.query<SummaryRow>(
    `select a.id, a.table_id, t.name as table_name, a.name, a.trigger_kind, a.enabled, a.off_reason, a.failed_in_a_row
       from core.automations a join core.tables t on t.id = a.table_id
      where a.app_id = $1
      order by a.position, a.id`, [appId],
  );
  return rows.map(toSummary);
}

/** The version an update says it started from: a whole number from 1, else its field message. */
function sentVersion(raw: unknown): number {
  const v = own(raw, 'version');
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) return v;
  throw invalid({ version: M.changed });
}

/** A reorder's ids, lower case, or null when they are not a list of automation ids no longer than an app's automations can be. */
function sentIds(raw: unknown): string[] | null {
  const ids = own(raw, 'ids');
  if (!Array.isArray(ids) || ids.length > AUTOMATION_LIMITS.maxAutomations || !ids.every(isUuid)) return null;
  return ids.map((id) => id.toLowerCase());
}

const nameTaken = (err: unknown, name: string): unknown => (isUniqueViolation(err) ? new AppError('conflict', automationNameTaken(name)) : err);

// ---------------------------------------------------------------------------------------------------------------
// Calls

/** The app an automation belongs to, so a route can resolve access from an automation id. Null when malformed or unknown. */
export async function appIdOfAutomation(pool: Pool, automationId: string, log: StoreLog = NO_LOG): Promise<string | null> {
  return plainlyAutomations(log, 'read', async () => {
    if (!isUuid(automationId)) return null;
    const { rows } = await pool.query<{ app_id: string }>('select app_id from core.automations where id = $1', [automationId]);
    return rows[0]?.app_id ?? null;
  });
}

/**
 * The automations of the table that are on and that a record added to it can set off (`added`, and `reaches` for one
 * that comes to meet its conditions), as an import tells of them: how many, and their names in the app's order only to
 * a person who may design the app (the right every automation route asks), else none. One statement, and the right.
 */
export async function automationsSetOffByAdding(
  q: Queryable, ctx: AccessContext, tableId: string, log: StoreLog = NO_LOG,
): Promise<{ count: number; names: string[] }> {
  return plainlyAutomations(log, 'read', async () => {
    const { rows } = await q.query<{ name: string }>(
      `select name from core.automations where table_id = $1 and enabled and trigger_kind in ('added', 'reaches') order by position, id`, [tableId]);
    return told(ctx, rows.map((r) => r.name));
  });
}

/** How an import tells of the automations named: how many to anyone, and the names only to a person who may design the app. */
async function told(ctx: AccessContext, names: readonly string[]): Promise<{ count: number; names: string[] }> {
  const designs = names.length > 0 && (await authorize(ctx, 'design', null)).allowed;
  return { count: names.length, names: designs ? [...names] : [] };
}

/** `automationsSetOffByAdding`'s answer for automations an import's run has already read (`BulkAdd.setOff`): no statement but the right. */
export async function automationsTold(ctx: AccessContext, names: readonly string[], log: StoreLog = NO_LOG): Promise<{ count: number; names: string[] }> {
  return plainlyAutomations(log, 'read', () => told(ctx, names));
}

/** The app's automations, in their order, each with its table's name. */
export async function listAutomations(pool: Pool, ctx: AccessContext, log: StoreLog = NO_LOG): Promise<AutomationSummary[]> {
  return plainlyAutomations(log, 'read', async () => {
    await requireDesign(ctx, null, 'read');
    return summaries(pool, ctx.appId);
  });
}

/**
 * An automation with its table (as the caller is told of it). The definition is answered as it is stored, even when it
 * no longer fits its table (the designer opens it to fix it): its templates printed with the fields' names now, each
 * record and person it names named, or null when gone, out of sight or no longer of the app.
 */
export async function readAutomation(
  pool: Pool, store: RecordStore, ctx: AccessContext, automationId: string,
): Promise<{ automation: AutomationDef; table: TableDef }> {
  return plainlyAutomations(store.log, 'read', async () => {
    await requireDesign(ctx, null, 'read');
    const row = await ownAutomation(pool, ctx, automationId);
    const tables = byId(await listTables(pool, ctx.appId));
    const table = tables.get(row.table_id);
    if (!table) throw notFound();
    const named = await lookUp(pool, store, ctx, row.definition, table, tables);
    return { automation: toDef(row, labelled(row.definition, table, tables, named)), table: await seenTable(ctx, table) };
  });
}

/**
 * Makes an automation of a table, last in its app's order. Under the app's row and then the rows of every table it reads
 * or writes: the check against the tables as they are then, the count (at most `AUTOMATION_LIMITS.maxAutomations`; two
 * creates at once count one after the other), then the insert. Given a client inside a transaction as `db`, every read and
 * the save are made on it and the save joins that transaction (`designTransaction`), as an app made from a template
 * makes its automations; the records a body names are still looked up by the store, outside it (`lookUp`).
 */
export async function createAutomation(db: Db, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown): Promise<AutomationDef> {
  return plainlyAutomations(store.log, 'write', async () => {
    await requireDesign(ctx, null);
    const ownTable = await ownTableId(db, ctx, tableId);
    const { named, uses } = await prepare(db, store, ctx, ownTable, raw);
    const id = randomUUID();
    return designTransaction(db, async (client) => {
      const app = await client.query('select 1 from core.apps where id = $1 for no key update', [ctx.appId]);
      if (!app.rowCount) throw notFound();
      const locked = await lockTables(client, ctx.appId, [...uses]);
      if (!locked.has(ownTable)) throw notFound();
      const now = await checkUnderLock(client, ctx, ownTable, raw, named, locked);
      const { rows } = await client.query<{ n: number; next: number }>(
        'select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.automations where app_id = $1', [ctx.appId],
      );
      if (rows[0]!.n >= AUTOMATION_LIMITS.maxAutomations) throw new AppError('invalid', M.tooMany);
      try {
        await client.query(
          `insert into core.automations
             (id, app_id, table_id, name, enabled, trigger_kind, definition, uses_tables, uses_fields, position, created_by)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::uuid[], $9::uuid[], $10, $11)`,
          [id, ctx.appId, ownTable, now.name, now.enabled, ...savedColumns(now.automation, now.uses), rows[0]!.next, ctx.userId],
        );
      } catch (err) {
        throw nameTaken(err, now.name);
      }
      const row = { id, app_id: ctx.appId, table_id: ownTable, name: now.name, enabled: now.enabled, off_reason: null, version: 1 };
      return toDef(row, labelled(now.automation, now.table, now.tables, named));
    });
  });
}

/**
 * Replaces an automation's name, whether it is on, and its body, from the version the caller started from; its table never
 * changes. A stale save is told so before anything about its body: the version is compared with the stored one first, as
 * read before any lock, and again under the rows of the tables it uses and then its own, where it is the real guard. The
 * body is checked before the transaction and again under the locks, and written with the version raised by one. Saved
 * on, its count of failed runs starts afresh; saved either way, it is no longer off for its failures.
 */
export async function updateAutomation(pool: Pool, store: RecordStore, ctx: AccessContext, automationId: string, raw: unknown): Promise<AutomationDef> {
  return plainlyAutomations(store.log, 'write', async () => {
    await requireDesign(ctx, null);
    const before = await ownAutomation(pool, ctx, automationId);
    const version = sentVersion(raw);
    if (before.version !== version) throw new AppError('conflict', M.changed);
    const { named, uses } = await prepare(pool, store, ctx, before.table_id, raw);
    return designTransaction(pool, async (client) => {
      const locked = await lockTables(client, ctx.appId, [...uses, before.table_id]);
      if (!locked.has(before.table_id)) throw notFound();
      const { rows } = await client.query<{ version: number }>(
        'select version from core.automations where id = $1 and app_id = $2 for no key update', [before.id, ctx.appId],
      );
      if (!rows[0]) throw notFound();
      if (rows[0].version !== version) throw new AppError('conflict', M.changed);
      const now = await checkUnderLock(client, ctx, before.table_id, raw, named, locked);
      try {
        await client.query(
          `update core.automations
              set name = $2, enabled = $3, trigger_kind = $4, definition = $5::jsonb, uses_tables = $6::uuid[], uses_fields = $7::uuid[],
                  off_reason = null, failed_in_a_row = case when $3 then 0 else failed_in_a_row end,
                  version = version + 1, updated_at = now()
            where id = $1`,
          [before.id, now.name, now.enabled, ...savedColumns(now.automation, now.uses)],
        );
      } catch (err) {
        throw nameTaken(err, now.name);
      }
      const row = { ...before, name: now.name, enabled: now.enabled, off_reason: null, version: version + 1 };
      return toDef(row, labelled(now.automation, now.table, now.tables, named));
    });
  });
}

/** Deletes an automation under its own row; its runs and their effects go with it through the foreign keys. */
export async function deleteAutomation(pool: Pool, ctx: AccessContext, automationId: string, log: StoreLog = NO_LOG): Promise<void> {
  await plainlyAutomations(log, 'write', async () => {
    await requireDesign(ctx, null);
    if (!isUuid(automationId)) throw notFound();
    await designTransaction(pool, async (client) => {
      const { rowCount } = await client.query(
        'select 1 from core.automations where id = $1 and app_id = $2 for update', [automationId, ctx.appId],
      );
      if (!rowCount) throw notFound();
      await client.query('delete from core.automations where id = $1', [automationId]);
    });
  });
}

/**
 * Puts the app's automations in the order of `ids`, which must name each of them once, and answers the list in its new
 * order. Under the app's row and then every automation row of the app, in id order: the check, then one update.
 */
export async function reorderAutomations(pool: Pool, ctx: AccessContext, raw: unknown, log: StoreLog = NO_LOG): Promise<AutomationSummary[]> {
  return plainlyAutomations(log, 'write', async () => {
    await requireDesign(ctx, null);
    const ids = sentIds(raw);
    if (!ids) throw invalid({ ids: M.order });
    return designTransaction(pool, async (client) => {
      const app = await client.query('select 1 from core.apps where id = $1 for no key update', [ctx.appId]);
      if (!app.rowCount) throw notFound();
      const { rows } = await client.query<{ id: string }>(
        'select id from core.automations where app_id = $1 order by id for no key update', [ctx.appId],
      );
      const have = new Set(rows.map((r) => r.id));
      if (ids.length !== have.size || new Set(ids).size !== ids.length || ids.some((id) => !have.has(id))) {
        throw invalid({ ids: M.order });
      }
      await client.query(
        `update core.automations a set position = u.position
           from unnest($2::uuid[], $3::int[]) as u(id, position)
          where a.id = u.id and a.app_id = $1`,
        [ctx.appId, ids, ids.map((_, i) => i)],
      );
      return summaries(client, ctx.appId);
    });
  });
}
