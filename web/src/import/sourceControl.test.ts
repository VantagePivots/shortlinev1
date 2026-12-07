import { QueryClient } from '@tanstack/react-query';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { mockApi, mockApiGated } from '../test-utils';
import { importKey, SOURCE_CHANGED, type ImportViewWithSeparator } from './api';
import { loadsImport } from './fixtures';
import { heldOf, sourceControl, sourceKey, type SourcePage } from './sourceControl';

/** The same import with the file read since as its other sheet. */
const otherSheet: ImportViewWithSeparator = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } };
const checked: ImportViewWithSeparator = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0 } };
const KEY = importKey('imp1');
const BODY = { match: loadsImport.match! };
const gets = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1') && (c[1]?.method ?? 'GET') === 'GET').length;
const checks = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));

/** A control for the import with a page attached that only notes what it is asked to do. */
function drawn() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(KEY, loadsImport);
  const control = sourceControl(client, loadsImport);
  const done: string[] = [];
  const page: SourcePage = {
    adopt: (view, announce) => done.push(`adopt v${view.sourceVersion}${announce ? ', said under the list' : ''}`),
    fileFailed: () => done.push('file failed'),
    go: (to) => done.push(`go ${to}`),
    focus: () => done.push('focus'),
  };
  const leave = control.attach(page, heldOf(loadsImport));
  return { client, control, done, leave };
}

test('a view put under the import\'s key while a check is out, which no page has drawn when the check passes, is taken first: the older answer is not put over it, nobody is moved, and the import is read', async () => {
  const routes: Parameters<typeof mockApi>[0] = { 'POST /api/imports/imp1/check': { body: checked }, 'GET /api/imports/imp1': { body: otherSheet } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/check']);
  const { client, control, done } = drawn();
  const failed = vi.fn();
  control.check(sourceKey(loadsImport), () => BODY, failed);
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
  const { client, control, done } = drawn();
  const failed = vi.fn();
  control.check(sourceKey(loadsImport), () => BODY, failed);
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
  control.check(sourceKey(loadsImport), () => BODY, vi.fn());
  expect([control.state().out, checks(), done]).toEqual([null, [], ['adopt v2, said under the list']]);
  control.check(sourceKey(otherSheet), () => BODY, vi.fn());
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
  const again = control.attach({ adopt: (view) => adopted.push(view.sourceVersion!), fileFailed: () => {}, go: () => {}, focus: () => {} }, heldOf(loadsImport));
  expect(control.state()).toMatchObject({ phase: 'reading', read: 'import', doubt: true });
  await vi.waitFor(() => expect(control.state().phase).toBe('sure'));
  expect(adopted).toEqual([2]);
  again();
  expect(sourceControl(client, loadsImport)).not.toBe(control);
});
