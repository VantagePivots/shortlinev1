import type { AutoNumberConfig, FieldDef, TableDef } from '@tabulary/shared';
import { readAutoNumberConfig } from '@tabulary/shared/autonumber';
import { printFormula, readFormulaConfig } from '@tabulary/shared/formula';
import type { Db as Queryable } from '../db.js';
import { fieldColumns, isUuid, toFieldDef, type FieldRow } from '../lib/common.js';

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type { Db as Queryable } from '../db.js';

interface TableRow { id: string; app_id: string; name: string; label_field_id: string | null }

/**
 * The table with each formula's text rebuilt from its stored tree and the fields' current names. A formula whose stored
 * settings fail the shape check gets no settings, so one damaged field never stops the table loading.
 */
export function withFormulaText(table: TableDef): TableDef {
  if (!table.fields.some((f) => f.type === 'formula')) return table;
  const names = new Map(table.fields.map((f) => [f.id, f.name]));
  const fields = table.fields.map((f): FieldDef => {
    if (f.type !== 'formula') return f;
    const stored = readFormulaConfig(f.config);
    if (!stored) return { ...f, config: null };
    return { ...f, config: { ...stored, expression: printFormula(stored.ast, (id) => names.get(id) ?? null) } };
  });
  return { ...table, fields };
}

/**
 * The table with each Automatic number's counter read into its settings: `next` is the number the next record gets. A
 * field whose settings fail the check gets none, as a damaged formula does. Nothing is read when there is no such field.
 */
export async function withCounters(q: Queryable, tables: readonly TableDef[]): Promise<Map<string, TableDef>> {
  const ids = tables.flatMap((t) => t.fields.filter((f) => f.type === 'autonumber').map((f) => f.id));
  if (ids.length === 0) return new Map(tables.map((t) => [t.id, t]));
  const { rows } = await q.query<{ field_id: string; next: string }>(
    'select field_id, next::text as next from core.field_counters where field_id = any($1::uuid[])', [ids]);
  const next = new Map(rows.map((r) => [r.field_id, Number(r.next)]));
  return new Map(tables.map((t) => [t.id, {
    ...t,
    fields: t.fields.map((f): FieldDef => {
      if (f.type !== 'autonumber') return f;
      const config = readAutoNumberConfig({ type: f.type, config: f.config && { ...f.config, next: next.get(f.id) ?? 1 } as AutoNumberConfig });
      return { ...f, config };
    }),
  }]));
}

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
  const table = withFormulaText({ id: row.id, appId: row.app_id, name: row.name, labelFieldId: row.label_field_id, fields });
  return (await withCounters(pool, [table])).get(table.id)!;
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
  for (const [id, table] of out) out.set(id, withFormulaText(table));
  return withCounters(q, [...out.values()]);
}
