import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import pg from 'pg';
import type { AttachmentValue } from '@shortline/shared';
import { FILE_LIMITS, STORE_UNAVAILABLE } from '@shortline/shared/files';
import { deleteApp } from '../src/apps/service.js';
import { addPendingFile, claimUpload, ClaimGone, type FilesLog } from '../src/files/meta.js';
import { setRecordFiles } from '../src/files/records.js';
import type { FileStore } from '../src/files/store.js';
import { startSweeper, sweepOnce, type SweepResult } from '../src/files/sweeper.js';
import { addField, deleteField, deleteTable } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, fileIds, jpeg, queuedIds, storedFile, streamedUpload, type StoredOptions } from './files.js';
import { trackHarnesses, type Harness } from './harness.js';
import { buildHauling } from './hauling.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const UNAVAILABLE = 'That file is no longer available. Add it again.';

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const s = await buildHauling(makeHarness);
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const base = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id };
  const put = (o: Partial<StoredOptions> = {}) =>
    storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: s.ctx.userId, ...o });
  const sweep = (files: FileStore = s.h.files, log: FilesLog = quiet) => sweepOnce(s.h.pool, files, log);
  return { s, photos, base, put, sweep };
}

test('a removed file\'s blob stays until the sweep, then goes with its place in the queue', async () => {
  const { s, photos, base, put, sweep } = await setup();
  const file = await put({ thumb: jpeg(500) });
  const load = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [file] });
  await s.store.update(s.ctx, s.loads, load.id, 1, { [photos]: [] });
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [file]]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, file), thumbKey(s.ctx.accountId, file)]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
  expect(await sweep()).toEqual({ expired: 0, removed: 0, failed: 0 });
});

test('pending files older than 24 hours are removed; newer ones, and attached ones of any age, stay', async () => {
  const { s, put, sweep } = await setup();
  const old = await put({ ageHours: 25 });
  const fresh = await put({ ageHours: 23 });
  const attachedLongAgo = await put({ ageHours: 1000, recordId: '1' });
  expect(await sweep()).toEqual({ expired: 1, removed: 1, failed: 0 });
  expect(await fileIds(s.h)).toEqual([fresh, attachedLongAgo].sort());
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, fresh), fileKey(s.ctx.accountId, attachedLongAgo)].sort());
  expect(await s.h.files.exists(fileKey(s.ctx.accountId, old))).toBe(false);
});

test('a claim left by an upload that never finished is swept once it is due, and not before', async () => {
  const { s, sweep } = await setup();
  const id = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, id, quiet);
  await s.h.files.put(fileKey(s.ctx.accountId, id), Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
  expect(await sweep()).toEqual({ expired: 0, removed: 0, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[fileKey(s.ctx.accountId, id)], [id]]);
  await s.h.pool.query(`update core.file_removals set not_before = now() - interval '1 minute' where file_id = $1`, [id]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
});

test('a blob that cannot be removed keeps its place in the queue and is reported; the others go, and the next sweep finishes', async () => {
  const { s, photos, base, put, sweep } = await setup();
  const [a, b] = [await put(), await put()].sort();
  const load = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [a, b] });
  await s.store.delete(s.ctx, s.loads, load.id);
  const stuckOnA: FileStore = {
    put: (key, bytes, max) => s.h.files.put(key, bytes, max),
    get: (key) => s.h.files.get(key),
    exists: (key) => s.h.files.exists(key),
    delete: async (key) => {
      if (key === fileKey(s.ctx.accountId, a!)) throw new Error('EBUSY: resource busy');
      await s.h.files.delete(key);
    },
  };
  const reported: [object, string][] = [];
  const log: FilesLog = { warn: () => undefined, error: (details, message) => { reported.push([details, message]); } };
  expect(await sweep(stuckOnA, log)).toEqual({ expired: 0, removed: 1, failed: 1 });
  expect(reported).toEqual([[{ fileId: a, reason: 'EBUSY: resource busy' }, 'file blob not removed']]);
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[a], [fileKey(s.ctx.accountId, a!)]]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[], []]);
});

test('a store whose delete rejects with null has failed: the queue row stays and is counted as failed', async () => {
  const { s, photos, base, put, sweep } = await setup();
  const a = await put();
  const load = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [a] });
  await s.store.delete(s.ctx, s.loads, load.id);
  const rejectsNull: FileStore = {
    put: (key, bytes, max) => s.h.files.put(key, bytes, max),
    get: (key) => s.h.files.get(key),
    exists: (key) => s.h.files.exists(key),
    delete: () => Promise.reject(null),
  };
  const reported: object[] = [];
  expect(await sweep(rejectsNull, { warn: () => undefined, error: (details) => { reported.push(details); } }))
    .toEqual({ expired: 0, removed: 0, failed: 1 });
  expect(reported).toEqual([{ fileId: a, reason: 'The store rejected a delete without an error' }]);
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[a], [fileKey(s.ctx.accountId, a)]]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[], []]);
});

test(`a save racing the sweep ${ROUNDS} times never attaches a file the sweep removed, and the sweep never removes one a save attached`, async () => {
  const { s, photos, base, put, sweep } = await setup();
  for (let i = 0; i < ROUNDS; i++) {
    const load = await s.store.create(s.ctx, s.loads, base);
    const file = await put({ ageHours: 25 });                       // old enough for the sweep to take
    const key = fileKey(s.ctx.accountId, file);
    const [save, swept] = await Promise.allSettled([s.store.update(s.ctx, s.loads, load.id, 1, { [photos]: [file] }), sweep()]);
    expect(swept.status).toBe('fulfilled');
    await sweep();                                                  // whatever the first pass queued is gone by now
    if (save.status === 'fulfilled') {
      expect((save.value.values[photos] as AttachmentValue[]).map((f) => f.id)).toEqual([file]);
      expect([await s.h.files.exists(key), await fileIds(s.h)]).toEqual([true, [file]]);
    } else {
      expect(save.reason).toMatchObject({ code: 'invalid', fields: { [photos]: UNAVAILABLE } });
      expect([await s.h.files.exists(key), await fileIds(s.h)]).toEqual([false, []]);
      expect((await s.store.get(s.ctx, s.loads, load.id)).version).toBe(1);
    }
    expect(await queuedIds(s.h)).toEqual([]);
    await s.store.delete(s.ctx, s.loads, load.id);
    await sweep();
  }
});

test('deleting a field, a table or an app ends, after the sweep, with their blobs gone and every other blob in place', async () => {
  const { s, photos, put, sweep } = await setup();
  const unitPhotos = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Photos', type: 'attachment' })).id;
  const tickets = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const inPhotos = await put({ recordId: '1', thumb: jpeg(500) });
  const inTickets = await put({ fieldId: tickets, recordId: '1' });
  const ofUnit = await put({ tableId: s.units.id, fieldId: unitPhotos, recordId: '1' });
  const keys = (...ids: string[]) => ids.map((id) => fileKey(s.ctx.accountId, id)).sort();
  await deleteField(s.h.pool, s.ctx, photos);
  await sweep();
  expect(await blobNames(s.h)).toEqual(keys(inTickets, ofUnit));
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  await sweep();
  expect(await blobNames(s.h)).toEqual(keys(ofUnit));
  await deleteApp(s.h.pool, s.ctx.appId);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  expect(inPhotos).not.toBe(inTickets);
});

test('the sweeper runs at once and then on its interval, never two runs at a time, through a run that fails, and stops when told', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const runs: { finish(): void; fail(): void }[] = [];
    const sweeper = startSweeper(() => new Promise<void>((resolve, reject) => {
      runs.push({ finish: resolve, fail: () => reject(new Error('the database is away')) });
    }), 1000);
    expect(runs).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(runs).toHaveLength(1);                 // the first is still going, so none started beside it
    runs[0]!.fail();
    await vi.waitFor(() => {
      vi.advanceTimersByTime(1000);
      expect(runs).toHaveLength(2);               // a failed run does not stop the next
    });
    let stopped = false;
    const stopping = sweeper.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);                  // it waits for the run in progress
    runs[1]!.finish();
    await stopping;
    vi.advanceTimersByTime(5000);
    expect(runs).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

/** A promise the test resolves when it chooses. */
function gate() {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release: () => release() };
}

/** The store as it is, but for what `remove` does in place of its delete. */
const deletingWith = (store: FileStore, remove: (key: string) => Promise<void>): FileStore => ({
  put: (key, bytes, max) => store.put(key, bytes, max),
  get: (key) => store.get(key),
  exists: (key) => store.exists(key),
  delete: remove,
});

/** The file id a key was made from. */
const idOfKey = (key: string): string => key.split('/')[1]!.replace(/\.thumb$/, '');

/** How many statements on this database are waiting for a lock another transaction holds. */
const lockWaits = async (h: Harness): Promise<number> => (await h.pool.query<{ n: number }>(
  `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n;

/** Makes the first statement whose text matches fail with `err`, whichever way it was sent. */
function failFirst(pattern: RegExp, err: Error) {
  const query = pg.Client.prototype.query;
  let armed = true;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (armed && pattern.test(text)) {
      armed = false;
      const callback = args[args.length - 1];
      if (typeof callback === 'function') return void queueMicrotask(() => (callback as (e: Error) => void)(err));
      return Promise.reject(err);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
}

test('the expiry looks again under the file\'s lock: a save that attached it first keeps it, bytes and all', async () => {
  const { s, photos, base, put, sweep } = await setup();
  const load = await s.store.create(s.ctx, s.loads, base);
  const file = await put({ ageHours: 25 });
  const saving = await s.h.pool.connect();
  let swept: Promise<SweepResult> | undefined;
  try {
    await saving.query('begin');
    expect(await setRecordFiles(saving, { accountId: s.ctx.accountId, userId: s.ctx.userId }, s.loads.id, load.id, { [photos]: [file] }))
      .toEqual({});
    // The sweep found the file pending, as it was before the save commits, and waits for the save's lock on its row.
    swept = sweep();
    await vi.waitFor(async () => expect(await lockWaits(s.h)).toBe(1), { timeout: 5000 });
    await saving.query('commit');
    expect(await swept).toEqual({ expired: 0, removed: 0, failed: 0 });
  } finally {
    await saving.query('rollback').catch(() => undefined);
    saving.release();
    await swept?.catch(() => undefined);
  }
  expect([await fileIds(s.h), await queuedIds(s.h), await s.h.files.exists(fileKey(s.ctx.accountId, file))]).toEqual([[file], [], true]);
});

test(`an upload recorded while a sweep runs, ${ROUNDS} times, is kept with its bytes or refused with nothing left; never a row without bytes`, async () => {
  const { s, photos, sweep } = await setup();
  const url = `/api/tables/${s.loads.id}/fields/${photos}/files`;
  const key = (id: string) => fileKey(s.ctx.accountId, id);
  // A claim already due, one due within the hour, and one as the upload made it.
  const dueIn = [`- interval '1 minute'`, `+ interval '30 minutes'`, null];
  for (let i = 0; i < ROUNDS; i++) {
    const hold = gate();
    const up = streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 200_000, hold: hold.held });
    const sent = s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, ...up.headers }, payload: up.payload });
    try {
      await vi.waitFor(async () => expect(await queuedIds(s.h)).toHaveLength(1), { timeout: 5000 });
      const shift = dueIn[i % dueIn.length];
      if (shift) await s.h.pool.query(`update core.file_removals set not_before = now() ${shift}`);
      hold.release();
      const [res, swept] = await Promise.all([sent, sweep()]);
      const recorded = await fileIds(s.h);
      // Every file recorded has its bytes, at every round's end.
      for (const id of recorded) expect(await s.h.files.exists(key(id))).toBe(true);
      if (shift) {
        expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: STORE_UNAVAILABLE } }]);
        expect(recorded).toEqual([]);
      } else {
        expect(res.statusCode).toBe(201);
        expect(recorded).toEqual([res.json().id]);
        expect(swept).toEqual({ expired: 0, removed: 0, failed: 0 });
      }
      // Nothing stray: what the next sweep leaves is the recorded file's bytes and an empty queue.
      await sweep();
      expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([recorded.map(key), []]);
      await s.h.pool.query('delete from core.files');
      await sweep();
      expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
    } finally {
      hold.release();
      await sent.catch(() => undefined);
    }
  }
});

test('a sweep that removes the bytes and then fails to commit leaves the claim, and that claim is never recorded', async () => {
  const { s, photos, sweep } = await setup();
  const accountId = s.ctx.accountId;
  /** An upload's claim, its bytes stored, that has fallen due. */
  const dueClaim = async () => {
    const id = randomUUID();
    await claimUpload(s.h.pool, accountId, id, quiet);
    await s.h.files.put(fileKey(accountId, id), Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
    await s.h.pool.query(`update core.file_removals set not_before = now() - interval '1 minute' where file_id = $1`, [id]);
    return id;
  };
  const record = (id: string) => addPendingFile(s.h.pool, {
    id, accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: s.ctx.userId,
    name: 'ticket.jpg', contentType: 'image/jpeg', size: 2048, sha256: 'a'.repeat(64), hasThumb: false,
  }, FILE_LIMITS.maxFileBytes * 10, quiet, { claimed: true });

  const lost = await dueClaim();
  failFirst(/^commit$/, new Error('Connection terminated unexpectedly'));
  await expect(sweep()).rejects.toThrow('Connection terminated unexpectedly');
  vi.restoreAllMocks();
  // The claim is back, unlocked, and its bytes are gone.
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[lost], []]);
  await expect(record(lost)).rejects.toBeInstanceOf(ClaimGone);
  expect(await fileIds(s.h)).toEqual([]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });

  // The same when the store removes the bytes and then answers that it could not.
  const misreported = await dueClaim();
  const removesThenFails = deletingWith(s.h.files, async (key) => {
    await s.h.files.delete(key);
    throw new Error('EIO: i/o error, unlink');
  });
  expect(await sweep(removesThenFails)).toEqual({ expired: 0, removed: 0, failed: 1 });
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[misreported], []]);
  await expect(record(misreported)).rejects.toBeInstanceOf(ClaimGone);
  expect(await fileIds(s.h)).toEqual([]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect(await queuedIds(s.h)).toEqual([]);
});

test('a long queue is worked through 200 rows at a time, each batch committed on its own and holding only its own rows', async () => {
  const { s, sweep } = await setup();
  const total = 10_000;
  await s.h.pool.query(
    `insert into core.file_removals (file_id, account_id, not_before)
     select gen_random_uuid(), $1, now() - interval '1 minute' from generate_series(1, $2::int)`, [s.ctx.accountId, total]);
  /** At the first delete of each batch: how many rows are still queued, and how many another transaction could lock. */
  const seen: { queued: number; free: number }[] = [];
  let deletes = 0;
  const watched = deletingWith(s.h.files, async (key) => {
    if (deletes++ % 400 === 0) {
      const c = await s.h.pool.connect();
      try {
        await c.query('begin');
        const queued = (await c.query<{ n: number }>('select count(*)::int as n from core.file_removals')).rows[0]!.n;
        const free = (await c.query<{ n: number }>(
          'select count(*)::int as n from (select 1 from core.file_removals for update skip locked) q')).rows[0]!.n;
        seen.push({ queued, free });
      } finally {
        await c.query('rollback');
        c.release();
      }
    }
    await s.h.files.delete(key);
  });
  expect(await sweep(watched)).toEqual({ expired: 0, removed: total, failed: 0 });
  expect(seen).toEqual(Array.from({ length: total / 200 }, (_, i) => ({ queued: total - 200 * i, free: total - 200 * (i + 1) })));
  expect(await queuedIds(s.h)).toEqual([]);
});

test('two sweeps at once, as two servers would run them, take different rows and remove each blob once', async () => {
  const { s, sweep } = await setup();
  await s.h.pool.query(
    `insert into core.file_removals (file_id, account_id, not_before)
     select gen_random_uuid(), $1, now() - interval '1 minute' from generate_series(1, 1000)`, [s.ctx.accountId]);
  const deleted = new Map<string, number>();
  const counting = (key: string) => {
    deleted.set(key, (deleted.get(key) ?? 0) + 1);
    return s.h.files.delete(key);
  };
  // The first sweep holds its first batch until the second has begun on rows of its own.
  const second = gate();
  let firstHeld = false;
  const first = deletingWith(s.h.files, async (key) => {
    if (!firstHeld) {
      firstHeld = true;
      await second.held;
    }
    await counting(key);
  });
  const other = deletingWith(s.h.files, async (key) => {
    second.release();
    await counting(key);
  });
  try {
    const [a, b] = await Promise.all([sweep(first), sweep(other)]);
    expect(a.removed + b.removed).toBe(1000);
    expect([a.removed, b.removed].every((n) => n > 0)).toBe(true);
    expect([deleted.size, [...deleted.values()].every((n) => n === 1)]).toEqual([2000, true]);
    expect(await queuedIds(s.h)).toEqual([]);
  } finally {
    second.release();
  }
});

test('rows whose bytes keep failing are tried once in a pass, and the rows after them are still reached', async () => {
  const { s, sweep } = await setup();
  const failing = new Set((await s.h.pool.query<{ file_id: string }>(
    `insert into core.file_removals (file_id, account_id, not_before)
     select gen_random_uuid(), $1, now() - interval '2 minutes' from generate_series(1, 450) returning file_id`, [s.ctx.accountId]))
    .rows.map((r) => r.file_id));
  await s.h.pool.query(
    `insert into core.file_removals (file_id, account_id, not_before)
     select gen_random_uuid(), $1, now() - interval '1 minute' from generate_series(1, 10)`, [s.ctx.accountId]);
  let deletes = 0;
  const stuck = deletingWith(s.h.files, async (key) => {
    deletes += 1;
    if (failing.has(idOfKey(key))) throw new Error('EBUSY: resource busy');
    await s.h.files.delete(key);
  });
  const reported: string[] = [];
  const log: FilesLog = { warn: () => undefined, error: (details) => { reported.push(details.fileId); } };
  expect(await sweep(stuck, log)).toEqual({ expired: 0, removed: 10, failed: 450 });
  expect(deletes).toBe(2 * 460);
  expect(reported.sort()).toEqual([...failing].sort());
  expect(await queuedIds(s.h)).toEqual([...failing].sort());
});

test('a pass over thousands of failing rows looks at each once, two store calls a row, binding a bounded number of values', async () => {
  const { s, sweep } = await setup();
  const total = 3000;
  await s.h.pool.query(
    `insert into core.file_removals (file_id, account_id, not_before)
     select gen_random_uuid(), $1, now() - make_interval(secs => g) from generate_series(1, $2::int) g`, [s.ctx.accountId, total]);
  let deletes = 0;
  const failing = deletingWith(s.h.files, async () => {
    deletes += 1;
    throw new Error('EIO: i/o error, unlink');
  });
  const bound: unknown[][] = [];
  const query = pg.Client.prototype.query;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    if (Array.isArray(args[1])) bound.push(args[1]);
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  expect(await sweep(failing)).toEqual({ expired: 0, removed: 0, failed: total });
  vi.restoreAllMocks();
  expect(deletes).toBe(2 * total);
  // One expiry, then a batch select for each 200 rows and the empty one that ends the pass; none binds more than three
  // values, and no list grows with the pass.
  expect(bound).toHaveLength(1 + total / 200 + 1);
  expect(Math.max(...bound.map((values) => values.length))).toBeLessThanOrEqual(3);
  expect(bound.flat().some((value) => Array.isArray(value))).toBe(false);
  expect(await queuedIds(s.h)).toHaveLength(total);
});

test('a sweeper told to stop finishes the batch it is in, commits it, and starts no other', async () => {
  const { s } = await setup();
  await s.h.pool.query(
    `insert into core.file_removals (file_id, account_id, not_before)
     select gen_random_uuid(), $1, now() - interval '1 minute' from generate_series(1, 1000)`, [s.ctx.accountId]);
  const inBatch = gate();
  const held = gate();
  let deletes = 0;
  const gated = deletingWith(s.h.files, async (key) => {
    deletes += 1;
    if (deletes === 1) {
      inBatch.release();
      await held.held;
    }
    await s.h.files.delete(key);
  });
  const results: SweepResult[] = [];
  const sweeper = startSweeper(async (signal) => { results.push(await sweepOnce(s.h.pool, gated, quiet, { signal })); }, 60_000);
  let stopped = false;
  try {
    await inBatch.held;
    const stopping = sweeper.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    held.release();
    await stopping;
  } finally {
    held.release();
    await sweeper.stop();
  }
  expect(results).toEqual([{ expired: 0, removed: 200, failed: 0 }]);
  expect(deletes).toBe(400);
  expect(await queuedIds(s.h)).toHaveLength(800);
});

test('the bytes of an account that is gone are still removed, by the key its queue rows give', async () => {
  const { s, put, sweep } = await setup();
  const file = await put({ recordId: '1', thumb: jpeg(500) });
  await s.h.pool.query('delete from core.accounts where id = $1', [s.ctx.accountId]);
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [file]]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
});

test('a pending file expired while its claim is somehow still queued is removed in the same pass', async () => {
  const { s, put, sweep } = await setup();
  const file = await put({ ageHours: 25 });
  await s.h.pool.query(`insert into core.file_removals (file_id, account_id, not_before) values ($1, $2, now() + interval '20 hours')`,
    [file, s.ctx.accountId]);
  expect(await sweep()).toEqual({ expired: 1, removed: 1, failed: 0 });
  expect([await fileIds(s.h), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
});

test('a database error ends the pass, answered and logged as the store answers it, and the next pass carries on', async () => {
  const { s, put, sweep } = await setup();
  const file = await put({ ageHours: 25 });
  const warned: [object, string][] = [];
  const log: FilesLog = { warn: (details, message) => { warned.push([details, message]); }, error: () => undefined };

  failFirst(/delete from core\.files/, Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
  await expect(sweep(s.h.files, log)).rejects.toMatchObject({ code: 'busy' });
  vi.restoreAllMocks();
  expect(warned).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'file sweep answered busy']]);
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[file], []]);

  // An error the store has no answer for ends the pass as it is, and is logged too.
  failFirst(/for update skip locked/, Object.assign(new Error('connection failure'), { code: '08006' }));
  await expect(sweep(s.h.files, log)).rejects.toMatchObject({ code: '08006' });
  vi.restoreAllMocks();
  expect(warned[1]).toEqual([{ pgCode: '08006', pgMessage: 'connection failure' }, 'file sweep failed']);
  // The first statement went through: the file left core.files and waits in the queue for the next pass.
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [file]]);
  expect(await sweep(s.h.files, log)).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
  expect(warned).toHaveLength(2);
});

test('the sweeper\'s timer never keeps the process alive, a run that throws before it starts does not stop it, and stop ends it', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    let runs = 0;
    const sweeper = startSweeper(() => {
      runs += 1;
      throw new Error('the pool is closed');
    }, 1000);
    expect(runs).toBe(1);
    await vi.waitFor(() => {
      vi.advanceTimersByTime(1000);
      expect(runs).toBeGreaterThanOrEqual(2);
    });
    await sweeper.stop();
    const before = runs;
    vi.advanceTimersByTime(5000);
    expect(runs).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
  const intervals = vi.spyOn(globalThis, 'setInterval');
  const idle = startSweeper(async () => undefined, 60_000);
  try {
    expect((intervals.mock.results[0]!.value as NodeJS.Timeout).hasRef()).toBe(false);
  } finally {
    await idle.stop();
  }
});
