import { ApiFailure, onUnauthenticated } from '../api/client';
import { seeAs } from '../roles/seeAs';
import { sendFile, UploadCancelled } from './transport';

/** Stands in for the browser's XMLHttpRequest: records what was sent and answers when the test says. */
class FakeXhr {
  static last: FakeXhr;
  upload: { onprogress: ((e: { loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  withCredentials = false;
  method = '';
  url = '';
  body: FormData | null = null;
  headers: Record<string, string> = {};
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  send(body: FormData) { this.body = body; FakeXhr.last = this; }
  abort() { this.onabort?.(); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = typeof body === 'string' ? body : JSON.stringify(body); this.onload?.(); }
}
const realXhr = globalThis.XMLHttpRequest;
beforeEach(() => { globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest; });
afterEach(() => { globalThis.XMLHttpRequest = realXhr; });

const PATH = '/api/tables/t1/fields/f_photos/files';
const photo = new File([new Uint8Array(3000)], 'ticket.jpg', { type: 'image/jpeg' });
const thumb = new Blob([new Uint8Array(100)], { type: 'image/jpeg' });
const saved = { id: 'file1', name: 'ticket.jpg', size: 3000, contentType: 'image/jpeg', hasThumb: true };
function start(withThumb: Blob | null = thumb) {
  const progress: [number, number][] = [];
  const stop = new AbortController();
  const sent = sendFile(PATH, photo, withThumb, { onProgress: (a, b) => progress.push([a, b]), signal: stop.signal });
  return { sent, progress, stop, xhr: FakeXhr.last };
}

test('a file is posted with its thumbnail after it, with the session cookie, and its progress is reported', async () => {
  const { sent, progress, xhr } = start();
  expect([xhr.method, xhr.url, xhr.withCredentials]).toEqual(['POST', PATH, true]);
  const parts = [...xhr.body!.entries()].map(([name, value]) => [name, (value as File).name, (value as File).size]);
  expect(parts).toEqual([['file', 'ticket.jpg', 3000], ['thumb', 'thumb.jpg', 100]]);
  xhr.upload.onprogress?.({ loaded: 1500, total: 3100 });
  xhr.upload.onprogress?.({ loaded: 3100, total: 3100 });
  expect(progress).toEqual([[1500, 3100], [3100, 3100]]);
  xhr.answer(201, saved);
  await expect(sent).resolves.toEqual(saved);
  expect([...start(null).xhr.body!.keys()]).toEqual(['file']);
});

test('a refusal is the failure the API client would give, with the server\'s message', async () => {
  const large = start();
  large.xhr.answer(413, { error: { code: 'invalid', message: 'That file is larger than 25 MB' } });
  await expect(large.sent).rejects.toMatchObject({ code: 'invalid', status: 413, message: 'That file is larger than 25 MB' });
  const busy = start();
  busy.xhr.answer(503, { error: { code: 'busy', message: 'Too many uploads at once. Try again in a moment.' } });
  await expect(busy.sent).rejects.toMatchObject({ code: 'busy', status: 503 });
  const proxy = start();
  proxy.xhr.answer(502, '<html>Bad gateway</html>');
  await expect(proxy.sent).rejects.toMatchObject({ status: 502, message: 'Something went wrong. Try again.' });
  await expect(proxy.sent).rejects.toBeInstanceOf(ApiFailure);
});

test('a lost connection has status 0; a session that ended tells the listeners; Cancel rejects as cancelled', async () => {
  const lost = start();
  lost.xhr.onerror?.();
  await expect(lost.sent).rejects.toMatchObject({ status: 0, message: "Can't reach Shortline. Check your connection and try again." });
  const heard = vi.fn();
  const stopListening = onUnauthenticated(heard);
  try {
    const ended = start();
    ended.xhr.answer(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
    await expect(ended.sent).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
    expect(heard).toHaveBeenCalledTimes(1);
  } finally {
    stopListening();
  }
  const cancelled = start();
  cancelled.stop.abort();
  await expect(cancelled.sent).rejects.toBeInstanceOf(UploadCancelled);
});

test('an answer the server did not explain, and a progress with no total, are handled without throwing', async () => {
  const garbled = start();
  garbled.xhr.answer(201, '<html>not json</html>');
  await expect(garbled.sent).rejects.toMatchObject({ status: 201, message: 'Something went wrong. Try again.' });
  const unknown = start();
  unknown.xhr.upload.onprogress?.({ loaded: 50, total: 0 });
  expect(unknown.progress).toEqual([[50, 3100]]);
  unknown.xhr.answer(201, saved);
  await unknown.sent;
});

test('once an upload has ended, aborting its signal touches nothing', async () => {
  const { sent, stop, xhr } = start();
  const abort = vi.spyOn(xhr, 'abort');
  xhr.answer(201, saved);
  await sent;
  stop.abort();
  expect(abort).not.toHaveBeenCalled();
  const early = new AbortController();
  early.abort();
  await expect(sendFile(PATH, photo, null, { onProgress: () => undefined, signal: early.signal })).rejects.toBeInstanceOf(UploadCancelled);
});

test('an upload carries the See-As header while the tab sees the app as a role, and a gone role ends it as any request does', async () => {
  try {
    const plain = start();
    expect(plain.xhr.headers).toEqual({});
    plain.xhr.answer(201, saved);
    await plain.sent;
    seeAs.start({ appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: null, userName: null, people: [], by: 'u1' });
    const seen = start();
    expect(seen.xhr.headers).toEqual({ 'x-shortline-see-as': 'app1/role1' });
    seen.xhr.answer(409, { error: { code: 'conflict', message: 'The role or person you were seeing this app as is no longer there.' } });
    await expect(seen.sent).rejects.toMatchObject({ code: 'conflict' });
    expect(seeAs.current()).toBeNull();
  } finally {
    seeAs.stop();
  }
});
