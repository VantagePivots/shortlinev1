// The fields whose settings name a table or a field, so a delete that would leave them pointing at nothing can be
// refused. Settings hold ids in lowercase text; the id asked about is normalised the same way before comparing.
import { formulaRefs, readFormulaConfig } from '@shortline/shared/formula';
import type { Queryable } from './load.js';

/** Each dependent as '<Table name>.<Field name>', ordered by table name, table id, field position. */
async function described(q: Queryable, where: string, id: string): Promise<string[]> {
  const { rows } = await q.query<{ entry: string }>(
    `select t.name || '.' || f.name as entry
     from core.fields f join core.tables t on t.id = f.table_id
     where ${where}
     order by lower(t.name), t.id, f.position, f.id`, [id],
  );
  return rows.map((r) => r.entry);
}

/** Fields on other tables that link to, look up from or roll up this table or one of its fields. */
export function dependentsOfTable(q: Queryable, tableId: string): Promise<string[]> {
  return described(q, `f.table_id <> $1::uuid and (
      f.config->>'targetTableId' = $1::uuid::text
      or f.config->>'childTableId' = $1::uuid::text
      or f.config->>'linkFieldId' in (select id::text from core.fields where table_id = $1::uuid)
      or f.config->>'targetFieldId' in (select id::text from core.fields where table_id = $1::uuid))`, tableId);
}

/**
 * Fields on any table that look up or roll up through this field or from it, and formulas of the same table whose
 * stored tree uses it. The tree is read through the shared reader; one that fails the shape check uses nothing.
 */
export async function dependentsOfField(q: Queryable, fieldId: string): Promise<string[]> {
  const { rows } = await q.query<{ entry: string; type: string; config: unknown }>(
    `select t.name || '.' || f.name as entry, f.type, f.config
     from core.fields f join core.tables t on t.id = f.table_id
     where f.config->>'linkFieldId' = $1::uuid::text or f.config->>'targetFieldId' = $1::uuid::text
        or (f.type = 'formula' and f.id <> $1::uuid
            and f.table_id = (select table_id from core.fields where id = $1::uuid))
     order by lower(t.name), t.id, f.position, f.id`, [fieldId],
  );
  const id = fieldId.toLowerCase();
  const uses = (config: unknown) => {
    const stored = readFormulaConfig(config);
    return stored !== null && formulaRefs(stored.ast).includes(id);
  };
  const entries = rows.filter((r) => r.type !== 'formula' || uses(r.config)).map((r) => r.entry);
  return [...new Set(entries)];
}
