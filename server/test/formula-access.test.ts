import type { TableDef } from '@shortline/shared';
import { seenTable } from '../src/access/seen.js';
import { Params } from '../src/records/params.js';
import { buildReadPlan, type RelatedTable } from '../src/records/readPlan.js';
import { RecordStore } from '../src/records/store.js';
import { addField, setLabelField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide, pageAll } from './shop.js';
import { buildYard, seedYard, type Yard } from './yard.js';

const makeHarness = trackHarnesses();
const named = async (y: Yard) => { await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName); await y.reload(); };

test('a formula record name names records, link labels, search and the link sort', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  await named(y);
  const d2 = await y.store.create(y.ctx, y.deliveries, { [y.f.note]: 'Second', [y.f.load]: s.l2.id });
  expect((await y.store.get(y.ctx, y.loads, s.l1.id)).label).toBe('2026-10-01 T-100');
  expect((await y.store.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load]).toEqual({ id: s.l1.id, label: '2026-10-01 T-100' });
  expect((await y.store.list(y.ctx, y.loads, { search: 'T-101' })).items.map((r) => r.id)).toEqual([s.l2.id]);
  expect((await y.store.list(y.ctx, y.loads, { search: '2026-10-01 t' })).items.map((r) => r.id)).toEqual([s.l1.id]);
  expect((await y.store.list(y.ctx, y.deliveries, { sort: y.f.load, dir: 'desc' })).items.map((r) => r.id)).toEqual([d2.id, s.d1.id]);
});

test('lookups of a formula and rollups over one read their values', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const due = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  const late = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine overdue', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.overdue } });
  const spent = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await y.reload();
  const w1 = (await y.store.get(y.ctx, y.workOrders, s.w1.id)).values;
  expect([w1[due.id], w1[late.id]]).toEqual(['2020-06-29', true]);
  const machines = (await y.store.list(y.ctx, y.equipment, { sort: spent.id, dir: 'desc' })).items;
  expect(machines.map((r) => [r.id, r.values[spent.id]])).toEqual([[s.jd.id, 400.75], [s.kubota.id, 0]]);
});

test('a reader who may not see a field a formula uses does not get the formula, its sort, or a record name built from it', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const twice = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const due = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  const spent = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await named(y);
  const as = (rules: Parameters<typeof byTable>[0]) => new RecordStore(y.h.pool, byTable(rules));

  // Directly and through another formula.
  const noRate = as({ [y.workOrders.id]: hide([y.f.rate]) });
  const wo = await noRate.get(y.ctx, y.workOrders, s.w1.id);
  expect(Object.keys(wo.values)).not.toContain(y.f.total);
  expect(Object.keys(wo.values)).not.toContain(twice.id);
  expect(wo.values[y.f.hours]).toBe(2.5);
  for (const sort of [y.f.total, twice.id]) {
    await expect(noRate.list(y.ctx, y.workOrders, { sort })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  }
  // Through a rollup of the formula, and a lookup of a formula whose input is hidden.
  expect(Object.keys((await noRate.get(y.ctx, y.equipment, s.jd.id)).values)).not.toContain(spent.id);
  const noLast = as({ [y.equipment.id]: hide([y.f.lastService]) });
  expect(Object.keys((await noLast.get(y.ctx, y.workOrders, s.w1.id)).values)).not.toContain(due.id);
  expect(Object.keys((await noLast.get(y.ctx, y.equipment, s.jd.id)).values)).not.toContain(y.f.overdue);

  // Through the record name, here and in links from another table, and in search.
  const noTicket = as({ [y.loads.id]: hide([y.f.ticket]) });
  expect((await noTicket.get(y.ctx, y.loads, s.l1.id)).label).toBe(`Record ${s.l1.id}`);
  expect((await noTicket.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load]).toEqual({ id: s.l1.id, label: `Record ${s.l1.id}` });
  expect((await noTicket.list(y.ctx, y.loads, { search: 'T-100' })).items).toHaveLength(0);
});

test('a formula record name over 3,000 records: search finds one, and paging by it returns each once', async () => {
  const y = await buildYard(makeHarness);
  await named(y);
  await y.h.pool.query(
    `insert into ${qualified(y.ctx.accountId, y.loads.id)} (created_by, updated_by, ${quoteIdent(columnName(y.f.date))}, ${quoteIdent(columnName(y.f.ticket))})
     select $1, $1, date '2026-01-01' + (g % 365), 'T-' || g from generate_series(1, 3000) g`, [y.ctx.userId]);
  expect((await y.store.list(y.ctx, y.loads, { search: 'T-2999' })).items.map((r) => r.label)).toEqual(['2026-03-21 T-2999']);
  const ids = (await pageAll(y.store, y.ctx, y.loads, { limit: 200, sort: y.f.loadName })).flat();
  expect(ids).toHaveLength(3000);
  expect(new Set(ids).size).toBe(3000);
}, 60_000);

const OPEN = { allowed: true, hiddenFieldIds: new Set<string>(), readOnlyFieldIds: new Set<string>(), recordFilter: null };

const plant = async (y: Yard, fieldId: string, config: unknown) => {
  await y.h.pool.query('update core.fields set config = $2::jsonb where id = $1', [fieldId, JSON.stringify(config)]);
  await y.reload();
};

test('a record-name formula that can no longer be worked out names records as if none were chosen', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const ticketFirst = await y.formula(y.loads.id, 'Ticket first', '[Ticket] & " / " & [Gross]');
  await setLabelField(y.h.pool, y.ctx, y.loads.id, ticketFirst.id);
  await y.reload();
  const label = async () => (await y.store.get(y.ctx, y.loads, s.l1.id)).label;
  const linked = async () => (await y.store.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load];
  expect(await label()).toBe('T-100 / 80000');
  // The table's definition names the field its records are named by, so a page can tell without working the formula out.
  const nameField = async () => (await seenTable(y.ctx, y.loads)).nameFieldId;
  expect(await nameField()).toBe(ticketFirst.id);
  const good = (await y.h.pool.query('select config from core.fields where id = $1', [ticketFirst.id])).rows[0].config as object;
  const broken: unknown[] = [
    { ...good, resultType: 'number' },                                                  // a kind that no longer matches
    { kind: 'formula', ast: { k: 'fn', fn: 'pg_sleep', args: [] }, resultType: 'text' },  // a damaged tree
    { kind: 'formula', ast: { k: 'field', id: '00000000-0000-4000-8000-000000000000' }, resultType: 'text' },
  ];
  for (const config of broken) {
    await plant(y, ticketFirst.id, config);
    expect(await label(), JSON.stringify(config)).toBe('2026-10-01');                   // the first plain field, Date
    expect(await linked()).toEqual({ id: s.l1.id, label: '2026-10-01' });
    expect(await nameField()).toBe(y.f.date);
  }
  await plant(y, ticketFirst.id, good);
  await y.h.pool.query('delete from core.fields where id = $1', [y.f.gross]);           // a field it uses deleted
  await y.reload();
  expect(await label()).toBe('2026-10-01');
  for (const id of [y.f.date, y.f.ticket, y.f.tare]) await y.h.pool.query('delete from core.fields where id = $1', [id]);
  await y.reload();
  expect(await label()).toBe(`Record ${s.l1.id}`);                                      // no plain field left
  expect(await nameField()).toBeNull();
  expect(await linked()).toEqual({ id: s.l1.id, label: `Record ${s.l1.id}` });
});

test("a lookup of a formula takes the kind the formula's tree works out to now", async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const due = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  const after = await y.formula(y.workOrders.id, 'Day after due', '[Machine due] + 1');
  expect((await y.store.get(y.ctx, y.workOrders, s.w1.id)).values[after.id]).toBe('2020-06-30');
  // Service due planted as a text formula, as a design changed under it could leave it.
  await plant(y, y.f.serviceDue, { kind: 'formula', ast: { k: 'field', id: y.f.name }, resultType: 'text' });
  const w1 = (await y.store.get(y.ctx, y.workOrders, s.w1.id)).values;
  expect(w1[due.id]).toBe('JD 8245R');
  expect(Object.keys(w1)).not.toContain(after.id);
  // A stored kind that does not match the tree is no kind at all.
  await plant(y, y.f.serviceDue, { kind: 'formula', ast: { k: 'field', id: y.f.name }, resultType: 'date' });
  expect(Object.keys((await y.store.get(y.ctx, y.workOrders, s.w1.id)).values)).not.toContain(due.id);
});

test('a hidden record-name input does not show through the order of a sort by the link', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  await named(y);
  const l3 = await y.store.create(y.ctx, y.loads, { [y.f.date]: '2020-01-01', [y.f.ticket]: 'T-000' });
  const d2 = await y.store.create(y.ctx, y.deliveries, { [y.f.note]: 'Second', [y.f.load]: s.l2.id });
  const d3 = await y.store.create(y.ctx, y.deliveries, { [y.f.note]: 'Third', [y.f.load]: l3.id });
  const order = async (store: RecordStore) =>
    (await store.list(y.ctx, y.deliveries, { sort: y.f.load, dir: 'desc' })).items.map((r) => r.id);
  expect(await order(y.store)).toEqual([d2.id, s.d1.id, d3.id]);
  const noTicket = new RecordStore(y.h.pool, byTable({ [y.loads.id]: hide([y.f.ticket]) }));
  expect(await order(noTicket)).toEqual([d3.id, d2.id, s.d1.id]);                   // Record 3, Record 2, Record 1
  expect((await noTicket.list(y.ctx, y.deliveries, { search: 'T-' })).items).toHaveLength(0);
});

test('record filters and bound values of formulas read through other tables take their own placeholders', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  // A record name whose formula uses another formula with a bound text, so a reader who may not see Ticket compiles part of it.
  await y.formula(y.loads.id, 'Day text', '"Load of " & [Date]');
  const full = await y.formula(y.loads.id, 'Full name', '[Day text] & " " & [Ticket]');
  await setLabelField(y.h.pool, y.ctx, y.loads.id, full.id);
  const late = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine overdue', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.overdue } });
  const spent = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await y.reload();
  const filtered = (extra: Parameters<typeof byTable>[0] = {}) => new RecordStore(y.h.pool, byTable({
    [y.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(y.f.ticket))} <> ?`, params: ['T-101'] } },
    [y.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(y.f.hours))} > ?`, params: [2] } },
    [y.equipment.id]: { recordFilter: { sql: `${quoteIdent(columnName(y.f.name))} <> ?`, params: ['Kubota M7'] } },
    ...extra,
  }));
  const store = filtered();
  const d2 = await y.store.create(y.ctx, y.deliveries, { [y.f.note]: 'Second', [y.f.load]: s.l2.id });
  const loads = (await store.list(y.ctx, y.deliveries, { search: 's', sort: y.f.load, dir: 'desc' })).items;
  expect(loads.map((r) => r.values[y.f.load])).toEqual([
    { id: s.l2.id, label: `Record ${s.l2.id}` }, { id: s.l1.id, label: 'Load of 2026-10-01 T-100' }]);
  expect(loads.map((r) => r.id)).toEqual([d2.id, s.d1.id]);
  expect((await store.get(y.ctx, y.workOrders, s.w1.id)).values[late.id]).toBe(true);
  expect((await store.list(y.ctx, y.equipment, { sort: spent.id })).items.map((r) => [r.id, r.values[spent.id]])).toEqual([[s.jd.id, 320.75]]);
  // With Ticket hidden, Day text is worked out and then dropped with the name: its bound text must go with it.
  const hidden = filtered({ [y.loads.id]: { ...hide([y.f.ticket]), recordFilter: { sql: `${quoteIdent(columnName(y.f.gross))} > ?`, params: [70000] } } });
  expect((await hidden.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load]).toEqual({ id: s.l1.id, label: `Record ${s.l1.id}` });
  expect((await hidden.list(y.ctx, y.loads, { search: 'Load' })).items).toHaveLength(0);
});

test('a rollup over a formula totals the values as they read, rounded to 6 places', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const third = await y.formula(y.workOrders.id, 'Third', '[Hours] / 3');
  const rollup = async (fn: string) => (await addField(y.h.pool, y.ctx, y.equipment.id, { name: `Third ${fn}`, type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId: third.id } })).id;
  const sum = await rollup('sum');
  const avg = await rollup('avg');
  const max = await rollup('max');
  await y.reload();
  const shown = (await y.store.list(y.ctx, y.workOrders, { sort: 'id' })).items.map((r) => r.values[third.id]);
  expect(shown).toEqual([0.833333, 0.333333]);
  const jd = (await y.store.get(y.ctx, y.equipment, s.jd.id)).values;
  expect([jd[sum], jd[avg], jd[max]]).toEqual([1.166666, 0.583333, 0.833333]);
});

test('a table with no formula in reach reads with no formula subqueries anywhere; a formula record name adds them only where it is read', async () => {
  const y = await buildYard(makeHarness);
  await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.ticket);
  await y.reload();
  const sqlOf = async (table: TableDef) => {
    const related = new Map<string, RelatedTable>();
    for (const t of [y.equipment, y.workOrders, y.loads, y.deliveries]) related.set(t.id, { table: t, decision: OPEN });
    const plan = buildReadPlan(y.ctx.accountId, table, OPEN, related, new Params(), { timeZone: 'UTC' });
    return `${plan.select} ${plan.from}`;
  };
  expect(await sqlOf(y.deliveries)).not.toContain('lateral');
  await named(y);
  const sql = await sqlOf(y.deliveries);
  expect(sql.match(/cross join lateral/g)).toHaveLength(1);                                 // inside the link label only
  expect(sql).toContain(` as t cross join lateral`);
});

/** Reads the table by get, by list and sorted by another field; each must succeed, and `absent` must not be in any record's values. */
async function readsWithout(y: Yard, store: RecordStore, table: TableDef, id: string, sortBy: string, absent: string): Promise<void> {
  expect(Object.keys((await store.get(y.ctx, table, id)).values)).not.toContain(absent);
  for (const opts of [{}, { sort: sortBy }]) {
    const items = (await store.list(y.ctx, table, opts)).items;
    expect(items.length).toBeGreaterThan(0);
    for (const r of items) expect(Object.keys(r.values)).not.toContain(absent);
  }
}

test('a planted rollup with a function the rules do not know, over a formula with bound values, is absent and the read succeeds', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const bound = await y.formula(y.workOrders.id, 'Hours today', '[Hours] + (today() - today())');
  const spent = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Hours sum', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: bound.id } });
  await plant(y, spent.id, { kind: 'rollup', childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'median', targetFieldId: bound.id });
  await readsWithout(y, y.store, y.equipment, s.jd.id, y.f.name, spent.id);
});

test('a planted lookup of a formula with bound values whose link is gone is absent and the read succeeds', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const due = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine overdue', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.overdue } });
  await y.h.pool.query('delete from core.fields where id = $1', [y.f.machine]);
  await y.reload();
  await readsWithout(y, y.store, y.workOrders, s.w1.id, y.f.hours, due.id);
});

test('a record-name formula using today() that a reader cannot have names records Record <id>, and the read succeeds', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  await y.formula(y.loads.id, 'Old', '[Date] < today()');
  const name = await y.formula(y.loads.id, 'Aged name', 'if([Old], "old", "new") & " " & [Ticket]');
  await setLabelField(y.h.pool, y.ctx, y.loads.id, name.id);
  await y.reload();
  expect((await y.store.get(y.ctx, y.loads, s.l1.id)).label).toBe('old T-100');
  const noTicket = new RecordStore(y.h.pool, byTable({ [y.loads.id]: hide([y.f.ticket]) }));
  expect((await noTicket.get(y.ctx, y.loads, s.l1.id)).label).toBe(`Record ${s.l1.id}`);
  expect((await noTicket.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load]).toEqual({ id: s.l1.id, label: `Record ${s.l1.id}` });
  for (const opts of [{}, { sort: y.f.load }, { search: 'old' }]) await noTicket.list(y.ctx, y.deliveries, opts);
  for (const opts of [{}, { sort: y.f.date }, { search: 'old' }]) await noTicket.list(y.ctx, y.loads, opts);
});
