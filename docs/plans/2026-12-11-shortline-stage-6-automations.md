# Shortline Stage 6 (Automations) Implementation Plan

**Goal:** When something happens in an app, Shortline does something about it, and says afterwards what it did. The farm manager's rule **Add net to inventory** runs when a Load is added and increases the Inventory of the load's Farm Unit by the load's Net. The shop foreman's rule **Close finished work orders** runs when a Work Order's Status comes to be Done: it sets Closed on to today and adds a record to Service History with the machine and the work order's Total. His rule **Overdue work orders** runs each morning at 6:00 in the account's time zone and, for each Work Order whose Due is before today and whose Status is not Done, emails him `Overdue: {Title}` with the machine and the due date. Every run is in the app's run log with the record it ran for and what each action did in plain words; a run that failed (the load's Farm unit was empty; the mail provider refused the email) says what failed and can be run again from the log, without doing twice what it had already done.

**Architecture:** An automation is a row of `core.automations`: an app, one table, a name, on or off, and a definition (one trigger, conditions in the existing filter model, one to five actions) that `checkAutomation` in `shared` judges for the server and the designer alike. Nothing an automation does happens inside a person's request. A record write through `RecordStore` asks, before its transaction, which automations of the table are on; inside the transaction, after the record is written, it judges their conditions in SQL with `filterSql` under the automations' own access context (and, for a change, compares the record with what it held before the write, which it locked first), and queues a row of `core.automation_runs` for each automation that fired, in the same transaction. A worker in the server process claims queued runs one at a time (`for update skip locked`, in a short transaction of its own), runs each action through `RecordStore` under the automation's context, and writes each action's outcome in plain words. A run is delivered at least once and is safe to repeat: every write an action makes records, in the write's own transaction, a row of `core.automation_effects` keyed by the run and the action, so a second delivery adds no second record and adds no weight twice. Once a minute a tick, under a Postgres advisory lock, queues one run for every date or schedule automation that fell due since the last tick (at most 24 hours back), each due day once by a unique key; the worker turns that run into one run for each record that meets the conditions. Emails go through the existing `Mailer`. The designer is built from the report designer's pieces (`FilterBuilder`, `MoveButtons`, `LinesPart`, `useLeaveGuard`, `useBarPadding`, `holdProps`).

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No dependency is added to any workspace: the queue is two Postgres tables, the schedule is `Intl.DateTimeFormat` and the date helpers of `shared/src/dates.ts`, and the timers are the helper the file sweep already uses (`startSweeper`).

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 6 scope against the spec:** the spec's "Automations" section whole: the five triggers (record added; record changed; a field reaches a value; a date field arrives; a fixed schedule), conditions as field comparisons on the record, the three actions (send an email; add a record; update this record or a linked one) and the run log. Out of scope, and written into the notes in Task 18: calling other systems, text messages, approvals, formulas in action values, a dry run on a chosen record, and seeing an email bounce.

## Tasks

Two lanes are built at once, each in a checkout of its own. **S** tasks touch `shared/` and `server/` only; **W** tasks touch `web/` and `e2e/` only (a checkpoint also writes `README.md` and `docs/`). Tasks 1 and 2 are the contract both lanes start from: the W lane begins once they are in, and from then on builds against the routes and shapes written under "Shared Types and API contract" with mocked answers, never against unfinished server work. At a checkpoint both lanes are merged and the whole browser suite runs.

| # | Lane | Task | Depends on | Checkpoint |
| --- | --- | --- | --- | --- |
| 1 | S | Shared: the types, limits and words of automations; templates, addresses, rounding and due days | | |
| 2 | S | Shared: the one check of an automation, what it uses, and its parts in words | 1 | the contract: W starts here |
| 3 | S | The automations table, service and routes; fields and tables an automation uses cannot be deleted | 2 | |
| 4 | W | The Automations section of the app page | 2 | |
| 5 | W | The designer: name, table, on or off, trigger, conditions, and Save | 4 | |
| 6 | W | The designer: actions that change a record and add a record | 5 | |
| 7 | W | Checkpoint A: an automation designed, saved, reopened, reordered and deleted in the browser | 3, 6 | **A** |
| 8 | S | A record write queues its automations' runs in its own transaction | 3 | |
| 9 | S | What an automation reads and writes through the record store, once only | 8 | |
| 10 | S | The worker: claiming a run, running its actions, writing its result | 9 | |
| 11 | S | The run log's routes, Run again, and the worker in the server process | 10 | |
| 12 | W | The run log page | 4 | |
| 13 | W | The designer: the email action | 6 | |
| 14 | W | Checkpoint B: a load adds to its farm unit, a finished work order is closed, a failed run is run again | 11, 13 | **B** |
| 15 | S | The email action | 11 | |
| 16 | S | The minute tick: schedules and dates, catching up, and the log's sweep | 15 | |
| 17 | S | The person field in automations: email to the person a field holds, and no `is me` (skipped while the code has no person field kind) | 15 | |
| 18 | W | Checkpoint C: overdue work orders emailed each morning, end to end; README and notes | 16, 17 | **C** |

Browser tests are written in Tasks 7, 14 and 18 only.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No dependency is added and the lockfile does not change.
- One path for records. Every read and write an automation makes of a record table (judging its conditions, finding the records a schedule runs for, reading the record it runs for, adding a record, changing one) goes through `RecordStore` (`server/src/records/store.ts`): its `decide`, its read plan, `filterSql` and `validateRecordInput`. Nothing in `server/src/automations/` builds SQL over a record table. An action's write is validated exactly as a person's is: a required field left empty, a choice that is not one of the field's, a link to a record that is gone each fail the action with the store's own words.
- SQL names come only from `server/src/tenant/names.ts` (`qualified`, `columnName`, `quoteIdent`); every value a person typed, every id, every limit and every time is a bound parameter. An id in a path or body that belongs to another account or app, a malformed id and an id that names nothing answer alike: `not_found` with the same body (`notFound()`) for a path, and the same field message for an id in a body.
- Errors are `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422, `busy` 503, in the `ApiError` shape, with plain words a farm office can act on. Every statement of the automations' service runs under `plainly` (`server/src/forms/service.ts`) with the automations' own `PlainWords`, or under `designTransaction` (`server/src/schema/service.ts`); every statement the store adds runs under `storeError`. No database error surfaces raw, to a person or into the run log: a run's failure is words from `RUN_MESSAGES`, the store's own field messages, or `RUN_MESSAGES.unexpected`, with the cause in the server's log only.
- A person's save never fails because of an automation's design. An automation whose stored definition no longer fits its table is queued unjudged and fails in the log with `This automation needs changing before it can run.`; an automation deleted while a save it would have set off is under way is simply not queued. A save can fail for an automation only as it can for its own read-back: a statement cut off by the time limit, or a clash with a design change, answers `busy` and writes nothing.
- The design lock order (`server/src/schema/service.ts`, the comment at its top) is extended, never reordered: app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row, then `core.reports` rows in id order, then (once stage 5 is in, where its plan puts them) `core.roles` rows in id order and `core.app_members` and `core.app_admins` rows, then `core.app_home_reports` rows, **then `core.automations` rows in id order, then `core.automation_runs` rows, then `core.automation_effects` rows**. The automations' rows come after every row stage 5 adds. A save of an automation takes the app's row (`for no key update`, a create and a reorder only), the `core.tables` rows of every table it reads or writes in id order (`lockTables`), then its own row (`for no key update`). A record write takes its record's row, then the rows of the automations it sets off (`for key share`), then, when a run made the write, that run's effect row; it never takes a table, field, form or report row afterwards. The worker never holds a run's row while an action runs, and never holds a run row and an automation row in one transaction.
- "May design this app" is asked in one place, `requireDesign(ctx, null)` (`server/src/schema/service.ts`), by every automation route. The context an automation reads and writes under is made in one place, `automationContext` (`server/src/access/context.ts`, Task 3). Both are re-read against the code as stage 5 leaves it before this stage is built ("Decisions made while planning" says what stage 5's plan does to each).
- Every rule is stated once and called: the limits (`AUTOMATION_LIMITS`), what an automation may be (`checkAutomation`), what it uses (`automationUses`), a template (`parseTemplate`, `printTemplate`, `fillTemplate`), an address (`isEmailAddress`), when a trigger falls due (`dueDays`), a number as a number field holds it (`roundPlaces`, then the store's own check), the words of a run (`RUN_MESSAGES`, `runWords`). Words both sides show are constants in `shared/src/automations.ts`; the Messages table says where each is seen.
- The clock is never read inside a rule. `RecordStore` takes `now` in its options; the worker, the tick and the sweep take `now` in theirs (the real clock when not given). "Today" is `todayIn(timeZone, now())` in the account's time zone (`accountTimeZone`); a time of day is a wall-clock time in that zone (`wallClock`). Tests pass a fixed `now`.
- Numbers are compared, added and rounded in the database as `numeric` or as decimal text with `BigInt`; a number never passes through a JavaScript number on its way from one record to another or into an email. Nothing a person reads as a number, a date or a time is worked out in the browser: the run log's times arrive as text in the account's time zone.
- The worker and the tick are started by `server/src/main.ts` and by nothing else. `buildApp` never starts them; the test harness builds a worker that only runs when a test calls `drain()`, and a test calls the tick itself with its own clock.
- Nothing a person typed or chose is lost by a failed save, a version conflict or a session that ends: in the designer the design stays on the page, the controls are held (`holdProps`) while a save is out, and leaving with changes asks first (`useLeaveGuard`).
- One responsive web app, phone first. Every screen works at 360 px wide and the page never scrolls sideways. Every control is at least `var(--tap)` (48 px) tall. Every input has a visible label and a name unique within its line. A button held while its request is out uses `aria-disabled` through `holdProps` (`web/src/tables/hold.ts`) with a guarded handler, never `disabled`, and keeps focus; focus is never left on the page body by a control that removes itself; each failure is a fresh keyed alert; a status line exists before its words; a page that reads again after a failure says so over what it still shows; a page reached after a save focuses its heading once.
- Words people see are app, table, field, record, form, report, list, summary, chart, role, automation and template, and for this stage trigger, condition, action, run and run log. They are never column, row, query, widget, dashboard, entity or schema, and for this stage never job, queue, worker, outbox, cron or webhook.
- Tests are real code that can fail. Server tests use real Postgres and close their harnesses with `trackHarnesses()`; they never wait on a clock (a run is run by `drain()`, a tick by calling it with a time), but for the two tests of the process's own timers, which wait for a run with `vi.waitFor`; a race is run 20 times. Web tests render through `renderApp` with `mockApi`, `mockApiHolding` or `mockApiGated` (`web/src/test-utils.tsx`), with no sleeps and with waited focus assertions (`await vi.waitFor(() => expect(x).toHaveFocus())`); a replaced global is put back in `finally` or `afterEach`. Browser tests run in `desktop`, `phone` (360 x 740) and `phone-webkit`, use the helpers in `e2e/smoke.spec.ts`, and leave `e2e/guard.ts` unchanged; every `getByLabel` and role name that could match more than one thing is exact. Every behaviour has a test that fails without it.
- A task lists every existing test file whose expectations it changes. After every task, `npm test -w <its workspaces> && npm run typecheck -ws --if-present` passes; a checkpoint runs `npm test && npm run typecheck -ws --if-present && npm run e2e` and reports the counts per project.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after. Nothing in the repository says or hints how the code was produced.

## Review Focus

1. **A run delivered twice.** The server stops between an action's write and the run's result, or a run left `running` is claimed again while its first delivery is still going. The weight is added once and one record is added: Task 9, `an action's write is made once however often its run is delivered …` and `two deliveries of one run racing, 20 times …`; Task 10, `a run left running by a server that stopped is taken again after ten minutes, and what it had done is not done twice`; Task 11, `Run again does only what had not been done …`. An email already noted as sent is not sent again, and the one gap (a stop between the send and its note) is stated: Task 15, `an email refused for one of three addresses …`.
2. **Automations that set each other off, and one that changes its own record.** Two automations that update each other's tables stop after three runs, with a fourth row in the log saying why; an automation that changes the record it ran for does not set itself off again, while another automation of the same table still runs: Task 9, `a write made by a run queues what it sets off one deeper, and not the automation that made it for its own record`; Task 10, `two automations that set each other off stop three deep …`.
3. **A save that meets a broken, hidden or vanishing automation.** A person whose role hides the field an automation's conditions read still sets it off; an automation whose definition no longer fits never fails the save; one deleted between the save's first read and its commit is not queued and nothing fails; a save that is refused or rolled back queues nothing: Task 8, `conditions are judged for the app, not for the person …`, `a broken automation never fails a person's save …`, `an automation deleted, or turned off, while a save it would set off is under way …`, and `a load added queues a run for each automation of its table … in the save's own transaction`, whose last assertions refuse and roll back a save.
4. **Time.** 6:00 in the account's zone, not the server's; a time of day that does not exist on the day clocks go forward and one that comes twice when they go back; a server down over the due minute, for an hour and for three days; two server processes ticking the same minute; day 31 in February: Task 1, `a trigger falls due by the wall clock of the account's time zone …`; Task 16, `a tick queues each due automation once …`, `a server that was down catches up for at most 24 hours, each due run once …`, `two ticks at once: one does the work …`.
5. **Values nobody typed on purpose.** A record's text that holds `{Title}`, or a line break in a field used in a subject; a copied number with ten decimal places, and one of sixteen whole digits; an empty amount; an empty link; a field the target table requires that the action does not set; an address field holding `ask Dave`; the 201st email of a day: Task 1, `a template is typed with field names in braces, kept by field id, and filled once`; Task 9, `an amount is added in the database …`; Task 10, `an action that cannot be done fails in plain words, and the actions after it are not run`; Task 15, `a template is filled once …`, `an address held in a field …` and `the 201st email of a day is not sent …`.

---

## File Structure

```
shared/src/types.ts                          the automation types of "Shared Types and API contract"
shared/src/automations.ts                    limits, words, templates, addresses, rounding, due days, checkAutomation, automationUses
shared/src/dates.ts                          weekdayOf, monthLength (exported)
shared/package.json                          the export "./automations"
shared/test/automations.test.ts, automation-check.test.ts
server/migrations/013_automations.sql        core.automations, automation_runs, automation_effects, automation_mail, automation_clock
server/src/access/context.ts                 automationContext
server/src/automations/service.ts            list, read, create, update, delete, reorder
server/src/automations/uses.ts               automationsBlockingField, automationsBlockingTable (called by the schema service)
server/src/automations/routes.ts             every /api route of automations and runs; the dev routes
server/src/automations/outbox.ts             Outbox: the automations a write may set off, queueing runs, an action's effect row
server/src/automations/run.ts                runClaimed: one run's actions and its result
server/src/automations/worker.ts             Worker: claimNext, drain, start, stop
server/src/automations/log.ts                listRuns, runAgain
server/src/automations/mail.ts               the email action: recipients, templates filled, the day's count
server/src/automations/tick.ts               tick, tickWindow, sweepRuns
server/src/automations/start.ts              startAutomations: the worker, the minute tick and the hourly sweep of one server process
server/src/records/watch.ts                  WriteWatcher, Watched, Fired, WriteCause (what the store asks of automations)
server/src/records/store.ts                  watched writes; readExact, matching, createFor, changeFor
server/src/records/routes.ts, server/src/forms/routes.ts   the store is given the app's watcher
server/src/schema/service.ts                 the lock-order comment; deleteField and deleteTable ask uses.ts
server/src/mail/mailer.ts                    fromName; MemoryMailer.refusing
server/src/app.ts, server/src/main.ts, server/src/shutdown.ts
server/test/harness.ts                       Harness.outbox, Harness.worker, HarnessOptions.now
server/test/farm.ts                          Farm Units, Loads, Equipment, Work Orders, Service History for the automation tests
server/test/automations.test.ts, automations.routes.test.ts, automation-deletes.test.ts, automation-watch.test.ts,
  automation-writes.test.ts, automation-runs.test.ts, automation-log.test.ts, automation-mail.test.ts, automation-tick.test.ts
server/test/migrate.test.ts, shutdown.test.ts, dev-route.test.ts
web/src/automations/api.ts, fixtures.ts
web/src/automations/AutomationsSection.tsx   the app page's section
web/src/automations/AutomationDesigner.tsx   the page, its design, Save
web/src/automations/TriggerPart.tsx          the trigger and its options
web/src/automations/ActionsPart.tsx          the actions' list; RecordAction (change a record, add a record)
web/src/automations/EmailAction.tsx          the email action
web/src/automations/RunLogPage.tsx
web/src/reports/FilterBuilder.tsx            legend and noneText props
web/src/reports/ReportDesigner.tsx           Part, LinesPart and Describe exported
web/src/apps/AppPage.tsx, web/src/App.tsx, web/src/styles.css
web tests                                    AutomationsSection.test.tsx, AutomationDesigner.test.tsx, ActionsPart.test.tsx, EmailAction.test.tsx, RunLogPage.test.tsx (automations); FilterBuilder.test.tsx, AppPage.test.tsx
e2e/smoke.spec.ts                            three tests, one a checkpoint
README.md, docs/notes/stage-1-carryover.md
```

## Shared Types and API contract

```ts
// shared/src/types.ts — Task 1 adds these; no existing type changes.
export type TriggerKind = 'added' | 'changed' | 'reaches' | 'date' | 'schedule';
/** How often a schedule runs: every day; on chosen days of the week (0 Sunday to 6 Saturday); or on a day of the month (in a shorter month, its last day). */
export type ScheduleRepeat = { every: 'day' } | { every: 'week'; days: number[] } | { every: 'month'; day: number };
export type AutomationTrigger =
  | { kind: 'added' }
  | { kind: 'changed'; fieldIds: string[] }                          // none: any change
  | { kind: 'reaches' }                                              // the conditions were not met before the write and are met after it
  | { kind: 'date'; fieldId: string; days: number; at: string }      // days: 0 on the day, -2 two days before, 3 three days after; at: 'HH:MM'
  | { kind: 'schedule'; repeat: ScheduleRepeat; at: string; each: boolean };   // each: once for each record that meets the conditions; false: once, with no record
/** Where a field's value comes from when an action writes a record. `field`, `increase` and `decrease` name a field of the record the automation runs for. */
export type ValueSource =
  | { from: 'fixed'; value: string | boolean | LinkRef | null }      // by the target field's kind, as a form's default is; null empties the field
  | { from: 'field'; fieldId: string }
  | { from: 'today' }
  | { from: 'increase' | 'decrease'; fieldId: string };              // a change only: the target number field moved by a number field's value
export interface FieldSetting { fieldId: string; source: ValueSource }   // fieldId: a field of the record written
export type MailTo = { kind: 'address'; address: string } | { kind: 'field'; fieldId: string };
export type AutomationAction =
  | { id: string; kind: 'email'; to: MailTo[]; subject: string; body: string }           // subject and body: text with {Field name} placeholders
  | { id: string; kind: 'add'; tableId: string; values: FieldSetting[] }                 // a record in a table of the same app
  | { id: string; kind: 'update'; linkFieldId: string | null; values: FieldSetting[] };  // this record (null), or the record that link field points to
export interface AutomationBody { trigger: AutomationTrigger; filter: Filter; actions: AutomationAction[] }
/** An automation as written (POST body; PATCH adds `version`). */
export type AutomationInput = { name: string; enabled: boolean } & AutomationBody;
export type OffReason = 'failures';
export type AutomationDef = { id: string; appId: string; tableId: string; version: number; offReason: OffReason | null } & AutomationInput;
export interface AutomationSummary {
  id: string; tableId: string; tableName: string; name: string; trigger: TriggerKind;
  enabled: boolean; offReason: OffReason | null; failedInARow: number;
}
export interface AutomationView { automation: AutomationDef; table: TableDef; timeZone: string }
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
export interface RunOutcome { actionId: string; status: 'done' | 'failed'; text: string }
export interface RunEntry {
  id: string; automationId: string; automationName: string; tableId: string;
  /** The record it ran for; null for a run with none. `label` is null when the record no longer exists or the reader may not see it. */
  record: { id: string; label: string | null } | null;
  event: TriggerKind; status: RunStatus;
  at: string;                        // when it was queued, ISO
  when: string;                      // the same moment as `2026-12-10 06:00`, in the account's time zone
  note: string | null;               // why it was stopped, or what failed before any action ran
  outcomes: RunOutcome[];            // one for each action reached, in the order they ran
  canRunAgain: boolean;              // failed, and its automation is on
}
export interface RunPage { runs: RunEntry[]; next: string | null }   // next: the `before` of the page of older runs

// shared/src/automations.ts — Tasks 1 and 2.
export const AUTOMATION_LIMITS = {
  maxAutomations: 50, maxActions: 5, maxRecipients: 10, maxSettings: 50, maxSubject: 200, maxBody: 10_000, maxDays: 366,
  maxDepth: 3, failuresToOff: 20, scheduleRecords: 1_000, mailsPerDay: 200,
  logDays: 90, logRuns: 10_000, logPage: 50,
  catchUpHours: 24, claimMinutes: 10, busyTries: 3, busyWaitSeconds: 30, mailTimeoutSeconds: 30,
} as const;
export type TemplatePart = { t: string } | { f: string };            // text as typed, or the id of a field of the automation's table
/** An action as stored: an email's subject and body as parts, a fixed link as `{ id, label: null }`; everything else as written. */
export type StoredAction =
  | { id: string; kind: 'email'; to: MailTo[]; subject: TemplatePart[]; body: TemplatePart[] }
  | Exclude<AutomationAction, { kind: 'email' }>;
export interface StoredAutomation { trigger: AutomationTrigger; filter: Filter; actions: StoredAction[] }
export function checkAutomation(raw: unknown, table: TableDef, tables: ReadonlyMap<string, TableDef>, mode: CheckMode):
  { ok: true; automation: StoredAutomation } | { ok: false; problems: Record<string, string> };
export function shownAutomation(stored: StoredAutomation, table: TableDef): AutomationBody;
export function automationUses(a: StoredAutomation, table: TableDef, tables: ReadonlyMap<string, TableDef>): { fields: Set<string>; tables: Set<string> };
```

`tables` holds every table of the app, the automation's own included. "Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<place>]`. The places of an automation are: `name`, `enabled`, `version`, `trigger`, `trigger.fieldIds`, `trigger.fieldId`, `trigger.days`, `trigger.at`, `trigger.repeat`, `trigger.each`, `filter`, `filter.<n>`, `actions`, `actions.<n>`, `actions.<n>.to`, `actions.<n>.to.<m>`, `actions.<n>.subject`, `actions.<n>.body`, `actions.<n>.tableId`, `actions.<n>.linkFieldId`, `actions.<n>.values`, `actions.<n>.values.<m>`.

`MailTo` gains a third kind, `{ kind: 'person'; fieldId }`, only if Task 17 is built.

An action's `id` is kept by the server when it is 1 to 64 letters, digits or hyphens and no other action of the automation has it; any other (the designer sends `''` for an action just added) is given a new uuid when the automation is saved. A run remembers what it did by action id, so `Run again` after the automation was changed still skips what was done.

## Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/apps/:appId/automations` | | `AutomationSummary[]`, in the app's order | design of the app |
| `POST /api/tables/:tableId/automations` | `AutomationInput` | 201, `AutomationDef` (version 1, last in the app's order) | design |
| `GET /api/automations/:automationId` | | `AutomationView` (templates as text with the fields' names now; each fixed link and link condition with its record's name, or null) | design |
| `PATCH /api/automations/:automationId` | `AutomationInput & { version }` | `AutomationDef`, version raised by one; saved with `enabled: true` its count of failed runs starts again | design |
| `DELETE /api/automations/:automationId` | | 204; its runs go with it | design |
| `PUT /api/apps/:appId/automations/order` | `{ ids }`, every automation of the app once | `AutomationSummary[]` in the new order | design |
| `GET /api/apps/:appId/automation-runs?automation=&result=&before=` | | `RunPage`: 50 runs, newest first; `automation` an automation's id; `result` one of `done`, `failed`, `stopped`, `waiting` (queued or running); `before` a run id | design |
| `POST /api/automation-runs/:runId/again` | | `RunEntry`, now `queued` | design |
| `POST /api/dev/automations/settle` | `{ appId }` | `{ ran }` once no run of the app is queued or running | `SHORTLINE_DEV=1` only |
| `POST /api/dev/automations/tick` | `{ appId, from, to }` (two ISO instants) | `{ queued }` | `SHORTLINE_DEV=1` only |
| `PUT /api/dev/mail-refused` | `{ to, refused }` | 204 | `SHORTLINE_DEV=1` only |

Error cases, each with its words in the Messages table: a body that does not fit, 422 field messages by place; a name another automation of the app has (ignoring case), 409 `An automation named "<name>" already exists`; a `version` that is not the stored one, 409 `AUTOMATION_MESSAGES.changed` (a `version` that is not a whole number from 1 is the field message `version: changed`); the 51st automation of an app, 422 `AUTOMATION_MESSAGES.tooMany`; a reorder that does not name every automation once, 422 `ids: order`; a filter value outside `done`, `failed`, `stopped`, `waiting`, an `automation` that is not an automation of the app, or a `before` that is not a run id, 422 `RUN_MESSAGES.filter`; `Run again` of a run that is not failed, 409 `RUN_MESSAGES.notFailed`, and of one whose automation is off, 409 `RUN_MESSAGES.turnOnFirst`; a field or a table an automation uses, deleted: 409 `Automations depend on this field: <names>` or `Automations depend on this table: <names>`, from the existing delete routes. Another account's or app's id, a malformed id and one that names nothing: the same 404. A person who cannot design the app: 403 `You don't have access to this app`.

Pages: `/apps/:appId/automations/new`, `/automations/:automationId/edit` (the designer) and `/apps/:appId/automations/runs` (the run log; `?automation=<id>&result=failed` are its filters).

## Messages (each written here once; in `shared/src/automations.ts` unless a file is named)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `AUTOMATION_MESSAGES.trigger` | `Choose what sets the automation off` | save: `trigger` |
| `AUTOMATION_MESSAGES.changedFields` | `Choose fields of this table that a person fills in, each once` | `trigger.fieldIds` |
| `AUTOMATION_MESSAGES.dateField` | `Choose a field of this table that holds a date` | `trigger.fieldId` |
| `AUTOMATION_MESSAGES.days` | `Enter a whole number of days, up to 366` | `trigger.days` |
| `AUTOMATION_MESSAGES.at` | `Choose a time of day` | `trigger.at` |
| `AUTOMATION_MESSAGES.repeat` | `Choose every day, days of the week or a day of the month` | `trigger.repeat` |
| `AUTOMATION_MESSAGES.weekdays` | `Choose at least one day of the week` | `trigger.repeat` |
| `AUTOMATION_MESSAGES.monthDay` | `Choose a day of the month from 1 to 31` | `trigger.repeat` |
| `AUTOMATION_MESSAGES.each` | `Choose each record or once with no record` | `trigger.each` |
| `AUTOMATION_MESSAGES.reachesNeeds` | `Add at least one condition: the automation runs when a record comes to meet them` | `filter`, for the trigger `reaches` with no condition |
| `AUTOMATION_MESSAGES.noRecordFilter` | `Conditions are judged on a record. Run it for each record, or remove them.` | `filter`, for a schedule that runs with no record |
| `AUTOMATION_MESSAGES.noRecord` | `This runs with no record, so it can't use a record's fields` | `actions.<n>` (a change), `actions.<n>.to.<m>`, `.subject`, `.body`, `.values.<m>`, for a schedule that runs with no record |
| `AUTOMATION_MESSAGES.actionsNeeded` | `Add at least one action` | `actions` |
| `AUTOMATION_MESSAGES.actionsTooMany` | `An automation can have up to 5 actions` | `actions`; beside `Add action` at the limit |
| `AUTOMATION_MESSAGES.actionKind` | `Choose what the action does` | `actions.<n>` |
| `AUTOMATION_MESSAGES.toNeeded` | `Add at least one address to send to` | `actions.<n>.to` |
| `AUTOMATION_MESSAGES.toTooMany` | `Send to up to 10 addresses` | `actions.<n>.to`; beside `Add address` at the limit |
| `AUTOMATION_MESSAGES.address` | `Enter an email address` | `actions.<n>.to.<m>` |
| `AUTOMATION_MESSAGES.toField` | `Choose a field that holds text` | `actions.<n>.to.<m>` |
| `AUTOMATION_MESSAGES.subject` | `Give the email a subject` | `actions.<n>.subject` |
| `AUTOMATION_MESSAGES.subjectLong` | `Keep the subject under 200 characters` | `actions.<n>.subject` |
| `AUTOMATION_MESSAGES.body` | `Write what the email says` | `actions.<n>.body` |
| `AUTOMATION_MESSAGES.bodyLong` | `Keep the message under 10,000 characters` | `actions.<n>.body` |
| `noSuchField(name)` | `There is no field named "Machine" in this table` | `actions.<n>.subject`, `.body`: a `{name}` that is no field's name |
| `AUTOMATION_MESSAGES.addTable` | `Choose a table of this app` | `actions.<n>.tableId` |
| `AUTOMATION_MESSAGES.linkField` | `Choose a link field of this table` | `actions.<n>.linkFieldId` |
| `AUTOMATION_MESSAGES.valuesNeeded` | `Set at least one field` | `actions.<n>.values` |
| `AUTOMATION_MESSAGES.valuesTooMany` | `Set up to 50 fields` | `actions.<n>.values` |
| `AUTOMATION_MESSAGES.valueField` | `Choose a field that can be given a value` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.valueOnce` | `A field can be set only once` | `actions.<n>.values` |
| `requiredMissing(names)` | `Give a value to each field the table requires: Title, Machine` | `actions.<n>.values` of an action that adds a record |
| `AUTOMATION_MESSAGES.source` | `Choose where the value comes from` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.sourceField` | `Choose a field of this table` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.sourceKind` | `That field's value doesn't fit this field` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.today` | `Only a date field can be set to today` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.step` | `Only a number field can be increased or decreased, by a field that holds numbers` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.stepOnAdd` | `A new record has nothing to increase or decrease` | `actions.<n>.values.<m>` |
| `AUTOMATION_MESSAGES.fixed` | `Enter a value that fits this field` | `actions.<n>.values.<m>`, where the value is not of the field's kind at all; a value of the right kind that the field refuses gets the record store's own words (`Enter a number`, `Pick one of the listed choices`, `That record no longer exists`) |
| `AUTOMATION_MESSAGES.enabled` | `Choose on or off` | `enabled` |
| `AUTOMATION_MESSAGES.needsFixing` | `This automation needs changing before it can run.` | a run's note, followed by each problem as `<place>: <message>` |
| `AUTOMATION_MESSAGES.changed` | `Someone else saved this automation while you were changing it.` | 409 `conflict`; `version` field message; the designer's alert, with `Save over their changes` |
| `AUTOMATION_MESSAGES.tooMany` | `An app can have up to 50 automations` | create, 422 `invalid` |
| `AUTOMATION_MESSAGES.order` | `Give every one of this app's automations, each once` | reorder: `ids` |
| `AUTOMATION_MESSAGES.tooSlow` | `Finding the records took too long. Narrow the conditions.` | a schedule or date run's note, `busy` |
| `automationNameTaken(name)` | `An automation named "Add net to inventory" already exists` | 409 `conflict`; under the name box |
| `automationsUseField(names)` | `Automations depend on this field: Add net to inventory, Overdue work orders` | 409 `conflict` from `DELETE /api/fields/:fieldId`; the field's delete dialog |
| `automationsUseTable(names)` | `Automations depend on this table: Add net to inventory` | 409 `conflict` from `DELETE /api/tables/:tableId`; the table's delete dialog |
| `automationPlace(key)` | `Automation name`, `Trigger`, `Conditions`, `Condition 2`, `Actions`, `Action 1`, `Action 1, To`, `Action 1, Subject`, `Action 1, Message`, `Action 2, Table`, `Action 2, Record`, `Action 2, Fields`, `Action 2, field 3` | a run's note; beside `Save` as `<place>: <message>` |
| `TRIGGER_NAMES` | `A record is added`, `A record is changed`, `A record comes to meet the conditions`, `A date in a record arrives`, `On a schedule` | the designer's `Runs when` |
| `triggerText(trigger, table)` | `When a record is added`; `When a record is changed`; `When Status or Due is changed`; `When a record comes to meet the conditions`; `On Due, at 06:00`; `2 days before Due, at 06:00`; `3 days after Due, at 06:00`; `Every day at 06:00`; `On Monday and Thursday at 06:00`; `On day 31 of each month at 06:00` | the designer, under `Trigger` |
| `mailFooter(app, automation)` | `Sent by the automation "Overdue work orders" in the Shop app.` | the last line of every email, after a blank line |
| `RUN_MESSAGES.tooDeep` | `Not run: automations had already set each other off three deep, and a chain stops there.` | a stopped run's note |
| `RUN_MESSAGES.off` | `Not run: the automation was turned off before this could run.` | a stopped run's note |
| `RUN_MESSAGES.recordGone` | `Not run: the record it was for no longer exists.` | a stopped run's note |
| `RUN_MESSAGES.changedSince` | `Not run: the automation was changed before this could run.` | a stopped run's note: a schedule's or a date's run whose automation now has another trigger |
| `RUN_MESSAGES.matchedTooMany` | `More than 1,000 records matched, so only the first 1,000 were run.` | a stopped schedule or date run's note |
| `RUN_MESSAGES.alreadyDone` | `Already done on an earlier try.` | an outcome, when an earlier delivery made the write and the run's own note of it was lost |
| `RUN_MESSAGES.mailLimit` | `This account has sent its 200 automation emails for today, so this one was not sent. More can be sent tomorrow.` | a failed email's outcome |
| `RUN_MESSAGES.unexpected` | `Something went wrong running this. Run it again.` | a failed run's note |
| `RUN_MESSAGES.notFailed` | `Only a failed run can be run again.` | `Run again`, 409 |
| `RUN_MESSAGES.turnOnFirst` | `Turn the automation on to run this again.` | `Run again`, 409 |
| `RUN_MESSAGES.filter` | `Choose an automation of this app and a result` | the run log route, 422 |
| `RUN_MESSAGES.turnedOff` | `Turned off after 20 failed runs in a row. The run log says what failed; fix it, then turn the automation on again.` | the designer, under `On`; the section, under the automation's name |
| `runWords.changed(table, label, what)` | `Changed North 40 in Farm Units: Inventory increased by 50000.1.`; `Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10; Notes set to (empty).` | a done change's outcome |
| `runWords.set(field, value)` | `Closed on set to 2026-12-10`; `Notes set to (empty)` | a part of `what` |
| `runWords.stepped(field, kind, amount)` | `Inventory increased by 50000.1`; `Inventory decreased by 2` | a part of `what` |
| `runWords.leftAsIs(field, source)` | `Inventory left as it is, since Net is empty` | a part of `what` |
| `runWords.added(table, label)` | `Added JD 8245R to Service History.` | a done add's outcome |
| `runWords.notAdded(table, problems)` | `Not added to Service History. Machine: This field is required.` | a failed add's outcome |
| `runWords.notChanged(table, problems)` | `Not changed in Farm Units. Inventory: That number is too large for this field.` | a failed change's outcome |
| `runWords.linkEmpty(field)` | `Farm unit is empty on this record, so there was no record to change.` | a failed change's outcome |
| `runWords.targetGone()` | `The record to change no longer exists.` | a failed change's outcome |
| `runWords.sent(addresses)` | `Sent to foreman@example.com, office@example.com.` | a done email's outcome |
| `runWords.mailRefused(address)` | `The email to foreman@example.com could not be sent.` | a failed email's outcome |
| `runWords.noAddress(field)` | `Foreman email is empty on this record, so there was no address to send to.` | a failed email's outcome |
| `runWords.badAddress(field, value)` | `Foreman email holds "ask Dave", which is not an email address.` | a failed email's outcome |
| `runWords.matched(n)` | `No records matched.`; `1 record matched. It has a run of its own.`; `3 records matched. Each has a run of its own.` | the outcome of a schedule or date run that found its records |
| `NUMBER_TOO_LARGE` (`server/src/records/store.ts`) | `That number is too large for this field` | the field message of a change whose sum passes what a number field holds |
| `RESULT_NAMES` | `Waiting to run`, `Running`, `Done`, `Failed`, `Stopped` | the run log |
| `stateText(summary)` (`web/src/automations/AutomationsSection.tsx`) | `On`; `Off`; `On. Its last run failed.`; `On. Its last 3 runs failed.`; `RUN_MESSAGES.turnedOff` | under an automation's name in the section |
| `automationDeleteQuestion(name)` (`web/src/automations/AutomationsSection.tsx`) | `Delete "Add net to inventory" and its run log? Runs waiting to run will not run. This can't be undone.` | the delete dialog |
| `AUTOMATIONS_STALE` | `The automations couldn't be read again, so this list may be out of date.` | the section, before a failure, over the list it still shows |
| (`web/src/automations/AutomationsSection.tsx`) | `<automation>, place 2 of 4`; `<automation> moved to position 2 of 4` | the name of a line's group; said after `Move up` or `Move down` |
| `LEAVE_AUTOMATION` (`web/src/automations/AutomationDesigner.tsx`) | `Leave this page? The changes to this automation will be lost.` | leaving the designer with changes |
| (`web/src/automations/AutomationDesigner.tsx`) | `Automation` | the heading of the designer's page when its first read failed, over the failure and `Try again` |
| `AUTOMATION_NAME_NEEDED` | `Give the automation a name` | beside `Save` |
| `FIX_PARTS` (`web/src/reports/ReportDesigner.tsx`, as it is) | `Fix the parts marked above` | beside `Save` |
| `SAVING_AUTOMATION` | `Saving the automation...` | beside `Save` while a save is out |
| `AUTOMATION_DELETED` | `This automation was deleted while you were changing it, so it can't be saved. What you made is still shown here.` | the designer's alert after a save answered not found, with `Back to the app` |
| `NO_TABLES` | `This app has no tables yet. Make a table first, then an automation for it.` | the new-automation page of an app with no table |
| `TABLE_FIXED` | `Remove the conditions and actions to choose another table.` | under `Table` once the design has a condition or an action |
| `ANY_CHANGE` | `None ticked: any change sets it off.` | under `Only when one of these changes` |
| `ZONE_HINT` | `Times are in the account's time zone.` | under `Time of day` |
| `SHORT_MONTH` | `In a shorter month it runs on the month's last day.` | under `Day of the month` for 29, 30 and 31 |
| `NO_CONDITIONS` | `No conditions: it runs for every record.` | the designer's Conditions with none |
| `PLACEHOLDER_HINT` (`web/src/automations/EmailAction.tsx`) | `A field's name in braces, like {Title}, is replaced by its value on the record.` | under `Message` |
| `REQUIRED_HINT(names)` (`web/src/automations/ActionsPart.tsx`) | `This table requires: Title, Machine.` | under `Table` of an action that adds a record |
| `RUNS_AS` (`web/src/automations/RunLogPage.tsx`) | `Automations act for the app, not for a person: role limits do not apply to what they change.` | the top of the run log |
| `NO_RUNS`, `NO_RUNS_MATCH` | `No runs yet.`; `No runs match.` | the run log with nothing to list |
| `RUN_SET` | `It will run again shortly.` | the run log's status line after `Run again` |
| `notRunAgain(message)` | `Not run again. <message>` | the run log's alert |
| `RUNS_STALE` | `The run log couldn't be read again, so what is shown may be out of date.` | the run log, before a failure, over the runs it still shows |

Words used exactly so: the buttons and links `New automation`, `Run log`, `Edit`, `Delete`, `Move up`, `Move down`, `Save`, `Try again`, `Save over their changes`, `Back to the app`, `Add action`, `Remove`, `Add field`, `Add address`, `Add condition`, `Run again`, `Check again`, `Older runs`, `Open`; the labels `Automation name`, `Table`, `On`, `Runs when`, `Date field`, `When` (`On the day`, `Days before`, `Days after`), `Days`, `Time of day`, `Repeats` (`Every day`, `On days of the week`, `On a day of the month`), `Day of the month`, `Run for` (`Each record that meets the conditions`, `Once, with no record`), `Does` (`Send an email`, `Add a record`, `Change a record`), `Record` (`This record`, `The record in <link field>`), `Field`, `Set to` (`A typed value`, `A field of this record`, `Today`, `Increased by`, `Decreased by`), `Value`, `From field`, `By field`, `Send to` (`An address`, `An address held in a field`), `Address`, `Subject`, `Message`, `Insert a field in the subject`, `Insert a field in the message`, `Automation` (`All automations`), `Result` (`Every result`, then `RESULT_NAMES` but `Running`); the parts `Trigger`, `Conditions`, `Actions`, `Action 1`, `Only when one of these changes`, `Days of the week` (`Sunday` to `Saturday`), `Fields to set`, `To`; the headings `Automations`, `New automation`, `Edit <name>`, `Run log`; the status lines `Loading automations...`, `Loading automation...`, `Loading runs...`. Messages that already exist and are used as they are: `Not found`, `Some fields need attention`, `You don't have access to this app`, `Someone else is changing this app. Try again.`, `That took too long. Try again. If this table has long formulas, shortening or removing one will help.`, `Not saved. <message>` (`notSaved`), `Your session ended. Sign in, then try again.` (`SESSION_ENDED_SAVE`), `Can't reach Shortline. Check your connection and try again.`, `This field is required` (`FIELD_REQUIRED`), `Enter a number`, `Enter a real date`, `Pick one of the listed choices`, `That record no longer exists`, and every `FILTER_MESSAGES` text.

---
### Task 1: Shared: the types, limits and words of automations; templates, addresses, rounding and due days

**Lane:** S

**Files:**
- Create: `shared/src/automations.ts`, `shared/test/automations.test.ts`
- Modify: `shared/src/types.ts` (every type under "Shared Types and API contract" that is marked `shared/src/types.ts`), `shared/src/dates.ts` (two exports, below), `shared/package.json` (`"./automations": "./src/automations.ts"` added to `exports`, after `"./reports"`)
- Test: `shared/test/automations.test.ts`

**Interfaces:**
- Consumes: `addDays`, `isDay` (`shared/src/dates.ts`); `FIELD_GONE_NAME` (`shared/src/filter.ts`); the private `utcDate` and `daysInMonth` of `shared/src/dates.ts`, through the two new exports.
- Produces, in `shared/src/dates.ts`:

```ts
/** The day of the week of a day: 0 Sunday to 6 Saturday. */
export function weekdayOf(day: string): number;
/** How many days the day's month has. */
export function monthLength(day: string): number;
```

- Produces, in `shared/src/automations.ts`: `AUTOMATION_LIMITS` (as under Shared Types), `AUTOMATION_MESSAGES`, `RUN_MESSAGES`, `runWords`, `RESULT_NAMES`, `TRIGGER_NAMES`, the functions `noSuchField`, `requiredMissing`, `automationNameTaken`, `automationsUseField`, `automationsUseTable`, `mailFooter` (every text as the Messages table gives it), and:

```ts
export const TRIGGER_KINDS: readonly TriggerKind[];                  // added, changed, reaches, date, schedule
export const WEEKDAY_NAMES: readonly string[];                       // Sunday to Saturday
/** A time of day as it is written: `06:00`, `23:59`. */
export function isTimeOfDay(v: unknown): v is string;
/** An address mail can be sent to: at most 254 characters, no white space, one `@` with something before it and a dotted name after it. */
export function isEmailAddress(v: unknown): v is string;
/** Decimal text rounded to `places` decimal places, halves away from zero, as the database rounds a number it stores; text that is not a decimal number is returned as it is. */
export function roundPlaces(text: string, places?: number): string;  // 6 when not given

export type TemplatePart = { t: string } | { f: string };
/** Text as typed, with each `{Field name}` (ignoring case and the spaces around the name) made the field's id. A name that is no field's is the problem. */
export function parseTemplate(text: string, fields: readonly FieldDef[]): { ok: true; parts: TemplatePart[] } | { ok: false; problem: string };
/** The parts as text again, each field by its name as it is now; a field no longer in the table reads `{A field no longer in this table}`. */
export function printTemplate(parts: readonly TemplatePart[], fields: readonly FieldDef[]): string;
/** The parts with each field replaced by its text in `values` (by field id; nothing for a field it does not hold). What is put in is never read again. */
export function fillTemplate(parts: readonly TemplatePart[], values: Readonly<Record<string, string>>): string;
/** A subject as one line: every run of white space, line breaks included, one space; none at either end; at most 200 characters. */
export function subjectLine(text: string): string;

/** The wall clock of an instant in a time zone: its day, and the minutes since that day's midnight. UTC for a zone the runtime does not know. */
export function wallClock(timeZone: string, at: Date): { day: string; minutes: number };
/**
 * The days on which a date or schedule trigger falls due after `from` and up to `to`: each day whose time of day, on the
 * time zone's wall clock, is later than `from`'s and not later than `to`'s, and on which a schedule repeats. A date
 * trigger is due on every such day (its records are found by their date: Task 16).
 */
export function dueDays(trigger: Extract<AutomationTrigger, { kind: 'date' | 'schedule' }>, timeZone: string, from: Date, to: Date): string[];
```

- `parseTemplate` reads `/\{([^{}\n]*)\}/g`: a pair of braces on one line with no brace inside. A pair holding nothing but spaces is text as typed; so is a brace with no partner. Adjacent text is one `t` part; an empty text gives no parts.
- `dueDays` compares wall clocks, never instants: a day `D` is due when `(D, at)` is after `wallClock(from)` and not after `wallClock(to)`, comparing the day first and then the minutes. So a time of day that does not exist on the day the clocks go forward is due at the first tick after the gap; one that comes twice when they go back is due at both, and the run's unique key (Task 16) makes it one run; and when `to`'s wall clock is not after `from`'s (the repeated hour), nothing is due. A month day past the month's length is due on the month's last day.
- `wallClock` is built as `todayIn` (`shared/src/forms.ts`) is: `Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)`, and the UTC parts when that throws.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/automations.test.ts
import { expect, test } from 'vitest';
import {
  AUTOMATION_LIMITS, AUTOMATION_MESSAGES, RESULT_NAMES, RUN_MESSAGES, TRIGGER_KINDS, TRIGGER_NAMES, WEEKDAY_NAMES, automationNameTaken,
  automationsUseField, automationsUseTable, dueDays, fillTemplate, isEmailAddress, isTimeOfDay, mailFooter, noSuchField, parseTemplate,
  printTemplate, requiredMissing, roundPlaces, runWords, subjectLine, wallClock,
} from '../src/automations.js';
import { monthLength, weekdayOf } from '../src/dates.js';
import type { AutomationTrigger } from '../src/types.js';
import { orders } from './scope.js';

type Due = Extract<AutomationTrigger, { kind: 'date' | 'schedule' }>;
const at = (iso: string) => new Date(iso);
const LA = 'America/Los_Angeles';

test('the limits and words of automations are stated once', () => {
  expect(AUTOMATION_LIMITS).toEqual({
    maxAutomations: 50, maxActions: 5, maxRecipients: 10, maxSettings: 50, maxSubject: 200, maxBody: 10_000, maxDays: 366,
    maxDepth: 3, failuresToOff: 20, scheduleRecords: 1_000, mailsPerDay: 200, logDays: 90, logRuns: 10_000, logPage: 50,
    catchUpHours: 24, claimMinutes: 10, busyTries: 3, busyWaitSeconds: 30, mailTimeoutSeconds: 30,
  });
  expect(TRIGGER_KINDS.map((k) => TRIGGER_NAMES[k])).toEqual([
    'A record is added', 'A record is changed', 'A record comes to meet the conditions', 'A date in a record arrives', 'On a schedule']);
  expect(WEEKDAY_NAMES).toEqual(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
  expect(RESULT_NAMES).toEqual({ queued: 'Waiting to run', running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' });
  // Every text of the Messages table that starts AUTOMATION_MESSAGES. or RUN_MESSAGES. is pinned here, key by key.
  expect(AUTOMATION_MESSAGES).toEqual({
    trigger: 'Choose what sets the automation off', changedFields: 'Choose fields of this table that a person fills in, each once',
    dateField: 'Choose a field of this table that holds a date', days: 'Enter a whole number of days, up to 366', at: 'Choose a time of day',
    repeat: 'Choose every day, days of the week or a day of the month', weekdays: 'Choose at least one day of the week',
    monthDay: 'Choose a day of the month from 1 to 31', each: 'Choose each record or once with no record',
    reachesNeeds: 'Add at least one condition: the automation runs when a record comes to meet them',
    noRecordFilter: 'Conditions are judged on a record. Run it for each record, or remove them.',
    noRecord: "This runs with no record, so it can't use a record's fields",
    actionsNeeded: 'Add at least one action', actionsTooMany: 'An automation can have up to 5 actions', actionKind: 'Choose what the action does',
    toNeeded: 'Add at least one address to send to', toTooMany: 'Send to up to 10 addresses', address: 'Enter an email address',
    toField: 'Choose a field that holds text', subject: 'Give the email a subject', subjectLong: 'Keep the subject under 200 characters',
    body: 'Write what the email says', bodyLong: 'Keep the message under 10,000 characters', addTable: 'Choose a table of this app',
    linkField: 'Choose a link field of this table', valuesNeeded: 'Set at least one field', valuesTooMany: 'Set up to 50 fields',
    valueField: 'Choose a field that can be given a value', valueOnce: 'A field can be set only once', source: 'Choose where the value comes from',
    sourceField: 'Choose a field of this table', sourceKind: "That field's value doesn't fit this field", today: 'Only a date field can be set to today',
    step: 'Only a number field can be increased or decreased, by a field that holds numbers', stepOnAdd: 'A new record has nothing to increase or decrease',
    fixed: 'Enter a value that fits this field', enabled: 'Choose on or off', needsFixing: 'This automation needs changing before it can run.',
    changed: 'Someone else saved this automation while you were changing it.', tooMany: 'An app can have up to 50 automations',
    order: "Give every one of this app's automations, each once", tooSlow: 'Finding the records took too long. Narrow the conditions.',
  });
  expect(RUN_MESSAGES).toEqual({
    tooDeep: 'Not run: automations had already set each other off three deep, and a chain stops there.',
    off: 'Not run: the automation was turned off before this could run.', recordGone: 'Not run: the record it was for no longer exists.',
    changedSince: 'Not run: the automation was changed before this could run.',
    matchedTooMany: 'More than 1,000 records matched, so only the first 1,000 were run.', alreadyDone: 'Already done on an earlier try.',
    mailLimit: 'This account has sent its 200 automation emails for today, so this one was not sent. More can be sent tomorrow.',
    unexpected: 'Something went wrong running this. Run it again.', notFailed: 'Only a failed run can be run again.',
    turnOnFirst: 'Turn the automation on to run this again.', filter: 'Choose an automation of this app and a result',
    turnedOff: 'Turned off after 20 failed runs in a row. The run log says what failed; fix it, then turn the automation on again.',
  });
  expect([noSuchField('Machine'), requiredMissing(['Title', 'Machine']), automationNameTaken('Add net'), automationsUseField(['A', 'B']), automationsUseTable(['A']),
    mailFooter('Shop', 'Overdue work orders')]).toEqual([
    'There is no field named "Machine" in this table', 'Give a value to each field the table requires: Title, Machine',
    'An automation named "Add net" already exists', 'Automations depend on this field: A, B', 'Automations depend on this table: A',
    'Sent by the automation "Overdue work orders" in the Shop app.']);
});

test('what a run did, in words', () => {
  expect(runWords.changed('Farm Units', 'North 40', ['Inventory increased by 50000.1'])).toBe('Changed North 40 in Farm Units: Inventory increased by 50000.1.');
  expect(runWords.changed('Work Orders', 'Hydraulic leak', [runWords.set('Closed on', '2026-12-10'), runWords.set('Notes', null)]))
    .toBe('Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10; Notes set to (empty).');
  expect([runWords.stepped('Inventory', 'increase', '50000.1'), runWords.stepped('Inventory', 'decrease', '2'), runWords.leftAsIs('Inventory', 'Net')])
    .toEqual(['Inventory increased by 50000.1', 'Inventory decreased by 2', 'Inventory left as it is, since Net is empty']);
  expect(runWords.added('Service History', 'JD 8245R')).toBe('Added JD 8245R to Service History.');
  expect(runWords.notAdded('Service History', [['Machine', 'This field is required'], ['Cost', 'Enter a number']]))
    .toBe('Not added to Service History. Machine: This field is required. Cost: Enter a number.');
  expect(runWords.notChanged('Farm Units', [['Inventory', 'That number is too large for this field']]))
    .toBe('Not changed in Farm Units. Inventory: That number is too large for this field.');
  expect(runWords.linkEmpty('Farm unit')).toBe('Farm unit is empty on this record, so there was no record to change.');
  expect(runWords.targetGone()).toBe('The record to change no longer exists.');
  expect(runWords.sent(['foreman@example.com', 'office@example.com'])).toBe('Sent to foreman@example.com, office@example.com.');
  expect(runWords.mailRefused('foreman@example.com')).toBe('The email to foreman@example.com could not be sent.');
  expect(runWords.noAddress('Foreman email')).toBe('Foreman email is empty on this record, so there was no address to send to.');
  expect(runWords.badAddress('Foreman email', 'ask Dave')).toBe('Foreman email holds "ask Dave", which is not an email address.');
  expect([0, 1, 3, 1000].map(runWords.matched)).toEqual(['No records matched.', '1 record matched. It has a run of its own.',
    '3 records matched. Each has a run of its own.', '1,000 records matched. Each has a run of its own.']);
});

test('an address, a time of day, and a number rounded as the database rounds it', () => {
  for (const good of ['foreman@example.com', 'a.b+c@farm.co.nz', `${'a'.repeat(242)}@example.com`]) expect(isEmailAddress(good), good).toBe(true);
  for (const bad of ['', 'ask Dave', 'a@b', '@b.com', 'a@.com', 'a @b.com', 'a@b.com ', 'a@b@c.com', `${'a'.repeat(243)}@example.com`, null, 7]) {
    expect(isEmailAddress(bad), String(bad)).toBe(false);
  }
  for (const good of ['00:00', '06:00', '23:59']) expect(isTimeOfDay(good), good).toBe(true);
  for (const bad of ['6:00', '24:00', '06:60', '06:00:00', ' 06:00', '', null, 600]) expect(isTimeOfDay(bad), String(bad)).toBe(false);
  expect(['1', '1.5', '12.340000', '1.1234564', '1.1234565', '0.9999995', '-0.0000004', '-1.9999995', '43333.2666666667', '999999999999999.9999995', 'abc']
    .map((text) => roundPlaces(text))).toEqual(['1', '1.5', '12.34', '1.123456', '1.123457', '1', '0', '-2', '43333.266667', '1000000000000000', 'abc']);
  expect(roundPlaces('2.5', 0)).toBe('3');
});

test('a template is typed with field names in braces, kept by field id, and filled once', () => {
  const parsed = parseTemplate('Overdue: {Notes} on { equipment }, opened {OPENED}', orders.fields);
  expect(parsed).toEqual({ ok: true, parts: [{ t: 'Overdue: ' }, { f: 'notes' }, { t: ' on ' }, { f: 'machine' }, { t: ', opened ' }, { f: 'opened' }] });
  if (!parsed.ok) throw new Error('the template did not parse');
  // Shown again with the fields' names as they are now.
  const renamed = orders.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'Title' } : f));
  expect(printTemplate(parsed.parts, renamed)).toBe('Overdue: {Title} on {Equipment}, opened {Opened}');
  expect(parseTemplate(printTemplate(parsed.parts, renamed), renamed)).toEqual(parsed);
  // Filled from a record's shown values; a value that itself holds braces is text and is not filled again.
  expect(fillTemplate(parsed.parts, { notes: '{Opened} {Notes}', machine: 'JD 8245R' })).toBe('Overdue: {Opened} {Notes} on JD 8245R, opened ');
  expect(parseTemplate('Cost {Cost}', orders.fields)).toEqual({ ok: false, problem: 'There is no field named "Cost" in this table' });
  // Braces that hold nothing, or have no partner on their line, are text as typed.
  for (const text of ['{}', '{ }', 'a { b', 'a } b', '{\n}', 'plain']) expect(parseTemplate(text, orders.fields), text).toEqual({ ok: true, parts: [{ t: text }] });
  expect(parseTemplate('', orders.fields)).toEqual({ ok: true, parts: [] });
  expect(printTemplate([{ t: 'x ' }, { f: 'gone' }], orders.fields)).toBe('x {A field no longer in this table}');
  expect(subjectLine('  Overdue:\r\n Hydraulic\tleak  ')).toBe('Overdue: Hydraulic leak');
  expect(Array.from(subjectLine('é'.repeat(300)))).toHaveLength(200);
});

test('a trigger falls due by the wall clock of the account\'s time zone, once for each day, whatever the clocks do', () => {
  const six: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true };
  // 06:00 on 10 December in Los Angeles is 14:00 UTC.
  expect(wallClock(LA, at('2026-12-10T14:00:00Z'))).toEqual({ day: '2026-12-10', minutes: 360 });
  expect(dueDays(six, LA, at('2026-12-10T13:59:00Z'), at('2026-12-10T14:00:00Z'))).toEqual(['2026-12-10']);
  expect(dueDays(six, LA, at('2026-12-10T14:00:00Z'), at('2026-12-10T14:01:00Z'))).toEqual([]);
  expect(dueDays(six, 'UTC', at('2026-12-10T13:59:00Z'), at('2026-12-10T14:00:00Z'))).toEqual([]);
  // A server that was down from the 8th: every day whose 06:00 passed meanwhile.
  expect(dueDays(six, LA, at('2026-12-08T15:00:00Z'), at('2026-12-10T14:30:00Z'))).toEqual(['2026-12-09', '2026-12-10']);
  // The clocks go forward on 14 March 2027: 02:30 never comes, and is due at the first minute after the gap.
  const halfPastTwo: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '02:30', each: false };
  expect(dueDays(halfPastTwo, LA, at('2027-03-14T09:59:00Z'), at('2027-03-14T10:00:00Z'))).toEqual(['2027-03-14']);
  // They go back on 1 November 2026: 01:30 comes twice and is due both times (one run, by its key), and the minute the hour repeats nothing is.
  const halfPastOne: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '01:30', each: false };
  expect(dueDays(halfPastOne, LA, at('2026-11-01T08:29:00Z'), at('2026-11-01T08:30:00Z'))).toEqual(['2026-11-01']);
  expect(dueDays(halfPastOne, LA, at('2026-11-01T09:29:00Z'), at('2026-11-01T09:30:00Z'))).toEqual(['2026-11-01']);
  expect(dueDays(halfPastOne, LA, at('2026-11-01T08:59:00Z'), at('2026-11-01T09:00:00Z'))).toEqual([]);
  // Days of the week, and a day of the month that a shorter month does not have.
  const twice: Due = { kind: 'schedule', repeat: { every: 'week', days: [1, 4] }, at: '06:00', each: true };
  expect(dueDays(twice, 'UTC', at('2026-12-06T00:00:00Z'), at('2026-12-13T00:00:00Z'))).toEqual(['2026-12-07', '2026-12-10']);
  const last: Due = { kind: 'schedule', repeat: { every: 'month', day: 31 }, at: '06:00', each: true };
  expect(dueDays(last, 'UTC', at('2027-02-27T00:00:00Z'), at('2027-03-01T23:00:00Z'))).toEqual(['2027-02-28']);
  expect(dueDays(last, 'UTC', at('2026-12-30T00:00:00Z'), at('2026-12-31T23:00:00Z'))).toEqual(['2026-12-31']);
  // A date trigger is due every day at its time; Auckland is already on the 10th when it is 17:00 UTC on the 9th.
  expect(dueDays({ kind: 'date', fieldId: 'due', days: -2, at: '06:00' }, 'Pacific/Auckland', at('2026-12-09T16:59:00Z'), at('2026-12-09T17:00:00Z'))).toEqual(['2026-12-10']);
  // A zone the runtime does not know is read as UTC; a window that runs backwards holds nothing.
  expect(wallClock('Nowhere/Zone', at('2026-12-10T14:05:00Z'))).toEqual({ day: '2026-12-10', minutes: 845 });
  expect(dueDays(six, LA, at('2026-12-10T14:01:00Z'), at('2026-12-10T14:00:00Z'))).toEqual([]);
  expect([weekdayOf('2026-12-10'), monthLength('2027-02-10'), monthLength('2028-02-10')]).toEqual([4, 28, 29]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- automations`
Expected: FAIL, cannot find module `../src/automations.js`.

- [ ] **Step 3: Add the types, the two date exports, the package export and `shared/src/automations.ts`**

The three bodies that a signature does not settle:

```ts
// shared/src/automations.ts
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmailAddress = (v: unknown): v is string => typeof v === 'string' && v.length <= 254 && ADDRESS.test(v);

export function roundPlaces(text: string, places = 6): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return text;
  const [, sign, whole, frac = ''] = m;
  const kept = frac.slice(0, places).padEnd(places, '0');
  const scaled = BigInt(whole + kept) + (frac.length > places && frac[places]! >= '5' ? 1n : 0n);
  const digits = scaled.toString().padStart(places + 1, '0');
  const cut = places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/\.?0+$/, '');
  return sign && cut !== '0' ? `-${cut}` : cut;
}

const minutesOf = (at: string): number => Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5));
function repeats(repeat: ScheduleRepeat, day: string): boolean {
  if (repeat.every === 'day') return true;
  if (repeat.every === 'week') return repeat.days.includes(weekdayOf(day));
  return Number(day.slice(8, 10)) === Math.min(repeat.day, monthLength(day));
}
export function dueDays(trigger: Extract<AutomationTrigger, { kind: 'date' | 'schedule' }>, timeZone: string, from: Date, to: Date): string[] {
  const start = wallClock(timeZone, from);
  const end = wallClock(timeZone, to);
  const at = minutesOf(trigger.at);
  const after = (clock: { day: string; minutes: number }, day: string) => day > clock.day || (day === clock.day && at > clock.minutes);
  const due: string[] = [];
  // The window is never more than a few days; the count only bounds a clock set far wrong.
  for (let day = start.day, n = 0; day <= end.day && n < 400; day = addDays(day, 1), n += 1) {
    if (!after(start, day) || after(end, day)) continue;
    if (trigger.kind === 'schedule' && !repeats(trigger.repeat, day)) continue;
    due.push(day);
  }
  return due;
}
```

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the types, limits and words of automations, with templates, addresses, exact rounding and the days a trigger falls due"
```

---

### Task 2: Shared: the one check of an automation, what it uses, and its parts in words

**Lane:** S

**Files:**
- Modify: `shared/src/automations.ts`
- Create: `shared/test/automation-check.test.ts`
- Test: `shared/test/automation-check.test.ts`

**Interfaces:**
- Consumes: `filterProblems`, `cleanFilter`, `fieldValueKind`, `isRecordId`, `CheckMode` (`shared/src/filter.ts`); `isPlainFieldType` (`shared/src/formula/fields.ts`); `NUMBER_TEXT` (`shared/src/formula/limits.ts`); `isDay`; Task 1's templates, `isEmailAddress`, `isTimeOfDay`.
- Produces `checkAutomation`, `shownAutomation`, `automationUses` (signatures under Shared Types), and:

```ts
/** The fields of a table an action can give a value: its plain fields and its links, in position order. */
export function settableFields(table: TableDef): FieldDef[];
/** Where a problem is, as people read it (the Messages table's `automationPlace`); a key that is not a place is returned as it is. */
export function automationPlace(key: string): string;
/** The trigger in words (the Messages table's `triggerText`); a field no longer in the table reads as `FIELD_GONE_NAME`. */
export function triggerText(trigger: AutomationTrigger, table: TableDef): string;
```

`checkAutomation` takes `unknown` and never throws; a key is read only from an object that holds it itself. It reads a template as text (what a person typed) or as parts (what is stored), so the same check judges a save and a stored definition before it runs. It gives every problem that can be judged, by place, and on success the automation as it is stored. Its rules, in order:

- **Trigger** (`trigger`: an object whose `kind` is one of `TRIGGER_KINDS`, else `trigger: trigger`).
  - `changed`: `fieldIds` absent is none; else a list of at most 50 ids, each a field of the table that `settableFields` gives, each once (`trigger.fieldIds: changedFields`). Stored in the order given.
  - `date`: `fieldId` a field of the table whose `fieldValueKind` is `date` (`trigger.fieldId: dateField`); `days` a whole number from -366 to 366 (`trigger.days: days`); `at` a time of day (`trigger.at: at`).
  - `schedule`: `repeat` an object with `every` of `day`, `week` or `month` (`trigger.repeat: repeat`); for `week`, `days` a list of one to seven whole numbers 0 to 6, each once, stored sorted (`weekdays`); for `month`, `day` a whole number 1 to 31 (`monthDay`); `at` a time of day; `each` true when absent, else a boolean (`trigger.each: each`).
- **Conditions** (`filter`): `filterProblems(raw.filter, scope, mode)`, stored as `cleanFilter` keeps it. An absent `filter` is no conditions. `reaches` with none: `filter: reachesNeeds`. A schedule with `each: false` and any condition: `filter: noRecordFilter`.
- **Actions** (`actions`): a list of 1 to 5 (`actionsNeeded`, `actionsTooMany`), each an object whose `kind` is `email`, `add` or `update` (`actions.<n>: actionKind`). An `id` is kept as Shared Types says, else stored `''`.
  - `email`: `to` a list of 1 to 10 (`actions.<n>.to`: `toNeeded`, `toTooMany`), each `{ kind: 'address', address }` whose address, trimmed, `isEmailAddress` (`actions.<n>.to.<m>: address`; stored trimmed), or `{ kind: 'field', fieldId }` naming a field of the table whose kind is `text` (`toField`). `subject`: its text, trimmed, is not empty (`subject`) and has at most 200 characters (`subjectLong`); `body`: not empty (`body`), at most 10,000 characters (`bodyLong`); each parses (`parseTemplate`'s problem under its place). A template given as parts (a stored one) must be a list of `{ t: <text> }` and `{ f: <the id of a field of the table> }`; a part that is neither, or names a field that is gone, is `noSuchField(FIELD_GONE_NAME)` under its place, and the lengths are judged on the parts printed.
  - `add`: `tableId` a table in `tables` of the automation's own app (`actions.<n>.tableId: addTable`). `values` against that table.
  - `update`: `linkFieldId` null (this record: the target table is the automation's own, the `table` given), or a link field of the table whose target is in `tables` (`actions.<n>.linkFieldId: linkField`). `values` against the target table.
  - An action whose target table is not known (its `tableId` or `linkFieldId` was refused) has its `values` left unjudged: the one problem is the table's or the link's.
  - `values`: a list of 1 to 50 (`valuesNeeded`, `valuesTooMany`), each `{ fieldId, source }`: `fieldId` one of `settableFields(target)` (`actions.<n>.values.<m>: valueField`), each once (`actions.<n>.values: valueOnce`); `source` an object with a `from` of `fixed`, `field`, `today`, `increase` or `decrease` (`source`), and then:
    - `fixed`: `value` null, or by the target field's type: text a string of at most 10,000 characters without NUL; number a string that matches `NUMBER_TEXT`; date a day (`isDay`); checkbox a boolean; choice a string, one of the field's choices when `mode` is `save`; link an object whose own `id` is a record id, stored `{ id, label: null }`. Anything else: `fixed`.
    - `field`: `fieldId` a field of the automation's table with a kind (`sourceField`) that fits the target (`sourceKind`): text takes text, choice, number, date and link (the linked record's name); number takes number; date takes date; checkbox takes checkbox; choice takes choice and text; link takes a link field whose target table is the target field's.
    - `today`: the target is a date field (`today`).
    - `increase`, `decrease`: not in an `add` (`stepOnAdd`); the target a number field and `fieldId` a field of the automation's table whose kind is `number` (`step`).
  - An `add` whose target table has a required field, other than a checkbox, among `settableFields` that no setting names: `actions.<n>.values: requiredMissing(<their names in position order>)`, when the list itself had no problem.
  - **With no record** (a schedule with `each: false`): an `update` is `actions.<n>: noRecord`; a `to` of kind `field`, a subject or body with a field part, and a source of `field`, `increase` or `decrease` are each `noRecord` at their place.
- `shownAutomation` is the stored automation with each email's `subject` and `body` printed (`printTemplate`) and nothing else changed.
- `automationUses(a, table, tables)`: `fields` holds every field id the automation names (the trigger's fields, each condition's field, each `to` field, each template's field parts, each `update`'s link field, each setting's target field and each source's field); `tables` holds the automation's table, each `add`'s table and each `update`'s target table.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/automation-check.test.ts
import { expect, test } from 'vitest';
import { AUTOMATION_MESSAGES as M, automationPlace, automationUses, checkAutomation, noSuchField, requiredMissing, settableFields, shownAutomation, triggerText } from '../src/automations.js';
import { FILTER_MESSAGES } from '../src/filter.js';
import type { FieldDef, TableDef } from '../src/types.js';
import { field, formula, orders, ref, tables, withFields } from './scope.js';

const table = (id: string, name: string, fields: FieldDef[]): TableDef => ({ id, appId: 'app', name, labelFieldId: null, fields });
const units = table('fu', 'Farm Units', [field('fu', 'uname', 'Name', 'text', null, 0), field('fu', 'inv', 'Inventory', 'number', null, 1)]);
const loads = table('lo', 'Loads', [
  field('lo', 'ticket', 'Ticket', 'text', null, 0), field('lo', 'unit', 'Farm unit', 'link', { kind: 'link', targetTableId: 'fu' }, 1),
  field('lo', 'gross', 'Gross', 'number', null, 2), field('lo', 'tare', 'Tare', 'number', null, 3),
  formula('lo', 'net', 'Net', { k: 'op', op: '-', a: ref('gross'), b: ref('tare') }, 'number', '[Gross] - [Tare]', 4)]);
const history = table('sh', 'Service History', [
  { ...field('sh', 'hm', 'Machine', 'link', { kind: 'link', targetTableId: 'eq' }, 0), required: true },
  field('sh', 'hcost', 'Cost', 'number', null, 1), field('sh', 'hday', 'Day', 'date', null, 2), field('sh', 'hnote', 'Note', 'text', null, 3)]);
const wo = withFields(orders, field('wo', 'closed', 'Closed on', 'date', null, 11), field('wo', 'email', 'Foreman email', 'text', null, 12),
  field('wo', 'photos', 'Photos', 'attachment', null, 13));
const elsewhere: TableDef = { ...units, id: 'xx', appId: 'other', name: 'Elsewhere' };
const all = new Map([...tables, [units.id, units], [loads.id, loads], [history.id, history], [wo.id, wo], [elsewhere.id, elsewhere]]);
const none = { match: 'all', conditions: [] };

// The three automations of this stage, as a person saves them.
const addNet = { trigger: { kind: 'added' }, filter: none,
  actions: [{ id: 'a1', kind: 'update', linkFieldId: 'unit', values: [{ fieldId: 'inv', source: { from: 'increase', fieldId: 'net' } }] }] };
const closeDone = { trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'is', value: 'Done' }] }, actions: [
  { id: 'a1', kind: 'update', linkFieldId: null, values: [{ fieldId: 'closed', source: { from: 'today' } }] },
  { id: 'a2', kind: 'add', tableId: 'sh', values: [{ fieldId: 'hm', source: { from: 'field', fieldId: 'machine' } }, { fieldId: 'hcost', source: { from: 'field', fieldId: 'total' } }] }] };
const overdue = { trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
  filter: { match: 'all', conditions: [{ fieldId: 'opened', op: 'before', value: { period: 'today' } }, { fieldId: 'status', op: 'isNot', value: 'Done' }] },
  actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: ' foreman@example.com ' }], subject: 'Overdue: {Notes}', body: 'Machine: {Equipment}\nOpened: {opened}' }] };

test('the three automations of this stage are sound, and are stored with their templates by field id', () => {
  expect(checkAutomation(addNet, loads, all, 'save')).toEqual({ ok: true, automation: addNet });
  expect(checkAutomation(closeDone, wo, all, 'save')).toEqual({ ok: true, automation: closeDone });
  const stored = checkAutomation(overdue, wo, all, 'save');
  expect(stored).toEqual({ ok: true, automation: { ...overdue, actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'foreman@example.com' }],
    subject: [{ t: 'Overdue: ' }, { f: 'notes' }], body: [{ t: 'Machine: ' }, { f: 'machine' }, { t: '\nOpened: ' }, { f: 'opened' }] }] } });
  if (!stored.ok) throw new Error('the automation was refused');
  // What is stored passes the same check when it runs, and reads back as text with the fields' names now.
  expect(checkAutomation(stored.automation, wo, all, 'run')).toEqual(stored);
  expect(shownAutomation(stored.automation, wo).actions[0]).toMatchObject({ subject: 'Overdue: {Notes}', body: 'Machine: {Equipment}\nOpened: {Opened}' });
  // Only an automation's own keys are stored; an action's id is kept only when it can be one, once.
  const extra = checkAutomation({ ...addNet, colour: 'red', actions: [{ ...addNet.actions[0], id: 'not an id!', note: 'x' }, { ...addNet.actions[0], id: 'a1' }, { ...addNet.actions[0], id: 'a1' }] }, loads, all, 'save');
  expect(extra.ok && [Object.keys(extra.automation), extra.automation.actions.map((a) => [a.id, Object.keys(a)])])
    .toEqual([['trigger', 'filter', 'actions'], [['', ['id', 'kind', 'linkFieldId', 'values']], ['a1', ['id', 'kind', 'linkFieldId', 'values']], ['', ['id', 'kind', 'linkFieldId', 'values']]]]);
});

/** One change to a sound automation, and the one problem it makes. */
type Case = [what: string, body: unknown, on: TableDef, problems: Record<string, string>];
const change = (n: number, patch: object) => ({ ...closeDone, actions: closeDone.actions.map((a, i) => (i === n ? { ...a, ...patch } : a)) });
const setting = (fieldId: string, source: unknown) => change(0, { values: [{ fieldId, source }] });
const mail = (patch: object) => ({ ...overdue, actions: [{ ...overdue.actions[0], ...patch }] });

test('each part that does not fit is refused under its own place', () => {
  const cases: Case[] = [
    ['no trigger', { ...addNet, trigger: undefined }, loads, { trigger: M.trigger }],
    ['an unknown trigger', { ...addNet, trigger: { kind: 'deleted' } }, loads, { trigger: M.trigger }],
    ['changed: a calculated field', { ...addNet, trigger: { kind: 'changed', fieldIds: ['net'] } }, loads, { 'trigger.fieldIds': M.changedFields }],
    ['changed: a field twice', { ...addNet, trigger: { kind: 'changed', fieldIds: ['gross', 'gross'] } }, loads, { 'trigger.fieldIds': M.changedFields }],
    ['date: not a date field', { ...closeDone, trigger: { kind: 'date', fieldId: 'status', days: 0, at: '06:00' } }, wo, { 'trigger.fieldId': M.dateField }],
    ['date: too many days', { ...closeDone, trigger: { kind: 'date', fieldId: 'opened', days: 367, at: '06:00' } }, wo, { 'trigger.days': M.days }],
    ['date: half a day', { ...closeDone, trigger: { kind: 'date', fieldId: 'opened', days: 0.5, at: '06:00' } }, wo, { 'trigger.days': M.days }],
    ['date: no time', { ...closeDone, trigger: { kind: 'date', fieldId: 'opened', days: 0, at: '6am' } }, wo, { 'trigger.at': M.at }],
    ['schedule: no repeat', { ...overdue, trigger: { kind: 'schedule', at: '06:00' } }, wo, { 'trigger.repeat': M.repeat }],
    ['schedule: no weekday', { ...overdue, trigger: { kind: 'schedule', repeat: { every: 'week', days: [] }, at: '06:00' } }, wo, { 'trigger.repeat': M.weekdays }],
    ['schedule: day 8 of the week', { ...overdue, trigger: { kind: 'schedule', repeat: { every: 'week', days: [8] }, at: '06:00' } }, wo, { 'trigger.repeat': M.weekdays }],
    ['schedule: day 32', { ...overdue, trigger: { kind: 'schedule', repeat: { every: 'month', day: 32 }, at: '06:00' } }, wo, { 'trigger.repeat': M.monthDay }],
    ['schedule: each is not yes or no', { ...overdue, trigger: { ...overdue.trigger, each: 'yes' } }, wo, { 'trigger.each': M.each }],
    ['reaches with no condition', { ...closeDone, filter: none }, wo, { filter: M.reachesNeeds }],
    ['a condition on a field that is gone', { ...addNet, filter: { match: 'all', conditions: [{ fieldId: 'nope', op: 'is', value: 'x' }] } }, loads, { 'filter.0': FILTER_MESSAGES.field }],
    ['no actions', { ...addNet, actions: [] }, loads, { actions: M.actionsNeeded }],
    ['six actions', { ...addNet, actions: Array.from({ length: 6 }, () => addNet.actions[0]) }, loads, { actions: M.actionsTooMany }],
    ['an unknown action', { ...addNet, actions: [{ id: '', kind: 'webhook' }] }, loads, { 'actions.0': M.actionKind }],
    ['add: a table of another app', change(1, { tableId: 'xx' }), wo, { 'actions.1.tableId': M.addTable }],
    ['add: no such table', change(1, { tableId: 'nope' }), wo, { 'actions.1.tableId': M.addTable }],
    ['add: a required field not set', change(1, { values: [{ fieldId: 'hcost', source: { from: 'field', fieldId: 'total' } }] }), wo, { 'actions.1.values': requiredMissing(['Machine']) }],
    ['add: nothing to increase', change(1, { values: [...closeDone.actions[1]!.values, { fieldId: 'hday', source: { from: 'today' } }, { fieldId: 'hnote', source: { from: 'increase', fieldId: 'total' } }] }), wo,
      { 'actions.1.values.3': M.stepOnAdd }],
    ['update: not a link field', { ...addNet, actions: [{ ...addNet.actions[0], linkFieldId: 'ticket' }] }, loads, { 'actions.0.linkFieldId': M.linkField }],
    ['no field set', change(0, { values: [] }), wo, { 'actions.0.values': M.valuesNeeded }],
    ['a field set twice', change(0, { values: [{ fieldId: 'closed', source: { from: 'today' } }, { fieldId: 'closed', source: { from: 'today' } }] }), wo, { 'actions.0.values': M.valueOnce }],
    ['a calculated field set', setting('total', { from: 'fixed', value: '1' }), wo, { 'actions.0.values.0': M.valueField }],
    ['files set', setting('photos', { from: 'fixed', value: null }), wo, { 'actions.0.values.0': M.valueField }],
    ['no source', setting('closed', { from: 'yesterday' }), wo, { 'actions.0.values.0': M.source }],
    ['today into text', setting('notes', { from: 'today' }), wo, { 'actions.0.values.0': M.today }],
    ['a date into a number', setting('hours', { from: 'field', fieldId: 'opened' }), wo, { 'actions.0.values.0': M.sourceKind }],
    ['a source that is gone', setting('hours', { from: 'field', fieldId: 'nope' }), wo, { 'actions.0.values.0': M.sourceField }],
    ['text increased', setting('notes', { from: 'increase', fieldId: 'hours' }), wo, { 'actions.0.values.0': M.step }],
    ['a number increased by a date', setting('hours', { from: 'decrease', fieldId: 'opened' }), wo, { 'actions.0.values.0': M.step }],
    ['a typed number that is not one', setting('hours', { from: 'fixed', value: '1,250' }), wo, { 'actions.0.values.0': M.fixed }],
    ['a typed number as a number', setting('hours', { from: 'fixed', value: 5 }), wo, { 'actions.0.values.0': M.fixed }],
    ['a typed day that is not one', setting('closed', { from: 'fixed', value: '2026-02-30' }), wo, { 'actions.0.values.0': M.fixed }],
    ['a choice the field does not have', setting('status', { from: 'fixed', value: 'Waiting' }), wo, { 'actions.0.values.0': M.fixed }],
    ['a link that names no record', setting('machine', { from: 'fixed', value: { id: 'abc' } }), wo, { 'actions.0.values.0': M.fixed }],
    ['email: nobody', mail({ to: [] }), wo, { 'actions.0.to': M.toNeeded }],
    ['email: eleven', mail({ to: Array.from({ length: 11 }, (_, i) => ({ kind: 'address', address: `a${i}@example.com` })) }), wo, { 'actions.0.to': M.toTooMany }],
    ['email: not an address', mail({ to: [{ kind: 'address', address: 'ask Dave' }] }), wo, { 'actions.0.to.0': M.address }],
    ['email: a number field', mail({ to: [{ kind: 'field', fieldId: 'hours' }] }), wo, { 'actions.0.to.0': M.toField }],
    ['email: no subject', mail({ subject: '   ' }), wo, { 'actions.0.subject': M.subject }],
    ['email: a long subject', mail({ subject: 'x'.repeat(201) }), wo, { 'actions.0.subject': M.subjectLong }],
    ['email: nothing said', mail({ body: '' }), wo, { 'actions.0.body': M.body }],
    ['email: a long message', mail({ body: 'x'.repeat(10_001) }), wo, { 'actions.0.body': M.bodyLong }],
    ['email: a field that is not there', mail({ body: 'See {Machine}' }), wo, { 'actions.0.body': noSuchField('Machine') }],
  ];
  for (const [what, body, on, problems] of cases) {
    expect(checkAutomation(body, on, all, 'save'), what).toEqual({ ok: false, problems });
  }
  // Every problem that can be judged is given at once.
  expect(checkAutomation({ trigger: { kind: 'date', fieldId: 'x', days: 'two', at: '' }, filter: { match: 'some' }, actions: [{ kind: 'email' }] }, wo, all, 'save')).toEqual({ ok: false,
    problems: { 'trigger.fieldId': M.dateField, 'trigger.days': M.days, 'trigger.at': M.at, filter: FILTER_MESSAGES.match, 'actions.0.to': M.toNeeded, 'actions.0.subject': M.subject, 'actions.0.body': M.body } });
  for (const junk of [null, 'x', [], 7]) expect(checkAutomation(junk, wo, all, 'save')).toEqual({ ok: false, problems: { trigger: M.trigger, actions: M.actionsNeeded } });
});

test('a schedule that runs with no record can use nothing of a record', () => {
  const once = { kind: 'schedule', repeat: { every: 'month', day: 1 }, at: '07:00', each: false };
  const sound = { trigger: once, filter: none, actions: [
    { id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'First of the month', body: 'Read the meters.' },
    { id: '', kind: 'add', tableId: 'sh', values: [{ fieldId: 'hm', source: { from: 'fixed', value: { id: '7', label: 'JD 8245R' } } }, { fieldId: 'hday', source: { from: 'today' } }] }] };
  const stored = checkAutomation(sound, wo, all, 'save');
  expect(stored.ok && stored.automation.actions[1]).toEqual({ id: '', kind: 'add', tableId: 'sh',
    values: [{ fieldId: 'hm', source: { from: 'fixed', value: { id: '7', label: null } } }, { fieldId: 'hday', source: { from: 'today' } }] });
  expect(checkAutomation({ ...overdue, trigger: once }, wo, all, 'save')).toEqual({ ok: false, problems: {
    filter: M.noRecordFilter, 'actions.0.subject': M.noRecord, 'actions.0.body': M.noRecord } });
  expect(checkAutomation({ ...closeDone, trigger: once, filter: none }, wo, all, 'save')).toEqual({ ok: false, problems: {
    'actions.0': M.noRecord, 'actions.1.values.0': M.noRecord, 'actions.1.values.1': M.noRecord } });
  expect(checkAutomation({ ...sound, actions: [{ ...sound.actions[0], to: [{ kind: 'field', fieldId: 'email' }] }] }, wo, all, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.to.0': M.noRecord } });
});

test('a stored automation is judged again as it runs: a choice since removed still runs, a field since gone does not', () => {
  const waiting = { ...closeDone, filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'is', value: 'Waiting' }] } };
  expect(checkAutomation(waiting, wo, all, 'save')).toEqual({ ok: false, problems: { 'filter.0': FILTER_MESSAGES.choiceGone } });
  expect(checkAutomation(waiting, wo, all, 'run').ok).toBe(true);
  const without = { ...wo, fields: wo.fields.filter((f) => f.id !== 'closed') };
  expect(checkAutomation(closeDone, without, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.valueField } });
  // A formula that now gives text can no longer be added to a number.
  const textNet = { ...loads, fields: loads.fields.map((f) => (f.id === 'net' ? field('lo', 'net', 'Net', 'text', null, 4) : f)) };
  expect(checkAutomation(addNet, textNet, new Map([...all, [textNet.id, textNet]]), 'run')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.step } });
});

test('what an automation uses, the fields an action can set, and its parts in words', () => {
  const stored = checkAutomation({ ...overdue, trigger: { kind: 'date', fieldId: 'opened', days: -2, at: '06:00' },
    actions: [{ ...overdue.actions[0], to: [{ kind: 'field', fieldId: 'email' }] }, ...closeDone.actions] }, wo, all, 'save');
  if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
  const uses = automationUses(stored.automation, wo, all);
  expect([[...uses.fields].sort(), [...uses.tables].sort()]).toEqual([
    ['closed', 'email', 'hcost', 'hm', 'machine', 'notes', 'opened', 'status', 'total'].sort(), ['sh', 'wo']]);
  const net = checkAutomation(addNet, loads, all, 'save');
  const netUses = net.ok ? automationUses(net.automation, loads, all) : null;
  expect([[...netUses!.fields].sort(), [...netUses!.tables].sort()]).toEqual([['inv', 'net', 'unit'], ['fu', 'lo']]);
  expect(settableFields(wo).map((f) => f.name)).toEqual(['Hours', 'Rate', 'Parts cost', 'Notes', 'Opened', 'Paid', 'Status', 'Equipment', 'Closed on', 'Foreman email']);
  expect(['name', 'trigger', 'trigger.at', 'filter', 'filter.1', 'actions', 'actions.0', 'actions.0.to', 'actions.0.to.2', 'actions.0.subject', 'actions.0.body',
    'actions.1.tableId', 'actions.1.linkFieldId', 'actions.1.values', 'actions.1.values.2', 'version'].map(automationPlace)).toEqual([
    'Automation name', 'Trigger', 'Trigger', 'Conditions', 'Condition 2', 'Actions', 'Action 1', 'Action 1, To', 'Action 1, To', 'Action 1, Subject', 'Action 1, Message',
    'Action 2, Table', 'Action 2, Record', 'Action 2, Fields', 'Action 2, field 3', 'version']);
  const at = '06:00';
  expect([{ kind: 'added' }, { kind: 'changed', fieldIds: [] }, { kind: 'changed', fieldIds: ['status', 'opened'] }, { kind: 'changed', fieldIds: ['gone'] }, { kind: 'reaches' },
    { kind: 'date', fieldId: 'opened', days: 0, at }, { kind: 'date', fieldId: 'opened', days: -2, at }, { kind: 'date', fieldId: 'opened', days: -1, at },
    { kind: 'date', fieldId: 'opened', days: 3, at }, { kind: 'schedule', repeat: { every: 'day' }, at, each: true },
    { kind: 'schedule', repeat: { every: 'week', days: [1, 4] }, at, each: true }, { kind: 'schedule', repeat: { every: 'month', day: 31 }, at, each: false },
  ].map((trigger) => triggerText(trigger as Parameters<typeof triggerText>[0], wo))).toEqual([
    'When a record is added', 'When a record is changed', 'When Status or Opened is changed', 'When A field no longer in this table is changed',
    'When a record comes to meet the conditions', 'On Opened, at 06:00', '2 days before Opened, at 06:00', '1 day before Opened, at 06:00', '3 days after Opened, at 06:00',
    'Every day at 06:00', 'On Monday and Thursday at 06:00', 'On day 31 of each month at 06:00']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- automation-check`
Expected: FAIL, `checkAutomation` is not exported by `../src/automations.js`.

- [ ] **Step 3: Write `checkAutomation`, `shownAutomation`, `automationUses`, `settableFields`, `automationPlace` and `triggerText`**

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS. From here the W lane starts.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: one check of an automation for the server and the designer, what it uses, and its parts in words"
```

---

### Task 3: The automations table, service and routes; fields and tables an automation uses cannot be deleted

**Lane:** S

**Files:**
- Create: `server/migrations/013_automations.sql`, `server/src/automations/service.ts`, `server/src/automations/uses.ts`, `server/src/automations/routes.ts`, `server/test/farm.ts`, `server/test/automations.test.ts`, `server/test/automations.routes.test.ts`, `server/test/automation-deletes.test.ts`
- Modify: `server/src/access/context.ts` (`automationContext`), `server/src/app.ts` (`registerAutomationRoutes`, after `registerReportRoutes`), `server/src/schema/service.ts` (the lock-order comment; `deleteField` and `deleteTable`, one line each)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'automation_clock', 'automation_effects', 'automation_mail', 'automation_runs', 'automations'` between `'apps'` and `'email_tokens'`, because the migration adds those tables
- Test: the three new test files

**Interfaces:**
- Consumes: Tasks 1 and 2; `requireDesign`, `designTransaction`, `lockTables`, `listTables` (`server/src/schema/service.ts`); `plainly`, `PlainWords`, `recordNames` (`server/src/forms/service.ts`); `checkValue` (`server/src/records/validate.ts`); `checkName`, `isUuid`, `notFound`, `isUniqueViolation` (`server/src/lib/common.ts`); `getTables` (`server/src/schema/load.ts`); `resolveAppContext`, `resolveTableContext`; `accountTimeZone`.
- Produces:

```sql
-- server/migrations/013_automations.sql
create table core.automations (
  id uuid primary key,
  app_id uuid not null references core.apps on delete cascade,
  table_id uuid not null references core.tables on delete cascade,     -- the table whose records set it off
  name text not null,
  enabled boolean not null default true,
  off_reason text check (off_reason in ('failures')),                  -- why it is off, when no person turned it off
  failed_in_a_row integer not null default 0,
  trigger_kind text not null check (trigger_kind in ('added', 'changed', 'reaches', 'date', 'schedule')),
  definition jsonb not null,                   -- trigger, filter and actions as checkAutomation stored them
  uses_tables uuid[] not null,                 -- every table it reads or writes, its own included: what a save locks
  uses_fields uuid[] not null,                 -- every field it names: what stops a field's delete
  version integer not null default 1,
  position integer not null,
  created_by uuid references core.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
create unique index on core.automations (app_id, lower(name));
create index on core.automations (app_id, position);                  -- an app's automations in their order
create index on core.automations (table_id) where enabled;            -- the automations a record write may set off
create index on core.automations (trigger_kind) where enabled;        -- the automations a tick looks at
create index on core.automations (created_by);
create table core.automation_runs (
  id bigint generated always as identity primary key,
  automation_id uuid not null references core.automations on delete cascade,
  app_id uuid not null,                        -- the automation's app, so a page of the log reads one index
  record_id bigint,                            -- the record it runs for; null for a run with none
  event text not null check (event in ('added', 'changed', 'reaches', 'date', 'schedule')),
  due_key text,                                -- for a date or schedule run: the day it fell due, so each due run is queued once
  depth smallint not null default 1,           -- 1 for a person's write or a tick; one more for each run whose write set it off
  cause_run_id bigint,                         -- the run whose write, or whose finding of records, queued this one
  status text not null check (status in ('queued', 'running', 'done', 'failed', 'stopped')),
  judged boolean not null default true,        -- false: queued without its conditions judged, since its definition did not fit
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  claimed_at timestamptz,
  note text,
  outcomes jsonb not null default '[]',
  created_at timestamptz not null default now(),
  finished_at timestamptz);
create unique index on core.automation_runs (automation_id, coalesce(record_id, 0), due_key) where due_key is not null;
create index on core.automation_runs (id) where status in ('queued', 'running');   -- the worker's next run
create index on core.automation_runs (app_id, id desc);                            -- a page of an app's log
create index on core.automation_runs (automation_id, id desc);                     -- one automation's runs, and its delete
create index on core.automation_runs (finished_at);                                -- the log's sweep
create table core.automation_effects (
  run_id bigint not null references core.automation_runs on delete cascade,
  action_id text not null,
  part smallint not null default 0,            -- 0 for a write; an email's recipients by their place
  table_id uuid, record_id bigint,             -- the record a write added or changed
  primary key (run_id, action_id, part));
create table core.automation_mail (
  account_id uuid not null references core.accounts on delete cascade,
  day date not null, sent integer not null,
  primary key (account_id, day));
create table core.automation_clock (only_row boolean primary key default true check (only_row), ticked_at timestamptz);
insert into core.automation_clock default values;
```

Tasks 8 to 16 use the last four tables; they are made here so the stage has one migration. The file is numbered after stage 5's migration, which its plan names `012_roles.sql` (see "Decisions made while planning").

```ts
// server/src/access/context.ts
/**
 * The context an automation reads and writes under: the app's own, past every role's limits. `userId` is the automation's
 * id, which a record it adds or changes carries as who did it.
 */
export function automationContext(accountId: string, appId: string, automationId: string): AccessContext;   // role 'owner'

// server/src/automations/service.ts
export function plainlyAutomations<T>(log: StoreLog, mode: 'read' | 'write', run: () => Promise<T>): Promise<T>;
export async function appIdOfAutomation(pool: Pool, automationId: string, log?: StoreLog): Promise<string | null>;
export async function listAutomations(pool: Pool, ctx: AccessContext, log?: StoreLog): Promise<AutomationSummary[]>;
export async function readAutomation(pool: Pool, store: RecordStore, ctx: AccessContext, automationId: string): Promise<{ automation: AutomationDef; table: TableDef }>;
export async function createAutomation(pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown): Promise<AutomationDef>;
export async function updateAutomation(pool: Pool, store: RecordStore, ctx: AccessContext, automationId: string, raw: unknown): Promise<AutomationDef>;
export async function deleteAutomation(pool: Pool, ctx: AccessContext, automationId: string, log?: StoreLog): Promise<void>;
export async function reorderAutomations(pool: Pool, ctx: AccessContext, raw: unknown, log?: StoreLog): Promise<AutomationSummary[]>;

// server/src/automations/uses.ts — kept apart from the service, which needs the schema service, as server/src/reports/fields.ts is.
/** Inside a field delete's transaction, once the field's table row and the field's row are held: refuses the delete, naming the automations of the app that name the field, in the app's order. */
export async function automationsBlockingField(client: PoolClient, appId: string, fieldId: string): Promise<void>;
/** Inside a table delete's transaction, once the table's row is held: refuses the delete, naming the automations that are tied to the table or write to it, in their app's order. */
export async function automationsBlockingTable(client: PoolClient, tableId: string): Promise<void>;
```

- Every service call starts with `requireDesign(ctx, null)` and confines the automation or table to `ctx.appId` before anything else (`where a.id = $1 and a.app_id = $2`; a table by `select … from core.tables where id = $1 and app_id = $2`), so another app's or account's id answers as a missing one. The words of `plainly` for automations: the log source `automations`, and a value the database cannot read answered as the field message `name: Automation name contains a character that can't be used`. `NameKind` in `server/src/lib/common.ts` gains `'Automation'`.
- **The one save check** (`checked`, private): the name (`checkName(raw.name, 'Automation')` under `name`); `enabled` a boolean, true when absent (`enabled: AUTOMATION_MESSAGES.enabled`); `checkAutomation(raw, table, tables, 'save')` with `tables` every table of the app (`listTables`); then, once the body fits and the names of the records it names were read, each fixed value through `checkValue(field, value)` (a link's as its id), its message under the setting's place, and each fixed link and each link condition whose record was not found: `That record no longer exists` (`FILTER_MESSAGES.recordGone`) under its place. The records are looked up before the transaction through `recordNames(pool, store, ctx, wanted)`, one read for each target table, as the report service does; the same check runs again inside the transaction against the tables as they are then.
- **Create.** Before the transaction: the check. In one `designTransaction`: `select 1 from core.apps where id = $1 for no key update` (no row is `not_found`); `lockTables(client, ctx.appId, [...uses.tables])`, and a used table not found is the check's own `addTable` or `linkField` problem at its place, or `not_found` for the automation's table; the check again; `select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.automations where app_id = $1`, and 50 already is `invalid` `AUTOMATION_MESSAGES.tooMany`; each action whose id is `''` gets `randomUUID()`; the insert with `uses_tables` and `uses_fields` from `automationUses`, `created_by` the caller. A name another automation of the app has: `conflict` `automationNameTaken(name)`. The answer is built from what was written, the templates printed (`shownAutomation`) and each fixed link and link condition named.
- **Update.** The version sent is compared with the stored one before any lock (a stale save is told so before anything about its body), then, under the tables' rows, `select version from core.automations where id = $1 and app_id = $2 for no key update` is the real guard. The row is written with `version = version + 1, updated_at = now()`; with `enabled` true it also gets `failed_in_a_row = 0, off_reason = null`, and with `enabled` false `off_reason = null`. The automation's table never changes. Neither the worker's count of failed runs nor its turning an automation off raises `version`.
- **Delete.** `select 1 … for update` on the automation's row, then the delete; its runs and their effect rows go through the foreign keys.
- **Reorder.** The app's row `for no key update`, then every automation row of the app in id order `for no key update`; `ids` must name each once (`ids: AUTOMATION_MESSAGES.order`); one update, as `reorderReports` does.
- **Read.** `listAutomations`: one statement joined to `core.tables` for the table's name, ordered by `position`, then `id`. `readAutomation` answers the stored definition even when it no longer fits its table (the designer opens it to fix it).
- **Deletes.** In `deleteField` (`server/src/schema/service.ts`), after the line `await reportsWithoutField(client, current.table_id, current.id);` (and after the check of roles stage 5 puts there), comes `await automationsBlockingField(client, ctx.appId, current.id);`: `select name from core.automations where app_id = $1 and $2::uuid = any(uses_fields) order by position, id`, and any row is `conflict` `automationsUseField(names)`. In `deleteTable`, after the `dependentsOfTable` check, comes `await automationsBlockingTable(client, id);`: `select name from core.automations where $1::uuid = any(uses_tables) order by position, id`, and any row is `conflict` `automationsUseTable(names)`. Neither takes a lock of its own: a save that would make an automation name the field or the table holds that table's `core.tables` row first, which the delete holds. Deleting an app takes its automations through `core.tables`' foreign key, as before.
- The lock-order comment at the top of `server/src/schema/service.ts` gains, after `then core.app_home_reports rows.`: `Then core.automations rows in id order, then core.automation_runs rows, then core.automation_effects rows. A save of an automation takes the app's row (a create and a reorder), the core.tables row of every table it reads or writes in id order, then its own row; a field or table delete only reads automations, under the table rows it already holds. A record write takes its record's row, then (for key share) the rows of the automations it sets off, then the effect row of the run that made it; it takes no table, field, form or report row after those.`
- **Routes** (`registerAutomationRoutes(app, deps: { pool })`), all behind `app.requireUser`, each resolving its context as its path names it: `resolveAppContext` for `/api/apps/:appId/…`, `resolveTableContext` for `/api/tables/:tableId/automations`, and `appIdOfAutomation` then `resolveAppContext` for `/api/automations/:automationId` (no app is `not_found`). `GET /api/automations/:automationId` answers `{ automation, table, timeZone: await accountTimeZone(pool, ctx.accountId) }`. The store the routes read record names with is `new RecordStore(pool, authorize, { log: app.log })`, as the report routes' is.

- [ ] **Step 1: Write the fixture and the failing tests**

```ts
// server/test/farm.ts
// Farm Units and Loads, Equipment, Work Orders and Service History for the automation tests: the farm manager's and the shop foreman's examples.
import type { AutomationDef, AutomationInput, Me, RecordDto, TableDef } from '@shortline/shared';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { createAutomation } from '../src/automations/service.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness, HarnessOptions } from './harness.js';

/** The clock of these tests: 14:00 UTC on 10 December 2026, which is 06:00 that day in Los Angeles, the farm's time zone. */
export const NOW = new Date('2026-12-10T14:00:00Z');
export const none = { match: 'all' as const, conditions: [] };

export interface Farm {
  h: Harness; me: Me; ctx: AccessContext; store: RecordStore; cookie: string; appId: string;
  units: TableDef; loads: TableDef; equipment: TableDef; orders: TableDef; history: TableDef;
  f: { unitName: string; inventory: string; ticket: string; unit: string; gross: string; tare: string; net: string; machineName: string;
       title: string; machine: string; status: string; due: string; closedOn: string; hours: string; total: string; foreman: string;
       hMachine: string; hCost: string; hDay: string };
  r: { north: RecordDto; south: RecordDto; jd: RecordDto };
  /** Saves an automation of a table (named `name`, on, with no conditions unless given) and answers it. */
  automate(table: TableDef, name: string, parts: Pick<AutomationInput, 'trigger' | 'actions'> & Partial<AutomationInput>): Promise<AutomationDef>;
  reload(): Promise<void>;
}

export async function buildFarm(make: (opts?: HarnessOptions) => Promise<Harness>, opts: HarnessOptions = {}): Promise<Farm> {
  const h = await make(opts);
  const owner = await h.signUpVerified();
  await h.pool.query(`update core.accounts set time_zone = 'America/Los_Angeles' where id = $1`, [owner.accountId]);
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const appId = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Farm' } })).json().id as string;
  const ctx = await resolveAppContext(h.pool, me, appId);
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const [fu, lo, eq, wo, sh] = [await createTable(h.pool, ctx, 'Farm Units'), await createTable(h.pool, ctx, 'Loads'), await createTable(h.pool, ctx, 'Equipment'),
    await createTable(h.pool, ctx, 'Work Orders'), await createTable(h.pool, ctx, 'Service History')];
  const f = {
    unitName: await add(fu.id, { name: 'Name', type: 'text' }), inventory: await add(fu.id, { name: 'Inventory', type: 'number' }),
    ticket: await add(lo.id, { name: 'Ticket', type: 'text' }), unit: await add(lo.id, { name: 'Farm unit', type: 'link', config: { targetTableId: fu.id } }),
    gross: await add(lo.id, { name: 'Gross', type: 'number' }), tare: await add(lo.id, { name: 'Tare', type: 'number' }),
    net: await add(lo.id, { name: 'Net', type: 'formula', config: { expression: '[Gross] - [Tare]' } }),
    machineName: await add(eq.id, { name: 'Name', type: 'text' }),
    title: await add(wo.id, { name: 'Title', type: 'text' }), machine: await add(wo.id, { name: 'Machine', type: 'link', config: { targetTableId: eq.id } }),
    status: await add(wo.id, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] }), due: await add(wo.id, { name: 'Due', type: 'date' }),
    closedOn: await add(wo.id, { name: 'Closed on', type: 'date' }), hours: await add(wo.id, { name: 'Hours', type: 'number' }),
    total: await add(wo.id, { name: 'Total', type: 'formula', config: { expression: '[Hours] * 95' } }), foreman: await add(wo.id, { name: 'Foreman email', type: 'text' }),
    hMachine: await add(sh.id, { name: 'Machine', type: 'link', required: true, config: { targetTableId: eq.id } }),
    hCost: await add(sh.id, { name: 'Cost', type: 'number' }), hDay: await add(sh.id, { name: 'Day', type: 'date' }),
  };
  const store = new RecordStore(h.pool, authorize, { now: () => NOW });
  const read = async (id: string) => (await getTable(h.pool, id))!;
  const farm: Farm = {
    h, me, ctx, store, cookie: owner.cookie, appId, f,
    units: await read(fu.id), loads: await read(lo.id), equipment: await read(eq.id), orders: await read(wo.id), history: await read(sh.id),
    r: { north: undefined as never, south: undefined as never, jd: undefined as never },
    automate: (table, name, parts) => createAutomation(h.pool, store, ctx, table.id, { name, enabled: true, filter: none, ...parts }),
    async reload() {
      Object.assign(farm, { units: await read(fu.id), loads: await read(lo.id), equipment: await read(eq.id), orders: await read(wo.id), history: await read(sh.id) });
    },
  };
  farm.r = {
    north: await store.create(ctx, farm.units, { [f.unitName]: 'North 40', [f.inventory]: '1000' }),
    south: await store.create(ctx, farm.units, { [f.unitName]: 'South 80' }),
    jd: await store.create(ctx, farm.equipment, { [f.machineName]: 'JD 8245R' }),
  };
  return farm;
}

/** The farm manager's rule: a load added increases its farm unit's inventory by its net. */
export const addNet = (m: Farm): Pick<AutomationInput, 'trigger' | 'actions'> => ({ trigger: { kind: 'added' },
  actions: [{ id: '', kind: 'update', linkFieldId: m.f.unit, values: [{ fieldId: m.f.inventory, source: { from: 'increase', fieldId: m.f.net } }] }] });
/** The foreman's: a work order that comes to be Done is closed today and written into Service History. */
export const closeDone = (m: Farm): Pick<AutomationInput, 'trigger' | 'actions' | 'filter'> => ({ trigger: { kind: 'reaches' },
  filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Done' }] },
  actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.closedOn, source: { from: 'today' } }] },
    { id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'field', fieldId: m.f.machine } }, { fieldId: m.f.hCost, source: { from: 'field', fieldId: m.f.total } }] }] });
/** And: each morning at 06:00, an email for each work order that is overdue and not done. */
export const overdue = (m: Farm, to = 'foreman@example.com'): Pick<AutomationInput, 'trigger' | 'actions' | 'filter'> => ({
  trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
  filter: { match: 'all', conditions: [{ fieldId: m.f.due, op: 'before', value: { period: 'today' } }, { fieldId: m.f.status, op: 'isNot', value: 'Done' }] },
  actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: to }], subject: 'Overdue: {Title}', body: 'Machine: {Machine}\nDue: {Due}' }] });
```

```ts
// server/test/automations.test.ts
import type { AutomationDef, AutomationInput } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { createAutomation, deleteAutomation, listAutomations, readAutomation, reorderAutomations, updateAutomation } from '../src/automations/service.js';
import { deleteApp } from '../src/apps/service.js';
import { createTable, updateField } from '../src/schema/service.js';
import { addNet, buildFarm, closeDone, none, overdue, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const CHANGED = 'Someone else saved this automation while you were changing it.';
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const input = (a: AutomationDef): AutomationInput => ({ name: a.name, enabled: a.enabled, trigger: a.trigger, filter: a.filter, actions: a.actions });
const row = async (m: Farm, id: string) => (await m.h.pool.query('select * from core.automations where id = $1', [id])).rows[0];

test('an automation is made last in its app, read back as it was written, changed from its version, reordered and deleted', async () => {
  const m = await buildFarm(makeHarness);
  const net = await m.automate(m.loads, 'Add net to inventory', addNet(m));
  expect(net).toMatchObject({ appId: m.appId, tableId: m.loads.id, version: 1, name: 'Add net to inventory', enabled: true, offReason: null, trigger: { kind: 'added' }, filter: none });
  // Each action was given an id of its own, which every later save keeps.
  expect(net.actions[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
  const mail = await m.automate(m.orders, 'Overdue work orders', overdue(m));
  expect(mail.actions[0]).toMatchObject({ subject: 'Overdue: {Title}', body: 'Machine: {Machine}\nDue: {Due}' });
  // Stored by field id: the definition holds no field name, and a renamed field is read back by its new name.
  const stored = await row(m, mail.id);
  expect(stored.definition.actions[0].subject).toEqual([{ t: 'Overdue: ' }, { f: m.f.title }]);
  expect([stored.trigger_kind, stored.uses_tables, [...stored.uses_fields].sort()]).toEqual(['schedule', [m.orders.id], [m.f.title, m.f.machine, m.f.due, m.f.status].sort()]);
  await updateField(m.h.pool, m.ctx, m.f.title, { name: 'Job' });
  expect((await readAutomation(m.h.pool, m.store, m.ctx, mail.id)).automation.actions[0]).toMatchObject({ subject: 'Overdue: {Job}' });

  expect((await listAutomations(m.h.pool, m.ctx)).map((a) => [a.name, a.tableName, a.trigger, a.enabled, a.offReason, a.failedInARow])).toEqual([
    ['Add net to inventory', 'Loads', 'added', true, null, 0], ['Overdue work orders', 'Work Orders', 'schedule', true, null, 0]]);
  const off = await updateAutomation(m.h.pool, m.store, m.ctx, net.id, { ...input(net), name: 'Net to inventory', enabled: false, version: 1 });
  expect([off.version, off.name, off.enabled, off.actions[0]!.id]).toEqual([2, 'Net to inventory', false, net.actions[0]!.id]);
  await expect(updateAutomation(m.h.pool, m.store, m.ctx, net.id, { ...input(net), version: 1 })).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  for (const version of [undefined, 0, 1.5, '2', null]) await refused(updateAutomation(m.h.pool, m.store, m.ctx, net.id, { ...input(net), version }), { version: CHANGED });
  expect((await reorderAutomations(m.h.pool, m.ctx, { ids: [mail.id, net.id] })).map((a) => a.name)).toEqual(['Overdue work orders', 'Net to inventory']);
  for (const ids of [[net.id], [net.id, net.id], [net.id, mail.id, m.loads.id], 'x', undefined]) {
    await refused(reorderAutomations(m.h.pool, m.ctx, { ids }), { ids: "Give every one of this app's automations, each once" });
  }
  await deleteAutomation(m.h.pool, m.ctx, net.id);
  await expect(readAutomation(m.h.pool, m.store, m.ctx, net.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await listAutomations(m.h.pool, m.ctx)).map((a) => a.name)).toEqual(['Overdue work orders']);
});

test('saving an automation on again starts its count of failed runs afresh; turning it off by hand forgets why it was off', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await m.h.pool.query(`update core.automations set enabled = false, off_reason = 'failures', failed_in_a_row = 20 where id = $1`, [a.id]);
  const read = (await readAutomation(m.h.pool, m.store, m.ctx, a.id)).automation;
  // Turned off by its failures, its version is as it was: a designer open on it saves over nothing.
  expect([read.enabled, read.offReason, read.version]).toEqual([false, 'failures', 1]);
  expect((await listAutomations(m.h.pool, m.ctx))[0]).toMatchObject({ enabled: false, offReason: 'failures', failedInARow: 20 });
  const on = await updateAutomation(m.h.pool, m.store, m.ctx, a.id, { ...input(read), enabled: true, version: 1 });
  expect([on.enabled, on.offReason, (await row(m, a.id)).failed_in_a_row]).toEqual([true, null, 0]);
});

test('a body that does not fit is refused by place and writes nothing; names are unique in an app ignoring case; an app holds 50', async () => {
  const m = await buildFarm(makeHarness);
  const net = await m.automate(m.loads, 'Add net', addNet(m));
  await expect(m.automate(m.orders, 'ADD NET', closeDone(m))).rejects.toMatchObject({ code: 'conflict', message: 'An automation named "ADD NET" already exists' });
  await refused(m.automate(m.loads, ' ', addNet(m)), { name: "Automation name can't be blank" });
  await refused(createAutomation(m.h.pool, m.store, m.ctx, m.loads.id, { name: 'X', enabled: 'yes', filter: none, ...addNet(m) }), { enabled: 'Choose on or off' });
  await refused(m.automate(m.loads, 'X', { ...addNet(m), trigger: { kind: 'reaches' } }), { filter: 'Add at least one condition: the automation runs when a record comes to meet them' });
  // A typed value is judged as the record store judges a person's, and a typed link must name a record that exists.
  const set = (fieldId: string, value: unknown) => ({ trigger: { kind: 'added' as const },
    actions: [{ id: '', kind: 'update' as const, linkFieldId: null, values: [{ fieldId, source: { from: 'fixed' as const, value: value as string } }] }] });
  await refused(m.automate(m.orders, 'X', set(m.f.machine, { id: '999999' })), { 'actions.0.values.0': 'That record no longer exists' });
  await refused(m.automate(m.orders, 'X', { trigger: { kind: 'added' }, actions: set(m.f.status, 'Open').actions,
    filter: { match: 'all', conditions: [{ fieldId: m.f.machine, op: 'is', value: { id: '999999' } }] } }), { 'filter.0': 'That record no longer exists' });
  const named = await m.automate(m.orders, 'Set machine', set(m.f.machine, { id: m.r.jd.id }));
  expect(named.actions[0]).toMatchObject({ values: [{ fieldId: m.f.machine, source: { from: 'fixed', value: { id: m.r.jd.id, label: 'JD 8245R' } } }] });
  // Another app's table, and another account's, are not tables of this app.
  const otherApp = (await m.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: m.cookie }, payload: { name: 'Other' } })).json().id as string;
  const otherCtx = await resolveAppContext(m.h.pool, m.me, otherApp);
  const jobs = await createTable(m.h.pool, otherCtx, 'Jobs');
  await refused(m.automate(m.orders, 'X', { trigger: { kind: 'added' }, actions: [{ id: '', kind: 'add', tableId: jobs.id, values: [] }] }), { 'actions.0.tableId': 'Choose a table of this app' });
  await expect(createAutomation(m.h.pool, m.store, m.ctx, jobs.id, { name: 'X', enabled: true, filter: none, ...addNet(m) })).rejects.toMatchObject({ code: 'not_found' });
  await expect(readAutomation(m.h.pool, m.store, otherCtx, net.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await m.h.pool.query('select name from core.automations order by position')).rows.map((r) => r.name)).toEqual(['Add net', 'Set machine']);
  // The 51st is refused; two creates racing for the 50th place: one gets it.
  for (let n = 3; n <= 49; n++) await m.automate(m.loads, `Rule ${n}`, addNet(m));
  const racing = await Promise.allSettled([m.automate(m.loads, 'Fifty A', addNet(m)), m.automate(m.loads, 'Fifty B', addNet(m))]);
  expect(racing.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(racing.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'invalid', message: 'An app can have up to 50 automations' } });
  await deleteApp(m.h.pool, m.appId);
  expect((await m.h.pool.query('select 1 from core.automations where app_id = $1', [m.appId])).rowCount).toBe(0);
});
```

```ts
// server/test/automation-deletes.test.ts
import type { AutomationInput } from '@shortline/shared';
import { deleteAutomation } from '../src/automations/service.js';
import { addField, deleteField, deleteTable } from '../src/schema/service.js';
import { addNet, buildFarm, closeDone, overdue } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a field an automation names in any of its parts cannot be deleted, and the refusal names the automations in the app\'s order', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.automate(m.orders, 'Close finished', closeDone(m));
  const toForeman: AutomationInput['actions'] = [{ id: '', kind: 'email', to: [{ kind: 'field', fieldId: m.f.foreman }], subject: 'Overdue: {Title}', body: 'Machine: {Machine}\nDue: {Due}' }];
  await m.automate(m.orders, 'Overdue', { ...overdue(m), actions: toForeman });
  await m.automate(m.orders, 'Due soon', { ...overdue(m), trigger: { kind: 'date', fieldId: m.f.due, days: -2, at: '06:00' } });
  await m.automate(m.orders, 'Due watched', { trigger: { kind: 'changed', fieldIds: [m.f.due] }, actions: closeDone(m).actions.slice(0, 1) });
  // (Hours, Gross and Tare are left out: a formula uses each, and that refusal comes first, as before.)
  const blocked: [string, string][] = [
    [m.f.unit, 'Add net'],                                       // the link an action follows
    [m.f.inventory, 'Add net'],                                  // a field of another table an action sets
    [m.f.net, 'Add net'],                                        // the field an amount comes from
    [m.f.status, 'Close finished, Overdue, Due soon'],           // a condition's field
    [m.f.closedOn, 'Close finished, Due watched'],               // a field an action sets
    [m.f.hMachine, 'Close finished'], [m.f.total, 'Close finished'],   // a copy's target in another table, and a copy's source
    [m.f.machine, 'Close finished, Overdue, Due soon'],          // a copy's source and a placeholder
    [m.f.title, 'Overdue, Due soon'], [m.f.foreman, 'Overdue'],  // a placeholder; the field an address is held in
    [m.f.due, 'Overdue, Due soon, Due watched'],                 // a date trigger's field, and a field a change is watched on
  ];
  for (const [fieldId, names] of blocked) {
    await expect(deleteField(m.h.pool, m.ctx, fieldId), names).rejects.toMatchObject({ code: 'conflict', message: `Automations depend on this field: ${names}` });
  }
  // A field no automation names goes as before.
  await deleteField(m.h.pool, m.ctx, m.f.ticket);
  // A table an automation is tied to, or adds records to, stays; without the automations it goes.
  await expect(deleteTable(m.h.pool, m.ctx, m.history.id)).rejects.toMatchObject({ code: 'conflict', message: 'Automations depend on this table: Close finished' });
  await expect(deleteTable(m.h.pool, m.ctx, m.orders.id)).rejects.toMatchObject({ code: 'conflict',
    message: 'Automations depend on this table: Close finished, Overdue, Due soon, Due watched' });
  for (const { id } of (await m.h.pool.query('select id from core.automations where table_id = $1', [m.orders.id])).rows) await deleteAutomation(m.h.pool, m.ctx, id);
  await deleteTable(m.h.pool, m.ctx, m.history.id);
  await deleteTable(m.h.pool, m.ctx, m.orders.id);
});

test('a save that names a field racing that field\'s delete, 20 times: never an automation naming a field that is gone', async () => {
  const m = await buildFarm(makeHarness);
  for (let round = 0; round < 20; round++) {
    const extra = (await addField(m.h.pool, m.ctx, m.loads.id, { name: `Extra ${round}`, type: 'number' })).id;
    const body = { trigger: { kind: 'changed' as const, fieldIds: [extra] }, actions: addNet(m).actions };
    const [saved, deleted] = await Promise.allSettled([m.automate(m.loads, `Watch ${round}`, body), deleteField(m.h.pool, m.ctx, extra)]);
    const naming = (await m.h.pool.query('select 1 from core.automations where $1::uuid = any(uses_fields)', [extra])).rowCount;
    const exists = (await m.h.pool.query('select 1 from core.fields where id = $1', [extra])).rowCount;
    if (saved.status === 'fulfilled') {
      // The save landed first: the delete was refused, naming it.
      expect([deleted.status, (deleted as PromiseRejectedResult).reason.message, exists, naming]).toEqual(['rejected', `Automations depend on this field: Watch ${round}`, 1, 1]);
    } else {
      expect([deleted.status, saved.reason.code, saved.reason.fields, exists, naming]).toEqual(['fulfilled', 'invalid',
        { 'trigger.fieldIds': 'Choose fields of this table that a person fills in, each once' }, 0, 0]);
    }
  }
});
```

```ts
// server/test/automations.routes.test.ts
import type { AutomationDef, AutomationSummary, AutomationView } from '@shortline/shared';
import { addNet, buildFarm, none } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('automations over HTTP: made on a table, listed for the app, read with the table and time zone, changed, reordered, deleted', async () => {
  const m = await buildFarm(makeHarness);
  const as = (cookie?: string) => (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    m.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const call = as(m.cookie);
  const body = { name: 'Add net to inventory', enabled: true, filter: none, ...addNet(m) };
  const made = await call('POST', `/api/tables/${m.loads.id}/automations`, body);
  expect(made.statusCode).toBe(201);
  const a = made.json() as AutomationDef;
  const list = `/api/apps/${m.appId}/automations`;
  expect((await call('GET', list)).json()).toEqual([{ id: a.id, tableId: m.loads.id, tableName: 'Loads', name: 'Add net to inventory', trigger: 'added',
    enabled: true, offReason: null, failedInARow: 0 } satisfies AutomationSummary]);
  const view = (await call('GET', `/api/automations/${a.id}`)).json() as AutomationView;
  expect([view.automation, view.table.id, view.timeZone]).toEqual([a, m.loads.id, 'America/Los_Angeles']);
  const changed = await call('PATCH', `/api/automations/${a.id}`, { ...body, actions: a.actions, enabled: false, version: 1 });
  expect([changed.statusCode, changed.json().version, changed.json().enabled]).toEqual([200, 2, false]);
  const stale = await call('PATCH', `/api/automations/${a.id}`, { ...body, version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else saved this automation while you were changing it.' } }]);
  const empty = await call('POST', `/api/tables/${m.loads.id}/automations`);
  expect([empty.statusCode, empty.json().error.fields]).toEqual([422, { name: "Automation name can't be blank", trigger: 'Choose what sets the automation off', actions: 'Add at least one action' }]);
  expect((await call('PUT', `${list}/order`, { ids: [a.id] })).json().map((x: AutomationSummary) => x.id)).toEqual([a.id]);

  // Another account and an unknown id get the same 404; a member who is not an admin of the app is refused; no session is 401.
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await m.h.signUpVerified()).cookie);
  const member = as((await m.h.invitedMember(m.cookie, 'member@example.com')).cookie);
  const routes = [['GET', list], ['POST', `/api/tables/${m.loads.id}/automations`, body], ['GET', `/api/automations/${a.id}`],
    ['PATCH', `/api/automations/${a.id}`, { ...body, version: 2 }], ['PUT', `${list}/order`, { ids: [a.id] }], ['DELETE', `/api/automations/${a.id}`]] as const;
  for (const [method, url, payload] of routes) {
    const other = await stranger(method, url, payload);
    expect([method, url, other.statusCode, other.json()]).toEqual([method, url, 404, notFound]);
    const forbidden = await member(method, url, payload);
    expect([method, url, forbidden.statusCode, forbidden.json().error]).toEqual([method, url, 403, { code: 'forbidden', message: "You don't have access to this app" }]);
    expect([method, url, (await as()(method, url, payload)).statusCode]).toEqual([method, url, 401]);
  }
  for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    for (const [method, url] of [['GET', `/api/automations/${id}`], ['DELETE', `/api/automations/${id}`], ['GET', `/api/apps/${id}/automations`]] as const) {
      const unknown = await call(method, url);
      expect([method, url, unknown.statusCode, unknown.json()]).toEqual([method, url, 404, notFound]);
    }
  }
  // The field and table deletes that an automation stops answer over HTTP as every refused delete does.
  const field = await call('DELETE', `/api/fields/${m.f.net}`);
  expect([field.statusCode, field.json()]).toEqual([409, { error: { code: 'conflict', message: 'Automations depend on this field: Add net to inventory' } }]);
  expect((await call('DELETE', `/api/automations/${a.id}`)).statusCode).toBe(204);
  expect((await call('GET', `/api/automations/${a.id}`)).statusCode).toBe(404);
  expect((await call('DELETE', `/api/fields/${m.f.net}`)).statusCode).toBe(204);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automations automation-deletes`
Expected: FAIL, cannot find module `../src/automations/service.js`.

- [ ] **Step 3: Write the migration, `automationContext`, the service, `uses.ts` and the routes; add the two lines to `deleteField` and `deleteTable`; extend the lock-order comment; change `migrate.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: automations are saved for a table under a version, in an order, up to 50 an app; a field or table one uses cannot be deleted"
```

---
### Task 4: The Automations section of the app page

**Lane:** W

**Files:**
- Create: `web/src/automations/api.ts`, `web/src/automations/fixtures.ts`, `web/src/automations/AutomationsSection.tsx`, `web/src/automations/AutomationsSection.test.tsx`
- Modify: `web/src/apps/AppPage.tsx` (the section, after the tables and `New table`, before the danger zone), `web/src/styles.css`
- Test: `web/src/automations/AutomationsSection.test.tsx`, `web/src/apps/AppPage.test.tsx` (one test added; no existing expectation changes: an app page test that does not mock the automations list gets `not_found` for it, on which the section draws nothing)

**Interfaces:**
- Consumes: the types and routes of "Shared Types and API contract"; `RUN_MESSAGES` (`@shortline/shared/automations`); `api`, `ApiFailure` (`web/src/api/client.ts`); `ConfirmDialog` (`web/src/tables/Dialogs.tsx`); `MoveButtons` (`web/src/ui.tsx`); `failureMessage`, `notSaved` (`web/src/tables/saveFailure.ts`); `tablePath` (`web/src/tables/useRecords.ts`).
- Produces:

```ts
// web/src/automations/api.ts
export const automationsKey = (appId: string) => ['automations', appId] as const;
export const automationKey = (automationId: string) => ['automation', automationId] as const;
export type ResultFilter = '' | 'done' | 'failed' | 'stopped' | 'waiting';
export interface RunFilters { automation: string; result: ResultFilter }          // '' for all
export const runsKey = (appId: string, filters: RunFilters) => ['automation-runs', appId, filters.automation, filters.result] as const;
// Request paths: every id from an address is encoded, so it stays one path segment.
export const appAutomationsPath: (appId: string) => string;                        // /api/apps/<id>/automations
export const automationPath: (automationId: string) => string;                     // /api/automations/<id>
export const runsPath: (appId: string, filters: RunFilters, before?: string) => string;   // /api/apps/<id>/automation-runs?automation=&result=&before= (only those set)
// Addresses in the app.
export const newAutomationPage: (appId: string) => string;                         // /apps/<id>/automations/new
export const editAutomationPage: (automationId: string) => string;                 // /automations/<id>/edit
export const runLogPage: (appId: string, filters?: Partial<RunFilters>) => string; // /apps/<id>/automations/runs?automation=&result=
export const fetchAutomations: (appId: string) => Promise<AutomationSummary[]>;
export const fetchAutomation: (automationId: string) => Promise<AutomationView>;
export const createAutomation: (tableId: string, input: AutomationInput) => Promise<AutomationDef>;
export const updateAutomation: (automationId: string, input: AutomationInput & { version: number }) => Promise<AutomationDef>;
export const deleteAutomation: (automationId: string) => Promise<void>;
export const orderAutomations: (appId: string, ids: string[]) => Promise<AutomationSummary[]>;
export const fetchRuns: (appId: string, filters: RunFilters, before?: string) => Promise<RunPage>;
export const runAgain: (runId: string) => Promise<RunEntry>;
/** After an automation is saved, deleted or reordered: the app's list, every automation as read and every page of the run log are fetched again where shown. */
export function refreshAutomations(queryClient: QueryClient, appId: string): Promise<unknown>;

// web/src/automations/AutomationsSection.tsx
export const SAVED_AUTOMATION: { readonly savedAutomation: true };                 // the navigation state of arriving from the designer's Save
export function stateText(a: AutomationSummary): string;
export const automationDeleteQuestion: (name: string) => string;
export function AutomationsSection(props: { appId: string; arrived: boolean }): ReactNode;
```

- `web/src/automations/fixtures.ts` holds what the tests of Tasks 4 to 6, 12 and 13 share, built on `web/src/reports/fixtures.ts` and `web/src/forms/fixtures.ts`:

```ts
// web/src/automations/fixtures.ts
import type { AutomationDef, AutomationSummary, AutomationView, RunEntry, TableDef } from '@shortline/shared';
import { loads } from '../forms/fixtures';
import { equipment, farmUnits, workOrders } from '../reports/fixtures';
import { field } from '../tables/fixtures';

export const units: TableDef = { ...farmUnits, fields: [...farmUnits.fields, field('f_inv', 't10', 'Inventory', 'number', null, 1)] };
export const orders: TableDef = { ...workOrders, fields: [...workOrders.fields,
  field('f_closed', 't20', 'Closed on', 'date', null, 7), field('f_foreman', 't20', 'Foreman email', 'text', null, 8)] };
export const history: TableDef = { id: 't30', appId: 'app1', name: 'Service History', labelFieldId: null, fields: [
  { ...field('f_hmachine', 't30', 'Machine', 'link', { kind: 'link', targetTableId: 't21' }, 0), required: true },
  field('f_hcost', 't30', 'Cost', 'number', null, 1), field('f_hday', 't30', 'Day', 'date', null, 2)] };
/** As `GET /api/apps/app1/tables` answers: by name. */
export const farmTables: TableDef[] = [equipment, units, loads, history, orders];
const none = { match: 'all' as const, conditions: [] };

export const addNet: AutomationDef = { id: 'au1', appId: 'app1', tableId: 't12', version: 1, offReason: null, name: 'Add net to inventory', enabled: true,
  trigger: { kind: 'added' }, filter: none,
  actions: [{ id: 'ac1', kind: 'update', linkFieldId: 'f_unit', values: [{ fieldId: 'f_inv', source: { from: 'increase', fieldId: 'f_net' } }] }] };
export const closeDone: AutomationDef = { id: 'au2', appId: 'app1', tableId: 't20', version: 4, offReason: null, name: 'Close finished work orders', enabled: true,
  trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: 'f_status', op: 'is', value: 'Done' }] },
  actions: [{ id: 'ac1', kind: 'update', linkFieldId: null, values: [{ fieldId: 'f_closed', source: { from: 'today' } }] },
    { id: 'ac2', kind: 'add', tableId: 't30', values: [{ fieldId: 'f_hmachine', source: { from: 'field', fieldId: 'f_machine' } }, { fieldId: 'f_hcost', source: { from: 'field', fieldId: 'f_cost' } }] }] };
export const overdue: AutomationDef = { id: 'au3', appId: 'app1', tableId: 't20', version: 1, offReason: null, name: 'Overdue work orders', enabled: true,
  trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
  filter: { match: 'all', conditions: [{ fieldId: 'f_due', op: 'before', value: { period: 'today' } }, { fieldId: 'f_status', op: 'isNot', value: 'Done' }] },
  actions: [{ id: 'ac1', kind: 'email', to: [{ kind: 'address', address: 'foreman@example.com' }], subject: 'Overdue: {Title}', body: 'Machine: {Equipment}\nDue: {Due}' }] };
export const view = (automation: AutomationDef): AutomationView =>
  ({ automation, table: farmTables.find((t) => t.id === automation.tableId)!, timeZone: 'America/Los_Angeles' });
const summary = (a: AutomationDef, tableName: string, extra: Partial<AutomationSummary> = {}): AutomationSummary =>
  ({ id: a.id, tableId: a.tableId, tableName, name: a.name, trigger: a.trigger.kind, enabled: a.enabled, offReason: a.offReason, failedInARow: 0, ...extra });
export const summaries: AutomationSummary[] = [summary(addNet, 'Loads'), summary(closeDone, 'Work Orders', { failedInARow: 3 }),
  summary(overdue, 'Work Orders', { enabled: false, offReason: 'failures', failedInARow: 20 })];

export function run(id: string, a: AutomationDef, extra: Partial<RunEntry> = {}): RunEntry {
  return { id, automationId: a.id, automationName: a.name, tableId: a.tableId, record: { id: '7', label: 'T-1' }, event: a.trigger.kind, status: 'done',
    at: '2026-12-10T14:00:05Z', when: '2026-12-10 06:00', note: null, outcomes: [], canRunAgain: false, ...extra };
}
```

- **The section.** It reads `GET /api/apps/:appId/automations` under `automationsKey(appId)`. Until the list has come it draws nothing; when the list answers `forbidden` or `not_found` it draws nothing (a person who may not design the app has no section); any other failure draws the heading, the failure as a fresh alert and `Try again`, exactly as `ReportsSection` does (the list read before stays beneath, under `AUTOMATIONS_STALE`; while `Try again` is out its button is held and `Loading automations...` is said; when it works, focus goes to the heading).
- Drawn: `<section className="forms-section automations-section" aria-labelledby=…>`; `<h2 tabIndex={-1}>Automations</h2>`; a status line (`Loading automations...` or empty) and a second, hidden one for moves (`sr-only`); `No automations yet.` for an empty list; otherwise `<ol className="form-list">`, each `<li>` holding one `role="group"` named `<name>, place <n> of <count>` with: the name (`.form-name`), a line `<table name>. <stateText>` (`.hint`), `MoveButtons`, the link `Edit` (`aria-label="Edit <name>"`, to `editAutomationPage`), and the button `Delete` (`aria-label="Delete <name>"`, class `danger`); then the links `New automation` (to `newAutomationPage(appId)`) and `Run log` (to `runLogPage(appId)`), both `className="button"`. Every button and link of the section is at least `var(--tap)` tall (`styles.css`: `.automations-section .button, .automations-section button { min-height: var(--tap); }`).
- `stateText`: `RUN_MESSAGES.turnedOff` when `offReason` is `failures`; `Off` when not enabled; `On` when enabled with no failed run; `On. Its last run failed.` for one; `On. Its last <n> runs failed.` for more.
- **Move.** A press sends `PUT …/automations/order` with the ids in their new order; until it is answered every `MoveButtons` of the section is held and a press does nothing. On success the answer becomes the list (`setQueryData`), the hidden status line says `<name> moved to position <n> of <count>`, and focus is on the button pressed, or on its opposite when the pressed one is now unavailable at an end of the list. On failure the list is as it was and a fresh alert under the heading says `Not saved. <message>`.
- **Delete.** `ConfirmDialog` with `automationDeleteQuestion(name)`; `not_found` counts as deleted (someone else got there first); then `refreshAutomations`, the dialog closes and focus goes to the section's heading. A refusal stays in the dialog as its alert.
- **Arriving from a save.** With `arrived`, once the list is drawn the heading takes focus, once. `AppPage` passes `arrived={arrivedFromAutomation(location.state)}` and clears the state exactly as it does for `SAVED_HOME` (the effect that reads `savedArrival` is given a second marker, and does not move focus to the page's own heading for it).

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/automations/AutomationsSection.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AutomationSummary } from '@shortline/shared';
import { RUN_MESSAGES } from '@shortline/shared/automations';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { AutomationsSection, automationDeleteQuestion, stateText } from './AutomationsSection';
import { summaries } from './fixtures';

const LIST = 'GET /api/apps/app1/automations';
const ORDER = 'PUT /api/apps/app1/automations/order';
const base = { 'GET /api/me': { body: owner } };
const line = (name: string, place: string) => screen.getByRole('group', { name: `${name}, place ${place}` });
const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => JSON.parse(String(c[1]?.body)));
const busy = { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } };

test("an app's automations in order, each with its table and state, to edit or delete; New automation and Run log", async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const section = await screen.findByRole('region', { name: 'Automations' });
  expect(within(section).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
    'Add net to inventory, place 1 of 3', 'Close finished work orders, place 2 of 3', 'Overdue work orders, place 3 of 3']);
  expect(line('Add net to inventory', '1 of 3')).toHaveTextContent('Loads. On');
  expect(line('Close finished work orders', '2 of 3')).toHaveTextContent('Work Orders. On. Its last 3 runs failed.');
  expect(line('Overdue work orders', '3 of 3')).toHaveTextContent(`Work Orders. ${RUN_MESSAGES.turnedOff}`);
  expect(within(section).getByRole('link', { name: 'Edit Overdue work orders' })).toHaveAttribute('href', '/automations/au3/edit');
  expect(within(section).getByRole('button', { name: 'Delete Overdue work orders' })).toBeInTheDocument();
  expect(within(section).getByRole('link', { name: 'New automation' })).toHaveAttribute('href', '/apps/app1/automations/new');
  expect(within(section).getByRole('link', { name: 'Run log' })).toHaveAttribute('href', '/apps/app1/automations/runs');
  const one = (extra: Partial<AutomationSummary>) => stateText({ ...summaries[0]!, ...extra });
  expect([one({}), one({ enabled: false }), one({ failedInARow: 1 }), one({ enabled: false, offReason: 'failures' })])
    .toEqual(['On', 'Off', 'On. Its last run failed.', RUN_MESSAGES.turnedOff]);
});

test('an app with none says so; a person who may not design the app has no section at all', async () => {
  mockApi({ ...base, [LIST]: { body: [] } });
  const first = renderApp(<AutomationsSection appId="app1" arrived={false} />);
  expect(await screen.findByText('No automations yet.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'New automation' })).toBeInTheDocument();
  first.unmount();
  for (const answer of [{ status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this app" } } },
    { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } }]) {
    mockApi({ ...base, [LIST]: answer });
    const drawn = renderApp(<><AutomationsSection appId="app1" arrived={false} /><p>after</p></>);
    await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/automations'))).toBe(true));
    await screen.findByText('after');
    expect(screen.queryByRole('heading', { name: 'Automations' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    drawn.unmount();
    fetchMock.mockClear();
  }
});

test('a list that could not be read says so with Try again, which holds its button, then puts focus on the heading', async () => {
  mockApi({ ...base, [LIST]: busy });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  const gate = mockApiHolding({ ...base, [LIST]: { body: summaries } }, LIST);
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  expect(screen.getByText('Loading automations...')).toBeInTheDocument();
  gate.release();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getAllByRole('group')).toHaveLength(3);
});

test('Move down sends the new order, holds every move button until it is answered, says where the automation went and keeps focus', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  const down = within(await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' })).getByRole('button', { name: 'Move down' });
  const moved = [summaries[1]!, summaries[0]!, summaries[2]!];
  const gate = mockApiHolding({ ...base, [LIST]: { body: moved }, [ORDER]: { body: moved } }, ORDER);
  await user.click(down);
  await vi.waitFor(() => expect(puts()).toEqual([{ ids: ['au2', 'au1', 'au3'] }]));
  for (const button of screen.getAllByRole('button', { name: /^Move / })) {
    if (!(button as HTMLButtonElement).disabled) expect(button).toHaveAttribute('aria-disabled', 'true');
  }
  await user.click(down);
  expect(puts()).toHaveLength(1);
  gate.release();
  const now = await screen.findByRole('group', { name: 'Add net to inventory, place 2 of 3' });
  expect(screen.getByText('Add net to inventory moved to position 2 of 3')).toHaveAttribute('role', 'status');
  await vi.waitFor(() => expect(within(now).getByRole('button', { name: 'Move down' })).toHaveFocus());
  // To the end of the list: Move down is no longer there to hold focus, so Move up of the same line takes it.
  const last = [summaries[1]!, summaries[2]!, summaries[0]!];
  mockApi({ ...base, [LIST]: { body: last }, [ORDER]: { body: last } });
  await user.click(within(now).getByRole('button', { name: 'Move down' }));
  const end = await screen.findByRole('group', { name: 'Add net to inventory, place 3 of 3' });
  await vi.waitFor(() => expect(within(end).getByRole('button', { name: 'Move up' })).toHaveFocus());
});

test('a move that fails leaves the order as it was and says so in a fresh alert each time', async () => {
  mockApi({ ...base, [LIST]: { body: summaries }, [ORDER]: busy });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  const down = () => within(screen.getByRole('group', { name: 'Add net to inventory, place 1 of 3' })).getByRole('button', { name: 'Move down' });
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  await user.click(down());
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  await user.click(down());
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByRole('group', { name: 'Add net to inventory, place 1 of 3' })).toBeInTheDocument();
});

test('Delete asks with the run log named, deletes, and leaves focus on the heading; one already deleted is gone as asked', async () => {
  mockApi({ ...base, [LIST]: { body: summaries }, 'DELETE /api/automations/au3': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<AutomationsSection appId="app1" arrived={false} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  expect(automationDeleteQuestion('Overdue work orders')).toBe('Delete "Overdue work orders" and its run log? This can\'t be undone.');
  expect(screen.getByRole('alertdialog')).toHaveTextContent(automationDeleteQuestion('Overdue work orders'));
  mockApi({ ...base, [LIST]: { body: summaries.slice(0, 2) }, 'DELETE /api/automations/au3': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
  expect(screen.queryByText('Overdue work orders')).not.toBeInTheDocument();
  expect(screen.getByRole('group', { name: 'Close finished work orders, place 2 of 2' })).toBeInTheDocument();
});

test('arriving from the designer\'s Save puts focus on the section\'s heading once the list is drawn', async () => {
  mockApi({ ...base, [LIST]: { body: summaries } });
  renderApp(<AutomationsSection appId="app1" arrived />);
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Automations' })).toHaveFocus());
});
```

Added at the end of `web/src/apps/AppPage.test.tsx` (its first import line gains nothing; `summaries` comes from `'../automations/fixtures'`):

```tsx
test('the app page ends with its automations, after the tables', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/automations': { body: summaries } });
  renderApp(<App />, '/apps/app1');
  await screen.findByRole('group', { name: 'Add net to inventory, place 1 of 3' });
  expect(screen.getAllByRole('heading').map((h) => h.textContent).slice(-2)).toEqual(['Tables', 'Automations']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- AutomationsSection AppPage`
Expected: FAIL, cannot find module `./AutomationsSection`.

- [ ] **Step 3: Write `api.ts`, `fixtures.ts` and `AutomationsSection.tsx`; put the section on the app page; add its styles**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the app page lists its automations with their state, to order, edit and delete, for those who may design the app"
```

---

### Task 5: The designer: name, table, on or off, trigger, conditions, and Save

**Lane:** W

**Files:**
- Create: `web/src/automations/AutomationDesigner.tsx`, `web/src/automations/TriggerPart.tsx`, `web/src/automations/ActionsPart.tsx`, `web/src/automations/AutomationDesigner.test.tsx`
- Modify: `web/src/App.tsx` (two routes, before `/apps/:appId/home`: `/apps/:appId/automations/new` and `/automations/:automationId/edit`, both `<RequireSignIn><AutomationDesigner /></RequireSignIn>`), `web/src/reports/FilterBuilder.tsx` (two optional props), `web/src/reports/ReportDesigner.tsx` (`export` put before `function Part`, `function LinesPart` and `type Describe`; nothing else), `web/src/styles.css`
- Test: `web/src/automations/AutomationDesigner.test.tsx`, `web/src/reports/FilterBuilder.test.tsx` (one test added)

**Interfaces:**
- Consumes: `checkAutomation`, `settableFields`, `automationPlace`, `triggerText`, `TRIGGER_KINDS`, `TRIGGER_NAMES`, `WEEKDAY_NAMES`, `AUTOMATION_LIMITS`, `AUTOMATION_MESSAGES`, `RUN_MESSAGES` (`@shortline/shared/automations`); Task 4's `api.ts` and `SAVED_AUTOMATION`; `FilterBuilder`, `filterFields`; `Part`, `LinesPart`, `FIX_PARTS` (`web/src/reports/ReportDesigner.tsx`); `useBarPadding` (`web/src/forms/FormEditor.tsx`); `useLeaveGuard`; `holdProps`; `bringIntoView` (`web/src/tables/SaveAlert.tsx`); `failureMessage`, `mayGoThroughAgain`, `notSaved`; `NotFound` (`web/src/tables/TablePage.tsx`); `fetchAppTables`, `tablesKey`; `MoveButtons`, `Page`, `TextField`.
- `FilterBuilderProps` gains `legend?: string` (`Filter` when not given) and `noneText?: string` (`No conditions: every record is in the report.` when not given); nothing else of the builder changes.
- Produces:

```ts
// web/src/automations/AutomationDesigner.tsx
export const LEAVE_AUTOMATION: string; export const AUTOMATION_NAME_NEEDED: string; export const SAVING_AUTOMATION: string;
export const AUTOMATION_DELETED: string; export const NO_TABLES: string; export const TABLE_FIXED: string; export const NO_CONDITIONS: string;
/** `/apps/:appId/automations/new` designs a new automation of one of the app's tables; `/automations/:automationId/edit` changes one. */
export function AutomationDesigner(): ReactNode;

// web/src/automations/TriggerPart.tsx
export const ANY_CHANGE: string; export const ZONE_HINT: string; export const SHORT_MONTH: string;
/** What the designer holds of a trigger: every kind's options at once, so changing the kind and back loses nothing. */
export interface TriggerDraft {
  kind: TriggerKind; fieldIds: string[];
  date: { fieldId: string; when: 'on' | 'before' | 'after'; days: string; at: string };
  schedule: { every: 'day' | 'week' | 'month'; days: number[]; day: string; at: string; each: boolean };
}
export function draftOf(trigger: AutomationTrigger | null, table: TableDef, tables: ReadonlyMap<string, TableDef>): TriggerDraft;
export function triggerOf(draft: TriggerDraft): AutomationTrigger;   // text that is not a whole number becomes NaN, which the check refuses
export function TriggerPart(props: { table: TableDef; tables: ReadonlyMap<string, TableDef>; draft: TriggerDraft; problems: Record<string, string>; held: boolean; onChange(draft: TriggerDraft): void }): ReactNode;

// web/src/automations/ActionsPart.tsx
export type Keyed<T> = T & { key: number };
export function newAction(kind: AutomationAction['kind']): Keyed<AutomationAction>;   // id '', nothing chosen; `update` is of this record
export interface ActionsPartProps {
  table: TableDef; tables: ReadonlyMap<string, TableDef>; actions: Keyed<AutomationAction>[]; problems: Record<string, string>; held: boolean;
  /** False for a schedule that runs with no record: an editor then offers only what needs no record. */
  hasRecord: boolean;
  onChange(actions: Keyed<AutomationAction>[]): void;
}
export function ActionsPart(props: ActionsPartProps): ReactNode;
```

- **The pages.** A new automation reads the app's tables (`fetchAppTables(appId)` under `tablesKey(appId)`); an app with none draws `Page title="New automation"` with `NO_TABLES` and `Back to the app`. Changing one reads `fetchAutomation` under `automationKey(id)`, then the app's tables of `view.table.appId`. Loading, not found (`NotFound what="automation" backTo="/" backLabel="Back to your apps"`) and a failure with `Try again` are drawn as `ReportDesigner`'s `waiting` draws them (`Loading automation...`). The tables are a map by id, the page's own table as it was read standing for itself.
- **The design** holds `name`, `tableId`, `enabled`, a `TriggerDraft`, the `filter` exactly as the filter builder last gave it, and the actions keyed. What it would save is `{ name, enabled, trigger: triggerOf(draft), filter, actions: actions.map(unkeyed) }`; `checkAutomation(body, table, tables, 'save')` runs on every draw, and its problems, with the server's words where the check has none, go to the parts (`problems` props). What is sent is that body as designed (templates as text), never the check's stored form.
- **Drawn**, in this order, inside `<section className="page report-design automation-design">` and one `<form noValidate>`: the link `Back to the app` (to `/apps/<appId>`); `<h1>` `New automation` or `Edit <name as saved>`; `Automation name` (`TextField`, in `<div data-name>`); `Table`, a select of the app's tables by name for a new automation (held, with `TABLE_FIXED` under it, once the design has a condition or an action; a change of table starts the trigger's options afresh for that table) and a plain line `Table: <name>` for a saved one; the tick box `On` (`label.check`), with `RUN_MESSAGES.turnedOff` in a `p.hint` under it while the automation as read has `offReason: 'failures'` and the box is not ticked; `TriggerPart`; `FilterBuilder` with `legend="Conditions"` and `noneText={NO_CONDITIONS}`; `ActionsPart`; the bar (`div.design-actions`, `useBarPadding`) with the alert, the status line and `Save`.
- **`TriggerPart`** is `<fieldset className="design-part" data-place="trigger">` with the legend `Trigger`, then `Runs when` (a select of `TRIGGER_NAMES`, each option's value its kind), a line of `triggerText` (`p.hint`), and the chosen kind's options:
  - `changed`: `<fieldset>` with the legend `Only when one of these changes`, one tick box for each of `settableFields(table)` named by the field, and `ANY_CHANGE`; the message of `trigger.fieldIds` under it.
  - `date`: `Date field` (the fields whose kind is date; a stored field no longer among them is listed by its name so it is seen); `When` (`On the day`, `Days before`, `Days after`); `Days` (`inputMode="numeric"`, shown unless `On the day`); `Time of day` (`<input type="time">`) with `ZONE_HINT`. Each message sits under its control and describes it (`aria-describedby`, `aria-invalid`).
  - `schedule`: `Repeats` (`Every day`, `On days of the week`, `On a day of the month`); for days of the week a `<fieldset>` with the legend `Days of the week` and a tick box for each of `WEEKDAY_NAMES`; for a day of the month `Day of the month` (`inputMode="numeric"`), with `SHORT_MONTH` when it holds 29, 30 or 31; `Time of day` with `ZONE_HINT`; `Run for` (`Each record that meets the conditions`, `Once, with no record`). The message of `trigger.repeat` sits under the days or the day of the month.
  - A new automation starts as `A record is added`; a date trigger starts on the table's first date field, `On the day`, at `06:00`; a schedule starts every day at `06:00` for each record.
- **`ActionsPart`** in this task is the list alone: `LinesPart` with the legend `Actions`, `part="actions"`, `addLabel="Add action"`, full at five with `AUTOMATION_MESSAGES.actionsTooMany`; each action an `<li data-line="actions-<key>">` holding `<fieldset className="design-line">` with the legend `Action <n>`, `MoveButtons`, `Does` (a select: `Send an email`, `Add a record`, `Change a record`, with the values `email`, `add`, `update`), the action's own message (`problems['actions.<n>']`) and `Remove` (`aria-label="Remove action <n>"`). `Add action` adds `newAction('update')` and puts focus on its `Does`; `Remove` puts focus on the next action's `Does`, else the one before, else `Add action`; a move says `Action <n> moved to position <m> of <count>` in a hidden status line and keeps focus on the pressed button, or its opposite at an end. Changing `Does` replaces the action with `newAction(kind)` keeping its `id` and `key`. Tasks 6 and 13 draw each kind's editor inside the line.
- **Save** follows `ReportDesigner`'s `submit` step for step: unavailable while the name is blank (`AUTOMATION_NAME_NEEDED`) or the check finds a problem (`FIX_PARTS`), each as a sentence in the status line beside it; while it is out `SAVING_AUTOMATION` is said, every control is held with `holdProps` and a second press sends nothing; a new automation is `createAutomation(tableId, input)` and a saved one `updateAutomation(id, { ...input, version })`. On success: `refreshAutomations`, `allowLeave()`, and `navigate('/apps/<appId>', { state: SAVED_AUTOMATION })`. A failure that may go through if sent again: the alert `Not saved. <message>` with `Try again`. `conflict` with `AUTOMATION_MESSAGES.changed`: that alert with `Save over their changes`, which reads the automation again, checks the same design against the table as read, and saves over the version just read (a design that no longer fits is marked at its parts and not sent). Any other `conflict` is a taken name, under the name box. Field messages: `name` under the name box; a place of the automation at its part and, as `<automationPlace(key)>: <message>.`, in the status line beside `Save`; anything else in the alert. `not_found` while changing a saved one: `AUTOMATION_DELETED` with the link `Back to the app`, and `Save` unavailable from then on. After a failed save, focus goes to the name box when its message is there, else to the first control of the first part with a message, else to the alert, as `ReportDesigner`'s effect does, waiting for a dialog over the page to go.
- Leaving with changes asks `LEAVE_AUTOMATION` (`useLeaveGuard`, comparing what the page would save with what it opened with).

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/automations/AutomationDesigner.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTOMATION_MESSAGES, RUN_MESSAGES } from '@shortline/shared/automations';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { AUTOMATION_DELETED, LEAVE_AUTOMATION, NO_CONDITIONS, NO_TABLES, SAVING_AUTOMATION, TABLE_FIXED } from './AutomationDesigner';
import { addNet, closeDone, farmTables, summaries, view } from './fixtures';
import { ANY_CHANGE, SHORT_MONTH } from './TriggerPart';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au1': { body: view(addNet) }, 'GET /api/automations/au2': { body: view(closeDone) },
};
const group = (name: string) => screen.getByRole('group', { name });
const sent = (method: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method).map((c) => JSON.parse(String(c[1]?.body)));
const { id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...closeInput } = closeDone;
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);

test('a saved automation opens with its parts; its trigger changed to two days before Due and saved, the whole automation is sent from its version', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Close finished work orders' })).toBeInTheDocument();
  expect(screen.getByLabelText('Automation name')).toHaveValue('Close finished work orders');
  expect(screen.getByText('Table: Work Orders')).toBeInTheDocument();
  expect(screen.getByLabelText('On')).toBeChecked();
  const trigger = group('Trigger');
  expect(options(within(trigger).getByLabelText('Runs when'))).toEqual([
    'A record is added', 'A record is changed', 'A record comes to meet the conditions', 'A date in a record arrives', 'On a schedule']);
  expect(within(trigger).getByLabelText('Runs when')).toHaveDisplayValue('A record comes to meet the conditions');
  expect(within(trigger).getByText('When a record comes to meet the conditions')).toBeInTheDocument();
  expect(within(group('Conditions')).getByRole('group', { name: 'Condition 1' })).toBeInTheDocument();
  expect(screen.getAllByRole('group', { name: /^Action \d$/ })).toHaveLength(2);

  await user.selectOptions(within(trigger).getByLabelText('Runs when'), 'A date in a record arrives');
  expect(options(within(trigger).getByLabelText('Date field'))).toEqual(['Due', 'Closed on']);
  await user.selectOptions(within(trigger).getByLabelText('When'), 'Days before');
  await user.type(within(trigger).getByLabelText('Days'), '2');
  expect(within(trigger).getByLabelText('Time of day')).toHaveValue('06:00');
  expect(within(trigger).getByText('2 days before Due, at 06:00')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(sent('PATCH')[0]).toEqual({ ...closeInput, trigger: { kind: 'date', fieldId: 'f_due', days: -2, at: '06:00' }, version: 4 });
  // The app page opens with focus on the Automations heading.
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Automations' })).toHaveFocus());
});

test('each trigger has its own options, and changing the trigger and back loses none of them', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const trigger = await screen.findByRole('group', { name: 'Trigger' });
  const runsWhen = within(trigger).getByLabelText('Runs when');
  await user.selectOptions(runsWhen, 'A record is changed');
  const watched = within(trigger).getByRole('group', { name: 'Only when one of these changes' });
  // The fields a person fills in: no formula, lookup, rollup or files.
  expect(within(watched).getAllByRole('checkbox').map((box) => (box as HTMLInputElement).labels?.[0]?.textContent))
    .toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Closed on', 'Foreman email']);
  expect(within(watched).getByText(ANY_CHANGE)).toBeInTheDocument();
  await user.click(within(watched).getByLabelText('Status'));
  expect(within(trigger).getByText('When Status is changed')).toBeInTheDocument();

  await user.selectOptions(runsWhen, 'On a schedule');
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On days of the week');
  const days = within(trigger).getByRole('group', { name: 'Days of the week' });
  expect(within(trigger).getByText('Choose at least one day of the week')).toBeInTheDocument();
  await user.click(within(days).getByLabelText('Monday'));
  await user.click(within(days).getByLabelText('Thursday'));
  expect(within(trigger).getByText('On Monday and Thursday at 06:00')).toBeInTheDocument();
  expect(options(within(trigger).getByLabelText('Run for'))).toEqual(['Each record that meets the conditions', 'Once, with no record']);
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On a day of the month');
  await user.type(within(trigger).getByLabelText('Day of the month'), '31');
  expect(within(trigger).getByText(SHORT_MONTH)).toBeInTheDocument();
  expect(within(trigger).getByText('On day 31 of each month at 06:00')).toBeInTheDocument();

  await user.selectOptions(runsWhen, 'A record is changed');
  expect(within(within(trigger).getByRole('group', { name: 'Only when one of these changes' })).getByLabelText('Status')).toBeChecked();
  await user.selectOptions(runsWhen, 'On a schedule');
  expect(within(trigger).getByLabelText('Day of the month')).toHaveValue('31');
  await user.selectOptions(within(trigger).getByLabelText('Repeats'), 'On days of the week');
  expect(within(within(trigger).getByRole('group', { name: 'Days of the week' })).getByLabelText('Thursday')).toBeChecked();
});

test('a part that does not fit says so where it is and beside Save, which stays unavailable until it is fixed', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const conditions = await screen.findByRole('group', { name: 'Conditions' });
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeEnabled();
  // The trigger needs a condition to come to be met.
  await user.click(within(conditions).getByRole('button', { name: 'Remove condition 1' }));
  expect(within(conditions).getByText(AUTOMATION_MESSAGES.reachesNeeds)).toBeInTheDocument();
  expect(save).toBeDisabled();
  expect(announced()).toContain('Fix the parts marked above.');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record is added');
  expect(within(conditions).getByText(NO_CONDITIONS)).toBeInTheDocument();
  expect(save).toBeEnabled();
  await user.clear(screen.getByLabelText('Automation name'));
  expect(save).toBeDisabled();
  expect(announced()).toContain('Give the automation a name.');
  // A time that is not one, under its own box.
  await user.type(screen.getByLabelText('Automation name'), 'Close');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A date in a record arrives');
  await user.selectOptions(within(group('Trigger')).getByLabelText('When'), 'Days after');
  expect(within(group('Trigger')).getByLabelText('Days')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.days);
  expect(save).toBeDisabled();
});

test('while a save is out every control is held and keeps focus, and a second press sends nothing; a refusal about a part is said beside Save', async () => {
  const refused = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'actions.1.values.0': 'That record no longer exists' } } } };
  const gate = mockApiHolding({ ...base, 'PATCH /api/automations/au2': refused }, 'PATCH /api/automations/au2');
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Automation name');
  await user.type(name, ' now');
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(save).toHaveFocus();
  expect(announced()).toContain(SAVING_AUTOMATION);
  expect(name).toHaveAttribute('readonly');
  for (const control of [screen.getByLabelText('On'), within(group('Trigger')).getByLabelText('Runs when'), screen.getByRole('button', { name: 'Add action' })]) {
    expect(control).toHaveAttribute('aria-disabled', 'true');
  }
  await user.click(save);
  await user.click(screen.getByLabelText('On'));
  expect(sent('PATCH')).toHaveLength(1);
  expect(screen.getByLabelText('On')).toBeChecked();
  gate.release();
  await vi.waitFor(() => expect(announced()).toContain('Action 2, field 1: That record no longer exists.'));
  expect(screen.getByLabelText('Automation name')).toHaveValue('Close finished work orders now');
});

test('someone else saved it meanwhile: Save over their changes reads its version again and saves over it', async () => {
  const conflict = { status: 409, body: { error: { code: 'conflict', message: AUTOMATION_MESSAGES.changed } } };
  mockApi({ ...base, 'PATCH /api/automations/au2': conflict });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(AUTOMATION_MESSAGES.changed);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  mockApi({ ...base, 'GET /api/automations/au2': { body: view({ ...closeDone, version: 9, name: 'Theirs' }) }, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 10 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH')[1]).toEqual({ ...closeInput, enabled: false, version: 9 });
});

test('an automation deleted while it was being changed says so and can no longer be saved; one that is not there is not found', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  const first = renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  await user.click(await screen.findByLabelText('On'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(AUTOMATION_DELETED);
  expect(within(alert).getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/apps/app1');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByLabelText('On')).not.toBeChecked();
  first.unmount();
  mockApi({ ...base, 'GET /api/automations/nope': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/automations/nope/edit');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
});

test('leaving with changes asks first; an automation turned off by its failures says why under On until it is turned on', async () => {
  mockApi({ ...base, 'GET /api/automations/au2': { body: view({ ...closeDone, enabled: false, offReason: 'failures' }) } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const on = await screen.findByLabelText('On');
  expect(on).not.toBeChecked();
  expect(screen.getByText(RUN_MESSAGES.turnedOff)).toBeInTheDocument();
  await user.click(on);
  expect(screen.queryByText(RUN_MESSAGES.turnedOff)).not.toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: 'Back to the app' }));
  const prompt = await screen.findByRole('alertdialog', { name: LEAVE_AUTOMATION });
  await user.click(within(prompt).getByRole('button', { name: 'Stay' }));
  expect(screen.getByRole('heading', { level: 1, name: 'Edit Close finished work orders' })).toBeInTheDocument();
});

test('a new automation: its table is chosen first and is fixed once the design has an action; an app with no table says to make one', async () => {
  mockApi(base);
  const first = renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New automation' })).toBeInTheDocument();
  const table = screen.getByLabelText('Table');
  expect(options(table)).toEqual(['Equipment', 'Farm Units', 'Loads', 'Service History', 'Work Orders']);
  expect(screen.getByLabelText('On')).toBeChecked();
  expect(within(group('Trigger')).getByLabelText('Runs when')).toHaveDisplayValue('A record is added');
  await user.selectOptions(table, 'Loads');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record is changed');
  expect(within(group('Only when one of these changes')).getAllByRole('checkbox')).toHaveLength(7);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(within(group('Actions')).getByText(AUTOMATION_MESSAGES.actionsNeeded)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  expect(table).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText(TABLE_FIXED)).toBeInTheDocument();
  await user.selectOptions(table, 'Work Orders');
  expect(table).toHaveDisplayValue('Loads');
  first.unmount();
  mockApi({ ...base, 'GET /api/apps/app1/tables': { body: [] } });
  renderApp(<App />, '/apps/app1/automations/new');
  expect(await screen.findByText(NO_TABLES)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/apps/app1');
});

test('actions are added up to five, removed and moved, with focus on what the press leaves', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const add = await screen.findByRole('button', { name: 'Add action' });
  expect(options(within(group('Action 1')).getByLabelText('Does'))).toEqual(['Send an email', 'Add a record', 'Change a record']);
  expect(within(group('Action 2')).getByLabelText('Does')).toHaveDisplayValue('Add a record');
  await user.click(add);
  await vi.waitFor(() => expect(within(group('Action 3')).getByLabelText('Does')).toHaveFocus());
  expect(within(group('Action 3')).getByLabelText('Does')).toHaveDisplayValue('Change a record');
  await user.click(add);
  await user.click(add);
  expect(add).toBeDisabled();
  expect(within(group('Actions')).getByText(AUTOMATION_MESSAGES.actionsTooMany)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove action 5' }));
  await vi.waitFor(() => expect(within(group('Action 4')).getByLabelText('Does')).toHaveFocus());
  // The second action goes first: it is said, and focus stays with the line that moved.
  await user.click(within(group('Action 2')).getByRole('button', { name: 'Move up' }));
  expect(announced()).toContain('Action 2 moved to position 1 of 4');
  expect(within(group('Action 1')).getByLabelText('Does')).toHaveDisplayValue('Add a record');
  await vi.waitFor(() => expect(within(group('Action 1')).getByRole('button', { name: 'Move down' })).toHaveFocus());
});
```

Added at the end of `web/src/reports/FilterBuilder.test.tsx` (it renders the builder as that file's other tests do, with its own `table` and `tables`):

```tsx
test('the builder is named and worded by its holder: Conditions for an automation, Filter when nothing is given', () => {
  const props = { table, tables, filter: { match: 'all' as const, conditions: [] }, problems: {}, held: false, onChange: () => undefined };
  const first = render(<FilterBuilder {...props} />);
  expect(screen.getByRole('group', { name: 'Filter' })).toHaveTextContent('No conditions: every record is in the report.');
  first.unmount();
  render(<FilterBuilder {...props} legend="Conditions" noneText="No conditions: it runs for every record." />);
  expect(screen.getByRole('group', { name: 'Conditions' })).toHaveTextContent('No conditions: it runs for every record.');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- AutomationDesigner FilterBuilder`
Expected: FAIL, cannot find module `./AutomationDesigner`; in `FilterBuilder.test.tsx` only the new test fails (no group named `Conditions`).

- [ ] **Step 3: Give `FilterBuilder` its two props and export `Part`, `LinesPart` and `Describe`; write `TriggerPart.tsx`, the list of `ActionsPart.tsx` and `AutomationDesigner.tsx`; add the two routes and the styles (`.automation-design` takes `.report-design`'s rules for inputs, selects and buttons)**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS. No test of `ReportDesigner.test.tsx` changes: the exports alter nothing it draws.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an automation's designer: its name, table, trigger with each kind's options, conditions and Save, built from the report designer's parts"
```

---

### Task 6: The designer: actions that change a record and add a record

**Lane:** W

**Files:**
- Modify: `web/src/automations/ActionsPart.tsx` (the editor of the kinds `update` and `add`), `web/src/styles.css`
- Create: `web/src/automations/ActionsPart.test.tsx`
- Test: `web/src/automations/ActionsPart.test.tsx`

**Interfaces:**
- Consumes: Task 5; `settableFields`, `AUTOMATION_LIMITS`, `AUTOMATION_MESSAGES` (`@shortline/shared/automations`); `fieldValueKind` (`@shortline/shared/filter`); `CellEditor` (`web/src/tables/CellEditor.tsx`, with `live` and `exactNumber`, as the form designer's default input uses it); `LinkPicker`; `holdProps`.
- Produces `export const REQUIRED_HINT: (names: string[]) => string;` and, inside each action's line, by its kind:
  - **Change a record** (`update`): `Record`, a select of `This record` and `The record in <name>` for each link field of the table (a stored link field no longer among them is listed by its name); then the settings.
  - **Add a record** (`add`): `Table`, a select of the app's tables (none chosen at first: an empty option, and `AUTOMATION_MESSAGES.addTable` under it); under it, when the chosen table requires fields an action must set, `REQUIRED_HINT(names)`; then the settings. Choosing another table empties the settings.
  - **The settings** are `<fieldset data-place="actions-<key>-values">` with the legend `Fields to set`, the list's message (`problems['actions.<n>.values']`), an `<ol className="design-lines">` of lines and `Add field` (unavailable, with the reason beside it, at `AUTOMATION_LIMITS.maxSettings`, and while the action has no target table). A line is `<fieldset className="design-line">` with the legend `Field <m>` and:
    - `Field`: the target table's `settableFields` not already set by another line of the action (its own stays listed).
    - `Set to`: `A typed value`, `A field of this record`, then `Today` for a date field, then `Increased by` and `Decreased by` for a number field of an action that changes a record. With `hasRecord` false only `A typed value` and `Today` are offered.
    - for a typed value, `Value`: the field's own editor (`CellEditor live exactNumber` for text, number, date and choice; a select of an empty option, `Yes` and `No` for a checkbox; `LinkPicker` named `Value` for a link), giving `{ from: 'fixed', value }` with a link as `{ id, label }`;
    - for a field of the record, `From field`: the automation's table's fields whose value fits the target, as `checkAutomation` judges (`sourceKind`), by name;
    - for an increase or a decrease, `By field`: the automation's table's fields whose kind is number;
    - the line's message (`problems['actions.<n>.values.<m>']`) under the control it is about (`valueField` under `Field`; `source`, `today`, `step`, `stepOnAdd` under `Set to`; anything else under the value's control), and `Remove` (`aria-label="Remove field <m>"`).
    - `Add field` adds a line on the first field not yet set, as a typed value with nothing typed, and puts focus on its `Field`; `Remove` puts focus on the next line's `Field`, else the one before, else `Add field`. Changing `Field` keeps `Set to` when the new field still offers it and starts the value afresh.
  - A select's option values are what they stand for: `''` for `This record` and a link field's id; a table's id; a field's id; `fixed`, `field`, `today`, `increase`, `decrease` for `Set to`. A stored choice that is no longer among a select's options (a field that no longer fits, a link field that is gone) is listed by its name, or as `A field no longer in this table`, so it is seen and can be changed.
  - Each control is held with `holdProps` while a save is out, and every select, input and button is at least `var(--tap)` tall.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/automations/ActionsPart.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTOMATION_MESSAGES, requiredMissing } from '@shortline/shared/automations';
import { App } from '../App';
import { machine } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { REQUIRED_HINT } from './ActionsPart';
import { addNet, closeDone, farmTables, summaries, view } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au2': { body: view(closeDone) },
  'GET /api/tables/t21/records': { body: { items: [machine('1', 'JD 8245R')], nextCursor: null } },
};
const group = (name: string) => screen.getByRole('group', { name });
const inAction = (n: number) => within(group(`Action ${n}`));
const posted = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => [String(c[0]), JSON.parse(String(c[1]?.body))]);
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const input = ({ id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...rest }: typeof addNet) => rest;
const blankIds = <T extends { actions: { id: string }[] }>(a: T): T => ({ ...a, actions: a.actions.map((action) => ({ ...action, id: '' })) });

test('the farm manager builds Add net to inventory from nothing and saves it', async () => {
  mockApi({ ...base, 'POST /api/tables/t12/automations': { status: 201, body: addNet } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Loads');
  await user.type(screen.getByLabelText('Automation name'), 'Add net to inventory');
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  const one = inAction(1);
  expect(options(one.getByLabelText('Record'))).toEqual(['This record', 'The record in Farm unit', 'The record in Truck']);
  expect(one.getByText(AUTOMATION_MESSAGES.valuesNeeded)).toBeInTheDocument();
  await user.selectOptions(one.getByLabelText('Record'), 'The record in Farm unit');
  await user.click(one.getByRole('button', { name: 'Add field' }));
  const line = within(one.getByRole('group', { name: 'Field 1' }));
  await vi.waitFor(() => expect(line.getByLabelText('Field')).toHaveFocus());
  // The fields of Farm Units, the table the link points to.
  expect(options(line.getByLabelText('Field'))).toEqual(['Name', 'Inventory']);
  await user.selectOptions(line.getByLabelText('Field'), 'Inventory');
  expect(options(line.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record', 'Increased by', 'Decreased by']);
  await user.selectOptions(line.getByLabelText('Set to'), 'Increased by');
  // Only the load's fields that hold numbers, its formula among them.
  expect(options(line.getByLabelText('By field'))).toEqual(['Gross', 'Tare', 'Net weight']);
  await user.selectOptions(line.getByLabelText('By field'), 'Net weight');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(posted()).toHaveLength(1));
  expect(posted()[0]).toEqual(['/api/tables/t12/automations', blankIds(input(addNet))]);
});

test('the foreman builds Close finished work orders: Closed on set to today, and a record added to Service History from the work order', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/automations': { status: 201, body: closeDone } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  await user.type(screen.getByLabelText('Automation name'), 'Close finished work orders');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'A record comes to meet the conditions');
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  const c1 = within(group('Condition 1'));
  await user.selectOptions(c1.getByLabelText('Field'), 'Status');
  await user.selectOptions(c1.getByLabelText('Choice'), 'Done');

  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.click(inAction(1).getByRole('button', { name: 'Add field' }));
  const closed = within(inAction(1).getByRole('group', { name: 'Field 1' }));
  await user.selectOptions(closed.getByLabelText('Field'), 'Closed on');
  expect(options(closed.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record', 'Today']);
  await user.selectOptions(closed.getByLabelText('Set to'), 'Today');

  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.selectOptions(inAction(2).getByLabelText('Does'), 'Add a record');
  expect(inAction(2).getByText(AUTOMATION_MESSAGES.addTable)).toBeInTheDocument();
  expect(inAction(2).getByRole('button', { name: 'Add field' })).toBeDisabled();
  await user.selectOptions(inAction(2).getByLabelText('Table'), 'Service History');
  expect(REQUIRED_HINT(['Machine'])).toBe('This table requires: Machine.');
  expect(inAction(2).getByText('This table requires: Machine.')).toBeInTheDocument();
  await user.click(inAction(2).getByRole('button', { name: 'Add field' }));
  const hMachine = within(inAction(2).getByRole('group', { name: 'Field 1' }));
  expect(hMachine.getByLabelText('Field')).toHaveDisplayValue('Machine');
  // A new record has nothing to increase, and a link takes only a link to the same table.
  await user.selectOptions(hMachine.getByLabelText('Set to'), 'A field of this record');
  expect(options(hMachine.getByLabelText('From field'))).toEqual(['Equipment']);
  // Cost is not set yet: the table's required field is, so only Cost is left to choose.
  await user.click(inAction(2).getByRole('button', { name: 'Add field' }));
  const hCost = within(inAction(2).getByRole('group', { name: 'Field 2' }));
  expect(options(hCost.getByLabelText('Field'))).toEqual(['Cost', 'Day']);
  expect(options(hCost.getByLabelText('Set to'))).toEqual(['A typed value', 'A field of this record']);
  await user.selectOptions(hCost.getByLabelText('Set to'), 'A field of this record');
  expect(options(hCost.getByLabelText('From field'))).toEqual(['Cost']);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(posted()).toHaveLength(1));
  expect(posted()[0]).toEqual(['/api/tables/t20/automations', blankIds(input(closeDone))]);
});

test('a typed value is entered with the field\'s own editor and kept exactly: a number as its text, a choice, yes or no, a day, a linked record', async () => {
  mockApi({ ...base, 'PATCH /api/automations/au2': { body: { ...closeDone, version: 5 } } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const one = () => inAction(1);
  await screen.findByRole('group', { name: 'Action 1' });
  const typed = async (m: number, fieldName: string) => {
    await user.click(one().getByRole('button', { name: 'Add field' }));
    const line = within(one().getByRole('group', { name: `Field ${m}` }));
    await user.selectOptions(line.getByLabelText('Field'), fieldName);
    expect(line.getByLabelText('Set to')).toHaveDisplayValue('A typed value');
    return line;
  };
  await user.type((await typed(2, 'Cost')).getByLabelText('Value'), '1250.500');
  await user.selectOptions((await typed(3, 'Status')).getByLabelText('Value'), 'Waiting');
  await user.selectOptions((await typed(4, 'Done')).getByLabelText('Value'), 'Yes');
  await user.type((await typed(5, 'Title')).getByLabelText('Value'), 'Closed by the shop');
  const link = await typed(6, 'Equipment');
  await user.type(link.getByRole('searchbox', { name: 'Search for Value' }), 'jd');
  await user.click(await link.findByRole('button', { name: 'JD 8245R' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const sent = await vi.waitFor(() => {
    const patch = fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH');
    expect(patch).toBeDefined();
    return JSON.parse(String(patch![1]?.body));
  });
  expect(sent.actions[0].values).toEqual([
    { fieldId: 'f_closed', source: { from: 'today' } }, { fieldId: 'f_cost', source: { from: 'fixed', value: '1250.500' } },
    { fieldId: 'f_status', source: { from: 'fixed', value: 'Waiting' } }, { fieldId: 'f_done', source: { from: 'fixed', value: true } },
    { fieldId: 'f_title', source: { from: 'fixed', value: 'Closed by the shop' } }, { fieldId: 'f_machine', source: { from: 'fixed', value: { id: '1', label: 'JD 8245R' } } }]);
});

test('a setting that does not fit says so under the control it is about; removing a field puts focus on the next', async () => {
  const wrong = { ...closeDone, actions: [{ ...closeDone.actions[0]!, values: [{ fieldId: 'f_cost', source: { from: 'today' as const } }, { fieldId: 'f_closed', source: { from: 'field' as const, fieldId: 'f_cost' } }] },
    { ...closeDone.actions[1]!, values: [{ fieldId: 'f_hcost', source: { from: 'field' as const, fieldId: 'f_cost' } }] }] };
  mockApi({ ...base, 'GET /api/automations/au2': { body: view(wrong) } });
  renderApp(<App />, '/automations/au2/edit');
  const user = userEvent.setup();
  const first = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(within(first.getByRole('group', { name: 'Field 1' })).getByLabelText('Set to')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.today);
  expect(within(first.getByRole('group', { name: 'Field 2' })).getByLabelText('From field')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.sourceKind);
  expect(inAction(2).getByText(requiredMissing(['Machine']))).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.click(first.getByRole('button', { name: 'Remove field 1' }));
  await vi.waitFor(() => expect(within(inAction(1).getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveFocus());
  expect(within(inAction(1).getByRole('group', { name: 'Field 1' })).getByLabelText('Field')).toHaveDisplayValue('Closed on');
  await user.click(inAction(1).getByRole('button', { name: 'Remove field 1' }));
  await vi.waitFor(() => expect(inAction(1).getByRole('button', { name: 'Add field' })).toHaveFocus());
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- ActionsPart`
Expected: FAIL in each test at its first `Record`, `Add field` or `Table` control, which the list of Task 5 does not draw.

- [ ] **Step 3: Write the editors of `update` and `add` in `ActionsPart.tsx`, and their styles**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an automation's actions change this record or a linked one, or add a record, each field from a typed value, a field, today or an amount"
```

---

### Task 7: Checkpoint A: an automation designed, saved, reopened, reordered and deleted in the browser

**Lane:** W (both lanes meet: Tasks 1 to 6 are merged first)

**Files:**
- Modify: `e2e/smoke.spec.ts` (the helper `haulingApp`, the `api` helper's methods, one test)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label, name and route of Tasks 3 to 6; `signUpAndOpenShop`, `press`, `shot`, `expectNoSidewaysScroll`, `expectTall`, `isPhone`, `api` and `Made` of `e2e/smoke.spec.ts` as they are, but for `api`, whose `method` becomes `'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'` and which answers `undefined` for a 204. `e2e/guard.ts` and `e2e/guard.spec.ts` are not changed.
- Produces the helper the three browser tests of this stage share:

```ts
// e2e/smoke.spec.ts (added)
/**
 * Through the API, in the app the page is on: Farm Units (Name, Inventory) with North 40 at 1,000 and South 80; Loads (Ticket,
 * Farm unit, Gross, Tare, Net); Equipment with JD 8245R; Work Orders (Title, Machine, Status, Due, Closed on, Hours, Total) and
 * Service History (Machine, required; Cost; Day). Answers the ids a test needs.
 */
async function haulingApp(page: Page) {
  await page.waitForURL(/\/apps\/[^/?#]+$/);
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  const table = async (name: string) => (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name })).id;
  const field = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/fields`, body)).id;
  const record = async (tableId: string, values: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/records`, { values })).id;
  const units = await table('Farm Units');
  const unitName = await field(units, { name: 'Name', type: 'text', required: true });
  const inventory = await field(units, { name: 'Inventory', type: 'number' });
  const north = await record(units, { [unitName]: 'North 40', [inventory]: '1000' });
  const south = await record(units, { [unitName]: 'South 80' });
  const loads = await table('Loads');
  const ticket = await field(loads, { name: 'Ticket', type: 'text' });
  const unit = await field(loads, { name: 'Farm unit', type: 'link', config: { targetTableId: units } });
  const gross = await field(loads, { name: 'Gross', type: 'number' });
  const tare = await field(loads, { name: 'Tare', type: 'number' });
  const net = await field(loads, { name: 'Net', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  const equipment = await table('Equipment');
  const machineName = await field(equipment, { name: 'Name', type: 'text', required: true });
  const jd = await record(equipment, { [machineName]: 'JD 8245R' });
  const orders = await table('Work Orders');
  const title = await field(orders, { name: 'Title', type: 'text', required: true });
  const machine = await field(orders, { name: 'Machine', type: 'link', config: { targetTableId: equipment } });
  const status = await field(orders, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] });
  const due = await field(orders, { name: 'Due', type: 'date' });
  const closedOn = await field(orders, { name: 'Closed on', type: 'date' });
  const hours = await field(orders, { name: 'Hours', type: 'number' });
  const total = await field(orders, { name: 'Total', type: 'formula', config: { expression: '[Hours] * 95' } });
  const history = await table('Service History');
  const hMachine = await field(history, { name: 'Machine', type: 'link', required: true, config: { targetTableId: equipment } });
  const hCost = await field(history, { name: 'Cost', type: 'number' });
  await field(history, { name: 'Day', type: 'date' });
  return { app, units, loads, orders, history, equipment, north, south, jd,
    f: { unitName, inventory, ticket, unit, gross, tare, net, title, machine, status, due, closedOn, hours, total, hMachine, hCost } };
}
```

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added)
test('automations: Add net to inventory is designed on the app page, saved, reopened as it was saved, put in order, and stops a field it uses being deleted', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  await signUpAndOpenShop(page, request, info);
  const made = await haulingApp(page);
  // A field whose name is as long as a name may be, and an address as long as one may be, for the email editor at a phone's width.
  const longName = 'Ticket number as written on the paper slip by the weigh master at the scalehouse';
  const longAddress = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`;
  expect([longName.length, longAddress.length]).toEqual([80, 254]);
  await api(page, 'POST', `/api/tables/${made.loads}/fields`, { name: longName, type: 'text' });
  await page.reload();

  // The app page ends with its automations: none yet.
  const section = page.getByRole('region', { name: 'Automations', exact: true });
  await expect(section.getByText('No automations yet.')).toBeVisible();
  await press(info, section.getByRole('link', { name: 'New automation' }));
  await expect(page.getByRole('heading', { level: 1, name: 'New automation' })).toBeVisible();

  // The farm manager's rule: when a load is added, its farm unit's Inventory is increased by the load's Net.
  await page.getByLabel('Table', { exact: true }).selectOption({ label: 'Loads' });
  await page.getByLabel('Automation name', { exact: true }).fill('Add net to inventory');
  await expect(page.getByRole('group', { name: 'Trigger', exact: true }).getByLabel('Runs when', { exact: true })).toHaveValue('added');
  await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
  const action = page.getByRole('group', { name: 'Action 1', exact: true });
  await action.getByLabel('Record', { exact: true }).selectOption({ label: 'The record in Farm unit' });
  await press(info, action.getByRole('button', { name: 'Add field', exact: true }));
  const setting = action.getByRole('group', { name: 'Field 1', exact: true });
  await setting.getByLabel('Field', { exact: true }).selectOption({ label: 'Inventory' });
  await setting.getByLabel('Set to', { exact: true }).selectOption({ label: 'Increased by' });
  await setting.getByLabel('By field', { exact: true }).selectOption({ label: 'Net' });

  // Opened out, with a condition and an action of each kind, the designer still fits a phone's width. An email's field is
  // inserted from the keyboard: arrowing through the fields to insert inserts nothing; Insert puts the chosen one in.
  await press(info, page.getByRole('button', { name: 'Add condition', exact: true }));
  const condition = page.getByRole('group', { name: 'Condition 1', exact: true });
  await condition.getByLabel('Field', { exact: true }).selectOption({ label: 'Gross' });
  await condition.getByLabel('Number', { exact: true }).fill('20000');
  await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
  const email = page.getByRole('group', { name: 'Action 2', exact: true });
  await email.getByLabel('Does', { exact: true }).selectOption({ label: 'Send an email' });
  await email.getByLabel('Address', { exact: true }).fill(longAddress);
  const subject = email.getByLabel('Subject', { exact: true });
  await subject.fill('Load ');
  const toInsert = email.getByLabel('Field to insert', { exact: true });
  await toInsert.focus();
  for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowDown');
  await expect(toInsert).not.toHaveValue('');
  await expect(subject).toHaveValue('Load ');
  await toInsert.selectOption({ label: longName });
  await expect(subject).toHaveValue('Load ');
  await email.getByRole('button', { name: 'Insert into Subject', exact: true }).focus();
  await expect(subject).toHaveValue('Load ');
  await page.keyboard.press('Enter');
  await expect(subject).toHaveValue(`Load {${longName}}`);
  await email.getByLabel('Message', { exact: true }).fill('Net: {Net}');
  await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
  const adding = page.getByRole('group', { name: 'Action 3', exact: true });
  await adding.getByLabel('Does', { exact: true }).selectOption({ label: 'Add a record' });
  await adding.getByLabel('Table', { exact: true }).selectOption({ label: 'Service History' });
  await expect(adding.getByText('This table requires: Machine.', { exact: true })).toBeVisible();
  // The record added is for JD 8245R, so every part is complete and nothing is marked: the design is ready to save.
  await press(info, adding.getByRole('button', { name: 'Add field', exact: true }));
  const machineSetting = adding.getByRole('group', { name: 'Field 1', exact: true });
  await machineSetting.getByLabel('Field', { exact: true }).selectOption({ label: 'Machine' });
  await expect(machineSetting.getByLabel('Set to', { exact: true })).toHaveValue('fixed');
  await machineSetting.getByLabel('Search for Value', { exact: true }).click();
  await machineSetting.locator('.link-results').getByRole('button', { name: 'JD 8245R', exact: true }).click();
  await expect(machineSetting.getByRole('link', { name: 'JD 8245R', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await expect(page.locator('.automation-design .field-error:not(:empty)')).toHaveCount(0);
  if (isPhone(info)) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the designer is wider than the phone').toBeLessThanOrEqual(360);
    // Each list reads across its line, a field set inside an action's line too: none is squeezed to a few letters.
    for (const list of await page.locator('.automation-design select').all()) {
      const named = await list.evaluate((el) => `${(el as HTMLSelectElement).labels[0]?.textContent ?? '?'} in ${el.closest('fieldset')?.querySelector('legend')?.textContent ?? 'the page'}`);
      expect((await list.boundingBox())!.width, `the list ${named} is squeezed`).toBeGreaterThanOrEqual(240);
    }
    // At the end of the page the save bar is below the last action, not over it.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const lastRemove = (await adding.getByRole('button', { name: 'Remove action 3', exact: true }).boundingBox())!;
    const bar = (await page.locator('.automation-design .design-actions').boundingBox())!;
    expect(lastRemove.y + lastRemove.height, 'the save bar covers the last action').toBeLessThanOrEqual(bar.y);
    await expectTall(page.locator('.automation-design select'));
    await expectTall(page.locator('.automation-design button'));
    await expectTall(page.locator('.automation-design input:not([type="checkbox"])'));
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'automation-design');
  // Back to the one rule: the email, the record added and the condition go.
  await press(info, adding.getByRole('button', { name: 'Remove action 3', exact: true }));
  await press(info, email.getByRole('button', { name: 'Remove action 2', exact: true }));
  await press(info, condition.getByRole('button', { name: 'Remove condition 1', exact: true }));
  await expect(page.getByRole('group', { name: /^(Action 2|Condition 1)$/ })).toHaveCount(0);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));

  // Back on the app page, with focus on the section's heading, the automation is listed with its table and state.
  await expect(page.getByRole('heading', { level: 2, name: 'Automations', exact: true })).toBeFocused();
  const line = section.getByRole('group', { name: 'Add net to inventory, place 1 of 1', exact: true });
  await expect(line).toContainText('Loads. On');
  if (isPhone(info)) {
    await expectTall(section.getByRole('button'));
    await expectTall(section.getByRole('link'));
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'automations-section');

  // Reopened, it reads as it was saved; a change left unsaved asks before the page is left.
  await press(info, line.getByRole('link', { name: 'Edit Add net to inventory', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Edit Add net to inventory' })).toBeVisible();
  await expect(page.getByText('Table: Loads', { exact: true })).toBeVisible();
  const saved = page.getByRole('group', { name: 'Action 1', exact: true });
  await expect(saved.getByLabel('Does', { exact: true })).toHaveValue('update');
  await expect(saved.getByLabel('Record', { exact: true })).toHaveValue(made.f.unit);
  await expect(saved.getByRole('group', { name: 'Field 1', exact: true }).getByLabel('Field', { exact: true })).toHaveValue(made.f.inventory);
  await expect(saved.getByRole('group', { name: 'Field 1', exact: true }).getByLabel('By field', { exact: true })).toHaveValue(made.f.net);
  await expect(saved.getByRole('group', { name: 'Field 1', exact: true }).getByLabel('Set to', { exact: true })).toHaveValue('increase');
  await expect(page.getByRole('group', { name: 'Trigger', exact: true }).getByLabel('Runs when', { exact: true })).toHaveValue('added');
  await expect(page.getByRole('group', { name: /^(Action 2|Condition 1)$/ })).toHaveCount(0);
  await page.getByLabel('Automation name', { exact: true }).fill('Net to inventory');
  await press(info, page.getByRole('link', { name: 'Back to the app', exact: true }));
  const leave = page.getByRole('alertdialog', { name: 'Leave this page? The changes to this automation will be lost.' });
  await press(info, leave.getByRole('button', { name: 'Stay', exact: true }));
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(section.getByRole('group', { name: 'Net to inventory, place 1 of 1', exact: true })).toBeVisible();

  // A second automation, made through the API, is moved first, and stays first after a reload.
  await api(page, 'POST', `/api/tables/${made.orders}/automations`, { name: 'Close finished work orders', enabled: false, trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: made.f.closedOn, source: { from: 'today' } }] }] });
  await page.reload();
  const second = section.getByRole('group', { name: 'Close finished work orders, place 2 of 2', exact: true });
  await expect(second).toContainText('Work Orders. Off');
  await press(info, second.getByRole('button', { name: 'Move up', exact: true }));
  await expect(section.getByRole('group', { name: 'Close finished work orders, place 1 of 2', exact: true })).toBeVisible();
  await page.reload();
  await expect(section.getByRole('group').first()).toHaveAccessibleName('Close finished work orders, place 1 of 2');

  // Net is what the automation adds: it can't be deleted while the automation is there, and the refusal names it.
  await page.goto(`/tables/${made.loads}`);
  await page.getByRole('button', { name: 'Field options for Net', exact: true }).click();
  await page.getByRole('dialog', { name: 'Field options for Net' }).getByRole('button', { name: 'Delete field' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Automations depend on this field: Net to inventory');
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();

  // Deleted from the app page, with its run log named in the question; the field then goes.
  await page.goto(`/apps/${made.app}`);
  await press(info, section.getByRole('button', { name: 'Delete Net to inventory', exact: true }));
  const question = page.getByRole('alertdialog', { name: 'Delete "Net to inventory" and its run log? Runs waiting to run will not run. This can\'t be undone.' });
  await press(info, question.getByRole('button', { name: 'Delete', exact: true }));
  await expect(section.getByRole('group')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 2, name: 'Automations', exact: true })).toBeFocused();
  await api(page, 'DELETE', `/api/fields/${made.f.net}`);
});
```

- [ ] **Step 2: Run the whole browser suite**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: every shared, server and web test passes; in the browser suite the new test passes in `desktop`, `phone` and `phone-webkit` with every earlier test (one more passed in each project than before this stage), and the screenshots `automation-design` and `automations-section` are in `e2e/screenshots/` for each project. If the test shows a gap, Step 3 closes it in the page or the route that has it.

- [ ] **Step 3: Close any gap the test shows**

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test: an automation is designed, saved, reopened, ordered and deleted in the browser, and stops its field's delete"
```

---
### Task 8: A record write queues its automations' runs in its own transaction

**Lane:** S

**Files:**
- Create: `server/src/records/watch.ts`, `server/src/automations/outbox.ts`, `server/test/automation-watch.test.ts`
- Modify: `server/src/records/store.ts` (`StoreOptions.watch`; `create`, `update` and `writeAndRead`), `server/src/records/routes.ts` and `server/src/forms/routes.ts` (each store is made with the app's watcher), `server/src/app.ts` (`AppDeps.outbox`), `server/test/harness.ts` (`Harness.outbox`), `server/test/farm.ts` (the fixture's store is made with `watch: h.outbox`)
- Test: `server/test/automation-watch.test.ts`

**Interfaces:**
- Consumes: `automationContext` (Task 3); `filterProblems` (`@shortline/shared/filter`); `filterSql`, `ValueLevel`, `Params`; `hasColumn` (`server/src/schema/fieldTypes.ts`); `columnName`, `qualified`; `todayIn`, `accountTimeZone`; `RUN_MESSAGES`, `AUTOMATION_LIMITS`.
- Produces:

```ts
// server/src/records/watch.ts — what the record store asks of automations. The store imports only this file.
export type WriteEvent = 'added' | 'changed' | 'reaches';
/** An automation a record write may set off: its trigger's kind, the fields a `changed` trigger watches (none: any), and its conditions as stored. */
export interface Watched { id: string; kind: WriteEvent; fieldIds: string[]; filter: unknown }
/** A run to queue. `judged` false: the automation's conditions did not fit its table, so it was not judged and its run will say so. */
export interface Fired { automationId: string; recordId: string; event: WriteEvent; judged: boolean; depth: number; causeRunId: string | null }
export interface WriteWatcher {
  /** The automations of the table that are on and that a record write can set off, in the app's order. Asked before the write's transaction. */
  forTable(tableId: string): Promise<Watched[]>;
  /** Inside the write's transaction, once the record is written: queues a run for each of `fired` whose automation is still there and on. Answers how many it queued. */
  enqueue(c: PoolClient, appId: string, fired: Fired[]): Promise<number>;
  /** After a write's transaction committed with runs queued. */
  queued(): void;
}

// server/src/automations/outbox.ts
export class Outbox implements WriteWatcher {
  constructor(pool: Pool);
  /** Called by `queued()`: the worker's `nudge`, once a worker is there. */
  onQueued: () => void;
}
```

- `Outbox.forTable`: `select id, trigger_kind, definition->'trigger'->'fieldIds' as field_ids, definition->'filter' as filter from core.automations where table_id = $1 and enabled and trigger_kind in ('added', 'changed', 'reaches') order by position, id`; `fieldIds` is the list when it is a list of text, else none.
- `Outbox.enqueue` is one statement: the automations are held `for key share` (so one being deleted is waited for and then left out, and none can be deleted before the write commits), and a run is inserted for each that is still there and on, in the order given:

```sql
with live as (select id from core.automations where id = any($1::uuid[]) and enabled for key share)
insert into core.automation_runs (automation_id, app_id, record_id, event, judged, depth, cause_run_id, status, note, finished_at)
select f.automation_id, $2, f.record_id, f.event, f.judged, f.depth, f.cause_run_id,
       case when f.depth > $9 then 'stopped' else 'queued' end,
       case when f.depth > $9 then $10 end, case when f.depth > $9 then now() end
  from unnest($3::uuid[], $4::bigint[], $5::text[], $6::boolean[], $7::int[], $8::bigint[]) with ordinality
       as f(automation_id, record_id, event, judged, depth, cause_run_id, n)
  join live on live.id = f.automation_id
 order by f.n
```

  `$9` is `AUTOMATION_LIMITS.maxDepth` and `$10` `RUN_MESSAGES.tooDeep`: a run past the depth is written already stopped, so it is in the log and is never run. It answers the number of rows whose status is `queued`.
- **The store.** `StoreOptions` gains `watch?: WriteWatcher`; a store without one queues nothing and costs nothing. With one, `create` and `update` each do this (the private `watchFor`):
  1. **Before the transaction**, with the rest of what a write prepares: `watch.forTable(table.id)`. None: the write goes on exactly as today. Otherwise, under `automationContext(ctx.accountId, ctx.appId, <the first automation's id>)` and its own `view` decision (`decide`), the related tables (`related`), the account's time zone and today (`todayIn(timeZone, this.now())`): each automation's conditions are judged sound or not (`filterProblems(filter, { fields: table.fields, tables }, 'run')` finds nothing, and a `reaches` has at least one condition), and one **judging statement** is built over a choosing plan (`this.plan(…, { related, timeZone, only: <every field the sound conditions name> })`) and a `ValueLevel`:

     ```sql
     select (<filterSql of automation k>) as _m<k>, …
       from (select <level.select> from <table> as r<plan.from> where r.id = $n::bigint offset 0) as q
     ```

     one `_m<k>` for each sound automation that has conditions; none at all when no automation has conditions. It is never written by hand anywhere else: the conditions are `filterSql`'s, the values the read plan's.
  2. **In the transaction, an update only, before its `update` statement**, when any automation is a `changed` or a sound `reaches`: `select to_jsonb(r)::text as snap from <table> as r where r.id = $1::bigint and r.version = $2::integer [and <record filter>] for update`. No row: the update will match nothing, and nothing more is asked. The row is now held, so what the judging statement reads next is what the update replaces; when any automation is a sound `reaches`, the judging statement runs here for the verdicts before.
  3. **The write itself, and its files, as today.**
  4. **After it**: for an update with a `changed` automation, the columns that differ, compared by the database so a number is a number: `select array(select b.key from jsonb_each($1::jsonb) as b where b.value is distinct from (to_jsonb(r) -> b.key)) as changed from <table> as r where r.id = $2::bigint`, read as field ids through `columnName` for the table's fields that have a column (`hasColumn`). Then the judging statement for the verdicts after, when it has any `_m`. Then the runs: an automation **fires** when
     - `added`: the write is a create; and its conditions are met after (or it has none);
     - `changed`: the write is an update that changed a stored value of the record or carried a list of files for an attachment field; with `fieldIds`, one of them is among the fields that changed; and its conditions are met after (or it has none);
     - `reaches`: its conditions are met after, and, for an update, were not met before;
     - with conditions that are not sound, the same without the conditions, and `judged: false`.

     `watch.enqueue(c, ctx.appId, fired)` with `depth: 1` and `causeRunId: null` (Task 9 gives a run's own writes theirs).
  5. The read-back, as today. After the commit, `watch.queued()` when `enqueue` answered more than 0.
- Every statement the store adds runs inside `writeAndRead`'s transaction and under its `catch`, so a judging statement cut off by the time limit, or one that meets a design change, answers as the read-back does (`storeError`: `busy` or `not_found`) and the record is not written. `delete` is not watched: no trigger is set off by a delete.
- **Wiring.** `AppDeps` gains `outbox?: Outbox`; `buildApp` uses `deps.outbox ?? new Outbox(deps.pool)` and hands it to `registerRecordRoutes` and `registerFormRoutes`, whose `deps` gain `outbox: WriteWatcher` and whose stores become `new RecordStore(pool, authorize, { log: app.log, watch: deps.outbox })`. The stores of `server/src/files/routes.ts` and `server/src/reports/routes.ts` write no record and are not given one. `makeHarness` makes one `Outbox` for its pool, gives it to `buildApp`, and answers it as `Harness.outbox`. In `server/test/farm.ts` the store becomes `new RecordStore(h.pool, authorize, { now: () => NOW, watch: h.outbox })`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/automation-watch.test.ts
import type { AutomationInput } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { deleteAutomation } from '../src/automations/service.js';
import type { WriteWatcher } from '../src/records/watch.js';
import { RecordStore } from '../src/records/store.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { NOW, addNet, buildFarm, closeDone, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide } from './shop.js';

const makeHarness = trackHarnesses();
const TOO_DEEP = 'Not run: automations had already set each other off three deep, and a chain stops there.';
/** Every run queued so far, oldest first: its automation, record, event, status and depth. */
const runs = async (m: Farm) => (await m.h.pool.query<{ name: string; record: string; event: string; status: string; depth: number }>(
  `select a.name, r.record_id::text as record, r.event, r.status, r.depth from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`,
)).rows.map((r) => [r.name, r.record, r.event, r.status, r.depth]);
const names = async (m: Farm) => (await runs(m)).map((r) => r[0]);
const cond = (fieldId: string, op: string, value: unknown) => ({ match: 'all' as const, conditions: [{ fieldId, op, value }] }) as AutomationInput['filter'];
const setTitle = (m: Farm): AutomationInput['actions'] => [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'x' } }] }];
const load = (m: Farm, gross: string | null, unit: string | null = m.r.north.id) =>
  m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T', ...(unit ? { [m.f.unit]: unit } : {}), ...(gross ? { [m.f.gross]: gross, [m.f.tare]: '30000' } : {}) });

test('a load added queues a run for each automation of its table that is on and whose conditions it meets, in the app\'s order, and in the save\'s own transaction', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Another table', { trigger: { kind: 'added' }, actions: setTitle(m) });
  await m.automate(m.loads, 'Big loads', { ...addNet(m), filter: cond(m.f.net, 'gt', '40000') });   // a condition on a formula
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.automate(m.loads, 'Turned off', { ...addNet(m), enabled: false });
  await m.automate(m.loads, 'On change', { ...addNet(m), trigger: { kind: 'changed', fieldIds: [] } });
  const big = await load(m, '80000.1');
  expect(await runs(m)).toEqual([['Big loads', big.id, 'added', 'queued', 1], ['Add net', big.id, 'added', 'queued', 1]]);
  const small = await load(m, '50000');
  expect((await runs(m)).slice(2)).toEqual([['Add net', small.id, 'added', 'queued', 1]]);
  // A save that is refused queues nothing.
  await expect(m.store.create(m.ctx, m.loads, { [m.f.unit]: '999999' })).rejects.toMatchObject({ code: 'invalid', fields: { [m.f.unit]: 'That record no longer exists' } });
  await expect(m.store.create(m.ctx, m.loads, { [m.f.gross]: 'heavy' })).rejects.toMatchObject({ code: 'invalid' });
  expect(await runs(m)).toHaveLength(3);
  // The run and the record are one transaction: when queueing fails after its insert, neither is there.
  const failing: WriteWatcher = { forTable: (id) => m.h.outbox.forTable(id), queued: () => undefined,
    enqueue: async (c, appId, fired) => { await m.h.outbox.enqueue(c, appId, fired); throw Object.assign(new Error('cut off'), { code: '57014' }); } };
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: failing });
  await expect(store.create(m.ctx, m.loads, { [m.f.ticket]: 'lost', [m.f.unit]: m.r.north.id })).rejects.toMatchObject({ code: 'busy' });
  expect([(await m.store.list(m.ctx, m.loads, {})).items.map((r) => r.values[m.f.ticket]), (await runs(m)).length]).toEqual([['T', 'T'], 3]);
});

test('changed: a save that changes nothing sets nothing off, a chosen field must be among those that changed, and a stale save or a delete queues nothing', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: setTitle(m) });
  await m.automate(m.orders, 'Hours or due', { trigger: { kind: 'changed', fieldIds: [m.f.hours, m.f.due] }, actions: setTitle(m) });
  await m.automate(m.orders, 'Hours, when waiting', { trigger: { kind: 'changed', fieldIds: [m.f.hours] }, filter: cond(m.f.status, 'is', 'Waiting'), actions: setTitle(m) });
  let order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.hours]: '1.5', [m.f.status]: 'Open' });
  expect(await runs(m)).toEqual([]);                                                 // an add is not a change
  const save = async (values: Record<string, unknown>) => { order = await m.store.update(m.ctx, m.orders, order.id, order.version, values); };
  const since = async (n: number) => (await names(m)).slice(n);
  await save({ [m.f.title]: 'Hydraulic leak' });
  expect(await since(0)).toEqual(['Any change']);
  await save({ [m.f.hours]: '2' });
  expect(await since(1)).toEqual(['Any change', 'Hours or due']);                     // not waiting
  // The same values again, the number written another way: the record is saved, and nothing changed.
  const before = order.version;
  await save({ [m.f.title]: 'Hydraulic leak', [m.f.hours]: '2.000', [m.f.status]: 'Open' });
  expect([order.version, await since(3)]).toEqual([before + 1, []]);
  await save({ [m.f.status]: 'Waiting', [m.f.hours]: '3' });
  expect(await since(3)).toEqual(['Any change', 'Hours or due', 'Hours, when waiting']);
  await save({ [m.f.due]: '2026-12-01' });
  expect(await since(6)).toEqual(['Any change', 'Hours or due']);
  await expect(m.store.update(m.ctx, m.orders, order.id, order.version - 1, { [m.f.hours]: '9' })).rejects.toMatchObject({ code: 'conflict' });
  await m.store.delete(m.ctx, m.orders, order.id);
  expect(await runs(m)).toHaveLength(8);
});

test('reaches: it runs when a record comes to meet the conditions, by a change or by being added already meeting them, and not while it goes on meeting them', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished', closeDone(m));
  await m.automate(m.orders, 'Costly', { trigger: { kind: 'reaches' }, filter: cond(m.f.total, 'gt', '500'), actions: setTitle(m) });   // Total is Hours times 95
  let order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Open', [m.f.hours]: '1' });
  expect(await runs(m)).toEqual([]);
  const save = async (values: Record<string, unknown>) => { order = await m.store.update(m.ctx, m.orders, order.id, order.version, values); };
  await save({ [m.f.status]: 'Done' });
  await save({ [m.f.title]: 'Still done' });                                          // it met them before this save too
  await save({ [m.f.status]: 'Open' });
  await save({ [m.f.status]: 'Done', [m.f.hours]: '6' });                             // meets both anew: 570 is more than 500
  await save({ [m.f.hours]: '7' });
  expect(await runs(m)).toEqual([['Close finished', order.id, 'reaches', 'queued', 1], ['Close finished', order.id, 'reaches', 'queued', 1], ['Costly', order.id, 'reaches', 'queued', 1]]);
  const done = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Already done', [m.f.status]: 'Done' });
  expect((await runs(m)).slice(3)).toEqual([['Close finished', done.id, 'reaches', 'queued', 1]]);
});

test('conditions are judged for the app, not for the person: a field a role hides from the person who saved, and a record their save puts out of their own sight, still set the automation off', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Done touched', { trigger: { kind: 'changed', fieldIds: [] }, filter: cond(m.f.status, 'is', 'Done'), actions: setTitle(m) });
  // Made, and set Done, by a store with no watcher, as if before the automation was there.
  const quiet = new RecordStore(m.h.pool, authorize, { now: () => NOW });
  const order = await quiet.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Done' });
  // This person's role hides Status and shows only records whose title is Leak. The limits are the person's: any other
  // context, the automation's own among them, is past them, as the owner's is.
  const role = byTable({ [m.orders.id]: { ...hide([m.f.status]), recordFilter: { sql: `${quoteIdent(columnName(m.f.title))} = ?`, params: ['Leak'] } } });
  const limited = new RecordStore(m.h.pool, (ctx, action, tableId) => (ctx.userId === m.ctx.userId ? role : authorize)(ctx, action, tableId), { now: () => NOW, watch: m.h.outbox });
  const touched = await limited.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '2' });
  expect(Object.hasOwn(touched.values, m.f.status)).toBe(false);
  expect(await runs(m)).toEqual([['Done touched', order.id, 'changed', 'queued', 1]]);
  // Their next save renames the record, which takes it out of their own sight; the automation still sees it.
  await limited.update(m.ctx, m.orders, order.id, touched.version, { [m.f.title]: 'Fixed' });
  expect(await runs(m)).toHaveLength(2);
});

test('a broken automation never fails a person\'s save: it is queued unjudged, to fail in the log', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Big loads', { ...addNet(m), filter: cond(m.f.net, 'gt', '40000') });
  await m.automate(m.loads, 'Add net', addNet(m));
  // Its condition names a field that is not there, as a definition damaged or outlived by its table would.
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{filter,conditions,0,fieldId}', '"00000000-0000-4000-8000-000000000000"') where id = $1`, [a.id]);
  const made = await load(m, '100');
  expect(made.values[m.f.ticket]).toBe('T');
  expect((await m.h.pool.query('select judged from core.automation_runs order by id')).rows.map((r) => r.judged)).toEqual([false, true]);
  expect(await names(m)).toEqual(['Big loads', 'Add net']);
});

test('an automation deleted, or turned off, while a save it would set off is under way is not queued, and the save goes through', async () => {
  const m = await buildFarm(makeHarness);
  const gone = await m.automate(m.loads, 'Going', addNet(m));
  const off = await m.automate(m.loads, 'Turning off', addNet(m));
  await m.automate(m.loads, 'Staying', addNet(m));
  // Between the save's first look at the table's automations and its transaction, one is deleted and one turned off.
  const racing: WriteWatcher = { enqueue: (c, appId, fired) => m.h.outbox.enqueue(c, appId, fired), queued: () => undefined,
    forTable: async (id) => {
      const found = await m.h.outbox.forTable(id);
      await deleteAutomation(m.h.pool, m.ctx, gone.id);
      await m.h.pool.query('update core.automations set enabled = false where id = $1', [off.id]);
      return found;
    } };
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: racing });
  const made = await store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-9', [m.f.unit]: m.r.north.id });
  expect([made.values[m.f.ticket], await runs(m)]).toEqual(['T-9', [['Staying', made.id, 'added', 'queued', 1]]]);
});

test('a run past three deep is written as stopped, with why; the watcher is told only when something was queued', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  let told = 0;
  m.h.outbox.onQueued = () => { told += 1; };
  await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'No automation here' });
  expect(told).toBe(0);
  const made = await load(m, '100');
  expect(told).toBe(1);
  const client = await m.h.pool.connect();
  try {
    const fired = [3, 4].map((depth) => ({ automationId: a.id, recordId: made.id, event: 'added' as const, judged: true, depth, causeRunId: null }));
    expect(await m.h.outbox.enqueue(client, m.appId, fired)).toBe(1);
  } finally {
    client.release();
  }
  expect((await m.h.pool.query('select depth, status, note, finished_at is not null as finished from core.automation_runs order by id')).rows).toEqual([
    { depth: 1, status: 'queued', note: null, finished: false }, { depth: 3, status: 'queued', note: null, finished: false },
    { depth: 4, status: 'stopped', note: TOO_DEEP, finished: true }]);
});

test('over HTTP a record saved on its page or through a form queues its runs, and nothing runs them until a test asks', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const post = (url: string, payload: object) => m.h.app.inject({ method: 'POST', url, headers: { cookie: m.cookie }, payload });
  const values = { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id, [m.f.gross]: '80000.1', [m.f.tare]: '30000' };
  expect((await post(`/api/tables/${m.loads.id}/records`, { values })).statusCode).toBe(201);
  const form = (await post(`/api/tables/${m.loads.id}/forms`, { name: 'Load entry', fields: [m.f.ticket, m.f.unit, m.f.gross, m.f.tare].map((fieldId) => ({ fieldId })) })).json();
  expect((await post(`/api/forms/${form.id}/records`, { values })).statusCode).toBe(201);
  expect((await runs(m)).map((r) => [r[0], r[2], r[3]])).toEqual([['Add net', 'added', 'queued'], ['Add net', 'added', 'queued']]);
  expect((await m.store.get(m.ctx, m.units, m.r.north.id)).values[m.f.inventory]).toBe(1000);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automation-watch`
Expected: FAIL, cannot find module `../src/records/watch.js`.

- [ ] **Step 3: Write `watch.ts` and `outbox.ts`; give the store its watcher; wire the outbox through `buildApp`, the two route files, the harness and the fixture**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. No existing test changes: a store made without a watcher (every store the earlier tests make themselves) does exactly what it did, and a save through a harness's routes on a table with no automation sends one statement more, which no test counts.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a record save judges its table's automations for the app and queues their runs in its own transaction"
```

---

### Task 9: What an automation reads and writes through the record store, once only

**Lane:** S

**Files:**
- Modify: `server/src/records/watch.ts` (`WriteCause`; two more methods of `WriteWatcher`), `server/src/automations/outbox.ts` (those two), `server/src/records/store.ts` (`readExact`, `matching`, `createFor`, `changeFor`, `NUMBER_TOO_LARGE`)
- Create: `server/test/automation-writes.test.ts`
- Test: `server/test/automation-writes.test.ts`

**Interfaces:**
- Consumes: Task 8; `rowToExport` (`server/src/records/readPlan.ts`); `ExportRecord` (`server/src/export/rows.ts`); `validateRecordInput`; `NUMBER_PATTERN`; `isUniqueViolation`; `AUTOMATION_MESSAGES`.
- Produces:

```ts
// server/src/records/watch.ts (added)
/** The run and the action that make a write: what the write is noted under, how deep its runs are, and the record its run is for. */
export interface WriteCause { runId: string; actionId: string; automationId: string; depth: number; forRecord: { tableId: string; recordId: string } | null }
export interface WriteWatcher {
  // … as in Task 8, and:
  /** The record an earlier delivery of the same action wrote, or null. Asked before the write. */
  applied(cause: WriteCause): Promise<{ tableId: string; recordId: string } | null>;
  /** Inside the write's transaction, as its last statement: notes that the action of `cause` wrote this record. A unique violation means another delivery got there first. */
  noteEffect(c: PoolClient, cause: WriteCause, wrote: { tableId: string; recordId: string }): Promise<void>;
}

// server/src/records/store.ts (added)
export const NUMBER_TOO_LARGE = 'That number is too large for this field';
/** What a once-only write answers: the record written and its name; `already` when an earlier delivery of the same action had written it (the name is then not read). */
export interface OnceWrite { id: string; label: string; already: boolean }
class RecordStore {
  /** The record with every value as the database gave it (`rowToExport`: a number is its decimal text, here without the zeros at the end of its fraction) and its name; not_found when it is gone or outside the caller's record filter. */
  readExact(ctx: AccessContext, table: TableDef, id: string): Promise<ExportRecord & { label: string }>;
  /** The ids of the records that pass `filter` and, with `on`, hold that day in that date field: in id order, at most `limit`. */
  matching(ctx: AccessContext, table: TableDef, body: { filter: Filter; on?: { fieldId: string; date: string } }, limit: number): Promise<string[]>;
  /** `create`, made once for the action of `cause`, queueing what it sets off one deeper than `cause`. */
  createFor(ctx: AccessContext, table: TableDef, input: Record<string, unknown>, cause: WriteCause): Promise<OnceWrite>;
  /**
   * A change with no version asked of it: `set` gives fields values, checked as `update` checks them; `add` moves number
   * fields by an amount of decimal text (below zero to decrease), an empty field counting as 0. Made once for the action
   * of `cause`, queueing what it sets off one deeper than `cause`.
   */
  changeFor(ctx: AccessContext, table: TableDef, id: string, change: { set: Record<string, unknown>; add: Record<string, string> }, cause: WriteCause): Promise<OnceWrite>;
}
```

- `Outbox.applied`: `select table_id, record_id::text as record_id from core.automation_effects where run_id = $1 and action_id = $2 and part = 0`. `Outbox.noteEffect`: `insert into core.automation_effects (run_id, action_id, part, table_id, record_id) values ($1, $2, 0, $3, $4)`.
- **Once only.** `createFor` and `changeFor` first ask `watch.applied(cause)`; a record found is answered `{ id, label: '', already: true }` and nothing is written. Otherwise the write runs as `create` and `update` do (the same validation, the same watching of Task 8), and the transaction's last statement is `watch.noteEffect`. When that statement meets the effect's primary key (`isUniqueViolation`, constraint `automation_effects_pkey`), another delivery of the same run committed first: the whole transaction is rolled back, the record it wrote and the runs it queued with it, and the answer is what `applied` now finds, `already: true`. A store with no watcher refuses both methods with a plain `Error`: a mistake of the caller.
- **What they queue.** Runs fired by these writes are queued with `depth: cause.depth + 1` and `causeRunId: cause.runId`. An automation is **not** fired by its own run's write to the record that run is for (`cause.automationId` is the automation, and `cause.forRecord` is this table and this record): an automation that changes its own record does not set itself off again. Every other automation of the table is fired as for a person's write.
- **`changeFor`.** `set` is checked by `validateRecordInput(fields, set, 'update', readOnlyFieldIds)`. `add` is checked beside it, each message under its field: the field must be one of the table the caller can see (`Unknown field`), a number field (`Enter a number`), not read-only (`You can't change this field`), not also in `set` (`AUTOMATION_MESSAGES.valueOnce`), and its amount must match `NUMBER_PATTERN` (`Enter a number`). In the transaction: first `select to_jsonb(r)::text as snap, (abs(coalesce(r.<column>, 0) + $n::numeric) >= 1000000000000000) as _o<i>, … from <table> as r where r.id = $1::bigint [and <record filter>] for update` (no row is `not_found`; any `_o<i>` true is `invalid` with `NUMBER_TOO_LARGE` under that field, and nothing is written); then one `update … set <column> = $v, …, <column> = coalesce(r.<column>, 0) + $n::numeric, …, version = version + 1, updated_at = now(), updated_by = $u where r.id = $1::bigint returning r.id::text as id`. The row is held from the first statement, so the sum that was checked is the sum that is written, and two runs adding to one record add one after the other. The snapshot is the one Task 8's watching compares with. A change with nothing in `set` or `add` writes nothing and answers the record as it is.
- **`readExact`** is `get` with `rowToExport` in place of `rowToDto` (the files filled the same way), each number without the zeros at the end of its fraction (`trimNumber` of `server/src/export/rows.ts`, so a number field's `1000.000000` reads `1000`), plus the row's `_label`. **`matching`** starts as a report read does: `filterProblems(body.filter, scope, 'run')`, and `on.fieldId` a field whose kind is date and `on.date` a day, else `invalid` with `AUTOMATION_MESSAGES.needsFixing` and each problem under its place (`filter.<n>`, or `trigger.fieldId`); a choosing plan over the fields named; a `ValueLevel`; `filterSql` of the conditions and, for `on`, `filterSql` of the one condition `{ fieldId, op: 'is', value: { date } }`, both required; `select q._rid::text as id from (<fenced level>) as q where <conditions> order by q._rid limit $n`. It runs under `storeError` with `AUTOMATION_MESSAGES.tooSlow` for a statement cut off.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/automation-writes.test.ts
import type { AutomationInput } from '@shortline/shared';
import { automationContext } from '../src/access/context.js';
import type { WriteCause } from '../src/records/watch.js';
import { qualified } from '../src/tenant/names.js';
import { addNet, buildFarm, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const TOO_LARGE = 'That number is too large for this field';
const refused = (p: Promise<unknown>, fields: Record<string, string>) => expect(p).rejects.toMatchObject({ code: 'invalid', fields });
const anyChange = (m: Farm): Pick<AutomationInput, 'trigger' | 'actions'> => ({ trigger: { kind: 'changed', fieldIds: [] },
  actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.unitName, source: { from: 'fixed', value: 'x' } }] }] });
/** A run of the automation that is being run now, for a record of its table, and the cause its first action writes under. */
async function running(m: Farm, automationId: string, forRecord: WriteCause['forRecord'] = null, depth = 1): Promise<WriteCause> {
  const { rows } = await m.h.pool.query<{ id: string }>(
    `insert into core.automation_runs (automation_id, app_id, record_id, event, depth, status, claimed_at) values ($1, $2, $3, 'added', $4, 'running', now()) returning id::text as id`,
    [automationId, m.appId, forRecord?.recordId ?? null, depth]);
  return { runId: rows[0]!.id, actionId: 'a1', automationId, depth, forRecord };
}
const inventory = async (m: Farm, id = m.r.north.id) => (await m.store.readExact(m.ctx, m.units, id)).values[m.f.inventory];
const queued = async (m: Farm) => (await m.h.pool.query(
  `select a.name, r.record_id::text as record, r.status, r.depth, r.cause_run_id::text as cause from core.automation_runs r join core.automations a on a.id = r.automation_id
    where r.status <> 'running' order by r.id`)).rows.map((r) => [r.name, r.record, r.status, r.depth, r.cause]);

test('a record is read exactly, and the records a schedule or a date runs for are found by the conditions and the day', async () => {
  const m = await buildFarm(makeHarness);
  const big = await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'Big', [m.f.inventory]: '123456789012345.123456' });
  const load = await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: big.id, [m.f.gross]: '80000.1', [m.f.tare]: '30000' });
  expect(await m.store.readExact(m.ctx, m.units, big.id)).toEqual({ id: big.id, label: 'Big', values: { [m.f.unitName]: 'Big', [m.f.inventory]: '123456789012345.123456' } });
  expect((await m.store.readExact(m.ctx, m.loads, load.id)).values).toMatchObject({ [m.f.unit]: { id: big.id, label: 'Big' }, [m.f.net]: '50000.1' });
  await expect(m.store.readExact(m.ctx, m.units, '999999')).rejects.toMatchObject({ code: 'not_found' });

  const order = (title: string, status: string, due: string | null) => m.store.create(m.ctx, m.orders, { [m.f.title]: title, [m.f.status]: status, ...(due ? { [m.f.due]: due } : {}) });
  const late = await order('Late', 'Open', '2026-12-09');
  const later = await order('Later', 'Waiting', '2026-12-01');
  await order('Done late', 'Done', '2026-12-09');
  const today = await order('Today', 'Open', '2026-12-10');
  await order('No date', 'Open', null);
  // Before today in the account's zone (10 December in Los Angeles at the tests' clock) and not done.
  const overdue = { match: 'all' as const, conditions: [{ fieldId: m.f.due, op: 'before' as const, value: { period: 'today' as const } }, { fieldId: m.f.status, op: 'isNot' as const, value: 'Done' }] };
  expect(await m.store.matching(m.ctx, m.orders, { filter: overdue }, 1000)).toEqual([late.id, later.id]);
  expect(await m.store.matching(m.ctx, m.orders, { filter: overdue }, 1)).toEqual([late.id]);
  const notDone = { match: 'any' as const, conditions: [{ fieldId: m.f.status, op: 'is' as const, value: 'Open' }, { fieldId: m.f.status, op: 'is' as const, value: 'Waiting' }] };
  expect(await m.store.matching(m.ctx, m.orders, { filter: notDone, on: { fieldId: m.f.due, date: '2026-12-10' } }, 1000)).toEqual([today.id]);
  expect(await m.store.matching(m.ctx, m.orders, { filter: { match: 'all', conditions: [] }, on: { fieldId: m.f.due, date: '2026-12-09' } }, 1000)).toHaveLength(2);
  await expect(m.store.matching(m.ctx, m.orders, { filter: { match: 'all', conditions: [{ fieldId: m.f.unit, op: 'is', value: 'x' }] } }, 10)).rejects.toMatchObject({
    code: 'invalid', message: 'This automation needs changing before it can run.', fields: { 'filter.0': 'Choose a field of this table' } });
  await expect(m.store.matching(m.ctx, m.orders, { filter: overdue, on: { fieldId: m.f.status, date: '2026-12-10' } }, 10)).rejects.toMatchObject({
    code: 'invalid', fields: { 'trigger.fieldId': 'Choose a field of this table that holds a date' } });
});

test('an action\'s write is made once however often its run is delivered: no second record, and no weight added twice', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const cause = await running(m, a.id);
  const change = { set: {}, add: { [m.f.inventory]: '50000.1' } };
  expect(await m.store.changeFor(auto, m.units, m.r.north.id, change, cause)).toEqual({ id: m.r.north.id, label: 'North 40', already: false });
  expect(await m.store.changeFor(auto, m.units, m.r.north.id, change, cause)).toEqual({ id: m.r.north.id, label: '', already: true });
  expect(await inventory(m)).toBe('51000.1');
  // The record carries the automation as who changed it, and its version went up once.
  const row = (await m.h.pool.query(`select updated_by, version from ${qualified(m.ctx.accountId, m.units.id)} where id = $1`, [m.r.north.id])).rows[0];
  expect([row.updated_by, row.version]).toEqual([a.id, 2]);
  const add = { ...cause, actionId: 'a2' };
  const first = await m.store.createFor(auto, m.units, { [m.f.unitName]: 'West 20' }, add);
  expect([first.label, first.already]).toEqual(['West 20', false]);
  expect(await m.store.createFor(auto, m.units, { [m.f.unitName]: 'West 20' }, add)).toEqual({ id: first.id, label: '', already: true });
  expect((await m.store.list(m.ctx, m.units, {})).items.map((r) => r.label)).toEqual(['North 40', 'South 80', 'West 20']);
});

test('two deliveries of one run racing, 20 times: the weight is added once and one record is added, and neither delivery fails', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  for (let round = 1; round <= 20; round++) {
    const cause = await running(m, a.id);
    const twice = await Promise.all([1, 2].map(() => m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '1' } }, cause)));
    expect(twice.map((w) => w.already).sort()).toEqual([false, true]);
    const added = await Promise.all([1, 2].map(() => m.store.createFor(auto, m.units, { [m.f.unitName]: `Unit ${round}` }, { ...cause, actionId: 'a2' })));
    expect([new Set(added.map((w) => w.id)).size, added.map((w) => w.already).sort()]).toEqual([1, [false, true]]);
  }
  expect(await inventory(m)).toBe('1020');
  expect((await m.store.list(m.ctx, m.units, { limit: 100 })).items).toHaveLength(22);
});

test('an amount is added in the database: exact, one after another under 20 runs at once, from nothing as from zero, and refused past what a number field holds', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const add = async (amount: string, id = m.r.north.id, field = m.f.inventory) => m.store.changeFor(auto, m.units, id, { set: {}, add: { [field]: amount } }, await running(m, a.id));
  await Promise.all(Array.from({ length: 20 }, () => add('0.000001')));
  expect(await inventory(m)).toBe('1000.00002');
  await add('-0.00002');
  await add('50000.1', m.r.south.id);                                                // South 80 has no inventory yet
  expect([await inventory(m), await inventory(m, m.r.south.id)]).toEqual(['1000', '50000.1']);
  await refused(add('999999999999999'), { [m.f.inventory]: TOO_LARGE });
  for (const junk of ['abc', '1e3', '', '1.1234567']) await refused(add(junk), { [m.f.inventory]: 'Enter a number' });
  await refused(add('1', m.r.north.id, m.f.unitName), { [m.f.unitName]: 'Enter a number' });
  await refused(add('1', m.r.north.id, m.f.ticket), { [m.f.ticket]: 'Unknown field' });
  await refused(m.store.changeFor(auto, m.units, m.r.north.id, { set: { [m.f.inventory]: '5' }, add: { [m.f.inventory]: '1' } }, await running(m, a.id)),
    { [m.f.inventory]: 'A field can be set only once' });
  await expect(add('1', '999999')).rejects.toMatchObject({ code: 'not_found' });
  expect(await inventory(m)).toBe('1000');
});

test('a write an automation makes is checked as a person\'s is', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const auto = automationContext(m.ctx.accountId, m.appId, a.id);
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak' });
  const set = async (values: Record<string, unknown>) => m.store.changeFor(auto, m.orders, order.id, { set: values, add: {} }, await running(m, a.id));
  await refused(set({ [m.f.status]: 'Finished' }), { [m.f.status]: 'Pick one of the listed choices' });
  await refused(set({ [m.f.machine]: '999999' }), { [m.f.machine]: 'That record no longer exists' });
  await refused(set({ [m.f.total]: '5' }), { [m.f.total]: 'This field is calculated' });
  await refused(set({ [m.f.due]: '2026-02-30' }), { [m.f.due]: 'Enter a real date' });
  await refused(m.store.createFor(auto, m.history, { [m.f.hCost]: '5' }, await running(m, a.id)), { [m.f.hMachine]: 'This field is required' });
  expect((await set({ [m.f.status]: 'Done', [m.f.machine]: m.r.jd.id })).label).toBe('Leak');
  expect((await m.store.get(m.ctx, m.orders, order.id)).values).toMatchObject({ [m.f.status]: 'Done', [m.f.machine]: { id: m.r.jd.id, label: 'JD 8245R' } });
  // Nothing to change: nothing is written, and the record is answered as it is.
  const before = (await m.store.get(m.ctx, m.orders, order.id)).version;
  expect(await set({})).toMatchObject({ id: order.id, label: 'Leak', already: false });
  expect((await m.store.get(m.ctx, m.orders, order.id)).version).toBe(before);
});

test('a write made by a run queues what it sets off one deeper, and not the automation that made it for its own record', async () => {
  const m = await buildFarm(makeHarness);
  const own = await m.automate(m.units, 'Own', anyChange(m));
  await m.automate(m.units, 'Other', anyChange(m));
  const auto = automationContext(m.ctx.accountId, m.appId, own.id);
  const north = { tableId: m.units.id, recordId: m.r.north.id };
  // Own's run for North 40 changes North 40: Other is set off, Own is not.
  const cause = await running(m, own.id, north);
  await m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '1' } }, cause);
  expect(await queued(m)).toEqual([['Other', m.r.north.id, 'queued', 2, cause.runId]]);
  // The same run changes another record: that is a change like any other, and sets both off.
  await m.store.changeFor(auto, m.units, m.r.south.id, { set: {}, add: { [m.f.inventory]: '1' } }, { ...cause, actionId: 'a2' });
  expect((await queued(m)).slice(1)).toEqual([['Own', m.r.south.id, 'queued', 2, cause.runId], ['Other', m.r.south.id, 'queued', 2, cause.runId]]);
  // A run three deep: what its write sets off is written as stopped.
  const deep = await running(m, own.id, north, 3);
  await m.store.changeFor(auto, m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '1' } }, deep);
  expect((await queued(m)).slice(3)).toEqual([['Other', m.r.north.id, 'stopped', 4, deep.runId]]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automation-writes`
Expected: FAIL, `m.store.readExact is not a function`.

- [ ] **Step 3: Extend `WriteWatcher` and `Outbox`; write `readExact`, `matching`, `createFor` and `changeFor`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the record store reads a record exactly, finds the records conditions name, and adds or changes a record once for a run's action, amounts added in the database"
```

---

### Task 10: The worker: claiming a run, running its actions, writing its result

**Lane:** S

**Files:**
- Create: `server/src/automations/worker.ts`, `server/src/automations/run.ts`, `server/test/automation-runs.test.ts`
- Modify: `server/test/harness.ts` (`Harness.worker`, `HarnessOptions.now`), `server/test/farm.ts` (`buildFarm` gives the harness the tests' clock)
- Test: `server/test/automation-runs.test.ts`

**Interfaces:**
- Consumes: Tasks 8 and 9; `checkAutomation`, `automationPlace`, `roundPlaces`, `runWords`, `RUN_MESSAGES`, `AUTOMATION_LIMITS`, `StoredAutomation` (`@shortline/shared/automations`); `cellOf` (`server/src/export/rows.ts`); `fieldValueKind`; `getTable`, `getTables`; `listTables`; `automationContext`; `accountTimeZone`, `todayIn`; `Mailer`.
- Produces:

```ts
// server/src/automations/worker.ts
export interface RunLog extends StoreLog { error(details: { runId: string; err: unknown }, message: string): void }
export interface WorkerDeps { pool: Pool; store: RecordStore; mailer: Mailer; log: RunLog; now?: () => Date }
/** A run as the worker takes it: `outcomes` are those an earlier try wrote. */
export interface ClaimedRun {
  id: string; automationId: string; recordId: string | null; event: TriggerKind; dueKey: string | null; depth: number;
  attempts: number; judged: boolean; outcomes: RunOutcome[];
}
/** Takes the oldest run that is waiting and due, or was left running more than `AUTOMATION_LIMITS.claimMinutes` ago; null when there is none. */
export async function claimNext(pool: Pool): Promise<ClaimedRun | null>;
export class Worker {
  constructor(deps: WorkerDeps);
  /** Whether `start` was called and `stop` was not. */
  readonly started: boolean;
  /** Takes and runs runs one after another until none is left to take; answers how many it ran. A call while a pass is going joins that pass. */
  drain(): Promise<number>;
  /** Takes and runs one run; false when there was none to take. `drain` is a loop of it. */
  runNext(): Promise<boolean>;
  /** A run was queued in this process: a pass starts now, unless one is going or the worker is not started. */
  nudge(): void;
  /** A pass every `pollMs` (5,000 unless given), for runs another process queued and runs waiting to be tried again. The timer never keeps the process up. */
  start(pollMs?: number): void;
  /** No pass starts by itself any more; resolves once the run in progress, if any, has its result written. */
  stop(): Promise<void>;
}

// server/src/automations/run.ts
/** Runs one claimed run to its result, which it writes. It never throws: what goes wrong is the run's result. */
export async function runClaimed(deps: WorkerDeps, run: ClaimedRun): Promise<void>;
```

- **Claiming** is one statement in a transaction of its own, so no lock is held while a run's actions run:

```sql
update core.automation_runs set status = 'running', claimed_at = now(), attempts = attempts + 1
 where id = (select id from core.automation_runs
              where (status = 'queued' and run_after <= now())
                 or (status = 'running' and claimed_at < now() - make_interval(mins => $1))
              order by id limit 1 for update skip locked)
returning id::text as id, automation_id, record_id::text as record_id, event, due_key, depth, attempts, judged, outcomes
```

  Two workers never take one run (`skip locked`); a run a stopped server left `running` is taken again ten minutes after it was claimed, and what it had done is not done twice (Task 9). Runs are taken in the order they were queued; one process runs one run at a time.
- **`runClaimed`**, in order; "stopped" and "failed" each end the run with that status and the words as its `note`:
  1. The automation: `select a.app_id, a.table_id, a.name, a.enabled, a.definition, p.account_id, p.name as app_name, c.name as account_name from core.automations a join core.apps p on p.id = a.app_id join core.accounts c on c.id = p.account_id where a.id = $1`. Gone: nothing to write (its runs went with it). Not on: stopped, `RUN_MESSAGES.off`.
  2. Its table and the app's tables (`listTables`); `checkAutomation(definition, table, tables, 'run')`. A table that is gone, or problems: failed, `AUTOMATION_MESSAGES.needsFixing` followed by each problem as ` <automationPlace(key)>: <message>.` in the check's order.
  3. With a record: `store.readExact(auto, table, recordId)` under `auto = automationContext(accountId, appId, automationId)`. `not_found`: stopped, `RUN_MESSAGES.recordGone`. (A run with no record is a schedule's or a date's own; Task 16 runs it.)
  4. Each action in order, under `cause = { runId, actionId: action.id, automationId, depth: run.depth, forRecord: <the run's table and record, or null> }`. An action whose id has a `done` outcome among the run's stored outcomes is not run again and keeps that outcome. An action that fails ends the run as failed with its outcome; the actions after it are not run and have no outcome.
     - **`update`**: the target is the run's record, or the record its link field holds (`{ id }` of the exact value; none: failed, `runWords.linkEmpty(<link field's name>)`). Each setting gives one entry of `set` or `add` and one part of the words: a typed value as it is (a link as its id), `runWords.set(name, <the value as text, null for none>)`; a field of the record by the target's type (text: the value's shown text, `cellOf`'s; number: `roundPlaces` of its decimal text; date, yes or no and choice: the value; link: the linked record's id), `runWords.set`; today: `todayIn(timeZone, now())`; an increase or a decrease: the amount is `roundPlaces` of the source's decimal text, its sign turned for a decrease, in `add`, `runWords.stepped(name, kind, <amount without its sign>)`, and an empty source gives no entry and the part `runWords.leftAsIs(name, <source's name>)`. Then `store.changeFor(auto, target table, target id, { set, add }, cause)`; the outcome is `runWords.changed(<table name>, <its label>, parts)`, or `RUN_MESSAGES.alreadyDone` when it answers `already`.
     - **`add`**: the same settings as `set` only; `store.createFor(auto, target table, set, cause)`; `runWords.added(<table name>, <label>)`.
     - **`email`**: Task 15. Until then an email action fails as an unexpected error does.
     - What the store refuses is the action's failure in its own words: `invalid` with field messages is `runWords.notChanged` or `runWords.notAdded` with each `[<field's name>, <message>]` (a message with no field of the table goes in as it is); `not_found` is `The record to change no longer exists.` (`runWords.targetGone`); any other refusal is its message.
     - `busy` (a statement cut off, a clash with a design change) is not a failure yet: the run goes back to `queued` with `run_after = now() + make_interval(secs => 30 * attempts)`, the outcomes of the actions done so far kept; once `attempts` has reached `AUTOMATION_LIMITS.busyTries` it fails with the store's own busy words.
     - Anything else thrown (a fault of the code, a broken connection): failed, `RUN_MESSAGES.unexpected`, and `log.error({ runId, err }, 'automation run failed unexpectedly')`.
  5. The result: `update core.automation_runs set status = $2, note = $3, outcomes = $4::jsonb, finished_at = now(), claimed_at = null where id = $1 and status = 'running'`. Then, as a statement of its own (never in one transaction with the run's row): a run that is `done` sets its automation's `failed_in_a_row` to 0; a run that `failed` runs `update core.automations set failed_in_a_row = failed_in_a_row + 1, off_reason = case when enabled and failed_in_a_row + 1 >= $2 then 'failures' else off_reason end, enabled = enabled and failed_in_a_row + 1 < $2 where id = $1`. A stopped run, and one put back to wait, count as neither.
- **The harness.** `HarnessOptions` gains `now?: () => Date`; `makeHarness` builds `worker = new Worker({ pool, mailer, now, log, store: new RecordStore(pool, authorize, { watch: outbox, now }) })` with a log that keeps nothing, never calls `start`, and answers it as `Harness.worker`. `buildFarm` passes `{ now: () => NOW, ...opts }` to `make`, so the worker's clock is the tests'.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/automation-runs.test.ts
import type { AutomationInput, RunOutcome } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { automationContext } from '../src/access/context.js';
import { Worker, claimNext } from '../src/automations/worker.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { NOW, addNet, buildFarm, closeDone, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const TOO_SLOW = 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.';
/** Every run, oldest first: its automation, status, note and what each action did. */
const log = async (m: Farm) => (await m.h.pool.query<{ name: string; status: string; note: string | null; outcomes: RunOutcome[]; depth: number }>(
  `select a.name, r.status, r.note, r.outcomes, r.depth from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id`,
)).rows.map((r) => [r.name, r.status, r.note, r.outcomes.map((o) => `${o.status}: ${o.text}`)]);
const state = async (m: Farm, id: string) => (await m.h.pool.query('select enabled, off_reason, failed_in_a_row from core.automations where id = $1', [id])).rows[0];
const exact = async (m: Farm, table: Farm['units'], id: string, fieldId: string) => (await m.store.readExact(m.ctx, table, id)).values[fieldId];
const load = (m: Farm, gross: string | null, unit: string | null = m.r.north.id) =>
  m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', ...(unit ? { [m.f.unit]: unit } : {}), ...(gross ? { [m.f.gross]: gross, [m.f.tare]: '30000' } : {}) });
const fixed = (fieldId: string, value: string): AutomationInput['actions'][number] =>
  ({ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId, source: { from: 'fixed', value } }] });

test('a load added: its farm unit\'s inventory is increased by its net, exactly, and the run says so', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net to inventory', addNet(m));
  await load(m, '80000.1');
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1000');          // nothing has run yet
  expect(await m.h.worker.drain()).toBe(1);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('51000.1');
  expect(await log(m)).toEqual([['Add net to inventory', 'done', null, ['done: Changed North 40 in Farm Units: Inventory increased by 50000.1.']]]);
  expect(await state(m, a.id)).toEqual({ enabled: true, off_reason: null, failed_in_a_row: 0 });
  // A load with no weights yet: there is nothing to add, which is said and is not a failure.
  await load(m, null);
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Add net to inventory', 'done', null, ['done: Changed North 40 in Farm Units: Inventory left as it is, since Net is empty.']]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('51000.1');
  expect(await m.h.worker.drain()).toBe(0);
});

test('a work order that comes to be Done is closed today, in the account\'s time zone, and written into Service History with its machine and total', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Close finished work orders', closeDone(m));
  await m.automate(m.orders, 'Any change', { trigger: { kind: 'changed', fieldIds: [] }, actions: [fixed(m.f.foreman, 'seen@example.com')] });
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Hydraulic leak', [m.f.machine]: m.r.jd.id, [m.f.status]: 'Open', [m.f.hours]: '6' });
  await m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.status]: 'Done' });
  await m.h.worker.drain();
  const closed = await m.store.get(m.ctx, m.orders, order.id);
  expect(closed.values).toMatchObject({ [m.f.closedOn]: '2026-12-10', [m.f.status]: 'Done', [m.f.foreman]: 'seen@example.com' });
  const history = (await m.store.list(m.ctx, m.history, {})).items;
  expect(history.map((r) => [r.values[m.f.hMachine], r.values[m.f.hCost]])).toEqual([[{ id: m.r.jd.id, label: 'JD 8245R' }, 570]]);
  // The person's save set both automations off. Closing the record set Any change off once more, one deeper, and not Close finished again.
  expect(await log(m)).toEqual([
    ['Close finished work orders', 'done', null, ['done: Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.', 'done: Added 570 to Service History.']],
    ['Any change', 'done', null, ['done: Changed Hydraulic leak in Work Orders: Foreman email set to seen@example.com.']],
    ['Any change', 'done', null, ['done: Changed Hydraulic leak in Work Orders: Foreman email set to seen@example.com.']],
  ]);
  expect((await m.h.pool.query('select depth from core.automation_runs order by id')).rows.map((r) => r.depth)).toEqual([1, 1, 2]);
});

test('an action that cannot be done fails in plain words, and the actions after it are not run', async () => {
  const m = await buildFarm(makeHarness);
  const two = { ...addNet(m), actions: [...addNet(m).actions, { id: '', kind: 'add' as const, tableId: m.units.id, values: [{ fieldId: m.f.unitName, source: { from: 'field' as const, fieldId: m.f.ticket } }] }] };
  const a = await m.automate(m.loads, 'Add net', two);
  // The load's Farm unit is empty: there is no record to change.
  await load(m, '80000', null);
  await m.h.worker.drain();
  expect(await log(m)).toEqual([['Add net', 'failed', null, ['failed: Farm unit is empty on this record, so there was no record to change.']]]);
  expect([(await state(m, a.id)).failed_in_a_row, (await m.store.list(m.ctx, m.units, {})).items.length]).toEqual([1, 2]);
  // A sum past what a number field holds.
  const full = await m.store.create(m.ctx, m.units, { [m.f.unitName]: 'Full', [m.f.inventory]: '999999999999999' });
  await load(m, '80000', full.id);
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Add net', 'failed', null, ['failed: Not changed in Farm Units. Inventory: That number is too large for this field.']]);
  // A field the target table requires, copied from a field that is empty on this record.
  await m.automate(m.orders, 'Close finished', closeDone(m));
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'No machine', [m.f.status]: 'Done' });
  await m.h.worker.drain();
  expect((await log(m))[2]).toEqual(['Close finished', 'failed', null, [
    'done: Changed No machine in Work Orders: Closed on set to 2026-12-10.', 'failed: Not added to Service History. Machine: This field is required.']]);
  // A copied number with more places than a number field keeps is rounded as the database would round it.
  const third = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Third', type: 'formula', config: { expression: '[Hours] / 3' } })).id;
  await m.reload();
  await m.automate(m.orders, 'Copy third', { trigger: { kind: 'changed', fieldIds: [m.f.hours] },
    actions: [{ id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }, { fieldId: m.f.hCost, source: { from: 'field', fieldId: third } }] }] });
  const order = await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Thirds', [m.f.hours]: '1' });
  await m.store.update(m.ctx, m.orders, order.id, order.version, { [m.f.hours]: '2' });
  await m.h.worker.drain();
  const added = (await m.store.list(m.ctx, m.history, {})).items.at(-1)!;
  expect(await exact(m, m.history, added.id, m.f.hCost)).toBe('0.666667');
});

test('twenty failed runs in a row turn an automation off, saying why; a run that is done starts the count again', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  for (let n = 0; n < 19; n++) await load(m, '100', null);
  await m.h.worker.drain();
  expect(await state(m, a.id)).toEqual({ enabled: true, off_reason: null, failed_in_a_row: 19 });
  await load(m, '100');
  await m.h.worker.drain();
  expect((await state(m, a.id)).failed_in_a_row).toBe(0);
  for (let n = 0; n < 20; n++) await load(m, '100', null);
  await m.h.worker.drain();
  expect(await state(m, a.id)).toEqual({ enabled: false, off_reason: 'failures', failed_in_a_row: 20 });
  // Off, it is set off by nothing; a run queued before it went off says so and is not a failure.
  await load(m, '100');
  expect(await m.h.worker.drain()).toBe(0);
  await m.h.pool.query('update core.automations set enabled = true where id = $1', [a.id]);
  await load(m, '100');
  await m.h.pool.query('update core.automations set enabled = false where id = $1', [a.id]);
  await m.h.worker.drain();
  expect((await log(m)).at(-1)).toEqual(['Add net', 'stopped', 'Not run: the automation was turned off before this could run.', []]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(20);
});

test('a run whose record is gone is stopped; one whose automation no longer fits its table fails saying which part', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const gone = await load(m, '100');
  await m.store.delete(m.ctx, m.loads, gone.id);
  await m.h.worker.drain();
  expect(await log(m)).toEqual([['Add net', 'stopped', 'Not run: the record it was for no longer exists.', []]]);
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{actions,0,values,0,fieldId}', to_jsonb($2::text)) where id = $1`, [a.id, m.f.net]);
  await load(m, '100');
  await m.h.worker.drain();
  expect((await log(m))[1]).toEqual(['Add net', 'failed', 'This automation needs changing before it can run. Action 1, field 1: Choose a field that can be given a value.', []]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(1);
});

test('a run left running by a server that stopped is taken again after ten minutes, and what it had done is not done twice', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  const made = await load(m, '80000.1');
  // The first delivery: claimed, its one action's write committed, and then the server stopped before the result was written.
  const run = (await claimNext(m.h.pool))!;
  const stored = (await m.h.pool.query('select definition from core.automations where id = $1', [a.id])).rows[0].definition;
  await m.store.changeFor(automationContext(m.ctx.accountId, m.appId, a.id), m.units, m.r.north.id, { set: {}, add: { [m.f.inventory]: '50000.1' } },
    { runId: run.id, actionId: stored.actions[0].id, automationId: a.id, depth: 1, forRecord: { tableId: m.loads.id, recordId: made.id } });
  expect([run.attempts, await m.h.worker.drain()]).toEqual([1, 0]);                    // claimed a moment ago: it is left alone
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '9 minutes'`);
  expect(await m.h.worker.drain()).toBe(0);
  await m.h.pool.query(`update core.automation_runs set claimed_at = now() - interval '11 minutes'`);
  expect(await m.h.worker.drain()).toBe(1);
  expect(await log(m)).toEqual([['Add net', 'done', null, ['done: Already done on an earlier try.']]]);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('51000.1');
});

test('two workers at once, 40 runs: each run is run once', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  for (let n = 0; n < 40; n++) await load(m, '30001');
  const second = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined },
    store: new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  const ran = await Promise.all([m.h.worker.drain(), second.drain()]);
  expect(ran[0]! + ran[1]!).toBe(40);
  expect(await exact(m, m.units, m.r.north.id, m.f.inventory)).toBe('1040');
  expect((await log(m)).every((r) => r[1] === 'done')).toBe(true);
});

test('two automations that set each other off stop three deep, and the fourth is in the log as stopped', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Order to history', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }] }] });
  await m.automate(m.history, 'History to order', { trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'add', tableId: m.orders.id, values: [{ fieldId: m.f.title, source: { from: 'fixed', value: 'Again' } }] }] });
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'First' });
  expect(await m.h.worker.drain()).toBe(3);
  expect((await m.h.pool.query('select a.name, r.status, r.depth, r.note from core.automation_runs r join core.automations a on a.id = r.automation_id order by r.id')).rows).toEqual([
    { name: 'Order to history', status: 'done', depth: 1, note: null }, { name: 'History to order', status: 'done', depth: 2, note: null },
    { name: 'Order to history', status: 'done', depth: 3, note: null },
    { name: 'History to order', status: 'stopped', depth: 4, note: 'Not run: automations had already set each other off three deep, and a chain stops there.' }]);
  expect([(await m.store.list(m.ctx, m.orders, {})).items.length, (await m.store.list(m.ctx, m.history, {})).items.length]).toEqual([2, 2]);
});

test('a run that meets a busy database waits and is tried again, three times in all; a fault of the code fails it in plain words and is logged', async () => {
  const m = await buildFarm(makeHarness, { statementTimeoutMs: 300 });
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await load(m, '100');
  const holder = await m.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(m.ctx.accountId, m.units.id)} in access exclusive mode`);
    for (const tries of [1, 2]) {
      expect(await m.h.worker.drain()).toBe(1);
      const row = (await m.h.pool.query(`select status, attempts, run_after > now() as waits, outcomes from core.automation_runs`)).rows[0];
      expect(row).toEqual({ status: 'queued', attempts: tries, waits: true, outcomes: [] });
      expect(await m.h.worker.drain()).toBe(0);                                        // not due yet
      await m.h.pool.query('update core.automation_runs set run_after = now()');
    }
    await m.h.worker.drain();
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(await log(m)).toEqual([['Add net', 'failed', null, [`failed: ${TOO_SLOW}`]]]);
  expect((await state(m, a.id)).failed_in_a_row).toBe(1);

  const errors: unknown[][] = [];
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  store.changeFor = () => Promise.reject(new TypeError('boom'));
  const faulty = new Worker({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, store, log: { warn: () => undefined, error: (...args) => { errors.push(args); } } });
  await load(m, '100');
  await faulty.drain();
  expect((await log(m))[1]).toEqual(['Add net', 'failed', 'Something went wrong running this. Run it again.', []]);
  expect(errors).toEqual([[{ runId: expect.any(String), err: expect.any(TypeError) }, 'automation run failed unexpectedly']]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automation-runs`
Expected: FAIL, cannot find module `../src/automations/worker.js`.

- [ ] **Step 3: Write `worker.ts` and `run.ts`; give the harness its worker and its clock**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a worker takes queued runs, changes and adds records for them once, and writes what each action did; twenty failures in a row turn an automation off"
```

---

### Task 11: The run log's routes, Run again, and the worker in the server process

**Lane:** S

**Files:**
- Create: `server/src/automations/log.ts`, `server/src/automations/start.ts`, `server/test/automation-log.test.ts`
- Modify: `server/src/automations/routes.ts` (two routes and the dev route), `server/src/app.ts` (`AppDeps.worker`), `server/src/main.ts`, `server/src/shutdown.ts` (`ShutdownParts.others`), `server/test/harness.ts` (its worker is given to `buildApp`)
- Test: `server/test/automation-log.test.ts`, `server/test/shutdown.test.ts` (one test added)

**Interfaces:**
- Consumes: Tasks 3, 8 and 10; `wallClock`, `RUN_MESSAGES`, `AUTOMATION_LIMITS`; `isRecordId`; `getTables`; `RecordStore.getMany`.
- Produces:

```ts
// server/src/automations/log.ts
export async function appIdOfRun(pool: Pool, runId: string, log?: StoreLog): Promise<string | null>;
/** A page of the app's run log, newest first; `query` as the route's query string gave it. */
export async function listRuns(pool: Pool, store: RecordStore, ctx: AccessContext, query: { automation?: unknown; result?: unknown; before?: unknown }): Promise<RunPage>;
/** Sets a failed run to be run again, as it is: what it had done stays done. */
export async function runAgain(pool: Pool, store: RecordStore, ctx: AccessContext, runId: string): Promise<RunEntry>;

// server/src/automations/start.ts
export interface Automations { outbox: Outbox; worker: Worker; start(): void; stop(): Promise<void> }
/** The automations' parts of one server process: the outbox the routes' stores are given and the worker, tied together. `start` starts the worker's passes; `stop` ends them and waits for the run in progress. */
export function makeAutomations(deps: { pool: Pool; mailer: Mailer; log: RunLog; now?: () => Date }): Automations;

// server/src/shutdown.ts
export interface ShutdownParts {
  // … as it is, and:
  /** Other work of the process, each stopped with the sweeper and the server and waited for before the pool is ended; `what` names it in the log. */
  others?: { what: string; stop(): Promise<void> }[];
}
```

- **`listRuns`** needs `requireDesign(ctx, null)`. `automation`, when given, must be the id of an automation of the app; `result` one of `done`, `failed`, `stopped`, `waiting`; `before` a run id (`isRecordId`): anything else is `invalid` with `RUN_MESSAGES.filter`, before any statement but the automation's lookup. One statement reads 51 rows: `… from core.automation_runs r join core.automations a on a.id = r.automation_id where r.app_id = $1 [and r.automation_id = $2] [and r.status = any($3::text[])] [and r.id < $4::bigint] order by r.id desc limit 51`; the first 50 are the page and `next` is the 50th's id when there was a 51st. Each run's record is named through `store.getMany(ctx, table, ids, { files: false })`, one read for each table among the page's runs, under the reader's own context: a record that is gone, or that the reader may not see, has `label: null`. `when` is `wallClock(await accountTimeZone(…), created_at)` written `YYYY-MM-DD HH:MM`. `canRunAgain` is `status = 'failed'` and the automation on.
- **`runAgain`** needs `requireDesign(ctx, null)`. One statement: `update core.automation_runs r set status = 'queued', run_after = now(), attempts = 0, note = null, finished_at = null from core.automations a where r.id = $1::bigint and r.app_id = $2 and a.id = r.automation_id and r.status = 'failed' and a.enabled returning …`. No row: the run is read to say why: none of this app is `not_found`; not failed is `conflict` `RUN_MESSAGES.notFailed`; its automation off is `conflict` `RUN_MESSAGES.turnOnFirst`. The outcomes are kept, so the worker skips the actions already done (Task 10) and the effect rows keep any write of the failed action from being made twice. The automation runs as it is now: an action changed since keeps its id and is run as changed; one removed is not run. Then the worker is nudged (`outbox.queued()`), and the run is answered as `listRuns` gives it.
- **Routes**, in `registerAutomationRoutes`, whose `deps` gain `outbox`, `worker?` and `config`: `GET /api/apps/:appId/automation-runs` (`resolveAppContext`, then `listRuns` with `req.query`) and `POST /api/automation-runs/:runId/again` (`appIdOfRun`, then `resolveAppContext`, then `runAgain`; a malformed or unknown id is `not_found`). With `config.devMode` and a worker: `POST /api/dev/automations/settle`, body `{ appId }`: it calls `worker.drain()` and asks `select count(*)::int as n from core.automation_runs where app_id = $1 and (status = 'running' or (status = 'queued' and run_after <= now()))` again and again, 50 ms apart, until the count is 0 (answer `{ ran }`, the runs its own passes ran) or ten seconds have passed (`busy`, `Runs are still going. Try again.`).
- **The process.** `server/src/main.ts`, before `buildApp`: `const automations = makeAutomations({ pool, mailer, log })`, where `mailer` is the one `ConsoleMailer` and `log` forwards to the server's log once `app` is set (as `onError` above it does) and to `console` before; `buildApp({ pool, mailer, config, files, outbox: automations.outbox, worker: automations.worker }, { logger: true })`; after `server.listen`, beside `startSweeper`: `automations.start()`. `stopOnSignals` is given `others: [{ what: 'the automations', stop: () => automations.stop() }]`. In `stopOnSignals` each of `others` is settled in the same `Promise.all` as the sweeper and the server (its `what` in `waitingFor`, so the hard stop's line names it), and the pool is ended only after all of them. `makeAutomations` sets `outbox.onQueued = () => worker.nudge()`.
- Nothing else starts a worker: `buildApp` only passes the one it is given to the dev route, and `makeHarness` gives `buildApp` its own worker (Task 10), never started and not tied to its outbox, so a save through a harness's routes queues its runs and nothing takes them until a test calls `drain()`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/automation-log.test.ts
import type { RunEntry, RunPage } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { listRuns, runAgain } from '../src/automations/log.js';
import { makeAutomations } from '../src/automations/start.js';
import { RecordStore } from '../src/records/store.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { NOW, addNet, buildFarm, closeDone, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';
import { byTable } from './shop.js';

const makeHarness = trackHarnesses();
const load = (m: Farm, ticket: string, unit: string | null = m.r.north.id) =>
  m.store.create(m.ctx, m.loads, { [m.f.ticket]: ticket, [m.f.gross]: '80000.1', [m.f.tare]: '30000', ...(unit ? { [m.f.unit]: unit } : {}) });
const shape = (r: RunEntry) => [r.automationName, r.record?.label ?? null, r.status, r.outcomes.map((o) => o.text)];

test('the run log: newest first, 50 a page, by automation and by result, each run with its record, its time in the account\'s zone and what it did', async () => {
  const m = await buildFarm(makeHarness);
  const net = await m.automate(m.loads, 'Add net', addNet(m));
  const close = await m.automate(m.orders, 'Close finished', closeDone(m));
  const first = await load(m, 'T-1');
  await load(m, 'T-2', null);
  await m.store.create(m.ctx, m.orders, { [m.f.title]: 'Leak', [m.f.status]: 'Done', [m.f.machine]: m.r.jd.id, [m.f.hours]: '1' });
  await m.h.worker.drain();
  await load(m, 'T-3');                                                                // still waiting
  const page = await listRuns(m.h.pool, m.store, m.ctx, {});
  expect(page.next).toBeNull();
  expect(page.runs.map(shape)).toEqual([
    ['Add net', 'T-3', 'queued', []],
    ['Close finished', 'Leak', 'done', ['Changed Leak in Work Orders: Closed on set to 2026-12-10.', 'Added 95 to Service History.']],
    ['Add net', 'T-2', 'failed', ['Farm unit is empty on this record, so there was no record to change.']],
    ['Add net', 'T-1', 'done', ['Changed North 40 in Farm Units: Inventory increased by 50000.1.']]]);
  const oldest = page.runs[3]!;
  expect(oldest).toMatchObject({ automationId: net.id, tableId: m.loads.id, record: { id: first.id, label: 'T-1' }, event: 'added', note: null, canRunAgain: false });
  // The database's own clock stamps a run, so its day here is today's; the words are the account's wall clock.
  expect(oldest.when).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  expect(oldest.when).toBe(new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', dateStyle: 'short', timeStyle: 'short' }).format(new Date(oldest.at)));
  expect(page.runs.map((r) => r.canRunAgain)).toEqual([false, false, true, false]);
  const by = async (query: object) => (await listRuns(m.h.pool, m.store, m.ctx, query)).runs.map((r) => `${r.automationName} ${r.status}`);
  expect(await by({ automation: close.id })).toEqual(['Close finished done']);
  expect(await by({ result: 'failed' })).toEqual(['Add net failed']);
  expect(await by({ result: 'waiting' })).toEqual(['Add net queued']);
  expect(await by({ automation: net.id, result: 'done' })).toEqual(['Add net done']);
  expect(await by({ before: page.runs[1]!.id })).toEqual(['Add net failed', 'Add net done']);
  for (const query of [{ result: 'broken' }, { automation: m.loads.id }, { automation: 'x' }, { before: 'abc' }, { before: '0' }, { result: ['done', 'failed'] }]) {
    await expect(listRuns(m.h.pool, m.store, m.ctx, query)).rejects.toMatchObject({ code: 'invalid', message: 'Choose an automation of this app and a result' });
  }
  // A record since deleted, and one the reader's role does not let them see, are runs without a name to open.
  await m.store.delete(m.ctx, m.loads, first.id);
  const limited = new RecordStore(m.h.pool, byTable({ [m.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(m.f.ticket))} = ?`, params: ['T-3'] } } }), { now: () => NOW });
  expect((await listRuns(m.h.pool, limited, m.ctx, { automation: net.id })).runs.map((r) => r.record)).toEqual([
    { id: expect.any(String), label: 'T-3' }, { id: expect.any(String), label: null }, { id: first.id, label: null }]);
  // 120 more runs: pages of 50, each naming where the next begins.
  await m.h.pool.query(`insert into core.automation_runs (automation_id, app_id, record_id, event, status, finished_at) select $1, $2, 1, 'added', 'done', now() from generate_series(1, 120)`, [net.id, m.appId]);
  const one = await listRuns(m.h.pool, m.store, m.ctx, {});
  const two = await listRuns(m.h.pool, m.store, m.ctx, { before: one.next });
  const three = await listRuns(m.h.pool, m.store, m.ctx, { before: two.next });
  expect([one.runs.length, two.runs.length, three.runs.length, three.next]).toEqual([50, 50, 24, null]);
  expect(new Set([...one.runs, ...two.runs, ...three.runs].map((r) => r.id)).size).toBe(124);
  expect(Number(one.runs.at(-1)!.id)).toBeGreaterThan(Number(two.runs[0]!.id));
});

test('Run again does only what had not been done: the weight is not added a second time, and the action that failed is run', async () => {
  const m = await buildFarm(makeHarness);
  // The second action copies the load's ticket into a work order's Status, which takes only its own choices.
  const second = { id: '', kind: 'add' as const, tableId: m.orders.id, values: [
    { fieldId: m.f.title, source: { from: 'field' as const, fieldId: m.f.ticket } }, { fieldId: m.f.status, source: { from: 'field' as const, fieldId: m.f.ticket } }] };
  const a = await m.automate(m.loads, 'Add net and open an order', { ...addNet(m), actions: [...addNet(m).actions, second] });
  await load(m, 'T-1');
  await m.h.worker.drain();
  const failed = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  expect([failed.status, failed.canRunAgain, failed.outcomes.map((o) => `${o.status}: ${o.text}`)]).toEqual(['failed', true, [
    'done: Changed North 40 in Farm Units: Inventory increased by 50000.1.', 'failed: Not added to Work Orders. Status: Pick one of the listed choices.']]);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(1);
  // The designer takes Status out of the second action, which keeps its id; the run is then run again from the log.
  const mended = { ...second, id: a.actions[1]!.id, values: second.values.slice(0, 1) };
  await m.h.pool.query(`update core.automations set definition = jsonb_set(definition, '{actions,1}', $2::jsonb) where id = $1`, [a.id, JSON.stringify(mended)]);
  const again = await runAgain(m.h.pool, m.store, m.ctx, failed.id);
  expect([again.id, again.status, again.note, again.canRunAgain]).toEqual([failed.id, 'queued', null, false]);
  await m.h.worker.drain();
  const done = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  expect([done.id, done.status, done.outcomes.map((o) => `${o.status}: ${o.text}`)]).toEqual([failed.id, 'done', [
    'done: Changed North 40 in Farm Units: Inventory increased by 50000.1.', 'done: Added T-1 to Work Orders.']]);
  expect((await m.store.readExact(m.ctx, m.units, m.r.north.id)).values[m.f.inventory]).toBe('51000.1');
  expect((await m.store.list(m.ctx, m.orders, {})).items.map((r) => r.label)).toEqual(['T-1']);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(0);
  // Only a failed run, and only while its automation is on.
  await expect(runAgain(m.h.pool, m.store, m.ctx, done.id)).rejects.toMatchObject({ code: 'conflict', message: 'Only a failed run can be run again.' });
  await load(m, 'T-2', null);
  await m.h.worker.drain();
  const other = (await listRuns(m.h.pool, m.store, m.ctx, { result: 'failed' })).runs[0]!;
  await m.h.pool.query('update core.automations set enabled = false where id = $1', [a.id]);
  expect((await listRuns(m.h.pool, m.store, m.ctx, { result: 'failed' })).runs[0]!.canRunAgain).toBe(false);
  await expect(runAgain(m.h.pool, m.store, m.ctx, other.id)).rejects.toMatchObject({ code: 'conflict', message: 'Turn the automation on to run this again.' });
  for (const id of ['999999', 'abc', '']) await expect(runAgain(m.h.pool, m.store, m.ctx, id)).rejects.toMatchObject({ code: 'not_found' });
});

test('the log and Run again over HTTP, for those who may design the app; the dev route runs what is waiting; no worker runs by itself in a harness', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string, payload?: object) =>
    m.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const call = as(m.cookie);
  const values = { [m.f.ticket]: 'T-1', [m.f.gross]: '100', [m.f.tare]: '40' };
  expect((await call('POST', `/api/tables/${m.loads.id}/records`, { values })).statusCode).toBe(201);
  const runs = `/api/apps/${m.appId}/automation-runs`;
  const waiting = (await call('GET', `${runs}?result=waiting`)).json() as RunPage;
  expect([m.h.worker.started, waiting.runs.map((r) => r.status)]).toEqual([false, ['queued']]);
  const settled = await call('POST', '/api/dev/automations/settle', { appId: m.appId });
  expect([settled.statusCode, settled.json()]).toEqual([200, { ran: 1 }]);
  const failed = ((await call('GET', `${runs}?result=failed`)).json() as RunPage).runs[0]!;
  expect(failed.outcomes).toEqual([{ actionId: expect.any(String), status: 'failed', text: 'Farm unit is empty on this record, so there was no record to change.' }]);
  const record = (await m.store.list(m.ctx, m.loads, {})).items[0]!;
  await m.store.update(m.ctx, m.loads, record.id, record.version, { [m.f.unit]: m.r.north.id });
  const again = await call('POST', `/api/automation-runs/${failed.id}/again`);
  expect([again.statusCode, again.json().status]).toEqual([200, 'queued']);
  await call('POST', '/api/dev/automations/settle', { appId: m.appId });
  expect(((await call('GET', runs)).json() as RunPage).runs.map((r) => [r.id, r.status])).toEqual([[failed.id, 'done']]);
  const bad = await call('GET', `${runs}?result=broken`);
  expect([bad.statusCode, bad.json()]).toEqual([422, { error: { code: 'invalid', message: 'Choose an automation of this app and a result' } }]);

  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await m.h.signUpVerified()).cookie);
  const member = as((await m.h.invitedMember(m.cookie, 'member@example.com')).cookie);
  for (const [method, url] of [['GET', runs], ['POST', `/api/automation-runs/${failed.id}/again`]] as const) {
    expect([(await stranger(method, url)).statusCode, (await stranger(method, url)).json()]).toEqual([404, notFound]);
    expect((await member(method, url)).statusCode).toBe(403);
    expect((await as()(method, url)).statusCode).toBe(401);
  }
  for (const id of ['abc', '999999']) expect((await call('POST', `/api/automation-runs/${id}/again`)).json()).toEqual(notFound);
  const plain = await makeHarness({ devMode: false });
  expect((await plain.app.inject({ method: 'POST', url: '/api/dev/automations/settle', payload: { appId: m.appId } })).statusCode).toBe(404);
});

test('a server process: a queued run is run without being asked for, by the nudge or by the next pass, and stop waits for the run in progress', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: { warn: () => undefined, error: () => undefined } });
  const store = new RecordStore(m.h.pool, authorize, { now: () => NOW, watch: automations.outbox });
  const statuses = async () => (await m.h.pool.query('select status from core.automation_runs order by id')).rows.map((r) => r.status);
  automations.worker.start(20);
  try {
    // Queued by this process's own store: the worker is nudged.
    await store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-1', [m.f.unit]: m.r.north.id, [m.f.gross]: '100', [m.f.tare]: '40' });
    // The one place a test waits for the worker's own timer: there is no call to make it run.
    await vi.waitFor(async () => expect(await statuses()).toEqual(['done']), { timeout: 5000 });
    // Queued by another process (the harness's store has another outbox): the next pass finds it.
    await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-2', [m.f.unit]: m.r.north.id, [m.f.gross]: '100', [m.f.tare]: '40' });
    await vi.waitFor(async () => expect(await statuses()).toEqual(['done', 'done']), { timeout: 5000 });
  } finally {
    await automations.stop();
  }
  // Stopped, it starts no pass by itself, even when told a run was queued; asked outright, it still runs what is waiting.
  expect(automations.worker.started).toBe(false);
  await m.store.create(m.ctx, m.loads, { [m.f.ticket]: 'T-3', [m.f.unit]: m.r.north.id });
  automations.outbox.queued();
  expect(await statuses()).toEqual(['done', 'done', 'queued']);
  expect(await automations.worker.drain()).toBe(1);
});
```

Added to `server/test/shutdown.test.ts`:

```ts
test('other work of the process is stopped with the sweeper and the server, and the pool is ended only once it has stopped', async () => {
  const signals = new EventEmitter();
  const p = parts();
  const work = gate();
  stopOnSignals(signals, { ...p.parts, others: [{ what: 'the automations', stop: async () => { p.done.push('automations stopping'); await work.held; p.done.push('automations stopped'); } }] });
  signals.emit('SIGTERM', 'SIGTERM');
  await Promise.resolve();
  expect(p.done).toEqual(['sweeper stopping', 'server closing', 'automations stopping']);
  p.requests.release();
  p.sweep.release();
  await vi.waitFor(() => expect(p.done).toContain('sweeper stopped'));
  expect(p.done).not.toContain('pool ended');
  work.release();
  await p.exited.held;
  expect(p.done.slice(-3)).toEqual(['automations stopped', 'pool ended', 'exit 0']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automation-log shutdown`
Expected: FAIL, cannot find module `../src/automations/log.js`; in `shutdown.test.ts` the new test fails at its first assertion (`automations stopping` is missing).

- [ ] **Step 3: Write `log.ts` and `start.ts`; add the routes; give `ShutdownParts` its `others`; change `main.ts` as above**

- [ ] **Step 4: Run the server suite and the type checks; start the server once and stop it**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

Run: `npm run dev:api`, then press Ctrl+C once the server says it is listening.
Expected: it logs `SIGINT received, stopping` and exits with code 0 within a second; with a database that is not there for the worker's next pass (stop Postgres first, then Ctrl+C), it still exits, logging the pass's failure once.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app's run log by automation and result, Run again for a failed run, and the worker started and stopped with the server"
```

---
### Task 12: The run log page

**Lane:** W

**Files:**
- Create: `web/src/automations/RunLogPage.tsx`, `web/src/automations/RunLogPage.test.tsx`
- Modify: `web/src/App.tsx` (the route `/apps/:appId/automations/runs`, `<RequireSignIn><RunLogPage /></RequireSignIn>`, beside the designer's), `web/src/styles.css`
- Test: `web/src/automations/RunLogPage.test.tsx`

**Interfaces:**
- Consumes: Task 4's `api.ts` (`fetchRuns`, `runAgain`, `fetchAutomations`, `runsKey`, `runLogPage`, `RunFilters`, `ResultFilter`) and fixtures; `RESULT_NAMES` (`@shortline/shared/automations`); `holdProps`; `failureMessage`; `NotFound`; `Page`.
- Produces:

```ts
// web/src/automations/RunLogPage.tsx
export const RUNS_AS: string; export const NO_RUNS: string; export const NO_RUNS_MATCH: string; export const RUN_SET: string; export const RUNS_STALE: string;
export const notRunAgain: (message: string) => string;
/** `/apps/:appId/automations/runs`: the app's runs, newest first, 50 at a time, by automation and by result (`?automation=&result=`). */
export function RunLogPage(): ReactNode;
```

- **Reading.** The filters are the address's: `automation` (an id, or none) and `result` (`done`, `failed`, `stopped`, `waiting`, or none; anything else reads as none). The runs are read with `useInfiniteQuery` under `runsKey(appId, filters)`: the first page `fetchRuns(appId, filters)`, each next `fetchRuns(appId, filters, <the last page's next>)`. The automations' names for the `Automation` select come from `fetchAutomations(appId)` under `automationsKey(appId)`; while they have not come, or cannot, the select holds `All automations` and the automation the address names (by its runs' name, once a run of it is read).
- **Drawn**, inside `<section className="page run-log">`: the link `Back to the app`; `<h1 tabIndex={-1}>Run log</h1>`; `RUNS_AS` (`p.hint`); the selects `Automation` (`All automations`, then each automation by name) and `Result` (`Every result`, `Done`, `Failed`, `Stopped`, `Waiting to run`), each changing the address (`replace`) and so the runs read; the button `Check again`; one status line (`Loading runs...` while any read of runs is out, `RUN_SET` after a `Run again`, else empty); the list; `Older runs` when the last page read has a `next`.
- **A run** is an `<li>` holding `<article tabIndex={-1} aria-label="<automation name>, <when>">`: `<h2>` the automation's name; a line of `<time dateTime={at}>{when}</time>` and the result's name (`RESULT_NAMES[status]`, in a `span.run-status` with `data-status`); its record: the link `Open <label>` to `/tables/<tableId>/records/<id>` when it has a label, the words `Record <id>, which is no longer there or is not yours to see` when it has none, and nothing for a run with no record; its note (`p.run-note`); its outcomes as a list, each `Done: <text>` or `Failed: <text>`; and `Run again` when `canRunAgain`.
- **Nothing to list**: `NO_RUNS` with no filter set, `NO_RUNS_MATCH` with one.
- **`Check again`** reads the first page again and drops the older pages read; while it is out it is held and keeps focus. **`Older runs`** reads the next page and adds its runs under those shown; while it is out it is held; when its runs are drawn, focus goes to the first of them (its `article`), since the button may be gone.
- **`Run again`** sends `POST /api/automation-runs/:runId/again`; while it is out the button is held and keeps focus and a second press sends nothing. Answered: the run is drawn from the answer in the place of the one it was (so its button is gone), focus goes to that run's `article`, and the status line says `RUN_SET`. Refused: a fresh alert `notRunAgain(<message>)` under the heading, and focus stays on the button.
- **Failures.** The first read: `not_found` is `NotFound what="app"`; anything else is the message as an alert with `Try again`, under the heading `Run log`. A later read (a filter, `Check again`, `Older runs`): a fresh alert with `RUNS_STALE` before the message, the runs shown staying as they are.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/automations/RunLogPage.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RunPage } from '@shortline/shared';
import { App } from '../App';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { addNet, closeDone, run, summaries } from './fixtures';
import { NO_RUNS, NO_RUNS_MATCH, RUNS_AS, RUNS_STALE, RUN_SET } from './RunLogPage';

const RUNS = 'GET /api/apps/app1/automation-runs';
const failed = run('41', addNet, { status: 'failed', record: { id: '8', label: 'T-2' }, canRunAgain: true,
  outcomes: [{ actionId: 'ac1', status: 'failed', text: 'Farm unit is empty on this record, so there was no record to change.' }] });
const closed = run('40', closeDone, { record: { id: '3', label: null }, when: '2026-12-10 05:58', outcomes: [
  { actionId: 'ac1', status: 'done', text: 'Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.' }, { actionId: 'ac2', status: 'done', text: 'Added 570 to Service History.' }] });
const stopped = run('39', closeDone, { status: 'stopped', record: null, note: 'Not run: the automation was turned off before this could run.' });
const page: RunPage = { runs: [failed, closed, stopped], next: null };
const base = { 'GET /api/me': { body: owner }, 'GET /api/apps/app1/automations': { body: summaries }, [RUNS]: { body: page } };
const asked = () => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/automation-runs'));
const entry = (name: string) => screen.getByRole('article', { name });

test('the run log lists each run with its automation, time, result, record and what each action did', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByRole('heading', { level: 1, name: 'Run log' })).toBeInTheDocument();
  expect(screen.getByText(RUNS_AS)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/apps/app1');
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual([
    'Add net to inventory, 2026-12-10 06:00', 'Close finished work orders, 2026-12-10 05:58', 'Close finished work orders, 2026-12-10 06:00']);
  expect(within(first).getByText('2026-12-10 06:00')).toHaveAttribute('datetime', '2026-12-10T14:00:05Z');
  expect(first.querySelector('.run-status')).toHaveTextContent('Failed');
  expect(within(first).getByRole('link', { name: 'Open T-2' })).toHaveAttribute('href', '/tables/t12/records/8');
  expect(within(first).getByText('Failed: Farm unit is empty on this record, so there was no record to change.')).toBeInTheDocument();
  expect(within(first).getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  const second = entry('Close finished work orders, 2026-12-10 05:58');
  expect(within(second).getByText('Record 3, which is no longer there or is not yours to see')).toBeInTheDocument();
  expect(within(second).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'Done: Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10.', 'Done: Added 570 to Service History.']);
  expect(within(second).queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  const third = entry('Close finished work orders, 2026-12-10 06:00');
  expect(third).toHaveTextContent('Stopped');
  expect(within(third).getByText('Not run: the automation was turned off before this could run.')).toBeInTheDocument();
  expect(within(third).queryByRole('link')).not.toBeInTheDocument();
});

test('the filters are the address\'s: choosing a result or an automation reads the runs again and changes the address; nothing found says so', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs?result=failed');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  expect(screen.getByLabelText('Result')).toHaveValue('failed');
  expect(within(screen.getByLabelText('Result')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Every result', 'Done', 'Failed', 'Stopped', 'Waiting to run']);
  expect(within(screen.getByLabelText('Automation')).getAllByRole('option').map((o) => o.textContent))
    .toEqual(['All automations', 'Add net to inventory', 'Close finished work orders', 'Overdue work orders']);
  expect(asked()).toEqual(['/api/apps/app1/automation-runs?result=failed']);
  mockApi({ ...base, [RUNS]: { body: { runs: [], next: null } } });
  await user.selectOptions(screen.getByLabelText('Automation'), 'Close finished work orders');
  expect(await screen.findByText(NO_RUNS_MATCH)).toBeInTheDocument();
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs?automation=au2&result=failed');
  await user.selectOptions(screen.getByLabelText('Result'), 'Every result');
  await user.selectOptions(screen.getByLabelText('Automation'), 'All automations');
  expect(await screen.findByText(NO_RUNS)).toBeInTheDocument();
  expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs');
  expect(screen.getByLabelText('Result')).toHaveValue('');
});

test('Older runs adds the next page under the runs shown and puts focus on the first of them', async () => {
  const older = run('20', closeDone, { when: '2026-12-09 17:12' });
  mockApi({ ...base, [RUNS]: { body: { ...page, next: '39' } } });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const more = await screen.findByRole('button', { name: 'Older runs' });
  const gate = mockApiHolding({ ...base, [RUNS]: { body: { runs: [older], next: null } } }, RUNS);
  await user.click(more);
  await vi.waitFor(() => expect(asked().at(-1)).toBe('/api/apps/app1/automation-runs?before=39'));
  expect(more).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText('Loading runs...')).toBeInTheDocument();
  await user.click(more);
  expect(asked()).toHaveLength(2);
  gate.release();
  const added = await screen.findByRole('article', { name: 'Close finished work orders, 2026-12-09 17:12' });
  await vi.waitFor(() => expect(added).toHaveFocus());
  expect(screen.getAllByRole('article')).toHaveLength(4);
  expect(screen.queryByRole('button', { name: 'Older runs' })).not.toBeInTheDocument();
});

test('Run again holds its button, then shows the run waiting, says so and puts focus on the run; a refusal is a fresh alert each time', async () => {
  const AGAIN = 'POST /api/automation-runs/41/again';
  const refusal = { status: 409, body: { error: { code: 'conflict', message: 'Turn the automation on to run this again.' } } };
  mockApi({ ...base, [AGAIN]: refusal });
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  const first = await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  const button = within(first).getByRole('button', { name: 'Run again' });
  await user.click(button);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not run again. Turn the automation on to run this again.');
  expect(button).toHaveFocus();
  await user.click(button);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(alert));

  const gate = mockApiHolding({ ...base, [AGAIN]: { body: { ...failed, status: 'queued', canRunAgain: false } } }, AGAIN);
  await user.click(button);
  await vi.waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
  await user.click(button);
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(3);
  gate.release();
  await vi.waitFor(() => expect(first.querySelector('.run-status')).toHaveTextContent('Waiting to run'));
  expect(within(first).queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  await vi.waitFor(() => expect(first).toHaveFocus());
  expect(screen.getByText(RUN_SET)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('Check again reads the newest runs afresh; a read that fails leaves the runs shown and says they may be out of date', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/automations/runs');
  const user = userEvent.setup();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  mockApi({ ...base, [RUNS]: { body: { runs: [{ ...failed, status: 'done', canRunAgain: false, outcomes: [] }], next: null } } });
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(screen.getByRole('article').querySelector('.run-status')).toHaveTextContent('Done');
  expect(screen.getByRole('button', { name: 'Check again' })).toHaveFocus();
  mockApi({ ...base, [RUNS]: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`${RUNS_STALE} Someone else is changing this app. Try again.`);
  expect(screen.getAllByRole('article')).toHaveLength(1);
});

test('while the runs load the page says so; an app that is not there is not found', async () => {
  const gate = mockApiHolding(base, RUNS);
  const first = renderApp(<App />, '/apps/app1/automations/runs');
  expect(await screen.findByText('Loading runs...')).toHaveAttribute('role', 'status');
  gate.release();
  await screen.findByRole('article', { name: 'Add net to inventory, 2026-12-10 06:00' });
  first.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/nope/automation-runs': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  renderApp(<App />, '/apps/nope/automations/runs');
  expect(await screen.findByRole('link', { name: 'Back to your apps' })).toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- RunLogPage`
Expected: FAIL, cannot find module `./RunLogPage`.

- [ ] **Step 3: Write `RunLogPage.tsx`, its route and its styles (a run is a card of the page's width; every button, link and select at least `var(--tap)` tall; an outcome's text wraps and never widens the page)**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app's run log: each run with its record and what its actions did, by automation and result, with Run again for a failed run"
```

---

### Task 13: The designer: the email action

**Lane:** W

**Files:**
- Create: `web/src/automations/EmailAction.tsx`, `web/src/automations/EmailAction.test.tsx`
- Modify: `web/src/automations/ActionsPart.tsx` (an action of kind `email` draws `EmailAction`), `web/src/styles.css`
- Test: `web/src/automations/EmailAction.test.tsx`

**Interfaces:**
- Consumes: Tasks 5 and 6; `AUTOMATION_LIMITS`, `AUTOMATION_MESSAGES` (`@shortline/shared/automations`); `filterFields` (`web/src/reports/FilterBuilder.tsx`, for the fields whose kind is text); `holdProps`; `TextField`.
- Produces:

```ts
// web/src/automations/EmailAction.tsx
export const PLACEHOLDER_HINT: string;
type Email = Extract<AutomationAction, { kind: 'email' }>;
export function EmailAction(props: {
  n: number; actionKey: number; table: TableDef; tables: ReadonlyMap<string, TableDef>; action: Email;
  problems: Record<string, string>; held: boolean; hasRecord: boolean; onChange(action: Email): void;
}): ReactNode;
```

- `newAction('email')` (Task 5) is an email with one address line, nothing typed, and an empty subject and message.
- **Drawn** inside the action's line:
  - `<fieldset data-place="actions-<key>-to">` with the legend `To`, the list's message (`problems['actions.<n>.to']`), an `<ol className="design-lines">` of lines and `Add address` (unavailable at ten, with `AUTOMATION_MESSAGES.toTooMany` in the status line beside it). A line is `<fieldset className="design-line">` with the legend `Address <m>`: `Send to` (`An address`, `An address held in a field`; with `hasRecord` false only the first); for an address, `Address` (`type="email"`, `inputMode="email"`, `autoComplete="off"`, `autoCapitalize="none"`); for a field, `Field`, the table's fields whose kind is text; the line's message (`problems['actions.<n>.to.<m>']`) under that control and describing it; `Remove` (`aria-label="Remove address <m>"`). `Add address` puts focus on the new line's `Address`; `Remove` on the next line's first control, else the one before, else `Add address`.
  - `Subject` (a text box) and, with `hasRecord`, the select `Insert a field in the subject`: an empty first option, then each field of the table by name; choosing one adds `{<name>}` at the end of the subject, puts focus back in the subject box and leaves the select on its empty option.
  - `Message` (a `textarea` of six lines, `font-size: 16px`) and, with `hasRecord`, `Insert a field in the message`, which does the same for the message; under them `PLACEHOLDER_HINT`.
  - The messages of `actions.<n>.subject` and `actions.<n>.body` sit under their boxes and describe them.
- What is typed is kept as typed: the designer never rewrites a placeholder. `checkAutomation` (Task 5's draw) says at once when a name in braces is no field's.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/automations/EmailAction.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AUTOMATION_MESSAGES, noSuchField } from '@shortline/shared/automations';
import { App } from '../App';
import { mockApi, owner, renderApp, typeText } from '../test-utils';
import { PLACEHOLDER_HINT } from './EmailAction';
import { farmTables, overdue, summaries, view } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/apps/app1/tables': { body: farmTables },
  'GET /api/apps/app1/automations': { body: summaries }, 'GET /api/automations/au3': { body: view(overdue) },
};
const group = (name: string) => screen.getByRole('group', { name });
const inAction = (n: number) => within(group(`Action ${n}`));
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const body = (method: string) => JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === method)![1]?.body));
const { id: _id, appId: _app, tableId: _table, version: _version, offReason: _off, ...overdueInput } = overdue;

test('the foreman builds Overdue work orders: each morning at 06:00, an email for each work order that is overdue and not done', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/automations': { status: 201, body: overdue } });
  renderApp(<App />, '/apps/app1/automations/new');
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText('Table'), 'Work Orders');
  await user.type(screen.getByLabelText('Automation name'), 'Overdue work orders');
  await user.selectOptions(within(group('Trigger')).getByLabelText('Runs when'), 'On a schedule');
  expect(within(group('Trigger')).getByText('Every day at 06:00')).toBeInTheDocument();
  for (const [n, fieldName, condition, choice] of [[1, 'Due', 'is before', null], [2, 'Status', 'is not', 'Done']] as const) {
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    const line = within(group(`Condition ${n}`));
    await user.selectOptions(line.getByLabelText('Field'), fieldName);
    await user.selectOptions(line.getByLabelText('Condition'), condition);
    if (choice) await user.selectOptions(line.getByLabelText('Choice'), choice);
  }
  await user.click(screen.getByRole('button', { name: 'Add action' }));
  await user.selectOptions(inAction(1).getByLabelText('Does'), 'Send an email');
  const one = inAction(1);
  expect(one.getByLabelText('Address')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.address);
  await user.type(one.getByLabelText('Address'), 'foreman@example.com');
  await user.type(one.getByLabelText('Subject'), 'Overdue: ');
  expect(options(one.getByLabelText('Insert a field in the subject'))).toEqual(['', 'Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Photos', 'Closed on', 'Foreman email']);
  await user.selectOptions(one.getByLabelText('Insert a field in the subject'), 'Title');
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: {Title}');
  await vi.waitFor(() => expect(one.getByLabelText('Subject')).toHaveFocus());
  expect(one.getByLabelText('Insert a field in the subject')).toHaveValue('');
  // Typed by hand, a name in braces is the same thing; a line break is kept.
  await typeText(user, one.getByLabelText('Message'), 'Machine: {Equipment}');
  await user.type(one.getByLabelText('Message'), '{Enter}Due: ');
  await user.selectOptions(one.getByLabelText('Insert a field in the message'), 'Due');
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  expect(one.getByText(PLACEHOLDER_HINT)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(true));
  expect(body('POST')).toEqual({ ...overdueInput, actions: [{ ...overdueInput.actions[0], id: '' }] });
});

test('what does not fit is said under the box it is about: an address that is not one, a name in braces that is no field, a subject left empty', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = within(await screen.findByRole('group', { name: 'Action 1' }));
  expect(one.getByLabelText('Address')).toHaveValue('foreman@example.com');
  expect(one.getByLabelText('Subject')).toHaveValue('Overdue: {Title}');
  expect(one.getByLabelText('Message')).toHaveValue('Machine: {Equipment}\nDue: {Due}');
  await user.clear(one.getByLabelText('Address'));
  await user.type(one.getByLabelText('Address'), 'ask Dave');
  expect(one.getByLabelText('Address')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.address);
  await typeText(user, one.getByLabelText('Message'), ' See {Machine}');
  expect(one.getByLabelText('Message')).toHaveAccessibleDescription(noSuchField('Machine'));
  await user.clear(one.getByLabelText('Subject'));
  expect(one.getByLabelText('Subject')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.subject);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('an address can be one a field of the record holds; up to ten addresses, and removing one puts focus on the next', async () => {
  // The save is answered busy, so the page stays and what it sent can be read.
  mockApi({ ...base, 'PATCH /api/automations/au3': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  const one = () => inAction(1);
  await screen.findByRole('group', { name: 'Action 1' });
  await user.click(one().getByRole('button', { name: 'Add address' }));
  const second = within(one().getByRole('group', { name: 'Address 2' }));
  await vi.waitFor(() => expect(second.getByLabelText('Address')).toHaveFocus());
  expect(options(second.getByLabelText('Send to'))).toEqual(['An address', 'An address held in a field']);
  await user.selectOptions(second.getByLabelText('Send to'), 'An address held in a field');
  // The fields that hold text.
  expect(options(second.getByLabelText('Field'))).toEqual(['Title', 'Foreman email']);
  await user.selectOptions(second.getByLabelText('Field'), 'Foreman email');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true));
  expect(body('PATCH').actions[0].to).toEqual([{ kind: 'address', address: 'foreman@example.com' }, { kind: 'field', fieldId: 'f_foreman' }]);
  expect(await screen.findByRole('alert')).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  for (let m = 3; m <= 10; m++) await user.click(one().getByRole('button', { name: 'Add address' }));
  expect(one().getByRole('button', { name: 'Add address' })).toBeDisabled();
  expect(one().getByText(AUTOMATION_MESSAGES.toTooMany)).toBeInTheDocument();
  await user.click(one().getByRole('button', { name: 'Remove address 1' }));
  await vi.waitFor(() => expect(within(one().getByRole('group', { name: 'Address 1' })).getByLabelText('Send to')).toHaveFocus());
  expect(within(one().getByRole('group', { name: 'Address 1' })).getByLabelText('Field')).toHaveDisplayValue('Foreman email');
});

test('a schedule that runs with no record offers only typed addresses and no fields to insert, and says where a record\'s field is still used', async () => {
  mockApi(base);
  renderApp(<App />, '/automations/au3/edit');
  const user = userEvent.setup();
  await user.selectOptions(within(await screen.findByRole('group', { name: 'Trigger' })).getByLabelText('Run for'), 'Once, with no record');
  const one = inAction(1);
  expect(options(within(one.getByRole('group', { name: 'Address 1' })).getByLabelText('Send to'))).toEqual(['An address']);
  expect(one.queryByLabelText('Insert a field in the subject')).not.toBeInTheDocument();
  expect(one.queryByLabelText('Insert a field in the message')).not.toBeInTheDocument();
  expect(one.getByLabelText('Subject')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.noRecord);
  expect(one.getByLabelText('Message')).toHaveAccessibleDescription(AUTOMATION_MESSAGES.noRecord);
  expect(within(group('Conditions')).getByText(AUTOMATION_MESSAGES.noRecordFilter)).toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- EmailAction`
Expected: FAIL, cannot find module `./EmailAction`.

- [ ] **Step 3: Write `EmailAction.tsx`, draw it from `ActionsPart.tsx`, and add its styles**

- [ ] **Step 4: (only if `FieldType` in `shared/src/types.ts` has a person field kind when this task is built; skipped otherwise) Offer the person in a field, and leave `is me` out of an automation's conditions**

`Send to` gains `The person in a field`, with `Field` listing the table's person fields, giving `{ kind: 'person', fieldId }` as Task 17 defines it; one test, `an address can be the person a field holds`, asserts the option, the fields listed and the body sent. `FilterBuilder` gains an optional `without?: readonly FilterOp[]` (none when not given), and the designer passes `['isMe', 'isNotMe']`, so its Condition lists do not offer them; one test in `AutomationDesigner.test.tsx` asserts a person field's conditions there are `is`, `is not`, `is empty`, `is not empty`. With no person field kind none of this is written.

- [ ] **Step 5: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: an automation's email action: typed addresses or one a field holds, a subject and a message with field names in braces"
```

---

### Task 14: Checkpoint B: a load adds to its farm unit, a finished work order is closed, a failed run is run again

**Lane:** W (both lanes meet: Tasks 8 to 13 are merged first)

**Files:**
- Modify: `e2e/smoke.spec.ts` (one test and two helpers)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: `haulingApp` and `api` (Task 7); the dev route `POST /api/dev/automations/settle` (Task 11), which the browser tests' API has since it runs with `SHORTLINE_DEV=1`; `middayZone`, `press`, `shot`, `expectNoSidewaysScroll`, `expectTall`, `isPhone` as they are; every label of Tasks 4, 12 and the record page.
- Produces, in `e2e/smoke.spec.ts`:

```ts
/** Waits until every run of the app that is waiting has been run. The API of the browser tests runs its own worker; this only waits for it. */
const settle = (page: Page, app: string) => api<{ ran: number }>(page, 'POST', '/api/dev/automations/settle', { appId: app });
const noConditions = { match: 'all', conditions: [] };
/** The stage's first two automations, saved through the API as the designer saves them. */
async function farmAutomations(page: Page, made: Awaited<ReturnType<typeof haulingApp>>) {
  const addNet = await api<Made>(page, 'POST', `/api/tables/${made.loads}/automations`, { name: 'Add net to inventory', enabled: true, trigger: { kind: 'added' }, filter: noConditions,
    actions: [{ id: '', kind: 'update', linkFieldId: made.f.unit, values: [{ fieldId: made.f.inventory, source: { from: 'increase', fieldId: made.f.net } }] }] });
  const closeDone = await api<Made>(page, 'POST', `/api/tables/${made.orders}/automations`, { name: 'Close finished work orders', enabled: true, trigger: { kind: 'reaches' },
    filter: { match: 'all', conditions: [{ fieldId: made.f.status, op: 'is', value: 'Done' }] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: made.f.closedOn, source: { from: 'today' } }] },
      { id: '', kind: 'add', tableId: made.history, values: [{ fieldId: made.f.hMachine, source: { from: 'field', fieldId: made.f.machine } }, { fieldId: made.f.hCost, source: { from: 'field', fieldId: made.f.total } }] }] });
  return { addNet: addNet.id, closeDone: closeDone.id };
}
```

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added)
test.describe(() => {
  // Closed on is set to today in the account's time zone, which is the browser's at sign-up: a zone where it is about midday.
  test.use({ timezoneId: middayZone() });
  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  test('automations at work: a saved load adds its net to its farm unit, a work order set to Done is closed and written into Service History, and a failed run is run again from the log', async ({ page, request }, info) => {
    await signUpAndOpenShop(page, request, info);
    const made = await haulingApp(page);
    await farmAutomations(page, made);
    const today = await localDay(page);

    // A load is saved on its own page, as a person saves one.
    await page.goto(`/tables/${made.loads}`);
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Ticket', { exact: true }).fill('T-1');
    await page.getByLabel('Search for Farm unit').fill('North');
    await page.locator('.link-results').getByRole('button', { name: 'North 40' }).click();
    await page.getByLabel('Gross', { exact: true }).fill('80000.1');
    await page.getByLabel('Tare', { exact: true }).fill('30000');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    await settle(page, made.app);
    // North 40 held 1,000: it now holds the load's net as well.
    await page.goto(`/tables/${made.units}/records/${made.north}`);
    await expect(page.getByLabel('Inventory', { exact: true })).toHaveValue('51000.1');

    // The foreman finishes a work order of 6 hours.
    const order = await api<{ id: string; version: number }>(page, 'POST', `/api/tables/${made.orders}/records`,
      { values: { [made.f.title]: 'Hydraulic leak', [made.f.machine]: made.jd, [made.f.status]: 'Open', [made.f.hours]: '6' } });
    await api(page, 'PATCH', `/api/tables/${made.orders}/records/${order.id}`, { version: order.version, values: { [made.f.status]: 'Done' } });
    await settle(page, made.app);
    await page.goto(`/tables/${made.orders}/records/${order.id}`);
    await expect(page.getByLabel('Closed on', { exact: true })).toHaveValue(today);
    const history = await api<{ items: { values: Record<string, unknown> }[] }>(page, 'GET', `/api/tables/${made.history}/records`);
    expect(history.items.map((r) => [(r.values[made.f.hMachine] as { label: string }).label, r.values[made.f.hCost]])).toEqual([['JD 8245R', 570]]);

    // A load saved with no farm unit: its run fails, and says why.
    const stray = await api<{ id: string; version: number }>(page, 'POST', `/api/tables/${made.loads}/records`, { values: { [made.f.ticket]: 'T-2', [made.f.gross]: '60000', [made.f.tare]: '30000' } });
    await settle(page, made.app);
    await page.goto(`/apps/${made.app}`);
    const section = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(section.getByRole('group', { name: 'Add net to inventory, place 1 of 2', exact: true })).toContainText('Loads. On. Its last run failed.');
    await press(info, section.getByRole('link', { name: 'Run log', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Run log' })).toBeVisible();
    const entries = page.getByRole('article');
    await expect(entries).toHaveCount(3);
    await expect(entries.locator('h2')).toHaveText(['Add net to inventory', 'Close finished work orders', 'Add net to inventory']);
    await expect(entries.locator('.run-status')).toHaveText(['Failed', 'Done', 'Done']);
    await expect(entries.nth(0)).toContainText('Failed: Farm unit is empty on this record, so there was no record to change.');
    await expect(entries.nth(1)).toContainText(`Done: Changed Hydraulic leak in Work Orders: Closed on set to ${today}.`);
    await expect(entries.nth(1)).toContainText('Done: Added 570 to Service History.');
    await expect(entries.nth(2)).toContainText('Done: Changed North 40 in Farm Units: Inventory increased by 50000.1.');
    await expect(entries.nth(2).getByRole('link', { name: 'Open T-1', exact: true })).toBeVisible();
    if (isPhone(info)) {
      await expectTall(page.locator('.run-log select'));
      await expectTall(page.locator('.run-log button'));
      await expectTall(page.locator('.run-log article a'));
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'run-log');

    // Only the failed runs: the one, with its record to open.
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Failed' });
    await expect(entries).toHaveCount(1);
    await expect(page).toHaveURL(/result=failed/);
    await expect(entries.getByRole('link', { name: 'Open T-2', exact: true })).toBeVisible();

    // The load is given its farm unit, and the run is run again from the log: South 80 gets the weight, once.
    await api(page, 'PATCH', `/api/tables/${made.loads}/records/${stray.id}`, { version: stray.version, values: { [made.f.unit]: made.south } });
    await press(info, entries.getByRole('button', { name: 'Run again', exact: true }));
    await expect(page.locator('.run-log [role="status"]')).toHaveText('It will run again shortly.');
    await expect(entries.first()).toBeFocused();
    await settle(page, made.app);
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Every result' });
    await press(info, page.getByRole('button', { name: 'Check again', exact: true }));
    await expect(entries.locator('.run-status')).toHaveText(['Done', 'Done', 'Done']);
    await expect(entries.nth(0)).toContainText('Done: Changed South 80 in Farm Units: Inventory increased by 30000.');
    await page.goto(`/tables/${made.units}/records/${made.south}`);
    await expect(page.getByLabel('Inventory', { exact: true })).toHaveValue('30000');
    // Run twice more by the log's own button it could not be: a run that is done has none.
    await page.goto(`/apps/${made.app}/automations/runs`);
    await expect(page.getByRole('button', { name: 'Run again' })).toHaveCount(0);
  });
});
```

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: every shared, server and web test passes; the new browser test passes in `desktop`, `phone` and `phone-webkit` with every earlier one (two more passed in each project than before this stage), with the screenshot `run-log` for each project. If the test shows a gap, Step 3 closes it where it is.

- [ ] **Step 3: Close any gap the test shows**

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test: a load adds to its farm unit, a finished work order is closed and noted, and a failed run is run again, in the browser"
```

---
### Task 15: The email action

**Lane:** S

**Files:**
- Create: `server/src/automations/mail.ts`, `server/test/automation-mail.test.ts`
- Modify: `server/src/mail/mailer.ts` (`MailMessage.fromName`; `MemoryMailer.refusing`), `server/src/automations/run.ts` (the `email` action), `server/src/automations/worker.ts` (`WorkerDeps.mailTimeoutMs`), `server/src/app.ts` (the dev route `PUT /api/dev/mail-refused`; `GET /api/dev/last-email` answers `fromName` when the mail had one)
- Test: `server/test/automation-mail.test.ts`, `server/test/dev-route.test.ts` (one test added; no existing expectation changes: a mail sent without `fromName` is answered as before)

**Interfaces:**
- Consumes: Tasks 10 and 11; `fillTemplate`, `subjectLine`, `isEmailAddress`, `mailFooter`, `runWords`, `RUN_MESSAGES`, `AUTOMATION_LIMITS`; `cellOf`; `fieldValueKind`; `todayIn`.
- Produces:

```ts
// server/src/mail/mailer.ts
/** `fromName` is who the mail is from, as a name; the service's own when not given. */
export interface MailMessage { to: string; subject: string; text: string; fromName?: string }
export interface Mailer { send(msg: MailMessage): Promise<void> }
export class MemoryMailer implements Mailer {
  sent: MailMessage[];
  /** Addresses whose mail is refused, as a provider refuses one: `send` rejects and keeps nothing. For tests and the development server. */
  readonly refusing: Set<string>;
}

// server/src/automations/mail.ts
/** What an email action needs of its run: who sends, the record's values as text by field id (none for a run with no record), and today's date in the account's zone. */
export interface MailJob {
  runId: string; action: Extract<StoredAction, { kind: 'email' }>; table: TableDef;
  automationName: string; appName: string; accountId: string; accountName: string;
  shown: Readonly<Record<string, string>>; today: string;
}
/** Sends the action's email to each address not yet sent to for this run. Answers the outcome; it throws only what the worker tries again (`busy`). */
export async function sendEmail(deps: WorkerDeps, job: MailJob): Promise<RunOutcome>;
```

- `WorkerDeps` gains `mailTimeoutMs?: number` (`AUTOMATION_LIMITS.mailTimeoutSeconds * 1000` unless given). The runner (Task 10) builds `shown` from the exact record: for each field of the table, `cellOf(value, fieldValueKind(field, scope) ?? 'text')` as its text (nothing for an empty cell; a link its record's name; yes or no for a checkbox; files by their names; a number without the zeros at the end of its fraction).
- **`sendEmail`**, in order:
  1. **Who.** Each `to` in order: a typed address as it is; a field's text without the white space around it, which must be an address (`runWords.noAddress(<field's name>)` when empty, `runWords.badAddress(<name>, <text>)` when not one). Any that fails ends the action before anything is sent. The same address twice, ignoring case, is one recipient. A recipient's **part** is its place among them, from 1.
  2. **What.** The subject is `subjectLine(fillTemplate(subject, shown))`, or the automation's name when that leaves nothing; the text is `fillTemplate(body, shown)`, cut to 100,000 characters, then a blank line and `mailFooter(appName, automationName)`. Every message is plain text with `fromName: accountName`.
  3. **Already sent.** `select part from core.automation_effects where run_id = $1 and action_id = $2`: those recipients are not sent to again.
  4. **The day's count.** For the `n` recipients left: `insert into core.automation_mail (account_id, day, sent) values ($1, $2::date, $3) on conflict (account_id, day) do update set sent = core.automation_mail.sent + excluded.sent where core.automation_mail.sent + excluded.sent <= $4 returning sent`, the day today in the account's zone and `$4` `AUTOMATION_LIMITS.mailsPerDay`. No row back: failed, `RUN_MESSAGES.mailLimit`, nothing sent.
  5. **Sending**, one recipient after another: `mailer.send`, raced against `mailTimeoutMs`. Sent: `insert into core.automation_effects (run_id, action_id, part) values ($1, $2, $3) on conflict do nothing`. Refused, or not answered in time: the count of those not sent is given back (`update core.automation_mail set sent = sent - $3 where account_id = $1 and day = $2`), the refusal is logged with the run's id (`log.warn`, with no address and none of the mail), and the action fails with `runWords.mailRefused(<address>)`; the recipients after it are not tried.
  6. Done: `runWords.sent(<every recipient's address, in order>)`.
- A mail is noted only after it is sent, so a server that stops between a send and its note sends that one mail again when the run is taken again: one recipient, once more, never a mail lost unseen.
- **Dev routes** (`config.devMode` only, beside `/api/dev/last-email` in `server/src/app.ts`): `PUT /api/dev/mail-refused` with `{ to, refused }` adds the address to, or takes it from, the mailer's `refusing` when the mailer has one (204; a body without a text `to` and a boolean `refused` is `invalid`, `That request could not be read`).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/automation-mail.test.ts
import type { AutomationInput } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { listRuns, runAgain } from '../src/automations/log.js';
import { Worker } from '../src/automations/worker.js';
import type { Mailer } from '../src/mail/mailer.js';
import { RecordStore } from '../src/records/store.js';
import { NOW, buildFarm, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const FOOTER = '\n\nSent by the automation "New work order" in the Farm app.';
const LIMIT = 'This account has sent its 200 automation emails for today, so this one was not sent. More can be sent tomorrow.';
type Email = Extract<AutomationInput['actions'][number], { kind: 'email' }>;
const mail = (to: Email['to'], subject = 'Overdue: {Title}', body = 'Machine: {Machine}\nDue: {Due}'): Pick<AutomationInput, 'trigger' | 'actions'> =>
  ({ trigger: { kind: 'added' }, actions: [{ id: '', kind: 'email', to, subject, body }] });
const typed = (...addresses: string[]) => addresses.map((address) => ({ kind: 'address' as const, address }));
const order = (m: Farm, values: Record<string, unknown> = {}) =>
  m.store.create(m.ctx, m.orders, { [m.f.title]: 'Hydraulic leak', [m.f.machine]: m.r.jd.id, [m.f.due]: '2026-12-09', [m.f.status]: 'Open', [m.f.hours]: '1.50', ...values });
const last = async (m: Farm) => {
  const r = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  return [r.status, r.outcomes.map((o) => `${o.status}: ${o.text}`)];
};
const sentToday = async (m: Farm) => (await m.h.pool.query(`select day::text as day, sent from core.automation_mail order by day`)).rows;

test('an email is sent as plain text from the account, its placeholders filled with the record\'s values as they are shown, with a line saying what sent it', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), 'Overdue: {Title}',
    'Machine: {Machine}\nDue: {Due}\nHours: {Hours}\nTotal: {Total}\nStatus: {Status}\nClosed: {Closed on}'));
  await order(m);
  const before = m.h.mailer.sent.length;                                              // the sign-up's own mail
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before)).toEqual([{ to: 'foreman@example.com', fromName: 'Test Farm', subject: 'Overdue: Hydraulic leak',
    text: `Machine: JD 8245R\nDue: 2026-12-09\nHours: 1.5\nTotal: 142.5\nStatus: Open\nClosed: ${FOOTER}` }]);
  expect(await last(m)).toEqual(['done', ['done: Sent to foreman@example.com.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 1 }]);
});

test('a template is filled once: what a record holds is text, never a placeholder, and a subject is one line', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('foreman@example.com'), '{Title}', 'About {Title}.'));
  const before = m.h.mailer.sent.length;
  await order(m, { [m.f.title]: 'Leak\r\n{Due} {Title}  again' });
  await order(m, { [m.f.title]: '   ' });
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => [s.subject, s.text])).toEqual([
    ['Leak {Due} {Title} again', `About Leak\r\n{Due} {Title}  again.${FOOTER}`],
    ['New work order', `About    .${FOOTER}`]]);                                       // a subject left with nothing is the automation's name
});

test('an address held in a field is used as it is written there; one that is empty, or not an address, fails the action before anything is sent', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail([...typed('office@example.com'), { kind: 'field', fieldId: m.f.foreman }, ...typed('OFFICE@example.com')]));
  const before = m.h.mailer.sent.length;
  await order(m, { [m.f.foreman]: '  boss@example.com ' });
  await m.h.worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.to)).toEqual(['office@example.com', 'boss@example.com']);   // the same address twice is sent to once
  expect(await last(m)).toEqual(['done', ['done: Sent to office@example.com, boss@example.com.']]);
  await order(m);
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Foreman email is empty on this record, so there was no address to send to.']]);
  await order(m, { [m.f.foreman]: 'ask Dave' });
  await m.h.worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: Foreman email holds "ask Dave", which is not an email address.']]);
  expect(m.h.mailer.sent.length).toBe(before + 2);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 2 }]);
});

test('an email refused for one of three addresses fails the run and is counted for none it did not reach; Run again sends only to those not yet sent to', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com', 'b@example.com', 'c@example.com')));
  const warned: unknown[][] = [];
  const store = new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW });
  const worker = new Worker({ pool: m.h.pool, mailer: m.h.mailer, store, now: () => NOW, log: { warn: (...args) => { warned.push(args); }, error: () => undefined } });
  const before = m.h.mailer.sent.length;
  m.h.mailer.refusing.add('b@example.com');
  await order(m);
  await worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.to)).toEqual(['a@example.com']);
  expect(await last(m)).toEqual(['failed', ['failed: The email to b@example.com could not be sent.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 1 }]);
  // The refusal is in the server's log by its run, with no address and nothing of the mail.
  expect(JSON.stringify(warned)).not.toMatch(/example\.com|Hydraulic/);
  expect(warned).toHaveLength(1);
  m.h.mailer.refusing.clear();
  const failed = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!;
  await runAgain(m.h.pool, m.store, m.ctx, failed.id);
  await worker.drain();
  expect(m.h.mailer.sent.slice(before).map((s) => s.to)).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
  expect(await last(m)).toEqual(['done', ['done: Sent to a@example.com, b@example.com, c@example.com.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 3 }]);
});

test('the 201st email of a day is not sent, and says so; the count is the account\'s own, by its own day', async () => {
  let clock = NOW;
  const m = await buildFarm(makeHarness, { now: () => clock });
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com', 'b@example.com')));
  await m.h.pool.query(`insert into core.automation_mail (account_id, day, sent) values ($1, '2026-12-10', 199)`, [m.ctx.accountId]);
  const before = m.h.mailer.sent.length;
  await order(m);
  await m.h.worker.drain();
  expect([await last(m), m.h.mailer.sent.length - before]).toEqual([['failed', [`failed: ${LIMIT}`]], 0]);   // two would make 201: neither is sent
  await m.h.pool.query(`update core.automation_mail set sent = 198`);
  await order(m);
  await m.h.worker.drain();
  expect([(await last(m))[0], m.h.mailer.sent.length - before]).toEqual(['done', 2]);
  await order(m);
  await m.h.worker.drain();
  expect((await last(m))[0]).toBe('failed');
  // 07:30 UTC on the 11th is still the 10th in Los Angeles; at 09:00 it is the 11th there, and a new count.
  clock = new Date('2026-12-11T07:30:00Z');
  await order(m);
  await m.h.worker.drain();
  expect((await last(m))[0]).toBe('failed');
  clock = new Date('2026-12-11T09:00:00Z');
  await order(m);
  await m.h.worker.drain();
  expect([(await last(m))[0], await sentToday(m)]).toEqual(['done', [{ day: '2026-12-10', sent: 200 }, { day: '2026-12-11', sent: 2 }]]);
});

test('a mail provider that never answers is given up on, and the run fails as for a refusal', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'New work order', mail(typed('a@example.com')));
  const silent: Mailer = { send: () => new Promise<void>(() => undefined) };
  const worker = new Worker({ pool: m.h.pool, mailer: silent, mailTimeoutMs: 20, now: () => NOW, log: { warn: () => undefined, error: () => undefined },
    store: new RecordStore(m.h.pool, authorize, { watch: m.h.outbox, now: () => NOW }) });
  await order(m);
  await worker.drain();
  expect(await last(m)).toEqual(['failed', ['failed: The email to a@example.com could not be sent.']]);
  expect(await sentToday(m)).toEqual([{ day: '2026-12-10', sent: 0 }]);
});
```

Added to `server/test/dev-route.test.ts`:

```ts
test('the dev mail routes: an address can be set to refuse mail and back, and the last email says who it was from', async () => {
  const h = await makeHarness();
  const refuse = (refused: unknown) => h.app.inject({ method: 'PUT', url: '/api/dev/mail-refused', payload: { to: 'a@example.com', refused } });
  expect((await refuse(true)).statusCode).toBe(204);
  await expect(h.mailer.send({ to: 'a@example.com', subject: 'x', text: 'y' })).rejects.toThrow();
  expect((await refuse(false)).statusCode).toBe(204);
  await h.mailer.send({ to: 'a@example.com', subject: 'Hello', text: 'there', fromName: 'Calaway Farms' });
  expect((await get(h, 'a@example.com')).json()).toEqual({ to: 'a@example.com', subject: 'Hello', text: 'there', fromName: 'Calaway Farms' });
  expect((await refuse('yes')).statusCode).toBe(422);
  const plain = await makeHarness({ devMode: false });
  expect((await plain.app.inject({ method: 'PUT', url: '/api/dev/mail-refused', payload: { to: 'a@example.com', refused: true } })).statusCode).toBe(404);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automation-mail dev-route`
Expected: FAIL in `automation-mail.test.ts` at each run's result (`failed`, `Something went wrong running this. Run it again.`, where the email's outcome is expected), and in the new dev-route test with 404 for `PUT /api/dev/mail-refused`.

- [ ] **Step 3: Give `MailMessage` its `fromName` and `MemoryMailer` its `refusing`; write `mail.ts`; run email actions through it; add the dev route**

`ConsoleMailer` prints `from=<fromName>` after `to=` when a mail has one.

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an automation sends plain-text email from the account, each address once for a run, up to 200 a day, and says in the log when one was refused"
```

---

### Task 16: The minute tick: schedules and dates, catching up, and the log's sweep

**Lane:** S

**Files:**
- Create: `server/src/automations/tick.ts`, `server/test/automation-tick.test.ts`
- Modify: `server/src/automations/run.ts` (a run with no record: finding the records, or running with none), `server/src/automations/start.ts` (the tick and the sweep started and stopped with the worker), `server/src/automations/routes.ts` (the dev route `POST /api/dev/automations/tick`)
- Test: `server/test/automation-tick.test.ts`

**Interfaces:**
- Consumes: Tasks 9, 10, 11 and 15; `dueDays`, `isTimeOfDay` (`@shortline/shared/automations`); `addDays`; `startSweeper` (`server/src/files/sweeper.ts`: runs a function now and then at an interval, never two at a time, and waits for the one in progress when stopped); `withTransaction`.
- Produces:

```ts
// server/src/automations/tick.ts
/** The key of the advisory lock a tick holds, so two server processes never both queue the same minute. */
export const TICK_LOCK = 6_061_201;
export interface TickDeps { pool: Pool; log: StoreLog; now?: () => Date }
/**
 * One tick. Under the advisory lock, in one transaction: queues what fell due since the last tick, at most
 * `AUTOMATION_LIMITS.catchUpHours` back (the first tick ever looks one minute back), and notes this tick's time. Answers
 * how many runs it queued, or null when another process holds the lock.
 */
export async function tick(deps: TickDeps): Promise<{ queued: number } | null>;
/** Queues a run for each date or schedule automation, of every app or of one, for each day it fell due after `from` and up to `to`: each automation and day once, however often it is asked. Takes no lock and leaves the clock's row alone. */
export async function tickWindow(pool: Pool, log: StoreLog, from: Date, to: Date, appId?: string): Promise<number>;
/** Removes finished runs older than `AUTOMATION_LIMITS.logDays` days, each app's finished runs past its newest `logRuns`, and counts of mail older than a week. Answers how many runs it removed. */
export async function sweepRuns(pool: Pool, now: Date): Promise<number>;
```

- **`tick`**: `withTransaction`; `select pg_try_advisory_xact_lock($1)` with `TICK_LOCK` (false: answer null); `select ticked_at from core.automation_clock`; `from` is `ticked_at`, but no earlier than 24 hours before `now()`, and one minute before `now()` when it is null; when `from` is before `now()`, `tickWindow(pool, log, from, now())`; `update core.automation_clock set ticked_at = $1`; commit, which gives the lock back. A tick that fails changes nothing and is logged; the next covers its window.
- **`tickWindow`**: one statement reads `a.id, a.app_id, a.definition->'trigger' as trigger, c.time_zone` for every automation that is on with `trigger_kind in ('date', 'schedule')` (of one app when `appId` is given), joined through `core.apps` to `core.accounts`. A trigger whose stored shape `dueDays` cannot read (no time of day, no repeat) is skipped with a warning in the log. For each, `dueDays(trigger, time_zone, from, to)`; then one statement queues a run with no record for each automation and day:

```sql
insert into core.automation_runs (automation_id, app_id, event, due_key, status)
select u.automation_id, u.app_id, u.event, u.due_key, 'queued'
  from unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[]) as u(automation_id, app_id, event, due_key)
  join core.automations a on a.id = u.automation_id and a.enabled
on conflict (automation_id, (coalesce(record_id, 0)), due_key) where due_key is not null do nothing
```

  The unique index is what makes every due run one run: a tick repeated after a failure, a window caught up twice, and a time of day that comes twice when the clocks go back all meet it.
- **A run with no record** (`runClaimed`, after its automation is checked; Task 10's step 3):
  - its automation's trigger is a `date`, or a `schedule` with `each`: the run **finds the records**. `ids = store.matching(auto, table, { filter, on }, AUTOMATION_LIMITS.scheduleRecords + 1)`, with `on` for a date trigger `{ fieldId, date: addDays(<the run's due day>, -days) }` (two days before Due is the day Due is two days after) and none for a schedule. A run is queued for each of the first 1,000, with the same event and due day, `cause_run_id` this run, in id order, `on conflict … do nothing` on the same index. The run is `done` with the one outcome `runWords.matched(<how many>)` (its `actionId` is `''`); with more than 1,000 it is `stopped` with `RUN_MESSAGES.matchedTooMany` as its note and `runWords.matched(1000)`. It runs no action itself. A run that found records counts as neither done nor failed for its automation's count of failed runs; one that fails (its conditions no longer fit; the search cut off three times) counts as failed.
  - its trigger is a `schedule` without `each`: its actions run with no record (`cause.forRecord` null, `shown` empty), as the check allows them.
  - its trigger is anything else (the automation was changed since the run was queued): stopped, `RUN_MESSAGES.changedSince`.
- The conditions of a schedule and a date are judged when the records are found, with today's date then; a record's own run is not judged again.
- **The process.** `makeAutomations` (`server/src/automations/start.ts`): `start()` also starts `startSweeper(() => tick({ pool, log, now }).then((t) => { if (t && t.queued > 0) worker.nudge(); }), 60_000)` and `startSweeper(() => sweepRuns(pool, now()), 3_600_000)`; `stop()` stops both, then the worker. So a server that starts ticks at once (catching up), then every minute.
- **`sweepRuns`**: `delete from core.automation_runs where status in ('done', 'failed', 'stopped') and finished_at < $1::timestamptz - make_interval(days => $2)`; then `delete from core.automation_runs r using (select id, row_number() over (partition by app_id order by id desc) as n from core.automation_runs) k where r.id = k.id and k.n > $1 and r.status in ('done', 'failed', 'stopped')`; then `delete from core.automation_mail where day < $1::date - 7`.
- **Dev route** (`config.devMode` and a worker): `POST /api/dev/automations/tick` with `{ appId, from, to }` (an app id and two ISO instants, else `invalid`, `That request could not be read`) answers `{ queued: await tickWindow(pool, app.log, from, to, appId) }` and nudges the worker (which does nothing in a harness, whose worker is not started).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/automation-tick.test.ts
import { makeAutomations } from '../src/automations/start.js';
import { TICK_LOCK, sweepRuns, tick, tickWindow } from '../src/automations/tick.js';
import { listRuns } from '../src/automations/log.js';
import { qualified } from '../src/tenant/names.js';
import { NOW, buildFarm, overdue, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined, error: () => undefined };
const at = (iso: string) => new Date(iso);
/** Every run, oldest first: its automation, record, due day, status and note. */
const rows = async (m: Farm) => (await m.h.pool.query(
  `select a.name, r.record_id::text as record, r.due_key, r.event, r.status, r.note, r.cause_run_id is not null as caused from core.automation_runs r
     join core.automations a on a.id = r.automation_id order by r.id`)).rows;
const order = (m: Farm, title: string, status: string, due: string | null) =>
  m.store.create(m.ctx, m.orders, { [m.f.title]: title, [m.f.machine]: m.r.jd.id, [m.f.status]: status, ...(due ? { [m.f.due]: due } : {}) });

test('a tick queues each due automation once, by its own account\'s clock, and only those that are on', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await m.automate(m.orders, 'Off', { ...overdue(m), enabled: false });
  await m.automate(m.orders, 'At seven', { ...overdue(m), trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '07:00', each: true } });
  await m.automate(m.orders, 'On Fridays', { ...overdue(m), trigger: { kind: 'schedule', repeat: { every: 'week', days: [5] }, at: '06:00', each: true } });
  // Another account, on UTC: its 06:00 was eight hours ago.
  const other = await buildFarm(async () => m.h);
  await other.h.pool.query(`update core.accounts set time_zone = 'UTC' where id = $1`, [other.ctx.accountId]);
  await other.automate(other.orders, 'Theirs', overdue(other));
  // 14:00 UTC on Thursday 10 December is 06:00 in Los Angeles.
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW)).toBe(1);
  expect(await rows(m)).toEqual([{ name: 'Overdue', record: null, due_key: '2026-12-10', event: 'schedule', status: 'queued', note: null, caused: false }]);
  // Asked again, and over a wider window that holds the same morning: nothing more.
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW)).toBe(0);
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:00:00Z'), at('2026-12-10T14:30:00Z'))).toBe(0);
  // An hour on it is seven; for one app only, the other account's automation is left alone even when its time comes.
  expect(await tickWindow(m.h.pool, quiet, NOW, at('2026-12-10T15:00:00Z'), m.appId)).toBe(1);
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-11T05:59:00Z'), at('2026-12-11T06:00:00Z'), m.appId)).toBe(0);
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-11T05:59:00Z'), at('2026-12-11T06:00:00Z'))).toBe(1);
  expect((await rows(m)).map((r) => [r.name, r.due_key])).toEqual([['Overdue', '2026-12-10'], ['At seven', '2026-12-10'], ['Theirs', '2026-12-11']]);
});

test('each morning at 06:00 the overdue work orders that are not done are emailed, one run and one email for each, and the log says how many were found', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue work orders', overdue(m));
  const late = await order(m, 'Hydraulic leak', 'Open', '2026-12-09');
  const later = await order(m, 'Seat cushion', 'Waiting', '2026-11-30');
  await order(m, 'Tyres', 'Done', '2026-12-01');
  await order(m, 'Filter', 'Open', '2026-12-10');                                     // due today: not overdue yet
  await order(m, 'No date', 'Open', null);
  await m.h.pool.query(`update core.automations set failed_in_a_row = 5 where id = $1`, [a.id]);
  const before = m.h.mailer.sent.length;
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toEqual({ queued: 1 });
  // The run that finds the records is run alone first: it queues one run for each, and is neither a failure nor a success of the automation.
  expect(await m.h.worker.runNext()).toBe(true);
  expect(await rows(m)).toEqual([
    { name: 'Overdue work orders', record: null, due_key: '2026-12-10', event: 'schedule', status: 'done', note: null, caused: false },
    { name: 'Overdue work orders', record: late.id, due_key: '2026-12-10', event: 'schedule', status: 'queued', note: null, caused: true },
    { name: 'Overdue work orders', record: later.id, due_key: '2026-12-10', event: 'schedule', status: 'queued', note: null, caused: true }]);
  expect((await m.h.pool.query('select failed_in_a_row from core.automations where id = $1', [a.id])).rows[0].failed_in_a_row).toBe(5);
  expect(await m.h.worker.drain()).toBe(2);
  expect(m.h.mailer.sent.slice(before)).toEqual([
    { to: 'foreman@example.com', fromName: 'Test Farm', subject: 'Overdue: Hydraulic leak',
      text: 'Machine: JD 8245R\nDue: 2026-12-09\n\nSent by the automation "Overdue work orders" in the Farm app.' },
    { to: 'foreman@example.com', fromName: 'Test Farm', subject: 'Overdue: Seat cushion',
      text: 'Machine: JD 8245R\nDue: 2026-11-30\n\nSent by the automation "Overdue work orders" in the Farm app.' }]);
  const log = (await listRuns(m.h.pool, m.store, m.ctx, {})).runs;
  expect(log.map((r) => [r.record?.label ?? null, r.status, r.outcomes.map((o) => o.text)])).toEqual([
    ['Seat cushion', 'done', ['Sent to foreman@example.com.']], ['Hydraulic leak', 'done', ['Sent to foreman@example.com.']],
    [null, 'done', ['2 records matched. Each has a run of its own.']]]);
  // The same morning ticked again finds nothing new to queue; the clock is where the tick left it.
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toEqual({ queued: 0 });
  expect((await m.h.pool.query('select ticked_at from core.automation_clock')).rows[0].ticked_at).toEqual(NOW);
  // Next morning with nothing overdue any more: the run says none matched.
  for (const o of [late, later]) await m.store.update(m.ctx, m.orders, o.id, 1, { [m.f.status]: 'Done' });
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-11T13:59:00Z'), at('2026-12-11T14:00:00Z'))).toBe(1);
  await m.h.worker.drain();
  expect((await listRuns(m.h.pool, m.store, m.ctx, {})).runs[0]!.outcomes.map((o) => o.text)).toEqual(['No records matched.']);
  expect(m.h.mailer.sent.length).toBe(before + 2);
});

test('a server that was down catches up for at most 24 hours, each due run once; the first tick ever looks back one minute', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  const deps = (now: string) => ({ pool: m.h.pool, log: quiet, now: () => at(now) });
  // Never ticked: half a minute after 06:00 the minute before holds it.
  expect(await tick(deps('2026-12-10T14:00:30Z'))).toEqual({ queued: 1 });
  // Down from 13:30 on the 11th to 15:00: the 06:00 in between is queued when it is back.
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-11T13:30:00Z')]);
  expect(await tick(deps('2026-12-11T15:00:00Z'))).toEqual({ queued: 1 });
  // Down for three days: only the last 24 hours are caught up, so one morning, not three.
  expect(await tick(deps('2026-12-14T15:00:00Z'))).toEqual({ queued: 1 });
  expect((await rows(m)).map((r) => r.due_key)).toEqual(['2026-12-10', '2026-12-11', '2026-12-14']);
  // A clock set back does nothing, and puts the tick's time where it is told.
  expect(await tick(deps('2026-12-14T10:00:00Z'))).toEqual({ queued: 0 });
});

test('two ticks at once: one does the work, and the other leaves it to it', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  const holder = await m.h.pool.connect();
  try {
    await holder.query('select pg_advisory_lock($1)', [TICK_LOCK]);
    expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toBeNull();
    expect(await rows(m)).toEqual([]);
  } finally {
    await holder.query('select pg_advisory_unlock($1)', [TICK_LOCK]);
    holder.release();
  }
  expect(await tick({ pool: m.h.pool, log: quiet, now: () => NOW })).toEqual({ queued: 1 });
});

test('a date arrives: two days before Due at 06:00, for the records due that day that meet the conditions; a date changed gets a run of its own', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Due soon', { ...overdue(m), trigger: { kind: 'date', fieldId: m.f.due, days: -2, at: '06:00' },
    filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'isNot', value: 'Done' }] } });
  const soon = await order(m, 'Belt', 'Open', '2026-12-12');
  await order(m, 'Done already', 'Done', '2026-12-12');
  const later = await order(m, 'Filter', 'Open', '2026-12-13');
  const morning = async (day: string) => {
    await tickWindow(m.h.pool, quiet, at(`${day}T13:59:00Z`), at(`${day}T14:00:00Z`));
    await m.h.worker.drain();
    return (await rows(m)).filter((r) => r.record !== null).map((r) => [r.record, r.due_key]);
  };
  expect(await morning('2026-12-10')).toEqual([[soon.id, '2026-12-10']]);
  expect(await morning('2026-12-11')).toEqual([[soon.id, '2026-12-10'], [later.id, '2026-12-11']]);
  // Belt is put off to the 14th: on the 12th it is two days before its Due again, and runs again.
  await m.store.update(m.ctx, m.orders, soon.id, 1, { [m.f.due]: '2026-12-14' });
  expect((await morning('2026-12-12')).slice(2)).toEqual([[soon.id, '2026-12-12']]);
  expect(m.h.mailer.sent.slice(-3).map((s) => s.subject)).toEqual(['Overdue: Belt', 'Overdue: Filter', 'Overdue: Belt']);
});

test('a schedule that runs once with no record runs its actions once; one that matches more than 1,000 records runs the first 1,000 and says so', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'First of the month', { trigger: { kind: 'schedule', repeat: { every: 'month', day: 10 }, at: '06:00', each: false }, actions: [
    { id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'Read the meters', body: 'It is the tenth.' },
    { id: '', kind: 'add', tableId: m.history.id, values: [{ fieldId: m.f.hMachine, source: { from: 'fixed', value: { id: m.r.jd.id, label: null } } }, { fieldId: m.f.hDay, source: { from: 'today' } }] }] });
  expect(await tickWindow(m.h.pool, quiet, at('2026-12-10T13:59:00Z'), NOW)).toBe(1);
  expect(await m.h.worker.drain()).toBe(1);
  expect((await listRuns(m.h.pool, m.store, m.ctx, {})).runs.map((r) => [r.record, r.status, r.outcomes.map((o) => o.text)])).toEqual([
    [null, 'done', ['Sent to office@example.com.', expect.stringMatching(/^Added .+ to Service History\.$/)]]]);
  expect(m.h.mailer.sent.at(-1)).toMatchObject({ subject: 'Read the meters', text: 'It is the tenth.\n\nSent by the automation "First of the month" in the Farm app.' });
  expect((await m.store.list(m.ctx, m.history, {})).items.map((r) => r.values[m.f.hDay])).toEqual(['2026-12-10']);

  const every = await m.automate(m.units, 'Every unit', { trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.inventory, source: { from: 'fixed', value: '0' } }] }] });
  await m.h.pool.query(`insert into ${qualified(m.ctx.accountId, m.units.id)} (created_by, updated_by) select $1, $1 from generate_series(1, 1000)`, [m.ctx.userId]);   // 1,002 with the two there
  await tickWindow(m.h.pool, quiet, at('2026-12-11T13:59:00Z'), at('2026-12-11T14:00:00Z'), m.appId);
  await m.h.worker.runNext();
  const found = (await m.h.pool.query(`select status, note, outcomes from core.automation_runs where automation_id = $1 and record_id is null`, [every.id])).rows[0];
  expect([found.status, found.note, found.outcomes.map((o: { text: string }) => o.text)]).toEqual([
    'stopped', 'More than 1,000 records matched, so only the first 1,000 were run.', ['1,000 records matched. Each has a run of its own.']]);
  expect((await m.h.pool.query(`select count(*)::int as n from core.automation_runs where automation_id = $1 and record_id is not null`, [every.id])).rows[0].n).toBe(1000);
  // Changed to another trigger before its run was taken: the run it left is stopped, saying so.
  await m.h.pool.query(`delete from core.automation_runs where automation_id = $1`, [every.id]);
  await tickWindow(m.h.pool, quiet, at('2026-12-12T13:59:00Z'), at('2026-12-12T14:00:00Z'), m.appId);
  await m.h.pool.query(`update core.automations set trigger_kind = 'added', definition = jsonb_set(definition, '{trigger}', '{"kind":"added"}') where id = $1`, [every.id]);
  await m.h.worker.runNext();
  expect((await m.h.pool.query(`select status, note from core.automation_runs where automation_id = $1`, [every.id])).rows).toEqual([
    { status: 'stopped', note: 'Not run: the automation was changed before this could run.' }]);
});

test('the log keeps 90 days and each app\'s newest 10,000 runs, whichever is less, and never drops a run that is still to do', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.orders, 'Overdue', overdue(m));
  const add = (n: number, status: string, age: string) => m.h.pool.query(
    `insert into core.automation_runs (automation_id, app_id, event, status, created_at, finished_at)
     select $1, $2, 'schedule', $3, $5::timestamptz - $4::interval, case when $3 = 'queued' then null else $5::timestamptz - $4::interval end from generate_series(1, $6)`,
    [a.id, m.appId, status, age, NOW, n]);
  await add(3, 'done', '91 days');
  await add(1, 'queued', '91 days');
  await add(2, 'failed', '89 days');
  expect(await sweepRuns(m.h.pool, NOW)).toBe(3);
  expect((await m.h.pool.query('select status, count(*)::int as n from core.automation_runs group by status order by status')).rows).toEqual([{ status: 'failed', n: 2 }, { status: 'queued', n: 1 }]);
  await add(10_050, 'done', '1 day');
  expect(await sweepRuns(m.h.pool, NOW)).toBe(52);                                     // 10,053 runs: the 53 oldest go, but for the one of them still waiting
  expect((await m.h.pool.query('select count(*)::int as n, count(*) filter (where status = \'queued\')::int as waiting from core.automation_runs')).rows[0]).toEqual({ n: 10_001, waiting: 1 });
  await m.h.pool.query(`insert into core.automation_mail (account_id, day, sent) values ($1, '2026-12-01', 5), ($1, '2026-12-09', 7)`, [m.ctx.accountId]);
  await sweepRuns(m.h.pool, NOW);
  expect((await m.h.pool.query('select day::text as day from core.automation_mail')).rows).toEqual([{ day: '2026-12-09' }]);
});

test('a server process ticks when it starts and its worker runs what the tick queued; the dev route ticks a window for one app', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.orders, 'Overdue', overdue(m));
  await order(m, 'Hydraulic leak', 'Open', '2026-12-09');
  await m.h.pool.query(`update core.automation_clock set ticked_at = $1`, [at('2026-12-10T13:59:00Z')]);
  const automations = makeAutomations({ pool: m.h.pool, mailer: m.h.mailer, now: () => NOW, log: quiet });
  automations.start();
  try {
    // Nothing here calls the tick or the worker: the test waits for the process's own first pass.
    await vi.waitFor(async () => expect((await rows(m)).map((r) => r.status)).toEqual(['done', 'done']), { timeout: 5000 });
  } finally {
    await automations.stop();
  }
  expect(m.h.mailer.sent.at(-1)).toMatchObject({ subject: 'Overdue: Hydraulic leak' });
  const body = { appId: m.appId, from: '2026-12-11T13:59:00Z', to: '2026-12-11T14:00:00Z' };
  const ticked = await m.h.app.inject({ method: 'POST', url: '/api/dev/automations/tick', headers: { cookie: m.cookie }, payload: body });
  expect([ticked.statusCode, ticked.json()]).toEqual([200, { queued: 1 }]);
  expect((await m.h.app.inject({ method: 'POST', url: '/api/dev/automations/tick', payload: { ...body, from: 'yesterday' } })).statusCode).toBe(422);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- automation-tick`
Expected: FAIL, cannot find module `../src/automations/tick.js`.

- [ ] **Step 3: Write `tick.ts`; teach `runClaimed` the runs with no record; start and stop the tick and the sweep in `start.ts`; add the dev route and `Worker.runNext`**


- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a tick each minute queues the schedules and dates that fell due, once each and up to a day late, their records found by a run of their own; the log is swept hourly"
```

---

### Task 17: The person field in automations: email to the person a field holds, and no `is me` (skipped while the code has no person field kind)

**Lane:** S

This task is built only if, when stage 6 is built, `FieldType` in `shared/src/types.ts` has a kind whose value is a person of the account. The code this plan was written against has none (`'text' | 'number' | 'date' | 'checkbox' | 'choice' | 'link' | 'lookup' | 'rollup' | 'formula' | 'attachment'`). Stage 5's plan (`docs/plans/2026-12-10-shortline-stage-5-permission-rules.md`) adds one, `user`, shown to people as **Person**: a column that references `core.users`, read as `UserValue` (the person's id and name, in the shape of a link's value), with the conditions `is me`, `is not me`, `is`, `is not`, `is empty`, `is not empty`. If that is what the code holds, the task is built as below; if the kind is not there, it is skipped whole: nothing in Tasks 1 to 16 or 18 depends on it, and the notes of Task 18 say the option is not there. Its names are fitted to the person field as built.

**Files (when built):**
- Modify: `shared/src/types.ts` (`MailTo` gains `{ kind: 'person'; fieldId: string }`), `shared/src/automations.ts` (below), `server/src/automations/mail.ts` (the recipient's address)
- Test: `shared/test/automation-check.test.ts`, `server/test/automation-mail.test.ts` (one test each)

**Interfaces (when built):**
- `checkAutomation`:
  - a `to` of kind `person` names a person field of the table, else `actions.<n>.to.<m>` with a new `AUTOMATION_MESSAGES.toPerson`, `Choose a field that holds a person`; with no record it is `noRecord`;
  - a condition whose operator is `isMe` or `isNotMe` is refused under `filter.<n>` with a new `AUTOMATION_MESSAGES.noMe`, `An automation is not a person, so it has no "me". Choose a person, or is empty.`: an automation judges and runs as the app, and `is me` under its context would match no one;
  - in a copy, a text field takes a person field's value (the person's name); a person field is not among `settableFields`, so no action sets one (the notes say so);
  - `automationUses` counts a `person` recipient's field.
- `runWords` gains `noPerson: (field) => '<field> is empty on this record, so there was no one to send to.'` and `personGone: (field) => '<field> names someone who is no longer in this account.'`.
- In `sendEmail`'s first step a `person` recipient is the email of the person the record's field holds: the id of the exact value, then `select email::text as email from core.users where id = $1 and account_id = $2`. An empty field fails the action with `runWords.noPerson(<field's name>)`; no such user with `runWords.personGone(<field's name>)`. A person invited who has not yet joined is sent to like any other. A placeholder of a person field is the person's name, as `cellOf` already gives a value of that shape.
- The tests: in `automation-check.test.ts`, `a person field: its person can be emailed, and "is me" is no condition of an automation`, with the sound automation, the two refusals and the uses; in `automation-mail.test.ts`, `an email goes to the person a field holds; an empty field, and a person no longer in the account, fail the action in plain words`, with the address sent to and the two outcomes.
- The W lane's part is Step 4 of Task 13.

- [ ] **Step 1: Check whether a person field kind is in the code; with none, skip this task and say so in Task 18's notes**
- [ ] **Step 2: Write the failing tests named above**
- [ ] **Step 3: Add the recipient kind and the refusal of `is me` to the type, the check and the uses; resolve the person's address in `sendEmail`**
- [ ] **Step 4: Run `npm test -w shared && npm test -w server && npm run typecheck -ws --if-present`; expected PASS**
- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an automation's email can go to the person a field holds, and an automation's conditions have no me"
```

---

### Task 18: Checkpoint C: overdue work orders emailed each morning, end to end; README and notes

**Lane:** W (both lanes meet: Tasks 15 to 17 are merged first; this task also writes `README.md` and `docs/notes/stage-1-carryover.md`)

**Files:**
- Modify: `e2e/smoke.spec.ts` (one test), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: `haulingApp`, `api`, `settle` (Tasks 7 and 14); the dev routes `POST /api/dev/automations/tick`, `PUT /api/dev/mail-refused` and `GET /api/dev/last-email`; every label of Tasks 5, 12 and 13.
- Produces:
  - `README.md`:
    - under "What it does", after the reports paragraphs: An app can have up to 50 automations. Each belongs to one table and has a trigger, conditions and one to five actions. It runs when a record is added; when a record is changed, or only when chosen fields change; when a record comes to meet its conditions; a number of days before or after a date in a record, or on the day, at a time of day; or on a schedule (every day, chosen days of the week, or a day of the month, at a time of day), once for each record that meets its conditions (up to 1,000) or once with no record. Times are in the account's time zone. An action sends a plain-text email (to typed addresses or one held in a field, with a field's name in braces replaced by the record's value), adds a record to a table of the app, or changes the record or the record one of its links points to: each field from a typed value, a field of the record, today's date, or, for a number, increased or decreased by a number of the record. Automations never run inside the save that sets them off: the save notes what is to run, and a moment later the server runs it, as the app and not as the person, so a role's limits do not apply to what an automation changes. Every run is in the app's run log with the record it ran for and what each action did; a failed run says what failed and can be run again, which does only what was not done. A change an automation makes can set off other automations, three deep at most. An automation that fails 20 runs in a row is turned off and says so. An account sends at most 200 automation emails a day. The log keeps 90 days, or 10,000 runs an app. A field or a table an automation uses cannot be deleted until the automation stops using it.
    - in "Run it": In development, automation emails are printed in the API's console like the verification email. The schedule is checked once a minute by the API itself; nothing else needs to run.
    - in "Test": the counts of the browser tests (three more app tests in every project than before this stage), and after the sentences on the reports' tests: One designs the farm manager's Add net to inventory on the app page, saves it, reopens it, orders it and checks the field it uses can't be deleted. One saves a load and a finished work order and checks the farm unit's inventory, the closed work order, the new Service History record and the run log, then runs a failed run again. One designs the foreman's Overdue work orders with its email, has the morning's schedule fall due, reads the email, and runs a refused email again. The browser tests' API runs with `SHORTLINE_DEV=1`, whose development-only routes let a test wait for the runs that are waiting, make a schedule's morning fall due, and have the development mailer refuse an address.
    - in "Where things are": `server/src/automations/` holds the automations' service and routes, the runs a save queues (`outbox.ts`), the worker that runs them (`worker.ts`, `run.ts`, `mail.ts`), the minute tick and the log's sweep (`tick.ts`), and the run log (`log.ts`); `shared/src/automations.ts` holds what an automation may be; `web/src/automations/` has the app page's section, the designer and the run log page.
  - `docs/notes/stage-1-carryover.md`:
    - A new section "Automations, later": calling other systems (webhooks); text messages; approvals; a formula as an action's value, and a link set to the record the automation ran for; a dry run of an automation on a chosen record; a schedule that runs once when any record meets its conditions; an email's bounce (today a mail the provider took is `Sent`, whatever became of it); an email in anything but plain text; a literal `{Name}` in an email that is also a field's name (it is always replaced); copying a record's files; `Select all` in `Only when one of these changes`; turning an automation on or off from the app page's list; a filter of the run log by record and by day; a run log entry that links to the records its actions wrote (it names them in words). A `date` trigger looks at the records whose date is the due day when the tick comes: a date changed after that day's time has passed gets no run for that day. `changed` and `reaches` are judged when the record itself is saved: a lookup or rollup that changes because another table's record did sets nothing off. An automation that adds a load's weight to its farm unit does not take it back when the load is changed or deleted; a rollup field is the tool for a total that follows its records. A save that sends a list of files for an attachment field counts as a change even when the list is the same. A run's actions are run for the record as it is when the worker takes the run, a moment after the save, not as it was at the save. Runs are run in the order they were queued by one server process; with more than one process two runs for one record can run out of order. A server stopped between sending an email and noting it sends that one email again when the run is taken again. Each tick reads every date and schedule automation of every account (one indexed statement); at many thousands of accounts it should read only the automations whose time of day lies in the tick's window.
    - Under "Stage 5 (permission rules)" add, or reconcile with what stage 5 built: every automation route needs `design` of the app (`requireDesign(ctx, null)`); the Automations section and the run log are drawn for whoever the list route answers; an automation reads and writes as the app (`automationContext`, role `owner`), so `authorize` must go on answering that context without limits; a record an automation adds or changes carries the automation's id as `created_by` and `updated_by`, which is no user's id; the run log names the record a run ran for only when the reader may see it, but an outcome's words can name a record or a value the reader's role hides.
    - Under "Stage 7 (import)" add: records imported through `RecordStore` set off automations like any others, 50,000 imported records being 50,000 runs; import needs to say whether it does, or to write without the watcher.
    - Under "Stage 8 (account settings)" add: the automation email limit is one number for every account (`AUTOMATION_LIMITS.mailsPerDay`); a mail provider's own rate limits and its bounces are still to meet; an account whose time zone is changed has its schedules follow at the next tick, and a schedule whose time already passed that day in the new zone can run twice that day or not at all.
    - Under "Before real users" add: the measurements of Step 4; each server process runs its own worker and tick (the tick's advisory lock keeps two from queueing the same minute, and `skip locked` two from taking one run), but a second process has not been run; the worker's runs share the pool of ten connections with requests; `GET /api/dev/…` routes exist only with `SHORTLINE_DEV=1`.
    - Under "Known limits" add: an automation's runs are delivered at least once and each write once; a run left by a stopped server is taken again ten minutes after it was claimed; a failed run is run again as the automation is now; deleting an automation deletes its run log; a schedule's day of the month past the month's end runs on its last day; a time of day the clocks skip runs just after the gap, and one they repeat runs once; a server down for more than 24 hours over a schedule's time does not run that morning; the tick comes up to a minute after the time of day; three more rare deadlocks answer `busy` or are tried again (a run's write racing the delete of its own automation; an automation's save racing a delete of a table it names; two runs writing the same two records in opposite orders).
    - Under "Automations, later" also: an action that sets a person field. If Task 17 was skipped: `Email to the person a field holds (there is no person field yet)`.

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added)
test.describe(() => {
  test.use({ timezoneId: middayZone() });
  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  /** The minute before 06:00 and 06:00 itself, `days` days from today, in the browser's time zone, which is the account's. */
  const sixOclock = (page: Page, days: number) => page.evaluate((d) => {
    const now = new Date();
    const six = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, 6, 0, 0);
    return { from: new Date(six.getTime() - 60_000).toISOString(), to: six.toISOString() };
  }, days);

  test('automations by the clock: overdue work orders are emailed at 06:00 in the account\'s time zone, once each, and an email the provider refused is sent when its run is run again', async ({ page, request }, info) => {
    await signUpAndOpenShop(page, request, info);
    const made = await haulingApp(page);
    const today = await localDay(page);
    const to = `foreman+${info.project.name}-${Date.now()}@example.com`;
    const orderOf = (title: string, status: string, due: string) => api<Made>(page, 'POST', `/api/tables/${made.orders}/records`,
      { values: { [made.f.title]: title, [made.f.machine]: made.jd, [made.f.status]: status, [made.f.due]: due } });
    await orderOf('Hydraulic leak', 'Open', addDays(today, -1));
    await orderOf('Tyres', 'Done', addDays(today, -10));
    await orderOf('Filter', 'Waiting', addDays(today, 1));

    // The foreman designs the rule on the app page.
    await page.goto(`/apps/${made.app}/automations/new`);
    await page.getByLabel('Table', { exact: true }).selectOption({ label: 'Work Orders' });
    await page.getByLabel('Automation name', { exact: true }).fill('Overdue work orders');
    const trigger = page.getByRole('group', { name: 'Trigger', exact: true });
    await trigger.getByLabel('Runs when', { exact: true }).selectOption({ label: 'On a schedule' });
    await expect(trigger.getByLabel('Time of day', { exact: true })).toHaveValue('06:00');
    await expect(trigger.getByText('Every day at 06:00', { exact: true })).toBeVisible();
    for (const [n, fieldName, condition, choice] of [[1, 'Due', 'is before', null], [2, 'Status', 'is not', 'Done']] as const) {
      await press(info, page.getByRole('button', { name: 'Add condition', exact: true }));
      const line = page.getByRole('group', { name: `Condition ${n}`, exact: true });
      await line.getByLabel('Field', { exact: true }).selectOption({ label: fieldName });
      await line.getByLabel('Condition', { exact: true }).selectOption({ label: condition });
      if (choice) await line.getByLabel('Choice', { exact: true }).selectOption({ label: choice });
    }
    await press(info, page.getByRole('button', { name: 'Add action', exact: true }));
    const action = page.getByRole('group', { name: 'Action 1', exact: true });
    await action.getByLabel('Does', { exact: true }).selectOption({ label: 'Send an email' });
    await action.getByLabel('Address', { exact: true }).fill(to);
    await action.getByLabel('Subject', { exact: true }).fill('Overdue: ');
    await action.getByLabel('Insert a field in the subject', { exact: true }).selectOption({ label: 'Title' });
    await expect(action.getByLabel('Subject', { exact: true })).toHaveValue('Overdue: {Title}');
    await action.getByLabel('Message', { exact: true }).fill('Machine: {Machine}\nDue: ');
    await action.getByLabel('Insert a field in the message', { exact: true }).selectOption({ label: 'Due' });
    await expect(action.getByLabel('Message', { exact: true })).toHaveValue('Machine: {Machine}\nDue: {Due}');
    if (isPhone(info)) {
      await expectTall(page.locator('.automation-design select'));
      await expectTall(page.locator('.automation-design button'));
      await expectTall(page.locator('.automation-design input:not([type="checkbox"]), .automation-design textarea'));
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'automation-email');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));
    const section = page.getByRole('region', { name: 'Automations', exact: true });
    await expect(section.getByRole('group', { name: 'Overdue work orders, place 1 of 1', exact: true })).toContainText('Work Orders. On');

    // This morning's 06:00 falls due: one work order is overdue and not done, and the foreman is emailed about it.
    const morning = await sixOclock(page, 0);
    expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: made.app, ...morning })).toEqual({ queued: 1 });
    await settle(page, made.app);
    const read = async () => (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(to)}`)).json()) as { subject: string; text: string; fromName: string };
    expect(await read()).toEqual({ to, fromName: 'Calaway Farms', subject: 'Overdue: Hydraulic leak',
      text: `Machine: JD 8245R\nDue: ${addDays(today, -1)}\n\nSent by the automation "Overdue work orders" in the Shop app.` });
    // The same morning again queues nothing: each due run is one run.
    expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: made.app, ...morning })).toEqual({ queued: 0 });

    await press(info, section.getByRole('link', { name: 'Run log', exact: true }));
    const entries = page.getByRole('article');
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText(`Done: Sent to ${to}.`);
    await expect(entries.nth(0).getByRole('link', { name: 'Open Hydraulic leak', exact: true })).toBeVisible();
    await expect(entries.nth(1)).toContainText('Done: 1 record matched. It has a run of its own.');
    await expectNoSidewaysScroll(page, info);

    // Tomorrow's 06:00, with the mail provider refusing the foreman's address: the run fails and says which email.
    await api(page, 'PUT', '/api/dev/mail-refused', { to, refused: true });
    expect(await api(page, 'POST', '/api/dev/automations/tick', { appId: made.app, ...(await sixOclock(page, 1)) })).toEqual({ queued: 1 });
    await settle(page, made.app);
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Failed' });
    await expect(entries).toHaveCount(1);
    await expect(entries.first()).toContainText(`Failed: The email to ${to} could not be sent.`);
    await shot(page, info, 'run-log-failed');
    // The provider takes mail again; the run is run again from the log, and the email arrives.
    await api(page, 'PUT', '/api/dev/mail-refused', { to, refused: false });
    await press(info, entries.first().getByRole('button', { name: 'Run again', exact: true }));
    await expect(page.locator('.run-log [role="status"]')).toHaveText('It will run again shortly.');
    await settle(page, made.app);
    await page.getByLabel('Result', { exact: true }).selectOption({ label: 'Every result' });
    await expect(entries).toHaveCount(4);
    await expect(entries.locator('.run-status')).toHaveText(['Done', 'Done', 'Done', 'Done']);
    expect((await read()).subject).toBe('Overdue: Hydraulic leak');

    // Reopened, the email reads as it was written.
    await page.goto(`/apps/${made.app}`);
    await press(info, section.getByRole('link', { name: 'Edit Overdue work orders', exact: true }));
    await expect(page.getByRole('group', { name: 'Action 1', exact: true }).getByLabel('Subject', { exact: true })).toHaveValue('Overdue: {Title}');
    await expect(page.getByRole('group', { name: 'Action 1', exact: true }).getByLabel('Message', { exact: true })).toHaveValue('Machine: {Machine}\nDue: {Due}');
  });
});
```

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: every shared, server and web test passes; the new browser test passes in `desktop`, `phone` and `phone-webkit` with every earlier one (three more app tests in each project than before this stage), with the screenshots `automation-design`, `automations-section`, `run-log`, `automation-email` and `run-log-failed` for each project.

- [ ] **Step 3: Close any gap the tests show**

- [ ] **Step 4: Measure, on the development machine, against a server started with `tsx`, and write the figures into the notes under "Before real users"**

Six runs each, as the reports' measurements were taken: a save of a load through `POST /api/tables/:tableId/records` on a table with no automation, with one automation with no conditions, and with ten automations each with three conditions on formulas (the time of the request, and the statements it sends, read from the server's log with `log_statement` on in a scratch database); the time from a save's answer to its run being `done`; a schedule that matches 1,000 records, from its tick to its last record's run being done; the server's idle statements a minute (the tick and the worker's passes) with no automation at all.

- [ ] **Step 5: Update the README and the carry-over notes as above, and commit**

```bash
git add -A && git commit -m "test: overdue work orders emailed at six in the account's time zone, end to end, with README and carry-over notes for automations"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a desktop and on a 360 px phone, in Chromium and WebKit: the farm manager designs **Add net to inventory** on the app page, saves it and finds it there with its table and state; a load saved on its page increases its farm unit's Inventory by its Net, exactly, a moment later, and the run log shows the run with the load to open and `Changed North 40 in Farm Units: Inventory increased by 50000.1.`
- A work order whose Status comes to be Done has Closed on set to today in the account's time zone and a record in Service History with its machine and its Total; saving it again while it is Done does nothing more.
- The foreman designs **Overdue work orders** with its email; when 06:00 in the account's time zone falls due, each work order whose Due is before today and whose Status is not Done is emailed to him once, as plain text from the account's name, subject `Overdue: <Title>`, with the machine and the due date and a last line naming the app and the automation; the log says how many records were found.
- A run that failed (the load's Farm unit was empty; the mail provider refused the email) is in the log as `Failed` with what failed in plain words, and `Run again` runs it again once the cause is mended, doing only what was not done: no weight is added twice, no record is added twice, and no address already sent to is sent to again.
- Nothing an automation does happens inside the save that set it off, and no automation can make a save fail by being badly made, deleted or turned off at that moment. A save and the runs it queues are one transaction.
- A run is delivered at least once and each of its writes is made once, whatever stops between: a server stopping mid-run, two workers, a run taken again after ten minutes.
- Conditions are judged by the one filter model, in the database, for the app and not for the person who saved.
- Automations that set each other off stop three deep with a line in the log saying why; an automation that changes its own record does not set itself off; twenty failed runs in a row turn an automation off, which its page and the app page say.
- A date or schedule run falls due by the wall clock of the account's time zone, once for each day whatever the clocks do, is caught up after the server was down for up to 24 hours, and is queued once by however many server processes tick.
- A field or a table an automation uses cannot be deleted, and the refusal names the automations.
- Every automation route needs the right to design the app; another account's or app's ids answer `not_found` alike.
- The worker and the tick start with the server process and stop with it; no test waits on them but the two that test their own timers.

## Decisions made while planning

These are the decisions taken before building; `docs/notes/stage-1-carryover.md` holds what was built and measured. Each is a place where the code as built changed what the stage set out to do, or a choice that was open, with its reason and what it costs if it is wrong.

**Where the code changed what was set out**

- **The queued run carries no values from before and after the write.** The stage set out for the save to write the record's values from before and after it, as `changed` and `reaches` need them, and for the worker to judge. The filter model exists in one form that can judge a record: `filterSql`, as SQL over a read plan (`server/src/records/filterSql.ts`); there is no judging of a filter in TypeScript, and writing one would be a second filter model that must agree with the first on case, white space, periods and negation. So the save itself judges, in its own transaction: it holds the record's row (`for update`) before an update, judges the conditions on what is there, writes, judges again, compares the stored values in the database, and queues a run only for an automation that fired. Nothing races the write, since the row is held from the first read to the commit. Cost if wrong: a save on a table with automations sends up to four statements more (Task 18 measures them), and a save can answer `busy` because a condition's formula was cut off, as it already can for its own read-back; moving the judging to the worker means writing the second filter model and storing two copies of the record with every run.
- **The worker does not hold a run's row while it runs the run.** The stage set out for the worker to take runs with `for update skip locked`, run each action, and write the result. It does take them so, but in one short statement that marks the run `running`; a run left `running` by a server that stopped is taken again ten minutes later. Reason: an action's write is a transaction of the record store's own, on another connection, which notes its effect against the run's row and queues runs against automations' rows; held for the length of a run, the run's row would be one side of a deadlock with the delete of its automation. Cost if wrong: a run in progress when a server dies waits ten minutes (`AUTOMATION_LIMITS.claimMinutes`); the effect rows make the second delivery harmless.
- **"The linked farm unit was deleted" cannot happen.** A record other records link to cannot be deleted (the link's foreign key refuses it, `linkColumnSql`). What can happen, and is worded, is a link left empty (`Farm unit is empty on this record, so there was no record to change.`) and the run's own record deleted before the run (`Not run: the record it was for no longer exists.`). The browser tests fail a run by the first and by a refused email.
- **"The address in the app's settings"** of the stage's example is a typed address on the action, which is one of the three recipients the stage set out; an app has no settings today.
- **No form is blocked from deletion.** The stage set out to block the delete of a field, table or form an automation reads or writes; no trigger or action of this stage reads or writes a form (an action writes through the record store, not through a form), so nothing stops a form's delete.
- **No user field kind exists in the code this plan was written against.** `FieldType` has none, so "the email of a member in a user field" is Task 17 and Step 4 of Task 13, both skipped while the kind is absent. Stage 5's plan adds one (`user`, shown as Person), so both are expected to be built; they are written against that plan's description and fitted to the field as built.
- **`holdProps` and `ConfirmDialog` are not in `web/src/ui.tsx`** but in `web/src/tables/hold.ts` and `web/src/tables/Dialogs.tsx`; `ui.tsx` has `MoveButtons`, `TextField`, `FormAlert` and `Page`. The plan names each where it is.

**To re-read once stage 5 is built**

Stage 5 (permission rules) is built before this stage, from `docs/plans/2026-12-10-shortline-stage-5-permission-rules.md`. This plan is written against the code before it and names, for each thing stage 5 touches, the one function or type it builds on; each is re-read against the code as stage 5 leaves it, and this plan corrected, before Task 1 starts.

- **"May design this app" is `requireDesign(ctx, null)`** (`server/src/schema/service.ts`), called first by every automation service function. Stage 5's plan keeps it as the design check (its roles' service calls it the same way) and has it refuse a designer who is seeing the app as a role. The web shows the Automations section to whoever the list route answers (it draws nothing on `forbidden`), so it needs no flag of its own; stage 5's plan gives the web one (`AppDef.role`, `TableDef.access.design`), which the section and the two pages may use as well. Cost if wrong: one function to swap on the server, one condition on the web.
- **An automation's context is `automationContext(accountId, appId, automationId)`**: an `AccessContext` whose `role` is `owner` and whose `userId` is the automation's id (`server/src/access/context.ts`). It rests on the spec's "the account owner and app admins bypass role rules". Stage 5's plan keeps an owner's context at the four keys it has today, adds `member?: MemberAccess` only for a member, and makes `authorize` a lookup in `member`: a context without it is past every rule, whoever `userId` is. If stage 5 as built decides by looking `userId` up instead, this one function changes, and Task 8's test `conditions are judged for the app …` is the one that fails first (it can then use a real member's context in place of its stand-in for one). Cost if wrong: automations judged or run under a person's limits, silently skipping records.
- **`RecordStore.create`, `update` and `writeAndRead`** are changed by stage 5 (a saved record must still be one its writer can see; the read-back becomes a `view`). Tasks 8 and 9 quote them as they are today and are fitted to them as stage 5 leaves them: the statements this stage adds keep their places relative to the write, its files and the read-back.
- **`listTables(pool, appId)`** (`server/src/schema/service.ts`) is how the automations' service and the runner read every table of an app; the notes have stage 5 give it an access context. Under a designer's context and under the automation's it still answers every table; the calls are fitted to its signature as built.
- **`is me`.** Stage 5's plan adds the conditions `is me` and `is not me` for a person field, meaning the person the context is for. An automation's context is for no person, so Task 17 refuses them in an automation's conditions.
- **The migration is numbered 013**, after stage 5's `012_roles.sql`. It takes the next free number when built, and `migrate.test.ts`'s list of tables is merged with stage 5's.
- **The lock order** gains stage 5's rows between the reports' and the home rows; the automations' rows stay last. `deleteField` gains stage 5's check of roles after the reports'; the automations' check follows both.
- **`web/src/apps/AppPage.tsx`, `web/src/App.tsx` and `e2e/smoke.spec.ts`'s `signUpAndOpenShop`** are also changed by stage 5 (people, roles, a name at sign-up); Task 4's and Task 5's edits are a section at the end of the page and three routes, placed after whatever stage 5 left, and the browser tests use `signUpAndOpenShop` as it then is.

**Choices that were open**

- **A record is "changed" when a stored value of it differs after the save**, compared by the database (`is distinct from` over the row as JSON), so a form saved with the same values sets nothing off and `2` and `2.000` are one number; a save that carries a list of files counts as a change. The fields a `changed` trigger can watch are the ones a person fills in (plain fields and links). A lookup or rollup that changes because another table changed sets nothing off. Cost if wrong: one comparison to widen; the note says what is not seen.
- **`reaches` on an add** fires when the new record meets the conditions, as the stage set out; on a change, only when it did not meet them before that same save.
- **An automation's own change to the record it ran for does not set that automation off again**; every other automation is set off as by a person. Reason: without it `When a record is changed, set a field` would run itself three times and leave a stopped line in the log on every save, and an increase would be made three times. Cost if wrong: a person who wants an automation to feed itself cannot; it is one condition in the store.
- **Depth is counted from 1**: a person's save or a tick queues at 1, a run's write at its own depth plus one, and a run at 4 is written as stopped, never run.
- **Actions stop at the first that fails**; the run is failed, and `Run again` goes on from there. An action is known by an id the server gives it and every save keeps, so a run remembers what it did even after the automation was edited. `Run again` runs the automation as it is now, only for a failed run, only while the automation is on. Cost if wrong: a person cannot re-run a run that was `Done`; that would need a way to say "do it all twice", which the stage's safety is built to prevent.
- **A write is noted in the write's own transaction; an email after it is sent.** So a write is made exactly once, and an email at least once: a server that stops between a send and its note sends that mail again. The other order would lose a mail without a trace. Each recipient is noted alone, so a refusal for the second of three does not send the first again.
- **`busy` is tried again three times, 30 seconds apart per try, before it is a failure**; anything the store refuses for a reason (a required field, a number too large) fails at once.
- **One run at a time in each server process, in the order queued; a pass every 5 seconds and at once when the process itself queued something.** No `listen`/`notify`: it would hold a connection of its own for a delay of at most five seconds across processes. Cost if wrong: one number, or a second worker.
- **A tick queues one run for each due automation and day, and the worker turns it into one run for each record.** The stage set out for the tick to queue the records' runs itself. A tick then never reads a record table (it stays one statement and one insert under its lock), finding the records gets the worker's retries and its place in the log (`2 records matched.`, `No records matched.`: proof the schedule ran), and a failure there can be run again. Cost if wrong: one more line in the log for each schedule's morning.
- **Each due run is one run by a unique index** on the automation, the record and the due day; the tick's advisory lock only saves work. The window is compared on the wall clock of the account's zone: a time the clocks skip runs just after the gap; one they repeat runs once. A day of the month past a month's end runs on its last day. A server down more than 24 hours over a time does not run it late.
- **A schedule's and a date's conditions are judged when the records are found**, not at the tick; a date trigger's records are those whose date is the due day then.
- **Past 1,000 records a schedule runs the first 1,000 by record id** and its run says so as `Stopped`.
- **A schedule that runs with no record** takes no conditions, sends only to typed addresses with no placeholders, and adds records from typed values and today; it cannot change a record.
- **An amount is added in the database** (`coalesce(field, 0) + amount`) under the record's row lock, an empty field counting as 0, an empty amount leaving the field as it is and saying so, and a sum of sixteen whole digits refused. A number copied from a formula is rounded to six places as the column would round it (`roundPlaces`, with `BigInt`).
- **A field's value fits another's** by a short table: text takes text, a choice, a number, a date and a linked record's name; a number a number; a date a date; yes or no the same; a choice a choice or text (and the run fails with the store's words when the text is not one of the choices); a link a link to the same table. Attachments are not copied.
- **Placeholders are typed and shown by field name and stored by field id**, as formulas are, so a renamed field keeps working; a name in braces that is no field's is refused when the automation is saved. There is no way to write a literal `{Name}` that is a field's name.
- **An address** is at most 254 characters with no white space, something before one `@` and a dotted name after it: a little stricter than sign-up's check (which takes `a@b`), since nobody is there to see a typing slip.
- **Emails are counted for an account by its own day**, reserved before sending and given back when refused; `Mailer.send` gains an optional `fromName`, which the console mailer prints and a real provider (stage 8) will put in the From line.
- **A table an automation is tied to cannot be deleted**, as the stage set out, though a table's reports go with it: an automation has a run log and may write to other tables, and losing one silently is worse than being asked to delete it first. Deleting an app deletes its automations. Deleting an automation deletes its run log, and the question says so.
- **What an automation uses is kept beside it** (`uses_fields`, `uses_tables`), written by every save, so a delete asks one statement and a save knows which tables to lock.
- **Automations have an order in their app**, which is the order their runs for one save are queued and run in; the section's `Move up` and `Move down` set it.
- **On and off are set in the designer only**, and saving an automation `On` starts its count of failed runs again. The worker's turning one off does not raise its version, so a designer open on it saves normally.
- **A record an automation writes carries the automation's id as who made it** (`created_by`, `updated_by` are uuids with no foreign key). Nothing shows those columns today.
- **The run log is paged by run id** (`before`), not by page number, so runs arriving while it is read never shift a page; its times are written by the server in the account's zone; a record's name in it is read under the reader's own access.
- **The Automations section is at the end of the app page**, after the tables, and lists every automation (at most 50); it is drawn only once its list has come, so the page's forms, reports and tables are never pushed down by it while it loads.
- **A new automation's table is chosen in the designer** and is fixed once the design has a condition or an action, and for good once saved.
- **Three development-only routes** (`settle`, `tick`, `mail-refused`) exist with `SHORTLINE_DEV=1`, beside the existing `last-email`, so the browser tests need not wait for a clock or a real refusal.
- **`startSweeper` (`server/src/files/sweeper.ts`) runs the tick and the log's sweep** as it runs the file sweep; it is used as it is, under its own name.
- **Eighteen tasks**, with the member recipient as a task that is skipped while the field kind is absent; the email action's editor is built before the second checkpoint and its server part after, so each lane always has work that waits on nothing.

## What was run while planning

Nothing of this plan was built, and no test suite was run while it was written: the test code is written against the contract above and the code as read, and each task's "confirm they fail" and "PASS" are what is expected, not what was seen.

- Run alone with Node, outside the repository: `roundPlaces`, `wallClock` and `dueDays` exactly as Task 1 gives them, against the values Task 1's tests state (every expected value in `an address, a time of day, and a number rounded …` for `roundPlaces` and in `a trigger falls due by the wall clock …` is the output seen).
- Type-checked (`tsc --noEmit`) in a copy of the `shared` workspace outside the repository: the types of "Shared Types and API contract" added to `types.ts`, and the two shared test files of Tasks 1 and 2 as written here, against the signatures of Tasks 1 and 2 with bodies left empty but for the three given. No server, web or browser test of this plan was compiled.
- Read, not run: every file named under "Consumes", as of the branch `stage-4b-charts` (the last commit before stage 5's plan and its build), and stage 5's plan itself; the places this plan depends on are quoted where it does (`writeAndRead`, `reportsWithoutField`, `lockTables`, `startSweeper`, `stopOnSignals`, `FilterBuilder`'s legend, `LinesPart`, `LinkPicker`'s `Search for <label>`).
- Not checked anywhere: the per-save cost of the judging statements; the worker under more than one server process; a real mail provider; the designer with VoiceOver or TalkBack; a real phone. Task 18 measures the first and puts the rest in the notes.
