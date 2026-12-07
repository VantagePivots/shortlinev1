import type { MockInstance } from 'vitest';
import { authorize } from '../src/access/authorize.js';
import type { PoolClient } from '../src/db.js';
import { RecordStore, type ReportRecords, type StoreLog } from '../src/records/store.js';
import { addField, updateField } from '../src/schema/service.js';
import { listLines, type ExportCell, type ExportRecord } from '../src/export/rows.js';
import { storedFile } from './files.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide } from './shop.js';
import { NOW, buildWorkshop, list, plant, summary, watchConnections, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const col = (id: string) => quoteIdent(columnName(id));

/** Everything an async iterable gives, in order. */
async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** Every record of a list as the store gives them for a file, read to the end. */
async function all(w: Workshop, body: Parameters<RecordStore['reportRecords']>[2], store = w.store) {
  return store.reportRecords(w.ctx, w.workOrders, body, async (records) => {
    const batches: ExportRecord[][] = [];
    for await (const batch of records.batches()) batches.push(batch);
    return { fields: records.fields.map((f) => f.name), kinds: records.kinds, total: records.total, batches };
  });
}

test('every record of a list, in the report\'s order, 500 at a time; the grouped field first when it is not shown; numbers as their exact text', async () => {
  const w = await buildWorkshop(makeHarness);
  const machines = [w.m.kubota.id, w.m.jd.id, null];
  await plant(w, 1234, (i) => ({ machine: machines[i % 3]!, status: 'Open', due: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, cost: `${i}.5` }));
  const big = await w.order({ title: 'Big', machine: w.m.jd.id, due: '2026-12-01', cost: '999999999999999.999999' });
  const exact = await w.order({ title: 'Exact', machine: w.m.jd.id, due: '2026-12-01', cost: '123456789012.345678' });
  const body = list({ columns: [w.f.title, w.f.cost, w.f.doubled, w.f.machineMake, w.f.due, w.f.done], sort: [{ fieldId: w.f.due, dir: 'desc' }],
    groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } });
  const got = await all(w, body);
  expect([got.fields, got.kinds, got.total, got.batches.map((b) => b.length)])
    .toEqual([['Equipment', 'Title', 'Cost', 'Doubled', 'Make', 'Due', 'Done'], ['link', 'text', 'number', 'number', 'text', 'date', 'checkbox'], 1236, [500, 500, 236]]);
  // The same order the report's pages have: machine by name with none last, then Due descending, then record id.
  const records = got.batches.flat();
  const paged: string[] = [];
  for (let page = 1; page <= 13; page++) paged.push(...(await w.store.reportPage(w.ctx, w.workOrders, body, page)).records.map((r) => r.id));
  expect(records.map((r) => r.id)).toEqual(paged);
  expect(new Set(paged).size).toBe(1236);
  // That order is the report's own, and not only what the pages share with the file: by machine name with none last,
  // then Due descending, then record id.
  const rank: Record<string, number> = { 'JD 8245R': 0, 'Kubota M7': 1 };
  const key = (r: ExportRecord) => [rank[(r.values[w.f.machine] as { label: string } | null)?.label ?? ''] ?? 2, r.values[w.f.due] as string, Number(r.id)] as const;
  const ordered = [...records].sort((a, b) => {
    const [ga, da, ia] = key(a);
    const [gb, db, ib] = key(b);
    return ga - gb || (da < db ? 1 : da > db ? -1 : 0) || ia - ib;
  });
  expect(records.map((r) => r.id)).toEqual(ordered.map((r) => r.id));
  // Values as the database holds them: a number is text with every digit, a link has its record's name, a date is a day.
  const values = (id: string) => records.find((r) => r.id === id)!.values;
  expect(values(big.id)).toMatchObject({ [w.f.title]: 'Big', [w.f.cost]: '999999999999999.999999',
    [w.f.machine]: { id: w.m.jd.id, label: 'JD 8245R' }, [w.f.machineMake]: 'Deere', [w.f.due]: '2026-12-01', [w.f.done]: false });
  expect([values(exact.id)[w.f.cost], values(exact.id)[w.f.doubled]]).toEqual(['123456789012.345678', '246913578024.691356']);
  // A list that shows its grouped field keeps it where it is shown, and an ungrouped list has only its fields.
  expect((await all(w, { ...body, columns: [w.f.title, w.f.machine] })).fields).toEqual(['Title', 'Equipment']);
  expect((await all(w, { ...body, groupBy: null, columns: [w.f.title] })).fields).toEqual(['Title']);
});

test('every kind of field as the database holds it, and as the cells of a file: numbers to the last digit, a choice no longer offered, files by name', async () => {
  const w = await buildWorkshop(makeHarness);
  const hours = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Hours', type: 'number' })).id;
  const spent = (await addField(w.h.pool, w.ctx, w.equipment.id, { name: 'Spent', type: 'rollup',
    config: { childTableId: w.workOrders.id, linkFieldId: w.f.machine, fn: 'sum', targetFieldId: w.f.cost } })).id;
  const machineHours = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Machine hours', type: 'lookup',
    config: { linkFieldId: w.f.machine, targetFieldId: hours } })).id;
  const photos = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photos', type: 'attachment' })).id;
  await w.reload();
  await w.store.update(w.ctx, w.equipment, w.m.jd.id, 1, { [hours]: '1250.5' });
  const a = await w.order({ title: 'A', machine: w.m.jd.id, status: 'Waiting', due: '2026-12-01', cost: '123456789012345.123456', done: true });
  await w.order({ title: 'B', machine: w.m.kubota.id, status: 'Open', cost: '-0.000001', done: false });
  await w.order({ title: 'C', cost: '0' });
  for (const name of ['ticket 1.jpg', '=cmd.pdf']) {
    await storedFile(w.h, { accountId: w.ctx.accountId, tableId: w.workOrders.id, fieldId: photos, uploadedBy: w.ctx.userId, recordId: a.id, name });
  }
  // Waiting is no longer offered; A still holds it.
  await updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Done'] });
  await w.reload();

  const columns = [w.f.title, w.f.cost, w.f.doubled, w.f.machine, w.f.machineMake, machineHours, w.f.status, w.f.due, w.f.done, photos];
  const cells = await w.store.reportRecords(w.ctx, w.workOrders, list({ columns, sort: [{ fieldId: w.f.title, dir: 'asc' }] }), async (records) => {
    const values = (await collect(records.batches())).flat().map((r) => columns.map((id) => r.values[id]));
    const lines = listLines(records);
    return { values, kinds: records.kinds, header: lines.header, rows: await collect(lines.rows) };
  });
  const files = (...names: string[]) => names.map((name) => expect.objectContaining({ name }));
  expect(cells.values).toEqual([
    ['A', '123456789012345.123456', '246913578024690.246912', { id: w.m.jd.id, label: 'JD 8245R' }, 'Deere', '1250.500000', 'Waiting', '2026-12-01', true,
      files('ticket 1.jpg', '=cmd.pdf')],
    ['B', '-0.000001', '-0.000002', { id: w.m.kubota.id, label: 'Kubota M7' }, 'Kubota', null, 'Open', null, false, []],
    ['C', '0.000000', '0.000000', null, null, null, null, null, false, []],
  ]);
  const text = (v: string): ExportCell => ({ t: 'text', v });
  const number = (v: string): ExportCell => ({ t: 'number', v });
  const digits = (v: string): ExportCell => ({ t: 'digits', v });
  const EMPTY: ExportCell = { t: 'empty' };
  expect([cells.kinds, cells.header]).toEqual([['text', 'number', 'number', 'link', 'text', 'number', 'choice', 'date', 'checkbox', 'attachment'],
    ['Title', 'Cost', 'Doubled', 'Equipment', 'Make', 'Machine hours', 'Status', 'Due', 'Done', 'Photos']]);
  expect(cells.rows).toEqual([
    [text('A'), digits('123456789012345.123456'), digits('246913578024690.246912'), text('JD 8245R'), text('Deere'), number('1250.5'), text('Waiting'),
      { t: 'date', v: '2026-12-01' }, text('Yes'), text('ticket 1.jpg; =cmd.pdf')],
    [text('B'), number('-0.000001'), number('-0.000002'), text('Kubota M7'), text('Kubota'), EMPTY, text('Open'), EMPTY, text('No'), EMPTY],
    [text('C'), number('0'), number('0'), EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, text('No'), EMPTY],
  ]);

  // A rollup is the decimal text of its total too, and a sum of nothing is 0.
  const equipment = await w.store.reportRecords(w.ctx, w.equipment, list({ columns: [w.f.name, hours, spent], sort: [{ fieldId: w.f.name, dir: 'asc' }] }),
    async (records) => (await collect(records.batches())).flat().map((r) => [r.values[w.f.name], r.values[hours], r.values[spent]]));
  expect(equipment).toEqual([['Case 340', null, '0'], ['JD 8245R', '1250.500000', '123456789012345.123456'], ['Kubota M7', null, '-0.000001']]);
});

test('a file is of one instant: records changed, deleted or added while it is read are as they were when it began', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 1200, (i) => ({ machine: null, status: 'Open', due: null, cost: `${i}` }));
  const t = qualified(w.ctx.accountId, w.workOrders.id);
  const body = list({ columns: [w.f.title, w.f.cost] });
  const seen = await w.store.reportRecords(w.ctx, w.workOrders, body, async (records) => {
    const out: ExportRecord[] = [];
    let first = true;
    for await (const batch of records.batches()) {
      out.push(...batch);
      if (!first) continue;
      first = false;
      // After the first 500 are read, on other connections: record 600 changes, 700 is deleted, a new one is added.
      await w.h.pool.query(`update ${t} set ${col(w.f.title)} = 'Changed' where id = 600`);
      await w.h.pool.query(`delete from ${t} where id = 700`);
      await w.order({ title: 'Added', cost: '1' });
    }
    return { total: records.total, out };
  });
  expect([seen.total, seen.out.length, seen.out[599]!.values[w.f.title], seen.out[699]!.id, seen.out.some((r) => r.values[w.f.title] === 'Added')])
    .toEqual([1200, 1200, 'WO 600', '700', false]);
  // The next file has them as they are now.
  const after = await all(w, body);
  expect([after.total, after.batches.flat()[599]!.values[w.f.title]]).toEqual([1200, 'Changed']);
});

test('a file holds what the reader may see: the record filter chooses its records, and a hidden field is not in it', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Mine', status: 'Open', cost: '1' });
  await w.order({ title: 'Theirs', status: 'Done', cost: '2' });
  const limited = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: {
    ...hide([w.f.cost]), recordFilter: { sql: `${col(w.f.status)} = ?`, params: ['Open'] } } }), { now: () => NOW });
  const got = await all(w, list({ columns: [w.f.title, w.f.cost, w.f.status] }), limited);
  expect([got.fields, got.total, got.batches.flat().map((r) => r.values)]).toEqual([['Title', 'Status'], 1, [expect.objectContaining({ [w.f.title]: 'Mine' })]]);
  expect(Object.hasOwn(got.batches[0]![0]!.values, w.f.cost)).toBe(false);
});

test('50,000 records is the most one file holds: one more is refused before anything is read; a report that no longer fits, another app\'s table and a cut-off read answer as a run does', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 15_000 }));
  await plant(w, 50_001, () => ({ machine: null, status: 'Open', due: null, cost: '1' }));
  const body = list({ columns: [w.f.title] });
  const used = vi.fn(async (records: ReportRecords) => records.total);
  await expect(w.store.reportRecords(w.ctx, w.workOrders, body, used)).rejects.toMatchObject({ code: 'invalid',
    message: 'This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.' });
  expect(used).not.toHaveBeenCalled();
  await w.h.pool.query(`delete from ${qualified(w.ctx.accountId, w.workOrders.id)} where id = 1`);
  expect(await w.store.reportRecords(w.ctx, w.workOrders, body, used)).toBe(50_000);

  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '"x"' } });
  await w.reload();
  await expect(w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title], totals: [{ fieldId: w.f.doubled, fn: 'sum' }] }), used)).rejects.toMatchObject({
    code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'totals.0': 'Only a field that holds numbers can be totalled' } });
  const other = await buildWorkshop(async () => w.h);
  await expect(w.store.reportRecords(w.ctx, other.workOrders, list({ columns: [other.f.title] }), used)).rejects.toMatchObject({ code: 'not_found' });
  expect(used).toHaveBeenCalledTimes(1);
  // Every connection is given back, whatever happened: twelve more files on a pool of ten.
  for (let i = 0; i < 12; i++) {
    await w.store.reportRecords(w.ctx, w.workOrders, body, async () => { throw new Error('the writer failed'); }).catch((err: Error) => expect(err.message).toBe('the writer failed'));
  }
  expect([w.h.pool.waitingCount, w.h.pool.totalCount - w.h.pool.idleCount]).toEqual([0, 0]);
}, 120_000);

test('a read for a file cut off by the statement time limit answers busy in the report\'s words, and its connection is given back', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  await w.order({ title: 'a' });
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  const store = new RecordStore(w.h.pool, authorize, { log, now: () => NOW });
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(w.ctx.accountId, w.workOrders.id)} in access exclusive mode`);
    await expect(store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title] }), async (r) => r.total)).rejects.toMatchObject({
      code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(lines).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'reports answered busy']]);
  expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
});

test('a field dropped just before the records are chosen answers that someone is changing the app, before anything is written, and its connection is given back', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Open' });
  const t = qualified(w.ctx.accountId, w.workOrders.id);
  const used = vi.fn(async (records: ReportRecords) => records.total);
  // The file's statements go on a connection of their own; on that connection, the grouped field's column is dropped
  // from another one just before the transaction that chooses the records begins.
  const connect = w.h.pool.connect.bind(w.h.pool) as (...args: unknown[]) => Promise<PoolClient>;
  const clients: MockInstance[] = [];
  const spy = vi.spyOn(w.h.pool, 'connect').mockImplementation((async (...args: unknown[]) => {
    if (args.length > 0) return connect(...args);
    const client = await connect();
    const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
    clients.push(vi.spyOn(client, 'query').mockImplementation((async (...a: unknown[]) => {
      if (String(a[0]).includes('repeatable read')) await w.h.pool.query(`alter table ${t} drop column ${col(w.f.status)}`);
      return query(...a);
    }) as never));
    return client;
  }) as never);
  try {
    await expect(w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy: { fieldId: w.f.status, bucket: null, dir: 'asc' } }), used))
      .rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  } finally {
    spy.mockRestore();
    for (const c of clients) c.mockRestore();
  }
  expect([used.mock.calls.length, clients.length]).toEqual([0, 1]);
  expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
});

const ENDED = 'The records of a report were asked for after its read had ended';

describe('the records of a file are read while its read is open, and never after', () => {
  test('batches asked for after use has returned are refused and nothing is sent', async () => {
    const w = await buildWorkshop(makeHarness);
    await plant(w, 600, () => ({ machine: null, status: 'Open', due: null, cost: '1' }));
    const body = list({ columns: [w.f.title] });
    const watch = watchConnections(w);
    try {
      // The iterator returned unread, and the records themselves.
      const { records, unread } = await w.store.reportRecords(w.ctx, w.workOrders, body, async (r) => ({ records: r, unread: r.batches() }));
      const sentBefore = watch.sent.length;
      expect(watch.sent.at(-1)).toBe('commit');
      await expect(unread.next()).rejects.toThrow(ENDED);
      expect(() => records.batches()).toThrow(ENDED);
      // One batch read, then the iterator returned.
      const started = await w.store.reportRecords(w.ctx, w.workOrders, body, async (r) => {
        const it = r.batches();
        expect(((await it.next()).value as ExportRecord[]).length).toBe(500);
        return it;
      });
      const sentAfter = watch.sent.length;
      expect(watch.sent.at(-1)).toBe('commit');
      await expect(started.next()).rejects.toThrow(ENDED);
      expect([sentBefore < sentAfter, watch.sent.length]).toEqual([true, sentAfter]);
    } finally {
      watch.restore();
    }
    expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
  });

  test('batches asked for after use has thrown are refused and nothing is sent', async () => {
    const w = await buildWorkshop(makeHarness);
    await plant(w, 600, () => ({ machine: null, status: 'Open', due: null, cost: '1' }));
    const watch = watchConnections(w);
    let kept: AsyncGenerator<ExportRecord[]> | null = null;
    try {
      await expect(w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title] }), async (r) => {
        kept = r.batches();
        await kept.next();
        throw new Error('the writer failed');
      })).rejects.toThrow('the writer failed');
      const sent = watch.sent.length;
      expect(watch.sent.at(-1)).toBe('rollback');
      await expect(kept!.next()).rejects.toThrow(ENDED);
      expect(watch.sent.length).toBe(sent);
    } finally {
      watch.restore();
    }
    expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
  });
});

describe('a batch being read as the read ends sends nothing after it', () => {
  test('a batch asked for and not waited for: its records\' statement is answered, then nothing more is sent, not even its files', async () => {
    const w = await buildWorkshop(makeHarness);
    const photo = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photo', type: 'attachment' })).id;
    await w.reload();
    await w.order({ title: 'a' });
    const watch = watchConnections(w);
    let pending: Promise<unknown> | null = null;
    try {
      await w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title, photo] }), async (r) => {
        pending = r.batches().next();
        // It settles while the commit is out, before this test looks at it.
        pending.catch(() => undefined);
      });
      await expect(pending).rejects.toThrow(ENDED);
      // The records' statement went out before the commit, and nothing after it.
      const commit = watch.sent.indexOf('commit');
      expect([watch.sent.filter((sql) => sql.includes('= any(')).length, commit, watch.sent.length]).toEqual([1, watch.sent.length - 1, commit + 1]);
    } finally {
      watch.restore();
    }
    expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
  });

  test('the read has ended before its commit is sent: batches asked for then are refused', async () => {
    const w = await buildWorkshop(makeHarness);
    await w.order({ title: 'a' });
    let held: ReportRecords | null = null;
    let atCommit = '';
    const watch = watchConnections(w, async (sql) => {
      if (sql !== 'commit') return;
      try {
        held!.batches();
        atCommit = 'given';
      } catch (err) {
        atCommit = (err as Error).message;
      }
    });
    try {
      await w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title] }), async (r) => {
        held = r;
      });
    } finally {
      watch.restore();
    }
    expect(atCommit).toBe(ENDED);
  });

  test('a read whose request is abandoned: the next batch asked for throws the signal\'s reason and nothing more is read', async () => {
    const w = await buildWorkshop(makeHarness);
    await plant(w, 1200, () => ({ machine: null, status: 'Open', due: null, cost: '1' }));
    const abandon = new AbortController();
    const watch = watchConnections(w);
    try {
      await expect(w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title] }), async (r) => {
        for await (const _ of r.batches()) abandon.abort();
      }, { signal: abandon.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect([watch.sent.filter((sql) => sql.includes('= any(')).length, watch.sent.at(-1)]).toEqual([1, 'rollback']);
    } finally {
      watch.restore();
    }
    expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
  });
});

test('a rollback that fails gives the connection back with its error, so the pool drops it, and the first error is the one answered', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a' });
  const body = list({ columns: [w.f.title] });
  const watch = watchConnections(w, async (sql) => {
    if (sql === 'rollback') throw new Error('Connection terminated unexpectedly');
  });
  try {
    await expect(w.store.reportRecords(w.ctx, w.workOrders, body, async () => { throw new Error('the writer failed'); })).rejects.toThrow('the writer failed');
    expect(watch.released).toEqual([new Error('Connection terminated unexpectedly')]);
  } finally {
    watch.restore();
  }
  // The pool let that connection go, and the next file reads as ever.
  expect([w.h.pool.waitingCount, w.h.pool.totalCount - w.h.pool.idleCount]).toEqual([0, 0]);
  expect(await w.store.reportRecords(w.ctx, w.workOrders, body, async (r) => r.total)).toBe(1);
});

test('a summary is not read for a file: it is refused under its kind before anything is read', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Open' });
  const used = vi.fn(async (records: ReportRecords) => records.total);
  const body = summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }] });
  await expect(w.store.reportRecords(w.ctx, w.workOrders, body as never, used)).rejects.toMatchObject({
    code: 'invalid', message: 'This report needs changing before it can run.', fields: { kind: 'Choose a list or a summary' } });
  expect(used).not.toHaveBeenCalled();
});

test('a linked table\'s field dropped after the records are chosen answers that someone is changing the app when a batch is read, and its connection is given back', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id });
  const equipment = qualified(w.ctx.accountId, w.equipment.id);
  const got = w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title, w.f.machineMake] }), async (r) => {
    // Chosen without reading Equipment; its Make goes before the first batch reads it.
    await w.h.pool.query(`alter table ${equipment} drop column ${col(w.f.make)}`);
    return collect(r.batches());
  });
  await expect(got).rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
});
