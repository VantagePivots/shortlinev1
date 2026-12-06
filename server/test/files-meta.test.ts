import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import pg from 'pg';
import { AppError } from '../src/errors.js';
import { STORE_UNAVAILABLE } from '@shortline/shared/files';
import { abandonUpload, accountFileBytes, addPendingFile, claimUpload, ClaimGone, type FilesLog, type NewFile } from '../src/files/meta.js';
import type { FileStore } from '../src/files/store.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, fileIds, jpeg, queuedIds, storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const FULL = { code: 'invalid', message: "This account's file storage is full" };

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  return { s, ticket };
}
const newFile = (s: Hauling, fieldId: string, size = 1024, extra: Partial<NewFile> = {}): NewFile => ({
  id: randomUUID(), accountId: s.ctx.accountId, tableId: s.loads.id, fieldId, uploadedBy: s.ctx.userId,
  name: 'ticket.jpg', contentType: 'image/jpeg', size, sha256: 'a'.repeat(64), hasThumb: false, ...extra });

test('a pending file is recorded and its claim dropped together', async () => {
  const { s, ticket } = await setup();
  const file = newFile(s, ticket, 2048, { name: 'North 40.jpg', hasThumb: true });
  await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
  const claim = await s.h.pool.query(`select file_id, account_id, not_before > now() + interval '23 hours' as later from core.file_removals`);
  expect(claim.rows).toEqual([{ file_id: file.id, account_id: s.ctx.accountId, later: true }]);
  expect(await fileIds(s.h)).toEqual([]);
  expect(await addPendingFile(s.h.pool, file, 10_000, quiet))
    .toEqual({ id: file.id, name: 'North 40.jpg', size: 2048, contentType: 'image/jpeg', hasThumb: true });
  const { rows } = await s.h.pool.query('select record_id, attached_at, uploaded_by, table_id, field_id, sha256 from core.files where id = $1', [file.id]);
  expect(rows).toEqual([{ record_id: null, attached_at: null, uploaded_by: s.ctx.userId, table_id: s.loads.id, field_id: ticket, sha256: 'a'.repeat(64) }]);
  expect(await queuedIds(s.h)).toEqual([]);
  expect(await accountFileBytes(s.h.pool, s.ctx.accountId)).toBe(2048);
});

test('an account\'s files, attached and pending, may total its quota and no more; another account\'s do not count', async () => {
  const { s, ticket } = await setup();
  const other = await buildHauling(async () => s.h);
  const theirs = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  await addPendingFile(s.h.pool, newFile(other, theirs, 2500), 3000, quiet);
  await addPendingFile(s.h.pool, newFile(s, ticket, 1024), 3000, quiet);
  await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: ticket, uploadedBy: s.ctx.userId, recordId: '1', bytes: jpeg(1024) });
  const over = newFile(s, ticket, 953);
  await claimUpload(s.h.pool, s.ctx.accountId, over.id, quiet);
  await expect(addPendingFile(s.h.pool, over, 3000, quiet)).rejects.toMatchObject(FULL);
  expect(await fileIds(s.h)).not.toContain(over.id);
  expect(await queuedIds(s.h)).toEqual([over.id]);
  await addPendingFile(s.h.pool, newFile(s, ticket, 952), 3000, quiet);
  expect([await accountFileBytes(s.h.pool, s.ctx.accountId), await accountFileBytes(s.h.pool, other.ctx.accountId)]).toEqual([3000, 2500]);
});

test('ten uploads finishing at once never pass the quota', async () => {
  const { s, ticket } = await setup();
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => addPendingFile(s.h.pool, newFile(s, ticket, 1024), 5 * 1024, quiet)));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject(FULL);
  expect(await accountFileBytes(s.h.pool, s.ctx.accountId)).toBe(5 * 1024);
});

test('a file whose field was deleted while it uploaded is not found, and nothing is recorded', async () => {
  const { s, ticket } = await setup();
  const file = newFile(s, ticket);
  await deleteField(s.h.pool, s.ctx, ticket);
  await expect(addPendingFile(s.h.pool, file, 10_000, quiet)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  await expect(addPendingFile(s.h.pool, { ...newFile(s, ticket), accountId: randomUUID() }, 10_000, quiet)).rejects.toMatchObject({ code: 'not_found' });
  expect(await fileIds(s.h)).toEqual([]);
});

test('an abandoned upload leaves no blob and no claim; a blob that cannot be removed leaves its claim due, and that is reported', async () => {
  const { s } = await setup();
  const put = (key: string) => s.h.files.put(key, Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
  const first = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, first, quiet);
  await put(fileKey(s.ctx.accountId, first));
  await put(thumbKey(s.ctx.accountId, first));
  await abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, first, quiet);
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);

  const second = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, second, quiet);
  await put(fileKey(s.ctx.accountId, second));
  const stuck: FileStore = {
    put: (key, bytes, max) => s.h.files.put(key, bytes, max),
    get: (key) => s.h.files.get(key),
    exists: (key) => s.h.files.exists(key),
    delete: async () => { throw new Error('the disk is gone'); },
  };
  const reported: [object, string][] = [];
  const log: FilesLog = { warn: () => undefined, error: (details, message) => { reported.push([details, message]); } };
  await abandonUpload(s.h.pool, stuck, s.ctx.accountId, second, log);
  expect((await s.h.pool.query('select file_id, not_before <= now() as due from core.file_removals')).rows).toEqual([{ file_id: second, due: true }]);
  expect(reported[0]).toEqual([{ fileId: second, reason: 'the disk is gone' }, 'file blob not removed']);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, second)]);
});

// ---- Beyond the brief: the recorded file's bytes, the account boundary, cut-off statements and races.

const putBlob = (s: Hauling, key: string) => s.h.files.put(key, Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
const CUT_OFF = { code: '57014', message: 'canceling statement due to statement timeout' };
const TOO_SLOW = { code: 'busy', message: 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.' };

/** Every statement whose text matches is answered with a cut-off, on pool and transaction clients alike; the rest run. */
function cutOff(match: RegExp): { seen: string[] } {
  const query = pg.Client.prototype.query;
  const seen: string[] = [];
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (match.test(text)) {
      seen.push(text);
      const err = Object.assign(new Error(CUT_OFF.message), { code: CUT_OFF.code });
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        queueMicrotask(() => (callback as (e: Error) => void)(err));
        return undefined;
      }
      return Promise.reject(err);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
  return { seen };
}

function warnings(): { log: FilesLog; lines: [object, string][]; errors: [object, string][] } {
  const lines: [object, string][] = [];
  const errors: [object, string][] = [];
  return { lines, errors, log: { warn: (d, m) => { lines.push([d, m]); }, error: (d, m) => { errors.push([d, m]); } } };
}

test('abandoning an upload whose file was recorded leaves both of its blobs', async () => {
  const { s, ticket } = await setup();
  const file = newFile(s, ticket, 2048, { hasThumb: true });
  await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
  await putBlob(s, fileKey(s.ctx.accountId, file.id));
  await putBlob(s, thumbKey(s.ctx.accountId, file.id));
  await addPendingFile(s.h.pool, file, 10_000, quiet);
  const deletes = vi.spyOn(s.h.files, 'delete');
  await abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, file.id, quiet);
  expect(deletes).not.toHaveBeenCalled();
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, file.id), thumbKey(s.ctx.accountId, file.id)].sort());
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[file.id], []]);
});

test('another account\'s id touches neither the claim, the blobs nor the tables of this one', async () => {
  const { s, ticket } = await setup();
  const other = await buildHauling(async () => s.h);
  const file = newFile(s, ticket);
  await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
  await putBlob(s, fileKey(s.ctx.accountId, file.id));
  // Their account abandoning this id: the claim is not theirs, so nothing of this account's is deleted.
  await abandonUpload(s.h.pool, s.h.files, other.ctx.accountId, file.id, quiet);
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[fileKey(s.ctx.accountId, file.id)], [file.id]]);
  // Their account recording a file in this account's table and field: not found, nothing recorded, the claim stays.
  await expect(addPendingFile(s.h.pool, { ...file, accountId: other.ctx.accountId }, 10_000, quiet))
    .rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  // A field of another table, or a field that is not an attachment, is not found either.
  await expect(addPendingFile(s.h.pool, { ...file, tableId: s.trucks.id }, 10_000, quiet)).rejects.toMatchObject({ code: 'not_found' });
  await expect(addPendingFile(s.h.pool, { ...file, fieldId: s.f.notes }, 10_000, quiet)).rejects.toMatchObject({ code: 'not_found' });
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [file.id]]);
  // A claim made in their account for an id is not this account's claim to drop.
  const theirs = randomUUID();
  await claimUpload(s.h.pool, other.ctx.accountId, theirs, quiet);
  await expect(addPendingFile(s.h.pool, newFile(s, ticket, 1024, { id: theirs }), 10_000, quiet)).resolves.toMatchObject({ id: theirs });
  expect(await queuedIds(s.h)).toEqual([file.id, theirs].sort());
});

test('a cut-off claim is busy, logged, and leaves nothing', async () => {
  const { s } = await setup();
  const w = warnings();
  const cut = cutOff(/insert into core\.file_removals/);
  await expect(claimUpload(s.h.pool, s.ctx.accountId, randomUUID(), w.log)).rejects.toMatchObject(TOO_SLOW);
  vi.restoreAllMocks();
  expect(cut.seen).toHaveLength(1);
  expect(w.lines).toEqual([[{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'files answered busy']]);
  expect(await queuedIds(s.h)).toEqual([]);
});

test('a pending file cut off at any of its statements is busy and leaves its claim, with nothing recorded', async () => {
  const { s, ticket } = await setup();
  for (const match of [/for no key update/, /sum\(size_bytes\)/, /insert into core\.files/, /delete from core\.file_removals/]) {
    const file = newFile(s, ticket);
    await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
    const w = warnings();
    const cut = cutOff(match);
    try {
      const failed = await addPendingFile(s.h.pool, file, 10_000, w.log).then(() => null, (err: unknown) => err);
      expect(failed).toBeInstanceOf(AppError);
      expect(failed).toMatchObject(TOO_SLOW);
    } finally {
      vi.restoreAllMocks();
    }
    expect(cut.seen).toHaveLength(1);
    expect(w.lines).toEqual([[{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'files answered busy']]);
    expect(await fileIds(s.h)).toEqual([]);
    expect(await queuedIds(s.h)).toContain(file.id);
  }
  // The connections that were cut off are usable afterwards.
  const file = newFile(s, ticket);
  await expect(addPendingFile(s.h.pool, file, 10_000, quiet)).resolves.toMatchObject({ id: file.id });
});

test('an abandon that cannot read its claim deletes nothing; one cut off after the blobs went leaves the claim; neither throws', async () => {
  const { s } = await setup();
  const id = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, id, quiet);
  await putBlob(s, fileKey(s.ctx.accountId, id));
  await putBlob(s, thumbKey(s.ctx.accountId, id));

  let w = warnings();
  cutOff(/select 1 from core\.file_removals/);
  const deletes = vi.spyOn(s.h.files, 'delete');
  await expect(abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, id, w.log)).resolves.toBeUndefined();
  expect(deletes).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  expect(w.lines).toEqual([[{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'files answered busy']]);
  expect([(await blobNames(s.h)).length, await queuedIds(s.h)]).toEqual([2, [id]]);

  w = warnings();
  cutOff(/delete from core\.file_removals/);
  await expect(abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, id, w.log)).resolves.toBeUndefined();
  vi.restoreAllMocks();
  expect(w.lines).toEqual([[{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'files answered busy']]);
  // The blobs are gone and the claim waits for the sweep, which finds nothing left to remove.
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [id]]);

  // The store and the database failing together: still no throw, and the blob is reported.
  const again = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, again, quiet);
  await putBlob(s, fileKey(s.ctx.accountId, again));
  w = warnings();
  vi.spyOn(s.h.files, 'delete').mockRejectedValue(new Error('the disk is gone'));
  cutOff(/update core\.file_removals/);
  await expect(abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, again, w.log)).resolves.toBeUndefined();
  vi.restoreAllMocks();
  expect(w.errors).toEqual([[{ fileId: again, reason: 'the disk is gone' }, 'file blob not removed']]);
  expect(w.lines).toEqual([[{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'files answered busy']]);
  expect(await queuedIds(s.h)).toEqual([id, again].sort());

  // Ids that could never be keys, and a database that is gone, are not thrown either.
  await expect(abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, 'not-an-id', quiet)).resolves.toBeUndefined();
  vi.spyOn(s.h.pool, 'query').mockRejectedValue(new Error('the database is gone'));
  await expect(abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, again, quiet)).resolves.toBeUndefined();
});

test('uploads finishing together, round after round, admit exactly as many as fit and refuse the rest plainly', async () => {
  const { s, ticket } = await setup();
  const rounds = 25;
  const each = 7;
  const fit = 3;
  let used = 0;
  for (let round = 0; round < rounds; round += 1) {
    const quota = used + fit * 1000 + 999;
    const results = await Promise.allSettled(Array.from({ length: each }, () => addPendingFile(s.h.pool, newFile(s, ticket, 1000), quota, quiet)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(fit);
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(r.reason).toBeInstanceOf(AppError);
        expect(r.reason).toMatchObject(FULL);
      }
    }
    used += fit * 1000;
    expect(await accountFileBytes(s.h.pool, s.ctx.accountId)).toBe(used);
  }
});

/** One upload racing one design delete: the upload is recorded and then cascaded away with its blob queued, or it is not found and its claim stays. */
async function raceDelete(s: Hauling, tableId: string, fieldId: string, remove: () => Promise<void>): Promise<'recorded' | 'not found'> {
  const file = { ...newFile(s, fieldId), tableId };
  await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
  const [added, removed] = await Promise.allSettled([addPendingFile(s.h.pool, file, 1e12, quiet), remove()]);
  expect(removed).toEqual({ status: 'fulfilled', value: undefined });
  expect(await fileIds(s.h)).not.toContain(file.id);
  expect((await s.h.pool.query('select count(*)::int as n from core.files where field_id = $1', [fieldId])).rows[0].n).toBe(0);
  expect(await queuedIds(s.h)).toContain(file.id);
  if (added.status === 'fulfilled') return 'recorded';
  expect(added.reason).toBeInstanceOf(AppError);
  expect(added.reason).toMatchObject({ code: 'not_found', message: 'Not found' });
  return 'not found';
}

test('an upload finishing while its field is deleted is recorded then cascaded away, or not found; never a raw error', async () => {
  const { s } = await setup();
  const seen = { recorded: 0, 'not found': 0 };
  for (let round = 0; round < 30; round += 1) {
    const field = (await addField(s.h.pool, s.ctx, s.loads.id, { name: `Photos ${round}`, type: 'attachment' })).id;
    seen[await raceDelete(s, s.loads.id, field, () => deleteField(s.h.pool, s.ctx, field))] += 1;
  }
  expect(seen.recorded + seen['not found']).toBe(30);
  // Every recorded file left a removal behind; no file row outlived its field.
  expect(await fileIds(s.h)).toEqual([]);
});

test('an upload finishing while its table is deleted is recorded then cascaded away, or not found; never a raw error', async () => {
  const { s } = await setup();
  for (let round = 0; round < 15; round += 1) {
    const table = await createTable(s.h.pool, s.ctx, `Tickets ${round}`);
    const field = (await addField(s.h.pool, s.ctx, table.id, { name: 'Photos', type: 'attachment' })).id;
    await raceDelete(s, table.id, field, () => deleteTable(s.h.pool, s.ctx, table.id));
  }
  expect(await fileIds(s.h)).toEqual([]);
});

test('a file recorded for a claim it no longer has is refused as the store being unavailable, and nothing is recorded', async () => {
  const { s, ticket } = await setup();
  const file = newFile(s, ticket);
  await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
  await s.h.pool.query('delete from core.file_removals where file_id = $1', [file.id]);
  const refused = await addPendingFile(s.h.pool, file, 10_000, quiet, { claimed: true }).then(() => null, (err: unknown) => err);
  expect(refused).toBeInstanceOf(ClaimGone);
  expect(refused).toMatchObject({ code: 'busy', message: STORE_UNAVAILABLE });
  expect([await fileIds(s.h), await queuedIds(s.h), await accountFileBytes(s.h.pool, s.ctx.accountId)]).toEqual([[], [], 0]);
  // Without a claim made for it (as the tests record files), the same file is recorded.
  await expect(addPendingFile(s.h.pool, file, 10_000, quiet)).resolves.toMatchObject({ id: file.id });
});

test('a claim another transaction holds is waited for: removed there, the file is refused; kept there, it is recorded', async () => {
  const { s, ticket } = await setup();
  const waiting = async () => (await s.h.pool.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n;
  for (const there of ['removed', 'kept'] as const) {
    const file = newFile(s, ticket);
    await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
    const other = await s.h.pool.connect();
    try {
      await other.query('begin');
      await other.query('select 1 from core.file_removals where file_id = $1 for update', [file.id]);
      const adding = addPendingFile(s.h.pool, file, 10_000, quiet, { claimed: true }).then((v) => v, (err: unknown) => err);
      await vi.waitFor(async () => expect(await waiting()).toBe(1), { timeout: 5000 });
      if (there === 'removed') await other.query('delete from core.file_removals where file_id = $1', [file.id]);
      await other.query('commit');
      const result = await adding;
      if (there === 'removed') {
        expect(result).toBeInstanceOf(ClaimGone);
        expect(await fileIds(s.h)).not.toContain(file.id);
      } else {
        expect(result).toEqual({ id: file.id, name: 'ticket.jpg', size: 1024, contentType: 'image/jpeg', hasThumb: false });
        expect(await fileIds(s.h)).toContain(file.id);
      }
      expect(await queuedIds(s.h)).toEqual([]);
    } finally {
      other.release();
    }
  }
});
