import { StrictMode } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { defaultScheduler, notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { IMPORT_LIMITS, IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { CUT_SHORT } from '../api/client';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { AuthProvider } from '../auth/AuthProvider';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { importKey } from './api';
import { checkedImport, doneImport, importingImport, loadsImport } from './fixtures';
import { runUnsureState } from './kept';
import { IMPORT_UNSURE, NOTHING_ADDED, POLL_MS, RUN_UNFINISHED } from './ImportCheck';
import { notAddedText, problemsKeptUntilText } from './ImportDone';

// The run is a mutation, whose news reaches the page in a batch the query library schedules after a timeout by default:
// here it is scheduled as a microtask, so it lands inside the act() of the press that caused it.
beforeAll(() => notifyManager.setScheduler(queueMicrotask));
afterAll(() => notifyManager.setScheduler(defaultScheduler));

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: checkedImport },
};
const error = (status: number, code: string, message: string) => ({ status, body: { error: { code, message } } });
const posts = (path: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith(path)).map((c) => JSON.parse(String(c[1]?.body)));
const barStatus = () => document.querySelector('.import-check .design-actions [role="status"]')!;
const importButton = () => screen.getByRole('button', { name: /^Import the / });

/**
 * Fake timers with no real time under them: the 3 s poll moves only when a test moves it. React's own scheduler
 * (`setImmediate`) stays real. Testing Library's waits move fake timers only where a `jest` global says they are fake, so
 * one is given for as long as they are; `realTimers` takes it away again.
 */
function plainFakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  (globalThis as { jest?: unknown }).jest = { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) };
}
function realTimers() {
  delete (globalThis as { jest?: unknown }).jest;
  vi.useRealTimers();
}
/**
 * Under those timers: what `check` finds once the answers out have landed. A mocked answer's body is read on the event
 * loop's own turns (`setImmediate`, left real), which a wait on fake timers never gives; so this waits turn by turn,
 * counted, never by time.
 */
async function afterTurns<T>(check: () => T): Promise<T> {
  for (let turn = 0; turn < 50; turn += 1) {
    try {
      return check();
    } catch {
      await act(() => new Promise<void>((resolve) => { setImmediate(resolve); }));
    }
  }
  return check();
}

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

test('the check page says how many automations the import can set off, with their names when the server gives them, and nothing when there are none', async () => {
  const one: ImportView = { ...checkedImport, check: { ...checkedImport.check!, automationCount: 1, automations: ['Add a load to its farm unit\'s inventory'] } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: one } });
  const first = renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('Importing these lines can set off 1 automation: Add a load to its farm unit\'s inventory.')).toBeInTheDocument();
  first.unmount();

  const two: ImportView = { ...checkedImport, check: { ...checkedImport.check!, automationCount: 2, automations: ['Add net to inventory', 'Tell the office'] } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: two } });
  const second = renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('Importing these lines can set off 2 automations: Add net to inventory, Tell the office.')).toBeInTheDocument();
  second.unmount();

  // To someone who does not design the app the server sends the count alone.
  const counted: ImportView = { ...checkedImport, check: { ...checkedImport.check!, automationCount: 2, automations: [] } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: counted } });
  const third = renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('Importing these lines can set off 2 automations.')).toBeInTheDocument();
  third.unmount();

  mockApi(base);
  renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('3,988 lines are ready and 12 have problems.')).toBeInTheDocument();
  expect(screen.queryByText(/^Importing these lines can set off/)).not.toBeInTheDocument();
});

test('a check with nothing wrong shows no list and no file; one with nothing ready offers no Import and says why; 100 shown of more says where the rest are', async () => {
  const clean: ImportView = { ...checkedImport, check: { ready: 4000, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: clean } });
  const first = renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('4,000 lines are ready.')).toBeInTheDocument();
  expect(document.querySelector('.import-problems')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Download the problem lines' })).not.toBeInTheDocument();
  expect(screen.queryByText(/read month first/)).not.toBeInTheDocument();
  first.unmount();

  const problems = Array.from({ length: 100 }, (_, i) => ({ line: i + 2, column: 'Date', text: 'never', message: 'is not a date' }));
  const none: ImportView = { ...checkedImport, check: { ready: 0, problemLines: 212, first: problems, monthFirst: false, rounded: 0, automationCount: 0, automations: [] } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: none } });
  renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('0 lines are ready and 212 have problems.')).toBeInTheDocument();
  expect(screen.getByText('Showing the first 100 problems. The file of problem lines has all 212 lines.')).toBeInTheDocument();
  // The server would refuse a run with no ready line: the page offers none, and the ways on are matching again or the file of problem lines.
  expect(screen.queryByRole('button', { name: /^Import the / })).toBeNull();
  expect(barStatus()).toHaveTextContent('No line is ready to import.');
  expect(screen.getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect(screen.getByRole('button', { name: 'Download the problem lines' })).toBeInTheDocument();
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
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }]);
  expect(screen.getByText('3,988 records were added to Loads.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.getByText('12 lines had problems and were not added. Download them, fix them in the file and import it again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Download the problem lines' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Import another file' })).toHaveAttribute('href', '/tables/t12/import');
});

test('an Import the server takes thirty-one seconds to answer is shown as done, not as a lost connection', async () => {
  plainFakeTimers();
  try {
    const routes = { ...base, 'POST /api/imports/imp1/run': { body: doneImport } };
    const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
    renderApp(<App />, '/imports/imp1/check');
    const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
    await act(async () => { button.click(); });
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(screen.queryByText("Can't reach Shortline. Check your connection and try again.")).toBeNull();
    routes['GET /api/imports/imp1'] = { body: doneImport };
    gate('POST /api/imports/imp1/run').release();
    expect(await afterTurns(() => screen.getByRole('heading', { name: 'Import finished' }))).toBeInTheDocument();
    expect(screen.queryByText("Can't reach Shortline. Check your connection and try again.")).toBeNull();
  } finally {
    realTimers();
  }
});

test('a run the server finds no line ready for says so in its words and offers the way back to matching, never a retry that cannot work', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.noneReady) }, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('No line of this file is ready to import. Fix the file or the matching and check it again.');
  expect(within(alert).getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect([within(alert).queryByRole('button', { name: 'Try again' }), within(alert).queryByRole('button', { name: 'Check again' })]).toEqual([null, null]);
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }]);
});

test('when things changed since the check nothing was added: the page says so and offers Check again, which checks the same match and shows the new answer; a busy server offers Try again', async () => {
  const fewer: ImportView = { ...checkedImport, check: { ...checkedImport.check!, ready: 3900, problemLines: 100 } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed), 'POST /api/imports/imp1/check': { body: fewer } },
    ['POST /api/imports/imp1/run', 'POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Things have changed since the check, so nothing was added. Check the file again.');
  await user.click(within(alert).getByRole('button', { name: 'Check again' }));
  expect(barStatus()).toHaveTextContent('Checking every line...');
  // The alert stays through the check and its button is held, still holding focus; Import is held too.
  expect(screen.getByRole('alert')).toBe(alert);
  expect(within(alert).getByRole('button', { name: 'Check again' })).toHaveAttribute('aria-disabled', 'true');
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  await act(async () => { gate('POST /api/imports/imp1/check').release(); });
  expect(await screen.findByText('3,900 lines are ready and 100 have problems.')).toBeInTheDocument();
  expect(posts('/check')).toEqual([{ sourceVersion: 1, match: loadsImport.match }]);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(() => vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Check' })).toHaveFocus()));
  // A server that is busy: the same request can be sent again, and each failure is a new alert.
  gate('POST /api/imports/imp1/run').after = error(503, 'busy', IMPORT_MESSAGES.busy);
  await user.click(screen.getByRole('button', { name: 'Import the 3,900 ready records' }));
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  const busy = await screen.findByRole('alert');
  expect(busy).toHaveTextContent(IMPORT_MESSAGES.busy);
  expect(busy).toHaveTextContent(NOTHING_ADDED);
  await user.click(within(busy).getByRole('button', { name: 'Try again' }));
  expect(importButton()).toHaveFocus();
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  await act(() => vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(busy)));
  expect(importButton()).toHaveFocus();
  expect(posts('/run')).toEqual([{ ready: 3988, sourceVersion: 1 }, { ready: 3900, sourceVersion: 1 }, { ready: 3900, sourceVersion: 1 }]);
});

test('Import refused because the file was read again since the check: the import is read again and the person is back at matching with the server\'s words', async () => {
  const reread: ImportView = { ...loadsImport, sourceVersion: 2, source: { ...loadsImport.source, sheet: 1 } };
  const routes = { ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.sourceChanged) };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  routes['GET /api/imports/imp1'] = { body: reread };
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Match columns' });
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
  expect(screen.getByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.sourceChanged);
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
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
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

/**
 * Answers each request by its key ("METHOD /path") with the handler's answer: a status and a body sent as it is, or
 * `null` for a connection that was lost. Anything without a handler is answered from `routes`. A key in `held` waits for
 * its release first.
 */
function mockByHand(routes: Parameters<typeof mockApi>[0], hand: Record<string, () => { status: number; body: string } | null>, held: string[] = []) {
  const waiting = new Map<string, () => void>();
  const early = new Set<string>();
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (held.includes(key)) {
      if (early.has(key)) early.delete(key);
      else await new Promise<void>((resolve) => { waiting.set(key, resolve); });
    }
    const handler = hand[key];
    if (handler) {
      const answer = handler();
      if (answer === null) throw new TypeError('Failed to fetch');
      return answer;
    }
    const hit = routes[key];
    if (!hit) return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
    return { status: hit.status ?? 200, body: JSON.stringify(hit.body ?? {}) };
  });
  return (key: string) => {
    const resolve = waiting.get(key);
    if (resolve) { waiting.delete(key); resolve(); } else early.add(key);
  };
}
const json = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });
const readAlert = () => screen.getByText(IMPORT_UNSURE);
const readButton = () => screen.getByRole('button', { name: 'Try again' });

test('when the run\'s answer is garbled and the import cannot be read, only a read is offered, Import is held until one succeeds, and one run is sent in all', async () => {
  let read: () => { status: number; body: string } | null = () => ({ status: 500, body: 'oops' });
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 200, body: '{"id":"imp1","sta' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  read = () => json(checkedImport);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => ({ status: 500, body: 'oops' });
  release('POST /api/imports/imp1/run');
  const first = await screen.findByText(IMPORT_UNSURE);
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  expect(screen.queryByRole('link', { name: 'Back to matching' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  // A read that fails again: a fresh alert beside the same button, which keeps focus.
  const again = readButton();
  await user.click(again);
  await act(() => vi.waitFor(() => expect(readAlert()).not.toBe(first)));
  expect(readButton()).toBe(again);
  expect(again).toHaveFocus();
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  // A read that says the import is as checked: nothing was added, and Import is free.
  read = () => json(checkedImport);
  await user.click(again);
  const said = await screen.findByText(NOTHING_ADDED);
  expect(said.closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByText(IMPORT_UNSURE)).toBeNull();
  expect(importButton()).toHaveFocus();
  expect(importButton()).not.toHaveAttribute('aria-disabled');
  expect(posts('/run')).toHaveLength(1);
});

test('a conflict not about the check whose import cannot be read offers only a read, and a read that finds it imported shows the result; one run in all', async () => {
  let read: () => { status: number; body: string } | null = () => json(checkedImport);
  const release = mockByHand(base, {
    'POST /api/imports/imp1/run': () => ({ status: 409, body: JSON.stringify({ error: { code: 'conflict', message: 'Someone else is changing this app. Try again.' } }) }),
    'GET /api/imports/imp1': () => read(),
  }, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => null;
  release('POST /api/imports/imp1/run');
  await screen.findByText(IMPORT_UNSURE);
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  await user.click(readButton());
  await act(() => vi.waitFor(() => expect(readButton()).not.toHaveAttribute('aria-disabled')));
  expect(screen.getByText(IMPORT_UNSURE)).toBeInTheDocument();
  read = () => json(doneImport);
  await user.click(readButton());
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
  expect(posts('/run')).toHaveLength(1);
});

test('a read again answered "not found" over the drawn check says the import is no longer kept, in the server\'s words, with the way to the table: no Try again that answers the same for ever', async () => {
  let read: () => { status: number; body: string } | null = () => json(checkedImport);
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 502, body: '<html>Bad gateway</html>' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => ({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }) });
  release('POST /api/imports/imp1/run');
  const gone = await screen.findByText(IMPORT_MESSAGES.gone);
  expect(gone.closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByText(IMPORT_UNSURE)).toBeNull();
  expect(screen.queryByText('Not found')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Check' })).toBeInTheDocument();
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  expect(importButton()).toHaveFocus();
  expect(posts('/run')).toHaveLength(1);
});

test('an alert from before goes when the import is found running by another read: no way back to matching, and no second Try again', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/run': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'newTable.name': 'A table named "Loads" already exists' } } } } };
  mockApi(routes);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/imports/imp1/check', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
  routes['GET /api/imports/imp1'] = { body: importingImport };
  await act(() => client.refetchQueries({ queryKey: importKey('imp1') }));
  await act(() => vi.waitFor(() => expect(barStatus()).toHaveTextContent('Importing...')));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Back to matching' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('two presses in the same moment send one run', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': { body: doneImport } }, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
  await act(async () => {
    button.click();
    button.click();
  });
  await act(() => vi.waitFor(() => expect(posts('/run')).toHaveLength(1)));
  await act(() => vi.waitFor(() => expect(barStatus()).toHaveTextContent('Importing...')));
  gate('POST /api/imports/imp1/run').release();
  await screen.findByRole('heading', { name: 'Import finished' });
  expect(posts('/run')).toHaveLength(1);
});

test('a run answered as imported with no result lands on the result page\'s read failure with focus on its heading', async () => {
  let read = () => json(checkedImport);
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 200, body: '{"id":' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => json({ ...doneImport, result: null });
  release('POST /api/imports/imp1/run');
  const heading = await screen.findByRole('heading', { name: 'Import' });
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
  expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
});

test('a refusal that sending again cannot help says so: one about the match offers the way back to matching once; a 404 says the import is no longer kept; one about the person\'s rights offers nothing', async () => {
  mockApi({ ...base, 'POST /api/imports/imp1/run': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'newTable.name': 'A table named "Loads" already exists' } } } } });
  const first = renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('A table named "Loads" already exists');
  expect(within(alert).getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect(within(alert).queryByRole('button')).toBeNull();
  // One way back: the alert's, beside the words that say why; the page's own is not drawn beside it.
  expect(screen.getAllByRole('link', { name: 'Back to matching' })).toHaveLength(1);
  first.unmount();

  // A 404: the import is no longer kept. The server's bare words are never shown; the page says so, as its read does.
  const routes404: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/run': error(404, 'not_found', 'Not found') };
  mockApi(routes404);
  const gone = renderApp(<App />, '/imports/imp1/check');
  const press = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
  routes404['GET /api/imports/imp1'] = error(404, 'not_found', 'Not found');
  await user.click(press);
  expect((await screen.findByText(IMPORT_MESSAGES.gone)).closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByText(/Not found/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Open Loads' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Back to matching' })).toBeNull();
  gone.unmount();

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
  await act(() => vi.waitFor(() => expect(client.getQueryData<ImportView>(importKey('imp1'))?.state).toBe('imported')));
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

test('the problem file has one address per import: the import is read first, so a check made since elsewhere is shown, and the file handed over is that check\'s', async () => {
  const csv = 'Line in file,What to fix\r\n';
  const since: ImportView = { ...checkedImport, check: { ready: 3993, problemLines: 7, first: [{ line: 17, column: 'Date', text: '13/45/2025', message: IMPORT_MESSAGES.notDate }], monthFirst: true, rounded: 3, automationCount: 0, automations: [] } };
  let read = checkedImport;
  const order: string[] = [];
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/me') return JSON.stringify(owner);
    if (path === '/api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (path === '/api/imports/imp1') {
      order.push('import');
      return JSON.stringify(read);
    }
    if (path === '/api/imports/imp1/problems') {
      order.push('problems');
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
    expect(screen.getByText('3,988 lines are ready and 12 have problems.')).toBeInTheDocument();
    // Checked again in another tab: the one address now serves that check's file.
    read = since;
    order.length = 0;
    await user.click(button);
    expect(await screen.findByText('The download has started.')).toBeInTheDocument();
    expect(order).toEqual(['import', 'problems']);
    expect(screen.getByText('3,993 lines are ready and 7 have problems.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import the 3,993 ready records' })).toBeInTheDocument();
    expect(button).toHaveFocus();
  } finally {
    URL.createObjectURL = originals.create;
    URL.revokeObjectURL = originals.revoke;
    HTMLAnchorElement.prototype.click = originals.click;
  }
});

test('the result says how many lines were not added, in the singular too, and offers no file when every line was added', async () => {
  expect(notAddedText(1)).toBe('1 line had a problem and was not added. Download it, fix it in the file and import it again.');
  expect(notAddedText(1200)).toBe('1,200 lines had problems and were not added. Download them, fix them in the file and import it again.');
  const all: ImportView = { ...doneImport, check: { ready: 4000, problemLines: 0, first: [], monthFirst: false, rounded: 0, automationCount: 0, automations: [] }, result: { added: 4000, tableId: 't12', tableName: 'Loads' } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: all } });
  renderApp(<App />, '/imports/imp1/done');
  expect(await screen.findByText('4,000 records were added to Loads.')).toBeInTheDocument();
  expect(screen.queryByText(/were not added/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Download the problem lines' })).toBeNull();
});

test('the result says until when at the latest the lines with problems can be downloaded, in the server\'s words, and that five more uploads remove them sooner; nothing of it when the server gives no time', async () => {
  const sentence = 'The lines with problems can be downloaded until 2026-12-09 14:05 at the latest. Uploading five more files removes them sooner.';
  expect(problemsKeptUntilText('2026-12-09 14:05')).toBe(sentence);
  for (const [until, shown] of [['2026-12-09 14:05', true], [null, false]] as const) {
    const view: ImportView = { ...doneImport, problemsKeptUntil: until };
    mockApi({ ...base, 'GET /api/imports/imp1': { body: view } });
    const page = renderApp(<App />, '/imports/imp1/done');
    await screen.findByText(notAddedText(12));
    expect(screen.queryByText(/can be downloaded until/)?.textContent ?? null).toBe(shown ? sentence : null);
    page.unmount();
  }
});

test('an import no longer kept says so on the check and result pages; a failed read offers Try again', async () => {
  // The server's sentence, with its caution: a finished import's records are already in the table.
  expect(IMPORT_MESSAGES.gone).toBe('This import is no longer kept. If it was finished, its records are already in the table; upload the file again only if it was not.');
  for (const from of ['/imports/imp1', '/imports/imp1/check', '/imports/imp1/done']) {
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
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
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
    await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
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
  plainFakeTimers();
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
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await act(() => vi.waitFor(() => expect(reads()).toBe(before + 1)));
    expect(screen.getByRole('heading', { name: 'Check' })).toBeInTheDocument();
    routes['GET /api/imports/imp1'] = { body: doneImport };
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    const heading = await screen.findByRole('heading', { name: 'Import finished' });
    await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
    expect(posts('/run')).toEqual([]);
  } finally {
    realTimers();
  }
});

test('Import answered that the import is being added (a press during another run\'s reading of the file) follows that run: Importing..., Import held, never that no record was added; then its result', async () => {
  plainFakeTimers();
  try {
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.importing) };
    mockApi(routes);
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
    // The other run is still reading the file: the import still reads as checked.
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(barStatus()).toHaveTextContent('Importing...');
    expect(importButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('alert')).toBeNull();
    // It has begun adding; then it is done.
    routes['GET /api/imports/imp1'] = { body: importingImport };
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await act(() => vi.waitFor(() => expect(barStatus()).toHaveTextContent('Importing...')));
    expect(screen.queryByRole('alert')).toBeNull();
    routes['GET /api/imports/imp1'] = { body: doneImport };
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    const heading = await screen.findByRole('heading', { name: 'Import finished' });
    await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
    expect(screen.queryByText(new RegExp(NOTHING_ADDED))).toBeNull();
    expect(posts('/run')).toHaveLength(1);
  } finally {
    realTimers();
  }
});

test('Import answered that the import is being added, whose run is still not adding once a reading of the file must have ended, says the server\'s words with Try again, never that no record was added; a busy server still says nothing was added', async () => {
  plainFakeTimers();
  try {
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.importing) };
    mockApi(routes);
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
    // One poll at a time, past a whole reading's time.
    for (let waited = 0; waited <= IMPORT_LIMITS.readMs + POLL_MS; waited += POLL_MS) await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    const alert = await afterTurns(() => screen.getByRole('alert'));
    expect(alert).toHaveTextContent(IMPORT_MESSAGES.importing);
    expect(alert).not.toHaveTextContent(NOTHING_ADDED);
    expect(importButton()).not.toHaveAttribute('aria-disabled');
    routes['POST /api/imports/imp1/run'] = error(503, 'busy', IMPORT_MESSAGES.busy);
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await afterTurns(() => expect(screen.getByRole('alert')).toHaveTextContent(`${NOTHING_ADDED} ${IMPORT_MESSAGES.busy}`));
    expect(posts('/run')).toHaveLength(2);
  } finally {
    realTimers();
  }
});

test('a running import found stopped short says nothing was added and frees Import; a failed read of it says so, and Try again reads it, never sending the run', async () => {
  plainFakeTimers();
  try {
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'GET /api/imports/imp1': { body: importingImport } };
    mockApi(routes);
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
    routes['GET /api/imports/imp1'] = { status: 503, body: { error: { code: 'busy', message: 'Busy' } } };
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    const unsure = await screen.findByRole('alert');
    expect(unsure).toHaveTextContent(IMPORT_UNSURE);
    expect(barStatus()).toHaveTextContent('Importing...');
    routes['GET /api/imports/imp1'] = { body: checkedImport };
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const stopped = (await screen.findByText(RUN_UNFINISHED)).closest('[role="alert"]');
    expect(stopped).not.toBeNull();
    expect(importButton()).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Import the 3,988 ready records' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('link', { name: 'Back to matching' })).toBeInTheDocument();
    expect(posts('/run')).toEqual([]);
  } finally {
    realTimers();
  }
});

test('the running page\'s read Try again leaves focus on Import when the read succeeds and the alert goes', async () => {
  plainFakeTimers();
  try {
    const routes: Parameters<typeof mockApi>[0] = { ...base, 'GET /api/imports/imp1': { body: importingImport } };
    mockApi(routes);
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
    routes['GET /api/imports/imp1'] = { status: 500, body: { error: { code: 'invalid', message: 'oops' } } };
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await screen.findByText(IMPORT_UNSURE);
    routes['GET /api/imports/imp1'] = { body: importingImport };
    await user.click(readButton());
    await act(() => vi.waitFor(() => expect(screen.queryByText(IMPORT_UNSURE)).toBeNull()));
    expect(importButton()).toHaveFocus();
    expect(importButton()).toHaveAttribute('aria-disabled', 'true');
    expect(barStatus()).toHaveTextContent('Importing...');
  } finally {
    realTimers();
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
  await act(() => router.navigate('/imports/imp1/check'));
  const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(barStatus()).toHaveTextContent('Importing...');
  await user.click(button);
  expect(posts('/run')).toHaveLength(1);
  routes['GET /api/imports/imp1'] = { body: doneImport };
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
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
  expect(screen.getAllByRole('link', { name: 'Back to matching' })).toHaveLength(1);
  expect(importButton()).toHaveFocus();
});

test('a session that ended during Import or Check again shows no alert of the page\'s own, and nothing more is sent', async () => {
  const signedOut = error(401, 'unauthenticated', 'Sign in');
  mockApi({ ...base, 'POST /api/imports/imp1/run': signedOut });
  const first = renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await act(() => vi.waitFor(() => expect(posts('/run')).toHaveLength(1)));
  await act(() => vi.waitFor(() => expect(barStatus()).toHaveTextContent('')));
  expect(document.querySelector('.import-check .design-actions [role="alert"]')).toBeNull();
  expect(posts('/run')).toHaveLength(1);
  first.unmount();

  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed), 'POST /api/imports/imp1/check': signedOut },
    ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Check again' }));
  await act(() => vi.waitFor(() => expect(posts('/check')).toHaveLength(1)));
  await act(() => vi.waitFor(() => expect(barStatus()).toHaveTextContent('')));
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

test('N-A: a run whose end is not known stays so when the page is left and come back to while the import still cannot be read: Import held, only a read offered, one run in all', async () => {
  let read: () => { status: number; body: string } | null = () => json(checkedImport);
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 200, body: '{"id":"imp1","sta' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: ['/imports/imp1/check'] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => ({ status: 500, body: 'oops' });
  release('POST /api/imports/imp1/run');
  await screen.findByText(IMPORT_UNSURE);
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  // Back to the check, and its first read fails too.
  const reads = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length;
  await act(() => router.navigate('/imports/imp1/check'));
  await screen.findByRole('heading', { name: 'Check' });
  await act(() => vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length).toBeGreaterThan(reads)));
  expect(await screen.findByText(IMPORT_UNSURE)).toBeInTheDocument();
  expect(importButton()).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  expect(screen.queryByRole('link', { name: 'Back to matching' })).toBeNull();
  await user.click(importButton());
  expect(posts('/run')).toHaveLength(1);
  // A read that answers settles it: nothing was added, and Import is free.
  read = () => json(checkedImport);
  await user.click(readButton());
  expect(await screen.findByText(NOTHING_ADDED)).toBeInTheDocument();
  expect(importButton()).not.toHaveAttribute('aria-disabled');
  expect(posts('/run')).toHaveLength(1);
});

test('a run whose end is not known is settled by the first read of a page come back to, when that read answers', async () => {
  let read: () => { status: number; body: string } | null = () => json(checkedImport);
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 200, body: '{"id":"imp1","sta' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: ['/imports/imp1/check'] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => ({ status: 500, body: 'oops' });
  release('POST /api/imports/imp1/run');
  await screen.findByText(IMPORT_UNSURE);
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  await screen.findByRole('heading', { name: 'Your apps' });
  read = () => json(doneImport);
  await act(() => router.navigate('/imports/imp1/check'));
  expect(await screen.findByRole('heading', { name: 'Import finished' })).toBeInTheDocument();
  expect(posts('/run')).toHaveLength(1);
});

test('during one\'s own run the match page reached by history holds Check and says Importing from its first draw; when the run ends it moves to the result with focus on its heading', async () => {
  const routes = { ...base, 'POST /api/imports/imp1/run': { body: doneImport } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: ['/imports/imp1', '/imports/imp1/check'], initialIndex: 1 });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await act(() => router.navigate(-1));
  await screen.findByRole('heading', { name: 'Match columns' });
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(document.querySelector('.import-match .design-actions [role="status"]')).toHaveTextContent('Importing...');
  await user.click(check);
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith('/check'))).toHaveLength(0);
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE')).toHaveLength(0);
  routes['GET /api/imports/imp1'] = { body: doneImport };
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
  expect(posts('/run')).toHaveLength(1);
});

/** The cache's own listeners, so a test can see none is left behind. */
const listenersOf = (client: QueryClient) => (client.getQueryCache() as unknown as { listeners: Set<unknown> }).listeners.size;
/** The router and client a test can leave the page with, and clear as signing out does. */
function routed(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: [path] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return { client, router };
}

test('P-3 for the run: Import pressed, the page left, the cache cleared, then the answer: nothing of the import is put back', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': { body: doneImport } }, ['POST /api/imports/imp1/run']);
  const { client } = routed('/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  await screen.findByRole('heading', { name: 'Your apps' });
  act(() => client.clear());
  const gets = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length;
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  await act(() => vi.waitFor(() => expect(client.isMutating()).toBe(0)));
  expect([client.getQueryData(importKey('imp1')), client.getQueryCache().find({ queryKey: importKey('imp1') }), runUnsureState(client, 'imp1')]).toEqual([undefined, undefined, undefined]);
  expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length).toBe(gets);
});

test('a run answered cut short after the cache was cleared reads nothing and marks nothing: no doubt is kept, and no listener is left', async () => {
  let read: () => { status: number; body: string } | null = () => json(checkedImport);
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 200, body: '{"id":"imp1","sta' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  const { client } = routed('/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  await screen.findByRole('heading', { name: 'Your apps' });
  act(() => client.clear());
  read = () => ({ status: 500, body: 'oops' });
  const gets = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length;
  const listening = listenersOf(client);
  await act(async () => { release('POST /api/imports/imp1/run'); });
  await act(() => vi.waitFor(() => expect(client.isMutating()).toBe(0)));
  expect([runUnsureState(client, 'imp1'), client.getQueryCache().find({ queryKey: importKey('imp1') }), listenersOf(client)]).toEqual([undefined, undefined, listening]);
  expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/imports/imp1')).length).toBe(gets);
});

test('Check again answered after the page was left and the cache cleared puts nothing of the import back', async () => {
  let answered = false;
  const release = mockByHand(base, {
    'POST /api/imports/imp1/run': () => ({ status: 409, body: JSON.stringify({ error: { code: 'conflict', message: IMPORT_MESSAGES.changed } }) }),
    'POST /api/imports/imp1/check': () => { answered = true; return json(checkedImport); },
  }, ['POST /api/imports/imp1/check']);
  const { client } = routed('/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await user.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Check again' }));
  const put = vi.spyOn(client, 'setQueryData');
  await user.click(screen.getByRole('link', { name: 'Shortline' }));
  await screen.findByRole('heading', { name: 'Your apps' });
  act(() => client.clear());
  await act(async () => { release('POST /api/imports/imp1/check'); });
  await act(() => vi.waitFor(() => expect(answered).toBe(true)));
  // What follows the answer runs in the turns after it: they are let run before looking.
  await act(async () => { for (let i = 0; i < 50; i += 1) await Promise.resolve(); });
  expect([put.mock.calls.filter((c) => c[0][0] === 'import'), client.getQueryCache().find({ queryKey: importKey('imp1') })]).toEqual([[], undefined]);
});

test('(a) during one\'s own run the match page holds how the file is read too: the sheet is held and choosing another sends nothing', async () => {
  const routes = { ...base, 'POST /api/imports/imp1/run': { body: doneImport } };
  const gate = mockApiGated(routes, ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: ['/imports/imp1', '/imports/imp1/check'], initialIndex: 1 });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await act(() => router.navigate(-1));
  await screen.findByRole('heading', { name: 'Match columns' });
  routes['GET /api/imports/imp1'] = { body: doneImport };
  const sheet = within(screen.getByRole('group', { name: 'The file' })).getByLabelText('Sheet');
  expect(sheet).toHaveAttribute('aria-disabled', 'true');
  await user.selectOptions(sheet, 'Notes');
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT')).toHaveLength(0);
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  await screen.findByRole('heading', { name: 'Import finished' });
});

/** A run answered cut short whose read fails, then the match page by history with its own read failing too. */
async function unsureOnTheMatch() {
  let read: () => { status: number; body: string } | null = () => json(checkedImport);
  const release = mockByHand(base, { 'POST /api/imports/imp1/run': () => ({ status: 200, body: '{"id":"imp1","sta' }), 'GET /api/imports/imp1': () => read() },
    ['POST /api/imports/imp1/run']);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider><App /></AuthProvider> }], { initialEntries: ['/imports/imp1', '/imports/imp1/check'], initialIndex: 1 });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  read = () => ({ status: 500, body: 'oops' });
  await act(async () => { release('POST /api/imports/imp1/run'); });
  await screen.findByText(IMPORT_UNSURE);
  await act(() => router.navigate(-1));
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = within(screen.getByRole('group', { name: 'The file' }));
  expect(await part.findByText(IMPORT_UNSURE)).toBeInTheDocument();
  const check = screen.getByRole('button', { name: 'Check' });
  const choose = screen.getByRole('button', { name: 'Choose another file' });
  expect([check.getAttribute('aria-disabled'), choose.getAttribute('aria-disabled')]).toEqual(['true', 'true']);
  await user.click(choose);
  await user.click(check);
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE' || (c[1]?.method === 'POST' && String(c[0]).endsWith('/check')))).toHaveLength(0);
  expect(posts('/run')).toHaveLength(1);
  return { user, part, check, setRead: (to: typeof read) => { read = to; } };
}

test('(b) a run whose end is not known holds the match page reached by history: Check and Choose another file held, nothing let go; a read that finds it imported goes to the result with focus', async () => {
  const { user, part, setRead } = await unsureOnTheMatch();
  setRead(() => json(doneImport));
  await user.click(part.getByRole('button', { name: 'Try again' }));
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await act(() => vi.waitFor(() => expect(heading).toHaveFocus()));
  expect(posts('/run')).toHaveLength(1);
});

test('(b) the same, and a read that finds it as checked frees Check and says, once, that no record was added', async () => {
  const { user, part, check, setRead } = await unsureOnTheMatch();
  expect(part.queryByText(NOTHING_ADDED)).toBeNull();
  setRead(() => json(checkedImport));
  await user.click(part.getByRole('button', { name: 'Try again' }));
  await act(() => vi.waitFor(() => expect(check).not.toHaveAttribute('aria-disabled')));
  expect(part.queryByText(IMPORT_UNSURE)).toBeNull();
  await act(() => vi.waitFor(() => expect(part.getByRole('status')).toHaveTextContent(NOTHING_ADDED)));
  expect(screen.getAllByText(NOTHING_ADDED)).toHaveLength(1);
  expect(posts('/run')).toHaveLength(1);
});

test('the check and the result of an import whose uploader\'s role may no longer add say the server\'s words, with the way back and no Try again', async () => {
  mockApi({ ...base, 'GET /api/imports/imp1': error(403, 'forbidden', ROLE_MESSAGES.cantAdd) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(importKey('imp1'), checkedImport);
  const check = renderApp(<App />, '/imports/imp1/check', client);
  expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.cantAdd);
  expect(screen.getByRole('link', { name: 'Back to Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Import the / })).toBeNull();
  check.unmount();
  renderApp(<App />, '/imports/imp1/done');
  expect(await screen.findByRole('alert')).toHaveTextContent(ROLE_MESSAGES.cantAdd);
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('Check again and the problem file answered "not found" never show the server\'s bare words: the page says the import is no longer kept', async () => {
  const routes: Parameters<typeof mockApi>[0] = { ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed),
    'POST /api/imports/imp1/check': error(404, 'not_found', 'Not found') };
  mockApi(routes);
  const first = renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  const again = await screen.findByRole('button', { name: 'Check again' });
  routes['GET /api/imports/imp1'] = error(404, 'not_found', 'Not found');
  await user.click(again);
  expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
  expect(screen.queryByText(/Not found/)).toBeNull();
  first.unmount();
  mockApi({ ...base, 'GET /api/imports/imp1/problems': error(404, 'not_found', 'Not found') });
  renderApp(<App />, '/imports/imp1/check');
  await user.click(await screen.findByRole('button', { name: 'Download the problem lines' }));
  expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
  expect(screen.queryByText(/Not found/)).toBeNull();
});

test('a file that would not fit says how many of its lines would, offers no Import, and holds its own Check again', async () => {
  mockApi({ ...base, 'GET /api/imports/imp1': { body: { ...checkedImport, check: { ...checkedImport.check!, room: 1588 } } } });
  renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "Only 1,588 of these 3,988 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.");
  expect(screen.queryByRole('button', { name: /^Import/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeVisible();
});

test('Check again in the room alert is held while it checks: it keeps focus, a second press sends nothing more, and the new answer replaces the alert', async () => {
  const fits: ImportView = { ...checkedImport, check: { ...checkedImport.check!, ready: 1500, problemLines: 2488 } };
  const gate = mockApiGated({ ...base, 'GET /api/imports/imp1': { body: { ...checkedImport, check: { ...checkedImport.check!, room: 1588 } } }, 'POST /api/imports/imp1/check': { body: fits } },
    ['POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  const again = await screen.findByRole('button', { name: 'Check again' });
  await user.click(again);
  expect(barStatus()).toHaveTextContent('Checking every line...');
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).not.toBeDisabled();
  expect(again).toHaveFocus();
  await user.click(again);
  expect(posts('/check')).toHaveLength(1);
  await act(async () => { gate('POST /api/imports/imp1/check').release(); });
  expect(await screen.findByRole('button', { name: 'Import the 1,500 ready records' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  expect(posts('/check')).toHaveLength(1);
});

test('Check again in the failure alert is held while it checks: the alert stays, the button keeps focus, a second press sends nothing more, and the new answer replaces the alert', async () => {
  const fewer: ImportView = { ...checkedImport, check: { ...checkedImport.check!, ready: 3900, problemLines: 100 } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed), 'POST /api/imports/imp1/check': { body: fewer } },
    ['POST /api/imports/imp1/run', 'POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  await act(async () => { gate('POST /api/imports/imp1/run').release(); });
  const alert = await screen.findByRole('alert');
  const again = within(alert).getByRole('button', { name: 'Check again' });
  await user.click(again);
  expect(barStatus()).toHaveTextContent('Checking every line...');
  expect(screen.getByRole('alert')).toBe(alert);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).not.toBeDisabled();
  expect(again).toHaveFocus();
  await user.click(again);
  expect(posts('/check')).toHaveLength(1);
  await act(async () => { gate('POST /api/imports/imp1/check').release(); });
  expect(await screen.findByText('3,900 lines are ready and 100 have problems.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(posts('/check')).toHaveLength(1);
});

test('under StrictMode the check that Check again asks for ends: the status and Import are not left held', async () => {
  const fits: ImportView = { ...checkedImport, check: { ...checkedImport.check!, ready: 1500, problemLines: 2488 } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: { ...checkedImport, check: { ...checkedImport.check!, room: 1588 } } }, 'POST /api/imports/imp1/check': { body: fits } });
  renderApp(<StrictMode><App /></StrictMode>, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Check again' }));
  const ready = await screen.findByRole('button', { name: 'Import the 1,500 ready records' });
  await act(() => vi.waitFor(() => expect(ready).not.toHaveAttribute('aria-disabled', 'true')));
  expect(barStatus()).not.toHaveTextContent('Checking every line...');
});
