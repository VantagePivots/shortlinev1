import { ApiFailure } from '../api/client';
import { act, renderHook } from '@testing-library/react';
import { NOT_ON_FORM } from '@shortline/shared/forms';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import {
  FORM_CHANGED, RECORD_FIELDS_CHANGED, failureMessage, formChangedUnder, listNames, mayGoThroughAgain, maySendAgain, RECORD_CHANGED, saveFailure, saveOffer, useSaveFailure,
  type SaveFailure, type SaveOffer,
} from './saveFailure';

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

test('a save refused because the app is being seen as a role is never stuck: it offers no Reload however often it is pressed', () => {
  const seeing = new ApiFailure('forbidden', ROLE_MESSAGES.seeingAs, undefined, 403);
  const first = saveFailure(seeing, [], null);
  const second = saveFailure(seeing, [], first);
  expect([first, second]).toEqual([{ kind: 'refused', message: ROLE_MESSAGES.seeingAs, stuck: false }, { kind: 'refused', message: ROLE_MESSAGES.seeingAs, stuck: false }]);
  expect(saveOffer(second)).toEqual({ alert: ROLE_MESSAGES.seeingAs, fields: {}, tryAgain: false, reload: false, lock: false });
  expect(maySendAgain(second)).toBe(false);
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
    { alert: RECORD_CHANGED, fields: {}, tryAgain: false, reload: 'replace', lock: true }],
  ['a refusal', { kind: 'refused', message: FORBIDDEN, stuck: false },
    { alert: FORBIDDEN, fields: {}, tryAgain: false, reload: false, lock: false }],
  ['the same refusal twice', { kind: 'refused', message: FORBIDDEN, stuck: true },
    { alert: FORBIDDEN, fields: {}, tryAgain: false, reload: 'keep', lock: false }],
  ['the form changing under the page', { kind: 'formChanged', fields: { f_year: 'Enter a number' } },
    { alert: FORM_CHANGED, fields: { f_year: 'Enter a number' }, tryAgain: false, reload: 'keep', lock: false }],
];

test.each(offers)('a form offers, after %s', (_name, failure, expected) => {
  expect(saveOffer(failure)).toEqual(expected);
});

test.each([
  [[], ''], [['A'], 'A'], [['A', 'B'], 'A and B'], [['A', 'B', 'C'], 'A, B and C'], [['A', 'B', 'C', 'D', 'E'], 'A, B, C and 2 more'],
])('names %j read as %j', (names, text) => {
  expect(listNames(names)).toBe(text);
});

test('useSaveFailure: the same refusal twice is stuck; an edit, a success or a reload starts the count again', () => {
  const forbidden = new ApiFailure('forbidden', FORBIDDEN, undefined, 403);
  const { result } = renderHook(() => useSaveFailure());
  act(() => { result.current.failed(forbidden, []); });
  expect(result.current.offer).toMatchObject({ alert: FORBIDDEN, reload: false });
  act(() => { result.current.sending(); });
  expect(result.current.offer.alert).toBeNull();
  let offered: unknown;
  act(() => { offered = result.current.failed(forbidden, []); });
  expect(result.current.offer).toMatchObject({ alert: FORBIDDEN, reload: 'keep' });
  expect(offered).toEqual(result.current.offer);

  for (const reset of ['edited', 'succeeded', 'reloaded'] as const) {
    act(() => { result.current.failed(forbidden, []); });
    act(() => { result.current[reset](); });
    act(() => { result.current.failed(forbidden, []); });
    expect(result.current.failure).toEqual({ kind: 'refused', message: FORBIDDEN, stuck: false });
  }
  act(() => { result.current.edited(); });
  expect(result.current.failure).not.toBeNull();
});

const FORM_PAGE = { form: true, record: false };

test('a form page reads a field that is not on the form, or a message under a field it does not show, as the form having changed', () => {
  const notOnForm = new ApiFailure('invalid', 'Some fields need attention', { f_year: NOT_ON_FORM }, 422);
  const notShown = new ApiFailure('invalid', 'Some fields need attention', { f_year: 'Enter a number', f_notes: 'Enter text' }, 422);
  const ordinary = new ApiFailure('invalid', 'Some fields need attention', { f_year: 'Enter a number' }, 422);
  expect(formChangedUnder(notOnForm, ['f_year'])).toBe(true);
  expect(formChangedUnder(notShown, ['f_year'])).toBe(true);
  expect(formChangedUnder(ordinary, ['f_year'])).toBe(false);
  expect(formChangedUnder(new ApiFailure('forbidden', FORBIDDEN, undefined, 403), ['f_year'])).toBe(false);
  expect(formChangedUnder(new Error('boom'), ['f_year'])).toBe(false);
  // A message the person can act on stays under its input; the one saying the field left the form does not.
  expect(saveFailure(notOnForm, ['f_year'], null, FORM_PAGE)).toEqual({ kind: 'formChanged', fields: {} });
  expect(saveFailure(notShown, ['f_year'], null, FORM_PAGE)).toEqual({ kind: 'formChanged', fields: { f_year: 'Enter a number' } });
  expect(saveFailure(ordinary, ['f_year'], null, FORM_PAGE)).toEqual({ kind: 'fields', fields: { f_year: 'Enter a number' }, others: [] });
  // The record page is not a form: a message under another field is still a refusal there.
  expect(saveFailure(notShown, ['f_year'], null)).toEqual({ kind: 'fields', fields: { f_year: 'Enter a number' }, others: ['Enter text'] });
});

test('a version conflict where there is no saved record offers Reload the form, and never the record\'s Reload', () => {
  const conflict = new ApiFailure('conflict', CONFLICT, undefined, 409);
  const onNew = saveFailure(conflict, [], null, FORM_PAGE);
  expect(onNew).toEqual({ kind: 'formChanged', fields: {} });
  expect(saveOffer(onNew)).toMatchObject({ alert: FORM_CHANGED, reload: 'keep', lock: false });
  expect(saveOffer(onNew).alert).not.toContain('saved record');
  expect(saveFailure(conflict, [], null, { form: true, record: true })).toEqual({ kind: 'conflict', message: CONFLICT });
});

test('useSaveFailure on a form page sorts by the page', () => {
  const { result } = renderHook(() => useSaveFailure(FORM_PAGE));
  act(() => { result.current.failed(new ApiFailure('invalid', 'x', { f_gone: NOT_ON_FORM }, 422), ['f_year']); });
  expect(result.current.offer).toMatchObject({ alert: FORM_CHANGED, reload: 'keep' });
});

describe('a session that ended', () => {
  const ended = new ApiFailure('unauthenticated', 'Sign in to continue', undefined, 401);
  const SAID = 'Your session ended. Sign in, then try again.';

  test('is its own kind, on every page, offered as Try again with its own words', () => {
    expect(saveFailure(ended, ['f_year'], null)).toEqual({ kind: 'unauthenticated', message: SAID });
    expect(saveFailure(ended, ['f_year'], null, { form: true, record: false })).toEqual({ kind: 'unauthenticated', message: SAID });
    expect(saveOffer(saveFailure(ended, [], null))).toEqual({ alert: `Not saved. ${SAID}`, fields: {}, tryAgain: true, reload: false, lock: false });
    expect(maySendAgain({ kind: 'unauthenticated', message: SAID })).toBe(true);
    expect(mayGoThroughAgain(ended)).toBe(true);
    expect(failureMessage(ended)).toBe(SAID);
  });

  test('never counts towards the same refusal twice', () => {
    const forbidden = new ApiFailure('forbidden', FORBIDDEN, undefined, 403);
    const first = saveFailure(forbidden, [], null);
    const between = saveFailure(ended, [], first);
    expect(between.kind).toBe('unauthenticated');
    expect(saveFailure(forbidden, [], between)).toMatchObject({ kind: 'refused', stuck: false });
    expect(saveFailure(ended, [], saveFailure(ended, [], null))).toEqual({ kind: 'unauthenticated', message: SAID });
  });
});

test('a page gets one offer per failure, so a new failure can be told from the same one drawn again', () => {
  const { result, rerender } = renderHook(() => useSaveFailure());
  act(() => {
    result.current.failed(new ApiFailure('busy', BUSY, undefined, 503), []);
  });
  const offer = result.current.offer;
  rerender();
  expect(result.current.offer).toBe(offer);
  act(() => {
    result.current.failed(new ApiFailure('busy', BUSY, undefined, 503), []);
  });
  expect(result.current.offer).not.toBe(offer);
});

test('the record page, which shows every field of a saved record, names the table\'s fields and a record, never a form', () => {
  const failure: SaveFailure = { kind: 'formChanged', fields: {} };
  expect(RECORD_FIELDS_CHANGED).toBe("This table's fields have changed since you opened this record. Reload to carry on; what you typed is kept.");
  expect(saveOffer(failure, { form: true, record: true, everyField: true })).toMatchObject({ alert: RECORD_FIELDS_CHANGED, reload: 'keep' });
  expect(saveOffer(failure, { form: true, record: true })).toMatchObject({ alert: FORM_CHANGED });
  expect(saveOffer(failure, { form: true, record: false, everyField: true })).toMatchObject({ alert: FORM_CHANGED });
  const { result } = renderHook(() => useSaveFailure({ form: true, record: true, everyField: true }));
  act(() => { result.current.failed(new ApiFailure('invalid', 'x', { f_gone: NOT_ON_FORM }, 422), ['f_year']); });
  expect(result.current.offer.alert).toBe(RECORD_FIELDS_CHANGED);
});
