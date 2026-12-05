import type { Me } from '@shortline/shared';
import { trackHarnesses, type Harness } from './harness.js';
import type { AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { AppError } from '../src/errors.js';
import { deleteApp } from '../src/apps/service.js';
import { schemaName } from '../src/tenant/names.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;

async function owner(h: Harness) {
  const o = await h.signUpVerified();
  const me: Me = { userId: o.userId, email: 'x@example.com', accountId: o.accountId, accountName: 'Test Farm', isOwner: true };
  return { ...o, me };
}

async function newApp(h: Harness, cookie: string, me: Me, name: string): Promise<AccessContext> {
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: { name } });
  return resolveAppContext(h.pool, me, made.json().id as string);
}

/** Every outcome must be success or an AppError; a Postgres error (deadlock 40P01 and the like) fails the test. */
function expectClean(results: PromiseSettledResult<unknown>[]): void {
  for (const r of results) {
    if (r.status === 'rejected') {
      expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
      expect((r.reason as AppError).code).toBe('not_found');
    }
  }
}

/** Record tables in the account schema that have no core.tables row. */
async function orphanTables(h: Harness, accountId: string): Promise<string[]> {
  const { rows } = await h.pool.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = $1
       and not exists (select 1 from core.tables t where 't_' || replace(t.id::text, '-', '') = table_name)`,
    [schemaName(accountId)],
  );
  return rows.map((r) => r.table_name);
}

test(`addField racing deleteApp ${ROUNDS} times never deadlocks or leaves a record table behind`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  for (let i = 0; i < ROUNDS; i++) {
    const ctx = await newApp(h, o.cookie, o.me, `App ${i}`);
    const t1 = await createTable(h.pool, ctx, 'Crops');
    const t2 = await createTable(h.pool, ctx, 'Barns');
    const results = await Promise.allSettled([
      addField(h.pool, ctx, t1.id, { name: 'Name', type: 'text' }),
      deleteApp(h.pool, ctx.appId),
      addField(h.pool, ctx, t2.id, { name: 'Size', type: 'number' }),
    ]);
    expectClean(results);
    expect(results[1]!.status).toBe('fulfilled');
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test(`deleteField racing deleteTable ${ROUNDS} times never deadlocks or leaves a record table behind`, async () => {
  const h = await makeHarness();
  const o = await owner(h);
  const ctx = await newApp(h, o.cookie, o.me, 'Shop');
  for (let i = 0; i < ROUNDS; i++) {
    const t = await createTable(h.pool, ctx, `Table ${i}`);
    const a = await addField(h.pool, ctx, t.id, { name: 'A', type: 'text' });
    const b = await addField(h.pool, ctx, t.id, { name: 'B', type: 'date' });
    const results = await Promise.allSettled([
      deleteField(h.pool, ctx, a.id),
      deleteTable(h.pool, ctx, t.id),
      deleteField(h.pool, ctx, b.id),
    ]);
    expectClean(results);
    expect(results[1]!.status).toBe('fulfilled');
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});

test('createTable after its app is deleted mid-request answers not_found', async () => {
  const h = await makeHarness();
  const o = await owner(h);
  for (let i = 0; i < ROUNDS; i++) {
    const ctx = await newApp(h, o.cookie, o.me, `App ${i}`);
    const results = await Promise.allSettled([deleteApp(h.pool, ctx.appId), createTable(h.pool, ctx, 'Crops')]);
    expectClean(results);
  }
  expect(await orphanTables(h, o.accountId)).toEqual([]);
  expect((await h.pool.query('select 1 from core.tables')).rowCount).toBe(0);
});
