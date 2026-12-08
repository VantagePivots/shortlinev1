import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { EXAMPLES_NONE_LEFT, EXAMPLES_UNCOUNTED, examplesUnsureText } from './Examples';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
  'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
};
const INTRO = 'This app came with example records, so its forms and reports have something to show.';
const QUESTION = 'Remove the example records? Any you have changed are kept.';
const lost = { status: 502, body: 'Bad gateway' };
const removes = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith('/examples/remove')).length;

test('an app with example records says so and offers to remove them; with none, or when the count cannot be read, it says nothing', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  const first = renderApp(<App />, '/apps/app1');
  expect(await screen.findByText(INTRO)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove the example records' })).toBeInTheDocument();
  first.unmount();
  for (const examples of [{ body: { count: 0 } }, { status: 503, body: { error: { code: 'busy', message: 'x' } } }, undefined]) {
    mockApi({ ...base, 'GET /api/apps/app1/examples': examples });
    const view = renderApp(<App />, '/apps/app1');
    await screen.findByRole('button', { name: 'Rename app Shop' });
    await screen.findByText('This app has no tables yet. Use New table to make the first one.');
    expect(screen.queryByText(INTRO)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove the example records' })).not.toBeInTheDocument();
    view.unmount();
  }
});

test('a person who may not design the app is not offered the removal', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  await screen.findByText("Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.");
  expect(screen.queryByText(INTRO)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove the example records' })).toBeNull();
});

test('Remove asks first; once every example is gone the part goes, the page says how many were removed, and focus is on the heading', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  const dialog = screen.getByRole('alertdialog', { name: QUESTION });
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(within(dialog).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 0 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 8, changed: 0, linked: 0 } } });
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  expect((await screen.findByText('Removed 8 example records.')).closest('[role="status"]')).not.toBeNull();
  await vi.waitFor(() => expect(screen.queryByText(INTRO)).not.toBeInTheDocument());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('when the count cannot be read after a removal, the page says what was removed and kept, the part stays as last counted, and focus is back on its button', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Remove the example records' });
  await user.click(button);
  mockApi({ ...base, 'GET /api/apps/app1/examples': { status: 503, body: { error: { code: 'busy', message: 'Busy' } } },
    'POST /api/apps/app1/examples/remove': { body: { removed: 5, changed: 1, linked: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed 5 example records. 1 was kept because it was changed. 2 were kept because other records link to them.')).toBeInTheDocument();
  expect(screen.getByText(INTRO)).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Remove the example records' })).toHaveFocus());
});

test('when the ones kept are the person\'s own records now, the count read again is 0: the page says how many were kept and why, and the part goes for good', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 0 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 5, changed: 1, linked: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect((await screen.findByText('Removed 5 example records. 1 was kept because it was changed. 2 were kept because other records link to them.'))
    .closest('[role="status"]')).not.toBeNull();
  await vi.waitFor(() => expect(screen.queryByText(INTRO)).not.toBeInTheDocument());
  expect(screen.queryByRole('button', { name: 'Remove the example records' })).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('while the removal is out the dialog holds its buttons; a failure is said in the dialog, new each time, and Remove can be pressed again', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } },
    'POST /api/apps/app1/examples/remove': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } },
  ['POST /api/apps/app1/examples/remove']);
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  const dialog = screen.getByRole('alertdialog');
  const remove = within(dialog).getByRole('button', { name: 'Remove' });
  // The dialog's status line is there, empty, before it has anything to say.
  expect(within(dialog).getByRole('status')).toHaveTextContent('');
  await user.click(remove);
  expect(within(dialog).getByRole('status')).toHaveTextContent('Removing the example records...');
  expect(remove).toHaveAttribute('aria-disabled', 'true');
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(remove);
  await user.keyboard('{Escape}');
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  gate('POST /api/apps/app1/examples/remove').release();
  const alert = await within(dialog).findByRole('alert');
  expect(alert).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(within(dialog).getByRole('status')).toHaveTextContent('');
  expect(removes()).toBe(1);
  gate('POST /api/apps/app1/examples/remove').after = { body: { removed: 8, changed: 0, linked: 0 } };
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  gate('POST /api/apps/app1/examples/remove').release();
  expect(await screen.findByText('Removed 8 example records.')).toBeInTheDocument();
});

test('a lost answer to Remove reads the count again: with none left the part goes and the page says so', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 0 } }, 'POST /api/apps/app1/examples/remove': lost });
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect((await screen.findByText(EXAMPLES_NONE_LEFT)).closest('[role="status"]')).not.toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.queryByText(INTRO)).toBeNull();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  expect(removes()).toBe(1);
});

test('a lost answer to Remove with examples left says how many the server counts, in the dialog, and Remove can be pressed again', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 3 } }, 'POST /api/apps/app1/examples/remove': lost });
  const dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(examplesUnsureText(3));
  expect(examplesUnsureText(3)).toBe("The answer to Remove didn't arrive. This app still holds 3 example records. Press Remove to remove them.");
  expect(examplesUnsureText(1)).toBe("The answer to Remove didn't arrive. This app still holds 1 example record. Press Remove to remove it.");
  expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 0 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 3, changed: 0, linked: 0 } } });
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed 3 example records.')).toBeInTheDocument();
  expect(removes()).toBe(2);
});

test('when the count cannot be read after a lost answer either, the dialog says so; its Try again reads the count, never the removal', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  const dialog = screen.getByRole('alertdialog');
  mockApi({ ...base, 'GET /api/apps/app1/examples': lost, 'POST /api/apps/app1/examples/remove': lost });
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  const first = await within(dialog).findByRole('alert');
  expect(first).toHaveTextContent(EXAMPLES_UNCOUNTED);
  expect(EXAMPLES_UNCOUNTED).toBe("The answer to Remove didn't arrive, and the example records couldn't be counted. Press Try again to count them.");
  const retry = within(dialog).getByRole('button', { name: 'Try again' });
  // Still unreadable: a new alert, focus kept on Try again, and no removal sent.
  await user.click(retry);
  await waitFor(() => expect(within(dialog).getByRole('alert')).not.toBe(first));
  expect(within(dialog).getByRole('alert')).toHaveTextContent(EXAMPLES_UNCOUNTED);
  expect(retry).toHaveFocus();
  // Readable: the words say how many are left, Try again goes, and focus goes to Remove.
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 1 } }, 'POST /api/apps/app1/examples/remove': lost });
  await user.click(retry);
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(examplesUnsureText(1)));
  expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
  await vi.waitFor(() => expect(within(dialog).getByRole('button', { name: 'Remove' })).toHaveFocus());
  expect(removes()).toBe(1);
});

test('a member holding a role sends no request for the example records', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  await screen.findByText("Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.");
  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/examples'))).toBe(false);
});

test('a session that ends during Remove: the dialog stays and the page says nothing; once signed in Remove is free, and nothing was sent again on its own', async () => {
  const routes: Record<string, { status?: number; body?: unknown }> = {
    ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 8, changed: 0, linked: 0 } },
  };
  let ended = false;
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    const json = (status: number, value: unknown) => ({ status, body: JSON.stringify(value) });
    if (key === 'POST /api/auth/login') {
      ended = false;
      return json(200, {});
    }
    if (ended) return json(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
    const hit = routes[key];
    return hit ? json(hit.status ?? 200, hit.body ?? {}) : json(404, { error: { code: 'not_found', message: `unmocked ${key}` } });
  });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  ended = true;
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
  const signIn = await screen.findByRole('dialog', { name: 'Your session ended' });
  const confirm = screen.getByRole('alertdialog', { name: QUESTION });
  expect(within(confirm).queryByRole('alert')).toBeNull();
  expect(document.querySelector('.examples-status')).toHaveTextContent('');
  await user.type(within(signIn).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(signIn).getByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Your session ended' })).toBeNull());
  const remove = within(screen.getByRole('alertdialog', { name: QUESTION })).getByRole('button', { name: 'Remove' });
  expect(remove).not.toHaveAttribute('aria-disabled');
  expect(removes()).toBe(1);
  await user.click(remove);
  expect(await screen.findByText('Removed 8 example records.')).toBeInTheDocument();
  expect(removes()).toBe(2);
});

test('two presses of Remove in one moment send one removal', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } },
    'POST /api/apps/app1/examples/remove': { body: { removed: 8, changed: 0, linked: 0 } } }, ['POST /api/apps/app1/examples/remove']);
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  const remove = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' });
  fireEvent.click(remove);
  fireEvent.click(remove);
  gate('POST /api/apps/app1/examples/remove').release();
  expect(await screen.findByText('Removed 8 example records.')).toBeInTheDocument();
  expect(removes()).toBe(1);
});

test('a session that ends while Try again counts the examples: the dialog says nothing of its own, and once signed in Try again is free', async () => {
  const routes: Record<string, { status?: number; body?: unknown }> = {
    ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } }, 'POST /api/apps/app1/examples/remove': lost,
  };
  let ended = false;
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    const json = (status: number, value: unknown) => ({ status, body: JSON.stringify(value) });
    if (key === 'POST /api/auth/login') {
      ended = false;
      return json(200, {});
    }
    if (ended) return json(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
    const hit = routes[key];
    return hit ? json(hit.status ?? 200, hit.body ?? {}) : json(404, { error: { code: 'not_found', message: `unmocked ${key}` } });
  });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  routes['GET /api/apps/app1/examples'] = lost;
  const dialog = screen.getByRole('alertdialog', { name: QUESTION });
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(EXAMPLES_UNCOUNTED);
  ended = true;
  await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
  const signIn = await screen.findByRole('dialog', { name: 'Your session ended' });
  await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
  expect(dialog).not.toHaveTextContent(EXAMPLES_UNCOUNTED);
  await user.type(within(signIn).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(signIn).getByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Your session ended' })).toBeNull());
  const retry = within(dialog).getByRole('button', { name: 'Try again' });
  expect(retry).not.toHaveAttribute('aria-disabled');
  routes['GET /api/apps/app1/examples'] = { body: { count: 2 } };
  await user.click(retry);
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(examplesUnsureText(2)));
  expect(removes()).toBe(1);
});
