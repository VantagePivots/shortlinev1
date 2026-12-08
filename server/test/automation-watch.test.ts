import type { AutomationInput } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { authorize } from '../src/access/authorize.js';
import { deleteAutomation } from '../src/automations/service.js';
import type { Pool, PoolClient } from '../src/db.js';
import type { WriteWatcher } from '../src/records/watch.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { NOW, addNet, buildFarm, closeDone, person, type Farm } from './farm.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide } from './shop.js';

const makeHarness = trackHarnesses();
const TOO_DEEP = 'Not run: automations had already set each other off three deep, and a chain stops there.';
/** Every run queued so far, oldest first: its automation, record, event, status and depth. */
const runs = async (m: Farm) => (await m.h.pool.query<{ name: string; record: string; event: string; status: string; depth: number }>(
  `select a.name, r.record_id::text as record, r.event, r.status, r.depth from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`,
)).rows.map((r) => [r.name, r.record, r.event, r.status, r.depth]);
const names = async (m: Farm) => (await runs(m)).map((r) => r[0]);
const cond = (fieldId: string, op: string, value: unknown) => ({ match: 'all' as const, conditions: [{ fieldId, op, value }] }) as AutomationInput['filter'];
const setTitle = (m: Farm): AutomationInput['actions'] => [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'x' } }] }];
/** The text of every statement sent while `run` runs, on the pool itself and on each connection it lends. */
async function statements(pool: Pool, run: () => Promise<unknown>): Promise<string[]> {
  const connect = pool.connect.bind(pool) as (done?: unknown) => Promise<PoolClient> | undefined;
  const lent: { mock: { calls: unknown[][] }; mockRestore(): void }[] = [];
  const onPool = vi.spyOn(pool, 'query');
  // `pool.query` borrows its connection with a callback; that statement is counted once, on the pool.
  const connecting = vi.spyOn(pool, 'connect').mockImplementation(((done?: unknown) => {
    if (done !== undefined) return connect(done);
    return connect()!.then((c) => {
      lent.push(vi.spyOn(c, 'query'));
      return c;
    });
  }) as never);
  const text = (sql: unknown) => (typeof sql === 'string' ? sql : String((sql as { text?: unknown }).text));
  try {
    await run();
    return [onPool, ...lent].flatMap((spy) => (spy.mock.calls as unknown[][]).map((call) => text(call[0])));
  } finally {
    // Restoring a spy forgets its calls, so they are read first.
    for (const spy of [connecting, onPool, ...lent]) spy.mockRestore();
  }
}
/**
 * Runs `run` with every transaction it starts stopped once it holds a record it is about to change (the statement that
 * reads the record as it was), until `held()` resolves; each client is wrapped once, and put back as it was after.
 */
async function stoppedAtHold<T>(pool: Pool, held: () => Promise<void>, run: () => Promise<T>): Promise<T> {
  const connect = pool.connect.bind(pool) as (done?: unknown) => Promise<PoolClient> | undefined;
  const lent = new Map<PoolClient, { mockRestore(): void }>();
  const connecting = vi.spyOn(pool, 'connect').mockImplementation(((done?: unknown) => {
    if (done !== undefined) return connect(done);
    return connect()!.then((c) => {
      if (!lent.has(c)) {
        const query = c.query.bind(c) as (...args: unknown[]) => Promise<unknown>;
        lent.set(c, vi.spyOn(c, 'query').mockImplementation((async (...args: unknown[]) => {
          const res = await query(...args);
          if (typeof args[0] === 'string' && args[0].includes('::text as snap from ')) await held();
          return res;
        }) as never));
      }
      return c;
    });
  }) as never);
  try {
    return await run();
  } finally {
    for (const spy of [connecting, ...lent.values()]) spy.mockRestore();
  }
}
/** Whether any statement of this test's own database is waiting on a lock. */
const lockWaits = async (pool: Pool) => (await pool.query<{ n: number }>(
  `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.n > 0;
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
    applied: (k) => m.h.outbox.applied(k), noteEffect: (c, k, w) => m.h.outbox.noteEffect(c, k, w),
    enqueue: async (c, appId, fired) => { await m.h.outbox.enqueue(c, appId, fired); throw Object.assign(new Error('cut off'), { code: '57014' }); } };
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: failing });
  await expect(store.create(m.ctx, m.loads, { [m.f.ticket]: 'lost', [m.f.unit]: m.r.north.id })).rejects.toMatchObject({ code: 'busy' });
  expect([(await m.store.list(m.ctx, m.loads, {})).items.map((r) => r.values[m.f.ticket]), (await runs(m)).length]).toEqual([['T', 'T'], 3]);
});

test('changed: a save that changes nothing sets nothing off, a chosen field must be among those that changed, and a stale save or a delete queues nothing', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: setTitle(m) });
  await m.automate(m.orders, 'Hours or due', { trigger: { kind: 'changed', fieldIds: [m.f.hours, m.f.due] }, actions: setTitle(m) });
  await m.automate(m.orders, 'Hours, when waiting', { trigger: { kind: 'changed', fieldIds: [m.f.hours] }, filter: cond(m.f.status, 'is', 'Waiting'), actions: setTitle(m) });
  let order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.hours]: '1.5', [m.f.status]: 'Open' });
  expect(await runs(m)).toEqual([]);                                                 // an add is not a change
  const save = async (values: Record<string, unknown>) => { order = await m.store.update(m.ctx, m.orders, order.id, order.version, values); };
  const since = async (n: number) => (await names(m)).slice(n);
  await save({ [m.f.title]: 'Hydraulic leak' });
  expect(await since(0)).toEqual(['Any change']);
  await save({ [m.f.hours]: '2' });
  expect(await since(1)).toEqual(['Any change', 'Hours or due']);                     // not waiting
  // The same values again, the number written another way: the record is saved, and nothing changed.
  const before = order.version;
  await save({ [m.f.title]: 'Hydraulic leak', [m.f.hours]: '2.000', [m.f.status]: 'Open' });
  expect([order.version, await since(3)]).toEqual([before + 1, []]);
  await save({ [m.f.status]: 'Waiting', [m.f.hours]: '3' });
  expect(await since(3)).toEqual(['Any change', 'Hours or due', 'Hours, when waiting']);
  await save({ [m.f.due]: '2026-12-01' });
  expect(await since(6)).toEqual(['Any change', 'Hours or due']);
  await expect(m.store.update(m.ctx, m.orders, order.id, order.version - 1, { [m.f.hours]: '9' })).rejects.toMatchObject({ code: 'conflict' });
  await m.store.delete(m.ctx, m.orders, order.id);
  expect(await runs(m)).toHaveLength(8);
});

test('reaches: it runs when a record comes to meet the conditions, by a change or by being added already meeting them, and not while it goes on meeting them', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', closeDone(m));
  await m.automate(m.orders, 'Costly', { trigger: { kind: 'reaches' }, filter: cond(m.f.total, 'gt', '500'), actions: setTitle(m) });   // Total is Hours times 95
  let order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Open', [m.f.hours]: '1' });
  expect(await runs(m)).toEqual([]);
  const save = async (values: Record<string, unknown>) => { order = await m.store.update(m.ctx, m.orders, order.id, order.version, values); };
  await save({ [m.f.status]: 'Done' });
  await save({ [m.f.title]: 'Still done' });                                          // it met them before this save too
  await save({ [m.f.status]: 'Open' });
  await save({ [m.f.status]: 'Done', [m.f.hours]: '6' });                             // meets both anew: 570 is more than 500
  await save({ [m.f.hours]: '7' });
  expect(await runs(m)).toEqual([['Close finished', order.id, 'reaches', 'queued', 1], ['Close finished', order.id, 'reaches', 'queued', 1], ['Costly', order.id, 'reaches', 'queued', 1]]);
  const done = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Already done', [m.f.status]: 'Done' });
  expect((await runs(m)).slice(3)).toEqual([['Close finished', done.id, 'reaches', 'queued', 1]]);
});

test('conditions are judged for the app, not for the person: a field a role hides from the person who saved still sets the automation off, and a save refused for taking the record out of their sight queues nothing', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Done touched', { trigger: { kind: 'changed', fieldIds: [] }, filter: cond(m.f.status, 'is', 'Done'), actions: setTitle(m) });
  // Made, and set Done, by a store with no watcher, as if before the automation was there.
  const quiet = new RecordStore(m.h.pool, authorize, { now: () => NOW });
  const order = await quiet.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Done' });
  // This person's role hides Status and shows only records whose title is Leak. The limits are the person's: any other
  // context, the automation's own among them, is past them, as the owner's is.
  const role = byTable({ [m.orders.id]: { ...hide([m.f.status]), recordFilter: { sql: `${quoteIdent(columnName(m.f.title))} = ?`, params: ['Leak'] } } });
  const limited = new RecordStore(m.h.pool, (ctx, action, tableId) => (ctx.userId === m.ctx.userId ? role : authorize)(ctx, action, tableId), { now: () => NOW, watch: m.h.outbox });
  const touched = await limited.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '2' });
  expect(Object.hasOwn(touched.values, m.f.status)).toBe(false);
  expect(await runs(m)).toEqual([['Done touched', order.id, 'changed', 'queued', 1]]);
  // Their next save would rename the record out of their own sight: it is refused whole, and a refused save queues nothing.
  await expect(limited.update(m.ctx, m.orders, order.id, touched.version, { [m.f.title]: 'Fixed' })).rejects.toMatchObject({
    code: 'invalid', message: ROLE_MESSAGES.outOfSight });
  expect(await runs(m)).toHaveLength(1);
});

test('a role holder\'s save sets automations off as anyone\'s does and is answered exactly as without them; a save their role refuses, and any save while seeing as the role, queues nothing', async () => {
  const m = await buildFarm(makeHarness);
  // Crew sees and changes only work orders titled Leak, and never Status.
  const crew = await person(m, 'crew@example.com', { name: 'Crew', tables: { [m.orders.id]: { add: true, change: true, fields: { [m.f.status]: 'hidden' },
    records: { match: 'all', conditions: [{ fieldId: m.f.title, op: 'is', value: 'Leak' }] } } } });
  const order = await new RecordStore(m.h.pool, authorize, { now: () => NOW }).create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Done' });
  const patch = (version: number, values: object, headers: Record<string, string> = { cookie: crew.cookie }) =>
    m.h.app.inject({ method: 'PATCH', url: `/api/tables/${m.orders.id}/records/${order.id}`, headers, payload: { version, values } });
  const before = await patch(1, { [m.f.hours]: '1' });                                // no automation yet
  await m.automate(m.orders, 'Done touched', { trigger: { kind: 'changed', fieldIds: [] }, filter: cond(m.f.status, 'is', 'Done'), actions: setTitle(m) });
  const after = await patch(2, { [m.f.hours]: '2' });
  // The same keys, and no Status: nothing of the automation, or of what was read to judge it, is in the answer.
  expect([after.statusCode, Object.keys(after.json()), Object.keys(after.json().values)]).toEqual([200, Object.keys(before.json()), Object.keys(before.json().values)]);
  expect(Object.hasOwn(after.json().values, m.f.status)).toBe(false);
  expect(await runs(m)).toEqual([['Done touched', order.id, 'changed', 'queued', 1]]);
  const outOfSight = await patch(3, { [m.f.title]: 'Fixed' });
  expect([outOfSight.statusCode, outOfSight.json().error.message]).toEqual([422, ROLE_MESSAGES.outOfSight]);
  expect((await patch(3, { [m.f.status]: 'Open' })).statusCode).toBe(422);          // a field their role hides
  expect((await patch(1, { [m.f.hours]: '9' })).statusCode).toBe(409);              // a stale version
  const seeing = await patch(3, { [m.f.hours]: '9' }, { cookie: m.cookie, 'x-shortline-see-as': `${m.appId}/${crew.roleId}` });
  expect([seeing.statusCode, seeing.json().error.message]).toEqual([403, 'You are seeing this app as a role, so nothing can be changed.']);
  expect(await runs(m)).toHaveLength(1);
});

test('changed means a stored value differs: an empty text sent empty, a number sent with spaces and zeros, and the files a record already holds change nothing; a file added or removed does', async () => {
  const m = await buildFarm(makeHarness);
  const photos = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Photos', type: 'attachment' })).id;
  await m.reload();
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: setTitle(m) });
  const pending = () => storedFile(m.h, { accountId: m.ctx.accountId, tableId: m.orders.id, fieldId: photos, uploadedBy: m.ctx.userId });
  const [a, b] = [await pending(), await pending()];
  let order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.hours]: '2.5', [photos]: [a] });
  const save = async (values: Record<string, unknown>) => { order = await m.store.update(m.ctx, m.orders, order.id, order.version, values); };
  await save({ [m.f.foreman]: '', [m.f.hours]: ' 2.50 ', [photos]: [a] });
  expect(await runs(m)).toEqual([]);
  await save({ [photos]: [a, b] });
  await save({ [photos]: [b] });
  expect(await names(m)).toEqual(['Any change', 'Any change']);
});

test('the comparison that finds what a save changed makes the record\'s JSON once, not once for each of its fields, and finds the same fields', async () => {
  const m = await buildFarm(makeHarness);
  const photos = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Photos', type: 'attachment' })).id;
  await m.reload();
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: setTitle(m) });
  const pending = () => storedFile(m.h, { accountId: m.ctx.accountId, tableId: m.orders.id, fieldId: photos, uploadedBy: m.ctx.userId });
  const [a, b] = [await pending(), await pending()];
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [photos]: [a] });
  // The comparison as the save sends it, with its values.
  const connect = m.h.pool.connect.bind(m.h.pool) as (done?: unknown) => Promise<PoolClient> | undefined;
  const lent: { mock: { calls: unknown[][] }; mockRestore(): void }[] = [];
  const connecting = vi.spyOn(m.h.pool, 'connect').mockImplementation(((done?: unknown) => {
    if (done !== undefined) return connect(done);
    return connect()!.then((c) => {
      lent.push(vi.spyOn(c, 'query'));
      return c;
    });
  }) as never);
  let sent: [string, unknown[]][];
  try {
    await m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '3', [photos]: [a, b] });
  } finally {
    sent = lent.flatMap((spy) => spy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].includes('jsonb_each('))
      .map((call) => [call[0] as string, call[1] as unknown[]] as [string, unknown[]]));
    for (const spy of [connecting, ...lent]) spy.mockRestore();
  }
  expect(sent).toHaveLength(1);
  const [sql, values] = sent[0]!;
  // Made in a select of its own that is not folded into the comparison, and each key compared with what it made; the
  // plan's text cannot show the difference (it prints the made JSON in place of its reference).
  expect(sql).toMatch(/cross join lateral \(select \(?to_jsonb\(r\).* as j offset 0\) as a /s);
  expect([sql.match(/to_jsonb/g)?.length, sql.includes('is distinct from (a.j -> b.key)')]).toEqual([1, true]);
  const changed = new Set((await m.h.pool.query<{ changed: string[] }>(sql, values)).rows[0]!.changed);
  expect([changed.has(columnName(m.f.hours)), changed.has(columnName(photos)), changed.has(columnName(m.f.title))]).toEqual([true, true, false]);
});

test('two saves of one record at once: the one that waits sees the other\'s result, so it is refused as stale and queues nothing', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', closeDone(m));
  await m.automate(m.orders, 'Hours', { trigger: { kind: 'changed', fieldIds: [m.f.hours] }, actions: setTitle(m) });
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Open' });
  const other = await m.h.pool.connect();
  try {
    // Another save holds the record: it has set it Done and not yet committed.
    await other.query('begin');
    await other.query(`update ${qualified(m.ctx.accountId, m.orders.id)} set ${quoteIdent(columnName(m.f.status))} = 'Done', version = version + 1 where id = $1`, [order.id]);
    const mine = m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.status]: 'Done', [m.f.hours]: '4' }).then(() => 'saved', (e: { code?: string }) => e.code);
    let waiting = false;
    for (let polls = 0; !waiting && polls < 20_000; polls++) {
      waiting = (await m.h.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like $1`,
        ['select %::text as snap from %for no key update'])).rows[0]!.n > 0;
      if (!waiting) await new Promise((r) => setImmediate(r));
    }
    expect(waiting).toBe(true);
    // Its runs are queued in its own transaction, as this store's would be.
    await m.h.outbox.enqueue(other, m.appId, [{ automationId: (await m.h.pool.query<{ id: string }>(`select id from core.automations where name = 'Close finished'`)).rows[0]!.id,
      recordId: order.id, event: 'reaches', judged: true, depth: 1, causeRunId: null }]);
    await other.query('commit');
    expect(await mine).toBe('conflict');
  } finally {
    await other.query('rollback');
    other.release();
  }
  expect(await runs(m)).toEqual([['Close finished', order.id, 'reaches', 'queued', 1]]);
  // Saved again from what it now holds, the change of hours is one, and Done is no longer reached.
  const now = await m.store.get(m.ctx, m.orders, order.id);
  await m.store.update(m.ctx, m.orders, order.id, now.version, { [m.f.status]: 'Done', [m.f.hours]: '4' });
  expect(await names(m)).toEqual(['Close finished', 'Hours']);
});

test('a save that links to a record being changed does not wait for that change: the record is held only as its own update holds it', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.units, 'Any change', { trigger: { kind: 'changed', fieldIds: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.unitName, source: { from: 'fixed', value: 'x' } }] }] });
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  let holding!: () => void;
  const isHeld = new Promise<void>((r) => { holding = r; });
  const seen = await stoppedAtHold(m.h.pool, async () => { holding(); await released; }, async () => {
    // North 40 is being changed, and its save holds it; a load added for it meanwhile links to it.
    const change = m.store.update(m.ctx, m.units, m.r.north.id, m.r.north.version, { [m.f.inventory]: '5' });
    await isHeld;
    let settled = false;
    const adding = load(m, null).then((r) => { settled = true; return r.values[m.f.unit]; }, (e: { code?: string }) => { settled = true; return e.code; });
    let waited = false;
    for (let polls = 0; !settled && !waited && polls < 20_000; polls++) {
      waited = await lockWaits(m.h.pool);
      if (!waited) await new Promise((r) => setImmediate(r));
    }
    release();
    return [waited, await adding, (await change).version];
  });
  expect(seen).toEqual([false, { id: m.r.north.id, label: 'North 40' }, 2]);
  expect(await names(m)).toEqual(['Any change']);
});

test('two saves that link to each other\'s records at once, each holding its own record first, both go through', async () => {
  const m = await buildFarm(makeHarness);
  const lastLoad = (await addField(m.h.pool, m.ctx, m.units.id, { name: 'Last load', type: 'link', config: { targetTableId: m.loads.id } })).id;
  await m.reload();
  await m.automate(m.units, 'Unit changed', { trigger: { kind: 'changed', fieldIds: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.unitName, source: { from: 'fixed', value: 'x' } }] }] });
  await m.automate(m.loads, 'Load changed', { trigger: { kind: 'changed', fieldIds: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.ticket, source: { from: 'fixed', value: 'x' } }] }] });
  const made = await load(m, null, null);
  // Neither save goes on to link to the other's record until both hold their own.
  let holds = 0;
  let both!: () => void;
  const bothHeld = new Promise<void>((r) => { both = r; });
  const saved = await stoppedAtHold(m.h.pool, async () => { holds += 1; if (holds === 2) both(); await bothHeld; }, () => Promise.allSettled([
    m.store.update(m.ctx, m.units, m.r.north.id, m.r.north.version, { [lastLoad]: made.id }),
    m.store.update(m.ctx, m.loads, made.id, made.version, { [m.f.unit]: m.r.north.id }),
  ]));
  expect(saved.map((s) => (s.status === 'fulfilled' ? 'saved' : (s.reason as { code?: string }).code))).toEqual(['saved', 'saved']);
  expect((await names(m)).sort()).toEqual(['Load changed', 'Unit changed']);
});

test('an update and the runs it queues are one transaction, and it asks of automations only what it must', async () => {
  const m = await buildFarm(makeHarness);
  const quiet = new RecordStore(m.h.pool, authorize, { now: () => NOW });
  let order = await quiet.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Open' });
  const cost = async (store: RecordStore, values: Record<string, unknown>) =>
    statements(m.h.pool, async () => { order = await store.update(m.ctx, m.orders, order.id, order.version, values); });
  const base = (await cost(quiet, { [m.f.hours]: '1' })).length;
  // A table with no automation: the one look at its automations.
  const none = await cost(m.store, { [m.f.hours]: '2' });
  expect([none.length - base, none.filter((sql) => sql.includes('core.automations')).length]).toEqual([1, 1]);
  // Automations that a change of Hours cannot set off: one of another table, one on adding, one watching Due only.
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.automate(m.orders, 'Added', { trigger: { kind: 'added' }, actions: setTitle(m) });
  await m.automate(m.orders, 'Due', { trigger: { kind: 'changed', fieldIds: [m.f.due] }, filter: cond(m.f.status, 'is', 'Open'), actions: setTitle(m) });
  expect((await cost(m.store, { [m.f.hours]: '3' })).length - base).toBe(1);
  // One that watches Hours, with no conditions: the record held as it was, the fields that differ, and the run.
  await m.automate(m.orders, 'Hours', { trigger: { kind: 'changed', fieldIds: [m.f.hours] }, actions: setTitle(m) });
  expect((await cost(m.store, { [m.f.hours]: '4' })).length - base).toBe(4);
  expect(await names(m)).toEqual(['Hours']);
  // When queueing fails, the change is not kept either.
  const failing: WriteWatcher = { forTable: (id) => m.h.outbox.forTable(id), queued: () => undefined,
    applied: (k) => m.h.outbox.applied(k), noteEffect: (c, k, w) => m.h.outbox.noteEffect(c, k, w),
    enqueue: async (c, appId, fired) => { await m.h.outbox.enqueue(c, appId, fired); throw Object.assign(new Error('cut off'), { code: '57014' }); } };
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: failing });
  await expect(store.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '5' })).rejects.toMatchObject({ code: 'busy' });
  expect([(await m.store.get(m.ctx, m.orders, order.id)).values[m.f.hours], await names(m)]).toEqual([4, ['Hours']]);
});

test('a reaches automation on a record being added: it runs when the new record already meets its conditions, and not when it does not', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', closeDone(m));
  const post = (values: object) => m.h.app.inject({ method: 'POST', url: `/api/tables/${m.orders.id}/records`, headers: { cookie: m.cookie }, payload: { values } });
  const open = await post({ [m.f.title]: 'Leak', [m.f.status]: 'Open' });
  const done = await post({ [m.f.title]: 'Fixed already', [m.f.status]: 'Done' });
  expect([open.statusCode, done.statusCode, await runs(m)]).toEqual([201, 201, [['Close finished', done.json().id, 'reaches', 'queued', 1]]]);
});

test('an automation deleted while a save it would set off is inside its transaction is waited for and left out: the save goes through every time', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Staying', addNet(m));
  const enqueue = m.h.outbox.enqueue.bind(m.h.outbox);
  const ROUNDS = 20;
  for (let round = 0; round < ROUNDS; round++) {
    const going = await m.automate(m.loads, `Going ${round}`, addNet(m));
    // Another connection deletes it and holds the delete open: the save finds it on and judges it, then queues.
    const holder = await m.h.pool.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from core.automations where id = $1 for update', [going.id]);
      await holder.query('delete from core.automations where id = $1', [going.id]);
      let waited = false;
      const spy = vi.spyOn(m.h.outbox, 'enqueue').mockImplementation(async (c, appId, fired) => {
        const queueing = enqueue(c, appId, fired);
        let settled = false;
        void queueing.then(() => { settled = true; }, () => { settled = true; });
        // The delete commits only once the save's queueing is waiting on the automation it deletes.
        for (let polls = 0; !settled && polls < 20_000; polls++) {
          const { rows } = await m.h.pool.query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like $1`, ['with live as (%']);
          if (rows[0]!.n > 0) { waited = true; break; }
          await new Promise((r) => setImmediate(r));
        }
        await holder.query('commit');
        return queueing;
      });
      try {
        const saved = await m.h.app.inject({ method: 'POST', url: `/api/tables/${m.loads.id}/records`, headers: { cookie: m.cookie },
          payload: { values: { [m.f.ticket]: `T-${round}`, [m.f.unit]: m.r.north.id } } });
        expect([saved.statusCode, waited]).toEqual([201, true]);
        expect((await runs(m)).filter((r) => r[1] === saved.json().id).map((r) => r[0])).toEqual(['Staying']);
      } finally {
        spy.mockRestore();
      }
    } finally {
      await holder.query('rollback');
      holder.release();
    }
  }
  expect((await names(m)).filter((n) => n !== 'Staying')).toEqual([]);
});

test('the watcher is told of runs only once their save is kept: a save refused after its runs were queued leaves none, and tells nothing', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Added', { trigger: { kind: 'added' }, actions: setTitle(m) });
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: setTitle(m) });
  let told = 0;
  m.h.outbox.onQueued = () => { told += 1; };
  // This person sees only work orders titled Leak; a save that would make one anything else is refused at its read-back,
  // after the runs were queued.
  const role = byTable({ [m.orders.id]: { recordFilter: { sql: `${quoteIdent(columnName(m.f.title))} = ?`, params: ['Leak'] } } });
  const limited = new RecordStore(m.h.pool, (ctx, action, tableId) => (ctx.userId === m.ctx.userId ? role : authorize)(ctx, action, tableId), { now: () => NOW, watch: m.h.outbox });
  const outOfSight = { code: 'invalid', message: ROLE_MESSAGES.outOfSight };
  await expect(limited.create(m.ctx, m.orders, { [m.f.title]: 'Other' })).rejects.toMatchObject(outOfSight);
  const leak = await new RecordStore(m.h.pool, authorize, { now: () => NOW }).create(m.ctx, m.orders, { [m.f.title]: 'Leak' });
  await expect(limited.update(m.ctx, m.orders, leak.id, leak.version, { [m.f.title]: 'Fixed' })).rejects.toMatchObject(outOfSight);
  expect([await runs(m), told]).toEqual([[], 0]);
  // Kept, each is told once.
  await limited.create(m.ctx, m.orders, { [m.f.title]: 'Leak' });
  await limited.update(m.ctx, m.orders, leak.id, leak.version, { [m.f.hours]: '1' });
  expect([await names(m), told]).toEqual([['Added', 'Any change'], 2]);
});

test('what automations cost a save: one look at a table with none, a few statements for any number with conditions, and nothing for a save refused first', async () => {
  const m = await buildFarm(makeHarness);
  const quiet = new RecordStore(m.h.pool, authorize, { now: () => NOW });
  const add = async (store: RecordStore) => (await statements(m.h.pool, () => store.create(m.ctx, m.loads, { [m.f.ticket]: 'T', [m.f.unit]: m.r.north.id, [m.f.gross]: '80000', [m.f.tare]: '30000' }))).length;
  let order = await quiet.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Open' });
  const change = async (store: RecordStore) =>
    (await statements(m.h.pool, async () => { order = await store.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: String(order.version) }); })).length;
  const counts = { add: [await add(quiet), await add(m.store)], change: [await change(quiet), await change(m.store)] };
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: setTitle(m) });
  counts.add.push(await add(m.store));
  counts.change.push(await change(m.store));
  await m.automate(m.loads, 'Big loads 1', { ...addNet(m), filter: cond(m.f.net, 'gt', '40000') });
  await m.automate(m.orders, 'Open 1', { trigger: { kind: 'changed', fieldIds: [] }, filter: cond(m.f.status, 'is', 'Open'), actions: setTitle(m) });
  counts.add.push(await add(m.store));
  counts.change.push(await change(m.store));
  for (let n = 2; n <= 11; n++) {
    await m.automate(m.loads, `Big loads ${n}`, { ...addNet(m), filter: cond(m.f.net, 'gt', String(n)) });
    await m.automate(m.orders, `Open ${n}`, { trigger: { kind: 'changed', fieldIds: [] }, filter: cond(m.f.status, 'is', 'Open'), actions: setTitle(m) });
  }
  counts.add.push(await add(m.store));
  counts.change.push(await change(m.store));
  // No watcher; a table with no automation (+ the look); one with no conditions (an add: + the run; a change: + the row
  // held, the fields that differ, the run); one with conditions besides (+ the judging statement: the related tables and
  // the time zone are read once, for it and the read-back); twelve with conditions, the same. An add also counts its
  // record (two statements on the account's billing row); a change counts nothing.
  expect(counts).toEqual({ add: [9, 10, 11, 12, 12], change: [7, 8, 11, 12, 12] });
  // Refused by the role or by the values: no statement asks anything of automations.
  const refusing = new RecordStore(m.h.pool, byTable({ [m.loads.id]: { allowed: false }, [m.orders.id]: { allowed: false } }), { now: () => NOW, watch: m.h.outbox });
  const refused = await statements(m.h.pool, async () => {
    await expect(refusing.create(m.ctx, m.loads, { [m.f.ticket]: 'T' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(refusing.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '1' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(m.store.create(m.ctx, m.loads, { [m.f.gross]: 'heavy' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: 'many' })).rejects.toMatchObject({ code: 'invalid' });
  });
  expect(refused.filter((sql) => sql.includes('core.automation'))).toEqual([]);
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

test('a broken automation never fails a person\'s change either: a `changed` one is queued unjudged when what it watches changes, and a `reaches` one, never known to be reached, is not queued', async () => {
  const m = await buildFarm(makeHarness);
  const changed = await m.automate(m.orders, 'Hours, when done', { trigger: { kind: 'changed', fieldIds: [m.f.hours] }, filter: cond(m.f.status, 'is', 'Done'), actions: setTitle(m) });
  const reaches = await m.automate(m.orders, 'Close finished', closeDone(m));
  for (const a of [changed, reaches]) {
    await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{filter,conditions,0,fieldId}', '"00000000-0000-4000-8000-000000000000"') where id = $1`, [a.id]);
  }
  let order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Open' });
  const save = async (values: Record<string, unknown>) => { order = await m.store.update(m.ctx, m.orders, order.id, order.version, values); };
  await save({ [m.f.title]: 'Hydraulic leak' });
  await save({ [m.f.hours]: '2' });
  await save({ [m.f.status]: 'Done' });
  expect((await m.h.pool.query(`select a.name, r.event, r.judged from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`)).rows
    .map((r) => [r.name, r.event, r.judged])).toEqual([['Close finished', 'reaches', false], ['Hours, when done', 'changed', false]]);
  expect(order.values[m.f.status]).toBe('Done');
});

test('an automation deleted, or turned off, while a save it would set off is under way is not queued, and the save goes through', async () => {
  const m = await buildFarm(makeHarness);
  const gone = await m.automate(m.loads, 'Going', addNet(m));
  const off = await m.automate(m.loads, 'Turning off', addNet(m));
  await m.automate(m.loads, 'Staying', addNet(m));
  // Between the save's first look at the table's automations and its transaction, one is deleted and one turned off.
  const racing: WriteWatcher = { enqueue: (c, appId, fired) => m.h.outbox.enqueue(c, appId, fired), queued: () => undefined,
    applied: (k) => m.h.outbox.applied(k), noteEffect: (c, k, w) => m.h.outbox.noteEffect(c, k, w),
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
