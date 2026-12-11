import { randomUUID } from 'node:crypto';
import { ReadGate } from '../src/records/readGate.js';
import { Readable } from 'node:stream';
import type { PoolClient } from 'pg';
import type { MockInstance } from 'vitest';
import type { Me } from '@tabulary/shared';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M, type ImportView } from '@tabulary/shared/import';
import { authorize } from '../src/access/authorize.js';
import { addAdmin } from '../src/apps/service.js';
import type { FilesLog } from '../src/files/meta.js';
import { sweepOnce } from '../src/files/sweeper.js';
import { ReadSlots, importLock, mayImport } from '../src/import/service.js';
import { RecordStore } from '../src/records/store.js';
import { updateRole } from '../src/roles/service.js';
import { deleteTable } from '../src/schema/service.js';
import { fileKey } from '../src/tenant/names.js';
import { blobNames, expectFilesAgree, gate, queuedIds, someoneWaits, whenSent } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { holder, rule } from './importing.js';
import { csvOf, workbook } from './sheets.js';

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
      const res = await s.h.app.inject({ method: 'GET', url: `/api/imports/${id}`, headers: { cookie: s.cookie, 'x-tabulary-see-as': seeAs } });
      expect([seeAs, id, res.statusCode, res.json()]).toEqual([seeAs, id, 404, notFound]);
    }
  }
  // Seeing another app as a role does not narrow this one.
  const other = await s.h.app.inject({ method: 'GET', url: `/api/imports/${mine.id}`,
    headers: { cookie: s.cookie, 'x-tabulary-see-as': `00000000-0000-4000-8000-000000000000/${adder.roleId}` } });
  expect(other.json()).toEqual(mine);
  // A role made to hide Notes: the import says so the next time it is read.
  await updateRole(s.h.pool, s.ctx, adder.roleId, { name: 'adder@example.com', version: 1,
    tables: { ...others, [s.loads.id]: rule({ add: true, fields: { [s.f.notes]: 'hidden' } }) } }, new ReadGate());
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

test('the right to add is asked of the store before a byte is read, and the server reads two files at once, one for an account', async () => {
  const { s } = await setup();
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, reads: new ReadSlots() };
  await expect(mayImport({ ...deps, store: noAdd }, me, { tableId: s.loads.id })).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't add records to this table." });
  expect((await mayImport({ ...deps, store: s.store }, me, { tableId: s.loads.id })).table?.id).toBe(s.loads.id);
  expect((await mayImport({ ...deps, store: s.store }, me, { appId: s.ctx.appId })).table).toBeNull();
  const slots = new ReadSlots();
  const a = slots.take('account-1');
  // A second read for the same account waits for the first, whoever of the account sends it.
  expect(() => slots.take('account-1')).toThrow(M.busy);
  const b = slots.take('account-2');
  expect(() => slots.take('account-3')).toThrow(M.busy);
  a();
  a();
  expect(() => slots.take('account-2')).toThrow(M.busy);
  const c = slots.take('account-1');
  expect(() => slots.take('account-3')).toThrow(M.busy);
  b();
  c();
  slots.take('account-3')();
  // A slot taken for an import's run says whose run it is, until it is given back; a slot taken for anything else, nobody's.
  const reading = slots.take('account-1');
  const running = slots.take('account-2', 'import-1');
  expect([slots.runs('import-1'), slots.runs('import-2')]).toEqual([true, false]);
  expect(() => slots.take('account-2', 'import-1')).toThrow(M.busy);
  running();
  running();
  expect(slots.runs('import-1')).toBe(false);
  reading();
});

test('the source can be read another way: the first line as a record, or another sheet; each time the file is read again and the match proposed afresh', async () => {
  const { s, call, upload, loads } = await setup();
  const mine = await upload(loads);
  const plain = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: false, sourceVersion: mine.sourceVersion });
  expect(plain.json()).toMatchObject({ state: 'uploaded', check: null, sourceVersion: 2,
    source: { firstLineNames: false, lines: 3, columns: ['Column A', 'Column B', 'Column C'], sample: [['Ticket', 'Date', 'Net'], ['T-1', '10/3/2025', '50120'], ['T-2', '10/4/2025', '49380']] } });
  expect((plain.json() as ImportView).match!.map((m) => m.fieldId)).toEqual([null, null, null]);
  const back = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: 2 });
  expect((back.json() as ImportView).match!.map((m) => m.fieldId)).toEqual([s.f.ticket, s.f.date, null]);
  for (const sheet of [1, -1, 0.5, '0', null]) {
    const res = await call('PUT', `/api/imports/${mine.id}/source`, { sheet, firstLineNames: true, sourceVersion: 3 });
    expect([sheet, res.statusCode, res.json().error.fields]).toEqual([sheet, 422, { sheet: M.sheet }]);
  }
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(back.json());
  // A workbook's second sheet; a sheet with nothing in it is refused and the import stays as it was.
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const book = await upload(await workbook({ sheets: {
    Summary: `<row r="1">${cell('A1', 'Totals')}</row><row r="2">${cell('A2', 'x')}</row>`,
    Loads: `<row r="1">${cell('A1', 'Ticket')}${cell('B1', 'Truck')}</row><row r="2">${cell('A2', 'T-9')}${cell('B2', 'Truck 2')}</row>`, Blank: '' } }), 'book.xlsx');
  expect(book.source).toMatchObject({ sheets: ['Summary', 'Loads', 'Blank'], sheet: 0, columns: ['Totals'], lines: 1 });
  const second = await call('PUT', `/api/imports/${book.id}/source`, { sheet: 1, firstLineNames: true, sourceVersion: book.sourceVersion });
  expect(second.json()).toMatchObject({ sourceVersion: 2, source: { sheet: 1, columns: ['Ticket', 'Truck'], sample: [['T-9', 'Truck 2']], lines: 1 } });
  expect((second.json() as ImportView).match!.map((m) => m.fieldId)).toEqual([s.f.ticket, s.f.truck]);
  const blank = await call('PUT', `/api/imports/${book.id}/source`, { sheet: 2, firstLineNames: true, sourceVersion: 2 });
  expect([blank.statusCode, blank.json().error.message]).toEqual([422, M.noLines]);
  expect((await call('GET', `/api/imports/${book.id}`)).json()).toEqual(second.json());
  expect((second.json() as ImportView).sourceVersion).toBe(2);
});

test('the source is read again only for the reading the page holds: an older version, another one or none is refused and changes nothing, and of two sent at once one goes through', async () => {
  const { call, upload, loads } = await setup();
  const mine = await upload(loads);
  const read = (body: object) => call('PUT', `/api/imports/${mine.id}/source`, body);
  const changed = { error: { code: 'conflict', message: M.sourceChanged } };
  const next = (await read({ sheet: 0, firstLineNames: false, sourceVersion: 1 })).json() as ImportView;
  expect(next.sourceVersion).toBe(2);
  for (const sourceVersion of [1, 3, undefined, '2', 2.5, null]) {
    const res = await read({ sheet: 0, firstLineNames: true, ...(sourceVersion === undefined ? {} : { sourceVersion }) });
    expect([sourceVersion, res.statusCode, res.json()]).toEqual([sourceVersion, 409, changed]);
  }
  // The version is asked before the rest of the body.
  const stale = await read({ sheet: 9, firstLineNames: true, sourceVersion: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, changed]);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(next);
  const both = await Promise.all([read({ sheet: 0, firstLineNames: true, sourceVersion: 2 }), read({ sheet: 0, firstLineNames: true, sourceVersion: 2 })]);
  // The one that loses is told the source changed or, when both reach the file in the same moment, that the account is
  // already reading one (an account reads one file at a time): either way it changed nothing.
  const codes = both.map((r) => r.statusCode).sort();
  expect(codes[0]).toBe(200);
  expect([409, 503]).toContain(codes[1]);
  const won = both.find((r) => r.statusCode === 200)!.json() as ImportView;
  expect([won.sourceVersion, won.source.firstLineNames]).toEqual([3, true]);
  const lost = both.find((r) => r.statusCode !== 200)!;
  if (lost.statusCode === 409) expect(lost.json()).toEqual(changed);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(won);
});

test('a CSV file can be read again with another separator, and the one it holds is kept when none is sent; anything else is refused', async () => {
  const { call, upload } = await setup();
  const mine = await upload(Buffer.from('Ticket;Net\nT-1;15\nT-2;25\n'), 'semi.csv');
  expect(mine.source).toMatchObject({ separator: ';', columns: ['Ticket', 'Net'] });
  const read = async (body: object) => (await call('PUT', `/api/imports/${mine.id}/source`, body));
  const commas = (await read({ sheet: 0, firstLineNames: true, separator: ',', sourceVersion: 1 })).json() as ImportView;
  expect(commas.source).toMatchObject({ separator: ',', columns: ['Ticket;Net'], sample: [['T-1;15'], ['T-2;25']], lines: 2 });
  // Left out, the file is read with the separator the import holds.
  const kept = (await read({ sheet: 0, firstLineNames: false, sourceVersion: 2 })).json() as ImportView;
  expect(kept.source).toMatchObject({ separator: ',', columns: ['Column A'], lines: 3 });
  const back = (await read({ sheet: 0, firstLineNames: true, separator: ';', sourceVersion: 3 })).json() as ImportView;
  expect(back.source).toMatchObject({ separator: ';', columns: ['Ticket', 'Net'], sample: [['T-1', '15'], ['T-2', '25']] });
  for (const separator of ['|', '', 5, null, ',;']) {
    const res = await read({ sheet: 0, firstLineNames: true, separator, sourceVersion: 4 });
    expect([separator, res.statusCode, res.json().error.fields]).toEqual([separator, 422, { separator: M.separator }]);
  }
  const both = await read({ sheet: 2, firstLineNames: true, separator: '|', sourceVersion: 4 });
  expect([both.statusCode, both.json().error.fields]).toEqual([422, { sheet: M.sheet, separator: M.separator }]);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(back);
  // A workbook is read with no separator: one sent is refused.
  const book = await upload(await workbook({ sheets: { S: '<row r="1"><c r="A1" t="inlineStr"><is><t>Ticket</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>T-1</t></is></c></row>' } }), 'book.xlsx');
  expect(book.source.separator).toBeNull();
  for (const separator of [',', ';', '\t']) {
    const res = await call('PUT', `/api/imports/${book.id}/source`, { sheet: 0, firstLineNames: true, separator, sourceVersion: 1 });
    expect([separator, res.statusCode, res.json().error.fields]).toEqual([separator, 422, { separator: M.separator }]);
  }
});

test('reading the source again sets a checked import back to uploaded and removes its problem file at once; a finished import is not read again, and discarding it removes both its files at once', async () => {
  const { s, call, upload, loads, dueNow } = await setup();
  const mine = await upload(loads);
  /** A problem file of the import's: its bytes stored and claimed for a day, as a check stores one. */
  const stored = async () => {
    const id = randomUUID();
    await s.h.pool.query(`insert into core.file_removals (file_id, account_id, not_before) values ($1, $2, now() + interval '1 day')`, [id, s.ctx.accountId]);
    await s.h.files.put(fileKey(s.ctx.accountId, id), Readable.from([Buffer.from('Line in file,What to fix\r\n')]), 1024);
    return id;
  };
  const there = async (id: string) => [(await blobNames(s.h)).includes(fileKey(s.ctx.accountId, id)), (await queuedIds(s.h)).includes(id)];
  const problems = await stored();
  expect(await there(problems)).toEqual([true, true]);
  await s.h.pool.query(`update core.imports set state = 'checked', checked = $2::jsonb, problems_file_id = $3 where id = $1`,
    [mine.id, JSON.stringify({ ready: 1, problemLines: 1, first: [], monthFirst: false, rounded: 0 }), problems]);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toMatchObject({ state: 'checked', check: { ready: 1, problemLines: 1 } });
  const again = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: 1 });
  expect(again.json()).toMatchObject({ state: 'uploaded', check: null, sourceVersion: 2 });
  // Its bytes and its claim are gone at once, not left for the sweep.
  expect([await there(problems), await dueNow()]).toEqual([[false, false], []]);
  expect((await s.h.pool.query('select problems_file_id from core.imports where id = $1', [mine.id])).rows).toEqual([{ problems_file_id: null }]);

  const second = await stored();
  await s.h.pool.query(`update core.imports set state = 'imported', problems_file_id = $2, result = $3::jsonb where id = $1`,
    [mine.id, second, JSON.stringify({ added: 2, tableId: s.loads.id, tableName: 'Loads' })]);
  const finished = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: false, sourceVersion: 2 });
  expect([finished.statusCode, finished.json()]).toEqual([409, { error: { code: 'conflict', message: M.finished } }]);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toMatchObject({ state: 'imported', sourceVersion: 2, result: { added: 2 } });
  const gone = await call('DELETE', `/api/imports/${mine.id}`);
  expect([gone.statusCode, gone.body]).toEqual([204, '']);
  expect([await there(mine.id), await there(second), await dueNow()]).toEqual([[false, false], [false, false], []]);
  await expectFilesAgree(s.h);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(notFound);
  expect((await call('DELETE', `/api/imports/${mine.id}`)).json()).toEqual(notFound);
});

test('an import is kept until it is discarded, pushed out by a sixth, or a day old; discarded or pushed out, its bytes go at once, and a day old they go by the sweep, never before their claim', async () => {
  const { s, call, upload, loads, kept, dueNow } = await setup();
  const first = await upload(loads, 'first.csv');
  await s.h.pool.query(`update core.imports set created_at = now() - interval '1 hour' where id = $1`, [first.id]);
  const ids = [first.id];
  for (let n = 2; n <= IMPORT_LIMITS.keptPerPerson; n++) ids.push((await upload(loads, `n${n}.csv`)).id);
  expect([(await kept()).length, await dueNow()]).toEqual([5, []]);
  // Each file's claim falls due no sooner than its import stops being kept, however long its upload took.
  const ends = await s.h.pool.query<{ id: string }>(
    `select i.id from core.imports i join core.file_removals r on r.file_id = i.id
     where i.id <> $1 and r.not_before >= i.created_at + make_interval(hours => $2::int)`, [first.id, IMPORT_LIMITS.keptHours]);
  expect(ends.rows.map((r) => r.id).sort()).toEqual(ids.slice(1).sort());
  // A sixth pushes the oldest out: its row goes, then its bytes and their claim, at once.
  const sixth = await upload(loads, 'sixth.csv');
  expect([(await kept()).includes(first.id), (await kept()).length, await dueNow()]).toEqual([false, 5, []]);
  expect((await call('GET', `/api/imports/${first.id}`)).statusCode).toBe(404);
  // Discarding: gone at once, bytes and claim too.
  expect((await call('DELETE', `/api/imports/${sixth.id}`)).statusCode).toBe(204);
  expect(await dueNow()).toEqual([]);
  expect((await blobNames(s.h)).sort()).toEqual(ids.slice(1).map((id) => fileKey(s.ctx.accountId, id)).sort());
  expect((await queuedIds(s.h)).sort()).toEqual(ids.slice(1).sort());
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 0, failed: 0 });
  await expectFilesAgree(s.h);

  // A day old: not found from that moment; the sweep takes the row, and the bytes when their claim falls due.
  const old = ids[1]!;
  await s.h.pool.query(`update core.imports set created_at = now() - interval '25 hours' where id = $1`, [old]);
  expect((await call('GET', `/api/imports/${old}`)).statusCode).toBe(404);
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 0, failed: 0 });
  expect([(await kept()).includes(old), (await blobNames(s.h)).includes(fileKey(s.ctx.accountId, old))]).toEqual([false, true]);
  await s.h.pool.query(`update core.file_removals set not_before = now() - interval '1 minute' where file_id = $1`, [old]);
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect((await blobNames(s.h)).includes(fileKey(s.ctx.accountId, old))).toBe(false);
  expect((await queuedIds(s.h)).includes(old)).toBe(false);
});

test('a day-old import that was checked is swept with its problem file: the row goes, both files\' claims fall due at once, and the next sweep removes both files\' bytes', async () => {
  const { s, upload, kept, dueNow } = await setup();
  const view = await upload(csvOf(['Ticket', 'Date', 'Net'], [['T-1', '10/3/2025', '50120'], ['T-2', 'soon', '49380']]));
  const checked = await s.h.app.inject({ method: 'POST', url: `/api/imports/${view.id}/check`, headers: { cookie: s.cookie },
    payload: { match: view.match, sourceVersion: view.sourceVersion } });
  expect(checked.json().check).toMatchObject({ problemLines: 2 });
  const problems = (await s.h.pool.query<{ id: string }>('select problems_file_id as id from core.imports where id = $1', [view.id])).rows[0]!.id;
  const files = [view.id, problems].sort();
  // Checked just now; uploaded a day ago. Neither file's claim is due yet.
  await s.h.pool.query(`update core.imports set created_at = now() - interval '25 hours' where id = $1`, [view.id]);
  await s.h.pool.query(`update core.file_removals set not_before = now() + interval '23 hours' where file_id = any($1::uuid[])`, [files]);
  expect(await dueNow()).toEqual([]);
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 0, failed: 0 });
  expect(await kept()).toEqual([]);
  expect(await dueNow()).toEqual(files);
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 2, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
  await expectFilesAgree(s.h);
});

test('an import being added is left alone, and nothing waits for its run: its source is not read again, it is not discarded, pushed out or swept; once its run is gone the sweep takes it', async () => {
  const { s, call, upload, loads, kept, dueNow } = await setup();
  const running = await upload(loads, 'running.csv');
  await s.h.pool.query(`update core.imports set created_at = now() - interval '2 hours' where id = $1`, [running.id]);
  // A run: its lock on a connection of its own, its claim committed, then the import's row held for update by its work.
  const run = await s.h.pool.connect();
  let ended = false;
  const end = async () => {
    if (ended) return;
    ended = true;
    await run.query('rollback');
    await run.query('select pg_advisory_unlock(hashtextextended($1, 0))', [importLock(running.id)]);
    run.release();
  };
  try {
    await run.query('select pg_advisory_lock(hashtextextended($1, 0))', [importLock(running.id)]);
    await run.query(`update core.imports set state = 'importing' where id = $1`, [running.id]);
    await run.query('begin');
    await run.query(`select 1 from core.imports where id = $1 and state = 'importing' for update`, [running.id]);

    const importing = { error: { code: 'conflict', message: M.importing } };
    expect((await call('GET', `/api/imports/${running.id}`)).json()).toMatchObject({ state: 'importing' });
    const put = await call('PUT', `/api/imports/${running.id}/source`, { sheet: 0, firstLineNames: false, sourceVersion: running.sourceVersion });
    expect([put.statusCode, put.json()]).toEqual([409, importing]);
    const del = await call('DELETE', `/api/imports/${running.id}`);
    expect([del.statusCode, del.json()]).toEqual([409, importing]);

    // Five more: six kept, the one being added not counted among the five a person keeps.
    const others: string[] = [];
    for (let n = 1; n <= IMPORT_LIMITS.keptPerPerson; n++) others.push((await upload(loads, `n${n}.csv`)).id);
    expect(await kept()).toEqual([running.id, ...others]);
    // One more pushes out the oldest that is not being added, and its problem file goes with it.
    const problems = randomUUID();
    await s.h.pool.query(`insert into core.file_removals (file_id, account_id, not_before) values ($1, $2, now() + interval '1 day')`, [problems, s.ctx.accountId]);
    await s.h.pool.query('update core.imports set problems_file_id = $2 where id = $1', [others[0], problems]);
    const last = await upload(loads, 'last.csv');
    expect(await kept()).toEqual([running.id, ...others.slice(1), last.id]);
    // Both removed at once, claims and all: nothing is left for the sweep.
    expect(await dueNow()).toEqual([]);
    expect((await queuedIds(s.h)).filter((id) => id === others[0] || id === problems)).toEqual([]);
    expect((await blobNames(s.h)).includes(fileKey(s.ctx.accountId, others[0]!))).toBe(false);

    // A day old while its run is at work: left for a later sweep. (The run's work lets go of the row for a moment, so
    // that the test can make it a day old.)
    await run.query('rollback');
    await s.h.pool.query(`update core.imports set created_at = now() - interval '25 hours' where id = $1`, [running.id]);
    await run.query('begin');
    await run.query(`select 1 from core.imports where id = $1 and state = 'importing' for update`, [running.id]);
    await sweepOnce(s.h.pool, s.h.files, quiet);
    expect((await kept()).includes(running.id)).toBe(true);
  } finally {
    await end();
  }
  // Its run gone, still marked as being added: the sweep takes it.
  expect((await s.h.pool.query('select state from core.imports where id = $1', [running.id])).rows).toEqual([{ state: 'importing' }]);
  await sweepOnce(s.h.pool, s.h.files, quiet);
  expect((await kept()).includes(running.id)).toBe(false);
});

test('a new reading or a discard that came just as a run claimed the import waits for its row only briefly, then answers by the import as it is', async () => {
  const { s, call, upload, loads } = await setup();
  const view = await upload(loads);
  // The run is alive (its lock), and something holds the import's row while the claim commits under it.
  const run = await s.h.pool.connect();
  const holding = await s.h.pool.connect();
  try {
    await run.query('select pg_advisory_lock(hashtextextended($1, 0))', [importLock(view.id)]);
    for (const send of [
      () => call('DELETE', `/api/imports/${view.id}`),
      () => call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: false, sourceVersion: view.sourceVersion }),
    ]) {
      await s.h.pool.query(`update core.imports set state = 'checked' where id = $1`, [view.id]);
      // The claim, not yet committed, holds the row: the change reads the import as checked, and its write waits for the
      // row until it gives up. The claim commits as the change reads the import again (its second reading of the row).
      await holding.query('begin');
      await holding.query(`update core.imports set state = 'importing' where id = $1`, [view.id]);
      const readAgain = whenSent(/from core\.imports\s+where id = \$1 and user_id = \$2 and account_id = \$3/, 2, () => holding.query('commit'));
      let res: Awaited<ReturnType<typeof send>>;
      try {
        res = await send();
        await readAgain.held;
      } finally {
        readAgain.restore();
      }
      expect([res.statusCode, res.json()]).toEqual([409, { error: { code: 'conflict', message: M.importing } }]);
    }
    // Still held, and still checked: the change is told to try again.
    await s.h.pool.query(`update core.imports set state = 'checked' where id = $1`, [view.id]);
    await holding.query('begin');
    await holding.query(`update core.imports set state = 'importing' where id = $1`, [view.id]);
    const res = await call('DELETE', `/api/imports/${view.id}`);
    await holding.query('rollback');
    expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }]);
    expect((await s.h.pool.query('select state from core.imports where id = $1', [view.id])).rows).toEqual([{ state: 'checked' }]);
  } finally {
    await holding.query('rollback').catch(() => undefined);
    holding.release();
    run.release(true);
  }
});

test('one person\'s uploads at once are kept one after another: however many overlap, five are kept', async () => {
  const { s, upload, loads, kept } = await setup();
  for (let n = 1; n <= IMPORT_LIMITS.keptPerPerson; n++) await upload(loads, `n${n}.csv`);
  // The first upload to push out an import holds its commit until the second has asked for the person's lock and is
  // seen waiting for it.
  const pushing = gate();
  const secondAsks = gate();
  const connect = s.h.pool.connect.bind(s.h.pool) as () => Promise<PoolClient>;
  let holder: PoolClient | null = null;
  const spies: MockInstance[] = [];
  spies.push(vi.spyOn(s.h.pool, 'connect').mockImplementation((async (...args: unknown[]) => {
    if (args.length > 0) return (connect as (...a: unknown[]) => unknown)(...args);
    const client = await connect();
    const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
    spies.push(vi.spyOn(client, 'query').mockImplementation((async (...a: unknown[]) => {
      const sql = String(a[0]);
      if (holder === null && /^\s*delete from core\.imports\s+where user_id/.test(sql)) {
        holder = client;
        pushing.release();
      }
      if (holder === client && sql === 'commit') {
        await secondAsks.held;
        await someoneWaits(s.h);
      }
      const result = query(...a);
      if (holder !== null && holder !== client && /pg_advisory_xact_lock/.test(sql)) secondAsks.release();
      return result;
    }) as never));
    return client;
  }) as never));
  try {
    // The second is sent once the first has read its file and is keeping it: an account reads one file at a time.
    const first = upload(loads, 'a.csv');
    await pushing.held;
    await Promise.all([first, upload(loads, 'b.csv')]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  expect(await kept()).toHaveLength(IMPORT_LIMITS.keptPerPerson);
});

test('while its app is seen as a role, an import is not read, its source is not read again and it is not discarded; one who may no longer add does not read it again', async () => {
  const { s, as, call, upload, loads, dueNow } = await setup();
  const others = { [s.units.id]: rule(), [s.trucks.id]: rule() };
  const adder = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'adder@example.com', { ...others, [s.loads.id]: rule({ add: true }) });
  const mine = await upload(loads);
  const fresh = await upload(loads, 'new.csv', `/api/apps/${s.ctx.appId}/imports`);
  const headers = { cookie: s.cookie, 'x-tabulary-see-as': `${s.ctx.appId}/${adder.roleId}` };
  const seeing = { error: { code: 'forbidden', message: 'You are seeing this app as a role, so nothing can be changed.' } };
  for (const view of [mine, fresh]) {
    const url = `/api/imports/${view.id}`;
    const read = await s.h.app.inject({ method: 'GET', url, headers });
    expect([view.id, read.statusCode, read.json()]).toEqual([view.id, 404, notFound]);
    const put = await s.h.app.inject({ method: 'PUT', url: `${url}/source`, headers, payload: { sheet: 0, firstLineNames: false, sourceVersion: 1 } });
    expect([view.id, put.statusCode, put.json()]).toEqual([view.id, 403, seeing]);
    const del = await s.h.app.inject({ method: 'DELETE', url, headers });
    expect([view.id, del.statusCode, del.json()]).toEqual([view.id, 403, seeing]);
    expect((await call('GET', url)).json()).toEqual(view);
  }
  expect(await dueNow()).toEqual([]);
  // A role holder who may no longer add is refused before the file is read (its bytes are gone, and that is not what is said).
  const theirs = await upload(loads, 'theirs.csv', undefined, adder.cookie);
  await updateRole(s.h.pool, s.ctx, adder.roleId, { name: 'adder@example.com', version: 1, tables: { ...others, [s.loads.id]: rule() } }, new ReadGate());
  await s.h.files.delete(fileKey(s.ctx.accountId, theirs.id));
  const refused = await as(adder.cookie)('PUT', `/api/imports/${theirs.id}/source`, { sheet: 0, firstLineNames: false, sourceVersion: 1 });
  expect([refused.statusCode, refused.json()]).toEqual([403, { error: { code: 'forbidden', message: "Your role can't add records to this table." } }]);
  expect((await s.h.pool.query('select source_version from core.imports where id = $1', [theirs.id])).rows).toEqual([{ source_version: 1 }]);
});

test('an import whose table or bytes are gone says so and is never a server error', async () => {
  const { s, call, upload, loads } = await setup();
  const mine = await upload(loads);
  await s.h.files.delete(fileKey(s.ctx.accountId, mine.id));
  const res = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: false, sourceVersion: mine.sourceVersion });
  expect([res.statusCode, res.json()]).toEqual([404, { error: { code: 'not_found', message: M.gone } }]);
  // Reading it back needs no bytes, and the refused read changed nothing; once its table is deleted it is not found.
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(mine);
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(notFound);
  expect((await s.h.pool.query('select 1 from core.imports')).rowCount).toBe(1);
});
