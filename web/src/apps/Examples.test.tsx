import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { EXAMPLES_NONE_LEFT, examplesUnsureText } from './Examples';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
  'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
};
const INTRO = 'This app came with example records, so its forms and reports have something to show.';
const QUESTION = 'Remove the example records? Any you have changed are kept.';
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

test('when some are kept the page says which and why, the part stays, and focus is back on its button', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Remove the example records' });
  await user.click(button);
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 2 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 5, changed: 1, linked: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed 5 example records. 1 was kept because it was changed. 2 were kept because other records link to them.')).toBeInTheDocument();
  expect(screen.getByText(INTRO)).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Remove the example records' })).toHaveFocus());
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
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 0 } }, 'POST /api/apps/app1/examples/remove': { status: 502, body: 'Bad gateway' } });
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
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 3 } }, 'POST /api/apps/app1/examples/remove': { status: 502, body: 'Bad gateway' } });
  const dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  const first = await within(dialog).findByRole('alert');
  expect(first).toHaveTextContent(examplesUnsureText(3));
  expect(examplesUnsureText(3)).toBe("Shortline couldn't be reached to find out what was removed. This app still holds 3 example records. Press Remove to try again.");
  // The count cannot be read either: the dialog says only that it is not known.
  mockApi({ ...base, 'GET /api/apps/app1/examples': { status: 502, body: 'Bad gateway' }, 'POST /api/apps/app1/examples/remove': { status: 502, body: 'Bad gateway' } });
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(examplesUnsureText(null)));
  expect(examplesUnsureText(null)).toBe("Shortline couldn't be reached to find out what was removed. Press Remove to try again.");
  expect(removes()).toBe(2);
});
