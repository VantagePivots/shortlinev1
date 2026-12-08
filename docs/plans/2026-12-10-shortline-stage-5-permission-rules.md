# Shortline Stage 5 (Permission rules: roles, the person field, and rules on every read and write) Implementation Plan

**Goal:** People who are not the owner can use an app, each seeing and doing only what their role allows. The owner of Calaway Farms makes a role **Shop crew** in the Shop app: Work Orders can be viewed and changed but not added or deleted, and only where **Assigned To is me**; **Cost** is hidden, **Status** can be changed and **Due** is read-only; Equipment can be viewed only. He gives the role to a mechanic on the app's People page. The mechanic signs in on a phone and sees his own work orders and nothing else of them: in the grid, on record pages, in **Open work orders by machine** (whose counts and totals are of his records), on the home tiles, in an export and a print. Cost is nowhere he looks. He changes Status, cannot change Due, has no Delete and no design control, and the address of a work order that is not his answers as one that does not exist. A second role, **Office**, sees every work order and Cost, adds and deletes, and the same report gives the two people different totals, each right for what they may see. The owner can open the app as Shop crew, as the mechanic, to check all of that without signing in as him. When the owner changes the role while the mechanic's page is open, the mechanic's next read follows the new rule and a save that is no longer allowed is refused in plain words with nothing lost from the page.

**Architecture:** A role is one row of `core.roles` holding a checked JSON body (`RoleBody`): for each table it names, what may be done with its records, each field as shown, read-only or hidden, and one record rule in the filter model reports already use. A person's place in an app is `core.app_admins` (the built-in App admin, as today) or one row of `core.app_members` (one role); neither means the app does not exist for them. Everything is decided in one place and then carried by what stage 1 built: `resolveAppContext` reads the person's role and the app's design once per request and works out a `MemberAccess` (per table: rights, the fields hidden by the role or by what follows from it, read-only fields, the record rule as a `SqlFragment` with bound values, the person fields a new record is given); `authorize(ctx, action, tableId)` stays the one decision function and becomes a lookup in it; `RecordStore`, the read plan and the report statements already carry `hiddenFieldIds`, `readOnlyFieldIds` and `recordFilter` into every statement, the subqueries of lookups, rollups and link labels included, so a rule reaches every read path by being in the decision. What this stage adds to the store is on the write side (a saved record must still be one its writer can see; a link may only point at a record its writer can see; the read-back is a `view`), and around the store: what a person is *told* (table definitions, lists of forms and reports, the home list, messages) is cut to what they may see by one function, `seenTable`, and by the report checks beside it. "Me" is a new field kind, `user` (shown to people as **Person**): a `uuid` column that references `core.users`, read as the person's name, with the conditions `is me`, `is not me`, `is <person>`, `is empty`, `is not empty`. Seeing the app as a role is the same machinery asked for by a request header: a designer's context is replaced by that role's `MemberAccess` with every write switched off.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No dependency is added to any workspace.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 5 scope against the spec:** the spec's "Permissions" section whole ("Each user holds one role per app. A role sets, for each table: whether its records can be viewed, added, changed or deleted; which fields are hidden or read-only; which records are visible, by a rule such as 'Assigned To is me'. The server enforces these rules on every read and write. They apply the same way to reports, linked-record lists, lookups, rollups and exports... The account owner and app admins bypass role rules."), build-order item 5, and every item of `docs/notes/stage-1-carryover.md`, section "Stage 5 (permission rules)" (the table "The notes' stage 5 list" below says which task settles each). Out of scope, and written into the notes by Task 16: roles shared across apps, groups of people, field rules that depend on a record's values, a log of who saw what, per-form permissions, personal reports, a person field's default on a form (`me`), a person field in formulas and lookups, changing a person's name after they joined, removing a person from the account.

## Tasks

Two lanes are built side by side in separate checkouts: **S** touches `shared/` and `server/` only, **W** touches `web/` and `e2e/` only (and, in the last task, `README.md` and the notes). Task 1 is the contract both start from: every type, route, answer and message the lanes share. Between checkpoints a W task needs nothing of an S task but Task 1: it is built and tested against mocked answers in the shapes of "Shared Types and API contract". At a checkpoint both lanes are merged and the whole browser suite runs. Within a lane the tasks are in the order they are built.

| # | Lane | Task | Depends on | Checkpoint |
| --- | --- | --- | --- | --- |
| 1 | S | Shared types and the API contract: roles, rights, the person kind in the filter model | | both lanes start here |
| 2 | S | People have names; the tables for roles and membership; who is in an app | 1 | |
| 3 | S | The person field on the server: design, the store, the read plan, filters, grouping, export | 1, 2 | |
| 4 | W | The person field in the web: Add field, the grid, the record page, forms, the filter builder | 1 | |
| 5 | W | Checkpoint A: a person field end to end | 3, 4 | **A** |
| 6 | S | Roles: stored, checked and changed under the design lock | 1, 2 | |
| 7 | S | Who a person is in an app: the context, `authorize`, the record rule as SQL, membership | 3, 6 | |
| 8 | S | The record store under a role: writes | 7 | |
| 9 | S | What a person is told: tables, forms, reports, the home list, files, the export right | 7, 8 | |
| 10 | W | Design controls for designers only, and a person's rights on every page | 1, 4 | |
| 11 | W | The Roles page and the role editor | 1, 4, 10 | |
| 12 | W | The People page; names at sign-up and on joining | 1, 10, 11 | |
| 13 | W | Checkpoint B: Shop crew and Office, on a desktop and two phones | 6 to 12 | **B** |
| 14 | S | Seeing the app as a role: the server | 7, 9 | |
| 15 | W | Seeing the app as a role: the banner and the header | 1, 11, 12 | |
| 16 | W | Checkpoint C: seeing as a role, a role changed under an open page, README and notes | 13, 14, 15 | **C** (end to end) |

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No dependency is added and the lockfile does not change.
- One decision, one read path. Who may do what is decided only by `authorize` (`server/src/access/authorize.ts`) from the `AccessContext` that `resolveAppContext` made; nothing else reads `core.roles`, `core.app_members` or `core.app_admins` to decide access. Every read and write of a record table goes through `RecordStore` (`server/src/records/store.ts`) under a `Decision`; nothing in `server/src/roles/`, `server/src/access/`, `server/src/reports/`, `server/src/forms/` or `server/src/apps/` builds SQL over a record table. A record rule is in the `Decision` as a `SqlFragment`, so it is in every statement the store and the read plan build, with its values bound.
- What a person can read, they can read everywhere; what they cannot, nowhere. A field hidden from a person (by their role, or because it reads something hidden: a link to a table they cannot view, a lookup through or of a hidden field, a rollup over a table or field they cannot see, a formula that reads a hidden field) is absent from every answer: records, table definitions, form and report definitions, lists of fields, group names, sort keys, totals, exported files, and every message. A record outside a person's rule answers exactly as a record that does not exist. A table their role does not name, and an app they hold no role in, answer `not_found` with the same body as an id that names nothing.
- SQL names come only from `server/src/tenant/names.ts` (`qualified`, `columnName`, `quoteIdent`, and this stage's `userConstraintName`, `userIndexName`); every value a person typed, every record id, user id, role id and date is a bound parameter. A `SqlFragment` holds `?` only as a placeholder: `ruleFragment` is its one maker outside tests, and Task 7 pins that the SQL it writes has exactly as many `?` as values.
- Tenancy. Every new statement on `core.roles`, `core.app_members`, `core.app_admins` and `core.users` is confined to the caller's app or account (`where app_id = $n`, `where account_id = $n`). A role id, user id, table id or field id in a path or body that belongs to another app or account, a malformed id and an id that names nothing answer alike: `not_found` for a path, the same field message for a body.
- Errors are `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422, `busy` 503, in the `ApiError` shape, in words a farm office can act on. Every new statement runs under `storeError`, `plainly` (`server/src/forms/service.ts`, with words of its own for roles) or `designTransaction`. `forbidden` is for a person who can see the thing and may not do that to it (a save their role no longer allows, a design route, an export without the right); it never tells them something exists that they cannot see.
- Lock order for design changes, extended and not reordered: app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row, then `core.reports` rows in id order, **then `core.roles` rows in id order, then `core.app_members` and `core.app_admins` rows**, then `core.app_home_reports` rows. A role save takes every `core.tables` row of its app in id order and then its own row; a field delete takes its roles' rows after its reports' rows; a table delete takes its app's role rows before it drops the table; a change of a person's role takes the role's row (`for key share`) and then the member rows. No call takes a role row and then a table, form, field or report row. The comment at the top of `server/src/schema/service.ts` says so.
- Every rule is stated once and called: what a role may hold (`checkRole`), what follows from what it hides (`hiddenBy`), which fields a rule may use (`ruleFields`), which person fields a rule fills (`fillsOf`), what a person receives of a table (`seenTable`), a rule as SQL (`ruleFragment`, over `filterSql`), a person's name (`personNameSql`). Messages both sides show are constants in `shared`; the Messages table says where each lives.
- "Today" is never read from the clock inside a rule: `resolveAppContext` takes `now` in its options (the real clock when not given) for a rule with a date period, and `RecordStore` keeps its own `now`. Tests pass a fixed `now`.
- Nothing a person reads as a number is worked out in the browser. A report's totals for a person are the database's, over the records that person may see; the role editor's counts of people are the server's.
- Nothing a person typed is lost by a refused save, a role changed under the page, a version conflict or a session that ends: the role editor and the People page keep what was chosen, hold their controls (`holdProps`) while a save is out, and the role editor asks before leaving with changes (`useLeaveGuard`).
- One responsive web app, phone first. Every screen works at 360 px wide and the page never scrolls sideways; every control is at least `var(--tap)` (48 px) tall; every input has a visible label and a name unique within its line. A button held while its request is out uses `aria-disabled` through `holdProps` (`web/src/tables/hold.ts`) or the attribute with a guarded handler, never `disabled`, and keeps focus. Focus is never left on the page body by a control that removes or holds itself; a page reached after a save puts focus on its heading once. A message a person must hear is in a live region that exists before its words; a failure is a fresh keyed alert each time; a page that reads again after a failure says so over what it still shows.
- Interface copy says app, table, field, record, form, report, list, summary, chart, role, person and people. It never says column, row, query, user, permission set, entity or schema. The field kind `user` is **Person** wherever a person reads it.
- Tests are real code that can fail. Shared: Vitest. Server: Vitest against real Postgres, harnesses closed with `trackHarnesses()`; a test that replaces `authorize` restores it. Web: Testing Library through `renderApp`, `mockApi`, `mockApiHolding` and `mockApiGated` (`web/src/test-utils.tsx`); no sleeps; a focus assertion after an effect waits (`await vi.waitFor(() => expect(x).toHaveFocus())`); a replaced global is put back in `finally` or `afterEach`. Browser tests: Playwright in `desktop`, `phone` (360 x 740) and `phone-webkit`, written in the three checkpoint tasks only, with the helpers of `e2e/smoke.spec.ts`; `e2e/guard.ts` is not changed. Every behaviour has a test that fails without it.
- A task lists every existing test file whose expectations it changes. After every S task `npm test -w shared && npm test -w server && npm run typecheck -ws --if-present` passes; after every W task `npm test -w web && npm run typecheck -ws --if-present`; a checkpoint task runs `npm test && npm run typecheck -ws --if-present && npm run e2e` and reports the counts per project. The suites need the database the README's "Test" section starts (`npm run db`).
- Components are written as the code base writes them: a function with typed props and no declared return type.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after. Nothing in the repository says or hints how the code was produced.

## Review Focus

1. **A hidden field reached sideways.** Cost is hidden from Shop crew; `Doubled` is a formula that reads Cost, Equipment has a rollup **Total cost** over Work Orders' Cost, a report sorts by Cost, another only shows it, a form has an entry for it, and Equipment's record-name field is hidden from another role. None of them may show, name or be ordered by it: the formula and the rollup are absent from records and from `GET /api/tables/:id`; the report that sorts by it does not exist for the mechanic (lists, home, address) and the one that shows it comes without that field; the form comes without the entry; a record whose name field is hidden is named by its number in every link, picker and group (Task 1, `what a role hides takes with it everything that reads it …`; Task 9, `a hidden field is in no answer …` and `a hidden record-name field names records by their number …`).
2. **A rule that stops fitting.** A role's rule names a field; the field is deleted, or a stored rule is damaged. The delete is refused naming the role; a stored rule that no longer fits its table hides the table from that role and never shows every record (Task 6, `a field a role's rule uses can't be deleted …`; Task 7, `a rule that no longer fits its table hides the table, never shows it whole`).
3. **A save that would put the record out of its writer's sight, and a link to a record the writer cannot see.** The mechanic reassigns his work order to someone else, or links it to a machine his rule hides: both are refused in plain words, nothing is written, and a new record made without Assigned To is given him (Task 8, `a saved record must still be one its writer can see …`, `a link may only point at a record the writer can see …`, `a new record gets its maker in the person field the rule asks for …`).
4. **Two people, one report, one statement each.** The same summary and the same rollup read by Miguel, by Dana and by the owner give three sets of counts and totals, each the database's own over what that person may see, in a run, a tile's page, an export and a rollup shown through a lookup; and `is me` in a report's own filter is judged for whoever runs it (Task 9, `the same report gives each person the totals of the records they may see …`; Task 3, `is me is judged for the person asking`).
5. **A role changed, or taken away, while a page is open; and no role at all.** The next read follows the new rule; a save no longer allowed answers `forbidden` in the role's words and the page keeps what was typed; a person whose role was deleted, and a member never given one, get the same `not_found` as another account's owner on every route of the app (Task 7, `a member with no role gets the same 404 as another account on every route of the app`; Task 10, `a save the role no longer allows says so and keeps what was typed`; Task 16, the browser test).

---

## File Structure

```
shared/src/types.ts                          'user' field and value kinds, isMe/isNotMe, Person, AppRole, TableRights, roles, AppMember
shared/src/roles.ts                          ROLE_LIMITS, ROLE_MESSAGES, PERSON_MESSAGES, PERSON_CANT, checkRole, hiddenBy, ruleFields, fillsOf, linkedFromText
shared/src/filter.ts                         the user kind: operators, names, value check, clean, text
shared/src/forms.ts, shared/src/formula/check.ts   a person field as a form input; refused in a formula
shared/package.json                          the export "./roles"
shared/test/roles.test.ts, filter.test.ts, forms.test.ts, check.test.ts
server/migrations/012_roles.sql              core.users.name, the field type 'user', core.roles, core.app_members
server/src/tenant/names.ts                   userConstraintName, userIndexName
server/src/accounts/people.ts                personNameSql, appPeople, peopleOfApp, appMembers, setMemberRole
server/src/accounts/members.ts, routes.ts, server/src/auth/service.ts, routes.ts   a name at sign-up, on an invitation and on joining
server/src/schema/fieldTypes.ts, service.ts  the user column, its constraint and index; role rows in field and table deletes; the lock-order comment
server/src/records/validate.ts, readPlan.ts, filterSql.ts, reportSql.ts, store.ts   the person field; the store under a role
server/src/roles/service.ts, routes.ts, fields.ts   roles; what a field or table delete does to them
server/src/access/context.ts, authorize.ts   Role 'member', MemberAccess, Caller; authorize as a lookup; the action 'export'
server/src/access/roleAccess.ts              ruleFragment, roleAccess
server/src/access/seen.ts                    seenTable, seenTables, mayRun, seenReport
server/src/apps/service.ts, routes.ts, home.ts   listApps with roles; people, members; the home list a person may see
server/src/forms/service.ts, records.ts, routes.ts; server/src/reports/service.ts, export.ts, routes.ts; server/src/files/routes.ts
server/src/auth/routes.ts                    the See-As header on `req.me`
server/src/app.ts                            registerRoleRoutes
server/test/crew.ts                          the Shop crew and Office fixture
server/test/people.test.ts, user-field.test.ts, roles.test.ts, roles.routes.test.ts, role-access.test.ts, role-writes.test.ts, role-reads.test.ts, see-as.test.ts
server/test/ (expectations change)           access, apps, members, migrate, records.routes, reports.routes, schema, home, files.read, files.upload, store, validate
web/src/access.ts                            rightsOf, mayDesign
web/src/people/api.ts, PersonPicker.tsx      the app's people; the list a person is picked from
web/src/roles/api.ts, RolesPage.tsx, RoleEditor.tsx, PeoplePage.tsx, seeAs.ts, SeeAsBanner.tsx
web/src/api/client.ts                        the See-As header on api() and download()
web/src/App.tsx                              /apps/:appId/roles, /apps/:appId/roles/new, /roles/:roleId/edit, /apps/:appId/people; the banner
web/src/apps/AppPage.tsx, HomeTiles.tsx, HomeChooser.tsx, MembersPanel.tsx, AppListPage.tsx
web/src/tables/TablePage.tsx, RecordGrid.tsx, RecordPage.tsx, LinkedRecords.tsx, FieldMenu.tsx, AddFieldDialog.tsx, CellEditor.tsx, values.ts
web/src/forms/FormsSection.tsx, FormFields.tsx, FormEditor.tsx, FormPage.tsx; web/src/reports/ReportsSection.tsx, ReportPage.tsx, ReportDesigner.tsx, PrintView.tsx, FilterBuilder.tsx
web/src/auth/SignUpPage.tsx, AcceptInvitePage.tsx
web/src/styles.css                           the role editor, the People page, the banner
web tests                                    access.test.ts, people/PersonPicker.test.tsx, roles/RolesPage.test.tsx, RoleEditor.test.tsx, PeoplePage.test.tsx, SeeAs.test.tsx; additions to the tests of every page above
e2e/smoke.spec.ts                            three tests: a person field; Shop crew and Office; seeing as a role and a role changed under a page
README.md, docs/notes/stage-1-carryover.md
```

## Shared Types and API contract (after this stage)

```ts
// shared/src/types.ts — Task 1 adds these; lines marked are changed, every other type is as it is.
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup' | 'formula' | 'attachment' | 'user';        // 'user' added
export type ValueKind = 'text' | 'number' | 'date' | 'checkbox' | 'choice' | 'link' | 'attachment' | 'user';      // 'user' added
export type FilterOp = /* as today */ | 'isMe' | 'isNotMe';                                                       // two added; neither takes a value
/** A person field's value as read: the person's id and name, in the shape of a link's value. Written as the id, or null. */
export type UserValue = LinkValue;
/** A person as others in an app see them: their name, or their email while they have given none. */
export interface Person { userId: string; name: string }
export type AppRole = 'owner' | 'admin' | 'member';
export interface AppDef { id: string; name: string; role?: AppRole }               // role: always sent by GET /api/apps
/** What the reader may do with a table and its records. `readOnly`: ids of the fields they receive and may not change. */
export interface TableRights { design: boolean; add: boolean; change: boolean; delete: boolean; export: boolean; readOnly: string[] }
export interface TableDef { id: string; appId: string; name: string; labelFieldId: string | null; fields: FieldDef[]; access?: TableRights }   // access: always sent by the routes that answer a table
export type FieldRule = 'readOnly' | 'hidden';                                     // a field not named is shown
/** What a role allows on one table it names (a table it does not name cannot be viewed). `records`: null for every record. */
export interface TableRule { add: boolean; change: boolean; delete: boolean; export: boolean; fields: Record<string, FieldRule>; records: Filter | null }
export interface RoleBody { tables: Record<string, TableRule> }                    // by table id
export type RoleInput = { name: string } & RoleBody;                               // POST body; PATCH adds `version`
export type RoleDef = { id: string; appId: string; version: number } & RoleInput;
export interface RoleSummary { id: string; name: string; people: number }
/** A member of the account as an app's designers see them. `role`: 'owner', 'admin', a role's id, or null for none. */
export interface AppMember { userId: string; name: string; email: string; pending: boolean; role: string | null }

// shared/src/roles.ts — Task 1.
export const ROLE_LIMITS = { maxRoles: 50 } as const;
export const ADMIN_ROLE_NAME = 'App admin';
export const SEE_AS_HEADER = 'x-shortline-see-as';                                 // value: `<appId>/<roleId>` or `<appId>/<roleId>/<userId>`
export const ROLE_MESSAGES: { /* every text of the Messages table that starts ROLE_MESSAGES. */ };
export const PERSON_MESSAGES: { pick: string; gone: string };
export const PERSON_CANT: { nameRecords: string; beLookedUp: string; beRolledUp: string; beDefaulted: string };
export const personInFormula: (name: string) => string;
export const rolesUseField: (names: readonly string[]) => string;
/** The fields of a table a record rule may use: text, number, date, checkbox, choice, link and person fields, in position order. */
export function ruleFields(table: TableDef): FieldDef[];
/** The person fields a new record is given its maker in: those the rule requires to be `is me` (see Task 1). */
export function fillsOf(rule: Filter | null, table: TableDef): string[];
/** For each table the role names: the ids of its fields the role's people do not receive, set by the role or following from it. */
export function hiddenBy(role: RoleBody, tables: readonly TableDef[]): Map<string, Set<string>>;
/** The one check of a role body. On success the body as stored. Problems by place (below). */
export function checkRole(raw: unknown, tables: readonly TableDef[]): { ok: true; role: RoleBody } | { ok: false; problems: Record<string, string> };
/** Why a record can't be deleted while others link to it: `seen` of `table` the reader may see, `unseen` they may not. */
export function linkedFromText(seen: number, table: string | null, unseen: number): string;
```

Types more than one task uses, each made by the task named:

```ts
// server/src/access/context.ts (Task 7; `seeAs` and `seeingAs` used from Task 14)
export type Role = 'owner' | 'admin' | 'member';
export interface TableAccess {
  add: boolean; change: boolean; delete: boolean; export: boolean;
  hidden: ReadonlySet<string>; readOnly: ReadonlySet<string>;
  recordFilter: SqlFragment | null;          // the record rule over the table's own columns, unqualified; `?` placeholders
  fills: readonly string[];                  // person fields a new record gets `me` in when its maker set none
}
export interface MemberAccess { roleId: string; roleName: string; me: string; seeingAs: boolean; tables: ReadonlyMap<string, TableAccess> }
/** `member` is there exactly when `role` is 'member'. An owner's and an admin's context has the four keys it has today. */
export interface AccessContext { userId: string; accountId: string; appId: string; role: Role; member?: MemberAccess }
export interface SeeAs { appId: string; roleId: string; userId: string | null }
export interface Caller extends Me { seeAs?: SeeAs }
/** Who `is me` means for this context: the person, or the one a designer is seeing the app as. */
export const meOf = (ctx: AccessContext): string => ctx.member?.me ?? ctx.userId;
// server/src/access/authorize.ts (Task 7)
export type Action = 'view' | 'add' | 'change' | 'delete' | 'design' | 'export';
export interface Decision {
  allowed: boolean; hiddenFieldIds: ReadonlySet<string>; readOnlyFieldIds: ReadonlySet<string>; recordFilter: SqlFragment | null;
  fill?: { fieldIds: readonly string[]; userId: string };   // only on a member's `add` decision that has something to fill
}
// web/src/access.ts (Task 10)
export const FULL_RIGHTS: TableRights;       // everything allowed, no read-only field: what a table read without `access` means
export function rightsOf(table: TableDef): TableRights;
export function mayDesign(app: AppDef | undefined): boolean;   // true unless role is 'member'
// web/src/roles/seeAs.ts (Task 15)
export interface SeeingAs { appId: string; appName: string; roleId: string; roleName: string; userId: string | null; userName: string | null; people: Person[] }
```

### What a role holds and how it is checked

A role body is written as `RoleBody`. `checkRole` reads `unknown` and never throws; it gives every problem it can judge, by place:

| Place | Problem |
| --- | --- |
| `tables` | not an object, or a key that is no table of the app (`ROLE_MESSAGES.tables`) |
| `tables.<tableId>.rights` | `add`, `change`, `delete` or `export` is not true or false (`rights`) |
| `tables.<tableId>.fields` | not an object, or a key that is no field of the table (`fields`) |
| `tables.<tableId>.fields.<fieldId>` | a value that is not `readOnly` or `hidden` (`fieldRule`); with `add`, a field the table requires that the role hides or makes read-only and that the rule does not fill (`requiredField`) |
| `tables.<tableId>.records` | the filter as a whole (`filterProblems`' `filter` messages) |
| `tables.<tableId>.records.<n>` | condition n: the filter model's own message; a field that is not one of `ruleFields` (`ruleField`); a field the role hides, by its own choice or by what follows from it (`ruleHidden`) |

- Stored on success: for each table sent, `{ add, change, delete, export, fields, records }` with only those keys; `fields` holds only fields of the table whose rule is `readOnly` or `hidden`, and `readOnly` on a lookup, rollup or formula is not stored (a calculated field is never written); `records` is `cleanFilter`'s form, or null when no conditions were sent. A table that is to be invisible is simply not sent: "change without view" cannot be written.
- `hiddenBy` works to a fixed point over all the app's tables: a field the role marks `hidden`; a link whose target table the role does not name; a lookup whose link is hidden, whose target table is not named or whose target field is hidden there; a rollup whose child table is not named, or whose link or totalled field is hidden there; a formula any of whose fields (through other formulas) is hidden. A table the role does not name has no entry.
- `fillsOf`: with `match: 'all'`, every person field with a condition `isMe`; with `match: 'any'`, that field only when the rule is that one condition; otherwise none.
- The name is checked by the server (`checkName(raw, 'Role')`, and `ADMIN_ROLE_NAME` in any capitals is refused with `ROLE_MESSAGES.reserved`); a taken name is `conflict` `A role named "<name>" already exists`.

### Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/apps` | | `AppDef[]` with `role`: every app for the owner; for anyone else the apps they are App admin of or hold a role in | signed in |
| `GET /api/apps/:appId/people` | | `Person[]`: the owner, the App admins and everyone holding a role in the app, by name ignoring case, then id | open the app |
| `GET /api/apps/:appId/members` | | `AppMember[]`: every member of the account, the owner first, then by name | design |
| `PUT /api/apps/:appId/members/:userId` | `{ role: 'admin' \| <roleId> \| null }` | the `AppMember` as it now is | design; giving or taking `admin` needs the owner |
| `GET /api/apps/:appId/roles` | | `RoleSummary[]` by name ignoring case, then id | design |
| `POST /api/apps/:appId/roles` | `RoleInput` | 201 `RoleDef` (version 1) | design |
| `GET /api/roles/:roleId` | | `RoleDef` | design |
| `PATCH /api/roles/:roleId` | `RoleInput & { version }` | `RoleDef` with the version raised by one | design |
| `DELETE /api/roles/:roleId` | | 204; its people hold no role | design |
| `POST /api/auth/signup`, `POST /api/account/invites`, `POST /api/auth/accept-invite` | each also takes an optional `name` (1 to 80 characters after trimming) | as today | as today |

Changed answers of existing routes:

- `GET /api/tables/:tableId`, `GET /api/apps/:appId/tables`, and the `table` of `GET /api/forms/:formId` and `GET /api/reports/:reportId`: the table as the reader may see it (`seenTable`): without the fields hidden from them, `labelFieldId` null when that field is hidden, and `access` always there. The tables list holds only tables the reader may view.
- `GET /api/apps/:appId/forms`, `GET /api/tables/:tableId/forms`: forms of tables the reader may view. `GET /api/forms/:formId`: without the entries of fields hidden from the reader.
- `GET /api/apps/:appId/reports`, `GET /api/tables/:tableId/reports`, `GET /api/apps/:appId/home`: only reports the reader may run (`mayRun`): the table is one they may view, no field the report filters, sorts, groups or totals by is hidden from them, and a list still shows a field. `columns` and `uses` name only fields they receive. `GET /api/reports/:reportId`, its `run` and its `export` answer `not_found` for any other report.
- `GET /api/reports/:reportId/export`: `forbidden` `ROLE_MESSAGES.cantExport` without the export right.
- `POST /api/tables/:tableId/fields/:fieldId/files`: allowed to a person who may add or change records of the table and may write the field.
- Every route under an app answers `not_found` (`Not found`) to a member of the account who is neither its owner, an App admin of it, nor holder of a role in it, where it answered `forbidden` before; and every route under a table answers `not_found` to a member whose role does not name the table.
- A write a member's role does not allow answers `forbidden` with `ROLE_MESSAGES.cantAdd`, `cantChange` or `cantDelete`; a design route answers a member `forbidden` `You don't have access to this app`, as today.
- A request that carries `SEE_AS_HEADER` naming an app the caller designs is answered for that app as the role (and person) it names, with every write to that app refused (`forbidden`, `ROLE_MESSAGES.seeingAs`) — deleting the app and the `/admins` writes included; naming a role or a person that is not there, or naming an app the caller has a place in but does not design, `conflict` `ROLE_MESSAGES.seeAsGone`. For any other app, and from anyone with no place in the named app, the header changes nothing. A table's `access` while seeing is the role's own (`add`, `change`, `delete`, `export`, `readOnly`), as a person holding the role gets it, and every other read answer is the role holder's, byte for byte; every write to what the role can see is still refused 403 before its body is looked at, and a write to what it cannot see is not found, as for its people. Design reads while seeing (`members`, `roles`, a role, `admins`, `files/count`, report preview) are refused as they are to the role's people (403 `You don't have access to this app`).

Pages: `/apps/:appId/roles` (the roles), `/apps/:appId/roles/new` and `/roles/:roleId/edit` (the role editor), `/apps/:appId/people` (who has which role).

### What the person field supports in this stage

| Where | This stage |
| --- | --- |
| Shared types, `fieldValueKind`, the filter model | yes: the kind `user`; `is me`, `is not me`, `is`, `is not`, `is empty`, `is not empty` |
| Design (`addField`, `deleteField`) | yes: a `uuid` column referencing `core.users (id) on delete set null`, with an index; no settings; Required is offered |
| The record store | yes: written as a person's id; must be a person of the app (the owner, an App admin or a role holder); read as `{ id, label }` with the person's name |
| The grid and the record page | yes: a list of the app's people (`PersonPicker`), saved as any cell is |
| Forms | yes as an input, shown, required or kept; no default and not hidden with one (`PERSON_CANT.beDefaulted`) |
| The filter builder and reports' filters | yes, with `is me` judged for whoever runs the report |
| Sorting (grid and reports) and grouping (lists and summaries) | yes, by the person's name; a group's value is the person's id |
| Totals | no (it holds no number) |
| Export and print | yes: the name |
| Charts and tiles | yes, as any grouping |
| Naming records | no (`PERSON_CANT.nameRecords`) |
| Lookups and rollups of it | no (`PERSON_CANT.beLookedUp`, `beRolledUp`); a rollup that counts is unaffected |
| The formula language | no (`personInFormula`) |
| Record rules | yes |

### The notes' stage 5 list

| Line of `docs/notes/stage-1-carryover.md`, "Stage 5 (permission rules)" | Settled by |
| --- | --- |
| `GET /api/tables/:tableId` and `GET /api/apps/:appId/tables` return every field definition | Task 9 (`seenTable`, `seenTables`) |
| `RecordStore.create` does not apply the record filter | Task 8 (the read-back under `view` with its filter; a record out of sight is not saved) |
| A required read-only field missing on create reports "This field is required" | Task 8 (required is not asked of a field its writer cannot write) and Task 1 (`requiredField` refuses the role) |
| `listTables` should take an access context | Task 9: the route calls `seenTables(pool, ctx)`; `listTables(pool, appId)` stays the whole design, for designers and the server's own reads |
| `?` is reserved as the placeholder in `SqlFragment` | Kept, pinned by Task 7: `ruleFragment` is the one maker and its test counts placeholders for every kind and condition; typed text is always a bound value |
| Writing a link to a target record outside the target's record filter is accepted | Task 8 |
| The "linked from <n> records" count includes child records outside the caller's record filter | Task 8 (`linkedFromText`) |
| Dependents messages name tables and fields whatever the caller's hidden fields | Kept: they are answered only by design routes, which Task 7 closes to everyone but designers, who see every field. The one a member can meet, a record's "linked from", is Task 8 |
| `GET /api/apps/:appId/tables` shows link settings and tables the caller may not view | Task 9 |
| A hidden record-name field turns labels into `Record <id>` | Kept, and said: a record has one name for everyone or its number, so one record is never two names in two people's reports of the same data, and no field becomes a name its designer did not choose. The role editor says so where a role hides a table's record-name field (Task 11, `namedByNumberText`) |
| The formula editor checks against every field, and formula refusals name fields | Kept: design routes only (Task 7); a formula that reads a hidden field is itself hidden (Task 1, `hiddenBy`) |
| A write's read-back applies the write decision's hidden fields and is not filtered | Task 8 |
| Per-form permissions | Stays in the notes (not in the spec) |
| The Forms section's Edit, Delete and New form, and the designer, are shown to everyone | Task 10 |
| The record store answers `Unknown field` for a value sent for a field the person cannot see | Task 9 (the table read leaves hidden fields out, so a page never sends one; the answer stays, and is the same as for a field that does not exist) |
| On a form save that is refused, the extra messages come from the validator run without read-only fields | Task 9 (`formValues` takes the writer's read-only fields) |
| Uploading needs the `change` decision | Task 9 |
| `GET /api/tables/:tableId/files/count` and the delete questions count files the caller may not see | Kept for the count route and the field and table questions: design only. A record's delete question counts the files the person sees; deleting a record deletes all of it, which the role editor says beside Delete (Task 11) |
| `Edit report`, `New report`, `Edit` and `Delete` show for everyone | Task 10; the routes are closed by Task 7 |
| Personal reports | Stays in the notes (not in the spec) |
| A report's description names its fields whatever the caller's hidden fields | Task 9 (a report that uses a hidden field does not exist for that reader; the table sent with a report is the seen one) |
| The delete question of a field names the lists it is taken off | Kept: design only |
| An export right | Tasks 1, 9 and 10 |
| `Choose reports` shows for everyone; `PUT /api/apps/:appId/home` needs `design` | Task 10; the route is closed by Task 7 |
| `GET /api/apps/:appId/home` lists every chosen report whatever the caller may view | Task 9 |
| A tile names its report's table and fields whatever the caller's hidden fields | Task 9 |

Two lines elsewhere in the notes are settled with these: "Filtering by 'me' (needs a person field, stage 5)" under "Reports, later" (Task 3), and "The read-back after a write is planned under the write's decision" under "Before real users" (Task 8).

## Messages (each written here once; `shared/src/roles.ts` when no file is named)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `ROLE_MESSAGES.reserved` | `App admin is the built-in role. Choose another name.` | role save: `name` |
| `ROLE_MESSAGES.tables` | `Choose tables of this app` | role save: `tables` |
| `ROLE_MESSAGES.rights` | `Say for each of add, change, delete and export whether it is allowed` | role save: `tables.<id>.rights` |
| `ROLE_MESSAGES.fields` | `Choose fields of this table` | role save: `tables.<id>.fields` |
| `ROLE_MESSAGES.fieldRule` | `Choose shown, read-only or hidden` | role save: `tables.<id>.fields.<fieldId>` |
| `ROLE_MESSAGES.requiredField` | `People with this role add records and this field is required, so it must be shown and not read-only` | role save and the editor, under the field |
| `ROLE_MESSAGES.ruleField` | `A rule can use a text, number, date, checkbox, choice, link or person field` | role save and the editor, under the condition |
| `ROLE_MESSAGES.ruleHidden` | `This role hides this field, so the rule can't use it. Show the field or change the rule.` | role save and the editor, under the condition |
| `ROLE_MESSAGES.changed` | `Someone else saved this role while you were changing it.` | role save, 409 `conflict`; `version` when it is not a whole number from 1 |
| `ROLE_MESSAGES.tooMany` | `An app can have up to 50 roles` | role create, 422 `invalid` |
| `roleNameTaken(name)` | `A role named "<name>" already exists` | role save, 409 `conflict`; shown under the name |
| `rolesUseField(names)` | `Roles depend on this field: Shop crew, Office` | field delete, 409 `conflict` |
| `rolesUseChoice(names)` | `Roles' record rules use a choice you are removing: Office, Shop crew` (the same words for one role) | field change that takes away a choice a role's record rule names, 409 `conflict`; the `Edit choices` dialog's alert |
| `ROLE_MESSAGES.memberRole` | `Choose App admin, a role of this app, or no role` | member save: `role` |
| `ROLE_MESSAGES.ownerOnly` | `Only the account owner can give or take away App admin` | member save, 403 `forbidden` |
| `ROLE_MESSAGES.ownerFixed` | `The account owner always has full access` | member save for the owner, 422 `invalid` |
| `ROLE_MESSAGES.cantAdd` | `Your role can't add records to this table.` | record create, upload: 403 `forbidden` |
| `ROLE_MESSAGES.cantChange` | `Your role can't change records in this table.` | record change, upload: 403 `forbidden` |
| `ROLE_MESSAGES.cantDelete` | `Your role can't delete records in this table.` | record delete: 403 `forbidden` |
| `ROLE_MESSAGES.cantExport` | `Your role can't export or print this table's reports.` | export: 403 `forbidden`; the print view |
| `ROLE_MESSAGES.outOfSight` | `Not saved: with these values this would not be a record you can see.` | record create and change: 422 `invalid`, no field |
| `ROLE_MESSAGES.seeingAs` | `You are seeing this app as a role, so nothing can be changed.` | any write while seeing as a role to what the role can see: 403 `forbidden`; the page's alert, with no `Reload` |
| `ROLE_MESSAGES.seeAsGone` | `The role or person you were seeing this app as is no longer there.` | any request while seeing as a role: 409 `conflict`; the banner then ends it |
| `linkedFromText(3, 'Work Orders', 0)` | `This record is linked from 3 records in Work Orders. Remove those links first.` (`1 record`) | record delete, 409 `conflict` (today's words) |
| `linkedFromText(2, 'Work Orders', 1)` | `This record is linked from 2 records in Work Orders and 1 other record you can't see. It can't be deleted until those links are removed.` (`2 other records`) | record delete, 409 |
| `linkedFromText(0, null, 3)` | `This record is linked from 3 other records you can't see, so it can't be deleted.` (`1 other record`) | record delete, 409: none of the linking records, or their table, can be seen |
| `PERSON_MESSAGES.pick` | `Pick a person from the list` | record save: under the person field (not an id, or not a person of this app) |
| `PERSON_MESSAGES.gone` | `That person is no longer in this app` | filter save: under a condition `is <person>`; the builder's note |
| `FILTER_MESSAGES.person` (`shared/src/filter.ts`) | `Choose a person` | filter save and the builder: a person condition without one |
| `PERSON_GONE_NAME` (`shared/src/filter.ts`) | `a person no longer in this app` | a condition in words (`Assigned To is a person no longer in this app`) |
| `OP_NAMES.isMe`, `OP_NAMES.isNotMe` (`shared/src/filter.ts`) | `is me`, `is not me` | the builder's Condition list; a filter in words (`Assigned To is me`) |
| `PERSON_CANT.nameRecords` | `A person field can't name records` | `labelFieldId` |
| `PERSON_CANT.beLookedUp`, `beRolledUp` | `A person field can't be shown by a lookup`, `A person field can't be totalled by a rollup` | add field: `targetFieldId` |
| `PERSON_CANT.beDefaulted` | `A person field can't be hidden or given a default` | form save: under the field |
| `personInFormula(name)` | `"Assigned To" holds a person, so a formula can't use it` | formula check |
| `MSG_NAME` (`server/src/auth/routes.ts`) | `Keep the name under 80 characters` | sign-up, invite, accept: `name` |
| `SEEN_AS_TEXT` (`web/src/roles/SeeAsBanner.tsx`) | `Seeing Shop as Shop crew, as Miguel Ortiz. Nothing in Shop can be changed until you stop.` (without `, as …` when no person is chosen) | the banner, on every page; said once in the status `Seeing as a role` after a start or a person change |
| `SEEN_AS_SHORT(role)` (`web/src/roles/SeeAsBanner.tsx`) | `Seeing as Shop crew` | the banner below 640 px, in place of the sentence (hidden from screen readers, which hear the sentence) |
| `SEE_AS_ENDED` | `The role or person you were seeing this app as is no longer there, so you are back to designing.` | shown where the banner was, and said once, after seeing ends by itself |
| `seeAsNoDesignText(app, role)` (`web/src/roles/SeeAsBanner.tsx`) | `You are no longer seeing Shop as Shop crew: you no longer design this app.` | in place of `SEE_AS_ENDED` when the apps list then says the designer no longer designs the app |
| `PEOPLE_LOADING`, `peopleUnreadText(message)` (`web/src/people/PersonPicker.tsx`) | `Loading people...`; `The people of this app couldn't be read. <message>` | under a person picker while its list is read; its alert, with `Try again` |
| `ADMIN_LINE` (`web/src/roles/RolesPage.tsx`) | `Can change everything in this app. Given on the People page.` | the Roles page, under `App admin` |
| `noRolesText` (`web/src/roles/RolesPage.tsx`) | `No roles yet. People who are not the owner or an App admin need a role to open this app.` | the Roles page |
| `peopleText(n)` | `No people`, `1 person`, `3 people` | under each role |
| `deleteRoleQuestion(name, n)` | `Delete "Shop crew"? Its 3 people will have no role in this app and will not be able to open it. This can't be undone.` (`Its 1 person will`; `Delete "Shop crew"? This can't be undone.` for none) | the delete dialog |
| `LEAVE_ROLE` (`web/src/roles/RoleEditor.tsx`) | `Leave this page? The changes to this role will be lost.` | leaving the editor with changes |
| `SAVING_ROLE` | `Saving the role...` | beside `Save` while a save is out |
| `ROLE_HINT` | `A table that is not ticked can't be opened by people with this role. A field added later is shown to them until it is hidden here.` | the top of the editor |
| `DELETE_HINT` | `Deleting a record deletes all of it, with any fields and files this role hides.` | beside `Delete records` when it is ticked and the role hides a field of the table |
| `alsoHiddenText(names)` | `Also hidden, because they read a hidden field or a table this role can't open: Doubled, Machine total.` | under a table's fields |
| `namedByNumberText(field)` | `This role hides Name, which names this table's records, so its people see them as Record 12, Record 13 and so on.` | under a table's fields |
| `reportsLostText(names)` | `People with this role will not see these reports, which use a hidden field: Costs by machine.` | under a table's fields |
| `RULE_NONE` | `No conditions: every record of this table.` | the rule builder with no conditions |
| `fillsText(name)` | `A new record is given its maker in Assigned To when they set no one.` | under a rule that `fillsOf` |
| `NO_TABLES` | `This app has no tables yet. Make a table first, then say what this role may do with it.` | the editor of an app without tables |
| `roleSavedText(person, place)` (`web/src/roles/PeoplePage.tsx`) | `Miguel Ortiz now has the role Shop crew.`; `Miguel Ortiz now has no role in this app.`; `Miguel Ortiz is now an App admin.`; `Miguel Ortiz now has a role in this app.` (a role the page has not read) | the People page's status line after each save |
| `PEOPLE_HINT` | `The owner and App admins can change everything in this app. Everyone else needs a role to open it.` | the top of the People page |
| `NO_ROLES_YET` | `Make a role first, then give it to people here.` | the People page of an app with no roles (with the button `New role` on its own line) |
| `NO_APPS_MEMBER` (`web/src/apps/AppListPage.tsx`) | `You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.` | the app list of a member with no apps (replaces `… to add you as an admin.`) |
| `READ_ONLY_NOTE` (`web/src/tables/RecordPage.tsx`) | `Your role can view this record but not change it.` | the record page without the change right |
| `GIVEN_VALUE_BROKEN` (`shared/src/forms.ts`) | `A value this app fills in for you no longer works. Ask the person who set up the app to fix it.` | record create through a form: 422 `invalid`, no field (a hidden default that no longer works) |
| `checkName(…, 'Your')` (`server/src/lib/common.ts`) | `Your name contains a character that can't be used` | sign-up, invite, accept: `name` |
| `NO_TABLES_MEMBER` (`web/src/apps/AppPage.tsx`) | `Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.` | the app page of a member whose role opens no table |
| `APPS_UNREAD` (`web/src/apps/AppPage.tsx`) | `Your apps couldn't be read, so the ways to change this app are not shown.` (then the failure's words, with `Try again`) | the app page; the design pages' gate (`web/src/designGate.tsx`) under the page's title |
| `NO_FIELDS_SEEN` (`web/src/tables/RecordGrid.tsx`) | `This table has no fields yet.` | the grid, the record page and the new-record page, for someone who may not design |
| `NONE_TO_FILL` (`web/src/forms/FormEntry.tsx`) | `This table has no fields to fill in yet.` | the new-record page, for someone who may not design, when every field is calculated |
| `NONE_TO_FILL_ROLE` (`web/src/forms/FormEntry.tsx`) | `Your role lets you fill in nothing on this form.` | the new-record page and a form's new entry, for someone whose role makes every field they could fill in read-only |
| `FILLED_BY_APP` (`web/src/forms/FormFields.tsx`) | `Filled in by this app` | a form's new entry: a read-only link field the app fills with a record the reader cannot see |
| `NO_RECORDS_ADD` (`web/src/tables/RecordGrid.tsx`) | `No records yet. Use New record to add one.` | the grid, for someone who may add but not design |
| `NO_RECORDS_SEEN` (`web/src/tables/RecordGrid.tsx`) | `No records.` | the grid, without the right to add and without a record rule |
| `NO_RECORDS_RULED` (`web/src/tables/RecordGrid.tsx`) | `No records you can see.` | the grid, when the reader's role has a record rule on the table (`access.ruled`) |
| `listPartText(result, false)` (`web/src/reports/ReportResult.tsx`) | `Records 1–100 of 2,100, page 1 of 21.` (without ` Use Print on the report to print every record.`) | the printed line of a list's own page, for a reader whose role can't export or print |
| `ROLES_STALE` (`web/src/roles/RolesPage.tsx`) | `The roles couldn't be read again, so this list may be out of date.` (then the failure's words) | the Roles page, over a list already shown |
| `Loading roles...`, `Loading role...` (`RolesPage.tsx`, `RoleEditor.tsx`) | as written | the Roles page and the role editor while they read |
| `SAVE_OVER_HINT` (`web/src/roles/RoleEditor.tsx`) | `Save over their changes keeps what you chose here and replaces what they saved.` | the role editor's conflict alert, beside `Save over their changes` |
| `ROLE_GONE` (`web/src/roles/RoleEditor.tsx`) | `Not saved. This role was deleted while you were changing it. Your choices are still here: copy what you need, then go back to the roles.` (with the link `Back to roles`) | the role editor, a save or `Save over` answered `not_found` |
| `fieldsChangedText(tables)` | `The fields of Work Orders have changed since this page was opened. Reload to carry on; your choices are kept.` (after `Not saved. `) | the role editor's alert, with `Reload` |
| `fieldsReadText(tables)` | `The fields of Work Orders were read again. Choices for fields no longer there are left out.` | the editor bar's status line after `Reload` |
| `ruleFieldGoneText(table)` | `The rule for Work Orders names a field that is no longer there. Change it before saving.` | the role editor after `Reload`, for a rule that names a field that is gone |
| `fieldsSummaryText(readOnly, hidden, attention)` (`web/src/roles/TablePart.tsx`) | `Fields: all shown`, `Fields: 2 read-only`, `Fields: 1 hidden`, `Fields: 2 read-only, 1 hidden`; with `. 1 needs attention` / `. 2 need attention` (accessible name `<table>, Fields: …`) | the button that folds a ticked table's fields in the role editor |
| `PEOPLE_STALE` (`web/src/roles/PeoplePage.tsx`) | `The people couldn't be read again, so this list may be out of date.` (then the failure's words) | the People page, over a list already shown |
| `PEOPLE_ROLES_STALE` | `The roles couldn't be read again, so the roles offered may be out of date.` | the People page, when the roles' read fails over roles already shown |
| `ROLE_BEING_READ` | `Role being read...` | the People page: the selected, held option of a role the page has not read yet |
| `personLeftText(person)` | `Miguel Ortiz is no longer in this account.` | the People page, a save for someone who has left the account |
| `Loading people...` | as written | the People page's status line while it reads (the picker's `PEOPLE_LOADING` has the same words) |
| `People of <app>` (`web/src/apps/MembersPanel.tsx`) | `People of Shop` | the account's people panel: a link to each app's People page (replaces `Admin of <app>`) |

Words used exactly so: the links and buttons `Roles`, `People`, `New role`, `Edit`, `Delete`, `Save`, `Save over their changes`, `Try again`, `See the app as this role`, `Stop`, `Back to <app>`, `Back to roles`; the labels `Role name`, `Can open this table`, `Add records`, `Change records`, `Delete records`, `Export and print`, `Shown`, `Read-only`, `Hidden`, `Records must match`, `Person`, `Role of <name>` (options `No role`, the app's roles by name, `App admin`), `Seeing as` (options `Yourself`, then the role's people), `Your name`, `Name`; the editor's parts `What people may do`, `Fields`, `Which records`; the field kind `Person` and its picker's empty option `No one`; the badges `Owner`, `App admin`, `Invited`. Messages that already exist and are used as they are: `Not found`, `Some fields need attention`, `You don't have access to this app`, `Unknown field`, `You can't change this field`, `That record no longer exists`, `Not saved. <message>` (`notSaved`), `Someone else is changing this app. Try again.`, `This <what> doesn't exist or you don't have access to it.` (`NotFound`), `Your session ended. Sign in, then try again.`.

---

### Task 1 (S): Shared types and the API contract

**Files:**
- Create: `shared/src/roles.ts`, `shared/test/roles.test.ts`
- Modify: `shared/src/types.ts` (every type in "Shared Types"), `shared/src/filter.ts` (the kind `user`), `shared/src/forms.ts` (`isFormInputField`, `formDesignProblems`), `shared/src/formula/check.ts` (a person field in a formula, as a lookup's or rollup's target), `shared/package.json` (`"./roles": "./src/roles.ts"` in `exports`)
- Modify (expectations change): `shared/test/filter.test.ts`, three places, because the filter model gains a kind, two conditions and a message:
  - in `the limits and every message a filter gives are stated once`, the expected `FILTER_MESSAGES` gains `person: 'Choose a person',` after `recordGone`;
  - the expectation that starts `expect(Object.fromEntries(Object.entries(OPERATORS).map(([k, ops]) => [k, ops.map((op) => OP_NAMES[op])]))).toEqual({` gains `user: ['is me', 'is not me', 'is', 'is not', 'is empty', 'is not empty'],`;
  - `expect(NEGATED).toEqual({ isNot: 'is', notContains: 'contains', ne: 'eq', notEmpty: 'empty', notChecked: 'checked' });` gains `isNotMe: 'isMe'`, and the line before it (`takesNoValue`) gains `'isMe', 'isNotMe'` with `true, true`.
- Test: `shared/test/roles.test.ts`, `shared/test/filter.test.ts`, `shared/test/forms.test.ts`, `shared/test/check.test.ts`

**Interfaces:**
- Consumes: `filterProblems`, `cleanFilter`, `fieldValueKind`, `FILTER_MESSAGES` (`shared/src/filter.ts`); `formulaRefs`, `readFormulaConfig`, `isCalculatedFieldType` (`shared/src/formula`); `isFormInputField` (`shared/src/forms.ts`).
- Produces: everything under "Shared Types and API contract", "What a role holds and how it is checked" and the Messages table's shared constants. In detail:
  - `shared/src/filter.ts`: `fieldValueKind` gives `'user'` for a person field; `OPERATORS.user = ['isMe', 'isNotMe', 'is', 'isNot', 'empty', 'notEmpty']`; `OP_NAMES.isMe = 'is me'`, `isNotMe = 'is not me'`; `takesNoValue` is true of both; `NEGATED.isNotMe = 'isMe'`. A person condition's value (for `is`, `is not`) is `{ id }` with a uuid in any capitals, else `FILTER_MESSAGES.person`; `cleanFilter` keeps it as `{ id: <lower case>, label: null }`; `conditionText` reads it by its `label`, or `PERSON_GONE_NAME` when that is null. `filterLinks` still names only link fields; a new `filterPeople(filter, scope): { fieldId: string; id: string }[]` names the people.
  - `shared/src/forms.ts`: `isFormInputField` is true of a person field; `formDesignProblems` gives `PERSON_CANT.beDefaulted` for a person entry that is hidden or has a default (it may be kept and required).
  - `shared/src/formula/check.ts`: the check refuses a formula that names a person field with `personInFormula(field.name)`, beside the line `if (field.type === 'attachment') refuse(attachmentInFormula(field.name));`; `lookupTargetProblem` and `rollupTargetProblem` give `PERSON_CANT.beLookedUp` and `beRolledUp` for one, as they do for an attachment field. `fieldFormulaType` gives null for it (`plainFieldKind` already does), and `recordNameField` never names records by it.
  - `shared/src/roles.ts`: as declared. `checkRole` uses `filterProblems(rule, { fields: table.fields, tables }, 'save')` for each rule and maps its places `filter` and `filter.<n>` to `tables.<id>.records` and `tables.<id>.records.<n>`; `ruleField` and `ruleHidden` are judged only for a condition the filter model found sound.
- No server or web file changes: `'user'` joins unions that no code switches over exhaustively (`OPERATORS` is the one `Record<ValueKind, …>`), so every workspace still type-checks.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/roles.test.ts
import { expect, test } from 'vitest';
import { ADMIN_ROLE_NAME, ROLE_LIMITS, ROLE_MESSAGES, SEE_AS_HEADER, checkRole, fillsOf, hiddenBy, linkedFromText, rolesUseField, ruleFields } from '../src/roles.js';
import type { Condition, Filter, RoleBody, TableDef, TableRule } from '../src/types.js';
import { equipment, field, orders, withFields } from './scope.js';

// Work Orders with a person field, a required title and photos; Equipment as it is. See scope.ts for what reads what.
const wo: TableDef = withFields(orders,
  field('wo', 'assigned', 'Assigned To', 'user', null, 11), { ...field('wo', 'title', 'Title', 'text', null, 12), required: true },
  field('wo', 'photos', 'Photos', 'attachment', null, 13));
const all = [wo, equipment];
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const rule = (...conditions: Condition[]): Filter => ({ match: 'all', conditions });
const open: TableRule = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
const role = (tables: Record<string, Partial<TableRule>>): RoleBody =>
  ({ tables: Object.fromEntries(Object.entries(tables).map(([id, t]) => [id, { ...open, ...t }])) });
const hidden = (r: RoleBody) => Object.fromEntries([...hiddenBy(r, all)].map(([id, set]) => [id, [...set].sort()]));

test('the limits and names of roles are stated once', () => {
  expect([ROLE_LIMITS, ADMIN_ROLE_NAME, SEE_AS_HEADER]).toEqual([{ maxRoles: 50 }, 'App admin', 'x-shortline-see-as']);
  expect(rolesUseField(['Shop crew', 'Office'])).toBe('Roles depend on this field: Shop crew, Office');
  expect([linkedFromText(1, 'Work Orders', 0), linkedFromText(3, 'Work Orders', 0)]).toEqual([
    'This record is linked from 1 record in Work Orders. Remove those links first.',
    'This record is linked from 3 records in Work Orders. Remove those links first.']);
  expect(linkedFromText(2, 'Work Orders', 1)).toBe("This record is linked from 2 records in Work Orders and 1 other record you can't see. It can't be deleted until those links are removed.");
  expect([linkedFromText(0, null, 1), linkedFromText(0, 'Work Orders', 3)]).toEqual([
    "This record is linked from 1 other record you can't see, so it can't be deleted.",
    "This record is linked from 3 other records you can't see, so it can't be deleted."]);
});

test('what a role hides takes with it everything that reads it, on its own table and on the others', () => {
  // Nothing hidden: nothing follows.
  expect(hidden(role({ wo: {}, eq: {} }))).toEqual({ wo: [], eq: [] });
  // Rate is hidden: Total reads it, and Equipment's Total spent sums Total.
  expect(hidden(role({ wo: { fields: { rate: 'hidden' } }, eq: {} }))).toEqual({ wo: ['rate', 'total'], eq: ['spent'] });
  // A read-only field hides nothing.
  expect(hidden(role({ wo: { fields: { rate: 'readOnly' } }, eq: {} }))).toEqual({ wo: [], eq: [] });
  // Equipment is not named: the link to it, and both lookups through the link, are hidden; Equipment has no entry.
  expect(hidden(role({ wo: {} }))).toEqual({ wo: ['due', 'machine', 'serial'] });
  // Work Orders is not named: every rollup over it is hidden.
  expect(hidden(role({ eq: {} }))).toEqual({ eq: ['count', 'latest', 'spent'] });
  // Last service is hidden on Equipment: Service due reads it, and Work Orders' lookup of Service due goes with it.
  expect(hidden(role({ wo: {}, eq: { fields: { last: 'hidden' } } }))).toEqual({ wo: ['due'], eq: ['last', 'svcdue'] });
  // The link itself is hidden: the lookups through it, and every rollup that reaches Work Orders by it.
  expect(hidden(role({ wo: { fields: { machine: 'hidden' } }, eq: {} }))).toEqual({ wo: ['due', 'machine', 'serial'], eq: ['count', 'latest', 'spent'] });
  // A table that is gone, and a field that is gone, hide nothing and break nothing.
  expect(hidden(role({ wo: { fields: { nothing: 'hidden' } }, eq: {}, gone: {} }))).toEqual({ wo: [], eq: [] });
});

test('a rule may use the fields a record holds itself, and fills the person fields it requires to be me', () => {
  expect(ruleFields(wo).map((f) => f.id)).toEqual(['hours', 'rate', 'parts', 'notes', 'opened', 'paid', 'status', 'machine', 'assigned', 'title']);
  expect(fillsOf(rule(c('assigned', 'isMe'), c('status', 'isNot', 'Done')), wo)).toEqual(['assigned']);
  expect(fillsOf({ match: 'any', conditions: [c('assigned', 'isMe')] }, wo)).toEqual(['assigned']);
  expect(fillsOf({ match: 'any', conditions: [c('assigned', 'isMe'), c('status', 'is', 'Open')] }, wo)).toEqual([]);
  expect([fillsOf(rule(c('assigned', 'isNotMe')), wo), fillsOf(rule(c('assigned', 'empty')), wo), fillsOf(null, wo)]).toEqual([[], [], []]);
});

test('a role is stored as the tables it names, each with its rights, the fields it limits and its rule', () => {
  const crew = { tables: {
    wo: { add: false, change: true, delete: false, export: true, colour: 'red',
      fields: { parts: 'hidden', opened: 'readOnly', total: 'readOnly' },
      records: { match: 'all', conditions: [{ fieldId: 'assigned', op: 'isMe', value: null, note: 'not kept' }] } },
    eq: { add: false, change: false, delete: false, export: false, fields: {}, records: { match: 'all', conditions: [] } },
  } };
  expect(checkRole(crew, all)).toEqual({ ok: true, role: { tables: {
    // Only a role's own keys; read-only on a formula is not kept; a rule with no conditions is every record.
    wo: { add: false, change: true, delete: false, export: true, fields: { parts: 'hidden', opened: 'readOnly' }, records: rule(c('assigned', 'isMe')) },
    eq: { add: false, change: false, delete: false, export: false, fields: {}, records: null },
  } } });
  expect(checkRole({ tables: {} }, all)).toEqual({ ok: true, role: { tables: {} } });
});

test('a role nobody could use is refused, each problem at its part', () => {
  const problems = (tables: unknown) => {
    const out = checkRole({ tables }, all);
    return out.ok ? {} : out.problems;
  };
  const t = (over: object) => ({ wo: { ...open, ...over }, eq: open });
  for (const bad of [undefined, null, [], 'x']) expect(problems(bad)).toEqual({ tables: ROLE_MESSAGES.tables });
  expect(problems({ nowhere: open })).toEqual({ tables: ROLE_MESSAGES.tables });
  expect(problems({ __proto__: open })).toEqual({});     // an inherited key names no table
  expect(problems(t({ change: 'yes' }))).toEqual({ 'tables.wo.rights': ROLE_MESSAGES.rights });
  expect(problems({ wo: { fields: {}, records: null } })).toEqual({ 'tables.wo.rights': ROLE_MESSAGES.rights });
  expect(problems(t({ fields: [] }))).toEqual({ 'tables.wo.fields': ROLE_MESSAGES.fields });
  expect(problems(t({ fields: { name: 'hidden' } }))).toEqual({ 'tables.wo.fields': ROLE_MESSAGES.fields });   // Equipment's field
  expect(problems(t({ fields: { rate: 'secret' } }))).toEqual({ 'tables.wo.fields.rate': ROLE_MESSAGES.fieldRule });
  // People who add records must be able to fill what the table requires, unless the rule fills it for them.
  for (const how of ['hidden', 'readOnly']) {
    expect(problems(t({ add: true, fields: { title: how } }))).toEqual({ 'tables.wo.fields.title': ROLE_MESSAGES.requiredField });
    expect(problems(t({ add: false, fields: { title: how } }))).toEqual({});
  }
  const person = withFields(orders, { ...field('wo', 'assigned', 'Assigned To', 'user', null, 11), required: true });
  const forPerson = (records: Filter | null) => checkRole({ tables: { wo: { ...open, add: true, fields: { assigned: 'readOnly' }, records } } }, [person, equipment]);
  expect(forPerson(rule(c('assigned', 'isMe'))).ok).toBe(true);
  expect(forPerson(null)).toEqual({ ok: false, problems: { 'tables.wo.fields.assigned': ROLE_MESSAGES.requiredField } });
  // The rule: the filter model's own problems, then a field a rule cannot use, then one the role hides (itself or by what follows).
  expect(problems(t({ records: { match: 'some', conditions: [] } }))).toEqual({ 'tables.wo.records': 'Choose whether all or any of the conditions must match' });
  expect(problems(t({ records: rule(c('status', 'is', 'Lost'), c('assigned', 'is', { id: 'x' })) }))).toEqual({
    'tables.wo.records.0': "That choice is no longer one of this field's choices", 'tables.wo.records.1': 'Choose a person' });
  for (const id of ['total', 'serial', 'photos']) expect(problems(t({ records: rule(c(id, 'notEmpty')) }))).toEqual({ 'tables.wo.records.0': ROLE_MESSAGES.ruleField });
  expect(problems(t({ fields: { assigned: 'hidden' }, records: rule(c('status', 'is', 'Open'), c('assigned', 'isMe')) })))
    .toEqual({ 'tables.wo.records.1': ROLE_MESSAGES.ruleHidden });
  // Equipment is not named, so the link to it is hidden, and a rule on the link is refused.
  expect(problems({ wo: { ...open, records: rule(c('machine', 'notEmpty')) } })).toEqual({ 'tables.wo.records.0': ROLE_MESSAGES.ruleHidden });
});
```

Added to `shared/test/filter.test.ts` (with the three changes listed under Files; `PERSON_GONE_NAME` and `filterPeople` join its import):

```ts
// shared/test/filter.test.ts (added)
const assigned = field('wo', 'assigned', 'Assigned To', 'user', null, 12);
const withPerson = scopeOf(withFields(wo, assigned));
const DANA = '0b9f6c1e-5d7a-4c1b-9a51-0c2f4d6e8a10';

test('a person field: is me and is not me take no value, is takes a person, and each reads as words', () => {
  expect(fieldValueKind(assigned, withPerson)).toBe('user');
  const p = (op: Condition['op'], value: unknown = null) => conditionProblem(c('assigned', op, value), withPerson, 'save');
  expect([p('isMe'), p('isNotMe'), p('empty'), p('notEmpty'), p('is', { id: DANA }), p('isNot', { id: DANA.toUpperCase(), label: 'Dana' })]).toEqual([null, null, null, null, null, null]);
  expect([p('isMe', 'x'), p('contains', 'x'), p('anyOf', [DANA])]).toEqual([FILTER_MESSAGES.op, FILTER_MESSAGES.op, FILTER_MESSAGES.op]);
  for (const bad of [null, DANA, {}, { id: 7 }, { id: '12' }, { id: `${DANA}x` }]) expect(p('is', bad)).toBe(FILTER_MESSAGES.person);
  const filter: Filter = { match: 'all', conditions: [c('assigned', 'isMe', 'left over'), c('assigned', 'isNot', { id: DANA.toUpperCase(), label: 'Dana', extra: 1 })] };
  expect(cleanFilter(filter, withPerson)).toEqual({ match: 'all', conditions: [c('assigned', 'isMe'), c('assigned', 'isNot', { id: DANA, label: null })] });
  expect(filterPeople(cleanFilter(filter, withPerson), withPerson)).toEqual([{ fieldId: 'assigned', id: DANA }]);
  expect(filterLinks(filter, withPerson)).toEqual([]);
  const fields = withPerson.fields;
  expect(filterText({ match: 'any', conditions: [c('assigned', 'isMe'), c('assigned', 'is', { id: DANA, label: 'Dana Reyes' })] }, fields)).toBe('Assigned To is me or Assigned To is Dana Reyes');
  expect(conditionText(c('assigned', 'isNot', { id: DANA, label: null }), fields)).toBe(`Assigned To is not ${PERSON_GONE_NAME}`);
  expect(PERSON_GONE_NAME).toBe('a person no longer in this app');
});
```

Added to `shared/test/forms.test.ts` and `shared/test/check.test.ts`, one test each, in those files' own style:

- `a person field is a form's input; it may be required or kept but not hidden or given a default`: `isFormInputField` is true of it; `formDesignProblems` of an entry `{ hidden: true, default: null }`, and of one with `default: '<uuid>'`, gives `{ <id>: "A person field can't be hidden or given a default" }`; of `{ required: true, keep: true }` gives `{}`.
- `a formula can't use a person field, and a lookup or rollup can't show or total one`: `checkFormula('[Assigned To]', …)` fails with `"Assigned To" holds a person, so a formula can't use it`; `lookupTargetProblem(assigned, fields)` is `A person field can't be shown by a lookup`; `rollupTargetProblem('max', assigned, fields)` is `A person field can't be totalled by a rollup`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared`
Expected: FAIL: `shared/test/roles.test.ts` cannot find `../src/roles.js`; the new filter test fails at `fieldValueKind(assigned, …)` (null where `'user'` is expected).

- [ ] **Step 3: Add the types, `shared/src/roles.ts`, the kind `user` in the filter model, forms and the formula check; change the three expectations in `shared/test/filter.test.ts`**

`hiddenBy` in full, since its fixed point is what every other task leans on:

```ts
export function hiddenBy(role: RoleBody, tables: readonly TableDef[]): Map<string, Set<string>> {
  const named = tables.filter((t) => Object.hasOwn(role.tables, t.id));
  const out = new Map(named.map((t) => [t.id, new Set(t.fields.filter((f) => role.tables[t.id]!.fields[f.id] === 'hidden').map((f) => f.id))]));
  const gone = (tableId: string | null | undefined, fieldId: string | null | undefined): boolean => {
    const set = tableId ? out.get(tableId) : undefined;
    return !set || !fieldId || set.has(fieldId);          // a table not named, or a field hidden there
  };
  const follows = (t: TableDef, f: FieldDef): boolean => {
    const c = f.config;
    if (c?.kind === 'link') return !out.has(c.targetTableId);
    if (c?.kind === 'lookup') {
      const link = t.fields.find((x) => x.id === c.linkFieldId);
      return gone(t.id, c.linkFieldId) || link?.config?.kind !== 'link' || gone(link.config.targetTableId, c.targetFieldId);
    }
    if (c?.kind === 'rollup') return gone(c.childTableId, c.linkFieldId) || (c.targetFieldId !== null && gone(c.childTableId, c.targetFieldId));
    if (f.type === 'formula') return formulaRefs(readFormulaConfig(c)?.ast ?? { k: 'bool', v: false }).some((id) => gone(t.id, id));
    return false;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const t of named) for (const f of t.fields) {
      const set = out.get(t.id)!;
      if (!set.has(f.id) && follows(t, f)) { set.add(f.id); changed = true; }
    }
  }
  return out;
}
```

- [ ] **Step 4: Run the shared suite and every type check**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS in all four workspaces: nothing outside `shared` reads the new members of the unions yet.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the shape and check of a role, what a role hides by what follows from it, and the person kind in the filter model"
```

---

### Task 2 (S): People have names; the tables for roles and membership; who is in an app

**Files:**
- Create: `server/migrations/012_roles.sql`, `server/src/accounts/people.ts`, `server/test/people.test.ts`
- Modify: `server/src/auth/service.ts` (`signUp` takes `name`), `server/src/auth/routes.ts` (`nameField`, `signUpBody`), `server/src/accounts/members.ts` (`inviteMember` and `acceptInvite` take `name`), `server/src/accounts/routes.ts` (`inviteBody`, `acceptBody`), `server/src/apps/routes.ts` (`GET /api/apps/:appId/people`), `server/src/apps/service.ts` (`addAdmin` in one transaction with the member row it replaces)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'app_members'` after `'app_home_reports'` and `'roles'` after `'reports'`, because the migration adds those tables
- Test: `server/test/people.test.ts`

**Interfaces:**
- Consumes: `Person` (Task 1); `resolveAppContext`; `checkName` (`server/src/lib/common.ts`, whose `NameKind` gains `'Role'` and `'Your'`); `withTransaction`.
- Produces:

```sql
-- server/migrations/012_roles.sql
alter table core.users add column name text;                          -- as others see them; null until given, and the email is shown then
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup','formula','attachment','user'));
create table core.roles (
  id uuid primary key,
  app_id uuid not null references core.apps on delete cascade,
  name text not null,
  definition jsonb not null,                   -- the role body as checkRole stored it
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (app_id, id));                        -- so a member's role can be held to its own app
create unique index on core.roles (app_id, lower(name));
create table core.app_members (
  app_id uuid not null references core.apps on delete cascade,
  user_id uuid not null references core.users on delete cascade,
  role_id uuid not null,
  primary key (app_id, user_id),               -- one role per person per app
  foreign key (app_id, role_id) references core.roles (app_id, id) on delete cascade);   -- a deleted role leaves its people with none
create index on core.app_members (role_id);                          -- a role's people, and its delete
create index on core.app_members (user_id);                          -- a removed member's rows
```

```ts
// server/src/accounts/people.ts
/** SQL of a person's name as others see it, over the `core.users` alias given: their name, or their email while they have none. */
export const personNameSql = (alias: string): string => `coalesce(nullif(btrim(${alias}.name), ''), ${alias}.email::text)`;
/** The people of an app: its account's owner, its App admins and everyone holding a role in it; by name ignoring case, then id. */
export async function appPeople(q: Queryable, accountId: string, appId: string): Promise<Person[]>;
/** Which of these user ids are people of the app (as `appPeople` lists them), in one statement. Malformed ids are left out. */
export async function peopleOfApp(q: Queryable, accountId: string, appId: string, ids: readonly string[]): Promise<Set<string>>;
```

- A name is optional everywhere it is taken, trimmed, at most 80 characters, with no control character (`checkName`'s rules without "can't be blank": blank or absent is no name). `POST /api/auth/signup` stores it for the owner; `POST /api/account/invites` stores the one the owner typed for the person invited; `POST /api/auth/accept-invite` stores the one the person gives, when they give one, over it. Too long answers the field message `name: Keep the name under 80 characters`.
- `GET /api/apps/:appId/people` (behind `app.requireUser` and `resolveAppContext`, `view` of the app) answers `appPeople`. A person invited and not yet joined is listed once they hold a place in the app, by the name they were invited under.
- `addAdmin(pool, appId, userId)` keeps its signature and now runs `delete from core.app_members where app_id = $1 and user_id = $2` and the insert in one transaction, so a person is never both. `GET /api/account/members` and the admin routes answer as they do today.
- Lock order: nothing here takes a design lock.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/people.test.ts
import { randomUUID } from 'node:crypto';
import { appPeople, peopleOfApp } from '../src/accounts/people.js';
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, cookie?: string) => h.app.inject({ method: 'POST', url, payload, ...(cookie ? { headers: { cookie } } : {}) });
const nameOf = async (h: Harness, id: string) => (await h.pool.query<{ name: string | null }>('select name from core.users where id = $1', [id])).rows[0]!.name;
const tokenFor = (h: Harness, email: string) => new URL([...h.mailer.sent].reverse().find((m) => m.to === email)!.text.match(/https?:\S+/)![0]).searchParams.get('token');

test('a name is taken at sign-up, with an invitation and on joining; none is needed, and one too long is refused under name', async () => {
  const h = await makeHarness();
  const signed = await post(h, '/api/auth/signup', { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Calaway Farms', name: '  Ben Calaway ' });
  expect(signed.statusCode).toBe(201);
  const owner = (await h.pool.query<{ id: string; name: string }>("select id, name from core.users where email = 'ben@example.com'")).rows[0]!;
  expect(owner.name).toBe('Ben Calaway');
  const o = await h.signUpVerified('owner@example.com');
  expect(await nameOf(h, o.userId)).toBeNull();
  // Invited by name; joining without one keeps it, joining with one replaces it.
  expect((await post(h, '/api/account/invites', { email: 'miguel@example.com', name: 'Miguel' }, o.cookie)).statusCode).toBe(201);
  const invited = (await h.pool.query<{ id: string; name: string }>("select id, name from core.users where email = 'miguel@example.com'")).rows[0]!;
  expect(invited.name).toBe('Miguel');
  expect((await post(h, '/api/auth/accept-invite', { token: tokenFor(h, 'miguel@example.com'), password: 'member password 1', name: 'Miguel Ortiz' })).statusCode).toBe(200);
  expect(await nameOf(h, invited.id)).toBe('Miguel Ortiz');
  expect((await post(h, '/api/account/invites', { email: 'dana@example.com', name: 'Dana Reyes' }, o.cookie)).statusCode).toBe(201);
  expect((await post(h, '/api/auth/accept-invite', { token: tokenFor(h, 'dana@example.com'), password: 'member password 1' })).statusCode).toBe(200);
  expect((await h.pool.query("select name from core.users where email = 'dana@example.com'")).rows).toEqual([{ name: 'Dana Reyes' }]);
  const long = { name: 'x'.repeat(81) };
  for (const res of [
    await post(h, '/api/auth/signup', { email: 'z@example.com', password: 'correct horse 1', accountName: 'Z', ...long }),
    await post(h, '/api/account/invites', { email: 'y@example.com', ...long }, o.cookie),
  ]) expect([res.statusCode, res.json().error.fields]).toEqual([422, { name: 'Keep the name under 80 characters' }]);
});

test('the people of an app are its owner, its admins and its role holders, by name; anyone else in the account is not one', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('owner@example.com');
  const appId = (await post(h, '/api/apps', { name: 'Shop' }, o.cookie)).json().id as string;
  const [zed, amy, out] = [await h.invitedMember(o.cookie, 'zed@example.com'), await h.invitedMember(o.cookie, 'amy@example.com'), await h.invitedMember(o.cookie, 'out@example.com')];
  await h.pool.query('update core.users set name = $2 where id = $1', [amy.userId, 'amy Field']);
  await addAdmin(h.pool, appId, zed.userId);
  const roleId = randomUUID();
  await h.pool.query(`insert into core.roles (id, app_id, name, definition) values ($1, $2, 'Crew', '{"tables":{}}')`, [roleId, appId]);
  await h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, amy.userId, roleId]);
  const people = [{ userId: amy.userId, name: 'amy Field' }, { userId: o.userId, name: 'owner@example.com' }, { userId: zed.userId, name: 'zed@example.com' }];
  expect(await appPeople(h.pool, o.accountId, appId)).toEqual(people);
  const stranger = await h.signUpVerified();
  expect([...await peopleOfApp(h.pool, o.accountId, appId, [amy.userId.toUpperCase(), out.userId, stranger.userId, 'nope', zed.userId])].sort())
    .toEqual([amy.userId, zed.userId].sort());
  const get = (cookie?: string) => h.app.inject({ method: 'GET', url: `/api/apps/${appId}/people`, ...(cookie ? { headers: { cookie } } : {}) });
  expect([(await get(o.cookie)).json(), (await get(zed.cookie)).json()]).toEqual([people, people]);
  expect([(await get(stranger.cookie)).statusCode, (await get()).statusCode]).toEqual([404, 401]);
  // Made an admin, a role holder holds no role any more: a person has one place in an app.
  await addAdmin(h.pool, appId, amy.userId);
  expect((await h.pool.query('select 1 from core.app_members where user_id = $1', [amy.userId])).rowCount).toBe(0);
  // A role of another app can't be given: the membership row is held to its own app's roles.
  const other = (await post(h, '/api/apps', { name: 'Yard' }, o.cookie)).json().id as string;
  await expect(h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [other, out.userId, roleId])).rejects.toMatchObject({ code: '23503' });
  // A deleted role leaves its people with none.
  await h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, out.userId, roleId]);
  await h.pool.query('delete from core.roles where id = $1', [roleId]);
  expect((await h.pool.query('select 1 from core.app_members')).rowCount).toBe(0);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- people.test`
Expected: FAIL, cannot find module `../src/accounts/people.js`.

- [ ] **Step 3: Write the migration, `people.ts`, the name in sign-up, invite and accept, the people route, `addAdmin`; change `migrate.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: people have names, and an app knows its people; the tables for roles and who holds them"
```

---

### Task 3 (S): The person field on the server

**Files:**
- Create: `server/test/user-field.test.ts`
- Modify: `server/src/tenant/names.ts` (`userConstraintName`, `userIndexName`), `server/src/schema/fieldTypes.ts` (`FIELD_TYPES`, `hasColumn`, `userColumnSql`), `server/src/schema/fieldConfig.ts` (`checkFieldConfig`: a person field has no settings), `server/src/schema/service.ts` (`addField`: the column and its index), `server/src/records/validate.ts` (`checkValue`), `server/src/records/readPlan.ts` (`readField`), `server/src/records/filterSql.ts` (`FilterEnv.me`, the kind `user`), `server/src/records/reportSql.ts` (`groupSql`), `server/src/records/store.ts` (the people check on a save; `me` and the person's name wherever a link's is asked for), `server/src/reports/service.ts` (a named person in a condition), `server/src/export/rows.ts` (a summary's person group)
- Modify (expectations change): `server/test/validate.test.ts`: none of its expectations change; one test is added (below). `server/test/tenant.test.ts`: one test is added.
- Test: `server/test/user-field.test.ts`, `server/test/validate.test.ts`, `server/test/tenant.test.ts`, `server/test/export-rows.test.ts`

**Interfaces:**
- Consumes: Task 1's types and `PERSON_MESSAGES`; Task 2's `personNameSql`, `peopleOfApp`; `meOf` does not exist yet, so this task reads "me" as `ctx.userId` through one private `me(ctx)` in the store, which Task 7 replaces with `meOf`.
- Produces:

```ts
// server/src/tenant/names.ts
export const userConstraintName = (fieldId: string): string => `u_${hex(fieldId)}`;
export const userIndexName = (fieldId: string): string => `ui_${hex(fieldId)}`;
// server/src/schema/fieldTypes.ts
/** Column definition for a person field: the person's id; a person who leaves the account leaves it empty. */
export function userColumnSql(fieldId: string): string;   // `uuid constraint "u_<hex>" references core.users (id) on delete set null`
// server/src/records/filterSql.ts
export interface FilterEnv { accountId: string; table: TableDef; tables: ReadonlyMap<string, TableDef>; today: string; recordId: string; me: string }   // `me` added
```

- Design. `addField` with `type: 'user'` takes no `config` and no `options` (the existing messages refuse them), adds the column with `userColumnSql` and `create index "ui_<hex>" on <table> ("f_<hex>")` in the same transaction; `hasColumn('user')` is true, so `deleteField` drops the column, and the constraint and index with it. `fieldIdFromConstraint` still names only link constraints.
- Writing. `checkValue`: `''` is null; a uuid in any capitals is kept in lower case; anything else is `PERSON_MESSAGES.pick`. After `validateRecordInput` and before its transaction, `create` and `update` look the sent people up once (`peopleOfApp`); one that is not a person of the app answers `invalid` with `PERSON_MESSAGES.pick` under its field, beside any other field messages of that save. A person who later loses their place keeps the records that name them.
- Reading. `readField` reads a person field as a link is read (`readAs: 'link'`, the id as text and its label under `labelAlias`): the label is `(select <personNameSql('u')> from core.users as u where u.id = r.<col> and u.account_id = $n::uuid)`, null when the field is empty, and it is the field's `sort`; its `value` is the id. A plan that chooses records (`env.only`) reads the name only for the fields in `env.labels`, as for a link, so nothing is bound for a name no statement reads. `rowToDto` and `rowToExport` need no change.
- Filtering. `positive` gains the kind `user`: `isMe` is `<v> = $n::uuid` with `env.me`; `is` the same with the condition's id; `empty` is `<v> is null`. Every `filterSql` call in the store passes `me`.
- Grouping. `groupSql` groups a person field as it groups a link: the key is the id, the order and the label are the name. `reportStart` already asks for the labels of the fields a report sorts and groups by.
- Reports. `readReport`, `createReport`, `updateReport` and `previewReport` name the people a filter's conditions point at (`filterPeople`) from `appPeople`, as they name records: on a read the `label`, or null for someone no longer a person of the app; on a save and a preview such a condition is refused with `PERSON_MESSAGES.gone` under `filter.<n>`. A run takes the condition as stored and matches no record for a person who is gone.
- Export. A person's cell is their name (`cellOf` writes any `{ id, label }` as its label); a summary grouped by a person writes the group's label, as for a link.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/user-field.test.ts
import { randomUUID } from 'node:crypto';
import type { Condition, Me } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { addAdmin } from '../src/apps/service.js';
import { createReport, readReport } from '../src/reports/service.js';
import { addField, deleteField } from '../src/schema/service.js';
import { columnName, schemaName, tableName, userConstraintName, userIndexName } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, summary } from './reporting.js';

const makeHarness = trackHarnesses();
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const PICK = 'Pick a person from the list';

/** The workshop with a person field on Work Orders, the owner named Ben Calaway, and Dana Reyes an App admin. */
async function setup() {
  const w = await buildWorkshop(makeHarness);
  const assigned = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Assigned To', type: 'user' })).id;
  await w.reload();
  const dana = await w.h.invitedMember(w.cookie, 'dana@example.com');
  await w.h.pool.query('update core.users set name = v.name from (values ($1::uuid, $2), ($3::uuid, $4)) as v(id, name) where core.users.id = v.id',
    [w.ctx.userId, 'Ben Calaway', dana.userId, 'Dana Reyes']);
  await addAdmin(w.h.pool, w.appId, dana.userId);
  const me: Me = { userId: dana.userId, email: 'dana@example.com', accountId: w.ctx.accountId, accountName: 'Test Farm', isOwner: false };
  const order = (title: string, who: string | null) => w.store.create(w.ctx, w.workOrders, { [w.f.title]: title, [assigned]: who });
  return { w, assigned, dana, danaCtx: await resolveAppContext(w.h.pool, me, w.appId), order };
}

test('a person field is a uuid column that references core.users and is indexed; deleting the field drops all three', async () => {
  const { w, assigned } = await setup();
  const column = async () => (await w.h.pool.query<{ data_type: string }>(
    'select data_type from information_schema.columns where table_schema = $1 and table_name = $2 and column_name = $3',
    [schemaName(w.ctx.accountId), tableName(w.workOrders.id), columnName(assigned)])).rows.map((r) => r.data_type);
  const made = async () => (await w.h.pool.query(
    `select 1 from pg_constraint where conname = $1 and contype = 'f' and confdeltype = 'n' union all select 1 from pg_indexes where indexname = $2`,
    [userConstraintName(assigned), userIndexName(assigned)])).rowCount;
  expect([await column(), await made()]).toEqual([['uuid'], 2]);
  for (const extra of [{ config: { targetTableId: w.equipment.id } }, { options: ['a'] }]) {
    await expect(addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Who', type: 'user', ...extra } as never)).rejects.toMatchObject({ code: 'invalid' });
  }
  await deleteField(w.h.pool, w.ctx, assigned);
  expect([await column(), await made()]).toEqual([[], 0]);
});

test('a person is written by id and read by name; only a person of this app can be picked', async () => {
  const { w, assigned, dana, order } = await setup();
  const made = await order('Brakes', dana.userId.toUpperCase());
  expect(made.values[assigned]).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  expect((await w.store.get(w.ctx, w.workOrders, made.id)).values[assigned]).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  const outsider = await w.h.invitedMember(w.cookie, 'temp@example.com');       // of the account, with no place in the app
  const stranger = await w.h.signUpVerified();                                   // of another account
  for (const bad of ['nobody', 7, true, outsider.userId, stranger.userId, randomUUID()]) {
    await expect(order('X', bad as string), String(bad)).rejects.toMatchObject({ code: 'invalid', fields: { [assigned]: PICK } });
    await expect(w.store.update(w.ctx, w.workOrders, made.id, 1, { [assigned]: bad })).rejects.toMatchObject({ code: 'invalid', fields: { [assigned]: PICK } });
  }
  // Every message of a save comes together.
  await expect(w.store.create(w.ctx, w.workOrders, { [assigned]: outsider.userId, [w.f.cost]: 'lots' }))
    .rejects.toMatchObject({ fields: { [assigned]: PICK, [w.f.cost]: 'Enter a number' } });
  for (const none of ['', null]) expect((await w.store.update(w.ctx, w.workOrders, made.id, (await w.store.get(w.ctx, w.workOrders, made.id)).version, { [assigned]: none })).values[assigned]).toBeNull();
  // Someone who has given no name is shown by their email.
  await w.h.pool.query('update core.users set name = null where id = $1', [dana.userId]);
  expect((await order('Tyres', dana.userId)).values[assigned]).toEqual({ id: dana.userId, label: 'dana@example.com' });
});

test('is me is judged for the person asking; a person field is filtered, sorted and grouped by the name', async () => {
  const { w, assigned, dana, danaCtx, order } = await setup();
  await order('A', w.ctx.userId);
  await order('B', dana.userId);
  await order('C', dana.userId);
  await order('D', null);
  const titles = async (ctx: typeof w.ctx, conditions: Condition[], sort = w.f.title) => (await w.store.reportPage(ctx, w.workOrders,
    list({ filter: { match: 'all', conditions }, columns: [w.f.title, assigned], sort: [{ fieldId: sort, dir: 'asc' }, { fieldId: w.f.title, dir: 'asc' }] }), 1))
    .records.map((r) => r.values[w.f.title]);
  expect(await titles(w.ctx, [c(assigned, 'isMe')])).toEqual(['A']);
  expect(await titles(danaCtx, [c(assigned, 'isMe')])).toEqual(['B', 'C']);
  expect(await titles(danaCtx, [c(assigned, 'isNotMe')])).toEqual(['A', 'D']);
  expect(await titles(w.ctx, [c(assigned, 'is', { id: dana.userId, label: null })])).toEqual(['B', 'C']);
  expect(await titles(w.ctx, [c(assigned, 'isNot', { id: dana.userId, label: null })])).toEqual(['A', 'D']);
  expect([await titles(w.ctx, [c(assigned, 'empty')]), await titles(w.ctx, [c(assigned, 'notEmpty')])]).toEqual([['D'], ['A', 'B', 'C']]);
  // Sorted by the name, no one last: Ben, Dana, Dana, none.
  expect(await titles(w.ctx, [], assigned)).toEqual(['A', 'B', 'C', 'D']);
  expect((await w.store.list(w.ctx, w.workOrders, { sort: assigned, dir: 'desc' })).items.map((r) => r.values[w.f.title]).slice(0, 2).sort()).toEqual(['B', 'C']);
  // Grouped by the person, in the order of the names; a group's value is the person's id.
  const by = { fieldId: assigned, bucket: null, dir: 'asc' as const };
  expect((await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [by], values: [] }))).groups.map((g) => [g.label, g.value, g.count]))
    .toEqual([['Ben Calaway', w.ctx.userId, 1], ['Dana Reyes', dana.userId, 2], ['(empty)', null, 1]]);
  expect((await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy: by }), 1)).groups!.map((g) => [g.label, g.count]))
    .toEqual([['Ben Calaway', 1], ['Dana Reyes', 2], ['(empty)', 1]]);
});

test('a report names the person a condition points at; one who is no longer of the app is refused on save and reads as gone', async () => {
  const { w, assigned, dana } = await setup();
  const body = (id: string) => ({ name: `For ${id.slice(0, 4)}`, ...list({ columns: [w.f.title], filter: { match: 'all', conditions: [c(assigned, 'is', { id, label: 'whatever was sent' })] } }) });
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body(dana.userId));
  expect(made.filter.conditions[0]!.value).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  const outsider = await w.h.invitedMember(w.cookie, 'temp@example.com');
  await expect(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body(outsider.userId)))
    .rejects.toMatchObject({ code: 'invalid', fields: { 'filter.0': 'That person is no longer in this app' } });
  await w.h.pool.query('delete from core.app_admins where user_id = $1', [dana.userId]);
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.filter.conditions[0]!.value).toEqual({ id: dana.userId, label: null });
});
```

Added to `server/test/validate.test.ts` (`a person field takes a person's id, in any capitals, or nothing`: `checkValue` of `''`, a uuid in capitals, `'x'`, `7` gives `{ value: null }`, `{ value: <lower case> }`, `{ error: PICK }` twice), to `server/test/tenant.test.ts` (`a person field's constraint and index are named from its id`: `u_<32 hex>` and `ui_<32 hex>`, and a malformed id throws), and to `server/test/export-rows.test.ts` (`a person's cell is their name, and a summary grouped by a person writes the names`).

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- user-field`
Expected: FAIL in `setup`: `addField` answers `invalid` `{ type: 'Choose a field type' }`.

- [ ] **Step 3: Build the person field through design, the store, the read plan, the filter, grouping, reports and export**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `formula-safety.test.ts` pins the bound values of plans with no person field, which do not change.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a person field, written as a person of the app and read by name, with is me in filters and grouping by person"
```

---

### Task 4 (W): The person field in the web

**Files:**
- Create: `web/src/people/api.ts`, `web/src/people/PersonPicker.tsx`, `web/src/people/PersonPicker.test.tsx`
- Modify: `web/src/tables/AddFieldDialog.tsx` (`KINDS` gains `{ type: 'user', label: 'Person' }` after `Choice list`), `web/src/tables/CellEditor.tsx` (a person field is a `PersonPicker`), `web/src/forms/FormFields.tsx` (`InputLine`), `web/src/forms/FormEditor.tsx` (a person entry: shown or off, required, kept; no default and no `Not shown, filled with the default`), `web/src/reports/FilterBuilder.tsx` (the kind `user`; the props `legend`, `emptyHint` and `offer`), `web/src/tables/TablePage.tsx`, `web/src/tables/RecordPage.tsx`, `web/src/forms/FormPage.tsx`, `web/src/reports/ReportDesigner.tsx` (each wraps what it draws in `AppScope`), `web/src/tables/fixtures.ts` (a person field and `people`), `web/src/styles.css`
- Test: `web/src/people/PersonPicker.test.tsx`; added tests in `web/src/tables/AddFieldDialog.test.tsx`, `web/src/tables/RecordGrid.test.tsx`, `web/src/reports/FilterBuilder.test.tsx`, `web/src/forms/FormEditor.test.tsx`, `web/src/forms/FormEntry.test.tsx`

**Interfaces:**
- Consumes: `Person`, `UserValue`, the kind `user`, `OPERATORS`, `OP_NAMES`, `FILTER_MESSAGES.person`, `PERSON_MESSAGES` (Task 1); `GET /api/apps/:appId/people` as the contract gives it; `holdProps`; `RetryButton`.
- Produces:

```ts
// web/src/people/api.ts
/** The app the fields on screen belong to; a person picker reads its people. Set by each page that draws fields. */
export const AppScope: React.Context<string | null>;
export const peopleKey = (appId: string) => ['people', appId] as const;
export const fetchPeople = (appId: string) => api<Person[]>('GET', `/api/apps/${encodeURIComponent(appId)}/people`);
// web/src/people/PersonPicker.tsx
export interface PersonPickerProps {
  value: UserValue | null; label: string; id?: string; required?: boolean; readOnly?: boolean; error?: string | undefined;
  /** Leaves `No one` out (a filter's `is <person>` needs someone). */
  noNone?: boolean;
  onCommit(value: UserValue | null): void;
}
export function PersonPicker(props: PersonPickerProps);
// web/src/reports/FilterBuilder.tsx — three optional props; without them it is as it is today
export interface FilterBuilderProps { /* as today */ legend?: string; emptyHint?: string; offer?: (field: FieldDef) => boolean }
```

- `PersonPicker` is one `<select>` of the app's people (`AppScope`'s app, read once and kept five minutes), by the order the server gives, with `No one` first. The person the value names is always among the options, by the label the value carries, also when they are no longer a person of the app or the list has not come; choosing commits `{ id, label }` or null. While the list is being read the select holds only the value and `No one` and a status line under it says `Loading people...`; a list that could not be read shows `The people of this app couldn't be read. <message>` as an alert with `Try again`, which keeps focus while it asks. `readOnly` holds it (`holdProps`). At least `var(--tap)` tall.
- The grid and the record page draw a person field through `CellEditor`, which commits on change as a choice does; `toWire` already writes an `{ id, label }` as its id, and `displayText` reads its label.
- The filter builder: a person field's conditions are `OPERATORS.user`, `is me` first, so a new condition on one starts as `is me` with no value; `is` and `is not` show a `PersonPicker` labelled `Person` with `noNone`, starting empty (`FILTER_MESSAGES.person` comes from the server if it is saved so); a saved person whose `label` is null is shown as not chosen with the note `That person is no longer in this app` (`PERSON_MESSAGES.gone`), as a record that is gone is. `legend` replaces `Filter`, `emptyHint` replaces `No conditions: every record is in the report.`, and `offer` keeps only the fields it accepts in each line's Field list (Task 11 passes them).

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/people/PersonPicker.test.tsx
import { useState } from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserValue } from '@shortline/shared';
import { mockApi, mockApiGated, renderApp } from '../test-utils';
import { AppScope } from './api';
import { PersonPicker } from './PersonPicker';

const people = [{ userId: 'u-dana', name: 'Dana Reyes' }, { userId: 'u-miguel', name: 'Miguel Ortiz' }];
const PEOPLE = 'GET /api/apps/app1/people';

function Held({ start = null, readOnly = false, noNone = false }: { start?: UserValue | null; readOnly?: boolean; noNone?: boolean }) {
  const [value, setValue] = useState<UserValue | null>(start);
  return (
    <AppScope.Provider value="app1">
      <PersonPicker label="Assigned To" value={value} readOnly={readOnly} noNone={noNone} onCommit={setValue} />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </AppScope.Provider>
  );
}
const picker = () => screen.getByRole('combobox', { name: 'Assigned To' });
const options = () => [...picker().querySelectorAll('option')].map((o) => o.textContent);

test('the people of the app, in the order given, after No one; a pick is the person, No one is nothing', async () => {
  mockApi({ [PEOPLE]: { body: people } });
  renderApp(<Held />);
  await waitFor(() => expect(options()).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await userEvent.selectOptions(picker(), 'Miguel Ortiz');
  expect(screen.getByTestId('value')).toHaveTextContent('{"id":"u-miguel","label":"Miguel Ortiz"}');
  await userEvent.selectOptions(picker(), 'No one');
  expect(screen.getByTestId('value')).toHaveTextContent('null');
});

test('the person a value names stays shown before the list has come, and when they are no longer a person of the app', async () => {
  const gate = mockApiGated({ [PEOPLE]: { body: people } }, [PEOPLE]);
  renderApp(<Held start={{ id: 'u-gone', label: 'Sam Field' }} />);
  expect(options()).toEqual(['No one', 'Sam Field']);
  expect(picker()).toHaveValue('u-gone');
  expect(screen.getByRole('status')).toHaveTextContent('Loading people...');
  gate(PEOPLE).release();
  await waitFor(() => expect(options()).toEqual(['No one', 'Sam Field', 'Dana Reyes', 'Miguel Ortiz']));
  expect(picker()).toHaveValue('u-gone');
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

test('held, it keeps focus and its value; with noNone there is no No one', async () => {
  mockApi({ [PEOPLE]: { body: people } });
  const { unmount } = renderApp(<Held start={{ id: 'u-dana', label: 'Dana Reyes' }} readOnly />);
  await waitFor(() => expect(options()).toHaveLength(3));
  picker().focus();
  await userEvent.selectOptions(picker(), 'Miguel Ortiz').catch(() => undefined);
  expect([picker().getAttribute('aria-disabled'), screen.getByTestId('value').textContent]).toEqual(['true', '{"id":"u-dana","label":"Dana Reyes"}']);
  expect(picker()).toHaveFocus();
  unmount();
  renderApp(<Held noNone />);
  await waitFor(() => expect(options()).toEqual(['', 'Dana Reyes', 'Miguel Ortiz']));
});

test('a list that could not be read says so, and Try again keeps focus while it asks and then lists the people', async () => {
  const gate = mockApiGated({ [PEOPLE]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } }, [PEOPLE]);
  renderApp(<Held />);
  gate(PEOPLE).release();
  expect(await screen.findByRole('alert')).toHaveTextContent("The people of this app couldn't be read. Someone else is changing this app. Try again.");
  const again = screen.getByRole('button', { name: 'Try again' });
  gate(PEOPLE).after = { body: people };
  await userEvent.click(again);
  expect([again.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', again]);
  gate(PEOPLE).release();
  await waitFor(() => expect(options()).toEqual(['No one', 'Dana Reyes', 'Miguel Ortiz']));
  await vi.waitFor(() => expect(picker()).toHaveFocus());
  expect(screen.queryByRole('alert')).toBeNull();
});
```

Added tests, each in its file's own style and with its file's fixtures (`web/src/tables/fixtures.ts` gains `ASSIGNED_ID = 'f_assigned'`, a person field of that id for `table`, and `people` as above):

- `AddFieldDialog.test.tsx`, `the kind Person makes a person field with no settings`: choosing `Person` and saving sends `POST /api/tables/t1/fields` with exactly `{ name: 'Assigned To', type: 'user', required: false }`, and no other select is drawn.
- `RecordGrid.test.tsx`, `a person cell lists the app's people and saves the one picked by id`: the cell `Assigned To for record 1` is a select; picking `Miguel Ortiz` sends `PATCH /api/tables/t1/records/r1` with `{ version: 1, values: { f_assigned: 'u-miguel' } }`, and the cell then shows the name the answer carries.
- `FilterBuilder.test.tsx`, three tests: `a person field starts as is me, with no value to give` (choosing the field `Assigned To` gives `{ fieldId, op: 'isMe', value: null }`, the Condition list reads `is me`, `is not me`, `is`, `is not`, `is empty`, `is not empty`, and the line has no third control); `is asks for a person and gives their id and name` (`{ id: 'u-dana', label: 'Dana Reyes' }`, and the select has no `No one`); `a person who is gone is shown as not chosen, with the reason` (`That person is no longer in this app` describes the line's group); and `legend, emptyHint and offer word the builder and choose its fields for another page` (legend `Which records`, hint as given, and with `offer` refusing formulas the Field list has none).
- `FormEditor.test.tsx`, `a person field can be shown, required or kept, and has no default`: its line's `On this form` list has no `Not shown, filled with the default`, there is no `Default` input, and saving sends `{ fieldId, hidden: false, required: true, default: null, keep: true }`.
- `FormEntry.test.tsx`, `a person field on a form is a list of the app's people, and its pick is sent as the person's id`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- PersonPicker`
Expected: FAIL, cannot find module `./api` (`web/src/people/api.ts`).

- [ ] **Step 3: Write `people/api.ts` and `PersonPicker.tsx`; draw person fields in the cell editor, the forms, the form designer and the filter builder; add the kind to the Add field dialog; wrap the pages in `AppScope`**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS. No existing expectation changes: a table without a person field draws as before, and `FilterBuilder` without the new props words itself as before.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a person field in the grid, the record page, forms and the filter builder, picked from the app's people"
```

---

### Task 5 (W): Checkpoint A: a person field end to end

**Files:**
- Modify: `e2e/smoke.spec.ts` (one test), `README.md` ("Test": the counts)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: Tasks 2, 3 and 4 merged; the helpers `signUpAndOpenShop`, `newTable`, `addField`, `press`, `shot`, `expectNoSidewaysScroll`, `isPhone`, `openRecord`, `api`, `noFilter` as they are.
- Produces: `README.md`, "Test": `Sixteen tests are listed in each project, 48 in all: thirteen app tests` becomes `Seventeen tests are listed in each project, 51 in all: fourteen app tests`, and `fifteen run in \`desktop\` and sixteen in each phone project` becomes sixteen and seventeen; a sentence after the report tests': `One adds a Person field to Work Orders, assigns a work order from the grid and from a phone's record page, and checks a report filtered by Assigned To is me.`

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added at the end)
test('a person field: work orders assigned from the grid and the record page, and a report of the ones assigned to me', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text', required: true });
  await addField(page, info, { name: 'Assigned To', kind: 'Person' });
  const tableId = /\/tables\/([^/?#]+)/.exec(page.url())![1]!;
  // The owner has given no name, so the app's people are one person shown by their email.
  const people = await (await page.request.get(`/api/apps/${app}/people`)).json() as { userId: string; name: string }[];
  expect(people).toHaveLength(1);
  const me = people[0]!;
  const table = await (await page.request.get(`/api/tables/${tableId}`)).json() as { fields: { id: string; name: string }[] };
  const [title, assigned] = ['Title', 'Assigned To'].map((name) => table.fields.find((f) => f.name === name)!.id);
  for (const t of ['Hydraulic leak', 'Replace filter']) await api(page, 'POST', `/api/tables/${tableId}/records`, { values: { [title!]: t } });
  await page.reload();

  // Assigned on the record page, which is how a phone changes a record; the list has the app's people after No one.
  await openRecord(page, info, 1);
  const picker = page.getByLabel('Assigned To', { exact: true });
  await expect(picker.locator('option')).toHaveText(['No one', me.name]);
  if (isPhone(info)) expect((await picker.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await picker.selectOption({ label: me.name });
  await expectNoSidewaysScroll(page, info);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByRole('button', { name: 'Rename table Work Orders' })).toBeVisible();
  // On a desktop the grid's own cell is the same list.
  if (!isPhone(info)) await expect(page.getByLabel('Assigned To for record 1', { exact: true })).toHaveValue(me.userId);
  else await expect(page.getByRole('row').nth(1)).toContainText(me.name);
  await shot(page, info, 'person-field-grid');

  // A report of the work orders assigned to whoever runs it.
  const report = await api<{ id: string }>(page, 'POST', `/api/tables/${tableId}/reports`, { name: 'My work orders', kind: 'list',
    filter: { match: 'all', conditions: [{ fieldId: assigned, op: 'isMe', value: null }] }, columns: [title, assigned], sort: [], groupBy: null, totals: [] });
  await page.goto(`/reports/${report.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'My work orders' })).toBeVisible();
  await expect(page.locator('.report-words')).toHaveText('Work Orders where Assigned To is me');
  await expect(page.locator('.report-totals-block')).toContainText('1 record');
  await expect(page.getByText('Hydraulic leak')).toBeVisible();
  await expect(page.getByText('Replace filter')).toHaveCount(0);
  // The designer's filter offers the person conditions.
  await page.goto(`/reports/${report.id}/edit`);
  const line = page.getByRole('group', { name: 'Condition 1', exact: true });
  await expect(line.getByLabel('Condition', { exact: true }).locator('option')).toHaveText(['is me', 'is not me', 'is', 'is not', 'is empty', 'is not empty']);
  await line.getByLabel('Condition', { exact: true }).selectOption({ label: 'is' });
  await expect(line.getByLabel('Person', { exact: true }).locator('option')).toHaveText(['', me.name]);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'person-field-filter');
});
```

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; in the browser 16 passed and 1 skipped in `desktop`, 17 passed in each phone project, with the screenshots `person-field-grid` and `person-field-filter` for each project. If the new test shows a gap, Step 3 closes it in the page that has it.

- [ ] **Step 3: Close any gap the test shows, and change the README's counts**

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test: a person field end to end, from Add field to a report of the records assigned to me"
```

---

### Task 6 (S): Roles: stored, checked and changed under the design lock

**Files:**
- Create: `server/src/roles/service.ts`, `server/src/roles/routes.ts`, `server/src/roles/fields.ts`, `server/test/roles.test.ts`, `server/test/roles.routes.test.ts`
- Modify: `server/src/app.ts` (`app.register(async (instance) => registerRoleRoutes(instance, deps));` after the report routes), `server/src/schema/service.ts` (`deleteField` calls `rolesWithoutField` after `reportsWithoutField`; `deleteTable` calls `rolesWithoutTable` before `dropTableInTransaction`; the lock-order comment at its top gains, after `then core.app_home_reports rows`' sentence: `Role rows (core.roles) come after report rows and before home rows, in id order, and member rows (core.app_members, core.app_admins) after them: a role save takes every core.tables row of its app in id order and then its own row; a field delete takes its app's role rows after its reports' rows, a table delete before it drops the table; a change of a person's role takes the role's row and then the member rows. No call takes a role row and then a table, form, field or report row.`)
- Test: `server/test/roles.test.ts`, `server/test/roles.routes.test.ts`

**Interfaces:**
- Consumes: `checkRole`, `ROLE_LIMITS`, `ROLE_MESSAGES`, `ADMIN_ROLE_NAME`, `rolesUseField`, role types (Task 1); the tables of Task 2; `requireDesign`, `designTransaction`, `lockTables` (`server/src/schema/service.ts`); `getTables`; `plainly`, `PlainWords`; `checkName`; `resolveAppContext`.
- Produces:

```ts
// server/src/roles/service.ts
export const roleNameTaken = (name: string): string => `A role named "${name}" already exists`;
export async function appIdOfRole(pool: Pool, roleId: string, log?: StoreLog): Promise<string | null>;   // null when malformed or unknown
export async function listRoles(pool: Pool, ctx: AccessContext, log?: StoreLog): Promise<RoleSummary[]>;
export async function readRole(pool: Pool, ctx: AccessContext, roleId: string, log?: StoreLog): Promise<RoleDef>;
export async function createRole(pool: Pool, ctx: AccessContext, raw: unknown, log?: StoreLog): Promise<RoleDef>;
export async function updateRole(pool: Pool, ctx: AccessContext, roleId: string, raw: unknown, log?: StoreLog): Promise<RoleDef>;
export async function deleteRole(pool: Pool, ctx: AccessContext, roleId: string, log?: StoreLog): Promise<void>;
// server/src/roles/fields.ts — kept apart from the service, as reports/fields.ts is, so the schema service can call it
export async function rolesWithoutField(client: PoolClient, appId: string, tableId: string, fieldId: string): Promise<void>;
export async function rolesWithoutTable(client: PoolClient, appId: string, tableId: string): Promise<void>;
```

- Every call needs `design` of the app (`requireDesign(ctx, null)`, before anything is read), runs under `plainly` with the words `{ source: 'roles', refused: () => invalid({ tables: ROLE_MESSAGES.tables }) }`, and confines a role to the caller's app (`where id = $1 and app_id = $2`): another app's or account's role, a malformed id and one that names nothing are the same `not_found`.
- A save (`createRole`, `updateRole`) checks the name first (`checkName(raw.name, 'Role')`; `ADMIN_ROLE_NAME` ignoring case is `name: ROLE_MESSAGES.reserved`), and for an update the version (a whole number from 1, else `version: ROLE_MESSAGES.changed`; other than the stored one, `conflict` with the same words, before anything about the body). Then one `designTransaction`:
  1. the app's `core.tables` rows are locked in id order (`lockTables` over `select id from core.tables where app_id = $1`); the ids are read again and a set that changed meanwhile answers `appChanging()`, as `changeFormula` does;
  2. for an update the role's row is taken `for update` and its version compared again (the real guard); for a create the app's roles are counted (`ROLE_LIMITS.maxRoles`, else `invalid` `ROLE_MESSAGES.tooMany`);
  3. `checkRole(raw, tables)` against the tables as they are under the lock; its problems are the field messages, with the name's;
  4. the row is written (`definition` as `checkRole` returned it; an update raises `version` by one and sets `updated_at`); a taken name is `conflict` `roleNameTaken`.
  The records and people a rule's `is` conditions name are not looked up: one that is gone matches no record, which hides and never shows.
- `listRoles`: one statement, each role with `(select count(*) from core.app_members m where m.role_id = r.id)::int as people`, by `lower(name)`, then id. `deleteRole` takes the role's row `for update` and deletes it; its member rows go through the foreign key.
- `rolesWithoutField`, inside `deleteField` once the table's row, the field's row and the table's report rows are held: `select id, name, definition from core.roles where app_id = $1 order by id for update`; when any role's rule for that table has a condition on the field the delete is refused, `conflict` `rolesUseField(<names by lower(name)>)`; otherwise each role that names the field under that table's `fields` is written back without it, its version raised by one. `rolesWithoutTable` does the same for a table's whole entry and refuses nothing (a rule names only its own table's fields).
- Routes, all behind `app.requireUser`: the five of the contract. Those under `/api/apps/:appId` resolve the app's context; those under `/api/roles/:roleId` find the role's app with `appIdOfRole` (`not_found` when there is none) and resolve that.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/roles.test.ts
import { randomUUID } from 'node:crypto';
import type { Condition, Filter, RoleBody, RoleDef, TableRule } from '@shortline/shared';
import { createRole, deleteRole, listRoles, readRole, updateRole } from '../src/roles/service.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const CHANGED = 'Someone else saved this role while you were changing it.';
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const rule = (...conditions: Condition[]): Filter => ({ match: 'all', conditions });
const none: TableRule = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const stored = async (w: Workshop, id: string) =>
  (await w.h.pool.query<{ definition: RoleBody; version: number }>('select definition, version from core.roles where id = $1', [id])).rows[0]!;

/** Shop crew as the stage's example has it, for the workshop's tables. */
const crew = (w: Workshop, over: Partial<TableRule> = {}): RoleBody => ({ tables: {
  [w.workOrders.id]: { ...none, change: true, fields: { [w.f.cost]: 'hidden', [w.f.due]: 'readOnly' }, records: rule(c(w.f.status, 'isNot', 'Done')), ...over },
  [w.equipment.id]: none,
} });

test('a role is made, read, listed with how many people hold it, changed from its version and deleted', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: '  Shop crew ', ...crew(w) });
  expect(made).toEqual({ id: expect.any(String), appId: w.appId, version: 1, name: 'Shop crew', ...crew(w) });
  expect(await readRole(w.h.pool, w.ctx, made.id)).toEqual(made);
  const office = await createRole(w.h.pool, w.ctx, { name: 'office', tables: {} });
  const member = await w.h.invitedMember(w.cookie, 'miguel@example.com');
  await w.h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [w.appId, member.userId, made.id]);
  expect(await listRoles(w.h.pool, w.ctx)).toEqual([{ id: office.id, name: 'office', people: 0 }, { id: made.id, name: 'Shop crew', people: 1 }]);
  const next = await updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', ...crew(w, { delete: true }), version: 1 });
  expect([next.version, next.name, next.tables[w.workOrders.id]!.delete]).toEqual([2, 'Crew', true]);
  // A save from the old version is told before anything about its body, and writes nothing.
  await expect(updateRole(w.h.pool, w.ctx, made.id, { name: '', tables: 'x', version: 1 })).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  for (const version of [undefined, 0, 1.5, '2']) await refused(updateRole(w.h.pool, w.ctx, made.id, { name: 'Crew', tables: {}, version }), { version: CHANGED });
  expect((await stored(w, made.id)).version).toBe(2);
  await deleteRole(w.h.pool, w.ctx, made.id);
  expect((await w.h.pool.query('select 1 from core.app_members')).rowCount).toBe(0);
  await expect(readRole(w.h.pool, w.ctx, made.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('a name must be given, free and not the built-in one; a body is checked against the app as it is; an app has at most 50 roles', async () => {
  const w = await buildWorkshop(makeHarness);
  await createRole(w.h.pool, w.ctx, { name: 'Office', tables: {} });
  await expect(createRole(w.h.pool, w.ctx, { name: 'OFFICE', tables: {} })).rejects.toMatchObject({ code: 'conflict', message: 'A role named "OFFICE" already exists' });
  await refused(createRole(w.h.pool, w.ctx, { name: ' ', tables: {} }), { name: "Role name can't be blank" });
  for (const name of ['App admin', 'app ADMIN']) await refused(createRole(w.h.pool, w.ctx, { name, tables: {} }), { name: 'App admin is the built-in role. Choose another name.' });
  // Every problem comes together, each at its place; a table of another app is no table of this one.
  const other = await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Yard' } });
  expect(other.statusCode).toBe(201);
  await refused(createRole(w.h.pool, w.ctx, { name: '', tables: { [w.workOrders.id]: { ...none, fields: { [w.f.cost]: 'secret' }, records: rule(c(w.f.doubled, 'gt', '1')) } } }), {
    name: "Role name can't be blank", [`tables.${w.workOrders.id}.fields.${w.f.cost}`]: 'Choose shown, read-only or hidden',
    [`tables.${w.workOrders.id}.records.0`]: 'A rule can use a text, number, date, checkbox, choice, link or person field' });
  await refused(createRole(w.h.pool, w.ctx, { name: 'X', tables: { [randomUUID()]: none } }), { tables: 'Choose tables of this app' });
  for (const body of [undefined, null, 'x', []]) await refused(createRole(w.h.pool, w.ctx, body), { name: "Role name can't be blank", tables: 'Choose tables of this app' });
  await w.h.pool.query(`insert into core.roles (id, app_id, name, definition) select gen_random_uuid(), $1, 'R' || g, '{"tables":{}}' from generate_series(1, 49) g`, [w.appId]);
  await expect(createRole(w.h.pool, w.ctx, { name: 'One too many', tables: {} })).rejects.toMatchObject({ code: 'invalid', message: 'An app can have up to 50 roles' });
});

test('two saves from one version racing 20 times: one wins and the other is told', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createRole(w.h.pool, w.ctx, { name: 'Crew', ...crew(w) });
  for (let round = 0; round < 20; round++) {
    const version = 1 + round;
    const results = await Promise.allSettled(['A', 'B'].map((n) => updateRole(w.h.pool, w.ctx, made.id, { name: `Crew ${n}${round}`, ...crew(w), version })));
    const won = results.filter((r): r is PromiseFulfilledResult<RoleDef> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect([won.length, lost.map((r) => [(r.reason as { code: string }).code, (r.reason as Error).message])]).toEqual([1, [['conflict', CHANGED]]]);
    expect((await readRole(w.h.pool, w.ctx, made.id)).version).toBe(version + 1);
  }
});

test("a field a role's rule uses can't be deleted, naming the roles; a field a role only limits, and a table a role names, leave the role with them", async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await createRole(w.h.pool, w.ctx, { name: 'beta', ...crew(w) });
  const b = await createRole(w.h.pool, w.ctx, { name: 'Alpha', ...crew(w) });
  await createRole(w.h.pool, w.ctx, { name: 'Elsewhere', tables: { [w.equipment.id]: none } });
  await expect(deleteField(w.h.pool, w.ctx, w.f.status)).rejects.toMatchObject({ code: 'conflict', message: 'Roles depend on this field: Alpha, beta' });
  expect((await stored(w, a.id)).version).toBe(1);
  // Due is only read-only for the two roles: it goes, and each role is written back without it, as someone else's save.
  await deleteField(w.h.pool, w.ctx, w.f.due);
  for (const id of [a.id, b.id]) expect(await stored(w, id)).toEqual({ version: 2, definition: { tables: { ...crew(w).tables, [w.workOrders.id]: { ...crew(w).tables[w.workOrders.id]!, fields: { [w.f.cost]: 'hidden' } } } } });
  // A table no other field depends on is deleted, and leaves every role that named it.
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  await addField(w.h.pool, w.ctx, parts.id, { name: 'Name', type: 'text' });
  const withParts = await createRole(w.h.pool, w.ctx, { name: 'Parts desk', tables: { [parts.id]: none, [w.equipment.id]: none } });
  await deleteTable(w.h.pool, w.ctx, parts.id);
  expect(await stored(w, withParts.id)).toEqual({ version: 2, definition: { tables: { [w.equipment.id]: none } } });
});

test('a role save racing the delete of a field its rule names, 20 times, never deadlocks: the delete is refused after the save or the save after the delete', async () => {
  const w = await buildWorkshop(makeHarness);
  for (let round = 0; round < 20; round++) {
    const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Extra ${round}`, type: 'text' })).id;
    const body = { name: `Role ${round}`, tables: { [w.workOrders.id]: { ...none, records: rule(c(extra, 'notEmpty')) } } };
    const [saved, deleted] = await Promise.allSettled([createRole(w.h.pool, w.ctx, body), deleteField(w.h.pool, w.ctx, extra)]);
    const outcome = [saved.status, deleted.status].join(' ');
    expect(['fulfilled rejected', 'rejected fulfilled'], outcome).toContain(outcome);
    if (saved.status === 'rejected') expect((saved.reason as { fields?: unknown }).fields).toEqual({ [`tables.${w.workOrders.id}.records.0`]: 'Choose a field of this table' });
    else expect((deleted as PromiseRejectedResult).reason).toMatchObject({ code: 'conflict', message: `Roles depend on this field: Role ${round}` });
  }
});
```

```ts
// server/test/roles.routes.test.ts
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop } from './reporting.js';

const makeHarness = trackHarnesses();

test('roles over HTTP: made, read, listed, changed and deleted by the owner and by an App admin; another account and ids that name nothing get the same 404', async () => {
  const w = await buildWorkshop(makeHarness);
  const as = (cookie?: string) => (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    w.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const owner = as(w.cookie);
  const roles = `/api/apps/${w.appId}/roles`;
  const made = await owner('POST', roles, { name: 'Shop crew', tables: {} });
  expect([made.statusCode, made.json()]).toEqual([201, { id: expect.any(String), appId: w.appId, version: 1, name: 'Shop crew', tables: {} }]);
  const one = `/api/roles/${made.json().id as string}`;
  expect((await owner('GET', roles)).json()).toEqual([{ id: made.json().id, name: 'Shop crew', people: 0 }]);
  expect((await owner('GET', one)).json()).toEqual(made.json());
  const dana = await w.h.invitedMember(w.cookie, 'dana@example.com');
  await addAdmin(w.h.pool, w.appId, dana.userId);
  const changed = await as(dana.cookie)('PATCH', one, { name: 'Crew', tables: {}, version: 1 });
  expect([changed.statusCode, changed.json().version]).toEqual([200, 2]);
  const stale = await owner('PATCH', one, { name: 'Crew', tables: {}, version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else saved this role while you were changing it.' } }]);
  const empty = await owner('POST', roles);
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { name: "Role name can't be blank", tables: 'Choose tables of this app' }]);

  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await w.h.signUpVerified()).cookie);
  const calls = [['GET', roles], ['POST', roles, { name: 'X', tables: {} }], ['GET', one], ['PATCH', one, { name: 'X', tables: {}, version: 2 }], ['DELETE', one]] as const;
  for (const [method, url, payload] of calls) {
    const other = await stranger(method, url, payload);
    expect([method, url, other.statusCode, other.json()]).toEqual([method, url, 404, notFound]);
    expect([method, url, (await as()(method, url, payload)).statusCode]).toEqual([method, url, 401]);
  }
  for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    for (const [method, url, payload] of [['GET', `/api/roles/${id}`], ['PATCH', `/api/roles/${id}`, { name: 'X', tables: {}, version: 1 }], ['DELETE', `/api/roles/${id}`], ['GET', `/api/apps/${id}/roles`]] as const) {
      const res = await owner(method, url, payload);
      expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 404, notFound]);
    }
  }
  expect((await as(dana.cookie)('DELETE', one)).statusCode).toBe(204);
  expect((await owner('GET', roles)).json()).toEqual([]);
});

test('a role read or save cut off by the statement time limit answers busy and changes nothing', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  const call = (method: 'GET' | 'POST', payload?: object) => w.h.app.inject({ method, url: `/api/apps/${w.appId}/roles`, headers: { cookie: w.cookie }, ...(payload ? { payload } : {}) });
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('lock table core.roles in access exclusive mode');
    for (const res of [await call('GET'), await call('POST', { name: 'X', tables: {} })]) expect([res.statusCode, res.json().error.code]).toEqual([503, 'busy']);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect((await call('GET')).json()).toEqual([]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- roles`
Expected: FAIL, cannot find module `../src/roles/service.js`.

- [ ] **Step 3: Write the service, `fields.ts` and the routes; call the two functions from `deleteField` and `deleteTable`; extend the lock-order comment**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `concurrency.test.ts` deletes fields and tables of apps with no roles, where the new statements read no row.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app's roles are stored as checked, saved from a version under the design lock, and follow the fields and tables they name"
```

---

### Task 7 (S): Who a person is in an app: the context, `authorize`, the record rule as SQL, membership

**Files:**
- Create: `server/src/access/roleAccess.ts`, `server/test/crew.ts`, `server/test/role-access.test.ts`
- Modify: `server/src/access/context.ts` (`Role`, `TableAccess`, `MemberAccess`, `AccessContext.member`, `Caller`, `meOf`; `resolveAppContext` for a member; `resolveTableContext` hides a table the role does not name), `server/src/access/authorize.ts` (`Action` gains `'export'`; `Decision.fill`; `authorize` as a lookup), `server/src/records/params.ts` (`Marks`), `server/src/records/filterSql.ts` (`FilterEnv.bare`), `server/src/records/store.ts` (its private `me(ctx)` becomes `meOf`), `server/src/accounts/people.ts` (`appMembers`, `setMemberRole`), `server/src/apps/service.ts` (`listApps(pool, me)`), `server/src/apps/routes.ts` (`GET /api/apps`; the two member routes)
- Modify (expectations change), each because a member with no place in an app is now told the app does not exist, where it was `forbidden`:
  - `server/test/access.test.ts`: the test `same-account user who is not an admin is forbidden` is renamed `a same-account member with no place in the app is told it does not exist` and expects `rejects.toMatchObject({ code: 'not_found', message: 'Not found' })`.
  - `server/test/apps.test.ts`: `expect(no.statusCode).toBe(403);` (the plain member's `PATCH`) becomes `404`; and, because `GET /api/apps` now says each app's role, `{ id, name: 'Store' }` in `expect(list.json()).toEqual([expect.objectContaining({ name: 'Barn' }), { id, name: 'Store' }]);` becomes `{ id, name: 'Store', role: 'owner' }`. The admin's two `403`s (deleting the app, listing its admins) stay.
  - `server/test/members.test.ts`: `expect(after.json()).toEqual([{ id, name: 'Shop' }]);` becomes `[{ id, name: 'Shop', role: 'admin' }]`.
  - `server/test/records.routes.test.ts`: `a same-account member who is not an app admin gets 403` is renamed `… is told the table does not exist`; `403` becomes `404` and `'forbidden'` becomes `'not_found'`.
  - `server/test/reports.routes.test.ts`: `a member who is not an app admin gets 403 on every report route, preview included` is renamed `… gets 404 …` and expects `404, 'not_found'`; in the export test `toEqual([403, 401])` becomes `toEqual([404, 401])`.
  - `server/test/schema.test.ts`: `design routes are forbidden to a non-admin member and 404 across accounts` is renamed `design routes are 404 to a member with no place in the app and across accounts`; `403` becomes `404` and the message line expects `'Not found'`.
  - `server/test/home.test.ts`: in `the home list over HTTP: …` the member's line expects `[method, 404, 'not_found']`.
  - `server/test/files.read.test.ts`: `expect(table.statusCode).toBe(403);` becomes `404`. `server/test/files.upload.test.ts`: `toEqual([403, 'forbidden', 'close'])` becomes `[404, 'not_found', 'close']`.
- Test: `server/test/role-access.test.ts`

**Interfaces:**
- Consumes: Task 1 (`hiddenBy`, `ruleFields`, `fillsOf`, `filterProblems`); Task 3 (`filterSql` with `me`); Task 6 (`createRole`); `listTables`, `accountTimeZone`, `todayIn`.
- Produces: the types under "Shared Types" for `context.ts` and `authorize.ts`, and:

```ts
// server/src/records/params.ts
/** Collects values as `Params` does and hands out `?` for each: what a `SqlFragment` is made with. */
export class Marks extends Params { override add(v: unknown): string; }
// server/src/access/roleAccess.ts
export interface RuleEnv { accountId: string; today: string; me: string }
/** A record rule as a condition over the table's own columns, unqualified, or null for no conditions. Throws for a rule that does not fit the table. */
export function ruleFragment(rule: Filter, table: TableDef, env: RuleEnv): SqlFragment | null;
/** What a role gives each table it names; a table whose rule does not fit it as it is now is left out. */
export function roleAccess(role: RoleBody, tables: readonly TableDef[], env: RuleEnv): Map<string, TableAccess>;
// server/src/access/context.ts
export async function resolveAppContext(pool: Pool, me: Caller, appId: string, opts?: { now?: () => Date }): Promise<AccessContext>;
// server/src/accounts/people.ts
export async function appMembers(pool: Pool, ctx: AccessContext): Promise<AppMember[]>;
export async function setMemberRole(pool: Pool, ctx: AccessContext, userId: string, raw: unknown): Promise<AppMember>;
// server/src/apps/service.ts
export async function listApps(pool: Pool, me: Me): Promise<AppDef[]>;
```

- `resolveAppContext`. As today for a malformed id, another account's app (both `not_found`), the owner and an App admin, whose contexts keep exactly the four keys they have. For anyone else: `select r.id, r.name, r.definition from core.app_members m join core.roles r on r.id = m.role_id where m.app_id = $1 and m.user_id = $2`; no row is `notFound()`. Otherwise the app's design is read (`listTables(pool, appId)`), today in the account's time zone only when a rule holds a date condition (`accountTimeZone`, `todayIn(zone, now())`), and the context is `{ userId, accountId, appId, role: 'member', member: { roleId, roleName, me: userId, seeingAs: false, tables: roleAccess(definition, tables, env) } }`. So a member's request costs three statements more than an admin's (the role, the tables, the fields), four with a dated rule; every request reads them afresh, which is what makes a role changed under an open page take effect at the next read.
- `resolveTableContext` answers `notFound()` for a member whose `member.tables` lacks the table, after the app's own answer. It still returns the table whole: the store needs every field, and `seenTable` (Task 9) is what a person is sent.
- `roleAccess`: `hidden` is `hiddenBy(role, tables)`; for each table the role names that still exists: the rights as stored; `readOnly` the fields marked so that are still inputs and not hidden; `fills` is `fillsOf`; `recordFilter` is `ruleFragment` of its rule. A rule that no longer fits (`filterProblems(rule, scope, 'run')` finds something, or a condition's field is not one of `ruleFields(table)` or is in `hidden`) leaves the table out: the role cannot open it until the rule is mended.
- `ruleFragment`: `filterSql(rule, refs, new Marks(), { accountId, table, tables: new Map(), today, recordId: 'id', me, bare: true })`, where `refs` gives each of `ruleFields(table)` as `quoteIdent(columnName(id))`. Unqualified, so the same fragment stands in the table's own statement (`… as r where`), in a delete (`where id = $1 and`), and inside a lookup's, rollup's or link label's subquery over the alias `t` or `c`, where the innermost table is the one it reads. With `bare`, and `match: 'all'`, a condition that is not a negation is written without `coalesce(…, false)`: it means the same in a `where`, and the planner can then estimate it and use an index (`"f_…" = ?::uuid` is what a rule `Assigned To is me` becomes; see Measurements). A negated condition and every condition of an `any` rule keep the `coalesce`.
- `authorize(ctx, action, tableId)`: with no `ctx.member`, everything is allowed with nothing hidden, as today. For a member: `design` is never allowed; with no table, only `view` is; a table not in `member.tables` allows nothing; otherwise `allowed` is true for `view` and the table's right for `add`, `change`, `delete` and `export`, and the decision carries the table's `hidden`, `readOnly` and `recordFilter` for every action alike, with `fill` on an `add` that has `fills`. (`seeingAs` is Task 14's.)
- `listApps(pool, me)`: one statement over the account's apps with `role`: `'owner'` for every app when `me.isOwner`; otherwise the apps where the person is in `core.app_admins` (`'admin'`) or `core.app_members` (`'member'`). By `lower(name)`, then id.
- `appMembers` needs `design`: every user of the account with `role` `'owner'`, `'admin'`, the id of the role they hold in this app, or null; the owner first, then by name ignoring case, then id; `name` by `personNameSql`, `pending` as `listMembers` gives it. `setMemberRole` needs `design`; the user must be one of the account (`not_found` otherwise, a malformed id included); the body's `role` must be `'admin'`, a uuid or null (`role: ROLE_MESSAGES.memberRole`); the owner's own place cannot be changed (`role: ROLE_MESSAGES.ownerFixed`); giving `'admin'`, or changing a person who is an App admin, needs the owner (`forbidden` `ROLE_MESSAGES.ownerOnly`). In one `designTransaction`: a role id is held `for key share` in this app (none: `role: memberRole`); then the person's `core.app_admins` and `core.app_members` rows for the app are deleted and the one wanted is inserted. Routes: `GET /api/apps/:appId/members`, `PUT /api/apps/:appId/members/:userId`. The older `…/admins` routes stay as they are.

```ts
// server/test/crew.ts — the stage's example, for every test from here on
export interface Member { userId: string; cookie: string; me: Me }
export interface Crew {
  w: Workshop;                                 // Equipment and Work Orders (reporting.ts); the owner is named Ben Calaway
  assigned: string;                            // Work Orders' person field, Assigned To
  totalCost: string;                           // Equipment's rollup Total cost: the sum of Work Orders' Cost
  people: { miguel: Member; dana: Member; rosa: Member; nobody: Member };   // Miguel Ortiz and Dana Reyes hold Shop crew, Rosa Lind holds Office, `nobody` no role
  roles: { crew: RoleDef; office: RoleDef };
  o: { leak: RecordDto; filter: RecordDto; seat: RecordDto; tyres: RecordDto };
  ctxOf(m: Member): Promise<AccessContext>;
  as(m: Member | { cookie: string } | null): (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => ReturnType<FastifyInstance['inject']>;
}
/** Shop crew: Work Orders viewed and changed where Assigned To is me, Cost hidden, Due read-only, exported; Equipment viewed only, not exported. Office: everything on both tables, nothing hidden, every record. */
export async function buildCrew(make: () => Promise<Harness>): Promise<Crew>;
```

The work orders, made by the owner: `leak` (`Hydraulic leak`, JD 8245R, Open, due 2026-12-10, cost 1250.5, Miguel), `filter` (`Replace filter`, JD 8245R, Waiting, due 2026-12-20, cost 300, Miguel), `seat` (`Seat cushion`, Kubota M7, Open, due 2026-12-12, cost 0.1, Dana), `tyres` (`Tyres`, Kubota M7, Done, due 2026-11-30, cost 400, no one). Roles are made with `createRole` and given with `setMemberRole`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/role-access.test.ts
import type { Condition, Filter } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { resolveTableContext } from '../src/access/context.js';
import { ruleFragment } from '../src/access/roleAccess.js';
import { Params } from '../src/records/params.js';
import { deleteRole, updateRole } from '../src/roles/service.js';
import { addField, getTable } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { buildCrew } from './crew.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

test('the owner and an App admin are as before; a role holder is a member with what the role gives each table', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  expect(w.ctx).toEqual({ userId: w.ctx.userId, accountId: w.ctx.accountId, appId: w.appId, role: 'owner' });
  const ctx = await k.ctxOf(k.people.miguel);
  expect(ctx).toMatchObject({ userId: k.people.miguel.userId, role: 'member', member: { roleId: k.roles.crew.id, roleName: 'Shop crew', me: k.people.miguel.userId, seeingAs: false } });
  const wo = w.workOrders.id;
  const col = quoteIdent(columnName(k.assigned));
  const decisions = Object.fromEntries(await Promise.all((['view', 'add', 'change', 'delete', 'export', 'design'] as const).map(async (a) => [a, await authorize(ctx, a, wo)])));
  expect(Object.fromEntries(Object.entries(decisions).map(([a, d]) => [a, (d as { allowed: boolean }).allowed])))
    .toEqual({ view: true, add: false, change: true, delete: false, export: true, design: false });
  // Hidden: Cost by the role, Doubled because it reads Cost. The rule is one comparison over the table's own column.
  expect(decisions.change).toEqual({ allowed: true, hiddenFieldIds: new Set([w.f.cost, w.f.doubled]), readOnlyFieldIds: new Set([w.f.due]),
    recordFilter: { sql: `(${col} = ?::uuid)`, params: [k.people.miguel.userId] } });
  expect(decisions.view).toEqual(decisions.change);
  // Equipment: viewed only, and its rollup of Cost goes with Cost.
  const eq = await authorize(ctx, 'view', w.equipment.id);
  expect([eq.allowed, [...eq.hiddenFieldIds], eq.recordFilter, (await authorize(ctx, 'export', w.equipment.id)).allowed]).toEqual([true, [k.totalCost], null, false]);
  // The app can be opened and not designed; a table the role does not name allows nothing.
  expect([(await authorize(ctx, 'view', null)).allowed, (await authorize(ctx, 'design', null)).allowed, (await authorize(ctx, 'add', null)).allowed]).toEqual([true, false, false]);
  const parts = (await k.as(w)('POST', `/api/apps/${w.appId}/tables`, { name: 'Parts' })).json().id as string;
  expect((await authorize(await k.ctxOf(k.people.miguel), 'view', parts)).allowed).toBe(false);
  // A role that adds, with a rule that asks for me, fills the person field.
  const adds = await updateRole(w.h.pool, w.ctx, k.roles.crew.id, { ...k.roles.crew, tables: { ...k.roles.crew.tables, [wo]: { ...k.roles.crew.tables[wo]!, add: true } } });
  expect(adds.version).toBe(2);
  expect((await authorize(await k.ctxOf(k.people.miguel), 'add', wo)).fill).toEqual({ fieldIds: [k.assigned], userId: k.people.miguel.userId });
  expect((await authorize(await k.ctxOf(k.people.miguel), 'change', wo)).fill).toBeUndefined();
});

test('a rule as SQL: every condition of every kind has exactly as many placeholders as values, over unqualified columns, and runs', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const table = (await getTable(w.h.pool, w.workOrders.id))!;
  const env = { accountId: w.ctx.accountId, today: '2026-12-08', me: k.people.miguel.userId };
  const each: Condition[] = [
    c(w.f.title, 'is', 'what? $1 ?'), c(w.f.title, 'isNot', 'x'), c(w.f.title, 'contains', '%?_'), c(w.f.title, 'notContains', 'x'), c(w.f.title, 'startsWith', '?'),
    c(w.f.title, 'empty'), c(w.f.title, 'notEmpty'), c(w.f.cost, 'eq', '1'), c(w.f.cost, 'ne', '1'), c(w.f.cost, 'gt', '1'), c(w.f.cost, 'lte', '1'), c(w.f.cost, 'empty'),
    c(w.f.due, 'is', { period: 'thisMonth' }), c(w.f.due, 'before', { date: '2026-12-01' }), c(w.f.due, 'onOrAfter', { period: 'lastDays', days: 30 }), c(w.f.due, 'notEmpty'),
    c(w.f.done, 'checked'), c(w.f.done, 'notChecked'), c(w.f.status, 'is', 'Open'), c(w.f.status, 'isNot', 'Done'), c(w.f.status, 'anyOf', ['Open', 'Waiting']), c(w.f.status, 'empty'),
    c(w.f.machine, 'is', { id: w.m.jd.id, label: null }), c(w.f.machine, 'isNot', { id: w.m.jd.id, label: null }), c(w.f.machine, 'empty'),
    c(k.assigned, 'isMe'), c(k.assigned, 'isNotMe'), c(k.assigned, 'is', { id: k.people.dana.userId, label: null }), c(k.assigned, 'empty'), c(k.assigned, 'notEmpty'),
  ];
  for (const match of ['all', 'any'] as const) {
    for (const rule of [...each.map((one): Filter => ({ match, conditions: [one] })), { match, conditions: each }]) {
      const fragment = ruleFragment(rule, table, env)!;
      expect((fragment.sql.match(/\?/g) ?? []).length, fragment.sql).toBe(fragment.params.length);
      expect(fragment.sql).not.toMatch(/\$\d|\br\.|\bt\.|\bc\./);
      const p = new Params();
      // It stands in a statement with no alias, as a delete has it, and beside another bound value.
      const n = await w.h.pool.query(`select count(*)::int as n from ${qualified(w.ctx.accountId, table.id)} where id > ${p.add(0)}::bigint and ${p.fragment(fragment)}`, p.values);
      expect(n.rows[0]!.n).toBeGreaterThanOrEqual(0);
    }
  }
  expect(ruleFragment({ match: 'all', conditions: [] }, table, env)).toBeNull();
  // One positive condition of an `all` rule is bare; a negation, and any condition of an `any` rule, is not.
  const a = quoteIdent(columnName(k.assigned));
  expect(ruleFragment({ match: 'all', conditions: [c(k.assigned, 'isMe'), c(k.assigned, 'isNotMe')] }, table, env))
    .toEqual({ sql: `(${a} = ?::uuid and not coalesce(${a} = ?::uuid, false))`, params: [env.me, env.me] });
  expect(ruleFragment({ match: 'any', conditions: [c(k.assigned, 'isMe')] }, table, env)!.sql).toBe(`(coalesce(${a} = ?::uuid, false))`);
  // A rule on a field a rule cannot use is a fault, never a rule that matches everything.
  expect(() => ruleFragment({ match: 'all', conditions: [c(w.f.doubled, 'gt', '1')] }, table, env)).toThrow();
});

test('a rule that no longer fits its table hides the table, never shows it whole', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const damage = (records: unknown) => w.h.pool.query(`update core.roles set definition = jsonb_set(definition, $2::text[], $3::jsonb) where id = $1`,
    [k.roles.crew.id, ['tables', wo, 'records'], JSON.stringify(records)]);
  const miguel = k.as(k.people.miguel);
  expect((await miguel('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(2);
  for (const records of [
    { match: 'all', conditions: [c('00000000-0000-4000-8000-000000000000', 'notEmpty')] },   // a field that is gone
    { match: 'all', conditions: [c(w.f.doubled, 'gt', '1')] },                                // a formula
    { match: 'all', conditions: [c(w.f.cost, 'gt', '1')] },                                   // a field the role hides
    { match: 'all', conditions: [c(k.assigned, 'is', 'not a person')] }, 'everything', { match: 'all' },
  ]) {
    await damage(records);
    const res = await miguel('GET', `/api/tables/${wo}/records`);
    expect([JSON.stringify(records), res.statusCode, res.json()]).toEqual([JSON.stringify(records), 404, NOT_FOUND]);
    // The other table of the role is untouched.
    expect((await miguel('GET', `/api/tables/${w.equipment.id}/records`)).statusCode).toBe(200);
  }
  await damage(null);
  expect((await miguel('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(4);
});

test('a member with no role gets the same 404 as another account on every route of the app; a role holder is refused design in the app they can open', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const [wo, eq, app, role] = [w.workOrders.id, w.equipment.id, w.appId, k.roles.crew.id];
  const report = (await k.as(w)('POST', `/api/tables/${wo}/reports`, { name: 'Titles', kind: 'list', filter: { match: 'all', conditions: [] }, columns: [w.f.title], sort: [], groupBy: null, totals: [] })).json().id as string;
  const form = (await k.as(w)('POST', `/api/tables/${wo}/forms`, { name: 'Entry', fields: [{ fieldId: w.f.title }] })).json().id as string;
  const body = { name: 'X', tables: {} };
  const reads: [string, string][] = [
    ['GET', `/api/apps/${app}/tables`], ['GET', `/api/apps/${app}/forms`], ['GET', `/api/apps/${app}/reports`], ['GET', `/api/apps/${app}/home`], ['GET', `/api/apps/${app}/people`],
    ['GET', `/api/tables/${wo}`], ['GET', `/api/tables/${wo}/records`], ['GET', `/api/tables/${wo}/records/${k.o.leak.id}`], ['GET', `/api/tables/${wo}/forms`],
    ['GET', `/api/tables/${wo}/reports`], ['GET', `/api/forms/${form}`], ['GET', `/api/reports/${report}`], ['GET', `/api/reports/${report}/run`], ['GET', `/api/reports/${report}/export?format=csv`],
  ];
  const designs: [string, string, object?][] = [
    ['PATCH', `/api/apps/${app}`, { name: 'X' }], ['POST', `/api/apps/${app}/tables`, { name: 'X' }], ['PATCH', `/api/tables/${wo}`, { name: 'X' }], ['DELETE', `/api/tables/${wo}`],
    ['GET', `/api/tables/${wo}/files/count`], ['POST', `/api/tables/${wo}/fields`, { name: 'X', type: 'text' }], ['PATCH', `/api/fields/${w.f.title}`, { name: 'X' }], ['DELETE', `/api/fields/${w.f.title}`],
    ['POST', `/api/tables/${wo}/forms`, { name: 'F', fields: [] }], ['PATCH', `/api/forms/${form}`, { name: 'F' }], ['DELETE', `/api/forms/${form}`],
    ['POST', `/api/tables/${wo}/reports`, {}], ['POST', `/api/tables/${wo}/reports/preview`, {}], ['PUT', `/api/tables/${wo}/reports/order`, { ids: [report] }],
    ['PATCH', `/api/reports/${report}`, {}], ['DELETE', `/api/reports/${report}`], ['PUT', `/api/apps/${app}/home`, { reportIds: [], version: 1 }],
    ['GET', `/api/apps/${app}/roles`], ['POST', `/api/apps/${app}/roles`, body], ['GET', `/api/roles/${role}`], ['PATCH', `/api/roles/${role}`, { ...body, version: 1 }], ['DELETE', `/api/roles/${role}`],
    ['GET', `/api/apps/${app}/members`], ['PUT', `/api/apps/${app}/members/${k.people.dana.userId}`, { role: null }],
  ];
  const stranger = k.as({ cookie: (await w.h.signUpVerified()).cookie });
  const nobody = k.as(k.people.nobody);
  for (const [method, url, payload] of [...reads, ...designs] as [never, string, object?][]) {
    const other = await stranger(method, url, payload);
    expect([method, url, other.statusCode, other.json()]).toEqual([method, url, 404, NOT_FOUND]);
    const none = await nobody(method, url, payload);
    expect([method, url, none.statusCode, none.json()]).toEqual([method, url, 404, NOT_FOUND]);
  }
  // A role holder reads what the role names, and every design route says the same plain no.
  const miguel = k.as(k.people.miguel);
  for (const [method, url] of reads as [never, string][]) expect([method, url, (await miguel(method, url)).statusCode]).toEqual([method, url, 200]);
  for (const [method, url, payload] of designs as [never, string, object?][]) {
    const res = await miguel(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, { error: { code: 'forbidden', message: "You don't have access to this app" } }]);
  }
  expect((await miguel('GET', '/api/apps')).json()).toEqual([{ id: app, name: 'Shop', role: 'member' }]);
  expect((await nobody('GET', '/api/apps')).json()).toEqual([]);
  // A table the role does not name is as an id that names nothing; so is every table once the role is gone.
  await addField(w.h.pool, w.ctx, eq, { name: 'Notes', type: 'text' });
  const parts = (await k.as(w)('POST', `/api/apps/${app}/tables`, { name: 'Parts' })).json().id as string;
  expect([(await miguel('GET', `/api/tables/${parts}`)).json(), (await miguel('GET', `/api/tables/${parts}/records`)).json()]).toEqual([NOT_FOUND, NOT_FOUND]);
  await deleteRole(w.h.pool, w.ctx, role);
  for (const [method, url] of reads as [never, string][]) expect([method, url, (await miguel(method, url)).json()]).toEqual([method, url, NOT_FOUND]);
  await expect(resolveTableContext(w.h.pool, k.people.miguel.me, wo)).rejects.toMatchObject({ code: 'not_found' });
});

test("a person's role: given, changed and taken away by the app's designers; App admin only by the owner; the next request follows it", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const members = `/api/apps/${w.appId}/members`;
  const owner = k.as(w);
  const list = (await owner('GET', members)).json() as { userId: string; name: string; role: string | null }[];
  expect(list.map((m) => [m.name, m.role])).toEqual([['Ben Calaway', 'owner'], ['Dana Reyes', k.roles.crew.id], ['Miguel Ortiz', k.roles.crew.id],
    ['nobody@example.com', null], ['Rosa Lind', k.roles.office.id]]);
  const put = (who: ReturnType<typeof k.as>, userId: string, role: unknown) => who('PUT', `${members}/${userId}`, { role });
  const { miguel, dana, rosa, nobody } = k.people;
  // Miguel moves to Office: his very next read is every work order.
  const records = `/api/tables/${w.workOrders.id}/records`;
  expect((await k.as(miguel)('GET', records)).json().items).toHaveLength(2);
  const moved = await put(owner, miguel.userId, k.roles.office.id);
  expect([moved.statusCode, moved.json()]).toEqual([200, { userId: miguel.userId, name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: k.roles.office.id }]);
  expect((await k.as(miguel)('GET', records)).json().items).toHaveLength(4);
  expect((await put(owner, miguel.userId, null)).json().role).toBeNull();
  expect((await k.as(miguel)('GET', records)).statusCode).toBe(404);
  // App admin is the owner's to give and take; an admin gives roles to others.
  expect((await put(owner, dana.userId, 'admin')).json().role).toBe('admin');
  expect((await w.h.pool.query('select 1 from core.app_members where user_id = $1', [dana.userId])).rowCount).toBe(0);
  const asDana = k.as(dana);
  expect((await put(asDana, miguel.userId, k.roles.crew.id)).json().role).toBe(k.roles.crew.id);
  const ownerOnly = { error: { code: 'forbidden', message: 'Only the account owner can give or take away App admin' } };
  for (const res of [await put(asDana, rosa.userId, 'admin'), await put(asDana, dana.userId, null), await put(asDana, dana.userId, k.roles.crew.id)]) expect([res.statusCode, res.json()]).toEqual([403, ownerOnly]);
  // What cannot be: the owner's place, a role of another app, anything that is not a role, a person of another account.
  const fields = async (res: ReturnType<typeof put>) => [(await res).statusCode, (await res).json().error.fields];
  expect(await fields(put(owner, w.ctx.userId, null))).toEqual([422, { role: 'The account owner always has full access' }]);
  const yard = (await owner('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  const elsewhere = (await owner('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  for (const role of [elsewhere, '00000000-0000-4000-8000-000000000000', 'boss', 7, undefined]) {
    expect(await fields(put(owner, nobody.userId, role))).toEqual([422, { role: 'Choose App admin, a role of this app, or no role' }]);
  }
  const stranger = await w.h.signUpVerified();
  for (const id of [stranger.userId, 'nope']) expect((await put(owner, id, null)).json()).toEqual(NOT_FOUND);
  expect((await k.as(nobody)('GET', records)).statusCode).toBe(404);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- role-access`
Expected: FAIL, cannot find module `../src/access/roleAccess.js` (imported by the test and by `crew.ts`'s `setMemberRole`).

- [ ] **Step 3: Write `Marks`, `bare`, `roleAccess.ts`, the member's context, `authorize`, `listApps`, `appMembers`, `setMemberRole` and their routes, and `crew.ts`; change the expectations listed under Files**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. Tests that replace `authorize` (`byTable`, `rules.current`, `reports.access.test.ts`) are untouched: they never build a member's context.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a person is the owner, an App admin or the holder of one role in an app, and every decision follows from that; no place in an app means it does not exist"
```

---

### Task 8 (S): The record store under a role: writes

**Files:**
- Create: `server/test/role-writes.test.ts`
- Modify: `server/src/records/store.ts` (`decide`'s words; `create`, `update`, `writeAndRead`, `linkedFrom`; the link check), `server/src/records/validate.ts` (required is not asked of a read-only field)
- Modify (expectations change): `server/test/store.test.ts`, two tests:
  - `a denied decision is forbidden for every method`: `const msg = "You don't have access to this table";` and the loop become one expectation per call, because a write is now refused in its own words: `list` and `get` keep `"You don't have access to this table"`, `create` expects `"Your role can't add records to this table."`, `update` `"Your role can't change records in this table."`, `delete` `"Your role can't delete records in this table."`, each with `code: 'forbidden'`.
  - `authorize is asked for view, view, add, change, delete in that order` is renamed `authorize is asked for what each call needs: a write asks for its own decision and then for view, which its answer is read under`, and `expect(seen).toEqual(['add', 'view', 'view', 'change', 'delete']);` becomes `['add', 'view', 'view', 'view', 'change', 'view', 'delete']`.
- Test: `server/test/role-writes.test.ts`, and one added test in `server/test/validate.test.ts`

**Interfaces:**
- Consumes: Task 7 (`Decision.fill`, a member's decisions, `crew.ts`); `ROLE_MESSAGES`, `linkedFromText` (Task 1); `peopleOfApp` (Task 2).
- Produces:

```ts
// server/src/records/store.ts
/** `set`: values the server gives the record itself (a form's hidden defaults); checked as values, but not against what their writer may see or change. */
async create(ctx: AccessContext, table: TableDef, input: Record<string, unknown>, opts?: { set?: Record<string, unknown> }): Promise<RecordDto>;
```

- `decide` refuses in the action's words: `view` as today, `add`, `change`, `delete` and `export` with `ROLE_MESSAGES.cantAdd`, `cantChange`, `cantDelete`, `cantExport`.
- A write is read back as a read. `create` and `update` ask for their own decision and then for `view`; the read plan of the answer is built under `view`, and the read-back's `where` carries `view`'s record filter. When the row was written and the read-back finds nothing, the transaction is rolled back and the save answers `invalid` `ROLE_MESSAGES.outOfSight` with no field: the record as saved would be one its writer cannot see. `update`'s own `where` keeps the `change` decision's filter, so a record outside the rule is `not_found` before anything is written.
- A new record gets its maker. After validation, each field of `decision.fill.fieldIds` that the input left out, or gave as empty, is set to `decision.fill.userId`, also when the role makes that field read-only (a value the person sends for a read-only field is still refused). `opts.set` is checked with `checkValue` against the table's fields (any field with a column or files) and merged over the input the same way; a problem in it is that field's message.
- Required is asked only of what the writer can write: `validateRecordInput` skips the required check for a field in `readOnlyFieldIds`, as it already cannot ask it of a hidden one. (`checkRole` refuses the role that would need this, so it happens only when a field is made required after its role was saved.)
- A link may only point at a record its writer can see: before the transaction, for each target table that has a record filter in the caller's `view` decision and a link value sent, one statement (`select id::text from <target> where id = any($1::bigint[]) and <filter>`) finds the ids they may see; a sent id not among them answers `invalid` with `That record no longer exists` under its field, the words a link to a deleted record already gets.
- `linkedFrom` counts what its reader may see: the linking table's `view` decision is asked for; when the table or the link field is hidden from the reader every linking record is unseen; otherwise one statement counts all and `count(*) filter (where <record filter>)`; the answer is `conflict` with `linkedFromText(seen, table name or null, unseen)`.
- Lock order: unchanged (`linkedFrom` still takes the linking table's row, then the field's, `for key share`).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/role-writes.test.ts
import { RecordStore } from '../src/records/store.js';
import { authorize } from '../src/access/authorize.js';
import { updateRole } from '../src/roles/service.js';
import { updateField } from '../src/schema/service.js';
import { buildCrew } from './crew.js';
import { trackHarnesses } from './harness.js';
import { NOW } from './reporting.js';

const makeHarness = trackHarnesses();
const OUT = 'Not saved: with these values this would no longer be a record you can see.';

/** The crew, with a store that decides as the app does, and Shop crew allowed to add and delete as well. */
async function setup(over: object = { add: true, delete: true }) {
  const k = await buildCrew(makeHarness);
  const wo = k.w.workOrders.id;
  const crew = k.roles.crew;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, ...over } } });
  const store = new RecordStore(k.w.h.pool, authorize, { now: () => NOW });
  const whole = (id: string) => k.w.store.get(k.w.ctx, k.w.workOrders, id);      // as the owner sees it
  return { k, store, wo, miguel: await k.ctxOf(k.people.miguel), whole, f: k.w.f, t: k.w.workOrders };
}

test('a role holder writes what the role allows: a hidden field is unknown, a read-only one refused by name, and each right refused in its own words', async () => {
  const { k, store, miguel, whole, f, t } = await setup({});
  const saved = await store.update(miguel, t, k.o.leak.id, 1, { [f.status]: 'Waiting' });
  expect([saved.values[f.status], Object.keys(saved.values).includes(f.cost), Object.keys(saved.values).includes(f.doubled)]).toEqual(['Waiting', false, false]);
  await expect(store.update(miguel, t, k.o.leak.id, 2, { [f.due]: '2027-01-01' })).rejects.toMatchObject({ code: 'invalid', fields: { [f.due]: "You can't change this field" } });
  await expect(store.update(miguel, t, k.o.leak.id, 2, { [f.cost]: 1 })).rejects.toMatchObject({ code: 'invalid', fields: { [f.cost]: 'Unknown field' } });
  await expect(store.create(miguel, t, { [f.title]: 'New' })).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't add records to this table." });
  await expect(store.delete(miguel, t, k.o.leak.id)).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't delete records in this table." });
  await expect(store.update(miguel, k.w.equipment, k.w.m.jd.id, 1, {})).rejects.toMatchObject({ code: 'forbidden', message: "Your role can't change records in this table." });
  // A work order that is not his is as one that does not exist, for a read, a change and a delete alike.
  for (const call of [store.get(miguel, t, k.o.seat.id), store.update(miguel, t, k.o.seat.id, 1, { [f.status]: 'Done' })]) await expect(call).rejects.toMatchObject({ code: 'not_found' });
  expect((await whole(k.o.seat.id)).values[f.status]).toBe('Open');
  expect((await whole(k.o.leak.id)).values[f.cost]).toBe(1250.5);
});

test('a saved record must still be one its writer can see: a change that takes it out of the rule is refused and writes nothing', async () => {
  const { k, store, miguel, whole, f, t } = await setup({ fields: {} });       // nothing hidden or read-only, so he can try
  const before = await whole(k.o.leak.id);
  for (const who of [k.people.dana.userId, null]) {
    await expect(store.update(miguel, t, k.o.leak.id, before.version, { [k.assigned]: who, [f.title]: 'Changed' }))
      .rejects.toMatchObject({ code: 'invalid', message: OUT });
  }
  expect(await whole(k.o.leak.id)).toEqual(before);
  // To himself is no change of sight.
  expect((await store.update(miguel, t, k.o.leak.id, before.version, { [k.assigned]: k.people.miguel.userId, [f.title]: 'Mine still' })).values[f.title]).toBe('Mine still');
});

test('a new record gets its maker in the person field the rule asks for, shown or read-only; given to someone else it is refused', async () => {
  for (const how of [undefined, 'readOnly'] as const) {
    const { k, store, whole, f, t } = await setup();
    const crew = k.roles.crew;
    await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2,
      tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, add: true, fields: how ? { [k.assigned]: how } : {} } } });
    const miguel = await k.ctxOf(k.people.miguel);
    const his = { id: k.people.miguel.userId, label: 'Miguel Ortiz' };
    expect([how, (await whole((await store.create(miguel, t, { [f.title]: 'Belt' })).id)).values[k.assigned]]).toEqual([how, his]);
    if (how) {
      // He may not set it himself, to anyone.
      await expect(store.create(miguel, t, { [f.title]: 'Belt', [k.assigned]: k.people.miguel.userId }))
        .rejects.toMatchObject({ code: 'invalid', fields: { [k.assigned]: "You can't change this field" } });
      continue;
    }
    // Shown and left empty, it is his; given to someone else, the record would be one he cannot see, and nothing is saved.
    for (const none of ['', null]) expect((await whole((await store.create(miguel, t, { [f.title]: 'Belt', [k.assigned]: none })).id)).values[k.assigned]).toEqual(his);
    const count = async () => (await k.w.store.list(k.w.ctx, t, { limit: 200 })).items.length;
    const before = await count();
    await expect(store.create(miguel, t, { [f.title]: 'For Dana', [k.assigned]: k.people.dana.userId })).rejects.toMatchObject({ code: 'invalid', message: OUT });
    expect(await count()).toBe(before);
  }
});

test('a link may only point at a record the writer can see', async () => {
  const { k, store, f, t } = await setup({ fields: {} });
  // Shop crew now sees Equipment only where Make is not Kubota.
  const crew = k.roles.crew;
  const eq = k.w.equipment.id;
  await updateRole(k.w.h.pool, k.w.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [t.id]: { ...crew.tables[t.id]!, fields: {} },
    [eq]: { ...crew.tables[eq]!, records: { match: 'all', conditions: [{ fieldId: f.make, op: 'isNot', value: 'Kubota' }] } } } });
  const miguel = await k.ctxOf(k.people.miguel);
  const gone = { code: 'invalid', fields: { [f.machine]: 'That record no longer exists' } };
  await expect(store.update(miguel, t, k.o.leak.id, 1, { [f.machine]: k.w.m.kubota.id })).rejects.toMatchObject(gone);
  await expect(store.update(miguel, t, k.o.leak.id, 1, { [f.machine]: '999999' })).rejects.toMatchObject(gone);
  expect((await store.update(miguel, t, k.o.leak.id, 1, { [f.machine]: k.w.m.case.id })).values[f.machine]).toEqual({ id: k.w.m.case.id, label: 'Case 340' });
  expect((await store.update(miguel, t, k.o.leak.id, 2, { [f.machine]: null })).values[f.machine]).toBeNull();
});

test('a record that others link to: the question counts the linking records its reader can see and the rest as other records', async () => {
  const { k } = await setup();
  const app = k.w;
  const del = async (who: Parameters<typeof k.as>[0], id: string) => (await k.as(who)('DELETE', `/api/tables/${app.equipment.id}/records/${id}`)).json().error;
  // The owner sees both work orders on the JD.
  expect(await del(app, app.m.jd.id)).toEqual({ code: 'conflict', message: 'This record is linked from 2 records in Work Orders. Remove those links first.' });
  // A role that may delete machines and sees only its own work orders: Dana sees one of the Kubota's two.
  const crew = k.roles.crew;
  await updateRole(app.h.pool, app.ctx, crew.id, { ...crew, version: 2, tables: { ...crew.tables, [app.equipment.id]: { ...crew.tables[app.equipment.id]!, delete: true } } });
  expect(await del(k.people.dana, app.m.kubota.id)).toEqual({ code: 'conflict',
    message: "This record is linked from 1 record in Work Orders and 1 other record you can't see. It can't be deleted until those links are removed." });
  expect(await del(k.people.dana, app.m.jd.id)).toEqual({ code: 'conflict', message: "This record is linked from 2 other records you can't see, so it can't be deleted." });
  // A role that does not open Work Orders at all is told a number and nothing else.
  await updateRole(app.h.pool, app.ctx, crew.id, { name: 'Shop crew', version: 3, tables: { [app.equipment.id]: { ...crew.tables[app.equipment.id]!, delete: true } } });
  expect(await del(k.people.miguel, app.m.jd.id)).toEqual({ code: 'conflict', message: "This record is linked from 2 other records you can't see, so it can't be deleted." });
});

test('a field made required after a role made it read-only does not stop that role adding records', async () => {
  const { k, store, whole, f } = await setup({ add: true });
  await updateField(k.w.h.pool, k.w.ctx, f.due, { required: true });
  await k.w.reload();
  const made = await store.create(await k.ctxOf(k.people.miguel), k.w.workOrders, { [f.title]: 'No due date' });
  expect((await whole(made.id)).values[f.due]).toBeNull();
  // The owner, who can fill it in, is still asked for it.
  await expect(k.w.store.create(k.w.ctx, k.w.workOrders, { [f.title]: 'x' })).rejects.toMatchObject({ fields: { [f.due]: 'This field is required' } });
});
```

Added to `server/test/validate.test.ts`: `required is not asked of a field the writer may not change` (`validateRecordInput([requiredText], {}, 'create', new Set([requiredText.id]))` is `{ ok: true, values: {} }`, and with an empty set `{ ok: false, fields: { <id>: 'This field is required' } }`).

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- role-writes`
Expected: FAIL: the second test's first `update` resolves (the work order is reassigned to Dana) where it must reject; the first test fails at `"Your role can't add records to this table."`.

- [ ] **Step 3: Change `decide`, `create`, `update`, `writeAndRead`, `linkedFrom` and `validateRecordInput`; change the two expectations in `store.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `formula-safety.test.ts` counts the copies of a formula one read statement carries; a write's read-back is the same statement as before with one condition more only where there is a record filter, and none of its tests has one on a write.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a save is read back as a read, so a record is never saved out of its writer's sight; links, new records and delete refusals follow the writer's rule"
```

---

### Task 9 (S): What a person is told: tables, forms, reports, the home list, files, the export right

**Files:**
- Create: `server/src/access/seen.ts`, `server/test/role-reads.test.ts`
- Modify: `server/src/schema/routes.ts` (`GET /api/apps/:appId/tables` answers `seenTables`), `server/src/records/routes.ts` (`GET /api/tables/:tableId` answers `seenTable`), `server/src/forms/service.ts` (`listForms`, `listAppForms`, `readForm`), `server/src/forms/records.ts` (`formValues`, `createThroughForm`, `updateThroughForm`), `server/src/forms/routes.ts`, `server/src/reports/service.ts` (`listReports`, `listAppReports`, `readReport`, `storedReport`), `server/src/reports/export.ts` (the export right), `server/src/reports/routes.ts`, `server/src/apps/home.ts` (`readHome`), `server/src/files/routes.ts` (the upload's decision)
- Test: `server/test/role-reads.test.ts`

**Interfaces:**
- Consumes: Tasks 7 and 8; `reportFieldUses`; `defaultForm`, `formInputs`.
- Produces:

```ts
// server/src/access/seen.ts
/** The table as this person may see it: without the fields hidden from them, `labelFieldId` null when that field is hidden, and `access`. A designer's is whole. */
export async function seenTable(ctx: AccessContext, table: TableDef): Promise<TableDef>;
/** The app's tables this person may view, each as `seenTable` gives it, by name. */
export async function seenTables(pool: Pool, ctx: AccessContext): Promise<TableDef[]>;
/** Whether this person may run the report: its table is theirs to view, nothing it filters, sorts, groups or totals by is hidden from them, and a list still shows a field. */
export async function mayRun(ctx: AccessContext, tableId: string, body: ReportBody): Promise<boolean>;
/** A list's `columns` without the fields hidden from this person; anything else as it is. */
export async function seenReport<T extends ReportBody>(ctx: AccessContext, tableId: string, body: T): Promise<T>;
```

- All four decide through `authorize` (so a test that replaces it is followed): `seenTable` asks for `view`, `add`, `change`, `delete`, `export` and `design` of the table; `access` is `{ design, add, change, delete, export, readOnly }` from their `allowed`, with `readOnly` the `change` decision's read-only fields among the fields sent (in field order). For an owner and an admin that is every right and `readOnly: []`.
- Tables: the two table routes answer through these. `listTables(pool, appId)` is unchanged and stays the server's own whole read (design checks, the member's context).
- Forms: `listForms` and `listAppForms` leave out a table the person may not view (the first answers `not_found` through `resolveTableContext` already). `readForm` gains an option, `{ whole?: boolean }`: by default its `form.fields` has no entry of a hidden field and its `table` is `seenTable`'s; the form's own saves read it whole. `formValues` gains a last parameter, `writer: { hidden: ReadonlySet<string>; readOnly: ReadonlySet<string> }` (empty sets when not given): the form's inputs are its entries on fields the writer receives; a value for anything else is `NOT_ON_FORM`; required is not asked of a read-only field; and the extra messages of a refused save come from `validateRecordInput` run over the fields the writer receives with their read-only fields, so they are the store's words. `createThroughForm` hands the form's hidden defaults to the store as `opts.set` (they are the designer's values, and are saved whether or not the writer sees their fields) and everything else as input.
- Reports: `listReports`, `listAppReports` and `readHome` keep only what `mayRun` allows; a summary's `uses` and a list's `columns` name only fields the reader receives. `readReport` and `storedReport` (which `runReport` and `exportReport` start from) answer `notFound()` when `mayRun` is false, after the report is found and before anything of it is read; `readReport`'s answer is `seenReport`'s body with `seenTable`'s table. A run needs no change: the store reads under `view`, drops the columns it cannot read and totals what the reader may see. `exportReport` asks for `export` after `storedReport` and answers `forbidden` `ROLE_MESSAGES.cantExport` without it. `readHome`'s `version` is the stored one whatever is left out.
- Files: the upload route allows a person whose `add` decision or whose `change` decision is allowed and in that decision's terms may write the field (not hidden, not read-only); otherwise `forbidden` with `cantChange` when they may do neither, `not_found` for the field as today. `GET /api/tables/:tableId/files/count` still needs `design`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/role-reads.test.ts
import type { TableDef } from '@shortline/shared';
import { saveHome } from '../src/apps/home.js';
import { createForm } from '../src/forms/service.js';
import { createReport } from '../src/reports/service.js';
import { createRole } from '../src/roles/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { buildCrew } from './crew.js';
import { jpeg, upload } from './files.js';
import { entry } from './hauling.js';
import { trackHarnesses } from './harness.js';
import { list, summary } from './reporting.js';

const makeHarness = trackHarnesses();
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

/** The crew's app with the foreman's reports and a form, the first three reports on the home page. */
async function setup() {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const { f } = w;
  const wo = w.workOrders.id;
  const make = (body: object) => createReport(w.h.pool, w.store, w.ctx, wo, body).then((r) => r.id);
  const byMachine = await make({ name: 'Open work orders by machine', ...summary({ filter: { match: 'all', conditions: [{ fieldId: f.status, op: 'isNot', value: 'Done' }] },
    groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [] }) });
  const shows = await make({ name: 'Work orders', ...list({ columns: [f.title, f.cost, f.due], sort: [{ fieldId: f.title, dir: 'asc' }] }) });
  const byCost = await make({ name: 'Dearest first', ...list({ columns: [f.title], sort: [{ fieldId: f.cost, dir: 'desc' }] }) });
  const costs = await make({ name: 'Costs by machine', ...summary({ groups: [{ fieldId: f.machine, bucket: null, dir: 'asc' }], values: [{ fieldId: f.cost, fn: 'sum' }] }) });
  const onlyCost = await make({ name: 'Costs', ...list({ columns: [f.cost] }) });
  await saveHome(w.h.pool, w.ctx, { reportIds: [costs, byMachine, shows], version: 1 });
  const form = (await createForm(w.h.pool, w.store, w.ctx, wo, { name: 'New job', fields: [entry(f.title, { required: true }), entry(f.cost), entry(f.due),
    entry(f.status, { hidden: true, default: 'Open' })] })).id;
  return { k, w, f, wo, r: { byMachine, shows, byCost, costs, onlyCost }, form };
}

test('a hidden field is in no answer: records, table definitions, forms, reports, the home list, an exported file, or a message', async () => {
  const { k, w, f, wo, r, form } = await setup();
  const miguel = k.as(k.people.miguel);
  const secret = [f.cost, f.doubled, k.totalCost, 'Cost', 'Doubled', '1250.5'];   // ids, names and a value; none is text an id could hold by chance
  const urls = [`/api/apps/${w.appId}/tables`, `/api/tables/${wo}`, `/api/tables/${w.equipment.id}`, `/api/tables/${wo}/records?limit=200`, `/api/tables/${wo}/records/${k.o.leak.id}`,
    `/api/tables/${w.equipment.id}/records`, `/api/apps/${w.appId}/forms`, `/api/tables/${wo}/forms`, `/api/forms/${form}`, `/api/apps/${w.appId}/reports`, `/api/tables/${wo}/reports`,
    `/api/apps/${w.appId}/home`, `/api/reports/${r.byMachine}`, `/api/reports/${r.byMachine}/run`, `/api/reports/${r.shows}`, `/api/reports/${r.shows}/run`,
    `/api/reports/${r.shows}/export?format=csv`, `/api/apps/${w.appId}/people`];
  for (const url of urls) {
    const res = await miguel('GET', url);
    expect([url, res.statusCode]).toEqual([url, 200]);
    for (const word of secret) expect([url, word, res.body.includes(word)]).toEqual([url, word, false]);
  }
  // What he does receive: the table with his rights, and the report that showed Cost without it.
  const table = (await miguel('GET', `/api/tables/${wo}`)).json() as TableDef;
  expect(table.fields.map((x) => x.name)).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Done', 'Make', 'Assigned To']);
  expect(table.access).toEqual({ design: false, add: false, change: true, delete: false, export: true, readOnly: [f.due] });
  expect((await miguel('GET', `/api/tables/${w.equipment.id}`)).json().access).toEqual({ design: false, add: false, change: false, delete: false, export: false, readOnly: [] });
  expect((await k.as(w)('GET', `/api/tables/${wo}`)).json().access).toEqual({ design: true, add: true, change: true, delete: true, export: true, readOnly: [] });
  expect((await miguel('GET', `/api/reports/${r.shows}`)).json().report.columns).toEqual([f.title, f.due]);
  expect((await miguel('GET', `/api/reports/${r.shows}/run`)).json().columns).toEqual([f.title, f.due]);
  expect((await miguel('GET', `/api/forms/${form}`)).json().form.fields.map((e: { fieldId: string }) => e.fieldId)).toEqual([f.title, f.due, f.status]);
  // A report that sorts or totals by Cost, or shows nothing else, does not exist for him: not in a list, on the home page or at its address.
  const listed = (await miguel('GET', `/api/apps/${w.appId}/reports`)).json().map((x: { name: string }) => x.name);
  expect(listed).toEqual(['Open work orders by machine', 'Work orders']);
  expect((await miguel('GET', `/api/apps/${w.appId}/home`)).json()).toEqual({ reportIds: [r.byMachine, r.shows], version: 2 });
  for (const id of [r.byCost, r.costs, r.onlyCost]) {
    for (const tail of ['', '/run', '/export?format=csv']) expect([tail, (await miguel('GET', `/api/reports/${id}${tail}`)).json()]).toEqual([tail, NOT_FOUND]);
  }
  // A value sent for a hidden field is answered as one for a field that does not exist.
  const sent = async (fieldId: string) => (await miguel('PATCH', `/api/tables/${wo}/records/${k.o.leak.id}`, { version: 1, values: { [fieldId]: 5 } })).json();
  expect(await sent(f.cost)).toEqual({ error: { code: 'invalid', message: 'Some fields need attention', fields: { [f.cost]: 'Unknown field' } } });
  expect((await sent('00000000-0000-4000-8000-000000000000')).error.fields).toEqual({ '00000000-0000-4000-8000-000000000000': 'Unknown field' });
  // Office sees all of it.
  expect((await k.as(k.people.rosa)('GET', `/api/apps/${w.appId}/reports`)).json()).toHaveLength(5);
  expect((await k.as(k.people.rosa)('GET', `/api/tables/${wo}`)).json().fields.map((x: { name: string }) => x.name)).toContain('Cost');
});

test('the same report gives each person the totals of the records they may see, in a run, a page, an export and a rollup', async () => {
  const { k, w, f, r } = await setup();
  const run = async (who: Parameters<typeof k.as>[0], id: string) => (await k.as(who)('GET', `/api/reports/${id}/run`)).json();
  const groups = async (who: Parameters<typeof k.as>[0], id: string) => {
    const res = await run(who, id);
    return [res.total.count, ...res.groups.map((g: { label: string; count: number; values: string[] }) => [g.label, g.count, ...g.values])];
  };
  // Open work orders by machine: Miguel has two on the JD, Dana one on the Kubota, Rosa and the owner all three.
  expect(await groups(k.people.miguel, r.byMachine)).toEqual([2, ['JD 8245R', 2]]);
  expect(await groups(k.people.dana, r.byMachine)).toEqual([1, ['Kubota M7', 1]]);
  for (const who of [k.people.rosa, w]) expect(await groups(who, r.byMachine)).toEqual([3, ['JD 8245R', 2], ['Kubota M7', 1]]);
  // Costs by machine, which only Office and the owner may run: every record's cost.
  expect(await groups(k.people.rosa, r.costs)).toEqual([4, ['JD 8245R', 2, '1550.5'], ['Kubota M7', 2, '400.1']]);
  // A list: his two, and a file of exactly those.
  const page = await run(k.people.miguel, r.shows);
  expect([page.total, page.records.map((x: { values: Record<string, unknown> }) => x.values[f.title])]).toEqual([2, ['Hydraulic leak', 'Replace filter']]);
  const csv = (await k.as(k.people.miguel)('GET', `/api/reports/${r.shows}/export?format=csv`)).body;
  expect(csv).toBe('﻿Title,Due\r\nHydraulic leak,2026-12-10\r\nReplace filter,2026-12-20\r\n');
  expect((await k.as(k.people.rosa)('GET', `/api/reports/${r.shows}/export?format=csv`)).body.split('\r\n')).toHaveLength(6);
  // A rollup is worked out over the records its reader may see: a count of work orders on each machine.
  const count = (await k.as(w)('POST', `/api/tables/${w.equipment.id}/fields`, { name: 'Jobs', type: 'rollup',
    config: { childTableId: w.workOrders.id, linkFieldId: f.machine, fn: 'count', targetFieldId: null } })).json().id as string;
  const jobs = async (who: Parameters<typeof k.as>[0]) => Object.fromEntries((await k.as(who)('GET', `/api/tables/${w.equipment.id}/records`)).json().items
    .map((x: { label: string; values: Record<string, unknown> }) => [x.label, x.values[count]]));
  expect(await jobs(k.people.miguel)).toEqual({ 'JD 8245R': 2, 'Kubota M7': 0, 'Case 340': 0 });
  expect(await jobs(k.people.dana)).toEqual({ 'JD 8245R': 0, 'Kubota M7': 1, 'Case 340': 0 });
  expect(await jobs(k.people.rosa)).toEqual({ 'JD 8245R': 2, 'Kubota M7': 2, 'Case 340': 0 });
});

test('a table a role does not name is absent everywhere, as the far end of a link too; a hidden record-name field names records by their number', async () => {
  const { k, w, f, wo } = await setup();
  const only = await createRole(w.h.pool, w.ctx, { name: 'Counter', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: {}, records: null } } });
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: only.id });
  const counter = k.as(k.people.nobody);
  expect((await counter('GET', `/api/apps/${w.appId}/tables`)).json().map((t: TableDef) => t.name)).toEqual(['Work Orders']);
  // No link to Equipment, and no lookup through it.
  const table = (await counter('GET', `/api/tables/${wo}`)).json() as TableDef;
  expect(table.fields.map((x) => x.name)).toEqual(['Title', 'Status', 'Due', 'Cost', 'Done', 'Doubled', 'Assigned To']);
  const leak = (await counter('GET', `/api/tables/${wo}/records/${k.o.leak.id}`)).json();
  expect([Object.keys(leak.values).includes(f.machine), Object.keys(leak.values).includes(f.machineMake)]).toEqual([false, false]);
  for (const url of [`/api/tables/${w.equipment.id}`, `/api/tables/${w.equipment.id}/records`, `/api/tables/${w.equipment.id}/records/${w.m.jd.id}`]) {
    expect([url, (await counter('GET', url)).json()]).toEqual([url, NOT_FOUND]);
  }
  expect((await counter('GET', `/api/tables/${wo}/records?linkField=${f.machine}&linkedTo=${w.m.jd.id}`)).json().error.message).toBe("Can't list records by that field");
  // Another role sees Equipment without its Name: every machine is named by its number, in the link and in a group.
  const noName = await createRole(w.h.pool, w.ctx, { name: 'Nameless', tables: { [wo]: { add: false, change: false, delete: false, export: true, fields: {}, records: null },
    [w.equipment.id]: { add: false, change: false, delete: false, export: true, fields: { [f.name]: 'hidden' }, records: null } } });
  await setMemberRole(w.h.pool, w.ctx, k.people.nobody.userId, { role: noName.id });
  expect((await counter('GET', `/api/tables/${wo}/records/${k.o.leak.id}`)).json().values[f.machine]).toEqual({ id: w.m.jd.id, label: `Record ${w.m.jd.id}` });
  expect((await counter('GET', `/api/tables/${w.equipment.id}`)).json().labelFieldId).toBeNull();
});

test('forms and files under a role: a form saves its hidden defaults whatever its writer sees, read-only is refused in the store\'s words, and a role that only adds can attach', async () => {
  const { k, w, f, wo, form } = await setup();
  const crew = k.roles.crew;
  const add = (await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, tables: { ...crew.tables,
    [wo]: { ...crew.tables[wo]!, add: true, change: false, fields: { [f.cost]: 'hidden', [f.due]: 'readOnly', [f.status]: 'hidden' } } } })).json();
  expect(add.version).toBe(2);
  const miguel = k.as(k.people.miguel);
  // Status is hidden from him and the form fills it; Assigned To is his by the rule.
  const made = await miguel('POST', `/api/forms/${form}/records`, { values: { [f.title]: 'Belt' } });
  expect(made.statusCode).toBe(201);
  const whole = await w.store.get(w.ctx, w.workOrders, made.json().id as string);
  expect([whole.values[f.status], whole.values[k.assigned]]).toEqual(['Open', { id: k.people.miguel.userId, label: 'Miguel Ortiz' }]);
  // Values for a field he cannot see, and for one he cannot change, each in the words the store uses.
  const refused = await miguel('POST', `/api/forms/${form}/records`, { values: { [f.cost]: 5, [f.due]: '2027-01-01' } });
  expect([refused.statusCode, refused.json().error.fields]).toEqual([422, { [f.cost]: 'This field is not on this form', [f.title]: 'This field is required', [f.due]: "You can't change this field" }]);
  // An attachment field: he may add records, so he may upload to it; Dana's role is the same role.
  const photos = (await k.as(w)('POST', `/api/tables/${wo}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  expect((await upload(w.h, k.people.miguel.cookie, wo, photos, { name: 'belt.jpg', bytes: jpeg() })).statusCode).toBe(201);
  // A role that may neither add nor change is refused before the file is read.
  await k.as(w)('PATCH', `/api/roles/${crew.id}`, { ...crew, version: 2, tables: { ...crew.tables, [wo]: { ...crew.tables[wo]!, add: false, change: false } } });
  const closed = await upload(w.h, k.people.miguel.cookie, wo, photos, { name: 'belt.jpg', bytes: jpeg() });
  expect([closed.statusCode, closed.json().error.message]).toEqual([403, "Your role can't change records in this table."]);
  // Equipment is view only for him: no upload there, and no export of its reports.
  const eqReport = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [f.name] }) });
  expect((await miguel('GET', `/api/reports/${eqReport.id}/run`)).statusCode).toBe(200);
  const noExport = await miguel('GET', `/api/reports/${eqReport.id}/export?format=csv`);
  expect([noExport.statusCode, noExport.json(), noExport.headers['content-disposition']]).toEqual([403, { error: { code: 'forbidden', message: "Your role can't export or print this table's reports." } }, undefined]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- role-reads`
Expected: FAIL, cannot find module `../src/access/seen.js`; with it stubbed, the first test fails at `/api/apps/<id>/tables`, whose body holds the id of Cost.

- [ ] **Step 3: Write `seen.ts`; answer tables, forms, reports and the home list through it; hand a form's hidden defaults to the store as `set`; ask for `export`; let an upload be an add or a change**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `reports.access.test.ts` pins the first decision each report call asks for, which is unchanged (`view` of the table, then the rest); `form-records.test.ts` calls `formValues` with five arguments, which still means a writer who sees and may change everything.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a person is told only what they may see: table definitions, forms, reports, the home list and files follow their role, and exporting is a right"
```

---

### Task 10 (W): Design controls for designers only, and a person's rights on every page

**Files:**
- Create: `web/src/access.ts`, `web/src/access.test.ts`
- Modify: `web/src/apps/AppPage.tsx`, `web/src/apps/HomeTiles.tsx`, `web/src/apps/HomeChooser.tsx`, `web/src/apps/AppListPage.tsx`, `web/src/tables/TablePage.tsx`, `web/src/tables/RecordGrid.tsx`, `web/src/tables/RecordPage.tsx`, `web/src/tables/LinkedRecords.tsx`, `web/src/forms/FormsSection.tsx`, `web/src/forms/FormEditor.tsx`, `web/src/forms/FormPage.tsx`, `web/src/forms/FormFields.tsx`, `web/src/reports/ReportsSection.tsx`, `web/src/reports/ReportPage.tsx`, `web/src/reports/ReportDesigner.tsx`, `web/src/reports/PrintView.tsx`, `web/src/styles.css`
- Modify (expectations change): `web/src/apps/AppListPage.test.tsx`, where a member with no apps is shown `"You don't have access to any apps yet. Ask the account owner to add you as an admin."`: the text is now `NO_APPS_MEMBER`. No other existing expectation changes: every fixture table has no `access`, which reads as every right.
- Test: `web/src/access.test.ts`; added tests in the test file of each page above

**Interfaces:**
- Consumes: `TableRights`, `AppDef.role`, `ROLE_MESSAGES` (Task 1); the changed answers of the contract (a table with `access`; lists already cut by the server); `NotFound` (`web/src/tables/TablePage.tsx`).
- Produces: `rightsOf`, `mayDesign`, `FULL_RIGHTS` (as declared under "Shared Types").
- The rule every page follows: a control is drawn only for someone who may use it, and is never drawn disabled for lack of a right. The server is what refuses; the page only does not offer.
  - **App page.** When the app's tables answer `not_found` (the reader holds no place in it, or it is gone) the page is `NotFound` with `what="app"`, back to the app list, where today it shows the server's two words as an alert. For a member (`mayDesign(app)` false): the name is a plain heading, and there is no `New table`, no `Delete app`, no `Choose reports` and no invitation to choose (`HomeTiles` takes `design`); the Forms list keeps only forms of tables the person may add to (`rightsOf(table).add`, from the tables read). For a designer two links join the title row: `Roles` (`/apps/:appId/roles`) and `People` (`/apps/:appId/people`).
  - **Table page.** Without `design`: the name is a plain heading, and there is no `Add field`, no `Delete table`, no field menu on any grid header, no `Edit`, `Delete` or `New form` in Forms, no `Edit`, `Delete` or `New report` in Reports. `New record`, `Fill in` and a linked list's `Add <table> record` need `add`. A grid cell is an editor only with `change` and when its field is not in `readOnly`; otherwise it is the value as text, as a calculated cell is.
  - **Record page.** A read-only field is drawn as a calculated one is (its label and an `output`). Without `change` there is no `Save` and `READ_ONLY_NOTE` stands above the fields; without `delete` there is no `Delete`. `/tables/:tableId/records/new` without `add` shows `ROLE_MESSAGES.cantAdd` and a link back, and sends nothing. The default form of a new record leaves read-only fields out.
  - **Forms.** A form's page draws an entry whose field is read-only as a line (when changing a record) and leaves it out of a new entry; changing a record through a form without `change`, and a new entry without `add`, say `cantChange` or `cantAdd` instead of the form.
  - **Report page.** `Edit report` needs `design` of the report's table; the `Export` group and `Print` need `export`. The print view of a list without `export` shows `ROLE_MESSAGES.cantExport` and reads no page.
  - **Designer pages** (`/tables/:tableId/forms/new`, `/forms/:formId/edit`, `/tables/:tableId/reports/new`, `/reports/:reportId/edit`, `/apps/:appId/home`): for someone who may not design they draw `NotFound` (`what` `page`, back to the app list) once the table or the apps have been read, and send no save.
  - **A role changed under an open page** needs nothing new: a refused save is `forbidden` with the role's words, which `saveFailure` sorts as `refused`; the page shows `Not saved. <words>` with `Try again`, keeps every typed value, and after a second refusal offers the `Reload` that reads the table (and so the person's rights) again.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/access.test.ts
import type { TableDef } from '@shortline/shared';
import { FULL_RIGHTS, mayDesign, rightsOf } from './access';

test('a table read without rights means every right; an app without a role means a designer', () => {
  const table: TableDef = { id: 't1', appId: 'app1', name: 'Tractors', labelFieldId: null, fields: [] };
  expect(FULL_RIGHTS).toEqual({ design: true, add: true, change: true, delete: true, export: true, readOnly: [] });
  expect(rightsOf(table)).toEqual(FULL_RIGHTS);
  const crew = { design: false, add: false, change: true, delete: false, export: true, readOnly: ['f_year'] };
  expect(rightsOf({ ...table, access: crew })).toEqual(crew);
  expect([mayDesign(undefined), mayDesign({ id: 'a', name: 'Shop' }), mayDesign({ id: 'a', name: 'Shop', role: 'owner' }), mayDesign({ id: 'a', name: 'Shop', role: 'admin' }),
    mayDesign({ id: 'a', name: 'Shop', role: 'member' })]).toEqual([true, true, true, true, false]);
});
```

```tsx
// web/src/tables/TablePage.test.tsx (added)
const CREW = { design: false, add: false, change: true, delete: false, export: true, readOnly: [YEAR_ID] };
const crewBase = { ...base, 'GET /api/tables/t1': { body: { ...table, access: CREW } }, 'GET /api/tables/t1/reports': { body: [{ id: 'rep1', tableId: 't1', name: 'By year', kind: 'list', columns: [YEAR_ID], uses: [] }] } };

test('a role holder sees the records and none of the design controls; a cell is an editor only where the role lets it change', async () => {
  mockApi(crewBase);
  renderApp(<App />, '/tables/t1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Tractors' })).toBeInTheDocument();
  expect(await screen.findByLabelText('Name for record 1')).toHaveValue('Tractor 1');
  // Year is read-only for the role: its value is text, as a calculated field's is.
  expect(screen.queryByLabelText('Year for record 1')).toBeNull();
  expect(screen.getByRole('cell', { name: '2001' })).toBeInTheDocument();
  for (const name of ['Rename table Tractors', 'Add field', 'New record', 'Delete table', 'Field options for Name', 'Field options for Year']) {
    expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
  }
  // Forms and reports are there to use, not to change.
  const reports = await screen.findByRole('region', { name: 'Reports' });
  expect(await within(reports).findByRole('link', { name: 'Open By year' })).toBeInTheDocument();
  for (const name of ['Edit By year', 'New report']) expect(within(reports).queryByRole('link', { name })).toBeNull();
  expect(within(reports).queryByRole('button', { name: 'Delete By year' })).toBeNull();
  const forms = screen.getByRole('region', { name: 'Forms' });
  expect([within(forms).queryByRole('link', { name: 'Fill in All fields' }), within(forms).queryByRole('link', { name: 'New form' })]).toEqual([null, null]);
});

test('with every right but design, records are added and changed and the table is not', async () => {
  mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, add: true, delete: true, readOnly: [] } } } });
  renderApp(<App />, '/tables/t1');
  expect(await screen.findByRole('button', { name: 'New record' })).toBeInTheDocument();
  expect(await screen.findByLabelText('Year for record 1')).toHaveValue('2001');
  expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added)
const CREW = { design: false, add: false, change: true, delete: false, export: true, readOnly: [YEAR_ID] };
const crewBase = { ...base, 'GET /api/tables/t1': { body: { ...table, access: CREW } }, 'GET /api/apps/app1/tables': { body: [{ ...table, access: CREW }] } };

test('a record under a role: a read-only field is shown and not typed in, and there is no Delete', async () => {
  mockApi(crewBase);
  renderApp(<App />, '/tables/t1/records/r1');
  expect(await screen.findByLabelText('Name')).toHaveValue('Tractor 1');
  const year = screen.getByLabelText('Year');
  expect([year.tagName, year.textContent]).toEqual(['OUTPUT', '2001']);
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
});

test('a role that may only view: every field is shown, nothing can be saved, and the page says why', async () => {
  mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, change: false, readOnly: [] } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
  expect(screen.getByLabelText('Name').tagName).toBe('OUTPUT');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('a save the role no longer allows says so and keeps what was typed; after the second refusal Reload reads the rights again', async () => {
  const refused = { status: 403, body: { error: { code: 'forbidden', message: "Your role can't change records in this table." } } };
  mockApi({ ...crewBase, 'PATCH /api/tables/t1/records/r1': refused });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.clear(name);
  await user.type(name, 'Tractor one');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent("Not saved. Your role can't change records in this table.");
  expect(name).toHaveValue('Tractor one');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('button', { name: 'Reload' });
  expect(screen.getByLabelText('Name')).toHaveValue('Tractor one');
  // The reload brings the table as the role now has it: view only, showing the record as it is saved.
  mockApi({ ...crewBase, 'GET /api/tables/t1': { body: { ...table, access: { ...CREW, change: false, readOnly: [] } } } });
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  expect(await screen.findByText('Your role can view this record but not change it.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('the page for a new record without the right to add says so and sends nothing', async () => {
  mockApi(crewBase);
  renderApp(<App />, '/tables/t1/records/new');
  expect(await screen.findByText("Your role can't add records to this table.")).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Tractors' })).toHaveAttribute('href', '/tables/t1');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});
```

```tsx
// web/src/apps/AppPage.test.tsx (added)
test('a role holder opens the app without any way to change it; a designer has Roles and People', async () => {
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
    'GET /api/apps/app1/reports': { body: [] } });
  const first = renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Tractors' })).toBeInTheDocument();
  for (const name of ['Rename app Shop', 'New table', 'Delete app']) expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
  for (const name of ['Choose reports', 'Roles', 'People']) expect([name, screen.queryByRole('link', { name })]).toEqual([name, null]);
  expect(screen.queryByText('Choose reports to show here.')).toBeNull();
  first.unmount();
  mockApi({ ...base, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
    'GET /api/apps/app1/reports': { body: [] } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'Roles' })).toHaveAttribute('href', '/apps/app1/roles');
  expect(screen.getByRole('link', { name: 'People' })).toHaveAttribute('href', '/apps/app1/people');
  expect(screen.getByRole('button', { name: 'New table' })).toBeInTheDocument();
});
```

Added tests, each in its file's own style:

- `AppPage.test.tsx`: `an app that is not there for its reader says so and links back to the app list` (`GET /api/apps/app1/tables` answering 404 `Not found` draws `This app doesn't exist or you don't have access to it.` and `Back to your apps`, and no `New table`).
- `ReportPage.test.tsx`: `a role holder runs a report and cannot change it; Export and Print are there only with the right to export` (with `access.design` false there is no link `Edit report`; with `export` false there is no group `Export` and no `Print`; with `export` true both are there).
- `PrintView.test.tsx`: `without the right to export, the print view says so and reads no page` (the alert is `Your role can't export or print this table's reports.`, no request to `/run` is made, `window.print` is not called).
- `ReportsSection.test.tsx`, `FormsSection.test.tsx` (the forms' tests are in `FormEditor.test.tsx`'s neighbour file where `FormsSection` is tested today): `only Open is offered to someone who may not design`, and `Fill in is offered only with the right to add`.
- `LinkedRecords.test.tsx`: `Add <table> record is offered only where the role may add to that table` (two child tables, one with `access.add` false).
- `FormEditor.test.tsx`, `ReportDesigner.test.tsx`, `HomeChooser.test.tsx`: `a designer page drawn for someone who may not design says the page does not exist, and no save can be sent` (the table read with `access.design` false, or the app with `role: 'member'`).
- `FormEdit.test.tsx`, `FormEntry.test.tsx`: `a field the role may not change is a line on a saved record's form and is left out of a new entry`.
- `HomeTiles.test.tsx`: `nothing invites a role holder to choose reports` (with `design` false and no chosen reports the region is empty; with tiles, they are drawn and there is no `Choose reports`).

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- access TablePage RecordPage AppPage`
Expected: FAIL: `web/src/access.ts` is not there; in `TablePage.test.tsx` the button `Rename table Tractors` is found where none is expected.

- [ ] **Step 3: Write `access.ts`; draw each page's controls by the rights its table and app carry**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS; the one changed expectation is the app list's sentence for a member with no apps.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: every page offers only what its reader's role allows, and the design controls only to designers"
```

---

### Task 11 (W): The Roles page and the role editor

**Files:**
- Create: `web/src/roles/api.ts`, `web/src/roles/RolesPage.tsx`, `web/src/roles/RoleEditor.tsx`, `web/src/roles/fixtures.ts`, `web/src/roles/RolesPage.test.tsx`, `web/src/roles/RoleEditor.test.tsx`
- Modify: `web/src/App.tsx` (the routes `/apps/:appId/roles`, `/apps/:appId/roles/new`, `/roles/:roleId/edit`), `web/src/styles.css`
- Test: `web/src/roles/RolesPage.test.tsx`, `web/src/roles/RoleEditor.test.tsx`

**Interfaces:**
- Consumes: the roles routes of the contract; `checkRole`, `hiddenBy`, `ruleFields`, `fillsOf`, `ROLE_MESSAGES` (Task 1), so the editor shows what follows from a choice before it is saved; `FilterBuilder` with `legend`, `emptyHint` and `offer`, and `AppScope` (Task 4); `fetchAppTables`, `fetchAppReports`; `useLeaveGuard`, `useBarPadding` (`web/src/forms/FormEditor.tsx`), `holdProps`, `ConfirmDialog`, `NotFound`, `mayDesign`.
- Produces:

```ts
// web/src/roles/api.ts
export const rolesKey = (appId: string) => ['roles', appId] as const;
export const roleKey = (roleId: string) => ['role', roleId] as const;
export const fetchRoles = (appId: string) => api<RoleSummary[]>('GET', `/api/apps/${seg(appId)}/roles`);
export const fetchRole = (roleId: string) => api<RoleDef>('GET', `/api/roles/${seg(roleId)}`);
export const createRole = (appId: string, input: RoleInput) => api<RoleDef>('POST', `/api/apps/${seg(appId)}/roles`, input);
export const updateRole = (roleId: string, input: RoleInput & { version: number }) => api<RoleDef>('PATCH', `/api/roles/${seg(roleId)}`, input);
export const deleteRole = (roleId: string) => api<void>('DELETE', `/api/roles/${seg(roleId)}`);
/** After a role is saved or deleted: the app's roles, its members and every role as read are fetched again where shown. */
export function refreshRoles(queryClient: QueryClient, appId: string): Promise<unknown>;
```

- **The Roles page** (`/apps/:appId/roles`, heading `Roles`, back link `Back to <app>`): the built-in `App admin` first, as a line that cannot be changed (`Can change everything in this app. Given on the People page.`); then each role by the order the server gives: its name, `peopleText(people)`, and `Edit` (a link named `Edit <role>`), `See the app as this role` (Task 15 gives it its action; here it is not drawn) and `Delete` (a button named `Delete <role>`); then the links `New role` and `People`. Delete asks with `deleteRoleQuestion(name, people)` in a `ConfirmDialog`; after it the list is read again and focus goes to the page's heading. With no roles: `noRolesText`. Reading again after a failure keeps the list on screen under a held `Try again`, as `ReportsSection` does. For someone who may not design: `NotFound`.
- **The role editor** (`/apps/:appId/roles/new`, `/roles/:roleId/edit`; heading `New role` or the role's name; back link `Back to roles`). It reads the role (when changing one), the app's tables (`fetchAppTables`, whole for a designer) and the app's reports, and is wrapped in `AppScope`. One column:
  - `Role name` (a `TextField`), then `ROLE_HINT`.
  - One `fieldset` for each table, by name, its legend the table's name, opening with the tick `Can open this table`. Unticked, the part holds nothing else. Ticked:
    - **What people may do** (a group): the ticks `Add records`, `Change records`, `Delete records`, `Export and print`; `DELETE_HINT` beside Delete when it is ticked and a field of the table is hidden.
    - **Fields** (a list): each field, in position order, a line with its name and one `select` named by the field (`Shown`, `Read-only`, `Hidden`; a lookup, rollup or formula has no `Read-only`). A field hidden only by what follows (`hiddenBy` on the role as it stands) has its select held on `Hidden`; under the list `alsoHiddenText(names)` names those fields, `namedByNumberText(field)` says so when the table's record-name field is hidden, and `reportsLostText(names)` names the table's reports that use a hidden field. The field message of the server, or of `checkRole` run in the page, stands under its line.
    - **Which records** : `FilterBuilder` with `legend="Which records"`, `emptyHint={RULE_NONE}`, `offer` keeping `ruleFields(table)` that are not hidden, the rule as its filter and the problems of `tables.<id>.records` and `.records.<n>` as `filter` and `filter.<n>`; under it `fillsText(name)` for each field `fillsOf` gives.
  - With no tables: `NO_TABLES`.
  - A sticky bar (`useBarPadding`): `Save`, held while a save is out with `SAVING_ROLE` in its status line, and the alert of the last failure. `Save` first runs `checkRole` in the page: with problems nothing is sent, each is shown at its part and focus goes to the first control with one. A save answered with field messages shows them the same way; `conflict` with `ROLE_MESSAGES.changed` offers `Save over their changes` (which reads the role's version again and saves from it); a name that is taken shows under `Role name`; any other failure is `Not saved. <message>` with `Try again`. After a save the page goes to `/apps/:appId/roles`, which puts focus on its heading. Leaving with changes asks `LEAVE_ROLE`.
  - What is sent is `RoleInput`: only ticked tables, each `{ add, change, delete, export, fields, records }` with `fields` holding only `readOnly` and `hidden` choices and `records` null for no conditions.
- At 360 px every select and tick is a full-width line at least `var(--tap)` tall; a field's name wraps above its select; nothing scrolls sideways.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/roles/fixtures.ts — Work Orders and Equipment as a designer reads them, and Shop crew
export const WO = 't-wo'; export const EQ = 't-eq';
export const F = { title: 'f-title', machine: 'f-machine', status: 'f-status', due: 'f-due', cost: 'f-cost', doubled: 'f-doubled', assigned: 'f-assigned', name: 'f-name', total: 'f-total' };
export const workOrders: TableDef;   // Title (text, required), Equipment (link to EQ), Status (choice Open, Waiting, Done), Due (date), Cost (number), Doubled (formula [Cost] * 2), Assigned To (person)
export const machines: TableDef;     // Name (text), Total cost (rollup: sum of Work Orders' Cost by Equipment)
export const people = [{ userId: 'u-dana', name: 'Dana Reyes' }, { userId: 'u-miguel', name: 'Miguel Ortiz' }];
export const shopCrew: RoleDef = { id: 'role1', appId: 'app1', version: 3, name: 'Shop crew', tables: {
  [WO]: { add: false, change: true, delete: false, export: true, fields: { [F.cost]: 'hidden', [F.due]: 'readOnly' },
    records: { match: 'all', conditions: [{ fieldId: F.assigned, op: 'isMe', value: null }] } },
  [EQ]: { add: false, change: false, delete: false, export: false, fields: {}, records: null } } };
export const roleRoutes = { 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'owner' }] },
  'GET /api/apps/app1/tables': { body: [machines, workOrders] }, 'GET /api/apps/app1/reports': { body: [
    { id: 'rep1', tableId: WO, tableName: 'Work Orders', name: 'Costs by machine', kind: 'summary', columns: [], uses: [F.machine, F.cost] },
    { id: 'rep2', tableId: WO, tableName: 'Work Orders', name: 'Open work orders', kind: 'list', columns: [F.title], uses: [F.status] }] },
  'GET /api/apps/app1/people': { body: people }, 'GET /api/roles/role1': { body: shopCrew },
  'GET /api/apps/app1/roles': { body: [{ id: 'role2', name: 'Office', people: 1 }, { id: 'role1', name: 'Shop crew', people: 3 }] } };
```

```tsx
// web/src/roles/RoleEditor.test.tsx
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiHolding, renderApp } from '../test-utils';
import { EQ, F, WO, roleRoutes, shopCrew } from './fixtures';

const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
const part = (name: string) => screen.getByRole('group', { name, exact: true });
const how = (table: string, field: string) => within(part(table)).getByLabelText(field, { exact: true });

test('a role opens as it is stored: each table with its rights, each field as shown, read-only or hidden, and its rule', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  expect(await screen.findByRole('heading', { level: 1, name: 'Shop crew' })).toBeInTheDocument();
  expect(screen.getByLabelText('Role name')).toHaveValue('Shop crew');
  const wo = part('Work Orders');
  expect(within(wo).getByLabelText('Can open this table')).toBeChecked();
  expect(['Add records', 'Change records', 'Delete records', 'Export and print'].map((n) => (within(wo).getByLabelText(n) as HTMLInputElement).checked)).toEqual([false, true, false, true]);
  expect(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Doubled', 'Assigned To'].map((n) => (how('Work Orders', n) as HTMLSelectElement).value))
    .toEqual(['shown', 'shown', 'shown', 'readOnly', 'hidden', 'hidden', 'shown']);
  // Doubled reads Cost: it is hidden with it, held so, and the page says why; so is what the role loses.
  expect(how('Work Orders', 'Doubled')).toHaveAttribute('aria-disabled', 'true');
  expect(within(wo).getByText('Also hidden, because they read a hidden field or a table this role can\'t open: Doubled.')).toBeInTheDocument();
  expect(within(wo).getByText('People with this role will not see these reports, which use a hidden field: Costs by machine.')).toBeInTheDocument();
  expect([...how('Work Orders', 'Doubled').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Shown', 'Hidden']);
  const rule = within(wo).getByRole('group', { name: 'Which records' });
  expect(within(rule).getByLabelText('Field')).toHaveValue(F.assigned);
  expect(within(rule).getByLabelText('Condition')).toHaveValue('isMe');
  // A rule may not use what the role hides, nor a calculated field: neither is offered.
  expect([...within(rule).getByLabelText('Field').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Assigned To']);
  expect(within(wo).getByText('A new record is given its maker in Assigned To when they set no one.')).toBeInTheDocument();
  // Equipment: opened and nothing more; its rollup of Cost is hidden with Cost.
  expect(within(part('Equipment')).getByText(/Also hidden.*: Total cost\.$/)).toBeInTheDocument();
  expect(within(part('Equipment')).getByText('No conditions: every record of this table.')).toBeInTheDocument();
});

test('what is saved is the role as chosen: only opened tables, only limited fields, a rule or none; then the Roles page', async () => {
  mockApi({ ...roleRoutes, 'PATCH /api/roles/role1': { body: { ...shopCrew, version: 4 } } });
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.selectOptions(how('Work Orders', 'Status'), 'Read-only');
  await user.selectOptions(how('Work Orders', 'Cost'), 'Shown');
  await user.click(within(part('Work Orders')).getByLabelText('Delete records'));
  await user.click(within(part('Equipment')).getByLabelText('Can open this table'));
  // Equipment closed: its part holds only the tick, and Work Orders' link to it follows.
  expect(within(part('Equipment')).queryByLabelText('Add records')).toBeNull();
  expect(within(part('Work Orders')).getByText(/Also hidden.*: Equipment\.$/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toEqual({ name: 'Shop crew', version: 3, tables: { [WO]: { add: false, change: true, delete: true, export: true,
    fields: { [F.due]: 'readOnly', [F.status]: 'readOnly' }, records: { match: 'all', conditions: [{ fieldId: F.assigned, op: 'isMe', value: null }] } } } });
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

test('a role nobody could use is not sent: each problem stands at its part, and focus goes to the first', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.selectOptions(how('Work Orders', 'Assigned To'), 'Hidden');       // the rule uses it
  await user.click(within(part('Work Orders')).getByLabelText('Add records'));
  await user.selectOptions(how('Work Orders', 'Title'), 'Read-only');          // required, and people add
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(how('Work Orders', 'Title')).toHaveAccessibleDescription('People with this role add records and this field is required, so it must be shown and not read-only');
  expect(within(part('Work Orders')).getByRole('group', { name: 'Condition 1' }))
    .toHaveAccessibleDescription("This role hides this field, so the rule can't use it. Show the field or change the rule.");
  expect(sent('PATCH')).toEqual([]);
  await vi.waitFor(() => expect(how('Work Orders', 'Title')).toHaveFocus());
});

test('while a save is out the page is held and says so; a save someone else got in before offers to save over theirs, losing nothing', async () => {
  const gate = mockApiHolding({ ...roleRoutes, 'PATCH /api/roles/role1': { status: 409, body: { error: { code: 'conflict', message: 'Someone else saved this role while you were changing it.' } } } }, 'PATCH /api/roles/role1');
  renderApp(<App />, '/roles/role1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Shop crew' });
  await user.clear(screen.getByLabelText('Role name'));
  await user.type(screen.getByLabelText('Role name'), 'Crew');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  expect([save.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', save]);
  expect(screen.getByText('Saving the role...')).toBeInTheDocument();
  expect(how('Work Orders', 'Status')).toHaveAttribute('aria-disabled', 'true');
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else saved this role while you were changing it.');
  expect(screen.getByLabelText('Role name')).toHaveValue('Crew');
  // Save over their changes reads the version again and sends the same role from it.
  mockApi({ ...roleRoutes, 'GET /api/roles/role1': { body: { ...shopCrew, version: 7, name: 'Theirs' } }, 'PATCH /api/roles/role1': { body: { ...shopCrew, version: 8, name: 'Crew' } } });
  await user.click(screen.getByRole('button', { name: 'Save over their changes' }));
  await waitFor(() => expect(sent('PATCH').at(-1)).toMatchObject({ name: 'Crew', version: 7 }));
});

test('a new role starts with no table opened, and a table opened starts with Export and print and nothing else', async () => {
  mockApi({ ...roleRoutes, 'POST /api/apps/app1/roles': { status: 201, body: { ...shopCrew, id: 'role9', version: 1, name: 'Office', tables: {} } } });
  renderApp(<App />, '/apps/app1/roles/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New role' })).toBeInTheDocument();
  expect(within(part('Work Orders')).getByLabelText('Can open this table')).not.toBeChecked();
  await user.type(screen.getByLabelText('Role name'), 'Office');
  await user.click(within(part('Equipment')).getByLabelText('Can open this table'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent('POST')).toEqual([{ name: 'Office', tables: { [EQ]: { add: false, change: false, delete: false, export: true, fields: {}, records: null } } }]));
});
```

```tsx
// web/src/roles/RolesPage.test.tsx
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, renderApp } from '../test-utils';
import { roleRoutes } from './fixtures';

test('the roles of an app with how many people hold each, App admin first, and the ways on from here', async () => {
  mockApi(roleRoutes);
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  const lines = await screen.findAllByRole('listitem');
  expect(lines.map((li) => li.textContent)).toEqual([
    expect.stringMatching(/^App admin.*Can change everything in this app\. Given on the People page\.$/), expect.stringMatching(/^Office.*1 person/), expect.stringMatching(/^Shop crew.*3 people/)]);
  expect(screen.getByRole('link', { name: 'Edit Shop crew' })).toHaveAttribute('href', '/roles/role1/edit');
  expect(screen.getByRole('link', { name: 'New role' })).toHaveAttribute('href', '/apps/app1/roles/new');
  expect(screen.getByRole('link', { name: 'People' })).toHaveAttribute('href', '/apps/app1/people');
  expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
  expect(within(lines[0]!).queryByRole('button')).toBeNull();
});

test('deleting a role in use asks first, saying what becomes of its people; then the list is read again and focus is on the heading', async () => {
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 } });
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Shop crew' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Delete "Shop crew"? Its 3 people will have no role in this app and will not be able to open it. This can\'t be undone.' });
  mockApi({ ...roleRoutes, 'DELETE /api/roles/role1': { status: 204 }, 'GET /api/apps/app1/roles': { body: [{ id: 'role2', name: 'Office', people: 1 }] } });
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Edit Shop crew' })).toBeNull());
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
});

test('an app with no roles says what a role is for; someone who may not design is told the page is not there', async () => {
  mockApi({ ...roleRoutes, 'GET /api/apps/app1/roles': { body: [] } });
  const first = renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText('No roles yet. People who are not the owner or an App admin need a role to open this app.')).toBeInTheDocument();
  first.unmount();
  mockApi({ ...roleRoutes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] },
    'GET /api/apps/app1/roles': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } } });
  renderApp(<App />, '/apps/app1/roles');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- roles/`
Expected: FAIL, cannot find module `./fixtures` (and, with it, `/apps/app1/roles` is redirected to `/` by the `*` route).

- [ ] **Step 3: Write `roles/api.ts`, the fixtures, the Roles page and the editor; add the three routes**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the Roles page and the role editor: what a role may do with each table, each field shown, read-only or hidden, and which records"
```

---

### Task 12 (W): The People page; names at sign-up and on joining

**Files:**
- Create: `web/src/roles/PeoplePage.tsx`, `web/src/roles/PeoplePage.test.tsx`
- Modify: `web/src/roles/api.ts` (`membersKey`, `fetchMembers`, `setMemberRole`), `web/src/App.tsx` (the route `/apps/:appId/people`), `web/src/apps/MembersPanel.tsx` (no admin ticks; `Name` on an invitation; a link to each app's people), `web/src/auth/SignUpPage.tsx` and `web/src/auth/AcceptInvitePage.tsx` (`Your name`), `web/src/styles.css`
- Modify (expectations change): `web/src/apps/MembersPanel.test.tsx`, both tests, because a person's place in an app is now given on that app's People page:
  - `the owner marks pending members and toggles a member as admin of an app` becomes `the owner sees who is in the account and who is still invited, with the way to each app's people`: the routes `GET /api/apps/app1/admins` and `PUT /api/apps/app1/admins/u2` leave the mock; the lines from `const box = …` on are replaced by `expect(screen.queryByLabelText('Admin of Shop')).toBeNull();` and `expect(screen.getByRole('link', { name: 'People of Shop' })).toHaveAttribute('href', '/apps/app1/people');`.
  - `when an app's admin list fails to load, its checkboxes are disabled and the owner is told` is removed: the panel no longer reads that list. In its place: `an invitation carries the name typed with it` (typing `Miguel Ortiz` in `Name` and `miguel@example.com` in `Invite by email`, then `Invite`, sends `{ email: 'miguel@example.com', name: 'Miguel Ortiz' }`; with the name left blank the body is `{ email }` alone).
- Test: `web/src/roles/PeoplePage.test.tsx`, `web/src/apps/MembersPanel.test.tsx`, `web/src/auth/SignUpPage.test.tsx`, a new `web/src/auth/AcceptInvitePage.test.tsx`

**Interfaces:**
- Consumes: `AppMember`, `GET /api/apps/:appId/members`, `PUT /api/apps/:appId/members/:userId`, `fetchRoles` (Task 11), `ADMIN_ROLE_NAME`, `ROLE_MESSAGES`; `holdProps`, `mayDesign`, `useAuth` (`me.isOwner`).
- Produces: `setMemberRole(appId, userId, role: 'admin' | string | null): Promise<AppMember>`; the page.
- **The People page** (`/apps/:appId/people`, heading `People`, back link `Back to <app>`, then `PEOPLE_HINT` and a link `Roles`). It reads the app's members and roles. Each member is a line: their name, their email under it when it differs from the name, the badges `Owner` and `Invited`, and one `select` named `Role of <name>` with `No role`, the app's roles by name, and `App admin`. The owner's line has the badge and no select. `App admin` is offered, and an App admin's select can be changed, only when the reader is the owner; for an App admin reading the page another admin's line has the badge `App admin` and no select.
- Choosing saves at once (`PUT …/members/:userId`): the select is held while its save is out (`holdProps`, focus stays), the status line (there before its words) then says `roleSavedText(...)`, and the lists are read again. A failure puts the select back to what is stored and shows `Not saved. <message>` as a fresh alert each time, under the line it is about. With no roles made yet: `NO_ROLES_YET` with a link `New role`, and each select still offers `No role` (and `App admin` to the owner). For someone who may not design: `NotFound`.
- **Names.** `SignUpPage` gains `Your name` (`autoComplete="name"`) above `Email`, and `AcceptInvitePage` the same above `Password`; each is sent as `name` only when something was typed, and the server's `name` message stands under it. `MembersPanel` keeps its list (now with each person's email, `Owner` and `Invited`), loses the `Admin of <app>` ticks and the admin lists it read for them, gains `Name` in its invitation form, and under the list has a link `People of <app>` for each app.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/roles/PeoplePage.test.tsx
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AppMember } from '@shortline/shared';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { roleRoutes } from './fixtures';

const members: AppMember[] = [
  { userId: 'u1', name: 'Ben Calaway', email: 'ben@example.com', pending: false, role: 'owner' },
  { userId: 'u-dana', name: 'Dana Reyes', email: 'dana@example.com', pending: false, role: 'admin' },
  { userId: 'u-miguel', name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: 'role1' },
  { userId: 'u-new', name: 'sam@example.com', email: 'sam@example.com', pending: true, role: null },
];
const routes = { ...roleRoutes, 'GET /api/apps/app1/members': { body: members } };
const PUT = 'PUT /api/apps/app1/members/u-new';
const sent = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => [String(c[0]), JSON.parse(String(c[1]?.body))]);
const roleOf = (name: string) => screen.getByLabelText(`Role of ${name}`, { exact: true });

test('everyone in the account with their place in this app; the owner gives a role, App admin or none', async () => {
  mockApi(routes);
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByRole('heading', { level: 1, name: 'People' })).toBeInTheDocument();
  expect(screen.getByText('The owner and App admins can change everything in this app. Everyone else needs a role to open it.')).toBeInTheDocument();
  const lines = await screen.findAllByRole('listitem');
  expect(lines.map((li) => within(li).getByRole('heading', { level: 2 }).textContent)).toEqual(['Ben Calaway', 'Dana Reyes', 'Miguel Ortiz', 'sam@example.com']);
  expect([within(lines[0]!).getByText('Owner'), within(lines[3]!).getByText('Invited')]).toHaveLength(2);
  expect(within(lines[0]!).queryByRole('combobox')).toBeNull();
  expect([...roleOf('Miguel Ortiz').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No role', 'Office', 'Shop crew', 'App admin']);
  expect([(roleOf('Dana Reyes') as HTMLSelectElement).value, (roleOf('Miguel Ortiz') as HTMLSelectElement).value, (roleOf('sam@example.com') as HTMLSelectElement).value]).toEqual(['admin', 'role1', '']);
  // An email is shown under a name, not under itself.
  expect([within(lines[2]!).queryByText('miguel@example.com') !== null, within(lines[3]!).getAllByText('sam@example.com')]).toEqual([true, [expect.anything()]]);
});

test('a choice is saved at once: the list is held and keeps focus while it is out, and the page then says what the person now has', async () => {
  const gate = mockApiHolding({ ...routes, [PUT]: { body: { ...members[3]!, role: 'role1' } } }, PUT);
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of sam@example.com');
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  await user.selectOptions(select, 'Shop crew');
  expect([select.getAttribute('aria-disabled'), document.activeElement]).toEqual(['true', select]);
  gate.release();
  await waitFor(() => expect(status).toHaveTextContent('sam@example.com now has the role Shop crew.'));
  expect(sent()).toEqual([['/api/apps/app1/members/u-new', { role: 'role1' }]]);
  expect(select).toHaveFocus();
});

test('a save that is refused puts the choice back and says why under its line, as a new alert each time', async () => {
  mockApi({ ...routes, [PUT]: { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { role: 'Choose App admin, a role of this app, or no role' } } } } });
  renderApp(<App />, '/apps/app1/people');
  const user = userEvent.setup();
  const select = await screen.findByLabelText('Role of sam@example.com');
  await user.selectOptions(select, 'Office');
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Not saved. Choose App admin, a role of this app, or no role');
  expect(select).toHaveValue('');
  await user.selectOptions(select, 'Office');
  await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
});

test('an App admin gives roles and cannot give or take App admin; someone who may not design is told the page is not there', async () => {
  mockApi({ ...routes, 'GET /api/me': { body: { ...owner, userId: 'u-dana', isOwner: false } }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'admin' }] } });
  const first = renderApp(<App />, '/apps/app1/people');
  expect([...(await screen.findByLabelText('Role of Miguel Ortiz')).querySelectorAll('option')].map((o) => o.textContent)).toEqual(['No role', 'Office', 'Shop crew']);
  expect(screen.queryByLabelText('Role of Dana Reyes')).toBeNull();
  expect(within(screen.getAllByRole('listitem')[1]!).getByText('App admin')).toBeInTheDocument();
  first.unmount();
  mockApi({ ...routes, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop', role: 'member' }] } });
  renderApp(<App />, '/apps/app1/people');
  expect(await screen.findByText("This page doesn't exist or you don't have access to it.")).toBeInTheDocument();
});
```

Added tests: `SignUpPage.test.tsx`, `sign-up sends the name typed, and none when it was left blank` (the three existing tests stay as they are: they type no name and expect no `name`); `AcceptInvitePage.test.tsx`, `joining sends the password and, when typed, the name`, and `a name that is too long is said under Your name` (`Keep the name under 80 characters`); and the two of `MembersPanel.test.tsx` described under Files.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- PeoplePage MembersPanel`
Expected: FAIL: `/apps/app1/people` is redirected to `/`, so no heading `People` of level 1 with that hint is found.

- [ ] **Step 3: Write the People page and its route; change the members panel and the two pages that take a name**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app's People page gives each member a role, App admin or none; people give their name when they sign up or join"
```

---

### Task 13 (W): Checkpoint B: Shop crew and Office, on a desktop and two phones

**Files:**
- Modify: `e2e/smoke.spec.ts` (helpers `shopWithPeople`, `signInAs`; one test), `README.md` ("Test": the counts and one sentence)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: Tasks 6 to 12 merged; `signUpAndOpenShop`, `farmApp`'s own `api`, `press`, `shot`, `expectNoSidewaysScroll`, `isPhone`, `addDays`, `middayZone`, `PASSWORD`.
- Produces:
  - `shopWithPeople(page, request, info)`: signs the owner up through the pages (as `signUpAndOpenShop`), then through the API as the owner: Equipment (Name) with `JD 8245R` and `Kubota M7`; Work Orders (Title required, Equipment a link, Status a choice of Open, Waiting, Done, Due a date, Cost a number, Assigned To a person); the reports **Open work orders by machine** (a summary: Status is not Done, by Equipment, the count) and **Work orders** (a list of Title, Status, Due and Cost, sorted by Title), both on the home page, and **Costs** (a list of Title and Cost with the sum of Cost), which is not; two people invited with names (`Miguel Ortiz`, `Rosa Lind`) who join through `POST /api/auth/accept-invite` with `PASSWORD`; four work orders (`Hydraulic leak` JD Open 1250.50 Miguel, `Replace filter` JD Waiting 300 Miguel, `Seat cushion` Kubota Open 0.10 Rosa, `Tyres` Kubota Done 400 no one). It answers the ids, the two emails and the owner's.
  - `signInAs(page, email)`: signs out through the header's `Sign out`, signs in on `/signin`, and waits for `Your apps`.
  - `README.md`, "Test": seventeen becomes eighteen listed (54 in all, fifteen app tests; seventeen run in `desktop`, eighteen in each phone project), and: `One makes the roles Shop crew and Office in the role editor, gives them on the People page, and signs in as each: the mechanic sees his own work orders, never Cost, changes Status and not Due, has no design control and no way to a work order that is not his; the same report shows the two people different counts.`

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added inside a describe that sets `test.use({ timezoneId: middayZone() })`)
test('roles: Shop crew sees its own work orders without Cost and changes only Status; Office sees them all', async ({ page, request }, info) => {
  // It signs three people in, one after another, and builds two roles in the editor; WebKit has taken over 20 s for less.
  test.setTimeout(150_000);
  const made = await shopWithPeople(page, request, info);

  // The owner makes Shop crew: Work Orders opened and changed, Cost hidden, Due read-only, only where Assigned To is me; Equipment opened.
  await page.goto(`/apps/${made.app}`);
  await press(info, page.getByRole('link', { name: 'Roles', exact: true }));
  await expect(page.getByText('No roles yet. People who are not the owner or an App admin need a role to open this app.')).toBeVisible();
  await press(info, page.getByRole('link', { name: 'New role', exact: true }));
  await page.getByLabel('Role name', { exact: true }).fill('Shop crew');
  const wo = page.getByRole('group', { name: 'Work Orders', exact: true });
  await wo.getByLabel('Can open this table', { exact: true }).check();
  await wo.getByLabel('Change records', { exact: true }).check();
  await wo.getByLabel('Cost', { exact: true }).selectOption({ label: 'Hidden' });
  await wo.getByLabel('Due', { exact: true }).selectOption({ label: 'Read-only' });
  await press(info, wo.getByRole('button', { name: 'Add condition', exact: true }));
  const rule = wo.getByRole('group', { name: 'Condition 1', exact: true });
  await rule.getByLabel('Field', { exact: true }).selectOption({ label: 'Assigned To' });
  await expect(rule.getByLabel('Condition', { exact: true })).toHaveValue('isMe');
  await page.getByRole('group', { name: 'Equipment', exact: true }).getByLabel('Can open this table', { exact: true }).check();
  if (isPhone(info)) {
    for (const control of await wo.locator('select').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    for (const control of await wo.locator('label.check').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'role-editor');
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused();

  // Office: everything on both tables.
  await press(info, page.getByRole('link', { name: 'New role', exact: true }));
  await page.getByLabel('Role name', { exact: true }).fill('Office');
  for (const table of ['Work Orders', 'Equipment']) {
    const part = page.getByRole('group', { name: table, exact: true });
    await part.getByLabel('Can open this table', { exact: true }).check();
    for (const right of ['Add records', 'Change records', 'Delete records']) await part.getByLabel(right, { exact: true }).check();
  }
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByRole('listitem').filter({ hasText: 'Shop crew' })).toContainText('No people');

  // The People page gives each their role.
  await press(info, page.getByRole('link', { name: 'People', exact: true }));
  await page.getByLabel('Role of Miguel Ortiz', { exact: true }).selectOption({ label: 'Shop crew' });
  await expect(page.getByRole('status')).toHaveText('Miguel Ortiz now has the role Shop crew.');
  await page.getByLabel('Role of Rosa Lind', { exact: true }).selectOption({ label: 'Office' });
  await expect(page.getByRole('status')).toHaveText('Rosa Lind now has the role Office.');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'role-people');

  // The mechanic: one app, no way to change it, and the home tiles count his two open work orders.
  await signInAs(page, made.miguel);
  await press(info, page.getByRole('link', { name: 'Shop', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Shop' })).toBeVisible();
  for (const name of ['New table', 'Rename app Shop']) await expect(page.getByRole('button', { name })).toHaveCount(0);
  for (const name of ['Choose reports', 'Roles', 'People']) await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  const tile = page.getByRole('article', { name: 'Open work orders by machine' });
  await expect(tile).toContainText('JD 8245R');
  await expect(tile).not.toContainText('Kubota M7');
  await expect(page.getByRole('article', { name: 'Work orders' })).toContainText('2 records');
  await expect(page.locator('body')).not.toContainText('Cost');
  await shot(page, info, 'role-crew-home');

  // The report: his two, in a group of his machine; no Edit report; nothing of Cost.
  await press(info, tile.getByRole('link', { name: 'Open work orders by machine', exact: true }));
  await expect(page.getByRole('table').getByRole('row')).toHaveText([/Equipment\s*Count/, /JD 8245R\s*2/, /Total\s*2/]);
  await expect(page.getByRole('link', { name: 'Edit report' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Export', exact: true })).toBeVisible();

  // The table: two records, no design control, Status changed on the record page and Due only shown.
  await page.goto(`/tables/${made.orders}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
  for (const name of ['Add field', 'New record', 'Delete table']) await expect(page.getByRole('button', { name })).toHaveCount(0);
  await expect(page.locator('.grid tbody tr')).toHaveCount(2);
  await expect(page.locator('.grid thead')).not.toContainText('Cost');
  await expect(page.getByRole('link', { name: 'New report' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'role-crew-grid');
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Hydraulic leak');
  expect(await page.getByLabel('Due', { exact: true }).evaluate((el) => el.tagName)).toBe('OUTPUT');
  await expect(page.getByLabel('Cost', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Waiting' });
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Work Orders' })).toBeVisible();
  // A work order that is not his, a report that totals Cost and a design page are not there for him; the server says the same to his session.
  await page.goto(`/tables/${made.orders}/records/${made.seat}`);
  await expect(page.getByText("This record doesn't exist or you don't have access to it.")).toBeVisible();
  await page.goto(`/reports/${made.costs}`);
  await expect(page.getByText("This report doesn't exist or you don't have access to it.")).toBeVisible();
  await page.goto(`/tables/${made.orders}/reports/new`);
  await expect(page.getByText("This page doesn't exist or you don't have access to it.")).toBeVisible();
  for (const path of [`/api/tables/${made.orders}/records/${made.seat}`, `/api/apps/${made.app}/roles`]) {
    expect([path, (await page.request.get(path)).status()]).toEqual([path, path.endsWith('/roles') ? 403 : 404]);
  }
  const all = await (await page.request.get(`/api/tables/${made.orders}`)).text();
  expect(all).not.toContain('Cost');

  // Office: every work order, Cost and its sum, and the same report with both machines.
  await signInAs(page, made.rosa);
  await page.goto(`/reports/${made.byMachine}`);
  await expect(page.getByRole('table').getByRole('row')).toHaveText([/Equipment\s*Count/, /JD 8245R\s*2/, /Kubota M7\s*1/, /Total\s*3/]);
  await page.goto(`/reports/${made.costs}`);
  await expect(page.locator('.report-totals-block')).toContainText('4 records');
  await expect(page.locator('.report-totals-block')).toContainText('Sum of Cost 1950.6');
  await page.goto(`/tables/${made.orders}`);
  await expect(page.getByRole('button', { name: 'New record' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add field' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
});
```

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; in the browser 17 passed and 1 skipped in `desktop`, 18 passed in each phone project, with the screenshots `role-editor`, `role-people`, `role-crew-home` and `role-crew-grid` for each project. If the test shows a gap, Step 3 closes it in the page that has it.

- [ ] **Step 3: Close any gap the test shows, and change the README's counts**

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test: Shop crew and Office end to end: the role editor, the People page, and what each person sees on a desktop and a phone"
```

---

### Task 14 (S): Seeing the app as a role: the server

**Files:**
- Create: `server/test/see-as.test.ts`
- Modify: `server/src/auth/routes.ts` (`requireUser` reads `SEE_AS_HEADER` into `request.me.seeAs`; `GET /api/me` answers the five keys of `Me` and nothing else), `server/src/access/context.ts` (`resolveAppContext` for a designer who names this app), `server/src/access/authorize.ts` (`seeingAs` switches every write off), `server/src/records/store.ts` (`decide`'s words while seeing as), `server/src/schema/service.ts` (`requireDesign`'s words while seeing as)
- Test: `server/test/see-as.test.ts`

**Interfaces:**
- Consumes: Task 7 (`Caller`, `SeeAs`, `MemberAccess.seeingAs`, `roleAccess`), Task 9, `SEE_AS_HEADER`, `ROLE_MESSAGES.seeingAs`, `seeAsGone`.
- Produces: no new route. A request header `x-shortline-see-as: <appId>/<roleId>` or `<appId>/<roleId>/<userId>` (three uuids, any capitals; anything else is as no header).
  - `resolveAppContext`, once the caller is known to be the owner or an App admin of `appId`, and only when `me.seeAs.appId` is that app: the role is read (`where id = $1 and app_id = $2`); with a `userId`, that person must hold that role in this app. Either missing answers `conflict` `ROLE_MESSAGES.seeAsGone`. The context is then `{ userId: <the caller>, accountId, appId, role: 'member', member: { roleId, roleName, me: seeAs.userId ?? <the caller>, seeingAs: true, tables: roleAccess(…) } }`. `userId` stays the caller's, so nothing they do is done as someone else; only `is me` is judged for the person named.
  - For any other app, and for a caller who is neither owner nor App admin of the named app, the header is not read at all: a role holder who sends it gets exactly their own access.
  - `authorize` for a context with `seeingAs`: `view` and `export` as the role has them; `add`, `change`, `delete` and `design` never. `RecordStore.decide` and `requireDesign` answer those `forbidden` with `ROLE_MESSAGES.seeingAs`. The upload route asks for `add` and `change`, so it is closed with them.
- What it is safe against: it can only narrow what its caller already has, in one app, for the requests that carry it; it stores nothing; and a request without the header (a file opened by a plain link) is the designer's own.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/see-as.test.ts
import { deleteRole } from '../src/roles/service.js';
import { setMemberRole } from '../src/accounts/people.js';
import { addAdmin } from '../src/apps/service.js';
import { buildCrew, type Crew } from './crew.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const SEEING = { error: { code: 'forbidden', message: 'You are seeing this app as a role, so nothing can be changed.' } };
const GONE = { error: { code: 'conflict', message: 'The role or person you were seeing this app as is no longer there.' } };

/** Calls as `cookie` with the See-As header naming `role` (and `person`) of the crew's app. */
const seeing = (k: Crew, cookie: string, role: string, person?: string, app = k.w.appId) =>
  (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => k.w.h.app.inject({ method, url, ...(payload ? { payload } : {}),
    headers: { cookie, 'x-shortline-see-as': [app, role, ...(person ? [person] : [])].join('/') } });

test('a designer seeing the app as a role, as one of its people, is answered exactly as that person is', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const asMiguel = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  const miguel = k.as(k.people.miguel);
  for (const url of [`/api/tables/${wo}/records`, `/api/tables/${wo}/records/${k.o.leak.id}`, `/api/tables/${w.equipment.id}/records`,
    `/api/apps/${w.appId}/reports`, `/api/tables/${wo}/reports`, `/api/apps/${w.appId}/home`, `/api/apps/${w.appId}/people`]) {
    const [seen, his] = [await asMiguel('GET', url), await miguel('GET', url)];
    expect([url, seen.statusCode, seen.json()]).toEqual([url, his.statusCode, his.json()]);
  }
  // The same tables and fields; the rights are the role's with every write off: Shop crew changes work orders, the designer seeing as it does not.
  const shape = (res: { json(): { name: string; fields: { name: string }[] }[] }) => res.json().map((t) => [t.name, t.fields.map((x) => x.name)]);
  expect(shape(await asMiguel('GET', `/api/apps/${w.appId}/tables`))).toEqual(shape(await miguel('GET', `/api/apps/${w.appId}/tables`)));
  expect((await asMiguel('GET', `/api/tables/${wo}`)).json().access).toEqual({ design: false, add: false, change: false, delete: false, export: true, readOnly: [w.f.due] });
  expect((await asMiguel('GET', `/api/tables/${wo}/records/${k.o.seat.id}`)).statusCode).toBe(404);
  // As the role alone, `is me` is the designer, who has no work orders; as Dana, hers.
  expect((await seeing(k, w.cookie, k.roles.crew.id)('GET', `/api/tables/${wo}/records`)).json().items).toEqual([]);
  expect((await seeing(k, w.cookie, k.roles.crew.id, k.people.dana.userId)('GET', `/api/tables/${wo}/records`)).json().items.map((r: { id: string }) => r.id)).toEqual([k.o.seat.id]);
  // An App admin can do the same; who they are does not change.
  await addAdmin(w.h.pool, w.appId, k.people.rosa.userId);
  expect((await seeing(k, k.people.rosa.cookie, k.roles.crew.id, k.people.miguel.userId)('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(2);
  expect((await seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId)('GET', '/api/me')).json()).toEqual((await k.as(w)('GET', '/api/me')).json());
});

test('nothing can be changed while seeing as a role, in the role\'s own rights or the designer\'s', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const asMiguel = seeing(k, w.cookie, k.roles.crew.id, k.people.miguel.userId);
  const before = await w.store.get(w.ctx, w.workOrders, k.o.leak.id);
  const writes: ['POST' | 'PUT' | 'PATCH' | 'DELETE', string, object?][] = [
    ['PATCH', `/api/tables/${wo}/records/${k.o.leak.id}`, { version: 1, values: { [w.f.status]: 'Done' } }],      // the role may; seeing as it may not
    ['POST', `/api/tables/${wo}/records`, { values: { [w.f.title]: 'X' } }], ['DELETE', `/api/tables/${wo}/records/${k.o.leak.id}`],
    ['POST', `/api/tables/${wo}/fields`, { name: 'X', type: 'text' }], ['PATCH', `/api/apps/${w.appId}`, { name: 'X' }], ['DELETE', `/api/roles/${k.roles.office.id}`],
    ['PUT', `/api/apps/${w.appId}/members/${k.people.dana.userId}`, { role: null }], ['PUT', `/api/apps/${w.appId}/home`, { reportIds: [], version: 1 }],
  ];
  for (const [method, url, payload] of writes) {
    const res = await asMiguel(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, SEEING]);
  }
  expect(await w.store.get(w.ctx, w.workOrders, k.o.leak.id)).toEqual(before);
  expect((await k.as(w)('GET', `/api/apps/${w.appId}/roles`)).json()).toHaveLength(2);
});

test('the header narrows only its own app for its own designers; a role or person that is gone ends it', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const records = `/api/tables/${w.workOrders.id}/records`;
  // A role holder who sends it is answered as themselves: Miguel naming Office still sees his two.
  expect((await seeing(k, k.people.miguel.cookie, k.roles.office.id)('GET', records)).json().items).toHaveLength(2);
  expect((await seeing(k, k.people.nobody.cookie, k.roles.office.id)('GET', records)).statusCode).toBe(404);
  // Naming another app, or not naming one properly, changes nothing here: the owner still sees and changes everything.
  const yard = (await k.as(w)('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  expect((await seeing(k, w.cookie, k.roles.crew.id, undefined, yard)('GET', records)).json().items).toHaveLength(4);
  for (const value of ['x', `${w.appId}`, `${w.appId}/${k.roles.crew.id}/x`, `${w.appId}/${k.roles.crew.id}/${k.people.miguel.userId}/more`]) {
    const res = await w.h.app.inject({ method: 'GET', url: records, headers: { cookie: w.cookie, 'x-shortline-see-as': value } });
    expect([value, res.json().items.length]).toEqual([value, 4]);
  }
  // A person who does not hold the role, a role of another app and a role that is gone all end it the same way.
  await setMemberRole(w.h.pool, w.ctx, k.people.dana.userId, { role: k.roles.office.id });
  expect((await seeing(k, w.cookie, k.roles.crew.id, k.people.dana.userId)('GET', records)).json()).toEqual(GONE);
  const elsewhere = (await k.as(w)('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  expect((await seeing(k, w.cookie, elsewhere)('GET', records)).json()).toEqual(GONE);
  await deleteRole(w.h.pool, w.ctx, k.roles.crew.id);
  const gone = await seeing(k, w.cookie, k.roles.crew.id)('GET', records);
  expect([gone.statusCode, gone.json()]).toEqual([409, GONE]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- see-as`
Expected: FAIL in the first test: with the header the owner still gets every work order, where Miguel's two are expected.

- [ ] **Step 3: Read the header in `requireUser`; build the seeing-as context; switch its writes off with their own words**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `auth.test.ts` expects `GET /api/me` to answer the five keys it has, which it still does.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a designer can ask to be answered as a role, as one of its people, with nothing changeable while they do"
```

---

### Task 15 (W): Seeing the app as a role: the banner and the header

**Files:**
- Create: `web/src/roles/seeAs.ts`, `web/src/roles/SeeAsBanner.tsx`, `web/src/roles/SeeAs.test.tsx`
- Modify: `web/src/api/client.ts` (`api` and `download` send `seeAsHeader()`; a `conflict` whose message is `ROLE_MESSAGES.seeAsGone` tells `seeAs`), `web/src/App.tsx` (`<SeeAsBanner />` under the header in `Layout`), `web/src/roles/RolesPage.tsx` (the button `See the app as this role`), `web/src/access.ts` (`mayDesign` is false for the app being seen as a role), `web/src/auth/AuthProvider.tsx` (signing out stops it), `web/src/styles.css`
- Test: `web/src/roles/SeeAs.test.tsx`, and one added test in `web/src/api/client.test.ts`

**Interfaces:**
- Consumes: `SEE_AS_HEADER`, `ROLE_MESSAGES.seeAsGone`, `fetchMembers` (Task 12), the header's meaning (the contract).
- Produces:

```ts
// web/src/roles/seeAs.ts
export interface SeeingAs { appId: string; appName: string; roleId: string; roleName: string; userId: string | null; userName: string | null; people: Person[] }
/** What the app is being seen as, for this tab: kept in sessionStorage (`shortline.seeAs`), so a reload keeps it and another tab does not have it. */
export const seeAs: { current(): SeeingAs | null; start(next: SeeingAs): void; as(person: Person | null): void; stop(): void; ended(): void; subscribe(fn: () => void): () => void };
export function useSeeingAs(): SeeingAs | null;
/** The header every request carries while seeing as a role; none otherwise. */
export function seeAsHeader(): Record<string, string>;
```

- **Starting.** On the Roles page each role's line has `See the app as this role` (named `See the app as <role>`). It reads the app's members, takes those who hold the role as `people`, starts with the first of them (or `Yourself` when nobody holds it), empties the query cache, and goes to `/apps/:appId`. The button is held while it reads; a failure is an alert on the line and nothing starts.
- **The banner**, drawn on every page while the tab is seeing as a role, between the header and the page: a region named `Seeing as a role` holding `SEEN_AS_TEXT`, a select `Seeing as` (`Yourself`, then the role's people) and `Stop`. Choosing a person changes who `is me` means and empties the query cache, so every page reads again. `Stop` ends it, empties the cache and goes to `/apps/:appId/roles`, whose heading takes focus. It is sticky at the top, at most two lines at 360 px, and its controls are `var(--tap)` tall.
- **While it is on**, `mayDesign` is false for that app, so the pages of Task 10 hide every design control, as the server's `access` hides the rest. In another app the banner still shows (it is what explains a refused change there: the header is ignored by the server for other apps, so nothing else differs).
- **Ending by itself.** When any request is answered `conflict` with `ROLE_MESSAGES.seeAsGone`, `seeAs.ended()` stops it; the banner's place says `SEE_AS_ENDED` once, as a status, and the page goes to the app's Roles page.
- Signing out stops it. A file opened through a plain link or drawn as a picture carries no header, so it is fetched as the designer; while seeing as a role a page only ever links files of records and fields that role sees.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/roles/SeeAs.test.tsx
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, renderApp } from '../test-utils';
import { api } from '../api/client';
import { roleRoutes } from './fixtures';
import { seeAs, seeAsHeader } from './seeAs';

const members = [
  { userId: 'u1', name: 'Ben Calaway', email: 'ben@example.com', pending: false, role: 'owner' },
  { userId: 'u-dana', name: 'Dana Reyes', email: 'dana@example.com', pending: false, role: 'role1' },
  { userId: 'u-miguel', name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: 'role1' },
];
const routes = { ...roleRoutes, 'GET /api/apps/app1/members': { body: members }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
  'GET /api/apps/app1/forms': { body: [] }, 'GET /api/account/members': { body: [] } };
const headerOf = (path: string) => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(path)).map((c) => new Headers(c[1]?.headers).get('x-shortline-see-as')).at(-1);

afterEach(() => { seeAs.stop(); });

test('requests carry the header only while seeing as a role, with the person when one is chosen', async () => {
  mockApi(routes);
  expect(seeAsHeader()).toEqual({});
  await api('GET', '/api/apps');
  expect(headerOf('/api/apps')).toBeNull();
  seeAs.start({ appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: null, userName: null, people: [] });
  expect(seeAsHeader()).toEqual({ 'x-shortline-see-as': 'app1/role1' });
  seeAs.as({ userId: 'u-miguel', name: 'Miguel Ortiz' });
  await api('GET', '/api/apps');
  expect(headerOf('/api/apps')).toBe('app1/role1/u-miguel');
  expect(JSON.parse(sessionStorage.getItem('shortline.seeAs')!)).toMatchObject({ roleId: 'role1', userId: 'u-miguel' });
  seeAs.stop();
  expect([seeAsHeader(), sessionStorage.getItem('shortline.seeAs')]).toEqual([{}, null]);
});

test('See the app as this role opens the app as the first person who holds it, under a banner, with nothing to change; Stop comes back to the roles', async () => {
  mockApi(routes);
  renderApp(<App />, '/apps/app1/roles');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'See the app as Shop crew' }));
  const banner = await screen.findByRole('region', { name: 'Seeing as a role' });
  expect(banner).toHaveTextContent('Seeing Shop as Shop crew, as Dana Reyes. Nothing can be changed.');
  // The app page, as its owner would never see it: no design control, although the apps list still says owner.
  expect(await screen.findByRole('heading', { level: 1, name: 'Shop' })).toBeInTheDocument();
  expect([screen.queryByRole('button', { name: 'New table' }), screen.queryByRole('link', { name: 'Roles' })]).toEqual([null, null]);
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1/u-dana'));
  // Another of its people, then yourself.
  const who = within(banner).getByLabelText('Seeing as');
  expect([...who.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Yourself', 'Dana Reyes', 'Miguel Ortiz']);
  await user.selectOptions(who, 'Miguel Ortiz');
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1/u-miguel'));
  await user.selectOptions(who, 'Yourself');
  expect(banner).toHaveTextContent('Seeing Shop as Shop crew. Nothing can be changed.');
  await waitFor(() => expect(headerOf('/api/apps/app1/tables')).toBe('app1/role1'));
  await user.click(within(banner).getByRole('button', { name: 'Stop' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toHaveFocus());
  expect(screen.queryByRole('region', { name: 'Seeing as a role' })).toBeNull();
  await waitFor(() => expect(headerOf('/api/apps/app1/roles')).toBeNull());
});

test('a role or person that is gone ends it: the page says so once and is back at the roles', async () => {
  seeAs.start({ appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: 'u-dana', userName: 'Dana Reyes', people: [] });
  const gone = { status: 409, body: { error: { code: 'conflict', message: 'The role or person you were seeing this app as is no longer there.' } } };
  mockApi({ ...routes, 'GET /api/apps/app1/tables': gone, 'GET /api/apps/app1/home': gone, 'GET /api/apps/app1/forms': gone, 'GET /api/apps/app1/reports': gone });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('status', { name: 'Seeing as a role' })).toHaveTextContent('The role or person you were seeing this app as is no longer there, so you are back to designing.');
  expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeInTheDocument();
  expect(seeAs.current()).toBeNull();
});

test('a reload keeps it for this tab; signing out ends it', async () => {
  sessionStorage.setItem('shortline.seeAs', JSON.stringify({ appId: 'app1', appName: 'Shop', roleId: 'role1', roleName: 'Shop crew', userId: null, userName: null, people: [] }));
  seeAs.subscribe(() => undefined)();        // any reader finds what the tab kept
  mockApi({ ...routes, 'POST /api/auth/logout': { status: 204 } });
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('region', { name: 'Seeing as a role' })).toHaveTextContent('Seeing Shop as Shop crew. Nothing can be changed.');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(sessionStorage.getItem('shortline.seeAs')).toBeNull());
});
```

Added to `web/src/api/client.test.ts`: `download sends the See-As header while seeing as a role, and never otherwise`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- SeeAs`
Expected: FAIL, cannot find module `./seeAs`.

- [ ] **Step 3: Write `seeAs.ts` and the banner; send the header from `api` and `download`; add the button to the Roles page; make `mayDesign` false for the app being seen**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS. `web/src/test-setup.ts` gains `sessionStorage.clear()` beside what it resets after each test, so no test starts seeing as a role.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: See the app as this role: a banner on every page, the role's people to see as, and Stop"
```

---

### Task 16 (W): Checkpoint C: seeing as a role, a role changed under an open page, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts` (one test, with a helper `ownerApi`), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: Tasks 13, 14 and 15 merged; `shopWithPeople`, `signInAs` (Task 13).
- Produces:
  - `ownerApi(request, made)`: signs the owner in on the test's own `request` context (`POST /api/auth/login`), which keeps its own cookie, and answers a function that calls the API as the owner while the page is signed in as someone else.
  - `README.md`:
    - under "What it does", after the reports paragraphs: People who are not the owner open an app through a role. A role belongs to one app and says, for each table it opens, whether records can be added, changed, deleted and exported, which fields are shown, read-only or hidden, and which records its people see, as a filter such as `Assigned To is me`; a table it does not open, and an app a person has no role in, do not exist for them. The rule holds everywhere: lists, record pages, links and lookups, rollups (worked out over the records the reader may see, so two people can see two totals), reports and their totals, home tiles, exports and prints; a field that reads a hidden field is hidden with it, and a report that filters, sorts, groups or totals by a hidden field does not exist for that reader. The owner and an app's App admins bypass roles and are the only ones who design the app. A **Person** field holds one of the app's people and is filtered by `is me`. A designer can see the app as a role, as any of its people, with nothing changeable while they do.
    - in "Test": nineteen tests listed in each project, 57 in all: sixteen app tests, one in the two phone projects only, and the two checks of the error guard; eighteen run in `desktop` and nineteen in each phone project. After the roles sentence of Task 13: `One sees the app as Shop crew from the Roles page, then changes the role while the mechanic has a record open: his save is refused in the role's words with what he typed still there, and his next read follows the new role; he exports and prints his own two work orders.`
    - in "Where things are": `server/src/access/` decides who may do what (`context.ts` reads a person's place in an app, `roleAccess.ts` turns a role into what each table allows and its rule into SQL, `seen.ts` cuts what a person is told); `server/src/roles/` stores roles; `web/src/roles/` has the Roles page, the role editor, the People page and seeing as a role; `web/src/people/` the person picker.
  - `docs/notes/stage-1-carryover.md`:
    - The section "Stage 5 (permission rules)" is removed: each line is built or is in a section below.
    - A new section "Roles, later": roles shared across apps, and copying a role; groups of people; field rules that depend on a record's values; a log of who saw what; per-form permissions (who may use which form); personal reports (a report only its maker sees); a record rule on a lookup, rollup or formula (`the machine's owner is me`): a rule can use only what a record holds itself; nested rule groups; a person field's default on a form (`me`), a person field in a formula, a lookup or a rollup, and naming records by one; changing a person's name after they joined, and removing a person from the account (their person fields would then read empty); a table added after a role was saved is closed to it and a field added later is shown to it, and nothing tells the designer when adding either; when a role hides a table's record-name field its people see `Record 12` and so on (the role editor says so), where naming records by the next field they can see would be friendlier; a link to a record the reader's rule hides shows `Record <id>` (a lookup through it reads empty); deleting a record deletes the values and files of fields its role hides, counted nowhere in the question; a file opened in its own tab while seeing as a role is fetched as the designer; `Print` is hidden without the export right, and a person who can read a report on screen can still print the screen.
    - Under "Reports, later" the item `Filtering by "me" (needs a person field, stage 5).` is removed.
    - Under "Before real users": the item that starts `The read-back after a write is planned under the write's decision` is removed (a write is now read back under `view`, and a role hides the same fields for every action). Added: `A role holder's request reads their role, the app's tables and its fields before anything else (three statements more than an owner's or an App admin's, four when a rule holds a date), every request, so a changed role is followed at once; a cache keyed by the role's version would save them.` and the figures of this plan's Measurements, as measured again on the finished build.
    - Under "Known limits": the item on a removed file staying in a browser's cache for an hour gains: `The same hour holds for a file a person's role stops showing them.` Added: `A rule that no longer fits its table (which only a damaged definition can be) closes the table to its role until the rule is saved again. A person's role is read once per request: a request already running when the role changes finishes under the old one.`

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added in the describe of Task 13's test)
test('seeing the app as a role; then a role changed while a page is open, and the mechanic\'s own export and print', async ({ page, request }, info) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    const w = window as unknown as { printed: number };
    w.printed = 0;
    window.print = () => { w.printed += 1; };
  });
  const made = await shopWithPeople(page, request, info);
  const asOwner = await ownerApi(request, made);
  const open = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
  const crewBody = (over: object = {}) => ({ name: 'Shop crew', tables: { [made.equipment]: { ...open, export: false },
    [made.orders]: { ...open, change: true, fields: { [made.f.cost]: 'hidden', [made.f.due]: 'readOnly' },
      records: { match: 'all', conditions: [{ fieldId: made.f.assigned, op: 'isMe', value: null }] }, ...over } } });
  const crew = await asOwner<{ id: string }>('POST', `/api/apps/${made.app}/roles`, crewBody());
  await asOwner('PUT', `/api/apps/${made.app}/members/${made.miguelId}`, { role: crew.id });

  // The owner checks the role without signing in as anyone: from the Roles page, as the mechanic.
  await page.goto(`/apps/${made.app}/roles`);
  await expect(page.getByRole('listitem').filter({ hasText: 'Shop crew' })).toContainText('1 person');
  await press(info, page.getByRole('button', { name: 'See the app as Shop crew', exact: true }));
  const banner = page.getByRole('region', { name: 'Seeing as a role' });
  await expect(banner).toContainText('Seeing Shop as Shop crew, as Miguel Ortiz. Nothing can be changed.');
  await expect(page.getByRole('button', { name: 'New table' })).toHaveCount(0);
  await page.goto(`/tables/${made.orders}`);
  await expect(banner).toBeVisible();
  await expect(page.locator('.grid tbody tr')).toHaveCount(2);
  await expect(page.locator('.grid thead')).not.toContainText('Cost');
  for (const name of ['Add field', 'New record']) await expect(page.getByRole('button', { name })).toHaveCount(0);
  if (isPhone(info)) {
    for (const control of [banner.getByLabel('Seeing as', { exact: true }), banner.getByRole('button', { name: 'Stop', exact: true })]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'role-see-as');
  // As himself the owner has no work orders, so the same role shows him none.
  await banner.getByLabel('Seeing as', { exact: true }).selectOption({ label: 'Yourself' });
  await expect(page.locator('.grid tbody tr')).toHaveCount(0);
  await press(info, banner.getByRole('button', { name: 'Stop', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Roles' })).toBeFocused();
  await expect(banner).toHaveCount(0);
  await page.goto(`/tables/${made.orders}`);
  await expect(page.locator('.grid tbody tr')).toHaveCount(4);

  // The mechanic exports and prints the list: his two work orders, without Cost.
  await signInAs(page, made.miguel);
  await page.goto(`/reports/${made.list}`);
  await expect(page.locator('.report-totals-block')).toContainText('2 records');
  const [download] = await Promise.all([page.waitForEvent('download'), press(info, page.getByRole('group', { name: 'Export', exact: true }).getByRole('button', { name: 'CSV file', exact: true }))]);
  const csv = (await readFile((await download.path())!)).toString('utf8');
  expect(csv.split('\r\n')[0]).toBe('﻿Title,Status,Due');
  expect(csv.split('\r\n').slice(1, 3).map((line) => line.split(',')[0])).toEqual(['Hydraulic leak', 'Replace filter']);
  expect(csv).not.toContain('Seat cushion');
  await press(info, page.getByRole('link', { name: 'Print', exact: true }));
  await expect(page.locator('.print-view .report-range')).toHaveText('All 2 records are ready to print.');
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);

  // He has a work order open and has typed in it when the owner takes the right to change away and hides Due.
  await page.goto(`/tables/${made.orders}/records/${made.leak}`);
  const title = page.getByLabel('Title', { exact: true });
  await title.fill('Hydraulic leak, left side');
  await asOwner('PATCH', `/api/roles/${crew.id}`, { ...crewBody({ change: false, fields: { [made.f.cost]: 'hidden', [made.f.due]: 'hidden' } }), version: 1 });
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  const alert = page.getByRole('alert').filter({ hasText: 'Not saved.' });
  await expect(alert).toHaveText(/Not saved\. Your role can't change records in this table\./);
  await expect(title).toHaveValue('Hydraulic leak, left side');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'role-save-refused');
  // His next read follows the new role: no Due, and nothing to type in.
  await page.goto(`/tables/${made.orders}`);
  await expect(page.locator('.grid thead')).not.toContainText('Due');
  await expect(page.locator('.grid tbody tr')).toHaveCount(2);
  await expect(page.locator('.grid tbody').getByRole('textbox')).toHaveCount(0);
  await page.goto(`/tables/${made.orders}/records/${made.leak}`);
  await expect(page.getByText('Your role can view this record but not change it.')).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveText('Hydraulic leak');
  // The role taken away altogether: the app is gone for him.
  await asOwner('PUT', `/api/apps/${made.app}/members/${made.miguelId}`, { role: null });
  await page.goto(`/apps/${made.app}`);
  await expect(page.getByText("This app doesn't exist or you don't have access to it.")).toBeVisible();
  await page.goto('/');
  await expect(page.getByText("You don't have a role in any app yet. Ask the account owner or an app's admin to give you one.")).toBeVisible();
});
```

- [ ] **Step 2: Run them**

Run: `npm run e2e`
Expected: the new test passes in `desktop`, `phone` and `phone-webkit` with every earlier test: 18 passed and 1 skipped in `desktop`, 19 passed in each phone project. If it shows a gap, Step 3 closes it in the page that has it.

- [ ] **Step 3: Close any gap the test shows; take the measurements of "Measurements" again on the finished build; update the README and the carry-over notes as above**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; every browser test in all three projects, with the screenshots `person-field-grid`, `person-field-filter`, `role-editor`, `role-people`, `role-crew-home`, `role-crew-grid`, `role-see-as` and `role-save-refused` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: seeing the app as a role and a role changed under an open page, end to end, with README and carry-over notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a desktop and on a 360 px phone, in Chromium and WebKit: the owner makes Shop crew and Office in the role editor and gives them on the People page; the mechanic sees only his own work orders in the grid, on record pages, in **Open work orders by machine** (whose counts are of his records), on the home tiles, in an exported file and in a print; Cost is in no list, filter choice, sort, group, formula's result, lookup, field list, message or file he receives; he changes Status and cannot change Due; he has no Delete, no Edit report, no New report, no Choose reports and no table or form design; a work order that is not his, a report that totals Cost and every design page answer as if they did not exist. Office sees every work order and Cost, adds and deletes, and the same report shows the two people different totals, each the database's own over what that person may see.
- A member of the account with no role in an app is not shown it, and every route of it answers them `Not found` exactly as it answers another account.
- A person field holds one of the app's people, is shown by name, and `is me` is judged for whoever asks, in a report's filter and in a role's rule.
- A save that would leave its record outside its writer's rule is refused and writes nothing; a link can only point at a record its writer can see; a new record is given its maker where the rule asks for it.
- The owner sees the app as Shop crew, as the mechanic, under a banner on every page, can change nothing while he does, and is back to designing with `Stop`.
- When the owner changes the role while the mechanic's page is open, the mechanic's next read follows the new role, and a save it no longer allows says `Not saved. Your role can't change records in this table.` with everything he typed still on the page.
- Every decision is made by `authorize` from one context; no statement over a record table is built outside `RecordStore` and its read plan; a role's rule is in those statements as bound values; and every line of the notes' "Stage 5 (permission rules)" is built or kept with its reason.

## Decisions made while planning

Each is a place where the code as built changed what the stage set out to do, or a choice that was open, with its reason and what it costs if it is wrong.

**Where the code changed what was set out**

- **A record rule can use only what a record holds itself**: text, number, date, checkbox, choice, link and person fields, not a lookup, rollup, formula or attachment field. The stage set out for a rule to use any kind's conditions. Reason: a rule stands in every statement that touches its table, a bare `delete` and the subqueries other tables' lookups and rollups run over it under another alias included, as one condition over the table's own columns; a calculated value exists only inside a read plan of its own table, with that plan's related tables, their rules in turn, and the formula budget. Cost if wrong: `the machine's owner is me` cannot be a rule until `ruleFragment` can be built from a plan; a designer can keep a person field on the record itself meanwhile.
- **The rule stays a `SqlFragment` with `?` placeholders**, as stage 1 left `Decision.recordFilter`, and the notes' line on `?` is kept. Reason: the store, the read plan and some twenty existing tests are built on it, and its one maker writes no `?` of its own, which Task 7 pins. Cost if wrong: a later condition whose SQL needs a literal `?` (a JSON operator) must be written another way.
- **A role hides the same fields for every action.** Stage 1's `authorize` could answer different hidden fields for `view` and `change`; a role cannot. Reason: it is what makes a write's read-back a plain read and settles two lines of the notes. Cost if wrong: "may fill in but not read back" (a suggestion box) cannot be said.
- **Required is not asked of a field its writer may not write** (hidden, as stage 1 already had it, and now read-only), and the role check refuses a role that adds records while hiding or locking a required field its rule does not fill. The notes asked for another message; a message the person can do nothing about is no better. Cost if wrong: a field made required after a role locked it lets that role save records without it, silently.
- **A hidden record-name field still names records `Record <id>`**, with the role editor saying so. The notes' line expected the next field to take over. Reason: a record then has one name for everyone or its number, never two names in two people's reports of the same data, and no field becomes a name by accident; and about ten pinned expectations (`formula-access.test.ts` and its neighbours) hold today's behaviour. Cost if wrong: a role that hides a name field gets pickers of numbers; the change is `labelOver` in `server/src/records/readPlan.ts` and those expectations.
- **People had no names**: `core.users` held an email only. The stage shows a person "by name", so a name is taken at sign-up, with an invitation and on joining, and the email stands in until one is given. Cost if wrong: one nullable column; there is no way yet to change a name later (in the notes).
- **A person's role is given on the app's own People page**, and the account panel on the app list loses its `Admin of <app>` ticks; the older `/admins` routes stay for the tests and callers that use them. Reason: one place per app for one question, with App admin as one of its answers. Cost if wrong: the owner of many apps clicks into each to see who is in it.
- **Seeing as a role is also seeing as one of its people.** The stage asked for "as a role". As himself a designer matches no `is me` rule, so the example's role would show him nothing and he would think it broken. Cost if wrong: the banner's `Seeing as` list is dropped and the header loses its third part.
- **`Print` is hidden, not refused.** A list's print is the run's own pages read by the page, so the server cannot tell a print from a look; the export route is refused on the server. Cost if wrong: none to data a person may not see; only to the wish to keep paper copies from someone who can read the screen.
- **`listTables` keeps its signature.** The notes asked for it to take an access context; the route now calls `seenTables(pool, ctx)`, and `listTables(pool, appId)` stays the whole design for the server's own reads (five tests call it so).
- **Sixteen tasks and three checkpoints**, with the person field as a checkpoint of its own before any role exists, so the largest new piece of the grid and the filter builder is proven in three browsers early.

**Choices that were open**

- **A role is one row with its body as checked JSON, under a version.** Reason: it is saved, checked and conflict-guarded whole, like a report, and read whole on every request. Cost if wrong: a field or table delete rewrites the roles that name it (`rolesWithoutField`, `rolesWithoutTable`), which normalised rows would get from foreign keys.
- **Membership is `core.app_members (app_id, user_id, role_id)` beside `core.app_admins`**, its role held to its own app by a composite foreign key and removed with its role. A person in both is prevented by each write deleting the other row, not by the schema. Cost if wrong: a stray pair would resolve as App admin, the wider of the two.
- **A table a role does not name cannot be opened; a table added later is closed to every role and a field added later is shown to them.** Reason: a new table is a new kind of data, a new field usually belongs with the fields beside it, and a hidden-by-default field would silently break the forms that take it. Cost if wrong: a sensitive field added to an open table is visible to its roles until the designer hides it; the editor's hint says so.
- **A member's access is worked out on every request** (the role, the app's tables and fields; a date only when a rule has one), never cached. Reason: a changed role must be followed by the very next read. Cost if wrong: three small statements per request for role holders; a cache keyed by the role's version is in the notes.
- **A positive condition of an `all` rule is written bare**, and a person field is indexed. Reason: measured below; with `coalesce` around it the planner guesses half the table and the index is never used. Cost if wrong: none found; a negated or `any` rule keeps the `coalesce` and is estimated loosely.
- **A report that filters, sorts, groups or totals by a field hidden from its reader does not exist for that reader**, and one that only shows it comes without it. Running it without the condition would show a different report under the same name. Cost if wrong: hiding a field quietly takes reports away from a role; the editor names them (`reportsLostText`).
- **A link to a record the reader's rule hides shows `Record <id>`, and a lookup through it reads empty** (as stage 2 built and its tests pin). The link's value is a fact of the record the reader may see; the linked record's content is not shown. Cost if wrong: a reader learns a linked record's number.
- **The people and records a rule's `is` conditions name are not checked to exist.** One that is gone matches nothing, which closes and never opens. Cost if wrong: a role with a stale `is Dana` sees no records until someone opens the editor, where the picker shows the person as gone.
- **A field a rule uses cannot be deleted** (`Roles depend on this field: …`), as a field a report filters by cannot. Dropping the condition instead would widen what a role sees without anyone deciding it.
- **A form's hidden defaults are saved whatever its writer's role sees**, through `opts.set`. They are the designer's values, not the writer's. Cost if wrong: a role can cause a value in a field it cannot see, the one the designer chose.
- **A person picked must be a person of the app when it is saved** (the owner, an App admin or a role holder), and stays on the record if they later lose their place. **A person's value has a link's shape** (`{ id, label }`), so grids, exports and groups show it with the code that shows links. **A person field on a form has no default.**
- **Only the owner gives or takes App admin**, as today; an App admin gives every other role and cannot change another admin or themselves.
- **Inside an app a person can open, a design route answers `forbidden`; a table their role does not name answers `not_found`.** The app's existence is no secret to them; the table's is.
- **Seeing as a role is a request header from one browser tab**, kept in `sessionStorage`, not a setting on the session. Reason: nothing is stored, a second tab keeps designing, and the server only ever narrows. Cost if wrong: files fetched by plain links are fetched as the designer (in the notes).
- **`TableDef.access` and `AppDef.role` are optional in the type and always sent.** Absent reads as every right, so the many fixtures of earlier stages mean what they meant. Cost if wrong: a route that forgot to send them would show controls the server then refuses; Task 9's test reads `access` on each.
- **Export is a right of its own, on when a table is ticked.** **The cached hour of a served file is kept.** **The field kind is called Person.** **An app has at most 50 roles, named uniquely ignoring case, and `App admin` is not a name a role can take.**

## Measurements

Taken while planning, on the development machine (two cores) while it was busy with other work, with `explain (analyze, timing off)` against a scratch database of the shapes this plan builds, not against a build of it: Work Orders of 50,000 records (a link to 5,000 machines with its index, a status, a date, a cost and a person field) and ten people, one of whom holds 5,000 of the work orders and another 500. Seven runs each; the statements are `summarise`'s and `reportPage`'s as stage 4 wrote them, with the rule as the innermost level's `where`. Task 16 takes them again on the finished build and puts those in the notes.

- **Open work orders by machine, a summary, with no rule:** 182 to 287 ms; page 1 of the same as a grouped list, 135 to 280 ms.
- **With the rule `Assigned To is me` written bare (`"f_…" = $n::uuid`):** for the person with a tenth of the records, 16 to 41 ms for the summary and 14 to 19 ms for the list page without an index on the field, 15 to 32 ms and 12 to 29 ms with one; for the person with a hundredth, 5 to 11 ms and 5 to 16 ms without the index, 1.0 to 3.6 ms and 1.3 to 5.0 ms with it. The rule is applied before any name is looked up or value worked out, so a ruled report costs in proportion to what its reader may see.
- **With the same rule inside `coalesce(…, false)`, as a report's own filter is written:** 29 to 102 ms for the summary and 35 to 75 ms for the list page at a hundredth of the records, index or not: the planner estimates half the table, never uses the index and compiles the statement first. This is why `ruleFragment` writes a positive condition of an `all` rule bare.
- **The index** on the person field of 50,000 records is 368 kB beside a table of 7.8 MB, and is what the field's foreign key needs in any case when a person leaves the account. Task 3 makes it with the field.
- **A rollup over the ruled table** (a machine's sum of Cost over the work orders its reader may see): a grid page of 50 machines, 1.0 to 1.2 ms with no rule and 1.1 to 4.8 ms with it; every one of 5,000 machines sorted by the rollup, 101 to 196 ms with no rule and 80 to 178 ms with it, and 71 to 105 ms when Equipment has a rule of its own as well. The rule is one more filter inside the rollup's subquery, after its link's index; it adds nothing that grows with the table. What it costs is that a total is worked out for each reader and can be kept for none.
- **Not measured:** a member's three extra statements per request; a rule of twenty conditions; `any` rules; a report's own filter beside a rule on real data; many role holders reading at once.

## What was run while planning

- The statements of "Measurements", by hand, against a scratch database that was dropped afterwards. Nothing in the repository was changed, and its test suites, servers and type checks were not run.
- Not run: any test code in this plan, any type check of its declarations, and the browser tests. Every expected failure ("confirm it fails") and every changed expectation of an existing test is worked out from reading the code and the tests as they stand on `stage-4b-charts`, not observed. The line of each existing expectation that changes is quoted where its task lists it, so it can be found again.
- Not checked anywhere: the role editor and the banner with VoiceOver or TalkBack; a real iPhone's select lists for a field's Shown, Read-only and Hidden at 360 px.
