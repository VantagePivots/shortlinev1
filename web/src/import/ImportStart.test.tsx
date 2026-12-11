import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES } from '@tabulary/shared/import';
import { ROLE_MESSAGES } from '@tabulary/shared/roles';
import { App } from '../App';
import { SESSION_ENDED_TITLE } from '../auth/session';
import { FULL_RIGHTS } from '../access';
import { loads } from '../forms/fixtures';
import { seeAs } from '../roles/seeAs';
import { mockApi, owner, renderApp } from '../test-utils';
import { loadsImport, newImport } from './fixtures';
import { APP_GONE, FILE_CHANGED, fileProblem, KEEP_SCREEN_ON, NOT_SENT, TABLE_GONE } from './ImportStart';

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
const realWakeLock = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
beforeEach(() => { FakeXhr.sent = []; globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest; });
afterEach(() => {
  globalThis.XMLHttpRequest = realXhr;
  if (realWakeLock) Object.defineProperty(navigator, 'wakeLock', realWakeLock);
  else delete (navigator as { wakeLock?: unknown }).wakeLock;
  // The page's own visibility is read from Document.prototype once the stand-in is gone.
  delete (document as { visibilityState?: unknown }).visibilityState;
});

/** A screen lock as the browser grants it: let go by the page through `release()`, or dropped by the browser (`drop`). */
type Lock = EventTarget & { released: boolean; release: ReturnType<typeof vi.fn<() => Promise<void>>> };
/** Stands in for the browser's screen wake lock: every request is granted, and each lock granted is kept in `locks`. */
function stubWakeLock() {
  const locks: Lock[] = [];
  const drop = (lock: Lock) => { lock.released = true; lock.dispatchEvent(new Event('release')); };
  const request = vi.fn((_type: string) => {
    const lock: Lock = Object.assign(new EventTarget(), { released: false, release: vi.fn(() => { drop(lock); return Promise.resolve(); }) });
    locks.push(lock);
    return Promise.resolve(lock);
  });
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
  return { request, locks, drop };
}
/** The tab is hidden or shown again, as switching apps on a phone does. */
function tab(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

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
  // How much has gone is shown by a progress bar; the status line says once that the file is going.
  expect(status).toHaveTextContent('Uploading...');
  xhr.upload.onprogress!({ loaded: 1200, total: 3000 });
  const progress = await screen.findByRole('progressbar', { name: 'Uploading loads 2025.xlsx' });
  await vi.waitFor(() => expect([progress.getAttribute('value'), progress.getAttribute('max')]).toEqual(['1200', '3000']));
  expect(screen.getByText('40%')).toBeInTheDocument();
  expect(status.textContent).toBe('Uploading...');
  xhr.upload.onprogress!({ loaded: 3000, total: 3000 });
  await vi.waitFor(() => expect(status).toHaveTextContent('Reading the file...'));
  // The bar stays, full, while the server reads the file.
  expect([progress.getAttribute('value'), progress.getAttribute('max')]).toEqual(['3000', '3000']);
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
  const wake = stubWakeLock();
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  const upload = screen.getByRole('button', { name: 'Upload' });
  await user.click(upload);
  FakeXhr.sent[0]!.answer(422, { error: { code: 'invalid', message: IMPORT_MESSAGES.unreadable } });
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.unreadable);
  await vi.waitFor(() => expect(wake.locks[0]!.release).toHaveBeenCalledTimes(1));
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
  expect(offline).toHaveTextContent("Can't reach Tabulary. Check your connection and try again.");
  expect(within(offline).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Upload' })).toHaveFocus();
});

test('Cancel upload stops it without a word of failure, and focus is on Upload', async () => {
  const wake = stubWakeLock();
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
  await vi.waitFor(() => expect(wake.locks[0]!.release).toHaveBeenCalledTimes(1));
  expect(wake.request).toHaveBeenCalledTimes(1);
});

test('leaving the page while the file is being sent stops the upload', async () => {
  const wake = stubWakeLock();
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
  await vi.waitFor(() => expect(wake.locks[0]!.release).toHaveBeenCalledTimes(1));
});

describe('the screen while a file is sent', () => {
  test('is kept on where the browser can, and let go once the upload is answered', async () => {
    const wake = stubWakeLock();
    mockApi(base);
    renderApp(<App />, '/tables/t12/import');
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(wake.request.mock.calls).toEqual([['screen']]);
    await vi.waitFor(() => expect(wake.locks).toHaveLength(1));
    expect(wake.locks[0]!.release).not.toHaveBeenCalled();
    expect(screen.queryByText(KEEP_SCREEN_ON)).toBeNull();
    FakeXhr.sent[0]!.answer(201, loadsImport);
    expect(await screen.findByRole('heading', { name: 'Match columns' })).toBeInTheDocument();
    await vi.waitFor(() => expect(wake.locks[0]!.release).toHaveBeenCalledTimes(1));
    expect(wake.request).toHaveBeenCalledTimes(1);
  });

  test('is asked for again when the tab is shown again, the browser having let it go while hidden; once the upload ends nothing is asked', async () => {
    const wake = stubWakeLock();
    mockApi(base);
    renderApp(<App />, '/tables/t12/import');
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await vi.waitFor(() => expect(wake.locks).toHaveLength(1));
    // Hidden: the browser lets the lock go, and nothing is asked for while the tab is out of sight.
    act(() => { tab('hidden'); wake.drop(wake.locks[0]!); });
    expect(wake.request).toHaveBeenCalledTimes(1);
    expect(screen.getByText(KEEP_SCREEN_ON)).toBeInTheDocument();
    act(() => tab('visible'));
    expect(wake.request).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(screen.queryByText(KEEP_SCREEN_ON)).toBeNull());
    // Shown again while the second lock is held: nothing more is asked.
    act(() => tab('visible'));
    expect(wake.request).toHaveBeenCalledTimes(2);
    FakeXhr.sent[0]!.answer(201, loadsImport);
    expect(await screen.findByRole('heading', { name: 'Match columns' })).toBeInTheDocument();
    await vi.waitFor(() => expect(wake.locks[1]!.release).toHaveBeenCalledTimes(1));
    // The lock the browser dropped is not let go again.
    expect(wake.locks[0]!.release).not.toHaveBeenCalled();
    act(() => { tab('hidden'); tab('visible'); });
    expect(wake.request).toHaveBeenCalledTimes(2);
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

test('while a file is sent, another dropped on the input changes nothing shown or sent', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  const input = await screen.findByLabelText('File');
  await user.upload(input, file('loads.csv'));
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  // The drop itself is stopped; a change that reaches the input anyway is ignored and the input let go of.
  expect(fireEvent.drop(input)).toBe(false);
  await user.upload(input, file('other.csv'));
  expect(screen.getByText('loads.csv, 2 KB')).toBeInTheDocument();
  expect(screen.queryByText(/other\.csv/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect((FakeXhr.sent[1]!.body!.get('file') as File).name).toBe('loads.csv');
  // Not held, a drop is the browser's to take.
  await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
  expect(fireEvent.drop(input)).toBe(true);
});

test('the same file chosen again is a fresh choice: the one saved since is the one sent', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  const input = await screen.findByLabelText('File') as HTMLInputElement;
  await user.upload(input, file('loads.csv', 2048));
  // Opening the picker lets go of what the input held, so the browser reports the same name chosen again as a change.
  await user.click(input);
  expect(input.value).toBe('');
  expect(screen.getByText('loads.csv, 2 KB')).toBeInTheDocument();
  const saved = file('loads.csv', 5120);
  await user.upload(input, saved);
  expect(screen.getByText('loads.csv, 5 KB')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect([(FakeXhr.sent[0]!.body!.get('file') as File).name, (FakeXhr.sent[0]!.body!.get('file') as File).size]).toEqual(['loads.csv', saved.size]);
  // A picker closed without a choice keeps the file chosen before.
  await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
  fireEvent.change(input, { target: { files: [] } });
  expect(screen.getByText('loads.csv, 5 KB')).toBeInTheDocument();
});

test('a session that ends during the upload shows the sign-in dialog and no alert; once signed in the page says the file was not sent', async () => {
  mockApi({ ...base, 'POST /api/auth/login': { body: {} } });
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  const upload = screen.getByRole('button', { name: 'Upload' });
  await user.click(upload);
  FakeXhr.sent[0]!.answer(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
  const session = await screen.findByRole('dialog', { name: SESSION_ENDED_TITLE });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('loads.csv, 2 KB')).toBeInTheDocument();
  expect(upload).not.toHaveAttribute('aria-disabled');
  const status = document.querySelector('.import-start [role="status"]')!;
  expect(status).toHaveTextContent('');
  await user.type(within(session).getByLabelText('Password'), 'correct horse 1');
  await user.click(within(session).getByRole('button', { name: 'Sign in' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: SESSION_ENDED_TITLE })).toBeNull());
  expect(status).toHaveTextContent(NOT_SENT);
  await user.click(upload);
  expect(FakeXhr.sent).toHaveLength(2);
  expect(status).not.toHaveTextContent(NOT_SENT);
});

test('refusals of the upload are said in the server\'s words, and one saying the table or app is gone says so with the way back', async () => {
  mockApi(base);
  const first = renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  const refusals: [number, string, string][] = [
    [413, 'invalid', IMPORT_MESSAGES.tooLarge], [403, 'forbidden', ROLE_MESSAGES.cantAdd], [404, 'not_found', TABLE_GONE]];
  for (const [n, [status, code, said]] of refusals.entries()) {
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    FakeXhr.sent[n]!.answer(status, { error: { code, message: code === 'not_found' ? 'Not found' : said } });
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(said));
    expect([status, within(screen.getByRole('alert')).queryByRole('button', { name: 'Try again' })]).toEqual([status, null]);
  }
  expect(screen.getByRole('alert')).not.toHaveTextContent('Not found');
  expect(within(screen.getByRole('alert')).getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  first.unmount();
  renderApp(<App />, '/apps/app1/import');
  await user.upload(await screen.findByLabelText('File'), file('Deliveries 2025.csv'));
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  FakeXhr.sent[3]!.answer(404, { error: { code: 'not_found', message: 'Not found' } });
  const gone = await screen.findByRole('alert');
  expect(gone).toHaveTextContent(APP_GONE);
  expect(within(gone).getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
});

test('while the app is seen as a role, a file chosen is not sent: the seeing-as words are said at once and again at Upload; once seeing stops, it goes', async () => {
  mockApi(base);
  seeAs.start({ appId: 'app1', appName: 'Hauling', roleId: 'role1', roleName: 'Hauler', userId: null, userName: null, people: [], by: owner.userId });
  try {
    renderApp(<App />, '/tables/t12/import');
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
    const first = await screen.findByRole('alert');
    expect(first).toHaveTextContent(ROLE_MESSAGES.seeingAs);
    expect(within(first).queryByRole('button', { name: 'Try again' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
    expect(screen.getByRole('alert')).toHaveTextContent(ROLE_MESSAGES.seeingAs);
    expect(FakeXhr.sent).toHaveLength(0);
    expect(screen.getByText('loads.csv, 2 KB')).toBeInTheDocument();
    act(() => seeAs.stop());
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    expect(FakeXhr.sent).toHaveLength(1);
    expect(FakeXhr.sent[0]!.headers).toEqual({});
  } finally {
    seeAs.stop();
  }
});

test('a new table from a file starts from the app: the same page, sent to the app, landing on the new table\'s fields', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/import');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'New table from a file' })).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Back to Build' })).toHaveAttribute('href', '/apps/app1/build');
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

test('an import that is no longer kept says so with a way back; the table page and the Build page each offer their way in', async () => {
  mockApi({ ...base, 'GET /api/imports/imp1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/tables/t12/records': { body: { items: [], nextCursor: null } }, 'GET /api/tables/t12/forms': { body: [] }, 'GET /api/tables/t12/reports': { body: [] },
    'GET /api/apps/app1/tables': { body: [loads] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
    'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  const gone = renderApp(<App />, '/imports/imp1');
  expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  gone.unmount();
  const table = renderApp(<App />, '/tables/t12');
  expect(await screen.findByRole('link', { name: 'Import records' })).toHaveAttribute('href', '/tables/t12/import');
  table.unmount();
  renderApp(<App />, '/apps/app1/build');
  expect(await screen.findByRole('link', { name: 'New table from a file' })).toHaveAttribute('href', '/apps/app1/import');
});

test('the app\'s page: a failed read of the apps is said with Try again, and an app the list does not hold is not there', async () => {
  const routes: Record<string, { status?: number; body?: unknown }> = { ...base, 'GET /api/apps': { status: 503, body: busy } };
  mockApi(routes);
  const first = renderApp(<App />, '/apps/app1/import');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent(busy.error.message);
  expect(screen.queryByLabelText('File')).toBeNull();
  routes['GET /api/apps'] = { body: [{ id: 'app1', name: 'Hauling' }] };
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const heading = await screen.findByRole('heading', { name: 'New table from a file' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  first.unmount();
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app2', name: 'Shop' }] } });
  renderApp(<App />, '/apps/app1/import');
  expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  expect(screen.queryByLabelText('File')).toBeNull();
});

test('a table that is not there is said so with the way back, and no file is asked for', async () => {
  mockApi({ ...base, 'GET /api/tables/t12': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/tables/t12/import');
  expect(await screen.findByText("This table doesn't exist or you don't have access to it.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/apps');
  expect(screen.queryByLabelText('File')).toBeNull();
});

test('an import that cannot be read for another reason says so with Try again, and is drawn once read', async () => {
  const routes: Record<string, { status?: number; body?: unknown }> = { ...base, 'GET /api/imports/imp1': { status: 503, body: busy } };
  mockApi(routes);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent(busy.error.message);
  expect(screen.queryByText(IMPORT_MESSAGES.gone)).toBeNull();
  routes['GET /api/imports/imp1'] = { body: loadsImport };
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const heading = await screen.findByRole('heading', { name: 'Match columns' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
});

test('the page\'s own refusals of a file are fresh alerts that put focus on the file control: nothing chosen, and a file it can tell is wrong', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup({ applyAccept: false });
  const input = await screen.findByLabelText('File');
  const upload = screen.getByRole('button', { name: 'Upload' });
  await user.click(upload);
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.noFile);
  expect(input).toHaveAccessibleDescription(IMPORT_MESSAGES.noFile);
  await vi.waitFor(() => expect(input).toHaveFocus());
  await user.click(upload);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.noFile);
  await user.upload(input, file('loads.xls'));
  expect(screen.getByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.kind);
  const kind = screen.getByRole('alert');
  await user.click(upload);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(kind));
  expect(screen.getByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.kind);
  await vi.waitFor(() => expect(input).toHaveFocus());
  expect(FakeXhr.sent).toHaveLength(0);
});

test('a file changed after it was chosen, so that its upload fails and it can no longer be read, is said so with the file control, not Try again', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  const input = await screen.findByLabelText('File');
  const chosen = file('loads 2025.xlsx');
  await user.upload(input, chosen);
  // Saved again since it was chosen: the browser can no longer read what it holds, and its upload fails as a lost connection.
  Object.defineProperty(chosen, 'slice', { value: () => ({ arrayBuffer: () => Promise.reject(new DOMException('changed', 'NotReadableError')) }) });
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  FakeXhr.sent[0]!.onerror!();
  const alert = await screen.findByRole('alert');
  await vi.waitFor(() => expect(alert).toHaveTextContent(FILE_CHANGED));
  expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(screen.queryByText(/^loads 2025\.xlsx, /)).not.toBeInTheDocument();
  await vi.waitFor(() => expect(input).toHaveFocus());
  // Pressed again, nothing is sent: the file must be chosen again.
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect(FakeXhr.sent).toHaveLength(1);
  expect(FILE_CHANGED).toBe('This file changed after you chose it. Choose it again.');
});
