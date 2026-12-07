# Shortline Stage 4 (Reports: filters, lists and summaries) Implementation Plan

**Goal:** A table can have saved reports. The shop foreman builds the list report **Open work orders by machine** (Status is not `Done`, grouped by Equipment, sorted by Due, Cost totalled for each machine and overall), adds `Due is on or before today` to make **Overdue work orders**, and on a phone opens it from the app page, sees each machine's group with its count and total, and taps a row to open the work order. The farm manager builds the summary report **Loads this month by farm unit** (Date is `this month`, grouped by Farm unit, the number of loads, the sum and the average of Net), with a grand total, and a second grouping by Date (by day) nests the days under each farm unit.

**Architecture:** One filter model lives in `shared` (`@shortline/shared/filter`): `all` or `any` of up to 20 conditions, operators by the kind of value a field holds, and one function that says whether a condition fits its field, called by the designer, by the server when a report is saved and by the server when it runs. Named periods and date buckets are pure functions in `@shortline/shared/dates`; today is always given to them. What a report may be, what it depends on and how it reads in words is `@shortline/shared/reports`. A report is a row of `core.reports` holding its definition as checked JSON with a version. Every report read goes through `RecordStore`, which gains `reportPage` (a list: filter, up to three sorts, one grouping, totals, 100 records a page by offset) and `summarise` (one or two groupings, the count and up to five values). Both are built from the read plan the grid already uses (`buildReadPlan`), so a lookup, rollup or formula is filtered, sorted, grouped and totalled by exactly the SQL that shows it; a new `only` option makes a plan that works out just the fields a report's choice of records needs, and the page's records are then read with every field for those records only. Sums and averages are worked out by Postgres as exact decimals and travel as text. The web app gains a report page, a phone-first designer with a filter builder of its own, and Reports sections on the table page and the app page.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No new dependency.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 4 scope against the spec:** the spec's "Reports" section's first two kinds ("List: filtered, sorted and grouped rows with subtotals. Summary: counts, sums and averages by group"), and the item of `docs/notes/stage-1-carryover.md`, section "Stage 4 (reports)", about formulas being worked out for every record before the sort (for reports; see Decisions). Charts, the app home page that shows chosen reports side by side, export to a spreadsheet file and print are stage 4b and are written into the carry-over notes in Task 15, with the other items left for later.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No new dependency in any workspace; the lockfile does not change.
- One read path. Every read a report makes of a record table goes through `RecordStore` (`server/src/records/store.ts`): its `decide` (the `view` decision, with its hidden fields and its record filter), its read plan (`buildReadPlan`) and its `fillFiles`. Nothing in `server/src/reports/` builds SQL over a record table. So stage 5's hidden fields and record rules reach reports with no change to them.
- SQL names come only from `server/src/tenant/names.ts` (`qualified`, `columnName`, `quoteIdent`, `formulaAlias`); every value a person typed, every date worked out from a period, every record id, choice list and page offset is a bound parameter. `contains` and `starts with` escape `%`, `_` and `\` (`likeEscape` in `server/src/records/filterSql.ts`) and match with `ilike … escape '\'`. Bucket names (`date_trunc`'s first argument) and aggregate names come from literals in `server/src/records/reportSql.ts`, never from a stored report.
- Calculated fields are read by the read plan's own expressions and no others: a lookup by the `looked` subquery and a rollup by the `value` subquery built in `readField` inside `buildReadPlan` (`server/src/records/readPlan.ts`), a formula by `formulaScope(…).formula(f)` wrapped in `formulaOutput` (`server/src/records/formulaSql.ts`), a link's record name by the `shownLabel` expression of `readField`'s link branch (`labelOver`). A report reaches them only through `ReadPlan.sort(fieldId).sql` and the new `ReadPlan.value(fieldId).sql`.
- Tenancy. Every new statement on `core.reports` is confined to the caller's app (`join core.tables t … where t.app_id = $n`, or a table id already confined by `ownTable` or `lockTables(client, ctx.appId, …)`). An id in a path or body that belongs to another app or account, a malformed id and an id that names nothing all answer `not_found` with the same body (`notFound()`), on every new route, run and preview included. A filter, sort, grouping or total can name only a field of the report's own table (`checkReport` looks fields up in `table.fields` only).
- Errors. Every database error a request can cause is answered in the `ApiError` shape (`busy`, `not_found`, `invalid`, `conflict`), is logged through the store's log with its Postgres code and message only, and never surfaces raw. Every new statement runs under `storeError` (`server/src/records/store.ts`; report reads through the new `reportGuarded`, which answers a cut-off statement `57014` with `This report took too long to run. Narrow its filter and try again.`), under `plainly` (`server/src/forms/service.ts`) or under `designTransaction` (`server/src/schema/service.ts`). Each task that adds a statement pins what a cut-off answers. A report whose definition no longer fits its table answers `invalid` with `This report needs changing before it can run.` and each problem under its place, never a 500 and never a wrong answer.
- Lock order for design changes: app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row, then `core.reports` rows in id order. A report write takes its table's `core.tables` row (`lockTables`) and then its own report row; deleting a field takes its table's row and the field's row (`lockField`) and then every report row of that table (`reportsWithoutField`); deleting a table removes its reports through the foreign key while holding the table's row. The comment at the top of `server/src/schema/service.ts` says so.
- Every rule is stated once and called: the operators of each kind (`OPERATORS`), whether a condition fits (`conditionProblem`), the limits (`FILTER_LIMITS`, `REPORT_LIMITS`, `DATE_LIMITS`), period arithmetic (`dateRange`), bucket starts and names (`bucketStart`, `bucketLabel`, with `bucketSql` on the server proven equal to `bucketStart`), group names (`groupLabel`), what a report depends on (`reportFieldUses`), and a report in plain words (`describeReport`). Messages both sides show are constants in `shared`; the Messages table below says where each lives.
- "Today" is never read from the clock inside a rule. `dateRange` takes today; `RecordStore` takes `now` in its options (the real clock when not given) and works today out with `todayIn(timeZone, now())` (`shared/src/forms.ts`) in the account's time zone (`accountTimeZone`). Tests pass a fixed `now`.
- Numbers in reports are summed, averaged (rounded to 4 places by Postgres), and compared in the database as `numeric`, and travel as decimal text (`trim_scale(…)::text`). A number condition's value is decimal text (`NUMBER_TEXT`) bound as `::numeric`. Nothing is added up or compared as a JavaScript number, on either side.
- Nothing a person typed in the designer is lost by a failed save, a version conflict, a session that ends or a preview that fails: the design stays on the page, the inputs are held (`readOnly`, or `holdProps` for lists, tick boxes and buttons) while a save is out, and leaving with changes asks first (`useLeaveGuard`).
- One responsive web app. Every screen works at 360 px wide and the page never scrolls sideways. Every control is at least `var(--tap)` (48 px) tall. Every input has a visible label and a name unique within its line. A control that removes itself (a condition's, a sort's, a value's `Remove`) leaves focus on a neighbour in the same group (the next line's field select, else the previous one's, else the group's `Add` button), never on the page body. A list of conditions, sorts, values or fields is a list (`ol`). A field message is under its input and linked to it with `aria-describedby`; the designer's refusals are announced as the form designer's are.
- Values are shown through the formatters in `web/src/tables/values.ts` (`displayText`; a file list reads as its count), group names come from the server, and totals are shown as the decimal text they arrive as.
- Interface copy says report, list, summary, field, record, condition, group and total. It never says column, row, query, SQL or aggregate.
- Tests are real code that can fail. They do not depend on the machine's speed or on the database's text ordering (sort keys in tests are ASCII text of one case, or numbers or dates): a request in a web test is held and released by the test (a gated mock), never by a pause. A test that replaces a global or a method (`pool.query`, `app.log.warn`, `window.matchMedia`) puts it back in `finally` or `afterEach`. A test that checks focus moved by an effect waits for it (`await vi.waitFor(() => expect(x).toHaveFocus())`).
- Components are written as the code base writes them: a function with typed props and no declared return type.
- Server tests close their harnesses with `trackHarnesses()`; web tests render through `renderApp` and `mockApi` from `web/src/test-utils.tsx`; the browser tests use the helpers in `e2e/smoke.spec.ts`, and `e2e/guard.ts` is not changed. The browser tests' server keeps its files directory as it is (`filesDir()` in `e2e/urls.ts`).
- A task lists every existing test file whose expectations it changes. After every task, `npm test && npm run typecheck -ws --if-present` passes; a task that changes what a browser shows runs `npm run e2e` as well and reports the counts per project.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after.

## Review Focus

1. **A report on another account's table, reached by a guessed id, and a filter that names someone else's field.** Every report route answers the same 404 body for another account's report or table, an unknown id and a malformed id, run and preview included (Task 9, `another account gets the same 404 on every report route …`); the service refuses the same for another app's table and report on every call (Task 7, `another app's table and report are not found, whatever the call`) and a condition naming a field of another table with `Choose a field of this table` (the same test); the store refuses a table of another app (Task 4, `a report on a table of another app is not found`).
2. **A filter value holding `%`, `_`, a backslash or a quote, and money with cents.** Text matches exactly what was typed, ignoring case (Task 4, `text compares ignoring case; contains and starts with take %, _, a backslash and quotes as typed`); a number condition compares as an exact decimal, `0.1 + 0.2` is `0.3` and `999999999999999.999999` stays itself (Task 4, `numbers compare exactly as decimals, never through a float`); sums, averages, smallest and largest of cents and of the largest numbers a field holds come back as exact text (Task 6, `sums of money with cents and of very large numbers are exact decimal text`).
3. **A named period at midnight, across a daylight-saving change, at the end of a month and of a year, and in an account far from the server.** The periods are pure and tested on fixed days (Task 1, `periods on the last day of a month and of a year …`); the server's today in an account's zone equals Postgres's for eleven zones at eleven instants (Task 4, `the server's today in an account's zone is the database's …`); a report run at 20:30 UTC on 2026-12-08 says `today` is the 8th in UTC and the 9th in Auckland (Task 4, `dates and named periods …`); the database's buckets equal the shared ones for every day of four years and the calendar's edges (Task 5, `the database puts every day …`).
4. **A report whose field was deleted, or whose formula changed result type, after it was saved; and a group that spans two pages.** A field a report filters, sorts, groups or totals by cannot be deleted, and the refusal names the reports (Task 8); a formula that changes kind makes the report answer `This report needs changing before it can run.` with the part to fix, never a 500 (Task 4, `a report whose field changed after it was saved does not run …`; Task 9, `… answers 422 with each part to fix`); a group across pages keeps its whole count and totals and says it continues (Task 5, `250 records page as 100, 100 and 50 …`).
5. **Two people saving one report, and 50,000 records summarised by two levels.** The second save from the same version is told `Someone else saved this report while you were changing it.` and writes nothing, 20 times racing (Task 7, `two saves of one report racing 20 times …`); the designer keeps everything typed and offers `Save over their changes` (Task 13, `a second save from the same version is told …`); at 50,000 work orders the first page, the deepest page and a two-level summary each finish well inside the statement time limit (Task 6, `50,000 work orders …`; measured at 262 to 391 ms for page 1, 357 to 402 ms for page 498 and 147 to 159 ms for a summary by machine and month), and a report too heavy for it answers `busy` with its own message (Task 4, `a report too heavy for the statement time limit …`).

---

## File Structure

```
shared/src/types.ts                          + the filter, report and result types (Shared Types below)
shared/src/dates.ts                          days, named periods and date buckets (@shortline/shared/dates)
shared/src/filter.ts                         the filter model: kinds, operators, whether a condition fits, words (@shortline/shared/filter)
shared/src/reports.ts                        what a report may be, what it depends on, group names, a report in words (@shortline/shared/reports)
shared/package.json                          exports ./dates, ./filter, ./reports
shared/test/dates.test.ts, filter.test.ts, reports.test.ts
server/migrations/010_reports.sql            core.reports
server/src/lib/common.ts                     NameKind gains 'Report'
server/src/records/readPlan.ts               ReadEnv.only (a plan that works out only what it needs), ReadPlan.value
server/src/records/filterSql.ts              a filter as SQL over a read plan
server/src/records/reportSql.ts              a grouping's key and order, date buckets, totals
server/src/records/store.ts                  RecordStore.reportPage and .summarise; StoreOptions.now; storeError's `slow`
server/src/reports/service.ts                list, read, create, update (version), delete, reorder, run, preview
server/src/reports/fields.ts                 what deleting a field does to its table's reports
server/src/reports/routes.ts                 the report routes
server/src/schema/service.ts                 deleteField calls reportsWithoutField; the lock-order comment
server/src/app.ts                            registers the report routes
server/test/reporting.ts                     Equipment and Work Orders for the report tests; list(), summary(), plant(), NOW
server/test/report-filter.test.ts, report-dates.test.ts, report-page.test.ts, report-groups.test.ts, report-summary.test.ts,
  reports.test.ts, report-fields.test.ts, reports.routes.test.ts
server/test/migrate.test.ts                  the core tables include reports
web/src/usePhone.ts                          usePhone, moved out of RecordGrid
web/src/tables/RecordGrid.tsx                imports usePhone
web/src/reports/api.ts                       paths, keys and fetchers for reports
web/src/reports/fixtures.ts                  Work Orders, Loads and their reports and results for the web tests
web/src/reports/FilterBuilder.tsx            the filter builder: match, conditions, values by kind
web/src/reports/ReportDesigner.tsx           the designer: name, kind, filter, list or summary parts, preview, save
web/src/reports/ReportResult.tsx             a list result (table or cards, groups, totals) and a summary result (table)
web/src/reports/ReportPage.tsx               the report page: name, table, words, result, paging
web/src/reports/ReportsSection.tsx           the table page's Reports section
web/src/App.tsx                              /reports/:reportId, /reports/:reportId/edit, /tables/:tableId/reports/new
web/src/tables/TablePage.tsx                 the Reports section beside Forms
web/src/apps/AppPage.tsx                     the app's reports, between its forms and its tables
web/src/tables/Dialogs.tsx, FieldMenu.tsx    a field delete question names the reports it is taken off
web/src/styles.css                           the designer's lines, the result table, cards and paging
e2e/smoke.spec.ts                            the two examples end to end
README.md, docs/notes/stage-1-carryover.md
```

## Shared Types (after this stage)

```ts
// shared/src/types.ts — Task 1 adds all of these; every existing type is unchanged.
/** What a field holds, for filtering, grouping and totals: a lookup, rollup or formula takes the kind of its result. */
export type ValueKind = 'text' | 'number' | 'date' | 'checkbox' | 'choice' | 'link' | 'attachment';
export type FilterOp =
  | 'is' | 'isNot' | 'contains' | 'notContains' | 'startsWith' | 'empty' | 'notEmpty'
  | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'before' | 'after' | 'onOrBefore' | 'onOrAfter'
  | 'checked' | 'notChecked' | 'anyOf';
export type PeriodName = 'today' | 'yesterday' | 'tomorrow' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth'
  | 'thisYear' | 'lastYear' | 'lastDays' | 'nextDays';
/** A date condition's value: one day, or a named period worked out when the report runs (`days` only for lastDays and nextDays). */
export type DateValue = { date: string } | { period: PeriodName; days?: number };
/** A link condition's record. As read, `label` is the record's name, or null when it no longer exists or can't be seen. */
export interface LinkRef { id: string; label: string | null }
export type ConditionValue = string | string[] | DateValue | LinkRef | null;
export interface Condition { fieldId: string; op: FilterOp; value: ConditionValue }
export interface Filter { match: 'all' | 'any'; conditions: Condition[] }

export type SortDir = 'asc' | 'desc';
export type DateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year';
export interface SortLevel { fieldId: string; dir: SortDir }
/** A grouping level: `bucket` for a date field (day when not given), null for any other. */
export interface ReportGroup { fieldId: string; bucket: DateBucket | null; dir: SortDir }
export type TotalFn = 'sum' | 'avg' | 'min' | 'max';
export interface ReportTotal { fieldId: string; fn: TotalFn }
export type ReportKind = 'list' | 'summary';
export interface ListParts { kind: 'list'; columns: string[]; sort: SortLevel[]; groupBy: ReportGroup | null; totals: ReportTotal[] }
export interface SummaryParts { kind: 'summary'; groups: ReportGroup[]; values: ReportTotal[] }
/** What a report shows, without its name: what the store runs and the designer previews. */
export type ReportBody = { filter: Filter } & (ListParts | SummaryParts);
/** A report as written (POST body; PATCH adds `version`). */
export type ReportInput = { name: string } & ReportBody;
export type ReportDef = { id: string; tableId: string; version: number } & ReportInput;
export interface ReportSummary { id: string; tableId: string; name: string; kind: ReportKind; columns: string[] }   // columns: [] for a summary
export interface AppReportSummary extends ReportSummary { tableName: string }
export interface ReportView { report: ReportDef; table: TableDef; timeZone: string }

/** A group's value: text, a number as decimal text, a date bucket's first day, yes/no, a linked record's id; null for (empty). */
export type GroupValue = string | boolean | null;
/** A total as decimal text; null when there was nothing to total. */
export interface TotalValue { fieldId: string; fn: TotalFn; value: string | null }
export interface ListGroupHead {
  value: GroupValue; label: string; count: number; totals: TotalValue[];
  start: number; size: number;   // which of the page's records are in it
  continued: boolean;            // it began on an earlier page
}
export interface ListResult {
  kind: 'list';
  columns: string[];             // the fields shown, in order: the report's columns that can be read
  records: RecordDto[];
  total: number;                 // records that match
  page: number; pages: number; pageSize: number;
  groups: ListGroupHead[] | null;   // null when the report is not grouped
  totals: TotalValue[];          // for the whole report
}
export interface SummaryLine { count: number; values: (string | null)[] }   // values in the report's order
export interface SummaryGroup extends SummaryLine { value: GroupValue; label: string; groups: SummaryGroup[] | null }
export interface SummaryResult { kind: 'summary'; groups: SummaryGroup[]; total: SummaryLine; truncated: boolean }
export type ReportResult = ListResult | SummaryResult;
```

A report is written as `ReportInput` (`POST /api/tables/:tableId/reports`) or `ReportInput & { version: number }` (`PATCH /api/reports/:reportId`). Its definition is stored as `checkReport` returns it, and a link condition's value is stored as `{ id, label: null }`; reads fill the label. HTTP status per code is as before. "Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<place>]`, where a place is `name`, `kind`, `filter`, `filter.<n>`, `columns`, `sort`, `sort.<n>`, `groupBy`, `totals`, `totals.<n>`, `groups`, `groups.<n>`, `values`, `values.<n>` or `ids` (`<n>` from 0).

## Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/tables/:tableId/reports` | | `ReportSummary[]` by position, then id | view |
| `POST /api/tables/:tableId/reports` | `ReportInput` | 201 `ReportDef` | design |
| `POST /api/tables/:tableId/reports/preview?page=` | `ReportBody` (a name is not needed) | `ReportResult` | design |
| `PUT /api/tables/:tableId/reports/order` | `{ ids: string[] }`, every report of the table once | `ReportSummary[]` | design |
| `GET /api/apps/:appId/reports` | | `AppReportSummary[]`: tables by lower(name), then id; each table's reports by position, then id | view |
| `GET /api/reports/:reportId` | | `ReportView` | view |
| `GET /api/reports/:reportId/run?page=` | | `ReportResult` (`page` from 1, 1 when not given; a list only) | view |
| `PATCH /api/reports/:reportId` | `ReportInput & { version }` | `ReportDef` | design |
| `DELETE /api/reports/:reportId` | | 204 | design |

## Messages (each written here once; the file named, or `shared/src/reports.ts` when none is)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `FILTER_MESSAGES.match` (`shared/src/filter.ts`) | `Choose whether all or any of the conditions must match` | save, preview, run: `filter` |
| `FILTER_MESSAGES.notAList` | `Give the conditions as a list` | `filter` |
| `FILTER_MESSAGES.tooMany` | `A filter can have up to 20 conditions` | `filter`; the designer beside `Add condition` |
| `FILTER_MESSAGES.field` | `Choose a field of this table` | `filter.<n>` |
| `FILTER_MESSAGES.cantFilter` | `Records can't be filtered by this field` | `filter.<n>`: a lookup that lost its target, or a field this reader can't read |
| `FILTER_MESSAGES.op` | `Choose a condition that fits this field` | `filter.<n>`: the operator is not one of the field's kind (a formula that changed kind) |
| `FILTER_MESSAGES.text` | `Enter the text to look for` | `filter.<n>` |
| `FILTER_MESSAGES.textLong` | `Keep the text under 200 characters` | `filter.<n>` |
| `FILTER_MESSAGES.textChar` | `The text contains a character that can't be used` | `filter.<n>` |
| `FILTER_MESSAGES.number` | `Enter a number` | `filter.<n>` |
| `FILTER_MESSAGES.date` | `Enter a date, or choose a period` | `filter.<n>` |
| `FILTER_MESSAGES.days` | `Enter a number of days from 1 to 366` | `filter.<n>` |
| `FILTER_MESSAGES.choice` | `Choose one of the field's choices` | `filter.<n>` |
| `FILTER_MESSAGES.choices` | `Choose one or more of the field's choices` | `filter.<n>` (`is any of`) |
| `FILTER_MESSAGES.tooManyChoices` | `Choose up to 50 choices` | `filter.<n>` |
| `FILTER_MESSAGES.choiceGone` | `That choice is no longer one of this field's choices` | `filter.<n>` on save; a run matches what still holds it |
| `FILTER_MESSAGES.record` | `Choose a record` | `filter.<n>` |
| `FILTER_MESSAGES.recordGone` | `That record no longer exists` | `filter.<n>` on save; under the record in the designer |
| `REPORT_MESSAGES.kind` | `Choose a list or a summary` | `kind` |
| `REPORT_MESSAGES.columns` | `Choose the fields to show` | `columns`: no field shown |
| `REPORT_MESSAGES.columnGone` | `A field shown is no longer in this table.` | `columns`: a field shown that the table no longer has (save, preview, run); under Fields shown in the designer |
| `REPORT_MESSAGES.columnsTooMany` | `Show up to 30 fields` | `columns` |
| `REPORT_MESSAGES.columnOnce` | `A field can be shown only once` | `columns` |
| `REPORT_MESSAGES.sortTooMany` | `Sort by up to 3 fields` | `sort`; the designer beside `Add sort` once there are three |
| `REPORT_MESSAGES.sortField` | `Records can't be sorted by this field` | `sort.<n>` |
| `REPORT_MESSAGES.dir` | `Choose ascending or descending` | `sort.<n>`, `groupBy`, `groups.<n>` |
| `REPORT_MESSAGES.groupField` | `Records can't be grouped by this field` | `groupBy`, `groups.<n>` |
| `REPORT_MESSAGES.bucket` | `Choose day, week, month, quarter or year` | `groupBy`, `groups.<n>` |
| `REPORT_MESSAGES.groupsNeeded` | `Group by one or two fields` | `groups`; the designer beside `Add grouping` once there are two (not while the same words stand under Groupings) |
| `REPORT_MESSAGES.totalField` | `Only a field that holds numbers can be totalled` | `totals.<n>`, `values.<n>` |
| `REPORT_MESSAGES.totalFn` | `Choose sum, average, smallest or largest` | `totals.<n>`, `values.<n>` |
| `REPORT_MESSAGES.totalsTooMany` | `Add up to 20 totals` | `totals` |
| `REPORT_MESSAGES.totalNotShown` | `Show the field to total it` | `totals.<n>` |
| `REPORT_MESSAGES.totalOnce` | `Each total can be added only once` | `totals`, `values` |
| `REPORT_MESSAGES.valuesTooMany` | `Add up to 5 values` | `values`; the designer beside `Add value` |
| `REPORT_MESSAGES.notAList` | `Give these as a list` | `sort`, `totals`, `groups`, `values` |
| `REPORT_MESSAGES.needsFixing` | `This report needs changing before it can run.` | run, 422 `invalid` with the places; the report page |
| `REPORT_MESSAGES.tooSlow` | `This report took too long to run. Narrow its filter and try again.` | run and preview, 503 `busy` |
| `REPORT_MESSAGES.changed` | `Someone else saved this report while you were changing it.` | update, 409 `conflict`; `version` field message when it is not a whole number |
| `REPORT_MESSAGES.tooManyReports` | `A table can have up to 100 reports` | create, 422 `invalid` |
| `REPORT_MESSAGES.truncated` | `Showing the first 1,000 groups. Narrow the filter to see the rest.` | the report page and the preview, under a summary |
| `REPORT_MESSAGES.noRecords` | `No records match this report.` | the report page and the preview |
| `REPORT_MESSAGES.order` | `Give every one of this table's reports, each once` | reorder: `ids` |
| `REPORT_MESSAGES.page` | `Choose a page number from 1` | run and preview, 422 `invalid` |
| `reportNameTaken(name)` | `A report named "<name>" already exists` | create and update, 409 `conflict`; under the name box |
| `reportsUseField(names)` | `Reports depend on this field: Open work orders, Overdue work orders` | field delete, 409 `conflict` |
| `EMPTY_GROUP` | `(empty)` | the group of records with no value |
| `LEAVE_REPORT` (`web/src/reports/ReportDesigner.tsx`) | `Leave this page? The changes to this report will be lost.` | leaving the designer with changes |
| `REPORT_NAME_NEEDED` (`web/src/reports/ReportDesigner.tsx`) | `Give the report a name` | beside `Save` |
| `FIX_PARTS` (`web/src/reports/ReportDesigner.tsx`) | `Fix the parts marked above` | beside `Save`, and in the preview when the design has a problem |
| `PREVIEW_HINT` (`web/src/reports/ReportDesigner.tsx`) | `Press Preview to see the report as it stands.` | the preview before it is pressed, and after a change |
| `takenOffReports(names)` (`web/src/tables/Dialogs.tsx`) | ` It is also taken off the report "Open work orders".` (`the reports "A" and "B"` for two or more, joined by `listNames`) | appended to a field's delete question before ` This can't be undone.` |
| `rangeText(result)` (`web/src/reports/ReportResult.tsx`) | `1–100 of 2,340` (an en dash; thousands with commas) | the report page and the preview, above and below a list |
| `pageText(result)` (`web/src/reports/ReportResult.tsx`) | `Page 3 of 24` | beside `Previous` and `Next` |
| `FIELD_GONE_NAME` (`shared/src/filter.ts`) | `A field no longer in this table` | a report's words, the designer's field selects and lines (numbered `(1)`, `(2)` in Fields shown when there is more than one), the totals on a phone |
| `RECORD_GONE_NAME` (`shared/src/filter.ts`) | `a record that no longer exists` | a link condition in a report's words |
| `NO_FILTER_FIELDS` (`web/src/reports/FilterBuilder.tsx`) | `This table has no fields to filter by yet.` | beside `Add condition` on a table with no field records can be filtered by |
| (`web/src/reports/FilterBuilder.tsx`) | `No conditions: every record is in the report.` | the filter before a condition is added |
| (`web/src/reports/FilterBuilder.tsx`) | `<operator> (no longer fits)` | the `Condition` select, for a stored condition not of its field's kind (a formula that changed kind) |
| (`web/src/reports/FilterBuilder.tsx`) | `<choice> (no longer a choice)` | `Choice` and `Choices`, for a stored choice taken off its field |
| `NO_REPORT_FIELDS` (`web/src/reports/ReportDesigner.tsx`) | `This table has no fields yet, so a report of it has nothing to show. Add a field on the table page first.` | in place of the designer's parts, beside `Save` and in the preview, for a table with no fields |
| `PREVIEW_STALE` (`web/src/reports/ReportDesigner.tsx`) | `The report has changed since this preview. Press Preview to see it as it stands now.` | the preview's status line once the design differs from the one shown |
| `PREVIEW_RUNNING` (`web/src/reports/ReportDesigner.tsx`) | `Running the preview...` | the preview's status line while it runs |
| `previewShowsText(result)` (`web/src/reports/ReportDesigner.tsx`) | `The preview shows the first 100 of 2,340 records.` | the preview's status line when a list has more records than its first page |
| `NO_ORDER_FIELDS` (`web/src/reports/ReportDesigner.tsx`) | `This table has no field to sort or group records by yet.` | beside `Add sort` and `Add grouping` |
| `NO_NUMBER_FIELDS` (`web/src/reports/ReportDesigner.tsx`) | `This table has no field that holds numbers yet.` | beside `Add value`, and under Totals |
| `TOTALS_HINT` (`web/src/reports/ReportDesigner.tsx`) | `Show a field that holds numbers to total it.` | under Totals while no field that holds numbers is shown |
| `COUNT_SHOWN` (`web/src/reports/ReportDesigner.tsx`) | `The count of records is always shown.` | at the top of a summary's Values |
| `SAVING_REPORT` (`web/src/reports/ReportDesigner.tsx`) | `Saving the report...` | beside `Save` while a save is out |
| `REPORT_DELETED` (`web/src/reports/ReportDesigner.tsx`) | `This report was deleted while you were changing it. Everything here is kept: save it as a new report to keep it.` | the alert above `Save`, with the button `Save as a new report` |
| (`web/src/reports/ReportDesigner.tsx`) | `<field> moved to position 2 of 6` | said after `Move up` or `Move down` in Fields shown |
| (`web/src/reports/ReportDesigner.tsx`) | `Loading table...`, `Loading report...` | the designer before its table or report has come |
| (`web/src/reports/ReportResult.tsx`) | `Total for <group>` | the line of a group's totals in a list on a desktop |
| (`web/src/reports/ReportResult.tsx`) | `1 record`, `2 records` | beside a group's name in a list |
| (`web/src/reports/ReportResult.tsx`) | `Sum 1250.7`, `Average —` | a total as it arrived, `—` when there was nothing to total; on a phone followed by ` of <field>` |
| (`web/src/reports/ReportResult.tsx`) | `Farm unit, then Date` (`Group` with no grouping) | a summary's first heading |
| (`web/src/reports/ReportResult.tsx`) | `<group>, in <first-level group>` | a second-level group's name to a screen reader |
| (`web/src/reports/ReportsSection.tsx`) | `Loading reports...`, `No reports yet.` | the table page's Reports section |
| (`web/src/reports/ReportsSection.tsx`, `web/src/apps/AppPage.tsx`) | `Open <report>`, `Edit <report>`, `Delete <report>` | the names of each report's buttons on the table page; `Open <report>` is also the app page's card, which shows the table's name under the report's |
| `deleteWithFilesQuestion(name, reports)` (`web/src/tables/Dialogs.tsx`) | `Delete "<field>" and its attached files? It is also taken off the report "<report>". This can't be undone.` | an attachment field's delete question when its files could not be counted |
| `problemPlace(key)` | `Kind`, `Filter`, `Fields shown`, `Sorting`, `Grouping`, `Totals`, `Groupings`, `Values` for a part; `Condition <n>`, `Sort <n>`, `Total <n>`, `Grouping <n>`, `Value <n>` for a line (counted from 1); any other key as it is | each problem as `<place>: <message>` (for example `Condition 2: Choose a condition that fits this field`): in the list under `This report needs changing before it can run.` on the report page and under a failed preview, and beside `Save` after a refused save, where the name's place is `Report name` |
| `TABLE_DELETED` (`web/src/reports/ReportDesigner.tsx`) | `This report's table was deleted too, so the report can't be saved. What you made is still shown here.` | the alert above `Save` and the line beside it, after `Save as a new report` found the table gone too, with the link `Back to your apps` |
| (`web/src/reports/ReportDesigner.tsx`) | `A field no longer in this table (1)`, `A field no longer in this table (2)` | Fields shown, when a stored list shows more than one field no longer in the table: numbered by their order in the stored list, each keeping its number while the page is open |
| `STALE` (`web/src/reports/ReportsSection.tsx`) | `The reports couldn't be read again, so this list may be out of date. <server message>` | the table page's Reports section, when a fresh read of a list already shown fails (the list stays beneath, with `Try again`) |
| `STALE` (`web/src/reports/ReportPage.tsx`) | `This report couldn't be read again, so what is shown may be out of date. <server message>` | the report page, when a run fails while an earlier result is still drawn (the result stays beneath; `Try again`, or the places to change when the report needs changing) |

Words used exactly so: the buttons `New report`, `Open`, `Edit`, `Delete`, `Edit report`, `Add condition`, `Remove`, `Add sort`, `Add grouping`, `Add value`, `Move up`, `Move down`, `Preview`, `Save`, `Try again`, `Save over their changes`, `Save as a new report`, `Previous`, `Next`; the labels `Report name`, `Kind` (`List`, `Summary`), `Records must match` (`all of the conditions`, `any of the conditions`), `Field`, `Condition`, `Text`, `Number`, `Date or period` (`A date`, then the period names), `Date`, `Number of days`, `Choice`, `Choices`, `Record`, `Sort by`, `Order` (`Ascending`, `Descending`), `Group by` (`None` first), `Group dates by` (`Day`, `Week`, `Month`, `Quarter`, `Year`), `Show`, `Value` (`Sum`, `Average`, `Smallest`, `Largest`), `Of`; a group heading `JD 8245R` with `2 records` and, on a later page, `(continued)`; the total row `Total`; a summary's first column `Count`; a list's first column `Open` (each record's link named `Open <record>`, as each card is on a phone); `Loading report...`; `This report doesn't exist or you don't have access to it.` (the existing `NotFound` with `what="report"`). Messages that already exist and are used as they are: `Not found`, `Some fields need attention`, `Report name can't be blank` and `Keep the name under 80 characters` (`checkName` with `'Report'`), `Your session ended. Sign in, then try again.` (`SESSION_ENDED_SAVE`), `Not saved. <message>` (`notSaved`), `Delete "<name>"? This can't be undone.` (`deleteQuestion`), `Other fields depend on this field: …`.

Names as built, which differ from or add to the task texts below: the designer's parts are fieldsets with the legends `Filter`, `Fields shown`, `Sorting` (the task text says `Sort`), `Grouping` (a list), `Totals`, `Groupings` and `Values` (a summary), and each field of a list's totals is a group `Totals of <field>`; each field in Fields shown is a group named by the field, with `Show`, `Move up` and `Move down`; the lines are groups `Condition <n>`, `Sort <n>`, `Grouping <n>` and `Value <n>`, and their buttons, shown as `Remove`, are named `Remove condition <n>`, `Remove sort <n>`, `Remove grouping <n>` and `Remove value <n>`; the preview is a region headed `Preview` with its button `Preview`. The designer's heading is `New report` or `Edit <report>`, with the link `Back to <table>` above it; the report page has `Back to <table>`, the table's name, the report's name as its heading and the link `Edit report`, and a list's pages are a navigation region named `Pages` holding the range, `Page n of m`, `Previous` and `Next`. On the table page the Reports section is headed `Reports`, each report's buttons `Open`, `Edit` and `Delete` are named `Open <report>`, `Edit <report>` and `Delete <report>`, and `New report` follows the list; on the app page the section is headed `Reports` and each card is named `Open <report>` with its table's name under it.

---

### Task 1: Days, named periods and date buckets

**Files:**
- Create: `shared/src/dates.ts`, `shared/test/dates.test.ts`
- Modify: `shared/src/types.ts` (every type in Shared Types: the rest of the stage builds on them), `shared/package.json` (exports `"./dates": "./src/dates.ts"`, `"./filter": "./src/filter.ts"`, `"./reports": "./src/reports.ts"`; the last two files are made in Tasks 2 and 3)
- Test: `shared/test/dates.test.ts`

**Interfaces:**
- Consumes: nothing new. `todayIn(timeZone, now)` (`shared/src/forms.ts`) stays the one place a time zone turns an instant into a day; nothing here reads the clock.
- Produces (from `@shortline/shared/dates`; later tasks use them and none restates them):

```ts
export const DATE_LIMITS: { maxDays: 366 };
export function isDay(text: unknown): text is string;                 // a real `YYYY-MM-DD` day in years 1 to 9999
export function addDays(day: string, n: number): string;
export function weekStart(day: string): string;                       // the Sunday on or before the day
export function bucketStart(day: string, bucket: DateBucket): string;
export function bucketLabel(start: string, bucket: DateBucket): string;
export const BUCKETS: readonly DateBucket[];                         // day, week, month, quarter, year
export const BUCKET_NAMES: Record<DateBucket, string>;               // Day, Week, Month, Quarter, Year
export const PERIODS: readonly PeriodName[];                          // in the order the designer offers them
export const PERIOD_NAMES: Record<PeriodName, string>;               // 'the last N days' holds N for the number
export const takesDays: (period: PeriodName) => boolean;             // lastDays and nextDays
export function dateValueText(value: DateValue): string;             // the day, or the period in words
export function dateRange(value: DateValue, today: string): { from: string; to: string };   // both days included
```

- Days are handled as `YYYY-MM-DD` text through UTC `Date` arithmetic, with `setUTCFullYear` so a year under 100 is not read as 19xx.
- `the last N days` are the N days that end today; `the next N days` are the N days that start today. Weeks start on Sunday (a week-start setting is noted for stage 8).
- Bucket names: a day as itself, `Week of <its Sunday>`, `<Month name> <year>`, `<year> Q<n>`, `<year>` (the year without leading zeros).

- [ ] **Step 1: Write the failing test**

```ts
// shared/test/dates.test.ts
import { expect, test } from 'vitest';
import { BUCKETS, BUCKET_NAMES, PERIODS, PERIOD_NAMES, addDays, bucketLabel, bucketStart, dateRange, dateValueText, isDay, weekStart } from '../src/dates.js';
import type { PeriodName } from '../src/types.js';

const range = (period: PeriodName, today: string, days?: number) => {
  const r = dateRange(days === undefined ? { period } : { period, days }, today);
  return `${r.from}..${r.to}`;
};

test('days are real calendar days in years 1 to 9999, and move by whole days', () => {
  expect(['2024-02-29', '0001-01-01', '9999-12-31'].map(isDay)).toEqual([true, true, true]);
  expect(['2026-02-29', '0000-12-31', '2026-13-01', '2026-1-01', 20260101, null].map(isDay)).toEqual([false, false, false, false, false, false]);
  expect([addDays('2026-12-31', 1), addDays('2024-03-01', -1), addDays('0001-01-02', -1), addDays('0099-12-31', 1)])
    .toEqual(['2027-01-01', '2024-02-29', '0001-01-01', '0100-01-01']);
});

test('weeks start on Sunday', () => {
  // 2026-12-06 is a Sunday.
  expect(['2026-12-06', '2026-12-07', '2026-12-12', '2026-12-13', '2027-01-01'].map(weekStart))
    .toEqual(['2026-12-06', '2026-12-06', '2026-12-06', '2026-12-13', '2026-12-27']);
});

test('every named period, worked out from the day given as today', () => {
  expect(PERIODS.map((p) => PERIOD_NAMES[p])).toEqual(['today', 'yesterday', 'tomorrow', 'this week', 'last week', 'this month', 'last month',
    'this year', 'last year', 'the last N days', 'the next N days']);
  const today = '2026-12-08';   // a Tuesday
  expect(PERIODS.map((p) => range(p, today, p === 'lastDays' || p === 'nextDays' ? 7 : undefined))).toEqual([
    '2026-12-08..2026-12-08', '2026-12-07..2026-12-07', '2026-12-09..2026-12-09', '2026-12-06..2026-12-12', '2026-11-29..2026-12-05',
    '2026-12-01..2026-12-31', '2026-11-01..2026-11-30', '2026-01-01..2026-12-31', '2025-01-01..2025-12-31',
    '2026-12-02..2026-12-08', '2026-12-08..2026-12-14']);
});

test('periods on the last day of a month and of a year, in a leap year, and the shortest and longest runs of days', () => {
  expect(range('tomorrow', '2026-12-31')).toBe('2027-01-01..2027-01-01');
  expect(range('thisMonth', '2024-02-29')).toBe('2024-02-01..2024-02-29');
  expect(range('lastMonth', '2026-03-31')).toBe('2026-02-01..2026-02-28');
  expect(range('lastMonth', '2026-01-15')).toBe('2025-12-01..2025-12-31');
  expect(range('thisWeek', '2026-12-31')).toBe('2026-12-27..2027-01-02');
  expect(range('lastWeek', '2027-01-02')).toBe('2026-12-20..2026-12-26');
  expect(range('lastYear', '2027-01-01')).toBe('2026-01-01..2026-12-31');
  expect(range('lastDays', '2026-03-01', 1)).toBe('2026-03-01..2026-03-01');
  expect(range('nextDays', '2026-03-01', 366)).toBe('2026-03-01..2027-03-01');
  expect(dateRange({ date: '2026-07-04' }, '2026-12-08')).toEqual({ from: '2026-07-04', to: '2026-07-04' });
});

test('a date value in words', () => {
  expect([dateValueText({ date: '2026-07-04' }), dateValueText({ period: 'thisMonth' }), dateValueText({ period: 'lastDays', days: 30 })])
    .toEqual(['2026-07-04', 'this month', 'the last 30 days']);
});

test('dates fall into day, week, month, quarter and year buckets, each named by its first day', () => {
  expect(BUCKETS.map((b) => BUCKET_NAMES[b])).toEqual(['Day', 'Week', 'Month', 'Quarter', 'Year']);
  expect(BUCKETS.map((b) => bucketStart('2026-11-30', b))).toEqual(['2026-11-30', '2026-11-29', '2026-11-01', '2026-10-01', '2026-01-01']);
  expect(BUCKETS.map((b) => bucketLabel(bucketStart('2026-11-30', b), b)))
    .toEqual(['2026-11-30', 'Week of 2026-11-29', 'November 2026', '2026 Q4', '2026']);
  expect(['2026-01-01', '2026-03-31', '2026-04-01', '2026-09-30', '2026-12-31'].map((d) => bucketStart(d, 'quarter')))
    .toEqual(['2026-01-01', '2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01']);
  expect(bucketLabel('0042-01-01', 'year')).toBe('42');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w shared -- dates`
Expected: FAIL, cannot find module `../src/dates.js`.

- [ ] **Step 3: Write the types and `dates.ts`**

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS. (The `./filter` and `./reports` exports name files that do not exist yet; nothing imports them until Tasks 2 and 3.)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: days, named periods and date buckets as shared rules"
```

---

### Task 2: The filter model

**Files:**
- Create: `shared/src/filter.ts`, `shared/test/filter.test.ts`
- Test: `shared/test/filter.test.ts` (it uses the `orders` and `equipment` tables of `shared/test/scope.ts` as they are)

**Interfaces:**
- Consumes: `fieldFormulaType`, `NUMBER_TEXT`, `FormulaScope` (`@shortline/shared/formula`, as built); `DATE_LIMITS`, `PERIODS`, `takesDays`, `isDay`, `dateValueText` (Task 1).
- Produces (from `@shortline/shared/filter`; the designer, the report service and the store call these and restate none of them):

```ts
export const FILTER_LIMITS: { maxConditions: 20; maxText: 200; maxChoices: 50 };
export function fieldValueKind(field: FieldDef, scope: Pick<FormulaScope, 'fields' | 'tables'>): ValueKind | null;
export const OPERATORS: Readonly<Record<ValueKind, readonly FilterOp[]>>;
export const OP_NAMES: Record<FilterOp, string>;
export const takesNoValue: (op: FilterOp) => boolean;
export const NEGATED: Partial<Record<FilterOp, FilterOp>>;        // isNot → is, notContains → contains, ne → eq, notEmpty → empty, notChecked → checked
export const FILTER_MESSAGES: { … };                              // the texts in Messages
export type CheckMode = 'save' | 'run';
export function readDateValue(raw: unknown): DateValue | null;
export function conditionProblem(raw: unknown, scope: Pick<FormulaScope, 'fields' | 'tables'>, mode: CheckMode): string | null;
export function filterProblems(raw: unknown, scope: Pick<FormulaScope, 'fields' | 'tables'>, mode: CheckMode): Record<string, string>;
export function cleanFilter(filter: Filter): Filter;              // only once filterProblems found nothing
export function filterLinks(filter: Filter): { fieldId: string; id: string }[];
export function conditionText(c: Condition, fields: readonly FieldDef[]): string;
export function filterText(filter: Filter, fields: readonly FieldDef[]): string;
```

- `fieldValueKind`: a stored field's own type (text, number, date, checkbox, choice, link, attachment); a lookup, rollup or formula the kind of its result by the existing `fieldFormulaType` (so a lookup of a choice field is text, a count rollup a number); null for one that has no kind (a lookup whose link or target is gone). `scope.tables` must hold the tables the field's lookups and rollups read from.
- `conditionProblem` checks, in order: an object with a `fieldId` of one of `scope.fields` (a field of another table is `field`, whatever it is); a kind (`cantFilter`); an operator of that kind (`op`); then the value: none for the four operators that take none; text 1 to 200 characters, not only spaces, no NUL; a number as `NUMBER_TEXT` exactly (the designer trims before sending); a date `{ date }` that `isDay` takes, or `{ period }` with `days` exactly when the period takes it, a whole number from 1 to 366; one choice, or for `anyOf` a list of 1 to 50 different ones, each in the field's choices when `mode` is `save` (a run takes a choice removed since and matches the records that still hold it); a link `{ id }` with an id of digits (whether the record exists is the server's to say, with `recordGone`).
- `filterProblems` keys a problem of the whole filter `filter` and a condition's `filter.<n>`; `{}` means it fits.
- Negation: every operator in `NEGATED` matches exactly the records its opposite leaves out, records with no value included (`Status is not Done` lists work orders with no status). `filterText` joins conditions with ` and ` or ` or `.

- [ ] **Step 1: Write the failing test**

```ts
// shared/test/filter.test.ts
import { expect, test } from 'vitest';
import {
  FILTER_LIMITS, FILTER_MESSAGES, NEGATED, OPERATORS, OP_NAMES, cleanFilter, conditionProblem, fieldValueKind, filterLinks, filterProblems,
  filterText, takesNoValue,
} from '../src/filter.js';
import type { Condition, FieldDef, Filter } from '../src/types.js';
import { equipment, field, orders, scopeOf, withFields } from './scope.js';

const photos = field('wo', 'photos', 'Photos', 'attachment', null, 11);
const wo = withFields(orders, photos);
const scope = scopeOf(wo);
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const problem = (cond: unknown, mode: 'save' | 'run' = 'save') => conditionProblem(cond, scope, mode);

test('the limits and every message a filter gives are stated once', () => {
  expect(FILTER_LIMITS).toEqual({ maxConditions: 20, maxText: 200, maxChoices: 50 });
  expect(FILTER_MESSAGES).toEqual({
    match: 'Choose whether all or any of the conditions must match',
    notAList: 'Give the conditions as a list',
    tooMany: 'A filter can have up to 20 conditions',
    field: 'Choose a field of this table',
    cantFilter: "Records can't be filtered by this field",
    op: 'Choose a condition that fits this field',
    text: 'Enter the text to look for',
    textLong: 'Keep the text under 200 characters',
    textChar: "The text contains a character that can't be used",
    number: 'Enter a number',
    date: 'Enter a date, or choose a period',
    days: 'Enter a number of days from 1 to 366',
    choice: "Choose one of the field's choices",
    choices: "Choose one or more of the field's choices",
    tooManyChoices: 'Choose up to 50 choices',
    choiceGone: "That choice is no longer one of this field's choices",
    record: 'Choose a record',
    recordGone: 'That record no longer exists',
  });
});

test('each field has the kind of value its operators follow: a lookup, rollup or formula takes its result kind', () => {
  const kinds = Object.fromEntries(wo.fields.map((f) => [f.name, fieldValueKind(f, scope)]));
  expect(kinds).toEqual({ Hours: 'number', Rate: 'number', 'Parts cost': 'number', Notes: 'text', Opened: 'date', Paid: 'checkbox',
    Status: 'choice', Equipment: 'link', Serial: 'text', Due: 'date', Total: 'number', Photos: 'attachment' });
  const eq = scopeOf(equipment);
  expect(equipment.fields.slice(3).map((f) => fieldValueKind(f, eq))).toEqual(['date', 'number', 'number', 'date']);
  const broken: FieldDef = field('wo', 'bad', 'Bad', 'lookup', { kind: 'lookup', linkFieldId: 'gone', targetFieldId: 'sn' }, 12);
  expect(fieldValueKind(broken, scopeOf(withFields(orders, broken)))).toBeNull();
});

test('the operators of each kind, in the order offered, and how each reads', () => {
  expect(Object.fromEntries(Object.entries(OPERATORS).map(([k, ops]) => [k, ops.map((op) => OP_NAMES[op])]))).toEqual({
    text: ['is', 'is not', 'contains', 'does not contain', 'starts with', 'is empty', 'is not empty'],
    number: ['=', '≠', '>', '≥', '<', '≤', 'is empty', 'is not empty'],
    date: ['is', 'is before', 'is after', 'is on or before', 'is on or after', 'is empty', 'is not empty'],
    checkbox: ['is checked', 'is not checked'],
    choice: ['is', 'is not', 'is any of', 'is empty', 'is not empty'],
    link: ['is', 'is not', 'is empty', 'is not empty'],
    attachment: ['is empty', 'is not empty'],
  });
  expect(['empty', 'notEmpty', 'checked', 'notChecked', 'is', 'anyOf'].map((op) => takesNoValue(op as Condition['op']))).toEqual([true, true, true, true, false, false]);
  expect(NEGATED).toEqual({ isNot: 'is', notContains: 'contains', ne: 'eq', notEmpty: 'empty', notChecked: 'checked' });
});

test('a condition fits when its field, operator and value fit, and each misfit says what to fix', () => {
  const fits: Condition[] = [
    c('notes', 'contains', '50% off_\\"x"'), c('notes', 'empty'), c('hours', 'gte', '-12.5'), c('hours', 'eq', '999999999999999.999999'),
    c('opened', 'onOrBefore', { period: 'today' }), c('opened', 'is', { date: '2026-02-28' }), c('opened', 'after', { period: 'lastDays', days: 366 }),
    c('paid', 'checked'), c('status', 'isNot', 'Done'), c('status', 'anyOf', ['Open', 'Done']), c('machine', 'is', { id: '17', label: null }),
    c('photos', 'notEmpty'), c('serial', 'startsWith', 'KB'), c('due', 'before', { period: 'nextDays', days: 1 }), c('total', 'lt', '0'),
  ];
  for (const cond of fits) expect(problem(cond), JSON.stringify(cond)).toBeNull();
  const cases: [unknown, string][] = [
    [null, FILTER_MESSAGES.field], [c('gone', 'empty'), FILTER_MESSAGES.field], [c('sn', 'empty'), FILTER_MESSAGES.field],
    [c('hours', 'contains', '1'), FILTER_MESSAGES.op], [c('photos', 'is', 'x'), FILTER_MESSAGES.op], [c('paid', 'is', 'true'), FILTER_MESSAGES.op],
    [c('notes', 'empty', 'x'), FILTER_MESSAGES.op],
    [c('notes', 'is', '   '), FILTER_MESSAGES.text], [c('notes', 'is', 7), FILTER_MESSAGES.text],
    [c('notes', 'is', 'x'.repeat(201)), FILTER_MESSAGES.textLong], [c('notes', 'is', 'a\0b'), FILTER_MESSAGES.textChar],
    [c('hours', 'eq', '1e3'), FILTER_MESSAGES.number], [c('hours', 'eq', 12), FILTER_MESSAGES.number], [c('hours', 'eq', ' 12'), FILTER_MESSAGES.number],
    [c('opened', 'is', { date: '2026-02-30' }), FILTER_MESSAGES.date], [c('opened', 'is', '2026-02-01'), FILTER_MESSAGES.date],
    [c('opened', 'is', { period: 'fortnight' }), FILTER_MESSAGES.date], [c('opened', 'is', { period: 'today', days: 3 }), FILTER_MESSAGES.date],
    [c('opened', 'is', { period: 'lastDays', days: 0 }), FILTER_MESSAGES.days], [c('opened', 'is', { period: 'nextDays', days: 367 }), FILTER_MESSAGES.days],
    [c('opened', 'is', { period: 'lastDays', days: 1.5 }), FILTER_MESSAGES.days],
    [c('status', 'is', 'Waiting'), FILTER_MESSAGES.choiceGone], [c('status', 'is', ''), FILTER_MESSAGES.choice],
    [c('status', 'anyOf', []), FILTER_MESSAGES.choices], [c('status', 'anyOf', ['Open', 'Open']), FILTER_MESSAGES.choices],
    [c('status', 'anyOf', 'Open'), FILTER_MESSAGES.choices],
    [c('machine', 'is', '17'), FILTER_MESSAGES.record], [c('machine', 'is', { id: 'x' }), FILTER_MESSAGES.record],
  ];
  for (const [cond, message] of cases) expect(problem(cond), JSON.stringify(cond)).toBe(message);
});

test('a choice removed from the field is refused on save, and on a run simply matches what still holds it', () => {
  expect(problem(c('status', 'is', 'Waiting'), 'run')).toBeNull();
  expect(problem(c('status', 'anyOf', ['Open', 'Waiting']), 'run')).toBeNull();
  expect(problem(c('status', 'anyOf', ['Open', 'Waiting']), 'save')).toBe(FILTER_MESSAGES.choiceGone);
});

test('is any of takes up to 50 choices', () => {
  const many = Array.from({ length: 51 }, (_, i) => `C${i}`);
  const status: FieldDef = { ...field('wo', 'status', 'Status', 'choice', null, 6), options: many };
  const s = scopeOf({ ...wo, fields: wo.fields.map((f) => (f.id === 'status' ? status : f)) });
  expect(conditionProblem(c('status', 'anyOf', many.slice(0, 50)), s, 'save')).toBeNull();
  expect(conditionProblem(c('status', 'anyOf', many), s, 'save')).toBe('Choose up to 50 choices');
});

test('a formula whose result kind changed no longer fits the operator it was saved with', () => {
  const asText = { ...orders.fields.find((f) => f.id === 'total')!, config: { ...(orders.fields.find((f) => f.id === 'total')!.config as object), resultType: 'text' } } as FieldDef;
  const changed = scopeOf({ ...orders, fields: orders.fields.map((f) => (f.id === 'total' ? asText : f)) });
  expect(conditionProblem(c('total', 'gt', '100'), changed, 'run')).toBe(FILTER_MESSAGES.op);
});

test('a filter has all or any of up to 20 conditions, each problem under its place', () => {
  const twenty = Array.from({ length: 20 }, () => c('notes', 'notEmpty'));
  expect(filterProblems({ match: 'all', conditions: [] }, scope, 'save')).toEqual({});
  expect(filterProblems({ match: 'any', conditions: twenty }, scope, 'save')).toEqual({});
  expect(filterProblems({ match: 'any', conditions: [...twenty, c('notes', 'notEmpty')] }, scope, 'save')).toEqual({ filter: 'A filter can have up to 20 conditions' });
  expect(filterProblems({ match: 'some', conditions: [] }, scope, 'save')).toEqual({ filter: FILTER_MESSAGES.match });
  expect(filterProblems(undefined, scope, 'save')).toEqual({ filter: FILTER_MESSAGES.match });
  expect(filterProblems({ match: 'all', conditions: 'x' }, scope, 'save')).toEqual({ filter: FILTER_MESSAGES.notAList });
  expect(filterProblems({ match: 'all', conditions: [c('notes', 'empty'), c('hours', 'eq', 'x'), c('gone', 'empty')] }, scope, 'save'))
    .toEqual({ 'filter.1': 'Enter a number', 'filter.2': 'Choose a field of this table' });
});

test('a filter is stored with only what each condition needs, and its link records can be listed', () => {
  const sent = { match: 'all', conditions: [
    { fieldId: 'machine', op: 'is', value: { id: '17', label: 'JD 8245R', extra: 1 } }, { fieldId: 'notes', op: 'empty', value: null },
    { fieldId: 'opened', op: 'is', value: { period: 'thisWeek' } }, { fieldId: 'status', op: 'anyOf', value: ['Open'] },
  ] } as unknown as Filter;
  const clean = cleanFilter(sent);
  expect(clean).toEqual({ match: 'all', conditions: [
    { fieldId: 'machine', op: 'is', value: { id: '17', label: null } }, { fieldId: 'notes', op: 'empty', value: null },
    { fieldId: 'opened', op: 'is', value: { period: 'thisWeek' } }, { fieldId: 'status', op: 'anyOf', value: ['Open'] }] });
  expect(filterLinks(clean)).toEqual([{ fieldId: 'machine', id: '17' }]);
});

test('a filter in words', () => {
  const f: Filter = { match: 'all', conditions: [c('status', 'isNot', 'Done'), c('opened', 'onOrBefore', { period: 'today' })] };
  expect(filterText(f, wo.fields)).toBe('Status is not Done and Opened is on or before today');
  expect(filterText({ match: 'any', conditions: [c('notes', 'empty'), c('hours', 'gte', '8'), c('status', 'anyOf', ['Open', 'Done']),
    c('machine', 'is', { id: '1', label: 'JD 8245R' }), c('machine', 'isNot', { id: '2', label: null }),
    c('opened', 'after', { period: 'lastDays', days: 7 }), c('opened', 'is', { date: '2026-12-01' }), c('paid', 'notChecked'), c('gone', 'empty')] }, wo.fields))
    .toBe('Notes is empty or Hours ≥ 8 or Status is any of Open, Done or Equipment is JD 8245R or Equipment is not a record that no longer exists'
      + ' or Opened is after the last 7 days or Opened is 2026-12-01 or Paid is not checked or A field no longer in this table is empty');
  expect(filterText({ match: 'all', conditions: [] }, wo.fields)).toBe('');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w shared -- filter`
Expected: FAIL, cannot find module `../src/filter.js`.

- [ ] **Step 3: Write `filter.ts`**

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: one filter model, its operators and its fit check, shared by both sides"
```

---

### Task 3: What a report may be, and a report in words

**Files:**
- Create: `shared/src/reports.ts`, `shared/test/reports.test.ts`
- Test: `shared/test/reports.test.ts`

**Interfaces:**
- Consumes: `filterProblems`, `cleanFilter`, `fieldValueKind`, `filterText`, `CheckMode` (Task 2); `BUCKETS`, `bucketLabel` (Task 1).
- Produces (from `@shortline/shared/reports`):

```ts
export const REPORT_LIMITS: { maxReports: 100; maxColumns: 30; maxSortLevels: 3; maxTotals: 20; maxGroupLevels: 2; maxValues: 5; maxGroups: 1000; pageSize: 100 };
export const TOTAL_FNS: readonly TotalFn[];                       // sum, avg, min, max
export const TOTAL_NAMES: Record<TotalFn, string>;               // Sum, Average, Smallest, Largest
export const EMPTY_GROUP: '(empty)';
export const REPORT_MESSAGES: { … };                            // the texts in Messages
export const reportNameTaken: (name: string) => string;
export const reportsUseField: (names: readonly string[]) => string;
export function checkReport(raw: unknown, table: TableDef, tables: ReadonlyMap<string, TableDef>, mode: CheckMode):
  { ok: true; report: ReportBody } | { ok: false; problems: Record<string, string> };
export function reportFieldUses(report: ReportBody): { uses: Set<string>; shows: Set<string> };
export function groupLabel(value: GroupValue, kind: ValueKind, bucket: DateBucket | null): string;
export function describeReport(report: ReportBody, table: TableDef): string;
export function problemPlace(key: string): string;               // 'filter.1' → 'Condition 2'
```

- `checkReport` is the one check of a report body (all but its name, which the server checks with `checkName`, as every other name). It is called by the designer (mode `save`, to mark problems as they appear), by the server when a report is saved or previewed (`save`) and by the store when a report runs (`run`). On success it gives the body as it is stored: the filter through `cleanFilter`; `sort`, `totals` and `values` default to `[]` and `groupBy` to null; a grouping's `dir` defaults to `asc`; a date grouping's `bucket` defaults to `day`, and any other field's must be absent or null. Every problem is reported together, under its place.
- A list shows 1 to 30 different fields of the table, sorts by 0 to 3 fields of any kind but files, groups by at most one field of any kind but files, and totals only number fields it shows (each field and function once, at most 20). A summary has 1 or 2 groupings and 0 to 5 values (each a sum, average, smallest or largest of a number field, each once); the count is always there and is not one of the values.
- `reportFieldUses`: `uses` holds every field the filter, the sorts, the grouping or groupings, the totals or values name; `shows` holds the fields a list only shows. A field in `uses` cannot be deleted; one only in `shows` is taken off the list (Task 8).
- `describeReport` names the table, then `where` and the filter in words, then `grouped by …` (a date with `(by <bucket>)`, a descending one with `(descending)`), then for a list `sorted by … , then …`, and for a summary `showing the count, the sum of …`.

- [ ] **Step 1: Write the failing test**

```ts
// shared/test/reports.test.ts
import { expect, test } from 'vitest';
import {
  EMPTY_GROUP, REPORT_LIMITS, REPORT_MESSAGES, TOTAL_NAMES, checkReport, describeReport, groupLabel, problemPlace, reportFieldUses,
  reportNameTaken, reportsUseField,
} from '../src/reports.js';
import type { ReportBody } from '../src/types.js';
import { field, orders, tables, withFields } from './scope.js';

const wo = withFields(orders, field('wo', 'photos', 'Photos', 'attachment', null, 11));
const check = (body: unknown, mode: 'save' | 'run' = 'save') => checkReport(body, wo, tables, mode);
const none = { match: 'all', conditions: [] };
const open: ReportBody = {
  kind: 'list', filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'isNot', value: 'Done' }] },
  columns: ['notes', 'machine', 'opened', 'total'], sort: [{ fieldId: 'opened', dir: 'asc' }],
  groupBy: { fieldId: 'machine', bucket: null, dir: 'asc' }, totals: [{ fieldId: 'total', fn: 'sum' }],
};

test('the limits and messages of reports are stated once', () => {
  expect(REPORT_LIMITS).toEqual({ maxReports: 100, maxColumns: 30, maxSortLevels: 3, maxTotals: 20, maxGroupLevels: 2, maxValues: 5, maxGroups: 1000, pageSize: 100 });
  expect(REPORT_MESSAGES).toEqual({
    kind: 'Choose a list or a summary', columns: 'Choose the fields to show', columnsTooMany: 'Show up to 30 fields',
    columnOnce: 'A field can be shown only once', sortTooMany: 'Sort by up to 3 fields', sortField: "Records can't be sorted by this field",
    dir: 'Choose ascending or descending', groupField: "Records can't be grouped by this field", bucket: 'Choose day, week, month, quarter or year',
    groupsNeeded: 'Group by one or two fields', totalField: 'Only a field that holds numbers can be totalled',
    totalFn: 'Choose sum, average, smallest or largest', totalsTooMany: 'Add up to 20 totals', totalNotShown: 'Show the field to total it',
    totalOnce: 'Each total can be added only once', valuesTooMany: 'Add up to 5 values', notAList: 'Give these as a list',
    needsFixing: 'This report needs changing before it can run.', tooSlow: 'This report took too long to run. Narrow its filter and try again.',
    changed: 'Someone else saved this report while you were changing it.', tooManyReports: 'A table can have up to 100 reports',
    truncated: 'Showing the first 1,000 groups. Narrow the filter to see the rest.', noRecords: 'No records match this report.',
    order: "Give every one of this table's reports, each once", page: 'Choose a page number from 1',
  });
  expect([reportNameTaken('Open work orders'), reportsUseField(['Open work orders', 'Overdue'])])
    .toEqual(['A report named "Open work orders" already exists', 'Reports depend on this field: Open work orders, Overdue']);
  expect(TOTAL_NAMES).toEqual({ sum: 'Sum', avg: 'Average', min: 'Smallest', max: 'Largest' });
});

test('a list report: its fields, up to three sorts, one grouping and totals of the number fields it shows', () => {
  expect(check(open)).toEqual({ ok: true, report: open });
  expect(check({ kind: 'list', filter: none, columns: ['notes'] })).toEqual({ ok: true, report: { kind: 'list', filter: none, columns: ['notes'], sort: [], groupBy: null, totals: [] } });
  expect(check({ ...open, groupBy: { fieldId: 'opened', dir: 'desc' } })).toMatchObject({ ok: true, report: { groupBy: { fieldId: 'opened', bucket: 'day', dir: 'desc' } } });
  expect(check({ ...open, sort: [1, 2, 3].map(() => ({ fieldId: 'hours', dir: 'asc' })) }).ok).toBe(true);
  const refusals: [object, Record<string, string>][] = [
    [{ ...open, columns: [] }, { columns: REPORT_MESSAGES.columns }],
    [{ ...open, columns: ['notes', 'sn'] }, { columns: REPORT_MESSAGES.columns }],
    [{ ...open, columns: ['notes', 'notes'], totals: [] }, { columns: REPORT_MESSAGES.columnOnce }],
    [{ ...open, columns: Array.from({ length: 31 }, () => 'notes'), totals: [] }, { columns: REPORT_MESSAGES.columnsTooMany }],
    [{ ...open, sort: [{ fieldId: 'photos', dir: 'asc' }, { fieldId: 'hours', dir: 'up' }] }, { 'sort.0': REPORT_MESSAGES.sortField, 'sort.1': REPORT_MESSAGES.dir }],
    [{ ...open, sort: [1, 2, 3, 4].map(() => ({ fieldId: 'hours', dir: 'asc' })) }, { sort: REPORT_MESSAGES.sortTooMany }],
    [{ ...open, groupBy: { fieldId: 'photos', dir: 'asc' } }, { groupBy: REPORT_MESSAGES.groupField }],
    [{ ...open, groupBy: { fieldId: 'notes', bucket: 'month', dir: 'asc' } }, { groupBy: REPORT_MESSAGES.bucket }],
    [{ ...open, groupBy: { fieldId: 'opened', bucket: 'decade', dir: 'asc' } }, { groupBy: REPORT_MESSAGES.bucket }],
    [{ ...open, totals: [{ fieldId: 'notes', fn: 'sum' }, { fieldId: 'total', fn: 'median' }] }, { 'totals.0': REPORT_MESSAGES.totalField, 'totals.1': REPORT_MESSAGES.totalFn }],
    [{ ...open, totals: [{ fieldId: 'hours', fn: 'sum' }] }, { 'totals.0': REPORT_MESSAGES.totalNotShown }],
    [{ ...open, totals: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'sum' }] }, { totals: REPORT_MESSAGES.totalOnce }],
    [{ ...open, sort: 'opened' }, { sort: REPORT_MESSAGES.notAList }],
    [{ ...open, kind: 'chart' }, { kind: REPORT_MESSAGES.kind }],
    [{ ...open, filter: { match: 'all', conditions: [{ fieldId: 'hours', op: 'eq', value: 'x' }] } }, { 'filter.0': 'Enter a number' }],
  ];
  for (const [body, problems] of refusals) expect(check(body), JSON.stringify(body)).toEqual({ ok: false, problems });
});

test('a summary report: one or two groupings and up to five values', () => {
  const loads = { kind: 'summary', filter: { match: 'all', conditions: [{ fieldId: 'opened', op: 'is', value: { period: 'thisMonth' } }] },
    groups: [{ fieldId: 'machine', dir: 'asc' }, { fieldId: 'opened', dir: 'asc' }],
    values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'avg' }] };
  expect(check(loads)).toEqual({ ok: true, report: { ...loads,
    groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }, { fieldId: 'opened', bucket: 'day', dir: 'asc' }] } });
  expect(check({ ...loads, values: undefined })).toMatchObject({ ok: true, report: { values: [] } });
  const fns = ['sum', 'avg', 'min', 'max'] as const;
  const six = [...fns.map((fn) => ({ fieldId: 'total', fn })), { fieldId: 'hours', fn: 'sum' }, { fieldId: 'hours', fn: 'avg' }];
  expect(check({ ...loads, values: six.slice(0, 5) }).ok).toBe(true);
  expect(check({ ...loads, values: six })).toEqual({ ok: false, problems: { values: REPORT_MESSAGES.valuesTooMany } });
  expect(check({ ...loads, groups: [] })).toEqual({ ok: false, problems: { groups: REPORT_MESSAGES.groupsNeeded } });
  expect(check({ ...loads, groups: [1, 2, 3].map(() => ({ fieldId: 'notes', dir: 'asc' })) })).toEqual({ ok: false, problems: { groups: REPORT_MESSAGES.groupsNeeded } });
  expect(check({ ...loads, groups: [{ fieldId: 'photos', dir: 'asc' }] })).toEqual({ ok: false, problems: { 'groups.0': REPORT_MESSAGES.groupField } });
  expect(check({ ...loads, values: [{ fieldId: 'opened', fn: 'max' }] })).toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField } });
});

test('what a report depends on and what it only shows', () => {
  const uses = reportFieldUses(open);
  expect([[...uses.uses].sort(), [...uses.shows].sort()]).toEqual([['machine', 'opened', 'status', 'total'], ['notes']]);
  const summary: ReportBody = { kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }], values: [{ fieldId: 'hours', fn: 'sum' }] };
  expect([[...reportFieldUses(summary).uses].sort(), [...reportFieldUses(summary).shows]]).toEqual([['hours', 'machine'], []]);
});

test('groups are named as people read them', () => {
  expect([groupLabel(null, 'text', null), groupLabel(true, 'checkbox', null), groupLabel(false, 'checkbox', null), groupLabel('12.5', 'number', null),
    groupLabel('2026-11-01', 'date', 'month'), groupLabel('2026-11-29', 'date', 'week'), groupLabel('2026-11-30', 'date', null)])
    .toEqual([EMPTY_GROUP, 'Yes', 'No', '12.5', 'November 2026', 'Week of 2026-11-29', '2026-11-30']);
  expect(EMPTY_GROUP).toBe('(empty)');
});

test('a report in plain words', () => {
  const overdue: ReportBody = { ...open, filter: { match: 'all', conditions: [...open.filter.conditions, { fieldId: 'opened', op: 'onOrBefore', value: { period: 'today' } }] } };
  expect(describeReport(overdue, wo)).toBe('Work Orders where Status is not Done and Opened is on or before today, grouped by Equipment, sorted by Opened');
  expect(describeReport({ kind: 'list', filter: { match: 'all', conditions: [] }, columns: ['notes'], sort: [{ fieldId: 'opened', dir: 'desc' }, { fieldId: 'hours', dir: 'asc' }], groupBy: null, totals: [] }, wo))
    .toBe('Work Orders, sorted by Opened (descending), then Hours');
  expect(describeReport({ kind: 'summary', filter: { match: 'all', conditions: [{ fieldId: 'opened', op: 'is', value: { period: 'thisMonth' } }] },
    groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }, { fieldId: 'opened', bucket: 'day', dir: 'asc' }],
    values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'avg' }] }, wo))
    .toBe('Work Orders where Opened is this month, grouped by Equipment and Opened (by day), showing the count, the sum of Total and the average of Total');
});

test('where a problem is, in words', () => {
  expect(['filter', 'filter.1', 'sort.0', 'groupBy', 'groups.1', 'totals.0', 'values.2', 'columns', 'name'].map(problemPlace))
    .toEqual(['Filter', 'Condition 2', 'Sort 1', 'Grouping', 'Grouping 2', 'Total 1', 'Value 3', 'Fields shown', 'name']);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w shared -- reports`
Expected: FAIL, cannot find module `../src/reports.js`.

- [ ] **Step 3: Write `reports.ts`**

- [ ] **Step 4: Run every suite and the type checks**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the rules of a report, what it depends on and how it reads in words"
```

---

### Task 4: The store's report page: a filter, three sorts and offset pages, working out only what is needed

**Files:**
- Create: `server/src/records/filterSql.ts`, `server/src/records/reportSql.ts` (`totalSql` only; Task 5 adds the rest), `server/test/reporting.ts`, `server/test/report-filter.test.ts`, `server/test/report-dates.test.ts`, `server/test/report-page.test.ts`
- Modify: `server/src/records/readPlan.ts` (`ReadEnv.only`, `ReadPlan.value`, `ValueSql`, `neededFields`), `server/src/records/store.ts` (`StoreOptions.now`, `storeError`'s fourth argument, the private `plan`'s optional `given`, `reportStart`, `reportGuarded`, `readInOrder`, `reportPage`)
- Test: the three new test files; `server/test/formula-reads.test.ts`, `server/test/formula-safety.test.ts` and `server/test/store.test.ts` unchanged (a plan without `only` is exactly what it was)

**Interfaces:**
- Consumes: `buildReadPlan(accountId, table, decision, related, p, env)`, `ReadPlan` (`fields`, `select`, `label`, `sort`, `readAs`, `from`, `formulaCost`), `rowToDto`, `relatedTableIds` (`server/src/records/readPlan.ts`); `RecordStore`'s private `decide`, `related`, `plan`, `bound`, `fillFiles`; `storeError(err, log, source)`; `Params`; `accountTimeZone` (`server/src/accounts/timeZone.ts`); `todayIn` (`@shortline/shared/forms`); `checkReport`, `REPORT_LIMITS`, `REPORT_MESSAGES`, `groupLabel` (Task 3); `fieldValueKind`, `NEGATED`, `FILTER_MESSAGES` (Task 2); `dateRange` (Task 1).
- Produces:

```ts
// records/readPlan.ts
export interface ReadEnv { timeZone: string; budget?: FormulaBudget; only?: ReadonlySet<string> }
export interface ValueSql { sql: string; cast: SortCast | 'link' }
export interface ReadPlan { /* … as before … */ value(fieldId: string): ValueSql | null }
// records/filterSql.ts
export interface FilterEnv { accountId: string; table: TableDef; tables: ReadonlyMap<string, TableDef>; today: string }
export const likeEscape: (text: string) => string;
export function filterSql(filter: Filter, plan: ReadPlan, p: Params, env: FilterEnv): string | null;   // null: no conditions
// records/reportSql.ts
export function totalSql(t: ReportTotal, x: string, over?: string): string;   // decimal text; a sum of nothing is 0; an average to 4 places
// records/store.ts
export function storeError(err: unknown, log: StoreLog, source?: string, slow?: () => AppError): unknown;   // slow: what 57014 answers
export interface StoreOptions { limits?: StoreLimits; log?: StoreLog; now?: () => Date }
class RecordStore {
  reportPage(ctx: AccessContext, table: TableDef, body: { filter: Filter } & ListParts, page: number): Promise<ListResult>;
}
// test/reporting.ts
export interface Workshop { /* see the file */ }
export const NOW: Date;
export function buildWorkshop(make: () => Promise<Harness>, opts?: { authorize?: Authorize; now?: () => Date }): Promise<Workshop>;
export const list: (parts: Partial<ReportBody & ListParts>) => ReportBody & ListParts;
export const summary: (parts: Partial<ReportBody & SummaryParts>) => ReportBody & SummaryParts;
export function plant(w: Workshop, n: number, row: (i: number) => { machine: string | null; status: string | null; due: string | null; cost: string | null }): Promise<void>;
```

- `ReadEnv.only` makes a plan that chooses records and names none of them: it reads the fields in `only` and every field a formula among them uses, directly or through other formulas (`neededFields`, by `formulaRefs`), compiles only those formulas (so `from` holds only their subqueries), and has no record label (`label` is '' and the select list has no `_label`). Everything else about it is the plan the grid uses; without `only` nothing changes.
- `ReadPlan.value(fieldId)`: a link's record id column (`cast` `'link'`), otherwise exactly `sort(fieldId)` (the plain column, the lookup's `looked` subquery, the rollup's `value` subquery, the formula's `formulaOutput`); null where `sort` is null. An attachment field has neither; the filter reads its files from `core.files` (`not exists (… where account_id = … and table_id = … and field_id = … and record_id = r.id)`, the `(table_id, record_id)` index).
- `filterSql`, by kind, over `v = plan.value(fieldId).sql`: empty is `v is null`, and for text and choice also `v !~ '\S'`; text `is` is `lower(v) = lower($n::text)`, `contains` and `starts with` are `v ilike $n::text escape '\'` with the value escaped by `likeEscape`; number operators compare with `$n::numeric`; a date's `from` and `to` come from `dateRange(value, env.today)` and are bound as `::date` (`is` between them, `before` under `from`, `after` over `to`, `on or before` up to `to`, `on or after` from `from`); `checked` is `v is true`; choice `is` is `v = $n::text` and `is any of` `v = any($n::text[])`; link `is` is `v = $n::bigint`. Each condition is `coalesce(<positive>, false)`, a negated one `not coalesce(<its opposite>, false)`; conditions join with `and` or `or`.
- `reportPage(ctx, table, body, page)`: `page` a whole number from 1, else `invalid` `REPORT_MESSAGES.page`. Everything runs inside `reportGuarded`, which answers through `storeError(err, this.log, 'reports', () => new AppError('busy', REPORT_MESSAGES.tooSlow))`. `reportStart` takes the `view` decision (`decide`), the related tables, `checkReport(body, table, tables, 'run')` (problems: `invalid`, `REPORT_MESSAGES.needsFixing`, the problems as `fields`), the account's time zone and today (`todayIn(timeZone, this.now())`), and the full plan; a field the filter, a sort, the grouping or a total needs that the full plan does not read gives its place `FILTER_MESSAGES.cantFilter`, `REPORT_MESSAGES.sortField`, `groupField` or `totalField`. Then two statements: the first, over a plan with `only` set to those fields, selects `r.id` and each sort value and total value in a subquery `q` with the decision's record filter and `filterSql`, and around it `count(*) over ()` and each total `over ()`, ordered by the sort values each `nulls last` in its direction and then `q._rid asc`, `limit` 100 `offset` (page − 1) × 100, both bound; the second reads those records with the full plan (`where r.id = any($n::bigint[])` and the record filter) and `readInOrder` puts them in the first statement's order and fills their files. When the page asked for has no records and is past 1, one `count(*)` over the same `from` finds the last page, and that page is read and answered. `columns` is the report's columns that the full plan reads, in order; a total of nothing is `0` for a sum and null for the others.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/reporting.ts
// Equipment and Work Orders for the report tests: the shop foreman's example.
import type { ListParts, Me, RecordDto, ReportBody, SummaryParts, TableDef } from '@shortline/shared';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { authorize, type AccessContext, type Authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness } from './harness.js';

export interface Workshop {
  h: Harness; ctx: AccessContext; store: RecordStore; cookie: string; appId: string;
  equipment: TableDef; workOrders: TableDef;
  f: { name: string; make: string; title: string; machine: string; status: string; due: string; cost: string; done: string;
       doubled: string; machineMake: string };
  m: { jd: RecordDto; kubota: RecordDto; case: RecordDto };
  /** A work order; `values` keyed by the short names of `f`. */
  order(values: Partial<Record<keyof Workshop['f'], unknown>>): Promise<RecordDto>;
  reload(): Promise<void>;
}

/** The store's clock for these tests: 2026-12-08 at 20:30 UTC, which is 12:30 on 2026-12-08 in Los Angeles and 2026-12-09 in Auckland. */
export const NOW = new Date('2026-12-08T20:30:00Z');

export async function buildWorkshop(make: () => Promise<Harness>, opts: { authorize?: Authorize; now?: () => Date } = {}): Promise<Workshop> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Shop' } });
  const appId = made.json().id as string;
  const ctx = await resolveAppContext(h.pool, me, appId);
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const eq = await createTable(h.pool, ctx, 'Equipment');
  const wo = await createTable(h.pool, ctx, 'Work Orders');
  const name = await add(eq.id, { name: 'Name', type: 'text' });
  const makeField = await add(eq.id, { name: 'Make', type: 'text' });
  const title = await add(wo.id, { name: 'Title', type: 'text' });
  const machine = await add(wo.id, { name: 'Equipment', type: 'link', config: { targetTableId: eq.id } });
  const status = await add(wo.id, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] });
  const due = await add(wo.id, { name: 'Due', type: 'date' });
  const cost = await add(wo.id, { name: 'Cost', type: 'number' });
  const done = await add(wo.id, { name: 'Done', type: 'checkbox' });
  const doubled = await add(wo.id, { name: 'Doubled', type: 'formula', config: { expression: '[Cost] * 2' } });
  const machineMake = await add(wo.id, { name: 'Make', type: 'lookup', config: { linkFieldId: machine, targetFieldId: makeField } });
  const store = new RecordStore(h.pool, opts.authorize ?? authorize, { now: opts.now ?? (() => NOW) });
  const equipment = (await getTable(h.pool, eq.id))!;
  const f = { name, make: makeField, title, machine, status, due, cost, done, doubled, machineMake };
  const w: Workshop = {
    h, ctx, store, cookie: owner.cookie, appId, equipment, workOrders: (await getTable(h.pool, wo.id))!, f,
    m: {
      jd: await store.create(ctx, equipment, { [name]: 'JD 8245R', [makeField]: 'Deere' }),
      kubota: await store.create(ctx, equipment, { [name]: 'Kubota M7', [makeField]: 'Kubota' }),
      case: await store.create(ctx, equipment, { [name]: 'Case 340', [makeField]: 'Case' }),
    },
    order(values) {
      return store.create(ctx, w.workOrders, Object.fromEntries(Object.entries(values).map(([k, v]) => [f[k as keyof typeof f], v])));
    },
    async reload() {
      w.equipment = (await getTable(h.pool, eq.id))!;
      w.workOrders = (await getTable(h.pool, wo.id))!;
    },
  };
  return w;
}

/** A list report body: every part but the filter and columns empty unless given. */
export const list = (parts: Partial<ReportBody & ListParts>): ReportBody & ListParts =>
  ({ kind: 'list', filter: { match: 'all', conditions: [] }, columns: [], sort: [], groupBy: null, totals: [], ...parts });
export const summary = (parts: Partial<ReportBody & SummaryParts>): ReportBody & SummaryParts =>
  ({ kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [], values: [], ...parts });

/** Writes `n` work orders straight into the table with one statement, for the tests that need many. */
export async function plant(w: Workshop, n: number, row: (i: number) => { machine: string | null; status: string | null; due: string | null; cost: string | null }): Promise<void> {
  const rows = Array.from({ length: n }, (_, i) => row(i));
  const col = (id: string) => quoteIdent(columnName(id));
  await w.h.pool.query(
    `insert into ${qualified(w.ctx.accountId, w.workOrders.id)} (created_by, updated_by, ${col(w.f.title)}, ${col(w.f.machine)}, ${col(w.f.status)}, ${col(w.f.due)}, ${col(w.f.cost)})
     select $1, $1, 'WO ' || u.i, u.machine, u.status, u.due, u.cost
       from unnest($2::int[], $3::bigint[], $4::text[], $5::date[], $6::numeric[]) as u(i, machine, status, due, cost)`,
    [w.ctx.userId, rows.map((_, i) => i + 1), rows.map((r) => r.machine), rows.map((r) => r.status), rows.map((r) => r.due), rows.map((r) => r.cost)]);
}
```

```ts
// server/test/report-filter.test.ts
import type { Condition, Filter } from '@shortline/shared';
import { addField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** The titles of the work orders a filter matches, in title order. */
async function titles(w: Workshop, conditions: Condition[], match: Filter['match'] = 'all'): Promise<string[]> {
  const page = await w.store.reportPage(w.ctx, w.workOrders, list({ filter: { match, conditions }, columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'asc' }] }), 1);
  return page.records.map((r) => r.values[w.f.title] as string);
}

const c = (fieldId: string, op: Condition['op'], value: Condition['value'] = null): Condition => ({ fieldId, op, value });

async function seeded() {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'A leak', machine: w.m.jd.id, status: 'Open', due: '2026-12-01', cost: '0.1', done: false });
  await w.order({ title: 'B filter 50% off_', machine: w.m.jd.id, status: 'Done', due: '2026-12-08', cost: '0.2', done: true });
  await w.order({ title: 'C belt\\guard "x"', machine: w.m.kubota.id, status: 'Waiting', due: '2026-12-09', cost: '1250.50' });
  await w.order({ title: 'D tyres', status: null, due: null, cost: null });
  await w.order({ title: 'E   ', machine: w.m.case.id, status: 'Open', due: '2027-01-15', cost: '999999999999999.999999' });
  return w;
}

test('text compares ignoring case; contains and starts with take %, _, a backslash and quotes as typed', async () => {
  const w = await seeded();
  const t = w.f.title;
  expect(await titles(w, [c(t, 'is', 'a LEAK')])).toEqual(['A leak']);
  expect(await titles(w, [c(t, 'contains', '50% off_')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(t, 'contains', '%')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(t, 'contains', '_')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(t, 'contains', 'belt\\guard "x"')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(t, 'contains', "'")])).toEqual([]);
  expect(await titles(w, [c(t, 'startsWith', 'c BELT')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(t, 'notContains', 'e')])).toEqual(['A leak', 'B filter 50% off_', 'C belt\\guard "x"', 'D tyres', 'E   ']
    .filter((x) => !x.toLowerCase().includes('e')));
});

test('empty is no value or only spaces, and every negated operator also matches records with no value', async () => {
  const w = await seeded();
  const titlesNamed = w.f.title;
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  await w.reload();
  await w.store.update(w.ctx, w.workOrders, (await w.store.list(w.ctx, w.workOrders, {})).items[0]!.id, 1, { [notes]: '   ' });
  expect(await titles(w, [c(notes, 'empty')])).toHaveLength(5);
  expect(await titles(w, [c(notes, 'notEmpty')])).toEqual([]);
  expect(await titles(w, [c(w.f.status, 'isNot', 'Done')])).toEqual(['A leak', 'C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(w.f.status, 'empty')])).toEqual(['D tyres']);
  expect(await titles(w, [c(w.f.cost, 'ne', '0.1')])).toEqual(['B filter 50% off_', 'C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(w.f.machine, 'isNot', { id: w.m.jd.id, label: null })])).toEqual(['C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(w.f.done, 'notChecked')])).toEqual(['A leak', 'C belt\\guard "x"', 'D tyres', 'E   ']);
  expect(await titles(w, [c(titlesNamed, 'empty')])).toEqual([]);
});

test('numbers compare exactly as decimals, never through a float', async () => {
  const w = await seeded();
  expect(await titles(w, [c(w.f.cost, 'eq', '0.1')])).toEqual(['A leak']);
  expect(await titles(w, [c(w.f.cost, 'gt', '999999999999999.999998')])).toEqual(['E   ']);
  expect(await titles(w, [c(w.f.cost, 'lte', '0.2')])).toEqual(['A leak', 'B filter 50% off_']);
  expect(await titles(w, [c(w.f.cost, 'gte', '1250.5'), c(w.f.cost, 'lt', '1250.500001')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(w.f.doubled, 'eq', '0.6')])).toEqual([]);
  expect(await titles(w, [c(w.f.doubled, 'eq', '0.4')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(w.f.cost, 'empty')])).toEqual(['D tyres']);
});

test('dates and named periods: today is the account\'s, and before, after and on-or rules use the period\'s first and last day', async () => {
  const w = await seeded();
  const d = w.f.due;
  // NOW is 2026-12-08 in UTC, the account's zone.
  expect(await titles(w, [c(d, 'is', { period: 'today' })])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(d, 'onOrBefore', { period: 'today' })])).toEqual(['A leak', 'B filter 50% off_']);
  expect(await titles(w, [c(d, 'before', { period: 'today' })])).toEqual(['A leak']);
  expect(await titles(w, [c(d, 'after', { period: 'thisWeek' })])).toEqual(['E   ']);
  expect(await titles(w, [c(d, 'is', { period: 'thisMonth' })])).toEqual(['A leak', 'B filter 50% off_', 'C belt\\guard "x"']);
  expect(await titles(w, [c(d, 'is', { period: 'nextDays', days: 2 })])).toEqual(['B filter 50% off_', 'C belt\\guard "x"']);
  expect(await titles(w, [c(d, 'onOrAfter', { date: '2026-12-09' })])).toEqual(['C belt\\guard "x"', 'E   ']);
  expect(await titles(w, [c(d, 'empty')])).toEqual(['D tyres']);
  // In Auckland it is already 2026-12-09.
  await w.h.pool.query("update core.accounts set time_zone = 'Pacific/Auckland' where id = $1", [w.ctx.accountId]);
  expect(await titles(w, [c(d, 'is', { period: 'today' })])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(d, 'is', { period: 'yesterday' })])).toEqual(['B filter 50% off_']);
});

test('choices, checkboxes, links, lookups and files', async () => {
  const w = await seeded();
  expect(await titles(w, [c(w.f.status, 'anyOf', ['Open', 'Waiting'])])).toEqual(['A leak', 'C belt\\guard "x"', 'E   ']);
  expect(await titles(w, [c(w.f.done, 'checked')])).toEqual(['B filter 50% off_']);
  expect(await titles(w, [c(w.f.machine, 'is', { id: w.m.jd.id, label: null })])).toEqual(['A leak', 'B filter 50% off_']);
  expect(await titles(w, [c(w.f.machine, 'empty')])).toEqual(['D tyres']);
  expect(await titles(w, [c(w.f.machineMake, 'is', 'kubota')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(w.f.machineMake, 'empty')])).toEqual(['D tyres']);
  const photos = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photos', type: 'attachment' })).id;
  await w.reload();
  expect(await titles(w, [c(photos, 'empty')])).toHaveLength(5);
  expect(await titles(w, [c(photos, 'notEmpty')])).toEqual([]);
});

test('all and any', async () => {
  const w = await seeded();
  const open = c(w.f.status, 'is', 'Open');
  const jd = c(w.f.machine, 'is', { id: w.m.jd.id, label: null });
  expect(await titles(w, [open, jd])).toEqual(['A leak']);
  expect(await titles(w, [open, jd], 'any')).toEqual(['A leak', 'B filter 50% off_', 'E   ']);
  expect(await titles(w, [])).toHaveLength(5);
});

test('a choice removed from the field still finds the records that hold it, and a deleted linked record matches nothing', async () => {
  const w = await seeded();
  const { updateField } = await import('../src/schema/service.js');
  await updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Done'] });
  await w.reload();
  expect(await titles(w, [c(w.f.status, 'is', 'Waiting')])).toEqual(['C belt\\guard "x"']);
  expect(await titles(w, [c(w.f.machine, 'is', { id: '999999', label: null })])).toEqual([]);
});
```

```ts
// server/test/report-dates.test.ts
import { todayIn } from '@shortline/shared/forms';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test("the server's today in an account's zone is the database's, at midnight, across daylight saving and far from the server", async () => {
  const h = await makeHarness();
  const zones = ['UTC', 'America/Los_Angeles', 'America/St_Johns', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Pacific/Auckland',
    'Asia/Kathmandu', 'Australia/Lord_Howe', 'Europe/London', 'America/Sao_Paulo', 'Asia/Beirut'];
  const instants = ['2026-12-31T23:59:59Z', '2027-01-01T00:00:00Z', '2026-03-08T09:59:59Z', '2026-03-08T10:00:00Z', '2026-11-01T08:30:00Z',
    '2026-10-25T00:59:59Z', '2026-10-25T01:00:00Z', '2026-04-05T12:30:00Z', '2024-02-29T11:00:00Z', '2026-06-30T23:30:00Z', '2026-12-08T10:15:00Z'];
  const pairs = zones.flatMap((zone) => instants.map((at) => ({ zone, at })));
  const { rows } = await h.pool.query<{ zone: string; at: string; today: string }>(
    `select p.zone, p.at, (p.at::timestamptz at time zone p.zone)::date::text as today
       from unnest($1::text[], $2::text[]) as p(zone, at)`, [pairs.map((x) => x.zone), pairs.map((x) => x.at)]);
  for (const r of rows) expect(todayIn(r.zone, new Date(r.at)), `${r.zone} ${r.at}`).toBe(r.today);
});
```

```ts
// server/test/report-page.test.ts
import type { ListResult } from '@shortline/shared';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable, updateField } from '../src/schema/service.js';
import { columnName, formulaAlias, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide } from './shop.js';
import { buildWorkshop, list, plant } from './reporting.js';

const makeHarness = trackHarnesses();
const NEEDS_FIXING = 'This report needs changing before it can run.';
const titlesOf = (r: ListResult, title: string) => r.records.map((x) => x.values[title]);

test('three sort levels, each with blanks last in either direction, then record id', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const [title, status, cost] of [['a', 'Open', '5'], ['b', 'Open', null], ['c', 'Done', '5'], ['d', null, '1'], ['e', 'Open', '5']] as const) {
    await w.order({ title, status, cost, due: '2026-12-01' });
  }
  const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title],
    sort: [{ fieldId: w.f.due, dir: 'asc' }, { fieldId: w.f.cost, dir: 'desc' }, { fieldId: w.f.status, dir: 'asc' }] }), 1);
  expect(titlesOf(r, w.f.title)).toEqual(['c', 'a', 'e', 'd', 'b']);
  const descending = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'desc' }] }), 1);
  expect(titlesOf(descending, w.f.title)).toEqual(['e', 'd', 'c', 'b', 'a']);
  expect([r.groups, r.columns, r.totals]).toEqual([null, [w.f.title], []]);
});

test('250 records page as 100, 100 and 50 in record order with no repeats; a page past the last answers the last; page 0 is refused', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 250, () => ({ machine: w.m.jd.id, status: 'Open', due: '2026-12-01', cost: '0.1' }));
  const body = list({ columns: [w.f.title] });
  const pages = [1, 2, 3].map((n) => w.store.reportPage(w.ctx, w.workOrders, body, n));
  const got = await Promise.all(pages);
  expect(got.map((p) => [p.records.length, p.page, p.pages, p.total, p.pageSize])).toEqual([[100, 1, 3, 250, 100], [100, 2, 3, 250, 100], [50, 3, 3, 250, 100]]);
  const ids = got.flatMap((p) => p.records.map((r) => r.id));
  expect(new Set(ids).size).toBe(250);
  expect(ids).toEqual([...ids].sort((a, b) => Number(a) - Number(b)));
  const past = await w.store.reportPage(w.ctx, w.workOrders, body, 9);
  expect([past.page, past.records.length, past.records[0]!.id]).toEqual([3, 50, ids[200]]);
  await expect(w.store.reportPage(w.ctx, w.workOrders, body, 0)).rejects.toMatchObject({ code: 'invalid', message: 'Choose a page number from 1' });
});

test('no record matches: no records, page 1 of 1, a sum of nothing is 0 and an average of nothing is blank', async () => {
  const w = await buildWorkshop(makeHarness);
  const r = await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }] }), 4);
  expect([r.records, r.total, r.page, r.pages, r.totals.map((t) => t.value)]).toEqual([[], 0, 1, 1, ['0', null]]);
});

test('only the calculated fields the filter, sorts, grouping and totals need are worked out for every record; the rest for the page only', async () => {
  const w = await buildWorkshop(makeHarness);
  const unused = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Unused', type: 'formula', config: { expression: '[Cost] * 3' } })).id;
  await w.reload();
  await w.order({ title: 'Leak', machine: w.m.jd.id, cost: '2' });
  const spy = vi.spyOn(w.h.pool, 'query');
  try {
    const r = await w.store.reportPage(w.ctx, w.workOrders, list({ filter: { match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '1' }] },
      columns: [w.f.title, unused] }), 1);
    expect(r.records[0]!.values[unused]).toBe(6);
    const reads = spy.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes(qualified(w.ctx.accountId, w.workOrders.id)));
    expect(reads).toHaveLength(2);
    const [choose, page] = reads as [string, string];
    expect([choose.includes(formulaAlias(w.f.doubled)), choose.includes(formulaAlias(unused)), choose.includes('_label'), choose.includes(' offset ')])
      .toEqual([true, false, false, true]);
    expect([page.includes(formulaAlias(w.f.doubled)), page.includes(formulaAlias(unused)), page.includes('_label'), page.includes('= any(')])
      .toEqual([true, true, true, true]);
  } finally {
    spy.mockRestore();
  }
});

test('a report whose field changed after it was saved does not run, and says which part to fix', async () => {
  const w = await buildWorkshop(makeHarness);
  const body = list({ filter: { match: 'all', conditions: [{ fieldId: w.f.title, op: 'notEmpty', value: null }, { fieldId: w.f.doubled, op: 'gt', value: '1' }] },
    columns: [w.f.title, w.f.doubled], sort: [{ fieldId: w.f.doubled, dir: 'asc' }], totals: [{ fieldId: w.f.doubled, fn: 'sum' }] });
  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '"x" & [Cost]' } });
  await w.reload();
  await expect(w.store.reportPage(w.ctx, w.workOrders, body, 1)).rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING,
    fields: { 'filter.1': 'Choose a condition that fits this field', 'totals.0': 'Only a field that holds numbers can be totalled' } });
  // A field this reader may not see is as good as gone: it cannot be sorted by, and as a shown field it is left out.
  const blind = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: hide([w.f.cost]) }));
  await expect(blind.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.cost, dir: 'asc' }] }), 1))
    .rejects.toMatchObject({ code: 'invalid', message: NEEDS_FIXING, fields: { 'sort.0': "Records can't be sorted by this field" } });
  expect((await blind.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title, w.f.cost] }), 1)).columns).toEqual([w.f.title]);
});

test('the record filter of the view decision applies to every record a report counts and totals', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Mine', cost: '1' });
  await w.order({ title: 'Theirs', cost: '100' });
  const store = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(w.f.title))} = ?`, params: ['Mine'] } } }));
  const r = await store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title, w.f.cost], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }), 1);
  expect([titlesOf(r, w.f.title), r.total, r.totals[0]!.value]).toEqual([['Mine'], 1, '1']);
});

test('a report on a table of another app is not found', async () => {
  const w = await buildWorkshop(makeHarness);
  const other = await buildWorkshop(async () => w.h);
  await expect(w.store.reportPage(w.ctx, other.workOrders, list({ columns: [other.f.title] }), 1)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
});

test('a report too heavy for the statement time limit answers busy with its own message, and the pool reads again afterwards', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 200 }));
  const slow = await createTable(w.h.pool, w.ctx, 'Slow');
  const t = (await addField(w.h.pool, w.ctx, slow.id, { name: 'T', type: 'text' })).id;
  const joined = (await addField(w.h.pool, w.ctx, slow.id, { name: 'S', type: 'formula', config: { expression: Array(250).fill('[T]').join('&') } })).id;
  // Written straight into the table: 20 records of 10,000 characters, each joined to itself 250 times by S.
  await w.h.pool.query(`insert into ${qualified(w.ctx.accountId, slow.id)} (created_by, updated_by, ${quoteIdent(columnName(t))})
    select $1, $1, $2 from generate_series(1, 20)`, [w.ctx.userId, '€'.repeat(10000)]);
  const table = (await getTable(w.h.pool, slow.id))!;
  await expect(w.store.reportPage(w.ctx, table, list({ filter: { match: 'all', conditions: [{ fieldId: joined, op: 'contains', value: 'x' }] }, columns: [t] }), 1))
    .rejects.toMatchObject({ code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  expect((await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title] }), 1)).total).toBe(0);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- report-filter report-dates report-page`
Expected: FAIL, `w.store.reportPage is not a function`; the today test passes at once (it pins `todayIn` against Postgres for the zones a report will meet).

- [ ] **Step 3: Write `only` and `value` in the read plan, `filterSql.ts`, `totalSql`, and the store's report page**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, every existing test unchanged.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a report page through the record store, filtered, sorted and counted, with formulas worked out only where needed"
```

---

### Task 5: Groups on a report page, with their whole counts and totals

**Files:**
- Create: `server/test/report-groups.test.ts`
- Modify: `server/src/records/reportSql.ts` (`bucketSql`, `GroupSql`, `groupSql`), `server/src/records/store.ts` (`reportPage` groups; `sameGroup`)
- Test: `server/test/report-groups.test.ts`, `server/test/report-dates.test.ts`

**Interfaces:**
- Consumes: `reportPage`, `reportStart`, `ReadPlan.value` and `.sort`, `totalSql` (Task 4); `boundDate` (`server/src/records/formulaSql.ts`); `groupLabel`, `EMPTY_GROUP` (Task 3); `bucketStart`, `BUCKETS`, `addDays` (Task 1).
- Produces:

```ts
// records/reportSql.ts
export function bucketSql(date: string, bucket: DateBucket): string;
export interface GroupSql { key: string; order: string; text: (key: string) => string; label: string | null }
export function groupSql(g: ReportGroup, field: FieldDef, kind: ValueKind, plan: ReadPlan, p: Params): GroupSql;
```

- `bucketSql`: `day` the date; `week` `(d - extract(dow from d)::int)`; `month`, `quarter` and `year` `date_trunc('<literal>', (d)::timestamp)::date` (a `timestamp`, so the session's time zone never moves a day).
- `groupSql`, over `v = plan.value(g.fieldId).sql`: text and choice group by `(case when v ~ '\S' then v end)` (only spaces is empty); a choice's order is `array_position($n::text[], key)` with the field's choices bound, so groups come in the field's own order and a removed choice after the current ones; a number by `v` (text `trim_scale(key)::text`); a checkbox by `v`, ordered by `(v)::int`; a date by `bucketSql(boundDate(v), g.bucket ?? 'day')` (a stored date outside years 1 to 9999 is empty), text `key::text`; a link by the record id, ordered by the link's record name (`plan.sort(g.fieldId).sql`, the grid's own label expression), which is also its `label`.
- In `reportPage` a grouping adds to the subquery `_g` (key), `_go` (order) and, for a link, `_gl` (name); orders by `_go` then `_g`, each `nulls last` in the grouping's direction, before the sort levels; and adds around it `count(*) over (partition by q._g)`, `row_number() over (partition by q._g order by <the page's order>)`, the key as text, and each total `over (partition by q._g)`. The page's groups are its runs of records with the same key; each takes its whole group's count and totals from its first record; `continued` is true when that record's `row_number` is over 1. A group's `label` is the link's record name, or `groupLabel(value, kind, bucket)`; (empty) is always last.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/report-groups.test.ts
import type { ListParts, ListResult, ReportBody } from '@shortline/shared';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, plant, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** Open work orders by machine: Status is not Done, grouped by Equipment, sorted by Due, Cost totalled. */
const openByMachine = (w: Workshop, extra: ReportBody['filter']['conditions'] = []) => list({
  filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'isNot', value: 'Done' }, ...extra] },
  columns: [w.f.title, w.f.due, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'asc' }],
  groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }],
});

const heads = (r: ListResult) => r.groups!.map((g) => [g.label, g.count, g.totals.map((t) => t.value), g.start, g.size, g.continued]);
const titlesOf = (w: Workshop, r: ListResult) => r.records.map((x) => x.values[w.f.title]);

test('open work orders by machine: each machine a group with its count and totals, (empty) last, and the whole report totalled', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.kubota.id, status: 'Open', due: '2026-12-10', cost: '0.1' });
  await w.order({ title: 'Filter', machine: w.m.jd.id, status: 'Open', due: '2026-12-02', cost: '0.2' });
  await w.order({ title: 'Belt', machine: w.m.jd.id, status: 'Waiting', due: '2026-11-20', cost: '1250.50' });
  await w.order({ title: 'Tyres', machine: w.m.jd.id, status: 'Done', due: '2026-11-01', cost: '400' });
  await w.order({ title: 'Seat', status: 'Open', due: '2026-12-01', cost: null });
  const r = await w.store.reportPage(w.ctx, w.workOrders, openByMachine(w), 1);
  expect(r.columns).toEqual([w.f.title, w.f.due, w.f.cost]);
  expect(titlesOf(w, r)).toEqual(['Belt', 'Filter', 'Leak', 'Seat']);
  expect(heads(r)).toEqual([
    ['JD 8245R', 2, ['1250.7', '625.35'], 0, 2, false],
    ['Kubota M7', 1, ['0.1', '0.1'], 2, 1, false],
    ['(empty)', 1, ['0', null], 3, 1, false]]);
  expect(r.groups!.map((g) => g.value)).toEqual([w.m.jd.id, w.m.kubota.id, null]);
  expect([r.total, r.page, r.pages]).toEqual([4, 1, 1]);
  expect(r.totals).toEqual([{ fieldId: w.f.cost, fn: 'sum', value: '1250.8' }, { fieldId: w.f.cost, fn: 'avg', value: '416.9333' }]);
  // Overdue work orders: a second condition, Due is on or before today (2026-12-08).
  const overdue = await w.store.reportPage(w.ctx, w.workOrders, openByMachine(w, [{ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } }]), 1);
  expect([titlesOf(w, overdue), heads(overdue).map((g) => g[0])]).toEqual([['Belt', 'Filter', 'Seat'], ['JD 8245R', '(empty)']]);
});

test("groups by choice in the field's order, by date bucket and by yes and no, each in its own direction with (empty) last", async () => {
  const w = await buildWorkshop(makeHarness);
  for (const [title, status, due, done] of [['a', 'Open', '2026-12-01', false], ['b', 'Waiting', '2026-11-30', true], ['c', 'Done', null, false], ['d', null, '2026-12-31', false]] as const) {
    await w.order({ title, status, due, done });
  }
  const groupsBy = async (groupBy: ListParts['groupBy']) =>
    heads(await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], sort: [{ fieldId: w.f.title, dir: 'asc' }], groupBy }), 1))
      .map((g) => [g[0], g[1]]);
  expect(await groupsBy({ fieldId: w.f.status, bucket: null, dir: 'desc' })).toEqual([['Done', 1], ['Waiting', 1], ['Open', 1], ['(empty)', 1]]);
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'month', dir: 'asc' })).toEqual([['November 2026', 1], ['December 2026', 2], ['(empty)', 1]]);
  expect(await groupsBy({ fieldId: w.f.due, bucket: 'week', dir: 'desc' })).toEqual([['Week of 2026-12-27', 1], ['Week of 2026-11-29', 2], ['(empty)', 1]]);
  expect(await groupsBy({ fieldId: w.f.done, bucket: null, dir: 'asc' })).toEqual([['No', 3], ['Yes', 1]]);
});

test('250 records grouped: a group across two pages keeps its whole count and totals on each, and says it continues', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 250, (i) => ({ machine: i < 150 ? w.m.jd.id : w.m.kubota.id, status: 'Open', due: '2026-12-01', cost: '0.1' }));
  const body = list({ columns: [w.f.title, w.f.cost], groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const pages = await Promise.all([1, 2, 3].map((n) => w.store.reportPage(w.ctx, w.workOrders, body, n)));
  expect(new Set(pages.flatMap((p) => p.records.map((r) => r.id))).size).toBe(250);
  expect(pages.map(heads)).toEqual([
    [['JD 8245R', 150, ['15'], 0, 100, false]],
    [['JD 8245R', 150, ['15'], 0, 50, true], ['Kubota M7', 100, ['10'], 50, 50, false]],
    [['Kubota M7', 100, ['10'], 0, 50, true]]]);
  expect(pages.map((p) => p.totals[0]!.value)).toEqual(['25', '25', '25']);
});
```

```ts
// server/test/report-dates.test.ts (added; import type { DateBucket } from '@shortline/shared', { BUCKETS, addDays, bucketStart } from
// '@shortline/shared/dates' and { bucketSql } from '../src/records/reportSql.js')
test('the database puts every day of four years, and the edges of the calendar, in the same bucket as the shared rule', async () => {
  const h = await makeHarness();
  const days: string[] = [];
  for (let d = '2023-12-25'; d <= '2028-01-07'; d = addDays(d, 1)) days.push(d);
  days.push('0001-01-07', '0001-12-31', '1582-10-15', '1900-02-28', '2000-02-29', '9999-12-31');
  for (const bucket of BUCKETS) {
    const { rows } = await h.pool.query<{ d: string; b: string }>(
      `select d::text as d, ${bucketSql('d', bucket as DateBucket)}::text as b from unnest($1::date[]) as d`, [days]);
    const wrong = rows.filter((r) => r.b !== bucketStart(r.d, bucket as DateBucket));
    expect(wrong, bucket).toEqual([]);
  }
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- report-groups report-dates`
Expected: FAIL, `bucketSql` is not exported and a grouped page answers `groups: null`.

- [ ] **Step 3: Write `bucketSql` and `groupSql`, and the groups of a report page**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: group a report page by one field, with each group's whole count and totals"
```

---

### Task 6: The summarise read

**Files:**
- Create: `server/test/report-summary.test.ts`
- Modify: `server/src/records/store.ts` (`summarise`)
- Test: `server/test/report-summary.test.ts`

**Interfaces:**
- Consumes: `reportStart`, `reportGuarded`, `filterSql`, `totalSql` (Task 4); `groupSql` (Task 5); `buildHauling` (`server/test/hauling.ts`, as built: Loads with Ticket, Date, Farm unit, Truck, Gross, Tare and the formula Net weight).
- Produces:

```ts
class RecordStore {
  summarise(ctx: AccessContext, table: TableDef, body: { filter: Filter } & SummaryParts): Promise<SummaryResult>;
}
```

- One statement, under `reportGuarded`: a subquery `q` over a plan with `only` set to the fields the filter, the groupings and the values need, selecting each level's key `_g<i>`, order `_o<i>` and link name `_l<i>`, and each value's field `_v<j>`; around it `group by rollup(q._g0[, q._g1])`, `count(*)`, each value by `totalSql` (no `over`), `grouping(q._g<i>)`, each key as text and `min(q._l<i>)`; ordered by `grouping(q._g0) desc` (the grand total first), then per level `min(q._o<i>)` and `q._g<i>` in the level's direction `nulls last`, with `grouping(q._g1) desc` before the second level's order so a first-level group comes before its own second-level groups; `limit` 1,002 bound. The first row is the grand total (with no records, a count of 0 and a sum of `0`); at most 1,000 group rows follow, of both levels together, and `truncated` is set when there were more. A first-level group's count and values are its whole group's, worked out by the database, even when not all its second-level groups came back.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/report-summary.test.ts
import type { SummaryGroup, SummaryParts, ReportBody } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';
import { NOW, buildWorkshop, list, plant, summary } from './reporting.js';

const makeHarness = trackHarnesses();

async function loads() {
  const s = await buildHauling(makeHarness);
  const store = new RecordStore(s.h.pool, authorize, { now: () => NOW });
  const load = (ticket: string, unit: string, date: string, gross: string, tare: string) =>
    store.create(s.ctx, s.loads, { [s.f.ticket]: ticket, [s.f.unit]: unit, [s.f.truck]: s.r.truck1.id, [s.f.date]: date, [s.f.gross]: gross, [s.f.tare]: tare });
  await load('T-1', s.r.north.id, '2026-12-01', '80000.1', '30000');
  await load('T-2', s.r.north.id, '2026-12-01', '79000.2', '30000');
  await load('T-3', s.r.north.id, '2026-12-03', '81000', '30000');
  await load('T-4', s.r.south.id, '2026-12-02', '60000', '29000.5');
  await load('T-5', s.r.south.id, '2026-11-30', '70000', '30000');   // last month: left out
  return { s, store };
}

/** Loads this month by farm unit: the count, the sum of Net weight and its average. */
const thisMonth = (s: Hauling, groups: SummaryParts['groups']): ReportBody & SummaryParts => summary({
  filter: { match: 'all', conditions: [{ fieldId: s.f.date, op: 'is', value: { period: 'thisMonth' } }] },
  groups, values: [{ fieldId: s.f.net, fn: 'sum' }, { fieldId: s.f.net, fn: 'avg' }],
});

const rows = (groups: SummaryGroup[]): unknown[] => groups.map((g) => [g.label, g.count, ...g.values, ...(g.groups ? [rows(g.groups)] : [])]);

test('loads this month by farm unit: each unit with its count, sum and average of Net weight, and a grand total', async () => {
  const { s, store } = await loads();
  const r = await store.summarise(s.ctx, s.loads, thisMonth(s, [{ fieldId: s.f.unit, bucket: null, dir: 'asc' }]));
  expect(rows(r.groups)).toEqual([['North 40', 3, '150000.3', '50000.1'], ['South 80', 1, '30999.5', '30999.5']]);
  expect(r.groups.map((g) => g.value)).toEqual([s.r.north.id, s.r.south.id]);
  expect([r.total, r.truncated]).toEqual([{ count: 4, values: ['180999.8', '45249.95'] }, false]);
});

test('a second grouping by day nests the days under each farm unit, and each unit keeps its own totals', async () => {
  const { s, store } = await loads();
  const r = await store.summarise(s.ctx, s.loads, thisMonth(s, [{ fieldId: s.f.unit, bucket: null, dir: 'asc' }, { fieldId: s.f.date, bucket: 'day', dir: 'desc' }]));
  expect(rows(r.groups)).toEqual([
    ['North 40', 3, '150000.3', '50000.1', [['2026-12-03', 1, '51000', '51000'], ['2026-12-01', 2, '99000.3', '49500.15']]],
    ['South 80', 1, '30999.5', '30999.5', [['2026-12-02', 1, '30999.5', '30999.5']]],
  ]);
  expect(r.total.count).toBe(4);
});

test('groups by month, by yes and no, by choice in the field\'s order, and (empty) last in either direction', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Done', due: '2026-11-03', done: true, cost: '0.1' });
  await w.order({ title: 'b', status: 'Open', due: '2026-12-31', cost: '0.2' });
  await w.order({ title: 'c', status: null, due: null, cost: '0.3' });
  await w.order({ title: 'd', status: 'Waiting', due: '2026-12-01', cost: '0.4' });
  const run = (groups: SummaryParts['groups']) => w.store.summarise(w.ctx, w.workOrders, summary({ groups, values: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  expect(rows((await run([{ fieldId: w.f.due, bucket: 'month', dir: 'asc' }])).groups))
    .toEqual([['November 2026', 1, '0.1'], ['December 2026', 2, '0.6'], ['(empty)', 1, '0.3']]);
  expect(rows((await run([{ fieldId: w.f.due, bucket: 'month', dir: 'desc' }])).groups).map((g) => (g as unknown[])[0]))
    .toEqual(['December 2026', 'November 2026', '(empty)']);
  expect(rows((await run([{ fieldId: w.f.done, bucket: null, dir: 'asc' }])).groups)).toEqual([['No', 3, '0.9'], ['Yes', 1, '0.1']]);
  expect(rows((await run([{ fieldId: w.f.status, bucket: null, dir: 'asc' }])).groups).map((g) => (g as unknown[])[0]))
    .toEqual(['Open', 'Waiting', 'Done', '(empty)']);
  expect(rows((await run([{ fieldId: w.f.doubled, bucket: null, dir: 'desc' }])).groups).map((g) => (g as unknown[])[0]))
    .toEqual(['0.8', '0.6', '0.4', '0.2']);
  expect(rows((await run([{ fieldId: w.f.machineMake, bucket: null, dir: 'asc' }])).groups)).toEqual([['(empty)', 4, '1']]);
  const total = (await run([{ fieldId: w.f.status, bucket: null, dir: 'asc' }])).total;
  expect(total).toEqual({ count: 4, values: ['1'] });
});

test('sums of money with cents and of very large numbers are exact decimal text', async () => {
  const w = await buildWorkshop(makeHarness);
  for (const cost of ['0.1', '0.2', '999999999999999.999999', '999999999999999.999999']) await w.order({ title: 'x', cost });
  const r = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }, { fieldId: w.f.cost, fn: 'min' }, { fieldId: w.f.cost, fn: 'max' }] }));
  expect(r.total.values).toEqual(['2000000000000000.299998', '500000000000000.075', '0.1', '999999999999999.999999']);
});

test('at most 1,000 groups come back, the rest said to be left out; the totals still count every record', async () => {
  const w = await buildWorkshop(makeHarness);
  const col = (id: string) => quoteIdent(columnName(id));
  await w.h.pool.query(`insert into ${qualified(w.ctx.accountId, w.workOrders.id)} (created_by, updated_by, ${col(w.f.title)}, ${col(w.f.cost)})
    select $1, $1, 'WO ' || lpad(i::text, 4, '0'), 1 from generate_series(1, 1001) as i`, [w.ctx.userId]);
  const r = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  expect([r.groups.length, r.groups.at(-1)!.label, r.truncated, r.total]).toEqual([1000, 'WO 1000', true, { count: 1001, values: ['1001'] }]);
  await w.h.pool.query(`delete from ${qualified(w.ctx.accountId, w.workOrders.id)} where ${col(w.f.title)} = 'WO 1001'`);
  const exactly = await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }] }));
  expect([exactly.groups.length, exactly.truncated]).toEqual([1000, false]);
});

test('no record matches: no groups, a count of 0', async () => {
  const { s, store } = await loads();
  const r = await store.summarise(s.ctx, s.loads, { ...thisMonth(s, [{ fieldId: s.f.unit, bucket: null, dir: 'asc' }]),
    filter: { match: 'all', conditions: [{ fieldId: s.f.date, op: 'is', value: { period: 'lastYear' } }] } });
  expect([r.groups, r.total, r.truncated]).toEqual([[], { count: 0, values: ['0', null] }, false]);
});

test('a summary of a table of another app is not found', async () => {
  const w = await buildWorkshop(makeHarness);
  const other = await buildWorkshop(async () => w.h);
  await expect(w.store.summarise(w.ctx, other.workOrders, summary({ groups: [{ fieldId: other.f.status, bucket: null, dir: 'asc' }] })))
    .rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
});

test('50,000 work orders: the first page, the deepest page and a two-level summary each stay well inside the time limit', async () => {
  const w = await buildWorkshop(makeHarness);
  const machines = [w.m.jd.id, w.m.kubota.id, w.m.case.id, null];
  await plant(w, 50_000, (i) => ({ machine: machines[i % 4]!, status: ['Open', 'Waiting', 'Done', null][i % 7 % 4]!,
    due: `2026-${String(1 + (Math.floor(i / 4) % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`, cost: `${i % 1000}.25` }));
  const body = list({ filter: { match: 'all', conditions: [{ fieldId: w.f.doubled, op: 'gt', value: '10' }] },
    columns: [w.f.title, w.f.cost, w.f.doubled, w.f.machineMake], sort: [{ fieldId: w.f.due, dir: 'asc' }, { fieldId: w.f.doubled, dir: 'desc' }],
    groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'avg' }] });
  const timed = async <T>(run: () => Promise<T>) => {
    const at = performance.now();
    const value = await run();
    return { value, ms: performance.now() - at };
  };
  const first = await timed(() => w.store.reportPage(w.ctx, w.workOrders, body, 1));
  const deepest = await timed(() => w.store.reportPage(w.ctx, w.workOrders, body, first.value.pages));
  const summed = await timed(() => w.store.summarise(w.ctx, w.workOrders, summary({ filter: body.filter,
    groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }, { fieldId: w.f.due, bucket: 'month', dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.doubled, fn: 'avg' }] })));
  console.log(`50,000 records: page 1 ${first.ms.toFixed(0)} ms, page ${first.value.pages} ${deepest.ms.toFixed(0)} ms, summary ${summed.ms.toFixed(0)} ms`);
  expect([deepest.value.page, deepest.value.records.length > 0]).toEqual([first.value.pages, true]);
  expect(summed.value.groups.map((g) => g.groups!.length)).toEqual([12, 12, 12, 12]);
  expect(summed.value.total.count).toBe(first.value.total);
  // Generous against a slow machine; the default statement time limit is 15 s.
  for (const ms of [first.ms, deepest.ms, summed.ms]) expect(ms).toBeLessThan(7_500);
}, 120_000);
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- report-summary`
Expected: FAIL, `store.summarise is not a function`.

- [ ] **Step 3: Write `summarise`**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS. The 50,000-record test prints its three times; the plan was written against 262 to 391 ms for page 1, 357 to 402 ms for page 498 (the deepest) and 147 to 159 ms for the two-level summary.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: summarise a table by one or two groupings in one statement, with a grand total"
```

---

### Task 7: Migration 010 and the report service

**Files:**
- Create: `server/migrations/010_reports.sql`, `server/src/reports/service.ts`, `server/test/reports.test.ts`
- Modify: `server/src/lib/common.ts` (`NameKind` gains `'Report'`)
- Modify (expectations change): `server/test/migrate.test.ts` (in `migrations create the core tables and are safe to rerun` the list gains `'reports'` between `'login_failures'` and `'sessions'`, because the migration adds that table)
- Test: `server/test/reports.test.ts`, `server/test/migrate.test.ts`

**Interfaces:**
- Consumes: `plainly(log, mode, run)` (`server/src/forms/service.ts`); `designTransaction`, `lockTables`, `requireDesign` (`server/src/schema/service.ts`); `getTable`, `getTables` (`server/src/schema/load.ts`); `checkName`, `isUuid`, `isUniqueViolation`, `notFound` (`server/src/lib/common.ts`); `relatedTableIds` (`server/src/records/readPlan.ts`); `authorize`; `RecordStore.getMany(ctx, table, ids, { files: false })`, `.reportPage`, `.summarise` (Tasks 4 to 6); `checkReport`, `REPORT_LIMITS`, `REPORT_MESSAGES`, `reportNameTaken` (Task 3); `filterLinks`, `FILTER_MESSAGES` (Task 2).
- Produces (`server/src/reports/service.ts`):

```ts
export async function tableIdOfReport(pool: Pool, reportId: string): Promise<string | null>;
export async function listReports(pool: Pool, ctx: AccessContext, tableId: string, log?: StoreLog): Promise<ReportSummary[]>;
export async function listAppReports(pool: Pool, ctx: AccessContext, log?: StoreLog): Promise<AppReportSummary[]>;
export async function readReport(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string): Promise<{ report: ReportDef; table: TableDef }>;
export async function createReport(pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown): Promise<ReportDef>;
export async function updateReport(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, raw: unknown): Promise<ReportDef>;
export async function deleteReport(pool: Pool, ctx: AccessContext, reportId: string, log?: StoreLog): Promise<void>;
export async function reorderReports(pool: Pool, ctx: AccessContext, tableId: string, raw: unknown, log?: StoreLog): Promise<ReportSummary[]>;
export async function runReport(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, page: number): Promise<ReportResult>;
export async function previewReport(pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown, page: number): Promise<ReportResult>;
```

```sql
-- server/migrations/010_reports.sql
create table core.reports (
  id uuid primary key,
  table_id uuid not null references core.tables on delete cascade,
  name text not null,
  kind text not null check (kind in ('list', 'summary')),
  definition jsonb not null,                   -- the report body as checkReport stored it, kind included
  version integer not null default 1,
  position integer not null,
  created_by uuid references core.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
create unique index on core.reports (table_id, lower(name));
create index on core.reports (created_by);                           -- a removed member's reports, set to no one
```

- Confinement: `ownTable` (a table of `ctx.appId`, else `notFound()`), `ownReport` (`core.reports join core.tables … where r.id = $1 and t.app_id = $2`, else `notFound()`; a malformed id before any query). Reading and listing need `view` of the table (`authorize`), every write and the preview `design` (`requireDesign`), as the form service does. Every function runs inside `plainly`, so a cut-off or deadlocked statement is `busy` and a table gone is `not_found`, each logged.
- `checked` (private) is the one save check: `checkName(raw.name, 'Report')` (skipped for a preview, which stores no name), `checkReport(raw, table, tables, 'save')` where `tables` is the table with every table its links, lookups and rollups read from, and then each link condition's record looked up through `store.getMany(…, { files: false })` on its target (one read per target table); one not found is `filter.<n>` `FILTER_MESSAGES.recordGone`. All problems together, as one field message.
- `createReport`: inside `designTransaction`, the table's row (`lockTables`), then the check against the table as it is under the lock, then the count (`REPORT_MESSAGES.tooManyReports` at 100) and the next position, then the insert (`created_by` the caller); a name taken is `conflict` `reportNameTaken(name)`.
- `updateReport`: `version` a whole number from 1, else the field message `version` `REPORT_MESSAGES.changed`; inside `designTransaction`, the table's row, then the report's row `for update`; a stored version other than the one sent is `conflict` `REPORT_MESSAGES.changed` and nothing is written; otherwise the check, then name, kind and definition replaced and the version raised by one.
- `readReport` fills each link condition's `label` from the record's name (null when it is gone or out of sight); the stored definition keeps `label: null`. `createReport` and `updateReport` answer the same way.
- `reorderReports`: `{ ids }` must name each of the table's reports once (`ids` `REPORT_MESSAGES.order`); positions are set from the list with one `update … from unnest($2::uuid[], $3::int[])`.
- `runReport` reads the stored definition and hands it to `store.reportPage` or `store.summarise`, which check it again (mode `run`); `previewReport` does the same with a body checked as a save is.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/reports.test.ts
import type { ListParts, ReportBody, ReportInput } from '@shortline/shared';
import { createReport, deleteReport, listAppReports, listReports, previewReport, readReport, reorderReports, runReport, updateReport } from '../src/reports/service.js';
import { createTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });

const openOrders = (w: Workshop, name = 'Open work orders'): ReportInput => ({ name, ...list({
  filter: { match: 'all', conditions: [{ fieldId: w.f.status, op: 'isNot', value: 'Done' }] },
  columns: [w.f.title, w.f.due, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'asc' }],
  groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }],
}) });

test('a report is made, read with its table, listed, changed with its version, and deleted', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  const { name, ...body } = openOrders(w);
  expect(made).toEqual({ id: made.id, tableId: w.workOrders.id, version: 1, name, ...body });
  expect(await readReport(w.h.pool, w.store, w.ctx, made.id)).toEqual({ report: made, table: w.workOrders });
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([
    { id: made.id, tableId: w.workOrders.id, name: 'Open work orders', kind: 'list', columns: [w.f.title, w.f.due, w.f.cost] }]);
  const overdue = { ...openOrders(w, 'Overdue work orders'), version: 1 };
  (overdue.filter.conditions).push({ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } });
  const changed = await updateReport(w.h.pool, w.store, w.ctx, made.id, overdue);
  expect([changed.version, changed.name, changed.filter.conditions.length]).toEqual([2, 'Overdue work orders', 2]);
  // A second save from version 1 is told, and changes nothing.
  await expect(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, 'Mine'), version: 1 }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else saved this report while you were changing it.' });
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.name).toBe('Overdue work orders');
  await deleteReport(w.h.pool, w.ctx, made.id);
  await expect(readReport(w.h.pool, w.store, w.ctx, made.id)).rejects.toMatchObject({ code: 'not_found' });
});

test(`two saves of one report racing 20 times: one wins, the other is told and writes nothing`, async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  for (let i = 0; i < 20; i++) {
    const version = i + 1;
    const results = await Promise.allSettled([
      updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, `A ${i}`), version }),
      updateReport(w.h.pool, w.store, w.ctx, made.id, { ...openOrders(w, `B ${i}`), version }),
    ]);
    expect(results.filter((r) => r.status === 'rejected').map((r) => ((r as PromiseRejectedResult).reason as { code: string }).code)).toEqual(['conflict']);
    const winner = (results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ name: string }>).value.name;
    expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report).toMatchObject({ name: winner, version: version + 1 });
  }
});

test('names are 1 to 80 characters and unique within a table ignoring case; another table may reuse one', async () => {
  const w = await buildWorkshop(makeHarness);
  await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w));
  await expect(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'open WORK orders')))
    .rejects.toMatchObject({ code: 'conflict', message: 'A report named "open WORK orders" already exists' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, '  ')), { name: "Report name can't be blank" });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'x'.repeat(81))), { name: 'Keep the name under 80 characters' });
  const other = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Open work orders', ...list({ columns: [w.f.name] }) });
  expect(other.tableId).toBe(w.equipment.id);
});

test('every problem of a body comes back together, under its place; nothing is stored', async () => {
  const w = await buildWorkshop(makeHarness);
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: '', ...list({
    filter: { match: 'all', conditions: [{ fieldId: w.f.cost, op: 'gt', value: 'lots' }, { fieldId: w.f.name, op: 'empty', value: null }] },
    columns: [], sort: [{ fieldId: w.f.cost, dir: 'up' } as never] }) }), {
    name: "Report name can't be blank", 'filter.0': 'Enter a number', 'filter.1': 'Choose a field of this table',
    columns: 'Choose the fields to show', 'sort.0': 'Choose ascending or descending' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'x', kind: 'chart' }), { kind: 'Choose a list or a summary', filter: 'Choose whether all or any of the conditions must match' });
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([]);
});

test('a link condition names its record by label when read; a record gone is refused on save and matches nothing when run', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.jd.id });
  const jdOnly = { name: 'JD', ...list({ filter: { match: 'all', conditions: [{ fieldId: w.f.machine, op: 'is', value: { id: w.m.case.id, label: 'anything' } }] }, columns: [w.f.title] }) };
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, jdOnly);
  expect(made.filter.conditions[0]!.value).toEqual({ id: w.m.case.id, label: 'Case 340' });
  expect((await w.h.pool.query('select definition from core.reports where id = $1', [made.id])).rows[0].definition.filter.conditions[0].value)
    .toEqual({ id: w.m.case.id, label: null });
  await w.store.delete(w.ctx, w.equipment, w.m.case.id);
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.filter.conditions[0]!.value).toEqual({ id: w.m.case.id, label: null });
  expect((await runReport(w.h.pool, w.store, w.ctx, made.id, 1))).toMatchObject({ kind: 'list', total: 0 });
  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...jdOnly, version: 1 }), { 'filter.0': 'That record no longer exists' });
});

test('a table holds up to 100 reports', async () => {
  const w = await buildWorkshop(makeHarness);
  const body = list({ columns: [w.f.title] });
  const values = Array.from({ length: 99 }, (_, i) => `('${crypto.randomUUID()}', $1, 'R${i}', 'list', $2::jsonb, ${i})`).join(', ');
  await w.h.pool.query(`insert into core.reports (id, table_id, name, kind, definition, position) values ${values}`, [w.workOrders.id, JSON.stringify(body)]);
  await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Hundredth', ...body });
  await expect(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'One more', ...body }))
    .rejects.toMatchObject({ code: 'invalid', message: 'A table can have up to 100 reports' });
});

test("reports are listed by the table's order, which can be changed only to name each of them once; the app lists them table by table", async () => {
  const w = await buildWorkshop(makeHarness);
  const a = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'A'));
  const b = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, openOrders(w, 'B'));
  const e = await createReport(w.h.pool, w.store, w.ctx, w.equipment.id, { name: 'Machines', ...list({ columns: [w.f.name] }) });
  expect((await reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids: [b.id, a.id] })).map((r) => r.name)).toEqual(['B', 'A']);
  for (const ids of [[b.id], [b.id, a.id, e.id], [a.id, a.id], 'x', [b.id, 7]]) {
    await refused(reorderReports(w.h.pool, w.ctx, w.workOrders.id, { ids }), { ids: "Give every one of this table's reports, each once" });
  }
  expect((await listAppReports(w.h.pool, w.ctx)).map((r) => [r.tableName, r.name])).toEqual([['Equipment', 'Machines'], ['Work Orders', 'B'], ['Work Orders', 'A']]);
});

test('a preview runs a body as it stands, checked as a save is but for its name, and stores nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Leak', machine: w.m.jd.id, status: 'Open', cost: '5' });
  const { name: _name, ...body } = openOrders(w);
  const r = await previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body, 1);
  expect(r).toMatchObject({ kind: 'list', total: 1, totals: [{ value: '5' }] });
  await refused(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...body, columns: [] }, 1), { columns: 'Choose the fields to show' });
  expect(await listReports(w.h.pool, w.ctx, w.workOrders.id)).toEqual([]);
});

test('another app\'s table and report are not found, whatever the call', async () => {
  const w = await buildWorkshop(makeHarness);
  const other = await buildWorkshop(async () => w.h);
  const theirs = await createReport(w.h.pool, other.store, other.ctx, other.workOrders.id, openOrders(other));
  const mine = (await createTable(w.h.pool, w.ctx, 'Mine')).id;
  const body: ReportBody & ListParts = list({ columns: [other.f.title] });
  for (const call of [
    () => readReport(w.h.pool, w.store, w.ctx, theirs.id), () => runReport(w.h.pool, w.store, w.ctx, theirs.id, 1),
    () => updateReport(w.h.pool, w.store, w.ctx, theirs.id, { ...openOrders(other), version: 1 }), () => deleteReport(w.h.pool, w.ctx, theirs.id),
    () => listReports(w.h.pool, w.ctx, other.workOrders.id), () => createReport(w.h.pool, w.store, w.ctx, other.workOrders.id, openOrders(other)),
    () => previewReport(w.h.pool, w.store, w.ctx, other.workOrders.id, body, 1), () => reorderReports(w.h.pool, w.ctx, other.workOrders.id, { ids: [theirs.id] }),
    () => readReport(w.h.pool, w.store, w.ctx, 'not-a-uuid'), () => readReport(w.h.pool, w.store, w.ctx, crypto.randomUUID()),
  ]) await expect(call()).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  // A filter cannot name a field of another table: it is not one of this table's.
  await refused(createReport(w.h.pool, w.store, w.ctx, mine, { name: 'Sneaky', ...list({
    filter: { match: 'all', conditions: [{ fieldId: other.f.title, op: 'notEmpty', value: null }] }, columns: [] }) }),
  { 'filter.0': 'Choose a field of this table', columns: 'Choose the fields to show' });
});
```

```ts
// server/test/migrate.test.ts (added)
test('010 keeps reports with their table, names unique within a table ignoring case, and a removed member\'s reports to no one', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  const insert = (name: string, kind = 'list') => h.pool.query(
    `insert into core.reports (id, table_id, name, kind, definition, position, created_by) values (gen_random_uuid(), $1, $2, $3, '{}', 0, $4)`,
    [t.id, name, kind, o.userId]);
  await insert('Open');
  await expect(insert('OPEN')).rejects.toMatchObject({ code: '23505' });
  await expect(insert('Chart', 'chart')).rejects.toMatchObject({ code: '23514' });
  expect((await h.pool.query('select version, created_by from core.reports')).rows).toEqual([{ version: 1, created_by: o.userId }]);
  await h.app.inject({ method: 'DELETE', url: `/api/tables/${t.id}`, headers: { cookie: o.cookie } });
  expect((await h.pool.query('select count(*)::int as n from core.reports')).rows[0].n).toBe(0);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- reports.test migrate`
Expected: FAIL, cannot find module `../src/reports/service.js`; `core.reports` does not exist.

- [ ] **Step 3: Write the migration, `NameKind`'s `'Report'`, and the service**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: saved reports: create, read, change with a version check, reorder, delete, run and preview"
```

---

### Task 8: Field and table deletes against reports, and the lock order

**Files:**
- Create: `server/src/reports/fields.ts`, `server/test/report-fields.test.ts`
- Modify: `server/src/schema/service.ts` (`deleteField` calls `reportsWithoutField` after its dependents check; the lock-order comment at the top of the file)
- Test: `server/test/report-fields.test.ts`; `server/test/schema.test.ts` and `server/test/concurrency.test.ts` unchanged

**Interfaces:**
- Consumes: `reportFieldUses`, `reportsUseField` (Task 3); `deleteField`'s transaction as built (`lockField`: the table's row, then the field's row; then `dependentsOfField`); `createReport`, `readReport`, `updateReport`, `listReports` (Task 7).
- Produces:

```ts
// server/src/reports/fields.ts (kept apart from the report service, which imports the schema service, as forms/lacking.ts is)
export async function reportsWithoutField(client: PoolClient, tableId: string, fieldId: string): Promise<void>;
```

- `reportsWithoutField`, inside the field delete's transaction after `lockField` and the dependents check: `select … from core.reports where table_id = $1 order by id for update`; when any report `uses` the field (`reportFieldUses`), the delete is refused with `conflict` `reportsUseField(<their names, by position, then id>)`, and fields that depend on the field are named first (that check comes before); otherwise every list that only shows the field gets its `columns` without it, its version raised by one and `updated_at` set. A report of another table never names this table's fields, so only the field's own table's reports are locked.
- The comment at the top of `server/src/schema/service.ts` begins: `Lock order for design changes, everywhere: app row, then table row, then form row, then field row, then report rows in id order (core.apps, core.tables, core.forms, core.fields, core.reports).` Report writes take the table's row and then their own; no call takes a report row and then a table or field row.
- Deleting a table removes its reports through `core.reports.table_id`'s `on delete cascade`, under the table's row lock `deleteTable` already takes. A link's target table can't be deleted while the link exists (`dependentsOfTable`), so a report grouped by a link never loses its target's names.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/report-fields.test.ts
import { createReport, listReports, readReport } from '../src/reports/service.js';
import { addField, deleteField, deleteTable, getTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, summary } from './reporting.js';

const makeHarness = trackHarnesses();

test('a field a report filters, sorts, groups or totals by cannot be deleted; the refusal names the reports', async () => {
  const w = await buildWorkshop(makeHarness);
  const make = (name: string, body: object) => createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name, ...body });
  await make('Overdue', list({ filter: { match: 'all', conditions: [{ fieldId: w.f.due, op: 'onOrBefore', value: { period: 'today' } }] }, columns: [w.f.title] }));
  await make('By status', list({ columns: [w.f.title], groupBy: { fieldId: w.f.status, bucket: null, dir: 'asc' } }));
  await make('Costs', list({ columns: [w.f.title, w.f.cost], sort: [{ fieldId: w.f.done, dir: 'asc' }], totals: [{ fieldId: w.f.cost, fn: 'sum' }] }));
  await make('Per machine', summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.doubled, fn: 'avg' }] }));
  const cases: [string, string][] = [
    [w.f.due, 'Reports depend on this field: Overdue'], [w.f.status, 'Reports depend on this field: By status'],
    [w.f.cost, 'Other fields depend on this field: Work Orders.Doubled'], [w.f.done, 'Reports depend on this field: Costs'],
    [w.f.machine, 'Other fields depend on this field: Work Orders.Make'], [w.f.doubled, 'Reports depend on this field: Per machine'],
  ];
  for (const [fieldId, message] of cases) await expect(deleteField(w.h.pool, w.ctx, fieldId)).rejects.toMatchObject({ code: 'conflict', message });
  expect((await getTable(w.h.pool, w.workOrders.id))!.fields).toHaveLength(w.workOrders.fields.length);
});

test('a field a list only shows is taken off the list when it is deleted, and the report\'s version moves on', async () => {
  const w = await buildWorkshop(makeHarness);
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  const photos = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Photos', type: 'attachment' })).id;
  await w.reload();
  const shown = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Shown', ...list({ columns: [w.f.title, notes, photos] }) });
  const other = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Other', ...list({ columns: [w.f.title] }) });
  await deleteField(w.h.pool, w.ctx, notes);
  await deleteField(w.h.pool, w.ctx, photos);
  const after = (await readReport(w.h.pool, w.store, w.ctx, shown.id)).report;
  expect([after.kind === 'list' && after.columns, after.version]).toEqual([[w.f.title], 3]);
  expect((await readReport(w.h.pool, w.store, w.ctx, other.id)).report.version).toBe(1);
});

test('deleting a table deletes its reports', async () => {
  const w = await buildWorkshop(makeHarness);
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Open', ...list({ columns: [w.f.title] }) });
  await deleteTable(w.h.pool, w.ctx, w.workOrders.id);
  expect((await w.h.pool.query('select 1 from core.reports where id = $1', [made.id])).rowCount).toBe(0);
  await expect(listReports(w.h.pool, w.ctx, w.workOrders.id)).rejects.toMatchObject({ code: 'not_found' });
});

test('deleting a shown field racing report saves 20 times never deadlocks: each answers, or is told the report changed', async () => {
  const w = await buildWorkshop(makeHarness);
  const { updateReport } = await import('../src/reports/service.js');
  for (let i = 0; i < 20; i++) {
    const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: `Notes ${i}`, type: 'text' })).id;
    await w.reload();
    const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: `R ${i}`, ...list({ columns: [w.f.title, notes] }) });
    const results = await Promise.allSettled([
      deleteField(w.h.pool, w.ctx, notes),
      updateReport(w.h.pool, w.store, w.ctx, made.id, { name: `R ${i} renamed`, ...list({ columns: [w.f.title, notes] }), version: 1 }),
    ]);
    const codes = results.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as { code?: string }).code));
    expect(codes[0]).toBe('ok');
    expect(['ok', 'conflict', 'invalid']).toContain(codes[1]);
    const report = (await readReport(w.h.pool, w.store, w.ctx, made.id)).report;
    expect(report.kind === 'list' && report.columns).toEqual([w.f.title]);
  }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- report-fields`
Expected: FAIL: the field deletes go through, and a shown field stays in the list's columns.

- [ ] **Step 3: Write `reportsWithoutField`, call it from `deleteField`, and change the lock-order comment**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a field a report depends on can't be deleted, and a shown one leaves the list with it"
```

---

### Task 9: The report routes, run and preview included

**Files:**
- Create: `server/src/reports/routes.ts`, `server/test/reports.routes.test.ts`
- Modify: `server/src/app.ts` (`registerReportRoutes` after the file routes)
- Test: `server/test/reports.routes.test.ts`

**Interfaces:**
- Consumes: every function of Task 7; `resolveTableContext`, `resolveAppContext` (`server/src/access/context.ts`); `accountTimeZone`; `RecordStore` built with `{ log: app.log }`, as the form routes build theirs; `REPORT_MESSAGES.page` (Task 3).
- Produces: the routes in the Routes table. `GET /api/reports/:reportId` answers `ReportView` (`{ report, table, timeZone }`), as `GET /api/forms/:formId` answers `FormView`. A report id resolves its table with `tableIdOfReport` and then `resolveTableContext`, so an unknown report and another account's report are the same `notFound()`. `?page=` is 1 when absent and otherwise 1 to 9 digits with a value of 1 or more (`pageOf`), else `invalid` `REPORT_MESSAGES.page`, checked before any query. A body that is not an object is an empty one, as on the form routes.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/reports.routes.test.ts
import type { AppReportSummary, ListResult, ReportView, SummaryResult } from '@shortline/shared';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

/** App Shop with Work Orders (Title, Status, Cost) over HTTP, and two work orders. */
async function setup() {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const as = (cookie: string) => (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const call = as(o.cookie);
  const app = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const orders = (await call('POST', `/api/apps/${app}/tables`, { name: 'Work Orders' })).json().id as string;
  const title = (await call('POST', `/api/tables/${orders}/fields`, { name: 'Title', type: 'text' })).json().id as string;
  const status = (await call('POST', `/api/tables/${orders}/fields`, { name: 'Status', type: 'choice', options: ['Open', 'Done'] })).json().id as string;
  const cost = (await call('POST', `/api/tables/${orders}/fields`, { name: 'Cost', type: 'number' })).json().id as string;
  for (const [t, s, c] of [['Leak', 'Open', 0.1], ['Filter', 'Done', 0.2]] as const) {
    await call('POST', `/api/tables/${orders}/records`, { values: { [title]: t, [status]: s, [cost]: c } });
  }
  const body = { name: 'Open work orders', kind: 'list', filter: { match: 'all', conditions: [{ fieldId: status, op: 'isNot', value: 'Done' }] },
    columns: [title, cost], sort: [], groupBy: null, totals: [{ fieldId: cost, fn: 'sum' }] };
  return { h, as, call, app, orders, title, status, cost, body };
}

test('reports over HTTP: create, list, read with the table and time zone, run, change, reorder and delete', async () => {
  const s = await setup();
  const created = await s.call('POST', `/api/tables/${s.orders}/reports`, s.body);
  expect(created.statusCode).toBe(201);
  const id = created.json().id as string;
  expect((await s.call('GET', `/api/tables/${s.orders}/reports`)).json()).toEqual([
    { id, tableId: s.orders, name: 'Open work orders', kind: 'list', columns: [s.title, s.cost] }]);
  const view = (await s.call('GET', `/api/reports/${id}`)).json() as ReportView;
  expect([view.report.name, view.report.version, view.table.id, view.timeZone]).toEqual(['Open work orders', 1, s.orders, 'UTC']);
  const run = (await s.call('GET', `/api/reports/${id}/run`)).json() as ListResult;
  expect([run.total, run.records.map((r) => r.values[s.title]), run.totals[0]!.value]).toEqual([1, ['Leak'], '0.1']);
  expect((await s.call('GET', `/api/reports/${id}/run?page=2`)).json().page).toBe(1);
  const changed = await s.call('PATCH', `/api/reports/${id}`, { ...s.body, name: 'Still open', version: 1 });
  expect([changed.statusCode, changed.json().version]).toEqual([200, 2]);
  const stale = await s.call('PATCH', `/api/reports/${id}`, { ...s.body, version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: 'Someone else saved this report while you were changing it.' } }]);
  const second = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Second' })).json().id as string;
  expect((await s.call('PUT', `/api/tables/${s.orders}/reports/order`, { ids: [second, id] })).json().map((r: { id: string }) => r.id)).toEqual([second, id]);
  expect(((await s.call('GET', `/api/apps/${s.app}/reports`)).json() as AppReportSummary[]).map((r) => [r.name, r.tableName]))
    .toEqual([['Second', 'Work Orders'], ['Still open', 'Work Orders']]);
  expect((await s.call('DELETE', `/api/reports/${id}`)).statusCode).toBe(204);
  expect((await s.call('GET', `/api/reports/${id}`)).statusCode).toBe(404);
});

test('a summary runs, and a preview runs a body that is not saved and stores nothing', async () => {
  const s = await setup();
  const summary = { kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [{ fieldId: s.status, dir: 'asc' }], values: [{ fieldId: s.cost, fn: 'sum' }] };
  const preview = await s.call('POST', `/api/tables/${s.orders}/reports/preview`, summary);
  expect(preview.statusCode).toBe(200);
  expect((preview.json() as SummaryResult).groups.map((g) => [g.label, g.count, g.values[0]])).toEqual([['Open', 1, '0.1'], ['Done', 1, '0.2']]);
  const refused = await s.call('POST', `/api/tables/${s.orders}/reports/preview`, { ...summary, groups: [] });
  expect([refused.statusCode, refused.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { groups: 'Group by one or two fields' } } }]);
  expect((await s.call('GET', `/api/tables/${s.orders}/reports`)).json()).toEqual([]);
  for (const page of ['0', 'x', '-1', '1.5']) {
    const bad = await s.call('POST', `/api/tables/${s.orders}/reports/preview?page=${page}`, s.body);
    expect([bad.statusCode, bad.json().error.message]).toEqual([422, 'Choose a page number from 1']);
  }
});

test('a report whose field changed answers 422 with each part to fix; one too heavy answers 503 with its own message, logged', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  await s.call('PATCH', `/api/fields/${s.status}`, { options: ['Open', 'Closed'] });
  expect((await s.call('GET', `/api/reports/${id}/run`)).statusCode).toBe(200);
  const formula = (await s.call('POST', `/api/tables/${s.orders}/fields`, { name: 'Big', type: 'formula', config: { expression: '[Cost] * 2' } })).json().id as string;
  const second = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Big ones', filter: { match: 'all', conditions: [{ fieldId: formula, op: 'gt', value: '0' }] } })).json().id as string;
  await s.call('PATCH', `/api/fields/${formula}`, { config: { expression: '"x"' } });
  const unfit = await s.call('GET', `/api/reports/${second}/run`);
  expect([unfit.statusCode, unfit.json()]).toEqual([422, { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'filter.0': 'Choose a condition that fits this field' } } }]);
  const warned: unknown[] = [];
  const warn = vi.spyOn(s.h.app.log, 'warn').mockImplementation(((details: unknown) => { warned.push(details); }) as never);
  const original = s.h.pool.query.bind(s.h.pool);
  const query = vi.spyOn(s.h.pool, 'query').mockImplementation(((sql: unknown, values?: unknown) =>
    typeof sql === 'string' && sql.includes(' offset ')
      ? Promise.reject(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))
      : original(sql as string, values as unknown[])) as never);
  try {
    const slow = await s.call('GET', `/api/reports/${id}/run`);
    expect([slow.statusCode, slow.json()]).toEqual([503, { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } }]);
    expect(warned).toEqual([{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }]);
  } finally {
    query.mockRestore();
    warn.mockRestore();
  }
});

test('another account gets the same 404 on every report route, and an unknown or malformed id does too', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const stranger = s.as((await s.h.signUpVerified()).cookie);
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  for (const [method, url, payload] of [
    ['GET', `/api/reports/${id}`], ['GET', `/api/reports/${id}/run`], ['PATCH', `/api/reports/${id}`, { ...s.body, version: 1 }],
    ['DELETE', `/api/reports/${id}`], ['GET', `/api/tables/${s.orders}/reports`], ['POST', `/api/tables/${s.orders}/reports`, s.body],
    ['POST', `/api/tables/${s.orders}/reports/preview`, s.body], ['PUT', `/api/tables/${s.orders}/reports/order`, { ids: [id] }],
    ['GET', `/api/apps/${s.app}/reports`], ['GET', '/api/reports/not-a-uuid'], ['GET', '/api/reports/00000000-0000-4000-8000-000000000000/run'],
  ] as const) {
    const res = await stranger(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 404, notFound]);
  }
  expect((await s.call('GET', `/api/reports/${id}`)).json().report.name).toBe('Open work orders');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- reports.routes`
Expected: FAIL, every report route answers 404 `Not found` (the app's not-found handler).

- [ ] **Step 3: Write the routes and register them**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: report routes: list, read, save, reorder, delete, run and preview"
```

---

### Task 10: Report paths and the filter builder

**Files:**
- Create: `web/src/reports/api.ts`, `web/src/reports/fixtures.ts`, `web/src/reports/FilterBuilder.tsx`, `web/src/reports/FilterBuilder.test.tsx`
- Modify: `web/src/styles.css` (`.design-part`: a fieldset with its legend as a heading, 16 px apart; `.filter-builder .design-line .line-body` lays its field, condition and value one under another at 360 px and side by side from 640 px; every `select`, `input` and `button` inside is at least `var(--tap)` tall)
- Test: `web/src/reports/FilterBuilder.test.tsx`

**Interfaces:**
- Consumes: `OPERATORS`, `OP_NAMES`, `takesNoValue`, `fieldValueKind`, `FILTER_LIMITS`, `FILTER_MESSAGES`, `filterProblems` (Task 2); `PERIODS`, `PERIOD_NAMES`, `takesDays` (Task 1); `holdProps` (`web/src/tables/hold.ts`); `LinkPicker` (`web/src/tables/LinkPicker.tsx`: `field`, `value: LinkValue | null`, `label`, `readOnly`, `onCommit`; its search box is named `Search for <label>`); `tablePath` (`web/src/tables/useRecords.ts`); `api` (`web/src/api/client.ts`); `field`, `machine` (`web/src/tables/fixtures.ts`); `loads` (`web/src/forms/fixtures.ts`).
- Produces:

```ts
// web/src/reports/api.ts (whole file below)
// web/src/reports/FilterBuilder.tsx
export interface FilterBuilderProps {
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;      // the table and every table its lookups and rollups read from
  filter: Filter;
  problems: Record<string, string>;           // by place: `filter`, `filter.<n>`
  held: boolean;                              // a save is out
  onChange(filter: Filter): void;
}
export function filterFields(table: TableDef, tables: ReadonlyMap<string, TableDef>): { field: FieldDef; kind: ValueKind }[];
export function newCondition(table: TableDef, tables: ReadonlyMap<string, TableDef>): Condition | null;
export function FilterBuilder(props: FilterBuilderProps);
```

```ts
// web/src/reports/api.ts
import type { QueryClient } from '@tanstack/react-query';
import type { AppReportSummary, ReportBody, ReportDef, ReportInput, ReportResult, ReportSummary, ReportView } from '@shortline/shared';
import { api } from '../api/client';
import { tablePath } from '../tables/useRecords';

export const reportsKey = (tableId: string) => ['reports', tableId] as const;
export const appReportsKey = (appId: string) => ['app-reports', appId] as const;
/** Every report as read, each under `reportKey`; every run, under `reportRunKey`. */
const reportViewsKey = ['report'] as const;
export const reportKey = (reportId: string) => [...reportViewsKey, reportId] as const;
const reportRunsKey = ['report-run'] as const;
export const reportRunKey = (reportId: string, page: number) => [...reportRunsKey, reportId, page] as const;

// The request paths for reports. Ids come from the address (decoded by the router), so each is encoded: an id such as
// `../me` stays one path segment and is answered as a report that does not exist.
const seg = encodeURIComponent;
export const reportPath = (reportId: string) => `/api/reports/${seg(reportId)}`;
export const reportRunPath = (reportId: string, page: number) => `${reportPath(reportId)}/run?page=${page}`;
export const tableReportsPath = (tableId: string) => `${tablePath(tableId)}/reports`;
export const previewPath = (tableId: string) => `${tableReportsPath(tableId)}/preview?page=1`;
const appReportsPath = (appId: string) => `/api/apps/${seg(appId)}/reports`;

export const fetchReport = (reportId: string) => api<ReportView>('GET', reportPath(reportId));
export const fetchReports = (tableId: string) => api<ReportSummary[]>('GET', tableReportsPath(tableId));
export const fetchAppReports = (appId: string) => api<AppReportSummary[]>('GET', appReportsPath(appId));
export const runReport = (reportId: string, page: number) => api<ReportResult>('GET', reportRunPath(reportId, page));
export const previewReport = (tableId: string, body: ReportBody) => api<ReportResult>('POST', previewPath(tableId), body);
export const createReport = (tableId: string, input: ReportInput) => api<ReportDef>('POST', tableReportsPath(tableId), input);
export const updateReport = (reportId: string, input: ReportInput & { version: number }) => api<ReportDef>('PATCH', reportPath(reportId), input);
export const deleteReport = (reportId: string) => api<void>('DELETE', reportPath(reportId));

/**
 * After a report is saved or deleted, or its table's design changes: the table's and the app's lists of reports, every
 * report as read and every run are fetched again where shown.
 */
export function refreshReports(queryClient: QueryClient, table: { id: string; appId: string }): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: reportsKey(table.id) }),
    queryClient.invalidateQueries({ queryKey: appReportsKey(table.appId) }),
    queryClient.invalidateQueries({ queryKey: reportViewsKey }),
    queryClient.invalidateQueries({ queryKey: reportRunsKey }),
  ]);
}
```

- The builder is a `fieldset` with the legend `Filter`: the list `Records must match` (`all of the conditions`, `any of the conditions`); `No conditions: every record is in the report.` when there are none; an `ol` of conditions, each a `fieldset` named `Condition <n>` holding `Field` (the fields with a kind, in position order), `Condition` (that kind's operators by `OP_NAMES`), the value input and `Remove` (named `Remove condition <n>`); then `Add condition`, disabled at 20 with `FILTER_MESSAGES.tooMany` beside it. A condition's problem is under its inputs and describes its group (`aria-describedby`).
- Value inputs: text `Text`; number `Number` (`inputmode="decimal"`, trimmed as typed, so the decimal text the server compares is exactly what was typed); date `Date or period` (`A date`, then each period by `PERIOD_NAMES`), then `Date` (`type="date"`) for a date or `Number of days` for the last or next N days (7 when the period is chosen); choice `Choice` (an empty option first), or for `is any of` a `fieldset` `Choices` of tick boxes; link the `LinkPicker` named `Record`, with `That record no longer exists` under it when the saved record's label is null. A saved choice no longer on the field is shown as `<choice> (no longer a choice)`; a saved operator that no longer fits its field as `<operator> (no longer fits)` with the select's value empty.
- Choosing another field starts the condition again on that field's first operator; choosing another operator keeps the value when both take the same shape of value.
- `Remove` puts focus on the `Field` select of the condition now in its place, else of the one before, else on `Add condition`. While `held`, inputs are `readOnly`, lists, tick boxes and buttons get `holdProps`, and nothing changes.

- [ ] **Step 1: Write the fixtures and the failing test**

```ts
// web/src/reports/fixtures.ts
// Work Orders and Equipment, Loads and Farm Units, their reports and results, for the report tests.
import type { FieldDef, ListResult, RecordDto, ReportDef, ReportView, SummaryResult, TableDef } from '@shortline/shared';
import { loads } from '../forms/fixtures';
import { field } from '../tables/fixtures';

const withChoices = (f: FieldDef, options: string[]): FieldDef => ({ ...f, options });

export const equipment: TableDef = { id: 't21', appId: 'app1', name: 'Equipment', labelFieldId: null, fields: [field('f_name', 't21', 'Name', 'text', null, 0)] };
export const workOrders: TableDef = { id: 't20', appId: 'app1', name: 'Work Orders', labelFieldId: null, fields: [
  field('f_title', 't20', 'Title', 'text', null, 0),
  field('f_machine', 't20', 'Equipment', 'link', { kind: 'link', targetTableId: 't21' }, 1),
  withChoices(field('f_status', 't20', 'Status', 'choice', null, 2), ['Open', 'Waiting', 'Done']),
  field('f_due', 't20', 'Due', 'date', null, 3),
  field('f_cost', 't20', 'Cost', 'number', null, 4),
  field('f_done', 't20', 'Done', 'checkbox', null, 5),
  field('f_photos', 't20', 'Photos', 'attachment', null, 6),
] };
export const farmUnits: TableDef = { id: 't10', appId: 'app1', name: 'Farm Units', labelFieldId: null, fields: [field('f_unitname', 't10', 'Name', 'text', null, 0)] };
export const appTables: TableDef[] = [equipment, farmUnits, loads, workOrders];

export const JD = { id: '1', label: 'JD 8245R' };
export const KUBOTA = { id: '2', label: 'Kubota M7' };

/** Open work orders by machine, as saved. */
export const openByMachine: ReportDef = {
  id: 'rp1', tableId: 't20', version: 3, name: 'Open work orders by machine', kind: 'list',
  filter: { match: 'all', conditions: [{ fieldId: 'f_status', op: 'isNot', value: 'Done' }] },
  columns: ['f_title', 'f_due', 'f_cost'], sort: [{ fieldId: 'f_due', dir: 'asc' }],
  groupBy: { fieldId: 'f_machine', bucket: null, dir: 'asc' }, totals: [{ fieldId: 'f_cost', fn: 'sum' }],
};
export const openView: ReportView = { report: openByMachine, table: workOrders, timeZone: 'America/Los_Angeles' };

export function order(n: number, title: string, due: string, cost: number | null, machine = JD): RecordDto {
  return { id: `${n}`, version: 1, label: title, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    values: { f_title: title, f_machine: machine, f_status: 'Open', f_due: due, f_cost: cost, f_done: false, f_photos: [] } };
}

/** Page 1 of 2 of Open work orders by machine: JD 8245R's three orders, then the first of Kubota M7's two. */
export const openPage1: ListResult = {
  kind: 'list', columns: ['f_title', 'f_due', 'f_cost'], total: 104, page: 1, pages: 2, pageSize: 100,
  records: [order(11, 'Belt', '2026-11-20', 1250.5), order(12, 'Filter', '2026-12-02', 0.2), order(13, 'Seat', '2026-12-03', null),
    ...Array.from({ length: 97 }, (_, i) => order(100 + i, `Kubota job ${i + 1}`, '2026-12-04', 1, KUBOTA))],
  groups: [
    { value: '1', label: 'JD 8245R', count: 3, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '1250.7' }], start: 0, size: 3, continued: false },
    { value: '2', label: 'Kubota M7', count: 101, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '101' }], start: 3, size: 97, continued: false },
  ],
  totals: [{ fieldId: 'f_cost', fn: 'sum', value: '1351.7' }],
};
export const openPage2: ListResult = {
  ...openPage1, page: 2, records: [order(300, 'Kubota job 98', '2026-12-05', 1, KUBOTA), order(301, 'Kubota job 99', '2026-12-06', 1, KUBOTA),
    order(302, 'Kubota job 100', '2026-12-07', 1, KUBOTA), order(303, 'Kubota job 101', '2026-12-08', 1, KUBOTA)],
  groups: [{ value: '2', label: 'Kubota M7', count: 101, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '101' }], start: 0, size: 4, continued: true }],
};

/** Loads this month by farm unit, by day. */
export const loadsThisMonth: ReportDef = {
  id: 'rp2', tableId: 't12', version: 1, name: 'Loads this month by farm unit', kind: 'summary',
  filter: { match: 'all', conditions: [{ fieldId: 'f_date', op: 'is', value: { period: 'thisMonth' } }] },
  groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' }, { fieldId: 'f_date', bucket: 'day', dir: 'asc' }],
  values: [{ fieldId: 'f_net', fn: 'sum' }, { fieldId: 'f_net', fn: 'avg' }],
};
export const loadsView: ReportView = { report: loadsThisMonth, table: loads, timeZone: 'America/Los_Angeles' };
export const loadsResult: SummaryResult = {
  kind: 'summary', truncated: false, total: { count: 4, values: ['180999.8', '45249.95'] },
  groups: [
    { value: '1', label: 'North 40', count: 3, values: ['150000.3', '50000.1'], groups: [
      { value: '2026-12-01', label: '2026-12-01', count: 2, values: ['99000.3', '49500.15'], groups: null },
      { value: '2026-12-03', label: '2026-12-03', count: 1, values: ['51000', '51000'], groups: null }] },
    { value: '3', label: 'South 80', count: 1, values: ['30999.5', '30999.5'], groups: [
      { value: '2026-12-02', label: '2026-12-02', count: 1, values: ['30999.5', '30999.5'], groups: null }] },
  ],
};
```

```tsx
// web/src/reports/FilterBuilder.test.tsx
import { useState } from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Condition, Filter } from '@shortline/shared';
import { filterProblems } from '@shortline/shared/filter';
import { machine } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { FilterBuilder } from './FilterBuilder';
import { appTables, workOrders } from './fixtures';

const tables = new Map(appTables.map((t) => [t.id, t]));
let latest: Filter = { match: 'all', conditions: [] };

/** The builder as the designer holds it: the filter in state, its problems by the shared check. */
function Holder({ start, held = false }: { start: Filter; held?: boolean }) {
  const [filter, setFilter] = useState(start);
  latest = filter;
  return <FilterBuilder table={workOrders} tables={tables} filter={filter} problems={filterProblems(filter, { fields: workOrders.fields, tables }, 'save')} held={held} onChange={setFilter} />;
}

const cond = (n: number) => screen.getByRole('group', { name: `Condition ${n}` });
const optionsOf = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);
const c = (fieldId: string, op: Condition['op'], value: Condition['value'] = null): Condition => ({ fieldId, op, value });

beforeEach(() => mockApi({ 'GET /api/me': { body: owner },
  'GET /api/tables/t21/records': { body: { items: [machine('1', 'JD 8245R'), machine('2', 'Kubota M7')], nextCursor: null } } }));

test('a new condition starts on the first field with its first condition, and says what its value needs until it has one', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [] }} />);
  const user = userEvent.setup();
  expect(await screen.findByText('No conditions: every record is in the report.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  expect(within(cond(1)).getByLabelText('Field')).toHaveValue('f_title');
  expect(optionsOf(within(cond(1)).getByLabelText('Field'))).toEqual(['Title', 'Equipment', 'Status', 'Due', 'Cost', 'Done', 'Photos']);
  expect(optionsOf(within(cond(1)).getByLabelText('Condition'))).toEqual(['is', 'is not', 'contains', 'does not contain', 'starts with', 'is empty', 'is not empty']);
  expect(cond(1)).toHaveAccessibleDescription('Enter the text to look for');
  await user.type(within(cond(1)).getByLabelText('Text'), 'leak');
  expect(cond(1)).not.toHaveAccessibleDescription('Enter the text to look for');
  expect(latest).toEqual({ match: 'all', conditions: [c('f_title', 'is', 'leak')] });
  await user.selectOptions(screen.getByLabelText('Records must match'), 'any of the conditions');
  expect(latest.match).toBe('any');
});

test('each kind of field offers its own conditions and the value input it needs', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_title', 'is', '')] }} />);
  const user = userEvent.setup();
  const field = () => within(cond(1)).getByLabelText('Field');
  const op = () => within(cond(1)).getByLabelText('Condition');
  await user.selectOptions(await screen.findByLabelText('Field'), 'Cost');
  expect(optionsOf(op())).toEqual(['=', '≠', '>', '≥', '<', '≤', 'is empty', 'is not empty']);
  expect(within(cond(1)).getByLabelText('Number')).toHaveAttribute('inputmode', 'decimal');
  await user.type(within(cond(1)).getByLabelText('Number'), ' 12.5 ');
  expect(latest.conditions[0]).toEqual(c('f_cost', 'eq', '12.5'));
  await user.selectOptions(field(), 'Status');
  expect(optionsOf(op())).toEqual(['is', 'is not', 'is any of', 'is empty', 'is not empty']);
  expect(optionsOf(within(cond(1)).getByLabelText('Choice'))).toEqual(['', 'Open', 'Waiting', 'Done']);
  await user.selectOptions(op(), 'is any of');
  const choices = within(cond(1)).getByRole('group', { name: 'Choices' });
  await user.click(within(choices).getByLabelText('Open'));
  await user.click(within(choices).getByLabelText('Waiting'));
  expect(latest.conditions[0]).toEqual(c('f_status', 'anyOf', ['Open', 'Waiting']));
  await user.selectOptions(field(), 'Due');
  expect(optionsOf(op())).toEqual(['is', 'is before', 'is after', 'is on or before', 'is on or after', 'is empty', 'is not empty']);
  expect(optionsOf(within(cond(1)).getByLabelText('Date or period'))).toEqual(['A date', 'today', 'yesterday', 'tomorrow', 'this week', 'last week',
    'this month', 'last month', 'this year', 'last year', 'the last N days', 'the next N days']);
  expect(latest.conditions[0]).toEqual(c('f_due', 'is', { period: 'today' }));
  await user.selectOptions(within(cond(1)).getByLabelText('Date or period'), 'the last N days');
  expect(within(cond(1)).getByLabelText('Number of days')).toHaveValue('7');
  await user.clear(within(cond(1)).getByLabelText('Number of days'));
  await user.type(within(cond(1)).getByLabelText('Number of days'), '400');
  expect(cond(1)).toHaveAccessibleDescription('Enter a number of days from 1 to 366');
  await user.selectOptions(within(cond(1)).getByLabelText('Date or period'), 'A date');
  fireEvent.change(within(cond(1)).getByLabelText('Date'), { target: { value: '2026-12-01' } });   // jsdom's date input takes a whole value
  await user.selectOptions(op(), 'is on or before');
  expect(latest.conditions[0]).toEqual(c('f_due', 'onOrBefore', { date: '2026-12-01' }));
  await user.selectOptions(field(), 'Done');
  expect(optionsOf(op())).toEqual(['is checked', 'is not checked']);
  expect(within(cond(1)).queryByRole('textbox')).not.toBeInTheDocument();
  await user.selectOptions(field(), 'Photos');
  expect(optionsOf(op())).toEqual(['is empty', 'is not empty']);
  await user.selectOptions(field(), 'Equipment');
  await user.selectOptions(op(), 'is not');
  await user.click(within(cond(1)).getByRole('searchbox', { name: 'Search for Record' }));
  await user.click(await screen.findByRole('button', { name: 'Kubota M7' }));
  expect(latest.conditions[0]).toEqual(c('f_machine', 'isNot', { id: '2', label: 'Kubota M7' }));
});

test('a record that no longer exists, a choice no longer on the field, and a condition that no longer fits are each shown so', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_machine', 'is', { id: '9', label: null }), c('f_status', 'is', 'Parts'), c('f_done', 'gt', '1')] }} />);
  expect(await within(cond(1)).findByText('That record no longer exists')).toBeInTheDocument();
  expect(within(cond(2)).getByLabelText('Choice')).toHaveValue('Parts');
  expect(within(within(cond(2)).getByLabelText('Choice')).getByRole('option', { name: 'Parts (no longer a choice)' })).toBeInTheDocument();
  expect(cond(2)).toHaveAccessibleDescription("That choice is no longer one of this field's choices");
  expect(within(cond(3)).getByLabelText('Condition')).toHaveValue('');
  expect(within(within(cond(3)).getByLabelText('Condition')).getByRole('option', { name: '> (no longer fits)' })).toBeInTheDocument();
  expect(cond(3)).toHaveAccessibleDescription('Choose a condition that fits this field');
});

test('Remove leaves focus on the next condition, else the one before, else Add condition', async () => {
  renderApp(<Holder start={{ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_title', 'is', 'b'), c('f_title', 'is', 'c')] }} />);
  const user = userEvent.setup();
  expect(screen.getByRole('list')).toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Remove condition 2' }));
  await vi.waitFor(() => expect(within(cond(2)).getByLabelText('Field')).toHaveFocus());
  expect(within(cond(2)).getByLabelText('Text')).toHaveValue('c');
  await user.click(screen.getByRole('button', { name: 'Remove condition 2' }));
  await vi.waitFor(() => expect(within(cond(1)).getByLabelText('Field')).toHaveFocus());
  await user.click(screen.getByRole('button', { name: 'Remove condition 1' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Add condition' })).toHaveFocus());
  expect(latest.conditions).toEqual([]);
});

test('a filter holds up to 20 conditions', async () => {
  const nineteen = Array.from({ length: 19 }, () => c('f_done', 'checked'));
  renderApp(<Holder start={{ match: 'all', conditions: nineteen }} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Add condition' }));
  expect(screen.getByRole('button', { name: 'Add condition' })).toBeDisabled();
  expect(screen.getByText('A filter can have up to 20 conditions')).toBeInTheDocument();
  expect(latest.conditions).toHaveLength(20);
});

test('while a save is out every control keeps focus and takes no change', async () => {
  renderApp(<Holder held start={{ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_status', 'is', 'Open')] }} />);
  const user = userEvent.setup();
  const text = await within(cond(1)).findByLabelText('Text');
  expect(text).toHaveAttribute('readonly');
  await user.type(text, 'x');
  for (const el of [within(cond(1)).getByLabelText('Field'), within(cond(2)).getByLabelText('Choice'), screen.getByLabelText('Records must match'),
    within(cond(1)).getByRole('button', { name: 'Remove condition 1' }), screen.getByRole('button', { name: 'Add condition' })]) {
    expect(el).toHaveAttribute('aria-disabled', 'true');
  }
  await user.click(screen.getByRole('button', { name: 'Remove condition 1' }));
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  expect(latest).toEqual({ match: 'all', conditions: [c('f_title', 'is', 'a'), c('f_status', 'is', 'Open')] });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- FilterBuilder`
Expected: FAIL, cannot find module `./FilterBuilder`.

- [ ] **Step 3: Write `api.ts` and the builder, and its styles**

- [ ] **Step 4: Run every suite and the type checks**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS. No page shows the builder yet, so the browser tests are not run.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the filter builder: conditions by kind, with their values and problems"
```

---

### Task 11: The report page for lists

**Files:**
- Create: `web/src/usePhone.ts`, `web/src/reports/ReportResult.tsx` (`ListResultView`, `rangeText`, `pageText`), `web/src/reports/ReportPage.tsx`, `web/src/reports/ReportPage.test.tsx`
- Modify: `web/src/tables/RecordGrid.tsx` (`usePhone` and `PHONE` move to `web/src/usePhone.ts`, unchanged, and are imported from there), `web/src/App.tsx` (`/reports/:reportId`), `web/src/styles.css` (`.report-table .group-row th`: the group's name in bold with its count; `.total-row`: bold, a top border; `.report-cards dl`: each name and value on a line, wrapping long words; `.report-group`: the group heading, count and totals in a compact block; `.report-paging`: the range and page lines, `Previous` and `Next` at `var(--tap)`)
- Test: `web/src/reports/ReportPage.test.tsx`; `web/src/tables/RecordGrid.test.tsx` unchanged

**Interfaces:**
- Consumes: `fetchReport`, `runReport`, `reportKey`, `reportRunKey` (Task 10); `describeReport`, `problemPlace`, `REPORT_MESSAGES`, `TOTAL_NAMES` (Task 3); `displayText` (`web/src/tables/values.ts`); `NotFound` (`web/src/tables/TablePage.tsx`); `Page` (`web/src/ui.tsx`).
- Produces:

```ts
// web/src/usePhone.ts
export function usePhone(): boolean;     // under 640 px, following rotation (moved, as it is)
// web/src/reports/ReportResult.tsx
export function rangeText(result: ListResult): string;    // '1–100 of 2,340'; '' when no record is on the page
export const pageText: (result: ListResult) => string;    // 'Page 3 of 24'
export function ListResultView({ table, result }: { table: TableDef; result: ListResult });
// web/src/reports/ReportPage.tsx
export function ReportPage();
```

- `ReportPage` reads `?page=` (1 for anything that is not 1 to 9 digits from 1), fetches the report (`reportKey`) and its run (`reportRunKey(id, page)`, keeping the last page on screen while the next loads), and draws: `Back to <table>`, the table's name, the report's name as `h1` (focusable), `describeReport(report, table)`, `Edit report` (shown to everyone who can open the page until stage 5 brings roles; noted), then the result, then for a list with records the `nav` named `Pages` with the range as a status line, `Page n of m`, `Previous` and `Next` (each disabled at its end); a press changes `?page=` and puts focus on the heading.
- A run refused with `invalid` and places (`This report needs changing before it can run.`) is an alert with each place by `problemPlace` and its message, and no `Try again`; any other failure is an alert with the message and `Try again`. Not found is `NotFound` with `what="report"`.
- `ListResultView`: `REPORT_MESSAGES.noRecords` when there are no records. On a desktop a table: an `Open` column (each link named `Open <record name>`, to `/tables/<table>/records/<id>`), then the shown fields; a `tbody` per group with a heading row (`<label>` or `<label> (continued)`, then `1 record` or `<n> records`), the group's records, and when the report has totals a row `Total for <label>` with each field's totals (`Sum 1250.7`, `Average —` for nothing); the report's `Total` row in `tfoot`. On a phone a `section` per group named by its heading, an `h2` with the label, the count, the totals as a list (`Sum 1250.7 of Cost`), then the records as cards, each a link named `Open <record name>` holding a `dl` of the shown fields; the report's `Total` block last. Values go through `displayText`; nothing on the page is an editor.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/reports/ReportPage.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { openPage1, openPage2, openView } from './fixtures';

const base = { 'GET /api/me': { body: owner }, 'GET /api/reports/rp1': { body: openView } };
const rowTexts = (table: HTMLElement) => within(table).getAllByRole('row').map((r) => Array.from(r.querySelectorAll('th, td')).map((c) => c.textContent));

describe('on a desktop', () => {
  test('a list report: its name, table and words, each group with its count, its records and its total, and the report total', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
    expect(screen.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit report' })).toHaveAttribute('href', '/reports/rp1/edit');
    const table = await screen.findByRole('table');
    const rows = rowTexts(table);
    expect(rows.slice(0, 6)).toEqual([
      ['Open', 'Title', 'Due', 'Cost'],
      ['JD 8245R 3 records'],
      ['Open', 'Belt', '2026-11-20', '1250.5'],
      ['Open', 'Filter', '2026-12-02', '0.2'],
      ['Open', 'Seat', '2026-12-03', ''],
      ['Total for JD 8245R', '', '', 'Sum 1250.7']]);
    expect(rows[6]).toEqual(['Kubota M7 101 records']);
    expect(rows.at(-1)).toEqual(['Total', '', '', 'Sum 1351.7']);
    expect(screen.getByRole('link', { name: 'Open Belt' })).toHaveAttribute('href', '/tables/t20/records/11');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    const pages = screen.getByRole('navigation', { name: 'Pages' });
    expect(pages).toHaveTextContent('1–100 of 104');
    expect(pages).toHaveTextContent('Page 1 of 2');
    expect(within(pages).getByRole('button', { name: 'Previous' })).toBeDisabled();
  });

  test('Next shows the next page, whose first group says it continues, and moves focus to the heading', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const user = userEvent.setup();
    await screen.findByRole('table');
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage2 } });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Kubota M7 (continued)')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('101–104 of 104');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    const asked = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/run'));
    expect(asked.at(-1)).toContain('/api/reports/rp1/run?page=2');
  });

});

describe('on a phone', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test('each record is a card that opens it, under its group with its count and totals', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
    renderApp(<App />, '/reports/rp1');
    const jd = await screen.findByRole('region', { name: 'JD 8245R' });
    expect(within(jd).getByRole('heading', { level: 2, name: 'JD 8245R' })).toBeInTheDocument();
    expect(jd).toHaveTextContent('3 records');
    expect(within(jd).getByText('Sum 1250.7 of Cost')).toBeInTheDocument();
    const card = within(jd).getByRole('link', { name: 'Open Belt' });
    expect(card).toHaveAttribute('href', '/tables/t20/records/11');
    expect(Array.from(card.querySelectorAll('dt, dd')).map((e) => e.textContent)).toEqual(['Title', 'Belt', 'Due', '2026-11-20', 'Cost', '1250.5']);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('Sum 1351.7 of Cost')).toBeInTheDocument();
  });
});

test('a report that needs changing says which part, with Edit report; nothing else is offered', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.',
    fields: { 'filter.0': 'Choose a condition that fits this field', 'sort.0': "Records can't be sorted by this field" } } } } });
  renderApp(<App />, '/reports/rp1');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This report needs changing before it can run.');
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent))
    .toEqual(['Condition 1: Choose a condition that fits this field', "Sort 1: Records can't be sorted by this field"]);
  expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Edit report' })).toBeInTheDocument();
});

test('a report that took too long says so, and Try again runs it again', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } } });
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('no records match: the page says so and offers no pages', async () => {
  mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, records: [], groups: [], total: 0, pages: 1, totals: [{ fieldId: 'f_cost', fn: 'sum', value: '0' }] } } });
  renderApp(<App />, '/reports/rp1');
  expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
});

test('a report that does not exist, or is another account\'s, is not found', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  renderApp(<App />, '/reports/rp9');
  expect(await screen.findByText("This report doesn't exist or you don't have access to it.")).toBeInTheDocument();
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- ReportPage`
Expected: FAIL: the app has no route for `/reports/rp1` and sends it to `/`.

- [ ] **Step 3: Move `usePhone`, and write the list view, the page and the route**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, every earlier browser test included: the grid now takes `usePhone` from its own file.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the report page: a list's groups, records and totals, paged, as a table or as cards"
```

---

### Task 12: The report page for summaries

**Files:**
- Modify: `web/src/reports/ReportResult.tsx` (`SummaryResultView`, `ReportResultView`), `web/src/reports/ReportPage.tsx` (draws `ReportResultView`), `web/src/styles.css` (`.summary-table .level-2 th`: indented 24 px)
- Test: `web/src/reports/ReportPage.test.tsx`

**Interfaces:**
- Consumes: `ListResultView` (Task 11); `TOTAL_NAMES`, `REPORT_MESSAGES.truncated` (Task 3).
- Produces:

```ts
export function SummaryResultView({ result, groupNames, valueNames }: { result: SummaryResult; groupNames: string[]; valueNames: string[] });
/** A report's result as its kind draws it; a summary's headings come from the report as run. */
export function ReportResultView({ table, body, result }: { table: TableDef; body: ReportBody; result: ReportResult });
```

- A summary is a table on every screen: the first heading names the groupings (`Farm unit, then Date`), then `Count`, then each value (`Sum of Net weight`); each first-level group a row with its label as a row heading, its count with thousands separated by commas and its values as the text they came in (`—` for none); its second-level groups after it, each row with the class `level-2`, indented; the grand total last, in `tfoot`, as `Total`. `REPORT_MESSAGES.truncated` is a status line above the table when `truncated`; `REPORT_MESSAGES.noRecords` when there are no groups. No paging.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/reports/ReportPage.test.tsx (added, inside describe('on a desktop'); loadsResult and loadsView join the names imported from './fixtures')
test('a summary: each farm unit with its count and values, its days indented under it, and the grand total', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
  renderApp(<App />, '/reports/rp2');
  expect(await screen.findByText('Loads where Date is this month, grouped by Farm unit and Date (by day), showing the count, the sum of Net weight and the average of Net weight')).toBeInTheDocument();
  const table = await screen.findByRole('table');
  expect(rowTexts(table)).toEqual([
    ['Farm unit, then Date', 'Count', 'Sum of Net weight', 'Average of Net weight'],
    ['North 40', '3', '150000.3', '50000.1'],
    ['2026-12-01', '2', '99000.3', '49500.15'],
    ['2026-12-03', '1', '51000', '51000'],
    ['South 80', '1', '30999.5', '30999.5'],
    ['2026-12-02', '1', '30999.5', '30999.5'],
    ['Total', '4', '180999.8', '45249.95']]);
  expect(within(table).getAllByRole('row')[2]).toHaveClass('level-2');
  expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- ReportPage`
Expected: FAIL, a summary's result is drawn as a list with no records.

- [ ] **Step 3: Write the summary view and `ReportResultView`, and draw it on the page**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the report page draws a summary: groups, nested groups and the grand total"
```

---

### Task 13: The report designer

**Files:**
- Create: `web/src/reports/ReportDesigner.tsx`, `web/src/reports/ReportDesigner.test.tsx`
- Modify: `web/src/forms/FormEditor.tsx` (`useBarPadding` exported, unchanged), `web/src/App.tsx` (`/tables/:tableId/reports/new` and `/reports/:reportId/edit`, before `/reports/:reportId`), `web/src/styles.css` (`.report-design .design-part` spacing; the preview's table scrolls in its own box)
- Test: `web/src/reports/ReportDesigner.test.tsx`; `web/src/forms/FormEditor.test.tsx` unchanged

**Interfaces:**
- Consumes: `FilterBuilder`, `filterFields` (Task 10); `ReportResultView` (Task 12); `createReport`, `updateReport`, `fetchReport`, `previewReport`, `refreshReports`, `reportKey` (Task 10); `checkReport`, `REPORT_LIMITS`, `REPORT_MESSAGES`, `TOTAL_FNS`, `TOTAL_NAMES`, `problemPlace` (Task 3); `BUCKETS`, `BUCKET_NAMES` (Task 1); the form designer's machinery as built: `useLeaveGuard(dirty, question)` and its `prompt` and `allowLeave` (`web/src/forms/useLeaveGuard.tsx`), `useBarPadding` and the `design-actions` bar (`web/src/forms/FormEditor.tsx`), `holdProps`, `bringIntoView` (`web/src/tables/SaveAlert.tsx`), `failureMessage`, `mayGoThroughAgain`, `notSaved` (`web/src/tables/saveFailure.ts`), `TextField`, `Page` (`web/src/ui.tsx`), `NotFound`; `fetchTable`, `tableKey`, `fetchAppTables`, `tablesKey` (`web/src/tables/useRecords.ts`).
- Produces:

```ts
export const LEAVE_REPORT: string;          // the texts in Messages
export const REPORT_NAME_NEEDED: string;
export const FIX_PARTS: string;
export const PREVIEW_HINT: string;
export function ReportDesigner();           // /tables/:tableId/reports/new and /reports/:reportId/edit
```

- The page fetches the table (new) or the report with its table (edit), and the app's tables (`tablesKey(appId)`), which give lookups and rollups their kinds; it waits for both as the form designer waits for its table. It holds one `Design` (name, kind, filter, a list's fields shown in order, sorts, grouping and totals, and a summary's groupings and values) so switching `Kind` between `List` and `Summary` keeps everything, the filter included. What it would save is `bodyOf(design)`; `checkReport(body, table, tables, 'save')` marks every part's problem as it appears, under that part, and `Save` stays off with `Give the report a name.` or `Fix the parts marked above.` said beside it (a status line in the sticky bar, as in the form designer).
- A new list starts with every field shown (up to 30) in position order; an existing list with its shown fields first, then the others not shown. `Fields shown` is an `ol` of groups named by each field, each with `Show`, `Move up` and `Move down` (focus follows the moved field, and a status line says `<field> moved to position <n> of <m>`, as in the form designer). `Sort` is an `ol` of `Sort <n>` groups (`Sort by`, `Order`, `Remove`), `Add sort` up to 3. `Grouping` has `Group by` (`None` first), and for a grouping by a date `Group dates by` (day when first chosen), and `Order`. `Totals` has a group `Totals of <field>` for each shown number field, with `Sum`, `Average`, `Smallest` and `Largest`; a total of a field taken off the list is dropped from what is sent. A summary has `Groupings` (`Grouping <n>`, `Add grouping` up to 2) and `Values` (`The count of records is always shown.`, then `Value <n>` with `Value` and `Of`, `Add value` up to 5). Every `Remove` puts focus as the filter builder's does.
- `Preview` (a region named `Preview`): `PREVIEW_HINT` until pressed; a press with a problem in the design shows `FIX_PARTS` and sends nothing; otherwise it sends the body to the preview route and draws the result with `ReportResultView`, or the failure's message with each place; nothing typed changes either way. It is never sent on its own as the design changes.
- `Save`: inputs are held while it is out (`readOnly`, `holdProps`), and a second press sends nothing. Saved: the report lists and views are refreshed (`refreshReports`), the leave guard lets the move through, and the report page opens. Failed: one that may go through again is `Not saved. <message>` with `Try again`; `REPORT_MESSAGES.changed` keeps everything and offers `Save over their changes`, which fetches the report's current version and saves the same design with it; a taken name goes under `Report name`; field messages go under their parts, and any other refusal is the alert. The alert, or the name box, is brought into view and focused. Leaving with changes asks `LEAVE_REPORT`.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/reports/ReportDesigner.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { machine } from '../tables/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { appTables, loadsResult, loadsThisMonth, loadsView, openByMachine, openPage1, openView, workOrders } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/tables/t20': { body: workOrders }, 'GET /api/apps/app1/tables': { body: appTables },
  'GET /api/tables/t21/records': { body: { items: [machine('1', 'JD 8245R')], nextCursor: null } },
  'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: openPage1 },
};
const group = (name: string) => screen.getByRole('group', { name });
const sent = (method: string, path?: string) => fetchMock.mock.calls
  .filter((c) => c[1]?.method === method && (path === undefined || String(c[0]).startsWith(path))).map((c) => JSON.parse(String(c[1]?.body)));
const { id: _id, tableId: _t, version: _v, ...openInput } = openByMachine;

test('the foreman builds Open work orders by machine and saves it; the report page opens', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/reports': { status: 201, body: openByMachine } });
  renderApp(<App />, '/tables/t20/reports/new');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'New report' })).toBeInTheDocument();
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(screen.getByText('Give the report a name.')).toBeInTheDocument();
  await user.type(screen.getByLabelText('Report name'), 'Open work orders by machine');
  expect(screen.getByLabelText('Kind')).toHaveValue('list');
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  const c1 = group('Condition 1');
  await user.selectOptions(within(c1).getByLabelText('Field'), 'Status');
  await user.selectOptions(within(c1).getByLabelText('Condition'), 'is not');
  await user.selectOptions(within(c1).getByLabelText('Choice'), 'Done');
  for (const name of ['Equipment', 'Status', 'Done', 'Photos']) await user.click(within(group(name)).getByLabelText('Show'));
  await user.click(screen.getByRole('button', { name: 'Add sort' }));
  await user.selectOptions(within(group('Sort 1')).getByLabelText('Sort by'), 'Due');
  await user.selectOptions(within(group('Grouping')).getByLabelText('Group by'), 'Equipment');
  await user.click(within(group('Totals of Cost')).getByLabelText('Sum'));
  expect(save).toBeEnabled();
  await user.click(save);
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  expect(sent('POST')[0]).toEqual(openInput);
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
});

test('the farm manager builds a summary: switching the kind keeps the filter; two groupings and two values', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t12': { body: loadsView.table }, 'GET /api/apps/app1/tables': { body: appTables },
    'POST /api/tables/t12/reports': { status: 201, body: loadsThisMonth }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
  renderApp(<App />, '/tables/t12/reports/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), 'Loads this month by farm unit');
  await user.click(screen.getByRole('button', { name: 'Add condition' }));
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Field'), 'Date');
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Date or period'), 'this month');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Summary');
  expect(within(group('Condition 1')).getByLabelText('Date or period')).toHaveValue('thisMonth');
  expect(screen.queryByRole('group', { name: 'Fields shown' })).not.toBeInTheDocument();
  expect(screen.getByText('Fix the parts marked above.')).toBeInTheDocument();
  expect(screen.getByText('Group by one or two fields')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add grouping' }));
  await user.selectOptions(within(group('Grouping 1')).getByLabelText('Group by'), 'Farm unit');
  await user.click(screen.getByRole('button', { name: 'Add grouping' }));
  expect(screen.getByRole('button', { name: 'Add grouping' })).toBeDisabled();
  await user.selectOptions(within(group('Grouping 2')).getByLabelText('Group by'), 'Date');
  expect(within(group('Grouping 2')).getByLabelText('Group dates by')).toHaveValue('day');
  expect(screen.getByText('The count of records is always shown.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Add value' }));
  await user.selectOptions(within(group('Value 1')).getByLabelText('Of'), 'Net weight');
  await user.click(screen.getByRole('button', { name: 'Add value' }));
  await user.selectOptions(within(group('Value 2')).getByLabelText('Value'), 'Average');
  await user.selectOptions(within(group('Value 2')).getByLabelText('Of'), 'Net weight');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  const { id: _i, tableId: _tt, version: _vv, ...input } = loadsThisMonth;
  expect(sent('POST')[0]).toEqual(input);
});

test('Preview shows the result as the design stands, says when a part needs fixing, and a failed preview loses nothing', async () => {
  mockApi({ ...base, 'POST /api/tables/t20/reports/preview': { body: openPage1 } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Edit Open work orders by machine' })).toBeInTheDocument();
  const preview = screen.getByRole('region', { name: 'Preview' });
  expect(preview).toHaveTextContent('Press Preview to see the report as it stands.');
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(await within(preview).findByRole('table')).toBeInTheDocument();
  const { name: _n, ...body } = openInput;
  expect(sent('POST', '/api/tables/t20/reports/preview')).toEqual([body]);
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Choice'), '');
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(within(preview).getByRole('alert')).toHaveTextContent('Fix the parts marked above');
  expect(sent('POST', '/api/tables/t20/reports/preview')).toHaveLength(1);
  await user.selectOptions(within(group('Condition 1')).getByLabelText('Choice'), 'Waiting');
  mockApi({ ...base, 'POST /api/tables/t20/reports/preview': { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } } });
  await user.click(within(preview).getByRole('button', { name: 'Preview' }));
  expect(await within(preview).findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
  expect(within(group('Condition 1')).getByLabelText('Choice')).toHaveValue('Waiting');
  expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine');
});

test('a second save from the same version is told; everything typed stays, and Save over their changes saves it with the newer version', async () => {
  mockApi({ ...base, 'PATCH /api/reports/rp1': { status: 409, body: { error: { code: 'conflict', message: 'Someone else saved this report while you were changing it.' } } } });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Report name');
  await user.clear(name);
  await user.type(name, 'Overdue work orders');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Someone else saved this report while you were changing it.');
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(name).toHaveValue('Overdue work orders');
  mockApi({ ...base, 'GET /api/reports/rp1': { body: { ...openView, report: { ...openByMachine, version: 5 } } },
    'PATCH /api/reports/rp1': { body: { ...openByMachine, name: 'Overdue work orders', version: 6 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(2));
  expect(sent('PATCH').map((b) => [b.name, b.version])).toEqual([['Overdue work orders', 3], ['Overdue work orders', 5]]);
});

test('a save that fails is kept as typed and can be tried again; a taken name goes under the name box; held while the save is out', async () => {
  const gate = { release: () => {}, answer: { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } as { status: number; body: unknown } };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'PATCH' && path === '/api/reports/rp1') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: gate.answer.status, body: JSON.stringify(gate.answer.body) };
    }
    const hit = (base as Record<string, { body: unknown }>)[`${req.method} ${path}`];
    return hit ? { body: JSON.stringify(hit.body) } : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Report name');
  await user.type(name, ' (shop)');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(name).toHaveAttribute('readonly'));
  await user.type(name, 'x');
  expect(within(group('Condition 1')).getByLabelText('Field')).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('button', { name: 'Remove condition 1' }));
  expect(screen.getByRole('group', { name: 'Condition 1' })).toBeInTheDocument();
  gate.release();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  expect(name).toHaveValue('Open work orders by machine (shop)');
  expect(name).not.toHaveAttribute('readonly');
  gate.answer = { status: 409, body: { error: { code: 'conflict', message: 'A report named "Open work orders by machine (shop)" already exists' } } };
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  await vi.waitFor(() => gate.release());
  await vi.waitFor(() => expect(name).toHaveAccessibleDescription('A report named "Open work orders by machine (shop)" already exists'));
  await vi.waitFor(() => expect(name).toHaveFocus());
});

test('leaving with changes asks first', async () => {
  mockApi(base);
  renderApp(<App />, '/reports/rp1/edit');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Report name'), '!');
  await user.click(screen.getByRole('link', { name: 'Back to Work Orders' }));
  expect(screen.getByRole('alertdialog', { name: 'Leave this page? The changes to this report will be lost.' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('Report name')).toHaveValue('Open work orders by machine!');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- ReportDesigner`
Expected: FAIL: the app has no route for `/tables/t20/reports/new` or `/reports/rp1/edit`.

- [ ] **Step 3: Write the designer and its routes**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the report designer: filter, list or summary parts, preview, and a save that keeps what was typed"
```

---

### Task 14: Reports on the table page and the app page, and a field's delete question

**Files:**
- Create: `web/src/reports/ReportsSection.tsx`, `web/src/reports/ReportsSection.test.tsx`
- Modify: `web/src/tables/TablePage.tsx` (`ReportsSection` after `FormsSection`; renaming or deleting the table refreshes reports), `web/src/apps/AppPage.tsx` (a `Reports` section of cards between `Forms` and `Tables`), `web/src/tables/Dialogs.tsx` (`takenOffReports`; `deleteQuestion(name, files, reports)`, `deleteWithFilesQuestion(name, reports)`; `ConfirmWithFilesDialog` takes `reports`), `web/src/tables/FieldMenu.tsx` (asks for the table's reports once the menu opens; the delete question names the lists the field is taken off; a field change or delete refreshes reports)
- Test: `web/src/reports/ReportsSection.test.tsx`, `web/src/tables/FieldMenu.test.tsx`; `web/src/tables/TablePage.test.tsx`, `web/src/apps/AppPage.test.tsx` and `web/src/tables/FieldMenu.test.tsx`'s existing tests unchanged (an unanswered report list adds nothing to a question)

**Interfaces:**
- Consumes: `fetchReports`, `fetchAppReports`, `deleteReport`, `refreshReports`, `reportsKey`, `appReportsKey` (Task 10); `ConfirmDialog`, `deleteQuestion`, `listNames` (`web/src/tables/saveFailure.ts`); `failureMessage`; the `FormsSection` pattern as built.
- Produces:

```ts
export function ReportsSection({ table }: { table: TableDef });
// web/src/tables/Dialogs.tsx
export function takenOffReports(names: readonly string[]): string;
export const deleteQuestion: (name: string, files?: number, reports?: readonly string[]) => string;
export const deleteWithFilesQuestion: (name: string, reports?: readonly string[]) => string;
```

- `ReportsSection` is `FormsSection`'s pattern: a region named `Reports` with its heading (focusable), `Loading reports...`, a failure with `Try again`, `No reports yet.`, a list of each report's name with `Open` (`/reports/<id>`), `Edit` (`/reports/<id>/edit`) and `Delete` (each named `<action> <report name>`), and `New report` (`/tables/<id>/reports/new`). `Delete` asks with `deleteQuestion(name)`; after the delete (or a `not_found`, which means it is already gone) the lists are refreshed and focus goes to the heading. Until roles exist (stage 5), `Edit`, `Delete` and `New report` show for everyone who can open the table, as for forms (noted).
- The app page shows its reports (`GET /api/apps/:appId/reports`) as cards after its forms and before its tables, each a link named `Open <report name>` described by its table's name; the section is left out while they load, when they fail and when there are none, as the forms are.
- The field delete question: `Delete "<name>"?` (with ` and <n> attached files` for an attachment field), then `takenOffReports(<the lists of the table whose columns hold the field>)`, then ` This can't be undone.`.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/reports/ReportsSection.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { ReportsSection } from './ReportsSection';
import { workOrders } from './fixtures';

const two = [
  { id: 'rp1', tableId: 't20', name: 'Open work orders by machine', kind: 'list', columns: ['f_title'] },
  { id: 'rp3', tableId: 't20', name: 'Overdue work orders', kind: 'list', columns: ['f_title'] },
];

test("a table's reports, each to open, edit or delete, and New report", async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two } });
  renderApp(<ReportsSection table={workOrders} />);
  const section = await screen.findByRole('region', { name: 'Reports' });
  const items = await within(section).findAllByRole('listitem');
  expect(items.map((li) => li.querySelector('.form-name')?.textContent)).toEqual(['Open work orders by machine', 'Overdue work orders']);
  expect(within(section).getByRole('link', { name: 'Open Overdue work orders' })).toHaveAttribute('href', '/reports/rp3');
  expect(within(section).getByRole('link', { name: 'Edit Overdue work orders' })).toHaveAttribute('href', '/reports/rp3/edit');
  expect(within(section).getByRole('link', { name: 'New report' })).toHaveAttribute('href', '/tables/t20/reports/new');
});

test('no reports yet; a list that fails to load can be tried again', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: [] } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No reports yet.')).toBeInTheDocument();
});

test('Delete asks first, deletes, and leaves focus on the section heading', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: two }, 'DELETE /api/reports/rp3': { status: 204 } });
  renderApp(<ReportsSection table={workOrders} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete Overdue work orders' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Overdue work orders"? This can\'t be undone.');
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t20/reports': { body: [two[0]] }, 'DELETE /api/reports/rp3': { status: 204 } });
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Reports' })).toHaveFocus());
  expect(screen.queryByText('Overdue work orders')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method === 'DELETE').map((c) => String(c[0]))).toEqual(['/api/reports/rp3']);
});

test('the app page lists its reports after its forms and before its tables, each opening the report', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
    'GET /api/apps/app1/tables': { body: [workOrders] },
    'GET /api/apps/app1/forms': { body: [{ id: 'fm1', tableId: 't20', name: 'New work order', tableName: 'Work Orders' }] },
    'GET /api/apps/app1/reports': { body: two.map((r) => ({ ...r, tableName: 'Work Orders' })) } });
  renderApp(<App />, '/apps/app1');
  const link = await screen.findByRole('link', { name: 'Open Overdue work orders' });
  expect(link).toHaveAttribute('href', '/reports/rp3');
  expect(link).toHaveAccessibleDescription('Work Orders');
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Forms', 'Reports', 'Tables']);
});
```

```tsx
// web/src/tables/FieldMenu.test.tsx (added)
test('deleting a field that lists show names those reports in the question; files are counted as before', async () => {
  const reports = [
    { id: 'r1', tableId: 't8', name: 'Open jobs', kind: 'list', columns: ['f_jtitle', 'f_photos'] },
    { id: 'r2', tableId: 't8', name: 'Photo check', kind: 'list', columns: ['f_photos'] },
    { id: 'r3', tableId: 't8', name: 'By title', kind: 'summary', columns: [] },
  ];
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/reports': { body: reports }, 'GET /api/tables/t8/files/count': { body: { total: 3, byField: { f_photos: 3 } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={jobs.fields[0]!} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Title' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Title"? It is also taken off the report "Open jobs". This can\'t be undone.'));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
  await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(
    'Delete "Photos" and 3 attached files? It is also taken off the reports "Open jobs" and "Photo check". This can\'t be undone.'));
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- ReportsSection FieldMenu`
Expected: FAIL, cannot find module `./ReportsSection`; the delete question names no report.

- [ ] **Step 3: Write the section, place it and the app's reports, and the question**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: the table page and the app page are under every browser test.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: reports on the table page and the app page, and field deletes that say which lists lose the field"
```

---

### Task 15: End to end, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts` (one test; it uses `addDays`, `signUpAndOpenShop`, `newTable`, `addField`, `press`, `shot`, `expectNoSidewaysScroll` and `isPhone` as they are), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route of Tasks 10 to 14; the page guard as it is (`e2e/guard.ts` and `e2e/guard.spec.ts` are not changed). The run's server keeps its files directory (`filesDir()`), as before.
- Produces:
  - `README.md`:
    - under "What it does", after the attachments paragraph: Each table can have up to 100 saved reports. A list report shows chosen fields of the records that match its filter, sorted by up to three fields, optionally grouped by one field (a date by day, week, month, quarter or year) with each group's count, and with sums, averages, smallest and largest values of its number fields for each group and the whole report, 100 records a page. A summary report groups the records by one or two fields and shows each group's count and up to five sums, averages, smallest or largest values, with a grand total. A filter is all or any of up to 20 conditions; dates can be compared with named periods such as today, this week, this month or the last 30 days, worked out in the account's time zone, with weeks starting on Sunday. Reports are designed on a phone-sized page with a preview, opened from the table page or the app page, shown as a table on a desktop and as cards on a phone, and read through the same rules as every other read; totals are worked out by the database as exact decimals. A field a report filters, sorts, groups or totals by can't be deleted until the report stops using it; a field a list only shows is taken off the list when it is deleted.
    - in "Test": the counts become nine tests in `desktop` and ten in each phone project (seven app tests in every project, an eighth in the two phone projects only, and the two checks of the error guard); after the sentence on the sixth test: The seventh builds the shop foreman's Open work orders by machine (Status is not Done, grouped by Equipment, sorted by Due, Cost totalled), previews and saves it, checks each machine's count and total, turns it into Overdue work orders with `Due is on or before today`, opens it from the app page, opens a work order from it, checks that the Equipment field can't be deleted while the report groups by it, and builds the farm manager's Loads this month by farm unit, nested by day. The sentence on the phone-only test says "An eighth".
    - in "Where things are": `shared/src/filter.ts`, `shared/src/dates.ts` and `shared/src/reports.ts` hold the filter model, named periods and date buckets, and the rules of a report; `server/src/reports/` stores and runs reports, which read through `RecordStore` (`reportPage`, `summarise`); `web/src/reports/` has the report page, the designer and the filter builder.
  - `docs/notes/stage-1-carryover.md`:
    - Section "Stage 4 (reports)" is renamed "Stage 4b (charts, home page, export, print)" and holds: charts (bar, line, pie) drawn from a summary's answer as it is (`SummaryResult`); the app home page that shows chosen reports side by side; export of any report to CSV and `.xlsx`, every record of it (the store's report read pages by offset, so an export reads page after page, or a read without the page limit is added), with attachments exported as file names and a guard against spreadsheet formula injection (a value starting with `=`, `+`, `-` or `@`); print.
    - The first item of the old section (every formula of a table worked out for every record before the sort) is rewritten under "Before real users": Reports work out only the formulas, lookups and rollups their filter, sorts, grouping and totals need for every record that matches, and the rest for the page's records only (measured at 50,000 work orders: 262 to 391 ms for a page, 357 to 402 ms for the deepest page, 147 to 159 ms for a summary by machine and month). The grid's own list (cursor pages) still works out every formula of a table for every record of a sorted read; moving it onto the same two statements is left, since its formula guard counts the copies one statement carries and its tests pin that.
    - New heading "Reports, later": nested filter groups; a filter value asked for when the report is run; filtering by "me" (needs a person field, stage 5); personal reports; a quick filter on the table page's grid; cross-tab summaries (a second grouping across the top); counting distinct values; median; indexes for commonly filtered fields; saved column widths; reordering reports from the table page (the route exists: `PUT /api/tables/:tableId/reports/order`); a filter on a link field by its record's name (today a link condition names one record); a total of a date field (earliest, latest). A choice removed from its field still finds the records that hold its text, and saving the report asks for it to be changed. A list page past the last answers the last page. The designer offers `Save over their changes` after someone else saved the report; there is no side-by-side view of their version.
    - Under "Stage 5 (permission rules)" add: `Edit report`, `New report`, `Edit` and `Delete` show for everyone who can open the table, and the routes need `design` as forms do (until roles exist everyone who can open an app can design it); personal reports; a report's description and its delete question name fields whatever the caller's hidden fields; the delete question of a field names the lists it is taken off from the table's report list, whatever the caller may see.
    - Under "Stage 8 (account settings)" add: a week-start setting (weeks start on Sunday).
    - Under "Known limits" add: a report link condition names one record by id; the designer shows `That record no longer exists` when it was deleted, and the report then matches no record until it is changed. A summary returns at most 1,000 groups of its two levels together. The group of a date outside years 1 to 9999 (only import could store one) is (empty).

- [ ] **Step 1: Write the failing test**

```ts
// e2e/smoke.spec.ts (added)
test('reports: open work orders by machine, overdue work orders, and loads this month by farm unit', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);
  const localDay = () => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const today = await localDay();

  // Equipment with two machines; Work Orders with Title, Equipment, Status, Due, Cost and Done.
  await newTable(page, info, 'Equipment');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  for (const name of ['JD 8245R', 'Kubota M7']) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text', required: true });
  await addField(page, info, { name: 'Equipment', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
  await addField(page, info, { name: 'Status', kind: 'Choice list', choices: ['Open', 'Waiting', 'Done'] });
  await addField(page, info, { name: 'Due', kind: 'Date' });
  await addField(page, info, { name: 'Cost', kind: 'Number' });
  await addField(page, info, { name: 'Done', kind: 'Checkbox' });
  const orders: [string, string, string, number, string][] = [
    ['Hydraulic leak', 'JD 8245R', 'Open', -3, '1250.50'], ['Replace filter', 'JD 8245R', 'Waiting', 5, '300'],
    ['Seat cushion', 'Kubota M7', 'Open', -1, '0.1'], ['Tyres', 'Kubota M7', 'Done', -10, '400'],
  ];
  for (const [title, machine, status, due, cost] of orders) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByLabel('Search for Equipment').fill(machine.slice(0, 4));
    await page.locator('.link-results').getByRole('button', { name: machine }).click();
    await page.getByLabel('Status', { exact: true }).selectOption(status);
    await page.getByLabel('Due', { exact: true }).fill(addDays(today, due));
    await page.getByLabel('Cost', { exact: true }).fill(cost);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }

  // The foreman designs Open work orders by machine.
  await page.getByRole('region', { name: 'Reports' }).getByRole('link', { name: 'New report' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New report' })).toBeVisible();
  await page.getByLabel('Report name').fill('Open work orders by machine');
  await press(info, page.getByRole('button', { name: 'Add condition' }));
  const c1 = page.getByRole('group', { name: 'Condition 1' });
  await c1.getByLabel('Field').selectOption({ label: 'Status' });
  await c1.getByLabel('Condition').selectOption({ label: 'is not' });
  await c1.getByLabel('Choice').selectOption('Done');
  const shown = (name: string) => page.getByRole('group', { name: 'Fields shown' }).getByRole('group', { name, exact: true });
  for (const name of ['Equipment', 'Status', 'Done']) await shown(name).getByLabel('Show').uncheck();
  await press(info, page.getByRole('button', { name: 'Add sort' }));
  await page.getByRole('group', { name: 'Sort 1' }).getByLabel('Sort by').selectOption({ label: 'Due' });
  await page.getByRole('group', { name: 'Grouping', exact: true }).getByLabel('Group by').selectOption({ label: 'Equipment' });
  await page.getByRole('group', { name: 'Totals of Cost' }).getByLabel('Sum').check();
  if (isPhone(info)) {
    for (const control of await page.locator('.report-design').getByRole('button').all()) {
      if (await control.isVisible()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    }
    for (const control of await page.locator('.report-design select').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  const preview = page.getByRole('region', { name: 'Preview' });
  await press(info, preview.getByRole('button', { name: 'Preview' }));
  await expect(preview).toContainText('Seat cushion');
  await expect(preview).not.toContainText('Tyres');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'report-designer');
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));

  // The report page: each machine's group with its count and total, and the report's total.
  await expect(page.getByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeVisible();
  await expect(page.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeVisible();
  if (isPhone(info)) {
    const jd = page.getByRole('region', { name: 'JD 8245R' });
    await expect(jd).toContainText('2 records');
    await expect(jd).toContainText('Sum 1550.5 of Cost');
    await expect(page.getByRole('region', { name: 'Kubota M7' })).toContainText('Sum 0.1 of Cost');
  } else {
    await expect(page.getByRole('row', { name: /JD 8245R 2 records/ })).toBeVisible();
    await expect(page.getByRole('row', { name: 'Total for JD 8245R Sum 1550.5' })).toBeVisible();
    await expect(page.getByRole('row', { name: 'Total Sum 1550.6' })).toBeVisible();
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'report-list');

  // A second condition, Due is on or before today, makes it Overdue work orders.
  await page.getByRole('link', { name: 'Edit report' }).click();
  await page.getByLabel('Report name').fill('Overdue work orders');
  await press(info, page.getByRole('button', { name: 'Add condition' }));
  const c2 = page.getByRole('group', { name: 'Condition 2' });
  await c2.getByLabel('Field').selectOption({ label: 'Due' });
  await c2.getByLabel('Condition').selectOption({ label: 'is on or before' });
  await expect(c2.getByLabel('Date or period')).toHaveValue('today');
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Overdue work orders' })).toBeVisible();
  await expect(page.getByText('Replace filter')).toHaveCount(0);

  // On the app page the report opens from its card, and a record opens from the report.
  await page.getByRole('link', { name: 'Back to Work Orders' }).click();
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await press(info, page.getByRole('link', { name: 'Open Overdue work orders' }));
  await expect(page.getByRole('heading', { level: 1, name: 'Overdue work orders' })).toBeVisible();
  await press(info, page.getByRole('link', { name: 'Open Seat cushion' }));
  await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Seat cushion');

  // A field the report groups by can't be deleted, and the refusal names the report.
  await page.goBack();
  await page.getByRole('link', { name: 'Back to Work Orders' }).click();
  await page.getByRole('button', { name: 'Field options for Equipment' }).click();
  await page.getByRole('dialog', { name: 'Field options for Equipment' }).getByRole('button', { name: 'Delete field' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Reports depend on this field: Overdue work orders');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();

  // The farm manager's Loads this month by farm unit, with the days under each unit.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Farm Units');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  for (const name of ['North 40', 'South 80']) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
  await addField(page, info, { name: 'Date', kind: 'Date' });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Tare', kind: 'Number' });
  await addField(page, info, { name: 'Net', kind: 'Formula', formula: '[Gross] - [Tare]', result: 'number' });
  for (const [ticket, unit, gross, tare] of [['T-1', 'North 40', '80000.1', '30000'], ['T-2', 'North 40', '79000.2', '30000'], ['T-3', 'South 80', '60000', '29000.5']]) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Ticket', { exact: true }).fill(ticket!);
    await page.getByLabel('Search for Farm unit').fill(unit!.slice(0, 5));
    await page.locator('.link-results').getByRole('button', { name: unit! }).click();
    await page.getByLabel('Date', { exact: true }).fill(today);
    await page.getByLabel('Gross', { exact: true }).fill(gross!);
    await page.getByLabel('Tare', { exact: true }).fill(tare!);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }
  await page.getByRole('region', { name: 'Reports' }).getByRole('link', { name: 'New report' }).click();
  await page.getByLabel('Report name').fill('Loads this month by farm unit');
  await page.getByLabel('Kind').selectOption({ label: 'Summary' });
  await press(info, page.getByRole('button', { name: 'Add condition' }));
  await page.getByRole('group', { name: 'Condition 1' }).getByLabel('Field').selectOption({ label: 'Date' });
  await page.getByRole('group', { name: 'Condition 1' }).getByLabel('Date or period').selectOption({ label: 'this month' });
  await press(info, page.getByRole('button', { name: 'Add grouping' }));
  await page.getByRole('group', { name: 'Grouping 1' }).getByLabel('Group by').selectOption({ label: 'Farm unit' });
  await press(info, page.getByRole('button', { name: 'Add grouping' }));
  await page.getByRole('group', { name: 'Grouping 2' }).getByLabel('Group by').selectOption({ label: 'Date' });
  for (const [n, fn] of [[1, 'Sum'], [2, 'Average']] as const) {
    await press(info, page.getByRole('button', { name: 'Add value' }));
    await page.getByRole('group', { name: `Value ${n}` }).getByLabel('Value').selectOption({ label: fn });
    await page.getByRole('group', { name: `Value ${n}` }).getByLabel('Of').selectOption({ label: 'Net' });
  }
  await expectNoSidewaysScroll(page, info);
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page.getByRole('heading', { level: 1, name: 'Loads this month by farm unit' })).toBeVisible();
  const rows = page.getByRole('table').getByRole('row');
  await expect(rows).toHaveText([
    /Farm unit, then Date\s*Count\s*Sum of Net\s*Average of Net/,
    /North 40\s*2\s*99000.3\s*49500.15/, new RegExp(`${today}\\s*2\\s*99000.3\\s*49500.15`),
    /South 80\s*1\s*30999.5\s*30999.5/, new RegExp(`${today}\\s*1\\s*30999.5\\s*30999.5`),
    /Total\s*3\s*129999.8\s*43333.2667/]);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'report-summary');
});
```

- [ ] **Step 2: Run it**

Run: `npm run e2e`
Expected: the new test passes in `desktop`, `phone` and `phone-webkit` once Tasks 10 to 14 are in, with every earlier test; if it shows a gap, Step 3 closes it in the page that has it. `e2e/guard.ts` and `e2e/guard.spec.ts` are unchanged.

- [ ] **Step 3: Close any gap the test shows, and update the README and the carry-over notes as above**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; every browser test in all three projects (nine in `desktop`, ten in each phone project), with the screenshots `report-designer`, `report-list` and `report-summary` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: reports end to end, with README and carry-over notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a desktop and on a 360 px phone, in Chromium and WebKit, the shop foreman builds Open work orders by machine, previews and saves it, sees each machine's group with its count and Cost total and the report's total, turns it into Overdue work orders with `Due is on or before today`, opens it from the app page and opens a work order from it; the farm manager builds Loads this month by farm unit with the days nested under each unit and a grand total.
- Every report read goes through `RecordStore` under the `view` decision, works out only the calculated fields its choice of records needs for every matching record, and reads the page's records with every field for those records only; a list page is two statements on the record table (three with files) and a summary one.
- Filter values, periods, record ids, choices, offsets and limits are all bound; names come from `server/src/tenant/names.ts`; totals and averages are exact decimals from the database, carried as text.
- A report on another account's table, or reached by a guessed id, is the same 404 on every route; a filter can name only its own table's fields.
- A report whose field changed kind, or whose field went out of reach, answers `This report needs changing before it can run.` with each part to fix; a report too heavy for the time limit answers `This report took too long to run. Narrow its filter and try again.`; neither is ever a 500.
- A field a report depends on can't be deleted and the refusal names the reports; a field a list only shows leaves the list with it; deleting a table deletes its reports.
- Nothing typed in the designer is lost by a failed save, a version conflict, a session that ends or a failed preview.

## Decisions made while planning

- Where the brief's wording and the code differ, the code's names are used. The brief's "RecordStore gains a filter, up to three sort levels, an offset page, and a summarise read" is two methods, `reportPage` and `summarise`, beside `list`, which keeps its options and its cursor; `storeError` gains a fourth argument for what a cut-off statement answers. The brief names `FormFrame`, `useSaveFailure` and `SaveAlert` as the form designer's machinery; as built, the form designer uses `useLeaveGuard`, `holdProps`, `useBarPadding` with the sticky `design-actions` bar, `bringIntoView`, and `failureMessage`, `mayGoThroughAgain` and `notSaved` with its own sorting of a failure, while `FormFrame`, `useSaveFailure` and `SaveAlert` frame and sort the saves of a record (with a record's Reload). The report designer reuses what the form designer uses, and exports `useBarPadding` for it. The brief says the phone draws a report's records "as a card as the grid draws records there"; as built, the grid on a phone is a table with a pinned record link and a tappable row, so the report draws real cards (one link per record holding a list of names and values), which is the behaviour the brief asks for.
- The carry-over item on formulas being worked out for every record is fixed for reports, as the brief's wording (filter, sort level, grouping, total) describes: a report's first statement uses a read plan with `only`, and its second reads the page's records by id. The grid's `list` is left as it is: its formula guard counts every copy one statement carries (the sort key's copy included), and `formula-safety.test.ts` pins those counts, so splitting its statement is a change of its own. The note is rewritten for the grid under "Before real users".
- A plan with `only` is built after the full plan of the same reader, and a field the report needs that the full plan does not read refuses the run (`needsFixing`), so the two plans can never disagree about which formulas are readable: the guard's budget spends in a fixed order, and a smaller plan spends less of it.
- A link group is grouped by the record id and ordered by the record's name, which is the grid's own label expression worked out for each matching record (an index lookup each; at 50,000 work orders the grouped page took 262 to 391 ms). Two records with the same name stay two groups.
- Periods are worked out in the server (`dateRange` over `todayIn(accountTimeZone, now())`) and bound as dates; buckets are worked out by Postgres (`bucketSql`), so a grouping runs on the database's own dates. Both sides are proven against each other: `todayIn` equals Postgres's `at time zone` for eleven zones (far from the server, half-hour and 45-minute offsets, daylight-saving changes, midnight, the end of a year), and `bucketSql` equals `bucketStart` for every day of four years and the calendar's edges. The store takes `now` so tests stand on a fixed day; Postgres's own `now()` is used only by formulas' `today()`, as before.
- `the last N days` are the N days that end today and `the next N days` the N days that start today, so `the last 1 days` is today. With a period, `is` is inside it, `is before` before its first day, `is after` after its last day, `is on or before` up to its last day and `is on or after` from its first day.
- Every negated operator (`is not`, `does not contain`, `≠`, `is not empty`, `is not checked`) matches exactly the records its opposite leaves out, records with no value included, so `Status is not Done` lists work orders with no status. Comparisons that need a value (`>`, `is before`, `contains`) never match an empty one.
- A choice removed from its field: the brief says it "simply matches nothing" and also lists "a choice list can lose a choice" among the changes after which a condition no longer fits. As built, removing a choice does not clear the records that hold it (`updateField` changes only the field's options). So a save refuses a choice that is not on the field (`That choice is no longer one of this field's choices`, and the designer shows it as `<choice> (no longer a choice)`), and a run compares the stored text, matching exactly the records that still hold it, which is none once they have been changed. Refusing the run would stop a report over a rename of one choice; hiding the records that still hold the old text would give a wrong answer.
- A link condition whose record was deleted is refused on save (`That record no longer exists`, as a form's link default is), matches no record when run, and shows the same words under the record picker in the designer. Its record is stored by id only; reads fill the name.
- Operators are stored as short ids (`isNot`, `onOrBefore`, `anyOf`) and shown by `OP_NAMES`, so `≠` and `≥` never travel as stored keys. A number value is decimal text exactly as a number field holds it (`NUMBER_TEXT`); the designer trims it as typed.
- Limits the brief left open: 30 shown fields a list, 20 totals a list (each field and function once), 100 records a page, 1,000 groups of both summary levels together; a sum of nothing is `0` and an average, smallest or largest of nothing is blank (drawn `—`). An average is rounded to 4 places by Postgres (`round(avg(x), 4)`), and every total is `trim_scale`d text.
- A list's totals are window aggregates in the same statement that chooses the page (`over ()` for the report, `over (partition by q._g)` for each group), and `row_number() over (partition by q._g …)` says when a group continues from an earlier page; so a page is two statements whatever its groups. A summary is one statement with `group by rollup`, the grand total first and at most 1,001 group rows after it.
- A page past the last answers the last page (one more `count(*)` finds it), so a link to page 9 of a report that shrank still shows records; page 0 or anything that is not a whole number is refused with `Choose a page number from 1`.
- The lock order gains `core.reports` rows after the field row: a report write takes its table's row and then its own, and a field delete takes the table's row, the field's row and then the table's report rows in id order. Reports name only their own table's fields, so no other table's reports are touched. Deleting a field a list only shows raises that report's version, so a designer open on the old definition is told someone else saved it rather than saving the deleted field back.
- A field delete is refused first for fields that depend on it (the existing message), then for reports (`Reports depend on this field: …`, the reports in the table's order), following `dependents.ts`'s wording.
- `ReportSummary` carries a list's `columns` so the field menu can name, in its delete question, the lists a field will be taken off without another route. The menu asks for the table's reports when it opens; until they arrive the question names none.
- `ReportView` is `{ report, table, timeZone }` as `FormView` is; the kinds of lookups and rollups come from the app's tables (`GET /api/apps/:appId/tables`, already cached from the app page), which the designer reads on both of its pages.
- A preview is checked exactly as a save is but for the name, which it neither stores nor needs; a preview with a problem in the design sends nothing and says `Fix the parts marked above`.
- A version conflict keeps everything typed and offers `Save over their changes`, which fetches the report's current version and sends the same design with it; there is no side-by-side view of the other person's version (noted).
- The app page lists Forms, then Reports, then Tables. At 360 px each card is about 56 px; the people who fill in forms (drivers, mechanics) open the app most often and do it with one hand, so forms stay at the top, and a manager's reports come next, above the tables a designer uses.
- `Edit report`, `New report`, `Edit` and `Delete` show for everyone who can open the table, and the routes check `design`, as forms do; until stage 5 everyone who can open an app may design it. Reordering reports has a route (`PUT /api/tables/:tableId/reports/order`) and no control yet (noted).
- `checkReport` checks everything but the name; the name is checked by `checkName(…, 'Report')` on the server, as every other name is, and the designer only says when it is blank (`Give the report a name`).
- 15 tasks. Task 4 also writes `totalSql`, which its page tests need for the report's totals; grouping (`groupSql`, `bucketSql`) is Task 5. The report page comes before the designer because the designer's preview draws results with the page's components.
- The test code of Tasks 1 to 14 has been run as written against a build of this plan, together with every existing shared, server and web test (the only existing expectation that changed is `migrate.test.ts`'s list of tables). The browser test of Task 15 has not been run, and the styles named in Tasks 10 to 13 were not written for that build, so Task 15's 48 px and no-sideways-scroll checks are the first check of them.

## As built

Where the build departs from the task texts above. The code is the reference; these are the points a reader of the tasks would otherwise get wrong.

- Values worked out once per record. The statement that chooses a report's records, and the summary statement, have an inner level (`ValueLevel` in `server/src/records/reportSql.ts`) that selects each value the filter, the sorts, the grouping and the totals need once, as `q._v<n>`, behind `offset 0` so the planner cannot fold it back in. Everything above refers to those aliases. `filterSql(filter, refs, p, env)` takes a map from field id to alias, not the plan's expressions; aliases are by position, so one field can be a condition, a sort, two groupings and a total. A plan built with `only` names the link fields whose record names it needs in `ReadEnv.labels`; a link not in `labels` has `value()` (its id) and no `sort()`.
- `bucketSql`'s week rule clamps at the calendar's first day: a date in the first days of year 1 belongs to the week starting 0001-01-01, since the Sunday before it cannot be written. `bucketStart` does the same, and `report-dates.test.ts` proves the two agree there.
- Text conditions. A condition's text is trimmed when it is saved. `is`, `is not` and `starts with` read the record's text without white space around it (`is`) or before it (`starts with`), using the same `SPACE` class as text groups and `is empty`, so `is Corn` finds exactly the records of the group `Corn`. `is` ignores case, and since stage 4b a text group does too: its key is the lower-case text, and it is named by the spelling most of its records use. A text value with an unpaired surrogate is refused with `The text contains a character that can't be used` (`FILTER_MESSAGES.textChar`), the rule text values already had.
- A link condition whose record was deleted still runs: `is` matches nothing and `is not` matches every record, and the report's words name `a record that no longer exists`. Saving the report again is refused until the condition is changed.
- `ReportSummary` carries `uses` (the fields a report filters, sorts, groups or totals by, from `reportFieldUses`) beside a list's `columns`; the field delete question takes a list off only when its `columns` hold the field and its `uses` do not.
- A summary's first column is the grouping and `Count` comes second.
- A shown field the table no longer has answers `A field shown is no longer in this table.` (`REPORT_MESSAGES.columnGone`); `Choose the fields to show` is kept for a list that shows nothing.
- Report writes use `plainly` with their own words and log source (`reports`), and the forms keep theirs. The records a save's link conditions name are looked up before the transaction, so the check under the table's lock needs no second connection. Reorder locks the table's row, then its report rows in id order, then checks and writes. Every statement of the service runs under the error mapping; a cut-off (`57014`) answers `busy`, including inside a field delete's `reportsWithoutField`.
- The 50,000-record test has no wall-clock assertion: it runs with a 15 s statement limit and asserts every read answers. Its times are in the notes.
- `NotFound` (`web/src/tables/TablePage.tsx`) takes `what`, `backTo` and `backLabel`; a report that is not found leads back to the list of apps. Result tables sit in their own box (`report-scroll`) that scrolls sideways, so the page never does.
- The designer: `Fields shown` is a fieldset; every control is at least `var(--tap)` tall, with one rule on the designer's root; `Save` is held (`aria-disabled`) while a save is out; the preview has its own status line, draws a result with the design that was run, and says when the design has changed since. After a save answered with a part message or a version conflict the designer reads its table (and the report, when changing one) and the app's tables again, so a field deleted elsewhere is drawn as `A field no longer in this table`. `Save over their changes` reads the report and its table again and checks the design against that table before sending; a design that no longer fits is marked as a refused save is, and nothing is sent.
- The report page: a run that fails says so whether or not an earlier result is held, and a held result stays drawn beneath with words that say it may be out of date. Arriving from the designer's `Save` (navigation state `SAVED_ARRIVAL`) puts focus on the report's heading once the report has run. The marker is used once: the page then replaces its history entry with the same address and no state, so Back to the page, or loading it again, is an ordinary arrival that keeps the place and takes no focus.
- The form pages (`FormEdit`, `FormEntry`, the record page, the form designer) hold their `Save`, `Try again` and reload buttons with `holdProps` while the request is out, and use `disabled` only for reasons that are not a request (uploads running, a record locked after a conflict, a design that needs fixing). On the pages that use `SaveAlert`, a save takes the alert away when it starts and focus lands on the page's status line or heading; the form designer keeps its alert, buttons held, until the answer replaces it. `FormsSection`'s `Try again` is held as `ReportsSection`'s is.
- `formulaScope` is a private function of `server/src/records/readPlan.ts`; only `formulaOutput` lives in `formulaSql.ts`.

