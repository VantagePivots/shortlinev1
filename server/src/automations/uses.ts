// What a field or table delete asks of an app's automations. Kept apart from the automations' service, which needs the
// schema service, so that the schema service can call this without the two importing each other (as reports/fields.ts
// is). Neither takes a lock of its own: a save that would make an automation name the field or the table holds that
// table's core.tables row first, which the delete already holds, so the automations read here are all there are.
import { automationsUseField, automationsUseTable } from '@shortline/shared/automations';
import type { PoolClient } from '../db.js';
import { AppError } from '../errors.js';

/**
 * Inside a field delete's transaction, once the field's table row and the field's row are held: refuses the delete,
 * naming the automations of the app that name the field, in the app's order.
 */
export async function automationsBlockingField(client: PoolClient, appId: string, fieldId: string): Promise<void> {
  const { rows } = await client.query<{ name: string }>(
    'select name from core.automations where app_id = $1 and $2::uuid = any(uses_fields) order by position, id', [appId, fieldId],
  );
  if (rows.length > 0) throw new AppError('conflict', automationsUseField(rows.map((r) => r.name)));
}

/**
 * Inside a table delete's transaction, once the table's row is held: refuses the delete, naming the automations of the
 * app that are tied to the table or write to it, in the app's order.
 */
export async function automationsBlockingTable(client: PoolClient, appId: string, tableId: string): Promise<void> {
  const { rows } = await client.query<{ name: string }>(
    'select name from core.automations where app_id = $1 and $2::uuid = any(uses_tables) order by position, id', [appId, tableId],
  );
  if (rows.length > 0) throw new AppError('conflict', automationsUseTable(rows.map((r) => r.name)));
}
