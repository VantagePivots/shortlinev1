import type { Decision } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildShop, byTable, hide, seed } from './shop.js';

const makeHarness = trackHarnesses();

test('a work order reads its link as id and label, and the lookup through it', async () => {
  const s = await buildShop(makeHarness);
  const { e1, w1 } = await seed(s);
  const got = await s.store.get(s.ctx, s.workOrders, w1.id);
  expect(got.values[s.f.equipmentLink]).toEqual({ id: e1.id, label: 'JD 8245R' });
  expect(got.values[s.f.serialLookup]).toBe('1RW8245RCLD012345');
  expect(got.label).toBe('Hydraulic leak');
});
test('rollups count, total, average and take the latest date; a machine with no work orders reads 0, 0, blank, blank', async () => {
  const s = await buildShop(makeHarness);
  const { e1, e2 } = await seed(s);
  const one = (await s.store.get(s.ctx, s.equipment, e1.id)).values;
  expect([one[s.f.count], one[s.f.total], one[s.f.average], one[s.f.lastOpened]]).toEqual([2, 1550.5, 775.25, '2026-04-15']);
  const none = (await s.store.get(s.ctx, s.equipment, e2.id)).values;
  expect([none[s.f.count], none[s.f.total], none[s.f.average], none[s.f.lastOpened]]).toEqual([0, 0, null, null]);
  const listed = (await s.store.list(s.ctx, s.equipment, {})).items.map((r) => r.values[s.f.count]);
  expect(listed).toEqual([2, 0]);
});
test('labels fall back to Record <id> and show numbers without trailing zeros', async () => {
  const s = await buildShop(makeHarness);
  const blank = await s.store.create(s.ctx, s.equipment, { [s.f.name]: '   ' });
  const w = await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Grease', [s.f.equipmentLink]: blank.id });
  expect(blank.label).toBe(`Record ${blank.id}`);
  expect((await s.store.get(s.ctx, s.workOrders, w.id)).values[s.f.equipmentLink]).toEqual({ id: blank.id, label: `Record ${blank.id}` });
  const bins = await createTable(s.h.pool, s.ctx, 'Bins');
  await addField(s.h.pool, s.ctx, bins.id, { name: 'Bin number', type: 'number' });
  const binsDef = (await getTable(s.h.pool, bins.id))!;
  expect((await s.store.create(s.ctx, binsDef, { [binsDef.fields[0]!.id]: 7 })).label).toBe('7');
  expect((await s.store.create(s.ctx, binsDef, { [binsDef.fields[0]!.id]: 12.5 })).label).toBe('12.5');
  const only = await createTable(s.h.pool, s.ctx, 'Links only');
  await addField(s.h.pool, s.ctx, only.id, { name: 'Machine', type: 'link', config: { targetTableId: s.equipment.id } });
  const r = await s.store.create(s.ctx, (await getTable(s.h.pool, only.id))!, {});
  expect(r.label).toBe(`Record ${r.id}`);
});
test('a hidden field behind a lookup, rollup or label never shows', async () => {
  const base = await buildShop(makeHarness);
  const { e1, w1 } = await seed(base);
  const as = (rules: Record<string, Partial<Decision>>) => new RecordStore(base.h.pool, byTable(rules));
  let wo = await as({ [base.workOrders.id]: hide([base.f.equipmentLink]) }).get(base.ctx, base.workOrders, w1.id);
  expect(Object.keys(wo.values)).not.toContain(base.f.equipmentLink);
  expect(Object.keys(wo.values)).not.toContain(base.f.serialLookup);
  wo = await as({ [base.equipment.id]: hide([base.f.serial, base.f.name]) }).get(base.ctx, base.workOrders, w1.id);
  expect(Object.keys(wo.values)).not.toContain(base.f.serialLookup);
  expect(wo.values[base.f.equipmentLink]).toEqual({ id: e1.id, label: `Record ${e1.id}` });
  let eq = await as({ [base.workOrders.id]: hide([base.f.cost]) }).get(base.ctx, base.equipment, e1.id);
  expect(Object.keys(eq.values).sort()).toEqual([base.f.name, base.f.serial, base.f.year, base.f.count, base.f.lastOpened].sort());
  eq = await as({ [base.workOrders.id]: { allowed: false } }).get(base.ctx, base.equipment, e1.id);
  expect(Object.keys(eq.values).sort()).toEqual([base.f.name, base.f.serial, base.f.year].sort());
});
test('the related table record filters apply inside labels, lookups and rollups', async () => {
  const base = await buildShop(makeHarness);
  const { e1, w1 } = await seed(base);
  const col = (id: string) => quoteIdent(columnName(id));
  const store = new RecordStore(base.h.pool, byTable({
    [base.workOrders.id]: { recordFilter: { sql: `${col(base.f.cost)} > ?`, params: [500] } },
    [base.equipment.id]: { recordFilter: { sql: `${col(base.f.name)} <> ?`, params: ['JD 8245R'] } },
  }));
  const wo = await store.get(base.ctx, base.workOrders, w1.id);
  expect(wo.values[base.f.equipmentLink]).toEqual({ id: e1.id, label: `Record ${e1.id}` });
  expect(wo.values[base.f.serialLookup]).toBeNull();
  const plain = new RecordStore(base.h.pool, byTable({ [base.workOrders.id]: { recordFilter: { sql: `${col(base.f.cost)} > ?`, params: [500] } } }));
  const eq = await plain.get(base.ctx, base.equipment, e1.id);
  expect([eq.values[base.f.count], eq.values[base.f.total]]).toEqual([1, 1250.5]);
});
