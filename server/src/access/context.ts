import type { Me, RoleBody, TableDef } from '@shortline/shared';
import type { PausedWhy } from '@shortline/shared/billing';
import { todayIn } from '@shortline/shared/forms';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { AppError } from '../errors.js';
import { personNameSql } from '../accounts/people.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import type { PausedFor } from '../billing/gate.js';
import type { Pool } from '../db.js';
import { appChanging, isUuid, notFound } from '../lib/common.js';
import { storeError, type StoreLog } from '../records/store.js';
import { readStoredRole } from '../roles/fields.js';
import { getTable } from '../schema/load.js';
import { listTables } from '../schema/service.js';
import type { SqlFragment } from './authorize.js';
import { roleAccess } from './roleAccess.js';

export type Role = 'owner' | 'admin' | 'member';
/** What a role gives its people on one table it names. */
export interface TableAccess {
  add: boolean; change: boolean; delete: boolean; export: boolean;
  hidden: ReadonlySet<string>; readOnly: ReadonlySet<string>;
  recordFilter: SqlFragment | null;          // the record rule over the table's own columns, unqualified; `?` placeholders; a conjunct of a `where` only, never negated or under `or` or `case` (SqlFragment)
  fills: readonly string[];                  // person fields a new record gets `me` in when its maker set none
}
/** `appTables`: the app's tables as they were read to work out `tables`, whole, so nothing that answers the request reads them again. */
export interface MemberAccess { roleId: string; roleName: string; me: string; seeingAs: boolean; tables: ReadonlyMap<string, TableAccess>; appTables: readonly TableDef[] }
/**
 * `member` is there exactly when `role` is 'member'; `paused` exactly while the account is paused. An owner's and an
 * admin's context of an account that is not paused has the four keys it has always had.
 */
export interface AccessContext { userId: string; accountId: string; appId: string; role: Role; member?: MemberAccess; paused?: PausedFor }
export interface SeeAs { appId: string; roleId: string; userId: string | null }
/** The signed-in person as a request names them: what they ask to see an app as, and the request's log. */
export interface Caller extends Me { seeAs?: SeeAs; log?: StoreLog }

/**
 * The See-As header's value read as an app, a role and perhaps a person: three ids in any capitals, `<appId>/<roleId>`
 * or `<appId>/<roleId>/<userId>`. Anything else, a repeated header among it, is as no header.
 */
export function seeAsOf(raw: unknown): SeeAs | undefined {
  if (typeof raw !== 'string' || raw.length > 3 * 36 + 2) return undefined;
  const parts = raw.split('/');
  if (parts.length < 2 || parts.length > 3 || !parts.every(isUuid)) return undefined;
  const [appId, roleId, userId] = parts.map((id) => id.toLowerCase());
  return { appId: appId!, roleId: roleId!, userId: userId ?? null };
}

const seeAsGone = () => new AppError('conflict', ROLE_MESSAGES.seeAsGone);

/** Who `is me` means for this context: the person, or the one a designer is seeing the app as. */
export const meOf = (ctx: AccessContext): string => ctx.member?.me ?? ctx.userId;

/** Whether any of the role's rules has a condition on a date period, which needs today in the account's time zone. */
const hasPeriod = (role: RoleBody): boolean => Object.values(role.tables).some((entry) => entry.records?.conditions.some((c) => {
  const value: unknown = c.value;
  return typeof value === 'object' && value !== null && Object.hasOwn(value, 'period');
}) === true);

/** What `placeIn` reads: the app, its account, and the caller's place in it (App admin, the role they hold, or neither). */
interface Place { app_id: string; account_id: string; admin: boolean; role_id: string | null; paused_owner: string | null; paused_why: PausedWhy | null }

/**
 * The app, named by its id or as the app of a table, with its account and the caller's place in it, in one statement;
 * undefined when there is no such app or table. The account's owner has their place by being the owner, so for them
 * only the app is read, as before there were roles.
 */
async function placeIn(pool: Pool, me: Caller, where: { appId: string } | { tableId: string }): Promise<Place | undefined> {
  const app = 'appId' in where ? 'a.id = $1' : 'a.id = (select t.app_id from core.tables t where t.id = $1)';
  const id = 'appId' in where ? where.appId : where.tableId;
  // Whether the account is paused, and whose name a refusal gives, ride on the same statement.
  const paused = `case when b.state = 'paused' then coalesce((select ${personNameSql('o')} from core.users o where o.account_id = a.account_id and o.is_owner), '') end as paused_owner,
            b.paused_why`;
  if (me.isOwner) {
    const { rows } = await pool.query<Place>(
      `select a.id as app_id, a.account_id, false as admin, null as role_id, ${paused}
       from core.apps a left join core.billing b on b.account_id = a.account_id where ${app}`, [id]);
    return rows[0];
  }
  const { rows } = await pool.query<Place>(
    `select a.id as app_id, a.account_id,
            exists (select 1 from core.app_admins d where d.app_id = a.id and d.user_id = $2) as admin,
            (select m.role_id from core.app_members m where m.app_id = a.id and m.user_id = $2) as role_id,
            ${paused}
     from core.apps a left join core.billing b on b.account_id = a.account_id
     where ${app}`, [id, me.userId]);
  return rows[0];
}

const NO_LOG: StoreLog = { warn: () => undefined };

/**
 * Runs the lookups of a context, answering a database error as the record store does (`storeError`), logged in `log`.
 * Nothing a lookup reads is slow of itself, so one cut off at the time limit was waiting for another change's locks:
 * it is answered as that clash (`appChanging`).
 */
async function lookups<T>(log: StoreLog, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw storeError(err, log, 'access', appChanging);
  }
}

/**
 * Who the caller is in the app: its account's owner, an App admin of it, or the holder of one role in it. Anyone else,
 * another account's app, and an id that names no app are all `not_found`. A role holder's context carries what the
 * role gives each table, worked out from the role and the app's tables as they are now (`roleAccess`); today, in the
 * account's time zone at `opts.now` (the real clock when not given), is read only for a rule with a date period.
 *
 * A caller whose See-As header names this app is answered as the role it names only when they design the app (its
 * owner or an App admin): the context is a role holder's, with `seeingAs`, and `is me` judged for the person named,
 * or for the caller when none is. `userId` stays the caller's. A role that is not this app's or is gone, a person who
 * does not hold it, and a caller who has a place in the app but no longer designs it, are all `conflict`
 * `ROLE_MESSAGES.seeAsGone`, which ends the seeing. A header that names another app is not read at all. While
 * seeing, nothing can be changed, and every pending file (one uploaded and not yet on a record) is not found, the
 * designer's own and the person's alike.
 *
 * The app and the caller's place in it are read in one statement (for the owner, the app alone); a role holder's
 * context then reads their role and the app's tables (two), and the time zone only for a dated rule. A database error
 * in any of them is answered as `lookups` says, and logged in `opts.log`, else in the request's log (`Caller.log`).
 */
export async function resolveAppContext(
  pool: Pool, me: Caller, appId: string, opts: { now?: () => Date; log?: StoreLog } = {},
): Promise<AccessContext> {
  if (!isUuid(appId)) throw notFound();
  return lookups(opts.log ?? me.log ?? NO_LOG, async () => contextIn(pool, me, await placeIn(pool, me, { appId }), opts));
}

/** The caller's context in the app `place` read, with the app's id as stored, as `resolveAppContext` describes; of a paused account, with `paused`. */
async function contextIn(pool: Pool, me: Caller, place: Place | undefined, opts: { now?: () => Date }): Promise<AccessContext> {
  const ctx = await contextOf(pool, me, place, opts);
  const owner = place?.paused_owner;
  return typeof owner === 'string' && place?.paused_why ? { ...ctx, paused: { ownerName: owner, why: place.paused_why, owner: me.isOwner } } : ctx;
}

async function contextOf(pool: Pool, me: Caller, place: Place | undefined, opts: { now?: () => Date }): Promise<AccessContext> {
  // Another account's app is indistinguishable from a missing one.
  if (!place || place.account_id !== me.accountId) throw notFound();
  const appId = place.app_id;
  const base = { userId: me.userId, accountId: me.accountId, appId };
  const seeAs = me.seeAs?.appId === appId ? me.seeAs : undefined;
  if (me.isOwner) return seeAs ? seeingAs(pool, me, appId, seeAs, opts) : { ...base, role: 'owner' };
  if (place.admin) return seeAs ? seeingAs(pool, me, appId, seeAs, opts) : { ...base, role: 'admin' };
  // No place in the app: it does not exist for them.
  if (place.role_id === null) throw notFound();
  // A place, but no design: whatever they were seeing the app as is over for them.
  if (seeAs) throw seeAsGone();
  const held = await pool.query<HeldRole>('select id, name, definition from core.roles where id = $1 and app_id = $2', [place.role_id, appId]);
  // A role deleted since the place was read leaves its people with none.
  const role = held.rows[0];
  if (!role) throw notFound();
  return memberContext(pool, me, appId, role, { me: me.userId, seeingAs: false }, opts);
}

interface HeldRole { id: string; name: string; definition: unknown }

/** A designer's context seeing the app as the role `seeAs` names, and as its person when it names one. */
async function seeingAs(pool: Pool, me: Caller, appId: string, seeAs: SeeAs, opts: { now?: () => Date }): Promise<AccessContext> {
  const found = await pool.query<HeldRole>('select id, name, definition from core.roles where id = $1 and app_id = $2', [seeAs.roleId, appId]);
  const role = found.rows[0];
  if (!role) throw seeAsGone();
  if (seeAs.userId !== null) {
    const holds = await pool.query(
      'select 1 from core.app_members where app_id = $1 and user_id = $2 and role_id = $3', [appId, seeAs.userId, role.id],
    );
    if (!holds.rowCount) throw seeAsGone();
  }
  return memberContext(pool, me, appId, role, { me: seeAs.userId ?? me.userId, seeingAs: true }, opts);
}

/** A role holder's context: what the role gives each of the app's tables as they are now, with `is me` meaning `who.me`. */
async function memberContext(
  pool: Pool, me: Caller, appId: string, role: HeldRole, who: { me: string; seeingAs: boolean }, opts: { now?: () => Date },
): Promise<AccessContext> {
  const body = readStoredRole(role.definition);
  const tables = await listTables(pool, appId);
  const today = hasPeriod(body) ? todayIn(await accountTimeZone(pool, me.accountId), (opts.now ?? (() => new Date()))()) : '';
  return {
    userId: me.userId, accountId: me.accountId, appId, role: 'member',
    member: {
      roleId: role.id, roleName: role.name, me: who.me, seeingAs: who.seeingAs,
      tables: roleAccess(body, tables, { accountId: me.accountId, today, me: who.me }), appTables: tables,
    },
  };
}

/**
 * The caller's context in the app of the table, and the table whole (the store needs every field). A table of another
 * account, an id that names nothing, and a table the caller's role does not name are all `not_found`. The table's app
 * is found with the caller's place in it; a role holder's table is the one their context read with the app's tables,
 * and anyone else's is read on its own. A database error is answered as `resolveAppContext` answers it.
 */
export async function resolveTableContext(
  pool: Pool, me: Caller, tableId: string, log: StoreLog = me.log ?? NO_LOG,
): Promise<{ ctx: AccessContext; table: TableDef }> {
  if (!isUuid(tableId)) throw notFound();
  return lookups(log, async () => {
    const place = await placeIn(pool, me, { tableId });
    const ctx = await contextIn(pool, me, place, {});
    const id = tableId.toLowerCase();
    const table = ctx.member ? ctx.member.appTables.find((t) => t.id === id) : await getTable(pool, tableId);
    if (!table) throw notFound();
    // A table the role does not name is as an id that names nothing.
    if (ctx.member && !ctx.member.tables.has(table.id)) throw notFound();
    return { ctx, table };
  });
}

/**
 * The context an automation reads and writes under: the app's own, past every role's rules, as its owner's is (no
 * `member`). `userId` is the automation's id, which a record it adds or changes carries as who did it; it is no
 * person, so `is me` under it names no one (`checkAutomation` refuses those conditions).
 */
export function automationContext(accountId: string, appId: string, automationId: string): AccessContext {
  return { userId: automationId, accountId, appId, role: 'owner' };
}
