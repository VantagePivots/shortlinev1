import type { FormulaType } from '../types.js';

/** Bounds on what a formula may be, checked when it is read and when it is typed. */
export const FORMULA_LIMITS = { maxLength: 1000, maxNesting: 32, maxChain: 8, maxNodes: 1000, maxText: 10000 } as const;

/** A problem with a formula, at a 0-based offset into the text as typed. */
export interface FormulaError { message: string; at: number }

/** The problem as shown to a person, with the position counted from 1. */
export function formulaErrorText(e: FormulaError): string {
  return `${e.message} (at character ${e.at + 1})`;
}

/** The name of each kind of result, as people read it. */
export const FORMULA_RESULT_NAMES: Record<FormulaType, string> = {
  number: 'number',
  text: 'text',
  date: 'date',
  checkbox: 'yes/no',
};
