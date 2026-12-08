import type { RunEntry } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { listRuns, readRun, runAgain } from '../src/automations/log.js';
import { RecordStore } from '../src/records/store.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { NOW, addNet, buildFarm, closeDone, person, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';
import { byTable } from './shop.js';

const makeHarness = trackHarnesses();
const load = (m: Farm, ticket: string, unit: string | null = m.r.north.id) =>
  m.store.create(m.ctx, m.loads, { [m.f.ticket]: ticket, [m.f.gross]: '80000.1', [m.f.tare]: '30000', ...(unit ? { [m.f.unit]: unit } : {}) });
const shape = (r: RunEntry) => [r.automationName, r.record?.label ?? null, r.status, r.outcomes.map((o) => o.text)];
/** A failed run of the automation with no record and nothing done, as the worker would leave one. */
const plantFailed = async (m: Farm, automationId: string): Promise<string> =>
  (await m.h.pool.query(`insert into core.automation_runs (automation_id, app_id, event, status, finished_at) values ($1, $2, 'added', 'failed', now()) returning id::text as id`,
    [automationId, m.appId])).rows[0].id;

test('the run log: newest first, 50 a page, by automation and by result, each run with its record, its time in the account\'s zone and what it did', async () => {
  const m = await buildFarm(makeHarness);
  const net = await m.automate(m.loads, 'Add net', addNet(m));
  const close = await m.automate(m.orders, 'Close finished', closeDone(m));
  const first = await load(m, 'T-1');
  await load(m, 'T-2', null);
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Done', [m.f.machine]: m.r.jd.id, [m.f.hours]: '1' });
  await m.h.worker.drain();
  await load(m, 'T-3');                                                                // still waiting
  const page = await listRuns(m.h.pool, m.store, m.ctx, {});
  expect(page.next).toBeNull();
  expect(page.runs.map(shape)).toEqual([
    ['Add net', 'T-3', 'queued', []],
    ['Close finished', 'Leak', 'done', ['Changed Leak in Work Orders: Closed on set to 2026-12-10.', 'Added 95 to Service History.']],
    ['Add net', 'T-2', 'failed', ['Farm unit is empty on this record, so there was no record to change.']],
    ['Add net', 'T-1', 'done', ['Changed North 40 in Farm Units: Inventory increased by 50000.1.']]]);
  const oldest = page.runs[3]!;
  expect(oldest).toMatchObject({ automationId: net.id, tableId: m.loads.id, record: { id: first.id, label: 'T-1' }, event: 'added', note: null, canRunAgain: false });
  // The database's own clock stamps a run, so its day here is today's; the words are the account's wall clock.
  expect(oldest.when).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  expect(oldest.when).toBe(new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', dateStyle: 'short', timeStyle: 'short' }).format(new Date(oldest.at)));
  expect(page.runs.map((r) => r.canRunAgain)).toEqual([false, false, true, false]);
  expect(page.runs.map((r) => r.attempt)).toEqual([1, 1, 1, 1]);
  const by = async (query: object) => (await listRuns(m.h.pool, m.store, m.ctx, query)).runs.map((r) => `${r.automationName} ${r.status}`);
  expect(await by({ automation: close.id })).toEqual(['Close finished done']);
  expect(await by({ result: 'failed' })).toEqual(['Add net failed']);
  expect(await by({ result: 'waiting' })).toEqual(['Add net queued']);
  expect(await by({ automation: net.id, result: 'done' })).toEqual(['Add net done']);
  expect(await by({ before: page.runs[1]!.id })).toEqual(['Add net failed', 'Add net done']);
  for (const query of [{ result: 'broken' }, { automation: m.loads.id }, { automation: 'x' }, { before: 'abc' }, { before: '0' }, { result: ['done', 'failed'] }]) {
    await expect(listRuns(m.h.pool, m.store, m.ctx, query)).rejects.toMatchObject({ code: 'invalid', message: 'Choose an automation of this app and a result' });
  }
  // A record since deleted, and one the reader's role does not let them see, are runs without a name to open.
  await m.store.delete(m.ctx, m.loads, first.id);
  const limited = new RecordStore(m.h.pool, byTable({ [m.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(m.f.ticket))} = ?`, params: ['T-3'] } } }), { now: () => NOW });
  expect((await listRuns(m.h.pool, limited, m.ctx, { automation: net.id })).runs.map((r) => r.record)).toEqual([
    { id: expect.any(String), label: 'T-3' }, { id: expect.any(String), label: null }, { id: first.id, label: null }]);
  // 120 more runs: pages of 50, each naming where the next begins.
  await m.h.pool.query(`insert into core.automation_runs (automation_id, app_id, record_id, event, status, finished_at) select $1, $2, 1, 'added', 'done', now() from generate_series(1, 120)`, [net.id, m.appId]);
  const one = await listRuns(m.h.pool, m.store, m.ctx, {});
  const two = await listRuns(m.h.pool, m.store, m.ctx, { before: one.next });
  const three = await listRuns(m.h.pool, m.store, m.ctx, { before: two.next });
  expect([one.runs.length, two.runs.length, three.runs.length, three.next]).toEqual([50, 50, 24, null]);
  expect(new Set([...one.runs, ...two.runs, ...three.runs].map((r) => r.id)).size).toBe(124);
  expect(Number(one.runs.at(-1)!.id)).toBeGreaterThan(Number(two.runs[0]!.id));
});

test('Run again does only what had not been done: the weight is not added a second time, and the action that failed is run', async () => {
  const m = await buildFarm(makeHarness);
  // The second action copies the load's ticket into a work order's Status, which takes only its own choices.
  const second = { id: '', kind: 'add' as const, tableId: m.orders.id, values: [
    { fieldId: m.f.title, source: { from: 'field' as const, fieldId: m.f.ticket } }, { fieldId: m.f.status, source: { from: 'field' as const, fieldId: m.f.ticket } }] };
  const a = await m.automate(m.loads, 'Add net and open an order', { ...addNet(m), actions: [...addNet(m).actions, second] });
  await load(m, 'T-1');
  await m.h.worker.drain();
  const failed = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  expect([failed.status, failed.canRunAgain, failed.outcomes.map((o) => `${o.status}: ${o.text}`)]).toEqual(['failed', true, [
    'done: Changed North 40 in Farm Units: Inventory increased by 50000.1.', 'failed: Not added to Work Orders. Status: Pick one of the listed choices.']]);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(1);
  // The designer takes Status out of the second action, which keeps its id; the run is then run again from the log.
  const mended = { ...second, id: a.actions[1]!.id, values: second.values.slice(0, 1) };
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{actions,1}', $2::jsonb) where id = $1`, [a.id, JSON.stringify(mended)]);
  const again = await runAgain(m.h.pool, m.store, m.ctx, failed.id, m.h.outbox);
  expect([again.id, again.status, again.note, again.canRunAgain]).toEqual([failed.id, 'queued', null, false]);
  expect([failed.attempt, again.attempt, again.outcomes.map((o) => o.status)]).toEqual([1, 2, ['done']]);
  expect(await readRun(m.h.pool, m.store, m.ctx, failed.id)).toEqual(again);
  await m.h.worker.drain();
  const done = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  expect([done.id, done.status, done.outcomes.map((o) => `${o.status}: ${o.text}`)]).toEqual([failed.id, 'done', [
    'done: Changed North 40 in Farm Units: Inventory increased by 50000.1.', 'done: Added T-1 to Work Orders.']]);
  expect(done.attempt).toBe(2);
  expect((await m.store.readExact(m.ctx, m.units, m.r.north.id)).values[m.f.inventory]).toBe('51000.1');
  expect((await m.store.list(m.ctx, m.orders, {})).items.map((r) => r.label)).toEqual(['T-1']);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(0);
  // Only a failed run, and only while its automation is on.
  await expect(runAgain(m.h.pool, m.store, m.ctx, done.id, m.h.outbox)).rejects.toMatchObject({ code: 'conflict', message: 'Only a failed run can be run again.' });
  await load(m, 'T-2', null);
  await m.h.worker.drain();
  const other = (await listRuns(m.h.pool, m.store, m.ctx, { result: 'failed' })).runs[0]!;
  await m.h.pool.query('update core.automations set enabled = false where id = $1', [a.id]);
  expect((await listRuns(m.h.pool, m.store, m.ctx, { result: 'failed' })).runs[0]!.canRunAgain).toBe(false);
  await expect(runAgain(m.h.pool, m.store, m.ctx, other.id, m.h.outbox)).rejects.toMatchObject({ code: 'conflict', message: 'Turn the automation on to run this again.' });
  for (const id of ['999999', 'abc', '']) await expect(runAgain(m.h.pool, m.store, m.ctx, id, m.h.outbox)).rejects.toMatchObject({ code: 'not_found' });
});

test('Run again asked twice at once queues the run once, 20 times', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  let nudged = 0;
  const outbox = { queued: () => { nudged += 1; } };
  for (let round = 0; round < 20; round++) {
    const id = await plantFailed(m, a.id);
    const both = await Promise.allSettled([runAgain(m.h.pool, m.store, m.ctx, id, outbox), runAgain(m.h.pool, m.store, m.ctx, id, outbox)]);
    expect(both.filter((s) => s.status === 'fulfilled').map((s) => [s.value.id, s.value.status, s.value.attempt])).toEqual([[id, 'queued', 2]]);
    expect(both.filter((s) => s.status === 'rejected').map((s) => s.reason)).toMatchObject([{ code: 'conflict', message: 'Only a failed run can be run again.' }]);
    expect((await m.h.pool.query('select status, attempt from core.automation_runs where id = $1', [id])).rows).toEqual([{ status: 'queued', attempt: 2 }]);
    expect(nudged).toBe(round + 1);
  }
});

test('only those who design the app read the log or run a run again; one run by its id is never refused, only not found, also to Run again', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const run = await plantFailed(m, a.id);
  const NO_DESIGN = { code: 'forbidden', message: "You don't have access to this app" };
  const SEEING = { code: 'forbidden', message: 'You are seeing this app as a role, so nothing can be changed.' };
  const holder = await person(m, 'member@example.com', { name: 'Crew', tables: { [m.loads.id]: { add: true, change: true } } });
  const member = await resolveAppContext(m.h.pool, holder.me, m.appId);
  const seeing = await resolveAppContext(m.h.pool, { ...m.me, seeAs: { appId: m.appId, roleId: holder.roleId!, userId: null } }, m.appId);
  for (const ctx of [member, seeing]) {
    await expect(listRuns(m.h.pool, m.store, ctx, {})).rejects.toMatchObject(NO_DESIGN);
    // Refused before the filter is looked at, so a reader without design learns nothing of the app's automations.
    await expect(listRuns(m.h.pool, m.store, ctx, { automation: 'x' })).rejects.toMatchObject(NO_DESIGN);
    await expect(readRun(m.h.pool, m.store, ctx, run)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  }
  // Run again tells a reader without design no more than reading does: the run is not found.
  await expect(runAgain(m.h.pool, m.store, member, run, m.h.outbox)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  await expect(runAgain(m.h.pool, m.store, seeing, run, m.h.outbox)).rejects.toMatchObject(SEEING);
  // Another app's run is as one that is not there: not read, not run again, and not named as a filter.
  const otherApp = (await m.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: m.cookie }, payload: { name: 'Shop' } })).json().id as string;
  const there = await resolveAppContext(m.h.pool, m.me, otherApp);
  for (const id of [run, '999999', 'abc', '0', '']) {
    await expect(readRun(m.h.pool, m.store, there, id)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
    await expect(runAgain(m.h.pool, m.store, there, id, m.h.outbox)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  }
  await expect(listRuns(m.h.pool, m.store, there, { automation: a.id })).rejects.toMatchObject({ code: 'invalid', message: 'Choose an automation of this app and a result' });
  expect(await listRuns(m.h.pool, m.store, there, {})).toEqual({ runs: [], next: null });
  // Nothing was changed by any of them.
  expect((await m.h.pool.query('select status, attempt from core.automation_runs where id = $1', [run])).rows).toEqual([{ status: 'failed', attempt: 1 }]);
  expect(await readRun(m.h.pool, m.store, m.ctx, run)).toMatchObject({ id: run, status: 'failed', record: null, canRunAgain: true, attempt: 1 });
});
