import { randomUUID } from 'node:crypto';
import type { AppDef } from '@shortline/shared';
import { withTransaction, type Pool } from '../db.js';
import { AppError } from '../errors.js';
import { isUniqueViolation, notFound } from '../lib/common.js';
import { designTransaction, dropTableInTransaction } from '../schema/service.js';

const duplicate = (name: string) => new AppError('conflict', `An app named "${name}" already exists`);

export async function listApps(pool: Pool, accountId: string, adminUserId: string | null): Promise<AppDef[]> {
  // adminUserId null means the owner, who sees every app in the account.
  const { rows } = await pool.query<AppDef>(
    `select a.id, a.name from core.apps a
     where a.account_id = $1
       and ($2::uuid is null or exists (select 1 from core.app_admins d where d.app_id = a.id and d.user_id = $2))
     order by lower(a.name), a.id`,
    [accountId, adminUserId],
  );
  return rows;
}

export async function createApp(pool: Pool, accountId: string, name: string): Promise<AppDef> {
  const id = randomUUID();
  try {
    await pool.query('insert into core.apps (id, account_id, name) values ($1, $2, $3)', [id, accountId, name]);
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicate(name);
    throw err;
  }
  return { id, name };
}

export async function renameApp(pool: Pool, appId: string, name: string): Promise<AppDef> {
  try {
    const updated = await pool.query('update core.apps set name = $2 where id = $1', [appId, name]);
    if (!updated.rowCount) throw notFound();
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicate(name);
    throw err;
  }
  return { id: appId, name };
}

/**
 * Locks the app row, then every table row (the lock order in schema/service.ts), before dropping anything. Tables of
 * the app may link to each other in any direction, so each drop also drops the links that point at it.
 */
export async function deleteApp(pool: Pool, appId: string): Promise<void> {
  await designTransaction(pool, async (client) => {
    const app = await client.query<{ account_id: string }>('select account_id from core.apps where id = $1 for update', [appId]);
    const accountId = app.rows[0]?.account_id;
    if (!accountId) throw notFound();
    const tables = await client.query<{ id: string }>('select id from core.tables where app_id = $1 order by id for update', [appId]);
    for (const t of tables.rows) await dropTableInTransaction(client, accountId, t.id, { cascade: true });
    await client.query('delete from core.apps where id = $1', [appId]);
  });
}

/**
 * Makes the person an App admin of the app, and takes away any role they held in it: a person has one place in an app.
 * The insert comes first, so the app row its foreign key reads is reached before any member row, the lock order every
 * design change keeps.
 */
export async function addAdmin(pool: Pool, appId: string, userId: string): Promise<void> {
  await withTransaction(pool, async (c) => {
    await c.query('insert into core.app_admins (app_id, user_id) values ($1, $2) on conflict do nothing', [appId, userId]);
    await c.query('delete from core.app_members where app_id = $1 and user_id = $2', [appId, userId]);
  });
}

export async function removeAdmin(pool: Pool, appId: string, userId: string): Promise<void> {
  await pool.query('delete from core.app_admins where app_id = $1 and user_id = $2', [appId, userId]);
}

export async function listAdmins(pool: Pool, appId: string): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>('select user_id from core.app_admins where app_id = $1 order by user_id', [appId]);
  return rows.map((r) => r.user_id);
}
