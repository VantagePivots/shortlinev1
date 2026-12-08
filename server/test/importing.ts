// For the import tests: a person of the account who holds a role of the app made for them.
import type { TableRule } from '@shortline/shared';
import { setMemberRole } from '../src/accounts/people.js';
import type { AccessContext } from '../src/access/authorize.js';
import { createRole } from '../src/roles/service.js';
import type { Harness } from './harness.js';

export const rule = (parts: Partial<TableRule> = {}): TableRule => ({ add: false, change: false, delete: false, export: false, fields: {}, records: null, ...parts });

/** A person of the account who holds a role of the app made for them, with these tables. */
export async function holder(h: Harness, owner: { cookie: string; ctx: AccessContext }, email: string, tables: Record<string, TableRule>) {
  const made = await h.invitedMember(owner.cookie, email);
  const role = await createRole(h.pool, owner.ctx, { name: email, tables });
  await setMemberRole(h.pool, owner.ctx, made.userId, { role: role.id });
  return { ...made, roleId: role.id };
}
