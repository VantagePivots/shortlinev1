import type { Person } from '@shortline/shared';
import { isUuid } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';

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
