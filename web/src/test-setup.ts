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
});

declare global {
  // eslint-disable-next-line no-var
  var fetchMock: typeof fetchMock;
}
globalThis.fetchMock = fetchMock;
