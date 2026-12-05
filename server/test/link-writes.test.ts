import { addField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildShop } from './shop.js';

const makeHarness = trackHarnesses();

test('a link to a record that is not there is a field error and stores nothing', async () => {
  const s = await buildShop(makeHarness);
  const e = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Swather' });
  await s.store.delete(s.ctx, s.equipment, e.id);
  for (const id of [e.id, '999999']) {
    await expect(s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [s.f.equipmentLink]: id })).rejects.toMatchObject({
      code: 'invalid', message: 'Some fields need attention', fields: { [s.f.equipmentLink]: 'That record no longer exists' } });
  }
  expect((await s.store.list(s.ctx, s.workOrders, {})).items).toHaveLength(0);
});
test('an update linking to a record that was deleted is a field error and changes nothing', async () => {
  const s = await buildShop(makeHarness);
  const e = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Swather' });
  const w = await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak' });
  await s.store.delete(s.ctx, s.equipment, e.id);
  await expect(s.store.update(s.ctx, s.workOrders, w.id, 1, { [s.f.title]: 'Big leak', [s.f.equipmentLink]: e.id })).rejects.toMatchObject({
    code: 'invalid', message: 'Some fields need attention', fields: { [s.f.equipmentLink]: 'That record no longer exists' } });
  expect(await s.store.get(s.ctx, s.workOrders, w.id)).toMatchObject({ version: 1, values: { [s.f.title]: 'Leak', [s.f.equipmentLink]: null } });
});
test('create and update return the link label and lookup fresh from the database', async () => {
  const s = await buildShop(makeHarness);
  const e1 = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'JD 8245R', [s.f.serial]: 'S-1' });
  const e2 = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Kubota M7', [s.f.serial]: 'S-2' });
  const w = await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [s.f.equipmentLink]: e1.id });
  expect([w.values[s.f.equipmentLink], w.values[s.f.serialLookup]]).toEqual([{ id: e1.id, label: 'JD 8245R' }, 'S-1']);
  const moved = await s.store.update(s.ctx, s.workOrders, w.id, 1, { [s.f.equipmentLink]: e2.id });
  expect([moved.version, moved.values[s.f.equipmentLink], moved.values[s.f.serialLookup]]).toEqual([2, { id: e2.id, label: 'Kubota M7' }, 'S-2']);
  const cleared = await s.store.update(s.ctx, s.workOrders, w.id, 2, { [s.f.equipmentLink]: null });
  expect([cleared.values[s.f.equipmentLink], cleared.values[s.f.serialLookup]]).toEqual([null, null]);
});
test('an update reads back a self-link rollup that includes the row just written', async () => {
  const s = await buildShop(makeHarness);
  const parent = await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Attached to', type: 'link', config: { targetTableId: s.equipment.id } });
  const kids = await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Attachments', type: 'rollup',
    config: { childTableId: s.equipment.id, linkFieldId: parent.id, fn: 'count', targetFieldId: null } });
  await s.reload();
  const r = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Loader' });
  const self = await s.store.update(s.ctx, s.equipment, r.id, 1, { [parent.id]: r.id });
  expect(self.values[kids.id]).toBe(1);
});
test('lookups and rollups are refused on write', async () => {
  const s = await buildShop(makeHarness);
  await expect(s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [s.f.serialLookup]: 'S-9' })).rejects.toMatchObject({
    code: 'invalid', fields: { [s.f.serialLookup]: 'This field is calculated' } });
});
