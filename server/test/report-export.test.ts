import { promises as fs } from 'node:fs';
import { lutimes, mkdir, readFile, readdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { ReportBody } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { STALE_EXPORT_MS, clearExports, exportFileName, exportReport } from '../src/reports/export.js';
import { createReport } from '../src/reports/service.js';
import { addField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { NOW, buildWorkshop, list, plant, summary, watchConnections, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** Work Orders with a Notes text field and a Ticket photo field, three work orders, and the list Loads-like report of them. */
async function exporting() {
  const w = await buildWorkshop(makeHarness);
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  const photo = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Ticket photo', type: 'attachment' })).id;
  await w.reload();
  const a = await w.store.create(w.ctx, w.workOrders, { [w.f.title]: 'Belt, "front"', [w.f.machine]: w.m.jd.id, [w.f.due]: '2026-12-01', [w.f.cost]: '1250.50', [w.f.done]: true,
    [notes]: '=HYPERLINK("http://evil.example","Click")' });
  await w.store.create(w.ctx, w.workOrders, { [w.f.title]: 'Filter', [w.f.machine]: w.m.kubota.id, [w.f.due]: '2026-12-02', [w.f.cost]: '999999999999999.999999', [notes]: ' =1+1' });
  await w.store.create(w.ctx, w.workOrders, { [w.f.title]: '-1', [notes]: 'two\nlines' });
  for (const name of ['ticket 1.jpg', '=cmd.pdf']) {
    await storedFile(w.h, { accountId: w.ctx.accountId, tableId: w.workOrders.id, fieldId: photo, uploadedBy: w.ctx.userId, recordId: a.id, name });
  }
  const body: ReportBody = list({ columns: [w.f.title, w.f.due, w.f.cost, w.f.done, notes, photo], sort: [{ fieldId: w.f.due, dir: 'asc' }],
    groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Work orders: all/every "one"?', ...body });
  return { w, notes, photo, report };
}
const opts = (w: Workshop) => ({ dir: w.h.exportDir, now: () => NOW });

test('a list as a CSV file: every record on a line of its own in the report\'s order, no group or total lines, the name made from the report and the account\'s day', async () => {
  const { w, report } = await exporting();
  // 2026-12-08 at 20:30 UTC is already the 9th in Auckland.
  await w.h.pool.query(`update core.accounts set time_zone = 'Pacific/Auckland' where id = $1`, [w.ctx.accountId]);
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w));
  expect([file.name, file.contentType]).toEqual(['Work orders all every one 2026-12-09.csv', 'text/csv; charset=utf-8']);
  const bytes = await readFile(file.path);
  expect(file.size).toBe(bytes.length);
  expect(bytes.toString('utf8')).toBe(
    '﻿Equipment,Title,Due,Cost,Done,Notes,Ticket photo\r\n'
    + 'JD 8245R,"Belt, ""front""",2026-12-01,1250.5,Yes,"\'=HYPERLINK(""http://evil.example"",""Click"")",ticket 1.jpg; =cmd.pdf\r\n'
    + "Kubota M7,Filter,2026-12-02,'999999999999999.999999,No, =1+1,\r\n"
    + ",'-1,,,No,\"two\nlines\",\r\n");
  await file.remove();
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('the same list as an .xlsx file: the same cells, numbers as numbers, days as dates, and text that looks like a formula as text', async () => {
  const { w, report } = await exporting();
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'xlsx', opts(w));
  expect([file.name, file.contentType]).toEqual(['Work orders all every one 2026-12-08.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
  const xml = strFromU8(unzipSync(new Uint8Array(await readFile(file.path)))['xl/worksheets/sheet1.xml']!);
  const cell = (ref: string) => new RegExp(`<c r="${ref}"[^>]*>.*?</c>`, 's').exec(xml)?.[0] ?? null;
  const shown = (ref: string) => /<t xml:space="preserve">(.*?)<\/t>/s.exec(cell(ref) ?? '')?.[1] ?? null;
  expect(['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1'].map(shown)).toEqual(['Equipment', 'Title', 'Due', 'Cost', 'Done', 'Notes', 'Ticket photo']);
  expect([shown('A2'), shown('B2'), cell('C2'), cell('D2'), shown('E2'), shown('F2'), shown('G2')]).toEqual([
    'JD 8245R', 'Belt, "front"', '<c r="C2" s="2"><v>46357</v></c>', '<c r="D2"><v>1250.5</v></c>', 'Yes', '=HYPERLINK("http://evil.example","Click")', 'ticket 1.jpg; =cmd.pdf']);
  expect([shown('D3'), shown('F3'), cell('A4'), shown('B4'), cell('C4'), shown('F4')]).toEqual(['999999999999999.999999', ' =1+1', null, '-1', null, 'two\nlines']);
  expect([(xml.match(/<row /g) ?? []).length, /<f[ >]/.test(xml)]).toEqual([4, false]);
  await file.remove();
});

test('a summary as a file is its table without the grand total; one cut off at 1,000 groups is refused, and nothing is left behind', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id, due: '2026-12-01', cost: '0.1' });
  await w.order({ title: 'b', machine: w.m.jd.id, due: '2026-12-01', cost: '0.2' });
  await w.order({ title: 'c', due: '2026-11-30', cost: '5' });
  const parts = summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }, { fieldId: w.f.due, bucket: 'day', dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }], chart: { type: 'line', value: 1 } });
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Cost by machine', ...parts });
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w));
  expect((await readFile(file.path)).toString('utf8')).toBe(
    '﻿Equipment,Due,Count,Sum of Cost,Average of Cost\r\nJD 8245R,2026-12-01,2,0.3,0.15\r\n,2026-11-30,1,5,5\r\n');
  await file.remove();

  await plant(w, 1001, (i) => ({ machine: null, status: null, due: null, cost: `${i}` }));
  const wide = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'By title', ...summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }] }) });
  await expect(exportReport(w.h.pool, w.store, w.ctx, wide.id, 'xlsx', opts(w))).rejects.toMatchObject({ code: 'invalid',
    message: "This summary has more than 1,000 groups, so it can't be exported whole. Narrow its filter and try again." });
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('a second-level text group has one name for the whole report, the spelling most of its records use, under every first-level group and in the file', async () => {
  const w = await buildWorkshop(makeHarness);
  // Each machine's own records would name the crop three ways: =CORN, =corn and =Corn.
  for (const [title, machine, cost] of [['=CORN ', w.m.jd.id, '1'], ['=corn', w.m.kubota.id, '2'], ['=Corn', w.m.case.id, '4'], ['=Corn', w.m.case.id, '8']] as const) {
    await w.order({ title, machine, cost });
  }
  const parts = summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }, { fieldId: w.f.title, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const sent = vi.spyOn(w.h.pool, 'query');
  let result;
  try {
    result = await w.store.summarise(w.ctx, w.workOrders, parts);
    // Still one statement.
    expect(sent.mock.calls.filter(([sql]) => String(sql).includes(qualified(w.ctx.accountId, w.workOrders.id)))).toHaveLength(1);
  } finally {
    sent.mockRestore();
  }
  expect(result.groups.map((g) => [g.label, g.groups!.map((s) => [s.label, s.value, s.count, s.values[0]])])).toEqual([
    ['Case 340', [['=Corn', '=corn', 2, '12']]], ['JD 8245R', [['=Corn', '=corn', 1, '1']]], ['Kubota M7', [['=Corn', '=corn', 1, '2']]]]);
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Cost by machine and crop', ...parts });
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w));
  expect((await readFile(file.path)).toString('utf8')).toBe(
    "﻿Equipment,Title,Count,Sum of Cost\r\nCase 340,'=Corn,2,12\r\nJD 8245R,'=Corn,1,1\r\nKubota M7,'=Corn,1,2\r\n");
  await file.remove();
});

test('a file that cannot be written answers busy in plain words and is logged; a report that is gone is not found; neither leaves anything behind', async () => {
  const { w, report } = await exporting();
  const lines: unknown[][] = [];
  const store = new RecordStore(w.h.pool, authorize, { log: { warn: (...args) => { lines.push(args); } }, now: () => NOW });
  // The export folder's place is taken by a file, so no folder can be made in it.
  await mkdir(w.h.exportDir, { recursive: true });
  const blocked = join(w.h.exportDir, 'not-a-folder');
  await writeFile(blocked, 'x');
  await expect(exportReport(w.h.pool, store, w.ctx, report.id, 'csv', { dir: blocked })).rejects.toMatchObject({ code: 'busy', message: "The file couldn't be made right now. Try again later." });
  expect(lines).toEqual([[{ pgCode: '', pgMessage: expect.stringMatching(/^E[A-Z]+$/) }, 'reports export answered busy']]);
  await expect(exportReport(w.h.pool, store, w.ctx, '00000000-0000-4000-8000-000000000000', 'csv', opts(w))).rejects.toMatchObject({ code: 'not_found' });
  expect(await readdir(w.h.exportDir)).toEqual(['not-a-folder']);
});

test('a file\'s name is the report\'s name made safe for a file system, the day and the format; folders left by a server that stopped are cleared', async () => {
  expect(exportFileName('Loads this month', '2026-12-08', 'xlsx')).toBe('Loads this month 2026-12-08.xlsx');
  expect(exportFileName('a/b\\c:d*e?f"g<h>i|j', '2026-12-08', 'csv')).toBe('a b c d e f g h i j 2026-12-08.csv');
  expect(exportFileName('  ..hidden‮\u0007  ', '2026-12-08', 'csv')).toBe('hidden 2026-12-08.csv');
  expect([exportFileName('///', '2026-12-08', 'csv'), exportFileName('...', '2026-12-08', 'csv')]).toEqual(['Report 2026-12-08.csv', 'Report 2026-12-08.csv']);
  expect(exportFileName('Café ✓ 東京', '2026-12-08', 'csv')).toBe('Café ✓ 東京 2026-12-08.csv');

  // A folder left more than an hour ago is cleared; one made just now may be another server's file in the making, and
  // stays; nothing else is touched, however old.
  const h = await makeHarness();
  await mkdir(join(h.exportDir, 'shortline-export-abc123'), { recursive: true });
  await writeFile(join(h.exportDir, 'shortline-export-abc123', 'report.csv'), 'x');
  await mkdir(join(h.exportDir, 'shortline-export-live'));
  await mkdir(join(h.exportDir, 'something-else'));
  const longAgo = new Date(Date.now() - STALE_EXPORT_MS - 60_000);
  for (const name of ['shortline-export-abc123', 'something-else']) await utimes(join(h.exportDir, name), longAgo, longAgo);
  await clearExports(h.exportDir);
  expect((await readdir(h.exportDir)).sort()).toEqual(['shortline-export-live', 'something-else']);
  // Seen from more than an hour later, the live one is left over too.
  await clearExports(h.exportDir, { now: () => new Date(Date.now() + STALE_EXPORT_MS + 60_000) });
  expect(await readdir(h.exportDir)).toEqual(['something-else']);
  await expect(clearExports(join(h.exportDir, 'does-not-exist'))).resolves.toBeUndefined();
});

test('a folder a start-up cannot clear is told of and passed over: the others are cleared and the start goes on', async () => {
  const h = await makeHarness();
  const longAgo = new Date(Date.now() - STALE_EXPORT_MS - 60_000);
  for (const name of ['shortline-export-stuck', 'shortline-export-old']) {
    await mkdir(join(h.exportDir, name), { recursive: true });
    await utimes(join(h.exportDir, name), longAgo, longAgo);
  }
  const original = fs.rm;
  const rm = vi.spyOn(fs, 'rm').mockImplementation(((path: string, options?: object) => (String(path).endsWith('stuck')
    ? Promise.reject(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
    : original(path, options))) as typeof fs.rm);
  const told: [string, string][] = [];
  try {
    await expect(clearExports(h.exportDir, { log: (code, name) => { told.push([code, name]); } })).resolves.toBeUndefined();
  } finally {
    rm.mockRestore();
  }
  expect(told).toEqual([['EPERM', 'shortline-export-stuck']]);
  expect(await readdir(h.exportDir)).toEqual(['shortline-export-stuck']);
});

test('a link left with a folder\'s name is judged by itself and removed, whether or not what it points to is there', async () => {
  const h = await makeHarness();
  const longAgo = new Date(Date.now() - STALE_EXPORT_MS - 60_000);
  await mkdir(h.exportDir, { recursive: true });
  await symlink(join(h.exportDir, 'gone-long-ago'), join(h.exportDir, 'shortline-export-dangling'));
  await lutimes(join(h.exportDir, 'shortline-export-dangling'), longAgo, longAgo);
  const told: [string, string][] = [];
  await clearExports(h.exportDir, { log: (code, name) => { told.push([code, name]); } });
  expect([told, await readdir(h.exportDir)]).toEqual([[], []]);
});

test('a log that throws cannot stop the clearing: every other folder is cleared and it still resolves', async () => {
  const h = await makeHarness();
  const longAgo = new Date(Date.now() - STALE_EXPORT_MS - 60_000);
  for (const name of ['shortline-export-stuck', 'shortline-export-old']) {
    await mkdir(join(h.exportDir, name), { recursive: true });
    await utimes(join(h.exportDir, name), longAgo, longAgo);
  }
  const original = fs.rm;
  const rm = vi.spyOn(fs, 'rm').mockImplementation(((path: string, options?: object) => (String(path).endsWith('stuck')
    ? Promise.reject(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
    : original(path, options))) as typeof fs.rm);
  try {
    await expect(clearExports(h.exportDir, { log: () => { throw new Error('the log is gone'); } })).resolves.toBeUndefined();
    await expect(clearExports(join(h.exportDir, 'shortline-export-stuck', 'not-a-dir', 'x'), { log: () => { throw new Error('the log is gone'); } })).resolves.toBeUndefined();
  } finally {
    rm.mockRestore();
  }
  expect(await readdir(h.exportDir)).toEqual(['shortline-export-stuck']);
});

test('an export whose request is abandoned after its first batch asks for no other: its read is rolled back, its connection given back and its folder removed', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 1200, () => ({ machine: null, status: 'Open', due: null, cost: '1' }));
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Every order', ...list({ columns: [w.f.title, w.f.cost] }) });
  const abandon = new AbortController();
  const batch = (sql: string) => sql.includes('= any(');
  const watch = watchConnections(w, async (sql) => {
    if (batch(sql)) abandon.abort();
  });
  try {
    await expect(exportReport(w.h.pool, w.store, w.ctx, report.id, 'xlsx', { ...opts(w), signal: abandon.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect([watch.sent.filter(batch).length, watch.sent.at(-1)]).toEqual([1, 'rollback']);
  } finally {
    watch.restore();
  }
  expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('a summary whose request is abandoned while it runs writes nothing and leaves no folder', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Open' });
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'By status', ...summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }] }) });
  const abandon = new AbortController();
  const summarise = w.store.summarise.bind(w.store);
  const run = vi.spyOn(w.store, 'summarise').mockImplementation(async (...args) => {
    const result = await summarise(...args);
    abandon.abort();
    return result;
  });
  try {
    await expect(exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', { ...opts(w), signal: abandon.signal })).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    run.mockRestore();
  }
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('text a spreadsheet would run is guarded from every source: a linked record\'s name, a choice, a file\'s name, a text formula, a field\'s name and a group\'s name', async () => {
  const w = await buildWorkshop(makeHarness);
  const grade = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: '+Grade', type: 'choice', options: ['+1', 'B'] })).id;
  const photo = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Ticket photo', type: 'attachment' })).id;
  const said = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Said', type: 'formula', config: { expression: '"-y"' } })).id;
  await w.reload();
  const x = await w.store.create(w.ctx, w.equipment, { [w.f.name]: '=X' });
  const first = await w.store.create(w.ctx, w.workOrders, { [w.f.title]: 'Belt', [w.f.machine]: x.id, [grade]: '+1' });
  await storedFile(w.h, { accountId: w.ctx.accountId, tableId: w.workOrders.id, fieldId: photo, uploadedBy: w.ctx.userId, recordId: first.id,
    name: '@x.pdf', contentType: 'application/pdf' });
  await w.order({ title: '=Z' });
  const listed = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Guarded', ...list({ columns: [w.f.machine, grade, photo, said, w.f.title] }) });
  const grouped = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'By title', ...summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }] }) });

  const csv = async (id: string) => {
    const file = await exportReport(w.h.pool, w.store, w.ctx, id, 'csv', opts(w));
    try { return (await readFile(file.path)).toString('utf8').split('\r\n'); } finally { await file.remove(); }
  };
  const sheet = async (id: string) => {
    const file = await exportReport(w.h.pool, w.store, w.ctx, id, 'xlsx', opts(w));
    try { return strFromU8(unzipSync(new Uint8Array(await readFile(file.path)))['xl/worksheets/sheet1.xml']!); } finally { await file.remove(); }
  };
  const inline = (ref: string, v: string, s = '') => `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${v}</t></is></c>`;

  expect((await csv(listed.id)).slice(0, 2)).toEqual(["\uFEFFEquipment,'+Grade,Ticket photo,Said,Title", "'=X,'+1,'@x.pdf,'-y,Belt"]);
  const listXml = await sheet(listed.id);
  for (const cell of [inline('B1', '+Grade', ' s="1"'), inline('A2', '=X'), inline('B2', '+1'), inline('C2', '@x.pdf'), inline('D2', '-y')]) expect(listXml).toContain(cell);
  expect(await csv(grouped.id)).toContain("'=Z,1");
  const groupXml = await sheet(grouped.id);
  expect(groupXml).toMatch(new RegExp(`<row r="\\d"><c r="A\\d" t="inlineStr"><is><t xml:space="preserve">=Z</t></is></c><c r="B\\d"><v>1</v></c></row>`));
  expect([/<f[ >]/.test(listXml), /<f[ >]/.test(groupXml)]).toEqual([false, false]);
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('two exports of one report at once are two files in two folders, and nothing is left once both are removed', async () => {
  const { w, report } = await exporting();
  const [a, b] = await Promise.all([
    exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w)),
    exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w)),
  ]);
  expect(a.path).not.toBe(b.path);
  expect((await readFile(a.path)).equals(await readFile(b.path))).toBe(true);
  expect((await readdir(w.h.exportDir)).length).toBe(2);
  await Promise.all([a.remove(), b.remove()]);
  expect(await readdir(w.h.exportDir)).toEqual([]);
});
