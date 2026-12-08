import type { TableRule } from '@shortline/shared';
import { ReadGate } from '../src/records/readGate.js';
import { FILE_LIMITS } from '@shortline/shared/files';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M, type ImportView } from '@shortline/shared/import';
import type { ExportCell } from '../src/export/rows.js';
import { readRole, updateRole } from '../src/roles/service.js';
import { addField } from '../src/schema/service.js';
import { fileKey } from '../src/tenant/names.js';
import { blobNames, bytesOf, expectFilesAgree, gate, jpeg, queuedIds, streamedUpload, type UploadFile, whenAnswered } from './files.js';
import { trackHarnesses, type HarnessOptions } from './harness.js';
import { buildHauling } from './hauling.js';
import { holder, rule } from './importing.js';
import { csvOf, exported, workbook, zipOf } from './sheets.js';

const makeHarness = trackHarnesses();
const refusal = (message: string, code = 'invalid') => ({ error: { code, message } });
const UNREADABLE = refusal('That request could not be read');

async function setup(opts: HarnessOptions = {}) {
  const s = await buildHauling(() => makeHarness(opts));
  const tableUrl = `/api/tables/${s.loads.id}/imports`;
  const appUrl = `/api/apps/${s.ctx.appId}/imports`;
  const send = (url: string, file: UploadFile, cookie = s.cookie) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? 'application/octet-stream' }));
    return s.h.app.inject({ method: 'POST', url, headers: { cookie }, payload: form });
  };
  /** Sends a body made by hand. */
  const raw = (url: string, payload: Buffer) =>
    s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }, payload });
  const rows = async () => (await s.h.pool.query<{ id: string }>('select id from core.imports order by created_at, id')).rows.map((r) => r.id);
  /** Nothing of a refused upload is left: no import, no stored bytes, no claim. */
  const nothingLeft = async () => expect([await rows(), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  const loads = csvOf(['Ticket #', 'DATE', 'Farm Unit', 'truck', 'Gross', 'Tare', 'Net'], [
    ['T-1', '10/3/2025', 'North 40', 'Truck 1', '80140', '30020', '50120'], ['T-2', '10/4/2025', 'South 80', 'Truck 2', '79260', '29880', '49380']]);
  return { s, tableUrl, appUrl, send, raw, rows, nothingLeft, loads };
}

const BOUNDARY = 'import-edge-boundary';
interface Part { disposition: string; type?: string; bytes: Uint8Array }
/** A multipart body made by hand, part by part; without `close` it stops before its closing boundary. */
function multipart(parts: Part[], close = true): Buffer {
  const pieces: Buffer[] = [];
  for (const p of parts) {
    pieces.push(Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: ${p.disposition}\r\n${p.type ? `Content-Type: ${p.type}\r\n` : ''}\r\n`, 'utf8'));
    pieces.push(Buffer.from(p.bytes), Buffer.from('\r\n'));
  }
  if (close) pieces.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(pieces);
}
const filePart = (filename: string, bytes: Uint8Array, name = 'file'): Part =>
  ({ disposition: `form-data; name="${name}"; filename="${filename}"`, type: 'application/octet-stream', bytes });

test('a CSV file uploaded for a table is kept: its row, its bytes under its id, a claim due in a day; the answer is its columns, first lines, the fields it can go into and a match by name', async () => {
  const { s, tableUrl, send, rows, loads } = await setup();
  const res = await send(tableUrl, { name: 'C:\\Users\\Dana\\loads 2025.csv', bytes: loads });
  expect(res.statusCode).toBe(201);
  // The whole body was read, so the connection stays open for the next request.
  expect(res.headers.connection).not.toBe('close');
  const view = res.json() as ImportView;
  expect(view).toMatchObject({
    appId: s.ctx.appId, state: 'uploaded', sourceVersion: 1, check: null, result: null, newTable: null,
    source: { format: 'csv', fileName: 'loads 2025.csv', size: loads.length, sheets: [], sheet: 0, firstLineNames: true, lines: 2, separator: ',',
      columns: ['Ticket #', 'DATE', 'Farm Unit', 'truck', 'Gross', 'Tare', 'Net'],
      sample: [['T-1', '10/3/2025', 'North 40', 'Truck 1', '80140', '30020', '50120'], ['T-2', '10/4/2025', 'South 80', 'Truck 2', '79260', '29880', '49380']] },
    target: { kind: 'table', tableId: s.loads.id, tableName: 'Loads', cannot: [{ name: 'Net weight', why: 'it is calculated' }] },
  });
  const target = view.target as Extract<ImportView['target'], { kind: 'table' }>;
  expect(target.fields.map((f) => [f.name, f.type, f.required])).toEqual([
    ['Ticket', 'text', false], ['Date', 'date', false], ['Farm unit', 'link', true], ['Truck', 'link', true], ['Gross', 'number', false], ['Tare', 'number', false], ['Notes', 'text', false]]);
  expect(target.fields.find((f) => f.name === 'Farm unit')!.link).toEqual({ tableName: 'Farm Units', by: [{ fieldId: null, name: 'Its name' }, { fieldId: s.f.unitName, name: 'Name' }] });
  expect(view.match).toEqual([
    { column: 0, fieldId: s.f.ticket, by: null }, { column: 1, fieldId: s.f.date, by: null }, { column: 2, fieldId: s.f.unit, by: null }, { column: 3, fieldId: s.f.truck, by: null },
    { column: 4, fieldId: s.f.gross, by: null }, { column: 5, fieldId: s.f.tare, by: null }, { column: 6, fieldId: null, by: null }]);

  expect(await rows()).toEqual([view.id]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, view.id)]);
  const claim = await s.h.pool.query<{ hours: number }>(`select round(extract(epoch from not_before - now()) / 3600)::int as hours from core.file_removals where file_id = $1`, [view.id]);
  expect(claim.rows).toEqual([{ hours: FILE_LIMITS.pendingHours }]);
  await expectFilesAgree(s.h);
  // No record was added, and nothing is in core.files: an import's file is not an attached file.
  expect((await s.store.list(s.ctx, s.loads, {})).items).toEqual([]);
  expect((await s.h.pool.query('select 1 from core.files')).rowCount).toBe(0);
});

test('a workbook uploaded for a new table: its sheets, and each column offered as a field with a guessed kind, a choice list where a few values repeat', async () => {
  const { s, appUrl, send } = await setup();
  const cells = (ticket: string, day: string, crop: string, tons: string, paid: string): ExportCell[] =>
    [{ t: 'text', v: ticket }, { t: 'date', v: day }, { t: 'text', v: crop }, { t: 'number', v: tons }, { t: 'text', v: paid }];
  const bytes = await exported(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'], [
    cells('00123', '2025-10-03', 'Potatoes', '25.06', 'yes'), cells('00124', '2025-10-03', 'Sweet corn', '15.69', 'no'),
    cells('00125', '2025-10-04', 'Potatoes', '24.9', 'yes'), cells('00126', '2025-10-05', 'Sweet corn', '14.2', '')]);
  const res = await send(appUrl, { name: 'Deliveries 2025.xlsx', bytes });
  expect(res.statusCode).toBe(201);
  expect(res.json()).toMatchObject({
    state: 'uploaded', sourceVersion: 1, target: { kind: 'new' }, match: null,
    source: { format: 'xlsx', fileName: 'Deliveries 2025.xlsx', sheets: ['Report'], sheet: 0, firstLineNames: true, lines: 4, separator: null, columns: ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'],
      sample: [['00123', '2025-10-03', 'Potatoes', '25.06', 'yes'], ['00124', '2025-10-03', 'Sweet corn', '15.69', 'no'], ['00125', '2025-10-04', 'Potatoes', '24.9', 'yes'], ['00126', '2025-10-05', 'Sweet corn', '14.2', '']] },
    newTable: { name: 'Deliveries 2025', fields: [
      { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
      { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: false, name: 'Paid', kind: 'checkbox' }] },
  });
  await expectFilesAgree(s.h);
});

test('a CSV file is read with the separator its lines use, and a semicolon file\'s comma is no thousands separator', async () => {
  const { appUrl, send } = await setup();
  const semicolons = await send(appUrl, { name: 'semi.csv', bytes: Buffer.from('Ticket;Gross\r\nT-1;1,250\r\nT-2;2,500\r\n') });
  expect(semicolons.json()).toMatchObject({ source: { separator: ';', columns: ['Ticket', 'Gross'], sample: [['T-1', '1,250'], ['T-2', '2,500']] } });
  expect((semicolons.json() as ImportView).newTable!.fields.map((f) => f.kind)).toEqual(['text', 'text']);
  const commas = await send(appUrl, { name: 'comma.csv', bytes: Buffer.from('Ticket,Gross\r\nT-1,"1,250"\r\nT-2,"2,500"\r\n') });
  expect(commas.json()).toMatchObject({ source: { separator: ',', columns: ['Ticket', 'Gross'], sample: [['T-1', '1,250'], ['T-2', '2,500']] } });
  expect((commas.json() as ImportView).newTable!.fields.map((f) => f.kind)).toEqual(['text', 'number']);
  const tabs = await send(appUrl, { name: 'tabs.csv', bytes: Buffer.from('Ticket\tGross\r\nT-1\t5\r\nT-2\t6\r\n') });
  expect(tabs.json()).toMatchObject({ source: { separator: '\t', columns: ['Ticket', 'Gross'] } });
  // A file that names another character on a sep= line is read with it, and has no separator to choose among.
  const piped = await send(appUrl, { name: 'piped.csv', bytes: Buffer.from('sep=|\r\nTicket|Gross\r\nT-1|5\r\n') });
  expect(piped.json()).toMatchObject({ source: { separator: null, columns: ['Ticket', 'Gross'], sample: [['T-1', '5']] } });
});

test('the first lines are the first twenty, each as wide as the widest line, a long cell cut short; a first line of values is no names', async () => {
  const { appUrl, send } = await setup();
  const long = 'x'.repeat(250);
  const lines = Array.from({ length: 25 }, (_, i) => (i === 3 ? `${i},${long},extra` : `${i},v${i}`));
  const res = await send(appUrl, { name: 'numbers.csv', bytes: Buffer.from(`${lines.join('\n')}\n`) });
  const view = res.json() as ImportView;
  expect([res.statusCode, view.source.firstLineNames, view.source.lines, view.source.columns]).toEqual([201, false, 25, ['Column A', 'Column B', 'Column C']]);
  expect(view.source.sample).toHaveLength(IMPORT_LIMITS.sampleLines);
  expect(view.source.sample[0]).toEqual(['0', 'v0', '']);
  expect(view.source.sample[3]).toEqual(['3', `${'x'.repeat(200)}…`, 'extra']);
});

test('a workbook opens on its first sheet that has lines: an empty first sheet does not stop an import whose records are on the next', async () => {
  const { s, tableUrl, appUrl, send } = await setup();
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const bytes = await workbook({ sheets: {
    Sheet1: '', Names: `<row r="1">${cell('A1', 'Ticket')}</row>`,
    Loads: `<row r="1">${cell('A1', 'Ticket')}${cell('B1', 'Notes')}</row><row r="2">${cell('A2', 'T-1')}${cell('B2', 'ok')}</row>`,
    Later: `<row r="1">${cell('A1', 'Other')}</row><row r="2">${cell('A2', 'x')}</row>` } });
  for (const url of [tableUrl, appUrl]) {
    const res = await send(url, { name: 'loads.xlsx', bytes });
    expect(res.statusCode).toBe(201);
    expect(res.json().source).toMatchObject({ sheets: ['Sheet1', 'Names', 'Loads', 'Later'], sheet: 2, columns: ['Ticket', 'Notes'], lines: 1, sample: [['T-1', 'ok']] });
  }
  // A sheet chosen later that has no lines is still told so in the words for a sheet.
  const view = (await send(tableUrl, { name: 'loads.xlsx', bytes })).json() as ImportView;
  const res = await s.h.app.inject({ method: 'PUT', url: `/api/imports/${view.id}/source`, headers: { cookie: s.cookie }, payload: { sheet: 0, firstLineNames: true, sourceVersion: view.sourceVersion } });
  expect([res.statusCode, res.json().error.message]).toEqual([422, M.noLines]);
});

test('a file that cannot be read is refused and nothing of it is kept, whatever is wrong with it; the next upload goes through', async () => {
  const { s, tableUrl, appUrl, send, nothingLeft, loads } = await setup();
  const ole = bytesOf([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 4096);
  const wide = csvOf(Array.from({ length: 201 }, (_, i) => `c${i}`), [Array.from({ length: 201 }, () => '1')]);
  const long = Buffer.from(`Ticket\n${'T\n'.repeat(IMPORT_LIMITS.maxLines + 1)}`);
  const names = '<row r="1"><c r="A1" t="inlineStr"><is><t>Ticket</t></is></c></row>';
  const cases: [string, UploadFile, number, string][] = [
    ['an older Excel file', { name: 'loads.xls', bytes: ole }, 422, M.kind],
    ['an older Excel workbook under an .xlsx name, or one with a password', { name: 'loads.xlsx', bytes: ole }, 422, M.protected],
    ['a photo named as a CSV file', { name: 'loads.csv', bytes: jpeg() }, 422, M.kind],
    ['a CSV file named as a workbook', { name: 'loads.xlsx', bytes: loads }, 422, M.kind],
    ['a tab-separated file by its name', { name: 'loads.tsv', bytes: loads }, 422, M.kind],
    ['bytes that are not text', { name: 'loads.csv', bytes: bytesOf('Ticket,Net\n', 2048, 0) }, 422, M.kind],
    ['a zip that is no workbook', { name: 'loads.xlsx', bytes: await zipOf({ 'word/document.xml': '<w/>' }) }, 422, M.unreadable],
    ['a quote that never closes', { name: 'loads.csv', bytes: Buffer.from('Ticket,Notes\nT-1,"never closed\nT-2,x\n') }, 422, M.unreadable],
    ['201 columns', { name: 'wide.csv', bytes: wide }, 422, M.tooManyColumns],
    ['50,001 lines', { name: 'long.csv', bytes: long }, 422, M.tooManyLines],
    ['names and no lines', { name: 'names.csv', bytes: Buffer.from('Ticket,Net\n\n \n') }, 422, M.noLines],
    ['a workbook whose sheet is empty', { name: 'empty.xlsx', bytes: await workbook({ sheets: { S: '' } }) }, 422, M.noSheetLines],
    ['a workbook whose sheets are all empty or names only', { name: 'empty.xlsx', bytes: await workbook({ sheets: { S: '', T: names } }) }, 422, M.noSheetLines],
    ['no bytes', { name: 'empty.csv', bytes: new Uint8Array(0) }, 422, M.empty],
  ];
  for (const [what, file, status, message] of cases) {
    for (const url of [tableUrl, appUrl]) {
      const res = await send(url, file);
      expect([what, res.statusCode, res.json()]).toEqual([what, status, refusal(message)]);
      await nothingLeft();
    }
  }
  const none = await s.h.app.inject({ method: 'POST', url: tableUrl, headers: { cookie: s.cookie }, payload: { file: 'x' } });
  expect([none.statusCode, none.json()]).toEqual([422, refusal(M.noFile)]);
  // One byte over 20 MB is refused as it arrives, with the import's own words, and what was stored of it is removed.
  const over = streamedUpload({ name: 'big.csv', head: Buffer.from('Ticket,Net\n'), total: IMPORT_LIMITS.maxFileBytes + 1 });
  const big = await s.h.app.inject({ method: 'POST', url: tableUrl, headers: { cookie: s.cookie, ...over.headers }, payload: over.payload });
  expect([big.statusCode, big.json()]).toEqual([413, refusal(M.tooLarge)]);
  await nothingLeft();
  expect((await send(tableUrl, { name: 'loads.csv', bytes: loads })).statusCode).toBe(201);
});

test('a file of exactly 20 MB and exactly 50,000 lines, at both limits at once, is kept and read whole', async () => {
  const { tableUrl, send } = await setup();
  expect([IMPORT_LIMITS.maxFileBytes, IMPORT_LIMITS.maxLines]).toEqual([20 * 1_048_576, 50_000]);
  const head = 'Ticket,Notes\n';
  const each = Math.floor((IMPORT_LIMITS.maxFileBytes - head.length) / IMPORT_LIMITS.maxLines);
  const line = (i: number, length: number) => {
    const start = `T-${i},`;
    return `${start}${'x'.repeat(length - start.length - 1)}\n`;
  };
  const lines = Array.from({ length: IMPORT_LIMITS.maxLines }, (_, i) => line(i + 1, each));
  // The last line takes what is left, so the file is exactly the limit.
  lines[lines.length - 1] = line(IMPORT_LIMITS.maxLines, IMPORT_LIMITS.maxFileBytes - head.length - each * (IMPORT_LIMITS.maxLines - 1));
  const bytes = Buffer.from(head + lines.join(''));
  expect(bytes.length).toBe(IMPORT_LIMITS.maxFileBytes);
  const res = await send(tableUrl, { name: 'edge.csv', bytes });
  expect(res.statusCode).toBe(201);
  expect((res.json() as ImportView).source).toMatchObject({ columns: ['Ticket', 'Notes'], lines: IMPORT_LIMITS.maxLines });
});

test('a body cut off after the file leaves nothing; parts after the file are not read or kept', async () => {
  const { s, tableUrl, appUrl, raw, rows, nothingLeft, loads } = await setup();
  for (const url of [tableUrl, appUrl]) {
    const cut = await raw(url, multipart([filePart('loads.csv', loads)], false));
    expect([url, cut.statusCode, cut.json()]).toEqual([url, 400, UNREADABLE]);
    await nothingLeft();
  }
  const extras = await raw(tableUrl, multipart([filePart('loads.csv', loads), { disposition: 'form-data; name="note"', bytes: Buffer.from('a note') },
    filePart('more.csv', Buffer.from('Other,Thing\n1,2\n'), 'file')]));
  expect([extras.statusCode, (extras.json() as ImportView).source.fileName]).toEqual([201, 'loads.csv']);
  expect(await rows()).toEqual([extras.json().id]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, extras.json().id)]);
  await expectFilesAgree(s.h);
  // The answer is the one the file alone gets: nothing of the second file is read.
  const alone = await raw(tableUrl, multipart([filePart('loads.csv', loads)]));
  expect({ ...extras.json(), id: null }).toEqual({ ...alone.json(), id: null });
});

test('who may import is asked again once the body is read: a role changed while the file was on its way is the role as it is now', async () => {
  const { s, tableUrl, rows } = await setup();
  const others = { [s.units.id]: rule(), [s.trucks.id]: rule() };
  const adder = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'adder@example.com', { ...others, [s.loads.id]: rule({ add: true }) });
  /** An upload by the adder whose body is held once its first bytes are taken, while the role is changed to `loads`. */
  const changedOnTheWay = async (loads: TableRule) => {
    const held = gate();
    const text = 'Ticket,Notes\nT-1,x\n';
    const up = streamedUpload({ name: 'loads.csv', head: Buffer.from(text + '\n'.repeat(65_536 - text.length)), total: 65_536 + 1000, hold: held.held });
    const claimed = whenAnswered(s.h.pool, /^\s*insert into core\.file_removals/);
    const sent = s.h.app.inject({ method: 'POST', url: tableUrl, headers: { cookie: adder.cookie, ...up.headers }, payload: up.payload });
    try {
      // The upload's claim is made once its first bytes are read, after who may import was asked.
      await claimed.held;
      const { version } = await readRole(s.h.pool, s.ctx, adder.roleId, new ReadGate());
      await updateRole(s.h.pool, s.ctx, adder.roleId, { name: 'adder@example.com', version, tables: { ...others, [s.loads.id]: loads } }, new ReadGate());
    } finally {
      claimed.restore();
      held.release();
    }
    return { res: await sent, whole: up.pulled() === 65_536 + 1000 };
  };
  const hidden = await changedOnTheWay(rule({ add: true, fields: { [s.f.notes]: 'hidden' } }));
  expect([hidden.res.statusCode, hidden.whole]).toEqual([201, true]);
  const view = hidden.res.json() as ImportView;
  expect(view.match).toEqual([{ column: 0, fieldId: s.f.ticket, by: null }, { column: 1, fieldId: null, by: null }]);
  const fields = (view.target as Extract<ImportView['target'], { kind: 'table' }>).fields.map((f) => f.name);
  expect([fields.includes('Notes'), fields.includes('Ticket'), JSON.stringify(view).includes(s.f.notes)]).toEqual([false, true, false]);
  const lost = await changedOnTheWay(rule());
  expect([lost.res.statusCode, lost.res.json().error.message, lost.whole]).toEqual([403, "Your role can't add records to this table.", true]);
  expect(await rows()).toEqual([view.id]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, view.id)]);
  await expectFilesAgree(s.h);
});

test('who may upload: add on the table, design of the app; a role without them is refused in its own words, a person the table is not there for gets the plain 404, and no byte of theirs is read', async () => {
  const { s, tableUrl, appUrl, send, nothingLeft, loads } = await setup();
  const owner = { cookie: s.cookie, ctx: s.ctx };
  const others = { [s.units.id]: rule(), [s.trucks.id]: rule() };
  const viewer = await holder(s.h, owner, 'viewer@example.com', { ...others, [s.loads.id]: rule() });
  const adder = await holder(s.h, owner, 'adder@example.com', { ...others, [s.loads.id]: rule({ add: true }) });
  const elsewhere = await holder(s.h, owner, 'elsewhere@example.com', others);       // a role that does not name Loads
  const nobody = await s.h.invitedMember(s.cookie, 'nobody@example.com');            // no place in the app
  const stranger = await s.h.signUpVerified();
  const file = { name: 'loads.csv', bytes: loads };
  const answer = async (url: string, cookie: string) => {
    const res = await send(url, file, cookie);
    return [res.statusCode, res.json().error?.message];
  };
  expect(await answer(tableUrl, viewer.cookie)).toEqual([403, "Your role can't add records to this table."]);
  for (const cookie of [viewer.cookie, adder.cookie, elsewhere.cookie]) expect(await answer(appUrl, cookie)).toEqual([403, "You don't have access to this app"]);
  for (const cookie of [elsewhere.cookie, nobody.cookie, stranger.cookie]) expect(await answer(tableUrl, cookie)).toEqual([404, 'Not found']);
  for (const cookie of [nobody.cookie, stranger.cookie]) expect(await answer(appUrl, cookie)).toEqual([404, 'Not found']);
  // The owner seeing the app as the adder's role changes nothing, so uploads nothing.
  for (const url of [tableUrl, appUrl]) {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(loads)], 'loads.csv'));
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, 'x-shortline-see-as': `${s.ctx.appId}/${adder.roleId}` }, payload: form });
    expect([url, res.statusCode, res.json().error.message]).toEqual([url, 403, 'You are seeing this app as a role, so nothing can be changed.']);
  }
  const anonymous = new FormData();
  anonymous.append('file', new File([new Uint8Array(loads)], 'loads.csv'));
  for (const url of [tableUrl, appUrl]) expect([url, (await s.h.app.inject({ method: 'POST', url, payload: anonymous })).statusCode]).toEqual([url, 401]);
  for (const url of ['/api/tables/not-a-uuid/imports', '/api/apps/00000000-0000-4000-8000-000000000000/imports']) {
    expect([url, (await send(url, file)).statusCode]).toEqual([url, 404]);
  }
  await nothingLeft();
  // A refusal is given before the body is read: a large body is not taken.
  const unread = streamedUpload({ name: 'loads.csv', head: Buffer.from('Ticket\n'), total: 5 * 1024 * 1024 });
  const early = await s.h.app.inject({ method: 'POST', url: tableUrl, headers: { cookie: viewer.cookie, ...unread.headers }, payload: unread.payload });
  expect([early.statusCode, early.headers.connection]).toEqual([403, 'close']);
  expect(unread.pulled()).toBeLessThanOrEqual(1024 * 1024);
  await nothingLeft();
  // A role holder with the right to add uploads, and is answered only the fields their role shows.
  expect((await send(tableUrl, file, adder.cookie)).statusCode).toBe(201);
});

test('a role holder is told only of the fields their role lets them write: a hidden field is named nowhere, a read-only one and a person field are fields that take no column', async () => {
  const { s, tableUrl, send } = await setup();
  const rate = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Rate', type: 'number' })).id;
  await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Hauled by', type: 'user' });
  const adder = await holder(s.h, { cookie: s.cookie, ctx: s.ctx }, 'adder@example.com', {
    [s.units.id]: rule(), [s.trucks.id]: rule(), [s.loads.id]: rule({ add: true, fields: { [rate]: 'hidden', [s.f.ticket]: 'readOnly' } }) });
  const plain = await send(tableUrl, { name: 'loads.csv', bytes: csvOf(['Ticket', 'Date', 'Gross'], [['T-1', '10/3/2025', '80140']]) }, adder.cookie);
  expect(plain.statusCode).toBe(201);
  const view = plain.json() as ImportView;
  const target = view.target as Extract<ImportView['target'], { kind: 'table' }>;
  expect(target.fields.map((f) => f.name)).toEqual(['Date', 'Farm unit', 'Truck', 'Gross', 'Tare', 'Notes']);
  expect(target.cannot).toEqual([{ name: 'Ticket', why: M.readOnly }, { name: 'Net weight', why: M.calculated }, { name: 'Hauled by', why: M.otherKind }]);
  expect(view.match).toEqual([{ column: 0, fieldId: null, by: null }, { column: 1, fieldId: s.f.date, by: null }, { column: 2, fieldId: s.f.gross, by: null }]);
  expect([JSON.stringify(view).includes('Rate'), JSON.stringify(view).includes(rate)]).toEqual([false, false]);
  // A column of the hidden field's name goes nowhere.
  const named = await send(tableUrl, { name: 'rates.csv', bytes: csvOf(['Rate', 'Gross'], [['high', '80140']]) }, adder.cookie);
  expect((named.json() as ImportView).match).toEqual([{ column: 0, fieldId: null, by: null }, { column: 1, fieldId: s.f.gross, by: null }]);
  expect(JSON.stringify(named.json()).includes(rate)).toBe(false);
  // The owner is told of every field.
  const whole = (await send(tableUrl, { name: 'rates.csv', bytes: csvOf(['Rate', 'Gross'], [['high', '80140']]) })).json() as ImportView;
  expect(whole.match).toEqual([{ column: 0, fieldId: rate, by: null }, { column: 1, fieldId: s.f.gross, by: null }]);
});

test('three uploads at once a person is one count over attached files and imports', async () => {
  const { s, tableUrl, send, loads } = await setup();
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const held = gate();
  const slow = (url: string, name: string, head: Uint8Array) => {
    const up = streamedUpload({ name, head, total: 200_000, hold: held.held });
    return { up, sent: s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, ...up.headers }, payload: up.payload }) };
  };
  const attachUrl = `/api/tables/${s.loads.id}/fields/${ticket}/files`;
  const out = [slow(attachUrl, 'a.jpg', jpeg(16)), slow(attachUrl, 'b.jpg', jpeg(16)), slow(tableUrl, 'c.csv', Buffer.from('Ticket,Net\nT-1,5\n'))];
  try {
    await Promise.all(out.map((o) => o.up.started));
    const fourth = await send(tableUrl, { name: 'loads.csv', bytes: loads });
    expect([fourth.statusCode, fourth.json()]).toEqual([503, refusal('Too many uploads at once. Try again in a moment.', 'busy')]);
  } finally {
    held.release();
    await Promise.all(out.map((o) => o.sent.catch(() => undefined)));
  }
  expect((await send(tableUrl, { name: 'loads.csv', bytes: loads })).statusCode).toBe(201);
});
