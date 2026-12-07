// What a person is told of a table: the one place a table definition is cut to its reader. Every route that answers a
// table (alone, in the app's list, with a form) answers what this gives, so a field a role hides is named nowhere.
import type { TableDef, TableRights } from '@shortline/shared';
import type { Pool } from '../db.js';
import { notFound } from '../lib/common.js';
import { listTables } from '../schema/service.js';
import { authorize, type AccessContext } from './authorize.js';

/** The table as this person may see it, or null when they may not view it. */
async function seenOrNull(ctx: AccessContext, table: TableDef): Promise<TableDef | null> {
  const view = await authorize(ctx, 'view', table.id);
  if (!view.allowed) return null;
  const add = await authorize(ctx, 'add', table.id);
  const change = await authorize(ctx, 'change', table.id);
  const remove = await authorize(ctx, 'delete', table.id);
  const exporting = await authorize(ctx, 'export', table.id);
  const design = await authorize(ctx, 'design', table.id);
  const hidden = view.hiddenFieldIds;
  const shown = table.fields.filter((f) => !hidden.has(f.id));
  // A designer's fields are as stored; anyone else's are numbered from 0 in their order, so a gap tells nothing.
  const fields = design.allowed ? shown : shown.map((f, i) => (f.position === i ? f : { ...f, position: i }));
  const access: TableRights = {
    design: design.allowed, add: add.allowed, change: change.allowed, delete: remove.allowed, export: exporting.allowed,
    readOnly: fields.filter((f) => change.readOnlyFieldIds.has(f.id)).map((f) => f.id),
    ruled: view.recordFilter !== null,
  };
  const labelFieldId = table.labelFieldId !== null && hidden.has(table.labelFieldId) ? null : table.labelFieldId;
  return { ...table, labelFieldId, fields, access };
}

/** The table as this person may see it: without the fields hidden from them, `labelFieldId` null when that field is hidden, and `access`. A designer's is whole. */
export async function seenTable(ctx: AccessContext, table: TableDef): Promise<TableDef> {
  const seen = await seenOrNull(ctx, table);
  if (!seen) throw notFound();
  return seen;
}

/** The app's tables this person may view, each as `seenTable` gives it, by name. */
export async function seenTables(pool: Pool, ctx: AccessContext): Promise<TableDef[]> {
  const out: TableDef[] = [];
  for (const table of await listTables(pool, ctx.appId)) {
    const seen = await seenOrNull(ctx, table);
    if (seen) out.push(seen);
  }
  return out;
}
