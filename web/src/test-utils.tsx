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

/** One held route of `mockApiGated`: `release()` answers every request to it that is waiting; `after`, when set, is its answer. */
export interface Gate { release(): void; after: { status?: number; body?: unknown } | null }

/**
 * As `mockApi`, but each request to one of `held` ("METHOD /path") waits for its own gate's `release()`, then is answered
 * with the gate's `after` when it is set and from `routes` otherwise. Returns the gate of a held route by its key.
 */
export function mockApiGated(routes: Routes, held: string[]): (key: string) => Gate {
  const gates = new Map<string, Gate & { waiting: (() => void)[] }>();
  for (const key of held) {
    const gate = {
      waiting: [] as (() => void)[],
      after: null as Gate['after'],
      release() { for (const resolve of gate.waiting.splice(0)) resolve(); },
    };
    gates.set(key, gate);
  }
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    const gate = gates.get(key);
    if (!gate) return answer(routes, key);
    await new Promise<void>((resolve) => { gate.waiting.push(resolve); });
    return gate.after ? answer({ [key]: gate.after }, key) : answer(routes, key);
  });
  return (key) => {
    const gate = gates.get(key);
    if (!gate) throw new Error(`${key} is not held`);
    return gate;
  };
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
