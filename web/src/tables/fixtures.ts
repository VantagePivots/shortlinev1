import type { FieldConfig, FieldDef, FieldType, RecordDto, TableDef } from '@shortline/shared';

export const NAME_ID = 'f_name';
export const YEAR_ID = 'f_year';

export const table: TableDef = {
  id: 't1',
  appId: 'app1',
  name: 'Tractors',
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
  fields: [
    field('f_title', 't2', 'Title', 'text', null, 0),
    field('f_cost', 't2', 'Cost', 'number', null, 1),
    field('f_opened', 't2', 'Opened', 'date', null, 2),
    field('f_link', 't2', 'Equipment', 'link', { kind: 'link', targetTableId: 't1' }, 3),
  ],
};
