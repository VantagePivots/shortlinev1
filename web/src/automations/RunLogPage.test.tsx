import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RunPage } from '@tabulary/shared';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { addNet, closeDone, overdue, run, summaries } from './fixtures';
import {
  AUTOMATION_GONE, CHOOSE_ANOTHER, NO_OLDER_RUNS, NO_RUNS, NO_RUNS_MATCH, RUNS_AS, RUNS_STALE, RUN_AGAIN_ALREADY, RUN_GONE, RUN_SET, RUN_UNKNOWN, RUN_UNSURE, THIS_AUTOMATION,
} from './RunLogPage';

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
const RUN = 'GET /api/automation-runs/41';
const busy = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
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
  expect(RUNS_AS).toBe('An automation acts as the app, not as a person, so it can read and change records that a person\'s role could not.');
  expect(screen.getByRole('link', { name: 'Back to Build' })).toHaveAttribute('href', '/apps/app1/build');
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
  mockApi({ ...base, [AGAIN]: refusal, [RUN]: { body: failed } });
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

  const gate = mockApiHolding({ ...base, [AGAIN]: { body: { ...failed, status: 'queued', canRunAgain: false, attempt: 2 } } }, AGAIN);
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

test('a Run again whose answer is lost reads the run and says it was set to run when its attempt is higher', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs?result=failed');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  // A proxy's error page: the server may have set it to run. The run, read, says it was.
  mockApi({ ...base, [AGAIN]: { status: 502, body: 'Bad gateway' }, [RUN]: { body: { ...failed, status: 'queued', canRunAgain: false, attempt: 2 } } });
  await user.click(button);
  await vi.waitFor(() => expect(first.querySelector('.run-status')).toHaveTextContent('Waiting to run'));
  expect(fetchMock.mock.calls.map((c) => String(c[0])).at(-1)).toBe('/api/automation-runs/41');
  expect(posts()).toHaveLength(1);
  await vi.waitFor(() => expect(first).toHaveFocus());
  expect(screen.getByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a lost answer after which the run ran again and failed again draws its latest result and says it was run again', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const again = { ...failed, attempt: 2, outcomes: [{ actionId: 'ac1', status: 'failed' as const, text: 'Not changed in Farm Units. Inventory: That number is too large for this field.' }] };
  mockApi({ ...base, [AGAIN]: { status: 504, body: '' }, [RUN]: { body: again } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await within(first).findByText('Failed: Not changed in Farm Units. Inventory: That number is too large for this field.')).toBeInTheDocument();
  expect(within(first).queryByText('Failed: Farm unit is empty on this record, so there was no record to change.')).not.toBeInTheDocument();
  expect(screen.getByText(RUN_AGAIN_ALREADY)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(first).toHaveFocus());
});

test('a refusal that the run is not failed reads the run: one run again since is said as such, not as Not run again', async () => {
  const notFailed = { status: 409, body: { error: { code: 'conflict', message: 'Only a failed run can be run again.' } } };
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [AGAIN]: notFailed, [RUN]: { body: { ...failed, attempt: 2, canRunAgain: true } } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await screen.findByText(RUN_AGAIN_ALREADY)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(posts()).toHaveLength(1);
  // Waiting to run is said as set to run.
  mockApi({ ...base, [AGAIN]: notFailed, [RUN]: { body: { ...failed, attempt: 3, status: 'queued', canRunAgain: false } } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await screen.findByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(first.querySelector('.run-status')).toHaveTextContent('Waiting to run');
  await vi.waitFor(() => expect(first).toHaveFocus());
});

test('a refusal that the run is not failed, when the run read is unchanged, is Not run again in the server\'s words', async () => {
  mockApi({ ...base, [AGAIN]: { status: 409, body: { error: { code: 'conflict', message: 'Only a failed run can be run again.' } } }, [RUN]: { body: failed } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Not run again. Only a failed run can be run again.');
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain('/api/automation-runs/41');
  expect(button).toHaveFocus();
  expect(button).not.toHaveAttribute('aria-disabled');
});

test('a Run again answered with something that is not a run, and the same attempt still failed when read, says it was not run again', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  mockApi({ ...base, [AGAIN]: { body: { ok: true } }, [RUN]: { body: failed } });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('Not run again. Something went wrong. Try again.');
  expect(posts()).toHaveLength(1);
  expect(first.querySelector('.run-status')).toHaveTextContent('Failed');
  expect(button).toHaveFocus();
  expect(button).not.toHaveAttribute('aria-disabled');
});

test('a page that is not the server\'s answer, even a 4xx, is not taken as a refusal: the run is read', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [AGAIN]: { status: 408, body: '<html><body>Request Timeout</body></html>' }, [RUN]: { body: { ...failed, status: 'queued', canRunAgain: false, attempt: 2 } } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await screen.findByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a Run again whose answer is lost, when the run cannot be read either, says it is not known and how to find out', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  mockApi({ ...base, [AGAIN]: { status: 504, body: '' }, [RUN]: busy });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(RUN_UNSURE);
  expect(posts()).toHaveLength(1);
  expect(button).toHaveFocus();
  expect(screen.getAllByRole('article')).toHaveLength(3);
  // A new read of the log clears what was said about it.
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('a Run again of a run that was deleted says so, reads the log again so it goes, and puts focus on the heading', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [AGAIN]: { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } }, [RUNS]: { body: { runs: [closed, stopped], next: null } } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(RUN_GONE);
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs');
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Run log' })).toHaveFocus());
});

test('a session that ended is Not run again in its own words, with nothing read', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  mockApi({ ...base, [AGAIN]: { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in' } } } });
  await user.click(button);
  await vi.waitFor(() => expect(screen.getAllByRole('alert').some((a) => a.textContent === 'Not run again. Your session ended. Sign in, then try again.')).toBe(true));
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/automation-runs/41');
});

test('Run again pressed on two runs at once sends one request', async () => {
  const other = run('38', addNet, { status: 'failed', canRunAgain: true, when: '2026-12-10 05:00' });
  mockApi({ ...base, [RUNS]: { body: { runs: [failed, other], next: null } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const second = entry('Add net to inventory, 2026-12-10 05:00');
  const gate = mockApiHolding({ ...base, [AGAIN]: { body: { ...failed, status: 'queued', canRunAgain: false, attempt: 2 } } }, AGAIN);
  // Both pressed before the page is drawn again: only the first is sent.
  act(() => {
    within(first).getByRole('button', { name: 'Run again' }).click();
    within(second).getByRole('button', { name: 'Run again' }).click();
  });
  await vi.waitFor(() => expect(within(second).getByRole('button', { name: 'Run again' })).toHaveAttribute('aria-disabled', 'true'));
  expect(posts().map((c) => String(c[0]))).toEqual(['/api/automation-runs/41/again']);
  gate.release();
  expect(await screen.findByText(RUN_SET)).toBeInTheDocument();
  expect(posts()).toHaveLength(1);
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

test('a filter whose read fails leaves the runs shown, says they may be out of date and chooses their filter again', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [RUNS]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.selectOptions(screen.getByLabelText('Result'), 'Stopped');
  expect(await screen.findByRole('alert')).toHaveTextContent(`${RUNS_STALE} Someone else is changing this app. Try again.`);
  expect(screen.getAllByRole('article')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  // The selects, and the address, go back to the filter whose runs are drawn.
  await vi.waitFor(() => expect(screen.getByLabelText('Result')).toHaveValue(''));
  expect(screen.getByRole('alert')).toHaveTextContent(RUNS_STALE);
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

test('while a new filter is read the runs shown stay; once read, the status line says when none match', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const gate = mockApiHolding({ ...base, [RUNS]: { body: { runs: [], next: null } } }, RUNS);
  await user.selectOptions(screen.getByLabelText('Result'), 'Stopped');
  await vi.waitFor(() => expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs?result=stopped'));
  expect(screen.getAllByRole('article')).toHaveLength(3);
  expect(screen.getByText('Loading runs...')).toHaveAttribute('role', 'status');
  gate.release();
  await vi.waitFor(() => expect(screen.queryAllByRole('article')).toHaveLength(0));
  expect(document.querySelector('[role="status"].run-log-status')).toHaveTextContent(NO_RUNS_MATCH);
  expect(screen.getByLabelText('Result')).toHaveValue('stopped');
});

test('the automation the address names: "This automation" until the automations are read; gone from the app, it is said and Try again is not offered', async () => {
  const filterRefused = { status: 422, body: { error: { code: 'invalid', message: 'Choose an automation of this app and a result' } } };
  const gate = mockApiHolding({ ...base, [RUNS]: filterRefused }, 'GET /api/apps/app1/automations');
  const first = renderApp(<App />, '/apps/app1/automations/runs?automation=au9&result=failed');
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose an automation of this app and a result');
  expect(within(screen.getByLabelText('Automation')).getAllByRole('option').map((o) => o.textContent)).toContain(THIS_AUTOMATION);
  gate.release();
  await vi.waitFor(() => expect(within(screen.getByLabelText('Automation')).getAllByRole('option').map((o) => o.textContent))
    .toEqual(['All automations', 'Add net to inventory', 'Close finished work orders', 'Overdue work orders', AUTOMATION_GONE]));
  expect(screen.getByLabelText('Automation')).toHaveValue('au9');
  expect(screen.getByLabelText('Automation')).toHaveAccessibleDescription(CHOOSE_ANOTHER);
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  first.unmount();
  // Junk in the address is the same; choosing All automations reads every run.
  mockApi({ ...base, [RUNS]: filterRefused });
  renderApp(<App />, '/apps/app1/automations/runs?automation=..%2Fjunk');
  const user = userEvent.setup();
  await vi.waitFor(() => expect(screen.getByLabelText('Automation')).toHaveAccessibleDescription(CHOOSE_ANOTHER));
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  mockApi(base);
  await user.selectOptions(screen.getByLabelText('Automation'), 'All automations');
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('Older runs that brings none says so and puts focus on the last run; one that fails is stale and focus stays on the button', async () => {
  mockApi({ ...base, [RUNS]: { body: { ...page, next: '39' } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const more = await screen.findByRole('button', { name: 'Older runs' });
  mockApi({ ...base, [RUNS]: busy });
  await user.click(more);
  expect(await screen.findByRole('alert')).toHaveTextContent(`${RUNS_STALE} Someone else is changing this app. Try again.`);
  expect(more).toHaveFocus();
  expect(screen.getAllByRole('article')).toHaveLength(3);
  mockApi({ ...base, [RUNS]: { body: { runs: [], next: null } } });
  await user.click(more);
  await vi.waitFor(() => expect(entry('Close finished work orders, 2026-12-10 06:00')).toHaveFocus());
  expect(screen.getByText(NO_OLDER_RUNS)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a session that ended on the first read says the runs are loading, with no alert', async () => {
  mockApi({ ...base, [RUNS]: { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in' } } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  await screen.findByRole('heading', { level: 1, name: 'Run log' });
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  await vi.waitFor(() => expect(document.querySelector('.run-log-status')).toHaveTextContent('Loading runs...'));
  expect(document.querySelector('.run-log [role="alert"]')).toBeNull();
});

test('when the apps list cannot be read its Try again stays with its failure while out, and the page it leads to takes focus', async () => {
  mockApi({ ...base, 'GET /api/apps': busy });
  const first = renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  const again = screen.getByRole('button', { name: 'Try again' });
  const gate = mockApiHolding(base, 'GET /api/apps');
  await user.click(again);
  await vi.waitFor(() => expect(again).toHaveAttribute('aria-disabled', 'true'));
  expect(again).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(screen.getByText('Loading runs...')).toHaveAttribute('role', 'status');
  expect(asked()).toEqual([]);
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Run log' })).toHaveFocus());
  first.unmount();
  // Led to the page for someone who may not design the app: its heading takes focus.
  mockApi({ ...base, 'GET /api/apps': busy });
  renderApp(<App />, '/apps/app1/automations/runs');
  const retry = await screen.findByRole('button', { name: 'Try again' });
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  await user.click(retry);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Not found' })).toHaveFocus());
});

test('a Run again answered with this run still failed at the same attempt is not taken as run again: the run is read', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [AGAIN]: { body: failed }, [RUN]: { body: { ...failed, status: 'queued', canRunAgain: false, attempt: 2 } } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await screen.findByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(fetchMock.mock.calls.map((c) => String(c[0])).at(-1)).toBe('/api/automation-runs/41');
  expect(first.querySelector('.run-status')).toHaveTextContent('Waiting to run');
  expect(screen.queryByText(RUN_AGAIN_ALREADY)).not.toBeInTheDocument();
});

test('Run again does not clear what a filter read that failed said: only a new read the person starts does', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  // Only the stopped runs cannot be read: the runs drawn, read again as their filter comes back, are read.
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Turn the automation on to run this again.' } } };
  mockRuns({ ...base, [AGAIN]: refused }, (query) => (query.get('result') === 'stopped' ? busy : { body: page }));
  await user.selectOptions(screen.getByLabelText('Result'), 'Stopped');
  expect(await screen.findByRole('alert')).toHaveTextContent(RUNS_STALE);
  await vi.waitFor(() => expect(screen.getByLabelText('Result')).toHaveValue(''));
  await vi.waitFor(() => expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs'));
  expect(screen.getByRole('alert')).toHaveTextContent(RUNS_STALE);
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  await vi.waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
    `${RUNS_STALE} Someone else is changing this app. Try again.`, 'Not run again. Turn the automation on to run this again.']));
  await vi.waitFor(() => expect(within(first).getByRole('button', { name: 'Run again' })).not.toHaveAttribute('aria-disabled'));
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('when the automations arrive and show the address\'s automation gone, focus on Try again goes to the Automation select', async () => {
  const filterRefused = { status: 422, body: { error: { code: 'invalid', message: 'Choose an automation of this app and a result' } } };
  const gate = mockApiHolding({ ...base, [RUNS]: filterRefused }, 'GET /api/apps/app1/automations');
  renderApp(<App />, '/apps/app1/automations/runs?automation=au9');
  const tryAgain = await screen.findByRole('button', { name: 'Try again' });
  act(() => tryAgain.focus());
  await act(async () => { gate.release(); });
  expect(await screen.findByText(CHOOSE_ANOTHER)).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByLabelText('Automation')).toHaveFocus());
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a refusal that the run is not failed, when the run cannot then be read, says it is not known without saying no answer came', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  mockApi({ ...base, [AGAIN]: { status: 409, body: { error: { code: 'conflict', message: 'Only a failed run can be run again.' } } }, [RUN]: busy });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(RUN_UNKNOWN);
  expect(RUN_UNKNOWN).toBe("It isn't known whether this will run again. Check again to see.");
  expect(button).toHaveFocus();
});

test('a Run again answered with this run at a later attempt was set to run by this press, whatever it has done since', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  // Run so soon that it was done before the answer was sent.
  const done = { ...failed, status: 'done' as const, attempt: 2, canRunAgain: false, outcomes: [{ actionId: 'ac1', status: 'done' as const, text: 'Changed South 80 in Farm Units: Inventory increased by 30000.' }] };
  mockApi({ ...base, [AGAIN]: { body: done } });
  await user.click(within(first).getByRole('button', { name: 'Run again' }));
  expect(await screen.findByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(screen.queryByText(RUN_AGAIN_ALREADY)).not.toBeInTheDocument();
  expect(first.querySelector('.run-status')).toHaveTextContent('Done');
  expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain('/api/automation-runs/41');
  await vi.waitFor(() => expect(first).toHaveFocus());
});

test.each([
  ['a server failure', { status: 500, body: { error: { code: 'internal', message: 'Something went wrong. Try again.' } } }],
  ['an answer that is not a run', { body: { ok: true } }],
])('Run again answered with %s, when the run cannot then be read, says it is not known without saying no answer came', async (_what, answer) => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  mockApi({ ...base, [AGAIN]: answer, [RUN]: busy });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(RUN_UNKNOWN);
  expect(screen.queryByText(RUN_UNSURE)).not.toBeInTheDocument();
  expect(button).toHaveFocus();
});

test('while the account is paused the owner still reads the run log, with its stopped runs and their words', async () => {
  const paused = run('42', closeDone, { status: 'stopped', record: null, note: 'This account is paused, so the automation did not run.' });
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'owner', frozen: true }] }, [RUNS]: { body: { runs: [paused], next: null } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByRole('heading', { level: 1, name: 'Run log' })).toBeInTheDocument();
  const stoppedRun = await screen.findByRole('article');
  expect(stoppedRun).toHaveTextContent('Stopped');
  expect(within(stoppedRun).getByText('This account is paused, so the automation did not run.')).toBeInTheDocument();
  expect(within(stoppedRun).queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
});
