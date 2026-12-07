// An app's automations, their tables and runs, for the automation tests: Loads, Farm Units, Work Orders, Equipment and
// Service History, with automations that between them use every trigger and every action.
import type { AutomationDef, AutomationSummary, AutomationView, RunEntry, TableDef } from '@shortline/shared';
import { loads } from '../forms/fixtures';
import { equipment, farmUnits, workOrders } from '../reports/fixtures';
import { field } from '../tables/fixtures';

export const units: TableDef = { ...farmUnits, fields: [...farmUnits.fields, field('f_inv', 't10', 'Inventory', 'number', null, 1)] };
export const orders: TableDef = { ...workOrders, fields: [...workOrders.fields,
  field('f_closed', 't20', 'Closed on', 'date', null, 7), field('f_foreman', 't20', 'Foreman email', 'text', null, 8)] };
export const history: TableDef = { id: 't30', appId: 'app1', name: 'Service History', labelFieldId: null, fields: [
  { ...field('f_hmachine', 't30', 'Machine', 'link', { kind: 'link', targetTableId: 't21' }, 0), required: true },
  field('f_hcost', 't30', 'Cost', 'number', null, 1), field('f_hday', 't30', 'Day', 'date', null, 2)] };
/** As `GET /api/apps/app1/tables` answers: by name. */
export const farmTables: TableDef[] = [equipment, units, loads, history, orders];
const none = { match: 'all' as const, conditions: [] };

/** A record is added: the load's farm unit gains its net weight. */
export const addNet: AutomationDef = { id: 'au1', appId: 'app1', tableId: 't12', version: 1, offReason: null, name: 'Add net to inventory', enabled: true,
  trigger: { kind: 'added' }, filter: none,
  actions: [{ id: 'ac1', kind: 'update', linkFieldId: 'f_unit', values: [{ fieldId: 'f_inv', source: { from: 'increase', fieldId: 'f_net' } }] }] };
/** A record comes to meet the conditions: the order is closed today and a service history record is added. */
export const closeDone: AutomationDef = { id: 'au2', appId: 'app1', tableId: 't20', version: 4, offReason: null, name: 'Close finished work orders', enabled: true,
  trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: 'f_status', op: 'is', value: 'Done' }] },
  actions: [{ id: 'ac1', kind: 'update', linkFieldId: null, values: [{ fieldId: 'f_closed', source: { from: 'today' } }] },
    { id: 'ac2', kind: 'add', tableId: 't30', values: [{ fieldId: 'f_hmachine', source: { from: 'field', fieldId: 'f_machine' } }, { fieldId: 'f_hcost', source: { from: 'field', fieldId: 'f_cost' } }] }] };
/** On a schedule, for each record that meets the conditions: an email to a fixed address. */
export const overdue: AutomationDef = { id: 'au3', appId: 'app1', tableId: 't20', version: 1, offReason: null, name: 'Overdue work orders', enabled: true,
  trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
  filter: { match: 'all', conditions: [{ fieldId: 'f_due', op: 'before', value: { period: 'today' } }, { fieldId: 'f_status', op: 'isNot', value: 'Done' }] },
  actions: [{ id: 'ac1', kind: 'email', to: [{ kind: 'address', address: 'foreman@example.com' }], subject: 'Overdue: {Title}', body: 'Machine: {Equipment}\nDue: {Due}' }] };
/** The same automation as Shortline leaves it after 20 failed runs in a row: off, for failures. */
export const overdueTurnedOff: AutomationDef = { ...overdue, enabled: false, offReason: 'failures' };
/** A record is changed (its status), turned off by a person: an email to the address in a field of the record. */
export const statusChanged: AutomationDef = { id: 'au4', appId: 'app1', tableId: 't20', version: 2, offReason: null, name: 'Tell the foreman of a new status', enabled: false,
  trigger: { kind: 'changed', fieldIds: ['f_status'] }, filter: none,
  actions: [{ id: 'ac1', kind: 'email', to: [{ kind: 'field', fieldId: 'f_foreman' }], subject: '{Title} is now {Status}', body: 'Machine: {Equipment}' }] };
/** A date in a record arrives (two days before it is due), turned off by Shortline after failing again and again. */
export const dueSoon: AutomationDef = { id: 'au5', appId: 'app1', tableId: 't20', version: 3, offReason: 'failures', name: 'Work orders due soon', enabled: false,
  trigger: { kind: 'date', fieldId: 'f_due', days: -2, at: '07:00' }, filter: { match: 'all', conditions: [{ fieldId: 'f_done', op: 'notChecked', value: null }] },
  actions: [{ id: 'ac1', kind: 'email', to: [{ kind: 'address', address: 'shop@example.com' }, { kind: 'field', fieldId: 'f_foreman' }],
    subject: 'Due in two days: {Title}', body: 'Due: {Due}' }] };
/** Every automation above, in the app's order. */
export const farmAutomations: AutomationDef[] = [addNet, closeDone, overdue, statusChanged, dueSoon];

export const view = (automation: AutomationDef): AutomationView =>
  ({ automation, table: farmTables.find((t) => t.id === automation.tableId)!, timeZone: 'America/Los_Angeles' });
const summary = (a: AutomationDef, tableName: string, extra: Partial<AutomationSummary> = {}): AutomationSummary =>
  ({ id: a.id, tableId: a.tableId, tableName, name: a.name, trigger: a.trigger.kind, enabled: a.enabled, offReason: a.offReason, failedInARow: 0, ...extra });
/**
 * The section's list: on; on with its last three runs failed; turned off by Shortline after 20 failed runs. au3's summary
 * is that of `overdueTurnedOff`; `overdue` itself is on.
 */
export const summaries: AutomationSummary[] = [summary(addNet, 'Loads'), summary(closeDone, 'Work Orders', { failedInARow: 3 }),
  summary(overdueTurnedOff, 'Work Orders', { failedInARow: 20 })];

export function run(id: string, a: AutomationDef, extra: Partial<RunEntry> = {}): RunEntry {
  return { id, automationId: a.id, automationName: a.name, tableId: a.tableId, record: { id: '7', label: 'T-1' }, event: a.trigger.kind, status: 'done',
    at: '2026-12-10T14:00:05Z', when: '2026-12-10 06:00', note: null, outcomes: [], canRunAgain: false, attempt: 1, ...extra };
}
