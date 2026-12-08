import type { AppReportSummary, FieldDef, Person, RoleDef, TableDef } from '@shortline/shared';
import { owner } from '../test-utils';

// Work Orders and Equipment as a designer reads them, and the role Shop crew.

export const WO = 't-wo';
export const EQ = 't-eq';
export const F = { title: 'f-title', machine: 'f-machine', status: 'f-status', due: 'f-due', cost: 'f-cost', doubled: 'f-doubled', assigned: 'f-assigned', name: 'f-name', total: 'f-total' };

const field = (id: string, tableId: string, name: string, type: FieldDef['type'], position: number, more: Partial<FieldDef> = {}): FieldDef =>
  ({ id, tableId, name, type, required: false, position, options: null, config: null, ...more });

/** Title (text, required), Equipment (link to EQ), Status (choice Open, Waiting, Done), Due (date), Cost (number), Doubled (formula [Cost] * 2), Assigned To (person). */
export const workOrders: TableDef = {
  id: WO,
  appId: 'app1',
  name: 'Work Orders',
  labelFieldId: F.title,
  nameFieldId: F.title,
  fields: [
    field(F.title, WO, 'Title', 'text', 0, { required: true }),
    field(F.machine, WO, 'Equipment', 'link', 1, { config: { kind: 'link', targetTableId: EQ } }),
    field(F.status, WO, 'Status', 'choice', 2, { options: ['Open', 'Waiting', 'Done'] }),
    field(F.due, WO, 'Due', 'date', 3),
    field(F.cost, WO, 'Cost', 'number', 4),
    field(F.doubled, WO, 'Doubled', 'formula', 5, {
      config: { kind: 'formula', ast: { k: 'op', op: '*', a: { k: 'field', id: F.cost }, b: { k: 'num', v: '2' } }, resultType: 'number', expression: '[Cost] * 2' },
    }),
    field(F.assigned, WO, 'Assigned To', 'user', 6),
  ],
};

/** Name (text), Total cost (rollup: sum of Work Orders' Cost by Equipment). */
export const machines: TableDef = {
  id: EQ,
  appId: 'app1',
  name: 'Equipment',
  labelFieldId: F.name,
  nameFieldId: F.name,
  fields: [
    field(F.name, EQ, 'Name', 'text', 0),
    field(F.total, EQ, 'Total cost', 'rollup', 1, { config: { kind: 'rollup', childTableId: WO, linkFieldId: F.machine, fn: 'sum', targetFieldId: F.cost } }),
  ],
};

export const people: Person[] = [{ userId: 'u-dana', name: 'Dana Reyes' }, { userId: 'u-miguel', name: 'Miguel Ortiz' }];

export const shopCrew: RoleDef = {
  id: 'role1', appId: 'app1', version: 3, name: 'Shop crew', tables: {
    [WO]: {
      add: false, change: true, delete: false, export: true, fields: { [F.cost]: 'hidden', [F.due]: 'readOnly' },
      records: { match: 'all', conditions: [{ fieldId: F.assigned, op: 'isMe', value: null }] },
    },
    [EQ]: { add: false, change: false, delete: false, export: false, fields: {}, records: null },
  },
};

const reports: AppReportSummary[] = [
  { id: 'rep1', tableId: WO, tableName: 'Work Orders', name: 'Costs by machine', kind: 'summary', columns: [], uses: [F.machine, F.cost] },
  { id: 'rep2', tableId: WO, tableName: 'Work Orders', name: 'Open work orders', kind: 'list', columns: [F.title], uses: [F.status] },
];

export const roleRoutes = {
  'GET /api/me': { body: owner },
  'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'owner' }] },
  'GET /api/apps/app1/tables': { body: [machines, workOrders] },
  'GET /api/apps/app1/reports': { body: reports },
  'GET /api/apps/app1/people': { body: people },
  'GET /api/roles/role1': { body: shopCrew },
  'GET /api/apps/app1/roles': { body: [{ id: 'role2', name: 'Office', people: 1 }, { id: 'role1', name: 'Shop crew', people: 3 }] },
};
