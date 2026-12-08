import { RENEW_AFTER_HOURS, SESSION_DAYS } from '../src/auth/service.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a session in use is renewed once a day, with its cookie; one left alone for thirty days ends', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const me = () => h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: o.cookie } });
  const daysLeft = async () => Number((await h.pool.query('select extract(epoch from expires_at - now()) / 86400 as d from core.sessions')).rows[0].d);
  expect([SESSION_DAYS, RENEW_AFTER_HOURS]).toEqual([30, 24]);
  // Just signed in: nothing to renew, no cookie sent again, and /api/me is the five keys it was.
  const fresh = await me();
  expect([fresh.statusCode, fresh.headers['set-cookie'], Object.keys(fresh.json()).sort()]).toEqual([200, undefined, ['accountId', 'accountName', 'email', 'isOwner', 'userId']]);
  // Signing in noted the person as seen.
  expect((await h.pool.query('select last_seen_at is not null as seen from core.users where id = $1', [o.userId])).rows).toEqual([{ seen: true }]);
  // Two days in: the next request moves its end to thirty days from now and sends the cookie again.
  await h.pool.query("update core.sessions set expires_at = expires_at - interval '2 days'");
  await h.pool.query('update core.users set last_seen_at = null');
  const renewed = await me();
  expect(String(renewed.headers['set-cookie'])).toMatch(/^sl_session=[^;]+;.*Max-Age=2592000/);
  expect(await daysLeft()).toBeGreaterThan(29.9);
  expect((await h.pool.query('select last_seen_at is not null as seen from core.users where id = $1', [o.userId])).rows).toEqual([{ seen: true }]);
  expect((await me()).headers['set-cookie']).toBeUndefined();
  // Left alone until its end, it is over.
  await h.pool.query("update core.sessions set expires_at = now() - interval '1 second'");
  expect((await me()).statusCode).toBe(401);
});
