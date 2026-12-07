import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { REPORT_MESSAGES } from '@shortline/shared/reports';
import { CUT_SHORT, fileNameOf } from '../api/client';
import { App } from '../App';
import { mockApiGated, owner, renderApp } from '../test-utils';
import { openPage1, openView } from './fixtures';

const CSV = '﻿Title,Due,Cost\r\nBelt,2026-11-20,1250.5\r\n';
const NAME = "attachment; filename=\"Open work orders by machine 2026-12-08.csv\"; filename*=UTF-8''Open%20work%20orders%20by%20machine%202026-12-08.csv";
type Answer = { status?: number; body: string; headers?: Record<string, string> };
const json = (status: number, error: object): Answer => ({ status, body: JSON.stringify({ error }) });
const fileAnswer = (body = CSV, size = new Blob([body]).size): Answer => ({ body, headers: { 'Content-Disposition': NAME, 'X-File-Size': String(size), 'Content-Type': 'text/csv; charset=utf-8' } });

/** Answers the report page's reads; each export waits for `gate.release()` and is then answered with `gate.answer`. */
function exporting(answer: Answer) {
  const gate = { release: () => {}, answer, asked: [] as string[], signals: [] as AbortSignal[] };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/reports/rp1') return JSON.stringify(openView);
    if (url.pathname === '/api/reports/rp1/run') return JSON.stringify(openPage1);
    if (url.pathname === '/api/reports/rp1/export') {
      gate.asked.push(`${url.pathname}${url.search}`);
      gate.signals.push(req.signal);
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: gate.answer.status ?? 200, body: gate.answer.body, headers: gate.answer.headers ?? {} };
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  return gate;
}

// What the page handed to the browser: each link it pressed, and each address it made and gave up.
const saved: { href: string; download: string }[] = [];
const made: Blob[] = [];
const revoked: string[] = [];
const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
beforeEach(() => {
  saved.length = 0; made.length = 0; revoked.length = 0;
  URL.createObjectURL = (blob: Blob) => { made.push(blob); return `blob:file-${made.length}`; };
  URL.revokeObjectURL = (url: string) => { revoked.push(url); };
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push({ href: this.getAttribute('href') ?? '', download: this.download }); };
});
afterEach(() => {
  URL.createObjectURL = originals.create;
  URL.revokeObjectURL = originals.revoke;
  HTMLAnchorElement.prototype.click = originals.click;
});

const exportGroup = () => screen.getByRole('group', { name: 'Export' });
const statusLine = () => document.querySelector('.export-status') as HTMLElement;

test('Export offers a CSV file and an Excel file; a press fetches the whole report and hands its bytes to the browser under the server\'s name; while it is fetched both buttons are held and keep focus', async () => {
  const gate = exporting(fileAnswer());
  const view = renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  expect(within(exportGroup()).getAllByRole('button').map((b) => b.textContent)).toEqual(['CSV file', 'Excel file (.xlsx)']);
  expect(statusLine()).toHaveAttribute('role', 'status');
  expect(statusLine()).toBeEmptyDOMElement();
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  const xlsx = within(exportGroup()).getByRole('button', { name: 'Excel file (.xlsx)' });
  await user.click(csv);
  expect(statusLine()).toHaveTextContent('Preparing the file...');
  expect([csv.getAttribute('aria-disabled'), xlsx.getAttribute('aria-disabled')]).toEqual(['true', 'true']);
  expect(csv).toHaveFocus();
  // Pressed again while it runs, either button sends nothing.
  await user.click(csv);
  await user.click(xlsx);
  expect(gate.asked).toEqual(['/api/reports/rp1/export?format=csv']);
  expect(saved).toEqual([]);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('The download has started.'));
  expect(saved).toEqual([{ href: 'blob:file-1', download: 'Open work orders by machine 2026-12-08.csv' }]);
  expect(await made[0]!.text()).toBe(CSV.replace('﻿', ''));
  expect(made[0]!.size).toBe(new Blob([CSV]).size);
  expect(csv).not.toHaveAttribute('aria-disabled');
  expect(csv).toHaveFocus();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(document.querySelector('a[download]')).toBeNull();

  // The Excel file is asked for by its own format; the same words are a new piece of text, so they are said again.
  const before = statusLine().firstElementChild;
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(saved).toHaveLength(2));
  expect(gate.asked[1]).toBe('/api/reports/rp1/export?format=xlsx');
  expect(statusLine()).toHaveTextContent('The download has started.');
  expect(statusLine().firstElementChild).not.toBe(before);
  // The first file's address is given up when the second is handed over, and the second when the page is left.
  expect(revoked).toEqual(['blob:file-1']);
  view.unmount();
  expect(revoked).toEqual(['blob:file-1', 'blob:file-2']);
});

test('a refusal is the server\'s words on the page, never a saved file: a report that needs changing lists its places, and the same refusal again is a new alert', async () => {
  const gate = exporting(json(422, { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'filter.0': 'Choose a condition that fits this field' } }));
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const xlsx = within(exportGroup()).getByRole('button', { name: 'Excel file (.xlsx)' });
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This report needs changing before it can run.');
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Condition 1: Choose a condition that fits this field']);
  expect([saved, made]).toEqual([[], []]);
  expect(statusLine()).toBeEmptyDOMElement();
  expect(xlsx).toHaveFocus();
  expect(xlsx).not.toHaveAttribute('aria-disabled');

  gate.answer = json(422, { code: 'invalid', message: 'This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.' });
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.'));
  const second = screen.getByRole('alert');
  expect(within(second).queryByRole('listitem')).not.toBeInTheDocument();
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(second));
  expect(screen.getByRole('alert')).toHaveTextContent('This report has more than 50,000 records');
  // While the next one runs the last alert is gone, and a file that comes takes its place with nothing.
  gate.answer = fileAnswer();
  await user.click(xlsx);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(saved).toHaveLength(1));
});

test('a file that did not arrive whole is not saved, and the page says so; a lost connection and a busy server are said in their own words', async () => {
  const gate = exporting(fileAnswer(CSV, new Blob([CSV]).size + 10));
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  await user.click(csv);
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('alert')).toHaveTextContent("The file didn't arrive whole, so it was not saved. Try again.");
  expect([saved, made]).toEqual([[], []]);
  gate.answer = json(503, { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  await user.click(csv);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.'));
  fetchMock.mockReject(new TypeError('Failed to fetch'));
  await user.click(csv);
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Can't reach Shortline. Check your connection and try again."));
  expect(saved).toEqual([]);
  expect(CUT_SHORT).toBe("The file didn't arrive whole, so it was not saved. Try again.");
});

test('a server making as many files as it makes at once refuses another in its own words, saving nothing; the button is free to press again', async () => {
  const gate = exporting(json(503, { code: 'busy', message: REPORT_MESSAGES.exportBusy }));
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  await user.click(csv);
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Other files are being made right now. Try again in a moment.');
  expect([saved, made]).toEqual([[], []]);
  expect(statusLine()).toBeEmptyDOMElement();
  expect(csv).toHaveFocus();
  expect(csv).not.toHaveAttribute('aria-disabled');
});

test('a session that ended opens the sign-in dialog and shows no alert; nothing is saved, and the button is there to press again', async () => {
  const gate = mockApiGated({
    'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: openPage1 },
    'GET /api/reports/rp1/export': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
  }, ['GET /api/reports/rp1/export']);
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  await user.click(within(exportGroup()).getByRole('button', { name: 'CSV file' }));
  await act(async () => { gate('GET /api/reports/rp1/export').release(); });
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(saved).toEqual([]);
  expect(statusLine()).toBeEmptyDOMElement();
  expect(within(exportGroup()).getByRole('button', { name: 'CSV file', hidden: true })).not.toHaveAttribute('aria-disabled');
});

test('a file\'s name is read from the answer: the UTF-8 name first, the plain one next, and a name of its own when neither is given', () => {
  expect(fileNameOf(NAME)).toBe('Open work orders by machine 2026-12-08.csv');
  expect(fileNameOf("attachment; filename=\"Caf_ 2026-12-08.xlsx\"; filename*=UTF-8''Caf%C3%A9%20%E2%9C%93%202026-12-08.xlsx")).toBe('Café ✓ 2026-12-08.xlsx');
  expect(fileNameOf('attachment; filename="plain.csv"')).toBe('plain.csv');
  expect(fileNameOf("attachment; filename=\"fallback.csv\"; filename*=UTF-8''%E0%A4%A")).toBe('fallback.csv');
  expect([fileNameOf(null), fileNameOf('attachment')]).toEqual(['download', 'download']);
});

test('while a file is out, Enter and Space on either button send nothing, and focus stays on the button pressed', async () => {
  const gate = exporting(fileAnswer());
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  csv.focus();
  await user.keyboard('{Enter}');
  expect(gate.asked).toEqual(['/api/reports/rp1/export?format=csv']);
  await user.keyboard('{Enter}');
  await user.keyboard(' ');
  await user.tab();
  const xlsx = within(exportGroup()).getByRole('button', { name: 'Excel file (.xlsx)' });
  expect(xlsx).toHaveFocus();
  await user.keyboard('{Enter}');
  await user.keyboard(' ');
  expect(gate.asked).toEqual(['/api/reports/rp1/export?format=csv']);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(saved).toHaveLength(1));
  expect(xlsx).toHaveFocus();
  expect(xlsx).not.toHaveAttribute('aria-disabled');
});

test('leaving the page while a file is out stops its fetch: nothing is handed over, said or set', async () => {
  const gate = exporting(fileAnswer());
  const errors = vi.spyOn(console, 'error');
  try {
    const view = renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    await user.click(within(exportGroup()).getByRole('button', { name: 'CSV file' }));
    expect(gate.signals).toHaveLength(1);
    expect(gate.signals[0]!.aborted).toBe(false);
    const fetched = fetchMock.mock.results.at(-1)!.value as Promise<Response>;
    view.unmount();
    expect(gate.signals[0]!.aborted).toBe(true);
    await act(async () => { gate.release(); });
    await expect(fetched).rejects.toMatchObject({ name: 'AbortError' });
    await act(async () => {});
    expect([saved, made, revoked]).toEqual([[], [], []]);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});

test('two presses in the same moment, before the buttons are drawn held, send one request', async () => {
  const gate = exporting(fileAnswer());
  renderApp(<App />, '/reports/rp1');
  await screen.findByRole('table');
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  const xlsx = within(exportGroup()).getByRole('button', { name: 'Excel file (.xlsx)' });
  // A script or an assistive tool can press twice in one go; the second press must find the first already out.
  act(() => { csv.click(); xlsx.click(); });
  expect(gate.asked).toEqual(['/api/reports/rp1/export?format=csv']);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(saved).toHaveLength(1));
  expect(gate.asked).toHaveLength(1);
});
