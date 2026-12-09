import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable, Transform } from 'node:stream';
import pg from 'pg';
import { FILE_LIMITS, STORAGE_FULL_TRIAL, TRIAL_FILE_QUOTA_BYTES } from '@shortline/shared/files';
import type { FilesLog } from '../src/files/meta.js';
import type { FileStore } from '../src/files/store.js';
import { fileQuotaOf } from '../src/files/quota.js';
import { sweepOnce } from '../src/files/sweeper.js';
import { addField } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, bytesOf, fileIds, gate, jpeg, pdf, queuedIds, storedFile, streamedUpload, upload, type UploadFile } from './files.js';
import { trackHarnesses, type HarnessOptions } from './harness.js';
import { buildHauling } from './hauling.js';

const makeHarness = trackHarnesses();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };
const UNREADABLE = { error: { code: 'invalid', message: 'That request could not be read' } };
const refusal = (message: string, code = 'invalid') => ({ error: { code, message } });
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(opts: HarnessOptions = {}) {
  const s = await buildHauling(() => makeHarness(opts));
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const url = `/api/tables/${s.loads.id}/fields/${ticket}/files`;
  const send = (file: UploadFile, thumb?: Uint8Array) => upload(s.h, s.cookie, s.loads.id, ticket, file, thumb);
  /** Sends a generated upload; resolves with the answer. */
  const stream = (up: ReturnType<typeof streamedUpload>, signal?: AbortSignal) =>
    s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, ...up.headers }, payload: up.payload, ...(signal ? { signal } : {}) });
  /** Sends a body made by hand. */
  const raw = (payload: Buffer | Readable, boundary = BOUNDARY) =>
    s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  /** Nothing of an upload is left: no row, no blob (an unfinished write included) and no claim. */
  const nothingLeft = async () => expect([await fileIds(s.h), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  /** The person may start an upload: a body with no file in it gets past the per-person count and is told so. */
  const slotFree = async () => expect((await s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie }, payload: {} })).json())
    .toEqual(refusal('Choose a file to attach'));
  return { s, ticket, url, send, stream, raw, nothingLeft, slotFree };
}
const BOUNDARY = 'edge-case-boundary';
interface Part { disposition: string; type?: string; bytes: Uint8Array }
/** A multipart body made by hand, part by part; without `close` it stops before its closing boundary. */
function multipart(parts: Part[], close = true): Buffer {
  const pieces: Buffer[] = [];
  for (const p of parts) {
    pieces.push(Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: ${p.disposition}\r\n${p.type ? `Content-Type: ${p.type}\r\n` : ''}\r\n`, 'utf8'));
    pieces.push(Buffer.from(p.bytes), Buffer.from('\r\n'));
  }
  if (close) pieces.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(pieces);
}
const filePart = (filename: string, bytes: Uint8Array, name = 'file'): Part =>
  ({ disposition: `form-data; name="${name}"; filename="${filename}"`, type: 'application/octet-stream', bytes });
/** The bytes given `size` at a time. */
const trickle = (bytes: Buffer, size: number) =>
  Readable.from(Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size)), { objectMode: false });

test('an upload is kept under a key of the server\'s making, as what the server found it to be, and answered as a pending file', async () => {
  const { s, ticket, send } = await setup();
  const bytes = jpeg(5000);
  const res = await send({ name: 'North 40 ticket.jpg', bytes, type: 'text/html' }, jpeg(900));
  expect(res.statusCode).toBe(201);
  // The whole body was read, so the connection stays open for the next request.
  expect(res.headers.connection).not.toBe('close');
  const file = res.json();
  expect(file).toEqual({ id: expect.stringMatching(UUID), name: 'North 40 ticket.jpg', size: 5000, contentType: 'image/jpeg', hasThumb: true });
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, file.id), thumbKey(s.ctx.accountId, file.id)]);
  const { rows } = await s.h.pool.query('select id, account_id, table_id, field_id, record_id, uploaded_by, sha256, size_bytes::int as size from core.files');
  expect(rows).toEqual([{ id: file.id, account_id: s.ctx.accountId, table_id: s.loads.id, field_id: ticket, record_id: null,
    uploaded_by: s.ctx.userId, sha256: createHash('sha256').update(bytes).digest('hex'), size: 5000 }]);
  expect(await queuedIds(s.h)).toEqual([]);
});

test('a text or CSV file need not be UTF-8: it is kept byte for byte, with the charset its bytes show or none', async () => {
  const { s, send } = await setup();
  const read = async (id: string) => {
    const res = await s.h.app.inject({ method: 'GET', url: `/api/files/${id}`, headers: { cookie: s.cookie } });
    return { type: res.headers['content-type'], disposition: String(res.headers['content-disposition']).split(';')[0],
      nosniff: res.headers['x-content-type-options'], policy: res.headers['content-security-policy'], bytes: res.rawPayload };
  };
  const SANDBOXED = { disposition: 'attachment', nosniff: 'nosniff', policy: "sandbox; default-src 'none'; style-src 'unsafe-inline'" };
  // Excel's CSV in the Windows code page, with an accented letter and a degree sign.
  const cp1252 = Buffer.from('Ticket,Field,Temp\r\nT-100,Caf\xe9 40,72\xb0F\r\n', 'latin1');
  const csv = await send({ name: 'loads.csv', bytes: cp1252, type: 'text/csv' });
  expect([csv.statusCode, csv.json().contentType, csv.json().size]).toEqual([201, 'text/csv', cp1252.length]);
  expect(await read(csv.json().id)).toEqual({ type: 'text/csv', ...SANDBOXED, bytes: cp1252 });
  // Excel's "Unicode Text": UTF-16 with its byte-order mark.
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Gross\tTare\r\n80000\t30000\r\n', 'utf16le')]);
  const unicode = await send({ name: 'loads.txt', bytes: utf16 });
  expect([unicode.statusCode, unicode.json().contentType]).toEqual([201, 'text/plain; charset=utf-16']);
  expect(await read(unicode.json().id)).toEqual({ type: 'text/plain; charset=utf-16', ...SANDBOXED, bytes: utf16 });
  // UTF-8 is as it was, and so is a file that stops in the middle of a character, now text in no named encoding.
  const utf8 = Buffer.from('Gross 80,000 — 72°F\n');
  const plain = await send({ name: 'notes.txt', bytes: utf8 });
  expect([plain.statusCode, plain.json().contentType]).toEqual([201, 'text/plain; charset=utf-8']);
  expect(await read(plain.json().id)).toEqual({ type: 'text/plain; charset=utf-8', ...SANDBOXED, bytes: utf8 });
  const half = await send({ name: 'log.csv', bytes: bytesOf('Gross 80,000 \xe2\x82', 15) });
  expect([half.statusCode, half.json().contentType]).toEqual([201, 'text/csv']);
  // A web page named as text is text in any encoding, and is only ever a download, sandboxed and never sniffed.
  const page = Buffer.from('<!doctype html><script>alert("caf\xe9")</script>', 'latin1');
  const asText = await send({ name: 'page.txt', bytes: page });
  expect([asText.statusCode, asText.json().contentType]).toEqual([201, 'text/plain']);
  expect(await read(asText.json().id)).toEqual({ type: 'text/plain', ...SANDBOXED, bytes: page });
  // A NUL with no UTF-16 mark is still not text: refused as before, and nothing of it is left.
  const before = await fileIds(s.h);
  const nul = await send({ name: 'data.txt', bytes: bytesOf([0x48, 0x69, 0x00], 300) });
  expect([nul.statusCode, nul.json()]).toEqual([422, refusal("That kind of file can't be attached")]);
  expect(await fileIds(s.h)).toEqual(before);
});

test('a file that is not what its name says is refused, and a name never reaches the store', async () => {
  const { s, send, nothingLeft } = await setup();
  const html = bytesOf('<!doctype html><script>alert(1)</script>', 400);
  const refused: [string, Uint8Array][] = [['ticket.jpg', html], ['page.html', html],
    ['drawing.svg', bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 200)],
    ['setup.exe', bytesOf([0x4d, 0x5a, 0x90, 0x00], 300)], ['notes.txt', bytesOf([0x48, 0x69, 0x00, 0xfe], 300)]];
  for (const [name, bytes] of refused) {
    const res = await send({ name, bytes, type: 'image/jpeg' });
    expect([name, res.statusCode, res.json()]).toEqual([name, 422, refusal("That kind of file can't be attached")]);
  }
  const empty = await send({ name: 'ticket.jpg', bytes: new Uint8Array(0) });
  expect([empty.statusCode, empty.json()]).toEqual([422, refusal('That file is empty')]);
  // Text whose bytes stop being text (a NUL, with no UTF-16 mark) far past its start is refused too, after part of it was written.
  const late = new Uint8Array(200_000).fill(0x61);
  late[150_000] = 0x00;
  expect((await send({ name: 'log.txt', bytes: late })).json()).toEqual(refusal("That kind of file can't be attached"));
  await nothingLeft();
  // What a name says goes into the name shown and nowhere else: the bytes are kept under the file's id.
  const odd = await send({ name: '../../etc/passwd‮gpj.txt', bytes: bytesOf('Gross 80,000\n', 64) });
  expect([odd.statusCode, odd.json().name, odd.json().contentType]).toEqual([201, 'passwdgpj.txt', 'text/plain; charset=utf-8']);
  const long = await send({ name: `${'a'.repeat(300)}.pdf`, bytes: pdf() });
  expect([long.statusCode, long.json().name.length, long.json().contentType]).toEqual([201, 200, 'application/pdf']);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, odd.json().id), fileKey(s.ctx.accountId, long.json().id)].sort());
});

test('a file is kept under a name ending as what its bytes are, whatever its name says', async () => {
  const { send } = await setup();
  const asPage = await send({ name: 'ticket.html', bytes: jpeg() });
  expect([asPage.statusCode, asPage.json().name, asPage.json().contentType]).toEqual([201, 'ticket.html.jpg', 'image/jpeg']);
  const bare = await send({ name: 'ticket', bytes: pdf() });
  expect([bare.statusCode, bare.json().name, bare.json().contentType]).toEqual([201, 'ticket.pdf', 'application/pdf']);
  const kept = await send({ name: 'Scan.JPEG', bytes: jpeg() });
  expect(kept.json().name).toBe('Scan.JPEG');
});

test('the kind is told from the first bytes however the sender splits them', async () => {
  const { raw } = await setup();
  const png = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 3000);
  const byThrees = await raw(trickle(multipart([filePart('field.png', png)]), 3));
  expect([byThrees.statusCode, byThrees.json().contentType, byThrees.json().size]).toEqual([201, 'image/png', 3000]);
  const webp = bytesOf('RIFF\x00\x10\x00\x00WEBPVP8 ', 500);
  const byOnes = await raw(trickle(multipart([filePart('leaf.webp', webp)]), 1));
  expect([byOnes.statusCode, byOnes.json().contentType, byOnes.json().size]).toEqual([201, 'image/webp', 500]);
  // A file shorter than the bytes a kind is told by is judged on what there is.
  const short = await raw(trickle(multipart([filePart('tiny.txt', bytesOf('ok', 2))]), 1));
  expect([short.statusCode, short.json().contentType, short.json().size]).toEqual([201, 'text/plain; charset=utf-8', 2]);
});

test('names as senders give them: path separators, direction characters, encoded names, an empty name', async () => {
  const { s, raw } = await setup();
  const cases: [string, string][] = [
    ['form-data; name="file"; filename="C:\\\\scans\\\\north.pdf"', 'north.pdf'],
    ['form-data; name="file"; filename="../../../srv/files/x.pdf"', 'x.pdf'],
    ['form-data; name="file"; filename="Prüfung №7.pdf"', 'Prüfung №7.pdf'],
    ["form-data; name=\"file\"; filename*=UTF-8''Gr%C3%BCn%E2%80%AE%20ticket.pdf", 'Grün ticket.pdf'],
    ["form-data; name=\"file\"; filename*=UTF-8''..%2F..%2Fsecret%E2%80%AEfdp.pdf", 'secretfdp.pdf'],
    ['form-data; name="file"; filename=""', 'file.pdf'],
    [`form-data; name="file"; filename="${'é'.repeat(300)}"`, `${'é'.repeat(196)}.pdf`],
  ];
  const ids: string[] = [];
  for (const [disposition, name] of cases) {
    const res = await raw(multipart([{ disposition, type: 'application/pdf', bytes: pdf() }]));
    expect([disposition, res.statusCode, res.json().name]).toEqual([disposition, 201, name]);
    ids.push(res.json().id);
  }
  expect(await blobNames(s.h)).toEqual(ids.map((id) => fileKey(s.ctx.accountId, id)).sort());
});

test('only a first part that is a file named file is taken; a second file part is not read', async () => {
  const { s, raw } = await setup();
  const fieldNamedFile = await raw(multipart([{ disposition: 'form-data; name="file"', bytes: jpeg() }]));
  expect([fieldNamedFile.statusCode, fieldNamedFile.json()]).toEqual([422, refusal('Choose a file to attach')]);
  const nothing = await raw(Buffer.from(`--${BOUNDARY}--\r\n`));
  expect([nothing.statusCode, nothing.json()]).toEqual([422, refusal('Choose a file to attach')]);
  const two = await raw(multipart([filePart('a.jpg', jpeg(3000)), filePart('b.jpg', jpeg(4000))]));
  expect([two.statusCode, two.json().name, two.json().size, two.json().hasThumb]).toEqual([201, 'a.jpg', 3000, false]);
  // A thumbnail that is not a file is not a thumbnail.
  const fieldThumb = await raw(multipart([filePart('c.jpg', jpeg()), { disposition: 'form-data; name="thumb"', bytes: jpeg(100) }]));
  expect([fieldThumb.statusCode, fieldThumb.json().hasThumb]).toEqual([201, false]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, two.json().id), fileKey(s.ctx.accountId, fieldThumb.json().id)].sort());
});

test('a body that ends before its closing boundary is a cut-off upload, never a short file', async () => {
  const { raw, send, nothingLeft } = await setup();
  const whole = multipart([filePart('ticket.jpg', jpeg(100_000))]);
  const withThumb = multipart([filePart('ticket.jpg', jpeg(100_000)), filePart('thumb.jpg', jpeg(5000), 'thumb')]);
  const thumbStart = withThumb.indexOf(`--${BOUNDARY}`, 100_000);
  const cuts: [string, Buffer][] = [
    // Before the file is known at all.
    ['in the first part\'s headers', whole.subarray(0, 40)],
    ['in the middle of the file', whole.subarray(0, 60_000)],
    ['after the file\'s own boundary', multipart([filePart('ticket.jpg', jpeg(100_000))], false)],
    // The file's bytes arrived whole, but the body stops before its closing boundary: that is a cut-off upload, not a
    // thumbnail that is wrong, so the file is not kept either.
    ['in the thumbnail\'s headers', withThumb.subarray(0, thumbStart + 40)],
    ['in the middle of the thumbnail', withThumb.subarray(0, thumbStart + 2500)],
    ['after the thumbnail\'s own boundary', multipart([filePart('ticket.jpg', jpeg(100_000)), filePart('thumb.jpg', jpeg(900), 'thumb')], false)],
  ];
  for (const [where, body] of cuts) {
    const res = await raw(body);
    expect([where, res.statusCode, res.json()]).toEqual([where, 400, UNREADABLE]);
    await nothingLeft();
  }
  // The whole body is taken.
  expect((await raw(withThumb)).json()).toMatchObject({ size: 100_000, hasThumb: true });
  // Six cut-off uploads hold nothing back from the next.
  expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
});

test('a thumbnail is kept only when it is a JPEG within its limit, and a bad one never fails the upload', async () => {
  const { s, send } = await setup();
  const png = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 500);
  const withPng = await send({ name: 'a.jpg', bytes: jpeg() }, png);
  const tooBig = await send({ name: 'b.jpg', bytes: jpeg() }, jpeg(FILE_LIMITS.thumbMaxBytes + 1));
  const atLimit = await send({ name: 'c.jpg', bytes: jpeg() }, jpeg(FILE_LIMITS.thumbMaxBytes));
  expect([withPng, tooBig, atLimit].map((r) => [r.statusCode, r.json().hasThumb])).toEqual([[201, false], [201, false], [201, true]]);
  expect((await blobNames(s.h)).filter((name) => name.endsWith('.thumb'))).toEqual([thumbKey(s.ctx.accountId, atLimit.json().id)]);
});

test('a thumbnail the store cannot keep leaves the file without one, and nothing more', async () => {
  const failingThumbs = (store: FileStore): FileStore => ({
    put: async (key, bytes, max) => {
      if (!key.endsWith('.thumb')) return store.put(key, bytes, max);
      bytes.destroy();
      throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });
    },
    get: (key) => store.get(key), delete: (key) => store.delete(key), exists: (key) => store.exists(key),
  });
  const { s, send } = await setup({ files: failingThumbs });
  const res = await send({ name: 'a.jpg', bytes: jpeg() }, jpeg(900));
  expect([res.statusCode, res.json().hasThumb]).toEqual([201, false]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, res.json().id)]);
});

test('a file over 25 MB is cut off as it arrives: 413, the rest is not read, and nothing is left', async () => {
  const { stream, nothingLeft } = await setup();
  for (let round = 0; round < 3; round += 1) {
    const big = streamedUpload({ name: 'harvest.jpg', head: jpeg(4), total: 64 * 1024 * 1024 });
    const res = await stream(big);
    expect([res.statusCode, res.json()]).toEqual([413, refusal('That file is larger than 25 MB')]);
    expect(res.headers.connection).toBe('close');
    expect(big.pulled()).toBeLessThanOrEqual(FILE_LIMITS.maxFileBytes + 2 * 1024 * 1024);
    await nothingLeft();
  }
  // The fourth, after three refused, is taken: exactly at the limit.
  const exact = await stream(streamedUpload({ name: 'harvest.jpg', head: jpeg(4), total: FILE_LIMITS.maxFileBytes }));
  expect([exact.statusCode, exact.json().size]).toEqual([201, FILE_LIMITS.maxFileBytes]);
}, 120_000);

test('the parser\'s own size limit, should the store not count, is answered as too large and leaves nothing', async () => {
  const uncounted = (store: FileStore): FileStore => ({
    put: (key, bytes) => store.put(key, bytes, Number.MAX_SAFE_INTEGER),
    get: (key) => store.get(key), delete: (key) => store.delete(key), exists: (key) => store.exists(key),
  });
  const { stream, nothingLeft } = await setup({ files: uncounted });
  const big = streamedUpload({ name: 'harvest.jpg', head: jpeg(4), total: 200 * 1024 * 1024 });
  const res = await stream(big);
  expect([res.statusCode, res.json(), res.headers.connection]).toEqual([413, refusal('That file is larger than 25 MB'), 'close']);
  // Stopped at the parser's limit, not read on to the end of the body.
  expect(big.pulled()).toBeLessThanOrEqual(FILE_LIMITS.maxFileBytes + 3 * 1024 * 1024);
  await nothingLeft();
}, 60_000);

test('a large file under the cap passes through without being held: at most a few pieces are in flight at any moment', async () => {
  let current: ReturnType<typeof streamedUpload> | null = null;
  let received = 0;
  let mostInFlight = 0;
  const watching = (store: FileStore): FileStore => ({
    put: (key, bytes, max) => {
      if (key.endsWith('.thumb')) return store.put(key, bytes, max);
      const seen = new Transform({
        transform(chunk: Buffer, _enc, done) {
          received += chunk.length;
          mostInFlight = Math.max(mostInFlight, current!.pulled() - received);
          done(null, chunk);
        },
      });
      bytes.on('error', (err) => seen.destroy(err));
      return store.put(key, bytes.pipe(seen), max);
    },
    get: (key) => store.get(key), delete: (key) => store.delete(key), exists: (key) => store.exists(key),
  });
  const { stream } = await setup({ files: watching });
  const total = 20 * 1024 * 1024;
  current = streamedUpload({ name: 'harvest.jpg', head: jpeg(4), total });
  const res = await stream(current);
  expect([res.statusCode, res.json().size]).toEqual([201, total]);
  expect(received).toBe(total);
  // Bytes made by the sender but not yet with the store, at the worst moment: a megabyte at most of twenty.
  expect(mostInFlight).toBeLessThanOrEqual(1024 * 1024);
}, 60_000);

test('an upload cut off part way leaves no row and no blob', async () => {
  const { s, send, stream, nothingLeft } = await setup();
  for (let round = 0; round < 3; round += 1) {
    const hold = gate();
    const stopped = new AbortController();
    const sent = stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 20 * 1024 * 1024, hold: hold.held }), stopped.signal);
    sent.then(() => undefined, () => undefined);
    // Its first bytes have arrived: the upload has its claim and an unfinished write, and no row.
    await vi.waitFor(async () => expect([(await queuedIds(s.h)).length, (await blobNames(s.h)).length, (await fileIds(s.h)).length]).toEqual([1, 1, 0]),
      { timeout: 5000 });
    stopped.abort();
    await vi.waitFor(nothingLeft, { timeout: 5000 });
    hold.release();
    await sent.catch(() => undefined);
  }
  // The person's three cut-off uploads no longer count against them.
  expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
});

test('an upload whose sender goes quiet is ended after the idle time, and leaves nothing', async () => {
  const { s, send, stream, nothingLeft, slotFree } = await setup({ uploadIdleMs: 300 });
  const hold = gate();
  try {
    // Three senders stop after their first piece and never send the rest.
    const quiet = [1, 2, 3].map(() => stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 5 * 1024 * 1024, hold: hold.held }))
      .then((res) => [res.statusCode, res.json()], () => 'closed'));
    for (const ended of await Promise.all(quiet)) expect([[400, UNREADABLE], 'closed']).toContainEqual(ended);
    // The server cleans up after the request it ended: no row, no blob, no unfinished write, no claim.
    await vi.waitFor(nothingLeft, { timeout: 5000 });
    // None of them is still counted: once the person may start an upload again, a fourth goes through.
    await vi.waitFor(slotFree, { timeout: 5000 });
    expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
  } finally {
    hold.release();
  }
});

test('an upload that keeps trickling is ended at its deadline, and leaves nothing', async () => {
  // The idle limit is far longer than the test, so only the deadline can end these uploads.
  const { send, url, s, nothingLeft, slotFree } = await setup({ uploadIdleMs: 60_000, uploadDeadlineMs: 400 });
  /** A sender that never goes quiet: one byte of its file at every turn of the event loop, without end. */
  const trickling = () => {
    async function* pieces() {
      yield Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="t.jpg"\r\n\r\n`);
      yield Buffer.from(jpeg(4));
      for (;;) {
        await new Promise<void>((resolve) => { setImmediate(resolve); });
        yield Buffer.from(' ');
      }
    }
    return s.h.app.inject({ method: 'POST', url, payload: Readable.from(pieces(), { objectMode: false }),
      headers: { cookie: s.cookie, 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, 'transfer-encoding': 'chunked' } })
      .then((res) => [res.statusCode, res.json()], () => 'closed');
  };
  const ends = await Promise.all([trickling(), trickling(), trickling()]);
  for (const ended of ends) expect([[400, UNREADABLE], 'closed']).toContainEqual(ended);
  // The server cleans up after the requests it ended, and none of them is still counted.
  await vi.waitFor(nothingLeft, { timeout: 5000 });
  await vi.waitFor(slotFree, { timeout: 5000 });
  expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
});

test('when the store cannot write, the upload is answered in plain words, logged, and nothing is left', async () => {
  // The disk fills part way through the file, until it is cleared.
  let full = true;
  const filling = (store: FileStore): FileStore => ({
    put: async (key, bytes, max) => {
      if (key.endsWith('.thumb') || !full) return store.put(key, bytes, max);
      await store.put(key, bytes, 4096).catch(() => undefined);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    },
    get: (key) => store.get(key),
    delete: (key) => store.delete(key),
    exists: (key) => store.exists(key),
  });
  const { s, send, nothingLeft } = await setup({ files: filling });
  const errors = vi.spyOn(s.h.app.log, 'error');
  for (let round = 0; round < 3; round += 1) {
    const res = await send({ name: 'ticket.jpg', bytes: jpeg(50_000) }, jpeg(900));
    expect([res.statusCode, res.json()]).toEqual([503, refusal("Files can't be stored right now. Try again later.", 'busy')]);
    await nothingLeft();
  }
  expect(errors).toHaveBeenCalledTimes(3);
  expect(errors.mock.calls[0]).toEqual([{ fileId: expect.stringMatching(UUID), code: 'ENOSPC', reason: 'ENOSPC: no space left on device, write' },
    'file not stored']);
  // What is logged names the failure only: never the person's cookie.
  expect(JSON.stringify(errors.mock.calls)).not.toContain(s.cookie.split('=')[1]);
  full = false;
  expect((await send({ name: 'ticket.jpg', bytes: jpeg(50_000) })).statusCode).toBe(201);
});

test('a person may have three uploads in flight; a fourth is told to try again, and goes through once they have finished', async () => {
  const { s, send, stream } = await setup();
  const hold = gate();
  const three = [1, 2, 3].map(() => stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 200_000, hold: hold.held })));
  await vi.waitFor(async () => expect(await queuedIds(s.h)).toHaveLength(3), { timeout: 5000 });
  const fourth = await send({ name: 'ticket.jpg', bytes: jpeg() });
  expect([fourth.statusCode, fourth.json()]).toEqual([503, refusal('Too many uploads at once. Try again in a moment.', 'busy')]);
  // Another person is not held up by them.
  const other = await buildHauling(async () => s.h);
  const theirs = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  expect((await upload(s.h, other.cookie, other.loads.id, theirs, { name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
  hold.release();
  expect((await Promise.all(three)).map((r) => r.statusCode)).toEqual([201, 201, 201]);
  expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
});

test('an upload that would pass the quota is refused and removed, and a full account is told before its file is read', async () => {
  const { s, send, stream } = await setup({ accountFileQuotaBytes: 10_000 });
  expect((await send({ name: 'a.jpg', bytes: jpeg(6000) })).statusCode).toBe(201);
  // Refused when it is recorded, three times over; none of them is left counted.
  for (let round = 0; round < 3; round += 1) {
    const over = await send({ name: 'b.jpg', bytes: jpeg(6000) }, jpeg(900));
    expect([over.statusCode, over.json()]).toEqual([422, refusal("This account's file storage is full")]);
  }
  expect((await send({ name: 'c.jpg', bytes: jpeg(4000) })).statusCode).toBe(201);
  const unread = streamedUpload({ name: 'd.jpg', head: jpeg(4), total: 5 * 1024 * 1024 });
  const full = await stream(unread);
  expect([full.statusCode, full.json()]).toEqual([422, refusal("This account's file storage is full")]);
  expect(full.headers.connection).toBe('close');
  expect(unread.pulled()).toBeLessThanOrEqual(1024 * 1024);
  expect([(await fileIds(s.h)).length, (await blobNames(s.h)).length, await queuedIds(s.h)]).toEqual([2, 2, []]);
});

test('the quota check cut off is busy, and nothing of the upload is read or left', async () => {
  const { s, send, nothingLeft } = await setup();
  const query = pg.Client.prototype.query;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (/sum\(size_bytes\)/.test(text)) {
      const err = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      const callback = args[args.length - 1];
      if (typeof callback === 'function') return void queueMicrotask(() => (callback as (e: Error) => void)(err));
      return Promise.reject(err);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  const res = await send({ name: 'ticket.jpg', bytes: jpeg() });
  vi.restoreAllMocks();
  expect([res.statusCode, res.json().error.code]).toEqual([503, 'busy']);
  expect(res.headers.connection).toBe('close');
  await nothingLeft();
  expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
  expect(await fileIds(s.h)).toHaveLength(1);
});

test('a file recorded after its claim was taken by the sweep is refused as busy, and its bytes are removed', async () => {
  const { s, stream, nothingLeft } = await setup();
  const hold = gate();
  const sent = stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 200_000, hold: hold.held }));
  await vi.waitFor(async () => expect(await queuedIds(s.h)).toHaveLength(1), { timeout: 5000 });
  // The sweep takes the claim (and what had been stored by then) while the upload is still arriving.
  await s.h.pool.query('delete from core.file_removals');
  hold.release();
  const res = await sent;
  expect([res.statusCode, res.json()]).toEqual([503, refusal("Files can't be stored right now. Try again later.", 'busy')]);
  await nothingLeft();
});

test('bytes a refused upload cannot remove itself are logged and queued, due now, and the next sweep removes them', async () => {
  let stuck = true;
  const sticky = (store: FileStore): FileStore => ({
    put: (key, bytes, max) => store.put(key, bytes, max),
    get: (key) => store.get(key),
    exists: (key) => store.exists(key),
    delete: async (key) => {
      if (stuck) throw Object.assign(new Error('EBUSY: resource busy or locked, unlink'), { code: 'EBUSY' });
      await store.delete(key);
    },
  });
  const { s, stream, nothingLeft } = await setup({ files: sticky });
  const errors = vi.spyOn(s.h.app.log, 'error');
  const hold = gate();
  const sent = stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 200_000, hold: hold.held }));
  await vi.waitFor(async () => expect(await queuedIds(s.h)).toHaveLength(1), { timeout: 5000 });
  const [id] = await queuedIds(s.h);
  // The sweep takes the claim while the upload is still arriving, so the upload is refused and removes its own bytes.
  await s.h.pool.query('delete from core.file_removals');
  hold.release();
  const res = await sent;
  expect([res.statusCode, res.json()]).toEqual([503, refusal("Files can't be stored right now. Try again later.", 'busy')]);
  expect(errors.mock.calls).toEqual([[{ fileId: id, code: 'EBUSY', reason: 'EBUSY: resource busy or locked, unlink' }, 'file blob not removed']]);
  // No row and no claim lead to the bytes, but a removal due now does.
  const { rows } = await s.h.pool.query('select file_id, account_id, not_before <= now() as due from core.file_removals');
  expect(rows).toEqual([{ file_id: id, account_id: s.ctx.accountId, due: true }]);
  expect([await fileIds(s.h), await blobNames(s.h)]).toEqual([[], [fileKey(s.ctx.accountId, id!)]]);
  stuck = false;
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 1, failed: 0 });
  await nothingLeft();
});

test('when that removal cannot be queued either, the answer is still busy and the bytes it leaves are logged by file', async () => {
  const sticky = (store: FileStore): FileStore => ({
    put: (key, bytes, max) => store.put(key, bytes, max),
    get: (key) => store.get(key),
    exists: (key) => store.exists(key),
    delete: async () => { throw Object.assign(new Error('EBUSY: resource busy or locked, unlink'), { code: 'EBUSY' }); },
  });
  const { s, stream } = await setup({ files: sticky });
  const warnings = vi.spyOn(s.h.app.log, 'warn');
  const hold = gate();
  const sent = stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 200_000, hold: hold.held }));
  await vi.waitFor(async () => expect(await queuedIds(s.h)).toHaveLength(1), { timeout: 5000 });
  const [id] = await queuedIds(s.h);
  await s.h.pool.query('delete from core.file_removals');
  const query = pg.Client.prototype.query;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (/on conflict \(file_id\)/.test(text)) {
      const err = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      const callback = args[args.length - 1];
      if (typeof callback === 'function') return void queueMicrotask(() => (callback as (e: Error) => void)(err));
      return Promise.reject(err);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  hold.release();
  const res = await sent;
  vi.restoreAllMocks();
  expect([res.statusCode, res.json()]).toEqual([503, refusal("Files can't be stored right now. Try again later.", 'busy')]);
  expect(warnings).toHaveBeenCalledWith(
    { fileId: id, pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'file removal not queued');
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], []]);
});

test('the deadline ends with the body: storing the thumbnail and recording the file may take longer', async () => {
  const thumbStarted = gate();
  const thumbHeld = gate();
  const slowThumbs = (store: FileStore): FileStore => ({
    put: async (key, bytes, max) => {
      if (key.endsWith('.thumb')) {
        thumbStarted.release();
        await thumbHeld.held;
      }
      return store.put(key, bytes, max);
    },
    get: (key) => store.get(key), delete: (key) => store.delete(key), exists: (key) => store.exists(key),
  });
  const { s, send } = await setup({ files: slowThumbs, uploadDeadlineMs: 1000 });
  const sent = send({ name: 'ticket.jpg', bytes: jpeg() }, jpeg(900));
  try {
    await thumbStarted.held;
    // The whole body is in; the server's own work on it runs well past the deadline.
    await new Promise<void>((resolve) => { setTimeout(resolve, 1500); });
  } finally {
    thumbHeld.release();
  }
  const res = await sent;
  expect([res.statusCode, res.json().hasThumb]).toEqual([201, true]);
  expect(await fileIds(s.h)).toEqual([res.json().id]);

  // So does a thumbnail too large to keep: once it is past its limit, nothing more of the body is waited for.
  const holder = await s.h.pool.connect();
  let late: ReturnType<typeof send> | undefined;
  try {
    await holder.query('begin');
    await holder.query('select 1 from core.accounts where id = $1 for update', [s.ctx.accountId]);
    late = send({ name: 'late.jpg', bytes: jpeg() }, jpeg(FILE_LIMITS.thumbMaxBytes + 1));
    // The file is stored and its record waits for the account's row, past the deadline.
    await vi.waitFor(async () => expect((await s.h.pool.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n).toBe(1),
    { timeout: 5000 });
    await new Promise<void>((resolve) => { setTimeout(resolve, 1500); });
  } finally {
    await holder.query('rollback').catch(() => undefined);
    holder.release();
  }
  const answer = await late!;
  expect([answer.statusCode, answer.json().hasThumb]).toEqual([201, false]);
  expect(await fileIds(s.h)).toHaveLength(2);
});

test('a full account\'s answer on a real connection closes it, and the server stops taking the body', async () => {
  const { s, ticket } = await setup({ accountFileQuotaBytes: 1000 });
  await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: ticket, uploadedBy: s.ctx.userId, bytes: jpeg(2000) });
  await s.h.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = s.h.app.server.address() as AddressInfo;
  const total = 256 * 1024 * 1024;
  const piece = Buffer.alloc(65_536, 0x20);
  let written = 0;
  const answer = await new Promise<{ status: number; connection: string | undefined; body: string }>((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port, method: 'POST', path: `/api/tables/${s.loads.id}/fields/${ticket}/files`,
      headers: { cookie: s.cookie, 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, 'transfer-encoding': 'chunked' },
    });
    req.on('response', (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, body }));
      res.on('error', reject);
    });
    req.on('error', () => undefined);
    req.write(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\n\r\n`);
    const pump = () => {
      while (written < total && !req.destroyed) {
        written += piece.length;
        if (!req.write(piece)) return void req.once('drain', pump);
      }
    };
    pump();
  });
  expect([answer.status, answer.connection, JSON.parse(answer.body)]).toEqual([422, 'close', refusal("This account's file storage is full")]);
  // The server ended the connection: the sender could not go on to send the whole body.
  await vi.waitFor(() => expect(written).toBeLessThan(total), { timeout: 5000 });
  expect(written).toBeLessThan(total / 4);
});

test('a member of the account without access to the app is answered as the table routes answer them, before the body is read', async () => {
  const { s, url, nothingLeft } = await setup();
  const member = await s.h.invitedMember(s.cookie, 'driver@example.com');
  const table = await s.h.app.inject({ method: 'GET', url: `/api/tables/${s.loads.id}`, headers: { cookie: member.cookie } });
  const unread = streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 5 * 1024 * 1024 });
  const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie: member.cookie, ...unread.headers }, payload: unread.payload });
  expect([res.statusCode, res.json()]).toEqual([table.statusCode, table.json()]);
  expect([res.statusCode, res.json().error.code, res.headers.connection]).toEqual([404, 'not_found', 'close']);
  expect(unread.pulled()).toBeLessThanOrEqual(1024 * 1024);
  await nothingLeft();
});

test('uploads need a signed-in person of the account and an attachment field of that table', async () => {
  const { s, ticket, url } = await setup();
  const file = { name: 'ticket.jpg', bytes: jpeg() };
  const stranger = (await s.h.signUpVerified()).cookie;
  const nowhere = '00000000-0000-4000-8000-000000000000';
  const places: [string, string, string][] = [
    [stranger, s.loads.id, ticket],               // another account
    [s.cookie, s.loads.id, s.f.ticket],           // a text field of the table
    [s.cookie, s.units.id, ticket],               // an attachment field, of another table
    [s.cookie, s.loads.id, nowhere], [s.cookie, nowhere, ticket], [s.cookie, s.loads.id, 'not-a-uuid'], [s.cookie, 'not-a-uuid', ticket],
  ];
  for (const [cookie, tableId, fieldId] of places) {
    const res = await upload(s.h, cookie, tableId, fieldId, file);
    expect([tableId, fieldId, res.statusCode, res.json()]).toEqual([tableId, fieldId, 404, NOT_FOUND]);
  }
  const signedOut = await upload(s.h, '', s.loads.id, ticket, file);
  expect([signedOut.statusCode, signedOut.json().error.code]).toEqual([401, 'unauthenticated']);
  // A session that has ended is answered as every other route answers it.
  const ended = await s.h.signUpVerified();
  await s.h.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: ended.cookie } });
  const afterLogout = await upload(s.h, ended.cookie, s.loads.id, ticket, file);
  expect([afterLogout.statusCode, afterLogout.json().error.code]).toEqual([401, 'unauthenticated']);
  const noFile = new FormData();
  noFile.append('note', 'no file here');
  const wrongPart = new FormData();
  wrongPart.append('thumb', new File([new Uint8Array(jpeg())], 'thumb.jpg'));
  for (const payload of [noFile, wrongPart, { file: 'ticket.jpg' }]) {
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie }, payload });
    expect([res.statusCode, res.json()]).toEqual([422, refusal('Choose a file to attach')]);
  }
  // A body of a type that is not a form is not read at all.
  const octets = await s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, 'content-type': 'application/octet-stream' },
    payload: Buffer.from(jpeg()) });
  expect([octets.statusCode, octets.json(), octets.headers.connection]).toEqual([422, refusal('Choose a file to attach'), 'close']);
  expect([await fileIds(s.h), await blobNames(s.h)]).toEqual([[], []]);
});

/** Counts `bytes` of files against the account without keeping any: a row only, as an upload that was recorded leaves. */
async function holdBytes(s: Awaited<ReturnType<typeof setup>>['s'], ticket: string, bytes: number) {
  await s.h.pool.query(
    `insert into core.files (id, account_id, table_id, field_id, name, content_type, size_bytes, sha256, has_thumb, uploaded_by)
     values (gen_random_uuid(), $1, $2, $3, 'held.pdf', 'application/pdf', $4, repeat('0', 64), false, $5)`,
    [s.ctx.accountId, s.loads.id, ticket, bytes, s.ctx.userId]);
}
const setState = (s: Awaited<ReturnType<typeof setup>>['s'], state: string, why: string | null = null) =>
  s.h.pool.query('update core.billing set state = $2, paused_why = $3 where account_id = $1', [s.ctx.accountId, state, why]);

test('a trial account may hold 500 MB of files, to the byte, and is told it is the trial that is full', async () => {
  const { s, ticket, send } = await setup();
  expect((await s.h.pool.query('select state from core.billing')).rows[0].state).toBe('trial');
  // The configured quota of this server is 5 GB: the trial's is the smaller.
  await holdBytes(s, ticket, TRIAL_FILE_QUOTA_BYTES - 5000);
  const over = await send({ name: 'b.jpg', bytes: jpeg(5001) });
  expect([over.statusCode, over.json()]).toEqual([422, refusal(STORAGE_FULL_TRIAL)]);
  expect((await send({ name: 'a.jpg', bytes: jpeg(5000) })).statusCode).toBe(201);
  // Full to the byte: told before the file is read.
  const full = await send({ name: 'c.jpg', bytes: jpeg(2000) });
  expect([full.statusCode, full.json()]).toEqual([422, refusal(STORAGE_FULL_TRIAL)]);
});

test('the same files fit once the account pays, or is kept without charge, and a trial that ended unpaid is still held to 500 MB', async () => {
  const { s, ticket, send } = await setup();
  await holdBytes(s, ticket, TRIAL_FILE_QUOTA_BYTES);
  expect((await send({ name: 'a.jpg', bytes: jpeg(3000) })).statusCode).toBe(422);
  await setState(s, 'active');
  expect((await send({ name: 'a.jpg', bytes: jpeg(3000) })).statusCode).toBe(201);
  await setState(s, 'comp');
  expect((await send({ name: 'b.jpg', bytes: jpeg(3000) })).statusCode).toBe(201);
});

test('the quota of an account: the trial\'s while it has never paid, the configured one otherwise, and never more than the configured', async () => {
  const { s } = await setup();
  const config = (bytes: number) => ({ accountFileQuotaBytes: bytes });
  const of = async (bytes: number) => fileQuotaOf(s.h.pool, s.ctx.accountId, config(bytes));
  const big = 5 * 1024 ** 3;
  expect(await of(big)).toEqual({ bytes: TRIAL_FILE_QUOTA_BYTES, words: STORAGE_FULL_TRIAL });
  await setState(s, 'paused', 'trial');
  expect((await of(big)).bytes).toBe(TRIAL_FILE_QUOTA_BYTES);
  for (const [state, why] of [['paused', 'unpaid'], ['paused', 'ended'], ['paused', 'operator'], ['active', null], ['past_due', null], ['comp', null]] as const) {
    await setState(s, state, why);
    expect(await of(big)).toEqual({ bytes: big, words: "This account's file storage is full" });
  }
  // A server set lower than the trial's own limit keeps its limit and its plain words.
  await setState(s, 'trial');
  expect(await of(1000)).toEqual({ bytes: 1000, words: "This account's file storage is full" });
  expect((await of(TRIAL_FILE_QUOTA_BYTES)).bytes).toBe(TRIAL_FILE_QUOTA_BYTES);
});
