import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ListResult, ReportChart, SummaryResult } from '@tabulary/shared';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { loadsByUnit, loadsByUnitResult, loadsByUnitView, loadsResult, loadsThisMonth, loadsView, openPage1, openPage2, openView, order } from './fixtures';
import { reportRunKey, reportRunPath } from './api';
import { SAVED_ARRIVAL } from './ReportPage';
import { ReportResultView, listPartText, pageText, rangeText } from './ReportResult';

const base = { 'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { body: openView } };
/** The text of each cell of each row; the tick boxes' column is left out, and has tests of its own. */
const rowTexts = (table: HTMLElement) => within(table).getAllByRole('row').map((r) => Array.from(r.querySelectorAll('th, td')).filter((c) => !c.classList.contains('select-col')).map((c) => c.textContent));
const runsAsked = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/run'));
/** The page's own status line (the range, or that it is loading); the export has a status line of its own. */
const rangeLine = () => document.querySelector('.report-range') as HTMLElement;

/** Where the page is, and a way to move through its history as the browser's Back does. */
const where = { path: '', state: null as unknown, go: (_n: number) => {}, to: (_path: string, _state?: unknown) => {} };
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  where.path = `${location.pathname}${location.search}`;
  where.state = location.state;
  where.go = (n) => void navigate(n);
  where.to = (path, state) => void navigate(path, { state });
  return null;
}
const renderAt = (path: string) => renderApp(<><App /><Where /></>, path);

/**
 * Answers the report and its runs; each run of `held` waits for `gate.release`, then answers `gate.answer` when one is
 * set. Page 2 is otherwise answered with openPage2, any other page with openPage1.
 */
function gatedRun(held: string) {
  const gate = { release: () => {}, answer: null as { status: number; body: unknown } | null };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/reports/rp1') return JSON.stringify(openView);
    if (url.pathname === '/api/reports/rp1/run') {
      const page = url.searchParams.get('page');
      if (page === held) {
        await new Promise<void>((resolve) => { gate.release = resolve; });
        if (gate.answer) return { status: gate.answer.status, body: JSON.stringify(gate.answer.body) };
      }
      return JSON.stringify(page === '2' ? openPage2 : openPage1);
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  return gate;
}

describe('on a desktop', () => {
  test('a list report: its name, table and words, each group with its count, its records and its total, and the report total', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
    expect(screen.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit this report' })).toHaveAttribute('href', '/reports/rp1/edit');
    const table = await screen.findByRole('table');
    const rows = rowTexts(table);
    expect(rows.slice(0, 6)).toEqual([
      ['Open', 'Title', 'Due', 'Cost'],
      ['JD 8245R 3 records'],
      ['Open', 'Belt', '2026-11-20', '1250.5'],
      ['Open', 'Filter', '2026-12-02', '0.2'],
      ['Open', 'Seat', '2026-12-03', ''],
      ['Total for JD 8245R', '', '', 'Sum 1250.7']]);
    expect(rows[6]).toEqual(['Kubota M7 101 records']);
    expect(rows.at(-1)).toEqual(['Total', '', '', 'Sum 1351.7']);
    expect(screen.getByRole('link', { name: 'Open Belt' })).toHaveAttribute('href', '/tables/t20/records/11');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    const pages = screen.getByRole('navigation', { name: 'Pages' });
    expect(pages).toHaveTextContent('1–100 of 104');
    expect(pages).toHaveTextContent('Page 1 of 2');
    expect(within(pages).getByRole('button', { name: 'Previous' })).toBeDisabled();
  });

  test('Next shows the next page, whose first group says it continues, and moves focus to the heading', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 } });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Kubota M7 (continued)')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('101–104 of 104');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    const asked = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/run'));
    expect(asked.at(-1)).toContain('/api/reports/rp1/run?page=2');
  });

  test('the table is named by the report, its headings are headings of their fields and groups, and it scrolls sideways in its own box', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const table = await screen.findByRole('table', { name: 'Open work orders by machine' });
    expect(table.parentElement).toHaveClass('report-scroll');
    const heads = within(table).getAllByRole('columnheader').filter((h) => !h.classList.contains('select-col'));
    expect(heads.map((h) => [h.textContent, h.getAttribute('scope')])).toEqual([['Open', 'col'], ['Title', 'col'], ['Due', 'col'], ['Cost', 'col']]);
    const group = within(table).getByRole('rowheader', { name: 'JD 8245R 3 records' });
    expect(group).toHaveAttribute('scope', 'rowgroup');
    expect(group).toHaveAttribute('colspan', '5');
    expect(group.closest('tr')).toHaveClass('group-row');
    const total = within(table).getByRole('rowheader', { name: 'Total for JD 8245R' });
    expect(total).toHaveAttribute('scope', 'row');
    expect(total.closest('tr')).toHaveClass('total-row');
    expect(total.closest('tbody')).toBe(group.closest('tbody'));
    expect(within(table).getByRole('rowheader', { name: 'Total' }).closest('tfoot')).not.toBeNull();
    // A record's first cell opens it, and the same name twice on a page is told apart by the record's number.
    expect(within(table).getAllByRole('row')[2]!.querySelector('td:not(.select-col)')).toContainElement(screen.getByRole('link', { name: 'Open Belt' }));
  });

  test('a report with no grouping and no totals: its records under the headings, with no group or total lines', async () => {
    const plain: ListResult = { ...openPage1, total: 2, pages: 1, groups: null, totals: [], records: [order(11, 'Belt', '2026-11-20', 1250.5), order(12, 'Belt', '2026-12-02', null)] };
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: plain } });
    renderApp(<App />, '/reports/rp1');
    const table = await screen.findByRole('table');
    expect(rowTexts(table)).toEqual([['Open', 'Title', 'Due', 'Cost'], ['Open', 'Belt', '2026-11-20', '1250.5'], ['Open', 'Belt', '2026-12-02', '']]);
    expect(table.querySelector('tfoot')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Belt (record 11)' })).toHaveAttribute('href', '/tables/t20/records/11');
    expect(screen.getByRole('link', { name: 'Open Belt (record 12)' })).toHaveAttribute('href', '/tables/t20/records/12');
    const pages = screen.getByRole('navigation', { name: 'Pages' });
    expect(pages).toHaveTextContent('1–2 of 2');
    expect(within(pages).getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(within(pages).getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  test('each of a field\'s totals is named, a total with nothing to total reads as a dash, and only the fields the run could read are shown', async () => {
    const result: ListResult = {
      ...openPage1, columns: ['f_title', 'f_cost'], total: 1, pages: 1, records: [order(11, 'Belt', '2026-11-20', null)],
      groups: [{ value: null, label: '(empty)', count: 1, start: 0, size: 1, continued: false,
        totals: [{ fieldId: 'f_cost', fn: 'sum', value: '0' }, { fieldId: 'f_cost', fn: 'avg', value: null }] }],
      totals: [{ fieldId: 'f_cost', fn: 'sum', value: '0' }, { fieldId: 'f_cost', fn: 'avg', value: null }],
    };
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: result } });
    renderApp(<App />, '/reports/rp1');
    const table = await screen.findByRole('table');
    expect(rowTexts(table)[0]).toEqual(['Open', 'Title', 'Cost']);
    expect(rowTexts(table)[1]).toEqual(['(empty) 1 record']);
    const groupTotal = within(table).getByRole('row', { name: /^Total for \(empty\)/ });
    expect(within(groupTotal).getByText('Sum 0')).toBeInTheDocument();
    expect(within(groupTotal).getByText('Average —')).toBeInTheDocument();
  });

  test('a press waits with the last page on screen, then the address names the new page and Back goes back to the last one', async () => {
    const gate = gatedRun('2');
    renderAt('/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await vi.waitFor(() => expect(runsAsked().at(-1)).toContain('/api/reports/rp1/run?page=2'));
    expect(where.path).toBe('/reports/rp1?page=2');
    // Page 1 stays drawn while page 2 is out.
    expect(screen.getByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('1–100 of 104');
    expect(screen.queryByText('Loading report...')).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByText('Kubota M7 (continued)')).toBeInTheDocument();
    where.go(-1);
    expect(await screen.findByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
    expect(where.path).toBe('/reports/rp1');
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('1–100 of 104');
  });

  test('Previous on the second page goes to the first, where Previous is unavailable and focus is on the heading', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 } });
    renderAt('/reports/rp1?page=2');
    const user = userEvent.setup();
    await screen.findByText('Kubota M7 (continued)');
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
    expect(where.path).toBe('/reports/rp1?page=1');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  test.each(['0', 'abc', '-1', '1.5', '', '1234567890', '0x10'])('?page=%s is read as the first page, with the address left as it is', async (raw) => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderAt(`/reports/rp1?page=${raw}`);
    await screen.findByRole('table');
    expect(runsAsked()).toEqual(['/api/reports/rp1/run?page=1']);
    expect(where.path).toBe(`/reports/rp1?page=${raw}`);
  });

  test('a page past the last shows the last, and the address then names it', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 } });
    renderAt('/reports/rp1?page=9');
    expect(await screen.findByText('Kubota M7 (continued)')).toBeInTheDocument();
    await vi.waitFor(() => expect(where.path).toBe('/reports/rp1?page=2'));
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
    await act(async () => {});
    // The address is corrected once: the page asked for, then the page shown, read afresh, and nothing more.
    expect(runsAsked()).toEqual(['/api/reports/rp1/run?page=9', '/api/reports/rp1/run?page=2']);
    expect(where.path).toBe('/reports/rp1?page=2');
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('Page 2 of 2');
  });
});

describe('a summary report', () => {
  const summary = (result: SummaryResult) => mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: result } });

  test('a summary: each farm unit with its count and values, its days indented under it, and the grand total', async () => {
    summary(loadsResult);
    renderApp(<App />, '/reports/rp2');
    expect(await screen.findByText('Loads where Date is this month, grouped by Farm unit and Date (by day), showing the count, the sum of Net weight and the average of Net weight')).toBeInTheDocument();
    const table = await screen.findByRole('table');
    expect(rowTexts(table)).toEqual([
      ['Farm unit, then Date', 'Count', 'Sum of Net weight', 'Average of Net weight'],
      ['North 40', '3', '150000.3', '50000.1'],
      ['2026-12-01', '2', '99000.3', '49500.15'],
      ['2026-12-03', '1', '51000', '51000'],
      ['South 80', '1', '30999.5', '30999.5'],
      ['2026-12-02', '1', '30999.5', '30999.5'],
      ['Total', '4', '180999.8', '45249.95']]);
    expect(within(table).getAllByRole('row')[2]).toHaveClass('level-2');
    expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
  });

  test('the table is named by the report, sits in the box that scrolls, and its headings, group names and total are headings', async () => {
    summary(loadsResult);
    renderApp(<App />, '/reports/rp2?page=7');
    const table = await screen.findByRole('table', { name: 'Loads this month by farm unit' });
    expect(table.parentElement).toHaveClass('report-scroll');
    expect(within(table).getAllByRole('columnheader').map((h) => h.getAttribute('scope'))).toEqual(['col', 'col', 'col', 'col']);
    expect(within(table).getByRole('rowheader', { name: 'North 40' })).toHaveAttribute('scope', 'row');
    // A day under a farm unit is told apart from a first-level group by more than its indentation.
    expect(within(table).getByRole('rowheader', { name: '2026-12-01, in North 40' })).toHaveAttribute('scope', 'row');
    expect(within(table).getByRole('rowheader', { name: 'Total' }).closest('tfoot')).not.toBeNull();
    expect(rangeLine()).toHaveTextContent('');
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/run'))).toHaveLength(1);
  });

  test('counts show thousands, values are the text they came in, and a value of nothing is a dash', async () => {
    summary({ kind: 'summary', truncated: false, total: { count: 1234567, values: ['12345678901234567890.123456789', null] },
      groups: [{ value: null, label: '(empty)', count: 1234567, values: ['12345678901234567890.123456789', null], groups: [
        { value: null, label: '(empty)', count: 1234567, values: ['12345678901234567890.123456789', null], groups: null }] }] });
    renderApp(<App />, '/reports/rp2');
    const table = await screen.findByRole('table');
    expect(rowTexts(table).slice(1)).toEqual([
      ['(empty)', '1,234,567', '12345678901234567890.123456789', '—'],
      ['(empty)', '1,234,567', '12345678901234567890.123456789', '—'],
      ['Total', '1,234,567', '12345678901234567890.123456789', '—']]);
  });

  test('with no groups the page says no records match, and draws no table', async () => {
    summary({ kind: 'summary', truncated: false, total: { count: 0, values: [null, null] }, groups: [] });
    renderApp(<App />, '/reports/rp2');
    expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  test('a cut-off result says so above the table from the first draw, and its last farm unit says its days are not all shown', async () => {
    const cut = { ...loadsResult, truncated: true, groups: [loadsResult.groups[0]!, { ...loadsResult.groups[1]!, groups: [] }] };
    const gate = { release: () => {} };
    fetchMock.mockResponse(async (req) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/me') return JSON.stringify(owner);
      if (url.pathname === '/api/reports/rp2') return JSON.stringify(loadsView);
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return JSON.stringify(cut);
    });
    renderApp(<App />, '/reports/rp2');
    // The status line is on the page before the run answers, and holds the message once it has.
    await screen.findByRole('heading', { level: 1, name: 'Loads this month by farm unit' });
    expect(rangeLine()).toHaveTextContent('Loading report...');
    await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/run'))).toBe(true));
    gate.release();
    const table = await screen.findByRole('table');
    const message = 'Showing the first 1,000 groups. Narrow the filter to see the rest.';
    expect(screen.getAllByRole('status').some((s) => s.textContent === message)).toBe(true);
    const south = within(table).getByRole('rowheader', { name: 'South 80' }).closest('tbody')!;
    expect(south).toHaveTextContent(message);
    expect(within(within(table).getByRole('rowheader', { name: 'North 40' }).closest('tbody')!).queryByText(message)).not.toBeInTheDocument();
    expect(screen.getAllByText(message)).toHaveLength(2);
  });

  test('sibling groups never share a key: an empty group beside a group whose value is the text null', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const line = { count: 1, values: ['1', '1'] };
      summary({ kind: 'summary', truncated: false, total: { count: 2, values: ['2', '2'] }, groups: [
        { value: '1', label: 'North 40', count: 2, values: ['2', '2'], groups: [
          { value: null, label: '(empty)', ...line, groups: null }, { value: 'null', label: 'null', ...line, groups: null }] }] });
      renderApp(<App />, '/reports/rp2');
      const table = await screen.findByRole('table');
      expect(rowTexts(table).map((r) => r[0])).toEqual(['Farm unit, then Date', 'North 40', '(empty)', 'null', 'Total']);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test('the cut-off note follows the result drawn, not the number of groupings in the report', async () => {
    const oneGrouping = { ...loadsThisMonth, kind: 'summary' as const, groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' as const }], values: [] };
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: { ...loadsView, report: oneGrouping } },
      'GET /api/reports/rp2/run': { body: { ...loadsResult, truncated: true, groups: [{ ...loadsResult.groups[0]!, groups: [] }] } } });
    renderApp(<App />, '/reports/rp2');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Showing the first 1,000 groups. Narrow the filter to see the rest.')).toBeInTheDocument();
  });

  test('a cut-off report grouped one level deep says so above the table on screen, and as the table\'s last line only on paper', async () => {
    const oneLevel = { ...loadsThisMonth, kind: 'summary' as const, groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' as const }], values: [] };
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: { ...loadsView, report: oneLevel } },
      'GET /api/reports/rp2/run': { body: { ...loadsResult, truncated: true, groups: loadsResult.groups.map((g) => ({ ...g, groups: null })) } } });
    renderApp(<App />, '/reports/rp2');
    const table = await screen.findByRole('table');
    const message = 'Showing the first 1,000 groups. Narrow the filter to see the rest.';
    expect(screen.getAllByRole('status').some((s) => s.textContent === message)).toBe(true);
    const lines = within(table).getAllByText(message);
    expect(lines).toHaveLength(1);
    const line = lines[0]!.closest('tr')!;
    expect(line).toHaveClass('cut-off', 'print-row');
    expect(line).not.toHaveClass('level-2');
    // After the last group, before the total.
    expect(line.closest('tbody')).toBe(within(table).getByRole('rowheader', { name: 'South 80' }).closest('tbody'));
  });

  test('a cut-off report grouped two levels deep has its in-table line on screen as well as on paper', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView },
      'GET /api/reports/rp2/run': { body: { ...loadsResult, truncated: true } } });
    renderApp(<App />, '/reports/rp2');
    const table = await screen.findByRole('table');
    const line = within(table).getByText('Showing the first 1,000 groups. Narrow the filter to see the rest.').closest('tr')!;
    expect(line).toHaveClass('level-2', 'cut-off');
    expect(line).not.toHaveClass('print-row');
  });

  test('a summary not cut off has no cut-off line, on screen or on paper', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
    renderApp(<App />, '/reports/rp2');
    await screen.findByRole('table');
    expect(document.querySelector('.cut-off')).toBeNull();
  });

  test('a field gone from the table is named, not thrown on', () => {
    const body = { ...loadsView.report, groups: [{ fieldId: 'f_gone', bucket: null, dir: 'asc' as const }], values: [{ fieldId: 'f_gone', fn: 'min' as const }] };
    renderApp(<ReportResultView table={loads} body={body} result={{ ...loadsResult, groups: [{ ...loadsResult.groups[0]!, groups: null }], total: { count: 3, values: ['1', '2'] } }} />, '/');
    const heads = within(screen.getByRole('table', { name: loads.name })).getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads[0]).toBe('A field no longer in this table');
    expect(heads.slice(1)).toEqual(['Count', 'Smallest of A field no longer in this table']);
  });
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

  test('a summary is still one table, in its box', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
    renderApp(<App />, '/reports/rp2');
    const table = await screen.findByRole('table', { name: 'Loads this month by farm unit' });
    expect(table.parentElement).toHaveClass('report-scroll');
    expect(within(table).getAllByRole('row')).toHaveLength(7);
  });

  test('each record is a card that opens it, under its group with its count and totals', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const jd = await screen.findByRole('region', { name: 'JD 8245R' });
    expect(within(jd).getByRole('heading', { level: 2, name: 'JD 8245R' })).toBeInTheDocument();
    expect(jd).toHaveTextContent('3 records');
    expect(within(jd).getByText('Sum 1250.7 of Cost')).toBeInTheDocument();
    const card = within(jd).getByRole('link', { name: 'Open Belt' });
    expect(card).toHaveAttribute('href', '/tables/t20/records/11');
    expect(Array.from(card.querySelectorAll('dt, dd')).map((e) => e.textContent)).toEqual(['Title', 'Belt', 'Due', '2026-11-20', 'Cost', '1250.5']);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Sum 1351.7 of Cost')).toBeInTheDocument();
  });

  test('a card\'s fields are its description, the report\'s total comes last, and a continued group says so', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 } });
    renderApp(<App />, '/reports/rp1?page=2');
    const kubota = await screen.findByRole('region', { name: 'Kubota M7 (continued)' });
    expect(kubota).toHaveTextContent('101 records');
    const card = within(kubota).getByRole('link', { name: 'Open Kubota job 98' });
    expect(card).toHaveAccessibleDescription('Title Kubota job 98 Due 2026-12-05 Cost 1');
    const regions = screen.getAllByRole('region');
    expect(regions.at(-1)).toHaveAccessibleName('Total');
    expect(within(regions.at(-1)!).getByText('Sum 1351.7 of Cost')).toBeInTheDocument();
  });
});

test('the range and page lines count from the page and show thousands with commas', () => {
  const big: ListResult = { ...openPage1, total: 2340, page: 3, pages: 24 };
  expect(rangeText(big)).toBe('201–300 of 2,340');
  expect(pageText(big)).toBe('Page 3 of 24');
  expect(rangeText({ ...big, page: 24, records: big.records.slice(0, 40) })).toBe('2,301–2,340 of 2,340');
  expect(rangeText({ ...big, records: [], total: 0 })).toBe('');
});

test('the words a list\'s page prints about which part it holds are the range and page lines\' own, and none for a whole report', () => {
  const big: ListResult = { ...openPage1, total: 2100, page: 1, pages: 21 };
  expect(listPartText(big, true)).toBe('Records 1–100 of 2,100, page 1 of 21. Use Print on the report to print every record.');
  expect(listPartText({ ...big, page: 21, records: big.records.slice(0, 40), total: 2040 }, true)).toBe('Records 2,001–2,040 of 2,040, page 21 of 21. Use Print on the report to print every record.');
  expect(listPartText({ ...openPage1, total: 100, pages: 1 }, true)).toBe('');
  expect(listPartText({ ...openPage1, records: openPage1.records.slice(0, 40), total: 40, pages: 1 }, true)).toBe('');
  expect(listPartText({ ...openPage1, records: [], total: 0, pages: 1 }, true)).toBe('');
  // Without the right to export there is no Print to name.
  expect(listPartText(big, false)).toBe('Records 1–100 of 2,100, page 1 of 21.');
});

describe('a list\'s page on paper', () => {
  test('a page that is not the whole report carries, beside the stamp, a printed line saying which part it holds', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    await screen.findByRole('table');
    const part = document.querySelector('.report-page .print-part') as HTMLElement;
    expect(part).toHaveClass('print-only');
    expect(part).toHaveTextContent('Records 1–100 of 104, page 1 of 2. Use Print on the report to print every record.');
    expect(part.previousElementSibling).toHaveClass('print-stamp');
  });

  test('a page that holds every record has no such line', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, total: 100, pages: 1, groups: [openPage1.groups![0]!, { ...openPage1.groups![1]!, count: 97 }] } } });
    renderApp(<App />, '/reports/rp1');
    await screen.findByRole('table');
    expect(document.querySelector('.print-part')).toBeNull();
  });

  test('the Open cells are marked to stay off paper, and each line of totals has its heading on a printed line of its own', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const table = await screen.findByRole('table');
    // The head cell and every record's cell.
    expect(table.querySelectorAll('thead .open-col')).toHaveLength(1);
    expect(table.querySelectorAll('tbody td.open-col')).toHaveLength(openPage1.records.length);
    const heads = Array.from(table.querySelectorAll('.total-row')).map((row) => row.querySelector('th')!);
    expect(heads.map((h) => [h.textContent, h.className])).toEqual([['Total for JD 8245R', 'total-head'], ['Total for Kubota M7', 'total-head'], ['Total', 'total-head']]);
    const printed = Array.from(table.querySelectorAll('tr.print-row.total-head-row'));
    expect(printed.map((row) => [row.textContent, row.getAttribute('aria-hidden'), row.querySelector('td')!.colSpan, row.nextElementSibling?.className]))
      .toEqual([['Total for JD 8245R', 'true', 3, 'total-row'], ['Total for Kubota M7', 'true', 3, 'total-row'], ['Total', 'true', 3, 'total-row']]);
  });
});

test('a report that needs changing says which part, with Edit this report; nothing else is offered', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.',
    fields: { 'filter.0': 'Choose a condition that fits this field', 'sort.0': "Records can't be sorted by this field" } } } } });
  renderApp(<App />, '/reports/rp1');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This report needs changing before it can run.');
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent))
    .toEqual(['Condition 1: Choose a condition that fits this field', "Sort 1: Records can't be sorted by this field"]);
  expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Edit this report' })).toBeInTheDocument();
});

test('every place a report can need changing is named in words', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.',
    fields: { columns: 'Choose the fields to show', 'sort.1': 'Choose ascending or descending', groupBy: "Records can't be grouped by this field", 'totals.0': 'Show the field to total it' } } } } });
  renderApp(<App />, '/reports/rp1');
  const alert = await screen.findByRole('alert');
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'Fields shown: Choose the fields to show', 'Sort 2: Choose ascending or descending',
    "Grouping: Records can't be grouped by this field", 'Total 1: Show the field to total it']);
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a report that took too long says so, and Try again runs it again', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } } });
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  // Try again is gone with its alert; focus goes to the heading, not the page body.
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('no records match: the page says so and offers no pages', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, records: [], groups: [], total: 0, pages: 1, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '0' }] } } });
  renderApp(<App />, '/reports/rp1');
  expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(screen.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Edit this report' })).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

test('the page leads back to its table and is drawn while its run loads', async () => {
  const gate = gatedRun('1');
  renderApp(<App />, '/reports/rp1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Work Orders' })).toHaveAttribute('href', '/tables/t20');
  expect(rangeLine()).toHaveTextContent('Loading report...');
  gate.release();
  expect(await screen.findByRole('table')).toBeInTheDocument();
});

test('a report that does not exist, or is another account\'s, is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/reports/rp9');
  expect(await screen.findByText("This report doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
});

test('a report deleted after it was read is not found when it runs', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/reports/rp1');
  expect(await screen.findByText("This report doesn't exist or you don't have access to it.")).toBeInTheDocument();
});

test('a report that could not be read says so, and Try again reads it again', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { status: 503, body: { error: { code: 'busy', message: 'Tabulary is busy. Try again.' } } },
    'GET /api/reports/rp1/run': { body: openPage1 } });
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Tabulary is busy. Try again.');
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(await screen.findByRole('table')).toBeInTheDocument();
});

test('a session that ends while the next page loads opens the sign-in dialog over the page; once signed in the next page shows', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const ended = { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } };
  mockApi({ ...base, 'GET /api/reports/rp1/run': ended, 'POST /api/auth/login': { body: {} } });
  await user.click(screen.getByRole('button', { name: 'Next' }));
  const dialog = await screen.findByRole('dialog', { name: 'Your session ended' });
  // Under the dialog the page is as it was: the last page, and no alert of its own.
  expect(screen.getByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 }, 'POST /api/auth/login': { body: {} } });
  await user.type(within(dialog).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await screen.findByText('Kubota M7 (continued)')).toBeInTheDocument();
  expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('101–104 of 104');
});

describe('a press answered with a failure leaves focus on the heading, with the failure in its alert', () => {
  const BUSY = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };

  test('Next answered busy: the alert says so, Try again is offered, and focus is on the heading', async () => {
    const gate = gatedRun('2');
    gate.answer = BUSY;
    renderAt('/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await vi.waitFor(() => expect(runsAsked().at(-1)).toContain('/api/reports/rp1/run?page=2'));
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
    gate.release();
    expect(await screen.findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  test('Try again after a failed Next draws no records while it runs, and the alert keeps its plain words', async () => {
    const gate = gatedRun('2');
    gate.answer = BUSY;
    renderAt('/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
    gate.release();
    expect(await screen.findByRole('alert')).toHaveTextContent(BUSY.body.error.message);
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(3));
    // Page 1 was only the placeholder for page 2: none of its records are drawn and the words do not claim a stale reading.
    expect(screen.queryByRole('link', { name: 'Open Belt' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('alert').textContent).toBe(BUSY.body.error.message);
    expect(rangeLine()).toHaveTextContent('Loading report...');
    gate.answer = null;
    gate.release();
    expect(await screen.findByRole('link', { name: 'Open Kubota job 98' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('Next answered with a report that needs changing: the places are listed and focus is on the heading', async () => {
    const gate = gatedRun('2');
    gate.answer = { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.',
      fields: { 'sort.0': "Records can't be sorted by this field" } } } };
    renderAt('/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await vi.waitFor(() => expect(runsAsked().at(-1)).toContain('/api/reports/rp1/run?page=2'));
    gate.release();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["Sort 1: Records can't be sorted by this field"]);
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  test('Try again answered busy again: the alert and its button stay while it runs, the failure is a new alert, and Try again still works', async () => {
    const gate = gatedRun('1');
    gate.answer = BUSY;
    renderAt('/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(1));
    gate.release();
    const first = await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
    // While it runs again the failure and its button stay, the status line says it is loading, and the button is
    // unavailable with focus still on it: a second press sends nothing.
    expect(screen.getByRole('alert')).toHaveTextContent('This report took too long to run.');
    const again = screen.getByRole('button', { name: 'Try again' });
    expect(again).toHaveFocus();
    expect(again).toHaveAttribute('aria-disabled', 'true');
    expect(again).toBeEnabled();
    expect(rangeLine()).toHaveTextContent('Loading report...');
    await user.click(again);
    await user.keyboard('{Enter}');
    expect(runsAsked()).toHaveLength(2);
    gate.release();
    // The same words again arrive in a new alert, so they are announced again.
    await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
    expect(screen.getByRole('alert')).toHaveTextContent('This report took too long to run.');
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    expect(rangeLine()).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute('aria-disabled');
    gate.answer = null;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(3));
    gate.release();
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(rangeLine()).toHaveTextContent('1–100 of 104');
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  test('after a Try again that worked, the report read again later never brings the old failure back', async () => {
    const gate = gatedRun('1');
    gate.answer = BUSY;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderApp(<><App /><Where /></>, '/reports/rp1', client);
    const user = userEvent.setup();
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(1));
    gate.release();
    await screen.findByRole('alert');
    gate.answer = null;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
    gate.release();
    expect(await screen.findByRole('table')).toBeInTheDocument();
    // The report is read again (as after a save elsewhere) and held: its page stays, with no failure over it.
    act(() => {
      void client.invalidateQueries({ queryKey: ['report-run'] });
    });
    await vi.waitFor(() => expect(runsAsked()).toHaveLength(3));
    await vi.waitFor(() => expect(screen.getByRole('table').closest('.report-result')).toHaveAttribute('aria-busy', 'true'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
    gate.release();
    await vi.waitFor(() => expect(rangeLine()).toHaveTextContent('1–100 of 104'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

test('coming back to a report whose run fails says so over the result kept, and Try again that works takes the failure away', async () => {
  const gate = gatedRun('1');
  renderAt('/reports/rp1');
  const user = userEvent.setup();
  await vi.waitFor(() => expect(runsAsked()).toHaveLength(1));
  gate.release();
  expect(await screen.findByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  where.to('/tables/t20');
  await vi.waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Open work orders by machine' })).not.toBeInTheDocument());
  gate.answer = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };
  where.go(-1);
  await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
  gate.release();
  // The result read before stays drawn, said to be out of date; the range line is cleared while the failure stands.
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(
    "This report couldn't be read again, so what is shown may be out of date. This report took too long to run. Narrow its filter and try again.");
  expect(screen.getByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  expect(rangeLine()).toBeEmptyDOMElement();
  gate.answer = null;
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  await vi.waitFor(() => expect(runsAsked()).toHaveLength(3));
  // While it runs the button is held with focus on it, and a second press sends nothing.
  expect(again).toHaveFocus();
  expect(again).toHaveAttribute('aria-disabled', 'true');
  await user.keyboard('{Enter}');
  expect(runsAsked()).toHaveLength(3);
  gate.release();
  await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(rangeLine()).toHaveTextContent('1–100 of 104');
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('a report kept on screen that now needs changing lists its places, says it may be out of date, and offers no Try again', async () => {
  const gate = gatedRun('1');
  renderAt('/reports/rp1');
  await vi.waitFor(() => expect(runsAsked()).toHaveLength(1));
  gate.release();
  expect(await screen.findByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  where.to('/tables/t20');
  await vi.waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Open work orders by machine' })).not.toBeInTheDocument());
  gate.answer = { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.',
    fields: { 'sort.0': "Records can't be sorted by this field" } } } };
  where.go(-1);
  await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
  gate.release();
  const alert = await screen.findByRole('alert');
  expect(within(alert).getAllByRole('paragraph').map((p) => p.textContent)).toEqual([
    "This report couldn't be read again, so what is shown may be out of date. This report needs changing before it can run."]);
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["Sort 1: Records can't be sorted by this field"]);
  expect(screen.getByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(rangeLine()).toBeEmptyDOMElement();
});

test('a report opened by a plain link leaves focus where the browser puts it; only arriving from Save focuses the heading', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
  renderAt('/reports/rp1');
  expect(await screen.findByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
});

test('coming back to a report shows its records as they are now', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
  renderAt('/reports/rp1');
  expect(await screen.findByRole('link', { name: 'Open Belt' })).toBeInTheDocument();
  // Someone changes a record elsewhere; the person goes to the table and comes back.
  const changed: ListResult = { ...openPage1, records: [order(11, 'Belt and pulley', '2026-11-20', 1250.5), ...openPage1.records.slice(1)] };
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: changed } });
  where.to('/tables/t20');
  await vi.waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Open work orders by machine' })).not.toBeInTheDocument());
  where.go(-1);
  expect(await screen.findByRole('link', { name: 'Open Belt and pulley' })).toBeInTheDocument();
  expect(runsAsked()).toEqual(['/api/reports/rp1/run?page=1', '/api/reports/rp1/run?page=1']);
});

test('the Save marker is used once: Back to the report, after it was reached from Save, is an ordinary arrival', async () => {
  gatedRun('none');
  renderAt('/tables/t20');
  where.to('/reports/rp1?page=2', SAVED_ARRIVAL);
  expect(await screen.findByRole('link', { name: 'Open Kubota job 98' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  // The marker is taken from the entry, and the address keeps its page; the report is not run again for it.
  await vi.waitFor(() => expect(where.state).toBeNull());
  expect(where.path).toBe('/reports/rp1?page=2');
  expect(runsAsked()).toEqual(['/api/reports/rp1/run?page=2']);
  where.to('/tables/t20');
  await vi.waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Open work orders by machine' })).not.toBeInTheDocument());
  where.go(-1);
  await vi.waitFor(() => expect(runsAsked()).toHaveLength(2));
  await vi.waitFor(() => expect(screen.getByRole('table').closest('.report-result')).not.toHaveAttribute('aria-busy'));
  expect(screen.getByRole('link', { name: 'Open Kubota job 98' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
  expect(where.path).toBe('/reports/rp1?page=2');
});

describe('a summary shown as a chart', () => {
  const charted = (result: SummaryResult, chart: ReportChart = { type: 'bar', value: 1 }) => mockApi({ 'GET /api/me': { body: owner },
    'GET /api/reports/rp3': { body: { ...loadsByUnitView, report: { ...loadsByUnit, chart } } }, 'GET /api/reports/rp3/run': { body: result } });

  test('the chart is drawn above the table from the one run, named by the report and described in words; the table beneath is whole', async () => {
    charted(loadsByUnitResult);
    renderApp(<App />, '/reports/rp3');
    const chart = await screen.findByRole('img', { name: 'Loads this month by farm unit, bar chart' });
    expect(chart).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
    expect(chart).toHaveAttribute('data-orient', 'vertical');
    const table = screen.getByRole('table', { name: 'Loads this month by farm unit' });
    expect(chart.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rowTexts(table)).toEqual([
      ['Farm unit', 'Count', 'Sum of Net weight', 'Average of Net weight'],
      ['North 40', '3', '150000.3', '50000.1'], ['South 80', '1', '30999.5', '30999.5'], ['Total', '4', '180999.8', '45249.95']]);
    // The chart asks the server for nothing: the report was read once and run once.
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/reports/'))).toEqual(['/api/reports/rp3', '/api/reports/rp3/run?page=1']);
  });

  test('a summary with no chart draws none', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
    renderApp(<App />, '/reports/rp2');
    await screen.findByRole('table');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  test('a pie with a value below zero is not drawn and says why; the table is as it was', async () => {
    charted({ ...loadsByUnitResult, groups: [loadsByUnitResult.groups[0]!, { ...loadsByUnitResult.groups[1]!, values: ['-5', '-5'] }] }, { type: 'pie', value: 1 });
    renderApp(<App />, '/reports/rp3');
    const table = await screen.findByRole('table');
    expect(screen.getByText("A pie chart can't show a value below zero, so the chart is not drawn. The table has every value.")).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(rowTexts(table)[2]).toEqual(['South 80', '1', '-5', '-5']);
  });

  test('a cut-off summary draws no chart and says the filter must be narrowed first, with the table and its own cut-off line', async () => {
    charted({ ...loadsByUnitResult, truncated: true });
    renderApp(<App />, '/reports/rp3');
    await screen.findByRole('table');
    expect(screen.getByText('This summary has more than 1,000 groups, so its chart is not drawn. Narrow the filter first.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getAllByRole('status').map((el) => el.textContent)).toContain('Showing the first 1,000 groups. Narrow the filter to see the rest.');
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

    test('the bars lie down in a drawing 296 units wide, and the table is still beneath', async () => {
      charted(loadsByUnitResult);
      renderApp(<App />, '/reports/rp3');
      const chart = await screen.findByRole('img', { name: 'Loads this month by farm unit, bar chart' });
      expect([chart.getAttribute('data-orient'), chart.getAttribute('width')]).toEqual(['horizontal', '296']);
      expect(screen.getByRole('table', { name: 'Loads this month by farm unit' })).toBeInTheDocument();
    });
  });
});

describe('the report\'s totals near the top', () => {
  const block = () => document.querySelector('.report-totals-block');
  const lines = () => Array.from(block()!.querySelectorAll('p, li')).map((e) => e.textContent);

  test('a list: how many records it holds and each total by its words, above the records, with the total at the end still there', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, total: 2340, pages: 24,
      totals: [{ fieldId: 'f_cost', fn: 'sum', value: '1351.7' }, { fieldId: 'f_cost', fn: 'avg', value: null }] } } });
    renderApp(<App />, '/reports/rp1');
    const table = await screen.findByRole('table');
    expect(lines()).toEqual(['2,340 records', 'Sum of Cost 1351.7', 'Average of Cost —']);
    expect(block()!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rangeLine()).toHaveTextContent('1–100 of 2,340');
    expect(rowTexts(table).at(-1)).toEqual(['Total', '', '', 'Sum 1351.7Average —']);
  });

  test('a list with no totals says only how many records; one record is said as one', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, records: [order(11, 'Belt', '2026-11-20', 1250.5)], groups: null, total: 1, pages: 1, totals: [] } } });
    renderApp(<App />, '/reports/rp1');
    await screen.findByRole('table');
    expect(lines()).toEqual(['1 record']);
  });

  test('a summary says how many records it counts; a report with no records has no block', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult },
      'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: { ...openPage1, records: [], groups: [], total: 0, pages: 1 } } });
    renderApp(<App />, '/reports/rp2');
    await screen.findByRole('table');
    expect(lines()).toEqual(['4 records']);
    cleanup();
    renderApp(<App />, '/reports/rp1');
    expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
    expect(block()).toBeNull();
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

    test('the totals are above the first card, and the Total block is still last', async () => {
      mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
      renderApp(<App />, '/reports/rp1');
      const first = await screen.findByRole('link', { name: 'Open Belt' });
      expect(lines()).toEqual(['104 records', 'Sum of Cost 1351.7']);
      expect(block()!.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(screen.getByRole('region', { name: 'Total' })).getByText('Sum 1351.7 of Cost')).toBeInTheDocument();
    });
  });
});

test('a run is asked for by page, and by size only when one is given; each size is a result of its own', () => {
  expect([reportRunPath('rp1', 2), reportRunPath('rp1', 1, 5), reportRunPath('../me', 1)])
    .toEqual(['/api/reports/rp1/run?page=2', '/api/reports/rp1/run?page=1&size=5', '/api/reports/..%2Fme/run?page=1']);
  expect([reportRunKey('rp1', 2), reportRunKey('rp1', 1, 5)]).toEqual([['report-run', 'rp1', 2, 100], ['report-run', 'rp1', 1, 5]]);
});

test('a role holder runs a report and cannot change it; Export and Print are there only with the right to export', async () => {
  const crew = { design: false, add: false, change: false, delete: false, export: false, readOnly: [] };
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: crew } } }, 'GET /api/reports/rp1/run': { body: openPage1 } });
  const first = renderApp(<App />, '/reports/rp1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect([screen.queryByRole('link', { name: 'Edit this report' }), screen.queryByRole('group', { name: 'Export' }), screen.queryByRole('link', { name: 'Print' }),
    screen.queryByRole('button', { name: 'Print' })]).toEqual([null, null, null, null]);
  // Nothing is left of the actions line with nothing in it.
  expect(document.querySelector('.report-actions')).toBeNull();
  first.unmount();

  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: { ...crew, export: true } } } }, 'GET /api/reports/rp1/run': { body: openPage1 } });
  const second = renderApp(<App />, '/reports/rp1');
  expect(await screen.findByRole('link', { name: 'Print' })).toHaveAttribute('href', '/reports/rp1/print');
  expect(within(screen.getByRole('group', { name: 'Export' })).getByRole('button', { name: 'CSV file' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Edit this report' })).toBeNull();
  second.unmount();

  // A summary prints from its own page: its Print button needs the right too.
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp3': { body: { ...loadsByUnitView, table: { ...loadsByUnitView.table, access: crew } } },
    'GET /api/reports/rp3/run': { body: loadsByUnitResult } });
  renderApp(<App />, '/reports/rp3');
  expect(await screen.findByRole('heading', { level: 1, name: loadsByUnitView.report.name })).toBeInTheDocument();
  expect([screen.queryByRole('button', { name: 'Print' }), screen.queryByRole('group', { name: 'Export' })]).toEqual([null, null]);
});

test('a report that needs changing offers Edit this report only to someone who may design its table', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: { design: false, add: true, change: true, delete: true, export: true, readOnly: [] } } } },
    'GET /api/reports/rp1/run': { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'sort.0': "Records can't be sorted by this field" } } } } });
  renderApp(<App />, '/reports/rp1');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This report needs changing before it can run.');
  expect(screen.queryByRole('link', { name: 'Edit this report' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Print' })).toBeInTheDocument();
});

test('the printed line of a page names Print only to someone who may print', async () => {
  const crew = { design: false, add: false, change: false, delete: false, export: false, readOnly: [] };
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: crew } } }, 'GET /api/reports/rp1/run': { body: openPage1 } });
  const first = renderApp(<App />, '/reports/rp1');
  await screen.findByRole('table');
  expect((document.querySelector('.report-page .print-part') as HTMLElement).textContent).toBe('Records 1–100 of 104, page 1 of 2.');
  first.unmount();
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, table: { ...openView.table, access: { ...crew, export: true } } } }, 'GET /api/reports/rp1/run': { body: openPage1 } });
  renderApp(<App />, '/reports/rp1');
  await screen.findByRole('table');
  expect(document.querySelector('.report-page .print-part')).toHaveTextContent('Records 1–100 of 104, page 1 of 2. Use Print on the report to print every record.');
});
