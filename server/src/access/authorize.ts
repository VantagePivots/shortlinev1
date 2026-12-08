import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { AppError } from '../errors.js';
import type { AccessContext } from './context.js';

export type { AccessContext, Role } from './context.js';
export type Action = 'view' | 'add' | 'change' | 'delete' | 'design' | 'export';
/**
 * A piece of SQL with its values bound and each marked `?`. A record rule's fragment (`recordFilter`) is only ever
 * added as one more conjunct of a `where` (`… and <fragment>`): never negated, never under `or` or `case`. It is not
 * written to stand anywhere else: a positive condition in it may be null rather than false for a record it leaves out,
 * which a `where` treats as false but `not`, `or` or `case` would not.
 */
export interface SqlFragment { sql: string; params: unknown[] }
export interface Decision {
  allowed: boolean;
  hiddenFieldIds: ReadonlySet<string>;
  readOnlyFieldIds: ReadonlySet<string>;
  recordFilter: SqlFragment | null;   // the record rule: a conjunct of a `where` only (see SqlFragment); null for every record
  fill?: { fieldIds: readonly string[]; userId: string };   // only on a member's `add` decision that has something to fill
}
export type Authorize = (ctx: AccessContext, action: Action, tableId: string | null) => Promise<Decision>;

const decision = (allowed: boolean): Decision =>
  ({ allowed, hiddenFieldIds: new Set<string>(), readOnlyFieldIds: new Set<string>(), recordFilter: null });

/**
 * What the caller may do, looked up in the context `resolveAppContext` made. The owner and an App admin may do
 * everything, with nothing hidden. A role holder never designs; with no table, may only view (open the app); on a table
 * the role does not name, may do nothing; on one it names, may view, and add, change, delete or export as the role says.
 * Every decision on a named table carries what the role hides and makes read-only there and its record rule, whatever
 * the action, and an `add` carries the person fields a new record is given its maker in. A designer seeing the app as a
 * role (`seeingAs`) is told exactly what the role allows, so pages show what its people see; every change asked for
 * while seeing is refused before anything else (`seeingAsRefusal`), by the store and by each route that writes.
 */
export const authorize: Authorize = async (ctx, action, tableId) => {
  const member = ctx.member;
  if (!member) return decision(true);
  if (action === 'design') return decision(false);
  if (tableId === null) return decision(action === 'view');
  const table = member.tables.get(tableId);
  if (!table) return decision(false);
  const out: Decision = {
    allowed: action === 'view' ? true : table[action],
    hiddenFieldIds: table.hidden, readOnlyFieldIds: table.readOnly, recordFilter: table.recordFilter,
  };
  if (action === 'add' && table.fills.length > 0) out.fill = { fieldIds: table.fills, userId: member.me };
  return out;
};

/** Whether the context is a designer's seeing the app as a role, where nothing at all may be changed. */
export const isSeeingAs = (ctx: AccessContext): boolean => ctx.member?.seeingAs === true;

/** The refusal of every change asked for while seeing the app as a role. */
export const seeingAsRefusal = (): AppError => new AppError('forbidden', ROLE_MESSAGES.seeingAs);
