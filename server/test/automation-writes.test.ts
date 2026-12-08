import { resolveAppContext } from '../src/access/context.js';
import { buildFarm, person } from './farm.js';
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
  const notDone = { match: 'any' as const, conditions: [{ fieldId: m.f.status, op: 'is' as const, value: 'Open' }, { fieldId: m.f.status, op: 'is' as const, value: 'Waiting' }] };
  expect(await m.store.matching(m.ctx, m.orders, { filter: notDone, on: { fieldId: m.f.due, date: '2026-12-10' } }, 1000)).toEqual([today.id]);
  expect(await m.store.matching(m.ctx, m.orders, { filter: { match: 'all', conditions: [] }, on: { fieldId: m.f.due, date: '2026-12-09' } }, 1000)).toHaveLength(2);
  await expect(m.store.matching(m.ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: m.f.unit, op: 'is', value: 'x' }] } }, 10)).rejects.toMatchObject({
    code: 'invalid', message: 'This automation needs changing before it can run.', fields: { 'filter.0': 'Choose a field of this table' } });
  await expect(m.store.matching(m.ctx, m.orders, { filter: overdue, on: { fieldId: m.f.status, date: '2026-12-10' } }, 10)).rejects.toMatchObject({
    code: 'invalid', fields: { 'trigger.fieldId': 'Choose a field of this table that holds a date' } });
});

test('the records are found under the caller\'s own decision: its record rule, and a field it cannot read is no condition', async () => {
  const m = await buildFarm(makeHarness);
  const open = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Open', [m.f.status]: 'Open', [m.f.due]: '2026-12-09' });
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Waiting', [m.f.status]: 'Waiting', [m.f.due]: '2026-12-09' });
  const crew = await person(m, 'crew@example.com', { name: 'Crew', tables: { [m.orders.id]: {
    fields: { [m.f.due]: 'hidden' }, records: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Open' }] } } } });
  const ctx = await resolveAppContext(m.h.pool, crew.me, m.appId);
  const none = { match: 'all' as const, conditions: [] };
  expect(await m.store.matching(ctx, m.orders, { filter: none }, 10)).toEqual([open.id]);
  await expect(m.store.matching(ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: m.f.due, op: 'notEmpty', value: null }] } }, 10)).rejects.toMatchObject({
    code: 'invalid', message: 'This automation needs changing before it can run.', fields: { 'filter.0': "Records can't be filtered by this field" } });
  await expect(m.store.matching(ctx, m.orders, { filter: none, on: { fieldId: m.f.due, date: '2026-12-09' } }, 10)).rejects.toMatchObject({
    code: 'invalid', fields: { 'trigger.fieldId': 'Choose a field of this table that holds a date' } });
  await expect(m.store.readExact(ctx, m.orders, open.id)).resolves.toMatchObject({ id: open.id, label: 'Open' });
  expect(Object.keys((await m.store.readExact(ctx, m.orders, open.id)).values)).not.toContain(m.f.due);
  await expect(m.store.readExact(ctx, m.orders, String(Number(open.id) + 1))).rejects.toMatchObject({ code: 'not_found' });
});
