import type { FieldType, FormulaType, PlainFieldType } from '../types.js';

/** The kind of value each plain field gives a formula: the fields whose value is stored in the record itself. */
const PLAIN_KIND: Readonly<Record<PlainFieldType, FormulaType>> = {
  text: 'text', number: 'number', date: 'date', checkbox: 'checkbox', choice: 'text',
};

/** Text, number, date, checkbox and choice: the field types whose value is stored in the record itself. */
export const PLAIN_FIELD_TYPES = Object.keys(PLAIN_KIND) as readonly PlainFieldType[];

export function isPlainFieldType(type: unknown): type is PlainFieldType {
  return typeof type === 'string' && Object.hasOwn(PLAIN_KIND, type);
}

/** The kind of value a plain field gives a formula; null for any other type. */
export function plainFieldKind(type: string): FormulaType | null {
  return isPlainFieldType(type) ? PLAIN_KIND[type] : null;
}

/** Lookups, rollups and formulas are worked out when records are read: never written, and never required. */
export function isCalculatedFieldType(type: FieldType): boolean {
  return type === 'lookup' || type === 'rollup' || type === 'formula';
}
