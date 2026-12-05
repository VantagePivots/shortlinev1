import { randomUUID } from 'node:crypto';
import { trackHarnesses, type Harness } from './harness.js';
import { validateName } from '../src/apps/service.js';

const makeHarness = trackHarnesses();

async function create(h: Harness, cookie: string, name: string) {
  return h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: { name } });
}

test('owner creates, renames, lists and deletes an app', async () => {
  const h = await makeHarness();
  const { cookie } = await h.signUpVerified();
  const made = await create(h, cookie, '  Shop ');
  expect(made.statusCode).toBe(201);
  const { id, name } = made.json();
  expect(name).toBe('Shop');

  const renamed = await h.app.inject({ method: 'PATCH', url: `/api/apps/${id}`, headers: { cookie }, payload: { name: 'Store' } });
  expect(renamed.statusCode).toBe(200);
  expect(renamed.json()).toEqual({ id, name: 'Store' });

  await create(h, cookie, 'Barn');
  const list = await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie } });
  expect(list.json()).toEqual([expect.objectContaining({ name: 'Barn' }), { id, name: 'Store' }]);

  const del = await h.app.inject({ method: 'DELETE', url: `/api/apps/${id}`, headers: { cookie } });
  expect(del.statusCode).toBe(204);
  const after = await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie } });
  expect(after.json().map((a: { name: string }) => a.name)).toEqual(['Barn']);
});

test('duplicate app name differing only in case is a conflict', async () => {
  const h = await makeHarness();
  const { cookie } = await h.signUpVerified();
  expect((await create(h, cookie, 'Shop')).statusCode).toBe(201);
  const dup = await create(h, cookie, 'shop');
  expect(dup.statusCode).toBe(409);
  expect(dup.json().error).toMatchObject({ code: 'conflict', message: 'An app named "shop" already exists' });
});

test('renaming to another app\'s name is a conflict', async () => {
  const h = await makeHarness();
  const { cookie } = await h.signUpVerified();
  await create(h, cookie, 'Shop');
  const { id } = (await create(h, cookie, 'Barn')).json();
  const res = await h.app.inject({ method: 'PATCH', url: `/api/apps/${id}`, headers: { cookie }, payload: { name: 'SHOP' } });
  expect(res.statusCode).toBe(409);
  expect(res.json().error.message).toBe('An app named "SHOP" already exists');
});

test('blank and 81-character names are refused', async () => {
  const h = await makeHarness();
  const { cookie } = await h.signUpVerified();
  const blank = await create(h, cookie, '   ');
  expect(blank.statusCode).toBe(422);
  expect(blank.json().error).toMatchObject({ code: 'invalid', fields: { name: "App name can't be blank" } });
  const long = await create(h, cookie, 'x'.repeat(81));
  expect(long.statusCode).toBe(422);
  expect(long.json().error.fields).toEqual({ name: 'Keep the name under 80 characters' });
  expect((await create(h, cookie, 'x'.repeat(80))).statusCode).toBe(201);
  const missing = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: {} });
  expect(missing.statusCode).toBe(422);
});

test('validateName trims and labels the thing being named', () => {
  expect(validateName('  Crops ', 'Table')).toBe('Crops');
  expect(() => validateName('', 'Field')).toThrowError(expect.objectContaining({ code: 'invalid', fields: { name: "Field name can't be blank" } }));
  expect(() => validateName(42, 'Table')).toThrowError(expect.objectContaining({ fields: { name: "Table name can't be blank" } }));
});

test('another account cannot see, rename or delete an app', async () => {
  const h = await makeHarness();
  const a = await h.signUpVerified('a@example.com', 'Farm A');
  const b = await h.signUpVerified('b@example.com', 'Farm B');
  const { id } = (await create(h, a.cookie, 'Shop')).json();
  const list = await h.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie: b.cookie } });
  expect(list.json()).toEqual([]);
  const patch = await h.app.inject({ method: 'PATCH', url: `/api/apps/${id}`, headers: { cookie: b.cookie }, payload: { name: 'X' } });
  expect(patch.statusCode).toBe(404);
  const del = await h.app.inject({ method: 'DELETE', url: `/api/apps/${id}`, headers: { cookie: b.cookie } });
  expect(del.statusCode).toBe(404);
  expect((await h.app.inject({ method: 'DELETE', url: '/api/apps/not-a-uuid', headers: { cookie: b.cookie } })).statusCode).toBe(404);
});

test('apps routes need a signed-in user', async () => {
  const h = await makeHarness();
  expect((await h.app.inject({ method: 'GET', url: '/api/apps' })).statusCode).toBe(401);
});

test('an app admin can rename the app but not delete it, and a plain member is refused', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const admin = await h.invitedMember(owner.cookie, 'admin@example.com');
  const plain = await h.invitedMember(owner.cookie, 'plain@example.com');
  const { id } = (await create(h, owner.cookie, 'Shop')).json();
  await h.app.inject({ method: 'PUT', url: `/api/apps/${id}/admins/${admin.userId}`, headers: { cookie: owner.cookie } });

  const ok = await h.app.inject({ method: 'PATCH', url: `/api/apps/${id}`, headers: { cookie: admin.cookie }, payload: { name: 'Store' } });
  expect(ok.statusCode).toBe(200);
  const no = await h.app.inject({ method: 'PATCH', url: `/api/apps/${id}`, headers: { cookie: plain.cookie }, payload: { name: 'Nope' } });
  expect(no.statusCode).toBe(403);
  const del = await h.app.inject({ method: 'DELETE', url: `/api/apps/${id}`, headers: { cookie: admin.cookie } });
  expect(del.statusCode).toBe(403);
  const unknown = await h.app.inject({ method: 'PATCH', url: `/api/apps/${randomUUID()}`, headers: { cookie: admin.cookie }, payload: { name: 'Z' } });
  expect(unknown.statusCode).toBe(404);
});

test('the owner lists an app\'s admins; admins, members and other accounts cannot', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const admin = await h.invitedMember(owner.cookie, 'admin@example.com');
  const { id } = (await create(h, owner.cookie, 'Shop')).json();
  const url = `/api/apps/${id}/admins`;
  const none = await h.app.inject({ method: 'GET', url, headers: { cookie: owner.cookie } });
  expect(none.statusCode).toBe(200);
  expect(none.json()).toEqual([]);

  await h.app.inject({ method: 'PUT', url: `${url}/${admin.userId}`, headers: { cookie: owner.cookie } });
  const some = await h.app.inject({ method: 'GET', url, headers: { cookie: owner.cookie } });
  expect(some.json()).toEqual([admin.userId]);

  expect((await h.app.inject({ method: 'GET', url, headers: { cookie: admin.cookie } })).statusCode).toBe(403);
  const other = await h.signUpVerified();
  expect((await h.app.inject({ method: 'GET', url, headers: { cookie: other.cookie } })).statusCode).toBe(404);
  expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
});

test('a name containing a NUL character is refused for apps, tables and fields', async () => {
  expect(() => validateName('Crops\u0000', 'Table')).toThrowError(expect.objectContaining({
    code: 'invalid', fields: { name: "Table name contains a character that can't be used" },
  }));
  expect(() => validateName('a\u0000b', 'Field')).toThrowError(expect.objectContaining({
    fields: { name: "Field name contains a character that can't be used" },
  }));
  const h = await makeHarness();
  const { cookie } = await h.signUpVerified();
  const res = await create(h, cookie, 'Sh\u0000op');
  expect(res.statusCode).toBe(422);
  expect(res.json().error).toEqual({
    code: 'invalid', message: 'Some fields need attention', fields: { name: "App name contains a character that can't be used" },
  });
  const { id } = (await create(h, cookie, 'Shop')).json();
  const rename = await h.app.inject({ method: 'PATCH', url: `/api/apps/${id}`, headers: { cookie }, payload: { name: '\u0000' } });
  expect(rename.statusCode).toBe(422);
  const table = await h.app.inject({ method: 'POST', url: `/api/apps/${id}/tables`, headers: { cookie }, payload: { name: 'T\u0000' } });
  expect(table.statusCode).toBe(422);
  expect(table.json().error.fields).toEqual({ name: "Table name contains a character that can't be used" });
});
