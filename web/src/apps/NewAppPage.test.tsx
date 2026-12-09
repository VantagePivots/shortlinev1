import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TemplateSummary } from '@shortline/shared/templates';
import { App } from '../App';
import { standing } from '../account/fixtures';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { APP_NOT_MADE, APP_NOT_THERE_YET, APP_UNSURE, CREATE_WAITS } from './NewAppPage';

const templates: TemplateSummary[] = [
  { id: 'equipment', name: 'Equipment and work orders', about: 'Keep a list of your machines and the work done on each.', appName: 'Shop',
    makes: ['Tables: Equipment, Work Orders', 'Form: New work order', 'Reports: Overdue work orders', 'Automation: Tell the shop about overdue work orders',
      '8 example records you can remove in one step'] },
  { id: 'farm-units', name: 'Farm units and yield', about: 'Keep your farm units and what came off each.', appName: 'Farm', makes: ['Tables: Farm Units, Crops, Harvest'] },
  { id: 'load-sheets', name: 'Load sheets', about: 'Enter each load on a phone.', appName: 'Loads', makes: ['Tables: Farm Units, Crops, Trucks, Loads'] },
];
const made = { id: 'app9', name: 'Loads' };
const base = {
  'GET /api/me': { body: owner }, 'GET /api/templates': { body: templates }, 'GET /api/apps': { body: [made] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app9/tables': { body: [] }, 'GET /api/apps/app9/forms': { body: [] }, 'GET /api/apps/app9/reports': { body: [] },
  'GET /api/apps/app9/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app9/examples': { body: { count: 10 } },
};
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));

test('the page offers Start empty and the three templates, each with its sentence and what it makes; a template offers its app name; Create makes the app and lands on it', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 201, body: made } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const group = await screen.findByRole('group', { name: 'Start from' });
  // Start empty is there from the first draw; the templates join it once read.
  await waitFor(() => expect(within(group).getAllByRole('radio')).toHaveLength(4));
  expect(within(group).getAllByRole('radio').map((r) => (r as HTMLInputElement).checked)).toEqual([true, false, false, false]);
  expect(within(group).getByRole('radio', { name: 'Start empty' })).toHaveAccessibleDescription('No tables yet. You add your own.');
  const equipment = within(group).getByRole('radio', { name: 'Equipment and work orders' });
  expect(equipment).toHaveAccessibleDescription(
    'Keep a list of your machines and the work done on each. Tables: Equipment, Work Orders Form: New work order Reports: Overdue work orders '
    + 'Automation: Tell the shop about overdue work orders 8 example records you can remove in one step');
  const name = screen.getByLabelText('App name');
  expect(name).toHaveFocus();
  expect(name).toHaveValue('');
  // A template offers its name; another template replaces a name the page put there, never one the person typed.
  await user.click(equipment);
  expect(name).toHaveValue('Shop');
  await user.click(within(group).getByRole('radio', { name: 'Load sheets' }));
  expect(name).toHaveValue('Loads');
  await user.clear(name);
  await user.type(name, 'Hauling 2026');
  await user.click(within(group).getByRole('radio', { name: 'Farm units and yield' }));
  expect(name).toHaveValue('Hauling 2026');
  await user.click(within(group).getByRole('radio', { name: 'Load sheets' }));
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('button', { name: 'Rename app Loads' })).toBeInTheDocument();
  expect(posts()).toEqual([{ name: 'Hauling 2026', template: 'load-sheets' }]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('Start empty sends the name alone', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 201, body: made } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toEqual([{ name: 'Shop' }]);
});

test('when the templates cannot be read the page says so and still makes an empty app; Try again brings them and puts focus on the heading', async () => {
  mockApi({ ...base, 'GET /api/templates': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("The templates couldn't be read, so only an empty app can be made right now. Someone else is changing this app. Try again.");
  expect(screen.getAllByRole('radio')).toHaveLength(1);
  expect(screen.getByRole('radio', { name: 'Start empty' })).toBeChecked();
  mockApi(base);
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('radio', { name: 'Load sheets' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'New app' })).toHaveFocus());
});

test('the templates\' Try again is held while the read is out, and a failure again is a new alert with focus on its Try again', async () => {
  const busy = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
  const gate = mockApiGated({ ...base, 'GET /api/templates': busy }, ['GET /api/templates']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  gate('GET /api/templates').release();
  const first = await screen.findByRole('alert');
  // Loading is said only before the first answer.
  expect(document.querySelector('.new-app .templates-status')).toHaveTextContent('');
  const retry = within(first).getByRole('button', { name: 'Try again' });
  await user.click(retry);
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(retry).toHaveFocus();
  expect(screen.getByRole('alert')).toBe(first);
  await user.click(retry);
  gate('GET /api/templates').release();
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  const again = within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' });
  await vi.waitFor(() => expect(again).toHaveFocus());
  expect(again).not.toHaveAttribute('aria-disabled');
  expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/templates'))).toHaveLength(2);
});

test('while the templates load the page says so, and an empty app can be made without waiting', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/apps': { status: 201, body: made } }, ['GET /api/templates']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('App name');
  expect(document.querySelector('.new-app .templates-status')).toHaveTextContent('Loading templates...');
  expect(screen.getByRole('radio', { name: 'Start empty' })).toBeChecked();
  await user.type(name, 'Loads');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toEqual([{ name: 'Loads' }]);
  gate('GET /api/templates').release();
});

test('creating an app with a taken name shows the conflict message by the name box, and what was chosen stays', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 409, body: { error: { code: 'conflict', message: 'An app named "Shop" already exists' } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'Equipment and work orders' }));
  const name = screen.getByLabelText('App name');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  const message = await screen.findByText('An app named "Shop" already exists');
  expect(name).toHaveAccessibleDescription('An app named "Shop" already exists');
  expect(message.id).toBe(name.getAttribute('aria-describedby'));
  // Focus goes to the name box, so its description, the message, is read out.
  await vi.waitFor(() => expect(name).toHaveFocus());
  expect(screen.getByRole('radio', { name: 'Equipment and work orders' })).toBeChecked();
  expect(name).toHaveValue('Shop');
});

test('a refused template is said above Create in its own words', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { template: 'Choose one of the templates, or start empty' } } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'Farm units and yield' }));
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose one of the templates, or start empty');
  expect(screen.getByLabelText('App name')).toHaveValue('Farm');
  expect(screen.getByLabelText('App name')).not.toHaveAccessibleDescription();
});

test('while the app is being made Create is held and keeps focus, the page says so, and a second press sends nothing; a failure is a fresh alert each time', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/apps': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  const create = screen.getByRole('button', { name: 'Create' });
  // The status line is there, empty, before it has anything to say.
  const status = document.querySelector('.new-app [role="status"].new-app-status')!;
  expect(status).toHaveTextContent('');
  await user.click(create);
  expect(create).toHaveAttribute('aria-disabled', 'true');
  expect(create).not.toBeDisabled();
  expect(create).toHaveFocus();
  expect(status).toHaveTextContent('Making your app...');
  await user.click(create);
  gate('POST /api/apps').release();
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(posts()).toHaveLength(1);
  expect(status).toHaveTextContent('');
  await user.click(create);
  gate('POST /api/apps').release();
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByLabelText('App name')).toHaveValue('Shop');
});

test('pressing Enter in the name box while the app is being made sends nothing more', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/apps': { status: 201, body: made } }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('App name');
  await user.type(name, 'Loads{Enter}');
  await user.type(name, '{Enter}');
  gate('POST /api/apps').release();
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toEqual([{ name: 'Loads' }]);
});

const lostPost = { status: 502, body: 'Bad gateway' };
const busy = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
const appsReads = () => fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/apps' && (c[1]?.method ?? 'GET') === 'GET').length;

test('a lost answer to Create reads the apps list again: an app made by it is landed on, and nothing is sent twice', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps': { body: [] }, 'POST /api/apps': lostPost }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Loads');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  // The list is read just before Create is sent, so what was there before it is known.
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(appsReads()).toBe(1);
  // The app was made; only its answer was lost.
  const held = gate('POST /api/apps');
  mockApiGated({ ...base, 'POST /api/apps': lostPost }, []);
  held.release();
  expect(await screen.findByRole('button', { name: 'Rename app Loads' })).toBeInTheDocument();
  expect(posts()).toHaveLength(1);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('a lost answer to Create when the list holds no new app says the app is not there yet, and Create can be pressed again', async () => {
  mockApi({ ...base, 'POST /api/apps': lostPost });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  // The list holds only "Loads", there before Create was pressed.
  expect(await screen.findByRole('alert')).toHaveTextContent(APP_NOT_THERE_YET);
  expect(APP_NOT_THERE_YET).toBe("The answer to Create didn't arrive, and the app is not in your apps yet. Try again.");
  expect(create).not.toHaveAttribute('aria-disabled');
  expect(create).toHaveFocus();
  expect(screen.getByLabelText('App name')).toHaveValue('Shop');
  mockApi({ ...base, 'POST /api/apps': { status: 201, body: { id: 'app9', name: 'Loads' } } });
  await user.click(create);
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toHaveLength(2);
});

test('a lost answer for a name an app already had before the press is not taken for that app: the page stays and says the app is not there', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'POST /api/apps': lostPost });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'shop ');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(APP_NOT_THERE_YET);
  expect(screen.getByRole('heading', { name: 'New app' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Rename app Shop' })).toBeNull();
});

test('when the apps list cannot be read before Create, nothing is sent: the page says so and Create is free', async () => {
  mockApi({ ...base, 'GET /api/apps': busy, 'POST /api/apps': { status: 201, body: made } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Loads');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(`${APP_NOT_MADE} Someone else is changing this app. Try again.`);
  expect(posts()).toHaveLength(0);
  expect(create).not.toHaveAttribute('aria-disabled');
  expect(create).toHaveFocus();
  // Again: a new alert, and still nothing sent.
  await user.click(create);
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(posts()).toHaveLength(0);
  mockApi({ ...base, 'POST /api/apps': { status: 201, body: made } });
  await user.click(create);
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toEqual([{ name: 'Loads' }]);
});

test('when Create\'s answer is lost and the apps list cannot be read either, Create stays held; Try again reads the list, never sends the app again', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps': { body: [] }, 'POST /api/apps': lostPost }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  await waitFor(() => expect(posts()).toHaveLength(1));
  const held = gate('POST /api/apps');
  mockApiGated({ ...base, 'GET /api/apps': busy, 'POST /api/apps': lostPost }, []);
  held.release();
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(APP_UNSURE);
  expect(APP_UNSURE).toBe("The answer to Create didn't arrive, so it isn't known yet whether the app was made. Press Try again to find out.");
  expect(create).toHaveAttribute('aria-disabled', 'true');
  // Beside the held button, the line under it says what it waits for.
  expect(document.querySelector('.new-app-status')).toHaveTextContent(CREATE_WAITS);
  expect(CREATE_WAITS).toBe('Create waits until it is known whether the app was made.');
  await user.click(create);
  expect(posts()).toHaveLength(1);
  const retry = screen.getByRole('button', { name: 'Try again' });
  // Unreadable again: a new alert, focus kept on Try again.
  await user.click(retry);
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent(APP_UNSURE);
  expect(retry).toHaveFocus();
  // Readable, and the app is not there: Create is free again and takes focus.
  mockApi({ ...base, 'GET /api/apps': { body: [] }, 'POST /api/apps': lostPost });
  await user.click(retry);
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(APP_NOT_THERE_YET));
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(create).not.toHaveAttribute('aria-disabled');
  expect(document.querySelector('.new-app-status')!.textContent).toBe('');
  await vi.waitFor(() => expect(create).toHaveFocus());
  expect(posts()).toHaveLength(1);
});

test('after a lost answer, a press refused because the name is now taken lands on the app the lost press made', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [] }, 'POST /api/apps': lostPost });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Loads');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  expect(await screen.findByRole('alert')).toHaveTextContent(APP_NOT_THERE_YET);
  // The app was committed after the list was read again.
  mockApi({ ...base, 'POST /api/apps': { status: 409, body: { error: { code: 'conflict', message: 'An app named "Loads" already exists' } } } });
  await user.click(create);
  expect(await screen.findByRole('button', { name: 'Rename app Loads' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  expect(posts()).toHaveLength(2);
});

test('after a lost answer, a press refused for a name an app already had before the lost press shows the refusal by the name box', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: 'An app named "Loads" already exists' } } };
  mockApi({ ...base, 'POST /api/apps': lostPost });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('App name');
  await user.type(name, 'Loads');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  expect(await screen.findByRole('alert')).toHaveTextContent(APP_NOT_THERE_YET);
  mockApi({ ...base, 'POST /api/apps': conflict });
  await user.click(create);
  await screen.findByText('An app named "Loads" already exists');
  expect(name).toHaveAccessibleDescription('An app named "Loads" already exists');
  expect(screen.getByRole('heading', { name: 'New app' })).toBeInTheDocument();
});

test('two presses of Create in one moment read the list once and send one Create', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/apps': { status: 201, body: made } }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Loads');
  const create = screen.getByRole('button', { name: 'Create' });
  fireEvent.click(create);
  fireEvent.click(create);
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(appsReads()).toBe(1);
  gate('POST /api/apps').release();
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toHaveLength(1);
});

test('Enter twice in one moment reads the list once and sends one Create', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/apps': { status: 201, body: made } }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('App name');
  await user.type(name, 'Loads');
  const form = name.closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await waitFor(() => expect(posts()).toHaveLength(1));
  // One read before the press; the other is the read on the way to the app.
  expect(appsReads()).toBe(1);
  gate('POST /api/apps').release();
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toHaveLength(1);
});

test('two lost answers in a row: the second press\'s read again finds the app the first press made, and lands on it', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [] }, 'POST /api/apps': lostPost });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Loads');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  expect(await screen.findByRole('alert')).toHaveTextContent(APP_NOT_THERE_YET);
  // The first press's app was committed late: the second press's list already holds it, and its answer is lost too.
  mockApi({ ...base, 'POST /api/apps': lostPost });
  await user.click(create);
  expect(await screen.findByRole('button', { name: 'Rename app Loads' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  expect(posts()).toHaveLength(2);
});

test('a refused name (422) takes focus to the name box with the message as its description; another refusal leaves focus on Create', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { name: 'App name can\'t be blank' } } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('App name');
  const create = screen.getByRole('button', { name: 'Create' });
  await user.click(create);
  await screen.findByText("App name can't be blank");
  expect(name).toHaveAccessibleDescription("App name can't be blank");
  await vi.waitFor(() => expect(name).toHaveFocus());
  mockApi({ ...base, 'POST /api/apps': { status: 403, body: { error: { code: 'forbidden', message: 'Only the account owner can create apps' } } } });
  await user.type(name, 'Shop');
  await user.click(create);
  expect(await screen.findByRole('alert')).toHaveTextContent(`${APP_NOT_MADE} Only the account owner can create apps`);
  expect(create).toHaveFocus();
});

test('a session that ended while making the app shows no alert of its own, and what was typed stays', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in first' } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'Load sheets' }));
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText('App name')).toHaveValue('Loads');
  expect(screen.getByRole('radio', { name: 'Load sheets' })).toBeChecked();
});

test('leaving the page with a name in the box asks first', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  const ask = screen.getByRole('alertdialog', { name: 'Leave this form? What you typed or added will be lost.' });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('App name')).toHaveValue('Shop');
  await user.clear(screen.getByLabelText('App name'));
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
});

test('a name the page offered for the chosen template is nothing typed: leaving does not ask; a changed name does', async () => {
  mockApi(base);
  const first = renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'Equipment and work orders' }));
  expect(screen.getByLabelText('App name')).toHaveValue('Shop');
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  first.unmount();
  renderApp(<App />, '/apps/new');
  await user.click(await screen.findByRole('radio', { name: 'Equipment and work orders' }));
  await user.type(screen.getByLabelText('App name'), ' 2');
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  expect(screen.getByRole('alertdialog', { name: 'Leave this form? What you typed or added will be lost.' })).toBeInTheDocument();
});

test('leaving while the app is being made asks first, and the answer then lands nowhere: the app list shows the app', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps': { body: [] }, 'POST /api/apps': { status: 201, body: made } }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Loads');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await user.click(screen.getByRole('link', { name: 'Back to your apps' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  mockApiGated({ ...base, 'POST /api/apps': { status: 201, body: made } }, []);
  gate('POST /api/apps').release();
  expect(await screen.findByRole('link', { name: 'Loads' })).toHaveAttribute('href', '/apps/app9');
  expect(screen.getByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
  expect(posts()).toHaveLength(1);
});

test('someone who is not the owner is told who can make apps, and the app list offers New app to the owner only', async () => {
  mockApi(base);
  const list = renderApp(<App />, '/');
  expect(await screen.findByRole('link', { name: 'New app' })).toHaveAttribute('href', '/apps/new');
  list.unmount();
  mockApi({ ...base, 'GET /api/me': { body: { ...owner, isOwner: false } } });
  renderApp(<App />, '/apps/new');
  expect(await screen.findByText('Only the account owner can create apps')).toBeInTheDocument();
  expect(screen.queryByLabelText('App name')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
});

test('a name already typed stays on the page when the account is found to be paused only afterwards', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/account/standing': { body: standing({ state: 'paused', pausedWhy: 'trial' }) } }, ['GET /api/account/standing']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Hauling 2026');
  gate('GET /api/account/standing').release();
  await vi.waitFor(() => expect(fetchMock.mock.calls.filter((c) => String(c[0]) === '/api/account/standing')).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.getByLabelText('App name')).toHaveValue('Hauling 2026');
  expect(screen.queryByText(/^This account is paused because its trial has ended, so nothing can be added/)).toBeNull();
});
