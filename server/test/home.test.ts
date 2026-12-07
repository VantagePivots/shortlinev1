// server/test/home.test.ts
import type { AppHome, Me } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { readHome, saveHome } from '../src/apps/home.js';
import { deleteApp } from '../src/apps/service.js';
import type { StoreLog } from '../src/records/store.js';
import { createReport, deleteReport } from '../src/reports/service.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const REPORTS = 'Choose reports of this app, each once';
const CHANGED = 'Someone else changed the home page while you were choosing.';
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });

/** `n` list reports of a table (Work Orders unless given), named `R1` to `Rn`; their ids. */
async function reports(w: Workshop, n: number, tableId = w.workOrders.id, columns = [w.f.title], prefix = 'R'): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 1; i <= n; i++) ids.push((await createReport(w.h.pool, w.store, w.ctx, tableId, { name: `${prefix}${i}`, ...list({ columns }) })).id);
  return ids;
}
const stored = async (w: Workshop) => (await w.h.pool.query<{ report_id: string }>(
  'select report_id from core.app_home_reports where app_id = $1 order by position', [w.appId])).rows.map((r) => r.report_id);

test('an app starts with no chosen reports at version 1; a save keeps the order given and raises the version', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b, c] = await reports(w, 3);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [], version: 1 });
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [c, a], version: 1 })).toEqual({ reportIds: [c, a], version: 2 });
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [c, a], version: 2 });
  // Upper-case ids are the same reports; the list is replaced whole, and can be emptied.
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [b!.toUpperCase(), c], version: 2 })).toEqual({ reportIds: [b, c], version: 3 });
  expect(await stored(w)).toEqual([b, c]);
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [], version: 3 })).toEqual({ reportIds: [], version: 4 });
  expect(await stored(w)).toEqual([]);
});

test('a save from an older version is told and writes nothing; two saves from one version racing 20 times: one wins', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b] = await reports(w, 2);
  await saveHome(w.h.pool, w.ctx, { reportIds: [a], version: 1 });
  await expect(saveHome(w.h.pool, w.ctx, { reportIds: [b], version: 1 })).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [a], version: 2 });
  for (let round = 0; round < 20; round++) {
    const from = 2 + round;
    const results = await Promise.allSettled([[a, b], [b, a]].map((reportIds) => saveHome(w.h.pool, w.ctx, { reportIds, version: from })));
    const won = results.filter((r): r is PromiseFulfilledResult<AppHome> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect([won.length, lost.map((r) => [(r.reason as { code: string }).code, (r.reason as Error).message])]).toEqual([1, [['conflict', CHANGED]]]);
    expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: won[0]!.value.reportIds, version: from + 1 });
  }
});

test('up to 8 reports of this app, each once: anything else is refused under reportIds and writes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const nine = await reports(w, 9);
  // Another app of this account, and another account, each with a report of its own.
  const owner: Me = { userId: w.ctx.userId, email: 'x@example.com', accountId: w.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const otherApp = (await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Other' } })).json().id as string;
  const otherCtx = await resolveAppContext(w.h.pool, owner, otherApp);
  const jobs = await createTable(w.h.pool, otherCtx, 'Jobs');
  const jobTitle = (await addField(w.h.pool, otherCtx, jobs.id, { name: 'Title', type: 'text' })).id;
  const sameAccount = (await createReport(w.h.pool, w.store, otherCtx, jobs.id, { name: 'Jobs', ...list({ columns: [jobTitle] }) })).id;
  const stranger = await buildWorkshop(async () => w.h);
  const [otherAccount] = await reports(stranger, 1);

  expect((await saveHome(w.h.pool, w.ctx, { reportIds: nine.slice(0, 8), version: 1 })).version).toBe(2);
  await refused(saveHome(w.h.pool, w.ctx, { reportIds: nine, version: 2 }), { reportIds: 'Show up to 8 reports on the home page' });
  const bad: unknown[] = [
    undefined, null, 'x', { reportIds: nine[0] }, { reportIds: [nine[0], nine[0]] }, { reportIds: [nine[0], nine[0]!.toUpperCase()] },
    { reportIds: ['not-a-uuid'] }, { reportIds: [7] }, { reportIds: [null] }, { reportIds: ['00000000-0000-4000-8000-000000000000'] },
    { reportIds: [nine[0], sameAccount] }, { reportIds: [otherAccount] }, { reportIds: [w.workOrders.id] },
  ];
  for (const body of bad) {
    const sent = typeof body === 'object' && body !== null ? { ...body, version: 2 } : body;
    await refused(saveHome(w.h.pool, w.ctx, sent), { reportIds: REPORTS });
  }
  // One report twice is refused before anything is read, so even from an older version it is told as the list's fault.
  await refused(saveHome(w.h.pool, w.ctx, { reportIds: [nine[0], nine[0]!.toUpperCase()], version: 1 }), { reportIds: REPORTS });
  for (const version of [undefined, 0, 1.5, '2', null]) await refused(saveHome(w.h.pool, w.ctx, { reportIds: [nine[0]], version }), { version: CHANGED });
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: nine.slice(0, 8), version: 2 });
  // The other app's own home takes its own report, and never this app's.
  expect(await saveHome(w.h.pool, otherCtx, { reportIds: [sameAccount], version: 1 })).toEqual({ reportIds: [sameAccount], version: 2 });
  await refused(saveHome(w.h.pool, otherCtx, { reportIds: [nine[0]], version: 2 }), { reportIds: REPORTS });
  expect(await readHome(w.h.pool, stranger.ctx)).toEqual({ reportIds: [], version: 1 });
});

test('a report that is deleted, or whose table is deleted, leaves the home list in the same transaction; the others keep their order', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b, c] = await reports(w, 3);
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  const partName = (await addField(w.h.pool, w.ctx, parts.id, { name: 'Name', type: 'text' })).id;
  const [p1] = await reports(w, 1, parts.id, [partName], 'P');
  await saveHome(w.h.pool, w.ctx, { reportIds: [p1, c, a, b], version: 1 });

  // The delete and the list's change are one transaction: rolled back, both are undone.
  const client = await w.h.pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from core.reports where id = $1', [a]);
    expect((await client.query('select 1 from core.app_home_reports where report_id = $1', [a])).rowCount).toBe(0);
    await client.query('rollback');
  } finally {
    client.release();
  }
  expect(await stored(w)).toEqual([p1, c, a, b]);

  await deleteReport(w.h.pool, w.ctx, a!);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [p1, c, b], version: 2 });
  await deleteTable(w.h.pool, w.ctx, parts.id);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [c, b], version: 2 });
  // A field a chosen list only shows is taken off the list; the report stays on the home page.
  const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Extra', type: 'text' })).id;
  const [shows] = await reports(w, 1, w.workOrders.id, [w.f.title, extra], 'S');
  expect((await saveHome(w.h.pool, w.ctx, { reportIds: [shows, c, b], version: 2 })).version).toBe(3);
  await deleteField(w.h.pool, w.ctx, extra);
  expect((await readHome(w.h.pool, w.ctx)).reportIds).toEqual([shows, c, b]);
  // A save that still names the deleted report is refused; without it, it goes through.
  await refused(saveHome(w.h.pool, w.ctx, { reportIds: [a, b], version: 3 }), { reportIds: REPORTS });
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [b], version: 3 })).toEqual({ reportIds: [b], version: 4 });
  await deleteApp(w.h.pool, w.appId);
  expect((await w.h.pool.query('select 1 from core.app_home_reports')).rowCount).toBe(0);
  await expect(readHome(w.h.pool, w.ctx)).rejects.toMatchObject({ code: 'not_found' });
});

test('a save racing the delete of a report it names, 20 times, never deadlocks: the save lands before the delete or is refused after it', async () => {
  const w = await buildWorkshop(makeHarness);
  const [keep] = await reports(w, 1);
  let version = 1;
  for (let round = 0; round < 20; round++) {
    const [gone] = await reports(w, 1, w.workOrders.id, [w.f.title], `Gone ${round} `);
    const [saved, deleted] = await Promise.allSettled([saveHome(w.h.pool, w.ctx, { reportIds: [gone, keep], version }), deleteReport(w.h.pool, w.ctx, gone!)]);
    expect(deleted.status).toBe('fulfilled');
    if (saved.status === 'fulfilled') version += 1;
    else expect([(saved.reason as { code: string }).code, (saved.reason as { fields?: unknown }).fields]).toEqual(['invalid', { reportIds: REPORTS }]);
    // Whichever came first, the deleted report is on no home page.
    const now = await readHome(w.h.pool, w.ctx);
    expect([now.version, now.reportIds.includes(gone!)]).toEqual([version, false]);
  }
});

test('a home read or save cut off by the statement time limit answers busy, never a server error, and changes nothing', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  const [a] = await reports(w, 1);
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('lock table core.app_home_reports in access exclusive mode');
    await expect(readHome(w.h.pool, w.ctx, log)).rejects.toMatchObject({ code: 'busy',
      message: 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.' });
    await expect(saveHome(w.h.pool, w.ctx, { reportIds: [a], version: 1 }, log)).rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(lines).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'home page answered busy']]);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [], version: 1 });
});

test('the home list over HTTP: read by everyone who can open the app, changed by its designers; another account and an unknown app get the same 404', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b] = await reports(w, 2);
  const as = (cookie?: string) => (method: 'GET' | 'PUT', url: string, payload?: object) =>
    w.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const call = as(w.cookie);
  const home = `/api/apps/${w.appId}/home`;
  expect((await call('GET', home)).json()).toEqual({ reportIds: [], version: 1 });
  const saved = await call('PUT', home, { reportIds: [b, a], version: 1 });
  expect([saved.statusCode, saved.json()]).toEqual([200, { reportIds: [b, a], version: 2 }]);
  const stale = await call('PUT', home, { reportIds: [a], version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: CHANGED } }]);
  const empty = await call('PUT', home);
  expect([empty.statusCode, empty.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: REPORTS } } }]);

  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await w.h.signUpVerified()).cookie);
  const member = as((await w.h.invitedMember(w.cookie, 'member@example.com')).cookie);
  for (const [method, url, payload] of [['GET', home], ['PUT', home, { reportIds: [a], version: 2 }]] as const) {
    const other = await stranger(method, url, payload);
    expect([method, other.statusCode, other.json()]).toEqual([method, 404, notFound]);
    const forbidden = await member(method, url, payload);
    expect([method, forbidden.statusCode, forbidden.json().error.code]).toEqual([method, 403, 'forbidden']);
    expect([method, (await as()(method, url, payload)).statusCode]).toEqual([method, 401]);
    for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
      const unknown = await call(method, `/api/apps/${id}/home`, payload);
      expect([method, id, unknown.statusCode, unknown.json()]).toEqual([method, id, 404, notFound]);
    }
  }
  expect((await call('GET', home)).json()).toEqual({ reportIds: [b, a], version: 2 });
});
