import { sweepLogged } from '../src/automations/start.js';
import { TICK_LOCK, sweepRuns, tick, tickWindow } from '../src/automations/tick.js';
import pg from 'pg';
import type { Pool } from '../src/db.js';
import { NOW, buildFarm, overdue, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined, error: () => undefined };
const at = (iso: string) => new Date(iso);
/** Every run, oldest first: its automation, record, due day, status and note. */
const rows = async (m: Farm) => (await m.h.pool.query(
  `select a.name, r.record_id::text as record, r.due_key, r.event, r.status, r.note, r.cause_run_id is not null as caused from core.automation_runs r
     join core.automations a on a.id = r.automation_id order by r.id`)).rows;

test('a tick queues each due automation once, by its own account\'s clock, and only those that are on', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await m.automate(m.orders, 'Off', { ...overdue(m), enabled: false });
  await m.automate(m.orders, 'At seven', { ...overdue(m), trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '07:00', each: true } });
  await m.automate(m.orders, 'On Fridays', { ...overdue(m), trigger: { kind: 'schedule', repeat: { every: 'week', days: [5] }, at: '06:00', each: true } });
  // Another account, on UTC: its 06:00 was eight hours ago.
  const other = await buildFarm(async () => m.h);
  await other.h.pool.query(`update core.accounts set time_zone = 'UTC' where id = $1`, [other.ctx.accountId]);
  await other.automate(other.orders, 'Theirs', overdue(other));
  // 14:00 UTC on Thursday 10 December is 06:00 in Los Angeles.
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW)).toBe(1);
  expect(await rows(m)).toEqual([{ name: 'Overdue', record: null, due_key: '2026-12-10', event: 'schedule', status: 'queued', note: null, caused: false }]);
  // Asked again, and over a wider window that holds the same morning: nothing more.
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW)).toBe(0);
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:00:00Z'), at('2026-12-10T14:30:00Z'))).toBe(0);
  // An hour on it is seven; for one app only, the other account's automation is left alone even when its time comes.
  expect(await tickWindow(m.h.pool, quiet, NOW, at('2026-12-10T15:00:00Z'), m.appId)).toBe(1);
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-11T05:59:00Z'), at('2026-12-11T06:00:00Z'), m.appId)).toBe(0);
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-11T05:59:00Z'), at('2026-12-11T06:00:00Z'))).toBe(1);
  expect((await rows(m)).map((r) => [r.name, r.due_key])).toEqual([['Overdue', '2026-12-10'], ['At seven', '2026-12-10'], ['Theirs', '2026-12-11']]);
});

test('a stored trigger the tick cannot read is passed over with a warning, and the others are queued all the same', async () => {
  const m = await buildFarm(makeHarness);
  const broken = await m.automate(m.orders, 'Broken', overdue(m));
  await m.automate(m.orders, 'Overdue', overdue(m));
  await m.h.pool.query(`update core.automations set definition = definition #- '{trigger,at}' where id = $1`, [broken.id]);
  const warned: string[] = [];
  const log = { warn: (details: { pgMessage: string }, message: string) => { warned.push(`${message}: ${details.pgMessage}`); } };
  expect(await tickWindow(m.h.pool, log, at('2026-12-10T13:59:00Z'), NOW)).toBe(1);
  expect((await rows(m)).map((r) => r.name)).toEqual(['Overdue']);
  expect(warned).toEqual([`automation trigger could not be read, so it was not ticked: automation ${broken.id}`]);
});

test('a server that was down catches up for at most 24 hours, each due run once; the first tick ever looks back one minute', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  const deps = (now: string) => ({ pool: m.h.pool, log: quiet, now: () => at(now) });
  // Never ticked: half a minute after 06:00 the minute before holds it.
  expect(await tick(deps('2026-12-10T14:00:30Z'))).toEqual({ queued: 1 });
  // Down from 13:30 on the 11th to 15:00: the 06:00 in between is queued when it is back.
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-11T13:30:00Z')]);
  expect(await tick(deps('2026-12-11T15:00:00Z'))).toEqual({ queued: 1 });
  // Down for three days: only the last 24 hours are caught up, so one morning, not three.
  expect(await tick(deps('2026-12-14T15:00:00Z'))).toEqual({ queued: 1 });
  expect((await rows(m)).map((r) => r.due_key)).toEqual(['2026-12-10', '2026-12-11', '2026-12-14']);
  // A clock set back does nothing, and puts the tick's time where it is told.
  expect(await tick(deps('2026-12-14T10:00:00Z'))).toEqual({ queued: 0 });
});

test('two ticks at once: one does the work, and the other leaves it to it', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  const holder = await m.h.pool.connect();
  try {
    await holder.query('select pg_advisory_lock($1)', [TICK_LOCK]);
    expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toBeNull();
    expect(await rows(m)).toEqual([]);
  } finally {
    await holder.query('select pg_advisory_unlock($1)', [TICK_LOCK]);
    holder.release();
  }
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toEqual({ queued: 1 });
});

test('the log keeps 90 days and each app\'s newest 10,000 runs, whichever is less, and never drops a run that is still to do', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue', overdue(m));
  const add = (n: number, status: string, age: string) => m.h.pool.query(
    `insert into core.automation_runs (automation_id, app_id, event, status, created_at, finished_at)
     select $1, $2, 'schedule', $3, $5::timestamptz - $4::interval, case when $3 = 'queued' then null else $5::timestamptz - $4::interval end from generate_series(1, $6)`,
    [a.id, m.appId, status, age, NOW, n]);
  await add(3, 'done', '91 days');
  await add(1, 'queued', '91 days');
  await add(2, 'failed', '89 days');
  expect(await sweepRuns(m.h.pool, NOW)).toBe(3);
  expect((await m.h.pool.query('select status, count(*)::int as n from core.automation_runs group by status order by status')).rows).toEqual([{ status: 'failed', n: 2 }, { status: 'queued', n: 1 }]);
  await add(10_050, 'done', '1 day');
  expect(await sweepRuns(m.h.pool, NOW)).toBe(52);                                     // 10,053 runs: the 53 oldest go, but for the one of them still waiting
  expect((await m.h.pool.query('select count(*)::int as n, count(*) filter (where status = \'queued\')::int as waiting from core.automation_runs')).rows[0]).toEqual({ n: 10_001, waiting: 1 });
  await m.h.pool.query(`insert into core.automation_mail (account_id, day, sent) values ($1, '2026-12-01', 5), ($1, '2026-12-09', 7)`, [m.ctx.accountId]);
  await sweepRuns(m.h.pool, NOW);
  expect((await m.h.pool.query('select day::text as day from core.automation_mail')).rows).toEqual([{ day: '2026-12-09' }]);
});

test('the first tick ever looks one minute back, not a day: a morning that passed before it is not queued', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  // Five minutes after 06:00 in Los Angeles, with no tick before it.
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => at('2026-12-10T14:05:00Z') })).toEqual({ queued: 0 });
  expect([await rows(m), (await m.h.pool.query('select ticked_at from core.automation_clock')).rows[0].ticked_at]).toEqual([[], at('2026-12-10T14:05:00Z')]);
});

test('a tick that fails says so in the server\'s log and leaves the clock where it was, so the next tick covers its minute', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  // The clock is read and written on the tick's own connection; the automations are read on the pool, which fails. It
  // is a pool as the transaction helpers know one, so the tick's transaction opens on a connection of its own.
  const cut = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  const failing = Object.setPrototypeOf({ connect: () => m.h.pool.connect(), query: () => Promise.reject(cut) }, pg.Pool.prototype) as Pool;
  const warned: unknown[][] = [];
  await expect(tick({ pool: failing, log: { warn: (...args) => { warned.push(args); } }, now: () => NOW })).rejects.toBe(cut);
  expect(warned).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'automation tick failed']]);
  expect((await m.h.pool.query('select ticked_at from core.automation_clock')).rows[0].ticked_at).toEqual(at('2026-12-10T13:59:00Z'));
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => at('2026-12-10T14:01:00Z') })).toEqual({ queued: 1 });
});

test('the 90 days of the log are counted from when a run finished, not from when it was queued', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue', overdue(m));
  const add = (status: string, queuedAgo: string, finishedAgo: string) => m.h.pool.query(
    `insert into core.automation_runs (automation_id, app_id, event, status, created_at, finished_at) values ($1, $2, 'schedule', $3, $5::timestamptz - $4::interval, $5::timestamptz - $6::interval)`,
    [a.id, m.appId, status, queuedAgo, NOW, finishedAgo]);
  await add('done', '120 days', '1 day');                                              // queued long ago, run again and finished yesterday
  await add('failed', '91 days', '91 days');
  expect(await sweepRuns(m.h.pool, NOW)).toBe(1);
  expect((await m.h.pool.query('select status from core.automation_runs')).rows).toEqual([{ status: 'done' }]);
});

test('a sweep that fails says so in the server\'s log and is thrown on', async () => {
  const cut = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  const warned: unknown[][] = [];
  const log = { warn: (...args: unknown[]) => { warned.push(args); }, error: () => undefined };
  await expect(sweepLogged({ query: () => Promise.reject(cut) } as unknown as Pool, log, () => NOW)).rejects.toBe(cut);
  expect(warned).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'automation sweep failed']]);
});
