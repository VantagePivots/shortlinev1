// Every line of a file judged before anything is added: what a body asks the columns to go into, checked against the
// fields they can go into; each cell of a line read as its field's value by the readers (values.ts); a link column's
// text found among the linked table's records by the record store, under the importer's own rights; and the record a
// line would be checked as the store checks a record it is asked to add. Nothing here reads or writes a record table.
import type { FieldDef, TableDef } from '@shortline/shared';
import {
  type ColumnMatch, IMPORT_MESSAGES, type ImportField, type ImportProblem, linkProblem, NEW_FIELD_KINDS, type NewField, type NewFieldKind, type NewTable,
} from '@shortline/shared/import';
import type { AccessContext } from '../access/authorize.js';
import { AppError } from '../errors.js';
import { checkName } from '../lib/common.js';
import type { BulkAdd, RecordStore } from '../records/store.js';
import { cellText, type ImportCell, plainText, type SheetLine } from './cells.js';
import { type NumberOptions, type Read, readCheckbox, readChoice, readDate, readNumber, readText } from './values.js';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);

/** The longest a cell's text is carried in a problem or shown among the first lines, before `…`. */
const SHORT_TEXT = 200;

/** A cell's text cut to `SHORT_TEXT` UTF-16 units, never half of a pair, then `…` when it was longer. */
export function shortText(text: string): string {
  if (text.length <= SHORT_TEXT) return text;
  const end = /[\uD800-\uDBFF]/.test(text[SHORT_TEXT - 1] ?? '') ? SHORT_TEXT - 1 : SHORT_TEXT;
  return `${text.slice(0, end)}…`;
}

/** Entries as sent, one for each column of the file, each column once: in column order, or null when they are not. */
function byColumn(raw: unknown, columns: readonly string[]): Record<string, unknown>[] | null {
  if (!Array.isArray(raw) || raw.length !== columns.length) return null;
  const out: (Record<string, unknown> | undefined)[] = new Array(columns.length);
  for (const entry of raw) {
    if (!isObject(entry)) return null;
    const { column } = entry;
    if (typeof column !== 'number' || !Number.isInteger(column) || column < 0 || column >= columns.length || out[column]) return null;
    out[column] = entry;
  }
  return out as Record<string, unknown>[];
}

/** A match as sent, checked against the import: an entry for every column. Throws the field messages (`match`, `match.<column>`). */
export function checkedMatch(raw: unknown, columns: readonly string[], fields: readonly ImportField[]): ColumnMatch[] {
  const entries = byColumn(raw, columns);
  if (!entries) throw invalid({ match: IMPORT_MESSAGES.match });
  const problems: Record<string, string> = {};
  const taken = new Set<string>();
  const out: ColumnMatch[] = [];
  for (const [column, entry] of entries.entries()) {
    const key = `match.${column}`;
    if (entry.fieldId === null || entry.fieldId === undefined) {
      out.push({ column, fieldId: null, by: null });
      continue;
    }
    const field = fields.find((f) => f.id === entry.fieldId);
    if (!field) {
      problems[key] = IMPORT_MESSAGES.matchField;
      continue;
    }
    if (taken.has(field.id)) problems[key] = IMPORT_MESSAGES.matchOnce;
    taken.add(field.id);
    // For a link, `by` is one of the ways it offers; null, its record's name, only while that is one of them.
    const sent = entry.by ?? null;
    const by = field.link && typeof sent === 'string' ? sent : null;
    const offered = field.link?.by.some((b) => b.fieldId === by) ?? true;
    if (field.link && ((sent !== null && typeof sent !== 'string') || !offered)) problems[key] ??= IMPORT_MESSAGES.matchBy;
    out.push({ column, fieldId: field.id, by });
  }
  if (taken.size === 0) problems.match = IMPORT_MESSAGES.nothingMatched;
  if (Object.keys(problems).length > 0) throw invalid(problems);
  return out;
}

/** A new table as sent, checked: its name, and a field for every column. Throws the field messages (`name`, `fields`, `fields.<column>`). */
export function checkedNewTable(raw: unknown, columns: readonly string[]): NewTable {
  const body = isObject(raw) ? raw : {};
  const problems: Record<string, string> = {};
  const name = checkName(body.name, 'Table');
  if ('problem' in name) problems.name = name.problem;
  const entries = byColumn(body.fields, columns);
  const fields: NewField[] = [];
  if (!entries) problems.fields = IMPORT_MESSAGES.match;
  else {
    const names = new Set<string>();
    for (const [column, entry] of entries.entries()) {
      const key = `fields.${column}`;
      const kind = (NEW_FIELD_KINDS as readonly unknown[]).includes(entry.kind) ? entry.kind as NewFieldKind : null;
      if (entry.skip === true) {
        // A skipped column's kind is kept as the page sent it, and its name when it could be a field's (else none): asked nothing.
        const named = checkName(entry.name, 'Field');
        fields.push({ column, skip: true, name: 'name' in named ? named.name : '', kind: kind ?? 'text' });
        continue;
      }
      const checked = checkName(entry.name, 'Field');
      if (kind === null) problems[key] = IMPORT_MESSAGES.newKind;
      else if ('problem' in checked) problems[key] = checked.problem;
      else if (names.has(checked.name.toLowerCase())) problems[key] = IMPORT_MESSAGES.newName;
      if ('name' in checked) names.add(checked.name.toLowerCase());
      fields.push({ column, skip: false, name: 'name' in checked ? checked.name : '', kind: kind ?? 'text' });
    }
    if (fields.every((f) => f.skip)) problems.fields = IMPORT_MESSAGES.newNothing;
  }
  if (Object.keys(problems).length > 0) throw invalid(problems);
  return { name: (name as { name: string }).name, fields };
}

/** A column that goes into a field: where it is in the file, what the file calls it, its field, and for a link the linked table and what its text names. */
export interface JudgedColumn { index: number; name: string; field: FieldDef; target: TableDef | null; by: string | null }

/** What a link column's text was found to name. */
interface Found { matches: number; id: string | null }
const NONE: Found = { matches: 0, id: null };

/** The records link columns' texts name, each text asked of the store once however many lines hold it. */
export class LinkFinder {
  /** What was learned, by linked table and `by`, then by text. */
  private readonly known = new Map<string, Map<string, Found>>();

  constructor(private readonly store: RecordStore, private readonly ctx: AccessContext) {}

  /** Asks the store about the texts of these lines' link columns it has not asked about before: one `matchText` for each linked table and `by` with any. */
  async learn(lines: readonly SheetLine[], columns: readonly JudgedColumn[]): Promise<void> {
    const asks = new Map<string, { table: TableDef; by: string | null; texts: Set<string> }>();
    for (const c of columns) {
      if (!c.target) continue;
      const key = askKey(c.target.id, c.by);
      const known = this.known.get(key);
      for (const line of lines) {
        const text = plainText(line.cells[c.index] ?? null);
        if (text === '' || known?.has(text)) continue;
        let ask = asks.get(key);
        if (!ask) asks.set(key, ask = { table: c.target, by: c.by, texts: new Set() });
        ask.texts.add(text);
      }
    }
    for (const [key, { table, by, texts }] of asks) {
      const sent = [...texts];
      const found = await this.store.matchText(this.ctx, table, by, sent);
      let known = this.known.get(key);
      if (!known) this.known.set(key, known = new Map());
      sent.forEach((text, i) => known.set(text, found[i] ?? NONE));
    }
  }

  /** What was learned of a text: how many records it names and the first; a text never learned names none. */
  found(tableId: string, by: string | null, text: string): { matches: number; id: string | null } {
    return this.known.get(askKey(tableId, by))?.get(text) ?? NONE;
  }
}

const askKey = (tableId: string, by: string | null): string => `${tableId}/${by ?? ''}`;

export interface Judged { line: number; cells: ImportCell[]; input: Record<string, unknown> | null; problems: ImportProblem[]; monthFirst: boolean; rounded: number }

/** A cell read by its field's type; a link's text found by `finder`. */
function readCell(cell: ImportCell, c: JudgedColumn, finder: LinkFinder, numbers: NumberOptions): Read {
  switch (c.field.type) {
    case 'number': return readNumber(cell, numbers);
    case 'date': return readDate(cell);
    case 'checkbox': return readCheckbox(cell);
    case 'choice': return readChoice(cell, c.field.options ?? []);
    case 'link': {
      const text = plainText(cell);
      if (text === '' || !c.target) return { ok: true, value: null };
      const found = finder.found(c.target.id, c.by, text);
      return found.matches === 1 ? { ok: true, value: found.id } : { ok: false, reason: linkProblem(found.matches, c.target.name) };
    }
    default: return readText(cell);
  }
}

/**
 * One line judged: each matched cell read as its field's value, a link found, then the record checked as `create` would
 * check it (`problems`). `input` is the record to add when nothing is wrong. A cell that cannot be read is a problem of
 * its column, with its text cut short (`shortText`), and its field is left out of the record; the record's own
 * problems follow for the fields with none yet, in field order, under the column that goes into the field or the
 * field's own name when none does. `numbers` says how the file writes numbers.
 */
export function judgeLine(
  line: SheetLine, columns: readonly JudgedColumn[], problems: BulkAdd['problems'], fields: readonly FieldDef[], finder: LinkFinder, numbers: NumberOptions = {},
): Judged {
  const input: Record<string, unknown> = {};
  const found: ImportProblem[] = [];
  const faulted = new Set<string>();
  let monthFirst = false;
  let rounded = 0;
  for (const c of columns) {
    const cell = line.cells[c.index] ?? null;
    const read = readCell(cell, c, finder, numbers);
    if (!read.ok) {
      const text = cellText(cell);
      found.push({ line: line.line, column: c.name, text: text === '' ? null : shortText(text), message: read.reason });
      faulted.add(c.field.id);
      continue;
    }
    if (read.note === 'monthFirst') monthFirst = true;
    else if (read.note === 'rounded') rounded += 1;
    input[c.field.id] = read.value;
  }
  const asked = problems(input) ?? {};
  const columnOf = new Map(columns.map((c) => [c.field.id, c.name]));
  for (const f of fields) {
    const message = asked[f.id];
    if (message === undefined || faulted.has(f.id)) continue;
    found.push({ line: line.line, column: columnOf.get(f.id) ?? f.name, text: null, message });
  }
  // A refusal of no field of the table is still the line's, whole.
  for (const [id, message] of Object.entries(asked)) if (!fields.some((f) => f.id === id)) found.push({ line: line.line, column: null, text: null, message });
  return { line: line.line, cells: line.cells, input: found.length === 0 ? input : null, problems: found, monthFirst, rounded };
}
