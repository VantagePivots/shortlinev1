import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { appRoute, RouteError } from './RouteError';

function Broken(): null {
  throw new Error('secret detail');
}

afterEach(() => {
  vi.restoreAllMocks();
});

test('a page that throws while drawing shows the plain error page, with no detail of the failure', async () => {
  // The failure is logged by React; the page is what is under test.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const router = createMemoryRouter([appRoute(<Broken />)], { initialEntries: ['/tables/t1'] });
  render(<RouterProvider router={router} />);
  expect(await screen.findByRole('heading', { level: 1, name: 'Something went wrong.' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  expect(document.body).not.toHaveTextContent('secret detail');
  expect(document.body).not.toHaveTextContent('Unexpected Application Error');
});

test('Reload reloads the page', async () => {
  const reload = vi.fn();
  const router = createMemoryRouter([{ path: '*', element: <RouteError reload={reload} /> }]);
  render(<RouterProvider router={router} />);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));
  expect(reload).toHaveBeenCalledTimes(1);
});
