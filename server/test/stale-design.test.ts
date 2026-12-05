// A record store call made with a table definition loaded before someone else dropped the table or one of its fields.
import type { Me } from '@shortline/shared';
import { trackHarnesses } from './harness.js';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { addField, createTable, deleteField, deleteTable, getTable } from '../src/schema/service.js';
import { RecordStore } from '../src/records/store.js';

const makeHarness = trackHarnesses();

async function setup() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Yard' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const bins = await createTable(h.pool, ctx, 'Bins');
  const name = (await addField(h.pool, ctx, bins.id, { name: 'Name', type: 'text' })).id;
  const size = (await addField(h.pool, ctx, bins.id, { name: 'Size', type: 'number' })).id;
  const stale = (await getTable(h.pool, bins.id))!;
  const store = new RecordStore(h.pool, authorize);
  const record = await store.create(ctx, stale, { [name]: 'Bin 1', [size]: 40 });
  return { h, ctx, store, stale, record, name, size };
}

const answers = (p: Promise<unknown>, code: string, message: string) => expect(p).rejects.toMatchObject({ code, message });
const NOT_FOUND = 'Not found';
const CHANGING = 'Someone else is changing this app. Try again.';

test('list, get, create, update and delete after the table was dropped answer not found', async () => {
  const s = await setup();
  await deleteTable(s.h.pool, s.ctx, s.stale.id);
  await answers(s.store.list(s.ctx, s.stale, {}), 'not_found', NOT_FOUND);
  await answers(s.store.get(s.ctx, s.stale, s.record.id), 'not_found', NOT_FOUND);
  await answers(s.store.create(s.ctx, s.stale, { [s.name]: 'Bin 2' }), 'not_found', NOT_FOUND);
  await answers(s.store.update(s.ctx, s.stale, s.record.id, 1, { [s.name]: 'Bin 9' }), 'not_found', NOT_FOUND);
  await answers(s.store.delete(s.ctx, s.stale, s.record.id), 'not_found', NOT_FOUND);
});

test('list, get and update after a field was dropped answer that someone else is changing the app', async () => {
  const s = await setup();
  await deleteField(s.h.pool, s.ctx, s.size);
  await answers(s.store.list(s.ctx, s.stale, {}), 'busy', CHANGING);
  await answers(s.store.get(s.ctx, s.stale, s.record.id), 'busy', CHANGING);
  await answers(s.store.update(s.ctx, s.stale, s.record.id, 1, { [s.size]: 50 }), 'busy', CHANGING);
  await answers(s.store.update(s.ctx, s.stale, s.record.id, 1, { [s.name]: 'Bin 9' }), 'busy', CHANGING);
  // Nothing was written by the refused updates.
  const fresh = (await getTable(s.h.pool, s.stale.id))!;
  expect(await s.store.get(s.ctx, fresh, s.record.id)).toMatchObject({ version: 1, values: { [s.name]: 'Bin 1' } });
});

test('a read racing a field drop is answered busy and logged through the store\'s logger', async () => {
  const s = await setup();
  const lines: [object, string][] = [];
  const store = new RecordStore(s.h.pool, authorize, { log: { warn: (details, message) => { lines.push([details, message]); } } });
  await deleteField(s.h.pool, s.ctx, s.size);
  await answers(store.get(s.ctx, s.stale, s.record.id), 'busy', CHANGING);
  expect(lines).toEqual([[{ pgCode: '42703', pgMessage: expect.stringContaining('does not exist') }, 'record store answered busy']]);
});

test('every call that maps a database error logs it, and the log carries no statement text or values', async () => {
  const s = await setup();
  const lines: [{ pgCode: string; pgMessage: string }, string][] = [];
  const store = new RecordStore(s.h.pool, authorize, { log: { warn: (details, message) => { lines.push([details, message]); } } });
  await deleteField(s.h.pool, s.ctx, s.size);
  await answers(store.list(s.ctx, s.stale, {}), 'busy', CHANGING);
  await answers(store.update(s.ctx, s.stale, s.record.id, 1, { [s.name]: 'Secret Bin' }), 'busy', CHANGING);
  expect(lines).toHaveLength(2);
  for (const [details] of lines) {
    expect(Object.keys(details).sort()).toEqual(['pgCode', 'pgMessage']);
    expect(JSON.stringify(details)).not.toMatch(/Secret Bin|select |update /i);
  }
});
