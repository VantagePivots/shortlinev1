// The numbers records are given by an Automatic number field. A record's numbers are taken in the transaction that
// makes the record, under a lock on each field's counter row, so two records are never given one number and a record
// that is not made (its transaction rolls back) leaves its number to the next. A number once given is never given again:
// the counter only moves forward, and a deleted record's number is not taken back.
import type { TableDef } from '@tabulary/shared';
import { AUTONUMBER_LIMITS, checkAutoNumberSettings, formatAutoNumber } from '@tabulary/shared/autonumber';
import type { Queryable } from '../schema/load.js';
import { AppError } from '../errors.js';

/** The number of each Automatic number field for each of `count` new records, by field id; empty when the table has none. */
export type GivenNumbers = Map<string, string[]>;

export const NUMBERS_RUN_OUT = 'This field has no numbers left to give';

/**
 * Takes the next `count` numbers of each of the table's Automatic number fields, in field id order (so two writers
 * that take several never wait on each other in a circle), and moves each counter past them. Must be called inside
 * the transaction that inserts the records. The prefix and digits are read as they are now, in the same statement, so a
 * change of them made just before applies to this record. A field dropped since the caller read the table has no
 * counter and is left out.
 */
export async function giveNumbers(q: Queryable, table: TableDef, count: number): Promise<GivenNumbers> {
  const given: GivenNumbers = new Map();
  const ids = table.fields.filter((f) => f.type === 'autonumber').map((f) => f.id).sort();
  if (ids.length === 0 || count < 1) return given;
  const { rows } = await q.query<{ field_id: string; next: string; config: { prefix?: unknown; digits?: unknown } | null }>(
    `select c.field_id, c.next::text as next, f.config
       from core.field_counters c join core.fields f on f.id = c.field_id
      where c.field_id = any($1::uuid[]) order by c.field_id for update of c`, [ids]);
  const moved: { id: string; next: string }[] = [];
  for (const row of rows) {
    const first = BigInt(row.next);
    if (first + BigInt(count) - 1n > BigInt(AUTONUMBER_LIMITS.maxNext)) throw new AppError('invalid', NUMBERS_RUN_OUT);
    const checked = checkAutoNumberSettings({ prefix: row.config?.prefix, digits: row.config?.digits });
    const { prefix, digits } = checked.ok ? checked.settings : { prefix: '', digits: AUTONUMBER_LIMITS.defaultDigits };
    given.set(row.field_id, Array.from({ length: count }, (_, i) => formatAutoNumber(prefix, digits, Number(first) + i)));
    moved.push({ id: row.field_id, next: String(first + BigInt(count)) });
  }
  if (moved.length > 0) {
    await q.query(
      `update core.field_counters c set next = u.next from unnest($1::uuid[], $2::bigint[]) as u(id, next) where c.field_id = u.id`,
      [moved.map((m) => m.id), moved.map((m) => m.next)]);
  }
  return given;
}
