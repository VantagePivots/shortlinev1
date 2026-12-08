import type { Me } from '@shortline/shared';
import { ReadGate } from '../src/records/readGate.js';
import { FILE_LIMITS } from '@shortline/shared/files';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M, type ColumnMatch, type ImportView, tableNameTaken } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import type { FilesLog } from '../src/files/meta.js';
import type { FileStore } from '../src/files/store.js';
import { PROBLEM_NUMBER_CHARS, ReadSlots, checkImport, problemCell, runImport } from '../src/import/service.js';
import { plainText } from '../src/import/cells.js';
import { XmlScanner } from '../src/import/xml.js';
import { RecordStore } from '../src/records/store.js';
import { updateRole } from '../src/roles/service.js';
import { addField, createTable } from '../src/schema/service.js';
import { columnName, fileKey, qualified } from '../src/tenant/names.js';
import { blobNames, expectFilesAgree, gate, queuedIds } from './files.js';
import { trackHarnesses } from './harness.js';
import { LINES, NAMES, holder, importing, rule } from './importing.js';
import { csvOf, exported, workbook } from './sheets.js';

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

test('the problem file has every line with a problem, as the file had it, under a column that says what to fix; it is written by the export\'s writer, guard and all', async () => {
  const { s, upload, check, problemLines, call, file } = await setup();
  const view = await upload(file);
  await check(view);
  const { res, lines } = await problemLines(view);
  expect(lines).toEqual([
    ['Line in file', 'What to fix', ...NAMES],
    ['3', 'Date "13/45/2025" is not a date', 'T-2', '13/45/2025', 'North 40', 'Truck 1', '80000', '30000', '', '', ''],
    ['4', 'Farm Unit "North 4O" matches no record in Farm Units', 'T-3', '2025-10-04', 'North 4O', 'Truck 1', '80000', '30000', '', '', ''],
    ['5', 'Gross "heavy" is not a number; Paid "maybe" is not yes or no; Grade "No. 9" is not one of the choices; Farm Unit: This field is required',
      'T-4', '2025-10-04', '', 'Truck 1', 'heavy', '30000', 'maybe', 'No. 9', ''],
    ['8', 'Date "10/3/25" is not a date: write the year with four digits; Truck "Truck 9" matches no record in Trucks', 'T-6', '10/3/25', 'South 80', 'Truck 9', '1', '1', '', '', ''],
    ['9', 'Farm Unit "North 4O" matches no record in Farm Units', 'T-7', '2025-10-05', 'North 4O', 'Truck 1', '-120', '30000', '', '', "'=SUM(1)"],
  ]);
  // A weight below zero carries no apostrophe; text a spreadsheet would run does.
  expect(res.payload).toContain(',-120,30000,,,\'=SUM(1)\r\n');
  expect(res.payload.charCodeAt(0)).toBe(0xfeff);
  expect(res.headers).toMatchObject({
    'content-type': 'text/csv; charset=utf-8', 'content-length': String(res.rawPayload.length), 'x-file-size': String(res.rawPayload.length),
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  expect(String(res.headers['content-disposition'])).toMatch(/^attachment; filename="loads 2025 problems\.csv"/);

  // A check that finds nothing wrong keeps no problem file, and the one before it is removed at once.
  const before = (await s.h.pool.query<{ id: string }>('select problems_file_id as id from core.imports')).rows[0]!.id;
  const fine = await upload(csvOf(NAMES, [LINES[0]!]), 'fine.csv');
  expect((await check(fine)).json().check).toMatchObject({ ready: 1, problemLines: 0, first: [] });
  expect((await call('GET', `/api/imports/${fine.id}/problems`)).statusCode).toBe(404);
  const again = await check(view, view.match!.map((m) => (m.column === 1 ? { ...m, fieldId: null } : m)));
  // Without the date, line 3 has nothing wrong with it.
  expect(again.json().check).toMatchObject({ ready: 3, problemLines: 4 });
  const due = await s.h.pool.query<{ file_id: string }>('select file_id from core.file_removals where not_before <= now()');
  expect(due.rows).toEqual([]);
  expect((await blobNames(s.h)).includes(fileKey(s.ctx.accountId, before))).toBe(false);
  expect((await queuedIds(s.h)).length).toBe(3);   // two imports' files and the second check's problem file
  await expectFilesAgree(s.h);
});

test('a cell of a minus, a digit, a point and a long run of zeros is written to the problem file as the text it is, never worked on as a number', async () => {
  const { s, upload, check, problemLines } = await setup();
  // The longest cell; the guard's apostrophe makes it one longer in the problem file, which still reads back.
  const long = `-1.${'0'.repeat(IMPORT_LIMITS.maxCellChars - 4)}1`;
  expect(long).toHaveLength(IMPORT_LIMITS.maxCellChars);
  // Text that could be a number is taken as one only up to the length of the longest number a field holds, and well past it.
  const number = `-${'1'.repeat(15)}.${'0'.repeat(PROBLEM_NUMBER_CHARS - 17)}`;
  expect([problemCell({ t: 'text', v: long }), problemCell({ t: 'text', v: `${number}0` })]).toEqual([{ t: 'text', v: long }, { t: 'text', v: `${number}0` }]);
  expect(problemCell({ t: 'text', v: number }).t).not.toBe('text');
  expect(problemCell({ t: 'text', v: '-120' })).toEqual({ t: 'number', v: '-120' });
  const view = await upload(csvOf(NAMES, [['T-1', '2025-10-03', 'North 40', 'Truck 1', '1', '-120', '', '', long]]));
  const match = view.match!.map((m) => (m.fieldId === s.f.ticket ? { ...m, fieldId: null } : m));
  expect((await check(view, match)).json().check).toMatchObject({ ready: 0, problemLines: 1 });
  // Written as text, with the guard text that begins with a minus has; a short negative number is still a number.
  const { res } = await problemLines(view);
  expect(res.payload.endsWith(`,-120,,,'${long}\r\n`)).toBe(true);
});

test('a problem file whose cell is the longest a spreadsheet holds and begins as a formula does reads back, as the same text', async () => {
  const { s, upload, check, problemLines } = await setup();
  const long = `=${'x'.repeat(IMPORT_LIMITS.maxCellChars - 1)}`;
  const view = await upload(csvOf(NAMES, [['T-1', '2025-10-03', 'North 4O', 'Truck 1', '1', '1', '', '', long]]));
  const first = (await check(view)).json() as ImportView;
  expect(first.check).toMatchObject({ ready: 0, problemLines: 1 });
  // Guarded in the problem file, the cell is one character longer than the limit, and still read as the text it was.
  const { res, lines } = await problemLines(view);
  expect(res.payload.endsWith(`,'${long}\r\n`)).toBe(true);
  const read = lines[1]![2 + NAMES.indexOf('Notes')]!;
  expect([read.length, plainText({ t: 'text', v: read })]).toEqual([IMPORT_LIMITS.maxCellChars + 1, long]);
  // Uploaded unchanged, the problem file is read, and its line has the same problem.
  const again = await upload(res.rawPayload, 'loads 2025 problems.csv', `/api/tables/${s.loads.id}/imports`);
  expect(again.source.lines).toBe(1);
  const checked = (await check(again)).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 0, problemLines: 1, first: first.check!.first });
  expect(first.check!.first.map((p) => p.column)).toEqual(['Farm Unit', 'Notes']);
});

test('crafted bodies are answered in the words of what they got wrong, never as a file that can\'t be read: a skipped column\'s name is kept only when it could be a name, and a number past what a count can be matches nothing', async () => {
  const { s, upload, call } = await setup();
  const fresh = await upload(csvOf(['Ticket', 'Tons', 'Notes'], [['T-1', '1', 'a'], ['T-2', '2', 'b']]), 'Deliveries.csv', `/api/apps/${s.ctx.appId}/imports`);
  const fields = (skipped: unknown) => [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Tons', kind: 'number' },
    { column: 2, skip: true, name: skipped, kind: 'text' }];
  for (const [skipped, kept] of [['a\u0000b', ''], ['x'.repeat(100_000), ''], [{ name: 'Notes' }, ''], [' Notes ', 'Notes'], ['Notes', 'Notes']] as const) {
    const res = await call('POST', `/api/imports/${fresh.id}/check`, { newTable: { name: 'Deliveries', fields: fields(skipped) }, sourceVersion: fresh.sourceVersion });
    expect([res.statusCode, res.json().newTable?.fields[2]]).toEqual([200, { column: 2, skip: true, name: kept, kind: 'text' }]);
  }
  // A version or a count past the integer range, sent while the import is being added, is no version or count of it.
  await s.h.pool.query(`update core.imports set state = 'importing' where id = $1`, [fresh.id]);
  const runner = await s.h.pool.connect();
  try {
    await runner.query('select pg_advisory_lock(hashtextextended($1, 0))', [`import:${fresh.id}`]);
    for (const body of [{ ready: 2, sourceVersion: 2 ** 40 }, { ready: 2 ** 40, sourceVersion: fresh.sourceVersion }, { ready: -2, sourceVersion: -1 }]) {
      const res = await call('POST', `/api/imports/${fresh.id}/run`, body);
      expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: M.importing }]);
    }
    await runner.query('select pg_advisory_unlock(hashtextextended($1, 0))', [`import:${fresh.id}`]);
  } finally {
    runner.release();
  }
});

test('a new table\'s name is refused at Check in the words the designer uses for a name taken', async () => {
  const { s, upload, call } = await setup();
  const fresh = await upload(csvOf(['Ticket'], [['T-1']]), 'Loads.csv', `/api/apps/${s.ctx.appId}/imports`);
  const res = await call('POST', `/api/imports/${fresh.id}/check`, { newTable: { name: 'loads', fields: [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }] }, sourceVersion: fresh.sourceVersion });
  expect([res.statusCode, res.json().error.fields]).toEqual([422, { name: tableNameTaken('loads') }]);
  await expect(createTable(s.h.pool, s.ctx, 'Loads')).rejects.toMatchObject({ code: 'conflict', message: tableNameTaken('Loads') });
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
  // A linked table gone between the read of the fields and the read of the linked tables: its column is refused, not read as empty.
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const pool = new Proxy(s.h.pool, {
    get(target, key) {
      if (key === 'query') {
        return (text: unknown, ...rest: unknown[]) => (/from core\.tables where id = any/.test(String(text))
          ? Promise.resolve({ rows: [], rowCount: 0 })
          : (target.query as (...a: unknown[]) => unknown)(text, ...rest));
      }
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  await expect(checkImport({ pool, files: s.h.files, log: quiet, store: s.store, reads: new ReadSlots() }, me, view.id, { match: m, sourceVersion: view.sourceVersion }))
    .rejects.toMatchObject({ code: 'invalid', fields: { 'match.2': M.matchField, 'match.3': M.matchField } });
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'checked' });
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
  // A hundred, the most a choice list may have, is a choice list of a hundred.
  const hundred = await upload(csvOf(['Code'], Array.from({ length: 200 }, (_, i) => [`C${i % 100}`])), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  expect((await send(hundred, codes)).json().check).toMatchObject({ ready: 200, problemLines: 0 });
  expect((await s.h.pool.query('select checked from core.imports where id = $1', [hundred.id])).rows[0].checked.choices[0]).toHaveLength(IMPORT_LIMITS.maxChoices);
  const long = await upload(csvOf(['Code'], [['A'], ['x'.repeat(81)], ['A']]), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  const tooLong = await send(long, codes);
  expect([tooLong.statusCode, tooLong.json().error.fields]).toEqual([422, { 'fields.0': M.choiceTooLong }]);
  // Eighty characters is a choice.
  const fits = await upload(csvOf(['Code'], [['A'], ['x'.repeat(80)]]), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  expect((await send(fits, codes)).json().check).toMatchObject({ ready: 2, problemLines: 0 });
  // A column with no value at all has nothing to make choices from: refused at its column, where the kind is chosen.
  const blank = await upload(Buffer.from('Ticket,Crop\r\nT-1,\r\nT-2, \r\n', 'utf8'), 'blank.csv', `/api/apps/${s.ctx.appId}/imports`);
  const crops = { name: 'Crops', fields: [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Crop', kind: 'choice' }] };
  const empty = await send(blank, crops);
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { 'fields.1': M.noChoices }]);
  expect((await s.h.pool.query('select state, checked from core.imports where id = $1', [blank.id])).rows).toEqual([{ state: 'uploaded', checked: null }]);
  // As text, or left out, the same column checks.
  expect((await send(blank, { ...crops, fields: [crops.fields[0], { ...crops.fields[1], kind: 'text' }] })).json().check).toMatchObject({ ready: 2, problemLines: 0 });
  expect((await send(blank, { ...crops, fields: [crops.fields[0], { ...crops.fields[1], skip: true }] })).json().check).toMatchObject({ ready: 2, problemLines: 0 });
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

test('the problem file of a semicolon file is written with semicolons, so uploaded unchanged it reads a comma in a number as the first file did; a workbook\'s stays comma-separated', async () => {
  const { s, upload, check, problemLines } = await setup();
  const semi = Buffer.from('Ticket;Farm Unit;Truck;Gross;Notes\r\nT-1;North 40;Truck 1;1,250;a; b\r\nT-2;North 40;Truck 1;1250;ok\r\n'.replace('a; b', '"a; b"'));
  const grossOf = (view: ImportView) => view.match!.map((m) => (view.source.columns[m.column] === 'Gross' ? { ...m, fieldId: s.f.gross } : m));
  const view = await upload(semi, 'semi.csv');
  const said = [{ line: 2, column: 'Gross', text: '1,250', message: M.notNumber }];
  expect((await check(view, grossOf(view))).json().check).toMatchObject({ ready: 1, problemLines: 1, first: said });
  const { res, lines } = await problemLines(view);
  // Cells are written as the export writes them (one with a comma or a quote is quoted), and quoted too when they hold a semicolon.
  expect(res.payload).toContain('\r\n2;"Gross ""1,250"" is not a number";T-1;North 40;Truck 1;"1,250";"a; b"\r\n');
  expect(lines[1]).toEqual(['2', 'Gross "1,250" is not a number', 'T-1', 'North 40', 'Truck 1', '1,250', 'a; b']);
  const back = await upload(res.rawPayload, 'semi problems.csv');
  expect(back.source.separator).toBe(';');
  expect((await check(back, grossOf(back))).json().check).toMatchObject({ ready: 0, problemLines: 1, first: said });

  const book = await upload(await exported(['Ticket', 'Farm Unit', 'Truck', 'Gross'], [[{ t: 'text', v: 'T-1' }, { t: 'text', v: 'North 40' }, { t: 'text', v: 'Truck 1' }, { t: 'text', v: 'a;b' }]]), 'loads.xlsx');
  expect((await check(book, grossOf(book))).json().check).toMatchObject({ problemLines: 1 });
  expect((await problemLines(book)).res.payload).toContain('\r\n2,"Gross ""a;b"" is not a number",T-1,North 40,Truck 1,a;b\r\n');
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

test('a check overtaken by a later one writes nothing: the match the person last checked is the one kept and imported, even with the same number of ready lines', async () => {
  const { s, upload, check, call } = await setup();
  // Every line is ready whichever way Notes goes, so both checks count the same.
  const view = await upload(csvOf(NAMES, [LINES[0]!, LINES[5]!]));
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
  // The first check, with Notes, is judging; the second, with Notes skipped, is answered; then the first lands.
  const first = checkImport(deps, me, view.id, { match: view.match, sourceVersion: view.sourceVersion }).catch((err: unknown) => err);
  await reached.held;
  const skipped = view.match!.map((m) => (m.fieldId === s.f.notes ? { ...m, fieldId: null } : m));
  const second = await check(view, skipped);
  expect(second.json().check).toMatchObject({ ready: 2, problemLines: 0 });
  held.release();
  expect(await first).toMatchObject({ code: 'conflict', message: M.checkedSince });
  const now = (await call('GET', `/api/imports/${view.id}`)).json() as ImportView;
  expect(now.match).toEqual(skipped);
  const res = await call('POST', `/api/imports/${view.id}/run`, { ready: 2, sourceVersion: view.sourceVersion });
  expect(res.json().result).toMatchObject({ added: 2 });
  const notes = await s.h.pool.query(`select count(*)::int as n from ${qualified(s.ctx.accountId, s.loads.id)} where ${columnName(s.f.notes)} is not null`);
  expect(notes.rows).toEqual([{ n: 0 }]);
  await expectFilesAgree(s.h);
});

test('a reading of the file that has used its time is stopped and the file refused, at Check and at Import; the time counted is the reading\'s own, on the clock it is given', async () => {
  const { s, upload, check, call, file, count } = await setup();
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  // A clock that moves only when it is read: each line the reader gives uses `step` of it.
  let now = 0;
  let step = 0;
  const clock = () => (now += step);
  const reads = new ReadSlots(clock);
  // The store is slow: its time is the check's, not the reading's.
  class Slow extends RecordStore {
    override async matchText(...a: Parameters<RecordStore['matchText']>) {
      now += 60_000;
      return super.matchText(...a);
    }
  }
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, store: new Slow(s.h.pool, authorize), reads };
  const view = await upload(file);
  const body = { match: view.match, sourceVersion: view.sourceVersion };
  expect(await checkImport(deps, me, view.id, body)).toMatchObject({ check: { ready: 2, problemLines: 5 } });
  // Eight lines and the names read at a second of the clock each, the opening another: the reading is within its time.
  step = IMPORT_LIMITS.readMs / 20;
  expect(await checkImport(deps, me, view.id, body)).toMatchObject({ check: { ready: 2, problemLines: 5 } });
  step = IMPORT_LIMITS.readMs / 4;
  await expect(checkImport(deps, me, view.id, body)).rejects.toMatchObject({ code: 'invalid', message: M.tooSlow });
  // Refused, the check wrote nothing and kept no file; and the slot was given back.
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'checked', check: { ready: 2 } });
  await expectFilesAgree(s.h);
  step = 0;
  const checked = await checkImport(deps, me, view.id, body);
  step = IMPORT_LIMITS.readMs / 4;
  await expect(runImport(deps, me, view.id, { ready: 2, sourceVersion: checked.sourceVersion })).rejects.toMatchObject({ code: 'invalid', message: M.tooSlow });
  expect([await count(), (await call('GET', `/api/imports/${view.id}`)).json().state]).toEqual([0, 'checked']);
  // A new table's run reads the file inside its transaction: refused there too, and nothing of it is made.
  step = 0;
  const fresh = await upload(csvOf(['Ticket', 'Tons'], [['T-1', '1'], ['T-2', '2']]), 'Deliveries.csv', `/api/apps/${s.ctx.appId}/imports`);
  const newTable = { name: 'Deliveries', fields: [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Tons', kind: 'number' }] };
  const ready = await checkImport(deps, me, fresh.id, { newTable, sourceVersion: fresh.sourceVersion });
  step = IMPORT_LIMITS.readMs / 2;
  await expect(runImport(deps, me, fresh.id, { ready: 2, sourceVersion: ready.sourceVersion })).rejects.toMatchObject({ code: 'invalid', message: M.tooSlow });
  expect((await s.h.pool.query(`select count(*)::int as n from core.tables where app_id = $1 and name = 'Deliveries'`, [s.ctx.appId])).rows).toEqual([{ n: 0 }]);
  step = 0;
  expect((await runImport(deps, me, fresh.id, { ready: 2, sourceVersion: ready.sourceVersion })).result).toMatchObject({ added: 2 });
});

test('a reading is timed by its own work: the turns it gives other requests are not counted, and the turns the CSV reader gives inside itself are counted and stopped there', async () => {
  const { s, upload } = await setup();
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  // The clock is the test's: it moves by `step` each time it is read, and by what other requests use while they run.
  let now = 0;
  let step = 0;
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, store: new RecordStore(s.h.pool, authorize), reads: new ReadSlots(() => (now += step)) };
  // 5,000 lines: the reader gives other requests a turn after each 1,000, and in each turn they use a quarter of the
  // limit. That time is theirs, so the reading is within its own.
  const many = await upload(csvOf(NAMES, Array.from({ length: 5000 }, (_, i) => [`T-${i}`, ...LINES[0]!.slice(1)])), 'many.csv');
  let others = true;
  const otherRequests = () => {
    if (!others) return;
    now += IMPORT_LIMITS.readMs / 4;
    setImmediate(otherRequests);
  };
  setImmediate(otherRequests);
  try {
    expect((await checkImport(deps, me, many.id, { match: many.match, sourceVersion: many.sourceVersion })).check).toMatchObject({ ready: 5000, problemLines: 0 });
  } finally {
    others = false;
  }
  // A line of records and then 10,000 lines of white space: the reader passes them without giving a line, and gives way
  // ten times inside itself. Each slice it reads is counted when it gives way, so the reading is stopped there.
  const blank = Buffer.concat([csvOf(NAMES, [LINES[0]!]), Buffer.from(' \r\n'.repeat(10_000))]);
  const spaced = await upload(blank, 'spaced.csv');
  const body = { match: spaced.match, sourceVersion: spaced.sourceVersion };
  step = IMPORT_LIMITS.readMs / 6;
  await expect(checkImport(deps, me, spaced.id, body)).rejects.toMatchObject({ code: 'invalid', message: M.tooSlow });
  step = 0;
  expect((await checkImport(deps, me, spaced.id, body)).check).toMatchObject({ ready: 1, problemLines: 0 });
});

test('a fault of the reader\'s own leaves a line in the log, naming the import\'s file, before the file is answered as one that cannot be read', async () => {
  const { s, upload } = await setup();
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const errors: unknown[][] = [];
  const log: FilesLog = { warn: () => undefined, error: (...args: unknown[]) => { errors.push(args); } };
  const deps = { pool: s.h.pool, files: s.h.files, log, store: new RecordStore(s.h.pool, authorize), reads: new ReadSlots() };
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const book = await workbook({ sheets: { Loads: `<row r="1">${cell('A1', 'Ticket')}</row><row r="2">${cell('A2', 'T-1')}</row>` } });
  const view = await upload(book, 'loads 2025.xlsx');
  const fault = new RangeError('a fault of the reader');
  const push = vi.spyOn(XmlScanner.prototype, 'push').mockImplementation(() => { throw fault; });
  try {
    await expect(checkImport(deps, me, view.id, { match: view.match, sourceVersion: view.sourceVersion })).rejects.toMatchObject({ code: 'invalid', message: M.unreadable });
  } finally {
    push.mockRestore();
  }
  expect(errors).toEqual([[{ fileId: view.id, reason: 'a fault of the reader' }, 'import file not read: a fault of the reader']]);
  // Read again with nothing at fault, the file is checked (its one line lacks the fields Loads requires) and nothing more is logged.
  expect((await checkImport(deps, me, view.id, { match: view.match, sourceVersion: view.sourceVersion })).check).toMatchObject({ ready: 0, problemLines: 1 });
  expect(errors).toHaveLength(1);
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
  await updateRole(s.h.pool, s.ctx, adder.roleId, { name: 'adder@example.com', version: 1, tables: { ...others, [s.loads.id]: rule() } }, new ReadGate());
  const lost = await check(theirs, theirs.match, adder.cookie);
  expect([lost.statusCode, lost.json().error.message]).toEqual([403, "Your role can't add records to this table."]);
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  const body = { match: mine.match, sourceVersion: mine.sourceVersion };
  await expect(checkImport({ ...deps, store: noAdd, reads: new ReadSlots() }, me, mine.id, body)).rejects.toMatchObject({ code: 'forbidden' });
  const full = new ReadSlots();
  full.take('another account');
  full.take('a third');
  await expect(checkImport({ ...deps, store: s.store, reads: full }, me, mine.id, body)).rejects.toMatchObject({ code: 'busy', message: M.busy });
  const oursBusy = new ReadSlots();
  oursBusy.take(s.ctx.accountId);
  await expect(checkImport({ ...deps, store: s.store, reads: oursBusy }, me, mine.id, body)).rejects.toMatchObject({ code: 'busy', message: M.busy });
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

test('the problem file is its uploader\'s alone, keeps every problem line, says at most five problems of a line, needs no right to export, and answers as gone once its bytes are', async () => {
  const { s, call, upload, check, problemLines } = await setup();
  const bad = await upload(csvOf(NAMES, Array.from({ length: 150 }, (_, i) => [`T-${i}`, 'never', 'North 40', 'Truck 1', '1', '1', '', '', ''])), 'bad.csv');
  const res = await check(bad);
  expect([res.json().check.ready, res.json().check.problemLines, res.json().check.first.length, res.json().check.first[99].line]).toEqual([0, 150, 100, 101]);
  expect((await problemLines(bad)).lines).toHaveLength(151);

  // Anyone else, and the uploader seeing the app as a role, are answered as for a file that does not exist.
  const nothing = await call('GET', '/api/imports/00000000-0000-4000-8000-000000000000/problems');
  expect([nothing.statusCode, nothing.json().error]).toEqual([404, { code: 'not_found', message: 'Not found' }]);
  const others = { [s.units.id]: rule(), [s.trucks.id]: rule() };
  const adder = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'adder@example.com', { ...others, [s.loads.id]: rule({ add: true }) });
  const stranger = await s.h.signUpVerified();
  const seeing = await s.h.app.inject({ method: 'GET', url: `/api/imports/${bad.id}/problems`,
    headers: { cookie: s.cookie, 'x-shortline-see-as': `${s.ctx.appId}/${adder.roleId}` } });
  for (const answer of [await call('GET', `/api/imports/${bad.id}/problems`, undefined, stranger.cookie),
    await call('GET', `/api/imports/${bad.id}/problems`, undefined, adder.cookie), seeing]) {
    expect([answer.statusCode, answer.payload, answer.headers['content-type']]).toEqual([nothing.statusCode, nothing.payload, nothing.headers['content-type']]);
  }
  // A role that may add and not export gets back the lines it must fix.
  const theirs = await upload(csvOf(NAMES, LINES), 'theirs.csv', undefined, adder.cookie);
  await check(theirs, theirs.match, adder.cookie);
  expect((await problemLines(theirs, adder.cookie)).lines).toHaveLength(6);

  // A line with more problems than are said: the first five, then how many more.
  const worst = await upload(csvOf(NAMES, [['T-1', 'never', 'Nowhere', 'No truck', 'heavy', 'light', 'maybe', 'No. 9', '']]), 'worst.csv');
  await check(worst);
  expect((await problemLines(worst)).lines[1]!.slice(0, 2)).toEqual(['2', 'Date "never" is not a date; Farm Unit "Nowhere" matches no record in Farm Units; '
    + 'Truck "No truck" matches no record in Trucks; Gross "heavy" is not a number; Tare "light" is not a number; and 2 more']);
  expect((await check(worst)).json().check.first).toHaveLength(7);

  // A finished import still answers its file; one whose bytes are gone says so.
  await s.h.pool.query(`update core.imports set state = 'imported', result = '{"added":0}' where id = $1`, [bad.id]);
  expect((await problemLines(bad)).lines).toHaveLength(151);
  const { rows: [kept] } = await s.h.pool.query<{ id: string }>('select problems_file_id as id from core.imports where id = $1', [bad.id]);
  await s.h.files.delete(fileKey(s.ctx.accountId, kept!.id));
  const gone = await call('GET', `/api/imports/${bad.id}/problems`);
  expect([gone.statusCode, gone.json().error]).toEqual([404, { code: 'not_found', message: M.gone }]);
});

test('a problem file is stored with a cap: one that would pass it refuses the check and keeps nothing', async () => {
  const { s, upload, call, file } = await setup();
  const view = await upload(file);
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const caps: number[] = [];
  const capped: FileStore = {
    put: async (key, bytes, maxBytes) => {
      caps.push(maxBytes);
      return s.h.files.put(key, bytes, 10);
    },
    get: (key) => s.h.files.get(key), delete: (key) => s.h.files.delete(key), exists: (key) => s.h.files.exists(key),
  };
  const body = { match: view.match, sourceVersion: view.sourceVersion };
  const deps = { pool: s.h.pool, log: quiet, store: s.store, reads: new ReadSlots() };
  await expect(checkImport({ ...deps, files: capped }, me, view.id, body)).rejects.toMatchObject({ code: 'invalid', message: M.problemsTooLarge });
  expect(caps).toEqual([4 * 20_971_520]);
  // A problem file's claim is any upload's: it falls due no sooner than the import stops being kept.
  expect(FILE_LIMITS.pendingHours).toBeGreaterThanOrEqual(IMPORT_LIMITS.keptHours);
  expect(await queuedIds(s.h)).toEqual([view.id]);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'uploaded', check: null });
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, view.id)]);
  await expectFilesAgree(s.h);
});

test('a link whose table\'s record name is hidden from the importer is not offered by its name: by the fields they can see, or, with none, not at all', async () => {
  const { s, upload, check, call, file } = await setup();
  const code = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Code', type: 'text' })).id;
  const units = rule({ fields: { [s.f.unitName]: 'hidden' } });
  const hider = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'hider@example.com', { [s.units.id]: units, [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) });
  const theirs = await upload(file, 'loads.csv', undefined, hider.cookie);
  const target = theirs.target as Extract<ImportView['target'], { kind: 'table' }>;
  expect(target.fields.find((f) => f.id === s.f.unit)!.link).toEqual({ tableName: 'Farm Units', by: [{ fieldId: code, name: 'Code' }] });
  // The match proposed finds the farm unit by the first way they are offered; by the record's name is not one they can make.
  expect(theirs.match![2]).toEqual({ column: 2, fieldId: s.f.unit, by: code });
  const byName = theirs.match!.map((m) => (m.column === 2 ? { ...m, fieldId: s.f.unit, by: null } : m));
  const refused = await check(theirs, byName, hider.cookie);
  expect([refused.statusCode, refused.json().error.fields]).toEqual([422, { 'match.2': M.matchBy }]);
  const byCode = theirs.match!.map((m) => (m.column === 2 ? { ...m, fieldId: s.f.unit, by: code } : m));
  expect((await check(theirs, byCode, hider.cookie)).json().match[2]).toEqual({ column: 2, fieldId: s.f.unit, by: code });
  // A stored match by the record's name reads as not chosen.
  await s.h.pool.query(`update core.imports set setup = jsonb_set(setup, '{match,2,by}', 'null') where id = $1`, [theirs.id]);
  expect((await call('GET', `/api/imports/${theirs.id}`, undefined, hider.cookie)).json().match[2]).toEqual({ column: 2, fieldId: null, by: null });
  // The owner finds Farm Units by name as before.
  const mine = await upload(file);
  expect((mine.target as typeof target).fields.find((f) => f.id === s.f.unit)!.link!.by[0]).toEqual({ fieldId: null, name: 'Its name' });
  // With Code hidden too, there is nothing to find a farm unit by: the field cannot be imported into.
  await updateRole(s.h.pool, s.ctx, hider.roleId, { name: 'hider@example.com', version: 1,
    tables: { [s.units.id]: rule({ fields: { [s.f.unitName]: 'hidden', [code]: 'hidden' } }), [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true }) } }, new ReadGate());
  const now = (await call('GET', `/api/imports/${theirs.id}`, undefined, hider.cookie)).json() as ImportView;
  const after = now.target as typeof target;
  expect(after.fields.some((f) => f.id === s.f.unit)).toBe(false);
  expect(after.cannot).toContainEqual({ name: 'Farm unit', why: M.notFindable });
  expect(now.match![2]).toEqual({ column: 2, fieldId: null, by: null });
});
