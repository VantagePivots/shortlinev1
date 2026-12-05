import type { FieldConfig, FieldDef, FieldType, FormulaNode, FormulaType, TableDef } from '../src/types.js';
import type { FormulaScope } from '../src/formula/index.js';

export const field = (tableId: string, id: string, name: string, type: FieldType, config: FieldConfig | null = null, position = 0): FieldDef =>
  ({ id, tableId, name, type, required: false, position, options: type === 'choice' ? ['Open', 'Done'] : null, config });
export const ref = (id: string): FormulaNode => ({ k: 'field', id });
export const formula = (tableId: string, id: string, name: string, ast: FormulaNode, resultType: FormulaType, expression: string, position: number): FieldDef =>
  field(tableId, id, name, 'formula', { kind: 'formula', ast, resultType, expression }, position);

export const orders: TableDef = { id: 'wo', appId: 'app', name: 'Work Orders', labelFieldId: null, fields: [
  field('wo', 'hours', 'Hours', 'number', null, 0),
  field('wo', 'rate', 'Rate', 'number', null, 1),
  field('wo', 'parts', 'Parts cost', 'number', null, 2),
  field('wo', 'notes', 'Notes', 'text', null, 3),
  field('wo', 'opened', 'Opened', 'date', null, 4),
  field('wo', 'paid', 'Paid', 'checkbox', null, 5),
  field('wo', 'status', 'Status', 'choice', null, 6),
  field('wo', 'machine', 'Equipment', 'link', { kind: 'link', targetTableId: 'eq' }, 7),
  field('wo', 'serial', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'machine', targetFieldId: 'sn' }, 8),
  field('wo', 'due', 'Due', 'lookup', { kind: 'lookup', linkFieldId: 'machine', targetFieldId: 'svcdue' }, 9),
  formula('wo', 'total', 'Total', { k: 'op', op: '+', a: { k: 'op', op: '*', a: ref('hours'), b: ref('rate') }, b: ref('parts') },
    'number', '[Hours] * [Rate] + [Parts cost]', 10),
] };
export const equipment: TableDef = { id: 'eq', appId: 'app', name: 'Equipment', labelFieldId: null, fields: [
  field('eq', 'name', 'Name', 'text', null, 0),
  field('eq', 'sn', 'Serial number', 'text', null, 1),
  field('eq', 'last', 'Last service', 'date', null, 2),
  formula('eq', 'svcdue', 'Service due', { k: 'op', op: '+', a: ref('last'), b: { k: 'num', v: '180' } }, 'date', '[Last service] + 180', 3),
  field('eq', 'count', 'Work orders', 'rollup', { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn: 'count', targetFieldId: null }, 4),
  field('eq', 'spent', 'Total spent', 'rollup', { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn: 'sum', targetFieldId: 'total' }, 5),
  field('eq', 'latest', 'Latest', 'rollup', { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn: 'max', targetFieldId: 'opened' }, 6),
] };
export const tables: ReadonlyMap<string, TableDef> = new Map([[orders.id, orders], [equipment.id, equipment]]);
export const scopeOf = (table: TableDef, selfId: string | null = null): FormulaScope => ({ fields: table.fields, tables, selfId });
export const withFields = (table: TableDef, ...extra: FieldDef[]): TableDef => ({ ...table, fields: [...table.fields, ...extra] });
