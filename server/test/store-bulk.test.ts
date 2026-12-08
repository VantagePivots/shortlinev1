import type { PoolClient } from 'pg';
import { ReadGate } from '../src/records/readGate.js';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { authorize, type Authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { createAutomation } from '../src/automations/service.js';
import { withTransaction } from '../src/db.js';
import { BULK_BATCH, BULK_BYTES, BULK_MATCH_FIELD, BULK_NO_FILES, BULK_NO_PEOPLE, RecordStore } from '../src/records/store.js';
import { updateRole } from '../src/roles/service.js';
import { addField, createTable, getTable, updateField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent, schemaName } from '../src/tenant/names.js';
import { buildCrew } from './crew.js';
import { queuedIds, refused, storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { NOW, buildWorkshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** The UTF-8 bytes of every text among a statement's values, arrays included. */
const textBytes = (v: unknown): number =>
  typeof v === 'string' ? Buffer.byteLength(v) : Array.isArray(v) ? v.reduce((n: number, x) => n + textBytes(x), 0) : 0;

/** Loads with a checkbox, a choice and a person field as well, so a bulk add writes every kind of column. */
async function setup(wrap: (base: Authorize) => Authorize = (a) => a) {
  const s = await buildHauling(makeHarness);
  const paid = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Paid', type: 'checkbox' })).id;
  const grade = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Grade', type: 'choice', options: ['No. 1', 'No. 2'] })).id;
  const photo = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Ticket photo', type: 'attachment' })).id;
  const hauledBy = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Hauled by', type: 'user' })).id;
  await s.reload();
  const store = new RecordStore(s.h.pool, wrap(authorize));
  const load = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    [s.f.ticket]: `T-${n}`, [s.f.date]: '2025-10-03', [s.f.unit]: n % 2 ? s.r.north.id : s.r.south.id, [s.f.truck]: s.r.truck1.id,
    [s.f.gross]: `${80000 + n}.5`, [s.f.tare]: '30000', [paid]: n % 3 === 0, [grade]: 'No. 2', ...over });
  const count = async () => (await s.h.pool.query<{ n: number }>(`select count(*)::int as n from ${qualified(s.ctx.accountId, s.loads.id)}`)).rows[0]!.n;
  return { s, store, paid, grade, photo, hauledBy, load, count };
}
/** The statements sent on a client while `run` runs; `bound`, when given, gets the UTF-8 bytes of the text in the arrays each one binds (its values). */
async function statements(client: PoolClient, run: () => Promise<unknown>, bound?: number[]): Promise<string[]> {
  const sent: string[] = [];
  const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(client, 'query').mockImplementation(((...a: unknown[]) => {
    sent.push(String(a[0]));
    bound?.push(textBytes(((a[1] ?? []) as unknown[]).filter(Array.isArray)));
    return query(...a);
  }) as never);
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return sent;
}

test('1,200 records are added by three statements, in the order given, with every kind of value as create would store it', async () => {
  const { s, store, paid, hauledBy, load, count } = await setup();
  const inputs = Array.from({ length: 1200 }, (_, i) => load(i + 1, i === 6 ? { [s.f.ticket]: 'O\'Brien, "the {wet}" one\\', [s.f.notes]: 'NULL' } : {}));
  const ids: string[] = [];
  const sent = await withTransaction(s.h.pool, async (client) => {
    const bulk = await store.bulkAdd(s.ctx, s.loads);
    return statements(client, async () => {
      for (let at = 0; at < inputs.length; at += BULK_BATCH) ids.push(...await bulk.add(client, inputs.slice(at, at + BULK_BATCH)));
    });
  });
  expect(sent).toHaveLength(3);
  expect(sent.every((sql) => /^insert into /.test(sql.trim()) && (sql.match(/\$\d+/g) ?? []).length <= 2 + s.loads.fields.length)).toBe(true);
  expect([ids.length, new Set(ids).size, await count()]).toEqual([1200, 1200, 1200]);
  // The nth id is the nth input: read back through the store, each record holds what its input said.
  const back = await store.getMany(s.ctx, s.loads, [ids[0]!, ids[6]!, ids[499]!, ids[500]!, ids[1199]!]);
  expect(back.map((r) => [r.id, r.values[s.f.ticket], r.values[s.f.gross], r.values[paid], r.values[s.f.net]])).toEqual([
    [ids[0], 'T-1', 80001.5, false, 50001.5], [ids[6], 'O\'Brien, "the {wet}" one\\', 80007.5, false, 50007.5],
    [ids[499], 'T-500', 80500.5, false, 50500.5], [ids[500], 'T-501', 80501.5, true, 50501.5], [ids[1199], 'T-1200', 81200.5, true, 51200.5]]);
  expect(back[1]!.values[s.f.notes]).toBe('NULL');
  expect(back.every((r) => r.version === 1 && (r.values[s.f.unit] as { label: string }).label.length > 0)).toBe(true);
  expect(back.every((r) => r.values[hauledBy] === null)).toBe(true);
  const made = await s.h.pool.query(`select distinct created_by::text as a, updated_by::text as b from ${qualified(s.ctx.accountId, s.loads.id)}`);
  expect(made.rows).toEqual([{ a: s.ctx.userId, b: s.ctx.userId }]);
});

test('a batch of long values is added by as many statements as keep each one within 8 MB of values, in the order given', async () => {
  const { s, store, load, count } = await setup();
  // 500 records of two texts at their longest, in letters of two bytes: 40 KB a record, 20 MB in all.
  const long = (n: number) => load(n, { [s.f.ticket]: `${n}`.padEnd(10_000, 'é'), [s.f.notes]: 'é'.repeat(10_000) });
  const inputs = Array.from({ length: BULK_BATCH }, (_, i) => long(i + 1));
  const bound: number[] = [];
  const ids = await withTransaction(s.h.pool, async (client) => {
    const bulk = await store.bulkAdd(s.ctx, s.loads);
    let made: string[] = [];
    const sent = await statements(client, async () => { made = await bulk.add(client, inputs); }, bound);
    expect(sent.every((sql) => /^insert into /.test(sql.trim()))).toBe(true);
    return made;
  });
  expect(bound).toHaveLength(3);
  expect(BULK_BYTES).toBe(8 * 1024 * 1024);
  expect(bound.every((n) => n <= BULK_BYTES)).toBe(true);
  expect([ids.length, new Set(ids).size, await count()]).toEqual([500, 500, 500]);
  expect([...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))).toEqual(ids);
  // Each record holds what its input said, on either side of every cut.
  const at = [0, 208, 209, 417, 418, 499];
  const back = await store.getMany(s.ctx, s.loads, at.map((n) => ids[n]!));
  expect(back.map((r) => [r.values[s.f.ticket], r.values[s.f.notes]])).toEqual(at.map((n) => [inputs[n]![s.f.ticket], inputs[n]![s.f.notes]]));
});

test('problems is create\'s own check, word for word; a record left out of nothing but a tick is taken', async () => {
  const { s, store, paid, grade, photo, load } = await setup();
  const bulk = await store.bulkAdd(s.ctx, s.loads);
  const bad: Record<string, unknown>[] = [
    load(1, { [s.f.unit]: undefined }), load(2, { [s.f.gross]: 'heavy' }), load(3, { [s.f.date]: '2025-02-30' }), load(4, { [grade]: 'No. 9' }),
    load(5, { [s.f.net]: '5' }), load(6, { nope: 'x' }), load(7, { [paid]: 'yes' }), load(8, { [s.f.truck]: 'Truck 1' }), load(9, { [s.f.notes]: 'x'.repeat(10_001) }),
  ];
  for (const input of bad) {
    const said = bulk.problems(input);
    expect(said).not.toBeNull();
    await refused(store.create(s.ctx, s.loads, input), said!);
  }
  expect(bulk.problems(load(10))).toBeNull();
  expect(bulk.problems({ [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id })).toBeNull();
  // A file is never taken in bulk.
  expect(bulk.problems(load(11, { [photo]: [] }))).toEqual({ [photo]: BULK_NO_FILES });
  expect(bulk.fields.map((f) => f.id)).toEqual(s.loads.fields.map((f) => f.id));
});

test('a batch with one refused record adds none of the batch and says which; the rest of the transaction is the caller\'s to keep or undo', async () => {
  const { s, store, load, count } = await setup();
  await expect(withTransaction(s.h.pool, async (client) => {
    const bulk = await store.bulkAdd(s.ctx, s.loads);
    await bulk.add(client, [load(1), load(2)]);
    await bulk.add(client, [load(3), load(4, { [s.f.gross]: 'heavy' }), load(5)]);
  })).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [s.f.gross]: 'Enter a number', record: '1' } });
  expect(await count()).toBe(0);
  // A record the batch links to that was deleted meanwhile is the link's own message, and nothing is added.
  const gone = await store.create(s.ctx, s.trucks, { [s.f.truckName]: 'Truck 9' });
  await store.delete(s.ctx, s.trucks, gone.id);
  await expect(withTransaction(s.h.pool, async (client) => (await store.bulkAdd(s.ctx, s.loads)).add(client, [load(1), load(2, { [s.f.truck]: gone.id })])))
    .rejects.toMatchObject({ code: 'invalid', fields: { [s.f.truck]: 'That record no longer exists', record: '1' } });
  expect(await count()).toBe(0);
});

test('add is refused outside a transaction and past 500 records; it needs the add decision, and hidden and read-only fields are the decision\'s', async () => {
  const { s, store, load } = await setup();
  const bulk = await store.bulkAdd(s.ctx, s.loads);
  const client = await s.h.pool.connect();
  try {
    await expect(bulk.add(client, [load(1)])).rejects.toThrow('records are added in bulk inside a transaction');
  } finally {
    client.release();
  }
  await expect(withTransaction(s.h.pool, (c) => bulk.add(c, Array.from({ length: 501 }, (_, i) => load(i)))))
    .rejects.toThrow('at most 500 records are added by one statement');
  expect(await withTransaction(s.h.pool, (c) => bulk.add(c, []))).toEqual([]);

  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  await expect(noAdd.bulkAdd(s.ctx, s.loads)).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't add records to this table." });
  const limited = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({
    ...(await authorize(ctx, action, tableId)), hiddenFieldIds: new Set([s.f.notes]), readOnlyFieldIds: new Set([s.f.ticket]) }));
  const narrow = await limited.bulkAdd(s.ctx, s.loads);
  expect(narrow.fields.some((f) => f.id === s.f.notes)).toBe(false);
  expect(narrow.problems(load(1))).toEqual({ [s.f.ticket]: "You can't change this field" });
  expect(narrow.problems(load(1, { [s.f.ticket]: undefined, [s.f.notes]: 'x' }))).toEqual({ [s.f.notes]: 'Unknown field' });
});

/** The crew (crew.ts), with Shop crew allowed to add work orders, and `tables` laid over its rule of each table. */
async function crewSetup(tables: (k: Awaited<ReturnType<typeof buildCrew>>) => Record<string, object> = () => ({})) {
  const k = await buildCrew(makeHarness);
  const wo = k.w.workOrders.id;
  const crew = k.roles.crew;
  const over = tables(k);
  const laid = Object.fromEntries(Object.entries(crew.tables).map(([id, rule]) => [id, { ...rule, ...(id === wo ? { add: true } : {}), ...over[id] }]));
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, tables: laid }, new ReadGate());
  const store = new RecordStore(k.w.h.pool, authorize, { now: () => NOW });
  const miguel = await k.ctxOf(k.people.miguel);
  const t = k.w.workOrders;
  const count = async () => (await k.w.h.pool.query<{ n: number }>(`select count(*)::int as n from ${qualified(k.w.ctx.accountId, t.id)}`)).rows[0]!.n;
  const whole = (ids: string[]) => k.w.store.getMany(k.w.ctx, t, ids);       // as the owner sees them
  return { k, store, miguel, t, f: k.w.f, count, whole };
}

test('a role holder\'s new records get their maker where the rule asks for one, shown or read-only, and hidden and read-only fields are the role\'s', async () => {
  for (const how of [undefined, 'readOnly'] as const) {
    const { k, store, miguel, t, f, whole } = await crewSetup((c) => ({ [c.w.workOrders.id]: { fields: { [c.w.f.cost]: 'hidden', [c.w.f.due]: 'readOnly', ...(how ? { [c.assigned]: how } : {}) } } }));
    // Shown, Assigned To is required, so the maker must be in it before Required is asked; read-only, Required is not asked of it.
    if (!how) {
      await updateField(k.w.h.pool, k.w.ctx, k.assigned, { required: true });
      await k.w.reload();
    }
    const bulk = await store.bulkAdd(miguel, k.w.workOrders);
    expect([how, bulk.problems({ [f.title]: 'x' })]).toEqual([how, null]);
    expect([how, bulk.fields.some((x) => x.id === f.cost), bulk.readOnlyFieldIds.has(f.due)]).toEqual([how, false, true]);
    expect(bulk.problems({ [f.title]: 'x', [f.due]: '2027-01-01' })).toEqual({ [f.due]: "You can't change this field" });
    expect(bulk.problems({ [f.title]: 'x', [f.cost]: '5' })).toEqual({ [f.cost]: 'Unknown field' });
    const ids = await withTransaction(k.w.h.pool, (c) => bulk.add(c, [{ [f.title]: 'Belt' }, { [f.title]: 'Chain', [f.machine]: k.w.m.jd.id }]));
    const his = { id: k.people.miguel.userId, label: 'Miguel Ortiz' };
    expect([how, (await whole(ids)).map((r) => [r.values[f.title], r.values[k.assigned], r.values[f.cost]])]).toEqual([how, [['Belt', his, null], ['Chain', his, null]]]);
    // And he sees them, as he would a record he made one at a time.
    expect((await store.getMany(miguel, t, ids)).map((r) => r.id)).toEqual(ids);
  }
});

test('a person is never set in bulk, by anyone; for a writer with no record rule, unseen is [] and reads nothing', async () => {
  const { k, store, miguel, t, f } = await crewSetup();
  const owner = await store.bulkAdd(k.w.ctx, t);
  const theirs = await store.bulkAdd(miguel, t);
  for (const bulk of [owner, theirs]) {
    for (const who of [k.people.miguel.userId, k.people.dana.userId]) expect(bulk.problems({ [f.title]: 'x', [k.assigned]: who })).toEqual({ [k.assigned]: BULK_NO_PEOPLE });
  }
  // Refused by `add` too, before anything is written.
  await expect(withTransaction(k.w.h.pool, (c) => owner.add(c, [{ [f.title]: 'x' }, { [f.title]: 'y', [k.assigned]: k.people.dana.userId }])))
    .rejects.toMatchObject({ code: 'invalid', fields: { [k.assigned]: BULK_NO_PEOPLE, record: '1' } });
  const query = vi.spyOn(k.w.h.pool, 'query');
  try {
    expect(await owner.unseen([{ [f.title]: 'x' }, { [f.title]: 'y' }])).toEqual([]);
    expect(await theirs.unseen([])).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  } finally {
    query.mockRestore();
  }
});

test('a person left empty is left empty, as create leaves it; a read-only person is refused as read-only; every problem of a record is told at once', async () => {
  const { k, store, miguel, t, f, whole } = await crewSetup();
  const his = { id: k.people.miguel.userId, label: 'Miguel Ortiz' };
  // Null or '' under the field the rule fills is left empty, so the maker goes in; under the owner's it stays empty.
  const theirs = await store.bulkAdd(miguel, t);
  const owner = await store.bulkAdd(k.w.ctx, t);
  for (const empty of [null, '']) {
    expect([empty, theirs.problems({ [f.title]: 'x', [k.assigned]: empty }), owner.problems({ [f.title]: 'x', [k.assigned]: empty })]).toEqual([empty, null, null]);
    const mine = await withTransaction(k.w.h.pool, (c) => theirs.add(c, [{ [f.title]: 'Belt', [k.assigned]: empty }]));
    const nobody = await withTransaction(k.w.h.pool, (c) => owner.add(c, [{ [f.title]: 'Belt', [k.assigned]: empty }]));
    expect((await whole([...mine, ...nobody])).map((r) => r.values[k.assigned])).toEqual([his, null]);
  }
  // The right comes before the kind: a read-only person field sent anything, empty or not, is read-only.
  const crew = k.roles.crew;
  const wo = t.id;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, add: true, fields: { [k.assigned]: 'readOnly' } } } }, new ReadGate());
  const fixed = await store.bulkAdd(await k.ctxOf(k.people.miguel), t);
  for (const sent of [k.people.miguel.userId, k.people.dana.userId, null, '']) {
    expect([sent, fixed.problems({ [f.title]: 'x', [k.assigned]: sent })]).toEqual([sent, { [k.assigned]: "You can't change this field" }]);
  }
  // A person sent is told with the record's other problems, as create tells them all.
  const others = { [f.status]: 'Gone', [f.cost]: 'lots' };
  const said = owner.problems(others);
  expect(Object.keys(said ?? {}).sort()).toEqual([f.status, f.cost].sort());
  expect(owner.problems({ ...others, [k.assigned]: k.people.dana.userId })).toEqual({ ...said, [k.assigned]: BULK_NO_PEOPLE });
});

test('a record its writer could not see once added is found by unseen without reading a record, and refused by add with none of its batch added', async () => {
  const { k, store, miguel, t, f, count } = await crewSetup((c) => ({ [c.w.workOrders.id]: { records: { match: 'all', conditions: [
    { fieldId: c.assigned, op: 'isMe', value: null }, { fieldId: c.w.f.status, op: 'isNot', value: 'Done' }] } } }));
  const bulk = await store.bulkAdd(miguel, t);
  const open = { [f.title]: 'Belt', [f.status]: 'Open' };
  const done = { [f.title]: 'Chain', [f.status]: 'Done' };
  const sent: string[] = [];
  const query = k.w.h.pool.query.bind(k.w.h.pool) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(k.w.h.pool, 'query').mockImplementation(((...a: unknown[]) => {
    sent.push(String(a[0]));
    return query(...a);
  }) as never);
  try {
    expect(await bulk.unseen([open, done, open, { [f.title]: 'Grease' }])).toEqual([1]);
  } finally {
    spy.mockRestore();
  }
  expect(sent).toHaveLength(1);
  expect(sent[0]!.includes(schemaName(k.w.ctx.accountId))).toBe(false);
  const before = await count();
  await expect(withTransaction(k.w.h.pool, (c) => bulk.add(c, [open, done])))
    .rejects.toMatchObject({ code: 'invalid', message: ROLE_MESSAGES.outOfSight, fields: { record: '1' } });
  expect(await count()).toBe(before);
  // Refused before anything is written: a caller that catches the refusal and keeps its transaction keeps none of the batch.
  const table = qualified(k.w.ctx.accountId, t.id);
  const kept = await withTransaction(k.w.h.pool, async (c) => {
    const answer = await bulk.add(c, [open, open, done, open]).then(() => null, (err: unknown) => err);
    const there = (await c.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;
    return { answer, there };
  });
  expect(kept).toEqual({ answer: expect.objectContaining({ code: 'invalid', message: ROLE_MESSAGES.outOfSight, fields: { record: '2' } }), there: before });
  expect(await count()).toBe(before);
  expect((await withTransaction(k.w.h.pool, (c) => bulk.add(c, [open, open]))).length).toBe(2);
  expect(await count()).toBe(before + 2);
});

test('a long batch\'s records its writer could not see are judged within 8 MB of values a statement, and told by their place in the whole batch', async () => {
  const { k, store, miguel, t, f, count } = await crewSetup((c) => ({ [c.w.workOrders.id]: { records: { match: 'all', conditions: [
    { fieldId: c.assigned, op: 'isMe', value: null }, { fieldId: c.w.f.status, op: 'isNot', value: 'Done' }] } } }));
  const bulk = await store.bulkAdd(miguel, t);
  // 20 KB a record, 10 MB in all; the one Miguel could not see once added is in the batch's second part.
  const inputs = Array.from({ length: BULK_BATCH }, (_, i) => ({ [f.title]: 'é'.repeat(10_000), [f.status]: i === 450 ? 'Done' : 'Open' }));
  const bound: number[] = [];
  const query = k.w.h.pool.query.bind(k.w.h.pool) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(k.w.h.pool, 'query').mockImplementation(((...a: unknown[]) => {
    bound.push(textBytes(((a[1] ?? []) as unknown[]).filter(Array.isArray)));
    return query(...a);
  }) as never);
  try {
    expect(await bulk.unseen(inputs)).toEqual([450]);
  } finally {
    spy.mockRestore();
  }
  expect([bound.length, bound.every((n) => n <= BULK_BYTES)]).toEqual([2, true]);
  const before = await count();
  const added: number[] = [];
  await expect(withTransaction(k.w.h.pool, (c) => statements(c, () => bulk.add(c, inputs), added)))
    .rejects.toMatchObject({ code: 'invalid', message: ROLE_MESSAGES.outOfSight, fields: { record: '450' } });
  expect([added.length, added.every((n) => n <= BULK_BYTES), await count()]).toEqual([2, true, before]);
});

test('a link to a record its writer may not see is refused as a link to one that is gone, with its record\'s place', async () => {
  const { k, store, miguel, t, f, count } = await crewSetup((c) => ({ [c.w.equipment.id]: { records: { match: 'all', conditions: [
    { fieldId: c.w.f.make, op: 'is', value: 'Deere' }] } } }));
  const bulk = await store.bulkAdd(miguel, t);
  const before = await count();
  await expect(withTransaction(k.w.h.pool, (c) => bulk.add(c, [{ [f.title]: 'Belt', [f.machine]: k.w.m.jd.id }, { [f.title]: 'Chain', [f.machine]: k.w.m.kubota.id }])))
    .rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [f.machine]: 'That record no longer exists', record: '1' } });
  expect(await count()).toBe(before);
  // As `create` tells him.
  await refused(store.create(miguel, t, { [f.title]: 'Chain', [f.machine]: k.w.m.kubota.id }), { [f.machine]: 'That record no longer exists' });
  // The owner sees every machine, so links to any.
  expect(await withTransaction(k.w.h.pool, async (c) => (await store.bulkAdd(k.w.ctx, t)).add(c, [{ [f.title]: 'Chain', [f.machine]: k.w.m.kubota.id }]))).toHaveLength(1);
  expect(await withTransaction(k.w.h.pool, (c) => bulk.add(c, [{ [f.title]: 'Belt', [f.machine]: k.w.m.jd.id }]))).toHaveLength(1);
});

test('a designer seeing the app as a role adds nothing in bulk, even as a role that may add', async () => {
  const { k, store, t } = await crewSetup();
  const owner = { userId: k.w.ctx.userId, email: 'owner@example.com', accountId: k.w.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  for (const roleId of [k.roles.crew.id, k.roles.office.id]) {
    const seeing = await resolveAppContext(k.w.h.pool, { ...owner, seeAs: { appId: k.w.appId, roleId, userId: null } }, k.w.appId);
    await expect(store.bulkAdd(seeing, t)).rejects.toMatchObject({ code: 'forbidden', message: ROLE_MESSAGES.seeingAs });
  }
});

test('matchText finds a record by its name or a text field, ignoring capitals and the space around; none and more than one are counted, and what a person may not see matches nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'kubota m7', [w.f.make]: 'Kubota' });
  const found = await w.store.matchText(w.ctx, w.equipment, null, ['JD 8245R', ' jd 8245r ', 'JD 8245', 'Kubota M7', '', 'Case 340']);
  expect(found).toEqual([
    { matches: 1, id: w.m.jd.id }, { matches: 1, id: w.m.jd.id }, { matches: 0, id: null }, { matches: 2, id: w.m.kubota.id }, { matches: 0, id: null },
    { matches: 1, id: w.m.case.id }]);
  expect(await w.store.matchText(w.ctx, w.equipment, w.f.make, ['deere', 'KUBOTA', 'Fendt'])).toEqual([
    { matches: 1, id: w.m.jd.id }, { matches: 2, id: w.m.kubota.id }, { matches: 0, id: null }]);
  expect(await w.store.matchText(w.ctx, w.equipment, null, [])).toEqual([]);
  // 1,000 texts are one statement, and a text Postgres would read as a pattern is only text.
  const many = await w.store.matchText(w.ctx, w.equipment, null, [...Array.from({ length: 999 }, (_, i) => `Machine ${i}`), 'JD%']);
  expect([many.length, many.every((m) => m.matches === 0)]).toEqual([1000, true]);
  await expect(w.store.matchText(w.ctx, w.workOrders, w.f.cost, ['5'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
  await expect(w.store.matchText(w.ctx, w.equipment, w.f.title, ['x'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
  // A table with a formula, a lookup and a link: every value its plan binds has a place in the statement (`buildWorkshop` checks each statement sent).
  const leak = await w.order({ title: 'Hydraulic leak', machine: w.m.jd.id, cost: '5' });
  expect(await w.store.matchText(w.ctx, w.workOrders, w.f.title, ['hydraulic LEAK'])).toEqual([{ matches: 1, id: leak.id }]);
  expect(await w.store.matchText(w.ctx, w.workOrders, w.f.machineMake, ['deere'])).toEqual([{ matches: 1, id: leak.id }]);

  // A record rule hides records from the match; a hidden name field leaves records named `Record <id>`.
  const col = quoteIdent(columnName(w.f.make));
  const ruled = new RecordStore(w.h.pool, async (ctx, action, tableId) => ({
    ...(await authorize(ctx, action, tableId)), recordFilter: tableId === w.equipment.id ? { sql: `r.${col} = ?`, params: ['Deere'] } : null }));
  expect(await ruled.matchText(w.ctx, w.equipment, null, ['JD 8245R', 'Case 340'])).toEqual([{ matches: 1, id: w.m.jd.id }, { matches: 0, id: null }]);
  const hidden = new RecordStore(w.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), hiddenFieldIds: new Set([w.f.name, w.f.make]) }));
  expect(await hidden.matchText(w.ctx, w.equipment, null, ['JD 8245R', `Record ${w.m.jd.id}`])).toEqual([{ matches: 0, id: null }, { matches: 1, id: w.m.jd.id }]);
  await expect(hidden.matchText(w.ctx, w.equipment, w.f.make, ['Deere'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
});

test('deleteUnchanged deletes a record at the version given and tells apart one that was changed, one that is gone and one other records link to', async () => {
  const w = await buildWorkshop(makeHarness);
  const order = await w.order({ title: 'Hydraulic leak', machine: w.m.jd.id });
  const spare = await w.order({ title: 'Grease' });
  expect(await w.store.deleteUnchanged(w.ctx, w.equipment, w.m.jd.id, 1)).toBe('linked');
  expect((await w.store.get(w.ctx, w.equipment, w.m.jd.id)).id).toBe(w.m.jd.id);
  await w.store.update(w.ctx, w.workOrders, order.id, 1, { [w.f.cost]: '5' });
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, order.id, 1)).toBe('changed');
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, order.id, 2)).toBe('deleted');
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, order.id, 2)).toBe('gone');
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, spare.id, 1)).toBe('deleted');
  for (const id of ['x', '0', '-1', '99999999999999999999']) expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, id, 1)).toBe('gone');
  expect(await w.store.deleteUnchanged(w.ctx, w.equipment, w.m.jd.id, 1)).toBe('deleted');
  const noDelete = new RecordStore(w.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'delete' }));
  await expect(noDelete.deleteUnchanged(w.ctx, w.equipment, w.m.kubota.id, 1)).rejects.toMatchObject({ code: 'forbidden' });
});

test('deleteUnchanged refuses a version no record can have, as update does, and deletes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const version of [0, -1, 1.5, 2 ** 31, Number.NaN, '1' as unknown as number]) {
    await expect(w.store.deleteUnchanged(w.ctx, w.equipment, w.m.case.id, version))
      .rejects.toMatchObject({ code: 'invalid', message: 'Reload the record and try again' });
  }
  expect(await w.store.deleteUnchanged(w.ctx, w.equipment, w.m.case.id, 2 ** 31 - 1)).toBe('changed');
  expect((await w.store.get(w.ctx, w.equipment, w.m.case.id)).id).toBe(w.m.case.id);
});

test('deleteUnchanged takes the record\'s files with it, as delete does', async () => {
  const { s, store, photo } = await setup();
  const made = await store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  const file = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photo, uploadedBy: s.ctx.userId, recordId: made.id });
  expect(await store.deleteUnchanged(s.ctx, s.loads, made.id, 1)).toBe('deleted');
  expect(await queuedIds(s.h)).toEqual([file]);
});

test('the same text, as matchText reads it: capitals and white space at either end do not count; accents, the spaces inside and an empty text do', async () => {
  const w = await buildWorkshop(makeHarness);
  const elan = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'Élan  2', [w.f.make]: '   ' });
  const blank = await w.store.create(w.ctx, w.equipment, { [w.f.name]: '  ', [w.f.make]: 'Fendt' });
  const one = (r: { id: string }) => ({ matches: 1, id: r.id });
  const none = { matches: 0, id: null };
  // An accented capital is the same letter in small; a letter without its accent, or one run of spaces for two, is another text.
  expect(await w.store.matchText(w.ctx, w.equipment, null, ['élan  2', ' ÉLAN  2\t\n', 'Elan  2', 'élan 2', 'JD 8245R', 'JD  8245R']))
    .toEqual([one(elan), one(elan), none, none, none, none]);
  // An empty text, or one of only white space, names no record, not even one whose field holds only spaces; a record
  // whose name is blank is named `Record <id>`, as everywhere else.
  expect(await w.store.matchText(w.ctx, w.equipment, null, ['', '   ', '\t', `Record ${blank.id}`, `record ${elan.id}`]))
    .toEqual([none, none, none, one(blank), none]);
  expect(await w.store.matchText(w.ctx, w.equipment, w.f.make, ['', '   ', 'fendt ', 'a\u0000b'])).toEqual([none, none, one(blank), none]);
  // A choice is matched by its text; a link, a person, a number, a formula that gives a number, a date, a checkbox, a field of
  // another table and no field at all are not text, so they are refused alike.
  const waiting = await w.order({ title: 'Belt', status: 'Waiting' });
  expect(await w.store.matchText(w.ctx, w.workOrders, w.f.status, [' WAITING', 'Open'])).toEqual([one(waiting), none]);
  for (const by of [w.f.machine, w.f.cost, w.f.doubled, w.f.due, w.f.done, w.f.name, 'nope']) {
    await expect(w.store.matchText(w.ctx, w.workOrders, by, ['1'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
  }
  // Any number of records in the table sharing the text are counted, and the first made is the one named.
  const twin = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'ÉLAN  2' });
  expect(await w.store.matchText(w.ctx, w.equipment, null, ['élan  2'])).toEqual([{ matches: 2, id: elan.id }]);
  expect(BigInt(twin.id) > BigInt(elan.id)).toBe(true);
});

test('a role holder matches only the records and fields their role lets them see, and deletes only what it lets them delete', async () => {
  const k = await buildCrew(makeHarness);
  const t = k.w.workOrders;
  const f = k.w.f;
  const miguel = await k.ctxOf(k.people.miguel);
  // Shop crew sees Work Orders assigned to them, without Cost; Dana's and nobody's are not matched, and do not count.
  expect(await k.w.store.matchText(miguel, t, f.title, ['hydraulic leak', 'Seat cushion', 'TYRES'])).toEqual([
    { matches: 1, id: k.o.leak.id }, { matches: 0, id: null }, { matches: 0, id: null }]);
  expect(await k.w.store.matchText(k.w.ctx, t, f.title, ['Seat cushion'])).toEqual([{ matches: 1, id: k.o.seat.id }]);
  for (const by of [f.cost, k.assigned]) {
    await expect(k.w.store.matchText(miguel, t, by, ['1'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
  }
  // Shop crew may not delete; Office may, but not while the owner sees the app as it.
  await expect(k.w.store.deleteUnchanged(miguel, t, k.o.leak.id, 1)).rejects.toMatchObject({ code: 'forbidden', message: ROLE_MESSAGES.cantDelete });
  const owner = { userId: k.w.ctx.userId, email: 'owner@example.com', accountId: k.w.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const seeing = await resolveAppContext(k.w.h.pool, { ...owner, seeAs: { appId: k.w.appId, roleId: k.roles.office.id, userId: null } }, k.w.appId);
  await expect(k.w.store.deleteUnchanged(seeing, t, k.o.tyres.id, 1)).rejects.toMatchObject({ code: 'forbidden', message: ROLE_MESSAGES.seeingAs });
  // A record outside the delete decision's rule is `gone`, as one that never was, and stays.
  const col = quoteIdent(columnName(f.status));
  const openOnly = new RecordStore(k.w.h.pool, async (ctx, action, tableId) => ({
    ...(await authorize(ctx, action, tableId)), recordFilter: action === 'delete' && tableId === t.id ? { sql: `${col} = ?`, params: ['Open'] } : null }));
  expect(await openOnly.deleteUnchanged(k.w.ctx, t, k.o.tyres.id, 1)).toBe('gone');
  expect(await openOnly.deleteUnchanged(k.w.ctx, t, k.o.filter.id, 2)).toBe('gone');
  expect(await openOnly.deleteUnchanged(k.w.ctx, t, k.o.seat.id, 2)).toBe('changed');
  expect(await openOnly.deleteUnchanged(k.w.ctx, t, k.o.seat.id, 1)).toBe('deleted');
  expect((await k.w.store.getMany(k.w.ctx, t, [k.o.leak.id, k.o.filter.id, k.o.seat.id, k.o.tyres.id])).map((r) => r.id))
    .toEqual([k.o.leak.id, k.o.filter.id, k.o.tyres.id]);
});

test('deleteUnchanged judges the version in the statement that deletes: a change that commits while it waits keeps the record, and its files', async () => {
  const { s, store, photo } = await setup();
  const made = await store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photo, uploadedBy: s.ctx.userId, recordId: made.id });
  const table = qualified(s.ctx.accountId, s.loads.id);
  const other = await s.h.pool.connect();
  try {
    // Another save holds the record, changed but not yet committed, at version 1 as far as anyone else can see.
    await other.query('begin');
    await other.query(`update ${table} set version = version + 1, ${quoteIdent(columnName(s.f.notes))} = 'wet' where id = $1::bigint`, [made.id]);
    const deleting = store.deleteUnchanged(s.ctx, s.loads, made.id, 1);
    // The delete has found the record at version 1 and waits for the save's lock on it.
    await vi.waitFor(async () => {
      const { rows } = await s.h.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and starts_with(query, $1)`, [`delete from ${table} `]);
      expect(rows[0]!.n).toBe(1);
    }, { timeout: 10_000, interval: 20 });
    await other.query('commit');
    expect(await deleting).toBe('changed');
  } finally {
    await other.query('rollback').catch(() => undefined);
    other.release();
  }
  expect((await store.get(s.ctx, s.loads, made.id)).values[s.f.notes]).toBe('wet');
  expect(await queuedIds(s.h)).toEqual([]);
});

/** The runs queued, oldest first. */
const queuedRuns = async (s: { h: { pool: { query: (sql: string) => Promise<{ rows: unknown[] }> } } }) => (await s.h.pool.query(
  'select automation_id, record_id::text as record_id, event, judged, depth, status from core.automation_runs order by id')).rows as
  { automation_id: string; record_id: string; event: string; judged: boolean; depth: number; status: string }[];

/** An automation of Loads that emails the office, set off as `trigger` says. */
const tellOffice = (s: Awaited<ReturnType<typeof setup>>['s'], store: RecordStore, name: string, parts: Record<string, unknown>) =>
  createAutomation(s.h.pool, store, s.ctx, s.loads.id, { name, enabled: true, filter: { match: 'all', conditions: [] },
    actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'Load {Ticket}', body: 'Added.' }], ...parts });

test('with an automation on that runs when a record is added, 1,200 records added in bulk queue 1,200 runs in the transaction that adds them, and none when it is rolled back', async () => {
  const { s, load, count } = await setup();
  const store = new RecordStore(s.h.pool, authorize, { watch: s.h.outbox });
  const on = await tellOffice(s, store, 'Tell the office', { trigger: { kind: 'added' } });
  await tellOffice(s, store, 'Tell nobody', { trigger: { kind: 'added' }, enabled: false });
  await tellOffice(s, store, 'Tell of a change', { trigger: { kind: 'changed', fieldIds: [] } });
  const inputs = Array.from({ length: 1200 }, (_, i) => load(i + 1));
  const nudged = vi.spyOn(s.h.outbox, 'onQueued');

  const undone = await store.bulkAdd(s.ctx, s.loads);
  await expect(withTransaction(s.h.pool, async (client) => {
    for (let at = 0; at < inputs.length; at += BULK_BATCH) await undone.add(client, inputs.slice(at, at + BULK_BATCH));
    // Inside the transaction the runs are there with their records.
    expect((await client.query<{ n: number }>('select count(*)::int as n from core.automation_runs')).rows[0]!.n).toBe(1200);
    throw new Error('stop');
  })).rejects.toThrow('stop');
  expect([await count(), (await queuedRuns(s)).length]).toEqual([0, 0]);

  const ids: string[] = [];
  const bulk = await store.bulkAdd(s.ctx, s.loads);
  const sent = await withTransaction(s.h.pool, (client) => statements(client, async () => {
    for (let at = 0; at < inputs.length; at += BULK_BATCH) ids.push(...await bulk.add(client, inputs.slice(at, at + BULK_BATCH)));
  }));
  // Each insert of 500 records, then the one statement that queues their runs: no condition, so nothing is judged.
  expect(sent.map((sql) => sql.trim().split(/\s+/).slice(0, 2).join(' '))).toEqual(Array(3).fill(['insert into', 'with live']).flat());
  // The worker is told once the owner of the transaction says it committed, and not before.
  expect(nudged).not.toHaveBeenCalled();
  bulk.committed();
  expect(nudged).toHaveBeenCalledTimes(1);
  const runs = await queuedRuns(s);
  expect(runs.map((r) => r.record_id)).toEqual(ids);
  expect(runs.every((r) => r.automation_id === on.id && r.event === 'added' && r.judged && r.depth === 1 && r.status === 'queued')).toBe(true);
  expect(await count()).toBe(1200);
});

test('a batch queues what create queues for each of its records: an automation with conditions runs for those that meet them, judged by one statement a batch, and one that comes to meet its conditions likewise', async () => {
  const { s, load } = await setup();
  const store = new RecordStore(s.h.pool, authorize, { watch: s.h.outbox });
  const heavy = await tellOffice(s, store, 'Heavy loads', { trigger: { kind: 'added' },
    filter: { match: 'all', conditions: [{ fieldId: s.f.net, op: 'gt', value: '51000' }] } });
  const eleven = await tellOffice(s, store, 'Tickets from T-11', { trigger: { kind: 'reaches' },
    filter: { match: 'all', conditions: [{ fieldId: s.f.ticket, op: 'startsWith', value: 'T-11' }] } });
  const inputs = Array.from({ length: 1200 }, (_, i) => load(i + 1));
  const ids: string[] = [];
  const bulk = await store.bulkAdd(s.ctx, s.loads);
  const sent = await withTransaction(s.h.pool, (client) => statements(client, async () => {
    for (let at = 0; at < inputs.length; at += BULK_BATCH) ids.push(...await bulk.add(client, inputs.slice(at, at + BULK_BATCH)));
  }));
  // Each insert, then the statement that judges the batch's records, then the one that queues their runs.
  expect(sent.map((sql) => sql.trim().split(/\s+/)[0])).toEqual(Array(3).fill(['insert', 'select', 'with']).flat());
  bulk.committed();
  // Net is gross less 30,000: over 51,000 from the 1,000th load on. Tickets T-11, T-110 to T-119 and T-1100 to T-1199.
  const runs = await queuedRuns(s);
  const of = (id: string) => runs.filter((r) => r.automation_id === id).map((r) => r.record_id);
  expect(of(heavy.id)).toEqual(ids.slice(999));
  const tickets = (n: number) => /^11/.test(String(n));
  expect(of(eleven.id)).toEqual(ids.filter((_, i) => tickets(i + 1)));
  expect(of(eleven.id)).toHaveLength(111);
  // For each record, its runs in the app's order of automations, as create queues them.
  expect(runs.filter((r) => r.record_id === ids[1100]).map((r) => r.automation_id)).toEqual([heavy.id, eleven.id]);
  expect(runs.every((r) => r.judged && r.depth === 1 && r.status === 'queued')).toBe(true);

  // One record added by create beside them queues the same as one of the batch that is like it.
  const one = await store.create(s.ctx, s.loads, load(1150));
  expect((await queuedRuns(s)).filter((r) => r.record_id === one.id).map((r) => [r.automation_id, r.event])).toEqual([[heavy.id, 'added'], [eleven.id, 'reaches']]);
});

test('a batch of long values that is written in pieces of 8 MB queues the runs of every record of every piece, once, after the last piece, and none when it is rolled back', async () => {
  const { s, load, count } = await setup();
  const store = new RecordStore(s.h.pool, authorize, { watch: s.h.outbox });
  const all = await tellOffice(s, store, 'Tell the office', { trigger: { kind: 'added' } });
  const heavy = await tellOffice(s, store, 'Heavy loads', { trigger: { kind: 'added' },
    filter: { match: 'all', conditions: [{ fieldId: s.f.net, op: 'gt', value: '50250.5' }] } });
  // 500 records of 40 KB: three pieces, cut after the 209th and the 418th record.
  const long = (n: number) => load(n, { [s.f.ticket]: `${n}`.padEnd(10_000, 'é'), [s.f.notes]: 'é'.repeat(10_000) });
  const inputs = Array.from({ length: BULK_BATCH }, (_, i) => long(i + 1));

  const undone = await store.bulkAdd(s.ctx, s.loads);
  await expect(withTransaction(s.h.pool, async (client) => {
    await undone.add(client, inputs);
    expect((await client.query<{ n: number }>('select count(*)::int as n from core.automation_runs')).rows[0]!.n).toBe(BULK_BATCH + 250);
    throw new Error('stop');
  })).rejects.toThrow('stop');
  expect([await count(), (await queuedRuns(s)).length]).toEqual([0, 0]);

  const bulk = await store.bulkAdd(s.ctx, s.loads);
  let ids: string[] = [];
  const bound: number[] = [];
  const sent = await withTransaction(s.h.pool, (client) => statements(client, async () => { ids = await bulk.add(client, inputs); }, bound));
  // The three pieces, then one statement that judges every record of the batch and one that queues their runs.
  expect(sent.map((sql) => sql.trim().split(/\s+/)[0])).toEqual(['insert', 'insert', 'insert', 'select', 'with']);
  expect(bound.every((n) => n <= BULK_BYTES)).toBe(true);
  bulk.committed();
  const runs = await queuedRuns(s);
  // Net is gross less 30,000: over 50,250.5 from the 251st load on, on either side of the cut after the 418th.
  expect(runs.filter((r) => r.automation_id === all.id).map((r) => r.record_id)).toEqual(ids);
  expect(runs.filter((r) => r.automation_id === heavy.id).map((r) => r.record_id)).toEqual(ids.slice(250));
  expect(runs.filter((r) => r.record_id === ids[418]).map((r) => r.automation_id)).toEqual([all.id, heavy.id]);
  expect(runs.every((r) => r.event === 'added' && r.judged && r.depth === 1 && r.status === 'queued')).toBe(true);
  expect([ids.length, new Set(ids).size, await count()]).toEqual([BULK_BATCH, BULK_BATCH, BULK_BATCH]);
});

test('records are added past the automations only to a table made in the same transaction and with no automation yet: never on the pool, never to another table', async () => {
  const { s, count } = await setup();
  const store = new RecordStore(s.h.pool, authorize, { watch: s.h.outbox });
  await expect(store.bulkAddToTableMadeHere(s.h.pool as never, s.ctx, s.loads)).rejects.toThrow('only inside the transaction that made it');
  // A table made before the transaction is refused, whatever it has.
  await expect(withTransaction(s.h.pool, (c) => store.bulkAddToTableMadeHere(c, s.ctx, s.loads)))
    .rejects.toThrow('only to a table made in this transaction, before it has any automation');
  // Made in it, the table takes its records, and they set nothing off; once the table has an automation it is refused.
  await withTransaction(s.h.pool, async (c) => {
    const made = await createTable(c, s.ctx, 'Deliveries');
    const ticket = (await addField(c, s.ctx, made.id, { name: 'Ticket', type: 'text' })).id;
    const table = (await getTable(c, made.id))!;
    expect(await (await store.bulkAddToTableMadeHere(c, s.ctx, table)).add(c, [{ [ticket]: 'D-1' }])).toHaveLength(1);
    await createAutomation(c, store, s.ctx, made.id, { name: 'Tell the office', enabled: true, trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
      actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'Delivery', body: 'Added.' }] });
    await expect(store.bulkAddToTableMadeHere(c, s.ctx, table)).rejects.toThrow('before it has any automation');
  });
  expect([await count(), (await queuedRuns(s)).length]).toEqual([0, 0]);
});
