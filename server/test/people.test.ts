import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { appPeople, peopleOfApp } from '../src/accounts/people.js';
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, cookie?: string) => h.app.inject({ method: 'POST', url, payload, ...(cookie ? { headers: { cookie } } : {}) });
const nameOf = async (h: Harness, id: string) => (await h.pool.query<{ name: string | null }>('select name from core.users where id = $1', [id])).rows[0]!.name;
const tokenFor = (h: Harness, email: string) => new URL([...h.mailer.sent].reverse().find((m) => m.to === email)!.text.match(/https?:\S+/)![0]).searchParams.get('token');

test('a name is taken at sign-up, with an invitation and on joining; none is needed, and one too long is refused under name', async () => {
  const h = await makeHarness();
  const signed = await post(h, '/api/auth/signup', { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Calaway Farms', name: '  Ben Calaway ' });
  expect(signed.statusCode).toBe(201);
  const owner = (await h.pool.query<{ id: string; name: string }>("select id, name from core.users where email = 'ben@example.com'")).rows[0]!;
  expect(owner.name).toBe('Ben Calaway');
  const o = await h.signUpVerified('owner@example.com');
  expect(await nameOf(h, o.userId)).toBeNull();
  // Invited by name; joining without one keeps it, joining with one replaces it.
  expect((await post(h, '/api/account/invites', { email: 'miguel@example.com', name: 'Miguel' }, o.cookie)).statusCode).toBe(201);
  const invited = (await h.pool.query<{ id: string; name: string }>("select id, name from core.users where email = 'miguel@example.com'")).rows[0]!;
  expect(invited.name).toBe('Miguel');
  expect((await post(h, '/api/auth/accept-invite', { token: tokenFor(h, 'miguel@example.com'), password: 'member password 1', name: 'Miguel Ortiz' })).statusCode).toBe(200);
  expect(await nameOf(h, invited.id)).toBe('Miguel Ortiz');
  expect((await post(h, '/api/account/invites', { email: 'dana@example.com', name: 'Dana Reyes' }, o.cookie)).statusCode).toBe(201);
  expect((await post(h, '/api/auth/accept-invite', { token: tokenFor(h, 'dana@example.com'), password: 'member password 1' })).statusCode).toBe(200);
  expect((await h.pool.query("select name from core.users where email = 'dana@example.com'")).rows).toEqual([{ name: 'Dana Reyes' }]);
  const long = { name: 'x'.repeat(81) };
  for (const res of [
    await post(h, '/api/auth/signup', { email: 'z@example.com', password: 'correct horse 1', accountName: 'Z', ...long }),
    await post(h, '/api/account/invites', { email: 'y@example.com', ...long }, o.cookie),
  ]) expect([res.statusCode, res.json().error.fields]).toEqual([422, { name: 'Keep the name under 80 characters' }]);
});

test('the people of an app are its owner, its admins and its role holders, by name; anyone else in the account is not one', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('owner@example.com');
  const appId = (await post(h, '/api/apps', { name: 'Shop' }, o.cookie)).json().id as string;
  const [zed, amy, out] = [await h.invitedMember(o.cookie, 'zed@example.com'), await h.invitedMember(o.cookie, 'amy@example.com'), await h.invitedMember(o.cookie, 'out@example.com')];
  await h.pool.query('update core.users set name = $2 where id = $1', [amy.userId, 'amy Field']);
  await addAdmin(h.pool, appId, zed.userId);
  const roleId = randomUUID();
  await h.pool.query(`insert into core.roles (id, app_id, name, definition) values ($1, $2, 'Crew', '{"tables":{}}')`, [roleId, appId]);
  await h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, amy.userId, roleId]);
  const people = [{ userId: amy.userId, name: 'amy Field' }, { userId: o.userId, name: 'owner@example.com' }, { userId: zed.userId, name: 'zed@example.com' }];
  expect(await appPeople(h.pool, o.accountId, appId)).toEqual(people);
  const stranger = await h.signUpVerified();
  expect([...await peopleOfApp(h.pool, o.accountId, appId, [amy.userId.toUpperCase(), out.userId, stranger.userId, 'nope', zed.userId])].sort())
    .toEqual([amy.userId, zed.userId].sort());
  const get = (cookie?: string) => h.app.inject({ method: 'GET', url: `/api/apps/${appId}/people`, ...(cookie ? { headers: { cookie } } : {}) });
  expect([(await get(o.cookie)).json(), (await get(zed.cookie)).json()]).toEqual([people, people]);
  expect([(await get(stranger.cookie)).statusCode, (await get()).statusCode]).toEqual([404, 401]);
  // Made an admin, a role holder holds no role any more: a person has one place in an app.
  await addAdmin(h.pool, appId, amy.userId);
  expect((await h.pool.query('select 1 from core.app_members where user_id = $1', [amy.userId])).rowCount).toBe(0);
  // A role of another app can't be given: the membership row is held to its own app's roles.
  const other = (await post(h, '/api/apps', { name: 'Yard' }, o.cookie)).json().id as string;
  await expect(h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [other, out.userId, roleId])).rejects.toMatchObject({ code: '23503' });
  // A deleted role leaves its people with none.
  await h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, out.userId, roleId]);
  await h.pool.query('delete from core.roles where id = $1', [roleId]);
  expect((await h.pool.query('select 1 from core.app_members')).rowCount).toBe(0);
});

test('a blank name is no name, a name with a control character is refused, and joining checks the name as inviting does', async () => {
  const h = await makeHarness();
  expect((await post(h, '/api/auth/signup', { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm', name: '   ' })).statusCode).toBe(201);
  expect((await h.pool.query("select name from core.users where email = 'ben@example.com'")).rows).toEqual([{ name: null }]);
  const o = await h.signUpVerified();
  const bad = await post(h, '/api/account/invites', { email: 'tab@example.com', name: 'Miguel\tOrtiz' }, o.cookie);
  expect([bad.statusCode, bad.json().error.fields]).toEqual([422, { name: "Your name contains a character that can't be used" }]);
  expect((await h.pool.query("select 1 from core.users where email = 'tab@example.com'")).rowCount).toBe(0);
  expect((await post(h, '/api/account/invites', { email: 'null@example.com', name: null }, o.cookie)).statusCode).toBe(201);
  expect((await h.pool.query("select name from core.users where email = 'null@example.com'")).rows).toEqual([{ name: null }]);
  // A refused name on joining leaves the invitation unspent and the name as it was.
  expect((await post(h, '/api/account/invites', { email: 'eve@example.com', name: 'Eve' }, o.cookie)).statusCode).toBe(201);
  const token = tokenFor(h, 'eve@example.com');
  const long = await post(h, '/api/auth/accept-invite', { token, password: 'member password 1', name: 'é'.repeat(81) });
  expect([long.statusCode, long.json().error.fields]).toEqual([422, { name: 'Keep the name under 80 characters' }]);
  expect((await post(h, '/api/auth/accept-invite', { token, password: 'member password 1', name: ` ${'é'.repeat(80)} ` })).statusCode).toBe(200);
  expect((await h.pool.query("select name from core.users where email = 'eve@example.com'")).rows).toEqual([{ name: 'é'.repeat(80) }]);
  // The account's members answer as they did before people had names.
  expect((await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: o.cookie } })).json()[0])
    .toEqual({ userId: o.userId, email: expect.any(String), isOwner: true, pending: false });
});

test('the people of an app are read within its account only', async () => {
  const h = await makeHarness();
  const a = await h.signUpVerified('a@example.com', 'Farm A');
  const b = await h.signUpVerified('b@example.com', 'Farm B');
  const appId = (await post(h, '/api/apps', { name: 'Shop' }, a.cookie)).json().id as string;
  expect(await appPeople(h.pool, a.accountId, appId)).toEqual([{ userId: a.userId, name: 'a@example.com' }]);
  expect(await appPeople(h.pool, b.accountId, appId)).toEqual([]);
  expect(await appPeople(h.pool, a.accountId, 'nope')).toEqual([]);
  expect([...await peopleOfApp(h.pool, b.accountId, appId, [a.userId, b.userId])]).toEqual([]);
  expect([...await peopleOfApp(h.pool, a.accountId, appId, [])]).toEqual([]);
  // A name of white space only is shown as the email.
  await h.pool.query(`update core.users set name = '  ' where id = $1`, [a.userId]);
  expect(await appPeople(h.pool, a.accountId, appId)).toEqual([{ userId: a.userId, name: 'a@example.com' }]);
  for (const url of [`/api/apps/${appId}/people`, '/api/apps/nope/people', `/api/apps/${randomUUID()}/people`]) {
    const res = await h.app.inject({ method: 'GET', url, headers: { cookie: b.cookie } });
    expect([res.statusCode, res.json().error.code]).toEqual([404, 'not_found']);
  }
});

test('two people of an app with one name are told apart in its list by their emails', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@calawayfarms.com');
  const appId = (await post(h, '/api/apps', { name: 'Shop' }, o.cookie)).json().id as string;
  const [other, ben, out] = [await h.invitedMember(o.cookie, 'dana@example.com'), await h.invitedMember(o.cookie, 'ben@example.com'),
    await h.invitedMember(o.cookie, 'out@example.com')];
  await h.pool.query('update core.users set name = v.name from (values ($1::uuid, $2), ($3::uuid, $4), ($5::uuid, $6), ($7::uuid, $8)) as v(id, name) where core.users.id = v.id',
    [o.userId, 'Dana Reyes', other.userId, 'dana reyes', ben.userId, 'Ben Calaway', out.userId, 'Ben Calaway']);
  await addAdmin(h.pool, appId, other.userId);
  await addAdmin(h.pool, appId, ben.userId);
  // Ben Calaway's namesake has no place in the app, so Ben's name stands alone.
  const [first, second] = [o.userId, other.userId].sort();
  const named = (id: string) => (id === o.userId ? 'Dana Reyes (dana@calawayfarms.com)' : 'dana reyes (dana@example.com)');
  const people = [{ userId: ben.userId, name: 'Ben Calaway' }, { userId: first!, name: named(first!) }, { userId: second!, name: named(second!) }];
  expect(await appPeople(h.pool, o.accountId, appId)).toEqual(people);
  expect((await h.app.inject({ method: 'GET', url: `/api/apps/${appId}/people`, headers: { cookie: o.cookie } })).json()).toEqual(people);
});

test('every name a person types is counted in characters, and one that turns text around or shows nothing is refused, on every route', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const tractors = '\u{1F69C}'.repeat(80);
  const app = await post(h, '/api/apps', { name: tractors }, o.cookie);
  expect([app.statusCode, app.json().name]).toEqual([201, tractors]);
  const appId = app.json().id as string;
  const table = await post(h, `/api/apps/${appId}/tables`, { name: tractors }, o.cookie);
  expect([table.statusCode, table.json().name]).toEqual([201, tractors]);
  const tableId = table.json().id as string;
  const routes: [string, string, (name: unknown) => object, string][] = [
    ['App', '/api/apps', (name) => ({ name }), 'name'],
    ['Table', `/api/apps/${appId}/tables`, (name) => ({ name }), 'name'],
    ['Field', `/api/tables/${tableId}/fields`, (name) => ({ name, type: 'text' }), 'name'],
    ['Form', `/api/tables/${tableId}/forms`, (name) => ({ name, fields: [] }), 'name'],
    ['Report', `/api/tables/${tableId}/reports`, (name) => ({ name, kind: 'list' }), 'name'],
    ['Role', `/api/apps/${appId}/roles`, (name) => ({ name, tables: {} }), 'name'],
    ['Business', '/api/auth/signup', (accountName) => ({ email: 'new@example.com', password: 'correct horse 1', accountName }), 'accountName'],
    ['Your', '/api/account/invites', (name) => ({ email: 'new@example.com', name }), 'name'],
  ];
  for (const [kind, url, body, key] of routes) {
    const said = async (name: unknown) => {
      const res = await post(h, url, body(name), o.cookie);
      return [res.statusCode, res.json().error?.fields?.[key]];
    };
    expect(await said('\u{1F69C}'.repeat(81)), kind).toEqual([422, 'Keep the name under 80 characters']);
    expect(await said('Shop\u202Erotcart'), kind).toEqual([422, `${kind} name contains a character that can't be used`]);
    expect(await said('Shop\u2028Yard'), kind).toEqual([422, `${kind} name contains a character that can't be used`]);
    expect(await said('\u200B\u2060'), kind).toEqual([422, kind === 'Your' ? "Your name contains a character that can't be used" : `${kind} name can't be blank`]);
  }
  // A person's name that is not text is not blank: a person may have none.
  const five = await post(h, '/api/account/invites', { email: 'five@example.com', name: 5 }, o.cookie);
  expect([five.statusCode, five.json().error.fields]).toEqual([422, { name: "Your name contains a character that can't be used" }]);
  expect((await h.pool.query("select 1 from core.users where email in ('new@example.com', 'five@example.com')")).rowCount).toBe(0);
});

test("a place given is read back from the app's account only", async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const appId = (await post(h, '/api/apps', { name: 'Shop' }, o.cookie)).json().id as string;
  const m = await h.invitedMember(o.cookie, 'miguel@example.com');
  const sent = vi.spyOn(pg.Client.prototype, 'query');
  try {
    const res = await h.app.inject({ method: 'PUT', url: `/api/apps/${appId}/members/${m.userId}`, headers: { cookie: o.cookie }, payload: { role: 'admin' } });
    expect([res.statusCode, res.json().role]).toEqual([200, 'admin']);
    const readBack = sent.mock.calls.map(([sql]) => String(sql)).filter((sql) => /from core\.users u where u\.id = \$1/.test(sql));
    expect(readBack).toHaveLength(1);
    expect(readBack[0]).toMatch(/u\.account_id = \$\d/);
  } finally {
    sent.mockRestore();
  }
});
