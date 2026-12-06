import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { AttachmentValue } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { RecordStore, type StoreLog } from '../src/records/store.js';
import { addField, deleteField, updateField } from '../src/schema/service.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { fileIds, pdf, queuedIds, storedFile, type StoredOptions } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { byTable, hide } from './shop.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;
const UNAVAILABLE = 'That file is no longer available. Add it again.';
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const files = (value: unknown) => value as AttachmentValue[];
const names = (value: unknown) => files(value).map((f) => f.name);

/** Hauling with two attachment fields on Loads, Scale ticket and Photos. */
async function setup() {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const base = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id };
  /** A file this person uploaded to a field of Loads and has not attached yet; its id. */
  const pending = (fieldId: string, name = 'ticket.jpg', extra: Partial<StoredOptions> = {}) =>
    storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId, uploadedBy: s.ctx.userId, name, ...extra });
  return { s, ticket, photos, base, pending };
}

test('a new record attaches the pending files it lists, in the order listed, and every read gives them back', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const a = await pending(photos, 'a.jpg');
  const b = await pending(photos, 'b.jpg');
  const c = await pending(photos, 'c.pdf', { bytes: pdf(3000), contentType: 'application/pdf' });
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [c, a, b] });
  expect(made.version).toBe(1);
  expect(made.values[photos]).toEqual([
    { id: c, name: 'c.pdf', size: 3000, contentType: 'application/pdf', hasThumb: false },
    { id: a, name: 'a.jpg', size: 2048, contentType: 'image/jpeg', hasThumb: false },
    { id: b, name: 'b.jpg', size: 2048, contentType: 'image/jpeg', hasThumb: false }]);
  expect(made.values[ticket]).toEqual([]);
  const plain = await s.store.create(s.ctx, s.loads, base);
  expect([plain.values[photos], plain.values[ticket]]).toEqual([[], []]);
  expect((await s.store.get(s.ctx, s.loads, made.id)).values[photos]).toEqual(made.values[photos]);
  expect((await s.store.list(s.ctx, s.loads, {})).items.map((r) => names(r.values[photos]))).toEqual([['c.pdf', 'a.jpg', 'b.jpg'], []]);
  expect((await s.store.getMany(s.ctx, s.loads, [plain.id, made.id])).map((r) => names(r.values[photos]))).toEqual([['c.pdf', 'a.jpg', 'b.jpg'], []]);
  const attached = await s.h.pool.query('select count(*)::int as n from core.files where record_id = $1::bigint and attached_at is not null', [made.id]);
  expect(attached.rows[0].n).toBe(3);
});

test('a change keeps the files still listed, attaches the new ones after them, removes the rest, and counts as a change', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const a = await pending(photos, 'a.jpg');
  const b = await pending(photos, 'b.jpg');
  const t1 = await pending(ticket, 'ticket.jpg');
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [a, b], [ticket]: [t1] });
  const c = await pending(photos, 'c.jpg');
  const changed = await s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [c, b] });
  expect([changed.version, names(changed.values[photos]), names(changed.values[ticket])]).toEqual([2, ['b.jpg', 'c.jpg'], ['ticket.jpg']]);
  expect(await queuedIds(s.h)).toEqual([a]);
  expect(await fileIds(s.h)).toEqual([b, c, t1].sort());
  // The same list again changes no file and is still a change of the record.
  const same = await s.store.update(s.ctx, s.loads, made.id, 2, { [photos]: [b, c] });
  expect([same.version, names(same.values[photos])]).toEqual([3, ['b.jpg', 'c.jpg']]);
  // A change that does not mention the field leaves its files alone; an empty list, or null, removes them all.
  expect(names((await s.store.update(s.ctx, s.loads, made.id, 3, { [s.f.notes]: 'Wet' })).values[photos])).toEqual(['b.jpg', 'c.jpg']);
  const cleared = await s.store.update(s.ctx, s.loads, made.id, 4, { [photos]: [], [ticket]: null });
  expect([cleared.version, cleared.values[photos], cleared.values[ticket]]).toEqual([5, [], []]);
  expect(await fileIds(s.h)).toEqual([]);
});

test('a required attachment field needs at least one file, on a new record and when it is changed', async () => {
  const { s, ticket, base, pending } = await setup();
  await updateField(s.h.pool, s.ctx, ticket, { required: true });
  await s.reload();
  await refused(s.store.create(s.ctx, s.loads, base), { [ticket]: 'This field is required' });
  await refused(s.store.create(s.ctx, s.loads, { ...base, [ticket]: [] }), { [ticket]: 'This field is required' });
  const made = await s.store.create(s.ctx, s.loads, { ...base, [ticket]: [await pending(ticket)] });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [ticket]: [] }), { [ticket]: 'This field is required' });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [ticket]: null }), { [ticket]: 'This field is required' });
  expect((await s.store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Dry' })).values[ticket]).toHaveLength(1);
});

test('an id this person may not attach is refused the same way whatever it is, and the save changes nothing', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const good = await pending(photos, 'good.jpg');
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos, 'held.jpg')] });
  const held = files(made.values[photos])[0]!.id;
  const other = await buildHauling(async () => s.h);                 // another account in the same database
  const theirField = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const member = await s.h.invitedMember(s.cookie, 'driver@example.com');
  const inOtherField = await pending(ticket);
  const cases: Record<string, unknown> = {
    'an id that names nothing': '00000000-0000-4000-8000-000000000000',
    'text that is not an id': 'ticket.jpg',
    'a number': 7,
    'a file waiting in another field': inOtherField,
    "another person's pending file": await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: member.userId }),
    'a file of another record': held,
    "another account's pending file": await storedFile(s.h,
      { accountId: other.ctx.accountId, tableId: other.loads.id, fieldId: theirField, uploadedBy: other.ctx.userId }),
  };
  const before = (await s.h.pool.query('select id, record_id from core.files order by id')).rows;
  for (const [what, id] of Object.entries(cases)) {
    await expect(s.store.create(s.ctx, s.loads, { ...base, [photos]: [good, id] }), what)
      .rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [photos]: UNAVAILABLE } });
  }
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [held, good, inOtherField] }), { [photos]: UNAVAILABLE });
  expect((await s.h.pool.query('select id, record_id from core.files order by id')).rows).toEqual(before);
  expect((await s.store.list(s.ctx, s.loads, {})).items.map((r) => [r.id, r.version])).toEqual([[made.id, 1]]);
  await refused(s.store.create(s.ctx, s.loads, { ...base, [photos]: 'file-1' }), { [photos]: 'Give the files as a list' });
  await refused(s.store.create(s.ctx, s.loads, { ...base, [photos]: Array.from({ length: 21 }, () => randomUUID()) }),
    { [photos]: 'A field can hold up to 20 files' });
});

test('a change of files is under the version check like any other, and a refused one leaves its file waiting', async () => {
  const { s, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads, base);
  await s.store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Wet' });
  const file = await pending(photos);
  await expect(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [file] }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
  expect((await s.h.pool.query('select record_id from core.files where id = $1', [file])).rows).toEqual([{ record_id: null }]);
  expect(names((await s.store.update(s.ctx, s.loads, made.id, 2, { [photos]: [file] })).values[photos])).toEqual(['ticket.jpg']);
});

test(`two saves of one record's files racing ${ROUNDS} times: one wins and the other is told to reload`, async () => {
  const { s, photos, base, pending } = await setup();
  for (let i = 0; i < ROUNDS; i++) {
    const made = await s.store.create(s.ctx, s.loads, base);
    const mine = await pending(photos, 'mine.jpg');
    const yours = await pending(photos, 'yours.jpg');
    const results = await Promise.allSettled([
      s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [mine] }),
      s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [yours] }),
    ]);
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(lost.map((r) => (r.reason as { code?: string }).code)).toEqual(['conflict']);
    const won = results[0].status === 'fulfilled' ? mine : yours;
    const now = await s.store.get(s.ctx, s.loads, made.id);
    expect([now.version, files(now.values[photos]).map((f) => f.id)]).toEqual([2, [won]]);
    const waiting = (await s.h.pool.query('select id from core.files where record_id is null')).rows.map((r) => r.id);
    expect(waiting).toEqual([won === mine ? yours : mine]);
    await s.store.delete(s.ctx, s.loads, made.id);
    await s.h.pool.query('delete from core.files');
  }
});

test('deleting a record removes its files; a delete that is refused keeps them', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads,
    { ...base, [photos]: [await pending(photos), await pending(photos)], [ticket]: [await pending(ticket)] });
  const other = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)] });
  const mine = (await s.h.pool.query('select id from core.files where record_id = $1::bigint order by id', [made.id])).rows.map((r) => r.id);
  await s.store.delete(s.ctx, s.loads, made.id);
  expect(await queuedIds(s.h)).toEqual(mine);
  expect(await fileIds(s.h)).toEqual([files(other.values[photos])[0]!.id]);
  // A farm unit that a load links to cannot be deleted, and keeps its files.
  const unitPhotos = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const kept = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.units.id, fieldId: unitPhotos, uploadedBy: s.ctx.userId });
  await s.store.update(s.ctx, s.units, s.r.north.id, 1, { [unitPhotos]: [kept] });
  await expect(s.store.delete(s.ctx, s.units, s.r.north.id)).rejects.toMatchObject({ code: 'conflict' });
  expect(await fileIds(s.h)).toContain(kept);
});

test('a record deleted while a file waits for it: the save is not found and the file stays pending', async () => {
  const { s, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads, base);
  const file = await pending(photos);
  await s.store.delete(s.ctx, s.loads, made.id);
  await expect(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [file] })).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  expect((await s.h.pool.query('select id, record_id from core.files')).rows).toEqual([{ id: file, record_id: null }]);
});

test('a page of records reads all its files with one statement', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  for (let i = 0; i < 6; i++) {
    await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos), await pending(photos)], [ticket]: [await pending(ticket)] });
  }
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    const page = await s.store.list(s.ctx, s.loads, { limit: 5 });
    expect(page.items.map((r) => [files(r.values[photos]).length, files(r.values[ticket]).length])).toEqual(Array(5).fill([2, 1]));
    expect(query.mock.calls.filter(([sql]) => String(sql).includes('core.files'))).toHaveLength(1);
  } finally {
    query.mockRestore();
  }
});

test('an attachment field cannot be sorted by, and one a person may not see is neither read nor written', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)] });
  await expect(s.store.list(s.ctx, s.loads, { sort: photos })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  const blind = new RecordStore(s.h.pool, byTable({ [s.loads.id]: hide([photos]) }));
  const seen = (await blind.list(s.ctx, s.loads, {})).items[0]!;
  expect([photos in seen.values, seen.values[ticket]]).toEqual([false, []]);
  await refused(blind.update(s.ctx, s.loads, seen.id, 1, { [photos]: [] }), { [photos]: 'Unknown field' });
});

// ---- Beyond the brief: the other ways to cheat, statement counts, cut-off statements, races and who may read a file.

const CUT_OFF = { code: '57014', message: 'canceling statement due to statement timeout' };
const TOO_SLOW = 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.';
const cutOff = () => Object.assign(new Error(CUT_OFF.message), { code: CUT_OFF.code });
const loggedStore = (s: { h: { pool: pg.Pool } }) => {
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (details, message) => void lines.push([details, message]) };
  return { store: new RecordStore(s.h.pool, authorize, { log }), lines };
};
const sqlOf = (args: unknown[]) => (typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown } | undefined)?.text));

/** Makes every statement on any connection whose text matches `pattern` fail as a cut-off one; restored by the caller. */
function cutOffClientStatements(pattern: RegExp) {
  const original = pg.Client.prototype.query;
  return vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    if (pattern.test(sqlOf(args))) {
      const callback = args.find((a) => typeof a === 'function') as ((err: Error) => void) | undefined;
      if (callback) {
        process.nextTick(callback, cutOff());
        return undefined;
      }
      return Promise.reject(cutOff());
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
}

test('a file pending for another table, a file of this record in another field, and a file listed twice', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const unitPhotos = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const ofUnits = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.units.id, fieldId: unitPhotos, uploadedBy: s.ctx.userId });
  const t1 = await pending(ticket);
  const made = await s.store.create(s.ctx, s.loads, { ...base, [ticket]: [t1] });
  const before = (await s.h.pool.query('select id, record_id, attached_at from core.files order by id')).rows;
  await refused(s.store.create(s.ctx, s.loads, { ...base, [photos]: [ofUnits] }), { [photos]: UNAVAILABLE });
  await refused(s.store.create(s.ctx, s.loads, { ...base, [unitPhotos]: [ofUnits] }), { [unitPhotos]: 'Unknown field' });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [t1] }), { [photos]: UNAVAILABLE });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [t1], [ticket]: [t1] }), { [photos]: UNAVAILABLE });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [t1], [ticket]: [] }), { [photos]: UNAVAILABLE });
  expect((await s.h.pool.query('select id, record_id, attached_at from core.files order by id')).rows).toEqual(before);
  expect((await s.store.get(s.ctx, s.loads, made.id)).version).toBe(1);
  const twice = await pending(photos);
  const again = await s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [twice, twice.toUpperCase(), twice] });
  expect([again.version, files(again.values[photos]).map((f) => f.id), files(again.values[ticket]).map((f) => f.id)]).toEqual([2, [twice], [t1]]);
});

test('a refused file rolls back the values saved with it, and its other files stay waiting for the next try', async () => {
  const { s, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads, { ...base, [s.f.notes]: 'Dry' });
  const good = await pending(photos);
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Wet', [photos]: [good, randomUUID()] }), { [photos]: UNAVAILABLE });
  const now = await s.store.get(s.ctx, s.loads, made.id);
  expect([now.version, now.values[s.f.notes], now.values[photos]]).toEqual([1, 'Dry', []]);
  await refused(s.store.create(s.ctx, s.loads, { ...base, [s.f.notes]: 'New', [photos]: [good, randomUUID()] }), { [photos]: UNAVAILABLE });
  expect((await s.store.list(s.ctx, s.loads, {})).items.map((r) => r.id)).toEqual([made.id]);
  expect((await s.h.pool.query('select record_id from core.files where id = $1', [good])).rows).toEqual([{ record_id: null }]);
  const fixed = await s.store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Wet', [photos]: [good] });
  expect([fixed.version, fixed.values[s.f.notes], files(fixed.values[photos]).map((f) => f.id)]).toEqual([2, 'Wet', [good]]);
});

test('reads of a table with no attachment field, and reads for labels, run no files statement; a hidden field is not asked for', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)], [ticket]: [await pending(ticket)] });
  const blind = new RecordStore(s.h.pool, byTable({ [s.loads.id]: hide([photos]) }));
  const query = vi.spyOn(s.h.pool, 'query');
  const filesStatements = () => query.mock.calls.filter(([sql]) => String(sql).includes('core.files'));
  try {
    await s.store.list(s.ctx, s.trucks, {});
    await s.store.get(s.ctx, s.trucks, s.r.truck1.id);
    await s.store.getMany(s.ctx, s.trucks, [s.r.truck1.id, s.r.truck2.id]);
    await s.store.getMany(s.ctx, s.loads, [made.id], { files: false });
    await s.store.list(s.ctx, s.loads, { search: 'no such record' });
    expect(filesStatements()).toHaveLength(0);
    const got = await blind.get(s.ctx, s.loads, made.id);
    expect([photos in got.values, files(got.values[ticket]).length]).toEqual([false, 1]);
    const [statement] = filesStatements();
    expect(filesStatements()).toHaveLength(1);
    expect(statement![1]).toEqual([s.ctx.accountId, s.loads.id, [ticket], [made.id]]);
  } finally {
    query.mockRestore();
  }
});

test('a record delete is one statement on a table with no attachment field, and one transaction with its files on a table with one', async () => {
  const { s, photos, base, pending } = await setup();
  const load = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)] });
  const truck = await s.store.create(s.ctx, s.trucks, { [s.f.truckName]: 'Truck 3' });
  const sent = vi.spyOn(pg.Client.prototype, 'query');
  const statements = () => sent.mock.calls.map((args) => sqlOf(args))
    .filter((sql) => /^(begin|commit|rollback|delete)\b/.test(sql))
    .map((sql) => (sql.startsWith('delete from core.files') ? 'delete files' : sql.split(' ')[0]));
  try {
    await s.store.delete(s.ctx, s.trucks, truck.id);
    expect(statements()).toEqual(['delete']);
    sent.mockClear();
    await s.store.delete(s.ctx, s.loads, load.id);
    expect(statements()).toEqual(['begin', 'delete', 'delete files', 'commit']);
  } finally {
    sent.mockRestore();
  }
  expect(await fileIds(s.h)).toEqual([]);
});

test('a files read cut off at the time limit answers busy and is logged', async () => {
  const { s, photos, base, pending } = await setup();
  const { store, lines } = loggedStore(s);
  const made = await store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)] });
  const pool = s.h.pool;
  const query = pool.query;
  pool.query = function (this: typeof pool, ...args: unknown[]) {
    if (/from core\.files/.test(sqlOf(args))) return Promise.reject(cutOff());
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query;
  try {
    for (const read of [() => store.list(s.ctx, s.loads, {}), () => store.get(s.ctx, s.loads, made.id), () => store.getMany(s.ctx, s.loads, [made.id])]) {
      await expect(read()).rejects.toMatchObject({ code: 'busy', message: TOO_SLOW });
    }
  } finally {
    pool.query = query;
  }
  expect(lines).toEqual(Array(3).fill([{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'record store answered busy']));
  expect(files((await store.get(s.ctx, s.loads, made.id)).values[photos])).toHaveLength(1);
});

test('an attach, a removal or a delete cut off at the time limit answers busy, is logged and changes nothing', async () => {
  const { s, photos, base, pending } = await setup();
  const { store, lines } = loggedStore(s);
  const held = await pending(photos, 'held.jpg');
  const made = await store.create(s.ctx, s.loads, { ...base, [photos]: [held] });
  const file = await pending(photos);
  const before = (await s.h.pool.query('select id, record_id, attached_at from core.files order by id')).rows;
  const cases: [RegExp, () => Promise<unknown>][] = [
    [/^update core\.files/, () => store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Wet', [photos]: [held, file] })],
    [/^update core\.files/, () => store.create(s.ctx, s.loads, { ...base, [photos]: [file] })],
    [/^delete from core\.files/, () => store.update(s.ctx, s.loads, made.id, 1, { [photos]: [file] })],
    [/^delete from core\.files/, () => store.delete(s.ctx, s.loads, made.id)],
  ];
  for (const [pattern, run] of cases) {
    const spy = cutOffClientStatements(pattern);
    try {
      await expect(run()).rejects.toMatchObject({ code: 'busy', message: TOO_SLOW });
    } finally {
      spy.mockRestore();
    }
  }
  expect(lines).toEqual(Array(4).fill([{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'record store answered busy']));
  expect((await s.h.pool.query('select id, record_id, attached_at from core.files order by id')).rows).toEqual(before);
  const now = await store.get(s.ctx, s.loads, made.id);
  expect([now.version, now.values[s.f.notes], files(now.values[photos]).map((f) => f.id)]).toEqual([1, null, [held]]);
  expect((await store.list(s.ctx, s.loads, {})).items).toHaveLength(1);
});

test(`a save attaching a file while its field is deleted, ${ROUNDS} times: a whole save or a plain refusal, never a file on a gone field`, async () => {
  const s = await buildHauling(makeHarness);
  const base = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id };
  const outcomes = new Set<string>();
  for (let i = 0; i < ROUNDS; i++) {
    const field = (await addField(s.h.pool, s.ctx, s.loads.id, { name: `Photos ${i}`, type: 'attachment' })).id;
    await s.reload();
    const loads = s.loads;
    const made = await s.store.create(s.ctx, loads, base);
    const file = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: loads.id, fieldId: field, uploadedBy: s.ctx.userId });
    const [saved, deleted] = await Promise.allSettled([
      s.store.update(s.ctx, loads, made.id, 1, { [s.f.notes]: `Round ${i}`, [field]: [file] }),
      deleteField(s.h.pool, s.ctx, field),
    ]);
    if (saved.status === 'rejected') {
      expect(saved.reason).toMatchObject({ code: expect.stringMatching(/^(invalid|busy)$/) });
      if ((saved.reason as { code: string }).code === 'invalid') expect(saved.reason).toMatchObject({ fields: { [field]: UNAVAILABLE } });
    } else {
      expect(files(saved.value.values[field]).map((f) => f.id)).toEqual([file]);
    }
    if (deleted.status === 'rejected') expect(deleted.reason).toMatchObject({ code: 'busy' });
    outcomes.add(`${saved.status}/${deleted.status}`);
    const left = (await s.h.pool.query('select record_id::text as record_id from core.files where id = $1', [file])).rows;
    const fieldThere = (await s.h.pool.query('select 1 from core.fields where id = $1', [field])).rowCount === 1;
    if (!fieldThere) expect(left).toEqual([]);
    else expect(left).toEqual([{ record_id: saved.status === 'fulfilled' ? made.id : null }]);
    const now = await s.store.get(s.ctx, (await s.reload(), s.loads), made.id);
    expect([now.version, now.values[s.f.notes]]).toEqual(saved.status === 'fulfilled' ? [2, `Round ${i}`] : [1, null]);
    if (fieldThere) await deleteField(s.h.pool, s.ctx, field);
    await s.store.delete(s.ctx, s.loads, made.id);
  }
  expect([...outcomes].every((o) => o !== 'rejected/rejected')).toBe(true);
});

test('a file may be read by whoever may see its field and its record, or by its uploader while it waits; anything else is not found', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const waiting = await pending(photos, 'waiting.jpg');
  const onRecord = await pending(ticket, 'scale.pdf', { bytes: pdf(3000), contentType: 'application/pdf' });
  const made = await s.store.create(s.ctx, s.loads, { ...base, [s.f.ticket]: 'T-1', [ticket]: [onRecord] });
  const otherFile = await pending(ticket, 'other.jpg');
  const otherRecord = await s.store.create(s.ctx, s.loads, { ...base, [s.f.ticket]: 'T-2', [ticket]: [otherFile] });
  const member = await s.h.invitedMember(s.cookie, 'driver@example.com');
  const asMember = { ...s.ctx, userId: member.userId };
  const theirsWaiting = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: member.userId });
  const unitPhotos = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const ofUnits = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.units.id, fieldId: unitPhotos, uploadedBy: s.ctx.userId, recordId: s.r.north.id });
  const onGoneRecord = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: ticket, uploadedBy: s.ctx.userId, recordId: '999999' });
  const other = await buildHauling(async () => s.h);
  const theirField = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const theirs = await storedFile(s.h, { accountId: other.ctx.accountId, tableId: other.loads.id, fieldId: theirField, uploadedBy: other.ctx.userId });

  expect(await s.store.readableFile(s.ctx, s.loads, waiting)).toEqual({
    id: waiting, fieldId: photos, recordId: null, uploadedBy: s.ctx.userId, name: 'waiting.jpg', contentType: 'image/jpeg', size: 2048,
    sha256: expect.stringMatching(/^[0-9a-f]{64}$/), hasThumb: false });
  expect(await s.store.readableFile(asMember, s.loads, onRecord)).toMatchObject(
    { id: onRecord, fieldId: ticket, recordId: made.id, name: 'scale.pdf', contentType: 'application/pdf', size: 3000 });
  expect(await s.store.readableFile(asMember, s.loads, theirsWaiting.toUpperCase())).toMatchObject({ id: theirsWaiting });
  expect(await s.store.readableFile(s.ctx, s.units, ofUnits)).toMatchObject({ id: ofUnits, recordId: s.r.north.id });

  const filtered = new RecordStore(s.h.pool, byTable({
    [s.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(s.f.ticket))} <> ?`, params: ['T-1'] } } }));
  expect(await filtered.readableFile(s.ctx, s.loads, otherFile)).toMatchObject({ id: otherFile, recordId: otherRecord.id });
  const blind = new RecordStore(s.h.pool, byTable({ [s.loads.id]: hide([ticket]) }));
  expect(await blind.readableFile(s.ctx, s.loads, waiting)).toMatchObject({ id: waiting });

  const cases: Record<string, () => Promise<unknown>> = {
    "another person's waiting file": () => s.store.readableFile(s.ctx, s.loads, theirsWaiting),
    'my waiting file, read by another person': () => s.store.readableFile(asMember, s.loads, waiting),
    "another account's file": () => s.store.readableFile(s.ctx, s.loads, theirs),
    'a file of another table': () => s.store.readableFile(s.ctx, s.loads, ofUnits),
    'a file asked for through a table with none': () => s.store.readableFile(s.ctx, s.trucks, onRecord),
    'a file in a field hidden from the reader': () => blind.readableFile(s.ctx, s.loads, onRecord),
    'a file on a record the reader may not see': () => filtered.readableFile(s.ctx, s.loads, onRecord),
    'a file on a record that is gone': () => s.store.readableFile(s.ctx, s.loads, onGoneRecord),
    'an id that names nothing': () => s.store.readableFile(s.ctx, s.loads, randomUUID()),
    'an id that is not one': () => s.store.readableFile(s.ctx, s.loads, 'scale.pdf'),
  };
  for (const [what, read] of Object.entries(cases)) {
    await expect(read(), what).rejects.toEqual(expect.objectContaining({ code: 'not_found', message: 'Not found' }));
  }
  await s.store.delete(s.ctx, s.loads, made.id);
  await expect(s.store.readableFile(s.ctx, s.loads, onRecord)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
});

test('reading a file whose lookup is cut off answers busy and is logged', async () => {
  const { s, photos, pending } = await setup();
  const { store, lines } = loggedStore(s);
  const file = await pending(photos);
  const spy = vi.spyOn(s.h.pool, 'query').mockRejectedValueOnce(cutOff());
  try {
    await expect(store.readableFile(s.ctx, s.loads, file)).rejects.toMatchObject({ code: 'busy', message: TOO_SLOW });
  } finally {
    spy.mockRestore();
  }
  expect(lines).toEqual([[{ pgCode: '57014', pgMessage: CUT_OFF.message }, 'record store answered busy']]);
});
