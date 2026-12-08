import type { RecordDto } from '@shortline/shared';
import { ApiFailure } from '../api/client';
import { sameAsSent, sendAgainIfUntouched } from './afterChange';

const refusal = new ApiFailure('conflict', 'An automation changed this record after you opened it.', undefined, 409);
const fresh = (version: number, values: RecordDto['values']): RecordDto =>
  ({ id: 'r1', version, values, label: 'Hydraulic leak', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });

test('values are compared as the server sent them: a link or a person by its id, a number by its text', () => {
  expect(sameAsSent({ id: 'm1', label: 'Old name' }, { id: 'm1', label: 'New name' })).toBe(true);
  expect(sameAsSent({ id: 'm1', label: 'Same' }, { id: 'm2', label: 'Same' })).toBe(false);
  expect(sameAsSent(12.5, 12.5)).toBe(true);
  expect(sameAsSent(12.5, '12.5')).toBe(false);
  expect(sameAsSent(null, 0)).toBe(false);
  expect(sameAsSent('2026-12-08', '2026-12-08')).toBe(true);
});

test('sent once more under the version read when the changed fields are untouched; a second refusal is not sent again', async () => {
  const read = vi.fn(async () => fresh(3, { f_hours: null, f_closed: '2026-12-08' }));
  const send = vi.fn(async (_version: number) => { throw refusal; });
  await expect(sendAgainIfUntouched(refusal, 2, { f_hours: null, f_closed: null }, ['f_hours'], read, send)).rejects.toBe(refusal);
  expect(send.mock.calls).toEqual([[3]]);
  expect(read).toHaveBeenCalledTimes(1);
});

test('the first refusal stands when a changed field moved, when the read fails, when the version did not move, and for any other failure', async () => {
  const send = vi.fn(async (version: number) => fresh(version, {}));
  const before = { f_notes: null };
  await expect(sendAgainIfUntouched(refusal, 2, before, ['f_notes'], async () => fresh(3, { f_notes: 'Closed by the office' }), send)).rejects.toBe(refusal);
  await expect(sendAgainIfUntouched(refusal, 2, before, ['f_notes'], async () => { throw new Error('offline'); }, send)).rejects.toBe(refusal);
  await expect(sendAgainIfUntouched(refusal, 2, before, ['f_notes'], async () => fresh(2, { f_notes: null }), send)).rejects.toBe(refusal);
  const busy = new ApiFailure('busy', 'Shortline is busy', undefined, 503);
  await expect(sendAgainIfUntouched(busy, 2, before, ['f_notes'], async () => fresh(3, { f_notes: null }), send)).rejects.toBe(busy);
  expect(send).not.toHaveBeenCalled();
});
