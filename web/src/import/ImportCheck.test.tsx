import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { CUT_SHORT } from '../api/client';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { AuthProvider } from '../auth/AuthProvider';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { importKey, SOURCE_CHANGED, type ImportViewWithSeparator } from './api';
import { checkedImport, doneImport, importingImport, loadsImport } from './fixtures';
import { IMPORT_UNSURE, NOTHING_ADDED, POLL_MS, RUN_UNFINISHED } from './ImportCheck';
import { notAddedText } from './ImportDone';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: checkedImport },
};
const error = (status: number, code: string, message: string) => ({ status, body: { error: { code, message } } });
const posts = (path: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith(path)).map((c) => JSON.parse(String(c[1]?.body)));
const barStatus = () => document.querySelector('.import-check .design-actions [role="status"]')!;
const importButton = () => screen.getByRole('button', { name: /^Import the / });

test('the check page says how many lines are ready and how many are not, each problem by its line, and how dates and long numbers were read', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByRole('heading', { name: 'Check' })).toBeInTheDocument();
  expect(screen.getByText('3,988 lines are ready and 12 have problems.').closest('[role="status"]')).not.toBeNull();
  expect(screen.getByText('Dates written like 03/04/2025 are read month first: March 4, 2025.')).toBeInTheDocument();
  expect(screen.getByText('3 numbers had more than 6 decimal places and were rounded to 6.')).toBeInTheDocument();
  expect(within(document.querySelector('.import-problems')!).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'Line 17: Date "13/45/2025" is not a date', 'Line 301: Farm Unit "North 4O" matches no record in Farm Units', 'Line 302: Gross: This field is required']);
  expect(screen.queryByText(/^Showing the first/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Download the problem lines' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Import the 3,988 ready records' })).not.toHaveAttribute('aria-disabled');
  expect(screen.getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect(screen.getByText('loads 2025.xlsx, 4,000 lines')).toBeInTheDocument();
});

test('a check with nothing wrong shows no list and no file; one with nothing ready holds Import and says why; 100 shown of more says where the rest are', async () => {
  const clean: ImportView = { ...checkedImport, check: { ready: 4000, problemLines: 0, first: [], monthFirst: false, rounded: 0 } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: clean } });
  const first = renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('4,000 lines are ready.')).toBeInTheDocument();
  expect(document.querySelector('.import-problems')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Download the problem lines' })).not.toBeInTheDocument();
  expect(screen.queryByText(/read month first/)).not.toBeInTheDocument();
  first.unmount();

  const problems = Array.from({ length: 100 }, (_, i) => ({ line: i + 2, column: 'Date', text: 'never', message: 'is not a date' }));
  const none: ImportView = { ...checkedImport, check: { ready: 0, problemLines: 212, first: problems, monthFirst: false, rounded: 0 } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: none } });
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  expect(await screen.findByText('0 lines are ready and 212 have problems.')).toBeInTheDocument();
  expect(screen.getByText('Showing the first 100 problems. The file of problem lines has all 212 lines.')).toBeInTheDocument();
  const button = screen.getByRole('button', { name: 'Import the 0 ready records' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(barStatus()).toHaveTextContent('No line is ready to import.');
  await user.click(button);
  expect(posts('/run')).toEqual([]);
});

test('Import sends the number shown, is held and says so while it is out, and lands on the result with focus on its heading', async () => {
  const routes = { ...base, 'POST /api/imports/imp1/run': { body: doneImport } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
  expect(barStatus()).toHaveTextContent('');
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveFocus();
  expect(barStatus()).toHaveTextContent('Importing...');
  await user.click(button);
  routes['GET /api/imports/imp1'] = { body: doneImport }; // the server answers the import as imported from now on
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }]);
  expect(screen.getByText('3,988 records were added to Loads.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.getByText('12 lines had problems and were not added. Download them, fix them in the file and import it again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Download the problem lines' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Import another file' })).toHaveAttribute('href', '/tables/t12/import');
});

test('when things changed since the check nothing was added: the page says so and offers Check again, which checks the same match and shows the new answer; a busy server offers Try again', async () => {
  const fewer: ImportView = { ...checkedImport, check: { ...checkedImport.check!, ready: 3900, problemLines: 100 } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed), 'POST /api/imports/imp1/check': { body: fewer } },
    ['POST /api/imports/imp1/run', 'POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Things have changed since the check, so nothing was added. Check the file again.');
  await user.click(within(alert).getByRole('button', { name: 'Check again' }));
  expect(barStatus()).toHaveTextContent('Checking every line...');
  // The alert's button goes with it: focus is on Import, held while the check is out.
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(importButton()).toHaveFocus();
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  gate('POST /api/imports/imp1/check').release();
  expect(await screen.findByText('3,900 lines are ready and 100 have problems.')).toBeInTheDocument();
  expect(posts('/check')).toEqual([{ sourceVersion: 1, match: loadsImport.match }]);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Check' })).toHaveFocus());
  // A server that is busy: the same request can be sent again, and each failure is a new alert.
  gate('POST /api/imports/imp1/run').after = error(503, 'busy', IMPORT_MESSAGES.busy);
  await user.click(screen.getByRole('button', { name: 'Import the 3,900 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  const busy = await screen.findByRole('alert');
  expect(busy).toHaveTextContent(IMPORT_MESSAGES.busy);
  expect(busy).toHaveTextContent(NOTHING_ADDED);
  await user.click(within(busy).getByRole('button', { name: 'Try again' }));
  expect(importButton()).toHaveFocus();
  gate('POST /api/imports/imp1/run').release();
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(busy));
  expect(importButton()).toHaveFocus();
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }, { ready: 3900, sourceVersion: 1 }, { ready: 3900, sourceVersion: 1 }]);
});

test('Import refused because the file was read again since the check: the import is read again and the person is back at matching with the server\'s words', async () => {
  const reread: ImportViewWithSeparator = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } };
  const routes = { ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', SOURCE_CHANGED) };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  routes['GET /api/imports/imp1'] = { body: reread };
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Match columns' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByRole('alert')).toHaveTextContent(SOURCE_CHANGED);
  expect(screen.getByLabelText('Sheet')).toHaveValue('1');
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }]);
});

test('an answer that was lost is not left unsure: the import is read again, and the page says whether the records were added', async () => {
  // Imported after all: the result.
  const routes = { ...base, 'POST /api/imports/imp1/run': { status: 502, body: 'Bad gateway' } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  const first = renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  routes['GET /api/imports/imp1'] = { body: doneImport };
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  first.unmount();

  // Not imported: said so, with Try again.
  routes['GET /api/imports/imp1'] = { body: checkedImport };
  renderApp(<App />, '/imports/imp1/check');
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(`${NOTHING_ADDED} Something went wrong. Try again.`);
  expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Check' })).toBeInTheDocument();
});

test('when the import cannot be read after a lost answer, the page says it is not known yet and Try again sends the same import, which is added once', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/run': { status: 500, body: 'oops' } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  routes['GET /api/imports/imp1'] = { status: 500, body: 'oops' };
  gate('POST /api/imports/imp1/run').release();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(IMPORT_UNSURE);
  expect(screen.getByRole('heading', { name: 'Check' })).toBeInTheDocument();
  routes['GET /api/imports/imp1'] = { body: doneImport };
  gate('POST /api/imports/imp1/run').after = { body: doneImport };
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(importButton()).toHaveFocus();
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }, { ready: 3988, sourceVersion: 1 }]);
});

test('a refusal that sending again cannot help says so: one about the match offers the way back to matching; one about the person\'s rights offers nothing', async () => {
  mockApi({ ...base, 'POST /api/imports/imp1/run': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'newTable.name': 'A table named "Loads" already exists' } } } } });
  const first = renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('A table named "Loads" already exists');
  expect(within(alert).getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect(within(alert).queryByRole('button')).toBeNull();
  first.unmount();

  mockApi({ ...base, 'POST /api/imports/imp1/run': error(403, 'forbidden', "Your role can't add records to this table.") });
  renderApp(<App />, '/imports/imp1/check');
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  const refused = await screen.findByRole('alert');
  expect(refused).toHaveTextContent("Your role can't add records to this table.");
  expect([within(refused).queryByRole('link'), within(refused).queryByRole('button')]).toEqual([null, null]);
  expect(importButton()).toHaveFocus();
});

test('the page can be left while the import runs: it goes on, and coming back to the import shows its result', async () => {
  const routes = { ...base, 'POST /api/imports/imp1/run': { body: doneImport } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/imports/imp1/check', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  routes['GET /api/imports/imp1'] = { body: doneImport };
  gate('POST /api/imports/imp1/run').release();
  await vi.waitFor(() => expect(client.getQueryData<ImportViewWithSeparator>(importKey('imp1'))?.state).toBe('imported'));
  // The person stays where they went.
  expect(screen.getByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(posts('/run')).toHaveLength(1);
});

test('the problem file is fetched whole and saved under the server\'s name; one that did not arrive whole is not saved, and the page says so', async () => {
  const csv = '﻿Line in file,What to fix,Ticket\r\n17,"Date ""13/45/2025"" is not a date",L-00016\r\n';
  const headers = { 'Content-Disposition': 'attachment; filename="loads 2025 problems.csv"', 'X-File-Size': String(new Blob([csv]).size), 'Content-Type': 'text/csv; charset=utf-8' };
  let answer: { body: string; headers: Record<string, string> } = { body: csv, headers };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/me') return JSON.stringify(owner);
    if (path === '/api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (path === '/api/imports/imp1') return JSON.stringify(checkedImport);
    if (path === '/api/imports/imp1/problems') return { status: 200, ...answer };
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  const saved: string[] = [];
  const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
  URL.createObjectURL = () => 'blob:problems';
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push(this.download); };
  try {
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Download the problem lines' });
    await user.click(button);
    expect(await screen.findByText('The download has started.')).toBeInTheDocument();
    expect(saved).toEqual(['loads 2025 problems.csv']);
    expect(button).toHaveFocus();
    answer = { body: csv.slice(0, 20), headers };
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(CUT_SHORT);
    expect(saved).toHaveLength(1);
  } finally {
    URL.createObjectURL = originals.create;
    URL.revokeObjectURL = originals.revoke;
    HTMLAnchorElement.prototype.click = originals.click;
  }
});

test('while the problem file is fetched its button is held and says so, and a second press fetches nothing more', async () => {
  const csv = 'Line in file,What to fix\r\n';
  let release: () => void = () => undefined;
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/me') return JSON.stringify(owner);
    if (path === '/api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (path === '/api/imports/imp1') return JSON.stringify(checkedImport);
    if (path === '/api/imports/imp1/problems') {
      await new Promise<void>((resolve) => { release = resolve; });
      return { status: 200, body: csv, headers: { 'Content-Disposition': 'attachment; filename="p.csv"', 'X-File-Size': String(csv.length) } };
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
  URL.createObjectURL = () => 'blob:problems';
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = () => undefined;
  try {
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Download the problem lines' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    expect(screen.getByText('Preparing the file...')).toBeInTheDocument();
    await user.click(button);
    release();
    expect(await screen.findByText('The download has started.')).toBeInTheDocument();
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/problems'))).toHaveLength(1);
  } finally {
    URL.createObjectURL = originals.create;
    URL.revokeObjectURL = originals.revoke;
    HTMLAnchorElement.prototype.click = originals.click;
  }
});

test('the result says how many lines were not added, in the singular too, and offers no file when every line was added', async () => {
  expect(notAddedText(1)).toBe('1 line had a problem and was not added. Download it, fix it in the file and import it again.');
  expect(notAddedText(1200)).toBe('1,200 lines had problems and were not added. Download them, fix them in the file and import it again.');
  const all: ImportView = { ...doneImport, check: { ready: 4000, problemLines: 0, first: [], monthFirst: false, rounded: 0 }, result: { added: 4000, tableId: 't12', tableName: 'Loads' } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: all } });
  renderApp(<App />, '/imports/imp1/done');
  expect(await screen.findByText('4,000 records were added to Loads.')).toBeInTheDocument();
  expect(screen.queryByText(/were not added/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Download the problem lines' })).toBeNull();
});

test('an import no longer kept says so on the check and result pages; a failed read offers Try again', async () => {
  for (const from of ['/imports/imp1/check', '/imports/imp1/done']) {
    mockApi({ ...base, 'GET /api/imports/imp1': error(404, 'not_found', 'Not found') });
    const view = renderApp(<App />, from);
    expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
    view.unmount();
  }
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'GET /api/imports/imp1': error(503, 'busy', 'Busy') };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Busy');
  routes['GET /api/imports/imp1'] = { body: checkedImport };
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const heading = await screen.findByRole('heading', { name: 'Check' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('each page of an import sends a person to the step the import is at', async () => {
  for (const [body, from, heading] of [
    [loadsImport, '/imports/imp1/check', 'Match columns'], [loadsImport, '/imports/imp1/done', 'Match columns'], [checkedImport, '/imports/imp1/done', 'Match columns'],
    [doneImport, '/imports/imp1/check', 'Import finished'], [doneImport, '/imports/imp1', 'Import finished'], [checkedImport, '/imports/imp1', 'Match columns'],
  ] as const) {
    mockApi({ ...base, 'GET /api/imports/imp1': { body } });
    const view = renderApp(<App />, from);
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    view.unmount();
  }
});

/**
 * Answers as `mockApi` does from `routes`, except that a route in `raw` is answered with its body exactly as given (not
 * JSON), and a route in `held` waits for its release first.
 */
function mockRaw(routes: Parameters<typeof mockApi>[0], raw: Record<string, { status: number; body: string }>, held: string[] = []) {
  const waiting = new Map<string, () => void>();
  const early = new Set<string>();
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (held.includes(key)) {
      if (early.has(key)) early.delete(key);
      else await new Promise<void>((resolve) => { waiting.set(key, resolve); });
    }
    const exact = raw[key];
    if (exact) return exact;
    const hit = routes[key];
    if (!hit) return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
    return { status: hit.status ?? 200, body: JSON.stringify(hit.body ?? {}) };
  });
  return (key: string) => {
    const resolve = waiting.get(key);
    if (resolve) { waiting.delete(key); resolve(); } else early.add(key);
  };
}

test('an answer that is not the server\'s word (a body cut short, a proxy\'s page) is never taken for a refusal: the import is read again and says whether the records were added', async () => {
  const answers = [{ status: 200, body: '{"id":"imp1","sta' }, { status: 408, body: '<html><body>Request Timeout</body></html>' }];
  for (const answer of answers) {
    // Read again as imported: the result.
    const routes: Parameters<typeof mockApi>[0] = { ...base };
    const release = mockRaw(routes, { 'POST /api/imports/imp1/run': answer }, ['POST /api/imports/imp1/run']);
    const first = renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
    routes['GET /api/imports/imp1'] = { body: doneImport };
    release('POST /api/imports/imp1/run');
    const heading = await screen.findByRole('heading', { name: 'Import finished' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
    first.unmount();

    // Read again as checked: nothing was added, and Try again sends the run.
    routes['GET /api/imports/imp1'] = { body: checkedImport };
    const again = renderApp(<App />, '/imports/imp1/check');
    await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
    release('POST /api/imports/imp1/run');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`${NOTHING_ADDED} Something went wrong. Try again.`);
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(alert).queryByRole('link')).toBeNull();
    again.unmount();
  }
  // Each run was followed by a read of the import.
  expect(fetchMock.mock.calls.filter((c) => (c[1]?.method ?? 'GET') === 'GET' && String(c[0]).endsWith('/api/imports/imp1')).length).toBeGreaterThanOrEqual(4);
});

test('a running import holds Import and says so, offers no way back to matching, and is read again until it ends; then its result, with focus', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'GET /api/imports/imp1': { body: importingImport } };
    mockApi(routes);
    renderApp(<App />, '/imports/imp1/check');
    const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(barStatus()).toHaveTextContent('Importing...');
    expect(screen.queryByRole('link', { name: 'Back to matching' })).toBeNull();
    const reads = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length;
    const before = reads();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await vi.waitFor(() => expect(reads()).toBe(before + 1));
    expect(screen.getByRole('heading', { name: 'Check' })).toBeInTheDocument();
    routes['GET /api/imports/imp1'] = { body: doneImport };
    await vi.advanceTimersByTimeAsync(POLL_MS);
    const heading = await screen.findByRole('heading', { name: 'Import finished' });
    await vi.waitFor(() => expect(heading).toHaveFocus());
    expect(posts('/run')).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('a running import found stopped short says nothing was added and frees Import; a failed read of it says so, and Try again reads it, never sending the run', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'GET /api/imports/imp1': { body: importingImport } };
    mockApi(routes);
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
    routes['GET /api/imports/imp1'] = { status: 503, body: { error: { code: 'busy', message: 'Busy' } } };
    await vi.advanceTimersByTimeAsync(POLL_MS);
    const unsure = await screen.findByRole('alert');
    expect(unsure).toHaveTextContent(IMPORT_UNSURE);
    expect(barStatus()).toHaveTextContent('Importing...');
    routes['GET /api/imports/imp1'] = { body: checkedImport };
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const stopped = await screen.findByRole('alert');
    expect(stopped).toHaveTextContent(RUN_UNFINISHED);
    expect(screen.getByRole('button', { name: 'Import the 3,988 ready records' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('link', { name: 'Back to matching' })).toBeInTheDocument();
    expect(posts('/run')).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('an import that is running sends the person from its other pages to the check page', async () => {
  for (const from of ['/imports/imp1', '/imports/imp1/done']) {
    mockApi({ ...base, 'GET /api/imports/imp1': { body: importingImport } });
    const view = renderApp(<App />, from);
    expect(await screen.findByRole('heading', { name: 'Check' })).toBeInTheDocument();
    expect(barStatus()).toHaveTextContent('Importing...');
    view.unmount();
  }
});

test('a run outlives its page: left and come back, Import is held and says so, one run was sent, and its answer takes the person to the result', async () => {
  const routes = { ...base, 'POST /api/imports/imp1/run': { body: doneImport } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: ['/imports/imp1/check'] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  expect(screen.queryByRole('link', { name: 'Back to matching' })).toBeNull();
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  await router.navigate('/imports/imp1/check');
  const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(barStatus()).toHaveTextContent('Importing...');
  await user.click(button);
  expect(posts('/run')).toHaveLength(1);
  routes['GET /api/imports/imp1'] = { body: doneImport };
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(posts('/run')).toHaveLength(1);
});

test('a conflict that is not about the check (someone changing the app) offers Try again for the import, not Check again', async () => {
  const message = 'Someone else is changing this app. Try again.';
  mockApi({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', message) });
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(message);
  expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(within(alert).queryByRole('button', { name: 'Check again' })).toBeNull();
});

test('Check again refused because the match no longer holds says so with the way back to matching', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed),
    'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'match.4': IMPORT_MESSAGES.matchField } } } } },
  ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Check again' }));
  const refused = await screen.findByRole('alert');
  expect(refused).toHaveTextContent(IMPORT_MESSAGES.matchField);
  expect(within(refused).getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect(importButton()).toHaveFocus();
});

test('a session that ended during Import or Check again shows no alert of the page\'s own, and nothing more is sent', async () => {
  const signedOut = error(401, 'unauthenticated', 'Sign in');
  mockApi({ ...base, 'POST /api/imports/imp1/run': signedOut });
  const first = renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await vi.waitFor(() => expect(posts('/run')).toHaveLength(1));
  await vi.waitFor(() => expect(barStatus()).toHaveTextContent(''));
  expect(document.querySelector('.import-check .design-actions [role="alert"]')).toBeNull();
  expect(posts('/run')).toHaveLength(1);
  first.unmount();

  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed), 'POST /api/imports/imp1/check': signedOut },
    ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Check again' }));
  await vi.waitFor(() => expect(posts('/check')).toHaveLength(1));
  await vi.waitFor(() => expect(barStatus()).toHaveTextContent(''));
  expect(document.querySelector('.import-check .design-actions [role="alert"]')).toBeNull();
});

test('an import answered as imported with no result is a failed read, offered again', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'GET /api/imports/imp1': { body: { ...doneImport, result: null } } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1/done');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
  routes['GET /api/imports/imp1'] = { body: doneImport };
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('3,988 records were added to Loads.')).toBeInTheDocument();
});
