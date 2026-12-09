import { randomUUID } from 'node:crypto';
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { TRIAL_DAYS } from '@shortline/shared/plans';
import type { ImportView } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import { automationContext, resolveAppContext } from '../src/access/context.js';
import { createAutomation } from '../src/automations/service.js';
import { counterOf, recount, reserve, roomOf } from '../src/billing/counts.js';
import { withTransaction } from '../src/db.js';
import { RecordStore } from '../src/records/store.js';
import { getTable } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';
import { csvOf } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined };
type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => Promise<{ statusCode: number; json(): any }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const kept = async (h: Harness, accountId: string) => Number((await h.pool.query<{ n: string }>('select record_count::text as n from core.billing where account_id = $1', [accountId])).rows[0]!.n);
/** Every record of every table of the account, counted afresh. */
async function counted(h: Harness, accountId: string): Promise<number> {
  const tables = await h.pool.query<{ id: string }>('select t.id from core.tables t join core.apps a on a.id = t.app_id where a.account_id = $1', [accountId]);
  let n = 0;
  for (const t of tables.rows) n += Number((await h.pool.query<{ n: string }>(`select count(*)::text as n from ${qualified(accountId, t.id)}`)).rows[0]!.n);
  return n;
}
const expectExact = async (h: Harness, accountId: string, n: number) => expect([await kept(h, accountId), await counted(h, accountId)]).toEqual([n, n]);
/** An app with Machines (Name) and Jobs (Title, required; Machine, a link to Machines). */
async function shop(h: Harness) {
  const o = await h.signUpVerified('owner@example.com');
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const machines = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  const jobs = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Jobs' })).json().id as string;
  const name = (await call('POST', `/api/tables/${machines}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const title = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Title', type: 'text', required: true })).json().id as string;
  const machine = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Machine', type: 'link', config: { targetTableId: machines } })).json().id as string;
  return { o, call, appId, machines, jobs, name, title, machine };
}

/** The trial's last day of an account made between two readings of the clock: the one day, or either of two when midnight in its zone fell between them. */
const lastDays = (zone: string, before: Date, after: Date) => [before, after].map((at) => addDays(todayIn(zone, at), TRIAL_DAYS));

test('a new account has a billing row: a trial on the Starter plan whose last day is 30 days on in its own time zone, with no records', async () => {
  const h = await makeHarness();
  const started = new Date();
  const o = await h.signUpVerified();
  const row = async (accountId: string) => (await h.pool.query(`select plan, state, record_count::text as records, record_cap, cap_level,
    trial_ends_on::text as last, trialing, customer_id from core.billing where account_id = $1`, [accountId])).rows;
  const mine = await row(o.accountId);
  expect(mine).toEqual([{ plan: 'starter', state: 'trial', records: '0', record_cap: null, cap_level: 0, last: expect.any(String), trialing: false, customer_id: null }]);
  expect(lastDays('UTC', started, new Date())).toContain(mine[0]!.last);
  expect(await roomOf(h.pool, o.accountId)).toEqual({ records: 0, cap: 5000, room: 5000 });
  // The last day is counted from the account's own date, which can be a day ahead of UTC's.
  const before = new Date();
  const signup = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
    payload: { email: 'kiri@example.com', password: 'correct horse 1', accountName: 'Line Islands', timeZone: 'Pacific/Kiritimati' } });
  expect(signup.statusCode).toBe(201);
  const far = (await h.pool.query<{ id: string }>(`select account_id as id from core.users where email = 'kiri@example.com'`)).rows[0]!.id;
  expect(lastDays('Pacific/Kiritimati', before, new Date())).toContain((await row(far))[0]!.last);
  // A day ahead of UTC's for ten hours of every day: the two are told apart at a fixed moment, whatever the hour of this run.
  expect(lastDays('Pacific/Kiritimati', new Date('2026-12-07T15:00:00Z'), new Date('2026-12-07T15:00:00Z'))).toEqual(['2027-01-07', '2027-01-07']);
  expect(lastDays('UTC', new Date('2026-12-07T15:00:00Z'), new Date('2026-12-07T15:00:00Z'))).toEqual(['2027-01-06', '2027-01-06']);
});

test('the count is exact after every kind of write', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  const id = s.o.accountId;
  const jd = (await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: 'JD 8245R' } })).json();
  const add = (title: unknown, machine: string | null = jd.id) => s.call('POST', `/api/tables/${s.jobs}/records`, { values: { [s.title]: title, [s.machine]: machine } });
  const [a, b] = [(await add('Leak')).json(), (await add('Filter')).json()];
  await expectExact(h, id, 3);
  // A change adds nothing; a save refused for a value, and one undone by its link's record being gone, add nothing.
  expect((await s.call('PATCH', `/api/tables/${s.jobs}/records/${a.id}`, { version: a.version, values: { [s.title]: 'Hydraulic leak' } })).statusCode).toBe(200);
  expect((await add('')).statusCode).toBe(422);
  expect((await add('Ghost', '999999')).statusCode).toBe(422);
  await expectExact(h, id, 3);
  // A record others link to is not deleted; one that is deleted is given back.
  expect((await s.call('DELETE', `/api/tables/${s.machines}/records/${jd.id}`)).statusCode).toBe(409);
  expect((await s.call('DELETE', `/api/tables/${s.jobs}/records/${b.id}`)).statusCode).toBe(204);
  expect((await s.call('DELETE', `/api/tables/${s.jobs}/records/${b.id}`)).statusCode).toBe(404);
  await expectExact(h, id, 2);
  // Many at once, kept and undone: the transaction that adds them counts them once, at its end; and a record taken away
  // only if it is unchanged.
  const store = new RecordStore(h.pool, authorize, { watch: h.outbox });
  const ctx = await resolveAppContext(h.pool, { userId: s.o.userId, email: 'owner@example.com', accountId: id, accountName: 'Test Farm', isOwner: true }, s.appId);
  const jobs = (await getTable(h.pool, s.jobs))!;
  const bulk = await store.bulkAdd(ctx, jobs);
  const five = Array.from({ length: 5 }, (_, i) => ({ [s.title]: `Job ${i}` }));
  const made = await withTransaction(h.pool, async (c) => {
    const ids = [...await bulk.add(c, five.slice(0, 2)), ...await bulk.add(c, five.slice(2))];
    await reserve(c, counterOf(ctx), bulk.added);
    return ids;
  });
  expect(bulk.added).toBe(5);
  await expect(withTransaction(h.pool, async (c) => { await bulk.add(c, five); throw new Error('undone'); })).rejects.toThrow('undone');
  await expectExact(h, id, 7);
  expect(await store.deleteUnchanged(ctx, jobs, made[0]!, 1)).toBe('deleted');
  expect(await store.deleteUnchanged(ctx, jobs, made[0]!, 1)).toBe('gone');
  expect(await store.deleteUnchanged(ctx, jobs, a.id, 1)).toBe('changed');
  await expectExact(h, id, 6);
  // An automation's add is counted once however often its run is delivered.
  const machines = (await getTable(h.pool, s.machines))!;
  const auto = await createAutomation(h.pool, store, ctx, s.machines, { name: 'Name it', enabled: true, filter: { match: 'all', conditions: [] },
    trigger: { kind: 'added' }, actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: s.name, source: { from: 'fixed', value: 'x' } }] }] });
  const run = (await h.pool.query<{ id: string }>(`insert into core.automation_runs (automation_id, app_id, record_id, event, depth, status, claimed_at)
    values ($1, $2, null, 'added', 1, 'running', now()) returning id::text as id`, [auto.id, s.appId])).rows[0]!.id;
  const cause = { runId: run, actionId: 'a1', automationId: auto.id, depth: 1, forRecord: null };
  const byAuto = automationContext(id, s.appId, auto.id);
  expect((await store.createFor(byAuto, machines, { [s.name]: 'Planter' }, cause)).already).toBe(false);
  expect((await store.createFor(byAuto, machines, { [s.name]: 'Planter' }, cause)).already).toBe(true);
  await expectExact(h, id, 7);
  // A template's examples are counted with the app they come in, and given back when they are removed.
  const loads = (await s.call('POST', '/api/apps', { name: 'Loads', template: 'load-sheets' })).json().id as string;
  const examples = (await h.pool.query<{ n: number }>(
    'select count(*)::int as n from core.example_records e join core.tables t on t.id = e.table_id where t.app_id = $1', [loads])).rows[0]!.n;
  expect(examples).toBeGreaterThan(0);
  await expectExact(h, id, 7 + examples);
  expect((await s.call('POST', `/api/apps/${loads}/examples/remove`)).statusCode).toBe(200);
  await expectExact(h, id, 7);
  // An import into a new table counts its records once.
  const form = new FormData();
  form.append('file', new File([new Uint8Array(csvOf(['Ticket', 'Tons'], [['T-1', '12'], ['T-2', '14'], ['T-3', '9']]))], 'deliveries.csv'));
  const uploaded = (await h.app.inject({ method: 'POST', url: `/api/apps/${s.appId}/imports`, headers: { cookie: s.o.cookie }, payload: form })).json() as ImportView;
  const newTable = { name: 'Deliveries', fields: [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Tons', kind: 'number' }] };
  const checked = (await s.call('POST', `/api/imports/${uploaded.id}/check`, { newTable, sourceVersion: uploaded.sourceVersion })).json() as ImportView;
  expect((await s.call('POST', `/api/imports/${uploaded.id}/run`, { ready: 3, sourceVersion: checked.sourceVersion })).statusCode).toBe(200);
  await expectExact(h, id, 10);
  // A table and an app give their records back when they are dropped; another account's count never moves.
  const other = await h.signUpVerified('other@example.com');
  expect((await s.call('DELETE', `/api/tables/${s.jobs}`)).statusCode).toBe(204);
  await expectExact(h, id, 5);
  expect((await s.call('DELETE', `/api/apps/${s.appId}`)).statusCode).toBe(204);
  await expectExact(h, id, 0);
  expect(await kept(h, other.accountId)).toBe(0);
});

test('a delete from a table with an attachment field gives its record back with its files', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  await s.call('POST', `/api/tables/${s.machines}/fields`, { name: 'Photos', type: 'attachment' });
  const made = (await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: 'Baler' } })).json();
  await expectExact(h, s.o.accountId, 1);
  expect((await s.call('DELETE', `/api/tables/${s.machines}/records/${made.id}`)).statusCode).toBe(204);
  await expectExact(h, s.o.accountId, 0);
});

test('an add and a delete at the same moment keep the count exact, 20 times', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  let last = (await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: 'M0' } })).json();
  for (let round = 1; round <= 20; round += 1) {
    const [made, gone] = await Promise.all([
      s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: `M${round}` } }),
      s.call('DELETE', `/api/tables/${s.machines}/records/${last.id}`),
    ]);
    expect([made.statusCode, gone.statusCode]).toEqual([201, 204]);
    last = made.json();
    await expectExact(h, s.o.accountId, 1);
  }
});

test('a recount corrects a count that drifted and says by how much; one that is right is left as it is', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  for (const n of ['A', 'B', 'C']) await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: n } });
  const said: string[] = [];
  const log = { warn: (d: { pgMessage: string }, m: string) => { said.push(`${m}: ${d.pgMessage}`); } };
  expect(await recount(h.pool, s.o.accountId, log)).toEqual({ counted: 3, drift: 0 });
  expect(said).toEqual([]);
  await h.pool.query('update core.billing set record_count = 99 where account_id = $1', [s.o.accountId]);
  expect(await recount(h.pool, s.o.accountId, log)).toEqual({ counted: 3, drift: -96 });
  expect(said).toEqual([`record count corrected: account ${s.o.accountId}: kept 99, counted 3`]);
  await expectExact(h, s.o.accountId, 3);
  expect((await h.pool.query('select recounted_at is not null as done from core.billing where account_id = $1', [s.o.accountId])).rows).toEqual([{ done: true }]);
  // Records added while it counts are neither lost nor counted twice.
  await h.pool.query('update core.billing set record_count = 1 where account_id = $1', [s.o.accountId]);
  await Promise.all([recount(h.pool, s.o.accountId, quiet),
    ...Array.from({ length: 12 }, (_, i) => s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: `N${i}` } }))]);
  await expectExact(h, s.o.accountId, 15);
  // An account with no billing row is not counted, and nothing is written.
  expect(await recount(h.pool, randomUUID(), quiet)).toBeNull();
  expect((await h.pool.query<{ n: number }>('select count(*)::int as n from core.billing')).rows[0]!.n).toBe(1);
});
