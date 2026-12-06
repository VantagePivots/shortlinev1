# Shortline Stage 3b (Attachments) Implementation Plan

**Goal:** A table can have attachment fields, and a form can ask for one. A driver fills in a load on a phone, attaches a photo of the scale ticket, sees its thumbnail, and saves; the next person opens the load, sees the photo, opens it full size, and can remove it. A mechanic attaches two photos and a PDF to a work order from the record page. Deleting a record, a field or a table removes its files.

**Architecture:** The bytes of a file live behind a `FileStore` interface with one driver, a directory on disk; nothing outside the driver sees a path. What is known about a file is a row of `core.files`: pending from the moment it is uploaded, attached once a record save lists it. An attachment field has no column in its record table: its value is the list of its files, read from `core.files` with one query per page of records and written inside the record save's own transaction by the existing `RecordStore`, so types, access and the version check stay where they are. Deleting a row of `core.files`, by any route, puts its blob on a removal queue in the same transaction (a trigger); a sweeper inside the server removes queued blobs after the commit, and pending files nobody attached within 24 hours. The server decides what a file is from its first bytes and does no image processing; the browser shrinks photos and makes thumbnails before it uploads. The rules both sides need (limits, the kinds that can be attached, name cleaning, sizes in plain units, what an attachment field cannot do) live once in `shared/src/files.ts`.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. One new dependency: `@fastify/multipart` `^10.1.9`, in `server`.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 3b scope against the spec:** the attachment field type ("Each table has typed fields: text, number, date, checkbox, choice list, attachment, link to another table, lookup, rollup and formula"), the "attachment size limits" the spec leaves to the builder, and the two items of `docs/notes/stage-1-carryover.md`, section "Stage 3b (attachments)". An S3-compatible driver, virus scanning, range requests and video, an in-page viewer, uploading from the grid, an "original size" switch, drag and drop, attachments in exports and import, storage tiers and a storage-used display, and files in rollups or formulas are out of scope and are written into the carry-over notes in Task 14.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. The one new dependency is `@fastify/multipart` `^10.1.9` in `server`; the lockfile changes only by it and what it brings. No image library and no native dependency: the server never decodes a picture.
- Each account's data lives in its own Postgres schema, and its files under its own key prefix. A file key is `<account schema name>/<file id>` or `<account schema name>/<file id>.thumb`, built only by `fileKey` and `thumbKey` in `server/src/tenant/names.ts` from the account id and an id the server made. Nothing a request sends (a file name, a content type, a path) is ever part of a key, a path or SQL text; all values are bound parameters.
- Every statement on `core.files` or `core.file_removals` made for a request binds the caller's account id. An id in a request path that belongs to another account answers `not_found` with the same body as a missing id; a malformed id answers `not_found` before any query. A file id inside a request body that this person may not attach gets the same field message whether it is missing, someone else's, in another field, or in another account.
- The server enforces access on every read and write. Every record read and write, and every decision that a person may read a file, goes through `RecordStore`. Uploading needs the `change` decision for the table; reading a file needs `view`.
- `server/test/common.test.ts` fails any file outside `server/src/lib` that restates the uuid pattern, the Postgres codes `23503` and `23505`, or `new AppError('not_found', 'Not found')`: new code uses `isUuid`, `isForeignKeyViolation`, `isUniqueViolation` and `notFound()`.
- Error codes are the existing ones. Every database error a request can cause is answered in the `ApiError` shape (`busy`, `not_found`, `invalid`, `conflict`), is logged through the store's log, and never surfaces raw: every new statement runs under `storeError` (`server/src/records/store.ts`) or `designTransaction` (`server/src/schema/service.ts`), and each task that adds a statement pins the errors it can meet. A file too large answers 413 with code `invalid`, as Fastify's own too-large answer already does.
- A refused, failed or cut-off upload leaves no row in `core.files` and no blob. A blob is removed only after the commit that removed its row. A crash at any moment leaves at worst a blob with no row, which the next sweep removes; never a row whose blob is missing.
- Lock order for design changes stays app row, then `core.tables` rows in id order, then `core.forms` rows, then the field row; a link's target record table is locked `share row exclusive` before the linking table is altered. Files add: a record save writes its record row first and its `core.files` rows after; the pending-file insert locks its account row (`for no key update`) and takes nothing after it but what its insert's foreign keys take.
- Every rule is stated once and called. The limits, the kinds that can be attached, name cleaning, sizes in plain units, the messages and what an attachment field cannot do live in `shared/src/files.ts` (`@shortline/shared/files`); the server's record value checks stay in `server/src/records/validate.ts`.
- A new statement stays under the bound-value and time limits already in place: a page of records reads its files with one statement that binds two arrays, and a record save changes its files with three statements, whatever the number of fields or files.
- The web app's save paths never lose what a person added: uploaded files stay in the list through every failed save and are sent again; `Save` and `Save and add another` are held while an upload of the page is running; the attachment input takes no change while a save is out.
- Online only: no service worker, no offline cache, nothing written to browser storage.
- One responsive web app. Every screen works at 360 px wide and the page never scrolls sideways. Every control of the attachment input is at least `var(--tap)` (48 px) tall; thumbnails are 72 px squares; a long file name wraps, and its full name is in the accessible name of its link.
- Interface copy says file, photo, field, table, record and form. It never says column, row, blob, key, MIME or upload target.
- Tests are real code that can fail, never comments. Tests do not depend on the database's text ordering or on the machine's speed: an upload in a test is held and released by the test (a gated mock or a gated stream), never by a pause; a pause is only used to show that something does not happen. A test that replaces a global (`XMLHttpRequest`, `navigator.maxTouchPoints`, `window.matchMedia`, `pool.query`) puts it back.
- jsdom cannot decode a picture. The decisions about a picture (whether to shrink it, to what size, what is sent) are pure functions tested in jsdom; the drawing is behind one seam, `decodeImage` in `web/src/files/draw.ts`, which the tests replace and the browser tests prove.
- Components are written as the code base writes them: a function with typed props and no declared return type.
- Server tests close their harnesses with `trackHarnesses()`; web tests render through `renderApp` and `mockApi` from `web/src/test-utils.tsx` (`renderApp` fails a test whose page throws while drawing; `mockApi` answers only the routes it lists); the browser tests use the helpers in `e2e/smoke.spec.ts`, and `e2e/guard.ts` is not changed.
- A task lists every existing test file whose expectations it changes. After every task, `npm test && npm run typecheck -ws --if-present` passes; a task that changes what the browser tests see runs `npm run e2e` as well.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after.

## Review Focus

1. **A file whose name or bytes try to be something else.** An HTML page named `ticket.jpg`, an SVG, a name of `../../etc/passwd`, a name carrying a right-to-left override so `gpj.exe` reads as `exe.jpg`, a 300-character name. The kind comes from the first bytes, never from the name or what the browser says (Task 4, `%s is refused`, whose table holds `a web page named as a photo` and `an SVG named as a PNG`); the name is cleaned for display and never reaches a key or a path (Task 1, `a file name is cleaned for display …`; Task 6, `a file that is not what its name says is refused, and a name never reaches the store`); and what is served cannot run in the page's origin: the stored type with `nosniff`, a sandboxing content security policy, and `attachment` for everything but pictures and PDFs (Task 8, `a file is served with headers that keep it from running …`).
2. **A 20 MB photo on a weak signal that fails at 95 % and is tried again.** The photo is shrunk before it is sent, once; a failed upload stays in the list as `Not uploaded. <message>` with `Try again`, which sends the same prepared file and never a second copy of a finished one (Task 11, `a failed upload stays in the list and Try again sends the same file`); the upload that was cut off left no row and no blob on the server (Task 6, `an upload cut off part way leaves no row and no blob`); the page's `Save` waits for running uploads and is not blocked by a failed one (Task 12, `Save waits for the uploads, and a failed upload does not block it`).
3. **The sweeper and a save racing, and a crash between storing a file and recording it.** A save can never attach a file the sweep is removing, and the sweep can never remove a file a save attached: either the save is refused with `That file is no longer available. Add it again.` or the file is attached and its blob stays (Task 9, `a save racing the sweep 20 times …`). Bytes are stored only after a removal claim for them is committed, and the claim is dropped in the transaction that records the file, so no crash leaves a blob the sweep cannot find (Task 5, `a pending file is recorded and its claim dropped together`; Task 9, `a claim left by an upload that never finished is swept once it is due`).
4. **Another account guessing file ids, and another person's pending file.** `GET /api/files/:fileId` and its thumbnail answer the same 404 body for a file of another account, a pending file of another person, an unknown id and an id that is not a uuid (Task 8, `files of another account, another person's pending files and ids that name nothing are the same 404`); a save that lists such an id is refused with the one field message and attaches nothing (Task 7, `an id this person may not attach is refused the same way whatever it is`).
5. **Two people changing one record's files at once, and a record deleted while a file for it waits.** The second save meets the version check, changes nothing, and its files stay pending for the reload (Task 7, `two saves of one record's files racing 20 times: one wins and the other is told to reload`). A save for a record that has been deleted answers `not_found` and attaches nothing; the waiting file is swept (Task 7, `a record deleted while a file waits for it …`; Task 9, `pending files older than 24 hours are removed`).

---

## File Structure

```
shared/src/types.ts                          + 'attachment'; AttachmentValue; CellValue takes a list of files; FileCounts
shared/src/files.ts                          the attachment rules both sides use (@shortline/shared/files)
shared/src/forms.ts                          an attachment field is a form input; what it cannot be on a form
shared/src/formula/check.ts                  attachment fields refused by lookups, rollups and formulas, in words
shared/test/files.test.ts                    their tests
server/package.json                          + @fastify/multipart
server/migrations/009_files.sql              core.files, core.file_removals, the removal trigger, the field type
server/src/config.ts                         FILES_DIR, ACCOUNT_FILE_QUOTA_BYTES
server/src/main.ts                           opens the file store or refuses to start; starts the sweeper
server/src/app.ts                            the file store among the app's dependencies; registers the file routes
server/src/errors.ts                         a too-large answer (413, code invalid)
server/src/tenant/names.ts                   fileKey, thumbKey
server/src/files/store.ts                    FileStore and its disk driver
server/src/files/sniff.ts                    what a file is, from its first bytes
server/src/files/meta.ts                     core.files and core.file_removals for uploads: claims, pending files, the quota, counts
server/src/files/records.ts                  core.files for records: a page's files, attach, keep, remove
server/src/files/routes.ts                   upload, read and thumbnail routes
server/src/files/sweeper.ts                  removes queued blobs and old pending files
server/src/schema/fieldTypes.ts              'attachment' is a field type with no column
server/src/schema/fieldConfig.ts             an attachment field has no settings
server/src/schema/service.ts                 add and delete an attachment field; it cannot name records
server/src/schema/routes.ts                  GET /api/tables/:tableId/files/count
server/src/records/validate.ts               a list of file ids as a record value
server/src/records/readPlan.ts               attachment fields are read as lists of files
server/src/records/store.ts                  reads a page's files; attaches, keeps and removes in the save; deletes with the record
server/test/harness.ts                       a files directory per harness
server/test/files.ts                         sample bytes, generated uploads, stored files for tests
web/src/api/client.ts                        answerFailure, shared by fetch and upload
web/src/tables/values.ts                     a list of files as a value: shown, sent, compared
web/src/tables/useRecords.ts                 request values are WireValue
web/src/files/api.ts                         paths and fetchers for files
web/src/files/transport.ts                   sends one file with its progress
web/src/files/draw.ts                        the one place a picture is decoded and drawn
web/src/files/prepare.ts                     whether to shrink, to what size, and the thumbnail
web/src/files/useUploads.ts                  a page's uploads: two at a time, cancel, try again
web/src/files/AttachmentInput.tsx            the files of one field: list, Add files, Take photo
web/src/files/AttachmentCell.tsx             the grid's cell: two thumbnails and the count
web/src/files/fakeSends.ts                   gated uploads for the web tests
web/src/forms/FormFields.tsx                 an attachment line
web/src/forms/FormEntry.tsx, FormEdit.tsx    uploads on the form pages
web/src/forms/FormEditor.tsx                 an attachment field's line in the designer
web/src/tables/RecordPage.tsx                uploads on the record page
web/src/tables/RecordGrid.tsx                the attachment cell; no sort on an attachment field
web/src/tables/AddFieldDialog.tsx            the Attachment kind
web/src/tables/FieldMenu.tsx, TablePage.tsx, Dialogs.tsx   delete questions that count attached files
web/src/tables/FormulaEditor.tsx             attachment fields are not offered to a formula
web/src/styles.css                           the attachment input and cell
e2e/smoke.spec.ts, e2e/urls.ts, e2e/playwright.config.ts, e2e/reset-db.ts   the attachments example; a files directory for the run
.env.example, .gitignore, scripts/with-default-env.mjs, README.md, docs/notes/stage-1-carryover.md
```

## Shared Types (after this stage)

```ts
// shared/src/types.ts — Task 1 adds the first three; Task 3 adds FileCounts. Every other type is unchanged.
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup' | 'formula' | 'attachment';
/** One file of an attachment field as a record carries it. `contentType` is what the server found the file to be. */
export interface AttachmentValue { id: string; name: string; size: number; contentType: string; hasThumb: boolean }
export type CellValue = string | number | boolean | LinkValue | AttachmentValue[] | null;   // an attachment field reads [] when it holds none
/** How many attached files a table holds, and in which fields; fields holding none are left out. */
export interface FileCounts { total: number; byField: Record<string, number> }
```

An attachment field's value is written as the full list of file ids the field should hold: `{ values: { <field id>: ["<file id>", …] } }`. It is read as `AttachmentValue[]`, ordered by `attached_at`, then id. HTTP status per code is as before. "Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<field id>]`.

## Messages (each written here once; `shared/src/files.ts` unless another file is named)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `FILE_TOO_LARGE` | `That file is larger than 25 MB` | upload, 413 `invalid`; the browser's own check before sending |
| `FILE_KIND_REFUSED` | `That kind of file can't be attached` | upload, 422 `invalid`; the browser's own check before sending |
| `FILE_EMPTY` | `That file is empty` | upload, 422 `invalid` |
| `NO_FILE_SENT` | `Choose a file to attach` | upload with no file part, 422 `invalid` |
| `STORAGE_FULL` | `This account's file storage is full` | upload, 422 `invalid` |
| `UPLOADS_BUSY` | `Too many uploads at once. Try again in a moment.` | a fourth upload at once, 503 `busy` |
| `STORE_UNAVAILABLE` | `Files can't be stored right now. Try again later.` | the store failed while writing, 503 `busy` |
| `FILE_UNAVAILABLE` | `That file is no longer available. Add it again.` | record save, field message |
| `FILE_UNREADABLE` | `That file can't be opened right now. Try again later.` | reading a file whose bytes the store fails to give, 503 `busy` |
| `TOO_MANY_FILES` | `A field can hold up to 20 files` | record save, field message; the browser's own check |
| `FILES_NOT_A_LIST` | `Give the files as a list` | record save, field message |
| `ATTACHMENT_CANT.nameRecords` | `An attachment field can't name records` | table change, field message `labelFieldId` |
| `ATTACHMENT_CANT.beLookedUp` | `An attachment field can't be shown by a lookup` | add field, field message `targetFieldId` |
| `ATTACHMENT_CANT.beRolledUp` | `An attachment field can't be totalled by a rollup` | add field, field message `targetFieldId` |
| `ATTACHMENT_CANT.beHiddenOnForm` | `An attachment field can't be hidden, kept or given a default` | form design, under the field's line |
| `attachmentInFormula(name)` | `"<name>" holds files, so a formula can't use it` | formula check |
| `WAIT_FOR_UPLOADS` (`web/src/files/useUploads.ts`) | `Wait for the uploads to finish` | beside `Save` while an upload runs |
| `notUploaded(message)` (`web/src/files/useUploads.ts`) | `Not uploaded. <message>` | beside a file whose upload failed |
| `deleteQuestion(name, files)` (`web/src/tables/Dialogs.tsx`) | `Delete "<name>" and 14 attached files? This can't be undone.` (`1 attached file` for one; unchanged when there are none) | deleting a field or a table |
| `deleteWithFilesQuestion(name)` (`web/src/tables/Dialogs.tsx`) | `Delete "<name>" and its attached files? This can't be undone.` | the same, when the files could not be counted |

Words on the attachment input and the dialogs, each used exactly so: the buttons `Add files`, `Take photo`, `Remove`, `Cancel` and `Try again`; `Waiting to upload` beside a file that has not started; `Counting attached files...` while a delete question's count is fetched.

Messages that already exist and are used as they are: `This field is required` (`FIELD_REQUIRED`), `Can't sort by that field`, `Not found`, `Someone else changed this record. Reload to see their changes.`, `Only link, lookup, rollup and formula fields have settings`, `Only choice fields have choices`, `Your session ended. Sign in, then try again.` (`SESSION_ENDED_SAVE`).

---

### Task 1: The attachment rules both sides use

**Files:**
- Create: `shared/src/files.ts`, `shared/test/files.test.ts`
- Modify: `shared/src/types.ts` (the types in Shared Types), `shared/package.json` (export `"./files": "./src/files.ts"`), `shared/src/forms.ts` (`isFormInputField`, `formDesignProblems`), `shared/src/formula/check.ts` (`lookupTargetProblem`, `rollupTargetProblem`, `useField`), `web/src/tables/values.ts`, `web/src/tables/useRecords.ts` (`Values` is `Record<string, WireValue>`), `web/src/forms/FormEditor.tsx` (`storedDefault`: a list of files is no default, so it stores null)
- Test: `shared/test/files.test.ts`, `shared/test/forms.test.ts`, `shared/test/check.test.ts`, `web/src/tables/values.test.ts`

**Interfaces:**
- Consumes: `isPlainFieldType`, `isCalculatedFieldType` (`shared/src/formula/fields.ts`); `FieldDef`, `TableDef`, `FormFieldInput`.
- Produces (from `@shortline/shared/files`; every later task uses them and none restates them):

```ts
export const FILE_LIMITS: {
  maxFileBytes: 26_214_400;        // 25 MB, one file
  maxFilesPerField: 20;            // one field of one record
  maxNameLength: 200;              // characters of a cleaned name
  thumbMaxEdge: 400; thumbMaxBytes: 102_400;                                 // a thumbnail: 400 px, 100 KB
  shrinkMaxEdge: 2400; shrinkOverBytes: 2_097_152; shrinkQuality: 0.85;      // a photo before upload
  pendingHours: 24;                // how long an uploaded file waits to be attached
  uploadsPerPerson: 3;             // in flight at once, on the server
  uploadsPerPage: 2;               // in flight at once, in the browser
};
export type FileMark = 'photo' | 'pdf' | 'text' | 'sheet' | 'document';
export type FileKindId = 'jpeg' | 'png' | 'webp' | 'gif' | 'heic' | 'heif' | 'pdf' | 'text' | 'csv' | 'docx' | 'xlsx';
export interface FileKind { id: FileKindId; contentType: string; extensions: readonly string[]; mark: FileMark; inline: boolean }
export const FILE_KINDS: readonly FileKind[];              // the table in the test below, in that order
export const FILE_MARKS: Record<FileMark, string>;         // Photo, PDF, Text, Sheet, Document
export function fileKind(id: FileKindId): FileKind;
export function fileKindOf(contentType: string): FileKind | null;      // by the stored content type, exactly
export const FILE_ACCEPT: string;                          // the file picker's accept: each kind's type (without parameters) and extensions
export function fileExtension(name: string): string;       // after the last dot, lower case; '' when there is none or the name starts or ends with it
export function mayBeAttached(name: string): boolean;      // the extension is one a kind has: the browser's check before sending
export function cleanFileName(raw: unknown): string;
export function formatBytes(bytes: number): string;
export function filesCountText(n: number): string;         // '', '1 file', '3 files'
export function attachedFilesText(n: number): string;      // '1 attached file', '14 attached files'
export const FILE_TOO_LARGE, FILE_KIND_REFUSED, FILE_EMPTY, NO_FILE_SENT, STORAGE_FULL, UPLOADS_BUSY, STORE_UNAVAILABLE,
  FILE_UNAVAILABLE, TOO_MANY_FILES, FILES_NOT_A_LIST: string;          // the texts in Messages
export const ATTACHMENT_CANT: { nameRecords: string; beLookedUp: string; beRolledUp: string; beHiddenOnForm: string };
export const attachmentInFormula: (name: string) => string;
```

```ts
// web/src/tables/values.ts
export function isLinkValue(value: CellValue | undefined): value is LinkValue;            // no longer true of a list
export function isFilesValue(value: CellValue | undefined): value is AttachmentValue[];
export const filesOf: (value: CellValue | undefined) => AttachmentValue[];                // the list, or [] for anything else
export type WireValue = string | number | boolean | string[] | null;                      // a list of files travels as its ids
```

- `cleanFileName`: the part after the last `/` or `\`; control characters and the direction characters (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) removed; spaces trimmed and leading dots dropped; cut to 200 characters (counted as code points) keeping a last extension of 1 to 10 letters or digits; `file` when nothing is left or the value is not text.
- `formatBytes`: under 1024, `<n> bytes` (`1 byte`); then whole KB; then MB or GB with at most one decimal; a value that rounds to 1024 of its unit is written in the next (1,048,575 is `1 MB`). Units are 1024-based, so the cap reads `25 MB`.
- `isFormInputField` holds for an attachment field, so the default form has it and `formInputs` returns it. `formDesignProblems` gives an attachment field's entry `ATTACHMENT_CANT.beHiddenOnForm` when it is hidden, kept or has a default; it may be required.
- `lookupTargetProblem` gives `ATTACHMENT_CANT.beLookedUp` and `rollupTargetProblem` (for sum, average, smallest and largest) `ATTACHMENT_CANT.beRolledUp` for an attachment field; a formula that names one is refused with `attachmentInFormula(<field name>)` at the name. `recordNameField` already passes over it (it is not a plain field), and `fieldFormulaType` already gives it no kind.
- `web/src/tables/values.ts`: `displayText` of a list is `filesCountText`; `toWire` of a list is its ids in order; `sameValue` of two lists compares ids in order, and an empty list equals null. `useRecordMutations` takes what a request carries, `Record<string, WireValue>`.
- Search needs no rule: lists are searched by record name only, and an attachment field cannot name records.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/files.test.ts
import { expect, test } from 'vitest';
import {
  ATTACHMENT_CANT, FILE_ACCEPT, FILE_EMPTY, FILE_KINDS, FILE_KIND_REFUSED, FILE_LIMITS, FILE_MARKS, FILE_TOO_LARGE, FILE_UNAVAILABLE,
  FILES_NOT_A_LIST, NO_FILE_SENT, STORAGE_FULL, STORE_UNAVAILABLE, TOO_MANY_FILES, UPLOADS_BUSY, attachedFilesText, attachmentInFormula,
  cleanFileName, fileExtension, fileKind, fileKindOf, filesCountText, formatBytes, mayBeAttached,
} from '../src/files.js';

test('the limits are stated once', () => {
  expect(FILE_LIMITS).toEqual({
    maxFileBytes: 26_214_400, maxFilesPerField: 20, maxNameLength: 200, thumbMaxEdge: 400, thumbMaxBytes: 102_400,
    shrinkMaxEdge: 2400, shrinkOverBytes: 2_097_152, shrinkQuality: 0.85, pendingHours: 24, uploadsPerPerson: 3, uploadsPerPage: 2 });
});

test('every message a person sees about files is worded here', () => {
  expect([FILE_TOO_LARGE, FILE_KIND_REFUSED, FILE_EMPTY, NO_FILE_SENT, STORAGE_FULL, UPLOADS_BUSY, STORE_UNAVAILABLE, FILE_UNAVAILABLE,
    TOO_MANY_FILES, FILES_NOT_A_LIST]).toEqual([
    'That file is larger than 25 MB', "That kind of file can't be attached", 'That file is empty', 'Choose a file to attach',
    "This account's file storage is full", 'Too many uploads at once. Try again in a moment.',
    "Files can't be stored right now. Try again later.", 'That file is no longer available. Add it again.',
    'A field can hold up to 20 files', 'Give the files as a list']);
  expect(ATTACHMENT_CANT).toEqual({
    nameRecords: "An attachment field can't name records",
    beLookedUp: "An attachment field can't be shown by a lookup",
    beRolledUp: "An attachment field can't be totalled by a rollup",
    beHiddenOnForm: "An attachment field can't be hidden, kept or given a default" });
  expect(attachmentInFormula('Photos')).toBe('"Photos" holds files, so a formula can\'t use it');
});

test('the kinds that can be attached, how each is served and marked, and what the file picker offers', () => {
  expect(FILE_KINDS.map((k) => [k.id, k.contentType, k.extensions.join('|'), k.mark, k.inline])).toEqual([
    ['jpeg', 'image/jpeg', 'jpg|jpeg', 'photo', true],
    ['png', 'image/png', 'png', 'photo', true],
    ['webp', 'image/webp', 'webp', 'photo', true],
    ['gif', 'image/gif', 'gif', 'photo', true],
    ['heic', 'image/heic', 'heic', 'photo', true],
    ['heif', 'image/heif', 'heif', 'photo', true],
    ['pdf', 'application/pdf', 'pdf', 'pdf', true],
    ['text', 'text/plain; charset=utf-8', 'txt', 'text', false],
    ['csv', 'text/csv; charset=utf-8', 'csv', 'sheet', false],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx', 'document', false],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', 'sheet', false],
  ]);
  expect(FILE_MARKS).toEqual({ photo: 'Photo', pdf: 'PDF', text: 'Text', sheet: 'Sheet', document: 'Document' });
  expect(fileKind('pdf').contentType).toBe('application/pdf');
  expect([fileKindOf('text/csv; charset=utf-8')?.id, fileKindOf('image/svg+xml'), fileKindOf('text/html')]).toEqual(['csv', null, null]);
  expect(FILE_ACCEPT).toBe('image/jpeg,.jpg,.jpeg,image/png,.png,image/webp,.webp,image/gif,.gif,image/heic,.heic,image/heif,.heif,'
    + 'application/pdf,.pdf,text/plain,.txt,text/csv,.csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,'
    + 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xlsx');
  expect(['Ticket.JPG', 'notes.txt', 'page.html', 'drawing.svg', 'run.exe', 'noextension', '.txt'].map(mayBeAttached))
    .toEqual([true, true, false, false, false, false, false]);
  expect(['a.tar.GZ', 'a.', '.hidden', 'plain'].map(fileExtension)).toEqual(['gz', '', '', '']);
});

test('a file name is cleaned for display: no folders, no control or direction-override characters, at most 200 characters', () => {
  expect(cleanFileName('../../etc/passwd')).toBe('passwd');
  expect(cleanFileName('C:\\Users\\ben\\Scale ticket.jpg')).toBe('Scale ticket.jpg');
  expect(cleanFileName('photo\u202Egpj.exe')).toBe('photogpj.exe');
  expect(cleanFileName('a\u0000b\tc\r\n.txt')).toBe('abc.txt');
  expect(cleanFileName('  ..hidden.txt  ')).toBe('hidden.txt');
  expect(['', '   ', '..', '/', 7, null, undefined].map(cleanFileName)).toEqual(['file', 'file', 'file', 'file', 'file', 'file', 'file']);
  const long = cleanFileName(`${'a'.repeat(300)}.jpg`);
  expect([long.length, long.endsWith('.jpg'), long.startsWith('aaa')]).toEqual([200, true, true]);
  expect(cleanFileName('b'.repeat(300))).toBe('b'.repeat(200));
  expect(Array.from(cleanFileName(`${'😀'.repeat(250)}.png`))).toHaveLength(200);
  expect(cleanFileName('Ticket №7 "north".jpg')).toBe('Ticket №7 "north".jpg');
});

test('sizes read in plain units', () => {
  expect([0, 1, 1023, 1024, 1536, 812 * 1024, 1_048_575, 1_048_576, 2_516_582, 26_214_400, 5 * 1024 ** 3].map(formatBytes))
    .toEqual(['0 bytes', '1 byte', '1023 bytes', '1 KB', '2 KB', '812 KB', '1 MB', '1 MB', '2.4 MB', '25 MB', '5 GB']);
});

test('counts of files read as a person would say them', () => {
  expect([0, 1, 3].map(filesCountText)).toEqual(['', '1 file', '3 files']);
  expect([1, 14].map(attachedFilesText)).toEqual(['1 attached file', '14 attached files']);
});
```

```ts
// shared/test/forms.test.ts (added; field, entry, ids and loads are the helpers this file already has)
test('an attachment field is a form input that can be shown and required, never hidden, kept or given a default', () => {
  const photos = field('lo', 'photos', 'Photos', 'attachment', null, 10);
  const table: TableDef = { ...loads, fields: [...loads.fields, photos] };
  expect(isFormInputField(photos)).toBe(true);
  expect(defaultForm(table).fields.at(-1)).toEqual(entry('photos'));
  const base = [entry('unit'), entry('truck')];
  expect(formDesignProblems([...base, entry('photos', { required: true })], table)).toEqual({});
  expect(ids(formInputs([...base, entry('photos', { required: true })], table))).toEqual(['unit', 'truck', 'photos']);
  for (const extra of [{ hidden: true }, { keep: true }, { default: 'x' }, { hidden: true, default: 'x' }]) {
    expect(formDesignProblems([...base, entry('photos', extra)], table)).toEqual({ photos: "An attachment field can't be hidden, kept or given a default" });
  }
});
```

```ts
// shared/test/check.test.ts (added; recordNameField joins the names imported from '../src/formula/index.js')
test('an attachment field cannot be used in a formula, shown by a lookup or totalled by a rollup, and each refusal says so', () => {
  const photos: FieldDef = { id: 'photos', tableId: 'wo', name: 'Photos', type: 'attachment', required: false, position: 20, options: null, config: null };
  const w = withFields(orders, photos);
  expect(problem('[Photos] & ""', scopeOf(w))).toBe('"Photos" holds files, so a formula can\'t use it (at character 1)');
  expect(fieldFormulaType(photos, scopeOf(w))).toBeNull();
  expect(lookupTargetProblem(photos, w.fields)).toBe("An attachment field can't be shown by a lookup");
  for (const fn of ['sum', 'avg', 'min', 'max'] as const) expect(rollupTargetProblem(fn, photos, w.fields)).toBe("An attachment field can't be totalled by a rollup");
  expect(recordNameField([photos, ...orders.fields.map((f) => ({ ...f, position: f.position + 1 }))], 'photos')?.id).toBe('hours');
});
```

```ts
// web/src/tables/values.test.ts (added; filesOf, isFilesValue, isLinkValue, offersRequired, sameValue and toWire join the names imported from './values')
test('a list of files is a value of its own: shown as a count, sent as ids, compared by ids in order', () => {
  const photos = field('f_photos', 't5', 'Photos', 'attachment', null, 9);
  const a = { id: 'file1', name: 'a.jpg', size: 10, contentType: 'image/jpeg', hasThumb: true };
  const b = { ...a, id: 'file2', name: 'b.pdf' };
  expect([isLinkValue([a]), isFilesValue([a]), isFilesValue({ id: '1', label: 'x' }), isFilesValue(null)]).toEqual([false, true, false, false]);
  expect([displayText([], photos), displayText([a], photos), displayText([a, b], photos)]).toEqual(['', '1 file', '2 files']);
  expect([toWire([a, b]), toWire([])]).toEqual([['file1', 'file2'], []]);
  expect([sameValue([a, b], [{ ...a }, { ...b }]), sameValue([a, b], [b, a]), sameValue([a], [a, b]), sameValue([], null), sameValue(null, [a]), sameValue([a], 'file1')])
    .toEqual([true, false, false, true, false, false]);
  expect([filesOf([a]), filesOf(null), filesOf(undefined), filesOf('x')]).toEqual([[a], [], [], []]);
  expect([isCalculated(photos), isSimpleValue(photos, orders), offersRequired('attachment')]).toEqual([false, false, true]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- files forms check && npm test -w web -- values`
Expected: FAIL, cannot find module `../src/files.js`; `'attachment'` is not a `FieldType`.

- [ ] **Step 3: Write the types, `files.ts`, the two form rules, the three formula refusals and the web value helpers**

Relative imports in `shared/src` end in `.js`. Widening `CellValue` stops the type check in exactly two places in `web`, `toWire` and the designer's `storedDefault`; both are in this task's files, and `useRecordMutations` takes `WireValue` so the ids can be sent.

- [ ] **Step 4: Run every suite and the type checks**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS, the browser tests included: `values.ts` is under every page. The server still refuses the type (`Choose a field type`) until Task 3.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: attachment rules shared by the web app and the server"
```

---

### Task 2: The file store and its disk driver

**Files:**
- Create: `server/src/files/store.ts`, `server/test/files.ts`, `server/test/file-store.test.ts`
- Modify: `server/src/tenant/names.ts` (`fileKey`, `thumbKey`), `server/src/config.ts` (`filesDir`, `accountFileQuotaBytes`), `server/src/app.ts` (`AppDeps.files`), `server/src/main.ts` (opens the store or stops), `server/test/harness.ts`, `.env.example`, `.gitignore` (`data/`), `scripts/with-default-env.mjs` (`FILES_DIR` defaults to `data/files` under the repository root)
- Modify (expectations change): `server/test/dev-route.test.ts` (in `dev mode is on only when SHORTLINE_DEV is exactly 1` the `base` gains `FILES_DIR: '/srv/shortline/files'`; in `PUBLIC_URL is required unless SHORTLINE_DEV=1` the fourth check passes `{ ...base, PUBLIC_URL: 'https://shortline.example.com', FILES_DIR: '/srv/shortline/files' }`; both because a server outside dev mode now needs `FILES_DIR`)
- Test: `server/test/file-store.test.ts`, `server/test/dev-route.test.ts`, `server/test/health.test.ts`

**Interfaces:**
- Consumes: `schemaName` (`server/src/tenant/names.ts`), `isUuid` (`server/src/lib/common.ts`).
- Produces:

```ts
// tenant/names.ts
export function fileKey(accountId: string, fileId: string): string;    // '<schemaName(accountId)>/<file id, lower case>'; throws 'not a uuid'
export function thumbKey(accountId: string, fileId: string): string;   // fileKey + '.thumb'
export function isFileKey(key: unknown): key is string;                // true for a key those two could have made, and for nothing else
// files/store.ts
export interface StoredFile { size: number; sha256: string }           // sha256 as 64 lower-case hex characters
export class FileTooLarge extends Error {}
export class FileMissing extends Error {}
export interface FileStore {
  /** Stores the bytes under the key, replacing what was there. More than `maxBytes` is FileTooLarge. Whatever goes wrong, nothing new is left under the key. */
  put(key: string, bytes: Readable, maxBytes: number): Promise<StoredFile>;
  get(key: string): Promise<Readable>;            // FileMissing when nothing is stored under the key
  delete(key: string): Promise<void>;             // resolves when nothing was there
  exists(key: string): Promise<boolean>;
}
export class DiskFileStore implements FileStore {
  static open(dir: string): Promise<DiskFileStore>;   // makes the directory, proves it can be written, clears unfinished writes
}
// config.ts
export interface Config { /* … */ filesDir: string; accountFileQuotaBytes: number }
// app.ts
export interface AppDeps { pool: Pool; mailer: Mailer; config: Config; files: FileStore }
// test/harness.ts
export interface Harness { /* … */ files: FileStore; filesDir: string }
export interface HarnessOptions { devMode?: boolean; statementTimeoutMs?: number; accountFileQuotaBytes?: number; files?: (store: FileStore) => FileStore }
```

- The interface has no paths in it: a caller holds a key and gets a stream. An S3-compatible driver can implement the same four methods later without a caller changing.
- `DiskFileStore`: a key must pass `isFileKey` (`acct_<32 hex>/<lower-case uuid>` with an optional `.thumb`); any other key is refused with `Error('not a file key')` before the disk is touched. `isFileKey` checks the id with `isUuid`: `server/test/common.test.ts` allows the uuid pattern to be written in `server/src/lib` only. `put` writes to a new name under `<dir>/tmp`, counts and hashes the bytes as they pass, stops reading and removes the temporary file the moment the count passes `maxBytes` or the source fails, flushes the file to disk, then renames it to `<dir>/<key>`; so a file under a key is always whole. `open` creates `<dir>` and `<dir>/tmp`, writes and removes a probe file, and removes whatever an earlier run left in `<dir>/tmp`; when any of that fails it rejects with `Error("FILES_DIR <dir> can't be used: <the system's message>")`.
- `loadConfig`: `FILES_DIR` is the directory, made absolute against the working directory; with `SHORTLINE_DEV=1` it defaults to `./data/files`, and otherwise it is required (`FILES_DIR is required unless SHORTLINE_DEV=1`, checked after `PUBLIC_URL`). `ACCOUNT_FILE_QUOTA_BYTES` is a whole number of bytes, 1 or more, 5 GB (5,368,709,120) when not set; anything else is `ACCOUNT_FILE_QUOTA_BYTES must be a whole number of bytes, 1 or more`.
- `main.ts` opens the store after the encoding check and before the migrations; when `DiskFileStore.open` rejects it prints the message with `console.error` and exits with status 1, as it does for the encoding. It passes the store to `buildApp`.
- `makeHarness` makes a directory with `mkdtemp(join(tmpdir(), 'shortline-files-'))`, opens a `DiskFileStore` on it, wraps it with `opts.files` when given, passes `FILES_DIR` (and `ACCOUNT_FILE_QUOTA_BYTES` when `opts.accountFileQuotaBytes` is given) to `loadConfig`, and removes the directory in `close()` and in its own failure path.
- `.env.example` gains, with a comment line each: `FILES_DIR=./data/files` (where attached files are kept; required on a real server; back it up together with the database) and `ACCOUNT_FILE_QUOTA_BYTES=5368709120` (the most bytes of files one account may hold).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/files.ts
// For the file tests: sample bytes, a stream that never ends, and what a harness's files directory holds.
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Readable } from 'node:stream';
import type { Harness } from './harness.js';

/** `size` bytes that start with `head`; the rest are spaces unless `fill` says otherwise. */
export function bytesOf(head: readonly number[] | string, size: number, fill = 0x20): Uint8Array {
  const out = new Uint8Array(size).fill(fill);
  out.set(typeof head === 'string' ? Buffer.from(head, 'latin1') : head);
  return out;
}
export const jpeg = (size = 2048): Uint8Array => bytesOf([0xff, 0xd8, 0xff, 0xe0], size);
export const pdf = (size = 2048): Uint8Array => bytesOf('%PDF-1.7\n', size);

/** A stream that gives `piece` bytes every time it is read and never ends by itself. `pulled()` is how much was taken from it. */
export function endless(piece = 65_536): { stream: Readable; pulled(): number } {
  let pulled = 0;
  const stream = new Readable({
    read() {
      pulled += piece;
      this.push(Buffer.alloc(piece, 0x41));
    },
  });
  return { stream, pulled: () => pulled };
}

/** Every file under a directory, as paths from it, sorted. */
export async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();
}

/** Every file in the harness's files directory, unfinished writes included. */
export const blobNames = (h: Harness): Promise<string[]> => filesIn(h.filesDir);
```

```ts
// server/test/file-store.test.ts
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { DiskFileStore, FileMissing, FileTooLarge } from '../src/files/store.js';
import { fileKey, isFileKey, thumbKey } from '../src/tenant/names.js';
import { endless, filesIn, jpeg } from './files.js';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const FILE = '22222222-2222-4222-8222-222222222222';
const KEY = fileKey(ACCOUNT, FILE);
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function open() {
  const dir = await mkdtemp(join(tmpdir(), 'shortline-store-'));
  dirs.push(dir);
  return { dir, store: await DiskFileStore.open(dir) };
}
const from = (bytes: Uint8Array) => Readable.from([Buffer.from(bytes)], { objectMode: false });

test('a key is the account schema and the file id, and nothing else can be made into one', () => {
  expect(KEY).toBe('acct_11111111111141118111111111111111/22222222-2222-4222-8222-222222222222');
  expect(thumbKey(ACCOUNT, FILE)).toBe(`${KEY}.thumb`);
  expect(fileKey(ACCOUNT, FILE.toUpperCase())).toBe(KEY);
  for (const bad of ['../../etc/passwd', 'ticket.jpg', '', `${FILE}/..`]) {
    expect(() => fileKey(ACCOUNT, bad), bad).toThrowError('not a uuid');
    expect(() => fileKey(bad, FILE), bad).toThrowError('not a uuid');
  }
});

test('bytes are stored under their key with their size and sha256, read back, replaced and deleted', async () => {
  const { dir, store } = await open();
  const bytes = jpeg(5000);
  expect(await store.exists(KEY)).toBe(false);
  expect(await store.put(KEY, from(bytes), 10_000)).toEqual({ size: 5000, sha256: createHash('sha256').update(bytes).digest('hex') });
  expect(await store.exists(KEY)).toBe(true);
  expect(Buffer.compare(await buffer(await store.get(KEY)), Buffer.from(bytes))).toBe(0);
  expect((await store.put(KEY, from(jpeg(7)), 10_000)).size).toBe(7);
  expect((await buffer(await store.get(KEY))).length).toBe(7);
  expect(await filesIn(dir)).toEqual([KEY]);
  await store.delete(KEY);
  await store.delete(KEY);
  expect(await store.exists(KEY)).toBe(false);
  await expect(store.get(KEY)).rejects.toBeInstanceOf(FileMissing);
  expect(await filesIn(dir)).toEqual([]);
});

test('the cap cuts a stream off while it is read: a stream with no end is refused after about the cap, and nothing is left', async () => {
  const { dir, store } = await open();
  const source = endless();
  await expect(store.put(KEY, source.stream, 1_000_000)).rejects.toBeInstanceOf(FileTooLarge);
  expect(source.pulled()).toBeLessThanOrEqual(2_000_000);
  expect(source.stream.destroyed).toBe(true);
  expect(await filesIn(dir)).toEqual([]);
  expect((await store.put(KEY, from(new Uint8Array(1_000_000)), 1_000_000)).size).toBe(1_000_000);
  await expect(store.put(KEY, from(new Uint8Array(1_000_001)), 1_000_000)).rejects.toBeInstanceOf(FileTooLarge);
  expect((await buffer(await store.get(KEY))).length).toBe(1_000_000);
});

test('a write is not there until it is whole: the key holds nothing while the bytes arrive, and nothing when they stop coming', async () => {
  const { dir, store } = await open();
  const gate = { release: () => {} };
  const held = new Promise<void>((resolve) => { gate.release = resolve; });
  async function* pieces(fail: boolean) {
    yield Buffer.alloc(4096, 1);
    await held;
    if (fail) throw new Error('the connection dropped');
    yield Buffer.alloc(4096, 2);
  }
  const whole = store.put(KEY, Readable.from(pieces(false), { objectMode: false }), 100_000);
  const broken = store.put(thumbKey(ACCOUNT, FILE), Readable.from(pieces(true), { objectMode: false }), 100_000);
  broken.catch(() => undefined);
  // Both writes have put their first bytes somewhere; neither key has anything yet.
  await vi.waitFor(async () => expect(await filesIn(dir)).toHaveLength(2));
  expect((await filesIn(dir)).every((name) => name.startsWith('tmp'))).toBe(true);
  expect([await store.exists(KEY), await store.exists(thumbKey(ACCOUNT, FILE))]).toEqual([false, false]);
  await expect(store.get(KEY)).rejects.toBeInstanceOf(FileMissing);
  gate.release();
  expect((await whole).size).toBe(8192);
  await expect(broken).rejects.toThrowError('the connection dropped');
  expect(await filesIn(dir)).toEqual([KEY]);
});

test('a key the server did not make is refused before the disk is touched', async () => {
  const { dir, store } = await open();
  for (const bad of ['../outside', '/etc/passwd', `acct_${'1'.repeat(32)}/../${FILE}`, `${KEY}/more`, `${KEY}.png`, 'acct_x/y', KEY.toUpperCase()]) {
    expect(isFileKey(bad), bad).toBe(false);
    await expect(store.put(bad, from(jpeg()), 10_000), bad).rejects.toThrowError('not a file key');
    await expect(store.get(bad), bad).rejects.toThrowError('not a file key');
    await expect(store.exists(bad), bad).rejects.toThrowError('not a file key');
    await expect(store.delete(bad), bad).rejects.toThrowError('not a file key');
  }
  expect(await filesIn(dir)).toEqual([]);
  expect([isFileKey(KEY), isFileKey(thumbKey(ACCOUNT, FILE)), isFileKey(7)]).toEqual([true, true, false]);
});

test('opening the store makes its directory, clears unfinished writes, and says plainly when the directory cannot be used', async () => {
  const { dir } = await open();
  const nested = join(dir, 'a', 'b');
  await DiskFileStore.open(nested);
  await writeFile(join(nested, 'tmp', 'left-by-a-crash'), 'half a file');
  await DiskFileStore.open(nested);
  expect(await filesIn(nested)).toEqual([]);
  await writeFile(join(dir, 'a-file'), 'x');
  const under = join(dir, 'a-file', 'files');
  await expect(DiskFileStore.open(under)).rejects.toThrowError(`FILES_DIR ${under} can't be used: `);
});
```

```ts
// server/test/dev-route.test.ts (added; import { resolve } from 'node:path')
test('FILES_DIR is required unless SHORTLINE_DEV=1, and the account quota is a whole number of bytes', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PUBLIC_URL: 'https://example.com' };
  expect(() => loadConfig(base)).toThrowError('FILES_DIR is required unless SHORTLINE_DEV=1');
  expect(() => loadConfig({ ...base, FILES_DIR: '' })).toThrowError('FILES_DIR is required unless SHORTLINE_DEV=1');
  expect(loadConfig({ ...base, FILES_DIR: '/srv/shortline/files' }).filesDir).toBe('/srv/shortline/files');
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1' }).filesDir).toBe(resolve('data/files'));
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1', FILES_DIR: 'kept/here' }).filesDir).toBe(resolve('kept/here'));
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1' }).accountFileQuotaBytes).toBe(5_368_709_120);
  expect(loadConfig({ ...base, SHORTLINE_DEV: '1', ACCOUNT_FILE_QUOTA_BYTES: '1048576' }).accountFileQuotaBytes).toBe(1_048_576);
  for (const bad of ['0', '-1', '1.5', 'lots', '5GB', ' 10']) {
    expect(() => loadConfig({ ...base, SHORTLINE_DEV: '1', ACCOUNT_FILE_QUOTA_BYTES: bad }), bad)
      .toThrowError('ACCOUNT_FILE_QUOTA_BYTES must be a whole number of bytes, 1 or more');
  }
});
```

```ts
// server/test/health.test.ts (added; makeHarness joins the import from './harness.js' as openHarness; import { stat } from 'node:fs/promises',
// { Readable } from 'node:stream', { fileKey } from '../src/tenant/names.js' and { blobNames, jpeg } from './files.js')
test('each harness has a files directory of its own, which goes when the harness closes', async () => {
  const a = await openHarness();
  const b = await openHarness();
  try {
    expect(a.filesDir).not.toBe(b.filesDir);
    const key = fileKey('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
    await a.files.put(key, Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
    expect(await blobNames(a)).toEqual([key]);
    expect(await blobNames(b)).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
  await expect(stat(a.filesDir)).rejects.toMatchObject({ code: 'ENOENT' });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- file-store dev-route health`
Expected: FAIL, cannot find module `../src/files/store.js`; `fileKey` is not exported; `loadConfig` knows no `FILES_DIR`.

- [ ] **Step 3: Write the key builders, the store, the configuration, the start-up check and the harness's directory; change the two listed expectations**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS. No route uses the store yet.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a file store behind an interface, kept on disk, that never leaves half a file"
```

---
### Task 3: Migration 009 and attachment fields in the schema service

**Files:**
- Create: `server/migrations/009_files.sql`, `server/src/files/meta.ts` (`fileCounts`), `server/test/attachment-fields.test.ts`
- Modify: `server/src/schema/fieldTypes.ts` (`FIELD_TYPES`, `hasColumn`), `server/src/schema/fieldConfig.ts` (`checkFieldConfig`), `server/src/schema/service.ts` (`changeTable`, `deleteField`), `server/src/schema/routes.ts` (the count route), `shared/src/types.ts` (`FileCounts`), `server/test/files.ts` (`storedFile`, `fileIds`, `queuedIds`)
- Modify (expectations change): `server/test/migrate.test.ts` (the first test also lists `file_removals` and `files`, as written below; in `002 adds field settings and allows the three new field types` the last line inserts `'video'` in place of `'attachment'`, which the type check now allows), `server/test/link-fields.test.ts` (in `settings on a plain field and missing settings are refused` the last line uses `type: 'video' as never` in place of `'attachment' as never`)
- Test: `server/test/attachment-fields.test.ts`, `server/test/migrate.test.ts`

**Interfaces:**
- Consumes: `ATTACHMENT_CANT`, `attachmentInFormula`, `lookupTargetProblem`, `rollupTargetProblem` (Task 1); `addField`, `updateField`, `deleteField`, `deleteTable`, `setLabelField`, `designTransaction`; `deleteApp`; `Harness.files` (Task 2); `fileKey`, `thumbKey`.
- Produces:

```sql
-- 009_files.sql
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup','formula','attachment'));
create table core.files (
  id uuid primary key,
  account_id uuid not null references core.accounts on delete cascade,
  table_id uuid not null references core.tables on delete cascade,
  field_id uuid not null references core.fields on delete cascade,
  record_id bigint,                            -- null while pending
  name text not null,                          -- cleaned, as shown
  content_type text not null,                  -- as the server found it
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null,
  has_thumb boolean not null default false,
  uploaded_by uuid references core.users on delete set null,
  created_at timestamptz not null default now(),
  attached_at timestamptz,
  check ((record_id is null) = (attached_at is null)));
create index on core.files (table_id, record_id);                    -- a page of records' files
create index on core.files (field_id);                               -- a field's files
create index on core.files (account_id) include (size_bytes);        -- an account's total size
create index on core.files (created_at) where record_id is null;     -- pending files by age
create table core.file_removals (
  file_id uuid primary key,
  account_id uuid not null,                    -- no foreign key: the blob must still be found after its account is gone
  not_before timestamptz not null default now());
create index on core.file_removals (not_before);
-- Every row that leaves core.files, by whatever statement, puts its blob on the removal queue in the same transaction.
create function core.queue_file_removal() returns trigger language plpgsql as $$
begin
  insert into core.file_removals (file_id, account_id) values (old.id, old.account_id)
    on conflict (file_id) do update set not_before = now();
  return null;
end $$;
create trigger files_queue_removal after delete on core.files
  for each row execute function core.queue_file_removal();
```

```ts
// schema/fieldTypes.ts
export const FIELD_TYPES: readonly FieldType[];           // now ends with 'attachment'
export const hasColumn: (type: FieldType) => boolean;     // a plain field or a link; a calculated field and an attachment field have no column
// files/meta.ts
export async function fileCounts(q: Queryable, accountId: string, tableId: string): Promise<FileCounts>;
//   attached files only (record_id is not null), one statement, bound by account and table
// test/files.ts
export interface StoredOptions {
  accountId: string; tableId: string; fieldId: string; uploadedBy: string | null;
  recordId?: string;                // attached to this record; pending when left out
  name?: string; bytes?: Uint8Array; contentType?: string; thumb?: Uint8Array;
  ageHours?: number;                // how long ago it was uploaded
}
export async function storedFile(h: Harness, o: StoredOptions): Promise<string>;   // the new file's id
export function fileIds(h: Harness): Promise<string[]>;       // ids in core.files, sorted
export function queuedIds(h: Harness): Promise<string[]>;     // file ids in core.file_removals, sorted
```

| Route | Answer |
| --- | --- |
| `GET /api/tables/:tableId/files/count` | 200 `FileCounts`; needs `design` on the table, as the deletes it serves do |

- `addField` takes `type: 'attachment'` with `required` and nothing else: it runs no DDL, as for a lookup. `config` on it is the field message `config`: `Only link, lookup, rollup and formula fields have settings`; `options` is refused as for any field that is not a choice. `required: true` is still refused while a form lacks the field (`formsLacking`, unchanged).
- `updateField` renames it and changes `required`, unchanged. `deleteField` drops a column only when `hasColumn` holds; deleting the `core.fields` row removes the field's `core.files` rows through the foreign key, and the trigger queues each blob. `deleteTable` and `deleteApp` need no change for the same reason. No delete is refused because of files.
- Choosing an attachment field as the record name (`PATCH /api/tables/:tableId` with `labelFieldId`) is the field message `labelFieldId`: `ATTACHMENT_CANT.nameRecords`. A lookup or rollup that names one, and a formula that uses one, are refused by the shared rules of Task 1 through the existing checks, under `targetFieldId` and `expression`.
- The count route resolves its table with `resolveTableContext`, requires `design` on the table through `requireDesign(ctx, table.id)` as `deleteTable` does (refused: `forbidden`, `You don't have access to this app`, as any design route answers), and answers `fileCounts` under `storeError`. It is what the delete questions of Task 13 read.
- Errors: the new statements are one select and the cascade inside `designTransaction`, whose mapper already answers a deadlock or a cut-off statement as `busy`.
- Until Task 7 the record store neither reads nor writes an attachment field: a read leaves it out, and a value sent for it is refused. The web app cannot make one until Task 13.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/files.ts (added; import { randomUUID } from 'node:crypto' and { fileKey, thumbKey } from '../src/tenant/names.js')
export interface StoredOptions {
  accountId: string; tableId: string; fieldId: string; uploadedBy: string | null;
  recordId?: string;
  name?: string; bytes?: Uint8Array; contentType?: string; thumb?: Uint8Array;
  ageHours?: number;
}

const streamOf = (bytes: Uint8Array) => Readable.from([Buffer.from(bytes)], { objectMode: false });

/**
 * Puts a file's bytes in the harness's store and its row in core.files, as an upload (and, with `recordId`, a save that
 * attached it) would leave them. Returns its id.
 */
export async function storedFile(h: Harness, o: StoredOptions): Promise<string> {
  const id = randomUUID();
  const bytes = o.bytes ?? jpeg();
  const stored = await h.files.put(fileKey(o.accountId, id), streamOf(bytes), bytes.length);
  if (o.thumb) await h.files.put(thumbKey(o.accountId, id), streamOf(o.thumb), o.thumb.length);
  await h.pool.query(
    `insert into core.files (id, account_id, table_id, field_id, record_id, name, content_type, size_bytes, sha256, has_thumb,
                             uploaded_by, created_at, attached_at)
     values ($1, $2, $3, $4, $5::bigint, $6, $7, $8, $9, $10, $11, now() - make_interval(hours => $12::int),
             case when $5::bigint is null then null else now() end)`,
    [id, o.accountId, o.tableId, o.fieldId, o.recordId ?? null, o.name ?? 'ticket.jpg', o.contentType ?? 'image/jpeg',
      stored.size, stored.sha256, o.thumb !== undefined, o.uploadedBy, o.ageHours ?? 0],
  );
  return id;
}

export const fileIds = async (h: Harness): Promise<string[]> =>
  (await h.pool.query<{ id: string }>('select id from core.files order by id')).rows.map((r) => r.id);
export const queuedIds = async (h: Harness): Promise<string[]> =>
  (await h.pool.query<{ file_id: string }>('select file_id from core.file_removals order by file_id')).rows.map((r) => r.file_id);
```

```ts
// server/test/attachment-fields.test.ts
import { deleteApp } from '../src/apps/service.js';
import { fileCounts } from '../src/files/meta.js';
import { addField, createTable, deleteField, deleteTable, getTable, setLabelField, updateField } from '../src/schema/service.js';
import { schemaName, tableName } from '../src/tenant/names.js';
import { fileIds, queuedIds, storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const attachment = async (s: Hauling, tableId: string, name: string) =>
  (await addField(s.h.pool, s.ctx, tableId, { name, type: 'attachment' })).id;
const file = (s: Hauling, tableId: string, fieldId: string, recordId?: string) =>
  storedFile(s.h, { accountId: s.ctx.accountId, tableId, fieldId, uploadedBy: s.ctx.userId, ...(recordId ? { recordId } : {}) });
async function columnsOf(s: Hauling, tableId: string): Promise<string[]> {
  const { rows } = await s.h.pool.query<{ column_name: string }>(
    'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by ordinal_position',
    [schemaName(s.ctx.accountId), tableName(tableId)]);
  return rows.map((r) => r.column_name);
}

test('an attachment field is added with no column and no settings, may be required, and is renamed like any field', async () => {
  const s = await buildHauling(makeHarness);
  const before = await columnsOf(s, s.loads.id);
  const made = await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment', required: true });
  expect(made).toMatchObject({ name: 'Scale ticket', type: 'attachment', required: true, options: null, config: null });
  expect(await columnsOf(s, s.loads.id)).toEqual(before);
  expect((await getTable(s.h.pool, s.loads.id))!.fields.at(-1)).toEqual(made);
  expect(await updateField(s.h.pool, s.ctx, made.id, { name: 'Ticket photo', required: false }))
    .toMatchObject({ id: made.id, name: 'Ticket photo', type: 'attachment', required: false });
  await refused(addField(s.h.pool, s.ctx, s.loads.id, { name: 'A', type: 'attachment', config: { targetTableId: s.units.id } }),
    { config: 'Only link, lookup, rollup and formula fields have settings' });
  await refused(addField(s.h.pool, s.ctx, s.loads.id, { name: 'B', type: 'attachment', options: ['x'] }), { options: 'Only choice fields have choices' });
});

test('an attachment field cannot name records, be looked up, be rolled up or be used in a formula', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  await refused(setLabelField(s.h.pool, s.ctx, s.loads.id, ticket), { labelFieldId: "An attachment field can't name records" });
  const deliveries = await createTable(s.h.pool, s.ctx, 'Deliveries');
  const load = (await addField(s.h.pool, s.ctx, deliveries.id, { name: 'Load', type: 'link', config: { targetTableId: s.loads.id } })).id;
  await refused(addField(s.h.pool, s.ctx, deliveries.id, { name: 'Ticket', type: 'lookup', config: { linkFieldId: load, targetFieldId: ticket } }),
    { targetFieldId: "An attachment field can't be shown by a lookup" });
  const rollup = (fn: string, targetFieldId: string | null) => addField(s.h.pool, s.ctx, s.units.id,
    { name: `Tickets ${fn}`, type: 'rollup', config: { childTableId: s.loads.id, linkFieldId: s.f.unit, fn, targetFieldId } });
  await refused(rollup('max', ticket), { targetFieldId: "An attachment field can't be totalled by a rollup" });
  await refused(rollup('sum', ticket), { targetFieldId: "An attachment field can't be totalled by a rollup" });
  await refused(addField(s.h.pool, s.ctx, s.loads.id, { name: 'Has ticket', type: 'formula', config: { expression: '[Scale ticket] & ""' } }),
    { expression: '"Scale ticket" holds files, so a formula can\'t use it (at character 1)' });
  // Counting a unit's loads uses no field of theirs, so the table's attachment field does not stand in its way.
  expect((await rollup('count', null)).type).toBe('rollup');
  expect((await getTable(s.h.pool, s.loads.id))!.labelFieldId).toBeNull();
});

test('a table\'s attached files are counted by field, for the people of its own account only', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  const photos = await attachment(s, s.loads.id, 'Photos');
  const unitPhotos = await attachment(s, s.units.id, 'Photos');
  await file(s, s.loads.id, ticket, '1');
  await file(s, s.loads.id, ticket, '2');
  await file(s, s.loads.id, photos, '1');
  await file(s, s.loads.id, photos);                  // pending: not counted
  await file(s, s.units.id, unitPhotos, '1');         // another table
  expect(await fileCounts(s.h.pool, s.ctx.accountId, s.loads.id)).toEqual({ total: 3, byField: { [ticket]: 2, [photos]: 1 } });
  const get = (cookie: string, tableId: string) => s.h.app.inject({ method: 'GET', url: `/api/tables/${tableId}/files/count`, headers: { cookie } });
  expect((await get(s.cookie, s.loads.id)).json()).toEqual({ total: 3, byField: { [ticket]: 2, [photos]: 1 } });
  expect((await get(s.cookie, s.trucks.id)).json()).toEqual({ total: 0, byField: {} });
  const stranger = (await s.h.signUpVerified()).cookie;
  const theirs = await get(stranger, s.loads.id);
  const missing = await get(s.cookie, '00000000-0000-4000-8000-000000000000');
  expect([theirs.statusCode, theirs.json()]).toEqual([404, { error: { code: 'not_found', message: 'Not found' } }]);
  expect([missing.statusCode, missing.json()]).toEqual([theirs.statusCode, theirs.json()]);
});

test('deleting an attachment field removes its files and queues their blobs, and leaves every other field\'s', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  const photos = await attachment(s, s.loads.id, 'Photos');
  const gone = [await file(s, s.loads.id, ticket, '1'), await file(s, s.loads.id, ticket)].sort();
  const kept = await file(s, s.loads.id, photos, '1');
  await deleteField(s.h.pool, s.ctx, ticket);
  expect(await fileIds(s.h)).toEqual([kept]);
  expect(await queuedIds(s.h)).toEqual(gone);
  expect((await getTable(s.h.pool, s.loads.id))!.fields.map((f) => f.name)).not.toContain('Scale ticket');
});

test('deleting a table, and deleting an app, queue the blobs of every file they held', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = await attachment(s, s.loads.id, 'Scale ticket');
  const unitPhotos = await attachment(s, s.units.id, 'Photos');
  const ofLoads = [await file(s, s.loads.id, ticket, '1'), await file(s, s.loads.id, ticket)].sort();
  const ofUnits = await file(s, s.units.id, unitPhotos, '1');
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  expect(await fileIds(s.h)).toEqual([ofUnits]);
  expect(await queuedIds(s.h)).toEqual(ofLoads);
  await deleteApp(s.h.pool, s.ctx.appId);
  expect(await fileIds(s.h)).toEqual([]);
  expect(await queuedIds(s.h)).toEqual([...ofLoads, ofUnits].sort());
});
```

```ts
// server/test/migrate.test.ts (changed: the first test)
test('migrations create the core tables and are safe to rerun', async () => {
  const h = await makeHarness();                       // already ran them once
  const { rows } = await h.pool.query(`select table_name from information_schema.tables where table_schema = 'core'`);
  expect(rows.map((r) => r.table_name as string).sort()).toEqual([
    'accounts', 'app_admins', 'apps', 'email_tokens', 'fields', 'file_removals', 'files', 'form_fields', 'forms',
    'login_failures', 'sessions', 'tables', 'users']);
  expect(await runMigrations(h.pool)).toEqual([]);
});
```

```ts
// server/test/migrate.test.ts (added)
test('009 keeps files with their table and field, allows the attachment type, and queues every deleted file', async () => {
  const h = await makeHarness();
  const cols = await h.pool.query(`select column_name, is_nullable from information_schema.columns
    where table_schema = 'core' and table_name = 'files'`);
  expect(Object.fromEntries(cols.rows.map((c) => [c.column_name, c.is_nullable]))).toEqual({
    id: 'NO', account_id: 'NO', table_id: 'NO', field_id: 'NO', record_id: 'YES', name: 'NO', content_type: 'NO', size_bytes: 'NO',
    sha256: 'NO', has_thumb: 'NO', uploaded_by: 'YES', created_at: 'NO', attached_at: 'YES' });
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  const field = (await h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, 'Photos', 'attachment', 0) returning id`, [t.id])).rows[0].id;
  const insert = (record: string | null, attached: string | null) => h.pool.query(
    `insert into core.files (id, account_id, table_id, field_id, record_id, name, content_type, size_bytes, sha256, attached_at)
     values (gen_random_uuid(), $1, $2, $3, $4::bigint, 'a.jpg', 'image/jpeg', 10, 'x', $5::timestamptz) returning id`,
    [o.accountId, t.id, field, record, attached]);
  // Attached means both a record and a time; pending means neither.
  await expect(insert('1', null)).rejects.toMatchObject({ code: '23514' });
  await expect(insert(null, '2026-12-07T00:00:00Z')).rejects.toMatchObject({ code: '23514' });
  const pending = (await insert(null, null)).rows[0].id as string;
  const attached = (await insert('1', '2026-12-07T00:00:00Z')).rows[0].id as string;
  await h.pool.query('delete from core.files where id = $1', [pending]);
  await h.pool.query('delete from core.accounts where id = $1', [o.accountId]);
  const queued = await h.pool.query('select file_id, account_id, not_before <= now() as due from core.file_removals order by file_id');
  expect(queued.rows).toEqual([pending, attached].sort().map((id) => ({ file_id: id, account_id: o.accountId, due: true })));
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- attachment-fields migrate`
Expected: FAIL, `Choose a field type` for `attachment`; there is no `core.files`.

- [ ] **Step 3: Write the migration, the type, the two schema changes, `fileCounts`, the count route and the test helpers; change the listed expectations**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, including `link-fields` and the earlier migration tests with their changed lines.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: attachment fields in a table's design, with the tables that hold their files"
```

---

### Task 4: What a file is, from its first bytes

**Files:**
- Create: `server/src/files/sniff.ts`
- Test: `server/test/sniff.test.ts`

**Interfaces:**
- Consumes: `fileKind`, `fileExtension`, `FileKind` (Task 1).
- Produces:

```ts
// files/sniff.ts
export const SNIFF_BYTES = 16;      // how many leading bytes sniffKind needs at most
/** The kind of a file from its first bytes and, for the kinds bytes alone cannot tell, its cleaned name's extension; null when it is none of the kinds. */
export function sniffKind(head: Uint8Array, name: string): FileKind | null;
/** Fed a file's bytes in order: whether everything so far is UTF-8 text. */
export class TextCheck {
  add(chunk: Uint8Array): boolean;  // false once the bytes cannot be UTF-8 text; it stays false
  end(): boolean;                   // false when the bytes stop in the middle of a character
}
```

- `sniffKind` decides by the bytes first, whatever the name says: `FF D8 FF` is JPEG; `89 50 4E 47 0D 0A 1A 0A` PNG; `GIF87a` or `GIF89a` GIF; `RIFF` at 0 and `WEBP` at 8 WebP; `ftyp` at 4 with the brand at 8 one of `heic`, `heix`, `hevc`, `hevx` is HEIC, one of `mif1`, `msf1`, `heim`, `heis`, `hevm`, `hevs` is HEIF; `%PDF-` PDF. A file that starts `PK 03 04` is `docx` or `xlsx` when its extension says so, and nothing otherwise. Any other bytes are `text` for a `.txt` name and `csv` for a `.csv` name, which the upload then holds to `TextCheck` over the whole file; and nothing for any other name.
- `TextCheck` refuses a NUL byte and any byte sequence that is not well-formed UTF-8, across chunk boundaries; a character split between two chunks is accepted when the next chunk completes it.
- The browser's `Content-Type` for the part is never consulted. SVG, HTML, scripts, executables, archives, audio and video have no entry, so they are refused however they are named.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/sniff.test.ts
import { SNIFF_BYTES, TextCheck, sniffKind } from '../src/files/sniff.js';
import { bytesOf } from './files.js';

const ftyp = (brand: string) => bytesOf([0, 0, 0, 0x18, ...Buffer.from(`ftyp${brand}`, 'latin1')], 32, 0);
const riff = (form: string) => bytesOf([...Buffer.from('RIFF', 'latin1'), 1, 2, 3, 4, ...Buffer.from(form, 'latin1')], 32, 0);
const ZIP = bytesOf([0x50, 0x4b, 0x03, 0x04], 64, 0);
const HTML = bytesOf('<!doctype html><script>alert(1)</script>', 64);
const SVG = bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 64);

test.each([
  ['a JPEG', bytesOf([0xff, 0xd8, 0xff, 0xe1], 32), 'photo.jpg', 'jpeg'],
  ['a JPEG named as text', bytesOf([0xff, 0xd8, 0xff, 0xe0], 32), 'notes.txt', 'jpeg'],
  ['a PNG', bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 32), 'x.png', 'png'],
  ['a GIF', bytesOf('GIF89a', 32), 'x.gif', 'gif'],
  ['an old GIF', bytesOf('GIF87a', 32), 'x', 'gif'],
  ['a WebP', riff('WEBP'), 'x.webp', 'webp'],
  ['a HEIC photo from a phone', ftyp('heic'), 'IMG_0042.HEIC', 'heic'],
  ['a HEIC photo, other brand', ftyp('hevx'), 'IMG_0042.jpg', 'heic'],
  ['a HEIF picture', ftyp('mif1'), 'x.heif', 'heif'],
  ['a PDF', bytesOf('%PDF-1.7\n', 32), 'ticket.pdf', 'pdf'],
  ['a Word document', ZIP, 'Report.DOCX', 'docx'],
  ['a spreadsheet', ZIP, 'loads.xlsx', 'xlsx'],
  ['plain text', bytesOf('Gross 80,000', 32), 'notes.txt', 'text'],
  ['a CSV', bytesOf('ticket,gross\nT-100,80000\n', 32), 'loads.csv', 'csv'],
  ['a web page saved as text', HTML, 'page.txt', 'text'],
] as const)('%s is %s by its bytes', (_what, head, name, kind) => {
  expect(sniffKind(head.subarray(0, SNIFF_BYTES), name)?.id).toBe(kind);
});

test.each([
  ['a web page named as a photo', HTML, 'ticket.jpg'],
  ['a web page', HTML, 'page.html'],
  ['an SVG', SVG, 'drawing.svg'],
  ['an SVG named as a PNG', SVG, 'drawing.png'],
  ['a zip', ZIP, 'backup.zip'],
  ['a zip named as a photo', ZIP, 'photo.jpg'],
  ['a zip named as a PDF', ZIP, 'ticket.pdf'],
  ['a wave sound', riff('WAVE'), 'x.webp'],
  ['a video', ftyp('isom'), 'clip.heic'],
  ['a program', bytesOf([0x4d, 0x5a, 0x90, 0x00], 32), 'setup.exe'],
  ['a program named as a document', bytesOf([0x4d, 0x5a, 0x90, 0x00], 32), 'setup.docx'],
  ['text with no extension', bytesOf('hello', 32), 'README'],
  ['two bytes of a JPEG', new Uint8Array([0xff, 0xd8]), 'x.jpg'],
  ['nothing', new Uint8Array(0), 'x.jpg'],
] as const)('%s is refused', (_what, head, name) => {
  expect(sniffKind(head.subarray(0, SNIFF_BYTES), name)).toBeNull();
});

test('text is checked over the whole file: well-formed UTF-8 with no NUL, however it is cut into pieces', () => {
  const whole = (pieces: Uint8Array[]) => {
    const check = new TextCheck();
    const each = pieces.map((p) => check.add(p));
    return [...each, check.end()];
  };
  const euro = Buffer.from('€');                                   // E2 82 AC
  expect(whole([Buffer.from('Net 50,000 lb — ok\n')])).toEqual([true, true]);
  expect(whole([euro.subarray(0, 1), euro.subarray(1)])).toEqual([true, true, true]);
  expect(whole([euro.subarray(0, 2)])).toEqual([true, false]);
  expect(whole([Buffer.from('a\0b')])).toEqual([false, false]);
  expect(whole([Buffer.from('ok'), new Uint8Array([0xff, 0xfe]), Buffer.from('ok')])).toEqual([true, false, false, false]);
  expect(whole([new Uint8Array([0xc0, 0xaf])])).toEqual([false, false]);
  expect(whole([])).toEqual([true]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- sniff`
Expected: FAIL, cannot find module `../src/files/sniff.js`.

- [ ] **Step 3: Write `sniff.ts`**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: tell what a file is from its first bytes, and text from the whole of it"
```

---
### Task 5: File metadata: upload claims, pending files and the account's quota

**Files:**
- Modify: `server/src/files/meta.ts`
- Test: `server/test/files-meta.test.ts`

**Interfaces:**
- Consumes: `core.files`, `core.file_removals` (Task 3); `FileStore` (Task 2); `fileKey`, `thumbKey`; `FILE_LIMITS`, `STORAGE_FULL` (Task 1); `storeError`, `StoreLog` (`server/src/records/store.ts`); `withTransaction`; `isForeignKeyViolation`, `notFound`.
- Produces:

```ts
// files/meta.ts
/** Where the file code reports: database errors it answers plainly (as the record store does), and blobs it could not remove. */
export interface FilesLog extends StoreLog { error(details: { fileId: string; reason: string }, message: string): void }
export interface NewFile {
  id: string; accountId: string; tableId: string; fieldId: string; uploadedBy: string;
  name: string; contentType: string; size: number; sha256: string; hasThumb: boolean;
}
export async function accountFileBytes(q: Queryable, accountId: string): Promise<number>;      // attached and pending together
export async function claimUpload(pool: Pool, accountId: string, fileId: string, log: FilesLog): Promise<void>;
export async function addPendingFile(pool: Pool, file: NewFile, quotaBytes: number, log: FilesLog): Promise<AttachmentValue>;
export async function abandonUpload(pool: Pool, files: FileStore, accountId: string, fileId: string, log: FilesLog): Promise<void>;
```

- An upload's order is: claim, store, record. `claimUpload` commits a `core.file_removals` row for the new file id, due `FILE_LIMITS.pendingHours` from now, before any byte is stored. `addPendingFile` records the file and deletes that claim in one transaction. So at every moment a stored blob has either a row in `core.files` or a row in the queue, and a crash between storing and recording leaves a claim the sweeper acts on once it is due.
- `addPendingFile`, in one transaction: lock the account's row with `select 1 from core.accounts where id = $1 for no key update` (no row: `not_found`); when `accountFileBytes` plus the file's size is more than `quotaBytes`, refuse with `invalid`, `STORAGE_FULL`; insert the row with `record_id` and `attached_at` null; delete the claim. The account lock makes the check exact when uploads finish together; `for no key update` does not hold up inserts that only reference the account. It answers the file as an `AttachmentValue`.
- `abandonUpload` is what a failed upload calls: it deletes both keys from the store, then the claim. It never throws. When a blob cannot be deleted it makes the claim due now (`not_before = now()`), so the next sweep tries again, and reports `log.error({ fileId, reason: <the error's message> }, 'file blob not removed')`. When its own statements fail, the claim simply stays until it is due.
- Errors: a foreign key violation on the insert (the field or the table was deleted while the file uploaded, or the person removed) is `not_found`; everything else goes through `storeError(err, log, 'files')`, which answers a deadlock or a cut-off statement as `busy` and logs it. Every statement binds the account id.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/files-meta.test.ts
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { abandonUpload, accountFileBytes, addPendingFile, claimUpload, type FilesLog, type NewFile } from '../src/files/meta.js';
import type { FileStore } from '../src/files/store.js';
import { addField, deleteField } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, fileIds, jpeg, queuedIds, storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling, type Hauling } from './hauling.js';

const makeHarness = trackHarnesses();
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const FULL = { code: 'invalid', message: "This account's file storage is full" };

async function setup() {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  return { s, ticket };
}
const newFile = (s: Hauling, fieldId: string, size = 1024, extra: Partial<NewFile> = {}): NewFile => ({
  id: randomUUID(), accountId: s.ctx.accountId, tableId: s.loads.id, fieldId, uploadedBy: s.ctx.userId,
  name: 'ticket.jpg', contentType: 'image/jpeg', size, sha256: 'a'.repeat(64), hasThumb: false, ...extra });

test('a pending file is recorded and its claim dropped together', async () => {
  const { s, ticket } = await setup();
  const file = newFile(s, ticket, 2048, { name: 'North 40.jpg', hasThumb: true });
  await claimUpload(s.h.pool, s.ctx.accountId, file.id, quiet);
  const claim = await s.h.pool.query(`select file_id, account_id, not_before > now() + interval '23 hours' as later from core.file_removals`);
  expect(claim.rows).toEqual([{ file_id: file.id, account_id: s.ctx.accountId, later: true }]);
  expect(await fileIds(s.h)).toEqual([]);
  expect(await addPendingFile(s.h.pool, file, 10_000, quiet))
    .toEqual({ id: file.id, name: 'North 40.jpg', size: 2048, contentType: 'image/jpeg', hasThumb: true });
  const { rows } = await s.h.pool.query('select record_id, attached_at, uploaded_by, table_id, field_id, sha256 from core.files where id = $1', [file.id]);
  expect(rows).toEqual([{ record_id: null, attached_at: null, uploaded_by: s.ctx.userId, table_id: s.loads.id, field_id: ticket, sha256: 'a'.repeat(64) }]);
  expect(await queuedIds(s.h)).toEqual([]);
  expect(await accountFileBytes(s.h.pool, s.ctx.accountId)).toBe(2048);
});

test('an account\'s files, attached and pending, may total its quota and no more; another account\'s do not count', async () => {
  const { s, ticket } = await setup();
  const other = await buildHauling(async () => s.h);
  const theirs = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  await addPendingFile(s.h.pool, newFile(other, theirs, 2500), 3000, quiet);
  await addPendingFile(s.h.pool, newFile(s, ticket, 1024), 3000, quiet);
  await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: ticket, uploadedBy: s.ctx.userId, recordId: '1', bytes: jpeg(1024) });
  const over = newFile(s, ticket, 953);
  await claimUpload(s.h.pool, s.ctx.accountId, over.id, quiet);
  await expect(addPendingFile(s.h.pool, over, 3000, quiet)).rejects.toMatchObject(FULL);
  expect(await fileIds(s.h)).not.toContain(over.id);
  expect(await queuedIds(s.h)).toEqual([over.id]);
  await addPendingFile(s.h.pool, newFile(s, ticket, 952), 3000, quiet);
  expect([await accountFileBytes(s.h.pool, s.ctx.accountId), await accountFileBytes(s.h.pool, other.ctx.accountId)]).toEqual([3000, 2500]);
});

test('ten uploads finishing at once never pass the quota', async () => {
  const { s, ticket } = await setup();
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => addPendingFile(s.h.pool, newFile(s, ticket, 1024), 5 * 1024, quiet)));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject(FULL);
  expect(await accountFileBytes(s.h.pool, s.ctx.accountId)).toBe(5 * 1024);
});

test('a file whose field was deleted while it uploaded is not found, and nothing is recorded', async () => {
  const { s, ticket } = await setup();
  const file = newFile(s, ticket);
  await deleteField(s.h.pool, s.ctx, ticket);
  await expect(addPendingFile(s.h.pool, file, 10_000, quiet)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  await expect(addPendingFile(s.h.pool, { ...newFile(s, ticket), accountId: randomUUID() }, 10_000, quiet)).rejects.toMatchObject({ code: 'not_found' });
  expect(await fileIds(s.h)).toEqual([]);
});

test('an abandoned upload leaves no blob and no claim; a blob that cannot be removed leaves its claim due, and that is reported', async () => {
  const { s } = await setup();
  const put = (key: string) => s.h.files.put(key, Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
  const first = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, first, quiet);
  await put(fileKey(s.ctx.accountId, first));
  await put(thumbKey(s.ctx.accountId, first));
  await abandonUpload(s.h.pool, s.h.files, s.ctx.accountId, first, quiet);
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);

  const second = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, second, quiet);
  await put(fileKey(s.ctx.accountId, second));
  const stuck: FileStore = {
    put: (key, bytes, max) => s.h.files.put(key, bytes, max),
    get: (key) => s.h.files.get(key),
    exists: (key) => s.h.files.exists(key),
    delete: async () => { throw new Error('the disk is gone'); },
  };
  const reported: [object, string][] = [];
  const log: FilesLog = { warn: () => undefined, error: (details, message) => { reported.push([details, message]); } };
  await abandonUpload(s.h.pool, stuck, s.ctx.accountId, second, log);
  expect((await s.h.pool.query('select file_id, not_before <= now() as due from core.file_removals')).rows).toEqual([{ file_id: second, due: true }]);
  expect(reported[0]).toEqual([{ fileId: second, reason: 'the disk is gone' }, 'file blob not removed']);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, second)]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- files-meta`
Expected: FAIL, `claimUpload`, `addPendingFile`, `accountFileBytes` and `abandonUpload` are not exported.

- [ ] **Step 3: Write the four functions**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: record uploaded files as pending, within the account's storage quota"
```

---
### Task 6: The upload route

**Files:**
- Create: `server/src/files/routes.ts`, `server/test/files.upload.test.ts`
- Modify: `server/package.json` (dependency `"@fastify/multipart": "^10.1.9"`) and the lockfile, `server/src/errors.ts` (`TooLargeError`), `server/src/app.ts` (registers the file routes), `server/test/files.ts` (`upload`, `uploaded`, `streamedUpload`)
- Test: `server/test/files.upload.test.ts`

**Interfaces:**
- Consumes: `FileStore`, `FileTooLarge` (Task 2); `sniffKind`, `TextCheck`, `SNIFF_BYTES` (Task 4); `claimUpload`, `addPendingFile`, `abandonUpload`, `accountFileBytes` (Task 5); `cleanFileName`, `FILE_LIMITS` and the messages (Task 1); `fileKey`, `thumbKey`; `resolveTableContext`, `authorize`; `Config.accountFileQuotaBytes`.
- Produces:

```ts
// errors.ts
export class TooLargeError extends AppError { constructor(message: string) }   // code 'invalid', answered with status 413
// files/routes.ts
export function registerFileRoutes(app: FastifyInstance, deps: { pool: Pool; files: FileStore; config: Config }): void;
// test/files.ts
export interface UploadFile { name: string; bytes: Uint8Array; type?: string }
export function upload(h: Harness, cookie: string, tableId: string, fieldId: string, file: UploadFile, thumb?: Uint8Array): ReturnType<Harness['app']['inject']>;
export function uploaded(h: Harness, cookie: string, tableId: string, fieldId: string, file?: UploadFile, thumb?: Uint8Array): Promise<AttachmentValue>;
export function streamedUpload(o: { name: string; head: Uint8Array; total: number; hold?: Promise<void> }):
  { payload: Readable; headers: Record<string, string>; pulled(): number };
```

| Route | Answer |
| --- | --- |
| `POST /api/tables/:tableId/fields/:fieldId/files`, multipart: a file part `file`, then optionally a file part `thumb` | 201 `AttachmentValue` of the pending file |

- `@fastify/multipart` is registered inside the file routes' own scope, so no other route reads a multipart body. It is chosen because it is the Fastify project's own parser, its 10.x line is the one for Fastify 5, it hands each part over as a stream without buffering it, and it brings no native code. Its per-file limit is set one byte above `FILE_LIMITS.maxFileBytes` so the store's count is what refuses; a size error the parser itself raises is answered the same way.
- The route, in this order, each step deciding one thing:
  1. `requireUser`; `resolveTableContext` (another account's or an unknown table: `not_found`); the `change` decision for the table (refused: `forbidden`, `You don't have access to this table`); the field must be an attachment field of this table that the decision neither hides nor makes read-only, else `not_found`.
  2. At most `FILE_LIMITS.uploadsPerPerson` uploads of one person are inside the route at once, counted in the server's memory from here until the answer; one more is `busy`, `UPLOADS_BUSY`.
  3. When the account already holds its quota (`accountFileBytes` is at least `config.accountFileQuotaBytes`), `invalid`, `STORAGE_FULL`, before the body is read.
  4. A request that is not multipart, or whose first part is not a file part named `file`, is `invalid`, `NO_FILE_SENT`. The name shown is `cleanFileName` of the part's file name; what the browser says the type is, is not read.
  5. The first `SNIFF_BYTES` bytes decide the kind: none at all is `invalid`, `FILE_EMPTY`; no kind is `invalid`, `FILE_KIND_REFUSED`.
  6. `claimUpload` for a new random id; then the bytes go to `files.put(fileKey(account, id), …, FILE_LIMITS.maxFileBytes)` as they arrive. For the text and CSV kinds every chunk also passes a `TextCheck`, and a failed check stops the write: `FILE_KIND_REFUSED`. `FileTooLarge` is `TooLargeError(FILE_TOO_LARGE)`. A body that stops before its closing boundary (the connection dropped, the person pressed Cancel) is a cut-off upload, never a short file: the write fails. Any other failure of the store is `busy`, `STORE_UNAVAILABLE`, and is logged at error with the system's code and message.
  7. A second file part named `thumb` is read into memory up to `FILE_LIMITS.thumbMaxBytes` plus one byte; it is stored under `thumbKey` only when it is within the limit and starts `FF D8 FF`. Anything wrong with it (too large, not a JPEG, the store failing on it) means the file has no thumbnail and nothing more. Further parts are not read.
  8. `addPendingFile` with the sniffed kind's content type, the stored size and sha256; then 201.
- Whatever fails after the claim, the route calls `abandonUpload` before it answers, so no row, blob or claim is left. An answer given before the body was read to its end carries `Connection: close`, so the server stops receiving the rest.
- Errors: the route's statements are those of Task 5 (already mapped); `resolveTableContext` is as on every table route.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/files.ts (added; import type { AttachmentValue } from '@shortline/shared')
export interface UploadFile { name: string; bytes: Uint8Array; type?: string }

/** Sends one file, and a thumbnail when given, to a field's upload route as a browser's form would. */
export function upload(h: Harness, cookie: string, tableId: string, fieldId: string, file: UploadFile, thumb?: Uint8Array) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? 'application/octet-stream' }));
  if (thumb) form.append('thumb', new File([new Uint8Array(thumb)], 'thumb.jpg', { type: 'image/jpeg' }));
  return h.app.inject({ method: 'POST', url: `/api/tables/${tableId}/fields/${fieldId}/files`, headers: { cookie }, payload: form });
}

/** Uploads a file that must be accepted; the pending file as the route answers it. */
export async function uploaded(h: Harness, cookie: string, tableId: string, fieldId: string,
  file: UploadFile = { name: 'ticket.jpg', bytes: jpeg() }, thumb?: Uint8Array): Promise<AttachmentValue> {
  const res = await upload(h, cookie, tableId, fieldId, file, thumb);
  if (res.statusCode !== 201) throw new Error(`upload failed: ${res.statusCode} ${res.body}`);
  return res.json() as AttachmentValue;
}

const BOUNDARY = 'shortline-test-boundary';

/**
 * A multipart upload made as it is read: one file part of `total` bytes that starts with `head`, 64 KB at a time. With
 * `hold`, nothing after the first piece is given until it resolves. `pulled()` is how many of the file's bytes were taken.
 */
export function streamedUpload(o: { name: string; head: Uint8Array; total: number; hold?: Promise<void> }) {
  let pulled = 0;
  async function* pieces() {
    yield Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${o.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    for (let left = o.total, first = true; left > 0; first = false) {
      const piece = Buffer.alloc(Math.min(65_536, left), 0x20);
      if (first) Buffer.from(o.head).copy(piece);
      left -= piece.length;
      pulled += piece.length;
      yield piece;
      if (first && o.hold) await o.hold;
    }
    yield Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
  }
  return {
    payload: Readable.from(pieces(), { objectMode: false }),
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, 'transfer-encoding': 'chunked' } as Record<string, string>,
    pulled: () => pulled,
  };
}
```

```ts
// server/test/files.upload.test.ts
import { createHash } from 'node:crypto';
import { FILE_LIMITS } from '@shortline/shared/files';
import type { FileStore } from '../src/files/store.js';
import { addField } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, bytesOf, fileIds, jpeg, pdf, queuedIds, streamedUpload, upload, type UploadFile } from './files.js';
import { trackHarnesses, type HarnessOptions } from './harness.js';
import { buildHauling } from './hauling.js';

const makeHarness = trackHarnesses();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };
const refusal = (message: string, code = 'invalid') => ({ error: { code, message } });

async function setup(opts: HarnessOptions = {}) {
  const s = await buildHauling(() => makeHarness(opts));
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const url = `/api/tables/${s.loads.id}/fields/${ticket}/files`;
  const send = (file: UploadFile, thumb?: Uint8Array) => upload(s.h, s.cookie, s.loads.id, ticket, file, thumb);
  /** Sends a generated upload; resolves with the answer. */
  const stream = (up: ReturnType<typeof streamedUpload>, signal?: AbortSignal) =>
    s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie, ...up.headers }, payload: up.payload, ...(signal ? { signal } : {}) });
  /** Nothing of an upload is left: no row, no blob (an unfinished write included) and no claim. */
  const nothingLeft = async () => expect([await fileIds(s.h), await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  return { s, ticket, url, send, stream, nothingLeft };
}
/** A promise the test resolves when it chooses. */
function gate() {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release: () => release() };
}

test('an upload is kept under a key of the server\'s making, as what the server found it to be, and answered as a pending file', async () => {
  const { s, ticket, send } = await setup();
  const bytes = jpeg(5000);
  const res = await send({ name: 'North 40 ticket.jpg', bytes, type: 'text/html' }, jpeg(900));
  expect(res.statusCode).toBe(201);
  const file = res.json();
  expect(file).toEqual({ id: expect.stringMatching(UUID), name: 'North 40 ticket.jpg', size: 5000, contentType: 'image/jpeg', hasThumb: true });
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, file.id), thumbKey(s.ctx.accountId, file.id)]);
  const { rows } = await s.h.pool.query('select id, account_id, table_id, field_id, record_id, uploaded_by, sha256, size_bytes::int as size from core.files');
  expect(rows).toEqual([{ id: file.id, account_id: s.ctx.accountId, table_id: s.loads.id, field_id: ticket, record_id: null,
    uploaded_by: s.ctx.userId, sha256: createHash('sha256').update(bytes).digest('hex'), size: 5000 }]);
  expect(await queuedIds(s.h)).toEqual([]);
});

test('a file that is not what its name says is refused, and a name never reaches the store', async () => {
  const { s, send, nothingLeft } = await setup();
  const html = bytesOf('<!doctype html><script>alert(1)</script>', 400);
  const refused: [string, Uint8Array][] = [['ticket.jpg', html], ['page.html', html],
    ['drawing.svg', bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 200)],
    ['setup.exe', bytesOf([0x4d, 0x5a, 0x90, 0x00], 300)], ['notes.txt', bytesOf([0x48, 0x69, 0xff, 0xfe], 300)]];
  for (const [name, bytes] of refused) {
    const res = await send({ name, bytes, type: 'image/jpeg' });
    expect([name, res.statusCode, res.json()]).toEqual([name, 422, refusal("That kind of file can't be attached")]);
  }
  const empty = await send({ name: 'ticket.jpg', bytes: new Uint8Array(0) });
  expect([empty.statusCode, empty.json()]).toEqual([422, refusal('That file is empty')]);
  // Text whose bytes stop being text far past its start is refused too, after part of it was written.
  const late = new Uint8Array(200_000).fill(0x61);
  late[150_000] = 0xff;
  expect((await send({ name: 'log.txt', bytes: late })).statusCode).toBe(422);
  await nothingLeft();
  // What a name says goes into the name shown and nowhere else: the bytes are kept under the file's id.
  const odd = await send({ name: '../../etc/passwd‮gpj.txt', bytes: bytesOf('Gross 80,000\n', 64) });
  expect([odd.statusCode, odd.json().name, odd.json().contentType]).toEqual([201, 'passwdgpj.txt', 'text/plain; charset=utf-8']);
  const long = await send({ name: `${'a'.repeat(300)}.pdf`, bytes: pdf() });
  expect([long.statusCode, long.json().name.length, long.json().contentType]).toEqual([201, 200, 'application/pdf']);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, odd.json().id), fileKey(s.ctx.accountId, long.json().id)].sort());
});

test('a thumbnail is kept only when it is a JPEG within its limit, and a bad one never fails the upload', async () => {
  const { s, send } = await setup();
  const png = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 500);
  const withPng = await send({ name: 'a.jpg', bytes: jpeg() }, png);
  const tooBig = await send({ name: 'b.jpg', bytes: jpeg() }, jpeg(FILE_LIMITS.thumbMaxBytes + 1));
  const atLimit = await send({ name: 'c.jpg', bytes: jpeg() }, jpeg(FILE_LIMITS.thumbMaxBytes));
  expect([withPng, tooBig, atLimit].map((r) => [r.statusCode, r.json().hasThumb])).toEqual([[201, false], [201, false], [201, true]]);
  expect((await blobNames(s.h)).filter((name) => name.endsWith('.thumb'))).toEqual([thumbKey(s.ctx.accountId, atLimit.json().id)]);
});

test('a file over 25 MB is cut off as it arrives: 413, the rest is not read, and nothing is left', async () => {
  const { stream, nothingLeft } = await setup();
  const big = streamedUpload({ name: 'harvest.jpg', head: jpeg(4), total: 64 * 1024 * 1024 });
  const res = await stream(big);
  expect([res.statusCode, res.json()]).toEqual([413, refusal('That file is larger than 25 MB')]);
  expect(res.headers.connection).toBe('close');
  expect(big.pulled()).toBeLessThanOrEqual(FILE_LIMITS.maxFileBytes + 2 * 1024 * 1024);
  await nothingLeft();
  const exact = await stream(streamedUpload({ name: 'harvest.jpg', head: jpeg(4), total: FILE_LIMITS.maxFileBytes }));
  expect([exact.statusCode, exact.json().size]).toEqual([201, FILE_LIMITS.maxFileBytes]);
}, 60_000);

test('an upload cut off part way leaves no row and no blob', async () => {
  const { s, stream, nothingLeft } = await setup();
  const hold = gate();
  const stopped = new AbortController();
  const sent = stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 20 * 1024 * 1024, hold: hold.held }), stopped.signal);
  sent.then(() => undefined, () => undefined);
  // Its first bytes have arrived: the upload has its claim and an unfinished write, and no row.
  await vi.waitFor(async () => expect([(await queuedIds(s.h)).length, (await blobNames(s.h)).length, (await fileIds(s.h)).length]).toEqual([1, 1, 0]),
    { timeout: 5000 });
  stopped.abort();
  await vi.waitFor(nothingLeft, { timeout: 5000 });
  hold.release();
});

test('when the store cannot write, the upload is answered in plain words and nothing is left', async () => {
  // The disk fills part way through the file.
  const filling = (store: FileStore): FileStore => ({
    put: async (key, bytes, max) => {
      if (key.endsWith('.thumb')) return store.put(key, bytes, max);
      await store.put(key, bytes, 4096).catch(() => undefined);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    },
    get: (key) => store.get(key),
    delete: (key) => store.delete(key),
    exists: (key) => store.exists(key),
  });
  const { send, nothingLeft } = await setup({ files: filling });
  const res = await send({ name: 'ticket.jpg', bytes: jpeg(50_000) }, jpeg(900));
  expect([res.statusCode, res.json()]).toEqual([503, refusal("Files can't be stored right now. Try again later.", 'busy')]);
  await nothingLeft();
});

test('a person may have three uploads in flight; a fourth is told to try again, and goes through once they have finished', async () => {
  const { s, send, stream } = await setup();
  const hold = gate();
  const three = [1, 2, 3].map(() => stream(streamedUpload({ name: 'ticket.jpg', head: jpeg(4), total: 200_000, hold: hold.held })));
  await vi.waitFor(async () => expect(await queuedIds(s.h)).toHaveLength(3), { timeout: 5000 });
  const fourth = await send({ name: 'ticket.jpg', bytes: jpeg() });
  expect([fourth.statusCode, fourth.json()]).toEqual([503, refusal('Too many uploads at once. Try again in a moment.', 'busy')]);
  // Another person is not held up by them.
  const other = await buildHauling(async () => s.h);
  const theirs = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  expect((await upload(s.h, other.cookie, other.loads.id, theirs, { name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
  hold.release();
  expect((await Promise.all(three)).map((r) => r.statusCode)).toEqual([201, 201, 201]);
  expect((await send({ name: 'ticket.jpg', bytes: jpeg() })).statusCode).toBe(201);
});

test('an upload that would pass the quota is refused and removed, and a full account is told before its file is read', async () => {
  const { s, send, stream } = await setup({ accountFileQuotaBytes: 10_000 });
  expect((await send({ name: 'a.jpg', bytes: jpeg(6000) })).statusCode).toBe(201);
  const over = await send({ name: 'b.jpg', bytes: jpeg(6000) });
  expect([over.statusCode, over.json()]).toEqual([422, refusal("This account's file storage is full")]);
  expect((await send({ name: 'c.jpg', bytes: jpeg(4000) })).statusCode).toBe(201);
  const unread = streamedUpload({ name: 'd.jpg', head: jpeg(4), total: 5 * 1024 * 1024 });
  const full = await stream(unread);
  expect([full.statusCode, full.json()]).toEqual([422, refusal("This account's file storage is full")]);
  expect(unread.pulled()).toBeLessThanOrEqual(1024 * 1024);
  expect([(await fileIds(s.h)).length, (await blobNames(s.h)).length, await queuedIds(s.h)]).toEqual([2, 2, []]);
});

test('uploads need a signed-in person of the account and an attachment field of that table', async () => {
  const { s, ticket, url } = await setup();
  const file = { name: 'ticket.jpg', bytes: jpeg() };
  const stranger = (await s.h.signUpVerified()).cookie;
  const nowhere = '00000000-0000-4000-8000-000000000000';
  const places: [string, string, string][] = [
    [stranger, s.loads.id, ticket],               // another account
    [s.cookie, s.loads.id, s.f.ticket],           // a text field of the table
    [s.cookie, s.units.id, ticket],               // an attachment field, of another table
    [s.cookie, s.loads.id, nowhere], [s.cookie, nowhere, ticket], [s.cookie, s.loads.id, 'not-a-uuid'], [s.cookie, 'not-a-uuid', ticket],
  ];
  for (const [cookie, tableId, fieldId] of places) {
    const res = await upload(s.h, cookie, tableId, fieldId, file);
    expect([tableId, fieldId, res.statusCode, res.json()]).toEqual([tableId, fieldId, 404, NOT_FOUND]);
  }
  const signedOut = await upload(s.h, '', s.loads.id, ticket, file);
  expect([signedOut.statusCode, signedOut.json().error.code]).toEqual([401, 'unauthenticated']);
  const noFile = new FormData();
  noFile.append('note', 'no file here');
  const wrongPart = new FormData();
  wrongPart.append('thumb', new File([new Uint8Array(jpeg())], 'thumb.jpg'));
  for (const payload of [noFile, wrongPart, { file: 'ticket.jpg' }]) {
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie: s.cookie }, payload });
    expect([res.statusCode, res.json()]).toEqual([422, refusal('Choose a file to attach')]);
  }
  expect([await fileIds(s.h), await blobNames(s.h)]).toEqual([[], []]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm install -w server @fastify/multipart@^10.1.9 && npm test -w server -- files.upload`
Expected: FAIL, every upload answers 404: there is no route.

- [ ] **Step 3: Write `TooLargeError`, the route and the test helpers, and register the route**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS. `git diff package-lock.json` shows `@fastify/multipart` and the packages it brings, and nothing else.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: upload a file to an attachment field, streamed, capped and checked by its bytes"
```

---
### Task 7: Attachment values in the record store

**Files:**
- Create: `server/src/files/records.ts`, `server/test/record-files.test.ts`
- Modify: `server/src/records/validate.ts` (`checkFileIds`, `isMissingInput`, `validateRecordInput`, `Validated`), `server/src/records/readPlan.ts` (`ReadAs`, `readField` inside `buildReadPlan`, `rowToDto`), `server/src/records/store.ts` (`list`, `get`, `getMany`, `writeAndRead`, `create`, `update`, `delete`, `readableFile`)
- Test: `server/test/record-files.test.ts`, `server/test/validate.test.ts`

**Interfaces:**
- Consumes: `core.files` and its trigger (Task 3); `storedFile`, `fileIds`, `queuedIds` (Task 3); `FILE_LIMITS`, `FILE_UNAVAILABLE`, `TOO_MANY_FILES`, `FILES_NOT_A_LIST` (Task 1); `RecordStore` as it is: `constructor(pool, authorize, opts?: StoreOptions)`, `list(ctx, table, opts: ListOptions)`, `get(ctx, table, id)`, `getMany(ctx, table, ids)`, `create(ctx, table, input)`, `update(ctx, table, id, version, input)`, `delete(ctx, table, id)`, and its private `decide`, `guarded`, `plan` and `writeAndRead`; `buildReadPlan` and `rowToDto`; `validateRecordInput(fields, input, mode, readOnlyFieldIds)`; `storeError`.
- Produces:

```ts
// records/validate.ts
export type Validated =
  | { ok: true; values: Record<string, string | boolean | null>; files?: Record<string, string[]> }
  | { ok: false; fields: Record<string, string> };
//   files: the ids wanted for each attachment field that was sent; absent when none was, so every existing result is unchanged
export function checkFileIds(raw: unknown): { ids: string[] } | { error: string };
// records/readPlan.ts
export type ReadAs = 'number' | 'link' | 'as-is' | 'files';
// files/records.ts — every statement binds the account id and the table id
export interface FileRow {
  id: string; fieldId: string; recordId: string | null; uploadedBy: string | null;
  name: string; contentType: string; size: number; sha256: string; hasThumb: boolean;
}
export async function filesOfRecords(q: Queryable, accountId: string, tableId: string, fieldIds: readonly string[],
  recordIds: readonly string[]): Promise<Map<string, Map<string, AttachmentValue[]>>>;        // record id, then field id
export async function setRecordFiles(c: PoolClient, who: { accountId: string; userId: string }, tableId: string, recordId: string,
  wanted: Readonly<Record<string, string[]>>): Promise<Record<string, string>>;               // field messages; {} when all was done
export async function deleteRecordFiles(c: PoolClient, accountId: string, tableId: string, recordId: string): Promise<void>;
export async function findFile(q: Queryable, accountId: string, tableId: string, fileId: string): Promise<FileRow | null>;
// records/store.ts
class RecordStore { readableFile(ctx: AccessContext, table: TableDef, fileId: string): Promise<FileRow> }
```

- `checkFileIds`: not an array is `FILES_NOT_A_LIST`; an entry that is not a uuid is `FILE_UNAVAILABLE` (the same message an id that names nothing gets); the ids come back lower-case, each once, in the order listed; more than `FILE_LIMITS.maxFilesPerField` of them is `TOO_MANY_FILES`.
- `validateRecordInput` for an attachment field: null means an empty list; `isMissingInput` holds for undefined, null and an empty list, so a required attachment field left out on create, or sent empty on create or update, is `This field is required`; a field not sent on update is left alone; the checked ids go to `files`, never to `values`. The checks for an unknown, calculated or read-only field come first, as for every field.
- Reading: `buildReadPlan` keeps an attachment field the caller may see in `fields` with `readAs` `'files'`, nothing in the select list and no sort key, so sorting by it is the existing `Can't sort by that field`. `rowToDto` gives such a field `[]`. `list`, `get` and `getMany` then fill those fields with one `filesOfRecords` statement for all the page's records and all the table's readable attachment fields (two bound arrays; ordered by `attached_at`, then id), under `guarded`. A table with no attachment field runs no extra statement.
- Writing, inside the transaction `writeAndRead` already opens, after the record's own statement: `create` inserts the record, then calls `setRecordFiles` with its new id; `update` runs its `update … where version = …` whenever any value or any attachment field was sent (so a change of files alone bumps the version and meets the version check), then `setRecordFiles`. The read-back fills the files on the same client. A message from `setRecordFiles` is thrown as a field message, which rolls the whole save back.
- `setRecordFiles`, three statements whatever the number of fields or files: read the ids this record holds in the sent fields; attach every wanted id not among them with one `update` that sets `record_id` and `attached_at` only where the row is pending, uploaded by this person, and of this account, table and field (each file's `attached_at` is the transaction's time plus its place in the list in microseconds, so the order read back is the order listed); a wanted id that was not attached gives its field `FILE_UNAVAILABLE` and nothing more is done; otherwise delete the record's rows in those fields that are not wanted. The record row is written first and stays locked, so two saves of one record cannot both change its files.
- `delete` runs in a transaction: the record's own delete, then `deleteRecordFiles`. A delete refused because other records link here rolls both back.
- `readableFile` is the one decision that a person may read a file (Task 8 serves it): the `view` decision for the table; the file found by `findFile`; `not_found` unless its field is one of the table's that the decision does not hide, and either it is pending and `uploadedBy` is this person, or it is attached to a record that exists and passes the decision's record filter (one statement on the record table).
- Errors: every new statement runs inside `writeAndRead` or `guarded`, whose `storeError` already answers a dropped table as `not_found` and a deadlock or cut-off statement as `busy`, and logs them.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/record-files.test.ts
import { randomUUID } from 'node:crypto';
import type { AttachmentValue } from '@shortline/shared';
import { RecordStore } from '../src/records/store.js';
import { addField, updateField } from '../src/schema/service.js';
import { fileIds, pdf, queuedIds, storedFile, type StoredOptions } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { byTable, hide } from './shop.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;
const UNAVAILABLE = 'That file is no longer available. Add it again.';
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const files = (value: unknown) => value as AttachmentValue[];
const names = (value: unknown) => files(value).map((f) => f.name);

/** Hauling with two attachment fields on Loads, Scale ticket and Photos. */
async function setup() {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const base = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id };
  /** A file this person uploaded to a field of Loads and has not attached yet; its id. */
  const pending = (fieldId: string, name = 'ticket.jpg', extra: Partial<StoredOptions> = {}) =>
    storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId, uploadedBy: s.ctx.userId, name, ...extra });
  return { s, ticket, photos, base, pending };
}

test('a new record attaches the pending files it lists, in the order listed, and every read gives them back', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const a = await pending(photos, 'a.jpg');
  const b = await pending(photos, 'b.jpg');
  const c = await pending(photos, 'c.pdf', { bytes: pdf(3000), contentType: 'application/pdf' });
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [c, a, b] });
  expect(made.version).toBe(1);
  expect(made.values[photos]).toEqual([
    { id: c, name: 'c.pdf', size: 3000, contentType: 'application/pdf', hasThumb: false },
    { id: a, name: 'a.jpg', size: 2048, contentType: 'image/jpeg', hasThumb: false },
    { id: b, name: 'b.jpg', size: 2048, contentType: 'image/jpeg', hasThumb: false }]);
  expect(made.values[ticket]).toEqual([]);
  const plain = await s.store.create(s.ctx, s.loads, base);
  expect([plain.values[photos], plain.values[ticket]]).toEqual([[], []]);
  expect((await s.store.get(s.ctx, s.loads, made.id)).values[photos]).toEqual(made.values[photos]);
  expect((await s.store.list(s.ctx, s.loads, {})).items.map((r) => names(r.values[photos]))).toEqual([['c.pdf', 'a.jpg', 'b.jpg'], []]);
  expect((await s.store.getMany(s.ctx, s.loads, [plain.id, made.id])).map((r) => names(r.values[photos]))).toEqual([['c.pdf', 'a.jpg', 'b.jpg'], []]);
  const attached = await s.h.pool.query('select count(*)::int as n from core.files where record_id = $1::bigint and attached_at is not null', [made.id]);
  expect(attached.rows[0].n).toBe(3);
});

test('a change keeps the files still listed, attaches the new ones after them, removes the rest, and counts as a change', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const a = await pending(photos, 'a.jpg');
  const b = await pending(photos, 'b.jpg');
  const t1 = await pending(ticket, 'ticket.jpg');
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [a, b], [ticket]: [t1] });
  const c = await pending(photos, 'c.jpg');
  const changed = await s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [c, b] });
  expect([changed.version, names(changed.values[photos]), names(changed.values[ticket])]).toEqual([2, ['b.jpg', 'c.jpg'], ['ticket.jpg']]);
  expect(await queuedIds(s.h)).toEqual([a]);
  expect(await fileIds(s.h)).toEqual([b, c, t1].sort());
  // The same list again changes no file and is still a change of the record.
  const same = await s.store.update(s.ctx, s.loads, made.id, 2, { [photos]: [b, c] });
  expect([same.version, names(same.values[photos])]).toEqual([3, ['b.jpg', 'c.jpg']]);
  // A change that does not mention the field leaves its files alone; an empty list, or null, removes them all.
  expect(names((await s.store.update(s.ctx, s.loads, made.id, 3, { [s.f.notes]: 'Wet' })).values[photos])).toEqual(['b.jpg', 'c.jpg']);
  const cleared = await s.store.update(s.ctx, s.loads, made.id, 4, { [photos]: [], [ticket]: null });
  expect([cleared.version, cleared.values[photos], cleared.values[ticket]]).toEqual([5, [], []]);
  expect(await fileIds(s.h)).toEqual([]);
});

test('a required attachment field needs at least one file, on a new record and when it is changed', async () => {
  const { s, ticket, base, pending } = await setup();
  await updateField(s.h.pool, s.ctx, ticket, { required: true });
  await s.reload();
  await refused(s.store.create(s.ctx, s.loads, base), { [ticket]: 'This field is required' });
  await refused(s.store.create(s.ctx, s.loads, { ...base, [ticket]: [] }), { [ticket]: 'This field is required' });
  const made = await s.store.create(s.ctx, s.loads, { ...base, [ticket]: [await pending(ticket)] });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [ticket]: [] }), { [ticket]: 'This field is required' });
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [ticket]: null }), { [ticket]: 'This field is required' });
  expect((await s.store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Dry' })).values[ticket]).toHaveLength(1);
});

test('an id this person may not attach is refused the same way whatever it is, and the save changes nothing', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const good = await pending(photos, 'good.jpg');
  const made = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos, 'held.jpg')] });
  const held = files(made.values[photos])[0]!.id;
  const other = await buildHauling(async () => s.h);                 // another account in the same database
  const theirField = (await addField(s.h.pool, other.ctx, other.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const member = await s.h.invitedMember(s.cookie, 'driver@example.com');
  const inOtherField = await pending(ticket);
  const cases: Record<string, unknown> = {
    'an id that names nothing': '00000000-0000-4000-8000-000000000000',
    'text that is not an id': 'ticket.jpg',
    'a number': 7,
    'a file waiting in another field': inOtherField,
    "another person's pending file": await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: member.userId }),
    'a file of another record': held,
    "another account's pending file": await storedFile(s.h,
      { accountId: other.ctx.accountId, tableId: other.loads.id, fieldId: theirField, uploadedBy: other.ctx.userId }),
  };
  const before = (await s.h.pool.query('select id, record_id from core.files order by id')).rows;
  for (const [what, id] of Object.entries(cases)) {
    await expect(s.store.create(s.ctx, s.loads, { ...base, [photos]: [good, id] }), what)
      .rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [photos]: UNAVAILABLE } });
  }
  await refused(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [held, good, inOtherField] }), { [photos]: UNAVAILABLE });
  expect((await s.h.pool.query('select id, record_id from core.files order by id')).rows).toEqual(before);
  expect((await s.store.list(s.ctx, s.loads, {})).items.map((r) => [r.id, r.version])).toEqual([[made.id, 1]]);
  await refused(s.store.create(s.ctx, s.loads, { ...base, [photos]: 'file-1' }), { [photos]: 'Give the files as a list' });
  await refused(s.store.create(s.ctx, s.loads, { ...base, [photos]: Array.from({ length: 21 }, () => randomUUID()) }),
    { [photos]: 'A field can hold up to 20 files' });
});

test('a change of files is under the version check like any other, and a refused one leaves its file waiting', async () => {
  const { s, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads, base);
  await s.store.update(s.ctx, s.loads, made.id, 1, { [s.f.notes]: 'Wet' });
  const file = await pending(photos);
  await expect(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [file] }))
    .rejects.toMatchObject({ code: 'conflict', message: 'Someone else changed this record. Reload to see their changes.' });
  expect((await s.h.pool.query('select record_id from core.files where id = $1', [file])).rows).toEqual([{ record_id: null }]);
  expect(names((await s.store.update(s.ctx, s.loads, made.id, 2, { [photos]: [file] })).values[photos])).toEqual(['ticket.jpg']);
});

test(`two saves of one record's files racing ${ROUNDS} times: one wins and the other is told to reload`, async () => {
  const { s, photos, base, pending } = await setup();
  for (let i = 0; i < ROUNDS; i++) {
    const made = await s.store.create(s.ctx, s.loads, base);
    const mine = await pending(photos, 'mine.jpg');
    const yours = await pending(photos, 'yours.jpg');
    const results = await Promise.allSettled([
      s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [mine] }),
      s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [yours] }),
    ]);
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(lost.map((r) => (r.reason as { code?: string }).code)).toEqual(['conflict']);
    const won = results[0].status === 'fulfilled' ? mine : yours;
    const now = await s.store.get(s.ctx, s.loads, made.id);
    expect([now.version, files(now.values[photos]).map((f) => f.id)]).toEqual([2, [won]]);
    const waiting = (await s.h.pool.query('select id from core.files where record_id is null')).rows.map((r) => r.id);
    expect(waiting).toEqual([won === mine ? yours : mine]);
    await s.store.delete(s.ctx, s.loads, made.id);
    await s.h.pool.query('delete from core.files');
  }
});

test('deleting a record removes its files; a delete that is refused keeps them', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads,
    { ...base, [photos]: [await pending(photos), await pending(photos)], [ticket]: [await pending(ticket)] });
  const other = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)] });
  const mine = (await s.h.pool.query('select id from core.files where record_id = $1::bigint order by id', [made.id])).rows.map((r) => r.id);
  await s.store.delete(s.ctx, s.loads, made.id);
  expect(await queuedIds(s.h)).toEqual(mine);
  expect(await fileIds(s.h)).toEqual([files(other.values[photos])[0]!.id]);
  // A farm unit that a load links to cannot be deleted, and keeps its files.
  const unitPhotos = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const kept = await storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.units.id, fieldId: unitPhotos, uploadedBy: s.ctx.userId });
  await s.store.update(s.ctx, s.units, s.r.north.id, 1, { [unitPhotos]: [kept] });
  await expect(s.store.delete(s.ctx, s.units, s.r.north.id)).rejects.toMatchObject({ code: 'conflict' });
  expect(await fileIds(s.h)).toContain(kept);
});

test('a record deleted while a file waits for it: the save is not found and the file stays pending', async () => {
  const { s, photos, base, pending } = await setup();
  const made = await s.store.create(s.ctx, s.loads, base);
  const file = await pending(photos);
  await s.store.delete(s.ctx, s.loads, made.id);
  await expect(s.store.update(s.ctx, s.loads, made.id, 1, { [photos]: [file] })).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  expect((await s.h.pool.query('select id, record_id from core.files')).rows).toEqual([{ id: file, record_id: null }]);
});

test('a page of records reads all its files with one statement', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  for (let i = 0; i < 6; i++) {
    await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos), await pending(photos)], [ticket]: [await pending(ticket)] });
  }
  const query = vi.spyOn(s.h.pool, 'query');
  try {
    const page = await s.store.list(s.ctx, s.loads, { limit: 5 });
    expect(page.items.map((r) => [files(r.values[photos]).length, files(r.values[ticket]).length])).toEqual(Array(5).fill([2, 1]));
    expect(query.mock.calls.filter(([sql]) => String(sql).includes('core.files'))).toHaveLength(1);
  } finally {
    query.mockRestore();
  }
});

test('an attachment field cannot be sorted by, and one a person may not see is neither read nor written', async () => {
  const { s, ticket, photos, base, pending } = await setup();
  await s.store.create(s.ctx, s.loads, { ...base, [photos]: [await pending(photos)] });
  await expect(s.store.list(s.ctx, s.loads, { sort: photos })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  const blind = new RecordStore(s.h.pool, byTable({ [s.loads.id]: hide([photos]) }));
  const seen = (await blind.list(s.ctx, s.loads, {})).items[0]!;
  expect([photos in seen.values, seen.values[ticket]]).toEqual([false, []]);
  await refused(blind.update(s.ctx, s.loads, seen.id, 1, { [photos]: [] }), { [photos]: 'Unknown field' });
});
```

```ts
// server/test/validate.test.ts (added; checkFileIds joins the names imported from '../src/records/validate.js'; F is the helper this file already has)
test('a list of file ids is a value of its own: a list, of ids, at most 20, each once', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  expect(checkFileIds([A, B.toUpperCase(), A])).toEqual({ ids: [A, B] });
  expect(checkFileIds([])).toEqual({ ids: [] });
  expect([checkFileIds('x'), checkFileIds({ 0: A }), checkFileIds(undefined)]).toEqual(Array(3).fill({ error: 'Give the files as a list' }));
  expect([checkFileIds([A, 'ticket.jpg']), checkFileIds([7]), checkFileIds([null])])
    .toEqual(Array(3).fill({ error: 'That file is no longer available. Add it again.' }));
  const many = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  expect(checkFileIds(many(20))).toEqual({ ids: many(20) });
  expect(checkFileIds(many(21))).toEqual({ error: 'A field can hold up to 20 files' });
  const photos = F('p', 'attachment');
  const needed = F('q', 'attachment', { required: true });
  expect(validateRecordInput([photos], { p: [A] }, 'create', new Set())).toEqual({ ok: true, values: {}, files: { p: [A] } });
  expect(validateRecordInput([photos], { p: null }, 'update', new Set())).toEqual({ ok: true, values: {}, files: { p: [] } });
  expect(validateRecordInput([photos], {}, 'create', new Set())).toEqual({ ok: true, values: {} });
  expect(validateRecordInput([photos], { p: [A] }, 'update', new Set(['p']))).toEqual({ ok: false, fields: { p: "You can't change this field" } });
  expect(validateRecordInput([needed], {}, 'create', new Set())).toEqual({ ok: false, fields: { q: 'This field is required' } });
  expect(validateRecordInput([needed], { q: [] }, 'update', new Set())).toEqual({ ok: false, fields: { q: 'This field is required' } });
  expect(validateRecordInput([needed], {}, 'update', new Set())).toEqual({ ok: true, values: {} });
  expect([isMissingInput(photos, []), isMissingInput(photos, [A]), isMissingInput(photos, null), isMissingInput(photos, undefined)])
    .toEqual([true, false, true, true]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- record-files validate`
Expected: FAIL, `checkFileIds` is not exported; a value for an attachment field is refused and a read leaves the field out.

- [ ] **Step 3: Write `files/records.ts`, the validator's attachment branch, the read plan's `'files'` and the store's read, write, delete and `readableFile`**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, every existing store, validation and form test unchanged: a table with no attachment field runs the statements it ran before.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: attach, keep and remove files in a record save, and read a page's files with one query"
```

---
### Task 8: The read routes and their headers

**Files:**
- Create: `server/test/files.read.test.ts`
- Modify: `server/src/files/routes.ts` (two routes, `contentDisposition`), `server/src/files/meta.ts` (`tableIdOfFile`)
- Test: `server/test/files.read.test.ts`

**Interfaces:**
- Consumes: `RecordStore.readableFile`, `FileRow` (Task 7); `FileStore.get`, `FileMissing` (Task 2); `fileKindOf`, `FileKind` (Task 1); `fileKey`, `thumbKey`; `resolveTableContext`; `storedFile` (Task 3); `addAdmin` (`server/src/apps/service.ts`).
- Produces:

```ts
// files/meta.ts
export async function tableIdOfFile(pool: Pool, accountId: string, fileId: string): Promise<string | null>;
//   the table of a file of this account; null for an id that is not a uuid, names nothing, or is another account's
// files/routes.ts
export function contentDisposition(kind: FileKind | null, name: string): string;
```

| Route | Answer |
| --- | --- |
| `GET /api/files/:fileId` | 200, the file's bytes |
| `GET /api/files/:fileId/thumb` | 200, its thumbnail (a JPEG); 404 when it has none |

- Both routes: `requireUser`; `tableIdOfFile` with the signed-in person's account (null: `not_found`); `resolveTableContext` for that table, as the field and form routes resolve theirs; `store.readableFile(ctx, table, fileId)` on the routes' own `RecordStore` (built with `{ log: app.log }`); then the stream from `files.get`. So a file of another account, a pending file of another person, an id that names nothing and an id that is not a uuid all answer `not_found` with the one body, and the first two are never looked at beyond one statement.
- Headers on both: `X-Content-Type-Options: nosniff`; `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` for every kind but PDF (a PDF gets `default-src 'none'`, without `sandbox`); `Cache-Control: private, max-age=3600`. On the file: `Content-Type` as stored; `Content-Length` from the stored size; `ETag: "<sha256>"`; `Content-Disposition: contentDisposition(fileKindOf(<stored type>), <name>)`. On the thumbnail: `Content-Type: image/jpeg`; `ETag: "<sha256>-thumb"`; `Content-Disposition: inline`.
- `contentDisposition`: `inline` when the kind's `inline` is true (the picture kinds and PDF), `attachment` for every other kind and for a type that is no kind; then `; filename="<fallback>"; filename*=UTF-8''<encoded>`, where the fallback is the name with every character outside `A-Z a-z 0-9 . _ -` and space replaced by `_`, and the encoded form is `encodeURIComponent` of the name with `'`, `(`, `)` and `*` percent-encoded too (RFC 5987).
- A request whose `If-None-Match` equals the ETag is answered 304 with the same headers and no body. There are no range requests in this stage (noted in Task 14).
- A row whose blob is missing cannot be made by this code, but a damaged files directory can leave one: `FileMissing` is answered `not_found` and reported with `app.log.error({ fileId, reason: 'no blob' }, 'file blob missing')`, never a 500.
- Errors: `tableIdOfFile` runs under `storeError`; `readableFile` is the store's own.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/files.read.test.ts
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileKind } from '@shortline/shared/files';
import { addAdmin } from '../src/apps/service.js';
import { contentDisposition } from '../src/files/routes.js';
import { RecordStore } from '../src/records/store.js';
import { addField } from '../src/schema/service.js';
import { columnName, fileKey, quoteIdent } from '../src/tenant/names.js';
import { bytesOf, jpeg, pdf, storedFile, type StoredOptions } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';
import { byTable, hide } from './shop.js';

const makeHarness = trackHarnesses();
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

async function setup() {
  const s = await buildHauling(makeHarness);
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const load = await s.store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.ticket]: 'T-100' });
  /** A file in Photos, attached to `load`; with `pending`, not attached to anything yet. */
  const put = (o: Partial<StoredOptions> & { pending?: boolean } = {}) => {
    const { pending, ...rest } = o;
    return storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: s.ctx.userId,
      ...(pending ? {} : { recordId: load.id }), ...rest });
  };
  const get = (cookie: string, path: string, headers: Record<string, string> = {}) =>
    s.h.app.inject({ method: 'GET', url: path, headers: { cookie, ...headers } });
  return { s, photos, load, put, get };
}
/** The named headers of an answer, as text. */
const headersOf = (res: { headers: Record<string, unknown> }, names: string[]) =>
  Object.fromEntries(names.map((name) => [name, res.headers[name] === undefined ? undefined : String(res.headers[name])]));
const SAFE = ['x-content-type-options', 'content-security-policy', 'cache-control'];

test('a file is served with headers that keep it from running in the page, and its thumbnail beside it', async () => {
  const { s, put, get } = await setup();
  const bytes = jpeg(5000);
  const thumb = jpeg(700);
  const id = await put({ name: 'Ticket №7 "north".jpg', bytes, thumb });
  const sha = createHash('sha256').update(bytes).digest('hex');
  const res = await get(s.cookie, `/api/files/${id}`);
  expect(res.statusCode).toBe(200);
  expect(Buffer.compare(res.rawPayload, Buffer.from(bytes))).toBe(0);
  expect(headersOf(res, ['content-type', 'content-length', 'etag', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'image/jpeg', 'content-length': '5000', etag: `"${sha}"`,
    'content-disposition': `inline; filename="Ticket _7 _north_.jpg"; filename*=UTF-8''Ticket%20%E2%84%967%20%22north%22.jpg`,
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, max-age=3600' });
  const small = await get(s.cookie, `/api/files/${id}/thumb`);
  expect(small.statusCode).toBe(200);
  expect(Buffer.compare(small.rawPayload, Buffer.from(thumb))).toBe(0);
  expect(headersOf(small, ['content-type', 'etag', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'image/jpeg', etag: `"${sha}-thumb"`, 'content-disposition': 'inline',
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, max-age=3600' });
  // Asked again with what it already has, the browser is told nothing changed.
  const again = await get(s.cookie, `/api/files/${id}`, { 'if-none-match': `"${sha}"` });
  expect([again.statusCode, again.body, headersOf(again, SAFE)['cache-control']]).toEqual([304, '', 'private, max-age=3600']);
  expect((await get(s.cookie, `/api/files/${id}`, { 'if-none-match': '"something-else"' })).statusCode).toBe(200);
});

test('pictures and PDFs open in the browser; every other kind, and whatever is stored as it, is a download', async () => {
  expect(contentDisposition(fileKind('pdf'), 'ticket.pdf')).toBe(`inline; filename="ticket.pdf"; filename*=UTF-8''ticket.pdf`);
  expect(contentDisposition(fileKind('heic'), 'IMG_0042.HEIC')).toBe(`inline; filename="IMG_0042.HEIC"; filename*=UTF-8''IMG_0042.HEIC`);
  for (const id of ['text', 'csv', 'docx', 'xlsx'] as const) {
    expect(contentDisposition(fileKind(id), 'load sheet.x')).toBe(`attachment; filename="load sheet.x"; filename*=UTF-8''load%20sheet.x`);
  }
  expect(contentDisposition(null, `it's (1)*.bin`)).toBe(`attachment; filename="it_s _1__.bin"; filename*=UTF-8''it%27s%20%281%29%2A.bin`);
  const { s, put, get } = await setup();
  const page = bytesOf('<!doctype html><script>alert(1)</script>', 300);
  const asText = await get(s.cookie, `/api/files/${await put({ name: 'page.txt', bytes: page, contentType: 'text/plain; charset=utf-8' })}`);
  expect(headersOf(asText, ['content-type', 'content-disposition', ...SAFE])).toEqual({
    'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="page.txt"; filename*=UTF-8''page.txt`,
    'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'", 'cache-control': 'private, max-age=3600' });
  const asPdf = await get(s.cookie, `/api/files/${await put({ name: 'ticket.pdf', bytes: pdf(), contentType: 'application/pdf' })}`);
  expect(headersOf(asPdf, ['content-type', 'content-disposition'])).toEqual({
    'content-type': 'application/pdf', 'content-disposition': `inline; filename="ticket.pdf"; filename*=UTF-8''ticket.pdf` });
});

test('files of another account, another person\'s pending files and ids that name nothing are the same 404', async () => {
  const { s, put, get } = await setup();
  const attached = await put({ thumb: jpeg(500) });
  const member = await s.h.invitedMember(s.cookie, 'mechanic@example.com');
  await addAdmin(s.h.pool, s.ctx.appId, member.userId);
  const theirPending = await put({ pending: true, uploadedBy: member.userId, thumb: jpeg(500) });
  const myPending = await put({ pending: true, thumb: jpeg(500) });
  const stranger = (await s.h.signUpVerified()).cookie;
  const tries: [string, string, string][] = [
    ['another account, an attached file', stranger, attached],
    ['another account, a pending file', stranger, myPending],
    ["another person's pending file", s.cookie, theirPending],
    ['a pending file, read by a colleague of its uploader', member.cookie, myPending],
    ['an id that names nothing', s.cookie, '00000000-0000-4000-8000-000000000000'],
    ['text that is not an id', s.cookie, 'ticket.jpg'],
    ['a path', s.cookie, '..%2F..%2Fetc%2Fpasswd'],
  ];
  for (const [what, cookie, id] of tries) {
    for (const tail of ['', '/thumb']) {
      const res = await get(cookie, `/api/files/${id}${tail}`);
      expect([what, tail, res.statusCode, res.json()]).toEqual([what, tail, 404, NOT_FOUND]);
    }
  }
  // Those who may: the uploader reads a pending file of their own, and a colleague reads an attached one.
  expect((await get(s.cookie, `/api/files/${myPending}`)).statusCode).toBe(200);
  expect((await get(member.cookie, `/api/files/${theirPending}/thumb`)).statusCode).toBe(200);
  expect((await get(member.cookie, `/api/files/${attached}`)).statusCode).toBe(200);
  const signedOut = await get('', `/api/files/${attached}`);
  expect([signedOut.statusCode, signedOut.json().error.code]).toEqual([401, 'unauthenticated']);
});

test('a file with no thumbnail has none to serve, and a file whose bytes are gone is not found rather than a fault', async () => {
  const { s, put, get } = await setup();
  const plain = await put();
  const none = await get(s.cookie, `/api/files/${plain}/thumb`);
  expect([none.statusCode, none.json()]).toEqual([404, NOT_FOUND]);
  await rm(join(s.h.filesDir, fileKey(s.ctx.accountId, plain)));
  const gone = await get(s.cookie, `/api/files/${plain}`);
  expect([gone.statusCode, gone.json()]).toEqual([404, NOT_FOUND]);
});

test('a file is read only by those who may see its field and its record', async () => {
  const { s, photos, load, put } = await setup();
  const id = await put();
  const other = await s.store.create(s.ctx, s.loads, { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.ticket]: 'T-200' });
  const elsewhere = await put({ recordId: other.id });
  expect((await s.store.readableFile(s.ctx, s.loads, id)).recordId).toBe(load.id);
  const fieldHidden = new RecordStore(s.h.pool, byTable({ [s.loads.id]: hide([photos]) }));
  await expect(fieldHidden.readableFile(s.ctx, s.loads, id)).rejects.toMatchObject({ code: 'not_found', message: 'Not found' });
  const onlyT200 = new RecordStore(s.h.pool,
    byTable({ [s.loads.id]: { recordFilter: { sql: `${quoteIdent(columnName(s.f.ticket))} = ?`, params: ['T-200'] } } }));
  await expect(onlyT200.readableFile(s.ctx, s.loads, id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await onlyT200.readableFile(s.ctx, s.loads, elsewhere)).id).toBe(elsewhere);
  const denied = new RecordStore(s.h.pool, byTable({ [s.loads.id]: { allowed: false } }));
  await expect(denied.readableFile(s.ctx, s.loads, id)).rejects.toMatchObject({ code: 'forbidden' });
  // A file read through the wrong table is not found.
  await expect(s.store.readableFile(s.ctx, s.units, id)).rejects.toMatchObject({ code: 'not_found' });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- files.read`
Expected: FAIL, `contentDisposition` is not exported; `GET /api/files/…` answers the app's 404 for every id, so the 200s fail.

- [ ] **Step 3: Write `tableIdOfFile`, `contentDisposition` and the two routes**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: serve attached files and thumbnails to those who may see their record, with headers that keep them inert"
```

---

### Task 9: The removal queue's sweeper

**Files:**
- Create: `server/src/files/sweeper.ts`, `server/test/files.sweep.test.ts`
- Modify: `server/src/main.ts` (starts the sweeper once the server listens)
- Test: `server/test/files.sweep.test.ts`

**Interfaces:**
- Consumes: `core.file_removals` and the trigger (Task 3); `FileStore.delete`; `fileKey`, `thumbKey`; `FilesLog`, `claimUpload` (Task 5); `storeError`; `FILE_LIMITS.pendingHours`; `storedFile`, `fileIds`, `queuedIds`, `blobNames`; `RecordStore`; `deleteField`, `deleteTable`, `deleteApp`.
- Produces:

```ts
// files/sweeper.ts
export const SWEEP_EVERY_MS = 600_000;       // ten minutes
export interface SweepResult { expired: number; removed: number; failed: number }
/** One pass: pending files past their time leave core.files; then every due row of the queue has its blobs deleted and is removed. */
export async function sweepOnce(pool: Pool, files: FileStore, log: FilesLog): Promise<SweepResult>;
/** Runs `run` now and then every `everyMs`, never two at a time, whatever a run throws. `stop` ends it and waits for a run in progress. */
export function startSweeper(run: () => Promise<unknown>, everyMs?: number): { stop(): Promise<void> };
```

- `sweepOnce`, in this order: one statement deletes the pending files uploaded more than `FILE_LIMITS.pendingHours` ago (`record_id is null and created_at < now() - …`), which the trigger queues (`expired` is their number); then, 200 at a time, it reads the queue rows whose `not_before` has passed, deletes `fileKey` and `thumbKey` of each from the store (a key that holds nothing is not an error), and deletes the rows whose blobs went (`removed`). A row whose blob could not be deleted stays for the next pass, is counted in `failed`, reported with `log.error({ fileId, reason }, 'file blob not removed')`, and is not tried again in this pass.
- Why a save and a sweep cannot cross: the sweep's delete and the save's attach (`setRecordFiles`, Task 7) are each one statement whose `where` asks for `record_id is null`. Whichever locks the row second sees the other's commit and finds nothing: the attach returns no row, so the save answers `FILE_UNAVAILABLE` and rolls back; or the delete skips a row that is now attached. No lock is added.
- A claim made by an upload in progress is not due for 24 hours, so the sweep leaves it; one left by a server that stopped mid-upload is swept when it is due, blob and all.
- The sweep's statements are not made for a request, so they bind no account; each queue row carries the account its key is built from. A database error ends the pass through `storeError(err, log, 'file sweep')` (logged); the next pass carries on from the queue.
- `main.ts`, after `app.listen`: `startSweeper(() => sweepOnce(pool, files, app.log), SWEEP_EVERY_MS)`. The timer is unreferenced, so it never keeps a stopping server alive. `buildApp` starts no sweeper: tests call `sweepOnce` themselves.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/files.sweep.test.ts
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { AttachmentValue } from '@shortline/shared';
import { deleteApp } from '../src/apps/service.js';
import { claimUpload, type FilesLog } from '../src/files/meta.js';
import type { FileStore } from '../src/files/store.js';
import { startSweeper, sweepOnce } from '../src/files/sweeper.js';
import { addField, deleteField, deleteTable } from '../src/schema/service.js';
import { fileKey, thumbKey } from '../src/tenant/names.js';
import { blobNames, fileIds, jpeg, queuedIds, storedFile, type StoredOptions } from './files.js';
import { trackHarnesses } from './harness.js';
import { buildHauling } from './hauling.js';

const makeHarness = trackHarnesses();
const ROUNDS = 20;
const quiet: FilesLog = { warn: () => undefined, error: () => undefined };
const UNAVAILABLE = 'That file is no longer available. Add it again.';

async function setup() {
  const s = await buildHauling(makeHarness);
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  await s.reload();
  const base = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id };
  const put = (o: Partial<StoredOptions> = {}) =>
    storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId: photos, uploadedBy: s.ctx.userId, ...o });
  const sweep = (files: FileStore = s.h.files, log: FilesLog = quiet) => sweepOnce(s.h.pool, files, log);
  return { s, photos, base, put, sweep };
}

test('a removed file\'s blob stays until the sweep, then goes with its place in the queue', async () => {
  const { s, photos, base, put, sweep } = await setup();
  const file = await put({ thumb: jpeg(500) });
  const load = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [file] });
  await s.store.update(s.ctx, s.loads, load.id, 1, { [photos]: [] });
  expect([await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [file]]);
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, file), thumbKey(s.ctx.accountId, file)]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
  expect(await sweep()).toEqual({ expired: 0, removed: 0, failed: 0 });
});

test('pending files older than 24 hours are removed; newer ones, and attached ones of any age, stay', async () => {
  const { s, put, sweep } = await setup();
  const old = await put({ ageHours: 25 });
  const fresh = await put({ ageHours: 23 });
  const attachedLongAgo = await put({ ageHours: 1000, recordId: '1' });
  expect(await sweep()).toEqual({ expired: 1, removed: 1, failed: 0 });
  expect(await fileIds(s.h)).toEqual([fresh, attachedLongAgo].sort());
  expect(await blobNames(s.h)).toEqual([fileKey(s.ctx.accountId, fresh), fileKey(s.ctx.accountId, attachedLongAgo)].sort());
  expect(await s.h.files.exists(fileKey(s.ctx.accountId, old))).toBe(false);
});

test('a claim left by an upload that never finished is swept once it is due, and not before', async () => {
  const { s, sweep } = await setup();
  const id = randomUUID();
  await claimUpload(s.h.pool, s.ctx.accountId, id, quiet);
  await s.h.files.put(fileKey(s.ctx.accountId, id), Readable.from([Buffer.from(jpeg())], { objectMode: false }), 10_000);
  expect(await sweep()).toEqual({ expired: 0, removed: 0, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[fileKey(s.ctx.accountId, id)], [id]]);
  await s.h.pool.query(`update core.file_removals set not_before = now() - interval '1 minute' where file_id = $1`, [id]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await queuedIds(s.h)]).toEqual([[], []]);
});

test('a blob that cannot be removed keeps its place in the queue and is reported; the others go, and the next sweep finishes', async () => {
  const { s, photos, base, put, sweep } = await setup();
  const [a, b] = [await put(), await put()].sort();
  const load = await s.store.create(s.ctx, s.loads, { ...base, [photos]: [a, b] });
  await s.store.delete(s.ctx, s.loads, load.id);
  const stuckOnA: FileStore = {
    put: (key, bytes, max) => s.h.files.put(key, bytes, max),
    get: (key) => s.h.files.get(key),
    exists: (key) => s.h.files.exists(key),
    delete: async (key) => {
      if (key === fileKey(s.ctx.accountId, a!)) throw new Error('EBUSY: resource busy');
      await s.h.files.delete(key);
    },
  };
  const reported: [object, string][] = [];
  const log: FilesLog = { warn: () => undefined, error: (details, message) => { reported.push([details, message]); } };
  expect(await sweep(stuckOnA, log)).toEqual({ expired: 0, removed: 1, failed: 1 });
  expect(reported).toEqual([[{ fileId: a, reason: 'EBUSY: resource busy' }, 'file blob not removed']]);
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[a], [fileKey(s.ctx.accountId, a!)]]);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await queuedIds(s.h), await blobNames(s.h)]).toEqual([[], []]);
});

test(`a save racing the sweep ${ROUNDS} times never attaches a file the sweep removed, and the sweep never removes one a save attached`, async () => {
  const { s, photos, base, put, sweep } = await setup();
  for (let i = 0; i < ROUNDS; i++) {
    const load = await s.store.create(s.ctx, s.loads, base);
    const file = await put({ ageHours: 25 });                       // old enough for the sweep to take
    const key = fileKey(s.ctx.accountId, file);
    const [save, swept] = await Promise.allSettled([s.store.update(s.ctx, s.loads, load.id, 1, { [photos]: [file] }), sweep()]);
    expect(swept.status).toBe('fulfilled');
    await sweep();                                                  // whatever the first pass queued is gone by now
    if (save.status === 'fulfilled') {
      expect((save.value.values[photos] as AttachmentValue[]).map((f) => f.id)).toEqual([file]);
      expect([await s.h.files.exists(key), await fileIds(s.h)]).toEqual([true, [file]]);
    } else {
      expect(save.reason).toMatchObject({ code: 'invalid', fields: { [photos]: UNAVAILABLE } });
      expect([await s.h.files.exists(key), await fileIds(s.h)]).toEqual([false, []]);
      expect((await s.store.get(s.ctx, s.loads, load.id)).version).toBe(1);
    }
    expect(await queuedIds(s.h)).toEqual([]);
    await s.store.delete(s.ctx, s.loads, load.id);
    await sweep();
  }
});

test('deleting a field, a table or an app ends, after the sweep, with their blobs gone and every other blob in place', async () => {
  const { s, photos, put, sweep } = await setup();
  const unitPhotos = (await addField(s.h.pool, s.ctx, s.units.id, { name: 'Photos', type: 'attachment' })).id;
  const tickets = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const inPhotos = await put({ recordId: '1', thumb: jpeg(500) });
  const inTickets = await put({ fieldId: tickets, recordId: '1' });
  const ofUnit = await put({ tableId: s.units.id, fieldId: unitPhotos, recordId: '1' });
  const keys = (...ids: string[]) => ids.map((id) => fileKey(s.ctx.accountId, id)).sort();
  await deleteField(s.h.pool, s.ctx, photos);
  await sweep();
  expect(await blobNames(s.h)).toEqual(keys(inTickets, ofUnit));
  await deleteTable(s.h.pool, s.ctx, s.loads.id);
  await sweep();
  expect(await blobNames(s.h)).toEqual(keys(ofUnit));
  await deleteApp(s.h.pool, s.ctx.appId);
  expect(await sweep()).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect([await blobNames(s.h), await fileIds(s.h), await queuedIds(s.h)]).toEqual([[], [], []]);
  expect(inPhotos).not.toBe(inTickets);
});

test('the sweeper runs at once and then on its interval, never two runs at a time, through a run that fails, and stops when told', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const runs: { finish(): void; fail(): void }[] = [];
    const sweeper = startSweeper(() => new Promise<void>((resolve, reject) => {
      runs.push({ finish: resolve, fail: () => reject(new Error('the database is away')) });
    }), 1000);
    expect(runs).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(runs).toHaveLength(1);                 // the first is still going, so none started beside it
    runs[0]!.fail();
    await vi.waitFor(() => {
      vi.advanceTimersByTime(1000);
      expect(runs).toHaveLength(2);               // a failed run does not stop the next
    });
    let stopped = false;
    const stopping = sweeper.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);                  // it waits for the run in progress
    runs[1]!.finish();
    await stopping;
    vi.advanceTimersByTime(5000);
    expect(runs).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- files.sweep`
Expected: FAIL, cannot find module `../src/files/sweeper.js`.

- [ ] **Step 3: Write `sweepOnce` and `startSweeper`, and start the sweeper in `main.ts`**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: remove the blobs of deleted files after their rows are gone, and files nobody attached"
```

---
### Task 10: Forms: an attachment field on a form, and in the designer

**Files:**
- Modify: `web/src/forms/FormEditor.tsx` (`designOf`, `DesignLine`), `web/src/forms/fixtures.ts`
- Test: `server/test/forms.test.ts`, `server/test/form-records.test.ts`, `web/src/forms/FormEditor.test.tsx`

**Interfaces:**
- Consumes: `isFormInputField`, `formInputs`, `formDesignProblems`, `ATTACHMENT_CANT.beHiddenOnForm` (Task 1); `createForm`, `updateForm`, `readForm` (`server/src/forms/service.ts`) and `formValues`, `createThroughForm`, `updateThroughForm` (`server/src/forms/records.ts`) as they are; `isMissingInput`, `validateRecordInput` and the store's file writes (Task 7); `storedFile` (Task 3).
- Produces:

```ts
// web/src/forms/fixtures.ts
export const ticketLoads: TableDef;      // loads plus f_scale, 'Scale ticket', an attachment field at position 8
export const ticketEntry: FormDef;       // id 'fm3', 'Load with ticket': loadEntry's entries, then f_scale required
export const ticketView: FormView;
```

- The server needs no new code for forms. `formValues` takes a value for an attachment field that is one of the form's inputs like any other value and hands it to `RecordStore`; a form's own `required` on it is checked by `isMissingInput`, which Task 7 taught about lists; a field the form does not hold answers `This field is not on this form`; `checkEntries` in the form service already answers every problem `formDesignProblems` finds, so an attachment entry that is hidden, kept or given a default is refused with `ATTACHMENT_CANT.beHiddenOnForm` under its field id. Making an attachment field required is refused while a form lacks it, as for every field. The server tests below pin all of that on the form path; they pass as soon as they are written.
- A hidden entry never exists for an attachment field, so `hiddenDefaults` never meets one, and `Save and add another` never keeps one (`keep` is refused).
- The designer (`DesignLine`), for an attachment field: the `On the form` select offers `Shown` and `Not on the form` only; `Required` is there when shown (checked and disabled with `The table requires this field` when the table requires it, as for any field); there is no `Keep for the next entry` and no `Default`. `designOf` writes its entry as `{ hidden: false, required: <ticked or required by the table>, default: null, keep: false }`.

- [ ] **Step 1: Write the tests**

```ts
// server/test/forms.test.ts (added)
test('an attachment field on a form can be shown and required; hidden, kept or given a default it is refused', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const base = loadEntry(s).fields;
  const form = await create(s, { name: 'With ticket', fields: [...base, entry(ticket, { required: true })] });
  expect(form.fields.at(-1)).toEqual(entry(ticket, { required: true }));
  for (const extra of [{ hidden: true }, { keep: true }, { default: 'x' }, { hidden: true, default: 'x' }]) {
    await refused(create(s, { name: 'Bad', fields: [...base, entry(ticket, extra)] }),
      { [ticket]: "An attachment field can't be hidden, kept or given a default" });
  }
  await create(s, loadEntry(s, 'No ticket'));
  await expect(updateField(s.h.pool, s.ctx, ticket, { required: true })).rejects.toMatchObject({
    code: 'invalid', fields: { required: 'These forms would stop working: No ticket' } });
  expect(await formCount(s)).toBe(2);
});
```

```ts
// server/test/form-records.test.ts (added; addField joins the names imported from '../src/schema/service.js';
// import type { AttachmentValue } from '@shortline/shared' and { storedFile } from './files.js')
test('a form takes files for an attachment field among its inputs, requires one when it says so, and refuses a field it does not hold', async () => {
  const s = await buildHauling(makeHarness);
  const ticket = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Scale ticket', type: 'attachment' })).id;
  const photos = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Photos', type: 'attachment' })).id;
  const form = await createForm(s.h.pool, s.store, s.ctx, s.loads.id, { name: 'Load entry', fields: [...loadEntry(s).fields, entry(ticket, { required: true })] });
  const typed = { [s.f.unit]: s.r.north.id, [s.f.truck]: s.r.truck1.id, [s.f.gross]: 80000 };
  const pending = (fieldId: string) => storedFile(s.h, { accountId: s.ctx.accountId, tableId: s.loads.id, fieldId, uploadedBy: s.ctx.userId });
  const ids = (value: unknown) => (value as AttachmentValue[]).map((f) => f.id);
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, typed), { [ticket]: 'This field is required' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: [] }), { [ticket]: 'This field is required' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: [await pending(ticket)], [photos]: [await pending(photos)] }),
    { [photos]: 'This field is not on this form' });
  await refused(createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: ['00000000-0000-4000-8000-000000000000'] }),
    { [ticket]: 'That file is no longer available. Add it again.' });
  expect(await loadCount(s)).toBe(0);
  const file = await pending(ticket);
  const saved = await createThroughForm(s.h.pool, s.store, s.ctx, form.id, { ...typed, [ticket]: [file] });
  expect([ids(saved.values[ticket]), saved.values[s.f.net]]).toEqual([[file], null]);
  await refused(updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, saved.version, { [ticket]: [] }), { [ticket]: 'This field is required' });
  const second = await pending(ticket);
  const changed = await updateThroughForm(s.h.pool, s.store, s.ctx, form.id, saved.id, saved.version, { [ticket]: [second] });
  expect([changed.version, ids(changed.values[ticket])]).toEqual([2, [second]]);
});
```

```ts
// web/src/forms/fixtures.ts (added)
/** Loads with a Scale ticket attachment field, and a form that requires it after the weights. */
export const ticketLoads: TableDef = { ...loads, fields: [...loads.fields, field('f_scale', 't12', 'Scale ticket', 'attachment', null, 8)] };
export const ticketEntry: FormDef = { id: 'fm3', tableId: 't12', name: 'Load with ticket', fields: [...loadEntry.fields, entry('f_scale', { required: true })] };
export const ticketView: FormView = { form: ticketEntry, table: ticketLoads, timeZone: 'America/Los_Angeles' };
```

```tsx
// web/src/forms/FormEditor.test.tsx (added; ticketEntry, ticketLoads and ticketView join the names imported from './fixtures')
test('an attachment field can be shown or left off a form and required, with no default and nothing to keep', async () => {
  mockApi({ ...base, 'GET /api/tables/t12': { body: ticketLoads }, 'POST /api/tables/t12/forms': { status: 201, body: ticketEntry } });
  renderApp(<App />, '/tables/t12/forms/new');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Form name'), 'Load with ticket');
  const ticket = line('Scale ticket');
  expect(within(within(ticket).getByLabelText('On the form')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Shown', 'Not on the form']);
  expect(within(ticket).queryByLabelText('Default')).not.toBeInTheDocument();
  expect(within(ticket).queryByLabelText('Keep for the next entry')).not.toBeInTheDocument();
  expect(within(line('Ticket')).getByLabelText('Keep for the next entry')).toBeInTheDocument();
  await user.click(within(ticket).getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('POST')).toHaveLength(1));
  expect((sent('POST')[0].fields as { fieldId: string }[]).at(-1)).toEqual(e('f_scale', { required: true }));
});

test('a stored form shows its attachment field as required, and taking it off the form sends the form without it', async () => {
  mockApi({ ...base, 'GET /api/forms/fm3': { body: ticketView }, 'PATCH /api/forms/fm3': { body: ticketEntry } });
  renderApp(<App />, '/forms/fm3/edit');
  const user = userEvent.setup();
  await screen.findByRole('heading', { level: 1, name: 'Edit Load with ticket' });
  expect(within(line('Scale ticket')).getByLabelText('Required')).toBeChecked();
  await user.selectOptions(within(line('Scale ticket')).getByLabelText('On the form'), 'Not on the form');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(sent('PATCH')).toHaveLength(1));
  expect((sent('PATCH')[0].fields as { fieldId: string }[]).map((x) => x.fieldId)).not.toContain('f_scale');
});
```

- [ ] **Step 2: Run them**

Run: `npm test -w server -- forms form-records && npm test -w web -- FormEditor`
Expected: the two server tests PASS at once (Tasks 1 and 7 built what they pin); the two designer tests FAIL: the attachment line offers `Not shown, filled with the default`, `Keep for the next entry` and no way to stop a default being asked for.

- [ ] **Step 3: Change the designer's line and `designOf`, and add the fixtures**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: the designer is a page the browser tests use.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: put an attachment field on a form: shown or left off, and required"
```

---

### Task 11: `AttachmentInput`: upload, shrink and thumbnail

**Files:**
- Create: `web/src/files/api.ts`, `web/src/files/transport.ts`, `web/src/files/draw.ts`, `web/src/files/prepare.ts`, `web/src/files/useUploads.ts`, `web/src/files/AttachmentInput.tsx`, `web/src/files/fakeSends.ts`
- Modify: `web/src/api/client.ts` (`answerFailure`; `api` uses it), `web/src/styles.css`
- Test: `web/src/files/prepare.test.ts`, `web/src/files/transport.test.ts`, `web/src/files/AttachmentInput.test.tsx`

**Interfaces:**
- Consumes: `POST /api/tables/:tableId/fields/:fieldId/files` (Task 6); `GET /api/files/:fileId` and `/thumb` (Task 8); `FILE_LIMITS`, `FILE_ACCEPT`, `FILE_KINDS`, `FILE_MARKS`, `fileKindOf`, `fileExtension`, `mayBeAttached`, `formatBytes` and the messages (Task 1); `ApiFailure`, `onUnauthenticated`, `UNEXPECTED` (`web/src/api/client.ts`); `failureMessage`, `mayGoThroughAgain` (`web/src/tables/saveFailure.ts`); `tablePath` (`web/src/tables/useRecords.ts`).
- Produces:

```ts
// api/client.ts
export function answerFailure(status: number, body: string, path: string): ApiFailure;
//   what an answer that is not a success means, for fetch and for an upload alike: status 0 is the lost-connection failure;
//   a 401 outside /api/auth/ tells the onUnauthenticated listeners; a body in the ApiError shape gives its code, message and
//   fields; anything else is the UNEXPECTED failure with its status. `api` builds every failure with it.
// files/api.ts
export const uploadPath: (tableId: string, fieldId: string) => string;   // `${tablePath(tableId)}/fields/<encoded field id>/files`
export const filePath: (fileId: string) => string;                       // '/api/files/<encoded id>'
export const thumbPath: (fileId: string) => string;                      // filePath + '/thumb'
export const fileCountsKey: (tableId: string) => readonly ['file-counts', string];
export function fetchFileCounts(tableId: string): Promise<FileCounts>;
// files/transport.ts
export class UploadCancelled extends Error {}
export interface SendOptions { onProgress(sent: number, total: number): void; signal: AbortSignal }
export function sendFile(path: string, file: File, thumb: Blob | null, opts: SendOptions): Promise<AttachmentValue>;
// files/draw.ts — the seam: the only code that decodes or draws a picture
export interface Decoded {
  width: number; height: number;                  // upright: the photo's orientation is already applied
  toJpeg(width: number, height: number, quality: number): Promise<Blob | null>;   // drawn at that size on white; null when it cannot be
  close(): void;
}
export function decodeImage(file: Blob): Promise<Decoded | null>;         // null when this browser cannot decode it
// files/prepare.ts — pure decisions
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number };
export function shouldShrink(file: { size: number }, width: number, height: number): boolean;
export function jpegName(name: string): string;                           // the name with its extension replaced by .jpg
export interface Prepared { file: File; thumb: Blob | null }
export function prepareUpload(file: File, decode?: (file: Blob) => Promise<Decoded | null>): Promise<Prepared>;   // decode defaults to decodeImage
// files/useUploads.ts
export const WAIT_FOR_UPLOADS = 'Wait for the uploads to finish';
export const notUploaded: (message: string) => string;                    // `Not uploaded. ${message}`
export interface UploadItem {
  key: string; fieldId: string; name: string; size: number;
  state: 'waiting' | 'sending' | 'failed';
  sent: number; total: number;                    // bytes, while sending
  message: string | null; canRetry: boolean;      // when failed
}
export interface Uploads {
  items: readonly UploadItem[];                   // every upload not yet finished, in the order added
  running: boolean;                               // any is waiting or sending
  add(fieldId: string, files: readonly File[], room: number): void;   // room: how many more files the field may take
  cancel(key: string): void;                      // stops a waiting or sending upload and drops it
  retry(key: string): void;                       // a failed upload that may be retried goes back to waiting
  remove(key: string): void;                      // drops a failed upload
  clear(): void;                                  // drops every upload, stopping those in flight
}
export function useUploads(tableId: string, onUploaded: (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) => void): Uploads;
// files/AttachmentInput.tsx
export interface AttachmentInputProps {
  field: FieldDef; label: string;                 // label: the group's name, the field's name
  value: AttachmentValue[];                       // the files the field holds: attached ones and uploaded ones not yet saved
  uploads: Uploads;
  error: string | undefined;
  required?: boolean; readOnly?: boolean;
  onChange(value: AttachmentValue[]): void;       // Remove
}
export function AttachmentInput(props: AttachmentInputProps);
export function Thumb(props: { file: AttachmentValue });                  // the 72 px thumbnail, or the mark of the file's kind
export const isTouchDevice: () => boolean;                                // navigator.maxTouchPoints > 0
// files/fakeSends.ts — for tests: written out in Step 1
```

- `sendFile` uses `XMLHttpRequest`, because `fetch` reports no upload progress: `POST` to the path with the session cookie (`withCredentials`), a `FormData` holding `file` (under the file's own name) and then, when given, `thumb` (as `thumb.jpg`); it sets the handler properties `upload.onprogress`, `onload`, `onerror` and `onabort`. A 201 resolves with the parsed body; any other answer rejects with `answerFailure(status, responseText, path)`; a connection error rejects with `answerFailure(0, '', path)`; the signal aborting stops the request and rejects with `UploadCancelled`.
- `decodeImage` returns null when the browser has no way to decode the bytes (jsdom has none; Chromium cannot decode HEIC), so the file is then sent as it is. Whatever it uses to decode must give an upright picture for a photo taken with the phone turned.
- `prepareUpload`, for a file whose extension is one of the photo kinds: decode it once; when `shouldShrink` holds (longest edge over `FILE_LIMITS.shrinkMaxEdge`, or more than `FILE_LIMITS.shrinkOverBytes`) and it is not a GIF, draw it within 2400 px at quality `FILE_LIMITS.shrinkQuality` and send that as `jpegName(name)`, type `image/jpeg`, unless the picture already fitted and the drawing is no smaller; then draw the thumbnail within `FILE_LIMITS.thumbMaxEdge` at quality 0.8, then 0.6, then 0.4, taking the first within `FILE_LIMITS.thumbMaxBytes`, or none; then `close`. Every other file, a picture that cannot be decoded, and a drawing that fails, is sent as it is with no thumbnail. Redrawing is what drops a photo's embedded location.
- `useUploads`: `add` gives each file an item. A file past `room` fails at once with `TOO_MANY_FILES`, and one whose name `mayBeAttached` refuses with `FILE_KIND_REFUSED`; neither is sent or can be retried. At most `FILE_LIMITS.uploadsPerPage` items are `sending`; each is prepared once (the prepared file is kept for `retry`), refused with `FILE_TOO_LARGE` without being sent when what would be sent is over `FILE_LIMITS.maxFileBytes`, then sent with `sendFile`. When it finishes, the item is dropped and `onUploaded(fieldId, file, laterIds)` is called, `laterIds` being the field's files already handed on that were picked after it, in pick order; the pages add it with `withUploadedFile(fieldId, file, laterIds)`, which puts it in front of the first of those still listed, so files join a field in the order they were picked, whichever upload finishes first. When it fails, the item becomes `failed` with `message` `failureMessage(err)` (a session that ended reads `Your session ended. Sign in, then try again.`) and `canRetry` `mayGoThroughAgain(err)`. `onUploaded` is always the latest one the page gave. Leaving the page stops every upload in flight.
- `AttachmentInput`: a `role="group"` named `label`, described by its message when it has one. A list of the field's files: each a link named `Open <file name>` to `filePath(id)` in a new tab (`target="_blank" rel="noopener"`) holding `Thumb` and the name, then the size (`formatBytes`) and a `Remove` button named `Remove <file name>`. After them the field's upload items: the name; `Waiting to upload`, or a `<progress>` named `Uploading <file name>` with its percentage, or `notUploaded(message)`; and `Cancel` (named `Cancel <file name>`) while waiting or sending, `Try again` (named `Try again <file name>`, only when `canRetry`) and `Remove` once failed. Then `Add files`, a real button that opens a hidden `<input type="file" multiple accept={FILE_ACCEPT}>` named `Add files to <label>`, and, when `isTouchDevice()`, `Take photo`, which opens a hidden `<input type="file" accept="image/*" capture="environment">` named `Take a photo for <label>`. `Add files` is the first button in the group when the field holds no file, so it is what `focusField` finds. The room it passes to `add` is `FILE_LIMITS.maxFilesPerField` less the files held and the items waiting or sending. With `readOnly` every button says it is unavailable (`aria-disabled`, which keeps focus) and nothing changes.
- A file that finished uploading is shown from the server at once: the uploader may read their own pending file and its thumbnail (Task 8).
- Styles: the list has no bullets and wraps; `.file-thumb` is a 72 px square (`object-fit: cover`), a mark the same square with its word centred; names wrap anywhere; every button in the group is at least `var(--tap)` tall with 16 px text wherever the input is used; nothing is wider than the screen at 360 px.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/files/fakeSends.ts
// Uploads the web tests hold and release. A test file first mocks the transport:
//   vi.mock('<path to>/files/transport', async (original) => ({ ...(await original<typeof import('<path to>/files/transport')>()), sendFile: vi.fn() }));
// and then calls gateSends() in a beforeEach.
import type { AttachmentValue } from '@shortline/shared';
import { sendFile, UploadCancelled } from './transport';

export interface Send {
  path: string;
  file: File;
  thumb: Blob | null;
  signal: AbortSignal;
  progress(sent: number, total: number): void;
  finish(value: AttachmentValue): void;
  fail(err: unknown): void;
}

/** Every upload started since this was called, in order; none answers until the test says so. A cancelled one rejects as the real transport does. */
export function gateSends(): Send[] {
  const sends: Send[] = [];
  vi.mocked(sendFile).mockReset();
  vi.mocked(sendFile).mockImplementation((path, file, thumb, opts) => new Promise<AttachmentValue>((resolve, reject) => {
    sends.push({ path, file, thumb, signal: opts.signal, progress: opts.onProgress, finish: resolve, fail: reject });
    opts.signal.addEventListener('abort', () => reject(new UploadCancelled()));
  }));
  return sends;
}

/** The pending file an upload answers with: `file<n>`, named `photo<n>.jpg`. */
export const fileValue = (n: number, extra: Partial<AttachmentValue> = {}): AttachmentValue =>
  ({ id: `file${n}`, name: `photo${n}.jpg`, size: 2048, contentType: 'image/jpeg', hasThumb: true, ...extra });

/** A file as a person picks it. */
export const picked = (name: string, type = 'image/jpeg', size = 2048): File => new File([new Uint8Array(size)], name, { type });
```

```ts
// web/src/files/prepare.test.ts
import type { Decoded } from './draw';
import { fitWithin, jpegName, prepareUpload, shouldShrink } from './prepare';

const MB = 1024 * 1024;
const file = (name: string, type: string, size: number) => new File([new Uint8Array(size)], name, { type });

/** A picture as the test "decodes" it: its upright size, and how many bytes each drawing of it comes to (null: the drawing fails). */
function picture(width: number, height: number, bytesFor: (w: number, h: number, quality: number) => number | null = (w, h) => Math.round((w * h) / 10)) {
  const drawn: [number, number, number][] = [];
  const close = vi.fn();
  const decoded: Decoded = {
    width,
    height,
    toJpeg: async (w, h, quality) => {
      drawn.push([w, h, quality]);
      const n = bytesFor(w, h, quality);
      return n === null ? null : new Blob([new Uint8Array(n)], { type: 'image/jpeg' });
    },
    close,
  };
  return { drawn, close, decode: vi.fn(async (_file: Blob) => decoded as Decoded | null) };
}

test('a size is brought within a longest edge keeping its shape, and never made larger', () => {
  expect(fitWithin(4000, 3000, 2400)).toEqual({ width: 2400, height: 1800 });
  expect(fitWithin(3024, 4032, 2400)).toEqual({ width: 1800, height: 2400 });
  expect(fitWithin(2401, 2401, 2400)).toEqual({ width: 2400, height: 2400 });
  expect(fitWithin(800, 600, 2400)).toEqual({ width: 800, height: 600 });
  expect(fitWithin(4000, 3, 400)).toEqual({ width: 400, height: 1 });
});

test('a photo is shrunk when its longest edge is over 2400 px or it is over 2 MB', () => {
  expect(shouldShrink({ size: MB }, 2400, 1800)).toBe(false);
  expect(shouldShrink({ size: MB }, 2401, 100)).toBe(true);
  expect(shouldShrink({ size: MB }, 100, 2401)).toBe(true);
  expect(shouldShrink({ size: 2 * MB }, 800, 600)).toBe(false);
  expect(shouldShrink({ size: 2 * MB + 1 }, 800, 600)).toBe(true);
  expect(['photo.png', 'IMG_0042.HEIC', 'scan.final.webp', 'noextension'].map(jpegName)).toEqual(['photo.jpg', 'IMG_0042.jpg', 'scan.final.jpg', 'noextension.jpg']);
});

test('a big photo is redrawn once at 2400 px as a JPEG, with a 400 px thumbnail, and the decoded picture is let go', async () => {
  const original = file('IMG_0042.HEIC', 'image/heic', 6 * MB);
  const p = picture(4032, 3024);
  const { file: sent, thumb } = await prepareUpload(original, p.decode);
  expect([sent.name, sent.type, sent.size]).toEqual(['IMG_0042.jpg', 'image/jpeg', 432_000]);
  expect([thumb?.type, thumb?.size]).toEqual(['image/jpeg', 12_000]);
  expect(p.drawn).toEqual([[2400, 1800, 0.85], [400, 300, 0.8]]);
  expect(p.decode).toHaveBeenCalledTimes(1);
  expect(p.decode).toHaveBeenCalledWith(original);
  expect(p.close).toHaveBeenCalledTimes(1);
});

test('a small photo is sent as it is, with a thumbnail', async () => {
  const original = file('ticket.jpg', 'image/jpeg', 500 * 1024);
  const p = picture(1600, 1200);
  const { file: sent, thumb } = await prepareUpload(original, p.decode);
  expect(sent).toBe(original);
  expect(thumb?.size).toBe(12_000);
  expect(p.drawn).toEqual([[400, 300, 0.8]]);
});

test('a picture over 2 MB that already fits is redrawn at its own size, unless that would not make it smaller', async () => {
  const original = file('scan.png', 'image/png', 3 * MB);
  const smaller = picture(2000, 1500);
  const first = await prepareUpload(original, smaller.decode);
  expect([first.file.name, first.file.type, first.file.size]).toEqual(['scan.jpg', 'image/jpeg', 300_000]);
  expect(smaller.drawn[0]).toEqual([2000, 1500, 0.85]);
  const larger = picture(2000, 1500, (w) => (w === 2000 ? 4 * MB : 9000));
  const second = await prepareUpload(original, larger.decode);
  expect(second.file).toBe(original);
  expect(second.thumb?.size).toBe(9000);
});

test('a thumbnail is drawn at lower quality until it is within 100 KB, and left out when none is', async () => {
  const original = file('ticket.jpg', 'image/jpeg', 500 * 1024);
  const heavy = picture(1600, 1200, (_w, _h, quality) => ({ 0.8: 150_000, 0.6: 120_000, 0.4: 90_000 })[quality] ?? null);
  expect((await prepareUpload(original, heavy.decode)).thumb?.size).toBe(90_000);
  expect(heavy.drawn).toEqual([[400, 300, 0.8], [400, 300, 0.6], [400, 300, 0.4]]);
  const never = picture(1600, 1200, () => 200_000);
  const prepared = await prepareUpload(original, never.decode);
  expect([prepared.file, prepared.thumb]).toEqual([original, null]);
});

test('what the browser cannot decode, what cannot be drawn, and what is not a picture, is sent as it is', async () => {
  const heic = file('IMG_0042.HEIC', 'image/heic', 6 * MB);
  expect(await prepareUpload(heic, async () => null)).toEqual({ file: heic, thumb: null });
  const undrawable = picture(4032, 3024, () => null);
  const kept = await prepareUpload(heic, undrawable.decode);
  expect([kept.file, kept.thumb]).toEqual([heic, null]);
  expect(undrawable.close).toHaveBeenCalledTimes(1);
  const notPictures = [file('ticket.pdf', 'application/pdf', 3 * MB), file('notes.txt', 'text/plain', 10), file('loads.xlsx', '', 3 * MB)];
  for (const f of notPictures) {
    const p = picture(1, 1);
    expect(await prepareUpload(f, p.decode)).toEqual({ file: f, thumb: null });
    expect(p.decode).not.toHaveBeenCalled();
  }
});

test('a GIF keeps its bytes, so its animation, and still gets a thumbnail', async () => {
  const gif = file('loading.gif', 'image/gif', 3 * MB);
  const p = picture(3000, 2000);
  const { file: sent, thumb } = await prepareUpload(gif, p.decode);
  expect(sent).toBe(gif);
  expect(thumb?.size).toBe(Math.round((400 * 267) / 10));
  expect(p.drawn).toEqual([[400, 267, 0.8]]);
});

test('without a way to decode pictures, as in a test browser, every file is sent as it is', async () => {
  const photo = file('ticket.jpg', 'image/jpeg', 6 * MB);
  expect(await prepareUpload(photo)).toEqual({ file: photo, thumb: null });
});
```

```ts
// web/src/files/transport.test.ts
import { ApiFailure, onUnauthenticated } from '../api/client';
import { sendFile, UploadCancelled } from './transport';

/** Stands in for the browser's XMLHttpRequest: records what was sent and answers when the test says. */
class FakeXhr {
  static last: FakeXhr;
  upload: { onprogress: ((e: { loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  responseText = '';
  withCredentials = false;
  method = '';
  url = '';
  body: FormData | null = null;
  open(method: string, url: string) { this.method = method; this.url = url; }
  send(body: FormData) { this.body = body; FakeXhr.last = this; }
  abort() { this.onabort?.(); }
  answer(status: number, body: unknown) { this.status = status; this.responseText = typeof body === 'string' ? body : JSON.stringify(body); this.onload?.(); }
}
const realXhr = globalThis.XMLHttpRequest;
beforeEach(() => { globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest; });
afterEach(() => { globalThis.XMLHttpRequest = realXhr; });

const PATH = '/api/tables/t1/fields/f_photos/files';
const photo = new File([new Uint8Array(3000)], 'ticket.jpg', { type: 'image/jpeg' });
const thumb = new Blob([new Uint8Array(100)], { type: 'image/jpeg' });
const saved = { id: 'file1', name: 'ticket.jpg', size: 3000, contentType: 'image/jpeg', hasThumb: true };
function start(withThumb: Blob | null = thumb) {
  const progress: [number, number][] = [];
  const stop = new AbortController();
  const sent = sendFile(PATH, photo, withThumb, { onProgress: (a, b) => progress.push([a, b]), signal: stop.signal });
  return { sent, progress, stop, xhr: FakeXhr.last };
}

test('a file is posted with its thumbnail after it, with the session cookie, and its progress is reported', async () => {
  const { sent, progress, xhr } = start();
  expect([xhr.method, xhr.url, xhr.withCredentials]).toEqual(['POST', PATH, true]);
  const parts = [...xhr.body!.entries()].map(([name, value]) => [name, (value as File).name, (value as File).size]);
  expect(parts).toEqual([['file', 'ticket.jpg', 3000], ['thumb', 'thumb.jpg', 100]]);
  xhr.upload.onprogress?.({ loaded: 1500, total: 3100 });
  xhr.upload.onprogress?.({ loaded: 3100, total: 3100 });
  expect(progress).toEqual([[1500, 3100], [3100, 3100]]);
  xhr.answer(201, saved);
  await expect(sent).resolves.toEqual(saved);
  expect([...start(null).xhr.body!.keys()]).toEqual(['file']);
});

test('a refusal is the failure the API client would give, with the server\'s message', async () => {
  const large = start();
  large.xhr.answer(413, { error: { code: 'invalid', message: 'That file is larger than 25 MB' } });
  await expect(large.sent).rejects.toMatchObject({ code: 'invalid', status: 413, message: 'That file is larger than 25 MB' });
  const busy = start();
  busy.xhr.answer(503, { error: { code: 'busy', message: 'Too many uploads at once. Try again in a moment.' } });
  await expect(busy.sent).rejects.toMatchObject({ code: 'busy', status: 503 });
  const proxy = start();
  proxy.xhr.answer(502, '<html>Bad gateway</html>');
  await expect(proxy.sent).rejects.toMatchObject({ status: 502, message: 'Something went wrong. Try again.' });
  await expect(proxy.sent).rejects.toBeInstanceOf(ApiFailure);
});

test('a lost connection has status 0; a session that ended tells the listeners; Cancel rejects as cancelled', async () => {
  const lost = start();
  lost.xhr.onerror?.();
  await expect(lost.sent).rejects.toMatchObject({ status: 0, message: "Can't reach Shortline. Check your connection and try again." });
  const heard = vi.fn();
  const stopListening = onUnauthenticated(heard);
  try {
    const ended = start();
    ended.xhr.answer(401, { error: { code: 'unauthenticated', message: 'Sign in to continue' } });
    await expect(ended.sent).rejects.toMatchObject({ code: 'unauthenticated', status: 401 });
    expect(heard).toHaveBeenCalledTimes(1);
  } finally {
    stopListening();
  }
  const cancelled = start();
  cancelled.stop.abort();
  await expect(cancelled.sent).rejects.toBeInstanceOf(UploadCancelled);
});
```

```tsx
// web/src/files/AttachmentInput.test.tsx
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AttachmentValue } from '@shortline/shared';
import { ApiFailure } from '../api/client';
import { field } from '../tables/fixtures';
import { AttachmentInput } from './AttachmentInput';
import { fileValue, gateSends, picked, type Send } from './fakeSends';
import { useUploads } from './useUploads';

vi.mock('./transport', async (original) => ({ ...(await original<typeof import('./transport')>()), sendFile: vi.fn() }));

let sends: Send[];
beforeEach(() => { sends = gateSends(); });

const photos = field('f_photos', 't1', 'Photos', 'attachment', null, 2);
const BUSY = 'Too many uploads at once. Try again in a moment.';

function Field({ start = [], readOnly = false }: { start?: AttachmentValue[]; readOnly?: boolean }) {
  const [value, setValue] = useState(start);
  const uploads = useUploads('t1', (_fieldId, file) => setValue((list) => [...list, file]));
  return (
    <>
      <AttachmentInput field={photos} label="Photos" value={value} uploads={uploads} error={undefined} readOnly={readOnly} onChange={setValue} />
      <output aria-label="Running">{String(uploads.running)}</output>
      <button type="button" onClick={uploads.clear}>Next entry</button>
    </>
  );
}
const group = () => screen.getByRole('group', { name: 'Photos' });
const pick = (user: ReturnType<typeof userEvent.setup>, ...files: File[]) => user.upload(screen.getByLabelText('Add files to Photos'), files);
/** The names of the files listed as attached or uploaded, in order. */
const listed = () => within(group()).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));

test('picked files upload two at a time, show their progress, and join the list as each finishes', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.pdf', 'application/pdf'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends.map((s) => [s.path, s.file.name])).toEqual([['/api/tables/t1/fields/f_photos/files', 'a.jpg'], ['/api/tables/t1/fields/f_photos/files', 'b.jpg']]);
  expect(within(group()).getByText('Waiting to upload')).toBeInTheDocument();
  expect(screen.getByLabelText('Running')).toHaveTextContent('true');
  sends[0]!.progress(900, 2000);
  const bar = await within(group()).findByRole('progressbar', { name: 'Uploading a.jpg' });
  await vi.waitFor(() => expect(bar).toHaveAttribute('value', '900'));
  expect(within(group()).getByText('45%')).toBeInTheDocument();
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  expect(sends[2]!.file.name).toBe('c.pdf');
  expect(listed()).toEqual(['Open a.jpg']);
  sends[1]!.finish(fileValue(2, { name: 'b.jpg', hasThumb: false }));
  sends[2]!.finish(fileValue(3, { name: 'c.pdf', contentType: 'application/pdf', hasThumb: false, size: 2_516_582 }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg', 'Open b.jpg', 'Open c.pdf']));
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
  // A file with a thumbnail shows it; one without shows what kind it is; each opens in a new tab and says its size.
  const first = within(group()).getByRole('link', { name: 'Open a.jpg' });
  expect([first.getAttribute('href'), first.getAttribute('target'), first.querySelector('img')?.getAttribute('src')])
    .toEqual(['/api/files/file1', '_blank', '/api/files/file1/thumb']);
  expect(within(group()).getByRole('link', { name: 'Open b.jpg' })).toHaveTextContent('Photo');
  expect(within(group()).getByRole('link', { name: 'Open c.pdf' })).toHaveTextContent('PDF');
  expect(group()).toHaveTextContent('2.4 MB');
});

test('a failed upload stays in the list and Try again sends the same file', async () => {
  render(<Field start={[fileValue(9, { name: 'kept.jpg' })]} />);
  const user = userEvent.setup();
  const photo = picked('ticket.jpg', 'image/jpeg', 20 * 1024);
  await pick(user, photo);
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.progress(19_456, 20_480);
  expect(await within(group()).findByText('95%')).toBeInTheDocument();
  sends[0]!.fail(new ApiFailure('invalid', "Can't reach Shortline. Check your connection and try again."));
  expect(await within(group()).findByText("Not uploaded. Can't reach Shortline. Check your connection and try again.")).toBeInTheDocument();
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
  expect(listed()).toEqual(['Open kept.jpg']);
  await user.click(within(group()).getByRole('button', { name: 'Try again ticket.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[1]!.file).toBe(sends[0]!.file);
  expect(within(group()).queryByText(/Not uploaded/)).not.toBeInTheDocument();
  sends[1]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open kept.jpg', 'Open ticket.jpg']));
  expect(sends).toHaveLength(2);
});

test('a busy answer and a session that ended can be tried again; a refusal the server would repeat offers only Remove', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  sends[1]!.fail(new ApiFailure('unauthenticated', 'Sign in to continue', undefined, 401));
  expect(await within(group()).findByText(`Not uploaded. ${BUSY}`)).toBeInTheDocument();
  expect(await within(group()).findByText('Not uploaded. Your session ended. Sign in, then try again.')).toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Try again a.jpg' })).toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Try again b.jpg' })).toBeInTheDocument();
  await user.click(within(group()).getByRole('button', { name: 'Remove a.jpg' }));
  await user.click(within(group()).getByRole('button', { name: 'Remove b.jpg' }));
  expect(within(group()).queryByText(/Not uploaded/)).not.toBeInTheDocument();
  await pick(user, picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.fail(new ApiFailure('invalid', "That kind of file can't be attached", undefined, 422));
  expect(await within(group()).findByText("Not uploaded. That kind of file can't be attached")).toBeInTheDocument();
  expect(within(group()).queryByRole('button', { name: 'Try again c.jpg' })).not.toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Remove c.jpg' })).toBeInTheDocument();
});

test('Cancel stops an upload and drops it, and the next one waiting starts', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  await user.click(within(group()).getByRole('button', { name: 'Cancel a.jpg' }));
  expect(sends[0]!.signal.aborted).toBe(true);
  expect(within(group()).queryByText('a.jpg')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  await user.click(within(group()).getByRole('button', { name: 'Cancel c.jpg' }));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open b.jpg']));
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
});

test('a kind that cannot be attached, a file over 25 MB and a file past the twentieth are refused without being sent', async () => {
  const nineteen = Array.from({ length: 19 }, (_, i) => fileValue(i + 1));
  render(<Field start={nineteen} />);
  const user = userEvent.setup({ applyAccept: false });
  await pick(user, picked('setup.exe', 'application/octet-stream'));
  expect(await within(group()).findByText("Not uploaded. That kind of file can't be attached")).toBeInTheDocument();
  await pick(user, picked('survey.pdf', 'application/pdf', 26_214_401));
  expect(await within(group()).findByText('Not uploaded. That file is larger than 25 MB')).toBeInTheDocument();
  expect(sends).toHaveLength(0);
  for (const name of ['setup.exe', 'survey.pdf']) {
    expect(within(group()).queryByRole('button', { name: `Try again ${name}` })).not.toBeInTheDocument();
    await user.click(within(group()).getByRole('button', { name: `Remove ${name}` }));
  }
  await pick(user, picked('twentieth.jpg'), picked('one-too-many.jpg'));
  expect(await within(group()).findByText('Not uploaded. A field can hold up to 20 files')).toBeInTheDocument();
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(sends[0]!.file.name).toBe('twentieth.jpg');
});

test('Remove takes a file off the list; while a save is out nothing changes; a new entry starts with no uploads', async () => {
  const start = [fileValue(1), fileValue(2)];
  const { rerender } = render(<Field start={start} />);
  const user = userEvent.setup();
  await user.click(within(group()).getByRole('button', { name: 'Remove photo1.jpg' }));
  expect(listed()).toEqual(['Open photo2.jpg']);
  await pick(user, picked('late.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await within(group()).findByText(`Not uploaded. ${BUSY}`);
  rerender(<Field start={start} readOnly />);
  for (const name of ['Remove photo2.jpg', 'Try again late.jpg', 'Remove late.jpg', 'Add files']) {
    const button = within(group()).getByRole('button', { name });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
  }
  await pick(user, picked('ignored.jpg'));
  expect(listed()).toEqual(['Open photo2.jpg']);
  expect(within(group()).getByText(`Not uploaded. ${BUSY}`)).toBeInTheDocument();
  expect(sends).toHaveLength(1);
  rerender(<Field start={start} />);
  await user.click(screen.getByRole('button', { name: 'Next entry' }));
  expect(within(group()).queryByText(/Not uploaded/)).not.toBeInTheDocument();
});

test('Take photo is offered on a touch device, and asks for the camera', async () => {
  const had = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
  render(<Field />);
  expect(within(group()).getByRole('button', { name: 'Add files' })).toBeInTheDocument();
  expect(within(group()).queryByRole('button', { name: 'Take photo' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Add files to Photos')).toHaveAttribute('multiple');
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
  try {
    render(<Field />);
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    const camera = screen.getByLabelText('Take a photo for Photos');
    expect([camera.getAttribute('accept'), camera.getAttribute('capture')]).toEqual(['image/*', 'environment']);
    await userEvent.setup().upload(camera, picked('IMG_0042.jpg'));
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]!.file.name).toBe('IMG_0042.jpg');
  } finally {
    if (had) Object.defineProperty(navigator, 'maxTouchPoints', had);
    else delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
  }
});
```

`userEvent.setup({ applyAccept: false })` in the fifth test lets a file the picker would not offer through, as a person can still choose one by switching the picker to all files.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- src/files`
Expected: FAIL, cannot find module `./prepare`, `./transport`, `./AttachmentInput`.

- [ ] **Step 3: Write `answerFailure`, the paths, the transport, the seam, the picture rules, the uploads hook, the input and its styles**

- [ ] **Step 4: Run the web suite, the type check and the browser tests**

Run: `npm test -w web && npm run typecheck -w web && npm run e2e`
Expected: PASS, including `web/src/api/client.test.ts` unchanged and every smoke test: `api`, which every page calls, fails exactly as before.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an attachment input that shrinks photos, uploads with progress, and can cancel and try again"
```

---

### Task 12: Files on the form pages, the new-record page and the record page

**Files:**
- Modify: `web/src/forms/FormFields.tsx` (`FormFieldsProps.uploads`, the attachment line), `web/src/forms/FormEntry.tsx`, `web/src/forms/FormEdit.tsx`, `web/src/tables/RecordPage.tsx` (`RecordForm`), `web/src/tables/fixtures.ts` (`jobs`, `job`), `web/src/styles.css` (`.uploads-hold`)
- Test: `web/src/forms/FormEntry.test.tsx`, `web/src/forms/FormEdit.test.tsx`, `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Consumes: `AttachmentInput`, `useUploads`, `Uploads`, `WAIT_FOR_UPLOADS` (Task 11); `filesOf`, `isFilesValue`, `toWire`, `sameValue` (Task 1); `useFormSave(form, table, { record })`, `useSaveFailure`, `SaveAlert`, `useLeaveGuard(dirty, question?)` and `changedSince(inputIds, values, start)`, `focusField(fieldId, scroll)`, as they are; `gateSends`, `fileValue`, `picked` (Task 11); `ticketView` (Task 10).
- Produces:

```ts
// forms/FormFields.tsx
export interface FormFieldsProps { /* … as it is … */ uploads: Uploads }      // the page's uploads; an attachment line adds to them
// tables/fixtures.ts
export const jobs: TableDef;                                                  // 't8', 'Jobs': f_jtitle (Title, text), f_photos (Photos, attachment)
export function job(n: number, files?: AttachmentValue[]): RecordDto;         // record `j<n>`, named `Job <n>`
```

- `FormFields` draws an attachment field's line as its head (name and `Required`) above `AttachmentInput`, with the field's files from `filesOf(values[field.id])`, the page's `uploads`, the field's message and `readOnly`.
- Each page that saves a record (`FormEntry`, `FormEdit`, `RecordForm`) owns one `useUploads(table.id, …)`. When an upload finishes, the page appends the file to that field's value with a functional state update (two uploads finishing together both land), marks the field as changed as its own `change` or `edit` does, and clears that field's message.
- Held: while `uploads.running`, the page's `Save` (and `Save and add another`) are disabled, a save started any other way (Enter in a text box) sends nothing, and `<p role="status" className="hint uploads-hold">` beside the buttons reads `WAIT_FOR_UPLOADS`; it is empty otherwise. A failed upload does not hold anything. On `FormEdit` the status line comes after `Save`, which stays the element right after the alert.
- Sent: a list of files travels as its ids through `toWire`. A new entry sends an attachment field only when it holds a file; `FormEdit` and the record page send it when it differs from the saved record's (`sameValue`), which is how removing every file is sent as `[]`.
- Kept: nothing about the files changes on a failed save, so `Try again` sends the same ids and uploads nothing again. A message under the field (`This field is required`, `That file is no longer available. Add it again.`) is the group's description, and focus goes to the field's first button.
- Leaving: the page is dirty when its values differ from what it started with, as now, or when `uploads.items` is not empty. After `Save and add another` succeeds the page calls `uploads.clear()`, and the next entry's attachment fields start empty (they have no default and are never kept).
- While a save is out the attachment input is `readOnly`, like every other input.
- The new-record page is `FormEntry` over the default form, so it gains all of this with no change of its own. `RecordForm` draws an attachment field as its caption above `AttachmentInput`, between its other fields in position order.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/tables/fixtures.ts (added; AttachmentValue joins the type imports from '@shortline/shared')
/** Jobs: a title and a Photos attachment field. */
export const jobs: TableDef = {
  id: 't8',
  appId: 'app1',
  name: 'Jobs',
  labelFieldId: null,
  fields: [field('f_jtitle', 't8', 'Title', 'text', null, 0), field('f_photos', 't8', 'Photos', 'attachment', null, 1)],
};

/** A job record `j<n>` holding these files. */
export function job(n: number, files: AttachmentValue[] = []): RecordDto {
  return { id: `j${n}`, version: 1, values: { f_jtitle: `Job ${n}`, f_photos: files }, label: `Job ${n}`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' };
}
```

Each of the three test files below gains, under its imports, the mock of the transport and the gate, and these imports: `{ fileValue, gateSends, picked, type Send } from '../files/fakeSends'`, and in `FormEntry.test.tsx` also `{ ApiFailure } from '../api/client'`; `ticketView` joins the names imported from `./fixtures` in the two form test files, and `job` and `jobs` those imported from `./fixtures` in `RecordPage.test.tsx`.

```tsx
vi.mock('../files/transport', async (original) => ({ ...(await original<typeof import('../files/transport')>()), sendFile: vi.fn() }));

let sends: Send[];
beforeEach(() => { sends = gateSends(); });
```

```tsx
// web/src/forms/FormEntry.test.tsx (added; base, BUSY, bodies, calls and fillLoad are the helpers this file already has)
const ticketBase = { ...base, 'GET /api/forms/fm3': { body: ticketView } };
const UPLOADS_BUSY = 'Too many uploads at once. Try again in a moment.';
const addFiles = (user: ReturnType<typeof userEvent.setup>, label: string, ...files: File[]) => user.upload(screen.getByLabelText(`Add files to ${label}`), files);
/** Whether closing the tab now would be asked about. */
function leavingAsks(): boolean {
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  return closing.defaultPrevented;
}

test('Save waits for the uploads, and a failed upload does not block it; the files that finished are sent as their ids', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'), picked('second.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[0]!.path).toBe('/api/tables/t12/fields/f_scale/files');
  const save = screen.getByRole('button', { name: 'Save' });
  const another = screen.getByRole('button', { name: 'Save and add another' });
  expect([save, another].map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true]);
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  fireEvent.submit(document.querySelector('.form-fill')!);
  expect(calls('POST')).toHaveLength(0);
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  sends[1]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await vi.waitFor(() => expect(save).toBeEnabled());
  expect(another).toBeEnabled();
  expect(screen.queryByText('Wait for the uploads to finish')).not.toBeInTheDocument();
  expect(screen.getByText(`Not uploaded. ${UPLOADS_BUSY}`)).toBeInTheDocument();
  await user.click(save);
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')).toEqual([{ values: { f_unit: '1', f_truck: '5', f_ticket: 'T-101', f_gross: 80000, f_tare: 30000, f_scale: ['file1'] } }]);
});

test('a required attachment field left empty is refused under its input, and the cursor goes to Add files', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { f_scale: 'This field is required' } } } } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  const ticket = screen.getByRole('group', { name: 'Scale ticket' });
  expect(within(document.querySelector<HTMLElement>('.form-fill [data-field-id="f_scale"]')!).getByText('Required')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(ticket).toHaveAccessibleDescription('This field is required'));
  expect(within(ticket).getByRole('button', { name: 'Add files' })).toHaveFocus();
  expect(bodies('POST')[0].values).not.toHaveProperty('f_scale');
});

test('a failed save keeps the uploaded files, and Try again sends them again without uploading anything twice', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 503, body: { error: { code: 'busy', message: BUSY } } } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(screen.getByRole('link', { name: 'Open ticket.jpg' })).toBeInTheDocument();
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 }, 'GET /api/tables/t12/records/l1': { body: saved1 } });
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(bodies('POST')[0].values.f_scale).toEqual(['file1']);
  expect(bodies('POST')[1]).toEqual(bodies('POST')[0]);
  expect(sends).toHaveLength(1);
});

test('Save and add another starts the next entry with no files and nothing left of a failed upload', async () => {
  mockApi({ ...ticketBase, 'POST /api/forms/fm3/records': { status: 201, body: saved1 } });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await fillLoad(user);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'), picked('second.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  sends[1]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await screen.findByText(`Not uploaded. ${UPLOADS_BUSY}`);
  await user.click(screen.getByRole('button', { name: 'Save and add another' }));
  expect(await screen.findByText('Saved T-101')).toBeInTheDocument();
  const ticket = screen.getByRole('group', { name: 'Scale ticket' });
  expect(within(ticket).queryAllByRole('link')).toEqual([]);
  expect(within(ticket).queryByText(/Not uploaded/)).not.toBeInTheDocument();
  expect(bodies('POST')[0].values.f_scale).toEqual(['file1']);
  expect(within(screen.getByRole('group', { name: 'Farm unit' })).getByRole('link', { name: 'North 40' })).toBeInTheDocument();
  expect(leavingAsks()).toBe(false);
});

test('a file added counts as typed for the leave question while it uploads, after it failed, and once it is uploaded', async () => {
  mockApi(ticketBase);
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  expect(leavingAsks()).toBe(false);
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  await vi.waitFor(() => expect(leavingAsks()).toBe(true));
  sends[0]!.fail(new ApiFailure('busy', UPLOADS_BUSY, undefined, 503));
  await screen.findByText(/Not uploaded/);
  expect(leavingAsks()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Try again ticket.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  expect(leavingAsks()).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Remove ticket.jpg' }));
  await vi.waitFor(() => expect(leavingAsks()).toBe(false));
});

test('the attachment input takes no change while a save is out', async () => {
  const gate = { release: () => {} };
  fetchMock.mockResponse(async (req) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/me') return JSON.stringify(owner);
    if (url.pathname === '/api/forms/fm3') return JSON.stringify(ticketView);
    if (req.method === 'POST') {
      await new Promise<void>((resolve) => { gate.release = resolve; });
      return { status: 503, body: JSON.stringify({ error: { code: 'busy', message: BUSY } }) };
    }
    return { status: 404, body: '{}' };
  });
  renderApp(<App />, '/forms/fm3');
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Load with ticket' });
  await addFiles(user, 'Scale ticket', picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await screen.findByRole('link', { name: 'Open ticket.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled());
  const remove = screen.getByRole('button', { name: 'Remove ticket.jpg' });
  expect(remove).toHaveAttribute('aria-disabled', 'true');
  await user.click(remove);
  await addFiles(user, 'Scale ticket', picked('late.jpg'));
  expect(screen.getByRole('link', { name: 'Open ticket.jpg' })).toBeInTheDocument();
  expect(sends).toHaveLength(1);
  gate.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(`Not saved. ${BUSY}`);
  expect(screen.getByRole('link', { name: 'Open ticket.jpg' })).toBeInTheDocument();
});
```

```tsx
// web/src/forms/FormEdit.test.tsx (added; base and patches are the helpers this file already has)
test('a record through a form shows its files; removing one and adding one sends the ids that are left and the new one', async () => {
  const [ticket, back, added] = [fileValue(1, { name: 'ticket.jpg' }), fileValue(2, { name: 'back.jpg' }), fileValue(3, { name: 'new.jpg' })];
  const after = { ...load(1, { ...saved1.values, f_scale: [back, added] }), version: 2 };
  mockApi({ ...base, 'GET /api/forms/fm3': { body: ticketView }, 'GET /api/tables/t12/records/l1': { body: load(1, { ...saved1.values, f_scale: [ticket, back] }) },
    'PATCH /api/forms/fm3/records/l1': { body: after } });
  renderApp(<App />, '/forms/fm3/records/l1');
  const user = userEvent.setup();
  const files = () => within(screen.getByRole('group', { name: 'Scale ticket' })).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));
  await screen.findByRole('group', { name: 'Scale ticket' });
  expect(files()).toEqual(['Open ticket.jpg', 'Open back.jpg']);
  await user.click(screen.getByRole('button', { name: 'Remove ticket.jpg' }));
  await user.upload(screen.getByLabelText('Add files to Scale ticket'), picked('new.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  sends[0]!.finish(added);
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved')).toBeInTheDocument();
  expect(patches()).toEqual([['/api/forms/fm3/records/l1', { version: 1, values: { f_scale: ['file2', 'file3'] } }]]);
  expect(files()).toEqual(['Open back.jpg', 'Open new.jpg']);
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added; calls is the helper this file already has)
const jobBase = {
  'GET /api/me': { body: owner },
  'GET /api/apps/app1/tables': { body: [jobs] },
  'GET /api/tables/t8': { body: jobs },
  'GET /api/tables/t8/records': { body: { items: [job(1, [fileValue(1)])], nextCursor: null } },
  'GET /api/tables/t8/forms': { body: [{ id: 'default', tableId: 't8', name: 'All fields' }] },
  'GET /api/tables/t8/records/j1': { body: job(1, [fileValue(1)]) },
};

test('a record page shows its files; two photos and a PDF are added, and Save sends every id once the uploads are done', async () => {
  mockApi({ ...jobBase, 'PATCH /api/tables/t8/records/j1': { body: { ...job(1, [fileValue(1), fileValue(2), fileValue(3), fileValue(4)]), version: 2 } } });
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  const photos = await screen.findByRole('group', { name: 'Photos' });
  expect(within(photos).getByRole('link', { name: 'Open photo1.jpg' })).toHaveAttribute('href', '/api/files/file1');
  await user.upload(screen.getByLabelText('Add files to Photos'), [picked('left.jpg'), picked('right.jpg'), picked('invoice.pdf', 'application/pdf')]);
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[0]!.path).toBe('/api/tables/t8/fields/f_photos/files');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByText('Wait for the uploads to finish')).toBeInTheDocument();
  sends[0]!.finish(fileValue(2, { name: 'left.jpg' }));
  sends[1]!.finish(fileValue(3, { name: 'right.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.finish(fileValue(4, { name: 'invoice.pdf', contentType: 'application/pdf', hasThumb: false }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  expect(within(photos).getByRole('link', { name: 'Open invoice.pdf' })).toHaveTextContent('PDF');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('heading', { name: /Jobs/ });
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([{ version: 1, values: { f_photos: ['file1', 'file2', 'file3', 'file4'] } }]);
});

test('removing a file and saving sends the ids that are left; a file the server no longer has is said under the field and nothing added is lost', async () => {
  mockApi({ ...jobBase, 'GET /api/tables/t8/records/j1': { body: job(1, [fileValue(1), fileValue(2)]) },
    'PATCH /api/tables/t8/records/j1': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
      fields: { f_photos: 'That file is no longer available. Add it again.' } } } } });
  renderApp(<App />, '/tables/t8/records/j1');
  const user = userEvent.setup();
  const photos = await screen.findByRole('group', { name: 'Photos' });
  await user.click(within(photos).getByRole('button', { name: 'Remove photo1.jpg' }));
  await user.upload(screen.getByLabelText('Add files to Photos'), picked('late.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(3, { name: 'late.jpg' }));
  await within(photos).findByRole('link', { name: 'Open late.jpg' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(photos).toHaveAccessibleDescription('That file is no longer available. Add it again.'));
  expect(calls('PATCH').map((c) => JSON.parse(String(c[1]?.body)))).toEqual([{ version: 1, values: { f_photos: ['file2', 'file3'] } }]);
  expect(within(photos).getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual(['Open photo2.jpg', 'Open late.jpg']);
  // Leaving now would lose the file that was added, so it is asked about.
  const closing = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(closing);
  expect(closing.defaultPrevented).toBe(true);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- FormEntry FormEdit RecordPage`
Expected: FAIL, there is no group named `Scale ticket` or `Photos`: an attachment field is drawn as a text box.

- [ ] **Step 3: Draw the attachment line, give the three pages their uploads, and add the fixtures and the style**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every existing form and record page test (the save alert is still right above `Save`; a page with no attachment field never shows the status line's text), and every smoke test in all three projects.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: add, see and remove files on the form pages and the record page, with Save waiting for uploads"
```

---

### Task 13: Attachment fields on the table page: the Attachment kind, the grid cell and the delete questions

**Files:**
- Create: `web/src/files/AttachmentCell.tsx`
- Modify: `web/src/tables/AddFieldDialog.tsx` (`KINDS`), `web/src/tables/RecordGrid.tsx` (the cell and the column head), `web/src/tables/Dialogs.tsx` (`deleteQuestion`, `deleteWithFilesQuestion`), `web/src/tables/FieldMenu.tsx`, `web/src/tables/TablePage.tsx`, `web/src/tables/FormulaEditor.tsx` (the fields offered), `web/src/styles.css`
- Modify (expectations change): `web/src/tables/AddFieldDialog.test.tsx` (`the kinds are the five named ones and Required is hidden for a checkbox` becomes `the kinds are the six named ones …` and its list ends with `'Attachment'`; the two lists in `the new kinds are not offered while the tables load or when they fail to load` end with `'Attachment'`; the list in `Formula: Save waits for a formula with no problems, and sends the text` becomes `['Text', 'Number', 'Date', 'Checkbox', 'Choice list', 'Attachment', 'Link to another table', 'Lookup', 'Formula']`)
- Test: `web/src/tables/AddFieldDialog.test.tsx`, `web/src/tables/RecordGrid.test.tsx`, `web/src/tables/FieldMenu.test.tsx`, `web/src/tables/TablePage.test.tsx`

**Interfaces:**
- Consumes: `GET /api/tables/:tableId/files/count` (Task 3); `fetchFileCounts`, `fileCountsKey`, `Thumb` (Task 11); `filesCountText`, `attachedFilesText` (Task 1); `filesOf`; `jobs`, `job` (Task 12); `fileValue` (Task 11); `ConfirmDialog`, `Modal`.
- Produces:

```tsx
// files/AttachmentCell.tsx
export function AttachmentCell(props: { files: AttachmentValue[]; to: string | null; label: string });
// tables/Dialogs.tsx
export const deleteQuestion: (name: string, files?: number) => string;
//   `Delete "<name>"? This can't be undone.`, and with files: `Delete "<name>" and <attachedFilesText(files)>? This can't be undone.`
export const deleteWithFilesQuestion: (name: string) => string;
//   `Delete "<name>" and its attached files? This can't be undone.`, for when the files could not be counted
```

- Add field: the kind `Attachment` comes after `Choice list`. It has no settings; `Required` is offered; the request is `{ name, type: 'attachment', required }`.
- Grid: an attachment field's cell is `AttachmentCell`. With no files it is empty. Otherwise it shows `Thumb` for the first two files (40 px squares here) and `filesCountText`; on a desktop it is a link named `<field name> for record <n>: <count>` to the record's page, and on a phone it has no link of its own, since a tap on the row already opens the record. It never holds an editor and sends nothing. The column's head shows the field's name without a sort button, and keeps its field menu.
- Delete questions: when the delete question for an attachment field opens, the field menu fetches the table's counts (`useQuery` on `fileCountsKey`, enabled only then, never served from an earlier answer). Until the answer it shows a dialog titled `Delete <field name>` saying `Counting attached files...` with `Cancel`; then the question is `deleteQuestion(<field name>, <the field's count>)`, or `deleteWithFilesQuestion(<field name>)` when the count could not be had. The table page does the same with the table's total when the table has an attachment field. A field of any other type, and a table with no attachment field, are asked about exactly as before and nothing is counted.
- The formula editor does not offer attachment fields among the fields to insert; a formula typed to use one is refused by the shared check with `attachmentInFormula`. The lookup and rollup pickers already leave it out, through the shared rules of Task 1; the field menu already offers it neither `Use as record name` nor `Edit choices`.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/AddFieldDialog.test.tsx (added)
test('an attachment field is added by its name alone, and may be required', async () => {
  const made = { id: 'f9', tableId: 't1', name: 'Photos', type: 'attachment', required: true, position: 2, options: null, config: null };
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [equipment] }, 'POST /api/tables/t1/fields': { status: 201, body: made } });
  const onClose = open();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Photos');
  await user.selectOptions(screen.getByLabelText('Kind'), 'Attachment');
  expect(screen.queryByLabelText('Choices (one per line)')).not.toBeInTheDocument();
  await user.click(screen.getByLabelText('Required'));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(postedBody()).toEqual({ name: 'Photos', type: 'attachment', required: true });
});
```

```tsx
// web/src/tables/RecordGrid.test.tsx (added; job and jobs join the names imported from './fixtures'; import { fileValue } from '../files/fakeSends')
const jobList = { 'GET /api/me': { body: owner }, 'GET /api/tables/t8/records': { body: { items: [
  job(1, [fileValue(1), fileValue(2, { name: 'invoice.pdf', contentType: 'application/pdf', hasThumb: false }), fileValue(3)]), job(2), job(3, [fileValue(4)])], nextCursor: null } } };

test('an attachment cell shows the first two files and the count, opens the record, and is neither edited nor sorted by', async () => {
  mockApi(jobList);
  renderApp(<RecordGrid table={jobs} />);
  const cell = await screen.findByRole('link', { name: 'Photos for record 1: 3 files' });
  expect(cell).toHaveAttribute('href', '/tables/t8/records/j1');
  expect([...cell.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual(['/api/files/file1/thumb']);
  expect(cell).toHaveTextContent('PDF');
  expect(cell).toHaveTextContent('3 files');
  expect(screen.getByRole('link', { name: 'Photos for record 3: 1 file' })).toHaveAttribute('href', '/tables/t8/records/j3');
  expect(screen.queryByRole('link', { name: /Photos for record 2/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Photos for record 1')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Title for record 1')).toHaveValue('Job 1');
  expect(screen.queryByRole('button', { name: 'Sort by Photos' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sort by Title' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Field options for Photos' })).toBeInTheDocument();
  expect(fetchMock.mock.calls.filter((c) => c[1]?.method && c[1].method !== 'GET')).toEqual([]);
});

describe('attachments on a phone', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  test('the cell shows the files and the count with no link of its own: the row opens the record', async () => {
    mockApi(jobList);
    renderApp(<RecordGrid table={jobs} />);
    const row = (await screen.findByRole('link', { name: 'Open record 1' })).closest('tr')!;
    expect(within(row).getAllByRole('link')).toHaveLength(1);
    expect(row).toHaveTextContent('3 files');
    expect(row.querySelectorAll('img')).toHaveLength(1);
  });
});
```

```tsx
// web/src/tables/FieldMenu.test.tsx (added; jobs joins the names imported from './fixtures')
const photosField = jobs.fields[1]!;
async function openDelete(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  await user.click(screen.getByRole('button', { name: 'Delete field' }));
}

test('deleting an attachment field says how many attached files go with it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 17, byField: { f_photos: 14, f_other: 3 } } },
    'DELETE /api/fields/f_photos': { status: 204 } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Photos" and 14 attached files? This can\'t be undone.');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'DELETE' && String(c[0]) === '/api/fields/f_photos')).toBe(true));
});

test('one attached file is said as one; none leaves the question as it was; a count that cannot be had still warns', async () => {
  const user = userEvent.setup();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 1, byField: { f_photos: 1 } } } });
  const first = renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and 1 attached file? This can\'t be undone.');
  first.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { body: { total: 0, byField: {} } } });
  const second = renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos"? This can\'t be undone.');
  second.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8/files/count': { status: 503, body: { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } } } });
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await openDelete(user);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('Delete "Photos" and its attached files? This can\'t be undone.');
});

test('an attachment field offers Required, and neither the record name nor a formula takes it', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={photosField} table={jobs} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Photos' }));
  expect(screen.getByRole('button', { name: 'Required' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Use as record name' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Edit choices' })).not.toBeInTheDocument();
});
```

```tsx
// web/src/tables/TablePage.test.tsx (added; job and jobs join the names imported from './fixtures')
test('deleting a table that holds files says how many attached files go with it', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t8': { body: jobs }, 'GET /api/tables/t8/records': { body: { items: [job(1)], nextCursor: null } },
    'GET /api/tables/t8/forms': { body: [{ id: 'default', tableId: 't8', name: 'All fields' }] },
    'GET /api/tables/t8/files/count': { body: { total: 14, byField: { f_photos: 14 } } }, 'DELETE /api/tables/t8': { status: 204 } });
  renderApp(<App />, '/tables/t8');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete table' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('Delete "Jobs" and 14 attached files? This can\'t be undone.');
  expect(calls('DELETE')).toHaveLength(0);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
});

test('a table with no attachment field is asked about as before, without counting', async () => {
  mockApi(base);
  renderApp(<App />, '/tables/t1');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Delete table' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete "Tractors"? This can\'t be undone.');
  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/files/count'))).toBe(false);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- AddFieldDialog RecordGrid FieldMenu TablePage`
Expected: FAIL, there is no `Attachment` kind; the cell is a text box; the delete questions count nothing.

- [ ] **Step 3: Add the kind, the cell, the column head, the two questions and the formula editor's filter; change the listed expectations**

- [ ] **Step 4: Run every suite, the type checks and the browser tests**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: add attachment fields from the table page, show their files in the grid, and count them before a delete"
```

---
### Task 14: End to end, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts`, `e2e/urls.ts` (`filesDir`), `e2e/playwright.config.ts` (the API's `FILES_DIR`), `e2e/reset-db.ts` (empties that directory), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route from Tasks 10 to 13; the helpers `signUpAndOpenShop`, `newTable`, `addField`, `press`, `openRecord`, `shot`, `expectNoSidewaysScroll`, `isPhone` already in `smoke.spec.ts`; the page guard as it is.
- Produces:
  - `e2e/urls.ts`: `export function filesDir(): string`, `join(tmpdir(), 'shortline-e2e-files')`. `playwright.config.ts` passes it to the API as `FILES_DIR`; `reset-db.ts` removes it (`rm(filesDir(), { recursive: true, force: true })`) before the API starts, so each run begins with no files.
  - `README.md`:
    - under "What it does", after the forms paragraph: A table can also have attachment fields, which hold up to 20 files each on a record: photos (JPEG, PNG, WebP, GIF, HEIC), PDFs, plain text and CSV, and Word and Excel files, up to 25 MB each. Files are added on a form or a record page with `Add files`, or on a phone with `Take photo`; a photo is shrunk in the browser to 2400 px before it is sent, and each file shows its progress and can be cancelled or tried again. The grid shows the first two files of a field and how many there are. The server decides what a file is from its bytes, refuses kinds that could run in a browser, and serves files only to people who may see their record. Deleting a record, a field or a table deletes its files.
    - in the settings table: `FILES_DIR` (`./data/files` with `SHORTLINE_DEV=1`; required otherwise) and `ACCOUNT_FILE_QUOTA_BYTES` (`5368709120`), and after the table: Attached files are kept in the directory `FILES_DIR` names, one folder per account. The API refuses to start when it cannot create or write that directory. Back it up together with the database: a database restored without its files has records whose files cannot be opened, and files restored without their database are never shown. `ACCOUNT_FILE_QUOTA_BYTES` is the most bytes of files one account may hold; an upload past it answers "This account's file storage is full".
    - in "Test": the counts become eight tests in `desktop` and nine in each phone project (six app tests in every project, a seventh in the two phone projects only, and the two checks of the error guard); after the sentence on the fifth test: The sixth attaches files: a load entry form that requires a photo of the scale ticket refuses to save without one and refuses a web page named as a photo; a photo taken with the phone turned is shrunk, shown upright with its thumbnail, tried again after one failed upload, saved, opened from the record and removed; two pictures and a PDF are attached to a work order, and deleting the record removes them. The sentence on the phone-only test says "A seventh". Add: The API keeps the run's files in `shortline-e2e-files` under the system's temporary directory, emptied before each run.
    - in "Where things are": `shared/src/files.ts` holds the limits and rules for attached files; `server/src/files/` stores, checks, serves and sweeps them; `web/src/files/` has the attachment input and the upload code.
  - `docs/notes/stage-1-carryover.md`: remove the section "Stage 3b (attachments)" (both items are done). Add a heading "Attachments, later" with: range requests and video; an in-page viewer with zoom; uploading from the grid; an "original size" switch for photos; drag and drop; counting files in rollups or formulas; reordering a field's files (they keep the order they were attached in); a file removed from the list before it was ever saved stays on the server, counted toward the quota, until the sweep takes it up to 24 hours later (a route to give a pending file up at once would close that); a photo small enough to be sent as it is (2400 px or less and 2 MB or less) keeps its embedded location, since only redrawing drops it; a HEIC photo on a browser that cannot decode it is sent as it is and shows the `Photo` mark in place of a thumbnail. Under "Stage 4 (reports)" add: attachments in report exports. Under "Stage 7 (import)" add: attachments in import. Under "Stage 8 (account settings)" add: an S3-compatible `FileStore` driver, once the host is chosen (callers hold keys and streams only); per-plan storage tiers and a storage-used display (`ACCOUNT_FILE_QUOTA_BYTES` is one number for every account); the limit of three uploads at once per person is counted in one server process's memory, and each process runs its own sweeper (harmless: removals can be repeated), so both need a look before there is more than one process. Under "Stage 5 (permission rules)" add: uploading needs the `change` decision, so a role that may add records but not change them cannot attach a file to a new entry; `GET /api/tables/:tableId/files/count` and the delete questions count files of records and fields the caller may not see. Under "Before real users" add: virus scanning of uploads (today files are served only to members of the same account, kinds are restricted by their bytes, and nothing served can run in the app's origin); check on a real iPhone and a real Android phone that `Take photo` opens the camera, that a HEIC photo from the library uploads and shows, and that progress moves on a weak signal; check in Chrome, Safari and Firefox that a PDF opens in its tab with the sandboxing header in place, and serve PDFs as downloads if a browser's own viewer refuses a sandboxed one; nothing tells an operator when the files directory's disk is full (uploads then answer "Files can't be stored right now. Try again later."). Under "Known limits" add: an upload the server refuses part way (over 25 MB, or not what its name says) is cut off, and a browser may then report a lost connection in place of the server's message; the browser's own checks of size and extension come first, so only a file that hides what it is meets this; a file that was removed can still be opened for up to an hour by someone whose browser already holds it; a file name is cleaned of folders, control characters and direction marks and cut to 200 characters, so two files can end up with the same name shown.

- [ ] **Step 1: Write the failing test**

```ts
// e2e/smoke.spec.ts (added; import { crc32, deflateSync } from 'node:zlib')
/** A PNG of one flat colour, made here so no picture file is kept in the repository. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);                         // 8 bits a channel, RGB
  const row = Buffer.alloc(1 + width * 3, 0x66);
  row[0] = 0;                                             // no filter
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** An EXIF block saying the camera was turned a quarter (orientation 6); it goes right after a JPEG's first two bytes. */
const EXIF_TURNED = [0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
  0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];

/** A 3000 x 2000 JPEG drawn in the page and marked as taken with the phone turned, so upright it is 2000 x 3000. */
async function turnedPhoto(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 2000;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#667788';
    ctx.fillRect(0, 0, 3000, 2000);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.9));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  const jpeg = Buffer.from(bytes);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from(EXIF_TURNED), jpeg.subarray(2)]);
}

/** The pixel size of a picture the app serves, read by the page's own decoder. */
function pictureSize(page: Page, src: string): Promise<[number, number]> {
  return page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight] as [number, number];
  }, src);
}

test('attachments: a scale ticket photo on a load form, and photos and a PDF on a work order', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);

  // A farm unit and a truck to pick.
  for (const [table, name] of [['Farm Units', 'North 40'], ['Trucks', 'Truck 1']] as const) {
    await newTable(page, info, table);
    await addField(page, info, { name: 'Name', kind: 'Text', required: true });
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
    await page.getByRole('link', { name: 'Back to tables' }).click();
  }

  // Loads with a Scale ticket attachment field, and a Load entry form that requires it.
  await newTable(page, info, 'Loads');
  await addField(page, info, { name: 'Ticket', kind: 'Text' });
  await addField(page, info, { name: 'Farm unit', kind: 'Link to another table', selects: { 'Table to link to': 'Farm Units' } });
  await addField(page, info, { name: 'Truck', kind: 'Link to another table', selects: { 'Table to link to': 'Trucks' } });
  await addField(page, info, { name: 'Gross', kind: 'Number' });
  await addField(page, info, { name: 'Scale ticket', kind: 'Attachment' });
  await page.getByRole('region', { name: 'Forms' }).getByRole('link', { name: 'New form' }).click();
  await page.getByLabel('Form name').fill('Load entry');
  const line = (name: string) => page.getByRole('group', { name, exact: true });
  await expect(line('Scale ticket').getByLabel('On the form').locator('option')).toHaveText(['Shown', 'Not on the form']);
  await expect(line('Scale ticket').getByLabel('Default')).toHaveCount(0);
  await line('Scale ticket').getByLabel('Required', { exact: true }).check();
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename table Loads' })).toBeVisible();

  // The driver opens the form from the app page and fills in the load.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await press(info, page.getByRole('link', { name: 'Fill in Load entry' }));
  await expect(page.getByRole('heading', { name: 'Load entry' })).toBeVisible();
  await page.getByLabel('Search for Farm unit').fill('North');
  await page.locator('.link-results').getByRole('button', { name: 'North 40' }).click();
  await page.getByLabel('Search for Truck').fill('Truck 1');
  await page.locator('.link-results').getByRole('button', { name: 'Truck 1' }).click();
  await page.getByLabel('Ticket', { exact: true }).fill('T-100');
  await page.getByLabel('Gross', { exact: true }).fill('80000');
  const ticket = page.getByRole('group', { name: 'Scale ticket' });
  const save = page.getByRole('button', { name: 'Save', exact: true });

  // Without the ticket the load is not saved, and the field says why.
  await press(info, save);
  await expect(ticket).toContainText('This field is required');
  await expect(page.getByLabel('Ticket', { exact: true })).toHaveValue('T-100');

  // A web page named as a photo is refused in words, and can only be removed.
  await page.getByLabel('Add files to Scale ticket').setInputFiles(
    { name: 'ticket.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<!doctype html><script>alert(1)</script>') });
  await expect(ticket.getByText("Not uploaded. That kind of file can't be attached")).toBeVisible();
  await expect(ticket.getByRole('button', { name: 'Try again ticket.jpg' })).toHaveCount(0);
  await press(info, ticket.getByRole('button', { name: 'Remove ticket.jpg' }));

  // Take photo is for touch screens. (WebKit's touch reporting under the test runner is not relied on.)
  if (info.project.name === 'phone') await expect(ticket.getByRole('button', { name: 'Take photo' })).toBeVisible();
  if (info.project.name === 'desktop') await expect(ticket.getByRole('button', { name: 'Take photo' })).toHaveCount(0);
  const camera = info.project.name === 'phone';

  // The photo's first upload is answered busy; it stays in the list and Try again sends it.
  let failed = false;
  await page.route('**/api/tables/*/fields/*/files', async (route) => {
    if (failed) return route.fallback();
    failed = true;
    await route.fulfill({ status: 503, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'busy', message: 'Too many uploads at once. Try again in a moment.' } }) });
  });
  await page.getByLabel(camera ? 'Take a photo for Scale ticket' : 'Add files to Scale ticket')
    .setInputFiles({ name: 'IMG_0042.jpg', mimeType: 'image/jpeg', buffer: await turnedPhoto(page) });
  await expect(ticket.getByText('Not uploaded. Too many uploads at once. Try again in a moment.')).toBeVisible();
  await expect(save).toBeEnabled();
  await press(info, ticket.getByRole('button', { name: 'Try again IMG_0042.jpg' }));
  const shown = ticket.getByRole('link', { name: 'Open IMG_0042.jpg' });
  await expect(shown).toBeVisible();
  await page.unrouteAll();

  // Its thumbnail was made in the browser from the upright photo: 267 x 400, drawn as a 72 px square.
  const thumb = shown.locator('img');
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(267);
  expect(await thumb.evaluate((img: HTMLImageElement) => [img.naturalHeight, img.getBoundingClientRect().width, img.getBoundingClientRect().height]))
    .toEqual([400, 72, 72]);
  if (isPhone(info)) {
    for (const control of await ticket.getByRole('button').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-form');
  await press(info, save);
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  // The next person finds the load in the table and opens it: the photo is there, upright and shrunk to 2400 px.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Loads', exact: true }).click();
  if (isPhone(info)) await expect(page.getByRole('row').nth(1)).toContainText('1 file');
  else await expect(page.getByRole('link', { name: 'Scale ticket for record 1: 1 file' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-grid');
  await openRecord(page, info, 1);
  const onRecord = page.getByRole('group', { name: 'Scale ticket' });
  const photo = onRecord.getByRole('link', { name: 'Open IMG_0042.jpg' });
  const photoPath = (await photo.getAttribute('href'))!;
  expect(photoPath).toMatch(/^\/api\/files\/[0-9a-f-]{36}$/);
  expect(await pictureSize(page, photoPath)).toEqual([1600, 2400]);
  const served = await page.request.get(photoPath);
  expect([served.status(), served.headers()['content-type'], served.headers()['x-content-type-options'], served.headers()['content-security-policy']])
    .toEqual([200, 'image/jpeg', 'nosniff', "sandbox; default-src 'none'"]);
  expect(served.headers()['content-disposition']).toContain('inline; filename="IMG_0042.jpg"');
  // It opens full size in a tab of its own; someone not signed in gets nothing.
  const [opened] = await Promise.all([page.waitForEvent('popup'), press(info, photo)]);
  await expect.poll(() => opened.url()).toContain(photoPath);
  await opened.close();
  expect((await request.get(photoPath)).status()).toBe(401);

  // Removing it and saving takes it away for good.
  await press(info, onRecord.getByRole('button', { name: 'Remove IMG_0042.jpg' }));
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await expect(page.getByText('1 file', { exact: true })).toHaveCount(0);
  expect((await page.request.get(photoPath)).status()).toBe(404);

  // Work Orders with Photos: two pictures and a PDF, added on the record page.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await newTable(page, info, 'Work Orders');
  await addField(page, info, { name: 'Title', kind: 'Text' });
  await addField(page, info, { name: 'Photos', kind: 'Attachment' });
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Hydraulic leak');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  await openRecord(page, info, 1);
  const photos = page.getByRole('group', { name: 'Photos' });
  await page.getByLabel('Add files to Photos').setInputFiles([
    { name: 'left.png', mimeType: 'image/png', buffer: png(3000, 2000) },
    { name: 'right.png', mimeType: 'image/png', buffer: png(640, 480) },
    { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n') },
  ]);
  // The large picture was redrawn as a JPEG; the small one and the PDF went as they are.
  for (const name of ['left.jpg', 'right.png', 'invoice.pdf']) await expect(photos.getByRole('link', { name: `Open ${name}` })).toBeVisible();
  await expect(photos.getByRole('link', { name: 'Open invoice.pdf' })).toContainText('PDF');
  await expect(page.getByText('Wait for the uploads to finish')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'attachment-record');
  await press(info, page.getByRole('button', { name: 'Save', exact: true }));
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);

  // Deleting the field would take the three files with it, and says so; it is left alone.
  await page.getByRole('button', { name: 'Field options for Photos' }).click();
  await page.getByRole('dialog', { name: 'Field options for Photos' }).getByRole('button', { name: 'Delete field' }).click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Delete "Photos" and 3 attached files? This can\'t be undone.');
  await question.getByRole('button', { name: 'Cancel' }).click();

  // They are there for the next person, and deleting the record removes them.
  await openRecord(page, info, 1);
  await expect(page.getByRole('group', { name: 'Photos' }).getByRole('link')).toHaveCount(3);
  const leftPath = (await page.getByRole('link', { name: 'Open left.jpg' }).getAttribute('href'))!;
  const pdfPath = (await page.getByRole('link', { name: 'Open invoice.pdf' }).getAttribute('href'))!;
  expect(await pictureSize(page, leftPath)).toEqual([2400, 1600]);
  const pdf = await page.request.get(pdfPath);
  expect([pdf.status(), pdf.headers()['content-type']]).toEqual([200, 'application/pdf']);
  await press(info, page.getByRole('button', { name: 'Delete', exact: true }));
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  expect([(await page.request.get(leftPath)).status(), (await page.request.get(pdfPath)).status()]).toEqual([404, 404]);
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm run e2e`
Expected: FAIL in all three projects only if an earlier task left a gap; otherwise the new test passes at once, since Tasks 10 to 13 built every step. Either way every earlier smoke test passes, and `e2e/guard.ts` and `e2e/guard.spec.ts` are unchanged.

- [ ] **Step 3: Close any gap the test shows, give the run its files directory, and update the README and the carry-over notes as above**

A gap in how a picture is drawn (the turned photo coming out 2400 x 1600 in one browser, or a thumbnail of the wrong size) is closed inside `web/src/files/draw.ts` and nowhere else.

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; every smoke test in `desktop`, `phone` and `phone-webkit`, with the screenshots `attachment-form`, `attachment-grid` and `attachment-record` for each project in `e2e/screenshots/`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: attachments end to end, with README and carry-over notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a 360 px phone a driver fills in a load on a form, attaches a photo of the scale ticket, sees its thumbnail, and saves; the next person opens the load, sees the photo upright, opens it full size, and can remove it. A mechanic attaches two photos and a PDF to a work order from the record page. Deleting the record removes its files. The same works on desktop and in WebKit.
- The server, not the browser, decides what a file is (from its bytes), how large it may be (cut off as it arrives), who may read it (through the record store), and when its bytes go (after the commit that removed its row). No name, type or path a request sends is ever part of a key, a path or SQL text.
- A refused, failed or cut-off upload leaves no row and no blob; a crash leaves at worst a blob the next sweep removes; a save and a sweep cannot cross.
- A page of records reads its files with one statement; a table with no attachment field runs the statements it ran before.
- Nothing a person added is lost by a failed save on the form pages, the new-record page or the record page; `Save` waits for running uploads and says so; a failed upload can be tried again with the same file.
- An attachment field is refused, in words, as a record name, a lookup or rollup target, a formula's field, a sort key, and as hidden, kept or defaulted on a form.

## Decisions made while planning

- Where the brief's wording and the code differ, the code's names are used. `ReadPlan` works calculated values out inside the page's own statement, not with a second query, so "the way calculated values are added" is taken for its intent: attachment fields join the plan's `fields` (read as `'files'`), and the store fills them with one extra statement per page, on the same client inside a write. The lock the brief calls "record table `share row exclusive` before altering" is, in the code, taken on a link's target table before the linking table is altered; an attachment field alters no table and adds no table lock. `validateRecordInput` keeps its result shape and gains an optional `files`, so no existing expectation changes. The web's save helpers are used as built (`useSaveFailure`, `saveOffer`, `useFormSave(form, table, { record })`, `SaveAlert` with `landing`).
- `server/test/common.test.ts` fails any file outside `server/src/lib` that restates the uuid pattern, so a file key is checked by `isFileKey` in `tenant/names.ts`, built on `isUuid`, and new code answers with `notFound()` and `isForeignKeyViolation`.
- The multipart parser is `@fastify/multipart` `^10.1.9`: the Fastify project's own, its 10.x line is the one for Fastify 5 (as `@fastify/cookie` 11 is), it hands a file part over as a stream, and it has no native code. It is registered only in the file routes' scope.
- 14 tasks, not 13: the pages (form pages, new-record page, record page) and the table page (the Attachment kind, the grid cell, the delete questions) are separate units with separate tests. The migration sits with the schema task, which is the first to need it. Task 10's server tests pass when written: the form path needed no new server code once the shared rules and the record store knew attachment fields.
- A file too large answers 413 with code `invalid` (`TooLargeError`), which is what Fastify's own too-large answer already maps to; no error code is added.
- The removal queue also holds a claim for each upload in progress (`not_before` 24 hours ahead), committed before any byte is stored and deleted in the transaction that records the file. That is what makes "a crash leaves at worst an orphan blob the next sweep removes" true between storing and recording, with no way to list the store needed.
- Rows reach the queue through a trigger on `core.files`, so every way a file's row can go (a save that drops it, a record delete, a field, table, app or account delete through the foreign keys, the sweep's own expiry) queues its blob in the same transaction without each caller remembering to. `core.file_removals.account_id` has no foreign key, so a key can still be built after its account is gone.
- A record's files read "ordered by attached_at then id" as the brief says; files attached by one save get `attached_at` a microsecond apart in listed order, so that order is the order the person added them and not the order of random ids.
- Sending an attachment field in a save counts as a change even when the list is the same, as sending any value does today. null is read as an empty list.
- Messages the brief did not word: `That file is empty`, `Choose a file to attach`, `Too many uploads at once. Try again in a moment.`, `Files can't be stored right now. Try again later.`, `A field can hold up to 20 files`, `Give the files as a list`, the four `ATTACHMENT_CANT` texts and the formula refusal. An id in a list that is not a uuid gets `That file is no longer available. Add it again.`, the same as one that names nothing. Sorting by an attachment field uses the existing `Can't sort by that field`; search needs no refusal, since lists are searched by record name and an attachment field cannot be one.
- `FILES_DIR` defaults to `./data/files` only with `SHORTLINE_DEV=1` and is required otherwise, as `PUBLIC_URL` is: a real server that silently kept customers' files in a folder beside its code would lose them at the next deploy. Two existing configuration tests gain the variable. The dev launcher points it at `data/files` under the repository root.
- The store's `put` takes the cap as a third argument, since a file and its thumbnail have different caps.
- The delete questions need a count before they are asked, so there is one small read route, `GET /api/tables/:tableId/files/count`, answering the table's attached files by field. The question reads `Delete "<name>" and 14 attached files? This can't be undone.`; while the count is fetched a small dialog says `Counting attached files...`; when it cannot be had the question says `and its attached files`. Pending files are not counted. A record's own delete question is unchanged.
- The browser checks a file's extension and size before sending, with the server's own messages. The server's checks are still the ones that count; but a refusal the server gives while a large body is still arriving closes the connection (`Connection: close`), and a browser may show that as a lost connection, so the checks a browser can make are made first.
- Upload progress needs `XMLHttpRequest`. `answerFailure` is taken out of `api` so an upload's failures, a session that ended among them, mean exactly what a fetch's do.
- `Take photo` is offered when `navigator.maxTouchPoints > 0`. The browser tests assert it in `phone` and its absence in `desktop`, and nothing in `phone-webkit`, whose touch reporting under the test runner is not something to depend on.
- A GIF is never redrawn (it would lose its animation) but gets a thumbnail. A picture over 2 MB that already fits within 2400 px is redrawn at its own size, unless that is no smaller. Thumbnails are tried at quality 0.8, 0.6 and 0.4. A HEIC photo the browser cannot decode is sent as it is and shows the `Photo` mark.
- Uploading needs `change`, as the brief settles; a role that may add but not change records (stage 5) could then not attach to a new entry, which is noted for that stage.
- There is no route to give up a pending file: one removed from the list before saving waits for the sweep. Noted.
- The sweeper runs at start and every ten minutes, 200 queue rows at a time. `startSweeper` takes the function to run, so its timing is tested without a database and `sweepOnce` without a clock. The limit of three uploads per person is counted in the server's memory.
- The read routes answer `If-None-Match` with 304; the thumbnail is served `inline`; a row whose blob is missing answers `not_found` and is logged, never a 500. `tableIdOfFile` binds the caller's account, so another account's file id is refused by the first statement.
- As built: a PDF is served with `Content-Security-Policy: default-src 'none'` and without `sandbox`, because a browser's built-in PDF viewer does not draw a sandboxed document; every other kind gets `sandbox; default-src 'none'; style-src 'unsafe-inline'`, so a photo opened in its own tab keeps the browser's layout. The browser tests check a PDF's answer and headers and do not depend on it being drawn, and checking it in real browsers is in the notes.
- The grid's thumbnails are 40 px squares so a row keeps its height; the 72 px squares are the attachment input's. On a phone the cell has no link of its own because the row already opens the record.
- CSV files show the `Sheet` mark. Text and CSV are served as downloads.
- `cleanFileName` keeps the part after the last path separator, for a browser that sends a whole path.
- The test helper `storedFile` writes a file's bytes and row directly, so the record store, the read routes and the sweeper are tested without depending on the upload route. The browser test makes its pictures itself (a PNG with `node:zlib`; a JPEG drawn in the page with an orientation block added) and reads a served picture's size with the page's own decoder, since a sandboxed document opened in a tab runs no script to ask.
- Review Focus keeps five of the eight conditions weighed. A full disk mid-upload (Task 6, `when the store cannot write …`; Task 5, `an abandoned upload …`) and a phone handing over a HEIC photo (Task 4's table; Task 11, `what the browser cannot decode …`) are each covered by the tests of the task that owns the code. Another account guessing ids and the sweeper racing a save each span tasks, so they are in the five.
