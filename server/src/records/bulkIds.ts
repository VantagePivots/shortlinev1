import { BULK_LIMIT, BULK_MESSAGES } from '@tabulary/shared/bulk';
import { isRecordId } from '@tabulary/shared/filter';
import { AppError } from '../errors.js';
import { notFound } from '../lib/common.js';

/**
 * The record ids of a bulk request, as given: a list of 1 to `BULK_LIMIT` ids, none twice, each the id of a record. Nothing
 * is dropped or fixed: a list that is not one of those is refused as a whole. An id that is not a record id at all is
 * answered as one that names no record (`not_found`), the same words as for one that names none. The ids are returned in
 * ascending order, the order every bulk request takes its locks in, so two requests over the same records cannot wait on each other.
 */
export function bulkIds(raw: unknown): string[] {
  return [...chosenIds(raw)].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
}

/** The ids of `bulkIds`, checked the same way and left in the order given: for a read that keeps the order the page showed. */
export function chosenIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new AppError('invalid', BULK_MESSAGES.notIds);
  if (raw.length === 0) throw new AppError('invalid', BULK_MESSAGES.none);
  if (raw.length > BULK_LIMIT) throw new AppError('invalid', BULK_MESSAGES.tooMany);
  if (!raw.every((id) => typeof id === 'string')) throw new AppError('invalid', BULK_MESSAGES.notIds);
  const ids = raw as string[];
  if (new Set(ids).size !== ids.length) throw new AppError('invalid', BULK_MESSAGES.notIds);
  if (!ids.every(isRecordId)) throw notFound();
  return ids;
}
