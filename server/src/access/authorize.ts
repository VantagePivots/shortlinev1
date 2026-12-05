import type { AccessContext } from './context.js';

export type { AccessContext, Role } from './context.js';
export type Action = 'view' | 'add' | 'change' | 'delete' | 'design';
export interface SqlFragment { sql: string; params: unknown[] }   // '?' placeholders
export interface Decision {
  allowed: boolean;
  hiddenFieldIds: ReadonlySet<string>;
  readOnlyFieldIds: ReadonlySet<string>;
  recordFilter: SqlFragment | null;
}
export type Authorize = (ctx: AccessContext, action: Action, tableId: string | null) => Promise<Decision>;

// Stage 1: owner and admin may do everything. Later stages change only this return value.
export const authorize: Authorize = async () => ({
  allowed: true,
  hiddenFieldIds: new Set<string>(),
  readOnlyFieldIds: new Set<string>(),
  recordFilter: null,
});
