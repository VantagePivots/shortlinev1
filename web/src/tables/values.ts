import type { CellValue, FieldDef, LinkValue } from '@shortline/shared';

/** Lookup and rollup values come from other records; they are shown but never written. */
export const isCalculated = (field: FieldDef): boolean => field.type === 'lookup' || field.type === 'rollup';

export function isLinkValue(value: CellValue | undefined): value is LinkValue {
  return typeof value === 'object' && value !== null;
}

/** What a cell shows as plain text. A plain checkbox with no value reads No; a calculated blank reads empty. */
export function displayText(value: CellValue, field: FieldDef): string {
  if (isLinkValue(value)) return value.label;
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (value === null) return field.type === 'checkbox' ? 'No' : '';
  return String(value);
}

/** The form a value takes in a request body: a link is written as the id of the record it points to. */
export function toWire(value: CellValue): string | number | boolean | null {
  return isLinkValue(value) ? value.id : value;
}

export function sameValue(a: CellValue, b: CellValue): boolean {
  if (isLinkValue(a) && isLinkValue(b)) return a.id === b.id;
  return a === b;
}
