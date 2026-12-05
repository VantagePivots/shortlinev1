import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from './AuthProvider';
import { mockApi, owner } from '../test-utils';

function RefreshButton() {
  const { me, refresh } = useAuth();
  return (
    <>
      <p>{me ? `Signed in as ${me.email}` : 'Nobody'}</p>
      <button type="button" onClick={() => void refresh()}>Refresh</button>
    </>
  );
}

test('refresh clears the previous user\'s cached data before loading who is signed in', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['apps'], [{ id: 'old', name: 'Someone else\'s app' }]);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AuthProvider><RefreshButton /></AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('Nobody');
  expect(client.getQueryData(['apps'])).toBeDefined();

  mockApi({ 'GET /api/me': { body: { ...owner, email: 'sam@example.com' } } });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Signed in as sam@example.com')).toBeInTheDocument();
  expect(client.getQueryData(['apps'])).toBeUndefined();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});
