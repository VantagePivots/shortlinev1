import type { AttachmentValue, CellValue, FieldDef, FieldType, FormulaType, LinkValue, TableDef } from '@tabulary/shared';
import { filesCountText } from '@tabulary/shared/files';
import {
  isCalculatedFieldType, isPlainFieldType, isReadAsPlainFieldType, isSimpleFormula, readFormulaConfig, recordNameField as sharedRecordNameField,
} from '@tabulary/shared/formula';

/** Lookup, rollup, formula and Automatic number values are worked out or given by the server; they are shown but never written. */
export const isCalculated = (field: FieldDef): boolean => isCalculatedFieldType(field.type);

/** Text, number, date, checkbox and choice fields: the kinds whose value is stored in the record itself. */
export const isPlain = (field: FieldDef): boolean => isPlainFieldType(field.type);

/** Whether a field of this type offers Required: a calculated field is never required, and a checkbox is always yes or no. */
export const offersRequired = (type: FieldType): boolean => type !== 'checkbox' && !isCalculatedFieldType(type);

/**
 * A plain field (an Automatic number counts as text), or a formula that uses only plain fields (directly or through
 * other such formulas): what a lookup can show, a rollup can total and records can be named by. The rule for a formula
 * is the shared one.
 */
export function isSimpleValue(field: FieldDef, table: TableDef): boolean {
  return field.type === 'formula' ? isSimpleFormula(field, table.fields) : isReadAsPlainFieldType(field.type);
}

/** What kind of value a field holds: a formula's result kind (checkbox for yes/no), else the field's own type. */
export function valueKind(field: FieldDef): FieldType | FormulaType {
  if (field.type !== 'formula') return field.type;
  return readFormulaConfig(field.config)?.resultType ?? 'formula';
}

/** The field a table's records are named by, by the shared rule the server applies. */
export function recordNameField(table: TableDef): FieldDef | null {
  return sharedRecordNameField(table.fields, table.labelFieldId);
}

/**
 * The id of the field the server names this reader's records by (`nameFieldId`, null when none names them), or, from a
 * table read without it, the field the shared rule gives.
 */
export function nameFieldOf(table: TableDef): string | null {
  return table.nameFieldId !== undefined ? table.nameFieldId : recordNameField(table)?.id ?? null;
}

/** The text to show for each record in a list, by record id: its name, with its record number when another record in the list has the same name. */
export function namesWithNumbers(records: { id: string; label: string }[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const r of records) counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
  return new Map(records.map((r) => [r.id, (counts.get(r.label) ?? 0) > 1 ? `${r.label} (record ${r.id})` : r.label]));
}

export function isLinkValue(value: CellValue | undefined): value is LinkValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFilesValue(value: CellValue | undefined): value is AttachmentValue[] {
  return Array.isArray(value);
}

/** The files a value holds: the list, or none for anything else. */
export const filesOf = (value: CellValue | undefined): AttachmentValue[] => (isFilesValue(value) ? value : []);

/** What a cell shows as plain text. A plain checkbox with no value reads No; a calculated blank reads empty. */
export function displayText(value: CellValue, field: FieldDef): string {
  if (isFilesValue(value)) return filesCountText(value.length);
  if (isLinkValue(value)) return value.label;
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (value === null) return field.type === 'checkbox' ? 'No' : '';
  return String(value);
}

/** A value as a request body carries it: a list of files travels as its ids. */
export type WireValue = string | number | boolean | string[] | null;

/** The form a value takes in a request body: a link is written as the id of the record it points to, files as their ids. */
export function toWire(value: CellValue): WireValue {
  if (isFilesValue(value)) return value.map((f) => f.id);
  return isLinkValue(value) ? value.id : value;
}

/**
 * Whether two values are the same: files by their ids, a link or a person by its id, and a number the server sent against
 * the decimal text a box commits by that text (never through a JavaScript number).
 */
export function sameValue(a: CellValue, b: CellValue): boolean {
  if (typeof a === 'number' && typeof b === 'string') return String(a) === b;
  if (typeof a === 'string' && typeof b === 'number') return a === String(b);
  if (isFilesValue(a) || isFilesValue(b)) {
    if ((a !== null && !isFilesValue(a)) || (b !== null && !isFilesValue(b))) return false;
    const ids = filesOf(b).map((f) => f.id);
    const mine = filesOf(a);
    return mine.length === ids.length && mine.every((f, i) => f.id === ids[i]);
  }
  if (isLinkValue(a) && isLinkValue(b)) return a.id === b.id;
  return a === b;
}
