// A fresh table per call with one record, for reading what formulas work out to over given values.
import type { CellValue, Me } from '@shortline/shared';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness } from './harness.js';

export interface CalcRecord { num?: unknown; other?: unknown; txt?: unknown; day?: unknown; later?: unknown; flag?: unknown; pick?: unknown }

export interface Calc {
  h: Harness; ctx: AccessContext; store: RecordStore;
  values(expressions: string[], record: CalcRecord): Promise<Record<string, CellValue | 'unreadable'>>;
}

export async function buildCalc(make: () => Promise<Harness>): Promise<Calc> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Calc' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const store = new RecordStore(h.pool, authorize);
  let tableCount = 0;

  return {
    h, ctx, store,
    async values(expressions, record) {
      const table = await createTable(h.pool, ctx, `Calc ${++tableCount}`);
      const add = async (input: object) => (await addField(h.pool, ctx, table.id, input as Parameters<typeof addField>[3])).id;
      const ids: Record<keyof CalcRecord, string> = {
        num: await add({ name: 'Num', type: 'number' }),
        other: await add({ name: 'Other', type: 'number' }),
        txt: await add({ name: 'Txt', type: 'text' }),
        day: await add({ name: 'Day', type: 'date' }),
        later: await add({ name: 'Later', type: 'date' }),
        flag: await add({ name: 'Flag', type: 'checkbox' }),
        pick: await add({ name: 'Pick', type: 'choice', options: ['A', 'B'] }),
      };
      const formulas: string[] = [];
      for (const [i, expression] of expressions.entries()) {
        try {
          formulas.push(await add({ name: `E${i}`, type: 'formula', config: { expression } }));
        } catch (err) {
          throw new Error(`${expression}: ${JSON.stringify((err as { fields?: unknown }).fields ?? String(err))}`);
        }
      }
      const input: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) input[ids[key as keyof CalcRecord]] = value;
      const loaded = (await getTable(h.pool, table.id))!;
      const created = await store.create(ctx, loaded, input);
      const read = (await store.get(ctx, loaded, created.id)).values;
      const out: Record<string, CellValue | 'unreadable'> = {};
      expressions.forEach((expression, i) => {
        const id = formulas[i]!;
        out[expression] = Object.hasOwn(read, id) ? read[id] ?? null : 'unreadable';
      });
      return out;
    },
  };
}
