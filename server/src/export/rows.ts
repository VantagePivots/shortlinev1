// What a report's file holds, cell by cell: the records of a list or the lines of a summary, each value written as the
// kind of cell a spreadsheet keeps it as. A number stays the decimal text the database gave and never passes through
// a JavaScript number, so no digit is lost or changed.
import type { AttachmentValue, FieldDef, LinkValue, SummaryGroup, SummaryParts, SummaryResult, TableDef, ValueKind } from '@shortline/shared';
import { isDay } from '@shortline/shared/dates';
import { FIELD_GONE_NAME } from '@shortline/shared/filter';
import { TOTAL_NAMES } from '@shortline/shared/reports';

/** A value of a record as a file reads it: a number is its decimal text, a date `YYYY-MM-DD`. */
export type ExportValue = string | boolean | LinkValue | AttachmentValue[] | null;
export interface ExportRecord { id: string; values: Record<string, ExportValue> }
/**
 * One cell: text; a number of at most 15 significant digits, which a spreadsheet holds exactly; `digits`, a number of
 * more, written as its text so that none is lost; a day; or nothing.
 */
export type ExportCell = { t: 'text' | 'number' | 'digits' | 'date'; v: string } | { t: 'empty' };

/** The most significant digits a spreadsheet's number holds exactly. */
const EXACT_DIGITS = 15;

const EMPTY: ExportCell = { t: 'empty' };
const text = (v: string): ExportCell => (v === '' ? EMPTY : { t: 'text', v });

const ZERO = 0x30;
const POINT = 0x2e;

/**
 * Decimal text without the zeros at the end of its fraction, nor a point with nothing after it: `1250.500000` is
 * `1250.5`. The zeros are counted back from the end by hand, each looked at once, so a long run of them that does not
 * reach the end (a file's own text can be one) costs no more than its length.
 */
export function trimNumber(value: string): string {
  if (!value.includes('.')) return value;
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === ZERO) end -= 1;
  if (end > 0 && value.charCodeAt(end - 1) === POINT) end -= 1;
  const trimmed = value.slice(0, end);
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * A number's cell: nothing for none; otherwise its trimmed text, as a number when it has at most 15 significant digits
 * (every digit but the sign, the point and the zeros before the first other digit), else as its digits.
 */
export function numberCell(value: string | null): ExportCell {
  if (value === null || value === '') return EMPTY;
  const v = trimNumber(value);
  const significant = v.replace(/[^0-9]/g, '').replace(/^0+/, '');
  return { t: significant.length > EXACT_DIGITS ? 'digits' : 'number', v };
}

/** A value's cell by the kind of value its field holds. */
export function cellOf(value: ExportValue, kind: ValueKind): ExportCell {
  if (value === null) return EMPTY;
  if (Array.isArray(value)) return text(value.map((f) => f.name).join('; '));
  if (typeof value === 'object') return text(value.label);
  if (typeof value === 'boolean') return text(value ? 'Yes' : 'No');
  if (kind === 'number') return numberCell(value);
  if (kind === 'date' && isDay(value)) return { t: 'date', v: value };
  return text(value);
}

/** What a list's file is made from: the fields it shows, in order, the kind of each, and its records a batch at a time. */
export interface ListSource { fields: FieldDef[]; kinds: ValueKind[]; batches(): AsyncIterable<ExportRecord[]> }

/** A list as lines: its fields' names, then a line for each record of each batch, in the order they come. */
export function listLines(source: ListSource): { header: string[]; rows: AsyncIterable<ExportCell[]> } {
  const { fields, kinds } = source;
  async function* rows(): AsyncGenerator<ExportCell[]> {
    for await (const batch of source.batches()) {
      for (const record of batch) yield fields.map((f, i) => cellOf(record.values[f.id] ?? null, kinds[i]!));
    }
  }
  return { header: fields.map((f) => f.name), rows: rows() };
}

/**
 * A summary as lines: a column for each grouping, `Count`, then each value by its words (`Sum of Net`); a line for each
 * innermost group, a second-level group's line led by its first-level group's cell, and no grand total. A group is
 * nothing when it is (empty), a number for a number grouping, a day for a date grouped by day, and otherwise its name.
 * `kinds` are the groupings' kinds (null for a field that has none). A summary that came back cut short is the caller's
 * to refuse.
 */
export function summaryLines(
  report: SummaryParts, table: TableDef, kinds: (ValueKind | null)[], result: SummaryResult,
): { header: string[]; rows: ExportCell[][] } {
  const name = (fieldId: string): string => table.fields.find((f) => f.id === fieldId)?.name ?? FIELD_GONE_NAME;
  const header = [
    ...report.groups.map((g) => name(g.fieldId)), 'Count', ...report.values.map((v) => `${TOTAL_NAMES[v.fn]} of ${name(v.fieldId)}`),
  ];
  const groupCell = (group: SummaryGroup, at: number): ExportCell => {
    const { value } = group;
    if (value === null) return EMPTY;
    const kind = kinds[at] ?? null;
    if (kind === 'number' && typeof value === 'string') return numberCell(value);
    if (kind === 'date' && (report.groups[at]?.bucket ?? 'day') === 'day' && isDay(value)) return { t: 'date', v: value };
    return text(group.label);
  };
  const line = (lead: ExportCell[], group: SummaryGroup): ExportCell[] =>
    [...lead, { t: 'number', v: String(group.count) }, ...group.values.map(numberCell)];
  const rows: ExportCell[][] = [];
  for (const group of result.groups) {
    const first = groupCell(group, 0);
    if (report.groups.length < 2) rows.push(line([first], group));
    else for (const inner of group.groups ?? []) rows.push(line([first, groupCell(inner, 1)], inner));
  }
  return { header, rows };
}
