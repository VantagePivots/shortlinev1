import { randomUUID } from 'node:crypto';
import type { Me } from '@shortline/shared';
import { trackHarnesses, type Harness } from './harness.js';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext, resolveTableContext } from '../src/access/context.js';

const makeHarness = trackHarnesses();

async function addMember(h: Harness, accountId: string, accountName: string): Promise<Me> {
  const userId = randomUUID();
  const email = `member-${userId.slice(0, 8)}@example.com`;
  await h.pool.query('insert into core.users (id, account_id, email, is_owner) values ($1, $2, $3, false)', [userId, accountId, email]);
  return { userId, email, accountId, accountName, isOwner: false };
}

async function setup() {
  const h = await makeHarness();
  const a = await h.signUpVerified('owner-a@example.com', 'Farm A');
  const b = await h.signUpVerified('owner-b@example.com', 'Farm B');
  const owner: Me = { userId: a.userId, email: 'owner-a@example.com', accountId: a.accountId, accountName: 'Farm A', isOwner: true };
  const otherAccountOwner: Me = { userId: b.userId, email: 'owner-b@example.com', accountId: b.accountId, accountName: 'Farm B', isOwner: true };
  const member = await addMember(h, a.accountId, 'Farm A');
  const appId = randomUUID();
  await h.pool.query('insert into core.apps (id, account_id, name) values ($1, $2, $3)', [appId, a.accountId, 'Fields']);
  const tableId = randomUUID();
  await h.pool.query('insert into core.tables (id, app_id, name) values ($1, $2, $3)', [tableId, appId, 'Crops']);
  const fieldB = randomUUID();
  const fieldA = randomUUID();
  await h.pool.query(
    `insert into core.fields (id, table_id, name, type, required, position, options) values
     ($1, $3, 'Variety', 'choice', false, 2, $4::jsonb), ($2, $3, 'Name', 'text', true, 1, null)`,
    [fieldB, fieldA, tableId, JSON.stringify(['Red', 'Gold'])],
  );
  return { h, owner, otherAccountOwner, member, appId, tableId, fieldA, fieldB };
}

test('owner resolves as owner', async () => {
  const { h, owner, appId } = await setup();
  const ctx = await resolveAppContext(h.pool, owner, appId);
  expect(ctx).toEqual({ userId: owner.userId, accountId: owner.accountId, appId, role: 'owner' });
});

test('app admin resolves as admin', async () => {
  const { h, member, appId } = await setup();
  await h.pool.query('insert into core.app_admins (app_id, user_id) values ($1, $2)', [appId, member.userId]);
  const ctx = await resolveAppContext(h.pool, member, appId);
  expect(ctx.role).toBe('admin');
});

test('same-account user who is not an admin is forbidden', async () => {
  const { h, member, appId } = await setup();
  await expect(resolveAppContext(h.pool, member, appId)).rejects.toMatchObject({
    code: 'forbidden',
    message: "You don't have access to this app",
  });
});

test('an app in another account looks like it does not exist', async () => {
  const { h, otherAccountOwner, appId } = await setup();
  await expect(resolveAppContext(h.pool, otherAccountOwner, appId)).rejects.toMatchObject({ code: 'not_found' });
});

test('an app that does not exist is not_found', async () => {
  const { h, owner } = await setup();
  await expect(resolveAppContext(h.pool, owner, randomUUID())).rejects.toMatchObject({ code: 'not_found' });
});

test('a malformed id is not_found, not a database error', async () => {
  const { h, owner } = await setup();
  await expect(resolveAppContext(h.pool, owner, 'not-a-uuid')).rejects.toMatchObject({ code: 'not_found' });
  await expect(resolveTableContext(h.pool, owner, 'not-a-uuid')).rejects.toMatchObject({ code: 'not_found' });
});

test('authorize allows every action for owner and admin', async () => {
  const { owner, appId, tableId } = await setup();
  for (const role of ['owner', 'admin'] as const) {
    const ctx: AccessContext = { userId: owner.userId, accountId: owner.accountId, appId, role };
    const d = await authorize(ctx, 'delete', tableId);
    expect(d).toEqual({ allowed: true, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null });
  }
});

test('resolveTableContext returns ctx and the table with fields in position order', async () => {
  const { h, owner, otherAccountOwner, appId, tableId, fieldA, fieldB } = await setup();
  const { ctx, table } = await resolveTableContext(h.pool, owner, tableId);
  expect(ctx).toEqual({ userId: owner.userId, accountId: owner.accountId, appId, role: 'owner' });
  expect(table.id).toBe(tableId);
  expect(table.appId).toBe(appId);
  expect(table.fields.map((f) => f.id)).toEqual([fieldA, fieldB]);
  expect(table.fields[1]).toMatchObject({ type: 'choice', options: ['Red', 'Gold'], position: 2, tableId });
  expect(table.fields[0]!.options).toBeNull();
  await expect(resolveTableContext(h.pool, otherAccountOwner, tableId)).rejects.toMatchObject({ code: 'not_found' });
});
