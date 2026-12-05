// Equipment / Work Orders / Loads / Deliveries fixture for the formula read tests.
import type { FieldDef, Me, RecordDto, TableDef } from '@shortline/shared';
import { authorize as allowAll, type AccessContext, type Authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness } from './harness.js';

export interface Yard {
  h: Harness; ctx: AccessContext; store: RecordStore;
  equipment: TableDef; workOrders: TableDef; loads: TableDef; deliveries: TableDef;
  f: { name: string; lastService: string; serviceDue: string; overdue: string; hours: string; rate: string; parts: string;
       machine: string; total: string; date: string; ticket: string; gross: string; tare: string; net: string; loadName: string;
       note: string; load: string };
  reload(): Promise<void>;
  formula(tableId: string, name: string, expression: string): Promise<FieldDef>;
}

export async function buildYard(make: () => Promise<Harness>, authorize: Authorize = allowAll): Promise<Yard> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Yard' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const eq = await createTable(h.pool, ctx, 'Equipment');
  const wo = await createTable(h.pool, ctx, 'Work Orders');
  const lo = await createTable(h.pool, ctx, 'Loads');
  const de = await createTable(h.pool, ctx, 'Deliveries');
  const add = async (tableId: string, input: object) =>
    (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const formula = (tableId: string, name: string, expression: string) =>
    add(tableId, { name, type: 'formula', config: { expression } });

  const name = await add(eq.id, { name: 'Name', type: 'text' });
  const lastService = await add(eq.id, { name: 'Last service', type: 'date' });
  const serviceDue = await formula(eq.id, 'Service due', '[Last service] + 180');
  const overdue = await formula(eq.id, 'Overdue', '[Service due] < today()');

  const hours = await add(wo.id, { name: 'Hours', type: 'number' });
  const rate = await add(wo.id, { name: 'Rate', type: 'number' });
  const parts = await add(wo.id, { name: 'Parts cost', type: 'number' });
  const machine = await add(wo.id, { name: 'Machine', type: 'link', config: { targetTableId: eq.id } });
  const total = await formula(wo.id, 'Total', '[Hours] * [Rate] + [Parts cost]');

  const date = await add(lo.id, { name: 'Date', type: 'date' });
  const ticket = await add(lo.id, { name: 'Ticket', type: 'text' });
  const gross = await add(lo.id, { name: 'Gross', type: 'number' });
  const tare = await add(lo.id, { name: 'Tare', type: 'number' });
  const net = await formula(lo.id, 'Net weight', '[Gross] - [Tare]');
  const loadName = await formula(lo.id, 'Name', 'text([Date]) & " " & [Ticket]');

  const note = await add(de.id, { name: 'Note', type: 'text' });
  const load = await add(de.id, { name: 'Load', type: 'link', config: { targetTableId: lo.id } });

  const yard: Yard = {
    h, ctx, store: new RecordStore(h.pool, authorize),
    equipment: (await getTable(h.pool, eq.id))!,
    workOrders: (await getTable(h.pool, wo.id))!,
    loads: (await getTable(h.pool, lo.id))!,
    deliveries: (await getTable(h.pool, de.id))!,
    f: { name, lastService, serviceDue, overdue, hours, rate, parts, machine, total, date, ticket, gross, tare, net, loadName, note, load },
    async reload() {
      yard.equipment = (await getTable(h.pool, eq.id))!;
      yard.workOrders = (await getTable(h.pool, wo.id))!;
      yard.loads = (await getTable(h.pool, lo.id))!;
      yard.deliveries = (await getTable(h.pool, de.id))!;
    },
    async formula(tableId, fieldName, expression) {
      const field = await addField(h.pool, ctx, tableId, { name: fieldName, type: 'formula', config: { expression } });
      await yard.reload();
      return field;
    },
  };
  return yard;
}

export async function seedYard(y: Yard): Promise<{
  jd: RecordDto; kubota: RecordDto; w1: RecordDto; w2: RecordDto; l1: RecordDto; l2: RecordDto; d1: RecordDto;
}> {
  const { f } = y;
  const jd = await y.store.create(y.ctx, y.equipment, { [f.name]: 'JD 8245R', [f.lastService]: '2020-01-01' });
  const kubota = await y.store.create(y.ctx, y.equipment, { [f.name]: 'Kubota M7', [f.lastService]: '2099-01-01' });
  const w1 = await y.store.create(y.ctx, y.workOrders, { [f.hours]: 2.5, [f.rate]: 80, [f.parts]: 120.75, [f.machine]: jd.id });
  const w2 = await y.store.create(y.ctx, y.workOrders, { [f.hours]: 1, [f.rate]: 80, [f.parts]: 0, [f.machine]: jd.id });
  const l1 = await y.store.create(y.ctx, y.loads, { [f.date]: '2026-10-01', [f.ticket]: 'T-100', [f.gross]: 80000, [f.tare]: 30000 });
  const l2 = await y.store.create(y.ctx, y.loads, { [f.date]: '2026-10-02', [f.ticket]: 'T-101', [f.gross]: 61000.5, [f.tare]: 20000 });
  const d1 = await y.store.create(y.ctx, y.deliveries, { [f.note]: 'First', [f.load]: l1.id });
  return { jd, kubota, w1, w2, l1, l2, d1 };
}
