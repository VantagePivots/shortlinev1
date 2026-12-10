import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const dirs: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A web folder as the build leaves it, and the app serving it over the harness's database. */
async function served(env: Record<string, string> = {}) {
  const h = await makeHarness();
  const root = await mkdtemp(join(tmpdir(), 'tabulary-web-'));
  dirs.push(root);
  const dist = join(root, 'dist');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await mkdir(join(dist, 'pricing'), { recursive: true });
  await writeFile(join(dist, 'index.html'), '<title>Home</title>');
  await writeFile(join(dist, 'app.html'), '<title>App</title>');
  await writeFile(join(dist, 'pricing', 'index.html'), '<title>Pricing</title>');
  await writeFile(join(dist, 'assets', 'app-abc123.js'), 'console.log("x".repeat(2000));'.repeat(40));
  await writeFile(join(dist, 'robots.txt'), 'User-agent: *\n');
  await writeFile(join(dist, 'font.woff2'), Buffer.from([0, 1, 2, 3]));
  await writeFile(join(root, 'secret.txt'), 'outside the web folder');
  await symlink(join(root, 'secret.txt'), join(dist, 'link.txt'));
  const config = loadConfig({ DATABASE_URL: 'postgres://tabulary:x@localhost/x', TABULARY_DEV: '1', PAYMENTS: 'standin', WEB_DIR: dist, ...env });
  const app = buildApp({ pool: h.pool, mailer: h.mailer, config, files: h.files, mail: h.mail, billing: h.billing, health: h.health, reads: h.reads, signUpOpen: false });
  apps.push(app);
  return { app, dist };
}
const get = (app: FastifyInstance, url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });

test('the server gives the web app\'s files when WEB_DIR names them: a file, a folder\'s page, and the app for any other address', async () => {
  const { app } = await served();
  const home = await get(app, '/');
  expect([home.statusCode, home.body, home.headers['content-type']]).toEqual([200, '<title>Home</title>', 'text/html; charset=utf-8']);
  expect((await get(app, '/pricing')).body).toBe('<title>Pricing</title>');
  expect((await get(app, '/pricing/')).body).toBe('<title>Pricing</title>');
  for (const path of ['/apps', '/apps/7/tables', '/account', '/reset?token=abc']) expect([path, (await get(app, path)).body]).toEqual([path, '<title>App</title>']);
  expect([(await get(app, '/robots.txt')).headers['content-type'], (await get(app, '/font.woff2')).headers['content-type']]).toEqual(['text/plain; charset=utf-8', 'font/woff2']);
  // A name with an extension that is not there is not found, not the app.
  expect((await get(app, '/assets/gone.js')).statusCode).toBe(404);
});

test('what a person is told about the files: caching, no framing, https only, and a gzip copy for those that take it', async () => {
  const { app } = await served({ TABULARY_DEV: '', PUBLIC_URL: 'https://tabulary.example.net', DATABASE_URL: 'postgres://tabulary:a-long-real-password@db/x', FILES_DIR: '/tmp/x', PAYMENTS: 'standin' });
  const js = await get(app, '/assets/app-abc123.js', { 'accept-encoding': 'gzip, br' });
  expect(js.headers).toMatchObject({ 'cache-control': 'public, max-age=31536000, immutable', 'content-encoding': 'gzip', vary: 'Accept-Encoding', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'strict-transport-security': 'max-age=31536000' });
  expect(gunzipSync(js.rawPayload).toString()).toContain('console.log');
  expect(js.rawPayload.length).toBeLessThan(gunzipSync(js.rawPayload).length);
  const plain = await get(app, '/assets/app-abc123.js');
  expect(plain.headers['content-encoding']).toBeUndefined();
  expect(Number(plain.headers['content-length'])).toBe(plain.rawPayload.length);
  expect((await get(app, '/')).headers['cache-control']).toBe('no-cache');
  const head = await app.inject({ method: 'HEAD', url: '/' });
  expect([head.statusCode, head.body, head.headers['content-type']]).toEqual([200, '', 'text/html; charset=utf-8']);
});

test('nothing outside the web folder is given, and the API is never answered with a page', async () => {
  const { app } = await served();
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/link.txt', '/%00', '/assets/%E0%A4%A', '//etc/passwd', '/assets\\..\\..\\secret.txt']) {
    const res = await get(app, path);
    expect([path, res.body.includes('outside the web folder'), res.body.includes('root:')]).toEqual([path, false, false]);
  }
  expect((await get(app, '/link.txt')).statusCode).toBe(404);
  // /api keeps its own answers.
  const missing = await get(app, '/api/nothing-here');
  expect([missing.statusCode, missing.json()]).toEqual([404, { error: { code: 'not_found', message: 'Not found' } }]);
  expect((await get(app, '/api/health')).json()).toEqual({ ok: true });
  // Only a read is answered with a page.
  const post = await app.inject({ method: 'POST', url: '/apps', payload: {} });
  expect([post.statusCode, post.json().error.code]).toEqual([404, 'not_found']);
});

test('without WEB_DIR the server gives no page, as before', async () => {
  const h = await makeHarness();
  expect((await h.app.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
  expect(loadConfig({ DATABASE_URL: 'postgres://tabulary:x@localhost/x', TABULARY_DEV: '1' }).webDir).toBeNull();
});
