// What a person is told of a table and of a report: the one place a table definition or a report's is cut to its
// reader. Every route that answers a table (alone, in the app's list, with a form or a report) answers what this gives,
// so a field a role hides is named nowhere; and a report is answered, listed, run or exported only when `mayRun` says
// so, since a report that leans on a hidden field cannot be told of without telling of the field.
import type { ReportBody, TableDef, TableRights } from '@shortline/shared';
import { reportFieldUses } from '@shortline/shared/reports';
import type { Pool } from '../db.js';
import { notFound } from '../lib/common.js';
import { labelField } from '../records/readPlan.js';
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
    design: design.allowed && !ctx.paused, add: add.allowed && !ctx.paused, change: change.allowed && !ctx.paused,
    delete: remove.allowed && !ctx.paused, export: exporting.allowed,
    readOnly: fields.filter((f) => change.readOnlyFieldIds.has(f.id)).map((f) => f.id),
    ruled: view.recordFilter !== null,
  };
  const labelFieldId = table.labelFieldId !== null && hidden.has(table.labelFieldId) ? null : table.labelFieldId;
  const named = labelField(table);
  const nameFieldId = named === null || hidden.has(named.id) ? null : named.id;
  return { ...table, labelFieldId, fields, access, nameFieldId };
}

/**
 * The table as this person may see it: without the fields hidden from them, `labelFieldId` null when that field is
 * hidden, `access`, and `nameFieldId`, the field their records are named by (`labelField`), null when it is hidden from
 * them. A designer's is whole.
 */
export async function seenTable(ctx: AccessContext, table: TableDef): Promise<TableDef> {
  const seen = await seenOrNull(ctx, table);
  if (!seen) throw notFound();
  return seen;
}

/**
 * The app's tables this person may view, each as `seenTable` gives it, by name. A role holder's are those their
 * context was worked out from, so what is hidden and what is answered come from one read.
 */
export async function seenTables(pool: Pool, ctx: AccessContext): Promise<TableDef[]> {
  const out: TableDef[] = [];
  for (const table of ctx.member?.appTables ?? await listTables(pool, ctx.appId)) {
    const seen = await seenOrNull(ctx, table);
    if (seen) out.push(seen);
  }
  return out;
}

/** A list's shown fields, or null for a summary (or a stored list whose columns cannot be read). */
export const columnsOf = (body: ReportBody): readonly string[] | null =>
  body.kind === 'list' && Array.isArray(body.columns) ? body.columns : null;

/** Whether this person may run the report: its table is theirs to view, nothing it filters, sorts, groups or totals by is hidden from them, and a list still shows a field. */
export async function mayRun(ctx: AccessContext, tableId: string, body: ReportBody): Promise<boolean> {
  const view = await authorize(ctx, 'view', tableId);
  if (!view.allowed) return false;
  const hidden = view.hiddenFieldIds;
  // Nothing hidden: the report is the designer's to run as it stands, even one that no longer fits its table.
  if (hidden.size === 0) return true;
  // The chart draws one of the summary's values or the count, so it names no field of its own.
  for (const id of reportFieldUses(body).uses) if (hidden.has(id)) return false;
  const columns = columnsOf(body);
  return columns === null || columns.some((id) => !hidden.has(id));
}

/** A list's `columns` without the fields hidden from this person; anything else as it is. */
export async function seenReport<T extends ReportBody>(ctx: AccessContext, tableId: string, body: T): Promise<T> {
  const columns = columnsOf(body);
  if (columns === null) return body;
  const hidden = (await authorize(ctx, 'view', tableId)).hiddenFieldIds;
  if (!columns.some((id) => hidden.has(id))) return body;
  return { ...body, columns: columns.filter((id) => !hidden.has(id)) };
}
