import { randomUUID } from 'node:crypto';
import type { AppDef, Me } from '@shortline/shared';
import { holdPlace } from '../accounts/people.js';
import { release } from '../billing/counts.js';
import type { Db, Pool } from '../db.js';
import { AppError } from '../errors.js';
import { isUniqueViolation, notFound } from '../lib/common.js';
import { designTransaction, dropTableInTransaction } from '../schema/service.js';

const duplicate = (name: string) => new AppError('conflict', `An app named "${name}" already exists`);

/**
 * The apps a person may open, each with their place in it: every app of the account for its owner ('owner'); for
 * anyone else the apps they are an App admin of ('admin') or hold a role in ('member'). By name ignoring case, then id.
 * It reads the admin and member rows only to list these apps, with the meaning `resolveAppContext` gives them. Each
 * carries the account's time zone, which a page that reads nothing else naming it shows.
 */
export async function listApps(pool: Pool, me: Me): Promise<AppDef[]> {
  const { rows } = await pool.query<AppDef & { frozen: boolean | null }>(
    `select a.id, a.name, p.role, c.time_zone as "timeZone", (b.state = 'paused') as frozen from core.apps a
     join core.accounts c on c.id = a.account_id
     left join core.billing b on b.account_id = a.account_id
     cross join lateral (select case
       when $2::boolean then 'owner'
       when exists (select 1 from core.app_admins d where d.app_id = a.id and d.user_id = $3) then 'admin'
       when exists (select 1 from core.app_members m where m.app_id = a.id and m.user_id = $3) then 'member' end as role) p
     where a.account_id = $1 and p.role is not null
     order by lower(a.name), a.id`,
    [me.accountId, me.isOwner, me.userId],
  );
  // `frozen` is sent only while the account is paused.
  return rows.map(({ frozen, ...app }) => (frozen ? { ...app, frozen } : app));
}

export async function createApp(pool: Db, accountId: string, name: string): Promise<AppDef> {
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
 * Locks the app row, then every table row (the lock order in schema/service.ts), before dropping anything; gives the
 * records of every table back to the account's count once, after the last drop. Tables of
 * the app may link to each other in any direction, so each drop also drops the links that point at it.
 */
export async function deleteApp(pool: Pool, appId: string): Promise<void> {
  await designTransaction(pool, async (client) => {
    const app = await client.query<{ account_id: string }>('select account_id from core.apps where id = $1 for update', [appId]);
    const accountId = app.rows[0]?.account_id;
    if (!accountId) throw notFound();
    const tables = await client.query<{ id: string }>('select id from core.tables where app_id = $1 order by id for update', [appId]);
    let dropped = 0;
    for (const t of tables.rows) dropped += await dropTableInTransaction(client, accountId, t.id, { cascade: true });
    await client.query('delete from core.apps where id = $1', [appId]);
    // Last, once everything is dropped: the records go back to the account's count (the lock order in schema/service.ts).
    await release(client, accountId, dropped);
  });
}

/**
 * Makes the person an App admin of the app, and takes away any role they held in it: a person has one place in an app.
 * It holds the app's row and the person's first (`holdPlace`), as every change of a person's place does, so it never
 * runs beside one that would leave them a role as well. The app or the person gone meanwhile is not found.
 */
export async function addAdmin(pool: Pool, appId: string, userId: string): Promise<void> {
  await designTransaction(pool, async (c) => {
    await holdPlace(c, appId, userId);
    await c.query('insert into core.app_admins (app_id, user_id) values ($1, $2) on conflict do nothing', [appId, userId]);
    await c.query('delete from core.app_members where app_id = $1 and user_id = $2', [appId, userId]);
  });
}

/**
 * Takes App admin away from the person, leaving them no place in the app. It holds the app's row and the person's first
 * (`holdPlace`), as every change of a person's place does, so it comes after any change of their place already under
 * way, never beside it. The app or the person gone meanwhile is not found.
 */
export async function removeAdmin(pool: Pool, appId: string, userId: string): Promise<void> {
  await designTransaction(pool, async (c) => {
    await holdPlace(c, appId, userId);
    await c.query('delete from core.app_admins where app_id = $1 and user_id = $2', [appId, userId]);
  });
}

export async function listAdmins(pool: Pool, appId: string): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>('select user_id from core.app_admins where app_id = $1 order by user_id', [appId]);
  return rows.map((r) => r.user_id);
}
