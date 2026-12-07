import { RecordStore } from '../src/records/store.js';
import { authorize } from '../src/access/authorize.js';
import { updateRole } from '../src/roles/service.js';
import { updateField } from '../src/schema/service.js';
import { buildCrew } from './crew.js';
import { trackHarnesses } from './harness.js';
import { NOW } from './reporting.js';

const makeHarness = trackHarnesses();
const OUT = 'Not saved: with these values this would no longer be a record you can see.';

/** The crew, with a store that decides as the app does, and Shop crew allowed to add and delete as well. */
async function setup(over: object = { add: true, delete: true }) {
  const k = await buildCrew(makeHarness);
  const wo = k.w.workOrders.id;
  const crew = k.roles.crew;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, ...over } } });
  const store = new RecordStore(k.w.h.pool, authorize, { now: () => NOW });
  const whole = (id: string) => k.w.store.get(k.w.ctx, k.w.workOrders, id);      // as the owner sees it
  return { k, store, wo, miguel: await k.ctxOf(k.people.miguel), whole, f: k.w.f, t: k.w.workOrders };
}

test('a role holder writes what the role allows: a hidden field is unknown, a read-only one refused by name, and each right refused in its own words', async () => {
  const { k, store, miguel, whole, f, t } = await setup({});
  const saved = await store.update(miguel, t, k.o.leak.id, 1, { [f.status]: 'Waiting' });
  expect([saved.values[f.status], Object.keys(saved.values).includes(f.cost), Object.keys(saved.values).includes(f.doubled)]).toEqual(['Waiting', false, false]);
  await expect(store.update(miguel, t, k.o.leak.id, 2, { [f.due]: '2027-01-01' })).rejects.toMatchObject({ code: 'invalid', fields: { [f.due]: "You can't change this field" } });
  await expect(store.update(miguel, t, k.o.leak.id, 2, { [f.cost]: 1 })).rejects.toMatchObject({ code: 'invalid', fields: { [f.cost]: 'Unknown field' } });
  await expect(store.create(miguel, t, { [f.title]: 'New' })).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't add records to this table." });
  await expect(store.delete(miguel, t, k.o.leak.id)).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't delete records in this table." });
  await expect(store.update(miguel, k.w.equipment, k.w.m.jd.id, 1, {})).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't change records in this table." });
  // A work order that is not his is as one that does not exist, for a read, a change and a delete alike.
  for (const call of [store.get(miguel, t, k.o.seat.id), store.update(miguel, t, k.o.seat.id, 1, { [f.status]: 'Done' })]) await expect(call).rejects.toMatchObject({ code: 'not_found' });
  expect((await whole(k.o.seat.id)).values[f.status]).toBe('Open');
  expect((await whole(k.o.leak.id)).values[f.cost]).toBe(1250.5);
});

test('a saved record must still be one its writer can see: a change that takes it out of the rule is refused and writes nothing', async () => {
  const { k, store, miguel, whole, f, t } = await setup({ fields: {} });       // nothing hidden or read-only, so he can try
  const before = await whole(k.o.leak.id);
  for (const who of [k.people.dana.userId, null]) {
    await expect(store.update(miguel, t, k.o.leak.id, before.version, { [k.assigned]: who, [f.title]: 'Changed' }))
      .rejects.toMatchObject({ code: 'invalid', message: OUT });
  }
  expect(await whole(k.o.leak.id)).toEqual(before);
  // To himself is no change of sight.
  expect((await store.update(miguel, t, k.o.leak.id, before.version, { [k.assigned]: k.people.miguel.userId, [f.title]: 'Mine still' })).values[f.title]).toBe('Mine still');
});

test('a new record gets its maker in the person field the rule asks for, shown or read-only; given to someone else it is refused', async () => {
  for (const how of [undefined, 'readOnly'] as const) {
    const { k, store, whole, f, t } = await setup();
    const crew = k.roles.crew;
    await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2,
      tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, add: true, fields: how ? { [k.assigned]: how } : {} } } });
    const miguel = await k.ctxOf(k.people.miguel);
    const his = { id: k.people.miguel.userId, label: 'Miguel Ortiz' };
    expect([how, (await whole((await store.create(miguel, t, { [f.title]: 'Belt' })).id)).values[k.assigned]]).toEqual([how, his]);
    if (how) {
      // He may not set it himself, to anyone.
      await expect(store.create(miguel, t, { [f.title]: 'Belt', [k.assigned]: k.people.miguel.userId }))
        .rejects.toMatchObject({ code: 'invalid', fields: { [k.assigned]: "You can't change this field" } });
      continue;
    }
    // Shown and left empty, it is his; given to someone else, the record would be one he cannot see, and nothing is saved.
    for (const none of ['', null]) expect((await whole((await store.create(miguel, t, { [f.title]: 'Belt', [k.assigned]: none })).id)).values[k.assigned]).toEqual(his);
    const count = async () => (await k.w.store.list(k.w.ctx, t, { limit: 200 })).items.length;
    const before = await count();
    await expect(store.create(miguel, t, { [f.title]: 'For Dana', [k.assigned]: k.people.dana.userId })).rejects.toMatchObject({ code: 'invalid', message: OUT });
    expect(await count()).toBe(before);
  }
});

test('a link may only point at a record the writer can see', async () => {
  const { k, store, f, t } = await setup({ fields: {} });
  // Shop crew now sees Equipment only where Make is not Kubota.
  const crew = k.roles.crew;
  const eq = k.w.equipment.id;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, fields: {} },
    [eq]: { ...crew.tables[eq]!, records: { match: 'all', conditions: [{ fieldId: f.make, op: 'isNot', value: 'Kubota' }] } } } });
  const miguel = await k.ctxOf(k.people.miguel);
  const gone = { code: 'invalid', fields: { [f.machine]: 'That record no longer exists' } };
  await expect(store.update(miguel, t, k.o.leak.id, 1, { [f.machine]: k.w.m.kubota.id })).rejects.toMatchObject(gone);
  await expect(store.update(miguel, t, k.o.leak.id, 1, { [f.machine]: '999999' })).rejects.toMatchObject(gone);
  expect((await store.update(miguel, t, k.o.leak.id, 1, { [f.machine]: k.w.m.case.id })).values[f.machine]).toEqual({ id: k.w.m.case.id, label: 'Case 340' });
  expect((await store.update(miguel, t, k.o.leak.id, 2, { [f.machine]: null })).values[f.machine]).toBeNull();
});

test('a record that others link to: the question counts the linking records its reader can see and the rest as other records', async () => {
  const { k } = await setup();
  const app = k.w;
  const del = async (who: Parameters<typeof k.as>[0], id: string) => (await k.as(who)('DELETE', `/api/tables/${app.equipment.id}/records/${id}`)).json().error;
  // The owner sees both work orders on the JD.
  expect(await del(app, app.m.jd.id)).toEqual({ code: 'conflict', message: 'This record is linked from 2 records in Work Orders. Remove those links first.' });
  // A role that may delete machines and sees only its own work orders: Dana sees one of the Kubota's two.
  const crew = k.roles.crew;
  await updateRole(app.h.pool, app.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [app.equipment.id]: { ...crew.tables[app.equipment.id]!, delete: true } } });
  expect(await del(k.people.dana, app.m.kubota.id)).toEqual({ code: 'conflict',
    message: "This record is linked from 1 record in Work Orders and 1 other record you can't see. It can't be deleted until those links are removed." });
  expect(await del(k.people.dana, app.m.jd.id)).toEqual({ code: 'conflict', message: "This record is linked from 2 other records you can't see, so it can't be deleted." });
  // A role that does not open Work Orders at all is told a number and nothing else.
  await updateRole(app.h.pool, app.ctx, crew.id, { name: 'Shop crew', version: 3, tables: { [app.equipment.id]: { ...crew.tables[app.equipment.id]!, delete: true } } });
  expect(await del(k.people.miguel, app.m.jd.id)).toEqual({ code: 'conflict', message: "This record is linked from 2 other records you can't see, so it can't be deleted." });
});

test('a field made required after a role made it read-only does not stop that role adding records', async () => {
  const { k, store, whole, f } = await setup({ add: true });
  await updateField(k.w.h.pool, k.w.ctx, f.due, { required: true });
  await k.w.reload();
  const made = await store.create(await k.ctxOf(k.people.miguel), k.w.workOrders, { [f.title]: 'No due date' });
  expect((await whole(made.id)).values[f.due]).toBeNull();
  // The owner, who can fill it in, is still asked for it.
  await expect(k.w.store.create(k.w.ctx, k.w.workOrders, { [f.title]: 'x' })).rejects.toMatchObject({ fields: { [f.due]: 'This field is required' } });
});

test('a person field the rule fills is filled before Required is asked, so a required, shown one left empty is his', async () => {
  const { k, store, whole, f } = await setup({ add: true, fields: {} });
  await updateField(k.w.h.pool, k.w.ctx, k.assigned, { required: true });
  await k.w.reload();
  const miguel = await k.ctxOf(k.people.miguel);
  for (const none of [{}, { [k.assigned]: '' }, { [k.assigned]: null }]) {
    const made = await store.create(miguel, k.w.workOrders, { [f.title]: 'Belt', ...none });
    expect((await whole(made.id)).values[k.assigned]).toEqual({ id: k.people.miguel.userId, label: 'Miguel Ortiz' });
  }
  // The owner, whom no rule fills for, is still asked for it.
  await expect(k.w.store.create(k.w.ctx, k.w.workOrders, { [f.title]: 'x' })).rejects.toMatchObject({ fields: { [k.assigned]: 'This field is required' } });
});

test('a field id sent in capitals, or twice in two spellings, is an unknown field and nothing is written', async () => {
  const { k, store, miguel, whole, f, t } = await setup();
  const before = await whole(k.o.leak.id);
  const sent = { [f.status]: 'Done', [f.cost.toUpperCase()]: 1, [f.due.toUpperCase()]: '2027-01-01', [f.due]: '2027-01-01' };
  await expect(store.update(miguel, t, k.o.leak.id, before.version, sent)).rejects.toMatchObject({ code: 'invalid',
    fields: { [f.cost.toUpperCase()]: 'Unknown field', [f.due.toUpperCase()]: 'Unknown field', [f.due]: "You can't change this field" } });
  await expect(store.create(miguel, t, { [f.title]: 'x', [f.cost.toUpperCase()]: 1 })).rejects.toMatchObject({ code: 'invalid',
    fields: { [f.cost.toUpperCase()]: 'Unknown field' } });
  expect(await whole(k.o.leak.id)).toEqual(before);
  expect((await k.w.store.list(k.w.ctx, t, { limit: 200 })).items).toHaveLength(4);
});

test('a work order outside the rule answers a delete as one that does not exist, and is not deleted', async () => {
  const { k, store, miguel, whole, t } = await setup();
  await expect(store.delete(miguel, t, k.o.seat.id)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  await expect(store.delete(miguel, t, '999999')).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  expect((await whole(k.o.seat.id)).id).toBe(k.o.seat.id);
  await store.delete(miguel, t, k.o.filter.id);
  await expect(whole(k.o.filter.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('values the server gives a new record are checked as values, may fill what the writer cannot see or change, and still must leave it in sight', async () => {
  const { k, store, miguel, whole, f, t } = await setup();
  // Cost is hidden from Shop crew and Due read-only: given by the server, both are saved.
  const made = await store.create(miguel, t, { [f.title]: 'Belt' }, { set: { [f.cost]: '7', [f.due]: '2027-01-02', [f.status]: 'Waiting' } });
  expect((await whole(made.id)).values).toMatchObject({ [f.cost]: 7, [f.due]: '2027-01-02', [f.status]: 'Waiting', [k.assigned]: { id: k.people.miguel.userId, label: 'Miguel Ortiz' } });
  expect(Object.keys(made.values).includes(f.cost)).toBe(false);
  const count = async () => (await k.w.store.list(k.w.ctx, t, { limit: 200 })).items.length;
  const before = await count();
  await expect(store.create(miguel, t, { [f.title]: 'x' }, { set: { [f.status]: 'Nope', [f.cost]: 'many' } }))
    .rejects.toMatchObject({ code: 'invalid', fields: { [f.status]: 'Pick one of the listed choices', [f.cost]: 'Enter a number' } });
  await expect(store.create(miguel, t, { [f.title]: 'x' }, { set: { [k.assigned]: k.people.dana.userId } }))
    .rejects.toMatchObject({ code: 'invalid', message: OUT });
  expect(await count()).toBe(before);
  // A value given meets Required.
  await updateField(k.w.h.pool, k.w.ctx, f.status, { required: true });
  await k.w.reload();
  expect((await k.w.store.create(k.w.ctx, k.w.workOrders, { [f.title]: 'x' }, { set: { [f.status]: 'Open' } })).values[f.status]).toBe('Open');
});

test('a new record linking a machine the writer cannot see is refused and nothing is saved', async () => {
  const { k, store, f, t } = await setup();
  const crew = k.roles.crew;
  const eq = k.w.equipment.id;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, add: true },
    [eq]: { ...crew.tables[eq]!, records: { match: 'all', conditions: [{ fieldId: f.make, op: 'isNot', value: 'Kubota' }] } } } });
  const miguel = await k.ctxOf(k.people.miguel);
  const count = async () => (await k.w.store.list(k.w.ctx, t, { limit: 200 })).items.length;
  const before = await count();
  await expect(store.create(miguel, t, { [f.title]: 'x', [f.machine]: k.w.m.kubota.id }))
    .rejects.toMatchObject({ code: 'invalid', fields: { [f.machine]: 'That record no longer exists' } });
  expect(await count()).toBe(before);
  expect((await store.create(miguel, t, { [f.title]: 'x', [f.machine]: k.w.m.jd.id })).values[f.machine]).toEqual({ id: k.w.m.jd.id, label: 'JD 8245R' });
});

test('through the record routes: a refused right is 403 in the role\'s words, a save out of sight 422, a record outside the rule 404, and nothing changes', async () => {
  const { k, whole, f, t } = await setup({});
  const miguel = k.as(k.people.miguel);
  const before = await whole(k.o.leak.id);
  const answer = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await miguel(method, url, payload);
    return [res.statusCode, res.json().error];
  };
  expect(await answer('POST', `/api/tables/${t.id}/records`, { values: { [f.title]: 'x' } }))
    .toEqual([403, { code: 'forbidden', message: "Your role can't add records to this table." }]);
  expect(await answer('DELETE', `/api/tables/${t.id}/records/${k.o.leak.id}`))
    .toEqual([403, { code: 'forbidden', message: "Your role can't delete records in this table." }]);
  expect(await answer('PATCH', `/api/tables/${t.id}/records/${k.o.leak.id}`, { version: 1, values: { [k.assigned]: k.people.dana.userId } }))
    .toEqual([422, { code: 'invalid', message: OUT }]);
  expect(await answer('PATCH', `/api/tables/${t.id}/records/${k.o.seat.id}`, { version: 1, values: { [f.status]: 'Done' } }))
    .toEqual([404, { code: 'not_found', message: 'Not found' }]);
  expect(await answer('PATCH', `/api/tables/${t.id}/records/999999`, { version: 1, values: { [f.status]: 'Done' } }))
    .toEqual([404, { code: 'not_found', message: 'Not found' }]);
  expect(await whole(k.o.leak.id)).toEqual(before);
  expect((await whole(k.o.seat.id)).values[f.status]).toBe('Open');
});
