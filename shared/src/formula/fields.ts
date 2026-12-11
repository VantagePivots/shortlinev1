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

/** The kind of value a plain field gives a formula, and an Automatic number gives as text; null for any other type. */
export function plainFieldKind(type: string): FormulaType | null {
  if (type === 'autonumber') return 'text';
  return isPlainFieldType(type) ? PLAIN_KIND[type] : null;
}

/**
 * A plain field, or an Automatic number: the fields whose value is read as it is stored, as text, a number, a date or
 * yes/no. What a formula, a lookup, a rollup or a record name may read. An Automatic number is text that only the server
 * writes, so it is not a plain field to anything that writes.
 */
export function isReadAsPlainFieldType(type: unknown): boolean {
  return type === 'autonumber' || isPlainFieldType(type);
}

/**
 * Lookups, rollups and formulas are worked out when records are read, and an Automatic number is given by the server
 * when its record is made: none is ever written by a person, and none can be required.
 */
export function isCalculatedFieldType(type: FieldType): boolean {
  return type === 'lookup' || type === 'rollup' || type === 'formula' || type === 'autonumber';
}
