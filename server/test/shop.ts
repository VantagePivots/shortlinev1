// Equipment / Work Orders fixture shared by the link, lookup and rollup store tests.
import type { Me, RecordDto, TableDef } from '@shortline/shared';
import type { Harness } from './harness.js';
import { authorize as allowAll, type AccessContext, type Authorize, type Decision } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import { RecordStore, type ListOptions } from '../src/records/store.js';

export interface Shop {
  h: Harness; ctx: AccessContext; store: RecordStore;
  equipment: TableDef; workOrders: TableDef;
  f: { name: string; serial: string; year: string; count: string; total: string; average: string; lastOpened: string;
       title: string; cost: string; opened: string; equipmentLink: string; serialLookup: string };
  reload(): Promise<void>;
}

export async function buildShop(make: () => Promise<Harness>, authorize: Authorize = allowAll): Promise<Shop> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const eq = await createTable(h.pool, ctx, 'Equipment');
  const wo = await createTable(h.pool, ctx, 'Work Orders');
  const add = async (tableId: string, input: object) =>
    (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;

  const name = await add(eq.id, { name: 'Name', type: 'text' });
  const serial = await add(eq.id, { name: 'Serial number', type: 'text' });
  const year = await add(eq.id, { name: 'Year', type: 'number' });
  const title = await add(wo.id, { name: 'Title', type: 'text' });
  const cost = await add(wo.id, { name: 'Cost', type: 'number' });
  const opened = await add(wo.id, { name: 'Opened', type: 'date' });
  const equipmentLink = await add(wo.id, { name: 'Equipment', type: 'link', config: { targetTableId: eq.id } });
  const serialLookup = await add(wo.id, { name: 'Serial number', type: 'lookup', config: { linkFieldId: equipmentLink, targetFieldId: serial } });
  const rollup = (fieldName: string, fn: string, targetFieldId: string | null) =>
    add(eq.id, { name: fieldName, type: 'rollup', config: { childTableId: wo.id, linkFieldId: equipmentLink, fn, targetFieldId } });
  const count = await rollup('Work orders', 'count', null);
  const total = await rollup('Total cost', 'sum', cost);
  const average = await rollup('Average cost', 'avg', cost);
  const lastOpened = await rollup('Last opened', 'max', opened);

  const shop: Shop = {
    h, ctx, store: new RecordStore(h.pool, authorize),
    equipment: (await getTable(h.pool, eq.id))!,
    workOrders: (await getTable(h.pool, wo.id))!,
    f: { name, serial, year, count, total, average, lastOpened, title, cost, opened, equipmentLink, serialLookup },
    async reload() {
      shop.equipment = (await getTable(h.pool, eq.id))!;
      shop.workOrders = (await getTable(h.pool, wo.id))!;
    },
  };
  return shop;
}

export async function seed(s: Shop): Promise<{ e1: RecordDto; e2: RecordDto; w1: RecordDto; w2: RecordDto }> {
  const { f } = s;
  const e1 = await s.store.create(s.ctx, s.equipment, { [f.name]: 'JD 8245R', [f.serial]: '1RW8245RCLD012345' });
  const e2 = await s.store.create(s.ctx, s.equipment, { [f.name]: 'Kubota M7', [f.serial]: 'KBM7-0042' });
  const w1 = await s.store.create(s.ctx, s.workOrders,
    { [f.title]: 'Hydraulic leak', [f.cost]: 1250.5, [f.opened]: '2026-03-01', [f.equipmentLink]: e1.id });
  const w2 = await s.store.create(s.ctx, s.workOrders,
    { [f.title]: 'Replace filter', [f.cost]: 300, [f.opened]: '2026-04-15', [f.equipmentLink]: e1.id });
  return { e1, e2, w1, w2 };
}

const open = (): Decision => ({ allowed: true, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null });

/** Allows everything, with the given overrides for each table id. */
export function byTable(rules: Record<string, Partial<Decision>>): Authorize {
  return async (_ctx, _action, tableId) => ({ ...open(), ...(tableId !== null && Object.hasOwn(rules, tableId) ? rules[tableId] : undefined) });
}

export function hide(fieldIds: string[]): Partial<Decision> {
  return { hiddenFieldIds: new Set(fieldIds) };
}

/** Follows nextCursor to the end; the record ids of each page. */
export async function pageAll(
  store: RecordStore, ctx: AccessContext, table: TableDef, opts: Omit<ListOptions, 'cursor'>,
): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const page = await store.list(ctx, table, { ...opts, ...(cursor ? { cursor } : {}) });
    pages.push(page.items.map((r) => r.id));
    if (page.nextCursor === null) return pages;
    cursor = page.nextCursor;
  }
  throw new Error('paging did not end');
}
