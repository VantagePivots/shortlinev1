import { GIVEN_VALUE_BROKEN, UNKNOWN_FIELD } from '@shortline/shared/forms';
import { ReadGate } from '../src/records/readGate.js';
import { PERSON_MESSAGES } from '@shortline/shared/roles';
import { RecordStore } from '../src/records/store.js';
import { authorize } from '../src/access/authorize.js';
import { updateRole } from '../src/roles/service.js';
import { createForm } from '../src/forms/service.js';
import { addField, updateField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { storedFile } from './files.js';
import { entry } from './hauling.js';
import { buildCrew } from './crew.js';
import { trackHarnesses } from './harness.js';
import { NOW, watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();
const OUT = 'Not saved: with these values this would not be a record you can see.';
const ATTENTION = 'Some fields need attention';

/** A refused call's answer as the routes send it: its code, its message and, only when it has them, its fields. */
async function answer(call: Promise<unknown>) {
  try {
    await call;
  } catch (err) {
    const e = err as { code: string; message: string; fields?: Record<string, string> };
    return { code: e.code, message: e.message, ...(e.fields ? { fields: e.fields } : {}) };
  }
  throw new Error('expected the call to be refused');
}

/** The crew, with a store that decides as the app does, and Shop crew allowed to add and delete as well. */
async function setup(over: object = { add: true, delete: true }) {
  const k = await buildCrew(makeHarness);
  const wo = k.w.workOrders.id;
  const crew = k.roles.crew;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, ...over } } }, new ReadGate());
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
      tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, add: true, fields: how ? { [k.assigned]: how } : {} } } }, new ReadGate());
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
    [eq]: { ...crew.tables[eq]!, records: { match: 'all', conditions: [{ fieldId: f.make, op: 'isNot', value: 'Kubota' }] } } } }, new ReadGate());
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
  await updateRole(app.h.pool, app.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [app.equipment.id]: { ...crew.tables[app.equipment.id]!, delete: true } } }, new ReadGate());
  expect(await del(k.people.dana, app.m.kubota.id)).toEqual({ code: 'conflict',
    message: "This record is linked from 1 record in Work Orders and 1 other record you can't see. It can't be deleted until those links are removed." });
  expect(await del(k.people.dana, app.m.jd.id)).toEqual({ code: 'conflict', message: "This record is linked from 2 other records you can't see, so it can't be deleted." });
  // A role that does not open Work Orders at all is told a number and nothing else.
  await updateRole(app.h.pool, app.ctx, crew.id, { name: 'Shop crew', version: 3, tables: { [app.equipment.id]: { ...crew.tables[app.equipment.id]!, delete: true } } }, new ReadGate());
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
  // A given value that does not fit is told under its field only to a writer who receives the field. Cost is hidden from
  // him, and so is Doubled, a formula over Cost: he is told the app needs mending, and which field never.
  expect(await answer(store.create(miguel, t, { [f.title]: 'x' }, { set: { [f.status]: 'Nope', [f.cost]: 'many' } })))
    .toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { [f.status]: 'Pick one of the listed choices' } });
  for (const set of [{ [f.cost]: 'many' }, { [f.doubled]: '3' }]) {
    expect(await answer(store.create(miguel, t, { [f.title]: 'x' }, { set }))).toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN });
  }
  // An id that is no field of the table (another table's field among them) names nothing hidden: for everyone it is an
  // unknown field under its own id, as it always was, and beside a hidden field's problem it is told with the rest.
  for (const ctx of [miguel, k.w.ctx]) {
    for (const id of ['not-a-field', f.name]) {
      expect(await answer((ctx === miguel ? store : k.w.store).create(ctx, t, { [f.title]: 'x' }, { set: { [id]: 'x' } })))
        .toEqual({ code: 'invalid', message: ATTENTION, fields: { [id]: UNKNOWN_FIELD } });
    }
  }
  expect(await answer(store.create(miguel, t, { [f.title]: 'x' }, { set: { 'not-a-field': 'x', [f.cost]: 'many' } })))
    .toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { 'not-a-field': UNKNOWN_FIELD } });
  // With a problem of his own as well, both are told at once.
  expect(await answer(store.create(miguel, t, { [f.title]: 'x', [f.status]: 'Nope' }, { set: { [f.cost]: 'many' } })))
    .toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { [f.status]: 'Pick one of the listed choices' } });
  // The owner receives every field, and is told each under its field as before.
  expect(await answer(k.w.store.create(k.w.ctx, t, { [f.title]: 'x' }, { set: { [f.status]: 'Nope', [f.cost]: 'many', [f.doubled]: '3' } })))
    .toEqual({ code: 'invalid', message: ATTENTION,
      fields: { [f.status]: 'Pick one of the listed choices', [f.cost]: 'Enter a number', [f.doubled]: 'This field is calculated' } });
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
    [eq]: { ...crew.tables[eq]!, records: { match: 'all', conditions: [{ fieldId: f.make, op: 'isNot', value: 'Kubota' }] } } } }, new ReadGate());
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

test('a given checkbox of nothing is unticked, as a sent one is', async () => {
  const { store, miguel, whole, f, t } = await setup();
  const made = await store.create(miguel, t, { [f.title]: 'x' }, { set: { [f.done]: null } });
  expect((await whole(made.id)).values[f.done]).toBe(false);
});

/** Shop crew with Work Orders' Equipment link hidden as well as Cost, adding and deleting as `setup` gives them. */
async function machineHidden(base: Awaited<ReturnType<typeof setup>>, more: object = {}) {
  const { k, f, t } = base;
  const crew = k.roles.crew;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables,
    [t.id]: { ...crew.tables[t.id]!, add: true, delete: true, fields: { [f.cost]: 'hidden', [f.machine]: 'hidden' } }, ...more } }, new ReadGate());
  return k.ctxOf(k.people.miguel);
}

test('a given link to a record since deleted names the link only to those who design the app', async () => {
  const base = await setup();
  const { k, store, f, t } = base;
  const miguel = await machineHidden(base);
  await k.w.store.delete(k.w.ctx, k.w.equipment, k.w.m.case.id);
  const count = async () => (await k.w.store.list(k.w.ctx, t, { limit: 200 })).items.length;
  const before = await count();
  expect(await answer(store.create(miguel, t, { [f.title]: 'x' }, { set: { [f.machine]: k.w.m.case.id } })))
    .toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN });
  expect(await answer(k.w.store.create(k.w.ctx, t, { [f.title]: 'x' }, { set: { [f.machine]: k.w.m.case.id } })))
    .toEqual({ code: 'invalid', message: ATTENTION, fields: { [f.machine]: 'That record no longer exists' } });
  // Who designs is the decision's to say, not the context's: a store whose `authorize` refuses design tells the owner's
  // context what it tells anyone who does not design.
  const designless = new RecordStore(k.w.h.pool, async (ctx, action, tableId) =>
    (action === 'design' ? { ...(await authorize(ctx, 'view', tableId)), allowed: false } : authorize(ctx, action, tableId)));
  expect(await answer(designless.create(k.w.ctx, t, { [f.title]: 'x' }, { set: { [f.machine]: k.w.m.case.id } })))
    .toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN });
  expect(await count()).toBe(before);
});

test('through a form: a hidden default gone stale tells a role holder the app needs mending, and the owner what it always did', async () => {
  const base = await setup();
  const { k, f, t } = base;
  const form = (await createForm(k.w.h.pool, k.w.store, k.w.ctx, t.id, { name: 'New job',
    fields: [entry(f.title, { required: true }), entry(f.machine, { hidden: true, default: k.w.m.case.id })] })).id;
  // Equipment is a field Miguel receives; the form does not show it to him. A form reads a default whose record is gone
  // as none, so the default goes stale between the form's read and the save: the default's machine is deleted just
  // before the save looks for it, inside its transaction, ahead of the insert.
  const machines = qualified(k.w.ctx.accountId, k.w.equipment.id);
  const watch = watchConnections(k.w, async (sql) => {
    if (!sql.startsWith(`select id::text as id from ${machines} where id = any($1::bigint[]) order by id for key share`)) return;
    await k.w.h.pool.query(`delete from ${machines} where id = $1`, [k.w.m.case.id]);
  });
  const post = async (who: Parameters<typeof k.as>[0]) => {
    await k.w.h.pool.query(`insert into ${machines} (id, created_by, updated_by) overriding system value values ($1, $2, $2) on conflict (id) do nothing`, [k.w.m.case.id, k.w.ctx.userId]);
    const res = await k.as(who)('POST', `/api/forms/${form}/records`, { values: { [f.title]: 'Belt' } });
    return [res.statusCode, res.body];
  };
  const count = async () => (await k.w.store.list(k.w.ctx, t, { limit: 200 })).items.length;
  const before = await count();
  try {
    expect(await post(k.people.miguel)).toEqual([422, JSON.stringify({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN } })]);
    expect(await post(k.w)).toEqual([422,
      JSON.stringify({ error: { code: 'invalid', message: ATTENTION, fields: { [f.machine]: 'That record no longer exists' } } })]);
    // Hidden from him by his role as well, he is told the same.
    await machineHidden(base);
    expect(await post(k.people.miguel)).toEqual([422, JSON.stringify({ error: { code: 'invalid', message: GIVEN_VALUE_BROKEN } })]);
  } finally {
    watch.restore();
  }
  expect(await count()).toBe(before);
});

test('a given link already gone is told with the writer\'s own problems: under its field to the owner, as the app needing mending to anyone else', async () => {
  const { k, store, miguel, f, t } = await setup();
  await k.w.store.delete(k.w.ctx, k.w.equipment, k.w.m.case.id);
  const set = { [f.machine]: k.w.m.case.id };
  expect(await answer(store.create(miguel, t, { [f.title]: 'x', [f.status]: 'Nope' }, { set })))
    .toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN, fields: { [f.status]: 'Pick one of the listed choices' } });
  expect(await answer(store.create(miguel, t, { [f.title]: 'x' }, { set }))).toEqual({ code: 'invalid', message: GIVEN_VALUE_BROKEN });
  expect(await answer(k.w.store.create(k.w.ctx, t, { [f.title]: 'x', [f.status]: 'Nope' }, { set })))
    .toEqual({ code: 'invalid', message: ATTENTION, fields: { [f.status]: 'Pick one of the listed choices', [f.machine]: 'That record no longer exists' } });
  // A link the writer sends is theirs, and named under its field as always.
  expect(await answer(store.create(miguel, t, { [f.title]: 'x', [f.machine]: k.w.m.case.id })))
    .toEqual({ code: 'invalid', message: ATTENTION, fields: { [f.machine]: 'That record no longer exists' } });
});

test('a link out of sight is told together with the save\'s other problems', async () => {
  const { k, store, f, t } = await setup({ fields: {} });
  const crew = k.roles.crew;
  const eq = k.w.equipment.id;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, fields: {} },
    [eq]: { ...crew.tables[eq]!, records: { match: 'all', conditions: [{ fieldId: f.make, op: 'isNot', value: 'Kubota' }] } } } }, new ReadGate());
  const miguel = await k.ctxOf(k.people.miguel);
  expect(await answer(store.update(miguel, t, k.o.leak.id, 1, { [f.status]: 'Nope', [f.machine]: k.w.m.kubota.id, [k.assigned]: 'nobody' })))
    .toEqual({ code: 'invalid', message: ATTENTION, fields: { [f.status]: 'Pick one of the listed choices', [f.machine]: 'That record no longer exists',
      [k.assigned]: PERSON_MESSAGES.pick } });
});

test('a save refused as out of sight attaches no file: the claim on a pending file is rolled back with the record', async () => {
  const { k, store, whole, f } = await setup({ add: true, fields: {} });
  const photos = (await addField(k.w.h.pool, k.w.ctx, k.w.workOrders.id, { name: 'Photos', type: 'attachment' })).id;
  await k.w.reload();
  const t = k.w.workOrders;
  const miguel = await k.ctxOf(k.people.miguel);
  const file = await storedFile(k.w.h, { accountId: k.w.ctx.accountId, tableId: t.id, fieldId: photos, uploadedBy: k.people.miguel.userId });
  const claim = async () => (await k.w.h.pool.query('select record_id::text as r from core.files where id = $1', [file])).rows[0]!.r;
  const before = await whole(k.o.leak.id);
  // Both are held at once, so neither can reject before it is awaited.
  const settled = await Promise.allSettled([
    store.update(miguel, t, k.o.leak.id, before.version, { [photos]: [file], [k.assigned]: k.people.dana.userId }),
    store.create(miguel, t, { [f.title]: 'x', [photos]: [file], [k.assigned]: k.people.dana.userId }),
  ]);
  for (const call of settled) expect(call).toMatchObject({ status: 'rejected', reason: { code: 'invalid', message: OUT } });
  expect([await claim(), (await whole(k.o.leak.id)).version]).toEqual([null, before.version]);
  await store.update(miguel, t, k.o.leak.id, before.version, { [photos]: [file] });
  expect(await claim()).toBe(k.o.leak.id);
});

test('a record others link to through a link hidden from the reader: every linking record is one they cannot see', async () => {
  const base = await setup();
  const { k } = base;
  const eq = k.w.equipment.id;
  await machineHidden(base, { [eq]: { ...k.roles.crew.tables[eq]!, delete: true } });
  // Both work orders on the JD are Miguel's, but the link that ties them to it is hidden from him.
  const res = await k.as(k.people.miguel)('DELETE', `/api/tables/${eq}/records/${k.w.m.jd.id}`);
  expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: "This record is linked from 2 other records you can't see, so it can't be deleted." }]);
});

test('a delete outside the rule answers through the route exactly as a record that does not exist', async () => {
  const { k, t } = await setup();
  const del = async (id: string) => {
    const res = await k.as(k.people.miguel)('DELETE', `/api/tables/${t.id}/records/${id}`);
    const headers = Object.fromEntries(Object.entries(res.headers).filter(([name]) => !/^(date|x-request-id)$/i.test(name)));
    return { status: res.statusCode, body: res.body, headers };
  };
  const outside = await del(k.o.seat.id);
  expect(outside.status).toBe(404);
  expect(outside).toEqual(await del('999999'));
  expect((await k.w.store.get(k.w.ctx, t, k.o.seat.id)).id).toBe(k.o.seat.id);
});

test('a change racing the owner\'s: reassigned away under it is not found, a plain clash is a clash, and the owner\'s change stands', async () => {
  for (const reassign of [true, false]) {
    const { k, store, miguel, whole, f, t } = await setup();
    const col = (id: string) => quoteIdent(columnName(id));
    const owner = await k.w.h.pool.connect();
    try {
      await owner.query('begin');
      await owner.query(`update ${qualified(k.w.ctx.accountId, t.id)} set ${col(reassign ? k.assigned : f.title)} = $1, version = version + 1 where id = $2`,
        [reassign ? k.people.dana.userId : 'Owner title', k.o.leak.id]);
      const his = answer(store.update(miguel, t, k.o.leak.id, 1, { [f.status]: 'Done' }));
      // His change waits on the owner's row until the owner commits.
      for (;;) {
        const { rows } = await k.w.h.pool.query<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1`, [`update ${qualified(k.w.ctx.accountId, t.id)}%`]);
        if (rows[0]!.n > 0) break;
        await new Promise((r) => setImmediate(r));
      }
      await owner.query('commit');
      expect(await his).toEqual(reassign ? { code: 'not_found', message: 'Not found' }
        : { code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
    } finally {
      // Nothing to undo after the commit; after a failure before it, the owner's change is undone before the connection goes back.
      await owner.query('rollback');
      owner.release();
    }
    const now = (await whole(k.o.leak.id)).values;
    expect([now[f.status], now[reassign ? f.title : k.assigned]]).toEqual(['Open', reassign ? 'Hydraulic leak' : { id: k.people.miguel.userId, label: 'Miguel Ortiz' }]);
  }
});
