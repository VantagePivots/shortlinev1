import type { AppMember, Person } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import type { AccessContext } from '../access/authorize.js';
import type { Pool, PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { isUuid, notFound } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';
import { designTransaction, requireDesign } from '../schema/service.js';

/** SQL of a person's name as others see it, over the `core.users` alias given: their name, or their email while they have none. */
export const personNameSql = (alias: string): string => `coalesce(nullif(btrim(${alias}.name), ''), ${alias}.email::text)`;

/** Whether the person `u` has a place in the app `a`: the account's owner, an App admin of it, or the holder of a role in it. */
const HAS_PLACE = `(u.is_owner
  or exists (select 1 from core.app_admins d where d.app_id = a.id and d.user_id = u.id)
  or exists (select 1 from core.app_members m where m.app_id = a.id and m.user_id = u.id))`;

/**
 * The people of an app: its account's owner, its App admins and everyone holding a role in it; by name ignoring case,
 * then id. Each `name` is as a list of people shows it: the person's name, and for a name another person of the app also
 * has (ignoring case), that name followed by the person's email in brackets, so the two can be told apart.
 */
export async function appPeople(q: Queryable, accountId: string, appId: string): Promise<Person[]> {
  if (!isUuid(accountId) || !isUuid(appId)) return [];
  const { rows } = await q.query<Person>(
    `select p.id as "userId",
            case when p.named and count(*) over (partition by lower(p.name)) > 1 then p.name || ' (' || p.email || ')' else p.name end as name
     from (select u.id, ${personNameSql('u')} as name, u.email::text as email, nullif(btrim(u.name), '') is not null as named
           from core.apps a
           join core.users u on u.account_id = a.account_id
           where a.id = $2 and a.account_id = $1 and ${HAS_PLACE}) as p
     order by lower(p.name), p.id`,
    [accountId, appId],
  );
  return rows;
}

/**
 * The names of those of these user ids who are people of the app (as `appPeople` lists them), in one statement: each
 * person's name as a record shows it, never with the email added. Malformed ids are left out.
 */
export async function namesInApp(q: Queryable, accountId: string, appId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  if (!wanted.length || !isUuid(accountId) || !isUuid(appId)) return new Map();
  const { rows } = await q.query<{ id: string; name: string }>(
    `select u.id, ${personNameSql('u')} as name
     from core.apps a
     join core.users u on u.account_id = a.account_id
     where a.id = $2 and a.account_id = $1 and u.id = any($3::uuid[]) and ${HAS_PLACE}`,
    [accountId, appId, wanted],
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Which of these user ids are people of the app (as `appPeople` lists them), in one statement. Malformed ids are left out. */
export async function peopleOfApp(q: Queryable, accountId: string, appId: string, ids: readonly string[]): Promise<Set<string>> {
  return new Set((await namesInApp(q, accountId, appId, ids)).keys());
}

/** The email of this user if they are one of the app's people (as `appPeople` lists them, by the same rule), in one statement; null for anyone else. */
export async function emailInApp(q: Queryable, accountId: string, appId: string, userId: string): Promise<string | null> {
  if (!isUuid(accountId) || !isUuid(appId) || !isUuid(userId)) return null;
  const { rows } = await q.query<{ email: string }>(
    `select u.email::text as email
     from core.apps a
     join core.users u on u.account_id = a.account_id
     where a.id = $2 and a.account_id = $1 and u.id = $3 and ${HAS_PLACE}`,
    [accountId, appId, userId.toLowerCase()],
  );
  return rows[0]?.email ?? null;
}

/**
 * The person's place in the app (`AppMember.role`) as SQL over the `core.users` alias `u`, the app id bound at `$app`:
 * 'owner', 'admin', the id of the role they hold, or null.
 */
const placeSql = (app: string): string => `case
  when u.is_owner then 'owner'
  when exists (select 1 from core.app_admins d where d.app_id = ${app} and d.user_id = u.id) then 'admin'
  else (select m.role_id::text from core.app_members m where m.app_id = ${app} and m.user_id = u.id) end`;

const memberColumns = `u.id as "userId", ${personNameSql('u')} as name, u.email::text as email,
  (u.password_hash is null) as pending, ${placeSql('$2')} as role`;

/**
 * Every person of the account with their place in the app, for those who design it: the owner first, then by name
 * ignoring case, then id. `pending` is an invitation not yet accepted, as the account's members list says it.
 */
export async function appMembers(pool: Pool, ctx: AccessContext): Promise<AppMember[]> {
  await requireDesign(ctx, null, 'read');
  const { rows } = await pool.query<AppMember>(
    `select ${memberColumns} from core.users u where u.account_id = $1
     order by u.is_owner desc, lower(${personNameSql('u')}), u.id`,
    [ctx.accountId, ctx.appId],
  );
  return rows;
}

const memberInvalid = () => new AppError('invalid', 'Some fields need attention', { role: ROLE_MESSAGES.memberRole });
const ownerOnly = () => new AppError('forbidden', ROLE_MESSAGES.ownerOnly);

/** The place a save asks for: 'admin', a role id (not yet known to be the app's), or null for none. */
function wantedPlace(raw: unknown): string | null {
  const role = typeof raw === 'object' && raw !== null && !Array.isArray(raw) && Object.hasOwn(raw, 'role')
    ? (raw as { role: unknown }).role : undefined;
  if (role === null || role === 'admin') return role;
  if (typeof role === 'string' && isUuid(role)) return role;
  throw memberInvalid();
}

/**
 * Holds the app's row (`for key share`) and then the person's own `core.users` row (`for no key update`), the lock
 * every change of a person's place in an app takes first, so two such changes for one person come one after the other
 * and never leave them both an App admin and a role holder. Not found when the app or the person is gone, or the person
 * is not of the app's account.
 */
export async function holdPlace(client: PoolClient, appId: string, userId: string): Promise<void> {
  const app = await client.query<{ account_id: string }>('select account_id from core.apps where id = $1 for key share', [appId]);
  if (!app.rows[0]) throw notFound();
  const user = await client.query('select 1 from core.users where id = $1 and account_id = $2 for no key update', [userId, app.rows[0].account_id]);
  if (!user.rowCount) throw notFound();
}

/**
 * Gives a person of the account their place in the app: App admin, one of its roles, or none. Only the owner gives or
 * takes App admin, so a designer who is not the owner can change neither an App admin nor themselves when they are
 * one; the owner's own place never changes. In one design transaction: the app's row and the person's (`holdPlace`),
 * then the role's row `for key share` in this app, then the person's admin and member rows of the app, which are
 * replaced by the one wanted. A role that is not this app's, or is gone, is the field's message.
 */
export async function setMemberRole(pool: Pool, ctx: AccessContext, userId: string, raw: unknown): Promise<AppMember> {
  await requireDesign(ctx, null);
  if (!isUuid(userId)) throw notFound();
  const target = await pool.query<{ is_owner: boolean }>(
    'select is_owner from core.users where id = $1 and account_id = $2', [userId, ctx.accountId],
  );
  if (!target.rows[0]) throw notFound();
  if (target.rows[0].is_owner) throw new AppError('invalid', 'Some fields need attention', { role: ROLE_MESSAGES.ownerFixed });
  const wanted = wantedPlace(raw);
  if (wanted === 'admin' && ctx.role !== 'owner') throw ownerOnly();
  return designTransaction(pool, async (client) => {
    await holdPlace(client, ctx.appId, userId);
    if (ctx.role !== 'owner') {
      const admin = await client.query('select 1 from core.app_admins where app_id = $1 and user_id = $2', [ctx.appId, userId]);
      if (admin.rowCount) throw ownerOnly();
    }
    let roleId: string | null = null;
    if (wanted !== null && wanted !== 'admin') {
      const role = await client.query<{ id: string }>(
        'select id::text as id from core.roles where id = $1 and app_id = $2 for key share', [wanted, ctx.appId],
      );
      if (!role.rows[0]) throw memberInvalid();
      roleId = role.rows[0].id;
    }
    await client.query('delete from core.app_admins where app_id = $1 and user_id = $2', [ctx.appId, userId]);
    await client.query('delete from core.app_members where app_id = $1 and user_id = $2', [ctx.appId, userId]);
    if (wanted === 'admin') {
      await client.query('insert into core.app_admins (app_id, user_id) values ($1, $2)', [ctx.appId, userId]);
    } else if (roleId !== null) {
      await client.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [ctx.appId, userId, roleId]);
    }
    const { rows } = await client.query<AppMember>(
      `select ${memberColumns} from core.users u where u.id = $1 and u.account_id = $3`, [userId, ctx.appId, ctx.accountId],
    );
    return rows[0]!;
  });
}
