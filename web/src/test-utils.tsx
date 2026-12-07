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
 * A gate for requests: `wait()` resolves at the next `release()`. A `release()` answers every request waiting at that
 * moment; one called while none is waiting is kept, and lets the next request through at once (one request for each
 * such call), since a request can reach the mock after the page that sends it is already drawn.
 */
function hold() {
  const waiting: (() => void)[] = [];
  let early = 0;
  return {
    wait(): Promise<void> {
      if (early > 0) {
        early -= 1;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => { waiting.push(resolve); });
    },
    release(): void {
      if (waiting.length === 0) early += 1;
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

/**
 * As `mockApi`, but each request to `held` ("METHOD /path") waits for `gate.release()` before it is answered, so a test
 * can look at the page while that request is out. `release()` answers every request to it waiting then; one called
 * before the request has arrived lets that request through when it does. A request after those is held again.
 */
export function mockApiHolding(routes: Routes, held: string): { release(): void } {
  const gate = hold();
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    if (key === held) await gate.wait();
    return answer(routes, key);
  });
  return { release: gate.release };
}

/**
 * One held route of `mockApiGated`: `release()` answers every request to it that is waiting, or, when none is, lets the
 * next one through; `after`, when set, is its answer.
 */
export interface Gate { release(): void; after: { status?: number; body?: unknown } | null }

/**
 * As `mockApi`, but each request to one of `held` ("METHOD /path") waits for its own gate's `release()`, then is answered
 * with the gate's `after` when it is set and from `routes` otherwise. Returns the gate of a held route by its key. A
 * `release()` before the request has arrived lets that request through when it does; a request after it is held again.
 */
export function mockApiGated(routes: Routes, held: string[]): (key: string) => Gate {
  const gates = new Map<string, Gate & { wait(): Promise<void> }>();
  for (const key of held) {
    const { wait, release } = hold();
    gates.set(key, { wait, release, after: null });
  }
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    const gate = gates.get(key);
    if (!gate) return answer(routes, key);
    await gate.wait();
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
