import { deleteApp } from '../src/apps/service.js';
import { addField, deleteField, deleteTable, getTable } from '../src/schema/service.js';
import { columnName, linkConstraintName, linkIndexName, schemaName, tableName } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';
import { buildShop, seed } from './shop.js';

const makeHarness = trackHarnesses();

async function columnsOf(h: Harness, accountId: string, tableId: string): Promise<string[]> {
  const { rows } = await h.pool.query<{ column_name: string }>(
    'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
    [schemaName(accountId), tableName(tableId)],
  );
  return rows.map((r) => r.column_name);
}

async function tableExists(h: Harness, accountId: string, tableId: string): Promise<boolean> {
  const { rowCount } = await h.pool.query(
    'select 1 from information_schema.tables where table_schema = $1 and table_name = $2',
    [schemaName(accountId), tableName(tableId)],
  );
  return rowCount === 1;
}

test('deleting a linked record is refused with the count and table', async () => {
  const s = await buildShop(makeHarness);
  const { e1, w1, w2 } = await seed(s);
  await expect(s.store.delete(s.ctx, s.equipment, e1.id)).rejects.toMatchObject({
    code: 'conflict', message: 'This record is linked from 2 records in Work Orders. Remove those links first.' });
  await s.store.update(s.ctx, s.workOrders, w1.id, 1, { [s.f.equipmentLink]: null });
  await expect(s.store.delete(s.ctx, s.equipment, e1.id)).rejects.toMatchObject({
    message: 'This record is linked from 1 record in Work Orders. Remove those links first.' });
  await s.store.update(s.ctx, s.workOrders, w2.id, 1, { [s.f.equipmentLink]: null });
  await s.store.delete(s.ctx, s.equipment, e1.id);
  await expect(s.store.get(s.ctx, s.equipment, e1.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('a record linked only to itself can be deleted', async () => {
  const s = await buildShop(makeHarness);
  const parent = await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Attached to', type: 'link', config: { targetTableId: s.equipment.id } });
  await s.reload();
  const r = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Header' });
  const linked = await s.store.update(s.ctx, s.equipment, r.id, 1, { [parent.id]: r.id });
  expect(linked.values[parent.id]).toEqual({ id: r.id, label: 'Header' });
  await s.store.delete(s.ctx, s.equipment, r.id);
  await expect(s.store.get(s.ctx, s.equipment, r.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('deleting a table or field others use is refused and nothing is dropped', async () => {
  const s = await buildShop(makeHarness);
  const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ code: 'conflict', message });
  await refused(deleteTable(s.h.pool, s.ctx, s.equipment.id),
    'Other fields depend on this table: Work Orders.Equipment, Work Orders.Serial number');
  await refused(deleteTable(s.h.pool, s.ctx, s.workOrders.id),
    'Other fields depend on this table: Equipment.Work orders, Equipment.Total cost, Equipment.Average cost, Equipment.Last opened');
  await refused(deleteField(s.h.pool, s.ctx, s.f.serial), 'Other fields depend on this field: Work Orders.Serial number');
  await refused(deleteField(s.h.pool, s.ctx, s.f.cost), 'Other fields depend on this field: Equipment.Total cost, Equipment.Average cost');
  await refused(deleteField(s.h.pool, s.ctx, s.f.equipmentLink),
    'Other fields depend on this field: Equipment.Work orders, Equipment.Total cost, Equipment.Average cost, Equipment.Last opened, Work Orders.Serial number');
  expect(await tableExists(s.h, s.ctx.accountId, s.equipment.id)).toBe(true);
  expect(await tableExists(s.h, s.ctx.accountId, s.workOrders.id)).toBe(true);
  const woColumns = await columnsOf(s.h, s.ctx.accountId, s.workOrders.id);
  expect(woColumns).toContain(columnName(s.f.equipmentLink));
  expect(woColumns).toContain(columnName(s.f.cost));
  expect(await columnsOf(s.h, s.ctx.accountId, s.equipment.id)).toContain(columnName(s.f.serial));
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields).toHaveLength(5);
  expect((await getTable(s.h.pool, s.equipment.id))!.fields).toHaveLength(7);
});

test('once its dependents are gone a link field and then its target table can be deleted', async () => {
  const s = await buildShop(makeHarness);
  for (const id of [s.f.serialLookup, s.f.count, s.f.total, s.f.average, s.f.lastOpened]) await deleteField(s.h.pool, s.ctx, id);
  await deleteField(s.h.pool, s.ctx, s.f.equipmentLink);
  expect((await s.h.pool.query('select 1 from pg_constraint where conname = $1', [linkConstraintName(s.f.equipmentLink)])).rowCount).toBe(0);
  expect((await s.h.pool.query('select 1 from pg_class where relname = $1', [linkIndexName(s.f.equipmentLink)])).rowCount).toBe(0);
  expect(await columnsOf(s.h, s.ctx.accountId, s.workOrders.id)).not.toContain(columnName(s.f.equipmentLink));
  await deleteTable(s.h.pool, s.ctx, s.equipment.id);
  expect(await tableExists(s.h, s.ctx.accountId, s.equipment.id)).toBe(false);
});

test('deleting an app drops tables that link to each other', async () => {
  const s = await buildShop(makeHarness);
  await seed(s);
  await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Last job', type: 'link', config: { targetTableId: s.workOrders.id } });
  await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Attached to', type: 'link', config: { targetTableId: s.equipment.id } });
  await deleteApp(s.h.pool, s.ctx.appId);
  const { rowCount } = await s.h.pool.query('select 1 from information_schema.tables where table_schema = $1', [schemaName(s.ctx.accountId)]);
  expect(rowCount).toBe(0);
  expect((await s.h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});
