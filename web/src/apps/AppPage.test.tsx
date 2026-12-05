import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';

const tables = [{ id: 't1', appId: 'app1', name: 'Tractors', fields: [] }];
const base = {
  'GET /api/me': { body: owner },
  'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] },
  'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: tables },
};

test('the app page lists its tables as cards', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('heading', { name: 'Shop' })).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Tractors' })).toHaveAttribute('href', '/tables/t1');
});

test('New table creates a table and shows its card', async () => {
  mockApi({ ...base, 'POST /api/apps/app1/tables': { status: 201, body: { id: 't2', appId: 'app1', name: 'Barns', fields: [] } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'New table' }));
  await user.type(screen.getByLabelText('Table name'), 'Barns');
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [...tables, { id: 't2', appId: 'app1', name: 'Barns', fields: [] }] }, 'POST /api/apps/app1/tables': { status: 201, body: { id: 't2', appId: 'app1', name: 'Barns', fields: [] } } });
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('link', { name: 'Barns' })).toHaveAttribute('href', '/tables/t2');
  const post = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST');
  expect(JSON.parse(String(post?.[1]?.body))).toEqual({ name: 'Barns' });
});

test('a taken table name shows the message by the name box', async () => {
  mockApi({ ...base, 'POST /api/apps/app1/tables': { status: 409, body: { error: { code: 'conflict', message: 'A table named "Tractors" already exists' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'New table' }));
  const name = screen.getByLabelText('Table name');
  await user.type(name, 'Tractors');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByText('A table named "Tractors" already exists');
  expect(name).toHaveAccessibleDescription('A table named "Tractors" already exists');
});
