import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import type { ListResult, TableDef } from '@tabulary/shared';
import { App } from '../App';
import { field } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { openPage1, openView, workOrders } from './fixtures';
import { defaultDateField, filtersButtonText } from './ReportFilterBar';

const where = { search: '' };
function Where() {
  where.search = useLocation().search;
  return null;
}
const renderAt = (path: string) => renderApp(<><App /><Where /></>, path);
const runs = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/rp1/run'));
const asked = (url: string) => new URL(url, 'http://localhost').searchParams;
const filtered: ListResult = { ...openPage1, filtered: 'Filtered: Equipment is JD 8245R' };

const routes = {
  'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: openPage1 },
  'GET /api/tables/t21/records': { body: { items: [{ id: '1', label: 'JD 8245R' }, { id: '2', label: 'Kubota M7' }], nextCursor: null } },
};

test('the bar has the controls the table\'s fields give, in the table\'s order, and nothing for the others', async () => {
  mockApi(routes);
  renderAt('/reports/rp1');
  const bar = await screen.findByRole('region', { name: 'Filters' });
  expect(within(bar).getByRole('group', { name: 'Due' })).toBeInTheDocument();
  expect(within(bar).getByLabelText('From')).toHaveAttribute('type', 'date');
  expect(within(bar).getByLabelText('To')).toBeInTheDocument();
  // One date field: no select to choose it.
  expect(within(bar).queryByLabelText('Date field')).not.toBeInTheDocument();
  for (const name of ['This month', 'Last month', 'This year', 'All dates']) expect(within(bar).getByRole('button', { name })).toBeInTheDocument();
  const buttons = within(bar).getAllByRole('button').map((b) => b.textContent);
  expect(buttons.filter((t) => ['Equipment', 'Status'].includes(t ?? ''))).toEqual(['Equipment', 'Status']);
  expect(within(bar).getByRole('combobox', { name: 'Done' })).toHaveValue('');
  expect(within(bar).queryByRole('button', { name: 'Title' })).not.toBeInTheDocument();
  expect(within(bar).queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
});

test('picking changes the address and the request, a status line says what is on, and Clear filters takes it all off', async () => {
  const user = userEvent.setup();
  mockApi({ ...routes, 'GET /api/reports/rp1/run': { body: openPage1 } });
  renderAt('/reports/rp1');
  const bar = await screen.findByRole('region', { name: 'Filters' });
  await user.click(within(bar).getByRole('button', { name: 'Status' }));
  await user.click(screen.getByRole('checkbox', { name: 'Open' }));
  await user.click(screen.getByRole('checkbox', { name: 'Waiting' }));
  expect(where.search).toBe('?f.f_status=Open&f.f_status=Waiting');
  await waitFor(() => expect(asked(runs().at(-1)!).getAll('f.f_status')).toEqual(['Open', 'Waiting']));
  expect(within(bar).getByRole('button', { name: 'Status (2)' })).toBeInTheDocument();
  await user.selectOptions(within(bar).getByRole('combobox', { name: 'Done' }), 'yes');
  expect(where.search).toContain('f.f_done=yes');
  await user.type(within(bar).getByLabelText('From'), '2026-11-01');
  expect(where.search).toContain('date=f_due');
  expect(where.search).toContain('from=2026-11-01');
  await waitFor(() => expect(asked(runs().at(-1)!).get('from')).toBe('2026-11-01'));
  await user.click(within(bar).getByRole('button', { name: 'Clear filters' }));
  expect(where.search).toBe('');
  await waitFor(() => expect(asked(runs().at(-1)!).has('from')).toBe(false));
  expect(within(bar).getByRole('button', { name: 'Status' })).toBeInTheDocument();
});

test('the status line puts the server\'s words for what is on after the range', async () => {
  mockApi({ ...routes, 'GET /api/reports/rp1/run': { body: filtered } });
  renderAt(`/reports/rp1?f.f_machine=1`);
  expect(await screen.findByText(/Filtered: Equipment is JD 8245R/, { selector: '.report-range' })).toBeInTheDocument();
  expect(document.querySelector('.report-range')!.textContent).toMatch(/of \d+\. Filtered: Equipment is JD 8245R$/);
});

test('an address with filters restores the controls, and the request carries them; Print and the files keep them too', async () => {
  const user = userEvent.setup();
  mockApi(routes);
  renderAt('/reports/rp1?date=f_due&from=2026-11-01&to=2026-11-30&f.f_done=no&f.f_machine=2');
  const bar = await screen.findByRole('region', { name: 'Filters' });
  expect(within(bar).getByLabelText('From')).toHaveValue('2026-11-01');
  expect(within(bar).getByLabelText('To')).toHaveValue('2026-11-30');
  expect(within(bar).getByRole('combobox', { name: 'Done' })).toHaveValue('no');
  expect(within(bar).getByRole('button', { name: 'Equipment (1)' })).toBeInTheDocument();
  await waitFor(() => expect(runs()).not.toHaveLength(0));
  const q = asked(runs()[0]!);
  expect([q.get('date'), q.get('from'), q.get('to'), q.get('f.f_done'), q.get('f.f_machine')]).toEqual(['f_due', '2026-11-01', '2026-11-30', 'no', '2']);
  expect(screen.getByRole('link', { name: 'Print' })).toHaveAttribute('href', '/reports/rp1/print?date=f_due&from=2026-11-01&to=2026-11-30&f.f_done=no&f.f_machine=2');
  // The link field lists its records by name, and the picked one is ticked.
  await user.click(within(bar).getByRole('button', { name: 'Equipment (1)' }));
  expect(await screen.findByRole('checkbox', { name: 'Kubota M7' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'JD 8245R' })).not.toBeChecked();
});

test('quick picks set the account\'s month and year, and All dates opens both ends', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-08T03:00:00Z'));
  try {
    const user = userEvent.setup({ advanceTimers: () => {} });
    mockApi(routes);
    renderAt('/reports/rp1');
    const bar = await screen.findByRole('region', { name: 'Filters' });
    // 03:00 UTC on the 8th is still the 7th in Los Angeles; the month is the same, so ask for last month and the year.
    await user.click(within(bar).getByRole('button', { name: 'Last month' }));
    expect(where.search).toBe('?date=f_due&from=2026-11-01&to=2026-11-30');
    await user.click(within(bar).getByRole('button', { name: 'This year' }));
    expect(where.search).toBe('?date=f_due&from=2026-01-01&to=2026-12-31');
    expect(within(bar).getByRole('button', { name: 'This year' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(bar).getByRole('button', { name: 'All dates' }));
    expect(where.search).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

test('a table with several date fields gets a select, defaulting to the one the report groups or sorts by', async () => {
  const two: TableDef = { ...workOrders, fields: [...workOrders.fields, field('f_opened', 't20', 'Opened', 'date', null, 7)] };
  const dates = two.fields.filter((f) => f.type === 'date');
  expect(defaultDateField(openView.report, dates)!.id).toBe('f_due');
  expect(defaultDateField({ ...openView.report, sort: [], groupBy: null } as typeof openView.report, [dates[1]!, dates[0]!])!.id).toBe('f_opened');
  mockApi({ ...routes, 'GET /api/reports/rp1': { body: { ...openView, table: two } } });
  const user = userEvent.setup();
  renderAt('/reports/rp1');
  const select = await screen.findByLabelText('Date field');
  expect(select).toHaveValue('f_due');
  await user.selectOptions(select, 'f_opened');
  expect(where.search).toBe('?date=f_opened');
});

test('more than six pick-lists put the rest under More filters', async () => {
  const many: TableDef = { ...workOrders, fields: [...workOrders.fields, ...Array.from({ length: 6 }, (_, i) =>
    ({ ...field(`f_c${i}`, 't20', `Kind ${i}`, 'choice', null, 7 + i), options: ['a', 'b'] }))] };
  mockApi({ ...routes, 'GET /api/reports/rp1': { body: { ...openView, table: many } } });
  const user = userEvent.setup();
  renderAt('/reports/rp1');
  const bar = await screen.findByRole('region', { name: 'Filters' });
  // Equipment, Status, Done (a select, not a button) and Kind 0 to 2 make the first six.
  expect(within(bar).getByRole('button', { name: 'Kind 2' })).toBeInTheDocument();
  expect(within(bar).queryByRole('button', { name: 'Kind 3' })).not.toBeInTheDocument();
  await user.click(within(bar).getByRole('button', { name: 'More filters' }));
  expect(within(bar).getByRole('button', { name: 'Kind 5' })).toBeInTheDocument();
});

test('a person field lists the app\'s people', async () => {
  const who: TableDef = { ...workOrders, fields: [...workOrders.fields, field('f_who', 't20', 'Assigned to', 'user', null, 7)] };
  mockApi({ ...routes, 'GET /api/reports/rp1': { body: { ...openView, table: who } },
    'GET /api/apps/app1/people': { body: [{ userId: 'U-1', name: 'Dana Reyes' }, { userId: 'u-2', name: 'Miguel Ortiz' }] } });
  const user = userEvent.setup();
  renderAt('/reports/rp1');
  await user.click(await screen.findByRole('button', { name: 'Assigned to' }));
  await user.click(await screen.findByRole('checkbox', { name: 'Dana Reyes' }));
  expect(where.search).toBe('?f.f_who=u-1');
});

describe('on a phone', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test('the bar is a disclosure, closed, that counts what is on', async () => {
    const user = userEvent.setup();
    mockApi(routes);
    renderAt('/reports/rp1?f.f_status=Open&from=2026-11-01&date=f_due');
    const toggle = await screen.findByRole('button', { name: 'Filters (2)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-01');
  });
});

test('the text on the disclosure', () => {
  expect([filtersButtonText(0), filtersButtonText(3)]).toEqual(['Filters', 'Filters (3)']);
});

test('the print view reads every page with the filters, says what is on, and leads back to the report with them', async () => {
  const original = window.print;
  window.print = vi.fn() as unknown as typeof window.print;
  try {
    mockApi({ ...routes, 'GET /api/reports/rp1/run': { body: filtered } });
    renderAt('/reports/rp1/print?f.f_machine=1&from=2026-11-01&date=f_due');
    expect(await screen.findByText('Filtered: Equipment is JD 8245R', { selector: '.print-filtered' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the report' })).toHaveAttribute('href', '/reports/rp1?date=f_due&from=2026-11-01&f.f_machine=1');
    const q = asked(runs()[0]!);
    expect([q.get('date'), q.get('from'), q.get('f.f_machine')]).toEqual(['f_due', '2026-11-01', '1']);
  } finally {
    window.print = original;
  }
});

test('an export from a filtered page asks for the same filters', async () => {
  const user = userEvent.setup();
  const seen: string[] = [];
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/reports/rp1') return JSON.stringify(openView);
    if (url.pathname === '/api/reports/rp1/run') return JSON.stringify(openPage1);
    if (url.pathname === '/api/reports/rp1/export') {
      seen.push(`${url.pathname}${url.search}`);
      return { status: 422, body: JSON.stringify({ error: { code: 'invalid', message: 'stop here' } }) };
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderAt('/reports/rp1?f.f_status=Open&f.f_status=Done');
  await user.click(await screen.findByRole('button', { name: 'CSV file' }));
  await waitFor(() => expect(seen).toEqual(['/api/reports/rp1/export?format=csv&f.f_status=Open&f.f_status=Done']));
});
