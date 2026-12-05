import type { FormulaFn } from '../types.js';

export interface FormulaFunction { name: FormulaFn; signature: string; describe: string; usage: string }

export const FORMULA_FUNCTIONS: readonly FormulaFunction[] = [
  { name: 'if', signature: 'if(condition, then, else)',
    describe: 'Gives the second value when the condition is yes, otherwise the third',
    usage: 'if needs three parts: a condition, then two values' },
  { name: 'isblank', signature: 'isblank(value)', describe: 'Yes when the value is blank',
    usage: 'isblank needs one value' },
  { name: 'round', signature: 'round(number, places)',
    describe: 'Rounds to that many decimal places, or to a whole number when places is left out',
    usage: 'round needs a number, and can take the number of decimal places' },
  { name: 'abs', signature: 'abs(number)', describe: 'The number without its minus sign',
    usage: 'abs needs one number' },
  { name: 'floor', signature: 'floor(number)', describe: 'Rounds down to a whole number',
    usage: 'floor needs one number' },
  { name: 'ceil', signature: 'ceil(number)', describe: 'Rounds up to a whole number',
    usage: 'ceil needs one number' },
  { name: 'min', signature: 'min(a, b, …)', describe: 'The smallest of the numbers or dates, skipping blanks',
    usage: 'min needs two or more values' },
  { name: 'max', signature: 'max(a, b, …)', describe: 'The largest of the numbers or dates, skipping blanks',
    usage: 'max needs two or more values' },
  { name: 'text', signature: 'text(value)', describe: 'The value as text: dates as YYYY-MM-DD, yes/no as Yes or No',
    usage: 'text needs one value' },
  { name: 'upper', signature: 'upper(text)', describe: 'The text in capital letters',
    usage: 'upper needs one piece of text' },
  { name: 'lower', signature: 'lower(text)', describe: 'The text in small letters',
    usage: 'lower needs one piece of text' },
  { name: 'trim', signature: 'trim(text)', describe: 'The text without spaces at either end',
    usage: 'trim needs one piece of text' },
  { name: 'len', signature: 'len(text)', describe: 'How many characters the text has',
    usage: 'len needs one piece of text' },
  { name: 'left', signature: 'left(text, count)', describe: 'The first count characters of the text',
    usage: 'left needs text and a number of characters' },
  { name: 'right', signature: 'right(text, count)', describe: 'The last count characters of the text',
    usage: 'right needs text and a number of characters' },
  { name: 'today', signature: 'today()', describe: "Today's date where your business is",
    usage: 'today takes nothing between ( and )' },
  { name: 'year', signature: 'year(date)', describe: 'The year of the date', usage: 'year needs one date' },
  { name: 'month', signature: 'month(date)', describe: 'The month of the date, 1 to 12', usage: 'month needs one date' },
  { name: 'day', signature: 'day(date)', describe: 'The day of the month, 1 to 31', usage: 'day needs one date' },
  { name: 'date', signature: 'date(year, month, day)',
    describe: 'The date with that year, month and day, or blank when there is no such date',
    usage: 'date needs three numbers: year, month and day' },
];

const NAMES: ReadonlySet<string> = new Set(FORMULA_FUNCTIONS.map((f) => f.name));

/** True for a function name exactly as stored: lower case. */
export function isFormulaFn(name: string): name is FormulaFn {
  return NAMES.has(name);
}
