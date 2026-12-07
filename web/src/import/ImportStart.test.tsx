import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { App } from '../App';
import { FULL_RIGHTS } from '../access';
import { loads } from '../forms/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { loadsImport, newImport } from './fixtures';
import { fileProblem, KEEP_SCREEN_ON } from './ImportStart';

/** Stands in for the browser's XMLHttpRequest: records what was sent and answers when the test says. */
class FakeXhr {
  static sent: FakeXhr[] = [];
  upload: { onprogress: ((e: { loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  withCredentials = false;
  url = '';
  body: FormData | null = null;
  headers: Record<string, string> = {};
  aborted = false;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: FormData) { this.body = body; FakeXhr.sent.push(this); }
  abort() { this.aborted = true; this.onabort?.(); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
}
const realXhr = globalThis.XMLHttpRequest;
beforeEach(() => { FakeXhr.sent = []; globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest; });
afterEach(() => { globalThis.XMLHttpRequest = realXhr; });

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: loadsImport }, 'GET /api/imports/imp2': { body: newImport },
};
const file = (name: string, size = 2048) => new File([new Uint8Array(size)], name);
const busy = { error: { code: 'busy', message: 'Other files are being read right now. Try again in a moment.' } };

test('a file is chosen, checked by the page, sent with its progress said, and the page lands on the import with focus on its heading', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.getByText('Choose a .csv or .xlsx file of up to 20 MB and 50,000 lines. Nothing is added until you have checked it.')).toBeInTheDocument();
  const input = screen.getByLabelText('File');
  const status = document.querySelector('.import-start [role="status"]')!;
  expect(status).toHaveTextContent('');
  const upload = screen.getByRole('button', { name: 'Upload' });
  // Nothing chosen: said under the input, and nothing is sent.
  await user.click(upload);
  expect(input).toHaveAccessibleDescription(IMPORT_MESSAGES.noFile);
  await user.upload(input, file('loads 2025.xlsx', 3000));
  expect(screen.getByText('loads 2025.xlsx, 3 KB')).toBeInTheDocument();
  expect(input).not.toHaveAccessibleDescription(IMPORT_MESSAGES.noFile);
  await user.click(upload);
  const xhr = FakeXhr.sent[0]!;
  expect([xhr.url, xhr.withCredentials, [...xhr.body!.entries()].map(([name, value]) => [name, (value as File).name])]).toEqual(['/api/tables/t12/imports', true, [['file', 'loads 2025.xlsx']]]);
  expect(upload).toHaveAttribute('aria-disabled', 'true');
  expect(upload).toHaveFocus();
  xhr.upload.onprogress!({ loaded: 1200, total: 3000 });
  await vi.waitFor(() => expect(status).toHaveTextContent('Uploading... 40%'));
  xhr.upload.onprogress!({ loaded: 3000, total: 3000 });
  await vi.waitFor(() => expect(status).toHaveTextContent('Reading the file...'));
  await user.click(upload);
  expect(FakeXhr.sent).toHaveLength(1);
  xhr.answer(201, loadsImport);
  const heading = await screen.findByRole('heading', { name: 'Match columns' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByText('loads 2025.xlsx, 4,000 lines')).toBeInTheDocument();
});

test('the page refuses what it can tell is wrong before sending anything: another kind of file, one over 20 MB, an empty one', async () => {
  const big = file('big.csv');
  Object.defineProperty(big, 'size', { value: 20_971_521 });
  expect([fileProblem(file('loads.xls')), fileProblem(file('loads.numbers')), fileProblem(file('loads')), fileProblem(big), fileProblem(file('none.csv', 0))])
    .toEqual([IMPORT_MESSAGES.kind, IMPORT_MESSAGES.kind, IMPORT_MESSAGES.kind, IMPORT_MESSAGES.tooLarge, IMPORT_MESSAGES.empty]);
  expect([fileProblem(file('LOADS.XLSX')), fileProblem(file('loads.csv'))]).toEqual([null, null]);
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup({ applyAccept: false });
  const input = await screen.findByLabelText('File');
  await user.upload(input, file('loads.xls'));
  expect(input).toHaveAccessibleDescription(IMPORT_MESSAGES.kind);
  expect(input).toHaveAttribute('aria-invalid', 'true');
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect(FakeXhr.sent).toHaveLength(0);
  await user.upload(input, file('loads.csv'));
  expect(input).not.toHaveAttribute('aria-invalid');
});

test('a refusal is said in a fresh alert and the file stays chosen; one that may go through again offers Try again, which sends the same file', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  const upload = screen.getByRole('button', { name: 'Upload' });
  await user.click(upload);
  FakeXhr.sent[0]!.answer(422, { error: { code: 'invalid', message: IMPORT_MESSAGES.unreadable } });
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.unreadable);
  expect(within(first).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(upload).not.toHaveAttribute('aria-disabled');
  expect(screen.getByText('loads.csv, 2 KB')).toBeInTheDocument();
  await user.click(upload);
  FakeXhr.sent[1]!.answer(503, busy);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
  expect(FakeXhr.sent).toHaveLength(3);
  expect((FakeXhr.sent[2]!.body!.get('file') as File).name).toBe('loads.csv');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).toHaveFocus());
  // A lost connection may go through again too: Try again is offered, and focus stays on Upload.
  FakeXhr.sent[2]!.onerror!();
  const offline = await screen.findByRole('alert');
  expect(offline).toHaveTextContent("Can't reach Shortline. Check your connection and try again.");
  expect(within(offline).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Upload' })).toHaveFocus();
});

test('Cancel upload stops it without a word of failure, and focus is on Upload', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  expect(screen.queryByRole('button', { name: 'Cancel upload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).toHaveFocus());
  expect(screen.getByRole('button', { name: 'Upload' })).not.toHaveAttribute('aria-disabled');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(document.querySelector('.import-start [role="status"]')).toHaveTextContent('');
});

test('leaving the page while the file is being sent stops the upload', async () => {
  mockApi({ ...base, 'GET /api/tables/t12/records': { body: { items: [], nextCursor: null } }, 'GET /api/tables/t12/forms': { body: [] },
    'GET /api/tables/t12/reports': { body: [] } });
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect(FakeXhr.sent[0]!.aborted).toBe(false);
  await user.click(screen.getByRole('link', { name: 'Back to Loads' }));
  expect(await screen.findByRole('link', { name: 'Import records' })).toBeInTheDocument();
  expect(FakeXhr.sent[0]!.aborted).toBe(true);
});

describe('the screen while a file is sent', () => {
  const real = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
  afterEach(() => {
    if (real) Object.defineProperty(navigator, 'wakeLock', real);
    else delete (navigator as { wakeLock?: unknown }).wakeLock;
  });

  test('is kept on where the browser can, and let go once the upload is answered', async () => {
    const release = vi.fn(() => Promise.resolve());
    const request = vi.fn(() => Promise.resolve({ release }));
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
    mockApi(base);
    renderApp(<App />, '/tables/t12/import');
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(request.mock.calls).toEqual([['screen']]);
    expect(release).not.toHaveBeenCalled();
    expect(screen.queryByText(KEEP_SCREEN_ON)).toBeNull();
    FakeXhr.sent[0]!.answer(201, loadsImport);
    expect(await screen.findByRole('heading', { name: 'Match columns' })).toBeInTheDocument();
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('where the browser cannot keep it on, the person is asked to while the file is sent', async () => {
    delete (navigator as { wakeLock?: unknown }).wakeLock;
    mockApi(base);
    renderApp(<App />, '/tables/t12/import');
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
    expect(screen.queryByText(KEEP_SCREEN_ON)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(screen.getByText(KEEP_SCREEN_ON)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
    expect(screen.queryByText(KEEP_SCREEN_ON)).toBeNull();
  });
});

test('a new table from a file starts from the app: the same page, sent to the app, landing on the new table\'s fields', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/import');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'New table from a file' })).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Back to Hauling' })).toHaveAttribute('href', '/apps/app1');
  await user.upload(screen.getByLabelText('File'), file('Deliveries 2025.csv'));
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect(FakeXhr.sent[0]!.url).toBe('/api/apps/app1/imports');
  FakeXhr.sent[0]!.answer(201, newImport);
  await vi.waitFor(() => expect(screen.getByText('Deliveries 2025.csv, 3 lines')).toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'New table from a file' })).toHaveFocus());
});

test('a person whose role cannot add records is told so and offered no file to upload', async () => {
  mockApi({ ...base, 'GET /api/tables/t12': { body: { ...loads, access: { ...FULL_RIGHTS, add: false } } } });
  renderApp(<App />, '/tables/t12/import');
  expect(await screen.findByText("Your role can't add records to this table.")).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect([screen.queryByLabelText('File'), screen.queryByRole('button', { name: 'Upload' })]).toEqual([null, null]);
});

test('someone who may not design the app is not offered a new table from a file', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling', role: 'member' }] } });
  renderApp(<App />, '/apps/app1/import');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.queryByLabelText('File')).toBeNull();
});

test('a read that fails is said with Try again, held while it reads again; a second failure is a fresh alert, and a success lands on the heading', async () => {
  const down = { status: 503, body: busy };
  const routes: Record<string, { status?: number; body?: unknown }> = { ...base, 'GET /api/tables/t12': down };
  mockApi(routes);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(busy.error.message);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
  routes['GET /api/tables/t12'] = { body: loads };
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const heading = await screen.findByRole('heading', { name: 'Import records into Loads' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('an import that is no longer kept says so with a way back; the table page and the app page each offer their way in', async () => {
  mockApi({ ...base, 'GET /api/imports/imp1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/tables/t12/records': { body: { items: [], nextCursor: null } }, 'GET /api/tables/t12/forms': { body: [] }, 'GET /api/tables/t12/reports': { body: [] },
    'GET /api/apps/app1/tables': { body: [loads] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
    'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  const gone = renderApp(<App />, '/imports/imp1');
  expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/');
  gone.unmount();
  const table = renderApp(<App />, '/tables/t12');
  expect(await screen.findByRole('link', { name: 'Import records' })).toHaveAttribute('href', '/tables/t12/import');
  table.unmount();
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'New table from a file' })).toHaveAttribute('href', '/apps/app1/import');
});
