import type { AutomationInput, RunOutcome } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { automationContext } from '../src/access/context.js';
import { runAgain } from '../src/automations/log.js';
import { runClaimed } from '../src/automations/run.js';
import { tickWindow } from '../src/automations/tick.js';
import { Worker, claimNext, type WorkerDeps } from '../src/automations/worker.js';
import { AppError } from '../src/errors.js';
import type { Mailer } from '../src/mail/mailer.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { NOW, addNet, buildFarm, closeDone, overdue, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const RUN_TOO_DEEP = 'Not run: automations had already set each other off three deep, and a chain stops there.';
const TOO_SLOW = 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.';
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
const quiet = { warn: () => undefined, error: () => undefined };
const depsOf = (m: Farm): WorkerDeps => ({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, store: m.store, log: quiet });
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

test('a run of a paused account is stopped and says why: no record is written and no email sent', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net to inventory', addNet(m));
  await load(m, '80000.1');
  await m.h.pool.query("update core.billing set state = 'paused', paused_why = 'unpaid' where account_id = $1", [m.ctx.accountId]);
  expect(await m.h.worker.drain()).toBe(1);
  const { rows } = await m.h.pool.query('select status, note, outcomes from core.automation_runs');
  expect(rows).toEqual([{ status: 'stopped', note: 'This account is paused, so the automation did not run.', outcomes: [] }]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1000');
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

test('a save refused because an automation changed the record since it was read says an automation did; one refused for a person\'s change says someone else did', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished work orders', closeDone(m));
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Hydraulic leak', [m.f.machine]: m.r.jd.id, [m.f.status]: 'Open', [m.f.hours]: '6' });
  const done = await m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.status]: 'Done' });
  await m.h.worker.drain();                                                           // Closed on is set: the record is one version on
  const save = (version: number, hours: string) => m.h.app.inject({ method: 'PATCH', url: `/api/tables/${m.orders.id}/records/${order.id}`,
    headers: { cookie: m.cookie }, payload: { version, values: { [m.f.hours]: hours } } });
  const byAutomation = await save(done.version, '7');
  expect([byAutomation.statusCode, byAutomation.json()]).toEqual([409, { error: { code: 'conflict', message: 'An automation changed this record after you opened it.' } }]);
  // The person's own save from the version they read now, then a second save from before it: someone else.
  const now = await m.store.get(m.ctx, m.orders, order.id);
  expect((await save(now.version, '8')).statusCode).toBe(200);
  const byPerson = await save(now.version, '9');
  expect([byPerson.statusCode, byPerson.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' } }]);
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
  try {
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
  } finally {
    release();
    await w.stop();
    runNext.mockRestore();
  }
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

test('twenty failed runs in a row turn an automation off, saying why; a run that is done starts the count again', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  for (let n = 0; n < 19; n++) await load(m, '100', null);
  await m.h.worker.drain();
  expect(await state(m, a.id)).toEqual({ enabled: true, off_reason: null, failed_in_a_row: 19 });
  await load(m, '100');
  await m.h.worker.drain();
  expect((await state(m, a.id)).failed_in_a_row).toBe(0);
  for (let n = 0; n < 20; n++) await load(m, '100', null);
  await m.h.worker.drain();
  expect(await state(m, a.id)).toEqual({ enabled: false, off_reason: 'failures', failed_in_a_row: 20 });
  // Off, it is set off by nothing; a run queued before it went off says so and is not a failure.
  await load(m, '100');
  expect(await m.h.worker.drain()).toBe(0);
  await m.h.pool.query('update core.automations set enabled = true where id = $1', [a.id]);
  await load(m, '100');
  await m.h.pool.query('update core.automations set enabled = false where id = $1', [a.id]);
  await m.h.worker.drain();
  expect((await log(m)).at(-1)).toEqual(['Add net', 'stopped', 'Not run: the automation was turned off before this could run.', []]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(20);
});

test('only failures of the automation\'s or the record\'s own making count toward turning it off: twenty busy failures leave it on, twenty of the record\'s still turn it off', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  for (let n = 0; n < 20; n++) await load(m, '100');
  // Each run on its last try, and the record busy every time.
  await m.h.pool.query('update core.automation_runs set tries = 2');
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  store.readExact = () => Promise.reject(new AppError('busy', TOO_SLOW));
  expect(await new Worker({ ...depsOf(m), store }).drain()).toBe(20);
  expect(new Set((await log(m)).map((r) => `${r[1]}: ${r[2]}`))).toEqual(new Set([`failed: ${TOO_SLOW}`]));
  expect(await state(m, a.id)).toEqual({ enabled: true, off_reason: null, failed_in_a_row: 0 });
  // A busy failure neither adds to the count nor starts it again.
  await load(m, '100', null);
  await m.h.worker.drain();
  await load(m, '100');
  await m.h.pool.query(`update core.automation_runs set tries = 2 where status = 'queued'`);
  await new Worker({ ...depsOf(m), store }).drain();
  expect((await state(m, a.id)).failed_in_a_row).toBe(1);
  for (let n = 0; n < 19; n++) await load(m, '100', null);
  await m.h.worker.drain();
  expect(await state(m, a.id)).toEqual({ enabled: false, off_reason: 'failures', failed_in_a_row: 20 });
});

test('a run left running by a server that stopped is taken again after ten minutes, and what it had done is not done twice', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const made = await load(m, '80000.1');
  // The first delivery: claimed, its one action's write committed, and then the server stopped before the result was written.
  const run = (await claimNext(m.h.pool))!;
  const stored = (await m.h.pool.query('select definition from core.automations where id = $1', [a.id])).rows[0].definition;
  await m.store.changeFor(automationContext(m.ctx.accountId, m.appId, a.id), m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '50000.1' } },
    { runId: run.id, actionId: stored.actions[0].id, automationId: a.id, depth: 1, forRecord: { tableId: m.loads.id, recordId: made.id } });
  expect([run.tries, await m.h.worker.drain()]).toEqual([1, 0]);                       // claimed a moment ago: it is left alone
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '9 minutes'`);
  expect(await m.h.worker.drain()).toBe(0);
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '11 minutes'`);
  expect(await m.h.worker.drain()).toBe(1);
  expect(await log(m)).toEqual([['Add net', 'done', null, ['done: Already done on an earlier try.']]]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('51000.1');
});

test('two workers at once, 40 runs: each run is run once', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  for (let n = 0; n < 40; n++) await load(m, '30001');
  const second = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined },
    store: new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  const ran = await Promise.all([m.h.worker.drain(), second.drain()]);
  expect(ran[0]! + ran[1]!).toBe(40);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1040');
  expect((await log(m)).every((r) => r[1] === 'done')).toBe(true);
});

test('two automations that set each other off stop three deep, and the fourth is in the log as stopped', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Order to history', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }] }] });
  await m.automate(m.history, 'History to order', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'add', tableId: m.orders.id, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'Again' } }] }] });
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'First' });
  expect(await m.h.worker.drain()).toBe(3);
  expect((await m.h.pool.query('select a.name, r.status, r.depth, r.note from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id')).rows).toEqual([
    { name: 'Order to history', status: 'done', depth: 1, note: null }, { name: 'History to order', status: 'done', depth: 2, note: null },
    { name: 'Order to history', status: 'done', depth: 3, note: null },
    { name: 'History to order', status: 'stopped', depth: 4, note: 'Not run: automations had already set each other off three deep, and a chain stops there.' }]);
  expect([(await m.store.list(m.ctx, m.orders, {})).items.length, (await m.store.list(m.ctx, m.history, {})).items.length]).toEqual([2, 2]);
});

test('a run that meets a busy database waits and is tried again, three times in all; a fault of the code fails it in plain words and is logged', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await load(m, '100');
  const holder = await m.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(m.ctx.accountId, m.units.id)} in access exclusive mode`);
    // Only the runs' statements are limited, and to a second, which nothing but the wait for the lock comes near.
    await m.h.limitStatements(1000);
    for (const tries of [1, 2]) {
      expect(await m.h.worker.drain()).toBe(1);
      const row = (await m.h.pool.query(`select status, tries, run_after > now() as waits, outcomes from core.automation_runs`)).rows[0];
      expect(row).toEqual({ status: 'queued', tries, waits: true, outcomes: [] });
      expect(await m.h.worker.drain()).toBe(0);                                        // not due yet
      await m.h.pool.query('update core.automation_runs set run_after = now()');
    }
    await m.h.worker.drain();
  } finally {
    await m.h.limitStatements(null);
    await holder.query('rollback');
    holder.release();
  }
  expect(await log(m)).toEqual([['Add net', 'failed', TOO_SLOW, []]]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(0);                    // busy is not the automation's doing

  const errors: unknown[][] = [];
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  store.changeFor = () => Promise.reject(new TypeError('boom'));
  const faulty = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, store, log: { warn: () => undefined, error: (...args) => { errors.push(args); } } });
  await load(m, '100');
  await faulty.drain();
  expect((await log(m))[1]).toEqual(['Add net', 'failed', 'Something went wrong running this. Run it again.', []]);
  expect(errors).toEqual([[{ runId: expect.any(String), err: expect.any(TypeError) }, 'automation run failed unexpectedly']]);
});

test('busy met inside an action: the run waits 30 seconds a try with what was done kept, is not counted as failed, and after three tries fails that action in the store\'s words', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Close finished', closeDone(m));
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.machine]: m.r.jd.id, [m.f.status]: 'Done', [m.f.hours]: '6' });
  const closed = 'done: Changed Leak in Work Orders: Closed on set to 2026-12-10.';
  const holder = await m.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(m.ctx.accountId, m.history.id)} in access exclusive mode`);
    await m.h.limitStatements(1000);
    for (const tries of [1, 2]) {
      // The database's clock before and after the try: the wait was set from a moment between the two, however long the try took.
      const before = (await m.h.pool.query(`select now()::text as at`)).rows[0].at as string;
      expect(await m.h.worker.drain()).toBe(1);
      const row = (await m.h.pool.query(
        `select status, tries, run_after - make_interval(secs => $2::int) between $1::timestamptz and now() as waits, claimed_at, outcomes from core.automation_runs`,
        [before, 30 * tries])).rows[0];
      expect([row.status, row.tries, row.waits, row.claimed_at, row.outcomes.map((o: RunOutcome) => `${o.status}: ${o.text}`)])
        .toEqual(['queued', tries, true, null, [closed]]);
      expect((await state(m, a.id)).failed_in_a_row).toBe(0);
      await m.h.pool.query('update core.automation_runs set run_after = now()');
    }
    expect(await m.h.worker.drain()).toBe(1);
  } finally {
    await m.h.limitStatements(null);
    await holder.query('rollback');
    holder.release();
  }
  expect(await log(m)).toEqual([['Close finished', 'failed', null, [closed, `failed: ${TOO_SLOW}`]]]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(0);
  // The order was closed once, on the first try.
  expect((await m.store.get(m.ctx, m.orders, order.id)).version).toBe(2);
  expect((await m.store.list(m.ctx, m.history, {})).items).toHaveLength(0);
});

test('the three loops the check lets through each stop: an automation that changes its own record once, one that adds to its own table three deep, two tables that change each other three deep', async () => {
  const runs = async (m: Farm) => (await m.h.pool.query('select a.name, r.status, r.depth, r.note from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id'))
    .rows.map((r) => [r.name, r.status, r.depth, r.note]);
  // Its own record: its own write does not set it off again.
  const own = await buildFarm(makeHarness);
  await own.automate(own.loads, 'Add tare', { trigger: { kind: 'changed', fieldIds: [own.f.gross] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: own.f.gross, source: { from: 'increase', fieldId: own.f.tare } }] }] });
  const made = await load(own, '80000');
  await own.store.update(own.ctx, own.loads, made.id, made.version, { [own.f.gross]: '90000' });
  expect(await own.h.worker.drain()).toBe(1);
  expect(await runs(own)).toEqual([['Add tare', 'done', 1, null]]);
  expect(await exact(own, own.loads, made.id, own.f.gross)).toBe('120000');

  // Its own table: each record it adds sets it off one deeper, and the fourth is stopped.
  const table = await buildFarm(makeHarness);
  await table.automate(table.history, 'History again', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'add', tableId: table.history.id, values: [{ fieldId: table.f.hMachine, source: { from: 'fixed', value: { id: table.r.jd.id, label: null } } }] }] });
  await table.store.create(table.ctx, table.history, { [table.f.hMachine]: table.r.jd.id });
  expect(await table.h.worker.drain()).toBe(3);
  expect(await runs(table)).toEqual([
    ['History again', 'done', 1, null], ['History again', 'done', 2, null], ['History again', 'done', 3, null],
    ['History again', 'stopped', 4, RUN_TOO_DEEP]]);
  expect((await table.store.list(table.ctx, table.history, {})).items).toHaveLength(4);

  // Two tables: a load changes its farm unit, which changes its last load, which changes the farm unit again, and there it stops.
  const two = await buildFarm(makeHarness);
  const truck = await load(two, '80000');
  const lastLoad = (await addField(two.h.pool, two.ctx, two.units.id, { name: 'Last load', type: 'link', config: { targetTableId: two.loads.id } })).id;
  await two.reload();
  await two.store.update(two.ctx, two.units, two.r.north.id, two.r.north.version, { [lastLoad]: truck.id });
  await two.automate(two.loads, 'X', { trigger: { kind: 'changed', fieldIds: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: two.f.unit, values: [{ fieldId: two.f.inventory, source: { from: 'increase', fieldId: two.f.gross } }] }] });
  await two.automate(two.units, 'Y', { trigger: { kind: 'changed', fieldIds: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: lastLoad, values: [{ fieldId: two.f.gross, source: { from: 'increase', fieldId: two.f.inventory } }] }] });
  await two.store.update(two.ctx, two.loads, truck.id, truck.version, { [two.f.gross]: '90000' });
  expect(await two.h.worker.drain()).toBe(3);
  expect(await runs(two)).toEqual([['X', 'done', 1, null], ['Y', 'done', 2, null], ['X', 'done', 3, null], ['Y', 'stopped', 4, RUN_TOO_DEEP]]);
  // 1000 + 90000; 90000 + 91000; 91000 + 181000.
  expect([await exact(two, two.units, two.r.north.id, two.f.inventory), await exact(two, two.loads, truck.id, two.f.gross)]).toEqual(['272000', '181000']);
});


test('a delivery whose run was taken again meanwhile writes nothing: neither its result nor the count of failed runs', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await load(m, '100', null);                                                          // no farm unit: the run fails
  const slow = (await claimNext(m.h.pool))!;
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '11 minutes'`);
  const again = (await claimNext(m.h.pool))!;
  expect([again.id, slow.tries, again.tries]).toEqual([slow.id, 1, 2]);
  await runClaimed(depsOf(m), slow);
  expect((await m.h.pool.query('select status, tries, note, outcomes from core.automation_runs')).rows).toEqual([{ status: 'running', tries: 2, note: null, outcomes: [] }]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(0);
  await runClaimed(depsOf(m), again);
  expect(await log(m)).toEqual([['Add net', 'failed', null, ['failed: Farm unit is empty on this record, so there was no record to change.']]]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(1);
  // A delivery that was overtaken and met busy does not put the run back to wait either.
  await m.h.pool.query(`update core.automation_runs set status = 'running', claimed_at = now() - interval '11 minutes', note = null, finished_at = null`);
  const third = (await claimNext(m.h.pool))!;
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  store.readExact = () => Promise.reject(new AppError('busy', TOO_SLOW));
  await runClaimed({ ...depsOf(m), store }, slow);
  expect((await m.h.pool.query('select status, tries from core.automation_runs')).rows).toEqual([{ status: 'running', tries: third.tries }]);
});

/**
 * A delivery overtaken by Run again: `slow` takes the run, is left behind past the claim's limit, a second delivery takes
 * it and fails it (with `failing`), it is run again, and a third delivery has it now, on its first try as `slow` was.
 */
async function overtakenByRunAgain(m: Farm, failing: Partial<WorkerDeps> = {}) {
  const slow = (await claimNext(m.h.pool))!;
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '11 minutes' where id = $1`, [slow.id]);
  const second = (await claimNext(m.h.pool))!;
  await runClaimed({ ...depsOf(m), ...failing }, second);
  await runAgain(m.h.pool, m.store, m.ctx, slow.id, m.h.outbox);
  const third = (await claimNext(m.h.pool))!;
  expect([third.id, slow.tries, third.tries, slow.attempt, third.attempt]).toEqual([slow.id, 1, 1, 1, 2]);
  const row = async () => (await m.h.pool.query('select status, tries, attempt, note, outcomes from core.automation_runs where id = $1', [slow.id])).rows[0];
  return { slow, row, held: { status: 'running', tries: 1, attempt: 2, note: null, outcomes: [] } };
}

test('a delivery overtaken by Run again writes nothing: not its result, not a put-back, not the records a finding run queues, not an email', async () => {
  // Its result.
  const result = await buildFarm(makeHarness);
  const a = await result.automate(result.loads, 'Add net', addNet(result));
  await load(result, '100', null);                                                     // no farm unit: every delivery fails
  const r = await overtakenByRunAgain(result);
  await runClaimed(depsOf(result), r.slow);
  expect([await r.row(), (await state(result, a.id)).failed_in_a_row]).toEqual([r.held, 1]);

  // A put-back after busy.
  const back = await buildFarm(makeHarness);
  await back.automate(back.loads, 'Add net', addNet(back));
  await load(back, '100', null);
  const b = await overtakenByRunAgain(back);
  const busy = new RecordStore(back.h.pool, authorize, { watch: back.h.outbox, now: () => NOW });
  busy.readExact = () => Promise.reject(new AppError('busy', TOO_SLOW));
  await runClaimed({ ...depsOf(back), store: busy }, b.slow);
  expect(await b.row()).toEqual(b.held);

  // The records a run that finds them queues.
  const finding = await buildFarm(makeHarness);
  await finding.automate(finding.orders, 'Overdue', overdue(finding));
  await finding.store.create(finding.ctx, finding.orders, { [finding.f.title]: 'Leak', [finding.f.status]: 'Open', [finding.f.due]: '2026-12-01' });
  await tickWindow(finding.h.pool, quiet, new Date('2026-12-10T13:59:00Z'), NOW);
  const refusing = new RecordStore(finding.h.pool, authorize, { watch: finding.h.outbox, now: () => NOW });
  refusing.matching = () => Promise.reject(new AppError('invalid', 'Not this time.'));
  const f = await overtakenByRunAgain(finding, { store: refusing });
  await runClaimed(depsOf(finding), f.slow);
  expect([await f.row(), (await finding.h.pool.query('select count(*)::int as n from core.automation_runs where record_id is not null')).rows[0].n]).toEqual([f.held, 0]);

  // An email.
  const mailing = await buildFarm(makeHarness);
  await mailing.automate(mailing.orders, 'Mail', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'a@example.com' }], subject: 'New', body: 'New.' }] });
  await mailing.store.create(mailing.ctx, mailing.orders, { [mailing.f.title]: 'Leak' });
  const refused: Mailer = { send: () => Promise.reject(new Error('no')) };
  const e = await overtakenByRunAgain(mailing, { mailer: refused });
  const before = mailing.h.mailer.sent.length;
  await runClaimed(depsOf(mailing), e.slow);
  expect([await e.row(), mailing.h.mailer.sent.length - before]).toEqual([e.held, 0]);
  expect((await mailing.h.pool.query('select sent from core.automation_mail')).rows).toEqual([{ sent: 0 }]);
});

test('a run taken again drops what failed and keeps what its actions did: one outcome an action, in the automation\'s order, also when it is stopped before its actions', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', closeDone(m));
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'No machine', [m.f.status]: 'Done' });
  await m.h.worker.drain();
  const closed = 'done: Changed No machine in Work Orders: Closed on set to 2026-12-10.';
  expect(await log(m)).toEqual([['Close finished', 'failed', null, [closed, 'failed: Not added to Service History. Machine: This field is required.']]]);
  const stored = async () => (await m.h.pool.query<{ outcomes: RunOutcome[] }>('select outcomes from core.automation_runs')).rows[0]!.outcomes.map((o) => o.status);
  // Queued again with its failed outcome still stored, as a run put back by hand would be: taking it drops that outcome.
  await m.h.pool.query(`update core.automation_runs set status = 'queued', finished_at = null`);
  await m.h.pool.query(`update core.automations set enabled = false`);
  const run = (await claimNext(m.h.pool))!;
  expect([run.outcomes.map((o) => o.status), await stored()]).toEqual([['done'], ['done']]);
  await runClaimed(depsOf(m), run);
  expect(await log(m)).toEqual([['Close finished', 'stopped', 'Not run: the automation was turned off before this could run.', [closed]]]);
  // Mended and on: the add is made, and the close is not made again.
  const now = await m.store.get(m.ctx, m.orders, order.id);
  await m.store.update(m.ctx, m.orders, order.id, now.version, { [m.f.machine]: m.r.jd.id, [m.f.hours]: '6' });
  await m.h.pool.query(`update core.automations set enabled = true`);
  await m.h.pool.query(`update core.automation_runs set status = 'queued', finished_at = null, note = null`);
  expect(await m.h.worker.drain()).toBe(1);
  expect(await log(m)).toEqual([['Close finished', 'done', null, [closed, 'done: Added 570 to Service History.']]]);
  expect((await m.store.get(m.ctx, m.orders, order.id)).version).toBe(now.version + 1);
});

test('a run queued just as a pass finds nothing left to take is run by that pass, not left for the next poll', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const w = new Worker(depsOf(m));
  const runNext = w.runNext.bind(w);
  let queueOne = true;
  const spy = vi.spyOn(w, 'runNext').mockImplementation(async () => {
    const took = await runNext();
    // The run is queued, and the worker nudged, after the pass's claim found nothing and before the pass ends.
    if (!took && queueOne) {
      queueOne = false;
      await load(m, '30001');
      w.nudge();
    }
    return took;
  });
  try {
    w.start(3_600_000);
    expect(await w.drain()).toBe(1);
  } finally {
    await w.stop();
    spy.mockRestore();
  }
  expect(await statuses(m)).toEqual(['done']);
});
