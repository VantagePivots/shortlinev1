import type { AutomationDef, AutomationSummary, AutomationView } from '@shortline/shared';
import { addNet, buildFarm, none, person } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('automations over HTTP: made on a table, listed for the app, read with the table and time zone, changed, reordered, deleted', async () => {
  const m = await buildFarm(makeHarness);
  const as = (cookie?: string) => (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    m.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const call = as(m.cookie);
  const body = { name: 'Add net to inventory', enabled: true, filter: none, ...addNet(m) };
  const made = await call('POST', `/api/tables/${m.loads.id}/automations`, body);
  expect(made.statusCode).toBe(201);
  const a = made.json() as AutomationDef;
  const list = `/api/apps/${m.appId}/automations`;
  expect((await call('GET', list)).json()).toEqual([{ id: a.id, tableId: m.loads.id, tableName: 'Loads', name: 'Add net to inventory', trigger: 'added',
    enabled: true, offReason: null, failedInARow: 0 } satisfies AutomationSummary]);
  const view = (await call('GET', `/api/automations/${a.id}`)).json() as AutomationView;
  expect([view.automation, view.table.id, view.timeZone]).toEqual([a, m.loads.id, 'America/Los_Angeles']);
  const changed = await call('PATCH', `/api/automations/${a.id}`, { ...body, actions: a.actions, enabled: false, version: 1 });
  expect([changed.statusCode, changed.json().version, changed.json().enabled]).toEqual([200, 2, false]);
  const stale = await call('PATCH', `/api/automations/${a.id}`, { ...body, version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else saved this automation while you were changing it.' } }]);
  const empty = await call('POST', `/api/tables/${m.loads.id}/automations`);
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { name: "Automation name can't be blank", trigger: 'Choose what sets the automation off', actions: 'Add at least one action' }]);
  expect((await call('PUT', `${list}/order`, { ids: [a.id] })).json().map((x: AutomationSummary) => x.id)).toEqual([a.id]);

  // Another account, a person of this account with no place in the app, and an unknown id get the same 404; a role
  // holder is refused; a designer seeing the app as that role reads as its holder does and changes nothing; no session is 401.
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const NO_DESIGN = { code: 'forbidden', message: "You don't have access to this app" };
  const SEEING = { code: 'forbidden', message: 'You are seeing this app as a role, so nothing can be changed.' };
  const stranger = as((await m.h.signUpVerified()).cookie);
  const nobody = as((await person(m, 'nobody@example.com')).cookie);
  const holder = await person(m, 'member@example.com', { name: 'Crew', tables: { [m.loads.id]: { add: true, change: true } } });
  const member = as(holder.cookie);
  const seeing = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) => m.h.app.inject({ method, url,
    headers: { cookie: m.cookie, 'x-shortline-see-as': `${m.appId}/${holder.roleId}` }, ...(payload ? { payload } : {}) });
  const routes = [['GET', list], ['POST', `/api/tables/${m.loads.id}/automations`, body], ['GET', `/api/automations/${a.id}`],
    ['PATCH', `/api/automations/${a.id}`, { ...body, version: 2 }], ['PUT', `${list}/order`, { ids: [a.id] }], ['DELETE', `/api/automations/${a.id}`]] as const;
  for (const [method, url, payload] of routes) {
    const other = await stranger(method, url, payload);
    expect([method, url, other.statusCode, other.json()]).toEqual([method, url, 404, notFound]);
    expect([method, url, (await nobody(method, url, payload)).body]).toEqual([method, url, other.body]);
    const forbidden = await member(method, url, payload);
    expect([method, url, forbidden.statusCode, forbidden.json().error]).toEqual([method, url, 403, NO_DESIGN]);
    const seen = await seeing(method, url, payload);
    expect([method, url, seen.statusCode, seen.json().error]).toEqual([method, url, 403, method === 'GET' ? NO_DESIGN : SEEING]);
    expect([method, url, (await as()(method, url, payload)).statusCode]).toEqual([method, url, 401]);
  }
  // None of those wrote anything: the automation is as the owner last saved it, and the only one of the app.
  expect((await call('GET', list)).json().map((x: AutomationSummary) => [x.id, x.enabled])).toEqual([[a.id, false]]);
  expect((await call('GET', `/api/automations/${a.id}`)).json().automation.version).toBe(2);
  for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    for (const [method, url] of [['GET', `/api/automations/${id}`], ['DELETE', `/api/automations/${id}`], ['GET', `/api/apps/${id}/automations`]] as const) {
      const unknown = await call(method, url);
      expect([method, url, unknown.statusCode, unknown.json()]).toEqual([method, url, 404, notFound]);
    }
  }
  // The field and table deletes that an automation stops answer over HTTP as every refused delete does.
  const field = await call('DELETE', `/api/fields/${m.f.net}`);
  expect([field.statusCode, field.json()]).toEqual([409, { error: { code: 'conflict', message: 'Automations depend on this field: Add net to inventory' } }]);
  const table = await call('DELETE', `/api/tables/${m.loads.id}`);
  expect([table.statusCode, table.json()]).toEqual([409, { error: { code: 'conflict', message: 'Automations depend on this table: Add net to inventory' } }]);
  expect((await call('DELETE', `/api/automations/${a.id}`)).statusCode).toBe(204);
  expect((await call('GET', `/api/automations/${a.id}`)).statusCode).toBe(404);
  expect((await call('DELETE', `/api/fields/${m.f.net}`)).statusCode).toBe(204);
});
