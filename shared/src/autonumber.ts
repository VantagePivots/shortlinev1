// Automatic number fields: a record is given `prefix` and then the next number of its field, once, when it is made.
import type { AutoNumberConfig, FieldDef } from './types.js';

export const AUTONUMBER_LIMITS = {
  maxPrefix: 12,
  minDigits: 1, maxDigits: 10, defaultDigits: 4,
  minNext: 1, maxNext: 9_999_999_999, defaultNext: 1,
} as const;

/** What the field designer offers a new Automatic number field before anything is chosen. */
export const AUTONUMBER_DEFAULTS = { prefix: '', digits: AUTONUMBER_LIMITS.defaultDigits, next: AUTONUMBER_LIMITS.defaultNext } as const;

export const AUTONUMBER_MESSAGES = {
  settings: 'Choose how the numbers look',
  prefixType: 'The start of the number must be text',
  prefixLength: 'Keep the start of the number to 12 characters or fewer',
  prefixChars: 'The start of the number can use letters, digits, spaces and - _ . # / only',
  digits: 'Digits must be a whole number from 1 to 10',
  next: 'The next number must be a whole number from 1 to 9,999,999,999',
  nextBelow: (given: number) => `The next number must be higher than ${given}, which has been given already`,
  given: 'Given when saved',
  readOnly: "You can't change this field",
  notRequired: "An automatic number can't be required",
} as const;

/** Letters (any language), digits, space and `- _ . # /`. */
const PREFIX_CHARS = /^[\p{L}\p{N} \-_.#/]*$/u;

export type AutoNumberProblems = Partial<Record<'prefix' | 'digits' | 'next', string>>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A whole number from `min` to `max` sent as a number, or as digits in text; null for anything else. */
function wholeIn(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'string' && /^\d{1,11}$/.test(v.trim()) ? Number(v.trim()) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * The settings of an Automatic number field from what a designer sent, or what is wrong with them, by setting. A
 * setting left out takes its default. The prefix is kept as sent (a space counts), so it must already be within limits.
 */
export function checkAutoNumberSettings(
  raw: unknown,
): { ok: true; settings: Omit<AutoNumberConfig, 'kind'> } | { ok: false; problems: AutoNumberProblems } {
  if (raw === undefined || raw === null) return { ok: true, settings: { ...AUTONUMBER_DEFAULTS } };
  if (!isRecord(raw)) return { ok: false, problems: { prefix: AUTONUMBER_MESSAGES.settings } };
  const problems: AutoNumberProblems = {};
  const L = AUTONUMBER_LIMITS;
  let prefix: string = AUTONUMBER_DEFAULTS.prefix;
  if (raw.prefix !== undefined && raw.prefix !== null) {
    if (typeof raw.prefix !== 'string') problems.prefix = AUTONUMBER_MESSAGES.prefixType;
    else if ([...raw.prefix].length > L.maxPrefix) problems.prefix = AUTONUMBER_MESSAGES.prefixLength;
    else if (!PREFIX_CHARS.test(raw.prefix)) problems.prefix = AUTONUMBER_MESSAGES.prefixChars;
    else prefix = raw.prefix;
  }
  let digits: number = AUTONUMBER_DEFAULTS.digits;
  if (raw.digits !== undefined && raw.digits !== null) {
    const d = wholeIn(raw.digits, L.minDigits, L.maxDigits);
    if (d === null) problems.digits = AUTONUMBER_MESSAGES.digits;
    else digits = d;
  }
  let next: number = AUTONUMBER_DEFAULTS.next;
  if (raw.next !== undefined && raw.next !== null) {
    const n = wholeIn(raw.next, L.minNext, L.maxNext);
    if (n === null) problems.next = AUTONUMBER_MESSAGES.next;
    else next = n;
  }
  return Object.keys(problems).length > 0 ? { ok: false, problems } : { ok: true, settings: { prefix, digits, next } };
}

/** The text a record is given: the prefix, then the number padded with zeros on the left to at least `digits` digits. */
export function formatAutoNumber(prefix: string, digits: number, n: number): string {
  return `${prefix}${String(n).padStart(digits, '0')}`;
}

/** A field's stored settings as far as they are an Automatic number's; null for any other field or damaged settings. */
export function readAutoNumberConfig(field: Pick<FieldDef, 'type' | 'config'>): AutoNumberConfig | null {
  const c = field.type === 'autonumber' ? field.config : null;
  if (c?.kind !== 'autonumber') return null;
  const checked = checkAutoNumberSettings({ prefix: c.prefix, digits: c.digits, next: c.next });
  return checked.ok ? { kind: 'autonumber', ...checked.settings } : null;
}

/** The example the designer shows: "The next record gets PO-1001". */
export const autoNumberExample = (c: Pick<AutoNumberConfig, 'prefix' | 'digits' | 'next'>): string =>
  formatAutoNumber(c.prefix, c.digits, c.next);
