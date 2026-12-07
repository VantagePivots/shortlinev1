import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FILE_UNREADABLE, fileKind } from '@shortline/shared/files';
import type { Authorize } from '../src/access/authorize.js';
import { addAdmin } from '../src/apps/service.js';
import { contentDisposition, contentSecurityPolicy } from '../src/files/routes.js';
import type { FileStore } from '../src/files/store.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { columnName, fileKey, qualified, quoteIdent, thumbKey } from '../src/tenant/names.js';
import { bytesOf, jpeg, pdf, storedFile, type StoredOptions } from './files.js';
import { trackHarnesses, type HarnessOptions } from './harness.js';
import { buildHauling } from './hauling.js';
import { byTable, hide } from './shop.js';

// The routes decide through `authorize`; a test may put rules of its own in its place for a while.
const rules = vi.hoisted(() => ({ current: null as Authorize | null }));
vi.mock('../src/access/authorize.js', async (original) => {
  const real = await original<typeof import('../src/access/authorize.js')>();
  const authorize: Authorize = (...args) => (rules.current ?? real.authorize)(...args);
  return { ...real, authorize };
});
afterEach(() => {
  rules.current = null;
});

const makeHarness = trackHarnesses();
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

async function setup(opts: HarnessOptions = {}) {
  const s = await buildHauling(() => makeHarness(opts));
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const load = await s.store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.ticket]: 'T-100' });
  /** A file in Photos, attached to `load`; with `pending`, not attached to anything yet. */
  const put = (o: Partial<StoredOptions> & { pending?: boolean } = {}) => {
    const { pending, ...rest } = o;
    return storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: s.ctx.userId,
      ...(pending ? {} : { recordId: load.id }), ...rest });
  };
  const get = (cookie: string, path: string, headers: Record<string, string> = {}) =>
    s.h.app.inject({ method: 'GET', url: path, headers: { cookie, ...headers } });
  return { s, photos, load, put, get };
}
/** The named headers of an answer, as text. */
const headersOf = (res: { headers: Record<string, unknown> }, names: string[]) =>
  Object.fromEntries(names.map((name) => [name, res.headers[name] === undefined ? undefined : String(res.headers[name])]));
const SAFE = ['x-content-type-options', 'content-security-policy', 'cache-control', 'cross-origin-resource-policy'];
const SAFE_VALUES = {
  'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
  'cache-control': 'private, max-age=3600', 'cross-origin-resource-policy': 'same-origin',
};
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A store whose `get` streams are kept, so a test can see what became of them; `wrap` may replace a stream. */
function watchedStore(wrap: (key: string, stream: Readable) => Readable = (_key, stream) => stream) {
  const opened: Readable[] = [];
  const watch = (store: FileStore): FileStore => ({
    put: (key, bytes, max) => store.put(key, bytes, max),
    get: async (key) => {
      const got = await store.get(key);
      const stream = wrap(key, got.stream);
      opened.push(stream);
      return { stream, size: got.size };
    },
    delete: (key) => store.delete(key),
    exists: (key) => store.exists(key),
  });
  return { opened, watch };
}

/** Serves the harness's app on a real socket. */
async function listening(app: Awaited<ReturnType<typeof setup>>['s']['h']['app']): Promise<number> {
  await app.listen({ port: 0, host: '127.0.0.1' });
  return (app.server.address() as AddressInfo).port;
}

test('a file is served with headers that keep it from running in the page, and its thumbnail beside it', async () => {
  const { s, put, get } = await setup();
  const bytes = jpeg(5000);
  const thumb = jpeg(700);
  const id = await put({ name: 'Ticket №7 "north".jpg', bytes, thumb });
  const sha = sha256(bytes);
  const res = await get(s.cookie, `/api/files/${id}`);
  expect(res.statusCode).toBe(200);
  expect(Buffer.compare(res.rawPayload, Buffer.from(bytes))).toBe(0);
  expect(headersOf(res, ['content-type', 'content-length', 'etag', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'image/jpeg', 'content-length': '5000', etag: `"${sha}"`,
    'content-disposition': `inline; filename="Ticket _7 _north_.jpg"; filename*=UTF-8''Ticket%20%E2%84%967%20%22north%22.jpg`,
    ...SAFE_VALUES });
  const small = await get(s.cookie, `/api/files/${id}/thumb`);
  expect(small.statusCode).toBe(200);
  expect(Buffer.compare(small.rawPayload, Buffer.from(thumb))).toBe(0);
  expect(headersOf(small, ['content-type', 'etag', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'image/jpeg', etag: `"${sha}-thumb"`, 'content-disposition': 'inline', ...SAFE_VALUES });
  // Asked again with what it already has, the browser is told nothing changed.
  const again = await get(s.cookie, `/api/files/${id}`, { 'if-none-match': `"${sha}"` });
  expect([again.statusCode, again.body, headersOf(again, ['etag', 'content-disposition', 'content-type', ...SAFE])]).toEqual([304, '', {
    etag: `"${sha}"`, 'content-disposition': res.headers['content-disposition'], 'content-type': 'image/jpeg', ...SAFE_VALUES }]);
  expect((await get(s.cookie, `/api/files/${id}`, { 'if-none-match': '"something-else"' })).statusCode).toBe(200);
  expect((await get(s.cookie, `/api/files/${id}/thumb`, { 'if-none-match': `"${sha}-thumb"` })).statusCode).toBe(304);
  // The file's tag is not the thumbnail's, nor the other way round.
  expect((await get(s.cookie, `/api/files/${id}/thumb`, { 'if-none-match': `"${sha}"` })).statusCode).toBe(200);
  expect((await get(s.cookie, `/api/files/${id}`, { 'if-none-match': `"${sha}-thumb"` })).statusCode).toBe(200);
  // A list of tags, a weak tag (If-None-Match compares weakly) and `*` all match.
  for (const header of [`"x", "${sha}"`, `W/"${sha}"`, '*']) {
    expect([header, (await get(s.cookie, `/api/files/${id}`, { 'if-none-match': header })).statusCode]).toEqual([header, 304]);
  }
});

test('pictures and PDFs open in the browser; every other kind, and whatever is stored as it, is a download', async () => {
  expect(contentDisposition(fileKind('pdf'), 'ticket.pdf')).toBe(`inline; filename="ticket.pdf"; filename*=UTF-8''ticket.pdf`);
  expect(contentDisposition(fileKind('heic'), 'IMG_0042.HEIC')).toBe(`inline; filename="IMG_0042.HEIC"; filename*=UTF-8''IMG_0042.HEIC`);
  for (const id of ['text', 'csv', 'docx', 'xlsx'] as const) {
    expect(contentDisposition(fileKind(id), 'load sheet.x')).toBe(`attachment; filename="load sheet.x"; filename*=UTF-8''load%20sheet.x`);
  }
  expect(contentDisposition(null, `it's (1)*.bin`)).toBe(`attachment; filename="it_s _1__.bin"; filename*=UTF-8''it%27s%20%281%29%2A.bin`);
  // A PDF viewer draws nothing in a sandboxed document; every other kind, and no kind, is sandboxed.
  expect(contentSecurityPolicy(fileKind('pdf'))).toBe("default-src 'none'");
  for (const id of ['jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'text', 'csv', 'docx', 'xlsx'] as const) {
    expect([id, contentSecurityPolicy(fileKind(id))]).toEqual([id, "sandbox; default-src 'none'; style-src 'unsafe-inline'"]);
  }
  expect(contentSecurityPolicy(null)).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
  const { s, put, get } = await setup();
  const page = bytesOf('<!doctype html><script>alert(1)</script>', 300);
  const asText = await get(s.cookie, `/api/files/${await put({ name: 'page.txt', bytes: page, contentType: 'text/plain; charset=utf-8' })}`);
  expect(headersOf(asText, ['content-type', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="page.txt"; filename*=UTF-8''page.txt`,
    ...SAFE_VALUES });
  const asHtml = await get(s.cookie, `/api/files/${await put({ name: 'page.html', bytes: page, contentType: 'text/html' })}`);
  expect(headersOf(asHtml, ['content-type', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'text/html', 'content-disposition': `attachment; filename="page.html"; filename*=UTF-8''page.html`, ...SAFE_VALUES });
  const pdfId = await put({ name: 'ticket.pdf', bytes: pdf(), contentType: 'application/pdf', thumb: jpeg(400) });
  const asPdf = await get(s.cookie, `/api/files/${pdfId}`);
  expect(headersOf(asPdf, ['content-type', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'application/pdf', 'content-disposition': `inline; filename="ticket.pdf"; filename*=UTF-8''ticket.pdf`,
    ...SAFE_VALUES, 'content-security-policy': "default-src 'none'" });
  // A PDF's thumbnail is a JPEG, and sandboxed as one.
  expect(headersOf(await get(s.cookie, `/api/files/${pdfId}/thumb`), ['content-type', ...SAFE])).toEqual({
    'content-type': 'image/jpeg', ...SAFE_VALUES });
});

test('a name anyone could have chosen reaches the header whole in its encoded form, and as plain letters in its fallback', async () => {
  const long = `${'Ä'.repeat(100)}${'x'.repeat(96)}.pdf`;
  const names = ['a"b\\c;d.pdf', 'line\r\nSet-Cookie: x=1.pdf', '100% done %22.pdf', 'Wägeschein 12.pdf', 'Load 🚜 north.pdf', long,
    'lone \uD800 half.pdf'];
  const { s, put, get } = await setup();
  for (const name of names) {
    const header = contentDisposition(fileKind('pdf'), name);
    const res = await get(s.cookie, `/api/files/${await put({ name, bytes: pdf(), contentType: 'application/pdf' })}`);
    expect([name, res.statusCode, res.headers['content-disposition']]).toEqual([name, 200, header]);
    const parts = /^inline; filename="([^"]*)"; filename\*=UTF-8''(.*)$/.exec(header);
    expect([name, parts !== null]).toEqual([name, true]);
    const [, fallback, encoded] = parts!;
    expect([name, /^[A-Za-z0-9._\- ]+$/.test(fallback!)]).toEqual([name, true]);
    // RFC 5987: only attr-chars are left as they are.
    expect([name, /^(?:[A-Za-z0-9!#$&+\-.^_`|~]|%[0-9A-F]{2})+$/.test(encoded!)]).toEqual([name, true]);
    expect([name, decodeURIComponent(encoded!)]).toEqual([name, name.replace('\uD800', '�')]);
    expect([name, Array.from(fallback!).length]).toEqual([name, Array.from(name).length]);
  }
  // Over a real socket the header arrives as it was built.
  const port = await listening(s.h.app);
  const id = await put({ name: names[0]!, bytes: pdf(), contentType: 'application/pdf' });
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    request({ port, host: '127.0.0.1', path: `/api/files/${id}`, headers: { cookie: s.cookie } }, resolve).on('error', reject).end();
  });
  res.resume();
  expect([res.statusCode, res.headers['content-disposition']]).toEqual([200, contentDisposition(fileKind('pdf'), names[0]!)]);
});

test('files of another account, another person\'s pending files and ids that name nothing are the same 404', async () => {
  const { s, photos, put, get } = await setup();
  const attached = await put({ thumb: jpeg(500) });
  const member = await s.h.invitedMember(s.cookie, 'mechanic@example.com');
  await addAdmin(s.h.pool, s.ctx.appId, member.userId);
  const theirPending = await put({ pending: true, uploadedBy: member.userId, thumb: jpeg(500) });
  const myPending = await put({ pending: true, thumb: jpeg(500) });
  const stranger = (await s.h.signUpVerified()).cookie;
  const onlyT200 = byTable({ [s.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(s.f.ticket))} = ?`, params: ['T-200'] } } });
  const tries: [string, string, string, Authorize?][] = [
    ['another account, an attached file', stranger, attached],
    ['another account, a pending file', stranger, myPending],
    ["another person's pending file", s.cookie, theirPending],
    ['a pending file, read by a colleague of its uploader', member.cookie, myPending],
    ['an id that names nothing', s.cookie, '00000000-0000-4000-8000-000000000000'],
    ['text that is not an id', s.cookie, 'ticket.jpg'],
    ['a path', s.cookie, '..%2F..%2Fetc%2Fpasswd'],
    ['a file in a field hidden from the reader', s.cookie, attached, byTable({ [s.loads.id]: hide([photos]) })],
    ["a file on a record the reader's filter leaves out", s.cookie, attached, onlyT200],
  ];
  /** What an answer shows besides its body: every header but the date. */
  const shape = (res: { headers: Record<string, unknown> }) =>
    Object.fromEntries(Object.entries(res.headers).filter(([name]) => name !== 'date').map(([k, v]) => [k, String(v)]));
  let first: Record<string, string> | undefined;
  for (const [what, cookie, id, rule] of tries) {
    for (const tail of ['', '/thumb']) {
      rules.current = rule ?? null;
      const res = await get(cookie, `/api/files/${id}${tail}`);
      rules.current = null;
      expect([what, tail, res.statusCode, res.json()]).toEqual([what, tail, 404, NOT_FOUND]);
      first ??= shape(res);
      expect([what, tail, shape(res)]).toEqual([what, tail, first]);
    }
  }
  // Those who may: the uploader reads a pending file of their own, and a colleague reads an attached one.
  expect((await get(s.cookie, `/api/files/${myPending}`)).statusCode).toBe(200);
  expect((await get(member.cookie, `/api/files/${theirPending}/thumb`)).statusCode).toBe(200);
  expect((await get(member.cookie, `/api/files/${attached}`)).statusCode).toBe(200);
  const signedOut = await get('', `/api/files/${attached}`);
  expect([signedOut.statusCode, signedOut.json().error.code]).toEqual([401, 'unauthenticated']);
  // A member of the account without the file's app is answered as the table's own routes answer them.
  const outsider = await s.h.invitedMember(s.cookie, 'bookkeeper@example.com');
  const table = await get(outsider.cookie, `/api/tables/${s.loads.id}`);
  expect(table.statusCode).toBe(404);
  for (const tail of ['', '/thumb']) {
    const res = await get(outsider.cookie, `/api/files/${attached}${tail}`);
    expect([res.statusCode, res.json()]).toEqual([table.statusCode, table.json()]);
  }
});

test('a file whose record is gone is the same 404', async () => {
  const { s, put, get, load } = await setup();
  const deleted = await put();
  await s.store.delete(s.ctx, s.loads, load.id);
  expect((await get(s.cookie, `/api/files/${deleted}`)).json()).toEqual(NOT_FOUND);
  // A row left pointing at a record that is no longer there.
  const other = await s.store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  const dangling = await put({ recordId: other.id, thumb: jpeg(300) });
  await s.h.pool.query(`delete from ${qualified(s.ctx.accountId, s.loads.id)} where id = $1`, [other.id]);
  for (const tail of ['', '/thumb']) {
    const res = await get(s.cookie, `/api/files/${dangling}${tail}`);
    expect([res.statusCode, res.json()]).toEqual([404, NOT_FOUND]);
  }
});

test('a file with no thumbnail has none to serve, and a file whose bytes are gone is not found rather than a fault', async () => {
  const { s, put, get } = await setup();
  const errors = vi.spyOn(s.h.app.log, 'error');
  const plain = await put();
  const none = await get(s.cookie, `/api/files/${plain}/thumb`);
  expect([none.statusCode, none.json()]).toEqual([404, NOT_FOUND]);
  expect(errors).not.toHaveBeenCalled();
  await rm(join(s.h.filesDir, fileKey(s.ctx.accountId, plain)));
  const gone = await get(s.cookie, `/api/files/${plain}`);
  expect([gone.statusCode, gone.json()]).toEqual([404, NOT_FOUND]);
  expect(errors.mock.calls).toEqual([[{ fileId: plain, reason: 'no blob' }, 'file blob missing']]);
  // A thumbnail recorded but not stored is the same.
  const noThumb = await put({ thumb: jpeg(300) });
  await rm(join(s.h.filesDir, `${fileKey(s.ctx.accountId, noThumb)}.thumb`));
  const thumbGone = await get(s.cookie, `/api/files/${noThumb}/thumb`);
  expect([thumbGone.statusCode, thumbGone.json()]).toEqual([404, NOT_FOUND]);
  expect(errors.mock.calls[1]).toEqual([{ fileId: noThumb, reason: 'no blob' }, 'file blob missing']);
});

test('finding the file cut off at the time limit answers busy', async () => {
  const { s, put, get } = await setup();
  const id = await put();
  const pool = s.h.pool;
  const query = pool.query;
  const seen: string[] = [];
  pool.query = function (this: typeof pool, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (/select table_id from core\.files/.test(text)) {
      seen.push(text);
      return Promise.reject(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query;
  try {
    const res = await get(s.cookie, `/api/files/${id}`);
    expect([res.statusCode, res.json().error.code]).toEqual([503, 'busy']);
    expect(seen).toHaveLength(1);
  } finally {
    pool.query = query;
  }
  expect((await get(s.cookie, `/api/files/${id}`)).statusCode).toBe(200);
});

test('a HEAD request is answered with the headers only, and the file it opened is closed', async () => {
  const { opened, watch } = watchedStore();
  const { s, put } = await setup({ files: watch });
  const bytes = jpeg(5000);
  const id = await put({ bytes, thumb: jpeg(300) });
  const res = await s.h.app.inject({ method: 'HEAD', url: `/api/files/${id}`, headers: { cookie: s.cookie } });
  expect([res.statusCode, res.body]).toEqual([200, '']);
  expect(headersOf(res, ['content-type', 'content-length', 'etag', ...SAFE])).toEqual({
    'content-type': 'image/jpeg', 'content-length': '5000', etag: `"${sha256(bytes)}"`, ...SAFE_VALUES });
  const thumb = await s.h.app.inject({ method: 'HEAD', url: `/api/files/${id}/thumb`, headers: { cookie: s.cookie } });
  expect([thumb.statusCode, thumb.body, thumb.headers['content-type']]).toEqual([200, '', 'image/jpeg']);
  expect(opened).toHaveLength(2);
  await vi.waitFor(() => expect(opened.map((stream) => stream.destroyed)).toEqual([true, true]));
  // Nothing was read from either.
  expect(opened.map((stream) => stream.readableDidRead)).toEqual([false, false]);
  const other = await s.h.app.inject({ method: 'HEAD', url: `/api/files/${id}x`, headers: { cookie: s.cookie } });
  expect(other.statusCode).toBe(404);
});

test('a Range header is ignored: the whole file is sent', async () => {
  const { s, put, get } = await setup();
  const bytes = jpeg(5000);
  const id = await put({ bytes });
  const res = await get(s.cookie, `/api/files/${id}`, { range: 'bytes=0-99' });
  expect([res.statusCode, res.headers['content-length'], res.headers['content-range'], res.headers['accept-ranges']])
    .toEqual([200, '5000', undefined, undefined]);
  expect(Buffer.compare(res.rawPayload, Buffer.from(bytes))).toBe(0);
});

test('another site can neither read a file through a request of its own nor embed it, and no shared cache keeps it', async () => {
  const { s, put, get } = await setup();
  const id = await put({ thumb: jpeg(300) });
  for (const tail of ['', '/thumb']) {
    const res = await get(s.cookie, `/api/files/${id}${tail}`, { origin: 'https://elsewhere.example' });
    expect(res.statusCode).toBe(200);
    expect(headersOf(res, ['access-control-allow-origin', 'access-control-allow-credentials', 'cross-origin-resource-policy',
      'cache-control'])).toEqual({ 'access-control-allow-origin': undefined, 'access-control-allow-credentials': undefined,
      'cross-origin-resource-policy': 'same-origin', 'cache-control': 'private, max-age=3600' });
    const preflight = await s.h.app.inject({ method: 'OPTIONS', url: `/api/files/${id}${tail}`,
      headers: { origin: 'https://elsewhere.example', 'access-control-request-method': 'GET' } });
    expect([preflight.statusCode, preflight.headers['access-control-allow-origin']]).toEqual([404, undefined]);
  }
});

test('a file is streamed: a reader that goes away part way closes the file it was reading', async () => {
  const { opened, watch } = watchedStore();
  const { s, put } = await setup({ files: watch });
  // Far more than the socket's buffers can hold, so the answer is still being written when the reader goes.
  const size = 32 * 1024 * 1024;
  const id = await put({ bytes: jpeg(size) });
  const port = await listening(s.h.app);
  const received = await new Promise<number>((resolve, reject) => {
    const req = request({ port, host: '127.0.0.1', path: `/api/files/${id}`, headers: { cookie: s.cookie } }, (res) => {
      res.once('data', (chunk: Buffer) => {
        req.destroy();
        resolve(chunk.length);
      });
    });
    req.on('error', (err) => {
      if (!req.destroyed) reject(err);
    });
    req.end();
  });
  expect(received).toBeGreaterThan(0);
  expect(opened).toHaveLength(1);
  const stream = opened[0]!;
  await vi.waitFor(() => expect([stream.destroyed, stream.closed]).toEqual([true, true]), { timeout: 5000 });
  expect(stream.readableEnded).toBe(false);
});

/** Our own listeners a stream can hold while a file is served. */
const listenersOn = (stream: Readable) =>
  Object.fromEntries(['readable', 'data', 'end', 'error', 'close'].map((event) => [event, stream.listenerCount(event)]));

test('a read that gives nothing is not waited on once the reader has gone: the stream is destroyed and let go', async () => {
  // The stored file is opened and put away; in its place, a stream that never gives a byte (a stalled mount).
  const { opened, watch } = watchedStore((_key, stream) => {
    stream.destroy();
    return new Readable({ read() {} });
  });
  const { s, put } = await setup({ files: watch });
  const errors = vi.spyOn(s.h.app.log, 'error');
  const id = await put({ bytes: jpeg(5000) });
  const port = await listening(s.h.app);
  let answered = false;
  const req = request({ port, host: '127.0.0.1', path: `/api/files/${id}`, headers: { cookie: s.cookie } }, () => {
    answered = true;
  });
  req.on('error', () => undefined);
  req.end();
  await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 5000 });
  const stalled = opened[0]!;
  await vi.waitFor(() => expect(stalled.listenerCount('readable')).toBe(1));
  req.destroy();
  await vi.waitFor(() => expect([stalled.destroyed, stalled.closed]).toEqual([true, true]), { timeout: 5000 });
  expect(listenersOn(stalled)).toEqual({ readable: 0, data: 0, end: 0, error: 0, close: 0 });
  expect([answered, errors.mock.calls]).toEqual([false, []]);
  // The server goes on answering.
  expect((await s.h.app.inject({ method: 'GET', url: `/api/files/${id}/x`, headers: { cookie: s.cookie } })).statusCode).toBe(404);
});

test('a read error that comes right behind the first bytes is caught, logged once, and answered', async () => {
  const uncaught: unknown[] = [];
  const guard = (err: unknown) => uncaught.push(err);
  process.once('uncaughtException', guard);
  try {
    // One chunk, then an error on the very next tick: before the answer has begun to be written.
    const { watch } = watchedStore((_key, stream) => {
      stream.destroy();
      return new Readable({
        read() {
          this.push(Buffer.alloc(1000, 0x41));
          process.nextTick(() => this.destroy(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })));
        },
      });
    });
    const { s, put } = await setup({ files: watch });
    const errors = vi.spyOn(s.h.app.log, 'error');
    const id = await put({ bytes: jpeg(5000) });
    const port = await listening(s.h.app);
    const outcome = await new Promise<{ status: number | undefined; body: string; etag: unknown }>((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', path: `/api/files/${id}`, headers: { cookie: s.cookie } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('error', () => undefined);
        res.on('close', () => resolve({ status: res.statusCode, body, etag: res.headers.etag }));
      });
      req.on('error', reject);
      req.end();
    });
    expect([outcome.status, JSON.parse(outcome.body), outcome.etag]).toEqual([503, UNREADABLE, undefined]);
    expect(errors.mock.calls).toEqual([[{ fileId: id, reason: 'EIO: i/o error, read', code: 'EIO' }, 'file not read']]);
    expect(uncaught).toEqual([]);
  } finally {
    process.off('uncaughtException', guard);
  }
});

test('a file that cannot be read further after its answer began ends the answer, once, and is logged', async () => {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let source: Readable | undefined;
  // The first read gives 1000 bytes, then a read error once the test lets it come; later reads are whole.
  const { opened, watch } = watchedStore((_key, stream) => {
    if (source) return stream;
    source = stream;
    let sent = false;
    return new Readable({
      read() {
        if (sent) return;
        sent = true;
        this.push(Buffer.alloc(1000, 0x41));
        void held.then(() => this.destroy(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })));
      },
      destroy(err, done) {
        stream.destroy();
        done(err);
      },
    });
  });
  const { s, put } = await setup({ files: watch });
  const errors = vi.spyOn(s.h.app.log, 'error');
  const id = await put({ bytes: jpeg(5000) });
  const port = await listening(s.h.app);
  const outcome = await new Promise<{ status: number | undefined; bytes: number; complete: boolean }>((resolve) => {
    const req = request({ port, host: '127.0.0.1', path: `/api/files/${id}`, headers: { cookie: s.cookie } }, (res) => {
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        release();
      });
      res.on('error', () => undefined);
      res.on('close', () => resolve({ status: res.statusCode, bytes, complete: res.complete }));
    });
    req.on('error', () => undefined);
    req.end();
  });
  expect(outcome).toEqual({ status: 200, bytes: 1000, complete: false });
  await vi.waitFor(() => expect(source?.destroyed).toBe(true));
  expect(errors.mock.calls).toEqual([[{ fileId: id, reason: 'EIO: i/o error, read', code: 'EIO' }, 'file not read']]);
  // The server goes on answering.
  const next = await s.h.app.inject({ method: 'GET', url: `/api/files/${id}`, headers: { cookie: s.cookie } });
  expect([next.statusCode, next.rawPayload.length, opened.length]).toEqual([200, 5000, 2]);
  expect(errors).toHaveBeenCalledTimes(1);
});

/** An answer that carries none of a file's own headers. */
const NO_FILE_HEADERS = { etag: undefined, 'content-disposition': undefined, 'cache-control': undefined, 'content-security-policy': undefined,
  'cross-origin-resource-policy': undefined, 'content-type': 'application/json; charset=utf-8' };
const FILE_HEADER_NAMES = Object.keys(NO_FILE_HEADERS);
const UNREADABLE = { error: { code: 'busy', message: FILE_UNREADABLE } };

test('a file that cannot be read before its first byte answers plainly, with none of its headers, and is logged', async () => {
  // Each opened stream fails on its first read; with `refuse`, the store cannot even open it.
  let refuse = false;
  const { opened, watch } = watchedStore((_key, stream) => {
    stream.destroy();
    return new Readable({
      read() {
        this.destroy(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }));
      },
    });
  });
  const refusing = (store: FileStore): FileStore => {
    const watched = watch(store);
    return { ...watched, get: async (key) => {
      if (refuse) throw new Error('the disk went away');
      return watched.get(key);
    } };
  };
  const { s, put, get } = await setup({ files: refusing });
  const errors = vi.spyOn(s.h.app.log, 'error');
  const id = await put({ name: 'secret plan.jpg', bytes: jpeg(5000), thumb: jpeg(300) });
  for (const tail of ['', '/thumb']) {
    const res = await get(s.cookie, `/api/files/${id}${tail}`);
    expect([tail, res.statusCode, res.json(), headersOf(res, FILE_HEADER_NAMES)]).toEqual([tail, 503, UNREADABLE, NO_FILE_HEADERS]);
  }
  expect(errors.mock.calls).toEqual([
    [{ fileId: id, reason: 'EIO: i/o error, read', code: 'EIO' }, 'file not read'],
    [{ fileId: id, reason: 'EIO: i/o error, read', code: 'EIO' }, 'file not read']]);
  expect(opened.map((stream) => stream.destroyed)).toEqual([true, true]);
  refuse = true;
  for (const tail of ['', '/thumb']) {
    const res = await get(s.cookie, `/api/files/${id}${tail}`);
    expect([tail, res.statusCode, res.json(), headersOf(res, FILE_HEADER_NAMES)]).toEqual([tail, 503, UNREADABLE, NO_FILE_HEADERS]);
  }
  expect(errors.mock.calls.slice(2)).toEqual([
    [{ fileId: id, reason: 'the disk went away' }, 'file not read'], [{ fileId: id, reason: 'the disk went away' }, 'file not read']]);
});

test('a stored file with no bytes at all is answered empty: its end settles the wait for a first read', async () => {
  // No file is recorded empty, but a thumbnail's bytes are not checked against anything: an empty one is served empty.
  const { s, put, get } = await setup();
  const id = await put({ thumb: jpeg(300) });
  await writeFile(join(s.h.filesDir, thumbKey(s.ctx.accountId, id)), Buffer.alloc(0));
  const res = await get(s.cookie, `/api/files/${id}/thumb`);
  expect([res.statusCode, res.body, res.headers['content-length'], res.headers['content-type']]).toEqual([200, '', '0', 'image/jpeg']);
});

test('a blob that is not what was recorded is not served: too short, too long, or not a file at all', async () => {
  const { s, put, get } = await setup();
  const errors = vi.spyOn(s.h.app.log, 'error');
  const blob = (id: string) => join(s.h.filesDir, fileKey(s.ctx.accountId, id));
  const short = await put({ bytes: jpeg(5000) });
  await writeFile(blob(short), Buffer.from(jpeg(100)));
  const long = await put({ bytes: jpeg(5000) });
  await writeFile(blob(long), Buffer.from(jpeg(9000)));
  const folder = await put({ bytes: jpeg(5000) });
  await rm(blob(folder));
  await mkdir(blob(folder));
  for (const id of [short, long, folder]) {
    const res = await get(s.cookie, `/api/files/${id}`);
    expect([res.statusCode, res.json(), headersOf(res, FILE_HEADER_NAMES)]).toEqual([404, NOT_FOUND, NO_FILE_HEADERS]);
  }
  expect(errors.mock.calls).toEqual([
    [{ fileId: short, reason: 'size differs' }, 'file blob damaged'],
    [{ fileId: long, reason: 'size differs' }, 'file blob damaged'],
    [{ fileId: folder, reason: 'no blob' }, 'file blob missing']]);
});

test('a file is read only by those who may see its field and its record', async () => {
  const { s, photos, load, put } = await setup();
  const id = await put();
  const other = await s.store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.ticket]: 'T-200' });
  const elsewhere = await put({ recordId: other.id });
  expect((await s.store.readableFile(s.ctx, s.loads, id)).recordId).toBe(load.id);
  const fieldHidden = new RecordStore(s.h.pool, byTable({ [s.loads.id]: hide([photos]) }));
  await expect(fieldHidden.readableFile(s.ctx, s.loads, id)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  const onlyT200 = new RecordStore(s.h.pool,
    byTable({ [s.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(s.f.ticket))} = ?`, params: ['T-200'] } } }));
  await expect(onlyT200.readableFile(s.ctx, s.loads, id)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  expect((await onlyT200.readableFile(s.ctx, s.loads, elsewhere)).id).toBe(elsewhere);
  const denied = new RecordStore(s.h.pool, byTable({ [s.loads.id]: { allowed: false } }));
  await expect(denied.readableFile(s.ctx, s.loads, id)).rejects.toMatchObject({ code: 'forbidden' });
  // A file read through the wrong table is not found.
  await expect(s.store.readableFile(s.ctx, s.units, id)).rejects.toMatchObject({ code: 'not_found' });
});
