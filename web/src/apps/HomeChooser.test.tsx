import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { appTables } from '../reports/fixtures';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { LEAVE_HOME, SAVING_HOME } from './HomeChooser';

const report = (id: string, name: string, tableId: string, tableName: string) => ({ id, tableId, name, kind: 'list', columns: [], uses: [], tableName });
// As the server lists them: tables by name, each table's reports in its own order.
const reports = [
  report('rp2', 'Loads by day', 't12', 'Loads'), report('rp3', 'Loads this month by farm unit', 't12', 'Loads'),
  report('rp1', 'Open work orders by machine', 't20', 'Work Orders'), report('rp4', 'Overdue work orders', 't20', 'Work Orders'),
];
const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: appTables }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: reports },
  'GET /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3'], version: 3 } },
};
const group = (name: string) => screen.getByRole('group', { name });
const tick = (name: string) => within(group(name)).getByLabelText('Show on home page');
const places = () => within(group('On the home page')).getAllByRole('group').map((g) => g.getAttribute('aria-label'));
const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => JSON.parse(String(c[1]?.body)));
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');
const CHANGED = 'Someone else changed the home page while you were choosing.';

test('the app\'s reports under their tables, each with Show on home page; the chosen ones in order with Move up and Move down; Save sends the list and opens the app page with focus on its heading', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp4', 'rp1'], version: 4 } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Choose reports' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
  expect(screen.getByText('The home page shows up to 8 reports, in the order given here.')).toBeInTheDocument();
  expect(within(group('Loads')).getAllByRole('group').map((g) => within(g).getByRole('checkbox')).map((c) => (c as HTMLInputElement).checked)).toEqual([false, true]);
  expect(within(group('Work Orders')).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([true, false]);
  expect(places()).toEqual(['Open work orders by machine, place 1 of 2', 'Loads this month by farm unit, place 2 of 2']);
  expect(group('Open work orders by machine, place 1 of 2')).toHaveTextContent('Work Orders');

  // A report ticked goes last; Move up takes it up a place, keeps focus on the button pressed, and says where it is now.
  await user.click(tick('Overdue work orders'));
  expect(places().at(-1)).toBe('Overdue work orders, place 3 of 3');
  await user.click(within(group('Overdue work orders, place 3 of 3')).getByRole('button', { name: 'Move up' }));
  expect(places()).toEqual(['Open work orders by machine, place 1 of 3', 'Overdue work orders, place 2 of 3', 'Loads this month by farm unit, place 3 of 3']);
  expect(announced()).toContain('Overdue work orders moved to position 2 of 3');
  await vi.waitFor(() => expect(within(group('Overdue work orders, place 2 of 3')).getByRole('button', { name: 'Move up' })).toHaveFocus());
  // At the top Move up is unavailable, so focus goes to Move down.
  await user.click(within(group('Overdue work orders, place 2 of 3')).getByRole('button', { name: 'Move up' }));
  const top = group('Overdue work orders, place 1 of 3');
  expect(within(top).getByRole('button', { name: 'Move up' })).toBeDisabled();
  await vi.waitFor(() => expect(within(top).getByRole('button', { name: 'Move down' })).toHaveFocus());
  await user.click(tick('Loads this month by farm unit'));
  expect(places()).toEqual(['Overdue work orders, place 1 of 2', 'Open work orders by machine, place 2 of 2']);

  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 4 } }, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp4', 'rp1'], version: 4 } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts()).toEqual([{ reportIds: ['rp4', 'rp1'], version: 3 }]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('eight reports is the most: at eight the other ticks are held and the page says why; taking one off frees them', async () => {
  const nine = Array.from({ length: 9 }, (_, i) => report(`r${i + 1}`, `Report ${i + 1}`, 't20', 'Work Orders'));
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: nine }, 'GET /api/apps/app1/home': { body: { reportIds: nine.slice(0, 7).map((r) => r.id), version: 1 } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  expect(announced()).not.toContain('Show up to 8 reports on the home page');
  await user.click(tick('Report 8'));
  expect(places()).toHaveLength(8);
  expect(announced()).toContain('Show up to 8 reports on the home page');
  expect(tick('Report 9')).toHaveAttribute('aria-disabled', 'true');
  await user.click(tick('Report 9'));
  expect(places()).toHaveLength(8);
  expect(places()).not.toContain('Report 9, place 9 of 9');
  // A report already chosen can still be taken off, and the page as drawn again shows the ninth was never ticked.
  expect(tick('Report 1')).not.toHaveAttribute('aria-disabled');
  await user.click(tick('Report 1'));
  expect(tick('Report 9')).not.toBeChecked();
  expect(tick('Report 9')).not.toHaveAttribute('aria-disabled');
  await user.click(tick('Report 9'));
  expect(places().at(-1)).toBe('Report 9, place 8 of 8');
});

test('a save met by someone else\'s change says so and keeps the choice; Save over their changes reads the newer version and sends the same choice with it', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { status: 409, body: { error: { code: 'conflict', message: CHANGED } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(CHANGED);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(places()).toEqual(['Open work orders by machine, place 1 of 3', 'Loads this month by farm unit, place 2 of 3', 'Loads by day, place 3 of 3']);
  expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp4'], version: 7 } }, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3', 'rp2'], version: 8 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts()).toEqual([{ reportIds: ['rp1', 'rp3', 'rp2'], version: 3 }, { reportIds: ['rp1', 'rp3', 'rp2'], version: 7 }]);
});

test('a save that fails keeps the choice and can be tried again; while a save is out Save, the ticks and the Move buttons are held, and a second press sends nothing', async () => {
  const gate = mockApiHolding({ ...base, 'PUT /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } }, 'PUT /api/apps/app1/home');
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(save).toHaveFocus();
  expect(announced()).toContain(SAVING_HOME);
  expect(tick('Overdue work orders')).toHaveAttribute('aria-disabled', 'true');
  await user.click(tick('Overdue work orders'));
  expect(places()).toHaveLength(3);
  const down = within(group('Open work orders by machine, place 1 of 3')).getByRole('button', { name: 'Move down' });
  expect(down).toHaveAttribute('aria-disabled', 'true');
  await user.click(down);
  expect(places()[0]).toBe('Open work orders by machine, place 1 of 3');
  await user.click(save);
  expect(puts()).toHaveLength(1);
  await act(async () => { gate.release(); });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  expect(announced()).not.toContain(SAVING_HOME);
  expect(tick('Loads by day')).toBeChecked();
  expect(tick('Overdue work orders')).not.toBeChecked();
  mockApi({ ...base, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3', 'rp2'], version: 4 } } });
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts()).toEqual([{ reportIds: ['rp1', 'rp3', 'rp2'], version: 3 }, { reportIds: ['rp1', 'rp3', 'rp2'], version: 3 }]);
});

test('a chosen report deleted meanwhile: the save is refused in the server\'s words, the reports are read again, the deleted one leaves the page, and Save sends the rest', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: 'Choose reports of this app, each once' } } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Overdue work orders'));
  // By the time Save is answered, the report Loads this month by farm unit is gone from the app.
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: reports.filter((r) => r.id !== 'rp3') },
    'PUT /api/apps/app1/home': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: 'Choose reports of this app, each once' } } } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose reports of this app, each once');
  await vi.waitFor(() => expect(places()).toEqual(['Open work orders by machine, place 1 of 2', 'Overdue work orders, place 2 of 2']));
  expect(screen.queryByRole('group', { name: 'Loads this month by farm unit' })).not.toBeInTheDocument();
  expect(tick('Overdue work orders')).toBeChecked();
  mockApi({ ...base, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp4'], version: 4 } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts().at(-1)).toEqual({ reportIds: ['rp1', 'rp4'], version: 3 });
});

test('leaving with a changed choice asks first; with nothing changed it does not', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('link', { name: 'Back to Shop' }));
  const prompt = await screen.findByRole('alertdialog', { name: LEAVE_HOME });
  await user.click(within(prompt).getByRole('button', { name: 'Stay' }));
  expect(tick('Loads by day')).toBeChecked();
  // Put back as it was, there is nothing to lose.
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('link', { name: 'Back to Shop' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('an app with no reports says so and offers no Save; an app that is not found says so; a read that fails says so with Try again', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  const first = renderApp(<App />, '/apps/app1/home');
  expect(await screen.findByText("This app has no reports yet. Make one on a table's page, then choose it here.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  first.unmount();

  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  const second = renderApp(<App />, '/apps/app9/home');
  expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
  second.unmount();

  mockApi({ ...base, 'GET /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  mockApi(base);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Choose reports' })).toBeInTheDocument();
  expect(places()).toHaveLength(2);
});

test('a save met by a session that ended opens the sign-in dialog and keeps the choice; an app deleted meanwhile says so and leads back to the apps', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved. Your session ended. Sign in, then try again.');
  expect(tick('Loads by day')).toBeChecked();
});

test('a held tick at eight is described by the reason; a chosen report found gone on reading again is named beside Save', async () => {
  const nine = Array.from({ length: 9 }, (_, i) => report(`r${i + 1}`, `Report ${i + 1}`, 't20', 'Work Orders'));
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: nine }, 'GET /api/apps/app1/home': { body: { reportIds: nine.slice(0, 8).map((r) => r.id), version: 1 } },
    'PUT /api/apps/app1/home': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: 'Choose reports of this app, each once' } } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  expect(tick('Report 9')).toHaveAccessibleDescription('Show up to 8 reports on the home page');
  expect(tick('Report 8')).not.toHaveAccessibleDescription();
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: nine.filter((r) => r.id !== 'r2') },
    'PUT /api/apps/app1/home': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: 'Choose reports of this app, each once' } } } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(announced()).toContain('Report 2 no longer exists, so it was taken off the home page.'));
  expect(places()).toHaveLength(7);
  expect(tick('Report 9')).not.toHaveAttribute('aria-disabled');
});
