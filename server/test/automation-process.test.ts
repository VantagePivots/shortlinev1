import type { RunPage } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { makeAutomations } from '../src/automations/start.js';
import { RecordStore } from '../src/records/store.js';
import { NOW, addNet, buildFarm, person } from './farm.js';
import { trackHarnesses } from './harness.js';

// The tick and the sweep as the process calls them: as they are, unless a test stands in for them to count its calls.
const timed = vi.hoisted(() => ({ tick: null as null | (() => Promise<null>), sweep: null as null | (() => Promise<number>) }));
vi.mock('../src/automations/tick.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/automations/tick.js')>();
  return {
    ...actual,
    tick: (...args: Parameters<typeof actual.tick>) => (timed.tick ? timed.tick() : actual.tick(...args)),
    sweepRuns: (...args: Parameters<typeof actual.sweepRuns>) => (timed.sweep ? timed.sweep() : actual.sweepRuns(...args)),
  };
});

const makeHarness = trackHarnesses();

test('the log and Run again over HTTP, for those who may design the app; the dev route runs what is waiting; no worker runs by itself in a harness', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string, payload?: object) =>
    m.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const call = as(m.cookie);
  const values = { [m.f.ticket]: 'T-1', [m.f.gross]: '100', [m.f.tare]: '40' };
  expect((await call('POST', `/api/tables/${m.loads.id}/records`, { values })).statusCode).toBe(201);
  const runs = `/api/apps/${m.appId}/automation-runs`;
  const waiting = (await call('GET', `${runs}?result=waiting`)).json() as RunPage;
  expect([m.h.worker.started, waiting.runs.map((r) => r.status)]).toEqual([false, ['queued']]);
  const settled = await call('POST', '/api/dev/automations/settle', { appId: m.appId });
  expect([settled.statusCode, settled.json()]).toEqual([200, { ran: 1 }]);
  const failed = ((await call('GET', `${runs}?result=failed`)).json() as RunPage).runs[0]!;
  expect(failed.outcomes).toEqual([{ actionId: expect.any(String), status: 'failed', text: 'Farm unit is empty on this record, so there was no record to change.' }]);
  const record = (await m.store.list(m.ctx, m.loads, {})).items[0]!;
  await m.store.update(m.ctx, m.loads, record.id, record.version, { [m.f.unit]: m.r.north.id });
  const again = await call('POST', `/api/automation-runs/${failed.id}/again`);
  expect([again.statusCode, again.json().status]).toEqual([200, 'queued']);
  await call('POST', '/api/dev/automations/settle', { appId: m.appId });
  expect(((await call('GET', runs)).json() as RunPage).runs.map((r) => [r.id, r.status])).toEqual([[failed.id, 'done']]);
  const bad = await call('GET', `${runs}?result=broken`);
  expect([bad.statusCode, bad.json()]).toEqual([422, { error: { code: 'invalid', message: 'Choose an automation of this app and a result' } }]);

  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const NO_DESIGN = { code: 'forbidden', message: "You don't have access to this app" };
  const SEEING = { code: 'forbidden', message: 'You are seeing this app as a role, so nothing can be changed.' };
  const one = `/api/automation-runs/${failed.id}`;
  expect((await call('GET', one)).json()).toMatchObject({ id: failed.id, status: 'done', attempt: 2 });
  const stranger = as((await m.h.signUpVerified()).cookie);
  const nobody = as((await person(m, 'nobody@example.com')).cookie);
  const holder = await person(m, 'member@example.com', { name: 'Crew', tables: { [m.loads.id]: { add: true, change: true } } });
  const member = as(holder.cookie);
  const seeing = (method: 'GET' | 'POST', url: string) => m.h.app.inject({ method, url, headers: { cookie: m.cookie, 'x-shortline-see-as': `${m.appId}/${holder.roleId}` } });
  for (const [method, url] of [['GET', runs], ['POST', `${one}/again`]] as const) {
    const other = await stranger(method, url);
    expect([method, other.statusCode, other.json()]).toEqual([method, 404, notFound]);
    expect([method, (await nobody(method, url)).body]).toEqual([method, other.body]);
    // The log is refused to a role holder; one run, read or run again, is not found to them.
    const theirs = await member(method, url);
    expect([method, theirs.statusCode, theirs.body]).toEqual(method === 'GET' ? [method, 403, JSON.stringify({ error: NO_DESIGN })] : [method, 404, other.body]);
    expect([method, (await seeing(method, url)).json().error]).toEqual([method, method === 'GET' ? NO_DESIGN : SEEING]);
    expect((await as()(method, url)).statusCode).toBe(401);
  }
  // One run by its id is never refused, only not found: to a stranger, a person with no place, a role holder and a designer seeing as the role alike.
  const gone = (await call('GET', '/api/automation-runs/999999')).body;
  for (const res of [await stranger('GET', one), await nobody('GET', one), await member('GET', one), await seeing('GET', one), await call('GET', '/api/automation-runs/abc')]) {
    expect([res.statusCode, res.body]).toEqual([404, gone]);
  }
  for (const id of ['abc', '999999']) expect((await call('POST', `/api/automation-runs/${id}/again`)).json()).toEqual(notFound);
  // Nothing any of them asked changed the run.
  expect((await call('GET', one)).json()).toMatchObject({ id: failed.id, status: 'done', attempt: 2 });
  const plain = await makeHarness({ devMode: false });
  expect((await plain.app.inject({ method: 'POST', url: '/api/dev/automations/settle', payload: { appId: m.appId } })).statusCode).toBe(404);
});

test('Run again over HTTP tells the app\'s worker at once, and settle answers busy, saying so, while a run of the app is still going', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.gross]: '100', [m.f.tare]: '40' });
  await m.h.worker.drain();
  const failed = (await m.h.pool.query(`select id::text as id from core.automation_runs where status = 'failed'`)).rows[0].id as string;
  const queued: string[] = [];
  m.h.outbox.onQueued = () => { queued.push('queued'); };
  try {
    const again = await m.h.app.inject({ method: 'POST', url: `/api/automation-runs/${failed}/again`, headers: { cookie: m.cookie } });
    expect([again.statusCode, queued]).toEqual([200, ['queued']]);
  } finally {
    m.h.outbox.onQueued = () => undefined;
  }
  // A run left running, which no pass of this worker can take for ten minutes: settle waits ten seconds, then says so.
  await m.h.pool.query(`update core.automation_runs set status = 'running', claimed_at = now() where id = $1`, [failed]);
  // Each read of the clock is ten seconds after the one before, so the test does not wait them out.
  const realNow = Date.now.bind(Date);
  let reads = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 10_001 * reads++);
  try {
    const busy = await m.h.app.inject({ method: 'POST', url: '/api/dev/automations/settle', payload: { appId: m.appId } });
    expect([busy.statusCode, busy.json()]).toEqual([503, { error: { code: 'busy', message: 'Runs are still going. Try again.' } }]);
  } finally {
    clock.mockRestore();
  }
  // A body with no app's id is one that could not be read, saying where; an app with nothing waiting has nothing to run.
  for (const payload of [{}, { appId: 'x' }, { appId: crypto.randomUUID() }]) {
    const res = await m.h.app.inject({ method: 'POST', url: '/api/dev/automations/settle', payload });
    expect([payload, res.statusCode, res.json()]).toEqual([payload, ...(payload.appId === undefined || payload.appId === 'x'
      ? [422, { error: { code: 'invalid', message: 'That request could not be read', fields: { appId: 'Choose an app' } } }] : [200, { ran: 0 }])]);
  }
});

test('a server process: a queued run is run without being asked for, by the nudge or by the next pass, and stop waits for the run in progress', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined } });
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: automations.outbox });
  const statuses = async () => (await m.h.pool.query('select status from core.automation_runs order by id')).rows.map((r) => r.status);
  automations.worker.start(20);
  try {
    // Queued by this process's own store: the worker is nudged.
    await store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id, [m.f.gross]: '100', [m.f.tare]: '40' });
    // The one place a test waits for the worker's own timer: there is no call to make it run.
    await vi.waitFor(async () => expect(await statuses()).toEqual(['done']), { timeout: 15_000 });
    // Queued by another process (the harness's store has another outbox): the next pass finds it.
    await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-2', [m.f.unit]: m.r.north.id, [m.f.gross]: '100', [m.f.tare]: '40' });
    await vi.waitFor(async () => expect(await statuses()).toEqual(['done', 'done']), { timeout: 15_000 });
  } finally {
    await automations.stop();
  }
  // Stopped, it starts no pass by itself, even when told a run was queued; asked outright, it still runs what is waiting.
  expect(automations.worker.started).toBe(false);
  await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-3', [m.f.unit]: m.r.north.id });
  automations.outbox.queued();
  expect(await statuses()).toEqual(['done', 'done', 'queued']);
  expect(await automations.worker.drain()).toBe(1);
}, 60_000);

test('the automations of a process: started twice they poll once, and stopped they leave no timer running', async () => {
  const m = await buildFarm(makeHarness);
  const intervals = vi.spyOn(globalThis, 'setInterval');
  const clears = vi.spyOn(globalThis, 'clearInterval');
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined } });
  try {
    automations.start();
    automations.start();
    // The worker's poll, the minute tick and the hourly sweep: one timer each, none of which keeps the process up.
    const every = (ms: number) => intervals.mock.results.filter((_, i) => intervals.mock.calls[i]![1] === ms).map((r) => r.value as NodeJS.Timeout);
    const timers = [every(5_000), every(60_000), every(3_600_000)];
    expect([automations.worker.started, timers.map((t) => t.length)]).toEqual([true, [1, 1, 1]]);
    expect(timers.map(([t]) => t!.hasRef())).toEqual([false, false, false]);
    await automations.stop();
    expect([automations.worker.started, timers.map(([t]) => clears.mock.calls.some((c) => c[0] === t))]).toEqual([false, [true, true, true]]);
    // Stopped again, there is nothing left to stop; started again, it polls again.
    await automations.stop();
    automations.start();
    expect(automations.worker.started).toBe(true);
  } finally {
    await automations.stop();
    intervals.mockRestore();
    clears.mockRestore();
  }
});

test('started, the automations of a process poll for runs every 5 seconds, tick at once and every minute, and sweep the log at once and every hour; stopped, none of them comes round again', async () => {
  const m = await buildFarm(makeHarness);
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined } });
  const nudges = vi.spyOn(automations.worker, 'nudge').mockImplementation(() => undefined);
  const ticks = vi.fn(async () => null);
  const sweeps = vi.fn(async () => 0);
  const counts = () => [nudges.mock.calls.length, ticks.mock.calls.length, sweeps.mock.calls.length];
  timed.tick = ticks;
  timed.sweep = sweeps;
  // The process's own timers, moved by the test: no time passes.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    automations.start();
    await vi.advanceTimersByTimeAsync(0);
    expect([automations.worker.started, ...counts()]).toEqual([true, 1, 1, 1]);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(counts()).toEqual([12, 1, 1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(counts()).toEqual([13, 2, 1]);
    await vi.advanceTimersByTimeAsync(3_540_000);
    expect(counts()).toEqual([721, 61, 2]);
    await automations.stop();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([automations.worker.started, ...counts()]).toEqual([false, 721, 61, 2]);
  } finally {
    await automations.stop();
    vi.useRealTimers();
    timed.tick = null;
    timed.sweep = null;
    nudges.mockRestore();
  }
});

test('a run queued by a save of the process is taken at once, without waiting for a poll', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined } });
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: automations.outbox });
  // A poll an hour apart: only the nudge from the save's own outbox can start the pass that runs it.
  automations.worker.start(3_600_000);
  try {
    expect(await automations.worker.drain()).toBe(0);                              // the pass at start, which found nothing
    await store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id, [m.f.gross]: '100', [m.f.tare]: '40' });
    await vi.waitFor(async () => expect((await m.h.pool.query('select status from core.automation_runs')).rows).toEqual([{ status: 'done' }]), { timeout: 15_000 });
  } finally {
    await automations.stop();
  }
}, 60_000);
