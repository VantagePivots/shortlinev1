// What a field delete does to its table's reports. Kept apart from the report service, which needs the schema service,
// so that the schema service can call this without the two importing each other (as forms/lacking.ts is).
import type { ReportBody } from '@shortline/shared';
import { reportFieldUses, reportsUseField } from '@shortline/shared/reports';
import type { PoolClient } from '../db.js';
import { AppError } from '../errors.js';

interface Row { id: string; name: string; position: number; definition: ReportBody }

/** The table's order: position, then id (as Postgres orders uuids, which lower-case text compares the same way). */
const byPosition = (a: Row, b: Row): number => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Whether the report stops the field's delete: it filters, sorts, groups or totals by the field, or it is a list that
 * shows only that field, which without it would be a list of nothing (never stored: a report is always one
 * `checkReport` would accept).
 */
const blocks = (body: ReportBody, fieldId: string): boolean =>
  reportFieldUses(body).uses.has(fieldId) || (body.kind === 'list' && body.columns.length === 1 && body.columns[0] === fieldId);

/**
 * Inside a field delete's transaction, once the field's table row and then the field's row are held (`lockField`)
 * and the fields that depend on it have been checked: takes every report row of the table in id order (the design
 * lock order) and refuses the delete, naming the reports in the table's order, when any of them filters, sorts,
 * groups or totals by the field, or is a list that shows nothing else. Otherwise each list that shows the field
 * among others, without using it, is written back without it, its version raised by one, so a designer open on the
 * old definition is told someone else saved it. Only the field's own table's reports are read: a report names no
 * other table's fields.
 */
export async function reportsWithoutField(client: PoolClient, tableId: string, fieldId: string): Promise<void> {
  const { rows } = await client.query<Row>(
    'select id, name, position, definition from core.reports where table_id = $1 order by id for update', [tableId],
  );
  const using = rows.filter((r) => blocks(r.definition, fieldId)).sort(byPosition);
  if (using.length > 0) throw new AppError('conflict', reportsUseField(using.map((r) => r.name)));
  for (const r of rows) {
    const body = r.definition;
    if (body.kind !== 'list' || !reportFieldUses(body).shows.has(fieldId)) continue;
    const definition: ReportBody = { ...body, columns: body.columns.filter((id) => id !== fieldId) };
    await client.query(
      'update core.reports set definition = $2::jsonb, version = version + 1, updated_at = now() where id = $1',
      [r.id, JSON.stringify(definition)],
    );
  }
}
