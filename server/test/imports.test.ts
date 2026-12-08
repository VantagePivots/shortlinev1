import type { Me } from '@shortline/shared';
import { IMPORT_MESSAGES as M, type ImportView } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import { addAdmin } from '../src/apps/service.js';
import type { FilesLog } from '../src/files/meta.js';
import { ReadSlots, importLock, mayImport } from '../src/import/service.js';
import { RecordStore } from '../src/records/store.js';
import { updateRole } from '../src/roles/service.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { holder, rule } from './importing.js';
import { csvOf } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const notFound = { error: { code: 'not_found', message: 'Not found' } };

async function setup() {
  const s = await buildHauling(makeHarness);
  const as = (cookie: string) => (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    s.h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const upload = async (bytes: Buffer, name = 'loads.csv', url = `/api/tables/${s.loads.id}/imports`, cookie = s.cookie) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(bytes)], name));
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie }, payload: form });
    expect(res.statusCode).toBe(201);
    return res.json() as ImportView;
  };
  const loads = csvOf(['Ticket', 'Date', 'Net'], [['T-1', '10/3/2025', '50120'], ['T-2', '10/4/2025', '49380']]);
  const kept = async () => (await s.h.pool.query<{ id: string }>('select id from core.imports order by created_at, id')).rows.map((r) => r.id);
  const dueNow = async () => (await s.h.pool.query<{ file_id: string }>('select file_id from core.file_removals where not_before <= now() order by file_id')).rows.map((r) => r.file_id);
  return { s, as, call: as(s.cookie), upload, loads, kept, dueNow };
}

test('an import belongs to the person who uploaded it: read back as it was answered by them, not found for anyone else, the account\'s owner and an admin of the app included', async () => {
  const { s, as, upload, loads } = await setup();
  const admin = await s.h.invitedMember(s.cookie, 'admin@example.com');
  await addAdmin(s.h.pool, s.ctx.appId, admin.userId);
  const theirs = await upload(loads, 'theirs.csv', undefined, admin.cookie);
  const mine = await upload(loads);
  expect((await as(s.cookie)('GET', `/api/imports/${mine.id}`)).json()).toEqual(mine);
  expect((await as(admin.cookie)('GET', `/api/imports/${theirs.id}`)).json()).toEqual(theirs);
  const stranger = await s.h.signUpVerified();
  for (const [cookie, id] of [[s.cookie, theirs.id], [admin.cookie, mine.id], [stranger.cookie, mine.id], [s.cookie, 'not-a-uuid'], [s.cookie, '00000000-0000-4000-8000-000000000000']] as const) {
    for (const [method, path, body] of [['GET', ''], ['PUT', '/source', { sheet: 0, firstLineNames: true }], ['DELETE', '']] as const) {
      const res = await as(cookie)(method, `/api/imports/${id}${path}`, body);
      expect([method, id, res.statusCode, res.json()]).toEqual([method, id, 404, notFound]);
    }
  }
  expect((await s.h.app.inject({ method: 'GET', url: `/api/imports/${mine.id}` })).statusCode).toBe(401);
});

test('an import is read back with the fields as they are now, and is no longer there once a day old, once its uploader has no place in its app, or while its app is seen as a role', async () => {
  const { s, as, call, upload, loads } = await setup();
  const others = { [s.units.id]: rule(), [s.trucks.id]: rule() };
  const adder = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'adder@example.com', { ...others, [s.loads.id]: rule({ add: true }) });
  const theirs = await upload(loads, 'theirs.csv', undefined, adder.cookie);
  expect((await as(adder.cookie)('GET', `/api/imports/${theirs.id}`)).json()).toEqual(theirs);
  // The owner seeing the app as that role, or as that very person, does not see their own import, nor the person's.
  const mine = await upload(loads);
  for (const seeAs of [`${s.ctx.appId}/${adder.roleId}`, `${s.ctx.appId}/${adder.roleId}/${adder.userId}`]) {
    for (const id of [mine.id, theirs.id]) {
      const res = await s.h.app.inject({ method: 'GET', url: `/api/imports/${id}`, headers: { cookie: s.cookie, 'x-shortline-see-as': seeAs } });
      expect([seeAs, id, res.statusCode, res.json()]).toEqual([seeAs, id, 404, notFound]);
    }
  }
  // Seeing another app as a role does not narrow this one.
  const other = await s.h.app.inject({ method: 'GET', url: `/api/imports/${mine.id}`,
    headers: { cookie: s.cookie, 'x-shortline-see-as': `00000000-0000-4000-8000-000000000000/${adder.roleId}` } });
  expect(other.json()).toEqual(mine);
  // A role made to hide Notes: the import says so the next time it is read.
  await updateRole(s.h.pool, s.ctx, adder.roleId, { name: 'adder@example.com', version: 1,
    tables: { ...others, [s.loads.id]: rule({ add: true, fields: { [s.f.notes]: 'hidden' } }) } });
  const narrowed = (await as(adder.cookie)('GET', `/api/imports/${theirs.id}`)).json() as ImportView;
  expect((narrowed.target as Extract<ImportView['target'], { kind: 'table' }>).fields.map((f) => f.name)).not.toContain('Notes');
  // Their place gone, the import is gone for them.
  await s.h.pool.query('delete from core.app_members where user_id = $1', [adder.userId]);
  expect((await as(adder.cookie)('GET', `/api/imports/${theirs.id}`)).json()).toEqual(notFound);
  // A day old, it is not found from that moment, though its row is there until the sweep.
  await s.h.pool.query(`update core.imports set created_at = now() - interval '25 hours' where id = $1`, [mine.id]);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(notFound);
});

test('an import left being added by a run that is gone is set back to checked when it is read; one whose run is alive is answered as it is, at once', async () => {
  const { s, call, upload, loads } = await setup();
  const mine = await upload(loads);
  await s.h.pool.query(`update core.imports set state = 'importing' where id = $1`, [mine.id]);
  // A run holds its lock on a connection of its own for its whole life.
  const run = await s.h.pool.connect();
  try {
    expect((await run.query<{ got: boolean }>('select pg_try_advisory_lock(hashtextextended($1, 0)) as got', [importLock(mine.id)])).rows[0]!.got).toBe(true);
    expect((await call('GET', `/api/imports/${mine.id}`)).json()).toMatchObject({ id: mine.id, state: 'importing' });
    expect((await run.query<{ done: boolean }>('select pg_advisory_unlock(hashtextextended($1, 0)) as done', [importLock(mine.id)])).rows[0]!.done).toBe(true);
  } finally {
    run.release();
  }
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toMatchObject({ id: mine.id, state: 'checked' });
  expect((await s.h.pool.query('select state from core.imports where id = $1', [mine.id])).rows).toEqual([{ state: 'checked' }]);
});

test('the right to add is asked of the store before a byte is read, and the server reads two files at once', async () => {
  const { s } = await setup();
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, reads: new ReadSlots() };
  await expect(mayImport({ ...deps, store: noAdd }, me, { tableId: s.loads.id })).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't add records to this table." });
  expect((await mayImport({ ...deps, store: s.store }, me, { tableId: s.loads.id })).table?.id).toBe(s.loads.id);
  expect((await mayImport({ ...deps, store: s.store }, me, { appId: s.ctx.appId })).table).toBeNull();
  const slots = new ReadSlots();
  const [a, b] = [slots.take(), slots.take()];
  expect(() => slots.take()).toThrow(M.busy);
  a();
  a();
  const c = slots.take();
  expect(() => slots.take()).toThrow(M.busy);
  b();
  c();
});
