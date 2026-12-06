import type { Authorize } from '../src/access/authorize.js';
import { deleteApp } from '../src/apps/service.js';
import { fileCounts } from '../src/files/meta.js';
import { addField, createTable, deleteField, deleteTable, getTable, setLabelField, updateField } from '../src/schema/service.js';
import { schemaName, tableName } from '../src/tenant/names.js';
import { fileIds, queuedIds, storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';

// The routes decide through `authorize`; a test may put rules of its own in its place for a while.
const rules = vi.hoisted(() => ({ current: null as Authorize | null }));
vi.mock('../src/access/authorize.js', async (original) => {
  const real = await original<typeof import('../src/access/authorize.js')>();
  const authorize: Authorize = (...args) => (rules.current ?? real.authorize)(...args);
  return { ...real, authorize };
});
afterEach(() => {
  rules.current = null;
});

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const attachment = async (s: Hauling, tableId: string, name: string) =>
  (await addField(s.h.pool, s.ctx, tableId, { name, type: 'attachment' })).id;
const file = (s: Hauling, tableId: string, fieldId: string, recordId?: string) =>
  storedFile(s.h, { accountId: s.ctx.accountId, tableId, fieldId, uploadedBy: s.ctx.userId, ...(recordId ? { recordId } : {}) });
async function columnsOf(s: Hauling, tableId: string): Promise<string[]> {
  const { rows } = await s.h.pool.query<{ column_name: string }>(
    'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
    [schemaName(s.ctx.accountId), tableName(tableId)]);
  return rows.map((r) => r.column_name);
}

test('an attachment field is added with no column and no settings, may be required, and is renamed like any field', async () => {
  const s = await buildHauling(makeHarness);
  const before = await columnsOf(s, s.loads.id);
  const made = await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment', required: true });
  expect(made).toMatchObject({ name: 'Scale ticket', type: 'attachment', required: true, options: null, config: null });
  expect(await columnsOf(s, s.loads.id)).toEqual(before);
  expect((await getTable(s.h.pool, s.loads.id))!.fields.at(-1)).toEqual(made);
  expect(await updateField(s.h.pool, s.ctx, made.id, { name: 'Ticket photo', required: false }))
    .toMatchObject({ id: made.id, name: 'Ticket photo', type: 'attachment', required: false });
  await refused(addField(s.h.pool, s.ctx, s.loads.id, { name: 'A', type: 'attachment', config: { targetTableId: s.units.id } }),
    { config: 'Only link, lookup, rollup and formula fields have settings' });
  await refused(addField(s.h.pool, s.ctx, s.loads.id, { name: 'B', type: 'attachment', options: ['x'] }), { options: 'Only choice fields have choices' });
});

test('an attachment field cannot name records, be looked up, be rolled up or be used in a formula', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  await refused(setLabelField(s.h.pool, s.ctx, s.loads.id, ticket), { labelFieldId: "An attachment field can't name records" });
  const deliveries = await createTable(s.h.pool, s.ctx, 'Deliveries');
  const load = (await addField(s.h.pool, s.ctx, deliveries.id, { name: 'Load', type: 'link', config: { targetTableId: s.loads.id } })).id;
  await refused(addField(s.h.pool, s.ctx, deliveries.id, { name: 'Ticket', type: 'lookup', config: { linkFieldId: load, targetFieldId: ticket } }),
    { targetFieldId: "An attachment field can't be shown by a lookup" });
  const rollup = (fn: string, targetFieldId: string | null) => addField(s.h.pool, s.ctx, s.units.id,
    { name: `Tickets ${fn}`, type: 'rollup', config: { childTableId: s.loads.id, linkFieldId: s.f.unit, fn, targetFieldId } });
  await refused(rollup('max', ticket), { targetFieldId: "An attachment field can't be totalled by a rollup" });
  await refused(rollup('sum', ticket), { targetFieldId: "An attachment field can't be totalled by a rollup" });
  await refused(addField(s.h.pool, s.ctx, s.loads.id, { name: 'Has ticket', type: 'formula', config: { expression: '[Scale ticket] & ""' } }),
    { expression: '"Scale ticket" holds files, so a formula can\'t use it (at character 1)' });
  // Counting a unit's loads uses no field of theirs, so the table's attachment field does not stand in its way.
  expect((await rollup('count', null)).type).toBe('rollup');
  expect((await getTable(s.h.pool, s.loads.id))!.labelFieldId).toBeNull();
});

test('a table\'s attached files are counted by field, for the people of its own account only', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  const photos = await attachment(s, s.loads.id, 'Photos');
  const unitPhotos = await attachment(s, s.units.id, 'Photos');
  await file(s, s.loads.id, ticket, '1');
  await file(s, s.loads.id, ticket, '2');
  await file(s, s.loads.id, photos, '1');
  await file(s, s.loads.id, photos);                  // pending: not counted
  await file(s, s.units.id, unitPhotos, '1');         // another table
  expect(await fileCounts(s.h.pool, s.ctx.accountId, s.loads.id)).toEqual({ total: 3, byField: { [ticket]: 2, [photos]: 1 } });
  const get = (cookie: string, tableId: string) => s.h.app.inject({ method: 'GET', url: `/api/tables/${tableId}/files/count`, headers: { cookie } });
  expect((await get(s.cookie, s.loads.id)).json()).toEqual({ total: 3, byField: { [ticket]: 2, [photos]: 1 } });
  expect((await get(s.cookie, s.trucks.id)).json()).toEqual({ total: 0, byField: {} });
  const stranger = (await s.h.signUpVerified()).cookie;
  const theirs = await get(stranger, s.loads.id);
  const missing = await get(s.cookie, '00000000-0000-4000-8000-000000000000');
  expect([theirs.statusCode, theirs.json()]).toEqual([404, { error: { code: 'not_found', message: 'Not found' } }]);
  expect([missing.statusCode, missing.json()]).toEqual([theirs.statusCode, theirs.json()]);
});

test('the count is told only to a person who may design the table, and is refused as a design change is', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  await file(s, s.loads.id, ticket, '1');
  const asked: [string, string | null][] = [];
  rules.current = async (_ctx, action, tableId) => {
    asked.push([action, tableId]);
    return { allowed: action === 'view', hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null };
  };
  const count = await s.h.app.inject({ method: 'GET', url: `/api/tables/${s.loads.id}/files/count`, headers: { cookie: s.cookie } });
  expect(asked).toEqual([['design', s.loads.id]]);
  const design = await s.h.app.inject({ method: 'DELETE', url: `/api/tables/${s.loads.id}`, headers: { cookie: s.cookie } });
  const viewing = await s.h.app.inject({ method: 'GET', url: `/api/tables/${s.loads.id}`, headers: { cookie: s.cookie } });
  rules.current = null;
  expect(viewing.statusCode).toBe(200);
  expect([count.statusCode, count.json()]).toEqual([403, { error: { code: 'forbidden', message: "You don't have access to this app" } }]);
  expect([count.statusCode, count.json()]).toEqual([design.statusCode, design.json()]);
  expect((await s.h.app.inject({ method: 'GET', url: `/api/tables/${s.loads.id}/files/count`, headers: { cookie: s.cookie } })).json())
    .toEqual({ total: 1, byField: { [ticket]: 1 } });
});

test('a count cut off at the time limit answers busy', async () => {
  const s = await buildHauling(makeHarness);
  const pool = s.h.pool;
  const query = pool.query;
  const counted: string[] = [];
  pool.query = function (this: typeof pool, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (/from core\.files/.test(text)) {
      counted.push(text);
      return Promise.reject(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));
    }
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query;
  try {
    const res = await s.h.app.inject({ method: 'GET', url: `/api/tables/${s.loads.id}/files/count`, headers: { cookie: s.cookie } });
    expect([res.statusCode, res.json().error.code]).toEqual([503, 'busy']);
    expect(counted).toHaveLength(1);
  } finally {
    pool.query = query;
  }
  expect((await s.h.app.inject({ method: 'GET', url: `/api/tables/${s.loads.id}/files/count`, headers: { cookie: s.cookie } })).json())
    .toEqual({ total: 0, byField: {} });
});

test('deleting an attachment field removes its files and queues their blobs, and leaves every other field\'s', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  const photos = await attachment(s, s.loads.id, 'Photos');
  const gone = [await file(s, s.loads.id, ticket, '1'), await file(s, s.loads.id, ticket)].sort();
  const kept = await file(s, s.loads.id, photos, '1');
  await deleteField(s.h.pool, s.ctx, ticket);
  expect(await fileIds(s.h)).toEqual([kept]);
  expect(await queuedIds(s.h)).toEqual(gone);
  expect((await getTable(s.h.pool, s.loads.id))!.fields.map((f) => f.name)).not.toContain('Scale ticket');
});

test('deleting a table, and deleting an app, queue the blobs of every file they held', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  const unitPhotos = await attachment(s, s.units.id, 'Photos');
  const ofLoads = [await file(s, s.loads.id, ticket, '1'), await file(s, s.loads.id, ticket)].sort();
  const ofUnits = await file(s, s.units.id, unitPhotos, '1');
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  expect(await fileIds(s.h)).toEqual([ofUnits]);
  expect(await queuedIds(s.h)).toEqual(ofLoads);
  await deleteApp(s.h.pool, s.ctx.appId);
  expect(await fileIds(s.h)).toEqual([]);
  expect(await queuedIds(s.h)).toEqual([...ofLoads, ofUnits].sort());
});

test('a table with an attachment field lists, adds, changes and deletes its records as before', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  await s.reload();
  const { store, ctx, loads, f } = s;
  const base = { [f.unit]: s.r.north.id, [f.truck]: s.r.truck1.id };
  const made = await store.create(ctx, loads, { ...base, [f.ticket]: 'T-1', [f.gross]: 30 });
  expect(made.values).toMatchObject({ [f.ticket]: 'T-1', [f.gross]: 30 });
  // A record holding no file reads the attachment field as an empty list.
  expect(made.values[ticket]).toEqual([]);
  const changed = await store.update(ctx, loads, made.id, made.version, { [f.ticket]: 'T-2' });
  expect([changed.version, changed.values[f.ticket]]).toEqual([2, 'T-2']);
  expect((await store.get(ctx, loads, made.id)).values[ticket]).toEqual([]);
  await store.create(ctx, loads, { ...base, [f.ticket]: 'T-3' });
  const page = await store.list(ctx, loads, { sort: f.ticket, dir: 'desc', search: 'T-' });
  expect(page.items.map((r) => r.values[f.ticket])).toEqual(['T-3', 'T-2']);
  expect((await store.getMany(ctx, loads, [made.id])).map((r) => r.id)).toEqual([made.id]);
  await expect(store.list(ctx, loads, { sort: ticket })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  // An empty list, or null, is a value it takes: no files. A change of files alone is a change of the record.
  expect((await store.create(ctx, loads, { ...base, [ticket]: [] })).values[ticket]).toEqual([]);
  const cleared = await store.update(ctx, loads, made.id, changed.version, { [ticket]: null });
  expect([cleared.version, cleared.values[ticket]]).toEqual([3, []]);
  const listed = await s.h.app.inject({ method: 'GET', url: `/api/tables/${loads.id}/records`, headers: { cookie: s.cookie } });
  expect([listed.statusCode, listed.json().items.length]).toEqual([200, 3]);
  await store.delete(ctx, loads, made.id);
  expect((await store.list(ctx, loads, {})).items.map((r) => r.values[f.ticket])).toEqual(['T-3', null]);
});
