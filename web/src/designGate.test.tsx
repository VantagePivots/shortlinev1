import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen } from '@testing-library/react';
import { App } from './App';
import { standing } from './account/fixtures';
import { roleRoutes } from './roles/fixtures';
import { mockApi, mockApiHolding, owner, renderApp } from './test-utils';

const OWNER_OPERATOR = 'Shortline has paused this account, so nothing can be added or changed. Write to support@shortline.example about it; everything is still here.';
const NOT_OWNER = "This account is paused, so nothing can be added or changed. Ask Dana Reyes, the account's owner, about it; everything is still here.";
const reads = (path: string) => fetchMock.mock.calls.filter((c) => String(c[0]) === path);

const paused = (role: 'owner' | 'admin' | 'member', isOwner: boolean) => ({
  ...roleRoutes,
  'GET /api/me': { body: { ...owner, isOwner } },
  'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role, frozen: true }] },
  'GET /api/account/standing': { body: standing({ state: 'paused', isOwner, usage: null, pausedWhy: isOwner ? 'operator' : null }) },
});

test('a design page of a paused account says what a form says, to the owner and to an App admin, and reads nothing to design', async () => {
  for (const [role, isOwner, words] of [['owner', true, OWNER_OPERATOR], ['admin', false, NOT_OWNER]] as const) {
    mockApi(paused(role, isOwner));
    const page = renderApp(<App />, '/apps/app1/roles');
    expect(await screen.findByText(words)).toBeVisible();
    expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
    expect(screen.queryByRole('link', { name: 'New role' })).toBeNull();
    page.unmount();
  }
  expect(reads('/api/apps/app1/roles')).toEqual([]);
});

test('a member of a paused account is told the design page is not there, as before', async () => {
  mockApi(paused('member', false));
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.queryByText(NOT_OWNER)).toBeNull();
});

test('a design page open when the account is paused: its refused read reads the apps again, and the paused words take its place with focus on the heading', async () => {
  const refused = { status: 403, body: { error: { code: 'forbidden', message: OWNER_OPERATOR } } };
  const gate = mockApiHolding({ ...roleRoutes, 'GET /api/account/standing': { body: standing() }, 'GET /api/apps/app1/roles': refused }, 'GET /api/apps/app1/roles');
  renderApp(<App />, '/apps/app1/roles');
  await vi.waitFor(() => expect(reads('/api/apps/app1/roles')).toHaveLength(1));
  mockApi({ ...paused('owner', true), 'GET /api/apps/app1/roles': refused });
  gate.release();
  // The refusal's alert goes with the page it was on; the same words stand in its place.
  await vi.waitFor(() => expect([screen.queryByRole('alert'), screen.queryByText(OWNER_OPERATOR)?.tagName]).toEqual([null, 'P']));
  expect(screen.getByText(OWNER_OPERATOR)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

test('the words in place of a form wrap a word longer than a phone is wide (an owner known only by a long email address)', () => {
  const styles = readFileSync(join(__dirname, 'styles.css'), 'utf8');
  expect(/\.limit-words \{[^}]*overflow-wrap: anywhere;/.exec(styles)).not.toBeNull();
});
