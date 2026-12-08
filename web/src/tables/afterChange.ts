import type { CellValue, RecordDto } from '@shortline/shared';
import { ApiFailure } from '../api/client';
import { sameValue } from './values';

/**
 * Two values as the server sent them: a number by its text, a link or a person by its id, files by their ids, anything
 * else as it is.
 */
export function sameAsSent(a: CellValue, b: CellValue): boolean {
  if (typeof a === 'number' || typeof b === 'number') return typeof a === typeof b && String(a) === String(b);
  return sameValue(a, b);
}

/**
 * After a save refused because the record changed since the page read it: reads the record again and, when it has moved
 * on and every field the person changed still holds what the page had read (`before`), sends the same save once more
 * under the version just read (an automation, say, changed other fields of the record after the person's last save).
 * Otherwise, or when the read fails, the first refusal stands and is thrown as it was. The second send is never retried.
 */
export async function sendAgainIfUntouched<T>(
  refusal: unknown,
  sentVersion: number,
  before: Readonly<Record<string, CellValue>>,
  changed: readonly string[],
  read: () => Promise<RecordDto>,
  send: (version: number) => Promise<T>,
): Promise<T> {
  if (!(refusal instanceof ApiFailure) || refusal.code !== 'conflict') throw refusal;
  let fresh: RecordDto;
  try {
    fresh = await read();
  } catch {
    throw refusal;
  }
  // A read that does not show the record moved on gives nothing new to send under.
  if (typeof fresh?.version !== 'number' || !(fresh.version > sentVersion) || typeof fresh.values !== 'object' || fresh.values === null) throw refusal;
  const values = fresh.values;
  if (!changed.every((id) => sameAsSent(before[id] ?? null, values[id] ?? null))) throw refusal;
  return send(fresh.version);
}
