import { addAdmin } from '../src/apps/service.js';
import { upload } from './files.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object) => Promise<{ statusCode: number; json(): any; body: string }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const setState = (h: Harness, accountId: string, state: string, why: string | null = null) =>
  h.pool.query('update core.billing set state = $2, paused_why = $3 where account_id = $1', [accountId, state, why]);
const MINE = 'This account is paused because its trial has ended, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.';
const THEIRS = "This account is paused, so nothing can be added or changed. Ask Dana Reyes, the account's owner, about it; everything is still here.";

async function farm(h: Harness) {
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [o.userId]);
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  const name = (await call('POST', `/api/tables/${table}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const rec = (await call('POST', `/api/tables/${table}/records`, { values: { [name]: 'JD 8245R' } })).json();
  const report = (await call('POST', `/api/tables/${table}/reports`, { name: 'All machines', kind: 'list', filter: { match: 'all', conditions: [] }, columns: [name], sort: [], groupBy: null, totals: [] })).json();
  const photos = (await call('POST', `/api/tables/${table}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  const admin = await h.invitedMember(o.cookie, 'sam@example.com');
  await addAdmin(h.pool, appId, admin.userId);
  return { o, call, admin: as(h, admin.cookie), adminCookie: admin.cookie, appId, table, name, photos, rec, report };
}

const csvForm = () => {
  const form = new FormData();
  form.append('file', new File([new TextEncoder().encode('Name\nA\n')], 'loads.csv', { type: 'text/csv' }));
  return form;
};

test('a paused account: every write and design change is refused in words, and every read works', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setState(h, f.o.accountId, 'paused', 'trial');
  const writes: [Parameters<Call>[0], string, object?][] = [
    ['POST', `/api/tables/${f.table}/records`, { values: { [f.name]: 'New' } }],
    ['PATCH', `/api/tables/${f.table}/records/${f.rec.id}`, { version: 1, values: { [f.name]: 'Changed' } }],
    ['DELETE', `/api/tables/${f.table}/records/${f.rec.id}`],
    ['POST', `/api/tables/${f.table}/fields`, { name: 'Year', type: 'number' }],
    ['PATCH', `/api/tables/${f.table}`, { name: 'Tractors' }],
    ['DELETE', `/api/tables/${f.table}`],
    ['POST', `/api/apps/${f.appId}/tables`, { name: 'Jobs' }],
    ['POST', `/api/tables/${f.table}/forms`, { name: 'Entry', fields: [] }],
    ['DELETE', `/api/reports/${f.report.id}`],
    ['PUT', `/api/apps/${f.appId}/home`, { reportIds: [], version: 1 }],
    ['PATCH', `/api/apps/${f.appId}`, { name: 'Yard' }],
    ['POST', `/api/tables/${f.table}/automations`, {}],
    ['POST', `/api/apps/${f.appId}/examples/remove`],
    ['PUT', `/api/apps/${f.appId}/members/${f.o.userId}`, { role: 'admin' }],
  ];
  for (const [method, url, payload] of writes) {
    for (const [who, words] of [[f.call, MINE], [f.admin, THEIRS]] as const) {
      const res = await who(method, url, payload);
      expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, { error: { code: 'forbidden', message: words } }]);
    }
  }
  expect((await f.call('POST', '/api/apps', { name: 'Yard' })).json()).toEqual({ error: { code: 'forbidden', message: MINE } });
  expect((await f.call('POST', '/api/apps', { name: 'Yard', template: 'equipment' })).json()).toEqual({ error: { code: 'forbidden', message: MINE } });
  expect((await f.call('DELETE', `/api/apps/${f.appId}`)).json()).toEqual({ error: { code: 'forbidden', message: MINE } });
  expect((await f.admin('DELETE', `/api/apps/${f.appId}`)).json()).toEqual({ error: { code: 'forbidden', message: THEIRS } });
  // A file is refused before a byte of it is kept.
  const sent = await upload(h, f.o.cookie, f.table, f.photos, { name: 'note.txt', bytes: new TextEncoder().encode('a note') });
  expect([sent.statusCode, sent.json().error.message]).toEqual([403, MINE]);
  expect((await h.pool.query('select count(*)::int as n from core.files')).rows).toEqual([{ n: 0 }]);
  // An import's upload, into a table and into a new one, is refused before a byte is kept.
  for (const url of [`/api/tables/${f.table}/imports`, `/api/apps/${f.appId}/imports`]) {
    const res = await h.app.inject({ method: 'POST', url, headers: { cookie: f.o.cookie }, payload: csvForm() });
    expect([url, res.statusCode, res.json().error.message]).toEqual([url, 403, MINE]);
  }
  expect((await h.pool.query('select count(*)::int as n from core.imports')).rows).toEqual([{ n: 0 }]);
  expect((await h.pool.query('select count(*)::int as n from core.files')).rows).toEqual([{ n: 0 }]);
  // Nothing was changed, and everything can be read, run and exported; the rights say so before anyone tries.
  expect((await f.call('GET', `/api/tables/${f.table}/records/${f.rec.id}`)).json().values[f.name]).toBe('JD 8245R');
  expect((await f.call('GET', `/api/tables/${f.table}/records`)).json().items).toHaveLength(1);
  expect((await f.call('GET', `/api/reports/${f.report.id}/run`)).statusCode).toBe(200);
  expect((await f.call('GET', `/api/reports/${f.report.id}/export?format=csv`)).statusCode).toBe(200);
  expect((await f.call('GET', `/api/tables/${f.table}`)).json().access).toMatchObject({ design: false, add: false, change: false, delete: false, export: true });
  expect((await f.call('GET', '/api/apps')).json()).toEqual([{ id: f.appId, name: 'Shop', role: 'owner', timeZone: 'UTC', frozen: true }]);
});

test('restored, the very next write goes through; another account was never touched', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  const other = await h.signUpVerified('other@example.com');
  await setState(h, f.o.accountId, 'paused', 'unpaid');
  expect((await f.call('POST', `/api/tables/${f.table}/records`, { values: { [f.name]: 'New' } })).statusCode).toBe(403);
  expect((await as(h, other.cookie)('POST', '/api/apps', { name: 'Theirs' })).statusCode).toBe(201);
  await setState(h, f.o.accountId, 'active');
  expect((await f.call('POST', `/api/tables/${f.table}/records`, { values: { [f.name]: 'New' } })).statusCode).toBe(201);
  expect((await f.call('GET', `/api/tables/${f.table}`)).json().access).toMatchObject({ design: true, add: true });
  expect((await f.call('GET', '/api/apps')).json()).toEqual([{ id: f.appId, name: 'Shop', role: 'owner', timeZone: 'UTC' }]);
  // Every other state lets writes through.
  for (const state of ['trial', 'past_due', 'comp']) {
    await setState(h, f.o.accountId, state);
    expect([state, (await f.call('POST', `/api/tables/${f.table}/records`, { values: { [f.name]: state } })).statusCode]).toEqual([state, 201]);
  }
});

test('signing in, the people of the account and an invitation still work while it is paused', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setState(h, f.o.accountId, 'paused', 'trial');
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'dana@example.com', password: 'correct horse 1' } })).statusCode).toBe(200);
  expect((await f.call('GET', '/api/account/members')).json()).toHaveLength(2);
  expect((await f.call('POST', '/api/account/invites', { email: 'new@example.com' })).statusCode).toBe(201);
  // The owner's App admin ticks are not gated either.
  const adminId = (await h.pool.query<{ user_id: string }>('select user_id from core.app_admins')).rows[0]!.user_id;
  expect((await f.call('DELETE', `/api/apps/${f.appId}/admins/${adminId}`)).statusCode).toBe(204);
});
