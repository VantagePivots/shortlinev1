import { pausedRefusal } from '@shortline/shared/billing';
import type { ImportView } from '@shortline/shared/import';
import { addAdmin } from '../src/apps/service.js';
import { reserve, setPublicUrl } from '../src/billing/counts.js';
import { setComp, setPaused } from '../src/billing/service.js';
import { withTransaction } from '../src/db.js';
import { capLetter } from '../src/mail/letters.js';
import { listTables } from '../src/schema/service.js';
import { buildFarm } from './farm.js';
import { trackHarnesses, type Harness } from './harness.js';
import { importing } from './importing.js';
import { csvOf } from './sheets.js';

const makeHarness = trackHarnesses();
type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object) => Promise<{ statusCode: number; json(): any }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const setCap = (h: Harness, accountId: string, cap: number | null) => h.pool.query('update core.billing set record_cap = $2 where account_id = $1', [accountId, cap]);
const capMail = async (h: Harness) => { await h.mail.drain(); return h.mailer.sent.filter((m) => /has used/.test(m.subject)).map((m) => [m.to, m.subject]); };
const FULL = 'This account has used all 3 of its records, so this one was not added. Delete records you no longer need, ';

/** An account named Calaway Farms whose owner is Dana Reyes, an app Shop with a table Machines (Name), and an App admin. */
async function farm(h: Harness) {
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [o.userId]);
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  const name = (await call('POST', `/api/tables/${table}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const admin = await h.invitedMember(o.cookie, 'sam@example.com');
  await addAdmin(h.pool, appId, admin.userId);
  const add = (who: Call, n: string) => who('POST', `/api/tables/${table}/records`, { values: { [name]: n } });
  return { o, call, appId, table, name, admin: as(h, admin.cookie), add };
}

test('an add at the cap is refused in words, for the owner and for anyone else, and nothing but adding is', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  const form = (await f.call('POST', `/api/tables/${f.table}/forms`, { name: 'Entry', fields: [{ fieldId: f.name }] })).json().id as string;
  await setCap(h, f.o.accountId, 3);
  const made = [];
  for (const n of ['A', 'B', 'C']) made.push((await f.add(f.call, n)).json());
  const mine = await f.add(f.call, 'D');
  expect([mine.statusCode, mine.json()]).toEqual([403, { error: { code: 'forbidden', message: `${FULL}or move up a plan on the Account page.` } }]);
  expect((await f.add(f.admin, 'D')).json().error.message).toBe(`${FULL}or ask Dana Reyes, the account's owner, to move up a plan.`);
  // A form's save is an add like any other.
  const saved = await f.call('POST', `/api/forms/${form}/records`, { values: { [f.name]: 'D' } });
  expect([saved.statusCode, saved.json()]).toEqual([403, { error: { code: 'forbidden', message: `${FULL}or move up a plan on the Account page.` } }]);
  // Reading, changing and deleting go on; so does every design change.
  expect((await f.call('GET', `/api/tables/${f.table}/records`)).json().items).toHaveLength(3);
  expect((await f.call('PATCH', `/api/tables/${f.table}/records/${made[0].id}`, { version: 1, values: { [f.name]: 'A2' } })).statusCode).toBe(200);
  expect((await f.call('POST', `/api/tables/${f.table}/fields`, { name: 'Year', type: 'number' })).statusCode).toBe(201);
  expect((await f.call('POST', `/api/apps/${f.appId}/tables`, { name: 'Jobs' })).statusCode).toBe(201);
  // A record deleted, or a larger cap, makes room at once.
  expect((await f.call('DELETE', `/api/tables/${f.table}/records/${made[1].id}`)).statusCode).toBe(204);
  expect((await f.add(f.admin, 'D')).statusCode).toBe(201);
  expect((await f.add(f.call, 'E')).statusCode).toBe(403);
  await setCap(h, f.o.accountId, 4);
  expect((await f.add(f.call, 'E')).statusCode).toBe(201);
  expect((await h.pool.query('select record_count::int as n from core.billing where account_id = $1', [f.o.accountId])).rows).toEqual([{ n: 4 }]);
});

test('two adds at the last free record: one is refused, 20 times', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  for (let round = 1; round <= 20; round += 1) {
    await setCap(h, f.o.accountId, round);
    const both = await Promise.all([f.add(f.call, `x${round}`), f.add(f.admin, `y${round}`)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 403]);
  }
  expect((await f.call('GET', `/api/tables/${f.table}/records?limit=100`)).json().items).toHaveLength(20);
});

test('one email at each threshold of a climb, to the owner; a full account that makes room for one and adds one is not written to again', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 20);
  const ids: string[] = [];
  const addN = async (n: number, who = f.call) => { for (let i = 0; i < n; i += 1) ids.push((await f.add(who, `m${ids.length}`)).json().id); };
  const drop = async (n: number) => { for (let i = 0; i < n; i += 1) await f.call('DELETE', `/api/tables/${f.table}/records/${ids.pop()}`); };
  const letters = async () => (await capMail(h)).map((m) => m[1]!.replace('Calaway Farms has used ', '').replace(' of its records', ''));
  await addN(15);
  expect(await capMail(h)).toEqual([]);
  await addN(1, f.admin);                                    // 16 of 20: 80%, and the owner is told though an admin added it
  expect(await capMail(h)).toEqual([['dana@example.com', 'Calaway Farms has used 80% of its records']]);
  await addN(2);                                             // 18: nothing new
  await addN(1);                                             // 19: 95%
  await addN(1);                                             // 20: all of them
  expect(await letters()).toEqual(['80%', '95%', 'all']);
  // The ordinary life of a full account: one deleted, one added, over and over. No letter, however often.
  for (let round = 0; round < 5; round += 1) {
    await drop(1);
    await addN(1);
  }
  expect(await letters()).toEqual(['80%', '95%', 'all']);
  // After the letter at the cap, another is sent only once the count has fallen below 95% and risen again; the 95% one is not repeated on the way.
  await drop(2);                                             // 18: below 95%, not below 80%
  await addN(1);                                             // 19
  expect(await letters()).toEqual(['80%', '95%', 'all']);
  await addN(1);                                             // 20
  expect(await letters()).toEqual(['80%', '95%', 'all', 'all']);
  // After the 95% letter, another only once the count has fallen below 80%; the 80% one is not repeated on the way.
  await drop(5);                                             // 15: below 80%, not below 70%
  await addN(1);                                             // 16
  expect(await letters()).toHaveLength(4);
  await addN(3);                                             // 19
  expect((await letters()).slice(4)).toEqual(['95%']);
  await drop(3);                                             // 16: not below 80%
  await addN(3);                                             // 19
  expect(await letters()).toHaveLength(5);
  // After the 80% letter, another only once the count has fallen below 70%.
  await drop(5);                                             // 14: exactly 70%
  await addN(2);                                             // 16
  expect(await letters()).toHaveLength(5);
  await drop(3);                                             // 13: below 70%
  await addN(3);                                             // 16
  expect((await letters()).slice(5)).toEqual(['80%']);
  await drop(1);                                             // 15
  await addN(1);                                             // 16
  expect(await letters()).toHaveLength(6);
  // A refused add writes no mail and moves nothing.
  await addN(4);
  const before = (await capMail(h)).length;
  expect((await f.add(f.call, 'over')).statusCode).toBe(403);
  expect((await capMail(h)).length).toBe(before);
});

test('a template whose example records do not fit makes nothing; an empty app can always be made', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 0);
  const res = await f.call('POST', '/api/apps', { name: 'Loads', template: 'load-sheets' });
  expect([res.statusCode, res.json().error.code]).toEqual([403, 'forbidden']);
  expect(res.json().error.message).toMatch(/^This account's plan holds no records, so (this one was|these \d+ were) not added\. Move up a plan on the Account page\.$/);
  expect((await f.call('GET', '/api/apps')).json().map((a: { name: string }) => a.name)).toEqual(['Shop']);
  expect((await f.call('POST', '/api/apps', { name: 'Loads' })).statusCode).toBe(201);
});

test('an automation refused at the cap fails its run in the cap\'s words, and is not counted toward turning it off', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Note the load', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'add', tableId: m.units.id, values: [{ fieldId: m.f.unitName, source: { from: 'field', fieldId: m.f.ticket } }] }] });
  const failedInARow = async () => (await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row as number;
  const units = async () => (await m.store.list(m.ctx, m.units, {})).items.map((r) => r.label);
  const before = await units();
  // Room for the loads themselves, and none for what the automation adds.
  for (let n = 1; n <= 3; n += 1) {
    await m.h.pool.query('update core.billing set record_cap = record_count + 1 where account_id = $1', [m.ctx.accountId]);
    await m.store.create(m.ctx, m.loads, { [m.f.ticket]: `T-${n}` });
    await m.h.worker.drain();
  }
  const runs = await m.h.pool.query<{ status: string; outcomes: { text: string }[] }>('select status, outcomes from core.automation_runs where automation_id = $1 order by id', [a.id]);
  expect(runs.rows.map((r) => r.status)).toEqual(['failed', 'failed', 'failed']);
  expect(runs.rows[0]!.outcomes[0]!.text).toMatch(/so this one was not added\. Delete records you no longer need, or ask .+, the account's owner, to move up a plan\.$/);
  expect(await failedInARow()).toBe(0);
  expect(await units()).toEqual(before);
  // With room, the next run adds, and the automation was on throughout.
  await m.h.pool.query('update core.billing set record_cap = null where account_id = $1', [m.ctx.accountId]);
  await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-4' });
  await m.h.worker.drain();
  expect(await units()).toEqual([...before, 'T-4']);
  expect((await m.h.pool.query('select enabled from core.automations where id = $1', [a.id])).rows).toEqual([{ enabled: true }]);
});

test('an account that moves up a plan after filling its cap is emailed again at 80% of the new one', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 3);
  for (const n of ['A', 'B', 'C']) await f.add(f.call, n);
  expect((await capMail(h)).map((m) => m[1]).at(-1)).toBe('Calaway Farms has used all of its records');
  const sent = (await capMail(h)).length;
  await setCap(h, f.o.accountId, 20);
  for (let i = 0; i < 12; i += 1) await f.add(f.call, `n${i}`);        // 15 of 20: under 80%
  expect((await capMail(h)).length).toBe(sent);
  await f.add(f.call, 'n12');                                           // 16 of 20
  expect((await capMail(h)).slice(sent)).toEqual([['dana@example.com', 'Calaway Farms has used 80% of its records']]);
  await f.add(f.call, 'n13');
  expect((await capMail(h)).length).toBe(sent + 1);
});

test('a threshold reached while the process has no address for its letters is not used up: the letter goes at the next add', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 10);
  for (let i = 0; i < 7; i += 1) await f.add(f.call, `n${i}`);
  setPublicUrl(null);
  try { await f.add(f.call, 'eight'); } finally { setPublicUrl('http://localhost:5173'); }   // 8 of 10: 80%, no address
  expect(await capMail(h)).toEqual([]);
  expect((await h.pool.query('select cap_level from core.billing where account_id = $1', [f.o.accountId])).rows).toEqual([{ cap_level: 0 }]);
  await f.add(f.call, 'nine');
  expect((await capMail(h)).map((m) => m[1])).toEqual(['Calaway Farms has used 80% of its records']);
});

test('the letter of an account with a cap of its own names that cap, and does not tell it to move up a plan it cannot move', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 2);
  for (const n of ['A', 'B']) await f.add(f.call, n);
  await h.mail.drain();
  const text = h.mailer.sent.at(-1)!.text;
  expect(text).toMatch(/^Calaway Farms has used all 2 records it is set to hold, so new records can't be added now\. Everything already there can still be read, changed, exported and printed\.\n\nTo add records again, delete records you no longer need: http:\/\/localhost:5173\/account\n\n--\n/);
  expect(text).not.toMatch(/Starter plan holds|move up|next plan|plan is moved up/i);
  // A plan Shortline gave, at the plan's own cap: the account page offers no plan to move to, so the letters do not either.
  const g = await h.signUpVerified('comp@example.com', 'Given Farms');
  await setComp(h.billing.deps, g.accountId, 'starter');
  const call = as(h, g.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  await h.pool.query('update core.billing set record_count = 3999 where account_id = $1', [g.accountId]);
  expect((await call('POST', `/api/tables/${table}/records`, { values: {} })).statusCode).toBe(201);
  const near = (await h.sentTo('comp@example.com')).text;
  expect(near).toBe('Given Farms has used 4,000 of the 5,000 records its Starter plan holds.\n\n'
    + "Nothing changes yet. When all 5,000 are used, new records can't be added until some are deleted. Nothing already there is ever deleted or locked.\n\n"
    + 'See the account: http://localhost:5173/account\n\n--\nShortline (http://localhost:5173) sent this to comp@example.com because you are the owner of the Given Farms account.');
  // An account that pays for its plan is still told of the next one.
  const base = { publicUrl: 'http://localhost:5173', to: 'dana@example.com', accountName: 'Calaway Farms', plan: 'starter' as const, cap: 5000 };
  expect(capLetter({ ...base, records: 5000, level: 100 }).text).toContain('To add records again, delete records you no longer need or move up a plan: http://localhost:5173/account\n\nThe next plan up, Farm, holds 25,000 records for $59 a month.\n\n--');
  expect(capLetter({ ...base, records: 5000, level: 100, fixed: true }).text).toContain('To add records again, delete records you no longer need: http://localhost:5173/account\n\n--');
  expect(capLetter({ ...base, records: 4750, level: 95, fixed: true }).text).toBe('Calaway Farms has used 4,750 of the 5,000 records its Starter plan holds, so 250 are left.\n\n'
    + "Nothing changes yet. When all 5,000 are used, new records can't be added until some are deleted. Nothing already there is ever deleted or locked.\n\n"
    + 'See the account: http://localhost:5173/account\n\n--\nShortline (http://localhost:5173) sent this to dana@example.com because you are the owner of the Calaway Farms account.');
});

test('an add that was let through before the account was paused is refused where it is counted, in the pause\'s words', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  const member = await h.invitedMember(f.o.cookie, 'pat@example.com');
  const count = async () => (await h.pool.query<{ n: number }>('select record_count::int as n from core.billing where account_id = $1', [f.o.accountId])).rows[0]!.n;
  await f.add(f.call, 'A');
  await setPaused(h.billing.deps, f.o.accountId, true);
  // A request reads the pause when it begins; one that began before it reaches the count after it.
  const counted = (userId: string) => withTransaction(h.pool, (c) => reserve(c, { accountId: f.o.accountId, userId }, 1));
  await expect(counted(f.o.userId)).rejects.toMatchObject({ code: 'forbidden', message: pausedRefusal({ owner: true }, 'operator') });
  await expect(counted(member.userId)).rejects.toMatchObject({ code: 'forbidden', message: pausedRefusal({ owner: false, ownerName: 'Dana Reyes' }, 'operator') });
  expect(await count()).toBe(1);
  // Restored, the same add is counted.
  await setPaused(h.billing.deps, f.o.accountId, false);
  await counted(f.o.userId);
  expect(await count()).toBe(2);
});

test('a new table from a file that does not fit is refused whole: no table, no field and no record is made', async () => {
  const t = await importing(makeHarness);
  const { s } = t;
  const count = async () => (await s.h.pool.query<{ n: number }>('select record_count::int as n from core.billing where account_id = $1', [s.ctx.accountId])).rows[0]!.n;
  const tables = async () => (await listTables(s.h.pool, s.ctx.appId)).map((x) => x.name).sort();
  const lines = Array.from({ length: 5 }, (_, i) => [`D-${i}`, String(20 + i)]);
  const view = await t.upload(csvOf(['Ticket', 'Tons'], lines), 'Deliveries 2025.csv', `/api/apps/${s.ctx.appId}/imports`);
  const newTable = { name: 'Deliveries', fields: [{ column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Tons', kind: 'number' }] };
  const [before, had] = [await count(), await tables()];
  await s.h.pool.query('update core.billing set record_cap = record_count + 2 where account_id = $1', [s.ctx.accountId]);
  const checked = (await t.call('POST', `/api/imports/${view.id}/check`, { newTable, sourceVersion: view.sourceVersion })).json() as ImportView;
  expect(checked.check).toMatchObject({ ready: 5, room: 2 });
  const res = await t.call('POST', `/api/imports/${view.id}/run`, { ready: 5, sourceVersion: checked.sourceVersion });
  expect([res.statusCode, res.json()]).toEqual([403, { error: { code: 'forbidden',
    message: `This file has 5 lines ready and the account has room for 2 more records (it has used ${before} of its ${before + 2}), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.` } }]);
  expect([await count(), await tables()]).toEqual([before, had]);
  // With room, the same import makes the table and adds every line.
  await s.h.pool.query('update core.billing set record_cap = null where account_id = $1', [s.ctx.accountId]);
  expect((await t.call('POST', `/api/imports/${view.id}/run`, { ready: 5, sourceVersion: checked.sourceVersion })).json().result).toMatchObject({ added: 5 });
  expect([await count(), await tables()]).toEqual([before + 5, [...had, 'Deliveries'].sort()]);
});
