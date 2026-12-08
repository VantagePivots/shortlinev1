import type { FieldConfig, FieldDef, FieldType } from '@shortline/shared';
import { LONE_SURROGATE } from '@shortline/shared/files';
import { AppError } from '../errors.js';

const MAX_NAME = 80;
/** What every name check says of a name that is too long. */
export const MSG_NAME = 'Keep the name under 80 characters';
/** What a request whose body or query cannot be read is answered. */
export const MSG_UNREADABLE = 'That request could not be read';
/** Half of a surrogate pair: the database cannot hold it, and the driver would write it as another character. */
const HALF_PAIR = new RegExp(LONE_SURROGATE.source);   // without the `g` flag, so `test` keeps no position between calls

export type NameKind = 'App' | 'Table' | 'Field' | 'Form' | 'Report' | 'Business' | 'Role' | 'Automation' | 'Your';

/** Characters that turn the text around it (direction overrides and isolates) or break its line: never in a name. */
const TURNING = /[\u202A-\u202E\u2066-\u2069\u2028\u2029]/u;
/** A name made only of these shows nothing: zero-width characters (the joiner too), the soft hyphen and whitespace. */
const SHOWS_NOTHING = /^[\u200B\u200C\u200D\u2060\uFEFF\u00AD\s]*$/u;

/**
 * Trims a customer-typed name; returns it, or the message saying what is wrong. `what` only words the message.
 *
 * A name is 1 to 80 characters after trimming, each character counted once however it is encoded (a code point: an
 * accented letter or an emoji is one, an emoji made of several joined by U+200D is each of its parts). It holds no
 * control character, no half of a surrogate pair, no character that turns the text around it and no line or paragraph
 * separator, and it shows something: a name made only of zero-width characters, soft hyphens and spaces is blank. A
 * person may have no name at all, so for `Your` a value that is not text, or a name that shows nothing, has a character
 * that can't be used rather than being blank.
 */
export function checkName(raw: unknown, what: NameKind): { name: string } | { problem: string } {
  const unusable = { problem: `${what} name contains a character that can't be used` };
  const blank = what === 'Your' ? unusable : { problem: `${what} name can't be blank` };
  if (what === 'Your' && raw !== undefined && raw !== null && typeof raw !== 'string') return unusable;
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (SHOWS_NOTHING.test(name)) return blank;
  if ([...name].length > MAX_NAME) return { problem: MSG_NAME };
  if (/\p{Cc}/u.test(name) || HALF_PAIR.test(name) || TURNING.test(name)) return unusable;
  return { name };
}

/** Trims a customer-typed name and refuses blank, over-long or unusable ones. `what` only words the message. */
export function validateName(raw: unknown, what: NameKind): string {
  const checked = checkName(raw, what);
  if ('problem' in checked) throw new AppError('invalid', 'Some fields need attention', { name: checked.problem });
  return checked.name;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True only for canonical uuid text, so it is safe to bind as a uuid parameter. */
export function isUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID_RE.test(id);
}

/** A number cell as text: up to 15 whole digits and 6 decimals (the shared rule). */
export { NUMBER_TEXT as NUMBER_PATTERN } from '@shortline/shared/formula';

export const notFound = (): AppError => new AppError('not_found', 'Not found');
/** A clash with a design change made at the same time by someone else; trying again works once that change is done. */
export const appChanging = (): AppError => new AppError('busy', 'Someone else is changing this app. Try again.');

export const pgCode = (err: unknown): string | undefined => (err as { code?: string } | null | undefined)?.code;
export const isUniqueViolation = (err: unknown): boolean => pgCode(err) === '23505';
export const isForeignKeyViolation = (err: unknown): boolean => pgCode(err) === '23503';
export const isDeadlock = (err: unknown): boolean => pgCode(err) === '40P01';
/** A statement Postgres cancelled, as it does one that runs past the statement timeout. */
export const isQueryCanceled = (err: unknown): boolean => pgCode(err) === '57014';

/** A row of core.fields as Postgres returns it. */
export interface FieldRow {
  id: string; table_id: string; name: string; type: FieldType; required: boolean; position: number; options: string[] | null;
  config: FieldConfig | null;
}

/** The core.fields columns a FieldRow holds, each prefixed `<alias>.` when an alias is given. */
export function fieldColumns(alias?: string): string {
  const p = alias ? `${alias}.` : '';
  return ['id', 'table_id', 'name', 'type', 'required', 'position', 'options', 'config'].map((c) => `${p}${c}`).join(', ');
}

export function toFieldDef(r: FieldRow): FieldDef {
  return {
    id: r.id, tableId: r.table_id, name: r.name, type: r.type,
    required: r.required, position: r.position, options: r.options ?? null, config: r.config ?? null,
  };
}
