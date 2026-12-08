import { addAdmin } from '../src/apps/service.js';
import { qualified } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop } from './reporting.js';

const makeHarness = trackHarnesses();

test('roles over HTTP: made, read, listed, changed and deleted by the owner and by an App admin; another account and ids that name nothing get the same 404', async () => {
  const w = await buildWorkshop(makeHarness);
  const as = (cookie?: string) => (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    w.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const owner = as(w.cookie);
  const roles = `/api/apps/${w.appId}/roles`;
  const made = await owner('POST', roles, { name: 'Shop crew', tables: {} });
  expect([made.statusCode, made.json()]).toEqual([201, { id: expect.any(String), appId: w.appId, version: 1, name: 'Shop crew', tables: {} }]);
  const one = `/api/roles/${made.json().id as string}`;
  expect((await owner('GET', roles)).json()).toEqual([{ id: made.json().id, name: 'Shop crew', people: 0 }]);
  expect((await owner('GET', one)).json()).toEqual(made.json());
  const dana = await w.h.invitedMember(w.cookie, 'dana@example.com');
  await addAdmin(w.h.pool, w.appId, dana.userId);
  const changed = await as(dana.cookie)('PATCH', one, { name: 'Crew', tables: {}, version: 1 });
  expect([changed.statusCode, changed.json().version]).toEqual([200, 2]);
  const stale = await owner('PATCH', one, { name: 'Crew', tables: {}, version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else saved this role while you were changing it.' } }]);
  const empty = await owner('POST', roles);
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { name: "Role name can't be blank", tables: 'Choose tables of this app' }]);

  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await w.h.signUpVerified()).cookie);
  const calls = [['GET', roles], ['POST', roles, { name: 'X', tables: {} }], ['GET', one], ['PATCH', one, { name: 'X', tables: {}, version: 2 }], ['DELETE', one]] as const;
  for (const [method, url, payload] of calls) {
    const other = await stranger(method, url, payload);
    expect([method, url, other.statusCode, other.json()]).toEqual([method, url, 404, notFound]);
    expect([method, url, (await as()(method, url, payload)).statusCode]).toEqual([method, url, 401]);
  }
  for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    for (const [method, url, payload] of [['GET', `/api/roles/${id}`], ['PATCH', `/api/roles/${id}`, { name: 'X', tables: {}, version: 1 }], ['DELETE', `/api/roles/${id}`], ['GET', `/api/apps/${id}/roles`]] as const) {
      const res = await owner(method, url, payload);
      expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 404, notFound]);
    }
  }
  expect((await as(dana.cookie)('DELETE', one)).statusCode).toBe(204);
  expect((await owner('GET', roles)).json()).toEqual([]);
});

test('a role read or save cut off by the statement time limit answers busy and changes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const call = (method: 'GET' | 'POST', payload?: object) => w.h.app.inject({ method, url: `/api/apps/${w.appId}/roles`, headers: { cookie: w.cookie }, ...(payload ? { payload } : {}) });
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('lock table core.roles in access exclusive mode');
    // Only the requests' statements are limited, and to a second, which nothing but the wait for the lock comes near.
    await w.h.limitStatements(1000);
    for (const res of [await call('GET'), await call('POST', { name: 'X', tables: {} })]) {
      expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }]);
    }
  } finally {
    await w.h.limitStatements(null);
    await holder.query('rollback');
    holder.release();
  }
  expect((await call('GET')).json()).toEqual([]);
});

test('a role saved whose records\' names cannot be read in time after the save is answered as saved, its names left out, and not as busy', async () => {
  const w = await buildWorkshop(makeHarness);
  const call = (method: 'POST' | 'PATCH', url: string, payload: object) => w.h.app.inject({ method, url, headers: { cookie: w.cookie }, payload });
  const rule = (version?: number) => ({ name: 'JD crew', ...(version ? { version } : {}), tables: {
    [w.equipment.id]: { add: false, change: false, delete: false, export: false, fields: {}, records: null },
    [w.workOrders.id]: { add: false, change: true, delete: false, export: false, fields: {},
    records: { match: 'all', conditions: [{ fieldId: w.f.machine, op: 'is', value: { id: w.m.jd.id, label: null } }] } } } });
  const made = await call('POST', `/api/apps/${w.appId}/roles`, rule());
  expect(made.json().tables[w.workOrders.id].records.conditions[0].value).toEqual({ id: w.m.jd.id, label: 'JD 8245R' });
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    // The equipment's records, which only the names after the save read.
    await holder.query(`lock table ${qualified(w.ctx.accountId, w.equipment.id)} in access exclusive mode`);
    await w.h.limitStatements(1000);
    const changed = await call('PATCH', `/api/roles/${made.json().id as string}`, rule(1));
    expect([changed.statusCode, changed.json().version, changed.json().tables[w.workOrders.id].records.conditions[0].value]).toEqual([200, 2, { id: w.m.jd.id, label: null }]);
    const another = await call('POST', `/api/apps/${w.appId}/roles`, { ...rule(), name: 'JD crew 2' });
    expect([another.statusCode, another.json().version, another.json().tables[w.workOrders.id].records.conditions[0].value]).toEqual([201, 1, { id: w.m.jd.id, label: null }]);
  } finally {
    await w.h.limitStatements(null);
    await holder.query('rollback');
    holder.release();
  }
  expect((await w.h.pool.query('select name, version from core.roles order by name')).rows).toEqual([{ name: 'JD crew', version: 2 }, { name: 'JD crew 2', version: 1 }]);
});

test("over HTTP a taken name is 409, problems stand at their places, the limit has no place, and deleting a role already gone is 404", async () => {
  const w = await buildWorkshop(makeHarness);
  const call = (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    w.h.app.inject({ method, url, headers: { cookie: w.cookie }, ...(payload ? { payload } : {}) });
  const roles = `/api/apps/${w.appId}/roles`;
  const made = (await call('POST', roles, { name: 'Office', tables: {} })).json() as { id: string };
  const taken = await call('POST', roles, { name: 'office', tables: {} });
  expect([taken.statusCode, taken.json()]).toEqual([409, { error: { code: 'conflict', message: 'A role named "office" already exists' } }]);
  const wo = w.workOrders.id;
  const refused = await call('PATCH', `/api/roles/${made.id}`, { name: 'App Admin', tables: { [wo]: { add: 'yes', change: false, delete: false, export: true, fields: {} } }, version: 1 });
  expect([refused.statusCode, refused.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: {
    name: 'App admin is the built-in role. Choose another name.', [`tables.${wo}.rights`]: 'Say for each of add, change, delete and export whether it is allowed' } } }]);
  const malformed = await call('PATCH', `/api/roles/${made.id}`, { name: 'Office', tables: {}, version: 'one' });
  expect([malformed.statusCode, malformed.json().error.fields]).toEqual([422, { version: 'Someone else saved this role while you were changing it.' }]);
  await w.h.pool.query(`insert into core.roles (id, app_id, name, definition) select gen_random_uuid(), $1, 'R' || g, '{"tables":{}}' from generate_series(1, 49) g`, [w.appId]);
  const many = await call('POST', roles, { name: 'One too many', tables: {} });
  expect([many.statusCode, many.json()]).toEqual([422, { error: { code: 'invalid', message: 'An app can have up to 50 roles' } }]);
  expect((await call('DELETE', `/api/roles/${made.id}`)).statusCode).toBe(204);
  const again = await call('DELETE', `/api/roles/${made.id}`);
  expect([again.statusCode, again.json()]).toEqual([404, { error: { code: 'not_found', message: 'Not found' } }]);
});
