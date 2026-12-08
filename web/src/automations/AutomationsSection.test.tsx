import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useRef } from 'react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { AutomationSummary } from '@shortline/shared';
import { checkAutomation, RUN_MESSAGES, TRIGGER_KINDS } from '@shortline/shared/automations';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { appAutomationsPath, automationKey, automationPath, automationsKey, editAutomationPage, newAutomationPage, runLogPage, runsKey, runsPath } from './api';
import { AutomationsSection, arrivedFromAutomation, automationDeleteQuestion, SAVED_AUTOMATION, stateText } from './AutomationsSection';
import { farmAutomations, farmTables, overdueTurnedOff, summaries, view } from './fixtures';

const LIST = 'GET /api/apps/app1/automations';
const ORDER = 'PUT /api/apps/app1/automations/order';
const base = { 'GET /api/me': { body: owner } };
const line = (name: string, place: string) => screen.getByRole('group', { name: `${name}, place ${place}` });
const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => JSON.parse(String(c[1]?.body)));
const busy = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };

test("an app's automations in order, each with its table and state, to edit or delete; New automation and Run log", async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const section = await screen.findByRole('region', { name: 'Automations' });
  expect(within(section).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
    'Add net to inventory, place 1 of 3', 'Close finished work orders, place 2 of 3', 'Overdue work orders, place 3 of 3']);
  expect(line('Add net to inventory', '1 of 3')).toHaveTextContent('Loads. On');
  expect(line('Close finished work orders', '2 of 3')).toHaveTextContent('Work Orders. On. Its last 3 runs failed.');
  expect(line('Overdue work orders', '3 of 3')).toHaveTextContent(`Work Orders. ${RUN_MESSAGES.turnedOff}`);
  expect(within(section).getByRole('link', { name: 'Edit Overdue work orders' })).toHaveAttribute('href', '/automations/au3/edit');
  expect(within(section).getByRole('button', { name: 'Delete Overdue work orders' })).toBeInTheDocument();
  expect(within(section).getByRole('link', { name: 'New automation' })).toHaveAttribute('href', '/apps/app1/automations/new');
  expect(within(section).getByRole('link', { name: 'Run log' })).toHaveAttribute('href', '/apps/app1/automations/runs');
  const one = (extra: Partial<AutomationSummary>) => stateText({ ...summaries[0]!, ...extra });
  expect([one({}), one({ enabled: false }), one({ failedInARow: 1 }), one({ enabled: false, offReason: 'failures' })])
    .toEqual(['On', 'Off', 'On. Its last run failed.', RUN_MESSAGES.turnedOff]);
});

test('an app with none says so; a person who may not design the app has no section at all', async () => {
  mockApi({ ...base, [LIST]: { body: [] } });
  const first = renderApp(<AutomationsSection appId="app1" arrived={false} />);
  expect(await screen.findByText('No automations yet.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'New automation' })).toBeInTheDocument();
  first.unmount();
  for (const answer of [{ status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } },
    { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } }]) {
    mockApi({ ...base, [LIST]: answer });
    const drawn = renderApp(<><AutomationsSection appId="app1" arrived={false} /><p>after</p></>);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/automations'))).toBe(true));
    await screen.findByText('after');
    expect(screen.queryByRole('heading', { name: 'Automations' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    drawn.unmount();
    fetchMock.mockClear();
  }
});

test('a list that could not be read says so with Try again, which holds its button, then puts focus on the heading', async () => {
  mockApi({ ...base, [LIST]: busy });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  const gate = mockApiHolding({ ...base, [LIST]: { body: summaries } }, LIST);
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  // Held as every held control is: a key but Tab does nothing.
  expect(fireEvent.keyDown(again, { key: 'Enter' })).toBe(false);
  expect(screen.getByText('Loading automations...')).toBeInTheDocument();
  await act(async () => { gate.release(); });
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getAllByRole('group')).toHaveLength(3);
});

test('Move down sends the new order, holds every move button until it is answered, says where the automation went and keeps focus', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  const down = within(await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' })).getByRole('button', { name: 'Move down' });
  const moved = [summaries[1]!, summaries[0]!, summaries[2]!];
  const gate = mockApiHolding({ ...base, [LIST]: { body: moved }, [ORDER]: { body: moved } }, ORDER);
  await user.click(down);
  await vi.waitFor(() => expect(puts()).toEqual([{ ids: ['au2', 'au1', 'au3'] }]));
  for (const button of screen.getAllByRole('button', { name: /^Move / })) {
    if (!(button as HTMLButtonElement).disabled) expect(button).toHaveAttribute('aria-disabled', 'true');
  }
  await user.click(down);
  expect(puts()).toHaveLength(1);
  await act(async () => { gate.release(); });
  const now = await screen.findByRole('group', { name: 'Add net to inventory, place 2 of 3' });
  expect(screen.getByText('Add net to inventory moved to position 2 of 3')).toHaveAttribute('role', 'status');
  await vi.waitFor(() => expect(within(now).getByRole('button', { name: 'Move down' })).toHaveFocus());
  // To the end of the list: Move down is no longer there to hold focus, so Move up of the same line takes it.
  const last = [summaries[1]!, summaries[2]!, summaries[0]!];
  mockApi({ ...base, [LIST]: { body: last }, [ORDER]: { body: last } });
  await user.click(within(now).getByRole('button', { name: 'Move down' }));
  const end = await screen.findByRole('group', { name: 'Add net to inventory, place 3 of 3' });
  await vi.waitFor(() => expect(within(end).getByRole('button', { name: 'Move up' })).toHaveFocus());
});

test('a move that fails leaves the order as it was and says so in a fresh alert each time', async () => {
  mockApi({ ...base, [LIST]: { body: summaries }, [ORDER]: busy });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  const down = () => within(screen.getByRole('group', { name: 'Add net to inventory, place 1 of 3' })).getByRole('button', { name: 'Move down' });
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  await user.click(down());
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  await user.click(down());
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('group', { name: 'Add net to inventory, place 1 of 3' })).toBeInTheDocument();
});

test('Delete asks with the run log named, deletes, and leaves focus on the heading; one already deleted is gone as asked', async () => {
  mockApi({ ...base, [LIST]: { body: summaries }, 'DELETE /api/automations/au3': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  expect(automationDeleteQuestion('Overdue work orders')).toBe('Delete "Overdue work orders" and its run log? Runs waiting to run will not run. This can\'t be undone.');
  expect(screen.getByRole('alertdialog')).toHaveTextContent(automationDeleteQuestion('Overdue work orders'));
  mockApi({ ...base, [LIST]: { body: summaries.slice(0, 2) }, 'DELETE /api/automations/au3': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
  expect(screen.queryByText('Overdue work orders')).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Close finished work orders, place 2 of 2' })).toBeInTheDocument();
});

test('arriving from the designer\'s Save puts focus on the section\'s heading once the list is drawn', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived />);
  await screen.findByRole('heading', { name: 'Automations' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
});

test('arriving from the designer\'s Save takes focus once: a later read of the list leaves focus where the person put it', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<><AutomationsSection appId="app1" arrived /><button type="button">elsewhere</button></>, '/', client);
  await screen.findByRole('heading', { name: 'Automations' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
  const elsewhere = screen.getByRole('button', { name: 'elsewhere' });
  elsewhere.focus();
  mockApi({ ...base, [LIST]: { body: summaries.slice(0, 2) } });
  await act(() => client.invalidateQueries({ queryKey: automationsKey('app1') }));
  await screen.findByRole('group', { name: 'Close finished work orders, place 2 of 2' });
  expect(elsewhere).toHaveFocus();
  expect(arrivedFromAutomation(SAVED_AUTOMATION)).toBe(true);
  expect([null, undefined, {}, { savedAutomation: 'yes' }, { savedHome: true }].map(arrivedFromAutomation)).toEqual([false, false, false, false, false]);
});

test('a delete the server refuses stays in the dialog as a fresh alert each time', async () => {
  // As the server answers a delete that met a design change: busy, never a conflict.
  const refused = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };
  mockApi({ ...base, [LIST]: { body: summaries }, 'DELETE /api/automations/au1': refused });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Add net to inventory' }));
  const dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  const first = await within(dialog).findByRole('alert');
  expect(first).toHaveTextContent('Someone else is changing this app. Try again.');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(within(dialog).getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('group', { name: 'Add net to inventory, place 1 of 3' })).toBeInTheDocument();
});

test('request paths keep each id one segment, and the run log is asked for with only the filters set', () => {
  expect(appAutomationsPath('a/b')).toBe('/api/apps/a%2Fb/automations');
  expect(automationPath('../me')).toBe('/api/automations/..%2Fme');
  expect(runsPath('app1', { automation: '', result: '' })).toBe('/api/apps/app1/automation-runs');
  expect(runsPath('app1', { automation: 'au 1', result: 'failed' }, 'r9')).toBe('/api/apps/app1/automation-runs?automation=au+1&result=failed&before=r9');
  expect(runsPath('app1', { automation: '', result: 'waiting' })).toBe('/api/apps/app1/automation-runs?result=waiting');
  expect(newAutomationPage('a/b')).toBe('/apps/a%2Fb/automations/new');
  expect(editAutomationPage('x?y')).toBe('/automations/x%3Fy/edit');
  expect(runLogPage('app1', { automation: 'au2', result: 'failed' })).toBe('/apps/app1/automations/runs?automation=au2&result=failed');
  expect(runLogPage('app1', { result: '' })).toBe('/apps/app1/automations/runs');
});

test('the shared automations are each one the check accepts, and between them use every trigger and every action', () => {
  const tables = new Map(farmTables.map((t) => [t.id, t]));
  for (const a of [...farmAutomations, overdueTurnedOff]) {
    expect([a.name, checkAutomation(a, tables.get(a.tableId)!, tables, 'save').ok]).toEqual([a.name, true]);
  }
  expect(new Set(farmAutomations.map((a) => a.trigger.kind))).toEqual(new Set(TRIGGER_KINDS));
  expect(new Set(farmAutomations.flatMap((a) => a.actions.map((x) => x.kind)))).toEqual(new Set(['email', 'add', 'update']));
  expect(farmAutomations.some((a) => !a.enabled && a.offReason === null)).toBe(true);
  expect(farmAutomations.some((a) => !a.enabled && a.offReason === 'failures')).toBe(true);
  expect(summaries.some((s) => s.enabled && s.failedInARow > 0)).toBe(true);
});

const changedElsewhere = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { ids: 'Give every one of this app\'s automations, each once' } } } };
const listReads = () => fetchMock.mock.calls.filter((c) => (c[1]?.method ?? 'GET') === 'GET' && String(c[0]).endsWith('/automations')).length;

test('a move refused because the list changed elsewhere reads the list again, draws the new order and says to try again', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  expect(listReads()).toBe(1);
  // Another designer deleted Close finished work orders meanwhile.
  const now = [summaries[0]!, summaries[2]!];
  mockApi({ ...base, [LIST]: { body: now }, [ORDER]: changedElsewhere });
  await user.click(within(line('Add net to inventory', '1 of 3')).getByRole('button', { name: 'Move down' }));
  await screen.findByRole('group', { name: 'Overdue work orders, place 2 of 2' });
  expect(listReads()).toBe(2);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Not saved. The automations changed since this list was read, so it has been read again. Try the move again.');
});

test('a move refused whose automation is gone once the list is read again puts focus on the section\'s heading', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Close finished work orders, place 2 of 3' });
  // Another designer deleted Close finished work orders, the one being moved.
  mockApi({ ...base, [LIST]: { body: [summaries[0]!, summaries[2]!] }, [ORDER]: changedElsewhere });
  await user.click(within(line('Close finished work orders', '2 of 3')).getByRole('button', { name: 'Move down' }));
  await screen.findByRole('group', { name: 'Overdue work orders, place 2 of 2' });
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Automations' })).toHaveFocus());
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved. The automations changed since this list was read');
});

test('a move refused whose automation is still there once the list is read again leaves focus on the button pressed', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Close finished work orders, place 2 of 3' });
  mockApi({ ...base, [LIST]: { body: [summaries[1]!, summaries[2]!] }, [ORDER]: changedElsewhere });
  await user.click(within(line('Close finished work orders', '2 of 3')).getByRole('button', { name: 'Move down' }));
  await screen.findByRole('group', { name: 'Close finished work orders, place 1 of 2' });
  expect(within(line('Close finished work orders', '1 of 2')).getByRole('button', { name: 'Move down' })).toHaveFocus();
});

test('a move whose answer never came reads the list again, as the server may have made it', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  const moved = [summaries[1]!, summaries[0]!, summaries[2]!];
  fetchMock.mockResponse((req) => req.method === 'PUT' ? Promise.reject(new TypeError('Failed to fetch'))
    : Promise.resolve(new URL(req.url, 'http://localhost').pathname.endsWith('/automations') ? JSON.stringify(moved) : JSON.stringify(owner)));
  await user.click(within(line('Add net to inventory', '1 of 3')).getByRole('button', { name: 'Move down' }));
  await screen.findByRole('group', { name: 'Add net to inventory, place 2 of 3' });
  expect(listReads()).toBe(2);
  expect(screen.getByRole('alert')).toHaveTextContent(/^Not saved\. /);
});

test('a move\'s alert goes once the list changes after it: a list read anew, or a delete', async () => {
  mockApi({ ...base, [LIST]: { body: summaries }, [ORDER]: busy, 'DELETE /api/automations/au3': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />, '/', client);
  const user = userEvent.setup();
  const down = () => within(line('Add net to inventory', '1 of 3')).getByRole('button', { name: 'Move down' });
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  await user.click(down());
  await screen.findByRole('alert');
  // The read the failure asked for has come, and the alert is still there over it.
  await waitFor(() => expect(listReads()).toBe(2));
  await waitFor(() => expect(client.getQueryState(automationsKey('app1'))?.fetchStatus).toBe('idle'));
  expect(screen.getByRole('alert')).toBeInTheDocument();
  await act(() => client.invalidateQueries({ queryKey: automationsKey('app1') }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  await user.click(down());
  await screen.findByRole('alert');
  await waitFor(() => expect(client.getQueryState(automationsKey('app1'))?.fetchStatus).toBe('idle'));
  mockApi({ ...base, [LIST]: { body: summaries.slice(0, 2) }, 'DELETE /api/automations/au3': { status: 204 } });
  await user.click(screen.getByRole('button', { name: 'Delete Overdue work orders' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await screen.findByRole('group', { name: 'Close finished work orders, place 2 of 2' });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a deleted automation\'s view and its own run log pages are dropped; the others are kept', async () => {
  mockApi({ ...base, [LIST]: { body: summaries }, 'DELETE /api/automations/au3': { status: 204 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(automationKey('au3'), view(overdueTurnedOff));
  client.setQueryData(automationKey('au1'), view(farmAutomations[0]!));
  client.setQueryData(runsKey('app1', { automation: 'au3', result: 'failed' }), { pages: [], pageParams: [] });
  client.setQueryData(runsKey('app1', { automation: 'au1', result: '' }), { pages: [], pageParams: [] });
  renderApp(<AutomationsSection appId="app1" arrived={false} />, '/', client);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  mockApi({ ...base, [LIST]: { body: summaries.slice(0, 2) } });
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await screen.findByRole('group', { name: 'Close finished work orders, place 2 of 2' });
  expect(client.getQueryData(automationKey('au3'))).toBeUndefined();
  expect(client.getQueryData(runsKey('app1', { automation: 'au3', result: 'failed' }))).toBeUndefined();
  expect(client.getQueryData(automationKey('au1'))).toBeDefined();
  expect(client.getQueryData(runsKey('app1', { automation: 'au1', result: '' }))).toBeDefined();
});

test('a line turned off for failures, or whose last runs failed, leads to the run log at its failed runs; others do not', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  expect(within(line('Close finished work orders', '2 of 3')).getByRole('link', { name: 'See what failed in Close finished work orders' }))
    .toHaveAttribute('href', '/apps/app1/automations/runs?automation=au2&result=failed');
  expect(within(line('Overdue work orders', '3 of 3')).getByRole('link', { name: 'See what failed in Overdue work orders' }))
    .toHaveAttribute('href', '/apps/app1/automations/runs?automation=au3&result=failed');
  expect(within(line('Overdue work orders', '3 of 3')).getByRole('link', { name: 'See what failed in Overdue work orders' })).toHaveTextContent('See what failed');
  expect(within(line('Add net to inventory', '1 of 3')).queryByRole('link', { name: /See what failed/ })).toBeNull();
});

/** The section under a page heading, as the app page draws it. */
function UnderHeading() {
  const heading = useRef<HTMLHeadingElement>(null);
  return <><h1 ref={heading} tabIndex={-1}>Shop</h1><AutomationsSection appId="app1" arrived={false} landing={heading} /></>;
}

test('a section that goes away with focus in it (the reader may no longer design the app) leaves focus on the page heading', async () => {
  mockApi({ ...base, [LIST]: busy });
  renderApp(<UnderHeading />);
  const user = userEvent.setup();
  await screen.findByRole('alert');
  mockApi({ ...base, [LIST]: { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Automations' })).not.toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Shop' })).toHaveFocus());
});
