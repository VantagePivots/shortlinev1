import { addField, deleteField, deleteTable, getTable, setLabelField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildYard, seedYard } from './yard.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ code: 'conflict', message });

test('a field a formula uses cannot be deleted; only direct users are named', async () => {
  const y = await buildYard(makeHarness);
  await refused(deleteField(y.h.pool, y.ctx, y.f.hours), 'Other fields depend on this field: Work Orders.Total');
  await refused(deleteField(y.h.pool, y.ctx, y.f.lastService), 'Other fields depend on this field: Equipment.Service due');
  await refused(deleteField(y.h.pool, y.ctx, y.f.serviceDue), 'Other fields depend on this field: Equipment.Overdue');
  expect((await getTable(y.h.pool, y.workOrders.id))!.fields.map((f) => f.name)).toContain('Hours');
});

test('a formula used by another formula, a lookup or a rollup cannot be deleted', async () => {
  const y = await buildYard(makeHarness);
  await y.formula(y.workOrders.id, 'Double', '[Total] * 2');
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await refused(deleteField(y.h.pool, y.ctx, y.f.total), 'Other fields depend on this field: Equipment.Total spent, Work Orders.Double');
  const name = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  await y.formula(y.workOrders.id, 'Job', '[Machine name] & ""');
  await refused(deleteField(y.h.pool, y.ctx, name.id), 'Other fields depend on this field: Work Orders.Job');
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  await refused(deleteTable(y.h.pool, y.ctx, y.equipment.id),
    'Other fields depend on this table: Work Orders.Machine, Work Orders.Machine name, Work Orders.Machine due');
});

test('a formula naming records can be deleted, and records go back to the first plain field', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName);
  await deleteField(y.h.pool, y.ctx, y.f.loadName);
  await y.reload();
  expect(y.loads.labelFieldId).toBeNull();
  expect((await y.store.get(y.ctx, y.loads, s.l1.id)).label).toBe('2026-10-01');
});

test('deleting a table removes its formulas', async () => {
  const y = await buildYard(makeHarness);
  await deleteTable(y.h.pool, y.ctx, y.deliveries.id);
  await deleteTable(y.h.pool, y.ctx, y.loads.id);
  const left = await y.h.pool.query('select 1 from core.fields where id = any($1::uuid[])', [[y.f.net, y.f.loadName]]);
  expect(left.rowCount).toBe(0);
});

test('a formula whose stored tree fails the shape check uses nothing', async () => {
  const y = await buildYard(makeHarness);
  await y.h.pool.query(`update core.fields set config = jsonb_build_object('kind', 'formula', 'resultType', 'bogus',
    'ast', jsonb_build_object('k', 'field', 'id', $1::text)) where id = $2`, [y.f.hours, y.f.total]);
  await deleteField(y.h.pool, y.ctx, y.f.hours);
});
