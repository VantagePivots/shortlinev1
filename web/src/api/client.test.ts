import { API_TIMEOUT_MS, CUT_SHORT, api, download, onForbidden, onUnauthenticated } from './client';
import { seeAs } from '../roles/seeAs';

test('api throws ApiFailure with the server message', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'conflict', message: 'An app named "Shop" already exists' } }), { status: 409 });
  await expect(api('POST', '/api/apps', { name: 'Shop' })).rejects.toMatchObject({ code: 'conflict', message: 'An app named "Shop" already exists' });
});

test('api reports a lost connection in plain words', async () => {
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/me')).rejects.toMatchObject({ message: "Can't reach Shortline. Check your connection and try again." });
});

test('a 401 is unauthenticated with its status; a lost connection has status 0', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in to continue' } }), { status: 401 });
  await expect(api('GET', '/api/apps')).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/apps')).rejects.toMatchObject({ status: 0 });
});

test('a 401 outside /api/auth/ tells the listeners; a failed sign-in does not', async () => {
  const heard = vi.fn();
  const stop = onUnauthenticated(heard);
  const answer401 = () => fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'x' } }), { status: 401 });
  answer401();
  await api('POST', '/api/auth/login', {}).catch(() => undefined);
  expect(heard).not.toHaveBeenCalled();
  answer401();
  await api('GET', '/api/tables/t1').catch(() => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
  stop();
  answer401();
  await api('GET', '/api/tables/t1').catch(() => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
});

test('a 503 busy answer is a busy failure with its status and message', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }), { status: 503 });
  await expect(api('PATCH', '/api/tables/t1/records/r1', { version: 1, values: {} }))
    .rejects.toMatchObject({ code: 'busy', status: 503, message: 'Someone else is changing this app. Try again.' });
});

describe('download', () => {
  const sized = (size: number) => ({ 'X-File-Size': String(size), 'Content-Disposition': 'attachment; filename="loads.csv"' });
  /** A body that sends `first` and then fails, as a connection dropped part way through a file does. */
  const breaking = (first: string) => new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(first));
      controller.error(new TypeError('network error'));
    },
  });

  test('a file read to its end at the size its answer gave is handed back whole, under its name', async () => {
    fetchMock.mockResponseOnce('a,b\r\n', { headers: sized(5) });
    const file = await download('/api/reports/rp1/export?format=csv');
    expect([await file.blob.text(), file.name]).toEqual(['a,b\r\n', 'loads.csv']);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  test('a body that stops part way, or ends short of its size, or runs past it, is CUT_SHORT', async () => {
    fetchMock.mockResponseOnce(() => Promise.resolve(new Response(breaking('a,b'), { headers: sized(20) })));
    await expect(download('/api/reports/rp1/export?format=csv')).rejects.toMatchObject({ code: 'invalid', message: CUT_SHORT });
    fetchMock.mockResponseOnce('a,b', { headers: sized(20) });
    await expect(download('/api/reports/rp1/export?format=csv')).rejects.toMatchObject({ code: 'invalid', message: CUT_SHORT });
    fetchMock.mockResponseOnce('a,b,c,d', { headers: sized(3) });
    await expect(download('/api/reports/rp1/export?format=csv')).rejects.toMatchObject({ code: 'invalid', message: CUT_SHORT });
  });

  test('a success answer without a whole-number X-File-Size is not the file: no header, an empty one or another word is CUT_SHORT', async () => {
    const page = '<html><body>Sign in to the network</body></html>';
    fetchMock.mockResponseOnce(page, { headers: { 'Content-Type': 'text/html' } });
    await expect(download('/api/reports/rp1/export?format=csv')).rejects.toMatchObject({ code: 'invalid', message: CUT_SHORT });
    for (const size of ['', 'abc', '5.0', '-5']) {
      fetchMock.mockResponseOnce('a,b\r\n', { headers: { 'X-File-Size': size } });
      await expect(download('/api/reports/rp1/export?format=csv'), `X-File-Size: ${JSON.stringify(size)}`).rejects.toMatchObject({ code: 'invalid', message: CUT_SHORT });
    }
  });

  test('download sends the See-As header while seeing as a role, and never otherwise', async () => {
    const sentHeader = () => new Headers(fetchMock.mock.calls.at(-1)![1]?.headers).get('x-shortline-see-as');
    try {
      fetchMock.mockResponse('a,b\r\n', { headers: sized(5) });
      await download('/api/reports/rp1/export?format=csv');
      expect(sentHeader()).toBeNull();
      seeAs.start({ appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: 'u-dana', userName: 'Dana Reyes', people: [], by: 'u1' });
      await download('/api/reports/rp1/export?format=csv');
      expect(sentHeader()).toBe('app1/role1/u-dana');
      // The role is gone: any request answered so ends it, and the next one goes without the header.
      fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'conflict', message: 'The role or person you were seeing this app as is no longer there.' } }), { status: 409 });
      await expect(download('/api/reports/rp1/export?format=csv')).rejects.toMatchObject({ code: 'conflict' });
      expect(seeAs.current()).toBeNull();
      await download('/api/reports/rp1/export?format=csv');
      expect(sentHeader()).toBeNull();
    } finally {
      seeAs.stop();
    }
  });

  test('a fetch whose signal is aborted throws what it was aborted with, not a failure to show', async () => {
    const stop = new AbortController();
    fetchMock.mockResponseOnce(() => new Promise((resolve) => { stop.signal.addEventListener('abort', () => resolve('a,b')); }));
    const fetching = download('/api/reports/rp1/export?format=csv', stop.signal);
    stop.abort();
    await expect(fetching).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ signal: stop.signal });
  });

  test('a failure answer is thrown as api throws it, a session that ended telling its listeners; a lost connection says so', async () => {
    const heard = vi.fn();
    const stop = onUnauthenticated(heard);
    try {
      fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'busy', message: 'Too slow' } }), { status: 503 });
      await expect(download('/api/reports/rp1/export?format=xlsx')).rejects.toMatchObject({ code: 'busy', status: 503, message: 'Too slow' });
      fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in' } }), { status: 401 });
      await expect(download('/api/reports/rp1/export?format=xlsx')).rejects.toMatchObject({ code: 'unauthenticated' });
      expect(heard).toHaveBeenCalledTimes(1);
      fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
      await expect(download('/api/reports/rp1/export?format=xlsx')).rejects.toMatchObject({ status: 0, message: "Can't reach Shortline. Check your connection and try again." });
    } finally {
      stop();
    }
  });
});

test('a 403 is told to its listeners, and to none once they stop listening', async () => {
  let heard = 0;
  const stop = onForbidden(() => { heard += 1; });
  fetchMock.mockResponse(JSON.stringify({ error: { code: 'forbidden', message: 'No' } }), { status: 403 });
  await expect(api('POST', '/api/tables/t1/records', {})).rejects.toMatchObject({ code: 'forbidden', message: 'No' });
  expect(heard).toBe(1);
  stop();
  await expect(api('GET', '/api/tables/t1')).rejects.toMatchObject({ code: 'forbidden' });
  expect(heard).toBe(1);
});

test('a request that is never answered gives up after thirty seconds and answers as a lost connection does; one answered in time is left alone', async () => {
  vi.useFakeTimers();
  try {
    fetchMock.mockResponse((req) => new Promise((_resolve, reject) => { req.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
    let neverSettled = false;
    const never = api('DELETE', '/api/tables/t1').catch((e: unknown) => e).finally(() => { neverSettled = true; });
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS - 1);
    expect(neverSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await never).toMatchObject({ status: 0, message: "Can't reach Shortline. Check your connection and try again." });
    // A longer limit, where one is asked for.
    let longSettled = false;
    const long = api('POST', '/api/imports/i1/run', {}, { timeoutMs: 300_000 }).catch((e: unknown) => e).finally(() => { longSettled = true; });
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
    expect(longSettled).toBe(false);
    fetchMock.mockResponse(JSON.stringify({ ok: true }));
    expect(await api('GET', '/api/me')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(300_000 - API_TIMEOUT_MS - 1);
    expect(longSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await long).toMatchObject({ status: 0 });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('the time limit covers the body of an answer too; an answer that comes after it was given up changes nothing', async () => {
  vi.useFakeTimers();
  const heard = vi.fn();
  const stop = onUnauthenticated(heard);
  const refused = vi.fn();
  const stopRefused = onForbidden(refused);
  try {
    // Headers in time, a body that never ends.
    fetchMock.mockResponseOnce(() => Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start() {} }), { headers: { 'Content-Type': 'application/json' } })));
    const slowBody = api('GET', '/api/apps').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
    expect(await slowBody).toMatchObject({ status: 0, message: "Can't reach Shortline. Check your connection and try again." });
    // A server that answers 401 and 403 a minute late, whatever the signal says: no listener hears it.
    for (const status of [401, 403]) {
      let answer!: () => void;
      fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
        answer = () => resolve(new Response(JSON.stringify({ error: { code: status === 401 ? 'unauthenticated' : 'forbidden', message: 'late' } }), { status }));
      }));
      const late = api('GET', '/api/tables/t1').catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
      expect(await late).toMatchObject({ status: 0 });
      answer();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(heard).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stop();
    stopRefused();
    vi.useRealTimers();
  }
});
