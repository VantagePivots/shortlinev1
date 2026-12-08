import pg from 'pg';
import { ReadGate } from '../src/records/readGate.js';
import type { Me } from '@shortline/shared';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M, type ImportView } from '@shortline/shared/import';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { setMemberRole } from '../src/accounts/people.js';
import { authorize } from '../src/access/authorize.js';
import { addAdmin } from '../src/apps/service.js';
import { createAutomation, updateAutomation } from '../src/automations/service.js';
import type { FilesLog } from '../src/files/meta.js';
import { checkImport, importLock, ReadSlots, runImport } from '../src/import/service.js';
import { BULK_BATCH, type BulkAdd, RecordStore } from '../src/records/store.js';
import { updateRole } from '../src/roles/service.js';
import { deleteField, listTables, updateField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { expectFilesAgree, gate, someoneWaits, whenSent } from './files.js';
import { trackHarnesses } from './harness.js';
import { NAMES, holder, importing, rule } from './importing.js';
import { watchConnections } from './reporting.js';
import { csvOf, exported } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const base = await importing(makeHarness);
  const { s, call } = base;
  const run = (view: ImportView, ready: number, cookie = s.cookie) =>
    call('POST', `/api/imports/${view.id}/run`, { ready, sourceVersion: view.sourceVersion }, cookie);
  const loads = async () => (await s.store.list(s.ctx, s.loads, { limit: 200 })).items;
  /** A load as its values, in the order of the file's columns, then its net weight. */
  const values = (r: Awaited<ReturnType<typeof loads>>[number]) => [
    r.values[s.f.ticket], r.values[s.f.date], (r.values[s.f.unit] as { label: string }).label, (r.values[s.f.truck] as { label: string }).label,
    r.values[s.f.gross], r.values[s.f.tare], r.values[base.paid], r.values[base.grade], r.values[s.f.notes], r.values[s.f.net]];
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const state = async (id: string) => (await s.h.pool.query<{ state: string }>('select state from core.imports where id = $1', [id])).rows[0]?.state;
  /** The app's tables with this name, ignoring case. */
  const tablesNamed = async (name: string) => (await listTables(s.h.pool, s.ctx.appId)).filter((t) => t.name.toLowerCase() === name.toLowerCase());
  /** What the account's schema holds: its record tables, their indexes and sequences, by name. */
  const schemaObjects = async () => (await s.h.pool.query<{ name: string }>(
    `select relname as name from pg_class where relnamespace = (select relnamespace from pg_class where oid = $1::regclass) order by 1`,
    [qualified(s.ctx.accountId, s.loads.id)])).rows.map((r) => r.name);
  /** Every field of the app's tables, by its table. */
  const allFields = async () => (await s.h.pool.query<{ n: number }>(
    'select count(*)::int as n from core.fields f join core.tables t on t.id = f.table_id where t.app_id = $1', [s.ctx.appId])).rows[0]!.n;
  /** A new table from a file of deliveries: uploaded to the app, and checked as `newTable` (named `name`). */
  const newTableOf = (name: string) => ({ name, fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] });
  const deliveries = async (lines: string[][], name = 'Deliveries', cookie = s.cookie) => {
    const view = await base.upload(csvOf(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'], lines), 'Deliveries 2025.csv', `/api/apps/${s.ctx.appId}/imports`, cookie);
    const res = await call('POST', `/api/imports/${view.id}/check`, { newTable: newTableOf(name), sourceVersion: view.sourceVersion }, cookie);
    expect(res.statusCode).toBe(200);
    return res.json() as ImportView;
  };
  return { ...base, run, loads, values, me, state, tablesNamed, schemaObjects, allFields, newTableOf, deliveries };
}

/** Deliveries as an office kept them: the second line has a day and a weight that are not, and its crop is the first's in other letters. */
const DELIVERED: string[][] = [['00123', '10/3/2025', 'Potatoes', '25.06', 'yes'], ['00124', 'soon', 'potatoes', 'heavy', 'no'], ['00125', '2025-10-04', 'Sweet corn', '(1.5)', '']];

/** `n` deliveries, every one ready, of two crops. */
const manyDeliveries = (n: number) => Array.from({ length: n }, (_, i) => [`D-${i}`, '2025-10-03', i % 2 ? 'Potatoes' : 'Sweet corn', String(20 + (i % 7)), '']);

/** Refuses the `at`th statement the test's connections send that `which` picks, as a deadlock Postgres broke would end it. */
function failing(which: RegExp, at: number) {
  const query = pg.Client.prototype.query;
  let seen = 0;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (which.test(text) && ++seen === at) return Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
}

test('Import adds exactly the ready lines, as the person, each value as its field holds it; the answer says how many, and the import is finished', async () => {
  const { s, upload, check, run, loads, values, call, file } = await setup();
  const view = await upload(file);
  await check(view);
  const res = await run(view, 2);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ id: view.id, state: 'imported', check: { ready: 2, problemLines: 5 }, result: { added: 2, tableId: s.loads.id, tableName: 'Loads' } });
  expect((await loads()).map(values)).toEqual([
    ['T-1', '2025-10-03', 'North 40', 'Truck 1', 80140, 30020, true, 'No. 2', 'ok', 50120],
    ['T-5', '2025-10-03', 'South 80', 'Truck 2', -120, 0.123457, true, 'No. 1', '=SUM(1)', -120.123457]]);
  const by = await s.h.pool.query(`select distinct created_by::text as made, updated_by::text as changed from ${qualified(s.ctx.accountId, s.loads.id)}`);
  expect(by.rows).toEqual([{ made: s.ctx.userId, changed: s.ctx.userId }]);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toEqual(res.json());
  // The problem file is still there for the lines that were not added.
  expect((await call('GET', `/api/imports/${view.id}/problems`)).statusCode).toBe(200);
  await expectFilesAgree(s.h);
});

test('a finished import says until when its lines with problems can be downloaded, in the account\'s time zone; otherwise it says nothing of it', async () => {
  const { s, upload, check, run, call, file } = await setup();
  await s.h.pool.query(`update core.accounts set time_zone = 'America/Chicago' where id = $1`, [s.ctx.accountId]);
  const view = await upload(file);
  expect(view.problemsKeptUntil).toBeNull();
  const checked = (await check(view)).json() as ImportView;
  expect(checked).toMatchObject({ state: 'checked', problemsKeptUntil: null });
  // An hour old, at 59.9 seconds past a minute: the time said is a day after its upload, to the minute, never rounded up.
  await s.h.pool.query(`update core.imports set created_at = date_trunc('minute', now()) - interval '1 hour' + interval '59.9 seconds' where id = $1`, [view.id]);
  /** The day and time a day after the upload, as Postgres writes it in a zone. */
  const dayAfter = async (zone: string) => (await s.h.pool.query<{ at: string }>(
    `select to_char((created_at + interval '24 hours') at time zone $2, 'YYYY-MM-DD HH24:MI') as at from core.imports where id = $1`, [view.id, zone])).rows[0]!.at;
  const done = (await run(checked, 2)).json() as ImportView;
  expect(done).toMatchObject({ state: 'imported', problemsKeptUntil: await dayAfter('America/Chicago') });
  expect(done.problemsKeptUntil).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toEqual(done);
  // A zone half an hour off the hour.
  await s.h.pool.query(`update core.accounts set time_zone = 'Asia/Kolkata' where id = $1`, [s.ctx.accountId]);
  const kolkata = await dayAfter('Asia/Kolkata');
  expect(kolkata).not.toBe(done.problemsKeptUntil);
  expect((await call('GET', `/api/imports/${view.id}`)).json().problemsKeptUntil).toBe(kolkata);
  // Finished with every line ready: no file to download.
  const clean = await upload(csvOf(NAMES, [['T-1', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', '']]));
  const all = (await check(clean)).json() as ImportView;
  expect((await run(all, 1)).json()).toMatchObject({ state: 'imported', problemsKeptUntil: null });
});

test('Import sent twice at once adds once: while the first reads the file the second is told the import is being added, and sent again later answers what the first did', async () => {
  const { s, upload, check, run, loads, call, file, me } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  // The two overlap: whichever takes the account's read first is held while it reads the file.
  const reached = gate();
  const held = gate();
  class Held extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      reached.release();
      await held.held;
      return super.matchText(...a);
    }
  }
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() };
  const body = { ready: 2, sourceVersion: checked.sourceVersion };
  const both = [runImport(deps, me, view.id, body).catch((err: unknown) => err), runImport(deps, me, view.id, body).catch((err: unknown) => err)];
  let second: unknown;
  try {
    await reached.held;
    second = await Promise.race(both);
  } finally {
    held.release();
  }
  expect(second).toMatchObject({ code: 'conflict', message: M.importing });
  const answers = await Promise.all(both);
  const done = answers.find((a) => a !== second) as ImportView;
  expect(done).toMatchObject({ state: 'imported', result: { added: 2 } });
  expect(await loads()).toHaveLength(2);
  const later = await run(checked, 2);
  expect([later.statusCode, later.json()]).toEqual([200, (await call('GET', `/api/imports/${view.id}`)).json()]);
  expect(later.json()).toMatchObject({ id: done.id, state: 'imported', result: done.result });
  expect(await loads()).toHaveLength(2);
});

test('nothing is added before a check, with a number the check did not give, for another reading of the file, or by anyone but the uploader', async () => {
  const { s, upload, check, run, loads, call, file, me, state } = await setup();
  const view = await upload(file);
  const early = await run(view, 2);
  expect([early.statusCode, early.json().error]).toEqual([409, { code: 'conflict', message: M.notChecked }]);
  await check(view);
  for (const ready of [3, 0, '2', null, 2.5, undefined]) {
    const res = await call('POST', `/api/imports/${view.id}/run`, { ready, sourceVersion: view.sourceVersion });
    expect([ready, res.statusCode, res.json().error]).toEqual([ready, 409, { code: 'conflict', message: M.changed }]);
  }
  // A body made for no reading of the file, or for another, is refused before its number is looked at.
  for (const sourceVersion of [undefined, null, '1', view.sourceVersion + 1, 1.5]) {
    const res = await call('POST', `/api/imports/${view.id}/run`, { ready: 2, sourceVersion });
    expect([sourceVersion, res.statusCode, res.json().error]).toEqual([sourceVersion, 409, { code: 'conflict', message: M.sourceChanged }]);
  }
  for (const body of [undefined, {}, [2]]) {
    expect((await call('POST', `/api/imports/${view.id}/run`, body)).json().error).toEqual({ code: 'conflict', message: M.sourceChanged });
  }
  const stranger = await s.h.signUpVerified();
  expect((await call('POST', `/api/imports/${view.id}/run`, { ready: 2, sourceVersion: view.sourceVersion }, stranger.cookie)).statusCode).toBe(404);
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  await expect(runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: noAdd, reads: new ReadSlots() }, me, view.id, { ready: 2, sourceVersion: view.sourceVersion }))
    .rejects.toMatchObject({ code: 'forbidden' });
  // The server reading two files already: nothing is claimed.
  const full = new ReadSlots();
  full.take('another account');
  full.take('a third');
  await expect(runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: s.store, reads: full }, me, view.id, { ready: 2, sourceVersion: view.sourceVersion }))
    .rejects.toMatchObject({ code: 'busy', message: M.busy });
  expect(await state(view.id)).toBe('checked');
  // A change of how the file is read undoes the check.
  const again = (await call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: view.sourceVersion })).json() as ImportView;
  expect(again.sourceVersion).toBe(view.sourceVersion + 1);
  expect((await run(view, 2)).json().error).toEqual({ code: 'conflict', message: M.sourceChanged });
  expect((await run(again, 2)).json().error).toEqual({ code: 'conflict', message: M.notChecked });
  expect(await loads()).toEqual([]);
});

test('a check that found no ready line has nothing to import, into a table or a new one: the import stays checked, and nothing is made', async () => {
  const { s, upload, check, run, loads, state, call, tablesNamed } = await setup();
  const view = await upload(csvOf(NAMES, [['T-1', 'soon', 'North 40', 'Truck 1', '1', '1', '', '', '']]));
  const checked = (await check(view)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 0, problemLines: 1 });
  const res = await run(checked, 0);
  expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: M.noneReady }]);
  expect([await state(view.id), await loads()]).toEqual(['checked', []]);

  const fresh = await upload(csvOf(['Ticket', 'Tons'], [['00123', 'heavy']]), 'Deliveries 2025.csv', `/api/apps/${s.ctx.appId}/imports`);
  const newTable = { name: 'Deliveries', fields: [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Tons', kind: 'number' }] };
  const none = (await call('POST', `/api/imports/${fresh.id}/check`, { newTable, sourceVersion: fresh.sourceVersion })).json() as ImportView;
  expect(none.check).toMatchObject({ ready: 0, problemLines: 1 });
  const refused = await run(none, 0);
  expect([refused.statusCode, refused.json().error]).toEqual([409, { code: 'conflict', message: M.noneReady }]);
  expect([await state(fresh.id), await tablesNamed('Deliveries')]).toEqual(['checked', []]);
});

test('a record the lines link to is deleted after the check, or a choice is taken off its field: nothing is added, the person is told to check again, and the second check is right', async () => {
  const { s, grade, upload, check, run, loads, file, state } = await setup();
  const view = await upload(file);
  await check(view);
  await s.store.delete(s.ctx, s.trucks, s.r.truck2.id);
  const res = await run(view, 2);
  expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: M.changed }]);
  expect([await loads(), await state(view.id)]).toEqual([[], 'checked']);
  const again = (await check(view)).json() as ImportView;
  expect(again.check).toMatchObject({ ready: 1, problemLines: 6 });
  // The one ready line holds the grade `no. 2`: without that choice it is ready no longer.
  await updateField(s.h.pool, s.ctx, grade, { options: ['No. 1'] });
  expect((await run(again, 1)).json().error).toEqual({ code: 'conflict', message: M.changed });
  expect(await loads()).toEqual([]);
  await updateField(s.h.pool, s.ctx, grade, { options: ['No. 1', 'No. 2'] });
  expect((await run(again, 1)).json().result).toMatchObject({ added: 1 });
  expect(await loads()).toHaveLength(1);
});

test('a field a column goes into, deleted after the check or while the run reads the file, adds nothing and says to check again', async () => {
  const { s, paid, upload, check, run, count, file, me, state } = await setup();
  const view = await upload(file);
  await check(view);
  await deleteField(s.h.pool, s.ctx, s.f.notes);
  const res = await run(view, 2);
  expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: M.changed }]);
  expect([await count(), await state(view.id)]).toEqual([0, 'checked']);

  // Under way: the store was asked and the fields read before the field went; the file is read, then the records added.
  const other = await upload(file);
  const checked = (await check(other)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 2 });
  const held = gate();
  const reached = gate();
  class Held extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      reached.release();
      await held.held;
      return super.matchText(...a);
    }
  }
  const running = runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() }, me, other.id,
    { ready: 2, sourceVersion: other.sourceVersion }).catch((err: unknown) => err);
  await reached.held;
  await deleteField(s.h.pool, s.ctx, paid);
  held.release();
  expect(await running).toMatchObject({ code: 'conflict', message: M.changed });
  expect([await count(), await state(other.id)]).toEqual([0, 'checked']);
});

test('a choice taken off a field after the run read the table is seen by the run, which adds nothing; one sent while the run adds waits for it, and the records are the design\'s they were checked by', async () => {
  const { s, grade, upload, check, count, file, me, state, loads } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  // Line 2 holds the grade `no. 2`.
  expect(checked.check).toMatchObject({ ready: 2 });
  const holding = (where: 'matchText' | 'add') => {
    const held = gate();
    const reached = gate();
    class Held extends RecordStore {
      override async matchText(...a: Parameters<RecordStore['matchText']>) {
        if (where === 'matchText') {
          reached.release();
          await held.held;
        }
        return super.matchText(...a);
      }
      override async bulkAdd(...a: Parameters<RecordStore['bulkAdd']>): Promise<BulkAdd> {
        const bulk = await super.bulkAdd(...a);
        return { ...bulk, add: async (client, inputs) => {
          if (where === 'add') {
            reached.release();
            await held.held;
          }
          return bulk.add(client, inputs);
        } };
      }
    }
    const running = runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() }, me, view.id,
      { ready: 2, sourceVersion: checked.sourceVersion }).catch((err: unknown) => err);
    return { running, reached: reached.held, release: held.release };
  };
  // Taken off while the run reads the file, before its transaction: the run sees the design moved, and adds nothing.
  const early = holding('matchText');
  await early.reached;
  await updateField(s.h.pool, s.ctx, grade, { options: ['No. 1'] });
  early.release();
  expect(await early.running).toMatchObject({ code: 'conflict', message: M.changed });
  expect([await count(), await state(view.id)]).toEqual([0, 'checked']);
  await updateField(s.h.pool, s.ctx, grade, { options: ['No. 1', 'No. 2'] });

  // Sent while the run adds: the change waits for the table's row, which the run holds until it has committed.
  const late = holding('add');
  await late.reached;
  const lockSent = whenSent(/from core\.tables where id = .* for update/);
  let change: ReturnType<typeof updateField>;
  try {
    change = updateField(s.h.pool, s.ctx, grade, { options: ['No. 1', 'No. 2', 'No. 3'] });
    await lockSent.held;
    await someoneWaits(s.h);
  } finally {
    lockSent.restore();
    late.release();
  }
  expect(await late.running).toMatchObject({ state: 'imported', result: { added: 2 } });
  expect((await change).options).toEqual(['No. 1', 'No. 2', 'No. 3']);
  expect((await loads()).map((r) => r.values[grade])).toEqual(['No. 2', 'No. 1']);
});

test('while a run is adding, the import reads as being added at once, and a second run, a check, a new reading and a discard are refused; then it is imported', async () => {
  const { s, upload, check, run, loads, call, file, me } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  const held = gate();
  const reached = gate();
  class Held extends RecordStore {
    override async bulkAdd(...a: Parameters<RecordStore['bulkAdd']>): Promise<BulkAdd> {
      const bulk = await super.bulkAdd(...a);
      return { ...bulk, add: async (client, inputs) => {
        reached.release();
        await held.held;
        return bulk.add(client, inputs);
      } };
    }
  }
  const running = runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() }, me, view.id,
    { ready: 2, sourceVersion: checked.sourceVersion });
  try {
    await reached.held;
    expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'importing', result: null });
    const busy = { code: 'conflict', message: M.importing };
    const second = await run(checked, 2);
    expect([second.statusCode, second.json().error]).toEqual([409, busy]);
    const again = await check(checked);
    expect([again.statusCode, again.json().error]).toEqual([409, busy]);
    const source = await call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: checked.sourceVersion });
    expect([source.statusCode, source.json().error]).toEqual([409, busy]);
    const discard = await s.h.app.inject({ method: 'DELETE', url: `/api/imports/${view.id}`, headers: { cookie: s.cookie } });
    expect([discard.statusCode, discard.json().error]).toEqual([409, busy]);
    expect(await loads()).toEqual([]);
  } finally {
    held.release();
  }
  expect(await running).toMatchObject({ state: 'imported', result: { added: 2 } });
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'imported', result: { added: 2 } });
  expect(await loads()).toHaveLength(2);
});

test('Import pressed again while the first run reads the file, or while it adds, is told the import is being added; any other reading of the account is still told files are being read; the records are added once', async () => {
  const { s, upload, check, loads, file, me, state } = await setup();
  const view = await upload(file);
  const other = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  const otherChecked = (await check(other)).json() as ImportView;
  const reading = gate();
  const adding = gate();
  const held = { reading: gate(), adding: gate() };
  class Held extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      reading.release();
      await held.reading.held;
      return super.matchText(...a);
    }
    override async bulkAdd(...a: Parameters<RecordStore['bulkAdd']>): Promise<BulkAdd> {
      const bulk = await super.bulkAdd(...a);
      return { ...bulk, add: async (client, inputs) => {
        adding.release();
        await held.adding.held;
        return bulk.add(client, inputs);
      } };
    }
  }
  // One server process: the presses share its read slots.
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() };
  const body = { ready: 2, sourceVersion: checked.sourceVersion };
  const first = runImport(deps, me, view.id, body).catch((err: unknown) => err);
  const beingAdded = { code: 'conflict', message: M.importing };
  const busy = { code: 'busy', message: M.busy };
  try {
    // Reading the file, before its claim: the import is still checked.
    await reading.held;
    expect(await state(view.id)).toBe('checked');
    await expect(runImport(deps, me, view.id, body)).rejects.toMatchObject(beingAdded);
    // Another import of the account, and a check of this one, wait for the account's one reading.
    await expect(runImport(deps, me, other.id, { ready: 2, sourceVersion: otherChecked.sourceVersion })).rejects.toMatchObject(busy);
    await expect(checkImport(deps, me, view.id, { match: checked.match, sourceVersion: checked.sourceVersion })).rejects.toMatchObject(busy);
    held.reading.release();
    // Adding, after its claim.
    await adding.held;
    expect(await state(view.id)).toBe('importing');
    await expect(runImport(deps, me, view.id, body)).rejects.toMatchObject(beingAdded);
    await expect(runImport(deps, me, other.id, { ready: 2, sourceVersion: otherChecked.sourceVersion })).rejects.toMatchObject(busy);
    expect(await loads()).toEqual([]);
  } finally {
    held.reading.release();
    held.adding.release();
  }
  const done = await first;
  expect(done).toMatchObject({ state: 'imported', result: { added: 2 } });
  // Done: sent again, it answers what the first did; the slot is free for the account's other import.
  expect(await runImport(deps, me, view.id, body)).toEqual(done);
  expect(await loads()).toHaveLength(2);
  expect(await state(other.id)).toBe('checked');
});

test('Import pressed again on an import that is gone by the time its own run is found reading it is told the import is not found, and nothing is added', async () => {
  const { s, upload, check, loads, file, me } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  const reading = gate();
  const held = gate();
  class Held extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      reading.release();
      await held.held;
      return super.matchText(...a);
    }
  }
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() };
  const body = { ready: 2, sourceVersion: checked.sourceVersion };
  const first = runImport(deps, me, view.id, body).catch((err: unknown) => err);
  let second: unknown;
  try {
    await reading.held;
    // The second press reads the import (its first reading of the row), finds the account's slot held by this import's
    // run, and reads the row again: just before that, the import is swept.
    const swept = whenSent(/from core\.imports\s+where id = \$1 and user_id = \$2 and account_id = \$3/, 2,
      () => s.h.pool.query('delete from core.imports where id = $1', [view.id]));
    try {
      second = await runImport(deps, me, view.id, body).catch((err: unknown) => err);
      await swept.held;
    } finally {
      swept.restore();
    }
  } finally {
    held.release();
  }
  expect(second).toMatchObject({ code: 'not_found' });
  expect(await first).toMatchObject({ code: 'not_found' });
  expect(await loads()).toEqual([]);
});

test('a check or a new reading of the file that lands while the run reads the file, before its claim, wins: the run claims nothing and adds nothing', async () => {
  const { s, upload, check, call, count, file, me, state } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  const runWhile = async (between: () => Promise<unknown>) => {
    const reached = gate();
    const held = gate();
    class Held extends RecordStore {
      override async matchText(...a: Parameters<RecordStore['matchText']>) {
        reached.release();
        await held.held;
        return super.matchText(...a);
      }
    }
    const running = runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() }, me, view.id,
      { ready: 2, sourceVersion: checked.sourceVersion }).catch((err: unknown) => err);
    await reached.held;
    await between();
    held.release();
    return running;
  };
  // Checked again with the date left out: the line whose date was wrong is ready too now.
  const without = checked.match!.map((m) => (m.fieldId === s.f.date ? { ...m, fieldId: null } : m));
  expect(await runWhile(async () => expect((await check(checked, without)).json().check).toMatchObject({ ready: 3 })))
    .toMatchObject({ code: 'conflict', message: M.changed });
  expect([await count(), await state(view.id)]).toEqual([0, 'checked']);
  // Checked again with Notes left out: as many lines are ready, but the run was built from the match before it.
  const noNotes = checked.match!.map((m) => (m.fieldId === s.f.notes ? { ...m, fieldId: null } : m));
  await check(checked);
  expect(await runWhile(async () => expect((await check(checked, noNotes)).json().check).toMatchObject({ ready: 2 })))
    .toMatchObject({ code: 'conflict', message: M.changed });
  expect([await count(), await state(view.id)]).toEqual([0, 'checked']);
  // Checked as it was, then read again while the run reads.
  await check(checked);
  expect(await runWhile(() => call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: checked.sourceVersion })))
    .toMatchObject({ code: 'conflict', message: M.sourceChanged });
  expect([await count(), await state(view.id)]).toEqual([0, 'uploaded']);
});

test('a run that died leaves its import being added only until it is next read: it is checked again, and its run adds once', async () => {
  const { s, upload, check, run, loads, call, file, state, me } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  await s.h.pool.query(`update core.imports set state = 'importing' where id = $1`, [view.id]);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'checked' });
  expect(await state(view.id)).toBe('checked');
  // Planted again, and found by the run itself.
  await s.h.pool.query(`update core.imports set state = 'importing' where id = $1`, [view.id]);
  expect((await run(checked, 2)).json()).toMatchObject({ state: 'imported', result: { added: 2 } });
  expect((await run(checked, 2)).json()).toMatchObject({ state: 'imported', result: { added: 2 } });
  expect(await loads()).toHaveLength(2);
  // A run whose lock another connection holds is alive: refused, and nothing is claimed.
  const other = await upload(file);
  const second = (await check(other)).json() as ImportView;
  const holding = await s.h.pool.connect();
  try {
    await holding.query('select pg_advisory_lock(hashtextextended($1, 0))', [importLock(other.id)]);
    const res = await run(second, 2);
    expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: M.importing }]);
    expect(await state(other.id)).toBe('checked');
    // Its run alive and claimed, the account's one read is that run's: a second is told it is being added, not that files are being read.
    await s.h.pool.query(`update core.imports set state = 'importing' where id = $1`, [other.id]);
    const reading = new ReadSlots();
    reading.take(s.ctx.accountId);
    await expect(runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: s.store, reads: reading }, me, other.id, { ready: 2, sourceVersion: second.sourceVersion }))
      .rejects.toMatchObject({ code: 'conflict', message: M.importing });
    await s.h.pool.query(`update core.imports set state = 'checked' where id = $1`, [other.id]);
    await holding.query('select pg_advisory_unlock(hashtextextended($1, 0))', [importLock(other.id)]);
  } finally {
    holding.release();
  }
  expect((await run(second, 2)).json().result).toMatchObject({ added: 2 });
  expect(await loads()).toHaveLength(4);
});

test('1,200 lines are one transaction of three inserts on one connection; a failure in the last batch adds nothing, and the import can be run again', async () => {
  const { s, upload, check, run, loads, count } = await setup();
  const lines = Array.from({ length: 1200 }, (_, i) => [`T-${i}`, '2025-10-03', i % 2 ? 'North 40' : 'South 80', 'Truck 1', String(80000 + i), '30000', '', '', '']);
  const view = await upload(csvOf(NAMES, lines));
  const checked = (await check(view)).json() as ImportView;
  // The third insert is refused as a deadlock would end it.
  const query = pg.Client.prototype.query;
  let inserts = 0;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (/^\s*insert into "acct_/.test(text) && ++inserts === 3) return Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  const failed = await run(checked, 1200);
  expect([failed.statusCode, failed.json().error]).toEqual([503, { code: 'busy', message: 'Someone else is changing this app. Try again.' }]);
  vi.restoreAllMocks();
  expect(await loads()).toEqual([]);
  expect((await s.h.pool.query<{ state: string }>('select state from core.imports')).rows).toEqual([{ state: 'checked' }]);

  const watch = watchConnections({ h: s.h });
  try {
    expect((await run(checked, 1200)).json().result).toMatchObject({ added: 1200 });
    const said = (sql: string) => (/pg_try_advisory_lock/.test(sql) ? 'lock' : /pg_advisory_unlock/.test(sql) ? 'unlock' : sql.trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase());
    // The import's row, then the table's row and its design (its table, then its fields), then the three inserts, then
    // the records counted once, on the account's billing row.
    expect(watch.sent.map(said)).toEqual(['lock', 'update core.imports', 'begin', 'select 1', 'select 1', 'select id,', 'select id,',
      'insert into', 'insert into', 'insert into', 'select plan,', 'update core.billing', 'update core.imports', 'commit', 'unlock']);
    expect(watch.sent.filter((sql) => /for share/.test(sql))).toEqual(['select 1 from core.tables where id = $1 for share']);
    expect(watch.released).toEqual([undefined]);
  } finally {
    watch.restore();
  }
  expect(await count()).toBe(1200);
});

test('the problem file, fixed, imports as exactly its lines: its two extra columns are skipped, and a weight below zero and text that looks like a formula come back as they were', async () => {
  const { upload, check, run, loads, values, problemLines, file } = await setup();
  const first = await upload(file);
  await run((await check(first)).json() as ImportView, 2);
  const { res } = await problemLines(first);
  // The office fixes each cell where it stands; what the same words say in the `What to fix` column does not matter, since that column is skipped.
  const fixed = res.payload.replaceAll('13/45/2025', '10/5/2025').replaceAll('North 4O', 'North 40').replace('T-4,2025-10-04,,', 'T-4,2025-10-04,South 80,')
    .replaceAll('heavy', '79000').replaceAll('maybe', 'no').replaceAll('No. 9', 'no. 1').replaceAll('10/3/25', '10/3/2025').replaceAll('Truck 9', 'Truck 2');
  const second = await upload(Buffer.from(fixed, 'utf8'), 'loads 2025 problems.csv');
  expect(second.source.columns.slice(0, 2)).toEqual(['Line in file', 'What to fix']);
  expect(second.match!.slice(0, 2).map((m) => m.fieldId)).toEqual([null, null]);
  expect(second.match!.slice(2).every((m) => m.fieldId !== null)).toBe(true);
  const checked = (await check(second)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 5, problemLines: 0 });
  expect((await run(checked, 5)).json().result).toMatchObject({ added: 5 });
  const all = (await loads()).map(values);
  expect(all).toHaveLength(7);
  expect(all.slice(2)).toEqual([
    ['T-2', '2025-10-05', 'North 40', 'Truck 1', 80000, 30000, false, null, null, 50000],
    ['T-3', '2025-10-04', 'North 40', 'Truck 1', 80000, 30000, false, null, null, 50000],
    ['T-4', '2025-10-04', 'South 80', 'Truck 1', 79000, 30000, false, 'No. 1', null, 49000],
    ['T-6', '2025-10-03', 'South 80', 'Truck 2', 1, 1, false, null, null, 0],
    ['T-7', '2025-10-05', 'North 40', 'Truck 1', -120, 30000, false, null, '=SUM(1)', -30120]]);
});

test('a workbook imports as a CSV file does: its numbers, its days and its ticks are read as what they are', async () => {
  const { upload, check, run, loads, values } = await setup();
  const bytes = await exported(NAMES, [[{ t: 'text', v: 'T-1' }, { t: 'date', v: '2025-10-03' }, { t: 'text', v: 'north 40' }, { t: 'text', v: 'Truck 1' },
    { t: 'number', v: '80140.5' }, { t: 'number', v: '30020' }, { t: 'text', v: 'Y' }, { t: 'text', v: 'No. 2' }, { t: 'empty' }]]);
  const view = await upload(bytes, 'loads.xlsx');
  const checked = (await check(view)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 1, problemLines: 0, monthFirst: false });
  await run(checked, 1);
  expect((await loads()).map(values)).toEqual([['T-1', '2025-10-03', 'North 40', 'Truck 1', 80140.5, 30020, true, 'No. 2', null, 50120.5]]);
});

test('a role holder imports under their own rights: the lines their role would not let them see are not added, the maker is theirs, and a role that loses add adds nothing', async () => {
  const { s, upload, check, run, loads, state } = await setup();
  const ruledLoads = rule({ add: true, records: { match: 'all', conditions: [{ fieldId: s.f.notes, op: 'isNot', value: 'secret' }] } });
  const ruled = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'ruled@example.com', { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: ruledLoads });
  const lines = [['T-1', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', 'ok'], ['T-2', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', 'secret'],
    ['T-3', '2025-10-03', 'North 40', 'Truck 1', '2', '1', '', '', '']];
  const theirs = await upload(csvOf(NAMES, lines), 'loads.csv', undefined, ruled.cookie);
  const checked = (await check(theirs, theirs.match, ruled.cookie)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 2, problemLines: 1, first: [{ line: 3, column: null, text: null, message: M.outOfSight }] });
  const res = await run(checked, 2, ruled.cookie);
  expect([res.statusCode, res.json().result]).toEqual([200, { added: 2, tableId: s.loads.id, tableName: 'Loads' }]);
  expect((await loads()).map((r) => r.values[s.f.ticket])).toEqual(['T-1', 'T-3']);
  const by = await s.h.pool.query(`select distinct created_by::text as made from ${qualified(s.ctx.accountId, s.loads.id)}`);
  expect(by.rows).toEqual([{ made: ruled.userId }]);

  const lost = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'lost@example.com', { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) });
  const mine = await upload(csvOf(NAMES, lines.slice(0, 1)), 'loads.csv', undefined, lost.cookie);
  const mineChecked = (await check(mine, mine.match, lost.cookie)).json() as ImportView;
  await updateRole(s.h.pool, s.ctx, lost.roleId, { name: 'lost@example.com', version: 1, tables: { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: rule() } }, new ReadGate());
  const refused = await run(mineChecked, 1, lost.cookie);
  expect([refused.statusCode, refused.json().error.message]).toEqual([403, "Your role can't add records to this table."]);
  expect([await state(mine.id), (await loads()).length]).toEqual(['checked', 2]);
});

test('the lines are added in batches the record store takes: the import\'s batch and the store\'s are one number', async () => {
  expect(BULK_BATCH).toBe(IMPORT_LIMITS.batch);
  const { upload, check, run, count } = await setup();
  const lines = Array.from({ length: 1200 }, (_, i) => [`T-${i}`, '2025-10-03', 'North 40', 'Truck 1', String(80000 + i), '30000', '', '', '']);
  const checked = (await check(await upload(csvOf(NAMES, lines)))).json() as ImportView;
  expect((await run(checked, 1200)).json().result).toMatchObject({ added: 1200 });
  expect(await count()).toBe(1200);
});

test('a new table from a file is refused to one who may not design the app before anything is read or claimed', async () => {
  const { s, deliveries, state, me } = await setup();
  const person = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'office@example.com', { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) });
  await addAdmin(s.h.pool, s.ctx.appId, person.userId);
  const theirs = await deliveries(DELIVERED, 'Deliveries', person.cookie);
  await setMemberRole(s.h.pool, s.ctx, person.userId, { role: person.roleId });
  const them: Me = { ...me, userId: person.userId, email: 'office@example.com', isOwner: false };
  // The account is reading a file already: the right to design is asked first, so the answer is that, not that files are being read.
  const reading = new ReadSlots();
  reading.take(s.ctx.accountId);
  await expect(runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: s.store, reads: reading }, them, theirs.id, { ready: 2, sourceVersion: theirs.sourceVersion }))
    .rejects.toMatchObject({ code: 'forbidden', message: "You don't have access to this app" });
  expect(await state(theirs.id)).toBe('checked');
});

test('a file is kept for its run however late in its day the run starts', async () => {
  const { s, upload, check, run, file } = await setup();
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  // Its import is nearly a day old, and its file's claim falls due in a few minutes.
  await s.h.pool.query(`update core.imports set created_at = now() - interval '23 hours 55 minutes' where id = $1`, [view.id]);
  await s.h.pool.query(`update core.file_removals set not_before = now() + interval '5 minutes' where file_id = $1`, [view.id]);
  expect((await run(checked, 2)).json().result).toMatchObject({ added: 2 });
  const due = await s.h.pool.query<{ later: boolean }>(`select not_before > now() + interval '30 minutes' as later from core.file_removals where file_id = $1`, [view.id]);
  expect(due.rows).toEqual([{ later: true }]);
});

test('a new table from a file: the table and its fields are made and the lines added in one transaction; a name taken meanwhile makes nothing', async () => {
  const { s, call, run, tablesNamed, schemaObjects, allFields, deliveries, newTableOf, state } = await setup();
  const [one, two] = [await deliveries(DELIVERED), await deliveries(DELIVERED)];
  const res = await run(one, 2);
  expect(res.json()).toMatchObject({ state: 'imported', target: { kind: 'new' }, result: { added: 2, tableName: 'Deliveries' } });
  const [made] = await tablesNamed('Deliveries');
  expect(res.json().result.tableId).toBe(made!.id);
  expect(made!.fields.map((f) => [f.name, f.type, f.required, f.options])).toEqual([
    ['Ticket', 'text', false, null], ['Hauled', 'date', false, null], ['Crop', 'choice', false, ['Potatoes', 'Sweet corn']], ['Tons', 'number', false, null]]);
  // Its records are named by its first field, as a table a person makes is.
  expect(made!.labelFieldId).toBeNull();
  const records = (await s.store.list(s.ctx, made!, {})).items.map((r) => made!.fields.map((f) => r.values[f.id]));
  expect(records).toEqual([['00123', '2025-10-03', 'Potatoes', 25.06], ['00125', '2025-10-04', 'Sweet corn', -1.5]]);
  expect((await call('GET', `/api/imports/${one.id}`)).json()).toEqual(res.json());
  // The second import of the same name: its table cannot be made, so nothing of it is, and it can be checked under another name.
  const [objects, fields] = [await schemaObjects(), await allFields()];
  const taken = await run(two, 2);
  expect([taken.statusCode, taken.json().error]).toEqual([422, { code: 'invalid', message: 'Some fields need attention', fields: { name: 'A table named "Deliveries" already exists' } }]);
  expect([await tablesNamed('Deliveries'), await schemaObjects(), await allFields(), await state(two.id)]).toEqual([[made], objects, fields, 'checked']);
  const again = (await call('POST', `/api/imports/${two.id}/check`, { newTable: newTableOf('Deliveries 2'), sourceVersion: two.sourceVersion })).json() as ImportView;
  expect((await run(again, 2)).json().result).toMatchObject({ added: 2, tableName: 'Deliveries 2' });
});

test('a new table whose last batch of records, or whose last field, fails leaves no table, no field, no record and nothing in the schema; run again, it is made once', async () => {
  const { s, run, tablesNamed, schemaObjects, allFields, deliveries, state } = await setup();
  const checked = await deliveries(manyDeliveries(1200));
  expect(checked.check).toMatchObject({ ready: 1200, problemLines: 0 });
  const before = [await schemaObjects(), await allFields()];
  const nothingMade = async () => expect([await tablesNamed('Deliveries'), await schemaObjects(), await allFields(), await state(checked.id)])
    .toEqual([[], ...before, 'checked']);
  const busy = [503, { code: 'busy', message: 'Someone else is changing this app. Try again.' }];
  // The third and last insert of records.
  failing(/^\s*insert into "acct_/, 3);
  const lastRecords = await run(checked, 1200);
  vi.restoreAllMocks();
  expect([lastRecords.statusCode, lastRecords.json().error]).toEqual(busy);
  await nothingMade();
  // The column of the fourth and last field.
  failing(/^\s*alter table "acct_/, 4);
  const lastField = await run(checked, 1200);
  vi.restoreAllMocks();
  expect([lastField.statusCode, lastField.json().error]).toEqual(busy);
  await nothingMade();
  const done = await run(checked, 1200);
  expect(done.json()).toMatchObject({ state: 'imported', result: { added: 1200, tableName: 'Deliveries' } });
  const [made] = await tablesNamed('Deliveries');
  expect(made!.fields).toHaveLength(4);
  expect((await s.h.pool.query(`select count(*)::int as n from ${qualified(s.ctx.accountId, made!.id)}`)).rows).toEqual([{ n: 1200 }]);
});

test('a new table from a file sent twice at once is made once; two imports making one name at once make one table, and the other is told the name is taken, with nothing of it left', async () => {
  const { s, run, call, tablesNamed, schemaObjects, allFields, deliveries, state, me } = await setup();
  const checked = await deliveries(DELIVERED);
  const both = await Promise.all([run(checked, 2), run(checked, 2)]);
  const done = both.filter((r) => r.statusCode === 200);
  expect(done.length).toBeGreaterThanOrEqual(1);
  for (const r of both) {
    if (r.statusCode === 200) expect(r.json()).toEqual(done[0]!.json());
    // Being added, whether the first has claimed the import or still reads the file before its claim.
    else expect([r.statusCode, r.json().error]).toEqual([409, { code: 'conflict', message: M.importing }]);
  }
  const [made] = await tablesNamed('Deliveries');
  expect(await tablesNamed('Deliveries')).toHaveLength(1);
  expect((await s.store.list(s.ctx, made!, {})).items).toHaveLength(2);
  const later = await run(checked, 2);
  expect([later.statusCode, later.json()]).toEqual([200, done[0]!.json()]);
  expect((await call('GET', `/api/imports/${checked.id}`)).json()).toEqual(done[0]!.json());

  const [one, two] = [await deliveries(DELIVERED, 'Sales'), await deliveries(DELIVERED, 'Sales')];
  const [objects, fields] = [await schemaObjects(), await allFields()];
  // One account reads one file at a time in a server process: the two runs are two processes' (a read slot each).
  // Each run is held once its table is made, until the other has sent its own table's insert and is seen waiting on
  // the first: the two overlap.
  const tableMade = gate();
  const secondInsert = whenSent(/^\s*insert into core\.tables/, 2);
  class Waits extends RecordStore {
    override async bulkAddToTableMadeHere(...a: Parameters<RecordStore['bulkAddToTableMadeHere']>): Promise<BulkAdd> {
      await secondInsert.held;
      await someoneWaits(s.h);
      tableMade.release();
      return super.bulkAddToTableMadeHere(...a);
    }
  }
  const waits = new Waits(s.h.pool, authorize);
  const inProcess = (view: ImportView) => runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: waits, reads: new ReadSlots() }, me, view.id,
    { ready: 2, sourceVersion: view.sourceVersion }).catch((err: unknown) => err);
  let raced: unknown[];
  try {
    raced = await Promise.all([inProcess(one), inProcess(two)]);
    await tableMade.held;
  } finally {
    secondInsert.restore();
  }
  const won = raced.find((r) => !(r instanceof Error)) as ImportView;
  expect(raced.filter((r) => r instanceof Error)).toMatchObject([
    { code: 'invalid', message: 'Some fields need attention', fields: { name: 'A table named "Sales" already exists' } }]);
  expect((await tablesNamed('Sales')).map((t) => t.id)).toEqual([won.result!.tableId]);
  // What the schema gained is the winner's table alone, and the fields its four.
  const own = `t_${won.result!.tableId.replaceAll('-', '')}`;
  const gained = (await schemaObjects()).filter((n) => !objects.includes(n));
  expect(gained.length).toBeGreaterThan(0);
  expect(gained.every((n) => n.startsWith(own))).toBe(true);
  expect(await allFields()).toBe(fields + 4);
  expect(await state(won.id === one.id ? two.id : one.id)).toBe('checked');
});

test('a new table from a file is made only by whoever designs the app, and never while the app is seen as a role', async () => {
  const { s, run, tablesNamed, deliveries, state } = await setup();
  const person = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'office@example.com', { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) });
  await addAdmin(s.h.pool, s.ctx.appId, person.userId);
  const theirs = await deliveries(DELIVERED, 'Deliveries', person.cookie);
  // No longer an App admin: a role holder adds records, and designs nothing.
  await setMemberRole(s.h.pool, s.ctx, person.userId, { role: person.roleId });
  const refused = await run(theirs, 2, person.cookie);
  expect([refused.statusCode, refused.json().error]).toEqual([403, { code: 'forbidden', message: "You don't have access to this app" }]);
  expect([await state(theirs.id), await tablesNamed('Deliveries')]).toEqual(['checked', []]);
  const mine = await deliveries(DELIVERED, 'Deliveries');
  const seeing = await s.h.app.inject({ method: 'POST', url: `/api/imports/${mine.id}/run`,
    headers: { cookie: s.cookie, 'x-shortline-see-as': `${s.ctx.appId}/${person.roleId}` }, payload: { ready: 2, sourceVersion: mine.sourceVersion } });
  expect([seeing.statusCode, seeing.json().error]).toEqual([403, { code: 'forbidden', message: ROLE_MESSAGES.seeingAs }]);
  expect([await state(mine.id), await tablesNamed('Deliveries')]).toEqual(['checked', []]);
  // An App admin again, they make it.
  await addAdmin(s.h.pool, s.ctx.appId, person.userId);
  expect((await run(theirs, 2, person.cookie)).json()).toMatchObject({ state: 'imported', result: { added: 2, tableName: 'Deliveries' } });
});

test('a new table is made and its records added on the run\'s one connection: nothing is read or written on another while its transaction is open', async () => {
  const { s, run, deliveries } = await setup();
  const checked = await deliveries(manyDeliveries(600));
  // Its records are added to a table made in the run's own transaction, the one way that reads no automation.
  const watched = vi.spyOn(RecordStore.prototype, 'bulkAdd');
  const madeHere = vi.spyOn(RecordStore.prototype, 'bulkAddToTableMadeHere');
  const log: string[] = [];
  const query = s.h.pool.query.bind(s.h.pool) as (...a: unknown[]) => unknown;
  vi.spyOn(s.h.pool, 'query').mockImplementation(((...a: unknown[]) => {
    log.push(`pool ${String(a[0])}`);
    return query(...a);
  }) as never);
  const watch = watchConnections({ h: s.h }, async (sql) => {
    log.push(`run ${sql}`);
  });
  try {
    expect((await run(checked, 600)).json().result).toMatchObject({ added: 600, tableName: 'Deliveries' });
    const said = (sql: string) => (/pg_try_advisory_lock/.test(sql) ? 'lock' : /pg_advisory_unlock/.test(sql) ? 'unlock' : sql.trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase());
    const field = ['select id', 'select count(*)::int', 'insert into', 'alter table'];
    expect(watch.sent.map(said)).toEqual(['lock', 'update core.imports', 'begin', 'select 1', 'insert into', 'create table', ...field, ...field, ...field, ...field,
      'select id,', 'select id,', 'select t.xmin', 'insert into', 'insert into', 'select plan,', 'update core.billing', 'update core.imports', 'commit', 'unlock']);
    expect([watched.mock.calls.length, madeHere.mock.calls.length]).toEqual([0, 1]);
    expect(watch.released).toEqual([undefined]);
    const open = log.slice(log.indexOf('run begin'), log.indexOf('run commit') + 1);
    expect(open.length).toBeGreaterThan(20);
    expect(open.filter((l) => !l.startsWith('run '))).toEqual([]);
  } finally {
    watch.restore();
  }
});

test('a new table\'s choice field is made with the list its check stored: a list the designer would refuse is told under its column, and a list gone is a change since the check; nothing is made', async () => {
  const { s, run, tablesNamed, allFields, deliveries, state } = await setup();
  const checked = await deliveries(DELIVERED);
  const stored = (await s.h.pool.query<{ choices: unknown }>(`select checked->'choices' as choices from core.imports where id = $1`, [checked.id])).rows[0]!.choices;
  expect(stored).toEqual({ 2: ['Potatoes', 'Sweet corn'] });
  const fields = await allFields();
  const plant = (choices: unknown) => s.h.pool.query(`update core.imports set checked = jsonb_set(checked, '{choices}', $2::jsonb) where id = $1`, [checked.id, JSON.stringify(choices)]);
  await plant({ 2: ['Potatoes', 'POTATOES'] });
  const repeated = await run(checked, 2);
  expect([repeated.statusCode, repeated.json().error]).toEqual([422, { code: 'invalid', message: 'Some fields need attention', fields: { 'fields.2': "Choices can't repeat" } }]);
  for (const choices of [{}, { 2: [] }]) {
    await plant(choices);
    const gone = await run(checked, 2);
    expect([gone.statusCode, gone.json().error]).toEqual([409, { code: 'conflict', message: M.changed }]);
  }
  expect([await tablesNamed('Deliveries'), await allFields(), await state(checked.id)]).toEqual([[], fields, 'checked']);
  await plant(stored);
  expect((await run(checked, 2)).json().result).toMatchObject({ added: 2 });
});

test('the check counts the automations an import can set off, as they are now, naming them only to a designer; only Import reads them for its records, and it queues a run for each record that sets one off', async () => {
  const { s, upload, check, run, call, file, problemLines } = await setup();
  const store = new RecordStore(s.h.pool, authorize, { watch: s.h.outbox });
  const automate = (name: string, trigger: Record<string, unknown>, enabled = true, conditions: unknown[] = []) => createAutomation(s.h.pool, store, s.ctx, s.loads.id, {
    name, enabled, trigger, filter: { match: 'all', conditions },
    actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'Load {Ticket}', body: 'Added.' }] });
  const office = await automate('Tell the office', { kind: 'added' });
  const yard = await automate('Tell the yard', { kind: 'added' });
  // One that runs when a record comes to meet its conditions can be set off by a record added too; none of these does.
  await automate('Heavy loads', { kind: 'reaches' }, true, [{ fieldId: s.f.gross, op: 'gt', value: '100000' }]);
  await automate('Tell nobody', { kind: 'added' }, false);
  await automate('Tell of a change', { kind: 'changed', fieldIds: [] });
  const read = vi.spyOn(s.h.outbox, 'forTable');
  const madeHere = vi.spyOn(RecordStore.prototype, 'bulkAddToTableMadeHere');
  const first = await upload(file);
  expect(first.check).toBeNull();
  // A first check, then the file read again: a new reading has no check, and the line comes back with the next one.
  expect((await check(first)).json().check).toMatchObject({ automationCount: 3 });
  const view = (await call('PUT', `/api/imports/${first.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: first.sourceVersion })).json() as ImportView;
  expect([view.sourceVersion, view.check]).toEqual([first.sourceVersion + 1, null]);
  const checked = (await check(view)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 2, automationCount: 3, automations: ['Tell the office', 'Tell the yard', 'Heavy loads'] });
  // The check's problem file is downloaded as the import is read.
  expect((await problemLines(checked)).lines.length).toBeGreaterThan(1);
  // Turned off before Import, it is no longer counted once the import is read again.
  const { name, trigger, filter, actions } = yard;
  await updateAutomation(s.h.pool, store, s.ctx, yard.id, { name, enabled: false, trigger, filter, actions, version: yard.version });
  expect((await call('GET', `/api/imports/${checked.id}`)).json().check).toMatchObject({ automationCount: 2, automations: ['Tell the office', 'Heavy loads'] });

  // Someone who may add loads but not design the app is told how many, and no name is anywhere in what they are sent.
  const person = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'office@example.com', { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) });
  const theirs = await upload(file, 'loads 2025.csv', `/api/tables/${s.loads.id}/imports`, person.cookie);
  const told = await check(theirs, theirs.match, person.cookie);
  expect(told.json().check).toMatchObject({ automationCount: 2, automations: [] });
  const again = await call('GET', `/api/imports/${theirs.id}`, undefined, person.cookie);
  for (const said of [told.payload, again.payload]) for (const n of ['Tell the office', 'Heavy loads']) expect(said).not.toContain(n);
  // Uploads, checks, new readings, problem files and reads judge records and add none: no automation of the table was read for its records.
  expect(read).not.toHaveBeenCalled();

  const done = (await run(checked, 2)).json() as ImportView;
  expect(done.result).toMatchObject({ added: 2 });
  expect(done.check).toMatchObject({ automationCount: 2, automations: ['Tell the office', 'Heavy loads'] });
  expect(read).toHaveBeenCalledTimes(1);
  // Import pressed again is answered with what the first press did, the line counted the same way, and adds nothing.
  const second = await run(checked, 2);
  expect([second.statusCode, second.json().result, second.json().check]).toEqual([200, done.result,
    expect.objectContaining({ automationCount: 2, automations: ['Tell the office', 'Heavy loads'] })]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(madeHere).not.toHaveBeenCalled();
  const added = (await s.store.list(s.ctx, s.loads, { limit: 10 })).items.map((r) => r.id);
  const runs = await s.h.pool.query<{ automation_id: string; record_id: string }>('select automation_id, record_id::text as record_id from core.automation_runs order by id');
  expect(runs.rows).toEqual(added.map((id) => ({ automation_id: office.id, record_id: id })));
  const before = s.h.mailer.sent.length;
  expect(await s.h.worker.drain()).toBe(2);
  expect(s.h.mailer.sent.slice(before).map((m) => m.subject).sort()).toEqual(['Load T-1', 'Load T-5']);
});

test('an import\'s run reads its table\'s automations once it holds the table: automations changed while it reads its file are queued as saved, and its answer counts what it queued', async () => {
  const { s, upload, check, file, me } = await setup();
  const store = new RecordStore(s.h.pool, authorize, { watch: s.h.outbox });
  const automate = (name: string, enabled: boolean, conditions: unknown[] = []) => createAutomation(s.h.pool, store, s.ctx, s.loads.id, {
    name, enabled, trigger: { kind: 'added' }, filter: { match: 'all', conditions },
    actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'Load {Ticket}', body: 'Added.' }] });
  const office = await automate('Tell the office', true);
  const yard = await automate('Tell the yard', false);
  const heavy = await automate('Heavy loads', true);
  const view = await upload(file);
  const checked = (await check(view)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 2, automationCount: 2 });
  // The run is held while it reads its file for the links its lines name, before it holds the table.
  const held = gate();
  const reached = gate();
  class Held extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      reached.release();
      await held.held;
      return super.matchText(...a);
    }
  }
  const read = vi.spyOn(s.h.outbox, 'forTable');
  const running = runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize, { watch: s.h.outbox }), reads: new ReadSlots() }, me, view.id,
    { ready: 2, sourceVersion: checked.sourceVersion });
  await reached.held;
  // Meanwhile the yard's automation is turned on, and Heavy loads given a condition only T-1's gross of 80,140 meets.
  await updateAutomation(s.h.pool, store, s.ctx, yard.id, { name: yard.name, enabled: true, trigger: yard.trigger, filter: yard.filter, actions: yard.actions, version: yard.version });
  await updateAutomation(s.h.pool, store, s.ctx, heavy.id, { name: heavy.name, enabled: true, trigger: heavy.trigger,
    filter: { match: 'all', conditions: [{ fieldId: s.f.gross, op: 'gt', value: '80100' }] }, actions: heavy.actions, version: heavy.version });
  held.release();
  const done = await running;
  expect(done.result).toMatchObject({ added: 2 });
  expect(done.check).toMatchObject({ automationCount: 3, automations: ['Tell the office', 'Tell the yard', 'Heavy loads'] });
  expect(read).toHaveBeenCalledTimes(1);
  const [t1, t5] = (await s.store.list(s.ctx, s.loads, { limit: 10 })).items.map((r) => r.id);
  const runs = await s.h.pool.query<{ automation_id: string; record_id: string }>('select automation_id, record_id::text as record_id from core.automation_runs order by id');
  expect(runs.rows).toEqual([
    { automation_id: office.id, record_id: t1 }, { automation_id: yard.id, record_id: t1 }, { automation_id: heavy.id, record_id: t1 },
    { automation_id: office.id, record_id: t5 }, { automation_id: yard.id, record_id: t5 }]);
});

test('a file that does not fit is told so at the check and refused whole at the run; with room it is added', async () => {
  const t = await setup();
  const { s } = t;
  const count = async () => (await s.h.pool.query<{ n: number }>('select record_count::int as n from core.billing where account_id = $1', [s.ctx.accountId])).rows[0]!.n;
  await s.h.pool.query('update core.billing set record_cap = record_count + 2 where account_id = $1', [s.ctx.accountId]);
  const five = Array.from({ length: 5 }, (_, i) => ['T-1', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', ''].map((c, n) => (n === 0 ? `T-${i + 1}` : c)));
  const view = (await t.check(await t.upload(csvOf(NAMES, five)))).json() as ImportView;
  expect(view.check).toMatchObject({ ready: 5, room: 2 });
  expect((await t.call('GET', `/api/imports/${view.id}`)).json().check).toMatchObject({ ready: 5, room: 2 });
  const before = await count();
  const res = await t.run(view, 5);
  expect([res.statusCode, res.json()]).toEqual([403, { error: { code: 'forbidden',
    message: `This file has 5 lines ready and the account has room for 2 more records (it has used ${before} of its ${before + 2}), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.` } }]);
  expect([await count(), await t.state(view.id)]).toEqual([before, 'checked']);
  await s.h.pool.query('update core.billing set record_cap = null where account_id = $1', [s.ctx.accountId]);
  expect((await t.run(view, 5)).json().result).toMatchObject({ added: 5 });
  expect(await count()).toBe(before + 5);
});

test('a file that fits at its check is refused whole when another add took the room while it ran: nothing is added, and the import is still checked', async () => {
  const t = await setup();
  const { s } = t;
  await s.h.pool.query('update core.billing set record_cap = record_count + 2 where account_id = $1', [s.ctx.accountId]);
  const view = (await t.check(await t.upload(t.file))).json() as ImportView;
  expect(view.check).toMatchObject({ ready: 2 });
  expect(view.check).not.toHaveProperty('room');
  // Another add takes one of the two places after the run's own look at the room, just before its records are counted.
  const query = pg.Client.prototype.query;
  let taken = false;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(async function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (!taken && /from core\.billing where account_id = \$1 for no key update/.test(text)) {
      taken = true;
      await s.store.create(s.ctx, s.units, { [s.f.unitName]: 'West 20' });
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  const res = await t.run(view, 2);
  expect(taken).toBe(true);
  expect([res.statusCode, res.json().error.code]).toEqual([403, 'forbidden']);
  expect(res.json().error.message).toMatch(/^This file has 2 lines ready and the account has room for 1 more record \(it has used \d+ of its \d+\), so nothing was added\./);
  expect(await t.state(view.id)).toBe('checked');
  expect((await t.loads()).length).toBe(0);
});

test('a run sent again after the first one added the file answers what the first did, not that nothing was added', async () => {
  const t = await setup();
  const { s } = t;
  await s.h.pool.query('update core.billing set record_cap = record_count + 3 where account_id = $1', [s.ctx.accountId]);
  const view = (await t.check(await t.upload(t.file))).json() as ImportView;
  expect(view.check).not.toHaveProperty('room');
  // The first run goes through the whole of its work just before this one looks at the room, which it then finds is one.
  const query = pg.Client.prototype.query;
  let first: { statusCode: number } | null = null;
  let inside = false;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(async function (this: pg.Client, ...args: unknown[]) {
    const text = (typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text)).replace(/\s+/g, ' ').trim();
    if (!inside && text === 'select plan, record_cap, record_count::text as records from core.billing where account_id = $1') {
      inside = true;
      first = await t.run(view, 2);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  const second = await t.run(view, 2);
  expect(first!.statusCode).toBe(200);
  expect([second.statusCode, second.json().state, second.json().result]).toMatchObject([200, 'imported', { added: 2 }]);
  expect(await t.state(view.id)).toBe('imported');
});
