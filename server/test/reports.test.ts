import type { ReportInput } from '@tabulary/shared';
import pg from 'pg';
import { authorize } from '../src/access/authorize.js';
import type { Pool } from '../src/db.js';
import { RecordStore, type StoreLog } from '../src/records/store.js';
import {
  createReport, deleteReport, listAppReports, listReports, previewReport, readReport, reorderReports, runReport, tableIdOfReport, updateReport,
} from '../src/reports/service.js';
import type { AccessContext } from '../src/access/authorize.js';
import { addField, createTable, updateField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, checkBoundValues, list, summary, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
/** What the owner may do with a table, as the table sent with a report says. */
const FULL = { design: true, add: true, change: true, delete: true, export: true, readOnly: [], ruled: false };
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });

afterEach(() => {
  vi.restoreAllMocks();
});

const openOrders = (w: Workshop, name = 'Open work orders'): ReportInput => ({ name, ...list({
  filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'isNot', value: 'Done' }] },
  columns: [w.f.title, w.f.due, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'asc' }],
  groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }],
}) });

/**
 * Runs the calls while another connection holds the table's core.tables row, and lets them go only once `waiting` of
 * them are queued behind it, so they take the row one after another in an order the test does not choose.
 */
async function gated<T>(w: Workshop, tableId: string, waiting: number, calls: () => Promise<T>[]): Promise<PromiseSettledResult<T>[]> {
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select id from core.tables where id = $1 for update', [tableId]);
    const settled = Promise.allSettled(calls());
    await vi.waitFor(async () => {
      // Asked on a connection of its own: inside the holder's transaction the view would not change.
      const { rows } = await w.h.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      expect(rows[0]!.n).toBe(waiting);
    }, { timeout: 10_000, interval: 10 });
    await holder.query('commit');
    return await settled;
  } catch (err) {
    await holder.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    holder.release();
  }
}

const codes = (results: PromiseSettledResult<unknown>[]) =>
  results.filter((r) => r.status === 'rejected').map((r) => ((r as PromiseRejectedResult).reason as { code: string }).code);

test('a report is made, read with its table, listed, changed with its version, and deleted', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  const { name, ...body } = openOrders(w);
  expect(made).toEqual({ id: made.id, tableId: w.workOrders.id, version: 1, name, ...body });
  expect(await readReport(w.h.pool, w.store, w.ctx, made.id)).toEqual({ report: made, table: { ...w.workOrders, access: FULL, nameFieldId: w.f.title } });
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([
    { id: made.id, tableId: w.workOrders.id, name: 'Open work orders', kind: 'list', columns: [w.f.title, w.f.due, w.f.cost],
      uses: [w.f.status, w.f.due, w.f.machine, w.f.cost] }]);
  const overdue = { ...openOrders(w, 'Overdue work orders'), version: 1 };
  (overdue.filter.conditions).push({ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } });
  const changed = await updateReport(w.h.pool, w.store, w.ctx, made.id, overdue);
  expect([changed.version, changed.name, changed.filter.conditions.length]).toEqual([2, 'Overdue work orders', 2]);
  // A second save from version 1 is told, and changes nothing.
  await expect(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, 'Mine'), version: 1 }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else saved this report while you were changing it.' });
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.name).toBe('Overdue work orders');
  expect(await tableIdOfReport(w.h.pool, made.id)).toBe(w.workOrders.id);
  await deleteReport(w.h.pool, w.ctx, made.id);
  await expect(readReport(w.h.pool, w.store, w.ctx, made.id)).rejects.toMatchObject({ code: 'not_found' });
  expect([await tableIdOfReport(w.h.pool, made.id), await tableIdOfReport(w.h.pool, 'not-a-uuid')]).toEqual([null, null]);
});

test(`two saves of one report racing 20 times: one wins, the other is told and writes nothing`, async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  for (let i = 0; i < 20; i++) {
    const version = i + 1;
    const results = await gated(w, w.workOrders.id, 2, () => [
      updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, `A ${i}`), version }),
      updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, `B ${i}`), version }),
    ]);
    expect(codes(results)).toEqual(['conflict']);
    const winner = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ name: string }>).value.name;
    expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report).toMatchObject({ name: winner, version: version + 1 });
  }
});

test('a version that is not a whole number from 1 is a field message, and an update that fails its check changes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  for (const version of [undefined, 0, 1.5, '1', null]) {
    await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w), version }),
      { version: 'Someone else saved this report while you were changing it.' });
  }
  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, ''), columns: [], version: 1 }),
    { name: "Report name can't be blank", columns: 'Choose the fields to show' });
  const stored = await w.h.pool.query('select name, version, definition from core.reports where id = $1', [made.id]);
  const { name: _name, ...body } = openOrders(w);
  expect(stored.rows).toEqual([{ name: 'Open work orders', version: 1, definition: body }]);
});

test('a save from a version that is not the stored one is told so before anything about its body, and writes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  await updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, 'Second'), version: 1 });
  const stored = async () => (await w.h.pool.query('select name, version, definition, updated_at from core.reports where id = $1', [made.id])).rows;
  const before = await stored();
  const changed = { code: 'conflict', message: 'Someone else saved this report while you were changing it.' };
  await expect(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, 'Stale'), columns: [], version: 1 })).rejects.toMatchObject(changed);
  await expect(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, 'Stale'), version: 1 })).rejects.toMatchObject(changed);
  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, 'Current'), columns: [], version: 2 }),
    { columns: 'Choose the fields to show' });
  expect(await stored()).toEqual(before);
  expect(before[0]).toMatchObject({ name: 'Second', version: 2 });
});

test('names are 1 to 80 characters and unique within a table ignoring case; another table may reuse one', async () => {
  const w = await buildWorkshop(makeHarness);
  await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  await expect(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'open WORK orders')))
    .rejects.toMatchObject({ code: 'conflict', message: 'A report named "open WORK orders" already exists' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, '  ')), { name: "Report name can't be blank" });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'x'.repeat(81))), { name: 'Keep the name under 80 characters' });
  const other = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Open work orders', ...list({ columns: [w.f.name] }) });
  expect(other.tableId).toBe(w.equipment.id);
  // A rename onto another report's name is told too.
  const second = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'Second'));
  await expect(updateReport(w.h.pool, w.store, w.ctx, second.id, { ...openOrders(w, 'OPEN work orders'), version: 1 }))
    .rejects.toMatchObject({ code: 'conflict', message: 'A report named "OPEN work orders" already exists' });
});

test('every problem of a body comes back together, under its place; nothing is stored', async () => {
  const w = await buildWorkshop(makeHarness);
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: '', ...list({
    filter: { match: 'all', conditions: [{ fieldId: w.f.cost, op: 'gt', value: 'lots' }, { fieldId: w.f.name, op: 'empty', value: null }] },
    columns: [], sort: [{ fieldId: w.f.cost, dir: 'up' } as never] }) }), {
    name: "Report name can't be blank", 'filter.0': 'Enter a number', 'filter.1': 'Choose a field of this table',
    columns: 'Choose the fields to show', 'sort.0': 'Choose ascending or descending' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'x', kind: 'chart' }), { kind: 'Choose a list or a summary', filter: 'Choose whether all or any of the conditions must match' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, 'nothing'), { name: "Report name can't be blank", kind: 'Choose a list or a summary' });
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([]);
});

test('a name or text a report cannot store is refused in the report\'s own words', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const bad of ['a\ud800b', 'a\udc00', 'a\0b']) {
    await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, bad)), { name: "Report name contains a character that can't be used" });
    await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Text', ...list({
      filter: { match: 'all', conditions: [{ fieldId: w.f.title, op: 'contains', value: bad }] }, columns: [w.f.title] }) }),
    { 'filter.0': "The text contains a character that can't be used" });
  }
  // A whole pair is one character, and is kept.
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'Tractor 🚜'));
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.name).toBe('Tractor 🚜');
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toHaveLength(1);
});

test('a value the database cannot read in a report write is refused in reports\' words, logged as reports, and nothing is stored', async () => {
  const w = await buildWorkshop(makeHarness);
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  const store = new RecordStore(w.h.pool, authorize, { log });
  failFirst(/insert into core\.reports/, { code: '22P05', message: 'unsupported Unicode escape sequence' });
  await refused(createReport(w.h.pool, store, w.ctx, w.workOrders.id, openOrders(w)), { filter: "The text contains a character that can't be used" });
  expect(lines).toEqual([[{ pgCode: '22P05', pgMessage: 'unsupported Unicode escape sequence' }, 'reports answered invalid']]);
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([]);
});

test('everything a report holds is stored as checked and read back unchanged', async () => {
  const w = await buildWorkshop(makeHarness);
  const conditions = [
    { fieldId: w.f.title, op: 'contains', value: '  Ünïcode "quoted" \\ back\\slash 🚜  ' },
    { fieldId: w.f.title, op: 'startsWith', value: '100%_done' },
    { fieldId: w.f.cost, op: 'gt', value: '-123456789012345.123456' },
    { fieldId: w.f.cost, op: 'lte', value: '100.10' },
    { fieldId: w.f.cost, op: 'ne', value: '0.000001' },
    { fieldId: w.f.cost, op: 'eq', value: '007' },
    { fieldId: w.f.due, op: 'onOrAfter', value: { date: '2024-02-29' } },
    { fieldId: w.f.due, op: 'before', value: { period: 'lastDays', days: 366 } },
    { fieldId: w.f.due, op: 'after', value: { period: 'thisMonth' } },
    { fieldId: w.f.status, op: 'anyOf', value: ['Waiting', 'Open'] },
    { fieldId: w.f.status, op: 'is', value: 'Open' },
    { fieldId: w.f.done, op: 'notChecked', value: null },
    { fieldId: w.f.machine, op: 'is', value: { id: w.m.jd.id, label: null } },
    { fieldId: w.f.machine, op: 'notEmpty', value: null },
    { fieldId: w.f.doubled, op: 'gte', value: '2' },
    { fieldId: w.f.machineMake, op: 'is', value: 'Deere' },
  ];
  const input = { name: 'Everything', ...list({ filter: { match: 'any', conditions } as never, columns: [w.f.title, w.f.cost, w.f.doubled],
    sort: [{ fieldId: w.f.machineMake, dir: 'desc' }, { fieldId: w.f.cost, dir: 'asc' }], groupBy: { fieldId: w.f.due, bucket: 'quarter', dir: 'desc' },
    totals: [{ fieldId: w.f.cost, fn: 'avg' }, { fieldId: w.f.doubled, fn: 'max' }] }) };
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, input);
  const { name: _name, ...body } = input;
  const stored = { ...body, filter: { match: 'any', conditions: conditions.map((c, n) => (n === 0 ? { ...c, value: 'Ünïcode "quoted" \\ back\\slash 🚜' } : c)) } };
  const row = (await w.h.pool.query('select definition, definition::text as text from core.reports where id = $1', [made.id])).rows[0];
  expect(row.definition).toEqual(stored);
  expect(row.text).toContain('"-123456789012345.123456"');
  expect(row.text).toContain('"100.10"');
  expect(row.text).toContain('"007"');
  const read = (await readReport(w.h.pool, w.store, w.ctx, made.id)).report;
  expect(read).toEqual(made);
  expect(read.filter.conditions[12]!.value).toEqual({ id: w.m.jd.id, label: 'JD 8245R' });
  // A summary is kept the same way.
  const sums = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Sums', ...summary({
    groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }, { fieldId: w.f.due, bucket: 'month', dir: 'desc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }] }) });
  expect((await readReport(w.h.pool, w.store, w.ctx, sums.id)).report).toEqual(sums);
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toContainEqual(
    { id: sums.id, tableId: w.workOrders.id, name: 'Sums', kind: 'summary', columns: [], uses: [w.f.machine, w.f.due, w.f.cost] });
});

test('a link condition names its record by label when read; a record gone is refused on save and matches nothing when run', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.jd.id });
  const jdOnly = { name: 'JD', ...list({ filter: { match: 'all', conditions: [{ fieldId: w.f.machine, op: 'is', value: { id: w.m.case.id, label: 'anything' } }] }, columns: [w.f.title] }) };
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, jdOnly);
  expect(made.filter.conditions[0]!.value).toEqual({ id: w.m.case.id, label: 'Case 340' });
  expect((await w.h.pool.query('select definition from core.reports where id = $1', [made.id])).rows[0].definition.filter.conditions[0].value)
    .toEqual({ id: w.m.case.id, label: null });
  await w.store.delete(w.ctx, w.equipment, w.m.case.id);
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.filter.conditions[0]!.value).toEqual({ id: w.m.case.id, label: null });
  expect((await runReport(w.h.pool, w.store, w.ctx, made.id, 1))).toMatchObject({ kind: 'list', total: 0 });
  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...jdOnly, version: 1 }), { 'filter.0': 'That record no longer exists' });
  // A record gone comes back with every other problem of the body.
  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...jdOnly, name: '', version: 1 }),
    { name: "Report name can't be blank", 'filter.0': 'That record no longer exists' });
  await refused(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, jdOnly, 1), { 'filter.0': 'That record no longer exists' });
});

test('ten saves with link conditions at once on a pool of two connections all finish', async () => {
  const w = await buildWorkshop(makeHarness);
  // A pool keeps its password out of the options it shows, so it is given again here.
  const small: Pool = new pg.Pool({ ...(w.h.pool as unknown as { options: pg.PoolConfig }).options, password: decodeURIComponent(new URL(w.h.databaseUrl).password), max: 2 });
  checkBoundValues(small);
  try {
    const store = new RecordStore(small, authorize);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => createReport(small, store, w.ctx, w.workOrders.id, {
      name: `Machine ${i}`, ...list({ filter: { match: 'any', conditions: [
        { fieldId: w.f.machine, op: 'is', value: { id: w.m.jd.id, label: null } },
        { fieldId: w.f.machine, op: 'isNot', value: { id: w.m.kubota.id, label: null } }] }, columns: [w.f.title] }) })));
    expect(results.map((r) => r.filter.conditions.map((c) => (c.value as { label: string }).label))).toEqual(
      Array.from({ length: 10 }, () => ['JD 8245R', 'Kubota M7']));
  } finally {
    await small.end();
  }
});

test('a table holds up to 100 reports', async () => {
  const w = await buildWorkshop(makeHarness);
  const body = list({ columns: [w.f.title] });
  const values = Array.from({ length: 99 }, (_, i) => `('${crypto.randomUUID()}', $1, 'R${i}', 'list', $2::jsonb, ${i})`).join(', ');
  await w.h.pool.query(`insert into core.reports (id, table_id, name, kind, definition, position) values ${values}`, [w.workOrders.id, JSON.stringify(body)]);
  await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Hundredth', ...body });
  await expect(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'One more', ...body }))
    .rejects.toMatchObject({ code: 'invalid', message: 'A table can have up to 100 reports' });
});

test('two creates racing at 99 reports make 100, never 101: the table\'s row is held while counting', async () => {
  const w = await buildWorkshop(makeHarness);
  const body = list({ columns: [w.f.title] });
  const values = Array.from({ length: 99 }, (_, i) => `('${crypto.randomUUID()}', $1, 'R${i}', 'list', $2::jsonb, ${i})`).join(', ');
  await w.h.pool.query(`insert into core.reports (id, table_id, name, kind, definition, position) values ${values}`, [w.workOrders.id, JSON.stringify(body)]);
  const results = await gated(w, w.workOrders.id, 2, () => [
    createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'First', ...body }),
    createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Second', ...body }),
  ]);
  expect(codes(results)).toEqual(['invalid']);
  expect((await w.h.pool.query('select count(*)::int as n, max(position)::int as p from core.reports')).rows).toEqual([{ n: 100, p: 99 }]);
});

test("reports are listed by the table's order, which can be changed only to name each of them once; the app lists them table by table", async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'A'));
  const b = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'B'));
  const e = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [w.f.name] }) });
  expect((await reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids: [b.id, a.id] })).map((r) => r.name)).toEqual(['B', 'A']);
  for (const ids of [[b.id], [b.id, a.id, e.id], [a.id, a.id], 'x', [b.id, 7]]) {
    await refused(reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids }), { ids: "Give every one of this table's reports, each once" });
  }
  await refused(reorderReports(w.h.pool, w.ctx, w.workOrders.id, null), { ids: "Give every one of this table's reports, each once" });
  expect((await reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids: [b.id.toUpperCase(), a.id] })).map((r) => r.name)).toEqual(['B', 'A']);
  expect((await listReports(w.h.pool, w.ctx, w.workOrders.id)).map((r) => r.name)).toEqual(['B', 'A']);
  expect((await listAppReports(w.h.pool, w.ctx)).map((r) => [r.tableName, r.name])).toEqual([['Equipment', 'Machines'], ['Work Orders', 'B'], ['Work Orders', 'A']]);
  // A new report goes last.
  await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'C'));
  expect((await listReports(w.h.pool, w.ctx, w.workOrders.id)).map((r) => r.name)).toEqual(['B', 'A', 'C']);
});

test('a preview runs a body as it stands, checked as a save is but for its name, and stores nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.jd.id, status: 'Open', cost: '5' });
  const { name: _name, ...body } = openOrders(w);
  const r = await previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body, 1);
  expect(r).toMatchObject({ kind: 'list', total: 1, totals: [{ value: '5' }] });
  await refused(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...body, columns: [] }, 1), { columns: 'Choose the fields to show' });
  // A save refuses a choice no longer listed, and so does a preview.
  await refused(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id,
    { ...body, filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'is', value: 'Lost' }] } }, 1),
  { 'filter.0': "That choice is no longer one of this field's choices" });
  const sums = await previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id,
    summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] }), 1);
  expect(sums).toMatchObject({ kind: 'summary', groups: [{ label: 'JD 8245R', count: 1, values: ['5'] }], total: { count: 1, values: ['5'] } });
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([]);
});

test('a stored report that no longer fits its table is still read as stored, and a run says what to change', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.jd.id, status: 'Open', due: '2026-12-01' });
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Due soon', ...list({
    filter: { match: 'all', conditions: [{ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } }, { fieldId: w.f.machine, op: 'is', value: { id: w.m.jd.id, label: null } }] },
    columns: [w.f.title, w.f.due], sort: [{ fieldId: w.f.due, dir: 'asc' }] }) });
  expect(await runReport(w.h.pool, w.store, w.ctx, made.id, 1)).toMatchObject({ kind: 'list', total: 1 });
  // A definition naming a field that is gone, made by hand: the product can no longer produce one, since a field a
  // report depends on can't be deleted. Kept to prove a damaged definition is still read, and answered plainly.
  await w.h.pool.query(`alter table ${qualified(w.ctx.accountId, w.workOrders.id)} drop column ${quoteIdent(columnName(w.f.due))}`);
  await w.h.pool.query('delete from core.fields where id = $1', [w.f.due]);
  await w.reload();
  const { report, table } = await readReport(w.h.pool, w.store, w.ctx, made.id);
  expect(table).toEqual({ ...w.workOrders, access: FULL, nameFieldId: w.f.title });
  expect(report).toEqual(made);
  await expect(runReport(w.h.pool, w.store, w.ctx, made.id, 1)).rejects.toMatchObject({
    code: 'invalid', message: 'This report needs changing before it can run.',
    fields: { 'filter.0': 'Choose a field of this table', columns: 'A field shown is no longer in this table.', 'sort.0': "Records can't be sorted by this field" } });
  expect((await listReports(w.h.pool, w.ctx, w.workOrders.id))[0]!.uses).toEqual([w.f.due, w.f.machine]);
  // Saving it as it was is refused the same way, and leaves it as it was.
  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...made }), {
    'filter.0': 'Choose a field of this table', columns: 'A field shown is no longer in this table.', 'sort.0': "Records can't be sorted by this field" });
  expect((await w.h.pool.query('select version from core.reports where id = $1', [made.id])).rows).toEqual([{ version: 1 }]);
});

test('a saved report whose formula changes kind is listed, read as stored and says what to fix, and runs again once it is changed back', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Open', cost: '3' });
  await w.order({ title: 'b', status: 'Open', cost: '7' });
  const costs = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Doubled costs', ...list({
    columns: [w.f.title, w.f.doubled], sort: [{ fieldId: w.f.doubled, dir: 'desc' }], totals: [{ fieldId: w.f.doubled, fn: 'sum' }] }) });
  const per = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Doubled per status', ...summary({
    groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.doubled, fn: 'sum' }] }) });
  const listed = await listReports(w.h.pool, w.ctx, w.workOrders.id);
  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '"x" & [Cost]' } });
  // Both are still listed and read exactly as they were saved.
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual(listed);
  expect((await readReport(w.h.pool, w.store, w.ctx, costs.id)).report).toEqual(costs);
  expect((await readReport(w.h.pool, w.store, w.ctx, per.id)).report).toEqual(per);
  /** What running the report answers: its code, message and every problem, by place. */
  const answer = (id: string) => runReport(w.h.pool, w.store, w.ctx, id, 1).then(
    () => 'ran', (e: { code: string; message: string; fields?: Record<string, string> }) => ({ code: e.code, message: e.message, fields: e.fields }));
  const needsFixing = (fields: Record<string, string>) => ({ code: 'invalid', message: 'This report needs changing before it can run.', fields });
  // Text can still be sorted by, so the list's only problem is its total; the summary's is its value.
  expect(await answer(costs.id)).toEqual(needsFixing({ 'totals.0': 'Only a field that holds numbers can be totalled' }));
  expect(await answer(per.id)).toEqual(needsFixing({ 'values.0': 'Only a field that holds numbers can be totalled' }));
  // Changed back, both run again with the right numbers, and neither report was written to.
  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '[Cost] * 2' } });
  const ran = await runReport(w.h.pool, w.store, w.ctx, costs.id, 1);
  expect(ran.kind === 'list' && [ran.records.map((r) => r.values[w.f.title]), ran.totals.map((t) => t.value)]).toEqual([['b', 'a'], ['20']]);
  expect(await runReport(w.h.pool, w.store, w.ctx, per.id, 1)).toMatchObject({
    kind: 'summary', groups: [{ label: 'Open', count: 2, values: ['20'] }], total: { count: 2, values: ['20'] } });
  expect((await w.h.pool.query('select version from core.reports order by name')).rows).toEqual([{ version: 1 }, { version: 1 }]);
});

test('another app\'s table and report, of this account or another, are not found, whatever the call', async () => {
  const w = await buildWorkshop(makeHarness);
  const other = await buildWorkshop(async () => w.h);
  const theirs = await createReport(w.h.pool, other.store, other.ctx, other.workOrders.id, openOrders(other));
  // Another app of the same account.
  const yard = (await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } })).json().id as string;
  const sibling: AccessContext = { ...w.ctx, appId: yard };
  const loads = await createTable(w.h.pool, sibling, 'Loads');
  const ticket = (await addField(w.h.pool, sibling, loads.id, { name: 'Ticket', type: 'text' })).id;
  const yardInput = { name: 'Loads', ...list({ columns: [ticket] }) };
  const yardReport = await createReport(w.h.pool, w.store, sibling, loads.id, yardInput);
  const mine = (await createTable(w.h.pool, w.ctx, 'Mine')).id;
  const foreign = [
    { tableId: other.workOrders.id, reportId: theirs.id, input: openOrders(other) },
    { tableId: loads.id, reportId: yardReport.id, input: yardInput },
  ];
  for (const { tableId, reportId, input } of foreign) {
    const { name: _name, ...body } = input;
    for (const call of [
      () => readReport(w.h.pool, w.store, w.ctx, reportId), () => runReport(w.h.pool, w.store, w.ctx, reportId, 1),
      () => updateReport(w.h.pool, w.store, w.ctx, reportId, { ...input, version: 1 }), () => deleteReport(w.h.pool, w.ctx, reportId),
      () => listReports(w.h.pool, w.ctx, tableId), () => createReport(w.h.pool, w.store, w.ctx, tableId, input),
      () => previewReport(w.h.pool, w.store, w.ctx, tableId, body, 1), () => reorderReports(w.h.pool, w.ctx, tableId, { ids: [reportId] }),
    ]) await expect(call()).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  }
  for (const call of [
    () => readReport(w.h.pool, w.store, w.ctx, 'not-a-uuid'), () => readReport(w.h.pool, w.store, w.ctx, crypto.randomUUID()),
    () => updateReport(w.h.pool, w.store, w.ctx, 'not-a-uuid', { ...openOrders(w), version: 1 }), () => deleteReport(w.h.pool, w.ctx, crypto.randomUUID()),
    () => runReport(w.h.pool, w.store, w.ctx, 'not-a-uuid', 1), () => listReports(w.h.pool, w.ctx, 'not-a-uuid'),
    () => createReport(w.h.pool, w.store, w.ctx, crypto.randomUUID(), openOrders(w)), () => previewReport(w.h.pool, w.store, w.ctx, 'x', list({ columns: [w.f.title] }), 1),
    () => reorderReports(w.h.pool, w.ctx, crypto.randomUUID(), { ids: [] }),
  ]) await expect(call()).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  expect(await listAppReports(w.h.pool, w.ctx)).toEqual([]);
  expect((await readReport(w.h.pool, other.store, other.ctx, theirs.id)).report.name).toBe('Open work orders');
  expect((await listAppReports(w.h.pool, sibling)).map((r) => [r.tableName, r.name])).toEqual([['Loads', 'Loads']]);
  expect((await readReport(w.h.pool, w.store, sibling, yardReport.id)).report).toEqual(yardReport);
  // A filter cannot name a field of another table: it is not one of this table's.
  await refused(createReport(w.h.pool, w.store, w.ctx, mine, { name: 'Sneaky', ...list({
    filter: { match: 'all', conditions: [{ fieldId: other.f.title, op: 'notEmpty', value: null }] }, columns: [] }) }),
  { 'filter.0': 'Choose a field of this table', columns: 'Choose the fields to show' });
});

test('a cut-off statement answers busy in every report call, never a server error, and is logged as reports', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  const store = new RecordStore(w.h.pool, authorize, { log });
  const { name: _name, ...body } = openOrders(w);
  const CUT_OFF = { pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' };
  /** The store's words for a statement cut off, logged once as the reports'. */
  const TOO_SLOW = 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.';
  /** The design transaction's words for a statement cut off while it held its locks; it logs nothing. */
  const CHANGING = 'Someone else is changing this app. Try again.';
  const busy = async (p: Promise<unknown>, message: string) => {
    const before = lines.length;
    await expect(p).rejects.toMatchObject({ code: 'busy', message });
    expect(lines.slice(before)).toEqual(message === TOO_SLOW ? [[CUT_OFF, 'reports answered busy']] : []);
  };
  const holding = async (table: string, run: () => Promise<void>) => {
    const holder = await w.h.pool.connect();
    try {
      await holder.query('begin');
      await holder.query(`lock table core.${table} in access exclusive mode`);
      await run();
    } finally {
      await holder.query('rollback');
      holder.release();
    }
  };
  // Every statement on core.reports: outside a transaction each is mapped by the service; inside one, by the design transaction.
  await holding('reports', async () => {
    await busy(tableIdOfReport(w.h.pool, made.id, log), TOO_SLOW);
    await busy(listReports(w.h.pool, w.ctx, w.workOrders.id, log), TOO_SLOW);
    await busy(listAppReports(w.h.pool, w.ctx, log), TOO_SLOW);
    await busy(readReport(w.h.pool, store, w.ctx, made.id), TOO_SLOW);
    await busy(runReport(w.h.pool, store, w.ctx, made.id, 1), TOO_SLOW);
    await busy(updateReport(w.h.pool, store, w.ctx, made.id, { ...openOrders(w), version: 1 }), TOO_SLOW);
    await busy(deleteReport(w.h.pool, w.ctx, made.id, log), TOO_SLOW);
    await busy(createReport(w.h.pool, store, w.ctx, w.workOrders.id, openOrders(w, 'Another')), CHANGING);
    await busy(reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids: [made.id] }, log), CHANGING);
  });
  // The table reads every call starts from.
  await holding('tables', async () => {
    await busy(previewReport(w.h.pool, store, w.ctx, w.workOrders.id, body, 1), TOO_SLOW);
    await busy(createReport(w.h.pool, store, w.ctx, w.workOrders.id, openOrders(w, 'Another')), TOO_SLOW);
    await busy(listReports(w.h.pool, w.ctx, w.workOrders.id, log), TOO_SLOW);
  });
  expect(lines).toHaveLength(10);
  expect((await readReport(w.h.pool, store, w.ctx, made.id)).report).toEqual(made);
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toHaveLength(1);
});

/** Throws `error` from the first statement whose text matches, and lets every other statement through. */
function failFirst(match: RegExp, error: object) {
  const query = pg.Client.prototype.query;
  let thrown = false;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (!thrown && match.test(text)) {
      thrown = true;
      const err = Object.assign(new Error('planted'), error);
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        queueMicrotask(() => (callback as (e: Error) => void)(err));
        return undefined;
      }
      return Promise.reject(err);
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
}

test('a summary keeps its chart: stored as checked, read back, and run as the summary it is; a chart that does not fit is refused under chart', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Open', cost: '0.1' });
  await w.order({ title: 'b', status: 'Done', cost: '0.2' });
  const parts = summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }] });
  const byStatus = { name: 'Cost by status', ...parts };
  const stored = async (id: string) => (await w.h.pool.query<{ definition: Record<string, unknown> }>('select definition from core.reports where id = $1', [id])).rows[0]!.definition;

  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...byStatus, chart: { type: 'pie', value: 1, colour: 'red' } });
  expect(made).toEqual({ id: made.id, tableId: w.workOrders.id, version: 1, ...byStatus, chart: { type: 'pie', value: 1 } });
  expect((await stored(made.id)).chart).toEqual({ type: 'pie', value: 1 });
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report).toEqual(made);
  // A chart asks the database for nothing more: the run is the summary's own result.
  expect(await runReport(w.h.pool, w.store, w.ctx, made.id, 1)).toEqual(await w.store.summarise(w.ctx, w.workOrders, parts));

  // Saved again without a chart, nothing of it is left.
  const plain = await updateReport(w.h.pool, w.store, w.ctx, made.id, { ...byStatus, version: 1 });
  expect([Object.hasOwn(plain, 'chart'), Object.hasOwn(await stored(made.id), 'chart')]).toEqual([false, false]);

  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...byStatus, chart: { type: 'pie', value: 2 }, version: 2 }), { chart: 'A pie chart can show the count or a sum' });
  await refused(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...parts, chart: { type: 'bar', value: 3 } }, 1), { chart: 'Choose what the chart shows' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...byStatus, name: 'Other', chart: { type: 'area', value: 0 } }), { chart: 'Choose a bar, line or pie chart' });
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.version).toBe(2);

  // A stored chart that no longer fits (only a damaged definition can hold one) stops the run with its place, never a wrong drawing.
  await w.h.pool.query(`update core.reports set definition = jsonb_set(definition, '{chart}', '{"type":"pie","value":4}') where id = $1`, [made.id]);
  await expect(runReport(w.h.pool, w.store, w.ctx, made.id, 1)).rejects.toMatchObject({
    code: 'invalid', message: 'This report needs changing before it can run.', fields: { chart: 'Choose what the chart shows' } });
});
