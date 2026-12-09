import { randomUUID } from 'node:crypto';
import { addDays } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a person is told their account’s standing: the owner and an App admin the count, a role holder not', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [o.userId]);
  const get = async (cookie?: string) => { const r = await h.app.inject({ method: 'GET', url: '/api/account/standing', ...(cookie ? { headers: { cookie } } : {}) }); return [r.statusCode, r.json()]; };
  await h.pool.query('update core.billing set record_count = 4600 where account_id = $1', [o.accountId]);
  expect(await get(o.cookie)).toEqual([200, { state: 'trial', isOwner: true, ownerName: 'Dana Reyes', usage: { records: 4600, cap: 5000, level: 'near' }, pausedWhy: null, trialDaysLeft: 30, payBy: null }]);
  const appId = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json().id as string;
  const [admin, crew] = [await h.invitedMember(o.cookie, 'sam@example.com'), await h.invitedMember(o.cookie, 'miguel@example.com')];
  await addAdmin(h.pool, appId, admin.userId);
  const roleId = randomUUID();
  await h.pool.query(`insert into core.roles (id, app_id, name, definition) values ($1, $2, 'Crew', '{"tables":{}}')`, [roleId, appId]);
  await h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, crew.userId, roleId]);
  expect(await get(admin.cookie)).toEqual([200, { state: 'trial', isOwner: false, ownerName: 'Dana Reyes', usage: { records: 4600, cap: 5000, level: 'near' }, pausedWhy: null, trialDaysLeft: null, payBy: null }]);
  expect(await get(crew.cookie)).toEqual([200, { state: 'trial', isOwner: false, ownerName: 'Dana Reyes', usage: null, pausedWhy: null, trialDaysLeft: null, payBy: null }]);
  // An account's own cap stands in for its plan's; a failing payment says its last day, in the account's time zone.
  await h.pool.query("update core.accounts set time_zone = 'America/Los_Angeles' where id = $1", [o.accountId]);
  await h.pool.query("update core.billing set record_cap = 4600, state = 'past_due', past_due_since = '2026-12-07T07:30:00Z' where account_id = $1", [o.accountId]);
  expect((await get(o.cookie))[1]).toMatchObject({ state: 'past_due', usage: { records: 4600, cap: 4600, level: 'full' }, pausedWhy: null, trialDaysLeft: null, payBy: '2026-12-20' });
  // A paused account tells its owner why, and no one else.
  await h.pool.query("update core.billing set state = 'paused', paused_why = 'unpaid' where account_id = $1", [o.accountId]);
  expect([(await get(o.cookie))[1].pausedWhy, (await get(admin.cookie))[1].pausedWhy, (await get(o.cookie))[1].payBy]).toEqual(['unpaid', null, null]);
  expect((await get())[0]).toBe(401);
  // The dev route that sets an account's own cap.
  const put = (id: string, payload: object) => h.app.inject({ method: 'PUT', url: `/api/dev/billing/${id}`, payload });
  expect([(await put(o.accountId, { cap: 5 })).statusCode, (await put(o.accountId, { cap: -1 })).statusCode, (await put(randomUUID(), { cap: 5 })).statusCode, (await put('nope', { cap: 5 })).statusCode]).toEqual([204, 422, 404, 404]);
  expect((await get(o.cookie))[1].usage.cap).toBe(5);
  for (const bad of [{ cap: 1.5 }, { cap: 2_147_483_648 }, { cap: '5' }, {}, { cap: 5, plan: 'farm' }, { trialEndsOn: '2026-02-30' }, { trialEndsOn: null }]) {
    expect([(await put(o.accountId, bad)).json().error]).toEqual([{ code: 'invalid', message: 'That request could not be read' }]);
  }
  // The largest cap is the one the operator's command takes too: the most the column holds.
  expect((await put(o.accountId, { cap: 2_147_483_647 })).statusCode).toBe(204);
  expect((await put(o.accountId, { cap: null })).statusCode).toBe(204);
  expect((await get(o.cookie))[1].usage.cap).toBe(5000);
  const real = await makeHarness({ devMode: false });
  expect((await real.app.inject({ method: 'PUT', url: `/api/dev/billing/${o.accountId}`, payload: { cap: 5 } })).statusCode).toBe(404);
});

test('the dev route also sets the last day of an account’s trial, which its owner is then told', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const tomorrow = addDays(todayIn('UTC', new Date()), 1);
  const put = (payload: object) => h.app.inject({ method: 'PUT', url: `/api/dev/billing/${o.accountId}`, payload });
  expect((await put({ trialEndsOn: tomorrow })).statusCode).toBe(204);
  const standing = (await h.app.inject({ method: 'GET', url: '/api/account/standing', headers: { cookie: o.cookie } })).json();
  expect(standing).toMatchObject({ state: 'trial', trialDaysLeft: 1, usage: { cap: 5000 } });
  // Both at once: the cap and the day.
  expect((await put({ cap: 7, trialEndsOn: addDays(tomorrow, 9) })).statusCode).toBe(204);
  expect((await h.pool.query('select record_cap, trial_ends_on::text as last from core.billing where account_id = $1', [o.accountId])).rows)
    .toEqual([{ record_cap: 7, last: addDays(tomorrow, 9) }]);
});
