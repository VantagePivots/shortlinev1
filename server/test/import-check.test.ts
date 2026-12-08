import type { Me } from '@shortline/shared';
import { IMPORT_MESSAGES as M, type ColumnMatch, type ImportView } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import type { FilesLog } from '../src/files/meta.js';
import { ReadSlots, checkImport } from '../src/import/service.js';
import { RecordStore } from '../src/records/store.js';
import { updateRole } from '../src/roles/service.js';
import { expectFilesAgree, gate, queuedIds } from './files.js';
import { trackHarnesses } from './harness.js';
import { NAMES, holder, importing, rule } from './importing.js';
import { csvOf } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const setup = () => importing(makeHarness);
const SEEING = 'You are seeing this app as a role, so nothing can be changed.';

test('every line is judged as the store would judge its record: the ready lines counted, each problem said by its line, column and cell, and nothing added', async () => {
  const { s, upload, check, count, call, file } = await setup();
  const view = await upload(file);
  expect(view.source.lines).toBe(7);
  expect(view.match!.every((m) => m.fieldId !== null)).toBe(true);
  const res = await check(view);
  expect(res.statusCode).toBe(200);
  const checked = res.json() as ImportView;
  expect(checked).toMatchObject({ id: view.id, state: 'checked', result: null, match: view.match, check: { ready: 2, problemLines: 5, monthFirst: true, rounded: 1 } });
  expect(checked.check!.first).toEqual([
    { line: 3, column: 'Date', text: '13/45/2025', message: M.notDate },
    { line: 4, column: 'Farm Unit', text: 'North 4O', message: 'matches no record in Farm Units' },
    { line: 5, column: 'Gross', text: 'heavy', message: M.notNumber },
    { line: 5, column: 'Paid', text: 'maybe', message: M.notYesNo },
    { line: 5, column: 'Grade', text: 'No. 9', message: M.notChoice },
    { line: 5, column: 'Farm Unit', text: null, message: 'This field is required' },
    { line: 8, column: 'Date', text: '10/3/25', message: M.twoDigitYear },
    { line: 8, column: 'Truck', text: 'Truck 9', message: 'matches no record in Trucks' },
    { line: 9, column: 'Farm Unit', text: 'North 4O', message: 'matches no record in Farm Units' },
  ]);
  expect(await count()).toBe(0);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toEqual(checked);
  // Checked again, the same answer, and still nothing added.
  expect((await check(checked)).json()).toMatchObject({ check: checked.check });
  expect(await count()).toBe(0);
  await expectFilesAgree(s.h);
});

test('a link column finds its record by name whatever its capitals and spaces, or by a chosen field; two records of one name are a problem that says how many; each text is asked of the store once', async () => {
  const { s, upload, check } = await setup();
  await s.store.create(s.ctx, s.trucks, { [s.f.truckName]: 'truck 1' });
  const lines = Array.from({ length: 1200 }, (_, i) => [`T-${i}`, '2025-10-03', i % 2 ? 'NORTH 40' : ' south 80', i === 7 ? 'Truck 1' : 'Truck 2', '1', '1', '', '', '']);
  const view = await upload(csvOf(NAMES, lines));
  const sent: string[] = [];
  const query = s.h.pool.query.bind(s.h.pool) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(s.h.pool, 'query').mockImplementation(((...a: unknown[]) => {
    sent.push(String(a[0]));
    return query(...a);
  }) as never);
  let res: Awaited<ReturnType<typeof check>>;
  try {
    res = await check(view);
  } finally {
    spy.mockRestore();
  }
  expect(res.json().check).toMatchObject({ ready: 1199, problemLines: 1, first: [{ line: 9, column: 'Truck', text: 'Truck 1', message: 'matches 2 records in Trucks' }] });
  // Three batches, two link columns, four different texts in all: two statements, both in the first batch.
  expect(sent.filter((sql) => /with ordinality as t\(t, n\)/.test(sql))).toHaveLength(2);
  // By a chosen field of the linked table: the same texts, found by Name.
  const byName = view.match!.map((m) => (m.fieldId === s.f.unit ? { ...m, by: s.f.unitName } : m));
  expect((await check(view, byName)).json().check).toMatchObject({ ready: 1199, problemLines: 1 });
});

test('a match that does not hold is refused at its place before the file is read, every problem at once', async () => {
  const { s, upload, check, call, file } = await setup();
  const view = await upload(file);
  const m = view.match!;
  const set = (column: number, change: Partial<ColumnMatch>) => m.map((e) => (e.column === column ? { ...e, ...change } : e));
  const cases: [unknown, Record<string, string>][] = [
    [null, { match: M.match }], ['x', { match: M.match }], [m.slice(1), { match: M.match }], [[...m, m[0]], { match: M.match }], [[...m.slice(1), { ...m[1], column: 1 }], { match: M.match }],
    [m.map((e) => ({ ...e, fieldId: null })), { match: M.nothingMatched }],
    [set(0, { fieldId: s.f.net }), { 'match.0': M.matchField }], [set(0, { fieldId: 'nope' }), { 'match.0': M.matchField }], [set(0, { fieldId: s.f.unitName }), { 'match.0': M.matchField }],
    [set(8, { fieldId: s.f.ticket }), { 'match.8': M.matchOnce }],
    [set(2, { by: s.f.truckName }), { 'match.2': M.matchBy }], [set(2, { by: 'nope' }), { 'match.2': M.matchBy }],
    [set(8, { fieldId: s.f.ticket }).map((e) => (e.column === 2 ? { ...e, by: 'x' } : e)), { 'match.8': M.matchOnce, 'match.2': M.matchBy }],
  ];
  for (const [match, fields] of cases) {
    const res = await call('POST', `/api/imports/${view.id}/check`, { match, sourceVersion: view.sourceVersion });
    expect([JSON.stringify(match).slice(0, 60), res.statusCode, res.json().error]).toEqual([JSON.stringify(match).slice(0, 60), 422, { code: 'invalid', message: 'Some fields need attention', fields }]);
  }
  expect((await call('POST', `/api/imports/${view.id}/check`, { newTable: { name: 'x', fields: [] }, sourceVersion: view.sourceVersion })).json().error.fields).toEqual({ match: M.match });
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'uploaded', check: null });
  // `by` on a field that is not a link is not kept.
  expect((await check(view, set(0, { by: s.f.unitName }))).json().match[0]).toEqual({ column: 0, fieldId: s.f.ticket, by: null });
});

test('a new table from a file is checked with the kinds chosen: each column read as its kind, a choice list made of its values, too many of them, or one too long, refused at the column', async () => {
  const { s, call, upload } = await setup();
  const lines = [['00123', '10/3/2025', 'Potatoes', '25.06', 'yes'], ['00124', 'soon', 'potatoes', 'heavy', 'no'], ['00125', '2025-10-04', 'Sweet corn', '(1.5)', '']];
  const view = await upload(csvOf(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'], lines), 'Deliveries 2025.csv', `/api/apps/${s.ctx.appId}/imports`);
  const send = (v: ImportView, newTable: unknown) => call('POST', `/api/imports/${v.id}/check`, { newTable, sourceVersion: v.sourceVersion });
  const table = { name: 'Deliveries', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] };
  const res = await send(view, table);
  expect(res.json()).toMatchObject({ state: 'checked', newTable: table, match: null, check: { ready: 2, problemLines: 1, monthFirst: true,
    first: [{ line: 3, column: 'Hauled', text: 'soon', message: M.notDate }, { line: 3, column: 'Tons', text: 'heavy', message: M.notNumber }] } });
  expect((await s.h.pool.query('select 1 from core.tables where name = $1', ['Deliveries'])).rowCount).toBe(0);
  // The choice list is kept with the check, in the values' first spellings, for the import to make.
  expect((await s.h.pool.query('select checked from core.imports where id = $1', [view.id])).rows[0].checked.choices).toEqual({ 2: ['Potatoes', 'Sweet corn'] });
  const field = (column: number, change: object) => ({ ...table, fields: table.fields.map((f) => (f.column === column ? { ...f, ...change } : f)) });
  const cases: [unknown, Record<string, string>][] = [
    [{ ...table, name: ' ' }, { name: "Table name can't be blank" }], [field(1, { name: 'ticket' }), { 'fields.1': M.newName }], [field(1, { name: '' }), { 'fields.1': "Field name can't be blank" }],
    [field(0, { kind: 'link' }), { 'fields.0': M.newKind }], [{ ...table, fields: table.fields.map((f) => ({ ...f, skip: true })) }, { fields: M.newNothing }],
    [{ ...table, fields: table.fields.slice(1) }, { fields: M.match }], [{ name: 'x' }, { fields: M.match }],
    [{ ...table, name: 'farm units' }, { name: 'A table named "farm units" already exists' }],
    [field(4, { name: 'Ticket' }), {}],
  ];
  for (const [newTable, fields] of cases) {
    const refused = await send(view, newTable);
    if (Object.keys(fields).length === 0) expect(refused.statusCode).toBe(200);   // a skipped column's name is nobody's business
    else expect([JSON.stringify(newTable).slice(0, 40), refused.statusCode, refused.json().error.fields]).toEqual([JSON.stringify(newTable).slice(0, 40), 422, fields]);
  }
  expect((await call('POST', `/api/imports/${view.id}/check`, { match: [], sourceVersion: view.sourceVersion })).json().error.fields).toEqual({ fields: M.match });
  // A problem names the file's column, whatever the field is called.
  expect((await send(view, field(3, { name: 'Weight' }))).json().check.first[1]).toEqual({ line: 3, column: 'Tons', text: 'heavy', message: M.notNumber });
  const codes = { name: 'Codes', fields: [{ column: 0, skip: false, name: 'Code', kind: 'choice' }] };
  const many = await upload(csvOf(['Code'], Array.from({ length: 202 }, (_, i) => [`C${i % 101}`])), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  const tooMany = await send(many, codes);
  expect([tooMany.statusCode, tooMany.json().error.fields]).toEqual([422, { 'fields.0': M.tooManyChoices }]);
  const long = await upload(csvOf(['Code'], [['A'], ['x'.repeat(81)], ['A']]), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  const tooLong = await send(long, codes);
  expect([tooLong.statusCode, tooLong.json().error.fields]).toEqual([422, { 'fields.0': M.choiceTooLong }]);
  // Eighty characters is a choice.
  const fits = await upload(csvOf(['Code'], [['A'], ['x'.repeat(80)]]), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  expect((await send(fits, codes)).json().check).toMatchObject({ ready: 2, problemLines: 0 });
});

test('the check says dates were read month first only when one was, counts the numbers it rounded, and passes over a required field that has no column on every line', async () => {
  const { upload, check } = await setup();
  const iso = await upload(csvOf(NAMES, [['T-1', '2025-10-03', 'North 40', 'Truck 1', '1.5', '1', '', '', ''], ['T-2', '3 Oct 2025', 'North 40', 'Truck 1', '1.0000001', '2.00000049', '', '', '']]), 'iso.csv');
  expect((await check(iso)).json().check).toMatchObject({ ready: 2, problemLines: 0, monthFirst: false, rounded: 2 });
  const noTruck = iso.match!.map((m) => (m.column === 3 ? { ...m, fieldId: null } : m));
  expect((await check(iso, noTruck)).json().check).toMatchObject({ ready: 0, problemLines: 2,
    first: [{ line: 2, column: 'Truck', text: null, message: 'This field is required' }, { line: 3, column: 'Truck', text: null, message: 'This field is required' }] });
});

test('a problem carries at most 200 characters of its cell, at most 100 problems are kept, and a semicolon file\'s comma is no thousands separator', async () => {
  const { s, upload, check } = await setup();
  const five = NAMES.slice(0, 5);
  const long = 'é'.repeat(250);
  const many = await upload(csvOf(five, Array.from({ length: 150 }, (_, i) => [`T-${i}`, i === 0 ? long : 'never', 'North 40', 'Truck 1', '1'])), 'bad.csv');
  const checked = (await check(many)).json().check;
  expect([checked.ready, checked.problemLines, checked.first.length, checked.first[99].line]).toEqual([0, 150, 100, 101]);
  expect(checked.first[0]).toEqual({ line: 2, column: 'Date', text: `${'é'.repeat(200)}…`, message: M.notDate });
  const semi = Buffer.from('Ticket;Farm Unit;Truck;Gross\r\nT-1;North 40;Truck 1;1,250\r\nT-2;North 40;Truck 1;1250\r\n');
  const view = await upload(semi, 'semi.csv');
  expect(view.source.separator).toBe(';');
  const match = view.match!.map((m) => (m.column === 3 ? { ...m, fieldId: s.f.gross } : m));
  expect((await check(view, match)).json().check).toMatchObject({ ready: 1, problemLines: 1, first: [{ line: 2, column: 'Gross', text: '1,250', message: M.notNumber }] });
});

test('a check is made for one reading of the file: one sent without it, or for a reading since replaced, is refused and changes nothing, even when the file is read again while the check is under way', async () => {
  const { s, upload, check, call, file } = await setup();
  const view = await upload(file);
  for (const sourceVersion of [undefined, null, '1', 2, 1.5]) {
    const res = await call('POST', `/api/imports/${view.id}/check`, { match: view.match, sourceVersion });
    expect([sourceVersion, res.statusCode, res.json().error]).toEqual([sourceVersion, 409, { code: 'conflict', message: M.sourceChanged }]);
  }
  // A version that is not the import's is refused before the body is looked at.
  expect((await call('POST', `/api/imports/${view.id}/check`, { match: 'x', sourceVersion: 2 })).statusCode).toBe(409);
  const again = (await call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: view.sourceVersion })).json() as ImportView;
  expect(again.sourceVersion).toBe(view.sourceVersion + 1);
  expect([(await check(view)).statusCode, (await check(view)).json().error]).toEqual([409, { code: 'conflict', message: M.sourceChanged }]);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'uploaded', check: null, sourceVersion: again.sourceVersion });

  // The race: the check is judging when the file is read again; its answer is then refused, and nothing of it is kept.
  const held = gate();
  const reached = gate();
  class Held extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      reached.release();
      await held.held;
      return super.matchText(...a);
    }
  }
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, store: new Held(s.h.pool, authorize), reads: new ReadSlots() };
  const racing = checkImport(deps, me, view.id, { match: again.match, sourceVersion: again.sourceVersion }).catch((err: unknown) => err);
  await reached.held;
  const third = (await call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: true, sourceVersion: again.sourceVersion })).json() as ImportView;
  expect(third.sourceVersion).toBe(again.sourceVersion + 1);
  held.release();
  expect(await racing).toMatchObject({ code: 'conflict', message: M.sourceChanged });
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'uploaded', check: null, sourceVersion: third.sourceVersion });
  expect(await queuedIds(s.h)).toEqual([view.id]);
  await expectFilesAgree(s.h);
});

test('who may check is who may import: anyone else\'s import is not found, a role without add or a designer seeing the app as a role is refused, two files at most are read at once, and an import being added or finished is not checked', async () => {
  const { s, upload, check, call, file } = await setup();
  const others = { [s.units.id]: rule(), [s.trucks.id]: rule() };
  const adder = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'adder@example.com', { ...others, [s.loads.id]: rule({ add: true }) });
  const theirs = await upload(file, 'theirs.csv', undefined, adder.cookie);
  const mine = await upload(file);
  const stranger = await s.h.signUpVerified();
  for (const cookie of [stranger.cookie, adder.cookie]) {
    const res = await check(mine, mine.match, cookie);
    expect([res.statusCode, res.json().error]).toEqual([404, { code: 'not_found', message: 'Not found' }]);
  }
  expect((await check(theirs, theirs.match, s.cookie)).statusCode).toBe(404);
  // Seeing the app as a role, the owner checks nothing of their own.
  const seeing = await s.h.app.inject({ method: 'POST', url: `/api/imports/${mine.id}/check`,
    headers: { cookie: s.cookie, 'x-shortline-see-as': `${s.ctx.appId}/${adder.roleId}` }, payload: { match: mine.match, sourceVersion: mine.sourceVersion } });
  expect([seeing.statusCode, seeing.json().error]).toEqual([403, { code: 'forbidden', message: SEEING }]);
  // The role holder checks their own; once their role may no longer add, they are refused in its words.
  expect((await check(theirs, theirs.match, adder.cookie)).json().check).toMatchObject({ ready: 2, problemLines: 5 });
  await updateRole(s.h.pool, s.ctx, adder.roleId, { name: 'adder@example.com', version: 1, tables: { ...others, [s.loads.id]: rule() } });
  const lost = await check(theirs, theirs.match, adder.cookie);
  expect([lost.statusCode, lost.json().error.message]).toEqual([403, "Your role can't add records to this table."]);
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  const body = { match: mine.match, sourceVersion: mine.sourceVersion };
  await expect(checkImport({ ...deps, store: noAdd, reads: new ReadSlots() }, me, mine.id, body)).rejects.toMatchObject({ code: 'forbidden' });
  const full = new ReadSlots();
  full.take();
  full.take();
  await expect(checkImport({ ...deps, store: s.store, reads: full }, me, mine.id, body)).rejects.toMatchObject({ code: 'busy', message: M.busy });
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toMatchObject({ state: 'uploaded', check: null });
  // A run that holds the import: being added. One that ended: finished.
  await s.h.pool.query(`update core.imports set state = 'importing' where id = $1`, [mine.id]);
  const runner = await s.h.pool.connect();
  try {
    await runner.query('select pg_advisory_lock(hashtextextended($1, 0))', [`import:${mine.id}`]);
    const busy = await check(mine);
    expect([busy.statusCode, busy.json().error]).toEqual([409, { code: 'conflict', message: M.importing }]);
    await runner.query('select pg_advisory_unlock(hashtextextended($1, 0))', [`import:${mine.id}`]);
  } finally {
    runner.release();
  }
  await s.h.pool.query(`update core.imports set state = 'imported', result = '{"added":0}' where id = $1`, [mine.id]);
  const finished = await check(mine);
  expect([finished.statusCode, finished.json().error]).toEqual([409, { code: 'conflict', message: M.finished }]);
});

test('a line whose record the importer\'s role would not let them see is a problem line, not a ready one; a linked record outside their sight matches nothing', async () => {
  const { s, upload, check } = await setup();
  const loads = rule({ add: true, records: { match: 'all', conditions: [{ fieldId: s.f.notes, op: 'isNot', value: 'secret' }] } });
  const ruled = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'ruled@example.com', { [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: loads });
  const lines = [['T-1', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', 'ok'], ['T-2', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', 'secret'],
    ['T-3', '2025-10-03', 'North 40', 'Truck 1', 'heavy', '1', '', '', 'secret']];
  const theirs = await upload(csvOf(NAMES, lines), 'loads.csv', undefined, ruled.cookie);
  expect((await check(theirs, theirs.match, ruled.cookie)).json().check).toMatchObject({ ready: 1, problemLines: 2, first: [
    { line: 3, column: null, text: null, message: M.outOfSight },
    { line: 4, column: 'Gross', text: 'heavy', message: M.notNumber },
  ] });
  const mine = await upload(csvOf(NAMES, lines), 'loads.csv');
  expect((await check(mine)).json().check).toMatchObject({ ready: 2, problemLines: 1 });

  const units = rule({ records: { match: 'all', conditions: [{ fieldId: s.f.unitName, op: 'is', value: 'North 40' }] } });
  const narrow = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'narrow@example.com', { [s.units.id]: units, [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) });
  const south = [['T-1', '2025-10-03', 'South 80', 'Truck 1', '1', '1', '', '', ''], ['T-2', '2025-10-03', 'North 40', 'Truck 1', '1', '1', '', '', '']];
  const narrowed = await upload(csvOf(NAMES, south), 'south.csv', undefined, narrow.cookie);
  expect((await check(narrowed, narrowed.match, narrow.cookie)).json().check).toMatchObject({ ready: 1, problemLines: 1,
    first: [{ line: 2, column: 'Farm Unit', text: 'South 80', message: 'matches no record in Farm Units' }] });
  const owners = await upload(csvOf(NAMES, south), 'south.csv');
  expect((await check(owners)).json().check).toMatchObject({ ready: 2, problemLines: 0 });
});
