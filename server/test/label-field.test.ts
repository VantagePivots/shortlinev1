import { randomUUID } from 'node:crypto';
import type { Me, TableDef } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { deleteApp } from '../src/apps/service.js';
import { AppError } from '../src/errors.js';
import { RecordStore } from '../src/records/store.js';
import {
  addField, createTable, deleteField, deleteTable, getTable, listTables, setLabelField,
} from '../src/schema/service.js';
import { trackHarnesses, type Harness } from './harness.js';
import { buildShop } from './shop.js';

const makeHarness = trackHarnesses();
const FIELD_MESSAGE = 'Choose a field of this table that is not a link or a calculated field';

async function ownerContext(h: Harness, email?: string): Promise<AccessContext> {
  const o = await h.signUpVerified(email, email ? 'Other Farm' : undefined);
  const me: Me = { userId: o.userId, email: 'x@example.com', accountId: o.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Farm' } });
  return resolveAppContext(h.pool, me, made.json().id as string);
}

/** Loads (Date, then Ticket) and Deliveries (Note, link to Loads), with two loads on one date and a delivery of each. */
async function buildLoads() {
  const h = await makeHarness();
  const ctx = await ownerContext(h);
  const store = new RecordStore(h.pool, authorize);
  const loadsId = (await createTable(h.pool, ctx, 'Loads')).id;
  const deliveriesId = (await createTable(h.pool, ctx, 'Deliveries')).id;
  const date = (await addField(h.pool, ctx, loadsId, { name: 'Date', type: 'date' })).id;
  const ticket = (await addField(h.pool, ctx, loadsId, { name: 'Ticket', type: 'text' })).id;
  const note = (await addField(h.pool, ctx, deliveriesId, { name: 'Note', type: 'text' })).id;
  const load = (await addField(h.pool, ctx, deliveriesId, { name: 'Load', type: 'link', config: { targetTableId: loadsId } })).id;
  const tables = async () => ({ loads: (await getTable(h.pool, loadsId))!, deliveries: (await getTable(h.pool, deliveriesId))! });
  let t = await tables();
  const l1 = await store.create(ctx, t.loads, { [date]: '2026-10-01', [ticket]: 'T-101' });
  const l2 = await store.create(ctx, t.loads, { [date]: '2026-10-01', [ticket]: 'T-100' });
  const d1 = await store.create(ctx, t.deliveries, { [note]: 'First', [load]: l1.id });
  const d2 = await store.create(ctx, t.deliveries, { [note]: 'Second', [load]: l2.id });
  t = await tables();
  return { h, ctx, store, loadsId, deliveriesId, f: { date, ticket, note, load }, l1, l2, d1, d2, tables };
}

type Loads = Awaited<ReturnType<typeof buildLoads>>;

async function names(s: Loads) {
  const { loads, deliveries } = await s.tables();
  const loadLabels = (await s.store.list(s.ctx, loads, { sort: 'id' })).items.map((r) => r.label);
  const linkLabels = (await s.store.list(s.ctx, deliveries, { sort: 'id' })).items.map((r) => r.values[s.f.load]);
  return { loadLabels, linkLabels };
}

test('a table that starts with a date is named by the date until its text field is chosen, then everything follows it', async () => {
  const s = await buildLoads();
  expect(await names(s)).toEqual({
    loadLabels: ['2026-10-01', '2026-10-01'],
    linkLabels: [{ id: s.l1.id, label: '2026-10-01' }, { id: s.l2.id, label: '2026-10-01' }],
  });

  const changed = await setLabelField(s.h.pool, s.ctx, s.loadsId, s.f.ticket);
  expect(changed.labelFieldId).toBe(s.f.ticket);
  expect(await names(s)).toEqual({
    loadLabels: ['T-101', 'T-100'],
    linkLabels: [{ id: s.l1.id, label: 'T-101' }, { id: s.l2.id, label: 'T-100' }],
  });

  const { loads, deliveries } = await s.tables();
  const found = await s.store.list(s.ctx, loads, { search: 'T-100' });
  expect(found.items.map((r) => r.id)).toEqual([s.l2.id]);
  expect((await s.store.list(s.ctx, loads, { search: '2026' })).items).toEqual([]);
  const sorted = await s.store.list(s.ctx, deliveries, { sort: s.f.load, dir: 'asc' });
  expect(sorted.items.map((r) => r.id)).toEqual([s.d2.id, s.d1.id]);
  expect((await s.store.get(s.ctx, loads, s.l1.id)).label).toBe('T-101');
});

test('clearing the choice goes back to the first plain field', async () => {
  const s = await buildLoads();
  await setLabelField(s.h.pool, s.ctx, s.loadsId, s.f.ticket);
  const cleared = await setLabelField(s.h.pool, s.ctx, s.loadsId, null);
  expect(cleared.labelFieldId).toBeNull();
  expect((await names(s)).loadLabels).toEqual(['2026-10-01', '2026-10-01']);
});

test('a link, lookup, rollup, another table\'s or account\'s field, or a malformed id is refused and nothing changes', async () => {
  const shop = await buildShop(makeHarness);
  const { h, ctx, f } = shop;
  await setLabelField(h.pool, ctx, shop.equipment.id, f.serial);
  const other = await ownerContext(h, `other-${randomUUID()}@example.com`);
  const theirs = await createTable(h.pool, other, 'Theirs');
  const theirField = (await addField(h.pool, other, theirs.id, { name: 'Name', type: 'text' })).id;

  const refusals: [string, string][] = [
    [shop.workOrders.id, f.equipmentLink],
    [shop.workOrders.id, f.serialLookup],
    [shop.equipment.id, f.count],
    [shop.equipment.id, f.title],
    [shop.equipment.id, theirField],
    [shop.equipment.id, 'not-a-uuid'],
    [shop.equipment.id, randomUUID()],
  ];
  for (const [tableId, fieldId] of refusals) {
    const err = await setLabelField(h.pool, ctx, tableId, fieldId).catch((e: unknown) => e);
    expect(err, fieldId).toBeInstanceOf(AppError);
    expect([(err as AppError).code, (err as AppError).message, (err as AppError).fields]).toEqual(
      ['invalid', 'Some fields need attention', { labelFieldId: FIELD_MESSAGE }],
    );
  }
  expect((await getTable(h.pool, shop.equipment.id))!.labelFieldId).toBe(f.serial);
  expect((await getTable(h.pool, shop.workOrders.id))!.labelFieldId).toBeNull();
  expect((await getTable(h.pool, theirs.id))!.labelFieldId).toBeNull();

  const notFound = await setLabelField(h.pool, ctx, theirs.id, theirField).catch((e: unknown) => e);
  expect((notFound as AppError).code).toBe('not_found');
});

test('deleting the chosen field clears the choice and records are named by the first remaining plain field', async () => {
  const s = await buildLoads();
  await setLabelField(s.h.pool, s.ctx, s.loadsId, s.f.ticket);
  await deleteField(s.h.pool, s.ctx, s.f.ticket);
  expect((await getTable(s.h.pool, s.loadsId))!.labelFieldId).toBeNull();
  expect((await names(s)).loadLabels).toEqual(['2026-10-01', '2026-10-01']);
});

test('a table or app whose records are named by a chosen field can still be deleted', async () => {
  const s = await buildLoads();
  await setLabelField(s.h.pool, s.ctx, s.deliveriesId, s.f.note);
  await deleteTable(s.h.pool, s.ctx, s.deliveriesId);
  expect(await getTable(s.h.pool, s.deliveriesId)).toBeNull();
  await setLabelField(s.h.pool, s.ctx, s.loadsId, s.f.ticket);
  await deleteApp(s.h.pool, s.ctx.appId);
  expect(await getTable(s.h.pool, s.loadsId)).toBeNull();
});

test('listTables, getTable and createTable return the record name choice', async () => {
  const s = await buildLoads();
  const made = await createTable(s.h.pool, s.ctx, 'Bins');
  expect(made.labelFieldId).toBeNull();
  await setLabelField(s.h.pool, s.ctx, s.loadsId, s.f.ticket);
  expect((await getTable(s.h.pool, s.loadsId))!.labelFieldId).toBe(s.f.ticket);
  const listed = Object.fromEntries((await listTables(s.h.pool, s.ctx.appId)).map((t: TableDef) => [t.name, t.labelFieldId]));
  expect(listed).toEqual({ Bins: null, Deliveries: null, Loads: s.f.ticket });
});

test('choosing a field while it is being deleted ends consistent every time', async () => {
  const s = await buildLoads();
  for (let i = 0; i < 30; i++) {
    const fieldId = (await addField(s.h.pool, s.ctx, s.loadsId, { name: `Ticket ${i}`, type: 'text' })).id;
    const results = await Promise.allSettled([
      setLabelField(s.h.pool, s.ctx, s.loadsId, fieldId),
      deleteField(s.h.pool, s.ctx, fieldId),
    ]);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
    }
    const table = (await getTable(s.h.pool, s.loadsId))!;
    const exists = table.fields.some((f) => f.id === fieldId);
    if (exists) expect(table.labelFieldId).toBe(fieldId);
    else expect(table.labelFieldId).toBeNull();
    if (exists) await deleteField(s.h.pool, s.ctx, fieldId);
  }
});
