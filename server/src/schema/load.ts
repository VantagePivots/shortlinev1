import type { FieldDef, TableDef } from '@shortline/shared';
import type { Pool, PoolClient } from '../db.js';
import { fieldColumns, isUuid, toFieldDef, type FieldRow } from '../lib/common.js';

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type Queryable = Pool | PoolClient;

interface TableRow { id: string; app_id: string; name: string }

/** Loads a table with its fields ordered by position. Null for a malformed or unknown id. */
export async function getTable(pool: Queryable, tableId: string): Promise<TableDef | null> {
  if (!isUuid(tableId)) return null;
  const t = await pool.query<TableRow>('select id, app_id, name from core.tables where id = $1', [tableId]);
  const row = t.rows[0];
  if (!row) return null;
  const f = await pool.query<FieldRow>(
    `select ${fieldColumns()} from core.fields where table_id = $1 order by position, id`,
    [tableId],
  );
  const fields: FieldDef[] = f.rows.map(toFieldDef);
  return { id: row.id, appId: row.app_id, name: row.name, fields };
}
