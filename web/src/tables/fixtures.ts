import type { FieldConfig, FieldDef, FieldType, LinkValue, RecordDto, TableDef } from '@shortline/shared';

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
