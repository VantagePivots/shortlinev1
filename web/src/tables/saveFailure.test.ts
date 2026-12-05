import { ApiFailure } from '../api/client';
import { saveFailure, saveOffer, type SaveFailure, type SaveOffer } from './saveFailure';

const BUSY = 'Someone else is changing this app. Try again.';
const OFFLINE = "Can't reach Shortline. Check your connection and try again.";
const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
const FORBIDDEN = "You don't have access to this app";

test.each([
  ['busy', new ApiFailure('busy', BUSY, undefined, 503), { kind: 'retry', message: BUSY }],
  ['a lost connection', new ApiFailure('invalid', OFFLINE), { kind: 'retry', message: OFFLINE }],
  ['a server fault', new ApiFailure('invalid', 'Something went wrong. Try again.', undefined, 500), { kind: 'retry', message: 'Something went wrong. Try again.' }],
  ['too many requests', new ApiFailure('rate_limited', 'Slow down', undefined, 429), { kind: 'retry', message: 'Slow down' }],
  ['a version conflict', new ApiFailure('conflict', CONFLICT, undefined, 409), { kind: 'conflict', message: CONFLICT }],
  ['no access', new ApiFailure('forbidden', FORBIDDEN, undefined, 403), { kind: 'refused', message: FORBIDDEN, stuck: false }],
  ['gone', new ApiFailure('not_found', 'Not found', undefined, 404), { kind: 'refused', message: 'Not found', stuck: false }],
  ['a 422 about another field', new ApiFailure('invalid', 'Some fields need attention', { f_other: 'This field is required' }, 422),
    { kind: 'refused', message: 'This field is required', stuck: false }],
  ['a 422 with no field messages', new ApiFailure('invalid', 'Reload the record and try again', undefined, 422),
    { kind: 'refused', message: 'Reload the record and try again', stuck: false }],
  ['a 422 about this field', new ApiFailure('invalid', 'Some fields need attention', { f_year: 'Enter a number', f_other: 'Pick a record from the list' }, 422),
    { kind: 'fields', fields: { f_year: 'Enter a number' }, others: ['Pick a record from the list'] }],
  ['not an ApiFailure', new Error('boom'), { kind: 'retry', message: 'Something went wrong. Try again.' }],
] as const)('%s', (_name, err, expected) => {
  expect(saveFailure(err, ['f_year'], null)).toEqual(expected);
});

test('refused twice in a row the same way is stuck; a different refusal or anything between is not', () => {
  const forbidden = new ApiFailure('forbidden', FORBIDDEN, undefined, 403);
  const first = saveFailure(forbidden, [], null);
  expect(saveFailure(forbidden, [], first)).toEqual({ kind: 'refused', message: FORBIDDEN, stuck: true });
  expect(saveFailure(new ApiFailure('not_found', 'Not found', undefined, 404), [], first)).toMatchObject({ stuck: false });
  expect(saveFailure(forbidden, [], { kind: 'retry', message: BUSY })).toMatchObject({ stuck: false });
});

const offers: [string, SaveFailure | null, SaveOffer][] = [
  ['no failure', null, { alert: null, fields: {}, tryAgain: false, reload: false, lock: false }],
  ['field messages', { kind: 'fields', fields: { f_year: 'Enter a number' }, others: [] },
    { alert: null, fields: { f_year: 'Enter a number' }, tryAgain: false, reload: false, lock: false }],
  ['field messages with others', { kind: 'fields', fields: { f_year: 'Enter a number' }, others: ['A', 'B'] },
    { alert: 'A B', fields: { f_year: 'Enter a number' }, tryAgain: false, reload: false, lock: false }],
  ['a save that may work again', { kind: 'retry', message: BUSY },
    { alert: `Not saved. ${BUSY}`, fields: {}, tryAgain: true, reload: false, lock: false }],
  ['a version conflict', { kind: 'conflict', message: CONFLICT },
    { alert: CONFLICT, fields: {}, tryAgain: false, reload: true, lock: true }],
  ['a refusal', { kind: 'refused', message: FORBIDDEN, stuck: false },
    { alert: FORBIDDEN, fields: {}, tryAgain: false, reload: false, lock: false }],
  ['the same refusal twice', { kind: 'refused', message: FORBIDDEN, stuck: true },
    { alert: FORBIDDEN, fields: {}, tryAgain: false, reload: true, lock: false }],
];

test.each(offers)('a form offers, after %s', (_name, failure, expected) => {
  expect(saveOffer(failure)).toEqual(expected);
});
