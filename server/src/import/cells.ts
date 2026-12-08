// A cell of a file as it was read, before it is read as any field's value. A CSV file holds only text; a workbook
// also holds numbers (as plain decimal text), days and yes or no. An empty cell is null.
import { AppError } from '../errors.js';
import { unguarded } from '../export/csv.js';

/** A cell as a file holds it: text; a number as plain decimal text; a day; yes or no; or nothing. A CSV file holds only text. */
export type ImportCell = { t: 'text'; v: string } | { t: 'number'; v: string } | { t: 'date'; v: string } | { t: 'bool'; v: boolean } | null;
/** One line of a sheet: its number as a spreadsheet shows it (from 1), and its cells by column. */
export interface SheetLine { line: number; cells: ImportCell[] }

/**
 * Where a reader waits on something other than its own work: a turn it gives other requests, a piece of a file being
 * inflated, the stored file being fetched. `away` runs `wait` with the reading's clock stopped, so only the reader's
 * own work is timed; a pace that times a reading may refuse the file there, before waiting, once its time is used.
 */
export interface ReadPace { away<T>(wait: () => Promise<T>): Promise<T> }
/** Waits with nothing timed: a reading no one times. */
export const UNTIMED: ReadPace = { away: (wait) => wait() };

/** A file that cannot be imported, in the words that say what to do: `invalid`, 422. */
export const refuse = (message: string): AppError => new AppError('invalid', message);

/** A cell as the first lines show it and the problem file writes it: text as it is, a number as its decimal text, a day as YYYY-MM-DD, Yes or No, nothing as ''. */
export function cellText(cell: ImportCell): string {
  if (cell === null) return '';
  if (cell.t === 'bool') return cell.v ? 'Yes' : 'No';
  return cell.v;
}

/**
 * A cell's text as a value is read from it: `cellText` without white space at either end, then `unguarded`, then
 * without white space at either end again, so text the export's guard sheltered reads as the same text unguarded.
 */
export function plainText(cell: ImportCell): string {
  return unguarded(cellText(cell).trim()).trim();
}

/** Whether a line holds nothing: every cell empty or text of only white space. */
export function isBlankLine(cells: readonly ImportCell[]): boolean {
  return cells.every((c) => c === null || (c.t === 'text' && c.v.trim() === ''));
}
