import type { AttachmentValue, Person, FieldConfig, FieldDef, FieldType, FormulaNode, FormulaType, LinkValue, RecordDto, TableDef } from '@shortline/shared';

export const NAME_ID = 'f_name';
export const YEAR_ID = 'f_year';

export const table: TableDef = {
  id: 't1',
  appId: 'app1',
  name: 'Tractors',
  labelFieldId: null,
  fields: [
    { id: NAME_ID, tableId: 't1', name: 'Name', type: 'text', required: false, position: 0, options: null, config: null },
    { id: YEAR_ID, tableId: 't1', name: 'Year', type: 'number', required: false, position: 1, options: null, config: null },
  ],
};

export const ASSIGNED_ID = 'f_assigned';
/** A person field on Tractors; `table` itself has none, so the tests of the grid and the record page stay as they were. */
export const assignedField: FieldDef = { id: ASSIGNED_ID, tableId: 't1', name: 'Assigned To', type: 'user', required: false, position: 2, options: null, config: null };
export const withPerson: TableDef = { ...table, fields: [...table.fields, assignedField] };
/** The people of app1, in the order the server gives them. */
export const people: Person[] = [{ userId: 'u-dana', name: 'Dana Reyes' }, { userId: 'u-miguel', name: 'Miguel Ortiz' }];

export function record(n: number, values: RecordDto['values'] = { [NAME_ID]: `Tractor ${n}`, [YEAR_ID]: 2000 + n }): RecordDto {
  const name = values[NAME_ID];
  const label = typeof name === 'string' ? name : `Record r${n}`;
  return { id: `r${n}`, version: 1, values, label, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
}

export function field(id: string, tableId: string, name: string, type: FieldType, config: FieldConfig | null = null, position = 0): FieldDef {
  return { id, tableId, name, type, required: false, position, options: null, config };
}

export const equipment: TableDef = {
  id: 't1',
  appId: 'app1',
  name: 'Equipment',
  labelFieldId: null,
  fields: [
    field(NAME_ID, 't1', 'Name', 'text', null, 0),
    field('f_serial', 't1', 'Serial number', 'text', null, 1),
    field(YEAR_ID, 't1', 'Year', 'number', null, 2),
  ],
};

export const workOrders: TableDef = {
  id: 't2',
  appId: 'app1',
  name: 'Work Orders',
  labelFieldId: null,
  fields: [
    field('f_title', 't2', 'Title', 'text', null, 0),
    field('f_cost', 't2', 'Cost', 'number', null, 1),
    field('f_opened', 't2', 'Opened', 'date', null, 2),
    field('f_link', 't2', 'Equipment', 'link', { kind: 'link', targetTableId: 't1' }, 3),
  ],
};

export function machine(id: string, label: string): RecordDto {
  return { id, version: 1, values: {}, label, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
}

export const linkTable: TableDef = {
  id: 't2',
  appId: 'app1',
  name: 'Work Orders',
  labelFieldId: null,
  fields: [
    field('f_title', 't2', 'Title', 'text', null, 0),
    field('f_link', 't2', 'Equipment', 'link', { kind: 'link', targetTableId: 't1' }, 1),
    field('f_serial', 't2', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'f_link', targetFieldId: 'f_serial' }, 2),
    field('f_parts', 't2', 'Parts', 'rollup', { kind: 'rollup', childTableId: 't3', linkFieldId: 'f_job', fn: 'count', targetFieldId: null }, 3),
  ],
};

export function workOrder(n: number, link: LinkValue | null): RecordDto {
  return {
    id: `w${n}`,
    version: 1,
    values: { f_title: `Job ${n}`, f_link: link, f_serial: 'S-1', f_parts: 3 },
    label: `Job ${n}`,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

export function formula(id: string, tableId: string, name: string, ast: FormulaNode, resultType: FormulaType, expression: string, position: number): FieldDef {
  return field(id, tableId, name, 'formula', { kind: 'formula', ast, resultType, expression }, position);
}

const ref = (id: string): FormulaNode => ({ k: 'field', id });

export const orders: TableDef = {
  id: 't5',
  appId: 'app1',
  name: 'Work Orders',
  labelFieldId: null,
  fields: [
    field('f_hours', 't5', 'Hours', 'number', null, 0),
    field('f_rate', 't5', 'Rate', 'number', null, 1),
    field('f_parts', 't5', 'Parts cost', 'number', null, 2),
    field('f_notes', 't5', 'Notes', 'text', null, 3),
    field('f_machine', 't5', 'Machine', 'link', { kind: 'link', targetTableId: 't6' }, 4),
    formula('f_total', 't5', 'Total', {
      k: 'op', op: '+', a: { k: 'op', op: '*', a: ref('f_hours'), b: ref('f_rate') }, b: ref('f_parts'),
    }, 'number', '[Hours] * [Rate] + [Parts cost]', 5),
    field('f_mname', 't5', 'Machine name', 'lookup', { kind: 'lookup', linkFieldId: 'f_machine', targetFieldId: 'f_name6' }, 6),
    formula('f_job', 't5', 'Job', { k: 'op', op: '&', a: ref('f_mname'), b: ref('f_notes') }, 'text', '[Machine name] & [Notes]', 7),
  ],
};

export const machines: TableDef = {
  id: 't6',
  appId: 'app1',
  name: 'Machines',
  labelFieldId: null,
  fields: [
    field('f_name6', 't6', 'Name', 'text', null, 0),
    field('f_last', 't6', 'Last service', 'date', null, 1),
    formula('f_due', 't6', 'Service due', { k: 'op', op: '+', a: ref('f_last'), b: { k: 'num', v: '180' } }, 'date', '[Last service] + 180', 2),
    formula('f_overdue', 't6', 'Overdue', {
      k: 'op', op: '<', a: ref('f_due'), b: { k: 'fn', fn: 'today', args: [] },
    }, 'checkbox', '[Service due] < today()', 3),
  ],
};

export function order(n: number, values: RecordDto['values']): RecordDto {
  return { id: `o${n}`, version: 1, values, label: `Order ${n}`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
}

/** A table that links to Machines and holds a date and a simple date formula over it. */
export const visits: TableDef = {
  id: 't7',
  appId: 'app1',
  name: 'Visits',
  labelFieldId: null,
  fields: [
    field('f_vmachine', 't7', 'Machine', 'link', { kind: 'link', targetTableId: 't6' }, 0),
    field('f_when', 't7', 'Visited', 'date', null, 1),
    formula('f_next', 't7', 'Next visit', { k: 'op', op: '+', a: ref('f_when'), b: { k: 'num', v: '30' } }, 'date', '[Visited] + 30', 2),
  ],
};

/** Jobs: a title and a Photos attachment field. */
export const jobs: TableDef = {
  id: 't8',
  appId: 'app1',
  name: 'Jobs',
  labelFieldId: null,
  fields: [field('f_jtitle', 't8', 'Title', 'text', null, 0), field('f_photos', 't8', 'Photos', 'attachment', null, 1)],
};

/** A job record `j<n>` holding these files. */
export function job(n: number, files: AttachmentValue[] = []): RecordDto {
  return { id: `j${n}`, version: 1, values: { f_jtitle: `Job ${n}`, f_photos: files }, label: `Job ${n}`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
}
