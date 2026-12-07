// Equipment and Work Orders for the report tests: the shop foreman's example.
import type { ListParts, Me, RecordDto, ReportBody, SummaryParts, TableDef } from '@shortline/shared';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { authorize, type AccessContext, type Authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Pool, PoolClient } from '../src/db.js';
import type { MockInstance } from 'vitest';
import type { Harness } from './harness.js';

export interface Workshop {
  h: Harness; ctx: AccessContext; store: RecordStore; cookie: string; appId: string;
  equipment: TableDef; workOrders: TableDef;
  f: { name: string; make: string; title: string; machine: string; status: string; due: string; cost: string; done: string;
       doubled: string; machineMake: string };
  m: { jd: RecordDto; kubota: RecordDto; case: RecordDto };
  /** A work order; `values` keyed by the short names of `f`. */
  order(values: Partial<Record<keyof Workshop['f'], unknown>>): Promise<RecordDto>;
  reload(): Promise<void>;
}

/** The store's clock for these tests: 2026-12-08 at 20:30 UTC, which is 12:30 on 2026-12-08 in Los Angeles and 2026-12-09 in Auckland. */
export const NOW = new Date('2026-12-08T20:30:00Z');

/**
 * Every statement a report test sends through a workshop's pool is checked: each bound value is one the statement's
 * text refers to (`$1` to `$n`, every one of them, and no higher), since Postgres refuses a statement with a value it
 * cannot place. A statement that fails the check fails its test with the statement's text, even when the code under
 * test catches the error. `buildWorkshop` switches it on for its harness's pool; a test file that builds its store
 * another way calls `checkBoundValues(pool)` itself. What it wraps is put back after each test.
 */
const checked = new Map<Pool, Pool['query']>();
const unplaced: string[] = [];

/** The check `checkBoundValues` makes of one statement: throws, and fails the test, when a bound value has no place. */
export function checkStatement(text: unknown, values: unknown): void {
  if (typeof text !== 'string') return;
  const n = Array.isArray(values) ? values.length : 0;
  const used = new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  const fits = used.size === n && [...used].every((i) => i >= 1 && i <= n);
  if (!fits) {
    const problem = `a statement binds ${n} values but refers to $${[...used].sort((x, y) => x - y).join(', $')}:\n${text}`;
    unplaced.push(problem);
    throw new Error(problem);
  }
}

export function checkBoundValues(pool: Pool): void {
  if (checked.has(pool)) return;
  const original = pool.query;
  checked.set(pool, original);
  pool.query = function (this: Pool, ...args: unknown[]) {
    checkStatement(args[0], args[1]);
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as Pool['query'];
}

afterEach(() => {
  for (const [pool, original] of checked) pool.query = original;
  checked.clear();
  const found = unplaced.splice(0);
  if (found.length > 0) throw new Error(`Statements with bound values they do not use:\n${found.join('\n\n')}`);
});

export async function buildWorkshop(make: () => Promise<Harness>, opts: { authorize?: Authorize; now?: () => Date } = {}): Promise<Workshop> {
  const h = await make();
  checkBoundValues(h.pool);
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } });
  const appId = made.json().id as string;
  const ctx = await resolveAppContext(h.pool, me, appId);
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const eq = await createTable(h.pool, ctx, 'Equipment');
  const wo = await createTable(h.pool, ctx, 'Work Orders');
  const name = await add(eq.id, { name: 'Name', type: 'text' });
  const makeField = await add(eq.id, { name: 'Make', type: 'text' });
  const title = await add(wo.id, { name: 'Title', type: 'text' });
  const machine = await add(wo.id, { name: 'Equipment', type: 'link', config: { targetTableId: eq.id } });
  const status = await add(wo.id, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] });
  const due = await add(wo.id, { name: 'Due', type: 'date' });
  const cost = await add(wo.id, { name: 'Cost', type: 'number' });
  const done = await add(wo.id, { name: 'Done', type: 'checkbox' });
  const doubled = await add(wo.id, { name: 'Doubled', type: 'formula', config: { expression: '[Cost] * 2' } });
  const machineMake = await add(wo.id, { name: 'Make', type: 'lookup', config: { linkFieldId: machine, targetFieldId: makeField } });
  const store = new RecordStore(h.pool, opts.authorize ?? authorize, { now: opts.now ?? (() => NOW) });
  const equipment = (await getTable(h.pool, eq.id))!;
  const f = { name, make: makeField, title, machine, status, due, cost, done, doubled, machineMake };
  const w: Workshop = {
    h, ctx, store, cookie: owner.cookie, appId, equipment, workOrders: (await getTable(h.pool, wo.id))!, f,
    m: {
      jd: await store.create(ctx, equipment, { [name]: 'JD 8245R', [makeField]: 'Deere' }),
      kubota: await store.create(ctx, equipment, { [name]: 'Kubota M7', [makeField]: 'Kubota' }),
      case: await store.create(ctx, equipment, { [name]: 'Case 340', [makeField]: 'Case' }),
    },
    order(values) {
      return store.create(ctx, w.workOrders, Object.fromEntries(Object.entries(values).map(([k, v]) => [f[k as keyof typeof f], v])));
    },
    async reload() {
      w.equipment = (await getTable(h.pool, eq.id))!;
      w.workOrders = (await getTable(h.pool, wo.id))!;
    },
  };
  return w;
}

/** A list report body: every part but the filter and columns empty unless given. */
export const list = (parts: Partial<ReportBody & ListParts>): ReportBody & ListParts =>
  ({ kind: 'list', filter: { match: 'all', conditions: [] }, columns: [], sort: [], groupBy: null, totals: [], ...parts });
export const summary = (parts: Partial<ReportBody & SummaryParts>): ReportBody & SummaryParts =>
  ({ kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [], values: [], ...parts });

/** Writes `n` work orders straight into the table with one statement, for the tests that need many. */
export async function plant(w: Workshop, n: number, row: (i: number) => { machine: string | null; status: string | null; due: string | null; cost: string | null }): Promise<void> {
  const rows = Array.from({ length: n }, (_, i) => row(i));
  const col = (id: string) => quoteIdent(columnName(id));
  await w.h.pool.query(
    `insert into ${qualified(w.ctx.accountId, w.workOrders.id)} (created_by, updated_by, ${col(w.f.title)}, ${col(w.f.machine)}, ${col(w.f.status)}, ${col(w.f.due)}, ${col(w.f.cost)})
     select $1, $1, 'WO ' || u.i, u.machine, u.status, u.due, u.cost
       from unnest($2::int[], $3::bigint[], $4::text[], $5::date[], $6::numeric[]) as u(i, machine, status, due, cost)`,
    [w.ctx.userId, rows.map((_, i) => i + 1), rows.map((r) => r.machine), rows.map((r) => r.status), rows.map((r) => r.due), rows.map((r) => r.cost)]);
}

/**
 * Watches every connection the pool hands out through `connect()`: each statement sent on one is recorded, and `before`
 * may act on a statement (or refuse it) before it is sent. `release` records what each connection was given back with.
 * `restore` puts back what it replaced.
 */
export function watchConnections(w: { h: { pool: Pool } }, before: (sql: string) => Promise<void> = async () => undefined) {
  const connect = w.h.pool.connect.bind(w.h.pool) as (...args: unknown[]) => Promise<PoolClient>;
  const sent: string[] = [];
  const released: unknown[] = [];
  const spies = new Map<PoolClient, MockInstance>();
  const spy = vi.spyOn(w.h.pool, 'connect').mockImplementation((async (...args: unknown[]) => {
    if (args.length > 0) return connect(...args);
    const client = await connect();
    // A connection given out again is watched already: spying on it twice would make it call itself.
    if (!spies.has(client)) {
      const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
      spies.set(client, vi.spyOn(client, 'query').mockImplementation((async (...a: unknown[]) => {
        sent.push(String(a[0]));
        await before(String(a[0]));
        return query(...a);
      }) as never));
    }
    // The pool gives each checkout a release of its own, so this one is not put back.
    const release = client.release.bind(client);
    client.release = (err?: Error | boolean) => {
      released.push(err);
      release(err);
    };
    return client;
  }) as never);
  return {
    sent, released,
    restore() {
      spy.mockRestore();
      for (const s of spies.values()) s.mockRestore();
    },
  };
}
