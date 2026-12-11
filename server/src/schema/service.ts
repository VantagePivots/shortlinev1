// Lock order, everywhere, in the order rows are taken:
//   1. core.imports, an import's own row (taken only by the import's run; see below);
//   2. core.apps, the app's row;
//   3. core.tables rows, in id order;
//   4. core.forms rows;
//   5. core.fields, the field's row;
//   6. core.reports rows, in id order;
//   7. core.roles rows, in id order, then member rows (core.app_members, core.app_admins);
//   8. core.app_home_reports rows;
//   9. core.automations rows, in id order, then core.automation_runs rows, then core.automation_effects rows;
//  10. core.example_records rows;
//  11. core.billing, the account's row, last of all of the rows above; after it come only a notice row (core.billing_notices)
//      and a mail row (core.mail), which nothing else locks, so they close no cycle with the rows above. The operator's
//      delete-account is the one call that takes this row after it has dropped the account's tables, and then deletes the
//      account's own row (see the last paragraph).
// Automatic numbers: a record create takes the counter rows (core.field_counters) of its table's automatic number fields
// in field id order, and never the field's own row. A design call that changes numbering takes the field's row (5) and
// then the counter row, so the two orders meet only at the counter row and close no cycle.
// Taking them in any other order lets two calls deadlock. Each call re-checks, after taking its locks, that the table
// or field still belongs to the caller's app; one that finds its app or table gone answers not_found. A design call
// given a client inside a transaction joins it and inherits the caller's lock order, its locks added to those the
// caller holds.
//
// Tables, fields and reports. A call that touches two tables locks both core.tables rows in id order; changing a
// formula's text locks every core.tables row of its app in id order, since what depends on a formula can be on any
// table. A record table's own lock is only taken while holding its core.tables row; a link's target record table is
// locked before the linking table is altered, the same order a record delete takes them in. Report writes take the
// table's row and then their own; no call takes a report row and then a table or field row. Deleting a field takes its
// table's row and the field's row (lockField) and then every report row of that table (reportsWithoutField); deleting a
// table removes its own fields, forms and reports through the foreign keys, last, while holding the table's row.
//
// Roles and members. A role save takes every core.tables row of its app in id order and then its own row; a field
// delete takes its app's role rows after its reports' rows, a field change that takes a choice off after the field's
// row, a table delete before it drops the table. A change of a person's place in an app (a role, App admin, or none)
// takes the app's row, then the person's core.users row (`for no key update`), then the role's row (`for key share`),
// then the member rows, so two changes of one person's place come one after the other. No call takes a role row and
// then a table, form, field or report row, nor a member row and then a users row, but for a table delete's own: its
// drop reaches the table's own fields, forms and reports (and their entries and home rows) last, through the foreign
// keys, after its role rows and under its table row, which any call that takes those rows first already holds. Every
// call that writes core.roles or core.app_members takes the app's row first (`for key share`, as their foreign keys
// would take it anyway; a role create `for no key update`, so two creates count one after the other); a field or table
// delete, whose role writes change no key, does not (taking it there, after its table rows, would break the order).
//
// Home rows. A save of an app's home list takes the app's row, then the chosen reports' rows in id order, then its home
// rows; a report, table or app delete reaches home rows last, through the foreign key.
//
// Automations. A save of an automation takes the app's row (a create and a reorder), the core.tables row of every table
// it reads or writes in id order, then its own row; a field or table delete only reads automations, under the table
// rows it already holds, before it writes any report or role. A record write takes its record's row, then (for key
// share) the rows of the automations it sets off, then the effect row of the run that made it; it takes no table,
// field, form, report or role row after those. A bulk add into an existing table is a record write: each batch's
// records, then the rows of the automations they set off.
//
// Examples and templates. A table or app delete reaches core.example_records rows through the foreign key, and removing
// examples deletes them holding no other design row. Applying a template takes rows only of the app it is making, which
// no other transaction sees until it commits, so its own order cannot deadlock with another's: its tables, fields,
// forms, reports and home rows, then its example records and their rows (added to tables made in the same transaction,
// with no automation yet, so they take no automation row), then its automations, last. A new table made from a file
// takes its first records the same way.
//
// Imports. An import's run holds a session advisory lock on the import for its whole life, and its transaction takes
// the import's row first; no design call reaches an import row, which has no foreign key to an app, a table or a field.
// The run then takes its target table's core.tables row for share (a new table's run takes none: it makes the table),
// so a design change of that table waits for the run, and compares the table's fields with those it was built from
// before it adds a line. Only then does it read the table's automations a record added can set off (on the pool, taking
// no lock; a new table has none): an automation's save, which takes the table's row before its own, now waits for the
// run, so what it read stays true until it commits. Then, as any bulk add, each batch's records and, for key share, the
// rows of the automations those records set off, after which it takes no design row; an automation's delete waits for
// the run's key share or, begun first, is waited for and its automation left out. A role's save and a formula's change
// take every core.tables row of the app, so they wait behind a running import into any table of that app; past the
// statement limit such a call is answered as busy (`appChanging`). In turn a run whose table row such a waiting call
// already holds (it took the rows of smaller id first) waits behind that call, and past the same limit is answered as
// busy and adds nothing. One waits for the other; neither deadlocks. A check's, a new reading's or a discard's write of
// an import row whose statement began just before a run's claim committed can find the row held by the run's work; it
// waits for it at most a short lock timeout, then reads the row again. An import's insert takes only what its foreign
// keys take: its account's and its uploader's rows, for key share, after an advisory lock on its uploader that keeps one
// person's uploads one after another.
//
// Billing. The account's core.billing row is the last row any call takes: a record write reaches it once its record,
// its automations' rows and its effect row are written, and a table or app delete once everything it drops is dropped
// (dropTableInTransaction answers what it dropped, and deleteTable and deleteApp give it back once, after the last
// drop and the app's own row). A bulk add does not reach it per batch: the transaction that holds the batches counts
// them once, as its last step (an import's run before it marks its import imported, a template once its automations
// are made). No call takes a billing row and then an app, table, form, field, report, role, member, home, automation or
// record row.
//
// A mail row and the account's own row. A mail's insert takes the account's row (core.accounts) for key share through its
// foreign key, and a record write at a threshold, a payment event and the billing clock queue mail after the billing row.
// A call that takes the account's own row first, in a mode that excludes key share (the operator's delete-account), can
// therefore wait on one of them while that waits on it. Postgres ends one of the two with a deadlock, and each answers
// truthfully: the operator is told to try again, a write answers that someone else is changing the app, the clock tries
// again at its next tick.
import { randomUUID } from 'node:crypto';
import type { AutoNumberConfig, FieldDef, FieldType, TableDef } from '@tabulary/shared';
import { ATTACHMENT_CANT } from '@tabulary/shared/files';
import { tableNameTaken } from '@tabulary/shared/import';
import { PERSON_CANT } from '@tabulary/shared/roles';
import { AUTONUMBER_LIMITS, AUTONUMBER_MESSAGES, checkAutoNumberSettings } from '@tabulary/shared/autonumber';
import { checkFormula, formulaErrorText, recordNameField } from '@tabulary/shared/formula';
import { authorize, isSeeingAs, seeingAsRefusal, type AccessContext } from '../access/authorize.js';
import { release } from '../billing/counts.js';
import { requireOpen } from '../billing/gate.js';
import { automationsBlockingField, automationsBlockingTable } from '../automations/uses.js';
import { withTransaction, type Db, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { formsLacking } from '../forms/lacking.js';
import { reportsWithoutField } from '../reports/fields.js';
import { rolesKeepFitting, rolesWithoutField, rolesWithoutTable } from '../roles/fields.js';
import {
  appChanging, fieldColumns, isDeadlock, isForeignKeyViolation, isQueryCanceled, isUniqueViolation, isUuid, notFound, toFieldDef,
  validateName, type FieldRow,
} from '../lib/common.js';
import { autoNumberIndexName, columnName, linkIndexName, qualified, quoteIdent, userIndexName } from '../tenant/names.js';
import { dependentsOfField, dependentsOfTable } from './dependents.js';
import { checkFieldConfig, formulaTextOf, tablesToLock } from './fieldConfig.js';
import { brokenDependents } from './formulaDesign.js';
import { PG_TYPE, hasColumn, isCalculatedType, isFieldType, isPlainType, linkColumnSql, userColumnSql } from './fieldTypes.js';
import { getTable, getTables, withCounters, withFormulaText, type Queryable } from './load.js';

export { getTable };

const MAX_FIELDS = 200;
export const MAX_OPTIONS = 100;
export const MAX_OPTION_LENGTH = 80;

const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const formsWouldStop = (names: string[]) => invalid({ required: `These forms would stop working: ${names.join(', ')}` });
const calculatedRequired = (type?: FieldType) => invalid({
  required: type === 'autonumber' ? AUTONUMBER_MESSAGES.notRequired : "A calculated field can't be required",
});

/**
 * What a design change's database error is answered as. An insert that finds its app or table deleted by a call that
 * got there first fails its foreign key; that is the same as the app or table not being there. A deadlock Postgres
 * broke by rolling this call back is a clash with another change, answered as one, and so is a statement cancelled for
 * running past the statement timeout: in a design change that is a wait for another change's locks. Anything else is
 * answered as it is.
 */
export const designError = (err: unknown): unknown =>
  (isForeignKeyViolation(err) ? notFound() : isDeadlock(err) || isQueryCanceled(err) ? appChanging() : err);

/** A transaction for a design change, its database errors answered by `designError`. */
export async function designTransaction<T>(pool: Db, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
    return await withTransaction(pool, fn);
  } catch (err) {
    throw designError(err);
  }
}

/**
 * Refuses anyone who may not design the app (or the table): `You don't have access to this app`. A design change asked
 * for while seeing the app as a role is refused for that (`ROLE_MESSAGES.seeingAs`); a design read (`use: 'read'`, a
 * route that changes nothing) is refused then as it is to the role's own people.
 */
export async function requireDesign(ctx: AccessContext, tableId: string | null, use: 'read' | 'write' = 'write'): Promise<void> {
  if (use === 'write') requireOpen(ctx, 'design');
  const decision = await authorize(ctx, 'design', tableId);
  if (decision.allowed) return;
  if (use === 'write' && isSeeingAs(ctx)) throw seeingAsRefusal();
  throw new AppError('forbidden', "You don't have access to this app");
}

/** Locks the table's metadata row for the rest of the transaction; refuses a table outside the context's app. */
async function lockTable(client: PoolClient, ctx: AccessContext, tableId: string): Promise<void> {
  if (!isUuid(tableId)) throw notFound();
  const { rows } = await client.query<{ app_id: string }>('select app_id from core.tables where id = $1 for update', [tableId]);
  if (!rows[0] || rows[0].app_id !== ctx.appId) throw notFound();
}

/**
 * Locks the core.tables rows of these tables that belong to the app, one at a time in ascending id order, and returns
 * the ids it found. Malformed ids are skipped.
 */
export async function lockTables(client: PoolClient, appId: string, tableIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(tableIds.filter(isUuid).map((id) => id.toLowerCase()))].sort();
  const found = new Set<string>();
  for (const id of ids) {
    const { rows } = await client.query<{ id: string }>(
      'select id from core.tables where id = $1 and app_id = $2 for update', [id, appId],
    );
    if (rows[0]) found.add(rows[0].id);
  }
  return found;
}

/**
 * Drops the record table and its definition, and answers how many records went with it. Shared by deleteTable and
 * deleteApp so both stay in one transaction; each gives the records back to the account's count (`release`) once,
 * after its last drop, so the billing row is the last row it takes. The record table is locked as the drop would lock
 * it before its records are counted, so no add can commit between the count and the drop. `cascade` also drops other
 * tables' link constraints that point at this one; only deleteApp, which drops every table of the app, asks for it.
 */
export async function dropTableInTransaction(
  client: PoolClient, accountId: string, tableId: string, opts: { cascade: boolean },
): Promise<number> {
  const records = qualified(accountId, tableId);
  let count = 0;
  const { rows } = await client.query<{ there: boolean }>('select to_regclass($1) is not null as there', [records]);
  if (rows[0]?.there) {
    await client.query(`lock table ${records} in access exclusive mode`);
    count = Number((await client.query<{ n: string }>(`select count(*)::text as n from ${records}`)).rows[0]!.n);
  }
  await client.query(`drop table if exists ${records}${opts.cascade ? ' cascade' : ''}`);
  await client.query('delete from core.tables where id = $1', [tableId]);
  return count;
}

export async function createTable(pool: Db, ctx: AccessContext, rawName: string): Promise<TableDef> {
  await requireDesign(ctx, null);
  const name = validateName(rawName, 'Table');
  const id = randomUUID();
  await designTransaction(pool, async (client) => {
    try {
      await client.query('insert into core.tables (id, app_id, name) values ($1, $2, $3)', [id, ctx.appId, name]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('conflict', tableNameTaken(name));
      throw err;
    }
    await client.query(
      `create table ${qualified(ctx.accountId, id)} (
        id bigint generated always as identity primary key,
        version integer not null default 1,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
        created_by uuid not null, updated_by uuid not null)`,
    );
  });
  return { id, appId: ctx.appId, name, labelFieldId: null, fields: [] };
}

const notALabelField = () => invalid({ labelFieldId: 'Choose a field of this table that is not a link, lookup or rollup' });
const labelFormulaNotSimple = () => invalid({ labelFieldId: "This formula uses a lookup or rollup, so it can't name records" });
const labelAttachment = () => invalid({ labelFieldId: ATTACHMENT_CANT.nameRecords });
const labelPerson = () => invalid({ labelFieldId: PERSON_CANT.nameRecords });

/**
 * Applies a checked change to a table's name and the field its records are named by, in one transaction: the table
 * row, then the chosen field's row (the design lock order). The field must be a plain field or a simple formula of
 * this very table; a link, lookup or rollup, or any other id (one deleted meanwhile included), gets the same field
 * message, and a formula that is not simple, an attachment field and a person field each get their own.
 */
async function changeTable(
  pool: Db, ctx: AccessContext, tableId: string, change: { name?: string; labelFieldId?: string | null },
): Promise<TableDef> {
  await designTransaction(pool, async (client) => {
    await lockTable(client, ctx, tableId);
    if (change.name !== undefined) {
      try {
        await client.query('update core.tables set name = $2 where id = $1', [tableId, change.name]);
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('conflict', tableNameTaken(change.name));
        throw err;
      }
    }
    if (change.labelFieldId !== undefined) {
      const fieldId = change.labelFieldId;
      if (fieldId !== null) {
        if (!isUuid(fieldId)) throw notALabelField();
        // The table row is held, so its fields stay as read; the field row is locked next, as in the design lock order.
        const own = await getTable(client, tableId);
        const chosen = own?.fields.find((f) => f.id === fieldId.toLowerCase());
        if (!own || !chosen) throw notALabelField();
        const locked = await client.query('select 1 from core.fields where id = $1 and table_id = $2 for update', [chosen.id, tableId]);
        if (!locked.rows[0]) throw notALabelField();
        // A field may be chosen exactly when the shared record-name rule would name records by it.
        if (recordNameField(own.fields, chosen.id) !== chosen) {
          if (chosen.type === 'formula') throw labelFormulaNotSimple();
          if (chosen.type === 'user') throw labelPerson();
          throw chosen.type === 'attachment' ? labelAttachment() : notALabelField();
        }
      }
      try {
        await client.query('update core.tables set label_field_id = $2 where id = $1', [tableId, fieldId]);
      } catch (err) {
        if (isForeignKeyViolation(err)) throw notALabelField();
        throw err;
      }
    }
  });
  const table = await getTable(pool, tableId);
  if (!table) throw notFound();
  return table;
}

export async function renameTable(pool: Pool, ctx: AccessContext, tableId: string, rawName: string): Promise<TableDef> {
  await requireDesign(ctx, tableId);
  return changeTable(pool, ctx, tableId, { name: validateName(rawName, 'Table') });
}

/** Chooses the plain field of this table its records are named by; null goes back to the first plain field. */
export async function setLabelField(pool: Pool, ctx: AccessContext, tableId: string, fieldId: string | null): Promise<TableDef> {
  await requireDesign(ctx, tableId);
  return changeTable(pool, ctx, tableId, { labelFieldId: fieldId });
}

/**
 * A table change from a request body: `labelFieldId` (a field id or null) and, when sent, `name`. Both are applied
 * or neither is.
 */
export async function updateTable(
  pool: Db, ctx: AccessContext, tableId: string, patch: { name?: unknown; labelFieldId: unknown },
): Promise<TableDef> {
  await requireDesign(ctx, tableId);
  const name = patch.name === undefined ? undefined : validateName(patch.name, 'Table');
  const { labelFieldId } = patch;
  if (labelFieldId !== null && typeof labelFieldId !== 'string') throw notALabelField();
  return changeTable(pool, ctx, tableId, { ...(name !== undefined ? { name } : {}), labelFieldId });
}

/** The other tables this table's link fields point at, in id order. */
async function linkTargetsOf(client: PoolClient, tableId: string): Promise<string[]> {
  const { rows } = await client.query<{ target: string }>(
    `select distinct config->>'targetTableId' as target from core.fields
     where table_id = $1 and type = 'link' and config->>'targetTableId' <> $1::uuid::text order by 1`, [tableId],
  );
  return rows.map((r) => r.target);
}

/**
 * Dropping a table drops its links, which locks each linked (target) record table. So the targets' table rows are
 * locked with the table's own (id order) and their record tables before the drop, as for any change to a linking
 * table; a record delete on a target then waits instead of deadlocking.
 */
export async function deleteTable(pool: Pool, ctx: AccessContext, tableId: string): Promise<void> {
  await requireDesign(ctx, tableId);
  if (!isUuid(tableId)) throw notFound();
  const id = tableId.toLowerCase();
  await designTransaction(pool, async (client) => {
    const targets = await linkTargetsOf(client, id);
    const locked = await lockTables(client, ctx.appId, [id, ...targets]);
    if (!locked.has(id)) throw notFound();
    // A link added between the unlocked read and the lock would point at a table not locked here.
    if ((await linkTargetsOf(client, id)).some((t) => !targets.includes(t))) throw appChanging();
    const dependents = await dependentsOfTable(client, id);
    if (dependents.length > 0) throw new AppError('conflict', `Other fields depend on this table: ${dependents.join(', ')}`);
    await automationsBlockingTable(client, ctx.appId, id);
    for (const target of targets) {
      if (locked.has(target)) await client.query(`lock table ${qualified(ctx.accountId, target)} in share row exclusive mode`);
    }
    await rolesWithoutTable(client, ctx.appId, id);
    const dropped = await dropTableInTransaction(client, ctx.accountId, id, { cascade: false });
    await release(client, ctx.accountId, dropped);
  });
}

/** Every table of the app, whole, by lower(name), then id; on the pool or on a transaction's client. */
export async function listTables(q: Queryable, appId: string): Promise<TableDef[]> {
  if (!isUuid(appId)) return [];
  const tables = await q.query<{ id: string; name: string; label_field_id: string | null }>(
    'select id, name, label_field_id from core.tables where app_id = $1 order by lower(name), id', [appId],
  );
  const fields = await q.query<FieldRow>(
    `select ${fieldColumns('f')}
     from core.fields f join core.tables t on t.id = f.table_id
     where t.app_id = $1 order by f.position, f.id`, [appId],
  );
  const byTable = new Map<string, FieldDef[]>();
  for (const r of fields.rows) {
    const list = byTable.get(r.table_id) ?? [];
    list.push(toFieldDef(r));
    byTable.set(r.table_id, list);
  }
  const made = tables.rows.map((t) => withFormulaText({
    id: t.id, appId, name: t.name, labelFieldId: t.label_field_id, fields: byTable.get(t.id) ?? [],
  }));
  const counted = await withCounters(q, made);
  return made.map((t) => counted.get(t.id)!);
}

/** Trims and checks a choice list: 1 to 100 options, each 1 to 80 characters, unique ignoring case. */
function validateOptions(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.some((o) => typeof o !== 'string')) {
    throw invalid({ options: 'Give the choices as a list of text' });
  }
  const options = (raw as string[]).map((o) => o.trim());
  if (options.length < 1) throw invalid({ options: 'Add at least one choice' });
  if (options.length > MAX_OPTIONS) throw invalid({ options: 'A choice field can have up to 100 choices' });
  if (options.some((o) => o.length < 1)) throw invalid({ options: "Choices can't be blank" });
  if (options.some((o) => o.length > MAX_OPTION_LENGTH)) throw invalid({ options: 'Keep each choice under 80 characters' });
  if (options.some((o) => o.includes('\0'))) throw invalid({ options: "A choice contains a character that can't be used" });
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
    throw invalid({ options: "Choices can't repeat" });
  }
  return options;
}

function validateRequired(raw: unknown): boolean {
  if (raw === undefined) return false;
  if (typeof raw !== 'boolean') throw invalid({ required: 'Required must be true or false' });
  return raw;
}

const duplicateField = (name: string) => new AppError('conflict', `A field named "${name}" already exists`);

export async function addField(
  pool: Db, ctx: AccessContext, tableId: string,
  input: { name: string; type: FieldType; required?: boolean; options?: string[]; config?: unknown },
): Promise<FieldDef> {
  await requireDesign(ctx, tableId);
  const name = validateName(input?.name, 'Field');
  if (!isFieldType(input.type)) throw invalid({ type: 'Choose a field type' });
  const type = input.type;
  const required = validateRequired(input.required);
  if (required && isCalculatedType(type)) throw calculatedRequired(type);
  let options: string[] | null = null;
  if (type === 'choice') {
    options = validateOptions(input.options);
  } else if (input.options !== undefined) {
    throw invalid({ options: 'Only choice fields have choices' });
  }

  const id = randomUUID();
  const { position, config } = await designTransaction(pool, async (client) => {
    const locked = await lockTables(client, ctx.appId, await tablesToLock(client, tableId, type, input.config));
    if (!isUuid(tableId) || !locked.has(tableId.toLowerCase())) throw notFound();
    const config = await checkFieldConfig(client, ctx.appId, tableId, type, input.config);
    if (required) {
      const lacking = await formsLacking(client, tableId.toLowerCase(), null);
      if (lacking.length > 0) throw formsWouldStop(lacking);
    }
    const { rows } = await client.query<{ n: number; next: number }>(
      'select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.fields where table_id = $1', [tableId],
    );
    if (rows[0]!.n >= MAX_FIELDS) throw new AppError('invalid', 'A table can have up to 200 fields');
    const next = rows[0]!.next;
    // An Automatic number's row keeps its prefix and digits; the number to give next is its counter's (core.field_counters).
    const stored = config?.kind === 'autonumber' ? { kind: 'autonumber', prefix: config.prefix, digits: config.digits } : config;
    try {
      await client.query(
        `insert into core.fields (id, table_id, name, type, required, position, options, config)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
        [id, tableId, name, type, required, next,
          options === null ? null : JSON.stringify(options), stored === null ? null : JSON.stringify(stored)],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateField(name);
      throw err;
    }
    const own = qualified(ctx.accountId, tableId);
    const column = quoteIdent(columnName(id));
    // Only a plain field, a link and a person field get a column (hasColumn); a calculated field and an attachment field
    // run no DDL. A person field's column refers to nothing, so adding it locks only its own record table.
    if (isPlainType(type)) {
      await client.query(`alter table ${own} add column ${column} ${PG_TYPE[type]}`);
    } else if (type === 'user') {
      await client.query(`alter table ${own} add column ${column} ${userColumnSql()}`);
      await client.query(`create index ${quoteIdent(userIndexName(id))} on ${own} (${column})`);
    } else if (config?.kind === 'autonumber') {
      await addAutoNumberColumn(client, own, id, config);
    } else if (config?.kind === 'link') {
      if (config.targetTableId !== tableId.toLowerCase()) {
        await client.query(`lock table ${qualified(ctx.accountId, config.targetTableId)} in share row exclusive mode`);
      }
      await client.query(`alter table ${own} add column ${column} ${linkColumnSql(ctx.accountId, config.targetTableId, id)}`);
      await client.query(`create index ${quoteIdent(linkIndexName(id))} on ${own} (${column})`);
    }
    // A formula's text is rebuilt from its tree with the table's field names, this new field included.
    const shown = type === 'formula' || type === 'autonumber'
      ? (await getTable(client, tableId))!.fields.find((f) => f.id === id)!.config : config;
    return { position: next, config: shown as FieldDef['config'] };
  });
  return { id, tableId, name, type, required, position, options, config };
}

/**
 * Gives a new Automatic number field its column, the records the table already holds their numbers, oldest first
 * (creation time, then id) from the number to start at, its counter, and the unique index that is the last defence
 * against a number given twice. The caller holds the table's row and, once the column is added, the record table
 * itself, so no record is made between the numbering and the commit; the column is then `not null`, so a record made
 * by a call that read the table's design before this commit fails instead of going without a number.
 */
async function addAutoNumberColumn(client: PoolClient, own: string, fieldId: string, config: AutoNumberConfig): Promise<void> {
  const column = quoteIdent(columnName(fieldId));
  await client.query(`alter table ${own} add column ${column} text`);
  const count = (await client.query<{ n: number }>(`select count(*)::int as n from ${own}`)).rows[0]!.n;
  if (config.next + count - 1 > AUTONUMBER_LIMITS.maxNext) {
    throw invalid({ next: `This table has ${count} records to number, so the next number can be at most ${AUTONUMBER_LIMITS.maxNext - count + 1}` });
  }
  if (count > 0) {
    await client.query(
      `update ${own} as r set ${column} = $1::text || repeat('0', greatest($2::int - length(s.num::text), 0)) || s.num::text
         from (select id, $3::bigint - 1 + row_number() over (order by created_at, id) as num from ${own}) as s
        where r.id = s.id`,
      [config.prefix, config.digits, config.next],
    );
  }
  await client.query(`alter table ${own} alter column ${column} set not null`);
  await client.query(`create unique index ${quoteIdent(autoNumberIndexName(fieldId))} on ${own} (${column})`);
  await client.query('insert into core.field_counters (field_id, next) values ($1, $2)', [fieldId, config.next + count]);
}

/**
 * Locks the field's table row and, for a link, its target table's row (in id order), then the field row (the
 * documented lock order), and refuses a field outside the context's app or one that left its table between the read
 * and the lock. A field's type never changes and only a formula's settings can (see changeFormula), so a link's target
 * read before locking is still its target.
 */
async function lockField(client: PoolClient, ctx: AccessContext, fieldId: string): Promise<FieldRow> {
  if (!isUuid(fieldId)) throw notFound();
  const owner = await client.query<Pick<FieldRow, 'table_id' | 'config'>>(
    'select table_id, config from core.fields where id = $1', [fieldId],
  );
  const tableId = owner.rows[0]?.table_id;
  if (!tableId) throw notFound();
  const config = owner.rows[0]!.config;
  const locked = await lockTables(client, ctx.appId, config?.kind === 'link' ? [tableId, config.targetTableId] : [tableId]);
  if (!locked.has(tableId)) throw notFound();
  const { rows } = await client.query<FieldRow>(
    `select ${fieldColumns()}
     from core.fields where id = $1 and table_id = $2 for update`, [fieldId, tableId],
  );
  const row = rows[0];
  if (!row) throw notFound();
  return row;
}

/** The table a field belongs to, so a route can resolve access from a field id. Null when malformed or unknown. */
export async function tableIdOfField(pool: Pool, fieldId: string): Promise<string | null> {
  if (!isUuid(fieldId)) return null;
  const { rows } = await pool.query<{ table_id: string }>('select table_id from core.fields where id = $1', [fieldId]);
  return rows[0]?.table_id ?? null;
}

type FieldPatch = { name?: string; required?: boolean; options?: string[]; config?: unknown };

/** The name, required flag and choices a patch leaves a field with, checked against its type. */
function patchedBasics(current: FieldRow, patch: FieldPatch): { name: string; required: boolean; options: string[] | null } {
  const name = patch.name === undefined ? current.name : validateName(patch.name, 'Field');
  let required = current.required;
  if (patch.required !== undefined) required = validateRequired(patch.required);
  if (required && isCalculatedType(current.type)) throw calculatedRequired(current.type);
  let options = current.options ?? null;
  if (patch.options !== undefined) {
    if (current.type !== 'choice') throw invalid({ options: 'Only choice fields have choices' });
    options = validateOptions(patch.options);
  }
  return { name, required, options };
}

/** The app's table ids in the order refusals name tables: lower(name), then id. */
const appTableIds = async (client: PoolClient, appId: string): Promise<string[]> =>
  (await client.query<{ id: string }>('select id from core.tables where app_id = $1 order by lower(name), id', [appId]))
    .rows.map((r) => r.id);

/**
 * Changes a formula's text, with any name and required flag in the same patch. Every core.tables row of the app is
 * locked in id order, then the field row: a formula, lookup or rollup that depends on this one can be on any table, and
 * each of those is added or deleted under its own table's lock, so none can appear or go while this check runs. The
 * text is checked against the formula's table as for a new formula, except that it may not use this formula or anything
 * built on it. Then every field of the app is worked out again with the new tree in place, and the change is refused,
 * naming each, when anything that works now would stop working. Only the checked tree and kind are stored.
 */
async function changeFormula(pool: Pool, ctx: AccessContext, fieldId: string, patch: FieldPatch): Promise<FieldDef> {
  return designTransaction(pool, async (client) => {
    if (!isUuid(fieldId)) throw notFound();
    const owner = await client.query<{ table_id: string; type: string }>('select table_id, type from core.fields where id = $1', [fieldId]);
    const tableId = owner.rows[0]?.table_id;
    if (!tableId) throw notFound();
    if (owner.rows[0]!.type !== 'formula') throw new AppError('invalid', "A field's settings can't be changed");
    const text = formulaTextOf(patch.config);
    const locked = await lockTables(client, ctx.appId, await appTableIds(client, ctx.appId));
    if (!locked.has(tableId)) throw notFound();
    const { rows } = await client.query<FieldRow>(
      `select ${fieldColumns()} from core.fields where id = $1 and table_id = $2 for update`, [fieldId, tableId],
    );
    const current = rows[0];
    if (!current) throw notFound();
    const { name, required } = patchedBasics(current, patch);

    // A table created before the locks were taken but after the ids were read holds no lock here, so something could
    // come to depend on this formula through it unseen.
    const ids = await appTableIds(client, ctx.appId);
    if (ids.length !== locked.size || ids.some((id) => !locked.has(id))) throw appChanging();
    const tables = await getTables(client, ids);
    const own = tables.get(tableId);
    if (!own) throw notFound();
    const checked = checkFormula(text, { fields: own.fields, tables, selfId: current.id });
    if (!checked.ok) throw invalid({ expression: formulaErrorText(checked.error, text) });
    const config = { kind: 'formula', ast: checked.ast, resultType: checked.resultType };
    const before = ids.map((id) => tables.get(id)).filter((t): t is TableDef => t !== undefined);
    const after = before.map((t) => t.id !== tableId ? t : withFormulaText({
      ...t, fields: t.fields.map((f) => f.id === current.id ? { ...f, config: config as FieldDef['config'] } : f),
    }));
    const broken = brokenDependents(before, after, current.id);
    if (broken.length > 0) {
      throw invalid({ expression: `Other fields depend on this formula and would stop working: ${broken.join(', ')}` });
    }
    try {
      await client.query(
        'update core.fields set name = $2, required = $3, config = $4::jsonb where id = $1',
        [current.id, name, required, JSON.stringify(config)],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateField(name);
      throw err;
    }
    return (await getTable(client, tableId))!.fields.find((f) => f.id === current.id)!;
  });
}

/**
 * Changes an Automatic number's settings, with any name in the same patch. A setting left out stays as it is. A new
 * prefix or digits apply to the records made from now on; the numbers given are never touched. The next number can only
 * be raised: it may not fall at or below one already given, and the counter row is held (after the field's, the lock
 * order's) while it is checked and written, so no record is numbered in between.
 */
async function changeAutoNumber(pool: Pool, ctx: AccessContext, fieldId: string, patch: FieldPatch): Promise<FieldDef> {
  return designTransaction(pool, async (client) => {
    const current = await lockField(client, ctx, fieldId);
    if (current.type !== 'autonumber') throw new AppError('invalid', "A field's settings can't be changed");
    const { name, required } = patchedBasics(current, patch);
    const sent = patch.config !== null && typeof patch.config === 'object' && !Array.isArray(patch.config) ? patch.config as Record<string, unknown> : null;
    if (sent === null) throw invalid({ prefix: AUTONUMBER_MESSAGES.settings });
    const stored = current.config as { prefix?: unknown; digits?: unknown } | null;
    const counter = await client.query<{ next: string }>('select next::text as next from core.field_counters where field_id = $1 for update', [current.id]);
    const given = BigInt(counter.rows[0]?.next ?? '1') - 1n;
    const checked = checkAutoNumberSettings({
      prefix: sent.prefix ?? stored?.prefix, digits: sent.digits ?? stored?.digits, next: sent.next ?? Number(given + 1n),
    });
    if (!checked.ok) throw invalid(checked.problems);
    if (BigInt(checked.settings.next) <= given) throw invalid({ next: AUTONUMBER_MESSAGES.nextBelow(Number(given)) });
    try {
      await client.query(
        'update core.fields set name = $2, required = $3, config = $4::jsonb where id = $1',
        [current.id, name, required, JSON.stringify({ kind: 'autonumber', prefix: checked.settings.prefix, digits: checked.settings.digits })],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateField(name);
      throw err;
    }
    if (checked.settings.next !== Number(given + 1n)) {
      await client.query('update core.field_counters set next = $2 where field_id = $1', [current.id, checked.settings.next]);
    }
    return (await getTable(client, current.table_id))!.fields.find((f) => f.id === current.id)!;
  });
}

/**
 * Changes a field's name, required flag or choices; a formula's text can change too (`config: { expression }`), and
 * an Automatic number's prefix, digits and next number (`config`). No other field's settings can.
 */
export async function updateField(pool: Pool, ctx: AccessContext, fieldId: string, patch: FieldPatch): Promise<FieldDef> {
  await requireDesign(ctx, null);
  if (patch && typeof patch === 'object' && 'type' in patch) throw new AppError('invalid', "A field's type can't be changed");
  if (patch && typeof patch === 'object' && 'config' in patch) {
    const kind = isUuid(fieldId) ? (await pool.query<{ type: string }>('select type from core.fields where id = $1', [fieldId])).rows[0]?.type : undefined;
    return kind === 'autonumber' ? changeAutoNumber(pool, ctx, fieldId, patch) : changeFormula(pool, ctx, fieldId, patch);
  }
  return designTransaction(pool, async (client) => {
    const current = await lockField(client, ctx, fieldId);
    const { name, required, options } = patchedBasics(current, patch);
    if (required && !current.required) {
      const lacking = await formsLacking(client, current.table_id, current.id);
      if (lacking.length > 0) throw formsWouldStop(lacking);
    }
    // Taking a choice off can leave a role's record rule naming it: then the roles are looked at, once the field is
    // written, and only when the app has any (the write says so), so a change with no role to mind costs nothing more.
    const takesOff = (current.options ?? []).some((o) => !(options ?? []).includes(o));
    let hasRoles = false;
    try {
      const written = await client.query<{ roles: boolean }>(
        `update core.fields set name = $2, required = $3, options = $4::jsonb where id = $1${takesOff
          ? ' returning exists (select 1 from core.roles where app_id = $5) as roles' : ''}`,
        [fieldId, name, required, options === null ? null : JSON.stringify(options), ...(takesOff ? [ctx.appId] : [])],
      );
      hasRoles = written.rows[0]?.roles === true;
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateField(name);
      throw err;
    }
    const updated = toFieldDef({ ...current, name, required, options });
    if (hasRoles) {
      const written = (await getTable(client, current.table_id))!;
      const fieldsBefore = written.fields.map((f) => (f.id === updated.id ? { ...f, options: current.options ?? null } : f));
      await rolesKeepFitting(client, ctx.appId, { ...written, fields: fieldsBefore }, written);
    }
    if (current.type !== 'formula' && current.type !== 'autonumber') return updated;
    return (await getTable(client, current.table_id))!.fields.find((f) => f.id === updated.id) ?? updated;
  });
}

export async function deleteField(pool: Pool, ctx: AccessContext, fieldId: string): Promise<void> {
  await requireDesign(ctx, null);
  await designTransaction(pool, async (client) => {
    const current = await lockField(client, ctx, fieldId);
    const dependents = await dependentsOfField(client, current.id);
    if (dependents.length > 0) throw new AppError('conflict', `Other fields depend on this field: ${dependents.join(', ')}`);
    await automationsBlockingField(client, ctx.appId, current.id);
    await reportsWithoutField(client, current.table_id, current.id);
    await rolesWithoutField(client, ctx.appId, current.table_id, current.id);
    if (hasColumn(current.type)) {
      // Dropping a link or person column drops its index (and a link's constraint) with it; a link's target table is
      // locked first, as for a link add.
      const config = current.config;
      if (config?.kind === 'link' && config.targetTableId !== current.table_id) {
        await client.query(`lock table ${qualified(ctx.accountId, config.targetTableId)} in share row exclusive mode`);
      }
      await client.query(`alter table ${qualified(ctx.accountId, current.table_id)} drop column ${quoteIdent(columnName(current.id))}`);
    }
    // An attachment field's files go with its row (core.files' foreign key), and the removal trigger queues each blob.
    await client.query('delete from core.fields where id = $1', [current.id]);
  });
}
