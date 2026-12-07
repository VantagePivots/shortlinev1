# Stage 1 carryover

Items deliberately left for later stages.

## Stage 8 (account settings)

- The account's time zone (set from the browser at sign-up, UTC when unknown) has no screen to see or change it.
- A week-start setting. Reports' weeks (`this week`, `last week`, grouping by week) start on Sunday.
- An S3-compatible `FileStore` driver, once the host is chosen (callers hold keys and streams only). A network driver must bound how long a read's first byte may take (the disk driver always answers; today a stalled first read is ended only by the reader leaving).
- Per-plan storage tiers and a storage-used display (`ACCOUNT_FILE_QUOTA_BYTES` is one number for every account).
- Files are served with `Cross-Origin-Resource-Policy: same-origin`, which assumes the web app and the API share one origin. A proxy in front of the API must pass request bodies of 25 MB plus the thumbnail, must not buffer request bodies (or the early refusals and the upload progress mean nothing), and must allow a request to last 30 minutes.
- Each thumbnail read costs 7 statements, a 304 answer as well (measured), so a grid page of 50 records with a picture each can cost about 700.
- The limit of three uploads at once per person is counted in one server process's memory, and each process runs its own sweeper (harmless: removals can be repeated), so both need a look before there is more than one process. Opening the disk store also clears its temporary folder, so two server processes sharing one `FILES_DIR` would cut off each other's unfinished uploads.
- The export folder is the system's temporary folder (`AppDeps.exportDir` in tests). Each export is one file in a folder of its own there (`shortline-export-…`) for as long as it takes to make and send, removed when its answer ends. A start removes only export folders last changed more than an hour ago, each on its own (a link of that name judged by itself, so one whose target is gone is removed), logging any it cannot remove and starting regardless, so two server processes sharing a temporary folder do not clear each other's files, and a folder left by a crash stays until a start more than an hour later.
- The page saves nothing from an export answer that lacks `X-File-Size` or whose bytes do not match it (`The file didn't arrive whole, so it was not saved. Try again.`), so a proxy in front of the API must pass `X-File-Size` and must not hold an export's answer back until it is whole.

## Formulas, later

- Number and date display formats (currency, thousands separators).
- Functions over linked records inside a formula (use a rollup field, then use it).
- Referencing fields of other tables directly (use a lookup field, then use it).
- A time-of-day type.
- Text-to-number conversion.
- The lookup and rollup pickers and the field menu leave out a formula that can't be used there (one built on a lookup or rollup) without saying why.
- `1 / 3 * 3 = 1` is no although the field shows 1: values are rounded to 6 places for display but compared unrounded.
- Field names in a formula are matched ignoring capitals but not accents (a decomposed `[Café]` does not find `Café`), and name uniqueness uses the database's own case folding.
- Renaming a choice does not change formulas that compare against the old text: `[Status] = "Open"` keeps matching only records that still hold the old text.

## Attachments, later

- Range requests and video.
- An in-page viewer with zoom.
- Uploading from the grid.
- An "original size" switch for photos.
- Drag and drop.
- Counting files in rollups or formulas.
- Reordering a field's files. Files keep the order they were picked in, whichever upload finishes first, and there is still no way to reorder them afterwards.
- A file removed from the list before it was ever saved stays on the server, counted toward the quota, until the sweep takes it up to 24 hours later. A route to give a pending file up at once would close that.
- A photo small enough to be sent as it is (2400 px or less and 2 MB or less) keeps its embedded location, since only redrawing drops it.
- A HEIC photo on a browser that cannot decode it is sent as it is and shows the `Photo` mark in place of a thumbnail.
- A file uploaded and left unsaved for 24 hours is gone when Save is pressed ("That file is no longer available. Add it again."), and nothing on the page says beforehand that it will go.
- A file whose name has no extension is refused by the browser's own check, although the server would take it by its bytes (to check on a real Android phone, where a picked file may come without one).
- A thumbnail is whatever the uploader's browser sent, only checked to be a JPEG of at most 100 KB.
- Keeping added files across a conflict Reload. Reload after "This record was changed by someone else" shows the saved record, so files uploaded and not yet saved leave the list (the message says so), although they stay pending for this person until the sweep. Putting them back after the reload, on the record page and on the page that changes a record through a form, would keep them.
- The record page does not mark a required field before Save (true of every field kind there).
- Every delete question (field, table, record) puts focus on the dialog box, not on `Cancel`, in a real browser; a test in jsdom puts it on `Cancel`. Enter on the box deletes nothing.

## Forms, later

- Multi-line text (a field whose values are typically long still gets a one-line box).
- Conditional fields (show a field only when another has a value).
- Sections and headings inside a form.
- Forms open to people without an account.
- Remembering kept values across sessions (they last as long as the form's page is open).
- A form across two tables (a load and its line items).
- Reordering forms (they keep the order they were made in).
- `Save and add another` on the page that changes a record through a form.
- In the designer, a collapsed one-line summary per field that opens to edit, and a way to move a field to a chosen position: a 40-field table is about 14,500 px long at 360 px, and moving the last field to the top takes 39 presses.
- A required checkbox on a table (settable only through the API) shows `Required` on the default form, but an unpressed one saves as unticked.
- A stored form left with no field that takes a value after its last one is deleted from the table still opens as an entry page.
- Draw the existing-record page (`/tables/:tableId/records/:id`) with `FormEdit` over the table's default form, keeping Delete and the linked lists, so one component edits a saved record. Today the record page keeps its own component, which asks before leaving, holds its inputs during a save and offers the keep-what-was-typed reload as `FormEdit` does.
- On the pages that use `SaveAlert` (the record page, `FormEdit`, `FormEntry`), `Try again` takes its alert away while the save runs; focus goes to the status line or the heading, and a repeat failure brings the alert back with focus on it. The form designer and the report designer keep the alert until the save is answered.

## Reports, later

- Nested filter groups (all of these, or any of those).
- A filter value asked for when the report is run.
- Filtering by "me" (needs a person field, stage 5).
- A quick filter on the table page's grid.
- Cross-tab summaries (a second grouping across the top).
- Counting distinct values, and the median.
- Indexes for commonly filtered fields.
- Saved column widths.
- Reordering reports from the table page. The route exists (`PUT /api/tables/:tableId/reports/order`); there is no control yet.
- A filter on a link field by its record's name. Today a link condition names one record.
- A total of a date field (earliest, latest).
- A choice removed from its field still finds the records that hold its text, and saving the report asks for it to be changed (`<choice> (no longer a choice)`).
- The designer offers `Save over their changes` after someone else saved the report; there is no side-by-side view of their version.
- A deleted report that is being changed in an open designer can be saved as a new report (`Save as a new report`), which brings it back under a new id.
- An `is any of` condition on a field with 50 choices is a long list of tick boxes on a phone.
- A field's delete question can change its words while the dialog is open (the table's report list answers after it opens, and the lists the field is taken off are then named) without the change being announced.
- The `Try again` shown when a whole page could not be read (the report page, the report designer, the form designer, the record page) still lets focus drop: asking again redraws the page as loading, so the button goes. Holding it needs each page to keep the last failure on screen while it asks again, as `ReportsSection` and `FormsSection` do for their lists.
- Focus lands on the page body in three places older than reports: after a field is deleted (the menu button that opened the dialog is gone; the grid should move focus to the next field's menu button), after `Cancel` on a field delete the server refused, and on arriving at any page by a plain link. The report page after the designer's `Save`, and the record page after a new entry is saved through a form, put focus on their headings.
- Grouping the digits of totals. A report's totals are shown as the exact text they arrive as, with no thousands separators, while counts have them (`Count 2,340` beside `Sum 1234567.5`); a chart's ticks have them, its value labels and the tables do not. Grouping the digits of the text would keep it exact; the owner's call.
- A group cut by the end of a page shows its whole count and totals under the records on that page; the next page says `(continued)`, but the page the group starts on does not say it goes on.
- A list's preview in the designer shows up to 100 records, which makes the designer very long on a phone; a preview of the first 10 records would do.
- A number condition refuses `.5` and `1,250` with `Enter a number`, as a record's number does; the words could say how (`Enter a number like 1250.5`).
- Still to check on real devices: with VoiceOver and TalkBack, whether moving focus to the report page's heading cuts off a failure's alert, and how a list marked busy on every revisit reads on a slow report; on a real iPhone, whether a focused control can sit under the designer's sticky Save bar (Playwright's WebKit showed it at 360 px).
- A field the designer finds gone when it reads its table again is numbered from the lines present, so unticking `(1)` of two leaves the other without its `(2)`. Keeping the newly found ids in `goneOrder` would hold the numbers.
- `Save over their changes` with a blank name does nothing and says nothing new; the reason is beside `Save`.
- When the designer's re-read of its table fails nothing says so; the earlier words stay and the next `Save` reads again.
- Clustered bars, so a summary with two groupings can draw an average, a smallest or a largest value as bars. Today such a chart is refused (`With two groupings a bar chart can show the count or a sum`); a line chart or one grouping draws it.
- Value labels inside a stacked bar's parts (today a stacked bar carries its group's own value only).
- A stacked bar with a part below zero is not drawn (the table has every value), and a pie of a value below zero is not drawn either.
- Two lines or parts whose groups have the same name (two linked records both named `Deere`) share a legend name and differ only by colour and marker.
- Text in a chart is fitted by a table of widths: each printable ASCII character, and the letters and signs of Latin-1 and Latin Extended-A and the common signs after them (dashes, quotes, `€`, `™`, `‰`), at its width in the app's font as Chromium and WebKit draw it at 12 px (measured with Inter, the font the browsers drew with there; where a device's own font is wider or narrower, the table is off by that much), a letter with an accent on an ASCII letter at its letter's width (measured so for the font), a full-width East Asian character 12 units, an emoji 15, and any other character 12.2, the widest letter's width (`W`). So most letters of other scripts (Greek, Cyrillic, Arabic and the like) are counted wider than they are drawn, and their names are cut sooner than they need be. A few characters are wider than that and are counted 1 to 4 units short (`Љ`, `Њ`, `ư`, `№`, `℃`, the digraph letters such as `ǆ`), so a name full of them can run a little past its space; giving them their own widths is left. A name the table says fits is a little narrower than its room (1 to 3.5 % in the 55 names measured), so a name within about that of its room is cut (`September 2026` in a narrow chart's 96 units).
- A pie slice under about a thousandth of the whole is hidden by the gap between slices; its legend entry and value stay.
- Lying-down bars on a phone often name only the first and last tick.
- A line chart draws only the groups the summary has, evenly spaced: a month with no records is left out, not drawn at zero, so the line runs straight from the month before it to the month after.
- A chart's choice of colours (the eight colours are fixed, `CHART_COLOURS`).
- A chart in an exported workbook (the `.xlsx` file holds the summary's table only).
- A print of more than 2,000 records (the print view prints the first 2,000 and says to export the report for the rest).
- A list's print read under one snapshot. Today it reads the run's pages one after another, as paging does, so records added or removed meanwhile can be missed or repeated, and its figures can come from different moments (the report's totals are the first page's). An export is of one instant.
- A summary's export works out its groups' kinds (a date or a number written as one) just after the summary is read, not under the same snapshot, so a design change in between can write a cell as text.
- `Select all` and a search on the page that chooses the home reports; an app with 100 or more reports makes that page very long on a phone.
- On a line chart a tick written inside the drawing has a halo of the paper that can cover most of a marker of the first group under it.
- A chart whose box gets its width after it is first drawn paints its earlier drawing for one frame; a chart inside a parent that shrinks to fit its content is always drawn narrow.
- On a phone a list's cards word a group's total in their own template (`Sum 1250.7 of Cost`), where the table and the totals block say `Sum of Cost 1250.7`.
- At 360 px a stacked-bar tile moves the content under it when its chart arrives, since a tile still loading holds less height than that chart takes.
- Two tiles that both failed to read their report are named by the same words, their alerts'.
- A design change cut off by the time limit or ended by a deadlock answers `busy` without a log line of its own.
- On the page that chooses the home reports, the alert `Choose reports of this app, each once` stays after a report that no longer exists has been taken off the list, until the next `Save`.
- On paper Chromium repeats a list's last line, the report's `Total`, at the foot of every sheet of the page's table.
- A list's own page printed from the browser heads a group that runs over pages with its whole count and totals on each page that holds part of it (`Kubota M7 (continued) 83 records` over 50 of them); the line under the stamp says which records the page holds. The print view words a part of a group exactly (`The first 600 of 700 records`).
- A group in a print that is not cut can read `The first 82 of 83 records` when a record of it is deleted while the print view reads its pages, since a group's count is the one read with its first page.
- `E2E_API_PORT` is read by every development server of the web workspace (`web/vite.config.ts`), not only the browser tests' one, so a shell that still has it set sends `npm run dev`'s `/api` to that port.
- An export abandoned while its file is made gives its place back once the batch of records it is reading is in, so an immediate retry while two others are being made can be answered `Other files are being made right now. Try again in a moment.`
- Reordering the home reports by dragging (today `Move up` and `Move down`).

## Stage 5 (permission rules)

- `GET /api/tables/:tableId` and `GET /api/apps/:appId/tables` return every field definition without consulting hidden fields.
- `RecordStore.create` does not apply the record filter.
- A required read-only field missing on create reports "This field is required".
- `listTables` should take an access context.
- `?` is reserved as the placeholder in `SqlFragment`.
- Writing a link to a target record outside the target's record filter is accepted.
- The "linked from <n> records" count includes child records outside the caller's record filter.
- Dependents messages name tables and fields whatever the caller's hidden fields.
- `GET /api/apps/:appId/tables` shows link settings and tables the caller may not view, and the linked-records sections are built from it.
- A hidden record-name field (the chosen one, or the first plain field) turns labels into `Record <id>` instead of moving to the next field.
- The formula editor checks against every field of the table, hidden ones included, and formula refusals name fields whatever the caller's hidden fields.
- A write's read-back applies the write decision's hidden fields, not the view decision's, and is not filtered by the record filter.
- Per-form permissions (who may use which form).
- The Forms section's Edit, Delete and New form, and the designer, are shown to everyone who can open the table.
- The record store answers `Unknown field` for a value sent for a field the person cannot see. The new-record page reads that message as "the form has changed" and offers a reload that would not fix it. Once fields can be hidden per role, the table read must leave hidden fields out or the store must answer with a different message.
- On a form save that is refused, the extra messages come from the record validator run without the person's read-only fields, so their wording can differ from the store's under field-level limits.
- Uploading needs the `change` decision, so a role that may add records but not change them cannot attach a file to a new entry.
- `GET /api/tables/:tableId/files/count` and the delete questions count files of records and fields the caller may not see.
- `Edit report`, `New report`, `Edit` and `Delete` show for everyone who can open the table, and the routes that create, change, reorder, delete and preview reports need `design` as forms do (until roles exist everyone who can open an app can design it).
- Personal reports (a report only its maker sees).
- A report's description (`describeReport`) names its fields whatever the caller's hidden fields.
- The delete question of a field names the lists it is taken off from the table's report list, whatever the caller may see.
- An export right. Until roles exist anyone who can view a report can export and print it.
- `Choose reports` shows for everyone who can open the app, and the route that saves the home page's reports (`PUT /api/apps/:appId/home`) needs `design`.
- `GET /api/apps/:appId/home` checks view rights on the app only and lists every chosen report whatever the caller may view; once roles exist it must leave out reports of tables the reader may not view. A tile whose report answers `forbidden` (or `not_found`) is not drawn.
- A tile names its report's table and fields whatever the caller's hidden fields.

## Before real users

- Tenant table base-shape migrations.
- A mail provider implementing `Mailer` (links currently go to the server log).
- Resend verification email.
- Resend and revoke invitations.
- Password reset and change.
- Purge old `login_failures` rows.
- Throttle sign-up and invitations.
- An upload still running 25 seconds after the server is told to stop is cut off (its claim leads the sweep to whatever bytes it stored).
- An advisory lock around migrations.
- CI running the tests and type checks.
- A session lasts a fixed 30 days from sign-in and is never renewed. When it ends while a page is open, the sign-in dialog keeps what was typed and the save can be sent again, but renewing an active session (so a person in the middle of a day's entries is never asked) is still to do.
- A form save whose answer is lost after the server made the record (the connection drops), then tried again, makes the record twice. A key sent with each entry would let the server answer the second with the first.
- Check on a real iPhone and a real Android phone that the keyboard stays up through `Save and add another` and the cursor lands in the first empty field (after a failed save the message takes the focus, which closes the keyboard; pressing `Try again` and then tapping a field is expected there), that a read-only date field does not open its picker while a save is out, and that the designer's sticky Save bar does not cover the field being typed in with the keyboard up.
- Reports read a list page in two statements on the record table, three when the table has an attachment field (the third reads the files of the page's records); a page asked for past the last takes four (five with an attachment field): the choice that comes back empty, a `count(*)`, the choice of the last page and its read. A summary is one statement. The first works out only the formulas, lookups and rollups the report's filter, sorts, grouping and totals need, for every record of the table, then filters, sorts, counts and totals and chooses the page's record ids; the second reads every field of those records only. A sort by a link's record name, a lookup or a rollup is worked out once per record in the first statement, so a deep page costs about what the first does. Measured on the development machine, one request at a time, with the 50,000-record test in `server/test/report-summary.test.ts` (work orders on four machine values, filtered by a formula, sorted by a date and the formula, grouped by the machine link, a lookup shown, two totals; 498 pages of 100 match): page 1 in 260 to 350 ms, page 498 in 384 to 424 ms, and a two-level summary (machine, then month of Due) in 106 to 134 ms, over six runs. With a rollup over 20,000 parts, a lookup and a formula in the filter and the sorts (37,100 of 50,000 matching), page 1 took 158 to 190 ms, and a report with no filter or sort 24 ms. Not measured: reports run side by side, tables with many long formulas, a summary near its 1,000-group limit, week buckets at scale, real data and the time a phone takes to draw a page.
- The grid's own list (cursor pages) still works out every formula of a table for every record of a sorted read, and later pages of a list sorted by a link label, lookup or rollup run the sort subquery for every row: at 50,000 work orders and 5,000 machines page 2 took 0.6 to 0.7 s, against about 100 ms for page 1 (measured in stage 2; at 50,000 records sorted by a plain field, 34 ms with no formulas, 210 to 370 ms with 7 short ones, 6 s with 20 of about 150 characters). Moving the grid onto the reports' two statements is left: its formula guard counts the copies one statement carries (the sort key's copy included), and `server/test/formula-safety.test.ts` pins those counts, so splitting its statement is a change of its own.
- Calculated values (formulas, lookups, rollups) a report's filter needs are worked out for records the filter then drops, since the filter is applied above them. That is fine at today's sizes; measure with real data before adding indexes or moving conditions on plain fields below them.
- A read that would run longer than the statement time limit (`STATEMENT_TIMEOUT_MS`, 15 s by default) is cut off and answers "That took too long. Try again. If this table has long formulas, shortening or removing one will help." Formulas that do a lot of work per record (joining or comparing long text many times) can make a table's own reads end that way; the budgets bound a statement's size, not its work per record, so the time limit is what bounds it. The person can always recover: loading a table's design computes nothing, so the formula can be changed or deleted.
- A design change is cut off the same way when it runs longer than the limit, or waits that long behind another change or a long read; it then changes nothing and answers "Someone else is changing this app. Try again."
- One account sending as many slow reads as the pool has connections (ten) delays every account's requests, the health check included, for up to the time limit, and sending them again keeps it so. A per-account limit on concurrent record reads, and a separate connection for the health check, are needed before launch.
- The read guard drops formulas at a different point on each table, since each read has its own budget: a formula left out on its own table can still show through another table's lookup, and a record-name formula left out there (records read `Record <id>`) still names those records in other tables' links.
- The read-back after a write is planned under the write's decision (`add` or `change`), and lists under `view`. Once hidden fields differ per action (stage 5), the guard could cut at a different point for the read-back than for a list.
- Virus scanning of uploads. Today a file is served only to people who may see its record (and, before it is attached, to the person who uploaded it); kinds are decided from the bytes, so no web page, script or SVG can be attached; and everything but a PDF is served sandboxed (`sandbox; default-src 'none'; style-src 'unsafe-inline'`: inline styles only, so a photo opened in a tab of its own keeps the browser's own layout). A PDF opens in the browser's own viewer without `sandbox` (it carries `default-src 'none'` and `nosniff`), so what a PDF can do rests on that viewer.
- Check on a real iPhone and a real Android phone that `Take photo` opens the camera, that a HEIC photo from the library uploads and shows, and that progress moves on a weak signal.
- Check on a real iPhone whether the library hands over the HEIC original or a JPEG when `image/heic` is in the file picker's `accept` (as it is today), and decide whether a HEIC the browser cannot decode (Chrome, Edge and Firefox cannot show one when it is opened) should be offered by the picker at all.
- Check in real Chrome, Safari and Firefox that a PDF opens in its tab. A PDF is served inline with `Content-Security-Policy: default-src 'none'` and without `sandbox`, because a browser's own viewer does not draw a sandboxed document; if a browser's viewer refuses it even so, serve PDFs as downloads.
- Nothing tells an operator when the files directory's disk is full (uploads then answer "Files can't be stored right now. Try again later.").
- The iPhone's decimal keypad has no minus key, so a negative number can't be typed in the grid's number editor, a form's number input or the filter builder's number value. A sign toggle beside the box is the fix.
- `api()` (web/src/api/client.ts) has no request timeout, so a request the server never answers waits until the browser gives up; delete dialogs hold their buttons until the answer. Add a timeout that answers like a lost connection.
- `SPACE` (server/src/records/filterSql.ts) writes `\u` escapes inside ordinary string literals, which Postgres reads as a regular expression's escapes only while `standard_conforming_strings` is on (the default since 9.1). Check the host's setting.
- A made export file waiting to be sent to a client that has stopped reading stays on disk, with its file open, for as long as the connection stays up (ten stalled downloads were ten files at once): its place among the three is given back once it is made, but nothing in the app ends a stalled send. The proxy in front of the server should (a send timeout), or a limit goes in with the per-account export limit.
- Exports and the home page, measured on the development machine (two cores) against a server started with `tsx`, over a list of 50,000 records and 30 fields (12 text, 8 number, 3 date, 2 checkbox, 2 choice, a link, a formula and a lookup), sorted by a date and a number, each from request to last byte: the CSV export (27.0 MB) took 2.6 to 3.6 s and the `.xlsx` export (6.8 MB) 3.9 to 4.9 s. On a freshly started server the peak resident memory went from 109 MB idle to 309 MB after the first export and 344 MB after the eighth (four of each). With the heap held to 64 MB (`--max-old-space-size=64`) the exports still finished (CSV 5.7 to 7.0 s, `.xlsx` 14.9 to 15.7 s, peak 251 to 261 MB), so the memory is the runtime's own room. Only one size was measured (50,000 records), so how the peak changes with a report's size is not known. Page 1 of the same report took 63 to 72 ms. An export holds one database connection for as long as its records take to read. A server process makes at most three files at once, and one account can take all three; a limit per account belongs with the limit on concurrent record reads, and more than one server process multiplies the three. Eight tiles opening at once (sixteen requests sent together from another process on the same machine, four lists and four summaries over one table) were all answered in 95 to 144 ms over 5,000 records, where the eight runs took 13 to 28 ms each alone, and in 405 to 553 ms over 50,000 records, where they took 33 to 170 ms each alone (639 ms one after another). LibreOffice 24.2 reads the 50,000-record workbook as written: all 1,500,030 cells equal the CSV's (once the CSV's byte-order mark and guarding apostrophes are set aside), and `unzip -t` finds no fault in it; a CSV's guarded text opens there as text with its apostrophe, never worked out.
- Still to check in real programs and on real devices: an exported `.xlsx` and CSV opened in Excel (Windows and Mac), Numbers and Google Sheets (both files; the text that looks like a formula; a number of 16 or more digits; dates); that an iPhone's Safari saves the file from `Export`, offers to open it and keeps the spaces of its name (the WebKit the browser tests run downloads it with each space as `_`); printing to a real printer and through AirPrint from an iPhone, and whether Safari repeats a group's `(continued)` head on paper (where a browser does not, a group that runs over a sheet is not named again); a chart with VoiceOver and TalkBack.

## Stage 7 (import)

- Attachments in import.
- Imported dates must be held to years 1 to 9999. A date column can hold dates outside them, and a list sorted by a date field holding one fails after its first page.

## Known limits

- Dropped fields still count toward Postgres's 1,600-column limit per table.
- Numbers beyond about 15 significant digits display rounded.
- A record's number in a report list passes through a JavaScript number, while its group's total is exact decimal text from the database, so a value with more than 15 significant digits can show differently from its total.
- A report's link condition names one record by id. When that record is deleted the report still runs, and until the condition is changed it matches as if no record held that link: `is` matches no record and `is not` matches every record, and the report's words say `a record that no longer exists`. The designer shows `That record no longer exists` under the record, and saving the report again is refused until the condition is fixed.
- The designer can open on a copy of the report read up to five minutes before (the page's cached read), and is not redrawn when the fresh read arrives. Nothing is overwritten: the version check catches it on `Save`, which then offers `Save over their changes`.
- A list page past the last answers the last page (the address then names that page), so a link to page 9 of a report that shrank still shows records.
- A summary returns at most 1,000 groups of its two levels together.
- The group of a date outside years 1 to 9999 (only import could store one) is (empty).
- A text group ignores case as text `is` does (the database's `lower()`), and is named by the spelling most of its records use, among equally common ones the first in the database's ordering. The name is worked out from the records the report's filter keeps, so a filter can change it. A summary's second-level text group is named once for the whole report, from every record the report keeps with its key, so it has one name under every first-level group, in its chart, its tile and its file; measured at 50,000 records (a summary by a text field of three values and then a text field of ten spellings of six crops, alternating 15 to 30 runs on the development machine), that summary took a fifth to a quarter more time than when each first-level group named its own (the middle of each set of runs 114 to 163 ms before, 135 to 204 ms after). A summary whose second grouping is not text is unchanged. Measured at 50,000 work orders in nine spellings of four crops (the 50,000-record data of `server/test/report-summary.test.ts` with its titles replaced, six runs): a list grouped by the text field took 303 to 359 ms for page 1 and 316 to 412 ms for page 498, against 194 to 249 ms and 228 to 302 ms with case kept; a summary by the text field and then month took 146 to 255 ms against 114 to 135 ms. That is about 1.6 times the time with case kept for page 1, and about 1.3 and 1.5 times for page 498 and the summary (by the middle of each six runs).
- Deleting a record does not check its version.
- A record read or write racing a design change that drops its table answers 404; one that loses a field it was reading, or is rolled back by a deadlock, answers 503 (busy) "Someone else is changing this app. Try again." Neither is retried by the server.
- The Add field dialog shows a message about a link, lookup or rollup setting in its general alert, not beside the select it is about.
- The Add field dialog does not say why Lookup and Rollup are missing before a link field connects the table to another.
- Inside a formula any number of 1,000,000,000,000,000 or more in size is blank, and steps keep 10 decimal places.
- A formula's text value is at most 10,000 characters.
- Formula dates are years 1 to 9999.
- Renaming fields can make a formula's shown text longer than 1,000 characters, after which saving it again needs it shortened.
- A table's formulas may have 5,000 parts together (values, operators and functions). A table already over that, which only a damaged design can be, keeps working, and its formulas can be made smaller or deleted.
- One read statement carries at most 400,000 characters of formula SQL, 10,000 bound values and 1,000,000 characters of text in them, counting every copy it carries: another table's formula is copied for each link label, lookup and rollup that reads it, a lookup or rollup again when a formula uses it, and the sort key once more. Formulas past that are left out of that read, as a damaged formula is: first the lookups, rollups and link labels in field position order with the formulas they read, then the table's own formulas in position order.
- Form names are unique ignoring case by the database's case folding, as table and field names are.
- Through a custom form, a record change that the form refuses is answered with the form's field messages before the store's not-found, conflict or access answers.
- Some older buttons (Add field, New record, the field menu, Delete table, New table, Delete app) are 44 px tall where the form pages use 48 px.
- After a reload that keeps what was typed (offered after a refusal seen twice or a form that changed under the page), a typed value that someone else also changed in the meantime overwrites theirs on the next Save, without a conflict being shown: the reload takes the fresh record's version. The same holds for an attachment field's list of files: a file they added meanwhile is removed by the next Save, and one they removed makes the Save fail with "That file is no longer available. Add it again."
- An upload the server refuses part way (over 25 MB, or not what its name says) is cut off, and a browser may then report a lost connection in place of the server's message. The browser's own checks of size and extension come first, so only a file that hides what it is meets this: one whose bytes are not the kind its name gives, or a `.txt` or `.csv` that holds a NUL byte without starting with a UTF-16 byte-order mark (a NUL past the first bytes is found only as the file is written).
- A file that was removed can still be opened for up to an hour by someone whose browser already holds it. That hour in the browser's cache also outlasts signing out, so on a shared computer the next person can open a file the last one viewed if they have its address (this matters once roles differ, from stage 5).
- A file name is cleaned of folders, control characters and direction marks and cut to 200 characters, so two files can end up with the same name shown.
- A record delete decides whether to remove files from the table definition it was given, so a file attached through an attachment field added in the same instant as its record's delete keeps its row (never read again; removed with its field or table).
- A database error while a table route looks up its table (`resolveTableContext` in server/src/access/context.ts) answers 500 "Something went wrong" rather than `busy`. This is true of every table route since stage 1, and now of the upload, file read and file count routes too; the fix is in one place but changes what every route calls. On the routes under `/api/reports/:reportId`, the lookup of the report itself answers `busy`; the table lookup that follows it is the one above.
- Delete dialogs (a record, a field, a table, an app, a form, a report) hold Delete and Cancel and ignore Escape until the server answers, so a delete request that never answers holds the dialog until the browser gives up on it; the person can still reload the page.
- Three rare deadlocks answer `busy` and are simply tried again: a record save that changes files while its attachment field or table is being deleted; the sweep expiring pending files while a field or table delete removes the same files; and two saves listing the same two pending files in opposite orders.
- A chart draws at most 50 groups and 8 lines, slices or parts of a stacked bar, and none for a summary cut off at 1,000 groups. A chart's value with no room beside its bar is not drawn. On a line chart of more groups than there is room to name, only every few are named.
- The narrowest screen the app is built for is 360 px. At 320 px a chart's text is about 10.5 px in a home tile and 11.7 px on the report page.
- A home tile shows its last result until a new read arrives.
- An export holds at most 50,000 records, and a summary of at most 1,000 groups. In a CSV file text is guarded by its first character only: text that starts with a space and then `=` is written as it is (LibreOffice shows it as text). Text is otherwise written to a CSV file as it is, since a CSV file is read by other programs too, where an added apostrophe would be wrong; a spreadsheet opening it may round text made of many digits (`12345678901234567890`) or drop leading zeros (`00123`), so the Excel file is the one to open in a spreadsheet when text fields hold long numbers or leading zeros. In an `.xlsx` file a day before 1900-03-01 is text. A file's name is the report's name with each of `\ / : * ? " < > |` made a space, then a space and the day; a name with nothing left is `Report`. In the WebKit the browser tests run, the saved file's name has `_` for each space (a real iPhone is still to check, under "Before real users").
- An export's download stops when the page is left, and the server stops making a file whose request is abandoned before the file is sent: its read is rolled back and its folder removed. A server process makes at most three files at once; a fourth is answered `Other files are being made right now. Try again in a moment.`
- A design change to a table waits for an export of it that is running, and while it waits, reads and saves of that table wait too (up to the export's length, a few seconds at 50,000 records).
- A list's print started from the browser's own menu while the print view is reading a page (the first reading or a `Try again`'s) prints one line, `This report was still being read when it was printed. Print it again once it says it is ready.`, and no records. A print cut at 2,000 records says so at its top, words its last group as `The first 600 of 700 records` when only part of it was read, with `Total for wheat, all 700 records`, and heads the closing totals `All 2,100 records`.
- A list's own report page printed from the browser's menu prints that page's records only, with a line beside the stamp, `Records 1–100 of 2,100, page 1 of 21. Use Print on the report to print every record.`; the `Open` links are not printed. A summary cut off at 1,000 groups says so on paper under its last group.
- Print is built for Letter and A4. On a smaller sheet the type is smaller and any value may break; where whole names, dates and totals still do not fit, the browser shrinks the sheet.
- A print taken while the report's records change can show figures from different moments: the pages are read one after another, and the report's totals are the first page's.
- A summary printed from a phone prints the narrow chart it was drawn with.
- In a saved PDF of a list's print, the text `<group> (continued)` lies under each group's heading: unseen on paper, but copied or read aloud from the file.
