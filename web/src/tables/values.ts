import type { CellValue, FieldDef, FieldType, FormulaType, LinkValue, TableDef } from '@shortline/shared';
import { isSimpleFormula, readFormulaConfig } from '@shortline/shared/formula';

/** Lookup, rollup and formula values are worked out by the server; they are shown but never written. */
export const isCalculated = (field: FieldDef): boolean => field.type === 'lookup' || field.type === 'rollup' || field.type === 'formula';

/** Text, number, date, checkbox and choice fields: the kinds whose value is stored in the record itself. */
export const isPlain = (field: FieldDef): boolean => field.type !== 'link' && !isCalculated(field);

/**
 * A plain field, or a formula that uses only plain fields (directly or through other such formulas): what a lookup can
 * show, a rollup can total and records can be named by. The rule for a formula is the shared one.
 */
export function isSimpleValue(field: FieldDef, table: TableDef): boolean {
  return field.type === 'formula' ? isSimpleFormula(field, table.fields) : isPlain(field);
}

/** What kind of value a field holds: a formula's result kind (checkbox for yes/no), else the field's own type. */
export function valueKind(field: FieldDef): FieldType | FormulaType {
  if (field.type !== 'formula') return field.type;
  return readFormulaConfig(field.config)?.resultType ?? 'formula';
}

/** The field a table's records are named by, by the server's rule: the chosen field while it is a plain field or a simple formula, else the first plain field by position. */
export function recordNameField(table: TableDef): FieldDef | null {
  const chosen = table.labelFieldId === null ? undefined : table.fields.find((f) => f.id === table.labelFieldId);
  if (chosen && isSimpleValue(chosen, table)) return chosen;
  return [...table.fields].sort((a, b) => a.position - b.position).find(isPlain) ?? null;
}

/** The text to show for each record in a list, by record id: its name, with its record number when another record in the list has the same name. */
export function namesWithNumbers(records: { id: string; label: string }[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const r of records) counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
  return new Map(records.map((r) => [r.id, (counts.get(r.label) ?? 0) > 1 ? `${r.label} (record ${r.id})` : r.label]));
}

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
