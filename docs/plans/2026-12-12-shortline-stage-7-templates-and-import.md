# Shortline Stage 7 (Templates and import) Implementation Plan

**Goal:** A new customer starts with something that already works, and brings in what they already have. Making an app, the owner picks **Equipment and work orders**, **Farm units and yield** or **Load sheets** and, without designing anything, has its tables with their links, lookups, rollups and formulas, an entry form laid out for a phone, the reports that kind of operation uses with a home page of four tiles, and a handful of example records he can take away in one step. The office manager imports **last year's loads from a spreadsheet**: she uploads an `.xlsx` or CSV file of 4,000 lines, matches its columns to the Loads table's fields (most matched for her by name), is told that 3,988 lines are ready and 12 have problems (`Line 17: Date "13/45/2025" is not a date`, `Line 301: Farm Unit "North 4O" matches no record in Farm Units`), imports the 3,988, and downloads the 12 as a file with a column saying what to fix, to correct and import again. She also makes a **new table from a spreadsheet**: its columns become fields with kinds guessed from their values, which she can rename, change or skip before anything is made.

**Architecture:** A template is data: a typed definition in `server/src/templates/` of tables, fields, forms, reports, the home list and example records, each named in words. One function, `applyTemplate`, turns the names into ids as it makes each thing through the very service an API route calls for it (`createApp`, `createTable`, `addField`, `updateTable`, `createForm`, `createReport`, `saveHome`), in the order a person would, inside one design transaction, so a template is applied whole or not at all and every rule the designer enforces holds for it. That needs one change underneath: `withTransaction` (and so `designTransaction`) joins a transaction it is given instead of opening one, and those seven services take the pool or such a transaction. Example records, and every imported record, are written by a new bulk write of `RecordStore` (`bulkAdd`: the `add` decision asked once, `create`'s own validation for every record, one `insert … select … from unnest(…)` for each batch of 500 on the caller's transaction), the write counterpart of the export's batches. Example records are marked in `core.example_records`; `Remove the example records` deletes exactly those still at their first version, through the store. An import is a kept row (`core.imports`) and a stored file: the file comes in by the upload path the attachment fields use (now shared: the same idle and total time limits, three uploads a person, kinds decided from the bytes) into the same file store under a claim on the removal queue that falls due after 24 hours, so the existing sweep is what removes it. The server reads the file with readers of its own that are the counterparts of the export's writers: a CSV reader (UTF-8, UTF-16 with its mark, Windows-1252; comma, semicolon or tab; quoted cells) and an `.xlsx` reader over `node:zlib` (the zip's directory, the workbook, shared text, the styles that make a number a date, and the worksheet scanned as it inflates), both bounded by `IMPORT_LIMITS`. `Check` reads every line once, turns each cell into the value its field takes, finds linked records through the store, runs the store's own validation, counts the ready lines and writes every problem line to a problem file with the existing CSV writer and its formula guard. `Import` reads the file again inside one transaction that first takes the import's row, adds the ready lines batch by batch, and commits only if it added exactly the number the check found; pressed twice it adds once.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No dependency is added to any workspace: the zip and XML reading is written over `node:zlib` and `TextDecoder` (see "Decisions made while planning"), and the tests build their workbooks with the export's own writers and with `fflate`, already a development dependency of `server`.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 7 scope against the spec:** build order item 7, "Templates and import. The three ag templates, plus spreadsheet import with column matching", with the examples of "What Shortline is" (an equipment list with linked work orders, farm units with the inventory each one yielded, load sheet entry), "A customer starts an app blank or from a template, then changes it freely", and the assumption "Spreadsheet import in version one". The two items of `docs/notes/stage-1-carryover.md`, section "Stage 7 (import)", are settled: imported dates are held to years 1 to 9999 by the record validator every imported line passes (Task 13), and files are not imported into attachment fields (kept, with its reason, under "Attachments, later"). Updating existing records from a file, importing Quickbase's own app structure, and scheduled imports are out of scope and written into the notes in Task 16.

## Tasks

Two engineers build this plan at once, each in a checkout of their own: lane **S** is `shared/` and `server/`, lane **W** is `web/` and the browser tests in `e2e/`. A task touches files of its own lane only. Task 0 is merged into both checkouts before anything else; from then on the W lane builds against the contract in "Shared Types and API contract" with mocked answers and never waits for the S lane. At a checkpoint both lanes are merged, the whole browser suite runs, and the browser tests of what was built since the last one are written. Within a lane, tasks are built in the order listed.

| # | Lane | Task | Depends on | Checkpoint |
| --- | --- | --- | --- | --- |
| 0 | S | Shared types, limits, messages and the API contract | | both lanes start from it |
| 1 | S | A design change can be part of a larger one | 0 | |
| 2 | S | Records in bulk: `bulkAdd`, `matchText`, `deleteUnchanged` | 0 | |
| 3 | S | Templates: the model, the three definitions, applying one, the routes | 1, 2 | |
| 4 | S | Example records: counted and removed | 3 | |
| 5 | W | The new-app page, and example records on the app page | 0 | |
| 6 | W | Templates end to end | 4, 5 | **1** |
| 7 | S | Reading values and CSV; guessed kinds and proposed matches | 0 | |
| 8 | S | Reading an `.xlsx` file | 7 | |
| 9 | S | A kept import: the upload path shared, storage, sweep and what is read first | 2, 8 | |
| 10 | W | Choosing the file | 0 | |
| 11 | W | Matching columns to fields, and a new table's fields | 10 | |
| 12 | W | A file uploaded and matched in a browser | 9, 11 | **2** |
| 13 | S | Check: every line judged, and the problem file | 9 | |
| 14 | S | Import: the ready lines added all at once, and a new table made from a file | 1, 13 | |
| 15 | W | The check page, the problem file, Import and the result | 11 | |
| 16 | W | End to end, README and notes | 14, 15 | **3** |
| 17 | S | Templates carry their automations (built only if automations exist; otherwise skipped and left in the notes) | 3, 16 | |

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No dependency is added and the lockfile does not change.
- Identifiers only through `server/src/tenant/names.ts` (`qualified`, `columnName`, `quoteIdent`, `fileKey`); every value a person typed, every cell of a file, every record id and every limit is a bound parameter. The bulk insert binds one array for each column, cast by a literal from a fixed table (`ARRAY_TYPE` in `server/src/records/store.ts`), never by anything read from a table's design. An id in a path or body that belongs to another account or app, a malformed id and an id that names nothing answer alike: `not_found` with the same body (`notFound()`). An import belongs to the person who uploaded it: anyone else's, the owner's included, is `not_found`.
- `RecordStore` (`server/src/records/store.ts`) is the single path for every read and write of records. Example records and imported records are written by `RecordStore.bulkAdd`, validated by the validator `create` uses (`validateRecordInput`); the records a link column's text names are found by `RecordStore.matchText` under the `view` decision and its record filter; example records are removed by `RecordStore.deleteUnchanged` under the `delete` decision. Nothing in `server/src/templates/` or `server/src/import/` builds SQL over a record table. So whatever stage 5 makes a role's rights, hidden fields and record rules mean for a write and a read reaches templates and imports through the store.
- Errors are `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422 (413 for a file over its limit, as an attachment upload answers), `busy` 503, in the `ApiError` shape, with plain words a farm office can act on. Every database error a request can cause is answered in that shape, logged through the store's log with its Postgres code and message only, and never surfaces raw: every new statement runs under `storeError`, `plainly` (`server/src/forms/service.ts`) or `designTransaction` (`server/src/schema/service.ts`). A file that cannot be read is refused in words that say what to do next, and nothing of it is kept.
- The design lock order (app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row, then `core.reports` rows in id order, then `core.app_home_reports` rows) is extended, never reordered. **`core.example_records` rows come last**, after the home rows: a table or app delete reaches them through the foreign key, `applyTemplate` inserts them as the last step of its transaction, and `removeExamples` deletes them in statements of their own while holding no other design row. **An import's own row (`core.imports`) comes first**, before the app row: `runImport` takes it `for update` before anything else, and no design call ever reaches an import row, because `core.imports` has no foreign key to `core.apps`, `core.tables` or `core.fields` (an import whose app or table is gone answers `not_found` when it is next read, and the sweep removes it). `applyTemplate` takes design rows only of the app it is making, which no other transaction can see until it commits. The comment at the top of `server/src/schema/service.ts` says all three (Tasks 3, 9).
- A template is applied whole or not at all, and an import adds every ready line or none: each is one transaction, and nothing is added before `Import` is pressed. `Import` pressed twice, or sent again after its answer was lost, adds the records once.
- Every rule is stated once and called: the limits (`IMPORT_LIMITS` in `shared/src/import.ts`), which kinds of field take a column (`isImportableType`, `importableFields`), how a cell becomes a value (`server/src/import/values.ts`), how two names are compared (`matchKey`), a problem's words (`problemText`), the formula guard (`guarded` in `server/src/export/csv.ts`, and its reverse `unguarded` beside it), what a file is (`sniffKind` in `server/src/files/sniff.ts`), a file's name (`cleanFileName`). Messages both sides show are constants in `shared`; the Messages table says where each lives.
- "Today" is never read from the clock inside a rule: `applyTemplate` takes `now` in its options (the real clock when not given) and works out its examples' days with `todayIn(timeZone, now())` in the account's time zone. Tests pass a fixed `now`.
- Nothing a person reads as a number is worked out in the browser: counts of lines and records arrive as numbers and are only grouped in threes; a number read from a file is carried as decimal text from the cell to the database and rounded, when it has more than 6 decimal places, by arithmetic on its digits on the server, never through a JavaScript number (an `.xlsx` number cell is the one exception a file forces: it is a double in the file, and is written back as the shortest decimal text that names that double).
- UI: phone first; every screen works at 360 px wide and the page never scrolls sideways (the box that shows a file's first lines scrolls inside itself, as the grid does); every control is at least `var(--tap)` (48 px) tall; every input has a visible label and a name unique within its part. A button held while its request is out uses `aria-disabled` through `holdProps` (`web/src/tables/hold.ts`) with a guarded handler, never `disabled`, and keeps focus. Focus is never left on the page body by a control that removes itself: a page reached after a save or an upload focuses its heading once. Each failure is a fresh keyed alert, so the same words are said again. A status line exists, empty, before it has words. A page that reads again after a failure says so over what it still shows. Nothing a person chose or typed is lost by a failed request, a session that ended or a conflict: the match, the new table's names and kinds and the chosen file stay on the page.
- Words people see: app, table, field, record, form, report, list, summary, chart, role, automation, template, file, sheet, line, column (of a file only). Never row, query, widget, dashboard, entity, schema, import job, mapping, parse.
- Tests are real code that can fail: Vitest for shared, for server (a real Postgres; harnesses closed with `trackHarnesses()`) and for web (Testing Library; `renderApp`, `mockApi`, `mockApiHolding`, `mockApiGated` from `web/src/test-utils.tsx`; no sleeps; focus assertions waited for with `vi.waitFor`; a replaced global or method put back in `finally` or `afterEach`); Playwright in `desktop`, `phone` (360 x 740) and `phone-webkit`, where every `getByLabel` and role name that could match more than one thing is exact and a test that can run past 20 s on WebKit sets its timeout with a comment saying why. No test depends on the machine's speed or on the clock. Every behaviour has a test that fails without it.
- A task lists every existing test file whose expectations it changes. After every task of lane S, `npm test -w shared && npm test -w server && npm run typecheck -ws --if-present` passes; after every task of lane W, `npm test -w web && npm run typecheck -ws --if-present` passes; a checkpoint task runs `npm test && npm run typecheck -ws --if-present && npm run e2e` and reports the counts per project. The suites need the database the README's "Test" section starts.
- Components are written as the code base writes them: a function with typed props and no declared return type. `e2e/guard.ts` and `e2e/guard.spec.ts` are not changed.
- Counts of browser tests and migration numbers in this plan are from the code as it stood before stage 5 (sixteen tests listed in each project; migrations up to `011`). Stage 5 is built first and its plan adds three browser tests and `012_roles.sql`: with it merged, every browser count here is three higher and this stage's migrations are `013` and `014`. A checkpoint reports the counts it saw.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after. Nothing in the repository says or hints how the code was produced.

## Review Focus

1. **A template that stops part way, is asked for twice at once, or whose example records the person has since made their own.** A failure at the template's last step leaves no app, no table in the account's area and no row of any kind (Task 3, `a template that fails at its last step leaves nothing behind …`); two requests for the same name make one app (Task 3, `two requests for one name at once …`); a changed example is kept and said so, an example machine a real work order links to is kept and said so, a record the person added is never touched, and pressing again removes nothing it should not (Task 4, `a changed example is kept …` and `a record the person added …`).
2. **Dates as offices write them.** `03/04/2025` is March 4 and the check page says dates are read month first; `13/45/2025`, `25/12/2025` and `10/3/25` are problems, each in its own words, never a day silently read the other way round; a spreadsheet's own date cell, a date with a time, a workbook counted from 1904 and a date before 1900-03-01 are read or refused, never shifted by a day (Task 7, `dates: ISO, month first, month names …`; Task 8, `a workbook's date cells …`; Task 13, `the check says dates were read month first …`).
3. **Numbers and text as spreadsheets and our own files write them.** `80000.100000000006`, `1.5E-7`, `(1,250.50)`, `$1,250`, `15%`, a number of nine decimal places, one of sixteen digits and `1.234,56`; and the round trip of the formula guard: text the export wrote as `'=HYPERLINK(…)`, and a tare of `-120` that the problem file wrote, come back as what they were, so the 12 problem lines, fixed, are imported as 12 records (Task 7, `numbers: separators, brackets, signs …` and `text is unguarded …`; Task 14, `the problem file, fixed, imports as exactly its lines …`).
4. **Links, and an import that runs twice or meets a change.** `North 40`, ` north 40 ` and `NORTH 40` are one farm unit; two units of one name are `matches 2 records in Farm Units`; a unit deleted between Check and Import means nothing is added and the person is told to check again; `Import` sent twice at once adds the records once and both answers are the same; a failure in the last batch of 50,000 lines leaves none of them (Task 2, `matchText finds a record by its name …`; Task 13, `a link column …`; Task 14, `Import sent twice at once adds once …`, `a record the lines link to is deleted after the check …` and `a failure in the last batch adds nothing …`).
5. **A file that is not what it says, or is built to exhaust the server.** An `.xls` renamed `.xlsx`, a workbook with a password, a zip whose worksheet inflates past its limit or lies about its size, shared text past its limit, a workbook part with a `<!DOCTYPE`, a CSV with a quote that never closes, 201 columns, 50,001 lines, a file with no lines: each is refused in words that say what to do, before or while it is read, with no row, no stored file and no claim left behind, and the next upload goes through (Task 8, `a workbook that is not one, or is built to exhaust the reader …`; Task 9, `a file that cannot be read is refused and nothing of it is kept …`).

---

## File Structure

```
shared/src/templates.ts                      TemplateId, TemplateSummary, ExamplesState, ExamplesRemoved, the templates' messages
shared/src/import.ts                         IMPORT_LIMITS, the import's types, messages and words, importableFields, matchKey, columnName
shared/package.json                          exports ./templates and ./import
shared/test/templates.test.ts, import.test.ts
server/migrations/012_example_records.sql    core.example_records
server/migrations/013_imports.sql            core.imports
server/src/db.ts                             Db; withTransaction joins a transaction it is given; inTransaction
server/src/schema/service.ts                 designTransaction, createTable, updateTable, addField take Db; the lock-order comment
server/src/apps/service.ts, home.ts          createApp, saveHome take Db
server/src/forms/service.ts                  createForm takes Db
server/src/reports/service.ts                createReport takes Db
server/src/records/store.ts                  bulkAdd, matchText, deleteUnchanged
server/src/templates/model.ts                what a template is
server/src/templates/equipment.ts, farmUnits.ts, loadSheets.ts, index.ts
server/src/templates/apply.ts                applyTemplate, summaryOf
server/src/templates/examples.ts             examplesState, removeExamples
server/src/apps/routes.ts                    GET /api/templates; POST /api/apps with a template; the examples routes
server/src/export/csv.ts                     unguarded, the reverse of guarded
server/src/import/cells.ts                   ImportCell, cellText, plainText
server/src/import/values.ts                  readText, readNumber, readDate, readCheckbox, readChoice
server/src/import/csv.ts                     decodeText, readCsv
server/src/import/guess.ts                   KindGuess, firstLineIsNames, proposeMatch, proposeNewTable
server/src/import/zipRead.ts                 ZipFile: a zip's entries, inflated within a limit
server/src/import/xml.ts                     XmlScanner
server/src/import/xlsx.ts                    openWorkbook
server/src/import/sheet.ts                   openSheet: a stored file's sheets and lines, whichever kind it is
server/src/files/receive.ts                  uploadReceiver: what the attachment upload and the import upload share
server/src/files/routes.ts                   the attachment upload over the receiver
server/src/files/sweeper.ts                  imports past their time leave core.imports
server/src/import/service.ts                 createImport, readImport, setSource, checkImport, problemFile, runImport, discardImport
server/src/import/judge.ts                   checkedMatch, checkedNewTable, LinkFinder, judgeLine
server/src/import/routes.ts                  the import routes
server/src/app.ts                            one receiver for both uploads; the import routes
server/test/design-join.test.ts, store-bulk.test.ts, templates.test.ts, examples.test.ts
server/test/import-values.test.ts, import-csv.test.ts, import-guess.test.ts, import-xlsx.test.ts, sheets.ts, importing.ts
server/test/imports.upload.test.ts, imports.test.ts, import-check.test.ts, import-run.test.ts
server/test/migrate.test.ts                  the list of core tables
web/src/apps/templatesApi.ts, NewAppPage.tsx, Examples.tsx
web/src/apps/AppListPage.tsx                 New app is a link to the new-app page
web/src/apps/AppPage.tsx                     the example records' part; New table from a file; focus after an app is made
web/src/tables/Dialogs.tsx                   ConfirmDialog's confirmLabel
web/src/tables/TablePage.tsx                 Import records
web/src/files/transport.ts                   sendFile answers whatever its route does
web/src/import/api.ts, fixtures.ts
web/src/import/ImportStart.tsx               choosing the file
web/src/import/ImportPage.tsx                one import: its source part, then ImportMatch or ImportFields
web/src/import/ImportSource.tsx, ImportMatch.tsx, ImportFields.tsx
web/src/import/ImportCheck.tsx, ImportDone.tsx
web/src/App.tsx                              /apps/new, /tables/:tableId/import, /apps/:appId/import, /imports/:importId, …/check, …/done
web/src/styles.css                           the new-app choices, the import pages
web tests                                    NewAppPage.test.tsx, Examples.test.tsx, AppListPage.test.tsx (apps); ImportStart.test.tsx, ImportMatch.test.tsx, ImportFields.test.tsx, ImportCheck.test.tsx, ImportDone.test.tsx (import)
e2e/smoke.spec.ts                            signUpAndOpenShop; six tests: three templates, a file matched, an import, a new table from a file
e2e/sheets.ts                                a workbook and a CSV file made for a test
README.md, docs/notes/stage-1-carryover.md
```

The two migrations take the next free numbers when their tasks are built: `012` and `013` as the code stands. Stages 5 and 6 add migrations of their own; whichever is merged first keeps its numbers and the names here move up (see "Decisions made while planning").

## Shared Types and API contract

Task 0 writes these two files whole, as they are here; both lanes build against them.

```ts
// shared/src/templates.ts
export type TemplateId = 'equipment' | 'farm-units' | 'load-sheets';
export const TEMPLATE_IDS: readonly TemplateId[] = ['equipment', 'farm-units', 'load-sheets'];

/** A template as the new-app page shows it. `makes` is one line for each kind of thing it makes, in the order tables, forms, reports, automations (when it makes any), example records. */
export interface TemplateSummary { id: TemplateId; name: string; about: string; appName: string; makes: string[] }

/** How many records of the app are still marked as a template's examples. */
export interface ExamplesState { count: number }
/** What `Remove the example records` did: how many it deleted, and how many it kept because they were changed or because other records link to them. */
export interface ExamplesRemoved { removed: number; changed: number; linked: number }

export const TEMPLATE_MESSAGES = {
  unknown: 'Choose one of the templates, or start empty',
  unread: "The templates couldn't be read, so only an empty app can be made right now.",
  intro: 'This app came with example records, so its forms and reports have something to show.',
  question: 'Remove the example records? Any you have changed are kept.',
  removing: 'Removing the example records...',
} as const;

const records = (n: number): string => `${n.toLocaleString('en-US')} example ${n === 1 ? 'record' : 'records'}`;

/** What a removal says once it is done: `Removed 14 example records. 2 were kept because they were changed. 1 was kept because other records link to it.` */
export function examplesRemovedText(r: ExamplesRemoved): string {
  const kept = (n: number, why: string): string => (n === 0 ? '' : ` ${n.toLocaleString('en-US')} ${n === 1 ? 'was' : 'were'} kept because ${why}.`);
  const first = r.removed === 0 ? 'No example records were removed.' : `Removed ${records(r.removed)}.`;
  return `${first}${kept(r.changed, r.changed === 1 ? 'it was changed' : 'they were changed')}`
    + `${kept(r.linked, r.linked === 1 ? 'other records link to it' : 'other records link to them')}`;
}
```

```ts
// shared/src/import.ts
import type { FieldDef, FieldType } from './types.js';
import { isPlainFieldType } from './formula/fields.js';

export const IMPORT_LIMITS = {
  maxFileBytes: 20_971_520,       // 20 MB, the file as sent
  maxLines: 50_000,               // lines of records in a sheet; the line of names is not counted
  maxColumns: 200,
  sampleLines: 20,                // lines shown before anything is checked
  problemsShown: 100,             // problems listed on the check page; the problem file has every one
  keptPerPerson: 5,               // imports one person has waiting; the oldest goes when a sixth is uploaded
  keptHours: 24,                  // how long an import and its files are kept
  batch: 500,                     // lines read, checked and added at a time
  readsAtOnce: 2,                 // files one server process reads at once
  maxSheetBytes: 268_435_456,     // a worksheet, inflated (256 MB)
  maxStringsBytes: 33_554_432,    // a workbook's shared text, inflated (32 MB)
  maxPartBytes: 4_194_304,        // each of a workbook's small parts, inflated (4 MB)
  maxCellChars: 32_767,           // one cell, a spreadsheet's own limit
  maxSheets: 100,
  choiceValues: 12,               // a column with at most this many different values, each used twice or more on average, is offered as a choice list
} as const;

export type ImportFormat = 'csv' | 'xlsx';
export type ImportState = 'uploaded' | 'checked' | 'imported';
/** The kinds of field a column can be read into; every other kind (and any kind added later) is skipped and said so. */
export type ImportableType = 'text' | 'number' | 'date' | 'checkbox' | 'choice' | 'link';
/** The kinds a column can become in a new table. */
export type NewFieldKind = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export const NEW_FIELD_KINDS: readonly NewFieldKind[] = ['text', 'number', 'date', 'checkbox', 'choice'];
export const NEW_FIELD_KIND_NAMES: Record<NewFieldKind, string> = { text: 'Text', number: 'Number', date: 'Date', checkbox: 'Checkbox', choice: 'Choice list' };

export const isImportableType = (type: FieldType): type is ImportableType => isPlainFieldType(type) || type === 'link';

/** A field a column can be matched to. For a link: the linked table's name and what its records can be found by, the record's name first (`fieldId` null). */
export interface ImportField {
  id: string; name: string; type: ImportableType; required: boolean; options: string[] | null;
  link: { tableName: string; by: { fieldId: string | null; name: string }[] } | null;
}
/** What was read of the file before anything is checked. `columns` are the first line's cells when it holds names, else `Column A`, `Column B`…; a column with no name gets its letter too. */
export interface ImportSource {
  format: ImportFormat; fileName: string; size: number;
  sheets: string[]; sheet: number;      // a workbook's sheets and the one read; [] and 0 for CSV
  firstLineNames: boolean;
  columns: string[];
  sample: string[][];                   // the first lines of records, a text for each column
  lines: number;                        // lines of records in the sheet
}
/** Where a column's values go: a field, or nowhere (`fieldId` null). For a link field, `by` is the field of the linked table the text names; null is the record's name. */
export interface ColumnMatch { column: number; fieldId: string | null; by: string | null }
/** A column as a field of a new table. */
export interface NewField { column: number; skip: boolean; name: string; kind: NewFieldKind }
export interface NewTable { name: string; fields: NewField[] }

/** One thing wrong with one line. `column` and `text` are the cell at fault, when one cell is; `message` is whole without them. */
export interface ImportProblem { line: number; column: string | null; text: string | null; message: string }
export interface ImportCheck {
  ready: number; problemLines: number;
  first: ImportProblem[];               // at most IMPORT_LIMITS.problemsShown
  monthFirst: boolean;                  // a date such as 03/04/2025 was read, month first
  rounded: number;                      // numbers that had more than 6 decimal places
  automationCount: number;             // the table's automations that are on and a record added can set off (added, or coming to meet their conditions), as they are now (Task 17)
  automations: string[];                // their names, for a person who designs the app; [] for anyone else
}
export interface ImportResult { added: number; tableId: string; tableName: string }

export type ImportTarget =
  | { kind: 'table'; tableId: string; tableName: string; fields: ImportField[]; cannot: { name: string; why: string }[] }
  | { kind: 'new' };

/** An import as every one of its routes answers it. `match` is for a table (proposed after an upload or a change of source, then as last checked); `newTable` for a new one. */
export interface ImportView {
  id: string; appId: string; state: ImportState;
  target: ImportTarget; source: ImportSource;
  match: ColumnMatch[] | null; newTable: NewTable | null;
  check: ImportCheck | null; result: ImportResult | null;
}

/** `PUT /api/imports/:id/source` */
export interface ImportSourceInput { sheet: number; firstLineNames: boolean }
/** `POST /api/imports/:id/check`: `match` for a table, `newTable` for a new one. */
export type ImportCheckInput = { match: ColumnMatch[] } | { newTable: NewTable };
/** `POST /api/imports/:id/run`: the number of ready lines the person was shown. */
export interface ImportRunInput { ready: number }

/** The columns the problem file adds before the file's own; a column of either name is never matched to a field. */
export const PROBLEM_COLUMNS = { line: 'Line in file', problem: 'What to fix' } as const;
/** How a link column's text finds its record when it names the record itself: the first of `ImportField.link.by`, with `fieldId` null. */
export const BY_RECORD_NAME = 'Its name';

const n = (count: number): string => count.toLocaleString('en-US');
const plural = (count: number, one: string, many: string): string => `${n(count)} ${count === 1 ? one : many}`;
/** A cell's text as a message repeats it: cut to 40 characters, with … when it was longer. */
export function echoCell(text: string): string {
  const chars = Array.from(text);
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text;
}

export const IMPORT_MESSAGES = {
  kind: 'Choose a .csv or .xlsx file. An .xls, Numbers or Google Sheets file must be saved as .xlsx or CSV first.',
  tooLarge: 'That file is larger than 20 MB. Split it into smaller files, or save it as CSV.',
  empty: 'That file is empty',
  noFile: 'Choose a file to import',
  unreadable: "That file can't be read as a spreadsheet. Save it again as .xlsx or CSV and try again.",
  protected: 'That workbook is protected by a password. Save a copy without the password and try again.',
  tooMuchText: 'That workbook holds more text than can be read. Save the sheet as CSV and import that.',
  tooManyLines: 'That sheet has more than 50,000 lines. Split it into smaller files.',
  tooManyColumns: 'That sheet has more than 200 columns',
  noLines: 'That sheet has no lines to import',
  sheet: 'Choose one of the sheets of this workbook',
  busy: 'Other files are being read right now. Try again in a moment.',
  gone: 'This import is no longer kept. Upload the file again.',
  finished: 'This import is finished. Upload a file to import again.',
  match: 'Match each column to a field or skip it',
  matchField: 'Choose a field of this table that takes a value',
  matchOnce: 'A field can take one column only',
  matchBy: 'Choose what the text in this column names',
  nothingMatched: 'Match at least one column to a field',
  newName: 'Give each field a name of its own',
  newKind: 'Choose text, number, date, checkbox or choice list',
  newNothing: 'Keep at least one column as a field',
  tooManyChoices: "This column has more than 100 different values, so it can't be a choice list. Make it text.",
  notChecked: 'Check the file before importing it',
  changed: 'Things have changed since the check, so nothing was added. Check the file again.',
  monthFirst: 'Dates written like 03/04/2025 are read month first: March 4, 2025.',
  calculated: 'it is calculated',
  files: "files can't be imported",
  otherKind: "this kind of field can't be imported into",
  readOnly: "you can't change this field",
  notNumber: 'is not a number',
  numberTooLong: 'is too large a number',
  notDate: 'is not a date',
  twoDigitYear: 'is not a date: write the year with four digits',
  notMonthFirst: 'is not a date: dates are read month first',
  notYesNo: 'is not yes or no',
  notChoice: 'is not one of the choices',
} as const;

/** `matches no record in Farm Units`; `matches 3 records in Farm Units`. */
export const linkProblem = (matches: number, tableName: string): string =>
  (matches === 0 ? `matches no record in ${tableName}` : `matches ${n(matches)} records in ${tableName}`);

/** A problem as one line: `Date "13/45/2025" is not a date`; with no cell, `Gross: This field is required`. */
export function problemText(p: ImportProblem): string {
  if (p.column === null) return p.message;
  return p.text === null ? `${p.column}: ${p.message}` : `${p.column} "${echoCell(p.text)}" ${p.message}`;
}

export const linesText = (lines: number): string => plural(lines, 'line', 'lines');
/** `3,988 lines are ready and 12 have problems.` */
export function checkedText(c: Pick<ImportCheck, 'ready' | 'problemLines'>): string {
  const ready = `${plural(c.ready, 'line is', 'lines are')} ready`;
  if (c.problemLines === 0) return `${ready}.`;
  return `${ready} and ${n(c.problemLines)} ${c.problemLines === 1 ? 'has' : 'have'} problems.`;
}
export const firstProblemsText = (shown: number, lines: number): string =>
  `Showing the first ${n(shown)} problems. The file of problem lines has all ${n(lines)} lines.`;
export const roundedText = (count: number): string =>
  `${plural(count, 'number', 'numbers')} had more than 6 decimal places and ${count === 1 ? 'was' : 'were'} rounded to 6.`;
export const importButtonText = (ready: number): string => `Import the ${plural(ready, 'ready record', 'ready records')}`;
export const addedText = (r: ImportResult): string => `${plural(r.added, 'record was', 'records were')} added to ${r.tableName}.`;
/** Under the fields of a table that take no column. */
export const cannotText = (name: string, why: string): string => `${name} can't be imported into: ${why}.`;
/** Beside Check when a required field has no column: every line would have a problem. */
export const requiredUnmatchedText = (names: readonly string[]): string =>
  `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} required and ${names.length === 1 ? 'has' : 'have'} no column, so every line will have a problem.`;

/** `Column A`, `Column B` … `Column AA`: a column's name when the file gives none. */
export function columnName(index: number): string {
  let i = index + 1;
  let letters = '';
  while (i > 0) {
    const at = (i - 1) % 26;
    letters = String.fromCharCode(65 + at) + letters;
    i = (i - 1 - at) / 26;
  }
  return `Column ${letters}`;
}

/** A name as two names are compared when columns are matched to fields: letters and digits only, in lower case. */
export const matchKey = (name: string): string => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The fields of a table a column can be matched to, and why each of the others cannot, given the fields the person may not see or change. */
export function importableFields(
  fields: readonly FieldDef[], hidden: ReadonlySet<string>, readOnly: ReadonlySet<string>,
): { can: FieldDef[]; cannot: { name: string; why: string }[] } {
  const can: FieldDef[] = [];
  const cannot: { name: string; why: string }[] = [];
  for (const f of [...fields].sort((a, b) => a.position - b.position)) {
    if (hidden.has(f.id)) continue;
    if (f.type === 'lookup' || f.type === 'rollup' || f.type === 'formula') cannot.push({ name: f.name, why: IMPORT_MESSAGES.calculated });
    else if (f.type === 'attachment') cannot.push({ name: f.name, why: IMPORT_MESSAGES.files });
    else if (!isImportableType(f.type)) cannot.push({ name: f.name, why: IMPORT_MESSAGES.otherKind });
    else if (readOnly.has(f.id)) cannot.push({ name: f.name, why: IMPORT_MESSAGES.readOnly });
    else can.push(f);
  }
  return { can, cannot };
}
```

Types more than one server task uses, each made by the task named:

```ts
// server/src/db.ts (Task 1)
/** The pool, or a client inside a transaction `withTransaction` opened: what a call that may be part of a larger change is given. */
export type Db = Pool | PoolClient;
// server/src/records/store.ts (Task 2)
export interface BulkAdd {
  fields: FieldDef[]; readOnlyFieldIds: ReadonlySet<string>;
  problems(input: Record<string, unknown>): Record<string, string> | null;
  add(client: PoolClient, inputs: readonly Record<string, unknown>[]): Promise<string[]>;
}
// server/src/import/cells.ts (Task 7)
/** A cell as a file holds it: text; a number as plain decimal text; a day; yes or no; or nothing. A CSV file holds only text. */
export type ImportCell = { t: 'text'; v: string } | { t: 'number'; v: string } | { t: 'date'; v: string } | { t: 'bool'; v: boolean } | null;
/** One line of a sheet: its number as a spreadsheet shows it (from 1), and its cells by column. */
export interface SheetLine { line: number; cells: ImportCell[] }
// server/src/import/sheet.ts (Task 8)
export interface OpenSheet { sheets: string[]; lines(sheet: number): AsyncGenerator<SheetLine> }
// server/src/files/receive.ts (Task 9)
export interface Received { id: string; name: string; kind: FileKind; contentType: string; size: number; sha256: string; thumb: Buffer | null }
```

"Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<place>]`. The places of a check are `match` (the list as a whole), `match.<column>` (one column, counted from 0), `name` (a new table's name), `fields` (a new table's list as a whole) and `fields.<column>`.

### Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/templates` | | `TemplateSummary[]`, in the order they are offered | signed in |
| `POST /api/apps` | `{ name, template? }`, `template` a `TemplateId` | 201 `AppDef`; with a template the app holds everything the template makes | the account owner, as today |
| `GET /api/apps/:appId/examples` | | `ExamplesState` | view of the app |
| `POST /api/apps/:appId/examples/remove` | | `ExamplesRemoved` | design of the app, and `delete` on each table through the store |
| `POST /api/tables/:tableId/imports` | multipart, one part `file` | 201 `ImportView`, `target.kind` `table`, with the proposed `match` | add on the table |
| `POST /api/apps/:appId/imports` | multipart, one part `file` | 201 `ImportView`, `target.kind` `new`, with the proposed `newTable` | design of the app |
| `GET /api/imports/:importId` | | `ImportView`; every route's `ImportView` carries `problemsKeptUntil`: for a finished import whose check left a problem file, the day and time it is kept until, in the account's time zone (`2026-12-09 14:05`), else null | its uploader |
| `PUT /api/imports/:importId/source` | `ImportSourceInput` | `ImportView`: state `uploaded`, the source read again, `match` or `newTable` proposed afresh, `check` null | its uploader |
| `POST /api/imports/:importId/check` | `ImportCheckInput` | `ImportView`: state `checked`, with `check` | its uploader, with add on the table or design of the app |
| `GET /api/imports/:importId/problems` | | the problem file, CSV: `Content-Disposition: attachment` with its name, `Content-Length` and `X-File-Size`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` | its uploader |
| `POST /api/imports/:importId/run` | `ImportRunInput` | `ImportView`: state `imported`, with `result`; sent again, the same answer | its uploader, with add on the table (and design of the app for a new table) |
| `DELETE /api/imports/:importId` | | 204 | its uploader |

Errors, beyond `unauthenticated`, `forbidden` and `not_found` as every route answers them:

| Route | Case | Answer |
| --- | --- | --- |
| `POST /api/apps` | `template` is not one of the three | field message `template`: `TEMPLATE_MESSAGES.unknown` |
| | the name is taken | 409 `conflict` `An app named "Shop" already exists`, and nothing is made |
| both uploads | no multipart body, or no part `file` | 422 `IMPORT_MESSAGES.noFile` |
| | no bytes | 422 `IMPORT_MESSAGES.empty` |
| | over 20 MB | 413 `IMPORT_MESSAGES.tooLarge` |
| | not a CSV file or a workbook by its bytes and name | 422 `IMPORT_MESSAGES.kind` |
| | cannot be read; a password; too much shared text; too many lines or columns; no lines | 422 `unreadable`, `protected`, `tooMuchText`, `tooManyLines`, `tooManyColumns`, `noLines` (a CSV file), `noSheetLines` (a workbook none of whose sheets has a line: one whose first sheet is empty opens on the first that has lines) |
| | a sheet's cells add up to more than 64 MB of text; a CSV cell longer than 32,767 characters (the export guard's apostrophe not counted) | 422 `IMPORT_MESSAGES.sheetText`; `cellTooLong(line)` (also from `source`, `check` and `run`) |
| | the reading has used 20 seconds of its own work | 422 `IMPORT_MESSAGES.tooSlow` (also from `source`, `check` and `run`; a run adds nothing) |
| | the person has three uploads out | 503 `busy` `Too many uploads at once. Try again in a moment.` (`UPLOADS_BUSY`) |
| | the server is reading two files, or the account one | 503 `busy` `IMPORT_MESSAGES.busy` (also from `source`, `check` and `run`; a `run` whose account is reading answers `importing` when its own earlier run is still being added) |
| | the file store fails | 503 `busy` `Files can't be stored right now. Try again later.` (`STORE_UNAVAILABLE`) |
| every import route | the import is older than 24 hours, was discarded, or was pushed out by a sixth | 404 `not_found` (the pages say `IMPORT_MESSAGES.gone` for it) |
| | its stored file is gone | 404 `not_found` `IMPORT_MESSAGES.gone` |
| `source`, `check` | the import is already imported | 409 `conflict` `IMPORT_MESSAGES.finished` |
| `source` | `sheet` is not one of the workbook's | field message `sheet`: `IMPORT_MESSAGES.sheet`; the new sheet's own refusals as for an upload |
| `check` | the match or the new table does not hold | field messages at the places above: `match`, `matchField`, `matchOnce`, `matchBy`, `nothingMatched`; a table name as `validateName` words it under `name` (a name taken: `tableNameTaken(name)`); `newName`, `newKind`, `newNothing`, `tooManyChoices` |
| | a later check of the same import began before this one wrote | 409 `conflict` `IMPORT_MESSAGES.checkedSince`, nothing written |
| | the lines with problems are too many for one problem file (80 MB) | 422 `invalid` `IMPORT_MESSAGES.problemsTooLarge` |
| `problems` | the check found no problems, or there was no check | 404 `not_found` |
| `run` | not checked | 409 `conflict` `IMPORT_MESSAGES.notChecked` |
| | `ready` is not the number the check found, or the lines ready now are not that number, or a matched field is gone, or a check began after the run read the import, or the table's fields (a kind, a requirement, a choice) changed after the run read the table | 409 `conflict` `IMPORT_MESSAGES.changed`, nothing added |
| | a new table's name was taken meanwhile | 422 `invalid` `Some fields need attention`, field message `name`: `A table named "Deliveries" already exists`, nothing made (`check` answers the same when the name is taken at the check) |
| | the check found no line ready | 409 `conflict` `IMPORT_MESSAGES.noneReady`: `No line of this file is ready to import. Fix the file or the matching and check it again.` |
| `source`, `check`, `run`, `DELETE` | the import is being added | 409 `conflict` `IMPORT_MESSAGES.importing`: `This import is being added right now. Wait for it to finish.` |
| `source`, `check`, `run` | made for another reading of the file (`sourceVersion` is not the import's) | 409 `conflict` `IMPORT_MESSAGES.sourceChanged`: `The file was read again since this page was opened. Look over the matches and press Check again.` |
| `source` | `separator` is not a comma, a semicolon or a tab, or is sent for a workbook | 422 `invalid` `Some fields need attention`, field message `separator`: `IMPORT_MESSAGES.separator`: `Choose commas, semicolons or tabs` |

Every other route is unchanged. Pages: `/apps/new` (making an app), `/tables/:tableId/import` and `/apps/:appId/import` (choosing the file), `/imports/:importId` (matching, or a new table's fields), `/imports/:importId/check` and `/imports/:importId/done`.

## Messages (each written here once; the file named, or `shared/src/import.ts` when none is)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `TEMPLATE_MESSAGES.unknown` (`shared/src/templates.ts`) | `Choose one of the templates, or start empty` | `POST /api/apps`: `template` |
| `TEMPLATE_MESSAGES.unread` | `The templates couldn't be read, so only an empty app can be made right now.` | the new-app page's alert, with `Try again` |
| `TEMPLATE_MESSAGES.intro` | `This app came with example records, so its forms and reports have something to show.` | the app page, while it has example records |
| `TEMPLATE_MESSAGES.question` | `Remove the example records? Any you have changed are kept.` | the dialog before a removal |
| `TEMPLATE_MESSAGES.removing` | `Removing the example records...` | the dialog's status line while the removal is out |
| `examplesRemovedText(r)` | `Removed 8 example records.`; `Removed 6 example records. 1 was kept because it was changed. 1 was kept because other records link to it.`; `No example records were removed. 2 were kept because other records link to them.` | the app page's status line after a removal |
| `summaryOf(template).makes` (`server/src/templates/apply.ts`) | `Tables: Equipment, Work Orders`; `Form: New work order`; `Reports: Open work orders by machine, Overdue work orders, Cost by machine this year, Open work orders by status, My open work orders`; `8 example records you can remove in one step` | under each template on the new-app page |
| each template's `name` and `about` (`server/src/templates/*.ts`) | `Equipment and work orders`: `Keep a list of your machines and the work done on each, and see what is due, what is overdue and what each machine has cost.` `Farm units and yield`: `Keep your farm units, what each one grew and what came off it, with the yield per acre of each unit and crop over the last 12 months and how much of each crop you hold.` `Load sheets`: `Enter each load from the truck or the scale house on a phone, with its ticket photo, and see what came off each farm unit.` | the new-app page |
| `START_EMPTY_ABOUT` (`web/src/apps/NewAppPage.tsx`) | `No tables yet. You add your own.` | under `Start empty` |
| `MAKING_APP` | `Making your app...` | beside `Create` while the request is out |
| `OWNER_ONLY` | `Only the account owner can create apps` | the new-app page for anyone else (the server's own words for the route) |
| `IMPORT_MESSAGES.kind` | `Choose a .csv or .xlsx file. An .xls, Numbers or Google Sheets file must be saved as .xlsx or CSV first.` | upload, 422; the page's own check of the name before it sends |
| `IMPORT_MESSAGES.tooLarge` | `That file is larger than 20 MB. Split it into smaller files, or save it as CSV.` | upload, 413; the page's own check of the size |
| `IMPORT_MESSAGES.empty`, `noFile` | `That file is empty. Choose a file that holds your records.`; `Choose a file to import` | upload, 422; `noFile` beside `Upload` before a file is chosen |
| `IMPORT_MESSAGES.unreadable` | `That file can't be read as a spreadsheet. Save it again as .xlsx or CSV and try again.` | upload and `source`, 422 |
| `IMPORT_MESSAGES.protected` | `That file is an older Excel workbook (.xls) or is protected by a password. Save it as .xlsx without a password and choose it again.` | upload, 422 |
| `IMPORT_MESSAGES.tooMuchText` | `That workbook holds more text than can be read. Save the sheet as CSV and import that.` | upload and `source`, 422 |
| `IMPORT_MESSAGES.tooManyLines`, `tooManyColumns`, `noLines` | `That sheet has more than 50,000 lines. Split it into smaller files.`; `That sheet has more than 200 columns. Remove the columns you don't need and try again.`; `There are no lines to import there. Check that the file holds your records, or choose another sheet if it has more than one.` | upload and `source`, 422 |
| `IMPORT_MESSAGES.noSheetLines` | `This workbook has no lines in any sheet.` | upload, 422 |
| `IMPORT_MESSAGES.sheetText` | `This sheet holds more text than can be imported at once (64 MB). Split it into smaller files.` | upload, `source`, `check`, `run`: 422 |
| `cellTooLong(line)` | `Line 1,234 has a cell longer than 32,767 characters. Shorten that cell and try again.` | upload, `source`, `check`, `run`: 422, for a CSV file |
| `IMPORT_MESSAGES.tooSlow` | `This file takes too long to read. Save it as CSV, or split it into smaller files.` | upload, `source`, `check`, `run`: 422 |
| `IMPORT_MESSAGES.sheet` | `Choose one of the sheets of this workbook` | `source`: `sheet` |
| `IMPORT_MESSAGES.busy` | `Other files are being read right now. Try again in a moment.` | upload, `source`, `check`, `run`: 503, when the server reads two files or the account one |
| `IMPORT_MESSAGES.gone` | `This import is no longer kept. If it was finished, its records are already in the table; upload the file again only if it was not.` | a missing file or problem file, 404; the import pages for any import that is not found (with `Back to your apps`; over a drawn check page, with `Open <table>` or `Back to the app`), in place of the server's bare `Not found` |
| `problemsKeptUntilText(until)` (`web/src/import/ImportDone.tsx`) | `The lines with problems can be downloaded until 2026-12-09 14:05 at the latest. Uploading five more files removes them sooner.` | the result page, under `notAddedText`, when the view's `problemsKeptUntil` is not null |
| `IMPORT_MESSAGES.finished` | `This import is finished. Upload a file to import again.` | `source`, `check`: 409 |
| `IMPORT_MESSAGES.match`, `matchField`, `matchOnce`, `matchBy`, `nothingMatched` | `Match each column to a field or skip it`; `Choose a field of this table that takes a value`; `A field can take one column only`; `Choose what the text in this column names`; `Match at least one column to a field` | `check`: `match`, `match.<column>`; `nothingMatched` also beside `Check` on the page |
| `IMPORT_MESSAGES.newName`, `newKind`, `newNothing`, `tooManyChoices` | `Give each field a name of its own`; `Choose text, number, date, checkbox or choice list`; `Keep at least one column as a field`; `This column has more than 100 different values, so it can't be a choice list. Make it text.` | `check`: `fields.<column>`, `fields` |
| `IMPORT_MESSAGES.notChecked`, `changed` | `Check the file before importing it`; `Things have changed since the check, so nothing was added. Check the file again.` | `run`: 409; `changed` in the check page's alert, with `Check again` |
| `IMPORT_MESSAGES.noneReady` | `No line of this file is ready to import. Fix the file or the matching and check it again.` | `run`: 409 when the check found no line ready; the check page's alert, with `Back to matching` |
| `IMPORT_MESSAGES.noChoices`, `choiceTooLong` | `This column has no values to make choices from. Choose another kind for it, or leave it out.`; `A value in this column is longer than 80 characters, so it can't be a choice list. Make it text.` | `check`: `fields.<column>` |
| `IMPORT_MESSAGES.sourceChanged` | `The file was read again since this page was opened. Look over the matches and press Check again.` | `check`, `run`: 409 when made for another reading of the file |
| `IMPORT_MESSAGES.checkedSince` | `This file was checked again since, perhaps in another tab. Look over the matches and press Check again.` | `check`: 409 when a later check of the import began first |
| `IMPORT_MESSAGES.problemsTooLarge` | `There are too many lines with problems to put in one file. Match the columns so that fewer lines have problems, or split the file into smaller files.` | `check`: 422 |
| `tableNameTaken(name)` | `A table named "Deliveries" already exists` | `check` and `run`: `name`; the designer's own refusal of a taken table name (`server/src/schema/service.ts`) |
| `IMPORT_MESSAGES.importing` | `This import is being added right now. Wait for it to finish.` | every import route but GET: 409 while the import is being added |
| `IMPORT_MESSAGES.separator`, `SEPARATOR_TEXT` | `Choose commas, semicolons or tabs`; `Values in this file are separated by commas.` (`semicolons.`, `tabs.`) | `source`: `separator`; the match page's source part for a CSV file |
| `IMPORT_MESSAGES.outOfSight` | `Your role would not let you see this record once it was added, so it can't be imported` | a problem of a line, for a role holder with a record rule |
| `moreProblemsText(count)` | `and 3 more` | the problem file's `What to fix`, after a line's first five problems |
| `ROLE_MESSAGES.cantAdd`, `ROLE_MESSAGES.seeingAs` (`shared/src/roles.ts`), and the design refusal (`requireDesign`, `server/src/schema/service.ts`) | `Your role can't add records to this table.`; `You are seeing this app as a role, so nothing can be changed.`; `You don't have access to this app` | the import routes, 403: a role without add on the table; any write while seeing the app as a role; a new table from a file for someone who does not design the app |
| `BULK_NO_PEOPLE` (`server/src/records/store.ts`) | `People can't be set this way` | a bulk add given a person field's value (not reachable from a page) |
| `SOURCE_UNSURE`, `IMPORT_UNREAD`, `IMPORT_UNSURE`, `NOTHING_ADDED` (`web/src/import/api.ts`) | `The file may have been read again. Read the import again before you check.`; `The import couldn't be read again, so what is shown may be out of date.`; `Shortline couldn't be reached to find out whether the records were added. Press Try again to find out.`; `No record was added.` (and `No record was added. <IMPORT_MESSAGES.gone>` when a run is answered not found and the import's read cannot tell) | the import pages |
| `KEEP_SCREEN_ON`, `NOT_SENT`, `TABLE_GONE`, `APP_GONE`, `FILE_CHANGED` (`web/src/import/ImportStart.tsx`) | `Keep this page open and the screen on until the upload has finished.`; `The file was not sent. Press Upload to send it again.`; `This table no longer exists or you no longer have access to it, so nothing can be imported into it.`; `This app no longer exists or you no longer have access to it, so no table can be made in it.`; `This file changed after you chose it. Choose it again.` | the page that chooses the file; `FILE_CHANGED` when an upload fails and the chosen file can no longer be read, with the file control and no `Try again` |
| `LOADING_IMPORT` (`web/src/import/ImportPage.tsx`) | `Loading the import...` | the matching page while the import is read |
| `SEPARATED_BY` (`web/src/import/ImportSource.tsx`) | `Separated by` | the label of a CSV file's separator on the source part |
| `KEPT` (`web/src/import/useSourceBound.tsx`) | `The file was read again. Your choices are kept for columns with the same name; check the others.` | the matching pages after a re-read |
| `LEAVE_MATCH` (`web/src/import/ImportMatch.tsx`) | `Leave this page? The columns you matched will be lost.` | leaving the match page |
| `LEAVE_FIELDS`, `recordNamedByText(field)`, `NAMED_BY_NUMBER` (`web/src/import/ImportFields.tsx`) | `Leave this page? The table name and fields you changed will be lost.`; `Each record will be named by its Ticket. You can change this later in the table's design.`; `Records will be named by their number until a text field is added.` | the new-table-from-a-file page |
| `RUN_UNFINISHED` (`web/src/import/ImportCheck.tsx`) | `The import did not finish. No record was added.` | the check page |
| `APP_UNSURE`, `APP_NOT_MADE`, `APP_NOT_THERE_YET`, `CREATE_WAITS` (`web/src/apps/NewAppPage.tsx`) | `The answer to Create didn't arrive, so it isn't known yet whether the app was made. Press Try again to find out.`; `The app was not made.`; `The answer to Create didn't arrive, and the app is not in your apps yet. Try again.`; `Create waits until it is known whether the app was made.` | the new-app page; `CREATE_WAITS` under `Create` while it is held for a lost answer |
| `EXAMPLES_NONE_LEFT`, `EXAMPLES_UNCOUNTED`, `examplesUnsureText(left)` (`web/src/apps/Examples.tsx`) | `This app holds no example records now.`; `The answer to Remove didn't arrive, and the example records couldn't be counted. Press Try again to count them.`; `The answer to Remove didn't arrive. This app still holds 3 example records. Press Remove to remove them.` | the example records' part of the app page |
| `IMPORT_MESSAGES.monthFirst` | `Dates written like 03/04/2025 are read month first: March 4, 2025.` | the check page, when a date of that form was read |
| `IMPORT_MESSAGES.calculated`, `files`, `otherKind`, `readOnly`, `notFindable`, in `cannotText(name, why)` | `Net can't be imported into: it is calculated.`; `Ticket photo can't be imported into: files can't be imported.`; `… this kind of field can't be imported into.`; `… you can't change this field.`; `Farm unit can't be imported into: its records can't be found by a name you can see.` | under the columns on the match page |
| `IMPORT_MESSAGES.notNumber`, `numberTooLong`, `notDate`, `twoDigitYear`, `notMonthFirst`, `notYesNo`, `notChoice`, and `linkProblem(n, table)`, in `problemText(p)` | `Gross "heavy" is not a number`; `Gross "12345678901234567" is too large a number`; `Date "13/45/2025" is not a date`; `Date "10/3/25" is not a date: write the year with four digits`; `Date "25/12/2025" is not a date: dates are read month first`; `Paid "maybe" is not yes or no`; `Status "Opne" is not one of the choices`; `Farm Unit "North 4O" matches no record in Farm Units`; `Truck "Truck 1" matches 1 record in Trucks`; `Truck "Truck 1" matches 2 records in Trucks` | a problem of a line: the check page (`Line 17: …`) and the problem file's `What to fix` |
| the record validator's own words (`server/src/records/validate.ts`), in `problemText(p)` | `Gross: This field is required`; `Notes: Keep this under 10,000 characters` | the same, for what the store's validation refuses |
| `PROBLEM_COLUMNS` | `Line in file`, `What to fix` | the problem file's first two columns |
| `BY_RECORD_NAME` | `Its name` | the first choice of `Find the <table> record by` on the match page |
| `checkedText(check)` | `3,988 lines are ready and 12 have problems.`; `1 line is ready and 1 has problems.`; `4,000 lines are ready.` | the check page's status line |
| `firstProblemsText(shown, lines)` | `Showing the first 100 problems. The file of problem lines has all 212 lines.` | under the check page's list when there are more |
| `roundedText(count)` | `3 numbers had more than 6 decimal places and were rounded to 6.` | the check page |
| `automationsText(count, names)` | `Importing these lines can set off 1 automation: Add a load to its farm unit's inventory.`; `Importing these lines can set off 2 automations: Add net to inventory, Tell the office.`; to anyone who does not design the app, `Importing these lines can set off 2 automations.` | the check page, when records added to the table can set off its automations (`ImportCheck.automationCount`, `automations`; Task 17) |
| `importButtonText(ready)` | `Import the 3,988 ready records`; `Import the 1 ready record` | the check page's button |
| `addedText(result)` | `3,988 records were added to Loads.`; `1 record was added to Loads.` | the result page |
| `requiredUnmatchedText(names)` | `Farm unit, Truck are required and have no column, so every line will have a problem.` | the match page's status line beside `Check` |
| `linesText(lines)` | `4,000 lines` | beside the file's name on the import pages |
| `BULK_NO_FILES`, `BULK_MATCH_FIELD` (`server/src/records/store.ts`) | `Files can't be added this way`; `Choose a text field of the linked table, or its record name` | a bulk add given an attachment field's value; `matchText` by a field that is not text (neither is reachable from a page) |
| `IMPORT_HINT` (`web/src/import/ImportStart.tsx`) | `Choose a .csv or .xlsx file of up to 20 MB and 50,000 lines. Nothing is added until you have checked it.` | the top of the page that chooses the file |
| `UPLOADING`, `uploadingName(fileName)`, `READING_FILE` | `Uploading...`; `Uploading loads 2025.xlsx`, with the percent beside it (`40%`); `Reading the file...` | that page's status line, said once while the file goes; the progress bar's name; `READING_FILE` also while a change of sheet is out |
| `REMATCHED` (`web/src/import/ImportSource.tsx`) | `The file was read again and its columns matched afresh.` | the source part's status line after a change of sheet or of the first-line tick |
| `takenFromText(field, from)` (`web/src/import/ImportMatch.tsx`) | `Farm unit now takes this column; Unit is skipped.` | the match page's status line when a field is taken from another column |
| `examplesText(values)` | `For example: T-1001, T-1002, T-1003` (the column's first three values that are not empty; `No values in the first lines.` when there are none) | under each column's name |
| `CHECKING`, `IMPORTING` | `Checking every line...`; `Importing...` | beside `Check`; beside the import button |
| `DISCARDING`, `CHECK_WAITS` (`web/src/import/ImportMatch.tsx`) | `Letting go of this file...`; `Check waits until the import has been read again.` | the match pages' bar, beside the held `Choose another file` and `Check` |
| `NOTHING_READY` (`web/src/import/ImportCheck.tsx`) | `No line is ready to import.` | beside the import button when the check found none |
| `notAddedText(lines)` (`web/src/import/ImportDone.tsx`) | `12 lines had problems and were not added. Download them, fix them in the file and import it again.` (`1 line had problems and was not added. Download it, fix it in the file and import it again.`) | the result page |

Words used exactly so: the links and buttons `New app`, `Create`, `Try again`, `Remove the example records`, `Remove`, `Cancel`, `Import records`, `New table from a file`, `Upload`, `Cancel upload`, `Check`, `Check again`, `Choose another file`, `Download the problem lines`, `Back to matching`, `Open <table>`, `Import another file`, `Back to your apps`, `Back to <table>`, `Back to <app>`; the headings `New app`, `Import records into <table>`, `New table from a file`, `Match columns`, `First lines of the file`, `Check`, `Import finished`; the labels `App name`, `Start from` (the group: `Start empty`, then each template by its name), `File`, `Sheet`, `The first line holds the names of the columns`, `Goes into` (with `Skip this column` first), `Find the <table> record by` (with `Its name` first), `Table name`, `Field name`, `Kind` (`Text`, `Number`, `Date`, `Checkbox`, `Choice list`), `Skip this column`; a problem's line `Line 17: <problem>`; the statuses `Loading templates...`, `Loading the import...`, `Preparing the file...` and `The download has started.` (`EXPORT_PREPARING` and `EXPORT_STARTED` of `web/src/reports/ReportExport.tsx`, used as they are). Messages that already exist and are used as they are: `Not found`, `Some fields need attention`, `This field is required` (`FIELD_REQUIRED`) and the validator's other words, `That record no longer exists`, `Too many uploads at once. Try again in a moment.`, `Files can't be stored right now. Try again later.`, `An app named "…" already exists`, `Someone else is changing this app. Try again.`, `That took too long. Try again. If this table has long formulas, shortening or removing one will help.`, `Your session ended. Sign in, then try again.` (`SESSION_ENDED_SAVE`), `The file didn't arrive whole, so it was not saved. Try again.` (`CUT_SHORT`), `Can't reach Shortline. Check your connection and try again.`, `This app doesn't exist or you don't have access to it.`

---

### Task 0: Shared types, limits, messages and the API contract

**Lane:** S. Merged into both checkouts before any other task starts.

**Files:**
- Create: `shared/src/templates.ts`, `shared/src/import.ts` (both whole, as in "Shared Types and API contract"), `shared/test/templates.test.ts`, `shared/test/import.test.ts`
- Modify: `shared/package.json` (`exports` gains `"./templates": "./src/templates.ts"` and `"./import": "./src/import.ts"` after `"./reports"`)

**Interfaces:**
- Consumes: `FieldDef`, `FieldType` (`shared/src/types.ts`); `isPlainFieldType` (`shared/src/formula/fields.ts`); `FILE_LIMITS.pendingHours` (`shared/src/files.ts`), which `IMPORT_LIMITS.keptHours` must equal, because an import's stored file is removed by the claim an upload makes, due after `pendingHours`.
- Produces: everything in the two files. Nothing else in `shared` changes; no type of `shared/src/types.ts` changes.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/import.test.ts
import { expect, test } from 'vitest';
import { FILE_LIMITS } from '../src/files.js';
import {
  IMPORT_LIMITS, IMPORT_MESSAGES, PROBLEM_COLUMNS, addedText, cannotText, checkedText, columnName, echoCell, firstProblemsText, importButtonText,
  importableFields, isImportableType, linkProblem, matchKey, problemText, requiredUnmatchedText, roundedText,
} from '../src/import.js';
import type { FieldDef, FieldType } from '../src/types.js';

test('the limits are stated once, and an import is kept exactly as long as an uploaded file waits', () => {
  expect(IMPORT_LIMITS).toEqual({
    maxFileBytes: 20_971_520, maxLines: 50_000, maxColumns: 200, sampleLines: 20, problemsShown: 100, keptPerPerson: 5, keptHours: 24, batch: 500,
    readsAtOnce: 2, maxSheetBytes: 268_435_456, maxStringsBytes: 33_554_432, maxPartBytes: 4_194_304, maxCellChars: 32_767, maxSheets: 100, choiceValues: 12 });
  expect(IMPORT_LIMITS.keptHours).toBe(FILE_LIMITS.pendingHours);
  expect(IMPORT_LIMITS.maxFileBytes).toBeLessThan(FILE_LIMITS.maxFileBytes);
});

test('a problem reads as the cell at fault and what is wrong with it; a long cell is cut; a problem with no cell names its field', () => {
  expect(problemText({ line: 17, column: 'Date', text: '13/45/2025', message: IMPORT_MESSAGES.notDate })).toBe('Date "13/45/2025" is not a date');
  expect(problemText({ line: 301, column: 'Farm Unit', text: 'North 4O', message: linkProblem(0, 'Farm Units') })).toBe('Farm Unit "North 4O" matches no record in Farm Units');
  expect(linkProblem(2, 'Trucks')).toBe('matches 2 records in Trucks');
  expect(problemText({ line: 2, column: 'Gross', text: null, message: 'This field is required' })).toBe('Gross: This field is required');
  expect(problemText({ line: 2, column: null, text: null, message: 'x' })).toBe('x');
  expect(echoCell('x'.repeat(41))).toBe(`${'x'.repeat(40)}…`);
  expect(echoCell('\u{1F69C}'.repeat(40))).toBe('\u{1F69C}'.repeat(40));
});

test('counts are worded for one and for many, grouped in threes', () => {
  expect(checkedText({ ready: 3988, problemLines: 12 })).toBe('3,988 lines are ready and 12 have problems.');
  expect(checkedText({ ready: 1, problemLines: 1 })).toBe('1 line is ready and 1 has problems.');
  expect(checkedText({ ready: 4000, problemLines: 0 })).toBe('4,000 lines are ready.');
  expect(checkedText({ ready: 0, problemLines: 3 })).toBe('0 lines are ready and 3 have problems.');
  expect(importButtonText(3988)).toBe('Import the 3,988 ready records');
  expect(importButtonText(1)).toBe('Import the 1 ready record');
  expect(addedText({ added: 3988, tableId: 't', tableName: 'Loads' })).toBe('3,988 records were added to Loads.');
  expect(addedText({ added: 1, tableId: 't', tableName: 'Loads' })).toBe('1 record was added to Loads.');
  expect(firstProblemsText(100, 212)).toBe('Showing the first 100 problems. The file of problem lines has all 212 lines.');
  expect(roundedText(1)).toBe('1 number had more than 6 decimal places and was rounded to 6.');
  expect(roundedText(3)).toBe('3 numbers had more than 6 decimal places and were rounded to 6.');
  expect(requiredUnmatchedText(['Farm unit', 'Truck'])).toBe('Farm unit, Truck are required and have no column, so every line will have a problem.');
  expect(requiredUnmatchedText(['Truck'])).toBe('Truck is required and has no column, so every line will have a problem.');
  expect(cannotText('Net', IMPORT_MESSAGES.calculated)).toBe("Net can't be imported into: it is calculated.");
});

test('a column with no name is named by its letter, and names are compared by their letters and digits alone', () => {
  expect([0, 1, 25, 26, 27, 199].map(columnName)).toEqual(['Column A', 'Column B', 'Column Z', 'Column AA', 'Column AB', 'Column GR']);
  for (const name of ['Farm Unit', 'farm unit', ' FARM_UNIT ', 'Farm-unit:', 'ＦarmUnit']) expect(matchKey(name)).toBe('farmunit');
  expect(matchKey('Net (lb)')).toBe('netlb');
  expect(matchKey('Café')).toBe('café');
  expect(matchKey('Line in file')).toBe(matchKey(PROBLEM_COLUMNS.line));
});

test('plain fields and links take a column; calculated fields, files, read-only fields and any kind not known here are named with their reason; hidden fields are not named at all', () => {
  const field = (id: string, type: string, position: number): FieldDef =>
    ({ id, tableId: 't', name: id, type: type as FieldType, required: false, position, options: null, config: null });
  const fields = [field('Photo', 'attachment', 9), field('Ticket', 'text', 0), field('Unit', 'link', 1), field('Net', 'formula', 2), field('Loads', 'rollup', 3),
    field('Plate', 'lookup', 4), field('Secret', 'number', 5), field('Locked', 'date', 6), field('Driver', 'user', 7), field('Paid', 'checkbox', 8)];
  const { can, cannot } = importableFields(fields, new Set(['Secret']), new Set(['Locked']));
  expect(can.map((f) => f.id)).toEqual(['Ticket', 'Unit', 'Paid']);
  expect(cannot).toEqual([
    { name: 'Net', why: 'it is calculated' }, { name: 'Loads', why: 'it is calculated' }, { name: 'Plate', why: 'it is calculated' },
    { name: 'Locked', why: "you can't change this field" }, { name: 'Driver', why: "this kind of field can't be imported into" },
    { name: 'Photo', why: "files can't be imported" }]);
  expect(['text', 'number', 'date', 'checkbox', 'choice', 'link', 'lookup', 'rollup', 'formula', 'attachment', 'user'].filter((t) => isImportableType(t as FieldType)))
    .toEqual(['text', 'number', 'date', 'checkbox', 'choice', 'link']);
});
```

```ts
// shared/test/templates.test.ts
import { expect, test } from 'vitest';
import { TEMPLATE_IDS, examplesRemovedText } from '../src/templates.js';

test('three templates, and what a removal says for every mix of removed and kept', () => {
  expect(TEMPLATE_IDS).toEqual(['equipment', 'farm-units', 'load-sheets']);
  expect(examplesRemovedText({ removed: 8, changed: 0, linked: 0 })).toBe('Removed 8 example records.');
  expect(examplesRemovedText({ removed: 1, changed: 0, linked: 0 })).toBe('Removed 1 example record.');
  expect(examplesRemovedText({ removed: 6, changed: 1, linked: 1 }))
    .toBe('Removed 6 example records. 1 was kept because it was changed. 1 was kept because other records link to it.');
  expect(examplesRemovedText({ removed: 0, changed: 2, linked: 2 }))
    .toBe('No example records were removed. 2 were kept because they were changed. 2 were kept because other records link to them.');
  expect(examplesRemovedText({ removed: 1234, changed: 0, linked: 0 })).toBe('Removed 1,234 example records.');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- import templates`
Expected: FAIL, cannot find module `../src/import.js` and `../src/templates.js`.

- [ ] **Step 3: Write the two files as in "Shared Types and API contract", and add the two exports to `shared/package.json`**

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the shared types, limits and words of templates and import"
```

---

### Task 1: A design change can be part of a larger one

**Lane:** S.

**Files:**
- Modify: `server/src/db.ts` (`Db`, `withTransaction`, `inTransaction`), `server/src/schema/service.ts` (`designTransaction`, `createTable`, `changeTable`, `updateTable`, `addField`), `server/src/apps/service.ts` (`createApp`), `server/src/apps/home.ts` (`saveHome`), `server/src/forms/service.ts` (`ownTable`, `createForm`), `server/src/reports/service.ts` (`ownTable`, `prepare`, `createReport`)
- Test: `server/test/design-join.test.ts`

**Interfaces:**
- Consumes: the seven services as built. Each opens its own transaction today: `createTable`, `addField`, `changeTable`, `createForm`, `createReport` and `saveHome` call `designTransaction(pool, async (client) => …)`, which is `withTransaction(pool, fn)` with three database errors answered plainly, and `createApp` sends one statement on the pool (`await pool.query('insert into core.apps (id, account_id, name) values ($1, $2, $3)', …)`). None can be called inside a caller's transaction as it stands, which is what applying a template whole needs.
- Produces:

```ts
// server/src/db.ts
/** The pool, or a client inside a transaction `withTransaction` opened: what a call that may be part of a larger change is given. */
export type Db = Pool | PoolClient;

/** The clients a `withTransaction` holds a transaction open on. */
const open = new WeakSet<PoolClient>();
const isPool = (db: Db): db is Pool => db instanceof pg.Pool;

/** Whether `db` is a client inside a transaction `withTransaction` opened. */
export const inTransaction = (db: Db): boolean => !isPool(db) && open.has(db);

/**
 * Runs `fn` in a transaction. Given the pool, it opens one on a connection of its own, commits when `fn` resolves and
 * rolls back when it throws. Given a client that is inside a transaction this function opened, it joins it: `fn` runs
 * on that client, nothing is begun or committed, and what `fn` throws is thrown on, for the transaction's owner to roll
 * back. A client that is not inside such a transaction is refused: its statements would each commit on their own.
 */
export async function withTransaction<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  if (!isPool(db)) {
    if (!open.has(db)) throw new Error('a client outside a transaction was given where a transaction is joined');
    return fn(db);
  }
  const client = await db.connect();
  try {
    await client.query('begin');
    open.add(client);
    const result = await fn(client);
    open.delete(client);
    await client.query('commit');
    return result;
  } catch (err) {
    open.delete(client);
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
```

- The parameter `pool: Pool` becomes `pool: Db` in exactly these signatures, and nothing else about them changes: `designTransaction`, `createTable`, `changeTable`, `updateTable`, `addField` (`server/src/schema/service.ts`); `createApp` (`server/src/apps/service.ts`); `saveHome` (`server/src/apps/home.ts`); `ownTable` and `createForm` (`server/src/forms/service.ts`); `ownTable`, `prepare` and `createReport` (`server/src/reports/service.ts`). Every statement those functions send goes through the value they were given (`pool.query`, `getTable(pool, …)`, `designTransaction(pool, …)`), so given a transaction's client every one of them is sent inside it, and a read made after a write sees the write. `designTransaction` given a client still answers a foreign-key violation as `not_found` and a deadlock or a cut-off statement as `Someone else is changing this app. Try again.`; the owner of the transaction rolls back.
- What stays on the pool, by design: `createForm` and `createReport` read the names of records a body names (a link default, a link condition) through the `RecordStore` they are given, on its own pool, before their transaction, and only when the body names one (`if (wanted.size === 0) return out;` in `recordNames`). A caller inside a transaction must therefore send a body that names no record; a template never does (Task 3 tests that).
- Called with the pool, every one of these behaves exactly as before: the existing suites pass unchanged, and they are this task's proof of that.
- A call that catches a database error inside a joined transaction and carries on would be carrying on in a transaction Postgres has already aborted. None of the seven does: each turns the error into an `AppError` and throws it (`if (isUniqueViolation(err)) throw new AppError('conflict', …)`). The test below pins that a refusal inside leaves the outer transaction to fail as a whole.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/design-join.test.ts
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { readHome, saveHome } from '../src/apps/home.js';
import { createApp } from '../src/apps/service.js';
import { inTransaction, withTransaction } from '../src/db.js';
import { createForm, listAppForms } from '../src/forms/service.js';
import { RecordStore } from '../src/records/store.js';
import { createReport, listAppReports } from '../src/reports/service.js';
import { addField, createTable, designTransaction, updateTable } from '../src/schema/service.js';
import { schemaName } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';
import { list, watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();

async function setup() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize);
  return { h, owner, store };
}
/** What the account holds: its apps, and the record tables in its own area of the database. */
async function held(h: Harness, accountId: string) {
  const apps = (await h.pool.query<{ name: string }>('select name from core.apps where account_id = $1 order by name', [accountId])).rows.map((r) => r.name);
  const { rows } = await h.pool.query<{ n: number }>('select count(*)::int as n from pg_tables where schemaname = $1', [schemaName(accountId)]);
  const design = (await h.pool.query<{ n: number }>(
    `select (select count(*) from core.tables) + (select count(*) from core.fields) + (select count(*) from core.forms)
          + (select count(*) from core.reports) + (select count(*) from core.app_home_reports) as n`)).rows[0]!.n;
  return { apps, recordTables: rows[0]!.n, designRows: Number(design) };
}
/** An app with Equipment and Work Orders, a link, a lookup, a rollup, a formula, a record name, a form, a report and a home list, all made on `db`. */
async function shop(db: Parameters<typeof createApp>[0], store: RecordStore, owner: { userId: string; accountId: string }, name = 'Shop') {
  const app = await createApp(db, owner.accountId, name);
  const ctx: AccessContext = { userId: owner.userId, accountId: owner.accountId, appId: app.id, role: 'owner' };
  const equipment = await createTable(db, ctx, 'Equipment');
  const orders = await createTable(db, ctx, 'Work Orders');
  const machineName = await addField(db, ctx, equipment.id, { name: 'Name', type: 'text', required: true });
  const serial = await addField(db, ctx, equipment.id, { name: 'Serial number', type: 'text' });
  const title = await addField(db, ctx, orders.id, { name: 'Title', type: 'text', required: true });
  const machine = await addField(db, ctx, orders.id, { name: 'Equipment', type: 'link', config: { targetTableId: equipment.id } });
  const cost = await addField(db, ctx, orders.id, { name: 'Cost', type: 'number' });
  await addField(db, ctx, orders.id, { name: 'Serial number', type: 'lookup', config: { linkFieldId: machine.id, targetFieldId: serial.id } });
  await addField(db, ctx, orders.id, { name: 'Doubled', type: 'formula', config: { expression: '[Cost] * 2' } });
  await addField(db, ctx, equipment.id, { name: 'Total cost', type: 'rollup', config: { childTableId: orders.id, linkFieldId: machine.id, fn: 'sum', targetFieldId: cost.id } });
  await updateTable(db, ctx, equipment.id, { labelFieldId: serial.id });
  await createForm(db, store, ctx, orders.id, { name: 'New work order', fields: [
    { fieldId: title.id, hidden: false, required: false, default: null, keep: false }, { fieldId: machine.id, hidden: false, required: false, default: null, keep: true }] });
  const report = await createReport(db, store, ctx, orders.id, { name: 'Work orders', ...list({ columns: [title.id, cost.id] }) });
  await saveHome(db, ctx, { reportIds: [report.id], version: 1 });
  return { app, ctx, equipment, orders, machineName, report };
}

test('one design transaction holds an app, its tables, every kind of field, a form, a report and its home list; thrown out of, it leaves nothing', async () => {
  const { h, owner, store } = await setup();
  await expect(designTransaction(h.pool, async (client) => {
    expect(inTransaction(client)).toBe(true);
    const made = await shop(client, store, owner);
    // Inside the transaction everything is there to read on its client; nobody else sees any of it.
    expect((await client.query<{ name: string }>('select name from core.tables where app_id = $1 order by name', [made.app.id])).rows.map((r) => r.name))
      .toEqual(['Equipment', 'Work Orders']);
    expect(await held(h, owner.accountId)).toEqual({ apps: [], recordTables: 0, designRows: 0 });
    throw new Error('stop');
  })).rejects.toThrow('stop');
  expect(await held(h, owner.accountId)).toEqual({ apps: [], recordTables: 0, designRows: 0 });
});

test('committed, the same change is an app like any other, and every statement of it was sent on one connection', async () => {
  const { h, owner, store } = await setup();
  const watch = watchConnections({ h });
  const direct = vi.spyOn(h.pool, 'query');
  let made: Awaited<ReturnType<typeof shop>>;
  try {
    made = await designTransaction(h.pool, (client) => shop(client, store, owner));
    // One connection was taken, for the whole change, and nothing was sent past it; `begin` and `commit` were sent once each.
    expect([watch.released.length, direct.mock.calls.length]).toEqual([1, 0]);
    expect(watch.sent.filter((sql) => /^(begin|commit|rollback)$/i.test(sql.trim()))).toEqual(['begin', 'commit']);
  } finally {
    direct.mockRestore();
    watch.restore();
  }
  expect(await held(h, owner.accountId)).toMatchObject({ apps: ['Shop'], recordTables: 2 });
  expect((await listAppForms(h.pool, made.ctx)).map((f) => f.name)).toEqual(['New work order']);
  expect((await listAppReports(h.pool, made.ctx)).map((r) => r.name)).toEqual(['Work orders']);
  expect(await readHome(h.pool, made.ctx)).toEqual({ reportIds: [made.report.id], version: 2 });
  // The ordinary routes work on it: a record is added and read back with its rollup.
  const added = await h.app.inject({ method: 'POST', url: `/api/tables/${made.equipment.id}/records`, headers: { cookie: owner.cookie }, payload: { values: { [made.machineName.id]: 'JD 8245R' } } });
  expect(added.statusCode).toBe(201);
});

test('a refusal inside (a table name taken within the same change) is the answer the call gives alone, and the whole change is undone', async () => {
  const { h, owner, store } = await setup();
  await shop(h.pool, store, owner, 'Kept');
  await expect(designTransaction(h.pool, async (client) => {
    const made = await shop(client, store, owner, 'Second');
    await createTable(client, made.ctx, 'equipment');
  })).rejects.toMatchObject({ code: 'conflict', message: 'A table named "equipment" already exists' });
  await expect(designTransaction(h.pool, (client) => shop(client, store, owner, 'kept')))
    .rejects.toMatchObject({ code: 'conflict', message: 'An app named "kept" already exists' });
  expect(await held(h, owner.accountId)).toMatchObject({ apps: ['Kept'], recordTables: 2 });
});

test('a client that is not inside a transaction is refused, and a transaction that has ended is no longer joined', async () => {
  const { h } = await setup();
  const client = await h.pool.connect();
  try {
    await expect(withTransaction(client, async () => 1)).rejects.toThrow('a client outside a transaction was given where a transaction is joined');
    expect(inTransaction(client)).toBe(false);
  } finally {
    client.release();
  }
  let kept: Parameters<Parameters<typeof withTransaction>[1]>[0] | undefined;
  await withTransaction(h.pool, async (c) => { kept = c; });
  expect(inTransaction(kept!)).toBe(false);
  expect(inTransaction(h.pool)).toBe(false);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- design-join`
Expected: FAIL to compile: `inTransaction` is not exported by `../src/db.js`, and a `PoolClient` is not assignable to the `Pool` the services take.

- [ ] **Step 3: Change `withTransaction` and add `Db` and `inTransaction` as above; widen the eleven signatures**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line; no existing test file changes.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a design change joins a transaction it is given, so several can be made as one or not at all"
```

---

### Task 2: Records in bulk: `bulkAdd`, `matchText`, `deleteUnchanged`

**Lane:** S.

**Files:**
- Modify: `server/src/records/store.ts`
- Test: `server/test/store-bulk.test.ts`

**Interfaces:**
- Consumes: `RecordStore.decide`, `visibleFields`, `plan`, `bound`, `guarded` (private, as built); `validateRecordInput` (`server/src/records/validate.ts`); `hasColumn` (`server/src/schema/fieldTypes.ts`); `foldText` (`server/src/records/reportSql.ts`) and `SPACE` (`server/src/records/filterSql.ts`), the folding text `is` uses; `deleteRecordFiles` (`server/src/files/records.ts`); `inTransaction` (Task 0's contract, built in Task 1; this task needs only its signature, so the two tasks can be built in either order and merged in number order).
- How records are added today: one at a time. `create` validates one input, opens a transaction of its own on the pool (`return await withTransaction(this.pool, async (c) => {` in `writeAndRead`), inserts one row and reads it back with the full read plan. The export reads in batches (`REPORT_LIMITS.exportBatch`, 500, in `reportRecords`); there is no write counterpart. This task adds it.
- Produces:

```ts
// server/src/records/store.ts
/** The most records `BulkAdd.add` writes with one statement: the write counterpart of `REPORT_LIMITS.exportBatch`. */
export const BULK_BATCH = 500;
export const BULK_NO_FILES = "Files can't be added this way";
export const BULK_MATCH_FIELD = 'Choose a text field of the linked table, or its record name';

/** The array each kind of column is bound as, one array a column. Fixed text, never from a table's design. */
const ARRAY_TYPE: Record<PlainFieldType | 'link', string> = {
  text: 'text[]', number: 'numeric[]', date: 'date[]', checkbox: 'boolean[]', choice: 'text[]', link: 'bigint[]',
};

export interface BulkAdd {
  /** The fields a new record may be given here: those the `add` decision does not hide. */
  fields: FieldDef[];
  readOnlyFieldIds: ReadonlySet<string>;
  /** What `create` would refuse this record for, by field id; null when it would take it. Nothing is written. */
  problems(input: Record<string, unknown>): Record<string, string> | null;
  /**
   * Adds the records with one statement on `client`, which must be inside a transaction: all of them or, when one is
   * refused (`invalid`, its place among `inputs` under `fields.record`), none. Their ids, in the order given. At most
   * `BULK_BATCH` a call.
   */
  add(client: PoolClient, inputs: readonly Record<string, unknown>[]): Promise<string[]>;
}

// in class RecordStore, after `create`
  /**
   * What adding many records to a table goes through: the `add` decision, asked once, and with it the fields a new
   * record may be given, a check of one record that writes nothing (`problems`, the very check `create` makes), and
   * `add`, which writes a batch with one statement on the caller's transaction. Nothing is read back.
   */
  async bulkAdd(ctx: AccessContext, table: TableDef): Promise<BulkAdd> {
    const decision = await this.decide(ctx, table, 'add');
    const fields = this.visibleFields(table, decision);
    const columns = fields.filter((f) => hasColumn(f.type));
    const check = (input: Record<string, unknown>) => {
      const sent = Object.keys(input).filter((id) => input[id] !== undefined);
      const files = sent.find((id) => fields.some((f) => f.id === id && f.type === 'attachment'));
      if (files !== undefined) return { ok: false as const, fields: { [files]: BULK_NO_FILES } };
      return validateRecordInput(fields, input, 'create', decision.readOnlyFieldIds);
    };
    const target = qualified(ctx.accountId, table.id);
    const names = columns.map((f) => quoteIdent(columnName(f.id)));
    return {
      fields, readOnlyFieldIds: decision.readOnlyFieldIds,
      problems: (input) => {
        const checked = check(input);
        return checked.ok ? null : checked.fields;
      },
      add: async (client, inputs) => {
        if (!inTransaction(client)) throw new Error('records are added in bulk inside a transaction');
        if (inputs.length > BULK_BATCH) throw new Error(`at most ${BULK_BATCH} records are added by one statement`);
        if (inputs.length === 0) return [];
        const rows = inputs.map((input, n) => {
          const checked = check(input);
          if (!checked.ok) throw new AppError('invalid', 'Some fields need attention', { ...checked.fields, record: String(n) });
          return checked.values;
        });
        // One array for each column, so the values bound do not grow with the number of records.
        const p = new Params();
        const user = p.add(ctx.userId);
        const arrays = columns.map((f) =>
          `${p.add(rows.map((values) => values[f.id] ?? (f.type === 'checkbox' ? false : null)))}::${ARRAY_TYPE[f.type as PlainFieldType | 'link']}`);
        const aliases = columns.map((_, i) => `c${i}`);
        const sql = columns.length === 0
          ? `insert into ${target} (created_by, updated_by) select ${user}::uuid, ${user}::uuid from generate_series(1, ${p.add(rows.length)}::int) returning id::text as id`
          : `insert into ${target} (created_by, updated_by, ${names.join(', ')})
             select ${user}::uuid, ${user}::uuid, ${aliases.map((a) => `u.${a}`).join(', ')}
               from unnest(${arrays.join(', ')}) with ordinality as u(${[...aliases, 'n'].join(', ')}) order by u.n
             returning id::text as id`;
        try {
          const { rows: made } = await client.query<{ id: string }>(sql, this.bound(p));
          // Identity values are given in the order the rows arrive, which the statement fixes; sorted, they are the inputs' order.
          return made.map((r) => r.id).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
        } catch (err) {
          const fieldId = isForeignKeyViolation(err) ? fieldIdFromConstraint((err as { constraint?: unknown }).constraint) : null;
          if (fieldId !== null && table.fields.some((f) => f.id === fieldId && f.type === 'link')) {
            throw new AppError('invalid', 'Some fields need attention', { [fieldId]: 'That record no longer exists' });
          }
          throw storeError(err, this.log);
        }
      },
    };
  }

  /**
   * For each text, the records of the table it names: those whose `by` field (the record's name when `by` is null)
   * equals it ignoring case and the white space around either, as text `is` compares. Answers, in the order of
   * `texts`, how many records match and the id of the first. Read under the `view` decision and its record filter, so a
   * record or a field the person may not see matches nothing. One statement whatever the number of texts. The plan's
   * whole select list is carried in the statement so that every value the plan bound has its place; nothing reads those
   * columns, and the planner leaves them out.
   */
  async matchText(ctx: AccessContext, table: TableDef, by: string | null, texts: readonly string[]): Promise<{ matches: number; id: string | null }[]> {
    const decision = await this.decide(ctx, table, 'view');
    if (texts.length === 0) return [];
    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const value = by === null ? null : plan.value(by);
    if (by !== null && (!value || value.cast !== 'text')) throw new AppError('invalid', BULK_MATCH_FIELD);
    const text = value ? value.sql : plan.label;
    const fold = (x: string) => foldText(`regexp_replace(${x}, '^${SPACE}+|${SPACE}+$', '', 'g')`);
    const where = decision.recordFilter ? ` where ${p.fragment(decision.recordFilter)}` : '';
    const sql = `select u.n::int as n, count(q._rid)::int as matches, min(q._rid)::text as id
        from unnest(${p.add([...texts])}::text[]) with ordinality as u(text, n)
        left join (select r.id as _rid, ${fold(`(${text})`)} as _k, ${plan.select}
                     from ${qualified(ctx.accountId, table.id)} as r${plan.from}${where}) as q
          on q._k = ${fold('u.text')}
       group by u.n order by u.n`;
    const { rows } = await this.guarded(() => this.pool.query<{ n: number; matches: number; id: string | null }>(sql, this.bound(p)));
    return rows.map((r) => ({ matches: r.matches, id: r.matches > 0 ? r.id : null }));
  }
```

- `deleteUnchanged(ctx: AccessContext, table: TableDef, id: string, version: number): Promise<'deleted' | 'changed' | 'gone' | 'linked'>`, after `delete`. Under the `delete` decision and its record filter: an id that is no record id is `gone`. One statement, `delete from <table> where id = $1::bigint and version = $2::integer` (and the record filter), in a transaction with `deleteRecordFiles` when the table has an attachment field, exactly as `delete` removes a record's files; the version condition is on the row deleted, so a record changed by a save that commits first is not deleted. A row deleted is `deleted`. A foreign-key violation naming a link constraint (`fieldIdFromConstraint`) is `linked`, and the record stays. Otherwise one more statement on the pool, `select 1 from <table> where id = $1::bigint` (and the record filter), tells `changed` (a row is there) from `gone`. Other database errors go through `storeError`.
- `bulkAdd` does everything `create` does to a record but read it back and take files. Whatever a later stage adds to `create` beyond its insert must be added to `BulkAdd.add` in the same change; "Decisions made while planning" lists the two known to be coming.
- `matchText` and `bulkAdd` themselves read on the store's pool (the decision, the related tables, the time zone). So a caller that holds a transaction calls both before it opens the transaction and only `BulkAdd.add` inside it, and no connection is waited for while another is held. Task 14 is built so.
- What an import costs in statements follows from this task: one `insert` for each 500 lines and at most one `matchText` for each link column for each 500 lines (only for texts not met before). "Estimates" at the end of the plan has the figures for 4,000 and 50,000 lines.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/store-bulk.test.ts
import type { PoolClient } from 'pg';
import { authorize, type Authorize } from '../src/access/authorize.js';
import { withTransaction } from '../src/db.js';
import { BULK_BATCH, BULK_MATCH_FIELD, BULK_NO_FILES, RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { storedFile, queuedIds, refused } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';
import { buildWorkshop } from './reporting.js';

const makeHarness = trackHarnesses();

/** Loads with a checkbox and a choice as well, so a bulk add writes every kind of column. */
async function setup(wrap: (base: Authorize) => Authorize = (a) => a) {
  const s = await buildHauling(makeHarness);
  const paid = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Paid', type: 'checkbox' })).id;
  const grade = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Grade', type: 'choice', options: ['No. 1', 'No. 2'] })).id;
  const photo = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Ticket photo', type: 'attachment' })).id;
  await s.reload();
  const store = new RecordStore(s.h.pool, wrap(authorize));
  const load = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    [s.f.ticket]: `T-${n}`, [s.f.date]: '2025-10-03', [s.f.unit]: n % 2 ? s.r.north.id : s.r.south.id, [s.f.truck]: s.r.truck1.id,
    [s.f.gross]: `${80000 + n}.5`, [s.f.tare]: '30000', [paid]: n % 3 === 0, [grade]: 'No. 2', ...over });
  const count = async () => (await s.h.pool.query<{ n: number }>(`select count(*)::int as n from ${qualified(s.ctx.accountId, s.loads.id)}`)).rows[0]!.n;
  return { s, store, paid, grade, photo, load, count };
}
/** The statements sent on a client while `run` runs. */
async function statements(client: PoolClient, run: () => Promise<unknown>): Promise<string[]> {
  const sent: string[] = [];
  const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(client, 'query').mockImplementation(((...a: unknown[]) => {
    sent.push(String(a[0]));
    return query(...a);
  }) as never);
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return sent;
}

test('1,200 records are added by three statements, in the order given, with every kind of value as create would store it', async () => {
  const { s, store, paid, load, count } = await setup();
  const inputs = Array.from({ length: 1200 }, (_, i) => load(i + 1, i === 6 ? { [s.f.ticket]: 'O\'Brien, "the {wet}" one\\', [s.f.notes]: 'NULL' } : {}));
  const ids: string[] = [];
  const sent = await withTransaction(s.h.pool, async (client) => {
    const bulk = await store.bulkAdd(s.ctx, s.loads);
    return statements(client, async () => {
      for (let at = 0; at < inputs.length; at += BULK_BATCH) ids.push(...await bulk.add(client, inputs.slice(at, at + BULK_BATCH)));
    });
  });
  expect(sent).toHaveLength(3);
  expect(sent.every((sql) => /^insert into /.test(sql.trim()) && (sql.match(/\$\d+/g) ?? []).length <= 2 + s.loads.fields.length)).toBe(true);
  expect([ids.length, new Set(ids).size, await count()]).toEqual([1200, 1200, 1200]);
  // The nth id is the nth input: read back through the store, each record holds what its input said.
  const back = await store.getMany(s.ctx, s.loads, [ids[0]!, ids[6]!, ids[499]!, ids[500]!, ids[1199]!]);
  expect(back.map((r) => [r.id, r.values[s.f.ticket], r.values[s.f.gross], r.values[paid], r.values[s.f.net]])).toEqual([
    [ids[0], 'T-1', 80001.5, false, 50001.5], [ids[6], 'O\'Brien, "the {wet}" one\\', 80007.5, false, 50007.5],
    [ids[499], 'T-500', 80500.5, false, 50500.5], [ids[500], 'T-501', 80501.5, true, 50501.5], [ids[1199], 'T-1200', 81200.5, true, 51200.5]]);
  expect(back[1]!.values[s.f.notes]).toBe('NULL');
  expect(back.every((r) => r.version === 1 && (r.values[s.f.unit] as { label: string }).label.length > 0)).toBe(true);
  const made = await s.h.pool.query(`select distinct created_by::text as a, updated_by::text as b from ${qualified(s.ctx.accountId, s.loads.id)}`);
  expect(made.rows).toEqual([{ a: s.ctx.userId, b: s.ctx.userId }]);
});

test('problems is create\'s own check, word for word; a record left out of nothing but a tick is taken', async () => {
  const { s, store, paid, grade, photo, load } = await setup();
  const bulk = await store.bulkAdd(s.ctx, s.loads);
  const bad: Record<string, unknown>[] = [
    load(1, { [s.f.unit]: undefined }), load(2, { [s.f.gross]: 'heavy' }), load(3, { [s.f.date]: '2025-02-30' }), load(4, { [grade]: 'No. 9' }),
    load(5, { [s.f.net]: '5' }), load(6, { nope: 'x' }), load(7, { [paid]: 'yes' }), load(8, { [s.f.truck]: 'Truck 1' }), load(9, { [s.f.notes]: 'x'.repeat(10_001) }),
  ];
  for (const input of bad) {
    const said = bulk.problems(input);
    expect(said).not.toBeNull();
    await refused(store.create(s.ctx, s.loads, input), said!);
  }
  expect(bulk.problems(load(10))).toBeNull();
  expect(bulk.problems({ [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id })).toBeNull();
  // A file is never taken in bulk.
  expect(bulk.problems(load(11, { [photo]: [] }))).toEqual({ [photo]: BULK_NO_FILES });
  expect(bulk.fields.map((f) => f.id)).toEqual(s.loads.fields.map((f) => f.id));
});

test('a batch with one refused record adds none of the batch and says which; the rest of the transaction is the caller\'s to keep or undo', async () => {
  const { s, store, load, count } = await setup();
  await expect(withTransaction(s.h.pool, async (client) => {
    const bulk = await store.bulkAdd(s.ctx, s.loads);
    await bulk.add(client, [load(1), load(2)]);
    await bulk.add(client, [load(3), load(4, { [s.f.gross]: 'heavy' }), load(5)]);
  })).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [s.f.gross]: 'Enter a number', record: '1' } });
  expect(await count()).toBe(0);
  // A record the batch links to that was deleted meanwhile is the link's own message, and nothing is added.
  const gone = await store.create(s.ctx, s.trucks, { [s.f.truckName]: 'Truck 9' });
  await store.delete(s.ctx, s.trucks, gone.id);
  await expect(withTransaction(s.h.pool, async (client) => (await store.bulkAdd(s.ctx, s.loads)).add(client, [load(1), load(2, { [s.f.truck]: gone.id })])))
    .rejects.toMatchObject({ code: 'invalid', fields: { [s.f.truck]: 'That record no longer exists' } });
  expect(await count()).toBe(0);
});

test('add is refused outside a transaction and past 500 records; it needs the add decision, and hidden and read-only fields are the decision\'s', async () => {
  const { s, store, load } = await setup();
  const bulk = await store.bulkAdd(s.ctx, s.loads);
  const client = await s.h.pool.connect();
  try {
    await expect(bulk.add(client, [load(1)])).rejects.toThrow('records are added in bulk inside a transaction');
  } finally {
    client.release();
  }
  await expect(withTransaction(s.h.pool, (c) => bulk.add(c, Array.from({ length: 501 }, (_, i) => load(i)))))
    .rejects.toThrow('at most 500 records are added by one statement');
  expect(await withTransaction(s.h.pool, (c) => bulk.add(c, []))).toEqual([]);

  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  await expect(noAdd.bulkAdd(s.ctx, s.loads)).rejects.toMatchObject({ code: 'forbidden', message: "You don't have access to this table" });
  const limited = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({
    ...(await authorize(ctx, action, tableId)), hiddenFieldIds: new Set([s.f.notes]), readOnlyFieldIds: new Set([s.f.ticket]) }));
  const narrow = await limited.bulkAdd(s.ctx, s.loads);
  expect(narrow.fields.some((f) => f.id === s.f.notes)).toBe(false);
  expect(narrow.problems(load(1))).toEqual({ [s.f.ticket]: "You can't change this field" });
  expect(narrow.problems(load(1, { [s.f.ticket]: undefined, [s.f.notes]: 'x' }))).toEqual({ [s.f.notes]: 'Unknown field' });
});

test('matchText finds a record by its name or a text field, ignoring capitals and the space around; none and more than one are counted, and what a person may not see matches nothing', async () => {
  const w = await buildWorkshop(makeHarness);
  await w.store.create(w.ctx, w.equipment, { [w.f.name]: 'kubota m7', [w.f.make]: 'Kubota' });
  const found = await w.store.matchText(w.ctx, w.equipment, null, ['JD 8245R', ' jd 8245r ', 'JD 8245', 'Kubota M7', '', 'Case 340']);
  expect(found).toEqual([
    { matches: 1, id: w.m.jd.id }, { matches: 1, id: w.m.jd.id }, { matches: 0, id: null }, { matches: 2, id: w.m.kubota.id }, { matches: 0, id: null },
    { matches: 1, id: w.m.case.id }]);
  expect(await w.store.matchText(w.ctx, w.equipment, w.f.make, ['deere', 'KUBOTA', 'Fendt'])).toEqual([
    { matches: 1, id: w.m.jd.id }, { matches: 2, id: w.m.kubota.id }, { matches: 0, id: null }]);
  expect(await w.store.matchText(w.ctx, w.equipment, null, [])).toEqual([]);
  // 1,000 texts are one statement, and a text Postgres would read as a pattern is only text.
  const many = await w.store.matchText(w.ctx, w.equipment, null, [...Array.from({ length: 999 }, (_, i) => `Machine ${i}`), 'JD%']);
  expect([many.length, many.every((m) => m.matches === 0)]).toEqual([1000, true]);
  await expect(w.store.matchText(w.ctx, w.workOrders, w.f.cost, ['5'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
  await expect(w.store.matchText(w.ctx, w.equipment, w.f.title, ['x'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
  // A table with a formula, a lookup and a link: every value its plan binds has a place in the statement (`buildWorkshop` checks each statement sent).
  const leak = await w.order({ title: 'Hydraulic leak', machine: w.m.jd.id, cost: '5' });
  expect(await w.store.matchText(w.ctx, w.workOrders, w.f.title, ['hydraulic LEAK'])).toEqual([{ matches: 1, id: leak.id }]);
  expect(await w.store.matchText(w.ctx, w.workOrders, w.f.machineMake, ['deere'])).toEqual([{ matches: 1, id: leak.id }]);

  // A record rule hides records from the match; a hidden name field leaves records named `Record <id>`.
  const col = quoteIdent(columnName(w.f.make));
  const ruled = new RecordStore(w.h.pool, async (ctx, action, tableId) => ({
    ...(await authorize(ctx, action, tableId)), recordFilter: tableId === w.equipment.id ? { sql: `r.${col} = ?`, params: ['Deere'] } : null }));
  expect(await ruled.matchText(w.ctx, w.equipment, null, ['JD 8245R', 'Case 340'])).toEqual([{ matches: 1, id: w.m.jd.id }, { matches: 0, id: null }]);
  const hidden = new RecordStore(w.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), hiddenFieldIds: new Set([w.f.name, w.f.make]) }));
  expect(await hidden.matchText(w.ctx, w.equipment, null, ['JD 8245R', `Record ${w.m.jd.id}`])).toEqual([{ matches: 0, id: null }, { matches: 1, id: w.m.jd.id }]);
  await expect(hidden.matchText(w.ctx, w.equipment, w.f.make, ['Deere'])).rejects.toMatchObject({ code: 'invalid', message: BULK_MATCH_FIELD });
});

test('deleteUnchanged deletes a record at the version given and tells apart one that was changed, one that is gone and one other records link to', async () => {
  const w = await buildWorkshop(makeHarness);
  const order = await w.order({ title: 'Hydraulic leak', machine: w.m.jd.id });
  const spare = await w.order({ title: 'Grease' });
  expect(await w.store.deleteUnchanged(w.ctx, w.equipment, w.m.jd.id, 1)).toBe('linked');
  expect((await w.store.get(w.ctx, w.equipment, w.m.jd.id)).id).toBe(w.m.jd.id);
  await w.store.update(w.ctx, w.workOrders, order.id, 1, { [w.f.cost]: '5' });
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, order.id, 1)).toBe('changed');
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, order.id, 2)).toBe('deleted');
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, order.id, 2)).toBe('gone');
  expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, spare.id, 1)).toBe('deleted');
  for (const id of ['x', '0', '-1', '99999999999999999999']) expect(await w.store.deleteUnchanged(w.ctx, w.workOrders, id, 1)).toBe('gone');
  expect(await w.store.deleteUnchanged(w.ctx, w.equipment, w.m.jd.id, 1)).toBe('deleted');
  const noDelete = new RecordStore(w.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'delete' }));
  await expect(noDelete.deleteUnchanged(w.ctx, w.equipment, w.m.kubota.id, 1)).rejects.toMatchObject({ code: 'forbidden' });
});

test('deleteUnchanged takes the record\'s files with it, as delete does', async () => {
  const { s, store, photo } = await setup();
  const made = await store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id });
  const file = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photo, uploadedBy: s.ctx.userId, recordId: made.id });
  expect(await store.deleteUnchanged(s.ctx, s.loads, made.id, 1)).toBe('deleted');
  expect(await queuedIds(s.h)).toEqual([file]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- store-bulk`
Expected: FAIL to compile: `BULK_BATCH`, `bulkAdd`, `matchText` and `deleteUnchanged` do not exist.

- [ ] **Step 3: Write the constants, `BulkAdd`, `bulkAdd`, `matchText` and `deleteUnchanged`**

The imports `store.ts` gains: `PlainFieldType` (type, from `@shortline/shared`), `inTransaction` (from `../db.js`), `SPACE` (from `./filterSql.js`), `hasColumn` (from `../schema/fieldTypes.js`).

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `server/test/formula-safety.test.ts` and `store.test.ts` are unchanged: no existing statement changes.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the record store adds records in batches inside a transaction, finds records by their text, and deletes one only while it is unchanged"
```

---

### Task 3: Templates: the model, the three definitions, applying one, the routes

**Lane:** S.

**Files:**
- Create: `server/migrations/012_example_records.sql`, `server/src/templates/model.ts`, `equipment.ts`, `farmUnits.ts`, `loadSheets.ts`, `index.ts`, `apply.ts` (all in `server/src/templates/`), `server/test/templates.test.ts`
- Modify: `server/src/apps/routes.ts` (`GET /api/templates`; `POST /api/apps` takes `template`; a `RecordStore` of its own, made as the other route files make theirs), `server/src/schema/service.ts` (the lock-order comment gains: `then core.example_records rows, last of all: a table or app delete reaches them through the foreign key, applying a template inserts them as its last step, and removing examples deletes them holding no other design row.`)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'example_records'` between `'email_tokens'` and `'fields'`, because the migration adds that table
- Test: `server/test/templates.test.ts`

**Interfaces:**
- Consumes: `Db`, joined transactions and the widened services (Task 1); `RecordStore.bulkAdd` (Task 2); `TemplateSummary`, `TemplateId`, `TEMPLATE_MESSAGES` (Task 0); `todayIn` (`shared/src/forms.ts`), `addDays` (`shared/src/dates.ts`), `accountTimeZone`; `plainly` and `PlainWords`; `validateName`. Who may make an app is the rule the route has today, kept as it is: `if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can create apps');`.
- Produces:

```sql
-- server/migrations/012_example_records.sql
-- The records a template put in an app as examples: Remove the example records deletes exactly these, while unchanged.
-- A row whose record was deleted by hand names nothing and is passed over; record ids are never given out twice.
create table core.example_records (
  table_id uuid not null references core.tables on delete cascade,
  record_id bigint not null,
  primary key (table_id, record_id));
```

```ts
// server/src/templates/model.ts
// What a template is: data. Tables, fields, forms, reports and example records, each named in words; `applyTemplate`
// turns the names into ids as it makes each thing through the service a person's own request would call.
import type { DateBucket, DateValue, FilterOp, ReportChart, RollupFn, SortDir, TotalFn } from '@shortline/shared';
import type { TemplateId } from '@shortline/shared/templates';

/**
 * An example's value: text, a number as decimal text, yes or no; a day, worked out from today; or the example of that
 * key in the linked table. A person field is left empty: a template knows no person.
 * A day is one of: so many days from today (`days`); day `day` (1 to 28, so every month has it) of the month so many
 * months from this one (`months`, 0 this month, -1 last month); or the last day on or before today that falls on
 * `MM-DD` (`yearly`, never 02-29), so a harvest is dated in its own season and within the last year.
 */
export type TemplateDay = { days: number } | { months: number; day: number } | { yearly: string };
export type TemplateValue = string | boolean | TemplateDay | { ref: string };
export type TemplateField = { name: string; required?: boolean } & (
  | { type: 'text' | 'number' | 'date' | 'checkbox' | 'attachment' | 'user' }
  | { type: 'choice'; options: string[] }
  | { type: 'link'; to: string }                                                   // a table's key
  | { type: 'lookup'; link: string; field: string }                               // a link field of this table; a field of the table it points at
  | { type: 'rollup'; from: string; link: string; fn: RollupFn; field?: string }  // a table's key, its link field that points here, the field totalled
  | { type: 'formula'; formula: string });
export interface TemplateExample { key?: string; values: Record<string, TemplateValue> }   // values by field name
/** `nameField` only when records are named by a field other than the table's first plain one. */
export interface TemplateTable { key: string; name: string; nameField?: string; fields: TemplateField[]; examples: TemplateExample[] }
/** A form entry. A link field takes no default: a template names no record. */
export interface TemplateFormField { field: string; hidden?: boolean; required?: boolean; keep?: boolean; default?: string | boolean }
export interface TemplateForm { table: string; name: string; fields: TemplateFormField[] }
/** A condition on a field that is not a link: a template names no record. On a person field, only one that names nobody (`isMe`, `empty`). */
export interface TemplateCondition { field: string; op: FilterOp; value: string | string[] | DateValue | null }
export interface TemplateGroup { field: string; bucket?: DateBucket; dir?: SortDir }
export type TemplateReport = { table: string; name: string; home?: boolean; match?: 'all' | 'any'; conditions?: TemplateCondition[] } & (
  | { kind: 'list'; columns: string[]; sort?: { field: string; dir: SortDir }[]; groupBy?: TemplateGroup; totals?: { field: string; fn: TotalFn }[] }
  | { kind: 'summary'; groups: TemplateGroup[]; values?: { field: string; fn: TotalFn }[]; chart?: ReportChart });
export interface TemplateDef {
  id: TemplateId; name: string; about: string; appName: string;
  tables: TemplateTable[]; forms: TemplateForm[]; reports: TemplateReport[];
}
```

The three definitions. Names are the ones the product's own tests already build by hand where they exist (`Equipment`, `Work Orders`, `Farm Units`, `Trucks`, `Loads`; `Name`, `Serial number`, `Last service`, `Service due`, `Overdue`, `Work orders`, `Total cost`, `Title`, `Equipment`, `Status` with `Open`, `Waiting`, `Done`, `Due`, `Cost`, `Ticket`, `Date`, `Farm unit`, `Truck`, `Notes`, `Ticket photo`; weights carry their unit in the field's name: `Gross (lb)`, `Tare (lb)`, `Net (lb)`, `Net hauled (lb)`; the form `Load entry`; the reports `Loads this month by farm unit`, `Loads by month`, `Loads this month`, `Overdue work orders`, `Open work orders by status`, and `JD 8245R`, `Kubota M7`, `North 40`, `South 80`, `Truck 1`, `Truck 2`).

```ts
// server/src/templates/equipment.ts
import type { TemplateDef } from './model.js';

export const equipment: TemplateDef = {
  id: 'equipment',
  name: 'Equipment and work orders',
  about: 'Keep a list of your machines and the work done on each, and see what is due, what is overdue and what each machine has cost.',
  appName: 'Shop',
  tables: [
    { key: 'equipment', name: 'Equipment',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Make', type: 'text' },
        { name: 'Serial number', type: 'text' },
        { name: 'Year', type: 'number' },
        { name: 'Status', type: 'choice', options: ['Active', 'Sold'] },
        { name: 'Last service', type: 'date' },
        { name: 'Service due', type: 'formula', formula: '[Last service] + 180' },
        { name: 'Overdue', type: 'formula', formula: '[Service due] < today()' },
        { name: 'Work orders', type: 'rollup', from: 'orders', link: 'Equipment', fn: 'count' },
        { name: 'Total cost', type: 'rollup', from: 'orders', link: 'Equipment', fn: 'sum', field: 'Cost' },
      ],
      examples: [
        { key: 'jd', values: { Name: 'JD 8245R', Make: 'John Deere', 'Serial number': '1RW8245RCJD012345', Year: '2019', Status: 'Active', 'Last service': { days: -200 } } },
        { key: 'kubota', values: { Name: 'Kubota M7', Make: 'Kubota', 'Serial number': 'KBUM7172TL3001187', Year: '2021', Status: 'Active', 'Last service': { days: -45 } } },
        { key: 'swather', values: { Name: 'MacDon M155 swather', Make: 'MacDon', 'Serial number': '231877-14', Year: '2014', Status: 'Active', 'Last service': { days: -120 } } },
      ] },
    { key: 'orders', name: 'Work Orders',
      fields: [
        { name: 'Title', type: 'text', required: true },
        { name: 'Equipment', type: 'link', to: 'equipment' },
        { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] },
        { name: 'Assigned to', type: 'user' },
        { name: 'Due', type: 'date' },
        { name: 'Cost', type: 'number' },
        { name: 'Notes', type: 'text' },
        { name: 'Serial number', type: 'lookup', link: 'Equipment', field: 'Serial number' },
      ],
      examples: [
        { values: { Title: 'Hydraulic leak at the rear remote', Equipment: { ref: 'jd' }, Status: 'Open', Due: { days: -3 }, Cost: '1250.50' } },
        { values: { Title: 'Replace fuel filters', Equipment: { ref: 'jd' }, Status: 'Waiting', Due: { days: 5 }, Cost: '86.40', Notes: 'Filters on order' } },
        { values: { Title: 'Seat cushion', Equipment: { ref: 'kubota' }, Status: 'Open', Due: { days: -1 }, Cost: '142' } },
        { values: { Title: 'Front tires', Equipment: { ref: 'kubota' }, Status: 'Done', Due: { days: 0 }, Cost: '2480' } },
        { values: { Title: 'Sickle sections and guards', Equipment: { ref: 'swather' }, Status: 'Open', Due: { days: 14 }, Cost: '318.75' } },
      ] },
  ],
  forms: [
    { table: 'orders', name: 'New work order', fields: [
      { field: 'Equipment', keep: true }, { field: 'Title' }, { field: 'Due' }, { field: 'Cost' }, { field: 'Notes' },
      { field: 'Status', hidden: true, default: 'Open' }, { field: 'Serial number' },
    ] },
  ],
  reports: [
    { table: 'orders', name: 'Open work orders by machine', home: true, kind: 'list',
      conditions: [{ field: 'Status', op: 'isNot', value: 'Done' }],
      columns: ['Title', 'Status', 'Due', 'Cost'], sort: [{ field: 'Due', dir: 'asc' }], groupBy: { field: 'Equipment' }, totals: [{ field: 'Cost', fn: 'sum' }] },
    { table: 'orders', name: 'Overdue work orders', home: true, kind: 'list',
      conditions: [{ field: 'Status', op: 'isNot', value: 'Done' }, { field: 'Due', op: 'onOrBefore', value: { period: 'today' } }],
      columns: ['Title', 'Due', 'Cost'], sort: [{ field: 'Due', dir: 'asc' }], groupBy: { field: 'Equipment' }, totals: [{ field: 'Cost', fn: 'sum' }] },
    { table: 'orders', name: 'Cost by machine this year', home: true, kind: 'summary',
      conditions: [{ field: 'Due', op: 'is', value: { period: 'thisYear' } }],
      groups: [{ field: 'Equipment' }], values: [{ field: 'Cost', fn: 'sum' }], chart: { type: 'bar', value: 1 } },
    { table: 'orders', name: 'Open work orders by status', home: true, kind: 'summary',
      conditions: [{ field: 'Status', op: 'isNot', value: 'Done' }],
      groups: [{ field: 'Status' }], chart: { type: 'pie', value: 0 } },
    { table: 'orders', name: 'My open work orders', kind: 'list',
      conditions: [{ field: 'Assigned to', op: 'isMe', value: null }, { field: 'Status', op: 'isNot', value: 'Done' }],
      columns: ['Title', 'Equipment', 'Status', 'Due'], sort: [{ field: 'Due', dir: 'asc' }] },
  ],
};
```

```ts
// server/src/templates/farmUnits.ts
import type { TemplateDef } from './model.js';

export const farmUnits: TemplateDef = {
  id: 'farm-units',
  name: 'Farm units and yield',
  about: 'Keep your farm units, what each one grew and what came off it, with the yield per acre of each unit and how much of each crop you hold.',
  appName: 'Farm',
  tables: [
    { key: 'units', name: 'Farm Units',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Acres', type: 'number' },
        { name: 'Irrigation', type: 'choice', options: ['Center pivot', 'Wheel line', 'Drip', 'Rill', 'Dryland'] },
        { name: 'Tons harvested', type: 'rollup', from: 'harvest', link: 'Farm unit', fn: 'sum', field: 'Tons' },
        { name: 'Yield per acre', type: 'formula', formula: 'round([Tons harvested] / [Acres], 2)' },
      ],
      examples: [
        { key: 'north', values: { Name: 'North 40', Acres: '40', Irrigation: 'Wheel line' } },
        { key: 'south', values: { Name: 'South 80', Acres: '80', Irrigation: 'Center pivot' } },
        { key: 'circle', values: { Name: 'Circle 12', Acres: '125', Irrigation: 'Center pivot' } },
      ] },
    { key: 'crops', name: 'Crops',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Tons harvested', type: 'rollup', from: 'harvest', link: 'Crop', fn: 'sum', field: 'Tons' },
        { name: 'Tons sold', type: 'number' },
        { name: 'Tons on hand', type: 'formula', formula: '[Tons harvested] - if(isblank([Tons sold]), 0, [Tons sold])' },
      ],
      examples: [
        { key: 'potatoes', values: { Name: 'Potatoes', 'Tons sold': '1800' } },
        { key: 'corn', values: { Name: 'Sweet corn', 'Tons sold': '310.5' } },
        { key: 'wheat', values: { Name: 'Wheat' } },
      ] },
    { key: 'harvest', name: 'Harvest',
      fields: [
        { name: 'Date', type: 'date', required: true },
        { name: 'Farm unit', type: 'link', to: 'units', required: true },
        { name: 'Crop', type: 'link', to: 'crops', required: true },
        { name: 'Tons', type: 'number', required: true },
        { name: 'Notes', type: 'text' },
      ],
      examples: [
        { values: { Date: { yearly: '10-02' }, 'Farm unit': { ref: 'circle' }, Crop: { ref: 'potatoes' }, Tons: '2187.5', Notes: 'Russet Burbank, to storage' } },
        { values: { Date: { yearly: '10-04' }, 'Farm unit': { ref: 'circle' }, Crop: { ref: 'potatoes' }, Tons: '1840.25' } },
        { values: { Date: { yearly: '08-20' }, 'Farm unit': { ref: 'south' }, Crop: { ref: 'corn' }, Tons: '742' } },
        { values: { Date: { yearly: '07-28' }, 'Farm unit': { ref: 'north' }, Crop: { ref: 'wheat' }, Tons: '136.4' } },
        { values: { Date: { yearly: '09-12' }, 'Farm unit': { ref: 'south' }, Crop: { ref: 'corn' }, Tons: '96.8', Notes: 'Fresh market, to the packer' } },
      ] },
  ],
  forms: [
    { table: 'harvest', name: 'Harvest entry', fields: [
      { field: 'Farm unit', keep: true }, { field: 'Crop', keep: true }, { field: 'Tons' }, { field: 'Notes' },
      { field: 'Date', hidden: true, default: 'today' },
    ] },
  ],
  reports: [
    { table: 'units', name: 'Yield by farm unit', home: true, kind: 'summary',
      groups: [{ field: 'Name' }], values: [{ field: 'Yield per acre', fn: 'avg' }, { field: 'Tons harvested', fn: 'sum' }], chart: { type: 'bar', value: 1 } },
    { table: 'crops', name: 'Inventory by crop', home: true, kind: 'list',
      columns: ['Name', 'Tons harvested', 'Tons sold', 'Tons on hand'], sort: [{ field: 'Name', dir: 'asc' }], totals: [{ field: 'Tons on hand', fn: 'sum' }] },
    // The last 366 days hold the most recent season of every crop on any day of the year, where "this year" is empty all spring.
    { table: 'harvest', name: 'Harvest by crop, last 12 months', home: true, kind: 'summary',
      conditions: [{ field: 'Date', op: 'is', value: { period: 'lastDays', days: 366 } }],
      groups: [{ field: 'Crop' }], values: [{ field: 'Tons', fn: 'sum' }], chart: { type: 'pie', value: 1 } },
    { table: 'harvest', name: 'Harvest by farm unit', home: true, kind: 'list',
      columns: ['Date', 'Crop', 'Tons', 'Notes'], sort: [{ field: 'Date', dir: 'desc' }], groupBy: { field: 'Farm unit' }, totals: [{ field: 'Tons', fn: 'sum' }] },
  ],
};
```

```ts
// server/src/templates/loadSheets.ts
import type { TemplateDef } from './model.js';

export const loadSheets: TemplateDef = {
  id: 'load-sheets',
  name: 'Load sheets',
  about: 'Enter each load from the truck or the scale house on a phone, with its ticket photo, and see what came off each farm unit.',
  appName: 'Loads',
  tables: [
    { key: 'units', name: 'Farm Units',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Acres', type: 'number' },
        { name: 'Loads', type: 'rollup', from: 'loads', link: 'Farm unit', fn: 'count' },
        { name: 'Net hauled (lb)', type: 'rollup', from: 'loads', link: 'Farm unit', fn: 'sum', field: 'Net (lb)' },
      ],
      examples: [
        { key: 'north', values: { Name: 'North 40', Acres: '40' } },
        { key: 'south', values: { Name: 'South 80', Acres: '80' } },
      ] },
    { key: 'crops', name: 'Crops',
      fields: [{ name: 'Name', type: 'text', required: true }],
      examples: [{ key: 'potatoes', values: { Name: 'Potatoes' } }, { key: 'corn', values: { Name: 'Sweet corn' } }] },
    { key: 'trucks', name: 'Trucks',
      fields: [{ name: 'Name', type: 'text', required: true }, { name: 'Plate', type: 'text' }],
      examples: [{ key: 't1', values: { Name: 'Truck 1', Plate: 'C12345F' } }, { key: 't2', values: { Name: 'Truck 2', Plate: 'C67890F' } }] },
    { key: 'loads', name: 'Loads',
      fields: [
        { name: 'Ticket', type: 'text' },
        { name: 'Date', type: 'date' },
        { name: 'Farm unit', type: 'link', to: 'units', required: true },
        { name: 'Crop', type: 'link', to: 'crops' },
        { name: 'Truck', type: 'link', to: 'trucks', required: true },
        { name: 'Gross (lb)', type: 'number' },
        { name: 'Tare (lb)', type: 'number' },
        { name: 'Net (lb)', type: 'formula', formula: '[Gross (lb)] - [Tare (lb)]' },
        { name: 'Notes', type: 'text' },
        { name: 'Ticket photo', type: 'attachment' },
      ],
      examples: [
        { values: { Ticket: 'T-1001', Date: { days: 0 }, 'Farm unit': { ref: 'north' }, Crop: { ref: 'potatoes' }, Truck: { ref: 't1' }, 'Gross (lb)': '80140', 'Tare (lb)': '30020' } },
        { values: { Ticket: 'T-1002', Date: { days: 0 }, 'Farm unit': { ref: 'north' }, Crop: { ref: 'potatoes' }, Truck: { ref: 't2' }, 'Gross (lb)': '79260', 'Tare (lb)': '29880' } },
        { values: { Ticket: 'T-1003', Date: { days: 0 }, 'Farm unit': { ref: 'south' }, Crop: { ref: 'corn' }, Truck: { ref: 't1' }, 'Gross (lb)': '61400', 'Tare (lb)': '30020' } },
        { values: { Ticket: 'T-0988', Date: { months: -1, day: 20 }, 'Farm unit': { ref: 'south' }, Crop: { ref: 'corn' }, Truck: { ref: 't2' }, 'Gross (lb)': '58720', 'Tare (lb)': '29880', Notes: 'Wet, docked at the plant' } },
      ] },
  ],
  forms: [
    { table: 'loads', name: 'Load entry', fields: [
      { field: 'Farm unit', keep: true }, { field: 'Crop', keep: true }, { field: 'Truck', keep: true }, { field: 'Ticket' },
      { field: 'Gross (lb)', required: true }, { field: 'Tare (lb)' }, { field: 'Net (lb)' }, { field: 'Ticket photo' },
      { field: 'Date', hidden: true, default: 'today' },
    ] },
  ],
  reports: [
    { table: 'loads', name: 'Loads this month by farm unit', home: true, kind: 'summary',
      conditions: [{ field: 'Date', op: 'is', value: { period: 'thisMonth' } }],
      groups: [{ field: 'Farm unit' }], values: [{ field: 'Net (lb)', fn: 'sum' }, { field: 'Net (lb)', fn: 'avg' }], chart: { type: 'bar', value: 1 } },
    { table: 'loads', name: 'Loads by month', home: true, kind: 'summary',
      groups: [{ field: 'Date', bucket: 'month' }], values: [{ field: 'Net (lb)', fn: 'sum' }], chart: { type: 'line', value: 1 } },
    { table: 'loads', name: 'Loads by crop', home: true, kind: 'summary',
      groups: [{ field: 'Crop' }], values: [{ field: 'Net (lb)', fn: 'sum' }], chart: { type: 'pie', value: 1 } },
    { table: 'loads', name: 'Loads this month', home: true, kind: 'list',
      conditions: [{ field: 'Date', op: 'is', value: { period: 'thisMonth' } }],
      columns: ['Ticket', 'Date', 'Farm unit', 'Crop', 'Truck', 'Gross (lb)', 'Tare (lb)', 'Net (lb)', 'Ticket photo'],
      sort: [{ field: 'Date', dir: 'desc' }, { field: 'Ticket', dir: 'asc' }], totals: [{ field: 'Net (lb)', fn: 'sum' }] },
  ],
};
```

```ts
// server/src/templates/index.ts
/** The templates, in the order the new-app page offers them. */
export const TEMPLATES: readonly TemplateDef[] = [equipment, farmUnits, loadSheets];
export const templateOf = (id: unknown): TemplateDef | null => TEMPLATES.find((t) => t.id === id) ?? null;

// server/src/templates/apply.ts
export function summaryOf(t: TemplateDef): TemplateSummary;
export interface Applied { app: AppDef; tables: Map<string, TableDef>; examples: number }   // tables by their template key
/**
 * Makes an app named `name` from the template, all of it or none. `after`, when given, runs last inside the same
 * transaction, with what was made; what it throws undoes everything.
 */
export async function applyTemplate(
  pool: Pool, store: RecordStore, who: { userId: string; accountId: string }, template: TemplateDef, name: string,
  opts?: { now?: () => Date; after?: (client: PoolClient, ctx: AccessContext, made: Applied) => Promise<void> },
): Promise<Applied>;
```

- `summaryOf` gives the template's `id`, `name`, `about`, `appName` and four `makes` lines: `Tables: <names>`; `Form: <name>` (`Forms:` for more than one); `Reports: <names>`; `<n> example records you can remove in one step`, the names in the definition's order joined by `, `.
- `applyTemplate` reads the account's time zone and works out today (`todayIn(timeZone, now())`) before its transaction, then runs everything else in one `designTransaction(pool, async (client) => …)`, every call given `client`, in this order, which is the order a person would work in:
  1. `createApp(client, who.accountId, name)`; the context every later call is given is `{ userId: who.userId, accountId: who.accountId, appId: app.id, role: 'owner' }`: the app was made by the account's owner in this very transaction, and no other connection can resolve a context for an app it cannot see yet.
  2. `createTable(client, ctx, table.name)` for each table, in the definition's order.
  3. Every field through `addField(client, ctx, tableId, input)`. A table's fields are added in the order written, so each field's position is its place in the definition. A field waits until what it reads exists: a lookup its link field and the field it shows, a rollup the other table's link and the field it totals, a formula each field of its own table its text names in square brackets. The tables are gone over in order, each adding fields until it reaches one that must wait, again and again until every field is made; a pass that makes none is a template whose fields need each other in a circle, and throws. The input is `{ name, type, required? }` with `options` for a choice and `config` for the four kinds that have one: `{ targetTableId }`, `{ linkFieldId, targetFieldId }`, `{ childTableId, linkFieldId, fn, targetFieldId? }`, `{ expression }`.
  4. `updateTable(client, ctx, tableId, { labelFieldId })` for each table with a `nameField`.
  5. `createForm(client, store, ctx, tableId, { name, fields })` for each form, each entry `{ fieldId, hidden, required, default, keep }` with what the definition leaves out false or null.
  6. `createReport(client, store, ctx, tableId, input)` for each report: its conditions with `match` (`all` unless given), groups with `bucket` null and `dir` `asc` unless given, and a summary's `chart` only when the definition has one. The ids of the reports marked `home`, in order, then go to `saveHome(client, ctx, { reportIds, version: 1 })`.
  7. The example records, table by table in the definition's order (a table's examples link only to tables before it): the table is read on the client (`getTable(client, tableId)`), each example's values become an input by field id (a day by `exampleDay`: `{ days }` is `addDays(today, days)`, `{ months, day }` day 1 to 28 of the month that many months from this one, `{ yearly: 'MM-DD' }` the last such day on or before today; `{ ref }` the id of the example of that key in the link's table), and `(await store.bulkAdd(ctx, table)).add(client, inputs)` adds them; their ids, in order, are kept under their keys and marked: `insert into core.example_records (table_id, record_id) select $1, u.id from unnest($2::bigint[]) as u(id)`.
  8. `opts.after`, when given.
- Every home tile of every template is full and true on any day of the year, the first and last of a month and of a year included (the test `on the first and last day of a year and of a month…` runs 1 January, 31 January, 1 March and 31 December): examples under a report of this month or this year are dated today; Load sheets' older load is on the 20th of last month (`{ months: -1, day: 20 }`), so `Loads by month` always shows last month and this month and never runs across an empty month; a harvest is dated in its own season (`{ yearly }`), never in the future, and its report is `Harvest by crop, last 12 months` (`lastDays` 366), since a report of this year's harvest is empty all spring; a work order done today (`Front tires`) is this year's cost on every day. Nothing a template dates is after today, except a work order's `Due`.
- Equipment and work orders also has a person field `Assigned to` on Work Orders and a fifth report, `My open work orders` (`Assigned to is me`, `Status is not Done`), which is not on the home page.
- A name the template gives that the model cannot find (a field, a table, an example) throws an `Error` naming the template and the name: a template that no longer fits the code fails this task's tests, never a customer. The whole call runs under `plainly(store.log, 'write', run, { source: 'templates', refused: appChanging })`.
- Routes, in `server/src/apps/routes.ts`: `GET /api/templates` (behind `app.requireUser`) answers `TEMPLATES.map(summaryOf)`. `POST /api/apps` keeps its owner rule and `validateName(nameOf(req.body), 'App')`; with no `template` in the body (or `null`) it is exactly today's `createApp(pool, …)`; with one, `templateOf` must find it (else the field message `template`: `TEMPLATE_MESSAGES.unknown`, before anything is made) and the answer is `applyTemplate(pool, store, req.me, template, name).app`, status 201.
- Statements and time: a template is about 250 to 350 statements on one connection (each field costs its locks, its checks and its `alter table`), which the design services already send one request at a time; "Estimates" has the count by template.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/templates.test.ts
import type { ListResult, Me, RecordDto, SummaryGroup, SummaryResult, TableDef } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { readHome } from '../src/apps/home.js';
import { createThroughForm } from '../src/forms/records.js';
import { listAppForms, readForm } from '../src/forms/service.js';
import { RecordStore } from '../src/records/store.js';
import { listAppReports, runReport } from '../src/reports/service.js';
import { listTables } from '../src/schema/service.js';
import { applyTemplate, summaryOf } from '../src/templates/apply.js';
import { TEMPLATES, templateOf } from '../src/templates/index.js';
import type { TemplateDef } from '../src/templates/model.js';
import { schemaName } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
/** 2026-12-08 in UTC, the zone an account has in these tests. */
const NOW = new Date('2026-12-08T20:30:00Z');

async function make(templateId: string, h?: Harness, now: Date = NOW) {
  const harness = h ?? await makeHarness();
  const owner = await harness.signUpVerified();
  const store = new RecordStore(harness.pool, authorize, { now: () => now });
  const template = templateOf(templateId)!;
  const applied = await applyTemplate(harness.pool, store, owner, template, template.appName, { now: () => now });
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const ctx = await resolveAppContext(harness.pool, me, applied.app.id);
  const reports = new Map((await listAppReports(harness.pool, ctx)).map((r) => [r.name, r.id]));
  const forms = new Map((await listAppForms(harness.pool, ctx)).map((f) => [f.name, f.id]));
  const tables = new Map((await listTables(harness.pool, applied.app.id)).map((t) => [t.name, t]));
  const run = (name: string) => runReport(harness.pool, store, ctx, reports.get(name)!, 1);
  const listOf = async (name: string) => {
    const r = await run(name) as ListResult;
    return { total: r.total, totals: r.totals.map((t) => t.value), groups: r.groups?.map((g) => [g.label, g.count, ...g.totals.map((t) => t.value)]) ?? null, records: r.records };
  };
  const groupsOf = (groups: SummaryGroup[]) => groups.map((g) => [g.label, g.count, ...g.values]);
  const summaryOfReport = async (name: string) => {
    const r = await run(name) as SummaryResult;
    return { groups: groupsOf(r.groups), total: [r.total.count, ...r.total.values] };
  };
  const id = (table: TableDef, field: string) => table.fields.find((f) => f.name === field)!.id;
  /** A table's records in id order, each as the values of the named fields. */
  const rows = async (tableName: string, fields: string[]) => {
    const table = tables.get(tableName)!;
    const page = await store.list(ctx, table, { limit: 200 });
    return page.items.map((r: RecordDto) => fields.map((f) => {
      const v = r.values[id(table, f)];
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? v.label : v;
    }));
  };
  return { h: harness, owner, store, template, applied, ctx, reports, forms, tables, run, listOf, summaryOfReport, rows, id };
}

test('every template makes its tables with their fields in the order written, its forms, its reports, a home page of four and its example records', async () => {
  for (const template of TEMPLATES) {
    const m = await make(template.id);
    expect([...m.tables.keys()].sort()).toEqual(template.tables.map((t) => t.name).sort());
    for (const t of template.tables) {
      expect(m.tables.get(t.name)!.fields.map((f) => [f.name, f.type, f.required])).toEqual(t.fields.map((f) => [f.name, f.type, f.required ?? false]));
      expect((await m.rows(t.name, [t.fields[0]!.name])).length).toBe(t.examples.length);
    }
    expect([...m.forms.keys()]).toEqual(template.forms.map((f) => f.name));
    expect([...m.reports.keys()].sort()).toEqual(template.reports.map((r) => r.name).sort());
    const home = await readHome(m.h.pool, m.ctx);
    expect(home).toEqual({ reportIds: template.reports.filter((r) => r.home).map((r) => m.reports.get(r.name)), version: 2 });
    expect(home.reportIds).toHaveLength(4);
    expect(m.applied.examples).toBe(template.tables.reduce((n, t) => n + t.examples.length, 0));
    const marked = await m.h.pool.query<{ n: number }>('select count(*)::int as n from core.example_records');
    expect(marked.rows[0]!.n).toBe(m.applied.examples);
    // Every form opens, and every report runs.
    for (const formId of m.forms.values()) expect((await readForm(m.h.pool, m.store, m.ctx, formId)).form.fields.length).toBeGreaterThan(0);
    for (const name of m.reports.keys()) await expect(m.run(name)).resolves.toMatchObject({ kind: template.reports.find((r) => r.name === name)!.kind });
  }
});

test('Equipment and work orders: service due, overdue and cost by machine are worked out, its reports say what a shop asks, and its form saves a work order', async () => {
  const m = await make('equipment');
  expect(await m.rows('Equipment', ['Name', 'Last service', 'Service due', 'Work orders', 'Total cost'])).toEqual([
    ['JD 8245R', '2026-05-22', '2026-11-18', 2, 1336.9],
    ['Kubota M7', '2026-10-24', '2027-04-22', 2, 2622],
    ['MacDon M155 swather', '2026-08-10', '2027-02-06', 1, 318.75]]);
  // Overdue reads the database's own today, whenever this runs: a machine is overdue exactly when its service due day is before it.
  const today = (await m.h.pool.query<{ d: string }>(`select (now() at time zone 'UTC')::date::text as d`)).rows[0]!.d;
  expect(await m.rows('Equipment', ['Service due', 'Overdue'])).toEqual(['2026-11-18', '2027-04-22', '2027-02-06'].map((due) => [due, due < today]));
  expect((await m.rows('Work Orders', ['Title', 'Equipment', 'Serial number']))[0]).toEqual(['Hydraulic leak at the rear remote', 'JD 8245R', '1RW8245RCJD012345']);
  expect(await m.listOf('Open work orders by machine')).toMatchObject({ total: 4, totals: ['1797.65'],
    groups: [['JD 8245R', 2, '1336.9'], ['Kubota M7', 1, '142'], ['MacDon M155 swather', 1, '318.75']] });
  expect(await m.listOf('Overdue work orders')).toMatchObject({ total: 2, totals: ['1392.5'], groups: [['JD 8245R', 1, '1250.5'], ['Kubota M7', 1, '142']] });
  expect(await m.summaryOfReport('Cost by machine this year')).toEqual({
    groups: [['JD 8245R', 2, '1336.9'], ['Kubota M7', 2, '2622'], ['MacDon M155 swather', 1, '318.75']], total: [5, '4277.65'] });
  expect(await m.summaryOfReport('Open work orders by status')).toEqual({ groups: [['Open', 3], ['Waiting', 1]], total: [4] });

  const orders = m.tables.get('Work Orders')!;
  // A person's own work orders: none is anyone's until it is given to someone, and then it is theirs alone.
  expect(await m.listOf('My open work orders')).toMatchObject({ total: 0 });
  const first = (await m.store.list(m.ctx, orders, { limit: 1 })).items[0]!;
  await m.store.update(m.ctx, orders, first.id, first.version, { [m.id(orders, 'Assigned to')]: m.owner.userId });
  const mine = await m.listOf('My open work orders');
  expect([mine.total, mine.records.map((r) => r.values[m.id(orders, 'Title')])]).toEqual([1, ['Hydraulic leak at the rear remote']]);

  const jd = (await m.store.list(m.ctx, m.tables.get('Equipment')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('New work order')!, { [m.id(orders, 'Title')]: 'Oil change', [m.id(orders, 'Equipment')]: jd.id });
  expect([saved.values[m.id(orders, 'Status')], saved.values[m.id(orders, 'Serial number')]]).toEqual(['Open', '1RW8245RCJD012345']);
});

test('Farm units and yield: yield per acre by unit, what is on hand by crop, and a harvest entry dated today', async () => {
  const m = await make('farm-units');
  expect(await m.rows('Farm Units', ['Name', 'Acres', 'Tons harvested', 'Yield per acre'])).toEqual([
    ['North 40', 40, 136.4, 3.41], ['South 80', 80, 838.8, 10.49], ['Circle 12', 125, 4027.75, 32.22]]);
  expect(await m.summaryOfReport('Yield by farm unit')).toEqual({
    groups: [['Circle 12', 1, '32.22', '4027.75'], ['North 40', 1, '3.41', '136.4'], ['South 80', 1, '10.49', '838.8']], total: [3, '15.3733', '5002.95'] });
  const inventory = await m.listOf('Inventory by crop');
  expect([inventory.total, inventory.totals]).toEqual([3, ['2892.45']]);
  expect(await m.rows('Crops', ['Name', 'Tons harvested', 'Tons sold', 'Tons on hand'])).toEqual([
    ['Potatoes', 4027.75, 1800, 2227.75], ['Sweet corn', 838.8, 310.5, 528.3], ['Wheat', 136.4, null, 136.4]]);
  expect(await m.rows('Harvest', ['Date', 'Crop', 'Tons'])).toEqual([
    ['2026-10-02', 'Potatoes', 2187.5], ['2026-10-04', 'Potatoes', 1840.25], ['2026-08-20', 'Sweet corn', 742], ['2026-07-28', 'Wheat', 136.4], ['2026-09-12', 'Sweet corn', 96.8]]);
  expect(await m.summaryOfReport('Harvest by crop, last 12 months')).toEqual({
    groups: [['Potatoes', 2, '4027.75'], ['Sweet corn', 2, '838.8'], ['Wheat', 1, '136.4']], total: [5, '5002.95'] });
  expect(await m.listOf('Harvest by farm unit')).toMatchObject({ total: 5, totals: ['5002.95'],
    groups: [['Circle 12', 2, '4027.75'], ['North 40', 1, '136.4'], ['South 80', 2, '838.8']] });

  const harvest = m.tables.get('Harvest')!;
  const unit = (await m.store.list(m.ctx, m.tables.get('Farm Units')!, { limit: 1 })).items[0]!;
  const crop = (await m.store.list(m.ctx, m.tables.get('Crops')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('Harvest entry')!,
    { [m.id(harvest, 'Farm unit')]: unit.id, [m.id(harvest, 'Crop')]: crop.id, [m.id(harvest, 'Tons')]: '12.5' });
  expect(saved.values[m.id(harvest, 'Date')]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('Load sheets: net is worked out, loads this month by farm unit and by month are what the scale said, and the entry form saves a load', async () => {
  const m = await make('load-sheets');
  expect(await m.rows('Loads', ['Ticket', 'Date', 'Farm unit', 'Crop', 'Truck', 'Net (lb)'])).toEqual([
    ['T-1001', '2026-12-08', 'North 40', 'Potatoes', 'Truck 1', 50120], ['T-1002', '2026-12-08', 'North 40', 'Potatoes', 'Truck 2', 49380],
    ['T-1003', '2026-12-08', 'South 80', 'Sweet corn', 'Truck 1', 31380], ['T-0988', '2026-11-20', 'South 80', 'Sweet corn', 'Truck 2', 28840]]);
  expect(await m.rows('Farm Units', ['Name', 'Loads', 'Net hauled (lb)'])).toEqual([['North 40', 2, 99500], ['South 80', 2, 60220]]);
  expect(await m.summaryOfReport('Loads this month by farm unit')).toEqual({ groups: [['North 40', 2, '99500', '49750'], ['South 80', 1, '31380', '31380']], total: [3, '130880', '43626.6667'] });
  expect(await m.summaryOfReport('Loads by month')).toEqual({ groups: [['November 2026', 1, '28840'], ['December 2026', 3, '130880']], total: [4, '159720'] });
  expect(await m.summaryOfReport('Loads by crop')).toEqual({ groups: [['Potatoes', 2, '99500'], ['Sweet corn', 2, '60220']], total: [4, '159720'] });
  const month = await m.listOf('Loads this month');
  const loads = m.tables.get('Loads')!;
  expect([month.total, month.totals, month.records.map((r) => r.values[m.id(loads, 'Ticket')])]).toEqual([3, ['130880'], ['T-1001', 'T-1002', 'T-1003']]);

  const unit = (await m.store.list(m.ctx, m.tables.get('Farm Units')!, { limit: 1 })).items[0]!;
  const truck = (await m.store.list(m.ctx, m.tables.get('Trucks')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('Load entry')!,
    { [m.id(loads, 'Farm unit')]: unit.id, [m.id(loads, 'Truck')]: truck.id, [m.id(loads, 'Gross (lb)')]: '80000', [m.id(loads, 'Tare (lb)')]: '30000' });
  expect(saved.values[m.id(loads, 'Net (lb)')]).toBe(50000);
});

/** Midday UTC on each day where a day counted from today most easily lands in a month or a year it should not. */
const AWKWARD_DAYS = ['2027-01-01', '2027-01-31', '2027-03-01', '2026-12-31'];

test('on the first and last day of a year and of a month, every template opens on tiles that are full and true: no example in the future, loads in this month and last month only, a season of harvest, work done this year', async () => {
  const h = await makeHarness();
  const month = (day: string) => new Date(`${day.slice(0, 7)}-01T12:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const lastMonth = (day: string) => month(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 2, 1)).toISOString());
  for (const today of AWKWARD_DAYS) {
    const now = new Date(`${today}T12:00:00Z`);
    for (const template of TEMPLATES) {
      const m = await make(template.id, h, now);
      // Every home tile has something to show.
      for (const r of template.reports.filter((x) => x.home)) {
        const shown = await m.run(r.name);
        const size = shown.kind === 'list' ? (shown as ListResult).total : (shown as SummaryResult).groups.length;
        expect(size, `${template.id} "${r.name}" on ${today}`).toBeGreaterThan(0);
      }
      // No example is dated after today.
      for (const t of template.tables) {
        // A work order may be due later; anything else dated is something that has happened.
        const dates = t.fields.filter((f) => f.type === 'date' && f.name !== 'Due').map((f) => f.name);
        for (const row of await m.rows(t.name, dates)) for (const d of row) if (d !== null) expect(d as string <= today, `${template.id} ${t.name}: ${String(d)} on ${today}`).toBe(true);
      }
    }
    const loads = await make('load-sheets', h, now);
    expect((await loads.summaryOfReport('Loads by month')).groups.map((g) => g[0])).toEqual([lastMonth(today), month(today)]);
    expect((await loads.summaryOfReport('Loads this month by farm unit')).total[0]).toBe(3);

    const farm = await make('farm-units', h, now);
    expect((await farm.summaryOfReport('Harvest by crop, last 12 months')).total).toEqual([5, '5002.95']);

    const shop = await make('equipment', h, now);
    // The tires done today are this year's cost on every day of it; the seat cushion, due yesterday, is last year's on 1 January.
    expect((await shop.summaryOfReport('Cost by machine this year')).groups.find((g) => g[0] === 'Kubota M7')?.[2]).toBe(today.endsWith('-01-01') ? '2480' : '2622');
    expect((await shop.listOf('Overdue work orders')).total).toBe(2);
  }
});

test('a template that fails at its last step leaves nothing behind: no app, no table in the account\'s area, no row of any kind', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize, { now: () => NOW });
  for (const template of TEMPLATES) {
    await expect(applyTemplate(h.pool, store, owner, template, 'Mine', { now: () => NOW, after: async (client, ctx, made) => {
      // Everything is there to see inside the transaction, examples and all.
      const seen = await client.query<{ n: number }>('select count(*)::int as n from core.example_records');
      expect([made.examples > 0, seen.rows[0]!.n, ctx.appId]).toEqual([true, made.examples, made.app.id]);
      throw new Error('stop');
    } })).rejects.toThrow('stop');
    const left = await h.pool.query<{ n: string }>(
      `select (select count(*) from core.apps) + (select count(*) from core.tables) + (select count(*) from core.fields) + (select count(*) from core.forms)
            + (select count(*) from core.reports) + (select count(*) from core.app_home_reports) + (select count(*) from core.example_records)
            + (select count(*) from pg_tables where schemaname = $1) as n`, [schemaName(owner.accountId)]);
    expect(left.rows[0]!.n).toBe('0');
  }
});

test('two requests for one name at once make one app, and the other is told the name is taken; a template over an existing name makes nothing', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const post = (payload: object) => h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload });
  const both = await Promise.all([post({ name: 'Shop', template: 'equipment' }), post({ name: 'shop', template: 'load-sheets' })]);
  expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  expect(both.find((r) => r.statusCode === 409)!.json().error.message).toMatch(/^An app named "(Shop|shop)" already exists$/);
  const again = await post({ name: 'SHOP', template: 'farm-units' });
  expect([again.statusCode, again.json()]).toEqual([409, { error: { code: 'conflict', message: 'An app named "SHOP" already exists' } }]);
  expect((await h.pool.query('select 1 from core.apps')).rowCount).toBe(1);
  const tables = await h.pool.query<{ n: number }>('select count(*)::int as n from core.tables');
  expect([2, 4]).toContain(tables.rows[0]!.n);
});

test('templates over HTTP: the list for anyone signed in; an app from one for the owner only; an unknown template makes nothing; no template is today\'s empty app', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const member = await h.invitedMember(owner.cookie, 'member@example.com');
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const listed = await as(member.cookie)('GET', '/api/templates');
  expect([listed.statusCode, listed.json()]).toEqual([200, TEMPLATES.map(summaryOf)]);
  expect(listed.json()[0]).toEqual({
    id: 'equipment', name: 'Equipment and work orders', appName: 'Shop',
    about: 'Keep a list of your machines and the work done on each, and see what is due, what is overdue and what each machine has cost.',
    makes: ['Tables: Equipment, Work Orders', 'Form: New work order',
      'Reports: Open work orders by machine, Overdue work orders, Cost by machine this year, Open work orders by status, My open work orders',
      '8 example records you can remove in one step'] });
  expect(listed.json().map((t: { makes: string[] }) => t.makes[3])).toEqual([
    '8 example records you can remove in one step', '11 example records you can remove in one step', '10 example records you can remove in one step']);
  expect((await as()('GET', '/api/templates')).statusCode).toBe(401);

  for (const template of ['nope', '', 7, {}, ['equipment'], 'Equipment']) {
    const res = await as(owner.cookie)('POST', '/api/apps', { name: 'Shop', template });
    expect([res.statusCode, res.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { template: 'Choose one of the templates, or start empty' } } }]);
  }
  const blank = await as(owner.cookie)('POST', '/api/apps', { name: ' ', template: 'equipment' });
  expect(blank.json().error.fields).toEqual({ name: "App name can't be blank" });
  const refused = await as(member.cookie)('POST', '/api/apps', { name: 'Shop', template: 'equipment' });
  expect([refused.statusCode, refused.json().error.message]).toEqual([403, 'Only the account owner can create apps']);
  expect((await h.pool.query('select 1 from core.apps')).rowCount).toBe(0);

  const made = await as(owner.cookie)('POST', '/api/apps', { name: 'Shop', template: 'equipment' });
  expect([made.statusCode, Object.keys(made.json()).sort(), made.json().name]).toEqual([201, ['id', 'name'], 'Shop']);
  const tables = await as(owner.cookie)('GET', `/api/apps/${made.json().id}/tables`);
  expect(tables.json().map((t: TableDef) => t.name)).toEqual(['Equipment', 'Work Orders']);
  for (const body of [{ name: 'Empty' }, { name: 'Empty too', template: null }]) {
    const empty = await as(owner.cookie)('POST', '/api/apps', body);
    expect([empty.statusCode, (await as(owner.cookie)('GET', `/api/apps/${empty.json().id}/tables`)).json()]).toEqual([201, []]);
  }
});

test('no template names a record: no form gives a link a default, and no report filters by a link', () => {
  // What a field holds: a lookup holds what the field it shows holds, so a lookup of a link names a record as the link does.
  const kind = (t: TemplateDef, table: string, field: string): string => {
    const own = t.tables.find((x) => x.key === table)!.fields.find((f) => f.name === field)!;
    if (own.type !== 'lookup') return own.type;
    const link = t.tables.find((x) => x.key === table)!.fields.find((f) => f.name === own.link)!;
    return link.type === 'link' ? kind(t, link.to, own.field) : link.type;
  };
  for (const t of TEMPLATES) {
    for (const form of t.forms) for (const e of form.fields) if (e.default !== undefined) expect([t.id, e.field, kind(t, form.table, e.field)]).not.toContain('link');
    for (const r of t.reports) for (const c of r.conditions ?? []) expect([t.id, r.name, kind(t, r.table, c.field)]).not.toContain('link');
    // Nor a person: a condition on a person field asks only for the reader, or for none.
    for (const r of t.reports) {
      for (const c of r.conditions ?? []) {
        if (kind(t, r.table, c.field) === 'user') expect([t.id, r.name, c.op]).toEqual([t.id, r.name, expect.stringMatching(/^(isMe|isNotMe|empty|notEmpty)$/)]);
      }
    }
    expect(new Set(t.tables.map((x) => x.key)).size).toBe(t.tables.length);
  }
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- templates.test`
Expected: FAIL, cannot find module `../src/templates/apply.js`.

- [ ] **Step 3: Write the migration, the model, the three definitions, `index.ts` and `apply.ts`; add the two routes; extend the lock-order comment; change `migrate.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. If a report or a formula of a definition is refused by the services as they are (the tests name it), the definition changes, not the service, and "Decisions made while planning" gains the line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: three templates as data, applied through the design services in one transaction, and an app made from one"
```

---

### Task 4: Example records: counted and removed

**Lane:** S.

**Files:**
- Create: `server/src/templates/examples.ts`, `server/test/examples.test.ts`
- Modify: `server/src/apps/routes.ts` (the two routes)
- Test: `server/test/examples.test.ts`

**Interfaces:**
- Consumes: `core.example_records` and `applyTemplate` (Task 3); `RecordStore.deleteUnchanged` and `getMany` (Task 2; as built); `requireDesign`, `authorize`; `getTables`; `ExamplesState`, `ExamplesRemoved` (Task 0); `plainly`.
- Produces:

```ts
// server/src/templates/examples.ts
/** How many of the app's marked example records are still there for this person to see. Needs view of the app. */
export async function examplesState(pool: Pool, store: RecordStore, ctx: AccessContext): Promise<ExamplesState>;
/** Deletes the app's example records that were never changed. Needs design of the app, and `delete` on each table through the store. */
export async function removeExamples(pool: Pool, store: RecordStore, ctx: AccessContext): Promise<ExamplesRemoved>;
```

- Both run under `plainly(store.log, mode, run, { source: 'templates', refused: appChanging })`. Both start from one statement confined to the app: `select e.table_id, e.record_id::text as id from core.example_records e join core.tables t on t.id = e.table_id where t.app_id = $1 order by e.table_id, e.record_id`, then `getTables` for those tables.
- `examplesState`: `authorize(ctx, 'view', null)` (else `forbidden` `You don't have access to this app`); with no marked row the answer is `{ count: 0 }` and nothing more is read; otherwise the count is of the marked records `store.getMany(ctx, table, ids, { files: false })` still finds, one read for each table, so a record deleted by hand is not counted and one a record rule hides from this person is not theirs to remove.
- `removeExamples`: `requireDesign(ctx, null)`. Each marked record is given to `store.deleteUnchanged(ctx, table, id, 1)`: an example is unchanged exactly while it is at version 1, the version every record is made at and every save raises. The tables are gone over so that a table comes before the tables its own link fields point at where that is possible (work orders before the machines they link to; a circle of links is left in id order), and the records still `linked` after a pass are tried again in the next, until a pass deletes none. Then: `removed` is how many were `deleted`; `changed` how many were `changed`; `linked` how many are still `linked`. The marks of the `deleted`, `gone` and `changed` records are deleted, one statement for each table (`delete from core.example_records where table_id = $1 and record_id = any($2::bigint[])`), holding no other design row: a changed example is the person's own record from then on, and is never offered for removal again; a `linked` one keeps its mark, so it can be removed once nothing links to it.
- A removal is not one transaction: each record is deleted on its own, as a person deleting them one by one would, so a removal cut short (a `busy` answer part way) has removed some, and pressing again removes the rest. Nothing but marked records at version 1 is ever deleted.
- Routes, both behind `app.requireUser` and `resolveAppContext`: `GET /api/apps/:appId/examples` answers `examplesState`; `POST /api/apps/:appId/examples/remove` answers `removeExamples`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/examples.test.ts
import type { Me, TableDef } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { listAppForms } from '../src/forms/service.js';
import { listAppReports } from '../src/reports/service.js';
import { deleteApp } from '../src/apps/service.js';
import { listTables } from '../src/schema/service.js';
import { applyTemplate } from '../src/templates/apply.js';
import { examplesState, removeExamples } from '../src/templates/examples.js';
import { templateOf } from '../src/templates/index.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

async function shop() {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize);
  const applied = await applyTemplate(h.pool, store, owner, templateOf('equipment')!, 'Shop');
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const ctx = await resolveAppContext(h.pool, me, applied.app.id);
  const tables = new Map((await listTables(h.pool, applied.app.id)).map((t) => [t.name, t]));
  const equipment = tables.get('Equipment')!;
  const orders = tables.get('Work Orders')!;
  const id = (table: TableDef, field: string) => table.fields.find((f) => f.name === field)!.id;
  const names = async (table: TableDef, field: string) => (await store.list(ctx, table, { limit: 200 })).items.map((r) => r.values[id(table, field)]);
  const find = async (table: TableDef, field: string, value: string) => (await store.list(ctx, table, { limit: 200 })).items.find((r) => r.values[id(table, field)] === value)!;
  const marks = async () => (await h.pool.query<{ n: number }>('select count(*)::int as n from core.example_records')).rows[0]!.n;
  return { h, owner, store, ctx, equipment, orders, id, names, find, marks };
}

test('Remove the example records takes exactly them away, leaves the app\'s design as it was, and a second press removes nothing', async () => {
  const s = await shop();
  expect(await examplesState(s.h.pool, s.store, s.ctx)).toEqual({ count: 8 });
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 8, changed: 0, linked: 0 });
  expect([await s.names(s.equipment, 'Name'), await s.names(s.orders, 'Title'), await s.marks()]).toEqual([[], [], 0]);
  expect(await examplesState(s.h.pool, s.store, s.ctx)).toEqual({ count: 0 });
  expect([(await listAppForms(s.h.pool, s.ctx)).length, (await listAppReports(s.h.pool, s.ctx)).length]).toEqual([1, 4]);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 0, changed: 0, linked: 0 });
});

test('a changed example is kept and said so, and so is a machine a kept or added record links to; a record the person added is never touched', async () => {
  const s = await shop();
  const cushion = await s.find(s.orders, 'Title', 'Seat cushion');
  await s.store.update(s.ctx, s.orders, cushion.id, 1, { [s.id(s.orders, 'Cost')]: '150' });
  const swather = await s.find(s.equipment, 'Name', 'MacDon M155 swather');
  const mine = await s.store.create(s.ctx, s.orders, { [s.id(s.orders, 'Title')]: 'Oil change', [s.id(s.orders, 'Equipment')]: swather.id });
  await s.store.create(s.ctx, s.equipment, { [s.id(s.equipment, 'Name')]: 'Fendt 942' });

  // Four unchanged work orders go, and the JD with them; the Kubota is linked from the changed order, the swather from the person's own.
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 5, changed: 1, linked: 2 });
  expect(await s.names(s.equipment, 'Name')).toEqual(['Kubota M7', 'MacDon M155 swather', 'Fendt 942']);
  expect(await s.names(s.orders, 'Title')).toEqual(['Seat cushion', 'Oil change']);
  // The changed one is the person's own from now on; the two machines can still go once nothing links to them.
  expect([await s.marks(), await examplesState(s.h.pool, s.store, s.ctx)]).toEqual([2, { count: 2 }]);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 0, changed: 0, linked: 2 });

  await s.store.delete(s.ctx, s.orders, mine.id);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 1, changed: 0, linked: 1 });
  await s.store.delete(s.ctx, s.orders, cushion.id);
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 1, changed: 0, linked: 0 });
  expect([await s.names(s.equipment, 'Name'), await s.marks()]).toEqual([['Fendt 942'], 0]);
});

test('an example deleted by hand is not counted and is passed over; one app\'s removal never touches another\'s; a deleted app takes its marks with it', async () => {
  const s = await shop();
  const tires = await s.find(s.orders, 'Title', 'Front tires');
  await s.store.delete(s.ctx, s.orders, tires.id);
  expect([await examplesState(s.h.pool, s.store, s.ctx), await s.marks()]).toEqual([{ count: 7 }, 8]);
  // The other app's examples are another app's: a second app of the account is not touched by this one's removal.
  const other = await applyTemplate(s.h.pool, s.store, s.owner, templateOf('load-sheets')!, 'Loads');
  expect(await removeExamples(s.h.pool, s.store, s.ctx)).toEqual({ removed: 7, changed: 0, linked: 0 });
  expect(await s.marks()).toBe(10);
  const me: Me = { userId: s.owner.userId, email: 'x@example.com', accountId: s.owner.accountId, accountName: 'Test Farm', isOwner: true };
  const otherCtx = await resolveAppContext(s.h.pool, me, other.app.id);
  expect(await examplesState(s.h.pool, s.store, otherCtx)).toEqual({ count: 10 });
  await removeExamples(s.h.pool, s.store, otherCtx);
  // An app deleted takes its marks with it, through its tables.
  const again = await applyTemplate(s.h.pool, s.store, s.owner, templateOf('equipment')!, 'Shop 2');
  expect(await s.marks()).toBe(8);
  await deleteApp(s.h.pool, again.app.id);
  expect(await s.marks()).toBe(0);
});

test('over HTTP: the count for whoever can open the app, the removal for its designers; another account and an unknown app get the same 404; an empty app has none', async () => {
  const s = await shop();
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string) => s.h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}) });
  const call = as(s.owner.cookie);
  const base = `/api/apps/${s.ctx.appId}/examples`;
  expect((await call('GET', base)).json()).toEqual({ count: 8 });
  const notFound = { error: { code: 'not_found', message: 'Not found' } };
  const stranger = as((await s.h.signUpVerified()).cookie);
  const member = as((await s.h.invitedMember(s.owner.cookie, 'member@example.com')).cookie);
  for (const [method, url] of [['GET', base], ['POST', `${base}/remove`]] as const) {
    const other = await stranger(method, url);
    expect([method, other.statusCode, other.json()]).toEqual([method, 404, notFound]);
    expect([method, (await member(method, url)).statusCode]).toEqual([method, 403]);
    expect([method, (await as()(method, url)).statusCode]).toEqual([method, 401]);
    for (const appId of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
      const unknown = await call(method, url.replace(s.ctx.appId, appId));
      expect([method, appId, unknown.statusCode, unknown.json()]).toEqual([method, appId, 404, notFound]);
    }
  }
  expect((await call('GET', base)).json()).toEqual({ count: 8 });
  const removed = await call('POST', `${base}/remove`);
  expect([removed.statusCode, removed.json()]).toEqual([200, { removed: 8, changed: 0, linked: 0 }]);
  const empty = (await s.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: s.owner.cookie }, payload: { name: 'Empty' } })).json();
  expect((await call('GET', `/api/apps/${empty.id}/examples`)).json()).toEqual({ count: 0 });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- examples.test`
Expected: FAIL, cannot find module `../src/templates/examples.js`.

- [ ] **Step 3: Write `examples.ts` and the two routes**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app's example records are counted, and removed in one step while they are unchanged"
```

---

### Task 5: The new-app page, and example records on the app page

**Lane:** W. Built against the contract with mocked answers.

**Files:**
- Create: `web/src/apps/templatesApi.ts`, `web/src/apps/NewAppPage.tsx`, `web/src/apps/NewAppPage.test.tsx`, `web/src/apps/Examples.tsx`, `web/src/apps/Examples.test.tsx`
- Modify: `web/src/apps/AppListPage.tsx` (`NewAppForm` and the `creating` state go; `New app` is `<Link className="button primary" to="/apps/new">New app</Link>` for the owner), `web/src/apps/AppPage.tsx` (the `Examples` part under the title; arriving from `Create` focuses the heading once, as arriving from the chooser's `Save` does), `web/src/tables/Dialogs.tsx` (`ConfirmDialog` takes `confirmLabel`, `Delete` when not given), `web/src/App.tsx` (the route `/apps/new`), `web/src/styles.css`
- Modify (expectations change): `web/src/apps/AppListPage.test.tsx`: in `the app list shows apps and hides New app from non-owners` the last assertion on `New app` asks for a link (`queryByRole('link', { name: 'New app' })`), because it is one now; the test `creating an app with a taken name shows the conflict message by the name box` moves to `NewAppPage.test.tsx` (below), because the form moved. `e2e/smoke.spec.ts`, in `signUpAndOpenShop`, the lines from `// New app "Shop".` to the end of the function become the block under "Produces", because making an app now happens on a page of its own and lands on the app.
- Test: `web/src/apps/NewAppPage.test.tsx`, `web/src/apps/Examples.test.tsx`

**Interfaces:**
- Consumes: `TemplateSummary`, `TemplateId`, `ExamplesState`, `ExamplesRemoved`, `TEMPLATE_MESSAGES`, `examplesRemovedText` (Task 0); `api`, `ApiFailure`; `holdProps` (`web/src/tables/hold.ts`); `ConfirmDialog` and `Modal` (`web/src/tables/Dialogs.tsx`), which put focus back on what opened them; `failureMessage`, `isSessionEnded`; `APPS_KEY`; `useAuth`.
- Produces:

```ts
// web/src/apps/templatesApi.ts
export const templatesKey = ['templates'] as const;
export const examplesKey = (appId: string) => ['examples', appId] as const;
export const fetchTemplates = () => api<TemplateSummary[]>('GET', '/api/templates');
export const createApp = (name: string, template: TemplateId | null) => api<AppDef>('POST', '/api/apps', template ? { name, template } : { name });
export const fetchExamples = (appId: string) => api<ExamplesState>('GET', `/api/apps/${encodeURIComponent(appId)}/examples`);
export const removeExamples = (appId: string) => api<ExamplesRemoved>('POST', `/api/apps/${encodeURIComponent(appId)}/examples/remove`);
/** The navigation state of arriving at an app just made: its page then puts focus on its heading, once. */
export const MADE_APP: { readonly madeApp: true } = { madeApp: true };

// web/src/apps/NewAppPage.tsx
export const START_EMPTY_ABOUT = 'No tables yet. You add your own.';
export const MAKING_APP = 'Making your app...';
export const OWNER_ONLY = 'Only the account owner can create apps';
export function NewAppPage();

// web/src/apps/Examples.tsx
/** The app page's part for a template's example records: shown only while the app has some. `landing` takes focus when the part goes. */
export function Examples({ appId, landing }: { appId: string; landing: RefObject<HTMLElement | null> });
```

- **The new-app page** (`/apps/new`, class `page new-app`): the link `Back to your apps`, the heading `New app`, and one form.
  - `App name`, a `TextField` with focus on arrival. It starts empty. Choosing a template puts the template's `appName` in it when it is empty or still holds the name the page itself last put there; a name the person typed is never replaced.
  - A `fieldset` with the legend `Start from` holding radios of one name: `Start empty` first and chosen at the start, described by `START_EMPTY_ABOUT`; then each template by its `name`, described (`aria-describedby`) by its `about` and by each of its `makes` lines, every one an element with an id of its own, so the description reads them in order. Each choice is a whole-width label at least `var(--tap)` tall.
  - While the templates load, the status line under the group says `Loading templates...`; `Start empty` is there from the first draw and an app can be made without waiting. When they cannot be read: an alert, `TEMPLATE_MESSAGES.unread` and the failure's own message, with `Try again`; a retry that works takes the alert away and puts focus on the heading.
  - `Create` (`primary`), held through `holdProps` while its request is out, with a status line beside it (class `new-app-status`) that is empty until then and says `MAKING_APP` meanwhile. A second press while it is out sends nothing.
  - A refusal: a message under `name` in `fields`, or a `conflict` (the name is taken), shows under the name box as the old form showed it; anything else is a fresh keyed alert above `Create` with the failure's message (`failureMessage`), and nothing typed or chosen changes. A session that ended shows no alert of its own: the sign-in dialog is over the page.
  - On success the list of apps is fetched again (`APPS_KEY`) and the page goes to `/apps/<id>` with the state `MADE_APP`.
  - Someone who is not the account's owner sees `OWNER_ONLY` and the back link, and no form.
- **`AppPage`**: `arrivedFromSave` also answers true for `MADE_APP`, so the heading takes focus once. Under the title row and above the tiles: `<Examples appId={appId} landing={heading} />`.
- **`Examples`**: reads `fetchExamples` (`examplesKey`). While it loads, when it cannot be read, or when the count is 0, it draws only its status line (there, empty, from the first draw). With a count: a `section` named by `TEMPLATE_MESSAGES.intro` (a paragraph, its `aria-labelledby`), and the button `Remove the example records`. The button opens `ConfirmDialog` with `question={TEMPLATE_MESSAGES.question}` and `confirmLabel="Remove"`; `Remove` sends `removeExamples`, the dialog's buttons held until the answer. A failure stays in the dialog as its alert, new each time. On success the dialog closes, every query the page holds is fetched again (`queryClient.invalidateQueries()`: the tiles, the reports and the tables all show records), the status line says `examplesRemovedText(answer)`, and focus goes back to the button when the part is still there (some were kept) or to `landing` when it has gone.
- `e2e/smoke.spec.ts`, `signUpAndOpenShop`, from `// New app "Shop".`:

```ts
  // New app "Shop", started empty.
  await page.getByRole('link', { name: 'New app' }).click();
  await page.getByLabel('App name').fill('Shop');
  await expect(page.getByRole('radio', { name: 'Start empty' })).toBeChecked();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'app-new');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('button', { name: 'Rename app Shop' })).toBeVisible();
}
```

  Until the lanes are merged the server of the W checkout has no `/api/templates`; the page then offers `Start empty` alone, which is all this helper uses, so the browser tests as they are pass on either checkout.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/apps/NewAppPage.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TemplateSummary } from '@shortline/shared/templates';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';

const templates: TemplateSummary[] = [
  { id: 'equipment', name: 'Equipment and work orders', about: 'Keep a list of your machines and the work done on each.', appName: 'Shop',
    makes: ['Tables: Equipment, Work Orders', 'Form: New work order', 'Reports: Overdue work orders', '8 example records you can remove in one step'] },
  { id: 'farm-units', name: 'Farm units and yield', about: 'Keep your farm units and what came off each.', appName: 'Farm', makes: ['Tables: Farm Units, Crops, Harvest'] },
  { id: 'load-sheets', name: 'Load sheets', about: 'Enter each load on a phone.', appName: 'Loads', makes: ['Tables: Farm Units, Crops, Trucks, Loads'] },
];
const made = { id: 'app9', name: 'Loads' };
const base = {
  'GET /api/me': { body: owner }, 'GET /api/templates': { body: templates }, 'GET /api/apps': { body: [made] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app9/tables': { body: [] }, 'GET /api/apps/app9/forms': { body: [] }, 'GET /api/apps/app9/reports': { body: [] },
  'GET /api/apps/app9/home': { body: { reportIds: [], version: 1 } }, 'GET /api/apps/app9/examples': { body: { count: 10 } },
};
const posts = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => JSON.parse(String(c[1]?.body)));

test('the page offers Start empty and the three templates, each with its sentence and what it makes; a template offers its app name; Create makes the app and lands on it', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 201, body: made } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const group = await screen.findByRole('group', { name: 'Start from' });
  expect(await within(group).findAllByRole('radio')).toHaveLength(4);
  expect(within(group).getAllByRole('radio').map((r) => (r as HTMLInputElement).checked)).toEqual([true, false, false, false]);
  expect(within(group).getByRole('radio', { name: 'Start empty' })).toHaveAccessibleDescription('No tables yet. You add your own.');
  const equipment = within(group).getByRole('radio', { name: 'Equipment and work orders' });
  expect(equipment).toHaveAccessibleDescription(
    'Keep a list of your machines and the work done on each. Tables: Equipment, Work Orders Form: New work order Reports: Overdue work orders 8 example records you can remove in one step');
  const name = screen.getByLabelText('App name');
  expect(name).toHaveFocus();
  expect(name).toHaveValue('');
  // A template offers its name; another template replaces a name the page put there, never one the person typed.
  await user.click(equipment);
  expect(name).toHaveValue('Shop');
  await user.click(within(group).getByRole('radio', { name: 'Load sheets' }));
  expect(name).toHaveValue('Loads');
  await user.clear(name);
  await user.type(name, 'Hauling 2026');
  await user.click(within(group).getByRole('radio', { name: 'Farm units and yield' }));
  expect(name).toHaveValue('Hauling 2026');
  await user.click(within(group).getByRole('radio', { name: 'Load sheets' }));
  await user.click(screen.getByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('button', { name: 'Rename app Loads' })).toBeInTheDocument();
  expect(posts()).toEqual([{ name: 'Hauling 2026', template: 'load-sheets' }]);
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('Start empty sends the name alone', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 201, body: made } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByRole('button', { name: 'Rename app Loads' });
  expect(posts()).toEqual([{ name: 'Shop' }]);
});

test('when the templates cannot be read the page says so and still makes an empty app; Try again brings them and puts focus on the heading', async () => {
  mockApi({ ...base, 'GET /api/templates': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("The templates couldn't be read, so only an empty app can be made right now. Someone else is changing this app. Try again.");
  expect(screen.getAllByRole('radio')).toHaveLength(1);
  expect(screen.getByRole('radio', { name: 'Start empty' })).toBeChecked();
  mockApi(base);
  await user.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('radio', { name: 'Load sheets' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'New app' })).toHaveFocus());
});

test('creating an app with a taken name shows the conflict message by the name box, and what was chosen stays', async () => {
  mockApi({ ...base, 'POST /api/apps': { status: 409, body: { error: { code: 'conflict', message: 'An app named "Shop" already exists' } } } });
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('radio', { name: 'Equipment and work orders' }));
  const name = screen.getByLabelText('App name');
  await user.click(screen.getByRole('button', { name: 'Create' }));
  const message = await screen.findByText('An app named "Shop" already exists');
  expect(name).toHaveAccessibleDescription('An app named "Shop" already exists');
  expect(message.id).toBe(name.getAttribute('aria-describedby'));
  expect(screen.getByRole('radio', { name: 'Equipment and work orders' })).toBeChecked();
  expect(name).toHaveValue('Shop');
});

test('while the app is being made Create is held and keeps focus, the page says so, and a second press sends nothing; a failure is a fresh alert each time', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/apps': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } }, ['POST /api/apps']);
  renderApp(<App />, '/apps/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('App name'), 'Shop');
  const create = screen.getByRole('button', { name: 'Create' });
  // The status line is there, empty, before it has anything to say.
  const status = document.querySelector('.new-app [role="status"].new-app-status')!;
  expect(status).toHaveTextContent('');
  await user.click(create);
  expect(create).toHaveAttribute('aria-disabled', 'true');
  expect(create).not.toBeDisabled();
  expect(create).toHaveFocus();
  expect(status).toHaveTextContent('Making your app...');
  await user.click(create);
  gate('POST /api/apps').release();
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(posts()).toHaveLength(1);
  expect(status).toHaveTextContent('');
  await user.click(create);
  gate('POST /api/apps').release();
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  expect(screen.getByLabelText('App name')).toHaveValue('Shop');
});

test('someone who is not the owner is told who can make apps, and the app list offers New app to the owner only', async () => {
  mockApi({ ...base, 'GET /api/me': { body: { ...owner, isOwner: false } } });
  renderApp(<App />, '/apps/new');
  expect(await screen.findByText('Only the account owner can create apps')).toBeInTheDocument();
  expect(screen.queryByLabelText('App name')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/');
});
```

```tsx
// web/src/apps/Examples.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Shop' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/apps/app1/tables': { body: [] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
  'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } },
};
const INTRO = 'This app came with example records, so its forms and reports have something to show.';
const QUESTION = 'Remove the example records? Any you have changed are kept.';
const removes = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith('/examples/remove')).length;

test('an app with example records says so and offers to remove them; with none, or when the count cannot be read, it says nothing', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  const first = renderApp(<App />, '/apps/app1');
  expect(await screen.findByText(INTRO)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove the example records' })).toBeInTheDocument();
  first.unmount();
  for (const examples of [{ body: { count: 0 } }, { status: 503, body: { error: { code: 'busy', message: 'x' } } }, undefined]) {
    mockApi({ ...base, 'GET /api/apps/app1/examples': examples });
    const view = renderApp(<App />, '/apps/app1');
    await screen.findByRole('button', { name: 'Rename app Shop' });
    await screen.findByText('This app has no tables yet. Use New table to make the first one.');
    expect(screen.queryByText(INTRO)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove the example records' })).not.toBeInTheDocument();
    view.unmount();
  }
});

test('Remove asks first; once every example is gone the part goes, the page says how many were removed, and focus is on the heading', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  const dialog = screen.getByRole('alertdialog', { name: QUESTION });
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(within(dialog).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 0 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 8, changed: 0, linked: 0 } } });
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  expect((await screen.findByText('Removed 8 example records.')).closest('[role="status"]')).not.toBeNull();
  await vi.waitFor(() => expect(screen.queryByText(INTRO)).not.toBeInTheDocument());
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
});

test('when some are kept the page says which and why, the part stays, and focus is back on its button', async () => {
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } } });
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Remove the example records' });
  await user.click(button);
  mockApi({ ...base, 'GET /api/apps/app1/examples': { body: { count: 2 } }, 'POST /api/apps/app1/examples/remove': { body: { removed: 5, changed: 1, linked: 2 } } });
  await user.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('Removed 5 example records. 1 was kept because it was changed. 2 were kept because other records link to them.')).toBeInTheDocument();
  expect(screen.getByText(INTRO)).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Remove the example records' })).toHaveFocus());
});

test('while the removal is out the dialog holds its buttons; a failure is said in the dialog, new each time, and Remove can be pressed again', async () => {
  const gate = mockApiGated({ ...base, 'GET /api/apps/app1/examples': { body: { count: 8 } },
    'POST /api/apps/app1/examples/remove': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } },
  ['POST /api/apps/app1/examples/remove']);
  renderApp(<App />, '/apps/app1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Remove the example records' }));
  const dialog = screen.getByRole('alertdialog');
  const remove = within(dialog).getByRole('button', { name: 'Remove' });
  await user.click(remove);
  expect(remove).toHaveAttribute('aria-disabled', 'true');
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(remove);
  await user.keyboard('{Escape}');
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  gate('POST /api/apps/app1/examples/remove').release();
  const alert = await within(dialog).findByRole('alert');
  expect(alert).toHaveTextContent('Someone else is changing this app. Try again.');
  expect(removes()).toBe(1);
  gate('POST /api/apps/app1/examples/remove').after = { body: { removed: 8, changed: 0, linked: 0 } };
  await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
  gate('POST /api/apps/app1/examples/remove').release();
  expect(await screen.findByText('Removed 8 example records.')).toBeInTheDocument();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- NewAppPage Examples`
Expected: FAIL: `/apps/new` is no route (the app list is drawn), and no `Remove the example records` is found.

- [ ] **Step 3: Write `templatesApi.ts`, `NewAppPage.tsx` and `Examples.tsx`; add the route, the link on the app list, the part and the arrival on the app page, `confirmLabel`, and the styles (each choice a bordered block of the page's width with its description under its name; nothing wider than 360 px)**

- [ ] **Step 4: Change the two expectations in `AppListPage.test.tsx` and the helper in `e2e/smoke.spec.ts`; run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `AppPage.test.tsx` passes unchanged: an examples read it does not mock answers 404, and the part then draws nothing.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an app is made on a page of its own, empty or from a template, and an app's example records are removed from its page"
```

---

### Task 6: Templates end to end

**Lane:** W. **Checkpoint 1:** Tasks 0 to 5 are merged; both engineers close what the tests show.

**Files:**
- Modify: `e2e/smoke.spec.ts` (`signUp` split out of `signUpAndOpenShop`; `newApp`; three tests)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route of Tasks 3 to 5; the helpers `press`, `shot`, `expectNoSidewaysScroll`, `openRecord`, `expectInsideScreen`, `middayZone` and `png` as they are.
- Produces: `signUp(page, request, info)` is the part of `signUpAndOpenShop` up to `Your apps`; `signUpAndOpenShop` keeps its name and becomes `signUp` followed by `newApp(page, info, 'Shop')`, so no existing test changes; `newApp(page, info, name, template?)` makes an app on the new-app page and waits for its page. The helpers the new tests need that are declared further down the file today (`png`, `middayZone`, `expectInsideScreen`) are function declarations and are used as they are.

- [ ] **Step 1: Write the tests**

```ts
// e2e/smoke.spec.ts (added)
/** Makes an app on the new-app page, from a template when one is named, and waits for its page. With `name` null the name the page holds is kept (a template offers one). Answers the app's name and its address. */
async function newApp(page: Page, info: TestInfo, name: string | null, template?: string) {
  await page.getByRole('link', { name: 'New app' }).click();
  await expect(page.getByRole('heading', { name: 'New app' })).toBeVisible();
  if (template) await press(info, page.getByRole('radio', { name: template, exact: true }));
  else await expect(page.getByRole('radio', { name: 'Start empty' })).toBeChecked();
  if (name !== null) await page.getByLabel('App name').fill(name);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, template ? `app-new-${template.toLowerCase().replaceAll(' ', '-')}` : 'app-new');
  const made = await page.getByLabel('App name').inputValue();
  await press(info, page.getByRole('button', { name: 'Create' }));
  await expect(page.getByRole('button', { name: `Rename app ${made}` })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  return { name: made, url: page.url() };
}
/**
 * The app page of an app just made from a template: its four tiles, none of them empty or failed, each list tile with the
 * count of records it should hold, its tables and its example records' part, inside the screen.
 */
async function expectTemplateHome(page: Page, info: TestInfo, tiles: string[], tables: string[], counts: Record<string, string>) {
  const shown = page.getByRole('article');
  await expect(shown).toHaveCount(4);
  await expect(shown.getByRole('heading', { level: 3 })).toHaveText(tiles);
  for (const table of tables) await expect(page.getByRole('link', { name: table, exact: true })).toBeVisible();
  await expect(page.getByText('This app came with example records, so its forms and reports have something to show.')).toBeVisible();
  await expect(shown.getByText('Loading report...')).toHaveCount(0);
  await expect(shown.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('No records match this report.')).toHaveCount(0);
  for (const [tile, count] of Object.entries(counts)) {
    await expect(shown.filter({ has: page.getByRole('heading', { level: 3, name: tile, exact: true }) }).getByText(count, { exact: true })).toBeVisible();
  }
  await expectNoSidewaysScroll(page, info);
}

/** Opens a report from its tile on the app page and waits for the report's own page, inside the screen. */
async function openReport(page: Page, info: TestInfo, appUrl: string, name: string) {
  await page.goto(appUrl);
  await page.getByRole('link', { name: `Open ${name}`, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/reports\//);
  await expect(page.getByText('Loading report...')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
}

/** The month `n` months from this one, as a chart names it (`December 2026`), in UTC, which is the day of `middayZone`. */
function monthName(n: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Picks a record in a link field of the form on screen, as the form tests do. */
async function pick(page: Page, info: TestInfo, field: string, record: string) {
  await page.getByLabel(`Search for ${field}`).fill(record);
  await press(info, page.locator('.link-results').getByRole('button', { name: record, exact: true }));
  await expect(page.getByRole('group', { name: field }).getByRole('link', { name: record })).toBeVisible();
}

/** Presses Remove the example records and confirms; the page then says how many went and how many were kept. */
async function removeExamples(page: Page, info: TestInfo, said: string) {
  await press(info, page.getByRole('button', { name: 'Remove the example records' }));
  const dialog = page.getByRole('alertdialog', { name: 'Remove the example records? Any you have changed are kept.' });
  await press(info, dialog.getByRole('button', { name: 'Remove', exact: true }));
  await expect(page.getByText(said)).toBeVisible();
  await expect(dialog).toBeHidden();
}

test.describe(() => {
  // The examples' days and the reports' "this month" are both worked out from the account's today, which is the browser's: at midday no step of a test crosses into another day.
  test.use({ timezoneId: middayZone() });

  test('a template: Equipment and work orders is ready to use without designing anything, and its example records go in one step', async ({ page, request }, info) => {
    // It makes an app of two tables, seventeen fields, a form and four reports, then opens most of them; WebKit has needed more than 20 s for less.
    test.setTimeout(90_000);
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Equipment and work orders');
    expect(app.name).toBe('Shop');
    await expectTemplateHome(page, info, ['Open work orders by machine', 'Overdue work orders', 'Cost by machine this year', 'Open work orders by status'], ['Equipment', 'Work Orders'],
      { 'Open work orders by machine': '4 records', 'Overdue work orders': '2 records' });
    await expect(page.getByRole('img', { name: 'Cost by machine this year, bar chart' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Open work orders by status, pie chart' })).toBeVisible();
    await shot(page, info, 'template-equipment-home');

    // A second app of the same name, from a template too, is refused, and nothing of it is made.
    const again = await page.request.post('/api/apps', { data: { name: 'Shop', template: 'equipment' } });
    expect(again.status()).toBe(409);
    expect(await again.json()).toEqual({ error: { code: 'conflict', message: 'An app named "Shop" already exists' } });
    const apps = (await (await page.request.get('/api/apps')).json()) as { name: string }[];
    expect(apps.map((a) => a.name)).toEqual(['Shop']);

    // Service due, overdue and cost per machine are worked out on the machine's own page, with its work orders listed.
    await page.getByRole('link', { name: 'Equipment', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Rename table Equipment' })).toBeVisible();
    await openRecord(page, info, 1);
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('JD 8245R');
    await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('Yes');
    await expect(page.getByLabel('Work orders', { exact: true })).toHaveText('2');
    await expect(page.getByLabel('Total cost', { exact: true })).toHaveText('1336.9');
    await expect(page.getByRole('region', { name: 'Work Orders' }).getByRole('link', { name: 'Hydraulic leak at the rear remote' })).toBeVisible();
    await expectNoSidewaysScroll(page, info);

    // The entry form, as a mechanic meets it: the machine, a title and a cost; the status is filled in for him.
    await page.goto(app.url);
    await press(info, page.getByRole('link', { name: 'Fill in New work order' }));
    await expect(page.getByRole('heading', { name: 'New work order' })).toBeVisible();
    await expect(page.getByLabel('Status', { exact: true })).toHaveCount(0);
    await pick(page, info, 'Equipment', 'Kubota M7');
    await page.getByLabel('Title', { exact: true }).fill('Grease the loader pins');
    await page.getByLabel('Cost', { exact: true }).fill('35');
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'template-equipment-entry');
    await press(info, page.getByRole('button', { name: 'Save and add another' }));
    await expect(page.getByText('Saved Grease the loader pins')).toBeVisible();

    // The shop's reports: two of the examples are overdue, and five work orders are open with the new one.
    await openReport(page, info, app.url, 'Overdue work orders');
    await expect(page.getByText('2 records', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Seat cushion', exact: true })).toBeVisible();
    await openReport(page, info, app.url, 'Open work orders by machine');
    await expect(page.getByText('5 records', { exact: true })).toBeVisible();
    // The work order typed in was saved open, by the form's hidden default.
    await page.getByRole('link', { name: 'Open Grease the loader pins', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByLabel('Status', { exact: true }).locator('option:checked')).toHaveText('Open');
    await expectNoSidewaysScroll(page, info);

    // One step takes the examples away. The work order typed in is the person's, and the machine it is on is kept and said so.
    await page.goto(app.url);
    await removeExamples(page, info, 'Removed 7 example records. 1 was kept because other records link to it.');
    await expect(page.getByRole('button', { name: 'Remove the example records' })).toBeFocused();
    await page.getByRole('link', { name: 'Work Orders', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Rename table Work Orders' })).toBeVisible();
    // One work order is left, the one typed in (`Hydraulic leak at the rear remote` and the other examples are gone): a phone pins its title as the record's link, a desktop's grid shows it in a text box.
    await expect(page.locator('.grid tbody tr')).toHaveCount(1);
    if (isPhone(info)) await expect(page.getByRole('link', { name: 'Open record 1' })).toHaveText('Grease the loader pins');
    else await expect(page.getByLabel('Title for record 1', { exact: true })).toHaveValue('Grease the loader pins');
    await expectNoSidewaysScroll(page, info);
  });

  test('a template: Farm units and yield shows yield per acre and what is on hand, and a harvest entry on its form changes both', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // an app of three tables and four reports is made and read; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, 'Home farm', 'Farm units and yield');
    expect(app.name).toBe('Home farm');
    await expectTemplateHome(page, info, ['Yield by farm unit', 'Inventory by crop', 'Harvest by crop, last 12 months', 'Harvest by farm unit'], ['Crops', 'Farm Units', 'Harvest'],
      { 'Inventory by crop': '3 records', 'Harvest by farm unit': '5 records' });
    const yieldChart = page.getByRole('img', { name: 'Yield by farm unit, bar chart' });
    await expect(yieldChart.locator('.chart-name')).toHaveText(['Circle 12', 'North 40', 'South 80']);
    await expectInsideScreen(page, yieldChart);
    await shot(page, info, 'template-farm-home');

    await press(info, page.getByRole('link', { name: 'Fill in Harvest entry' }));
    await pick(page, info, 'Farm unit', 'North 40');
    await pick(page, info, 'Crop', 'Wheat');
    await page.getByLabel('Tons', { exact: true }).fill('63.6');
    await expect(page.getByLabel('Date', { exact: true })).toHaveCount(0);
    await press(info, page.getByRole('button', { name: 'Save and add another' }));
    // A harvest is named by its date, which the form's hidden default made today.
    const today = dayFromToday(0);
    await expect(page.getByText(`Saved ${today}`, { exact: true })).toBeVisible();

    // 136.4 and 63.6 tons off 40 acres is 5 tons an acre, and with none sold the wheat on hand is 200 tons: harvested and on hand.
    await openReport(page, info, app.url, 'Yield by farm unit');
    await expect(page.getByRole('row', { name: /North 40/ }).getByRole('cell', { name: '5', exact: true })).toBeVisible();
    await openReport(page, info, app.url, 'Inventory by crop');
    if (isPhone(info)) {
      // A phone shows each record of a list as a card of its fields.
      const wheat = page.getByRole('link', { name: 'Open Wheat', exact: true });
      for (const [field, value] of [['Tons harvested', '200'], ['Tons on hand', '200']]) await expect(wheat.locator(`dt:text-is("${field}") + dd`)).toHaveText(value!);
    } else {
      // Name, Tons harvested, Tons sold and Tons on hand, after the cell that opens the record.
      await expect(page.getByRole('row', { name: /Wheat/ }).getByRole('cell')).toHaveText(['Open', 'Wheat', '200', '', '200']);
    }
    await openReport(page, info, app.url, 'Harvest by farm unit');
    if (isPhone(info)) {
      const typed = page.getByRole('link', { name: `Open ${today}`, exact: true });
      for (const [field, value] of [['Crop', 'Wheat'], ['Tons', '63.6']]) await expect(typed.locator(`dt:text-is("${field}") + dd`)).toHaveText(value!);
    } else {
      // Date, Crop, Tons and Notes, after the cell that opens the record.
      await expect(page.getByRole('row', { name: new RegExp(today) }).getByRole('cell')).toHaveText(['Open', today, 'Wheat', '63.6', '']);
    }
    await page.goto(app.url);
    await removeExamples(page, info, 'Removed 9 example records. 2 were kept because other records link to them.');
    // Of the harvests only the one typed in is left; the unit and crop it names were kept.
    await expect(page.getByRole('article').filter({ has: page.getByRole('heading', { level: 3, name: 'Harvest by farm unit', exact: true }) }).getByText('1 record', { exact: true })).toBeVisible();
  });

  test('a template: Load sheets has a phone-first entry form with a ticket photo, and loads this month by farm unit', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // an app of four tables is made, a photo is uploaded and its reports are read; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Load sheets');
    expect(app.name).toBe('Loads');
    await expectTemplateHome(page, info, ['Loads this month by farm unit', 'Loads by month', 'Loads by crop', 'Loads this month'], ['Crops', 'Farm Units', 'Loads', 'Trucks'],
      { 'Loads this month': '3 records' });
    await expect(page.getByRole('img', { name: 'Loads this month by farm unit, bar chart' }).locator('.chart-name')).toHaveText(['North 40', 'South 80']);
    // The examples are this month's and last month's, so the line runs between two months that follow each other.
    await expect(page.getByRole('img', { name: 'Loads by month, line chart' }).locator('.chart-name')).toHaveText([monthName(-1), monthName(0)]);
    await shot(page, info, 'template-loads-home');

    await press(info, page.getByRole('link', { name: 'Fill in Load entry' }));
    await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
    expect(await page.locator('.form-fill [data-field-id] .field-label').allTextContents()).toEqual(['Farm unit', 'Crop', 'Truck', 'Ticket', 'Gross (lb)', 'Tare (lb)', 'Ticket photo']);
    const gross = page.getByLabel('Gross (lb)', { exact: true });
    await expect(gross).toHaveAttribute('inputmode', 'decimal');
    expect(await gross.evaluate((el) => el.getBoundingClientRect().height >= 48)).toBe(true);
    await pick(page, info, 'Farm unit', 'South 80');
    await pick(page, info, 'Crop', 'Sweet corn');
    await pick(page, info, 'Truck', 'Truck 2');
    await page.getByLabel('Ticket', { exact: true }).fill('T-1004');
    await gross.fill('60000');
    await page.getByLabel('Tare (lb)', { exact: true }).fill('29880');
    await page.getByLabel('Add files to Ticket photo').setInputFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: png(600, 400) });
    await expect(page.getByRole('link', { name: /ticket\.png/ })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'template-loads-entry');
    await press(info, page.getByRole('button', { name: 'Save and add another' }));
    await expect(page.getByText('Saved T-1004')).toBeVisible();

    // The new load is in this month's summary under its farm unit: 31,380 and 30,120 lb.
    await openReport(page, info, app.url, 'Loads this month by farm unit');
    await expect(page.getByRole('row', { name: /South 80/ }).getByRole('cell', { name: '61500', exact: true })).toBeVisible();
    // The ticket photo was saved with the load.
    await openReport(page, info, app.url, 'Loads this month');
    await page.getByRole('link', { name: /^Open T-1004\b/ }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
    await expect(page.getByRole('link', { name: /ticket\.png/ })).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await page.goto(app.url);
    await removeExamples(page, info, 'Removed 7 example records. 3 were kept because other records link to them.');
    // Only the load typed in is left on the page.
    const month = page.getByRole('article').filter({ has: page.getByRole('heading', { level: 3, name: 'Loads this month', exact: true }) });
    await expect(month.getByText('1 record', { exact: true })).toBeVisible();
    await expect(month.getByRole('link', { name: /T-1004/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /T-100[123]/ })).toHaveCount(0);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'template-loads-examples-removed');
  });
});
```

A locator above that names a control this stage does not make (the link picker's `Search for …`, `Saved …` after `Save and add another`, `Add files to …`, a form's `.field-label`, a chart's `.chart-name`, a calculated value's `output`) is written as the existing tests of that control write it. Where one of them does not find its control, Step 3 corrects the test to the control's own name, never the control.

- [ ] **Step 2: Run them**

Run: `npm run e2e`
Expected: the three new tests pass in `desktop`, `phone` and `phone-webkit` with every earlier test: 18 passed and 1 skipped in `desktop`, 19 passed in each phone project. A count of example records kept that differs from the one written here is first checked against the template (which records link to the one typed in), then corrected here.

- [ ] **Step 3: Close any gap the tests show, in the page or the service that has it**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, with the screenshots `app-new`, `app-new-equipment-and-work-orders`, `app-new-farm-units-and-yield`, `app-new-load-sheets`, `template-equipment-home`, `template-equipment-entry`, `template-farm-home`, `template-loads-home` and `template-loads-entry` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: the three templates end to end, each made, used through its form and reports, and cleared of its examples"
```

---

### Task 7: Reading values and CSV; guessed kinds and proposed matches

**Lane:** S. Pure functions: nothing here touches the database or the file store.

**Files:**
- Create: `server/src/import/cells.ts`, `server/src/import/values.ts`, `server/src/import/csv.ts`, `server/src/import/guess.ts`, `server/test/import-values.test.ts`, `server/test/import-csv.test.ts`, `server/test/import-guess.test.ts`
- Modify: `server/src/export/csv.ts` (`unguarded`, beside `guarded`)
- Test: the three test files

**Interfaces:**
- Consumes: `IMPORT_LIMITS`, `IMPORT_MESSAGES`, `ImportField`, `ColumnMatch`, `NewTable`, `NewFieldKind`, `PROBLEM_COLUMNS`, `matchKey`, `columnName` (Task 0); `isDay` (`shared/src/dates.ts`); `guarded` and `writeCsv` (`server/src/export/csv.ts`), whose reverse the reader is; `checkName` (`server/src/lib/common.ts`) for the names a new table's fields may have; `AppError`.
- Produces:

```ts
// server/src/export/csv.ts (added)
/** The reverse of `guarded`: text that starts with an apostrophe and then a character `guarded` guards is that text without the apostrophe. */
export function unguarded(text: string): string {
  return /^'[=+\-@\t\r]/.test(text) ? text.slice(1) : text;
}

// server/src/import/cells.ts
export type ImportCell = { t: 'text'; v: string } | { t: 'number'; v: string } | { t: 'date'; v: string } | { t: 'bool'; v: boolean } | null;
export interface SheetLine { line: number; cells: ImportCell[] }
/** A file that cannot be imported, in the words that say what to do: `invalid`, 422. */
export const refuse = (message: string): AppError => new AppError('invalid', message);
/** A cell as the first lines show it and the problem file writes it: text as it is, a number as its decimal text, a day as YYYY-MM-DD, Yes or No, nothing as ''. */
export function cellText(cell: ImportCell): string;
/** A cell's text as a value is read from it: `cellText` without white space at either end (as `trim()` removes it), then `unguarded`. */
export function plainText(cell: ImportCell): string;
/** Whether a line holds nothing: every cell empty or text of only white space. */
export function isBlankLine(cells: readonly ImportCell[]): boolean;

// server/src/import/values.ts
/** A cell read as a field's value, or why it cannot be (one of `IMPORT_MESSAGES`' reasons). `note` says what the check page must say. */
export type Read = { ok: true; value: string | boolean | null; note?: 'monthFirst' | 'rounded' } | { ok: false; reason: string };
export function readText(cell: ImportCell): Read;
export function readNumber(cell: ImportCell): Read;
export function readDate(cell: ImportCell): Read;
export function readCheckbox(cell: ImportCell): Read;
export function readChoice(cell: ImportCell, options: readonly string[]): Read;
/** Decimal text rounded to `places` decimal places, half away from zero, by its digits alone; null when it has no more places than that. */
export function roundDecimal(text: string, places: number): string | null;
/** A double as plain decimal text with no exponent, the shortest that names it; null for one that is not finite. */
export function plainDecimal(n: number): string | null;

// server/src/import/csv.ts
/** A CSV file's bytes as text: UTF-8 with or without its mark (the mark dropped); UTF-16 by its mark; Windows-1252 when the bytes are not well-formed UTF-8. */
export function decodeText(bytes: Uint8Array): string;
/** The lines of a CSV text, each numbered from 1 as a spreadsheet numbers them; a line with nothing in it is not given, and keeps its number. */
export function readCsv(text: string): Generator<SheetLine>;

// server/src/import/guess.ts
/** Fed a column's cells, what kind of field the column would best be. */
export class KindGuess {
  add(cell: ImportCell): void;
  kind(): NewFieldKind;
  /** The column's different values in the order met, each in its first spelling, alike ignoring case; null once there are more than 100. */
  choices(): string[] | null;
}
/** Whether a sheet's first line reads as names: it has a cell, and every cell it has is text that is neither a number nor a date. */
export function firstLineIsNames(first: readonly ImportCell[]): boolean;
/** A name for each of `width` columns: the first line's cell when it has text, else `Column A`…; a name met before gets ` 2`, ` 3`…; each cut to 80 characters. */
export function namedColumns(first: readonly ImportCell[] | null, width: number): string[];
/** For each column, the field it most likely goes into, or none: first by name (`matchKey`), each field once, a problem file's two columns never; then, for a column still without one, by name with one unit in round brackets at the end set aside on either side or both (`Gross`, `Gross (lb)`, `Gross (kg)`; only when something is left before it), when exactly one free field is left that way (an exact name always wins, two candidates give none); then a number, date or checkbox column to the one field of its kind still free, when it is also the one such column still free. */
export function proposeMatch(columns: readonly string[], kinds: readonly NewFieldKind[], fields: readonly ImportField[]): ColumnMatch[];
/** A new table as first offered: named by the file's name without its extension (`Imported table` when nothing usable is left), a field for each column by its name and guessed kind, a problem file's two columns skipped. */
export function proposeNewTable(fileName: string, columns: readonly string[], kinds: readonly NewFieldKind[]): NewTable;
```

- **Text.** `readText` is `plainText`, null when that is empty. A number cell is its decimal text, a day `YYYY-MM-DD`, yes or no `Yes` or `No`.
- **Numbers.** From `plainText`: an apostrophe before a digit or a minus is dropped (the export writes a long number so); then, in this order, an optional minus (`-` or U+2212) or a pair of brackets around everything (which is a minus), one currency sign (`$`, `€`, `£`, `¥`) before the digits (on either side of the minus) or after them, digits with an optional decimal point, and an optional `%` at the end; white space between the sign, the currency sign, the digits and the `%` is allowed. The digits before the point may be grouped by commas, and then every group after the first has exactly three digits. `.5` is `0.5` and `5.` is `5`; leading zeros stay out of the value (`007` is `7`), and `-0` is `0`. More than 15 digits before the point is `numberTooLong`. More than 6 after it is rounded to 6 by `roundDecimal` with the note `rounded`. Anything else is `notNumber`: `1,25`, `1.234,56`, `12 345`, `1e5`, `--5`. A number cell is its text, rounded the same way; a day or a yes/no cell is `notNumber`. An empty cell is null.
- **Dates.** A day cell is its day. From `plainText`, three forms, each with a year of four digits: `YYYY-MM-DD` or `YYYY/MM/DD`, alone or followed by `T` or a space and a time (the time is dropped; nothing is shifted by a zone); month, day, year in digits with `/` or `-` between, alone or followed by a space and a time, always month first, with the note `monthFirst`; and a month by its English name or its first three letters (a dot after it allowed), as `3 Oct 2025`, `3-Oct-2025`, `Oct 3, 2025` or `October 3 2025`. A year of two digits in the second or third form is `twoDigitYear`. A digits date whose first number is over 12 while its second is not, and which would be a real day the other way round, is `notMonthFirst`; it is never read the other way round. Whatever the form, the result must be a real day (`isDay`: years 1 to 9999); otherwise, and for anything else (a number cell among them), `notDate`. An empty cell is null.
- **Checkboxes.** Ignoring case: `yes`, `y`, `true`, `x`, `1` are yes; `no`, `n`, `false`, `0` and an empty cell are no; a yes/no cell is itself; a number cell of `1` or `0` likewise; anything else is `notYesNo`.
- **Choices.** `plainText` equal to a choice ignoring case is that choice as the field spells it; empty is null; anything else is `notChoice`. Nothing is added to a field's choices.
- **CSV.** `readCsv` is the reverse of `writeCsv`: cells are split by the separator, a cell that starts with `"` runs to its closing `"` with `""` read as one quote and may hold separators and line breaks, and a `"` anywhere else in a cell is an ordinary character; a line ends at CRLF, LF or CR; the last line needs no line end. The separator is the one a first line `sep=<character>` names (the line itself is then not a line of the sheet), else, of comma, semicolon and tab, one that gives the same number of cells, more than one, on more than half of the first ten lines that are not empty (quoted cells read as cells): the one that does so on the most lines, the comma before the others among equals, and the comma when none does. A quoted cell that has not closed by the end of the text is `refuse(IMPORT_MESSAGES.unreadable)`. Nothing is unguarded here: the cells are the file's; `plainText` unguards when a value is read.
- **Guessing a kind**, from the cells that are not empty, in this order: `date` when every one reads as a date; `number` when every one reads as a number and none is text that starts with `0` followed by another digit (a ticket or a zip code); `checkbox` when every one reads as yes or no and at least one is a word, not `1` or `0`; `choice` when there are at most `IMPORT_LIMITS.choiceValues` different values and at least twice as many cells as values; else `text`. A column with no cells is `text`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/import-values.test.ts
import { IMPORT_MESSAGES as M } from '@shortline/shared/import';
import { guarded, unguarded } from '../src/export/csv.js';
import { cellText, isBlankLine, plainText, type ImportCell } from '../src/import/cells.js';
import { plainDecimal, readCheckbox, readChoice, readDate, readNumber, readText, roundDecimal } from '../src/import/values.js';

const text = (v: string): ImportCell => ({ t: 'text', v });
const ok = (value: string | boolean | null, note?: 'monthFirst' | 'rounded') => (note ? { ok: true, value, note } : { ok: true, value });
const no = (reason: string) => ({ ok: false, reason });

test('text is unguarded: what the export guarded comes back as it was, and nothing else loses an apostrophe', () => {
  for (const v of ['=HYPERLINK("http://example.com","Click")', '+1 509 555 0100', '-120', '@home', '\tindented', 'plain', "'tis", '']) {
    expect(unguarded(guarded(v))).toBe(v);
  }
  expect(readText(text("  '=1+1 "))).toEqual(ok('=1+1'));
  expect(readText(text("'tis the season"))).toEqual(ok("'tis the season"));
  expect(readText(text('  T-1001\t'))).toEqual(ok('T-1001'));
  expect([readText(text('   ')), readText(null)]).toEqual([ok(null), ok(null)]);
  expect([readText({ t: 'number', v: '10432' }), readText({ t: 'date', v: '2025-10-03' }), readText({ t: 'bool', v: true })]).toEqual([ok('10432'), ok('2025-10-03'), ok('Yes')]);
  expect([cellText({ t: 'bool', v: false }), cellText(null), cellText(text(' x ')), plainText(text(" '-5 "))]).toEqual(['No', '', ' x ', '-5']);
  expect([isBlankLine([null, text('  ')]), isBlankLine([null, { t: 'number', v: '0' }]), isBlankLine([])]).toEqual([true, false, true]);
});

test('numbers: separators, brackets, signs and percent are read; more than 6 decimal places are rounded by their digits; anything else is a problem', () => {
  const read: [string, string][] = [
    ['1250.5', '1250.5'], [' 1,250.50 ', '1250.50'], ['(1,250.50)', '-1250.50'], ['-$1,250', '-1250'], ['$-1,250', '-1250'], ['$ 1250', '1250'], ['1250 $', '1250'],
    ['€12', '12'], ['15%', '15'], ['15 %', '15'], ['.5', '0.5'], ['5.', '5'], ['-0', '0'], ['007', '7'], ['0', '0'], ['−120', '-120'], ["'-120", '-120'],
    ['123,456,789,012,345', '123456789012345'], ['1,234,567.891', '1234567.891'], ['($5)', '-5'],
  ];
  for (const [typed, value] of read) expect([typed, readNumber(text(typed))]).toEqual([typed, ok(value)]);
  for (const typed of ['1,25', '1.234,56', '12 345', '1e5', '--5', '1.2.3', 'heavy', '(5', '5)', '$', '%', '1,2345', ',123', '-', '5-', '$$5', 'N/A']) {
    expect([typed, readNumber(text(typed))]).toEqual([typed, no(M.notNumber)]);
  }
  for (const typed of ['1234567890123456', "'12345678901234567890", '1,234,567,890,123,456.5']) expect([typed, readNumber(text(typed))]).toEqual([typed, no(M.numberTooLong)]);
  expect(readNumber(text('0.1234567'))).toEqual(ok('0.123457', 'rounded'));
  expect(readNumber(text('0.9999995'))).toEqual(ok('1', 'rounded'));
  expect(readNumber(text('-2.0000005'))).toEqual(ok('-2.000001', 'rounded'));
  expect(readNumber(text('-0.0000004'))).toEqual(ok('0', 'rounded'));
  expect(readNumber(text('999999999999999.9999995'))).toEqual(no(M.numberTooLong));
  expect(readNumber(text('26543.333333333332'))).toEqual(ok('26543.333333', 'rounded'));
  expect([roundDecimal('1.5', 6), roundDecimal('1.2345675', 6), roundDecimal('-1.2345665', 6), roundDecimal('9.9999999', 2)]).toEqual([null, '1.234568', '-1.234567', '10']);
  // A number cell is its text; a day and a yes/no are not numbers; nothing is nothing.
  expect([readNumber({ t: 'number', v: '80000.1' }), readNumber({ t: 'number', v: '0.00000015' }), readNumber(null), readNumber(text(' '))])
    .toEqual([ok('80000.1'), ok('0', 'rounded'), ok(null), ok(null)]);
  expect([readNumber({ t: 'date', v: '2025-10-03' }), readNumber({ t: 'bool', v: true })]).toEqual([no(M.notNumber), no(M.notNumber)]);
  // A spreadsheet's doubles are named by their shortest decimal text, never with an exponent.
  expect([80000.100000000006, 1.5e-7, 1e21, 123456789012345680000, -0, 0.1 + 0.2, 5e-324].map(plainDecimal))
    .toEqual(['80000.1', '0.00000015', '1000000000000000000000', '123456789012345680000', '0', '0.30000000000000004', `0.${'0'.repeat(323)}5`]);
  expect([plainDecimal(NaN), plainDecimal(Infinity)]).toEqual([null, null]);
});

test('dates: ISO, month first, month names; a year of two digits, a day that is none, and a date written day first are each a problem in their own words', () => {
  const day = '2025-10-03';
  for (const typed of ['2025-10-03', '2025/10/03', '2025-10-03T14:30:00Z', '2025-10-03 14:30', '2025-10-03T00:00:00.000-07:00']) expect([typed, readDate(text(typed))]).toEqual([typed, ok(day)]);
  for (const typed of ['10/3/2025', '10/03/2025', '10-3-2025', '10/3/2025 2:30 PM', '10/3/2025 14:30:00']) expect([typed, readDate(text(typed))]).toEqual([typed, ok(day, 'monthFirst')]);
  expect(readDate(text('03/04/2025'))).toEqual(ok('2025-03-04', 'monthFirst'));
  expect(readDate(text('12/31/2025'))).toEqual(ok('2025-12-31', 'monthFirst'));
  for (const typed of ['3 Oct 2025', '03 October 2025', '3-Oct-2025', 'Oct 3, 2025', 'October 3 2025', 'Oct. 3, 2025', 'oct 3 2025', '3 OCT 2025']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, ok(day)]);
  }
  expect(readDate(text('2/29/2024'))).toEqual(ok('2024-02-29', 'monthFirst'));
  for (const typed of ['13/45/2025', '2/30/2025', '2/29/2025', '2025-13-01', '0000-01-01', '10.03.2025', 'yesterday', '45933', '10/3', 'Octember 3 2025', '32 Oct 2025', '2025-10-3x']) {
    expect([typed, readDate(text(typed))]).toEqual([typed, no(M.notDate)]);
  }
  for (const typed of ['10/3/25', '3-Oct-25', 'Oct 3, 25', '10-03-25']) expect([typed, readDate(text(typed))]).toEqual([typed, no(M.twoDigitYear)]);
  for (const typed of ['25/12/2025', '13/1/2025', '31-12-2025']) expect([typed, readDate(text(typed))]).toEqual([typed, no(M.notMonthFirst)]);
  expect([readDate({ t: 'date', v: day }), readDate(null), readDate(text('  '))]).toEqual([ok(day), ok(null), ok(null)]);
  expect([readDate({ t: 'number', v: '45933' }), readDate({ t: 'bool', v: true }), readDate({ t: 'date', v: '10000-01-01' })]).toEqual([no(M.notDate), no(M.notDate), no(M.notDate)]);
});

test('checkboxes and choices: the words an office uses for yes and no; a choice by its name whatever its capitals, and never a new one', () => {
  for (const typed of ['yes', 'Y', 'TRUE', 'x', 'X', '1', ' Yes ']) expect([typed, readCheckbox(text(typed))]).toEqual([typed, ok(true)]);
  for (const typed of ['no', 'N', 'False', '0', '', '  ']) expect([typed, readCheckbox(text(typed))]).toEqual([typed, ok(false)]);
  for (const typed of ['maybe', '2', 'yes please', '-']) expect([typed, readCheckbox(text(typed))]).toEqual([typed, no(M.notYesNo)]);
  expect([readCheckbox(null), readCheckbox({ t: 'bool', v: true }), readCheckbox({ t: 'number', v: '1' }), readCheckbox({ t: 'number', v: '0' })]).toEqual([ok(false), ok(true), ok(true), ok(false)]);
  expect([readCheckbox({ t: 'number', v: '2' }), readCheckbox({ t: 'date', v: '2025-10-03' })]).toEqual([no(M.notYesNo), no(M.notYesNo)]);
  const options = ['Open', 'Waiting', 'Done'];
  expect([readChoice(text('open'), options), readChoice(text(' DONE '), options), readChoice(text(''), options), readChoice(null, options)])
    .toEqual([ok('Open'), ok('Done'), ok(null), ok(null)]);
  expect([readChoice(text('Opne'), options), readChoice(text('Open, Done'), options), readChoice({ t: 'number', v: '1' }, options)]).toEqual([no(M.notChoice), no(M.notChoice), no(M.notChoice)]);
  expect(readChoice({ t: 'number', v: '2' }, ['1', '2'])).toEqual(ok('2'));
});
```

```ts
// server/test/import-csv.test.ts
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { writeCsv } from '../src/export/csv.js';
import type { ExportCell } from '../src/export/rows.js';
import { cellText, plainText } from '../src/import/cells.js';
import { decodeText, readCsv } from '../src/import/csv.js';

const lines = (text: string) => [...readCsv(text)].map((l) => [l.line, ...l.cells.map(cellText)]);
/** What `run` throws; null when it throws nothing. */
const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (err) {
    return err;
  }
  return null;
};

test('a CSV file is read as it is written: separators, quoted cells with separators, quotes and line breaks, and any line end', () => {
  expect(lines('Ticket,Date,Net\r\nT-1,2025-10-03,50000\r\nT-2,,49000\r\n')).toEqual([[1, 'Ticket', 'Date', 'Net'], [2, 'T-1', '2025-10-03', '50000'], [3, 'T-2', '', '49000']]);
  expect(lines('a,"b, with a comma","he said ""no""","two\nlines"\nlast,line,without,end')).toEqual([[1, 'a', 'b, with a comma', 'he said "no"', 'two\nlines'], [2, 'last', 'line', 'without', 'end']]);
  expect(lines('a,b\rc,d\r')).toEqual([[1, 'a', 'b'], [2, 'c', 'd']]);
  // A quote that does not open a cell is an ordinary character; spaces around a cell are the cell's.
  expect(lines('6" pipe, 5\' 2" tall\n')).toEqual([[1, '6" pipe', ' 5\' 2" tall']]);
  // A line with nothing in it is not a line of records, and the lines after it keep their numbers.
  expect(lines('a,b\n\n , \nc,d\n\n')).toEqual([[1, 'a', 'b'], [4, 'c', 'd']]);
  expect(lines('')).toEqual([]);
  expect(readCsv('a\n').next().value).toEqual({ line: 1, cells: [{ t: 'text', v: 'a' }] });
});

test('the separator is found from the first lines: semicolons and tabs as other programs write them, and a sep= line when there is one', () => {
  expect(lines('Ticket;Net;Notes\nT-1;50,5;"a;b"\n')).toEqual([[1, 'Ticket', 'Net', 'Notes'], [2, 'T-1', '50,5', 'a;b']]);
  expect(lines('Ticket\tNet\nT-1\t1,250\n')).toEqual([[1, 'Ticket', 'Net'], [2, 'T-1', '1,250']]);
  expect(lines('sep=;\nTicket;Net\nT-1;5\n')).toEqual([[1, 'Ticket', 'Net'], [2, 'T-1', '5']]);
  expect(lines('sep=,\r\nTicket,Net\r\n')).toEqual([[1, 'Ticket', 'Net']]);
  // One column, and text that holds the other separators: a comma file stays a comma file.
  expect(lines('Notes\nwet; docked\nlate\n')).toEqual([[1, 'Notes'], [2, 'wet; docked'], [3, 'late']]);
  expect(lines('Name,Note\n"Smith; Jones",ok\nA;B;C,x\n')).toEqual([[1, 'Name', 'Note'], [2, 'Smith; Jones', 'ok'], [3, 'A;B;C', 'x']]);
});

test('a quoted cell that never closes is refused, not read as one cell to the end of the file', () => {
  expect(thrown(() => lines('Ticket,Notes\nT-1,"never closed\nT-2,x\n'))).toMatchObject({ code: 'invalid', message: IMPORT_MESSAGES.unreadable });
  expect(thrown(() => lines('Ticket,Notes\nT-1,"closed"\n'))).toBeNull();
});

test('bytes become text by what they are: UTF-8 with or without its mark, UTF-16 by its mark, and a Windows code page when they are not UTF-8', () => {
  const utf8 = Buffer.from('Café,“quoted”,\u{1F69C}\n', 'utf8');
  expect(decodeText(utf8)).toBe('Café,“quoted”,\u{1F69C}\n');
  expect(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]))).toBe('Café,“quoted”,\u{1F69C}\n');
  const utf16 = Buffer.from('﻿Café\tNet\n', 'utf16le');
  expect(decodeText(utf16)).toBe('Café\tNet\n');
  expect(decodeText(Buffer.from(utf16).swap16())).toBe('Café\tNet\n');
  expect(decodeText(Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x93, 0x71, 0x94, 0x2c, 0x80, 0x35]))).toBe('Café,“q”,€5');
  expect(decodeText(new Uint8Array(0))).toBe('');
});

test('what the export wrote, the import reads back: every cell of a report file, its guards undone when its values are read', async () => {
  const out = new PassThrough();
  const rows: ExportCell[][] = [
    [{ t: 'text', v: '=HYPERLINK("http://example.com","Click")' }, { t: 'number', v: '-120.5' }, { t: 'date', v: '2025-10-03' }, { t: 'empty' }, { t: 'digits', v: '12345678901234567890' }],
    [{ t: 'text', v: 'two\r\nlines, "quoted"' }, { t: 'number', v: '80000.1' }, { t: 'empty' }, { t: 'text', v: '-dash' }, { t: 'text', v: ' =kept' }],
  ];
  const [, bytes] = await Promise.all([writeCsv(['=Notes', 'Tare', 'Date', 'Blank', 'Long'], rows, out), buffer(out)]);
  const read = [...readCsv(decodeText(bytes))];
  expect(read.map((l) => l.line)).toEqual([1, 2, 3]);
  expect(read.map((l) => l.cells.map(plainText))).toEqual([
    ['=Notes', 'Tare', 'Date', 'Blank', 'Long'],
    ['=HYPERLINK("http://example.com","Click")', '-120.5', '2025-10-03', '', "'12345678901234567890"],
    ['two\r\nlines, "quoted"', '80000.1', '', '-dash', '=kept'],
  ]);
});
```

```ts
// server/test/import-guess.test.ts
import type { ImportField } from '@shortline/shared/import';
import type { ImportCell } from '../src/import/cells.js';
import { KindGuess, firstLineIsNames, namedColumns, proposeMatch, proposeNewTable } from '../src/import/guess.js';

const text = (v: string): ImportCell => ({ t: 'text', v });
const guess = (values: (string | ImportCell)[]) => {
  const g = new KindGuess();
  for (const v of values) g.add(typeof v === 'string' ? text(v) : v);
  return g;
};
const field = (name: string, type: ImportField['type'], extra: Partial<ImportField> = {}): ImportField =>
  ({ id: `f_${name.toLowerCase().replaceAll(' ', '_')}`, name, type, required: false, options: null, link: null, ...extra });

test('a column\'s kind is guessed from all its values: a date, a number, a checkbox, a choice list or text', () => {
  expect(guess(['10/3/2025', '2025-10-04', '', '3 Oct 2025']).kind()).toBe('date');
  expect(guess(['1,250.50', '(40)', '$12', '']).kind()).toBe('number');
  expect(guess([{ t: 'number', v: '5' }, { t: 'number', v: '6.5' }]).kind()).toBe('number');
  expect(guess([{ t: 'date', v: '2025-10-03' }, null]).kind()).toBe('date');
  // A ticket or a zip code is text although every character is a digit; 1 and 0 alone are numbers, not ticks.
  expect(guess(['00123', '00124']).kind()).toBe('text');
  expect(guess(['98857', '99344', '98857']).kind()).toBe('number');
  expect(guess(['1', '0', '1', '1']).kind()).toBe('number');
  expect(guess(['yes', 'no', '', 'Y']).kind()).toBe('checkbox');
  expect(guess(['x', '', 'x', '1']).kind()).toBe('checkbox');
  expect(guess([{ t: 'bool', v: true }, { t: 'bool', v: false }]).kind()).toBe('checkbox');
  expect(guess(['Open', 'Done', 'open', 'Waiting', 'Done', 'Open']).kind()).toBe('choice');
  expect(guess(['Open', 'Done', 'open', 'Waiting', 'Done', 'Open']).choices()).toEqual(['Open', 'Done', 'Waiting']);
  expect(guess(['T-1', 'T-2', 'T-3', 'T-4']).kind()).toBe('text');
  expect(guess(Array.from({ length: 40 }, (_, i) => `Crop ${i % 13}`)).kind()).toBe('text');
  expect(guess(Array.from({ length: 40 }, (_, i) => `Crop ${i % 12}`)).kind()).toBe('choice');
  expect(guess(['10/3/2025', 'soon']).kind()).toBe('text');
  expect(guess([]).kind()).toBe('text');
  expect(guess([null, '  ']).kind()).toBe('text');
  expect(guess(Array.from({ length: 101 }, (_, i) => `v${i}`)).choices()).toBeNull();
  expect(guess(Array.from({ length: 100 }, (_, i) => `v${i}`)).choices()).toHaveLength(100);
});

test('a first line of text is names; a number or a day in it means the sheet starts with records; columns without a name get their letter', () => {
  expect(firstLineIsNames([text('Ticket'), text('Date'), null, text('Net (lb)')])).toBe(true);
  expect(firstLineIsNames([text('T-1001'), text('10/3/2025'), text('50120')])).toBe(false);
  expect(firstLineIsNames([text('T-1001'), { t: 'number', v: '5' }])).toBe(false);
  expect(firstLineIsNames([null, text(' ')])).toBe(false);
  expect(namedColumns([text(' Ticket '), null, text('Ticket'), text('ticket'), text('x'.repeat(90))], 6))
    .toEqual(['Ticket', 'Column B', 'Ticket 2', 'ticket 3', 'x'.repeat(80), 'Column F']);
  expect(namedColumns(null, 3)).toEqual(['Column A', 'Column B', 'Column C']);
});

test('columns are matched to fields by name whatever the capitals, spaces and punctuation, each field once; then a lone date, number or checkbox column to the lone field of its kind', () => {
  const fields = [field('Ticket', 'text'), field('Date', 'date'), field('Farm unit', 'link'), field('Truck', 'link'), field('Gross', 'number'), field('Tare', 'number'),
    field('Notes', 'text'), field('Paid', 'checkbox'), field('What to fix', 'text')];
  const columns = ['What to fix', 'Line in file', 'Ticket #', 'DATE', 'Farm Unit', 'truck', 'Gross', 'tare', 'Net', 'Settled', 'gross'];
  const kinds = ['text', 'number', 'text', 'date', 'choice', 'choice', 'number', 'number', 'number', 'checkbox', 'number'] as const;
  expect(proposeMatch(columns, kinds, fields).map((m) => [columns[m.column], m.fieldId, m.by])).toEqual([
    ['What to fix', null, null], ['Line in file', null, null], ['Ticket #', 'f_ticket', null], ['DATE', 'f_date', null], ['Farm Unit', 'f_farm_unit', null],
    ['truck', 'f_truck', null], ['Gross', 'f_gross', null], ['tare', 'f_tare', null], ['Net', null, null], ['Settled', 'f_paid', null], ['gross', null, null]]);
  // Two date columns for one date field left: neither is guessed.
  expect(proposeMatch(['Hauled', 'Paid on'], ['date', 'date'], [field('Date', 'date')]).map((m) => m.fieldId)).toEqual([null, null]);
  expect(proposeMatch(['Hauled', 'Weight'], ['date', 'number'], [field('Date', 'date'), field('Gross', 'number'), field('Tare', 'number')]).map((m) => m.fieldId)).toEqual(['f_date', null]);
  expect(proposeMatch([], [], fields)).toEqual([]);
});

test('a new table is offered under the file\'s name, a field for each column with its guessed kind, names made usable and different', () => {
  expect(proposeNewTable('Deliveries 2025.xlsx', ['Ticket', 'Date', 'Ticket', '', 'What to fix'], ['text', 'date', 'number', 'choice', 'text'])).toEqual({
    name: 'Deliveries 2025',
    fields: [
      { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Date', kind: 'date' }, { column: 2, skip: false, name: 'Ticket 2', kind: 'number' },
      { column: 3, skip: false, name: 'Column D', kind: 'choice' }, { column: 4, skip: true, name: 'What to fix', kind: 'text' }] });
  expect(proposeNewTable('.csv', ['a'], ['text']).name).toBe('Imported table');
  expect(proposeNewTable(`${'x'.repeat(120)}.csv`, ['a'], ['text']).name).toBe('x'.repeat(80));
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- import-values import-csv import-guess`
Expected: FAIL, cannot find module `../src/import/cells.js`.

- [ ] **Step 3: Write `unguarded`, `cells.ts`, `values.ts`, `csv.ts` and `guess.ts`**

`decodeText` tries `new TextDecoder('utf-8', { fatal: true })` and falls back to `new TextDecoder('windows-1252')`; a UTF-16 mark chooses `utf-16le` or `utf-16be`. `plainDecimal` starts from `String(n)` and moves the point by the exponent, so no digit is worked out. `roundDecimal` adds one to the last kept digit by carrying through the digits.

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `server/test/export-files.test.ts` is unchanged: `guarded` is as it was.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a file's cells are read as text, numbers, dates, ticks and choices, a CSV file is read as the export writes one, and a column's kind and field are guessed"
```

---

### Task 8: Reading an `.xlsx` file

**Lane:** S.

**Files:**
- Create: `server/src/import/zipRead.ts`, `server/src/import/xml.ts`, `server/src/import/xlsx.ts`, `server/src/import/sheet.ts`, `server/test/sheets.ts` (workbooks and CSV files made for tests), `server/test/import-xlsx.test.ts`
- Test: `server/test/import-xlsx.test.ts`

**Interfaces:**
- Consumes: `ImportCell`, `SheetLine`, `refuse` (Task 7); `plainDecimal`, `decodeText`, `readCsv` (Task 7); `IMPORT_LIMITS`, `IMPORT_MESSAGES`; `crc32`, `createInflateRaw` (`node:zlib`); the export's `writeXlsx` and `ZipWriter` (in the tests, to make workbooks); `FileStore` (`server/src/files/store.ts`).
- Produces:

```ts
// server/src/import/zipRead.ts
/** A zip file held whole in memory, read by its directory. Only what a workbook needs: entries stored or deflated, no ZIP64 records, no encryption, one disk. */
export class ZipFile {
  /** Reads the directory at the end of the bytes. Refuses (`IMPORT_MESSAGES.unreadable`) bytes with no directory, a directory that points outside them, ZIP64 markers and more than 10,000 entries. */
  static open(bytes: Buffer): ZipFile;
  has(name: string): boolean;
  /**
   * The entry's content, inflated a piece at a time as it is asked for. More than `maxBytes` of content throws `over()`,
   * whatever size the directory claims; an entry that is encrypted or packed some other way, bytes that do not inflate,
   * and content whose checksum is not the directory's are `IMPORT_MESSAGES.unreadable`.
   */
  read(name: string, maxBytes: number, over: () => Error): AsyncGenerator<Buffer>;
  /** The whole entry as UTF-8 text. */
  text(name: string, maxBytes: number, over: () => Error): Promise<string>;
}

// server/src/import/xml.ts
export type XmlEvent =
  | { t: 'open'; name: string; attrs: Record<string, string>; empty: boolean }   // `empty`: written `<a/>`; no close follows
  | { t: 'close'; name: string }
  | { t: 'text'; text: string };
/**
 * XML text, fed in pieces, as its elements and text in order. Element and attribute names lose their prefix (`x:row`
 * is `row`). The five named entities and numeric ones are read; CDATA is text; comments and processing instructions
 * are passed over. Refused (`IMPORT_MESSAGES.unreadable`): a `<!DOCTYPE` (so no entity is ever defined by the file), an
 * entity it does not know, a tag longer than 65,536 characters, text of one element longer than `maxText`, and text
 * that ends inside a tag.
 */
export class XmlScanner {
  constructor(maxText: number);
  push(chunk: string): XmlEvent[];
  end(): XmlEvent[];
}

// server/src/import/xlsx.ts
export type WorkbookLimits = Pick<typeof IMPORT_LIMITS, 'maxSheetBytes' | 'maxStringsBytes' | 'maxPartBytes' | 'maxCellChars' | 'maxSheets'>;
/** A workbook's sheet names, and the lines of one of them read as the sheet inflates. `limits` is `IMPORT_LIMITS` unless a test gives smaller ones. */
export function openWorkbook(bytes: Buffer, limits?: WorkbookLimits): Promise<OpenSheet>;

// server/src/import/sheet.ts
export interface OpenSheet { sheets: string[]; lines(sheet: number): AsyncGenerator<SheetLine> }
/** A file's bytes opened as what `format` says: a CSV file has no sheets (`[]`) and `lines(0)` is its lines. */
export function openBytes(bytes: Buffer, format: ImportFormat): Promise<OpenSheet>;
/** A stored import file, read whole into memory (it is at most `IMPORT_LIMITS.maxFileBytes`) and opened; a file that is not there is `not_found` with `IMPORT_MESSAGES.gone`. */
export function openSheet(files: FileStore, key: string, format: ImportFormat): Promise<OpenSheet>;
```

- **The parts read**, each by name from the zip: `xl/workbook.xml` (the `sheet` elements in order: `name` and `id`; `workbookPr`'s `date1904`); `xl/_rels/workbook.xml.rels` (each `Relationship`'s `Id`, `Type` and `Target`; a target is a path under `xl/` unless it starts with `/`); the shared text and the styles, by the relationships whose type ends `/sharedStrings` and `/styles`, when there are any; and, only when its lines are asked for, the chosen sheet's part. The three small parts are held to `maxPartBytes` each (over it: `unreadable`), the shared text to `maxStringsBytes` (over it: `tooMuchText`), the sheet to `maxSheetBytes` (over it: `tooManyLines`). A workbook with no sheet, more than `maxSheets` sheets, or a sheet whose part is missing is `unreadable`.
- **Shared text**: one string for each `si`: the text of its `t` elements, its own and those of its `r` runs, in order; what is inside `rPh` and `phoneticPr` is left out. `_xHHHH_` is the character of that code, the reverse of what `xmlText` writes.
- **Styles**: for each `xf` of `cellXfs`, in order, whether its number format is a date's: the built-in ids 14 to 22, 27 to 36, 45 to 47 and 50 to 58, or a `numFmt` whose `formatCode`, with its quoted text, its backslash-escaped characters and its bracketed parts taken out, holds `y`, `d`, `m`, `h` or `s` (in either case) and no `General`. A code with `[h]`, `[m]` or `[s]` (a length of time) is not a date's.
- **Cells** (`c`): the column is the letters of `r` (the next column when `r` is missing); the line is the row's `r` (the next line when missing). By `t`: `s` is the shared text of index `v`; `inlineStr` the text of `is` (read as an `si`); `str` the text of `v`; `b` yes for `1`; `e` the text of `v` (`#DIV/0!` is then text, and a number field refuses it in its own words); `d` the day of an ISO date in `v`; `n` or no `t` a number. A number in a date's style is a day: the whole part of `v` counted from 1899-12-30 (from 1904-01-01 when the workbook says `date1904`), when that is 1900-03-01 or later and before the year 10000; before that (a time of day alone among them) and after it, it stays a number, as the export writes a day before 1900-03-01 as text. Any other number is `plainDecimal(Number(v))`; a `v` that is no number is text. A cell with no `v` and no `is` is nothing. A formula's cell is the value kept with it.
- A column past 16,384 or a line past 1,048,576 is `unreadable`. A line is given when it has at least one cell that is not nothing; lines are given in the order of the file, which a spreadsheet writes in line order.
- `openSheet` reads the stored bytes to a `Buffer`, at most `IMPORT_LIMITS.maxFileBytes` (more is a damaged store: `unreadable`), then `openBytes`. For CSV: `readCsv(decodeText(bytes))`.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/sheets.ts
// Spreadsheet files made for tests: a workbook as the export writes one, a workbook of any parts as other programs
// write them, and CSV text.
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import type { ExportCell } from '../src/export/rows.js';
import { writeXlsx } from '../src/export/xlsx.js';
import { ZipWriter } from '../src/export/zip.js';

export const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A workbook with one sheet, written by the export's own writer. */
export async function exported(header: string[], rows: ExportCell[][]): Promise<Buffer> {
  const out = new PassThrough();
  const [, bytes] = await Promise.all([writeXlsx(header, rows, out), buffer(out)]);
  return bytes;
}

/** A zip of these parts, by name. */
export async function zipOf(parts: Record<string, string | Buffer>): Promise<Buffer> {
  const out = new PassThrough();
  const zip = new ZipWriter(out);
  const written = (async () => {
    for (const [name, content] of Object.entries(parts)) await zip.file(name, [content]);
    await zip.end();
  })();
  const [, bytes] = await Promise.all([written, buffer(out)]);
  return bytes;
}

export interface BookOptions { sheets: Record<string, string>; strings?: string[]; styles?: string; date1904?: boolean; extra?: Record<string, string | Buffer> }

/** A workbook as a spreadsheet program writes one: `sheets` by name, each the XML of its `sheetData`'s rows; `strings` the `si` elements of the shared text; `styles` the inside of `styleSheet`. */
export function workbook(o: BookOptions): Promise<Buffer> {
  const names = Object.keys(o.sheets);
  const parts: Record<string, string | Buffer> = {
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL}">${o.date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets>`
      + names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PKG}">`
      + names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rIdS" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rIdT" Type="${REL}/styles" Target="/xl/styles.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${MAIN}">${(o.strings ?? []).join('')}</sst>`,
    'xl/styles.xml': `<styleSheet xmlns="${MAIN}">${o.styles ?? ''}</styleSheet>`,
  };
  names.forEach((n, i) => { parts[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns="${MAIN}"><sheetData>${o.sheets[n]}</sheetData></worksheet>`; });
  return zipOf({ ...parts, ...o.extra });
}

/** CSV text of a header and lines, each cell written plainly (the tests' cells hold no comma, quote or line break unless they quote it themselves). */
export const csvOf = (header: string[], rows: string[][]): Buffer => Buffer.from([header, ...rows].map((r) => r.join(',')).join('\r\n') + '\r\n', 'utf8');
```

```ts
// server/test/import-xlsx.test.ts
import { crc32 } from 'node:zlib';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M } from '@shortline/shared/import';
import type { ExportCell } from '../src/export/rows.js';
import { cellText, type SheetLine } from '../src/import/cells.js';
import { openBytes } from '../src/import/sheet.js';
import { XmlScanner, type XmlEvent } from '../src/import/xml.js';
import { openWorkbook, type WorkbookLimits } from '../src/import/xlsx.js';
import { ZipFile } from '../src/import/zipRead.js';
import { csvOf, exported, MAIN, workbook, zipOf } from './sheets.js';

const all = async (lines: AsyncGenerator<SheetLine>) => {
  const out: SheetLine[] = [];
  for await (const line of lines) out.push(line);
  return out;
};
const refusal = (message: string) => ({ code: 'invalid', message });
/** A workbook of one sheet named S whose part is exactly `part`; with null the part is left out. */
const bare = (part: string | null) => zipOf({
  'xl/workbook.xml': `<workbook xmlns="${MAIN}"><sheets><sheet name="S" sheetId="1" id="r1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="worksheets/s.xml"/></Relationships>',
  ...(part === null ? {} : { 'xl/worksheets/s.xml': part }),
});
const SMALL: WorkbookLimits = { ...IMPORT_LIMITS, maxSheetBytes: 4096, maxStringsBytes: 2048, maxPartBytes: 4096, maxCellChars: 100, maxSheets: 3 };

test('what the export wrote, the import reads back: text, numbers as their digits, days, long numbers kept as text, and nothing where there was nothing', async () => {
  const rows: ExportCell[][] = [
    [{ t: 'text', v: 'T-1 <&> "quoted"' }, { t: 'number', v: '80000.1' }, { t: 'date', v: '2025-10-03' }, { t: 'empty' }, { t: 'digits', v: '12345678901234567890' }],
    [{ t: 'text', v: '=HYPERLINK("x")' }, { t: 'number', v: '-0.000001' }, { t: 'date', v: '1899-12-31' }, { t: 'text', v: 'tab\there _x0041_' }, { t: 'empty' }],
  ];
  const book = await openWorkbook(await exported(['Ticket', 'Gross', 'Date', 'Blank', 'Long'], rows));
  expect(book.sheets).toEqual(['Report']);
  expect(await all(book.lines(0))).toEqual([
    { line: 1, cells: ['Ticket', 'Gross', 'Date', 'Blank', 'Long'].map((v) => ({ t: 'text', v })) },
    { line: 2, cells: [{ t: 'text', v: 'T-1 <&> "quoted"' }, { t: 'number', v: '80000.1' }, { t: 'date', v: '2025-10-03' }, null, { t: 'text', v: '12345678901234567890' }] },
    { line: 3, cells: [{ t: 'text', v: '=HYPERLINK("x")' }, { t: 'number', v: '-0.000001' }, { t: 'text', v: '1899-12-31' }, { t: 'text', v: 'tab\there _x0041_' }] },
  ]);
});

test('a workbook as spreadsheet programs write one: shared and rich text, entities, numbers as doubles, ticks, errors, cells and lines left out, a second sheet', async () => {
  const bytes = await workbook({
    strings: ['<si><t>Ticket</t></si>', '<si><r><rPr><b/></rPr><t xml:space="preserve">North </t></r><r><t>40</t></r><rPh><t>ignored</t></rPh></si>',
      '<si><t>Fish &amp; Chips &#169; &#x1F69C; line_x000A_two</t></si>', '<si><t/></si>'],
    sheets: {
      Loads: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Net</t></is></c></row>'
        + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>80000.100000000006</v></c><c r="C2"><v>1.5E-7</v></c><c r="D2" t="b"><v>1</v></c>'
        + '<c r="E2" t="e"><v>#DIV/0!</v></c><c r="F2" t="str"><f>A2&amp;"x"</f><v>North 40x</v></c><c r="G2" t="s"><v>3</v></c><c r="H2"/></row>'
        + '<row r="5"><c t="s"><v>2</v></c><c><v>7</v></c></row><row><c r="C6" t="b"><v>0</v></c></row><row r="9"><c r="A9"/></row>',
      'Second sheet': '<x:row xmlns:x="' + MAIN + '" r="1"><x:c r="B1"><x:v>2</x:v></x:c></x:row>',
    },
  });
  const book = await openWorkbook(bytes);
  expect(book.sheets).toEqual(['Loads', 'Second sheet']);
  expect((await all(book.lines(0))).map((l) => [l.line, ...l.cells.map(cellText)])).toEqual([
    [1, 'Ticket', '', 'Net'],
    [2, 'North 40', '80000.1', '0.00000015', 'Yes', '#DIV/0!', 'North 40x'],
    [5, 'Fish & Chips © \u{1F69C} line\ntwo', '7'],
    [6, '', '', 'No'],
  ]);
  // Text of no characters and a cell with nothing in it are nothing, and nothing at the end of a line is not kept.
  expect((await all(book.lines(0)))[1]!.cells.map((c) => c?.t)).toEqual(['text', 'number', 'number', 'bool', 'text', 'text']);
  expect(await all(book.lines(1))).toEqual([{ line: 1, cells: [null, { t: 'number', v: '2' }] }]);
  await expect(all(book.lines(2))).rejects.toThrow();
});

test('a workbook\'s date cells: a number is a day only in a date\'s format, counted from the workbook\'s own first day, with its time of day dropped and never a day out', async () => {
  const styles = '<numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="[h]:mm"/>'
    + '<numFmt numFmtId="166" formatCode="0.00 &quot;days&quot;"/></numFmts>'
    + '<cellXfs count="6"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="22"/></cellXfs>';
  const cells = (serial: string) => [0, 1, 2, 3, 4, 5].map((s, i) => `<c r="${'ABCDEF'[i]}1" s="${s}"><v>${serial}</v></c>`).join('');
  const row = async (serial: string, date1904 = false) =>
    (await all((await openWorkbook(await workbook({ styles, date1904, sheets: { S: `<row r="1">${cells(serial)}</row>` } }))).lines(0)))[0]!.cells.map(cellText);
  // 45933 is 2025-10-03; with a time of day it is the same day.
  expect(await row('45933')).toEqual(['45933', '2025-10-03', '2025-10-03', '45933', '45933', '2025-10-03']);
  expect(await row('45933.999988426')).toEqual(['45933.999988426', '2025-10-03', '2025-10-03', '45933.999988426', '45933.999988426', '2025-10-03']);
  // 61 is 1900-03-01, the first day a serial number names rightly; 60 and a time of day alone stay numbers.
  expect((await row('61')).slice(1, 3)).toEqual(['1900-03-01', '1900-03-01']);
  expect((await row('60')).slice(1, 3)).toEqual(['60', '60']);
  expect((await row('0.5')).slice(1, 3)).toEqual(['0.5', '0.5']);
  expect((await row('2958465')).slice(1, 3)).toEqual(['9999-12-31', '9999-12-31']);
  expect((await row('2958466')).slice(1, 3)).toEqual(['2958466', '2958466']);
  // A workbook counted from 1904: the same number is four years and a day later.
  expect((await row('44471', true)).slice(1, 3)).toEqual(['2025-10-03', '2025-10-03']);
  const iso = await openWorkbook(await workbook({ sheets: { S: '<row r="1"><c r="A1" t="d"><v>2025-10-03T14:30:00</v></c><c r="B1" t="d"><v>not a day</v></c></row>' } }));
  expect((await all(iso.lines(0)))[0]!.cells).toEqual([{ t: 'date', v: '2025-10-03' }, { t: 'text', v: 'not a day' }]);
});

test('the XML scanner gives elements, attributes and text however the pieces fall, and refuses what could define or hide anything', () => {
  const xml = '<?xml version="1.0"?><!-- note --><a:root xmlns:a="u" n="1 &lt; 2"><b x=\'y"z\'/>t&amp;x<![CDATA[<raw>]]>&#65;</a:root>';
  /** The events with text that came in pieces joined, as a reader joins it. */
  const joined = (events: XmlEvent[]): XmlEvent[] => {
    const out: XmlEvent[] = [];
    for (const e of events) {
      const last = out[out.length - 1];
      if (e.t === 'text' && last?.t === 'text') last.text += e.text;
      else out.push({ ...e });
    }
    return out;
  };
  const whole = new XmlScanner(100);
  const expected: XmlEvent[] = [
    { t: 'open', name: 'root', attrs: { a: 'u', n: '1 < 2' }, empty: false }, { t: 'open', name: 'b', attrs: { x: 'y"z' }, empty: true },
    { t: 'text', text: 't&x<raw>A' }, { t: 'close', name: 'root' }];
  expect(joined([...whole.push(xml), ...whole.end()])).toEqual(expected);
  // One character at a time, the same events.
  const pieces = new XmlScanner(100);
  expect(joined([...Array.from(xml).flatMap((c) => pieces.push(c)), ...pieces.end()])).toEqual(expected);
  const refused = (text: string, max = 100) => {
    let caught: unknown = null;
    try {
      const scanner = new XmlScanner(max);
      scanner.push(text);
      scanner.end();
    } catch (err) {
      caught = err;
    }
    expect([text.slice(0, 20), caught]).toEqual([text.slice(0, 20), expect.objectContaining(refusal(M.unreadable))]);
  };
  refused('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>');
  refused('<a>&nope;</a>');
  refused('<a>&#xFFFFFFFF;</a>');
  refused(`<a>${'x'.repeat(101)}</a>`);
  refused(`<a ${'b'.repeat(70_000)}="1"/>`);
  refused('<a><b');
});

test('a workbook that is not one, or is built to exhaust the reader, is refused in words that say what to do', async () => {
  const sheet = (rows: string) => workbook({ sheets: { S: rows } });
  const lines = async (bytes: Buffer, limits: WorkbookLimits = SMALL) => all((await openWorkbook(bytes, limits)).lines(0));
  // Not a zip; a zip that is no workbook; a workbook cut short; no sheets; too many sheets; a sheet whose part is missing.
  await expect(openWorkbook(Buffer.from('Ticket,Net\nT-1,5\n'))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(await zipOf({ 'word/document.xml': '<w/>' }))).rejects.toMatchObject(refusal(M.unreadable));
  const good = await sheet('<row r="1"><c r="A1"><v>1</v></c></row>');
  await expect(openWorkbook(good.subarray(0, good.length - 30))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(await workbook({ sheets: {} }))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(openWorkbook(await workbook({ sheets: { A: '', B: '', C: '', D: '' } }), SMALL)).rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await bare(null))).rejects.toMatchObject(refusal(M.unreadable));
  expect(await lines(await bare('<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>'))).toEqual([{ line: 1, cells: [{ t: 'number', v: '1' }] }]);

  // A sheet that inflates past its limit, whatever the zip says its size is: stopped while it inflates.
  const big = `<row r="1"><c r="A1" t="inlineStr"><is><t>${'x'.repeat(90)}</t></is></c></row>`.repeat(100);
  await expect(lines(await sheet(big))).rejects.toMatchObject(refusal(M.tooManyLines));
  const lying = await sheet(big);
  const at = lying.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 46;
  lying.writeUInt32LE(10, at + 24);   // the directory's size of the sheet, uncompressed
  await expect(lines(lying)).rejects.toMatchObject(refusal(M.tooManyLines));
  // Shared text past its limit; a small part past its limit.
  await expect(openWorkbook(await workbook({ strings: Array.from({ length: 200 }, (_, i) => `<si><t>text ${i} ${'y'.repeat(20)}</t></si>`), sheets: { S: '' } }), SMALL))
    .rejects.toMatchObject(refusal(M.tooMuchText));
  await expect(openWorkbook(await workbook({ styles: `<x>${'z'.repeat(5000)}</x>`, sheets: { S: '' } }), SMALL)).rejects.toMatchObject(refusal(M.unreadable));
  // One cell longer than a cell may be; a DOCTYPE in a part; a column and a line no sheet has.
  await expect(lines(await sheet(`<row r="1"><c r="A1" t="inlineStr"><is><t>${'x'.repeat(101)}</t></is></c></row>`))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await bare('<!DOCTYPE worksheet [<!ENTITY a "aaaaaaaaaa">]><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&a;</t></is></c></row></sheetData></worksheet>')))
    .rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await sheet('<row r="1"><c r="XFE1"><v>1</v></c></row>'))).rejects.toMatchObject(refusal(M.unreadable));
  await expect(lines(await sheet('<row r="1048577"><c><v>1</v></c></row>'))).rejects.toMatchObject(refusal(M.unreadable));
  // Bytes that are damaged: a checksum that is not the content's; an entry said to be encrypted; a packing no workbook uses.
  const damaged = await sheet('<row r="1"><c r="A1"><v>1</v></c></row>');
  const dir = damaged.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 46;
  const crc = Buffer.from(damaged);
  crc.writeUInt32LE(crc.readUInt32LE(dir + 16) ^ 1, dir + 16);
  await expect(lines(crc)).rejects.toMatchObject(refusal(M.unreadable));
  const locked = Buffer.from(damaged);
  locked.writeUInt16LE(locked.readUInt16LE(dir + 8) | 1, dir + 8);
  await expect(lines(locked)).rejects.toMatchObject(refusal(M.unreadable));
  const packed = Buffer.from(damaged);
  packed.writeUInt16LE(14, dir + 10);
  await expect(lines(packed)).rejects.toMatchObject(refusal(M.unreadable));
  // After every refusal the reader reads a good workbook: nothing of a refused one is kept.
  expect(await lines(good)).toEqual([{ line: 1, cells: [{ t: 'number', v: '1' }] }]);
});

test('a zip is read by its directory: stored and deflated entries, names in UTF-8, and nothing past what was asked for', async () => {
  const zip = ZipFile.open(await zipOf({ 'a.txt': 'alpha', 'dir/β.txt': Buffer.from('beta') }));
  expect([zip.has('a.txt'), zip.has('dir/β.txt'), zip.has('nope')]).toEqual([true, true, false]);
  expect(await zip.text('dir/β.txt', 10, () => new Error('over'))).toBe('beta');
  await expect(zip.text('a.txt', 4, () => new Error('over'))).rejects.toThrow('over');
  await expect(zip.text('nope', 10, () => new Error('over'))).rejects.toMatchObject(refusal(M.unreadable));
  // A stored entry (not deflated), as some programs write small parts, made by hand.
  const name = Buffer.from('s.txt');
  const data = Buffer.from('stored');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + data.length, 16);
  const stored = ZipFile.open(Buffer.concat([local, name, data, central, name, end]));
  expect(await stored.text('s.txt', 100, () => new Error('over'))).toBe('stored');
});

test('a CSV file and a workbook open the same way: sheets, and the lines of one', async () => {
  const csv = await openBytes(csvOf(['Ticket', 'Net'], [['T-1', '5']]), 'csv');
  expect([csv.sheets, await all(csv.lines(0))]).toEqual([[], [{ line: 1, cells: [{ t: 'text', v: 'Ticket' }, { t: 'text', v: 'Net' }] }, { line: 2, cells: [{ t: 'text', v: 'T-1' }, { t: 'text', v: '5' }] }]]);
  const book = await openBytes(await exported(['Ticket'], [[{ t: 'text', v: 'T-1' }]]), 'xlsx');
  expect([book.sheets, (await all(book.lines(0))).length]).toEqual([['Report'], 2]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- import-xlsx`
Expected: FAIL, cannot find module `../src/import/sheet.js`.

- [ ] **Step 3: Write `zipRead.ts`, `xml.ts`, `xlsx.ts` and `sheet.ts`**

The sheet is read as a chain: `ZipFile.read` (inflating, counting, checking the checksum at the end) into a streaming `TextDecoder('utf-8', { fatal: true })` (bytes that are not UTF-8 are `unreadable`) into `XmlScanner.push` into a small state machine over `row`, `c`, `v`, `is` and `t`, which gives a `SheetLine` at each `</row>`. Nothing of the sheet is held but the line being read.

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an .xlsx workbook is read over zlib, its worksheet as it inflates, within limits on everything it could unpack to"
```

---

### Task 9: A kept import: the upload path shared, storage, sweep and what is read first

**Lane:** S.

**Files:**
- Create: `server/migrations/013_imports.sql`, `server/src/files/receive.ts`, `server/src/import/service.ts`, `server/src/import/routes.ts`, `server/test/imports.upload.test.ts`, `server/test/imports.test.ts`
- Modify: `server/src/files/routes.ts` (the attachment upload is built on the receiver; `UPLOAD_IDLE_MS` and `UPLOAD_DEADLINE_MS` are exported from here as before, now from `receive.ts`), `server/src/files/sweeper.ts` (imports past their time), `server/src/app.ts` (one receiver given to both sets of routes; `registerImportRoutes`), `server/src/schema/service.ts` (the lock-order comment gains: `An import's own row (core.imports) is taken before any of these, by the import's run; no design call reaches an import row, which has no foreign key to an app, a table or a field.`)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'imports'` between `'forms'` and `'login_failures'`, because the migration adds that table
- Test: `server/test/imports.upload.test.ts`, `server/test/imports.test.ts`; and, unchanged, `server/test/files.upload.test.ts`, `files.life.test.ts`, `files.read.test.ts`, `files.sweep.test.ts`, `record-files.test.ts`, which are the proof that the attachment upload does what it did

**Interfaces:**
- Consumes: the upload path as built, all of it inside `registerFileRoutes` today: the per-person count (`function takeSlot(userId: string): () => void {`), the wait for the sender with its idle limit (`function waitForSender(req: FastifyRequest) {`), the total time limit (`const deadline = setTimeout(() => req.raw.destroy(), deadlineMs);`), the first bytes and the kind (`const kind = sniffKind(Buffer.concat(head).subarray(0, SNIFF_BYTES), cleaned);`), the claim before any byte is stored (`await claimUpload(pool, accountId, id, log);`), the store with its cap (`stored = await files.put(fileKey(accountId, id), source, FILE_LIMITS.maxFileBytes);`), the text check for CSV (`TextCheck`), the clean-up (`await abandonUpload(pool, files, accountId, id, log);`), and the multipart scope with its parser limit, its catch-all body parser and its `connection: close` hook. `queueRemoval` (`server/src/files/meta.ts`), which makes a claim due now. `sweepOnce`. `openBytes`, `OpenSheet` (Task 8); `KindGuess`, `firstLineIsNames`, `namedColumns`, `proposeMatch`, `proposeNewTable`, `isBlankLine`, `cellText` (Task 7); `RecordStore.bulkAdd` (Task 2); `importableFields`, `BY_RECORD_NAME` and the import's types (Task 0); `resolveTableContext`, `resolveAppContext`, `requireDesign`, `authorize`; `plainly`.
- Produces:

```sql
-- server/migrations/013_imports.sql
-- A kept import: a spreadsheet file one person uploaded, being matched, checked and imported by that person. Its file
-- is stored under its id, and removed by the claim its upload made on core.file_removals.
create table core.imports (
  id uuid primary key,
  account_id uuid not null references core.accounts on delete cascade,
  user_id uuid not null references core.users on delete cascade,
  app_id uuid not null,                        -- no foreign key, nor on table_id: see the lock order in schema/service.ts
  table_id uuid,                               -- null: a new table is made from the file
  file_name text not null,
  format text not null check (format in ('csv', 'xlsx')),
  size_bytes bigint not null check (size_bytes > 0),
  state text not null default 'uploaded' check (state in ('uploaded', 'checked', 'imported')),
  source jsonb not null,                       -- the sheets, the sheet read, whether its first line is names, the columns, the first lines, the line count, each column's guessed kind
  setup jsonb not null,                        -- { match } or { newTable }: as proposed, then as last checked
  checked jsonb,                               -- the check's answer
  problems_file_id uuid,                       -- the stored problem file, when the check found problems
  result jsonb,                                -- what was added
  created_at timestamptz not null default now());
create index on core.imports (user_id, created_at);                  -- a person's imports, oldest first
create index on core.imports (created_at);                           -- the sweep
```

```ts
// server/src/files/receive.ts
export const UPLOAD_IDLE_MS = 60_000;
export const UPLOAD_DEADLINE_MS = 30 * 60_000;
export interface Received { id: string; name: string; kind: FileKind; contentType: string; size: number; sha256: string; thumb: Buffer | null }
export interface ReceiveOptions {
  maxBytes: number;
  /** What is answered for no file part, a file of no bytes, a file over `maxBytes` (413), and text that turns out not to be text. */
  words: { noFile: string; empty: string; tooLarge: string; notText: string };
  /** The kind the file is taken as, from its first bytes and its cleaned name. What it throws is the refusal. */
  kindOf(head: Uint8Array, name: string): FileKind;
  /** Whether a thumbnail part after the file is read. */
  thumb: boolean;
}
export interface UploadReceiver {
  /** Counts one more upload of the person in, of whichever kind; the function returned counts it out. A fourth at once is `busy`, `UPLOADS_BUSY`. */
  takeSlot(userId: string): () => void;
  /** Registers `routes` in a scope of `app` that reads multipart bodies of one file up to `maxFileBytes` and nothing else, and closes the connection after an answer given before the body's end. */
  register(app: FastifyInstance, maxFileBytes: number, routes: (scope: FastifyInstance) => void): void;
  /**
   * Reads the request's file into the store under a new id: the idle and total time limits, the first bytes and the
   * kind, the claim committed before any byte is stored, the bytes capped at `maxBytes`, a text kind held to the text
   * check. Whatever is refused or fails leaves no bytes and no claim. On success the claim is still there: the caller
   * records the file and drops the claim (an attachment), or keeps the claim as the file's end (an import), and calls
   * `abandon` when it can do neither.
   */
  receive(req: FastifyRequest, accountId: string, opts: ReceiveOptions): Promise<Received>;
  /** Removes a received file that was not recorded: its bytes, then its claim (`abandonUpload`); when `err` is `ClaimGone`, whatever is stored under an id no claim leads to. */
  abandon(accountId: string, fileId: string, err?: unknown): Promise<void>;
}
export function uploadReceiver(deps: { pool: Pool; files: FileStore; log: FilesLog; idleMs?: number; deadlineMs?: number }): UploadReceiver;

// server/src/import/service.ts
export interface ImportDeps { pool: Pool; files: FileStore; store: RecordStore; log: FilesLog; reads: ReadSlots }
/** The files this server process is reading: at most `IMPORT_LIMITS.readsAtOnce`; one more is `busy`, `IMPORT_MESSAGES.busy`. */
export class ReadSlots { take(): () => void }
/** The kind an import's file is taken as: a CSV file or a workbook, by its bytes and name. A password-protected workbook (not a zip, named `.xlsx`) is `protected`; anything else `kind`. */
export function importKind(head: Uint8Array, name: string): FileKind;
/** Who may import here, asked before any byte of a file is read: add on the table (`RecordStore.bulkAdd`), or design of the app (`requireDesign`) for a new table. */
export function mayImport(deps: ImportDeps, me: Me, place: { tableId: string } | { appId: string }): Promise<{ ctx: AccessContext; table: TableDef | null }>;
export function createImport(deps: ImportDeps, me: Me, at: { ctx: AccessContext; table: TableDef | null }, file: Received): Promise<ImportView>;
export function readImport(deps: ImportDeps, me: Me, importId: string): Promise<ImportView>;
export function setSource(deps: ImportDeps, me: Me, importId: string, raw: unknown): Promise<ImportView>;
export function discardImport(deps: ImportDeps, me: Me, importId: string): Promise<void>;
```

- **The receiver** is the upload path moved, not changed: `takeSlot`, `waitForSender`, the deadline, `fileSource`, `receiveThumb`, `drop`, `bodyFailed`, `CutOff` and the scope's three registrations go to `receive.ts` as they are. `registerFileRoutes` keeps what is an attachment's own: the field and its rights, the quota (`accountFileBytes`, before the body is read), `storeThumb`, and `addPendingFile`, after which a failure calls `receiver.abandon(accountId, id, err)`. It gives `receive` the limit `FILE_LIMITS.maxFileBytes`, the words `NO_FILE_SENT`, `FILE_EMPTY`, `FILE_TOO_LARGE` and `FILE_KIND_REFUSED`, a `kindOf` that is `sniffKind` and throws `FILE_KIND_REFUSED` (`invalid`) when it finds no kind, and `thumb: true`. `FileRouteDeps` gains `receiver?: UploadReceiver`, made from the other deps when not given. `buildApp` makes one receiver (`uploadReceiver({ pool, files, log: app.log, idleMs: deps.uploadIdleMs, deadlineMs: deps.uploadDeadlineMs })`) and gives it to both `registerFileRoutes` and `registerImportRoutes`, so three uploads a person is one count over both.
- **What an import's file follows of the files' rules:** it is stored by the same `FileStore` under `fileKey(accountId, importId)`; its kind is decided from its bytes and its cleaned name by `sniffKind` (a CSV file is any bytes no signature claims under a `.csv` name, held whole to `TextCheck`; a workbook is a zip under an `.xlsx` name); its name is `nameForKind(cleanFileName(…), kind)`; its bytes are capped as they are stored (`IMPORT_LIMITS.maxFileBytes`, answered 413); the only thing that ever deletes its bytes is the sweep, by the claim `claimUpload` made, due `FILE_LIMITS.pendingHours` (24) after the upload began. It does not count toward the account's file quota, which is of attached files: it is gone in a day, and one person keeps at most five.
- **`createImport`** takes a read slot (released when it settles), opens the stored file (`openSheet`) and reads its first sheet once, whole (`readSource` below), then inserts the row (`id` is the file's id; `source`; `setup` as `{ match: proposeMatch(…) }` for a table or `{ newTable: proposeNewTable(…) }`), then removes this person's imports beyond the `keptPerPerson` newest (`delete … where user_id = $1 and id in (select id from core.imports where user_id = $1 order by created_at desc, id desc offset 5) returning id, account_id, problems_file_id`) and makes their files' claims due now (`queueRemoval`). Whatever fails before the row is committed calls `receiver.abandon` through the route, so nothing is left.
- **`readSource(open, sheet, firstLineNames: boolean | null)`**: every line of the sheet is read once. The first line that is not blank is the names when `firstLineNames` is true, or when it is null and `firstLineIsNames` says so. The width is the widest line's; more than `maxColumns` is `tooManyColumns`; more than `maxLines` lines of records is `tooManyLines`, thrown as soon as the count passes it; none is `noLines`. The answer is the `ImportSource` parts (`columns` from `namedColumns`, the first `sampleLines` lines as `cellText`, each padded to the width, and `lines`) and each column's `KindGuess.kind()`.
- **The view** (`ImportView`) is built from the row and the target as it is now. For a table: `store.bulkAdd(ctx, table)` gives the fields a new record may be given and those the person may not change, and `importableFields(bulk.fields, new Set(), bulk.readOnlyFieldIds)` splits them; a link field's `link` is its table's name and `by`: `{ fieldId: null, name: BY_RECORD_NAME }`, then that table's text and choice fields the person's `view` decision of it does not hide, by position; a link whose table is gone or may not be viewed goes to `cannot` with `IMPORT_MESSAGES.readOnly`. A `match` entry naming a field that is no longer one of these reads as skipped.
- **Every import route** starts from `ownImport`: one statement, `… from core.imports where id = $1 and user_id = $2 and account_id = $3 and created_at > now() - make_interval(hours => $4::int)` (a malformed id is refused before it); no row is `not_found`. Then the app's context (`resolveAppContext`, so an app that is gone or no longer the person's is `not_found` or `forbidden` as everywhere), and for a table target the table, which must still be one of that app (`not_found`). All run under `plainly(log, mode, run, { source: 'import', refused: () => refuse(IMPORT_MESSAGES.unreadable) })`.
- **`setSource`**: an imported import is `conflict`, `finished`. The body's `sheet` must be a whole number naming one of the source's sheets (0 for CSV), else the field message `sheet`; `firstLineNames` a boolean (anything else reads as true). With a read slot: the file is opened and `readSource(open, sheet, firstLineNames)` run; the row then holds the new source, the setup proposed afresh, state `uploaded`, no check, and its problem file, if it had one, is queued for removal.
- **`discardImport`** deletes the row and makes both files' claims due now.
- **The sweep**: after its queue walk, `sweepOnce` sends one more statement, `delete from core.imports where created_at < now() - make_interval(hours => $1::int)` with `IMPORT_LIMITS.keptHours`. `SweepResult` does not change. The files of an import are on the queue already, by their claims.
- **Routes** (`server/src/import/routes.ts`, `registerImportRoutes(app, deps: { pool; files; receiver })`), each behind `app.requireUser`. The two uploads are registered through `receiver.register(app, IMPORT_LIMITS.maxFileBytes, …)` and do, in this order: `mayImport` (a person who may not import is refused before a byte is read); `receiver.takeSlot(me.userId)`, released in `finally`; `receiver.receive(req, accountId, { maxBytes: IMPORT_LIMITS.maxFileBytes, words: { noFile: IMPORT_MESSAGES.noFile, empty: IMPORT_MESSAGES.empty, tooLarge: IMPORT_MESSAGES.tooLarge, notText: IMPORT_MESSAGES.kind }, kindOf: importKind, thumb: false })`; `createImport`, and on its failure `receiver.abandon`; answer 201. `GET /api/imports/:importId`, `PUT …/source`, `DELETE` call the service with the body as it came.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/imports.upload.test.ts
import { FILE_LIMITS } from '@shortline/shared/files';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M, type ImportView } from '@shortline/shared/import';
import type { ExportCell } from '../src/export/rows.js';
import { addField } from '../src/schema/service.js';
import { fileKey } from '../src/tenant/names.js';
import { blobNames, bytesOf, expectFilesAgree, gate, jpeg, queuedIds, streamedUpload, type UploadFile } from './files.js';
import { trackHarnesses, type HarnessOptions } from './harness.js';
import { buildHauling } from './hauling.js';
import { csvOf, exported, workbook, zipOf } from './sheets.js';

const makeHarness = trackHarnesses();
const refusal = (message: string, code = 'invalid') => ({ error: { code, message } });

async function setup(opts: HarnessOptions = {}) {
  const s = await buildHauling(() => makeHarness(opts));
  const tableUrl = `/api/tables/${s.loads.id}/imports`;
  const appUrl = `/api/apps/${s.ctx.appId}/imports`;
  const send = (url: string, file: UploadFile, cookie = s.cookie) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? 'application/octet-stream' }));
    return s.h.app.inject({ method: 'POST', url, headers: { cookie }, payload: form });
  };
  const rows = async () => (await s.h.pool.query<{ id: string }>('select id from core.imports order by created_at, id')).rows.map((r) => r.id);
  /** Nothing of a refused upload is left: no import, no stored bytes, no claim. */
  const nothingLeft = async () => expect([await rows(), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  const loads = csvOf(['Ticket #', 'DATE', 'Farm Unit', 'truck', 'Gross', 'Tare', 'Net'], [
    ['T-1', '10/3/2025', 'North 40', 'Truck 1', '80140', '30020', '50120'], ['T-2', '10/4/2025', 'South 80', 'Truck 2', '79260', '29880', '49380']]);
  return { s, tableUrl, appUrl, send, rows, nothingLeft, loads };
}

test('a CSV file uploaded for a table is kept: its row, its bytes under its id, a claim due in a day; the answer is its columns, first lines, the fields it can go into and a match by name', async () => {
  const { s, tableUrl, send, rows, loads } = await setup();
  const res = await send(tableUrl, { name: 'C:\\Users\\Dana\\loads 2025.csv', bytes: loads });
  expect(res.statusCode).toBe(201);
  const view = res.json() as ImportView;
  expect(view).toMatchObject({
    appId: s.ctx.appId, state: 'uploaded', check: null, result: null, newTable: null,
    source: { format: 'csv', fileName: 'loads 2025.csv', size: loads.length, sheets: [], sheet: 0, firstLineNames: true, lines: 2,
      columns: ['Ticket #', 'DATE', 'Farm Unit', 'truck', 'Gross', 'Tare', 'Net'],
      sample: [['T-1', '10/3/2025', 'North 40', 'Truck 1', '80140', '30020', '50120'], ['T-2', '10/4/2025', 'South 80', 'Truck 2', '79260', '29880', '49380']] },
    target: { kind: 'table', tableId: s.loads.id, tableName: 'Loads', cannot: [{ name: 'Net weight', why: 'it is calculated' }] },
  });
  const target = view.target as Extract<ImportView['target'], { kind: 'table' }>;
  expect(target.fields.map((f) => [f.name, f.type, f.required])).toEqual([
    ['Ticket', 'text', false], ['Date', 'date', false], ['Farm unit', 'link', true], ['Truck', 'link', true], ['Gross', 'number', false], ['Tare', 'number', false], ['Notes', 'text', false]]);
  expect(target.fields.find((f) => f.name === 'Farm unit')!.link).toEqual({ tableName: 'Farm Units', by: [{ fieldId: null, name: 'Its name' }, { fieldId: s.f.unitName, name: 'Name' }] });
  expect(view.match).toEqual([
    { column: 0, fieldId: s.f.ticket, by: null }, { column: 1, fieldId: s.f.date, by: null }, { column: 2, fieldId: s.f.unit, by: null }, { column: 3, fieldId: s.f.truck, by: null },
    { column: 4, fieldId: s.f.gross, by: null }, { column: 5, fieldId: s.f.tare, by: null }, { column: 6, fieldId: null, by: null }]);

  expect(await rows()).toEqual([view.id]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, view.id)]);
  const claim = await s.h.pool.query<{ hours: number }>(`select round(extract(epoch from not_before - now()) / 3600)::int as hours from core.file_removals where file_id = $1`, [view.id]);
  expect(claim.rows).toEqual([{ hours: FILE_LIMITS.pendingHours }]);
  await expectFilesAgree(s.h);
  // No record was added, and nothing is in core.files: an import's file is not an attached file.
  expect((await s.store.list(s.ctx, s.loads, {})).items).toEqual([]);
  expect((await s.h.pool.query('select 1 from core.files')).rowCount).toBe(0);
});

test('a workbook uploaded for a new table: its sheets, and each column offered as a field with a guessed kind, a choice list where a few values repeat', async () => {
  const { s, appUrl, send } = await setup();
  const cells = (ticket: string, day: string, crop: string, tons: string, paid: string): ExportCell[] =>
    [{ t: 'text', v: ticket }, { t: 'date', v: day }, { t: 'text', v: crop }, { t: 'number', v: tons }, { t: 'text', v: paid }];
  const bytes = await exported(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'], [
    cells('00123', '2025-10-03', 'Potatoes', '25.06', 'yes'), cells('00124', '2025-10-03', 'Sweet corn', '15.69', 'no'),
    cells('00125', '2025-10-04', 'Potatoes', '24.9', 'yes'), cells('00126', '2025-10-05', 'Sweet corn', '14.2', '')]);
  const res = await send(appUrl, { name: 'Deliveries 2025.xlsx', bytes });
  expect(res.statusCode).toBe(201);
  expect(res.json()).toMatchObject({
    state: 'uploaded', target: { kind: 'new' }, match: null,
    source: { format: 'xlsx', fileName: 'Deliveries 2025.xlsx', sheets: ['Report'], sheet: 0, firstLineNames: true, lines: 4, columns: ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'],
      sample: [['00123', '2025-10-03', 'Potatoes', '25.06', 'yes'], ['00124', '2025-10-03', 'Sweet corn', '15.69', 'no'], ['00125', '2025-10-04', 'Potatoes', '24.9', 'yes'], ['00126', '2025-10-05', 'Sweet corn', '14.2', '']] },
    newTable: { name: 'Deliveries 2025', fields: [
      { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
      { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: false, name: 'Paid', kind: 'checkbox' }] },
  });
  await expectFilesAgree(s.h);
});

test('a file that cannot be read is refused and nothing of it is kept, whatever is wrong with it; the next upload goes through', async () => {
  const { s, tableUrl, appUrl, send, nothingLeft, loads } = await setup();
  const ole = bytesOf([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 4096);
  const wide = csvOf(Array.from({ length: 201 }, (_, i) => `c${i}`), [Array.from({ length: 201 }, () => '1')]);
  const long = Buffer.from(`Ticket\n${'T\n'.repeat(IMPORT_LIMITS.maxLines + 1)}`);
  const cases: [string, UploadFile, number, string][] = [
    ['an older Excel file', { name: 'loads.xls', bytes: ole }, 422, M.kind],
    ['a workbook with a password', { name: 'loads.xlsx', bytes: ole }, 422, M.protected],
    ['a photo named as a CSV file', { name: 'loads.csv', bytes: jpeg() }, 422, M.kind],
    ['a CSV file named as a workbook', { name: 'loads.xlsx', bytes: loads }, 422, M.kind],
    ['a tab-separated file by its name', { name: 'loads.tsv', bytes: loads }, 422, M.kind],
    ['bytes that are not text', { name: 'loads.csv', bytes: bytesOf('Ticket,Net\n', 2048, 0) }, 422, M.kind],
    ['a zip that is no workbook', { name: 'loads.xlsx', bytes: await zipOf({ 'word/document.xml': '<w/>' }) }, 422, M.unreadable],
    ['a quote that never closes', { name: 'loads.csv', bytes: Buffer.from('Ticket,Notes\nT-1,"never closed\nT-2,x\n') }, 422, M.unreadable],
    ['201 columns', { name: 'wide.csv', bytes: wide }, 422, M.tooManyColumns],
    ['50,001 lines', { name: 'long.csv', bytes: long }, 422, M.tooManyLines],
    ['names and no lines', { name: 'names.csv', bytes: Buffer.from('Ticket,Net\n\n \n') }, 422, M.noLines],
    ['a workbook whose sheet is empty', { name: 'empty.xlsx', bytes: await workbook({ sheets: { S: '' } }) }, 422, M.noLines],
    ['no bytes', { name: 'empty.csv', bytes: new Uint8Array(0) }, 422, M.empty],
  ];
  for (const [what, file, status, message] of cases) {
    for (const url of [tableUrl, appUrl]) {
      const res = await send(url, file);
      expect([what, res.statusCode, res.json()]).toEqual([what, status, refusal(message)]);
      await nothingLeft();
    }
  }
  const none = await s.h.app.inject({ method: 'POST', url: tableUrl, headers: { cookie: s.cookie }, payload: { file: 'x' } });
  expect([none.statusCode, none.json()]).toEqual([422, refusal(M.noFile)]);
  // One byte over 20 MB is refused as it arrives, with the import's own words, and what was stored of it is removed.
  const over = streamedUpload({ name: 'big.csv', head: Buffer.from('Ticket,Net\n'), total: IMPORT_LIMITS.maxFileBytes + 1 });
  const big = await s.h.app.inject({ method: 'POST', url: tableUrl, headers: { cookie: s.cookie, ...over.headers }, payload: over.payload });
  expect([big.statusCode, big.json()]).toEqual([413, refusal(M.tooLarge)]);
  await nothingLeft();
  expect((await send(tableUrl, { name: 'loads.csv', bytes: loads })).statusCode).toBe(201);
});

test('who may upload: add on the table, design of the app; nobody else, and no byte of theirs is read', async () => {
  const { s, tableUrl, appUrl, send, nothingLeft, loads } = await setup();
  const member = await s.h.invitedMember(s.cookie, 'member@example.com');
  const stranger = await s.h.signUpVerified();
  for (const url of [tableUrl, appUrl]) {
    expect([url, (await send(url, { name: 'loads.csv', bytes: loads }, member.cookie)).statusCode]).toEqual([url, 403]);
    const other = await send(url, { name: 'loads.csv', bytes: loads }, stranger.cookie);
    expect([url, other.statusCode, other.json()]).toEqual([url, 404, refusal('Not found', 'not_found')]);
    const anonymous = new FormData();
    anonymous.append('file', new File([loads], 'loads.csv'));
    expect([url, (await s.h.app.inject({ method: 'POST', url, payload: anonymous })).statusCode]).toEqual([url, 401]);
  }
  for (const url of ['/api/tables/not-a-uuid/imports', '/api/apps/00000000-0000-4000-8000-000000000000/imports']) {
    expect([url, (await send(url, { name: 'loads.csv', bytes: loads })).statusCode]).toEqual([url, 404]);
  }
  await nothingLeft();
});

test('three uploads at once a person is one count over attached files and imports', async () => {
  const { s, tableUrl, send, loads } = await setup();
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const held = gate();
  const slow = (url: string, name: string, head: Uint8Array) => {
    const up = streamedUpload({ name, head, total: 200_000, hold: held.held });
    return { up, sent: s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, ...up.headers }, payload: up.payload }) };
  };
  const attachUrl = `/api/tables/${s.loads.id}/fields/${ticket}/files`;
  const out = [slow(attachUrl, 'a.jpg', jpeg(16)), slow(attachUrl, 'b.jpg', jpeg(16)), slow(tableUrl, 'c.csv', Buffer.from('Ticket,Net\nT-1,5\n'))];
  try {
    await vi.waitFor(() => expect(out.every((o) => o.up.pulled() > 0)).toBe(true), { timeout: 5000 });
    const fourth = await send(tableUrl, { name: 'loads.csv', bytes: loads });
    expect([fourth.statusCode, fourth.json()]).toEqual([503, refusal('Too many uploads at once. Try again in a moment.', 'busy')]);
  } finally {
    held.release();
    await Promise.all(out.map((o) => o.sent.catch(() => undefined)));
  }
  expect((await send(tableUrl, { name: 'loads.csv', bytes: loads })).statusCode).toBe(201);
});
```

```ts
// server/test/imports.test.ts
import type { Me } from '@shortline/shared';
import { IMPORT_LIMITS, IMPORT_MESSAGES as M, type ImportView } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import { addAdmin } from '../src/apps/service.js';
import type { FilesLog } from '../src/files/meta.js';
import { sweepOnce } from '../src/files/sweeper.js';
import { ReadSlots, mayImport } from '../src/import/service.js';
import { RecordStore } from '../src/records/store.js';
import { deleteTable } from '../src/schema/service.js';
import { fileKey } from '../src/tenant/names.js';
import { blobNames, expectFilesAgree, queuedIds } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { csvOf, workbook } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const notFound = { error: { code: 'not_found', message: 'Not found' } };

async function setup() {
  const s = await buildHauling(makeHarness);
  const as = (cookie: string) => (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    s.h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const upload = async (bytes: Buffer, name = 'loads.csv', url = `/api/tables/${s.loads.id}/imports`, cookie = s.cookie) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(bytes)], name));
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie }, payload: form });
    expect(res.statusCode).toBe(201);
    return res.json() as ImportView;
  };
  const loads = csvOf(['Ticket', 'Date', 'Net'], [['T-1', '10/3/2025', '50120'], ['T-2', '10/4/2025', '49380']]);
  const kept = async () => (await s.h.pool.query<{ id: string }>('select id from core.imports order by created_at, id')).rows.map((r) => r.id);
  const dueNow = async () => (await s.h.pool.query<{ file_id: string }>('select file_id from core.file_removals where not_before <= now() order by file_id')).rows.map((r) => r.file_id);
  return { s, as, call: as(s.cookie), upload, loads, kept, dueNow };
}

test('an import belongs to the person who uploaded it: read back as it was answered by them, not found for anyone else, the account\'s owner and an admin of the app included', async () => {
  const { s, as, upload, loads } = await setup();
  const admin = await s.h.invitedMember(s.cookie, 'admin@example.com');
  await addAdmin(s.h.pool, s.ctx.appId, admin.userId);
  const theirs = await upload(loads, 'theirs.csv', undefined, admin.cookie);
  const mine = await upload(loads);
  expect((await as(s.cookie)('GET', `/api/imports/${mine.id}`)).json()).toEqual(mine);
  expect((await as(admin.cookie)('GET', `/api/imports/${theirs.id}`)).json()).toEqual(theirs);
  const stranger = await s.h.signUpVerified();
  for (const [cookie, id] of [[s.cookie, theirs.id], [admin.cookie, mine.id], [stranger.cookie, mine.id], [s.cookie, 'not-a-uuid'], [s.cookie, '00000000-0000-4000-8000-000000000000']] as const) {
    for (const [method, path, body] of [['GET', ''], ['PUT', '/source', { sheet: 0, firstLineNames: true }], ['DELETE', '']] as const) {
      const res = await as(cookie)(method, `/api/imports/${id}${path}`, body);
      expect([method, id, res.statusCode, res.json()]).toEqual([method, id, 404, notFound]);
    }
  }
  expect((await s.h.app.inject({ method: 'GET', url: `/api/imports/${mine.id}` })).statusCode).toBe(401);
});

test('the source can be read another way: the first line as a record, or another sheet; each time the file is read again and the match proposed afresh', async () => {
  const { s, call, upload, loads } = await setup();
  const mine = await upload(loads);
  const plain = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: false });
  expect(plain.json()).toMatchObject({ state: 'uploaded', check: null,
    source: { firstLineNames: false, lines: 3, columns: ['Column A', 'Column B', 'Column C'], sample: [['Ticket', 'Date', 'Net'], ['T-1', '10/3/2025', '50120'], ['T-2', '10/4/2025', '49380']] } });
  expect((plain.json() as ImportView).match!.map((m) => m.fieldId)).toEqual([null, null, null]);
  const back = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: true });
  expect((back.json() as ImportView).match!.map((m) => m.fieldId)).toEqual([s.f.ticket, s.f.date, null]);
  for (const sheet of [1, -1, 0.5, '0', null]) {
    const res = await call('PUT', `/api/imports/${mine.id}/source`, { sheet, firstLineNames: true });
    expect([sheet, res.statusCode, res.json().error.fields]).toEqual([sheet, 422, { sheet: M.sheet }]);
  }
  // A workbook's second sheet; a sheet with nothing in it is refused and the import stays as it was.
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const book = await upload(await workbook({ sheets: {
    Summary: `<row r="1">${cell('A1', 'Totals')}</row><row r="2">${cell('A2', 'x')}</row>`,
    Loads: `<row r="1">${cell('A1', 'Ticket')}${cell('B1', 'Truck')}</row><row r="2">${cell('A2', 'T-9')}${cell('B2', 'Truck 2')}</row>`, Blank: '' } }), 'book.xlsx');
  expect(book.source).toMatchObject({ sheets: ['Summary', 'Loads', 'Blank'], sheet: 0, columns: ['Totals'], lines: 1 });
  const second = await call('PUT', `/api/imports/${book.id}/source`, { sheet: 1, firstLineNames: true });
  expect(second.json()).toMatchObject({ source: { sheet: 1, columns: ['Ticket', 'Truck'], sample: [['T-9', 'Truck 2']], lines: 1 } });
  expect((second.json() as ImportView).match!.map((m) => m.fieldId)).toEqual([s.f.ticket, s.f.truck]);
  const blank = await call('PUT', `/api/imports/${book.id}/source`, { sheet: 2, firstLineNames: true });
  expect([blank.statusCode, blank.json().error.message]).toEqual([422, M.noLines]);
  expect((await call('GET', `/api/imports/${book.id}`)).json()).toEqual(second.json());
});

test('an import is kept until it is discarded, pushed out by a sixth, or a day old; its bytes go by the sweep, and never before their claim', async () => {
  const { s, call, upload, loads, kept, dueNow } = await setup();
  const first = await upload(loads, 'first.csv');
  await s.h.pool.query(`update core.imports set created_at = now() - interval '1 hour' where id = $1`, [first.id]);
  const ids = [first.id];
  for (let n = 2; n <= IMPORT_LIMITS.keptPerPerson; n++) ids.push((await upload(loads, `n${n}.csv`)).id);
  expect([(await kept()).length, await dueNow()]).toEqual([5, []]);
  // A sixth pushes the oldest out: its row goes at once and its bytes are due.
  const sixth = await upload(loads, 'sixth.csv');
  expect([(await kept()).includes(first.id), (await kept()).length, await dueNow()]).toEqual([false, 5, [first.id]]);
  expect((await call('GET', `/api/imports/${first.id}`)).statusCode).toBe(404);
  // Discarding: gone at once, bytes due.
  expect((await call('DELETE', `/api/imports/${sixth.id}`)).statusCode).toBe(204);
  expect((await dueNow()).sort()).toEqual([first.id, sixth.id].sort());
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 2, failed: 0 });
  expect((await blobNames(s.h)).sort()).toEqual(ids.slice(1).map((id) => fileKey(s.ctx.accountId, id)).sort());
  await expectFilesAgree(s.h);

  // A day old: not found from that moment; the sweep takes the row, and the bytes when their claim falls due.
  const old = ids[1]!;
  await s.h.pool.query(`update core.imports set created_at = now() - interval '25 hours' where id = $1`, [old]);
  expect((await call('GET', `/api/imports/${old}`)).statusCode).toBe(404);
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 0, failed: 0 });
  expect([(await kept()).includes(old), (await blobNames(s.h)).includes(fileKey(s.ctx.accountId, old))]).toEqual([false, true]);
  await s.h.pool.query(`update core.file_removals set not_before = now() - interval '1 minute' where file_id = $1`, [old]);
  expect(await sweepOnce(s.h.pool, s.h.files, quiet)).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect((await blobNames(s.h)).includes(fileKey(s.ctx.accountId, old))).toBe(false);
  expect((await queuedIds(s.h)).includes(old)).toBe(false);
});

test('an import whose table or bytes are gone says so and is never a server error', async () => {
  const { s, call, upload, loads } = await setup();
  const mine = await upload(loads);
  await s.h.files.delete(fileKey(s.ctx.accountId, mine.id));
  const res = await call('PUT', `/api/imports/${mine.id}/source`, { sheet: 0, firstLineNames: false });
  expect([res.statusCode, res.json()]).toEqual([404, { error: { code: 'not_found', message: M.gone } }]);
  // Reading it back needs no bytes; once its table is deleted it is not found.
  expect((await call('GET', `/api/imports/${mine.id}`)).statusCode).toBe(200);
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  expect((await call('GET', `/api/imports/${mine.id}`)).json()).toEqual(notFound);
  expect((await s.h.pool.query('select 1 from core.imports')).rowCount).toBe(1);
});

test('the right to add is asked of the store before a byte is read, and the server reads two files at once', async () => {
  const { s } = await setup();
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet, reads: new ReadSlots() };
  await expect(mayImport({ ...deps, store: noAdd }, me, { tableId: s.loads.id })).rejects.toMatchObject({ code: 'forbidden', message: "You don't have access to this table" });
  expect((await mayImport({ ...deps, store: s.store }, me, { tableId: s.loads.id })).table?.id).toBe(s.loads.id);
  expect((await mayImport({ ...deps, store: s.store }, me, { appId: s.ctx.appId })).table).toBeNull();
  const slots = new ReadSlots();
  const [a, b] = [slots.take(), slots.take()];
  expect(() => slots.take()).toThrow(M.busy);
  a();
  a();
  const c = slots.take();
  expect(() => slots.take()).toThrow(M.busy);
  b();
  c();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- imports`
Expected: FAIL, cannot find module `../src/import/service.js`.

- [ ] **Step 3: Move the upload path into `receive.ts` and build the attachment upload on it; run the files' own suites before anything else is written**

Run: `npm test -w server -- files record-files`
Expected: PASS with no test file changed: `files.upload.test.ts`, `files.life.test.ts`, `files.read.test.ts`, `files.sweep.test.ts`, `file-store.test.ts`, `files-meta.test.ts` and `record-files.test.ts`.

- [ ] **Step 4: Write the migration, `service.ts`, `routes.ts`, the sweep's statement and the wiring in `app.ts`; extend the lock-order comment; change `migrate.test.ts`**

- [ ] **Step 5: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: a spreadsheet file is uploaded by the attachments' own path and kept for a day as an import, with its columns, first lines and a proposed match"
```

---

### Task 10: Choosing the file

**Lane:** W. Built against the contract with mocked answers.

**Files:**
- Create: `web/src/import/api.ts`, `web/src/import/fixtures.ts`, `web/src/import/ImportStart.tsx`, `web/src/import/ImportPage.tsx`, `web/src/import/ImportStart.test.tsx`
- Modify: `web/src/files/transport.ts` (`postFile<T>`, with `sendFile` built on it and unchanged in what it takes and gives), `web/src/tables/TablePage.tsx` (the link `Import records` in the toolbar, after `New record`), `web/src/apps/AppPage.tsx` (the link `New table from a file` beside `New table`), `web/src/App.tsx` (the routes `/tables/:tableId/import`, `/apps/:appId/import`, `/imports/:importId`), `web/src/styles.css`
- Test: `web/src/import/ImportStart.test.tsx`; `web/src/files/transport.test.ts` passes unchanged

**Interfaces:**
- Consumes: `ImportView` and the import's limits, messages and words (Task 0); `fetchTable`, `tableKey`; `APPS_KEY`; `formatBytes`, `fileExtension` (`shared/src/files.ts`); `UploadCancelled`, `SendOptions` (`web/src/files/transport.ts`); `holdProps`; `failureMessage`, `mayGoThroughAgain`, `isSessionEnded`; `NotFound` (`web/src/tables/TablePage.tsx`).
- Produces:

```ts
// web/src/files/transport.ts
/** Posts one file, and a thumbnail when there is one, as `sendFile` always has; resolves with whatever the route answers with status 201. */
export function postFile<T>(path: string, file: File, thumb: Blob | null, opts: SendOptions): Promise<T>;
export const sendFile = (path: string, file: File, thumb: Blob | null, opts: SendOptions): Promise<AttachmentValue> => postFile<AttachmentValue>(path, file, thumb, opts);

// web/src/import/api.ts
export const importKey = (importId: string) => ['import', importId] as const;
export const importUploadPath = (place: { tableId: string } | { appId: string }): string;   // /api/tables/<id>/imports or /api/apps/<id>/imports
export const fetchImport = (importId: string) => api<ImportView>('GET', importPath(importId));
export const setImportSource = (importId: string, input: ImportSourceInput) => api<ImportView>('PUT', `${importPath(importId)}/source`, input);
export const checkImport = (importId: string, input: ImportCheckInput) => api<ImportView>('POST', `${importPath(importId)}/check`, input);
export const runImport = (importId: string, input: ImportRunInput) => api<ImportView>('POST', `${importPath(importId)}/run`, input);
export const discardImport = (importId: string) => api<void>('DELETE', importPath(importId));
export const downloadProblems = (importId: string, signal?: AbortSignal) => download(`${importPath(importId)}/problems`, signal);
/** The pages: choosing a file for a table or for a new table of an app; an import's own three. */
export const importStartPage = (place: { tableId: string } | { appId: string }): string;     // /tables/<id>/import or /apps/<id>/import
export const importPage = (importId: string) => `/imports/${encodeURIComponent(importId)}`;
export const importCheckPage = (importId: string) => `${importPage(importId)}/check`;
export const importDonePage = (importId: string) => `${importPage(importId)}/done`;
/** The navigation state of arriving at an import's page from the step before: its heading takes focus, once. */
export const ARRIVED: { readonly arrived: true } = { arrived: true };

// web/src/import/ImportStart.tsx
export const IMPORT_HINT = 'Choose a .csv or .xlsx file of up to 20 MB and 50,000 lines. Nothing is added until you have checked it.';
export const READING_FILE = 'Reading the file...';
export const uploadingText = (percent: number): string => `Uploading... ${percent}%`;
/** What is wrong with a chosen file that the page can tell before sending it; null when nothing is. */
export function fileProblem(file: File): string | null;
export function ImportStart();

// web/src/import/ImportPage.tsx
/** One import (`/imports/:importId`): read, then its heading, its file's name and lines, and the step its target calls for. */
export function ImportPage();
```

- `web/src/import/fixtures.ts` holds two views every import test starts from: `loadsImport` (an import `imp1` of `loads 2025.xlsx`, 4,000 lines, sheets `Loads` and `Notes`, for the table `Loads` (`t12`, app `app1`); columns `Ticket`, `Date`, `Farm Unit`, `Truck`, `Gross`, `Tare`, `Net`, `Unit`; three sample lines; fields `Ticket` (text), `Date` (date), `Farm unit` (link, required, to `Farm Units`, by `Its name` and `Name`), `Truck` (link, required, to `Trucks`), `Gross`, `Tare` (number), `Notes` (text), `Paid` (checkbox); `cannot` `Net` (calculated) and `Ticket photo` (files); `match` of the first six columns to their fields and the last two skipped) and `newImport` (`imp2`, `Deliveries 2025.csv`, 3 lines, target `new`, `newTable` named `Deliveries 2025` with `Ticket` text, `Hauled` date, `Crop` choice, `Tons` number, `Paid` checkbox).
- **`ImportStart`** serves both routes (class `page import-start`). For a table it reads the table (`fetchTable`) and is headed `Import records into <table>` with the link `Back to <table>`; for an app it is headed `New table from a file` with `Back to <app>` (`Back to the app` until the app's name has come). A table or app that is not found draws `NotFound`. Under the heading: `IMPORT_HINT`; a form with one file input labelled `File` (`accept=".csv,.xlsx"`), the chosen file's name and size (`formatBytes`) under it, and `Upload` (`primary`).
  - `fileProblem`: a name whose extension is neither `csv` nor `xlsx` is `IMPORT_MESSAGES.kind`; more than `IMPORT_LIMITS.maxFileBytes` is `tooLarge`; no bytes is `empty`. The problem shows under the input (linked by `aria-describedby`) as soon as the file is chosen, and `Upload` then sends nothing. `Upload` with no file chosen shows `IMPORT_MESSAGES.noFile` there.
  - `Upload` sends the file with `postFile<ImportView>(importUploadPath(place), file, null, …)`. While it is out `Upload` is held (`holdProps`) and keeps focus, the file input is held, the status line (there, empty, from the first draw) says `uploadingText(percent)` with the whole percent of the bytes sent, then `READING_FILE` once all are sent, and `Cancel upload` is offered. `Cancel upload` aborts: the status empties, no alert is shown, and focus goes to `Upload`. Leaving the page aborts too.
  - A failure is a fresh keyed alert with `failureMessage`; when the same request may go through again (`mayGoThroughAgain`) the alert has `Try again`, which sends the same file. A session that ended shows no alert of its own. The chosen file stays chosen.
  - On success the view is put under `importKey(view.id)` and the page goes to `importPage(view.id)` with the state `ARRIVED`.
- **`ImportPage`** reads the import (`fetchImport`, `importKey`; `Loading the import...` while it does). Not found with `IMPORT_MESSAGES.gone`, or any other not found, draws the heading `Import` with the message (`IMPORT_MESSAGES.gone` for both: an import that is not there is no longer kept) and the link `Back to your apps`; another failure draws its message with `Try again`. An import already imported goes to `importDonePage` (replacing the address). Otherwise: the link back (`Back to <table>` or `Back to the app`), the heading `Match columns` for a table and `New table from a file` for a new one, focused once when the page was reached with `ARRIVED`, and the line `<file name>, <linesText(lines)>`. Tasks 11 and 15 put the steps under it; in this task the page ends there.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/import/ImportStart.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { mockApi, owner, renderApp } from '../test-utils';
import { loadsImport, newImport } from './fixtures';
import { fileProblem } from './ImportStart';

/** Stands in for the browser's XMLHttpRequest: records what was sent and answers when the test says. */
class FakeXhr {
  static sent: FakeXhr[] = [];
  upload: { onprogress: ((e: { loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  withCredentials = false;
  url = '';
  body: FormData | null = null;
  open(_method: string, url: string) { this.url = url; }
  send(body: FormData) { this.body = body; FakeXhr.sent.push(this); }
  abort() { this.onabort?.(); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
}
const realXhr = globalThis.XMLHttpRequest;
beforeEach(() => { FakeXhr.sent = []; globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest; });
afterEach(() => { globalThis.XMLHttpRequest = realXhr; });

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: loadsImport }, 'GET /api/imports/imp2': { body: newImport },
};
const file = (name: string, size = 2048) => new File([new Uint8Array(size)], name);
const busy = { error: { code: 'busy', message: 'Other files are being read right now. Try again in a moment.' } };

test('a file is chosen, checked by the page, sent with its progress said, and the page lands on the import with focus on its heading', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.getByText('Choose a .csv or .xlsx file of up to 20 MB and 50,000 lines. Nothing is added until you have checked it.')).toBeInTheDocument();
  const input = screen.getByLabelText('File');
  const status = document.querySelector('.import-start [role="status"]')!;
  expect(status).toHaveTextContent('');
  const upload = screen.getByRole('button', { name: 'Upload' });
  // Nothing chosen: said under the input, and nothing is sent.
  await user.click(upload);
  expect(input).toHaveAccessibleDescription(IMPORT_MESSAGES.noFile);
  await user.upload(input, file('loads 2025.xlsx', 3000));
  expect(screen.getByText('loads 2025.xlsx, 3 KB')).toBeInTheDocument();
  expect(input).not.toHaveAccessibleDescription(IMPORT_MESSAGES.noFile);
  await user.click(upload);
  const xhr = FakeXhr.sent[0]!;
  expect([xhr.url, xhr.withCredentials, [...xhr.body!.entries()].map(([name, value]) => [name, (value as File).name])]).toEqual(['/api/tables/t12/imports', true, [['file', 'loads 2025.xlsx']]]);
  expect(upload).toHaveAttribute('aria-disabled', 'true');
  expect(upload).toHaveFocus();
  xhr.upload.onprogress!({ loaded: 1200, total: 3000 });
  await vi.waitFor(() => expect(status).toHaveTextContent('Uploading... 40%'));
  xhr.upload.onprogress!({ loaded: 3000, total: 3000 });
  await vi.waitFor(() => expect(status).toHaveTextContent('Reading the file...'));
  await user.click(upload);
  expect(FakeXhr.sent).toHaveLength(1);
  xhr.answer(201, loadsImport);
  const heading = await screen.findByRole('heading', { name: 'Match columns' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByText('loads 2025.xlsx, 4,000 lines')).toBeInTheDocument();
});

test('the page refuses what it can tell is wrong before sending anything: another kind of file, one over 20 MB, an empty one', async () => {
  const big = file('big.csv');
  Object.defineProperty(big, 'size', { value: 20_971_521 });
  expect([fileProblem(file('loads.xls')), fileProblem(file('loads.numbers')), fileProblem(file('loads')), fileProblem(big), fileProblem(file('none.csv', 0))])
    .toEqual([IMPORT_MESSAGES.kind, IMPORT_MESSAGES.kind, IMPORT_MESSAGES.kind, IMPORT_MESSAGES.tooLarge, IMPORT_MESSAGES.empty]);
  expect([fileProblem(file('LOADS.XLSX')), fileProblem(file('loads.csv'))]).toEqual([null, null]);
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup({ applyAccept: false });
  const input = await screen.findByLabelText('File');
  await user.upload(input, file('loads.xls'));
  expect(input).toHaveAccessibleDescription(IMPORT_MESSAGES.kind);
  expect(input).toHaveAttribute('aria-invalid', 'true');
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect(FakeXhr.sent).toHaveLength(0);
  await user.upload(input, file('loads.csv'));
  expect(input).not.toHaveAttribute('aria-invalid');
});

test('a refusal is said in a fresh alert and the file stays chosen; one that may go through again offers Try again, which sends the same file', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  const upload = screen.getByRole('button', { name: 'Upload' });
  await user.click(upload);
  FakeXhr.sent[0]!.answer(422, { error: { code: 'invalid', message: IMPORT_MESSAGES.unreadable } });
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.unreadable);
  expect(within(first).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(upload).not.toHaveAttribute('aria-disabled');
  expect(screen.getByText('loads.csv, 2 KB')).toBeInTheDocument();
  await user.click(upload);
  FakeXhr.sent[1]!.answer(503, busy);
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
  expect(FakeXhr.sent).toHaveLength(3);
  expect((FakeXhr.sent[2]!.body!.get('file') as File).name).toBe('loads.csv');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('Cancel upload stops it without a word of failure, and focus is on Upload', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t12/import');
  const user = userEvent.setup();
  await user.upload(await screen.findByLabelText('File'), file('loads.csv'));
  expect(screen.queryByRole('button', { name: 'Cancel upload' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).toHaveFocus());
  expect(screen.getByRole('button', { name: 'Upload' })).not.toHaveAttribute('aria-disabled');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(document.querySelector('.import-start [role="status"]')).toHaveTextContent('');
});

test('a new table from a file starts from the app: the same page, sent to the app, landing on the new table\'s fields', async () => {
  mockApi(base);
  renderApp(<App />, '/apps/app1/import');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'New table from a file' })).toBeInTheDocument();
  expect(await screen.findByRole('link', { name: 'Back to Hauling' })).toHaveAttribute('href', '/apps/app1');
  await user.upload(screen.getByLabelText('File'), file('Deliveries 2025.csv'));
  await user.click(screen.getByRole('button', { name: 'Upload' }));
  expect(FakeXhr.sent[0]!.url).toBe('/api/apps/app1/imports');
  FakeXhr.sent[0]!.answer(201, newImport);
  await vi.waitFor(() => expect(screen.getByText('Deliveries 2025.csv, 3 lines')).toBeInTheDocument());
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'New table from a file' })).toHaveFocus());
});

test('an import that is no longer kept says so with a way back; the table page and the app page each offer their way in', async () => {
  mockApi({ ...base, 'GET /api/imports/imp1': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } },
    'GET /api/tables/t12/records': { body: { items: [], nextCursor: null } }, 'GET /api/tables/t12/forms': { body: [] }, 'GET /api/tables/t12/reports': { body: [] },
    'GET /api/apps/app1/tables': { body: [loads] }, 'GET /api/apps/app1/forms': { body: [] }, 'GET /api/apps/app1/reports': { body: [] },
    'GET /api/apps/app1/home': { body: { reportIds: [], version: 1 } } });
  const gone = renderApp(<App />, '/imports/imp1');
  expect(await screen.findByText(IMPORT_MESSAGES.gone)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to your apps' })).toHaveAttribute('href', '/');
  gone.unmount();
  const table = renderApp(<App />, '/tables/t12');
  expect(await screen.findByRole('link', { name: 'Import records' })).toHaveAttribute('href', '/tables/t12/import');
  table.unmount();
  renderApp(<App />, '/apps/app1');
  expect(await screen.findByRole('link', { name: 'New table from a file' })).toHaveAttribute('href', '/apps/app1/import');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- ImportStart`
Expected: FAIL, cannot find module `./fixtures` (and, once it is there, no heading `Import records into Loads`: the address is not a route).

- [ ] **Step 3: Write `postFile`, `api.ts`, `fixtures.ts`, `ImportStart.tsx` and the page shell `ImportPage.tsx`; add the three routes and the two links**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `TablePage.test.tsx` and `AppPage.test.tsx` pass unchanged: each gains a link and loses nothing.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a spreadsheet file is chosen and uploaded for a table or for a new one, with its progress said, and lands on its import"
```

---

### Task 11: Matching columns to fields, and a new table's fields

**Lane:** W. Built against the contract with mocked answers.

**Files:**
- Create: `web/src/import/ImportSource.tsx`, `web/src/import/ImportMatch.tsx`, `web/src/import/ImportFields.tsx`, `web/src/import/ImportMatch.test.tsx`, `web/src/import/ImportFields.test.tsx`
- Modify: `web/src/import/ImportPage.tsx` (the source part, then `ImportMatch` or `ImportFields`), `web/src/styles.css`
- Test: the two test files

**Interfaces:**
- Consumes: Task 10's `api.ts`, fixtures and `ImportPage`; the contract's types and words (`cannotText`, `requiredUnmatchedText`, `IMPORT_MESSAGES`, `NEW_FIELD_KINDS`, `NEW_FIELD_KIND_NAMES`, `BY_RECORD_NAME`); `holdProps`; `useBarPadding` (`web/src/forms/FormEditor.tsx`) for the bar that holds `Check`; `useLeaveGuard` is not used: nothing here is lost by leaving, since the import is kept and its match is proposed again.
- Produces:

```ts
// web/src/import/ImportSource.tsx
export const REMATCHED = 'The file was read again and its columns matched afresh.';
/** How the file is read: which sheet, and whether its first line is names. A change reads the file again; `onRead` is given the new view. */
export function ImportSource({ view, held, onRead }: { view: ImportView; held: boolean; onRead(view: ImportView): void });

// web/src/import/ImportMatch.tsx
export const CHECKING = 'Checking every line...';
export const examplesText = (values: readonly string[]): string;                 // `For example: T-1001, T-1002, T-1003`; `No values in the first lines.`
export const takenFromText = (field: string, from: string): string => `${field} now takes this column; ${from} is skipped.`;
export function ImportMatch({ view }: { view: ImportView });

// web/src/import/ImportFields.tsx
export function ImportFields({ view }: { view: ImportView });
```

- **`ImportSource`** is a `fieldset` with the legend `The file`: for a workbook of more than one sheet a select `Sheet` of the sheets' names; the tick `The first line holds the names of the columns`; and a status line, there from the first draw. Changing either sends `setImportSource` with both as they now are. While it is out both controls are held and keep focus, and the status line says `READING_FILE`; on success the view under `importKey` is replaced, `onRead` is called, and the status line says `REMATCHED`; a refusal is a fresh keyed alert in the part with the failure's message, and the controls go back to what the import still is.
- **`ImportMatch`** (for `target.kind` `table`):
  - Its state is one entry for each column, started from `view.match`, and started again whenever `ImportSource` reads the file again.
  - A list (`ol`, class `design-lines`) with a `fieldset` for each column, its legend the column's name. In it: `examplesText` of the column's first three values of the sample that are not empty; the select `Goes into`, whose first choice is `Skip this column` and whose others are the target's fields by name, a required one as `<name> (required)`; and, when the chosen field is a link, the select `Find the <linked table> record by`, of the field's `by` list, `Its name` first and chosen until another is.
  - Choosing a field another column has takes it from that column, which becomes skipped, and a status line under the list (there, empty, from the first draw; a new piece of text each time) says `takenFromText(<field>, <the other column's name>)`.
  - Under the list, a line for each of `target.cannot`: `cannotText(name, why)`.
  - `First lines of the file`: a heading and, in a box that scrolls inside itself (`grid-scroll`), a table whose column heads are the columns' names and whose lines are the sample.
  - A bar (`design-actions`, as the designers have): the last failure's alert, new and keyed each time; a status line that says `CHECKING` while a check is out, else `requiredUnmatchedText` of the required fields no column goes into, else `IMPORT_MESSAGES.nothingMatched` when every column is skipped, else nothing; and `Check` (`primary`) and `Choose another file`.
  - `Check` is held while its request is out and when every column is skipped (described by the status line). It sends `checkImport(id, { match })` with every column: its field or null, and `by` (null unless the field is a link and a field of the linked table was chosen). On success the view is put under `importKey` and the page goes to `importCheckPage(id)` with `ARRIVED`. A refusal with field messages puts each `match.<column>` message under that column's `Goes into` (linked by `aria-describedby`, the select `aria-invalid`) and anything else in the alert; nothing chosen changes.
  - `Choose another file` sends `discardImport` and goes to `importStartPage` of the target; it is held while a request is out.
- **`ImportFields`** (for `target.kind` `new`): `Table name` (a `TextField`, from `view.newTable.name`; a message under `name` shows there); then a `fieldset` for each column, its legend the column's name, with `examplesText`, the tick `Skip this column`, and, unless skipped, `Field name` (a text input) and `Kind` (a select of `NEW_FIELD_KINDS` by `NEW_FIELD_KIND_NAMES`), started from `view.newTable.fields`; then `First lines of the file` and the same bar, whose status line says `IMPORT_MESSAGES.newNothing` when every column is skipped. `Check` sends `checkImport(id, { newTable: { name, fields } })` with every column (a skipped one keeps the name and kind it had); `fields.<column>` messages go under that column's `Field name`, `fields` and anything else in the alert.
- Nothing on either page is wider than 360 px: a column's selects are the width of the page, one under the other.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/import/ImportMatch.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { loadsImport } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: loadsImport },
};
const column = (name: string) => screen.getByRole('group', { name });
const goesInto = (name: string) => within(column(name)).getByLabelText('Goes into') as HTMLSelectElement;
const chosen = (select: HTMLSelectElement) => select.selectedOptions[0]!.textContent;
const sent = (method: string, path: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === method && String(c[0]).endsWith(path)).map((c) => (c[1]?.body ? JSON.parse(String(c[1].body)) : null));
const fieldId = (name: string) => (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.find((f) => f.name === name)!.id;

test('each column is a part with examples of its values and where it goes, matched already where its name is a field\'s; fields that take no column say why; the first lines are shown', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1');
  expect(await screen.findByRole('heading', { name: 'Match columns' })).toBeInTheDocument();
  expect(['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Net', 'Unit'].map((name) => chosen(goesInto(name))))
    .toEqual(['Ticket', 'Date', 'Farm unit (required)', 'Truck (required)', 'Gross', 'Tare', 'Skip this column', 'Skip this column']);
  expect([...goesInto('Net').options].map((o) => o.textContent))
    .toEqual(['Skip this column', 'Ticket', 'Date', 'Farm unit (required)', 'Truck (required)', 'Gross', 'Tare', 'Notes', 'Paid']);
  expect(within(column('Ticket')).getByText('For example: T-1001, T-1002, T-1003')).toBeInTheDocument();
  expect(within(column('Unit')).getByText('No values in the first lines.')).toBeInTheDocument();
  // A link column says how its text finds the record, the record's name unless another field is chosen.
  const by = within(column('Farm Unit')).getByLabelText('Find the Farm Units record by') as HTMLSelectElement;
  expect([[...by.options].map((o) => o.textContent), chosen(by)]).toEqual([['Its name', 'Name'], 'Its name']);
  expect(within(column('Gross')).queryByLabelText(/^Find the/)).not.toBeInTheDocument();
  expect(screen.getByText("Net can't be imported into: it is calculated.")).toBeInTheDocument();
  expect(screen.getByText("Ticket photo can't be imported into: files can't be imported.")).toBeInTheDocument();
  const lines = screen.getByRole('table', { name: 'First lines of the file' });
  expect(within(lines).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Net', 'Unit']);
  expect(within(lines).getAllByRole('row')).toHaveLength(4);
  // The lines scroll inside their own box, as the grid does, so the page never scrolls sideways.
  expect(lines.closest('.grid-scroll')).not.toBeNull();
});

test('a field goes to one column: chosen for another, it is taken from the first, and the page says so; a required field with no column is said before Check', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const status = document.querySelector('.design-actions [role="status"]')!;
  expect(status).toHaveTextContent('');
  await user.selectOptions(goesInto('Unit'), 'Farm unit (required)');
  expect([chosen(goesInto('Unit')), chosen(goesInto('Farm Unit'))]).toEqual(['Farm unit (required)', 'Skip this column']);
  expect(screen.getByText('Farm unit now takes this column; Farm Unit is skipped.').closest('[role="status"]')).not.toBeNull();
  expect(within(column('Unit')).getByLabelText('Find the Farm Units record by')).toBeInTheDocument();
  await user.selectOptions(goesInto('Unit'), 'Skip this column');
  await user.selectOptions(goesInto('Truck'), 'Skip this column');
  expect(status).toHaveTextContent('Farm unit, Truck are required and have no column, so every line will have a problem.');
  for (const name of ['Ticket', 'Date', 'Gross', 'Tare']) await user.selectOptions(goesInto(name), 'Skip this column');
  expect(status).toHaveTextContent('Match at least one column to a field');
  const check = screen.getByRole('button', { name: 'Check' });
  expect(check).toHaveAttribute('aria-disabled', 'true');
  await user.click(check);
  expect(sent('POST', '/check')).toEqual([]);
});

test('Check sends every column with its field and how a link is found; while it is out the page says so and holds the button; then the page moves on', async () => {
  const checked = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, first: [], monthFirst: true, rounded: 0 } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/check': { body: checked } }, ['POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(within(column('Farm Unit')).getByLabelText('Find the Farm Units record by'), 'Name');
  const check = screen.getByRole('button', { name: 'Check' });
  await user.click(check);
  expect(check).toHaveAttribute('aria-disabled', 'true');
  expect(check).toHaveFocus();
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent('Checking every line...');
  await user.click(check);
  gate('POST /api/imports/imp1/check').release();
  await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Match columns' })).not.toBeInTheDocument());
  const unitName = (loadsImport.target as Extract<ImportView['target'], { kind: 'table' }>).fields.find((f) => f.name === 'Farm unit')!.link!.by[1]!.fieldId;
  expect(sent('POST', '/check')).toEqual([{ match: [
    { column: 0, fieldId: fieldId('Ticket'), by: null }, { column: 1, fieldId: fieldId('Date'), by: null }, { column: 2, fieldId: fieldId('Farm unit'), by: unitName },
    { column: 3, fieldId: fieldId('Truck'), by: null }, { column: 4, fieldId: fieldId('Gross'), by: null }, { column: 5, fieldId: fieldId('Tare'), by: null },
    { column: 6, fieldId: null, by: null }, { column: 7, fieldId: null, by: null }] }]);
});

test('a refused check puts each message at its column and the rest in a fresh alert, and nothing chosen changes', async () => {
  mockApi({ ...base, 'POST /api/imports/imp1/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { 'match.2': IMPORT_MESSAGES.matchBy, match: IMPORT_MESSAGES.match } } } } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  const first = await screen.findByRole('alert');
  expect(first).toHaveTextContent(IMPORT_MESSAGES.match);
  expect(goesInto('Farm Unit')).toHaveAccessibleDescription(IMPORT_MESSAGES.matchBy);
  expect(goesInto('Farm Unit')).toHaveAttribute('aria-invalid', 'true');
  expect(goesInto('Ticket')).not.toHaveAttribute('aria-invalid');
  expect(chosen(goesInto('Net'))).toBe('Notes');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
});

test('the sheet and the first-line tick read the file again: the controls are held meanwhile, the columns are matched afresh, and the page says so', async () => {
  const unnamed = { ...loadsImport, source: { ...loadsImport.source, firstLineNames: false, lines: 4001, columns: ['Column A', 'Column B', 'Column C', 'Column D', 'Column E', 'Column F', 'Column G', 'Column H'] },
    match: loadsImport.match!.map((m) => ({ ...m, fieldId: null })) };
  const gate = mockApiGated({ ...base, 'PUT /api/imports/imp1/source': { body: unnamed } }, ['PUT /api/imports/imp1/source']);
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  const part = screen.getByRole('group', { name: 'The file' });
  const sheet = within(part).getByLabelText('Sheet') as HTMLSelectElement;
  expect([[...sheet.options].map((o) => o.textContent), chosen(sheet)]).toEqual([['Loads', 'Notes'], 'Loads']);
  const tick = within(part).getByLabelText('The first line holds the names of the columns');
  expect(tick).toBeChecked();
  const status = within(part).getByRole('status');
  expect(status).toHaveTextContent('');
  await user.selectOptions(goesInto('Net'), 'Notes');
  await user.click(tick);
  expect(sent('PUT', '/source')).toEqual([{ sheet: 0, firstLineNames: false }]);
  expect(status).toHaveTextContent('Reading the file...');
  expect([tick.getAttribute('aria-disabled'), sheet.getAttribute('aria-disabled')]).toEqual(['true', 'true']);
  expect(tick).toHaveFocus();
  gate('PUT /api/imports/imp1/source').release();
  await vi.waitFor(() => expect(status).toHaveTextContent('The file was read again and its columns matched afresh.'));
  expect(tick).not.toBeChecked();
  expect(chosen(goesInto('Column G'))).toBe('Skip this column');
  expect(screen.getByText('loads 2025.xlsx, 4,001 lines')).toBeInTheDocument();
  // A refusal leaves the import as it is and says why.
  gate('PUT /api/imports/imp1/source').after = { status: 422, body: { error: { code: 'invalid', message: IMPORT_MESSAGES.noLines } } };
  await user.selectOptions(sheet, 'Notes');
  gate('PUT /api/imports/imp1/source').release();
  expect(await within(part).findByRole('alert')).toHaveTextContent(IMPORT_MESSAGES.noLines);
  expect(chosen(sheet)).toBe('Loads');
});

test('Choose another file discards the import and goes back to choosing one for the same table', async () => {
  mockApi({ ...base, 'DELETE /api/imports/imp1': { status: 204 } });
  renderApp(<App />, '/imports/imp1');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Match columns' });
  await user.click(screen.getByRole('button', { name: 'Choose another file' }));
  expect(await screen.findByRole('heading', { name: 'Import records into Loads' })).toBeInTheDocument();
  expect(sent('DELETE', '/api/imports/imp1')).toEqual([null]);
});
```

```tsx
// web/src/import/ImportFields.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES } from '@shortline/shared/import';
import { App } from '../App';
import { mockApi, owner, renderApp } from '../test-utils';
import { newImport } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/imports/imp2': { body: newImport },
};
const column = (name: string) => screen.getByRole('group', { name });
const checks = () => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith('/check')).map((c) => JSON.parse(String(c[1]?.body)));

test('each column is offered as a field with its guessed kind; the table and the fields can be renamed, a kind changed, a column skipped; Check sends them all', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { body: { ...newImport, state: 'checked', check: { ready: 3, problemLines: 0, first: [], monthFirst: false, rounded: 0 } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  expect(await screen.findByRole('heading', { name: 'New table from a file' })).toBeInTheDocument();
  expect(screen.getByLabelText('Table name')).toHaveValue('Deliveries 2025');
  const kinds = ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'].map((name) => (within(column(name)).getByLabelText('Kind') as HTMLSelectElement));
  expect(kinds.map((k) => k.selectedOptions[0]!.textContent)).toEqual(['Text', 'Date', 'Choice list', 'Number', 'Checkbox']);
  expect([...kinds[0]!.options].map((o) => o.textContent)).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list']);
  expect(within(column('Crop')).getByText('For example: Potatoes, Sweet corn, Potatoes')).toBeInTheDocument();

  await user.clear(screen.getByLabelText('Table name'));
  await user.type(screen.getByLabelText('Table name'), 'Deliveries');
  const name = within(column('Hauled')).getByLabelText('Field name');
  await user.clear(name);
  await user.type(name, 'Date');
  await user.selectOptions(within(column('Crop')).getByLabelText('Kind'), 'Text');
  const skip = within(column('Paid')).getByLabelText('Skip this column');
  await user.click(skip);
  expect(skip).toHaveFocus();
  expect(within(column('Paid')).queryByLabelText('Field name')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(checks()).toHaveLength(1));
  expect(checks()[0]).toEqual({ newTable: { name: 'Deliveries', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Date', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'text' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] } });
});

test('a refused check says what is wrong at the table\'s name and at each field, and what was typed stays; with every column skipped Check is held and says why', async () => {
  mockApi({ ...base, 'POST /api/imports/imp2/check': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { name: "Table name can't be blank", 'fields.1': IMPORT_MESSAGES.newName, 'fields.2': IMPORT_MESSAGES.tooManyChoices } } } } });
  renderApp(<App />, '/imports/imp2');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'New table from a file' });
  const hauled = within(column('Hauled')).getByLabelText('Field name');
  await user.clear(hauled);
  await user.type(hauled, 'Ticket');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  await vi.waitFor(() => expect(screen.getByLabelText('Table name')).toHaveAccessibleDescription("Table name can't be blank"));
  expect(hauled).toHaveAccessibleDescription(IMPORT_MESSAGES.newName);
  expect(within(column('Crop')).getByLabelText('Field name')).toHaveAccessibleDescription(IMPORT_MESSAGES.tooManyChoices);
  expect(hauled).toHaveValue('Ticket');
  for (const col of ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid']) await user.click(within(column(col)).getByLabelText('Skip this column'));
  expect(document.querySelector('.design-actions [role="status"]')).toHaveTextContent(IMPORT_MESSAGES.newNothing);
  expect(screen.getByRole('button', { name: 'Check' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(screen.getByRole('button', { name: 'Check' }));
  expect(checks()).toHaveLength(1);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- ImportMatch ImportFields`
Expected: FAIL: no group named `Ticket` is found under `Match columns`, and no `Table name` under `New table from a file`.

- [ ] **Step 3: Write `ImportSource.tsx`, `ImportMatch.tsx` and `ImportFields.tsx`, put them on `ImportPage`, and style them**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a file's columns are matched to a table's fields or made the fields of a new table, with the file read again when its sheet or first line is changed"
```

---

### Task 12: A file uploaded and matched in a browser

**Lane:** W. **Checkpoint 2:** Tasks 7 to 11 are merged; both engineers close what the test shows.

**Files:**
- Create: `e2e/sheets.ts`
- Modify: `e2e/smoke.spec.ts` (one test)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route of Tasks 9 to 11; `signUp`, `newApp`, `press`, `shot`, `expectNoSidewaysScroll`, `middayZone` as they are.
- Produces:

```ts
// e2e/sheets.ts
/** A CSV file's bytes: the names, then the lines, cells quoted where they must be. */
export function csvFile(names: string[], lines: string[][]): Buffer;
/** A workbook's bytes (.xlsx) with one sheet of these lines, the first its names: text cells as inline text, numbers as numbers, a `Date` as a day in a date's format. Entries are stored, not deflated, with their checksums. */
export function workbookFile(sheet: string, lines: (string | number | Date)[][]): Buffer;
/** `count` loads of last year for the Load sheets template's tables, with the problems of `bad` (by line number of the sheet) put in. */
export function lastYearsLoads(count: number, bad?: Record<number, Partial<Record<'Date' | 'Farm Unit' | 'Truck' | 'Gross', string>>>): (string | number | Date)[][];
```

`workbookFile` writes six parts (`[Content_Types].xml`, `_rels/.rels`, `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/styles.xml` with one date format, `xl/worksheets/sheet1.xml`) into a zip of stored entries with `crc32` from `node:zlib`; it is some thirty lines, and it is written here and not taken from the server so that the browser tests read a workbook the server's writer did not make. `lastYearsLoads` gives the names `Ticket`, `Date`, `Farm Unit`, `Crop`, `Truck`, `Gross`, `Tare`, `Net`, then `count` lines: tickets `L-00001` on, days of last October and November as `Date` values, farm units `North 40` and `South 80`, crops `Potatoes` and `Sweet corn`, trucks `Truck 1` and `Truck 2` in turn, gross and tare as numbers and net their difference.

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added; `csvFile` and `lastYearsLoads` are imported from './sheets.ts')
test.describe(() => {
  test.use({ timezoneId: middayZone() });

  test('import, the first steps: a file is uploaded for a table and its columns are matched by name; the same file offered as a new table has kinds guessed; nothing is added', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // an app is made from a template and two files are uploaded and read; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Load sheets');
    const lines = lastYearsLoads(8);
    const file = { name: 'loads last year.csv', mimeType: 'text/csv', buffer: csvFile(lines[0] as string[], lines.slice(1).map((l) => l.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c))))) };

    await page.getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, page.getByRole('link', { name: 'Import records' }));
    await expect(page.getByRole('heading', { name: 'Import records into Loads' })).toBeVisible();
    await page.getByLabel('File', { exact: true }).setInputFiles(file);
    await expect(page.getByText(/^loads last year\.csv, /)).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-start');
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));

    const heading = page.getByRole('heading', { name: 'Match columns' });
    await expect(heading).toBeFocused();
    await expect(page.getByText('loads last year.csv, 8 lines')).toBeVisible();
    const goesInto = (column: string) => page.getByRole('group', { name: column, exact: true }).getByLabel('Goes into');
    for (const [column, field] of [['Ticket', 'Ticket'], ['Date', 'Date'], ['Farm Unit', 'Farm unit (required)'], ['Crop', 'Crop'], ['Truck', 'Truck (required)'], ['Gross', 'Gross'], ['Tare', 'Tare'], ['Net', 'Skip this column']]) {
      await expect(goesInto(column).locator('option:checked')).toHaveText(field);
    }
    await expect(page.getByRole('group', { name: 'Farm Unit', exact: true }).getByLabel('Find the Farm Units record by').locator('option:checked')).toHaveText('Its name');
    await expect(page.getByText("Net can't be imported into: it is calculated.")).toBeVisible();
    await expect(page.getByText("Ticket photo can't be imported into: files can't be imported.")).toBeVisible();
    await expect(page.getByRole('group', { name: 'Ticket', exact: true }).getByText('For example: L-00001, L-00002, L-00003')).toBeVisible();
    await expect(page.getByRole('table', { name: 'First lines of the file' }).getByRole('row')).toHaveCount(9);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-match');

    // Read without a line of names: the columns are lettered, there is one line more, and nothing is matched by name.
    const tick = page.getByLabel('The first line holds the names of the columns');
    await press(info, tick);
    await expect(page.getByText('The file was read again and its columns matched afresh.')).toBeVisible();
    await expect(page.getByText('loads last year.csv, 9 lines')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Column A', exact: true }).getByLabel('Goes into').locator('option:checked')).toHaveText('Skip this column');
    await expect(tick).not.toBeChecked();
    await press(info, tick);
    await expect(goesInto('Ticket').locator('option:checked')).toHaveText('Ticket');

    // The same file as a new table: a field for each column, its kind guessed from every value.
    await page.goto(app.url);
    await press(info, page.getByRole('link', { name: 'New table from a file' }));
    await page.getByLabel('File', { exact: true }).setInputFiles(file);
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'New table from a file' })).toBeFocused();
    await expect(page.getByLabel('Table name')).toHaveValue('loads last year');
    for (const [column, kind] of [['Ticket', 'Text'], ['Date', 'Date'], ['Farm Unit', 'Choice list'], ['Crop', 'Choice list'], ['Truck', 'Choice list'], ['Gross', 'Number'], ['Tare', 'Number'], ['Net', 'Number']]) {
      await expect(page.getByRole('group', { name: column, exact: true }).getByLabel('Kind').locator('option:checked')).toHaveText(kind);
    }
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-new-table');

    // Nothing was added and no table was made: the app has its four tables, and Loads its four examples.
    await page.goto(app.url);
    await expect(page.getByRole('link', { name: 'loads last year', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'Open Loads this month' }).click();
    await expect(page.getByText('3 records', { exact: true })).toBeVisible();
  });
});
```

- [ ] **Step 2: Run it**

Run: `npm run e2e`
Expected: the new test passes in `desktop`, `phone` and `phone-webkit` with every earlier test: 19 passed and 1 skipped in `desktop`, 20 passed in each phone project.

- [ ] **Step 3: Close any gap the test shows, in the page or the service that has it**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, with the screenshots `import-start`, `import-match` and `import-new-table` for each project.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: a file uploaded for a table and for a new table in a browser, its columns matched and its kinds guessed"
```

---

### Task 13: Check: every line judged, and the problem file

**Lane:** S.

**Files:**
- Create: `server/src/import/judge.ts`, `server/test/importing.ts` (the Loads table and the file the check and import tests share), `server/test/import-check.test.ts`
- Modify: `server/src/import/service.ts` (`checkImport`, `problemFile`), `server/src/import/routes.ts` (`POST …/check`, `GET …/problems`)
- Test: `server/test/import-check.test.ts`

**Interfaces:**
- Consumes: the kept import, `ownImport`, `ReadSlots`, the view (Task 9); `openSheet` (Task 8); the readers, `cellText`, `plainText`, `isBlankLine`, `KindGuess` (Task 7); `RecordStore.bulkAdd` and `matchText` (Task 2); `validateRecordInput` (`server/src/records/validate.ts`), the validator the store runs, for a table that does not exist yet; `checkName` (`server/src/lib/common.ts`); `writeCsv` and its guard (`server/src/export/csv.ts`), `ExportCell`; `claimUpload`, `abandonUpload`, `queueRemoval` (`server/src/files/meta.ts`); `contentDisposition` (`server/src/files/routes.ts`) and `FILE_SIZE_HEADER` (`server/src/reports/routes.ts`), as the export's answer uses them; `problemText`, `linkProblem`, `PROBLEM_COLUMNS` and the import's messages (Task 0).
- Produces:

```ts
// server/src/import/judge.ts
/** A match as sent, checked against the import: an entry for every column. Throws the field messages (`match`, `match.<column>`). */
export function checkedMatch(raw: unknown, columns: readonly string[], fields: readonly ImportField[]): ColumnMatch[];
/** A new table as sent, checked: its name, and a field for every column. Throws the field messages (`name`, `fields`, `fields.<column>`). */
export function checkedNewTable(raw: unknown, columns: readonly string[]): NewTable;
/** A column that goes into a field: where it is in the file, what the file calls it, its field, and for a link the linked table and what its text names. */
export interface JudgedColumn { index: number; name: string; field: FieldDef; target: TableDef | null; by: string | null }
/** The records link columns' texts name, each text asked of the store once however many lines hold it. */
export class LinkFinder {
  constructor(store: RecordStore, ctx: AccessContext);
  /** Asks the store about the texts of these lines' link columns it has not asked about before: one `matchText` for each linked table and `by` with any. */
  learn(lines: readonly SheetLine[], columns: readonly JudgedColumn[]): Promise<void>;
  /** What was learned of a text: how many records it names and the first; a text never learned names none. */
  found(tableId: string, by: string | null, text: string): { matches: number; id: string | null };
}
export interface Judged { line: number; cells: ImportCell[]; input: Record<string, unknown> | null; problems: ImportProblem[]; monthFirst: boolean; rounded: number }
/** One line judged: each matched cell read as its field's value, a link found, then the record checked as `create` would check it (`problems`). `input` is the record to add when nothing is wrong. */
export function judgeLine(line: SheetLine, columns: readonly JudgedColumn[], problems: BulkAdd['problems'], fields: readonly FieldDef[], finder: LinkFinder): Judged;

// server/src/import/service.ts
export function checkImport(deps: ImportDeps, me: Me, importId: string, raw: unknown): Promise<ImportView>;
/** The stored problem file of an import's last check, and the name it is sent under: `<file name> problems.csv`. */
export function problemFile(deps: ImportDeps, me: Me, importId: string): Promise<{ read: ReadFile; name: string }>;
```

- **`checkedMatch`**: the body's `match` must be a list (else `match`: `IMPORT_MESSAGES.match`) with exactly one entry for each column of the source, each column once (else the same); an entry's `fieldId` is null or the id of one of the target's fields (else `match.<column>`: `matchField`); a field is named by one entry at most (the later ones get `match.<column>`: `matchOnce`); `by` is null, or, for a link field, one of that field's `link.by` ids (else `match.<column>`: `matchBy`), and is read as null for any other field; at least one entry names a field (else `match`: `nothingMatched`). Every message is found before any is thrown.
- **`checkedNewTable`**: `name` by `checkName(raw, 'Table')` (its problem under `name`); `fields` a list with one entry for each column, each once (else `fields`: `IMPORT_MESSAGES.match`); a kept entry's `kind` one of `NEW_FIELD_KINDS` (else `fields.<column>`: `newKind`) and its `name` by `checkName(raw, 'Field')`, different from every other kept name ignoring case (else `fields.<column>`: the name's own problem, or `newName`); at least one kept (else `fields`: `newNothing`).
- **`judgeLine`**, for each column in order: the cell (nothing when the line is shorter) is read by the field's type with Task 7's readers (`readChoice` with the field's choices); for a link, `plainText` of the cell is looked up with `finder.found`, nothing when empty, the record's id when exactly one record matches, else the problem `linkProblem(matches, target.name)`. A cell that cannot be read is a problem `{ line, column: <the column's name>, text: cellText(cell), message }`, and its field is left out of the record. Then `problems(input)` is asked, and each message for a field that has no problem yet is added as `{ line, column, text: null, message }`, `column` the name of the column that goes into the field, or the field's own name when none does (a required field left unmatched). So the problems of a line come in the order of the file's columns, then the validator's in field order. `monthFirst` and `rounded` carry the readers' notes.
- **`checkImport`**, for an import that is not yet imported (else `conflict`, `finished`):
  1. The body is checked against the target (`checkedMatch` with the view's fields, or `checkedNewTable`; a body of the other kind is the list's message). Nothing is read before it holds.
  2. For a table: `store.bulkAdd(ctx, table)` (so the right to add is asked again), the linked tables read once (`getTables`), and the columns built. For a new table: a table of fields made only for the check, each kept column a field of its kind with an id of its own and, for a choice, no choices yet; `problems` is `validateRecordInput(fields, input, 'create', new Set())`, the validator the store runs, and a choice column is read as text, its different values collected (`KindGuess.choices()`): more than 100 is the field message `fields.<column>`: `tooManyChoices`, thrown once the file is read.
  3. With a read slot, the file is opened and its sheet read once, the names line and blank lines passed over, `IMPORT_LIMITS.batch` lines at a time: `finder.learn`, then `judgeLine` for each. A line with no problem is counted ready; the first `problemsShown` problems are kept; every line with a problem is written to the problem file as it is judged.
  4. **The problem file** is written by `writeCsv` into the file store through a `PassThrough`, under a new id claimed first (`claimUpload`), so it is removed by the sweep like every stored file: its names are `PROBLEM_COLUMNS.line`, `PROBLEM_COLUMNS.problem` and the file's own columns; each line is its number in the file (a number cell), its problems' `problemText` joined by `; `, then its cells: nothing as nothing, a number cell as a number, a day as a day, everything else as text (`cellText`), which the writer guards; text that is a plain negative number (`-120`, `-0.5`) is written as that number, so a weight below zero is not given an apostrophe. A check that finds no problem line removes the file it began (`abandonUpload`) and stores no id.
  5. The row is updated in one statement: `setup` as sent, `state` `checked`, `checked` (the `ImportCheck` and a new table's choices by column), `problems_file_id`; the problem file of the check before, if any, is queued for removal. The answer is the view.
  Whatever throws after the claim abandons the problem file; the row is then as it was.
- **`problemFile`**: the row's `problems_file_id`, else `not_found`; `files.get(fileKey(accountId, id))`, a missing file being `not_found` with `IMPORT_MESSAGES.gone`. The route sends it as the export sends a file: `content-type` of a CSV file, `content-length` and `x-file-size`, `content-disposition` an attachment named `cleanFileName('<file name without its extension> problems.csv')`, `cache-control: no-store`, `x-content-type-options: nosniff`.
- Nothing is added by a check, however often it is run.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/importing.ts
// Loads, with a tick and a choice list as well, and last year's loads as an office kept them: for the check and import tests.
import { type ColumnMatch, type ImportView } from '@shortline/shared/import';
import { cellText } from '../src/import/cells.js';
import { decodeText, readCsv } from '../src/import/csv.js';
import { addField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import type { Harness } from './harness.js';
import { buildHauling } from './hauling.js';
import { csvOf } from './sheets.js';

export const NAMES = ['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Paid', 'Grade', 'Notes'];
/** Two good lines, five with something wrong, and a blank one. The numbers are the lines' own in the sheet, whose first line is the names. */
export const LINES: string[][] = [
  /* 2 */ ['T-1', '10/3/2025', 'North 40', 'Truck 1', '"80,140"', '30020', 'yes', 'no. 2', 'ok'],
  /* 3 */ ['T-2', '13/45/2025', 'North 40', 'Truck 1', '80000', '30000', '', '', ''],
  /* 4 */ ['T-3', '2025-10-04', 'North 4O', 'Truck 1', '80000', '30000', '', '', ''],
  /* 5 */ ['T-4', '2025-10-04', '', 'Truck 1', 'heavy', '30000', 'maybe', 'No. 9', ''],
  /* 6 */ ['', '', '', '', '', '', '', '', ''],
  /* 7 */ ['T-5', '3 Oct 2025', ' south 80 ', 'TRUCK 2', '(120)', '0.1234567', 'x', 'No. 1', "'=SUM(1)"],
  /* 8 */ ['T-6', '10/3/25', 'South 80', 'Truck 9', '1', '1', '', '', ''],
  /* 9 */ ['T-7', '2025-10-05', 'North 4O', 'Truck 1', '-120', '30000', '', '', '=SUM(1)'],
];

export async function importing(make: () => Promise<Harness>) {
  const s = await buildHauling(make);
  const paid = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Paid', type: 'checkbox' })).id;
  const grade = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Grade', type: 'choice', options: ['No. 1', 'No. 2'] })).id;
  await s.reload();
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, cookie = s.cookie) =>
    s.h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const upload = async (bytes: Buffer, name = 'loads 2025.csv', url = `/api/tables/${s.loads.id}/imports`) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(bytes)], name));
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie }, payload: form });
    expect(res.statusCode).toBe(201);
    return res.json() as ImportView;
  };
  const check = (view: ImportView, match: ColumnMatch[] | null = view.match) => call('POST', `/api/imports/${view.id}/check`, { match });
  const count = async () => (await s.h.pool.query<{ n: number }>(`select count(*)::int as n from ${qualified(s.ctx.accountId, s.loads.id)}`)).rows[0]!.n;
  /** The problem file of an import's last check: its answer, and its lines as cells. */
  const problemLines = async (view: ImportView) => {
    const res = await call('GET', `/api/imports/${view.id}/problems`);
    expect(res.statusCode).toBe(200);
    return { res, lines: [...readCsv(decodeText(res.rawPayload))].map((l) => l.cells.map(cellText)) };
  };
  return { s, paid, grade, call, upload, check, count, problemLines, file: csvOf(NAMES, LINES) };
}
```

```ts
// server/test/import-check.test.ts
import type { Me } from '@shortline/shared';
import { IMPORT_MESSAGES as M, type ColumnMatch, type ImportView } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import type { FilesLog } from '../src/files/meta.js';
import { ReadSlots, checkImport } from '../src/import/service.js';
import { RecordStore } from '../src/records/store.js';
import { expectFilesAgree, queuedIds } from './files.js';
import { trackHarnesses } from './harness.js';
import { LINES, NAMES, importing } from './importing.js';
import { csvOf } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const setup = () => importing(makeHarness);

test('every line is judged as the store would judge its record: the ready lines counted, each problem said by its line, column and cell, and nothing added', async () => {
  const { s, upload, check, count, call, file } = await setup();
  const view = await upload(file);
  expect(view.source.lines).toBe(7);
  expect(view.match!.every((m) => m.fieldId !== null)).toBe(true);
  const res = await check(view);
  expect(res.statusCode).toBe(200);
  const checked = res.json() as ImportView;
  expect(checked).toMatchObject({ id: view.id, state: 'checked', result: null, match: view.match, check: { ready: 2, problemLines: 5, monthFirst: true, rounded: 1 } });
  expect(checked.check!.first).toEqual([
    { line: 3, column: 'Date', text: '13/45/2025', message: M.notDate },
    { line: 4, column: 'Farm Unit', text: 'North 4O', message: 'matches no record in Farm Units' },
    { line: 5, column: 'Gross', text: 'heavy', message: M.notNumber },
    { line: 5, column: 'Paid', text: 'maybe', message: M.notYesNo },
    { line: 5, column: 'Grade', text: 'No. 9', message: M.notChoice },
    { line: 5, column: 'Farm Unit', text: null, message: 'This field is required' },
    { line: 8, column: 'Date', text: '10/3/25', message: M.twoDigitYear },
    { line: 8, column: 'Truck', text: 'Truck 9', message: 'matches no record in Trucks' },
    { line: 9, column: 'Farm Unit', text: 'North 4O', message: 'matches no record in Farm Units' },
  ]);
  expect(await count()).toBe(0);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toEqual(checked);
  // Checked again, the same answer, and still nothing added.
  expect((await check(checked)).json()).toMatchObject({ check: checked.check });
  expect(await count()).toBe(0);
  await expectFilesAgree(s.h);
});

test('the problem file has every line with a problem, as the file had it, under a column that says what to fix; it is written by the export\'s writer, guard and all', async () => {
  const { s, upload, check, problemLines, call, file } = await setup();
  const view = await upload(file);
  await check(view);
  const { res, lines } = await problemLines(view);
  expect(lines).toEqual([
    ['Line in file', 'What to fix', ...NAMES],
    ['3', 'Date "13/45/2025" is not a date', 'T-2', '13/45/2025', 'North 40', 'Truck 1', '80000', '30000', '', '', ''],
    ['4', 'Farm Unit "North 4O" matches no record in Farm Units', 'T-3', '2025-10-04', 'North 4O', 'Truck 1', '80000', '30000', '', '', ''],
    ['5', 'Gross "heavy" is not a number; Paid "maybe" is not yes or no; Grade "No. 9" is not one of the choices; Farm Unit: This field is required',
      'T-4', '2025-10-04', '', 'Truck 1', 'heavy', '30000', 'maybe', 'No. 9', ''],
    ['8', 'Date "10/3/25" is not a date: write the year with four digits; Truck "Truck 9" matches no record in Trucks', 'T-6', '10/3/25', 'South 80', 'Truck 9', '1', '1', '', '', ''],
    ['9', 'Farm Unit "North 4O" matches no record in Farm Units', 'T-7', '2025-10-05', 'North 4O', 'Truck 1', '-120', '30000', '', '', "'=SUM(1)"],
  ]);
  // A weight below zero carries no apostrophe; text a spreadsheet would run does.
  expect(res.payload).toContain(',-120,30000,,,\'=SUM(1)\r\n');
  expect(res.payload.charCodeAt(0)).toBe(0xfeff);
  expect(res.headers).toMatchObject({
    'content-type': 'text/csv; charset=utf-8', 'content-length': String(res.rawPayload.length), 'x-file-size': String(res.rawPayload.length),
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  expect(String(res.headers['content-disposition'])).toMatch(/^attachment; filename="loads 2025 problems\.csv"/);

  // A check that finds nothing wrong keeps no problem file, and the one before it is on its way out.
  const before = (await s.h.pool.query<{ id: string }>('select problems_file_id as id from core.imports')).rows[0]!.id;
  const fine = await upload(csvOf(NAMES, [LINES[0]!]), 'fine.csv');
  expect((await check(fine)).json().check).toMatchObject({ ready: 1, problemLines: 0, first: [] });
  expect((await call('GET', `/api/imports/${fine.id}/problems`)).statusCode).toBe(404);
  const again = await check(view, view.match!.map((m) => (m.column === 1 ? { ...m, fieldId: null } : m)));
  // Without the date, line 3 has nothing wrong with it.
  expect(again.json().check).toMatchObject({ ready: 3, problemLines: 4 });
  const due = await s.h.pool.query<{ file_id: string }>('select file_id from core.file_removals where not_before <= now()');
  expect(due.rows.map((r) => r.file_id)).toEqual([before]);
  expect((await queuedIds(s.h)).length).toBe(4);   // two imports' files, the first check's problem file (due), the second check's
  await expectFilesAgree(s.h);
});

test('a link column finds its record by name whatever its capitals and spaces, or by a chosen field; two records of one name are a problem that says how many; each text is asked of the store once', async () => {
  const { s, upload, check } = await setup();
  await s.store.create(s.ctx, s.trucks, { [s.f.truckName]: 'truck 1' });
  const lines = Array.from({ length: 1200 }, (_, i) => [`T-${i}`, '2025-10-03', i % 2 ? 'NORTH 40' : ' south 80', i === 7 ? 'Truck 1' : 'Truck 2', '1', '1', '', '', '']);
  const view = await upload(csvOf(NAMES, lines));
  const sent: string[] = [];
  const query = s.h.pool.query.bind(s.h.pool) as (...a: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(s.h.pool, 'query').mockImplementation(((...a: unknown[]) => {
    sent.push(String(a[0]));
    return query(...a);
  }) as never);
  let res: Awaited<ReturnType<typeof check>>;
  try {
    res = await check(view);
  } finally {
    spy.mockRestore();
  }
  expect(res.json().check).toMatchObject({ ready: 1199, problemLines: 1, first: [{ line: 9, column: 'Truck', text: 'Truck 1', message: 'matches 2 records in Trucks' }] });
  // Three batches, two link columns, four different texts in all: two statements, both in the first batch.
  expect(sent.filter((sql) => /with ordinality as u\(text, n\)/.test(sql))).toHaveLength(2);
  // By a chosen field of the linked table: the same texts, found by Name.
  const byName = view.match!.map((m) => (m.fieldId === s.f.unit ? { ...m, by: s.f.unitName } : m));
  expect((await check(view, byName)).json().check).toMatchObject({ ready: 1199, problemLines: 1 });
});

test('a match that does not hold is refused at its place before the file is read, every problem at once', async () => {
  const { s, upload, check, call, file } = await setup();
  const view = await upload(file);
  const m = view.match!;
  const set = (column: number, change: Partial<ColumnMatch>) => m.map((e) => (e.column === column ? { ...e, ...change } : e));
  const cases: [unknown, Record<string, string>][] = [
    [null, { match: M.match }], ['x', { match: M.match }], [m.slice(1), { match: M.match }], [[...m, m[0]], { match: M.match }], [[...m.slice(1), { ...m[1], column: 1 }], { match: M.match }],
    [m.map((e) => ({ ...e, fieldId: null })), { match: M.nothingMatched }],
    [set(0, { fieldId: s.f.net }), { 'match.0': M.matchField }], [set(0, { fieldId: 'nope' }), { 'match.0': M.matchField }], [set(0, { fieldId: s.f.unitName }), { 'match.0': M.matchField }],
    [set(8, { fieldId: s.f.ticket }), { 'match.8': M.matchOnce }],
    [set(2, { by: s.f.truckName }), { 'match.2': M.matchBy }], [set(2, { by: 'nope' }), { 'match.2': M.matchBy }],
    [set(8, { fieldId: s.f.ticket }).map((e) => (e.column === 2 ? { ...e, by: 'x' } : e)), { 'match.8': M.matchOnce, 'match.2': M.matchBy }],
  ];
  for (const [match, fields] of cases) {
    const res = await call('POST', `/api/imports/${view.id}/check`, { match });
    expect([JSON.stringify(match).slice(0, 60), res.statusCode, res.json().error]).toEqual([JSON.stringify(match).slice(0, 60), 422, { code: 'invalid', message: 'Some fields need attention', fields }]);
  }
  expect((await call('POST', `/api/imports/${view.id}/check`, { newTable: { name: 'x', fields: [] } })).json().error.fields).toEqual({ match: M.match });
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toMatchObject({ state: 'uploaded', check: null });
  // `by` on a field that is not a link is not kept.
  expect((await check(view, set(0, { by: s.f.unitName }))).json().match[0]).toEqual({ column: 0, fieldId: s.f.ticket, by: null });
});

test('a new table from a file is checked with the kinds chosen: each column read as its kind, a choice list made of its values, too many of them refused at the column', async () => {
  const { s, call, upload } = await setup();
  const lines = [['00123', '10/3/2025', 'Potatoes', '25.06', 'yes'], ['00124', 'soon', 'potatoes', 'heavy', 'no'], ['00125', '2025-10-04', 'Sweet corn', '(1.5)', '']];
  const view = await upload(csvOf(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'], lines), 'Deliveries 2025.csv', `/api/apps/${s.ctx.appId}/imports`);
  const table = { name: 'Deliveries', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] };
  const res = await call('POST', `/api/imports/${view.id}/check`, { newTable: table });
  expect(res.json()).toMatchObject({ state: 'checked', newTable: table, match: null, check: { ready: 2, problemLines: 1, monthFirst: true,
    first: [{ line: 3, column: 'Hauled', text: 'soon', message: M.notDate }, { line: 3, column: 'Tons', text: 'heavy', message: M.notNumber }] } });
  expect((await s.h.pool.query('select 1 from core.tables where name = $1', ['Deliveries'])).rowCount).toBe(0);
  const field = (column: number, change: object) => ({ ...table, fields: table.fields.map((f) => (f.column === column ? { ...f, ...change } : f)) });
  const cases: [unknown, Record<string, string>][] = [
    [{ ...table, name: ' ' }, { name: "Table name can't be blank" }], [field(1, { name: 'ticket' }), { 'fields.1': M.newName }], [field(1, { name: '' }), { 'fields.1': "Field name can't be blank" }],
    [field(0, { kind: 'link' }), { 'fields.0': M.newKind }], [{ ...table, fields: table.fields.map((f) => ({ ...f, skip: true })) }, { fields: M.newNothing }],
    [{ ...table, fields: table.fields.slice(1) }, { fields: M.match }], [{ name: 'x' }, { fields: M.match }],
    [field(4, { name: 'Ticket' }), {}],
  ];
  for (const [newTable, fields] of cases) {
    const refused = await call('POST', `/api/imports/${view.id}/check`, { newTable });
    if (Object.keys(fields).length === 0) expect(refused.statusCode).toBe(200);   // a skipped column's name is nobody's business
    else expect([refused.statusCode, refused.json().error.fields]).toEqual([422, fields]);
  }
  const many = await upload(csvOf(['Code'], Array.from({ length: 202 }, (_, i) => [`C${i % 101}`])), 'codes.csv', `/api/apps/${s.ctx.appId}/imports`);
  const tooMany = await call('POST', `/api/imports/${many.id}/check`, { newTable: { name: 'Codes', fields: [{ column: 0, skip: false, name: 'Code', kind: 'choice' }] } });
  expect([tooMany.statusCode, tooMany.json().error.fields]).toEqual([422, { 'fields.0': M.tooManyChoices }]);
});

test('the check says dates were read month first only when one was, counts the numbers it rounded, and passes over a required field that has no column on every line', async () => {
  const { upload, check } = await setup();
  const iso = await upload(csvOf(NAMES, [['T-1', '2025-10-03', 'North 40', 'Truck 1', '1.5', '1', '', '', ''], ['T-2', '3 Oct 2025', 'North 40', 'Truck 1', '1.0000001', '2.00000049', '', '', '']]), 'iso.csv');
  expect((await check(iso)).json().check).toMatchObject({ ready: 2, problemLines: 0, monthFirst: false, rounded: 2 });
  const noTruck = iso.match!.map((m) => (m.column === 3 ? { ...m, fieldId: null } : m));
  expect((await check(iso, noTruck)).json().check).toMatchObject({ ready: 0, problemLines: 2,
    first: [{ line: 2, column: 'Truck', text: null, message: 'This field is required' }, { line: 3, column: 'Truck', text: null, message: 'This field is required' }] });
});

test('a check is the uploader\'s, needs the right to add, shows at most 100 problems and keeps them all in the file; a finished import is not checked again', async () => {
  const { s, call, upload, check, problemLines } = await setup();
  const bad = await upload(csvOf(NAMES, Array.from({ length: 150 }, (_, i) => [`T-${i}`, 'never', 'North 40', 'Truck 1', '1', '1', '', '', ''])), 'bad.csv');
  const res = await check(bad);
  expect([res.json().check.ready, res.json().check.problemLines, res.json().check.first.length, res.json().check.first[99].line]).toEqual([0, 150, 100, 101]);
  expect((await problemLines(bad)).lines).toHaveLength(151);
  const stranger = await s.h.signUpVerified();
  for (const [method, path, body] of [['POST', '/check', { match: bad.match }], ['GET', '/problems', undefined]] as const) {
    expect([path, (await call(method, `/api/imports/${bad.id}${path}`, body, stranger.cookie)).statusCode]).toEqual([path, 404]);
  }
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  const deps = { pool: s.h.pool, files: s.h.files, log: quiet };
  await expect(checkImport({ ...deps, store: noAdd, reads: new ReadSlots() }, me, bad.id, { match: bad.match })).rejects.toMatchObject({ code: 'forbidden' });
  const full = new ReadSlots();
  full.take();
  full.take();
  await expect(checkImport({ ...deps, store: s.store, reads: full }, me, bad.id, { match: bad.match })).rejects.toMatchObject({ code: 'busy', message: M.busy });
  await s.h.pool.query(`update core.imports set state = 'imported', result = '{"added":0}' where id = $1`, [bad.id]);
  const finished = await check(bad);
  expect([finished.statusCode, finished.json().error]).toEqual([409, { code: 'conflict', message: M.finished }]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- import-check`
Expected: FAIL: `checkImport` is not exported by `../src/import/service.js`.

- [ ] **Step 3: Write `judge.ts`, `checkImport`, `problemFile` and the two routes**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an import is checked line by line with the store's own validation, and its problem lines are kept as a file that says what to fix"
```

---

### Task 14: Import: the ready lines added all at once, and a new table made from a file

**Lane:** S.

**Files:**
- Create: `server/test/import-run.test.ts`
- Modify: `server/src/import/service.ts` (`runImport`), `server/src/import/routes.ts` (`POST …/run`)
- Test: `server/test/import-run.test.ts`

**Interfaces:**
- Consumes: `checkImport`, `judgeLine`, `LinkFinder`, `JudgedColumn` (Task 13); `RecordStore.bulkAdd` and `BulkAdd.add` (Task 2); joined transactions, `designTransaction`, `createTable`, `addField` taking `Db` (Task 1); `requireDesign`; `getTable`.
- Produces:

```ts
// server/src/import/service.ts
/** Adds the ready lines of a checked import, all of them or none, as the person and under their rights; for a new table, makes the table first, in the same transaction. Sent again, it answers what the first one did. */
export function runImport(deps: ImportDeps, me: Me, importId: string, raw: unknown): Promise<ImportView>;
```

- In this order:
  1. `ownImport`. An import already `imported` is answered with its view as it is: the same answer the first run gave. One not `checked` is `conflict`, `notChecked`. The body's `ready` must be the whole number the check found, else `conflict`, `changed`.
  2. For a table: `store.bulkAdd(ctx, table)`, so the right to add is the person's as it is now, and the columns from the saved match; a matched field that is no longer one a new record may be given is `conflict`, `changed`. For a new table: `requireDesign(ctx, null)`.
  3. A read slot, for the whole run. When the match has link columns, the file is read once before any transaction, only to `finder.learn` every text they hold, so that nothing is read from the database on a second connection while the transaction is open.
  4. One `designTransaction(pool, async (client) => …)`:
     - `select state from core.imports where id = $1 and user_id = $2 for update`: the import's own row, taken first. No row is `not_found`. `imported` (another run got here first) ends the transaction and answers that run's view. Anything but `checked` is `conflict`, `notChecked`.
     - For a new table: `createTable(client, ctx, name)`, then `addField(client, ctx, tableId, { name, type: kind, options? })` for each kept column in the file's order, a choice with the choices the check collected; the table is read on the client (`getTable(client, tableId)`), and `store.bulkAdd(ctx, table)` asked for it.
     - The file is read again, `IMPORT_LIMITS.batch` lines at a time: each line judged by `judgeLine` exactly as the check judged it (a choice column of a new table now read by `readChoice` against its choices, so every spelling of one value is that value), and the lines with no problem given to `bulk.add(client, inputs)`.
     - The number added must be the number the check found, else `conflict`, `changed`, which undoes everything: a record deleted or renamed since, a field made required, a choice removed.
     - `update core.imports set state = 'imported', result = $2 where id = $1`, the result `{ added, tableId, tableName }`.
  5. The view.
- What `BulkAdd.add` refuses inside the transaction (a record that no longer passes, a linked record deleted since the texts were learned) is answered `conflict`, `changed`. A new table's name taken meanwhile is `createTable`'s own `conflict`. A deadlock or a cut-off statement is `busy` (`designTransaction`); every other database error goes through `plainly`. In every case nothing was added and no table was made, the import is still `checked`, and the person can check and import again.
- `POST /api/imports/:importId/run` answers `runImport` of the body as it came.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/import-run.test.ts
import pg from 'pg';
import type { Me } from '@shortline/shared';
import { IMPORT_MESSAGES as M, type ImportView } from '@shortline/shared/import';
import { authorize } from '../src/access/authorize.js';
import type { FilesLog } from '../src/files/meta.js';
import { ReadSlots, runImport } from '../src/import/service.js';
import { RecordStore } from '../src/records/store.js';
import { listTables, updateField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { expectFilesAgree } from './files.js';
import { trackHarnesses } from './harness.js';
import { NAMES, importing } from './importing.js';
import { watchConnections } from './reporting.js';
import { csvOf, exported } from './sheets.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
afterEach(() => {
  vi.restoreAllMocks();
});

async function setup() {
  const base = await importing(makeHarness);
  const { s, call } = base;
  const run = (view: ImportView, ready: number) => call('POST', `/api/imports/${view.id}/run`, { ready });
  const loads = async () => (await s.store.list(s.ctx, s.loads, { limit: 200 })).items;
  /** A load as its values, in the order of the file's columns, then its net weight. */
  const values = (r: Awaited<ReturnType<typeof loads>>[number]) => [
    r.values[s.f.ticket], r.values[s.f.date], (r.values[s.f.unit] as { label: string }).label, (r.values[s.f.truck] as { label: string }).label,
    r.values[s.f.gross], r.values[s.f.tare], r.values[base.paid], r.values[base.grade], r.values[s.f.notes], r.values[s.f.net]];
  return { ...base, run, loads, values };
}

test('Import adds exactly the ready lines, as the person, each value as its field holds it; the answer says how many, and the import is finished', async () => {
  const { s, upload, check, run, loads, values, call, file } = await setup();
  const view = await upload(file);
  await check(view);
  const res = await run(view, 2);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ id: view.id, state: 'imported', check: { ready: 2, problemLines: 5 }, result: { added: 2, tableId: s.loads.id, tableName: 'Loads' } });
  expect((await loads()).map(values)).toEqual([
    ['T-1', '2025-10-03', 'North 40', 'Truck 1', 80140, 30020, true, 'No. 2', 'ok', 50120],
    ['T-5', '2025-10-03', 'South 80', 'Truck 2', -120, 0.123457, true, 'No. 1', '=SUM(1)', -120.123457]]);
  const by = await s.h.pool.query(`select distinct created_by::text as made, updated_by::text as changed from ${qualified(s.ctx.accountId, s.loads.id)}`);
  expect(by.rows).toEqual([{ made: s.ctx.userId, changed: s.ctx.userId }]);
  expect((await call('GET', `/api/imports/${view.id}`)).json()).toEqual(res.json());
  // The problem file is still there for the lines that were not added.
  expect((await call('GET', `/api/imports/${view.id}/problems`)).statusCode).toBe(200);
  await expectFilesAgree(s.h);
});

test('Import sent twice at once adds once, and sent again later answers what the first did', async () => {
  const { upload, check, run, loads, file } = await setup();
  const view = await upload(file);
  await check(view);
  const both = await Promise.all([run(view, 2), run(view, 2)]);
  expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(both[0]!.json()).toEqual(both[1]!.json());
  expect(await loads()).toHaveLength(2);
  const later = await run(view, 2);
  expect([later.statusCode, later.json()]).toEqual([200, both[0]!.json()]);
  expect(await loads()).toHaveLength(2);
});

test('nothing is added before a check, with a number the check did not give, or by anyone but the uploader', async () => {
  const { s, upload, check, run, loads, call, file } = await setup();
  const view = await upload(file);
  const early = await run(view, 2);
  expect([early.statusCode, early.json().error]).toEqual([409, { code: 'conflict', message: M.notChecked }]);
  await check(view);
  for (const ready of [3, 0, '2', null, 2.5]) {
    const res = await call('POST', `/api/imports/${view.id}/run`, { ready });
    expect([ready, res.statusCode, res.json().error]).toEqual([ready, 409, { code: 'conflict', message: M.changed }]);
  }
  const stranger = await s.h.signUpVerified();
  expect((await call('POST', `/api/imports/${view.id}/run`, { ready: 2 }, stranger.cookie)).statusCode).toBe(404);
  const me: Me = { userId: s.ctx.userId, email: 'x@example.com', accountId: s.ctx.accountId, accountName: 'Test Farm', isOwner: true };
  const noAdd = new RecordStore(s.h.pool, async (ctx, action, tableId) => ({ ...(await authorize(ctx, action, tableId)), allowed: action !== 'add' }));
  await expect(runImport({ pool: s.h.pool, files: s.h.files, log: quiet, store: noAdd, reads: new ReadSlots() }, me, view.id, { ready: 2 })).rejects.toMatchObject({ code: 'forbidden' });
  // A change of how the file is read undoes the check.
  await call('PUT', `/api/imports/${view.id}/source`, { sheet: 0, firstLineNames: true });
  expect((await run(view, 2)).json().error).toEqual({ code: 'conflict', message: M.notChecked });
  expect(await loads()).toEqual([]);
});

test('a record the lines link to is deleted after the check, or a choice is taken off its field: nothing is added, the person is told to check again, and the second check is right', async () => {
  const { s, grade, upload, check, run, loads, file } = await setup();
  const view = await upload(file);
  await check(view);
  await s.store.delete(s.ctx, s.trucks, s.r.truck2.id);
  const res = await run(view, 2);
  expect([res.statusCode, res.json().error]).toEqual([409, { code: 'conflict', message: M.changed }]);
  expect(await loads()).toEqual([]);
  const again = (await check(view)).json() as ImportView;
  expect(again.check).toMatchObject({ ready: 1, problemLines: 6 });
  // The one ready line holds the grade `no. 2`: without that choice it is ready no longer.
  await updateField(s.h.pool, s.ctx, grade, { options: ['No. 1'] });
  expect((await run(again, 1)).json().error).toEqual({ code: 'conflict', message: M.changed });
  expect(await loads()).toEqual([]);
  await updateField(s.h.pool, s.ctx, grade, { options: ['No. 1', 'No. 2'] });
  expect((await run(again, 1)).json().result).toMatchObject({ added: 1 });
  expect(await loads()).toHaveLength(1);
});

test('1,200 lines are one transaction of three inserts on one connection; a failure in the last batch adds nothing, and the import can be run again', async () => {
  const { s, upload, check, run, loads, count } = await setup();
  const lines = Array.from({ length: 1200 }, (_, i) => [`T-${i}`, '2025-10-03', i % 2 ? 'North 40' : 'South 80', 'Truck 1', String(80000 + i), '30000', '', '', '']);
  const view = await upload(csvOf(NAMES, lines));
  await check(view);
  // The third insert is refused as a deadlock would end it.
  const query = pg.Client.prototype.query;
  let inserts = 0;
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
    if (/^\s*insert into "acct_/.test(text) && ++inserts === 3) return Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof query);
  const failed = await run(view, 1200);
  expect([failed.statusCode, failed.json().error]).toEqual([503, { code: 'busy', message: 'Someone else is changing this app. Try again.' }]);
  vi.restoreAllMocks();
  expect(await loads()).toEqual([]);
  expect((await s.h.pool.query<{ state: string }>('select state from core.imports')).rows).toEqual([{ state: 'checked' }]);

  const watch = watchConnections({ h: s.h });
  try {
    expect((await run(view, 1200)).json().result).toMatchObject({ added: 1200 });
    const onConnection = watch.sent.map((sql) => sql.trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase());
    expect(onConnection).toEqual(['begin', 'select state', 'insert into', 'insert into', 'insert into', 'update core.imports', 'commit']);
    expect(watch.released).toHaveLength(1);
  } finally {
    watch.restore();
  }
  expect(await count()).toBe(1200);
});

test('the problem file, fixed, imports as exactly its lines: its two extra columns are skipped, and a weight below zero and text that looks like a formula come back as they were', async () => {
  const { upload, check, run, loads, values, problemLines, file } = await setup();
  const first = await upload(file);
  await check(first);
  await run(first, 2);
  const { res } = await problemLines(first);
  // The office fixes each cell where it stands; what the same words say in the `What to fix` column does not matter, since that column is skipped.
  const fixed = res.payload.replaceAll('13/45/2025', '10/5/2025').replaceAll('North 4O', 'North 40').replace('T-4,2025-10-04,,', 'T-4,2025-10-04,South 80,')
    .replaceAll('heavy', '79000').replaceAll('maybe', 'no').replaceAll('No. 9', 'no. 1').replaceAll('10/3/25', '10/3/2025').replaceAll('Truck 9', 'Truck 2');
  const second = await upload(Buffer.from(fixed, 'utf8'), 'loads 2025 problems.csv');
  expect(second.source.columns.slice(0, 2)).toEqual(['Line in file', 'What to fix']);
  expect(second.match!.slice(0, 2).map((m) => m.fieldId)).toEqual([null, null]);
  expect(second.match!.slice(2).every((m) => m.fieldId !== null)).toBe(true);
  expect((await check(second)).json().check).toMatchObject({ ready: 5, problemLines: 0 });
  expect((await run(second, 5)).json().result).toMatchObject({ added: 5 });
  const all = (await loads()).map(values);
  expect(all).toHaveLength(7);
  expect(all.slice(2)).toEqual([
    ['T-2', '2025-10-05', 'North 40', 'Truck 1', 80000, 30000, false, null, null, 50000],
    ['T-3', '2025-10-04', 'North 40', 'Truck 1', 80000, 30000, false, null, null, 50000],
    ['T-4', '2025-10-04', 'South 80', 'Truck 1', 79000, 30000, false, 'No. 1', null, 49000],
    ['T-6', '2025-10-03', 'South 80', 'Truck 2', 1, 1, false, null, null, 0],
    ['T-7', '2025-10-05', 'North 40', 'Truck 1', -120, 30000, false, null, '=SUM(1)', -30120]]);
});

test('a new table from a file: the table and its fields are made and the lines added in one transaction; a name taken meanwhile makes nothing', async () => {
  const { s, call, upload } = await setup();
  const lines = [['00123', '10/3/2025', 'Potatoes', '25.06', 'yes'], ['00124', 'soon', 'potatoes', 'heavy', 'no'], ['00125', '2025-10-04', 'Sweet corn', '(1.5)', '']];
  const bytes = csvOf(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'], lines);
  const table = { name: 'Deliveries', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: true, name: 'Paid', kind: 'checkbox' }] };
  const start = async () => {
    const view = await upload(bytes, 'Deliveries 2025.csv', `/api/apps/${s.ctx.appId}/imports`);
    await call('POST', `/api/imports/${view.id}/check`, { newTable: table });
    return view;
  };
  const [one, two] = [await start(), await start()];
  const res = await call('POST', `/api/imports/${one.id}/run`, { ready: 2 });
  expect(res.json()).toMatchObject({ state: 'imported', result: { added: 2, tableName: 'Deliveries' } });
  const made = (await listTables(s.h.pool, s.ctx.appId)).find((t) => t.name === 'Deliveries')!;
  expect(res.json().result.tableId).toBe(made.id);
  expect(made.fields.map((f) => [f.name, f.type, f.required, f.options])).toEqual([
    ['Ticket', 'text', false, null], ['Hauled', 'date', false, null], ['Crop', 'choice', false, ['Potatoes', 'Sweet corn']], ['Tons', 'number', false, null]]);
  const records = (await s.store.list(s.ctx, made, {})).items.map((r) => made.fields.map((f) => r.values[f.id]));
  expect(records).toEqual([['00123', '2025-10-03', 'Potatoes', 25.06], ['00125', '2025-10-04', 'Sweet corn', -1.5]]);
  // The second import of the same name: its table cannot be made, so nothing of it is, and it can be checked under another name.
  const taken = await call('POST', `/api/imports/${two.id}/run`, { ready: 2 });
  expect([taken.statusCode, taken.json().error]).toEqual([409, { code: 'conflict', message: 'A table named "Deliveries" already exists' }]);
  expect((await listTables(s.h.pool, s.ctx.appId)).filter((t) => /deliveries/i.test(t.name))).toHaveLength(1);
  await call('POST', `/api/imports/${two.id}/check`, { newTable: { ...table, name: 'Deliveries 2' } });
  expect((await call('POST', `/api/imports/${two.id}/run`, { ready: 2 })).json().result).toMatchObject({ added: 2, tableName: 'Deliveries 2' });
});

test('a workbook imports as a CSV file does: its numbers, its days and its ticks are read as what they are', async () => {
  const { upload, check, run, loads, values } = await setup();
  const bytes = await exported(NAMES, [[{ t: 'text', v: 'T-1' }, { t: 'date', v: '2025-10-03' }, { t: 'text', v: 'north 40' }, { t: 'text', v: 'Truck 1' },
    { t: 'number', v: '80140.5' }, { t: 'number', v: '30020' }, { t: 'text', v: 'Y' }, { t: 'text', v: 'No. 2' }, { t: 'empty' }]]);
  const view = await upload(bytes, 'loads.xlsx');
  expect((await check(view)).json().check).toMatchObject({ ready: 1, problemLines: 0, monthFirst: false });
  await run(view, 1);
  expect((await loads()).map(values)).toEqual([['T-1', '2025-10-03', 'North 40', 'Truck 1', 80140.5, 30020, true, 'No. 2', null, 50120.5]]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- import-run`
Expected: FAIL: `runImport` is not exported by `../src/import/service.js`.

- [ ] **Step 3: Write `runImport` and its route**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a checked import adds its ready lines in one transaction, once however often it is sent, and a new table is made from a file with them"
```

---

### Task 15: The check page, the problem file, Import and the result

**Lane:** W. Built against the contract with mocked answers.

**Files:**
- Create: `web/src/import/ImportCheck.tsx`, `web/src/import/ImportDone.tsx`, `web/src/import/ImportCheck.test.tsx`
- Modify: `web/src/import/fixtures.ts` (`checkedImport`, `doneImport`), `web/src/App.tsx` (the routes `/imports/:importId/check` and `/imports/:importId/done`), `web/src/styles.css`
- Test: `web/src/import/ImportCheck.test.tsx`

**Interfaces:**
- Consumes: Task 10's `api.ts` (`fetchImport`, `checkImport`, `runImport`, `downloadProblems`, the page addresses, `ARRIVED`); `CHECKING` (Task 11); the contract's words (`checkedText`, `problemText`, `firstProblemsText`, `roundedText`, `importButtonText`, `addedText`, `IMPORT_MESSAGES`, `IMPORT_LIMITS.problemsShown`); `saveDownload`, `CUT_SHORT` (`web/src/api/client.ts`); `EXPORT_PREPARING`, `EXPORT_STARTED` (`web/src/reports/ReportExport.tsx`); `holdProps`; `failureMessage`, `mayGoThroughAgain`, `isSessionEnded`; `useBarPadding`.
- Produces:

```ts
// web/src/import/ImportCheck.tsx
export const IMPORTING = 'Importing...';
export const NOTHING_READY = 'No line is ready to import.';
/** The button that fetches an import's problem file whole and hands it to the browser, with its own status line and alert, as the report page's Export does. */
export function ProblemsDownload({ importId }: { importId: string });
export function ImportCheck();

// web/src/import/ImportDone.tsx
export const notAddedText = (lines: number): string;
export function ImportDone();
```

- `fixtures.ts` gains `checkedImport` (`loadsImport` checked: 3,988 ready, 12 problem lines, `monthFirst`, 3 rounded, and three problems: line 17 `Date` `13/45/2025` `is not a date`; line 301 `Farm Unit` `North 4O` `matches no record in Farm Units`; line 302 `Gross`, no cell, `This field is required`) and `doneImport` (the same, imported: 3,988 added to `Loads`, `t12`).
- **`ImportCheck`** (`/imports/:importId/check`, class `page import-check`) reads the import as `ImportPage` does, with the same words for one that is gone. An import with no check goes to `importPage` and one already imported to `importDonePage`, each replacing the address. Otherwise:
  - `Back to matching` (to `importPage`), the heading `Check` (focused once when reached with `ARRIVED`), the line `<file name>, <linesText(lines)>`.
  - A status line with `checkedText(check)`; under it `IMPORT_MESSAGES.monthFirst` when `check.monthFirst`, and `roundedText(check.rounded)` when it is over 0.
  - When there are problems: an ordered list (class `import-problems`), each item `Line <line>: <problemText(problem)>`, the line's number grouped in threes; under it `firstProblemsText(first.length, problemLines)` when `first.length` is `IMPORT_LIMITS.problemsShown`; and `ProblemsDownload`.
  - A bar (`design-actions`): the last failure's alert, new and keyed each time; a status line that says `IMPORTING` while the import is out, `CHECKING` while a check is, `NOTHING_READY` when the check found none ready, else nothing; and the button `importButtonText(check.ready)` (`primary`), held while a request is out and when none is ready (described by the status line).
  - The button sends `runImport(id, { ready: check.ready })`. On success the view is put under `importKey`, every other query is marked to be fetched again (records, reports, tiles and the app's tables all may have changed), and the page goes to `importDonePage(id)` with `ARRIVED`.
  - A refusal's alert has the failure's message and, by what it is: for `IMPORT_MESSAGES.changed`, the button `Check again`, which sends `checkImport` with the import's own `match` or `newTable` and, when it answers, shows the new check in place, takes the alert away and puts focus on the heading; for a failure that may go through again (`mayGoThroughAgain`), `Try again`; for any other (a new table's name that is taken), the link `Back to matching`. A session that ended shows no alert of its own.
- **`ProblemsDownload`**: the button `Download the problem lines`; a press fetches the file whole (`downloadProblems`, stopped when the page is left) and hands it over with `saveDownload` under the name the server gave; while it is fetched the button is held and keeps focus and its status line says `EXPORT_PREPARING`, then `EXPORT_STARTED`; a failure is a fresh keyed alert with `failureMessage` (`CUT_SHORT` among them) and nothing is saved.
- **`ImportDone`** (`/imports/:importId/done`, class `page import-done`): an import not yet imported goes to `importPage`. Otherwise the heading `Import finished` (focused once when reached with `ARRIVED`); `addedText(result)`; the link `Open <table>` to `/tables/<tableId>`; when the check found problem lines, `notAddedText(problemLines)` and `ProblemsDownload`; and the link `Import another file` to `importStartPage({ tableId: result.tableId })`.

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/import/ImportCheck.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IMPORT_MESSAGES, type ImportView } from '@shortline/shared/import';
import { CUT_SHORT } from '../api/client';
import { App } from '../App';
import { loads } from '../forms/fixtures';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { checkedImport, doneImport, loadsImport } from './fixtures';

const base = {
  'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'app1', name: 'Hauling' }] }, 'GET /api/account/members': { body: [] },
  'GET /api/tables/t12': { body: loads }, 'GET /api/imports/imp1': { body: checkedImport },
};
const error = (status: number, code: string, message: string) => ({ status, body: { error: { code, message } } });
const posts = (path: string) => fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST' && String(c[0]).endsWith(path)).map((c) => JSON.parse(String(c[1]?.body)));
const barStatus = () => document.querySelector('.import-check .design-actions [role="status"]')!;

test('the check page says how many lines are ready and how many are not, each problem by its line, and how dates and long numbers were read', async () => {
  mockApi(base);
  renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByRole('heading', { name: 'Check' })).toBeInTheDocument();
  expect(screen.getByText('3,988 lines are ready and 12 have problems.').closest('[role="status"]')).not.toBeNull();
  expect(screen.getByText('Dates written like 03/04/2025 are read month first: March 4, 2025.')).toBeInTheDocument();
  expect(screen.getByText('3 numbers had more than 6 decimal places and were rounded to 6.')).toBeInTheDocument();
  expect(within(document.querySelector('.import-problems')!).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'Line 17: Date "13/45/2025" is not a date', 'Line 301: Farm Unit "North 4O" matches no record in Farm Units', 'Line 302: Gross: This field is required']);
  expect(screen.queryByText(/^Showing the first/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Download the problem lines' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Import the 3,988 ready records' })).not.toHaveAttribute('aria-disabled');
  expect(screen.getByRole('link', { name: 'Back to matching' })).toHaveAttribute('href', '/imports/imp1');
  expect(screen.getByText('loads 2025.xlsx, 4,000 lines')).toBeInTheDocument();
});

test('a check with nothing wrong shows no list and no file; one with nothing ready holds Import and says why; 100 shown of more says where the rest are', async () => {
  const clean: ImportView = { ...checkedImport, check: { ready: 4000, problemLines: 0, first: [], monthFirst: false, rounded: 0 } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: clean } });
  const first = renderApp(<App />, '/imports/imp1/check');
  expect(await screen.findByText('4,000 lines are ready.')).toBeInTheDocument();
  expect(document.querySelector('.import-problems')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Download the problem lines' })).not.toBeInTheDocument();
  expect(screen.queryByText(/read month first/)).not.toBeInTheDocument();
  first.unmount();

  const problems = Array.from({ length: 100 }, (_, i) => ({ line: i + 2, column: 'Date', text: 'never', message: 'is not a date' }));
  const none: ImportView = { ...checkedImport, check: { ready: 0, problemLines: 212, first: problems, monthFirst: false, rounded: 0 } };
  mockApi({ ...base, 'GET /api/imports/imp1': { body: none } });
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  expect(await screen.findByText('0 lines are ready and 212 have problems.')).toBeInTheDocument();
  expect(screen.getByText('Showing the first 100 problems. The file of problem lines has all 212 lines.')).toBeInTheDocument();
  const button = screen.getByRole('button', { name: 'Import the 0 ready records' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(barStatus()).toHaveTextContent('No line is ready to import.');
  await user.click(button);
  expect(posts('/run')).toEqual([]);
});

test('Import sends the number shown, is held and says so while it is out, and lands on the result with focus on its heading', async () => {
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': { body: doneImport } }, ['POST /api/imports/imp1/run']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  const button = await screen.findByRole('button', { name: 'Import the 3,988 ready records' });
  expect(barStatus()).toHaveTextContent('');
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveFocus();
  expect(barStatus()).toHaveTextContent('Importing...');
  await user.click(button);
  gate('POST /api/imports/imp1/run').release();
  const heading = await screen.findByRole('heading', { name: 'Import finished' });
  await vi.waitFor(() => expect(heading).toHaveFocus());
  expect(posts('/run')).toEqual([{ ready: 3988 }]);
  expect(screen.getByText('3,988 records were added to Loads.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open Loads' })).toHaveAttribute('href', '/tables/t12');
  expect(screen.getByText('12 lines had problems and were not added. Download them, fix them in the file and import it again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Download the problem lines' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Import another file' })).toHaveAttribute('href', '/tables/t12/import');
});

test('when things changed since the check nothing was added: the page says so and offers Check again, which checks the same match and shows the new answer; a busy server offers Try again', async () => {
  const fewer: ImportView = { ...checkedImport, check: { ...checkedImport.check!, ready: 3900, problemLines: 100 } };
  const gate = mockApiGated({ ...base, 'POST /api/imports/imp1/run': error(409, 'conflict', IMPORT_MESSAGES.changed), 'POST /api/imports/imp1/check': { body: fewer } },
    ['POST /api/imports/imp1/run', 'POST /api/imports/imp1/check']);
  renderApp(<App />, '/imports/imp1/check');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Import the 3,988 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Things have changed since the check, so nothing was added. Check the file again.');
  await user.click(within(alert).getByRole('button', { name: 'Check again' }));
  expect(barStatus()).toHaveTextContent('Checking every line...');
  gate('POST /api/imports/imp1/check').release();
  expect(await screen.findByText('3,900 lines are ready and 100 have problems.')).toBeInTheDocument();
  expect(posts('/check')).toEqual([{ match: loadsImport.match }]);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Check' })).toHaveFocus());
  // A server that is busy: the same request can be sent again, and each failure is a new alert.
  gate('POST /api/imports/imp1/run').after = error(503, 'busy', IMPORT_MESSAGES.busy);
  await user.click(screen.getByRole('button', { name: 'Import the 3,900 ready records' }));
  gate('POST /api/imports/imp1/run').release();
  const busy = await screen.findByRole('alert');
  expect(busy).toHaveTextContent(IMPORT_MESSAGES.busy);
  await user.click(within(busy).getByRole('button', { name: 'Try again' }));
  gate('POST /api/imports/imp1/run').release();
  await vi.waitFor(() => expect(screen.getByRole('alert')).not.toBe(busy));
  expect(posts('/run')).toEqual([{ ready: 3988 }, { ready: 3900 }, { ready: 3900 }]);
});

test('the problem file is fetched whole and saved under the server\'s name; one that did not arrive whole is not saved, and the page says so', async () => {
  const csv = '﻿Line in file,What to fix,Ticket\r\n17,"Date ""13/45/2025"" is not a date",L-00016\r\n';
  const headers = { 'Content-Disposition': 'attachment; filename="loads 2025 problems.csv"', 'X-File-Size': String(new Blob([csv]).size), 'Content-Type': 'text/csv; charset=utf-8' };
  let answer: { body: string; headers: Record<string, string> } = { body: csv, headers };
  fetchMock.mockResponse(async (req) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/api/me') return JSON.stringify(owner);
    if (path === '/api/apps') return JSON.stringify([{ id: 'app1', name: 'Hauling' }]);
    if (path === '/api/imports/imp1') return JSON.stringify(checkedImport);
    if (path === '/api/imports/imp1/problems') return { status: 200, ...answer };
    return { status: 404, body: JSON.stringify({ error: { code: 'not_found', message: 'unmocked' } }) };
  });
  const saved: string[] = [];
  const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
  URL.createObjectURL = () => 'blob:problems';
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push(this.download); };
  try {
    renderApp(<App />, '/imports/imp1/check');
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: 'Download the problem lines' });
    await user.click(button);
    expect(await screen.findByText('The download has started.')).toBeInTheDocument();
    expect(saved).toEqual(['loads 2025 problems.csv']);
    expect(button).toHaveFocus();
    answer = { body: csv.slice(0, 20), headers };
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent(CUT_SHORT);
    expect(saved).toHaveLength(1);
  } finally {
    URL.createObjectURL = originals.create;
    URL.revokeObjectURL = originals.revoke;
    HTMLAnchorElement.prototype.click = originals.click;
  }
});

test('each page of an import sends a person to the step the import is at', async () => {
  for (const [body, from, heading] of [
    [loadsImport, '/imports/imp1/check', 'Match columns'], [loadsImport, '/imports/imp1/done', 'Match columns'], [checkedImport, '/imports/imp1/done', 'Match columns'],
    [doneImport, '/imports/imp1/check', 'Import finished'], [doneImport, '/imports/imp1', 'Import finished'], [checkedImport, '/imports/imp1', 'Match columns'],
  ] as const) {
    mockApi({ ...base, 'GET /api/imports/imp1': { body } });
    const view = renderApp(<App />, from);
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    view.unmount();
  }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w web -- ImportCheck`
Expected: FAIL: `checkedImport` is not exported by `./fixtures` (and, once it is, `/imports/imp1/check` is no route).

- [ ] **Step 3: Write the two fixtures, `ImportCheck.tsx` with `ProblemsDownload`, `ImportDone.tsx` and the two routes**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `ImportMatch.test.tsx` passes unchanged: after a check its page is gone, and now the check page is what is there.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the check page lists what is ready and what is not, hands over the problem lines as a file, and imports the ready records once"
```

---

### Task 16: End to end, README and notes

**Lane:** W. **Checkpoint 3:** every task before it is merged; both engineers close what the tests show.

**Files:**
- Modify: `e2e/smoke.spec.ts` (two tests), `e2e/sheets.ts` (if a helper is short of what the tests need), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route of the stage; `signUp`, `newApp`, `press`, `shot`, `expectNoSidewaysScroll`, `middayZone` and Task 12's `csvFile`, `workbookFile` and `lastYearsLoads`, as they are.
- Produces:
  - `README.md`:
    - under "What it does", after the charts paragraph: An app is made empty or from one of three templates: Equipment and work orders, Farm units and yield, and Load sheets. A template makes its tables with their links, lookups, rollups and formulas, an entry form laid out for a phone, four reports that are also the home page's tiles, and a few example records, all at once or not at all; `Remove the example records` on the app's page takes away exactly the examples nobody has changed, and says which it kept and why. Records come in from a spreadsheet: a `.csv` or `.xlsx` file of up to 20 MB and 50,000 lines is uploaded for a table, its columns are matched to the table's fields (by name where the names agree), `Check` reads every line as a form would and says how many lines are ready and what is wrong with each of the others, and `Import` adds the ready lines, all of them or none. The lines with problems are downloaded as a CSV file with a column that says what to fix, to be corrected and imported again. Text is read as it is; numbers with thousands separators, brackets, a currency sign or a percent sign; dates as `2025-10-03`, month first as `10/3/2025`, with a month's name as `3 Oct 2025`, or as a spreadsheet's own date cell (a year of two digits is refused, and a date such as `25/12/2025` is a problem, never read the other way round); ticks as yes or no, true or false, y or n, x, 1 or 0; a choice by its name; a link by the linked record's name or another chosen field of it, where exactly one record must match. Lookups, rollups, formulas and attachment fields take no column. A new table can be made from a file the same way: each column is offered as a field with a kind guessed from its values, to be renamed, changed or skipped before anything is made. An import is kept for a day, belongs to the person who uploaded it, and each person has at most five waiting. An `.xls`, Numbers or Google Sheets file is saved as `.xlsx` or CSV first; a CSV file exported from Quickbase is read like any other.
    - in "Test": the counts become twenty-two tests listed in each project, 66 in all: nineteen app tests, one that runs in the two phone projects only, and the two checks of the error guard, so twenty-one run in `desktop` and twenty-two in each phone project; after the sentences on the charts, home page and export tests: The next three each make an app from one of the templates, use its form and its reports, and remove its example records. One uploads a file for a table and for a new table and checks the proposed match and the guessed kinds. One imports a workbook of 4,000 lines of which 12 have problems, downloads the problem lines, fixes them and imports them. One makes a new table from a CSV file, changing a field's kind and skipping a column first.
    - in "Where things are": `shared/src/import.ts` and `shared/src/templates.ts` hold the import's limits and words and the templates' summaries; `server/src/templates/` has the three templates as data, `applyTemplate`, which makes an app from one through the design services in one transaction, and the example records' count and removal; `server/src/import/` reads CSV and `.xlsx` files (`csv.ts`, `xlsx.ts` over `zipRead.ts` and `xml.ts`), turns cells into values (`values.ts`), and keeps, checks and runs an import (`service.ts`, `judge.ts`); `server/src/files/receive.ts` is the upload path attached files and imports share; `web/src/import/` has the import's pages; `web/src/apps/NewAppPage.tsx` makes an app.
  - `docs/notes/stage-1-carryover.md`:
    - The section "Stage 7 (import)" is removed. Its first item moves under "Attachments, later": Files in an import: an attachment field takes no column, so a table with a required attachment field cannot be imported into (every line says `This field is required`). Its second item is built: an imported date passes the record validator, which holds it to years 1 to 9999.
    - A new section "Import and templates, later": updating existing records from a file by a key column; importing a Quickbase app's structure (its exported CSV files are read like any CSV); scheduled imports; a list of a person's waiting imports (an import is reached only by its address or by uploading again); numbers written with a decimal comma (`1.234,56` is a problem); dates written day first (a problem, in words that say dates are read month first; a setting on the account would choose); a new table's link fields (a column can become text, number, date, checkbox or choice list only; a link is added afterwards and the column imported again); more than one sheet in one import; undoing an import (the records are ordinary records once added; deleting them is by hand); a template added to an app that already exists; templates of a customer's own.
    - Under "Stage 8 (account settings)": the limit of two files read at once (`IMPORT_LIMITS.readsAtOnce`) is counted in one server process's memory, as the three uploads a person are; an import's files are not counted in the account's file quota; a proxy in front of the API must pass a request body of 20 MB to the import routes as it passes 25 MB to the attachment route.
    - Under "Before real users": the measurements of Step 5, in the words of that step; and: an import holds one database connection for as long as its lines take to add, and a file being read holds up to the file's size and its shared text in memory (two at once); check on real files that Excel on Windows and on a Mac, Numbers' export and Google Sheets' download are each read (dates above all, and a workbook counted from 1904), and that the problem file opens in each with its `What to fix` column readable and saves back as CSV without losing a leading zero the office needs.
    - Under "Known limits": an import reads at most 50,000 lines and 200 columns of one sheet of a file of at most 20 MB; a workbook's shared text may be at most 32 MB unpacked and its sheet 256 MB. A date with only digits is always read month first. A number of more than 6 decimal places is rounded to 6 and the check says how many were. A link column must name exactly one record; two records of one name are a problem on every line that names them. The lines of a file that are ready are added in one transaction, so a design change to the table waits for a running import and saves to it wait behind that. `Remove the example records` deletes one record at a time, so a removal cut short has removed some; pressing again removes the rest. An example record a person deleted by hand stays marked until the next removal, which passes over it. A template's examples are dated from the day the app is made.
    - Under "Stage 5 (permission rules)", if stage 5 has not settled them by then: `Import records` and `New table from a file` show for everyone who can open the table or the app, and the routes need add and design.

- [ ] **Step 1: Write the tests**

```ts
// e2e/smoke.spec.ts (added; `workbookFile` is imported from './sheets.ts' beside the two already there)
test.describe(() => {
  test.use({ timezoneId: middayZone() });

  test('import: last year\'s loads, 4,000 lines of a workbook: 3,988 are ready and 12 are not; the 3,988 are imported, and the 12 are downloaded, fixed and imported', async ({ page, request }, info) => {
    // A workbook of 4,000 lines is uploaded, read three times by the server and its records are counted in a report, in three browsers.
    test.setTimeout(180_000);
    await signUp(page, request, info);
    const app = await newApp(page, info, null, 'Load sheets');
    const bad = {
      17: { Date: '13/45/2025' }, 301: { 'Farm Unit': 'North 4O' }, 512: { Gross: 'heavy' }, 513: { Truck: 'Truck 9' }, 1000: { Date: '10/3/25' }, 1500: { 'Farm Unit': '' },
      2000: { Gross: '1,2,3' }, 2500: { Truck: '' }, 3000: { Date: '25/12/2025' }, 3500: { 'Farm Unit': 'North Forty' }, 3999: { Gross: 'n/a' }, 4001: { Truck: 'Truck 3' },
    };
    const lines = lastYearsLoads(4000, bad);

    await page.getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, page.getByRole('link', { name: 'Import records' }));
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'loads last year.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbookFile('Loads', lines) });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'Match columns' })).toBeFocused();
    await expect(page.getByText('loads last year.xlsx, 4,000 lines')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Date', exact: true }).getByLabel('Goes into').locator('option:checked')).toHaveText('Date');
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));

    await expect(page.getByRole('heading', { name: 'Check', exact: true })).toBeFocused();
    await expect(page.getByText('3,988 lines are ready and 12 have problems.')).toBeVisible();
    const problems = page.locator('.import-problems').getByRole('listitem');
    await expect(problems).toHaveCount(12);
    await expect(problems.nth(0)).toHaveText('Line 17: Date "13/45/2025" is not a date');
    await expect(problems.nth(1)).toHaveText('Line 301: Farm Unit "North 4O" matches no record in Farm Units');
    await expect(page.getByText('Line 1,500: Farm Unit: This field is required')).toBeVisible();
    await expect(page.getByText('Line 3,000: Date "25/12/2025" is not a date: dates are read month first')).toBeVisible();
    await expect(page.getByText('Line 4,001: Truck "Truck 3" matches no record in Trucks')).toBeVisible();
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-check');

    // The 12 as a file, with a column that says what to fix.
    const downloading = page.waitForEvent('download');
    await press(info, page.getByRole('button', { name: 'Download the problem lines' }));
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^loads[ _]last[ _]year[ _]problems\.csv$/);
    const text = (await readFile((await download.path())!)).toString('utf8');
    const rows = text.trimEnd().split('\r\n');
    expect(rows).toHaveLength(13);
    expect(rows[0]).toBe('﻿Line in file,What to fix,Ticket,Date,Farm Unit,Crop,Truck,Gross,Tare,Net');
    expect(rows[1]).toMatch(/^17,"Date ""13\/45\/2025"" is not a date",L-00016,13\/45\/2025,/);

    // The ready lines are imported: all 3,988, with the four examples the app came with.
    await press(info, page.getByRole('button', { name: 'Import the 3,988 ready records' }));
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeFocused();
    await expect(page.getByText('3,988 records were added to Loads.')).toBeVisible();
    await expect(page.getByText('12 lines had problems and were not added. Download them, fix them in the file and import it again.')).toBeVisible();
    await shot(page, info, 'import-done');
    await page.goto(app.url);
    await page.getByRole('link', { name: 'Open Loads by crop' }).click();
    await expect(page.locator('.report-totals-block')).toContainText('3,992 records');

    // The office fixes the 12 where they stand and imports the file it downloaded.
    const fixed = text.replaceAll('13/45/2025', '10/13/2025').replaceAll('North 4O', 'North 40').replaceAll('North Forty', 'North 40').replaceAll('heavy', '80000')
      .replaceAll('Truck 9', 'Truck 1').replaceAll('Truck 3', 'Truck 2').replaceAll('10/3/25', '10/3/2025').replaceAll(',"1,2,3",', ',80000,').replaceAll('25/12/2025', '12/25/2025').replaceAll('n/a', '80000')
      .split('\r\n').map((row, i) => (i === 0 || row === '' ? row : fillBlanks(row))).join('\r\n');
    await page.goto(app.url);
    await page.getByRole('link', { name: 'Loads', exact: true }).click();
    await press(info, page.getByRole('link', { name: 'Import records' }));
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'loads fixed.csv', mimeType: 'text/csv', buffer: Buffer.from(fixed, 'utf8') });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'Match columns' })).toBeFocused();
    for (const column of ['Line in file', 'What to fix']) {
      await expect(page.getByRole('group', { name: column, exact: true }).getByLabel('Goes into').locator('option:checked')).toHaveText('Skip this column');
    }
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));
    await expect(page.getByText('12 lines are ready.')).toBeVisible();
    await expect(page.getByText('Dates written like 03/04/2025 are read month first: March 4, 2025.')).toBeVisible();
    await press(info, page.getByRole('button', { name: 'Import the 12 ready records' }));
    await expect(page.getByText('12 records were added to Loads.')).toBeVisible();
    await page.goto(app.url);
    await page.getByRole('link', { name: 'Open Loads by crop' }).click();
    await expect(page.locator('.report-totals-block')).toContainText('4,004 records');
    await expectNoSidewaysScroll(page, info);
  });

  test('a new table from a spreadsheet: its columns become fields with guessed kinds, one renamed, one changed and one skipped before anything is made', async ({ page, request }, info) => {
    test.setTimeout(90_000);   // a file is uploaded, checked and imported into a table made for it; WebKit is the slow one
    await signUp(page, request, info);
    const app = await newApp(page, info, 'Yard');
    const crops = ['Potatoes', 'Sweet corn', 'Wheat'];
    const lines = Array.from({ length: 30 }, (_, i) => [
      String(123 + i).padStart(5, '0'), `10/${(i % 28) + 1}/2025`, crops[i % 3]!, i === 10 ? 'heavy' : (20 + i / 4).toFixed(2), i % 2 ? 'yes' : 'no', i === 3 ? 'Wet, docked at the plant' : '']);
    await press(info, page.getByRole('link', { name: 'New table from a file' }));
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'Deliveries 2025.csv', mimeType: 'text/csv', buffer: csvFile(['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid', 'Notes'], lines) });
    await press(info, page.getByRole('button', { name: 'Upload', exact: true }));
    await expect(page.getByRole('heading', { name: 'New table from a file' })).toBeFocused();
    const column = (name: string) => page.getByRole('group', { name, exact: true });
    // One line's Tons is a word, so the column is offered as text; the office knows it is a number.
    for (const [name, kind] of [['Ticket', 'Text'], ['Hauled', 'Date'], ['Crop', 'Choice list'], ['Tons', 'Text'], ['Paid', 'Checkbox'], ['Notes', 'Text']]) {
      await expect(column(name).getByLabel('Kind').locator('option:checked')).toHaveText(kind);
    }
    await page.getByLabel('Table name').fill('Deliveries');
    await column('Tons').getByLabel('Kind').selectOption({ label: 'Number' });
    await press(info, column('Notes').getByLabel('Skip this column'));
    await expect(column('Notes').getByLabel('Field name')).toHaveCount(0);
    await expectNoSidewaysScroll(page, info);
    await shot(page, info, 'import-new-fields');
    await press(info, page.getByRole('button', { name: 'Check', exact: true }));

    await expect(page.getByText('29 lines are ready and 1 has problems.')).toBeVisible();
    await expect(page.getByText('Dates written like 03/04/2025 are read month first: March 4, 2025.')).toBeVisible();
    await expect(page.locator('.import-problems').getByRole('listitem')).toHaveText(['Line 12: Tons "heavy" is not a number']);
    // Nothing is made yet.
    const tables = await (await page.request.get(`/api/apps/${/\/apps\/([^/?#]+)/.exec(app.url)![1]}/tables`)).json() as { name: string }[];
    expect(tables).toEqual([]);
    await press(info, page.getByRole('button', { name: 'Import the 29 ready records' }));
    await expect(page.getByText('29 records were added to Deliveries.')).toBeVisible();

    await press(info, page.getByRole('link', { name: 'Open Deliveries' }));
    await expect(page.getByRole('button', { name: 'Rename table Deliveries' })).toBeVisible();
    for (const field of ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid']) await expect(page.getByRole('button', { name: `Field options for ${field}` })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Field options for Notes' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Open record 1' })).toBeVisible();
    await expect(page.getByText('00123', { exact: true }).first()).toBeVisible();
    await expectNoSidewaysScroll(page, info);
  });
});

/** A problem line of the downloaded file with its empty Farm Unit or Truck filled in: the cells are counted from the end, where no cell holds a comma. */
function fillBlanks(row: string): string {
  const cells = row.split(',');
  const at = (fromEnd: number) => cells.length - fromEnd;
  if (cells[at(6)] === '') cells[at(6)] = 'South 80';   // Farm Unit, the sixth cell from the end: Farm Unit, Crop, Truck, Gross, Tare, Net
  if (cells[at(4)] === '') cells[at(4)] = 'Truck 2';
  return cells.join(',');
}
```

- [ ] **Step 2: Run them**

Run: `npm run e2e`
Expected: the two new tests pass in `desktop`, `phone` and `phone-webkit` with every earlier test: 21 passed and 1 skipped in `desktop`, 22 passed in each phone project.

- [ ] **Step 3: Close any gap the tests show, in the page or the service that has it**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, with the screenshots `import-check`, `import-done` and `import-new-fields` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Measure, and write what was measured into the notes**

On the development machine, against a server started with `tsx`, one request at a time, each from request to answer, three runs each: for a CSV file and a workbook of 4,000 and of 50,000 lines of loads (eight columns, two of them links to tables of 2 and of 5,000 records): the upload with its first reading, `Check`, and `Import`; the server's peak resident memory idle and after each; the statements `Import` sent (from the server's log at `debug`, or a count in a scratch script, not a test). And for each template: the statements and the time of `POST /api/apps`. The figures go under "Before real users" beside the export's, with the estimates of this plan's "Estimates" next to them where they differ by more than half.

- [ ] **Step 6: Update the README and the carry-over notes as above, and commit**

```bash
git add -A && git commit -m "test: an import of 4,000 lines and a new table from a file end to end, with README and carry-over notes"
```

---

### Task 17: Templates carry their automations

**Lane:** S. **Built only if automations exist in the code when this stage is checked against it** (stage 6 is built beside this one). If they do not, this task is skipped whole, and Task 16's notes gain, under "Import and templates, later": the Load sheets template's automation that adds a load's net weight to its farm unit's inventory, the Equipment template's that emails the shop foreman each morning about work orders past their due date, and whether an import runs a table's automations for the records it adds.

**Files (named as far as they can be before stage 6 is merged):**
- Modify: `server/src/templates/model.ts` (`TemplateDef.automations`), `server/src/templates/loadSheets.ts` (the field `Inventory` on Farm Units; the automation), `server/src/templates/equipment.ts` (the automation), `server/src/templates/apply.ts` (step 7a: the automations, through stage 6's own create service, given `client`), `server/src/records/store.ts` (`BulkAdd.add` does for each record what stage 6 made `create` do)
- Test: `server/test/templates.test.ts`, `server/test/store-bulk.test.ts`

**Interfaces:**
- Consumes: stage 6's service that makes an automation (the one its `POST` route calls), which must take the pool or a joined transaction as the services of Task 1 do (if it opens a transaction of its own on the pool only, widening it to `Db` is this task's first step, with stage 6's own tests as its proof); stage 6's types for a trigger, conditions and actions; whatever stage 6 added to `RecordStore.create` to queue a run.
- Produces:
  - `TemplateDef.automations?: TemplateAutomation[]`, a definition in the template's own words (a table's key, field names, a trigger, conditions as `TemplateCondition`, actions naming fields), turned into stage 6's input by `applyTemplate` after the example records, as its last step, so the examples do not set the automations off: a new app's inventory starts from what its example loads say only if the template says so, and it does not.
  - **Load sheets**: Farm Units gains the number field `Inventory` after `Acres`; the automation `Add a load to its farm unit's inventory`: when a Load is added, update the record `Farm unit` points to: `Inventory` increased by `Net`. Off for the example records (they are added before it exists in the transaction's order, or it is made after them: whichever stage 6's outbox makes true is pinned by the test below).
  - **Equipment and work orders**: the automation `Tell the shop about overdue work orders`: every day at 6:00 in the account's time zone, for each Work Order where `Due` is before today and `Status` is not `Done`, send an email with the subject `Overdue: {Title}` and a body naming `{Equipment}` and `{Due}`. It is made **off**, with no address: the template cannot know the foreman's, and the automation's own page asks for one before it can be turned on. `summaryOf` gains a `makes` line `Automations: <names>`.
  - **An import and automations.** `BulkAdd.add` queues for each record it adds what `create` queues, in the same statement's transaction, so the rule "every write of a record goes through the store, with everything a write means" holds. The check page then says, when the table has automations that are on and that a record added can set off (when added, or on coming to meet their conditions): `Importing these lines can set off <n> automations: <names>.`, the names given only to a person who designs the app and anyone else told the count alone (`Importing these lines can set off <n> automations.`), a line from the import's view (`ImportCheck.automationCount: number` and `ImportCheck.automations: string[]`, additions to the contract made in this task, with its W-lane line on the check page written and tested in the same change by the W engineer). An office importing last year's loads into an app whose inventory automation is on would add a year's weight to the inventory; the line is how it knows to turn the automation off first.
- Tests, added to the two files: every template's automations are made, listed by stage 6's list service, and the Load sheets one runs for a load added after the app is made (a load of 50,000 lb net leaves its farm unit's `Inventory` at 50,000) and did not run for the examples; a template that fails at its last step leaves no automation and no queued run; `BulkAdd.add` of 1,200 records queues 1,200 runs in the three statements' transaction and none when the transaction is rolled back.

- [ ] **Step 1: Read stage 6's create service and its change to `RecordStore.create`; write the failing tests named above against them**
- [ ] **Step 2: Run them to confirm they fail**
- [ ] **Step 3: Add the automations to the model, the two definitions and `applyTemplate`; make `BulkAdd.add` queue runs; add the check page's line with the W engineer**
- [ ] **Step 4: Run `npm test && npm run typecheck -ws --if-present && npm run e2e`; the template browser tests of Task 6 pass unchanged (their forms and reports do not change), and Task 16's README paragraph gains one sentence on the two automations**
- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the Load sheets and Equipment templates carry their automations, and an import says which automations its records will run"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a desktop and on a 360 px phone, in Chromium and WebKit: an owner makes an app from each of **Equipment and work orders**, **Farm units and yield** and **Load sheets**, and without designing anything has its tables, an entry form he fills in on the phone (a load with its farm unit, truck, weights and a photo of the ticket; a work order for a machine; a day's harvest), four tiles on the home page that already show something, and reports that count the record he just entered; `Remove the example records` then leaves his own records and removes the examples, saying which it kept and why.
- A template is made through the services the designer's routes call, in one transaction: a failure at its last step leaves no app, no table and no row; two requests for one name make one app; every name, formula, form and report of a template is one the designer would have accepted, and each can be changed or deleted afterwards like any other.
- The office manager uploads last year's loads, 4,000 lines of an `.xlsx` file, on a desktop or a phone; the columns whose names agree with fields are matched for her; `Check` answers `3,988 lines are ready and 12 have problems.` with `Line 17: Date "13/45/2025" is not a date` and `Line 301: Farm Unit "North 4O" matches no record in Farm Units` among the twelve; `Import the 3,988 ready records` adds exactly those; the twelve arrive as a CSV file whose first two columns are `Line in file` and `What to fix`; corrected in that file and uploaded, they are matched without her touching the two columns and imported as 12 records.
- She makes a new table from a CSV file: each column is offered as a field with a kind guessed from its values; she renames one, changes one's kind, skips one; nothing exists until `Import`, and then the table and its records do, together or not at all.
- Every line of a file is judged by the record validator a form's save uses, with the same words for what a form would refuse; a cell that cannot be read as its field's kind is a problem that names its line, its column and what was in it. A date is never read day first, a two-digit year is never guessed, a number is never rounded without the check saying how many were, and text that begins with `=`, `+`, `-` or `@` comes back from our own exports as what it was.
- `Import` adds every ready line or none; pressed twice, or sent again after its answer was lost, it adds them once; when anything changed between `Check` and `Import` so that a ready line no longer is, nothing is added and the page says to check again.
- Every imported and example record is written through `RecordStore` under the `add` decision, every linked record found under `view`, and every example removed under `delete`: a field hidden from or read-only to the person importing takes no column, and a record they cannot see is not one a line can link to.
- A file that is not a CSV or `.xlsx` file, or is one built to exhaust the reader, is refused in words that say what to do, and nothing of it is kept; an import nobody finished is gone, with its file and its problem file, a day after it was uploaded.
- No screen is wider than 360 px; every held button says why in a status line and keeps focus; every page reached after an upload, a check or an import puts focus on its heading.

## Decisions made while planning

These are the decisions taken before building; docs/notes/stage-1-carryover.md holds what was built and measured.

Each is a choice the stage left open, or a place where the code as built changed what the stage assumed, with its reason and what it costs if it is wrong.

**Where the code differs from what the stage set out**

- **The design services cannot be called inside one outer design transaction as they are built.** `designTransaction(pool, fn)` opens a transaction of its own on the pool through `withTransaction`; `createTable`, `addField`, `changeTable` and `updateTable` call it; `createApp` and `saveHome` send statements on the pool; `createForm` and `createReport` (with their `ownTable` and `prepare`) take a `Pool`. Called from inside another transaction, each would take a second connection and wait for locks the first holds. What changes (Task 1): `withTransaction` joins a transaction when it is handed its client instead of the pool, and those eleven functions take `Db = Pool | PoolClient`. Nothing a route does changes, since a route hands them the pool. A joined call has no savepoint: an error inside it ends the whole outer transaction, which is what a template wants. Cost if wrong (a caller that wants to catch a joined call's failure and go on): a savepoint in the joining branch of `withTransaction`, and Task 1's test of a failure changes with it.
- **"May design this app" is `requireDesign(ctx, tableId | null)` in `server/src/schema/service.ts`** (it asks `authorize(ctx, 'design', …)`), called by `applyTemplate` through every service, by the example routes, and by a new table's import. **"May add records to this table" is the call `RecordStore.create` makes, `this.decide(ctx, table, 'add')`**, which `bulkAdd` makes once for the whole import and whose `readOnlyFieldIds` and `hiddenFieldIds` say which fields take a column. **"May make an app" is the owner rule in `server/src/apps/routes.ts`** (`req.me.isOwner`), unchanged for an app made from a template. **The check of this plan re-reads all three after stage 5 is built.** The stage 5 plan (`docs/plans/2026-12-10-shortline-stage-5-permission-rules.md`) keeps the three by name; it gives `decide` words of its own for a refused add (`Your role can't add records to this table.`), which the import routes pass on as they are; it has `create` fill a person field with the record's maker (`Decision.fill`) and refuse a link to a record its writer cannot see. `BulkAdd.add` must then fill as `create` does (Task 2's rule: whatever `create` gains beyond its insert, `add` gains in the same change; the other gain known to be coming is whatever stage 6 has `create` do to set an automation off, which is Task 17), and the link rule already holds because a line's linked record is only ever found by `matchText` under the `view` decision and its record filter. In the web, `Import records` then shows where `rightsOf(table).add` is true and `New table from a file` and the example records' part where `mayDesign(app)` is (`web/src/access.ts` in that plan); as this plan is written they show to everyone who can open the page and the server refuses. Cost if wrong: a control shown to someone the server will refuse, in the role's words.
- **Records are not created in bulk anywhere today.** `RecordStore.create` validates one record, inserts it in a transaction of its own and reads it back: at least four statements a record, so 4,000 lines would be some 16,000 statements and 50,000 lines 200,000, each import spread over thousands of transactions that could not be undone together. `bulkAdd` (Task 2) is the write counterpart of the export's read in batches of 500: one decision, `create`'s validator for every record, one `insert … select … from unnest(…)` for each 500 on the caller's transaction, and no read-back (an import shows counts, not records). It takes no files. Cost if wrong: see "Estimates"; the batch size is one number.
- **An import reads its file more than once**: once when it is uploaded (the sheets, the names, the first 20 lines, the count of lines and each column's guessed kind), once for each `Check`, and for `Import` once to learn the records its link columns name, before the transaction, and once inside it. What the stage set out reads as one pass. Reason: nothing of a file's lines is kept in the database between steps (50,000 lines of 200 columns are not a row's worth of JSON), a check must be of the file and the tables as they are when it is pressed, and the link lookups of `Import` are kept out of the transaction that holds the table's locks. Cost if wrong: time, estimated below; a file of 20 MB is read in well under the time its lines take to insert.
- **A kept import's file is not a row of `core.files`**: that table ties a file to an attachment field of a record and to the account's count of attached files. The import's file and its problem file are stored by the same file store under `fileKey(accountId, id)`, claimed in `core.file_removals` when they are received (`claimUpload`, due after `FILE_LIMITS.pendingHours`, the same 24 hours an import is kept) and removed by the sweep that removes every abandoned upload; the sweep gains one statement that deletes import rows older than a day. So storage, sweep and the upload limits are the attachment's, and nothing has to release a claim: an import that finishes leaves its file to the same sweep. Cost if wrong (imports to be kept longer than a day, or listed): a `due` moved when the row is touched, and a list route.
- **The upload path was a closure inside `server/src/files/routes.ts`.** It moves, unchanged in behaviour, to `server/src/files/receive.ts` as `uploadReceiver(options)`: the slot of three uploads a person, the wait for a silent sender, the total time limit, the kind decided from the bytes (`sniffKind`), the claim before the first byte is stored, and `abandonUpload` on every failure; its options are the size limit and four messages. The attachment route's tests pass unchanged and are the proof. An import's file is at most 20 MB, not the attachment's 25: a workbook is read with its shared text in memory, and 20 MB of CSV is already more than 50,000 lines of 200 short columns. Cost if wrong: one number.
- **The kind of an import's file is decided from its bytes, and a zip is not yet a workbook.** `sniffKind` says `zip`; `importKind` then asks the zip's directory for `[Content_Types].xml` and `xl/workbook.xml`. A file in the older compound format (`.xls`, or an `.xlsx` saved with a password) is told apart by its first eight bytes and refused in words that say to save it as `.xlsx` without a password. The name's ending is never believed alone, and `cleanFileName` is what the stored name and the problem file's name pass through.
- **The problem file is written by `writeCsv`, guard and all**, as the stage set out, and the import's reader is the writers' counterpart: `unguarded` takes away one apostrophe exactly where `guarded` would have put it (before `=`, `+`, `-`, `@`, a tab or a return), so text is unchanged by export then import. Two things follow from the guard that the stage did not name. A negative number written as text would come back as `'-120` to a person who opens the file; so a cell that is plain negative-number text is written as a number cell. And a person's own text that began with an apostrophe before one of those characters loses it; that is in the notes as a known limit.
- **The words of a problem.** A cell that cannot be read as its field's kind gets the import's own words (`is not a number`, `is not a date`, `is not yes or no`, `is not one of the choices`) with the column's name and the cell's text before them, because the validator's (`Enter a number`, `Pick one of the listed choices`) speak to a person at a form who is about to type. Everything the validator itself refuses (`This field is required`, `Keep this under 10,000 characters`, a date outside years 1 to 9999) keeps its words, after the column's name. The example `matches no farm unit` is `matches no record in Farm Units`: a table has one name, as its designer typed it, and no singular.
- **Making an app moves from a one-field form on the app list to a page of its own, `/apps/new`.** Three templates, each with a paragraph and a list of what it makes, do not fit in a line of the list at 360 px. `New app` on the list is a link to it; the browser tests' `signUpAndOpenShop` changes in one place. Cost if wrong: the page's body in a dialog.
- **The templates make what the browser tests build by hand, with the same names** (`Equipment`, `Work Orders`, `Farm Units`, `Trucks`, `Loads`; `Name`, `Serial number`, `Last service`, `Service due`, `Overdue`, `Work orders`, `Total cost`, `Title`, `Status` of `Open`, `Waiting`, `Done`, `Due`, `Cost`, `Ticket`, `Date`, `Farm unit`, `Truck`, `Notes`, `Ticket photo`; weights carry their unit in the field's name: `Gross (lb)`, `Tare (lb)`, `Net (lb)`, `Net hauled (lb)`; the form `Load entry`; the reports `Loads this month by farm unit`, `Loads by month`, `Open work orders by status`, `Overdue work orders`, `Loads this month`), and add what an operation of that kind needs beside them: `Make`, `Year` and a `Status` on Equipment, a `Crops` table and a `Crop` link on Loads, `Acres`, and for Farm units and yield a `Harvest` table (date, farm unit, crop, tons) from which a unit's yield per acre and a crop's tons on hand follow. The existing tests keep building by hand: they test the designer.
- **The plan has eighteen tasks, numbered 0 to 17**, the last of them skipped whole when automations do not exist (Task 17 says what then goes into the notes). Three checkpoints: Tasks 6, 12 and 16.
- **Counts and numbers that depend on stage 5.** The browser test counts here start from the sixteen tests listed in each project as the code stood when this was planned; the stage 5 plan adds three, so with it merged every browser count in this plan is three higher (25 listed in each project and 75 in all at the end; 24 passed and 1 skipped in `desktop`, 25 in each phone project). The migrations are `012` and `013` here and `013` and `014` after stage 5's `012_roles.sql`. A person field (stage 5) takes no column in an import, as an attachment takes none: `isImportableType` names the kinds that do, and a line cannot yet name a person by email (in the notes).

**Choices the stage left open**

- **A template is typed data in the server, applied through the services; it is not a copy of stored rows and not SQL.** Reason: every rule the designer enforces (names, formulas, what a rollup may total, what a form and a report may hold) is checked for a template by the code that checks a person, and a template that stops being valid fails its own test the day the rule changes. `GET /api/templates` serves a summary of each made from the definition, so the page cannot describe something the template does not make. Cost if wrong: making an app from a template takes some 300 statements (below); a faster path would be a second way to make a table.
- **`POST /api/apps` takes an optional `template`**, and no second route makes an app. The answer is the app, as before.
- **Example records are marked in a table of their own**, `core.example_records (app_id, table_id, record_id)`, and "unchanged" is "still at version 1": every save of a record raises its version, so a record anyone has edited is theirs. An example something of the person's links to is kept by the delete's own refusal, and the answer says how many were kept for each reason. Cost if wrong: an example edited and then put back exactly as it was is kept; it is deleted by hand.
- **Removing the examples is not one transaction**: each record is deleted through the store in a statement of its own, the linking tables' records first. Reason: a record with something linking to it is refused one at a time by the store, and one refusal must not undo the rest. Cost if wrong: a removal cut short has removed some; pressing again removes the others, and the count on the page is read again.
- **Examples are dated from the day the app is made** (a load today, a work order due last week) in the account's time zone, so the reports named `this month` and the tile of overdue work show something on day one. Cost if wrong: none after the examples are removed.
- **Limits**: a file of at most 20 MB, 50,000 lines and 200 columns; a worksheet at most 256 MB unpacked and a workbook's shared text 32 MB; two files read at once in a server process (a third is `busy`, 503, in words that say to try again in a moment); five imports waiting for each person (a sixth upload discards the oldest, which nobody can reach without its address anyway); an import kept 24 hours. 50,000 is the export's limit, so what was exported can be imported. Cost if wrong: each is one number in `IMPORT_LIMITS`.
- **The `.xlsx` reader is written here, with no new dependency**: a zip directory reader over the stored file (`zipRead.ts`), `node:zlib`'s streaming inflate with a cap on what comes out, and a scanner for the four XML parts a workbook's values need (`xml.ts`), some 500 lines with their tests. Reason: no dependency is added without need; the readers that exist either build the whole workbook in memory or carry formats nobody asked for; and the limits a hostile file must meet (sizes that lie, parts that inflate without end, `<!DOCTYPE`) are ours to state and test. Cost if wrong (a real spreadsheet program writes something the scanner does not read): the file is refused in words, never misread; the notes list the programs still to check, and `fflate` with a streaming XML reader behind `openSheet` is the fallback.
- **`.xls` is not read.** The page and the refusal say to save as `.xlsx` or CSV.
- **CSV**: UTF-8 with or without its mark, UTF-16 by its mark, and Windows-1252 when the bytes are not UTF-8 (what Excel on Windows saves as plain `CSV`); the separator is a comma unless a `sep=` line says otherwise or more than half of the first ten lines split into more cells by semicolons or tabs; quotes as RFC 4180, a quote that never closes refused with its line. Cost if wrong: a file in another old code page shows wrong letters in the first lines the page shows, where a person sees it before importing.
- **Dates are read month first, always.** `2025-10-03`, `10/3/2025`, `10-3-2025`, `3 Oct 2025`, `October 3, 2025` and a spreadsheet's date cell are dates; a first number over 12 is a problem that says dates are read month first; a two-digit year is a problem that says to write four digits; a date cell with a time keeps its day. The check page says when any date was read month first, with an example. Reason: the customers are American farm offices, and a day silently read as a month is the worst failure an import has. Cost if wrong: an office that writes the day first must change the column in its spreadsheet; a setting on the account is in the notes.
- **Numbers**: digits with an optional sign, thousands separators in threes, a decimal point, brackets for a negative, one currency sign, a percent sign (dropped, the number kept as written); a decimal comma, an exponent typed as text and more than fifteen digits before the point are problems. More than 6 decimal places are rounded to 6, half away from zero, and the check says how many numbers were. Cost if wrong: `1.234,56` is a problem, never 1.23456.
- **Checkboxes** read `yes`, `no`, `true`, `false`, `y`, `n`, `x`, `1`, `0` in any case and a spreadsheet's own true or false; an empty cell is no. Anything else is a problem.
- **A choice is matched by its name**, ignoring case and outer spaces; a value that is not one of the field's choices is a problem and is never added to the field: adding a choice is a design change, made in the designer. In a new table a column of at most 12 different values, each used twice or more on average, is offered as a choice list of those values, every spelling of one value being that value.
- **A link column names one record.** It is compared with the linked table's record name, or with another text or number field of it the person picks (`by`), ignoring case and outer spaces; no record is a problem, and so are two. Reason: guessing between two `North 40`s would file a load under the wrong unit. The records are looked up 500 texts at a time through the store, under what the person may see. Cost if wrong: an office with duplicate names must make them differ or pick another field.
- **A column is proposed for a field when their names agree** ignoring case, spaces and punctuation (`Farm Unit`, `farm_unit`, `FARM UNIT`); a field is proposed once; the problem file's two columns are never proposed. A required field with no column holds `Check` with words that name it.
- **Kinds are guessed only when every filled cell of the column reads as that kind**, in the order date, number, checkbox, choice list, text; a column of numbers with leading zeros (`00123`) is text, so ticket and ZIP codes keep them. One word among the numbers makes the column text, and the person changes it knowing a line will be a problem (the browser test does exactly this).
- **A new table from a file can hold text, number, date, checkbox and choice list fields.** Links, lookups, rollups and formulas are added in the designer afterwards. The table is made by `createTable` and `addField` inside the import's transaction, so a failure leaves no table, and `Check` for a new table judges the lines against the fields as they would be. `bulkAdd` is asked for the new table inside that transaction; its decision is worked out from the caller's context and reads nothing from the database today, which the check of this plan confirms again after stage 5.
- **Lines are numbered as the spreadsheet numbers them** (the names are line 1), blank lines are passed over and keep their numbers, and a file with no line of names can be read with its first line as a record.
- **`Check` judges and stores its answer; `Import` judges again.** The import sends the number of ready lines it was shown; inside the transaction every line is judged again against the table as it now is, and unless exactly that many are ready nothing is added and the answer is `conflict`, in words that say to check again. Reason: between the two a field can be made required, a choice removed or a linked record deleted, and the person agreed to a number. Cost if wrong: an import refused because someone added a farm unit that turns a problem line into a ready one; checking again takes a second.
- **The whole import is one transaction**, open for as long as its inserts take (estimated at 3 to 8 seconds for 50,000 lines). A design change to that table waits for it, and saves to the table queue behind the waiting change; with no design change waiting, saves go on beside the import. Cost if wrong: a statement timeout cuts a very slow import and nothing is added; batches committed one at a time would break "all or none".
- **An import belongs to the person who uploaded it**, and to nobody else, the owner included: the file is theirs until its lines are records. It is found by its address only; there is no list of imports (in the notes).
- **The first 100 problems are shown on the page**; the file has them all. A line with several problems says each, joined by `; `, in the file.
- **The match is sent whole with `Check`** and kept on the import, so going back to the matching page shows what was chosen, and the page holds no draft the server has not seen.
- **Imported records do not go through a form**, so a form's hidden defaults do not apply; they are records added to the table by someone who may add records to it.

## Estimates

Nothing here was measured: no build of this plan exists, and Task 16, Step 5 measures each figure and writes it into the notes. Each is worked out from statements counted in the code and from the two measurements the notes already hold for this machine (an export of 50,000 records of 30 fields in 2.9 to 3.5 s as CSV, which is 100 reads of 500 records; and `plant()` in `server/test/reporting.ts`, which adds records with the same `insert … select … from unnest` shape).

- **A template**: 250 to 350 statements on one connection (a field costs its locks, its checks, its `alter table` and its row; a formula, lookup or rollup also its dependency rows), 0.3 to 0.8 s. The example records are one `bulkAdd` statement for each table.
- **An import of 4,000 lines with two link columns** (the loads of the example): `Check` sends 2 to 16 `matchText` statements (one for each link column for each batch that names a record not yet met; with two farm units and two trucks, 2) and 2 on the import's row, in 0.2 to 0.5 s, most of it reading the file. `Import` sends 8 inserts of 500 lines, the same `matchText` statements before its transaction, and about 6 of its own (the row `for update`, the locks, the update): 16 to 30 statements, 0.3 to 0.8 s.
- **An import of 50,000 lines**: 100 inserts, 2 to 200 `matchText` statements and about 6 more: 108 to 306 statements. `Check` 1.5 to 4 s; `Import` 3 to 8 s, of which the inserts are the larger part (each insert of 500 lines also checks its link columns' foreign keys and updates the table's indexes). An `.xlsx` file adds its inflating and scanning, some 0.5 to 1.5 s for 50,000 lines of 8 columns.
- **Memory**: a CSV file is read whole (at most 20 MB of bytes and, decoded, twice that as text); a workbook's shared text is held whole (at most 32 MB unpacked) and its sheet is scanned as it inflates, 64 KB at a time; lines are judged and inserted 500 at a time. With two files read at once that is some 150 MB at the worst over the server's idle 105 MB.
- **`matchText` against a large table** (5,000 farm units, 500 texts): one statement that folds the name of every record it may see; with no index on the folded name, some tens of milliseconds a batch. An index is in the notes as the thing to add if Step 5 finds it slower.

## What was run while planning

No test in this plan was run, and no figure in its tests was observed: the suites and the servers were not started while it was written. What was done instead:

- The shared and server code this plan gives in full was type-checked (`npx tsc --noEmit`, exit 0) on a copy of the sources outside the repository: `shared/src/templates.ts` and `shared/src/import.ts` with their `package.json` exports; `withTransaction` joining and the eleven widened signatures (Task 1), with every existing caller unchanged; `bulkAdd`, `matchText` and `deleteUnchanged` in `server/src/records/store.ts` (Task 2); `server/src/templates/model.ts`, the three definitions, `index.ts` and `apply.ts` (Task 3).
- Every label, role name and helper a browser test uses was read in the pages and in `e2e/smoke.spec.ts` as they are; every message a test expects is in the Messages table or in the file named beside it.
- The figures the template tests expect (counts, sums and which examples a removal keeps) were worked out by hand from the definitions in Task 3.
- Not run: every test file and added test shown; each task's "confirm it fails" step; the browser tests; the readers of Tasks 7 and 8 against a file written by Excel, Numbers or Google Sheets (the tests' workbooks are written by the export's own writer, by `fflate` and by `e2e/sheets.ts`). The first engineer to run a task's tests should expect to correct a figure or a locator here and there, and Step 3 of each checkpoint is where a gap between the two lanes is closed.
- Not checked anywhere: a real phone's file chooser handing over a file from its cloud storage; the problem file opened and saved in Excel; a workbook written by Numbers. Task 16 puts each in the notes.
