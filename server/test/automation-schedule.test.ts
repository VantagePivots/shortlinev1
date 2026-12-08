import { authorize } from '../src/access/authorize.js';
import { makeAutomations } from '../src/automations/start.js';
import { tick, tickWindow } from '../src/automations/tick.js';
import { listRuns } from '../src/automations/log.js';
import { Worker } from '../src/automations/worker.js';
import { AppError } from '../src/errors.js';
import { RecordStore } from '../src/records/store.js';
import { qualified } from '../src/tenant/names.js';
import { NOW, buildFarm, overdue, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined, error: () => undefined };
const at = (iso: string) => new Date(iso);
/** Every run, oldest first: its automation, record, due day, status and note. */
const rows = async (m: Farm) => (await m.h.pool.query(
  `select a.name, r.record_id::text as record, r.due_key, r.event, r.status, r.note, r.cause_run_id is not null as caused from core.automation_runs r
     join core.automations a on a.id = r.automation_id order by r.id`)).rows;
const order = (m: Farm, title: string, status: string, due: string | null) =>
  m.store.create(m.ctx, m.orders, { [m.f.title]: title, [m.f.machine]: m.r.jd.id, [m.f.status]: status, ...(due ? { [m.f.due]: due } : {}) });

test('each morning at 06:00 the overdue work orders that are not done are emailed, one run and one email for each, and the log says how many were found', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue work orders', overdue(m));
  const late = await order(m, 'Hydraulic leak', 'Open', '2026-12-09');
  const later = await order(m, 'Seat cushion', 'Waiting', '2026-11-30');
  await order(m, 'Tyres', 'Done', '2026-12-01');
  await order(m, 'Filter', 'Open', '2026-12-10');                                     // due today: not overdue yet
  await order(m, 'No date', 'Open', null);
  await m.h.pool.query(`update core.automations set failed_in_a_row = 5 where id = $1`, [a.id]);
  const before = m.h.mailer.sent.length;
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toEqual({ queued: 1 });
  // The run that finds the records is run alone first: it queues one run for each, and is neither a failure nor a success of the automation.
  expect(await m.h.worker.runNext()).toBe(true);
  expect(await rows(m)).toEqual([
    { name: 'Overdue work orders', record: null, due_key: '2026-12-10', event: 'schedule', status: 'done', note: null, caused: false },
    { name: 'Overdue work orders', record: late.id, due_key: '2026-12-10', event: 'schedule', status: 'queued', note: null, caused: true },
    { name: 'Overdue work orders', record: later.id, due_key: '2026-12-10', event: 'schedule', status: 'queued', note: null, caused: true }]);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(5);
  expect(await m.h.worker.drain()).toBe(2);
  expect(m.h.mailer.sent.slice(before)).toEqual([
    { to: 'foreman@example.com', fromName: 'Test Farm', subject: 'Overdue: Hydraulic leak',
      text: 'Machine: JD 8245R\nDue: 2026-12-09\n\nSent by the automation "Overdue work orders" in the Farm app.' },
    { to: 'foreman@example.com', fromName: 'Test Farm', subject: 'Overdue: Seat cushion',
      text: 'Machine: JD 8245R\nDue: 2026-11-30\n\nSent by the automation "Overdue work orders" in the Farm app.' }]);
  const log = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs;
  expect(log.map((r) => [r.record?.label ?? null, r.status, r.outcomes.map((o) => o.text)])).toEqual([
    ['Seat cushion', 'done', ['Sent to foreman@example.com.']], ['Hydraulic leak', 'done', ['Sent to foreman@example.com.']],
    [null, 'done', ['2 records matched. Each has a run of its own.']]]);
  // The same morning ticked again finds nothing new to queue; the clock is where the tick left it.
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toEqual({ queued: 0 });
  expect((await m.h.pool.query('select ticked_at from core.automation_clock')).rows[0].ticked_at).toEqual(NOW);
  // Next morning with nothing overdue any more: the run says none matched.
  for (const o of [late, later]) await m.store.update(m.ctx, m.orders, o.id, 1, { [m.f.status]: 'Done' });
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-11T13:59:00Z'), at('2026-12-11T14:00:00Z'))).toBe(1);
  await m.h.worker.drain();
  expect((await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!.outcomes.map((o) => o.text)).toEqual(['No records matched.']);
  expect(m.h.mailer.sent.length).toBe(before + 2);
});

test('a date arrives: two days before Due at 06:00, for the records due that day that meet the conditions; a date changed gets a run of its own', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Due soon', { ...overdue(m), trigger: { kind: 'date', fieldId: m.f.due, days: -2, at: '06:00' },
    filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'isNot', value: 'Done' }] } });
  const soon = await order(m, 'Belt', 'Open', '2026-12-12');
  await order(m, 'Done already', 'Done', '2026-12-12');
  const later = await order(m, 'Filter', 'Open', '2026-12-13');
  const morning = async (day: string) => {
    await tickWindow(m.h.pool, quiet, at(`${day}T13:59:00Z`), at(`${day}T14:00:00Z`));
    await m.h.worker.drain();
    return (await rows(m)).filter((r) => r.record !== null).map((r) => [r.record, r.due_key]);
  };
  expect(await morning('2026-12-10')).toEqual([[soon.id, '2026-12-10']]);
  expect(await morning('2026-12-11')).toEqual([[soon.id, '2026-12-10'], [later.id, '2026-12-11']]);
  // Belt is put off to the 14th: on the 12th it is two days before its Due again, and runs again.
  await m.store.update(m.ctx, m.orders, soon.id, 1, { [m.f.due]: '2026-12-14' });
  expect((await morning('2026-12-12')).slice(2)).toEqual([[soon.id, '2026-12-12']]);
  expect(m.h.mailer.sent.slice(-3).map((s) => s.subject)).toEqual(['Overdue: Belt', 'Overdue: Filter', 'Overdue: Belt']);
});

test('a schedule that runs once with no record runs its actions once; one that matches more than 1,000 records runs the first 1,000 and says so', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'First of the month', { trigger: { kind: 'schedule', repeat: { every: 'month', day: 10 }, at: '06:00', each: false }, actions: [
    { id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'Read the meters', body: 'It is the tenth.' },
    { id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }, { fieldId: m.f.hDay, source: { from: 'today' } }] }] });
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW)).toBe(1);
  expect(await m.h.worker.drain()).toBe(1);
  expect((await listRuns(m.h.pool, m.store, m.ctx, {})).runs.map((r) => [r.record, r.status, r.outcomes.map((o) => o.text)])).toEqual([
    [null, 'done', ['Sent to office@example.com.', expect.stringMatching(/^Added .+ to Service History\.$/)]]]);
  expect(m.h.mailer.sent.at(-1)).toMatchObject({ subject: 'Read the meters', text: 'It is the tenth.\n\nSent by the automation "First of the month" in the Farm app.' });
  expect((await m.store.list(m.ctx, m.history, {})).items.map((r) => r.values[m.f.hDay])).toEqual(['2026-12-10']);

  const every = await m.automate(m.units, 'Every unit', { trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.inventory, source: { from: 'fixed', value: '0' } }] }] });
  await m.h.pool.query(`insert into ${qualified(m.ctx.accountId, m.units.id)} (created_by, updated_by) select $1, $1 from generate_series(1, 1000)`, [m.ctx.userId]);   // 1,002 with the two there
  await tickWindow(m.h.pool, quiet, at('2026-12-11T13:59:00Z'), at('2026-12-11T14:00:00Z'), m.appId);
  await m.h.worker.runNext();
  const found = (await m.h.pool.query(`select status, note, outcomes from core.automation_runs where automation_id = $1 and record_id is null`, [every.id])).rows[0];
  expect([found.status, found.note, found.outcomes.map((o: { text: string }) => o.text)]).toEqual([
    'stopped', 'More than 1,000 records matched, so only the first 1,000 were run.', ['1,000 records matched. Each has a run of its own.']]);
  expect((await m.h.pool.query(`select count(*)::int as n from core.automation_runs where automation_id = $1 and record_id is not null`, [every.id])).rows[0].n).toBe(1000);
  // Changed to another trigger before its run was taken: the run it left is stopped, saying so.
  await m.h.pool.query(`delete from core.automation_runs where automation_id = $1`, [every.id]);
  await tickWindow(m.h.pool, quiet, at('2026-12-12T13:59:00Z'), at('2026-12-12T14:00:00Z'), m.appId);
  await m.h.pool.query(`update core.automations set trigger_kind = 'added', definition = jsonb_set(definition, '{trigger}', '{"kind":"added"}') where id = $1`, [every.id]);
  await m.h.worker.runNext();
  expect((await m.h.pool.query(`select status, note from core.automation_runs where automation_id = $1`, [every.id])).rows).toEqual([
    { status: 'stopped', note: 'Not run: the automation was changed before this could run.' }]);
});

test('a server process ticks when it starts and its worker runs what the tick queued; the dev route ticks a window for one app', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await order(m, 'Hydraulic leak', 'Open', '2026-12-09');
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: quiet });
  automations.start();
  try {
    // Nothing here calls the tick or the worker: the test waits for the process's own first pass.
    await vi.waitFor(async () => expect((await rows(m)).map((r) => r.status)).toEqual(['done', 'done']), { timeout: 15_000 });
  } finally {
    await automations.stop();
  }
  expect(m.h.mailer.sent.at(-1)).toMatchObject({ subject: 'Overdue: Hydraulic leak' });
  const body = { appId: m.appId, from: '2026-12-11T13:59:00Z', to: '2026-12-11T14:00:00Z' };
  const ticked = await m.h.app.inject({ method: 'POST', url: '/api/dev/automations/tick', headers: { cookie: m.cookie }, payload: body });
  expect([ticked.statusCode, ticked.json()]).toEqual([200, { queued: 1 }]);
  expect((await m.h.app.inject({ method: 'POST', url: '/api/dev/automations/tick', payload: { ...body, from: 'yesterday' } })).statusCode).toBe(422);
}, 60_000);

test('a run that finds its records and fails is a failed run of its automation, counted as one', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue', overdue(m));
  await order(m, 'Hydraulic leak', 'Open', '2026-12-09');
  await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW);
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  store.matching = () => Promise.reject(new AppError('invalid', 'This automation needs changing before it can run.', { 'filter.0': "Records can't be filtered by this field" }));
  await new Worker({ pool: m.h.pool, mailer: m.h.mailer, store, now: () => NOW, log: quiet }).drain();
  expect(await rows(m)).toEqual([{ name: 'Overdue', record: null, due_key: '2026-12-10', event: 'schedule', status: 'failed',
    note: "This automation needs changing before it can run. Condition 1: Records can't be filtered by this field.", caused: false }]);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(1);
});

test('the dev route ticks only a window it can read: an app\'s id, and two instants of days the calendar has, the first not after the second', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  const ask = (payload: object) => m.h.app.inject({ method: 'POST', url: '/api/dev/automations/tick', headers: { cookie: m.cookie }, payload });
  const body = { appId: m.appId, from: '2026-12-11T13:59:00Z', to: '2026-12-11T14:00:00Z' };
  const unreadable = { error: { code: 'invalid', message: 'That request could not be read' } };
  for (const wrong of [{ appId: 'x' }, { appId: undefined }, { from: '2026-02-30T13:59:00Z' }, { to: '2026-12-11T24:00:00Z' }, { from: '2026-12-11T14:01:00Z' }]) {
    const res = await ask({ ...body, ...wrong });
    expect([wrong, res.statusCode, res.json()]).toEqual([wrong, 422, unreadable]);
  }
  expect(await rows(m)).toEqual([]);
  expect((await ask({ ...body, from: body.to })).json()).toEqual({ queued: 0 });          // an empty window is a window
  expect((await ask(body)).json()).toEqual({ queued: 1 });
  const plain = await makeHarness({ devMode: false });
  expect((await plain.app.inject({ method: 'POST', url: '/api/dev/automations/tick', payload: body })).statusCode).toBe(404);
});
