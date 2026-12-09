// What a session that ends while the app is open does to each page that saves: the page stays with what was typed, a
// dialog over it signs in again, and the same save then goes through.
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { RecordDto } from '@shortline/shared';
import { App } from '../App';
import { load, loadView, pickerLists, saved1, everything } from '../forms/fixtures';
import { LEAVE_QUESTION } from '../forms/useLeaveGuard';
import { LEAVE_DESIGN } from '../forms/FormEditor';
import { RecordGrid } from '../tables/RecordGrid';
import { NAME_ID, record, table, YEAR_ID } from '../tables/fixtures';
import { owner, renderApp } from '../test-utils';
import { roleRoutes, shopCrew } from '../roles/fixtures';

const NOT_SAVED = 'Not saved. Your session ended. Sign in, then try again.';

type Answer = { status?: number; body?: unknown };
type Routes = Record<string, Answer | ((body: unknown) => Answer | Promise<Answer>)>;

/**
 * The server for these tests: `routes` by "METHOD /path", while `session.ended` every call but signing in answers 401,
 * and signing in starts a session again. Every request is kept, with its body.
 */
const session = { ended: false, me: owner as typeof owner };
const sent: { key: string; body: unknown }[] = [];
function serve(routes: Routes) {
  session.ended = false;
  session.me = owner;
  sent.length = 0;
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    const key = `${req.method} ${url.pathname}`;
    const text = await req.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    sent.push({ key, body });
    const json = (status: number, value: unknown) => ({ status, body: status === 204 ? undefined : JSON.stringify(value) });
    if (key === 'POST /api/auth/login') {
      session.ended = false;
      return json(200, {});
    }
    if (session.ended && key !== 'GET /api/me') return json(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
    if (key === 'GET /api/me') return json(session.ended ? 401 : 200, session.ended ? { error: { code: 'unauthenticated', message: 'x' } } : session.me);
    const route = routes[key];
    if (!route) return json(404, { error: { code: 'not_found', message: `unmocked ${key}` } });
    const hit = await (typeof route === 'function' ? route(body) : route);
    return json(hit.status ?? 200, hit.body ?? {});
  });
}
const bodies = (key: string) => sent.filter((s) => s.key === key).map((s) => s.body);

/** Signs in again through the dialog and waits for it to close. */
async function signInAgain(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(within(dialog).getByLabelText('Email')).toHaveValue(owner.email);
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

test('the grid: a cell whose save met an ended session keeps its value, and Try saving again sends it once signed in', async () => {
  serve({
    'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
    'PATCH /api/tables/t1/records/r1': (b) => ({ body: { ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: (b as { values: Record<string, number> }).values[YEAR_ID]! }), version: 2 } }),
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const year = await screen.findByLabelText('Year for record 1');
  session.ended = true;
  await user.clear(year);
  await user.type(year, '2020{Enter}');
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(screen.getByLabelText('Year for record 1')).toHaveValue('2020');
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent('Your session ended. Sign in, then try again.');
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  // The cell also hands its value over as the dialog takes focus; every save sent is the same one.
  const patches = bodies('PATCH /api/tables/t1/records/r1');
  expect(patches.length).toBeGreaterThanOrEqual(2);
  for (const body of patches) expect(body).toEqual({ version: 1, values: { [YEAR_ID]: '2020' } });
});

const tableRoutes = {
  'GET /api/tables/t1': { body: table },
  'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
  'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] },
  'GET /api/apps/app1/tables': { body: [table] },
};

test('the record page keeps what was typed through an ended session, and Try again saves it', async () => {
  serve({ ...tableRoutes, 'GET /api/tables/t1/records/r1': { body: record(1) },
    'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2001 }), version: 2 } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(name).toBeInTheDocument();
  expect(name).toHaveValue('Tractor 1 edited');
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('button', { name: 'Rename table Tractors' });
  expect(bodies('PATCH /api/tables/t1/records/r1')).toEqual([{ version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } }, { version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } }]);
});

test('the new-record page keeps what was typed through an ended session, and Try again saves it', async () => {
  serve({ ...tableRoutes, 'POST /api/tables/t1/records': { status: 201, body: record(5) } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, 'Tractor 5');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(name).toHaveValue('Tractor 5');
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('button', { name: 'Rename table Tractors' });
  expect(bodies('POST /api/tables/t1/records')).toEqual([{ values: { [NAME_ID]: 'Tractor 5' } }, { values: { [NAME_ID]: 'Tractor 5' } }]);
});

const savedCheck: RecordDto = { id: 'k1', version: 1, label: 'T-9', createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
  values: { f_k_text: 'T-9', f_k_num: 12.5, f_k_date: '2026-12-06', f_k_check: true, f_k_small: 'M', f_k_big: null, f_k_link: null, f_k_due: '2027-01-15' } };

test('a custom form\'s new entry keeps what was typed through an ended session, and Try again saves it', async () => {
  serve({ ...pickerLists, 'GET /api/forms/fm2': { body: everything }, 'POST /api/forms/fm2/records': { status: 201, body: savedCheck },
    'GET /api/tables/t13/records/k1': { body: savedCheck } });
  renderApp(<App />, '/forms/fm2');
  const user = userEvent.setup();
  const note = await screen.findByLabelText('Note');
  await user.type(note, '9');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(note).toHaveValue('T-9');
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  const posts = bodies('POST /api/forms/fm2/records');
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[0]).toMatchObject({ values: { f_k_text: 'T-9' } });
});

const editRoutes = { ...pickerLists, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/forms/fm1': { body: loadView }, 'GET /api/tables/t12/records/l1': { body: saved1 } };

test('a record changed through a custom form keeps what was typed through an ended session, and Try again saves it', async () => {
  serve({ ...editRoutes, 'PATCH /api/forms/fm1/records/l1': { body: { ...load(1, { ...saved1.values, f_gross: 81000 }), version: 2 } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(gross).toHaveValue('81000');
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('PATCH /api/forms/fm1/records/l1')).toEqual([{ version: 1, values: { f_gross: '81000' } }, { version: 1, values: { f_gross: '81000' } }]);
});

test('the designer keeps its changes through an ended session, and Try again saves them', async () => {
  serve({ ...pickerLists, 'GET /api/forms/fm1': { body: loadView }, 'PATCH /api/forms/fm1': { body: { ...loadView.form, name: 'Quick load' } },
    'GET /api/tables/t12': { body: loadView.table }, 'GET /api/tables/t12/records': { body: { items: [], nextCursor: null } },
    'GET /api/tables/t12/forms': { body: [] } });
  renderApp(<App />, '/forms/fm1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Form name');
  await user.clear(name);
  await user.type(name, 'Quick load');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(name).toHaveValue('Quick load');
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('button', { name: 'Rename table Loads' });
  const patches = bodies('PATCH /api/forms/fm1');
  expect(patches).toHaveLength(2);
  expect(patches[1]).toEqual(patches[0]);
  expect(patches[0]).toMatchObject({ name: 'Quick load' });
});

test('the role editor keeps every choice through an ended session, and Try again sends the same role once signed in', async () => {
  serve({ ...roleRoutes, 'PATCH /api/roles/role1': (b) => ({ body: { ...shopCrew, ...(b as object), version: 4 } }) });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  const add = within(screen.getByRole('group', { name: 'Work Orders' })).getByLabelText('Add records');
  await user.click(add);
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(add).toBeChecked();
  await signInAgain(user);
  expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('heading', { level: 1, name: 'Roles' });
  const patches = bodies('PATCH /api/roles/role1');
  expect(patches).toHaveLength(2);
  expect(patches[1]).toEqual(patches[0]);
});

test('the People page keeps the choice it was saving through an ended session, and Try again saves it once signed in', async () => {
  const members = [{ userId: 'u1', name: 'Ben Calaway', email: 'ben@example.com', pending: false, role: 'owner' },
    { userId: 'u-sam', name: 'sam@example.com', email: 'sam@example.com', pending: false, role: null }];
  serve({ ...roleRoutes, 'GET /api/apps/app1/members': { body: members }, 'PUT /api/apps/app1/members/u-sam': { body: { ...members[1], role: 'role1' } } });
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of sam@example.com');
  session.ended = true;
  await user.selectOptions(select, 'Shop crew');
  await screen.findByRole('dialog', { name: 'Your session ended' });
  await signInAgain(user);
  const line = select.closest('li')!;
  expect(within(line).getByRole('alert')).toHaveTextContent(NOT_SAVED);
  await user.click(within(line).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent('sam@example.com now has the role Shop crew.'));
  expect(bodies('PUT /api/apps/app1/members/u-sam')).toEqual([{ role: 'role1' }, { role: 'role1' }]);
});

test('a role delete met by an ended session is said in its question, and Delete sends it again once signed in', async () => {
  serve({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 } });
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Shop crew' }));
  const question = screen.getByRole('alertdialog');
  session.ended = true;
  await user.click(within(question).getByRole('button', { name: 'Delete' }));
  await signInAgain(user);
  expect(within(question).getByRole('alert')).toHaveTextContent('Your session ended. Sign in, then try again.');
  await user.click(within(question).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(bodies('DELETE /api/roles/role1')).toHaveLength(2);
});

test('a background fetch meeting an ended session while a form holds typed values shows the dialog and keeps them', async () => {
  serve(editRoutes);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/forms/fm1/records/l1', client);
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  session.ended = true;
  void client.invalidateQueries();
  await screen.findByRole('dialog', { name: 'Your session ended' });
  expect(gross).toHaveValue('81000');
  await signInAgain(user);
  expect(screen.getByLabelText('Gross')).toHaveValue('81000');
});

test('Sign out in the dialog with typed values asks first: Stay keeps everything, Leave goes to the sign-in page', async () => {
  serve(editRoutes);
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  await user.click(within(dialog).getByRole('link', { name: 'Sign out' }));
  await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_QUESTION })).getByRole('button', { name: 'Stay' }));
  expect(screen.getByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(gross).toHaveValue('81000');
  await user.click(within(dialog).getByRole('link', { name: 'Sign out' }));
  await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_QUESTION })).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  // The same sign-out as the header's: the server is told, so no session cookie outlives it.
  expect(bodies('POST /api/auth/logout')).toHaveLength(1);
});

test('the header\'s Sign out with typed values asks first: Stay keeps everything, Leave signs out', async () => {
  serve({ ...editRoutes, 'POST /api/auth/logout': { status: 204 } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_QUESTION })).getByRole('button', { name: 'Stay' }));
  expect(gross).toHaveValue('81000');
  expect(bodies('POST /api/auth/logout')).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_QUESTION })).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(bodies('POST /api/auth/logout')).toHaveLength(1);
});

test('the header\'s Sign out in the designer with changes asks the designer\'s question; with nothing typed it signs out at once', async () => {
  serve({ ...pickerLists, 'GET /api/forms/fm1': { body: loadView }, 'POST /api/auth/logout': { status: 204 } });
  renderApp(<App />, '/forms/fm1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Form name');
  await user.type(name, '!');
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_DESIGN })).getByRole('button', { name: 'Stay' }));
  await user.clear(name);
  await user.type(name, 'Load entry');
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('the dialog\'s Sign out still goes to the sign-in page when the server cannot be told', async () => {
  serve({ ...editRoutes, 'POST /api/auth/logout': { status: 500, body: { error: { code: 'internal', message: 'Something went wrong' } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '81000');
  session.ended = true;
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  // The logout request itself is the one that fails with a server error rather than an ended session.
  session.ended = false;
  await user.click(within(dialog).getByRole('link', { name: 'Sign out' }));
  // Typed values: the leave question comes first, as it does for the header.
  await user.click(within(screen.getByRole('alertdialog', { name: LEAVE_QUESTION })).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(bodies('POST /api/auth/logout')).toHaveLength(1);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

describe('a different person signing in through the dialog', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'location')!;
  const assign = vi.fn();
  beforeEach(() => {
    assign.mockReset();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', original);
  });

  async function typedAndEnded(user: ReturnType<typeof userEvent.setup>) {
    serve(editRoutes);
    renderApp(<App />, '/forms/fm1/records/l1');
    const gross = await screen.findByLabelText('Gross');
    await user.clear(gross);
    await user.type(gross, '81000');
    session.ended = true;
    await user.click(screen.getByRole('button', { name: 'Save' }));
    return screen.findByRole('dialog', { name: 'Your session ended' });
  }

  test('with values typed, the page reloads at /apps without the browser\'s leave prompt, and the dialog can be used again if it does not', async () => {
    const user = userEvent.setup();
    const dialog = await typedAndEnded(user);
    // Typed values hold the browser's prompt while the page is open...
    const before = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    // ...but they belonged to the first person, so signing in as someone else switches every guard off first.
    session.me = { ...owner, userId: 'u2', email: 'sam@example.com' };
    await user.type(within(dialog).getByLabelText('Password'), 'another password 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/apps'));
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    // The reload did not happen here (assign does nothing), and the dialog is not left unusable.
    await vi.waitFor(() => expect(within(dialog).getByRole('button', { name: 'Sign in' })).toBeEnabled());
  });

  test('if the reload does not happen and the first person signs in again, what is typed is guarded again', async () => {
    const user = userEvent.setup();
    const dialog = await typedAndEnded(user);
    session.me = { ...owner, userId: 'u2', email: 'sam@example.com' };
    await user.type(within(dialog).getByLabelText('Password'), 'another password 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(within(dialog).getByRole('button', { name: 'Sign in' })).toBeEnabled());
    const open = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(open);
    expect(open.defaultPrevented).toBe(false);
    session.me = owner;
    await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const again = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(true);
  });

  test('the same person signing in is not reloaded, and the guard still asks', async () => {
    const user = userEvent.setup();
    const dialog = await typedAndEnded(user);
    await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
    await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(assign).not.toHaveBeenCalled();
    const stay = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(stay);
    expect(stay.defaultPrevented).toBe(true);
  });
});

test('the dialog\'s Sign out sends one logout however often it is pressed, and Sign in is off meanwhile', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  serve({ ...editRoutes, 'POST /api/auth/logout': async () => { await gate; return { status: 204 }; } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<App />, '/forms/fm1/records/l1', client);
  const user = userEvent.setup();
  await screen.findByLabelText('Gross');
  session.ended = true;
  void client.invalidateQueries();
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  // The server takes the logout (the dialog only shows because of the earlier 401).
  session.ended = false;
  const out = within(dialog).getByRole('link', { name: 'Sign out' });
  await user.click(out);
  await user.click(out);
  expect(bodies('POST /api/auth/logout')).toHaveLength(1);
  expect(within(dialog).getByRole('button', { name: 'Sign in' })).toHaveAttribute('aria-disabled', 'true');
  release();
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(bodies('POST /api/auth/logout')).toHaveLength(1);
});
