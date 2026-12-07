# Shortline Stage 4b (Reports: charts, the app home page, export and print) Implementation Plan

**Goal:** Reports are finished. The farm manager shows his summary **Loads this month by farm unit** (count, sum of Net, average of Net) as a bar chart of the sum of Net by farm unit, **Loads by month** (Date by month, sum of Net) as a line chart and **Open work orders by status** as a pie of the count. The app page becomes the app's home page: those three charts and the foreman's list **Overdue work orders** (its first records, its record count and its totals) sit side by side on a desktop and one under another on a phone, and each opens its report. The manager exports the list **Loads this month** to `.xlsx` and to CSV: every matching record, numbers as numbers, dates as dates, the ticket photo field as its file names, and a Notes value of `=HYPERLINK(...)` as plain text in both files. He prints the summary with its chart, and the foreman prints the overdue list, every record of it. Before any of that, a text group stops keeping case, so `Corn` and `corn` are one group and one bar.

**Architecture:** A chart is a way of showing a summary: `SummaryParts` gains an optional `chart` (`type` and which value it draws), judged by `checkReport` and stored in the same definition; nothing new is asked of the database. The browser works a `ChartModel` out of the `SummaryResult` as it arrived (`web/src/reports/chartModel.ts`: which groups and series, `Other`, the limits, the description in words, a scale of round ticks) and draws it as SVG with components of our own (`web/src/reports/Charts.tsx`); the summary's table stays beneath as the exact form of the same numbers. An app's home list is its own small table, `core.app_home_reports`, with a version on `core.apps`; a deleted report or table leaves the list through the foreign key in the deleting transaction. The home page draws one tile for each chosen report, each read with the existing report and run routes (a list with `?size=5`). An export is made whole before any byte is sent: `RecordStore.reportRecords` chooses a list's record ids once, in the report's order, inside one read-only `repeatable read` transaction, and reads the records by id 500 at a time with numbers as decimal text; the lines are written to a file in a folder of its own by a CSV writer or by an `.xlsx` writer over a streaming zip writer made with `node:zlib`; the route then sends the file with its length and removes it. Printing a summary is the report page under a print stylesheet; printing a list is a print view that reads the report's pages one after another (up to 2,000 records) and then opens the print dialog once.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. One new development dependency, in the server workspace only: `fflate`, the zip reader the tests read an `.xlsx` back with. No charting, spreadsheet or zip library is added to anything that ships.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 4b scope against the spec:** the rest of the spec's "Reports" section ("Chart: bar, line or pie from a summary. Each app has a home page that shows chosen reports side by side. Any report exports to a spreadsheet file or prints.") and the items of `docs/notes/stage-1-carryover.md`, section "Stage 4b (charts, home page, export, print)", the text-group defect first. An export right, hidden fields and record rules in exports beyond what `RecordStore` already applies, and who may choose the home page's reports are stage 5 and are written into the notes in Task 14.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. The lockfile changes once, in Task 11, for `fflate` as a `devDependency` of `server`; no other dependency is added to any workspace.
- One read path. Every read a report, a tile, an export or a print makes of a record table goes through `RecordStore` (`server/src/records/store.ts`): its `decide` (the `view` decision, with its hidden fields and its record filter), its read plan (`buildReadPlan`) and its `fillFiles`. Nothing in `server/src/reports/`, `server/src/apps/` or `server/src/export/` builds SQL over a record table. So stage 5's hidden fields and record rules reach charts, tiles, exports and prints with no change to them.
- SQL names come only from `server/src/tenant/names.ts` (`qualified`, `columnName`, `quoteIdent`); every value a person typed, every record id, report id, page size and limit is a bound parameter. Aggregate names (`mode()`, `first_value`, `count`) are literals in `server/src/records/store.ts` and `reportSql.ts`, never from a stored report.
- Tenancy. Every new statement on `core.reports`, `core.apps` and `core.app_home_reports` is confined to the caller's app (`where app_id = $n`, or `join core.tables t … where t.app_id = $n`). An id in a path or body that belongs to another app or account, a malformed id and an id that names nothing answer alike: `not_found` with the same body (`notFound()`) for a path, and the same field message for a report id in a home list.
- Errors. Every database error a request can cause is answered in the `ApiError` shape (`busy`, `not_found`, `invalid`, `conflict`), is logged through the store's log with its Postgres code and message only, and never surfaces raw. Every new statement runs under `storeError` (report reads through `reportGuarded`, which answers a cut-off statement `57014` with `This report took too long to run. Narrow its filter and try again.`), under `plainly` (`server/src/forms/service.ts`) or under `designTransaction` (`server/src/schema/service.ts`). A report whose definition no longer fits its table answers `invalid` with `This report needs changing before it can run.` and each problem under its place, for a run, a tile, an export and a print alike, never a 500 and never a wrong answer. An export answers its failure as JSON before any byte of a file is sent; a file that is sent is whole.
- Lock order for design changes: app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row, then `core.reports` rows in id order, then `core.app_home_reports` rows. A save of the home list takes the app's row (`for no key update`), then the chosen reports' rows in id order (`for key share`), then writes the home rows; a report delete, a table delete and an app delete reach home rows last, through the foreign key. No call takes a home row and then a report, table or app row. The comment at the top of `server/src/schema/service.ts` says so.
- Every rule is stated once and called: the limits (`REPORT_LIMITS`), what a chart may be (`checkReport`), what a chart draws (`chartModel`), a scale's ticks (`scaleFor`), a cell of an export (`cellOf`, `numberCell`), the formula guard (`guarded` in `server/src/export/csv.ts`), a file's name (`exportFileName`), when a page was printed (`printedText`). Messages both sides show are constants in `shared`; the Messages table below says where each lives.
- "Today" is never read from the clock inside a rule. `RecordStore` takes `now` in its options; `exportReport` takes `now` in its options (the real clock when not given) and works the file name's day out with `todayIn(timeZone, now())` in the account's time zone. Tests pass a fixed `now`.
- Numbers are summed and compared in the database as `numeric` and travel as decimal text. Nothing a person can read off a chart as a value is a number the browser worked out: a value label, a legend value and the description are the text that arrived (a count with its thousands grouped, as the table shows it); a tick is built from whole digits; `Other` has no number. The only arithmetic the browser does on a value is for the drawing's geometry. An export writes a number as the decimal text the database gave, never through a JavaScript number.
- Nothing a person chose is lost by a failed save, a version conflict or a session that ends: in the designer's Chart part and on the page that chooses the home reports the choice stays on the page, the controls are held (`holdProps`) while a save is out, and leaving with changes asks first (`useLeaveGuard`).
- One responsive web app. Every screen works at 360 px wide and the page never scrolls sideways; a chart is never wider than the box it is in. Every control is at least `var(--tap)` (48 px) tall. Every input has a visible label and a name unique within its line. Focus is never left on the page body by a control that removes or holds itself: a button held while its request is out uses `aria-disabled` (through `holdProps`, or the attribute with a guarded handler), never `disabled`, and a `Try again` that worked puts focus on a named landing place. A message a person must hear is in a live region that exists before the message, and words repeated are a new piece of text so they are announced again.
- A chart is one image to a screen reader: an `svg` with `role="img"`, a name (`<report name>, bar chart`) and a description in words; nothing inside it takes focus. The summary's table is its text alternative and is always on the report page beneath it. A chart never relies on colour alone: series are named in a legend, lines differ by marker shape, bars and slices carry their values where there is room.
- Interface copy says report, list, summary, chart, field, record, condition, group and total. It never says column, row, query, SQL, aggregate or series.
- Tests are real code that can fail. They do not depend on the machine's speed or on the database's text ordering (where an order of spellings matters the test asks the database for it): a request in a web test is held and released by the test (a gated mock), never by a pause. A test that replaces a global or a method (`pool.query`, `window.matchMedia`, `window.print`, `URL.createObjectURL`, `HTMLAnchorElement.prototype.click`) puts it back in `finally` or `afterEach`. A test that checks focus moved by an effect waits for it (`await vi.waitFor(() => expect(x).toHaveFocus())`). In a browser test every `getByLabel` and every role name that could match more than one thing is exact, and a test that could run past 20 s on WebKit has its timeout set with a comment that says why.
- Components are written as the code base writes them: a function with typed props and no declared return type.
- Server tests close their harnesses with `trackHarnesses()`; web tests render through `renderApp` and `mockApi` from `web/src/test-utils.tsx`; the browser tests use the helpers in `e2e/smoke.spec.ts`, and `e2e/guard.ts` is not changed.
- A task lists every existing test file whose expectations it changes. After every task, `npm test && npm run typecheck -ws --if-present` passes; a task that changes what a browser shows runs `npm run e2e` as well and reports the counts per project. The suites need the database the README's "Test" section starts (`npm run db`), or a Postgres 16 already at the default URL.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after. Nothing in the repository says or hints how the code was produced.

## Review Focus

1. **Two spellings of one crop used equally often, and a filter that changes which spelling most records use.** A text group is named by its most used spelling, the first in the database's own order among equals, worked out from the records the filter keeps, and `is`, with any spelling, finds exactly the group's records, in a list and at both levels of a summary (Task 1, `text groups ignore capitals …`, whose last assertions run the same report with a filter that leaves `Wheat` one record and `CORN` and `corn` one each).
2. **A chart of a sum with seventeen digits, of values below zero, of a group with no value, and of names longer than a phone is wide.** No drawing ever holds `NaN`, `Infinity` or `undefined`; ticks are plain grouped digits however large; a value with no room is left out, never cut or rounded; a line leaves a gap; a negative pie and an all-zero pie say why they are not drawn (Task 3, `ticks are 1, 2 or 5 times a power of ten apart …` and `a pie: … draw nothing and say why`; Task 4, `a value of seventeen digits draws …`, `values below zero …`, `a line chart: a group with no value leaves a gap …`).
3. **A report deleted while it is on a home page, or while someone is choosing with it ticked; and that delete racing the save.** The deleted report leaves the list in the deleting transaction; a save that still names it is refused under `reportIds` and writes nothing; twenty races of a save against the delete of a report it names never deadlock (Task 7, `a report that is deleted, or whose table is deleted, leaves the home list in the same transaction …` and `a save racing the delete of a report it names, 20 times …`); the chooser reads the app's reports again, drops what is gone and saves the rest (Task 9, `a chosen report deleted meanwhile …`); a tile whose report is gone is simply not drawn (Task 8, `a report that needs changing says so in its tile …`).
4. **Records changed, deleted and added while 50,000 are being written to a file; a number with more digits than a spreadsheet holds; a field named like a formula; a day before 1900.** A file is of one instant (Task 10, `a file is of one instant …`); a number of more than 15 significant digits is written as its digits in both formats and a header is guarded like any text (Task 10, `a number is written as the decimal text it is …`; Task 11, `CSV: UTF-8 with a byte-order mark …`, where the header `=Notes` is written `'=Notes`); a day before 1900-03-01 is text in `.xlsx` (Task 11, `.xlsx: a zip of six parts …`).
5. **An export or a print that fails part way.** A file that cannot be written answers `busy` in plain words and leaves nothing in the export folder (Task 11, `a file that cannot be written answers busy …`); a file that did not arrive whole is not handed to the browser (Task 12, `a file that did not arrive whole is not saved …`); a print whose read fails on its second page opens no print dialog, says what was read, and reads on from where it stopped; a report that shrank while it was read stops at what there is (Task 13, `a read that fails part way …` and `… a report that shrank while it was read stops at what there is`).

---

## File Structure

```
shared/src/types.ts                          ChartType, ReportChart, SummaryParts.chart, AppHome, ExportFormat
shared/src/reports.ts                        the stage's limits and messages; a chart in checkReport; problemPlace('chart')
shared/test/reports.test.ts
server/migrations/011_app_home.sql           core.apps.home_version, core.app_home_reports
server/src/records/reportSql.ts              GroupSql.spelling; a text group's key in lower case
server/src/records/readPlan.ts               rowToExport
server/src/records/store.ts                  text groups named by their most used spelling; reportPage's size; reportRecords
server/src/apps/home.ts                      readHome, saveHome
server/src/apps/routes.ts                    GET and PUT /api/apps/:appId/home
server/src/export/rows.ts                    ExportCell, cellOf, numberCell, listLines, summaryLines
server/src/export/csv.ts                     guarded, csvCell, writeCsv
server/src/export/zip.ts                     ZipWriter
server/src/export/xlsx.ts                    writeXlsx, xmlText, dateSerial, columnLetters
server/src/reports/export.ts                 exportReport, exportFileName, clearExports
server/src/reports/service.ts                storedReport; runReport's size; plainlyReports exported
server/src/reports/routes.ts                 ?size= on run; GET /api/reports/:reportId/export
server/src/schema/service.ts                 the lock-order comment
server/src/app.ts, server/src/main.ts        AppDeps.exportDir; clearExports at start
server/package.json, package-lock.json       fflate (devDependency)
server/test/harness.ts                       Harness.exportDir
server/test/home.test.ts, export-rows.test.ts, export-files.test.ts, report-records.test.ts, report-export.test.ts
server/test/report-filter.test.ts, report-groups.test.ts, report-page.test.ts, reports.test.ts, reports.routes.test.ts, migrate.test.ts
web/src/api/client.ts                        download, saveDownload, fileNameOf, CUT_SHORT
web/src/reports/api.ts                       sized runs; export and print paths
web/src/reports/fixtures.ts                  loadsByUnit and its result; manyGroups
web/src/reports/chartModel.ts                what a chart draws: the model, the scale, text that fits
web/src/reports/Charts.tsx                   ChartView and the three drawings
web/src/reports/ReportResult.tsx             a chart above a summary's table; ReportTotals, totalWords
web/src/reports/ReportDesigner.tsx           the Chart part
web/src/reports/ReportPage.tsx               the totals block, Export, Print and the print stamp
web/src/reports/ReportExport.tsx             Export on the report page
web/src/reports/ReportTile.tsx               one report on a home page
web/src/reports/print.ts, PrintView.tsx      when a page was printed; the print view of a list
web/src/apps/homeApi.ts, HomeTiles.tsx, HomeChooser.tsx
web/src/apps/AppPage.tsx                     the tiles, the compact Reports list, focus after the chooser's Save
web/src/App.tsx                              /apps/:appId/home, /reports/:reportId/print
web/src/styles.css                           charts, tiles, the chooser, the print view and paper
web tests                                    chartModel.test.ts, Charts.test.tsx, ReportExport.test.tsx, PrintView.test.tsx (reports); HomeTiles.test.tsx, HomeChooser.test.tsx (apps); ReportPage.test.tsx, ReportDesigner.test.tsx, ReportsSection.test.tsx
e2e/smoke.spec.ts                            three tests: charts, the home page, export and print
README.md, docs/notes/stage-1-carryover.md, docs/plans/2026-12-08-shortline-stage-4-reports.md (one As built line)
```

## Shared Types (after this stage)

```ts
// shared/src/types.ts — Task 2 adds these; every other type is unchanged but for the two lines marked.
export type ChartType = 'bar' | 'line' | 'pie';
/** How a summary is drawn: `value` 0 draws the count of records, n (from 1) the summary's nth value. */
export interface ReportChart { type: ChartType; value: number }
export interface SummaryParts { kind: 'summary'; groups: ReportGroup[]; values: ReportTotal[]; chart?: ReportChart }   // chart added
/** A group's value: text in lower case without the white space around it, a number as decimal text, a date bucket's first day, yes/no, a linked record's id; null for (empty). */
export type GroupValue = string | boolean | null;                                                                        // comment changed (Task 1)
/** The reports an app's home page shows, in order, and the version a change of the list starts from. */
export interface AppHome { reportIds: string[]; version: number }
export type ExportFormat = 'csv' | 'xlsx';

// shared/src/reports.ts — Task 2 adds these.
export const REPORT_LIMITS = {
  maxReports: 100, maxColumns: 30, maxSortLevels: 3, maxTotals: 20, maxGroupLevels: 2, maxValues: 5, maxGroups: 1000, pageSize: 100,
  chartGroups: 50, chartSeries: 8, chartAcross: 12,          // first-level groups drawn; series or slices drawn; the most groups a standing bar chart has
  homeReports: 8, tileRecords: 5, tileGroups: 8,              // reports on a home page; a list tile's records; a summary tile's groups
  maxExportRecords: 50_000, exportBatch: 500, maxPrintRecords: 2_000,
} as const;
export const CHART_TYPES: readonly ChartType[];              // bar, line, pie
export const CHART_NAMES: Record<ChartType, string>;        // Bar chart, Line chart, Pie chart
export const COUNT_NAME = 'Count of records';
export const HOME_MESSAGES: { reports: string; tooMany: string; changed: string };
```

Types more than one task uses, each made by the task named:

```ts
// server/src/export/rows.ts (Task 10)
export type ExportValue = string | boolean | LinkValue | AttachmentValue[] | null;      // a number is its decimal text
export interface ExportRecord { id: string; values: Record<string, ExportValue> }
export type ExportCell = { t: 'text' | 'number' | 'digits' | 'date'; v: string } | { t: 'empty' };
// server/src/records/store.ts (Task 10)
export interface ReportRecords { fields: FieldDef[]; kinds: ValueKind[]; total: number; batches(): AsyncGenerator<ExportRecord[]> }
// server/src/reports/export.ts (Task 11)
export interface ExportFile { path: string; name: string; size: number; contentType: string; remove(): Promise<void> }
// web/src/reports/chartModel.ts (Task 3)
export interface ChartValue { n: number; text: string | null }
export interface ChartGroup { name: string; value: ChartValue | null }
export interface ChartSeries { name: string; values: (ChartValue | null)[] }
export type ChartModel =
  | { kind: 'none'; reason: string | null }
  | { kind: 'bar' | 'line'; groups: ChartGroup[]; series: ChartSeries[]; legend: boolean; whole: boolean; notes: string[]; description: string }
  | { kind: 'pie'; slices: { name: string; value: ChartValue }[]; notes: string[]; description: string };
// web/src/api/client.ts (Task 12)
export interface Download { blob: Blob; name: string }
```

A report is written as before, a summary now with or without `chart`; `checkReport` stores `chart` only when one was sent (never `chart: null`), and never on a list. "Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<place>]`; the places gain `chart` (a report), and `reportIds` and `version` (a home list).

## Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/reports/:reportId/run?page=&size=` | | `ReportResult`; `size` is a list's page size, 1 to 100, 100 when not given; a summary takes no notice of it | view |
| `GET /api/apps/:appId/home` | | `AppHome` | view of the app |
| `PUT /api/apps/:appId/home` | `AppHome` (`reportIds` at most 8, each once; `version` as read) | `AppHome` with the version raised by one | design of the app |
| `GET /api/reports/:reportId/export?format=csv\|xlsx` | | the file: `Content-Disposition: attachment` with its name, `Content-Length` and `X-File-Size` (its bytes), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; or the JSON error a run would answer | view |

Every other route is unchanged. Pages: `/apps/:appId/home` (choosing the home reports) and `/reports/:reportId/print` (the print view of a list).

## Messages (each written here once; the file named, or `shared/src/reports.ts` when none is)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `REPORT_MESSAGES.chartType` | `Choose a bar, line or pie chart` | save, preview, run: `chart` |
| `REPORT_MESSAGES.chartValue` | `Choose what the chart shows` | `chart`: the value is not the count or one of the summary's values; in the designer when the value's line was removed |
| `REPORT_MESSAGES.chartPieGroups` | `A pie chart needs a summary with one grouping` | `chart` |
| `REPORT_MESSAGES.chartPieValue` | `A pie chart can show the count or a sum` | `chart`: a pie of an average, a smallest or a largest |
| `REPORT_MESSAGES.chartStack` | `With two groupings a bar chart can show the count or a sum` | `chart`: a stacked bar of an average, a smallest or a largest |
| `REPORT_MESSAGES.size` | `Choose a page size from 1 to 100` | run, 422 `invalid` |
| `REPORT_MESSAGES.exportFormat` | `Choose a CSV file or an Excel file` | export, 422 `invalid` |
| `REPORT_MESSAGES.exportTooMany` | `This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.` | export, 422 `invalid`; the report page's export alert |
| `REPORT_MESSAGES.exportTruncated` | `This summary has more than 1,000 groups, so it can't be exported whole. Narrow its filter and try again.` | export, 422 `invalid` |
| `REPORT_MESSAGES.exportUnmade` | `The file couldn't be made right now. Try again later.` | export, 503 `busy`: the export folder could not be written |
| `REPORT_MESSAGES.exportBusy` | `Other files are being made right now. Try again in a moment.` | export, 503 `busy`: the server is already making three files; the report page's export alert |
| `REPORT_MESSAGES.truncated` | `Showing the first 1,000 groups. Narrow the filter to see the rest.` | the report page's status line; after the last group of a summary's table (on screen with two groupings, on paper only with one) |
| `listPartText(result)` (`web/src/reports/ReportResult.tsx`) | `Records 1–100 of 2,100, page 1 of 21. Use Print on the report to print every record.` | on paper only, beside the stamp, when a list's page printed from the browser holds part of the report |
| `HOME_MESSAGES.reports` | `Choose reports of this app, each once` | home save: `reportIds` (not a list, a repeat, an id that is no report of this app); the chooser's alert |
| `HOME_MESSAGES.tooMany` | `Show up to 8 reports on the home page` | home save: `reportIds`; the chooser's status line once eight are chosen |
| `HOME_MESSAGES.changed` | `Someone else changed the home page while you were choosing.` | home save, 409 `conflict`; `version` field message when it is not a whole number from 1 |
| `problemPlace('chart')` | `Chart` | each chart problem as `Chart: <message>` on the report page, under a failed preview and beside `Save` |
| `CHART_MESSAGES.truncated` (`web/src/reports/chartModel.ts`) | `This summary has more than 1,000 groups, so its chart is not drawn. Narrow the filter first.` | in place of a chart |
| `CHART_MESSAGES.negativePie` | `A pie chart can't show a value below zero, so the chart is not drawn. The table has every value.` | in place of a pie |
| `CHART_MESSAGES.emptyPie` | `Every value is zero, so there is no pie to draw.` | in place of a pie |
| `CHART_MESSAGES.nothing` | `None of the groups has a value to draw.` | in place of a chart |
| `CHART_MESSAGES.groupsCut` | `Showing the first 50 groups in the chart. The table has them all.` | under a bar or line chart |
| `CHART_MESSAGES.linesCut` | `Showing the first 8 lines in the chart. The table has them all.` | under a line chart |
| `otherText(rest)` (`web/src/reports/chartModel.ts`) | `The 7 largest are drawn as themselves and the other 5 together as Other. The table has them all.` | under a bar or pie chart |
| `OTHER` (`web/src/reports/chartModel.ts`) | `Other` | the legend |
| (`web/src/reports/Charts.tsx`) | `<group>: <value>` (`North 40: 2`; the group alone when it has no value) | a pie's legend |
| (`web/src/reports/Charts.tsx`) | `<name>, bar chart`, `<name>, line chart`, `<name>, pie chart` | a chart's name |
| (`web/src/reports/chartModel.ts`) | `Sum of Net by Farm unit. 5 groups. Largest: North 40, 99000.3.` (`and` between two groupings; `1 group`; no `Largest` when no group has a value) | a chart's description; under the chart in a tile |
| (`web/src/reports/ReportResult.tsx`) | `2,340 records`, `1 record`; `Sum of Cost 1550.6`, `Average of Cost —` (`totalWords`) | the totals block on the report page, in a list tile and at the end of the print view |
| `tileGroupsText(total)` (`web/src/reports/ReportTile.tsx`) | `Showing the first 8 of 23 groups.` | under a summary tile's groups |
| `HOME_INVITE` (`web/src/apps/HomeTiles.tsx`) | `Choose reports to show here.` | the app page with no chosen reports |
| `HOME_UNREAD` (`web/src/apps/HomeTiles.tsx`) | `The reports for this page couldn't be read. <server message>` | the app page, when the home list could not be read (with `Try again`) |
| (`web/src/apps/AppPage.tsx`) | `Show all 23 reports` | the app page's Reports list with more than 10 reports |
| `LEAVE_HOME` (`web/src/apps/HomeChooser.tsx`) | `Leave this page? The changes to the home page will be lost.` | leaving the chooser with changes |
| `SAVING_HOME` | `Saving the home page...` | beside `Save` while a save is out |
| `HOME_HINT` | `The home page shows up to 8 reports, in the order given here.` | the top of the chooser |
| `NONE_CHOSEN` | `No reports chosen yet. Tick a report below to show it.` | `On the home page` with nothing chosen |
| `NO_APP_REPORTS` | `This app has no reports yet. Make one on a table's page, then choose it here.` | the chooser for an app with no reports |
| `APP_GONE` | `This app no longer exists, so its home page can't be saved.` | the chooser's alert after a save answered not found, with `Back to your apps` |
| (`web/src/apps/HomeChooser.tsx`) | `<report>, place 2 of 4`; `<report> moved to position 2 of 4` | the name of a chosen report's line; said after `Move up` or `Move down` |
| `EXPORT_PREPARING` (`web/src/reports/ReportExport.tsx`) | `Preparing the file...` | the export's status line while the file is fetched |
| `EXPORT_STARTED` | `The download has started.` | the export's status line once the file is handed to the browser |
| `CUT_SHORT` (`web/src/api/client.ts`) | `The file didn't arrive whole, so it was not saved. Try again.` | the export's alert |
| `printedText(now, timeZone)` (`web/src/reports/print.ts`) | `Printed 2026-12-08 12:30` (after `<account name> · `) | the print stamp |
| `printReadText(read, total)` (`web/src/reports/PrintView.tsx`) | `Read 300 of 5,430 records...` | the print view's status line |
| `printReadyText(read, total)` | `All 250 records are ready to print.`; `The first 2,000 of 5,430 records are ready to print.` | the print view's status line |
| `printCutText(read, total)` | `The first 2,000 of 5,430 records. Export the report for the rest.` | the top of the print view, printed |
| `printPartText(read, total)` | `Only the first 300 of 5,430 records were read. <message>`; `The report couldn't be read. <message>` | the print view's alert, printed too |
| `CHART_MESSAGES.nothingDrawn` (`web/src/reports/chartModel.ts`) | `None of the first 50 groups has a value to draw.` | in place of a chart whose first 50 groups have no value to draw while a later group has one |
| `CHART_MESSAGES.negativeStack` | `A stacked bar chart can't show a value below zero, so the chart is not drawn. The table has every value.` | in place of a stacked bar |
| (`web/src/reports/ReportResult.tsx`) | `Totals` | the name of the totals block's list (`aria-label`) |
| `tileCutText(shown)` (`web/src/reports/ReportTile.tsx`) | `Showing the first 8 groups. This report has more than it can show; narrow its filter to see the rest.` (`Showing the first group.` for one) | under a summary tile's groups when the summary was cut off |
| (`web/src/reports/ReportTile.tsx`) | `Count`, `Total`; `Group` when the grouping has no name | the head and last line of a summary tile's table |
| `addedText(name, place, of)` (`web/src/apps/HomeChooser.tsx`) | `<report> added, place 2 of 4.` | said after a tick is set |
| `takenOffText(name)` | `<report> taken off.` | said after a tick is cleared |
| `goneText(names)` | `<report> no longer exists, so it was taken off the list.`; `<report>, <report> no longer exist, so they were taken off the list.` | beside `Save` once the app's reports, read again, lack chosen ones |
| (`web/src/apps/HomeChooser.tsx`) | `Home page` | the chooser's heading when its reads failed (with the server's message and `Try again`) |
| `printReadyText(read, total)` (`web/src/reports/PrintView.tsx`) | `Ready to print.` (no records); `1 record is ready to print.` | the print view's status line |
| `PRINT_UNREAD_TEXT` (`web/src/reports/PrintView.tsx`) | `This report was still being read when it was printed. Print it again once it says it is ready.` | on paper only, in place of the records, when a list's print is taken while a page is being read (the first reading or a `Try again`'s) |
| (`web/src/reports/PrintView.tsx`) | `<group> (continued)`; `Total for <group>`; `248 records`, `1 record` (`recordsText`) | the head of a group's table on a later sheet; a group's totals line; under a group's heading |
| `printGroupCountText(read, count)` (`web/src/reports/PrintView.tsx`) | `The first 600 of 700 records` | under the last group's heading in a print cut at 2,000 records, when not all of its records were read |
| `printGroupTotalText(label, read, count)` | `Total for wheat, all 700 records` | that group's totals line |
| `printAllText(total)` | `All 2,100 records` | the heading of the totals at the end of a print cut at 2,000 records |
| (`web/src/reports/PrintView.tsx`) | `Report` | the print view's heading when the report could not be read (with the server's message and `Try again`) |
| (`web/src/reports/ReportResult.tsx`) | `Total for <group>`, `Total` | on paper, a list's totals line headed on a line of its own (on screen the heading is the line's first cell) |
| (`web/src/reports/PrintView.tsx`) | `Loading report...` | the print view's status line before its first page |

Words used exactly so: the buttons and links `Choose reports`, `Move up`, `Move down`, `Save`, `Try again`, `Save over their changes`, `Back to your apps`, `Edit report`, `Print`, `CSV file`, `Excel file (.xlsx)`, `Back to the report`, `Back to <app>`; the labels `Show as` (`Table only`, `Bar chart`, `Line chart`, `Pie chart`), `Chart shows` (`Count of records`, then `Sum of Net` and so on), `Show on home page`; the designer's part `Chart`; the group `Export`; the chooser's heading `Choose reports` and its part `On the home page`; the app page's headings `Chosen reports` (not shown, for a screen reader), `Forms`, `Reports`, `Tables`; a tile's status `Loading report...`; the chooser's status `Loading reports...` and its back link `Back to the app` until the app's name has come; a file's header `Count`. Messages that already exist and are used as they are: `This report needs changing before it can run.`, `This report took too long to run. Narrow its filter and try again.`, `No records match this report.`, `Not found`, `Some fields need attention`, `Your session ended. Sign in, then try again.` (`SESSION_ENDED_SAVE`), `Not saved. <message>` (`notSaved`), `Someone else is changing this app. Try again.`, `Can't reach Shortline. Check your connection and try again.`, `This app doesn't exist or you don't have access to it.` (`NotFound` with `what="app"`).

---

### Task 1: Text groups ignore case

**Files:**
- Modify: `server/src/records/reportSql.ts` (`GroupSql.spelling`; the text branch of `groupSql`), `server/src/records/store.ts` (`reportPage`, `summarise`), `shared/src/types.ts` (the comment on `GroupValue`, as in Shared Types), `README.md`, `docs/notes/stage-1-carryover.md`, `docs/plans/2026-12-08-shortline-stage-4-reports.md`
- Modify (expectations change): `server/test/report-groups.test.ts`, two places, because a text group's value is now its lower-case key and `a` and `A` are one group:
  - in `dates by day, quarter and year, …`, the lookup of text reads `toEqual([['Case', 'case', 1], ['Deere', 'deere', 2], ['Kubota', 'kubota', 1], ['(empty)', null, 1]])`;
  - the test `a text group is its value without white space at either end, case kept; …` is renamed `a text group is its value without white space at either end and whatever its capitals; white space is what trim() removes, and only that is (empty)`; its comment and assertion on the groups before the last become `// \`a\` and \`A\` are one group, named by the spelling four of its five records use.` and `expect(found.slice(0, -1)).toEqual([['a', 'a', 5, '31'], ['b', 'b', 1, '32']]);`. Nothing else in the test changes.
- Test: `server/test/report-filter.test.ts`

**Interfaces:**
- Consumes: `groupSql`, `ValueLevel`, `SPACE` (as built); `filterSql`'s text `is`, which compares `lower(<text without white space around it>)` with `lower(<the condition's text>)`.
- Produces:

```ts
// server/src/records/reportSql.ts
/** … `spelling` is, for text, the SQL of the value as it is written, without white space at either end; null for every other kind. */
export interface GroupSql { key: string; order: string; text: (key: string) => string; label: string | null; spelling: string | null }
```

- A text grouping's `spelling` is today's key (`nullif(regexp_replace(<v>, '^SPACE+|SPACE+$', '', 'g'), '')`); its `key` and `order` are `lower(<spelling>)`, the folding `is` uses, so `is X` matches exactly the records of the group X falls in. Every other kind returns `spelling: null` and is unchanged. Text-valued formulas and lookups take the same branch, as they do today.
- A group's value (`GroupValue`) is its key, so a text group's value is lower case; its `label` is one of its spellings: the one most of its records use, and among equally common ones the first in the database's ordering of the spelling. "Its records" are the ones the report's filter keeps.
- `reportPage`, for a grouping with a `spelling`: the level that names `_g` and `_go` also names `<spelling> as _gs`; the records the filter keeps are wrapped once more, `select q.*, count(*) over (partition by q._g, q._gs) as _gn from (…) as q where <filter>`, and both the page statement and the count for a page past the last read from that; the page statement selects `first_value(q._gs) over (partition by q._g order by q._gn desc, q._gs) as _gl`, and a head's label is `_gl` whenever the grouping has a `label` or a `spelling`.
- `summarise`, for each level with a `spelling`: the kept level names `<spelling> as _gs<i>`, the aggregate level selects `mode() within group (order by q._gs<i>) as _gl<i>`, and the group's label is `_gl<i>`. (`mode()` gives the most frequent value and, among equals, the first in its order; the test pins that it agrees with the list's `first_value`.)
- No statement is added: a cut-off still answers `REPORT_MESSAGES.tooSlow` through `reportGuarded`.
- Documents, in this commit:
  - `README.md`, "What it does": the sentence `Text \`is\` ignores case and the white space around a record's text; text groups also ignore that white space but keep case.` becomes `Text \`is\` and text groups both ignore case and the white space around a record's text, so \`is Corn\` finds exactly the records of the group that \`Corn\`, \`corn\` and \`CORN \` fall in; the group is named by the spelling most of its records use.`
  - `docs/notes/stage-1-carryover.md`: the last item of "Stage 4b (charts, home page, export, print)" (`Text conditions and text groups today: …`) is removed, and under "Known limits" this is added: `A text group ignores case as text \`is\` does (the database's \`lower()\`), and is named by the spelling most of its records use, among equally common ones the first in the database's ordering. The name is worked out from the records the report's filter keeps, so a filter can change it. Measured at 50,000 work orders in nine spellings of four crops (the 50,000-record data of \`server/test/report-summary.test.ts\` with its titles replaced, six runs): a list grouped by the text field took 297 to 305 ms for page 1 and 318 to 382 ms for page 498, against 186 to 228 ms and 219 to 288 ms with case kept; a summary by the text field and then month took 164 to 266 ms against 103 to 117 ms.`
  - `docs/plans/2026-12-08-shortline-stage-4-reports.md`, "As built", the item "Text conditions": the sentence `\`is\` ignores case and a group keeps it; see the notes.` becomes `\`is\` ignores case, and since stage 4b a text group does too: its key is the lower-case text, and it is named by the spelling most of its records use.`

- [ ] **Step 1: Write the failing test**

In `server/test/report-filter.test.ts` the first import becomes `import type { Condition, Filter, SummaryGroup } from '@shortline/shared';`, and this test is added at the end:

```ts
// server/test/report-filter.test.ts (added)
test('text groups ignore capitals: a group is named by the spelling most of its records use, and is finds exactly its records, in a list and at both levels of a summary', async () => {
  const w = await buildWorkshop(makeHarness);
  const crop = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Crop', type: 'formula', config: { expression: '[Title] & ""' } })).id;
  await w.reload();
  const second = await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'JD 6R', [w.f.make]: 'DEERE' });
  const orders: [string | null, string, string][] = [
    ['Corn', w.m.jd.id, '1'], ['corn', w.m.jd.id, '2'], ['CORN ', second.id, '4'], [' corn', w.m.kubota.id, '8'],
    ['Wheat', second.id, '16'], ['wheat', w.m.jd.id, '32'], [null, w.m.jd.id, '64'],
  ];
  for (const [title, machine, cost] of orders) await w.order({ title, machine, cost });
  // Among spellings used equally often the group takes the first in the database's own order, which the database is asked for.
  const firstOf = async (...spellings: string[]) =>
    (await w.h.pool.query<{ x: string }>('select x from unnest($1::text[]) as x order by x limit 1', [spellings])).rows[0]!.x;
  const wheat = await firstOf('Wheat', 'wheat');
  const deere = await firstOf('Deere', 'DEERE');
  const t = w.f.title;
  const sum = [{ fieldId: w.f.cost, fn: 'sum' as const }];

  // A list grouped by the text field, by the formula that holds the same text, and by the lookup.
  const heads = async (fieldId: string, conditions: Condition[] = []) => (await w.store.reportPage(w.ctx, w.workOrders, list({
    filter: { match: 'all', conditions }, columns: [t, w.f.cost], groupBy: { fieldId, bucket: null, dir: 'asc' }, totals: sum }), 1))
    .groups!.map((g) => [g.label, g.value, g.count, g.totals[0]!.value]);
  expect(await heads(t)).toEqual([['corn', 'corn', 4, '15'], [wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]);
  expect(await heads(crop)).toEqual([['corn', 'corn', 4, '15'], [wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]);
  expect(await heads(w.f.machineMake)).toEqual([['Deere', 'deere', 6, '119'], ['Kubota', 'kubota', 1, '8']]);

  // A summary by the text and then the lookup: both levels fold, and each group is named from its own records.
  const rows = (groups: SummaryGroup[]): unknown[] => groups.map((g) => [g.label, g.value, g.count, g.values[0], ...(g.groups ? [rows(g.groups)] : [])]);
  const summed = async (groups: string[], conditions: Condition[] = []) => rows((await w.store.summarise(w.ctx, w.workOrders, summary({
    filter: { match: 'all', conditions }, groups: groups.map((fieldId) => ({ fieldId, bucket: null, dir: 'asc' as const })), values: sum }))).groups);
  expect(await summed([t, w.f.machineMake])).toEqual([
    ['corn', 'corn', 4, '15', [['Deere', 'deere', 3, '7'], ['Kubota', 'kubota', 1, '8']]],
    [wheat, 'wheat', 2, '48', [[deere, 'deere', 2, '48']]],
    ['(empty)', null, 1, '64', [['Deere', 'deere', 1, '64']]],
  ]);
  expect(await summed([w.f.machineMake, crop])).toEqual([
    ['Deere', 'deere', 6, '119', [['corn', 'corn', 3, '7'], [wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]],
    ['Kubota', 'kubota', 1, '8', [['corn', 'corn', 1, '8']]],
  ]);

  // `is`, with any spelling of the group's name, finds exactly the group's records: the same count and the same total.
  for (const spelling of ['corn', 'Corn', ' CORN']) {
    expect((await titles(w, [c(t, 'is', spelling)])).sort()).toEqual([' corn', 'CORN ', 'Corn', 'corn'].sort());
    expect(await heads(t, [c(t, 'is', spelling)])).toEqual([['corn', 'corn', 4, '15']]);
    expect(await summed([t], [c(t, 'is', spelling)])).toEqual([['corn', 'corn', 4, '15']]);
  }
  expect(await summed([w.f.machineMake], [c(w.f.machineMake, 'is', 'deere')])).toEqual([['Deere', 'deere', 6, '119']]);
  expect(await heads(t, [c(t, 'isNot', 'CORN')])).toEqual([[wheat, 'wheat', 2, '48'], ['(empty)', null, 1, '64']]);
  // A group is named from the records the filter keeps: without the machine JD 8245R the only wheat record left is spelled Wheat.
  expect(await heads(t, [c(w.f.machine, 'isNot', { id: w.m.jd.id, label: null })]))
    .toEqual([[await firstOf('CORN', 'corn'), 'corn', 2, '12'], ['Wheat', 'wheat', 1, '16']]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- report-filter`
Expected: FAIL in the new test at its first `heads(t)`: five groups come back (`Corn`, `corn`, `CORN`, `Wheat`, `wheat`, each with its own count) where `['corn', 'corn', 4, '15']` is expected first.

- [ ] **Step 3: Give `GroupSql` its `spelling`, fold the text key, and name text groups in `reportPage` and `summarise`**

- [ ] **Step 4: Change the two expectations in `server/test/report-groups.test.ts`, then run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. The 50,000-record test of `report-summary.test.ts` groups by a link and is not slowed.

- [ ] **Step 5: Change the README sentence, the notes and the stage 4 plan's As built line as above, and commit**

```bash
git add -A && git commit -m "fix: text groups ignore case as the filter does, each named by the spelling most of its records use"
```

---

### Task 2: A chart in a summary's definition

**Files:**
- Modify: `shared/src/types.ts` (every type in Shared Types), `shared/src/reports.ts` (`REPORT_LIMITS`, `CHART_TYPES`, `CHART_NAMES`, `COUNT_NAME`, the new `REPORT_MESSAGES`, `HOME_MESSAGES`, the chart in `checkReport`, `chart` in `problemPlace`)
- Modify (expectations change): `shared/test/reports.test.ts`, the test `the limits and messages of reports are stated once`, because the stage's limits and messages are added: the names imported from `'../src/reports.js'` gain `CHART_NAMES, CHART_TYPES, COUNT_NAME, HOME_MESSAGES`; `REPORT_LIMITS` is expected to equal the object in Shared Types; `REPORT_MESSAGES` is expected to hold as well the ten texts of the Messages table that start `REPORT_MESSAGES.` (`chartType`, `chartValue`, `chartPieGroups`, `chartPieValue`, `chartStack`, `size`, `exportFormat`, `exportTooMany`, `exportTruncated`, `exportUnmade`); and two assertions are added to it: `expect(HOME_MESSAGES).toEqual({ reports: 'Choose reports of this app, each once', tooMany: 'Show up to 8 reports on the home page', changed: 'Someone else changed the home page while you were choosing.' });` and `expect([CHART_TYPES.map((t) => CHART_NAMES[t]), COUNT_NAME]).toEqual([['Bar chart', 'Line chart', 'Pie chart'], 'Count of records']);`
- Test: `shared/test/reports.test.ts`, `server/test/reports.test.ts`

**Interfaces:**
- Consumes: `checkReport`'s `Checked<T>`, `own`, `isObject`, `isOneOf` (as built).
- Produces: the types, limits and constants of Shared Types, and `checkReport` judging `chart`:
  - Only a summary has a chart. A list's `chart` key is ignored like any other key a list does not have, and is not stored.
  - `chart` absent or null: no chart, and the stored body has no `chart` key. Otherwise it must be an object whose own `type` is one of `CHART_TYPES` (else `chartType`) and whose own `value` is a whole number from 0 to `REPORT_LIMITS.maxValues` (else `chartValue`); only `type` and `value` are stored.
  - Against the summary: `value` may not be more than the number of values (`chartValue`); a pie needs one grouping (`chartPieGroups`); a pie, and a bar with two groupings (which is stacked), can draw only what adds up, the count or a sum (`chartPieValue`, `chartStack`). These three are judged only against the parts that were sound: the number and functions of the values when `values` had no problem, the number of groupings when `groups` had none. A line may draw any value with one or two groupings.
  - One message at most, under the place `chart`, in the order above; `problemPlace('chart')` is `Chart`. Both modes (`save`, `run`) judge alike.
- The server needs no change: the service stores what `checkReport` returns, `summarise` checks the stored body again, and a chart asks the database for nothing.

- [ ] **Step 1: Write the failing tests**

Added at the end of `shared/test/reports.test.ts` (with the changes to its first test listed under Files):

```ts
// shared/test/reports.test.ts (added)
// A summary's chart.
const byMachine = { kind: 'summary', filter: none, groups: [{ fieldId: 'machine', bucket: null, dir: 'asc' }],
  values: [{ fieldId: 'total', fn: 'sum' }, { fieldId: 'total', fn: 'avg' }] };
const twoLevels = { ...byMachine, groups: [...byMachine.groups, { fieldId: 'opened', bucket: 'month', dir: 'asc' }] };

test('a summary can be drawn as a bar, line or pie chart of its count or of one of its values', () => {
  for (const type of ['bar', 'line', 'pie'] as const) {
    for (const value of [0, 1]) expect(check({ ...byMachine, chart: { type, value } })).toEqual({ ok: true, report: { ...byMachine, chart: { type, value } } });
  }
  // The average can be a bar or a line; with two groupings a line has one line for each second-level group.
  expect(check({ ...byMachine, chart: { type: 'bar', value: 2 } }).ok).toBe(true);
  expect(check({ ...twoLevels, chart: { type: 'line', value: 2 } }).ok).toBe(true);
  expect(check({ ...twoLevels, chart: { type: 'bar', value: 1 } }).ok).toBe(true);
  // Only the chart's own keys are stored, and a summary with no chart is stored without one.
  expect(check({ ...byMachine, chart: { type: 'bar', value: 0, colour: 'red' } })).toEqual({ ok: true, report: { ...byMachine, chart: { type: 'bar', value: 0 } } });
  for (const chart of [undefined, null]) {
    const out = check({ ...byMachine, chart });
    expect(out.ok && Object.hasOwn(out.report, 'chart')).toBe(false);
  }
  // A list has no chart: one sent with it is not kept.
  const out = check({ ...open, chart: { type: 'pie', value: 9 } });
  expect(out).toEqual({ ok: true, report: open });
});

test('a chart that does not fit its summary is refused under the Chart part', () => {
  const refusals: [unknown, unknown, string][] = [
    [byMachine, { type: 'area', value: 0 }, REPORT_MESSAGES.chartType],
    [byMachine, 'bar', REPORT_MESSAGES.chartType],
    [byMachine, { type: 'constructor', value: 0 }, REPORT_MESSAGES.chartType],
    [byMachine, { type: 'bar' }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: 3 }, REPORT_MESSAGES.chartValue],       // the summary has two values
    [byMachine, { type: 'bar', value: -1 }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: 1.5 }, REPORT_MESSAGES.chartValue],
    [byMachine, { type: 'bar', value: '1' }, REPORT_MESSAGES.chartValue],
    [{ ...byMachine, values: [] }, { type: 'line', value: 1 }, REPORT_MESSAGES.chartValue],
    [twoLevels, { type: 'pie', value: 0 }, REPORT_MESSAGES.chartPieGroups],
    [byMachine, { type: 'pie', value: 2 }, REPORT_MESSAGES.chartPieValue],    // an average
    [{ ...byMachine, values: [{ fieldId: 'total', fn: 'min' }] }, { type: 'pie', value: 1 }, REPORT_MESSAGES.chartPieValue],
    [{ ...byMachine, values: [{ fieldId: 'total', fn: 'max' }] }, { type: 'pie', value: 1 }, REPORT_MESSAGES.chartPieValue],
    [twoLevels, { type: 'bar', value: 2 }, REPORT_MESSAGES.chartStack],       // a stack of averages adds up to nothing
  ];
  for (const [body, chart, message] of refusals) {
    for (const mode of ['save', 'run'] as const) {
      expect(checkReport({ ...(body as object), chart }, wo, tables, mode), JSON.stringify(chart)).toEqual({ ok: false, problems: { chart: message } });
    }
  }
  expect(problemPlace('chart')).toBe('Chart');
});

test('a chart is judged against its groupings and values only where those are sound, and is reported beside their problems', () => {
  // The value the chart draws is not a number field: the value's own problem is given, and the chart's type is still judged.
  expect(check({ ...byMachine, values: [{ fieldId: 'opened', fn: 'sum' }], chart: { type: 'pie', value: 1 } }))
    .toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField } });
  expect(check({ ...byMachine, values: [{ fieldId: 'opened', fn: 'sum' }], chart: { type: 'cake', value: 1 } }))
    .toEqual({ ok: false, problems: { 'values.0': REPORT_MESSAGES.totalField, chart: REPORT_MESSAGES.chartType } });
  expect(check({ ...byMachine, groups: [], chart: { type: 'pie', value: 7 } }))
    .toEqual({ ok: false, problems: { groups: REPORT_MESSAGES.groupsNeeded, chart: REPORT_MESSAGES.chartValue } });
});
```

Added at the end of `server/test/reports.test.ts`:

```ts
// server/test/reports.test.ts (added)
test('a summary keeps its chart: stored as checked, read back, and run as the summary it is; a chart that does not fit is refused under chart', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', status: 'Open', cost: '0.1' });
  await w.order({ title: 'b', status: 'Done', cost: '0.2' });
  const parts = summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }] });
  const byStatus = { name: 'Cost by status', ...parts };
  const stored = async (id: string) => (await w.h.pool.query<{ definition: Record<string, unknown> }>('select definition from core.reports where id = $1', [id])).rows[0]!.definition;

  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...byStatus, chart: { type: 'pie', value: 1, colour: 'red' } });
  expect(made).toEqual({ id: made.id, tableId: w.workOrders.id, version: 1, ...byStatus, chart: { type: 'pie', value: 1 } });
  expect((await stored(made.id)).chart).toEqual({ type: 'pie', value: 1 });
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report).toEqual(made);
  // A chart asks the database for nothing more: the run is the summary's own result.
  expect(await runReport(w.h.pool, w.store, w.ctx, made.id, 1)).toEqual(await w.store.summarise(w.ctx, w.workOrders, parts));

  // Saved again without a chart, nothing of it is left.
  const plain = await updateReport(w.h.pool, w.store, w.ctx, made.id, { ...byStatus, version: 1 });
  expect([Object.hasOwn(plain, 'chart'), Object.hasOwn(await stored(made.id), 'chart')]).toEqual([false, false]);

  await refused(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...byStatus, chart: { type: 'pie', value: 2 }, version: 2 }), { chart: 'A pie chart can show the count or a sum' });
  await refused(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...parts, chart: { type: 'bar', value: 3 } }, 1), { chart: 'Choose what the chart shows' });
  await refused(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { ...byStatus, name: 'Other', chart: { type: 'area', value: 0 } }), { chart: 'Choose a bar, line or pie chart' });
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.version).toBe(2);

  // A stored chart that no longer fits (only a damaged definition can hold one) stops the run with its place, never a wrong drawing.
  await w.h.pool.query(`update core.reports set definition = jsonb_set(definition, '{chart}', '{"type":"pie","value":4}') where id = $1`, [made.id]);
  await expect(runReport(w.h.pool, w.store, w.ctx, made.id, 1)).rejects.toMatchObject({
    code: 'invalid', message: 'This report needs changing before it can run.', fields: { chart: 'Choose what the chart shows' } });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- reports`
Expected: FAIL: `CHART_NAMES` is not exported, and once it is, `a chart that does not fit its summary …` fails because a summary with any `chart` is accepted and stored without it.

- [ ] **Step 3: Add the types, the limits and messages, and the chart to `checkReport` and `problemPlace`**

- [ ] **Step 4: Run every suite and the type checks**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS. The server's new test passes with no change to the server.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a summary report can carry a chart, judged with the rest of its definition"
```

---

### Task 3: What a chart draws: the model, the scale and text that fits

**Files:**
- Create: `web/src/reports/chartModel.ts`, `web/src/reports/chartModel.test.ts`
- Modify: `web/src/reports/fixtures.ts` (the fixtures below, added at its end)
- Test: `web/src/reports/chartModel.test.ts`

**Interfaces:**
- Consumes: `ReportChart`, `SummaryResult`, `SummaryGroup` (Task 2); `REPORT_LIMITS`, `COUNT_NAME` (Task 2).
- Produces (from `web/src/reports/chartModel.ts`; the types are in Shared Types):

```ts
export const CHART_MESSAGES: { truncated: string; negativePie: string; emptyPie: string; nothing: string; groupsCut: string; linesCut: string };
export const otherText: (rest: number) => string;
export const OTHER = 'Other';
/** The eight series colours: the Okabe-Ito set, four of them darkened to stand 3:1 against the page. */
export const CHART_COLOURS = ['#0072B2', '#D55E00', '#009E73', '#BA8100', '#4795C1', '#C2739F', '#97902A', '#000000'] as const;
/** A value's place in a drawing: the number its decimal text is nearest to, or null when it is not plain decimal text. */
export function chartNumber(text: string | null): number | null;
/** `names`: the summary's groupings and values in words (`Farm unit`; `Sum of Net`), as the summary's table heads them. */
export function chartModel(result: SummaryResult, chart: ReportChart, names: { groups: string[]; values: string[] }): ChartModel;
export interface Tick { n: number; text: string }
export interface Scale { lo: number; hi: number; ticks: Tick[] }
/** `k × 10^e` in plain digits, grouped in threes before the point: no exponent, no rounding. */
export function tickText(k: number, e: number): string;
export function scaleFor(values: number[], whole: boolean): Scale;
export const CHART_FONT = 12;
export const textWidth: (text: string) => number;      // 7 units for each character (a code point), the room a drawing allows it
export function fitText(text: string, width: number): string;
```

- A drawn value is `{ n, text }`: for the count, `n` is the count and `text` the count with its thousands grouped (`2,340`), as the table shows it; for a value, `text` is the decimal text that arrived and `n` is `chartNumber(text)` (`/^-?\d+(\.\d+)?$/`, then `Number`, which keeps the size of any decimal a field or a sum can hold); a null or unreadable value is no value (null), never zero.
- `chartModel`, in this order:
  - `result.truncated`: `{ kind: 'none', reason: CHART_MESSAGES.truncated }`. No groups: `{ kind: 'none', reason: null }` (the page already says no records match).
  - `description`: `<what> by <groupings joined by " and ">. <n> group(s).` and, when any first-level group has a value, ` Largest: <its name>, <its text>.` (the first of equals); `<what>` is `COUNT_NAME` or the value's words; `<n>` counts every first-level group of the result, grouped in thousands.
  - Pie: a slice for each group that has a value, in the summary's order. Any value below zero: none, `negativePie`. No group with a value: none, `nothing`. Nothing above zero: none, `emptyPie`. More than `chartSeries` (8) slices: the 7 largest stay as themselves in the summary's order (a tie goes to the earlier) and the rest are one last slice named `OTHER`, whose `n` is their sum and whose `text` is null, with the note `otherText(<how many>)`.
  - Bar and line: the first `chartGroups` (50) first-level groups in the summary's order are `groups`, each with its own value, with the note `groupsCut` when there were more; `whole` is true for the count.
  - One grouping: one series, named by `<what>`, its values the groups' own; `legend` false; none with `nothing` when no group has a value.
  - Two groupings: a series for each second-level group, told apart by the type and text of its `value` (so (empty) and a group named `null` are two), in the order they are first met reading the drawn groups down; a series has null where a first-level group lacks it; `legend` true; none with `nothing` when no series has a value. More than 8 series: a line keeps the first 8 with the note `linesCut`; a bar keeps the 7 whose values' sizes add up largest (a tie to the earlier) in their order and stacks the rest as a last series `OTHER` (each of its values the sum for that group, `text` null; null where none of the rest has a value there) with the note `otherText(<how many>)`.
- `scaleFor`: from `min(0, …values)` to `max(0, …values)` (to one above when they are equal); the step is the smallest of 1, 2 or 5 times a power of ten that is at least a quarter of that span (`whole` keeps it at 1 or more); the ticks run from the step's multiple at or below the low end to its multiple at or above the high end, so there are at most seven; each tick's `text` is `tickText(k × m, e)` for the whole number `k` and the step `m × 10^e`, so it is exact for any size: `60,000,000,000,000,000`, `0.0002`, `-0.0000005`.
- `fitText`: the text when it has at most `floor(width / 7)` characters; otherwise that many less one, then `…`; nothing when fewer than two fit.

- [ ] **Step 1: Add the fixtures and write the failing test**

Added at the end of `web/src/reports/fixtures.ts`:

```ts
// web/src/reports/fixtures.ts (added)
/** Loads this month by farm unit with one grouping, drawn as a bar chart of the sum of Net weight. */
export const loadsByUnit: ReportDef = {
  id: 'rp3', tableId: 't12', version: 1, name: 'Loads this month by farm unit', kind: 'summary',
  filter: { match: 'all', conditions: [{ fieldId: 'f_date', op: 'is', value: { period: 'thisMonth' } }] },
  groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' }],
  values: [{ fieldId: 'f_net', fn: 'sum' }, { fieldId: 'f_net', fn: 'avg' }],
  chart: { type: 'bar', value: 1 },
};
export const loadsByUnitView: ReportView = { report: loadsByUnit, table: loads, timeZone: 'America/Los_Angeles' };
export const loadsByUnitResult: SummaryResult = {
  kind: 'summary', truncated: false, total: { count: 4, values: ['180999.8', '45249.95'] },
  groups: [
    { value: '1', label: 'North 40', count: 3, values: ['150000.3', '50000.1'], groups: null },
    { value: '3', label: 'South 80', count: 1, values: ['30999.5', '30999.5'], groups: null },
  ],
};
/** A summary result of `n` groups named `G1` to `Gn`, the nth with the count n and the one value `value(n)`. */
export const manyGroups = (n: number, value: (i: number) => string | null = (i) => String(i)): SummaryResult => ({
  kind: 'summary', truncated: false, total: { count: (n * (n + 1)) / 2, values: [null] },
  groups: Array.from({ length: n }, (_, i) => ({ value: `g${i + 1}`, label: `G${i + 1}`, count: i + 1, values: [value(i + 1)], groups: null })),
});
```

```ts
// web/src/reports/chartModel.test.ts
import type { SummaryGroup, SummaryResult } from '@shortline/shared';
import { CHART_COLOURS, CHART_MESSAGES, chartModel, chartNumber, fitText, otherText, scaleFor, tickText } from './chartModel';
import { loadsByUnitResult, loadsResult, manyGroups } from './fixtures';

const names = { groups: ['Farm unit'], values: ['Sum of Net weight', 'Average of Net weight'] };
const twoNames = { ...names, groups: ['Farm unit', 'Date'] };
const group = (label: string, count: number, values: (string | null)[], groups: SummaryGroup[] | null = null): SummaryGroup =>
  ({ value: label, label, count, values, groups });
const result = (groups: SummaryGroup[]): SummaryResult => ({ kind: 'summary', truncated: false, total: { count: 0, values: [] }, groups });

test('a bar chart of the sum of Net weight by farm unit: one bar for each unit, its value the text that arrived', () => {
  expect(chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names)).toEqual({
    kind: 'bar', legend: false, whole: false, notes: [],
    groups: [{ name: 'North 40', value: { n: 150000.3, text: '150000.3' } }, { name: 'South 80', value: { n: 30999.5, text: '30999.5' } }],
    series: [{ name: 'Sum of Net weight', values: [{ n: 150000.3, text: '150000.3' }, { n: 30999.5, text: '30999.5' }] }],
    description: 'Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.',
  });
});

test('the count is drawn as the table shows it, on a scale of whole numbers', () => {
  const m = chartModel(manyGroups(3), { type: 'bar', value: 0 }, { groups: ['Status'], values: [] });
  expect(m).toMatchObject({ kind: 'bar', whole: true, groups: [{ name: 'G1', value: { n: 1, text: '1' } }, { name: 'G2', value: { n: 2, text: '2' } }, { name: 'G3', value: { n: 3, text: '3' } }],
    description: 'Count of records by Status. 3 groups. Largest: G3, 3.' });
  const thousands = chartModel(result([group('Open', 2340, [])]), { type: 'pie', value: 0 }, { groups: ['Status'], values: [] });
  expect(thousands).toMatchObject({ kind: 'pie', slices: [{ name: 'Open', value: { n: 2340, text: '2,340' } }], description: 'Count of records by Status. 1 group. Largest: Open, 2,340.' });
});

test('two groupings: each farm unit a bar of its own value, stacked by day; the days are the series, in the order they are first met', () => {
  const m = chartModel(loadsResult, { type: 'bar', value: 1 }, twoNames);
  expect(m).toEqual({
    kind: 'bar', legend: true, whole: false, notes: [],
    groups: [{ name: 'North 40', value: { n: 150000.3, text: '150000.3' } }, { name: 'South 80', value: { n: 30999.5, text: '30999.5' } }],
    series: [
      { name: '2026-12-01', values: [{ n: 99000.3, text: '99000.3' }, null] },
      { name: '2026-12-03', values: [{ n: 51000, text: '51000' }, null] },
      { name: '2026-12-02', values: [null, { n: 30999.5, text: '30999.5' }] },
    ],
    description: 'Sum of Net weight by Farm unit and Date. 2 groups. Largest: North 40, 150000.3.',
  });
});

test('a line leaves a gap where a group has no value: nothing is drawn as zero', () => {
  const months = result([group('October 2026', 2, ['10']), group('November 2026', 1, [null]), group('December 2026', 3, ['0'])]);
  const m = chartModel(months, { type: 'line', value: 1 }, { groups: ['Date'], values: ['Average of Net weight'] });
  expect(m).toMatchObject({ kind: 'line', series: [{ name: 'Average of Net weight', values: [{ n: 10, text: '10' }, null, { n: 0, text: '0' }] }] });
});

test('a pie: each group a slice; a value below zero, nothing above zero, and no value at all draw nothing and say why', () => {
  expect(chartModel(loadsByUnitResult, { type: 'pie', value: 1 }, names)).toEqual({
    kind: 'pie', notes: [], slices: [{ name: 'North 40', value: { n: 150000.3, text: '150000.3' } }, { name: 'South 80', value: { n: 30999.5, text: '30999.5' } }],
    description: 'Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.' });
  const pie = (values: (string | null)[]) => chartModel(result(values.map((v, i) => group(`G${i}`, 1, [v]))), { type: 'pie', value: 1 }, names);
  expect(pie(['5', '-0.01'])).toEqual({ kind: 'none', reason: "A pie chart can't show a value below zero, so the chart is not drawn. The table has every value." });
  expect(pie(['0', '0'])).toEqual({ kind: 'none', reason: 'Every value is zero, so there is no pie to draw.' });
  expect(pie([null, null])).toEqual({ kind: 'none', reason: 'None of the groups has a value to draw.' });
  // A group with no value has no slice; the others are drawn.
  expect(pie(['5', null, '0'])).toMatchObject({ kind: 'pie', slices: [{ name: 'G0' }, { name: 'G2' }] });
});

test('a cut-off summary draws no chart and says to narrow the filter; a summary with no groups draws nothing and says nothing', () => {
  expect(chartModel({ ...loadsByUnitResult, truncated: true }, { type: 'bar', value: 1 }, names))
    .toEqual({ kind: 'none', reason: 'This summary has more than 1,000 groups, so its chart is not drawn. Narrow the filter first.' });
  expect(chartModel(result([]), { type: 'bar', value: 0 }, names)).toEqual({ kind: 'none', reason: null });
  expect(chartModel(result([group('A', 1, [null])]), { type: 'bar', value: 1 }, names)).toEqual({ kind: 'none', reason: CHART_MESSAGES.nothing });
});

test('at most 50 groups are drawn, the first 50 in the summary\'s order, and the chart says so; the description counts them all', () => {
  const fifty = chartModel(manyGroups(50), { type: 'bar', value: 1 }, names);
  expect(fifty.kind === 'bar' && [fifty.groups.length, fifty.notes]).toEqual([50, []]);
  const more = chartModel(manyGroups(51), { type: 'line', value: 1 }, names);
  expect(more.kind === 'line' && [more.groups.length, more.groups.at(-1)!.name, more.notes, more.description])
    .toEqual([50, 'G50', ['Showing the first 50 groups in the chart. The table has them all.'], 'Sum of Net weight by Farm unit. 51 groups. Largest: G51, 51.']);
});

test('more than 8 slices: the 7 largest as themselves in the summary\'s order, the rest as Other with no number of its own', () => {
  expect(chartModel(manyGroups(8), { type: 'pie', value: 1 }, names)).toMatchObject({ kind: 'pie', notes: [] });
  const m = chartModel(manyGroups(12), { type: 'pie', value: 1 }, names);
  expect(m.kind === 'pie' && [m.slices.map((s) => s.name), m.slices.at(-1)!.value, m.notes]).toEqual([
    ['G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'Other'], { n: 15, text: null },
    ['The 7 largest are drawn as themselves and the other 5 together as Other. The table has them all.']]);
  expect(otherText(1)).toBe('The 7 largest are drawn as themselves and the other 1 together as Other. The table has them all.');
});

/** `units` farm units, each with the same `crops` second-level groups; crop c of every unit has the value c. */
const stacked = (units: number, crops: number): SummaryResult => result(Array.from({ length: units }, (_, u) =>
  group(`U${u + 1}`, crops, [String((crops * (crops + 1)) / 2)], Array.from({ length: crops }, (_, c) => group(`C${c + 1}`, 1, [String(c + 1)])))));

test('more than 8 series: a bar keeps the 7 largest and stacks the rest as Other; a line draws the first 8 and says so', () => {
  const bar = chartModel(stacked(2, 10), { type: 'bar', value: 1 }, twoNames);
  expect(bar.kind === 'bar' && [bar.series.map((s) => s.name), bar.series.at(-1)!.values, bar.notes]).toEqual([
    ['C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'Other'], [{ n: 6, text: null }, { n: 6, text: null }],
    ['The 7 largest are drawn as themselves and the other 3 together as Other. The table has them all.']]);
  const line = chartModel(stacked(2, 10), { type: 'line', value: 1 }, twoNames);
  expect(line.kind === 'line' && [line.series.map((s) => s.name), line.notes]).toEqual([
    ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8'], ['Showing the first 8 lines in the chart. The table has them all.']]);
  const eight = chartModel(stacked(2, 8), { type: 'bar', value: 1 }, twoNames);
  expect(eight.kind === 'bar' && [eight.series.length, eight.notes]).toEqual([8, []]);
});

test('second-level groups with the same name under two units are one series; an empty one and one named null are two', () => {
  const r = result([
    group('North 40', 2, ['3'], [{ value: null, label: '(empty)', count: 1, values: ['1'], groups: null }, { value: 'null', label: 'null', count: 1, values: ['2'], groups: null }]),
    group('South 80', 1, ['4'], [{ value: null, label: '(empty)', count: 1, values: ['4'], groups: null }]),
  ]);
  const m = chartModel(r, { type: 'bar', value: 1 }, twoNames);
  expect(m.kind === 'bar' && m.series.map((s) => [s.name, s.values.map((v) => v?.text ?? null)])).toEqual([['(empty)', ['1', '4']], ['null', ['2', null]]]);
});

test('a value places its drawing by the number its text is nearest to, however large; text that is not a number has no place', () => {
  expect([chartNumber('44000000530810539.62'), chartNumber('-0.000001'), chartNumber('0'), chartNumber('1250.50')]).toEqual([44000000530810536, -0.000001, 0, 1250.5]);
  expect([null, '', 'NaN', 'Infinity', '1e5', '0x10', '1,250', ' 5', '5.'].map(chartNumber)).toEqual([null, null, null, null, null, null, null, null, null]);
});

test('ticks are 1, 2 or 5 times a power of ten apart, start from zero, hold every value, and are written in plain grouped digits', () => {
  const texts = (values: number[], whole = false) => scaleFor(values, whole).ticks.map((t) => t.text);
  expect(texts([150000.3, 30999.5])).toEqual(['0', '50,000', '100,000', '150,000', '200,000']);
  expect(texts([44000000530810539.62])).toEqual(['0', '20,000,000,000,000,000', '40,000,000,000,000,000', '60,000,000,000,000,000']);
  expect(texts([0.0005, 0.0001])).toEqual(['0', '0.0002', '0.0004', '0.0006']);
  expect(texts([-30, 50])).toEqual(['-40', '-20', '0', '20', '40', '60']);
  expect(texts([-0.000001])).toEqual(['-0.000001', '-0.0000005', '0']);
  expect(texts([1000])).toEqual(['0', '500', '1,000']);
  expect(texts([0])).toEqual(['0', '0.5', '1']);
  // A count stays on whole numbers.
  expect(texts([1], true)).toEqual(['0', '1']);
  expect(texts([3, 1], true)).toEqual(['0', '1', '2', '3']);
  for (const values of [[150000.3], [44000000530810539.62], [-30, 50], [1e-6], [7], [999999999999999.999999 * 50000]]) {
    const s = scaleFor(values, false);
    expect(s.ticks.length).toBeLessThanOrEqual(7);
    expect([s.lo <= Math.min(0, ...values), s.hi >= Math.max(0, ...values), s.ticks.every((t) => Number.isFinite(t.n) && !/[eE]|NaN|Infinity/.test(t.text))]).toEqual([true, true, true]);
  }
  expect([tickText(5, 3), tickText(-25, -1), tickText(12, -4), tickText(0, 9), tickText(1, 20)]).toEqual(['5,000', '-2.5', '0.0012', '0', '100,000,000,000,000,000,000']);
});

test('a name too long for its room is cut with an ellipsis', () => {
  expect([fitText('North 40', 70), fitText('North 40 and the lower meadow', 70), fitText('North 40', 10), fitText('🚜🚜🚜🚜', 21)]).toEqual(['North 40', 'North 40 …', '', '🚜🚜…']);
});

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

test('the eight series colours each stand at least 3:1 against the page and against the paper a chart is drawn on', () => {
  expect(CHART_COLOURS.length).toBe(8);
  expect(new Set(CHART_COLOURS).size).toBe(8);
  for (const colour of CHART_COLOURS) {
    expect(contrast(colour, '#f2f4f6'), colour).toBeGreaterThanOrEqual(3);
    expect(contrast(colour, '#ffffff'), colour).toBeGreaterThanOrEqual(3);
  }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- chartModel`
Expected: FAIL, cannot find module `./chartModel`.

- [ ] **Step 3: Write `chartModel.ts`**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: what a chart draws of a summary's result: its groups, its lines or slices, a scale of round ticks, and words that describe it"
```

---

### Task 4: The chart drawings

**Files:**
- Create: `web/src/reports/Charts.tsx`, `web/src/reports/Charts.test.tsx`
- Modify: `web/src/styles.css` (the rules under Step 3)
- Test: `web/src/reports/Charts.test.tsx`

**Interfaces:**
- Consumes: `ChartModel`, `ChartGroup`, `ChartSeries`, `CHART_COLOURS`, `CHART_FONT`, `scaleFor`, `textWidth`, `fitText` (Task 3); `REPORT_LIMITS.chartAcross` (Task 2).
- Produces:

```tsx
// web/src/reports/Charts.tsx
/** The shape of each series' marker on a line chart, by its place: lines are told apart without their colours. */
export const MARKERS = ['circle', 'square', 'triangle', 'diamond', 'triangle-down', 'plus', 'ring', 'box'] as const;
/** `narrow` draws for a phone or a tile: 328 units wide, bars lying down. */
export function ChartView({ model, name, narrow }: { model: ChartModel; name: string; narrow: boolean });
```

- `ChartView` draws nothing for `{ kind: 'none', reason: null }` and `<p class="chart-none">reason</p>` for any other `none`. Otherwise a `figure.chart` holding, in order: the `svg` (`role="img"`, `aria-labelledby` its `<title>` `<name>, bar chart` (or `line chart`, `pie chart`), `aria-describedby` its `<desc>` holding `model.description`, class `chart-svg`, `data-chart` the kind, `data-orient` `horizontal` or `vertical` for bars, `viewBox="0 0 <width> <height>"` with the same `width` and `height` attributes, `fontSize` 12); the legend when there is one (`ul.chart-legend`, an item for each series or slice: a 14 by 14 `svg` with `aria-hidden` holding a square of the item's colour, or for a line the series' marker, then the name, and for a pie slice with a text `<name>: <text>`); then each note as `p.chart-note`. Nothing in the figure is a link, a button or focusable.
- The width is 640 units, or 328 when `narrow`. Series `n` takes `CHART_COLOURS[n]`. Every coordinate is rounded to two decimals.
- Bars. Each group's values stack from zero: values above zero to one side in series order, values below zero to the other. The scale is `scaleFor` over every stack's two ends. Bars lie down (`horizontal`) when `narrow`, when there are more than `chartAcross` (12) groups, or when the widest tick's text plus 8 is more than a quarter of the width; else they stand (`vertical`).
  - Lying down: rows of 28 from y 4, each bar 18 tall at 5 below its row's top; the names' room is the widest name plus 8, at most 112 (`narrow`) or 200, each name `fitText`ed to that room less 8 and right-aligned 6 before the bars; when the widest value text plus 8 is at most two fifths of the width that much is kept at the right for the values, each group's own value text right-aligned 2 before the edge (`text.chart-value`), otherwise no value is drawn; the bars run in what is left, less 4; the height is the rows plus 28. Ticks are lines down the rows (`line.chart-grid`, and `line.chart-zero` at zero); their texts (`text.chart-tick`) sit 16 under the rows: all of them when the widest plus 8 fits between two ticks, else the first and the last when those two plus 8 fit the bars' width, else the last alone; the first is anchored at its start, the last at its end, the others at their middle.
  - Standing: height 320; 18 at the top and 28 at the bottom are kept clear; the ticks' room at the left is the widest tick text plus 8, each tick a line across with its text right-aligned 6 before the bars; each group has an equal band, its bar 70% of the band and at most 72 wide; the group's own value text sits 4 above its stack (14 below it for a group with only values below zero) when the text is at most the band less 4 wide; the name sits 8 above the bottom, `fitText`ed to the band less 6.
  - Each part of a stack is `rect.chart-bar` with `data-group` and `data-series` (their places from 0).
- Lines. Height 240 (`narrow`) or 320. The scale is `scaleFor` over every value. Tick texts sit at the left in their own room (the widest plus 8); when that is more than two fifths of the width they sit inside the drawing instead, 4 from the left and 4 above their lines. The groups are spread evenly from 8 past the ticks' room to 12 before the right edge (a single group in the middle). A group's name is drawn for every `k`th group, where `k` is the smallest whole number that keeps names of up to 98 units (fourteen characters, the longest month with its year) plus 8 apart; each is `fitText`ed to 98, the first anchored at its start, the last at its end. Each series is one `path.chart-line` (`data-series`, stroke its colour, 2 wide, no fill) whose strokes run through neighbouring groups that have values and break where one has none, and a marker (`.chart-marker`, `data-shape` from `MARKERS` by the series' place) at every value, so a value with no neighbour is still seen.
- Pie. A circle of radius 100 (`narrow`) or 120, centred, 4 from the top; slices from twelve o'clock clockwise in the model's order, each `path.chart-slice` (`data-series`), a slice of the whole pie a `circle.chart-slice`, a slice of nothing not drawn (its legend entry stays).

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/reports/Charts.test.tsx
import { render, screen } from '@testing-library/react';
import type { SummaryGroup, SummaryResult } from '@shortline/shared';
import { ChartView, MARKERS } from './Charts';
import { CHART_COLOURS, chartModel, type ChartModel } from './chartModel';
import { loadsByUnitResult, loadsResult, manyGroups } from './fixtures';

const NAME = 'Loads this month by farm unit';
const names = { groups: ['Farm unit'], values: ['Sum of Net weight', 'Average of Net weight'] };
const twoNames = { ...names, groups: ['Farm unit', 'Date'] };
const draw = (model: ChartModel, narrow = false) => render(<ChartView model={model} name={NAME} narrow={narrow} />).container;
const texts = (root: Element, selector: string) => Array.from(root.querySelectorAll(selector)).map((e) => e.textContent);
const num = (el: Element, attr: string) => Number(el.getAttribute(attr));
const group = (label: string, count: number, values: (string | null)[], groups: SummaryGroup[] | null = null): SummaryGroup =>
  ({ value: label, label, count, values, groups });
const result = (groups: SummaryGroup[]): SummaryResult => ({ kind: 'summary', truncated: false, total: { count: 0, values: [] }, groups });
/** Nothing in a drawing may be a number that could not be worked out. */
const sound = (root: Element) => expect(root.innerHTML).not.toMatch(/NaN|Infinity|undefined/);

test('a bar chart on a desktop: one image with a name and a description in words, a bar for each farm unit with its value, and round ticks', () => {
  const root = draw(chartModel(loadsByUnitResult, { type: 'bar', value: 1 }, names));
  const img = screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
  expect(img).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
  expect([img.getAttribute('data-orient'), img.getAttribute('viewBox')]).toEqual(['vertical', '0 0 640 320']);
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(bars.map((b) => [b.getAttribute('data-group'), b.getAttribute('fill')])).toEqual([['0', CHART_COLOURS[0]], ['1', CHART_COLOURS[0]]]);
  // Each bar is as tall as its value is large, and both stand on the zero line.
  expect(num(bars[0]!, 'height') / num(bars[1]!, 'height')).toBeCloseTo(150000.3 / 30999.5, 1);
  const zero = num(root.querySelector('.chart-zero')!, 'y1');
  for (const bar of bars) expect(num(bar, 'y') + num(bar, 'height')).toBeCloseTo(zero, 1);
  expect(texts(root, '.chart-value')).toEqual(['150000.3', '30999.5']);
  expect(texts(root, '.chart-name')).toEqual(['North 40', 'South 80']);
  expect(texts(root, '.chart-tick')).toEqual(['0', '50,000', '100,000', '150,000', '200,000']);
  expect(root.querySelector('.chart-legend')).toBeNull();
  // One image: nothing inside it, or beside it, takes focus.
  expect(root.querySelectorAll('a, button, [tabindex]').length).toBe(0);
  sound(root);
});

test('on a phone the bars lie down in 328 units: each name beside its bar, cut with an ellipsis when long, each value in its own place at the right', () => {
  const long = result([group('North 40 and the lower meadow', 3, ['150000.3']), group('South 80', 1, ['30999.5'])]);
  const root = draw(chartModel(long, { type: 'bar', value: 1 }, names), true);
  const img = screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
  expect([img.getAttribute('data-orient'), img.getAttribute('viewBox'), img.getAttribute('width')]).toEqual(['horizontal', '0 0 328 84', '328']);
  expect(texts(root, '.chart-name')).toEqual(['North 40 and …', 'South 80']);
  expect(texts(root, '.chart-value')).toEqual(['150000.3', '30999.5']);
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(num(bars[0]!, 'width') / num(bars[1]!, 'width')).toBeCloseTo(150000.3 / 30999.5, 1);
  // Nothing is drawn past the drawing's edge, and no bar runs under the values.
  for (const bar of bars) expect(num(bar, 'x') + num(bar, 'width')).toBeLessThanOrEqual(328 - 64);
  for (const t of root.querySelectorAll('text')) expect(num(t, 'x')).toBeLessThanOrEqual(328);
  sound(root);
});

test('more than 12 groups lie down on a desktop too', () => {
  const twelve = draw(chartModel(manyGroups(12), { type: 'bar', value: 1 }, names));
  expect(twelve.querySelector('svg')!.getAttribute('data-orient')).toBe('vertical');
  const thirteen = draw(chartModel(manyGroups(13), { type: 'bar', value: 1 }, names));
  expect([thirteen.querySelector('svg')!.getAttribute('data-orient'), thirteen.querySelectorAll('.chart-bar').length]).toEqual(['horizontal', 13]);
});

test('two groupings: each unit\'s bar is stacked by day, each day its own colour and its name in the legend, and the bar carries the unit\'s own value', () => {
  const root = draw(chartModel(loadsResult, { type: 'bar', value: 1 }, twoNames), true);
  const bars = Array.from(root.querySelectorAll('.chart-bar'));
  expect(bars.map((b) => [b.getAttribute('data-group'), b.getAttribute('data-series'), b.getAttribute('fill')]))
    .toEqual([['0', '0', CHART_COLOURS[0]], ['0', '1', CHART_COLOURS[1]], ['1', '2', CHART_COLOURS[2]]]);
  // The second day starts where the first ends.
  expect(num(bars[1]!, 'x')).toBeCloseTo(num(bars[0]!, 'x') + num(bars[0]!, 'width'), 1);
  expect(texts(root, '.chart-legend li')).toEqual(['2026-12-01', '2026-12-03', '2026-12-02']);
  expect(texts(root, '.chart-value')).toEqual(['150000.3', '30999.5']);
  sound(root);
});

test('a value of seventeen digits draws: plain grouped ticks, no number that could not be worked out, and the value itself where it has room', () => {
  const huge = result([group('North 40', 1, ['44000000530810539.62']), group('South 80', 1, ['0.000001'])]);
  const wide = draw(chartModel(huge, { type: 'bar', value: 1 }, names));
  // Ticks this wide would take the left of a standing chart, so the bars lie down.
  expect(wide.querySelector('svg')!.getAttribute('data-orient')).toBe('horizontal');
  expect(texts(wide, '.chart-value')).toEqual(['44000000530810539.62', '0.000001']);
  expect(texts(wide, '.chart-tick')).toEqual(['0', '60,000,000,000,000,000']);
  sound(wide);
  const phone = draw(chartModel(huge, { type: 'bar', value: 1 }, names), true);
  // On a phone the values have no room beside the bars: they are left out, never cut or rounded.
  expect(texts(phone, '.chart-value')).toEqual([]);
  expect(texts(phone, '.chart-tick')).toEqual(['0', '60,000,000,000,000,000']);
  for (const bar of phone.querySelectorAll('.chart-bar')) expect(num(bar, 'x') + num(bar, 'width')).toBeLessThanOrEqual(328);
  sound(phone);
  const line = draw(chartModel(huge, { type: 'line', value: 1 }, names), true);
  expect(texts(line, '.chart-tick')).toEqual(['0', '20,000,000,000,000,000', '40,000,000,000,000,000', '60,000,000,000,000,000']);
  sound(line);
});

test('values below zero are drawn on the other side of the zero line', () => {
  const mixed = result([group('Gain', 1, ['50']), group('Loss', 1, ['-30'])]);
  const root = draw(chartModel(mixed, { type: 'bar', value: 1 }, names));
  const zero = num(root.querySelector('.chart-zero')!, 'y1');
  const [gain, loss] = Array.from(root.querySelectorAll('.chart-bar'));
  expect(num(gain!, 'y') + num(gain!, 'height')).toBeCloseTo(zero, 1);
  expect(num(loss!, 'y')).toBeCloseTo(zero, 1);
  expect(texts(root, '.chart-tick')).toEqual(['-40', '-20', '0', '20', '40', '60']);
  sound(root);
});

test('a line chart: a group with no value leaves a gap, a lone point is still marked, and each line has its own marker and its name in the legend', () => {
  const months = result([
    group('October 2026', 2, ['30'], [group('North 40', 1, ['10']), group('South 80', 1, ['20'])]),
    group('November 2026', 1, ['5'], [group('South 80', 1, ['5'])]),
    group('December 2026', 2, ['30'], [group('North 40', 1, ['12']), group('South 80', 1, ['18'])]),
  ]);
  const root = draw(chartModel(months, { type: 'line', value: 1 }, { groups: ['Date', 'Farm unit'], values: ['Sum of Net weight'] }));
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, line chart' }))
    .toHaveAccessibleDescription('Sum of Net weight by Date and Farm unit. 3 groups. Largest: October 2026, 30.');
  const paths = Array.from(root.querySelectorAll('.chart-line'));
  // North 40 has no November: two strokes of one point each. South 80 is one stroke through all three months.
  expect(paths.map((p) => (p.getAttribute('d')!.match(/M/g) ?? []).length)).toEqual([2, 1]);
  expect(paths.map((p) => (p.getAttribute('d')!.match(/L/g) ?? []).length)).toEqual([0, 2]);
  const shapes = Array.from(root.querySelectorAll('svg[role="img"] .chart-marker')).map((m) => m.getAttribute('data-shape'));
  expect(shapes).toEqual(['circle', 'circle', 'square', 'square', 'square']);
  expect(texts(root, '.chart-legend li')).toEqual(['North 40', 'South 80']);
  expect(Array.from(root.querySelectorAll('.chart-legend .chart-marker')).map((m) => m.getAttribute('data-shape'))).toEqual(['circle', 'square']);
  expect(texts(root, '.chart-name')).toEqual(['October 2026', 'November 2026', 'December 2026']);
  expect(new Set(MARKERS).size).toBe(8);
  sound(root);
});

test('a line chart of 50 days on a phone names only the days it has room for', () => {
  const root = draw(chartModel(manyGroups(50), { type: 'line', value: 1 }, names), true);
  const shown = texts(root, '.chart-name');
  expect(shown.length).toBeLessThan(50);
  expect(shown[0]).toBe('G1');
  expect(root.querySelectorAll('svg[role="img"] .chart-marker').length).toBe(50);
  sound(root);
});

test('a pie: a slice for each group, named with its value in the legend; a single group is a whole circle', () => {
  const root = draw(chartModel(loadsByUnitResult, { type: 'pie', value: 1 }, names), true);
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, pie chart' })).toBeInTheDocument();
  expect(Array.from(root.querySelectorAll('.chart-slice')).map((s) => [s.tagName, s.getAttribute('fill')])).toEqual([['path', CHART_COLOURS[0]], ['path', CHART_COLOURS[1]]]);
  expect(texts(root, '.chart-legend li')).toEqual(['North 40: 150000.3', 'South 80: 30999.5']);
  sound(root);
  const one = draw(chartModel(result([group('North 40', 3, ['150000.3']), group('South 80', 1, ['0'])]), { type: 'pie', value: 1 }, names));
  expect(Array.from(one.querySelectorAll('.chart-slice')).map((s) => s.tagName)).toEqual(['circle']);
  expect(texts(one, '.chart-legend li')).toEqual(['North 40: 150000.3', 'South 80: 0']);
  sound(one);
});

test('Other is named in the legend with no number, and what the chart left out is said under it', () => {
  const root = draw(chartModel(manyGroups(12), { type: 'pie', value: 1 }, names));
  expect(texts(root, '.chart-legend li').at(-1)).toBe('Other');
  expect(texts(root, '.chart-note')).toEqual(['The 7 largest are drawn as themselves and the other 5 together as Other. The table has them all.']);
});

test('a chart that cannot be drawn says why in words and draws no image; a summary with no groups draws nothing at all', () => {
  const root = draw(chartModel(result([group('A', 1, ['5']), group('B', 1, ['-1'])]), { type: 'pie', value: 1 }, names));
  expect(root.textContent).toBe("A pie chart can't show a value below zero, so the chart is not drawn. The table has every value.");
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(draw(chartModel(result([]), { type: 'bar', value: 0 }, names)).innerHTML).toBe('');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- Charts.test`
Expected: FAIL, cannot find module `./Charts`.

- [ ] **Step 3: Write `Charts.tsx` and the styles**

```css
/* web/src/styles.css (added) */
/* A chart: one drawing in a paper box, never wider than its own units or than the box it is in, so it fits a phone
   without scrolling sideways; its legend and what it left out beneath it. */
.chart { margin: 0 0 16px; padding: 12px; min-width: 0; background: var(--paper); border: 2px solid var(--line); border-radius: 8px; }
.chart-svg { display: block; max-width: 100%; height: auto; font-family: inherit; }
.chart-svg text { fill: var(--ink); }
.chart-svg .chart-tick { fill: var(--muted); }
.chart-svg .chart-value { font-weight: 600; }
.chart-grid { stroke: var(--line); stroke-width: 1; opacity: 0.4; }
.chart-zero { stroke: var(--ink); stroke-width: 1.5; }
.chart-slice { stroke: var(--paper); stroke-width: 1.5; }
.chart-legend { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 16px; }
.chart-legend li { display: flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.chart-legend svg { flex: none; }
.chart-note, .chart-none, .chart-words { margin: 8px 0 0; color: var(--muted); overflow-wrap: anywhere; }
.chart-none { margin: 0 0 16px; padding: 12px; background: var(--paper); border: 2px solid var(--line); border-radius: 8px; }
```

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS. Nothing draws a chart on a page yet, so the browser tests are unchanged and are not run for this task.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: bar, line and pie charts drawn as one described image, lying down on a phone"
```

---

### Task 5: Charts on the report page and in the designer

**Files:**
- Modify: `web/src/reports/ReportResult.tsx` (`ReportResultView`), `web/src/reports/ReportDesigner.tsx` (the design's chart, `bodyOf`, `startingDesign`, `PART_KEY`, the `Chart` part)
- Test: `web/src/reports/ReportPage.test.tsx`, `web/src/reports/ReportDesigner.test.tsx`

**Interfaces:**
- Consumes: `ChartView` (Task 4); `chartModel` (Task 3); `CHART_TYPES`, `CHART_NAMES`, `COUNT_NAME`, `REPORT_MESSAGES.chartValue` (Task 2); `usePhone`; the designer's `Design`, `Keyed`, `change`, `holdProps`, `Describe`, `fieldName` (as built).
- Produces:
  - `ReportResultView` (signature unchanged): for a summary whose `body.chart` is set it draws `<ChartView model={chartModel(result, body.chart, { groups, values })} name={name ?? table.name} narrow={usePhone()} />` and then the `SummaryResultView` it draws today, with the same group and value names for both. A summary with no chart, and a list, are drawn as today. So the report page and the designer's preview both show the chart above the table, from the one result.
  - The designer's `Design` gains `chart: { type: ChartType | null; valueKey: number | null }`: `type` null is `Table only`; `valueKey` null is the count, otherwise the `key` of the line in `values` the chart shows, so the choice stays with its line while lines before it are removed. A new design starts `{ type: null, valueKey: null }`. A stored summary's chart opens as its type and the key of its `value`th line (the count for 0; a key no line has, `-1`, when the summary has no such value).
  - `bodyOf`: a summary's body carries `chart: { type, value }` when `type` is set, `value` being 0 for the count, the line's place from 1, or `-1` when no line has the key (which `checkReport` refuses with `chartValue`, so the part says to choose again and nothing is sent). A list's body never carries a chart, and switching the kind keeps the choice in the design.
  - The part, after `Values`, for a summary: a `fieldset.design-part` with `data-place="chart"` and the legend `Chart`, holding in a `div.line-body`: `Show as` (a select: `Table only`, then `CHART_NAMES` in `CHART_TYPES` order) and, when a chart is chosen, `Chart shows` (a select: an empty first option only while the chosen line is gone, then `Count of records`, then each value line as `<Sum|Average|Smallest|Largest> of <field>`); then the part's message (`shownProblems.chart`) as `p.field-error`. The fieldset is described by the message; `Chart shows` carries `aria-describedby` and `aria-invalid` for `REPORT_MESSAGES.chartValue`, `Show as` for any other chart message. Both selects are held with `holdProps` while a save is out, and every change goes through `change`.
  - `PART_KEY` gains `chart`, so a server message under `chart` is drawn under the part, said beside `Save` as `Chart: <message>.`, and `placeControl('chart')` (the part's first control) takes focus.

- [ ] **Step 1: Write the failing tests**

In `web/src/reports/ReportPage.test.tsx` the type import gains `ReportChart`, the names imported from `'./fixtures'` gain `loadsByUnit, loadsByUnitResult, loadsByUnitView`, and this is added at the end:

```tsx
// web/src/reports/ReportPage.test.tsx (added)
describe('a summary shown as a chart', () => {
  const charted = (result: SummaryResult, chart: ReportChart = { type: 'bar', value: 1 }) => mockApi({ 'GET /api/me': { body: owner },
    'GET /api/reports/rp3': { body: { ...loadsByUnitView, report: { ...loadsByUnit, chart } } }, 'GET /api/reports/rp3/run': { body: result } });

  test('the chart is drawn above the table from the one run, named by the report and described in words; the table beneath is whole', async () => {
    charted(loadsByUnitResult);
    renderApp(<App />, '/reports/rp3');
    const chart = await screen.findByRole('img', { name: 'Loads this month by farm unit, bar chart' });
    expect(chart).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
    expect(chart).toHaveAttribute('data-orient', 'vertical');
    const table = screen.getByRole('table', { name: 'Loads this month by farm unit' });
    expect(chart.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rowTexts(table)).toEqual([
      ['Farm unit', 'Count', 'Sum of Net weight', 'Average of Net weight'],
      ['North 40', '3', '150000.3', '50000.1'], ['South 80', '1', '30999.5', '30999.5'], ['Total', '4', '180999.8', '45249.95']]);
    // The chart asks the server for nothing: the report was read once and run once.
    expect(fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/reports/'))).toEqual(['/api/reports/rp3', '/api/reports/rp3/run?page=1']);
  });

  test('a summary with no chart draws none', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult } });
    renderApp(<App />, '/reports/rp2');
    await screen.findByRole('table');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  test('a pie with a value below zero is not drawn and says why; the table is as it was', async () => {
    charted({ ...loadsByUnitResult, groups: [loadsByUnitResult.groups[0]!, { ...loadsByUnitResult.groups[1]!, values: ['-5', '-5'] }] }, { type: 'pie', value: 1 });
    renderApp(<App />, '/reports/rp3');
    const table = await screen.findByRole('table');
    expect(screen.getByText("A pie chart can't show a value below zero, so the chart is not drawn. The table has every value.")).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(rowTexts(table)[2]).toEqual(['South 80', '1', '-5', '-5']);
  });

  test('a cut-off summary draws no chart and says the filter must be narrowed first, with the table and its own cut-off line', async () => {
    charted({ ...loadsByUnitResult, truncated: true });
    renderApp(<App />, '/reports/rp3');
    await screen.findByRole('table');
    expect(screen.getByText('This summary has more than 1,000 groups, so its chart is not drawn. Narrow the filter first.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getAllByRole('status').map((el) => el.textContent)).toContain('Showing the first 1,000 groups. Narrow the filter to see the rest.');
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

    test('the bars lie down in a drawing 328 units wide, and the table is still beneath', async () => {
      charted(loadsByUnitResult);
      renderApp(<App />, '/reports/rp3');
      const chart = await screen.findByRole('img', { name: 'Loads this month by farm unit, bar chart' });
      expect([chart.getAttribute('data-orient'), chart.getAttribute('width')]).toEqual(['horizontal', '328']);
      expect(screen.getByRole('table', { name: 'Loads this month by farm unit' })).toBeInTheDocument();
    });
  });
});
```

In `web/src/reports/ReportDesigner.test.tsx` the names imported from `'./fixtures'` gain `loadsByUnit, loadsByUnitResult, loadsByUnitView`, and this is added at the end:

```tsx
// web/src/reports/ReportDesigner.test.tsx (added)
describe('a summary shown as a chart', () => {
  const loadsBase = { 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: appTables }, 'GET /api/reports/rp2': { body: loadsView },
    'GET /api/reports/rp2/run': { body: loadsResult }, 'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult } };
  const chartPart = () => group('Chart');
  const showAs = () => within(chartPart()).getByLabelText('Show as');
  const chartShows = () => within(chartPart()).getByLabelText('Chart shows');

  test('Show as and Chart shows: a chart that does not fit the summary is marked under Chart, and the chart that fits is sent with the report', async () => {
    mockApi({ ...loadsBase, 'PATCH /api/reports/rp2': { body: loadsThisMonth } });
    renderApp(<App />, '/reports/rp2/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    expect(Array.from((showAs() as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Table only', 'Bar chart', 'Line chart', 'Pie chart']);
    expect(showAs()).toHaveValue('');
    expect(within(chartPart()).queryByLabelText('Chart shows')).not.toBeInTheDocument();
    await user.selectOptions(showAs(), 'Bar chart');
    expect(Array.from((chartShows() as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Count of records', 'Sum of Net weight', 'Average of Net weight']);
    expect(chartShows()).toHaveValue('count');
    // A stack of averages adds up to nothing: said under Chart, tied to Show as, and Save says a part needs fixing.
    await user.selectOptions(chartShows(), 'Average of Net weight');
    expect(within(chartPart()).getByText('With two groupings a bar chart can show the count or a sum')).toBeInTheDocument();
    expect(showAs()).toHaveAccessibleDescription('With two groupings a bar chart can show the count or a sum');
    expect(showAs()).toBeInvalid();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(announced()).toContain('Fix the parts marked above.');
    await user.selectOptions(chartShows(), 'Sum of Net weight');
    expect(showAs()).toBeValid();
    await user.selectOptions(showAs(), 'Pie chart');
    expect(within(chartPart()).getByText('A pie chart needs a summary with one grouping')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove grouping 2' }));
    expect(within(chartPart()).queryByText('A pie chart needs a summary with one grouping')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]).toMatchObject({ kind: 'summary', groups: [{ fieldId: 'f_unit', bucket: null, dir: 'asc' }], chart: { type: 'pie', value: 1 } });
  });

  test('a stored chart opens as saved, the preview draws it above the table, and Table only takes it off what is sent', async () => {
    mockApi({ ...loadsBase, 'POST /api/tables/t12/reports/preview': { body: loadsByUnitResult }, 'PATCH /api/reports/rp3': { body: loadsByUnit } });
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    expect(showAs()).toHaveValue('bar');
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('Sum of Net weight');
    const preview = screen.getByRole('region', { name: 'Preview' });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    const chart = await within(preview).findByRole('img', { name: 'Loads, bar chart' });
    expect(chart).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
    expect(chart.compareDocumentPosition(within(preview).getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sent('POST', '/api/tables/t12/reports/preview')[0]).toMatchObject({ chart: { type: 'bar', value: 1 } });
    // Another kind of chart is a change to the design: the preview stays as it was run and says so.
    await user.selectOptions(showAs(), 'Line chart');
    expect(announced()).toContain(PREVIEW_STALE);
    expect(within(preview).getByRole('img', { name: 'Loads, bar chart' })).toBeInTheDocument();
    await user.selectOptions(showAs(), 'Table only');
    expect(within(chartPart()).queryByLabelText('Chart shows')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(Object.hasOwn(sent('PATCH')[0], 'chart')).toBe(false);
  });

  test('the chart keeps the value it shows while a line before it is removed; when its own line is removed the part asks what the chart shows', async () => {
    mockApi({ ...loadsBase, 'PATCH /api/reports/rp2': { body: loadsThisMonth } });
    renderApp(<App />, '/reports/rp2/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    await user.selectOptions(showAs(), 'Line chart');
    await user.selectOptions(chartShows(), 'Average of Net weight');
    await user.click(screen.getByRole('button', { name: 'Remove value 1' }));
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('Average of Net weight');
    await user.click(screen.getByRole('button', { name: 'Remove value 1' }));
    expect(within(chartPart()).getByText('Choose what the chart shows')).toBeInTheDocument();
    expect(chartShows()).toHaveAccessibleDescription('Choose what the chart shows');
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    // A value added now is not the one the chart showed.
    await user.click(screen.getByRole('button', { name: 'Add value' }));
    expect(within(chartPart()).getByText('Choose what the chart shows')).toBeInTheDocument();
    await user.selectOptions(chartShows(), 'Sum of Gross');
    expect(within(chartPart()).queryByText('Choose what the chart shows')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]).toMatchObject({ values: [{ fieldId: 'f_gross', fn: 'sum' }], chart: { type: 'line', value: 1 } });
  });

  test('switching the kind to List keeps the chart choice and does not send it; Summary brings it back', async () => {
    mockApi({ ...loadsBase, 'POST /api/tables/t12/reports/preview': { body: loadsByUnitResult } });
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    await user.selectOptions(screen.getByLabelText('Kind'), 'List');
    expect(screen.queryByRole('group', { name: 'Chart' })).not.toBeInTheDocument();
    const preview = screen.getByRole('region', { name: 'Preview' });
    await user.click(within(preview).getByRole('button', { name: 'Preview' }));
    await vi.waitFor(() => expect(sent('POST', '/api/tables/t12/reports/preview')).toHaveLength(1));
    expect(Object.hasOwn(sent('POST', '/api/tables/t12/reports/preview')[0], 'chart')).toBe(false);
    await user.selectOptions(screen.getByLabelText('Kind'), 'Summary');
    expect(showAs()).toHaveValue('bar');
    expect((chartShows() as HTMLSelectElement).selectedOptions[0]!.text).toBe('Sum of Net weight');
  });

  test('a message from the server about the chart goes under Chart, is said beside Save and takes focus on Show as; while a save is out both lists are held', async () => {
    const refusal = { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { chart: 'A pie chart can show the count or a sum' } } } };
    const gate = { release: () => {} };
    fetchMock.mockResponse(async (req) => {
      const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
      if (key === 'PATCH /api/reports/rp3') {
        await new Promise<void>((resolve) => { gate.release = resolve; });
        return { status: 422, body: JSON.stringify(refusal.body) };
      }
      const hit = (loadsBase as Record<string, { body: unknown } | undefined>)[key];
      return hit ? JSON.stringify(hit.body) : { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
    });
    renderApp(<App />, '/reports/rp3/edit');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Edit Loads this month by farm unit' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(showAs()).toHaveAttribute('aria-disabled', 'true'));
    expect(chartShows()).toHaveAttribute('aria-disabled', 'true');
    await user.selectOptions(showAs(), 'Pie chart');
    expect(showAs()).toHaveValue('bar');
    await act(async () => { gate.release(); });
    expect(await within(chartPart()).findByText('A pie chart can show the count or a sum')).toBeInTheDocument();
    expect(announced()).toContain('Chart: A pie chart can show the count or a sum.');
    await vi.waitFor(() => expect(showAs()).toHaveFocus());
    expect(showAs()).not.toHaveAttribute('aria-disabled');
  });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- ReportPage.test ReportDesigner.test`
Expected: FAIL: no element with the role `img` and the name `Loads this month by farm unit, bar chart`; no group named `Chart`.

- [ ] **Step 3: Draw the chart in `ReportResultView`, and add the chart to the design and the `Chart` part to the designer**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, every earlier browser test included: no report in them has a chart, so their pages are unchanged.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a summary is shown as a chart above its table, chosen in the designer's Chart part"
```

---

### Task 6: A page of a chosen size, and the report's totals near the top

**Files:**
- Modify: `server/src/records/store.ts` (`reportPage`'s `size`), `server/src/reports/service.ts` (`runReport`, `runBody`), `server/src/reports/routes.ts` (`?size=`), `web/src/reports/api.ts` (`reportRunKey`, `reportRunPath`, `runReport`), `web/src/reports/ReportResult.tsx` (`ReportTotals`, `totalWords`), `web/src/reports/ReportPage.tsx`, `web/src/styles.css`
- Test: `server/test/report-page.test.ts`, `server/test/reports.routes.test.ts`, `web/src/reports/ReportPage.test.tsx`

**Interfaces:**
- Consumes: `REPORT_LIMITS.pageSize`, `REPORT_MESSAGES.size` (Task 2); `TOTAL_NAMES`, `FIELD_GONE_NAME`, `recordsText` (as built).
- Produces:

```ts
// server/src/records/store.ts
reportPage(ctx: AccessContext, table: TableDef, body: { filter: Filter } & ListParts, page: number, size?: number): Promise<ListResult>;
// server/src/reports/service.ts
export async function runReport(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, page: number, size?: number): Promise<ReportResult>;
// web/src/reports/api.ts
export const reportRunKey: (reportId: string, page: number, size?: number) => readonly ['report-run', string, number, number];   // size 100 when not given
export const reportRunPath: (reportId: string, page: number, size?: number) => string;                                            // `&size=` only when given
export const runReport: (reportId: string, page: number, size?: number) => Promise<ReportResult>;
// web/src/reports/ReportResult.tsx
/** `Sum of Cost 1550.6`; `Average of Cost —` when there was nothing to total. */
export const totalWords: (total: TotalValue, table: TableDef) => string;
export function ReportTotals({ table, result }: { table: TableDef; result: ReportResult });
```

- `reportPage`: `size` is `REPORT_LIMITS.pageSize` when not given; anything but a whole number from 1 to `pageSize` is `invalid` with `REPORT_MESSAGES.size`, checked beside the page number before any query. The size is the page's limit, its offset step, `pageSize` in the answer and what `pages` is worked out with, on a page past the last as well. The statements are the ones a page already sends, so their cut-off answer is unchanged.
- The route: `?size=` absent is the full page; otherwise 1 to 3 digits with a value from 1 to 100, else 422 `REPORT_MESSAGES.size`, judged before any query as `?page=` is. It is passed to `runReport`, which passes it to a list's page; a summary takes no notice. The preview route takes no size.
- `ReportTotals`: nothing when the report holds no record; otherwise `div.report-totals-block` with `p.report-count` (`2,340 records`, `1 record`; a summary's is its grand total's count) and, for a list with totals, `ul.report-totals` with one item for each total by `totalWords`. The report page draws it right after its range line, for the result it is showing; the totals at the end of a list stay as they are.

- [ ] **Step 1: Write the failing tests**

Added at the end of `server/test/report-page.test.ts`:

```ts
// server/test/report-page.test.ts (added)
test('a page of a chosen size: the first records in the report\'s order, with the whole count and totals; sizes outside 1 to 100 are refused', async () => {
  const w = await buildWorkshop(makeHarness);
  const machines = [w.m.jd.id, w.m.kubota.id];
  await plant(w, 12, (i) => ({ machine: machines[i % 2]!, status: 'Open', due: `2026-12-${String(12 - i).padStart(2, '0')}`, cost: '0.1' }));
  const body = list({ columns: [w.f.title, w.f.cost], sort: [{ fieldId: w.f.due, dir: 'asc' }], totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const first = await w.store.reportPage(w.ctx, w.workOrders, body, 1, 5);
  expect([titlesOf(first, w.f.title), first.total, first.page, first.pages, first.pageSize, first.totals[0]!.value])
    .toEqual([['WO 12', 'WO 11', 'WO 10', 'WO 9', 'WO 8'], 12, 1, 3, 5, '1.2']);
  const rest = [await w.store.reportPage(w.ctx, w.workOrders, body, 2, 5), await w.store.reportPage(w.ctx, w.workOrders, body, 3, 5)];
  expect(rest.map((r) => titlesOf(r, w.f.title))).toEqual([['WO 7', 'WO 6', 'WO 5', 'WO 4', 'WO 3'], ['WO 2', 'WO 1']]);
  // A page past the last is the last page of that size.
  expect((await w.store.reportPage(w.ctx, w.workOrders, body, 9, 5)).page).toBe(3);
  // A group cut by a small page still has its whole count and total.
  const grouped = await w.store.reportPage(w.ctx, w.workOrders, { ...body, groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } }, 1, 5);
  expect(grouped.groups!.map((g) => [g.label, g.count, g.totals[0]!.value, g.size])).toEqual([['JD 8245R', 6, '0.6', 5]]);
  // With no size given a page is the full 100.
  expect((await w.store.reportPage(w.ctx, w.workOrders, body, 1)).pageSize).toBe(100);
  expect([(await w.store.reportPage(w.ctx, w.workOrders, body, 1, 1)).records.length, (await w.store.reportPage(w.ctx, w.workOrders, body, 1, 100)).records.length]).toEqual([1, 12]);
  for (const size of [0, 101, -1, 2.5, Number.NaN]) {
    await expect(w.store.reportPage(w.ctx, w.workOrders, body, 1, size)).rejects.toMatchObject({ code: 'invalid', message: 'Choose a page size from 1 to 100' });
  }
});
```

Added at the end of `server/test/reports.routes.test.ts`:

```ts
// server/test/reports.routes.test.ts (added)
test('?size= gives a list page of 1 to 100 records, 100 when absent; anything else is refused before any query runs; a summary takes no notice of it', async () => {
  const s = await setup();
  for (const t of ['A', 'B', 'C']) await s.call('POST', `/api/tables/${s.orders}/records`, { values: { [s.title]: t, [s.status]: 'Open', [s.cost]: 1 } });
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const run = async (query: string) => (await s.call('GET', `/api/reports/${id}/run${query}`)).json() as ListResult;
  const two = await run('?size=2');
  expect([two.records.map((r) => r.values[s.title]), two.total, two.pages, two.pageSize, two.totals[0]!.value]).toEqual([['Leak', 'A'], 4, 2, 2, '3.1']);
  expect((await run('?size=2&page=2')).records.map((r) => r.values[s.title])).toEqual(['B', 'C']);
  expect([(await run('')).pageSize, (await run('?size=100')).pageSize, (await run('?size=001')).pageSize]).toEqual([100, 100, 1]);
  const refused = { error: { code: 'invalid', message: 'Choose a page size from 1 to 100' } };
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    for (const size of ['0', '101', '-1', '1.5', 'abc', '', '1&size=2', '1000', '%205', '1e1']) {
      query.mockClear();
      const res = await s.call('GET', `/api/reports/${id}/run?size=${size}`);
      expect([size, res.statusCode, res.json()]).toEqual([size, 422, refused]);
      expect([size, query.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('core.sessions'))]).toEqual([size, []]);
    }
  } finally {
    query.mockRestore();
  }
  const summary = { name: 'By status', kind: 'summary', filter: { match: 'all', conditions: [] }, groups: [{ fieldId: s.status, dir: 'asc' }], values: [] };
  const sid = (await s.call('POST', `/api/tables/${s.orders}/reports`, summary)).json().id as string;
  const summed = await s.call('GET', `/api/reports/${sid}/run?size=1`);
  expect([summed.statusCode, (summed.json() as SummaryResult).groups.map((g) => [g.label, g.count])]).toEqual([200, [['Open', 4], ['Done', 1]]]);
});
```

In `web/src/reports/ReportPage.test.tsx` the import from `@testing-library/react` gains `cleanup`, `import { reportRunKey, reportRunPath } from './api';` is added, this is added beside `runsAsked`:

```ts
/** The page's own status line (the range, or that it is loading); the export has a status line of its own. */
const rangeLine = () => document.querySelector('.report-range') as HTMLElement;
```

and this is added at the end:

```tsx
// web/src/reports/ReportPage.test.tsx (added)
describe('the report\'s totals near the top', () => {
  const block = () => document.querySelector('.report-totals-block');
  const lines = () => Array.from(block()!.querySelectorAll('p, li')).map((e) => e.textContent);

  test('a list: how many records it holds and each total by its words, above the records, with the total at the end still there', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, total: 2340, pages: 24,
      totals: [{ fieldId: 'f_cost', fn: 'sum', value: '1351.7' }, { fieldId: 'f_cost', fn: 'avg', value: null }] } } });
    renderApp(<App />, '/reports/rp1');
    const table = await screen.findByRole('table');
    expect(lines()).toEqual(['2,340 records', 'Sum of Cost 1351.7', 'Average of Cost —']);
    expect(block()!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rangeLine()).toHaveTextContent('1–100 of 2,340');
    expect(rowTexts(table).at(-1)).toEqual(['Total', '', '', 'Sum 1351.7Average —']);
  });

  test('a list with no totals says only how many records; one record is said as one', async () => {
    mockApi({ ...base, 'GET /api/reports/rp1/run': { body: { ...openPage1, records: [order(11, 'Belt', '2026-11-20', 1250.5)], groups: null, total: 1, pages: 1, totals: [] } } });
    renderApp(<App />, '/reports/rp1');
    await screen.findByRole('table');
    expect(lines()).toEqual(['1 record']);
  });

  test('a summary says how many records it counts; a report with no records has no block', async () => {
    mockApi({ 'GET /api/me': { body: owner }, 'GET /api/reports/rp2': { body: loadsView }, 'GET /api/reports/rp2/run': { body: loadsResult },
      'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: { ...openPage1, records: [], groups: [], total: 0, pages: 1 } } });
    renderApp(<App />, '/reports/rp2');
    await screen.findByRole('table');
    expect(lines()).toEqual(['4 records']);
    cleanup();
    renderApp(<App />, '/reports/rp1');
    expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
    expect(block()).toBeNull();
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

    test('the totals are above the first card, and the Total block is still last', async () => {
      mockApi({ ...base, 'GET /api/reports/rp1/run': { body: openPage1 } });
      renderApp(<App />, '/reports/rp1');
      const first = await screen.findByRole('link', { name: 'Open Belt' });
      expect(lines()).toEqual(['104 records', 'Sum of Cost 1351.7']);
      expect(block()!.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(screen.getByRole('region', { name: 'Total' })).getByText('Sum 1351.7 of Cost')).toBeInTheDocument();
    });
  });
});

test('a run is asked for by page, and by size only when one is given; each size is a result of its own', () => {
  expect([reportRunPath('rp1', 2), reportRunPath('rp1', 1, 5), reportRunPath('../me', 1)])
    .toEqual(['/api/reports/rp1/run?page=2', '/api/reports/rp1/run?page=1&size=5', '/api/reports/..%2Fme/run?page=1']);
  expect([reportRunKey('rp1', 2), reportRunKey('rp1', 1, 5)]).toEqual([['report-run', 'rp1', 2, 100], ['report-run', 'rp1', 1, 5]]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- report-page reports.routes; npm test -w web -- ReportPage.test`
Expected: FAIL: a page asked for with size 5 has 100 as its `pageSize` and all 12 records; `?size=0` answers 200; the page has no `.report-totals-block`; `reportRunKey('rp1', 2)` has three parts.

- [ ] **Step 3: Add the size to the store, the service and the route, and to the web's run key, path and fetcher; write `ReportTotals` and draw it on the report page**

```css
/* The report's totals near the top of its page, and in a tile. */
.report-totals-block { margin: 0 0 12px; }
.report-totals-block .report-count { margin: 0; font-weight: 700; }
```

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS. The existing report tests name what they check (`Total Sum 1550.6`, `Sum 1550.5 of Cost`, the region `Total`), and the new block's words (`Sum of Cost 1550.6`) match none of them.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a report's record count and totals at the top of its page, and list pages of a chosen size"
```

---

### Task 7: The home list: its table, its service and its routes

**Files:**
- Create: `server/migrations/011_app_home.sql`, `server/src/apps/home.ts`, `server/test/home.test.ts`
- Modify: `server/src/apps/routes.ts` (the two routes), `server/src/schema/service.ts` (the lock-order comment at its top, which gains: `then core.app_home_reports rows. A save of an app's home list takes the app's row, then the chosen reports' rows in id order, then its home rows; a report, table or app delete reaches home rows last, through the foreign key.`)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'app_home_reports'` between `'app_admins'` and `'apps'`, because the migration adds that table
- Test: `server/test/home.test.ts`

**Interfaces:**
- Consumes: `AppHome`, `HOME_MESSAGES`, `REPORT_LIMITS.homeReports` (Task 2); `authorize`, `requireDesign`, `designTransaction` (`server/src/schema/service.ts`); `plainly` and `PlainWords` (`server/src/forms/service.ts`); `isUuid`, `notFound`; `resolveAppContext`.
- Produces:

```sql
-- server/migrations/011_app_home.sql
alter table core.apps add column home_version integer not null default 1;   -- raised by every change of the home list
create table core.app_home_reports (
  app_id uuid not null references core.apps on delete cascade,
  report_id uuid not null references core.reports on delete cascade,   -- a deleted report leaves the home page with it
  position integer not null,
  primary key (app_id, report_id));
create index on core.app_home_reports (report_id);                   -- a deleted report's place on a home page
```

```ts
// server/src/apps/home.ts
export async function readHome(pool: Pool, ctx: AccessContext, log?: StoreLog): Promise<AppHome>;
export async function saveHome(pool: Pool, ctx: AccessContext, raw: unknown, log?: StoreLog): Promise<AppHome>;
```

- Both run under `plainly` with words of their own: the log source `home page`, and a value the database cannot read answered as the field message `reportIds: HOME_MESSAGES.reports`.
- `readHome` needs `view` of the app (`authorize(ctx, 'view', null)`, else `forbidden` `You don't have access to this app`). One statement on `core.apps` confined to `ctx.appId` gives `home_version` and the report ids ordered by `position`, then report id; an app that is gone is `not_found`.
- `saveHome` needs `design` of the app (`requireDesign(ctx, null)`). Before any statement: `reportIds` must be a list (else `reportIds: reports`) of at most 8 (else `reportIds: tooMany`) uuids (else `reports`), each once ignoring case (else `reports`), kept in lower case; `version` must be a whole number from 1 (else `version: HOME_MESSAGES.changed`). Then, in one `designTransaction`:
  1. `select home_version from core.apps where id = $1 for no key update`; no row is `not_found`; a version other than the one sent is `conflict` with `HOME_MESSAGES.changed`, before anything about the reports.
  2. `select r.id from core.reports r join core.tables t on t.id = r.table_id where r.id = any($1::uuid[]) and t.app_id = $2 order by r.id for key share of r`; fewer rows than ids is `reportIds: reports` (another app's report, a deleted one and an id that names nothing alike).
  3. the app's rows of `core.app_home_reports` are deleted and the list inserted with positions from 0, in one statement each; `home_version` is raised by one; the answer is `{ reportIds, version: version + 1 }`.
  A statement cut off while it waits answers `Someone else is changing this app. Try again.` (`designTransaction`); a cut-off `readHome` answers the store's `busy` and is logged `home page answered busy`.
- Routes, both behind `app.requireUser` and `resolveAppContext` (so another account's app, an unknown id and a malformed id are the same 404, and a member who is not an admin of the app is 403): `GET /api/apps/:appId/home` answers `readHome`; `PUT /api/apps/:appId/home` answers `saveHome` of the body as it came (a missing body is refused under `reportIds`).
- Deletes need no code: deleting a report, a table (its reports go through their foreign key) or an app removes the home rows in the same transaction. A report's delete does not raise `home_version`.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/home.test.ts
import type { AppHome, Me } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { readHome, saveHome } from '../src/apps/home.js';
import { deleteApp } from '../src/apps/service.js';
import type { StoreLog } from '../src/records/store.js';
import { createReport, deleteReport } from '../src/reports/service.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildWorkshop, list, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const REPORTS = 'Choose reports of this app, each once';
const CHANGED = 'Someone else changed the home page while you were choosing.';
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });

/** `n` list reports of a table (Work Orders unless given), named `R1` to `Rn`; their ids. */
async function reports(w: Workshop, n: number, tableId = w.workOrders.id, columns = [w.f.title], prefix = 'R'): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 1; i <= n; i++) ids.push((await createReport(w.h.pool, w.store, w.ctx, tableId, { name: `${prefix}${i}`, ...list({ columns }) })).id);
  return ids;
}
const stored = async (w: Workshop) => (await w.h.pool.query<{ report_id: string }>(
  'select report_id from core.app_home_reports where app_id = $1 order by position', [w.appId])).rows.map((r) => r.report_id);

test('an app starts with no chosen reports at version 1; a save keeps the order given and raises the version', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b, c] = await reports(w, 3);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [], version: 1 });
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [c, a], version: 1 })).toEqual({ reportIds: [c, a], version: 2 });
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [c, a], version: 2 });
  // Upper-case ids are the same reports; the list is replaced whole, and can be emptied.
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [b!.toUpperCase(), c], version: 2 })).toEqual({ reportIds: [b, c], version: 3 });
  expect(await stored(w)).toEqual([b, c]);
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [], version: 3 })).toEqual({ reportIds: [], version: 4 });
  expect(await stored(w)).toEqual([]);
});

test('a save from an older version is told and writes nothing; two saves from one version racing 20 times: one wins', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b] = await reports(w, 2);
  await saveHome(w.h.pool, w.ctx, { reportIds: [a], version: 1 });
  await expect(saveHome(w.h.pool, w.ctx, { reportIds: [b], version: 1 })).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [a], version: 2 });
  for (let round = 0; round < 20; round++) {
    const from = 2 + round;
    const results = await Promise.allSettled([[a, b], [b, a]].map((reportIds) => saveHome(w.h.pool, w.ctx, { reportIds, version: from })));
    const won = results.filter((r): r is PromiseFulfilledResult<AppHome> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect([won.length, lost.map((r) => [(r.reason as { code: string }).code, (r.reason as Error).message])]).toEqual([1, [['conflict', CHANGED]]]);
    expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: won[0]!.value.reportIds, version: from + 1 });
  }
});

test('up to 8 reports of this app, each once: anything else is refused under reportIds and writes nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  const nine = await reports(w, 9);
  // Another app of this account, and another account, each with a report of its own.
  const owner: Me = { userId: w.ctx.userId, email: 'x@example.com', accountId: w.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const otherApp = (await w.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: w.cookie }, payload: { name: 'Other' } })).json().id as string;
  const otherCtx = await resolveAppContext(w.h.pool, owner, otherApp);
  const jobs = await createTable(w.h.pool, otherCtx, 'Jobs');
  const jobTitle = (await addField(w.h.pool, otherCtx, jobs.id, { name: 'Title', type: 'text' })).id;
  const sameAccount = (await createReport(w.h.pool, w.store, otherCtx, jobs.id, { name: 'Jobs', ...list({ columns: [jobTitle] }) })).id;
  const stranger = await buildWorkshop(async () => w.h);
  const [otherAccount] = await reports(stranger, 1);

  expect((await saveHome(w.h.pool, w.ctx, { reportIds: nine.slice(0, 8), version: 1 })).version).toBe(2);
  await refused(saveHome(w.h.pool, w.ctx, { reportIds: nine, version: 2 }), { reportIds: 'Show up to 8 reports on the home page' });
  const bad: unknown[] = [
    undefined, null, 'x', { reportIds: nine[0] }, { reportIds: [nine[0], nine[0]] }, { reportIds: [nine[0], nine[0]!.toUpperCase()] },
    { reportIds: ['not-a-uuid'] }, { reportIds: [7] }, { reportIds: [null] }, { reportIds: ['00000000-0000-4000-8000-000000000000'] },
    { reportIds: [nine[0], sameAccount] }, { reportIds: [otherAccount] }, { reportIds: [w.workOrders.id] },
  ];
  for (const body of bad) {
    const sent = typeof body === 'object' && body !== null ? { ...body, version: 2 } : body;
    await refused(saveHome(w.h.pool, w.ctx, sent), { reportIds: REPORTS });
  }
  for (const version of [undefined, 0, 1.5, '2', null]) await refused(saveHome(w.h.pool, w.ctx, { reportIds: [nine[0]], version }), { version: CHANGED });
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: nine.slice(0, 8), version: 2 });
  // The other app's own home takes its own report, and never this app's.
  expect(await saveHome(w.h.pool, otherCtx, { reportIds: [sameAccount], version: 1 })).toEqual({ reportIds: [sameAccount], version: 2 });
  await refused(saveHome(w.h.pool, otherCtx, { reportIds: [nine[0]], version: 2 }), { reportIds: REPORTS });
  expect(await readHome(w.h.pool, stranger.ctx)).toEqual({ reportIds: [], version: 1 });
});

test('a report that is deleted, or whose table is deleted, leaves the home list in the same transaction; the others keep their order', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b, c] = await reports(w, 3);
  const parts = await createTable(w.h.pool, w.ctx, 'Parts');
  const partName = (await addField(w.h.pool, w.ctx, parts.id, { name: 'Name', type: 'text' })).id;
  const [p1] = await reports(w, 1, parts.id, [partName], 'P');
  await saveHome(w.h.pool, w.ctx, { reportIds: [p1, c, a, b], version: 1 });

  // The delete and the list's change are one transaction: rolled back, both are undone.
  const client = await w.h.pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from core.reports where id = $1', [a]);
    expect((await client.query('select 1 from core.app_home_reports where report_id = $1', [a])).rowCount).toBe(0);
    await client.query('rollback');
  } finally {
    client.release();
  }
  expect(await stored(w)).toEqual([p1, c, a, b]);

  await deleteReport(w.h.pool, w.ctx, a!);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [p1, c, b], version: 2 });
  await deleteTable(w.h.pool, w.ctx, parts.id);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [c, b], version: 2 });
  // A field a chosen list only shows is taken off the list; the report stays on the home page.
  const extra = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Extra', type: 'text' })).id;
  const [shows] = await reports(w, 1, w.workOrders.id, [w.f.title, extra], 'S');
  expect((await saveHome(w.h.pool, w.ctx, { reportIds: [shows, c, b], version: 2 })).version).toBe(3);
  await deleteField(w.h.pool, w.ctx, extra);
  expect((await readHome(w.h.pool, w.ctx)).reportIds).toEqual([shows, c, b]);
  // A save that still names the deleted report is refused; without it, it goes through.
  await refused(saveHome(w.h.pool, w.ctx, { reportIds: [a, b], version: 3 }), { reportIds: REPORTS });
  expect(await saveHome(w.h.pool, w.ctx, { reportIds: [b], version: 3 })).toEqual({ reportIds: [b], version: 4 });
  await deleteApp(w.h.pool, w.appId);
  expect((await w.h.pool.query('select 1 from core.app_home_reports')).rowCount).toBe(0);
  await expect(readHome(w.h.pool, w.ctx)).rejects.toMatchObject({ code: 'not_found' });
});

test('a save racing the delete of a report it names, 20 times, never deadlocks: the save lands before the delete or is refused after it', async () => {
  const w = await buildWorkshop(makeHarness);
  const [keep] = await reports(w, 1);
  let version = 1;
  for (let round = 0; round < 20; round++) {
    const [gone] = await reports(w, 1, w.workOrders.id, [w.f.title], `Gone ${round} `);
    const [saved, deleted] = await Promise.allSettled([saveHome(w.h.pool, w.ctx, { reportIds: [gone, keep], version }), deleteReport(w.h.pool, w.ctx, gone!)]);
    expect(deleted.status).toBe('fulfilled');
    if (saved.status === 'fulfilled') version += 1;
    else expect([(saved.reason as { code: string }).code, (saved.reason as { fields?: unknown }).fields]).toEqual(['invalid', { reportIds: REPORTS }]);
    // Whichever came first, the deleted report is on no home page.
    const now = await readHome(w.h.pool, w.ctx);
    expect([now.version, now.reportIds.includes(gone!)]).toEqual([version, false]);
  }
});

test('a home read or save cut off by the statement time limit answers busy, never a server error, and changes nothing', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  const [a] = await reports(w, 1);
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('lock table core.app_home_reports in access exclusive mode');
    await expect(readHome(w.h.pool, w.ctx, log)).rejects.toMatchObject({ code: 'busy',
      message: 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.' });
    await expect(saveHome(w.h.pool, w.ctx, { reportIds: [a], version: 1 }, log)).rejects.toMatchObject({ code: 'busy', message: 'Someone else is changing this app. Try again.' });
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(lines).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'home page answered busy']]);
  expect(await readHome(w.h.pool, w.ctx)).toEqual({ reportIds: [], version: 1 });
});

test('the home list over HTTP: read by everyone who can open the app, changed by its designers; another account and an unknown app get the same 404', async () => {
  const w = await buildWorkshop(makeHarness);
  const [a, b] = await reports(w, 2);
  const as = (cookie?: string) => (method: 'GET' | 'PUT', url: string, payload?: object) =>
    w.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const call = as(w.cookie);
  const home = `/api/apps/${w.appId}/home`;
  expect((await call('GET', home)).json()).toEqual({ reportIds: [], version: 1 });
  const saved = await call('PUT', home, { reportIds: [b, a], version: 1 });
  expect([saved.statusCode, saved.json()]).toEqual([200, { reportIds: [b, a], version: 2 }]);
  const stale = await call('PUT', home, { reportIds: [a], version: 1 });
  expect([stale.statusCode, stale.json()]).toEqual([409, { error: { code: 'conflict', message: CHANGED } }]);
  const empty = await call('PUT', home);
  expect([empty.statusCode, empty.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: REPORTS } } }]);

  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await w.h.signUpVerified()).cookie);
  const member = as((await w.h.invitedMember(w.cookie, 'member@example.com')).cookie);
  for (const [method, url, payload] of [['GET', home], ['PUT', home, { reportIds: [a], version: 2 }]] as const) {
    const other = await stranger(method, url, payload);
    expect([method, other.statusCode, other.json()]).toEqual([method, 404, notFound]);
    const forbidden = await member(method, url, payload);
    expect([method, forbidden.statusCode, forbidden.json().error.code]).toEqual([method, 403, 'forbidden']);
    expect([method, (await as()(method, url, payload)).statusCode]).toEqual([method, 401]);
    for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
      const unknown = await call(method, `/api/apps/${id}/home`, payload);
      expect([method, id, unknown.statusCode, unknown.json()]).toEqual([method, id, 404, notFound]);
    }
  }
  expect((await call('GET', home)).json()).toEqual({ reportIds: [b, a], version: 2 });
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- home.test`
Expected: FAIL, cannot find module `../src/apps/home.js`.

- [ ] **Step 3: Write the migration, `home.ts` and the two routes; extend the lock-order comment; change `migrate.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app keeps the reports its home page shows, in order, under a version; a deleted report leaves the list"
```

---

### Task 8: The app page as the home page: tiles, and the reports as a compact list

**Files:**
- Create: `web/src/apps/homeApi.ts`, `web/src/apps/HomeTiles.tsx`, `web/src/reports/ReportTile.tsx`, `web/src/apps/HomeTiles.test.tsx`
- Modify: `web/src/apps/AppPage.tsx` (the page is `page wide app-page`; `<HomeTiles appId={appId} />` after the title; the Reports section becomes `ReportLinks`), `web/src/styles.css`
- Modify (expectations change): `web/src/reports/ReportsSection.test.tsx`, in `the app page lists its reports after its forms and before its tables, each opening the report` the line `expect(link).toHaveAccessibleDescription('Work Orders');` becomes `expect(within(screen.getByRole('region', { name: 'Reports' })).getByRole('heading', { level: 3, name: 'Work Orders' })).toBeInTheDocument();`, because a report's table is now the heading its link sits under
- Test: `web/src/apps/HomeTiles.test.tsx`

**Interfaces:**
- Consumes: `AppHome`, `REPORT_LIMITS.tileRecords`, `tileGroups` (Task 2); `fetchReport`, `reportKey`, `runReport`, `reportRunKey` (Task 6); `ChartView`, `chartModel` (Tasks 3 and 4); `ReportTotals` (Task 6); `displayText`; `failureMessage` (`web/src/tables/saveFailure.ts`); `ApiFailure`.
- Produces:

```ts
// web/src/apps/homeApi.ts
export const homeKey: (appId: string) => readonly ['app-home', string];
export const fetchHome: (appId: string) => Promise<AppHome>;                    // GET /api/apps/<id>/home
export const saveHome: (appId: string, home: AppHome) => Promise<AppHome>;     // PUT /api/apps/<id>/home
export const chooseHomePath: (appId: string) => string;                        // /apps/<id>/home
// web/src/apps/HomeTiles.tsx
export const HOME_INVITE = 'Choose reports to show here.';
export const HOME_UNREAD = "The reports for this page couldn't be read.";
export function HomeTiles({ appId }: { appId: string });
// web/src/reports/ReportTile.tsx
export const tileGroupsText: (total: number) => string;
export function ReportTile({ reportId }: { reportId: string });
```

- `HomeTiles` reads the home list (`homeKey`). Until it has come, and for a list answered `not_found` or `forbidden`, it draws nothing. A list that could not be read (any other failure but a session that ended) is a `section` with an alert (`HOME_UNREAD` and the failure's message) and `Try again`; while the list is asked for again the alert and the button stay, the button held with `aria-disabled`, and once it has come focus goes to `Choose reports` unless the person has moved on. With no chosen reports: one line, `HOME_INVITE`, and the link `Choose reports` (class `button`, to `chooseHomePath`). Otherwise a `section` named by an `h2` with the class `sr-only`, `Chosen reports`, holding `ul.tiles` with a `ReportTile` for each id in order, then `Choose reports`. The link shows for everyone who can open the app until roles exist; the server refuses the rest.
- `ReportTile` reads the report (`reportKey`) and, at once and beside it, its run (`reportRunKey(id, 1, 5)`, `runReport(id, 1, 5)`), so every tile's two requests are its own. It is an `article.tile`, named by its heading once the report has come and `aria-busy` while either request is out:
  - `h3` holding a link to `/reports/<id>` with the report's name; `p.tile-table` with the table's name; a status line (`role="status"`) that says `Loading report...` until both have come.
  - Either answered `not_found` or `forbidden`: no tile at all.
  - The run refused with `This report needs changing before it can run.`: those words and the link `Edit report` to `/reports/<id>/edit`; no `Try again`.
  - Any other failure (but a session that ended, for which the tile keeps `Loading report...` while the sign-in dialog is up): an alert with the failure's message and `Try again`, which asks again for whichever failed; the alert and the button stay, the button held, until the answer; after a retry that worked focus goes to the tile's name unless the person has moved on.
  - A list: `ol.tile-records` with a link to each record of the page (`/tables/<table>/records/<id>`) whose text is the values of the first two fields the list shows, by `displayText`, joined by ` · ` (blank ones left out; the record's name when both are blank); then `ReportTotals`. No records: `No records match this report.`
  - A summary with a chart: `ChartView` with `narrow`, then the model's description as `p.chart-words` with `aria-hidden="true"` (the drawing is already described by it), and `No records match this report.` when it has no groups; no table.
  - A summary with no chart: a table captioned (for a screen reader) with the report's name: the first grouping's name, `Count` and the first value's words as headings; the first `tileGroups` (8) first-level groups, each with its count and its first value (`—` for none); `Total` in the foot; and `tileGroupsText(<all>)` under it when there are more groups.
- `ReportLinks` (in `AppPage.tsx`, in place of the report cards): a `section` named by `h2` `Reports`, the reports in the order the server gives, under an `h3` for each table, each a link named `Open <report>` showing the report's name; the first 10 until the button `Show all <n> reports` is pressed, which then goes and leaves focus on the first report it brought in. Forms and tables keep their cards.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/apps/HomeTiles.test.tsx
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListResult } from '@shortline/shared';
import { App } from '../App';
import { appTables, loadsByUnitResult, loadsByUnitView, loadsResult, loadsView, manyGroups, openPage1, openView, order } from '../reports/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { HOME_INVITE } from './HomeTiles';

const five: ListResult = { ...openPage1, pageSize: 5, pages: 21, records: openPage1.records.slice(0, 5),
  groups: [{ ...openPage1.groups![0]! }, { ...openPage1.groups![1]!, size: 2 }] };
const byDay = { ...loadsView, report: { ...loadsView.report, name: 'Loads by day' } };
const summaries = [
  { id: 'rp1', tableId: 't20', name: 'Open work orders by machine', kind: 'list', columns: ['f_title', 'f_due', 'f_cost'], uses: [], tableName: 'Work Orders' },
  { id: 'rp2', tableId: 't12', name: 'Loads by day', kind: 'summary', columns: [], uses: [], tableName: 'Loads' },
  { id: 'rp3', tableId: 't12', name: 'Loads this month by farm unit', kind: 'summary', columns: [], uses: [], tableName: 'Loads' },
];
const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: appTables }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: summaries },
  'GET /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3', 'rp2'], version: 3 } },
  'GET /api/reports/rp1': { body: openView }, 'GET /api/reports/rp1/run': { body: five },
  'GET /api/reports/rp2': { body: byDay }, 'GET /api/reports/rp2/run': { body: loadsResult },
  'GET /api/reports/rp3': { body: loadsByUnitView }, 'GET /api/reports/rp3/run': { body: loadsByUnitResult },
};
type Routes = Record<string, { status?: number; body?: unknown } | undefined>;
const tile = (name: string) => screen.findByRole('article', { name });
const rowTexts = (table: HTMLElement) => within(table).getAllByRole('row').map((r) => Array.from(r.querySelectorAll('th, td')).map((c) => c.textContent));
const asked = (part: string) => fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes(part));

/** As `mockApi`, but each request to one of `held` ("METHOD /path") waits for its gate, then answers `after` when given. */
function gated(routes: Routes, held: string[]) {
  const gates = new Map(held.map((key) => [key, { release: () => {}, after: null as { status?: number; body?: unknown } | null }]));
  fetchMock.mockResponse(async (req) => {
    const key = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
    const gate = gates.get(key);
    if (gate) await new Promise<void>((resolve) => { gate.release = resolve; });
    const hit = gate?.after ?? routes[key];
    if (!hit) return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: `unmocked ${key}` } }) };
    return { status: hit.status ?? 200, body: JSON.stringify(hit.body ?? {}) };
  });
  return (key: string) => gates.get(key)!;
}

test('the chosen reports are tiles in the order chosen: a list\'s first records and totals, a chart with its words, a summary\'s first groups; each opens its report', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1');
  const list = await tile('Open work orders by machine');
  await within(list).findByRole('link', { name: 'Belt · 2026-11-20' });
  expect(screen.getAllByRole('article').map((a) => within(a).getByRole('heading', { level: 3 }).textContent))
    .toEqual(['Open work orders by machine', 'Loads this month by farm unit', 'Loads by day']);
  expect(screen.getByRole('heading', { level: 2, name: 'Chosen reports' })).toBeInTheDocument();

  // A list: its name opens the report, its table is named, its first five records each open their record, then its count and totals.
  expect(within(list).getByRole('link', { name: 'Open work orders by machine' })).toHaveAttribute('href', '/reports/rp1');
  expect(list).toHaveTextContent('Work Orders');
  expect(within(list).getAllByRole('listitem').slice(0, 5).map((li) => [li.textContent, li.querySelector('a')!.getAttribute('href')])).toEqual([
    ['Belt · 2026-11-20', '/tables/t20/records/11'], ['Filter · 2026-12-02', '/tables/t20/records/12'], ['Seat · 2026-12-03', '/tables/t20/records/13'],
    ['Kubota job 1 · 2026-12-04', '/tables/t20/records/100'], ['Kubota job 2 · 2026-12-04', '/tables/t20/records/101']]);
  expect(Array.from(list.querySelectorAll('.report-totals-block p, .report-totals-block li')).map((e) => e.textContent)).toEqual(['104 records', 'Sum of Cost 1351.7']);
  expect(within(list).queryByRole('table')).not.toBeInTheDocument();

  // A summary with a chart: the chart drawn for a narrow space, its description in words beneath, and no table.
  const charted = await tile('Loads this month by farm unit');
  const chart = await within(charted).findByRole('img', { name: 'Loads this month by farm unit, bar chart' });
  expect(chart).toHaveAttribute('data-orient', 'horizontal');
  expect(chart).toHaveAccessibleDescription('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.');
  expect(within(charted).getByText('Sum of Net weight by Farm unit. 2 groups. Largest: North 40, 150000.3.', { selector: 'p' })).toBeVisible();
  expect(within(charted).queryByRole('table')).not.toBeInTheDocument();
  expect(within(charted).getByRole('link', { name: 'Loads this month by farm unit' })).toHaveAttribute('href', '/reports/rp3');

  // A summary with no chart: its first-level groups with the count and the first value, and the grand total.
  const summary = await tile('Loads by day');
  expect(rowTexts(await within(summary).findByRole('table', { name: 'Loads by day' }))).toEqual([
    ['Farm unit', 'Count', 'Sum of Net weight'], ['North 40', '3', '150000.3'], ['South 80', '1', '30999.5'], ['Total', '4', '180999.8']]);

  // Each tile ran its own report once, a page of five records.
  expect(asked('/run').sort()).toEqual(['/api/reports/rp1/run?page=1&size=5', '/api/reports/rp2/run?page=1&size=5', '/api/reports/rp3/run?page=1&size=5']);
  expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveAttribute('href', '/apps/app1/home');
});

test('each tile is read on its own: one still loading says so in its own space while the others are drawn; one that fails says so there, and Try again is held while it runs', async () => {
  const gate = gated(base, ['GET /api/reports/rp2/run']);
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const list = await tile('Open work orders by machine');
  await within(list).findByRole('link', { name: 'Belt · 2026-11-20' });
  const slow = await tile('Loads by day');
  expect(slow).toHaveAttribute('aria-busy', 'true');
  expect(within(slow).getByRole('status')).toHaveTextContent('Loading report...');
  expect(slow).toHaveClass('tile');
  gate('GET /api/reports/rp2/run').after = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };
  await act(async () => { gate('GET /api/reports/rp2/run').release(); });
  expect(await within(slow).findByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.');
  expect(within(slow).getByRole('link', { name: 'Loads by day' })).toHaveAttribute('href', '/reports/rp2');
  expect(within(list).getByRole('link', { name: 'Belt · 2026-11-20' })).toBeInTheDocument();
  expect(screen.getAllByRole('alert')).toHaveLength(1);

  gate('GET /api/reports/rp2/run').after = null;
  const again = within(slow).getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  await user.click(again);
  expect(asked('/api/reports/rp2/run')).toHaveLength(2);
  await act(async () => { gate('GET /api/reports/rp2/run').release(); });
  expect(await within(slow).findByRole('table')).toBeInTheDocument();
  expect(within(slow).queryByRole('alert')).not.toBeInTheDocument();
  // The button is gone: focus is on the tile's name, not on the page body.
  await vi.waitFor(() => expect(within(slow).getByRole('link', { name: 'Loads by day' })).toHaveFocus());
});

test('a report that needs changing says so in its tile with the way to change it; a report that is gone, or that this person may not see, has no tile', async () => {
  mockApi({ ...base,
    'GET /api/reports/rp1/run': { status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'filter.0': 'Choose a condition that fits this field' } } } },
    'GET /api/reports/rp2': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/reports/rp2/run': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/reports/rp3': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this table" } } },
    'GET /api/reports/rp3/run': { status: 403, body: { error: { code: 'forbidden', message: "You don't have access to this table" } } } });
  renderApp(<App />, '/apps/app1');
  const broken = await tile('Open work orders by machine');
  expect(await within(broken).findByText('This report needs changing before it can run.')).toBeInTheDocument();
  expect(within(broken).getByRole('link', { name: 'Edit report' })).toHaveAttribute('href', '/reports/rp1/edit');
  expect(within(broken).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a list with no records says so; a record whose first two fields are blank is named by its record name; a summary with more than 8 groups says how many it shows', async () => {
  const blank = { ...order(7, 'Record 7', '', null), values: { ...order(7, '', '', null).values, f_title: null, f_due: null } };
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp2'], version: 3 } },
    'GET /api/reports/rp1/run': { body: { ...five, records: [blank, order(8, 'Belt', '', 1)], groups: null, total: 2, totals: [] } },
    'GET /api/reports/rp2/run': { body: manyGroups(9) } });
  renderApp(<App />, '/apps/app1');
  const list = await tile('Open work orders by machine');
  expect((await within(list).findAllByRole('listitem')).map((li) => li.textContent)).toEqual(['Record 7', 'Belt']);
  expect(list.querySelector('.report-totals-block')).toHaveTextContent('2 records');
  const summary = await tile('Loads by day');
  const table = await within(summary).findByRole('table');
  expect(rowTexts(table).map((r) => r[0])).toEqual(['Farm unit', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'Total']);
  expect(within(summary).getByText('Showing the first 8 of 9 groups.')).toBeInTheDocument();
});

test('a tile whose list has no records says so', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp1'], version: 3 } },
    'GET /api/reports/rp1/run': { body: { ...five, records: [], groups: [], total: 0, totals: [] } } });
  renderApp(<App />, '/apps/app1');
  expect(await within(await tile('Open work orders by machine')).findByText('No records match this report.')).toBeInTheDocument();
});

test('an app with no chosen reports invites choosing in one line; nothing of the home is drawn while its list loads or for an app that is gone', async () => {
  const gate = gated({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } }, ['GET /api/apps/app1/home']);
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  expect(screen.queryByText(HOME_INVITE)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
  await act(async () => { gate('GET /api/apps/app1/home').release(); });
  expect(await screen.findByText('Choose reports to show here.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveAttribute('href', '/apps/app1/home');
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Chosen reports' })).not.toBeInTheDocument();
});

test('a home list that is not found draws nothing; one that cannot be read says so over the page\'s own lists, and Try again reads it again', async () => {
  const { 'GET /api/apps/app1/home': _home, ...without } = base;
  mockApi(without);
  const first = renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  await vi.waitFor(() => expect(asked('/api/apps/app1/home')).toHaveLength(1));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Choose reports' })).not.toBeInTheDocument();
  first.unmount();

  mockApi({ ...base, 'GET /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent("The reports for this page couldn't be read. Someone else is changing this app. Try again.");
  expect(screen.getByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
  const gate = gated(base, ['GET /api/apps/app1/home']);
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent("The reports for this page couldn't be read.");
  await act(async () => { gate('GET /api/apps/app1/home').release(); });
  expect(await tile('Open work orders by machine')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Choose reports' })).toHaveFocus());
});

test('the app\'s reports are a compact list under their tables\' names: the first 10, then Show all, which puts focus on the first report it brings in', async () => {
  const many = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: `l${i}`, tableId: 't12', name: `Loads report ${i + 1}`, kind: 'list', columns: [], uses: [], tableName: 'Loads' })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `w${i}`, tableId: 't20', name: `Work report ${i + 1}`, kind: 'list', columns: [], uses: [], tableName: 'Work Orders' })),
  ];
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app1/reports': { body: many } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const section = await screen.findByRole('region', { name: 'Reports' });
  expect(within(section).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Loads', 'Work Orders']);
  const links = () => within(section).getAllByRole('link').map((a) => [a.getAttribute('aria-label'), a.textContent, a.getAttribute('href')]);
  expect(links()).toHaveLength(10);
  expect(links()[0]).toEqual(['Open Loads report 1', 'Loads report 1', '/reports/l0']);
  expect(links()[9]).toEqual(['Open Work report 6', 'Work report 6', '/reports/w5']);
  await user.click(within(section).getByRole('button', { name: 'Show all 12 reports' }));
  expect(links()).toHaveLength(12);
  expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(within(section).getByRole('link', { name: 'Open Work report 7' })).toHaveFocus());
  // Ten or fewer are all shown, with no button.
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Reports', 'Tables']);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- HomeTiles`
Expected: FAIL, cannot find module `./HomeTiles`.

- [ ] **Step 3: Write `homeApi.ts`, `ReportTile.tsx` and `HomeTiles.tsx`, change the app page, and add the styles**

```css
/* web/src/styles.css (added) */
/* The app's home page: its chosen reports as tiles, two or three across where there is room and one under another on a
   phone. A tile keeps its height while it loads, so the page does not jump when its report comes. */
.app-page .cards { grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr)); }
.home-tiles { margin: 0 0 24px; }
.home-tiles .button, .home-tiles button, .app-reports button { min-height: var(--tap); }
.home-tiles [aria-disabled='true'] { opacity: 0.55; cursor: not-allowed; }
.tiles { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); }
.tiles > li { min-width: 0; }
.tile { min-width: 0; min-height: 240px; height: 100%; padding: 12px; background: var(--paper); border: 2px solid var(--line); border-radius: 8px; }
.tile h3 { margin: 0; font-size: 1.1rem; overflow-wrap: anywhere; }
.tile h3 a { display: inline-flex; align-items: center; min-height: var(--tap); color: var(--accent); }
.tile .tile-table { margin: 0 0 8px; color: var(--muted); overflow-wrap: anywhere; }
.tile .hint:empty { margin: 0; }
.tile .chart { margin: 0; padding: 0; border: 0; }
.tile-records { list-style: none; margin: 0 0 8px; padding: 0; }
.tile-records a { display: flex; align-items: center; min-height: var(--tap); color: var(--accent); font-weight: 600; overflow-wrap: anywhere; border-bottom: 1px solid var(--line); }
.tile-groups { width: 100%; border-collapse: collapse; }
.tile-groups th, .tile-groups td { padding: 4px 6px; text-align: left; vertical-align: top; overflow-wrap: anywhere; border-bottom: 1px solid var(--line); }
.tile-groups tfoot th, .tile-groups tfoot td { border-top: 3px solid var(--line); border-bottom: 0; font-weight: 700; }
.tile-problem, .tile-empty, .tile-note { margin: 0 0 8px; overflow-wrap: anywhere; }
.tile-problem[role='alert'] { color: var(--danger); font-weight: 600; }
.home-invite { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.home-invite .hint { margin: 0; }
/* The app's reports as a compact list: each name a line a finger can press. */
.app-reports { margin: 0 0 16px; }
.report-links h3 { margin: 8px 0 0; font-size: 1rem; color: var(--muted); overflow-wrap: anywhere; }
.report-links ul { list-style: none; margin: 0 0 8px; padding: 0; }
.report-links a { display: flex; align-items: center; min-height: var(--tap); color: var(--accent); font-weight: 600; overflow-wrap: anywhere; }
```

- [ ] **Step 4: Change the one expectation in `ReportsSection.test.tsx`, then run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS. The existing browser test that opens `Open Overdue work orders` from the app page still finds it: the compact list keeps that name.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the app page shows its chosen reports as tiles, and lists its reports compactly under their tables"
```

---

### Task 9: Choosing the home page's reports

**Files:**
- Create: `web/src/apps/HomeChooser.tsx`, `web/src/apps/HomeChooser.test.tsx`
- Modify: `web/src/App.tsx` (`/apps/:appId/home`, after `/apps/:appId`), `web/src/apps/AppPage.tsx` (`SAVED_HOME`; focus on the heading after the chooser's `Save`), `web/src/styles.css`
- Test: `web/src/apps/HomeChooser.test.tsx`

**Interfaces:**
- Consumes: `fetchHome`, `saveHome`, `homeKey` (Task 8); `fetchAppReports`, `appReportsKey`; `HOME_MESSAGES`, `REPORT_LIMITS.homeReports` (Task 2); `useLeaveGuard`, `useBarPadding`, `holdProps`, `bringIntoView`, `failureMessage`, `mayGoThroughAgain`, `notSaved`, `NotFound`, `Page`, `APPS_KEY` (as built).
- Produces:

```tsx
// web/src/apps/HomeChooser.tsx
export const LEAVE_HOME: string; export const SAVING_HOME: string; export const HOME_HINT: string;
export const NONE_CHOSEN: string; export const NO_APP_REPORTS: string; export const APP_GONE: string;   // the texts of the Messages table
export function HomeChooser();
// web/src/apps/AppPage.tsx
/** The navigation state of arriving from the chooser's Save: the page then puts focus on its heading, once. */
export const SAVED_HOME: { readonly savedHome: true };
```

- A page, not a dialog (see Decisions). It reads the home list and the app's reports, and the apps for the app's name (`Back to <app>`, `Back to the app` until the name has come). Until both have come: `Loading reports...` as a status line. Either answered `not_found`: `NotFound` with `what="app"`. Any other failure to read: an alert with the message and `Try again`.
- The page holds the chosen ids in order, and the version it was read at. A chosen id that is not among the app's reports as last read is neither shown nor sent. It asks before leaving (`LEAVE_HOME`) while the choice differs from the one it opened with.
- Drawn, top to bottom: the back link; `h1` `Choose reports`; for an app with no reports only `NO_APP_REPORTS`; otherwise a form with `HOME_HINT`, then:
  - the part `On the home page` (`fieldset.design-part`): a status line for moves, not shown (`<report> moved to position 2 of 4`); `NONE_CHOSEN` or an `ol.design-lines` of the chosen reports in order, each `li` holding a group (`role="group"`) named `<report>, place <n> of <m>` with the report's name, its table's name, and `Move up` and `Move down` (the form designer's `move` buttons: unavailable at the ends, `aria-disabled` while a save is out); a status line, there from the start, that says `HOME_MESSAGES.tooMany` once eight are chosen. After a move focus stays on the button pressed, or on the other one when that became unavailable.
  - a part for each table (`fieldset.design-part`, its legend the table's name), in the order the server lists the reports: each report a `fieldset.design-line` whose legend is the report's name, holding the tick `Show on home page`. Ticking adds the report last; unticking takes it off. With eight chosen, the ticks not set are held (`holdProps`).
  - the sticky bar (`div.design-actions`, with `useBarPadding`): the alert of the last failed save (a new element for each failure, brought into view and focused), a status line that says `SAVING_HOME` while a save is out, and `Save`.
- `Save` sends `saveHome(appId, { reportIds, version })`. While it is out every tick and button is held and keeps focus, and a second press sends nothing. When it is answered the home list in the cache is replaced with the answer, leaving is allowed, and the page goes to `/apps/<id>` with the state `SAVED_HOME`.
- A failed save keeps the choice. One that may go through again (`mayGoThroughAgain`): `Not saved. <message>` and `Try again`. A `conflict`: its message and `Save over their changes`, which reads the home list afresh and sends the same choice with the version just read (a read that fails offers the same button again). `not_found`: `APP_GONE`, the link `Back to your apps`, and `Save` unavailable. Any other refusal: the message under `reportIds`, else under `version`, else the failure's own; and the app's reports are read again, so a report that is gone leaves the page and the next `Save` sends the rest.
- The app page: arriving with `SAVED_HOME` it puts focus on its `h1` (now `tabIndex={-1}`) and replaces its history entry with the same address and no state, so the marker is used once.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/apps/HomeChooser.test.tsx
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { appTables } from '../reports/fixtures';
import { mockApi, mockApiHolding, owner, renderApp } from '../test-utils';
import { LEAVE_HOME, SAVING_HOME } from './HomeChooser';

const report = (id: string, name: string, tableId: string, tableName: string) => ({ id, tableId, name, kind: 'list', columns: [], uses: [], tableName });
// As the server lists them: tables by name, each table's reports in its own order.
const reports = [
  report('rp2', 'Loads by day', 't12', 'Loads'), report('rp3', 'Loads this month by farm unit', 't12', 'Loads'),
  report('rp1', 'Open work orders by machine', 't20', 'Work Orders'), report('rp4', 'Overdue work orders', 't20', 'Work Orders'),
];
const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: appTables }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: reports },
  'GET /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3'], version: 3 } },
};
const group = (name: string) => screen.getByRole('group', { name });
const tick = (name: string) => within(group(name)).getByLabelText('Show on home page');
const places = () => within(group('On the home page')).getAllByRole('group').map((g) => g.getAttribute('aria-label'));
const puts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => JSON.parse(String(c[1]?.body)));
const announced = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');
const CHANGED = 'Someone else changed the home page while you were choosing.';

test('the app\'s reports under their tables, each with Show on home page; the chosen ones in order with Move up and Move down; Save sends the list and opens the app page with focus on its heading', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp4', 'rp1'], version: 4 } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { level: 1, name: 'Choose reports' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Shop' })).toHaveAttribute('href', '/apps/app1');
  expect(screen.getByText('The home page shows up to 8 reports, in the order given here.')).toBeInTheDocument();
  expect(within(group('Loads')).getAllByRole('group').map((g) => within(g).getByRole('checkbox')).map((c) => (c as HTMLInputElement).checked)).toEqual([false, true]);
  expect(within(group('Work Orders')).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([true, false]);
  expect(places()).toEqual(['Open work orders by machine, place 1 of 2', 'Loads this month by farm unit, place 2 of 2']);
  expect(group('Open work orders by machine, place 1 of 2')).toHaveTextContent('Work Orders');

  // A report ticked goes last; Move up takes it up a place, keeps focus on the button pressed, and says where it is now.
  await user.click(tick('Overdue work orders'));
  expect(places().at(-1)).toBe('Overdue work orders, place 3 of 3');
  await user.click(within(group('Overdue work orders, place 3 of 3')).getByRole('button', { name: 'Move up' }));
  expect(places()).toEqual(['Open work orders by machine, place 1 of 3', 'Overdue work orders, place 2 of 3', 'Loads this month by farm unit, place 3 of 3']);
  expect(announced()).toContain('Overdue work orders moved to position 2 of 3');
  await vi.waitFor(() => expect(within(group('Overdue work orders, place 2 of 3')).getByRole('button', { name: 'Move up' })).toHaveFocus());
  // At the top Move up is unavailable, so focus goes to Move down.
  await user.click(within(group('Overdue work orders, place 2 of 3')).getByRole('button', { name: 'Move up' }));
  const top = group('Overdue work orders, place 1 of 3');
  expect(within(top).getByRole('button', { name: 'Move up' })).toBeDisabled();
  await vi.waitFor(() => expect(within(top).getByRole('button', { name: 'Move down' })).toHaveFocus());
  await user.click(tick('Loads this month by farm unit'));
  expect(places()).toEqual(['Overdue work orders, place 1 of 2', 'Open work orders by machine, place 2 of 2']);

  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 4 } }, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp4', 'rp1'], version: 4 } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts()).toEqual([{ reportIds: ['rp4', 'rp1'], version: 3 }]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('eight reports is the most: at eight the other ticks are held and the page says why; taking one off frees them', async () => {
  const nine = Array.from({ length: 9 }, (_, i) => report(`r${i + 1}`, `Report ${i + 1}`, 't20', 'Work Orders'));
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: nine }, 'GET /api/apps/app1/home': { body: { reportIds: nine.slice(0, 7).map((r) => r.id), version: 1 } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  expect(announced()).not.toContain('Show up to 8 reports on the home page');
  await user.click(tick('Report 8'));
  expect(places()).toHaveLength(8);
  expect(announced()).toContain('Show up to 8 reports on the home page');
  expect(tick('Report 9')).toHaveAttribute('aria-disabled', 'true');
  await user.click(tick('Report 9'));
  expect(places()).toHaveLength(8);
  expect(places()).not.toContain('Report 9, place 9 of 9');
  // A report already chosen can still be taken off, and the page as drawn again shows the ninth was never ticked.
  expect(tick('Report 1')).not.toHaveAttribute('aria-disabled');
  await user.click(tick('Report 1'));
  expect(tick('Report 9')).not.toBeChecked();
  expect(tick('Report 9')).not.toHaveAttribute('aria-disabled');
  await user.click(tick('Report 9'));
  expect(places().at(-1)).toBe('Report 9, place 8 of 8');
});

test('a save met by someone else\'s change says so and keeps the choice; Save over their changes reads the newer version and sends the same choice with it', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { status: 409, body: { error: { code: 'conflict', message: CHANGED } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(CHANGED);
  await vi.waitFor(() => expect(alert).toHaveFocus());
  expect(places()).toEqual(['Open work orders by machine, place 1 of 3', 'Loads this month by farm unit, place 2 of 3', 'Loads by day, place 3 of 3']);
  expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  mockApi({ ...base, 'GET /api/apps/app1/home': { body: { reportIds: ['rp4'], version: 7 } }, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3', 'rp2'], version: 8 } } });
  await user.click(within(alert).getByRole('button', { name: 'Save over their changes' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts()).toEqual([{ reportIds: ['rp1', 'rp3', 'rp2'], version: 3 }, { reportIds: ['rp1', 'rp3', 'rp2'], version: 7 }]);
});

test('a save that fails keeps the choice and can be tried again; while a save is out Save, the ticks and the Move buttons are held, and a second press sends nothing', async () => {
  const gate = mockApiHolding({ ...base, 'PUT /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } }, 'PUT /api/apps/app1/home');
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  const save = screen.getByRole('button', { name: 'Save' });
  await user.click(save);
  expect(save).toHaveAttribute('aria-disabled', 'true');
  expect(save).toHaveFocus();
  expect(announced()).toContain(SAVING_HOME);
  expect(tick('Overdue work orders')).toHaveAttribute('aria-disabled', 'true');
  await user.click(tick('Overdue work orders'));
  expect(places()).toHaveLength(3);
  const down = within(group('Open work orders by machine, place 1 of 3')).getByRole('button', { name: 'Move down' });
  expect(down).toHaveAttribute('aria-disabled', 'true');
  await user.click(down);
  expect(places()[0]).toBe('Open work orders by machine, place 1 of 3');
  await user.click(save);
  expect(puts()).toHaveLength(1);
  await act(async () => { gate.release(); });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Not saved. Someone else is changing this app. Try again.');
  expect(announced()).not.toContain(SAVING_HOME);
  expect(tick('Loads by day')).toBeChecked();
  expect(tick('Overdue work orders')).not.toBeChecked();
  mockApi({ ...base, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp3', 'rp2'], version: 4 } } });
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts()).toEqual([{ reportIds: ['rp1', 'rp3', 'rp2'], version: 3 }, { reportIds: ['rp1', 'rp3', 'rp2'], version: 3 }]);
});

test('a chosen report deleted meanwhile: the save is refused in the server\'s words, the reports are read again, the deleted one leaves the page, and Save sends the rest', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: 'Choose reports of this app, each once' } } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Overdue work orders'));
  // By the time Save is answered, the report Loads this month by farm unit is gone from the app.
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: reports.filter((r) => r.id !== 'rp3') },
    'PUT /api/apps/app1/home': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { reportIds: 'Choose reports of this app, each once' } } } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose reports of this app, each once');
  await vi.waitFor(() => expect(places()).toEqual(['Open work orders by machine, place 1 of 2', 'Overdue work orders, place 2 of 2']));
  expect(screen.queryByRole('group', { name: 'Loads this month by farm unit' })).not.toBeInTheDocument();
  expect(tick('Overdue work orders')).toBeChecked();
  mockApi({ ...base, 'PUT /api/apps/app1/home': { body: { reportIds: ['rp1', 'rp4'], version: 4 } } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(puts().at(-1)).toEqual({ reportIds: ['rp1', 'rp4'], version: 3 });
});

test('leaving with a changed choice asks first; with nothing changed it does not', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('link', { name: 'Back to Shop' }));
  const prompt = await screen.findByRole('alertdialog', { name: LEAVE_HOME });
  await user.click(within(prompt).getByRole('button', { name: 'Stay' }));
  expect(tick('Loads by day')).toBeChecked();
  // Put back as it was, there is nothing to lose.
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('link', { name: 'Back to Shop' }));
  expect(await screen.findByRole('button', { name: 'Rename app Shop' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('an app with no reports says so and offers no Save; an app that is not found says so; a read that fails says so with Try again', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/reports': { body: [] }, 'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  const first = renderApp(<App />, '/apps/app1/home');
  expect(await screen.findByText("This app has no reports yet. Make one on a table's page, then choose it here.")).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  first.unmount();

  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] } });
  const second = renderApp(<App />, '/apps/app9/home');
  expect(await screen.findByText("This app doesn't exist or you don't have access to it.")).toBeInTheDocument();
  second.unmount();

  mockApi({ ...base, 'GET /api/apps/app1/home': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('Someone else is changing this app. Try again.');
  mockApi(base);
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { level: 1, name: 'Choose reports' })).toBeInTheDocument();
  expect(places()).toHaveLength(2);
});

test('a save met by a session that ended opens the sign-in dialog and keeps the choice; an app deleted meanwhile says so and leads back to the apps', async () => {
  mockApi({ ...base, 'PUT /api/apps/app1/home': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/apps/app1/home');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Choose reports' });
  await user.click(tick('Loads by day'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Not saved. Your session ended. Sign in, then try again.');
  expect(tick('Loads by day')).toBeChecked();
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- HomeChooser`
Expected: FAIL, cannot find module `./HomeChooser`.

- [ ] **Step 3: Write `HomeChooser.tsx`, add the route, `SAVED_HOME` and the heading's focus, and the styles**

```css
/* web/src/styles.css (added) */
/* Choosing the home page's reports: the designers' lines and their sticky Save. */
.home-chooser { min-width: 0; }
.home-chooser h1, .home-chooser .back { overflow-wrap: anywhere; }
.home-chooser button, .home-chooser .button { min-height: var(--tap); max-width: 100%; font-size: 16px; }
.home-chooser [aria-disabled='true'] { opacity: 0.55; cursor: not-allowed; }
.home-line { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 8px 4px 12px; background: var(--paper); border: 2px solid var(--line); border-radius: 8px; }
.home-line-name { min-width: 0; display: grid; font-weight: 700; overflow-wrap: anywhere; }
.home-line-table { font-weight: 400; color: var(--muted); }
.home-line .move-actions { float: none; flex: none; }
.home-tick legend { float: none; width: auto; padding: 8px 0 0; }
.home-tick .check { font-weight: 400; }
```

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: choosing the reports an app's home page shows, and their order, on a page of its own"
```

---

### Task 10: Every record of a list for a file, and a file's cells

**Files:**
- Create: `server/src/export/rows.ts`, `server/test/export-rows.test.ts`, `server/test/report-records.test.ts`
- Modify: `server/src/records/readPlan.ts` (`rowToExport`), `server/src/records/store.ts` (`ReportRecords`, `reportRecords`; `fillFiles` takes any record that has an `id` and `values`)
- Test: `server/test/export-rows.test.ts`, `server/test/report-records.test.ts`

**Interfaces:**
- Consumes: `reportStart`, `reportGuarded`, `ValueLevel`, `groupSql`, `filterSql`, `fillFiles`, the full plan's `select` and `from` (as built); `REPORT_LIMITS.maxExportRecords`, `exportBatch`, `REPORT_MESSAGES.exportTooMany` (Task 2); `isDay`; `TOTAL_NAMES`, `FIELD_GONE_NAME`.
- Produces (`ExportValue`, `ExportRecord`, `ExportCell` and `ReportRecords` are in Shared Types):

```ts
// server/src/records/readPlan.ts
/** A row with every value as the database gave it: a number is its decimal text (`rowToDto` makes it a JavaScript number). Files are filled in by the store. */
export function rowToExport(plan: ReadPlan, row: Record<string, unknown>): { id: string; values: Record<string, string | boolean | { id: string; label: string } | [] | null> };
// server/src/records/store.ts
reportRecords<T>(ctx: AccessContext, table: TableDef, body: { filter: Filter } & ListParts, use: (records: ReportRecords) => Promise<T>): Promise<T>;
// server/src/export/rows.ts
export function trimNumber(text: string): string;                    // `1250.500000` is `1250.5`; `30000.000000` is `30000`
export function numberCell(text: string | null): ExportCell;
export function cellOf(value: ExportValue, kind: ValueKind): ExportCell;
export interface ListSource { fields: FieldDef[]; kinds: ValueKind[]; batches(): AsyncIterable<ExportRecord[]> }
export function listLines(source: ListSource): { header: string[]; rows: AsyncIterable<ExportCell[]> };
export function summaryLines(report: SummaryParts, table: TableDef, kinds: (ValueKind | null)[], result: SummaryResult): { header: string[]; rows: ExportCell[][] };
```

- `reportRecords`, under `reportGuarded`:
  - It starts as a report page does (`reportStart`, so a report that no longer fits, a hidden field and the record filter are judged and applied exactly as for a run); a body that is not a list is refused as a report that needs changing, under `kind`. It builds the statement that chooses a page's records, with the same value level, grouping keys, filter and order (the grouping's order and key in its direction, each sort with blanks last, then record id), but selecting only `q._rid::text` with no counts or totals and with `limit` bound to `maxExportRecords + 1`. The building of that statement is shared with `reportPage` in one private method, not written twice.
  - `fields` are the report's shown fields the full plan reads, in order, with the grouped field first when the list groups by a field it does not show; `kinds` are their `fieldValueKind`s.
  - On one connection of the pool: `begin transaction isolation level repeatable read read only`; the choosing statement; more than `maxExportRecords` ids is `invalid` with `REPORT_MESSAGES.exportTooMany`, before `use` is called; then `use` is given `{ fields, kinds, total, batches }`, where `batches()` yields the records `exportBatch` (500) ids at a time, each batch read on the same connection with the full plan (`where r.id = any($n::bigint[])` and the record filter), put in the ids' order, made with `rowToExport` and given their files by `fillFiles`; `commit` once `use` returns, `rollback` when anything throws; the connection is released either way.
  - So a file is the report at one instant however long it takes to write, no page is chosen twice, and what is held at once is the ids and one batch. Each statement is under the pool's time limit; one cut off answers `REPORT_MESSAGES.tooSlow`.
- Cells:
  - `numberCell`: nothing for null or empty; otherwise `trimNumber` of the text, as `number` when it has at most 15 digits not counting the sign, the point and zeros before its first other digit, else as `digits`.
  - `cellOf`, by the value and its field's kind: null is `empty`; a list of files is `text` of the file names joined by `; ` (`empty` for none); a link is `text` of the linked record's name; true and false are `text` `Yes` and `No`; a number is `numberCell`; a date is `date` when it is a real day (`isDay`), else `text`; anything else is `text` (`empty` for an empty string).
  - `listLines`: the header is the fields' names; a row for each record of each batch, in order.
  - `summaryLines`: the header is each grouping's field name, `Count`, then each value as `<Sum|Average|Smallest|Largest> of <field>`; a row for each innermost group (each first-level group when there is one grouping; else each second-level group, led by its first-level group's cell); no grand total. A group's cell: `empty` for (empty); `numberCell` of its value for a number grouping; `date` for a date grouped by day; otherwise `text` of its label (`December 2026`, a choice, a linked record's name, `Yes`). The count is a `number`; each value is `numberCell`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/export-rows.test.ts
import type { FieldDef, SummaryParts, SummaryResult, TableDef } from '@shortline/shared';
import { cellOf, listLines, numberCell, summaryLines, trimNumber, type ExportCell, type ExportRecord } from '../src/export/rows.js';

const text = (v: string): ExportCell => ({ t: 'text', v });
const number = (v: string): ExportCell => ({ t: 'number', v });
const EMPTY: ExportCell = { t: 'empty' };

test('a value becomes a cell by the kind of value its field holds', () => {
  expect([cellOf('Corn', 'text'), cellOf('', 'text'), cellOf(null, 'text'), cellOf('Open', 'choice')]).toEqual([text('Corn'), EMPTY, EMPTY, text('Open')]);
  expect([cellOf(true, 'checkbox'), cellOf(false, 'checkbox'), cellOf(null, 'checkbox')]).toEqual([text('Yes'), text('No'), EMPTY]);
  expect([cellOf({ id: '7', label: 'North 40' }, 'link'), cellOf(null, 'link')]).toEqual([text('North 40'), EMPTY]);
  expect([cellOf('2026-12-01', 'date'), cellOf('10000-01-01', 'date'), cellOf(null, 'date')]).toEqual([{ t: 'date', v: '2026-12-01' }, text('10000-01-01'), EMPTY]);
  const file = (name: string) => ({ id: 'f', name, size: 1, contentType: 'image/jpeg', hasThumb: true });
  expect([cellOf([file('ticket 1.jpg'), file('=cmd.pdf')], 'attachment'), cellOf([], 'attachment')]).toEqual([text('ticket 1.jpg; =cmd.pdf'), EMPTY]);
});

test('a number is written as the decimal text it is; one of more than 15 significant digits is written as its digits, so none is lost', () => {
  expect(['1250.500000', '30000.000000', '0.000000', '-0.100000', '1250', '0.000001'].map(trimNumber)).toEqual(['1250.5', '30000', '0', '-0.1', '1250', '0.000001']);
  expect([numberCell('1250.500000'), numberCell('-0.000001'), numberCell(null), numberCell('')]).toEqual([number('1250.5'), number('-0.000001'), EMPTY, EMPTY]);
  // Fifteen digits are a number; sixteen are not, wherever the point is. Zeros before the first digit that counts do not count.
  expect([numberCell('999999999999999'), numberCell('123456789012345.000000'), numberCell('0.000123456789012345')].map((c) => c.t)).toEqual(['number', 'number', 'number']);
  expect([numberCell('1234567890123456'), numberCell('999999999999999.999999'), numberCell('-44000000530810539.62'), numberCell('1234567890.123456')])
    .toEqual([{ t: 'digits', v: '1234567890123456' }, { t: 'digits', v: '999999999999999.999999' }, { t: 'digits', v: '-44000000530810539.62' }, { t: 'digits', v: '1234567890.123456' }]);
  expect(cellOf('1250.500000', 'number')).toEqual(number('1250.5'));
});

const field = (id: string, name: string, type: FieldDef['type']): FieldDef => ({ id, tableId: 't', name, type, required: false, position: 0, options: null, config: null });

test('a list is its fields\' names, then one line for each record in the order the batches come in', async () => {
  const fields = [field('unit', 'Farm unit', 'link'), field('ticket', 'Ticket', 'text'), field('net', 'Net', 'number'), field('photo', 'Ticket photo', 'attachment')];
  const record = (id: string, values: ExportRecord['values']): ExportRecord => ({ id, values });
  const lines = listLines({ fields, kinds: ['link', 'text', 'number', 'attachment'], async* batches() {
    yield [record('1', { unit: { id: '7', label: 'North 40' }, ticket: 'T-1', net: '50000.100000', photo: [{ id: 'a', name: 'ticket.jpg', size: 1, contentType: 'image/jpeg', hasThumb: true }] })];
    yield [record('2', { unit: null, ticket: null, net: null, photo: [] })];
  } });
  const rows: ExportCell[][] = [];
  for await (const row of lines.rows) rows.push(row);
  expect([lines.header, rows]).toEqual([['Farm unit', 'Ticket', 'Net', 'Ticket photo'],
    [[text('North 40'), text('T-1'), number('50000.1'), text('ticket.jpg')], [EMPTY, EMPTY, EMPTY, EMPTY]]]);
});

test('a summary is its table: a column for each grouping, Count, each value by its words; one line for each innermost group and no grand total', () => {
  const table: TableDef = { id: 't', appId: 'a', name: 'Loads', labelFieldId: null, fields: [field('unit', 'Farm unit', 'link'), field('date', 'Date', 'date'), field('net', 'Net', 'number')] };
  const report: SummaryParts = { kind: 'summary', groups: [{ fieldId: 'unit', bucket: null, dir: 'asc' }, { fieldId: 'date', bucket: 'day', dir: 'asc' }],
    values: [{ fieldId: 'net', fn: 'sum' }, { fieldId: 'net', fn: 'avg' }], chart: { type: 'line', value: 1 } };
  const result: SummaryResult = { kind: 'summary', truncated: false, total: { count: 4, values: ['180999.8', '45249.95'] }, groups: [
    { value: '1', label: 'North 40', count: 3, values: ['150000.3', '50000.1'], groups: [
      { value: '2026-12-01', label: '2026-12-01', count: 2, values: ['99000.3', '49500.15'], groups: null },
      { value: null, label: '(empty)', count: 1, values: ['51000', null], groups: null }] },
    { value: null, label: '(empty)', count: 1, values: ['44000000530810539.62', '30999.5'], groups: [
      { value: '2026-12-02', label: '2026-12-02', count: 1, values: ['44000000530810539.62', '30999.5'], groups: null }] },
  ] };
  expect(summaryLines(report, table, ['link', 'date'], result)).toEqual({
    header: ['Farm unit', 'Date', 'Count', 'Sum of Net', 'Average of Net'],
    rows: [
      [text('North 40'), { t: 'date', v: '2026-12-01' }, number('2'), number('99000.3'), number('49500.15')],
      [text('North 40'), EMPTY, number('1'), number('51000'), EMPTY],
      [EMPTY, { t: 'date', v: '2026-12-02' }, number('1'), { t: 'digits', v: '44000000530810539.62' }, number('30999.5')],
    ] });
  // One grouping, by month and by a number: a month is written by its name, a number as a number.
  const months: SummaryResult = { ...result, groups: [{ value: '2026-12-01', label: 'December 2026', count: 4, values: ['1', '1'], groups: null }] };
  expect(summaryLines({ ...report, groups: [{ fieldId: 'date', bucket: 'month', dir: 'asc' }] }, table, ['date'], months).rows[0]!.slice(0, 2)).toEqual([text('December 2026'), number('4')]);
  const numbers: SummaryResult = { ...result, groups: [{ value: '1250.5', label: '1250.5', count: 4, values: ['1', '1'], groups: null }] };
  expect(summaryLines({ ...report, groups: [{ fieldId: 'net', bucket: null, dir: 'asc' }] }, table, ['number'], numbers).rows[0]![0]).toEqual(number('1250.5'));
});
```

```ts
// server/test/report-records.test.ts
import type { ExportRecord } from '../src/export/rows.js';
import { authorize } from '../src/access/authorize.js';
import { RecordStore, type ReportRecords, type StoreLog } from '../src/records/store.js';
import { updateField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide } from './shop.js';
import { NOW, buildWorkshop, list, plant, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();
const col = (id: string) => quoteIdent(columnName(id));

/** Every record of a list as the store gives them for a file, read to the end. */
async function all(w: Workshop, body: Parameters<RecordStore['reportRecords']>[2], store = w.store) {
  return store.reportRecords(w.ctx, w.workOrders, body, async (records) => {
    const batches: ExportRecord[][] = [];
    for await (const batch of records.batches()) batches.push(batch);
    return { fields: records.fields.map((f) => f.name), kinds: records.kinds, total: records.total, batches };
  });
}

test('every record of a list, in the report\'s order, 500 at a time; the grouped field first when it is not shown; numbers as their exact text', async () => {
  const w = await buildWorkshop(makeHarness);
  const machines = [w.m.kubota.id, w.m.jd.id, null];
  await plant(w, 1234, (i) => ({ machine: machines[i % 3]!, status: 'Open', due: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, cost: `${i}.5` }));
  const big = await w.order({ title: 'Big', machine: w.m.jd.id, due: '2026-12-01', cost: '999999999999999.999999' });
  const exact = await w.order({ title: 'Exact', machine: w.m.jd.id, due: '2026-12-01', cost: '123456789012.345678' });
  const body = list({ columns: [w.f.title, w.f.cost, w.f.doubled, w.f.machineMake, w.f.due, w.f.done], sort: [{ fieldId: w.f.due, dir: 'desc' }],
    groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' } });
  const got = await all(w, body);
  expect([got.fields, got.kinds, got.total, got.batches.map((b) => b.length)])
    .toEqual([['Equipment', 'Title', 'Cost', 'Doubled', 'Make', 'Due', 'Done'], ['link', 'text', 'number', 'number', 'text', 'date', 'checkbox'], 1236, [500, 500, 236]]);
  // The same order the report's pages have: machine by name with none last, then Due descending, then record id.
  const records = got.batches.flat();
  const paged: string[] = [];
  for (let page = 1; page <= 13; page++) paged.push(...(await w.store.reportPage(w.ctx, w.workOrders, body, page)).records.map((r) => r.id));
  expect(records.map((r) => r.id)).toEqual(paged);
  expect(new Set(paged).size).toBe(1236);
  // Values as the database holds them: a number is text with every digit, a link has its record's name, a date is a day.
  const values = (id: string) => records.find((r) => r.id === id)!.values;
  expect(values(big.id)).toMatchObject({ [w.f.title]: 'Big', [w.f.cost]: '999999999999999.999999',
    [w.f.machine]: { id: w.m.jd.id, label: 'JD 8245R' }, [w.f.machineMake]: 'Deere', [w.f.due]: '2026-12-01', [w.f.done]: false });
  expect([values(exact.id)[w.f.cost], values(exact.id)[w.f.doubled]]).toEqual(['123456789012.345678', '246913578024.691356']);
  // A list that shows its grouped field keeps it where it is shown, and an ungrouped list has only its fields.
  expect((await all(w, { ...body, columns: [w.f.title, w.f.machine] })).fields).toEqual(['Title', 'Equipment']);
  expect((await all(w, { ...body, groupBy: null, columns: [w.f.title] })).fields).toEqual(['Title']);
});

test('a file is of one instant: records changed, deleted or added while it is read are as they were when it began', async () => {
  const w = await buildWorkshop(makeHarness);
  await plant(w, 1200, (i) => ({ machine: null, status: 'Open', due: null, cost: `${i}` }));
  const t = qualified(w.ctx.accountId, w.workOrders.id);
  const body = list({ columns: [w.f.title, w.f.cost] });
  const seen = await w.store.reportRecords(w.ctx, w.workOrders, body, async (records) => {
    const out: ExportRecord[] = [];
    let first = true;
    for await (const batch of records.batches()) {
      out.push(...batch);
      if (!first) continue;
      first = false;
      // After the first 500 are read, on other connections: record 600 changes, 700 is deleted, a new one is added.
      await w.h.pool.query(`update ${t} set ${col(w.f.title)} = 'Changed' where id = 600`);
      await w.h.pool.query(`delete from ${t} where id = 700`);
      await w.order({ title: 'Added', cost: '1' });
    }
    return { total: records.total, out };
  });
  expect([seen.total, seen.out.length, seen.out[599]!.values[w.f.title], seen.out[699]!.id, seen.out.some((r) => r.values[w.f.title] === 'Added')])
    .toEqual([1200, 1200, 'WO 600', '700', false]);
  // The next file has them as they are now.
  const after = await all(w, body);
  expect([after.total, after.batches.flat()[599]!.values[w.f.title]]).toEqual([1200, 'Changed']);
});

test('a file holds what the reader may see: the record filter chooses its records, and a hidden field is not in it', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'Mine', status: 'Open', cost: '1' });
  await w.order({ title: 'Theirs', status: 'Done', cost: '2' });
  const limited = new RecordStore(w.h.pool, byTable({ [w.workOrders.id]: {
    ...hide([w.f.cost]), recordFilter: { sql: `${col(w.f.status)} = ?`, params: ['Open'] } } }), { now: () => NOW });
  const got = await all(w, list({ columns: [w.f.title, w.f.cost, w.f.status] }), limited);
  expect([got.fields, got.total, got.batches.flat().map((r) => r.values)]).toEqual([['Title', 'Status'], 1, [expect.objectContaining({ [w.f.title]: 'Mine' })]]);
  expect(Object.hasOwn(got.batches[0]![0]!.values, w.f.cost)).toBe(false);
});

test('50,000 records is the most one file holds: one more is refused before anything is read; a report that no longer fits, another app\'s table and a cut-off read answer as a run does', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 15_000 }));
  await plant(w, 50_001, () => ({ machine: null, status: 'Open', due: null, cost: '1' }));
  const body = list({ columns: [w.f.title] });
  const used = vi.fn(async (records: ReportRecords) => records.total);
  await expect(w.store.reportRecords(w.ctx, w.workOrders, body, used)).rejects.toMatchObject({ code: 'invalid',
    message: 'This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.' });
  expect(used).not.toHaveBeenCalled();
  await w.h.pool.query(`delete from ${qualified(w.ctx.accountId, w.workOrders.id)} where id = 1`);
  expect(await w.store.reportRecords(w.ctx, w.workOrders, body, used)).toBe(50_000);

  await updateField(w.h.pool, w.ctx, w.f.doubled, { config: { expression: '"x"' } });
  await w.reload();
  await expect(w.store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title], totals: [{ fieldId: w.f.doubled, fn: 'sum' }] }), used)).rejects.toMatchObject({
    code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'totals.0': 'Only a field that holds numbers can be totalled' } });
  const other = await buildWorkshop(async () => w.h);
  await expect(w.store.reportRecords(w.ctx, other.workOrders, list({ columns: [other.f.title] }), used)).rejects.toMatchObject({ code: 'not_found' });
  expect(used).toHaveBeenCalledTimes(1);
  // Every connection is given back, whatever happened: twelve more files on a pool of ten.
  for (let i = 0; i < 12; i++) {
    await w.store.reportRecords(w.ctx, w.workOrders, body, async () => { throw new Error('the writer failed'); }).catch((err: Error) => expect(err.message).toBe('the writer failed'));
  }
  expect([w.h.pool.waitingCount, w.h.pool.totalCount - w.h.pool.idleCount]).toEqual([0, 0]);
}, 120_000);

test('a read for a file cut off by the statement time limit answers busy in the report\'s words, and its connection is given back', async () => {
  const w = await buildWorkshop(() => makeHarness({ statementTimeoutMs: 300 }));
  await w.order({ title: 'a' });
  const lines: unknown[][] = [];
  const log: StoreLog = { warn: (...args) => { lines.push(args); } };
  const store = new RecordStore(w.h.pool, authorize, { log, now: () => NOW });
  const holder = await w.h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(w.ctx.accountId, w.workOrders.id)} in access exclusive mode`);
    await expect(store.reportRecords(w.ctx, w.workOrders, list({ columns: [w.f.title] }), async (r) => r.total)).rejects.toMatchObject({
      code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(lines).toEqual([[{ pgCode: '57014', pgMessage: 'canceling statement due to statement timeout' }, 'reports answered busy']]);
  expect(w.h.pool.totalCount - w.h.pool.idleCount).toBe(0);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- export-rows report-records`
Expected: FAIL: cannot find module `../src/export/rows.js`; `w.store.reportRecords is not a function`.

- [ ] **Step 3: Write `rows.ts`, `rowToExport` and `reportRecords`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. The test that plants 50,001 records takes a few seconds.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: every record of a list read under one snapshot in batches, and a report's lines as cells for a file"
```

---

### Task 11: The CSV and .xlsx writers, the export and its route

**Files:**
- Create: `server/src/export/csv.ts`, `server/src/export/zip.ts`, `server/src/export/xlsx.ts`, `server/src/reports/export.ts`, `server/test/export-files.test.ts`, `server/test/report-export.test.ts`
- Modify: `server/package.json` and `package-lock.json` (`npm install -D fflate@^0.8.3 -w server`), `server/src/reports/service.ts` (`storedReport`, used by `runReport`; `plainlyReports` exported), `server/src/reports/routes.ts` (the export route; `registerReportRoutes` takes `exportDir`), `server/src/app.ts` (`AppDeps.exportDir?: string`, passed on with the rest of `deps`), `server/src/main.ts` (`await clearExports(tmpdir())` after the migrations), `server/test/harness.ts` (`Harness.exportDir`: `<filesDir>-exports`, given to `buildApp` and removed with the files directory when the harness closes)
- Test: `server/test/export-files.test.ts`, `server/test/report-export.test.ts`, `server/test/reports.routes.test.ts`

**Interfaces:**
- Consumes: `ExportCell`, `listLines`, `summaryLines`, `reportRecords` (Task 10); `REPORT_MESSAGES.exportFormat`, `exportTruncated`, `exportUnmade`, `ExportFormat` (Task 2); `contentDisposition` (`server/src/files/routes.ts`); `cleanFileName` (`@shortline/shared/files`); `todayIn`; `accountTimeZone`; `fieldValueKind`; `node:zlib` (`createDeflateRaw`, `crc32`).
- Produces (`ExportFile` is in Shared Types):

```ts
// server/src/export/csv.ts
/** Text a spreadsheet must show and never run: an apostrophe is put before text whose first character is `=`, `+`, `-`, `@`, a tab or a carriage return. */
export function guarded(text: string): string;
export function csvCell(cell: ExportCell): string;
export function writeCsv(header: string[], rows: AsyncIterable<ExportCell[]> | Iterable<ExportCell[]>, out: Writable): Promise<void>;
// server/src/export/zip.ts
export class ZipWriter {
  constructor(out: Writable);
  file(name: string, content: AsyncIterable<string | Buffer> | Iterable<string | Buffer>): Promise<void>;
  end(): Promise<void>;
}
// server/src/export/xlsx.ts
export function columnLetters(index: number): string;      // 0 is A, 26 is AA
export function xmlText(text: string): string;
export function dateSerial(day: string): number | null;    // null before 1900-03-01
export function writeXlsx(header: string[], rows: AsyncIterable<ExportCell[]> | Iterable<ExportCell[]>, out: Writable): Promise<void>;
// server/src/reports/service.ts
/** A saved report as it is run: its name, its stored definition and its table, once the caller is known to be allowed to view it. */
export async function storedReport(pool: Pool, ctx: AccessContext, reportId: string): Promise<{ name: string; body: ReportBody; table: TableDef }>;
// server/src/reports/export.ts
export const EXPORT_FORMATS: readonly ExportFormat[];      // csv, xlsx
export function exportFileName(reportName: string, day: string, format: ExportFormat): string;
export async function clearExports(dir: string): Promise<void>;
export async function exportReport(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, format: ExportFormat, opts: { dir: string; now?: () => Date }): Promise<ExportFile>;
// server/src/reports/routes.ts
export const FILE_SIZE_HEADER = 'x-file-size';
export function registerReportRoutes(app: FastifyInstance, deps: { pool: Pool; exportDir?: string }): void;
```

- Both writers write to `out`, wait for `drain` whenever a write is not taken at once, end `out`, and resolve when it has finished. Neither holds more than 500 rows of text at a time.
- CSV: the bytes start with the UTF-8 byte-order mark; the header is the names as `text` cells; every line, the last too, ends with CRLF. `csvCell`: `empty` is nothing; `text` is `guarded`, then put in double quotes with its quotes doubled when it holds a comma, a quote, a CR or an LF; `digits` is the digits after an apostrophe; `number` and `date` are their text.
- `ZipWriter`: each entry is a local header (signature `0x04034b50`, version 20, flags `0x0808`: sizes follow the data, names are UTF-8; method 8; time 0 and date `0x21`, which is 1980-01-01; checksum and sizes zero), the name, the content deflated as it comes (`createDeflateRaw`, the checksum kept with `crc32(chunk, soFar)`), then a data descriptor (`0x08074b50`, checksum, packed size, size). `end()` writes a directory entry for each (`0x02014b50`, the same flags and method, the checksum and sizes, the entry's offset) and the end record (`0x06054b50`). No ZIP64 records: the largest file measured is 7 MB.
- `.xlsx`: six entries in this order: `[Content_Types].xml`, `_rels/.rels`, `xl/workbook.xml` (one sheet named `Report`), `xl/_rels/workbook.xml.rels`, `xl/styles.xml`, `xl/worksheets/sheet1.xml`; no shared strings part. The styles have three cell formats by position: 0 plain, 1 bold, 2 the custom number format 164 `yyyy\-mm\-dd`; and the two fills a spreadsheet expects (`none`, `gray125`). The sheet freezes its first line (`<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`) and holds one `<row r="n">` a line, each cell with its reference: the header as inline strings with `s="1"`; `text` and `digits` as `<c r="A2" t="inlineStr"><is><t xml:space="preserve">…</t></is></c>`; `number` as `<c r="C2"><v>50000.1</v></c>`; `date` as `<c r="B2" s="2"><v>46357</v></c>`, the days since 1899-12-30, or as an inline string of the day when it is before 1900-03-01 (spreadsheets count a leap day in 1900 that never was); `empty` as no cell. `xmlText` escapes `&`, `<` and `>`, writes a control character other than tab and line feed, U+FFFE and U+FFFF as `_xHHHH_` (four upper-case hex digits), and writes the underscore of text that already reads `_xHHHH_` as `_x005F_`.
- `exportFileName`: the report's name with each of `\ / : * ? " < > |` made a space and runs of white space made one space, then `cleanFileName`; `Report` when nothing is left; then a space, the day and `.csv` or `.xlsx`.
- `exportReport`, under `plainlyReports(store.log, 'read', …)`: `storedReport` (so another app's report is `not_found` and a reader without `view` is `forbidden`, as for a run); the day is `todayIn(await accountTimeZone(pool, ctx.accountId), now())`; a folder of its own is made in `opts.dir` (made if it is missing) with `mkdtemp` and the prefix `shortline-export-`, and the file is `report.<format>` in it. A list is written inside `store.reportRecords` from `listLines`; a summary is `store.summarise`, refused as `invalid` with `REPORT_MESSAGES.exportTruncated` when it is truncated, then written from `summaryLines` with the groupings' kinds worked out as the store works them out (the table and the tables of its own app it reads from). The answer is the file's path, name, size (`stat`) and content type (`text/csv; charset=utf-8`; `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) and `remove()`, which removes the folder. Whatever fails, the folder is removed before the failure is passed on. A failure of the file system (an error that has a `syscall`: the folder could not be made, the disk is full) is `busy` with `REPORT_MESSAGES.exportUnmade`, logged through `store.log.warn({ pgCode: '', pgMessage: <its code> }, 'reports export answered busy')`; the write stream's `error` is listened for from the moment it is opened, so it is never an uncaught error.
- `clearExports(dir)` removes every entry of `dir` whose name starts `shortline-export-`, and does nothing for a `dir` that is not there.
- The route, `GET /api/reports/:reportId/export`: `?format=` must be one text that is `csv` or `xlsx`, else 422 `REPORT_MESSAGES.exportFormat` before any query; then the report's context as the other report routes find it, and `exportReport` with `deps.exportDir ?? tmpdir()`. The answer streams the file (`createReadStream`) with `content-type`, `content-length` and `x-file-size` (the file's size), `content-disposition: contentDisposition(null, file.name)`, `cache-control: no-store` and `x-content-type-options: nosniff`; when the stream closes, however the answer ended, `file.remove()` is called. Every failure happened before this point, so it is the usual JSON answer and no header of a file is sent with it.

- [ ] **Step 1: Add the zip reader for the tests**

Run: `npm install -D fflate@^0.8.3 -w server`
Expected: `server/package.json` gains `"fflate": "^0.8.3"` under `devDependencies`, and `package-lock.json` one package.

- [ ] **Step 2: Write the failing tests**

```ts
// server/test/export-files.test.ts
import { PassThrough, Writable } from 'node:stream';
import { crc32, inflateRawSync } from 'node:zlib';
import { strFromU8, unzipSync } from 'fflate';
import { csvCell, guarded, writeCsv } from '../src/export/csv.js';
import type { ExportCell } from '../src/export/rows.js';
import { columnLetters, dateSerial, writeXlsx, xmlText } from '../src/export/xlsx.js';

const text = (v: string): ExportCell => ({ t: 'text', v });
const number = (v: string): ExportCell => ({ t: 'number', v });
const EMPTY: ExportCell = { t: 'empty' };

/** Everything a writer wrote to its stream, once it has ended it. */
async function written(write: (out: Writable) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (c: Buffer) => chunks.push(c));
  await write(out);
  return Buffer.concat(chunks);
}

/** A zip's entries as its directory lists them, each checked against the bytes the file really holds. */
function entriesOf(zip: Buffer) {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  expect(at + zip.readUInt32LE(end + 12)).toBe(end);
  const entries: { name: string; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const [flags, method, crc, packed, size] = [zip.readUInt16LE(at + 8), zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    // The entry itself: its header names the same file, its data inflates to the size and checksum the directory gives,
    // and the descriptor after the data says the same.
    expect([zip.readUInt32LE(offset), zip.readUInt16LE(offset + 6), zip.readUInt16LE(offset + 8)]).toEqual([0x04034b50, flags, method]);
    expect([flags & 0x0008, method]).toEqual([0x0008, 8]);
    const dataAt = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    expect(zip.toString('utf8', offset + 30, offset + 30 + nameLength)).toBe(name);
    const data = inflateRawSync(zip.subarray(dataAt, dataAt + packed));
    expect([name, data.length, crc32(data)]).toEqual([name, size, crc]);
    expect([zip.readUInt32LE(dataAt + packed), zip.readUInt32LE(dataAt + packed + 4), zip.readUInt32LE(dataAt + packed + 8), zip.readUInt32LE(dataAt + packed + 12)])
      .toEqual([0x08074b50, crc, packed, size]);
    entries.push({ name, size });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  expect(at).toBe(end);
  return entries;
}

/** The worksheet of a workbook, read back with a zip reader, as the XML of each of its rows' cells by position. */
function sheetOf(xlsx: Buffer) {
  const files = unzipSync(new Uint8Array(xlsx));
  const xml = strFromU8(files['xl/worksheets/sheet1.xml']!);
  const cells = new Map<string, string>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*>.*?<\/c>/gs)) cells.set(m[1]!, m[0]);
  return { files, xml, cells };
}

test('CSV: text that a spreadsheet would run is written with an apostrophe before it; numbers written as numbers are not', () => {
  expect(['=1+1', '+1', '-1', '@SUM(A1)', '\t=1+1', '\r=1+1', '=HYPERLINK("http://x","y")'].map(guarded))
    .toEqual(["'=1+1", "'+1", "'-1", "'@SUM(A1)", "'\t=1+1", "'\r=1+1", "'=HYPERLINK(\"http://x\",\"y\")"]);
  // Only the first character decides: a space first is left as it is, as is anything else.
  expect([' =1+1', 'a=1', '1+1', '', 'Corn', '\n=1+1'].map(guarded)).toEqual([' =1+1', 'a=1', '1+1', '', 'Corn', '\n=1+1']);
  expect([csvCell(text('=1+1')), csvCell(number('-1')), csvCell(number('1250.5')), csvCell({ t: 'date', v: '2026-12-01' }), csvCell(EMPTY)])
    .toEqual(["'=1+1", '-1', '1250.5', '2026-12-01', '']);
  expect(csvCell({ t: 'digits', v: '44000000530810539.62' })).toBe("'44000000530810539.62");
  // Guarded first, then quoted when it holds a comma, a quote or a line break, with quotes doubled.
  expect([csvCell(text('=HYPERLINK("http://x","y")')), csvCell(text('a,b')), csvCell(text('say "hi"')), csvCell(text('two\nlines')), csvCell(text('a\rb')), csvCell(text(' padded '))])
    .toEqual(['"\'=HYPERLINK(""http://x"",""y"")"', '"a,b"', '"say ""hi"""', '"two\nlines"', '"a\rb"', ' padded ']);
});

test('CSV: UTF-8 with a byte-order mark, a header line, CRLF after every line, the last included', async () => {
  const rows: ExportCell[][] = [
    [text('T-1'), { t: 'date', v: '2026-12-01' }, number('50000.1'), text('Yes'), EMPTY],
    [text('Café, "North"'), EMPTY, number('-30999.5'), text('No'), text('=1+1')],
  ];
  const csv = await written((out) => writeCsv(['Ticket', 'Date', 'Net', 'Paid', '=Notes'], rows, out));
  expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(csv.subarray(3).toString('utf8')).toBe(
    "Ticket,Date,Net,Paid,'=Notes\r\n"
    + 'T-1,2026-12-01,50000.1,Yes,\r\n'
    + '"Café, ""North""",,-30999.5,No,\'=1+1\r\n');
  // No rows: the header alone.
  expect((await written((out) => writeCsv(['A'], [], out))).toString('utf8')).toBe('﻿A\r\n');
});

test('.xlsx: a zip of six parts whose sizes and checksums are right, with one worksheet read back cell by cell', async () => {
  const rows: ExportCell[][] = [
    [text('T-1'), { t: 'date', v: '2026-12-01' }, number('50000.1'), text('Yes'), EMPTY, { t: 'digits', v: '44000000530810539.62' }],
    [text('=HYPERLINK("http://x","y")'), { t: 'date', v: '1900-02-28' }, number('-30999.5'), text('No'), text('a < b & c > d'), EMPTY],
  ];
  const xlsx = await written((out) => writeXlsx(['Ticket', 'Date', 'Net', 'Paid', 'Notes', 'Big'], rows, out));
  expect(entriesOf(xlsx).map((e) => e.name)).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']);
  const { files, xml, cells } = sheetOf(xlsx);
  // The header: bold (style 1), text; frozen so it stays while the records scroll.
  expect(cells.get('A1')).toBe('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Ticket</t></is></c>');
  expect(xml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
  // Text is an inline string, a number a number, a day a date (style 2) by its serial number.
  expect(cells.get('A2')).toBe('<c r="A2" t="inlineStr"><is><t xml:space="preserve">T-1</t></is></c>');
  expect(cells.get('B2')).toBe('<c r="B2" s="2"><v>46357</v></c>');
  expect(cells.get('C2')).toBe('<c r="C2"><v>50000.1</v></c>');
  expect(cells.get('C3')).toBe('<c r="C3"><v>-30999.5</v></c>');
  expect(cells.has('E2')).toBe(false);
  // A number too long for a spreadsheet's number, and a day before 1900-03-01, are text.
  expect(cells.get('F2')).toBe('<c r="F2" t="inlineStr"><is><t xml:space="preserve">44000000530810539.62</t></is></c>');
  expect(cells.get('B3')).toBe('<c r="B3" t="inlineStr"><is><t xml:space="preserve">1900-02-28</t></is></c>');
  // Text that looks like a formula is a string like any other: the file holds no formula at all.
  expect(cells.get('A3')).toBe('<c r="A3" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK("http://x","y")</t></is></c>');
  expect(xml).not.toMatch(/<f[ >]/);
  expect(cells.get('E3')).toContain('a &lt; b &amp; c &gt; d');
  expect(strFromU8(files['xl/styles.xml']!)).toContain('<numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/>');
  expect(strFromU8(files['xl/workbook.xml']!)).toContain('<sheet name="Report" sheetId="1" r:id="rId1"/>');
  expect(Object.keys(files)).not.toContain('xl/sharedStrings.xml');
});

test('.xlsx: characters XML cannot carry are written as spreadsheets write them; days are counted from 1899-12-30; columns past Z are lettered on', () => {
  expect(xmlText('tab\tline\nkept')).toBe('tab\tline\nkept');
  expect(xmlText('a\u0001b\rc\u000bd￾')).toBe('a_x0001_b_x000D_c_x000B_d_xFFFE_');
  expect(xmlText('_x0041_ is not A, and _x12 is itself')).toBe('_x005F_x0041_ is not A, and _x12 is itself');
  expect(['1900-03-01', '1970-01-01', '2026-12-01', '9999-12-31', '1900-02-28', '0001-01-01'].map(dateSerial)).toEqual([61, 25569, 46357, 2958465, null, null]);
  expect([0, 25, 26, 27, 30, 701, 702].map(columnLetters)).toEqual(['A', 'Z', 'AA', 'AB', 'AE', 'ZZ', 'AAA']);
});

test('.xlsx: 20,000 rows of 31 cells through a slow reader are one sound worksheet, the 31st column lettered AE', async () => {
  async function* rows() {
    for (let i = 1; i <= 20_000; i++) yield [text(`Record ${i}`), ...Array.from({ length: 30 }, (_, c): ExportCell => number(`${i}.${c}`))];
  }
  const chunks: Buffer[] = [];
  // Takes a little at a time, so the writer has to wait for it.
  const slow = new Writable({ highWaterMark: 1024, write(chunk: Buffer, _enc, done) { chunks.push(chunk); setImmediate(done); } });
  await writeXlsx(Array.from({ length: 31 }, (_, c) => `F${c}`), rows(), slow);
  const xlsx = Buffer.concat(chunks);
  const sheet = entriesOf(xlsx).find((e) => e.name === 'xl/worksheets/sheet1.xml')!;
  expect(sheet.size).toBeGreaterThan(10_000_000);
  expect(xlsx.length).toBeLessThan(sheet.size / 3);
  const { xml, cells } = sheetOf(xlsx);
  expect((xml.match(/<row /g) ?? []).length).toBe(20_001);
  expect([cells.get('AE1'), cells.get('A20001'), cells.get('AE20001')]).toEqual([
    '<c r="AE1" s="1" t="inlineStr"><is><t xml:space="preserve">F30</t></is></c>',
    '<c r="A20001" t="inlineStr"><is><t xml:space="preserve">Record 20000</t></is></c>', '<c r="AE20001"><v>20000.29</v></c>']);
}, 60_000);
```

```ts
// server/test/report-export.test.ts
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { ReportBody } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { clearExports, exportFileName, exportReport } from '../src/reports/export.js';
import { createReport } from '../src/reports/service.js';
import { addField } from '../src/schema/service.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { NOW, buildWorkshop, list, plant, summary, type Workshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** Work Orders with a Notes text field and a Ticket photo field, three work orders, and the list Loads-like report of them. */
async function exporting() {
  const w = await buildWorkshop(makeHarness);
  const notes = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Notes', type: 'text' })).id;
  const photo = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Ticket photo', type: 'attachment' })).id;
  await w.reload();
  const a = await w.store.create(w.ctx, w.workOrders, { [w.f.title]: 'Belt, "front"', [w.f.machine]: w.m.jd.id, [w.f.due]: '2026-12-01', [w.f.cost]: '1250.50', [w.f.done]: true,
    [notes]: '=HYPERLINK("http://evil.example","Click")' });
  await w.store.create(w.ctx, w.workOrders, { [w.f.title]: 'Filter', [w.f.machine]: w.m.kubota.id, [w.f.due]: '2026-12-02', [w.f.cost]: '999999999999999.999999', [notes]: ' =1+1' });
  await w.store.create(w.ctx, w.workOrders, { [w.f.title]: '-1', [notes]: 'two\nlines' });
  for (const name of ['ticket 1.jpg', '=cmd.pdf']) {
    await storedFile(w.h, { accountId: w.ctx.accountId, tableId: w.workOrders.id, fieldId: photo, uploadedBy: w.ctx.userId, recordId: a.id, name });
  }
  const body: ReportBody = list({ columns: [w.f.title, w.f.due, w.f.cost, w.f.done, notes, photo], sort: [{ fieldId: w.f.due, dir: 'asc' }],
    groupBy: { fieldId: w.f.machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: w.f.cost, fn: 'sum' }] });
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Work orders: all/every "one"?', ...body });
  return { w, notes, photo, report };
}
const opts = (w: Workshop) => ({ dir: w.h.exportDir, now: () => NOW });

test('a list as a CSV file: every record on a line of its own in the report\'s order, no group or total lines, the name made from the report and the account\'s day', async () => {
  const { w, report } = await exporting();
  // 2026-12-08 at 20:30 UTC is already the 9th in Auckland.
  await w.h.pool.query(`update core.accounts set time_zone = 'Pacific/Auckland' where id = $1`, [w.ctx.accountId]);
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w));
  expect([file.name, file.contentType]).toEqual(['Work orders all every one 2026-12-09.csv', 'text/csv; charset=utf-8']);
  const bytes = await readFile(file.path);
  expect(file.size).toBe(bytes.length);
  expect(bytes.toString('utf8')).toBe(
    '﻿Equipment,Title,Due,Cost,Done,Notes,Ticket photo\r\n'
    + 'JD 8245R,"Belt, ""front""",2026-12-01,1250.5,Yes,"\'=HYPERLINK(""http://evil.example"",""Click"")",ticket 1.jpg; =cmd.pdf\r\n'
    + "Kubota M7,Filter,2026-12-02,'999999999999999.999999,No, =1+1,\r\n"
    + ",'-1,,,No,\"two\nlines\",\r\n");
  await file.remove();
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('the same list as an .xlsx file: the same cells, numbers as numbers, days as dates, and text that looks like a formula as text', async () => {
  const { w, report } = await exporting();
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'xlsx', opts(w));
  expect([file.name, file.contentType]).toEqual(['Work orders all every one 2026-12-08.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
  const xml = strFromU8(unzipSync(new Uint8Array(await readFile(file.path)))['xl/worksheets/sheet1.xml']!);
  const cell = (ref: string) => new RegExp(`<c r="${ref}"[^>]*>.*?</c>`, 's').exec(xml)?.[0] ?? null;
  const shown = (ref: string) => /<t xml:space="preserve">(.*?)<\/t>/s.exec(cell(ref) ?? '')?.[1] ?? null;
  expect(['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1'].map(shown)).toEqual(['Equipment', 'Title', 'Due', 'Cost', 'Done', 'Notes', 'Ticket photo']);
  expect([shown('A2'), shown('B2'), cell('C2'), cell('D2'), shown('E2'), shown('F2'), shown('G2')]).toEqual([
    'JD 8245R', 'Belt, "front"', '<c r="C2" s="2"><v>46357</v></c>', '<c r="D2"><v>1250.5</v></c>', 'Yes', '=HYPERLINK("http://evil.example","Click")', 'ticket 1.jpg; =cmd.pdf']);
  expect([shown('D3'), shown('F3'), cell('A4'), shown('B4'), cell('C4'), shown('F4')]).toEqual(['999999999999999.999999', ' =1+1', null, '-1', null, 'two\nlines']);
  expect([(xml.match(/<row /g) ?? []).length, /<f[ >]/.test(xml)]).toEqual([4, false]);
  await file.remove();
});

test('a summary as a file is its table without the grand total; one cut off at 1,000 groups is refused, and nothing is left behind', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.order({ title: 'a', machine: w.m.jd.id, due: '2026-12-01', cost: '0.1' });
  await w.order({ title: 'b', machine: w.m.jd.id, due: '2026-12-01', cost: '0.2' });
  await w.order({ title: 'c', due: '2026-11-30', cost: '5' });
  const parts = summary({ groups: [{ fieldId: w.f.machine, bucket: null, dir: 'asc' }, { fieldId: w.f.due, bucket: 'day', dir: 'asc' }],
    values: [{ fieldId: w.f.cost, fn: 'sum' }, { fieldId: w.f.cost, fn: 'avg' }], chart: { type: 'line', value: 1 } });
  const report = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'Cost by machine', ...parts });
  const file = await exportReport(w.h.pool, w.store, w.ctx, report.id, 'csv', opts(w));
  expect((await readFile(file.path)).toString('utf8')).toBe(
    '﻿Equipment,Due,Count,Sum of Cost,Average of Cost\r\nJD 8245R,2026-12-01,2,0.3,0.15\r\n,2026-11-30,1,5,5\r\n');
  await file.remove();

  await plant(w, 1001, (i) => ({ machine: null, status: null, due: null, cost: `${i}` }));
  const wide = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, { name: 'By title', ...summary({ groups: [{ fieldId: w.f.title, bucket: null, dir: 'asc' }] }) });
  await expect(exportReport(w.h.pool, w.store, w.ctx, wide.id, 'xlsx', opts(w))).rejects.toMatchObject({ code: 'invalid',
    message: "This summary has more than 1,000 groups, so it can't be exported whole. Narrow its filter and try again." });
  expect(await readdir(w.h.exportDir)).toEqual([]);
});

test('a file that cannot be written answers busy in plain words and is logged; a report that is gone is not found; neither leaves anything behind', async () => {
  const { w, report } = await exporting();
  const lines: unknown[][] = [];
  const store = new RecordStore(w.h.pool, authorize, { log: { warn: (...args) => { lines.push(args); } }, now: () => NOW });
  // The export folder's place is taken by a file, so no folder can be made in it.
  await mkdir(w.h.exportDir, { recursive: true });
  const blocked = join(w.h.exportDir, 'not-a-folder');
  await writeFile(blocked, 'x');
  await expect(exportReport(w.h.pool, store, w.ctx, report.id, 'csv', { dir: blocked })).rejects.toMatchObject({ code: 'busy', message: "The file couldn't be made right now. Try again later." });
  expect(lines).toEqual([[{ pgCode: '', pgMessage: expect.stringMatching(/^E[A-Z]+$/) }, 'reports export answered busy']]);
  await expect(exportReport(w.h.pool, store, w.ctx, '00000000-0000-4000-8000-000000000000', 'csv', opts(w))).rejects.toMatchObject({ code: 'not_found' });
  expect(await readdir(w.h.exportDir)).toEqual(['not-a-folder']);
});

test('a file\'s name is the report\'s name made safe for a file system, the day and the format; folders left by a server that stopped are cleared', async () => {
  expect(exportFileName('Loads this month', '2026-12-08', 'xlsx')).toBe('Loads this month 2026-12-08.xlsx');
  expect(exportFileName('a/b\\c:d*e?f"g<h>i|j', '2026-12-08', 'csv')).toBe('a b c d e f g h i j 2026-12-08.csv');
  expect(exportFileName('  ..hidden‮\u0007  ', '2026-12-08', 'csv')).toBe('hidden 2026-12-08.csv');
  expect([exportFileName('///', '2026-12-08', 'csv'), exportFileName('...', '2026-12-08', 'csv')]).toEqual(['Report 2026-12-08.csv', 'Report 2026-12-08.csv']);
  expect(exportFileName('Café ✓ 東京', '2026-12-08', 'csv')).toBe('Café ✓ 東京 2026-12-08.csv');

  const h = await makeHarness();
  await mkdir(join(h.exportDir, 'shortline-export-abc123'), { recursive: true });
  await writeFile(join(h.exportDir, 'shortline-export-abc123', 'report.csv'), 'x');
  await mkdir(join(h.exportDir, 'something-else'));
  await clearExports(h.exportDir);
  expect(await readdir(h.exportDir)).toEqual(['something-else']);
  await clearExports(join(h.exportDir, 'does-not-exist'));
});
```

Added at the end of `server/test/reports.routes.test.ts`:

```ts
// server/test/reports.routes.test.ts (added)
test('a report is exported as a file: the whole of it as a download with its name and size, never cached; the file made for it is removed once it is sent', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, name: 'Open work orders' })).json().id as string;
  const { readdir } = await import('node:fs/promises');
  const csv = await s.call('GET', `/api/reports/${id}/export?format=csv`);
  expect(csv.statusCode).toBe(200);
  expect(csv.body).toBe('﻿Title,Cost\r\nLeak,0.1\r\n');
  expect(csv.headers).toMatchObject({ 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-length': String(csv.rawPayload.length), 'x-file-size': String(csv.rawPayload.length) });
  expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="Open work orders \d{4}-\d{2}-\d{2}\.csv"; filename\*=UTF-8''Open%20work%20orders%20\d{4}-\d{2}-\d{2}\.csv$/);
  const xlsx = await s.call('GET', `/api/reports/${id}/export?format=xlsx`);
  expect([xlsx.statusCode, xlsx.headers['content-type'], xlsx.rawPayload.subarray(0, 4)])
    .toEqual([200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from('PK\u0003\u0004', 'latin1')]);
  expect(xlsx.headers['x-file-size']).toBe(String(xlsx.rawPayload.length));
  await vi.waitFor(async () => expect(await readdir(s.h.exportDir)).toEqual([]));
});

test('an export that cannot be made answers as JSON, never as a file: a format that is not one, a report that needs changing, another account\'s report, no session, a member who is not an app admin', async () => {
  const s = await setup();
  const id = (await s.call('POST', `/api/tables/${s.orders}/reports`, s.body)).json().id as string;
  const { readdir } = await import('node:fs/promises');
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    for (const format of ['', '?format=', '?format=pdf', '?format=CSV', '?format=csv&format=xlsx']) {
      query.mockClear();
      const res = await s.call('GET', `/api/reports/${id}/export${format}`);
      expect([format, res.statusCode, res.json()]).toEqual([format, 422, { error: { code: 'invalid', message: 'Choose a CSV file or an Excel file' } }]);
      expect([format, query.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('core.sessions'))]).toEqual([format, []]);
    }
  } finally {
    query.mockRestore();
  }
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = s.as((await s.h.signUpVerified()).cookie);
  const member = s.as((await s.h.invitedMember(s.o.cookie, 'member@example.com')).cookie);
  for (const url of [`/api/reports/${id}/export?format=csv`, `/api/reports/${id}/export?format=xlsx`]) {
    const other = await stranger('GET', url);
    expect([other.statusCode, other.json(), other.headers['content-disposition']]).toEqual([404, notFound, undefined]);
    expect([(await member('GET', url)).statusCode, (await s.h.app.inject({ method: 'GET', url })).statusCode]).toEqual([403, 401]);
  }
  for (const bad of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
    const res = await s.call('GET', `/api/reports/${bad}/export?format=csv`);
    expect([res.statusCode, res.json()]).toEqual([404, notFound]);
  }
  // The Cost field becomes a formula that holds text: the report's total no longer fits it.
  expect((await s.call('DELETE', `/api/reports/${id}`)).statusCode).toBe(204);
  const total = (await s.call('POST', `/api/tables/${s.orders}/fields`, { name: 'Twice', type: 'formula', config: { expression: '[Cost] * 2' } })).json().id as string;
  const made = await s.call('POST', `/api/tables/${s.orders}/reports`, { ...s.body, columns: [s.title, total], totals: [{ fieldId: total, fn: 'sum' }] });
  expect(made.statusCode).toBe(201);
  expect((await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '"x"' } })).statusCode).toBe(200);
  const broken = await s.call('GET', `/api/reports/${made.json().id as string}/export?format=xlsx`);
  expect([broken.statusCode, broken.headers['content-type'], broken.headers['content-disposition'], broken.json()]).toEqual([422, 'application/json; charset=utf-8', undefined,
    { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'totals.0': 'Only a field that holds numbers can be totalled' } } }]);
  expect(await readdir(s.h.exportDir).catch(() => [])).toEqual([]);
});
```

- [ ] **Step 3: Run them to confirm they fail**

Run: `npm test -w server -- export-files report-export reports.routes`
Expected: FAIL: cannot find module `../src/export/csv.js`; cannot find module `../src/reports/export.js`; the export route answers 404.

- [ ] **Step 4: Write the writers, `storedReport`, `export.ts`, the route, and the harness's and the app's export folder**

- [ ] **Step 5: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 6: Open a workbook the writer made with LibreOffice, and compare it with the CSV**

With LibreOffice installed (`soffice` on the path), from the repository's root, write this as `/tmp/export-check/check.mts` with `<repo>` replaced by the repository's path, and run it and the two commands after it:

```ts
import { createWriteStream } from 'node:fs';
import { writeCsv } from '<repo>/server/src/export/csv.ts';
import { writeXlsx } from '<repo>/server/src/export/xlsx.ts';
import type { ExportCell } from '<repo>/server/src/export/rows.ts';
const t = (v: string): ExportCell => ({ t: 'text', v });
const header = ['Title', 'Due', 'Cost', 'Done', 'Notes', '=Header'];
const rows: ExportCell[][] = [
  [t('Belt, "front"'), { t: 'date', v: '2026-12-01' }, { t: 'number', v: '1250.5' }, t('Yes'), t('=HYPERLINK("http://evil.example","Click")'), t('=1+1')],
  [t('Filter'), { t: 'date', v: '1900-02-28' }, { t: 'digits', v: '999999999999999.999999' }, t('No'), t(' =1+1'), t('+1')],
  [t('-1'), { t: 'empty' }, { t: 'number', v: '-0.000001' }, t('No'), t('two\nlines'), t('@SUM(A1)')],
  [t('\t=2+2'), { t: 'date', v: '9999-12-31' }, { t: 'number', v: '0' }, t('No'), t('ctl\u0001x & <b> _x0041_'), t('\r=3+3')],
];
await writeXlsx(header, rows, createWriteStream('/tmp/export-check/check.xlsx'));
await writeCsv(header, rows, createWriteStream('/tmp/export-check/check.csv'));
```

```bash
(cd server && npx tsx /tmp/export-check/check.mts)
soffice --headless --convert-to csv --outdir /tmp/export-check/read /tmp/export-check/check.xlsx
cat -A /tmp/export-check/read/check.csv && cat -A /tmp/export-check/check.csv
```

Expected, as LibreOffice 24.2 reads the workbook (first listing), against the CSV the writer made (second): the same cells, but for the CSV's byte-order mark (`M-oM-;M-?`), its CRLF line ends (`^M$`) and the apostrophes that guard its text. In the workbook no cell was worked out as a formula, the 21-digit number has every digit, and the day before 1900-03-01 is text:

```
Title,Due,Cost,Done,Notes,=Header$
"Belt, ""front""",2026-12-01,1250.5,Yes,"=HYPERLINK(""http://evil.example"",""Click"")",=1+1$
Filter,1900-02-28,999999999999999.999999,No, =1+1,+1$
-1,,-0.000001,No,"two$
lines",@SUM(A1)$
^I=2+2,9999-12-31,0,No,ctl^Ax & <b> _x0041_,"^M=3+3"$
```

```
M-oM-;M-?Title,Due,Cost,Done,Notes,'=Header^M$
"Belt, ""front""",2026-12-01,1250.5,Yes,"'=HYPERLINK(""http://evil.example"",""Click"")",'=1+1^M$
Filter,1900-02-28,'999999999999999.999999,No, =1+1,'+1^M$
'-1,,-0.000001,No,"two$
lines",'@SUM(A1)^M$
'^I=2+2,9999-12-31,0,No,ctl^Ax & <b> _x0041_,"'^M=3+3"^M$
```

Remove `/tmp/export-check` afterwards. Nothing of this step is committed.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat: a report exports whole to a CSV file or an Excel file, made in full before any of it is sent"
```

---

### Task 12: Export on the report page

**Files:**
- Create: `web/src/reports/ReportExport.tsx`, `web/src/reports/ReportExport.test.tsx`
- Modify: `web/src/api/client.ts` (`Download`, `CUT_SHORT`, `fileNameOf`, `download`, `saveDownload`), `web/src/reports/api.ts` (`reportExportPath`, `exportReport`), `web/src/reports/ReportPage.tsx` (the actions line holds `<ReportExport reportId={reportId} />` after `Edit report`), `web/src/styles.css`
- Modify (expectations change): `web/src/reports/ReportPage.test.tsx`: the page now has a second status line, the export's, so each `screen.getByRole('status')` of the tests that were there before this stage (eleven, in the tests `the table is named by the report, sits in the box that scrolls, …`, `a cut-off result says so above the table from the first draw, …`, `the page leads back to its table and is drawn while its run loads`, `Try again after a failed Next draws no records while it runs, …`, `Try again answered busy again: …` (three), `after a Try again that worked, …`, `coming back to a report whose run fails …` (two) and `a report kept on screen that now needs changing …`) becomes `rangeLine()`, the helper Task 6 added. What each expects of the line is unchanged.
- Test: `web/src/reports/ReportExport.test.tsx`

**Interfaces:**
- Consumes: `answerFailure`, `ApiFailure` (`web/src/api/client.ts`); the export route and its `X-File-Size` header (Task 11); `isSessionEnded`; `holdProps`; `failureMessage`; `problemPlace`.
- Produces:

```ts
// web/src/api/client.ts
export const CUT_SHORT = "The file didn't arrive whole, so it was not saved. Try again.";
/** The name a `Content-Disposition` header gives: its `filename*` (UTF-8, percent-encoded), else its quoted `filename`, else `download`. */
export function fileNameOf(disposition: string | null): string;
export async function download(path: string): Promise<Download>;
/** Hands the file to the browser as a download; returns the address made for its bytes, for the caller to give up. */
export function saveDownload(file: Download): string;
// web/src/reports/api.ts
export const reportExportPath: (reportId: string, format: ExportFormat) => string;      // <report path>/export?format=<format>
export const exportReport: (reportId: string, format: ExportFormat) => Promise<Download>;
// web/src/reports/ReportExport.tsx
export const EXPORT_PREPARING = 'Preparing the file...';
export const EXPORT_STARTED = 'The download has started.';
export function ReportExport({ reportId }: { reportId: string });
```

- `download`: a `GET` with the session cookie. A request that could not be made, and any answer that is not a success, throw exactly what `api` throws (`answerFailure`, so a session that ended tells its listeners and the sign-in dialog opens). Otherwise the body is read as a `Blob`; a body that cannot be read to its end, or whose size is not the number the `X-File-Size` header gives (when the header is there), throws `new ApiFailure('invalid', CUT_SHORT)`; else `{ blob, name: fileNameOf(Content-Disposition) }`.
- `saveDownload`: `URL.createObjectURL(blob)`; a hidden `a` with that `href` and `download` set to the name is added to the body, clicked and removed; the address is returned. No timer is used.
- `ReportExport` draws, in order: a group (`role="group"`, named `Export`, class `report-export`) holding the word `Export` (hidden from a screen reader, which hears the group's name) and the buttons `CSV file` and `Excel file (.xlsx)`; a status line (`p.export-status`, `role="status"`), there and empty from the start; and the last failure's alert.
  - A press fetches the file (`exportReport`). While it is out both buttons are held with `holdProps` and keep focus, a second press sends nothing, the last alert is taken away, and the status line says `EXPORT_PREPARING`. When the file has come it is handed over with `saveDownload` and the line says `EXPORT_STARTED`. Each message is a new `span` (keyed by a count), so the same words are said again next time.
  - A failure empties the status line. A session that ended shows no alert (the sign-in dialog is over the page; the person presses the button again once signed in). Any other failure is a new alert each time (`div.form-alert.report-problems`, `role="alert"`) with `failureMessage(error)` and, for an `invalid` answer with places, each as `<place by problemPlace>: <message>` in a list.
  - The address `saveDownload` returned is given up (`URL.revokeObjectURL`) when the next file is handed over and when the page is left.
- Until roles exist everyone who can open a report can export it.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/reports/ReportExport.test.tsx
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CUT_SHORT, fileNameOf } from '../api/client';
import { App } from '../App';
import { owner, renderApp } from '../test-utils';
import { openPage1, openView } from './fixtures';

const CSV = '﻿Title,Due,Cost\r\nBelt,2026-11-20,1250.5\r\n';
const NAME = "attachment; filename=\"Open work orders by machine 2026-12-08.csv\"; filename*=UTF-8''Open%20work%20orders%20by%20machine%202026-12-08.csv";
type Answer = { status?: number; body: string; headers?: Record<string, string> };
const json = (status: number, error: object): Answer => ({ status, body: JSON.stringify({ error }) });
const fileAnswer = (body = CSV, size = new Blob([body]).size): Answer => ({ body, headers: { 'Content-Disposition': NAME, 'X-File-Size': String(size), 'Content-Type': 'text/csv; charset=utf-8' } });

/** Answers the report page's reads; each export waits for `gate.release()` and is then answered with `gate.answer`. */
function exporting(answer: Answer) {
  const gate = { release: () => {}, answer, asked: [] as string[] };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/reports/rp1') return JSON.stringify(openView);
    if (url.pathname === '/api/reports/rp1/run') return JSON.stringify(openPage1);
    if (url.pathname === '/api/reports/rp1/export') {
      gate.asked.push(`${url.pathname}${url.search}`);
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: gate.answer.status ?? 200, body: gate.answer.body, headers: gate.answer.headers ?? {} };
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  return gate;
}

// What the page handed to the browser: each link it pressed, and each address it made and gave up.
const saved: { href: string; download: string }[] = [];
const made: Blob[] = [];
const revoked: string[] = [];
const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
beforeEach(() => {
  saved.length = 0; made.length = 0; revoked.length = 0;
  URL.createObjectURL = (blob: Blob) => { made.push(blob); return `blob:file-${made.length}`; };
  URL.revokeObjectURL = (url: string) => { revoked.push(url); };
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push({ href: this.getAttribute('href') ?? '', download: this.download }); };
});
afterEach(() => {
  URL.createObjectURL = originals.create;
  URL.revokeObjectURL = originals.revoke;
  HTMLAnchorElement.prototype.click = originals.click;
});

const exportGroup = () => screen.getByRole('group', { name: 'Export' });
const statusLine = () => document.querySelector('.export-status') as HTMLElement;

test('Export offers a CSV file and an Excel file; a press fetches the whole report and hands its bytes to the browser under the server\'s name; while it is fetched both buttons are held and keep focus', async () => {
  const gate = exporting(fileAnswer());
  const view = renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  expect(within(exportGroup()).getAllByRole('button').map((b) => b.textContent)).toEqual(['CSV file', 'Excel file (.xlsx)']);
  expect(statusLine()).toHaveAttribute('role', 'status');
  expect(statusLine()).toBeEmptyDOMElement();
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  const xlsx = within(exportGroup()).getByRole('button', { name: 'Excel file (.xlsx)' });
  await user.click(csv);
  expect(statusLine()).toHaveTextContent('Preparing the file...');
  expect([csv.getAttribute('aria-disabled'), xlsx.getAttribute('aria-disabled')]).toEqual(['true', 'true']);
  expect(csv).toHaveFocus();
  // Pressed again while it runs, either button sends nothing.
  await user.click(csv);
  await user.click(xlsx);
  expect(gate.asked).toEqual(['/api/reports/rp1/export?format=csv']);
  expect(saved).toEqual([]);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('The download has started.'));
  expect(saved).toEqual([{ href: 'blob:file-1', download: 'Open work orders by machine 2026-12-08.csv' }]);
  expect(await made[0]!.text()).toBe(CSV.replace('﻿', ''));
  expect(made[0]!.size).toBe(new Blob([CSV]).size);
  expect(csv).not.toHaveAttribute('aria-disabled');
  expect(csv).toHaveFocus();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(document.querySelector('a[download]')).toBeNull();

  // The Excel file is asked for by its own format; the same words are a new piece of text, so they are said again.
  const before = statusLine().firstElementChild;
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(saved).toHaveLength(2));
  expect(gate.asked[1]).toBe('/api/reports/rp1/export?format=xlsx');
  expect(statusLine()).toHaveTextContent('The download has started.');
  expect(statusLine().firstElementChild).not.toBe(before);
  // The first file's address is given up when the second is handed over, and the second when the page is left.
  expect(revoked).toEqual(['blob:file-1']);
  view.unmount();
  expect(revoked).toEqual(['blob:file-1', 'blob:file-2']);
});

test('a refusal is the server\'s words on the page, never a saved file: a report that needs changing lists its places, and the same refusal again is a new alert', async () => {
  const gate = exporting(json(422, { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'filter.0': 'Choose a condition that fits this field' } }));
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const xlsx = within(exportGroup()).getByRole('button', { name: 'Excel file (.xlsx)' });
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('This report needs changing before it can run.');
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Condition 1: Choose a condition that fits this field']);
  expect([saved, made]).toEqual([[], []]);
  expect(statusLine()).toBeEmptyDOMElement();
  expect(xlsx).toHaveFocus();
  expect(xlsx).not.toHaveAttribute('aria-disabled');

  gate.answer = json(422, { code: 'invalid', message: 'This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.' });
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This report has more than 50,000 records, which is the most one file can hold. Narrow its filter and try again.'));
  const second = screen.getByRole('alert');
  expect(within(second).queryByRole('listitem')).not.toBeInTheDocument();
  await user.click(xlsx);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(second));
  expect(screen.getByRole('alert')).toHaveTextContent('This report has more than 50,000 records');
  // While the next one runs the last alert is gone, and a file that comes takes its place with nothing.
  gate.answer = fileAnswer();
  await user.click(xlsx);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(saved).toHaveLength(1));
});

test('a file that did not arrive whole is not saved, and the page says so; a lost connection and a busy server are said in their own words', async () => {
  const gate = exporting(fileAnswer(CSV, new Blob([CSV]).size + 10));
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const csv = within(exportGroup()).getByRole('button', { name: 'CSV file' });
  await user.click(csv);
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('alert')).toHaveTextContent("The file didn't arrive whole, so it was not saved. Try again.");
  expect([saved, made]).toEqual([[], []]);
  gate.answer = json(503, { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' });
  await user.click(csv);
  await act(async () => { gate.release(); });
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This report took too long to run. Narrow its filter and try again.'));
  fetchMock.mockReject(new TypeError('Failed to fetch'));
  await user.click(csv);
  await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Can't reach Shortline. Check your connection and try again."));
  expect(saved).toEqual([]);
  expect(CUT_SHORT).toBe("The file didn't arrive whole, so it was not saved. Try again.");
});

test('a session that ended opens the sign-in dialog and shows no alert; nothing is saved, and the button is there to press again', async () => {
  const gate = exporting(json(401, { code: 'unauthenticated', message: 'Sign in to continue' }));
  renderApp(<App />, '/reports/rp1');
  const user = userEvent.setup();
  await screen.findByRole('table');
  await user.click(within(exportGroup()).getByRole('button', { name: 'CSV file' }));
  await act(async () => { gate.release(); });
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(saved).toEqual([]);
  expect(statusLine()).toBeEmptyDOMElement();
  expect(within(exportGroup()).getByRole('button', { name: 'CSV file', hidden: true })).not.toHaveAttribute('aria-disabled');
});

test('a file\'s name is read from the answer: the UTF-8 name first, the plain one next, and a name of its own when neither is given', () => {
  expect(fileNameOf(NAME)).toBe('Open work orders by machine 2026-12-08.csv');
  expect(fileNameOf("attachment; filename=\"Caf_ 2026-12-08.xlsx\"; filename*=UTF-8''Caf%C3%A9%20%E2%9C%93%202026-12-08.xlsx")).toBe('Café ✓ 2026-12-08.xlsx');
  expect(fileNameOf('attachment; filename="plain.csv"')).toBe('plain.csv');
  expect(fileNameOf("attachment; filename=\"fallback.csv\"; filename*=UTF-8''%E0%A4%A")).toBe('fallback.csv');
  expect([fileNameOf(null), fileNameOf('attachment')]).toEqual(['download', 'download']);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- ReportExport`
Expected: FAIL: `fileNameOf` and `CUT_SHORT` are not exported by `../api/client`.

- [ ] **Step 3: Write `download` and its helpers, the export path and fetcher, `ReportExport`, and put it on the report page**

The page's actions become one line that wraps (`div.report-actions`, in place of the paragraph that holds `Edit report`):

```css
/* The report page's actions in one line that wraps: Edit report, Print, and Export with its two files. */
.report-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0 0 12px; }
.report-export { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.report-export-label { font-weight: 600; }
.export-status { margin: 0 0 8px; color: var(--muted); }
.export-status:empty { margin: 0; }
```

- [ ] **Step 4: Change `ReportPage.test.tsx` as listed under Files, then run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: Export on the report page fetches the file, says what it is doing, and shows a refusal on the page"
```

---

### Task 13: Print: the stylesheet, the stamp, and the print view of a list

**Files:**
- Create: `web/src/reports/print.ts`, `web/src/reports/PrintView.tsx`, `web/src/reports/PrintView.test.tsx`
- Modify: `web/src/reports/api.ts` (`reportPrintPath`), `web/src/reports/ReportPage.tsx` (`Print`, the stamp), `web/src/App.tsx` (`/reports/:reportId/print`, beside `/reports/:reportId/edit`), `web/src/styles.css`
- Test: `web/src/reports/PrintView.test.tsx`

**Interfaces:**
- Consumes: `runReport`, `fetchReport`, `reportKey` (as built); `ReportTotals` (Task 6); `REPORT_LIMITS.maxPrintRecords`, `pageSize`; `describeReport`, `problemPlace`, `TOTAL_NAMES`, `REPORT_MESSAGES.noRecords`; `displayText`; `useAuth` (`me.accountName`); `failureMessage`; `NotFound`.
- Produces:

```tsx
// web/src/reports/print.ts
/** `Printed 2026-12-08 12:30`, the day and the 24-hour time in the account's time zone; in UTC for a zone the browser does not know. */
export function printedText(now: Date, timeZone: string): string;
/** That text for now, set afresh as each print begins (`beforeprint`) and drawn before the browser takes its copy of the page (`flushSync`). */
export function usePrintedText(timeZone: string): string;
// web/src/reports/api.ts
export const reportPrintPath: (reportId: string) => string;        // /reports/<id>/print
// web/src/reports/PrintView.tsx
export const printReadText: (read: number, total: number) => string;
export const printReadyText: (read: number, total: number) => string;
export const printCutText: (read: number, total: number) => string;
export const printPartText: (read: number, total: number | null) => string;
export function PrintView();
```

- The report page: in the actions line, after `Edit report`: for a list the link `Print` (class `button`) to `reportPrintPath`; for a summary the button `Print`, which calls `window.print()`. Under the report's words a paragraph with the classes `print-only print-stamp`: `<account name> · <usePrintedText(the report's time zone)>`. So a summary, with its chart when it has one, prints as the page draws it, under the print styles.
- `PrintView` reads the report (`reportKey`): loading, not found and a failed read are drawn as the report page draws them; a summary is sent to `/reports/<id>` (replacing the address). For a list it reads the run's pages one after another with `runReport(id, n)` (not through the query cache: nothing here is shown again), from page 1 to the report's last page or page 20 (`maxPrintRecords / pageSize`), whichever comes first. A page answered with another page number than the one asked for means the report shrank meanwhile: reading stops with what there is. When reading is done it calls `window.print()`, once.
  - Drawn, in a `section` with the classes `page wide print-view` and, when the list shows more than 6 fields, `print-landscape`: the link `Back to the report`; the table's name; `h1` with the report's name (`tabIndex={-1}`); `describeReport`; the stamp (`p.print-stamp`, as on the report page but always shown); a status line (`p.report-range`, `role="status"`): `Loading report...`, then `printReadText` after each page, then `printReadyText`; the failure's alert when there is one; `p.print-cut` with `printCutText` once done when the report has more records than were read; `No records match this report.` when it has none; the records; and `ReportTotals` of the first page's result when any record was read.
  - The records are tables whatever the screen: for a grouped list a `section.print-group` for each group, a group that runs over several pages being one group (a page's first group with `continued` and the same value as the last group read joins it); for a list with no grouping one table. A group has `div.print-group-head` with `h2` (its name) and a paragraph (`3 records`, its whole count), then `table.report-table.print-table`: a `thead` whose first row, `tr.print-continued`, is one cell across the fields reading `<group> (continued)`, and whose second row is the fields' names; a row for each record with its values by `displayText` and no links; and, when the report has totals, `tr.total-row` whose first cell reads `Total for <group>` followed by that field's totals, each other cell its field's totals (`Sum 247`). An ungrouped list's table has only the row of names in its head.
  - A read that fails stops the reading and opens no print dialog. The alert (`role="alert"`, with the class `print-keep`, a new element for each failure) says `printPartText(read, total)` and the failure's message; for a report that needs changing it lists the places and links `Edit report`; otherwise it has `Try again`, which reads on from the page that failed: while it runs the alert and the button stay, the button held with `aria-disabled` and keeping focus, a second press does nothing, and when the reading is done the alert goes, the dialog opens once, and focus goes to the heading unless the person has moved on.
- Paper (the print styles below): the top bar, the back links, the actions, the status lines, the page buttons and every button are not printed; text is black on white with links as their text; a result table is not clipped by its scrolling box and wraps its cells; a table's head repeats on each sheet where the browser repeats it; a record's row, a group's heading and a chart are not split across sheets, and a group's heading stays with its first record; a chart keeps its colours; a print view with the class `print-landscape` asks for a landscape sheet through a named page. The row `<group> (continued)` is exactly 24 px tall and the group's heading overlaps the table by exactly 24 px with a background of its own, so where the group starts the heading covers that row, and on a later sheet, where the browser repeats the head, the row is seen.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/reports/PrintView.test.tsx
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListResult } from '@shortline/shared';
import { App } from '../App';
import { owner, renderApp } from '../test-utils';
import { JD, KUBOTA, loadsByUnitResult, loadsByUnitView, openView, order } from './fixtures';
import { printedText } from './print';

const BUSY = { status: 503, body: { error: { code: 'busy', message: 'This report took too long to run. Narrow its filter and try again.' } } };
/**
 * Page `n` of Open work orders by machine with `total` records: the first three are JD 8245R's, every other Kubota M7's,
 * so Kubota M7's group runs over every page after the first.
 */
function page(n: number, total: number): ListResult {
  const first = (n - 1) * 100 + 1;
  const size = Math.max(0, Math.min(100, total - first + 1));
  const records = Array.from({ length: size }, (_, i) => order(first + i, `Job ${first + i}`, '2026-12-04', 1, first + i <= 3 ? JD : KUBOTA));
  const kubota = { value: '2', label: 'Kubota M7', count: total - 3, totals: [{ fieldId: 'f_cost', fn: 'sum' as const, value: String(total - 3) }] };
  const groups = n === 1
    ? [{ value: '1', label: 'JD 8245R', count: 3, totals: [{ fieldId: 'f_cost', fn: 'sum' as const, value: '3' }], start: 0, size: 3, continued: false }, { ...kubota, start: 3, size: size - 3, continued: false }]
    : [{ ...kubota, start: 0, size, continued: true }];
  return { kind: 'list', columns: ['f_title', 'f_due', 'f_cost'], total, page: n, pages: Math.max(1, Math.ceil(total / 100)), pageSize: 100, records, groups,
    totals: [{ fieldId: 'f_cost', fn: 'sum', value: String(total) }] };
}

type Answer = { status: number; body: unknown };
/** Answers the print view's reads; each run waits for `next()`, which answers it with `answers[page]` when given, else the page itself. */
function reading(total: number, answers: Record<number, Answer[]> = {}) {
  const waiting: (() => void)[] = [];
  const asked: number[] = [];
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/reports/rp1') return JSON.stringify(openView);
    if (url.pathname === '/api/reports/rp1/run') {
      const n = Number(url.searchParams.get('page'));
      asked.push(n);
      await new Promise<void>((resolve) => { waiting.push(resolve); });
      const answer = answers[n]?.shift();
      return answer ? { status: answer.status, body: JSON.stringify(answer.body) } : JSON.stringify(page(n, total));
    }
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  /** Lets the read that is out be answered, once it has been asked for. */
  const next = async () => {
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await act(async () => { waiting.shift()!(); });
  };
  return { asked, next };
}

const originalPrint = window.print;
let print: ReturnType<typeof vi.fn>;
beforeEach(() => {
  print = vi.fn();
  window.print = print as unknown as typeof window.print;
});
afterEach(() => {
  window.print = originalPrint;
});
const statusLine = () => document.querySelector('.print-view .report-range') as HTMLElement;
const bodyRows = () => document.querySelectorAll('.print-view tbody tr:not(.total-row)').length;

test('the print view reads every page of a list in order, says how far it has got, and opens the print dialog once, after the last read', async () => {
  const { asked, next } = reading(250);
  renderApp(<App />, '/reports/rp1/print');
  expect(await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to the report' })).toHaveAttribute('href', '/reports/rp1');
  expect(screen.getByText('Work Orders where Status is not Done, grouped by Equipment, sorted by Due')).toBeInTheDocument();
  expect(statusLine()).toHaveTextContent('Loading report...');
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('Read 100 of 250 records...'));
  expect([bodyRows(), print.mock.calls.length]).toEqual([100, 0]);
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('Read 200 of 250 records...'));
  expect(print).not.toHaveBeenCalled();
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect(asked).toEqual([1, 2, 3]);
  expect(print).toHaveBeenCalledTimes(1);
  expect(bodyRows()).toBe(250);

  // On paper it is tables, whatever the screen: a group that ran over three pages is one group, named again in its
  // table's head for the sheets it continues on, with its whole count and its total.
  const groups = Array.from(document.querySelectorAll('.print-group'));
  expect(groups.map((g) => [g.querySelector('h2')!.textContent, g.querySelector('.print-group-head p')!.textContent, g.querySelectorAll('tbody tr:not(.total-row)').length]))
    .toEqual([['JD 8245R', '3 records', 3], ['Kubota M7', '247 records', 247]]);
  expect(Array.from(groups[1]!.querySelectorAll('thead tr')).map((tr) => tr.textContent)).toEqual(['Kubota M7 (continued)', 'TitleDueCost']);
  expect(groups[1]!.querySelector('.total-row')!.textContent).toBe('Total for Kubota M7Sum 247');
  expect(Array.from(document.querySelectorAll('.print-view .report-totals-block p, .print-view .report-totals-block li')).map((e) => e.textContent)).toEqual(['250 records', 'Sum of Cost 250']);
  // Nothing on it is a link to a record or a control, but for the way back.
  expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Shortline', 'Back to the report']);
  expect(document.querySelector('.print-stamp')!.textContent).toMatch(/^Vantage · Printed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  expect(document.querySelector('.print-view')).not.toHaveClass('print-landscape');
});

test('a report with more than 2,000 records: twenty pages are read, the first printed page says the rest is not there, and the dialog opens once', async () => {
  const { asked, next } = reading(5430);
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  for (let n = 1; n <= 20; n++) {
    expect(print).not.toHaveBeenCalled();
    await next();
  }
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('The first 2,000 of 5,430 records are ready to print.'));
  expect(asked).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  expect(screen.getByText('The first 2,000 of 5,430 records. Export the report for the rest.')).toHaveClass('print-cut');
  expect([bodyRows(), print.mock.calls.length]).toEqual([2000, 1]);
  const cut = screen.getByText('The first 2,000 of 5,430 records. Export the report for the rest.');
  expect(cut.compareDocumentPosition(document.querySelector('.print-group')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}, 20_000);

test('a read that fails part way says what was read and why, opens no print dialog, and Try again reads on from where it stopped', async () => {
  const { asked, next } = reading(250, { 2: [BUSY, BUSY] });
  renderApp(<App />, '/reports/rp1/print');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await next();
  await next();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Only the first 100 of 250 records were read. This report took too long to run. Narrow its filter and try again.');
  // Printed from the browser's own menu, the page still says it is not the whole report.
  expect(alert).toHaveClass('print-keep');
  expect([print.mock.calls.length, bodyRows(), statusLine().textContent]).toEqual([0, 100, '']);

  const again = within(alert).getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveAttribute('aria-disabled', 'true');
  expect(again).toHaveFocus();
  await user.click(again);
  await next();
  // The same failure again is a new alert, with Try again free to press.
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(alert));
  expect(asked).toEqual([1, 2, 2]);
  expect(print).not.toHaveBeenCalled();
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
  await next();
  await next();
  await vi.waitFor(() => expect(statusLine()).toHaveTextContent('All 250 records are ready to print.'));
  expect(asked).toEqual([1, 2, 2, 2, 3]);
  expect([print.mock.calls.length, bodyRows()]).toEqual([1, 250]);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('a session that ends part way is said with what was read; a report that needs changing lists its places and leads to the designer; neither prints', async () => {
  const first = reading(250, { 2: [{ status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } }] });
  const view = renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await first.next();
  await first.next();
  expect(await screen.findByRole('alert')).toHaveTextContent('Only the first 100 of 250 records were read. Your session ended. Sign in, then try again.');
  expect(await screen.findByRole('dialog', { name: 'Your session ended' })).toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
  view.unmount();

  const second = reading(250, { 1: [{ status: 422, body: { error: { code: 'invalid', message: 'This report needs changing before it can run.', fields: { 'sort.0': "Records can't be sorted by this field" } } } }] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await second.next();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("The report couldn't be read. This report needs changing before it can run.");
  expect(within(alert).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["Sort 1: Records can't be sorted by this field"]);
  expect(within(alert).getByRole('link', { name: 'Edit report' })).toHaveAttribute('href', '/reports/rp1/edit');
  expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
});

test('a list with no records says so and still opens the dialog once; a list with more than 6 fields asks for landscape; a report that shrank while it was read stops at what there is', async () => {
  const wide = { ...page(1, 2), columns: ['f_title', 'f_machine', 'f_status', 'f_due', 'f_cost', 'f_done', 'f_photos'], groups: null };
  const none = { ...page(1, 0), groups: [] };
  const answers = [none, wide];
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/me') return JSON.stringify(owner);
    if (path === '/api/reports/rp1') return JSON.stringify(openView);
    return JSON.stringify(answers[0]);
  });
  const first = renderApp(<App />, '/reports/rp1/print');
  expect(await screen.findByText('No records match this report.')).toBeInTheDocument();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  first.unmount();
  answers.shift();
  const second = renderApp(<App />, '/reports/rp1/print');
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  expect(document.querySelector('.print-view')).toHaveClass('print-landscape');
  expect(document.querySelectorAll('.print-view thead th')).toHaveLength(7);
  second.unmount();

  // Page 1 says there are three pages; by page 2 the report has one page left, so page 2 is answered with page 1 again.
  const shrinking = reading(250, { 2: [{ status: 200, body: page(1, 90) }] });
  renderApp(<App />, '/reports/rp1/print');
  await screen.findByRole('heading', { level: 1, name: 'Open work orders by machine' });
  await shrinking.next();
  await shrinking.next();
  await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(3));
  expect([shrinking.asked, bodyRows()]).toEqual([[1, 2], 100]);
});

test('the report page: a list\'s Print leads to its print view; a summary\'s Print prints the page as it is, stamped with the account and the time as each print begins', async () => {
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const routes: Record<string, unknown> = { '/api/me': owner, '/api/reports/rp1': openView, '/api/reports/rp1/run': page(1, 3),
      '/api/reports/rp3': loadsByUnitView, '/api/reports/rp3/run': loadsByUnitResult };
    return Object.hasOwn(routes, path) ? JSON.stringify(routes[path]) : { status: 404, body: '{}' };
  });
  const list = renderApp(<App />, '/reports/rp1');
  await screen.findByRole('table');
  expect(screen.getByRole('link', { name: 'Print' })).toHaveAttribute('href', '/reports/rp1/print');
  expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  list.unmount();

  renderApp(<App />, '/reports/rp3');
  const user = userEvent.setup();
  await screen.findByRole('table');
  const stamp = document.querySelector('.report-page .print-stamp') as HTMLElement;
  expect(stamp).toHaveClass('print-only');
  expect(stamp.textContent).toMatch(/^Vantage · Printed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await user.click(screen.getByRole('button', { name: 'Print' }));
  expect(print).toHaveBeenCalledTimes(1);
  // The time is the moment the print begins, in the account's zone (Los Angeles, eight hours behind UTC in December).
  vi.useFakeTimers({ now: new Date('2026-12-09T03:05:00Z'), toFake: ['Date'] });
  try {
    fireEvent(window, new Event('beforeprint'));
    expect(stamp.textContent).toBe('Vantage · Printed 2026-12-08 19:05');
  } finally {
    vi.useRealTimers();
  }
  // A summary has no print view of its own: its address leads back to the report.
  expect(screen.getByRole('img', { name: 'Loads this month by farm unit, bar chart' })).toBeInTheDocument();
});

test('a summary\'s print address shows the report page; when a print was made is said in the account\'s time zone', async () => {
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const routes: Record<string, unknown> = { '/api/me': owner, '/api/reports/rp3': loadsByUnitView, '/api/reports/rp3/run': loadsByUnitResult };
    return Object.hasOwn(routes, path) ? JSON.stringify(routes[path]) : { status: 404, body: '{}' };
  });
  renderApp(<App />, '/reports/rp3/print');
  expect(await screen.findByRole('button', { name: 'Print' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Edit report' })).toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
  const at = new Date('2026-12-08T20:30:00Z');
  expect([printedText(at, 'America/Los_Angeles'), printedText(at, 'Pacific/Auckland'), printedText(at, 'UTC'), printedText(at, 'Not/AZone')])
    .toEqual(['Printed 2026-12-08 12:30', 'Printed 2026-12-09 09:30', 'Printed 2026-12-08 20:30', 'Printed 2026-12-08 20:30']);
  expect(printedText(new Date('2026-07-01T07:05:00Z'), 'America/Los_Angeles')).toBe('Printed 2026-07-01 00:05');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- PrintView`
Expected: FAIL, cannot find module `./print`.

- [ ] **Step 3: Write `print.ts`, `PrintView.tsx`, the route, `Print` and the stamp on the report page, and the styles**

```css
/* web/src/styles.css (added) */
/* The print view of a list, and paper. On screen the print view is the page as it will print. */
.print-only { display: none; }
.print-view { min-width: 0; }
.print-view .button, .print-view button { min-height: var(--tap); }
.print-view [aria-disabled='true'] { opacity: 0.55; cursor: not-allowed; }
.print-stamp { margin: 0 0 12px; color: var(--muted); overflow-wrap: anywhere; }
.print-cut { margin: 0 0 12px; font-weight: 700; }
.print-group { margin: 0 0 16px; }
.print-group-head h2 { margin: 0; font-size: 1.1rem; overflow-wrap: anywhere; }
.print-group-head p { margin: 0; color: var(--muted); }
.print-table { width: 100%; background: var(--paper); }
.print-table th, .print-table td { min-width: 0; max-width: none; }
/* The row that names a group again is as tall as the overlap below, and sits under the group's own heading where the
   group starts: it shows only on a later sheet, where the browser repeats the table's head. */
.print-continued th { box-sizing: border-box; height: 24px; line-height: 24px; padding: 0 8px; border: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.print-group-head { position: relative; z-index: 1; min-height: 24px; margin-bottom: -24px; background: var(--ground); }
.print-view .report-table thead th { background: var(--ground); }

@media print {
  :root { --ground: #ffffff; --paper: #ffffff; --ink: #000000; --muted: #000000; --line: #000000; --accent: #000000; }
  body { background: #ffffff; }
  main, main:has(.page.wide) { max-width: none; padding: 0; }
  .topbar, .banner, .back, .report-actions, .report-range, .export-status, .report-paging, .design-actions, .modal-backdrop, button, .button { display: none !important; }
  .print-only { display: block; }
  .print-keep, .print-keep .form-alert { display: block; }
  a { color: inherit; text-decoration: none; }
  .report-scroll { overflow: visible; border: 0; }
  .report-table th, .report-table td { min-width: 0; max-width: none; overflow-wrap: anywhere; }
  .report-table thead { display: table-header-group; }
  .report-table tr, .print-group-head, .chart, .report-totals-block { break-inside: avoid; }
  .print-group-head { break-after: avoid; }
  .chart { border: 0; padding: 0; }
  .chart-svg, .chart-legend svg { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  .print-landscape { page: wide; }
}
@page wide { size: landscape; }
```

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: reports print: a summary from its page with its chart, a list whole from a print view that reads every page first"
```

---

### Task 14: End to end, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts` (three tests and their helpers; they use `signUpAndOpenShop`, `press`, `shot`, `expectNoSidewaysScroll`, `isPhone`, `addDays`, `png` and `middayZone` as they are), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label, name and route of Tasks 5 to 13; the API routes that make tables, fields, records and reports, and the upload route `POST /api/tables/:tableId/fields/:fieldId/files` (as built); the page guard as it is (`e2e/guard.ts` and `e2e/guard.spec.ts` are not changed).
- Produces:
  - `README.md`:
    - under "What it does", after the reports paragraph: A summary report can be shown as a bar, line or pie chart of its count or of one of its values, drawn above its table from the same result (at most 50 groups, and 8 lines or slices, the rest of a bar's or a pie's together as Other); the table stays as the exact form of every number. A pie, and a bar chart of a summary with two groupings (which is stacked), draw only a count or a sum. Each app's page is its home page: up to 8 chosen reports as tiles, side by side on a wide screen and one under another on a phone, each showing a chart, a summary's first groups or a list's first records and totals, chosen and ordered on a page of their own. Any report exports whole to a CSV file or an Excel file (`.xlsx`) of up to 50,000 records: numbers as numbers (one of more than 15 digits as text, so none is lost), dates as dates, attached files as their names, and text that a spreadsheet would run as a formula written so it is shown as text. A summary prints from its page with its chart; a list prints from a print view that first reads every record, up to 2,000.
    - in "Test": the counts become thirteen tests in `desktop` and fourteen in each phone project (eleven app tests in every project, a twelfth in the two phone projects only, and the two checks of the error guard); after the sentences on the two report tests: The next three set their tables, records and reports up through the API. One turns Loads this month by farm unit into a bar chart in the designer and checks the bar, line and pie charts and the table under each. One chooses four reports for the app's home page, puts the overdue list first, and checks the tiles side by side on the desktop and one under another on the phones. One exports a list as a CSV file and an Excel file and reads both back (a note that looks like a formula is text in each), prints a summary with its chart, and prints a list of 250 work orders from its print view, with every record on paper.
    - in "Where things are": `server/src/export/` writes a report's lines as CSV and as `.xlsx` (over its own zip writer); `server/src/apps/home.ts` keeps the reports an app's home page shows; `web/src/reports/` also has the charts (`chartModel.ts`, `Charts.tsx`), the export buttons and the print view; `web/src/apps/` has the home tiles and the page that chooses them.
  - `docs/notes/stage-1-carryover.md`:
    - The section "Stage 4b (charts, home page, export, print)" is removed: everything in it is built.
    - Under "Reports, later", the item `The app page lists every report as a card, …` is removed, and these are added: grouping the digits of totals (a chart's ticks have them, its value labels and the tables do not); clustered bars, so a summary with two groupings can draw an average as bars (today it is refused: `With two groupings a bar chart can show the count or a sum`); value labels inside a stacked bar's parts; a chart's choice of colours; a chart in an exported workbook; a print of more than 2,000 records; a list's print read under one snapshot (today it reads the run's pages one after another, as paging does, so records added or removed meanwhile can be missed or repeated; an export is of one instant); `Select all` and a search on the page that chooses the home reports; reordering by dragging.
    - Under "Stage 5 (permission rules)" add: an export right (until roles exist anyone who can view a report can export and print it); `Choose reports` shows for everyone who can open the app, and the route needs `design`; `GET /api/apps/:appId/home` lists every chosen report whatever the caller may view (a tile whose report answers `forbidden` is not drawn); a tile names its report's table and fields whatever the caller's hidden fields.
    - Under "Stage 8 (account settings)" add: the export folder is the system's temporary folder (`AppDeps.exportDir`); each export is one file of at most about 35 MB there for as long as it takes to make and send, and a start clears what a stopped server left, so two server processes sharing one temporary folder would clear each other's exports. A proxy in front of the API must pass `X-File-Size` and must not hold an export's answer back until it is whole.
    - Under "Before real users" add: Measured on the development machine against a server started with `tsx`, a list of 50,000 records and 30 fields (12 text, 8 number, 3 date, 2 checkbox, 2 choice, a link, a formula and a lookup), sorted by a date and a number: the CSV export (32.1 MB) took 2.9 to 3.5 s and the `.xlsx` export (6.8 MB) 5.2 to 6.4 s, each from request to last byte; the server's peak resident memory went from 103 to 106 MB idle to 330 to 370 MB, the same after one export as after three; with the heap held to 64 MB (`--max-old-space-size=64`) the exports still finished (5.7 to 6.4 s and 10.5 to 11.6 s, peak 249 to 272 MB), so memory does not grow with the report. A page of the same report took 68 to 159 ms. An export holds one database connection for as long as its records take to read; a limit on how many exports one account runs at once belongs with the limit on concurrent record reads. Eight tiles opening at once (sixteen requests, in the server's own process) were all answered in 109 to 166 ms over 5,000 work orders and in 524 to 746 ms over 50,000, where the eight runs took 29 to 362 ms each when run alone. Still to check on real devices and programs: an exported `.xlsx` and CSV opened in Excel (Windows and Mac), Numbers and Google Sheets (LibreOffice 24.2 reads both as written: 1,500,030 cells of the 50,000-record workbook equal to the CSV's, guarded text shown with its apostrophe and never worked out); that an iPhone's Safari saves the file from `Export` and offers to open it (Playwright's WebKit downloads it, with the name's spaces as underscores); printing to a real printer and through AirPrint, and whether Safari repeats a table's head on paper (where a browser does not, a group that runs over a sheet is not named again); a chart with VoiceOver and TalkBack.
    - Under "Known limits" add: a chart draws at most 50 groups and 8 lines or slices, and none for a summary cut off at 1,000 groups. A chart's value with no room beside its bar is not drawn. On a line chart of more groups than there is room to name, only every few are named. An export holds at most 50,000 records and a summary of at most 1,000 groups. In a CSV file text is guarded by its first character only: text that starts with a space and then `=` is written as it is (LibreOffice shows it as text). In an `.xlsx` file a day before 1900-03-01 is text. A file's name is the report's name with `\ / : * ? " < > |` taken out.

- [ ] **Step 1: Write the tests**

In `e2e/smoke.spec.ts` the imports at the top become `import { readFile } from 'node:fs/promises';` (added) and `import { crc32, deflateSync, inflateRawSync } from 'node:zlib';`, and this is added at the end:

```ts
// e2e/smoke.spec.ts (added)
/** Calls the API as the person signed in on the page, for what a test needs in place before it starts: the pages that make tables, fields, records and reports have tests of their own. */
async function api<T>(page: Page, method: 'POST' | 'PUT' | 'PATCH', path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(path, { method, ...(data === undefined ? {} : { data }) });
  expect(res.ok(), `${method} ${path} answered ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

type Made = { id: string };
const noFilter = { match: 'all', conditions: [] };

/**
 * Through the API, in the app the page is on: Farm Units and Loads (three loads today and one 40 days ago), Equipment
 * and Work Orders (four orders), and the foreman's and the farm manager's reports. Answers the ids a test needs.
 */
async function farmApp(page: Page, today: string) {
  const app = /\/apps\/([^/?#]+)/.exec(page.url())![1]!;
  const table = async (name: string) => (await api<Made>(page, 'POST', `/api/apps/${app}/tables`, { name })).id;
  const field = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/fields`, body)).id;
  const record = async (tableId: string, values: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/records`, { values })).id;
  const report = async (tableId: string, body: object) => (await api<Made>(page, 'POST', `/api/tables/${tableId}/reports`, body)).id;

  const units = await table('Farm Units');
  const unitName = await field(units, { name: 'Name', type: 'text', required: true });
  const north = await record(units, { [unitName]: 'North 40' });
  const south = await record(units, { [unitName]: 'South 80' });
  const loads = await table('Loads');
  const ticket = await field(loads, { name: 'Ticket', type: 'text' });
  const unit = await field(loads, { name: 'Farm unit', type: 'link', config: { targetTableId: units } });
  const date = await field(loads, { name: 'Date', type: 'date' });
  const gross = await field(loads, { name: 'Gross', type: 'number' });
  const tare = await field(loads, { name: 'Tare', type: 'number' });
  const net = await field(loads, { name: 'Net', type: 'formula', config: { expression: '[Gross] - [Tare]' } });
  const notes = await field(loads, { name: 'Notes', type: 'text' });
  const photo = await field(loads, { name: 'Ticket photo', type: 'attachment' });
  const upload = await page.request.post(`/api/tables/${loads}/fields/${photo}/files`, { multipart: { file: { name: 'ticket 1.png', mimeType: 'image/png', buffer: png(8, 8) } } });
  expect(upload.ok()).toBe(true);
  const fileId = ((await upload.json()) as Made).id;
  await record(loads, { [ticket]: 'T-1', [unit]: north, [date]: today, [gross]: '80000.1', [tare]: '30000', [notes]: '=HYPERLINK("http://example.com","Click")', [photo]: [fileId] });
  await record(loads, { [ticket]: 'T-2', [unit]: north, [date]: today, [gross]: '79000.2', [tare]: '30000' });
  await record(loads, { [ticket]: 'T-3', [unit]: south, [date]: today, [gross]: '60000', [tare]: '29000.5' });
  await record(loads, { [ticket]: 'T-0', [unit]: south, [date]: addDays(today, -40), [gross]: '50000', [tare]: '30000' });

  const equipment = await table('Equipment');
  const machineName = await field(equipment, { name: 'Name', type: 'text', required: true });
  const jd = await record(equipment, { [machineName]: 'JD 8245R' });
  const kubota = await record(equipment, { [machineName]: 'Kubota M7' });
  const orders = await table('Work Orders');
  const title = await field(orders, { name: 'Title', type: 'text', required: true });
  const machine = await field(orders, { name: 'Equipment', type: 'link', config: { targetTableId: equipment } });
  const status = await field(orders, { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] });
  const due = await field(orders, { name: 'Due', type: 'date' });
  const cost = await field(orders, { name: 'Cost', type: 'number' });
  for (const [t, m, s, d, c] of [['Hydraulic leak', jd, 'Open', -3, '1250.50'], ['Replace filter', jd, 'Waiting', 5, '300'], ['Seat cushion', kubota, 'Open', -1, '0.1'], ['Tyres', kubota, 'Done', -10, '400']] as const) {
    await record(orders, { [title]: t, [machine]: m, [status]: s, [due]: addDays(today, d), [cost]: c });
  }

  const thisMonth = { match: 'all', conditions: [{ fieldId: date, op: 'is', value: { period: 'thisMonth' } }] };
  const byUnitBody = { name: 'Loads this month by farm unit', kind: 'summary', filter: thisMonth, groups: [{ fieldId: unit, bucket: null, dir: 'asc' }],
    values: [{ fieldId: net, fn: 'sum' }, { fieldId: net, fn: 'avg' }] };
  const byUnit = await report(loads, byUnitBody);
  const byMonth = await report(loads, { name: 'Loads by month', kind: 'summary', filter: noFilter, groups: [{ fieldId: date, bucket: 'month', dir: 'asc' }],
    values: [{ fieldId: net, fn: 'sum' }], chart: { type: 'line', value: 1 } });
  const byStatus = await report(orders, { name: 'Open work orders by status', kind: 'summary', filter: { match: 'all', conditions: [{ fieldId: status, op: 'isNot', value: 'Done' }] },
    groups: [{ fieldId: status, bucket: null, dir: 'asc' }], values: [], chart: { type: 'pie', value: 0 } });
  const overdue = await report(orders, { name: 'Overdue work orders', kind: 'list',
    filter: { match: 'all', conditions: [{ fieldId: status, op: 'isNot', value: 'Done' }, { fieldId: due, op: 'onOrBefore', value: { period: 'today' } }] },
    columns: [title, due, cost], sort: [{ fieldId: due, dir: 'asc' }], groupBy: { fieldId: machine, bucket: null, dir: 'asc' }, totals: [{ fieldId: cost, fn: 'sum' }] });
  const loadsList = await report(loads, { name: 'Loads this month', kind: 'list', filter: thisMonth, columns: [ticket, unit, date, gross, tare, net, notes, photo],
    sort: [{ fieldId: ticket, dir: 'asc' }], groupBy: null, totals: [{ fieldId: net, fn: 'sum' }] });
  return { app, loads, orders, f: { title, machine, status, due, cost }, m: { jd }, byUnitBody, reports: { byUnit, byMonth, byStatus, overdue, loadsList } };
}

/** A drawing must sit inside the screen: nothing of it past the right edge. */
async function expectInsideScreen(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

/** The text of one entry of a zip file, read by its directory. */
function zipEntry(zip: Buffer, name: string): string {
  let at = zip.readUInt32LE(zip.length - 22 + 16);
  for (let i = 0; i < zip.readUInt16LE(zip.length - 22 + 10); i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const dataAt = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      return inflateRawSync(zip.subarray(dataAt, dataAt + zip.readUInt32LE(at + 20))).toString('utf8');
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`no ${name} in the file`);
}

test.describe(() => {
  test.use({ timezoneId: middayZone() });
  const localDay = (page: Page) => page.evaluate(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));

  test('charts: loads this month by farm unit as bars, loads by month as a line, open work orders by status as a pie', async ({ page, request }, info) => {
    await signUpAndOpenShop(page, request, info);
    const made = await farmApp(page, await localDay(page));

    // The farm manager turns Loads this month by farm unit into a bar chart of the sum of Net.
    await page.goto(`/reports/${made.reports.byUnit}/edit`);
    const chartPart = page.getByRole('group', { name: 'Chart', exact: true });
    await chartPart.getByLabel('Show as', { exact: true }).selectOption({ label: 'Bar chart' });
    await chartPart.getByLabel('Chart shows', { exact: true }).selectOption({ label: 'Sum of Net' });
    if (isPhone(info)) for (const control of await chartPart.locator('select').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    const preview = page.getByRole('region', { name: 'Preview' });
    await press(info, preview.getByRole('button', { name: 'Preview' }));
    await expect(preview.getByRole('img', { name: 'Loads, bar chart' })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));

    await expect(page.getByRole('heading', { level: 1, name: 'Loads this month by farm unit' })).toBeVisible();
    const bars = page.getByRole('img', { name: 'Loads this month by farm unit, bar chart' });
    await expect(bars).toBeVisible();
    await expect(bars).toHaveAccessibleDescription('Sum of Net by Farm unit. 2 groups. Largest: North 40, 99000.3.');
    await expect(bars).toHaveAttribute('data-orient', isPhone(info) ? 'horizontal' : 'vertical');
    await expect(bars.locator('.chart-bar')).toHaveCount(2);
    await expect(bars.locator('.chart-value')).toHaveText(['99000.3', '30999.5']);
    await expectInsideScreen(page, bars);
    // The table is still there beneath the chart, with every number.
    await expect(page.getByRole('table').getByRole('row')).toHaveText([
      /Farm unit\s*Count\s*Sum of Net\s*Average of Net/, /North 40\s*2\s*99000\.3\s*49500\.15/, /South 80\s*1\s*30999\.5\s*30999\.5/, /Total\s*3\s*129999\.8\s*43333\.2667/]);
    expect(await bars.evaluate((svg, table) => (svg.compareDocumentPosition(table!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, await page.getByRole('table').elementHandle())).toBe(true);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-chart-bar');

    // Loads by month: one point for each month, joined by a line.
    await page.goto(`/reports/${made.reports.byMonth}`);
    const line = page.getByRole('img', { name: 'Loads by month, line chart' });
    await expect(line).toBeVisible();
    await expect(line.locator('.chart-line')).toHaveCount(1);
    await expect(line.locator('.chart-marker')).toHaveCount(2);
    await expectInsideScreen(page, line);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-chart-line');

    // Open work orders by status: a slice for each status that has orders, each named with its count.
    await page.goto(`/reports/${made.reports.byStatus}`);
    const pie = page.getByRole('img', { name: 'Open work orders by status, pie chart' });
    await expect(pie).toBeVisible();
    await expect(pie).toHaveAccessibleDescription('Count of records by Status. 2 groups. Largest: Open, 2.');
    await expect(pie.locator('.chart-slice')).toHaveCount(2);
    await expect(page.locator('.chart-legend li')).toHaveText(['Open: 2', 'Waiting: 1']);
    await expectInsideScreen(page, pie);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'report-chart-pie');
  });

  test('the app home page: chosen reports as tiles, side by side on a desktop and one under another on a phone, each opening its report', async ({ page, request }, info) => {
    await signUpAndOpenShop(page, request, info);
    const made = await farmApp(page, await localDay(page));
    // The bar chart the charts test makes through the designer is set here through the API.
    await api(page, 'PATCH', `/api/reports/${made.reports.byUnit}`, { ...made.byUnitBody, chart: { type: 'bar', value: 1 }, version: 1 });
    await page.reload();

    // Nothing is chosen yet: one line invites choosing.
    await expect(page.getByText('Choose reports to show here.')).toBeVisible();
    await press(info, page.getByRole('link', { name: 'Choose reports' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Choose reports' })).toBeVisible();
    const tick = (name: string) => page.getByRole('group', { name, exact: true }).getByLabel('Show on home page', { exact: true });
    for (const name of ['Loads this month by farm unit', 'Loads by month', 'Open work orders by status', 'Overdue work orders']) await tick(name).check();
    // The overdue list goes first.
    for (let place = 4; place > 1; place--) {
      await press(info, page.getByRole('group', { name: `Overdue work orders, place ${place} of 4`, exact: true }).getByRole('button', { name: 'Move up', exact: true }));
    }
    await expect(page.getByRole('group', { name: 'Overdue work orders, place 1 of 4', exact: true })).toBeVisible();
    if (isPhone(info)) {
      for (const control of await page.locator('.home-chooser').getByRole('button').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      for (const control of await page.locator('.home-chooser .check').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'home-choose');
    await press(info, page.getByRole('button', { name: 'Save', exact: true }));

    // The home page: four tiles in the order chosen.
    await expect(page.getByRole('button', { name: 'Rename app Shop' })).toBeVisible();
    const tiles = page.getByRole('article');
    await expect(tiles).toHaveCount(4);
    await expect(tiles.getByRole('heading', { level: 3 })).toHaveText(['Overdue work orders', 'Loads this month by farm unit', 'Loads by month', 'Open work orders by status']);
    const list = page.getByRole('article', { name: 'Overdue work orders' });
    await expect(list.getByRole('listitem').filter({ has: page.getByRole('link') })).toHaveText([/Hydraulic leak · /, /Seat cushion · /]);
    await expect(list).toContainText('2 records');
    await expect(list).toContainText('Sum of Cost 1250.6');
    await expect(page.getByRole('img', { name: 'Loads this month by farm unit, bar chart' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Loads by month, line chart' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Open work orders by status, pie chart' })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Loads this month by farm unit' })).toContainText('Sum of Net by Farm unit. 2 groups. Largest: North 40, 99000.3.');
    const boxes = await tiles.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right) })));
    if (isPhone(info)) {
      // One under another, each the width of the screen's column.
      expect(new Set(boxes.map((b) => b.x)).size).toBe(1);
      expect(boxes.map((b) => b.y)).toEqual([...boxes.map((b) => b.y)].sort((a, b) => a - b));
      expect(new Set(boxes.map((b) => b.y)).size).toBe(4);
      for (const b of boxes) expect(b.right).toBeLessThanOrEqual(page.viewportSize()!.width);
      for (const link of await tiles.getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    } else {
      // Side by side: the first two tiles share a row.
      expect(boxes[0]!.y).toBe(boxes[1]!.y);
      expect(boxes[1]!.x).toBeGreaterThan(boxes[0]!.x);
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'home-tiles');

    // The app's own lists are still below, and a tile's name opens its report, a tile's record its record.
    await expect(page.getByRole('region', { name: 'Reports' }).getByRole('link', { name: 'Open Loads by month' })).toBeVisible();
    await press(info, list.getByRole('link', { name: /Seat cushion/ }));
    await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Seat cushion');
    await page.goBack();
    await press(info, page.getByRole('article', { name: 'Loads by month' }).getByRole('link', { name: 'Loads by month', exact: true }));
    await expect(page.getByRole('heading', { level: 1, name: 'Loads by month' })).toBeVisible();
  });

  test('export and print: a list as a CSV file and an Excel file, a summary printed with its chart, and a list printed whole', async ({ page, request }, info) => {
    // It makes 250 records through the API, downloads two files and reads three pages for the print; WebKit has taken over 20 s.
    test.setTimeout(120_000);
    // Printing is counted, never shown: a print dialog would hold the page.
    await page.addInitScript(() => {
      const w = window as unknown as { printed: number };
      w.printed = 0;
      window.print = () => { w.printed += 1; };
    });
    await signUpAndOpenShop(page, request, info);
    const today = await localDay(page);
    const made = await farmApp(page, today);

    // The manager exports Loads this month: every record, numbers as numbers, the photo by its name, and a note that looks like a formula as text.
    await page.goto(`/reports/${made.reports.loadsList}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Loads this month' })).toBeVisible();
    await expect(page.locator('.report-totals-block')).toContainText('3 records');
    await expect(page.locator('.report-totals-block')).toContainText('Sum of Net 129999.8');
    const exportGroup = page.getByRole('group', { name: 'Export', exact: true });
    const fetched = async (label: string) => {
      const [download] = await Promise.all([page.waitForEvent('download'), press(info, exportGroup.getByRole('button', { name: label, exact: true }))]);
      await expect(page.locator('.export-status')).toHaveText('The download has started.');
      // WebKit's downloads take the name with its spaces written as underscores.
      return { name: download.suggestedFilename().replaceAll('_', ' '), bytes: await readFile((await download.path())!) };
    };
    const csv = await fetched('CSV file');
    expect(csv.name).toBe(`Loads this month ${today}.csv`);
    expect(csv.bytes.toString('utf8')).toBe(
      '﻿Ticket,Farm unit,Date,Gross,Tare,Net,Notes,Ticket photo\r\n'
      + `T-1,North 40,${today},80000.1,30000,50000.1,"'=HYPERLINK(""http://example.com"",""Click"")",ticket 1.png\r\n`
      + `T-2,North 40,${today},79000.2,30000,49000.2,,\r\n`
      + `T-3,South 80,${today},60000,29000.5,30999.5,,\r\n`);
    const xlsx = await fetched('Excel file (.xlsx)');
    expect(xlsx.name).toBe(`Loads this month ${today}.xlsx`);
    const sheet = zipEntry(xlsx.bytes, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Ticket</t></is></c>');
    expect(sheet).toContain('<c r="D2"><v>80000.1</v></c>');
    expect(sheet).toMatch(/<c r="C2" s="2"><v>\d{5}<\/v><\/c>/);
    expect(sheet).toContain('<c r="G2" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK("http://example.com","Click")</t></is></c>');
    expect(sheet).toContain('<c r="H2" t="inlineStr"><is><t xml:space="preserve">ticket 1.png</t></is></c>');
    expect([(sheet.match(/<row /g) ?? []).length, /<f[ >]/.test(sheet)]).toEqual([4, false]);
    if (isPhone(info)) for (const button of await exportGroup.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(48);
    await expectNoSidewaysScroll(page, info);

    // He prints Loads by month with its chart: on paper there is the report, its chart and its table, and none of the page's controls.
    await page.goto(`/reports/${made.reports.byMonth}`);
    const chart = page.getByRole('img', { name: 'Loads by month, line chart' });
    await expect(chart).toBeVisible();
    await press(info, page.getByRole('button', { name: 'Print', exact: true }));
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    for (const gone of [page.locator('.topbar'), page.getByRole('link', { name: 'Edit report' }), exportGroup, page.getByRole('button', { name: 'Print', exact: true }), page.getByRole('link', { name: 'Back to Loads' })]) {
      await expect(gone).toBeHidden();
    }
    await expect(chart).toBeVisible();
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Loads by month' })).toBeVisible();
    await expect(page.locator('.print-stamp')).toHaveText(/^Calaway Farms · Printed \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    if (info.project.name === 'desktop') expect(((await page.pdf()).toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(1);
    await page.emulateMedia({ media: null });

    // The foreman prints a list of 250 work orders: every one of them, not the first page.
    for (let i = 1; i <= 246; i++) {
      await api(page, 'POST', `/api/tables/${made.orders}/records`, { values: { [made.f.title]: `Job ${i}`, [made.f.machine]: made.m.jd, [made.f.status]: 'Open', [made.f.due]: addDays(today, -1), [made.f.cost]: '1' } });
    }
    const all = await api<Made>(page, 'POST', `/api/tables/${made.orders}/reports`, { name: 'Every work order', kind: 'list', filter: noFilter,
      columns: [made.f.title, made.f.due, made.f.cost], sort: [{ fieldId: made.f.title, dir: 'asc' }], groupBy: { fieldId: made.f.machine, bucket: null, dir: 'asc' },
      totals: [{ fieldId: made.f.cost, fn: 'sum' }] });
    await page.goto(`/reports/${all.id}`);
    await expect(page.locator('.report-totals-block')).toContainText('250 records');
    await press(info, page.getByRole('link', { name: 'Print', exact: true }));
    await expect(page.locator('.print-view .report-range')).toHaveText('All 250 records are ready to print.');
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await expectNoSidewaysScroll(page, info);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.print-view tbody tr:not(.total-row)')).toHaveCount(250);
    await expect(page.getByRole('link', { name: 'Back to the report' })).toBeHidden();
    await expect(page.locator('.print-group-head h2')).toHaveText(['JD 8245R', 'Kubota M7']);
    // Where a group starts, its own heading covers the row that names it again for later sheets.
    const covered = await page.locator('.print-group').evaluateAll((groups) => groups.map((g) => {
      const head = g.querySelector('.print-group-head')!.getBoundingClientRect();
      const again = g.querySelector('.print-continued')!.getBoundingClientRect();
      return head.top <= again.top && Math.abs(head.bottom - again.bottom) < 1;
    }));
    expect(covered).toEqual([true, true]);
    if (info.project.name === 'desktop') expect(((await page.pdf({ format: 'Letter' })).toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(4);
    await page.emulateMedia({ media: null });
    // The top of the view only: 250 records on a phone are taller than the tallest picture WebKit takes.
    await page.screenshot({ path: `screenshots/${info.project.name}-report-print-view.png` });
  });
});
```

- [ ] **Step 2: Run them**

Run: `npm run e2e`
Expected: the three new tests pass in `desktop`, `phone` and `phone-webkit` once Tasks 1 to 13 are in, with every earlier test: 13 passed and 1 skipped in `desktop`, 14 passed in each phone project. If one shows a gap, Step 3 closes it in the page that has it. `e2e/guard.ts` and `e2e/guard.spec.ts` are unchanged.

- [ ] **Step 3: Close any gap the tests show, and update the README and the carry-over notes as above**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; every browser test in all three projects, with the screenshots `report-chart-bar`, `report-chart-line`, `report-chart-pie`, `home-choose`, `home-tiles` and `report-print-view` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: charts, the home page, export and print end to end, with README and carry-over notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a desktop and on a 360 px phone, in Chromium and WebKit: the farm manager turns Loads this month by farm unit into a bar chart of the sum of Net, sees Loads by month as a line and Open work orders by status as a pie, each above its table; the app page shows those three charts and Overdue work orders as tiles, side by side on the desktop and one under another on the phone, each opening its report; he exports a list to CSV and to `.xlsx` and both hold every record, with a note that reads as a formula kept as text; he prints the summary with its chart, and the foreman prints a list of 250 work orders, every record of it.
- `Corn`, `corn` and `CORN ` are one group in a list and at both levels of a summary, named by the spelling most of its records use, and `is` with any of the spellings finds exactly that group's records.
- A chart is drawn from the summary's result as it arrived, with no second request; no value a person can read off it was worked out in the browser; it is one described image to a screen reader with its table beneath; it fits 360 px.
- Every read a tile, an export and a print makes goes through `RecordStore` under the `view` decision. A report that no longer fits answers `This report needs changing before it can run.` to a run, a tile, an export and a print alike; one too heavy for the time limit answers `This report took too long to run. Narrow its filter and try again.`; neither is ever a 500.
- A report deleted while it is on a home page leaves the page in the deleting transaction; two people choosing at once: the second is told and loses nothing.
- An export is of one instant, holds up to 50,000 records without the server's memory growing with it, answers every failure as JSON before any byte of a file, and a file that did not arrive whole is not saved.
- A print of a list never opens the print dialog on part of the report without saying it is part.

## Decisions made while planning

These are the decisions taken before building; docs/notes/stage-1-carryover.md holds what was built and measured.

Each is a choice the brief left open, or a place where the code as built changed what the brief assumed, with its reason and what it costs if it is wrong.

**Where the code differs from the brief**

- The brief has an export's rows "streamed to the response" and asks how a person can tell a short file from a whole one. As planned, the file is written whole to a folder of its own before any byte is sent, then sent with its length. Reason: Fastify commits the status and the headers with the first byte, so a read that failed after it (a cut-off statement, a report changed under the read) could only end the response early; a short CSV is a valid CSV with fewer records, and nobody would know. Made first, every failure is the route's JSON answer and a file from the server is never short. What can still be cut is the transfer: the answer carries `Content-Length` and `X-File-Size`, and the page saves nothing whose size is not the size named (`The file didn't arrive whole, so it was not saved. Try again.`). Cost if wrong: disk in the temporary folder (the largest file measured is 32 MB, removed when its answer ends) and a first byte that waits for the whole file (3 to 6 s at the cap); going back to streaming is a change to `exportReport` and the route only, and brings the short-file question back.
- The brief offers keyset reads or measured offset pages. Neither: `reportRecords` chooses the list's record ids once, in the report's order, inside one read-only `repeatable read` transaction, then reads the records by id 500 at a time. Reason: a list sorts by up to three fields with blanks last and by a grouping whose key is worked out (a folded text, a linked record's name), so a keyset would have to compare tuples of mixed directions and nulls in a second form of the order `reportPage` already has; offsets would run the choosing statement 100 times at the cap. The ids are the whole order in one statement, the same one a page runs. Cost if wrong: 50,001 ids held for the length of the read (a few MB), and one statement that must finish inside the time limit; a report too heavy for that answers `This report took too long to run.` and gets no file, where a keyset might have got through.
- The brief has an export's values come from "the same plan the run uses". The run's plan is used, but its rows are read with `rowToExport`, not `rowToDto`. Reason: `rowToDto` turns a number into a JavaScript number for the pages, which loses digits past the fifteenth; a file must hold the database's decimal text. Cost if wrong: two functions that read a row must be kept in step when a field type is added; `report-records.test.ts` reads every kind of field through it.
- The brief's tile reads "with the existing run route". A tile makes two requests, the report (`GET /api/reports/:id`, for its name, definition and table) and its run with `?size=5`: the run's answer carries no names. So eight tiles are sixteen requests. Cost if wrong: one route that answers both would halve the requests; the measured cost of the sixteen is below.
- The brief's expected shape is twelve tasks; there are fourteen. What a chart draws (the model, the scale) is a task of its own before the drawings, so the numbers are judged without SVG; the tiles and the page that chooses them are two tasks.
- The brief's `Reports` list on the app page is "names as links". Each link keeps the name `Open <report>` it has today and shows the report's name. Reason: the existing browser tests and a screen reader's list of links tell a report's link from the form and table of the same name by it. Cost if wrong: one attribute.

**Choices the brief left open**

- **Where the home list is stored: a table of its own**, `core.app_home_reports (app_id, report_id, position)` with both foreign keys `on delete cascade`, and `core.apps.home_version`. Reason: a deleted report, a deleted table's reports and a deleted app leave the list in the deleting transaction with no code, and the home rows are reached last in every path, so the lock order gains one last step and no path takes a home row before a report, table or app row. A column of ids on `core.apps` would need every report delete to lock and rewrite the app's row, before its table's row in today's order. Cost if wrong: one join to read the list. A report's delete does not raise `home_version`: a person choosing meanwhile is not told someone else changed the page; a save that still names the deleted report is refused under `reportIds`, the chooser reads the app's reports again and the next `Save` sends the rest.
- **A page, not a dialog, for choosing the reports** (`/apps/:appId/home`). Reason: at 360 px a list of up to 100 reports under their tables, each with a tick, and up to 8 chosen ones with two buttons each, is a long scroll that needs the designers' sticky `Save`, the leave question and a `Back` link; all of those exist for pages (`useBarPadding`, `useLeaveGuard`) and none for a dialog, and a dialog that long on a phone is a page with a worse back button. Cost if wrong: the chooser's body moves into a dialog unchanged.
- **The zip reader for tests: `fflate` 0.8**, a development dependency of `server` only. Reason: no dependencies of its own, maintained, reads data descriptors (which the writer uses) and reports a bad checksum. The tests also read the zip's own records by hand, so the writer is not only checked by one reader's tolerance, and LibreOffice opens the files (Task 11, Step 6). Cost if wrong: another reader behind the same four lines of test helper.
- **Tick labels and values of very large and very small numbers.** A tick is `k × 10^e` for a whole `k` and a step of 1, 2 or 5 times a power of ten, written in plain digits grouped in threes with no exponent and no word (`60,000,000,000,000,000`; `0.0002`); it is built from whole numbers, so it is exact at any size. A value's label is the decimal text that arrived, whole, or is left out when there is no room: never shortened, rounded or cut. When ticks are too wide to stand beside a standing bar chart (more than a quarter of the width) the bars lie down, where only the first and last tick need to fit; a line chart draws ticks inside the drawing when they are wider than two fifths of it. The drawing's geometry uses the nearest JavaScript number, which is right to one part in 10^15: enough for a bar's length, and never shown. Cost if wrong: a chart of seventeen-digit sums has two tick labels on a phone and no value labels; a short form (`60 quadrillion`) could be added in `tickText` alone.
- **How a short file is told from a whole one**: see the first item. For a person: a file the page saved is whole; a file that was cut is not saved and the page says so.
- **A bar chart of a summary with two groupings is stacked, and a stack of averages, smallest or largest values is refused** (`With two groupings a bar chart can show the count or a sum`), as the brief refuses a pie of them. This goes past the brief, which names the refusal only for a pie. Reason: parts stacked into one bar are read as adding up to it. Cost if wrong: a manager who wants average Net by unit and crop as bars must use a line chart or one grouping until clustered bars exist (in the notes under "Reports, later"); allowing it is one condition in `checkReport`.
- **The formula guard looks at the first character only**, as the brief says, and a header is guarded like any text. Text that starts with a space and then `=` is written as it is: LibreOffice 24.2 shows it as text; Excel is in the notes as a check still to do. In `.xlsx` every text is an inline string and needs no guard. Cost if wrong: a wider guard is one expression in `guarded`.
- **A number of more than 15 significant digits** is the cell kind `digits`: an inline string in `.xlsx`, and in CSV its digits after an apostrophe, because a spreadsheet opening the CSV would otherwise round it (LibreOffice does). Cost if wrong: a person who wants to add such numbers up in a spreadsheet must convert them and lose the digits knowingly.
- **A day before 1900-03-01 is text in `.xlsx`**: spreadsheets count a 29 February 1900 that never was, so serial numbers before it are a day out. Cost if wrong: such a day does not sort as a date in the spreadsheet.
- **A summary's file**: a group of (empty) is an empty cell; a date grouped by day is a date, and by week, month, quarter or year its name as the report shows it (`December 2026`); a number grouping is a number; a summary cut off at 1,000 groups is refused (`exportTruncated`), since a file that silently lacks groups is worse than none. Cost if wrong: a month does not sort as a date in the spreadsheet; writing the bucket's first day instead is a change to `groupCell`.
- **Export on the page is a group named `Export` holding two buttons**, not a menu: two choices do not need one, and each is a full tap target with a name of its own. A session that ended shows no alert of its own: the sign-in dialog is over the page, and the person presses the button again once signed in.
- **A download a phone gets**: the page fetches the file, checks its size, and hands the bytes to the browser through a hidden link with a `download` name. Checked in Playwright's WebKit with the phone profile (Task 14): the download happens and the file read back is whole, its name carrying underscores where the report's name has spaces. A real iPhone, where Safari asks before it saves and may show the file instead, is in the notes as a check still to do. Cost if wrong: on a browser that will not save a file made in the page, `Export` would need a plain link to the route, and a failure would then be a page of JSON; the route already answers a plain `GET`.
- **Batches of 500 records** (`REPORT_LIMITS.exportBatch`): a batch of 30 fields is about 300 KB of text, a hundred statements at the cap. Cost if wrong: one number; the measurements below were taken with it.
- **The export folder** is the system's temporary folder (`AppDeps.exportDir` for tests), each export in a folder of its own made with `mkdtemp`, removed when its answer ends and cleared when the server starts. Cost if wrong: two server processes sharing one temporary folder would clear each other's files at a start (in the notes under Stage 8).
- **A print of a list reads the run's pages by offset**, as the brief says, so it is not of one instant as an export is: records added or removed while it reads can be repeated or missed, and a report that shrank stops the reading at what there is. Reason: twenty reads of a page the person could have paged through themselves, with the totals and group counts the run already works out. Cost if wrong: a print route that reads under one snapshot, as the export does (in the notes).
- **`(continued)`**: each group's table has a head row `<group> (continued)` that the group's own heading covers where the group starts (the row is exactly 24 px tall and the heading overlaps the table by 24 px), so it is seen only where the browser repeats the head on a later sheet. Checked in Chromium's PDF output only; whether Safari repeats a table's head on paper was not checked, and where a browser does not, a group that crosses a sheet is not named again (the brief's "where the browser allows"). Cost if wrong: none on screen, where the row is covered; a browser that lays the overlap out differently would show the row once under the group's heading.
- **Landscape** for a list of more than 6 fields is asked for with a named page (`@page wide { size: landscape }` on `.print-landscape`), which Chromium honours and others ignore; a table that still does not fit wraps its cells.
- **The print stamp** (`<account> · Printed 2026-12-08 12:30`, the account's time zone) is set on `beforeprint` and drawn synchronously, so the browser's own Print and the page's button both carry the moment of printing, not of loading.
- **A tile's record link** reads the values of the first two fields the list shows, joined by ` · `, and the record's name when both are blank. **A tile whose report answers `not_found` or `forbidden` is not drawn**, so a report deleted between the home list's read and the tile's leaves no hole and no error.
- **The designer holds the chart's value by its line's key**, not its place, so removing a value above it does not silently change what the chart shows; when its own line is removed the part says `Choose what the chart shows` and nothing is sent.
- **`describeReport` is unchanged**: the words under a report's name do not mention its chart, which is on the page beneath them.
- **The app page becomes a wide page** (`page wide app-page`) so two or three tiles fit across; its lists keep their width.
- **A text group's `GroupValue` is now lower case** (its key), which a client could have stored: nothing does (a report's filter stores the text typed, and `is` ignores case). **`mode()` names a summary's text group** and `first_value` over a window a list's; both pick the most used spelling and, among equals, the first in the database's ordering, and Task 1's test holds them to each other. Cost if wrong (a Postgres whose `mode()` breaks ties otherwise): the same data could be named `CORN` in a summary and `corn` in a list; the test fails first.

## Measurements

These are the figures taken before building; docs/notes/stage-1-carryover.md holds what was built and measured.

Taken on the development machine (two cores) against a build of this plan; none is a test, since a test must not depend on the machine's speed.

- **Text groups at 50,000 records** (work orders in nine spellings of four crops; six runs each; before is case kept, as built in stage 4): a list grouped by the text field, page 1: 186 to 228 ms before, 297 to 305 ms after; page 498: 219 to 288 ms before, 318 to 382 ms after; a summary by the text field and then month: 103 to 117 ms before, 164 to 266 ms after. A report grouped by a link, a choice, a number or a date is unchanged (the same reports grouped by the machine: 233 to 263 ms, 384 to 742 ms and 100 to 180 ms before and after). The carry-over notes give, for the same 50,000 records grouped by the machine link, 260 to 350 ms for page 1, 384 to 424 ms for page 498 and 106 to 134 ms for the two-level summary: a list grouped by text is still inside those, and a summary by text takes up to twice as long as one by a link, because naming each group by its most used spelling sorts the spellings inside the aggregate.
- **An export of 50,000 records with 30 fields** (12 text, 8 number, 3 date, 2 checkbox, 2 choice, a link, a formula and a lookup; sorted by a date and a number), against a server process started with `tsx`, request to last byte, four runs each: CSV, 32.1 MB, 2.9 to 3.5 s; `.xlsx`, 6.8 MB, 5.2 to 6.4 s. The server's peak resident memory: 103 to 106 MB idle, 330 to 370 MB after an export, the same after one export as after three. With the heap held to 64 MB (`--max-old-space-size=64`) both still finish: 5.7 to 6.4 s and 10.5 to 11.6 s, peak 249 to 272 MB; so the memory is the runtime's own room and does not grow with the report. A page of the same report: 68 to 159 ms.
- **The 50,000-record `.xlsx` in LibreOffice 24.2.7.2**: `soffice --headless --convert-to csv` opened it and wrote it out in 6.8 s; all 1,500,030 cells equal the CSV export's once the CSV's byte-order mark, CRLF and guarding apostrophes are set aside; `unzip -t` finds no fault in it. The small file of Task 11, Step 6 reads as that step shows. Opened in LibreOffice as a plain CSV, unguarded `=1+1` and a quoted `"=3+3"` are worked out, ` =1+1` is not, and a 21-digit number with no apostrophe is rounded: which is why the guard and the apostrophe are there.
- **Eight tiles opening at once** (sixteen requests sent together inside the server's process; four lists and four summaries over one table; six runs): over 5,000 work orders all sixteen were answered in 109 to 166 ms, each run taking 14 to 45 ms alone; over 50,000 work orders in 524 to 746 ms, each run taking 29 to 362 ms alone (1,270 ms one after another).

## What was run while planning

The test code in this plan is the code that was run. It was run against one finished build of the whole plan, not against the state after each task:

- Tasks 1 to 13: every test file and added test shown was run as written, with every existing test: shared 289 tests in 7 files (286 before), server 790 in 60 files with no `Errors` line (758 before), web 687 in 39 files (619 before); every workspace's type check passes. The only existing expectations that changed are the ones listed in Tasks 1, 2, 7, 8 and 12.
- Task 14: the three browser tests were run as written in all three projects, with every earlier browser test: `desktop` 13 passed and 1 skipped, `phone` 14 passed, `phone-webkit` 14 passed, in 6.0 minutes.
- Task 11, Step 6 was run with LibreOffice 24.2.7.2 and its expected output is what was seen.
- Not run: each task's "confirm they fail" step (the failures are worked out from the code, not observed); the suites after each single task (only after all of them); the edits to the README, the carry-over notes and the stage 4 plan (Tasks 1 and 14). In that build `reportRecords` built its choosing statement in place; Task 10 has it share one builder with `reportPage`, which the tests of both cover (`report-page.test.ts`, and `report-records.test.ts`, whose first test compares a file's order with the pages').
- Not checked anywhere: Excel, Numbers and Google Sheets; a download on a real iPhone; a real printer and AirPrint; a chart with VoiceOver or TalkBack. Task 14 puts each in the notes.
