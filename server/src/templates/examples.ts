// The example records an app made from a template came with: how many are still there for a person to see, and their
// removal in one step. Records are read and deleted only through the record store; the marks in core.example_records
// are what tells an example from a record a person made, and are deleted in statements of their own, holding no design
// row (the lock order in schema/service.ts).
import type { TableDef } from '@shortline/shared';
import type { ExamplesRemoved, ExamplesState } from '@shortline/shared/templates';
import { authorize, type AccessContext } from '../access/authorize.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { plainly, type PlainWords } from '../forms/service.js';
import { appChanging } from '../lib/common.js';
import type { RecordStore } from '../records/store.js';
import { getTables } from '../schema/load.js';
import { requireDesign } from '../schema/service.js';

const WORDS: PlainWords = { source: 'templates', refused: appChanging };

/** The version every record is made at; every save raises it. An example still at it was never changed. */
const AS_MADE = 1;

/** The app's marked example records, by table in id order, each table's ids in order, with those tables' definitions. */
async function marked(pool: Pool, appId: string): Promise<{ ids: Map<string, string[]>; tables: Map<string, TableDef> }> {
  const { rows } = await pool.query<{ table_id: string; id: string }>(
    `select e.table_id, e.record_id::text as id from core.example_records e join core.tables t on t.id = e.table_id
     where t.app_id = $1 order by e.table_id, e.record_id`, [appId]);
  const ids = new Map<string, string[]>();
  for (const r of rows) ids.set(r.table_id, [...(ids.get(r.table_id) ?? []), r.id]);
  return { ids, tables: ids.size === 0 ? new Map() : await getTables(pool, [...ids.keys()]) };
}

/** How many of the app's marked example records are still there for this person to see. Needs view of the app. */
export async function examplesState(pool: Pool, store: RecordStore, ctx: AccessContext): Promise<ExamplesState> {
  return plainly(store.log, 'read', async () => {
    if (!(await authorize(ctx, 'view', null)).allowed) throw new AppError('forbidden', "You don't have access to this app");
    const { ids, tables } = await marked(pool, ctx.appId);
    let count = 0;
    for (const [tableId, wanted] of ids) {
      const table = tables.get(tableId);
      if (!table) continue;
      // A table this person may not view counts none, so its examples are not told of; a record rule's hidden ones are left out.
      try {
        count += (await store.getMany(ctx, table, wanted, { files: false })).length;
      } catch (err) {
        if (err instanceof AppError && (err.code === 'forbidden' || err.code === 'not_found')) continue;
        throw err;
      }
    }
    return { count };
  }, WORDS);
}

/**
 * The tables in the order their records are deleted: a table before the tables its own link fields point at, so a
 * work order goes before the machine it links to. Among the tables free to go, and when the rest link in a circle, the
 * first in id order goes first. A link of a table to itself does not hold it back.
 */
export function deleteOrder(tables: readonly TableDef[]): TableDef[] {
  const pointsAt = (t: TableDef): string[] => t.fields.flatMap((f) =>
    (f.config?.kind === 'link' && f.config.targetTableId !== t.id ? [f.config.targetTableId] : []));
  const left = [...tables].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const order: TableDef[] = [];
  while (left.length > 0) {
    const linkedTo = new Set(left.flatMap(pointsAt));
    const free = left.findIndex((t) => !linkedTo.has(t.id));
    order.push(...left.splice(free === -1 ? 0 : free, 1));
  }
  return order;
}

/**
 * Deletes the app's example records that were never changed. Needs design of the app, and `delete` on each table
 * through the store. Each record is deleted on its own, as a person deleting them one by one would: a removal cut short
 * has removed some, and pressing again removes the rest. Records still linked to after a pass are tried again until a
 * pass settles none of them (deleted, changed, or found gone because another removal took them). Every example the
 * removal keeps, changed or linked to, is the person's own from then on: all the marks it went over are deleted by one
 * statement at its end, so the app has no examples left and the answer still says how many were kept and why.
 */
export async function removeExamples(pool: Pool, store: RecordStore, ctx: AccessContext): Promise<ExamplesRemoved> {
  return plainly(store.log, 'write', async () => {
    await requireDesign(ctx, null);
    const { ids, tables } = await marked(pool, ctx.appId);
    let waiting = deleteOrder([...tables.values()]).flatMap((table) => (ids.get(table.id) ?? []).map((id) => ({ table, id })));
    let removed = 0;
    let changed = 0;
    const examples = waiting;
    for (;;) {
      const linked: typeof waiting = [];
      let deleted = 0;
      for (const example of waiting) {
        const outcome = await store.deleteUnchanged(ctx, example.table, example.id, AS_MADE);
        if (outcome === 'linked') {
          linked.push(example);
          continue;
        }
        if (outcome === 'deleted') deleted += 1;
        if (outcome === 'changed') changed += 1;
      }
      removed += deleted;
      // Another removal at work may have taken some meanwhile (found gone): what they linked to is tried again too.
      const settled = waiting.length - linked.length;
      waiting = linked;
      if (settled === 0 || linked.length === 0) break;
    }
    if (examples.length > 0) {
      await pool.query(
        `delete from core.example_records e using unnest($1::uuid[], $2::bigint[]) as u(table_id, record_id)
          where e.table_id = u.table_id and e.record_id = u.record_id`,
        [examples.map((e) => e.table.id), examples.map((e) => e.id)]);
    }
    return { removed, changed, linked: waiting.length };
  }, WORDS);
}
