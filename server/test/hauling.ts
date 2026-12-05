// Farm Units / Trucks / Loads fixture for the form tests.
import type { FormFieldInput, FormInput, Me, RecordDto, TableDef } from '@shortline/shared';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness } from './harness.js';

export interface Hauling {
  h: Harness; ctx: AccessContext; store: RecordStore; cookie: string;
  units: TableDef; trucks: TableDef; loads: TableDef;
  f: { unitName: string; truckName: string; ticket: string; date: string; unit: string; truck: string; gross: string;
       tare: string; net: string; notes: string };
  r: { north: RecordDto; south: RecordDto; truck1: RecordDto; truck2: RecordDto };
  reload(): Promise<void>;
}

export const entry = (fieldId: string, extra: Partial<FormFieldInput> = {}): FormFieldInput =>
  ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

export async function buildHauling(make: () => Promise<Harness>): Promise<Hauling> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Hauling' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const fu = await createTable(h.pool, ctx, 'Farm Units');
  const tr = await createTable(h.pool, ctx, 'Trucks');
  const lo = await createTable(h.pool, ctx, 'Loads');
  const unitName = await add(fu.id, { name: 'Name', type: 'text', required: true });
  const truckName = await add(tr.id, { name: 'Name', type: 'text', required: true });
  const ticket = await add(lo.id, { name: 'Ticket', type: 'text' });
  const date = await add(lo.id, { name: 'Date', type: 'date' });
  const unit = await add(lo.id, { name: 'Farm unit', type: 'link', required: true, config: { targetTableId: fu.id } });
  const truck = await add(lo.id, { name: 'Truck', type: 'link', required: true, config: { targetTableId: tr.id } });
  const gross = await add(lo.id, { name: 'Gross', type: 'number' });
  const tare = await add(lo.id, { name: 'Tare', type: 'number' });
  const net = await add(lo.id, { name: 'Net weight', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  const notes = await add(lo.id, { name: 'Notes', type: 'text' });
  const store = new RecordStore(h.pool, authorize);
  const units = (await getTable(h.pool, fu.id))!;
  const trucks = (await getTable(h.pool, tr.id))!;
  const s: Hauling = {
    h, ctx, store, cookie: owner.cookie, units, trucks, loads: (await getTable(h.pool, lo.id))!,
    f: { unitName, truckName, ticket, date, unit, truck, gross, tare, net, notes },
    r: {
      north: await store.create(ctx, units, { [unitName]: 'North 40' }),
      south: await store.create(ctx, units, { [unitName]: 'South 80' }),
      truck1: await store.create(ctx, trucks, { [truckName]: 'Truck 1' }),
      truck2: await store.create(ctx, trucks, { [truckName]: 'Truck 2' }),
    },
    async reload() {
      s.units = (await getTable(h.pool, fu.id))!;
      s.trucks = (await getTable(h.pool, tr.id))!;
      s.loads = (await getTable(h.pool, lo.id))!;
    },
  };
  return s;
}

export function loadEntry(s: Hauling, name = 'Load entry'): FormInput {
  const { f } = s;
  return { name, fields: [entry(f.unit, { keep: true }), entry(f.truck, { keep: true }), entry(f.ticket), entry(f.gross, { required: true }),
    entry(f.tare), entry(f.net), entry(f.date, { hidden: true, default: 'today' })] };
}
