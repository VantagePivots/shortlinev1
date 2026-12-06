import type { FileCounts } from '@shortline/shared';
import type { Queryable } from '../schema/load.js';

/** How many files are attached to the table's records, in all and by field: one statement, bound by account and table. Pending files are not counted. */
export async function fileCounts(q: Queryable, accountId: string, tableId: string): Promise<FileCounts> {
  const { rows } = await q.query<{ field_id: string; n: number }>(
    `select field_id, count(*)::int as n from core.files
     where account_id = $1 and table_id = $2 and record_id is not null group by field_id`, [accountId, tableId],
  );
  const byField: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byField[r.field_id] = r.n;
    total += r.n;
  }
  return { total, byField };
}
