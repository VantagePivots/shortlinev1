import type { TableDef } from '@tabulary/shared';
import { trackHarnesses } from './harness.js';
import type { Me } from '@tabulary/shared';
import { authorize, type AccessContext, type Action, type Authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import { RecordStore, storeError, type StoreLog } from '../src/records/store.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';

const makeHarness = trackHarnesses();

async function setup(wrap: (base: Authorize) => Authorize = (a) => a) {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } });
  const ctx: AccessContext = await resolveAppContext(h.pool, me, made.json().id as string);
  const created = await createTable(h.pool, ctx, 'Equipment');
  const name = (await addField(h.pool, ctx, created.id, { name: 'Name', type: 'text', required: true })).id;
  const year = (await addField(h.pool, ctx, created.id, { name: 'Year', type: 'number' })).id;
  const bought = (await addField(h.pool, ctx, created.id, { name: 'Bought', type: 'date' })).id;
  const running = (await addField(h.pool, ctx, created.id, { name: 'Running', type: 'checkbox' })).id;
  const status = (await addField(h.pool, ctx, created.id, { name: 'Status', type: 'choice', options: ['Active', 'Sold'] })).id;
  const table = (await getTable(h.pool, created.id))!;
  const store = new RecordStore(h.pool, wrap(authorize));
  return { h, ctx, table, store, name, year, bought, running, status };
}

const allowAll = (over: Partial<{ hidden: string[]; readOnly: string[]; filter: { sql: string; params: unknown[] } }> = {}): Authorize =>
  async () => ({
    allowed: true,
    hiddenFieldIds: new Set(over.hidden ?? []),
    readOnlyFieldIds: new Set(over.readOnly ?? []),
    recordFilter: over.filter ?? null,
  });

const deny: Authorize = async () => ({ allowed: false, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null });

async function pageAll(
  store: RecordStore, ctx: AccessContext, table: TableDef,
  opts: { limit: number; sort?: string; dir?: 'asc' | 'desc' },
) {
  const pages: string[][] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const page = await store.list(ctx, table, { ...opts, ...(cursor ? { cursor } : {}) });
    pages.push(page.items.map((r) => r.id));
    if (page.nextCursor === null) return pages;
    cursor = page.nextCursor;
  }
  throw new Error('paging did not end');
}

test('create then get round-trips every field type', async () => {
  const { ctx, table, store, name, year, bought, running, status } = await setup();
  const r = await store.create(ctx, table, { [name]: 'JD 8245R', [year]: 2019, [bought]: '2020-03-14', [running]: true, [status]: 'Active' });
  expect(r.version).toBe(1);
  expect((await store.get(ctx, table, r.id)).values).toEqual(
    { [name]: 'JD 8245R', [year]: 2019, [bought]: '2020-03-14', [running]: true, [status]: 'Active' });
});

test('a bad value stores nothing', async () => {
  const { ctx, table, store, name, year } = await setup();
  await expect(store.create(ctx, table, { [name]: 'x', [year]: 'abc' }))
    .rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [year]: 'Enter a number' } });
  expect((await store.list(ctx, table, {})).items).toHaveLength(0);
});

test('the second of two edits from the same version is a conflict', async () => {
  const { ctx, table, store, name, year } = await setup();
  const r = await store.create(ctx, table, { [name]: 'Swather' });
  const updated = await store.update(ctx, table, r.id, 1, { [year]: 2011 });
  expect(updated.version).toBe(2);
  await expect(store.update(ctx, table, r.id, 1, { [year]: 2012 })).rejects.toMatchObject({
    code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
  expect((await store.get(ctx, table, r.id)).values[year]).toBe(2011);
});

test('update of a missing record is not_found, and sets updated_by from the context', async () => {
  const { h, ctx, table, store, name, year } = await setup();
  await expect(store.update(ctx, table, '999', 1, { [year]: 1 })).rejects.toMatchObject({ code: 'not_found' });
  const r = await store.create(ctx, table, { [name]: 'Disc' });
  await store.update(ctx, table, r.id, 1, { [year]: 2000 });
  const { rows } = await h.pool.query(
    `select created_by, updated_by from ${qualified(ctx.accountId, table.id)} where id = $1`, [r.id]);
  expect(rows[0]).toEqual({ created_by: ctx.userId, updated_by: ctx.userId });
});

test('an update with no changes checks the version and returns the current record without bumping it', async () => {
  const { ctx, table, store, name } = await setup();
  const r = await store.create(ctx, table, { [name]: 'Plow' });
  const same = await store.update(ctx, table, r.id, 1, {});
  expect(same.version).toBe(1);
  expect(same.values[name]).toBe('Plow');
  await expect(store.update(ctx, table, r.id, 5, {})).rejects.toMatchObject({ code: 'conflict' });
  await expect(store.update(ctx, table, '999', 1, {})).rejects.toMatchObject({ code: 'not_found' });
});

test('a version that is not a positive integer is invalid', async () => {
  const { ctx, table, store, name } = await setup();
  const r = await store.create(ctx, table, { [name]: 'Plow' });
  for (const v of [0, -1, 1.5, Number.NaN, '1' as unknown as number, 2 ** 40]) {
    await expect(store.update(ctx, table, r.id, v, {})).rejects.toMatchObject({ code: 'invalid', message: 'Reload the record and try again' });
  }
});

test('120 records page as 50, 50, 20 with no repeats', async () => {
  const { ctx, table, store, name } = await setup();
  const seeded: string[] = [];
  for (let i = 0; i < 120; i++) seeded.push((await store.create(ctx, table, { [name]: `Item ${i}` })).id);
  const pages = await pageAll(store, ctx, table, { limit: 50 });
  expect(pages.map((p) => p.length)).toEqual([50, 50, 20]);
  const all = pages.flat();
  expect(new Set(all).size).toBe(120);
  expect(new Set(all)).toEqual(new Set(seeded));
  const first = await store.list(ctx, table, {});
  expect(first.items).toHaveLength(50);
  expect(first.nextCursor).not.toBeNull();
  const last = await store.list(ctx, table, { cursor: (await store.list(ctx, table, { limit: 100 })).nextCursor! });
  expect(last.items).toHaveLength(20);
  expect(last.nextCursor).toBeNull();
});

test('limit above 200 is capped at 200', async () => {
  const { h, ctx, table, store, name } = await setup();
  const t = qualified(ctx.accountId, table.id);
  await h.pool.query(
    `insert into ${t} (created_by, updated_by, ${quoteIdent(columnName(name))})
     select $1, $1, 'n' || g from generate_series(1, 210) g`, [ctx.userId]);
  const page = await store.list(ctx, table, { limit: 1000 });
  expect(page.items).toHaveLength(200);
  expect(page.nextCursor).not.toBeNull();
});

test('limit must be a positive whole number', async () => {
  const { ctx, table, store } = await setup();
  for (const limit of [0, -5, 2.5, Number.NaN, '10' as unknown as number]) {
    await expect(store.list(ctx, table, { limit })).rejects.toMatchObject({ code: 'invalid', message: 'Limit must be a positive whole number' });
  }
});

test('sorting by a field puts blanks last and stays stable across pages', async () => {
  const { ctx, table, store, name, year } = await setup();
  for (const [n, y] of [['a', 2015], ['b', null], ['c', 2010], ['d', null], ['e', 2020]] as const) {
    await store.create(ctx, table, y === null ? { [name]: n } : { [name]: n, [year]: y });
  }
  const years = async (dir: 'asc' | 'desc') =>
    (await store.list(ctx, table, { sort: year, dir })).items.map((r) => r.values[year]);
  expect(await years('asc')).toEqual([2010, 2015, 2020, null, null]);
  expect(await years('desc')).toEqual([2020, 2015, 2010, null, null]);
  const paged = (await pageAll(store, ctx, table, { limit: 2, sort: year })).flat();
  const whole = (await store.list(ctx, table, { sort: year })).items.map((r) => r.id);
  expect(paged).toEqual(whole);
});

for (const dir of ['asc', 'desc'] as const) {
  test(`paging ${dir} on a column with NULLs and duplicates returns every record exactly once`, async () => {
    const { ctx, table, store, name, year } = await setup();
    const years = [2, 2, null, 1, null, 3, 3, 2, null, 1, 3];
    for (const [i, y] of years.entries()) {
      await store.create(ctx, table, y === null ? { [name]: `r${i}` } : { [name]: `r${i}`, [year]: y });
    }
    const whole = (await store.list(ctx, table, { sort: year, dir, limit: 200 })).items;
    // blanks last, ties by id ascending, both directions
    const expected = [...whole].sort((a, b) => {
      const x = a.values[year] as number | null, y = b.values[year] as number | null;
      if (x === null || y === null) return x === y ? Number(a.id) - Number(b.id) : x === null ? 1 : -1;
      if (x !== y) return dir === 'asc' ? x - y : y - x;
      return Number(a.id) - Number(b.id);
    });
    expect(whole.map((r) => r.id)).toEqual(expected.map((r) => r.id));
    for (const limit of [1, 2, 3, 4, 5]) {
      const pages = (await pageAll(store, ctx, table, { limit, sort: year, dir })).flat();
      expect(pages).toEqual(whole.map((r) => r.id));
    }
  });
}

test('checkbox sorts false before true ascending, and sorting by id works in both directions', async () => {
  const { ctx, table, store, name, running } = await setup();
  const a = await store.create(ctx, table, { [name]: 'a', [running]: true });
  const b = await store.create(ctx, table, { [name]: 'b' });
  const c = await store.create(ctx, table, { [name]: 'c', [running]: true });
  const ids = async (opts: { sort: string; dir: 'asc' | 'desc' }) => (await store.list(ctx, table, opts)).items.map((r) => r.id);
  expect(await ids({ sort: running, dir: 'asc' })).toEqual([b.id, a.id, c.id]);
  expect(await ids({ sort: running, dir: 'desc' })).toEqual([a.id, c.id, b.id]);
  expect(await ids({ sort: 'id', dir: 'desc' })).toEqual([c.id, b.id, a.id]);
  const paged = (await pageAll(store, ctx, table, { limit: 1, sort: 'id', dir: 'desc' })).flat();
  expect(paged).toEqual([c.id, b.id, a.id]);
});

test('sort and direction must be valid', async () => {
  const { ctx, table, store } = await setup();
  await expect(store.list(ctx, table, { sort: 'nope' })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  await expect(store.list(ctx, table, { sort: 'version' })).rejects.toMatchObject({ code: 'invalid' });
  await expect(store.list(ctx, table, { dir: 'up' as 'asc' })).rejects.toMatchObject({ code: 'invalid' });
});

test('a cursor used with a different sort or direction is invalid, and so is a malformed one', async () => {
  const { ctx, table, store, name, year } = await setup();
  for (let i = 0; i < 4; i++) await store.create(ctx, table, { [name]: `r${i}`, [year]: i });
  const { nextCursor } = await store.list(ctx, table, { limit: 2, sort: year, dir: 'asc' });
  expect(nextCursor).not.toBeNull();
  const msg = 'That page link is no longer valid';
  await expect(store.list(ctx, table, { limit: 2, sort: year, dir: 'desc', cursor: nextCursor! })).rejects.toMatchObject({ code: 'invalid', message: msg });
  await expect(store.list(ctx, table, { limit: 2, sort: name, dir: 'asc', cursor: nextCursor! })).rejects.toMatchObject({ code: 'invalid', message: msg });
  await expect(store.list(ctx, table, { limit: 2, cursor: nextCursor! })).rejects.toMatchObject({ code: 'invalid', message: msg });
  for (const bad of ['garbage', '', Buffer.from('{"x":1}').toString('base64url'), Buffer.from('not json').toString('base64url'),
    Buffer.from(JSON.stringify({ s: year, d: 'asc', v: "1'; drop table x; --", i: '1' })).toString('base64url'),
    Buffer.from(JSON.stringify({ s: year, d: 'asc', v: '1', i: 'abc' })).toString('base64url')]) {
    await expect(store.list(ctx, table, { sort: year, cursor: bad })).rejects.toMatchObject({ code: 'invalid', message: msg });
  }
});

test('a record id from another table or a non-number id is not_found', async () => {
  const { h, ctx, table, store } = await setup();
  const other = await createTable(h.pool, ctx, 'Other');
  const otherField = await addField(h.pool, ctx, other.id, { name: 'Label', type: 'text' });
  const r = await store.create(ctx, { ...other, fields: [otherField] }, { [otherField.id]: 'x' });
  await expect(store.get(ctx, table, r.id)).rejects.toMatchObject({ code: 'not_found' });
  for (const id of ['abc', '', '0', '-1', '01', '1.5', '1e3', ' 1', '1 ', '9223372036854775808', '99999999999999999999', "1; drop table x"]) {
    await expect(store.get(ctx, table, id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(store.update(ctx, table, id, 1, {})).rejects.toMatchObject({ code: 'not_found' });
    await expect(store.delete(ctx, table, id)).rejects.toMatchObject({ code: 'not_found' });
  }
});

test('a table from another app is not_found', async () => {
  const { ctx, table, store } = await setup();
  const foreign = { ...table, appId: '00000000-0000-4000-8000-000000000000' };
  await expect(store.list(ctx, foreign, {})).rejects.toMatchObject({ code: 'not_found' });
});

test('a decision with a hidden field never returns it', async () => {
  const { h, ctx, table, store, name, year } = await setup();
  await store.create(ctx, table, { [name]: 'Seen', [year]: 1999 });
  const hiding: Authorize = async () => ({ allowed: true, hiddenFieldIds: new Set([year]), readOnlyFieldIds: new Set(), recordFilter: null });
  const s = new RecordStore(h.pool, hiding);
  const r = await s.create(ctx, table, { [name]: 'Baler' });
  expect(Object.keys(r.values)).not.toContain(year);
  expect((await s.list(ctx, table, {})).items.every((x) => !(year in x.values))).toBe(true);
  expect(Object.keys((await s.get(ctx, table, r.id)).values)).not.toContain(year);
  await expect(s.list(ctx, table, { sort: year })).rejects.toMatchObject({ code: 'invalid' });
  await expect(s.create(ctx, table, { [name]: 'x', [year]: 5 })).rejects.toMatchObject({ code: 'invalid', fields: { [year]: 'Unknown field' } });
  await expect(s.update(ctx, table, r.id, 1, { [year]: 5 })).rejects.toMatchObject({ code: 'invalid', fields: { [year]: 'Unknown field' } });
});

test('a hidden required field does not block a create, and a read-only field cannot be written', async () => {
  const { h, ctx, table, store, name, year } = await setup();
  const s = new RecordStore(h.pool, allowAll({ hidden: [name], readOnly: [year] }));
  const r = await s.create(ctx, table, {});
  expect(r.values).not.toHaveProperty(name);
  await expect(s.create(ctx, table, { [year]: 3 })).rejects.toMatchObject({ code: 'invalid', fields: { [year]: "You can't change this field" } });
  // the hidden required field really is empty in storage
  expect((await store.get(ctx, table, r.id)).values[name]).toBeNull();
});

test('a decision with a record filter hides other records from list, get, update and delete', async () => {
  const { h, ctx, table, store, name, status } = await setup();
  const filter = { sql: `${quoteIdent(columnName(status))} = ?`, params: ['Active'] };
  const s = new RecordStore(h.pool, allowAll({ filter }));
  const active = await store.create(ctx, table, { [name]: 'Mine', [status]: 'Active' });
  const sold = await store.create(ctx, table, { [name]: 'Gone', [status]: 'Sold' });
  expect((await s.list(ctx, table, {})).items.map((r) => r.id)).toEqual([active.id]);
  expect((await s.get(ctx, table, active.id)).id).toBe(active.id);
  await expect(s.get(ctx, table, sold.id)).rejects.toMatchObject({ code: 'not_found' });
  await expect(s.update(ctx, table, sold.id, 1, { [name]: 'Changed' })).rejects.toMatchObject({ code: 'not_found' });
  await expect(s.update(ctx, table, sold.id, 1, {})).rejects.toMatchObject({ code: 'not_found' });
  await expect(s.delete(ctx, table, sold.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await store.get(ctx, table, sold.id)).values[name]).toBe('Gone');
  expect((await s.update(ctx, table, active.id, 1, { [name]: 'Mine 2' })).values[name]).toBe('Mine 2');
});

test('a record filter with several placeholders is renumbered correctly alongside paging', async () => {
  const { h, ctx, table, store, name, status } = await setup();
  const filter = { sql: `(${quoteIdent(columnName(status))} = ? or ${quoteIdent(columnName(status))} = ?)`, params: ['Active', 'Sold'] };
  const s = new RecordStore(h.pool, allowAll({ filter }));
  for (const n of ['a', 'b', 'c', 'd', 'e']) await store.create(ctx, table, { [name]: n, [status]: n < 'd' ? 'Active' : 'Sold' });
  await store.create(ctx, table, { [name]: 'z' });
  const paged = (await pageAll(s, ctx, table, { limit: 2, sort: name, dir: 'desc' })).flat();
  const names = await Promise.all(paged.map(async (id) => (await s.get(ctx, table, id)).values[name]));
  expect(names).toEqual(['e', 'd', 'c', 'b', 'a']);
});

test('authorize is asked for what each call needs: a write asks for its own decision and then for view, which its answer is read under', async () => {
  const seen: Action[] = [];
  const spy: Authorize = async (_c, action) => { seen.push(action); return allowAll()(_c, action, null); };
  const { h, ctx, table, name } = await setup();
  const s = new RecordStore(h.pool, spy);
  const r = await s.create(ctx, table, { [name]: 'x' });
  await s.list(ctx, table, {});
  await s.get(ctx, table, r.id);
  await s.update(ctx, table, r.id, 1, {});
  await s.delete(ctx, table, r.id);
  expect(seen).toEqual(['add', 'view', 'view', 'view', 'change', 'view', 'delete']);
});

test('a denied decision is forbidden for every method', async () => {
  const { h, ctx, table, store, name } = await setup();
  const r = await store.create(ctx, table, { [name]: 'x' });
  const s = new RecordStore(h.pool, deny);
  await expect(s.list(ctx, table, {})).rejects.toMatchObject({ code: 'forbidden', message: "You don't have access to this table" });
  await expect(s.get(ctx, table, r.id)).rejects.toMatchObject({ code: 'forbidden', message: "You don't have access to this table" });
  await expect(s.create(ctx, table, { [name]: 'y' })).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't add records to this table." });
  await expect(s.update(ctx, table, r.id, 1, { [name]: 'z' })).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't change records in this table." });
  await expect(s.delete(ctx, table, r.id)).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't delete records in this table." });
  expect((await store.get(ctx, table, r.id)).values[name]).toBe('x');
});

test('delete removes the record', async () => {
  const { ctx, table, store, name } = await setup();
  const r = await store.create(ctx, table, { [name]: 'Gone soon' });
  await store.delete(ctx, table, r.id);
  await expect(store.get(ctx, table, r.id)).rejects.toMatchObject({ code: 'not_found' });
  await expect(store.delete(ctx, table, r.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await store.list(ctx, table, {})).items).toHaveLength(0);
});

test('dates come back exactly as stored and blanks come back as null', async () => {
  const { ctx, table, store, name, bought, year } = await setup();
  const r = await store.create(ctx, table, { [name]: 'Edge', [bought]: '2021-12-31', [year]: '12.5' });
  const got = await store.get(ctx, table, r.id);
  expect(got.values[bought]).toBe('2021-12-31');
  expect(got.values[year]).toBe(12.5);
  const cleared = await store.update(ctx, table, r.id, 1, { [bought]: null, [year]: null });
  expect(cleared.values[bought]).toBeNull();
  expect(cleared.values[year]).toBeNull();
});

test('sorting and paging by a date field works with blanks last', async () => {
  const { ctx, table, store, name, bought } = await setup();
  for (const [n, d] of [['a', '2021-05-01'], ['b', null], ['c', '2019-01-09'], ['d', '2021-05-01']] as const) {
    await store.create(ctx, table, d === null ? { [name]: n } : { [name]: n, [bought]: d });
  }
  const whole = (await store.list(ctx, table, { sort: bought, dir: 'desc' })).items;
  expect(whole.map((r) => r.values[bought])).toEqual(['2021-05-01', '2021-05-01', '2019-01-09', null]);
  const paged = (await pageAll(store, ctx, table, { limit: 1, sort: bought, dir: 'desc' })).flat();
  expect(paged).toEqual(whole.map((r) => r.id));
});

test('the store answers database errors plainly and logs each one it maps, at warn', () => {
  const lines: [object, string][] = [];
  const log: StoreLog = { warn: (details, message) => { lines.push([details, message]); } };
  const changing = { code: 'busy', message: 'Someone else is changing this app. Try again.' };
  expect(storeError({ code: '57014', message: 'canceling statement due to statement timeout' }, log)).toMatchObject({
    code: 'busy', message: 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.' });
  expect(storeError({ code: '42703', message: 'column "f_1" does not exist' }, log)).toMatchObject(changing);
  expect(storeError({ code: '40P01', message: 'deadlock detected' }, log)).toMatchObject(changing);
  expect(storeError({ code: '42P01', message: 'relation "t_1" does not exist' }, log)).toMatchObject({ code: 'not_found', message: 'Not found' });
  // A number column left empty means a field was added since the design was read.
  expect(storeError({ code: '23502', message: 'null value in column "f_1"' }, log)).toMatchObject(changing);
  const other = { code: '23503', message: 'violates foreign key constraint' };
  expect(storeError(other, log)).toBe(other);
  expect(lines).toEqual([
    [{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'record store answered busy'],
    [{ pgCode: '42703', pgMessage: 'column "f_1" does not exist' }, 'record store answered busy'],
    [{ pgCode: '40P01', pgMessage: 'deadlock detected' }, 'record store answered busy'],
    [{ pgCode: '42P01', pgMessage: 'relation "t_1" does not exist' }, 'record store answered not found'],
    [{ pgCode: '23502', pgMessage: 'null value in column "f_1"' }, 'record store answered busy'],
  ]);
});

test('getMany reads only the records the view decision allows, in id order, and nothing for ids not in the table', async () => {
  const { h, ctx, table, store, name, year } = await setup();
  const made = [];
  for (const [n, y] of [['A', 2019], ['B', 1990], ['C', 2021]] as const) made.push(await store.create(ctx, table, { [name]: n, [year]: y }));
  const [a, b, c] = made.map((r) => r.id) as [string, string, string];
  const other = await createTable(h.pool, ctx, 'Other');
  const otherName = (await addField(h.pool, ctx, other.id, { name: 'Name', type: 'text' })).id;
  const otherTable = (await getTable(h.pool, other.id))!;
  let onlyThere = '';
  for (let i = 0; i < 5; i++) onlyThere = (await store.create(ctx, otherTable, { [otherName]: `O${i}` })).id;

  expect(await store.getMany(ctx, table, [])).toEqual([]);
  const all = await store.getMany(ctx, table, [c, onlyThere, a, 'abc', '0', b, a]);
  expect(all.map((r) => r.id)).toEqual([a, b, c]);
  expect(all[0]).toEqual(await store.get(ctx, table, a));

  const filtered = new RecordStore(h.pool, allowAll({ filter: { sql: `${quoteIdent(columnName(year))} > ?`, params: [2000] } }));
  expect((await filtered.getMany(ctx, table, [c, b, a])).map((r) => r.id)).toEqual([a, c]);
  await expect(new RecordStore(h.pool, deny).getMany(ctx, table, [a])).rejects.toMatchObject({ code: 'forbidden' });
});
