# Shortline

Shortline is a hosted app builder for farms and small businesses that want to track their own work in tables, fields and records instead of paying for a big database product. It is built to be used from a phone as easily as from a desktop.

## What it does

People sign up, create apps, and build tables out of fields (text, number, date, checkbox and choice list), then add and edit records in a grid or on a record page. Three more kinds of field connect tables. A link field points each record at a record in another table, picked by searching the target's records. A record is shown in links and in the picker by its name, which comes from the table's first plain field unless the table's designer chooses another field from that field's menu. A lookup field shows a field of the linked record, such as a work order showing its machine's serial number. A rollup field counts, totals, averages or finds the smallest or largest of a number or date field across the records in another table that link here, such as a machine's number of work orders and their total cost. A record page lists the records that link to it and can add a new one with the link already filled in. A formula field works out a value from the other fields of the same record, such as a service due date from the last service date, an overdue flag from that date and today's date, a work order's total from its hours, rate and parts cost, or a load's name from its date and ticket. Formulas are written with field names in square brackets, are checked as they are typed, and show the kind of result (number, text, date or yes/no) or what is wrong and where. A formula's value is read-only and is computed whenever records are read. A formula that uses only its own table's plain fields (text, number, date, checkbox and choice), directly or through other such formulas, can be shown by a lookup, totalled by a rollup and be the field a table's records are named by; a formula built on a lookup or rollup can't be used in those places. Changing a formula is refused if it would stop another field that depends on it from working. `today()` uses the time zone of the account, taken from the browser at sign-up. A record that other records link to cannot be deleted until those links are removed, and a table that other tables' fields depend on cannot be deleted either.

Every table has a default form with all the fields a record can be given, and designers can add custom forms that choose which fields appear and in what order, make more of them required, give them starting values (a date can start as today, in the account's time zone), fill some in without showing them, and keep chosen values such as a farm unit and a truck for the next entry. Forms are laid out for a phone: one column, large inputs and the number keyboard for numbers. `Save and add another` saves and opens the next entry at once. An app's custom forms are listed first on its page.

A table can also have attachment fields, which hold up to 20 files each on a record: photos (JPEG, PNG, WebP, GIF, HEIC/HEIF), PDFs, plain text and CSV in any common encoding (UTF-8, UTF-16 with its byte-order mark, or a Windows code page as Excel saves it), and Word and Excel files as `.docx` and `.xlsx` (not the older `.doc` and `.xls`), up to 25 MB each. Files are added on a form or a record page with `Add files`, or on a phone with `Take photo`; a photo larger than 2400 px on its longest side, or over 2 MB, is redrawn in the browser at no more than 2400 px before it is sent (a GIF is sent as it is), and each file shows its progress and can be cancelled or tried again. The grid shows the first two files of a field and how many there are. The server decides what a file is from its bytes, refuses kinds that could run in a browser, and serves files only to people who may see their record. Deleting a record, a field or a table deletes its files.

Each table can have up to 100 saved reports. A list report shows chosen fields of the records that match its filter (up to 30 fields), sorted by up to three fields, optionally grouped by one field (a date by day, week, month, quarter or year) with each group's count, and with sums, averages, smallest and largest values of its number fields for each group and the whole report (up to 20 totals), 100 records a page. A summary report groups the records by one or two fields and shows each group's count and up to five sums, averages, smallest or largest values, with a grand total; it shows at most 1,000 groups of its two levels together and says when more were left out. A filter is all or any of up to 20 conditions, each a field, a condition that fits the field's kind (`is`, `contains`, `>`, `is on or before`, `is any of` up to 50 choices, `is empty` and so on) and a value (text of up to 200 characters, a decimal number, a choice, a linked record, or a date). Dates can be compared with a day or with named periods such as today, this week, this month or the last 30 days (the last or next 1 to 366 days), worked out in the account's time zone, with weeks starting on Sunday. A negated condition such as `Status is not Done` also finds the records with no value. Text `is` and text groups both ignore case and the white space around a record's text, so `is Corn` finds exactly the records of the group that `Corn`, `corn` and `CORN ` fall in; the group is named by the spelling most of its records use. Reports are designed on a phone-sized page with a preview, opened from the table page or the app page, shown as a table on a desktop and as cards on a phone (a summary is a table on both, scrolling sideways in its own box on a phone), and read through the same rules as every other read; totals are worked out by the database as exact decimals, and an average is rounded to 4 places. A field a report filters, sorts, groups or totals by can't be deleted until the report stops using it; a field a list only shows is taken off the list when it is deleted, unless it is the only field the list shows, which stops the delete as well. A report whose table changed under it (a formula that now gives another kind of result, say) says which parts need changing instead of running. A report that runs longer than `STATEMENT_TIMEOUT_MS` answers "This report took too long to run. Narrow its filter and try again."

The API is Fastify on Postgres, the web app is React with Vite, and everything is TypeScript.

## Prerequisites

- Node 24 or newer
- Docker, for the local Postgres 16 database (or your own Postgres 16+, see below)

## Run it

    npm install
    npm run dev

`npm run dev` starts Postgres with Docker Compose and waits until it accepts connections, then runs the API on http://localhost:3000 and the web app on http://localhost:5173. The API runs its database migrations each time it starts. Open http://localhost:5173 and sign up. In development the verification email is printed in the API's console output. The dev scripts set `SHORTLINE_DEV=1`, which turns on a development-only email route and allows cookies without `Secure`; never set it on a real server.

Without Docker, point the dev servers at a Postgres you already have:

    npm run dev:local

The database must use the UTF8 encoding: text lengths, capitals and the order text sorts in all come from Postgres. The API checks this when it starts and stops with a message if the database is not UTF8. The project is tested with the `en_US.UTF-8` locale that the `postgres:16` image uses by default, which is also what Docker Compose runs here.

Settings come from the environment, or from a `.env` file in the repository root (copy `.env.example`):

| Variable | Default |
| --- | --- |
| `DATABASE_URL` | `postgres://shortline:shortline@localhost:5432/shortline` |
| `PORT` | `3000` |
| `PUBLIC_URL` | `http://localhost:5173` with `SHORTLINE_DEV=1`; required otherwise |
| `SHORTLINE_DEV` | `1` in the dev scripts; unset everywhere else |
| `STATEMENT_TIMEOUT_MS` | `15000` |
| `FILES_DIR` | `./data/files` with `SHORTLINE_DEV=1`; required otherwise |
| `ACCOUNT_FILE_QUOTA_BYTES` | `5368709120` |

`PUBLIC_URL` is where people reach the web app, and emailed links start with it. Without `SHORTLINE_DEV=1` the API refuses to start unless `PUBLIC_URL` is set.

`STATEMENT_TIMEOUT_MS` is the longest one database statement of the API may run, in milliseconds, a whole number from 1000 to 120000. A record read or write that runs longer is stopped and answers "That took too long. Try again. If this table has long formulas, shortening or removing one will help." A design change that runs longer, or waits that long behind another change or a long read, is stopped too, changes nothing, and answers "Someone else is changing this app. Try again." The migrations the API runs when it starts are not held to it. The API also turns Postgres's JIT compiler off for its own connections, which on the long expressions formulas make cuts the time and memory of a sorted read by half or more; nothing needs changing in the database for either setting.

Attached files are kept in the directory `FILES_DIR` names, one folder per account. The API refuses to start when it cannot create or write that directory. Back it up together with the database: a database restored without its files has records whose files cannot be opened, and files restored without their database are never shown. `ACCOUNT_FILE_QUOTA_BYTES` is the most bytes of files one account may hold; an upload past it answers "This account's file storage is full".

## Test

Start Postgres first, unless you already have one at the default URL:

    npm run db
    npm test

runs the shared, server and web test suites. The type checks run per workspace:

    npm run typecheck -ws --if-present

The server tests need Postgres running. They read `TEST_DATABASE_URL` (default `postgres://shortline:shortline@localhost:5432/shortline`) and create a throwaway database for each test.

    npm run e2e

runs the Playwright tests in three projects: `desktop` (1280 x 800 Chromium), `phone` (360 x 740 Chromium) and `phone-webkit` (the same size in WebKit). Ten tests run in `desktop` and eleven in each phone project: eight app tests in every project, a ninth in the two phone projects only, and two small checks of the error guard (below) in every project. The first builds an Equipment table and edits a record. The second builds Equipment and Work Orders with link, lookup and rollup fields and checks the linked list and the link picker. The third chooses the field a Loads table's records are named by and checks the picker before and after. The fourth covers formula fields: a service due date and overdue flag on equipment, a work order total rolled up to its machine, loads named by date and ticket, the formula editor on a phone, and the refusal of a change that would break a dependent field. The fifth designs a load entry form and fills it in: it keeps a farm unit and a truck for the next entry, fills in the date without showing it, checks that leaving a half-filled form asks first, then changes the form (one field taken off it and the form renamed) and checks the app page and the form follow. The sixth attaches files: a load entry form that requires a photo of the scale ticket refuses to save without one and refuses a web page named as a photo; a photo taken with the phone turned is shrunk, shown upright with its thumbnail, tried again after one failed upload, saved, opened from the record and removed; two pictures and a PDF are attached to a work order, and deleting the record removes them. The seventh builds the shop foreman's Open work orders by machine (Status is not Done, grouped by Equipment, sorted by Due, Cost totalled), previews and saves it, checks each machine's count and total and the report's total, turns it into Overdue work orders with `Due is on or before today`, opens it from the app page, opens a work order from it, and checks that the Equipment field can't be deleted while the report groups by it. The eighth builds the farm manager's Loads this month by farm unit, nested by day, and checks every count, sum and average and the grand total. These two run in a fixed-offset time zone where it is about midday when the run starts, so their "today" and "this month" hold whenever they run. That zone's day is always UTC's, so the server tests check the zones: `report-filter.test.ts` sets an account's zone and reads `today` through the store, `report-dates.test.ts` checks `todayIn` against the database's own date in 11 zones, and `report-groups.test.ts` runs reports in database sessions set to zones far from UTC. A ninth runs in the two phone projects only: one save is answered busy and one as a session that ended, and it checks that the message is on the screen, that what was typed is kept, that signing in again through the dialog carries on, and that `Try again` saves; in the form designer it checks that the message sits in the bar with Save and nothing covers it. Every test also fails if the page raises an error or logs one to the browser console, apart from a 4xx or 5xx answer from the API that the app handles and shows; a script or stylesheet that fails to load still fails it. A fetch to the API that the browser cancels because the page is being left is not counted either (WebKit reports it as a page error). Two short tests in `e2e/guard.spec.ts` check which messages the guard lets through and which it still fails. It drops and recreates a database named `shortline_e2e` on the same server as `TEST_DATABASE_URL`, then starts the API on port 3000 and the web app on port 5173, so stop `npm run dev` first. The API keeps the run's files in `shortline-e2e-files` under the system's temporary directory, emptied before each run. Full-page screenshots are written to `e2e/screenshots/`.

The first time, install the browsers Playwright uses:

    npx playwright install chromium webkit

To use an installed Google Chrome instead of the bundled Chromium, set `E2E_BROWSER_CHANNEL`:

    E2E_BROWSER_CHANNEL=chrome npm run e2e

## Where things are

- `shared/` types and rules used by both sides; `shared/src/forms.ts` holds the rules for what a form may contain and which fields it asks for, `shared/src/files.ts` holds the limits and rules for attached files, and `shared/src/filter.ts`, `shared/src/dates.ts` and `shared/src/reports.ts` hold the filter model, named periods and date buckets, and the rules of a report
- `server/` the API; `server/src/forms/` stores and saves through forms; `server/src/files/` stores, checks, serves and sweeps attached files; `server/src/reports/` stores and runs reports, which read through `RecordStore` (`reportPage`, `summarise`)
- `web/` the web app; `web/src/forms/` has the form designer and the fill-in page; `web/src/files/` has the attachment input and the upload code; `web/src/reports/` has the report page, the designer and the filter builder
- `e2e/` the browser tests
- `docs/specs/` the design
- `docs/plans/` the implementation plans
