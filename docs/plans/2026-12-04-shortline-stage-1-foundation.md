# Shortline Stage 1 (Foundation) Implementation Plan

**Goal:** A person can sign up, create an app, define tables with five field types, and view and edit records in a grid from a phone or desktop, with every read and write passing through one access check.

**Architecture:** A Fastify JSON API over Postgres, and a React single-page app that talks only to that API. A `core` schema holds accounts, users, apps and table/field definitions; each account gets its own schema holding one real Postgres table per customer table and one real column per field. Every record operation goes through `RecordStore`, which asks `authorize()` for a `Decision` and applies it, so stage 5 changes only what `authorize()` returns.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Zod, `argon2`, Vitest, React, Vite, React Router, TanStack Query, TanStack Table, Testing Library, Playwright, Docker Compose (Postgres for development and tests).

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 1 scope against the spec:** covers build-order item 1. Field types in this stage are text, number, date, checkbox and choice. Link, lookup, rollup and formula arrive in stage 2; attachment arrives in stage 3 with forms. Inviting a second user and making them an app admin is included, because the admin role cannot be tested without it.

**Not in this stage:** real email delivery. Verification and invitation emails are written to the server log by `ConsoleMailer`. A mail provider is chosen and wired in before stage 8; it only needs to implement `Mailer`.

Items deliberately left for later stages are listed in `docs/notes/stage-1-carryover.md`.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace.
- TypeScript on server and browser, Postgres as the only data store, React for the interface.
- Each account's data lives in its own Postgres schema. Customer tables are real tables; fields are real columns.
- Physical names come only from ids (`acct_<hex>`, `t_<hex>`, `f_<hex>`). No customer-typed text is ever placed in SQL text. All values are bound parameters.
- The server enforces access on every read and write. The browser never decides access.
- An id that belongs to another account answers `not_found`, never `forbidden`.
- Online only: no service worker, no offline cache.
- One responsive web app. Every screen works at 360 px wide.
- No limit on the number of users in an account anywhere in code or copy.
- Interface copy says "table", "field" and "record". It never says "schema", "column" or "row".
- Sign-in is email and password with a verified email address.
- Dependencies: latest stable at install time, lockfile committed. No ORM.

## Review Focus

1. **Bad values typed into a field** (letters in a number, 2026-02-30 as a date, a choice not in the list): the save is refused with a message on that field and nothing is stored. Pinned in Task 8.
2. **Two people editing the same record:** the second save is refused with a conflict instead of silently overwriting the first. Pinned in Task 9.
3. **An id from another account** (guessed or pasted table, app or record id): answers as if it does not exist. Pinned in Tasks 5 and 10.
4. **Odd names** (blank, 200 characters, quotes and semicolons, a duplicate differing only in case): blank, over-long and duplicate names are refused with a plain message; punctuation is accepted as a label. Pinned in Task 7.
5. **A table with thousands of records:** the grid loads 50 at a time and never the whole table. Pinned in Tasks 9 and 12.

---

## File Structure

```
package.json                 npm workspaces: shared, server, web, e2e
docker-compose.yml           postgres service on port 5432
shared/src/types.ts          types used by both server and web
server/migrations/001_core.sql
server/src/config.ts         environment parsing
server/src/db.ts             pool, withTransaction
server/src/migrate.ts        runMigrations
server/src/errors.ts         AppError, HTTP mapping
server/src/app.ts            buildApp(deps): FastifyInstance
server/src/main.ts           process entry
server/src/mail/mailer.ts    Mailer, MemoryMailer, ConsoleMailer
server/src/auth/passwords.ts
server/src/auth/service.ts
server/src/auth/routes.ts
server/src/access/context.ts
server/src/access/authorize.ts
server/src/accounts/members.ts
server/src/accounts/routes.ts
server/src/apps/service.ts
server/src/apps/routes.ts
server/src/tenant/names.ts
server/src/tenant/schema.ts
server/src/schema/fieldTypes.ts
server/src/schema/service.ts
server/src/schema/routes.ts
server/src/records/validate.ts
server/src/records/store.ts
server/src/records/routes.ts
server/test/harness.ts       fresh database per test file, signed-in helpers
web/src/api/client.ts
web/src/auth/                AuthProvider, SignUpPage, VerifyPage, SignInPage, AcceptInvitePage
web/src/apps/                AppListPage, AppPage, MembersPanel
web/src/tables/              TablePage, AddFieldDialog, RecordGrid, CellEditor, RecordPage
e2e/smoke.spec.ts
```

## Shared Types (defined in Task 1, used everywhere)

```ts
// shared/src/types.ts
export type FieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export interface FieldDef {
  id: string; tableId: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null; // options: choice only
}
export interface TableDef { id: string; appId: string; name: string; fields: FieldDef[] }
export interface AppDef { id: string; name: string }
export type CellValue = string | number | boolean | null;      // date travels as 'YYYY-MM-DD'
export interface RecordDto {
  id: string; version: number; values: Record<string, CellValue>; // keyed by field id
  createdAt: string; updatedAt: string;
}
export interface Page<T> { items: T[]; nextCursor: string | null }
export type ErrorCode = 'unauthenticated' | 'email_unverified' | 'forbidden'
  | 'not_found' | 'conflict' | 'invalid' | 'rate_limited';
export interface ApiError { error: { code: ErrorCode; message: string; fields?: Record<string, string> } }
export interface Me { userId: string; email: string; accountId: string; accountName: string; isOwner: boolean }
```

HTTP status per code: `unauthenticated` 401, `email_unverified` 403, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422, `rate_limited` 429.

---

### Task 1: Workspace, database connection, health check

**Files:**
- Create: `package.json`, `docker-compose.yml`, `.gitignore`, `README.md`, `shared/package.json`, `shared/src/types.ts`, `server/package.json`, `server/tsconfig.json`, `server/vitest.config.ts`, `server/src/config.ts`, `server/src/db.ts`, `server/src/errors.ts`, `server/src/mail/mailer.ts`, `server/src/app.ts`, `server/src/main.ts`, `server/test/harness.ts`
- Test: `server/test/health.test.ts`

**Interfaces:**
- Produces:
  - `loadConfig(env: NodeJS.ProcessEnv): Config` with `Config { databaseUrl: string; port: number; publicUrl: string; cookieSecure: boolean; devMode: boolean }`; reads `DATABASE_URL`, `PORT` (default 3000), `PUBLIC_URL` and `SHORTLINE_DEV`. `devMode` is true only when `SHORTLINE_DEV=1`; `cookieSecure` is `!devMode`. `PUBLIC_URL` defaults to `http://localhost:5173` only in dev mode; otherwise `loadConfig` throws `PUBLIC_URL is required unless SHORTLINE_DEV=1` when it is unset or empty.
  - `createPool(databaseUrl: string): Pool`; `withTransaction<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T>`
  - `class AppError extends Error { constructor(code: ErrorCode, message: string, fields?: Record<string, string>) }`
  - `interface Mailer { send(msg: { to: string; subject: string; text: string }): Promise<void> }` and `class MemoryMailer implements Mailer { sent: Array<{ to: string; subject: string; text: string }> }`
  - `buildApp(deps: { pool: Pool; mailer: Mailer; config: Config }): FastifyInstance` with an error handler that turns `AppError` into the `ApiError` body and status above, and anything else into 500 `{ error: { code: 'invalid', message: 'Something went wrong' } }` without leaking the cause.
  - `makeHarness(): Promise<Harness>` with `Harness { pool: Pool; app: FastifyInstance; mailer: MemoryMailer; close(): Promise<void> }`. It creates a database named `shortline_test_<random>` using `TEST_DATABASE_URL`, and drops it in `close()`. Later tasks add helpers to it.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/health.test.ts
test('health check reaches the database', async () => {
  const h = await makeHarness();
  const res = await h.app.inject({ method: 'GET', url: '/api/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true });
  await h.close();
});
test('unknown AppError codes map to their status', async () => {
  const h = await makeHarness();
  h.app.get('/boom', async () => { throw new AppError('conflict', 'Taken'); });
  const res = await h.app.inject({ method: 'GET', url: '/boom' });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toEqual({ error: { code: 'conflict', message: 'Taken' } });
  await h.close();
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `docker compose up -d db && npm test -w server -- health`
Expected: FAIL, `makeHarness` is not defined.

- [ ] **Step 3: Create the workspaces and implement the interfaces above**

`docker-compose.yml` runs one `postgres` service with user, password and database all `shortline`. `GET /api/health` runs `select 1` and returns `{ ok: true }`.

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- health`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "chore: workspace, database connection, health check"
```

---

### Task 2: Core schema and migration runner

**Files:**
- Create: `server/migrations/001_core.sql`, `server/src/migrate.ts`
- Modify: `server/test/harness.ts` (run migrations after creating the database)
- Test: `server/test/migrate.test.ts`

**Interfaces:**
- Produces: `runMigrations(pool: Pool): Promise<string[]>` returning the file names it applied this call; applied files are recorded in `public.schema_migrations(name text primary key, applied_at timestamptz)`.

- [ ] **Step 1: Write the failing test**

```ts
test('migrations create the core tables and are safe to rerun', async () => {
  const h = await makeHarness();                       // already ran them once
  const { rows } = await h.pool.query(
    `select table_name from information_schema.tables where table_schema = 'core' order by 1`);
  expect(rows.map(r => r.table_name)).toEqual([
    'accounts', 'app_admins', 'apps', 'email_tokens', 'fields',
    'login_failures', 'sessions', 'tables', 'users']);
  expect(await runMigrations(h.pool)).toEqual([]);
  await h.close();
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- migrate`
Expected: FAIL, `runMigrations` is not defined.

- [ ] **Step 3: Write `001_core.sql` and `runMigrations`**

```sql
create extension if not exists citext;
create schema core;
create table core.accounts (
  id uuid primary key, name text not null, created_at timestamptz not null default now());
create table core.users (
  id uuid primary key, account_id uuid not null references core.accounts on delete cascade,
  email citext not null unique, password_hash text, is_owner boolean not null default false,
  email_verified_at timestamptz, created_at timestamptz not null default now());
create table core.sessions (
  id uuid primary key, user_id uuid not null references core.users on delete cascade,
  token_hash text not null unique, expires_at timestamptz not null);
create table core.email_tokens (
  id uuid primary key, user_id uuid not null references core.users on delete cascade,
  purpose text not null check (purpose in ('verify', 'invite')),
  token_hash text not null unique, expires_at timestamptz not null, used_at timestamptz);
create table core.login_failures (email citext not null, failed_at timestamptz not null default now());
create index on core.login_failures (email, failed_at);
create table core.apps (
  id uuid primary key, account_id uuid not null references core.accounts on delete cascade,
  name text not null, created_at timestamptz not null default now());
create unique index on core.apps (account_id, lower(name));
create table core.app_admins (
  app_id uuid not null references core.apps on delete cascade,
  user_id uuid not null references core.users on delete cascade, primary key (app_id, user_id));
create table core.tables (
  id uuid primary key, app_id uuid not null references core.apps on delete cascade,
  name text not null, created_at timestamptz not null default now());
create unique index on core.tables (app_id, lower(name));
create table core.fields (
  id uuid primary key, table_id uuid not null references core.tables on delete cascade,
  name text not null, type text not null check (type in ('text','number','date','checkbox','choice')),
  required boolean not null default false, position integer not null, options jsonb);
create unique index on core.fields (table_id, lower(name));
```

`runMigrations` applies each unapplied file in `server/migrations` in name order, one transaction per file.

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- migrate`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: core schema and migration runner"
```

---

### Task 3: Physical names and the per-account schema

**Files:**
- Create: `server/src/tenant/names.ts`, `server/src/tenant/schema.ts`
- Test: `server/test/tenant.test.ts`

**Interfaces:**
- Produces:
  - `schemaName(accountId: string): string`, `tableName(tableId: string): string`, `columnName(fieldId: string): string`: prefix `acct_`, `t_`, `f_` plus the UUID's 32 lowercase hex digits. Each throws `Error('not a uuid')` for any input that is not a canonical UUID.
  - `quoteIdent(name: string): string`: wraps in double quotes; throws unless the name matches `/^[a-z_][a-z0-9_]{0,62}$/`.
  - `qualified(accountId: string, tableId: string): string` returning `"acct_…"."t_…"`.
  - `createTenantSchema(client: PoolClient, accountId: string): Promise<void>`

- [ ] **Step 1: Write the failing test**

```ts
const id = '0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
test('names are built from ids only', () => {
  expect(schemaName(id)).toBe('acct_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(tableName(id)).toBe('t_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(columnName(id)).toBe('f_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(() => tableName('x"; drop schema core; --')).toThrow('not a uuid');
  expect(() => quoteIdent('Robert"); drop')).toThrow();
  expect(quoteIdent('t_abc')).toBe('"t_abc"');
});
test('createTenantSchema makes an empty schema', async () => {
  const h = await makeHarness();
  await withTransaction(h.pool, c => createTenantSchema(c, id));
  const { rowCount } = await h.pool.query(
    `select 1 from information_schema.schemata where schema_name = $1`, [schemaName(id)]);
  expect(rowCount).toBe(1);
  await h.close();
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- tenant`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the six functions in the two files**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- tenant`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: id-derived physical names and per-account schema"
```

---

### Task 4: Sign-up, email verification, sign-in

**Files:**
- Create: `server/src/auth/passwords.ts`, `server/src/auth/service.ts`, `server/src/auth/routes.ts`
- Modify: `server/src/mail/mailer.ts` (add `ConsoleMailer`), `server/src/main.ts` (use `ConsoleMailer`), `server/src/app.ts` (register routes and the session hook), `server/test/harness.ts` (add `signUpVerified`)
- Test: `server/test/auth.test.ts`

**Interfaces:**
- Consumes: `createTenantSchema`, `withTransaction`, `AppError`.
- Produces:
  - `class ConsoleMailer extends MemoryMailer`: logs each message and keeps it in `sent`.
  - `hashPassword(plain: string): Promise<string>` and `verifyPassword(hash: string, plain: string): Promise<boolean>` using argon2id.
  - `signUp(deps, input: { email: string; password: string; accountName: string }): Promise<{ userId: string; accountId: string }>`: creates the account, its schema, and the owner in one transaction, then mails a link `${publicUrl}/verify?token=<token>`.
  - `verifyEmail(deps, token: string): Promise<void>`; `logIn(deps, email: string, password: string): Promise<{ token: string }>`; `logOut(deps, token: string): Promise<void>`; `getSessionUser(pool: Pool, token: string | undefined): Promise<Me | null>`.
  - Routes: `POST /api/auth/signup`, `POST /api/auth/verify`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me`.
  - A Fastify decorator `request.me: Me` set by a `requireUser` pre-handler that throws `unauthenticated` when there is no valid session.
  - Harness: `signUpVerified(email?: string, accountName?: string): Promise<{ userId: string; accountId: string; cookie: string }>`.
- Fixed values: password minimum 10 characters; session cookie `sl_session`, `HttpOnly`, `SameSite=Lax`, `Secure` when `cookieSecure`, 30-day expiry; tokens are 32 random bytes, base64url, stored as SHA-256 hex; verify tokens last 24 hours; 10 failed sign-ins for one email within 15 minutes returns `rate_limited`.
- Fixed copy: wrong email or password, both: `Email or password is incorrect`. Unverified: `Check your email to verify your address first`. Duplicate email on sign-up: `conflict`, `An account with that email already exists`. Short password: `invalid`, `fields.password = 'Use at least 10 characters'`.

- [ ] **Step 1: Write the failing tests**

```ts
test('sign up, verify, sign in, read /api/me', async () => {
  const h = await makeHarness();
  const body = { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Calaway Farms' };
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: body })).statusCode).toBe(201);
  const early = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: body });
  expect(early.json().error.code).toBe('email_unverified');
  const token = new URL(h.mailer.sent[0].text.match(/https?:\S+/)![0]).searchParams.get('token');
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } })).statusCode).toBe(204);
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: body });
  const cookie = login.headers['set-cookie'] as string;
  expect(cookie).toMatch(/^sl_session=.+HttpOnly/);
  const me = await h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  expect(me.json()).toMatchObject({ email: 'ben@example.com', accountName: 'Calaway Farms', isOwner: true });
  await h.close();
});
test('wrong password and unknown email give the same answer', async () => { /* both 401, message 'Email or password is incorrect' */ });
test('a verify token works once', async () => { /* second use: 422 invalid */ });
test('the eleventh failed sign-in in 15 minutes is rate limited', async () => { /* 429 */ });
test('passwords under 10 characters are refused', async () => { /* 422, fields.password */ });
test('email match ignores case', async () => { /* sign up Ben@Example.com, sign in ben@example.com */ });
test('/api/me without a session is 401', async () => {});
```

Write each commented test out in full with the status and message named in its comment.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- auth`
Expected: FAIL, routes return 404.

- [ ] **Step 3: Implement the mailer, password functions, service and routes**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- auth`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: sign-up, email verification, sessions"
```

---

### Task 5: The access check

**Files:**
- Create: `server/src/access/context.ts`, `server/src/access/authorize.ts`
- Test: `server/test/access.test.ts`

**Interfaces:**
- Produces:

```ts
export type Role = 'owner' | 'admin';
export interface AccessContext { userId: string; accountId: string; appId: string; role: Role }
export type Action = 'view' | 'add' | 'change' | 'delete' | 'design';
export interface SqlFragment { sql: string; params: unknown[] }   // '?' placeholders
export interface Decision {
  allowed: boolean;
  hiddenFieldIds: ReadonlySet<string>;
  readOnlyFieldIds: ReadonlySet<string>;
  recordFilter: SqlFragment | null;
}
export type Authorize = (ctx: AccessContext, action: Action, tableId: string | null) => Promise<Decision>;
export const authorize: Authorize;
export function resolveAppContext(pool: Pool, me: Me, appId: string): Promise<AccessContext>;
export function resolveTableContext(pool: Pool, me: Me, tableId: string):
  Promise<{ ctx: AccessContext; table: TableDef }>;
```

- Rules: the account owner gets role `owner` on every app in the account. A user listed in `core.app_admins` gets `admin`. A user in the same account with neither is refused `forbidden`, message `You don't have access to this app`. An app or table in another account, or one that does not exist, or a malformed id, is `not_found`. In stage 1 `authorize` returns `allowed: true`, empty sets and a null filter for both roles and every action.

- [ ] **Step 1: Write the failing tests**

```ts
test('owner resolves as owner', async () => { /* role === 'owner' */ });
test('app admin resolves as admin', async () => { /* insert into core.app_admins, role === 'admin' */ });
test('same-account user who is not an admin is forbidden', async () => {
  await expect(resolveAppContext(h.pool, member, appId)).rejects.toMatchObject({ code: 'forbidden' });
});
test('an app in another account looks like it does not exist', async () => {
  await expect(resolveAppContext(h.pool, otherAccountOwner, appId)).rejects.toMatchObject({ code: 'not_found' });
});
test('a malformed id is not_found, not a database error', async () => {
  await expect(resolveAppContext(h.pool, owner, 'not-a-uuid')).rejects.toMatchObject({ code: 'not_found' });
});
test('authorize allows every action for owner and admin', async () => {
  const d = await authorize({ userId, accountId, appId, role: 'admin' }, 'delete', tableId);
  expect(d).toEqual({ allowed: true, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null });
});
```

Insert the app, table and second user rows directly with SQL in these tests; their services arrive in Tasks 6 and 7.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- access`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `context.ts` and `authorize.ts`**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- access`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: access context and authorize decision"
```

---

### Task 6: Apps, invitations and app admins

**Files:**
- Create: `server/src/apps/service.ts`, `server/src/apps/routes.ts`, `server/src/accounts/members.ts`, `server/src/accounts/routes.ts`
- Modify: `server/src/app.ts`, `server/test/harness.ts` (add `invitedMember(ownerCookie, email): Promise<{ userId: string; cookie: string }>`)
- Test: `server/test/apps.test.ts`, `server/test/members.test.ts`

**Interfaces:**
- Consumes: `request.me`, `resolveAppContext`, `authorize`, `Mailer`.
- Produces:
  - `validateName(raw: unknown, what: 'App' | 'Table' | 'Field'): string`, exported from `server/src/apps/service.ts`: trims; refuses empty with `invalid`, `fields.name = '<what> name can't be blank'`; refuses over 80 characters with `fields.name = 'Keep the name under 80 characters'`; otherwise returns the trimmed name unchanged.
  - Routes: `GET /api/apps` returns `AppDef[]` the caller can open; `POST /api/apps { name }` (owner only, 201); `PATCH /api/apps/:appId { name }`; `DELETE /api/apps/:appId` (owner only).
  - `GET /api/account/members` returns `Array<{ userId: string; email: string; isOwner: boolean; pending: boolean }>`; `POST /api/account/invites { email }` (owner only) mails `${publicUrl}/accept-invite?token=<token>`, token lasts 7 days; `POST /api/auth/accept-invite { token, password }` sets the password, marks the email verified and returns a session cookie.
  - `PUT /api/apps/:appId/admins/:userId` and `DELETE` of the same path (owner only; the user must be in the same account, else `not_found`).
- Fixed copy: duplicate app name: `conflict`, `An app named "<name>" already exists`. Non-owner creating an app: `forbidden`, `Only the account owner can create apps`.

- [ ] **Step 1: Write the failing tests**

```ts
test('owner creates, renames, lists and deletes an app', async () => {});
test('duplicate app name differing only in case is a conflict', async () => {
  // 'Shop' then 'shop' → 409, message 'An app named "shop" already exists'
});
test('blank and 81-character names are refused', async () => { /* 422, fields.name as specified */ });
test('an invited member accepts, signs in, and sees no apps until made an admin', async () => {
  // GET /api/apps → [] ; after PUT admins → [{ id, name: 'Shop' }]
});
test('a member cannot create apps or invite people', async () => { /* both 403 */ });
test('an owner cannot make a user from another account an admin', async () => { /* 404 */ });
test('an invite token cannot be used twice', async () => { /* 422 */ });
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- apps members`
Expected: FAIL, routes return 404.

- [ ] **Step 3: Implement the services and routes**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- apps members`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: apps, invitations, app admins"
```

---

### Task 7: Tables and fields

**Files:**
- Create: `server/src/schema/fieldTypes.ts`, `server/src/schema/service.ts`, `server/src/schema/routes.ts`
- Modify: `server/src/app.ts`, `server/src/apps/service.ts` (app delete drops its record tables through `deleteTable`)
- Test: `server/test/schema.test.ts`

**Interfaces:**
- Consumes: `resolveAppContext`, `resolveTableContext`, `authorize` (action `'design'`), `qualified`, `columnName`, `quoteIdent`, `validateName`, `withTransaction`.
- Produces:
  - `PG_TYPE: Record<FieldType, string>` = `{ text: 'text', number: 'numeric(21,6)', date: 'date', checkbox: 'boolean not null default false', choice: 'text' }`.
  - `createTable(pool, ctx, name: string): Promise<TableDef>`; `renameTable(pool, ctx, tableId, name): Promise<TableDef>`; `deleteTable(pool, ctx, tableId): Promise<void>`; `getTable(pool, tableId): Promise<TableDef | null>`; `listTables(pool, appId): Promise<TableDef[]>`.
  - `addField(pool, ctx, tableId, input: { name: string; type: FieldType; required?: boolean; options?: string[] }): Promise<FieldDef>`; `updateField(pool, ctx, fieldId, patch: { name?: string; required?: boolean; options?: string[] }): Promise<FieldDef>`; `deleteField(pool, ctx, fieldId): Promise<void>`.
  - Routes: `GET /api/apps/:appId/tables`, `POST /api/apps/:appId/tables { name }`, `PATCH /api/tables/:tableId`, `DELETE /api/tables/:tableId`, `POST /api/tables/:tableId/fields`, `PATCH /api/fields/:fieldId`, `DELETE /api/fields/:fieldId`.
- A new record table is created as:

```sql
create table "acct_…"."t_…" (
  id bigint generated always as identity primary key,
  version integer not null default 1,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid not null, updated_by uuid not null);
```

- Rules: the metadata row and the DDL commit in one transaction. A field's column is nullable except checkbox. `required` is enforced when saving records, never as `NOT NULL`, so existing blank records stay valid. New fields take the next `position`. At most 200 fields per table: `invalid`, `A table can have up to 200 fields`. Choice needs 1 to 100 options, each 1 to 80 characters after trimming, unique ignoring case; `options` on any other type is `invalid`. A `type` key in a field patch is `invalid`, `A field's type can't be changed`. Removing a choice option leaves existing record values untouched.
- Fixed copy: `A table named "<name>" already exists`; `A field named "<name>" already exists`.

- [ ] **Step 1: Write the failing tests**

```ts
test('creating a table makes a real table in the account schema', async () => {
  const t = await createTable(h.pool, ctx, 'Equipment');
  const cols = await columnsOf(h.pool, ctx.accountId, t.id);
  expect(cols).toEqual(['id', 'version', 'created_at', 'updated_at', 'created_by', 'updated_by']);
});
test('each field type gets its column type', async () => {
  // text→text, number→numeric, date→date, checkbox→boolean, choice→text  (information_schema.columns.data_type)
});
test('names with quotes and semicolons are stored as labels', async () => {
  const t = await createTable(h.pool, ctx, `Robert"); drop schema core; --`);
  const f = await addField(h.pool, ctx, t.id, { name: `it's "odd"; ok`, type: 'text' });
  expect((await getTable(h.pool, t.id))!.fields[0].name).toBe(`it's "odd"; ok`);
  expect(f.name).toBe(`it's "odd"; ok`);
});
test('duplicate table and field names differing only in case are conflicts', async () => {});
test('blank and 81-character table and field names are refused', async () => {});
test('choice needs options; other types refuse them', async () => {});
test('a field type cannot be changed', async () => {});
test('deleting a field drops its column and leaves the others', async () => {});
test('a failed field add leaves no metadata row and no column', async () => {
  // second field with a duplicate name: count of core.fields and of columns both unchanged
});
test('deleting a table drops the real table', async () => {});
test('deleting an app drops its record tables', async () => {});
test('design routes are forbidden to a non-admin member and 404 across accounts', async () => {});
```

`columnsOf` is a test helper that reads `information_schema.columns` for the table in order.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- schema`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `fieldTypes.ts`, the service and the routes**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- schema`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: tables and fields backed by real tables and columns"
```

---

### Task 8: Checking values before they are saved

**Files:**
- Create: `server/src/records/validate.ts`
- Test: `server/test/validate.test.ts`

**Interfaces:**
- Produces:

```ts
export type Validated =
  | { ok: true; values: Record<string, string | boolean | null> }   // keyed by field id, ready to bind
  | { ok: false; fields: Record<string, string> };                  // field id → message
export function validateRecordInput(
  fields: FieldDef[], input: Record<string, unknown>, mode: 'create' | 'update',
  readOnlyFieldIds: ReadonlySet<string>): Validated;
```

- Rules, by type:
  - text: a string of at most 10,000 characters; `''` becomes `null`. Else `Enter text` or `Keep this under 10,000 characters`.
  - number: a finite JSON number with absolute value under 1e15, rounded to 6 decimal places; or a string matching `/^-?\d{1,15}(\.\d{1,6})?$/`. Returned as a plain decimal string for `numeric`. Else `Enter a number`.
  - date: a string `YYYY-MM-DD` that is a real calendar date. Else `Enter a real date`.
  - checkbox: `true` or `false`; `null` becomes `false`. Else `Choose yes or no`.
  - choice: a string equal to one of the field's options. Else `Pick one of the listed choices`.
  - `null` is accepted for any non-required field.
- Required: on `create`, a required non-checkbox field that is missing or null gets `This field is required`. On `update`, only fields present in `input` are checked.
- A key that is not one of the table's field ids gets `Unknown field`. A key in `readOnlyFieldIds` gets `You can't change this field`.
- All problems are reported together, not just the first.

- [ ] **Step 1: Write the failing tests**

```ts
const F = (id: string, type: FieldType, extra: Partial<FieldDef> = {}): FieldDef =>
  ({ id, tableId: 't', name: id, type, required: false, position: 0, options: null, ...extra });
const fields = [F('n', 'number'), F('d', 'date'), F('c', 'choice', { options: ['Active', 'Sold'] }),
  F('x', 'text', { required: true }), F('b', 'checkbox')];

test.each([
  [{ x: 'a', n: 'abc' }, { n: 'Enter a number' }],
  [{ x: 'a', n: 1e16 }, { n: 'Enter a number' }],
  [{ x: 'a', d: '2026-02-30' }, { d: 'Enter a real date' }],
  [{ x: 'a', d: '02/03/2026' }, { d: 'Enter a real date' }],
  [{ x: 'a', c: 'active' }, { c: 'Pick one of the listed choices' }],
  [{ x: 'a', b: 'yes' }, { b: 'Choose yes or no' }],
  [{ x: '' }, { x: 'This field is required' }],
  [{}, { x: 'This field is required' }],
  [{ x: 'a', zz: 1 }, { zz: 'Unknown field' }],
  [{ x: 'a', n: 'abc', d: 'nope' }, { n: 'Enter a number', d: 'Enter a real date' }],
])('create %j is refused with %j', (input, expected) => {
  expect(validateRecordInput(fields, input, 'create', new Set())).toEqual({ ok: false, fields: expected });
});
test('good values come back ready to store', () => {
  expect(validateRecordInput(fields, { x: 'JD 8245R', n: 2019, d: '2024-02-29', c: 'Sold', b: true }, 'create', new Set()))
    .toEqual({ ok: true, values: { x: 'JD 8245R', n: '2019', d: '2024-02-29', c: 'Sold', b: true } });
});
test('update checks only the fields sent', () => {
  expect(validateRecordInput(fields, { n: 5 }, 'update', new Set())).toEqual({ ok: true, values: { n: '5' } });
});
test('update cannot blank a required field', () => {
  expect(validateRecordInput(fields, { x: null }, 'update', new Set()))
    .toEqual({ ok: false, fields: { x: 'This field is required' } });
});
test('read-only fields are refused', () => {
  expect(validateRecordInput(fields, { n: 5 }, 'update', new Set(['n'])))
    .toEqual({ ok: false, fields: { n: "You can't change this field" } });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- validate`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `validateRecordInput`**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- validate`
Expected: PASS, 14 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: record value validation"
```

---

### Task 9: The record store

**Files:**
- Create: `server/src/records/store.ts`
- Test: `server/test/store.test.ts`

**Interfaces:**
- Consumes: `Authorize`, `Decision`, `AccessContext`, `TableDef`, `validateRecordInput`, `qualified`, `columnName`, `quoteIdent`.
- Produces:

```ts
export interface ListOptions { limit?: number; cursor?: string; sort?: string; dir?: 'asc' | 'desc' } // sort: field id or 'id'
export class RecordStore {
  constructor(pool: Pool, authorize: Authorize);
  list(ctx: AccessContext, table: TableDef, opts: ListOptions): Promise<Page<RecordDto>>;
  get(ctx: AccessContext, table: TableDef, id: string): Promise<RecordDto>;
  create(ctx: AccessContext, table: TableDef, input: Record<string, unknown>): Promise<RecordDto>;
  update(ctx: AccessContext, table: TableDef, id: string, version: number, input: Record<string, unknown>): Promise<RecordDto>;
  delete(ctx: AccessContext, table: TableDef, id: string): Promise<void>;
}
```

- Rules:
  - Every method calls `authorize` first with `view`, `view`, `add`, `change`, `delete` in that order of methods. `allowed: false` throws `forbidden`, `You don't have access to this table`.
  - `hiddenFieldIds` are left out of every returned `values`, are never selected, and cannot be used as `sort` (`invalid`). `readOnlyFieldIds` go to `validateRecordInput`. `recordFilter` is ANDed into the `WHERE` of list, get, update and delete, with its `?` placeholders renumbered; a record outside the filter is `not_found`.
  - `limit` defaults to 50 and is capped at 200. Paging is keyset on `(sort column, id)` with blanks last; `nextCursor` is an opaque base64url string, `null` on the last page. A malformed cursor is `invalid`.
  - `update` runs `... where id = $n and version = $m`, sets `version = version + 1`, `updated_at = now()`, `updated_by`. When no row matches: if the record exists, `conflict`, `Someone else changed this record. Reload to see their changes.`; otherwise `not_found`.
  - A record id that is not a positive integer is `not_found`.
  - A validation failure throws `invalid`, `Some fields need attention`, with the `fields` map.
  - Number values are returned as JSON numbers; dates as `YYYY-MM-DD` strings.

- [ ] **Step 1: Write the failing tests**

```ts
test('create then get round-trips every field type', async () => {
  const r = await store.create(ctx, table, { [name]: 'JD 8245R', [year]: 2019, [bought]: '2020-03-14', [running]: true, [status]: 'Active' });
  expect(r.version).toBe(1);
  expect((await store.get(ctx, table, r.id)).values).toEqual(
    { [name]: 'JD 8245R', [year]: 2019, [bought]: '2020-03-14', [running]: true, [status]: 'Active' });
});
test('a bad value stores nothing', async () => {
  await expect(store.create(ctx, table, { [name]: 'x', [year]: 'abc' }))
    .rejects.toMatchObject({ code: 'invalid', fields: { [year]: 'Enter a number' } });
  expect((await store.list(ctx, table, {})).items).toHaveLength(0);
});
test('the second of two edits from the same version is a conflict', async () => {
  const r = await store.create(ctx, table, { [name]: 'Swather' });
  await store.update(ctx, table, r.id, 1, { [year]: 2011 });
  await expect(store.update(ctx, table, r.id, 1, { [year]: 2012 })).rejects.toMatchObject({
    code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
  expect((await store.get(ctx, table, r.id)).values[year]).toBe(2011);
});
test('120 records page as 50, 50, 20 with no repeats', async () => {
  // insert 120; follow nextCursor; collect ids; expect sizes [50, 50, 20], 120 unique ids, last nextCursor null
});
test('limit above 200 is capped at 200', async () => {});
test('sorting by a field puts blanks last and stays stable across pages', async () => {});
test('a record id from another table or a non-number id is not_found', async () => {});
test('a decision with a hidden field never returns it', async () => {
  const hiding: Authorize = async () => ({ allowed: true, hiddenFieldIds: new Set([year]), readOnlyFieldIds: new Set(), recordFilter: null });
  const s = new RecordStore(h.pool, hiding);
  const r = await s.create(ctx, table, { [name]: 'Baler' });
  expect(Object.keys(r.values)).not.toContain(year);
  await expect(s.list(ctx, table, { sort: year })).rejects.toMatchObject({ code: 'invalid' });
});
test('a decision with a record filter hides other records from list, get, update and delete', async () => {
  // filter: { sql: `${quoteIdent(columnName(status))} = ?`, params: ['Active'] }; a 'Sold' record is not_found everywhere
});
test('a denied decision is forbidden for every method', async () => {});
test('delete removes the record', async () => {});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- store`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `RecordStore`**

- [ ] **Step 4: Run the tests**

Run: `npm test -w server -- store`
Expected: PASS, 11 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: record store with access decisions, paging and conflict detection"
```

---

### Task 10: Record routes

**Files:**
- Create: `server/src/records/routes.ts`
- Modify: `server/src/app.ts`
- Test: `server/test/records.routes.test.ts`

**Interfaces:**
- Consumes: `RecordStore`, `resolveTableContext`, `authorize`, `request.me`.
- Produces:
  - `GET /api/tables/:tableId` returns `TableDef`.
  - `GET /api/tables/:tableId/records?limit&cursor&sort&dir` returns `Page<RecordDto>`.
  - `POST /api/tables/:tableId/records { values }` returns 201 `RecordDto`.
  - `GET /api/tables/:tableId/records/:id` returns `RecordDto`.
  - `PATCH /api/tables/:tableId/records/:id { version, values }` returns `RecordDto`.
  - `DELETE /api/tables/:tableId/records/:id` returns 204.

- [ ] **Step 1: Write the failing tests**

```ts
test('full record lifecycle over HTTP', async () => { /* POST 201, GET list has 1, PATCH bumps version to 2, DELETE 204, list empty */ });
test('a bad value answers 422 with the field message', async () => {
  // body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [yearId]: 'Enter a number' } } }
});
test('a stale version answers 409', async () => {});
test('another account gets 404 for the table and for its records', async () => {
  // second signUpVerified(); GET table, GET list, POST, PATCH, DELETE all → 404
});
test('no session answers 401 on every record route', async () => {});
test('a same-account member who is not an app admin gets 403', async () => {});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- records.routes`
Expected: FAIL, routes return 404.

- [ ] **Step 3: Implement the routes**

- [ ] **Step 4: Run the whole server suite**

Run: `npm test -w server`
Expected: PASS, every test file.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: record routes"
```

---

### Task 11: Web app shell, sign-in screens, app list

**Files:**
- Create: `web/package.json`, `web/vite.config.ts`, `web/index.html`, `web/src/main.tsx`, `web/src/api/client.ts`, `web/src/auth/AuthProvider.tsx`, `web/src/auth/SignUpPage.tsx`, `web/src/auth/VerifyPage.tsx`, `web/src/auth/SignInPage.tsx`, `web/src/auth/AcceptInvitePage.tsx`, `web/src/apps/AppListPage.tsx`, `web/src/apps/MembersPanel.tsx`, `web/src/styles.css`
- Test: `web/src/api/client.test.ts`, `web/src/auth/SignInPage.test.tsx`, `web/src/apps/AppListPage.test.tsx`

**Interfaces:**
- Consumes: every route from Tasks 4, 6, 7 and 10; the shared types.
- Produces:
  - `api<T>(method: string, path: string, body?: unknown): Promise<T>`; sends cookies, parses JSON, and throws `ApiFailure` (`{ code: ErrorCode; message: string; fields?: Record<string, string> }`) on a non-2xx answer. A network failure throws `ApiFailure` with code `'invalid'` and message `Can't reach Shortline. Check your connection and try again.`
  - `useAuth(): { me: Me | null; loading: boolean; signIn(email, password): Promise<void>; signOut(): Promise<void> }`
  - Routes: `/signup`, `/verify`, `/signin`, `/accept-invite`, `/` (app list), `/apps/:appId` and `/tables/:tableId` (Task 12), `/tables/:tableId/records/:id` (Task 12). Any other route while signed out redirects to `/signin`.
  - The Vite dev server proxies `/api` to `http://localhost:3000`.
- Screens: sign-up asks for business name, email and password, then shows `Check your email for a link to finish signing up.` The app list shows each app as a large tappable card, plus `New app` for the owner only. `MembersPanel`, owner only, lists members, invites by email, and toggles each member as admin of a chosen app.
- Layout: one column under 640 px; inputs at least 44 px tall and 16 px text, so phones do not zoom on focus.

- [ ] **Step 1: Write the failing tests**

```tsx
test('api throws ApiFailure with the server message', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'conflict', message: 'An app named "Shop" already exists' } }), { status: 409 });
  await expect(api('POST', '/api/apps', { name: 'Shop' })).rejects.toMatchObject({ code: 'conflict', message: 'An app named "Shop" already exists' });
});
test('api reports a lost connection in plain words', async () => {
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/me')).rejects.toMatchObject({ message: "Can't reach Shortline. Check your connection and try again." });
});
test('sign-in shows the server message on failure', async () => { /* 'Email or password is incorrect' visible */ });
test('the app list shows apps and hides New app from non-owners', async () => {});
test('creating an app with a taken name shows the conflict message by the name box', async () => {});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web`
Expected: FAIL, modules not found.

- [ ] **Step 3: Build the shell, client, auth screens and app list**

- [ ] **Step 4: Run the tests**

Run: `npm test -w web`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: web shell, sign-in screens, app list"
```

---

### Task 12: Table builder, grid and record page

**Files:**
- Create: `web/src/apps/AppPage.tsx`, `web/src/tables/TablePage.tsx`, `web/src/tables/AddFieldDialog.tsx`, `web/src/tables/RecordGrid.tsx`, `web/src/tables/CellEditor.tsx`, `web/src/tables/RecordPage.tsx`, `web/src/tables/useRecords.ts`
- Test: `web/src/tables/AddFieldDialog.test.tsx`, `web/src/tables/CellEditor.test.tsx`, `web/src/tables/RecordGrid.test.tsx`

**Interfaces:**
- Consumes: `api`, the shared types, the table, field and record routes.
- Produces:
  - `useRecords(tableId: string, sort: { fieldId: string | 'id'; dir: 'asc' | 'desc' })`: an infinite query over `GET /records` with `limit=50`, exposing `records`, `hasMore`, `loadMore()`, `create(values)`, `update(id, version, values)`, `remove(id)`.
  - `<CellEditor field={FieldDef} value={CellValue} error={string | undefined} onCommit={(v: CellValue) => void} />`: text input for text; `inputMode="decimal"` for number; `type="date"` for date; a checkbox for checkbox; a select with a blank first option for choice.
- Behavior:
  - `AppPage` lists the app's tables as cards with `New table`.
  - `TablePage` shows the table name (tap to rename), `Add field`, `New record`, and the grid.
  - `AddFieldDialog` asks for a name and one of five kinds labelled `Text`, `Number`, `Date`, `Checkbox`, `Choice list`; `Choice list` shows a one-per-line options box; a `Required` switch for all but checkbox.
  - `RecordGrid` renders one header per field in `position` order. Tapping a header sorts by it, tapping again reverses. A cell edit saves on blur or Enter with the record's current `version`. A field error from the server shows under that cell and the cell keeps the typed text. On `conflict` the grid shows the server message with a `Reload` button and does not retry.
  - The grid requests 50 records and shows `Load more` while `hasMore`; it never requests without `limit`.
  - Under 640 px the grid scrolls sideways with the first field pinned, and tapping a record opens `RecordPage`: every field stacked in one column with `Save` and `Delete`.
  - Deleting a field, table or record asks first: `Delete "<name>"? This can't be undone.`

- [ ] **Step 1: Write the failing tests**

```tsx
test('choice list needs at least one option before Save enables', async () => {});
test('number cells use the decimal keypad and commit a number', async () => {
  render(<CellEditor field={numberField} value={null} error={undefined} onCommit={onCommit} />);
  const input = screen.getByRole('textbox');
  expect(input).toHaveAttribute('inputmode', 'decimal');
  await userEvent.type(input, '2019{Enter}');
  expect(onCommit).toHaveBeenCalledWith(2019);
});
test('a server field error shows under the cell and keeps what was typed', async () => {
  // PATCH answers 422 { fields: { [yearId]: 'Enter a number' } }; 'Enter a number' visible; input still shows 'abc'
});
test('a conflict shows the message and a Reload button, and does not resend', async () => {
  // PATCH answers 409; exactly one PATCH call; text 'Someone else changed this record. Reload to see their changes.'
});
test('the grid asks for 50 and loads the next page on demand', async () => {
  // first request URL contains 'limit=50'; 50 rows shown; click 'Load more'; second request carries the cursor; 100 rows shown
});
test('deleting a record asks first', async () => {});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- tables`
Expected: FAIL, modules not found.

- [ ] **Step 3: Build the pages and components**

- [ ] **Step 4: Run the tests**

Run: `npm test -w web`
Expected: PASS, all web tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: table builder, record grid, record page"
```

---

### Task 13: End-to-end check and run instructions

**Files:**
- Create: `e2e/package.json`, `e2e/playwright.config.ts`, `e2e/smoke.spec.ts`
- Modify: `server/src/app.ts` (only when `Config.devMode` is true, that is `SHORTLINE_DEV=1`, `GET /api/dev/last-email?to=<email>` returns the last entry in `deps.mailer.sent` for that address, or 404 when there is none or the mailer keeps no `sent` list; without dev mode the route is not registered), `README.md`, root `package.json` (scripts `dev`, `test`, `e2e`)
- Test: `e2e/smoke.spec.ts`, `server/test/dev-route.test.ts`

**Interfaces:**
- Consumes: the whole running system.
- Produces: `npm run dev` starts Postgres, runs migrations, and serves the API on 3000 and the web app on 5173. `npm test` runs server and web suites. `npm run e2e` runs Playwright against a fresh database, in a desktop project and a 360 x 740 phone project.

- [ ] **Step 1: Write the failing tests**

```ts
// e2e/smoke.spec.ts
test('sign up, build the Equipment table, add and edit a record', async ({ page, request }) => {
  const email = `owner+${Date.now()}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Business name').fill('Calaway Farms');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse 1');
  await page.getByRole('button', { name: 'Sign up' }).click();
  const mail = await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json();
  await page.goto(mail.text.match(/https?:\S+/)[0]);
  // sign in; New app 'Shop'; New table 'Equipment';
  // add fields: Name (Text, required), Year (Number), Purchased (Date), Running (Checkbox), Status (Choice list: Active, Sold)
  // New record: Name 'JD 8245R', Year 2019, Status 'Active'; edit Year to 2020
  await page.reload();
  await expect(page.getByText('JD 8245R')).toBeVisible();
  await expect(page.getByText('2020')).toBeVisible();
});
```

```ts
// server/test/dev-route.test.ts
test('the dev email route is absent unless dev mode is on', async () => {
  // buildApp with a config built without SHORTLINE_DEV=1 (devMode false) → GET /api/dev/last-email is 404
});
```

Write the commented steps of the smoke test out in full using roles and labels from Tasks 11 and 12.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm run e2e`
Expected: FAIL, no `e2e` script.

- [ ] **Step 3: Add the dev route, the scripts, the Playwright config and the README**

The README covers: what Shortline is in two sentences, prerequisites (Node 24+, Docker), `npm install`, `npm run dev`, `npm test`, `npm run e2e`, and where the spec and plans live.

- [ ] **Step 4: Run everything**

Run: `npm test && npm run e2e`
Expected: PASS: every server and web test, and the smoke test in both the desktop and phone projects.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: end-to-end smoke check; docs: run instructions"
```

---

## Done When

- `npm test && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a phone-sized screen a new user can sign up, verify, create "Shop", build "Equipment" with the five field kinds, add a record, edit it, and see it after a reload.
- A second account cannot see or change anything in the first, by any route.
