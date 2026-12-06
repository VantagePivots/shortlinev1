import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FilesLog } from '../src/files/meta.js';
import { sweepOnce } from '../src/files/sweeper.js';
import { addField } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, expectFilesAgree, fileIds, jpeg, queuedIds, upload } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };

test('one file\'s whole life over HTTP: uploaded, attached by a new record, read, cleared and swept, the store agreeing at each step', async () => {
  const s = await buildHauling(makeHarness);
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    s.h.app.inject({ method, url, headers: { cookie: s.cookie }, ...(payload ? { payload } : {}) });
  await expectFilesAgree(s.h);

  // Uploaded: a pending file with its bytes and its thumbnail, and no claim left.
  const bytes = jpeg(5000);
  const sent = await upload(s.h, s.cookie, s.loads.id, photos, { name: 'ticket.jpg', bytes }, jpeg(900));
  expect(sent.statusCode).toBe(201);
  const id: string = sent.json().id;
  const keys = [fileKey(s.ctx.accountId, id), thumbKey(s.ctx.accountId, id)].sort();
  expect([await fileIds(s.h), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[id], keys, []]);
  await expectFilesAgree(s.h);

  // Attached by a new record, with the id as the upload gave it.
  const created = await call('POST', `/api/tables/${s.loads.id}/records`,
    { values: { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [photos]: [id] } });
  expect(created.statusCode).toBe(201);
  const record = created.json();
  expect(record.values[photos]).toEqual([sent.json()]);
  const attached = await s.h.pool.query<{ record_id: string }>('select record_id::text from core.files where id = $1', [id]);
  expect(attached.rows).toEqual([{ record_id: String(record.id) }]);
  await expectFilesAgree(s.h);

  // Read back, byte for byte, and its thumbnail.
  const read = await call('GET', `/api/files/${id}`);
  expect([read.statusCode, Buffer.compare(read.rawPayload, Buffer.from(bytes))]).toEqual([200, 0]);
  expect((await call('GET', `/api/files/${id}/thumb`)).statusCode).toBe(200);
  await expectFilesAgree(s.h);

  // Cleared: the row goes and the bytes wait on the queue for the sweep.
  const cleared = await call('PATCH', `/api/tables/${s.loads.id}/records/${record.id}`, { version: record.version, values: { [photos]: [] } });
  expect([cleared.statusCode, cleared.json().values[photos]]).toEqual([200, []]);
  expect([await fileIds(s.h), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], keys, [id]]);
  expect((await call('GET', `/api/files/${id}`)).statusCode).toBe(404);
  await expectFilesAgree(s.h);

  // Swept: nothing is left of it.
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await fileIds(s.h), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  await expectFilesAgree(s.h);
});

test('the agreement check fails on a row without its bytes and on bytes with neither a row nor a place in the queue', async () => {
  const s = await buildHauling(makeHarness);
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const sent = await upload(s.h, s.cookie, s.loads.id, photos, { name: 'ticket.jpg', bytes: jpeg(5000) }, jpeg(900));
  const id: string = sent.json().id;
  await expectFilesAgree(s.h);
  await s.h.files.delete(thumbKey(s.ctx.accountId, id));
  await expect(expectFilesAgree(s.h)).rejects.toThrow();
  await s.h.pool.query('update core.files set has_thumb = false where id = $1', [id]);
  await expectFilesAgree(s.h);
  const stray = randomUUID();
  await s.h.files.put(fileKey(s.ctx.accountId, stray), Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
  await expect(expectFilesAgree(s.h)).rejects.toThrow();
  await s.h.pool.query('insert into core.file_removals (file_id, account_id) values ($1, $2)', [stray, s.ctx.accountId]);
  await expectFilesAgree(s.h);
});
