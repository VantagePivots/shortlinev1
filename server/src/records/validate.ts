import type { FieldDef } from '@tabulary/shared';
import { FILE_LIMITS, FILE_UNAVAILABLE, FILES_NOT_A_LIST, TOO_MANY_FILES } from '@tabulary/shared/files';
import { isRecordId } from '@tabulary/shared/filter';
import { UNKNOWN_FIELD } from '@tabulary/shared/forms';
import { PERSON_MESSAGES } from '@tabulary/shared/roles';
import { isUuid, NUMBER_PATTERN } from '../lib/common.js';
import { hasColumn, isCalculatedType } from '../schema/fieldTypes.js';

export type Validated =
  // values: keyed by field id, ready to bind. files: the file ids wanted for each attachment field that was sent; absent
  // when none was.
  | { ok: true; values: Record<string, string | boolean | null>; files?: Record<string, string[]> }
  | { ok: false; fields: Record<string, string> }; // field id -> message

const MAX_TEXT = 10_000;
const DATE_STRING = /^(\d{4})-(\d{2})-(\d{2})$/;

export type Checked = { value: string | boolean | null } | { error: string };

const bad = (error: string): Checked => ({ error });
const good = (value: string | boolean | null): Checked => ({ value });
const isBlank = (s: string) => s.trim() === '';
/** Nothing there for Required: null, or text that is only spaces (still stored as typed when not required). */
const isMissing = (v: string | boolean | null) => v === null || (typeof v === 'string' && isBlank(v));

/** Plain decimal string, 6 places, trailing zeros dropped, never an exponent or "-0". */
function decimalString(n: number): string {
  const s = n.toFixed(6).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function isRealDate(s: string): boolean {
  const m = DATE_STRING.exec(s);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  return day <= days;
}

const isCalculated = (field: FieldDef): boolean => isCalculatedType(field.type);
const READ_ONLY = "You can't change this field";

/**
 * A value for a plain field, a link or a person field as it is stored (a record id for a link, a person's id in lower
 * case for a person field), or the message saying what is wrong with it. Whether the person is one of the app's is the
 * store's to ask.
 */
export function checkValue(field: FieldDef, v: unknown): Checked {
  switch (field.type) {
    case 'text':
      if (typeof v !== 'string') return bad('Enter text');
      if (v.includes('\0')) return bad('Enter text');
      if (v.length > MAX_TEXT) return bad('Keep this under 10,000 characters');
      return good(v === '' ? null : v);
    case 'number':
      if (typeof v === 'number') {
        return Number.isFinite(v) && Math.abs(v) < 1e15 ? good(decimalString(v)) : bad('Enter a number');
      }
      if (typeof v === 'string') {
        if (isBlank(v)) return good(null);
        const t = v.trim();
        return NUMBER_PATTERN.test(t) ? good(t) : bad('Enter a number');
      }
      return bad('Enter a number');
    case 'date':
      if (typeof v !== 'string') return bad('Enter a real date');
      if (isBlank(v)) return good(null);
      return isRealDate(v) ? good(v) : bad('Enter a real date');
    case 'checkbox':
      return typeof v === 'boolean' ? good(v) : bad('Choose yes or no');
    case 'choice':
      if (typeof v !== 'string') return bad('Pick one of the listed choices');
      if (isBlank(v)) return good(null);
      return field.options?.includes(v) ? good(v) : bad('Pick one of the listed choices');
    case 'link':
      if (v === '') return good(null);
      return isRecordId(v) ? good(v) : bad('Pick a record from the list');
    case 'user':
      if (v === '') return good(null);
      return isUuid(v) ? good(v.toLowerCase()) : bad(PERSON_MESSAGES.pick);
    default:
      return bad('This field is calculated');
  }
}

/**
 * The file ids an attachment field is to hold, in the order listed: lower case, each once, at most
 * FILE_LIMITS.maxFilesPerField. An entry that is not an id gets the message an id that names nothing gets, so what was
 * sent cannot be told apart from outside.
 */
export function checkFileIds(raw: unknown): { ids: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: FILES_NOT_A_LIST };
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isUuid(entry)) return { error: FILE_UNAVAILABLE };
    const id = entry.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids.length > FILE_LIMITS.maxFilesPerField ? { error: TOO_MANY_FILES } : { ids };
}

/** The message under a required field left without a value. */
export const FIELD_REQUIRED = 'This field is required';

/**
 * Nothing there for Required: undefined, null, an empty list for an attachment field, or a value `checkValue` reads as
 * null or as text of only spaces. A value that is refused is not missing; its own message says what is wrong with it.
 */
export function isMissingInput(field: FieldDef, raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (field.type === 'attachment') return Array.isArray(raw) && raw.length === 0;
  const checked = checkValue(field, raw);
  return 'value' in checked && isMissing(checked.value);
}

export function validateRecordInput(
  fields: FieldDef[],
  input: Record<string, unknown>,
  mode: 'create' | 'update',
  readOnlyFieldIds: ReadonlySet<string>,
): Validated {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const values: Record<string, string | boolean | null> = {};
  const files: Record<string, string[]> = {};
  const problems: Record<string, string> = {};
  const present = (id: string) => Object.hasOwn(input, id) && input[id] !== undefined;

  for (const id of Object.keys(input)) {
    if (input[id] === undefined) continue;
    const field = byId.get(id);
    if (!field) problems[id] = UNKNOWN_FIELD;
    else if (field.type === 'autonumber') problems[id] = READ_ONLY;
    else if (isCalculated(field)) problems[id] = 'This field is calculated';
    else if (readOnlyFieldIds.has(id)) problems[id] = READ_ONLY;
  }

  for (const field of fields) {
    const id = field.id;
    if (id in problems) continue;
    if (isCalculated(field)) continue;
    if (!present(id) && mode !== 'create') continue;
    const raw = present(id) ? input[id] : undefined;
    // A checkbox left out on create, or sent as null, is unticked.
    if (field.type === 'checkbox' && (raw === undefined || raw === null)) {
      values[id] = false;
      continue;
    }
    // Required is asked only of what the writer can write; a hidden field is not among `fields` at all.
    if (field.required && !readOnlyFieldIds.has(id) && isMissingInput(field, raw)) {
      problems[id] = FIELD_REQUIRED;
      continue;
    }
    if (raw === undefined) continue;
    // An attachment field's files are kept apart from the record's columns: null is an empty list.
    if (field.type === 'attachment') {
      const ids = raw === null ? { ids: [] } : checkFileIds(raw);
      if ('error' in ids) problems[id] = ids.error;
      else files[id] = ids.ids;
      continue;
    }
    if (!hasColumn(field.type)) continue;
    if (raw === null) {
      values[id] = null;
      continue;
    }
    const checked = checkValue(field, raw);
    if ('error' in checked) problems[id] = checked.error;
    else values[id] = checked.value;
  }

  if (Object.keys(problems).length > 0) return { ok: false, fields: problems };
  return Object.keys(files).length > 0 ? { ok: true, values, files } : { ok: true, values };
}
