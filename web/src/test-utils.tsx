import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, useRouteError } from 'react-router-dom';
import { AuthProvider } from './auth/AuthProvider';
import userEvent from '@testing-library/user-event';
import type { Me } from '@shortline/shared';

export const owner: Me = { userId: 'u1', email: 'ben@example.com', accountId: 'a1', accountName: 'Vantage', isOwner: true };

interface Routes { [path: string]: { status?: number; body?: unknown } | undefined }

function answer(routes: Routes, key: string) {
  const hit = routes[key];
  if (!hit) return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
  const status = hit.status ?? 200;
  // A 204 has no body, and Response refuses to carry one.
  return { status, body: status === 204 ? undefined : JSON.stringify(hit.body ?? {}) };
}

/** Answers fetches by "METHOD /path"; anything unlisted is a 404 so a missed route fails loudly. */
export function mockApi(routes: Routes): void {
  fetchMock.mockResponse((req) => Promise.resolve(answer(routes, `${req.method} ${new URL(req.url, 'http://localhost').pathname}`)));
}

/**
 * As `mockApi`, but each request to `held` ("METHOD /path") waits for `gate.release()` before it is answered, so a test
 * can look at the page while that request is out.
 */
export function mockApiHolding(routes: Routes, held: string): { release(): void } {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === held) await new Promise<void>((resolve) => { gate.release = resolve; });
    return answer(routes, key);
  });
  return gate;
}

/** A page that failed while drawing is thrown on, so the test fails, where the app would show its error page. */
function Rethrow(): null {
  throw useRouteError();
}

/**
 * Renders `ui` at `path` the way main.tsx renders the app: inside a data router with one route that takes every address.
 * Unlike the app, a page that throws while drawing fails the test instead of showing an error page.
 */
export function renderApp(ui: ReactElement, path = '/', client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const router = createMemoryRouter([{ path: '*', element: <AuthProvider>{ui}</AuthProvider>, errorElement: <Rethrow /> }], { initialEntries: [path] });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** user-event reads [ and { as key names; doubling them types them as they are. */
export const typeText = (user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) => user.type(el, text.replace(/[[{]/g, '$&$&'));
