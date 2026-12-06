// Which of a table's forms lack a field. Kept apart from the form service, which needs the schema service, so that the
// schema service can ask this without the two importing each other.
import type { Queryable } from '../schema/load.js';

/**
 * The names of the table's forms with no entry for the field (every form of the table when `fieldId` is null), by
 * position, then id. A hidden entry with a default counts as an entry. A plain query on the caller's own client: it
 * takes no locks, so the caller holds the table's row first, which is what keeps a form change from slipping past.
 */
export async function formsLacking(q: Queryable, tableId: string, fieldId: string | null): Promise<string[]> {
  const { rows } = await q.query<{ name: string }>(
    `select f.name from core.forms f
      where f.table_id = $1
        and ($2::uuid is null or not exists (select 1 from core.form_fields ff where ff.form_id = f.id and ff.field_id = $2::uuid))
      order by f.position, f.id`,
    [tableId, fieldId],
  );
  return rows.map((r) => r.name);
}
