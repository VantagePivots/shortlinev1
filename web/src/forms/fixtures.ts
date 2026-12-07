import type { FieldDef, FormDef, FormField, FormView, LinkValue, RecordDto, TableDef } from '@shortline/shared';
import { field, formula, machine } from '../tables/fixtures';

const required = (f: FieldDef): FieldDef => ({ ...f, required: true });
const withChoices = (f: FieldDef, options: string[]): FieldDef => ({ ...f, options });

export const NORTH: LinkValue = { id: '1', label: 'North 40' };
export const TRUCK1: LinkValue = { id: '5', label: 'Truck 1' };

export const loads: TableDef = { id: 't12', appId: 'app1', name: 'Loads', labelFieldId: null, fields: [
  field('f_ticket', 't12', 'Ticket', 'text', null, 0),
  field('f_date', 't12', 'Date', 'date', null, 1),
  required(field('f_unit', 't12', 'Farm unit', 'link', { kind: 'link', targetTableId: 't10' }, 2)),
  required(field('f_truck', 't12', 'Truck', 'link', { kind: 'link', targetTableId: 't11' }, 3)),
  field('f_gross', 't12', 'Gross', 'number', null, 4),
  field('f_tare', 't12', 'Tare', 'number', null, 5),
  formula('f_net', 't12', 'Net weight', { k: 'op', op: '-', a: { k: 'field', id: 'f_gross' }, b: { k: 'field', id: 'f_tare' } },
    'number', '[Gross] - [Tare]', 6),
  field('f_notes', 't12', 'Notes', 'text', null, 7),
] };

export const entry = (fieldId: string, extra: Partial<FormField> = {}): FormField =>
  ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

/** Farm unit and Truck kept, Ticket, Gross (required), Tare, Net weight shown once saved, Date hidden as today. */
export const loadEntry: FormDef = { id: 'fm1', tableId: 't12', name: 'Load entry', fields: [
  entry('f_unit', { keep: true }), entry('f_truck', { keep: true }), entry('f_ticket'), entry('f_gross', { required: true }),
  entry('f_tare'), entry('f_net'), entry('f_date', { hidden: true, default: 'today' })] };
export const loadView: FormView = { form: loadEntry, table: loads, timeZone: 'America/Los_Angeles' };

/** Loads with a Scale ticket attachment field, and a form that requires it after the weights. */
export const ticketLoads: TableDef = { ...loads, fields: [...loads.fields, field('f_scale', 't12', 'Scale ticket', 'attachment', null, 8)] };
export const ticketEntry: FormDef = { id: 'fm3', tableId: 't12', name: 'Load with ticket', fields: [...loadEntry.fields, entry('f_scale', { required: true })] };
export const ticketView: FormView = { form: ticketEntry, table: ticketLoads, timeZone: 'America/Los_Angeles' };

export const kinds: TableDef = { id: 't13', appId: 'app1', name: 'Checks', labelFieldId: null, fields: [
  field('f_k_text', 't13', 'Note', 'text', null, 0),
  field('f_k_num', 't13', 'Count', 'number', null, 1),
  field('f_k_date', 't13', 'Day', 'date', null, 2),
  field('f_k_check', 't13', 'Done', 'checkbox', null, 3),
  withChoices(field('f_k_small', 't13', 'Size', 'choice', null, 4), ['S', 'M', 'L']),
  withChoices(field('f_k_big', 't13', 'Colour', 'choice', null, 5), ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet']),
  field('f_k_link', 't13', 'Unit', 'link', { kind: 'link', targetTableId: 't10' }, 6),
  field('f_k_due', 't13', 'Due', 'date', null, 7),
] };
export const everything: FormView = { table: kinds, timeZone: 'Pacific/Kiritimati', form: { id: 'fm2', tableId: 't13', name: 'Everything', fields: [
  entry('f_k_text', { default: 'T-' }), entry('f_k_num', { default: '12.5' }), entry('f_k_date', { default: 'today' }), entry('f_k_check', { default: true }),
  entry('f_k_small', { default: 'M' }), entry('f_k_big'), entry('f_k_link', { default: NORTH }),
  entry('f_k_due', { default: '2027-01-15' })] } };

/** A load record: id `l<n>`, named by its ticket T-<100 + n>. */
export function load(n: number, values: RecordDto['values']): RecordDto {
  return { id: `l${n}`, version: 1, values, label: `T-${100 + n}`, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z' };
}
export const saved1 = load(1, { f_ticket: 'T-101', f_date: '2026-12-05', f_unit: NORTH, f_truck: TRUCK1, f_gross: 80000, f_tare: 30000,
  f_net: 50000, f_notes: null });

/** What the link pickers find: farm units and trucks. */
/** Loads with a Driver person field, and a form that requires it after the weights. */
export const driverLoads: TableDef = { ...loads, fields: [...loads.fields, field('f_driver', 't12', 'Driver', 'user', null, 8)] };
export const driverEntry: FormDef = { id: 'fm4', tableId: 't12', name: 'Load with driver', fields: [...loadEntry.fields, entry('f_driver', { required: true })] };
export const driverView: FormView = { form: driverEntry, table: driverLoads, timeZone: 'America/Los_Angeles' };

export const pickerLists = {
  'GET /api/tables/t10/records': { body: { items: [machine('1', 'North 40'), machine('2', 'South 80')], nextCursor: null } },
  'GET /api/tables/t11/records': { body: { items: [machine('5', 'Truck 1'), machine('6', 'Truck 2')], nextCursor: null } },
};
