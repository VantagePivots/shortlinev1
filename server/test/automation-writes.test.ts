import type { AutomationInput } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { automationContext, resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import type { WriteCause } from '../src/records/watch.js';
import { addField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { addNet, buildFarm, person, type Farm } from './farm.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const TOO_LARGE = 'That number is too large for this field';
const refused = (p: Promise<unknown>, fields: Record<string, string>) => expect(p).rejects.toMatchObject({ code: 'invalid', fields });
const anyChange = (m: Farm): Pick<AutomationInput, 'trigger' | 'actions'> => ({ trigger: { kind: 'changed', fieldIds: [] },
  actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.unitName, source: { from: 'fixed', value: 'x' } }] }] });
/** A run of the automation that is being run now, for a record of its table, and the cause its first action writes under. */
async function running(m: Farm, automationId: string, forRecord: WriteCause['forRecord'] = null, depth = 1): Promise<WriteCause> {
  const { rows } = await m.h.pool.query<{ id: string }>(
    `insert into core.automation_runs (automation_id, app_id, record_id, event, depth, status, claimed_at) values ($1, $2, $3, 'added', $4, 'running', now()) returning id::text as id`,
    [automationId, m.appId, forRecord?.recordId ?? null, depth]);
  return { runId: rows[0]!.id, actionId: 'a1', automationId, depth, forRecord };
}
const inventory = async (m: Farm, id = m.r.north.id) => (await m.store.readExact(m.ctx, m.units, id)).values[m.f.inventory];
const queued = async (m: Farm) => (await m.h.pool.query(
  `select a.name, r.record_id::text as record, r.status, r.depth, r.cause_run_id::text as cause from core.automation_runs r join core.automations a on a.id = r.automation_id
    where r.status <> 'running' order by r.id`)).rows.map((r) => [r.name, r.record, r.status, r.depth, r.cause]);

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

test('a condition on a field of files the caller can see is judged from the record\'s files', async () => {
  const m = await buildFarm(makeHarness);
  const photos = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Photos', type: 'attachment' })).id;
  await m.reload();
  const photo = await storedFile(m.h, { accountId: m.ctx.accountId, tableId: m.orders.id, fieldId: photos, uploadedBy: m.ctx.userId });
  const shown = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'With a photo', [photos]: [photo] });
  const bare = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Without' });
  const crew = await person(m, 'crew@example.com', { name: 'Crew', tables: { [m.orders.id]: { fields: { [m.f.due]: 'hidden' } } } });
  for (const ctx of [m.ctx, await resolveAppContext(m.h.pool, crew.me, m.appId)]) {
    const on = (op: 'empty' | 'notEmpty') => m.store.matching(ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: photos, op, value: null }] } as never }, 10);
    expect([await on('notEmpty'), await on('empty')]).toEqual([[shown.id], [bare.id]]);
  }
});

test('an action\'s write is made once however often its run is delivered: no second record, and no weight added twice', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const cause = await running(m, a.id);
  const change = { set: {}, add: { [m.f.inventory]: '50000.1' } };
  expect(await m.store.changeFor(auto, m.units, m.r.north.id, change, cause)).toEqual({ id: m.r.north.id, label: 'North 40', already: false });
  expect(await m.store.changeFor(auto, m.units, m.r.north.id, change, cause)).toEqual({ id: m.r.north.id, label: '', already: true });
  expect(await inventory(m)).toBe('51000.1');
  // The record carries the automation as who changed it, and its version went up once.
  const row = (await m.h.pool.query(`select updated_by, version from ${qualified(m.ctx.accountId, m.units.id)} where id = $1`, [m.r.north.id])).rows[0];
  expect([row.updated_by, row.version]).toEqual([a.id, 2]);
  const add = { ...cause, actionId: 'a2' };
  const first = await m.store.createFor(auto, m.units, { [m.f.unitName]: 'West 20' }, add);
  expect([first.label, first.already]).toEqual(['West 20', false]);
  expect(await m.store.createFor(auto, m.units, { [m.f.unitName]: 'West 20' }, add)).toEqual({ id: first.id, label: '', already: true });
  expect((await m.store.list(m.ctx, m.units, {})).items.map((r) => r.label)).toEqual(['North 40', 'South 80', 'West 20']);
});

test('two deliveries of one run racing, 20 times: the weight is added once and one record is added, and neither delivery fails', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  for (let round = 1; round <= 20; round++) {
    const cause = await running(m, a.id);
    const twice = await Promise.all([1, 2].map(() => m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '1' } }, cause)));
    expect(twice.map((w) => w.already).sort()).toEqual([false, true]);
    const added = await Promise.all([1, 2].map(() => m.store.createFor(auto, m.units, { [m.f.unitName]: `Unit ${round}` }, { ...cause, actionId: 'a2' })));
    expect([new Set(added.map((w) => w.id)).size, added.map((w) => w.already).sort()]).toEqual([1, [false, true]]);
  }
  expect(await inventory(m)).toBe('1020');
  expect((await m.store.list(m.ctx, m.units, { limit: 100 })).items).toHaveLength(22);
});

test('an amount is added in the database: exact, one after another under 20 runs at once, from nothing as from zero, and refused past what a number field holds', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const add = async (amount: string, id = m.r.north.id, field = m.f.inventory) => m.store.changeFor(auto, m.units, id, { set: {}, add: { [field]: amount } }, await running(m, a.id));
  await Promise.all(Array.from({ length: 20 }, () => add('0.000001')));
  expect(await inventory(m)).toBe('1000.00002');
  await add('-0.00002');
  await add('50000.1', m.r.south.id);                                                // South 80 has no inventory yet
  expect([await inventory(m), await inventory(m, m.r.south.id)]).toEqual(['1000', '50000.1']);
  await refused(add('999999999999999'), { [m.f.inventory]: TOO_LARGE });
  for (const junk of ['abc', '1e3', '', '1.1234567']) await refused(add(junk), { [m.f.inventory]: 'Enter a number' });
  await refused(add('1', m.r.north.id, m.f.unitName), { [m.f.unitName]: 'Enter a number' });
  await refused(add('1', m.r.north.id, m.f.ticket), { [m.f.ticket]: 'Unknown field' });
  await refused(m.store.changeFor(auto, m.units, m.r.north.id, { set: { [m.f.inventory]: '5' }, add: { [m.f.inventory]: '1' } }, await running(m, a.id)),
    { [m.f.inventory]: 'A field can be set only once' });
  await expect(add('1', '999999')).rejects.toMatchObject({ code: 'not_found' });
  expect(await inventory(m)).toBe('1000');
});

test('a write an automation makes is checked as a person\'s is', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak' });
  const set = async (values: Record<string, unknown>) => m.store.changeFor(auto, m.orders, order.id, { set: values, add: {} }, await running(m, a.id));
  await refused(set({ [m.f.status]: 'Finished' }), { [m.f.status]: 'Pick one of the listed choices' });
  await refused(set({ [m.f.machine]: '999999' }), { [m.f.machine]: 'That record no longer exists' });
  await refused(set({ [m.f.total]: '5' }), { [m.f.total]: 'This field is calculated' });
  await refused(set({ [m.f.due]: '2026-02-30' }), { [m.f.due]: 'Enter a real date' });
  await refused(m.store.createFor(auto, m.history, { [m.f.hCost]: '5' }, await running(m, a.id)), { [m.f.hMachine]: 'This field is required' });
  expect((await set({ [m.f.status]: 'Done', [m.f.machine]: m.r.jd.id })).label).toBe('Leak');
  expect((await m.store.get(m.ctx, m.orders, order.id)).values).toMatchObject({ [m.f.status]: 'Done', [m.f.machine]: { id: m.r.jd.id, label: 'JD 8245R' } });
  // Nothing to change: nothing is written, and the record is answered as it is.
  const before = (await m.store.get(m.ctx, m.orders, order.id)).version;
  expect(await set({})).toMatchObject({ id: order.id, label: 'Leak', already: false });
  expect((await m.store.get(m.ctx, m.orders, order.id)).version).toBe(before);
});

test('a write made by a run queues what it sets off one deeper, and not the automation that made it for its own record', async () => {
  const m = await buildFarm(makeHarness);
  const own = await m.automate(m.units, 'Own', anyChange(m));
  await m.automate(m.units, 'Other', anyChange(m));
  const auto = automationContext(m.ctx.accountId, m.appId, own.id);
  const north = { tableId: m.units.id, recordId: m.r.north.id };
  // Own's run for North 40 changes North 40: Other is set off, Own is not.
  const cause = await running(m, own.id, north);
  await m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '1' } }, cause);
  expect(await queued(m)).toEqual([['Other', m.r.north.id, 'queued', 2, cause.runId]]);
  // The same run changes another record: that is a change like any other, and sets both off.
  await m.store.changeFor(auto, m.units, m.r.south.id, { set: {}, add: { [m.f.inventory]: '1' } }, { ...cause, actionId: 'a2' });
  expect((await queued(m)).slice(1)).toEqual([['Own', m.r.south.id, 'queued', 2, cause.runId], ['Other', m.r.south.id, 'queued', 2, cause.runId]]);
  // A run three deep: what its write sets off is written as stopped.
  const deep = await running(m, own.id, north, 3);
  await m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '1' } }, deep);
  expect((await queued(m)).slice(3)).toEqual([['Other', m.r.north.id, 'stopped', 4, deep.runId]]);
});

test('a write for a run is made only under its automation\'s own context, by a store that watches writes: anything else is the caller\'s mistake', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const other = await m.automate(m.loads, 'Other', addNet(m));
  const cause = await running(m, a.id);
  const change = { set: {}, add: { [m.f.inventory]: '1' } };
  const mistake = { name: 'Error', message: expect.stringMatching(/^A write for an automation/) };
  await expect(m.store.changeFor(m.ctx, m.units, m.r.north.id, change, cause)).rejects.toMatchObject(mistake);
  await expect(m.store.createFor(automationContext(m.ctx.accountId, m.appId, other.id), m.units, { [m.f.unitName]: 'X' }, cause)).rejects.toMatchObject(mistake);
  const unwatched = new RecordStore(m.h.pool, authorize);
  await expect(unwatched.changeFor(automationContext(m.ctx.accountId, m.appId, a.id), m.units, m.r.north.id, change, cause)).rejects.toMatchObject(mistake);
  expect([await inventory(m), (await m.h.pool.query('select 1 from core.automation_effects')).rowCount]).toEqual(['1000', 0]);
});

test('two deliveries racing when the first brings a sum near what a number field holds, 20 times: the second answers that the write was made, not that the number is too large', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const units = qualified(m.ctx.accountId, m.units.id);
  const waiting = async () => (await m.h.pool.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n;
  for (let round = 1; round <= 20; round++) {
    await m.h.pool.query(`update ${units} set ${quoteIdent(columnName(m.f.inventory))} = 999999999999000 where id = $1`, [m.r.north.id]);
    const cause = await running(m, a.id);
    const holder = await m.h.pool.connect();
    let twice: Promise<PromiseSettledResult<{ already: boolean }>[]>;
    try {
      await holder.query('begin');
      await holder.query(`select 1 from ${units} where id = $1 for no key update`, [m.r.north.id]);
      twice = Promise.allSettled([1, 2].map(() => m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '500' } }, cause)));
      // Both deliveries have asked whether the action was made, found it was not, and wait on the record.
      let polls = 0;
      while ((await waiting()) < 2 && polls < 20_000) polls += 1;
      expect(await waiting()).toBe(2);
    } finally {
      await holder.query('commit');
      holder.release();
    }
    const answers = (await twice).map((r) => (r.status === 'fulfilled' ? r.value.already : (r.reason as Error).message));
    expect(answers.sort()).toEqual([false, true]);
    expect(await inventory(m)).toBe('999999999999500');
  }
});

test('an amount an automation adds is trimmed as a person\'s number is', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const add = async (amount: string) => m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: amount } }, await running(m, a.id));
  await add(' 5 ');
  await add('\t-0.5\n');
  expect(await inventory(m)).toBe('1004.5');
  // A person's blank number is no value; an amount must be one.
  for (const junk of ['   ', ' 1 2 ']) await refused(add(junk), { [m.f.inventory]: 'Enter a number' });
  expect(await inventory(m)).toBe('1004.5');
});

test('an automation that adds a record at the cap fails in the cap’s words, and adds nothing', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await m.h.pool.query('update core.billing set record_cap = record_count where account_id = $1', [m.ctx.accountId]);
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  await expect(m.store.createFor(auto, m.units, { [m.f.unitName]: 'West 20' }, await running(m, a.id))).rejects.toMatchObject({
    code: 'forbidden', message: expect.stringMatching(/so this one was not added\. Delete records you no longer need, or ask .+, the account's owner, to move up a plan\.$/) });
  expect((await m.store.list(m.ctx, m.units, {})).items).toHaveLength(2);
});
