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
- The automation email limit is one number for every account (`AUTOMATION_LIMITS.mailsPerDay`, 200 a day); a mail provider's own rate limits and its bounces are still to meet.
- An account whose time zone is changed has its schedules follow at the next tick, and a schedule whose time already passed that day in the new zone can run twice that day or not at all.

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

## Roles, later

- Roles shared across apps, and copying a role.
- Groups of people.
- Field rules that depend on a record's values.
- A log of who saw what.
- Per-form permissions (who may use which form).
- Personal reports (a report only its maker sees).
- A record rule on a lookup, rollup or formula (`the machine's owner is me`): a rule can use only what a record holds itself.
- Nested rule groups.
- A person field's default on a form (`me`), a person field in a formula, a lookup or a rollup, and naming records by one.
- Changing a person's name after they joined, and removing a person from the account (their person fields would then read empty).
- A table added after a role was saved is closed to it and a field added later is shown to it, and nothing tells the designer when adding either.
- When a role hides a table's record-name field its people see `Record 12` and so on (the role editor says so), where naming records by the next field they can see would be friendlier.
- A link to a record the reader's rule hides shows `Record <id>` (a lookup through it reads empty).
- Deleting a record deletes the values and files of fields its role hides, counted nowhere in the question.
- A file opened in its own tab while seeing as a role is fetched as the designer.
- `Print` is hidden without the export right, and a person who can read a report on screen can still print the screen.
- Automations and roles, as stage 5 left them. Every automation route needs the right to design the app (`requireDesign`, with `'read'` for the three reads), and a role holder is refused each. The Automations section, the designer and the run log are drawn only for those the apps list says design the app, so not while seeing the app as a role. An automation reads and writes as the app (`automationContext`: a context with no `member`), so `authorize` must go on answering a context without `member` as unlimited. A save's answer holds nothing an automation read. A record an automation adds or changes carries the automation's id as `created_by` and `updated_by`, which is no person's id: a later stage that reads either as a person must expect an automation's id there. An outcome's words can name a record or a value, and only designers read the log. An email goes to whoever its design names, and where that is taken from a field (`An address held in a field`, `The person in a field`), anyone who may change that field chooses who is sent the email's fields, fields their own role hides included. A person recipient is emailed only while they are one of the app's people, and a person no longer in the account reads as an empty field.

## Automations, later

- Calling other systems (webhooks).
- Text messages.
- Approvals.
- A formula as an action's value, and a link set to the record the automation ran for.
- An action that sets a Person field.
- A dry run of an automation on a chosen record.
- A schedule that runs once when any record meets its conditions.
- An email's bounce. Today a mail the provider took is `Sent`, whatever became of it.
- An email in anything but plain text.
- A literal `{Name}` in an email that is also a field's name: it is always replaced.
- Copying a record's files.
- `Select all` in `Only when one of these changes`.
- Turning an automation on or off from the app page's list (today only in the designer).
- A filter of the run log by record and by day.
- A run log entry that links to the records its actions wrote (it names them in words).
- A `date` trigger looks at the records whose date is the due day when the tick comes: a date changed after that day's time has passed gets no run for that day.
- `changed` and `reaches` are judged when the record itself is saved: a lookup or rollup that changes because another table's record did sets nothing off.
- An automation that adds a load's weight to its farm unit does not take it back when the load is changed or deleted; a rollup field is the tool for a total that follows its records.
- A save that sends a list of files for an attachment field counts as a change even when the list is the same.
- A run's actions are run for the record as it is when the worker takes the run, a moment after the save, not as it was at the save.
- Runs are run in the order they were queued by one server process; with more than one process two runs for one record can run out of order.
- A server stopped between sending an email and noting it sends that one email again when the run is taken again.
- Each tick reads every date and schedule automation of every account (one indexed statement); at many thousands of accounts it should read only the automations whose time of day lies in the tick's window.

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
- A role holder's request reads their role, the app's tables and its fields before anything else, every request, so a changed role is followed at once: a few statements more than the owner's (whether they are an App admin, their role, and the app's tables and fields). A cache keyed by the role's version would save them.
- Record rules, measured again on the finished build on the development machine (two cores, busy with other work), with every statement's plan logged with `analyze` and timing off, seven runs each after one to warm up: Work Orders of 50,000 records (a link to 5,000 machines with its index, a status, a date, a cost and a person field with its index) and ten people, one of whom holds 5,000 of the work orders and another 500, read through the server's own routes, as the owner and as the role `Assigned To is me` seen as each of the two. **Open work orders by machine**, a summary: 72 to 126 ms with no rule, 9.4 to 14.6 ms for the person with a tenth of the records, 1.4 to 1.8 ms for the person with a hundredth. Page 1 of the same as a list grouped by machine (both its statements): 94 to 116 ms with no rule, 11.2 to 16.1 ms and 2.4 to 3.9 ms. The rule is written bare (`"f_…" = $n::uuid`), so the planner uses the person field's index; inside `coalesce(…, false)`, as a report's own filter is written, it estimated half the table and never used it (29 to 102 ms at a hundredth while planning). The index is 344 kB beside a table of 7.7 MB. A rollup over the ruled table (a machine's sum of Cost over the work orders its reader may see): a grid page of 50 machines, 0.7 to 1.0 ms with no rule and 0.7 to 0.9 ms with it; all 5,000 machines sorted by the rollup for a page of 50, 43 to 63 ms with no rule, 42 to 77 ms with it, and 46 to 53 ms when Equipment has a rule of its own as well. A total is worked out for each reader and can be kept for none. Not measured: a rule of twenty conditions, `any` rules, a report's own filter beside a rule on real data, many role holders reading at once.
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
- Automations, measured on the development machine (two cores, with other work running beside it, load average 7 to 9) against a server started with `tsx`, statements read from the server's log with `log_statement` on in a scratch database, six runs each after one to warm up. A load saved through `POST /api/tables/:tableId/records`: with no automation on its table, 11 to 43 ms and 12 statements; with one automation with no conditions, 18 to 59 ms and 13 statements (the run's enqueue is the one more); with ten automations each with three conditions on formulas (Net > 0, Tons > 1, Heavy ticked), 24 to 53 ms and 14 statements (one statement judges all ten after the insert, one queues their runs). Some samples of the last two counted one to seven statements more: the worker's, taking the run as the save answered. From a save's answer to its run being `done`: 11 to 40 ms for the one automation, and 117 to 405 ms for the last of the ten runs. A schedule matching 1,000 records (each run setting a date field to today): 10.3 s from its tick to its last record's run being done, 1,001 runs (the finding run and one for each record), all `Done`. With no automation at all a server sends 18 statements a minute when idle: one each 5 seconds for the worker's pass (12) and six for the tick. Not measured: a second server process, a real mail provider, a save on a table whose conditions use a lookup or rollup over many records.
- Each server process runs its own worker and tick (the tick's advisory lock keeps two from queueing the same minute, and `skip locked` two from taking one run), but a second process has not been run. The tick and the log's sweep each run once when the server starts as well as every minute and every hour.
- The worker's runs share the pool of ten connections with requests, and a tick holds one connection for its lock while it reads with another, so two of the ten for the length of a tick.
- The log's hourly sweep numbers every run of every app (`row_number() over (partition by app_id order by id desc)` over the whole table) to keep 10,000 an app; with many accounts it should walk app by app.
- A schedule that runs for each record finds its records as a report does: at 100,000 records it reads and sorts them all before taking the first 1,000.
- The `/api/dev/…` routes (the last email, `settle`, `tick` and `mail-refused`) exist only with `SHORTLINE_DEV=1`.
- While the console mailer is in use (development, with no mail provider), the server's output holds each automation's mail whole (its addresses, subject and message), and the last 50 mails are kept in memory for the development routes (`/api/dev/last-email`).

## Stage 7 (import)

- Attachments in import.
- Imported dates must be held to years 1 to 9999. A date column can hold dates outside them, and a list sorted by a date field holding one fails after its first page.
- Records imported through `RecordStore` set off automations like any others, 50,000 imported records being 50,000 runs. Import needs to say whether it does, or to write without the watcher.

## Known limits

- Dropped fields still count toward Postgres's 1,600-column limit per table.
- Numbers beyond about 15 significant digits display rounded.
- A stored number of more than 15 significant digits reaches a page rounded, because record values travel to the page as JSON numbers. The pages send a number as the text that was typed, so nothing is rounded on the way in.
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
- After a reload that keeps what was typed (offered after a refusal seen twice or a form that changed under the page), a typed value that someone else also changed in the meantime overwrites theirs on the next Save, without a conflict being shown: the reload takes the fresh record's version. The same holds for an attachment field's list of files: a file they added meanwhile is removed by the next Save, and one they removed makes the Save fail with "That file is no longer available. Add it again."
- An upload the server refuses part way (over 25 MB, or not what its name says) is cut off, and a browser may then report a lost connection in place of the server's message. The browser's own checks of size and extension come first, so two things meet this: a file that hides what it is (one whose bytes are not the kind its name gives, or a `.txt` or `.csv` that holds a NUL byte without starting with a UTF-16 byte-order mark; a NUL past the first bytes is found only as the file is written), and an upload refused before its file is read (a role that may not change the record, or seeing the app as a role).
- A file that was removed can still be opened for up to an hour by someone whose browser already holds it. That hour in the browser's cache also outlasts signing out, so on a shared computer the next person can open a file the last one viewed if they have its address.
- A file already viewed may still open from that browser for up to an hour after the right to it is taken away, by a role or a rule (a person who has viewed a photo could have kept it anyway).
- A file name is cleaned of folders, control characters and direction marks and cut to 200 characters, so two files can end up with the same name shown.
- A record delete decides whether to remove files from the table definition it was given, so a file attached through an attachment field added in the same instant as its record's delete keeps its row (never read again; removed with its field or table).
- While a route looks up its app or its table (`resolveAppContext`, `resolveTableContext` in server/src/access/context.ts), a statement stopped by the time limit or ended by a deadlock answers 503 `busy`; any other database error there answers 500 "Something went wrong".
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
- A field can't be deleted, and a choice can't be removed from it, while a role's record rule uses it: the change is refused and names the roles. If a stored rule still stops fitting its table (only a damaged definition can do that now), the table is closed to that role until the rule is saved again.
- A person's role is read once per request: a request already running when the role changes finishes under the old one.
- `?` is the placeholder in a `SqlFragment`: a role's rule is made by `ruleFragment` alone, which writes no `?` of its own (its test counts the placeholders for every kind and condition), and typed text is always a bound value. A later condition whose SQL needs a literal `?` (a JSON operator) must be written another way.
- Answers only designers receive name what they name whatever a role hides, since a designer sees every field: a field's dependents and the lists its delete takes it off, the formula editor's checks and refusals, and the file counts of the field and table delete questions. A record's own delete question counts the files its reader sees; deleting the record deletes all of them.
- After a refusal seen twice, `Reload` on the record page (and `Reload the form` on a form) reads the table, and so the person's rights, again and keeps what was typed while the role still allows the change. Once the role no longer allows it, the reload shows the saved record, or the page's sentence about what the role can't do, and what was typed is dropped: nothing typed could be saved any more.
- A person who loses their place in an app stays named on the records they held, and a stored `is <that person>` condition, in a report or a role's rule, keeps matching those records.
- A form's default on a field its writer's role hides or makes read-only is given by the app, not by the writer: the new record gets the form's stored default, and a value sent for that field is refused. The writer's page shows a read-only one as the value it will get; a hidden one is saved into a field the writer cannot see.
- In a person picker a role holder reads the email of anyone who gave no name, and the email beside the name of anyone whose name another person of the app shares.
- A gone link given by a form is told to the owner together with their other problems on the form, not on its own after them.
- While a designer sees an app as a role, the pages show what the role's people may do (New record, Save, Delete, forms) as the role allows it; every write to what the role can see is refused 403 in the words `You are seeing this app as a role, so nothing can be changed.`, with what was typed kept and no `Reload`; a write to what the role cannot see is not found, as it is for the role's people.
- A save of an automation whose body, checked again under the locks, reads or writes a table it did not lock (what it reads through changed between the first check and the locks) is answered `busy` (`Someone else is changing this app. Try again.`) and writes nothing, so an automation never stores a table it uses that its save did not hold.
- An automation's runs are delivered at least once and each write once. A run left by a stopped server is taken again ten minutes after it was claimed.
- A failed run is run again as the automation is now. An email's recipients are noted by their place in its list, so a list or an address changed before `Run again` can skip the wrong one. A mail provider that delivers after the 30-second timeout leaves that mail uncounted, the run failed, and `Run again` sends it again.
- `Run again` on a schedule's run that found its records queues only the records not already queued for that day.
- Deleting an automation deletes its run log.
- A schedule's day of the month past the month's end runs on its last day. A time of day the clocks skip runs just after the gap, and one they repeat runs once. A server down for more than 24 hours over a schedule's time does not run that morning. The tick comes up to a minute after the time of day.
- Deleting an automation while a tick is queueing it fails that minute's tick, and the next tick queues what it missed. An automation whose stored trigger cannot be read is not ticked, and the server's log warns of it at every tick.
- Three more rare deadlocks answer `busy` or are tried again: a run's write racing the delete of its own automation; an automation's save racing a delete of a table it names; two runs writing the same two records in opposite orders.

