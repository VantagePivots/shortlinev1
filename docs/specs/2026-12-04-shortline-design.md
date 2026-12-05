# Shortline Design Document (SHL-001)

2026-12-04 · Ben Calaway · Approved 2026-12-04

## What Shortline is

Shortline is a hosted app builder that replaces Quickbase at a flat monthly price. A customer defines tables, links them together, and gets forms, reports and automations on top, with no code.

It exists because Quickbase prices by the seat. Its Team plan lists at $35 per user per month on annual billing, plus a platform minimum fee (https://www.quickbase.com/plans-and-pricing). That is out of proportion for an operation holding a few thousand records.

The first buyers are farms and ag operations. The engine is general, but the launch templates cover work they already track on paper or in Quickbase:

- An equipment list with linked work orders
- Farm units with the inventory each one yielded
- Load sheet entry

The name comes from shortline equipment makers: the independents that build what the majors overcharge for.

## Goals, non-goals and anti-goals

Version one succeeds when a person with no coding skill can build a working linked-table app in an afternoon and run it from a phone.

**Goals**

- Tables with typed fields, defined by the customer
- Links between tables, with lookups and rolled-up totals
- Forms for fast entry, laid out for a phone first
- Reports: filtered lists, totals and charts
- Automations: when something happens, do something
- Roles that control access per table, per field and per record
- One flat price per account with unlimited users, tiered by record count
- Three ag templates at launch: equipment and work orders, farm units and yielded inventory, load sheets

**Non-goals for version one**

- Working without a signal. Shortline needs a connection.
- Installs on a customer's own server
- Native iPhone or Android apps. It runs in the browser.
- Custom code pages, scripting, or an integration marketplace
- Single sign-on and compliance certifications

**Anti-goals: these make it a failure even if it works**

- Per-user pricing or seat minimums
- An engine that only fits farms. Ag is the first market, not the only one.
- Depending on another vendor's license to sell it
- Setup hard enough that a customer needs a consultant

## Decisions made

| Decision | Choice |
| --- | --- |
| Name | Shortline |
| Who it is for | Anyone using Quickbase, with farms and ag operations first |
| Core features | Tables, linked tables, forms, reports, automations |
| Example apps | Equipment list with work orders; farm units with yielded inventory; load sheet entry |
| Use without signal | Online only |
| Hosting | Hosted by Shortline; customers sign up and pay monthly |
| Build route | Own engine, built from scratch |
| Pricing | Flat per account, unlimited users, tiers by number of records |
| Permissions | Per-table rules: roles limit which tables, fields and records each person sees |

## Approaches considered

Shortline is built as its own engine on Postgres and TypeScript. Five routes were weighed; two forks were workable and two were ruled out by their licenses.

| Route | What it gives | What it costs | Outcome |
| --- | --- | --- | --- |
| Own engine | Full ownership, free pricing, templates and permissions designed in | Slowest path to a first demo | Chosen |
| Fork Baserow | MIT-licensed core with grids, links and forms on day one | Large Python and Vue codebase; its paid features sit under a proprietary license, so permissions get rebuilt anyway | Workable, not chosen |
| Fork Grist | Apache 2.0 license, TypeScript | A spreadsheet at heart, one file per document; fights a forms-and-work-orders builder | Workable, not chosen |
| Fork NocoDB | Mature grid interface | Its license since 9 January 2026 restricts offering it as a paid or managed service | Ruled out |
| Fork Teable | Real Postgres tables underneath | AGPL-3.0 core, so changes to the served code must be published; automation is in its paid edition | Ruled out |

The own-engine route won for three reasons. Shortline is sold on price, so no other vendor's license can sit between it and its pricing. Customers hold little data, so there is no scaling problem an existing engine would solve. And the chosen per-table permissions would have to be written from scratch on either fork.

## How it works

An account holds apps, an app holds tables, and everything else hangs off a table: its fields, records, forms, reports, automations and permission rules.

### Accounts and apps

- An **account** is one farm or business. It is the billing unit and holds the users.
- An **app** is a group of related tables. A "Shop" app might hold Equipment, Work Orders and Parts.
- A customer starts an app blank or from a template, then changes it freely.

### Tables and fields

Each table has typed fields: text, number, date, checkbox, choice list, attachment, link to another table, lookup, rollup and formula.

Each account gets its own area in the database. Every customer table is a real database table, and every link is a real database relationship. This keeps data from different customers apart and makes reports plain database queries.

### Linked tables

A link field ties a record to a record in another table. A work order links to one piece of equipment; a yielded-inventory row links to one farm unit.

- Opening the parent record shows its linked records in a list, with a button to add another.
- A **lookup** pulls a field through the link, such as the equipment's serial number onto its work order.
- A **rollup** totals through the link, such as open work orders per machine or tons yielded per farm unit.
- Version one links one parent to many children. Many-to-many links come after.

### Forms

Every table has a default form. A custom form picks which fields appear, their order, which are required, and their default values.

Forms are laid out for a phone first: one column, large inputs, the right keyboard for numbers and dates. A load sheet form picks the farm unit and truck from lists, takes the weights, and saves in one tap.

### Reports

A report is a saved view of one table.

- **List:** filtered, sorted and grouped rows with subtotals
- **Summary:** counts, sums and averages by group
- **Chart:** bar, line or pie from a summary
- Each app has a home page that shows chosen reports side by side.
- Any report exports to a spreadsheet file or prints.

### Automations

An automation is a trigger, optional conditions, and one or more actions.

| Part | Version one options |
| --- | --- |
| Trigger | Record added; record changed; a field reaches a value; a date field arrives; a fixed schedule |
| Condition | Field comparisons on the record |
| Action | Send an email; add a record; update this record or a linked one |

Examples: a saved load sheet adds its net weight to the farm unit's inventory. A work order past its due date emails the shop foreman. Every run is logged with its result so a failed one can be found.

### Permissions

Each user holds one role per app. A role sets, for each table:

- Whether its records can be viewed, added, changed or deleted
- Which fields are hidden or read-only
- Which records are visible, by a rule such as "Assigned To is me"

The server enforces these rules on every read and write. They apply the same way to reports, linked-record lists, lookups, rollups and exports, so a hidden field never leaks through a side door. The account owner and app admins bypass role rules.

### Plans and billing

A plan is a flat monthly price with unlimited users and a cap on total records in the account. Shortline counts records per account, warns as the cap nears, and offers the next plan up. It never deletes or locks existing data when a cap is reached; it stops new records only.

### Technology

TypeScript runs both the server and the browser app, with Postgres as the database. The interface is one responsive web app for phone and desktop.

## Build order

Shortline is built in eight stages, and each one ends with something usable. After stage four the equipment and work order app can run on it for real.

1. **Foundation.** Accounts, sign-in, apps, tables, field types, a grid to view and edit records. The permission check sits in the data layer from this stage, with only owner and admin roles defined.
2. **Links.** Link fields, lookups, rollups, and linked-record lists on a record page.
3. **Forms.** Default and custom forms with the phone layout.
4. **Reports.** Lists, summaries, charts, app home pages, export.
5. **Permission rules.** The role editor and per-table, per-field and per-record rules on top of the stage-one check.
6. **Automations.** Triggers, conditions, actions and the run log.
7. **Templates and import.** The three ag templates, plus spreadsheet import with column matching.
8. **Billing and launch.** Plans, record counting, card payments, the sign-up site.

This is a large project. Each stage gets its own implementation plan and review before the next begins.

## Assumptions to confirm

- **TypeScript and Postgres** for the whole product, with React for the interface.
- **A separate database area per account,** with real tables and relationships, in place of one generic records table.
- **Spreadsheet import in version one.**
- **Email is the only outbound automation action** in version one.
- **One parent to many children** is the only link type in version one.
- **Formulas cover arithmetic, dates and text.** Matching Quickbase's formula language is not a goal.
- **One role per user per app.**
- **Sign-in by email and password** with a verified email address.
- **Stripe handles card payments** and subscriptions.
- **Nightly backups,** restorable for a single account without touching the others.

## Open items

- Trademark and domain check on "Shortline". Only a web search for same-name software has been done.
- Plan prices and the record cap for each tier
- Whether automations need text message alerts at launch, or email is enough
- Whether to import a Quickbase app's structure directly, beyond its exported tables
- Which cloud provider hosts it, and who answers customer support

**Left to the builder:** screen layouts, the exact formula function list, database indexing, attachment size limits, and the test approach for each stage.
