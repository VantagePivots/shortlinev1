import type { Decision } from '../src/access/authorize.js';
import { RecordStore, type ListOptions } from '../src/records/store.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildShop, byTable, hide, pageAll, seed } from './shop.js';

const makeHarness = trackHarnesses();

test('sorting by a link sorts by its label with blanks last both ways', async () => {
  const s = await buildShop(makeHarness);
  const eq = async (name: string) => (await s.store.create(s.ctx, s.equipment, { [s.f.name]: name })).id;
  const [baler, combine, auger] = [await eq('Baler'), await eq('Combine'), await eq('Auger')];
  for (const [title, link] of [['a', combine], ['b', auger], ['c', null], ['d', baler]] as const) {
    await s.store.create(s.ctx, s.workOrders, { [s.f.title]: title, [s.f.equipmentLink]: link });
  }
  const titles = async (dir: 'asc' | 'desc') => (await s.store.list(s.ctx, s.workOrders, { sort: s.f.equipmentLink, dir })).items.map((r) => r.values[s.f.title]);
  expect(await titles('asc')).toEqual(['b', 'd', 'a', 'c']);
  expect(await titles('desc')).toEqual(['a', 'd', 'b', 'c']);
});
test('paging by a rollup with many ties returns every record once, in order', async () => {
  const s = await buildShop(makeHarness);
  const ids: string[] = [];
  for (let i = 0; i < 30; i++) {
    const e = await s.store.create(s.ctx, s.equipment, { [s.f.name]: `Machine ${i}` });
    ids.push(e.id);
    for (let k = 0; k < i % 4; k++) await s.store.create(s.ctx, s.workOrders, { [s.f.title]: `Job ${i}.${k}`, [s.f.cost]: 10, [s.f.equipmentLink]: e.id });
  }
  for (const [sort, dir] of [[s.f.count, 'desc'], [s.f.count, 'asc'], [s.f.average, 'asc'], [s.f.average, 'desc']] as const) {
    const pages = await pageAll(s.store, s.ctx, s.equipment, { limit: 4, sort, dir });
    const seen = pages.flat();
    expect(seen).toHaveLength(30);
    expect(new Set(seen).size).toBe(30);
    const all = (await s.store.list(s.ctx, s.equipment, { limit: 200, sort, dir })).items;
    expect(seen).toEqual(all.map((r) => r.id));
    const keys = all.map((r) => r.values[sort] as number | null);
    const filled = keys.filter((k) => k !== null) as number[];
    expect(filled).toEqual([...filled].sort((a, b) => (dir === 'asc' ? a - b : b - a)));
    expect(keys.slice(filled.length).every((k) => k === null)).toBe(true);          // blanks last
    for (let i = 1; i < all.length; i++) {
      if (keys[i] === keys[i - 1]) expect(BigInt(all[i]!.id) > BigInt(all[i - 1]!.id)).toBe(true);
    }
  }
});
test('sorting by a lookup and by a date rollup, and refusing a cursor that does not fit', async () => {
  const s = await buildShop(makeHarness);
  const { e1, e2 } = await seed(s);
  await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Tyres', [s.f.opened]: '2026-01-09', [s.f.equipmentLink]: e2.id });
  const bySerial = (await s.store.list(s.ctx, s.workOrders, { sort: s.f.serialLookup })).items.map((r) => r.values[s.f.title]);
  expect(bySerial).toEqual(['Hydraulic leak', 'Replace filter', 'Tyres']);
  const byLatest = (await s.store.list(s.ctx, s.equipment, { sort: s.f.lastOpened, dir: 'desc' })).items.map((r) => r.id);
  expect(byLatest).toEqual([e1.id, e2.id]);
  const forged = Buffer.from(JSON.stringify({ s: s.f.count, d: 'asc', v: 'abc', i: '1' })).toString('base64url');
  await expect(s.store.list(s.ctx, s.equipment, { sort: s.f.count, cursor: forged }))
    .rejects.toMatchObject({ code: 'invalid', message: 'That page link is no longer valid' });
});
test('search treats % _ and \\ as plain characters and refuses bad text', async () => {
  const s = await buildShop(makeHarness);
  for (const name of ['JD 8245R', 'jd 6155M', 'Case 100%', 'Case_100', 'Back\\slash', 'Kubota']) {
    await s.store.create(s.ctx, s.equipment, { [s.f.name]: name });
  }
  const names = async (search: unknown) => (await s.store.list(s.ctx, s.equipment, { search })).items.map((r) => r.values[s.f.name]);
  expect(await names('JD')).toEqual(['JD 8245R', 'jd 6155M']);
  expect(await names('%')).toEqual(['Case 100%']);
  expect(await names('_')).toEqual(['Case_100']);
  expect(await names('\\')).toEqual(['Back\\slash']);
  expect(await names('   ')).toHaveLength(6);
  const bad = (search: unknown, message: string) =>
    expect(s.store.list(s.ctx, s.equipment, { search })).rejects.toMatchObject({ code: 'invalid', message });
  await bad('x'.repeat(101), 'Keep the search under 100 characters');
  await bad('a\u0000b', "That search contains a character that can't be used");
  await bad(['a', 'b'], 'Search must be text');
});
test('search never matches a hidden label field', async () => {
  const s = await buildShop(makeHarness);
  await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'JD 8245R' });
  const store = new RecordStore(s.h.pool, byTable({ [s.equipment.id]: hide([s.f.name]) }));
  expect((await store.list(s.ctx, s.equipment, { search: 'JD' })).items).toHaveLength(0);
  expect((await store.list(s.ctx, s.equipment, { search: 'record' })).items).toHaveLength(1);
});
test("linkField and linkedTo list one parent's work orders, inside the record filter, with search and paging", async () => {
  const s = await buildShop(makeHarness);
  const { e1, e2 } = await seed(s);
  await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Belts', [s.f.cost]: 900, [s.f.equipmentLink]: e1.id });
  await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Tyres', [s.f.equipmentLink]: e2.id });
  const opts = { linkField: s.f.equipmentLink, linkedTo: e1.id };
  expect((await pageAll(s.store, s.ctx, s.workOrders, { limit: 2, ...opts })).map((p) => p.length)).toEqual([2, 1]);
  expect((await s.store.list(s.ctx, s.workOrders, { ...opts, search: 'filter' })).items.map((r) => r.values[s.f.title])).toEqual(['Replace filter']);
  const filtered = new RecordStore(s.h.pool, byTable({ [s.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(s.f.cost))} > ?`, params: [500] } } }));
  expect((await filtered.list(s.ctx, s.workOrders, opts)).items.map((r) => r.values[s.f.title])).toEqual(['Hydraulic leak', 'Belts']);
});
test('linkField must be a readable link field of this table, with a record id', async () => {
  const s = await buildShop(makeHarness);
  const bad = (store: RecordStore, opts: ListOptions, message: string) =>
    expect(store.list(s.ctx, s.workOrders, opts)).rejects.toMatchObject({ code: 'invalid', message });
  await bad(s.store, { linkField: s.f.equipmentLink }, 'Give both linkField and linkedTo');
  await bad(s.store, { linkField: s.f.title, linkedTo: '1' }, "Can't list records by that field");
  await bad(s.store, { linkField: s.f.equipmentLink, linkedTo: 'abc' }, 'That record id is not valid');
  await bad(s.store, { linkField: s.f.equipmentLink, linkedTo: '0' }, 'That record id is not valid');
  const hiding = new RecordStore(s.h.pool, byTable({ [s.workOrders.id]: hide([s.f.equipmentLink]) }));
  await bad(hiding, { linkField: s.f.equipmentLink, linkedTo: '1' }, "Can't list records by that field");
});
test('a link into a table the caller cannot view reads, sorts and searches as Record <id>', async () => {
  const s = await buildShop(makeHarness);
  const zed = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Zed' });
  const alpha = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Alpha' });
  await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'to Alpha', [s.f.equipmentLink]: alpha.id });
  await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'none' });
  await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'to Zed', [s.f.equipmentLink]: zed.id });
  const titles = async (store: RecordStore, dir: 'asc' | 'desc') =>
    (await store.list(s.ctx, s.workOrders, { sort: s.f.equipmentLink, dir })).items.map((r) => r.values[s.f.title]);
  expect(await titles(s.store, 'asc')).toEqual(['to Alpha', 'to Zed', 'none']);
  const blind = new RecordStore(s.h.pool, byTable({ [s.equipment.id]: { allowed: false } }));
  const items = (await blind.list(s.ctx, s.workOrders, { sort: s.f.equipmentLink })).items;
  expect(items.map((r) => r.values[s.f.equipmentLink])).toEqual([
    { id: zed.id, label: `Record ${zed.id}` }, { id: alpha.id, label: `Record ${alpha.id}` }, null]);
  expect(await titles(blind, 'desc')).toEqual(['to Alpha', 'to Zed', 'none']);
  const paged = await pageAll(blind, s.ctx, s.workOrders, { limit: 1, sort: s.f.equipmentLink, dir: 'desc' });
  expect(paged.flat()).toEqual((await blind.list(s.ctx, s.workOrders, { sort: s.f.equipmentLink, dir: 'desc' })).items.map((r) => r.id));
  // Search runs over each work order's own label, never a link's: with that label hidden too, only the
  // 'Record <id>' fallback matches, whatever the linked equipment is called.
  const blindNoTitle = new RecordStore(s.h.pool, byTable({ [s.equipment.id]: { allowed: false }, [s.workOrders.id]: hide([s.f.title]) }));
  expect((await blind.list(s.ctx, s.workOrders, { search: 'Zed' })).items.map((r) => r.values[s.f.title])).toEqual(['to Zed']);
  expect((await blind.list(s.ctx, s.workOrders, { search: 'Alpha', sort: s.f.equipmentLink })).items).toHaveLength(1);
  expect((await blindNoTitle.list(s.ctx, s.workOrders, { search: 'record', sort: s.f.equipmentLink })).items).toHaveLength(3);
  expect((await blindNoTitle.list(s.ctx, s.workOrders, { search: 'Zed' })).items).toHaveLength(0);
});
test('a lookup through a table the caller cannot view is not read and cannot be sorted by', async () => {
  const s = await buildShop(makeHarness);
  const { w1 } = await seed(s);
  const blind = new RecordStore(s.h.pool, byTable({ [s.equipment.id]: { allowed: false } }));
  const wo = await blind.get(s.ctx, s.workOrders, w1.id);
  expect(wo.values[s.f.serialLookup] ?? null).toBeNull();
  expect(Object.keys(wo.values)).not.toContain(s.f.serialLookup);
  await expect(blind.list(s.ctx, s.workOrders, { sort: s.f.serialLookup }))
    .rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
});
test('one list with its own filter, a related filter, a search, a link and a cursor numbers every placeholder right', async () => {
  const s = await buildShop(makeHarness);
  const col = (id: string) => quoteIdent(columnName(id));
  const e1 = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'JD 8245R', [s.f.serial]: 'S-1' });
  const e2 = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Kubota M7', [s.f.serial]: 'S-2' });
  for (const [title, cost, link] of [
    ['Pump A', 100, e1.id], ['Pump B', 900, e1.id], ['Pump C', 700, e2.id], ['Belt D', 800, e1.id],
    ['Pump E', 600, e2.id], ['Pump F', 950, null], ['Pump G', 50, e2.id], ['Pump H', 650, e1.id],
  ] as const) {
    await s.store.create(s.ctx, s.workOrders, { [s.f.title]: title, [s.f.cost]: cost, [s.f.equipmentLink]: link });
  }
  const rules: Record<string, Partial<Decision>> = {
    [s.workOrders.id]: { recordFilter: { sql: `${col(s.f.cost)} > ? and ${col(s.f.title)} <> ?`, params: [500, 'Pump E'] } },
    [s.equipment.id]: { recordFilter: { sql: `${col(s.f.name)} <> ?`, params: ['JD 8245R'] } },
  };
  const store = new RecordStore(s.h.pool, byTable(rules));
  const opts = { search: 'pump', sort: s.f.equipmentLink, dir: 'desc' as const, limit: 1 };
  const first = await store.list(s.ctx, s.workOrders, opts);
  const second = await store.list(s.ctx, s.workOrders, { ...opts, cursor: first.nextCursor! });
  const rest = await pageAll(store, s.ctx, s.workOrders, { ...opts, limit: 2 });
  const titleOf = new Map((await store.list(s.ctx, s.workOrders, { limit: 200 })).items.map((r) => [r.id, r.values[s.f.title]]));
  // Pump B and Pump H link to JD 8245R, which is outside the equipment filter, so they read 'Record <id>';
  // Pump C reads 'Kubota M7'; Pump F has no link and sorts last.
  expect(rest.flat().map((id) => titleOf.get(id))).toEqual(['Pump B', 'Pump H', 'Pump C', 'Pump F']);
  expect([...first.items, ...second.items].map((r) => r.values[s.f.title])).toEqual(['Pump B', 'Pump H']);
  expect(second.items[0]!.values[s.f.equipmentLink]).toEqual({ id: e1.id, label: `Record ${e1.id}` });
  const linked = await pageAll(store, s.ctx, s.workOrders, { ...opts, linkField: s.f.equipmentLink, linkedTo: e2.id });
  expect(linked.flat().map((id) => titleOf.get(id))).toEqual(['Pump C']);
  const bySerial = await pageAll(store, s.ctx, s.workOrders, { search: 'pump', sort: s.f.serialLookup, limit: 1 });
  expect(bySerial.flat().map((id) => titleOf.get(id))).toEqual(['Pump C', 'Pump B', 'Pump F', 'Pump H']);
});
