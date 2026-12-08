import { createServer, connect, type Server, type Socket } from 'node:net';
import pg from 'pg';
import { READS_AT_ONCE, READS_BUSY, READS_WAITING, READ_WAIT_MS, ReadGate } from '../src/records/readGate.js';
import { HealthCheck } from '../src/health.js';
import { createPool } from '../src/db.js';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { qualified } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';
import { addField } from '../src/schema/service.js';
import { buildWorkshop, list, summary } from './reporting.js';
import { addNet, buildFarm } from './farm.js';
import { importing } from './importing.js';
import { storedFile } from './files.js';

const makeHarness = trackHarnesses();
/** A read that ends when the test says. */
function held() { let end!: () => void; const done = new Promise<void>((r) => { end = r; }); return { read: () => done, end }; }

test('one account runs four reads at once; a fifth waits its turn, in order, and another account does not wait', async () => {
  const gate = new ReadGate({ waitMs: 60_000 });
  const first = Array.from({ length: READS_AT_ONCE }, held);
  const running = first.map((h) => gate.run('a', h.read));
  const order: string[] = [];
  const fifth = gate.run('a', async () => { order.push('fifth'); });
  const sixth = gate.run('a', async () => { order.push('sixth'); });
  expect(gate.load('a')).toEqual({ running: 4, waiting: 2 });
  await gate.run('b', async () => { order.push('other account'); });
  first[2]!.end();
  await fifth;
  first[0]!.end();
  await sixth;
  expect(order).toEqual(['other account', 'fifth', 'sixth']);
  for (const h of first) h.end();
  await Promise.all(running);
  expect(gate.load('a')).toEqual({ running: 0, waiting: 0 });
  // A read that throws gives its place back.
  await expect(gate.run('a', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  expect(gate.load('a')).toEqual({ running: 0, waiting: 0 });
});

// Waits the gate's own time limit, set to a twentieth of a second.
test('a read that waited too long, or found the line full, is refused in words and takes no place', async () => {
  const gate = new ReadGate({ atOnce: 1, waiting: 1, waitMs: 50 });
  const h = held();
  const running = gate.run('a', h.read);
  const waits = gate.run('a', async () => 'late');
  await expect(gate.run('a', async () => 'no room')).rejects.toMatchObject({ code: 'busy', message: READS_BUSY });
  await expect(waits).rejects.toMatchObject({ code: 'busy', message: READS_BUSY });
  expect(gate.load('a')).toEqual({ running: 1, waiting: 0 });
  h.end();
  await running;
  expect(await gate.run('a', async () => 'fine')).toBe('fine');
});

test('the limits are the ones the server runs with, and the refusal is a 503 in words a person can act on', async () => {
  expect([READS_AT_ONCE, READS_WAITING, READ_WAIT_MS]).toEqual([4, 20, 5_000]);
  expect(READS_BUSY).toBe('Too many reads are running for this account right now. Try again in a moment.');
  const gate = new ReadGate({ atOnce: 1, waiting: 0 });
  const h = held();
  const running = gate.run('a', h.read);
  const refused = await gate.run('a', async () => 'x').catch((err: unknown) => err);
  expect(refused).toMatchObject({ code: 'busy', status: 503, message: READS_BUSY });
  h.end();
  await running;
});

test('a read that fails before it starts, throws, or rejects gives its place to the next in line, and a value comes back as it was', async () => {
  const gate = new ReadGate({ atOnce: 1, waitMs: 60_000 });
  const h = held();
  const running = gate.run('a', h.read);
  const notAPromise = gate.run('a', (() => { throw new Error('at once'); }) as () => Promise<never>);
  const rejects = gate.run('a', () => Promise.reject(new Error('later')));
  const value = { rows: [1, 2] };
  const last = gate.run('a', async () => value);
  expect(gate.load('a')).toEqual({ running: 1, waiting: 3 });
  h.end();
  await expect(notAPromise).rejects.toThrow('at once');
  await expect(rejects).rejects.toThrow('later');
  expect(await last).toBe(value);
  await running;
  expect(gate.load('a')).toEqual({ running: 0, waiting: 0 });
});

// Waits the gate's own time limit, set to a twentieth of a second.
test('a read that never ends keeps its place: the account\'s others are refused after the wait, another account is not held up', async () => {
  const gate = new ReadGate({ atOnce: 2, waitMs: 50 });
  const never = () => new Promise<never>(() => undefined);
  void gate.run('a', never);
  void gate.run('a', never);
  const started = Date.now();
  await expect(gate.run('a', async () => 'waited')).rejects.toMatchObject({ code: 'busy', message: READS_BUSY });
  expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  expect(gate.load('a')).toEqual({ running: 2, waiting: 0 });
  expect(await gate.run('b', async () => 'b reads')).toBe('b reads');
  expect(gate.load('b')).toEqual({ running: 0, waiting: 0 });
});

test('an account with a hundred reads asked keeps four running and twenty waiting, refuses the rest at once, and another account goes straight in', async () => {
  const gate = new ReadGate({ waitMs: 60_000 });
  const holds = Array.from({ length: READS_AT_ONCE }, held);
  const running = holds.map((h) => gate.run('a', h.read));
  const ran: number[] = [];
  const asked = Array.from({ length: 100 }, (_, i) => gate.run('a', async () => { ran.push(i); }).then(() => 'ran', (err: unknown) => err));
  expect(gate.load('a')).toEqual({ running: READS_AT_ONCE, waiting: READS_WAITING });
  expect(await gate.run('b', async () => 'b first')).toBe('b first');
  for (const h of holds) h.end();
  const answers = await Promise.all(asked);
  await Promise.all(running);
  expect(answers.slice(0, READS_WAITING)).toEqual(Array(READS_WAITING).fill('ran'));
  for (const refused of answers.slice(READS_WAITING)) expect(refused).toMatchObject({ code: 'busy', message: READS_BUSY });
  expect(ran).toEqual(Array.from({ length: READS_WAITING }, (_, i) => i));
  expect(gate.load('a')).toEqual({ running: 0, waiting: 0 });
});

// Waits the gate's own time limit, set to a twentieth of a second.
test('a caller that stops waiting costs a place in line only until its wait ends, and its read never starts', async () => {
  const gate = new ReadGate({ atOnce: 1, waiting: 1, waitMs: 50 });
  const h = held();
  const running = gate.run('a', h.read);
  let started = false;
  // Nobody awaits this one, as when the person has left the page; its refusal is caught so nothing is left unhandled.
  const abandoned = gate.run('a', async () => { started = true; });
  abandoned.catch(() => undefined);
  await expect(gate.run('a', async () => 'no room')).rejects.toMatchObject({ code: 'busy' });
  await vi.waitFor(() => expect(gate.load('a')).toEqual({ running: 1, waiting: 0 }));
  // Its place in line is free again: the next read waits its turn the whole time, rather than being refused at once.
  const asked = Date.now();
  await expect(gate.run('a', async () => 'waits')).rejects.toMatchObject({ code: 'busy' });
  expect(Date.now() - asked).toBeGreaterThanOrEqual(45);
  h.end();
  await running;
  expect(started).toBe(false);
  expect(await gate.run('a', async () => 'fine')).toBe('fine');
});

test('the gate keeps nothing for an account that has no reads running or waiting', async () => {
  const gate = new ReadGate({ atOnce: 1, waiting: 1, waitMs: 20 });
  const kept = () => (gate as unknown as { accounts: Map<string, unknown> }).accounts.size;
  for (let i = 0; i < 200; i++) await gate.run(`account-${i}`, async () => i);
  await Promise.all(Array.from({ length: 50 }, (_, i) => gate.run(`thrown-${i}`, async () => { throw new Error('x'); }).catch(() => undefined)));
  const h = held();
  const running = gate.run('timed-out', h.read);
  await gate.run('timed-out', async () => 'late').catch(() => undefined);
  await gate.run('timed-out', async () => 'full').catch(() => undefined);
  expect(kept()).toBe(1);
  h.end();
  await running;
  expect(kept()).toBe(0);
  expect(gate.load('never seen')).toEqual({ running: 0, waiting: 0 });
  expect(kept()).toBe(0);
});

test('a gate refuses limits that could not work', () => {
  for (const bad of [{ atOnce: 0 }, { atOnce: 1.5 }, { waiting: -1 }, { waitMs: 0 }, { waitMs: Number.NaN }]) {
    expect(() => new ReadGate(bad)).toThrow(/must be/);
  }
  expect(() => new ReadGate({ waiting: 0 })).not.toThrow();
});

test('an account whose reads are stuck is refused a fifth, while another account reads, a save goes through and the health check answers', async () => {
  const h = await makeHarness({ reads: new ReadGate({ waitMs: 100 }) });
  const [a, b] = [await h.signUpVerified('a@example.com'), await h.signUpVerified('b@example.com')];
  const table = async (cookie: string) => {
    const call = (method: 'POST' | 'GET', url: string, payload?: object) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
    const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
    const id = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
    return { id, list: () => call('GET', `/api/tables/${id}/records`), add: () => call('POST', `/api/tables/${id}/records`, { values: {} }) };
  };
  const [mine, theirs] = [await table(a.cookie), await table(b.cookie)];
  // Account A's table is held, so its reads start and do not end.
  const holder = await h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(a.accountId, mine.id)} in access exclusive mode`);
    const stuck = Array.from({ length: READS_AT_ONCE }, () => mine.list());
    await vi.waitFor(() => expect(h.reads.load(a.accountId).running).toBe(READS_AT_ONCE));
    const fifth = await mine.list();
    expect([fifth.statusCode, fifth.json()]).toEqual([503, { error: { code: 'busy', message: READS_BUSY } }]);
    expect((await theirs.list()).statusCode).toBe(200);
    expect((await theirs.add()).statusCode).toBe(201);
    expect((await h.app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
    await holder.query('rollback');
    expect((await Promise.all(stuck)).map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
  } finally {
    holder.release();
  }
});

test('every read of records, in stages 6 and 7 and in reports, goes through the gate once, and a save does not', async () => {
  const w = await buildWorkshop(makeHarness);
  const asked: string[] = [];
  class Spy extends ReadGate {
    override run<T>(accountId: string, read: () => Promise<T>): Promise<T> { asked.push(accountId); return super.run(accountId, read); }
  }
  const store = new RecordStore(w.h.pool, authorize, { reads: new Spy() });
  const { ctx, workOrders: table } = w;
  const none = { match: 'all' as const, conditions: [] };
  const id = (await w.order({ title: 'Leak', machine: w.m.jd.id })).id;
  const photos = (await addField(w.h.pool, ctx, table.id, { name: 'Photos', type: 'attachment' })).id;
  await w.reload();
  const file = await storedFile(w.h, { accountId: ctx.accountId, tableId: table.id, fieldId: photos, uploadedBy: ctx.userId, recordId: id });
  const calls: [string, () => Promise<unknown>][] = [
    ['list', () => store.list(ctx, table, {})],
    ['get', () => store.get(ctx, table, id)],
    ['getMany', () => store.getMany(ctx, table, [id])],
    ['reportPage', () => store.reportPage(ctx, table, list({ columns: [w.f.title] }), 1)],
    ['reportRecords', () => store.reportRecords(ctx, table, list({ columns: [w.f.title] }), async (records) => records.total)],
    ['summarise', () => store.summarise(ctx, table, summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }] }))],
    ['matching', () => store.matching(ctx, table, { filter: none }, 10)],
    ['readExact', () => store.readExact(ctx, table, id)],
    ['matchText', () => store.matchText(ctx, table, null, ['Leak'])],
    ['readableFile', () => store.readableFile(ctx, w.workOrders, file)],
    ['existingIds', () => store.existingIds(ctx, table, [id])],
  ];
  for (const [name, call] of calls) {
    asked.length = 0;
    await call();
    expect([name, asked]).toEqual([name, [ctx.accountId]]);
  }
  asked.length = 0;
  const made = await store.create(ctx, table, { [w.f.title]: 'Belt' });
  await store.update(ctx, table, made.id, made.version, { [w.f.title]: 'Belt 2' });
  expect(asked).toEqual([]);
});

test('every place that makes a store gives it the account\'s limit: a read through each family of routes is seen by the gate', async () => {
  const asked: string[] = [];
  class Spy extends ReadGate {
    override run<T>(accountId: string, read: () => Promise<T>): Promise<T> { asked.push(accountId); return super.run(accountId, read); }
  }
  const reads = new Spy();
  /** Runs `ask`, which answers a 2xx, and says what the gate was asked for while it ran. */
  const through = async (accountId: string, ask: () => Promise<{ statusCode: number; body: string }>) => {
    asked.length = 0;
    const res = await ask();
    expect([res.statusCode < 300, res.body.slice(0, 200)]).toEqual([true, res.body.slice(0, 200)]);
    return asked.includes(accountId);
  };
  const seen: Record<string, boolean> = {};

  const m = await buildFarm(makeHarness, { reads });
  const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
    m.h.app.inject({ method, url, headers: { cookie: m.cookie }, ...(payload ? { payload } : {}) });
  const account = m.ctx.accountId;
  const load = await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id });
  seen.records = await through(account, () => call('GET', `/api/tables/${m.loads.id}/records`));
  const report = { name: 'Loads', kind: 'list', filter: { match: 'all', conditions: [] }, columns: [m.f.ticket], sort: [], groupBy: null, totals: [] };
  seen.reports = await through(account, () => call('POST', `/api/tables/${m.loads.id}/reports/preview`, report));
  const form = { name: 'Load entry', fields: [{ fieldId: m.f.unit, hidden: false, required: false, default: m.r.north.id, keep: true }] };
  const formId = (await call('POST', `/api/tables/${m.loads.id}/forms`, form)).json().id as string;
  seen.forms = await through(account, () => call('GET', `/api/forms/${formId}`));
  const role = { name: 'JD crew', tables: { [m.equipment.id]: { add: false, change: false, delete: false, export: false, fields: {}, records: null },
    [m.orders.id]: { add: false, change: true, delete: false, export: false, fields: {},
    records: { match: 'all', conditions: [{ fieldId: m.f.machine, op: 'is', value: { id: m.r.jd.id, label: null } }] } } } };
  seen.roles = await through(account, () => call('POST', `/api/apps/${m.appId}/roles`, role));
  await m.automate(m.loads, 'Add net', addNet(m));
  expect((await call('POST', `/api/tables/${m.loads.id}/records`, { values: { [m.f.ticket]: 'T-2', [m.f.unit]: m.r.north.id } })).statusCode).toBe(201);
  seen.automations = await through(account, () => call('GET', `/api/apps/${m.appId}/automation-runs`));
  const templated = (await call('POST', '/api/apps', { name: 'Loads', template: 'load-sheets' })).json().id as string;
  seen.apps = await through(account, () => call('GET', `/api/apps/${templated}/examples`));

  const imp = await importing(() => makeHarness({ reads }));
  const upload = await imp.upload(imp.file);
  seen.import = await through(imp.s.ctx.accountId, () => imp.check(upload));
  const photos = (await addField(imp.s.h.pool, imp.s.ctx, imp.s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const row = await imp.s.store.create(imp.s.ctx, imp.s.loads, { [imp.s.f.unit]: imp.s.r.north.id, [imp.s.f.truck]: imp.s.r.truck1.id });
  const fileId = await storedFile(imp.s.h, { accountId: imp.s.ctx.accountId, tableId: imp.s.loads.id, fieldId: photos, uploadedBy: imp.s.ctx.userId, recordId: row.id });
  seen.files = await through(imp.s.ctx.accountId, () => imp.s.h.app.inject({ method: 'GET', url: `/api/files/${fileId}`, headers: { cookie: imp.s.cookie } }));

  expect(seen).toEqual({ records: true, reports: true, forms: true, roles: true, automations: true, apps: true, import: true, files: true });
});

/** The health check's connections to the harness's database, as the server lists them. */
async function healthBackends(h: Harness): Promise<number[]> {
  const { rows } = await h.pool.query(
    `select pid from pg_stat_activity where datname = current_database() and application_name = 'shortline health check' order by pid`);
  return rows.map((r: { pid: number }) => r.pid);
}

/**
 * A connection-level stand-in between the health check and Postgres: it passes bytes both ways until `stall()`, after
 * which it passes nothing, as a network that has stopped answering does. `cut()` ends the next connection that sends
 * anything, at the moment it sends, as a connection the database ended while it sat idle is found to be dead only when
 * it is used. `silent` accepts connections and never answers.
 */
/** A relay to the harness's database, and the URL that goes through it. */
async function relayTo(h: Harness) {
  const db = new URL(h.databaseUrl);
  const between = await relay({ host: db.hostname, port: Number(db.port || 5432) });
  db.hostname = '127.0.0.1';
  db.port = String(between.port);
  return { between, url: db.toString() };
}

async function relay(target: { host: string; port: number } | 'silent') {
  const sockets = new Set<Socket>();
  let stalled = false;
  let cutNext = false;
  let letGo = 0;
  // Half-open allowed, so the relay decides whether the health check's end of a connection is passed on.
  const server: Server = createServer({ allowHalfOpen: true }, (client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => undefined);
    client.on('end', () => {
      letGo++;
      if (target !== 'silent' && !stalled) upstream.end();
    });
    if (target === 'silent') return;
    const upstream = connect(target.port, target.host);
    sockets.add(upstream);
    upstream.on('close', () => { sockets.delete(upstream); client.destroy(); });
    upstream.on('error', () => undefined);
    client.on('close', () => upstream.destroy());
    client.on('data', (b) => {
      if (cutNext) {
        cutNext = false;
        client.destroy();
        return;
      }
      if (!stalled) upstream.write(b);
    });
    upstream.on('data', (b) => { if (!stalled) client.write(b); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    /** Nothing passes from now on, a goodbye included: the health check never hears the database close its side. */
    stall() { stalled = true; },
    cut() { cutNext = true; },
    /** How many connections the health check has ended or let go of. */
    letGo: () => letGo,
    /** Bytes flow again, for connections made from now on; what was held is gone, as on a network that dropped it. */
    resume() { stalled = false; for (const s of sockets) s.destroy(); },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test('the health check has a connection of its own: it answers while every connection of a pool is taken, and says so when the database is gone', async () => {
  const h = await makeHarness();
  const url = h.databaseUrl;
  const pool = createPool(url);
  const health = new HealthCheck(url);
  try {
    const taken = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
    let waiting: Promise<unknown> | undefined;
    try {
      // The pool has nothing left: a statement asked of it waits.
      waiting = pool.query('select 1');
      expect(pool.waitingCount).toBe(1);
      expect(await health.ok()).toBe(true);
    } finally {
      for (const c of taken) c.release();
    }
    await waiting;
  } finally {
    await health.close();
    await pool.end();
  }
  const gone = new HealthCheck('postgres://nobody:nothing@127.0.0.1:1/none', 200);
  expect(await gone.ok()).toBe(false);
  await gone.close();
});

test('the health check keeps one connection: checks reuse it, two at once share one, and once closed it holds none', async () => {
  const h = await makeHarness();
  const health = new HealthCheck(h.databaseUrl);
  try {
    // Two asks before any connection exists make one connection between them.
    expect(await Promise.all([health.ok(), health.ok()])).toEqual([true, true]);
    const once = await healthBackends(h);
    expect(once.length).toBe(1);
    // Two asks while one is out share its answer: one select between them.
    const selects = vi.spyOn(pg.Client.prototype, 'query');
    try {
      expect(await Promise.all([health.ok(), health.ok()])).toEqual([true, true]);
      expect(selects).toHaveBeenCalledTimes(1);
    } finally {
      selects.mockRestore();
    }
    expect(await healthBackends(h)).toEqual(once);
  } finally {
    await health.close();
  }
  await vi.waitFor(async () => expect(await healthBackends(h)).toEqual([]), { timeout: 10_000 });
  expect(await health.ok()).toBe(false);
  expect(await healthBackends(h)).toEqual([]);
});

test('a connection the database ended is dropped and made again at the next ask, which still answers yes', async () => {
  const h = await makeHarness();
  const { between, url } = await relayTo(h);
  const health = new HealthCheck(url);
  try {
    expect(await health.ok()).toBe(true);
    const [before] = await healthBackends(h);
    // The kept connection looks alive until the select is sent on it, and then fails: the same ask makes a new one.
    between.cut();
    expect(await health.ok()).toBe(true);
    await vi.waitFor(async () => expect(await healthBackends(h)).not.toContain(before), { timeout: 10_000 });
    const [after] = await healthBackends(h);
    expect(after).toBeDefined();
    // The database ends the connection and the client hears of it before the next ask.
    await h.pool.query('select pg_terminate_backend($1)', [after]);
    await vi.waitFor(async () => expect(await healthBackends(h)).not.toContain(after), { timeout: 10_000 });
    expect(await health.ok()).toBe(true);
    expect((await healthBackends(h)).length).toBe(1);
  } finally {
    await health.close();
    await between.close();
  }
});

// Waits the health check's own time limit, set to a fifth of a second.
test('closing the health check never waits on a network that has stopped answering', async () => {
  const h = await makeHarness();
  const { between, url } = await relayTo(h);
  const health = new HealthCheck(url, 200);
  try {
    expect(await health.ok()).toBe(true);
    // The connection sits idle; the network then swallows everything, the goodbye included.
    between.stall();
    const started = Date.now();
    const closed = await Promise.race([
      health.close().then(() => 'closed'),
      new Promise((r) => setTimeout(() => r('still closing'), 1_500)),
    ]);
    expect(closed).toBe('closed');
    expect(Date.now() - started).toBeLessThan(1_500);
    await vi.waitFor(() => expect(between.letGo()).toBe(1), { timeout: 10_000 });
  } finally {
    await health.close();
    await between.close();
  }
});

// Waits the health check's own time limit, set to a fifth of a second.
test('a check that hangs answers no within its own time limit, both callers of one hung check are answered, and the next ask connects again', async () => {
  const silent = await relay('silent');
  const hung = new HealthCheck(`postgres://shortline:shortline@127.0.0.1:${silent.port}/shortline`, 200);
  try {
    const started = Date.now();
    expect(await Promise.all([hung.ok(), hung.ok()])).toEqual([false, false]);
    expect(Date.now() - started).toBeLessThan(1_500);
  } finally {
    await hung.close();
    await silent.close();
  }

  const h = await makeHarness();
  const { between, url } = await relayTo(h);
  const health = new HealthCheck(url, 200);
  try {
    expect(await health.ok()).toBe(true);
    // The network stops answering after the connection is made: the select is sent and nothing comes back.
    between.stall();
    const started = Date.now();
    expect(await health.ok()).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_500);
    await vi.waitFor(() => expect(between.letGo()).toBe(1), { timeout: 10_000 });
    // The stalled connection was dropped; the next ask tries a new one, which also hangs, and also answers no in time.
    expect(await health.ok()).toBe(false);
    // The network answers again: the same check connects anew.
    between.resume();
    expect(await health.ok()).toBe(true);
    await vi.waitFor(async () => expect((await healthBackends(h)).length).toBe(1), { timeout: 10_000 });
  } finally {
    await health.close();
    await between.close();
  }
});
