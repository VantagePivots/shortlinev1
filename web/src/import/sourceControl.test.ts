import { QueryClient } from '@tanstack/react-query';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { mockApi, mockApiGated } from '../test-utils';
import { fetchImport, importKey, SOURCE_CHANGED, type ImportViewWithSeparator } from './api';
import { loadsImport } from './fixtures';
import { heldOf, sourceControl, sourceKey, type SourcePage } from './sourceControl';

/** The same import with the file read since as its other sheet. */
const otherSheet: ImportViewWithSeparator = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } };
const checked: ImportViewWithSeparator = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0 } };
const KEY = importKey('imp1');
const BODY = { match: loadsImport.match! };
const gets = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1') && (c[1]?.method ?? 'GET') === 'GET').length;
const checks = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));

/** A page that does nothing it is asked to. */
const quiet: SourcePage = { adopt: () => {}, fileFailed: () => {}, checkFailed: () => {}, discardFailed: () => {}, go: () => {}, focus: () => {} };

/** A control for the import with a page attached that only notes what it is asked to do. */
function drawn() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(KEY, loadsImport);
  const control = sourceControl(client, loadsImport);
  const done: string[] = [];
  const failed = vi.fn<(err: unknown, current: boolean) => void>();
  const page: SourcePage = {
    adopt: (view, announce) => done.push(`adopt v${view.sourceVersion}${announce ? ', said under the list' : ''}`),
    fileFailed: () => done.push('file failed'),
    checkFailed: failed,
    discardFailed: () => done.push('discard failed'),
    go: (to) => done.push(`go ${to}`),
    focus: () => done.push('focus'),
  };
  const leave = control.attach(page, heldOf(loadsImport));
  return { client, control, done, failed, leave };
}

test('a view put under the import\'s key while a check is out, which no page has drawn when the check passes, is taken first: the older answer is not put over it, nobody is moved, and the import is read', async () => {
  const routes: Parameters<typeof mockApi>[0] = { 'POST /api/imports/imp1/check': { body: checked }, 'GET /api/imports/imp1': { body: otherSheet } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/check']);
  const { client, control, done, failed } = drawn();
  control.check(sourceKey(loadsImport), () => BODY);
  expect(control.state().out).toEqual({ what: 'check', source: sourceKey(loadsImport), orphan: false });
  client.setQueryData(KEY, otherSheet);
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  const [err, current] = failed.mock.calls[0]!;
  expect([err instanceof ApiFailure && err.code, (err as ApiFailure).message, current]).toEqual(['conflict', SOURCE_CHANGED, false]);
  expect(done).toEqual(['adopt v2, said under the list']);
  expect(gets()).toBe(1);
  expect(client.getQueryData<ImportViewWithSeparator>(KEY)).toMatchObject({ state: 'uploaded', sourceVersion: 2 });
  expect(control.state()).toMatchObject({ phase: 'sure', out: null, source: sourceKey(otherSheet), version: 2 });
  expect(checks()).toEqual([{ sourceVersion: 1, ...BODY }]);
});

test('a check refused after such a view arrived is said as made for another source, so its messages are put nowhere', async () => {
  const gate = mockApiGated({ 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.6': IMPORT_MESSAGES.matchField } } } } }, ['POST /api/imports/imp1/check']);
  const { client, control, done, failed } = drawn();
  control.check(sourceKey(loadsImport), () => BODY);
  client.setQueryData(KEY, otherSheet);
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(failed.mock.calls[0]![1]).toBe(false);
  expect(done).toEqual(['adopt v2, said under the list']);
  expect(control.state()).toMatchObject({ phase: 'sure', out: null, version: 2 });
});

test('a press for a source the import no longer shows sends nothing, and the page is given the one it shows', () => {
  mockApi({});
  const { client, control, done } = drawn();
  client.setQueryData(KEY, otherSheet);
  control.check(sourceKey(loadsImport), () => BODY);
  expect([control.state().out, checks(), done]).toEqual([null, [], ['adopt v2, said under the list']]);
  control.check(sourceKey(otherSheet), () => BODY);
  expect(checks()).toEqual([{ sourceVersion: 2, ...BODY }]);
});

test('what is out or unknown when a page is left is still so for the next page of the same import; once nothing is, nothing is remembered', async () => {
  const failing = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  const routes: Parameters<typeof mockApi>[0] = { 'PUT /api/imports/imp1/source': failing, 'GET /api/imports/imp1': failing };
  mockApi(routes);
  const { client, control, leave } = drawn();
  expect(control.ask({ sheet: 1, firstLineNames: true, separator: null })).toBe(true);
  await vi.waitFor(() => expect(control.state().phase).toBe('unsure'));
  leave();
  expect(sourceControl(client, loadsImport)).toBe(control);
  // The next page reads the import before anything can be checked.
  routes['GET /api/imports/imp1'] = { body: otherSheet };
  const adopted: number[] = [];
  const again = control.attach({ ...quiet, adopt: (view) => adopted.push(view.sourceVersion!) }, heldOf(loadsImport));
  expect(control.state()).toMatchObject({ phase: 'reading', read: 'import', doubt: true });
  await vi.waitFor(() => expect(control.state().phase).toBe('sure'));
  expect(adopted).toEqual([2]);
  again();
  expect(sourceControl(client, loadsImport)).not.toBe(control);
});

test('P-3: a check out, the page left, the cache cleared (someone signs out or in), then its answer: nothing of the import is put back', async () => {
  const gate = mockApiGated({ 'POST /api/imports/imp1/check': { body: checked }, 'GET /api/imports/imp1': { body: checked } }, ['POST /api/imports/imp1/check']);
  const { client, control, leave } = drawn();
  control.check(sourceKey(loadsImport), () => BODY);
  leave();
  client.clear();
  // The answer is taken once the check's own cancelling of reads is done: it is waited for, then what follows it.
  const cancelled = vi.spyOn(client, 'cancelQueries');
  const put = vi.spyOn(client, 'setQueryData');
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalled());
  await cancelled.mock.results[0]!.value;
  await Promise.resolve();
  await Promise.resolve();
  expect([put.mock.calls, client.getQueryData(KEY), gets(), client.getQueryCache().getAll()]).toEqual([[], undefined, 0, []]);
  // The next page of the import, under the next person, starts from what it is given.
  expect(sourceControl(client, loadsImport)).not.toBe(control);
});

test('P-3b: a control unsure of its source is not kept once the cache is cleared', async () => {
  const failing = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  mockApi({ 'PUT /api/imports/imp1/source': failing, 'GET /api/imports/imp1': failing });
  const { client, control, leave } = drawn();
  control.ask({ sheet: 1, firstLineNames: true, separator: null });
  await vi.waitFor(() => expect(control.state().phase).toBe('unsure'));
  leave();
  expect(sourceControl(client, loadsImport)).toBe(control);
  client.clear();
  const next = sourceControl(client, loadsImport);
  expect([next === control, next.state()]).toEqual([false, expect.objectContaining({ phase: 'sure', failed: 0, out: null })]);
  // The dropped control sends nothing more, whatever it is asked.
  const before = fetchMock.mock.calls.length;
  control.tryAgain();
  expect(fetchMock.mock.calls.length).toBe(before);
});

test('a control with no page drawn is dropped when its import is finished, let go, gone, or forgotten by the cache', async () => {
  const failing = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } };
  const routes: Parameters<typeof mockApi>[0] = { 'PUT /api/imports/imp1/source': failing, 'GET /api/imports/imp1': failing };
  mockApi(routes);
  /** A control left unsure, with no page drawn: it is kept. */
  const leftUnsure = async () => {
    const made = drawn();
    made.control.ask({ sheet: 1, firstLineNames: true, separator: null });
    await vi.waitFor(() => expect(made.control.state().phase).toBe('unsure'));
    made.leave();
    expect(sourceControl(made.client, loadsImport)).toBe(made.control);
    return made;
  };
  // Finished: the import is imported (its check page ran it).
  const finished = await leftUnsure();
  finished.client.setQueryData(KEY, { ...checked, state: 'imported' });
  expect(sourceControl(finished.client, loadsImport)).not.toBe(finished.control);
  // Gone: a read finds it no longer kept.
  const gone = await leftUnsure();
  routes['GET /api/imports/imp1'] = { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  await gone.client.fetchQuery({ queryKey: KEY, queryFn: () => fetchImport('imp1'), staleTime: 0 }).catch(() => null);
  expect(sourceControl(gone.client, loadsImport)).not.toBe(gone.control);
  // Forgotten: no page reads the import, and the cache lets it go.
  routes['GET /api/imports/imp1'] = failing;
  const forgotten = await leftUnsure();
  forgotten.client.removeQueries({ queryKey: KEY });
  expect(sourceControl(forgotten.client, loadsImport)).not.toBe(forgotten.control);
  // Let go: Choose another file's discard answered.
  routes['DELETE /api/imports/imp1'] = { status: 204 };
  const discarded = drawn();
  discarded.control.discard();
  discarded.leave();
  expect(sourceControl(discarded.client, loadsImport)).toBe(discarded.control);
  await vi.waitFor(() => expect(sourceControl(discarded.client, loadsImport)).not.toBe(discarded.control));
});

test('P-h: with two pages of the import drawn, leaving one does not silence the other: the check that passes moves it', async () => {
  const gate = mockApiGated({ 'POST /api/imports/imp1/check': { body: checked } }, ['POST /api/imports/imp1/check']);
  const { control, done, leave } = drawn();
  const other: string[] = [];
  const leaveOther = control.attach({ ...quiet, go: (to) => other.push(`go ${to}`) }, heldOf(loadsImport));
  control.check(sourceKey(loadsImport), () => BODY);
  leave();
  expect(control.state().out).toEqual({ what: 'check', source: sourceKey(loadsImport), orphan: false });
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(other).toEqual(['go check']));
  expect(done).toEqual([]);
  leaveOther();
});
