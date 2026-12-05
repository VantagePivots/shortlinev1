import type { FieldDef, TableDef } from '@shortline/shared';
import type { Pool, PoolClient } from '../db.js';
import { fieldColumns, isUuid, toFieldDef, type FieldRow } from '../lib/common.js';

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type Queryable = Pool | PoolClient;

interface TableRow { id: string; app_id: string; name: string; label_field_id: string | null }

const TABLE_COLUMNS = 'id, app_id, name, label_field_id';

/** Loads a table with its fields ordered by position. Null for a malformed or unknown id. */
export async function getTable(pool: Queryable, tableId: string): Promise<TableDef | null> {
  if (!isUuid(tableId)) return null;
  const t = await pool.query<TableRow>(`select ${TABLE_COLUMNS} from core.tables where id = $1`, [tableId]);
  const row = t.rows[0];
  if (!row) return null;
  const f = await pool.query<FieldRow>(
    `select ${fieldColumns()} from core.fields where table_id = $1 order by position, id`,
    [tableId],
  );
  const fields: FieldDef[] = f.rows.map(toFieldDef);
  return { id: row.id, appId: row.app_id, name: row.name, labelFieldId: row.label_field_id, fields };
}

/** Loads several tables with their fields: one query for the tables, one for the fields. Malformed or unknown ids are left out. */
export async function getTables(q: Queryable, ids: string[]): Promise<Map<string, TableDef>> {
  const valid = [...new Set(ids.filter(isUuid))];
  const out = new Map<string, TableDef>();
  if (valid.length === 0) return out;
  const t = await q.query<TableRow>(`select ${TABLE_COLUMNS} from core.tables where id = any($1::uuid[])`, [valid]);
  const f = await q.query<FieldRow>(
    `select ${fieldColumns()} from core.fields where table_id = any($1::uuid[]) order by position, id`, [valid],
  );
  for (const r of t.rows) out.set(r.id, { id: r.id, appId: r.app_id, name: r.name, labelFieldId: r.label_field_id, fields: [] });
  for (const r of f.rows) out.get(r.table_id)?.fields.push(toFieldDef(r));
  return out;
}
