import type { AutomationInput } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { deleteAutomation } from '../src/automations/service.js';
import type { WriteWatcher } from '../src/records/watch.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { NOW, addNet, buildFarm, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const TOO_DEEP = 'Not run: automations had already set each other off three deep, and a chain stops there.';
/** Every run queued so far, oldest first: its automation, record, event, status and depth. */
const runs = async (m: Farm) => (await m.h.pool.query<{ name: string; record: string; event: string; status: string; depth: number }>(
  `select a.name, r.record_id::text as record, r.event, r.status, r.depth from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`,
)).rows.map((r) => [r.name, r.record, r.event, r.status, r.depth]);
const names = async (m: Farm) => (await runs(m)).map((r) => r[0]);
const cond = (fieldId: string, op: string, value: unknown) => ({ match: 'all' as const, conditions: [{ fieldId, op, value }] }) as AutomationInput['filter'];
const setTitle = (m: Farm): AutomationInput['actions'] => [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'x' } }] }];
const load = (m: Farm, gross: string | null, unit: string | null = m.r.north.id) =>
  m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T', ...(unit ? { [m.f.unit]: unit } : {}), ...(gross ? { [m.f.gross]: gross, [m.f.tare]: '30000' } : {}) });

test('a load added queues a run for each automation of its table that is on and whose conditions it meets, in the app\'s order, and in the save\'s own transaction', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Another table', { trigger: { kind: 'added' }, actions: setTitle(m) });
  await m.automate(m.loads, 'Big loads', { ...addNet(m), filter: cond(m.f.net, 'gt', '40000') });   // a condition on a formula
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.automate(m.loads, 'Turned off', { ...addNet(m), enabled: false });
  await m.automate(m.loads, 'On change', { ...addNet(m), trigger: { kind: 'changed', fieldIds: [] } });
  const big = await load(m, '80000.1');
  expect(await runs(m)).toEqual([['Big loads', big.id, 'added', 'queued', 1], ['Add net', big.id, 'added', 'queued', 1]]);
  const small = await load(m, '50000');
  expect((await runs(m)).slice(2)).toEqual([['Add net', small.id, 'added', 'queued', 1]]);
  // A save that is refused queues nothing.
  await expect(m.store.create(m.ctx, m.loads, { [m.f.unit]: '999999' })).rejects.toMatchObject({ code: 'invalid', fields: { [m.f.unit]: 'That record no longer exists' } });
  await expect(m.store.create(m.ctx, m.loads, { [m.f.gross]: 'heavy' })).rejects.toMatchObject({ code: 'invalid' });
  expect(await runs(m)).toHaveLength(3);
  // The run and the record are one transaction: when queueing fails after its insert, neither is there.
  const failing: WriteWatcher = { forTable: (id) => m.h.outbox.forTable(id), queued: () => undefined,
    enqueue: async (c, appId, fired) => { await m.h.outbox.enqueue(c, appId, fired); throw Object.assign(new Error('cut off'), { code: '57014' }); } };
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: failing });
  await expect(store.create(m.ctx, m.loads, { [m.f.ticket]: 'lost', [m.f.unit]: m.r.north.id })).rejects.toMatchObject({ code: 'busy' });
  expect([(await m.store.list(m.ctx, m.loads, {})).items.map((r) => r.values[m.f.ticket]), (await runs(m)).length]).toEqual([['T', 'T'], 3]);
});

test('a broken automation never fails a person\'s save: it is queued unjudged, to fail in the log', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Big loads', { ...addNet(m), filter: cond(m.f.net, 'gt', '40000') });
  await m.automate(m.loads, 'Add net', addNet(m));
  // Its condition names a field that is not there, as a definition damaged or outlived by its table would.
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{filter,conditions,0,fieldId}', '"00000000-0000-4000-8000-000000000000"') where id = $1`, [a.id]);
  // "Is me" names no one under an automation, so a stored condition of it is not judged either.
  const driver = (await addField(m.h.pool, m.ctx, m.loads.id, { name: 'Driver', type: 'user' })).id;
  const me = await m.automate(m.loads, 'Driver is me', { ...addNet(m), filter: cond(m.f.net, 'gt', '1') });
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{filter,conditions,0}', $2::jsonb) where id = $1`,
    [me.id, JSON.stringify({ fieldId: driver, op: 'isMe', value: null })]);
  const made = await m.h.app.inject({ method: 'POST', url: `/api/tables/${m.loads.id}/records`, headers: { cookie: m.cookie },
    payload: { values: { [m.f.ticket]: 'T', [m.f.unit]: m.r.north.id, [m.f.gross]: '100', [m.f.tare]: '30000' } } });
  expect([made.statusCode, made.json().values[m.f.ticket]]).toEqual([201, 'T']);
  expect((await m.h.pool.query('select judged from core.automation_runs order by id')).rows.map((r) => r.judged)).toEqual([false, true, false]);
  expect(await names(m)).toEqual(['Big loads', 'Add net', 'Driver is me']);
  // A condition on a formula the store cannot read (here: past its formula budget) is not judged, and the save still goes through.
  await m.automate(m.loads, 'Big net', { ...addNet(m), filter: cond(m.f.net, 'gt', '40000') });
  await m.reload();
  const tight = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: m.h.outbox,
    limits: { formulas: { boundValues: 1e9, sqlLength: 1, valueSize: 1e9 }, boundValues: 65_535 } });
  const second = await tight.create(m.ctx, m.loads, { [m.f.ticket]: 'T-2' });
  expect(second.values[m.f.ticket]).toBe('T-2');
  expect((await m.h.pool.query(`select a.name, r.judged from core.automation_runs r join core.automations a on a.id = r.automation_id
    where r.record_id = $1 order by r.id`, [second.id])).rows.map((r) => [r.name, r.judged])).toEqual([
    ['Big loads', false], ['Add net', true], ['Driver is me', false], ['Big net', false]]);
});

test('an automation deleted, or turned off, while a save it would set off is under way is not queued, and the save goes through', async () => {
  const m = await buildFarm(makeHarness);
  const gone = await m.automate(m.loads, 'Going', addNet(m));
  const off = await m.automate(m.loads, 'Turning off', addNet(m));
  await m.automate(m.loads, 'Staying', addNet(m));
  // Between the save's first look at the table's automations and its transaction, one is deleted and one turned off.
  const racing: WriteWatcher = { enqueue: (c, appId, fired) => m.h.outbox.enqueue(c, appId, fired), queued: () => undefined,
    forTable: async (id) => {
      const found = await m.h.outbox.forTable(id);
      await deleteAutomation(m.h.pool, m.ctx, gone.id);
      await m.h.pool.query('update core.automations set enabled = false where id = $1', [off.id]);
      return found;
    } };
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: racing });
  const made = await store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-9', [m.f.unit]: m.r.north.id });
  expect([made.values[m.f.ticket], await runs(m)]).toEqual(['T-9', [['Staying', made.id, 'added', 'queued', 1]]]);
});

test('a run past three deep is written as stopped, with why; the watcher is told only when something was queued', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  let told = 0;
  m.h.outbox.onQueued = () => { told += 1; };
  await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'No automation here' });
  expect(told).toBe(0);
  const made = await load(m, '100');
  expect(told).toBe(1);
  const client = await m.h.pool.connect();
  try {
    const fired = [3, 4].map((depth) => ({ automationId: a.id, recordId: made.id, event: 'added' as const, judged: true, depth, causeRunId: null }));
    expect(await m.h.outbox.enqueue(client, m.appId, fired)).toBe(1);
  } finally {
    client.release();
  }
  expect((await m.h.pool.query('select depth, status, note, finished_at is not null as finished from core.automation_runs order by id')).rows).toEqual([
    { depth: 1, status: 'queued', note: null, finished: false }, { depth: 3, status: 'queued', note: null, finished: false },
    { depth: 4, status: 'stopped', note: TOO_DEEP, finished: true }]);
});

test('over HTTP a record saved on its page or through a form queues its runs, and nothing runs them until a test asks', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const post = (url: string, payload: object) => m.h.app.inject({ method: 'POST', url, headers: { cookie: m.cookie }, payload });
  const values = { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id, [m.f.gross]: '80000.1', [m.f.tare]: '30000' };
  expect((await post(`/api/tables/${m.loads.id}/records`, { values })).statusCode).toBe(201);
  const form = (await post(`/api/tables/${m.loads.id}/forms`, { name: 'Load entry', fields: [m.f.ticket, m.f.unit, m.f.gross, m.f.tare].map((fieldId) => ({ fieldId })) })).json();
  expect((await post(`/api/forms/${form.id}/records`, { values })).statusCode).toBe(201);
  expect((await runs(m)).map((r) => [r[0], r[2], r[3]])).toEqual([['Add net', 'added', 'queued'], ['Add net', 'added', 'queued']]);
  expect((await m.store.get(m.ctx, m.units, m.r.north.id)).values[m.f.inventory]).toBe(1000);
});
