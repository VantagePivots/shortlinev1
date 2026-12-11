import { StrictMode } from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListResult } from '@tabulary/shared';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { JD, KUBOTA, loadsByUnitResult, loadsByUnitView, openView, order, workOrders } from './fixtures';
import { printedText } from './print';
import { PRINT_UNREAD_TEXT, printAllText, printGroupCountText, printGroupTotalText, wholeWordLength } from './PrintView';

const BUSY = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };
/**
 * Page `n` of Open work orders by machine with `total` records: the first three are JD 8245R's, every other Kubota M7's,
 * so Kubota M7's group runs over every page after the first.
 */
function page(n: number, total: number): ListResult {
  const first = (n - 1) * 100 + 1;
  const size = Math.max(0, Math.min(100, total - first + 1));
  const records = Array.from({ length: size }, (_, i) => order(first + i, `Job ${first + i}`, '2026-12-04', 1, first + i <= 3 ? JD : KUBOTA));
  const kubota = { value: '2', label: 'Kubota M7', count: total - 3, totals: [{ fieldId: 'f_cost', fn: 'sum' as const, value: String(total - 3) }] };
  const groups = n === 1
    ? [{ value: '1', label: 'JD 8245R', count: 3, totals: [{ fieldId: 'f_cost', fn: 'sum' as const, value: '3' }], start: 0, size: 3, continued: false }, { ...kubota, start: 3, size: size - 3, continued: false }]
    : [{ ...kubota, start: 0, size, continued: true }];
  return { kind: 'list', columns: ['f_title', 'f_due', 'f_cost'], total, page: n, pages: Math.max(1, Math.ceil(total / 100)), pageSize: 100, records, groups,
    totals: [{ fieldId: 'f_cost', fn: 'sum', value: String(total) }] };
}

type Answer = { status: number; body: unknown };
/** Answers the print view's reads; each run waits for `next()`, which answers it with `answers[page]` when given, else the page itself. */
function reading(total: number, answers: Record<number, Answer[]> = {}, view = openView) {
  const waiting: (() => void)[] = [];
  const asked: number[] = [];
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/reports/rp1') return JSON.stringify(view);
    if (url.pathname === '/api/reports/rp1/run') {
      const n = Number(url.searchParams.get('page'));
      asked.push(n);
      await new Promise<void>((resolve) => { waiting.push(resolve); });
      const answer = answers[n]?.shift();
      return answer ? { status: answer.status, body: JSON.stringify(answer.body) } : JSON.stringify(page(n, total));
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  /** Lets the read that is out be answered, once it has been asked for. */
  const next = async () => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await act(async () => { waiting.shift()!(); });
  };
  return { asked, next };
}

const originalPrint = window.print;
let print: ReturnType<typeof vi.fn>;
beforeEach(() => {
  print = vi.fn();
  window.print = print as unknown as typeof window.print;
});
afterEach(() => {
  window.print = originalPrint;
});
const statusLine = () => document.querySelector('.print-view .report-range') as HTMLElement;
const bodyRows = () => document.querySelectorAll('.print-view tbody tr:not(.total-row)').length;

test('the print view reads every page of a list in order, says how far it has got, and opens the print dialog once, after the last read', async () => {
  const { asked, next } = reading(250);
  renderApp(<App />, '/reports/rp1/print');
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the report' })).toHaveAttribute('href', '/reports/rp1');
  expect(screen.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeInTheDocument();
  expect(statusLine()).toHaveTextContent('Loading report...');
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('Read 100 of 250 records...'));
  expect([bodyRows(), print.mock.calls.length]).toEqual([100, 0]);
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('Read 200 of 250 records...'));
  expect(print).not.toHaveBeenCalled();
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect(asked).toEqual([1, 2, 3]);
  expect(print).toHaveBeenCalledTimes(1);
  expect(bodyRows()).toBe(250);

  // On paper it is tables, whatever the screen: a group that ran over three pages is one group, named again in its
  // table's head for the sheets it continues on, with its whole count and its total.
  const groups = Array.from(document.querySelectorAll('.print-group'));
  expect(groups.map((g) => [g.querySelector('h2')!.textContent, g.querySelector('.print-group-head p')!.textContent, g.querySelectorAll('tbody tr:not(.total-row)').length]))
    .toEqual([['JD 8245R', '3 records', 3], ['Kubota M7', '247 records', 247]]);
  expect(Array.from(groups[1]!.querySelectorAll('thead tr')).map((tr) => tr.textContent)).toEqual(['Kubota M7 (continued)', 'TitleDueCost']);
  expect(groups[1]!.querySelector('.total-row')!.textContent).toBe('Total for Kubota M7Sum 247');
  expect(Array.from(document.querySelectorAll('.print-view .report-totals-block p, .print-view .report-totals-block li')).map((e) => e.textContent)).toEqual(['250 records', 'Sum of Cost 250']);
  // Nothing on it is a link to a record or a control, but for the way back.
  expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Tabulary', 'Account', 'Back to the report']);
  expect(document.querySelector('.print-stamp')!.textContent).toMatch(/^Vantage · Printed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  expect(document.querySelector('.print-view')).not.toHaveClass('print-landscape');
});

test('under StrictMode the reading is still one run: each page is asked for once and the print dialog opens once', async () => {
  const { asked, next } = reading(250);
  renderApp(<StrictMode><App /></StrictMode>, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await next();
  await next();
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect(asked).toEqual([1, 2, 3]);
  expect(print).toHaveBeenCalledTimes(1);
  expect(bodyRows()).toBe(250);
});

test('a report with more than 2,000 records: twenty pages are read, the first printed page says the rest is not there, and the dialog opens once', async () => {
  const { asked, next } = reading(5430);
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  for (let n = 1; n <= 20; n++) {
    expect(print).not.toHaveBeenCalled();
    await next();
  }
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('The first 2,000 of 5,430 records are ready to print.'));
  expect(asked).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  expect(screen.getByText('The first 2,000 of 5,430 records. Export the report for the rest.')).toHaveClass('print-cut');
  expect([bodyRows(), print.mock.calls.length]).toEqual([2000, 1]);
  const cut = screen.getByText('The first 2,000 of 5,430 records. Export the report for the rest.');
  expect(cut.compareDocumentPosition(document.querySelector('.print-group')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}, 20_000);

test('a read that fails part way says what was read and why, opens no print dialog, and Try again reads on from where it stopped', async () => {
  const { asked, next } = reading(250, { 2: [BUSY, BUSY] });
  renderApp(<App />, '/reports/rp1/print');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await next();
  await next();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Only the first 100 of 250 records were read. This report took too long to run. Narrow its filter and try again.');
  // Printed from the browser's own menu, the page still says it is not the whole report.
  expect(alert).toHaveClass('print-keep');
  expect([print.mock.calls.length, bodyRows(), statusLine().textContent]).toEqual([0, 100, '']);

  const again = within(alert).getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  await user.click(again);
  await next();
  // The same failure again is a new alert, with Try again free to press.
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(alert));
  expect(asked).toEqual([1, 2, 2]);
  expect(print).not.toHaveBeenCalled();
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
  await next();
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect(asked).toEqual([1, 2, 2, 2, 3]);
  expect([print.mock.calls.length, bodyRows()]).toEqual([1, 250]);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('a session that ends part way is said with what was read; a report that needs changing lists its places and leads to the designer; neither prints', async () => {
  const first = reading(250, { 2: [{ status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } }] });
  const view = renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await first.next();
  await first.next();
  expect(await screen.findByRole('alert')).toHaveTextContent('Only the first 100 of 250 records were read. Your session ended. Sign in, then try again.');
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
  view.unmount();

  const second = reading(250, { 1: [{ status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'sort.0': "Records can't be sorted by this field" } } } }] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await second.next();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("The report couldn't be read. This report needs changing before it can run.");
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["Sort 1: Records can't be sorted by this field"]);
  expect(within(alert).getByRole('link', { name: 'Edit this report' })).toHaveAttribute('href', '/reports/rp1/edit');
  expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
});

test('a list with no records says so and still opens the dialog once; a list with more than 6 fields asks for landscape; a report that shrank while it was read stops at what there is', async () => {
  const wide = { ...page(1, 2), columns: ['f_title', 'f_machine', 'f_status', 'f_due', 'f_cost', 'f_done', 'f_photos'], groups: null };
  const none = { ...page(1, 0), groups: [] };
  const answers = [none, wide];
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/me') return JSON.stringify(owner);
    if (path === '/api/reports/rp1') return JSON.stringify(openView);
    return JSON.stringify(answers[0]);
  });
  const first = renderApp(<App />, '/reports/rp1/print');
  expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  first.unmount();
  answers.shift();
  const second = renderApp(<App />, '/reports/rp1/print');
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  expect(document.querySelector('.print-view')).toHaveClass('print-landscape');
  expect(document.querySelectorAll('.print-view thead th')).toHaveLength(7);
  second.unmount();

  // Page 1 says there are three pages; by page 2 the report has one page left, so page 2 is answered with page 1 again.
  const shrinking = reading(250, { 2: [{ status: 200, body: page(1, 90) }] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await shrinking.next();
  await shrinking.next();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(3));
  expect([shrinking.asked, bodyRows()]).toEqual([[1, 2], 100]);
});

test('the report page: a list\'s Print leads to its print view; a summary\'s Print prints the page as it is, stamped with the account and the time as each print begins', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: page(1, 3) },
    'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult } });
  const list = renderApp(<App />, '/reports/rp1');
  await screen.findByRole('table');
  expect(screen.getByRole('link', { name: 'Print' })).toHaveAttribute('href', '/reports/rp1/print');
  expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  list.unmount();

  renderApp(<App />, '/reports/rp3');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const stamp = document.querySelector('.report-page .print-stamp') as HTMLElement;
  expect(stamp).toHaveClass('print-only');
  expect(stamp.textContent).toMatch(/^Vantage · Printed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await user.click(screen.getByRole('button', { name: 'Print' }));
  expect(print).toHaveBeenCalledTimes(1);
  // The time is the moment the print begins, in the account's zone (Los Angeles, eight hours behind UTC in December).
  vi.useFakeTimers({ now: new Date('2026-12-09T03:05:00Z'), toFake: ['Date'] });
  try {
    fireEvent(window, new Event('beforeprint'));
    expect(stamp.textContent).toBe('Vantage · Printed 2026-12-08 19:05');
  } finally {
    vi.useRealTimers();
  }
  // A summary has no print view of its own: its address leads back to the report.
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' })).toBeInTheDocument();
});

test('a summary\'s print address shows the report page; when a print was made is said in the account\'s time zone', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult } });
  renderApp(<App />, '/reports/rp3/print');
  expect(await screen.findByRole('button', { name: 'Print' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Edit this report' })).toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
  const at = new Date('2026-12-08T20:30:00Z');
  expect([printedText(at, 'America/Los_Angeles'), printedText(at, 'Pacific/Auckland'), printedText(at, 'UTC'), printedText(at, 'Not/AZone')])
    .toEqual(['Printed 2026-12-08 12:30', 'Printed 2026-12-09 09:30', 'Printed 2026-12-08 20:30', 'Printed 2026-12-08 20:30']);
  expect(printedText(new Date('2026-07-01T07:05:00Z'), 'America/Los_Angeles')).toBe('Printed 2026-07-01 00:05');
});

test('leaving while it reads stops the reading and opens no dialog: Back to the report mid-read, and the page closed mid-read', async () => {
  const back = reading(250);
  const user = userEvent.setup();
  const first = renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await back.next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('Read 100 of 250 records...'));
  // Page 2 is out when the person goes back; the report page asks for its own first page.
  await user.click(screen.getByRole('link', { name: 'Back to the report' }));
  expect(await screen.findByRole('link', { name: 'Edit this report' })).toBeInTheDocument();
  await back.next();
  await back.next();
  expect(await screen.findByRole('link', { name: 'Print' })).toHaveAttribute('href', '/reports/rp1/print');
  expect([back.asked, print.mock.calls.length]).toEqual([[1, 2, 1], 0]);
  first.unmount();

  const closed = reading(250);
  const second = renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await closed.next();
  await vi.waitFor(() => expect(closed.asked).toEqual([1, 2]));
  second.unmount();
  await closed.next();
  // The answer to page 2 arrived after the page was gone: nothing more is asked for and nothing is printed.
  await act(async () => {});
  expect([closed.asked, print.mock.calls.length]).toEqual([[1, 2], 0]);
});

test('the stamp says the moment each print begins: from the print view\'s own dialog and from a summary\'s Print button', async () => {
  const { next } = reading(150);
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  const seen: string[] = [];
  // The browser tells the page a print begins (`beforeprint`) before it takes its copy of the page.
  print.mockImplementation(() => {
    window.dispatchEvent(new Event('beforeprint'));
    seen.push(document.querySelector('.print-stamp')!.textContent!);
  });
  await next();
  vi.useFakeTimers({ now: new Date('2026-12-09T03:05:00Z'), toFake: ['Date'] });
  try {
    await next();
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  } finally {
    vi.useRealTimers();
  }
  expect(seen).toEqual(['Vantage · Printed 2026-12-08 19:05']);
});

test('a summary\'s Print stamps the page with the moment it is pressed', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult } });
  renderApp(<App />, '/reports/rp3');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Print' });
  const seen: string[] = [];
  print.mockImplementation(() => {
    window.dispatchEvent(new Event('beforeprint'));
    seen.push(document.querySelector('.print-stamp')!.textContent!);
  });
  vi.useFakeTimers({ now: new Date('2026-07-01T07:05:00Z'), toFake: ['Date'] });
  try {
    await user.click(button);
  } finally {
    vi.useRealTimers();
  }
  expect(seen).toEqual(['Vantage · Printed 2026-07-01 00:05']);
});

test('a print taken before the reading is done holds no records, only a line saying so; once read, or after a failure, the records print', async () => {
  const { next } = reading(250, { 3: [BUSY] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  const records = () => document.querySelector('.print-view .print-records')!;
  const unread = () => document.querySelector('.print-view .print-unread');
  expect(unread()).toHaveTextContent(PRINT_UNREAD_TEXT);
  expect(unread()).toHaveClass('print-only');
  await next();
  // Page 2 is out: the first hundred records are on screen, but hidden on paper.
  await vi.waitFor(() => expect(bodyRows()).toBe(100));
  expect(records()).toHaveClass('print-pending');
  expect(unread()).toHaveTextContent(PRINT_UNREAD_TEXT);
  await next();
  await next();
  // A failed read: its alert says what was read, and the records under it print.
  expect(await screen.findByRole('alert')).toHaveTextContent('Only the first 200 of 250 records were read.');
  expect([unread(), records().classList.contains('print-pending')]).toEqual([null, false]);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect([unread(), records().classList.contains('print-pending'), print.mock.calls.length]).toEqual([null, false, 1]);
});

test('a report that grew while it was read is read to the last page its latest answer gives', async () => {
  // Page 1 says there are two pages; by page 2 the report holds 250 records, three pages.
  const { asked, next } = reading(150, { 2: [{ status: 200, body: page(2, 250) }] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await next();
  await next();
  await next();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(asked).toEqual([1, 2, 3]);
});

test('on paper a group\'s name in its continued line cannot widen its table, and short words are kept whole for the number of fields', async () => {
  const { next } = reading(150);
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await next();
  await next();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  // The name is drawn in a box of no width of its own (styles.css, `.print-continued-name`); the browser tests measure it.
  for (const cell of document.querySelectorAll('.print-continued th')) {
    expect(Array.from(cell.childNodes).map((n) => (n as Element).className)).toEqual(['print-continued-name']);
  }
  const first = document.querySelector('.print-group tbody tr')!;
  // `Job 1` is short words (kept whole); `2026-12-04` and `1` are a date and a number (whole on one line).
  expect(Array.from(first.querySelectorAll('td')).map((td) => td.className)).toEqual(['print-short', 'print-whole', 'print-whole']);
  expect([3, 6, 7, 12, 16].map(wholeWordLength)).toEqual([25, 11, 14, 7, 7]);
});

test('a print cut at 2,000 records: the last group says how many of its records are on the paper and that its totals are the whole group\'s, and the closing totals are headed as the whole report\'s', async () => {
  const { next } = reading(2100);
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  for (let n = 1; n <= 20; n++) await next();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  const groups = Array.from(document.querySelectorAll('.print-group'));
  expect(groups.map((g) => [g.querySelector('.print-group-head p')!.textContent, g.querySelectorAll('tbody tr:not(.total-row)').length, g.querySelector('.total-row')!.textContent]))
    .toEqual([['3 records', 3, 'Total for JD 8245RSum 3'], ['The first 1,997 of 2,097 records', 1997, 'Total for Kubota M7, all 2,097 recordsSum 2097']]);
  // The heading of a group's totals is a block of its own that may break anywhere (styles.css, `.print-total-name`).
  expect(Array.from(document.querySelectorAll('.print-group .total-row th')).map((th) => th.firstElementChild!.className)).toEqual(['print-total-name', 'print-total-name']);
  expect(Array.from(document.querySelectorAll('.print-view .report-totals-block p, .print-view .report-totals-block li')).map((e) => e.textContent)).toEqual(['All 2,100 records', 'Sum of Cost 2100']);
}, 20_000);

test('the words of a cut print\'s last group and closing totals', () => {
  expect(printGroupCountText(600, 700)).toBe('The first 600 of 700 records');
  expect(printGroupCountText(700, 700)).toBe('700 records');
  expect(printGroupCountText(1, 1)).toBe('1 record');
  expect(printGroupTotalText('wheat', 600, 700)).toBe('Total for wheat, all 700 records');
  expect(printGroupTotalText('wheat', 700, 700)).toBe('Total for wheat');
  expect(printAllText(2100)).toBe('All 2,100 records');
});

test('while Try again reads, the paper holds no records, only the unread line, and the alert stays on screen', async () => {
  const { next } = reading(250, { 3: [BUSY] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  const records = () => document.querySelector('.print-view .print-records')!;
  const unread = () => document.querySelector('.print-view .print-unread');
  await next();
  await next();
  await next();
  expect(await screen.findByRole('alert')).toHaveTextContent('Only the first 200 of 250 records were read.');
  expect([unread(), records().classList.contains('print-pending')]).toEqual([null, false]);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  // The read Try again asked for is out.
  await vi.waitFor(() => expect(unread()).toHaveTextContent(PRINT_UNREAD_TEXT));
  expect(records()).toHaveClass('print-pending');
  expect(screen.getByRole('alert')).toHaveTextContent('Only the first 200 of 250 records were read.');
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect([unread(), records().classList.contains('print-pending'), print.mock.calls.length]).toEqual([null, false, 1]);
});

test('on paper a field\'s name breaks only between words, unless one word is longer than the fields leave room for', async () => {
  const longWord = 'Maintenanceworkorderidentificationtitle';
  const table = { ...workOrders, fields: workOrders.fields.map((f) => (f.id === 'f_title' ? { ...f, name: longWord } : f.id === 'f_due' ? { ...f, name: 'Due on the day the work was promised' } : f)) };
  const { next } = reading(3, {}, { ...openView, table });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await next();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(longWord.length).toBeGreaterThan(wholeWordLength(3));
  const names = Array.from(document.querySelectorAll('.print-group thead tr:not(.print-continued)')[0]!.querySelectorAll('th'));
  expect(names.map((th) => [th.textContent, th.className])).toEqual([[longWord, 'print-long'], ['Due on the day the work was promised', ''], ['Cost', '']]);
});

test('without the right to export, the print view says so and reads no page', async () => {
  const crew = { design: false, add: true, change: true, delete: true, export: false, readOnly: [] };
  const { asked } = reading(250, {}, { ...openView, table: { ...openView.table, access: crew } });
  renderApp(<App />, '/reports/rp1/print');
  expect(await screen.findByRole('alert')).toHaveTextContent("Your role can't export or print this table's reports.");
  expect(screen.getByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the report' })).toHaveAttribute('href', '/reports/rp1');
  expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/run'))).toEqual([]);
  expect([asked, print.mock.calls.length]).toEqual([[], 0]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Open work orders by machine' })).toHaveFocus());
});

test('a print that meets a report needing changes offers Edit this report only to someone who may design its table', async () => {
  const crew = { design: false, add: true, change: true, delete: true, export: true, readOnly: [] };
  const second = reading(250, { 1: [{ status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'sort.0': "Records can't be sorted by this field" } } } }] },
    { ...openView, table: { ...openView.table, access: crew } });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await second.next();
  const alert = await screen.findByRole('alert');
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["Sort 1: Records can't be sorted by this field"]);
  expect(within(alert).queryByRole('link', { name: 'Edit this report' })).toBeNull();
  expect(print).not.toHaveBeenCalled();
});
