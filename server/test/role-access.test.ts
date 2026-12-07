import { addAdmin } from '../src/apps/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { buildCrew } from './crew.js';
import { trackHarnesses } from './harness.js';
import { watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

test("a person's role: given, changed and taken away by the app's designers; App admin only by the owner; the next request follows it", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const members = `/api/apps/${w.appId}/members`;
  const owner = k.as(w);
  const list = (await owner('GET', members)).json() as { userId: string; name: string; role: string | null }[];
  expect(list.map((m) => [m.name, m.role])).toEqual([['Ben Calaway', 'owner'], ['Dana Reyes', k.roles.crew.id], ['Miguel Ortiz', k.roles.crew.id],
    ['nobody@example.com', null], ['Rosa Lind', k.roles.office.id]]);
  const put = (who: ReturnType<typeof k.as>, userId: string, role: unknown) => who('PUT', `${members}/${userId}`, { role });
  const { miguel, dana, rosa, nobody } = k.people;
  // What is stored for a person in the app: whether they are an App admin, and the role they hold.
  const place = async (userId: string) => [
    (await w.h.pool.query('select 1 from core.app_admins where app_id = $1 and user_id = $2', [w.appId, userId])).rowCount,
    (await w.h.pool.query<{ role_id: string }>('select role_id from core.app_members where app_id = $1 and user_id = $2', [w.appId, userId])).rows.map((r) => r.role_id),
  ];
  // The apps each person may open, with their place in it.
  expect([(await k.as(miguel)('GET', '/api/apps')).json(), (await k.as(nobody)('GET', '/api/apps')).json(), (await owner('GET', '/api/apps')).json()])
    .toEqual([[{ id: w.appId, name: 'Shop', role: 'member' }], [], [{ id: w.appId, name: 'Shop', role: 'owner' }]]);
  // Miguel moves to Office, then holds nothing.
  expect(await place(miguel.userId)).toEqual([0, [k.roles.crew.id]]);
  const moved = await put(owner, miguel.userId, k.roles.office.id);
  expect([moved.statusCode, moved.json()]).toEqual([200, { userId: miguel.userId, name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: k.roles.office.id }]);
  expect(await place(miguel.userId)).toEqual([0, [k.roles.office.id]]);
  expect((await put(owner, miguel.userId, null)).json().role).toBeNull();
  expect(await place(miguel.userId)).toEqual([0, []]);
  expect((await k.as(miguel)('GET', '/api/apps')).json()).toEqual([]);
  // App admin is the owner's to give and take; an admin gives roles to others.
  expect((await put(owner, dana.userId, 'admin')).json().role).toBe('admin');
  expect((await w.h.pool.query('select 1 from core.app_members where user_id = $1', [dana.userId])).rowCount).toBe(0);
  expect(await place(dana.userId)).toEqual([1, []]);
  expect((await k.as(dana)('GET', '/api/apps')).json()).toEqual([{ id: w.appId, name: 'Shop', role: 'admin' }]);
  const asDana = k.as(dana);
  expect((await put(asDana, miguel.userId, k.roles.crew.id)).json().role).toBe(k.roles.crew.id);
  expect((await asDana('GET', members)).json().map((m: { name: string; role: string | null }) => [m.name, m.role]))
    .toEqual([['Ben Calaway', 'owner'], ['Dana Reyes', 'admin'], ['Miguel Ortiz', k.roles.crew.id], ['nobody@example.com', null], ['Rosa Lind', k.roles.office.id]]);
  const ownerOnly = { error: { code: 'forbidden', message: 'Only the account owner can give or take away App admin' } };
  for (const res of [await put(asDana, rosa.userId, 'admin'), await put(asDana, dana.userId, null), await put(asDana, dana.userId, k.roles.crew.id)]) expect([res.statusCode, res.json()]).toEqual([403, ownerOnly]);
  expect([await place(rosa.userId), await place(dana.userId)]).toEqual([[0, [k.roles.office.id]], [1, []]]);
  // The owner takes App admin away by giving a role, and a role holder may not see or change anyone's place.
  expect((await put(owner, dana.userId, k.roles.crew.id)).json().role).toBe(k.roles.crew.id);
  expect(await place(dana.userId)).toEqual([0, [k.roles.crew.id]]);
  const noAccess = { error: { code: 'forbidden', message: "You don't have access to this app" } };
  for (const res of [await asDana('GET', members), await put(asDana, nobody.userId, k.roles.crew.id)]) expect([res.statusCode, res.json()]).toEqual([403, noAccess]);
  // What cannot be: the owner's place, a role of another app, anything that is not a role, a person of another account.
  const fields = async (res: ReturnType<typeof put>) => [(await res).statusCode, (await res).json().error.fields];
  expect(await fields(put(owner, w.ctx.userId, null))).toEqual([422, { role: 'The account owner always has full access' }]);
  const yard = (await owner('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  const elsewhere = (await owner('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  for (const role of [elsewhere, '00000000-0000-4000-8000-000000000000', 'boss', 7, undefined, 'ADMIN', '']) {
    expect(await fields(put(owner, nobody.userId, role))).toEqual([422, { role: 'Choose App admin, a role of this app, or no role' }]);
  }
  const stranger = await w.h.signUpVerified();
  for (const id of [stranger.userId, 'nope', '00000000-0000-4000-8000-000000000000']) expect((await put(owner, id, null)).json()).toEqual(NOT_FOUND);
  expect(await place(nobody.userId)).toEqual([0, []]);
  // Another account, and no one signed in, are told nothing of the app.
  const other = k.as({ cookie: stranger.cookie });
  for (const [method, url] of [['GET', members], ['PUT', `${members}/${nobody.userId}`]] as const) {
    expect([method, (await other(method, url, { role: null })).json()]).toEqual([method, NOT_FOUND]);
    expect([method, (await k.as(null)(method, url, { role: null })).statusCode]).toEqual([method, 401]);
  }
  // A role id is answered as the database writes it, whatever its capitals.
  expect((await put(owner, nobody.userId, k.roles.office.id.toUpperCase())).json().role).toBe(k.roles.office.id);
  // An invitation not yet accepted is a person of the account, and can be given a place before they join.
  await owner('POST', '/api/account/invites', { email: 'waiting@example.com' });
  const waiting = ((await owner('GET', members)).json() as { userId: string; email: string; pending: boolean }[]).find((m) => m.email === 'waiting@example.com')!;
  expect(waiting.pending).toBe(true);
  expect((await put(owner, waiting.userId, k.roles.crew.id)).json()).toEqual({ userId: waiting.userId, name: 'waiting@example.com', email: 'waiting@example.com', pending: true, role: k.roles.crew.id });
});

test('the apps a person may open come with their place in each, by name ignoring case', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const owner = k.as(w);
  const made = async (name: string) => (await owner('POST', '/api/apps', { name })).json().id as string;
  const [barn, yard, attic] = [await made('barn'), await made('Yard'), await made('Attic')];
  await addAdmin(w.h.pool, barn, k.people.dana.userId);
  const yardRole = (await owner('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  expect((await owner('PUT', `/api/apps/${yard}/members/${k.people.dana.userId}`, { role: yardRole })).statusCode).toBe(200);
  expect((await k.as(k.people.dana)('GET', '/api/apps')).json()).toEqual([
    { id: barn, name: 'barn', role: 'admin' }, { id: w.appId, name: 'Shop', role: 'member' }, { id: yard, name: 'Yard', role: 'member' },
  ]);
  expect((await owner('GET', '/api/apps')).json()).toEqual([
    { id: attic, name: 'Attic', role: 'owner' }, { id: barn, name: 'barn', role: 'owner' }, { id: w.appId, name: 'Shop', role: 'owner' }, { id: yard, name: 'Yard', role: 'owner' },
  ]);
  // Another account's owner lists only the apps of their own account.
  expect((await k.as({ cookie: (await w.h.signUpVerified()).cookie })('GET', '/api/apps')).json()).toEqual([]);
});

test('making a person App admin and giving them a role at once leaves them exactly one place in the app', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const who = k.people.nobody.userId;
  const rows = async () => Number((await w.h.pool.query<{ n: number }>(
    `select (select count(*) from core.app_admins where app_id = $1 and user_id = $2)
          + (select count(*) from core.app_members where app_id = $1 and user_id = $2) as n`, [w.appId, who])).rows[0]!.n);
  for (let i = 0; i < 20; i++) {
    await setMemberRole(w.h.pool, w.ctx, who, { role: null });
    const ran = await Promise.allSettled([addAdmin(w.h.pool, w.appId, who), setMemberRole(w.h.pool, w.ctx, who, { role: k.roles.crew.id })]);
    expect(ran.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await rows()).toBe(1);
  }
});

test('an app or a person deleted while their place is being changed is not found, never a fault', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const owner = k.as(w);
  // `gone` is deleted by another connection just as the change's transaction begins.
  const whileChanging = async (gone: string, change: () => ReturnType<typeof owner>) => {
    let done = false;
    const watch = watchConnections(w, async (sql) => {
      if (done || sql !== 'begin') return;
      done = true;
      await w.h.pool.query(gone);
    });
    try {
      const res = await change();
      return [res.statusCode, res.json()];
    } finally {
      watch.restore();
    }
  };
  const app = async () => (await owner('POST', '/api/apps', { name: `Yard ${Math.random()}` })).json().id as string;
  const person = async (email: string) => (await w.h.invitedMember(w.cookie, email)).userId;
  for (const kind of ['admins', 'members'] as const) {
    const body = kind === 'members' ? { role: 'admin' } : undefined;
    const a = await app();
    const p = await person(`${kind}-app@example.com`);
    expect(await whileChanging(`delete from core.apps where id = '${a}'`, () => owner('PUT', `/api/apps/${a}/${kind}/${p}`, body)))
      .toEqual([404, NOT_FOUND]);
    const b = await app();
    const q = await person(`${kind}-person@example.com`);
    expect(await whileChanging(`delete from core.users where id = '${q}'`, () => owner('PUT', `/api/apps/${b}/${kind}/${q}`, body)))
      .toEqual([404, NOT_FOUND]);
  }
});
