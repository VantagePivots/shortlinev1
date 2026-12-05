// The fields whose settings name a table or a field, so a delete that would leave them pointing at nothing can be
// refused. Settings hold ids in lowercase text; the id asked about is normalised the same way before comparing.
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

/** Fields on any table that look up or roll up through this field or from it. */
export function dependentsOfField(q: Queryable, fieldId: string): Promise<string[]> {
  return described(q, `(f.config->>'linkFieldId' = $1::uuid::text or f.config->>'targetFieldId' = $1::uuid::text)`, fieldId);
}
