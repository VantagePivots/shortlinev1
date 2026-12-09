import { act, renderHook } from '@testing-library/react';
import { useDesk, DESK_WIDTH } from './useDesk';

const original = window.matchMedia;
afterEach(() => {
  window.matchMedia = original;
});

function stub(matches: boolean) {
  const listeners = new Set<() => void>();
  const state = { matches };
  window.matchMedia = ((query: string) => ({
    get matches() { return query === DESK_WIDTH && state.matches; },
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
  return { set(next: boolean) { state.matches = next; for (const fn of listeners) fn(); }, listeners };
}

test('the desk width is a minimum of 1024 px', () => {
  expect(DESK_WIDTH).toBe('(min-width: 1024px)');
});

test('it is false where the browser has no matchMedia', () => {
  // @ts-expect-error a browser without matchMedia
  window.matchMedia = undefined;
  expect(renderHook(() => useDesk()).result.current).toBe(false);
});

test('it follows the screen: true at desk width, false under it, and changes when the window crosses 1024 px', () => {
  const screen = stub(true);
  const { result, unmount } = renderHook(() => useDesk());
  expect(result.current).toBe(true);
  act(() => screen.set(false));
  expect(result.current).toBe(false);
  act(() => screen.set(true));
  expect(result.current).toBe(true);
  unmount();
  expect(screen.listeners.size).toBe(0);
});

test('a narrow screen answers false from the start', () => {
  stub(false);
  expect(renderHook(() => useDesk()).result.current).toBe(false);
});
