import { reportFieldUses } from '@shortline/shared/reports';
import type { ReportBody } from '@shortline/shared';
import { createReport, deleteReport, listReports, readReport, reorderReports, updateReport } from '../src/reports/service.js';
import { addField, deleteField, deleteTable, getTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, summary, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

test('a field a report filters, sorts, groups or totals by cannot be deleted; the refusal names the reports', async () => {
  const w = await buildWorkshop(makeHarness);
  const make = (name: string, body: object) => createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name, ...body });
  await make('Overdue', list({ filter: { match: 'all', conditions: [{ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } }] }, columns: [w.f.title] }));
  await make('By status', list({ columns: [w.f.title], groupBy: { fieldId: w.f.status, bucket: null, dir: 'asc' } }));
  await make('Costs', list({ columns: [w.f.title, w.f.cost], sort: [{ fieldId: w.f.done, dir: 'asc' }], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  await make('Per machine', summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.doubled, fn: 'avg' }] }));
  const cases: [string, string][] = [
    [w.f.due, 'Reports depend on this field: Overdue'], [w.f.status, 'Reports depend on this field: By status'],
    [w.f.cost, 'Other fields depend on this field: Work Orders.Doubled'], [w.f.done, 'Reports depend on this field: Costs'],
    [w.f.machine, 'Other fields depend on this field: Work Orders.Make'], [w.f.doubled, 'Reports depend on this field: Per machine'],
  ];
  for (const [fieldId, message] of cases) await expect(deleteField(w.h.pool, w.ctx, fieldId)).rejects.toMatchObject({ code: 'conflict', message });
  expect((await getTable(w.h.pool, w.workOrders.id))!.fields).toHaveLength(w.workOrders.fields.length);
});

test('a field a list only shows is taken off the list when it is deleted, and the report\'s version moves on', async () => {
  const w = await buildWorkshop(makeHarness);
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  const photos = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photos', type: 'attachment' })).id;
  await w.reload();
  const shown = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Shown', ...list({ columns: [w.f.title, notes, photos] }) });
  const other = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Other', ...list({ columns: [w.f.title] }) });
  await deleteField(w.h.pool, w.ctx, notes);
  await deleteField(w.h.pool, w.ctx, photos);
  const after = (await readReport(w.h.pool, w.store, w.ctx, shown.id)).report;
  expect([after.kind === 'list' && after.columns, after.version]).toEqual([[w.f.title], 3]);
  expect((await readReport(w.h.pool, w.store, w.ctx, other.id)).report.version).toBe(1);
});

test('deleting a table deletes its reports', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Open', ...list({ columns: [w.f.title] }) });
  await deleteTable(w.h.pool, w.ctx, w.workOrders.id);
  expect((await w.h.pool.query('select 1 from core.reports where id = $1', [made.id])).rowCount).toBe(0);
  await expect(listReports(w.h.pool, w.ctx, w.workOrders.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('deleting a shown field racing report saves 20 times never deadlocks: each answers, or is told the report changed', async () => {
  const w = await buildWorkshop(makeHarness);
  const { updateReport } = await import('../src/reports/service.js');
  for (let i = 0; i < 20; i++) {
    const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Notes ${i}`, type: 'text' })).id;
    await w.reload();
    const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: `R ${i}`, ...list({ columns: [w.f.title, notes] }) });
    const results = await Promise.allSettled([
      deleteField(w.h.pool, w.ctx, notes),
      updateReport(w.h.pool, w.store, w.ctx, made.id, { name: `R ${i} renamed`, ...list({ columns: [w.f.title, notes] }), version: 1 }),
    ]);
    const codes = results.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as { code?: string }).code));
    expect(codes[0]).toBe('ok');
    expect(['ok', 'conflict', 'invalid']).toContain(codes[1]);
    const report = (await readReport(w.h.pool, w.store, w.ctx, made.id)).report;
    expect(report.kind === 'list' && report.columns).toEqual([w.f.title]);
  }
});

// ---------------------------------------------------------------------------------------------------------------

/** A report's row as stored: its definition, version and when it last changed. */
async function stored(w: Workshop, id: string) {
  const { rows } = await w.h.pool.query<{ definition: ReportBody; version: number; updated_at: Date }>(
    'select definition, version, updated_at from core.reports where id = $1', [id]);
  return rows[0]!;
}

test('the refusal names every report that uses the field, in the table\'s order, and changes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const make = (name: string, body: object) => createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name, ...body });
  const sorted = await make('Sorted', list({ columns: [w.f.title], sort: [{ fieldId: w.f.status, dir: 'asc' }] }));
  const shows = await make('Shows', list({ columns: [w.f.title, w.f.status] }));
  const filtered = await make('Filtered', list({
    filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'isNot', value: 'Done' }] }, columns: [w.f.status] }));
  const grouped = await make('Grouped', summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [] }));
  const untouched = await make('Untouched', summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }], values: [] }));
  // The table's order, not the order they were made in or their ids' order.
  await reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids: [grouped.id, untouched.id, filtered.id, shows.id, sorted.id] });
  const all = [sorted, shows, filtered, grouped, untouched];
  const before = await Promise.all(all.map((r) => stored(w, r.id)));
  await expect(deleteField(w.h.pool, w.ctx, w.f.status))
    .rejects.toMatchObject({ code: 'conflict', message: 'Reports depend on this field: Grouped, Filtered, Sorted' });
  // The list that only shows it keeps it too: the delete did not happen.
  expect(await Promise.all(all.map((r) => stored(w, r.id)))).toEqual(before);
  expect((await getTable(w.h.pool, w.workOrders.id))!.fields.map((f) => f.id)).toContain(w.f.status);
});

test('fields that depend on the field are named before reports that use it', async () => {
  const w = await buildWorkshop(makeHarness);
  const costs = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id,
    { name: 'Costs', ...list({ columns: [w.f.title, w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }) });
  await expect(deleteField(w.h.pool, w.ctx, w.f.cost))
    .rejects.toMatchObject({ code: 'conflict', message: 'Other fields depend on this field: Work Orders.Doubled' });
  await deleteField(w.h.pool, w.ctx, w.f.doubled);
  await expect(deleteField(w.h.pool, w.ctx, w.f.cost))
    .rejects.toMatchObject({ code: 'conflict', message: 'Reports depend on this field: Costs' });
  expect((await stored(w, costs.id)).version).toBe(1);
});

test('a list that loses a shown field is saved again: version up by one, updated_at set, an open designer told', async () => {
  const w = await buildWorkshop(makeHarness);
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  await w.reload();
  const shown = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Shown', ...list({
    filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'is', value: 'Open' }] },
    columns: [w.f.title, notes, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'desc' }], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }) });
  const per = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Per status', ...summary({
    groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] }) });
  const before = await stored(w, shown.id);
  const perBefore = await stored(w, per.id);
  await w.h.pool.query("update core.reports set updated_at = now() - interval '1 day' where id = $1", [shown.id]);
  const old = (await stored(w, shown.id)).updated_at.getTime();
  await deleteField(w.h.pool, w.ctx, notes);
  const after = await stored(w, shown.id);
  // Only the shown field leaves; everything else of the definition is as it was.
  expect(after.definition).toEqual({ ...before.definition, columns: [w.f.title, w.f.cost] });
  expect(before.definition.kind === 'list' && before.definition.columns).toEqual([w.f.title, notes, w.f.cost]);
  expect(after.version).toBe(2);
  expect(after.updated_at.getTime()).toBeGreaterThan(old + 3_600_000);
  expect(await stored(w, per.id)).toEqual(perBefore);
  // A designer open on version 1 is told someone else saved the report.
  await expect(updateReport(w.h.pool, w.store, w.ctx, shown.id, { name: 'Shown', ...list({ columns: [w.f.title] }), version: 1 }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else saved this report while you were changing it.' });
  expect((await listReports(w.h.pool, w.ctx, w.workOrders.id)).find((r) => r.id === shown.id)!.columns).toEqual([w.f.title, w.f.cost]);
});

test('a field that is the only one a list shows cannot be deleted while the list exists, and the refusal changes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  await w.reload();
  const only = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Only notes', ...list({ columns: [notes] }) });
  const before = await stored(w, only.id);
  await expect(deleteField(w.h.pool, w.ctx, notes))
    .rejects.toMatchObject({ code: 'conflict', message: 'Reports depend on this field: Only notes' });
  expect(await stored(w, only.id)).toEqual(before);
  expect((await getTable(w.h.pool, w.workOrders.id))!.fields.map((f) => f.id)).toContain(notes);
});

for (const fix of ['deleted', 'given a second field'] as const) {
  test(`a list showing only the field blocks its delete, a list showing it among others does not; once the first is ${fix}, the delete takes the field off`, async () => {
    const w = await buildWorkshop(makeHarness);
    const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
    await w.reload();
    const make = (name: string, body: object) => createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name, ...body });
    const among = await make('Among others', list({ columns: [w.f.title, notes] }));
    const sorted = await make('Sorted', list({ columns: [w.f.title], sort: [{ fieldId: notes, dir: 'asc' }] }));
    const only = await make('Only notes', list({ columns: [notes] }));
    // The table's order: the single-field list first, then the sorted one; the list showing it among others is not named.
    await reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids: [only.id, among.id, sorted.id] });
    const before = await Promise.all([among, sorted, only].map((r) => stored(w, r.id)));
    await expect(deleteField(w.h.pool, w.ctx, notes))
      .rejects.toMatchObject({ code: 'conflict', message: 'Reports depend on this field: Only notes, Sorted' });
    expect(await Promise.all([among, sorted, only].map((r) => stored(w, r.id)))).toEqual(before);
    await deleteReport(w.h.pool, w.ctx, sorted.id);
    await expect(deleteField(w.h.pool, w.ctx, notes))
      .rejects.toMatchObject({ code: 'conflict', message: 'Reports depend on this field: Only notes' });
    expect([await stored(w, among.id), await stored(w, only.id)]).toEqual([before[0], before[2]]);
    if (fix === 'deleted') await deleteReport(w.h.pool, w.ctx, only.id);
    else await updateReport(w.h.pool, w.store, w.ctx, only.id, { name: 'Only notes', ...list({ columns: [notes, w.f.title] }), version: 1 });
    await deleteField(w.h.pool, w.ctx, notes);
    const columns = async (id: string) => {
      const r = await stored(w, id);
      return [r.definition.kind === 'list' && r.definition.columns, r.version];
    };
    expect(await columns(among.id)).toEqual([[w.f.title], 2]);
    if (fix === 'deleted') expect((await w.h.pool.query('select 1 from core.reports where id = $1', [only.id])).rowCount).toBe(0);
    else expect(await columns(only.id)).toEqual([[w.f.title], 3]);
    expect((await getTable(w.h.pool, w.workOrders.id))!.fields.map((f) => f.id)).not.toContain(notes);
  });
}

test('a field delete neither touches nor waits for another table\'s reports', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 2000 }));
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  await w.reload();
  const theirs = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [w.f.name, w.f.make] }) });
  const before = await stored(w, theirs.id);
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select id from core.reports where table_id = $1 for update', [w.equipment.id]);
    await deleteField(w.h.pool, w.ctx, notes);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(await stored(w, theirs.id)).toEqual(before);
});

test('a field delete cut off while it waits for the report rows answers the app-changing words and changes nothing', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  await w.reload();
  const shown = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Shown', ...list({ columns: [w.f.title, notes] }) });
  const before = await stored(w, shown.id);
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select id from core.reports where table_id = $1 for update', [w.workOrders.id]);
    // The design transaction's words for a statement cut off while it held its locks. Nothing is logged: a design
    // transaction takes no log, and turns a cut-off into these words without one.
    await expect(deleteField(w.h.pool, w.ctx, notes))
      .rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(await stored(w, shown.id)).toEqual(before);
  const table = (await getTable(w.h.pool, w.workOrders.id))!;
  expect(table.fields.map((f) => f.id)).toContain(notes);
  // The record table's column is still there: the record store reads it.
  await w.store.create(w.ctx, table, { [notes]: 'still here' });
});

test('deleting a table deletes its own reports only; a link\'s target table cannot be deleted while the link exists', async () => {
  const w = await buildWorkshop(makeHarness);
  const theirs = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [w.f.name] }) });
  const mine = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'By machine', ...summary({
    groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }], values: [] }) });
  await expect(deleteTable(w.h.pool, w.ctx, w.equipment.id)).rejects.toMatchObject({ code: 'conflict' });
  expect((await w.h.pool.query('select id from core.reports order by id')).rows.map((r) => r.id)).toEqual([theirs.id, mine.id].sort());
  await deleteTable(w.h.pool, w.ctx, w.workOrders.id);
  expect((await w.h.pool.query('select id from core.reports')).rows.map((r) => r.id)).toEqual([theirs.id]);
  expect((await stored(w, theirs.id)).version).toBe(1);
});

/**
 * Runs a field delete and a report save on the same table while another connection holds the table's row, and lets
 * them go only once both are queued behind it. `first` is started, and waited for to queue, before the other, so the
 * order they take the row in is the order the test chose.
 */
async function raced(w: Workshop, first: 'delete' | 'save', del: () => Promise<void>, save: () => Promise<unknown>) {
  const queued = async (n: number) => vi.waitFor(async () => {
    const { rows } = await w.h.pool.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
    expect(rows[0]!.n).toBe(n);
  }, { timeout: 10_000, interval: 10 });
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select id from core.tables where id = $1 for update', [w.workOrders.id]);
    const a = (first === 'delete' ? del : save)();
    const settledA = Promise.allSettled([a]);
    await queued(1);
    const b = (first === 'delete' ? save : del)();
    const settledB = Promise.allSettled([b]);
    await queued(2);
    await holder.query('commit');
    const [[ra], [rb]] = await Promise.all([settledA, settledB]);
    const [d, s] = first === 'delete' ? [ra!, rb!] : [rb!, ra!];
    const code = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'ok' : (r.reason as { code?: string; message?: string }));
    return { del: code(d), save: code(s) };
  } catch (err) {
    await holder.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    holder.release();
  }
}

test('a field delete and a report save queued on the same table, 20 times, land in one of the two legal orders', async () => {
  const w = await buildWorkshop(makeHarness);
  const changed = { code: 'conflict', message: 'Someone else saved this report while you were changing it.' };
  for (let i = 0; i < 20; i++) {
    const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Notes ${i}`, type: 'text' })).id;
    await w.reload();
    const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: `R ${i}`, ...list({ columns: [w.f.title, notes] }) });
    const first = i % 2 === 0 ? 'delete' : 'save';
    // Half the saves make the report sort by the field, so it then uses it; the other half only show it.
    const uses = i % 4 >= 2;
    const body = list({ columns: [w.f.title, notes], sort: uses ? [{ fieldId: notes, dir: 'asc' }] : [] });
    const out = await raced(w, first,
      () => deleteField(w.h.pool, w.ctx, notes),
      () => updateReport(w.h.pool, w.store, w.ctx, made.id, { name: `R ${i} saved`, ...body, version: 1 }));
    const after = await stored(w, made.id);
    const table = (await getTable(w.h.pool, w.workOrders.id))!;
    const gone = !table.fields.some((f) => f.id === notes);
    if (first === 'delete') {
      // The delete lands first; the save, which read version 1 before it queued, is told the report changed.
      expect(out).toEqual({ del: 'ok', save: expect.objectContaining(changed) });
      expect([gone, after.version, after.definition.kind === 'list' && after.definition.columns]).toEqual([true, 2, [w.f.title]]);
    } else if (uses) {
      // The save lands first and now sorts by the field, so the delete is refused and changes nothing.
      expect(out).toEqual({ del: expect.objectContaining({ code: 'conflict', message: `Reports depend on this field: R ${i} saved` }), save: 'ok' });
      expect([gone, after.version]).toEqual([false, 2]);
    } else {
      // The save lands first and only shows the field, so the delete takes it off the list.
      expect(out).toEqual({ del: 'ok', save: 'ok' });
      expect([gone, after.version, after.definition.kind === 'list' && after.definition.columns]).toEqual([true, 3, [w.f.title]]);
    }
    // Never a stored report that names a field the table no longer has.
    const ids = new Set(table.fields.map((f) => f.id));
    const { uses: used, shows } = reportFieldUses(after.definition);
    expect([...used, ...shows].filter((id) => !ids.has(id))).toEqual([]);
  }
});
