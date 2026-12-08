import { removeAdmin, addAdmin } from '../src/apps/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { saveHome } from '../src/apps/home.js';
import { createAutomation } from '../src/automations/service.js';
import { createForm } from '../src/forms/service.js';
import { createReport } from '../src/reports/service.js';
import { deleteRole } from '../src/roles/service.js';
import { addField } from '../src/schema/service.js';
import { buildCrew, type Crew } from './crew.js';
import { jpeg, storedFile } from './files.js';
import { entry } from './hauling.js';
import { trackHarnesses } from './harness.js';
import { list, summary } from './reporting.js';

const makeHarness = trackHarnesses();
const SEEING = { error: { code: 'forbidden', message: 'You are seeing this app as a role, so nothing can be changed.' } };
const GONE = { error: { code: 'conflict', message: 'The role or person you were seeing this app as is no longer there.' } };
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

/** Calls as `cookie` with the See-As header naming `role` (and `person`) of the crew's app. */
const seeing = (k: Crew, cookie: string, role: string, person?: string, app = k.w.appId) =>
  (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => k.w.h.app.inject({ method, url, ...(payload ? { payload } : {}),
    headers: { cookie, 'x-shortline-see-as': [app, role, ...(person ? [person] : [])].join('/') } });

/** The crew's app with a form, three reports (one of Equipment) on the home page, and an attachment field on Work Orders. */
async function setup() {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const report = (tableId: string, body: object) => createReport(w.h.pool, w.store, w.ctx, tableId, body).then((r) => r.id);
  const r = {
    shows: await report(wo, { name: 'Work orders', ...list({ columns: [f.title, f.due], sort: [{ fieldId: f.title, dir: 'asc' }] }) }),
    byMachine: await report(wo, { name: 'By machine', ...summary({ groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [] }) }),
    costs: await report(wo, { name: 'Costs', ...list({ columns: [f.cost] }) }),
    machines: await report(w.equipment.id, { name: 'Machines', ...list({ columns: [f.name] }) }),
  };
  await saveHome(w.h.pool, w.ctx, { reportIds: [r.shows, r.costs, r.machines], version: 1 });
  const form = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'Job', fields: [entry(f.title, { required: true }), entry(f.status), entry(k.assigned)] })).id;
  const photos = (await addField(w.h.pool, w.ctx, wo, { name: 'Photos', type: 'attachment' })).id;
  const auto = await createAutomation(w.h.pool, w.store, w.ctx, wo, { name: 'Close', enabled: true, trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: f.status, source: { from: 'fixed', value: 'Done' } }] }] });
  const run = (await w.h.pool.query(`insert into core.automation_runs (automation_id, app_id, event, status, finished_at) values ($1, $2, 'added', 'failed', now()) returning id::text as id`,
    [auto.id, w.appId])).rows[0].id as string;
  return { k, w, f, wo, r, form, photos, auto, run };
}

test('a designer seeing the app as a role, as one of its people, is answered exactly as that person is', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const asMiguel = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  const miguel = k.as(k.people.miguel);
  for (const url of [`/api/tables/${wo}/records`, `/api/tables/${wo}/records/${k.o.leak.id}`, `/api/tables/${w.equipment.id}/records`,
    `/api/apps/${w.appId}/reports`, `/api/tables/${wo}/reports`, `/api/apps/${w.appId}/home`, `/api/apps/${w.appId}/people`]) {
    const [seen, his] = [await asMiguel('GET', url), await miguel('GET', url)];
    expect([url, seen.statusCode, seen.json()]).toEqual([url, his.statusCode, his.json()]);
  }
  // The same tables, fields and rights: Shop crew changes work orders, and seeing as it says so, though nothing can be changed while seeing.
  const shape = (res: { json(): { name: string; fields: { name: string }[] }[] }) => res.json().map((t) => [t.name, t.fields.map((x) => x.name)]);
  expect(shape(await asMiguel('GET', `/api/apps/${w.appId}/tables`))).toEqual(shape(await miguel('GET', `/api/apps/${w.appId}/tables`)));
  expect((await asMiguel('GET', `/api/tables/${wo}`)).json().access).toEqual({ design: false, add: false, change: true, delete: false, export: true, readOnly: [w.f.due], ruled: true });
  expect((await miguel('GET', `/api/tables/${wo}`)).json().access).toEqual({ design: false, add: false, change: true, delete: false, export: true, readOnly: [w.f.due], ruled: true });
  expect((await asMiguel('GET', `/api/tables/${wo}/records/${k.o.seat.id}`)).statusCode).toBe(404);
  // As the role alone, `is me` is the designer, who has no work orders; as Dana, hers.
  expect((await seeing(k, w.cookie, k.roles.crew.id)('GET', `/api/tables/${wo}/records`)).json().items).toEqual([]);
  expect((await seeing(k, w.cookie, k.roles.crew.id, k.people.dana.userId)('GET', `/api/tables/${wo}/records`)).json().items.map((r: { id: string }) => r.id)).toEqual([k.o.seat.id]);
  // An App admin can do the same; who they are does not change.
  await addAdmin(w.h.pool, w.appId, k.people.rosa.userId);
  expect((await seeing(k, k.people.rosa.cookie, k.roles.crew.id, k.people.miguel.userId)('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(2);
  expect((await seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId)('GET', '/api/me')).json()).toEqual((await k.as(w)('GET', '/api/me')).json());
  // A table the role does not name is not there for the designer seeing as it, at its own address or in the app's list.
  const machines = (await k.as(w)('POST', `/api/apps/${w.appId}/roles`, { name: 'Machines only', tables: {
    [w.equipment.id]: { add: false, change: false, delete: false, export: false, fields: {} } } })).json().id as string;
  const asMachines = seeing(k, w.cookie, machines);
  for (const url of [`/api/tables/${wo}`, `/api/tables/${wo}/records`, `/api/tables/${wo}/records/${k.o.leak.id}`, `/api/tables/${wo}/reports`]) {
    const res = await asMachines('GET', url);
    expect([url, res.statusCode, res.json()]).toEqual([url, 404, NOT_FOUND]);
  }
  expect((await asMachines('GET', `/api/apps/${w.appId}/tables`)).json().map((t: { name: string }) => t.name)).toEqual(['Equipment']);
});

test('every read of the app is answered to the designer seeing as a person byte for byte as that person is answered', async () => {
  const { k, w, wo, r, form, photos, auto, run } = await setup();
  const file = await storedFile(w.h, { accountId: w.ctx.accountId, tableId: wo, fieldId: photos, uploadedBy: w.ctx.userId, recordId: k.o.leak.id });
  const theirs = await storedFile(w.h, { accountId: w.ctx.accountId, tableId: wo, fieldId: photos, uploadedBy: w.ctx.userId, recordId: k.o.seat.id });
  const asMiguel = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  const miguel = k.as(k.people.miguel);
  const reads: ['GET' | 'POST', string, object?][] = [
    ['GET', `/api/apps/${w.appId}/tables`], ['GET', `/api/tables/${wo}`], ['GET', `/api/tables/${w.equipment.id}`],
    ['GET', `/api/tables/${wo}/records?limit=200`], ['GET', `/api/tables/${wo}/records?search=Hydraulic`], ['GET', `/api/tables/${wo}/records/${k.o.leak.id}`],
    ['GET', `/api/tables/${wo}/records/${k.o.seat.id}`], ['GET', `/api/tables/${w.equipment.id}/records`], ['GET', `/api/tables/${w.equipment.id}/records/${w.m.jd.id}`],
    ['GET', `/api/apps/${w.appId}/forms`], ['GET', `/api/tables/${wo}/forms`], ['GET', `/api/forms/${form}`],
    ['GET', `/api/apps/${w.appId}/reports`], ['GET', `/api/tables/${wo}/reports`], ['GET', `/api/tables/${w.equipment.id}/reports`], ['GET', `/api/apps/${w.appId}/home`],
    ['GET', `/api/reports/${r.shows}`], ['GET', `/api/reports/${r.shows}/run`], ['GET', `/api/reports/${r.byMachine}/run`], ['GET', `/api/reports/${r.costs}`],
    ['GET', `/api/reports/${r.shows}/export?format=csv`], ['GET', `/api/reports/${r.machines}/export?format=csv`],
    ['GET', `/api/apps/${w.appId}/people`], ['GET', `/api/apps/${w.appId}/members`], ['GET', `/api/apps/${w.appId}/roles`], ['GET', `/api/roles/${k.roles.crew.id}`],
    ['GET', `/api/apps/${w.appId}/admins`], ['GET', `/api/tables/${wo}/files/count`], ['GET', `/api/files/${file}`], ['GET', `/api/files/${theirs}`],
    ['POST', `/api/tables/${wo}/reports/preview`, { name: 'X', ...list({ columns: [w.f.title] }) }],
    ['GET', `/api/apps/${w.appId}/automations`], ['GET', `/api/automations/${auto.id}`],
    ['GET', `/api/apps/${w.appId}/automation-runs`], ['GET', `/api/automation-runs/${run}`],
  ];
  const answer = (res: { statusCode: number; body: string; headers: Record<string, unknown> }) =>
    [res.statusCode, res.headers['content-type'], res.headers['content-disposition'], res.body];
  // Nothing differs, a table's rights included: they are the role's own.
  for (const [method, url, payload] of reads) {
    const [seen, his] = [await asMiguel(method, url, payload), await miguel(method, url, payload)];
    expect([method, url, ...answer(seen)]).toEqual([method, url, ...answer(his)]);
  }
  // Without the export right the export is refused in the role's words, as it is to him.
  expect((await asMiguel('GET', `/api/reports/${r.machines}/export?format=csv`)).json().error.message).toBe("Your role can't export or print this table's reports.");
});

test('nothing can be changed while seeing as a role, in the role\'s own rights or the designer\'s', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const asMiguel = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  const before = await w.store.get(w.ctx, w.workOrders, k.o.leak.id);
  const writes: ['POST' | 'PUT' | 'PATCH' | 'DELETE', string, object?][] = [
    ['PATCH', `/api/tables/${wo}/records/${k.o.leak.id}`, { version: 1, values: { [w.f.status]: 'Done' } }],      // the role may; seeing as it may not
    ['POST', `/api/tables/${wo}/records`, { values: { [w.f.title]: 'X' } }], ['DELETE', `/api/tables/${wo}/records/${k.o.leak.id}`],
    ['POST', `/api/tables/${wo}/fields`, { name: 'X', type: 'text' }], ['PATCH', `/api/apps/${w.appId}`, { name: 'X' }], ['DELETE', `/api/roles/${k.roles.office.id}`],
    ['PUT', `/api/apps/${w.appId}/members/${k.people.dana.userId}`, { role: null }], ['PUT', `/api/apps/${w.appId}/home`, { reportIds: [], version: 1 }],
  ];
  for (const [method, url, payload] of writes) {
    const res = await asMiguel(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, SEEING]);
  }
  expect(await w.store.get(w.ctx, w.workOrders, k.o.leak.id)).toEqual(before);
  expect((await k.as(w)('GET', `/api/apps/${w.appId}/roles`)).json()).toHaveLength(2);
});

test('every write route of the app is refused in the same words while seeing as a role that may do everything, and nothing is written', async () => {
  const { k, w, f, wo, r, form, photos, auto, run } = await setup();
  const owner = k.as(w);
  /** What the owner reads of the app: everything a write could change. */
  const state = async () => {
    const out: unknown[] = [];
    for (const url of [`/api/apps`, `/api/apps/${w.appId}/tables`, `/api/tables/${wo}/records?limit=200`, `/api/tables/${w.equipment.id}/records`, `/api/apps/${w.appId}/forms`,
      `/api/forms/${form}`, `/api/apps/${w.appId}/reports`, `/api/apps/${w.appId}/home`, `/api/apps/${w.appId}/roles`, `/api/roles/${k.roles.office.id}`,
      `/api/apps/${w.appId}/members`, `/api/apps/${w.appId}/admins`, `/api/tables/${wo}/files/count`, `/api/apps/${w.appId}/automations`, `/api/apps/${w.appId}/automation-runs`]) out.push([url, (await owner('GET', url)).body]);
    out.push((await w.h.pool.query('select count(*)::int as n from core.files')).rows);
    return out;
  };
  const before = await state();
  // Office may add, change and delete every record of both tables; seeing as Rosa, who holds it, still changes nothing.
  const asRosa = seeing(k, w.cookie, k.roles.office.id, k.people.rosa.userId);
  const writes: ['POST' | 'PUT' | 'PATCH' | 'DELETE', string, object?][] = [
    // Records, and records through a form.
    ['POST', `/api/tables/${wo}/records`, { values: { [f.title]: 'X' } }],
    ['PATCH', `/api/tables/${wo}/records/${k.o.leak.id}`, { version: 1, values: { [f.status]: 'Done' } }],
    ['DELETE', `/api/tables/${wo}/records/${k.o.tyres.id}`],
    ['POST', `/api/forms/${form}/records`, { values: { [f.title]: 'X' } }],
    ['PATCH', `/api/forms/${form}/records/${k.o.leak.id}`, { version: 1, values: { [f.status]: 'Done' } }],
    // Tables and fields.
    ['POST', `/api/apps/${w.appId}/tables`, { name: 'Parts' }],
    ['PATCH', `/api/tables/${wo}`, { name: 'Jobs' }], ['PATCH', `/api/tables/${wo}`, { labelFieldId: f.status }],
    ['DELETE', `/api/tables/${w.equipment.id}`],
    ['POST', `/api/tables/${wo}/fields`, { name: 'X', type: 'text' }],
    ['PATCH', `/api/fields/${f.status}`, { name: 'State' }], ['DELETE', `/api/fields/${f.done}`],
    // Forms.
    ['POST', `/api/tables/${wo}/forms`, { name: 'Other', fields: [entry(f.title)] }],
    ['PATCH', `/api/forms/${form}`, { name: 'Renamed', fields: [entry(f.title, { required: true })] }], ['DELETE', `/api/forms/${form}`],
    // Reports.
    ['POST', `/api/tables/${wo}/reports`, { name: 'Other', ...list({ columns: [f.title] }) }],
    ['PUT', `/api/tables/${wo}/reports/order`, { ids: [r.costs, r.byMachine, r.shows] }],
    ['PATCH', `/api/reports/${r.shows}`, { name: 'Renamed', ...list({ columns: [f.title] }) }], ['DELETE', `/api/reports/${r.shows}`],
    // Roles, people, the app, its home list and its admins.
    ['POST', `/api/apps/${w.appId}/roles`, { name: 'Yard', tables: {} }],
    ['PATCH', `/api/roles/${k.roles.crew.id}`, { name: 'Crew', tables: {}, version: 1 }], ['DELETE', `/api/roles/${k.roles.crew.id}`],
    ['PUT', `/api/apps/${w.appId}/members/${k.people.nobody.userId}`, { role: k.roles.office.id }],
    ['PUT', `/api/apps/${w.appId}/home`, { reportIds: [], version: 1 }],
    ['PATCH', `/api/apps/${w.appId}`, { name: 'Renamed' }], ['DELETE', `/api/apps/${w.appId}`],
    ['PUT', `/api/apps/${w.appId}/admins/${k.people.nobody.userId}`], ['DELETE', `/api/apps/${w.appId}/admins/${k.people.nobody.userId}`],
    // Automations.
    ['POST', `/api/tables/${wo}/automations`, { name: 'Other', enabled: true, filter: { match: 'all', conditions: [] }, trigger: { kind: 'added' },
      actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: f.status, source: { from: 'fixed', value: 'Open' } }] }] }],
    ['PATCH', `/api/automations/${auto.id}`, { name: 'Renamed', enabled: false, version: 1 }],
    ['PUT', `/api/apps/${w.appId}/automations/order`, { ids: [auto.id] }], ['DELETE', `/api/automations/${auto.id}`],
    ['POST', `/api/automation-runs/${run}/again`],
  ];
  for (const [method, url, payload] of writes) {
    const res = await asRosa(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, SEEING]);
  }
  // A body no route would take is refused for the seeing first, whatever is wrong with it: nothing of it is looked at.
  const header = { cookie: w.cookie, 'x-shortline-see-as': `${w.appId}/${k.roles.office.id}/${k.people.rosa.userId}` };
  const malformed: [string, string | undefined][] = [
    ['{}', 'application/json'], ['[]', 'application/json'], ['"x"', 'application/json'], ['null', 'application/json'],
    ['{"version":"x","values":5,"name":7,"fields":"x","ids":"x","reportIds":"x","role":5,"tables":"x"}', 'application/json'],
    ['plain words', 'text/plain'], ['', undefined],
  ];
  const answers: unknown[] = [];
  for (const [method, url] of writes) {
    for (const [body, type] of malformed) {
      const res = await w.h.app.inject({ method, url, headers: { ...header, ...(type ? { 'content-type': type } : {}) }, ...(body ? { payload: body } : {}) });
      if (res.statusCode !== 403 || res.body !== JSON.stringify(SEEING)) answers.push([method, url, body, res.statusCode, res.body]);
    }
  }
  expect(answers).toEqual([]);
  // A body that cannot be read at all is answered so before anything else, the session included, as without the header.
  const unreadable = async (headers: Record<string, string>) =>
    (await w.h.app.inject({ method: 'PATCH', url: `/api/tables/${wo}/records/${k.o.leak.id}`, headers: { ...headers, 'content-type': 'application/json' }, payload: '{not json' })).body;
  expect(await unreadable(header)).toBe(await unreadable({}));
  // An upload, which needs add or change, both of which Office has.
  const file = new FormData();
  file.append('file', new File([new Uint8Array(jpeg())], 'leak.jpg', { type: 'image/jpeg' }));
  const uploaded = await w.h.app.inject({ method: 'POST', url: `/api/tables/${wo}/fields/${photos}/files`, payload: file,
    headers: { cookie: w.cookie, 'x-shortline-see-as': `${w.appId}/${k.roles.office.id}/${k.people.rosa.userId}` } });
  expect([uploaded.statusCode, uploaded.json()]).toEqual([403, SEEING]);
  expect(await state()).toEqual(before);
  // Routes that are not one app's are not narrowed by it: the owner still makes an app and invites a person.
  expect((await asRosa('POST', '/api/apps', { name: 'Yard' })).statusCode).toBe(201);
  expect((await asRosa('POST', '/api/account/invites', { email: 'sam@example.com' })).statusCode).toBe(201);
});

test('while seeing as a role, every pending file is not found: the designer\'s own upload and the person\'s alike', async () => {
  const { k, w, wo, photos } = await setup();
  const pending = (uploadedBy: string) => storedFile(w.h, { accountId: w.ctx.accountId, tableId: wo, fieldId: photos, uploadedBy });
  const [mine, rosas] = [await pending(w.ctx.userId), await pending(k.people.rosa.userId)];
  const missing = await k.as(w)('GET', `/api/files/${crypto.randomUUID()}`);
  // Without the header each sees their own; seen as Office, as Rosa or as no one, neither is there.
  expect((await k.as(w)('GET', `/api/files/${mine}`)).statusCode).toBe(200);
  expect((await k.as(k.people.rosa)('GET', `/api/files/${rosas}`)).statusCode).toBe(200);
  for (const person of [k.people.rosa.userId, undefined]) {
    const asOffice = seeing(k, w.cookie, k.roles.office.id, person);
    for (const id of [mine, rosas]) {
      for (const url of [`/api/files/${id}`, `/api/files/${id}/thumb`]) {
        const res = await asOffice('GET', url);
        expect([url, res.statusCode, res.body]).toEqual([url, 404, missing.body]);
      }
    }
  }
});

test('writing in another app while seeing this one as a role is done as ever; a malformed header on sign-in or an unknown route changes nothing', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const yard = (await k.as(w)('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  const bins = (await k.as(w)('POST', `/api/apps/${yard}/tables`, { name: 'Bins' })).json().id as string;
  const label = (await k.as(w)('POST', `/api/tables/${bins}/fields`, { name: 'Label', type: 'text' })).json().id as string;
  const asCrew = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  const made = await asCrew('POST', `/api/tables/${bins}/records`, { values: { [label]: 'North bin' } });
  expect([made.statusCode, made.json().values[label]]).toEqual([201, 'North bin']);
  // The same request in the app being seen is refused.
  expect((await asCrew('POST', `/api/tables/${w.workOrders.id}/records`, { values: { [w.f.title]: 'X' } })).json()).toEqual(SEEING);
  for (const value of ['x', `${w.appId}/${k.roles.crew.id}/x`, `${w.appId}/${k.roles.crew.id}`, '']) {
    const header = { 'x-shortline-see-as': value };
    const login = await w.h.app.inject({ method: 'POST', url: '/api/auth/login', headers: header, payload: { email: 'miguel@example.com', password: 'member password 1' } });
    expect([value, login.statusCode, Object.keys(login.json()).sort()]).toEqual([value, 200, Object.keys((await w.h.app.inject({
      method: 'POST', url: '/api/auth/login', payload: { email: 'miguel@example.com', password: 'member password 1' } })).json()).sort()]);
    for (const cookie of [w.cookie, undefined]) {
      const res = await w.h.app.inject({ method: 'GET', url: '/api/no-such-route', headers: { ...header, ...(cookie ? { cookie } : {}) } });
      const plain = await w.h.app.inject({ method: 'GET', url: '/api/no-such-route', headers: cookie ? { cookie } : {} });
      expect([value, res.statusCode, res.body]).toEqual([value, plain.statusCode, plain.body]);
    }
  }
});

test('the header narrows only its own app for its own designers; a role or person that is gone ends it', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const records = `/api/tables/${w.workOrders.id}/records`;
  // A role holder who names the app they hold a role in is told the seeing is over; one with no place is not told the app is there.
  expect((await seeing(k, k.people.miguel.cookie, k.roles.office.id)('GET', records)).json()).toEqual(GONE);
  const nobody = await seeing(k, k.people.nobody.cookie, k.roles.office.id)('GET', records);
  expect([nobody.statusCode, nobody.body]).toEqual([404, (await k.as(k.people.nobody)('GET', records)).body]);
  // Naming another app, or not naming one properly, changes nothing here: the owner still sees and changes everything.
  const yard = (await k.as(w)('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  expect((await seeing(k, w.cookie, k.roles.crew.id, undefined, yard)('GET', records)).json().items).toHaveLength(4);
  for (const value of ['x', `${w.appId}`, `${w.appId}/${k.roles.crew.id}/x`, `${w.appId}/${k.roles.crew.id}/${k.people.miguel.userId}/more`]) {
    const res = await w.h.app.inject({ method: 'GET', url: records, headers: { cookie: w.cookie, 'x-shortline-see-as': value } });
    expect([value, res.json().items.length]).toEqual([value, 4]);
  }
  // A person who does not hold the role, a role of another app and a role that is gone all end it the same way.
  await setMemberRole(w.h.pool, w.ctx, k.people.dana.userId, { role: k.roles.office.id });
  expect((await seeing(k, w.cookie, k.roles.crew.id, k.people.dana.userId)('GET', records)).json()).toEqual(GONE);
  const elsewhere = (await k.as(w)('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  expect((await seeing(k, w.cookie, elsewhere)('GET', records)).json()).toEqual(GONE);
  await deleteRole(w.h.pool, w.ctx, k.roles.crew.id);
  const gone = await seeing(k, w.cookie, k.roles.crew.id)('GET', records);
  expect([gone.statusCode, gone.json()]).toEqual([409, GONE]);
});

test('the header is read only as three ids, in any capitals; anything else is as no header, and never a failure', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const records = `/api/tables/${w.workOrders.id}/records`;
  const send = (value: string | string[]) => w.h.app.inject({ method: 'GET', url: records, headers: { cookie: w.cookie, 'x-shortline-see-as': value } });
  const plain = (await k.as(w)('GET', records)).body;
  const [app, role, person] = [w.appId, k.roles.crew.id, k.people.miguel.userId];
  const whole = `${app}/${role}/${person}`;
  for (const value of ['', '/', '//', `${app}/`, `${app}/${role}/`, `/${app}/${role}`, `${app}\\${role}`, `${app},${role}`, `${app}/${role}/${person}/`,
    `${app}/${role}/${person}/${person}`, `${app}/${role}/${'a'.repeat(5000)}`, `${whole}${'0'.repeat(10_000)}`, ` ${whole}`, `${app}/${role.replace(/-/g, '')}`,
    `${app}/${role.slice(0, -1)}g`, `${app}/${role}/${person}, ${whole}`, [whole, whole]]) {
    const res = await send(value);
    expect([value, res.statusCode, res.body]).toEqual([value, 200, plain]);
  }
  // Capitals change nothing: the ids are the same ids.
  const upper = await send(whole.toUpperCase());
  expect(upper.json().items.map((r: { id: string }) => r.id)).toEqual([k.o.leak.id, k.o.filter.id]);
  expect((await send(`${app.toUpperCase()}/${role}`)).json().items).toEqual([]);
  const byCapitals = await w.h.app.inject({ method: 'GET', url: `/api/apps/${app.toUpperCase()}/tables`, headers: { cookie: w.cookie, 'x-shortline-see-as': whole } });
  expect([byCapitals.json()[1].access.change, byCapitals.json()[1].appId]).toEqual([true, app]);
});

test('a designer who stops designing, or a person who leaves, ends the seeing at the next request', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const records = `/api/tables/${w.workOrders.id}/records`;
  // Seeing as Miguel, who is then taken out of the app: the next request says so.
  const asMiguel = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  expect((await asMiguel('GET', records)).json().items).toHaveLength(2);
  await setMemberRole(w.h.pool, w.ctx, k.people.miguel.userId, { role: null });
  expect([(await asMiguel('GET', records)).statusCode, (await asMiguel('GET', records)).json()]).toEqual([409, GONE]);
  // The owner naming themselves, or an unknown role, is as a person or role that is not there.
  expect((await seeing(k, w.cookie, k.roles.crew.id, w.ctx.userId)('GET', records)).json()).toEqual(GONE);
  expect((await seeing(k, w.cookie, '00000000-0000-4000-8000-000000000000')('GET', records)).json()).toEqual(GONE);
  // An App admin seeing as the role is made a role holder by the owner: the next request of that app ends the seeing.
  await addAdmin(w.h.pool, w.appId, k.people.rosa.userId);
  const asRosa = seeing(k, k.people.rosa.cookie, k.roles.crew.id, k.people.dana.userId);
  expect((await asRosa('GET', records)).json().items).toHaveLength(1);
  await setMemberRole(w.h.pool, w.ctx, k.people.rosa.userId, { role: k.roles.office.id });
  const demoted = await asRosa('GET', records);
  expect([demoted.statusCode, demoted.json()]).toEqual([409, GONE]);
  // Taken out of the app altogether, she is answered as anyone with no place in it, header or not.
  await setMemberRole(w.h.pool, w.ctx, k.people.rosa.userId, { role: null });
  const out = await asRosa('GET', records);
  expect([out.statusCode, out.json()]).toEqual([404, NOT_FOUND]);
  expect(out.body).toBe((await k.as(k.people.rosa)('GET', records)).body);
  await addAdmin(w.h.pool, w.appId, k.people.rosa.userId);
  await removeAdmin(w.h.pool, w.appId, k.people.rosa.userId);
  expect((await asRosa('GET', records)).statusCode).toBe(404);
});

test('the session, the account and the other apps are untouched by the header', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const header = { 'x-shortline-see-as': `${w.appId}/${k.roles.crew.id}/${k.people.miguel.userId}` };
  const both = async (method: 'GET' | 'POST', url: string) => {
    const seen = await w.h.app.inject({ method, url, headers: { cookie: w.cookie, ...header } });
    const plain = await w.h.app.inject({ method, url, headers: { cookie: w.cookie } });
    return [[seen.statusCode, seen.body], [plain.statusCode, plain.body]];
  };
  // The owner's other app, the apps list, the account's people and who is signed in are as without it.
  const yard = (await k.as(w)('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  await k.as(w)('POST', `/api/apps/${yard}/tables`, { name: 'Bins' });
  for (const url of ['/api/me', '/api/apps', '/api/account/members', `/api/apps/${yard}/tables`, `/api/apps/${yard}/roles`, `/api/apps/${yard}/members`]) {
    const [seen, plain] = await both('GET', url);
    expect([url, ...seen!]).toEqual([url, ...plain!]);
  }
  expect(Object.keys((await w.h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: w.cookie, ...header } })).json()).sort())
    .toEqual(['accountId', 'accountName', 'email', 'isOwner', 'userId']);
  // Signed out, it is the same 401; and signing out with it ends the session.
  const out = await w.h.app.inject({ method: 'GET', url: '/api/me', headers: header });
  expect([out.statusCode, out.body]).toEqual([401, (await w.h.app.inject({ method: 'GET', url: '/api/me' })).body]);
  expect((await w.h.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: w.cookie, ...header } })).statusCode).toBe(204);
  expect((await k.as(w)('GET', '/api/me')).statusCode).toBe(401);
});
