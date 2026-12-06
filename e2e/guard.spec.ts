import { expect, test } from '@playwright/test';
import { letThrough } from './guard.ts';

const api = 'http://localhost:5173/api/tables/t1/records?limit=50&sort=id&dir=asc';

test('the guard lets through handled API answers and a fetch cancelled by leaving the page', () => {
  expect(letThrough({ kind: 'console', text: 'Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)', url: api })).toBe(true);
  expect(letThrough({ kind: 'console', text: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)', url: api })).toBe(true);
  expect(letThrough({ kind: 'pageerror', text: `Fetch API cannot load ${api} due to access control checks.`, url: '' })).toBe(true);
});

test('the guard still fails everything else', () => {
  const script = 'http://localhost:5173/src/main.tsx';
  expect(letThrough({ kind: 'console', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)', url: script })).toBe(false);
  expect(letThrough({ kind: 'console', text: 'Warning: Each child in a list should have a unique "key" prop.', url: script })).toBe(false);
  expect(letThrough({ kind: 'pageerror', text: `Fetch API cannot load ${script} due to access control checks.`, url: '' })).toBe(false);
  expect(letThrough({ kind: 'pageerror', text: 'TypeError: undefined is not an object', url: '' })).toBe(false);
  // The cancelled-fetch text is a page error only; as a console message it is not let through.
  expect(letThrough({ kind: 'console', text: `Fetch API cannot load ${api} due to access control checks.`, url: api })).toBe(false);
});
