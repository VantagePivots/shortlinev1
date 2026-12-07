import '@testing-library/jest-dom/vitest';
import createFetchMock from 'vitest-fetch-mock';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

const fetchMock = createFetchMock(vi);
fetchMock.enableMocks();

beforeEach(() => {
  fetchMock.resetMocks();
});

afterEach(() => {
  cleanup();
  // Nothing a test kept for its tab (seeing an app as a role) is there for the next.
  sessionStorage.clear();
});

declare global {
  // eslint-disable-next-line no-var
  var fetchMock: typeof fetchMock;
}
globalThis.fetchMock = fetchMock;
