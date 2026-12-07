import type { Me, RoleBody, TableDef } from '@shortline/shared';
import { todayIn } from '@shortline/shared/forms';
import { accountTimeZone } from '../accounts/timeZone.js';
import type { Pool } from '../db.js';
import { isUuid, notFound } from '../lib/common.js';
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
  recordFilter: SqlFragment | null;          // the record rule over the table's own columns, unqualified; `?` placeholders
  fills: readonly string[];                  // person fields a new record gets `me` in when its maker set none
}
export interface MemberAccess { roleId: string; roleName: string; me: string; seeingAs: boolean; tables: ReadonlyMap<string, TableAccess> }
/** `member` is there exactly when `role` is 'member'. An owner's and an admin's context has the four keys it has always had. */
export interface AccessContext { userId: string; accountId: string; appId: string; role: Role; member?: MemberAccess }
export interface SeeAs { appId: string; roleId: string; userId: string | null }
export interface Caller extends Me { seeAs?: SeeAs }

/** Who `is me` means for this context: the person, or the one a designer is seeing the app as. */
export const meOf = (ctx: AccessContext): string => ctx.member?.me ?? ctx.userId;

/** Whether any of the role's rules has a condition on a date period, which needs today in the account's time zone. */
const hasPeriod = (role: RoleBody): boolean => Object.values(role.tables).some((entry) => entry.records?.conditions.some((c) => {
  const value: unknown = c.value;
  return typeof value === 'object' && value !== null && Object.hasOwn(value, 'period');
}) === true);

/**
 * Who the caller is in the app: its account's owner, an App admin of it, or the holder of one role in it. Anyone else,
 * another account's app, and an id that names no app are all `not_found`. A role holder's context carries what the
 * role gives each table, worked out from the role and the app's tables as they are now (`roleAccess`); today, in the
 * account's time zone at `opts.now` (the real clock when not given), is read only for a rule with a date period.
 */
export async function resolveAppContext(pool: Pool, me: Caller, appId: string, opts: { now?: () => Date } = {}): Promise<AccessContext> {
  if (!isUuid(appId)) throw notFound();
  const app = await pool.query<{ account_id: string }>('select account_id from core.apps where id = $1', [appId]);
  const row = app.rows[0];
  // Another account's app is indistinguishable from a missing one.
  if (!row || row.account_id !== me.accountId) throw notFound();

  const base = { userId: me.userId, accountId: me.accountId, appId };
  if (me.isOwner) return { ...base, role: 'owner' };

  const admin = await pool.query('select 1 from core.app_admins where app_id = $1 and user_id = $2', [appId, me.userId]);
  if (admin.rowCount) return { ...base, role: 'admin' };

  const held = await pool.query<{ id: string; name: string; definition: unknown }>(
    `select r.id, r.name, r.definition from core.app_members m join core.roles r on r.id = m.role_id
     where m.app_id = $1 and m.user_id = $2`, [appId, me.userId],
  );
  const role = held.rows[0];
  // No place in the app: it does not exist for them.
  if (!role) throw notFound();
  const body = readStoredRole(role.definition);
  const tables = await listTables(pool, appId);
  const today = hasPeriod(body) ? todayIn(await accountTimeZone(pool, me.accountId), (opts.now ?? (() => new Date()))()) : '';
  return {
    ...base, role: 'member',
    member: { roleId: role.id, roleName: role.name, me: me.userId, seeingAs: false, tables: roleAccess(body, tables, { accountId: me.accountId, today, me: me.userId }) },
  };
}

/**
 * The caller's context in the app of the table, and the table whole (the store needs every field). A table of another
 * account, an id that names nothing, and a table the caller's role does not name are all `not_found`.
 */
export async function resolveTableContext(
  pool: Pool, me: Caller, tableId: string,
): Promise<{ ctx: AccessContext; table: TableDef }> {
  const table = await getTable(pool, tableId);
  if (!table) throw notFound();
  const ctx = await resolveAppContext(pool, me, table.appId);
  // A table the role does not name is as an id that names nothing.
  if (ctx.member && !ctx.member.tables.has(table.id)) throw notFound();
  return { ctx, table };
}
