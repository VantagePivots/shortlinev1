import type { FormulaType } from '../types.js';

/**
 * Bounds on what a formula may be, checked when it is read and when it is typed. `maxTableNodes` bounds the parts of all
 * of one table's formulas together, since every formula of a table is worked out on every read of it.
 */
export const FORMULA_LIMITS = {
  maxLength: 1000, maxNesting: 32, maxChain: 8, maxNodes: 1000, maxText: 10000, maxTableNodes: 5000,
} as const;

const DIGITS = String.raw`\d{1,15}(\.\d{1,6})?`;
/** A number as a formula writes it: up to 15 digits before the point and 6 after, with no sign. */
export const NUMBER_LITERAL = new RegExp(`^${DIGITS}$`);
/** A number as a number field holds it, written as text: the same digits, with a minus sign allowed. */
export const NUMBER_TEXT = new RegExp(`^-?${DIGITS}$`);

/** A problem with a formula, at a 0-based offset into the text as typed; null for a problem with the whole formula. */
export interface FormulaError { message: string; at: number | null }

/** The most characters of the person's own text a message repeats back. */
const MAX_ECHO = 40;

/** Text from the formula as a message repeats it: cut to 40 characters, with … when it was longer. */
export function echoText(text: string): string {
  const chars = Array.from(text);
  return chars.length > MAX_ECHO ? `${chars.slice(0, MAX_ECHO).join('')}…` : text;
}

/**
 * The problem in `text` as shown to a person, with its place counted in characters from 1: a character outside the
 * basic plane (an emoji) counts once, though it takes two UTF-16 units of the offset. An offset inside such a
 * character is placed at it.
 */
export function formulaErrorText(e: FormulaError, text: string): string {
  if (e.at === null) return e.message;
  let characters = 0;
  let i = 0;
  while (i < e.at && i < text.length) {
    i += text.codePointAt(i)! > 0xffff ? 2 : 1;
    characters++;
  }
  const place = i > e.at ? characters : characters + 1 + (e.at - i);
  return `${e.message} (at character ${place})`;
}

/** The problem with a formula's text when it is longer than a formula may be; null when it is not. */
export function formulaLengthProblem(text: string): FormulaError | null {
  return text.length > FORMULA_LIMITS.maxLength
    ? { message: 'Keep the formula under 1,000 characters', at: FORMULA_LIMITS.maxLength }
    : null;
}

/** The name of each kind of result, as people read it. */
export const FORMULA_RESULT_NAMES: Record<FormulaType, string> = {
  number: 'number',
  text: 'text',
  date: 'date',
  checkbox: 'yes/no',
};
