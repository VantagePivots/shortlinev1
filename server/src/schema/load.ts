import type { FieldDef, FieldType, TableDef } from '@shortline/shared';
import type { Pool, PoolClient } from '../db.js';

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type Queryable = Pool | PoolClient;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True only for canonical uuid text, so it is safe to bind as a uuid parameter. */
export function isUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID_RE.test(id);
}

interface TableRow { id: string; app_id: string; name: string }
interface FieldRow {
  id: string; table_id: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null;
}

/** Loads a table with its fields ordered by position. Null for a malformed or unknown id. */
export async function getTable(pool: Queryable, tableId: string): Promise<TableDef | null> {
  if (!isUuid(tableId)) return null;
  const t = await pool.query<TableRow>('select id, app_id, name from core.tables where id = $1', [tableId]);
  const row = t.rows[0];
  if (!row) return null;
  const f = await pool.query<FieldRow>(
    'select id, table_id, name, type, required, position, options from core.fields where table_id = $1 order by position, id',
    [tableId],
  );
  const fields: FieldDef[] = f.rows.map((r) => ({
    id: r.id, tableId: r.table_id, name: r.name, type: r.type,
    required: r.required, position: r.position, options: r.options ?? null,
  }));
  return { id: row.id, appId: row.app_id, name: row.name, fields };
}
