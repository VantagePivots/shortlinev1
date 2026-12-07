import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RunPage } from '@shortline/shared';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { addNet, closeDone, overdue, run, summaries } from './fixtures';
import { NO_RUNS, NO_RUNS_MATCH, RUNS_AS, RUNS_STALE, RUN_SET, RUN_UNSURE } from './RunLogPage';

const RUNS = 'GET /api/apps/app1/automation-runs';
const failed = run('41', addNet, { status: 'failed', record: { id: '8', label: 'T-2' }, canRunAgain: true,
  outcomes: [{ actionId: 'ac1', status: 'failed', text: 'Farm unit is empty on this record, so there was no record to change.' }] });
const closed = run('40', closeDone, { record: { id: '3', label: null }, when: '2026-12-10 05:58', outcomes: [
  { actionId: 'ac1', status: 'done', text: 'Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.' }, { actionId: 'ac2', status: 'done', text: 'Added 570 to Service History.' }] });
const stopped = run('39', closeDone, { status: 'stopped', record: null, note: 'Not run: the automation was turned off before this could run.' });
const page: RunPage = { runs: [failed, closed, stopped], next: null };
const base = { 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/automations': { body: summaries }, [RUNS]: { body: page } };
const asked = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/automation-runs'));
const entry = (name: string) => screen.getByRole('article', { name });
const AGAIN = 'POST /api/automation-runs/41/again';
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST');
type Answer = { status?: number; body?: unknown };
/** As `mockApi`, but the runs are answered by their address's query. */
function mockRuns(routes: Record<string, Answer>, runs: (query: URLSearchParams) => Answer): void {
  fetchMock.mockResponse((req) => {
    const url = new URL(req.url, 'http://localhost');
    const key = `${req.method} ${url.pathname}`;
    const hit = key === RUNS ? runs(url.searchParams) : routes[key];
    if (!hit) return Promise.resolve({ status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) });
    return Promise.resolve({ status: hit.status ?? 200, body: JSON.stringify(hit.body ?? {}) });
  });
}

test('the run log lists each run with its automation, time, result, record and what each action did', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByRole('heading', { level: 1, name: 'Run log' })).toBeInTheDocument();
  expect(screen.getByText(RUNS_AS)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/apps/app1');
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual([
    'Add net to inventory, 2026-12-10 06:00', 'Close finished work orders, 2026-12-10 05:58', 'Close finished work orders, 2026-12-10 06:00']);
  expect(within(first).getByText('2026-12-10 06:00')).toHaveAttribute('datetime', '2026-12-10T14:00:05Z');
  expect(first.querySelector('.run-status')).toHaveTextContent('Failed');
  expect(within(first).getByRole('link', { name: 'Open T-2' })).toHaveAttribute('href', '/tables/t12/records/8');
  expect(within(first).getByText('Failed: Farm unit is empty on this record, so there was no record to change.')).toBeInTheDocument();
  expect(within(first).getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  const second = entry('Close finished work orders, 2026-12-10 05:58');
  expect(within(second).getByText('Record 3, which is no longer there or is not yours to see')).toBeInTheDocument();
  expect(within(second).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'Done: Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.', 'Done: Added 570 to Service History.']);
  expect(within(second).queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  const third = entry('Close finished work orders, 2026-12-10 06:00');
  expect(third).toHaveTextContent('Stopped');
  expect(within(third).getByText('Not run: the automation was turned off before this could run.')).toBeInTheDocument();
  expect(within(third).queryByRole('link')).not.toBeInTheDocument();
});

test('the filters are the address\'s: choosing a result or an automation reads the runs again and changes the address; nothing found says so', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs?result=failed');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  expect(screen.getByLabelText('Result')).toHaveValue('failed');
  expect(within(screen.getByLabelText('Result')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Every result', 'Done', 'Failed', 'Stopped', 'Waiting to run']);
  expect(within(screen.getByLabelText('Automation')).getAllByRole('option').map((o) => o.textContent))
    .toEqual(['All automations', 'Add net to inventory', 'Close finished work orders', 'Overdue work orders']);
  expect(asked()).toEqual(['/api/apps/app1/automation-runs?result=failed']);
  mockApi({ ...base, [RUNS]: { body: { runs: [], next: null } } });
  await user.selectOptions(screen.getByLabelText('Automation'), 'Close finished work orders');
  expect(await screen.findByText(NO_RUNS_MATCH)).toBeInTheDocument();
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs?automation=au2&result=failed');
  await user.selectOptions(screen.getByLabelText('Result'), 'Every result');
  await user.selectOptions(screen.getByLabelText('Automation'), 'All automations');
  expect(await screen.findByText(NO_RUNS)).toBeInTheDocument();
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs');
  expect(screen.getByLabelText('Result')).toHaveValue('');
});

test('reached from See what failed, the page opens with the automation and the result of its address; a result it does not know is none', async () => {
  const late = run('50', overdue, { status: 'failed', canRunAgain: false });
  mockApi({ ...base, 'GET /api/apps/app1/automations': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } },
    [RUNS]: { body: { runs: [late], next: null } } });
  const first = renderApp(<App />, '/apps/app1/automations/runs?automation=au3&result=failed');
  await screen.findByRole('article', { name: 'Overdue work orders, 2026-12-10 06:00' });
  expect(asked()).toEqual(['/api/apps/app1/automation-runs?automation=au3&result=failed']);
  expect(screen.getByLabelText('Result')).toHaveValue('failed');
  // The automations' names could not be read: the select holds the one the address names, by its runs' name.
  expect(screen.getByLabelText('Automation')).toHaveValue('au3');
  expect(within(screen.getByLabelText('Automation')).getAllByRole('option').map((o) => o.textContent)).toEqual(['All automations', 'Overdue work orders']);
  first.unmount();
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs?result=everything');
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  expect(screen.getByLabelText('Result')).toHaveValue('');
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs');
});

test('Older runs adds the next page under the runs shown and puts focus on the first of them', async () => {
  const older = run('20', closeDone, { when: '2026-12-09 17:12' });
  mockApi({ ...base, [RUNS]: { body: { ...page, next: '39' } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const more = await screen.findByRole('button', { name: 'Older runs' });
  const gate = mockApiHolding({ ...base, [RUNS]: { body: { runs: [older], next: null } } }, RUNS);
  await user.click(more);
  await vi.waitFor(() => expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs?before=39'));
  expect(more).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText('Loading runs...')).toBeInTheDocument();
  await user.click(more);
  expect(asked()).toHaveLength(2);
  gate.release();
  const added = await screen.findByRole('article', { name: 'Close finished work orders, 2026-12-09 17:12' });
  await vi.waitFor(() => expect(added).toHaveFocus());
  expect(screen.getAllByRole('article')).toHaveLength(4);
  expect(screen.queryByRole('button', { name: 'Older runs' })).not.toBeInTheDocument();
});

test('Run again holds its button, then shows the run waiting, says so and puts focus on the run; a refusal is a fresh alert each time', async () => {
  const refusal = { status: 409, body: { error: { code: 'conflict', message: 'Turn the automation on to run this again.' } } };
  mockApi({ ...base, [AGAIN]: refusal });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  await user.click(button);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not run again. Turn the automation on to run this again.');
  expect(button).toHaveFocus();
  await user.click(button);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(alert));

  const gate = mockApiHolding({ ...base, [AGAIN]: { body: { ...failed, status: 'queued', canRunAgain: false } } }, AGAIN);
  await user.click(button);
  await vi.waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
  await user.click(button);
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(3);
  gate.release();
  await vi.waitFor(() => expect(first.querySelector('.run-status')).toHaveTextContent('Waiting to run'));
  expect(within(first).queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  await vi.waitFor(() => expect(first).toHaveFocus());
  expect(screen.getByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a Run again whose answer is lost reads the log again and says whether the run was set to run', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs?result=failed');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  // A proxy's error page: the server may have set it to run. Its automation's runs, every result, say it was.
  const queued = { ...failed, status: 'queued' as const, canRunAgain: false };
  mockApi({ ...base, [AGAIN]: { status: 502, body: 'Bad gateway' }, [RUNS]: { body: { runs: [closed, queued], next: null } } });
  await user.click(button);
  await vi.waitFor(() => expect(first.querySelector('.run-status')).toHaveTextContent('Waiting to run'));
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs?automation=au1');
  expect(posts()).toHaveLength(1);
  await vi.waitFor(() => expect(first).toHaveFocus());
  expect(screen.getByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a Run again answered with something that is not a run, and still failed when read again, says it was not run again', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  // The run is on the second page of its automation's runs: each page is read until it is found.
  mockRuns({ ...base, [AGAIN]: { body: { ok: true } } }, (q) => ({ body: q.get('before') === '40' ? { runs: [failed], next: null } : { runs: [closed], next: '40' } }));
  await user.click(button);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not run again. Something went wrong. Try again.');
  expect(asked().slice(-2)).toEqual(['/api/apps/app1/automation-runs?automation=au1', '/api/apps/app1/automation-runs?automation=au1&before=40']);
  expect(posts()).toHaveLength(1);
  expect(first.querySelector('.run-status')).toHaveTextContent('Failed');
  expect(button).toHaveFocus();
});

test('a Run again whose answer is lost, when the log cannot be read again either, says it is not known and how to find out', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  mockApi({ ...base, [AGAIN]: { status: 504, body: '' }, [RUNS]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(RUN_UNSURE);
  expect(posts()).toHaveLength(1);
  expect(button).toHaveFocus();
  expect(screen.getAllByRole('article')).toHaveLength(3);
});

test('Check again reads the newest runs afresh; a read that fails leaves the runs shown and says they may be out of date', async () => {
  mockApi({ ...base, [RUNS]: { body: { ...page, next: '39' } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [RUNS]: { body: { runs: [{ ...failed, status: 'done', canRunAgain: false, outcomes: [] }], next: null } } });
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(asked()).toHaveLength(2);
  expect(screen.getByRole('article').querySelector('.run-status')).toHaveTextContent('Done');
  expect(screen.getByRole('button', { name: 'Check again' })).toHaveFocus();
  mockApi({ ...base, [RUNS]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`${RUNS_STALE} Someone else is changing this app. Try again.`);
  expect(screen.getAllByRole('article')).toHaveLength(1);
});

test('Check again drops the older pages read: only the newest page is read again', async () => {
  const older = run('20', closeDone, { when: '2026-12-09 17:12' });
  mockRuns(base, (q) => ({ body: q.get('before') === '39' ? { runs: [older], next: null } : { ...page, next: '39' } }));
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Older runs' }));
  await screen.findByRole('article', { name: 'Close finished work orders, 2026-12-09 17:12' });
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3));
  expect(asked()).toEqual(['/api/apps/app1/automation-runs', '/api/apps/app1/automation-runs?before=39', '/api/apps/app1/automation-runs']);
  expect(screen.getByRole('button', { name: 'Older runs' })).toBeInTheDocument();
});

test('a filter whose read fails leaves the runs shown and says they may be out of date', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [RUNS]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.selectOptions(screen.getByLabelText('Result'), 'Stopped');
  expect(await screen.findByRole('alert')).toHaveTextContent(`${RUNS_STALE} Someone else is changing this app. Try again.`);
  expect(screen.getAllByRole('article')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a first read that fails says so with Try again, held while it is out; once it works the heading takes focus', async () => {
  mockApi({ ...base, [RUNS]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(screen.getByRole('alert')).not.toHaveTextContent(RUNS_STALE);
  const again = screen.getByRole('button', { name: 'Try again' });
  const gate = mockApiHolding(base, RUNS);
  await user.click(again);
  await vi.waitFor(() => expect(again).toHaveAttribute('aria-disabled', 'true'));
  expect(screen.getByText('Loading runs...')).toHaveAttribute('role', 'status');
  await user.click(again);
  expect(asked()).toHaveLength(2);
  gate.release();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Run log' })).toHaveFocus());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('while the runs load the page says so; an app that is not there is not found', async () => {
  const gate = mockApiHolding(base, RUNS);
  const first = renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByText('Loading runs...')).toHaveAttribute('role', 'status');
  gate.release();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  first.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/nope/automation-runs': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/apps/nope/automations/runs');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
});

test('a person who may not design the app finds no run log, and no runs are asked for', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  const first = renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Run log' })).not.toBeInTheDocument();
  expect(asked()).toEqual([]);
  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/automations'))).toBe(false);
  first.unmount();
  // The server refusing the runs is the same page, with no alert.
  mockApi({ ...base, [RUNS]: { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
