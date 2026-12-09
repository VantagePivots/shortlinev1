import { randomUUID } from 'node:crypto';
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const call = (h: Harness, cookie: string | null, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
const tokenOf = async (h: Harness, email: string) => new URL((await h.sentTo(email)).text.match(/https?:\S+/)![0]).searchParams.get('token');
const pending = async (h: Harness, cookie: string, email: string) =>
  ((await call(h, cookie, 'GET', '/api/account/members')).json() as { userId: string; email: string; pending: boolean }[]).find((m) => m.email === email);

test('an invitation that never arrived is sent again with a new link, and the older link stops working', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'sam@example.com', name: 'Sam' });
  const first = await tokenOf(h, 'sam@example.com');
  const sam = (await pending(h, o.cookie, 'sam@example.com'))!;
  expect((await call(h, o.cookie, 'POST', `/api/account/invites/${sam.userId}/resend`)).statusCode).toBe(204);
  const again = await h.sentTo('sam@example.com');
  expect(again.subject).toBe("You're invited to Calaway Farms on Shortline");
  const second = new URL(again.text.match(/https?:\S+/)![0]).searchParams.get('token');
  expect(second).not.toBe(first);
  const accept = (token: string | null) => call(h, null, 'POST', '/api/auth/accept-invite', { token, password: 'member password 1' });
  expect((await accept(first)).statusCode).toBe(422);
  expect((await accept(second)).statusCode).toBe(200);
  // Joined, there is nothing to send again or take back.
  for (const [method, url] of [['POST', `/api/account/invites/${sam.userId}/resend`], ['DELETE', `/api/account/invites/${sam.userId}`]] as const) {
    expect((await call(h, o.cookie, method, url)).json()).toEqual({ error: { code: 'conflict', message: 'That person has already joined' } });
  }
  expect((await pending(h, o.cookie, 'sam@example.com'))!.pending).toBe(false);
});

test('an invitation taken back removes the person, their link and any place they were given; the address can be invited again', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const appId = (await call(h, o.cookie, 'POST', '/api/apps', { name: 'Shop' })).json().id as string;
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'wrong@example.com' });
  const token = await tokenOf(h, 'wrong@example.com');
  const person = (await pending(h, o.cookie, 'wrong@example.com'))!;
  await addAdmin(h.pool, appId, person.userId);
  expect((await call(h, o.cookie, 'DELETE', `/api/account/invites/${person.userId}`)).statusCode).toBe(204);
  expect(await pending(h, o.cookie, 'wrong@example.com')).toBeUndefined();
  expect((await h.pool.query('select (select count(*) from core.app_admins)::int as admins, (select count(*) from core.email_tokens where user_id = $1)::int as links', [person.userId])).rows)
    .toEqual([{ admins: 0, links: 0 }]);
  expect((await call(h, null, 'POST', '/api/auth/accept-invite', { token, password: 'member password 1' })).statusCode).toBe(422);
  expect((await call(h, o.cookie, 'DELETE', `/api/account/invites/${person.userId}`)).statusCode).toBe(404);
  expect((await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'wrong@example.com' })).statusCode).toBe(201);
});

test('only the owner, only their own account’s people, and never the owner themselves', async () => {
  const h = await makeHarness();
  const [o, other] = [await h.signUpVerified('dana@example.com'), await h.signUpVerified('other@example.com')];
  const member = await h.invitedMember(o.cookie, 'sam@example.com');
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'new@example.com' });
  const invited = (await pending(h, o.cookie, 'new@example.com'))!;
  for (const [method, suffix] of [['POST', '/resend'], ['DELETE', '']] as const) {
    const url = `/api/account/invites/${invited.userId}${suffix}`;
    expect([(await call(h, member.cookie, method, url)).statusCode, (await call(h, null, method, url)).statusCode, (await call(h, other.cookie, method, url)).statusCode]).toEqual([403, 401, 404]);
    for (const id of [randomUUID(), 'nope']) expect((await call(h, o.cookie, method, `/api/account/invites/${id}${suffix}`)).statusCode).toBe(404);
    expect((await call(h, o.cookie, method, `/api/account/invites/${o.userId}${suffix}`)).statusCode).toBe(409);
  }
  expect((await pending(h, o.cookie, 'new@example.com'))!.pending).toBe(true);
});

test('another account cannot take an invitation back, and the invited person\'s link still works', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  const stranger = await h.signUpVerified('stranger@example.com', 'Other Farm');
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'sam@example.com' });
  const token = await tokenOf(h, 'sam@example.com');
  const sam = (await pending(h, o.cookie, 'sam@example.com'))!;
  expect((await call(h, stranger.cookie, 'DELETE', `/api/account/invites/${sam.userId}`)).statusCode).toBe(404);
  const links = await h.pool.query("select count(*)::int as n from core.email_tokens where user_id = $1 and used_at is null", [sam.userId]);
  expect(links.rows[0].n).toBe(1);
  expect((await call(h, null, 'POST', '/api/auth/accept-invite', { token, password: 'member password 1' })).statusCode).toBe(200);
});
