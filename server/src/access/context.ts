import type { Me, TableDef } from '@shortline/shared';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { getTable, isUuid } from '../schema/load.js';

export type Role = 'owner' | 'admin';
export interface AccessContext { userId: string; accountId: string; appId: string; role: Role }

const notFound = () => new AppError('not_found', 'Not found');

export async function resolveAppContext(pool: Pool, me: Me, appId: string): Promise<AccessContext> {
  if (!isUuid(appId)) throw notFound();
  const app = await pool.query<{ account_id: string }>('select account_id from core.apps where id = $1', [appId]);
  const row = app.rows[0];
  // Another account's app is indistinguishable from a missing one.
  if (!row || row.account_id !== me.accountId) throw notFound();

  const base = { userId: me.userId, accountId: me.accountId, appId };
  if (me.isOwner) return { ...base, role: 'owner' };

  const admin = await pool.query('select 1 from core.app_admins where app_id = $1 and user_id = $2', [appId, me.userId]);
  if (admin.rowCount) return { ...base, role: 'admin' };
  throw new AppError('forbidden', "You don't have access to this app");
}

export async function resolveTableContext(
  pool: Pool, me: Me, tableId: string,
): Promise<{ ctx: AccessContext; table: TableDef }> {
  const table = await getTable(pool, tableId);
  if (!table) throw notFound();
  const ctx = await resolveAppContext(pool, me, table.appId);
  return { ctx, table };
}
