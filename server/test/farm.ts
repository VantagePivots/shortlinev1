// Farm Units and Loads, Equipment, Work Orders and Service History for the automation tests: the farm manager's and the shop foreman's examples.
import type { AutomationDef, AutomationInput, Me, RecordDto, TableDef, TableRule } from '@shortline/shared';
import { ReadGate } from '../src/records/readGate.js';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { setMemberRole } from '../src/accounts/people.js';
import { createAutomation } from '../src/automations/service.js';
import { RecordStore } from '../src/records/store.js';
import { createRole } from '../src/roles/service.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness, HarnessOptions } from './harness.js';

/** The clock of these tests: 14:00 UTC on 10 December 2026, which is 06:00 that day in Los Angeles, the farm's time zone. */
export const NOW = new Date('2026-12-10T14:00:00Z');
export const none = { match: 'all' as const, conditions: [] };

export interface Farm {
  h: Harness; me: Me; ctx: AccessContext; store: RecordStore; cookie: string; appId: string;
  units: TableDef; loads: TableDef; equipment: TableDef; orders: TableDef; history: TableDef;
  f: { unitName: string; inventory: string; ticket: string; unit: string; gross: string; tare: string; net: string; machineName: string;
       title: string; machine: string; status: string; due: string; closedOn: string; hours: string; total: string; foreman: string;
       hMachine: string; hCost: string; hDay: string };
  r: { north: RecordDto; south: RecordDto; jd: RecordDto };
  /** Saves an automation of a table (named `name`, on, with no conditions unless given) and answers it. */
  automate(table: TableDef, name: string, parts: Pick<AutomationInput, 'trigger' | 'actions'> & Partial<AutomationInput>): Promise<AutomationDef>;
  reload(): Promise<void>;
}

export async function buildFarm(make: (opts?: HarnessOptions) => Promise<Harness>, opts: HarnessOptions = {}): Promise<Farm> {
  const h = await make({ now: () => NOW, ...opts });
  const owner = await h.signUpVerified();
  await h.pool.query(`update core.accounts set time_zone = 'America/Los_Angeles' where id = $1`, [owner.accountId]);
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const appId = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Farm' } })).json().id as string;
  const ctx = await resolveAppContext(h.pool, me, appId);
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const [fu, lo, eq, wo, sh] = [await createTable(h.pool, ctx, 'Farm Units'), await createTable(h.pool, ctx, 'Loads'), await createTable(h.pool, ctx, 'Equipment'),
    await createTable(h.pool, ctx, 'Work Orders'), await createTable(h.pool, ctx, 'Service History')];
  const f = {
    unitName: await add(fu.id, { name: 'Name', type: 'text' }), inventory: await add(fu.id, { name: 'Inventory', type: 'number' }),
    ticket: await add(lo.id, { name: 'Ticket', type: 'text' }), unit: await add(lo.id, { name: 'Farm unit', type: 'link', config: { targetTableId: fu.id } }),
    gross: await add(lo.id, { name: 'Gross', type: 'number' }), tare: await add(lo.id, { name: 'Tare', type: 'number' }),
    net: await add(lo.id, { name: 'Net', type: 'formula', config: { expression: '[Gross] - [Tare]' } }),
    machineName: await add(eq.id, { name: 'Name', type: 'text' }),
    title: await add(wo.id, { name: 'Title', type: 'text' }), machine: await add(wo.id, { name: 'Machine', type: 'link', config: { targetTableId: eq.id } }),
    status: await add(wo.id, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] }), due: await add(wo.id, { name: 'Due', type: 'date' }),
    closedOn: await add(wo.id, { name: 'Closed on', type: 'date' }), hours: await add(wo.id, { name: 'Hours', type: 'number' }),
    total: await add(wo.id, { name: 'Total', type: 'formula', config: { expression: '[Hours] * 95' } }), foreman: await add(wo.id, { name: 'Foreman email', type: 'text' }),
    hMachine: await add(sh.id, { name: 'Machine', type: 'link', required: true, config: { targetTableId: eq.id } }),
    hCost: await add(sh.id, { name: 'Cost', type: 'number' }), hDay: await add(sh.id, { name: 'Day', type: 'date' }),
  };
  const store = new RecordStore(h.pool, authorize, { now: () => NOW, watch: h.outbox });
  const read = async (id: string) => (await getTable(h.pool, id))!;
  const farm: Farm = {
    h, me, ctx, store, cookie: owner.cookie, appId, f,
    units: await read(fu.id), loads: await read(lo.id), equipment: await read(eq.id), orders: await read(wo.id), history: await read(sh.id),
    r: { north: undefined as never, south: undefined as never, jd: undefined as never },
    automate: (table, name, parts) => createAutomation(h.pool, store, ctx, table.id, { name, enabled: true, filter: none, ...parts }),
    async reload() {
      Object.assign(farm, { units: await read(fu.id), loads: await read(lo.id), equipment: await read(eq.id), orders: await read(wo.id), history: await read(sh.id) });
    },
  };
  farm.r = {
    north: await store.create(ctx, farm.units, { [f.unitName]: 'North 40', [f.inventory]: '1000' }),
    south: await store.create(ctx, farm.units, { [f.unitName]: 'South 80' }),
    jd: await store.create(ctx, farm.equipment, { [f.machineName]: 'JD 8245R' }),
  };
  return farm;
}

/** A person of the farm's account: holding a new role with these rules by table id, or, with no role given, with no place in the app. */
export async function person(m: Farm, email: string, role?: { name: string; tables: Record<string, Partial<TableRule>> }) {
  const made = await m.h.invitedMember(m.cookie, email);
  const me: Me = { userId: made.userId, email, accountId: m.ctx.accountId, accountName: 'Test Farm', isOwner: false };
  if (!role) return { ...made, me, roleId: null };
  const whole = (r: Partial<TableRule>): TableRule => ({ add: false, change: false, delete: false, export: false, fields: {}, records: null, ...r });
  const def = await createRole(m.h.pool, m.ctx, { name: role.name, tables: Object.fromEntries(Object.entries(role.tables).map(([id, r]) => [id, whole(r)])) }, new ReadGate());
  await setMemberRole(m.h.pool, m.ctx, made.userId, { role: def.id });
  return { ...made, me, roleId: def.id };
}

/** The farm manager's rule: a load added increases its farm unit's inventory by its net. */
export const addNet = (m: Farm): Pick<AutomationInput, 'trigger' | 'actions'> => ({ trigger: { kind: 'added' },
  actions: [{ id: '', kind: 'update', linkFieldId: m.f.unit, values: [{ fieldId: m.f.inventory, source: { from: 'increase', fieldId: m.f.net } }] }] });
/** The foreman's: a work order that comes to be Done is closed today and written into Service History. */
export const closeDone = (m: Farm): Pick<AutomationInput, 'trigger' | 'actions' | 'filter'> => ({ trigger: { kind: 'reaches' },
  filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Done' }] },
  actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.closedOn, source: { from: 'today' } }] },
    { id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'field', fieldId: m.f.machine } }, { fieldId: m.f.hCost, source: { from: 'field', fieldId: m.f.total } }] }] });
/** And: each morning at 06:00, an email for each work order that is overdue and not done. */
export const overdue = (m: Farm, to = 'foreman@example.com'): Pick<AutomationInput, 'trigger' | 'actions' | 'filter'> => ({
  trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
  filter: { match: 'all', conditions: [{ fieldId: m.f.due, op: 'before', value: { period: 'today' } }, { fieldId: m.f.status, op: 'isNot', value: 'Done' }] },
  actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: to }], subject: 'Overdue: {Title}', body: 'Machine: {Machine}\nDue: {Due}' }] });
