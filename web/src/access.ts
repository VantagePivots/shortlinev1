import type { AppDef, TableDef, TableRights } from '@shortline/shared';
import { seeAs } from './roles/seeAs';

// What the reader may do, as the server says it. A page draws a control only for someone who may use it; the server is
// what refuses, so nothing here decides anything the server does not.

/** Everything allowed and no field read-only: what a table read without `access` means. */
export const FULL_RIGHTS: TableRights = { design: true, add: true, change: true, delete: true, export: true, readOnly: [] };

/** What the reader may do with a table and its records. */
export function rightsOf(table: TableDef): TableRights {
  return table.access ?? FULL_RIGHTS;
}

/**
 * Whether the reader may change the design of an app: everyone but a member holding a role in it, nobody while the
 * account is paused (the app is frozen), and nobody while the tab is seeing that app as a role.
 */
function mayDesign(app: AppDef): boolean {
  if (app.frozen) return false;
  if (seeAs.current()?.appId === app.id) return false;
  return app.role !== 'member';
}

/**
 * Whether the reader may design the app `appId`, judged from the apps list once it has been read: until then (or if it
 * could not be read) no design control is drawn and no design request is sent. An app the list does not hold is not one
 * the reader designs (the list may be one read before they were given a place in it).
 */
export function designsApp(apps: readonly AppDef[] | undefined, appId: string): boolean {
  const app = apps?.find((a) => a.id === appId);
  return app !== undefined && mayDesign(app);
}

/** Whether the reader may change a field's value: they may change the table's records and their role does not make it read-only. */
export function mayWrite(rights: TableRights, fieldId: string): boolean {
  return rights.change && !rights.readOnly.includes(fieldId);
}
