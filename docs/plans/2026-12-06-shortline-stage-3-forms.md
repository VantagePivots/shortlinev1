# Shortline Stage 3 (Forms) Implementation Plan

**Goal:** Every table has a default form, and a designer can make custom forms that pick which fields appear, in what order, which are required, which keep their value for the next entry and what they start with. A driver opens a load entry form on a phone, picks the farm unit and truck once, types the ticket and weights with the number keyboard, taps `Save and add another`, and the next entry opens with the unit and truck already chosen. Before that, the grid's save path is put right, because forms and the record page share it: a "try again shortly" answer can be tried again, only a version conflict locks until Reload, and nothing a person typed is lost.

**Architecture:** A custom form is per-app design metadata in `core.forms` and `core.form_fields`, locked and checked like tables and fields. The rules both sides need (the default form, which entries take input, what is required on a form, what a form must hold, today's date in a time zone) live once in `shared/src/forms.ts`. The default form is not stored: it is worked out from the table, and saving through it is the existing record routes. Saving through a custom form goes to `POST /api/forms/:formId/records` and `PATCH /api/forms/:formId/records/:recordId`, where the server applies the form's rules (inputs only, form-required fields, hidden defaults with `today` resolved in the account's zone) and then hands the values to the existing `RecordStore`, so types, links, access and version checks stay where they are. The web app fills a form on one page per entry, keeps the person's values in component state until a save succeeds, and keeps chosen values for the next entry in memory only.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No new dependencies.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 3 scope against the spec:** build-order item 3 ("Default and custom forms with the phone layout") and the seven items of `docs/notes/stage-1-carryover.md`, section "Stage 3, grid save path". Attachments are stage 3b. Multi-line text, conditional fields, sections and headings inside a form, forms for people without an account, per-form permissions, kept values across sessions and forms across two tables are out of scope and are written into the carry-over notes in Task 14.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No new dependencies; the lockfile does not change.
- Each account's data lives in its own Postgres schema. Customer tables are real tables. Design metadata (apps, tables, fields, forms) lives in `core`. Physical names come only from ids, through `server/src/tenant/names.ts`. No customer-typed text is ever placed in SQL text; all values are bound parameters.
- The server enforces access on every read and write; the browser never decides access. Every record read and write goes through `RecordStore`. Form changes need the `design` decision for the form's table, as field changes do; reading a form needs `view`.
- An id in a request path that belongs to another account answers `not_found`, never `forbidden`; a malformed id answers `not_found` before any query. An id inside a request body that is not in this table gets the same field message whether it is missing, in another table, or in another account.
- Lock order for design changes is app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row. Every form change locks its table's `core.tables` row `for update` first, then the form row. A field change that checks forms (Task 6) holds its table row, which every form change of that table also takes, so it needs no form row lock.
- Error codes: `conflict` (409) means a version conflict, a refused delete or a taken name; `busy` (503) means "try again shortly" (a clash with a design change, a deadlock, a statement cut off at the time limit). Every database error a person can trigger in ordinary use is answered with one of the existing plain messages, never a 500; each task that adds a statement pins the errors it can meet.
- Every rule is stated once and called. Rules the web app and the server both need live in `shared/src/forms.ts` (`@shortline/shared/forms`) or `@shortline/shared/formula`; the server's record value checks stay in `server/src/records/validate.ts` and are exported, not copied.
- A new statement stays under the bound-value and time limits already in place: a form's entries are written with one statement whose bound values do not grow with the number of entries, and no form read or write runs a query per record.
- The web app's save paths never lose what a person typed. The grid keeps one unsaved value per cell until a save confirms it or the person presses Escape or Reload; the record page and the form pages keep every typed value until a save succeeds, through every failure, and the form page keeps them through a reload of the form's design.
- Online only: no service worker, no offline cache. Kept values live in memory for the form page's lifetime; nothing is written to browser storage.
- One responsive web app. Every screen works at 360 px wide and the page never scrolls sideways. Form inputs are at least `--tap` (48 px) tall with 16 px text, labels above inputs, one column at every width up to 640 px.
- Interface copy says form, field, table, record and entry. It never says column, row, widget, schema or expression.
- Tests are real code that can fail, never comments. Tests do not depend on the database's text ordering (order by ids or positions, or sort in the test) or on the machine's speed (wait for what is awaited; a pause is only used to show that something does not happen).
- Server tests close their harnesses with `trackHarnesses()`; web tests render through `renderApp` and `mockApi` from `web/src/test-utils.tsx`; the browser tests use the helpers in `e2e/smoke.spec.ts`.
- A task lists every existing test file whose expectations it changes. After every task, `npm test && npm run typecheck -ws --if-present` passes; a task that changes what the browser tests see runs `npm run e2e` as well.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after.

## Review Focus

1. **A driver double-tapping `Save and add another` on a slow connection.** One entry is sent and one record is made; both buttons are disabled from the first tap until the answer, and a second tap in the same moment is ignored. Pinned in Task 10 (`a double tap on Save and add another sends one entry`). A save whose answer is lost after the server made the record, then tried again, makes two records; that is written into the carry-over notes in Task 14.
2. **A save that fails mid-entry on a phone with the keyboard open.** Everything typed stays; each message sits under its input; the first one, in form order, is focused and scrolled into view; a busy answer says `Not saved.` and offers `Try again`, which sends the same entry. Pinned in Task 9 (`a refused save keeps what was typed …`, `a busy answer says Not saved …`).
3. **A form whose field was removed, or made required, while someone has it open.** Making a field required is refused while any form lacks it (Task 6, `making a field required is refused while a form lacks it, naming the forms`), so an open form never meets a requirement it cannot satisfy. A field taken off the form meanwhile is refused on save with `This field is not on this form` (Task 8), and the page offers `Reload the form`, keeping what was typed for the fields still on it (Task 10, `a save refused because the form changed …`).
4. **A default link record that was deleted, or a default choice that was removed.** The default is dropped when the form is read, and a hidden field whose default was dropped becomes an ordinary input, on the server and in the page alike, through the shared `formInputs`. Pinned in Task 5 (`a default whose record or choice is gone reads as no default`), Task 8 (`a hidden field whose default record is gone becomes an input`) and Task 4 (`formInputs`).
5. **`today` near midnight in the account's zone.** A hidden `today` default is resolved by the server at the moment of saving, in the account's zone, with the same function `today()` formulas use (Task 8, `a hidden today default is the account's date at the moment of saving`); a shown `today` default is worked out in the browser for the account's zone each time an entry opens, including the fresh entry after `Save and add another` (Task 4, `todayIn`, at fixed instants either side of midnight; Task 10, `the next entry starts with today's date as it is then`).

---

## File Structure

```
shared/src/types.ts                         + 'busy'; form types
shared/src/forms.ts                         the form rules both sides use (@shortline/shared/forms)
shared/test/forms.test.ts                   their tests
server/migrations/007_forms.sql             core.forms, core.form_fields
server/src/errors.ts                        busy → 503
server/src/lib/common.ts                    appChanging is busy; 'Form' names
server/src/records/store.ts                 busy answers; a logger for mapped database errors; options object
server/src/records/routes.ts                the store gets the app's logger; valuesOf exported
server/src/records/validate.ts              checkValue and isMissingInput exported
server/src/schema/service.ts                requireDesign exported; required changes refused while forms lack the field
server/src/forms/service.ts                 list, read, create, change and delete forms
server/src/forms/records.ts                 saving a record through a form
server/src/forms/routes.ts                  the form routes
server/src/app.ts                           registers the form routes
server/test/hauling.ts                      Farm Units / Trucks / Loads fixture
web/src/api/client.ts                       'busy' is a known code
web/src/tables/saveFailure.ts               what a failed save means: fields, retry, conflict, refused (stuck when twice)
web/src/tables/RecordGrid.tsx               busy retries; a conflict locks its record; stuck saves offer Reload; Escape; saves out
web/src/tables/CellEditor.tsx               onDiscard; Saving... beside a disabled retry
web/src/tables/LinkPicker.tsx               the same for a link cell
web/src/tables/RecordPage.tsx               the same save rules; the new-record page is the default form
web/src/forms/api.ts                        query keys and fetchers for forms
web/src/forms/FormFields.tsx                a form's inputs by kind, and its calculated lines
web/src/forms/FormEntry.tsx                 a new entry: Save, Save and add another, kept values
web/src/forms/FormEdit.tsx                  an existing record through a form
web/src/forms/FormPage.tsx                  /forms/:formId and /forms/:formId/records/:recordId
web/src/forms/useLeaveGuard.tsx             asks before leaving a form with typed values
web/src/forms/FormEditor.tsx                the designer
web/src/forms/FormsSection.tsx              the table page's Forms list
web/src/forms/fixtures.ts                   web test fixtures for forms
web/src/apps/AppPage.tsx                    the app's forms as large Fill in buttons
web/src/tables/TablePage.tsx                the Forms section
web/src/App.tsx, web/src/main.tsx, web/src/test-utils.tsx   form routes; a data router so leaving can be asked about
web/src/styles.css                          form page and designer layout
e2e/smoke.spec.ts                           the load entry example
```

## Shared Types (after this stage)

```ts
// shared/src/types.ts — Task 1 changes ErrorCode; Task 4 adds the rest. Every other type is unchanged.
export type ErrorCode = 'unauthenticated' | 'email_unverified' | 'forbidden'
  | 'not_found' | 'conflict' | 'busy' | 'invalid' | 'rate_limited';
/**
 * One entry of a form as it is written and stored. `default` by the field's kind: text and choice a string; number a
 * decimal string (a number is accepted on write and stored as its decimal string); date `YYYY-MM-DD` or the keyword
 * 'today'; checkbox true or false; link the target record's id as a string. Calculated fields (lookup, rollup, formula)
 * are entries only as read-only lines: hidden, required and keep false, default null.
 */
export interface FormFieldInput { fieldId: string; hidden: boolean; required: boolean; default: string | boolean | null; keep: boolean }
/** One entry as read: a link default comes with its record's name; a default no longer valid for its field reads null. */
export interface FormField extends Omit<FormFieldInput, 'default'> { default: string | boolean | LinkValue | null }
export interface FormSummary { id: string; tableId: string; name: string }    // id 'default' for the default form
export interface AppFormSummary extends FormSummary { tableName: string }
export interface FormDef extends FormSummary { fields: FormField[] }          // entries in form order
export interface FormView { form: FormDef; table: TableDef; timeZone: string }
export interface FormInput { name: string; fields: FormFieldInput[] }        // POST body; PATCH takes either key
```

`core.form_fields` holds exactly a `FormFieldInput` per row (`field_id`, `hidden`, `required`, `default_value`, `keep`) plus `position`. HTTP status per code: as before, and `busy` 503. "Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<key>]`; for a form design the key is `name`, `fields` (the list as a whole) or a field id (that entry).

---

### Task 1: Retryable answers: the `busy` code, and the record store's log

**Files:**
- Modify: `shared/src/types.ts` (`ErrorCode`), `server/src/errors.ts`, `server/src/lib/common.ts` (`appChanging`), `server/src/records/store.ts`, `server/src/records/routes.ts`, `web/src/api/client.ts` (`CODES`)
- Modify (expectations change): `server/test/stale-design.test.ts` (`'conflict', CHANGING` becomes `'busy', CHANGING` on lines 43 to 46), `server/test/formula-safety.test.ts` (`changing` at line 485, `TOO_SLOW` at line 683 and the design-change wait at line 783 have `code: 'busy'`; the stores at lines 451 and 484 pass their limits as `{ limits: { … } }`), `server/test/concurrency.test.ts` (every `expectOnly` list holding `'conflict'` also holds `'busy'`; the check at line 122 becomes `expect(['busy', 'conflict']).toContain((r.reason as AppError).code)`; test names saying "answer only conflict or not_found" say "answer only busy, conflict or not_found")
- Test: `server/test/store.test.ts`, `server/test/stale-design.test.ts`, `server/test/health.test.ts`, `web/src/api/client.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces:

```ts
// errors.ts
STATUS_BY_CODE.busy === 503
// common.ts
export const appChanging = (): AppError => new AppError('busy', 'Someone else is changing this app. Try again.');
// store.ts
export interface StoreLog { warn(details: { pgCode: string; pgMessage: string }, message: string): void }
export interface StoreOptions { limits?: StoreLimits; log?: StoreLog }   // limits default LIMITS; log default does nothing
export class RecordStore { constructor(pool: Pool, authorize: Authorize, opts?: StoreOptions) /* … unchanged methods */ }
export function storeError(err: unknown, log: StoreLog): unknown;
//   57014 → busy 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.'
//   42703, 40P01 → busy 'Someone else is changing this app. Try again.'      42P01 → not_found 'Not found'
//   each of those four logs log.warn({ pgCode, pgMessage }, 'record store answered busy' | 'record store answered not found');
//   anything else is returned unchanged and logs nothing
```

- Every place that answered `Someone else is changing this app. Try again.` or `That took too long. Try again. …` as `conflict` answers it as `busy`, because both come from `appChanging()` or `tooSlow()`: the record store (its error mapper, the bound-value guard, the refused-delete count), `designTransaction`, `deleteTable` and `changeFormula`. `Someone else changed this record. Reload to see their changes.`, refused deletes and taken names stay `conflict`.
- `registerRecordRoutes` builds its store with `{ log: app.log }`. The store calls `storeError(err, this.log)` wherever it called `storeError(err)`.
- `web/src/api/client.ts`: `CODES` gains `'busy'`, so a 503 with `code: 'busy'` becomes `ApiFailure('busy', message, fields, 503)`. The callers that branch on `conflict` for a taken name (`AddFieldDialog`, `FieldMenu`, `TablePage`, `AppPage`, `AppListPage`) stay as they are: a busy answer reaches their general alert. The grid and the record page, which branch on `conflict` for a save, are brought in line in Task 2.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/store.test.ts (added; import { storeError, type StoreLog } from '../src/records/store.js')
test('the store answers database errors plainly and logs each one it maps, at warn', () => {
  const lines: [object, string][] = [];
  const log: StoreLog = { warn: (details, message) => { lines.push([details, message]); } };
  const changing = { code: 'busy', message: 'Someone else is changing this app. Try again.' };
  expect(storeError({ code: '57014', message: 'canceling statement due to statement timeout' }, log)).toMatchObject({
    code: 'busy', message: 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.' });
  expect(storeError({ code: '42703', message: 'column "f_1" does not exist' }, log)).toMatchObject(changing);
  expect(storeError({ code: '40P01', message: 'deadlock detected' }, log)).toMatchObject(changing);
  expect(storeError({ code: '42P01', message: 'relation "t_1" does not exist' }, log)).toMatchObject({ code: 'not_found', message: 'Not found' });
  const other = { code: '23502', message: 'null value in column' };
  expect(storeError(other, log)).toBe(other);
  expect(lines).toEqual([
    [{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'record store answered busy'],
    [{ pgCode: '42703', pgMessage: 'column "f_1" does not exist' }, 'record store answered busy'],
    [{ pgCode: '40P01', pgMessage: 'deadlock detected' }, 'record store answered busy'],
    [{ pgCode: '42P01', pgMessage: 'relation "t_1" does not exist' }, 'record store answered not found'],
  ]);
});
```

```ts
// server/test/stale-design.test.ts (added)
test('a read racing a field drop is answered busy and logged through the store\'s logger', async () => {
  const s = await setup();
  const lines: [object, string][] = [];
  const store = new RecordStore(s.h.pool, authorize, { log: { warn: (details, message) => { lines.push([details, message]); } } });
  await deleteField(s.h.pool, s.ctx, s.size);
  await answers(store.get(s.ctx, s.stale, s.record.id), 'busy', CHANGING);
  expect(lines).toEqual([[{ pgCode: '42703', pgMessage: expect.stringContaining('does not exist') }, 'record store answered busy']]);
});
```

```ts
// server/test/health.test.ts (added)
test('busy answers 503 so a client knows trying again may work', async () => {
  const h = await makeHarness();
  h.app.get('/busy', async () => { throw new AppError('busy', 'Someone else is changing this app. Try again.'); });
  const res = await h.app.inject({ method: 'GET', url: '/busy' });
  expect([res.statusCode, res.json()]).toEqual([503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }]);
});
```

```ts
// web/src/api/client.test.ts (added)
test('a 503 busy answer is a busy failure with its status and message', async () => {
  fetchMock.mockResponseOnce(JSON.stringify({ error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }), { status: 503 });
  await expect(api('PATCH', '/api/tables/t1/records/r1', { version: 1, values: {} }))
    .rejects.toMatchObject({ code: 'busy', status: 503, message: 'Someone else is changing this app. Try again.' });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- store stale-design health && npm test -w web -- client`
Expected: FAIL, `storeError` is not exported; `busy` has no status; the web failure has code `invalid`.

- [ ] **Step 3: Make the changes above, and change the listed expectations of the existing tests**

- [ ] **Step 4: Run every suite and the type checks**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS. The grid and the record page need no change yet: they lock only on `conflict`, so a busy answer is already offered again.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: answer try-again clashes as busy and log what the record store maps"
```

---

### Task 2: What a failed save means, in the grid and on the record page

**Files:**
- Create: `web/src/tables/saveFailure.ts`
- Modify: `web/src/tables/RecordGrid.tsx`, `web/src/tables/RecordPage.tsx` (`RecordForm`'s save), `web/src/styles.css` (`fieldset.record-lock` with no border, margin or padding)
- Modify (expectations change): `web/src/tables/RecordGrid.test.tsx` (`a failed save keeps its cell marked and the alert up when another cell saves` uses a 500 answer instead of 403, as written below, since a 403 given twice now stops offering a retry)
- Test: `web/src/tables/saveFailure.test.ts`, `web/src/tables/RecordGrid.test.tsx`, `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Consumes: `ApiFailure` with code `busy` (Task 1).
- Produces:

```ts
// saveFailure.ts
export type SaveFailure =
  | { kind: 'fields'; fields: Record<string, string>; others: string[] }   // messages for the given inputs; others: the rest
  | { kind: 'retry'; message: string }        // trying the same save again may work
  | { kind: 'conflict'; message: string }     // a version conflict: nothing more is sent until Reload
  | { kind: 'refused'; message: string; stuck: boolean };   // trying again is unlikely to help; stuck once seen twice in a row
export function saveFailure(err: unknown, inputs: readonly string[], previous: SaveFailure | null): SaveFailure;
export const notSaved = (message: string): string => `Not saved. ${message}`;
```

- `saveFailure`, in this order: not an `ApiFailure` → retry, `Something went wrong. Try again.`; code `busy` or `rate_limited`, status 0 or status 500 or more → retry with its message; code `conflict` → conflict; code `invalid` with a message under any of `inputs` → fields (only those), with the other field messages in `others`; anything else (401, 403, 404, a 422 with no message for the inputs) → refused, its message being the other field messages joined with a space, or the failure's message when there are none; `stuck` is true when `previous` is refused with the same message.
- Grid: a cell's `Failure` becomes `{ message: string; kind: 'retry' | 'conflict' | 'refused'; stuck: boolean; seq: number }`, worked out by `saveFailure(err, [field.id], <the cell's current failure or null>)`. A cell may be sent again (`Try saving again`, leaving the cell, Enter) when its failure is retry, or refused and not stuck. A conflict adds the record's id to a set of locked records: every cell of that record is `locked` (and saves nothing) until Reload; other records are untouched. The grid alert shows the latest failure's message and `Reload` when any failure is a conflict or stuck. Reload clears the locked set as well.
- Record page (`RecordForm`): inputs are the table's writable field ids. fields → messages under inputs, `others` joined in the alert; retry → alert `notSaved(message)` with a `Try again` button that runs the same save, inputs stay enabled; conflict → alert with the message and `Reload`, and the inputs, Save and Delete sit in `<fieldset disabled className="record-lock">` until Reload; refused → alert with the message, plus `Reload` when stuck. The previous failure for `stuck` is the form's last failure, cleared by a successful save.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/tables/saveFailure.test.ts
import { ApiFailure } from '../api/client';
import { saveFailure } from './saveFailure';

const BUSY = 'Someone else is changing this app. Try again.';
const OFFLINE = "Can't reach Shortline. Check your connection and try again.";
const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
const FORBIDDEN = "You don't have access to this app";

test.each([
  ['busy', new ApiFailure('busy', BUSY, undefined, 503), { kind: 'retry', message: BUSY }],
  ['a lost connection', new ApiFailure('invalid', OFFLINE), { kind: 'retry', message: OFFLINE }],
  ['a server fault', new ApiFailure('invalid', 'Something went wrong. Try again.', undefined, 500), { kind: 'retry', message: 'Something went wrong. Try again.' }],
  ['too many requests', new ApiFailure('rate_limited', 'Slow down', undefined, 429), { kind: 'retry', message: 'Slow down' }],
  ['a version conflict', new ApiFailure('conflict', CONFLICT, undefined, 409), { kind: 'conflict', message: CONFLICT }],
  ['no access', new ApiFailure('forbidden', FORBIDDEN, undefined, 403), { kind: 'refused', message: FORBIDDEN, stuck: false }],
  ['gone', new ApiFailure('not_found', 'Not found', undefined, 404), { kind: 'refused', message: 'Not found', stuck: false }],
  ['a 422 about another field', new ApiFailure('invalid', 'Some fields need attention', { f_other: 'This field is required' }, 422),
    { kind: 'refused', message: 'This field is required', stuck: false }],
  ['a 422 with no field messages', new ApiFailure('invalid', 'Reload the record and try again', undefined, 422),
    { kind: 'refused', message: 'Reload the record and try again', stuck: false }],
  ['a 422 about this field', new ApiFailure('invalid', 'Some fields need attention', { f_year: 'Enter a number', f_other: 'Pick a record from the list' }, 422),
    { kind: 'fields', fields: { f_year: 'Enter a number' }, others: ['Pick a record from the list'] }],
  ['not an ApiFailure', new Error('boom'), { kind: 'retry', message: 'Something went wrong. Try again.' }],
] as const)('%s', (_name, err, expected) => {
  expect(saveFailure(err, ['f_year'], null)).toEqual(expected);
});

test('refused twice in a row the same way is stuck; a different refusal or anything between is not', () => {
  const forbidden = new ApiFailure('forbidden', FORBIDDEN, undefined, 403);
  const first = saveFailure(forbidden, [], null);
  expect(saveFailure(forbidden, [], first)).toEqual({ kind: 'refused', message: FORBIDDEN, stuck: true });
  expect(saveFailure(new ApiFailure('not_found', 'Not found', undefined, 404), [], first)).toMatchObject({ stuck: false });
  expect(saveFailure(forbidden, [], { kind: 'retry', message: BUSY })).toMatchObject({ stuck: false });
});
```

```tsx
// web/src/tables/RecordGrid.test.tsx (changed: the existing test, now with a failure that may be retried)
test('a failed save keeps its cell marked and the alert up when another cell saves', async () => {
  answerLists((req) => {
    if (req.method !== 'PATCH') return undefined;
    if (req.url.endsWith('/r1')) return failed500() as never;
    return json(200, { ...record(2, { f_name: 'Tractor 2', [YEAR_ID]: 2030 }), version: 2 }) as never;
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const first = await screen.findByLabelText('Year for record 1');
  await user.clear(first);
  await user.type(first, '1999{Enter}');
  await screen.findByText('Not saved');
  expect(first).toHaveAccessibleDescription('Not saved');

  const second = screen.getByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '2030{Enter}');
  // Leaving the failed cell tried it again (and it failed again); then record 2 was sent.
  await vi.waitFor(() => expect(patches()).toHaveLength(3));
  await vi.waitFor(() => expect(second).toHaveValue('2030'));
  expect(screen.getByText('Not saved')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
  expect(first).toHaveValue('1999');

  // Saving the failed cell clears its mark and the alert.
  answerLists(() => json(200, { ...record(1, { f_name: 'Tractor 1', [YEAR_ID]: 1999 }), version: 2 }) as never);
  await user.click(first);
  await user.tab();
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
```

```tsx
// web/src/tables/RecordGrid.test.tsx (added)
const BUSY = 'Someone else is changing this app. Try again.';

test('a busy answer leaves the cell editable and marked Not saved, with Try saving again and no Reload', async () => {
  const bodies = patchesAnswered((index, body) => (index === 0
    ? json(503, { error: { code: 'busy', message: BUSY } })
    : JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: body.values[YEAR_ID] as number }), version: 2 })));
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('2020');
  expect(await screen.findByRole('alert')).toHaveTextContent(BUSY);
  expect(input).toBeEnabled();
  expect(input).toHaveAccessibleDescription('Not saved');
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]?.values).toEqual({ [YEAR_ID]: 2020 });
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
});

test('after a version conflict every cell of that record is locked until Reload, and no other record is', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (json(409, { error: { code: 'conflict', message: CONFLICT } }) as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  await screen.findByText(CONFLICT);
  expect(screen.getByLabelText('Year for record 1')).toBeDisabled();
  expect(screen.getByLabelText('Name for record 1')).toBeDisabled();
  expect(screen.getByLabelText('Name for record 2')).toBeEnabled();
  expect(screen.getByLabelText('Year for record 2')).toBeEnabled();
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name for record 1')).toBeEnabled());
});

test('a save refused the same way twice stops offering Try saving again and offers Reload with the message', async () => {
  const FORBIDDEN = "You don't have access to this app";
  answerLists((req) => (req.method === 'PATCH' ? (json(403, { error: { code: 'forbidden', message: FORBIDDEN } }) as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(FORBIDDEN);
  expect(within(alert).queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' })).toBeInTheDocument());
  expect(screen.getByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Try saving again' })).not.toBeInTheDocument();
  await user.click(screen.getByLabelText('Year for record 1'));
  await user.tab();
  expect(patches()).toHaveLength(2);
});

test('a 422 with no message for the cell counts as refused: twice the same way offers Reload', async () => {
  answerLists((req) => (req.method === 'PATCH'
    ? (json(422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { f_gone: 'Unknown field' } } }) as never)
    : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user } = await editYear('2020');
  expect(await screen.findByRole('alert')).toHaveTextContent('Unknown field');
  await user.click(screen.getByRole('button', { name: 'Try saving again' }));
  await vi.waitFor(() => expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' })).toBeInTheDocument());
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added)
const BUSY = 'Someone else is changing this app. Try again.';

test('a busy answer keeps the form editable, says Not saved, and Try again sends it again', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(name).toBeEnabled();
  expect(name).toHaveValue('Tractor 1 edited');
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { body: { ...record(1, { [NAME_ID]: 'Tractor 1 edited', [YEAR_ID]: 2001 }), version: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('heading', { name: /Tractors/ });
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([
    { version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } }, { version: 1, values: { [NAME_ID]: 'Tractor 1 edited' } }]);
});

test('a version conflict locks the form until Reload', async () => {
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  await user.type(name, ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText(CONFLICT);
  expect(name).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Name')).toBeEnabled());
});

test('a save refused the same way twice offers Reload with the message', async () => {
  const FORBIDDEN = "You don't have access to this app";
  mockApi({ ...base, 'PATCH /api/tables/t1/records/r1': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/tables/t1/records/r1');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), ' edited');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Reload' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(FORBIDDEN);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- saveFailure RecordGrid RecordPage`
Expected: FAIL, `./saveFailure` does not exist; only the conflicting cell is locked; a 403 is offered again forever.

- [ ] **Step 3: Write `saveFailure.ts` and change the grid and the record page as above**

- [ ] **Step 4: Run the web suite and the type check**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS, including every existing grid and record page test (the conflict tests still see `Reload`; the link-cell tests still lock on conflict).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "fix: retry busy saves, lock a whole record after a conflict, and offer Reload after the same refusal twice"
```

---

### Task 3: Escape, saves still out, and Reload in the grid

**Files:**
- Modify: `web/src/tables/RecordGrid.tsx`, `web/src/tables/CellEditor.tsx`, `web/src/tables/LinkPicker.tsx`
- Test: `web/src/tables/RecordGrid.test.tsx`

**Interfaces:**
- Consumes: the grid's `Failure` and locked records (Task 2).
- Produces:

```ts
// CellEditor props (added)
onDiscard?: () => void;        // Escape in a grid cell: drop the cell's unsaved value, its message and its Not saved mark
failure?: { retry: boolean; saving?: boolean } | undefined;   // saving: a newer save of this cell is out
// LinkPicker props
failure?: { retry: boolean; saving?: boolean } | undefined;
```

- Escape in a text, number or date grid cell puts the draft back and calls `onDiscard`. The grid's discard drops the cell's unsaved value, field message and failure, unless the record is locked or a save of that cell is out (then Escape only puts the draft back). The cell then shows the saved value and follows outside changes again.
- The grid counts the saves of each cell that are out (sent or queued, not yet answered). While a cell has a failure and a save of it is out, `Try saving again` is shown disabled with `Saving...` beside it (`<span className="hint">Saving...</span>`), in text cells and link cells alike.
- Reload starts a new generation (a ref the grid increments before reloading). A save that comes back after the generation it was sent in has ended changes nothing: no unsaved value, message, failure, lock or version is set from it. Reload also clears the out counts.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/RecordGrid.test.tsx (added)
test('Escape after a refused value goes back to the saved value, clears the message, and the cell follows outside changes again', async () => {
  mockApi({ ...listOne, 'PATCH /api/tables/t1/records/r1': { status: 422,
    body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { [YEAR_ID]: 'Enter a number' } } } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderApp(<RecordGrid table={table} />, '/', client);
  const { user, input } = await editYear('abc');
  await screen.findByText('Enter a number');
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('2001');
  expect(screen.queryByText('Enter a number')).not.toBeInTheDocument();
  expect(input).not.toHaveAttribute('aria-invalid');
  act(() => {
    client.setQueryData(['records', 't1', 'id', 'asc'], {
      pages: [{ items: [record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: 1999 }), record(2)], nextCursor: null }], pageParams: [null] });
  });
  await vi.waitFor(() => expect(input).toHaveValue('1999'));
});

test('Escape after a Not saved value goes back to the saved value and drops the mark', async () => {
  answerLists((req) => (req.method === 'PATCH' ? (failed500() as never) : undefined));
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('1999');
  await screen.findByText('Not saved');
  await user.keyboard('{Escape}');
  expect(input).toHaveValue('2001');
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('Try saving again is disabled and says Saving... while a newer save of the cell is out', async () => {
  const gate = { release: () => {} };
  const bodies = patchesAnswered(async (index, body) => {
    if (index === 0) return failed500();
    if (index === 1) await new Promise<void>((resolve) => { gate.release = resolve; });
    return JSON.stringify({ ...record(1, { [NAME_ID]: 'Tractor 1', [YEAR_ID]: body.values[YEAR_ID] as number }), version: 2 });
  });
  renderApp(<RecordGrid table={table} />);
  const { user, input } = await editYear('5');
  await screen.findByText('Not saved');
  await user.clear(input);
  await user.type(input, '7{Enter}');
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(screen.getByRole('button', { name: 'Try saving again' })).toBeDisabled();
  expect(input.closest('td')).toHaveTextContent('Saving...');
  gate.release();
  await vi.waitFor(() => expect(screen.queryByText('Not saved')).not.toBeInTheDocument());
  expect(screen.queryByText('Saving...')).not.toBeInTheDocument();
  expect(bodies).toHaveLength(2);
});

test('a save that was out when Reload was pressed and then fails leaves no mark', async () => {
  const gate = { release: () => {} };
  answerLists(async (req) => {
    if (req.method !== 'PATCH') return undefined;
    if (req.url.endsWith('/r1')) return json(409, { error: { code: 'conflict', message: CONFLICT } }) as never;
    await new Promise<void>((resolve) => { gate.release = resolve; });
    return failed500() as never;
  });
  renderApp(<RecordGrid table={table} />);
  const user = userEvent.setup();
  const second = await screen.findByLabelText('Year for record 2');
  await user.clear(second);
  await user.type(second, '1999{Enter}');
  await vi.waitFor(() => expect(patches()).toHaveLength(1));
  await editYear('2020');
  await screen.findByText(CONFLICT);
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Year for record 1')).toBeEnabled());
  gate.release();
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByText('Not saved')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Year for record 2')).toHaveValue('2002');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- RecordGrid`
Expected: FAIL, Escape returns to the refused value; the retry button is enabled while a save is out; the late failure marks record 2.

- [ ] **Step 3: Make the grid, cell and picker changes above**

- [ ] **Step 4: Run the web suite and the type check**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "fix: Escape drops a cell's unsaved value, a save in progress shows, and Reload outlives late answers"
```

---
### Task 4: The form rules both sides use

**Files:**
- Create: `shared/src/forms.ts`
- Modify: `shared/src/types.ts` (the form types in Shared Types), `shared/package.json` (export `"./forms": "./src/forms.ts"`)
- Test: `shared/test/forms.test.ts`

**Interfaces:**
- Consumes: `isPlainFieldType`, `isCalculatedFieldType` (`shared/src/formula/fields.ts`); `FieldDef`, `TableDef`.
- Produces (all from `@shortline/shared/forms`; every later task uses them and none restates them):

```ts
export const DEFAULT_FORM_ID = 'default';
export const DEFAULT_FORM_NAME = 'All fields';
export const FORM_LIMITS: { maxForms: 50 };
export const NOT_ON_FORM = 'This field is not on this form';
export function isFormInputField(field: FieldDef): boolean;           // a plain field or a link: a form can take a value for it
export function defaultForm(table: TableDef): FormDef;
//   id DEFAULT_FORM_ID, name DEFAULT_FORM_NAME; every field isFormInputField holds for, in field position order, with
//   required as the table says, hidden false, default null, keep false; no calculated lines
export type AnyFormField = FormFieldInput | FormField;
export function formInputs<E extends AnyFormField>(entries: readonly E[], table: TableDef): { entry: E; field: FieldDef }[];
//   the entries that take a value on a new entry, in form order: the field is in the table and isFormInputField holds,
//   and the entry is shown or its default is null (a hidden field whose default was dropped is asked for instead)
export function formShows<E extends AnyFormField>(entries: readonly E[], table: TableDef): { entry: E; field: FieldDef }[];
//   the entries whose field is in the table and calculated, in form order
export function isRequiredOn(entry: AnyFormField, field: FieldDef): boolean;   // entry.required || field.required
export function formDesignProblems(entries: readonly FormFieldInput[], table: TableDef): Record<string, string>;
export function todayIn(timeZone: string, now: Date): string;          // YYYY-MM-DD in that zone; UTC for a zone the runtime does not know
```

- `formDesignProblems` assumes each entry names a different field of `table` (the server checks that first) and gives, keyed as written:
  - `<field id>`: `A calculated field can only be shown` for a calculated field's entry that is hidden, required or kept, or has a default.
  - `<field id>`: `A field that is not shown needs a default` for a hidden input field with a null default.
  - `fields`: `Fields the table requires must be on the form: <names>` for the table's required input fields with no entry, named in field position order and joined with `, `.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/forms.test.ts
import { expect, test } from 'vitest';
import type { FormFieldInput, TableDef } from '../src/types.js';
import {
  DEFAULT_FORM_ID, DEFAULT_FORM_NAME, defaultForm, formDesignProblems, formInputs, formShows, isFormInputField, isRequiredOn, todayIn,
} from '../src/forms.js';
import { field, formula, ref } from './scope.js';

const required = <T extends { required: boolean }>(f: T): T => ({ ...f, required: true });
const loads: TableDef = { id: 'lo', appId: 'app', name: 'Loads', labelFieldId: null, fields: [
  field('lo', 'ticket', 'Ticket', 'text', null, 0),
  field('lo', 'date', 'Date', 'date', null, 1),
  required(field('lo', 'unit', 'Farm unit', 'link', { kind: 'link', targetTableId: 'fu' }, 2)),
  required(field('lo', 'truck', 'Truck', 'link', { kind: 'link', targetTableId: 'tr' }, 3)),
  field('lo', 'gross', 'Gross', 'number', null, 4),
  field('lo', 'tare', 'Tare', 'number', null, 5),
  formula('lo', 'net', 'Net weight', { k: 'op', op: '-', a: ref('gross'), b: ref('tare') }, 'number', '[Gross] - [Tare]', 6),
  field('lo', 'wet', 'Wet', 'checkbox', null, 7),
  field('lo', 'status', 'Status', 'choice', null, 8),
  field('lo', 'uname', 'Unit name', 'lookup', { kind: 'lookup', linkFieldId: 'unit', targetFieldId: 'name' }, 9),
] };
const entry = (fieldId: string, extra: Partial<FormFieldInput> = {}): FormFieldInput =>
  ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });
const ids = (list: { field: { id: string } }[]) => list.map((x) => x.field.id);

test('the default form is every field a form can take, in field order, required as the table says', () => {
  const form = defaultForm(loads);
  expect([form.id, form.name, form.tableId]).toEqual([DEFAULT_FORM_ID, DEFAULT_FORM_NAME, 'lo']);
  expect(form.fields).toEqual(['ticket', 'date', 'unit', 'truck', 'gross', 'tare', 'wet', 'status'].map((id) =>
    entry(id, { required: id === 'unit' || id === 'truck' })));
  expect(loads.fields.filter(isFormInputField).map((f) => f.id)).toEqual(['ticket', 'date', 'unit', 'truck', 'gross', 'tare', 'wet', 'status']);
});

test('inputs are shown entries and hidden ones whose default was dropped; calculated entries are shown lines', () => {
  const entries = [entry('unit'), entry('net'), entry('date', { hidden: true, default: 'today' }), entry('truck', { hidden: true }),
    entry('gone'), entry('gross'), entry('uname')];
  expect(ids(formInputs(entries, loads))).toEqual(['unit', 'truck', 'gross']);
  expect(ids(formShows(entries, loads))).toEqual(['net', 'uname']);
  const gross = loads.fields.find((f) => f.id === 'gross')!;
  const unit = loads.fields.find((f) => f.id === 'unit')!;
  expect([isRequiredOn(entry('gross'), gross), isRequiredOn(entry('gross', { required: true }), gross), isRequiredOn(entry('unit'), unit)])
    .toEqual([false, true, true]);
});

test('a form must hold the fields the table requires, give hidden fields a default, and only show calculated ones', () => {
  const good = [entry('unit', { keep: true }), entry('truck', { hidden: true, default: '5' }), entry('net'), entry('date', { hidden: true, default: 'today' })];
  expect(formDesignProblems(good, loads)).toEqual({});
  expect(formDesignProblems([entry('ticket')], loads)).toEqual({ fields: 'Fields the table requires must be on the form: Farm unit, Truck' });
  expect(formDesignProblems([entry('unit'), entry('truck'), entry('net', { required: true }), entry('uname', { default: 'x' }),
    entry('gross', { hidden: true }), entry('wet', { hidden: true, default: false })], loads)).toEqual({
    net: 'A calculated field can only be shown',
    uname: 'A calculated field can only be shown',
    gross: 'A field that is not shown needs a default',
  });
});

test('todayIn gives the date in the zone at that instant, either side of midnight, and UTC for an unknown zone', () => {
  expect(todayIn('Pacific/Kiritimati', new Date('2026-12-05T09:59:00Z'))).toBe('2026-12-05');
  expect(todayIn('Pacific/Kiritimati', new Date('2026-12-05T10:00:00Z'))).toBe('2026-12-06');
  expect(todayIn('America/Los_Angeles', new Date('2026-12-05T07:59:00Z'))).toBe('2026-12-04');
  expect(todayIn('America/Los_Angeles', new Date('2026-12-05T08:00:00Z'))).toBe('2026-12-05');
  expect(todayIn('Mars/Olympus_Mons', new Date('2026-12-05T23:59:00Z'))).toBe('2026-12-05');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- forms`
Expected: FAIL, cannot find module `../src/forms.js`.

- [ ] **Step 3: Write the types and `forms.ts`**

Relative imports in `forms.ts` end in `.js`, as in `shared/src/formula/`.

- [ ] **Step 4: Run every suite and the type checks**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: form rules shared by the web app and the server"
```

---

### Task 5: Storing forms

**Files:**
- Create: `server/migrations/007_forms.sql`, `server/src/forms/service.ts`, `server/test/hauling.ts`
- Modify: `server/src/lib/common.ts` (`NameKind` gains `'Form'`), `server/src/records/validate.ts` (export `checkValue`), `server/src/schema/service.ts` (export `requireDesign`)
- Modify (expectations change): `server/test/migrate.test.ts` (the first test lists `form_fields` and `forms`, and sorts the names in the test instead of relying on the database's order, as written below)
- Test: `server/test/forms.test.ts`, `server/test/migrate.test.ts`

**Interfaces:**
- Consumes: `defaultForm`, `formDesignProblems`, `isFormInputField`, `FORM_LIMITS`, `DEFAULT_FORM_ID`, `DEFAULT_FORM_NAME` (Task 4); `designTransaction`, `lockTables`, `getTable`, `requireDesign` (schema service); `checkName`, `isUuid`, `notFound`, `isUniqueViolation` (`lib/common.ts`); `RecordStore.get` (to name a link default's record).
- Produces:

```sql
-- 007_forms.sql
create table core.forms (
  id uuid primary key,
  table_id uuid not null references core.tables on delete cascade,
  name text not null,
  position integer not null,
  created_at timestamptz not null default now());
create unique index on core.forms (table_id, lower(name));
create table core.form_fields (
  form_id uuid not null references core.forms on delete cascade,
  field_id uuid not null references core.fields on delete cascade,
  position integer not null,
  required boolean not null default false,
  default_value jsonb,
  keep boolean not null default false,
  hidden boolean not null default false,
  primary key (form_id, field_id));
create index on core.form_fields (field_id);
```

```ts
// validate.ts
export function checkValue(field: FieldDef, v: unknown): { value: string | boolean | null } | { error: string };   // now exported, unchanged
// forms/service.ts
export async function listForms(pool: Pool, ctx: AccessContext, tableId: string): Promise<FormSummary[]>;
//   `view`; the default form's summary first, then the table's forms by position, id
export async function readForm(pool: Pool, store: RecordStore, ctx: AccessContext, formId: string): Promise<{ form: FormDef; table: TableDef }>;
//   `view`; not_found for a malformed id, an unknown form, or one whose table is not in ctx's app
export async function createForm(pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, input: unknown): Promise<FormDef>;
export async function updateForm(pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, patch: unknown): Promise<FormDef>;
export async function deleteForm(pool: Pool, ctx: AccessContext, formId: string): Promise<void>;
export async function tableIdOfForm(pool: Pool, formId: string): Promise<string | null>;   // null when malformed or unknown
// server/test/hauling.ts
export interface Hauling {
  h: Harness; ctx: AccessContext; store: RecordStore; cookie: string;
  units: TableDef; trucks: TableDef; loads: TableDef;          // reloaded by reload()
  f: { unitName: string; truckName: string; ticket: string; date: string; unit: string; truck: string; gross: string;
       tare: string; net: string; notes: string };
  r: { north: RecordDto; south: RecordDto; truck1: RecordDto; truck2: RecordDto };
  reload(): Promise<void>;
}
export async function buildHauling(make: () => Promise<Harness>): Promise<Hauling>;
//   app 'Hauling'. Farm Units: Name (text, required); records North 40, South 80. Trucks: Name (text, required); records
//   Truck 1, Truck 2. Loads, fields added in this order: Ticket (text), Date (date), Farm unit (link to Farm Units,
//   required), Truck (link to Trucks, required), Gross, Tare (number), Net weight = [Gross] - [Tare], Notes (text).
export const entry: (fieldId: string, extra?: Partial<FormFieldInput>) => FormFieldInput;   // hidden, required, keep false; default null
export function loadEntry(s: Hauling, name?: string): FormInput;
//   name 'Load entry' unless given; entries in order: Farm unit (keep), Truck (keep), Ticket, Gross (required), Tare,
//   Net weight, Date (hidden, default 'today')
```

- Writes take the table's `core.tables` row `for update` (and, for a change or delete, then the form row `for update`) inside `designTransaction`, after `requireDesign(ctx, tableId)`, and read the table's fields after the lock, so a field added, deleted or made required meanwhile is seen.
- A form body is checked in this order, all problems answered together as field messages: `name` by `checkName(raw, 'Form')`; `fields` must be an array of objects each with a string `fieldId` and, when present, boolean `hidden`, `required` and `keep` (missing ones are false) and a `default` that is a string, boolean or null (missing is null), else `fields`: `Give the form's fields as a list`; each `fieldId` must be a uuid of a field of this table, else `fields`: `Choose fields of this table`; no field twice, else `fields`: `A field can be on a form only once`; then `formDesignProblems`; then each non-null default by its field's kind, keyed by the field id: a date's `'today'` is kept as it is; otherwise `checkValue(field, default)` gives the value to store or its message (`Enter a number`, `Enter a real date`, `Choose yes or no`, `Pick one of the listed choices`, `Pick a record from the list`, `Keep this under 10,000 characters`), a blank text default is stored as null, and a link default must also be a record of the target table (read with `store.get`), else `That record no longer exists`.
- A name taken in the table, ignoring case, is `conflict`: `A form named "<name>" already exists`. A 51st form is `invalid`: `A table can have up to 50 forms`. A change with neither `name` nor `fields` changes nothing and returns the form.
- Entries are written by deleting the form's `core.form_fields` rows and inserting the new ones in one `insert … select … from unnest(…)` statement that binds one array per column, so the bound values do not grow with the number of entries.
- `readForm` returns the stored entries in position order with each default as read: a link default becomes `{ id, label }` through `store.get` on the target table, or null when that answers `not_found` or `forbidden`; a choice default not among the field's current choices is null; entries whose field is gone cannot exist (the foreign key removes them). Nothing is written when a default is dropped.
- `createForm` and `updateForm` return `readForm`'s form. A form belongs to the app of its table; every form-id function answers `not_found` for another app's or another account's form.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/hauling.ts
// Farm Units / Trucks / Loads fixture for the form tests.
import type { FormFieldInput, FormInput, Me, RecordDto, TableDef } from '@shortline/shared';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness } from './harness.js';

export interface Hauling {
  h: Harness; ctx: AccessContext; store: RecordStore; cookie: string;
  units: TableDef; trucks: TableDef; loads: TableDef;
  f: { unitName: string; truckName: string; ticket: string; date: string; unit: string; truck: string; gross: string;
       tare: string; net: string; notes: string };
  r: { north: RecordDto; south: RecordDto; truck1: RecordDto; truck2: RecordDto };
  reload(): Promise<void>;
}

export const entry = (fieldId: string, extra: Partial<FormFieldInput> = {}): FormFieldInput =>
  ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

export async function buildHauling(make: () => Promise<Harness>): Promise<Hauling> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Hauling' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const fu = await createTable(h.pool, ctx, 'Farm Units');
  const tr = await createTable(h.pool, ctx, 'Trucks');
  const lo = await createTable(h.pool, ctx, 'Loads');
  const unitName = await add(fu.id, { name: 'Name', type: 'text', required: true });
  const truckName = await add(tr.id, { name: 'Name', type: 'text', required: true });
  const ticket = await add(lo.id, { name: 'Ticket', type: 'text' });
  const date = await add(lo.id, { name: 'Date', type: 'date' });
  const unit = await add(lo.id, { name: 'Farm unit', type: 'link', required: true, config: { targetTableId: fu.id } });
  const truck = await add(lo.id, { name: 'Truck', type: 'link', required: true, config: { targetTableId: tr.id } });
  const gross = await add(lo.id, { name: 'Gross', type: 'number' });
  const tare = await add(lo.id, { name: 'Tare', type: 'number' });
  const net = await add(lo.id, { name: 'Net weight', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  const notes = await add(lo.id, { name: 'Notes', type: 'text' });
  const store = new RecordStore(h.pool, authorize);
  const units = (await getTable(h.pool, fu.id))!;
  const trucks = (await getTable(h.pool, tr.id))!;
  const s: Hauling = {
    h, ctx, store, cookie: owner.cookie, units, trucks, loads: (await getTable(h.pool, lo.id))!,
    f: { unitName, truckName, ticket, date, unit, truck, gross, tare, net, notes },
    r: {
      north: await store.create(ctx, units, { [unitName]: 'North 40' }),
      south: await store.create(ctx, units, { [unitName]: 'South 80' }),
      truck1: await store.create(ctx, trucks, { [truckName]: 'Truck 1' }),
      truck2: await store.create(ctx, trucks, { [truckName]: 'Truck 2' }),
    },
    async reload() {
      s.units = (await getTable(h.pool, fu.id))!;
      s.trucks = (await getTable(h.pool, tr.id))!;
      s.loads = (await getTable(h.pool, lo.id))!;
    },
  };
  return s;
}

export function loadEntry(s: Hauling, name = 'Load entry'): FormInput {
  const { f } = s;
  return { name, fields: [entry(f.unit, { keep: true }), entry(f.truck, { keep: true }), entry(f.ticket), entry(f.gross, { required: true }),
    entry(f.tare), entry(f.net), entry(f.date, { hidden: true, default: 'today' })] };
}
```

```ts
// server/test/forms.test.ts
import type { FormDef, Me } from '@shortline/shared';
import type { AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { createForm, deleteForm, listForms, readForm, updateForm } from '../src/forms/service.js';
import { addField, createTable, getTable, updateField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, entry, loadEntry, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const create = (s: Hauling, input: unknown, tableId = s.loads.id) => createForm(s.h.pool, s.store, s.ctx, tableId, input);
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const formCount = async (s: Hauling) => (await s.h.pool.query('select count(*)::int as n from core.forms')).rows[0].n as number;

test('a form stores its entries in order and reads them back', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, loadEntry(s));
  expect(form).toEqual({ id: expect.stringMatching(UUID), tableId: s.loads.id, name: 'Load entry', fields: [
    entry(f.unit, { keep: true }), entry(f.truck, { keep: true }), entry(f.ticket), entry(f.gross, { required: true }),
    entry(f.tare), entry(f.net), entry(f.date, { hidden: true, default: 'today' })] });
  const rows = (await s.h.pool.query('select field_id, position, default_value from core.form_fields where form_id = $1 order by position', [form.id])).rows;
  expect(rows.map((r) => [r.field_id, r.position, r.default_value])).toEqual([
    [f.unit, 0, null], [f.truck, 1, null], [f.ticket, 2, null], [f.gross, 3, null], [f.tare, 4, null], [f.net, 5, null], [f.date, 6, 'today']]);
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form).toEqual(form);
});

test('defaults are kept in stored form and read back by kind; a link default reads with its record name', async () => {
  const s = await buildHauling(makeHarness);
  const { f, r } = s;
  const form = await create(s, { name: 'Defaults', fields: [entry(f.unit, { default: r.north.id }), entry(f.truck, { default: r.truck1.id }),
    entry(f.ticket, { default: 'T-' }), { ...entry(f.tare), default: 30000 }, entry(f.gross, { default: '80000.50' }),
    entry(f.date, { default: '2026-12-05' }), entry(f.notes, { default: '' })] });
  expect(form.fields.map((e) => e.default)).toEqual([{ id: r.north.id, label: 'North 40' }, { id: r.truck1.id, label: 'Truck 1' },
    'T-', '30000', '80000.50', '2026-12-05', null]);
  const stored = (await s.h.pool.query('select default_value from core.form_fields where form_id = $1 order by position', [form.id])).rows;
  expect(stored.map((x) => x.default_value)).toEqual([r.north.id, r.truck1.id, 'T-', '30000', '80000.50', '2026-12-05', null]);
});

test('a default whose record or choice is gone reads as no default, and nothing is written', async () => {
  const s = await buildHauling(makeHarness);
  const { f, r } = s;
  const status = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Status', type: 'choice', options: ['Full', 'Partial'] })).id;
  const form = await create(s, { name: 'Defaults', fields: [entry(f.unit, { default: r.south.id }), entry(f.truck, { hidden: true, default: r.truck2.id }),
    entry(status, { default: 'Partial' })] });
  await s.store.delete(s.ctx, s.units, r.south.id);
  await s.store.delete(s.ctx, s.trucks, r.truck2.id);
  await updateField(s.h.pool, s.ctx, status, { options: ['Full'] });
  const read = (await readForm(s.h.pool, s.store, s.ctx, form.id)).form;
  expect(read.fields.map((e) => [e.fieldId, e.hidden, e.default])).toEqual([[f.unit, false, null], [f.truck, true, null], [status, false, null]]);
  const stored = (await s.h.pool.query('select default_value from core.form_fields where form_id = $1 order by position', [form.id])).rows;
  expect(stored.map((x) => x.default_value)).toEqual([r.south.id, r.truck2.id, 'Partial']);
});

test('the default form comes first in the list, then custom forms by position', async () => {
  const s = await buildHauling(makeHarness);
  const b = await create(s, loadEntry(s, 'Quick load'));
  const a = await create(s, loadEntry(s, 'A load'));
  expect(await listForms(s.h.pool, s.ctx, s.loads.id)).toEqual([
    { id: 'default', tableId: s.loads.id, name: 'All fields' },
    { id: b.id, tableId: s.loads.id, name: 'Quick load' },
    { id: a.id, tableId: s.loads.id, name: 'A load' }]);
  expect(await listForms(s.h.pool, s.ctx, s.units.id)).toEqual([{ id: 'default', tableId: s.units.id, name: 'All fields' }]);
});

test('a change replaces the name, or the entries whole, or both; a delete removes the form and its entries', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await create(s, loadEntry(s));
  const renamed = await updateForm(s.h.pool, s.store, s.ctx, form.id, { name: '  Scale ticket ' });
  expect([renamed.name, renamed.fields]).toEqual(['Scale ticket', form.fields]);
  const short = [entry(f.truck), entry(f.unit), entry(f.notes, { keep: true })];
  const changed = await updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: short });
  expect([changed.name, changed.fields]).toEqual(['Scale ticket', short]);
  expect(await updateForm(s.h.pool, s.store, s.ctx, form.id, {})).toEqual(changed);
  await deleteForm(s.h.pool, s.ctx, form.id);
  await expect(readForm(s.h.pool, s.store, s.ctx, form.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await s.h.pool.query('select 1 from core.form_fields where form_id = $1', [form.id])).rowCount).toBe(0);
});

test('a form body is checked, every problem answered together, and nothing is stored', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const other = await createTable(s.h.pool, s.ctx, 'Other');
  const elsewhere = (await addField(s.h.pool, s.ctx, other.id, { name: 'X', type: 'text' })).id;
  const base = loadEntry(s).fields;
  await refused(create(s, { name: ' ', fields: base }), { name: "Form name can't be blank" });
  await refused(create(s, { name: 'x'.repeat(81), fields: base }), { name: 'Keep the name under 80 characters' });
  await refused(create(s, { name: 'A', fields: 'all' }), { fields: "Give the form's fields as a list" });
  await refused(create(s, { name: 'A', fields: [...base, { fieldId: f.notes, keep: 'yes' }] }), { fields: "Give the form's fields as a list" });
  await refused(create(s, { name: 'A', fields: [...base, entry(elsewhere)] }), { fields: 'Choose fields of this table' });
  await refused(create(s, { name: 'A', fields: [...base, entry('not-a-uuid')] }), { fields: 'Choose fields of this table' });
  await refused(create(s, { name: 'A', fields: [...base, entry(f.ticket)] }), { fields: 'A field can be on a form only once' });
  await refused(create(s, { name: '', fields: [entry(f.ticket), entry(f.net, { keep: true }), entry(f.gross, { hidden: true })] }), {
    name: "Form name can't be blank",
    fields: 'Fields the table requires must be on the form: Farm unit, Truck',
    [f.net]: 'A calculated field can only be shown',
    [f.gross]: 'A field that is not shown needs a default',
  });
  await refused(create(s, { name: 'A', fields: [entry(f.unit, { default: '999999' }), entry(f.truck, { default: 'Truck 1' }),
    entry(f.gross, { default: 'heavy' }), entry(f.date, { default: 'tomorrow' }), entry(f.ticket, { default: 'x'.repeat(10001) })] }), {
    [f.unit]: 'That record no longer exists',
    [f.truck]: 'Pick a record from the list',
    [f.gross]: 'Enter a number',
    [f.date]: 'Enter a real date',
    [f.ticket]: 'Keep this under 10,000 characters',
  });
  expect(await formCount(s)).toBe(0);
});

test('names are unique in a table ignoring case, and a table can have 50 forms', async () => {
  const s = await buildHauling(makeHarness);
  await create(s, loadEntry(s));
  await expect(create(s, loadEntry(s, 'LOAD ENTRY'))).rejects.toMatchObject({ code: 'conflict', message: 'A form named "LOAD ENTRY" already exists' });
  for (let i = 1; i < 50; i++) await create(s, loadEntry(s, `Form ${i}`));
  await expect(create(s, loadEntry(s, 'One more'))).rejects.toMatchObject({ code: 'invalid', message: 'A table can have up to 50 forms' });
  expect(await formCount(s)).toBe(50);
});

test('a form with every field of a 200-field table is stored with one statement', async () => {
  const s = await buildHauling(makeHarness);
  const wide = await createTable(s.h.pool, s.ctx, 'Wide');
  for (let i = 0; i < 200; i++) await addField(s.h.pool, s.ctx, wide.id, { name: `F${i}`, type: 'text' });
  const fields = (await getTable(s.h.pool, wide.id))!.fields.map((x) => entry(x.id, { default: 'x', keep: true }));
  const form: FormDef = await create(s, { name: 'Everything', fields }, wide.id);
  expect(form.fields).toHaveLength(200);
}, 60_000);

test('forms of another app or account, and malformed ids, are not found', async () => {
  const s = await buildHauling(makeHarness);
  const form = await create(s, loadEntry(s));
  const otherApp = await contextOf(s, s.cookie, 'Other app');
  const stranger = await contextOf(s, (await s.h.signUpVerified()).cookie, 'Theirs');
  for (const ctx of [otherApp, stranger]) {
    for (const id of [form.id, 'default', 'not-a-uuid', '00000000-0000-0000-0000-000000000000']) {
      await expect(readForm(s.h.pool, s.store, ctx, id)).rejects.toMatchObject({ code: 'not_found' });
      await expect(updateForm(s.h.pool, s.store, ctx, id, { name: 'Mine' })).rejects.toMatchObject({ code: 'not_found' });
      await expect(deleteForm(s.h.pool, ctx, id)).rejects.toMatchObject({ code: 'not_found' });
    }
    await expect(createForm(s.h.pool, s.store, ctx, s.loads.id, loadEntry(s))).rejects.toMatchObject({ code: 'not_found' });
  }
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form.name).toBe('Load entry');
});

/** A new app of the account signed in with this cookie, as an access context. */
async function contextOf(s: Hauling, cookie: string, appName: string): Promise<AccessContext> {
  const me = (await s.h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json() as Me;
  const made = await s.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie }, payload: { name: appName } });
  return resolveAppContext(s.h.pool, me, made.json().id as string);
}
```

```ts
// server/test/migrate.test.ts (changed: the first test)
test('migrations create the core tables and are safe to rerun', async () => {
  const h = await makeHarness();                       // already ran them once
  const { rows } = await h.pool.query(`select table_name from information_schema.tables where table_schema = 'core'`);
  expect(rows.map((r) => r.table_name as string).sort()).toEqual([
    'accounts', 'app_admins', 'apps', 'email_tokens', 'fields', 'form_fields', 'forms',
    'login_failures', 'sessions', 'tables', 'users']);
  expect(await runMigrations(h.pool)).toEqual([]);
});
```

```ts
// server/test/migrate.test.ts (added)
test('007 keeps forms and their entries, removed with their table or field', async () => {
  const h = await makeHarness();
  const cols = await h.pool.query(`select column_name, is_nullable from information_schema.columns
    where table_schema = 'core' and table_name = 'form_fields'`);
  expect(Object.fromEntries(cols.rows.map((c) => [c.column_name, c.is_nullable]))).toEqual({
    form_id: 'NO', field_id: 'NO', position: 'NO', required: 'NO', default_value: 'YES', keep: 'NO', hidden: 'NO' });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- forms migrate`
Expected: FAIL, cannot find module `../src/forms/service.js`; the core tables do not include `forms`.

- [ ] **Step 3: Write the migration, the service and the fixture**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: store custom forms with their fields, order and defaults"
```

---

### Task 6: Design changes that touch forms

**Files:**
- Modify: `server/src/schema/service.ts` (`addField`, `updateField`), `server/src/forms/service.ts` (`formsLacking`)
- Test: `server/test/form-design.test.ts`

**Interfaces:**
- Consumes: `createForm`, `updateForm`, `deleteForm`, `readForm` (Task 5); `buildHauling`, `entry`, `loadEntry` (Task 5).
- Produces:

```ts
// forms/service.ts
export async function formsLacking(q: Queryable, tableId: string, fieldId: string | null): Promise<string[]>;
//   names of the table's forms with no entry for the field (every form of the table when fieldId is null), by position, id
```

- `updateField` that turns `required` on for a field (it was off) and `addField` with `required: true` run `formsLacking` inside their transaction, after their table row is locked; when it names any form they are refused with the field message `required`: `These forms would stop working: <names joined with ", ">`, and nothing changes. Turning `required` off, and every other change, is unaffected.
- Deleting a field removes its entries from every form (the foreign key's cascade); deleting a table removes its forms. No delete is refused because of a form: a deleted field leaves its table too, so no form can be left needing it (see Decisions).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/form-design.test.ts
import { AppError } from '../src/errors.js';
import { createForm, deleteForm, formsLacking, readForm, updateForm } from '../src/forms/service.js';
import { addField, deleteField, deleteTable, getTable, updateField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, entry, loadEntry } from './hauling.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;

test('making a field required is refused while a form lacks it, naming the forms', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s, 'Load entry'));
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s, 'Quick load'));
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s, 'With notes'), fields: [...loadEntry(s).fields, entry(f.notes)] });
  await expect(updateField(s.h.pool, s.ctx, f.notes, { required: true })).rejects.toMatchObject({
    code: 'invalid', fields: { required: 'These forms would stop working: Load entry, Quick load' } });
  expect((await getTable(s.h.pool, s.loads.id))!.fields.find((x) => x.id === f.notes)!.required).toBe(false);
  await updateField(s.h.pool, s.ctx, f.gross, { required: true });
  await updateField(s.h.pool, s.ctx, f.gross, { required: false });
});

test('a field hidden on a form with a default counts as on the form', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s), fields: [...loadEntry(s).fields, entry(f.notes, { hidden: true, default: 'Dry' })] });
  expect((await updateField(s.h.pool, s.ctx, f.notes, { required: true })).required).toBe(true);
});

test('adding a required field is refused while the table has forms; adding one that is not required is not', async () => {
  const s = await buildHauling(makeHarness);
  await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s));
  await expect(addField(s.h.pool, s.ctx, s.loads.id, { name: 'Moisture', type: 'number', required: true })).rejects.toMatchObject({
    code: 'invalid', fields: { required: 'These forms would stop working: Load entry' } });
  expect((await getTable(s.h.pool, s.loads.id))!.fields.map((x) => x.name)).not.toContain('Moisture');
  await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Moisture', type: 'number' });
  await addField(s.h.pool, s.ctx, s.units.id, { name: 'Acres', type: 'number', required: true });
});

test('deleting a field takes it off every form, and deleting a table deletes its forms', async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { ...loadEntry(s), fields: [...loadEntry(s).fields, entry(f.notes)] });
  await deleteField(s.h.pool, s.ctx, f.notes);
  expect((await readForm(s.h.pool, s.store, s.ctx, form.id)).form.fields.map((e) => e.fieldId)).toEqual(loadEntry(s).fields.map((e) => e.fieldId));
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  expect((await s.h.pool.query('select count(*)::int as n from core.forms')).rows[0].n).toBe(0);
  expect((await s.h.pool.query('select count(*)::int as n from core.form_fields')).rows[0].n).toBe(0);
});

/** Every rejection is an AppError with one of these codes; a Postgres error fails the test. */
function expectOnly(results: PromiseSettledResult<unknown>[], codes: string[]): void {
  for (const r of results) {
    if (r.status === 'rejected') {
      expect(r.reason, String((r.reason as { code?: string }).code)).toBeInstanceOf(AppError);
      expect(codes).toContain((r.reason as AppError).code);
    }
  }
}

test(`making a field required racing taking it off a form ${ROUNDS} times never leaves a form without a required field`, async () => {
  const s = await buildHauling(makeHarness);
  const { f } = s;
  const withNotes = [...loadEntry(s).fields, entry(f.notes)];
  for (let i = 0; i < ROUNDS; i++) {
    const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: `Race ${i}`, fields: withNotes });
    const results = await Promise.allSettled([
      updateField(s.h.pool, s.ctx, f.notes, { required: true }),
      updateForm(s.h.pool, s.store, s.ctx, form.id, { fields: loadEntry(s).fields }),
    ]);
    expectOnly(results, ['invalid']);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const required = (await getTable(s.h.pool, s.loads.id))!.fields.find((x) => x.id === f.notes)!.required;
    if (required) expect(await formsLacking(s.h.pool, s.loads.id, f.notes)).toEqual([]);
    await updateField(s.h.pool, s.ctx, f.notes, { required: false });
    await deleteForm(s.h.pool, s.ctx, form.id);
  }
});
```

The race test requires exactly one success: whichever goes second sees the other's change, because the form change reads the table's fields after taking the table row's lock (Task 5) and the field change checks forms after taking the same lock. Both take the table row first, so neither waits on the other in the opposite order and no `busy` answer is expected.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- form-design`
Expected: FAIL, `formsLacking` is not exported; `required: true` is accepted although Load entry lacks Notes.

- [ ] **Step 3: Write `formsLacking` and the two checks**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: refuse a requirement a form would break, and keep forms in step with deleted fields and tables"
```

---
### Task 7: Form routes over HTTP

**Files:**
- Create: `server/src/forms/routes.ts`
- Modify: `server/src/forms/service.ts` (`listAppForms`), `server/src/app.ts` (register the form routes)
- Test: `server/test/forms.routes.test.ts`

**Interfaces:**
- Consumes: Tasks 5 and 6; `resolveTableContext`, `resolveAppContext`; `accountTimeZone`.
- Produces:

```ts
// forms/service.ts
export async function listAppForms(pool: Pool, ctx: AccessContext): Promise<AppFormSummary[]>;
//   the custom forms of every table of the app, by lower(table name), table id, form position, form id; one query
// forms/routes.ts
export function registerFormRoutes(app: FastifyInstance, deps: { pool: Pool }): void;   // its own RecordStore with { log: app.log }
```

| Route | Answer |
| --- | --- |
| `GET /api/tables/:tableId/forms` | 200 `FormSummary[]`, the default form first |
| `POST /api/tables/:tableId/forms` `{ name, fields }` | 201 `FormDef` |
| `GET /api/apps/:appId/forms` | 200 `AppFormSummary[]` |
| `GET /api/forms/:formId` | 200 `FormView`: the form as `readForm` gives it, its table as `GET /api/tables/:tableId` gives it, and the account's time zone |
| `PATCH /api/forms/:formId` `{ name?, fields? }` | 200 `FormDef` |
| `DELETE /api/forms/:formId` | 204 |

- A form-id route finds its table with `tableIdOfForm` (null → 404) and its context with `resolveTableContext`, as the field routes do with `tableIdOfField`. A body that is not an object is treated as `{}`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/forms.routes.test.ts
import type { AppFormSummary, FormView } from '@shortline/shared';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const entry = (fieldId: string, extra: object = {}) => ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

/** App Hauling with Farm Units (Name, required) and Loads (Ticket, Farm unit link required, Gross), over HTTP. */
async function setup() {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const as = (cookie: string) => (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const call = as(o.cookie);
  const app = (await call('POST', '/api/apps', { name: 'Hauling' })).json().id as string;
  const units = (await call('POST', `/api/apps/${app}/tables`, { name: 'Farm Units' })).json().id as string;
  const loads = (await call('POST', `/api/apps/${app}/tables`, { name: 'Loads' })).json().id as string;
  const unitName = (await call('POST', `/api/tables/${units}/fields`, { name: 'Name', type: 'text', required: true })).json().id as string;
  const ticket = (await call('POST', `/api/tables/${loads}/fields`, { name: 'Ticket', type: 'text' })).json().id as string;
  const unit = (await call('POST', `/api/tables/${loads}/fields`, { name: 'Farm unit', type: 'link', required: true, config: { targetTableId: units } })).json().id as string;
  const gross = (await call('POST', `/api/tables/${loads}/fields`, { name: 'Gross', type: 'number' })).json().id as string;
  const north = (await call('POST', `/api/tables/${units}/records`, { values: { [unitName]: 'North 40' } })).json().id as string;
  const body = { name: 'Load entry', fields: [entry(unit, { keep: true, default: north }), entry(ticket), entry(gross, { required: true })] };
  return { h, as, call, app, units, loads, ticket, unit, gross, north, body };
}

test('forms over HTTP: create, list, open for filling in, change and delete', async () => {
  const s = await setup();
  const created = await s.call('POST', `/api/tables/${s.loads}/forms`, s.body);
  expect(created.statusCode).toBe(201);
  const id = created.json().id as string;
  expect(created.json().fields[0]).toEqual(entry(s.unit, { keep: true, default: { id: s.north, label: 'North 40' } }));
  expect((await s.call('GET', `/api/tables/${s.loads}/forms`)).json()).toEqual([
    { id: 'default', tableId: s.loads, name: 'All fields' }, { id, tableId: s.loads, name: 'Load entry' }]);
  const view = (await s.call('GET', `/api/forms/${id}`)).json() as FormView;
  expect([view.form.name, view.table.id, view.table.name, view.timeZone]).toEqual(['Load entry', s.loads, 'Loads', 'UTC']);
  expect(view.table.fields.map((f) => f.name)).toEqual(['Ticket', 'Farm unit', 'Gross']);
  const changed = await s.call('PATCH', `/api/forms/${id}`, { name: 'Scale ticket' });
  expect([changed.statusCode, changed.json().name]).toEqual([200, 'Scale ticket']);
  expect((await s.call('GET', `/api/apps/${s.app}/forms`)).json() as AppFormSummary[]).toEqual([
    { id, tableId: s.loads, name: 'Scale ticket', tableName: 'Loads' }]);
  expect((await s.call('DELETE', `/api/forms/${id}`)).statusCode).toBe(204);
  expect((await s.call('GET', `/api/forms/${id}`)).statusCode).toBe(404);
  expect((await s.call('GET', `/api/apps/${s.app}/forms`)).json()).toEqual([]);
});

test('refusals answer in the ApiError shape with their status', async () => {
  const s = await setup();
  const missing = await s.call('POST', `/api/tables/${s.loads}/forms`, { name: 'Bad', fields: [entry(s.ticket)] });
  expect([missing.statusCode, missing.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { fields: 'Fields the table requires must be on the form: Farm unit' } } }]);
  await s.call('POST', `/api/tables/${s.loads}/forms`, s.body);
  const taken = await s.call('POST', `/api/tables/${s.loads}/forms`, { ...s.body, name: 'load ENTRY' });
  expect([taken.statusCode, taken.json().error]).toEqual([409, { code: 'conflict', message: 'A form named "load ENTRY" already exists' }]);
  expect((await s.call('PATCH', '/api/forms/default', { name: 'X' })).statusCode).toBe(404);
  const notes = (await s.call('POST', `/api/tables/${s.loads}/fields`, { name: 'Notes', type: 'text' })).json().id as string;
  const required = await s.call('PATCH', `/api/fields/${notes}`, { required: true });
  expect([required.statusCode, required.json().error.fields]).toEqual([422, { required: 'These forms would stop working: Load entry' }]);
});

test('another account sees none of it', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.loads}/forms`, s.body)).json().id as string;
  const stranger = s.as((await s.h.signUpVerified()).cookie);
  for (const [method, url, payload] of [
    ['GET', `/api/forms/${id}`], ['PATCH', `/api/forms/${id}`, { name: 'Mine' }], ['DELETE', `/api/forms/${id}`],
    ['GET', `/api/tables/${s.loads}/forms`], ['POST', `/api/tables/${s.loads}/forms`, s.body], ['GET', `/api/apps/${s.app}/forms`],
    ['GET', '/api/forms/not-a-uuid'],
  ] as const) {
    const res = await stranger(method, url, payload);
    expect([method, url, res.statusCode, res.json().error.code]).toEqual([method, url, 404, 'not_found']);
  }
  expect((await s.call('GET', `/api/forms/${id}`)).json().form.name).toBe('Load entry');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- forms.routes`
Expected: FAIL, every form route answers 404.

- [ ] **Step 3: Write `listAppForms` and the routes, and register them**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: form routes"
```

---

### Task 8: Saving a record through a form

**Files:**
- Create: `server/src/forms/records.ts`
- Modify: `server/src/forms/routes.ts` (two record routes), `server/src/records/routes.ts` (export `valuesOf`), `server/src/records/validate.ts` (export `isMissingInput`; `validateRecordInput` uses it for both of its required checks)
- Test: `server/test/form-records.test.ts`, `server/test/validate.test.ts`

**Interfaces:**
- Consumes: `readForm` (Task 5); `formInputs`, `formShows`, `isRequiredOn`, `NOT_ON_FORM` (Task 4); `RecordStore.create`, `RecordStore.update`; `validateRecordInput`, `checkValue`; `accountTimeZone`.
- Produces:

```ts
// validate.ts
export function isMissingInput(field: FieldDef, raw: unknown): boolean;
//   nothing there for Required: undefined, null, or a value checkValue reads as null or as text of only spaces
// forms/records.ts
export type FormValues = { ok: true; values: Record<string, unknown> } | { ok: false; fields: Record<string, string> };
export function formValues(form: FormDef, table: TableDef, input: Record<string, unknown>, mode: 'create' | 'update', today: string | null): FormValues;
export async function createThroughForm(pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, input: Record<string, unknown>): Promise<RecordDto>;
export async function updateThroughForm(pool: Pool, store: RecordStore, ctx: AccessContext, formId: string, recordId: string,
  version: number, input: Record<string, unknown>): Promise<RecordDto>;
```

| Route | Answer |
| --- | --- |
| `POST /api/forms/:formId/records` `{ values }` | 201 `RecordDto` |
| `PATCH /api/forms/:formId/records/:recordId` `{ version, values }` | 200 `RecordDto` |

- `formValues`, for the form as `readForm` gives it:
  - every key of `input` with a value other than `undefined` must be one of `formInputs(form.fields, table)`, else that key gets `NOT_ON_FORM` (a hidden field with a default, a calculated line, a field of the table not on the form, and an unknown id alike);
  - every input with `isRequiredOn` true gets `This field is required` when `isMissingInput` holds for it: on create whether or not it was sent; on update only when it was sent;
  - on create, each hidden entry with a default (not an input) adds its value: `today` for a date's `'today'`, the record id for a link default, the stored value otherwise. Shown defaults are never added: they are only what the page starts with;
  - when there are problems, the values left after them are also run through `validateRecordInput(table.fields, rest, mode, new Set())` and its messages are added for keys without one, so one answer carries every message.
- `createThroughForm` reads the form (`readForm`), works out today with `select core.formula_today($1)::text` and the account's zone only when the form has a hidden `'today'` default, applies `formValues`, and passes the values to `store.create`; `updateThroughForm` does the same for `store.update`. Everything else (types, links, required fields of the table, versions, access) is the store's, with its messages.
- The default form has no routes here: `/api/forms/default/records` answers 404, and the default form saves through the existing record routes.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/form-records.test.ts
import { createForm } from '../src/forms/service.js';
import { createThroughForm, updateThroughForm } from '../src/forms/records.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, entry, loadEntry, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const loadCount = async (s: Hauling) => (await s.store.list(s.ctx, s.loads, {})).items.length;

async function withLoadEntry() {
  const s = await buildHauling(makeHarness);
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, loadEntry(s));
  const typed = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.ticket]: 'T-100', [s.f.gross]: 80000, [s.f.tare]: 30000 };
  return { s, form, typed };
}

test('a hidden today default is the account\'s date at the moment of saving', async () => {
  const { s, form, typed } = await withLoadEntry();
  await s.h.pool.query(`update core.accounts set time_zone = 'Pacific/Kiritimati' where id = $1`, [s.ctx.accountId]);
  const zoneToday = async () => (await s.h.pool.query(`select core.formula_today('Pacific/Kiritimati')::text as d`)).rows[0].d as string;
  const before = await zoneToday();
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed);
  const after = await zoneToday();
  expect([before, after]).toContain(saved.values[s.f.date]);
  expect(saved.values).toMatchObject({ [s.f.ticket]: 'T-100', [s.f.gross]: 80000, [s.f.tare]: 30000, [s.f.net]: 50000, [s.f.notes]: null,
    [s.f.unit]: { id: s.r.north.id, label: 'North 40' } });
});

test('values are taken only for the form\'s inputs', async () => {
  const { s, form, typed } = await withLoadEntry();
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [s.f.notes]: 'Wet', [s.f.date]: '2026-01-01', [s.f.net]: 1,
    'no-such-field': 'x' }), {
    [s.f.notes]: 'This field is not on this form', [s.f.date]: 'This field is not on this form',
    [s.f.net]: 'This field is not on this form', 'no-such-field': 'This field is not on this form' });
  expect(await loadCount(s)).toBe(0);
});

test('the form\'s own requirements are checked with the store\'s messages, all in one answer', async () => {
  const { s, form, typed } = await withLoadEntry();
  const { [s.f.gross]: _gross, [s.f.unit]: _unit, ...rest } = typed;
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...rest, [s.f.tare]: 'heavy' }), {
    [s.f.gross]: 'This field is required', [s.f.unit]: 'This field is required', [s.f.tare]: 'Enter a number' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [s.f.gross]: '  ' }), { [s.f.gross]: 'This field is required' });
  expect(await loadCount(s)).toBe(0);
});

test('a shown default is not applied by the server when the entry leaves the field empty', async () => {
  const s = await buildHauling(makeHarness);
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: 'Notes', fields: [entry(s.f.unit), entry(s.f.truck),
    entry(s.f.notes, { default: 'Dry' }), entry(s.f.ticket, { hidden: true, default: 'T-0' })] });
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  expect([saved.values[s.f.notes], saved.values[s.f.ticket]]).toEqual([null, 'T-0']);
});

test('a hidden field whose default record is gone becomes an input', async () => {
  const s = await buildHauling(makeHarness);
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: 'South', fields: [entry(s.f.unit, { hidden: true, default: s.r.south.id }),
    entry(s.f.truck), entry(s.f.ticket)] });
  const hidden = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.truck]: s.r.truck1.id });
  expect(hidden.values[s.f.unit]).toEqual({ id: s.r.south.id, label: 'South 80' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id }),
    { [s.f.unit]: 'This field is not on this form' });
  await s.store.delete(s.ctx, s.loads, hidden.id);
  await s.store.delete(s.ctx, s.units, s.r.south.id);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.truck]: s.r.truck1.id }), { [s.f.unit]: 'This field is required' });
  const asked = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  expect(asked.values[s.f.unit]).toEqual({ id: s.r.north.id, label: 'North 40' });
});

test('a change through a form sends only its inputs, checks what is sent, and keeps the version check', async () => {
  const { s, form, typed } = await withLoadEntry();
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed);
  const changed = await updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, saved.version, { [s.f.gross]: 81000 });
  expect([changed.version, changed.values[s.f.gross], changed.values[s.f.date]]).toEqual([2, 81000, saved.values[s.f.date]]);
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 2, { [s.f.gross]: null }), { [s.f.gross]: 'This field is required' });
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 2, { [s.f.date]: '2026-01-01' }), { [s.f.date]: 'This field is not on this form' });
  await expect(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, 1, { [s.f.tare]: 1 }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
});

test('records through a form over HTTP; the default form and other accounts are not found', async () => {
  const { s, form, typed } = await withLoadEntry();
  const call = (cookie: string, method: 'POST' | 'PATCH', url: string, payload: object) => s.h.app.inject({ method, url, headers: { cookie }, payload });
  const created = await call(s.cookie, 'POST', `/api/forms/${form.id}/records`, { values: typed });
  expect([created.statusCode, created.json().values[s.f.ticket]]).toEqual([201, 'T-100']);
  const changed = await call(s.cookie, 'PATCH', `/api/forms/${form.id}/records/${created.json().id}`, { version: 1, values: { [s.f.tare]: 29000 } });
  expect([changed.statusCode, changed.json().values[s.f.net]]).toEqual([200, 51000]);
  const notOn = await call(s.cookie, 'POST', `/api/forms/${form.id}/records`, { values: { ...typed, [s.f.notes]: 'x' } });
  expect([notOn.statusCode, notOn.json().error.fields]).toEqual([422, { [s.f.notes]: 'This field is not on this form' }]);
  expect((await call(s.cookie, 'POST', '/api/forms/default/records', { values: typed })).statusCode).toBe(404);
  const stranger = (await s.h.signUpVerified()).cookie;
  expect((await call(stranger, 'POST', `/api/forms/${form.id}/records`, { values: typed })).statusCode).toBe(404);
  expect((await call(s.cookie, 'POST', `/api/forms/${form.id}/records`, { nothing: true })).json().error)
    .toEqual({ code: 'invalid', message: 'Some fields need attention' });
});
```

```ts
// server/test/validate.test.ts (added; F is the helper this file already has)
test('isMissingInput is the one rule for Required: nothing, null, blank text and a blank pick are missing', () => {
  const text = F('t', 'text');
  const num = F('n', 'number');
  const check = F('c', 'checkbox');
  expect([undefined, null, '', '   '].map((v) => isMissingInput(text, v))).toEqual([true, true, true, true]);
  expect([isMissingInput(text, 'x'), isMissingInput(num, 0), isMissingInput(num, ' '), isMissingInput(check, false)]).toEqual([false, false, true, false]);
  expect([isMissingInput(F('l', 'link'), ''), isMissingInput(F('l', 'link'), '7')]).toEqual([true, false]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- form-records validate`
Expected: FAIL, cannot find module `../src/forms/records.js`; `isMissingInput` is not exported.

- [ ] **Step 3: Write `isMissingInput`, `formValues`, the two save functions and the two routes**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, every existing validation test unchanged (`validateRecordInput` answers exactly as before).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: save records through a custom form, with its inputs, requirements and hidden defaults"
```

---
### Task 9: Filling in a form

**Files:**
- Create: `web/src/forms/api.ts`, `web/src/forms/FormFields.tsx`, `web/src/forms/FormEntry.tsx`, `web/src/forms/FormEdit.tsx`, `web/src/forms/FormPage.tsx`, `web/src/forms/fixtures.ts`
- Modify: `web/src/App.tsx` (routes `/forms/:formId` and `/forms/:formId/records/:recordId`), `web/src/tables/values.ts` (`WireValue`), `web/src/styles.css`
- Test: `web/src/forms/FormEntry.test.tsx`, `web/src/forms/FormEdit.test.tsx`

**Interfaces:**
- Consumes: `GET /api/forms/:formId`, `POST /api/forms/:formId/records`, `PATCH /api/forms/:formId/records/:recordId` (Tasks 7, 8); `GET /api/tables/:tableId/records/:id`; `formInputs`, `formShows`, `isRequiredOn`, `todayIn` (Task 4); `saveFailure`, `notSaved` (Task 2); `CellEditor` (live), `LinkPicker`, `displayText`, `toWire`, `sameValue`, `isLinkValue`, `recordsKey`, `NotFound`.
- Produces:

```ts
// tables/values.ts
export type WireValue = string | number | boolean | null;     // what toWire returns
// forms/api.ts
export const formsKey = (tableId: string) => ['forms', tableId] as const;
export const appFormsKey = (appId: string) => ['app-forms', appId] as const;
export const formKey = (formId: string) => ['form', formId] as const;
export function fetchForm(formId: string): Promise<FormView>;
export function fetchForms(tableId: string): Promise<FormSummary[]>;
export function fetchAppForms(appId: string): Promise<AppFormSummary[]>;
// forms/FormFields.tsx
export interface FormFieldsProps {
  table: TableDef; form: FormDef;
  values: Record<string, CellValue>; errors: Record<string, string>;
  onChange(fieldId: string, value: CellValue): void;
  saved: RecordDto | null;      // whose calculated lines to show; null on a new entry, which shows none
  disabled?: boolean;
}
export function FormFields(props: FormFieldsProps): JSX.Element;
export function focusField(fieldId: string, scroll: boolean): void;   // the first input, select or button on that field's line
// forms/FormEntry.tsx
export interface FormEntryProps {
  table: TableDef; form: FormDef; timeZone: string;
  initial?: Record<string, CellValue>;      // what the first entry starts with, over the form's defaults
  back: { to: string; label: string };
  create(values: Record<string, WireValue>): Promise<RecordDto>;
  onSaved(record: RecordDto): void;          // after Save
}
export function FormEntry(props: FormEntryProps): JSX.Element;
// forms/FormEdit.tsx
export interface FormEditProps {
  table: TableDef; form: FormDef; record: RecordDto; justSaved: boolean;
  back: { to: string; label: string };
  update(version: number, values: Record<string, WireValue>): Promise<RecordDto>;
  reload(): Promise<unknown>;               // fetches the record again; the page then shows the fresh copy
}
export function FormEdit(props: FormEditProps): JSX.Element;
// forms/fixtures.ts — written out in Step 1
```

- Page: `<section className="page form-page">` with the back link, the table's name in `<p className="form-table">` (not a heading), the form's name as the `h1`, a `<p role="status">` line for `Saved …`, the alert, then `<form className="form-fill" noValidate>`. On a custom form the back link is `Back to tables` to `/apps/<app id>`.
- `FormFields` draws `formInputs(form.fields, table)` and, only when `saved` is given, `formShows(form.fields, table)`, interleaved in form order. Each line is `<div className="field" data-field-id="<id>">` with the field's name in an element of class `field-label` above the input (a `<label>` for an input or select, a `<span>` for a group), and `<span className="required-mark">Required</span>` after it when `isRequiredOn`, with `aria-required="true"` on the input. Inputs by kind: text, number and date are `CellEditor` in `live` mode (a number has `inputmode="decimal"`, a date `type="date"`); checkbox is `<div role="group" aria-label="<name>">` with buttons `Yes` and `No` carrying `aria-pressed`; choice with 6 or fewer choices is a group of one button per choice with `aria-pressed` (pressing the pressed one clears it unless it is required), more than 6 is a `<select>` with an empty first option; link is `LinkPicker` labelled with the field's name. A calculated line is `<output>` labelled with the field's name, as on the record page. A message for a field sits under its input and is its accessible description.
- Form layout (`styles.css`, `.form-fill`): one column, at most 640 px wide; inputs, selects, toggle buttons and choice buttons at least `var(--tap)` tall with `font-size: 16px`; toggle and choice buttons wrap; nothing wider than the screen.
- `FormEntry`: the entry starts from each input's default as read (a date's `'today'` is `todayIn(timeZone, new Date())`, a link its `{ id, label }`), then `initial`. `Save` sends `{ values }` holding, through `toWire`, every input whose value is neither null nor `''`, and is disabled (with a ref so a second press in the same moment does nothing) until the answer. On success it calls `onSaved`. On failure, by `saveFailure(err, <input ids>, <the last failure>)`: fields → each message under its input, `others` in the alert, and the first input with a message in form order is focused and scrolled into view (`scrollIntoView({ block: 'center' })`, when the browser has it); retry → alert `notSaved(message)` with `Try again`, which repeats the same save; refused → the message (Task 10 adds what follows when it is stuck); nothing typed is changed by any failure.
- `FormEdit`: inputs start from the record's values; the record's calculated lines show; `Save` sends `{ version, values }` with the inputs whose value differs from the record's (`sameValue`), then shows `Saved` and the returned record's values and calculated lines; with nothing changed it only shows `Saved`. A conflict shows the message and `Reload` and disables the inputs and `Save` until the fresh record arrives; retry and refused as in `FormEntry`. `justSaved` shows `Saved` from the start.
- `FormPage`: `/forms/:formId` loads `fetchForm` with `useQuery({ queryKey: formKey(formId), queryFn: () => fetchForm(formId) })` and renders `FormEntry`, whose `create` posts to `/api/forms/<id>/records`, invalidates `recordsKey(<table id>)`, and whose `onSaved` navigates to `/forms/<id>/records/<record id>` with `state: { saved: true }`. `/forms/:formId/records/:recordId` loads the form the same way and the record with `useQuery({ queryKey: recordKey(tableId, recordId), queryFn: …, enabled: <form loaded>, refetchOnMount: 'always', staleTime: Infinity })`, and renders `FormEdit`, keyed by a number the page increases after each `reload` (which is `record.refetch()`), so a fresh copy starts a fresh edit while a successful save stays on the same one. Loading shows `Loading form...`; a missing form shows `NotFound` with `what="form"`, `backTo="/"`, `backLabel="Back to your apps"`.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/forms/fixtures.ts
import type { FieldDef, FormDef, FormField, FormView, LinkValue, RecordDto, TableDef } from '@shortline/shared';
import { field, formula, machine } from '../tables/fixtures';

const required = (f: FieldDef): FieldDef => ({ ...f, required: true });
const withChoices = (f: FieldDef, options: string[]): FieldDef => ({ ...f, options });

export const NORTH: LinkValue = { id: '1', label: 'North 40' };
export const TRUCK1: LinkValue = { id: '5', label: 'Truck 1' };

export const loads: TableDef = { id: 't12', appId: 'app1', name: 'Loads', labelFieldId: null, fields: [
  field('f_ticket', 't12', 'Ticket', 'text', null, 0),
  field('f_date', 't12', 'Date', 'date', null, 1),
  required(field('f_unit', 't12', 'Farm unit', 'link', { kind: 'link', targetTableId: 't10' }, 2)),
  required(field('f_truck', 't12', 'Truck', 'link', { kind: 'link', targetTableId: 't11' }, 3)),
  field('f_gross', 't12', 'Gross', 'number', null, 4),
  field('f_tare', 't12', 'Tare', 'number', null, 5),
  formula('f_net', 't12', 'Net weight', { k: 'op', op: '-', a: { k: 'field', id: 'f_gross' }, b: { k: 'field', id: 'f_tare' } },
    'number', '[Gross] - [Tare]', 6),
  field('f_notes', 't12', 'Notes', 'text', null, 7),
] };

export const entry = (fieldId: string, extra: Partial<FormField> = {}): FormField =>
  ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

/** Farm unit and Truck kept, Ticket, Gross (required), Tare, Net weight shown once saved, Date hidden as today. */
export const loadEntry: FormDef = { id: 'fm1', tableId: 't12', name: 'Load entry', fields: [
  entry('f_unit', { keep: true }), entry('f_truck', { keep: true }), entry('f_ticket'), entry('f_gross', { required: true }),
  entry('f_tare'), entry('f_net'), entry('f_date', { hidden: true, default: 'today' })] };
export const loadView: FormView = { form: loadEntry, table: loads, timeZone: 'America/Los_Angeles' };

export const kinds: TableDef = { id: 't13', appId: 'app1', name: 'Checks', labelFieldId: null, fields: [
  field('f_k_text', 't13', 'Note', 'text', null, 0),
  field('f_k_num', 't13', 'Count', 'number', null, 1),
  field('f_k_date', 't13', 'Day', 'date', null, 2),
  field('f_k_check', 't13', 'Done', 'checkbox', null, 3),
  withChoices(field('f_k_small', 't13', 'Size', 'choice', null, 4), ['S', 'M', 'L']),
  withChoices(field('f_k_big', 't13', 'Colour', 'choice', null, 5), ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet']),
  field('f_k_link', 't13', 'Unit', 'link', { kind: 'link', targetTableId: 't10' }, 6),
] };
export const everything: FormView = { table: kinds, timeZone: 'Pacific/Kiritimati', form: { id: 'fm2', tableId: 't13', name: 'Everything', fields: [
  entry('f_k_text', { default: 'T-' }), entry('f_k_num'), entry('f_k_date', { default: 'today' }), entry('f_k_check', { default: true }),
  entry('f_k_small', { default: 'M' }), entry('f_k_big'), entry('f_k_link', { default: NORTH })] } };

/** A load record: id `l<n>`, named by its ticket T-<100 + n>. */
export function load(n: number, values: RecordDto['values']): RecordDto {
  return { id: `l${n}`, version: 1, values, label: `T-${100 + n}`, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z' };
}
export const saved1 = load(1, { f_ticket: 'T-101', f_date: '2026-12-05', f_unit: NORTH, f_truck: TRUCK1, f_gross: 80000, f_tare: 30000,
  f_net: 50000, f_notes: null });

/** What the link pickers find: farm units and trucks. */
export const pickerLists = {
  'GET /api/tables/t10/records': { body: { items: [machine('1', 'North 40'), machine('2', 'South 80')], nextCursor: null } },
  'GET /api/tables/t11/records': { body: { items: [machine('5', 'Truck 1'), machine('6', 'Truck 2')], nextCursor: null } },
};
```

```tsx
// web/src/forms/FormEntry.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { everything, loadView, pickerLists, saved1 } from './fixtures';

const BUSY = 'Someone else is changing this app. Try again.';
const base = { 'GET /api/me': { body: owner }, 'GET /api/forms/fm1': { body: loadView }, ...pickerLists };
const calls = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method);
const bodies = (method: string) => calls(method).map((c) => JSON.parse(String(c[1]?.body)));
const order = () => [...document.querySelectorAll('.form-fill [data-field-id]')].map((el) => el.getAttribute('data-field-id'));

async function pick(user: ReturnType<typeof userEvent.setup>, label: string, name: string) {
  await user.click(screen.getByRole('searchbox', { name: `Search for ${label}` }));
  await user.click(await screen.findByRole('button', { name }));
}

async function fillLoad(user: ReturnType<typeof userEvent.setup>, ticket = 'T-101') {
  await pick(user, 'Farm unit', 'North 40');
  await pick(user, 'Truck', 'Truck 1');
  await user.type(screen.getByLabelText('Ticket'), ticket);
  await user.type(screen.getByLabelText('Gross'), '80000');
  await user.type(screen.getByLabelText('Tare'), '30000');
}

test('the form shows its inputs in its order, with the number keyboard for weights', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Load entry' })).toBeInTheDocument();
  expect(screen.getByText('Loads', { selector: '.form-table' })).toBeInTheDocument();
  expect(order()).toEqual(['f_unit', 'f_truck', 'f_ticket', 'f_gross', 'f_tare']);
  const gross = screen.getByLabelText('Gross');
  expect(gross).toHaveAttribute('inputmode', 'decimal');
  expect(gross).toHaveAttribute('aria-required', 'true');
  expect(screen.getByLabelText('Tare')).toHaveAttribute('inputmode', 'decimal');
  expect(screen.getByLabelText('Ticket')).not.toHaveAttribute('inputmode');
  for (const name of ['Date', 'Notes', 'Net weight']) expect(screen.queryByLabelText(name)).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to tables' })).toHaveAttribute('href', '/apps/app1');
});

test('every kind of field gets its input, starting from the form\'s defaults; today is the account\'s date', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T10:30:00Z'));     // 2026-12-06 00:30 in Kiritimati
  try {
    mockApi({ ...base, 'GET /api/forms/fm2': { body: everything }, 'POST /api/forms/fm2/records': { status: 201, body: saved1 } });
    renderApp(<App />, '/forms/fm2');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Note')).toHaveValue('T-');
    expect(screen.getByLabelText('Count')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByLabelText('Day')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Day')).toHaveValue('2026-12-06');
    const done = screen.getByRole('group', { name: 'Done' });
    expect(within(done).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    const size = screen.getByRole('group', { name: 'Size' });
    expect(within(size).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]))
      .toEqual([['S', 'false'], ['M', 'true'], ['L', 'false']]);
    expect(within(screen.getByRole('combobox', { name: 'Colour' })).getAllByRole('option').map((o) => o.textContent))
      .toEqual(['', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet']);
    expect(within(screen.getByRole('group', { name: 'Unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
    await user.click(within(done).getByRole('button', { name: 'No' }));
    await user.click(within(size).getByRole('button', { name: 'M' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Colour' }), 'Indigo');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(bodies('POST')[0]).toEqual({ values: { f_k_text: 'T-', f_k_date: '2026-12-06', f_k_check: false, f_k_big: 'Indigo', f_k_link: '1' } });
  } finally {
    vi.useRealTimers();
  }
});

test('Save sends the inputs that have a value, then shows the saved record through the form with Saved and its calculated lines', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.getByLabelText('Net weight')).toHaveTextContent('50000');
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(bodies('POST')).toEqual([{ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-101', f_gross: 80000, f_tare: 30000 } }]);
});

test('a refused save keeps what was typed, shows each message under its input, and brings the first into view', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_tare: 'Enter a number', f_gross: 'This field is required' } } } } });
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.type(screen.getByLabelText('Tare'), 'abc');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const gross = screen.getByLabelText('Gross');
  await vi.waitFor(() => expect(gross).toHaveAccessibleDescription('This field is required'));
  expect(screen.getByLabelText('Tare')).toHaveAccessibleDescription('Enter a number');
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  expect(screen.getByLabelText('Tare')).toHaveValue('abc');
  expect(gross).toHaveFocus();
  expect(scrolled.mock.contexts[0]).toBe(gross);
});

test('a busy answer says Not saved, keeps the entry, and Try again sends the same entry', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(screen.getByLabelText('Gross')).toHaveValue('80000');
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')).toHaveLength(2);
  expect(bodies('POST')[1]).toEqual(bodies('POST')[0]);
});

test('Save is disabled while the entry is on its way', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm1') return JSON.stringify(loadView);
    if (req.method === 'POST') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    return { status: 404, body: '{}' };
  });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  expect(calls('POST')).toHaveLength(1);
});
```

```tsx
// web/src/forms/FormEdit.test.tsx
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { load, loadView, pickerLists, saved1 } from './fixtures';

const CONFLICT = 'Someone else changed this record. Reload to see their changes.';
const base = { 'GET /api/me': { body: owner }, 'GET /api/forms/fm1': { body: loadView }, 'GET /api/tables/t12/records/l1': { body: saved1 }, ...pickerLists };
const patches = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => [String(c[0]), JSON.parse(String(c[1]?.body))]);

test('a record opened through a form shows its inputs and calculated lines, and Save sends only what changed', async () => {
  const after = { ...load(1, { ...saved1.values, f_gross: 81000, f_net: 51000 }), version: 2 };
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { body: after } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  expect(gross).toHaveValue('80000');
  expect(screen.getByLabelText('Net weight')).toHaveTextContent('50000');
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  await user.clear(gross);
  await user.type(gross, '81000');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(screen.getByLabelText('Net weight')).toHaveTextContent('51000');
  expect(patches()).toEqual([['/api/forms/fm1/records/l1', { version: 1, values: { f_gross: 81000 } }]]);
});

test('a version conflict locks the form until Reload brings the current record', async () => {
  mockApi({ ...base, 'PATCH /api/forms/fm1/records/l1': { status: 409, body: { error: { code: 'conflict', message: CONFLICT } } } });
  renderApp(<App />, '/forms/fm1/records/l1');
  const user = userEvent.setup();
  const gross = await screen.findByLabelText('Gross');
  await user.clear(gross);
  await user.type(gross, '1');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(CONFLICT);
  expect(screen.getByLabelText('Gross')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  mockApi({ ...base, 'GET /api/tables/t12/records/l1': { body: { ...load(1, { ...saved1.values, f_gross: 90000 }), version: 3 } } });
  await user.click(screen.getByRole('button', { name: 'Reload' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Gross')).toHaveValue('90000'));
  expect(screen.getByLabelText('Gross')).toBeEnabled();
});

test('a form that is not there says so', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/forms/fm9': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/forms/fm9');
  expect(await screen.findByText("This form doesn't exist or you don't have access to it.")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- FormEntry FormEdit`
Expected: FAIL, `/forms/fm1` falls through to the app list.

- [ ] **Step 3: Write the fixtures, the API helpers, `FormFields`, `FormEntry`, `FormEdit`, `FormPage`, the routes and the styles**

- [ ] **Step 4: Run the web suite and the type check**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: fill in a custom form on its own page, one column with the right input for each field"
```

---
### Task 10: Save and add another, kept values, and leaving a form

**Files:**
- Create: `web/src/forms/useLeaveGuard.tsx`
- Modify: `web/src/forms/FormEntry.tsx`, `web/src/forms/FormPage.tsx` (passes `reloadForm`), `web/src/main.tsx`, `web/src/test-utils.tsx`
- Test: `web/src/forms/FormEntry.test.tsx`

**Interfaces:**
- Consumes: `FormEntry`, `FormFields`, `focusField` (Task 9); `NOT_ON_FORM`, `todayIn` (Task 4); `Modal` (`tables/Dialogs.tsx`).
- Produces:

```ts
// forms/useLeaveGuard.tsx
export function useLeaveGuard(dirty: boolean): { allowLeave(): void; prompt: JSX.Element | null };
//   while dirty: the browser's own leave prompt on a tab close (beforeunload is cancelled), and for in-app navigation
//   (links, navigate(), the back button) an alertdialog titled 'Leave this form? What you typed will be lost.' with
//   'Leave' (goes) and 'Stay' (stays); allowLeave lets the next navigation through unasked
// FormEntry props (added)
reloadForm?(): Promise<unknown>;      // fetches the form again; what was typed is kept for the inputs still on it
// main.tsx and test-utils.tsx: the app is rendered through a data router with one catch-all route
//   createBrowserRouter / createMemoryRouter([{ path: '*', element: <AuthProvider>{ui}</AuthProvider> }]) and <RouterProvider>;
//   renderApp(ui, path, client) keeps its signature
```

- `Save and add another` sits after `Save`; both are disabled from the first press until the answer, and a press while a save is out does nothing. On success: a status line `Saved <record name>`, then a fresh entry in the same page and at the same address (no navigation, so no history entry): each kept input keeps its value, every other input starts again from its default as read at that moment (a date's `'today'` is worked out again), messages and the alert are cleared, calculated lines stay hidden, and the first input whose value is null or `''`, in form order, is focused.
- An entry is dirty when any input's value differs (`sameValue`) from what that entry started with; the leave guard is on while it is dirty. Before `onSaved` navigates, `FormEntry` calls `allowLeave`.
- The form has changed under the page when a save answers field messages of which any is `NOT_ON_FORM` or is under a field the page does not show as an input. The alert then says `This form has changed since you opened it. Reload it to carry on; what you typed is kept.` with `Reload the form`, which calls `reloadForm` and clears the alert; values stay in state, and only the inputs of the reloaded form are sent from then on. A refusal that is stuck (Task 2) also offers `Reload the form`.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/forms/FormEntry.test.tsx (added; import { useLocation } from 'react-router-dom')
function Where() {
  const location = useLocation();
  return <output aria-label="Where">{`${location.pathname} ${location.key}`}</output>;
}

test('Save and add another saves, says so, and opens the next entry with the kept fields filled and the cursor on the first empty one', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  renderApp(<><App /><Where /></>, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  const where = screen.getByLabelText('Where').textContent;
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Truck' })).getByRole('link', { name: 'Truck 1' })).toBeInTheDocument();
  for (const name of ['Ticket', 'Gross', 'Tare']) expect(screen.getByLabelText(name)).toHaveValue('');
  expect(screen.getByLabelText('Ticket')).toHaveFocus();
  expect(screen.queryByLabelText('Net weight')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Where').textContent).toBe(where);
  await user.type(screen.getByLabelText('Ticket'), 'T-102');
  await user.type(screen.getByLabelText('Gross'), '61000.5');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await vi.waitFor(() => expect(bodies('POST')).toHaveLength(2));
  expect(bodies('POST')[1]).toEqual({ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-102', f_gross: 61000.5 } });
  expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
});

test('a double tap on Save and add another sends one entry', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.dblClick(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 50));
  expect(calls('POST')).toHaveLength(1);
});

test('the next entry starts with today\'s date as it is then', async () => {
  const shownDate = { ...loadView, form: { ...loadView.form,
    fields: loadView.form.fields.map((e) => (e.fieldId === 'f_date' ? { ...e, hidden: false } : e)) } };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T07:59:00Z'));     // 23:59 on the 4th in Los Angeles
  try {
    mockApi({ ...base, 'GET /api/forms/fm1': { body: shownDate }, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
    renderApp(<App />, '/forms/fm1');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Date')).toHaveValue('2026-12-04');
    await fillLoad(user);
    vi.setSystemTime(new Date('2026-12-05T08:01:00Z'));
    await user.click(screen.getByRole('button', { name: 'Save and add another' }));
    await screen.findByText('Saved T-101');
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-05');
    expect(bodies('POST')[0].values.f_date).toBe('2026-12-04');
  } finally {
    vi.useRealTimers();
  }
});

test('leaving with typed values asks first; Stay keeps them and Leave goes', async () => {
  mockApi(base);
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  const ask = await screen.findByRole('alertdialog', { name: 'Leave this form? What you typed will be lost.' });
  await user.click(within(ask).getByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
});

test('an untouched entry, or a fresh one holding only kept values, leaves without asking', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 201, body: saved1 } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(false);
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  await screen.findByText('Saved T-101');
  await user.click(screen.getByRole('link', { name: 'Back to tables' }));
  expect(await screen.findByRole('button', { name: 'New table' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('a save refused because the form changed offers Reload the form, which keeps what was typed for the fields still on it', async () => {
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_ticket: 'This field is not on this form' } } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await fillLoad(user);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This form has changed since you opened it. Reload it to carry on; what you typed is kept.');
  const withoutTicket = { ...loadView, form: { ...loadView.form, fields: loadView.form.fields.filter((e) => e.fieldId !== 'f_ticket') } };
  mockApi({ ...base, 'GET /api/forms/fm1': { body: withoutTicket }, 'POST /api/forms/fm1/records': { status: 201, body: saved1 },
    'GET /api/tables/t12/records/l1': { body: saved1 } });
  await user.click(within(alert).getByRole('button', { name: 'Reload the form' }));
  await vi.waitFor(() => expect(screen.queryByLabelText('Ticket')).not.toBeInTheDocument());
  expect(screen.getByLabelText('Gross')).toHaveValue('80000');
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Saved');
  expect(bodies('POST')[1]).toEqual({ values: { f_unit: '1', f_truck: '5', f_gross: 80000, f_tare: 30000 } });
});

test('a save refused the same way twice offers Reload the form', async () => {
  const FORBIDDEN = "You don't have access to this table";
  mockApi({ ...base, 'POST /api/forms/fm1/records': { status: 403, body: { error: { code: 'forbidden', message: FORBIDDEN } } } });
  renderApp(<App />, '/forms/fm1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load entry' });
  await user.type(screen.getByLabelText('Ticket'), 'T-101');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FORBIDDEN);
  expect(screen.queryByRole('button', { name: 'Reload the form' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Reload the form' })).toBeInTheDocument();
  expect(screen.getByLabelText('Ticket')).toHaveValue('T-101');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- FormEntry`
Expected: FAIL, there is no `Save and add another` button; nothing asks before leaving.

- [ ] **Step 3: Write the guard, the router change and the `FormEntry` additions**

- [ ] **Step 4: Run the web suite and the type check**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS, every existing web test included: they render through `renderApp`, which now builds a memory data router around the same element.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: Save and add another with kept values, and ask before leaving a form with typed values"
```

---

### Task 11: The default form on the new-record page

**Files:**
- Modify: `web/src/tables/RecordPage.tsx` (the new-record page renders `FormEntry` with `defaultForm(table)`; `RecordForm` keeps only the existing-record path)
- Modify (expectations change): `web/src/tables/RecordPage.test.tsx` (`a new record with a formula sends no formula value`: the default form has no calculated lines, as written below), `e2e/smoke.spec.ts` (every `getByRole('button', { name: 'Save' })` becomes `getByRole('button', { name: 'Save', exact: true })`, since Playwright matches part of a name and the new-record page now also has `Save and add another`)
- Test: `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Consumes: `FormEntry` (Tasks 9, 10); `defaultForm`, `DEFAULT_FORM_NAME` (Task 4); `useRecordMutations(tableId).create`; the page's existing `prefillFrom`.
- Produces:
  - `/tables/:tableId/records/new` is the default form's page: `FormEntry` with `form={defaultForm(table)}`, `timeZone="UTC"` (the default form has no defaults), `initial` from `?link=&to=` as before, `back` `Back to <table name>` to `/tables/<id>`, `create` from `useRecordMutations`, and `onSaved` going where the page's Save went before: to the record it was added from when `?link=&to=` named one, else to `/tables/<id>`. Its heading is `All fields` with the table's name above it.
  - `/tables/:tableId/records/:id` is unchanged (the record page edits through every field, as the default form would).

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/RecordPage.test.tsx (changed: the existing test's calculated-line check)
test('a new record with a formula sends no formula value', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6': { body: machines }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'GET /api/tables/t6/records': { body: { items: [], nextCursor: null } },
    'POST /api/tables/t6/records': { status: 201, body: order(2, { f_name6: 'Kubota' }) } });
  renderApp(<App />, '/tables/t6/records/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Name'), 'Kubota');
  expect(screen.queryByLabelText('Service due')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('POST')).toHaveLength(1));
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { f_name6: 'Kubota' } });
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added)
test('the new-record page is the default form: every field it can take, Save and add another opens a fresh entry', async () => {
  mockApi({ ...base, 'POST /api/tables/t1/records': { status: 201, body: record(7, { [NAME_ID]: 'Baler', [YEAR_ID]: 2012 }) } });
  renderApp(<App />, '/tables/t1/records/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'All fields' })).toBeInTheDocument();
  expect(screen.getByText('Tractors', { selector: '.form-table' })).toBeInTheDocument();
  expect(screen.getByLabelText('Year')).toHaveAttribute('inputmode', 'decimal');
  await user.type(screen.getByLabelText('Name'), 'Baler');
  await user.type(screen.getByLabelText('Year'), '2012');
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved Baler')).toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('');
  expect(screen.getByLabelText('Name')).toHaveFocus();
  expect(JSON.parse(String(calls('POST')[0]?.[1]?.body))).toEqual({ values: { [NAME_ID]: 'Baler', [YEAR_ID]: 2012 } });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- RecordPage`
Expected: FAIL, the new-record page still shows `Service due` and has no `Save and add another`.

- [ ] **Step 3: Make the new-record page the default form, and make the e2e Save buttons exact**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, including `a new record shows every field in one column, saves, and goes back to the table`, the `a new record started from a parent` tests, `Add Work Orders record opens the new record with the link filled in, and Save returns to the parent` in `LinkedRecords.test.tsx`, and every smoke test in all three projects.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the new-record page is the table's default form"
```

---
### Task 12: The form designer

**Files:**
- Create: `web/src/forms/FormEditor.tsx`
- Modify: `web/src/App.tsx` (routes `/tables/:tableId/forms/new` and `/forms/:formId/edit`), `web/src/styles.css`
- Test: `web/src/forms/FormEditor.test.tsx`

**Interfaces:**
- Consumes: `POST /api/tables/:tableId/forms`, `PATCH /api/forms/:formId`, `GET /api/forms/:formId` (Task 7); `formDesignProblems`, `isFormInputField` (Task 4); `fetchForm`, `formKey`, `formsKey`, `appFormsKey` (Task 9); `fetchTable`, `tableKey`; `LinkPicker`; `formErrors`.
- Produces:

```tsx
export function FormEditor(): JSX.Element;   // the page for both routes
```

- The page: back link `Back to <table name>` to `/tables/<id>`; heading `New form` or `Edit <form name>`; a `TextField` labelled `Form name`; then one line per field of the table, each a `<fieldset>` whose `<legend>` is the field's name (so it is a group named after the field). A new form starts with every field `isFormInputField` holds for shown and required as the table says, and every calculated field not shown, in field position order. An existing form starts with its entries in form order, then the table's other fields in position order, not on the form.
- On an input field's line: a select labelled `On the form` with `Shown`, `Not shown, filled with the default` and `Not on the form`; when shown, a checkbox `Required` (checked and disabled, with the hint `The table requires this field`, when the table requires it) and a checkbox `Keep for the next entry`; when shown or not shown, a default labelled `Default` by kind: a text box (text), a text box with `inputmode="decimal"` (number), a date input and a checkbox `Today` that empties and disables it (date), a select with an empty option and the choices (choice), a select with an empty option, `Yes` and `No` (checkbox), a `LinkPicker` labelled `Default` (link). On a calculated field's line: only a checkbox `Show`. Every line ends with buttons `Move up` and `Move down`, disabled at the ends.
- What the page would save is the lines that are on the form, in their order, as `FormFieldInput`: `hidden` for `Not shown, filled with the default`; `required` true when shown and either the box is ticked or the table requires the field; `keep` only when shown; `default` as the input gives it (`'today'` when `Today` is ticked; the record id for a link; `true`/`false` for `Yes`/`No`; null when blank), and null when not on the form or for a calculated line. `formDesignProblems` of that list is worked out on every change: a message under a field id shows under that field's line, `fields` shows above `Save`. `Save` is enabled when the name is not blank, there are no problems, and no save is out.
- `Save` sends `POST /api/tables/<id>/forms` or `PATCH /api/forms/<id>` with `{ name, fields }`. Success invalidates `formsKey(<table id>)`, `appFormsKey(<app id>)` and `formKey(<form id>)`, then goes to `/tables/<id>`. Failures by `formErrors(err, ['name', ...<field ids>])`: `name` under the name box, a field id under its line, a taken name (`conflict`) under the name box, anything else above `Save`.
- A `Fill in` link to `/forms/<id>` is shown when editing an existing form. Only this page's own wording is used: it says form, field, table, record and entry.
- At 360 px the page does not scroll sideways: lines stack their controls, long field names wrap.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/forms/FormEditor.test.tsx
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { loadEntry, loadView, loads, pickerLists } from './fixtures';

const base = { 'GET /api/me': { body: owner }, 'GET /api/tables/t12': { body: loads }, ...pickerLists };
const line = (name: string) => screen.getByRole('group', { name });
const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
const e = (fieldId: string, extra: object = {}) => ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });

test('a new form starts with every field the table can take, and saves the choices made on each line', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/forms': { status: 201, body: loadEntry } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New form' })).toBeInTheDocument();
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(within(line('Farm unit')).getByLabelText('Required')).toBeChecked();
  expect(within(line('Farm unit')).getByLabelText('Required')).toBeDisabled();
  expect(within(line('Farm unit')).getByText('The table requires this field')).toBeInTheDocument();
  expect(within(line('Net weight')).getByLabelText('Show')).not.toBeChecked();
  expect(within(line('Net weight')).queryByLabelText('Required')).not.toBeInTheDocument();
  expect(within(line('Gross')).getByLabelText('Default')).toHaveAttribute('inputmode', 'decimal');

  await user.type(screen.getByLabelText('Form name'), 'Load entry');
  await user.selectOptions(within(line('Notes')).getByLabelText('On the form'), 'Not on the form');
  await user.selectOptions(within(line('Date')).getByLabelText('On the form'), 'Not shown, filled with the default');
  expect(line('Date')).toHaveTextContent('A field that is not shown needs a default');
  expect(save).toBeDisabled();
  await user.click(within(line('Date')).getByLabelText('Today'));
  expect(line('Date')).not.toHaveTextContent('A field that is not shown needs a default');
  await user.click(within(line('Gross')).getByLabelText('Required'));
  for (const name of ['Farm unit', 'Truck']) {
    await user.click(within(line(name)).getByLabelText('Keep for the next entry'));
    await user.click(within(line(name)).getByRole('button', { name: 'Move up' }));
    await user.click(within(line(name)).getByRole('button', { name: 'Move up' }));
  }
  await user.click(within(line('Net weight')).getByLabelText('Show'));
  expect(within(line('Farm unit')).getByRole('button', { name: 'Move up' })).toBeDisabled();
  expect(document.body.textContent).not.toMatch(/\b(columns?|rows?|widgets?|schema)\b/i);
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  expect(sent('POST')[0]).toEqual({ name: 'Load entry', fields: [
    e('f_unit', { required: true, keep: true }), e('f_truck', { required: true, keep: true }), e('f_ticket'),
    e('f_date', { hidden: true, default: 'today' }), e('f_gross', { required: true }), e('f_tare'), e('f_net')] });
});

test('taking a field the table requires off the form says so and keeps Save off', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'No truck');
  await user.selectOptions(within(line('Truck')).getByLabelText('On the form'), 'Not on the form');
  expect(screen.getByText('Fields the table requires must be on the form: Truck')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('defaults of each kind are sent in stored form, a link default as its record id', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/forms': { status: 201, body: loadEntry } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Defaults');
  await user.type(within(line('Ticket')).getByLabelText('Default'), 'T-');
  await user.type(within(line('Tare')).getByLabelText('Default'), '30000');
  fireEvent.change(within(line('Date')).getByLabelText('Default'), { target: { value: '2026-12-05' } });   // jsdom's date input takes a whole value
  await user.click(within(line('Farm unit')).getByRole('searchbox', { name: 'Search for Default' }));
  await user.click(await screen.findByRole('button', { name: 'North 40' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  const defaults = Object.fromEntries((sent('POST')[0].fields as { fieldId: string; default: unknown }[]).map((x) => [x.fieldId, x.default]));
  expect(defaults).toEqual({ f_ticket: 'T-', f_date: '2026-12-05', f_unit: '1', f_truck: null, f_gross: null, f_tare: '30000', f_notes: null });
});

test('an existing form opens with its entries first, and server messages show where they belong', async () => {
  mockApi({ ...base, 'GET /api/forms/fm1': { body: loadView },
    'PATCH /api/forms/fm1': { status: 409, body: { error: { code: 'conflict', message: 'A form named "Quick" already exists' } } } });
  renderApp(<App />, '/forms/fm1/edit');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Load entry' })).toBeInTheDocument();
  expect(screen.getAllByRole('group').filter((g) => g.tagName === 'FIELDSET').map((g) => g.querySelector('legend')?.textContent))
    .toEqual(['Farm unit', 'Truck', 'Ticket', 'Gross', 'Tare', 'Net weight', 'Date', 'Notes']);
  expect(within(line('Date')).getByLabelText('On the form')).toHaveValue('hidden');
  expect(within(line('Date')).getByLabelText('Today')).toBeChecked();
  expect(within(line('Notes')).getByLabelText('On the form')).toHaveValue('off');
  expect(screen.getByRole('link', { name: 'Fill in' })).toHaveAttribute('href', '/forms/fm1');
  const name = screen.getByLabelText('Form name');
  await user.clear(name);
  await user.type(name, 'Quick');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(name).toHaveAccessibleDescription('A form named "Quick" already exists'));
  expect(sent('PATCH')[0].name).toBe('Quick');
});

test('a server message about one field shows under that field', async () => {
  mockApi({ ...base, 'GET /api/forms/fm1': { body: loadView }, 'PATCH /api/forms/fm1': { status: 422,
    body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { f_unit: 'That record no longer exists' } } } } });
  renderApp(<App />, '/forms/fm1/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Edit Load entry' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await within(line('Farm unit')).findByText('That record no longer exists')).toBeInTheDocument();
});
```

The `On the form` select's option values are `shown`, `hidden` and `off`; its option labels are the texts above.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- FormEditor`
Expected: FAIL, `/tables/t12/forms/new` falls through to the app list.

- [ ] **Step 3: Write the designer page and its routes**

- [ ] **Step 4: Run the web suite and the type check**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: design custom forms: fields, order, required, defaults and kept values"
```

---

### Task 13: Forms on the table page and the app page

**Files:**
- Create: `web/src/forms/FormsSection.tsx`
- Modify: `web/src/tables/TablePage.tsx` (the section, under the grid), `web/src/apps/AppPage.tsx` (the forms, above the tables), `web/src/styles.css`
- Modify (mocks only): `web/src/tables/TablePage.test.tsx` (`base` gains `'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }] }`), `web/src/apps/AppPage.test.tsx` (`base` gains `'GET /api/apps/app1/forms': { body: [] }`)
- Test: `web/src/tables/TablePage.test.tsx`, `web/src/apps/AppPage.test.tsx`

**Interfaces:**
- Consumes: `GET /api/tables/:tableId/forms`, `GET /api/apps/:appId/forms`, `DELETE /api/forms/:formId` (Task 7); `fetchForms`, `fetchAppForms`, `formsKey`, `appFormsKey` (Task 9); `ConfirmDialog`, `deleteQuestion`; `DEFAULT_FORM_ID` (Task 4).
- Produces:

```tsx
export function FormsSection({ table }: { table: TableDef }): JSX.Element;
```

- `FormsSection`: `<section aria-labelledby>` with heading `Forms` (a region named `Forms`), loaded with `useQuery({ queryKey: formsKey(table.id), queryFn: () => fetchForms(table.id) })`. One item per form: its name, a link `Fill in` named `Fill in <form name>` (the default form's goes to `/tables/<id>/records/new`, a custom form's to `/forms/<id>`), and for a custom form a link `Edit` named `Edit <form name>` to `/forms/<id>/edit` and a button `Delete` named `Delete <form name>`, which asks with `ConfirmDialog` (`deleteQuestion(<form name>)`) and on confirm sends `DELETE /api/forms/<id>` and invalidates `formsKey` and `appFormsKey`; a refusal shows in the dialog. Then a link `New form` to `/tables/<id>/forms/new`. While loading, `Loading forms...`; on failure, the message as a hint with `Try again`.
- App page: under the title and before the tables, when the app has custom forms, a heading `Forms` and one large link per form (class `card form-card`, named `Fill in <form name>`, showing the form's name with its table's name under it) to `/forms/<id>`. Loaded with `useQuery({ queryKey: appFormsKey(appId), queryFn: () => fetchAppForms(appId) })`; nothing is shown while loading, when there are none, or when the list cannot be loaded (the tables below still work).
- The controls are shown to everyone who can open the table; the server answers `forbidden` to a change a person may not make (stage 1's roles may all design).

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/TablePage.test.tsx (added)
test('the Forms section lists the default form and custom forms with Fill in, Edit and Delete', async () => {
  mockApi({ ...base, 'GET /api/tables/t1/forms': { body: [{ id: 'default', tableId: 't1', name: 'All fields' }, { id: 'fm1', tableId: 't1', name: 'Quick entry' }] },
    'DELETE /api/forms/fm1': { status: 204 } });
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  const forms = await screen.findByRole('region', { name: 'Forms' });
  expect(await within(forms).findByRole('link', { name: 'Fill in All fields' })).toHaveAttribute('href', '/tables/t1/records/new');
  expect(within(forms).queryByRole('link', { name: 'Edit All fields' })).not.toBeInTheDocument();
  expect(within(forms).queryByRole('button', { name: 'Delete All fields' })).not.toBeInTheDocument();
  expect(within(forms).getByRole('link', { name: 'Fill in Quick entry' })).toHaveAttribute('href', '/forms/fm1');
  expect(within(forms).getByRole('link', { name: 'Edit Quick entry' })).toHaveAttribute('href', '/forms/fm1/edit');
  expect(within(forms).getByRole('link', { name: 'New form' })).toHaveAttribute('href', '/tables/t1/forms/new');
  await user.click(within(forms).getByRole('button', { name: 'Delete Quick entry' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Quick entry"? This can\'t be undone.');
  expect(calls('DELETE')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  expect(String(calls('DELETE')[0]?.[0])).toBe('/api/forms/fm1');
});
```

```tsx
// web/src/apps/AppPage.test.tsx (added)
test('the app page puts each custom form first, as a large Fill in button', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't1', name: 'Load entry', tableName: 'Tractors' }] } });
  renderApp(<App />, '/apps/app1');
  const fill = await screen.findByRole('link', { name: 'Fill in Load entry' });
  expect(fill).toHaveAttribute('href', '/forms/fm1');
  expect(fill).toHaveTextContent('Tractors');
  expect(screen.getByRole('heading', { name: 'Forms' })).toBeInTheDocument();
  const table = await screen.findByRole('link', { name: 'Tractors' });
  expect(fill.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('an app with no custom forms shows no Forms heading', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('link', { name: 'Tractors' });
  expect(screen.queryByRole('heading', { name: 'Forms' })).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- TablePage AppPage`
Expected: FAIL, there is no Forms region or heading.

- [ ] **Step 3: Write the section and the app page's list, and add the two mocks to the existing `base` objects**

- [ ] **Step 4: Run the web suite and the type check**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: list a table's forms on its page and an app's forms first on the app page"
```

---
### Task 14: End to end, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts`, `README.md` (one paragraph on forms under "What it does"), `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route from Tasks 9 to 13; the helpers `signUpAndOpenShop`, `newTable`, `addField`, `press`, `openRecord`, `shot`, `expectNoSidewaysScroll` already in `smoke.spec.ts`.
- Produces:
  - `README.md`, after the formula sentences: Every table has a default form with all the fields a record can be given, and designers can add custom forms that choose which fields appear and in what order, make more of them required, give them starting values (a date can start as today, in the account's time zone), fill some in without showing them, and keep chosen values such as a farm unit and a truck for the next entry. Forms are laid out for a phone: one column, large inputs and the number keyboard for numbers. `Save and add another` saves and opens the next entry at once. An app's custom forms are listed first on its page.
  - `docs/notes/stage-1-carryover.md`: remove the section "Stage 3, grid save path" (all seven items are done). Under "Known limits" remove "The grid treats that 409 like a version conflict and locks the cell until Reload, although the message says to try again.", and in the item before it write `answers 503 (busy) "Someone else is changing this app. Try again."` for `answers 409 "Someone else is changing this app. Try again."`. Add a heading "Stage 3b (attachments)" with: attachment fields, and attachments on forms. Add a heading "Forms, later" with: multi-line text (a field whose values are typically long still gets a one-line box); conditional fields (show a field only when another has a value); sections and headings inside a form; forms open to people without an account; remembering kept values across sessions (they last as long as the form's page is open); a form across two tables (a load and its line items); reordering forms (they keep the order they were made in); `Save and add another` on the page that changes a record through a form. Under "Stage 5 (permission rules)" add: per-form permissions (who may use which form); the Forms section's Edit, Delete and New form, and the designer, are shown to everyone who can open the table. Under "Before real users" add: a form save whose answer is lost after the server made the record (the connection drops), then tried again, makes the record twice; a key sent with each entry would let the server answer the second with the first. Under "Known limits" add: form names are unique ignoring case by the database's case folding, as table and field names are.

- [ ] **Step 1: Write the failing test**

```ts
// e2e/smoke.spec.ts (added)
test('forms: a load entry form filled on a phone, with the farm unit and truck kept for the next entry', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  const localDay = () => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  // Farm Units and Trucks, two of each.
  for (const [table, names] of [['Farm Units', ['North 40', 'South 80']], ['Trucks', ['Truck 1', 'Truck 2']]] as const) {
    await newTable(page, info, table);
    await addField(page, info, { name: 'Name', kind: 'Text', required: true });
    for (const name of names) {
      await page.getByRole('button', { name: 'New record' }).click();
      await page.getByLabel('Name', { exact: true }).fill(name);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    }
    await page.getByRole('link', { name: 'Back to tables' }).click();
  }

  // Loads, named by their ticket.
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Date', kind: 'Date' });
  await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
  await addField(page, info, { name: 'Truck', kind: 'Link to another table', selects: { 'Table to link to': 'Trucks' } });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Tare', kind: 'Number' });
  await addField(page, info, { name: 'Net weight', kind: 'Formula', formula: '[Gross] - [Tare]', result: 'number' });
  await addField(page, info, { name: 'Notes', kind: 'Text' });

  // The Load entry form: Farm unit, Truck, Ticket, Gross (required), Tare; Date today and not shown; unit and truck kept.
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'New form' }).click();
  await page.getByLabel('Form name').fill('Load entry');
  const line = (name: string) => page.getByRole('group', { name, exact: true });
  await line('Notes').getByLabel('On the form').selectOption({ label: 'Not on the form' });
  await line('Date').getByLabel('On the form').selectOption({ label: 'Not shown, filled with the default' });
  await line('Date').getByLabel('Today').check();
  await line('Gross').getByLabel('Required', { exact: true }).check();
  for (const name of ['Farm unit', 'Truck']) {
    await line(name).getByLabel('Keep for the next entry').check();
    await line(name).getByRole('button', { name: 'Move up' }).click();
    await line(name).getByRole('button', { name: 'Move up' }).click();
  }
  await line('Net weight').getByLabel('Show').check();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-designer');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Loads' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'Fill in Load entry' })).toBeVisible();

  // A driver's first tap is the form, from the app page.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'app-forms');
  await press(info, page.getByRole('link', { name: 'Fill in Load entry' }));
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  const labels = await page.locator('.form-fill [data-field-id] .field-label').allTextContents();
  expect(labels).toEqual(['Farm unit', 'Truck', 'Ticket', 'Gross', 'Tare']);
  const gross = page.getByLabel('Gross', { exact: true });
  const tare = page.getByLabel('Tare', { exact: true });
  const ticket = page.getByLabel('Ticket', { exact: true });
  await expect(gross).toHaveAttribute('inputmode', 'decimal');
  await expect(tare).toHaveAttribute('inputmode', 'decimal');
  expect(await gross.evaluate((el) => [getComputedStyle(el).fontSize, el.getBoundingClientRect().height >= 48])).toEqual(['16px', true]);
  await expect(page.getByLabel('Date', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Notes', { exact: true })).toHaveCount(0);

  // First entry: the unit and truck are picked once.
  const before = await localDay();
  await page.getByLabel('Search for Farm unit').fill('North');
  await page.locator('.link-results').getByRole('button', { name: 'North 40' }).click();
  await page.getByLabel('Search for Truck').fill('Truck 1');
  await page.locator('.link-results').getByRole('button', { name: 'Truck 1' }).click();
  await ticket.fill('T-100');
  await gross.fill('80000');
  await tare.fill('30000');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-entry');
  await press(info, page.getByRole('button', { name: 'Save and add another' }));
  await expect(page.getByText('Saved T-100')).toBeVisible();

  // Second entry: the unit and truck are already chosen and the cursor is in the ticket.
  await expect(page.getByRole('group', { name: 'Farm unit' }).getByRole('link', { name: 'North 40' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Truck' }).getByRole('link', { name: 'Truck 1' })).toBeVisible();
  await expect(ticket).toHaveValue('');
  await expect(ticket).toBeFocused();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-kept-values');
  await ticket.fill('T-101');
  await gross.fill('61000.5');
  await tare.fill('20000');

  // Leaving now asks first; Stay keeps the entry.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  const ask = page.getByRole('alertdialog', { name: 'Leave this form? What you typed will be lost.' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Stay' }).click();
  await expect(ticket).toHaveValue('T-101');

  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Net weight', { exact: true })).toHaveText('41000.5');
  const after = await localDay();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'form-saved');

  // Back goes to a fresh entry, then to the app, without asking: nothing was typed in either.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  await expect(ticket).toHaveValue('');
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Rename app Shop' })).toBeVisible();

  // Both loads have today's date in the account's zone (the browser's, taken at sign-up), the unit and the truck.
  await page.getByRole('link', { name: 'Loads', exact: true }).click();
  for (const n of [1, 2]) {
    await openRecord(page, info, n);
    expect([before, after]).toContain(await page.getByLabel('Date', { exact: true }).inputValue());
    await expect(page.getByRole('group', { name: 'Farm unit' }).getByRole('link', { name: 'North 40' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Truck' }).getByRole('link', { name: 'Truck 1' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to Loads' }).click();
  }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm run e2e`
Expected: FAIL in all three projects only if an earlier task left a gap; otherwise the new test passes at once, since Tasks 9 to 13 built every step. Either way every earlier smoke test passes.

- [ ] **Step 3: Close any gap the test shows, and update the README and the carry-over notes as above**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; every smoke test in `desktop`, `phone` and `phone-webkit`, with the screenshots `form-designer`, `app-forms`, `form-entry`, `form-kept-values` and `form-saved` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: the load entry form end to end, with README and carry-over notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a 360 px phone a driver opens `Load entry` from the app page, picks the farm unit and truck once, types the ticket and weights with the number keyboard, taps `Save and add another`, and the next entry opens with the unit and truck chosen and the cursor in the ticket; each load has today's date in the account's zone without the driver seeing it.
- A designer makes and changes a custom form at 360 px, with buttons to move fields and no sideways scroll, and every table still has its default form on the new-record page.
- The server, not the browser, applies a form's rules: values only for its inputs, its own requirements with the existing message, hidden defaults with `today` resolved at the moment of saving; everything else goes through `RecordStore` unchanged.
- A busy answer can be tried again in the grid, on the record page and on a form page; only a version conflict locks until Reload, and it locks the whole record; a refusal seen twice offers Reload; nothing a person typed is lost by a failed save.
- No form change, field change or saved entry can leave a form unable to save a record the table would take: a required field must be on every form, and a default that stops being valid is dropped.

## Decisions made while planning

- The default form keeps the existing record routes on the server: `POST /api/tables/:tableId/records` already applies exactly its rules (every field a record can take, the table's requirements, no defaults), so a `default` id on the form-record routes would only restate them. `default` is not a uuid, so `/api/forms/default/…` answers 404 like any malformed id. In the web app the default form's page is the existing `/tables/:tableId/records/new` (kept, so links from linked-record sections with `?link=&to=` work as before), and `/tables/:tableId/records/:id` stays the record page, which changes a record through every field as the default form would.
- On the default form's page `Save` still goes back to the table (or to the record the entry was added from), as it did; only custom forms show the saved record with `Saved` after `Save`. The default form is what a designer uses while building a table, where seeing the new record in the grid is the point, and every existing browser test of the new-record page keeps its meaning. `Save and add another` behaves the same on both.
- Calculated fields on a form are stored as entries of `core.form_fields` (with hidden, required and keep false and no default) rather than as a separate `shows` list. One list gives one position order, so read-only lines interleave with the inputs exactly as placed, and the foreign key's cascade removes a deleted calculated field as it does any other. The brief's `shows` are the entries `formShows` returns.
- The default value column is `default_value`, because `default` is a reserved word in SQL.
- Defaults are stored as the record API's own text forms: a number as its decimal string (a JSON number is accepted and stored as `checkValue` writes it), a date as `YYYY-MM-DD` or `today`, a checkbox as true or false, a link as the record id. They are read back the same way, except that a link default comes with its record's name. Default values are checked with the record validator's `checkValue` and its messages; a blank text default is stored as no default.
- A default that is no longer valid is dropped when the form is read, not deleted: a link default whose record is gone, and a choice default no longer among the choices. A hidden field whose default was dropped becomes an ordinary input (`formInputs`), on the page and on the server alike, so a form never needs a value it cannot be given. The stored value stays until the designer saves the form again.
- Deleting a field: no case was found where taking the field off a form leaves the form unable to save. A form needs a value only for fields of its table, and a deleted field is no longer one; the fields a form must hold are the table's remaining required fields, which the deletion does not change. So forms do not join the dependents that refuse a delete; the foreign key's cascade takes the field off every form.
- Adding a new field with Required set is refused, like making an existing field required, while the table has custom forms: none of them can hold the field yet. The message names the forms; the designer adds the field, puts it on the forms, then makes it required.
- `GET /api/tables/:tableId/forms` returns summaries (id, table, name), the default first; the full form is `GET /api/forms/:formId` (`FormView`: the form, its table and the account's time zone), which the fill-in page and the designer use, so only one request per page names link defaults' records. `GET /api/apps/:appId/forms` is added so the app page lists every table's forms with one request. No reorder route: forms keep the order they were made in (noted in the carry-over).
- `today` on the server is `core.formula_today` with the account's zone, the function `today()` formulas use. A shown date default of `today` is worked out in the browser by the shared `todayIn` with the zone from `FormView`, at the moment each entry opens; it is only a starting value the person can see and change.
- Form names follow `checkName` with a new `NameKind` `'Form'` (`Form name can't be blank`), are unique per table ignoring case, and a taken name is `conflict` (409) with `A form named "<name>" already exists`, as table and field names are. 50 forms per table answers `A table can have up to 50 forms`. A form cannot have more fields than its table because each field may appear once; that is the limit's check.
- The form's own `required` can add a requirement and never remove one: a field is required on a form when the entry says so or the table does (`isRequiredOn`). The designer sends `required: true` for a field the table requires, which is what it shows.
- Making a field required checks `core.forms` while holding its table's row, the lock every form change takes first; form rows are locked only by form changes, after the table row. This keeps the order app, tables, forms, field.
- `RecordStore`'s third parameter becomes an options object (`{ limits, log }`); the two tests that passed limits pass `{ limits }`. A store built without a logger logs nothing; the record and form routes pass `app.log`.
- Every `appChanging()` and `tooSlow()` answer becomes `busy`, including the bound-value guard and the refused-delete count that find the design changing underneath them: all of them say to try again. Version conflicts, refused deletes and taken names stay `conflict`.
- "Fails the same way twice in a row" is read as two refusals in a row with the same message. Refusals are 401, 403, 404 and a 422 with no message for the inputs being saved; busy, rate limits, lost connections and server faults (status 0 or 500 and up) are always offered again.
- Escape in a grid cell drops any unsaved value of the cell (a refused one or a `Not saved` one), not only a refused one, unless a save of the cell is out; in each case the person is giving up what they typed.
- Leaving a form with typed values is asked about with React Router's `useBlocker`, which needs a data router: `main.tsx` and `renderApp` wrap the existing `<Routes>` in one catch-all route of `createBrowserRouter` / `createMemoryRouter`. Nothing else about routing changes. Kept values and starting values do not count as typed, so a fresh entry leaves without asking.
- The page that changes a record through a form offers `Save` only; `Save and add another` belongs to new entries (noted in the carry-over).
- A yes/no field is a pair of large `Yes` and `No` buttons and a choice field of up to six choices is a row of large buttons, each with `aria-pressed`, so they meet the tap size on a phone; pressing the chosen choice again clears it unless the field is required. A field with no answer sends nothing, and the server stores a checkbox's false as before.
- The form page's back link goes to the app page (`Back to tables`), where the forms are listed, rather than to the table's grid, which a driver may never use.
- The designer and the Forms section's Edit, Delete and New form are shown to everyone who can open the table, as the field menu is today; the server's `design` decision refuses anyone it should. Hiding them by role is stage 5's (noted).
- A failed form save shows messages under their inputs and focuses the first in form order (which scrolls it into view and keeps a phone's keyboard open). A message under a field the page does not show, or `This field is not on this form`, means the form changed while it was open; the page then offers `Reload the form` and keeps every typed value.
