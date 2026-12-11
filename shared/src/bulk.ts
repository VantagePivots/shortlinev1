import { isCalculatedFieldType } from './formula/fields.js';
import type { FieldDef } from './types.js';

// Doing one thing to many records: the rules the server enforces and the pages draw from. The records are named by their
// ids, never more than `BULK_LIMIT` in one request.

/** The most records one request, and so one selection, holds. */
export const BULK_LIMIT = 500;

export const BULK_MESSAGES = {
  none: 'Tick at least one record first',
  tooMany: `Choose up to ${BULK_LIMIT} records at a time`,
  notIds: 'That request could not be read',
  files: "Files can't be changed on many records at once",
  noField: 'Choose the field to change',
  noValue: 'Give the new value, or choose empty',
} as const;

/** What the selection says when a 501st record is ticked. */
export const SELECTION_FULL = `You can tick up to ${BULK_LIMIT} records at a time.`;

/** The records ticked, in words for the bar: `1 selected`, `3 selected`. */
export const selectedText = (n: number): string => `${n} selected`;

/** A field whose value can be given to many records at once: one a person types, picks or ticks, never a calculated field, an automatic number or files. */
export const changesInBulk = (field: FieldDef): boolean => !isCalculatedFieldType(field.type) && field.type !== 'attachment';

const records = (n: number, other: boolean): string => `${n} ${other ? 'other ' : ''}record${n === 1 ? '' : 's'}`;

/**
 * Why records can't be deleted while others link to them: `blocked` of the ticked records are linked from `seen` records
 * of `table` the reader may see and `unseen` they may not (`table` is null when they may see none). Nothing is deleted.
 */
export function linkedFromManyText(blocked: number, seen: number, table: string | null, unseen: number): string {
  const these = `${blocked} of the ticked records ${blocked === 1 ? 'is' : 'are'} linked from other records, so none of them was deleted.`;
  if (seen === 0 || table === null) return `${these} ${records(seen + unseen, false)} you can't see ${seen + unseen === 1 ? 'links' : 'link'} to ${blocked === 1 ? 'it' : 'them'}.`;
  const where = unseen === 0 ? `${records(seen, false)} in ${table}` : `${records(seen, false)} in ${table} and ${records(unseen, true)} you can't see`;
  return `${these} ${where} ${seen + unseen === 1 ? 'links' : 'link'} to ${blocked === 1 ? 'it' : 'them'}. Remove those links first.`;
}

/** The answer for a change one record stopped: nothing was changed, the record by its name, and why. */
export const stoppedAt = (label: string, why: string): string => `Nothing was changed. ${label}: ${why}`;
