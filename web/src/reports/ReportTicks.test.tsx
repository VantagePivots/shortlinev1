import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { loadsByUnitResult, loadsByUnitView, openPage1, openPage2, openView } from './fixtures';
import { printTickedText } from './PrintView';
import { record, table } from '../tables/fixtures';

const base = { 'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: openPage1 } };
const sent = (method: string, path: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method && new URL(String(c[0]), 'http://localhost').pathname === path);

const originalPrint = window.print;
beforeEach(() => {
  window.print = vi.fn() as unknown as typeof window.print;
});
afterEach(() => {
  window.print = originalPrint;
});

describe('the rows of a list report', () => {
  test('each row has a box named for its record, and the bar counts them', async () => {
    mockApi(base);
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Belt' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Seat' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    const actions = within(screen.getByRole('group', { name: 'What to do with the selected records' }));
    expect(actions.getAllByRole('button').map((b) => b.textContent)).toEqual(['Change a field', 'Export CSV', 'Export Excel', 'Print', 'Delete']);
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
  });

  test('the header box ticks the rows shown and is mixed while only some are ticked', async () => {
    mockApi(base);
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('checkbox', { name: 'Select Belt' });
    const head = screen.getByRole('checkbox', { name: 'Select all records shown' }) as HTMLInputElement;
    await user.click(screen.getByRole('checkbox', { name: 'Select Belt' }));
    expect(head.indeterminate).toBe(true);
    await user.click(head);
    expect(head).toBeChecked();
    expect(screen.getByText('100 selected')).toBeInTheDocument();
  });

  test('what is ticked stays ticked as the next page is read', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Belt' }));
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 } });
    await user.click(within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select Kubota job 98' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  test('Print leads to the print view holding only the ticked records, asked for by id and not in the address', async () => {
    mockApi({ ...base, 'POST /api/reports/rp1/run': { body: { ...openPage1, total: 2, pages: 1, records: openPage1.kind === 'list' ? openPage1.records.slice(0, 2) : [], groups: [] } } });
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Belt' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Filter' }));
    await user.click(screen.getByRole('button', { name: 'Print' }));
    expect(await screen.findByText(printTickedText(2))).toBeInTheDocument();
    await vi.waitFor(() => expect(sent('POST', '/api/reports/rp1/run')).toHaveLength(1));
    const call = sent('POST', '/api/reports/rp1/run')[0]!;
    expect(String(call[0])).not.toContain('11');
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: ['11', '12'] });
    expect(sent('GET', '/api/reports/rp1/run').length).toBe(1);
  });

  test('a report print opened without ticked records prints the whole report', async () => {
    mockApi(base);
    renderApp(<App />, '/reports/rp1/print');
    await vi.waitFor(() => expect(window.print).toHaveBeenCalled());
    expect(screen.queryByText(/ticked\.$/)).not.toBeInTheDocument();
  });

  test('Export CSV asks the report for a file of the ticked ids', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    mockApi({ ...base, 'POST /api/reports/rp1/export': { body: {} } });
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Belt' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Seat' }));
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await vi.waitFor(() => expect(sent('POST', '/api/reports/rp1/export')).toHaveLength(1));
    expect(String(sent('POST', '/api/reports/rp1/export')[0]![0])).toContain('format=csv');
    expect(JSON.parse(String(sent('POST', '/api/reports/rp1/export')[0]![1]?.body))).toEqual({ ids: ['11', '13'] });
  });
});

describe('summary and chart reports', () => {
  test('have no tick boxes and no bar', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsByUnitView }, 'GET /api/reports/rp2/run': { body: loadsByUnitResult } });
    renderApp(<App />, '/reports/rp2');
    await screen.findByRole('table');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(document.querySelector('.selection-bar.on')).toBeNull();
  });
});

describe('the print view of a table\'s ticked records', () => {
  test('opened without records, it says nothing is chosen and reads nothing', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1': { body: table } });
    renderApp(<App />, '/tables/t1/print');
    expect(await screen.findByText(/Nothing is chosen to print/)).toBeInTheDocument();
    expect(sent('POST', '/api/tables/t1/records/chosen')).toHaveLength(0);
    expect(window.print).not.toHaveBeenCalled();
  });

  test('from the grid, Print reads the ticked records by id, in the fields shown, and says only those are printed', async () => {
    const items = [record(1), record(2), record(3)];
    mockApi({
      'GET /api/me': { body: owner }, 'GET /api/tables/t1': { body: table }, 'GET /api/tables/t1/records': { body: { items, nextCursor: null } },
      'POST /api/tables/t1/records/chosen': { body: { kind: 'list', columns: ['f_name', 'f_year'], total: 2, page: 1, pages: 1, pageSize: 100, records: [items[0], items[2]], groups: null, totals: [], timeZone: 'UTC' } },
    });
    renderApp(<App />, '/tables/t1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Tractor 1' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Tractor 3' }));
    await user.click(screen.getByRole('button', { name: 'Print' }));
    expect(await screen.findByText(printTickedText(2))).toBeInTheDocument();
    await vi.waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    const call = sent('POST', '/api/tables/t1/records/chosen')[0]!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ ids: ['r1', 'r3'], columns: ['f_name', 'f_year'] });
    await vi.waitFor(() => expect(document.querySelectorAll('.print-table tbody tr:not(.total-row)')).toHaveLength(2));
  });
});
