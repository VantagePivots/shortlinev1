import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { DiskFileStore, FileMissing, FileTooLarge } from '../src/files/store.js';
import { fileKey, isFileKey, thumbKey } from '../src/tenant/names.js';
import { endless, filesIn, jpeg } from './files.js';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const FILE = '22222222-2222-4222-8222-222222222222';
const KEY = fileKey(ACCOUNT, FILE);
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function open() {
  const dir = await mkdtemp(join(tmpdir(), 'shortline-store-'));
  dirs.push(dir);
  return { dir, store: await DiskFileStore.open(dir) };
}
const from = (bytes: Uint8Array) => Readable.from([Buffer.from(bytes)], { objectMode: false });

test('a key is the account schema and the file id, and nothing else can be made into one', () => {
  expect(KEY).toBe('acct_11111111111141118111111111111111/22222222-2222-4222-8222-222222222222');
  expect(thumbKey(ACCOUNT, FILE)).toBe(`${KEY}.thumb`);
  expect(fileKey(ACCOUNT, FILE.toUpperCase())).toBe(KEY);
  for (const bad of ['../../etc/passwd', 'ticket.jpg', '', `${FILE}/..`]) {
    expect(() => fileKey(ACCOUNT, bad), bad).toThrowError('not a uuid');
    expect(() => fileKey(bad, FILE), bad).toThrowError('not a uuid');
  }
});

test('bytes are stored under their key with their size and sha256, read back, replaced and deleted', async () => {
  const { dir, store } = await open();
  const bytes = jpeg(5000);
  expect(await store.exists(KEY)).toBe(false);
  expect(await store.put(KEY, from(bytes), 10_000)).toEqual({ size: 5000, sha256: createHash('sha256').update(bytes).digest('hex') });
  expect(await store.exists(KEY)).toBe(true);
  const read = await store.get(KEY);
  expect(read.size).toBe(5000);
  expect(Buffer.compare(await buffer(read.stream), Buffer.from(bytes))).toBe(0);
  expect((await store.put(KEY, from(jpeg(7)), 10_000)).size).toBe(7);
  expect((await buffer((await store.get(KEY)).stream)).length).toBe(7);
  expect(await filesIn(dir)).toEqual([KEY]);
  await store.delete(KEY);
  await store.delete(KEY);
  expect(await store.exists(KEY)).toBe(false);
  await expect(store.get(KEY)).rejects.toBeInstanceOf(FileMissing);
  expect(await filesIn(dir)).toEqual([]);
});

test('what stands under a key but is not a file is read as nothing stored there', async () => {
  const { dir, store } = await open();
  await mkdir(join(dir, KEY), { recursive: true });
  await expect(store.get(KEY)).rejects.toBeInstanceOf(FileMissing);
});

test('the cap cuts a stream off while it is read: a stream with no end is refused after about the cap, and nothing is left', async () => {
  const { dir, store } = await open();
  const source = endless();
  await expect(store.put(KEY, source.stream, 1_000_000)).rejects.toBeInstanceOf(FileTooLarge);
  expect(source.pulled()).toBeLessThanOrEqual(2_000_000);
  expect(source.stream.destroyed).toBe(true);
  expect(await filesIn(dir)).toEqual([]);
  expect((await store.put(KEY, from(new Uint8Array(1_000_000)), 1_000_000)).size).toBe(1_000_000);
  await expect(store.put(KEY, from(new Uint8Array(1_000_001)), 1_000_000)).rejects.toBeInstanceOf(FileTooLarge);
  expect((await buffer((await store.get(KEY)).stream)).length).toBe(1_000_000);
});

test('a write is not there until it is whole: the key holds nothing while the bytes arrive, and nothing when they stop coming', async () => {
  const { dir, store } = await open();
  const gate = { release: () => {} };
  const held = new Promise<void>((resolve) => { gate.release = resolve; });
  async function* pieces(fail: boolean) {
    yield Buffer.alloc(4096, 1);
    await held;
    if (fail) throw new Error('the connection dropped');
    yield Buffer.alloc(4096, 2);
  }
  const whole = store.put(KEY, Readable.from(pieces(false), { objectMode: false }), 100_000);
  const broken = store.put(thumbKey(ACCOUNT, FILE), Readable.from(pieces(true), { objectMode: false }), 100_000);
  broken.catch(() => undefined);
  // Both writes have put their first bytes somewhere; neither key has anything yet.
  await vi.waitFor(async () => expect(await filesIn(dir)).toHaveLength(2));
  expect((await filesIn(dir)).every((name) => name.startsWith('tmp'))).toBe(true);
  expect([await store.exists(KEY), await store.exists(thumbKey(ACCOUNT, FILE))]).toEqual([false, false]);
  await expect(store.get(KEY)).rejects.toBeInstanceOf(FileMissing);
  gate.release();
  expect((await whole).size).toBe(8192);
  await expect(broken).rejects.toThrowError('the connection dropped');
  expect(await filesIn(dir)).toEqual([KEY]);
});

test('a key the server did not make is refused before the disk is touched', async () => {
  const { dir, store } = await open();
  for (const bad of ['../outside', '/etc/passwd', `acct_${'1'.repeat(32)}/../${FILE}`, `${KEY}/more`, `${KEY}.png`, 'acct_x/y', KEY.toUpperCase()]) {
    expect(isFileKey(bad), bad).toBe(false);
    await expect(store.put(bad, from(jpeg()), 10_000), bad).rejects.toThrowError('not a file key');
    await expect(store.get(bad), bad).rejects.toThrowError('not a file key');
    await expect(store.exists(bad), bad).rejects.toThrowError('not a file key');
    await expect(store.delete(bad), bad).rejects.toThrowError('not a file key');
  }
  expect(await filesIn(dir)).toEqual([]);
  expect([isFileKey(KEY), isFileKey(thumbKey(ACCOUNT, FILE)), isFileKey(7)]).toEqual([true, true, false]);
});

test('opening the store makes its directory, clears unfinished writes, and says plainly when the directory cannot be used', async () => {
  const { dir } = await open();
  const nested = join(dir, 'a', 'b');
  await DiskFileStore.open(nested);
  await writeFile(join(nested, 'tmp', 'left-by-a-crash'), 'half a file');
  await DiskFileStore.open(nested);
  expect(await filesIn(nested)).toEqual([]);
  await writeFile(join(dir, 'a-file'), 'x');
  const under = join(dir, 'a-file', 'files');
  await expect(DiskFileStore.open(under)).rejects.toThrowError(`FILES_DIR ${under} can't be used: `);
});

test('a key with a NUL, a trailing slash, a doubled slash or a missing part is refused too', async () => {
  const { dir, store } = await open();
  const schema = KEY.split('/')[0]!;
  expect(isFileKey(`${schema}/abcdef12-3456-4789-8abc-def123456789`)).toBe(true);
  for (const bad of [`${KEY}\0`, `${schema}/\0${FILE}`, `${KEY}/`, `${schema}//${FILE}`, `${schema}/`, `/${KEY}`, `${KEY}.thumb.thumb`, `${KEY}.thumb/`, `${schema.replace('1', 'A')}/${FILE}`, `${schema}/ABCDEF12-3456-4789-8ABC-DEF123456789`, `${KEY} `]) {
    expect(isFileKey(bad), JSON.stringify(bad)).toBe(false);
    await expect(store.put(bad, from(jpeg()), 10_000), JSON.stringify(bad)).rejects.toThrowError('not a file key');
    await expect(store.get(bad), JSON.stringify(bad)).rejects.toThrowError('not a file key');
  }
  expect(await filesIn(dir)).toEqual([]);
});

/** A stream whose first piece comes at once and whose second waits until `release()`. */
function gated(first: Buffer, second: Buffer) {
  const gate = { release: () => {} };
  const held = new Promise<void>((resolve) => { gate.release = resolve; });
  async function* pieces() {
    yield first;
    await held;
    yield second;
  }
  return { stream: Readable.from(pieces(), { objectMode: false }), release: () => gate.release() };
}

test('a reader sees the old whole bytes or the new whole bytes, never a mix, while writes to the same key overlap', async () => {
  const { dir, store } = await open();
  const old = Buffer.alloc(10_000, 0x6f);
  await store.put(KEY, from(old), 100_000);
  const a = gated(Buffer.alloc(3000, 0x61), Buffer.alloc(3000, 0x61));
  const b = gated(Buffer.alloc(5000, 0x62), Buffer.alloc(5000, 0x62));
  const putA = store.put(KEY, a.stream, 100_000);
  const putB = store.put(KEY, b.stream, 100_000);
  await vi.waitFor(async () => expect((await filesIn(dir)).filter((n) => n.startsWith('tmp'))).toHaveLength(2));

  // Both writes are half done: a reader gets the old bytes, all of them.
  const during = (await store.get(KEY)).stream;
  expect(Buffer.compare(await buffer(during), old)).toBe(0);

  // A reader that opened before a write finished keeps the bytes it opened, whole.
  const openedBefore = (await store.get(KEY)).stream;
  b.release();
  expect((await putB).size).toBe(10_000);
  expect(Buffer.compare(await buffer(openedBefore), old)).toBe(0);
  expect(Buffer.compare(await buffer((await store.get(KEY)).stream), Buffer.alloc(10_000, 0x62))).toBe(0);

  a.release();
  expect((await putA).size).toBe(6000);
  expect(Buffer.compare(await buffer((await store.get(KEY)).stream), Buffer.alloc(6000, 0x61))).toBe(0);
  expect(await filesIn(dir)).toEqual([KEY]);
});

test('a write the disk refuses at the end leaves nothing under the key and nothing unfinished', async () => {
  const { dir, store } = await open();
  // A plain file where the account's folder belongs: the bytes can be written, but not put in place.
  await writeFile(join(dir, KEY.split('/')[0]!), 'in the way');
  await expect(store.put(KEY, from(jpeg()), 10_000)).rejects.toThrow();
  expect(await filesIn(dir)).toEqual([KEY.split('/')[0]]);
});

test('a source that fails before its first byte leaves nothing behind', async () => {
  const { dir, store } = await open();
  const source = new Readable({ read() { this.destroy(new Error('gone before it began')); } });
  await expect(store.put(KEY, source, 10_000)).rejects.toThrowError('gone before it began');
  expect(await filesIn(dir)).toEqual([]);
});

test('files and the folders the store makes are private to the server, whatever the umask; a folder that was there keeps its mode', async () => {
  const { dir } = await open();
  const before = process.umask(0);
  try {
    const root = join(dir, 'new-root');
    const store = await DiskFileStore.open(root);
    await store.put(KEY, from(jpeg()), 10_000);
    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    expect(await mode(join(root, KEY))).toBe(0o600);
    expect(await mode(join(root, KEY.split('/')[0]!))).toBe(0o700);
    expect(await mode(join(root, 'tmp'))).toBe(0o700);
    expect(await mode(root)).toBe(0o700);

    const existing = join(dir, 'kept-open');
    await mkdir(existing);
    await chmod(existing, 0o755);
    await DiskFileStore.open(existing);
    expect(await mode(existing)).toBe(0o755);
    expect(await mode(join(existing, 'tmp'))).toBe(0o700);
  } finally {
    process.umask(before);
  }
});

test('a source that gives text instead of bytes is refused, read no further, and leaves nothing', async () => {
  const { dir, store } = await open();
  const source = Readable.from(['a line of text', 'and another']);
  await expect(store.put(KEY, source, 10_000)).rejects.toThrowError('a file must be read as bytes, not text');
  expect(source.destroyed).toBe(true);
  expect(await store.exists(KEY)).toBe(false);
  expect(await filesIn(dir)).toEqual([]);
});
