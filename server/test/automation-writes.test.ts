import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { buildFarm, person } from './farm.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a record is read exactly, and the records a schedule or a date runs for are found by the conditions and the day', async () => {
  const m = await buildFarm(makeHarness);
  const big = await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'Big', [m.f.inventory]: '123456789012345.123456' });
  const load = await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: big.id, [m.f.gross]: '80000.1', [m.f.tare]: '30000' });
  expect(await m.store.readExact(m.ctx, m.units, big.id)).toEqual({ id: big.id, label: 'Big', values: { [m.f.unitName]: 'Big', [m.f.inventory]: '123456789012345.123456' } });
  expect((await m.store.readExact(m.ctx, m.loads, load.id)).values).toMatchObject({ [m.f.unit]: { id: big.id, label: 'Big' }, [m.f.net]: '50000.1' });
  await expect(m.store.readExact(m.ctx, m.units, '999999')).rejects.toMatchObject({ code: 'not_found' });

  const order = (title: string, status: string, due: string | null) => m.store.create(m.ctx, m.orders, { [m.f.title]: title, [m.f.status]: status, ...(due ? { [m.f.due]: due } : {}) });
  const late = await order('Late', 'Open', '2026-12-09');
  const later = await order('Later', 'Waiting', '2026-12-01');
  await order('Done late', 'Done', '2026-12-09');
  const today = await order('Today', 'Open', '2026-12-10');
  await order('No date', 'Open', null);
  // Before today in the account's zone (10 December in Los Angeles at the tests' clock) and not done.
  const overdue = { match: 'all' as const, conditions: [{ fieldId: m.f.due, op: 'before' as const, value: { period: 'today' as const } }, { fieldId: m.f.status, op: 'isNot' as const, value: 'Done' }] };
  expect(await m.store.matching(m.ctx, m.orders, { filter: overdue }, 1000)).toEqual([late.id, later.id]);
  expect(await m.store.matching(m.ctx, m.orders, { filter: overdue }, 1)).toEqual([late.id]);
  // 03:00 UTC on 11 December is still 10 December in Los Angeles: today is the account's day, so Today is not yet overdue.
  const lateNight = new RecordStore(m.h.pool, authorize, { now: () => new Date('2026-12-11T03:00:00Z') });
  expect(await lateNight.matching(m.ctx, m.orders, { filter: overdue }, 1000)).toEqual([late.id, later.id]);
  const notDone = { match: 'any' as const, conditions: [{ fieldId: m.f.status, op: 'is' as const, value: 'Open' }, { fieldId: m.f.status, op: 'is' as const, value: 'Waiting' }] };
  expect(await m.store.matching(m.ctx, m.orders, { filter: notDone, on: { fieldId: m.f.due, date: '2026-12-10' } }, 1000)).toEqual([today.id]);
  expect(await m.store.matching(m.ctx, m.orders, { filter: { match: 'all', conditions: [] }, on: { fieldId: m.f.due, date: '2026-12-09' } }, 1000)).toHaveLength(2);
  await expect(m.store.matching(m.ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: m.f.unit, op: 'is', value: 'x' }] } }, 10)).rejects.toMatchObject({
    code: 'invalid', message: 'This automation needs changing before it can run.', fields: { 'filter.0': 'Choose a field of this table' } });
  await expect(m.store.matching(m.ctx, m.orders, { filter: overdue, on: { fieldId: m.f.status, date: '2026-12-10' } }, 10)).rejects.toMatchObject({
    code: 'invalid', fields: { 'trigger.fieldId': 'Choose a field of this table that holds a date' } });
});

test('a record is read exactly whatever its fields hold: a date, a person, files, a lookup, a rollup, and a formula that cannot be worked out', async () => {
  const m = await buildFarm(makeHarness);
  const assigned = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Assigned to', type: 'user' })).id;
  const photos = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Photos', type: 'attachment' })).id;
  const unitName = (await addField(m.h.pool, m.ctx, m.loads.id, { name: 'Unit name', type: 'lookup', config: { linkFieldId: m.f.unit, targetFieldId: m.f.unitName } })).id;
  const gross = (await addField(m.h.pool, m.ctx, m.units.id, { name: 'Total gross', type: 'rollup',
    config: { childTableId: m.loads.id, linkFieldId: m.f.unit, fn: 'sum', targetFieldId: m.f.gross } })).id;
  await m.reload();
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.due]: '2026-12-09', [assigned]: m.ctx.userId });
  const photo = await storedFile(m.h, { accountId: m.ctx.accountId, tableId: m.orders.id, fieldId: photos, uploadedBy: m.ctx.userId, recordId: order.id, name: 'leak.jpg' });
  const exact = (await m.store.readExact(m.ctx, m.orders, order.id)).values;
  expect(exact[m.f.due]).toBe('2026-12-09');
  expect(exact[assigned]).toEqual({ id: m.ctx.userId, label: (order.values[assigned] as { label: string }).label });
  expect((exact[photos] as { id: string; name: string }[]).map((f) => [f.id, f.name])).toEqual([[photo, 'leak.jpg']]);
  const load = await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id, [m.f.gross]: '80000.100', [m.f.tare]: '30000' });
  expect((await m.store.readExact(m.ctx, m.loads, load.id)).values[unitName]).toBe('North 40');
  expect((await m.store.readExact(m.ctx, m.units, m.r.north.id)).values[gross]).toBe('80000.1');
  // A formula the store cannot work out (here: past its formula budget) is left out of the values, not read as empty.
  const tight = new RecordStore(m.h.pool, authorize, { limits: { formulas: { boundValues: 1e9, sqlLength: 1, valueSize: 1e9 }, boundValues: 65_535 } });
  const read = (await tight.readExact(m.ctx, m.loads, load.id)).values;
  expect([Object.hasOwn(read, m.f.net), read[m.f.ticket]]).toEqual([false, 'T-1']);
});

test('the records are found under the caller\'s own decision: its record rule, and a field it cannot read is no condition', async () => {
  const m = await buildFarm(makeHarness);
  const photos = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Photos', type: 'attachment' })).id;
  await m.reload();
  const open = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Open', [m.f.status]: 'Open', [m.f.due]: '2026-12-09' });
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Waiting', [m.f.status]: 'Waiting', [m.f.due]: '2026-12-09' });
  const crew = await person(m, 'crew@example.com', { name: 'Crew', tables: { [m.orders.id]: {
    fields: { [m.f.due]: 'hidden', [photos]: 'hidden' }, records: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Open' }] } } } });
  const ctx = await resolveAppContext(m.h.pool, crew.me, m.appId);
  const none = { match: 'all' as const, conditions: [] };
  expect(await m.store.matching(ctx, m.orders, { filter: none }, 10)).toEqual([open.id]);
  await expect(m.store.matching(ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: m.f.due, op: 'notEmpty', value: null }] } }, 10)).rejects.toMatchObject({
    code: 'invalid', message: 'This automation needs changing before it can run.', fields: { 'filter.0': "Records can't be filtered by this field" } });
  // A field of files is judged from its files, which a decision that hides the field does not read either.
  for (const op of ['empty', 'notEmpty']) {
    await expect(m.store.matching(ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: photos, op, value: null }] } as never }, 10)).rejects.toMatchObject({
      code: 'invalid', fields: { 'filter.0': "Records can't be filtered by this field" } });
  }
  await expect(m.store.matching(ctx, m.orders, { filter: none, on: { fieldId: m.f.due, date: '2026-12-09' } }, 10)).rejects.toMatchObject({
    code: 'invalid', fields: { 'trigger.fieldId': 'Choose a field of this table that holds a date' } });
  await expect(m.store.readExact(ctx, m.orders, open.id)).resolves.toMatchObject({ id: open.id, label: 'Open' });
  expect(Object.keys((await m.store.readExact(ctx, m.orders, open.id)).values)).not.toContain(m.f.due);
  await expect(m.store.readExact(ctx, m.orders, String(Number(open.id) + 1))).rejects.toMatchObject({ code: 'not_found' });
});
