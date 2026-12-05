import type { FormulaType } from '../types.js';

/**
 * Bounds on what a formula may be, checked when it is read and when it is typed. `maxTableNodes` bounds the parts of all
 * of one table's formulas together, since every formula of a table is worked out on every read of it.
 */
export const FORMULA_LIMITS = {
  maxLength: 1000, maxNesting: 32, maxChain: 8, maxNodes: 1000, maxText: 10000, maxTableNodes: 5000,
} as const;

/** A problem with a formula, at a 0-based offset into the text as typed; null for a problem with the whole formula. */
export interface FormulaError { message: string; at: number | null }

/** The most characters of the person's own text a message repeats back. */
const MAX_ECHO = 40;

/** Text from the formula as a message repeats it: cut to 40 characters, with … when it was longer. */
export function echoText(text: string): string {
  const chars = Array.from(text);
  return chars.length > MAX_ECHO ? `${chars.slice(0, MAX_ECHO).join('')}…` : text;
}

/** The problem as shown to a person, with the position counted from 1. */
export function formulaErrorText(e: FormulaError): string {
  return e.at === null ? e.message : `${e.message} (at character ${e.at + 1})`;
}

/** The name of each kind of result, as people read it. */
export const FORMULA_RESULT_NAMES: Record<FormulaType, string> = {
  number: 'number',
  text: 'text',
  date: 'date',
  checkbox: 'yes/no',
};
