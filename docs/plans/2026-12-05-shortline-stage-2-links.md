# Shortline Stage 2 (Links, Lookups, Rollups) Implementation Plan

**Goal:** A customer can link a work order to a piece of equipment, show the equipment's serial number on the work order, show each machine's work order count and total cost, and open a machine to see its work orders and add another, from a phone or a desktop, with every read and write still passing through `RecordStore` and its access `Decision`.

**Architecture:** Three new field types. A link field is a real `bigint` column with a foreign key to the target table, so Postgres keeps links honest. Lookup and rollup fields have no column: the record store builds them at read time as correlated subqueries, from id-derived names only, inside a wrapped list query that keeps stage 1's keyset paging working when the sort key is computed. The related tables' own `view` decisions apply inside those subqueries, so a hidden field cannot leak through a link. The web app gains a link search picker, read-only computed cells, and a linked-records list on the parent's record page.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No new dependencies.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 2 scope against the spec:** build-order item 2: link fields, lookups, rollups, and linked-record lists on a record page. Formula fields get their own plan next. Attachments arrive with forms in stage 3. Many-to-many links are out of scope for version one. Tasks 1 to 3 close the stage 1 carry-over items listed under "Stage 2, before link fields" in `docs/notes/stage-1-carryover.md`; the "tenant table base-shape migrations" item there is not part of this stage and moves to "Before real users" in Task 14.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No new dependencies in this stage; the lockfile stays committed.
- Each account's data lives in its own Postgres schema. Customer tables are real tables. Plain fields and link fields are real columns; lookup and rollup fields have no column.
- Physical names come only from ids, through `server/src/tenant/names.ts`: schemas `acct_<hex>`, tables `t_<hex>`, columns and output aliases `f_<hex>`, link label aliases `l_<hex>`, link constraints `k_<hex>`, link indexes `i_<hex>`. No customer-typed text is ever placed in SQL text. All values are bound parameters; record filter fragments go through `Params.fragment`, which renumbers their `?` placeholders.
- The server enforces access on every read and write. The browser never decides access. Every record read and write goes through `RecordStore` and the `Decision` from `authorize`; labels, lookups and rollups also apply the related table's own `view` decision.
- An id in a request path that belongs to another account answers `not_found`, never `forbidden`. An id inside a request body (field settings, a link value) that is not in this app gets the same field message whether it is missing, in another app, or in another account.
- Online only: no service worker, no offline cache.
- One responsive web app. Every screen works at 360 px wide and the page never scrolls sideways; only the grid's own box may. Under 640 px the grid is read-only and a tap on a row opens its record.
- Interface copy says "table", "field" and "record". It never says "schema", "column" or "row".
- No limit on the number of users in an account anywhere in code or copy.
- Lock order for design changes is app row, then table row, then field row. A field operation that touches two tables locks both `core.tables` rows in id order. A design change that alters a linking table first locks the linked (target) record table `in share row exclusive mode`, then alters the linking table.
- Development-only behavior exists only when `SHORTLINE_DEV=1`.
- A failed cell save stays marked `Not saved` until it is saved or the grid reloads.
- Calculated values (lookup and rollup) are never written. A link is read as `{ id, label }` and written as the target record id in a string, or `null`.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after.

## Review Focus

1. **A hidden field leaking through a link** (a hidden target field behind a lookup, a hidden child field behind a rollup, a hidden label field behind a link label, a hidden label field matched by `search`): the value never appears and the search never matches it. Pinned in Task 6 (`a hidden field behind a lookup, rollup or label never shows`) and Task 7 (`search never matches a hidden label field`).
2. **Deleting something others depend on** (a machine that has work orders, a field a lookup shows, a table a rollup totals): refused with a message naming what depends on it, and nothing is removed. Pinned in Task 9 (`deleting a linked record is refused with the count and table`, `deleting a table or field others use is refused and nothing is dropped`).
3. **Odd search text** (`%`, `_`, a backslash, 101 characters, a NUL character, the parameter given twice): wildcards match themselves, the rest are refused with a plain message, never a 500. Pinned in Task 7 (`search treats % _ and \ as plain characters and refuses bad text`).
4. **A link value that is not a record** (`0`, `-3`, `abc`, the number `12`, an object, an id deleted a moment earlier): refused with a field message and nothing stored. Pinned in Task 8 (`link values that are not a record id are refused`, `a link to a record that is not there is a field error and stores nothing`).
5. **Paging a computed sort with many ties** (dozens of machines with the same work order count, machines with no work orders and so a blank average): every record appears exactly once, ties in id order, blanks last in both directions. Pinned in Task 7 (`paging by a rollup with many ties returns every record once, in order`).

---

## File Structure

```
server/migrations/002_field_config.sql   core.fields.config, wider type check
server/src/lib/common.ts                 shared helpers: names, uuids, number pattern, pg error codes, field rows
server/src/tenant/names.ts               + link constraint, index and label alias names
server/src/schema/fieldTypes.ts          plain types, PG_TYPE, link column definition
server/src/schema/fieldConfig.ts         reading and checking link, lookup and rollup settings
server/src/schema/dependents.ts          which fields depend on a table or field
server/src/schema/load.ts                getTable, getTables (with settings)
server/src/schema/service.ts             add/update/delete fields and tables with the new types and guards
server/src/records/params.ts             Params (moved out of store.ts)
server/src/records/readPlan.ts           select list, labels, lookups, rollups, sort keys
server/src/records/store.ts              list/get/create/update/delete on top of the read plan
server/src/records/validate.ts           + link values, calculated fields refused
server/src/records/routes.ts             + search, linkField, linkedTo
server/src/schema/routes.ts              + config on field create
server/test/shop.ts                      Equipment / Work Orders fixture for store tests
web/src/api/client.ts                    + status on ApiFailure, 401 listener
web/src/auth/AuthProvider.tsx            session expiry, load error with retry
web/src/tables/values.ts                 display text and wire form of cell values
web/src/tables/LinkPicker.tsx            search picker for link cells
web/src/tables/LinkedRecords.tsx         linked-records sections on a parent record page
web/src/tables/AddFieldDialog.tsx        + Link to another table, Lookup, Rollup
web/src/tables/useRecords.ts             + tablesKey, fetchAppTables, useLinkedRecords
e2e/smoke.spec.ts                        + Equipment / Work Orders flow
```

## Shared Types (after this stage)

```ts
// shared/src/types.ts — Task 4 makes every change here except RecordDto.label, which Task 6 adds.
export type PlainFieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup';
export type RollupFn = 'count' | 'sum' | 'avg' | 'min' | 'max';
export interface LinkConfig { kind: 'link'; targetTableId: string }
export interface LookupConfig { kind: 'lookup'; linkFieldId: string; targetFieldId: string }
export interface RollupConfig {
  kind: 'rollup'; childTableId: string; linkFieldId: string; fn: RollupFn; targetFieldId: string | null;
}
export type FieldConfig = LinkConfig | LookupConfig | RollupConfig;
export interface FieldDef {
  id: string; tableId: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null; // options: choice only
  config: FieldConfig | null;                                     // null for the five plain types
}
export interface TableDef { id: string; appId: string; name: string; fields: FieldDef[] }
export interface LinkValue { id: string; label: string }
export type CellValue = string | number | boolean | LinkValue | null; // date travels as 'YYYY-MM-DD'
export interface RecordDto {
  id: string; version: number; values: Record<string, CellValue>; // keyed by field id
  label: string;                                                 // Task 6
  createdAt: string; updatedAt: string;
}
// AppDef, Page<T>, ErrorCode, ApiError and Me are unchanged from stage 1.
```

HTTP status per code is unchanged: `unauthenticated` 401, `email_unverified` 403, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422, `rate_limited` 429. "Field message" below means `invalid`, message `Some fields need attention`, with the message under `fields[<key>]`.

---

### Task 1: One home for shared server helpers

**Files:**
- Create: `server/src/lib/common.ts`
- Modify: `server/src/apps/service.ts` (lines 7-29: remove `checkName`, `validateName`, `notFound`, `isUniqueViolation`), `server/src/apps/routes.ts` (import `validateName`, `isUuid`, `notFound` from lib), `server/src/auth/routes.ts` (line 5), `server/src/auth/service.ts` (line 58), `server/src/accounts/members.ts` (line 36), `server/src/access/context.ts` (line 9), `server/src/schema/load.ts` (lines 7-18: `UUID_RE`, `isUuid`, `FieldRow`), `server/src/schema/service.ts` (lines 10, 13, 21-25, 110-123, 190-196), `server/src/schema/routes.ts` (line 55), `server/src/records/store.ts` (lines 15, 23), `server/src/records/validate.ts` (line 8), `server/src/tenant/names.ts` (line 4: use `isUuid`), `server/test/apps.test.ts` (import `validateName` from lib)
- Test: `server/test/common.test.ts`

**Interfaces:**
- Produces (`server/src/lib/common.ts`; behavior and messages identical to stage 1):

```ts
export type NameKind = 'App' | 'Table' | 'Field' | 'Business';
export function checkName(raw: unknown, what: NameKind): { name: string } | { problem: string };
export function validateName(raw: unknown, what: NameKind): string;   // throws field message under 'name'
export function isUuid(id: unknown): id is string;                     // canonical uuid text, any case
export const NUMBER_PATTERN: RegExp;                                    // /^-?\d{1,15}(\.\d{1,6})?$/
export function notFound(): AppError;                                   // new AppError('not_found', 'Not found')
export function isUniqueViolation(err: unknown): boolean;               // Postgres code '23505'
export function isForeignKeyViolation(err: unknown): boolean;           // Postgres code '23503'
export interface FieldRow {
  id: string; table_id: string; name: string; type: FieldType; required: boolean; position: number; options: string[] | null;
}
export function fieldColumns(alias?: string): string;  // 'id, table_id, name, type, required, position, options', each prefixed '<alias>.' when given
export function toFieldDef(r: FieldRow): FieldDef;
```

- `server/src/lib/common.ts` imports only `@shortline/shared` and `../errors.js`. After this task `schema/service.ts` no longer imports `apps/service.ts`, which ends the import cycle between them.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/common.test.ts
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  checkName, fieldColumns, isForeignKeyViolation, isUniqueViolation, isUuid, NUMBER_PATTERN, notFound, toFieldDef, validateName,
} from '../src/lib/common.js';

test('names keep their stage 1 messages', () => {
  expect(checkName('  Crops ', 'Table')).toEqual({ name: 'Crops' });
  expect(checkName('', 'Field')).toEqual({ problem: "Field name can't be blank" });
  expect(checkName('x'.repeat(81), 'App')).toEqual({ problem: 'Keep the name under 80 characters' });
  expect(checkName('a\u0000b', 'Business')).toEqual({ problem: "Business name contains a character that can't be used" });
  expect(() => validateName(42, 'Table')).toThrowError(expect.objectContaining({
    code: 'invalid', message: 'Some fields need attention', fields: { name: "Table name can't be blank" } }));
});
test('uuids, numbers and Postgres error codes', () => {
  expect(isUuid('0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e')).toBe(true);
  expect(isUuid('0B9D2C3E-4F5A-4B6C-8D7E-9F0A1B2C3D4E')).toBe(true);
  expect(isUuid('0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toBe(false);
  expect(isUuid(42)).toBe(false);
  expect(['2019', '-0.5', '123456789012345.123456'].every((s) => NUMBER_PATTERN.test(s))).toBe(true);
  expect(['1e5', '1234567890123456', '1.1234567', ''].some((s) => NUMBER_PATTERN.test(s))).toBe(false);
  expect(isUniqueViolation({ code: '23505' })).toBe(true);
  expect(isForeignKeyViolation({ code: '23503' })).toBe(true);
  expect(isUniqueViolation(null)).toBe(false);
  expect(notFound()).toMatchObject({ code: 'not_found', message: 'Not found' });
});
test('a fields row maps to a FieldDef', () => {
  expect(fieldColumns('f')).toBe('f.id, f.table_id, f.name, f.type, f.required, f.position, f.options');
  expect(toFieldDef({ id: 'a', table_id: 't', name: 'Year', type: 'number', required: false, position: 2, options: null }))
    .toEqual({ id: 'a', tableId: 't', name: 'Year', type: 'number', required: false, position: 2, options: null });
});
test('each helper is defined only in server/src/lib', () => {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.startsWith('lib'));
  const banned = [/'2350[35]'/, /\[0-9a-f\]\{8\}-/, /\\d\{1,15\}/, /new AppError\('not_found', 'Not found'\)/,
    /function (validateName|checkName|isUuid|toFieldDef)\b/, /const (notFound|isUniqueViolation|isForeignKeyViolation|toFieldDef) =/];
  for (const f of files) {
    const text = readFileSync(`${src}/${f}`, 'utf8');
    for (const re of banned) expect(re.test(text), `${f} matches ${re}`).toBe(false);
  }
  expect(readFileSync(`${src}/schema/service.ts`, 'utf8')).not.toContain('../apps/service.js');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- common`
Expected: FAIL, cannot find module `../src/lib/common.js`.

- [ ] **Step 3: Create `server/src/lib/common.ts` with the signatures above and point every listed file at it**

Move the bodies as they are; delete the local copies.

- [ ] **Step 4: Run the whole server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, every test file, including the four new tests; no type errors.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "chore: shared server helpers in one module"
```

---

### Task 2: Session expiry in the web app

**Files:**
- Modify: `web/src/api/client.ts`, `web/src/auth/AuthProvider.tsx`, `web/src/auth/SignInPage.tsx`, `web/src/App.tsx` (`RequireSignIn`)
- Test: `web/src/api/client.test.ts`, `web/src/auth/AuthProvider.test.tsx`

**Interfaces:**
- Produces:
  - `class ApiFailure extends Error { readonly code: ErrorCode; readonly status: number; readonly fields?: Record<string, string>; constructor(code: ErrorCode, message: string, fields?: Record<string, string>, status?: number) }`. `status` is the HTTP status, or `0` when the server was not reached (default `0`).
  - `onUnauthenticated(listener: () => void): () => void` in `client.ts`, returning an unsubscribe. `api()` calls every listener, before throwing, for each 401 answer whose path does not start with `/api/auth/` (so a wrong password at sign-in never counts).
  - `useAuth()` gains `loadError: string | null`, `notice: string | null` and `retry(): void`.
- Rules:
  - `loadMe` returns `null` only for an `ApiFailure` with `status === 401`. Any other failure sets `loadError` to the failure's message (`Something went wrong. Try again.` for a non-`ApiFailure`) and leaves `me` null; `retry()` clears it and loads `/api/me` again.
  - `RequireSignIn`: while `loading`, `Loading...`; with `loadError`, a page showing `<p role="alert" className="form-alert">{loadError}</p>` and a button `Try again` that calls `retry()`, never the sign-in page; with no `me`, redirect to `/signin` as before.
  - On a listener call while `me` is not null: clear the query cache, set `me` to null, set `notice` to `Your session ended. Sign in to continue.` A call while `me` is null does nothing.
  - `SignInPage` shows `notice` above the form as `<p role="status">`. A successful `signIn` clears `notice`.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/api/client.test.ts (added)
test('a 401 is unauthenticated with its status; a lost connection has status 0', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'Sign in to continue' } }), { status: 401 });
  await expect(api('GET', '/api/apps')).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
  fetchMock.mockRejectOnce(new TypeError('Failed to fetch'));
  await expect(api('GET', '/api/apps')).rejects.toMatchObject({ status: 0 });
});
test('a 401 outside /api/auth/ tells the listeners; a failed sign-in does not', async () => {
  const heard = vi.fn();
  const stop = onUnauthenticated(heard);
  const answer401 = () => fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'unauthenticated', message: 'x' } }), { status: 401 });
  answer401();
  await api('POST', '/api/auth/login', {}).catch(() => undefined);
  expect(heard).not.toHaveBeenCalled();
  answer401();
  await api('GET', '/api/tables/t1').catch(() => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
  stop();
  answer401();
  await api('GET', '/api/tables/t1').catch(() => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
});
```

```tsx
// web/src/auth/AuthProvider.test.tsx (added)
test('a server error from /api/me shows the message and Try again, not the sign-in page', async () => {
  mockApi({ 'GET /api/me': { status: 500, body: { error: { code: 'invalid', message: 'Something went wrong' } } } });
  renderApp(<App />, '/');
  expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
  expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeInTheDocument();
});
test('a lost connection on /api/me says so', async () => {
  fetchMock.mockReject(new TypeError('Failed to fetch'));
  renderApp(<App />, '/');
  expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach Shortline. Check your connection and try again.");
});
test('a 401 from a later call ends the session with a message, and signing in clears it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/');
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Your session ended. Sign in to continue.');
  mockApi({ 'POST /api/auth/login': { body: {} }, 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Your apps' });
  expect(screen.queryByText('Your session ended. Sign in to continue.')).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- client AuthProvider`
Expected: FAIL, `onUnauthenticated` is not exported; the 500 test lands on the sign-in page.

- [ ] **Step 3: Implement the client changes, the provider rules and the two screens**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS, all web tests.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "fix: an expired session returns to sign-in with a message; load failures offer a retry"
```

---

### Task 3: The record page fetches its record each time it opens

**Files:**
- Modify: `web/src/tables/RecordPage.tsx` (lines 128-134, 161), `web/src/test-utils.tsx` (`renderApp` takes an optional client)
- Test: `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Produces: `renderApp(ui: ReactElement, path?: string, client?: QueryClient)`; with no client it makes one as before.
- Rules: the record query uses `refetchOnMount: 'always'` and keeps `staleTime: Infinity` (an open form is never replaced by a background fetch). `RecordForm` renders only once `record.isFetchedAfterMount` is true, so a cached copy never seeds the form. `Reload` behaves as in stage 1.

- [ ] **Step 1: Write the failing test**

```tsx
test('opening a record fetches it again instead of showing a cached copy', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Fresh', [YEAR_ID]: 2001 }), version: 2 } },
    'PATCH /api/tables/t1/records/r1': { body: { ...record(1), version: 3 } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(recordKey('t1', 'r1'), record(1, { [NAME_ID]: 'Cached', [YEAR_ID]: 2001 }));
  renderApp(<App />, '/tables/t1/records/r1', client);
  expect(screen.queryByDisplayValue('Cached')).not.toBeInTheDocument();
  expect(await screen.findByDisplayValue('Fresh')).toBeInTheDocument();
  expect(screen.queryByDisplayValue('Cached')).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Name'), '!');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body)).version).toBe(2);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- RecordPage`
Expected: FAIL, `Cached` is shown and the PATCH carries version 1.

- [ ] **Step 3: Change the query options and the render condition**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "fix: the record page fetches its record when it opens"
```

---

### Task 4: Field settings in the database and the shared types

**Files:**
- Create: `server/migrations/002_field_config.sql`
- Modify: `shared/src/types.ts` (Shared Types above, without `RecordDto.label`), `server/src/lib/common.ts` (`FieldRow.config`, `fieldColumns`, `toFieldDef`), `server/src/schema/load.ts` (select settings; add `getTables`), `server/src/schema/service.ts` (`listTables` through `fieldColumns('f')`/`toFieldDef`; `addField` returns `config: null`), `server/src/schema/fieldTypes.ts`, `server/src/tenant/names.ts`, `server/src/records/store.ts` and `server/src/records/validate.ts` (compile only, see Step 3), `server/test/validate.test.ts` (the `F` helper gains `config: null`), `server/test/common.test.ts` (the `fieldColumns` and `toFieldDef` expectations gain `config`), `web/src/tables/fixtures.ts` (`config: null` on each field)
- Test: `server/test/migrate.test.ts`, `server/test/tenant.test.ts`, `server/test/schema.test.ts`

**Interfaces:**
- Consumes: `fieldColumns`, `toFieldDef`, `isUuid` (Task 1).
- Produces:
  - Migration:

```sql
alter table core.fields add column config jsonb;
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup'));
```

  - `FieldRow` gains `config: FieldConfig | null`; `fieldColumns()` ends with `, config`; `toFieldDef` maps `config: r.config ?? null`.
  - `getTables(q: Queryable, ids: string[]): Promise<Map<string, TableDef>>` in `schema/load.ts`: one query for the tables, one for their fields; ids that are malformed or unknown are left out.
  - `names.ts`: `linkConstraintName(fieldId): string` = `k_<hex>`; `linkIndexName(fieldId): string` = `i_<hex>`; `labelAlias(fieldId): string` = `l_<hex>`; `fieldIdFromConstraint(name: unknown): string | null` turns `k_<32 hex>` back into the canonical lowercase uuid, anything else `null`. The first three throw `not a uuid` like the stage 1 functions.
  - `fieldTypes.ts`: `PLAIN_TYPES: readonly PlainFieldType[]`; `isPlainType(v: unknown): v is PlainFieldType`; `PG_TYPE: Record<PlainFieldType, string>` with the stage 1 values unchanged; `isFieldType` still accepts only the five plain types (Task 5 widens it).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/migrate.test.ts (added)
test('002 adds field settings and allows the three new field types', async () => {
  const h = await makeHarness();
  const col = await h.pool.query(`select data_type from information_schema.columns
    where table_schema = 'core' and table_name = 'fields' and column_name = 'config'`);
  expect(col.rows).toEqual([{ data_type: 'jsonb' }]);
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  const insert = (type: string) => h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, $2, $2, 0)`, [t.id, type]);
  await expect(insert('rollup')).resolves.toBeDefined();
  await expect(insert('formula')).rejects.toMatchObject({ code: '23514' });
});
```

```ts
// server/test/tenant.test.ts (added)
test('link constraint, index and label alias names come from the field id', () => {
  expect(linkConstraintName(id)).toBe('k_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(linkIndexName(id)).toBe('i_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(labelAlias(id)).toBe('l_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(fieldIdFromConstraint('k_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toBe(id);
  expect(fieldIdFromConstraint('t_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toBeNull();
  expect(fieldIdFromConstraint('k_xyz')).toBeNull();
  expect(fieldIdFromConstraint(undefined)).toBeNull();
  expect(() => linkConstraintName('x"; drop')).toThrow('not a uuid');
});
```

```ts
// server/test/schema.test.ts (added)
test('plain fields load with null settings, singly and in bulk', async () => {
  const { h, ctx } = await setup();
  const a = await createTable(h.pool, ctx, 'Equipment');
  const b = await createTable(h.pool, ctx, 'Work Orders');
  const name = await addField(h.pool, ctx, a.id, { name: 'Name', type: 'text' });
  expect(name.config).toBeNull();
  expect((await getTable(h.pool, a.id))!.fields[0]!.config).toBeNull();
  const both = await getTables(h.pool, [a.id, b.id, randomUUID(), 'nope']);
  expect([...both.keys()].sort()).toEqual([a.id, b.id].sort());
  expect(both.get(a.id)!.fields.map((f) => f.name)).toEqual(['Name']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- migrate tenant schema`
Expected: FAIL, column `config` does not exist; `linkConstraintName` is not exported.

- [ ] **Step 3: Write the migration, the types and the functions above**

Compile-only changes, no behavior change for the five plain types: in `store.ts`, `CURSOR_CAST` and `cursorValueFits` are keyed by `PlainFieldType`, and a sort on a field that is not plain is `invalid`, `Can't sort by that field` (Task 6 replaces this code). In `validate.ts`, `checkValue` gets a final `default` that returns `bad('This field is calculated')` (Task 8 replaces it). No field of a new type can be created until Task 5.

- [ ] **Step 4: Run all suites and the type check**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS everywhere.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: field settings column and link, lookup and rollup types"
```

---

### Task 5: Adding link, lookup and rollup fields

**Files:**
- Create: `server/src/schema/fieldConfig.ts`
- Modify: `server/src/schema/fieldTypes.ts`, `server/src/schema/service.ts` (`addField`, `updateField`, `designTransaction`, new `lockTables`)
- Test: `server/test/link-fields.test.ts`, `server/test/concurrency.test.ts`

**Interfaces:**
- Consumes: `getTable`, `isUuid`, `notFound`, `validateName` (Task 1); `linkConstraintName`, `linkIndexName`, `isPlainType`, `PG_TYPE`, `FieldConfig` (Task 4).
- Produces:

```ts
// fieldTypes.ts
export const FIELD_TYPES: readonly FieldType[];                    // all eight
export function isFieldType(v: unknown): v is FieldType;           // all eight
export function linkColumnSql(accountId: string, targetTableId: string, fieldId: string): string;
//   'bigint constraint "k_<hex>" references "acct_<hex>"."t_<hex>"(id) on delete restrict'
// fieldConfig.ts
export function tablesToLock(q: Queryable, tableId: string, type: FieldType, raw: unknown): Promise<string[]>;
//   link: [tableId, raw.targetTableId]; lookup: [tableId, targetTableId of raw.linkFieldId, read without a lock];
//   rollup: [tableId, raw.childTableId]; plain: [tableId]. Malformed ids are dropped. Sorted, no duplicates.
export function checkFieldConfig(q: Queryable, appId: string, tableId: string, type: FieldType, raw: unknown): Promise<FieldConfig | null>;
// service.ts
export async function lockTables(client: PoolClient, appId: string, tableIds: string[]): Promise<Set<string>>;
//   'select id from core.tables where id = $1 and app_id = $2 for update', one id at a time in ascending id order;
//   returns the ids found in this app.
export async function addField(pool: Pool, ctx: AccessContext, tableId: string,
  input: { name: string; type: FieldType; required?: boolean; options?: string[]; config?: unknown }): Promise<FieldDef>;
export async function updateField(pool: Pool, ctx: AccessContext, fieldId: string,
  patch: { name?: string; required?: boolean; options?: string[] }): Promise<FieldDef>;
```

- `addField` order: `requireDesign`; `validateName`; `isFieldType` (else field message `type`: `Choose a field type`); `required` on a lookup or rollup is the field message `required`: `A calculated field can't be required`; `options` as stage 1; then in one `designTransaction`: `lockTables(tablesToLock(...))` (own table missing from the result is `not_found`); `checkFieldConfig` on the locked state; the 200-field count and position as stage 1; insert with `config` as jsonb, `kind` set from `type`; for a link only: when the target is another table, `lock table <target> in share row exclusive mode`, then `alter table <own> add column <col> <linkColumnSql>`, then `create index <linkIndexName> on <own> (<col>)`. Lookup and rollup run no DDL.
- `checkFieldConfig` field messages (the first failing check is reported):
  - plain type with `config` not `undefined`/`null`: `config`: `Only link, lookup and rollup fields have settings`. New type with `config` not an object: `config`: `Choose what this field connects to`.
  - link: `targetTableId` not a table in this app (missing, malformed, another app, another account): `targetTableId`: `Choose a table in this app`. The same table is allowed.
  - lookup: `linkFieldId` not a link field on this table: `linkFieldId`: `Choose a link field in this table`. `targetFieldId` not a plain field on that link's target table: `targetFieldId`: `Choose a field in the linked table`.
  - rollup: `childTableId` not in this app: `childTableId`: `Choose a table in this app`. `linkFieldId` not a link field on the child whose target is this table: `linkFieldId`: `Choose a link field in that table that points here`. `fn` not one of the five: `fn`: `Choose count, sum, average, smallest or largest`. `targetFieldId`, always a field of the child table: for `count` it must be `null` or absent, else `Count doesn't use a field`; for `sum`/`avg` a number field, else `Choose a number field`; for `min`/`max` a number or date field, else `Choose a number or date field`.
- `updateField`: a patch containing `config` is `invalid`, `A field's settings can't be changed`; `required: true` on a lookup or rollup is the field message `required`: `A calculated field can't be required`; link `required` may change.
- `designTransaction` also turns Postgres `40P01` (deadlock) into `conflict`, `Someone else is changing this app. Try again.`

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/link-fields.test.ts
// setup(): signed-in owner, app 'Shop', ctx, tables equipment and workOrders, fields name (text), serial (text), year (number)
// on equipment and title (text), cost (number), opened (date) on workOrders.
const field = (h: Harness, ctx: AccessContext, tableId: string, input: object) =>
  addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3]);
const refused = (p: Promise<unknown>, key: string, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [key]: message } });

test('a link field is a bigint column with a restricting foreign key and an index', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  expect(link.config).toEqual({ kind: 'link', targetTableId: s.equipment.id });
  expect(await dataType(s.h, s.ctx.accountId, s.workOrders.id, link.id)).toBe('bigint');
  const fk = await s.h.pool.query(`select confdeltype from pg_constraint where conname = $1`, [linkConstraintName(link.id)]);
  expect(fk.rows).toEqual([{ confdeltype: 'r' }]);
  const ix = await s.h.pool.query(`select 1 from pg_indexes where indexname = $1`, [linkIndexName(link.id)]);
  expect(ix.rowCount).toBe(1);
});
test('lookup and rollup fields add no column and keep their settings', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  const before = await columnsOf(s.h, s.ctx.accountId, s.workOrders.id);
  const look = await field(s.h, s.ctx, s.workOrders.id, { name: 'Serial number', type: 'lookup', config: { linkFieldId: link.id, targetFieldId: s.serial } });
  const roll = await field(s.h, s.ctx, s.equipment.id, { name: 'Total cost', type: 'rollup',
    config: { childTableId: s.workOrders.id, linkFieldId: link.id, fn: 'sum', targetFieldId: s.cost } });
  expect(await columnsOf(s.h, s.ctx.accountId, s.workOrders.id)).toEqual(before);
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields.find((f) => f.id === look.id)!.config)
    .toEqual({ kind: 'lookup', linkFieldId: link.id, targetFieldId: s.serial });
  expect(roll.config).toEqual({ kind: 'rollup', childTableId: s.workOrders.id, linkFieldId: link.id, fn: 'sum', targetFieldId: s.cost });
});
test('a table outside this app is refused the same way as a missing one', async () => {
  const s = await setup();
  const otherApp = await newApp(s, 'Office');
  const elsewhere = await createTable(s.h.pool, otherApp, 'Desks');
  const stranger = await otherAccountTable(s.h);                 // a table in a second signed-up account
  for (const targetTableId of [elsewhere.id, stranger, randomUUID(), 'x', undefined]) {
    await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId } }),
      'targetTableId', 'Choose a table in this app');
  }
});
test('lookup settings are checked', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'L', type: 'lookup', config: { linkFieldId: s.title, targetFieldId: s.serial } }),
    'linkFieldId', 'Choose a link field in this table');
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'L', type: 'lookup', config: { linkFieldId: link.id, targetFieldId: s.cost } }),
    'targetFieldId', 'Choose a field in the linked table');
  const back = await field(s.h, s.ctx, s.equipment.id, { name: 'Back', type: 'link', config: { targetTableId: s.workOrders.id } });
  await refused(field(s.h, s.ctx, s.equipment.id, { name: 'L', type: 'lookup', config: { linkFieldId: back.id, targetFieldId: link.id } }),
    'targetFieldId', 'Choose a field in the linked table');           // a link is not a plain field
});
test('rollup settings are checked', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  const base = { childTableId: s.workOrders.id, linkFieldId: link.id };
  const roll = (config: object) => field(s.h, s.ctx, s.equipment.id, { name: 'R', type: 'rollup', config: { ...base, ...config } });
  await refused(roll({ childTableId: randomUUID(), fn: 'count', targetFieldId: null }), 'childTableId', 'Choose a table in this app');
  await refused(roll({ linkFieldId: s.title, fn: 'count', targetFieldId: null }), 'linkFieldId', 'Choose a link field in that table that points here');
  await refused(roll({ fn: 'median', targetFieldId: s.cost }), 'fn', 'Choose count, sum, average, smallest or largest');
  await refused(roll({ fn: 'count', targetFieldId: s.cost }), 'targetFieldId', "Count doesn't use a field");
  await refused(roll({ fn: 'sum', targetFieldId: s.opened }), 'targetFieldId', 'Choose a number field');
  await refused(roll({ fn: 'min', targetFieldId: s.title }), 'targetFieldId', 'Choose a number or date field');
  await refused(roll({ fn: 'max', targetFieldId: s.serial }), 'targetFieldId', 'Choose a number or date field');   // a field of the parent, not the child
  await expect(roll({ fn: 'max', targetFieldId: s.opened })).resolves.toMatchObject({ type: 'rollup' });
});
test('settings on a plain field and missing settings are refused', async () => {
  const s = await setup();
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'N', type: 'text', config: { targetTableId: s.equipment.id } }),
    'config', 'Only link, lookup and rollup fields have settings');
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'N', type: 'link' }), 'config', 'Choose what this field connects to');
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'N', type: 'formula' }), 'type', 'Choose a field type');
});
test('required is allowed on a link and refused on lookup and rollup, when adding and when changing', async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', required: true, config: { targetTableId: s.equipment.id } });
  expect(link.required).toBe(true);
  expect((await updateField(s.h.pool, s.ctx, link.id, { required: false })).required).toBe(false);
  await refused(field(s.h, s.ctx, s.workOrders.id, { name: 'S', type: 'lookup', required: true, config: { linkFieldId: link.id, targetFieldId: s.serial } }),
    'required', "A calculated field can't be required");
  const look = await field(s.h, s.ctx, s.workOrders.id, { name: 'S', type: 'lookup', config: { linkFieldId: link.id, targetFieldId: s.serial } });
  await refused(updateField(s.h.pool, s.ctx, look.id, { required: true }), 'required', "A calculated field can't be required");
});
test("a field's settings can't be changed", async () => {
  const s = await setup();
  const link = await field(s.h, s.ctx, s.workOrders.id, { name: 'Equipment', type: 'link', config: { targetTableId: s.equipment.id } });
  await expect(updateField(s.h.pool, s.ctx, link.id, { config: { targetTableId: s.workOrders.id } } as never))
    .rejects.toMatchObject({ code: 'invalid', message: "A field's settings can't be changed" });
});
test('a table can link to itself and roll itself up', async () => {
  const s = await setup();
  const parent = await field(s.h, s.ctx, s.equipment.id, { name: 'Attached to', type: 'link', config: { targetTableId: s.equipment.id } });
  await expect(field(s.h, s.ctx, s.equipment.id, { name: 'Attachments', type: 'rollup',
    config: { childTableId: s.equipment.id, linkFieldId: parent.id, fn: 'count', targetFieldId: null } })).resolves.toBeDefined();
});
```

```ts
// server/test/concurrency.test.ts (added)
test(`adding a link field racing record writes ${ROUNDS} times never fails with a database error`, async () => {
  // Equipment (Name) with ROUNDS + 1 records; Work Orders (Title). Each round, all at once:
  //   addField(workOrders, { name: `Equipment ${i}`, type: 'link', config: { targetTableId: equipment.id } }),
  //   store.delete(equipment record i), store.create(workOrders, { [title]: `Job ${i}` }).
  // Every result is fulfilled, or rejected with an AppError whose code is 'conflict'.
});
```

`dataType`, `columnsOf`, `newApp` and `otherAccountTable` are helpers in the test file reading `information_schema.columns`, calling `POST /api/apps`, and signing up a second account to create a table. Write the commented race test out in full; its store is `new RecordStore(h.pool, authorize)`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- link-fields concurrency`
Expected: FAIL, `type: 'link'` is refused with `Choose a field type`.

- [ ] **Step 3: Implement `fieldConfig.ts`, `lockTables`, and the `addField`, `updateField` and `designTransaction` changes**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS. (Listing records of a table that has a lookup or rollup field fails until Task 6; no test here does so.)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: add link, lookup and rollup fields"
```

---

### Task 6: Reading links, labels, lookups and rollups

**Files:**
- Create: `server/src/records/params.ts` (the `Params` class from `store.ts`, unchanged), `server/src/records/readPlan.ts`, `server/test/shop.ts`
- Modify: `server/src/records/store.ts` (`list`, `get`, `toDto`, `columns`), `shared/src/types.ts` (`RecordDto.label`), `web/src/tables/fixtures.ts` (`record()` sets `label` to the name value when it is text, else `Record r<n>`)
- Test: `server/test/link-reads.test.ts`

**Interfaces:**
- Consumes: `getTables` (Task 4); `labelAlias`, `columnName`, `qualified`, `quoteIdent`; `Decision`, `Authorize`.
- Produces:

```ts
// readPlan.ts
export type SortCast = 'text' | 'numeric' | 'date' | 'boolean';
export interface RelatedTable { table: TableDef; decision: Decision }   // the caller's 'view' decision on that table
export type Related = ReadonlyMap<string, RelatedTable>;                // keyed by table id
export interface ReadPlan {
  fields: FieldDef[];                                       // fields this caller may read, position order
  select: string;                                           // select list over alias r
  label: string;                                            // this table's label expression over alias r
  sort(fieldId: string): { sql: string; cast: SortCast } | null;  // Task 6: plain fields only; Task 7: every readable field
}
export function relatedTableIds(table: TableDef): string[];   // link targets and rollup child tables, sorted, unique; may include table.id
export function labelField(table: TableDef): FieldDef | null; // first field by position whose type is plain
export function labelExpr(alias: string, table: TableDef, decision: Decision): string;
export function buildReadPlan(accountId: string, table: TableDef, decision: Decision, related: Related, p: Params): ReadPlan;
export function rowToDto(plan: ReadPlan, row: Record<string, unknown>): RecordDto;
// server/test/shop.ts
export interface Shop {
  h: Harness; ctx: AccessContext; store: RecordStore;
  equipment: TableDef; workOrders: TableDef;   // reloaded by reload()
  f: { name: string; serial: string; year: string; count: string; total: string; average: string; lastOpened: string;
       title: string; cost: string; opened: string; equipmentLink: string; serialLookup: string };
  reload(): Promise<void>;
}
export async function buildShop(make: () => Promise<Harness>, authorize?: Authorize): Promise<Shop>;
//   Equipment: Name (text), Serial number (text), Year (number), Work orders (rollup count), Total cost (rollup sum Cost),
//   Average cost (rollup avg Cost), Last opened (rollup max Opened).
//   Work Orders: Title (text), Cost (number), Opened (date), Equipment (link to Equipment), Serial number (lookup).
//   None is required. Fields are added in the order listed, so positions follow it.
export function seed(s: Shop): Promise<{ e1: RecordDto; e2: RecordDto; w1: RecordDto; w2: RecordDto }>;
//   e1 Equipment 'JD 8245R', serial '1RW8245RCLD012345'; e2 'Kubota M7', serial 'KBM7-0042';
//   w1 Work Order 'Hydraulic leak', cost 1250.5, opened '2026-03-01', linked to e1;
//   w2 'Replace filter', cost 300, opened '2026-04-15', linked to e1. Created in that order.
export function byTable(rules: Record<string, Partial<Decision>>): Authorize;  // allows everything, with overrides per table id
export function hide(fieldIds: string[]): Partial<Decision>;                     // { hiddenFieldIds: new Set(fieldIds) }
export function pageAll(store: RecordStore, ctx: AccessContext, table: TableDef,
  opts: Omit<ListOptions, 'cursor'>): Promise<string[][]>;                       // follows nextCursor; record ids per page
```

Tasks 7, 8 and 9 import `buildShop`, `seed`, `byTable`, `hide` and `pageAll` from `server/test/shop.ts`.

- The store loads `Related` once per call: `getTables(pool, relatedTableIds(table))`, then `authorize(ctx, 'view', id)` for each table found. A table that is gone is left out; any field that needs it is unreadable.
- Readable fields (`plan.fields`):
  - plain and link: not in `decision.hiddenFieldIds`.
  - lookup: not hidden; its link field readable; its target table in `Related` with `allowed`; its target field not in that table's `hiddenFieldIds`.
  - rollup: not hidden; its child table in `Related` with `allowed`; its link field and (except for `count`) its target field not in the child's `hiddenFieldIds`.
- `labelExpr(alias, …)`: with `L = labelField(table)`, when `L` is null or in `decision.hiddenFieldIds` the label is `('Record ' || <alias>.id::text)`; otherwise `coalesce(nullif(btrim(<text of L>), ''), 'Record ' || <alias>.id::text)`, where the text of `L` is `<alias>.<col>` for text and choice, `trim_scale(<alias>.<col>)::text` for number, `<alias>.<col>::text` for date, `case when <alias>.<col> then 'Yes' else 'No' end` for checkbox.
- `plan.select`, in this order. `<col>` is `quoteIdent(columnName(fieldId))`; `<T>` is `qualified(accountId, tableId)`; `F(d)` is `' and ' + p.fragment(d.recordFilter)` when that decision has a filter, else empty:
  - `r.id::text as id, r.version, r.created_at, r.updated_at, <labelExpr('r', table, decision)> as _label`
  - text, number, checkbox, choice: `r.<col>`; date: `r.<col>::text as <col>`
  - link: `r.<col>::text as <col>`, and `case when r.<col> is null then null else coalesce((select <labelExpr('t', target, td)> from <T target> as t where t.id = r.<col><F(td)>), 'Record ' || r.<col>::text) end as <labelAlias>`
  - lookup: `(select t.<target col> from <T target> as t where t.id = r.<link col><F(td)>) as <col>`, the target column cast `::text` when it is a date
  - rollup: `(select <agg> from <T child> as c where c.<link col> = r.id<F(cd)>) as <col>`, `<agg>` being `count(*)::numeric` for count, `coalesce(sum(c.<t>), 0)` for sum, `round(avg(c.<t>), 6)` for avg, `min(c.<t>)` / `max(c.<t>)` for min and max, cast `::text` when the target is a date
- Record filter fragments are unqualified. Inside a subquery their names resolve to that subquery's own table first, so a table's filter means the same thing at any depth.
- `rowToDto`: number fields, lookups of a number, and every rollup except a date min/max become `Number(raw)`; dates stay `YYYY-MM-DD` text; a link becomes `{ id, label }` from `<col>` and `<labelAlias>`, or `null`; `label` comes from `_label`.
- `get`: `select <plan.select> from <T> as r where r.id = $n::bigint` plus the record filter.
- `list` uses this shape from now on (Task 7 adds computed sort keys and more filters):

```sql
select q.*[, q._sort::text as _sortv  -- only when the sort cast is 'date']
from (select r.id as _rid, <plan.select>[, <sort sql> as _sort] from <T> as r [where <filters>]) as q
[where <keyset over q._sort and q._rid, stage 1 rules>]
order by q._sort <dir> nulls last, q._rid asc     -- or q._rid <dir> when sorting by 'id'
limit <pageSize + 1>
```

  The cursor keeps the stage 1 shape `{ s, d, v, i }`; `v` is `_sortv` for a date key, else `_sort`; `i` is `_rid`.
- In this task `plan.sort` answers only plain fields (`r.<col>` with the cast of its type); any other sort is `invalid`, `Can't sort by that field`. This replaces Task 4's temporary sort refusal; Task 7 widens `plan.sort`. `create` and `update` return `rowToDto` rows built from the same plan through `returning <plan.select>` (the target aliased `r`) until Task 8 replaces that with a read-back.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/link-reads.test.ts
import { buildShop, byTable, hide, seed } from './shop.js';
const makeHarness = trackHarnesses();

test('a work order reads its link as id and label, and the lookup through it', async () => {
  const s = await buildShop(makeHarness);
  const { e1, w1 } = await seed(s);
  const got = await s.store.get(s.ctx, s.workOrders, w1.id);
  expect(got.values[s.f.equipmentLink]).toEqual({ id: e1.id, label: 'JD 8245R' });
  expect(got.values[s.f.serialLookup]).toBe('1RW8245RCLD012345');
  expect(got.label).toBe('Hydraulic leak');
});
test('rollups count, total, average and take the latest date; a machine with no work orders reads 0, 0, blank, blank', async () => {
  const s = await buildShop(makeHarness);
  const { e1, e2 } = await seed(s);
  const one = (await s.store.get(s.ctx, s.equipment, e1.id)).values;
  expect([one[s.f.count], one[s.f.total], one[s.f.average], one[s.f.lastOpened]]).toEqual([2, 1550.5, 775.25, '2026-04-15']);
  const none = (await s.store.get(s.ctx, s.equipment, e2.id)).values;
  expect([none[s.f.count], none[s.f.total], none[s.f.average], none[s.f.lastOpened]]).toEqual([0, 0, null, null]);
  const listed = (await s.store.list(s.ctx, s.equipment, {})).items.map((r) => r.values[s.f.count]);
  expect(listed).toEqual([2, 0]);
});
test('labels fall back to Record <id> and show numbers without trailing zeros', async () => {
  const s = await buildShop(makeHarness);
  const blank = await s.store.create(s.ctx, s.equipment, { [s.f.name]: '   ' });
  const w = await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Grease', [s.f.equipmentLink]: blank.id });
  expect(blank.label).toBe(`Record ${blank.id}`);
  expect((await s.store.get(s.ctx, s.workOrders, w.id)).values[s.f.equipmentLink]).toEqual({ id: blank.id, label: `Record ${blank.id}` });
  const bins = await createTable(s.h.pool, s.ctx, 'Bins');
  await addField(s.h.pool, s.ctx, bins.id, { name: 'Bin number', type: 'number' });
  const binsDef = (await getTable(s.h.pool, bins.id))!;
  expect((await s.store.create(s.ctx, binsDef, { [binsDef.fields[0]!.id]: 7 })).label).toBe('7');
  expect((await s.store.create(s.ctx, binsDef, { [binsDef.fields[0]!.id]: 12.5 })).label).toBe('12.5');
  const only = await createTable(s.h.pool, s.ctx, 'Links only');
  await addField(s.h.pool, s.ctx, only.id, { name: 'Machine', type: 'link', config: { targetTableId: s.equipment.id } });
  const r = await s.store.create(s.ctx, (await getTable(s.h.pool, only.id))!, {});
  expect(r.label).toBe(`Record ${r.id}`);
});
test('a hidden field behind a lookup, rollup or label never shows', async () => {
  const base = await buildShop(makeHarness);
  const { e1, w1 } = await seed(base);
  const as = (rules: Record<string, Partial<Decision>>) => new RecordStore(base.h.pool, byTable(rules));
  let wo = await as({ [base.workOrders.id]: hide([base.f.equipmentLink]) }).get(base.ctx, base.workOrders, w1.id);
  expect(Object.keys(wo.values)).not.toContain(base.f.equipmentLink);
  expect(Object.keys(wo.values)).not.toContain(base.f.serialLookup);
  wo = await as({ [base.equipment.id]: hide([base.f.serial, base.f.name]) }).get(base.ctx, base.workOrders, w1.id);
  expect(Object.keys(wo.values)).not.toContain(base.f.serialLookup);
  expect(wo.values[base.f.equipmentLink]).toEqual({ id: e1.id, label: `Record ${e1.id}` });
  let eq = await as({ [base.workOrders.id]: hide([base.f.cost]) }).get(base.ctx, base.equipment, e1.id);
  expect(Object.keys(eq.values).sort()).toEqual([base.f.name, base.f.serial, base.f.year, base.f.count, base.f.lastOpened].sort());
  eq = await as({ [base.workOrders.id]: { allowed: false } }).get(base.ctx, base.equipment, e1.id);
  expect(Object.keys(eq.values).sort()).toEqual([base.f.name, base.f.serial, base.f.year].sort());
});
test('the related table record filters apply inside labels, lookups and rollups', async () => {
  const base = await buildShop(makeHarness);
  const { e1, w1 } = await seed(base);
  const col = (id: string) => quoteIdent(columnName(id));
  const store = new RecordStore(base.h.pool, byTable({
    [base.workOrders.id]: { recordFilter: { sql: `${col(base.f.cost)} > ?`, params: [500] } },
    [base.equipment.id]: { recordFilter: { sql: `${col(base.f.name)} <> ?`, params: ['JD 8245R'] } },
  }));
  const wo = await store.get(base.ctx, base.workOrders, w1.id);
  expect(wo.values[base.f.equipmentLink]).toEqual({ id: e1.id, label: `Record ${e1.id}` });
  expect(wo.values[base.f.serialLookup]).toBeNull();
  const plain = new RecordStore(base.h.pool, byTable({ [base.workOrders.id]: { recordFilter: { sql: `${col(base.f.cost)} > ?`, params: [500] } } }));
  const eq = await plain.get(base.ctx, base.equipment, e1.id);
  expect([eq.values[base.f.count], eq.values[base.f.total]]).toEqual([1, 1250.5]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- link-reads`
Expected: FAIL, cannot find `./shop.js`; then a Postgres error for the missing lookup column.

- [ ] **Step 3: Implement `params.ts`, `readPlan.ts`, `shop.ts`, and the store's `list` and `get` on the read plan**

- [ ] **Step 4: Run the server suite, the web suite and the type check**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS, including every stage 1 store test unchanged.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: read link labels, lookups and rollups through the access decision"
```

---

### Task 7: Sorting, search and linked lists over computed values

**Files:**
- Modify: `server/src/records/readPlan.ts` (`sort` for every readable field), `server/src/records/store.ts` (`ListOptions`, `list`, cursor checks)
- Test: `server/test/link-lists.test.ts`

**Interfaces:**
- Consumes: `buildReadPlan`, `ReadPlan`, `Params`, and from `server/test/shop.ts` `buildShop`, `seed`, `byTable`, `hide`, `pageAll` (Task 6). This task replaces Task 6's rule that only plain fields sort.
- Produces:

```ts
export interface ListOptions {
  limit?: number; cursor?: string; sort?: string; dir?: 'asc' | 'desc';   // sort: field id or 'id'
  search?: unknown; linkField?: unknown; linkedTo?: unknown;              // raw query values; the store checks them
}
```

- `plan.sort(fieldId)` for each readable field: plain fields `r.<col>` with the cast of their type (`text` for text and choice); a link sorts by its label expression (the same `case … end` as its label alias), cast `text`; a lookup by the same subquery as its value but without `::text`, cast of the target type; a rollup by its aggregate without `::text`, cast `numeric`, or `date` for a date min/max. Unreadable fields answer `null` and the store refuses them `invalid`, `Can't sort by that field`.
- Cursor values must fit the cast: text, a string without NUL; numeric, `/^-?\d{1,30}(\.\d{1,6})?$/`; date, `/^\d{4}-\d{2}-\d{2}$/`; boolean, a boolean. Otherwise, or when Postgres cannot read the value (class `22`), `invalid`, `That page link is no longer valid`. The keyset clause keeps stage 1's rules: blanks last in both directions, ties broken by id ascending.
- Inner `where` filters, joined with `and`, in this order: the decision's record filter; search `(<plan.label>) ilike $n escape '\'`; link `r.<link col> = $n::bigint`.
- `search`: absent, or trimmed to empty, means no search. Not a string (for example the parameter given twice): `invalid`, `Search must be text`. Over 100 characters after trimming: `invalid`, `Keep the search under 100 characters`. Containing NUL: `invalid`, `That search contains a character that can't be used`. Bound value: `'%' + text with each \, % and _ prefixed by \ + '%'`. It matches the label as the caller sees it, so the `Record <id>` fallback matches and a hidden label field never does.
- `linkField` and `linkedTo` come together, else `invalid`, `Give both linkField and linkedTo`. `linkField` must be a link field of this table that the caller can read, else `invalid`, `Can't list records by that field`. `linkedTo` must be a positive whole number within `bigint`, else `invalid`, `That record id is not valid`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/link-lists.test.ts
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
```

The file starts with `const makeHarness = trackHarnesses();` and imports the `shop.ts` helpers.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- link-lists`
Expected: FAIL, `Can't sort by that field` for the link sort; `search` is ignored.

- [ ] **Step 3: Extend `plan.sort`, the cursor checks, the filters and the option checks**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: sort, search and list linked records by computed values"
```

---

### Task 8: Writing links

**Files:**
- Modify: `server/src/records/validate.ts`, `server/src/records/store.ts` (`create`, `update`)
- Test: `server/test/validate.test.ts`, `server/test/link-writes.test.ts`

**Interfaces:**
- Consumes: `buildReadPlan`, `rowToDto`, `Params`, and `buildShop` from `server/test/shop.ts` (Task 6); `fieldIdFromConstraint` (Task 4); `isForeignKeyViolation` (Task 1); `withTransaction`.
- Produces: `validateRecordInput` keeps its stage 1 signature; these rules replace Task 4's placeholder `default` in `checkValue`. The store's read-back replaces Task 6's `returning <plan.select>`. New rules:
  - link: a string matching `/^[1-9]\d{0,18}$/` and at most `9223372036854775807` is stored as that string; `''` and `null` become `null`; anything else (a number, `'0'`, `'-3'`, `'abc'`, an object): `Pick a record from the list`. `required` applies as for other types.
  - lookup and rollup: any value present, `null` included, is `This field is calculated`. This check comes before the read-only check. They are never required.
- Store rules:
  - `create` and `update` run in one `withTransaction`: the write returns only `id`, then the record is read back on the same client with `select <plan.select> from <T> as r where r.id = $1`, built from the write's decision and the related `view` decisions. The read-back does not apply the main record filter, matching stage 1's `returning`. Reading back after the write, rather than in `returning`, is required: `returning` subqueries see the table as it was before the statement, so a self-link rollup would miss the row just written.
  - A foreign-key violation (`23503`) whose `constraint` gives, through `fieldIdFromConstraint`, a link field of this table becomes the field message `<that field id>`: `That record no longer exists`. Any other error is rethrown.
  - An update that changes nothing keeps stage 1's version check.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/validate.test.ts (added)
const linkFields = [F('x', 'text', { required: true }), F('l', 'link', { config: { kind: 'link', targetTableId: 't2' } }),
  F('r', 'link', { required: true, config: { kind: 'link', targetTableId: 't2' } }),
  F('k', 'lookup', { config: { kind: 'lookup', linkFieldId: 'l', targetFieldId: 'n2' } }),
  F('u', 'rollup', { config: { kind: 'rollup', childTableId: 't3', linkFieldId: 'z', fn: 'count', targetFieldId: null } })];
test.each([
  [{ l: 12 }], [{ l: '0' }], [{ l: '-3' }], [{ l: 'abc' }], [{ l: '1.5' }], [{ l: '9223372036854775808' }], [{ l: { id: '3', label: 'x' } }],
])('link values that are not a record id are refused: %j', (input) => {
  expect(validateRecordInput(linkFields, input, 'update', new Set())).toEqual({ ok: false, fields: { l: 'Pick a record from the list' } });
});
test('a link takes a record id as text, and blank clears it', () => {
  expect(validateRecordInput(linkFields, { l: '12', r: '9223372036854775807' }, 'update', new Set()))
    .toEqual({ ok: true, values: { l: '12', r: '9223372036854775807' } });
  expect(validateRecordInput(linkFields, { l: '' }, 'update', new Set())).toEqual({ ok: true, values: { l: null } });
});
test('a required link must be given on create', () => {
  expect(validateRecordInput(linkFields, { x: 'a' }, 'create', new Set())).toEqual({ ok: false, fields: { r: 'This field is required' } });
});
test('calculated fields are refused even when null or read-only', () => {
  expect(validateRecordInput(linkFields, { x: 'a', r: '1', k: 'x', u: null }, 'create', new Set(['k'])))
    .toEqual({ ok: false, fields: { k: 'This field is calculated', u: 'This field is calculated' } });
});
```

```ts
// server/test/link-writes.test.ts
test('a link to a record that is not there is a field error and stores nothing', async () => {
  const s = await buildShop(makeHarness);
  const e = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Swather' });
  await s.store.delete(s.ctx, s.equipment, e.id);
  for (const id of [e.id, '999999']) {
    await expect(s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [s.f.equipmentLink]: id })).rejects.toMatchObject({
      code: 'invalid', message: 'Some fields need attention', fields: { [s.f.equipmentLink]: 'That record no longer exists' } });
  }
  expect((await s.store.list(s.ctx, s.workOrders, {})).items).toHaveLength(0);
});
test('create and update return the link label and lookup fresh from the database', async () => {
  const s = await buildShop(makeHarness);
  const e1 = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'JD 8245R', [s.f.serial]: 'S-1' });
  const e2 = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Kubota M7', [s.f.serial]: 'S-2' });
  const w = await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [s.f.equipmentLink]: e1.id });
  expect([w.values[s.f.equipmentLink], w.values[s.f.serialLookup]]).toEqual([{ id: e1.id, label: 'JD 8245R' }, 'S-1']);
  const moved = await s.store.update(s.ctx, s.workOrders, w.id, 1, { [s.f.equipmentLink]: e2.id });
  expect([moved.version, moved.values[s.f.equipmentLink], moved.values[s.f.serialLookup]]).toEqual([2, { id: e2.id, label: 'Kubota M7' }, 'S-2']);
  const cleared = await s.store.update(s.ctx, s.workOrders, w.id, 2, { [s.f.equipmentLink]: null });
  expect([cleared.values[s.f.equipmentLink], cleared.values[s.f.serialLookup]]).toEqual([null, null]);
});
test('an update reads back a self-link rollup that includes the row just written', async () => {
  const s = await buildShop(makeHarness);
  const parent = await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Attached to', type: 'link', config: { targetTableId: s.equipment.id } });
  const kids = await addField(s.h.pool, s.ctx, s.equipment.id, { name: 'Attachments', type: 'rollup',
    config: { childTableId: s.equipment.id, linkFieldId: parent.id, fn: 'count', targetFieldId: null } });
  await s.reload();
  const r = await s.store.create(s.ctx, s.equipment, { [s.f.name]: 'Loader' });
  const self = await s.store.update(s.ctx, s.equipment, r.id, 1, { [parent.id]: r.id });
  expect(self.values[kids.id]).toBe(1);
});
test('lookups and rollups are refused on write', async () => {
  const s = await buildShop(makeHarness);
  await expect(s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [s.f.serialLookup]: 'S-9' })).rejects.toMatchObject({
    code: 'invalid', fields: { [s.f.serialLookup]: 'This field is calculated' } });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- validate link-writes`
Expected: FAIL, link values come back as `This field is calculated`; a missing target answers a 500-class Postgres error.

- [ ] **Step 3: Implement the validation rules and the store's write path**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: write links and refuse calculated values"
```

---

### Task 9: Refusing deletes that would break links

**Files:**
- Create: `server/src/schema/dependents.ts`
- Modify: `server/src/records/store.ts` (`delete`), `server/src/schema/service.ts` (`deleteTable`, `deleteField`, `lockField`, `dropTableInTransaction`), `server/src/apps/service.ts` (`deleteApp`)
- Test: `server/test/link-guards.test.ts`, `server/test/concurrency.test.ts`

**Interfaces:**
- Consumes: `lockTables`, `designTransaction` (Task 5); `fieldIdFromConstraint`, `linkConstraintName` (Task 4); `buildShop` and `seed` from `server/test/shop.ts` (Task 6). `dropTableInTransaction` gains its `opts` argument here; its two callers, `deleteTable` and `deleteApp`, change with it. `lockField` changes as described below.
- Produces:

```ts
// dependents.ts — each entry is '<Table name>.<Field name>', ordered by lower(table name), table id, field position
export function dependentsOfTable(q: Queryable, tableId: string): Promise<string[]>;
//   fields on other tables whose config has targetTableId or childTableId = tableId,
//   or linkFieldId or targetFieldId naming a field of tableId
export function dependentsOfField(q: Queryable, fieldId: string): Promise<string[]>;
//   fields on any table whose config has linkFieldId or targetFieldId = fieldId
// service.ts
export async function dropTableInTransaction(client: PoolClient, accountId: string, tableId: string, opts: { cascade: boolean }): Promise<void>;
```

- `RecordStore.delete`: a foreign-key violation whose constraint maps to a link field becomes `conflict`, `This record is linked from <n> record in <child table name>. Remove those links first.` when `n` is 1 and `… <n> records in …` otherwise, where `n` is `select count(*)` of that child table's rows whose link column holds this record's id. A record whose only link is to itself is deleted (Postgres allows it).
- `deleteTable`: after `lockTable`, a non-empty `dependentsOfTable` is `conflict`, `Other fields depend on this table: <entries joined with ', '>`, and nothing is dropped. Otherwise drop without `cascade`.
- `deleteField`: `lockField` reads the field row without a lock, locks its table and, for a link, its target table with `lockTables` (id order), then locks the field row and re-checks its table. A non-empty `dependentsOfField` is `conflict`, `Other fields depend on this field: <entries joined with ', '>`. For a link to another table, `lock table <target> in share row exclusive mode` before `alter table … drop column`. Lookup and rollup fields have no column to drop; only their row is deleted.
- `deleteApp`: unchanged lock order (app row, then table rows in id order), then `dropTableInTransaction(..., { cascade: true })` for each.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/link-guards.test.ts
test('deleting a linked record is refused with the count and table', async () => {
  const s = await buildShop(makeHarness);
  const { e1, w1, w2 } = await seed(s);
  await expect(s.store.delete(s.ctx, s.equipment, e1.id)).rejects.toMatchObject({
    code: 'conflict', message: 'This record is linked from 2 records in Work Orders. Remove those links first.' });
  await s.store.update(s.ctx, s.workOrders, w1.id, 1, { [s.f.equipmentLink]: null });
  await expect(s.store.delete(s.ctx, s.equipment, e1.id)).rejects.toMatchObject({
    message: 'This record is linked from 1 record in Work Orders. Remove those links first.' });
  await s.store.update(s.ctx, s.workOrders, w2.id, 1, { [s.f.equipmentLink]: null });
  await s.store.delete(s.ctx, s.equipment, e1.id);
  await expect(s.store.get(s.ctx, s.equipment, e1.id)).rejects.toMatchObject({ code: 'not_found' });
});
test('a record linked only to itself can be deleted', async () => {
  // add 'Attached to' (link to Equipment) on Equipment; create r; update r to link to itself; delete r resolves.
});
test('deleting a table or field others use is refused and nothing is dropped', async () => {
  const s = await buildShop(makeHarness);
  const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ code: 'conflict', message });
  await refused(deleteTable(s.h.pool, s.ctx, s.equipment.id),
    'Other fields depend on this table: Work Orders.Equipment, Work Orders.Serial number');
  await refused(deleteTable(s.h.pool, s.ctx, s.workOrders.id),
    'Other fields depend on this table: Equipment.Work orders, Equipment.Total cost, Equipment.Average cost, Equipment.Last opened');
  await refused(deleteField(s.h.pool, s.ctx, s.f.serial), 'Other fields depend on this field: Work Orders.Serial number');
  await refused(deleteField(s.h.pool, s.ctx, s.f.cost), 'Other fields depend on this field: Equipment.Total cost, Equipment.Average cost');
  await refused(deleteField(s.h.pool, s.ctx, s.f.equipmentLink),
    'Other fields depend on this field: Equipment.Work orders, Equipment.Total cost, Equipment.Average cost, Equipment.Last opened, Work Orders.Serial number');
  expect(await tableExists(s.h, s.ctx.accountId, s.equipment.id)).toBe(true);
  expect(await columnsOf(s.h, s.ctx.accountId, s.workOrders.id)).toContain(columnName(s.f.equipmentLink));
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields).toHaveLength(5);
});
test('once its dependents are gone a link field and then its target table can be deleted', async () => {
  const s = await buildShop(makeHarness);
  for (const id of [s.f.serialLookup, s.f.count, s.f.total, s.f.average, s.f.lastOpened]) await deleteField(s.h.pool, s.ctx, id);
  await deleteField(s.h.pool, s.ctx, s.f.equipmentLink);
  expect((await s.h.pool.query('select 1 from pg_constraint where conname = $1', [linkConstraintName(s.f.equipmentLink)])).rowCount).toBe(0);
  await deleteTable(s.h.pool, s.ctx, s.equipment.id);
  expect(await tableExists(s.h, s.ctx.accountId, s.equipment.id)).toBe(false);
});
test('deleting an app drops tables that link to each other', async () => {
  const s = await buildShop(makeHarness);
  await seed(s);
  await deleteApp(s.h.pool, s.ctx.appId);
  const { rowCount } = await s.h.pool.query('select 1 from information_schema.tables where table_schema = $1', [schemaName(s.ctx.accountId)]);
  expect(rowCount).toBe(0);
});
```

```ts
// server/test/concurrency.test.ts (added)
test(`adding a link racing deleting its target table ${ROUNDS} times ends clean`, async () => {
  // Each round: new tables A and B; Promise.allSettled([addField(A, link to B), deleteTable(B)]).
  // Every rejection is an AppError with code 'conflict' (deleteTable saw the link) or 'invalid' (addField saw B gone).
  // Afterwards: if the link field exists, B exists; orphanTables(...) is [].
});
test(`deleting a link field racing deleting its target table ${ROUNDS} times ends clean`, async () => {
  // Each round: A links to B; Promise.allSettled([deleteField(link), deleteTable(B)]).
  // deleteField always succeeds; deleteTable either succeeds or is 'conflict'. No Postgres error. orphanTables(...) is [].
});
```

`tableExists`, `columnsOf` and `schemaName` come from the stage 1 schema test helpers and `names.ts`. Write each commented test out in full with the outcomes named in its comments.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- link-guards concurrency`
Expected: FAIL, deleting the linked machine answers a raw Postgres error; deleting Equipment fails with `2BP01`.

- [ ] **Step 3: Implement `dependents.ts` and the guard rules**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: refuse deletes that would break links, lookups or rollups"
```

---

### Task 10: Routes for field settings and linked lists

**Files:**
- Modify: `server/src/schema/routes.ts` (POST fields passes `config`), `server/src/records/routes.ts` (`listOptions` passes `search`, `linkField`, `linkedTo` through as received)
- Test: `server/test/links.routes.test.ts`

**Interfaces:**
- Consumes: `addField` with `config` (Task 5); `ListOptions` (Task 7); the store and schema messages from Tasks 5 to 9.
- Produces:
  - `POST /api/tables/:tableId/fields { name, type, required?, options?, config? }` returns 201 `FieldDef` with `config`.
  - `GET /api/tables/:tableId/records?limit&cursor&sort&dir&search&linkField&linkedTo` returns `Page<RecordDto>`.
  - `PATCH /api/fields/:fieldId` with `config` answers 422, `A field's settings can't be changed`.
  - Statuses: settings errors 422; dependents and linked-record deletes 409; another account's table in the path 404.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/links.routes.test.ts
// setup() makes, over HTTP with the owner's cookie, app Shop with tables Equipment (field Name, text) and Work Orders
// (field Title, text), and returns { eq, wo, name, title } ids plus get/post/patch/del(url, payload?) that inject with
// the cookie, otherAccountTableId() (signs up a second account and makes a table there) and otherAccountLinkFieldId()
// (the same, plus a link field in that account).
test('fields with settings are added over HTTP and come back on the table', async () => {
  const s = await setup();
  const res = await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { kind: 'link', targetTableId: s.eq } });
  expect(res.statusCode).toBe(201);
  expect(res.json().config).toEqual({ kind: 'link', targetTableId: s.eq });
  const table = (await s.get(`/api/tables/${s.wo}`)).json();
  expect(table.fields.find((f: FieldDef) => f.name === 'Equipment').config).toEqual({ kind: 'link', targetTableId: s.eq });
  const patch = await s.patch(`/api/fields/${res.json().id}`, { config: { targetTableId: s.wo } });
  expect([patch.statusCode, patch.json().error.message]).toEqual([422, "A field's settings can't be changed"]);
});
test("another account's table in field settings is refused like a missing one", async () => {
  const s = await setup();
  const theirs = await s.otherAccountTableId();
  for (const targetTableId of [theirs, randomUUID()]) {
    const res = await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { targetTableId } });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: { code: 'invalid', message: 'Some fields need attention', fields: { targetTableId: 'Choose a table in this app' } } });
  }
});
test('the record list takes search, linkField and linkedTo', async () => {
  const s = await setup();
  const link = (await s.post(`/api/tables/${s.wo}/fields`, { name: 'Equipment', type: 'link', config: { targetTableId: s.eq } })).json().id;
  const jd = (await s.post(`/api/tables/${s.eq}/records`, { values: { [s.name]: 'JD 8245R' } })).json();
  await s.post(`/api/tables/${s.eq}/records`, { values: { [s.name]: 'Kubota M7' } });
  await s.post(`/api/tables/${s.wo}/records`, { values: { [s.title]: 'Leak', [link]: jd.id } });
  const found = (await s.get(`/api/tables/${s.eq}/records?search=jd&limit=20`)).json();
  expect(found.items.map((r: RecordDto) => r.label)).toEqual(['JD 8245R']);
  const linked = (await s.get(`/api/tables/${s.wo}/records?linkField=${link}&linkedTo=${jd.id}`)).json();
  expect(linked.items.map((r: RecordDto) => r.values[link])).toEqual([{ id: jd.id, label: 'JD 8245R' }]);
  const twice = await s.get(`/api/tables/${s.eq}/records?search=a&search=b`);
  expect([twice.statusCode, twice.json().error.message]).toEqual([422, 'Search must be text']);
  const del = await s.del(`/api/tables/${s.eq}/records/${jd.id}`);
  expect([del.statusCode, del.json().error.message]).toEqual([409, 'This record is linked from 1 record in Work Orders. Remove those links first.']);
  const drop = await s.del(`/api/tables/${s.eq}`);
  expect([drop.statusCode, drop.json().error.message]).toEqual([409, 'Other fields depend on this table: Work Orders.Equipment']);
});
test("another account's link field cannot list this table's records", async () => {
  const s = await setup();
  const theirs = await s.otherAccountLinkFieldId();
  const res = await s.get(`/api/tables/${s.wo}/records?linkField=${theirs}&linkedTo=1`);
  expect([res.statusCode, res.json().error.message]).toEqual([422, "Can't list records by that field"]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- links.routes`
Expected: FAIL, the link field is created without settings and is refused with `Choose what this field connects to`.

- [ ] **Step 3: Pass the new body key and query parameters through**

- [ ] **Step 4: Run the whole server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, every test file.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: routes for field settings, search and linked lists"
```

---

### Task 11: Adding link, lookup and rollup fields in the web app

**Files:**
- Modify: `web/src/tables/AddFieldDialog.tsx`, `web/src/tables/FieldMenu.tsx` (line 95), `web/src/tables/TablePage.tsx` (pass `appId`; re-export `tablesKey`), `web/src/tables/useRecords.ts` (`tablesKey`, `fetchAppTables`), `web/src/tables/fixtures.ts` (`field`, `equipment`, `workOrders`)
- Test: `web/src/tables/AddFieldDialog.test.tsx`, `web/src/tables/FieldMenu.test.tsx`

**Interfaces:**
- Consumes: `POST /api/tables/:tableId/fields` with `config`; `GET /api/apps/:appId/tables` returning `TableDef[]` with `config`.
- Produces:
  - `tablesKey(appId: string)` = `['tables', appId]` and `fetchAppTables(appId: string): Promise<TableDef[]>` in `useRecords.ts` (moved from `TablePage.tsx`, which re-exports `tablesKey` so `AppPage` keeps working).
  - `<AddFieldDialog tableId={string} appId={string} onClose onAdded? />`. On success it invalidates `tableKey(tableId)` and `tablesKey(appId)`.
  - Fixtures in `web/src/tables/fixtures.ts`, used again by Tasks 12 and 13: `field(id, tableId, name, type, config?, position?): FieldDef`; `equipment: TableDef` (id `t1`, app `app1`, fields `f_name` Name text, `f_serial` Serial number text, `f_year` Year number); `workOrders: TableDef` (id `t2`, app `app1`, fields `f_title` Title text, `f_cost` Cost number, `f_opened` Opened date, `f_link` Equipment link to `t1`). `f_name` and `f_year` equal the stage 1 `NAME_ID` and `YEAR_ID`, so `record(n)` fits `equipment`.
- Behavior:
  - `Kind` options, in order: `Text`, `Number`, `Date`, `Checkbox`, `Choice list`, `Link to another table`, `Lookup`, `Rollup`. `Lookup` appears only when this table has a link field whose target has a plain field. `Rollup` appears only when some table in the app has a link field whose target is this table.
  - Link: select `Table to link to`, every table in the app including this one. `Required` is offered.
  - Lookup: select `Link field` (this table's link fields), then `Field to show` (the plain fields of that link's target). `Required` is not offered.
  - Rollup: select `Table that links here` (tables with a link field targeting this table), `Link field` (that table's link fields targeting this table), `Function` with options `Count`, `Sum`, `Average`, `Smallest`, `Largest` (values `count`, `sum`, `avg`, `min`, `max`; `Sum` and `Average` only when the child has a number field, `Smallest` and `Largest` only when it has a number or date field), and, except for `Count`, `Field to total` (number fields for Sum and Average; number and date fields for Smallest and Largest). `Required` is not offered.
  - Every new select starts on a blank option; `Save` stays disabled until the name and every shown select are filled. Changing an earlier select clears the ones after it.
  - The request body is `{ name, type, required?, options?, config? }`: `required` only for types that offer it; `config` is the full `FieldConfig` with `kind` (rollup `targetFieldId: null` for count).
  - `FieldMenu` offers `Required` for every type except checkbox, lookup and rollup.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/AddFieldDialog.test.tsx (added; equipment and workOrders come from ./fixtures)
const options = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent);
const body = () => JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body));

function open(tableId: string) {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [equipment, workOrders] },
    [`POST /api/tables/${tableId}/fields`]: { status: 201, body: {} } });
  renderApp(<AddFieldDialog tableId={tableId} appId="app1" onClose={() => undefined} />);
}

test('a link lists every table in this app, offers Required, and sends the table id', async () => {
  open('t2');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Backup machine');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Link to another table');
  expect(await screen.findByLabelText('Table to link to')).toBeInTheDocument();
  expect(options('Table to link to')).toEqual(['', 'Equipment', 'Work Orders']);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Table to link to'), 'Equipment');
  await user.click(screen.getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Backup machine', type: 'link', required: true, config: { kind: 'link', targetTableId: 't1' } }));
});
test("a lookup picks one of this table's links and a plain field of its target; Rollup is not offered", async () => {
  open('t2');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Serial');
  await screen.findByRole('option', { name: 'Lookup' });
  expect(options('Kind')).not.toContain('Rollup');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Lookup');
  expect(options('Link field')).toEqual(['', 'Equipment']);
  await user.selectOptions(screen.getByLabelText('Link field'), 'Equipment');
  expect(options('Field to show')).toEqual(['', 'Name', 'Serial number', 'Year']);
  expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Field to show'), 'Serial number');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Serial', type: 'lookup', config: { kind: 'lookup', linkFieldId: 'f_link', targetFieldId: 'f_serial' } }));
});
test('a rollup picks the linking table, its link, a function and the field to total', async () => {
  open('t1');
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Work orders');
  await screen.findByRole('option', { name: 'Rollup' });
  expect(options('Kind')).not.toContain('Lookup');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Rollup');
  expect(options('Table that links here')).toEqual(['', 'Work Orders']);
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Work Orders');
  expect(options('Link field')).toEqual(['', 'Equipment']);
  await user.selectOptions(screen.getByLabelText('Link field'), 'Equipment');
  expect(options('Function')).toEqual(['', 'Count', 'Sum', 'Average', 'Smallest', 'Largest']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Sum');
  expect(options('Field to total')).toEqual(['', 'Cost']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Largest');
  expect(options('Field to total')).toEqual(['', 'Cost', 'Opened']);
  await user.selectOptions(screen.getByLabelText('Function'), 'Count');
  expect(screen.queryByLabelText('Field to total')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Work orders', type: 'rollup',
    config: { kind: 'rollup', childTableId: 't2', linkFieldId: 'f_link', fn: 'count', targetFieldId: null } }));
});
```

```tsx
// web/src/tables/FieldMenu.test.tsx (added)
test('Required is offered for a link but not for a lookup or a rollup', async () => {
  // open the menu for a link field: button 'Required' present; for a lookup and for a rollup: absent
});
```

Write the commented test out in full in the style of the existing `FieldMenu.test.tsx`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- AddFieldDialog FieldMenu`
Expected: FAIL, no `Link to another table` option.

- [ ] **Step 3: Build the new kinds in the dialog and hide Required in the menu**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: add link, lookup and rollup fields from the table page"
```

---

### Task 12: Link picker and calculated cells

**Files:**
- Create: `web/src/tables/values.ts`, `web/src/tables/LinkPicker.tsx`
- Modify: `web/src/tables/CellEditor.tsx`, `web/src/tables/RecordGrid.tsx` (`plainText`, `save`, cell rendering), `web/src/tables/RecordPage.tsx` (`RecordForm`), `web/src/tables/fixtures.ts` (`machine`, `linkTable`, `workOrder`), `web/src/styles.css`
- Test: `web/src/tables/LinkPicker.test.tsx`, `web/src/tables/RecordGrid.test.tsx`, `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Consumes: `GET /api/tables/:tableId/records?search&limit&sort&dir` and `RecordDto.label` (Tasks 6, 7, 10); `field` from `fixtures.ts` (Task 11).
- Fixtures added to `web/src/tables/fixtures.ts`, used again by Task 13:
  - `machine(id: string, label: string): RecordDto`: no values, version 1.
  - `linkTable: TableDef`: id `t2`, app `app1`, name `Work Orders`, fields `f_title` Title (text), `f_link` Equipment (link to `t1`), `f_serial` Serial (lookup through `f_link`), `f_parts` Parts (rollup, count of a table `t3` through its link `f_job`).
  - `workOrder(n: number, link: LinkValue | null): RecordDto`: id `w<n>`, label `Job <n>`, values `{ f_title: 'Job <n>', f_link: link, f_serial: 'S-1', f_parts: 3 }`.
- Produces:

```ts
// values.ts
export const isCalculated: (field: FieldDef) => boolean;          // lookup or rollup
export function displayText(value: CellValue, field: FieldDef): string;
//   link → its label; true/false → 'Yes'/'No' (a plain checkbox shows 'No' for null); null → ''; otherwise String(value)
export function toWire(value: CellValue): string | number | boolean | null;  // a LinkValue becomes its id
export function sameValue(a: CellValue, b: CellValue): boolean;  // LinkValues compare by id
// LinkPicker.tsx
export function LinkPicker(props: {
  field: FieldDef;                       // a link field; its config gives the target table
  value: LinkValue | null;
  label: string;                         // accessible name of the whole picker
  error?: string | undefined;
  failure?: { retry: boolean } | undefined;
  onCommit(value: LinkValue | null): void;
}): JSX.Element;
```

- `LinkPicker`: a `role="group"` named `label`. With a value it shows the label as a link to `/tables/<targetTableId>/records/<id>`, and buttons `Change` and `Clear`. With no value, or after `Change`, it shows an `<input type="search">` named `Search for <label>`; 250 ms after the last keystroke, and on focus, it requests `GET /api/tables/<targetTableId>/records?limit=20&sort=id&dir=asc` plus `&search=<trimmed text>` when the text is not empty, and lists each result's `label` as a button. Picking one calls `onCommit({ id, label })` and closes the search; `Clear` calls `onCommit(null)`; `Escape` closes the search. No results: `No matching records`. `error` shows under the group like a cell error.
- `CellEditor` renders `LinkPicker` for link fields and passes `label`, `error`, `failure` and `onCommit` through. It is never used for lookup or rollup.
- `RecordGrid`: lookup and rollup cells are plain text (`displayText`) at every width; a link cell at 640 px and wider is a `LinkPicker` labelled `<field name> for record <n>`; under 640 px a link shows its label as text. A save sends `toWire(value)`. The phone's pinned first cell uses `displayText`.
- `RecordForm`: link fields use `LinkPicker` labelled with the field name (the visible caption is a `<span>`, not a `<label>`); lookup and rollup fields show `<label htmlFor>` plus `<output id>` holding `displayText`. Create sends the values the form holds (fields typed into or prefilled), calculated fields left out, each through `toWire`; update sends only fields where `sameValue` is false, through `toWire`; calculated fields are never sent. The delete question uses the record's `label`.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/LinkPicker.test.tsx
const link = linkTable.fields.find((f) => f.id === 'f_link')!;

test('typing searches the target table and picking commits the record', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } } });
  const onCommit = vi.fn();
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={onCommit} />);
  const user = userEvent.setup();
  await user.type(screen.getByRole('searchbox', { name: 'Search for Equipment' }), 'jd');
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  expect(onCommit).toHaveBeenCalledWith({ id: '7', label: 'JD 8245R' });
  const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/tables/t1/records'));
  expect(urls.at(-1)).toBe('/api/tables/t1/records?limit=20&sort=id&dir=asc&search=jd');
});
test('a saved link shows its label as a link to that record, and Clear commits null', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const onCommit = vi.fn();
  renderApp(<LinkPicker field={link} value={{ id: '7', label: 'JD 8245R' }} label="Equipment" onCommit={onCommit} />);
  const group = screen.getByRole('group', { name: 'Equipment' });
  expect(within(group).getByRole('link', { name: 'JD 8245R' })).toHaveAttribute('href', '/tables/t1/records/7');
  await userEvent.setup().click(within(group).getByRole('button', { name: 'Clear' }));
  expect(onCommit).toHaveBeenCalledWith(null);
});
test('a search with no results says so', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t1/records': { body: { items: [], nextCursor: null } } });
  renderApp(<LinkPicker field={link} value={null} label="Equipment" onCommit={vi.fn()} />);
  await userEvent.setup().type(screen.getByRole('searchbox', { name: 'Search for Equipment' }), 'zz');
  expect(await screen.findByText('No matching records')).toBeInTheDocument();
});
```

```tsx
// web/src/tables/RecordGrid.test.tsx (added)
test('a link cell saves the record id; lookups and rollups are plain text', async () => {
  mockApi({ 'GET /api/me': { body: owner },
    'GET /api/tables/t2/records': { body: { items: [workOrder(1, null)], nextCursor: null } },
    'GET /api/tables/t1/records': { body: { items: [machine('7', 'JD 8245R')], nextCursor: null } },
    'PATCH /api/tables/t2/records/w1': { body: { ...workOrder(1, { id: '7', label: 'JD 8245R' }), version: 2 } } });
  renderApp(<RecordGrid table={linkTable} />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole('searchbox', { name: 'Search for Equipment for record 1' }), 'jd');
  await user.click(await screen.findByRole('button', { name: 'JD 8245R' }));
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(String(patches()[0]?.[1]?.body))).toEqual({ version: 1, values: { f_link: '7' } });
  expect(await screen.findByRole('link', { name: 'JD 8245R' })).toHaveAttribute('href', '/tables/t1/records/7');
  expect(screen.getByRole('cell', { name: 'S-1' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Serial for record 1')).not.toBeInTheDocument();
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added)
test('the record form shows lookups and rollups as text and never sends them', async () => {
  // GET /api/tables/t2 → linkTable; GET /api/tables/t2/records/w1 → workOrder(1, { id: '7', label: 'JD 8245R' })
  // getByLabelText('Serial') is an <output> with text 'S-1'; getByLabelText('Parts') has text '3'
  // type ' fixed' into Title, Save → PATCH body { version: 1, values: { f_title: 'Job 1 fixed' } }
  // a new record: type 'Belt' into Title, pick 'JD 8245R' in the Equipment picker (GET /api/tables/t1/records answers
  // [machine('7', 'JD 8245R')]), Save → POST body { values: { f_title: 'Belt', f_link: '7' } }
});
```

Write the commented test out in full in the style of the existing `RecordPage.test.tsx`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- LinkPicker RecordGrid RecordPage`
Expected: FAIL, `LinkPicker` does not exist.

- [ ] **Step 3: Implement `values.ts`, `LinkPicker`, and the grid and form changes**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: link picker in the grid and record page; calculated values read-only"
```

---

### Task 13: Linked records on a parent's record page

**Files:**
- Create: `web/src/tables/LinkedRecords.tsx`
- Modify: `web/src/tables/RecordPage.tsx` (render `LinkedRecords` under the form for a saved record; prefill a new record from `?link&to`), `web/src/tables/useRecords.ts` (`useLinkedRecords`), `web/src/styles.css`
- Test: `web/src/tables/LinkedRecords.test.tsx`, `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Consumes: `tablesKey`, `fetchAppTables`, and the `equipment` and `workOrders` fixtures (Task 11); `LinkPicker`, `toWire`, and the `workOrder` fixture (Task 12); `GET /api/tables/:tableId/records?linkField&linkedTo` (Task 10); `RecordDto.label`. This task changes Task 12's `RecordForm` in one way: after saving a prefilled new record it goes to the parent's page.
- Produces:
  - `useLinkedRecords(childTableId: string, linkFieldId: string, recordId: string)`: an infinite query keyed `[...recordsKey(childTableId), 'linked', linkFieldId, recordId]` over `/api/tables/<child>/records?limit=50&sort=id&dir=asc&linkField=<id>&linkedTo=<id>`, returning `{ records, isPending, error, hasMore, isLoadingMore, loadMore }`. Because the key starts with `recordsKey(child)`, creating a child record refreshes it.
  - `<LinkedRecords table={TableDef} recordId={string} />`.
  - New-record URL: `/tables/<child>/records/new?link=<linkFieldId>&to=<parentRecordId>`.
- Behavior:
  - One section per link field in another table of the app whose `targetTableId` is this table, in the order `GET /api/apps/:appId/tables` returns tables, then by field position. Each is a `<section>` labelled by its `<h2>`: the child table's name, or `<child table name> (<link field name>)` when that child table has more than one link field pointing here.
  - Each section lists its records' `label`s as links to `/tables/<child>/records/<id>`, 50 at a time with `Load more` while there are more; `No linked records yet.` when empty; and a button `Add <child table name> record` that opens the new-record URL above.
  - The new-record page, given `link` naming a link field of that table and `to`, fetches `GET /api/tables/<target>/records/<to>` and starts the form with that link set to `{ id: to, label }`; if the fetch fails the link starts blank. Unknown `link` values are ignored. After `Save` it goes to `/tables/<target>/records/<to>` instead of the table page.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/LinkedRecords.test.tsx — equipment, workOrders, workOrder, record from ./fixtures
const base = {
  'GET /api/me': { body: owner },
  'GET /api/tables/t1': { body: equipment },
  'GET /api/tables/t1/records/r1': { body: record(1) },          // label 'Tractor 1'
};
test('a parent record lists each linking table with its records, 50 at a time', async () => {
  const page1 = Array.from({ length: 50 }, (_, i) => workOrder(i + 1, { id: 'r1', label: 'Tractor 1' }));
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [equipment, workOrders] },
    'GET /api/tables/t2/records': { body: { items: page1, nextCursor: 'c2' } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const section = await screen.findByRole('region', { name: 'Work Orders' });
  expect(await within(section).findAllByRole('link')).toHaveLength(50);
  expect(within(section).getByRole('link', { name: page1[0]!.label })).toHaveAttribute('href', '/tables/t2/records/w1');
  const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/tables/t2/records'));
  expect(urls[0]).toBe('/api/tables/t2/records?limit=50&sort=id&dir=asc&linkField=f_link&linkedTo=r1');
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [equipment, workOrders] },
    'GET /api/tables/t2/records': { body: { items: [workOrder(51, null)], nextCursor: null } } });
  await userEvent.setup().click(within(section).getByRole('button', { name: 'Load more' }));
  await vi.waitFor(() => expect(within(section).getAllByRole('link')).toHaveLength(51));
  expect(fetchMock.mock.calls.map((c) => String(c[0])).at(-1)).toContain('cursor=c2');
});
test('two link fields from one table get their field names, and an empty list says so', async () => {
  // workOrders gains f_backup ('Backup machine', link → t1); list answers no items
  // regions 'Work Orders (Equipment)' and 'Work Orders (Backup machine)'; each shows 'No linked records yet.'
});
test('Add Work Orders record opens the new record with the link filled in, and Save returns to the parent', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [equipment, workOrders] }, 'GET /api/tables/t2': { body: workOrders },
    'GET /api/tables/t2/records': { body: { items: [], nextCursor: null } },
    'POST /api/tables/t2/records': { status: 201, body: workOrder(9, { id: 'r1', label: 'Tractor 1' }) } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add Work Orders record' }));
  const group = await screen.findByRole('group', { name: 'Equipment' });
  expect(within(group).getByRole('link', { name: 'Tractor 1' })).toHaveAttribute('href', '/tables/t1/records/r1');
  await user.type(screen.getByLabelText('Title'), 'Belt');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('region', { name: 'Work Orders' });
  expect(JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body)))
    .toEqual({ values: { f_title: 'Belt', f_link: 'r1' } });
});
test('a table nothing links to shows no linked sections', async () => {
  // workOrders record page: no region role at all
});
```

Write the two commented tests out in full with the regions and text named in their comments.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- LinkedRecords RecordPage`
Expected: FAIL, no region named `Work Orders`.

- [ ] **Step 3: Build `useLinkedRecords`, `LinkedRecords` and the prefilled new record**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: linked records and add-linked-record on a parent record page"
```

---

### Task 14: End-to-end check and notes

**Files:**
- Modify: `e2e/smoke.spec.ts`, `README.md` (one paragraph on link, lookup and rollup fields under what Shortline does; the e2e description names all three browser projects), `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route from Tasks 2 to 13.
- Produces:
  - In `smoke.spec.ts`: `signUpAndOpenShop(page: Page, request: APIRequestContext, info: TestInfo): Promise<void>` (the first test's sign-up, verify, sign-in and `Shop` steps, now shared), `newTable(page: Page, info: TestInfo, name: string): Promise<void>`, and `addField` taking `selects?: Record<string, string>` (select label to option label).
  - `docs/notes/stage-1-carryover.md`: the three done items under "Stage 2, before link fields" are removed, and "Tenant table base-shape migrations" moves to "Before real users". Under "Stage 5 (permission rules)" add: writing a link to a target record outside the target's record filter is accepted; the "linked from <n> records" count includes child records outside the caller's record filter; dependents messages name tables and fields whatever the caller's hidden fields; `GET /api/apps/:appId/tables` shows link settings and tables the caller may not view, and the linked-records sections are built from it; a hidden first plain field turns labels into `Record <id>` instead of moving to the next field. Under "Known limits" add: a record write racing an app deletion can fail with a deadlock and answer 500.

- [ ] **Step 1: Write the failing test**

```ts
test('equipment and work orders: link, lookup, rollups and the linked list', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  await newTable(page, info, 'Equipment');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  await addField(page, info, { name: 'Serial number', kind: 'Text' });
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text', required: true });
  await addField(page, info, { name: 'Cost', kind: 'Number' });
  await addField(page, info, { name: 'Equipment', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
  await addField(page, info, { name: 'Serial number', kind: 'Lookup', selects: { 'Link field': 'Equipment', 'Field to show': 'Serial number' } });
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Equipment' }).click();
  const rollup = { 'Table that links here': 'Work Orders', 'Link field': 'Equipment' };
  await addField(page, info, { name: 'Work orders', kind: 'Rollup', selects: { ...rollup, Function: 'Count' } });
  await addField(page, info, { name: 'Total cost', kind: 'Rollup', selects: { ...rollup, Function: 'Sum', 'Field to total': 'Cost' } });

  // One machine, opened on its own page.
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('JD 8245R');
  await page.getByLabel('Serial number', { exact: true }).fill('1RW8245RCLD012345');
  await page.getByRole('button', { name: 'Save' }).click();
  await openRecord(page, info, 1);                      // phone: link 'Open record 1'; desktop: first 'Open'
  const workOrders = page.getByRole('region', { name: 'Work Orders' });
  await expect(workOrders).toContainText('No linked records yet.');
  await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('0');
  await expectNoSidewaysScroll(page, info);

  // Two work orders added from the machine's page.
  for (const [title, cost] of [['Hydraulic leak', '1250.50'], ['Replace filter', '300']]) {
    await workOrders.getByRole('button', { name: 'Add Work Orders record' }).click();
    await expect(page.getByRole('group', { name: 'Equipment' }).getByRole('link', { name: 'JD 8245R' })).toBeVisible();
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByLabel('Cost', { exact: true }).fill(cost);
    await expectNoSidewaysScroll(page, info);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(workOrders.getByRole('link', { name: title })).toBeVisible();
  }
  await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('2');
  await expect(page.getByLabel('Total cost', { exact: true })).toHaveText('1550.5');
  await shot(page, info, 'equipment-record');

  // The work order shows the machine's serial number through the link.
  await workOrders.getByRole('link', { name: 'Hydraulic leak' }).click();
  await expect(page.getByLabel('Serial number', { exact: true })).toHaveText('1RW8245RCLD012345');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'work-order');

  // A machine with work orders can't be deleted.
  await page.getByRole('group', { name: 'Equipment' }).getByRole('link', { name: 'JD 8245R' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('This record is linked from 2 records in Work Orders. Remove those links first.');

  // A third work order picks the machine by searching.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/');
  // open Shop, then Work Orders; New record; Title 'Grease'; type 'jd' into 'Search for Equipment'; tap 'JD 8245R'; Save;
  // phone: row 3 shows 'JD 8245R' as text; desktop: group 'Equipment for record 3' has link 'JD 8245R'
  await expectNoSidewaysScroll(page, info);
});
```

Write the commented steps out in full with the labels above; `openRecord` is a helper in the spec file built from the first test's phone and desktop branches.

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm run e2e`
Expected: FAIL in all three projects, `signUpAndOpenShop` is not defined.

- [ ] **Step 3: Write the helpers and the steps; update the README and the carry-over notes**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every server and web test; both smoke tests in `desktop`, `phone` and `phone-webkit`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: equipment and work orders end to end; docs: stage 2 notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a 360 px screen a person can build Equipment and Work Orders, link them, see the serial number on a work order and the count and total cost on the machine, list a machine's work orders and add one from its page.
- A hidden field cannot be read through a lookup, a rollup, a link label or a search.
- A second account cannot see, link to, or list by anything in the first, by any route.

## Decisions made while planning

- Conflicts with the brief: none found. Every settled decision fits the code; the details below fill gaps the brief left open.
- Label field: the first field by position whose type is plain (text, number, date, checkbox, choice). A link, lookup or rollup is never a label, because the brief's fallback names "no plain field".
- Label text: numbers without trailing zeros (`trim_scale`), dates `YYYY-MM-DD`, checkboxes `Yes`/`No`; text that is only spaces counts as blank. Labels must read the same as the grid shows the value.
- A hidden label field gives `Record <id>` instead of falling to the next field, so one record's label does not change from one person to the next.
- `RecordDto` gains `label`, because the picker and the linked-records list need each record's label and the rule must live in one place (the server).
- Search matches the label as shown, `Record <id>` fallback included, so a record with a blank label can still be found and a hidden field is never searched.
- Search limits: trimmed, empty means no search; over 100 characters `Keep the search under 100 characters`; NUL `That search contains a character that can't be used`; not a string `Search must be text`. All 422, never 500.
- `linkField`/`linkedTo` messages: `Give both linkField and linkedTo`, `Can't list records by that field` (also for a hidden link field, so filtering cannot reveal it), `That record id is not valid`.
- Link writes accept only a string id; a JSON number is refused with `Pick a record from the list`, following the brief's "id string" and avoiding precision loss above 2^53.
- `<n> record(s)` is written as `1 record` or `<n> records`; the brief's parentheses read as notation.
- When several tables link to one record, the delete message names the link Postgres reports first and counts only that link's records; a deterministic full list is not needed to tell the person what to fix.
- Settings messages: `Only link, lookup and rollup fields have settings`, `Choose what this field connects to`, `Choose a table in this app`, `Choose a link field in this table`, `Choose a field in the linked table`, `Choose a link field in that table that points here`, `Choose count, sum, average, smallest or largest`, `Count doesn't use a field`, `Choose a number field`, `Choose a number or date field`; first failing check only, like stage 1's option checks.
- Required on lookup or rollup: field `required`, `A calculated field can't be required`.
- Settings can't change after creation (`A field's settings can't be changed`, 422), like a field's type; changing a link's target would orphan its values and dependents.
- Ids inside a body that are not in this app get a 422 field message, identical for missing, other-app and other-account ids; the `not_found` rule stays for ids in the path. This reveals nothing across accounts and lets the dialog show the message by the right control.
- Rollups with no children: count `0` and sum `0`; average, smallest and largest blank. Average is rounded to 6 decimal places, the precision numbers are stored with.
- The related tables' own `view` decisions apply: a hidden target field hides the lookup; a child table the caller can't view, or a hidden link or target field there, hides the rollup; the target's and child's record filters apply inside the subqueries. This is how "a hidden field never leaks through a side door" holds before stage 5 defines real rules.
- Writes read the record back on the same transaction instead of using `returning`, because `returning` subqueries see the table before the statement and a self-link rollup would miss the row just written (checked on Postgres 16). The read-back skips the main record filter, as stage 1's `returning` did.
- Link constraints, indexes and label aliases are named `k_<hex>`, `i_<hex>`, `l_<hex>` in `names.ts`; Postgres's default foreign key name for two 32-hex ids is cut at 63 characters, and an exact name lets a foreign key error be mapped back to its field.
- Link DDL locks the target record table `in share row exclusive mode` before altering the linking table, the same order a record delete takes, so the two cannot deadlock; `designTransaction` turns any remaining deadlock into `conflict`, `Someone else is changing this app. Try again.`
- Table dependents are fields on other tables that link to it, roll it up, or look up one of its fields; listed by table name, then field position. Deleting a table does not cascade (nothing else can depend on it once that list is empty); deleting an app does.
- Self-links are allowed for link and rollup fields. A parent page shows sections only for link fields in other tables, as the brief says; a self-link is reached through its records.
- The numeric cursor pattern for sort keys widens to 30 integer digits, because a sum can exceed the 15 digits any single number holds.
- Session expiry: the listener hears 401s from every path not under `/api/auth/` and acts only while someone is signed in; the message shows on the sign-in page as a status line and clears on sign-in. A `/api/me` failure other than 401 shows its message and `Try again`.
- `ApiFailure` gains `status` (0 when the server was not reached) as the "distinct" 401 report, rather than a new error code, so every existing check on `code` keeps working.
- The record page uses `refetchOnMount: 'always'` and waits for that fetch before showing the form, so a stale copy is never edited; an open form is still never replaced in the background.
- Picker: 20 results, 250 ms after typing stops, the first 20 by id when the box is empty; copy `Search for <label>`, `Change`, `Clear`, `No matching records`.
- Add field selects start blank and `Save` waits for each one, so no table, link or function is chosen by accident; kinds and functions with no valid choice are not listed.
- Linked sections: heading `<child table>`, or `<child table> (<link field>)` when one table links here twice; empty text `No linked records yet.`; sorted by id; 50 at a time.
- Prefilled new record: `/tables/<child>/records/new?link=<fieldId>&to=<recordId>`; the label comes from fetching the parent record, and Save returns to the parent so its rollups and list show the new record.
- Calculated values on the record page are `<output>` elements labelled by the field name, so they read as text and stay reachable by label.
- `tablesKey` moves to `useRecords.ts`, because `AddFieldDialog` now needs it and importing it from `TablePage` would make an import cycle.
- Shared server helpers live in `server/src/lib/common.ts`, one module as the brief suggests.
- The carry-over item "tenant table base-shape migrations" is not one of the brief's three; it moves to "Before real users" in the carry-over file.
- No new dependencies: the picker's wait and the linked lists use React and TanStack Query, which the app already has.
