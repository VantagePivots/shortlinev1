import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { record, table, YEAR_ID } from './fixtures';

const base = {
  'GET /api/me': { body: owner },
  'GET /api/tables/t1': { body: table },
  'GET /api/tables/t1/records': { body: { items: [record(1)], nextCursor: null } },
};

function calls(method: string) {
  return fetchMock.mock.calls.filter((c) => c[1]?.method === method);
}

test('a table that is not there says so and links back to the app list', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/tables/t1');
  expect(await screen.findByText("This table doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/');
});

test('the table page shows its name, fields and the main actions', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  expect(await screen.findByRole('heading', { name: /Tractors/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add field' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'New record' })).toBeInTheDocument();
  expect(await screen.findByLabelText('Name for record 1')).toHaveValue('Tractor 1');
});

test('New record opens the record page in new mode', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  await userEvent.setup().click(await screen.findByRole('button', { name: 'New record' }));
  expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
  expect(screen.getByLabelText('Year')).toBeInTheDocument();
});

test('the table name is the button that opens rename, and renaming sends the new name', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1': { body: { ...table, name: 'Machines' } } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  expect(screen.queryByRole('button', { name: 'Rename table' })).not.toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Rename table Tractors' }));
  const name = screen.getByLabelText('Table name');
  await user.clear(name);
  await user.type(name, 'Machines');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ name: 'Machines' });
});

test('deleting a field asks first', async () => {
  mockApi({ ...base, 'DELETE /api/fields/f_year': { status: 204 } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Field options for Year' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent("Delete \"Year\"? This can't be undone.");
  expect(calls('DELETE')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(calls('DELETE')).toHaveLength(0);

  await user.click(screen.getByRole('button', { name: 'Field options for Year' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  expect(String(calls('DELETE')[0]?.[0])).toBe(`/api/fields/${YEAR_ID}`);
});

test('the Required toggle is offered for a number field but not for a checkbox', async () => {
  const withCheckbox = { ...table, fields: [...table.fields, { id: 'f_done', tableId: 't1', name: 'Done', type: 'checkbox' as const, required: false, position: 2, options: null }] };
  mockApi({ ...base, 'GET /api/tables/t1': { body: withCheckbox } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Field options for Year' }));
  expect(screen.getByRole('button', { name: 'Required' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  await user.click(screen.getByRole('button', { name: 'Field options for Done' }));
  expect(screen.queryByRole('button', { name: 'Required' })).not.toBeInTheDocument();
});
