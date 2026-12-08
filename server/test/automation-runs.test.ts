import type { AutomationInput, RunOutcome } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { Worker } from '../src/automations/worker.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { NOW, addNet, buildFarm, closeDone, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
/** Every run, oldest first: its automation, status, note and what each action did. */
const log = async (m: Farm) => (await m.h.pool.query<{ name: string; status: string; note: string | null; outcomes: RunOutcome[]; depth: number }>(
  `select a.name, r.status, r.note, r.outcomes, r.depth from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`,
)).rows.map((r) => [r.name, r.status, r.note, r.outcomes.map((o) => `${o.status}: ${o.text}`)]);
const state = async (m: Farm, id: string) => (await m.h.pool.query('select enabled, off_reason, failed_in_a_row from core.automations where id = $1', [id])).rows[0];
const exact = async (m: Farm, table: Farm['units'], id: string, fieldId: string) => (await m.store.readExact(m.ctx, table, id)).values[fieldId];
const load = (m: Farm, gross: string | null, unit: string | null = m.r.north.id) =>
  m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', ...(unit ? { [m.f.unit]: unit } : {}), ...(gross ? { [m.f.gross]: gross, [m.f.tare]: '30000' } : {}) });
const fixed = (fieldId: string, value: string): AutomationInput['actions'][number] =>
  ({ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId, source: { from: 'fixed', value } }] });
const statuses = async (m: Farm) => (await m.h.pool.query<{ status: string }>('select status from core.automation_runs order by id')).rows.map((r) => r.status);
test('a load added: its farm unit\'s inventory is increased by its net, exactly, and the run says so', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net to inventory', addNet(m));
  await load(m, '80000.1');
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1000');          // nothing has run yet
  expect(await m.h.worker.drain()).toBe(1);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('51000.1');
  expect(await log(m)).toEqual([['Add net to inventory', 'done', null, ['done: Changed North 40 in Farm Units: Inventory increased by 50000.1.']]]);
  expect(await state(m, a.id)).toEqual({ enabled: true, off_reason: null, failed_in_a_row: 0 });
  // A load with no weights yet: there is nothing to add, which is said and is not a failure.
  await load(m, null);
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Add net to inventory', 'done', null, ['done: Changed North 40 in Farm Units: Inventory left as it is, since Net is empty.']]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('51000.1');
  expect(await m.h.worker.drain()).toBe(0);
});

test('a work order that comes to be Done is closed today, in the account\'s time zone, and written into Service History with its machine and total', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished work orders', closeDone(m));
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: [fixed(m.f.foreman, 'seen@example.com')] });
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Hydraulic leak', [m.f.machine]: m.r.jd.id, [m.f.status]: 'Open', [m.f.hours]: '6' });
  await m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.status]: 'Done' });
  await m.h.worker.drain();
  const closed = await m.store.get(m.ctx, m.orders, order.id);
  expect(closed.values).toMatchObject({ [m.f.closedOn]: '2026-12-10', [m.f.status]: 'Done', [m.f.foreman]: 'seen@example.com' });
  const history = (await m.store.list(m.ctx, m.history, {})).items;
  expect(history.map((r) => [r.values[m.f.hMachine], r.values[m.f.hCost]])).toEqual([[{ id: m.r.jd.id, label: 'JD 8245R' }, 570]]);
  // The person's save set both automations off. Closing the record set Any change off once more, one deeper, and not Close finished again.
  expect(await log(m)).toEqual([
    ['Close finished work orders', 'done', null, ['done: Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.', 'done: Added 570 to Service History.']],
    ['Any change', 'done', null, ['done: Changed Hydraulic leak in Work Orders: Foreman email set to seen@example.com.']],
    ['Any change', 'done', null, ['done: Changed Hydraulic leak in Work Orders: Foreman email set to seen@example.com.']],
  ]);
  expect((await m.h.pool.query('select depth from core.automation_runs order by id')).rows.map((r) => r.depth)).toEqual([1, 1, 2]);
});

test('an action that cannot be done fails in plain words, and the actions after it are not run', async () => {
  const m = await buildFarm(makeHarness);
  const two = { ...addNet(m), actions: [...addNet(m).actions, { id: '', kind: 'add' as const, tableId: m.units.id, values: [{ fieldId: m.f.unitName, source: { from: 'field' as const, fieldId: m.f.ticket } }] }] };
  const a = await m.automate(m.loads, 'Add net', two);
  // The load's Farm unit is empty: there is no record to change.
  await load(m, '80000', null);
  await m.h.worker.drain();
  expect(await log(m)).toEqual([['Add net', 'failed', null, ['failed: Farm unit is empty on this record, so there was no record to change.']]]);
  expect([(await state(m, a.id)).failed_in_a_row, (await m.store.list(m.ctx, m.units, {})).items.length]).toEqual([1, 2]);
  // A sum past what a number field holds.
  const full = await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'Full', [m.f.inventory]: '999999999999999' });
  await load(m, '80000', full.id);
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Add net', 'failed', null, ['failed: Not changed in Farm Units. Inventory: That number is too large for this field.']]);
  // A field the target table requires, copied from a field that is empty on this record.
  await m.automate(m.orders, 'Close finished', closeDone(m));
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'No machine', [m.f.status]: 'Done' });
  await m.h.worker.drain();
  expect((await log(m))[2]).toEqual(['Close finished', 'failed', null, [
    'done: Changed No machine in Work Orders: Closed on set to 2026-12-10.', 'failed: Not added to Service History. Machine: This field is required.']]);
  // A copied number with more places than a number field keeps is rounded as the database would round it.
  const third = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Third', type: 'formula', config: { expression: '[Hours] / 3' } })).id;
  await m.reload();
  await m.automate(m.orders, 'Copy third', { trigger: { kind: 'changed', fieldIds: [m.f.hours] },
    actions: [{ id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }, { fieldId: m.f.hCost, source: { from: 'field', fieldId: third } }] }] });
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Thirds', [m.f.hours]: '1' });
  await m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '2' });
  await m.h.worker.drain();
  const added = (await m.store.list(m.ctx, m.history, {})).items.at(-1)!;
  expect(await exact(m, m.history, added.id, m.f.hCost)).toBe('0.666667');
});

test('a run whose record is gone is stopped; one whose automation no longer fits its table fails saying which part', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const gone = await load(m, '100');
  await m.store.delete(m.ctx, m.loads, gone.id);
  await m.h.worker.drain();
  expect(await log(m)).toEqual([['Add net', 'stopped', 'Not run: the record it was for no longer exists.', []]]);
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{actions,0,values,0,fieldId}', to_jsonb($2::text)) where id = $1`, [a.id, m.f.net]);
  await load(m, '100');
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Add net', 'failed', 'This automation needs changing before it can run. Action 1, field 1: Choose a field that can be given a value.', []]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(1);
});

test('a run queued without its conditions judged never runs its actions: it fails while the automation is broken, and is stopped once it is mended', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Big loads', { ...addNet(m), filter: { match: 'all', conditions: [{ fieldId: m.f.net, op: 'gt', value: '40000' }] } });
  const mend = (fieldId: string) => m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{filter,conditions,0,fieldId}', to_jsonb($2::text)) where id = $1`, [a.id, fieldId]);
  await mend('00000000-0000-4000-8000-000000000000');
  await load(m, '100');                                                              // a net far below 40,000
  await m.h.worker.drain();
  expect(await log(m)).toEqual([['Big loads', 'failed', 'This automation needs changing before it can run. Condition 1: Choose a field of this table.', []]]);
  await mend(m.f.net);
  await m.h.pool.query(`update core.automation_runs set status = 'queued', finished_at = null, note = null`);   // as Run again leaves it
  await m.h.worker.drain();
  expect(await log(m)).toEqual([['Big loads', 'stopped', 'Not run: the automation was changed before this could run.', []]]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1000');
});

test('a decrease takes the source\'s value from the field, and its words carry that value with its sign; a fixed link is named by its record', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Take net', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'update', linkFieldId: m.f.unit, values: [{ fieldId: m.f.inventory, source: { from: 'decrease', fieldId: m.f.net } }] }] });
  await load(m, '100');                                                              // a Net of -29900
  await m.h.worker.drain();
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('30900');
  expect(await log(m)).toEqual([['Take net', 'done', null, ['done: Changed North 40 in Farm Units: Inventory decreased by -29900.']]]);
  await m.automate(m.orders, 'Machine', { trigger: { kind: 'added' }, actions: [{ id: '', kind: 'update', linkFieldId: null,
    values: [{ fieldId: m.f.machine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }, { fieldId: m.f.hours, source: { from: 'fixed', value: null } }] }] });
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.hours]: '3' });
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Machine', 'done', null, ['done: Changed Leak in Work Orders: Machine set to JD 8245R; Hours set to (empty).']]);
});

test('a run the worker cannot carry out fails as the run\'s own failure, logged with its run, and the worker goes on to the next run', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  await load(m, '100');
  await load(m, '100');
  const errors: unknown[][] = [];
  let calls = 0;
  // Its own store, which fails the first change with a fault of the code and makes the second.
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  const change = store.changeFor.bind(store);
  store.changeFor = (...args) => (++calls === 1 ? Promise.reject(new TypeError('boom')) : change(...args));
  const w = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, store, log: { warn: () => undefined, error: (...args) => { errors.push(args); } } });
  expect(await w.drain()).toBe(2);
  expect(await log(m)).toEqual([
    ['Add net', 'failed', 'Something went wrong running this. Run it again.', []],
    ['Add net', 'done', null, ['done: Changed North 40 in Farm Units: Inventory increased by -29900.']]]);
  expect(errors).toEqual([[{ runId: expect.any(String), err: expect.any(TypeError) }, 'automation run failed unexpectedly']]);
});

test('drain runs one pass at a time: a second call while a pass is going joins it, and a pass that cannot take a run ends without failing', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  for (let n = 0; n < 3; n++) await load(m, '30001');
  expect(await Promise.all([m.h.worker.drain(), m.h.worker.drain()])).toEqual([3, 3]);
  expect(await statuses(m)).toEqual(['done', 'done', 'done']);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1003');
  // A pass that cannot take a run ends, and says why once; it never rejects.
  const warned: unknown[][] = [];
  const down = Object.assign(new Error('the database is not there'), { code: '57P01' });
  const cut = new Worker({ pool: { query: () => Promise.reject(down) } as never, mailer: m.h.mailer, now: () => NOW, store: m.store,
    log: { warn: (...args) => { warned.push(args); }, error: () => undefined } });
  expect(await cut.drain()).toBe(0);
  expect(warned).toEqual([[{ pgCode: '57P01', pgMessage: 'the database is not there' }, 'automation worker could not take a run']]);
});

test('a worker that is not started runs nothing when nudged; started, a nudge starts a pass; stopped, it lets the run in hand finish and takes no other', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  let entered!: () => void;
  const inChange = new Promise<void>((r) => { entered = r; });
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  let gated = true;
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  const change = store.changeFor.bind(store);
  store.changeFor = async (...args) => {
    if (gated) {
      gated = false;
      entered();
      await released;
    }
    return change(...args);
  };
  const w = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, store, log: { warn: () => undefined, error: () => undefined } });
  const runNext = vi.spyOn(w, 'runNext');
  await load(m, '30001');
  await load(m, '30001');
  expect(w.started).toBe(false);
  w.nudge();
  expect(runNext).not.toHaveBeenCalled();
  w.start(3_600_000);
  expect([w.started, runNext.mock.calls.length]).toEqual([true, 1]);              // a pass at once, for what is waiting
  await inChange;
  // Stopping while the first run is in hand: the stop waits for it, and the second run is left for later.
  let stopped = false;
  const stopping = w.stop().then(() => { stopped = true; });
  expect(w.started).toBe(false);
  await new Promise((r) => setImmediate(r));
  expect(stopped).toBe(false);
  release();
  await stopping;
  expect(await statuses(m)).toEqual(['done', 'queued']);
  w.nudge();
  expect(runNext).toHaveBeenCalledTimes(1);
  // Started again, a nudge starts a pass, which a drain joins.
  w.start(3_600_000);
  expect(await w.drain()).toBe(1);
  await load(m, '30001');
  const before = runNext.mock.calls.length;
  w.nudge();
  expect(runNext.mock.calls.length).toBe(before + 1);
  expect(await w.drain()).toBe(1);
  await w.stop();
  expect(await statuses(m)).toEqual(['done', 'done', 'done']);
  runNext.mockRestore();
});

test('an automation deleted while its run is under way: the action\'s write is undone with the run, and nothing is logged as having gone wrong', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await load(m, '80000');
  const errors: unknown[][] = [];
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  const change = store.changeFor.bind(store);
  store.changeFor = async (...args) => {
    await m.h.pool.query('delete from core.automations where id = $1', [a.id]);
    return change(...args);
  };
  const w = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, store, log: { warn: () => undefined, error: (...args) => { errors.push(args); } } });
  expect(await w.drain()).toBe(1);
  expect([await log(m), errors]).toEqual([[], []]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1000');
});
