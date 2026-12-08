import type { Me, TableDef } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { listAppForms } from '../src/forms/service.js';
import { listAppReports } from '../src/reports/service.js';
import { addAdmin, deleteApp } from '../src/apps/service.js';
import { addField, listTables } from '../src/schema/service.js';
import { applyTemplate } from '../src/templates/apply.js';
import { deleteOrder, examplesState, removeExamples } from '../src/templates/examples.js';
import { templateOf } from '../src/templates/index.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { holder, rule } from './importing.js';

const makeHarness = trackHarnesses();

async function shop() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize);
  const applied = await applyTemplate(h.pool, store, owner, templateOf('equipment')!, 'Shop');
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const ctx = await resolveAppContext(h.pool, me, applied.app.id);
  const tables = new Map((await listTables(h.pool, applied.app.id)).map((t) => [t.name, t]));
  const equipment = tables.get('Equipment')!;
  const orders = tables.get('Work Orders')!;
  const id = (table: TableDef, field: string) => table.fields.find((f) => f.name === field)!.id;
  const names = async (table: TableDef, field: string) => (await store.list(ctx, table, { limit: 200 })).items.map((r) => r.values[id(table, field)]);
  const find = async (table: TableDef, field: string, value: string) => (await store.list(ctx, table, { limit: 200 })).items.find((r) => r.values[id(table, field)] === value)!;
  const marks = async () => (await h.pool.query<{ n: number }>('select count(*)::int as n from core.example_records')).rows[0]!.n;
  return { h, owner, me, store, ctx, equipment, orders, id, names, find, marks };
}

test('Remove the example records takes exactly them away, leaves the app\'s design as it was, and a second press removes nothing', async () => {
  const s = await shop();
  expect(await examplesState(s.h.pool, s.store, s.ctx)).toEqual({ count: 8 });
  // Work orders go before the machines they link to, so each example is tried once and none is found linked.
  const tried = vi.spyOn(s.store, 'deleteUnchanged');
  try {
    expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 8, changed: 0, linked: 0 });
    expect(await Promise.all(tried.mock.results.map((r) => r.value))).toEqual(Array(8).fill('deleted'));
  } finally {
    tried.mockRestore();
  }
  expect([await s.names(s.equipment, 'Name'), await s.names(s.orders, 'Title'), await s.marks()]).toEqual([[], [], 0]);
  expect(await examplesState(s.h.pool, s.store, s.ctx)).toEqual({ count: 0 });
  expect([(await listAppForms(s.h.pool, s.ctx)).length, (await listAppReports(s.h.pool, s.ctx)).length]).toEqual([1, 5]);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 0, changed: 0, linked: 0 });
});

test('a changed example is kept and said so, and so is a machine a kept or added record links to; a record the person added is never touched', async () => {
  const s = await shop();
  const cushion = await s.find(s.orders, 'Title', 'Seat cushion');
  await s.store.update(s.ctx, s.orders, cushion.id, 1, { [s.id(s.orders, 'Cost')]: '150' });
  const swather = await s.find(s.equipment, 'Name', 'MacDon M155 swather');
  const mine = await s.store.create(s.ctx, s.orders, { [s.id(s.orders, 'Title')]: 'Oil change', [s.id(s.orders, 'Equipment')]: swather.id });
  await s.store.create(s.ctx, s.equipment, { [s.id(s.equipment, 'Name')]: 'Fendt 942' });

  // Four unchanged work orders go, and the JD with them; the Kubota is linked from the changed order, the swather from the person's own.
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 5, changed: 1, linked: 2 });
  expect(await s.names(s.equipment, 'Name')).toEqual(['Kubota M7', 'MacDon M155 swather', 'Fendt 942']);
  expect(await s.names(s.orders, 'Title')).toEqual(['Seat cushion', 'Oil change']);
  // The changed one is the person's own from now on; the two machines can still go once nothing links to them.
  expect([await s.marks(), await examplesState(s.h.pool, s.store, s.ctx)]).toEqual([2, { count: 2 }]);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 0, changed: 0, linked: 2 });

  await s.store.delete(s.ctx, s.orders, mine.id);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 1, changed: 0, linked: 1 });
  await s.store.delete(s.ctx, s.orders, cushion.id);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 1, changed: 0, linked: 0 });
  expect([await s.names(s.equipment, 'Name'), await s.marks()]).toEqual([['Fendt 942'], 0]);
});

test('an example deleted by hand is not counted and is passed over; one app\'s removal never touches another\'s; a deleted app takes its marks with it', async () => {
  const s = await shop();
  const tires = await s.find(s.orders, 'Title', 'Front tires');
  await s.store.delete(s.ctx, s.orders, tires.id);
  expect([await examplesState(s.h.pool, s.store, s.ctx), await s.marks()]).toEqual([{ count: 7 }, 8]);
  // The other app's examples are another app's: a second app of the account is not touched by this one's removal.
  const other = await applyTemplate(s.h.pool, s.store, s.owner, templateOf('load-sheets')!, 'Loads');
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 7, changed: 0, linked: 0 });
  expect(await s.marks()).toBe(10);
  const otherCtx = await resolveAppContext(s.h.pool, s.me, other.app.id);
  expect(await examplesState(s.h.pool, s.store, otherCtx)).toEqual({ count: 10 });
  await removeExamples(s.h.pool, s.store, otherCtx);
  // An app deleted takes its marks with it, through its tables.
  const again = await applyTemplate(s.h.pool, s.store, s.owner, templateOf('equipment')!, 'Shop 2');
  expect(await s.marks()).toBe(8);
  await deleteApp(s.h.pool, again.app.id);
  expect(await s.marks()).toBe(0);
});

test('an example a file was attached to is kept as changed, and every other one of its app goes, links and all', async () => {
  const s = await shop();
  const loads = await applyTemplate(s.h.pool, s.store, s.owner, templateOf('load-sheets')!, 'Loads');
  const ctx = await resolveAppContext(s.h.pool, s.me, loads.app.id);
  const table = loads.tables.get('loads')!;
  const photo = table.fields.find((f) => f.name === 'Ticket photo')!.id;
  const ticket = table.fields.find((f) => f.name === 'Ticket')!.id;
  const first = (await s.store.list(ctx, table, { limit: 200 })).items.find((r) => r.values[ticket] === 'T-1001')!;
  const file = await storedFile(s.h, { accountId: ctx.accountId, tableId: table.id, fieldId: photo, uploadedBy: ctx.userId });
  await s.store.update(ctx, table, first.id, 1, { [photo]: [file] });
  // The load is kept, and so are the farm unit, the crop and the truck it links to; the other six of the ten go.
  expect(await removeExamples(s.h.pool, s.store, ctx)).toEqual({ removed: 6, changed: 1, linked: 3 });
  expect((await s.store.list(ctx, table, { limit: 200 })).items.map((r) => r.id)).toEqual([first.id]);
  expect(await examplesState(s.h.pool, s.store, ctx)).toEqual({ count: 3 });
});

test('an example another example links to is tried again once that one is gone, in the same removal', async () => {
  const s = await shop();
  await addField(s.h.pool, s.ctx, s.orders.id, { name: 'Follows', type: 'link', required: false, config: { targetTableId: s.orders.id } });
  const orders = (await listTables(s.h.pool, s.ctx.appId)).find((t) => t.id === s.orders.id)!;
  const tires = await s.find(orders, 'Title', 'Front tires');
  // A later example of the same table that links back to an earlier one: the earlier is tried first and is linked.
  const later = await s.store.create(s.ctx, orders, { [s.id(orders, 'Title')]: 'Tires again', [s.id(orders, 'Follows')]: tires.id });
  await s.h.pool.query('insert into core.example_records (table_id, record_id) values ($1, $2)', [orders.id, later.id]);
  const tried = vi.spyOn(s.store, 'deleteUnchanged');
  try {
    expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 9, changed: 0, linked: 0 });
    const outcomes = await Promise.all(tried.mock.results.map((r) => r.value));
    // Front tires is linked in the first pass, and so its machine; both go in the second.
    expect([outcomes.length, outcomes.filter((o) => o === 'linked').length]).toEqual([11, 2]);
  } finally {
    tried.mockRestore();
  }
  expect([await s.names(orders, 'Title'), await s.marks()]).toEqual([[], 0]);
});

test('a table\'s examples go before those of the tables it links to; a circle of links goes in id order', () => {
  const table = (id: string, ...links: string[]): TableDef => ({
    id, appId: 'app', name: id, labelFieldId: null,
    fields: links.map((to, n) => ({
      id: `${id}-${n}`, tableId: id, name: `Link ${n}`, type: 'link', required: false, position: n, options: null, config: { kind: 'link', targetTableId: to },
    })),
  });
  const order = (...tables: TableDef[]) => deleteOrder(tables).map((t) => t.id);
  // Work orders (c) link to machines (a), which link to yards (b): ids would put them the other way round.
  expect(order(table('a', 'b'), table('b'), table('c', 'a', 'c'))).toEqual(['c', 'a', 'b']);
  // d links into the circle of e and f; g's link is to a table not among them, so g is free and goes before the circle,
  // which is left in id order.
  expect(order(table('f', 'e'), table('e', 'f'), table('d', 'e'), table('g', 'zz'))).toEqual(['d', 'g', 'e', 'f']);
});

test('two removals at once remove each example once, and their answers add up to all of them', async () => {
  const s = await shop();
  const [a, b] = await Promise.all([removeExamples(s.h.pool, s.store, s.ctx), removeExamples(s.h.pool, s.store, s.ctx)]);
  expect([a.removed + b.removed, a.changed + b.changed, a.linked + b.linked]).toEqual([8, 0, 0]);
  expect([await s.names(s.equipment, 'Name'), await s.names(s.orders, 'Title'), await s.marks()]).toEqual([[], [], 0]);
});

test('a role holder counts only the examples their role lets them see, and removes none; an App admin removes them', async () => {
  const s = await shop();
  const owner = { cookie: s.owner.cookie, ctx: s.ctx };
  const kubota = await holder(s.h, owner, 'kubota@example.com', {
    [s.equipment.id]: rule({ delete: true, records: { match: 'all', conditions: [{ fieldId: s.id(s.equipment, 'Name'), op: 'is', value: 'Kubota M7' }] } }),
  });
  const ctxOf = async (userId: string) => resolveAppContext(
    s.h.pool, { ...s.me, userId, email: `${userId}@example.com`, isOwner: false }, s.ctx.appId);
  const crewCtx = await ctxOf(kubota.userId);
  // One machine within the rule; Work Orders is a table the role does not name, so none of its examples is told of.
  expect(await examplesState(s.h.pool, s.store, crewCtx)).toEqual({ count: 1 });
  // A role that may delete is still not one who designs the app.
  await expect(removeExamples(s.h.pool, s.store, crewCtx)).rejects.toMatchObject({ code: 'forbidden', message: "You don't have access to this app" });
  expect(await s.marks()).toBe(8);

  const admin = await s.h.invitedMember(s.owner.cookie, 'admin@example.com');
  await addAdmin(s.h.pool, s.ctx.appId, admin.userId);
  const res = await s.h.app.inject({ method: 'POST', url: `/api/apps/${s.ctx.appId}/examples/remove`, headers: { cookie: admin.cookie } });
  expect([res.statusCode, res.json()]).toEqual([200, { removed: 8, changed: 0, linked: 0 }]);
});

test('seeing the app as a role, the count is the role\'s and the removal is refused, removing nothing', async () => {
  const s = await shop();
  const crew = await holder(s.h, { cookie: s.owner.cookie, ctx: s.ctx }, 'crew@example.com', { [s.equipment.id]: rule({ delete: true }) });
  const headers = { cookie: s.owner.cookie, 'x-shortline-see-as': `${s.ctx.appId}/${crew.roleId}` };
  const base = `/api/apps/${s.ctx.appId}/examples`;
  expect((await s.h.app.inject({ method: 'GET', url: base, headers })).json()).toEqual({ count: 3 });
  const refused = await s.h.app.inject({ method: 'POST', url: `${base}/remove`, headers });
  expect([refused.statusCode, refused.json().error]).toEqual([403, { code: 'forbidden', message: ROLE_MESSAGES.seeingAs }]);
  expect(await s.marks()).toBe(8);
});

test('over HTTP: the count for whoever can open the app, the removal for its designers; another account and an unknown app get the same 404; an empty app has none', async () => {
  const s = await shop();
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string) => s.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}) });
  const call = as(s.owner.cookie);
  const base = `/api/apps/${s.ctx.appId}/examples`;
  expect((await call('GET', base)).json()).toEqual({ count: 8 });
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await s.h.signUpVerified()).cookie);
  const nobody = as((await s.h.invitedMember(s.owner.cookie, 'nobody@example.com')).cookie);
  const crew = as((await holder(s.h, { cookie: s.owner.cookie, ctx: s.ctx }, 'crew@example.com', { [s.equipment.id]: rule() })).cookie);
  for (const [method, url] of [['GET', base], ['POST', `${base}/remove`]] as const) {
    for (const other of [stranger, nobody]) {
      const res = await other(method, url);
      expect([method, res.statusCode, res.json()]).toEqual([method, 404, notFound]);
    }
    expect([method, (await as()(method, url)).statusCode]).toEqual([method, 401]);
    for (const appId of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
      const unknown = await call(method, url.replace(s.ctx.appId, appId));
      expect([method, appId, unknown.statusCode, unknown.json()]).toEqual([method, appId, 404, notFound]);
    }
  }
  // A role holder is told how many examples they can see (the three machines; Work Orders is not theirs) and may not remove them.
  expect((await crew('GET', base)).json()).toEqual({ count: 3 });
  const refused = await crew('POST', `${base}/remove`);
  expect([refused.statusCode, refused.json().error.message]).toEqual([403, "You don't have access to this app"]);
  expect((await call('GET', base)).json()).toEqual({ count: 8 });
  const removed = await call('POST', `${base}/remove`);
  expect([removed.statusCode, removed.json()]).toEqual([200, { removed: 8, changed: 0, linked: 0 }]);
  const empty = (await s.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: s.owner.cookie }, payload: { name: 'Empty' } })).json();
  expect((await call('GET', `/api/apps/${empty.id}/examples`)).json()).toEqual({ count: 0 });
});
