// An app's roles: their bodies in core.roles, stored as `checkRole` gives them and changed only by those who may design
// the app. Every call confines a role id to the caller's app, so another app's or account's role, a malformed id and
// one that names nothing answer alike. A save holds the app's row (`for key share`, as the insert's foreign key would
// take it anyway; a create `for no key update`, so two creates count one after the other), then every core.tables row of the app in id order and then its own row (the design lock order),
// checks the body against the tables as they are under those locks, and answers from what it wrote. A stale save is
// told so before anything about its body. Database errors a person can meet are answered plainly (`busy`,
// `not_found`, or a field message) and logged as the roles'.
import { randomUUID } from 'node:crypto';
import type { RoleBody, RoleDef, RoleSummary, TableDef } from '@shortline/shared';
import { ADMIN_ROLE_NAME, ROLE_LIMITS, ROLE_MESSAGES, checkRole } from '@shortline/shared/roles';
import { authorize, type AccessContext } from '../access/authorize.js';
import type { Pool, PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { plainly, type PlainWords } from '../forms/service.js';
import { appChanging, checkName, isUniqueViolation, isUuid, notFound } from '../lib/common.js';
import { RecordStore, type StoreLog } from '../records/store.js';
import type { ReadGate } from '../records/readGate.js';
import { namedFilter } from '../reports/service.js';
import { getTables } from '../schema/load.js';
import { designTransaction, lockTables, requireDesign } from '../schema/service.js';
import { own, readStoredRole } from './fields.js';

/** Why a role can't take a name: another role of the app has it, ignoring case. */
export const roleNameTaken = (name: string): string => `A role named "${name}" already exists`;

const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const NO_LOG: StoreLog = { warn: () => undefined };

/**
 * The roles' own words for `plainly`. A role's name is checked before anything is written, so a value the database
 * still cannot read can only be text in a rule's conditions, which stand under the role's tables. Nothing a role call
 * reads is slow of itself, so one cut off at the time limit was waiting for another change's locks.
 */
const ROLE_WORDS: PlainWords = { source: 'roles', refused: () => invalid({ tables: ROLE_MESSAGES.tables }), slow: appChanging };

const plainlyRoles = <T>(log: StoreLog, mode: 'read' | 'write', run: () => Promise<T>): Promise<T> => plainly(log, mode, run, ROLE_WORDS);


/** The built-in role's name as compared: spaces around and inside collapsed, case ignored. */
const RESERVED = ADMIN_ROLE_NAME.toLowerCase();

/** A save's name, trimmed, or the problem with it: blank, too long, a character that can't be used, or the built-in name. */
function sentName(raw: unknown): { name: string } | { problem: string } {
  const checked = checkName(own(raw, 'name'), 'Role');
  if ('problem' in checked) return checked;
  if (checked.name.replace(/\s+/gu, ' ').toLowerCase() === RESERVED) return { problem: ROLE_MESSAGES.reserved };
  return checked;
}

/** The version an update says it started from: a whole number from 1, else its field message. */
function sentVersion(raw: unknown): number {
  const v = own(raw, 'version');
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) return v;
  throw invalid({ version: ROLE_MESSAGES.changed });
}

interface RoleRow { id: string; name: string; definition: unknown; version: number }

/** The role, when it is one of the caller's app; not_found otherwise, a malformed id before any query. */
async function ownRole(pool: Pool, ctx: AccessContext, roleId: string): Promise<RoleRow> {
  if (!isUuid(roleId)) throw notFound();
  const { rows } = await pool.query<RoleRow>(
    'select id, name, definition, version from core.roles where id = $1 and app_id = $2', [roleId, ctx.appId],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

const appTableIds = async (client: PoolClient, appId: string): Promise<string[]> =>
  (await client.query<{ id: string }>('select id from core.tables where app_id = $1 order by id', [appId])).rows.map((r) => r.id);

/**
 * The app's tables as they are under the save's locks: the app's row (`for key share`, or `for no key update` for a
 * create, so creates of one app come one after the other), then every core.tables row of the app in id order. A table
 * made or deleted between reading the ids and taking the locks is a design change at the same time as this one,
 * answered as one.
 */
async function tablesUnderLock(client: PoolClient, appId: string, app: 'for key share' | 'for no key update' = 'for key share'): Promise<TableDef[]> {
  const row = await client.query(`select 1 from core.apps where id = $1 ${app}`, [appId]);
  if (!row.rowCount) throw notFound();
  const locked = await lockTables(client, appId, await appTableIds(client, appId));
  const ids = await appTableIds(client, appId);
  if (ids.length !== locked.size || ids.some((id) => !locked.has(id))) throw appChanging();
  const tables = await getTables(client, ids);
  return ids.map((id) => tables.get(id)).filter((t): t is TableDef => t !== undefined);
}

/** The body as `checkRole` stores it; otherwise every problem, the name's among them, as one refusal. */
function checkedBody(name: ReturnType<typeof sentName>, raw: unknown, tables: readonly TableDef[]): { name: string; body: RoleBody } {
  const checked = checkRole(raw, tables);
  const problems = { ...('problem' in name ? { name: name.problem } : {}), ...(checked.ok ? {} : checked.problems) };
  if ('problem' in name || !checked.ok) throw invalid(problems);
  return { name: name.name, body: checked.role };
}

/**
 * A role just saved, as answered: named (`named`), or, when the names cannot be read in time (`busy`), as it was saved,
 * with no names. The save is done by then, so its answer must not say it was not.
 */
async function namedOnceSaved(pool: Pool, ctx: AccessContext, role: RoleDef, tables: readonly TableDef[], log: StoreLog, reads?: ReadGate): Promise<RoleDef> {
  try {
    return await named(pool, ctx, role, tables, log, reads);
  } catch (err) {
    if (err instanceof AppError && err.code === 'busy') return role;
    throw err;
  }
}

/**
 * The role as answered: every rule's records and people named as a report's are (`namedFilter`), read through the
 * record store under the designer's own context, so a name is null only for a record that is gone or a person no longer
 * of the app. What is stored keeps no name.
 */
async function named(pool: Pool, ctx: AccessContext, role: RoleDef, tables: readonly TableDef[], log: StoreLog, reads?: ReadGate): Promise<RoleDef> {
  const store = new RecordStore(pool, authorize, { log, reads });
  const out: RoleBody['tables'] = {};
  for (const [tableId, entry] of Object.entries(role.tables)) {
    const table = tables.find((t) => t.id === tableId);
    out[tableId] = entry.records && table ? { ...entry, records: await namedFilter(pool, store, ctx, entry.records, table) } : entry;
  }
  return { ...role, tables: out };
}

// ---------------------------------------------------------------------------------------------------------------
// Calls

/** The app a role belongs to, so a route can resolve access from a role id. Null when malformed or unknown. */
export async function appIdOfRole(pool: Pool, roleId: string, log: StoreLog = NO_LOG): Promise<string | null> {
  return plainlyRoles(log, 'read', async () => {
    if (!isUuid(roleId)) return null;
    const { rows } = await pool.query<{ app_id: string }>('select app_id from core.roles where id = $1', [roleId]);
    return rows[0]?.app_id ?? null;
  });
}

/** The app's roles, each with how many people hold it, by name ignoring case, then id. */
export async function listRoles(pool: Pool, ctx: AccessContext, log: StoreLog = NO_LOG): Promise<RoleSummary[]> {
  return plainlyRoles(log, 'read', async () => {
    await requireDesign(ctx, null, 'read');
    const { rows } = await pool.query<RoleSummary>(
      `select r.id, r.name, (select count(*) from core.app_members m where m.role_id = r.id)::int as people
         from core.roles r where r.app_id = $1 order by lower(r.name), r.id`, [ctx.appId],
    );
    return rows;
  });
}

/**
 * A role as stored. Field and table deletes keep every role to what is there, so only a body damaged since it was
 * stored can hold more: it is answered without the table entries that are not in a role's shape (`readStoredRole`) and
 * without tables and fields that are not the app's, so the role can still be opened and saved again. Whether a rule
 * still fits its table is for the role editor to show.
 */
export async function readRole(pool: Pool, ctx: AccessContext, roleId: string, log: StoreLog = NO_LOG, reads?: ReadGate): Promise<RoleDef> {
  return plainlyRoles(log, 'read', async () => {
    await requireDesign(ctx, null, 'read');
    const row = await ownRole(pool, ctx, roleId);
    const fieldsOf = new Map<string, Set<string>>();
    const { rows } = await pool.query<{ table_id: string; field_id: string | null }>(
      'select t.id as table_id, f.id as field_id from core.tables t left join core.fields f on f.table_id = t.id where t.app_id = $1',
      [ctx.appId],
    );
    for (const r of rows) {
      const fields = fieldsOf.get(r.table_id) ?? new Set<string>();
      if (r.field_id) fields.add(r.field_id);
      fieldsOf.set(r.table_id, fields);
    }
    const body = readStoredRole(row.definition);
    const tables: RoleBody['tables'] = {};
    for (const [tableId, entry] of Object.entries(body.tables)) {
      const fields = fieldsOf.get(tableId);
      if (!fields) continue;
      tables[tableId] = { ...entry, fields: Object.fromEntries(Object.entries(entry.fields).filter(([id]) => fields.has(id))) };
    }
    const ruled = Object.keys(tables).filter((id) => tables[id]!.records);
    const defs = ruled.length > 0 ? [...(await getTables(pool, ruled)).values()] : [];
    return named(pool, ctx, { id: row.id, appId: ctx.appId, version: row.version, name: row.name, tables }, defs, log, reads);
  });
}

/**
 * Makes a role. Under the app's row (`for no key update`) and every table row: the count (at most
 * `ROLE_LIMITS.maxRoles`), the check of the name and body against the tables as they are, then the insert. Two creates
 * in one app take its row one after the other, so the second counts the first's role, even in an app with no tables;
 * the row lock does not stop the app's other saves, which take it `for key share`.
 */
export async function createRole(pool: Pool, ctx: AccessContext, raw: unknown, log: StoreLog = NO_LOG, reads?: ReadGate): Promise<RoleDef> {
  return plainlyRoles(log, 'write', async () => {
    await requireDesign(ctx, null);
    const name = sentName(raw);
    const id = randomUUID();
    const made = await designTransaction(pool, async (client) => {
      const tables = await tablesUnderLock(client, ctx.appId, 'for no key update');
      const { rows } = await client.query<{ n: number }>('select count(*)::int as n from core.roles where app_id = $1', [ctx.appId]);
      if (rows[0]!.n >= ROLE_LIMITS.maxRoles) throw new AppError('invalid', ROLE_MESSAGES.tooMany);
      const now = checkedBody(name, raw, tables);
      try {
        await client.query(
          'insert into core.roles (id, app_id, name, definition) values ($1, $2, $3, $4::jsonb)',
          [id, ctx.appId, now.name, JSON.stringify(now.body)],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('conflict', roleNameTaken(now.name));
        throw err;
      }
      return { role: { id, appId: ctx.appId, version: 1, name: now.name, ...now.body }, tables };
    });
    return namedOnceSaved(pool, ctx, made.role, made.tables, log, reads);
  });
}

/**
 * Replaces a role's name and body, from the version the caller started from. A stale save is told so before anything
 * about its name or body: the version is compared with the stored one first, as read before any lock, and again under
 * the app's tables' rows and then the role's own, where it is the real guard. Only then are the name and body checked,
 * against the tables as they are under the lock, and written with the version raised by one. A refused update leaves
 * the role as it was.
 */
export async function updateRole(pool: Pool, ctx: AccessContext, roleId: string, raw: unknown, log: StoreLog = NO_LOG, reads?: ReadGate): Promise<RoleDef> {
  return plainlyRoles(log, 'write', async () => {
    await requireDesign(ctx, null);
    const stored = await ownRole(pool, ctx, roleId);
    const name = sentName(raw);
    const version = sentVersion(raw);
    if (stored.version !== version) throw new AppError('conflict', ROLE_MESSAGES.changed);
    const saved = await designTransaction(pool, async (client) => {
      const tables = await tablesUnderLock(client, ctx.appId);
      const { rows } = await client.query<{ version: number }>(
        'select version from core.roles where id = $1 and app_id = $2 for update', [stored.id, ctx.appId],
      );
      if (!rows[0]) throw notFound();
      if (rows[0].version !== version) throw new AppError('conflict', ROLE_MESSAGES.changed);
      const now = checkedBody(name, raw, tables);
      try {
        await client.query(
          'update core.roles set name = $2, definition = $3::jsonb, version = version + 1, updated_at = now() where id = $1 and app_id = $4',
          [stored.id, now.name, JSON.stringify(now.body), ctx.appId],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('conflict', roleNameTaken(now.name));
        throw err;
      }
      return { role: { id: stored.id, appId: ctx.appId, version: version + 1, name: now.name, ...now.body }, tables };
    });
    return namedOnceSaved(pool, ctx, saved.role, saved.tables, log, reads);
  });
}

/** Deletes a role, under the app's row and then its own; the people who held it hold no role (their rows go with it). */
export async function deleteRole(pool: Pool, ctx: AccessContext, roleId: string, log: StoreLog = NO_LOG): Promise<void> {
  await plainlyRoles(log, 'write', async () => {
    await requireDesign(ctx, null);
    if (!isUuid(roleId)) throw notFound();
    await designTransaction(pool, async (client) => {
      const app = await client.query('select 1 from core.apps where id = $1 for key share', [ctx.appId]);
      if (!app.rowCount) throw notFound();
      const { rowCount } = await client.query('select 1 from core.roles where id = $1 and app_id = $2 for update', [roleId, ctx.appId]);
      if (!rowCount) throw notFound();
      await client.query('delete from core.roles where id = $1 and app_id = $2', [roleId, ctx.appId]);
    });
  });
}
