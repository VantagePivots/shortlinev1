import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { trackHarnesses } from './harness.js';
import { AppError } from '../src/errors.js';
import { fileKey } from '../src/tenant/names.js';
import { blobNames, jpeg } from './files.js';

const makeHarness = trackHarnesses();

test('health check reaches the database', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'GET', url: '/api/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
});
test('the health check has a connection of its own: it answers while every connection of the pool is taken', async () => {
  const h = await makeHarness();
  const taken = await Promise.all(Array.from({ length: 10 }, () => h.pool.connect()));
  try {
    expect((await h.app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
  } finally {
    for (const c of taken) c.release();
  }
});

test('a database that does not answer is a 503 in words', async () => {
  const h = await makeHarness();
  await h.health.close();
  const res = await h.app.inject({ method: 'GET', url: '/api/health' });
  expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: "The database can't be reached right now." } }]);
});

test('unknown AppError codes map to their status', async () => {
  const h = await makeHarness();
  h.app.get('/boom', async () => { throw new AppError('conflict', 'Taken'); });
  const res = await h.app.inject({ method: 'GET', url: '/boom' });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toEqual({ error: { code: 'conflict', message: 'Taken' } });
});

test('busy answers 503 so a client knows trying again may work', async () => {
  const h = await makeHarness();
  h.app.get('/busy', async () => { throw new AppError('busy', 'Someone else is changing this app. Try again.'); });
  const res = await h.app.inject({ method: 'GET', url: '/busy' });
  expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }]);
});

test('each harness has a files directory of its own, which goes when the harness closes', async () => {
  const a = await makeHarness();
  const b = await makeHarness();
  expect(a.filesDir).not.toBe(b.filesDir);
  const key = fileKey('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
  await a.files.put(key, Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
  expect(await blobNames(a)).toEqual([key]);
  expect(await blobNames(b)).toEqual([]);
  // Closed here to see the directory go; the tracker's close afterwards does nothing more.
  await a.close();
  await b.close();
  await expect(stat(a.filesDir)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(b.filesDir)).rejects.toMatchObject({ code: 'ENOENT' });
});
