# Shortline Stage 8 (Billing and launch) Implementation Plans

Stage 8 is built as two plans, one after the other, because it does not fit one plan at the depth the earlier stages were planned at (thirty-one tasks against a limit of eighteen):

- **Stage 8a: plans, the record cap, account states, payments and mail.** What an account pays for and what happens at its edges: the three plans as data, an exact count of records, the cap, the trial, a failed payment and a paused account, the payment provider behind an interface with a stand-in and a Stripe adapter, the account page, and every email Shortline sends through one queue and an SMTP mailer.
- **Stage 8b: the site, the items left "before real users", backups, running it, and the launch checklist.** What a stranger meets and what the owner of Shortline needs to run it: the public pages, password reset and the other account-keeping left over from stage 1, the production start-up checks, backup and restore of one account, the operator's command, the deployment guide, and the checklist of what only the owner of the business can supply.

8a is built first and 8b starts from its end. Each plan has its own task table, constraints, contract, messages, decisions and "Done When". Neither needs a Stripe account, a mail provider, a host or the real prices to pass its tests: each is built up to the place where one of those goes in, and `docs/launch-checklist.md` (8b, Task 15) says for each what is supplied, where it goes and what proves it.

---
# Shortline Stage 8b (The site, account keeping, backups, running it, and the launch checklist) Implementation Plan

**Goal:** A stranger can find Shortline, understand it, and be working in it the same afternoon; and the owner of Shortline can run it and knows exactly what is still his to supply. A farm office manager opens the site on her phone: what Shortline is and who it is for, the three templates with pictures of them as they really are, and the price next to what paying by the seat costs her twelve people, as arithmetic she can check (`12 × $35 = $420 a month` beside `$29 a month for everyone`), with the other product's listed price, its source and the day it was read. She signs up, verifies her address from the email, picks **Load sheets** and is entering loads, with no card asked for. Weeks later she forgets her password and chooses a new one from an emailed link that works once, for an hour, and signs every device of hers out. A mechanic invited last week who never got the email is sent it again; an invitation made by mistake is taken back. The owner of Shortline lists the accounts with their plan, records and state from a command, gives one a plan by hand, sends a test mail, and restores last night's backup of one account into a scratch database without touching any other. The server refuses to start for real with development settings, and keeps sign-up closed while the terms and the privacy notice are still to come. `docs/launch-checklist.md` says, for the Stripe account, the prices and caps, the mail provider, the host, the legal text, the name and domain check, the support address and the checks on real devices: what is needed, where it goes, and what proves it.

**Architecture:** The public pages are four documents with no script (`/`, `/pricing`, `/terms`, `/privacy`), written as functions that return HTML and built by a small Vite plugin of our own: served by the development server and emitted by `vite build` beside the app, whose own entry becomes `app.html` and whose list of apps moves from `/` to `/apps`. They read the plans from `shared/src/plans.ts`, the comparison and the support address from `shared/src/site.ts`, and the legal text from two plain files, `shared/legal/terms.txt` and `shared/legal/privacy.txt`, which the server reads too: while either starts with `TO COME`, or the support address is still the example one, a server that is not in development answers `GET /api/site` with `signUpOpen: false` and refuses sign-ups. Password reset reuses the tokens sign-up and invitations use (`core.email_tokens`, hashed, single-use), with a third purpose; a reset ends every session of the person. Throttles are counted in one small table by what is being done and for whom (an email address, an account, a network address). Every mail goes through 8a's queue. `runMigrations` holds a Postgres advisory lock; the health check has a connection of its own; `RecordStore`'s reads pass a gate that lets one account run four at once. A backup of one account is a folder: its rows of every `core` table that hangs off `core.accounts` (found from the catalog's foreign keys, written as JSON lines), its own schema as `pg_dump` wrote it, and its files; a restore puts all three into a named database that does not yet hold that account, or nothing. The operator's command is a process run on the host with the server's own environment, over the same service functions the routes use; no route reaches it.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No dependency is added to any workspace. Backup and restore run PostgreSQL's own `pg_dump` and `pg_restore` (version 16 or newer), which the host has with its database.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 8b scope against the spec:** build-order item 8's "the sign-up site"; the assumptions "Sign-in by email and password with a verified email address" and "Nightly backups, restorable for a single account without touching the others"; the open items "Trademark and domain check", "Plan prices and the record cap for each tier" and "Which cloud provider hosts it, and who answers customer support", each brought to the place where the owner answers it (the launch checklist). Of `docs/notes/stage-1-carryover.md`, "Before real users", these lines are built: resend verification email; resend and revoke invitations; password reset and change; purge old `login_failures` rows; throttle sign-up and invitations; an advisory lock around migrations; CI running the tests and type checks; renewing an active session; the request timeout in `api()`; the per-account limit on concurrent record reads and a separate connection for the health check. Everything else of that list stays there; Task 15 says of each line that bears on launch (virus scanning, the real-device checks, the measurements) where it stands. The notes' section "Stage 8 (account settings)" (a time zone screen, a week-start setting, an S3 file store, storage tiers) is not built and is renamed "After launch (account settings)". Out of scope: an operator web page, usage analytics, a status page, deleting an account from the web.

## Tasks

Two lanes, as in 8a: **S** touches `shared/` and `server/`, and here also `scripts/`, `deploy/`, `docs/deploy.md`, `Dockerfile`, `compose.prod.yml`, `.github/`, `.env.example` and the root `package.json`; **W** touches `web/` and `e2e/`, and in the last checkpoint `README.md`, `docs/notes/` and `docs/launch-checklist.md`. Task 1 is the contract. S builds 1, 2, 3, 4, 5, 11, 12, 13, 14; W builds 6, 7, 8, 9, 10, 15.

| # | Lane | Task | Depends on | Checkpoint |
| --- | --- | --- | --- | --- |
| 1 | S | Shared: the site's figures, the legal text, the words of account keeping; the API contract | | both lanes start here |
| 2 | S | Starting for real: migrations under a lock, the production check, sign-up closed while the legal text is to come | 1 | |
| 3 | S | A forgotten password, a changed password, and the verification email sent again | 1 | |
| 4 | S | An invitation sent again and taken back | 3 | |
| 5 | S | Throttles, the purge, and a session renewed while it is used | 3, 4 | |
| 6 | W | The site: four pages with no script, and the app's own pages from `/apps` | 1 | |
| 7 | W | Signing up from the site, and a first app from a template | 1, 6 | |
| 8 | W | Checkpoint A: found, read, signed up, verified, a template picked and a load entered; the site's pictures | 2, 6, 7 | **A** |
| 9 | W | A forgotten password, a new password, the two emails sent again, and a request that is never answered | 1, 6 | |
| 10 | W | Checkpoint B: a password reset, an invitation sent again and taken back, on a desktop and two phones | 3, 4, 5, 9 | **B** |
| 11 | S | A health check with a connection of its own, and a limit on one account's reads at once | 5 | |
| 12 | S | Backup and restore of one account | 11 | |
| 13 | S | The operator's command | 12 | |
| 14 | S | Running it: the deployment guide, the service and its timer, a Dockerfile, CI | 13 | |
| 15 | W | Checkpoint C: the launch checklist, README and notes, the whole suite | 10, 14 | **C** (end to end, and the hand-over) |

Browser tests are written in Tasks 8, 10 and 15 only.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No dependency is added and the lockfile does not change.
- Nothing in this plan needs a Stripe account, a mail provider, a host, a domain or the real prices to pass its tests. Where one of them goes in, the code reads it from the environment or from one named file, the test uses a stand-in, and `docs/launch-checklist.md` has the line for it.
- Nothing on the public pages is invented: no customer, quotation, logo, count of users, award or claim of what others pay beyond the one listed price, which is written with its source and the day it was read. A template's picture is a screenshot of that template as the app draws it. Task 6's test `nothing on the site is made up` reads the pages for the words that would give such a thing away.
- A figure is written once. A plan's name, cap and price come from `PLANS`; the trial's length from `TRIAL_DAYS`; the other product's price from `SEAT_PRICE`; the support address from `SUPPORT_EMAIL`; every limit of a throttle from `THROTTLES`. No page, email or message repeats one as a literal.
- SQL names come only from `server/src/tenant/names.ts` (`qualified`, `schemaName`, `quoteIdent`); the backup's `core` table and column names come from the catalog and pass `quoteIdent` or the backup stops. Every value is a bound parameter. An id from another account answers `not_found`.
- Errors are `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422, `rate_limited` 429 (as sign-in already answers), `busy` 503, in the `ApiError` shape, in words a farm office can act on.
- No route says whether an address has an account. `POST /api/auth/forgot` and `POST /api/auth/resend-verification` answer the same 202 and take the same time's worth of statements for an address nobody has, one that is not verified and one that is; a throttle counts requests for an address whether or not it exists. A token is kept hashed, works once, and is spent in the statement that reads it.
- Design locks: nothing in this plan takes one. `runMigrations` holds the advisory lock `MIGRATE_LOCK` and nothing else; a restore writes a database that has no server on it for that account. The lock-order comment at the top of `server/src/schema/service.ts` is unchanged.
- Mail is written with `queueMail` in the transaction of its cause (8a) and never sent by a route.
- The clock is never read inside a rule: throttles, the purge, session renewal and the backup's stamp take `now` in their options. Tests pass a fixed `now`.
- The operator's command and the two backup commands are not reachable from the web: they are processes started on the host, they read the same environment the server does, and no route, page or message names them.
- One responsive web app, phone first, and the public pages keep its rules: 360 px wide with no sideways scroll; every link that acts as a button and every control at least `var(--tap)` (48 px) tall; a visible label on every input; held buttons through `holdProps` with a guarded handler, never `disabled`; focus never left on the page body; a fresh keyed alert per failure; a status line that exists before its words; a page reached after a save puts focus on its heading once. The public pages run no script, load no font and no stylesheet of their own request, and each is under 30 KB before its pictures.
- Words people see are app, table, field, record, form, report, list, summary, chart, role, automation, template, plan, trial and account. They are never column, row, query, widget, dashboard, entity or schema, and for this stage never token, session (but in `Your session ended`, which exists), throttle, rate limit, backup id or tenant.
- Tests are real code that can fail. Server: Vitest against real Postgres, harnesses closed with `trackHarnesses()`; no test waits on a clock but the two named in Tasks 9 and 11, which wait a time limit of a fraction of a second. Web: Testing Library through `renderApp`, `mockApi`, `mockApiHolding`, `mockApiGated`; no sleeps; waited focus assertions; replaced globals and timers restored. Browser tests in `desktop`, `phone` (360 x 740) and `phone-webkit`, in the three checkpoint tasks only; `e2e/guard.ts` is not changed. Every behaviour has a test that fails without it.
- A task lists every existing test file whose expectations it changes. After every S task `npm test -w shared && npm test -w server && npm run typecheck -ws --if-present`; after every W task `npm test -w web && npm run typecheck -ws --if-present`; a checkpoint runs `npm test && npm run typecheck -ws --if-present && npm run e2e` and reports the counts per project.
- Components are written as the code base writes them. Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after. Nothing in the repository says or hints how the code was produced.

## Review Focus

1. **A reset link used twice, used after an hour, used after a newer one was asked for, or asked for by someone else.** It works once; an older link stops working when a newer one is made; every session of the person ends, on every device; the person is told by email that the password changed; and nothing the routes answer or take time over says whether the address has an account (Task 3, `a reset link works once, for an hour, and only the newest`, `asking says the same thing whoever the address is`, `a reset ends every session of the person`).
2. **Somebody hammering the doors.** The fourth reset email to one address in an hour, the eleventh sign-up from one connection, the twenty-first invitation of an account and the fourth to one address are each refused in words that say when to try again, while everyone else carries on; behind the reverse proxy a visitor is counted by their own address, not the proxy's (Task 5, `each throttle refuses past its limit in words and lets everyone else through`, `behind the proxy a visitor is counted by their own address`).
3. **The public pages on a phone with a weak signal and no script, and a figure changed in one place.** Each page is one document under 30 KB with its style inside it, no script, and pictures that load late with their sizes known; with a plan's price or the other product's price changed in its one file, the site, the sign-up page and the comparison's arithmetic all follow (Task 6, `each page is one small document with no script`, `the arithmetic is worked from the figures, wherever they are changed`).
4. **A restore that must not hurt.** Into a database that already holds the account: refused, nothing written. Made at another version: refused. Failing half way: nothing of the account is left behind. Succeeding: the account's rows, records and files are the same as they were, its owner can sign in, and the other account of the source is in neither place it should not be (Task 12, `one account is restored into a scratch database, the same as it was, and the other is untouched`, `a restore is refused where it would overwrite, at another version, and leaves nothing when it fails`).
5. **A real server started with what a developer left behind.** Every problem is named at once, not one per start: the stand-in payment provider, mail that only goes to the log, an address that is not `https`, the development database password, a test key, no `TRUST_PROXY`. And with everything right but the legal text still to come, the server starts, serves everyone who has an account, and takes no new sign-up (Task 2, `a real server names everything a developer left behind, at once`, `sign-up is closed while the legal text is to come`).

---

## File Structure

```
shared/src/site.ts                           SUPPORT_EMAIL, SEAT_PRICE, COMPARE_PEOPLE, seatCost, compareLines, readLegal, LegalText, SiteState, trialPromise
shared/src/auth.ts                           AUTH_MESSAGES, THROTTLE_MESSAGES, inviteSentAgain, inviteTakenBack
shared/legal/terms.txt, shared/legal/privacy.txt     the legal text; `TO COME` until the owner supplies it
shared/package.json                          the exports "./site" and "./auth"
shared/test/site.test.ts, auth.test.ts
server/migrations/022_account_keeping.sql    the token purpose 'reset', core.users.last_seen_at, core.throttle
server/src/migrate.ts                        MIGRATE_LOCK
server/src/startup.ts                        productionProblems, signUpOpen, loadLegal
server/src/config.ts                         trustProxy; ENV_VARS
server/src/auth/service.ts, routes.ts        forgot, reset, resend-verification, change password; a session renewed; sign-up closed
server/src/auth/throttle.ts                  THROTTLES, throttle
server/src/auth/purge.ts                     purgeOld
server/src/accounts/members.ts, routes.ts    resendInvite, revokeInvite; GET /api/site
server/src/mail/letters.ts                   resetLetter, passwordLetter, testLetter
server/src/health.ts                         HealthCheck
server/src/records/readGate.ts               ReadGate, READS_BUSY
server/src/records/store.ts                  reads through the gate
server/src/ops/pgTools.ts                    where pg_dump and pg_restore are, and running them
server/src/ops/backup.ts, restore.ts         backupAccount, backupAll, restoreAccount, and their commands
server/src/ops/admin.ts, server/src/admin.ts the operator's commands, and the process that runs them
server/src/app.ts, main.ts
server/package.json, package.json            the scripts admin, backup, restore
scripts/backup.sh, scripts/restore.sh        what the timer and a person run
deploy/shortline.service, shortline-backup.service, shortline-backup.timer, Caddyfile
Dockerfile, compose.prod.yml, .github/workflows/ci.yml, .env.example, docs/deploy.md
server/test/startup.test.ts, reset.test.ts, invites.test.ts, throttle.test.ts, sessions.test.ts, health.test.ts, read-gate.test.ts, backup.test.ts, admin.test.ts, deploy-docs.test.ts
server/test/ (expectations change)           migrate, auth, members, dev-route, harness
web/app.html                                 the app's entry (web/index.html, renamed)
web/src/site/pages.ts, copy.ts, site.css     the four pages
web/src/site/plugin.ts                       the Vite plugin that serves and emits them
web/public/site/equipment.png, farm-units.png, load-sheets.png     the templates as the app draws them
web/vite.config.ts
web/src/App.tsx                              /apps; /forgot, /reset
web/src/auth/SignUpPage.tsx, VerifyPage.tsx, SignInPage.tsx, ForgotPage.tsx, ResetPage.tsx
web/src/account/AccountPage.tsx, PasswordPart.tsx
web/src/apps/AppListPage.tsx, MembersPanel.tsx
web/src/api/client.ts                        a request that is never answered
web tests                                    site/pages.test.ts; auth/ForgotPage.test.tsx, ResetPage.test.tsx; additions to SignUpPage, SignInPage, VerifyPage, AccountPage, AppListPage, MembersPanel, client tests
e2e/smoke.spec.ts, e2e/site-shots.spec.ts
README.md, docs/notes/stage-1-carryover.md, docs/launch-checklist.md
```

The migration is written here as `022_account_keeping.sql`; it takes the number after 8a's two.

## Shared Types and API contract (after this stage)

Task 1 writes `shared/src/site.ts`, `shared/src/auth.ts` and the two legal files whole, as declared here.

```ts
// shared/src/site.ts
/** Where people write for help. A stand-in until the owner of Shortline sets it (docs/launch-checklist.md): sign-up stays closed on a real server while it ends in `.example`. */
export const SUPPORT_EMAIL = 'support@shortline.example';
/**
 * The per-seat price the site sets Shortline's beside: read from its maker's own page on the day named, in its maker's
 * words. It is corrected here and nowhere else, and checked again before launch (docs/launch-checklist.md).
 */
export const SEAT_PRICE = {
  product: 'Quickbase', plan: 'Team', centsPerSeat: 3_500,
  basis: 'per user, per month, priced annually', note: 'not counting its platform minimum fee',
  source: 'https://www.quickbase.com/plans-and-pricing', checked: '2026-12-07',
} as const;
export const COMPARE_PEOPLE = 12;                                // the crew the home page works the sum for
/** What `people` seats cost for a month at `seat` (`SEAT_PRICE` unless given), in cents. */
export function seatCost(people: number, seat?: SeatPrice): number;
export type SeatPrice = { product: string; plan: string; centsPerSeat: number; basis: string; note: string; source: string; checked: string };
/** The comparison as four sentences: the other product's price as listed, the sum for `people`, Shortline's smallest plan, and where the listed price is from. `seat` and `flat` are `SEAT_PRICE` and the trial's plan unless given. */
export function compareLines(people: number, seat?: SeatPrice, flat?: Plan): { listed: string; sum: string; flat: string; source: string };
/** `Free for 30 days on the Starter plan, up to 5,000 records. No card needed.`, from `TRIAL_DAYS` and the trial's plan. */
export function trialPromise(): string;
export const LEGAL_TO_COME = 'TO COME';
/** A legal text as read: `toCome` while its first line that is not blank is `TO COME`; then its headings (`# …`) and paragraphs in order. */
export interface LegalText { toCome: boolean; blocks: { kind: 'heading' | 'text'; text: string }[] }
export function readLegal(raw: string): LegalText;
/** What the server tells the sign-up page before anyone types. */
export interface SiteState { signUpOpen: boolean }

// shared/src/auth.ts
export const RESET_MINUTES = 60;
export const AUTH_MESSAGES: { /* every text of the Messages table that starts AUTH_MESSAGES. */ };
export const THROTTLE_MESSAGES: { signUp: string; verifyMail: string; resetMail: string; inviteAccount: string; inviteAddress: string };
export const inviteSentAgain: (email: string) => string;
export const inviteTakenBack: (email: string) => string;
```

`shared/legal/terms.txt` and `shared/legal/privacy.txt` are plain text: a line that starts `# ` is a heading, a blank line ends a paragraph. As committed each is `TO COME` and one sentence saying the text is still being written.

Types more than one task uses, each made by the task named:

```ts
// server/src/startup.ts (Task 2)
export interface Legal { terms: LegalText; privacy: LegalText }
// server/src/auth/throttle.ts (Task 5)
export interface Throttle { what: string; limit: number; minutes: number; words: string }
export const THROTTLES: { signUpNet: Throttle; verifyMail: Throttle; resetMail: Throttle; inviteAccount: Throttle; inviteAddress: Throttle };
// server/src/records/readGate.ts (Task 11)
export class ReadGate { run<T>(accountId: string, read: () => Promise<T>): Promise<T> }
// server/src/ops/backup.ts (Task 12)
export interface BackupManifest { format: 1; accountId: string; accountName: string; madeAt: string; migrations: string[]; core: { table: string; rows: number }[]; files: number; missing: string[] }
// web/src/site/pages.ts (Task 6)
export type SitePath = '/' | '/pricing' | '/terms' | '/privacy';
```

### Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/site` | | `SiteState` | nobody |
| `POST /api/auth/signup` | as today | as today; 403 while sign-up is closed | nobody |
| `POST /api/auth/forgot` | `{ email }` | 202 `{ ok: true }`, whoever the address is | nobody |
| `POST /api/auth/reset` | `{ token, password }` | 204; every session of the person is ended | the link |
| `POST /api/auth/resend-verification` | `{ email }` | 202 `{ ok: true }`, whoever the address is | nobody |
| `POST /api/account/password` | `{ current, password }` | 204; every other session of the person is ended | signed in |
| `POST /api/account/invites/:userId/resend` | | 204 | the owner |
| `DELETE /api/account/invites/:userId` | | 204 | the owner |
| `GET /api/health` | | `{ ok: true }`; 503 `busy` when the database cannot be reached | nobody |

Error cases, each with its words in the Messages table:

| Route | Case | Answer |
| --- | --- | --- |
| `signup` | sign-up is closed | 403 `forbidden` `AUTH_MESSAGES.signUpClosed` |
| | the eleventh from one network address in an hour | 429 `rate_limited` `THROTTLE_MESSAGES.signUp` |
| `signup`, `resend-verification` | a fourth verification email to one address in an hour | 429 `THROTTLE_MESSAGES.verifyMail` |
| `forgot` | a fourth reset email to one address in an hour | 429 `THROTTLE_MESSAGES.resetMail` |
| `forgot`, `resend-verification` | `email` is not an address | field message `email`: `Enter a valid email address` |
| `reset` | the link was used, is older than an hour, or was replaced by a newer one | 422 `invalid` `AUTH_MESSAGES.resetInvalid` |
| `reset`, `password` | the new password is too short, too long or holds a character that can't be used | field message `password`, as sign-up words it |
| `password` | `current` is not the person's password | field message `current`: `AUTH_MESSAGES.currentWrong` |
| invitation `resend`, `DELETE` | not the owner | 403 `forbidden` `Only the account owner can invite people` |
| | the person is not of this account, or the id is malformed | 404 `not_found` |
| | the person has already joined | 409 `conflict` `AUTH_MESSAGES.joined` |
| `POST /api/account/invites`, `resend` | the account's twenty-first invitation email in an hour | 429 `THROTTLE_MESSAGES.inviteAccount` |
| | a fourth to one address in a day | 429 `THROTTLE_MESSAGES.inviteAddress` |
| `POST /api/account/invites` | the address has an account in another account | 201, as for any address, counted against both limits above; that address is sent `inviteExistsLetter` and nothing is made |
| | the address is a person of this account already | 409 `conflict` `That person is already in this account` (not counted) |
| every record read | the account already has four reads running and this one waited five seconds | 503 `busy` `READS_BUSY` |

Pages of the app: `/apps` (the list of apps, which was `/`), `/forgot`, `/reset`. Pages of the site, served as documents and not by the app: `/`, `/pricing`, `/terms`, `/privacy`.

### What this plan needs of stages 5, 6, 7 and 8a

| From | What | Where this plan uses it |
| --- | --- | --- |
| Stage 5 | a name at sign-up and on an invitation (`nameField`, `signUp`'s `name`, `inviteMember`'s `name`); `MembersPanel` as it left it (the invitation form, each person with `pending`), the app's People page | Tasks 4, 9 |
| Stage 5 | every link and `navigate` to `/` that its pages added (`Back to your apps`, the Roles and People pages) | moved to `/apps` in Task 6, found by the search that task gives |
| Stage 6 | `ShutdownParts.others`, `startSweeper` as the way a process's own work is started and stopped; `RecordStore.matching` and `readExact` | the purge (Task 5); reads through the gate (Task 11) |
| Stage 6 and 7 | every table they add to `core` hanging off `core.accounts` by foreign keys (`core.automations` through `core.apps`, `core.imports` through `core.users`, `core.example_records`) | the backup finds them from the catalog (Task 12) |
| Stage 7 | `NewAppPage` at `/apps/new` and `POST /api/apps` with `template`; the template `load-sheets` with its entry form; `e2e/smoke.spec.ts`'s `signUp` and `newApp`; `RecordStore.matchText` | Tasks 7, 8, 11 |
| Stage 7 | `web/src/import/api.ts`'s check and run requests, which can take longer than half a minute | they pass a longer time limit to `api()` (Task 9) |
| Stage 8a | `queueMail`, `whyLine`, `Letter`, `Harness.sentTo`, `Harness.mail` | every mail of Tasks 3 and 4 |
| Stage 8a | `core.billing` and `billingOf`, `setComp`, `setPaused`, `recount`, `makeBilling`, `SmtpMailer.check`, `Config.payments`, `Config.stripe`, `Config.smtpUrl`, `Config.mailFrom` | the production check (Task 2), the operator's command (Task 13) |
| Stage 8a | the account page and the header's `Account` link | the password part (Task 9) |
| Stage 8a | `core.mail`, `core.payment_events`, `core.standin`, `core.billing_notices` | which of them a backup leaves out (Task 12) |

## Messages (each written here once; `shared/src/auth.ts` when no file is named)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `AUTH_MESSAGES.signUpClosed` | `Sign-up is not open yet.` | `signup`, 403; the sign-up page in place of its form |
| `AUTH_MESSAGES.forgotSent` | `If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.` | the forgot page, after it was sent |
| `AUTH_MESSAGES.resetInvalid` | `This link no longer works. Ask for a new one.` | `reset`, 422; the reset page, with `Ask for a new link` |
| `AUTH_MESSAGES.resetDone` | `Your password is changed. Sign in with the new one.` | the reset page, with `Sign in` |
| `AUTH_MESSAGES.currentWrong` | `That is not your current password` | `password`: `current` |
| `AUTH_MESSAGES.passwordChanged` | `Your password is changed. Your other devices have been signed out.` | the account page's password part |
| `AUTH_MESSAGES.verifyAgain` | `If that address is waiting to be verified, the email is on its way again.` | the sign-in page after `Send the email again` |
| `AUTH_MESSAGES.joined` | `That person has already joined` | invitation `resend` and `DELETE`, 409 |
| `passwordTooShort` | `Use at least 10 characters` (the hint under a password field adds a full stop; the length is `PASSWORD_MIN_LENGTH`) | `signup`, `reset`, `password`, `accept-invite`: field `password`; the four pages' hints |
| `STORAGE_FULL_TRIAL` (`shared/src/files.ts`) | `This account's file storage is full. A trial account can hold up to 500 MB of files; add payment details to store more.` | an upload of an account that has never paid, 422 |
| `inviteSentAgain(email)` | `The invitation was sent to sam@example.com again.` | the people panel's status line |
| `inviteTakenBack(email)` | `The invitation of sam@example.com was taken back.` | the people panel's status line |
| `THROTTLE_MESSAGES.signUp` | `Too many sign-ups from this connection. Try again in an hour.` | `signup`, 429 |
| `THROTTLE_MESSAGES.verifyMail` | `That address was sent a verification email three times in the last hour. Look in its spam folder, or try again in an hour.` | `signup`, `resend-verification`, 429 |
| `THROTTLE_MESSAGES.resetMail` | `That address was sent a link three times in the last hour. Look in its spam folder, or try again in an hour.` | `forgot`, 429 |
| `THROTTLE_MESSAGES.inviteAccount` | `This account has sent 20 invitations in the last hour. Try again in an hour.` | invitations, 429 |
| `THROTTLE_MESSAGES.inviteAddress` | `That address was sent an invitation three times today. Try again tomorrow.` | invitations, 429 |
| `trialPromise()` (`shared/src/site.ts`) | `Free for 30 days on the Starter plan, up to 5,000 records. No card needed.` | the sign-up page; the home and pricing pages |
| `compareLines(12)` (`shared/src/site.ts`) | `Quickbase's Team plan is listed at $35 per user, per month, priced annually, not counting its platform minimum fee.` / `For 12 people that is 12 × $35 = $420 a month.` / `Shortline's Starter plan is $29 a month for everyone, for up to 5,000 records.` / `Quickbase's price is as listed at quickbase.com/plans-and-pricing on 2026-12-07. Quickbase is a trademark of its owner, which has no connection with Shortline.` | the home page |
| `READS_BUSY` (`server/src/records/readGate.ts`) | `Too many reads are running for this account right now. Try again in a moment.` | any record read, 503 `busy` |
| `SIGNUP_LEGAL` (`web/src/auth/SignUpPage.tsx`) | `By signing up you agree to the Terms and the Privacy notice.` (the two names are links) | under the sign-up form |
| `VERIFIED_NEXT` (`web/src/auth/VerifyPage.tsx`) | `Your email is verified. Sign in to make your first app.` | the verify page (was `Your email is verified. You can sign in now.`) |
| `FIRST_APP` (`web/src/apps/AppListPage.tsx`) | `Start with a template: tables, a form and reports already made, with example records you can take away.` | the list of apps of an owner who has none, over `Start with a template` |
| `FORGOT_HINT` (`web/src/auth/ForgotPage.tsx`) | `Enter the address you sign in with, and we'll email you a link to choose a new password.` | the forgot page |
| `REQUEST_TIMED_OUT` (`web/src/api/client.ts`) | `Can't reach Shortline. Check your connection and try again.` (the words a lost connection already has) | any request not answered in 30 seconds |
| (`web/src/site/copy.ts`) | the site's own sentences: see Task 6, where each is written once | the four public pages |
| (`server/src/startup.ts`) | `PUBLIC_URL must start with https://`; `DATABASE_URL still has the development password`; `SMTP_URL is required: without it mail only goes to the log`; `MAIL_FROM is an example address`; `PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables`; `STRIPE_SECRET_KEY is a test key`; `TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one` | the server's log at a start that is refused; the operator's `check` |
| (`server/src/startup.ts`) | `Sign-up is closed: the terms are still to come`; `…the privacy notice is still to come`; `…the support address is still the example one` | the server's log at start; the operator's `check` |

Emails, each plain text and ended by `whyLine` as in 8a (`server/src/mail/letters.ts`):

| Letter | Subject | Text, and its `why` |
| --- | --- | --- |
| `resetLetter` | `Choose a new Shortline password` | `Someone asked to choose a new password for the Shortline account of this address. If it was you, use this link:` / `<url>/reset?token=…` / `It works for one hour, and once. If it was not you, nothing has changed and you can ignore this email.` Why: `a new password was asked for at this address`. |
| `passwordLetter` | `Your Shortline password was changed` | `The password of your Shortline account was changed on 2026-12-07. If it was you, there is nothing to do.` / `If it was not you, choose a new password now: <url>/forgot` Why: `this is the address of the account whose password changed`. |
| `verifyLetter`, `inviteLetter` | as in 8a | sent again with a new link; the older link stops working. |
| `inviteExistsLetter` | `Someone tried to invite your address` | `Someone at <account> tried to invite this address to Shortline. This address already has a Shortline account, and one address belongs to one account, so nothing has changed. You can ignore this email.` / `To use your account, sign in here: <url>/signin` Why: `someone at <account> tried to invite this address to Shortline`. Sent to an address that has an account in another account when an owner invites it; the owner is answered as for any address. |
| `testLetter` | `Shortline mail test` | `This is a test sent from the operator's command of a Shortline server. If you can read it, mail is working.` Why: `the operator of this Shortline server sent a test to this address`. |

Words used exactly so: the links `Forgot your password?`, `Ask for a new link`, `Sign in`, `Sign up`, `See pricing`, `Start with a template`, `Terms`, `Privacy`; the buttons `Email me a link`, `Choose password`, `Change password`, `Send the email again`, `Send again`, `Take back`; the labels `Email`, `New password`, `Current password`; the headings `Forgot your password`, `Choose a new password`, `Password`, `Pricing`, `Terms`, `Privacy`.

---

### Task 1 (S): Shared: the site's figures, the legal text, the words of account keeping; the API contract

**Files:**
- Create: `shared/src/site.ts`, `shared/src/auth.ts`, `shared/legal/terms.txt`, `shared/legal/privacy.txt`, `shared/test/site.test.ts`, `shared/test/auth.test.ts`
- Modify: `shared/package.json` (the exports `"./site": "./src/site.ts"` and `"./auth": "./src/auth.ts"`)
- Test: `shared/test/site.test.ts`, `shared/test/auth.test.ts`

**Interfaces:**
- Consumes: `PLANS`, `planOf`, `priceText`, `TRIAL_DAYS`, `TRIAL_PLAN` (8a).
- Produces: everything declared under "Shared Types and API contract" for the two files, with the Messages table's texts. `shared/src/site.ts` reads no file itself (it runs in a browser too): `readLegal` is given the text.
- `seatCost(people)` is `people * SEAT_PRICE.centsPerSeat`, for a whole number of people from 1; anything else throws. `compareLines` writes its sum with `×` and `priceText`, so `12 × $35 = $420 a month` is worked out, never typed.
- `readLegal(raw)`: lines are trimmed at their right end; `\r\n` reads as `\n`; the first line that is not blank being exactly `TO COME` makes `toCome` true and is not a block; `# Heading` is a heading; consecutive other lines are one paragraph joined by a space. A text with no block at all is `toCome`: an empty file is never taken for a finished one.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/site.test.ts
import { readFileSync } from 'node:fs';
import { COMPARE_PEOPLE, SEAT_PRICE, SUPPORT_EMAIL, compareLines, readLegal, seatCost, trialPromise } from '../src/site.js';

test('the comparison is arithmetic a reader can check, from the listed price, its source and its day', () => {
  expect(SEAT_PRICE).toEqual({ product: 'Quickbase', plan: 'Team', centsPerSeat: 3500, basis: 'per user, per month, priced annually',
    note: 'not counting its platform minimum fee', source: 'https://www.quickbase.com/plans-and-pricing', checked: '2026-12-07' });
  expect([COMPARE_PEOPLE, seatCost(12), seatCost(1)]).toEqual([12, 42000, 3500]);
  for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => seatCost(bad)).toThrow();
  expect(compareLines(12)).toEqual({
    listed: "Quickbase's Team plan is listed at $35 per user, per month, priced annually, not counting its platform minimum fee.",
    sum: 'For 12 people that is 12 × $35 = $420 a month.',
    flat: "Shortline's Starter plan is $29 a month for everyone, for up to 5,000 records.",
    source: "Quickbase's price is as listed at quickbase.com/plans-and-pricing on 2026-12-07. Quickbase is a trademark of its owner, which has no connection with Shortline.",
  });
  expect(compareLines(3).sum).toBe('For 3 people that is 3 × $35 = $105 a month.');
  // A figure changed in its one place changes every sentence that uses it.
  const dearer = compareLines(10, { ...SEAT_PRICE, centsPerSeat: 4050, checked: '2027-02-01' }, { id: 'starter', name: 'Starter', records: 6000, monthlyCents: 3900, order: 1 });
  expect([dearer.sum, dearer.flat, dearer.source.includes('on 2027-02-01')]).toEqual(['For 10 people that is 10 × $40.50 = $405 a month.', "Shortline's Starter plan is $39 a month for everyone, for up to 6,000 records.", true]);
  expect(trialPromise()).toBe('Free for 30 days on the Starter plan, up to 5,000 records. No card needed.');
  expect(SUPPORT_EMAIL).toMatch(/^[^@\s]+@[^@\s]+$/);
});

test('a legal text is to come until its first line stops saying so; headings and paragraphs are read in order', () => {
  expect(readLegal('TO COME\nThe terms are still being written.\n')).toEqual({ toCome: true, blocks: [{ kind: 'text', text: 'The terms are still being written.' }] });
  expect(readLegal('\n\n  \nTO COME')).toEqual({ toCome: true, blocks: [] });
  expect([readLegal('').toCome, readLegal(' \n ').toCome]).toEqual([true, true]);
  expect(readLegal('# Terms of use\r\n\r\nYou may use Shortline\r\nfor your business.\r\n\r\n# Payment\nPlans are billed monthly.')).toEqual({ toCome: false, blocks: [
    { kind: 'heading', text: 'Terms of use' }, { kind: 'text', text: 'You may use Shortline for your business.' }, { kind: 'heading', text: 'Payment' }, { kind: 'text', text: 'Plans are billed monthly.' }] });
  // A text that only mentions the words further down is not to come.
  expect(readLegal('These terms are no longer TO COME.\nTO COME').toCome).toBe(false);
  // As committed, both are to come.
  for (const name of ['terms', 'privacy']) expect(readLegal(readFileSync(new URL(`../legal/${name}.txt`, import.meta.url), 'utf8')).toCome).toBe(true);
});
```

```ts
// shared/test/auth.test.ts
import { AUTH_MESSAGES, RESET_MINUTES, THROTTLE_MESSAGES, inviteSentAgain, inviteTakenBack } from '../src/auth.js';

test('the words of account keeping are the ones the plan lists', () => {
  expect(RESET_MINUTES).toBe(60);
  expect(AUTH_MESSAGES).toEqual({
    signUpClosed: 'Sign-up is not open yet.',
    forgotSent: 'If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.',
    resetInvalid: 'This link no longer works. Ask for a new one.',
    resetDone: 'Your password is changed. Sign in with the new one.',
    currentWrong: 'That is not your current password',
    passwordChanged: 'Your password is changed. Your other devices have been signed out.',
    verifyAgain: 'If that address is waiting to be verified, the email is on its way again.',
    joined: 'That person has already joined',
  });
  expect(THROTTLE_MESSAGES).toEqual({
    signUp: 'Too many sign-ups from this connection. Try again in an hour.',
    verifyMail: 'That address was sent a verification email three times in the last hour. Look in its spam folder, or try again in an hour.',
    resetMail: 'That address was sent a link three times in the last hour. Look in its spam folder, or try again in an hour.',
    inviteAccount: 'This account has sent 20 invitations in the last hour. Try again in an hour.',
    inviteAddress: 'That address was sent an invitation three times today. Try again tomorrow.',
  });
  expect([inviteSentAgain('sam@example.com'), inviteTakenBack('sam@example.com')]).toEqual(['The invitation was sent to sam@example.com again.', 'The invitation of sam@example.com was taken back.']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- site.test auth.test`
Expected: FAIL, cannot find module `../src/site.js`.

- [ ] **Step 3: Write the two files, the two legal texts and the exports**

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the site's figures with their source, the legal text as two files that are still to come, and the words of account keeping"
```

---

### Task 2 (S): Starting for real: migrations under a lock, the production check, sign-up closed while the legal text is to come

**Files:**
- Create: `server/src/startup.ts`, `server/test/startup.test.ts`
- Modify: `server/src/migrate.ts` (`MIGRATE_LOCK`), `server/src/config.ts` (`trustProxy`; `ENV_VARS`), `server/src/auth/routes.ts` (sign-up refused while closed), `server/src/accounts/routes.ts` (`GET /api/site`), `server/src/app.ts` (`AppDeps.signUpOpen`; Fastify's `trustProxy`), `server/src/main.ts`, `server/test/harness.ts` (`HarnessOptions.signUpOpen`), `.env.example` (`TRUST_PROXY`)
- Test: `server/test/startup.test.ts`, `server/test/migrate.test.ts` (one test added)

**Interfaces:**
- Consumes: `readLegal`, `SUPPORT_EMAIL`, `SiteState`, `AUTH_MESSAGES` (Task 1); `Config` with `payments`, `stripe`, `smtpUrl`, `mailFrom` (8a).
- What starts the server today: `server/src/main.ts` runs `loadConfig(process.env)`, the encoding check, `DiskFileStore.open`, `await runMigrations(startup);` and then listens; `runMigrations` applies each file in a transaction of its own with nothing held between two servers starting at once (`const didApply = await withTransaction(pool, async client => {`); `loadConfig` refuses only a missing `DATABASE_URL`, `PUBLIC_URL`, `FILES_DIR` or (8a) `PAYMENTS`.
- Produces:

```ts
// server/src/migrate.ts
/** The key of the advisory lock held while migrations are applied, so two servers starting at once apply each file once. */
export const MIGRATE_LOCK = 7_071_101;
// server/src/config.ts
export interface Config { /* … */ trustProxy: boolean }     // TRUST_PROXY=1: the visitor's address is read from the proxy's header
/** Every environment variable `loadConfig` reads, with what it is for: the one list the deployment guide's table and `.env.example` are checked against. */
export const ENV_VARS: readonly { name: string; what: string; secret: boolean }[];
// server/src/startup.ts
/** The two legal texts, read from `shared/legal/` beside the code. */
export function loadLegal(dir?: string): Legal;
/** Why this configuration must not serve real people, each as one line; none when it may. Never asked in development. */
export function productionProblems(config: Config, env: NodeJS.ProcessEnv): string[];
/** Why sign-up is closed, each as one line; none when it is open. Always open in development. */
export function signUpClosedBecause(config: Config, legal: Legal, supportEmail?: string): string[];
```

- **`runMigrations`** takes one client of its own for the whole run: `select pg_advisory_lock($1)` with `MIGRATE_LOCK`, the `create table if not exists public.schema_migrations`, the files as today (each in its own transaction on that client), and `select pg_advisory_unlock($1)` in `finally` before the client is released. A second server starting meanwhile waits at the lock and then finds every file applied.
- **`productionProblems`**, for a configuration without `devMode`, in this order: `PUBLIC_URL` not starting `https://`; the password in `DATABASE_URL` being `shortline` (the development database's); no `smtpUrl`; a `mailFrom` whose domain is `example.com`, `example.org`, `example.net` or ends `.example`; `payments` being `standin`; a Stripe secret key starting `sk_test_`; `trustProxy` false. The lines are those of the Messages table. `main.ts` prints every one to the error stream, each on its own line under `Shortline will not start:`, and exits 1 before any connection is made or port opened.
- **`signUpClosedBecause`**: with `devMode`, none. Otherwise `the terms are still to come` when `legal.terms.toCome`, `the privacy notice is still to come` when `legal.privacy.toCome`, `the support address is still the example one` when the address ends `.example`. `main.ts` logs `Sign-up is closed: <each>` as a warning and gives `buildApp` `signUpOpen: false`; the server serves everyone who has an account.
- `GET /api/site` (no session) answers `{ signUpOpen }`. `POST /api/auth/signup` answers 403 `AUTH_MESSAGES.signUpClosed` when it is false, before its body is read.
- `buildApp` passes `trustProxy: deps.config.trustProxy` to `Fastify(…)`, so `req.ip` is the visitor's behind the proxy (Task 5 counts by it).
- `ENV_VARS` lists, with one line of what each is for: `DATABASE_URL`, `PORT`, `HOST`, `PUBLIC_URL`, `SHORTLINE_DEV`, `STATEMENT_TIMEOUT_MS`, `FILES_DIR`, `ACCOUNT_FILE_QUOTA_BYTES`, `SMTP_URL`, `MAIL_FROM`, `PAYMENTS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_FARM`, `STRIPE_PRICE_OPERATION` (the three made from `PLAN_IDS`), `TRUST_PROXY`. `secret` is true for the database URL, the SMTP URL and the two Stripe secrets.
- The harness builds its app with `signUpOpen: true` unless `HarnessOptions.signUpOpen` is false.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/startup.test.ts
import { loadConfig, ENV_VARS } from '../src/config.js';
import { loadLegal, productionProblems, signUpClosedBecause } from '../src/startup.js';
import { readLegal } from '@shortline/shared/site';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const GOOD = {
  DATABASE_URL: 'postgres://shortline:a-long-real-password@db.internal:5432/shortline', PUBLIC_URL: 'https://app.shortline.farm', FILES_DIR: '/var/lib/shortline/files',
  SMTP_URL: 'smtp://user:pass@smtp.mailer.net:587', MAIL_FROM: 'hello@shortline.farm', TRUST_PROXY: '1',
  PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_live_1', STRIPE_WEBHOOK_SECRET: 'whsec_1', STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o',
};
const problems = (env: Record<string, string>) => productionProblems(loadConfig(env), env);
const written = { terms: readLegal('# Terms\nYou may use it.'), privacy: readLegal('# Privacy\nWe keep little.') };

test('a real server names everything a developer left behind, at once; a configuration that is right has nothing against it', () => {
  expect(problems(GOOD)).toEqual([]);
  expect(problems({ ...GOOD, PUBLIC_URL: 'http://app.shortline.farm', DATABASE_URL: 'postgres://shortline:shortline@localhost:5432/shortline', SMTP_URL: '', MAIL_FROM: '',
    PAYMENTS: 'standin', TRUST_PROXY: '' })).toEqual([
    'PUBLIC_URL must start with https://',
    'DATABASE_URL still has the development password',
    'SMTP_URL is required: without it mail only goes to the log',
    'PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables',
    'TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one',
  ]);
  expect(problems({ ...GOOD, STRIPE_SECRET_KEY: 'sk_test_1' })).toEqual(['STRIPE_SECRET_KEY is a test key']);
  for (const from of ['hello@example.com', 'hello@mail.example', 'hello@EXAMPLE.org']) expect(problems({ ...GOOD, MAIL_FROM: from })).toEqual(['MAIL_FROM is an example address']);
  // No line repeats a secret.
  expect(JSON.stringify(problems({ ...GOOD, PUBLIC_URL: 'http://x', STRIPE_SECRET_KEY: 'sk_test_SECRET' }))).not.toMatch(/SECRET|a-long-real-password/);
  // In development nothing is asked.
  expect(productionProblems(loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, SHORTLINE_DEV: '1' }), {})).toEqual([]);
});

test('sign-up is closed while the legal text is to come or the support address is the example one, and never in development', () => {
  const real = loadConfig(GOOD);
  expect(signUpClosedBecause(real, loadLegal(), 'help@shortline.farm')).toEqual(['the terms are still to come', 'the privacy notice is still to come']);
  expect(signUpClosedBecause(real, written, 'support@shortline.example')).toEqual(['the support address is still the example one']);
  expect(signUpClosedBecause(real, written, 'help@shortline.farm')).toEqual([]);
  expect(signUpClosedBecause(loadConfig({ DATABASE_URL: GOOD.DATABASE_URL, SHORTLINE_DEV: '1' }), loadLegal())).toEqual([]);
});

test('a closed sign-up says so before it reads anything, tells the page, and serves everyone who has an account', async () => {
  const open = await makeHarness();
  expect((await open.app.inject({ method: 'GET', url: '/api/site' })).json()).toEqual({ signUpOpen: true });
  const o = await open.signUpVerified();
  const h = await makeHarness({ signUpOpen: false });
  expect((await h.app.inject({ method: 'GET', url: '/api/site' })).json()).toEqual({ signUpOpen: false });
  for (const payload of [{ email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm' }, {}]) {
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload });
    expect([res.statusCode, res.json()]).toEqual([403, { error: { code: 'forbidden', message: 'Sign-up is not open yet.' } }]);
  }
  expect((await h.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 0 }]);
  expect((await open.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: o.cookie } })).statusCode).toBe(200);
});

test('every variable the server reads is listed once, with what it is for', () => {
  expect(ENV_VARS.map((v) => v.name)).toEqual(['DATABASE_URL', 'PORT', 'HOST', 'PUBLIC_URL', 'SHORTLINE_DEV', 'STATEMENT_TIMEOUT_MS', 'FILES_DIR', 'ACCOUNT_FILE_QUOTA_BYTES', 'SMTP_URL', 'MAIL_FROM',
    'PAYMENTS', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_STARTER', 'STRIPE_PRICE_FARM', 'STRIPE_PRICE_OPERATION', 'TRUST_PROXY']);
  expect(ENV_VARS.filter((v) => v.secret).map((v) => v.name)).toEqual(['DATABASE_URL', 'SMTP_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  expect(ENV_VARS.every((v) => v.what.length > 10)).toBe(true);
});
```

```ts
// server/test/migrate.test.ts (added; `MIGRATE_LOCK` joins the import of `runMigrations`)
test('two servers starting at once apply each migration once, and neither fails', async () => {
  const { pool } = await makeHarness();
  // Back to an empty database: the harness had already run them.
  await pool.query('drop schema core cascade');
  await pool.query('drop table public.schema_migrations');
  const [a, b] = await Promise.all([runMigrations(pool), runMigrations(pool)]);
  expect([...a, ...b].sort()).toEqual((await pool.query<{ name: string }>('select name from public.schema_migrations order by name')).rows.map((r) => r.name));
  expect(a.length === 0 || b.length === 0).toBe(true);
  // While one holds the lock, another waits and does nothing until it is given back.
  const holder = await pool.connect();
  try {
    await holder.query('select pg_advisory_lock($1)', [MIGRATE_LOCK]);
    let done = false;
    const waiting = runMigrations(pool).then((applied) => { done = true; return applied; });
    await pool.query('select pg_sleep(0.2)');
    expect(done).toBe(false);
    await holder.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK]);
    expect(await waiting).toEqual([]);
  } finally {
    holder.release();
  }
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- startup.test`
Expected: FAIL, cannot find module `../src/startup.js`.

- [ ] **Step 3: Write `startup.ts`; the lock in `runMigrations`; `trustProxy` and `ENV_VARS`; the closed sign-up and `GET /api/site`; `main.ts`; the harness option; `.env.example`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: migrations run under a lock, a real server refuses development settings by name, and sign-up stays closed while the legal text is to come"
```

---

### Task 3 (S): A forgotten password, a changed password, and the verification email sent again

**Files:**
- Create: `server/migrations/022_account_keeping.sql`, `server/test/reset.test.ts`
- Modify: `server/src/auth/service.ts` (`forgotPassword`, `resetPassword`, `changePassword`, `resendVerification`), `server/src/auth/routes.ts` (the four routes), `server/src/mail/letters.ts` (`resetLetter`, `passwordLetter`)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'throttle'`.
- Test: `server/test/reset.test.ts`

**Interfaces:**
- Consumes: `newToken`, `hashToken`, `hashPassword`, `verifyPassword`, `passwordField`, `emailField`, `parse`, `SESSION_COOKIE` (`server/src/auth/`); `queueMail`, `whyLine` (8a); `AUTH_MESSAGES`, `RESET_MINUTES` (Task 1); `todayIn`, `accountTimeZone`.
- How a token works today, which a reset follows: `core.email_tokens` holds `token_hash` only, and a token is spent in the statement that reads it (`update core.email_tokens set used_at = now() where token_hash = $1 and purpose = 'verify' and used_at is null and expires_at > now() returning user_id`).
- Produces:

```sql
-- server/migrations/022_account_keeping.sql
alter table core.email_tokens drop constraint email_tokens_purpose_check;
alter table core.email_tokens add constraint email_tokens_purpose_check check (purpose in ('verify', 'invite', 'reset'));
create index on core.email_tokens (user_id, purpose) where used_at is null;      -- a person's open links, to close them
alter table core.users add column last_seen_at timestamptz;                      -- when the person last signed in or had a session renewed
create table core.throttle (                                                     -- something done, for someone, at a time (Task 5)
  what text not null, key text not null, at timestamptz not null default now());
create index on core.throttle (what, key, at);
```

```ts
// server/src/auth/service.ts
/** Emails a link to choose a new password, when the address is a person who has one. Answers nothing either way. */
export async function forgotPassword(deps: AuthDeps, email: string): Promise<void>;
/** Spends a reset link: the new password is set, the address counts as verified, every session of the person ends, and they are told by email. */
export async function resetPassword(deps: AuthDeps, token: string, password: string): Promise<void>;
/** Changes the signed-in person's password; every session of theirs but `keepToken`'s ends, and they are told by email. */
export async function changePassword(deps: AuthDeps, me: Me, keepToken: string, current: string, password: string): Promise<void>;
/** Emails a new verification link, when the address is a person still waiting to verify. Answers nothing either way. */
export async function resendVerification(deps: AuthDeps, email: string): Promise<void>;
```

- **`forgotPassword`**, in one transaction: the person by address (`select id, account_id, password_hash from core.users where email = $1`); for a person with a password: their open reset links are closed (`update core.email_tokens set used_at = now() where user_id = $1 and purpose = 'reset' and used_at is null`), a new one is made for `RESET_MINUTES`, and `resetLetter` is queued. For nobody, and for a person invited who never joined (no password), a statement of the same shape runs and nothing is written, so both cases cost what the real one costs but for the insert. The route answers 202 `{ ok: true }` always.
- **`resetPassword`**: the password is hashed first; then one transaction: the link is spent as a `verify` link is (purpose `reset`), none is `invalid` `AUTH_MESSAGES.resetInvalid`; `update core.users set password_hash = $2, email_verified_at = coalesce(email_verified_at, now()) where id = $1`; `delete from core.sessions where user_id = $1`; every other open reset link of the person is closed; `delete from core.login_failures where email = <their address>`; `passwordLetter` is queued. 204, and no session is started: the person signs in with the new password.
- **`changePassword`**: `current` is checked with `verifyPassword` against the stored hash (wrong: the field message `current`); the new hash is set; `delete from core.sessions where user_id = $1 and token_hash <> $2` with the hash of this request's own token; open reset links are closed; `passwordLetter` is queued.
- **`resendVerification`**: for a person with a password and no `email_verified_at`: their open `verify` links are closed, a new one is made for 24 hours and `verifyLetter` is queued. For anyone else, nothing. 202 always.
- Routes: `POST /api/auth/forgot` and `POST /api/auth/resend-verification` take `{ email }` (`emailField`); `POST /api/auth/reset` takes `{ token, password }` (`passwordField`; a token that is not text is `resetInvalid`); `POST /api/account/password`, behind `app.requireUser`, takes `{ current, password }`. Each calls `deps.mail.nudge()` after its service resolves.
- The date in `passwordLetter` is today in the account's time zone.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/reset.test.ts
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, cookie?: string) => h.app.inject({ method: 'POST', url, payload, ...(cookie ? { headers: { cookie } } : {}) });
const login = (h: Harness, email: string, password: string) => post(h, '/api/auth/login', { email, password });
const linkTo = async (h: Harness, email: string, path: string) => {
  const mail = await h.sentTo(email);
  const url = new URL(mail.text.match(/https?:\S+/)![0]);
  expect(url.pathname).toBe(path);
  return { token: url.searchParams.get('token')!, mail };
};
const INVALID = { error: { code: 'invalid', message: 'This link no longer works. Ask for a new one.' } };

test('a forgotten password: a link by email, a new password, and the old one no longer works', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  expect((await post(h, '/api/auth/forgot', { email: ' Dana@Example.com ' })).statusCode).toBe(202);
  const { token, mail } = await linkTo(h, 'dana@example.com', '/reset');
  expect(mail.subject).toBe('Choose a new Shortline password');
  expect(mail.text).toMatch(/^Someone asked to choose a new password for the Shortline account of this address\. If it was you, use this link:\n\nhttp:\/\/localhost:5173\/reset\?token=\S+\n\nIt works for one hour, and once\. If it was not you, nothing has changed and you can ignore this email\.\n\n--\nShortline \(http:\/\/localhost:5173\) sent this to dana@example\.com because a new password was asked for at this address\.$/);
  for (const [password, words] of [['short', 'Use at least 10 characters'], ['x'.repeat(201), 'Keep the password under 200 characters']] as const) {
    expect((await post(h, '/api/auth/reset', { token, password })).json().error.fields).toEqual({ password: words });
  }
  expect((await post(h, '/api/auth/reset', { token, password: 'a new long password' })).statusCode).toBe(204);
  expect([(await login(h, 'dana@example.com', 'correct horse 1')).statusCode, (await login(h, 'dana@example.com', 'a new long password')).statusCode]).toEqual([401, 200]);
  const told = await h.sentTo('dana@example.com');
  expect([told.subject, /^The password of your Shortline account was changed on \d{4}-\d{2}-\d{2}\. If it was you, there is nothing to do\.\n\nIf it was not you, choose a new password now: http:\/\/localhost:5173\/forgot\n\n--\n/.test(told.text)]).toEqual(['Your Shortline password was changed', true]);
  // Only its hash was ever kept.
  expect((await h.pool.query("select count(*)::int as n from core.email_tokens where token_hash = $1", [token])).rows).toEqual([{ n: 0 }]);
});

test('a reset link works once, for an hour, and only the newest', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com');
  const ask = async () => { await post(h, '/api/auth/forgot', { email: 'dana@example.com' }); return (await linkTo(h, 'dana@example.com', '/reset')).token; };
  const first = await ask();
  const second = await ask();
  expect((await post(h, '/api/auth/reset', { token: first, password: 'a new long password' })).json()).toEqual(INVALID);
  expect((await post(h, '/api/auth/reset', { token: second, password: 'a new long password' })).statusCode).toBe(204);
  expect((await post(h, '/api/auth/reset', { token: second, password: 'another long password' })).json()).toEqual(INVALID);
  const late = await ask();
  expect((await h.pool.query("select round(extract(epoch from expires_at - now()) / 60)::int as minutes from core.email_tokens where purpose = 'reset' and used_at is null")).rows).toEqual([{ minutes: 60 }]);
  await h.pool.query("update core.email_tokens set expires_at = now() - interval '1 second' where purpose = 'reset' and used_at is null");
  expect((await post(h, '/api/auth/reset', { token: late, password: 'another long password' })).json()).toEqual(INVALID);
  for (const token of ['', 'nope', null, 5]) expect((await post(h, '/api/auth/reset', { token, password: 'another long password' })).json()).toEqual(INVALID);
  // A verification link is no reset link, and the other way round.
  await post(h, '/api/auth/signup', { email: 'new@example.com', password: 'correct horse 1', accountName: 'New' });
  const verify = (await linkTo(h, 'new@example.com', '/verify')).token;
  expect((await post(h, '/api/auth/reset', { token: verify, password: 'another long password' })).json()).toEqual(INVALID);
  expect((await post(h, '/api/auth/verify', { token: await ask() })).statusCode).toBe(422);
});

test('asking says the same thing whoever the address is, and writes nothing for an address nobody has', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await post(h, '/api/account/invites', { email: 'invited@example.com' }, o.cookie);
  await h.mail.drain();
  const before = h.mailer.sent.length;
  const answers = [];
  for (const email of ['dana@example.com', 'nobody@example.com', 'invited@example.com']) {
    for (const url of ['/api/auth/forgot', '/api/auth/resend-verification']) { const r = await post(h, url, { email }); answers.push([r.statusCode, r.body]); }
  }
  expect(new Set(answers.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify([202, '{"ok":true}'])]));
  await h.mail.drain();
  // One mail in all: the reset link of the one person who has a password. Nobody is told an address is unknown.
  expect(h.mailer.sent.slice(before).map((m) => [m.to, m.subject])).toEqual([['dana@example.com', 'Choose a new Shortline password']]);
  expect((await post(h, '/api/auth/forgot', { email: 'not an address' })).json().error.fields).toEqual({ email: 'Enter a valid email address' });
});

test('a reset ends every session of the person; a change of password ends every other one', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const cookieOf = async (password: string) => String((await login(h, 'dana@example.com', password)).headers['set-cookie']).split(';')[0]!;
  const phone = await cookieOf('correct horse 1');
  const me = (cookie: string) => h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } }).then((r) => r.statusCode);
  // Changed while signed in: this device stays, the other is signed out.
  expect((await post(h, '/api/account/password', { current: 'wrong password', password: 'a new long password' }, o.cookie)).json().error.fields).toEqual({ current: 'That is not your current password' });
  expect((await post(h, '/api/account/password', { current: 'correct horse 1', password: 'short' }, o.cookie)).json().error.fields).toEqual({ password: 'Use at least 10 characters' });
  expect((await post(h, '/api/account/password', { current: 'correct horse 1', password: 'a new long password' }, o.cookie)).statusCode).toBe(204);
  expect([await me(o.cookie), await me(phone)]).toEqual([200, 401]);
  expect((await h.sentTo('dana@example.com')).subject).toBe('Your Shortline password was changed');
  expect((await post(h, '/api/account/password', { current: 'x', password: 'y' })).statusCode).toBe(401);
  // Reset from a link: every device is signed out, this one too.
  const tablet = await cookieOf('a new long password');
  await post(h, '/api/auth/forgot', { email: 'dana@example.com' });
  const { token } = await linkTo(h, 'dana@example.com', '/reset');
  expect((await post(h, '/api/auth/reset', { token, password: 'a third long password' })).statusCode).toBe(204);
  expect([await me(o.cookie), await me(tablet)]).toEqual([401, 401]);
  // Another person of the account keeps theirs.
  const sam = await h.invitedMember((await cookieOf('a third long password')), 'sam@example.com');
  await post(h, '/api/auth/forgot', { email: 'dana@example.com' });
  await post(h, '/api/auth/reset', { token: (await linkTo(h, 'dana@example.com', '/reset')).token, password: 'a fourth long password' });
  expect(await me(sam.cookie)).toBe(200);
});

test('a verification email is sent again with a new link, and the older link stops working', async () => {
  const h = await makeHarness();
  await post(h, '/api/auth/signup', { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Calaway Farms' });
  const first = (await linkTo(h, 'ben@example.com', '/verify')).token;
  expect((await post(h, '/api/auth/resend-verification', { email: 'ben@example.com' })).statusCode).toBe(202);
  const second = (await linkTo(h, 'ben@example.com', '/verify')).token;
  expect(second).not.toBe(first);
  expect((await post(h, '/api/auth/verify', { token: first })).statusCode).toBe(422);
  expect((await post(h, '/api/auth/verify', { token: second })).statusCode).toBe(204);
  // Verified, there is nothing to send again.
  await post(h, '/api/auth/resend-verification', { email: 'ben@example.com' });
  await h.mail.drain();
  expect(h.mailer.sent.filter((m) => m.subject === 'Verify your email address')).toHaveLength(2);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- reset.test`
Expected: FAIL: `POST /api/auth/forgot` answers 404.

- [ ] **Step 3: Write the migration, the four service functions, the two letters and the routes; `migrate.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a forgotten password is reset from a link that works once for an hour and signs every device out; a password is changed; a verification email is sent again"
```

---

### Task 4 (S): An invitation sent again and taken back

**Files:**
- Create: `server/test/invites.test.ts`
- Modify: `server/src/accounts/members.ts` (`resendInvite`, `revokeInvite`), `server/src/accounts/routes.ts` (the two routes)
- Test: `server/test/invites.test.ts`

**Interfaces:**
- Consumes: `inviteLetter`, `queueMail` (8a); `INVITE_DAYS`, `newToken`, `hashToken`; `AUTH_MESSAGES.joined`; `isUuid`, `notFound`.
- How an invitation stands today: `inviteMember` inserts a `core.users` row with no password and an `invite` token for 7 days, and (8a) queues `inviteLetter` in that transaction; a person is `pending` while `password_hash is null` (`listMembers`). There is no way to send the mail again and none to take the invitation back.
- Produces:

```ts
// server/src/accounts/members.ts
/** Sends a pending person a new invitation link; their older links stop working. Their email address. */
export async function resendInvite(deps: AuthDeps, accountId: string, accountName: string, userId: string): Promise<string>;
/** Takes a pending person's invitation back: they, their links and any place they were given in an app are removed. Their email address. */
export async function revokeInvite(deps: AuthDeps, accountId: string, userId: string): Promise<string>;
```

- Both: a malformed id, or a person who is not of this account, is `notFound()`; a person who has a password is `conflict` `AUTH_MESSAGES.joined`. Both read the person `for update` in their transaction, so a person accepting at that very moment is either joined (and the call answers `joined`) or gone.
- `resendInvite`: `update core.email_tokens set used_at = now() where user_id = $1 and purpose = 'invite' and used_at is null`, a new token for `INVITE_DAYS`, `inviteLetter` queued.
- `revokeInvite`: `delete from core.users where id = $1 and account_id = $2 and password_hash is null`. The person's tokens, and any `core.app_admins` or `core.app_members` row they were given before joining, go by their foreign keys. The address can be invited again, here or by another account.
- Routes, each for the owner (`Only the account owner can invite people` otherwise, as `POST /api/account/invites` says): `POST /api/account/invites/:userId/resend` and `DELETE /api/account/invites/:userId`, 204, with `deps.mail.nudge()` after a resend.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/invites.test.ts
import { randomUUID } from 'node:crypto';
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const call = (h: Harness, cookie: string | null, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
const tokenOf = async (h: Harness, email: string) => new URL((await h.sentTo(email)).text.match(/https?:\S+/)![0]).searchParams.get('token');
const pending = async (h: Harness, cookie: string, email: string) =>
  ((await call(h, cookie, 'GET', '/api/account/members')).json() as { userId: string; email: string; pending: boolean }[]).find((m) => m.email === email);

test('an invitation that never arrived is sent again with a new link, and the older link stops working', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'sam@example.com', name: 'Sam' });
  const first = await tokenOf(h, 'sam@example.com');
  const sam = (await pending(h, o.cookie, 'sam@example.com'))!;
  expect((await call(h, o.cookie, 'POST', `/api/account/invites/${sam.userId}/resend`)).statusCode).toBe(204);
  const again = await h.sentTo('sam@example.com');
  expect(again.subject).toBe("You're invited to Calaway Farms on Shortline");
  const second = new URL(again.text.match(/https?:\S+/)![0]).searchParams.get('token');
  expect(second).not.toBe(first);
  const accept = (token: string | null) => call(h, null, 'POST', '/api/auth/accept-invite', { token, password: 'member password 1' });
  expect((await accept(first)).statusCode).toBe(422);
  expect((await accept(second)).statusCode).toBe(200);
  // Joined, there is nothing to send again or take back.
  for (const [method, url] of [['POST', `/api/account/invites/${sam.userId}/resend`], ['DELETE', `/api/account/invites/${sam.userId}`]] as const) {
    expect((await call(h, o.cookie, method, url)).json()).toEqual({ error: { code: 'conflict', message: 'That person has already joined' } });
  }
  expect((await pending(h, o.cookie, 'sam@example.com'))!.pending).toBe(false);
});

test('an invitation taken back removes the person, their link and any place they were given; the address can be invited again', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const appId = (await call(h, o.cookie, 'POST', '/api/apps', { name: 'Shop' })).json().id as string;
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'wrong@example.com' });
  const token = await tokenOf(h, 'wrong@example.com');
  const person = (await pending(h, o.cookie, 'wrong@example.com'))!;
  await addAdmin(h.pool, appId, person.userId);
  expect((await call(h, o.cookie, 'DELETE', `/api/account/invites/${person.userId}`)).statusCode).toBe(204);
  expect(await pending(h, o.cookie, 'wrong@example.com')).toBeUndefined();
  expect((await h.pool.query('select (select count(*) from core.app_admins)::int as admins, (select count(*) from core.email_tokens where user_id = $1)::int as links', [person.userId])).rows)
    .toEqual([{ admins: 0, links: 0 }]);
  expect((await call(h, null, 'POST', '/api/auth/accept-invite', { token, password: 'member password 1' })).statusCode).toBe(422);
  expect((await call(h, o.cookie, 'DELETE', `/api/account/invites/${person.userId}`)).statusCode).toBe(404);
  expect((await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'wrong@example.com' })).statusCode).toBe(201);
});

test('only the owner, only their own account’s people, and never the owner themselves', async () => {
  const h = await makeHarness();
  const [o, other] = [await h.signUpVerified('dana@example.com'), await h.signUpVerified('other@example.com')];
  const member = await h.invitedMember(o.cookie, 'sam@example.com');
  await call(h, o.cookie, 'POST', '/api/account/invites', { email: 'new@example.com' });
  const invited = (await pending(h, o.cookie, 'new@example.com'))!;
  for (const [method, suffix] of [['POST', '/resend'], ['DELETE', '']] as const) {
    const url = `/api/account/invites/${invited.userId}${suffix}`;
    expect([(await call(h, member.cookie, method, url)).statusCode, (await call(h, null, method, url)).statusCode, (await call(h, other.cookie, method, url)).statusCode]).toEqual([403, 401, 404]);
    for (const id of [randomUUID(), 'nope']) expect((await call(h, o.cookie, method, `/api/account/invites/${id}${suffix}`)).statusCode).toBe(404);
    expect((await call(h, o.cookie, method, `/api/account/invites/${o.userId}${suffix}`)).statusCode).toBe(409);
  }
  expect((await pending(h, o.cookie, 'new@example.com'))!.pending).toBe(true);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- invites.test`
Expected: FAIL: the resend route answers 404.

- [ ] **Step 3: Write `resendInvite`, `revokeInvite` and the two routes**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an invitation is sent again with a new link, or taken back with everything it gave"
```

---

### Task 5 (S): Throttles, the purge, and a session renewed while it is used

**Files:**
- Create: `server/src/auth/throttle.ts`, `server/src/auth/purge.ts`, `server/test/throttle.test.ts`, `server/test/sessions.test.ts`
- Modify: `server/src/auth/service.ts` (`getSessionUser` renews; `logIn` notes `last_seen_at`), `server/src/auth/routes.ts` (`requireUser` sets the renewed cookie; the throttles of sign-up, forgot and resend-verification), `server/src/accounts/routes.ts` (the throttles of an invitation and its resend), `server/src/main.ts` (the purge, hourly), `server/test/harness.ts` (`HarnessOptions.trustProxy`)
- Modify (expectations change): none. `server/test/auth.test.ts`'s `the eleventh failed sign-in in 15 minutes is rate limited` stands as it is: sign-in keeps its own count.
- Test: `server/test/throttle.test.ts`, `server/test/sessions.test.ts`

**Interfaces:**
- Consumes: `core.throttle`, `core.users.last_seen_at` (Task 3); `THROTTLE_MESSAGES`; `Config.trustProxy` (Task 2); `SESSION_DAYS`, `setSessionCookie`; `startSweeper`; `ShutdownParts.others`.
- What exists today: sign-in counts failures for an address in `core.login_failures` and refuses the eleventh in 15 minutes (`MAX_FAILURES`, `FAILURE_WINDOW_MINUTES`), and never removes a row but that address's on a success; nothing limits sign-ups or invitations; a session lasts `SESSION_DAYS` from sign-in and `getSessionUser` reads it without ever moving its end (`where s.token_hash = $1 and s.expires_at > now()`).
- Produces:

```ts
// server/src/auth/throttle.ts
export interface Throttle { what: string; limit: number; minutes: number; words: string }
export const THROTTLES = {
  signUpNet:     { what: 'signup-net',     limit: 10, minutes: 60,    words: THROTTLE_MESSAGES.signUp },         // sign-ups from one network address
  verifyMail:    { what: 'verify-mail',    limit: 3,  minutes: 60,    words: THROTTLE_MESSAGES.verifyMail },     // verification emails to one address
  resetMail:     { what: 'reset-mail',     limit: 3,  minutes: 60,    words: THROTTLE_MESSAGES.resetMail },      // reset links to one address
  inviteAccount: { what: 'invite-account', limit: 20, minutes: 60,    words: THROTTLE_MESSAGES.inviteAccount },  // invitation emails of one account
  inviteAddress: { what: 'invite-address', limit: 3,  minutes: 1_440, words: THROTTLE_MESSAGES.inviteAddress },  // invitation emails to one address
} as const;
/** Counts one more of `t` for `key` (lower-cased), or refuses with `rate_limited` and `t.words` when `t.limit` were counted in the last `t.minutes`. */
export async function throttle(q: Queryable, t: Throttle, key: string, now?: () => Date): Promise<void>;
// server/src/auth/purge.ts
/** Removes what is no longer needed: sign-in failures and throttle counts older than two days, sessions that ended, and links used or ended more than a week ago. Answers how many rows went. */
export async function purgeOld(pool: Pool, now?: () => Date): Promise<number>;
// server/src/auth/service.ts
export const RENEW_AFTER_HOURS = 24;
/** The session's person, and whether its end was just moved (the cookie is then sent again). */
export async function getSessionUser(pool: Pool, token: string | undefined): Promise<(Me & { renewed: boolean }) | null>;
```

- **`throttle`** is two statements: `select count(*)::int as n from core.throttle where what = $1 and key = $2 and at > $3` (with `$3` `now - minutes`), refusing at `n >= limit`; else `insert into core.throttle (what, key, at) values ($1, $2, $4)`. Two requests at the same instant can both be counted at the limit's edge: the limit is a brake, not a lock.
- **Where each is asked**, before the work it limits: `POST /api/auth/signup`: `signUpNet` by `req.ip`, then `verifyMail` by the address; `POST /api/auth/resend-verification`: `verifyMail`; `POST /api/auth/forgot`: `resetMail` (counted for any address, so the refusal says nothing about who has an account); `POST /api/account/invites` and its resend: `inviteAddress` by the address and then `inviteAccount` by the account's id (so a mail refused for its address is not counted against the account). A refusal is 429 with the throttle's words; the limits in those words (`three times`, `20`) are the constants' and Task 1's test and this task's keep them in step.
- **A session renewed.** `getSessionUser`'s statement also returns `s.expires_at`; when less than `SESSION_DAYS` days minus `RENEW_AFTER_HOURS` hours of it are left (the session was last renewed more than a day ago), one statement moves it and notes the person seen: `with s as (update core.sessions set expires_at = now() + make_interval(days => $2) where token_hash = $1 returning user_id) update core.users u set last_seen_at = now() from s where u.id = s.user_id`. `requireUser` then calls `setSessionCookie(reply, config, token)` again, so the browser's copy lasts as long. A session used at least once in 30 days never ends; one left alone for 30 days ends as today. At most one extra statement a day for each session. `logIn` sets `last_seen_at` in the transaction that makes the session.
- **`purgeOld`**: four deletes: `core.login_failures where failed_at < now - 2 days`; `core.throttle where at < now - 2 days`; `core.sessions where expires_at < now`; `core.email_tokens where (used_at is not null and used_at < now - 7 days) or expires_at < now - 7 days`. `main.ts` runs it at start and every hour (`startSweeper(() => purgeOld(pool), 3_600_000)`), stopped with the rest (`others`).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/throttle.test.ts
import { THROTTLES, throttle } from '../src/auth/throttle.js';
import { purgeOld } from '../src/auth/purge.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const post = (h: Harness, url: string, payload: object, headers: Record<string, string> = {}) => h.app.inject({ method: 'POST', url, payload, headers });
const signup = (h: Harness, email: string, headers?: Record<string, string>) => post(h, '/api/auth/signup', { email, password: 'correct horse 1', accountName: 'Farm' }, headers);
const refused = (words: string) => [429, { error: { code: 'rate_limited', message: words } }];
const answer = (r: { statusCode: number; json(): unknown }) => [r.statusCode, r.json()];

test('the limits are stated once, and their words say them', () => {
  expect(Object.values(THROTTLES).map((t) => [t.what, t.limit, t.minutes])).toEqual([['signup-net', 10, 60], ['verify-mail', 3, 60], ['reset-mail', 3, 60], ['invite-account', 20, 60], ['invite-address', 3, 1440]]);
  expect([THROTTLES.verifyMail.words.includes('three times'), THROTTLES.resetMail.words.includes('three times'), THROTTLES.inviteAccount.words.includes('20 invitations'), THROTTLES.inviteAddress.words.includes('three times')]).toEqual([true, true, true, true]);
});

test('a count is kept for its window and its key only', async () => {
  const h = await makeHarness();
  let now = new Date('2026-12-07T12:00:00Z');
  const t = { what: 'test', limit: 2, minutes: 60, words: 'Too often.' };
  await throttle(h.pool, t, 'A@Example.com', () => now);
  await throttle(h.pool, t, 'a@example.com', () => now);
  await expect(throttle(h.pool, t, 'a@example.com ', () => now)).rejects.toMatchObject({ code: 'rate_limited', message: 'Too often.' });
  await throttle(h.pool, t, 'b@example.com', () => now);
  await throttle(h.pool, { ...t, what: 'other' }, 'a@example.com', () => now);
  now = new Date(now.getTime() + 3_600_001);
  await throttle(h.pool, t, 'a@example.com', () => now);
  // A refusal is not itself counted.
  expect((await h.pool.query("select count(*)::int as n from core.throttle where what = 'test' and key = 'a@example.com'")).rows).toEqual([{ n: 3 }]);
});

test('each throttle refuses past its limit in words and lets everyone else through', async () => {
  const h = await makeHarness();
  // Reset links: three to one address in an hour, whether or not it has an account.
  for (const email of ['dana@example.com', 'nobody@example.com']) {
    for (let i = 0; i < 3; i += 1) expect((await post(h, '/api/auth/forgot', { email })).statusCode).toBe(202);
    expect(answer(await post(h, '/api/auth/forgot', { email }))).toEqual(refused('That address was sent a link three times in the last hour. Look in its spam folder, or try again in an hour.'));
  }
  expect((await post(h, '/api/auth/forgot', { email: 'someone@example.com' })).statusCode).toBe(202);
  // Verification emails: the sign-up is the first.
  expect((await signup(h, 'ben@example.com')).statusCode).toBe(201);
  for (let i = 0; i < 2; i += 1) expect((await post(h, '/api/auth/resend-verification', { email: 'ben@example.com' })).statusCode).toBe(202);
  expect(answer(await post(h, '/api/auth/resend-verification', { email: 'BEN@example.com' }))).toEqual(refused('That address was sent a verification email three times in the last hour. Look in its spam folder, or try again in an hour.'));
  // Invitations: three to one address in a day, twenty of one account in an hour; another account is not held up.
  const o = await h.signUpVerified('dana@example.com');
  const invite = (email: string, cookie = o.cookie) => post(h, '/api/account/invites', { email }, { cookie });
  expect((await invite('sam@example.com')).statusCode).toBe(201);
  const sam = (await h.pool.query<{ id: string }>("select id from core.users where email = 'sam@example.com'")).rows[0]!.id;
  for (let i = 0; i < 2; i += 1) expect((await post(h, `/api/account/invites/${sam}/resend`, {}, { cookie: o.cookie })).statusCode).toBe(204);
  expect(answer(await post(h, `/api/account/invites/${sam}/resend`, {}, { cookie: o.cookie }))).toEqual(refused('That address was sent an invitation three times today. Try again tomorrow.'));
  for (let i = 0; i < 17; i += 1) expect((await invite(`p${i}@example.com`)).statusCode).toBe(201);
  expect(answer(await invite('one-more@example.com'))).toEqual(refused('This account has sent 20 invitations in the last hour. Try again in an hour.'));
  expect((await h.pool.query("select count(*)::int as n from core.users where email = 'one-more@example.com'")).rows).toEqual([{ n: 0 }]);
  const other = await h.signUpVerified('other@example.com');
  expect((await invite('theirs@example.com', other.cookie)).statusCode).toBe(201);
});

test('behind the proxy a visitor is counted by their own address: the eleventh sign-up from one is refused, and another visitor is not', async () => {
  const h = await makeHarness({ trustProxy: true });
  const from = (ip: string) => ({ 'x-forwarded-for': ip });
  for (let i = 0; i < 10; i += 1) expect((await signup(h, `a${i}@example.com`, from('203.0.113.7'))).statusCode).toBe(201);
  expect(answer(await signup(h, 'a10@example.com', from('203.0.113.7')))).toEqual(refused('Too many sign-ups from this connection. Try again in an hour.'));
  expect((await signup(h, 'b0@example.com', from('203.0.113.8'))).statusCode).toBe(201);
  expect((await h.pool.query("select count(*)::int as n from core.users where email = 'a10@example.com'")).rows).toEqual([{ n: 0 }]);
});

test('the purge removes what is no longer needed and nothing that is', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await h.pool.query(`insert into core.login_failures (email, failed_at) values ('x@example.com', now() - interval '3 days'), ('x@example.com', now() - interval '1 hour')`);
  await h.pool.query(`insert into core.throttle (what, key, at) values ('t', 'k', now() - interval '3 days'), ('t', 'k', now())`);
  await h.pool.query(`insert into core.sessions (id, user_id, token_hash, expires_at) values (gen_random_uuid(), $1, 'old', now() - interval '1 minute')`, [o.userId]);
  await h.pool.query(`insert into core.email_tokens (id, user_id, purpose, token_hash, expires_at, used_at) values
    (gen_random_uuid(), $1, 'reset', 'used-long-ago', now() + interval '1 hour', now() - interval '8 days'),
    (gen_random_uuid(), $1, 'reset', 'ended-long-ago', now() - interval '8 days', null),
    (gen_random_uuid(), $1, 'reset', 'open', now() + interval '1 hour', null)`, [o.userId]);
  expect(await purgeOld(h.pool)).toBe(5);
  expect((await h.pool.query(`select (select count(*) from core.login_failures)::int as failures, (select count(*) from core.throttle where what = 't')::int as counts,
    (select count(*) from core.sessions)::int as sessions, (select count(*) from core.email_tokens where purpose = 'reset')::int as links`)).rows).toEqual([{ failures: 1, counts: 1, sessions: 1, links: 1 }]);
  expect(await purgeOld(h.pool)).toBe(0);
});
```

```ts
// server/test/sessions.test.ts
import { RENEW_AFTER_HOURS, SESSION_DAYS } from '../src/auth/service.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a session in use is renewed once a day, with its cookie; one left alone for thirty days ends', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const me = () => h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: o.cookie } });
  const daysLeft = async () => Number((await h.pool.query('select extract(epoch from expires_at - now()) / 86400 as d from core.sessions')).rows[0].d);
  expect([SESSION_DAYS, RENEW_AFTER_HOURS]).toEqual([30, 24]);
  // Just signed in: nothing to renew, no cookie sent again, and /api/me is the five keys it was.
  const fresh = await me();
  expect([fresh.statusCode, fresh.headers['set-cookie'], Object.keys(fresh.json()).sort()]).toEqual([200, undefined, ['accountId', 'accountName', 'email', 'isOwner', 'userId']]);
  // Two days in: the next request moves its end to thirty days from now and sends the cookie again.
  await h.pool.query("update core.sessions set expires_at = expires_at - interval '2 days'");
  await h.pool.query('update core.users set last_seen_at = null');
  const renewed = await me();
  expect(String(renewed.headers['set-cookie'])).toMatch(/^sl_session=[^;]+;.*Max-Age=2592000/);
  expect(await daysLeft()).toBeGreaterThan(29.9);
  expect((await h.pool.query('select last_seen_at is not null as seen from core.users where id = $1', [o.userId])).rows).toEqual([{ seen: true }]);
  expect((await me()).headers['set-cookie']).toBeUndefined();
  // Left alone until its end, it is over.
  await h.pool.query("update core.sessions set expires_at = now() - interval '1 second'");
  expect((await me()).statusCode).toBe(401);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- throttle.test sessions.test`
Expected: FAIL, cannot find module `../src/auth/throttle.js`.

- [ ] **Step 3: Write `throttle.ts` and `purge.ts`; ask the throttles in the five routes; renew a session and note the person seen; the purge in `main.ts`; `HarnessOptions.trustProxy`**

`signUpVerified` and `invitedMember` of the harness make at most a few sign-ups and invitations for a test and are not slowed. A test of an earlier stage that signs up more than ten accounts from one address or invites more than twenty people in one account is given accounts of its own for the surplus and is listed in the commit's report (none is known today).

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: sign-ups, reset links, verification emails and invitations are throttled in words, old counts are purged, and a session in use is renewed"
```

---

### Task 6 (W): The site: four pages with no script, and the app's own pages from `/apps`

**Files:**
- Create: `web/src/site/copy.ts`, `web/src/site/pages.ts`, `web/src/site/site.css`, `web/src/site/plugin.ts`, `web/src/site/pages.test.ts`
- Rename: `web/index.html` to `web/app.html` (its content unchanged)
- Modify: `web/vite.config.ts` (the plugin), `web/src/App.tsx` (`/apps` is the list of apps; `/` and every unknown address go there; the brand link), and every link or move to `/` in the app: today `web/src/tables/TablePage.tsx`, `web/src/reports/ReportDesigner.tsx`, `web/src/RouteError.tsx`, `web/src/apps/HomeChooser.tsx`, `web/src/apps/AppPage.tsx` (twice), `web/src/auth/AcceptInvitePage.tsx`, `web/src/auth/SignInPage.tsx`, and whatever stages 5 to 8a added, found with `grep -rnE "to=\"/\"|to: '/'|navigate\('/'" web/src`; `e2e/smoke.spec.ts` (every `page.goto('/')` that means the list of apps becomes `page.goto('/apps')`)
- Test: `web/src/site/pages.test.ts`, `web/src/App.test.tsx` (two tests added)

**Interfaces:**
- Consumes: `PLANS`, `planOf`, `priceText`, `TRIAL_PLAN` (8a); `SEAT_PRICE`, `COMPARE_PEOPLE`, `compareLines`, `trialPromise`, `SUPPORT_EMAIL`, `readLegal`, `LegalText` (Task 1); the tokens at the top of `web/src/styles.css` (`--ink`, `--muted`, `--paper`, `--ground`, `--line`, `--accent`, `--tap`, the system font).
- How the web is served today: one entry, `web/index.html`, whose script draws everything, so a search engine that runs no script reads an empty page; `/` is the list of apps for someone signed in (`<Route path="/" element={<RequireSignIn><AppListPage /></RequireSignIn>} />`) and sends everyone else to `/signin`.
- Produces:

```ts
// web/src/site/pages.ts
export type SitePath = '/' | '/pricing' | '/terms' | '/privacy';
export const SITE_PATHS: readonly SitePath[];
export interface SiteData { plans: readonly Plan[]; seat: SeatPrice; people: number; supportEmail: string; terms: LegalText; privacy: LegalText; css: string }
/** One public page as a whole HTML document: its style inside it, no script, every text escaped. */
export function sitePage(path: SitePath, data: SiteData): string;
/** `robots.txt`: everything may be read but `/api/`. */
export const ROBOTS: string;
// web/src/site/plugin.ts
/** The address as a page of the site, or null: `/pricing` and `/pricing/` are the pricing page. */
export function sitePathOf(pathname: string): SitePath | null;
/** Whether an address is the app's to draw: not a page of the site, not `/api/`, not a file, not one of Vite's own. */
export function isAppAddress(pathname: string): boolean;
/** Serves the four pages in development and writes them in a build, beside the app. */
export function sitePlugin(): Plugin;
```

- **The plugin.** It reads `web/src/site/site.css` and the two files of `shared/legal/` from disk each time it makes a page, and takes the plans, the seat price and the support address from the shared files, imported by their paths (`../../../shared/src/plans.ts`, `../../../shared/src/site.ts`): a configuration file's imports are bundled before the workspace's own names resolve.
  - `config`: `appType: 'mpa'` and `build.rollupOptions.input` the one entry `app.html`, so no page falls back to a file that is not there.
  - `configureServer` and `configurePreviewServer`: one middleware, before Vite's own, for `GET` and `HEAD`: an address `sitePathOf` knows is answered with `sitePage` as `text/html; charset=utf-8`; an address `isAppAddress` accepts, asked for as a document (`Accept` holds `text/html`), has its `url` set to `/app.html` and goes on to Vite; `/robots.txt` is `ROBOTS`; everything else goes on untouched.
  - `generateBundle`: emits `index.html` (the home page), `pricing/index.html`, `terms/index.html`, `privacy/index.html` and `robots.txt`. The pictures are `web/public/site/*.png`, which Vite copies as they are. A host serves a file when there is one, a folder's `index.html`, and `app.html` for anything else (`docs/deploy.md`, Task 14).
- **A page** is `<!doctype html>`, `<html lang="en">`, `<meta charset>`, the viewport, one `<title>`, a `<meta name="description">`, `<link rel="canonical">` as a path, an empty icon (`<link rel="icon" href="data:,">`), one `<style>` holding `site.css`, and a body with: a header (the name `Shortline` linking to `/`, then `Pricing`, `Sign in`, and `Sign up` drawn as a button), `<main>`, and a footer (`Terms`, `Privacy`, and `Questions? Write to <SUPPORT_EMAIL>` as a `mailto:` link). No script, no font and no stylesheet is asked for. Every picture has its `width`, `height`, `alt` and `loading="lazy"`.
- **`site.css`** uses the app's own colours, font stack and sizes, copied as custom properties at its top with a comment naming `web/src/styles.css` as their source: one column up to 640 px, text of 16 px, links that act as buttons (`.button`) 48 px tall, pictures `max-width: 100%; height: auto`, a table of plans that becomes one block a plan under 480 px. Under 8 KB.
- **The words**, each once in `web/src/site/copy.ts`:

  | Page | What it says |
  | --- | --- |
  | Home | Title `Shortline: tables, forms and reports for farms, at one flat price`. Heading `Tables, forms and reports for your operation, at one flat price`. `Shortline is an app builder for farms and ag businesses. You define your own tables, link them together, and get forms that work on a phone, reports and automations on top. There is no code to write and no charge for each person.` Then `It is for the office and the shop of an operation that keeps its equipment, work orders, farm units or loads on paper, in spreadsheets, or in a product that charges by the seat.` |
  | Home, `Start from something that already works` | The three templates, each a name, a sentence and its picture: `Equipment and work orders`: `Every machine with its work orders: what is open, what is overdue, and what each one cost.` `Farm units and yield`: `Each farm unit with what it yielded, totalled by unit and by crop.` `Load sheets`: `A load entered from the cab in a few taps, with net weights totalled by farm unit.` Then `Each comes with its tables, an entry form for a phone, its reports and a few example records you can take away. Change anything, or start empty.` |
  | Home, `One price for the whole crew` | The four sentences of `compareLines(COMPARE_PEOPLE)`, the source last and smaller, its address a link. |
  | Home, `Try it` | `trialPromise()`, then `Sign up` as a button and `See pricing` as a link. |
  | Pricing | Title `Pricing: Shortline`. Heading `Pricing`. `One flat price a month for the whole account, with as many people as you like. The price goes by how many records you keep.` Then the plans as a table (`Plan`, `Records`, `A month`), from `PLANS`. Then `trialPromise()` and `Sign up`. Then `At the cap`: `When an account has used its plan's records, new records can't be added until some are deleted or the plan is moved up. Nothing already there is ever deleted or locked.` And `If a payment fails`: `You are told by email, and nothing changes for 14 days. After that the account is paused: everything can still be read, exported and printed, and paying brings it back. Nothing is deleted for not paying.` (the 14 is `GRACE_DAYS`). |
  | Terms, Privacy | Titles `Terms: Shortline` and `Privacy: Shortline`; headings `Terms` and `Privacy`. While the text is to come: `The terms are still being written. They will be here before anyone can sign up.` (`The privacy notice is still being written. It will be here before anyone can sign up.`). Once it is there: its headings as `<h2>` and its paragraphs as `<p>`, and nothing else. |

- **The app.** `App.tsx`: `<Route path="/apps" element={<RequireSignIn><AppListPage /></RequireSignIn>} />`; `/` and `*` become `<Navigate to="/apps" replace />` inside `RequireSignIn` (a move inside the app; an address typed into the browser is the site's page); the header's `Shortline` links to `/apps`. Every `to="/"`, `to: '/'` and `navigate('/')` of the app becomes `/apps`. `SignInPage` sends someone who is already signed in to `/apps`. No page's words change.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/site/pages.test.ts
import { readFileSync } from 'node:fs';
import { PLANS } from '@shortline/shared/plans';
import { COMPARE_PEOPLE, SEAT_PRICE, SUPPORT_EMAIL, compareLines, readLegal, trialPromise } from '@shortline/shared/site';
import { ROBOTS, SITE_PATHS, sitePage, type SiteData } from './pages';
import { isAppAddress, sitePathOf } from './plugin';

const css = readFileSync(new URL('./site.css', import.meta.url), 'utf8');
const toCome = readLegal('TO COME\nStill being written.');
const data = (over: Partial<SiteData> = {}): SiteData => ({ plans: PLANS, seat: SEAT_PRICE, people: COMPARE_PEOPLE, supportEmail: SUPPORT_EMAIL, terms: toCome, privacy: toCome, css, ...over });
/** A page as a reader with no script and no pictures gets it: its text, with entities read. */
const textOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent!.replace(/\s+/g, ' ');
const dom = (html: string) => new DOMParser().parseFromString(html, 'text/html');

test('each page is one small document with no script, and says what it is to a search engine', () => {
  expect(SITE_PATHS).toEqual(['/', '/pricing', '/terms', '/privacy']);
  for (const path of SITE_PATHS) {
    const html = sitePage(path, data());
    expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    expect(new TextEncoder().encode(html).length, path).toBeLessThan(30_000);
    expect([/<script/i.test(html), /<link[^>]+stylesheet/i.test(html), /@import|url\(|@font-face/i.test(html)], path).toEqual([false, false, false]);
    const d = dom(html);
    expect([d.querySelectorAll('title').length, d.querySelectorAll('h1').length, d.querySelectorAll('style').length], path).toEqual([1, 1, 1]);
    expect(d.querySelector('meta[name="viewport"]')!.getAttribute('content')).toBe('width=device-width, initial-scale=1');
    expect(d.querySelector('meta[name="description"]')!.getAttribute('content')!.length).toBeGreaterThan(60);
    expect(d.querySelector('link[rel="canonical"]')!.getAttribute('href')).toBe(path);
    for (const img of d.querySelectorAll('img')) expect([img.getAttribute('loading'), !!img.getAttribute('alt'), !!img.getAttribute('width'), !!img.getAttribute('height')], path).toEqual(['lazy', true, true, true]);
    // The way in and the way around, on every page.
    const links = [...d.querySelectorAll('a')].map((a) => [a.textContent!.trim(), a.getAttribute('href')]);
    for (const link of [['Shortline', '/'], ['Pricing', '/pricing'], ['Sign in', '/signin'], ['Sign up', '/signup'], ['Terms', '/terms'], ['Privacy', '/privacy'], [SUPPORT_EMAIL, `mailto:${SUPPORT_EMAIL}`]]) {
      expect(links, path).toContainEqual(link);
    }
  }
  expect(new TextEncoder().encode(css).length).toBeLessThan(8_000);
  expect([/\.button\s*\{[^}]*min-height:\s*48px/.test(css), /img\s*\{[^}]*max-width:\s*100%/.test(css)]).toEqual([true, true]);
  expect(ROBOTS).toBe('User-agent: *\nAllow: /\nDisallow: /api/\n');
});

test('the home page says what Shortline is and who it is for, shows the three templates, and sets its price beside paying by the seat', () => {
  const html = sitePage('/', data());
  const text = textOf(html);
  expect(dom(html).querySelector('h1')!.textContent).toBe('Tables, forms and reports for your operation, at one flat price');
  expect(text).toContain('Shortline is an app builder for farms and ag businesses.');
  expect(text).toContain('There is no code to write and no charge for each person.');
  for (const name of ['Equipment and work orders', 'Farm units and yield', 'Load sheets']) expect(text).toContain(name);
  expect([...dom(html).querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/site/equipment.png', '/site/farm-units.png', '/site/load-sheets.png']);
  const lines = compareLines(12);
  for (const line of [lines.listed, lines.sum, lines.flat, lines.source]) expect(text).toContain(line);
  expect(text).toContain('12 × $35 = $420 a month');
  expect(dom(html).querySelector(`a[href="${SEAT_PRICE.source}"]`)).not.toBeNull();
  expect(text).toContain(trialPromise());
});

test('the arithmetic is worked from the figures, wherever they are changed; the pricing page is the plans from their one definition', () => {
  const dearer = data({ people: 10, seat: { ...SEAT_PRICE, centsPerSeat: 4000, checked: '2027-02-01' }, plans: [{ ...PLANS[0]!, monthlyCents: 3900, records: 6000 }, PLANS[1]!, PLANS[2]!] });
  const home = textOf(sitePage('/', dearer));
  expect(home).toContain('For 10 people that is 10 × $40 = $400 a month.');
  expect(home).toContain("Shortline's Starter plan is $39 a month for everyone, for up to 6,000 records.");
  expect(home).toContain('on 2027-02-01');
  expect(home).not.toContain('$420');
  const rows = (d: SiteData) => [...dom(sitePage('/pricing', d)).querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('th, td')].map((c) => c.textContent!.trim()));
  expect(rows(data())).toEqual([['Starter', '5,000', '$29'], ['Farm', '25,000', '$59'], ['Operation', '100,000', '$119']]);
  expect(rows(dearer)[0]).toEqual(['Starter', '6,000', '$39']);
  const pricing = textOf(sitePage('/pricing', data()));
  expect(pricing).toContain("When an account has used its plan's records, new records can't be added until some are deleted or the plan is moved up. Nothing already there is ever deleted or locked.");
  expect(pricing).toContain('You are told by email, and nothing changes for 14 days.');
  expect(pricing).toContain('Nothing is deleted for not paying.');
});

test('terms and privacy say plainly that the text is to come, and show it once it is there, escaped', () => {
  expect(textOf(sitePage('/terms', data()))).toContain('The terms are still being written. They will be here before anyone can sign up.');
  expect(textOf(sitePage('/privacy', data()))).toContain('The privacy notice is still being written. It will be here before anyone can sign up.');
  const written = sitePage('/terms', data({ terms: readLegal('# Using Shortline\nYou may use it <b>freely</b> & well.\n\n# Payment\nMonthly.') }));
  expect([...dom(written).querySelectorAll('main h2')].map((h) => h.textContent)).toEqual(['Using Shortline', 'Payment']);
  expect(dom(written).querySelector('main p')!.textContent).toBe('You may use it <b>freely</b> & well.');
  expect(written).not.toContain('<b>freely</b>');
  expect(textOf(written)).not.toContain('still being written');
});

test('nothing on the site is made up', () => {
  const all = SITE_PATHS.map((p) => textOf(sitePage(p, data()))).join(' ');
  expect(all).not.toMatch(/trusted by|testimonial|award|as seen|customers? (say|love|trust)|\d[\d,]* (farms|customers|users|operations|businesses)\b|★|%/i);
  // The only other product named is the one whose listed price is cited, and it is named with its source and day.
  expect(all.match(/Quickbase/g)!.length).toBe(3);
  expect(all).toContain('quickbase.com/plans-and-pricing on 2026-12-07');
});

test('which addresses are the site’s, which the app’s, and which neither', () => {
  expect([sitePathOf('/'), sitePathOf('/pricing'), sitePathOf('/pricing/'), sitePathOf('/terms'), sitePathOf('/privacy/'), sitePathOf('/apps'), sitePathOf('/pricing/x')]).toEqual(['/', '/pricing', '/pricing', '/terms', '/privacy', null, null]);
  for (const mine of ['/apps', '/apps/a1', '/signup', '/signin', '/verify', '/account', '/tables/t1/records/new', '/anything/else']) expect([mine, isAppAddress(mine)]).toEqual([mine, true]);
  for (const not of ['/', '/pricing', '/api/me', '/api', '/src/main.tsx', '/@vite/client', '/node_modules/x.js', '/site/equipment.png', '/robots.txt', '/app.html']) expect([not, isAppAddress(not)]).toEqual([not, false]);
});
```

```tsx
// web/src/App.test.tsx (added)
test('the list of apps is at /apps, and the app sends / and any address it does not know there', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } });
  for (const path of ['/apps', '/', '/nowhere']) {
    const view = renderApp(<App />, path);
    expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Shortline' })).toHaveAttribute('href', '/apps');
    view.unmount();
  }
});

test('someone already signed in who opens the sign-in page is taken to their apps', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } });
  renderApp(<App />, '/signin');
  expect(await screen.findByRole('heading', { name: 'Your apps' })).toBeVisible();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- pages.test`
Expected: FAIL, cannot find module `./pages`.

- [ ] **Step 3: Write the copy, the pages, the style and the plugin; rename the entry; move the app to `/apps`**

Then, by hand, once: `npm run build -w web` and look in `web/dist/` for `index.html`, `pricing/index.html`, `terms/index.html`, `privacy/index.html`, `robots.txt` and `app.html`, each page under 30 KB; and `npm run dev`, where `http://localhost:5173/` is the home page, `/pricing/` the pricing page, and `/signup`, `/apps` and a reload on `/tables/<id>` are the app. What the build or the development server does differently from this task's account of the plugin is fixed here and said in the commit's report.

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. The pictures are not there yet (Task 8 makes them); nothing in this task's tests reads them from disk.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a home page, pricing, terms and privacy that need no script, built beside the app, whose own pages now start at /apps"
```

---

### Task 7 (W): Signing up from the site, and a first app from a template

**Files:**
- Create: `web/src/siteApi.ts`
- Modify: `web/src/auth/SignUpPage.tsx`, `web/src/auth/VerifyPage.tsx`, `web/src/apps/AppListPage.tsx`
- Modify (expectations change): `web/src/auth/VerifyPage.test.tsx`: `Your email is verified. You can sign in now.` becomes `Your email is verified. Sign in to make your first app.`; `e2e/smoke.spec.ts`'s `signUp` helper: `await expect(page.getByRole('status')).toContainText('Your email is verified');` stands as it is.
- Test: `web/src/auth/SignUpPage.test.tsx`, `web/src/auth/VerifyPage.test.tsx`, `web/src/apps/AppListPage.test.tsx` (tests added)

**Interfaces:**
- Consumes: `SiteState`, `trialPromise`, `AUTH_MESSAGES.signUpClosed` (Task 1); `GET /api/site` (the contract); `SignUpPage` as stage 5 left it (business name, your name, email, password); `NewAppPage` at `/apps/new` (stage 7), which `AppListPage`'s `New app` already links to.
- Produces: `web/src/siteApi.ts`: `export function useSite(): { site: SiteState | undefined; failed: boolean }` (`GET /api/site`, read once and kept for the page's life).
- **The sign-up page.** Above the form, `trialPromise()`. Under the button, `SIGNUP_LEGAL`: `By signing up you agree to the Terms and the Privacy notice.`, the two names plain links to `/terms` and `/privacy` (documents of the site, so `<a href>`, not the router's `Link`). While the site's state is being read the form is drawn and usable; when it answers `signUpOpen: false` the form is replaced by `<p role="status">Sign-up is not open yet.</p>` and a link `Sign in`; when the read fails the form stays (the server refuses a sign-up it must). A sign-up the server refuses with `signUpClosed` shows those words as the form's alert. Nothing on the page asks for a card or says one will be asked for.
- **The verify page.** Its success line is `VERIFIED_NEXT`, with `Sign in` as today.
- **The list of apps.** For the owner of an account with no app: under the heading, `FIRST_APP` and a button-link `Start with a template` to `/apps/new`, where stage 7's page offers the three templates and `Start empty`. With one app or more, or for anyone but the owner, the page is as it was.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/auth/SignUpPage.test.tsx (added)
test('signing up says what the trial is, asks for no card, and links the terms and the privacy notice', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } }, 'GET /api/site': { body: { signUpOpen: true } } });
  renderApp(<App />, '/signup');
  expect(await screen.findByText('Free for 30 days on the Starter plan, up to 5,000 records. No card needed.')).toBeVisible();
  expect(screen.getByText(/By signing up you agree to the/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
  expect(screen.getByRole('link', { name: 'Privacy notice' })).toHaveAttribute('href', '/privacy');
  expect(screen.queryByLabelText(/card/i)).toBeNull();
  expect(screen.getByRole('button', { name: 'Sign up' })).toBeVisible();
});

test('while sign-up is closed the page says so in place of its form; a refusal that arrives after all says so too', async () => {
  const base = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };
  mockApi({ ...base, 'GET /api/site': { body: { signUpOpen: false } } });
  const first = renderApp(<App />, '/signup');
  expect(await screen.findByRole('status')).toHaveTextContent('Sign-up is not open yet.');
  expect(screen.queryByRole('button', { name: 'Sign up' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  first.unmount();
  // The state could not be read: the form stays, and the server's own refusal is shown.
  mockApi({ ...base, 'POST /api/auth/signup': { status: 403, body: { error: { code: 'forbidden', message: 'Sign-up is not open yet.' } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/signup');
  await user.type(await screen.findByLabelText('Business name'), 'Calaway Farms');
  await user.type(screen.getByLabelText('Email'), 'dana@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Sign-up is not open yet.');
  expect(screen.getByLabelText('Email')).toHaveValue('dana@example.com');
});
```

```tsx
// web/src/apps/AppListPage.test.tsx (added)
test('an owner with no app yet is offered a template to start from; with an app, or for anyone else, the page is as it was', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] } });
  const first = renderApp(<App />, '/apps');
  expect(await screen.findByText('Start with a template: tables, a form and reports already made, with example records you can take away.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Start with a template' })).toHaveAttribute('href', '/apps/new');
  first.unmount();
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [{ id: 'a1', name: 'Shop', role: 'owner' }] }, 'GET /api/account/members': { body: [] } });
  const second = renderApp(<App />, '/apps');
  await screen.findByRole('link', { name: 'Shop' });
  expect(screen.queryByRole('link', { name: 'Start with a template' })).toBeNull();
  second.unmount();
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/apps': { body: [] } });
  renderApp(<App />, '/apps');
  await screen.findByRole('heading', { name: 'Your apps' });
  expect(screen.queryByRole('link', { name: 'Start with a template' })).toBeNull();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- SignUpPage.test AppListPage.test`
Expected: FAIL: the trial's sentence and the template's offer are not on their pages.

- [ ] **Step 3: Write `useSite`; change the three pages; the verify page's expectation**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: sign-up says what the trial is and links the legal text, stays closed while the server says so, and a new owner is offered a template"
```

---

### Task 8 (W): Checkpoint A: found, read, signed up, verified, a template picked and a load entered; the site's pictures

**Files:**
- Create: `e2e/site-shots.spec.ts`, `web/public/site/equipment.png`, `web/public/site/farm-units.png`, `web/public/site/load-sheets.png`
- Modify: `e2e/smoke.spec.ts` (two tests)
- Test: `e2e/smoke.spec.ts`; `web/src/site/pages.test.ts` (one test added)

**Interfaces:**
- Consumes: Tasks 1, 2, 6 and 7 merged; `signUp`, `newApp` (stage 7: `newApp(page, info, name, template?)`), `expectNoSidewaysScroll`, `shot`; stage 7's templates and their entry forms.
- Produces: the three pictures, made by a browser and committed; a test that they are there and small; and the stranger's journey in three browsers.

- [ ] **Step 1: Make the pictures**

```ts
// e2e/site-shots.spec.ts
// Makes the pictures of the three templates the home page shows. Not part of the suite: run it by itself when a
// template's look changes, with `SITE_SHOTS=1 npx playwright test site-shots --project=phone`, and commit what it writes.
import { expect, test } from '@playwright/test';
import { newApp, signUp } from './steps.ts';

test.skip(!process.env.SITE_SHOTS, 'run with SITE_SHOTS=1 to make the site\'s pictures');
test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2 });

for (const [id, template] of [['equipment', 'Equipment and work orders'], ['farm-units', 'Farm units and yield'], ['load-sheets', 'Load sheets']] as const) {
  test(`the ${template} template as the app draws it`, async ({ page, request }, info) => {
    await signUp(page, request, info, 'Calaway Farms');
    await newApp(page, info, template, template);
    await expect(page.getByRole('heading', { name: 'Chosen reports' })).toBeAttached();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `../web/public/site/${id}.png` });
  });
}
```

`signUp` and `newApp` live in `e2e/smoke.spec.ts` today; this task moves the helpers both files use into `e2e/steps.ts` and imports them in both, changing nothing they do. Each picture is the top of the template's home page on a 360 px phone at twice its size, 720 by 1,480.

```ts
// web/src/site/pages.test.ts (added)
test('the three pictures are there, are the size the page says, and are small enough for a weak signal', () => {
  for (const name of ['equipment', 'farm-units', 'load-sheets']) {
    const bytes = readFileSync(new URL(`../../public/site/${name}.png`, import.meta.url));
    expect([name, bytes.subarray(1, 4).toString('latin1'), bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([name, 'PNG', 720, 1480]);
    expect(bytes.length, name).toBeLessThan(200_000);
  }
  const img = new DOMParser().parseFromString(sitePage('/', data()), 'text/html').querySelector('img')!;
  expect([img.getAttribute('width'), img.getAttribute('height')]).toEqual(['360', '740']);
});
```

- [ ] **Step 2: Write the tests**

```ts
// e2e/smoke.spec.ts (added)
test('the site can be read with no script: what Shortline is, the three templates, the price beside paying by the seat, the plans, and the legal pages', async ({ browser }, info) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: info.project.use.viewport ?? { width: 360, height: 740 } });
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tables, forms and reports for your operation, at one flat price');
  for (const name of ['Equipment and work orders', 'Farm units and yield', 'Load sheets']) await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByText('For 12 people that is 12 × $35 = $420 a month.')).toBeVisible();
  await expect(page.getByText("Shortline's Starter plan is $29 a month for everyone, for up to 5,000 records.")).toBeVisible();
  await expect(page.getByText(/as listed at quickbase\.com\/plans-and-pricing on 2026-12-07/)).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'site-home');
  // One document and, as they are scrolled to, its three pictures: no script, no stylesheet, no font.
  await page.getByRole('img').last().scrollIntoViewIfNeeded();
  expect(requests.filter((p) => !p.startsWith('/site/'))).toEqual(['/']);
  expect((await page.getByRole('link', { name: 'Sign up' }).first().boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await page.getByRole('link', { name: 'See pricing' }).click();
  await expect(page.getByRole('heading', { name: 'Pricing', level: 1 })).toBeVisible();
  await expect(page.getByRole('row', { name: /Farm 25,000 \$59/ })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'site-pricing');
  await page.getByRole('link', { name: 'Terms' }).click();
  await expect(page.getByText('The terms are still being written. They will be here before anyone can sign up.')).toBeVisible();
  await page.getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  await context.close();
});

test('a stranger finds the site, signs up with no card, verifies, picks Load sheets and enters a load', async ({ page, request }, info) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign up' }).first().click();
  await expect(page.getByRole('heading', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByText('Free for 30 days on the Starter plan, up to 5,000 records. No card needed.')).toBeVisible();
  await expect(page.getByText(/card number|payment details/i)).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  const email = `office+${info.project.name}-${Date.now()}@example.com`;
  await page.getByLabel('Business name').fill('Calaway Farms');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse 1');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
  const mail = await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json();
  expect(mail.text).toContain('because this address was used to sign up for Shortline.');
  await page.goto(mail.text.match(/https?:\S+/)![0]);
  await expect(page.getByRole('status')).toContainText('Your email is verified. Sign in to make your first app.');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse 1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/apps$/);
  await page.getByRole('link', { name: 'Start with a template' }).click();
  await pickTemplate(page, 'Load sheets');
  // The template's own entry form, as stage 7 made it: a load is entered and saved.
  await enterALoad(page, info);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'first-load');
  // Nothing asked for a card on the way, and the account is in its trial.
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Plan' })).toContainText('30 days left in your trial');
});
```

`pickTemplate` and `enterALoad` are stage 7's steps for its new-app page and its Load sheets entry form, used as that stage's own browser test uses them; where it has them inline they are lifted into `e2e/steps.ts` unchanged.

- [ ] **Step 3: Run everything**

Run: `SITE_SHOTS=1 npx playwright test site-shots --project=phone` in `e2e/` once, then `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS in `desktop`, `phone` and `phone-webkit`, with the counts per project reported; the three pictures and the screenshots `site-home`, `site-pricing` and `first-load` looked at: the home page reads well at 360 px, no picture is wider than the page, and each picture shows its template and no person's real data.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "test: the site read with no script, and a stranger from the home page to a first load, in three browsers; the three templates' pictures"
```

---

### Task 9 (W): A forgotten password, a new password, the two emails sent again, and a request that is never answered

**Files:**
- Create: `web/src/auth/ForgotPage.tsx`, `web/src/auth/ResetPage.tsx`, `web/src/account/PasswordPart.tsx`, `web/src/auth/ForgotPage.test.tsx`, `web/src/auth/ResetPage.test.tsx`
- Modify: `web/src/App.tsx` (`/forgot`, `/reset`), `web/src/auth/SignInPage.tsx` (`Forgot your password?`; `Send the email again`), `web/src/account/AccountPage.tsx` (the password part, for everyone), `web/src/apps/MembersPanel.tsx` (`Send again` and `Take back` beside a person who has not joined), `web/src/api/client.ts` (the time limit), `web/src/import/api.ts` (its long requests say so)
- Test: the two new files; `web/src/auth/SignInPage.test.tsx`, `web/src/account/AccountPage.test.tsx`, `web/src/apps/MembersPanel.test.tsx`, `web/src/api/client.test.ts` (tests added)

**Interfaces:**
- Consumes: `AUTH_MESSAGES`, `inviteSentAgain`, `inviteTakenBack` (Task 1); the routes of the contract; `TextField`, `FormAlert`, `Page` (`web/src/ui.tsx`); `formErrors`, `api`, `answerFailure`; `ConfirmDialog` (`web/src/tables/Dialogs.tsx`); `holdProps`.
- What exists today: the sign-in page has no way back for someone who forgot their password and shows `Check your email to verify your address first` with nothing to press; `MembersPanel` lists a person who has not joined as pending with nothing to do about it; `api()` waits for as long as the browser does (`res = await fetch(path, {` with no signal).
- Produces:

```ts
// web/src/api/client.ts
export const API_TIMEOUT_MS = 30_000;
/** As before, and gives up after `opts.timeoutMs` (30 seconds unless given), answering as a lost connection does. */
export async function api<T>(method: string, path: string, body?: unknown, opts?: { timeoutMs?: number }): Promise<T>;
// web/src/auth/ForgotPage.tsx, ResetPage.tsx; web/src/account/PasswordPart.tsx
export const FORGOT_HINT: string;
export function ForgotPage(); export function ResetPage(); export function PasswordPart();
```

- **`api()`**: an `AbortController` whose `abort()` a timer calls after the time limit; the timer is cleared when the answer (its body included) is in. A request that timed out throws `answerFailure(0, '', path)`: `Can't reach Shortline. Check your connection and try again.`, so every page already shows it and lets go of what it held (a delete dialog's buttons among them). Uploads and file downloads are not `api()` and keep their own limits. `web/src/import/api.ts` passes `{ timeoutMs: 300_000 }` for an import's check and run, which read a whole file.
- **`/forgot`**: the heading `Forgot your password`, `FORGOT_HINT`, one `Email` field and `Email me a link`. Sent (202): the form is replaced by `<p role="status">` with `AUTH_MESSAGES.forgotSent`, whoever the address was, and a link `Sign in`. A field message is under the field; a throttle's words are the form's alert, with the form still there.
- **`/reset?token=…`**: the heading `Choose a new password`, one `New password` field (`autoComplete="new-password"`), the hint `Use at least 10 characters.`, and `Choose password`. Done (204): `AUTH_MESSAGES.resetDone` as a status and a link `Sign in`. A link that no longer works (422 with no field message): `AUTH_MESSAGES.resetInvalid` as an alert and a link `Ask for a new link` to `/forgot`, the form gone. With no token in the address the page shows that same alert at once and sends nothing.
- **The sign-in page**: under the form, `Forgot your password?` linking to `/forgot`. When a sign-in is answered `email_unverified`, a button `Send the email again` appears under the alert; pressed, it posts `POST /api/auth/resend-verification` with the address in the form, is held while that is out, and then a status line says `AUTH_MESSAGES.verifyAgain` (or the alert shows a throttle's words).
- **The account page's `Password` part**, for everyone signed in (under the owner's parts, or under `ACCOUNT_NOT_OWNER` for anyone else): `Current password`, `New password`, `Change password`. Changed (204): both fields are emptied and a status line says `AUTH_MESSAGES.passwordChanged`. Field messages under their fields; what was typed is kept on a failure; the button is held while the request is out.
- **`MembersPanel`**: beside each person who is `pending`, two buttons: `Send again` (`POST …/invites/:userId/resend`; then the panel's status line says `inviteSentAgain(email)`) and `Take back` (a `ConfirmDialog` asking `Take back the invitation of sam@example.com?`; confirmed, `DELETE …/invites/:userId`, the people are read again and the status line says `inviteTakenBack(email)`). Each button's name carries the address for a screen reader (`aria-label="Send the invitation to sam@example.com again"`). A refusal (a throttle, `That person has already joined`) is a fresh alert in the panel, and the people are read again.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/auth/ForgotPage.test.tsx
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, renderApp } from '../test-utils';

const nobody = { 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } };

test('asking for a link says the same thing whoever the address is', async () => {
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 202, body: { ok: true } } });
  const user = userEvent.setup();
  renderApp(<App />, '/forgot');
  expect(await screen.findByRole('heading', { name: 'Forgot your password' })).toBeVisible();
  expect(screen.getByText("Enter the address you sign in with, and we'll email you a link to choose a new password.")).toBeVisible();
  await user.type(screen.getByLabelText('Email'), 'dana@example.com');
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  expect(await screen.findByRole('status')).toHaveTextContent('If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.');
  expect(screen.queryByLabelText('Email')).toBeNull();
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
});

test('an address that is not one is said under the field; too many asks are said above the button, and the form stays', async () => {
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { email: 'Enter a valid email address' } } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/forgot');
  await user.type(await screen.findByLabelText('Email'), 'nope');
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  expect(await screen.findByText('Enter a valid email address')).toBeVisible();
  mockApi({ ...nobody, 'POST /api/auth/forgot': { status: 429, body: { error: { code: 'rate_limited', message: 'That address was sent a link three times in the last hour. Look in its spam folder, or try again in an hour.' } } } });
  await user.click(screen.getByRole('button', { name: 'Email me a link' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('That address was sent a link three times in the last hour.');
  expect(screen.getByLabelText('Email')).toHaveValue('nope');
});
```

```tsx
// web/src/auth/ResetPage.test.tsx
test('a new password is chosen from the link, once', async () => {
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 204 } });
  const user = userEvent.setup();
  renderApp(<App />, '/reset?token=abc');
  expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await user.type(screen.getByLabelText('New password'), 'a new long password');
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Your password is changed. Sign in with the new one.');
  expect(await (fetchMock.mock.calls.map((c) => c[0] as Request).find((r) => r.url.endsWith('/api/auth/reset'))!).clone().json()).toEqual({ token: 'abc', password: 'a new long password' });
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
});

test('a link that no longer works says so and offers a new one; a password too short is said under the field', async () => {
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { password: 'Use at least 10 characters' } } } } });
  const user = userEvent.setup();
  const first = renderApp(<App />, '/reset?token=abc');
  await user.type(await screen.findByLabelText('New password'), 'short');
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  expect(await screen.findByText('Use at least 10 characters', { selector: '.field-error' })).toBeVisible();
  mockApi({ ...nobody, 'POST /api/auth/reset': { status: 422, body: { error: { code: 'invalid', message: 'This link no longer works. Ask for a new one.' } } } });
  await user.click(screen.getByRole('button', { name: 'Choose password' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works. Ask for a new one.');
  expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute('href', '/forgot');
  expect(screen.queryByLabelText('New password')).toBeNull();
  first.unmount();
  // No link at all: the same, and nothing is sent.
  mockApi(nobody);
  renderApp(<App />, '/reset');
  expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works. Ask for a new one.');
  expect(fetchMock.mock.calls.some((c) => (c[0] as Request).method === 'POST')).toBe(false);
});
```

```ts
// web/src/api/client.test.ts (added)
test('a request that is never answered gives up after thirty seconds and answers as a lost connection does; one answered in time is left alone', async () => {
  vi.useFakeTimers();
  try {
    fetchMock.mockResponse((req) => new Promise((_resolve, reject) => { req.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
    const never = api('DELETE', '/api/tables/t1').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await never).toMatchObject({ status: 0, message: "Can't reach Shortline. Check your connection and try again." });
    // A longer limit, where one is asked for.
    const long = api('POST', '/api/imports/i1/run', {}, { timeoutMs: 300_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
    fetchMock.mockResponse(JSON.stringify({ ok: true }));
    expect(await api('GET', '/api/me')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await long).toMatchObject({ status: 0 });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
```

Tests added to their pages' files, each in the shape of those above: `SignInPage.test.tsx`: `the sign-in page links to a forgotten password; an address not yet verified can have its email sent again, and is told so`; `AccountPage.test.tsx`: `a password is changed from the account page: the fields are emptied and it says the other devices were signed out; a wrong current password is said under its field with what was typed kept; someone who is not the owner has the part too`; `MembersPanel.test.tsx`: `a person who has not joined can be sent the invitation again or have it taken back after a question; a person who has joined has neither button; a refusal is said and the people are read again`. Each asserts the exact words of the Messages table, the request's method and path, a held button's `aria-disabled` while its request is out (with `mockApiHolding`), and that focus stays on the button pressed.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- ForgotPage.test ResetPage.test client.test`
Expected: FAIL, cannot find module `./ForgotPage` (and `api` takes no fourth argument).

- [ ] **Step 3: Write the two pages and the password part; the sign-in page's link and button; the panel's two buttons; the time limit**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. A web test of an earlier stage that holds a request for longer than its own run with real timers is unaffected (thirty seconds); none uses fake timers across an `api()` call but the tests that say so.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a forgotten password, a changed password, a verification and an invitation sent again or taken back, and a request that gives up after thirty seconds"
```

---

### Task 10 (W): Checkpoint B: a password reset, an invitation sent again and taken back, on a desktop and two phones

**Files:**
- Modify: `e2e/smoke.spec.ts` (two tests)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: Tasks 1 to 9 merged; `signUp`, `expectNoSidewaysScroll`, `shot`; `GET /api/dev/last-email`.

- [ ] **Step 1: Write the tests**

```ts
// e2e/smoke.spec.ts (added)
test('a forgotten password: a link by email that works once, a new password, and the old one refused', async ({ page, request, browser }, info) => {
  const { email } = await signUp(page, request, info, 'Calaway Farms');
  // A second device, signed in with the old password.
  const other = await (await browser.newContext()).newPage();
  await other.goto('/signin');
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByRole('heading', { name: 'Your apps' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('status')).toContainText('If that address has a Shortline account, a link to choose a new password is on its way. It works for one hour.');
  await expectNoSidewaysScroll(page, info);
  const mail = await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json();
  expect(mail.subject).toBe('Choose a new Shortline password');
  const link = mail.text.match(/https?:\S+/)![0];
  await page.goto(link);
  await page.getByLabel('New password').fill('a new long password');
  await page.getByRole('button', { name: 'Choose password' }).click();
  await expect(page.getByRole('status')).toContainText('Your password is changed. Sign in with the new one.');
  await shot(page, info, 'reset-done');
  // The link is spent, the old password is refused, the new one works, and the other device was signed out.
  await page.goto(link);
  await page.getByLabel('New password').fill('yet another password');
  await page.getByRole('button', { name: 'Choose password' }).click();
  await expect(page.getByRole('alert')).toContainText('This link no longer works. Ask for a new one.');
  await page.goto('/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');
  await page.getByLabel('Password').fill('a new long password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();
  await other.reload();
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect((await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()).subject).toBe('Your Shortline password was changed');
  await other.context().close();
});

test('an invitation that never arrived is sent again and its new link works; one made by mistake is taken back', async ({ page, request, browser }, info) => {
  await signUp(page, request, info, 'Calaway Farms');
  const stamp = `${info.project.name}-${Date.now()}`;
  const [sam, wrong] = [`sam+${stamp}@example.com`, `wrong+${stamp}@example.com`];
  for (const address of [sam, wrong]) {
    await page.getByLabel('Invite by email').fill(address);
    await page.getByRole('button', { name: 'Invite' }).click();
    await expect(page.getByRole('status').filter({ hasText: `Invitation sent to ${address}.` })).toBeVisible();
  }
  const first = (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(sam)}`)).json()).text.match(/https?:\S+/)![0];
  await page.getByRole('button', { name: `Send the invitation to ${sam} again` }).click();
  await expect(page.getByText(`The invitation was sent to ${sam} again.`)).toBeVisible();
  const second = (await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(sam)}`)).json()).text.match(/https?:\S+/)![0];
  expect(second).not.toBe(first);
  await page.getByRole('button', { name: `Take back the invitation of ${wrong}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Take back' }).click();
  await expect(page.getByText(`The invitation of ${wrong} was taken back.`)).toBeVisible();
  await expect(page.getByText(wrong, { exact: true })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'people-invitations');
  // The invited person: the first link is dead, the second lets them in.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(first);
  await guest.getByLabel('Password').fill('member password 1');
  await guest.getByRole('button', { name: /accept|join/i }).click();
  await expect(guest.getByRole('alert')).toContainText('That invitation link is no longer valid');
  await guest.goto(second);
  await guest.getByLabel('Password').fill('member password 1');
  await guest.getByRole('button', { name: /accept|join/i }).click();
  await expect(guest).toHaveURL(/\/apps$/);
  await guest.context().close();
});
```

The accept-invitation page's button is named as that page has it when this task is built; the pattern stands for it here.

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS in `desktop`, `phone` and `phone-webkit`, with the counts per project reported and the screenshots `reset-done` and `people-invitations` looked at in each.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "test: a password reset that signs every device out, and an invitation sent again and taken back, in three browsers"
```

---

### Task 11 (S): A health check with a connection of its own, and a limit on one account's reads at once

**Files:**
- Create: `server/src/health.ts`, `server/src/records/readGate.ts`, `server/test/read-gate.test.ts`
- Modify: `server/src/records/store.ts` (`StoreOptions.reads`; each read through the gate), `server/src/app.ts` (`AppDeps.health`, `AppDeps.reads`; `/api/health`), the routes that make a store (`server/src/records/routes.ts`, `files/routes.ts`, `forms/routes.ts`, `reports/routes.ts`, and those stages 6 and 7 added: each `new RecordStore(pool, authorize, { … })` gains `reads: deps.reads`), `server/src/main.ts`, `server/test/harness.ts` (`HarnessOptions.reads`; `Harness.reads`, the gate its app was built with)
- Test: `server/test/read-gate.test.ts`, `server/test/health.test.ts` (one test added; `health check reaches the database` stands)

**Interfaces:**
- Consumes: `RecordStore`'s read methods (`list`, `get`, `getMany`, `reportPage`, `reportRecords`, `summarise`, and stage 6's `matching` and `readExact`, stage 7's `matchText`); `createPool`'s connection settings; `pg.Client`.
- What the notes say must be closed before launch (`docs/notes/stage-1-carryover.md`): "One account sending as many slow reads as the pool has connections (ten) delays every account's requests, the health check included, for up to the time limit". Today `/api/health` runs `await deps.pool.query('select 1');` on the shared pool.
- Produces:

```ts
// server/src/records/readGate.ts
export const READS_AT_ONCE = 4;          // record reads one account runs at once, of the pool's ten connections
export const READS_WAITING = 20;         // reads of one account that may wait their turn
export const READ_WAIT_MS = 5_000;       // how long one waits before it is refused
export const READS_BUSY = 'Too many reads are running for this account right now. Try again in a moment.';
export class ReadGate {
  constructor(opts?: { atOnce?: number; waiting?: number; waitMs?: number });
  /** Runs `read` when the account has a place free, in the order asked; refuses (`busy`, `READS_BUSY`) one that waited `waitMs` or found `waiting` already in line. The place is given back however `read` ends. */
  run<T>(accountId: string, read: () => Promise<T>): Promise<T>;
  /** How many reads the account has running and waiting. */
  load(accountId: string): { running: number; waiting: number };
}
// server/src/health.ts
/** Asks the database `select 1` on a connection kept for nothing else; false when it does not answer in `timeoutMs` (2,000 unless given). */
export class HealthCheck { constructor(databaseUrl: string, timeoutMs?: number); ok(): Promise<boolean>; close(): Promise<void> }
```

- **The store**: `StoreOptions` gains `reads?: ReadGate`; a private `reading<T>(ctx, run)` is `this.reads ? this.reads.run(ctx.accountId, run) : run()`, and each of the read methods named above runs its statements inside it (`reportRecords` for as long as its batches are read, so an export holds one place). A write and its read-back are not gated: a save is never refused for reads. The gate counts in the server process's memory, as the three uploads a person do.
- **The health check**: `GET /api/health` answers `{ ok: true }` when `deps.health.ok()`, else 503 `busy` `The database can't be reached right now.` A connection that died is dropped and made again at the next ask. `main.ts` makes one `HealthCheck(config.databaseUrl)` and one `ReadGate`, gives both to `buildApp`, and closes the health check with the pool. The harness makes both; `HarnessOptions.reads` lets a test give a gate with a short wait.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/read-gate.test.ts
import { READS_AT_ONCE, READS_BUSY, ReadGate } from '../src/records/readGate.js';
import { qualified } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
/** A read that ends when the test says. */
function held() { let end!: () => void; const done = new Promise<void>((r) => { end = r; }); return { read: () => done, end }; }

test('one account runs four reads at once; a fifth waits its turn, in order, and another account does not wait', async () => {
  const gate = new ReadGate({ waitMs: 60_000 });
  const first = Array.from({ length: READS_AT_ONCE }, held);
  const running = first.map((h) => gate.run('a', h.read));
  const order: string[] = [];
  const fifth = gate.run('a', async () => { order.push('fifth'); });
  const sixth = gate.run('a', async () => { order.push('sixth'); });
  expect(gate.load('a')).toEqual({ running: 4, waiting: 2 });
  await gate.run('b', async () => { order.push('other account'); });
  first[2]!.end();
  await fifth;
  first[0]!.end();
  await sixth;
  expect(order).toEqual(['other account', 'fifth', 'sixth']);
  for (const h of first) h.end();
  await Promise.all(running);
  expect(gate.load('a')).toEqual({ running: 0, waiting: 0 });
  // A read that throws gives its place back.
  await expect(gate.run('a', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  expect(gate.load('a')).toEqual({ running: 0, waiting: 0 });
});

// Waits the gate's own time limit, set to a twentieth of a second.
test('a read that waited too long, or found the line full, is refused in words and takes no place', async () => {
  const gate = new ReadGate({ atOnce: 1, waiting: 1, waitMs: 50 });
  const h = held();
  const running = gate.run('a', h.read);
  const waits = gate.run('a', async () => 'late');
  await expect(gate.run('a', async () => 'no room')).rejects.toMatchObject({ code: 'busy', message: READS_BUSY });
  await expect(waits).rejects.toMatchObject({ code: 'busy', message: READS_BUSY });
  expect(gate.load('a')).toEqual({ running: 1, waiting: 0 });
  h.end();
  await running;
  expect(await gate.run('a', async () => 'fine')).toBe('fine');
});

test('an account whose reads are stuck is refused a fifth, while another account reads, a save goes through and the health check answers', async () => {
  const h = await makeHarness({ reads: new ReadGate({ waitMs: 100 }) });
  const [a, b] = [await h.signUpVerified('a@example.com'), await h.signUpVerified('b@example.com')];
  const table = async (cookie: string) => {
    const call = (method: 'POST' | 'GET', url: string, payload?: object) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
    const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
    const id = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
    return { id, list: () => call('GET', `/api/tables/${id}/records`), add: () => call('POST', `/api/tables/${id}/records`, { values: {} }) };
  };
  const [mine, theirs] = [await table(a.cookie), await table(b.cookie)];
  // Account A's table is held, so its reads start and do not end.
  const holder = await h.pool.connect();
  try {
    await holder.query('begin');
    await holder.query(`lock table ${qualified(a.accountId, mine.id)} in access exclusive mode`);
    const stuck = Array.from({ length: READS_AT_ONCE }, () => mine.list());
    await vi.waitFor(() => expect(h.reads.load(a.accountId).running).toBe(READS_AT_ONCE));
    const fifth = await mine.list();
    expect([fifth.statusCode, fifth.json()]).toEqual([503, { error: { code: 'busy', message: READS_BUSY } }]);
    expect((await theirs.list()).statusCode).toBe(200);
    expect((await theirs.add()).statusCode).toBe(201);
    expect((await h.app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
    await holder.query('rollback');
    expect((await Promise.all(stuck)).map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
  } finally {
    holder.release();
  }
});
```

```ts
// server/test/health.test.ts (added)
test('the health check has a connection of its own: it answers while every connection of the pool is taken, and says so when the database is gone', async () => {
  const h = await makeHarness();
  const taken = await Promise.all(Array.from({ length: 10 }, () => h.pool.connect()));
  try {
    expect((await h.app.inject({ method: 'GET', url: '/api/health' })).json()).toEqual({ ok: true });
  } finally {
    for (const c of taken) c.release();
  }
  const gone = new HealthCheck('postgres://nobody:nothing@127.0.0.1:1/none', 200);
  expect(await gone.ok()).toBe(false);
  await gone.close();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- read-gate.test health.test`
Expected: FAIL, cannot find module `../src/records/readGate.js`.

- [ ] **Step 3: Write the gate and the health check; put the store's reads through the gate; give both to the app, `main.ts` and the harness**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. No earlier test runs five reads of one account at once for longer than five seconds; `server/test/report-summary.test.ts`'s 50,000-record reads run one at a time.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: one account runs four record reads at once and the health check has a connection of its own"
```

---

### Task 12 (S): Backup and restore of one account

**Files:**
- Create: `server/src/ops/pgTools.ts`, `server/src/ops/backup.ts`, `server/src/ops/restore.ts`, `scripts/backup.sh`, `scripts/restore.sh`, `server/test/backup.test.ts`
- Modify: `server/package.json` (the scripts `"backup": "tsx src/ops/backup.ts"` and `"restore": "tsx src/ops/restore.ts"`), `package.json` (`"backup": "npm run backup -w server --"`, `"restore": "npm run restore -w server --"`)
- Test: `server/test/backup.test.ts`

**Interfaces:**
- Consumes: `schemaName`, `quoteIdent` (`server/src/tenant/names.ts`); `runMigrations`; `loadConfig`, `createPool`; `node:child_process` (`spawn`), `node:fs/promises` (`cp`, `mkdir`, `readFile`, `writeFile`).
- Where an account's data is: its rows in the tables of `core` (the account, its people, apps, tables, fields, forms, reports, home lists, roles, memberships, automations and their runs, example-record marks, files' rows, its billing row and notices); one schema of its own, `acct_<hex>`, with a real table for each of its tables; and its files under `<FILES_DIR>/acct_<hex>/`. Nothing else holds anything of it.
- Produces:

```ts
// server/src/ops/pgTools.ts
/** How `pg_dump` and `pg_restore` are run: from `PG_BIN` when it is set, else from the path; in development, when neither has them, inside the Docker Compose database's own container. */
export async function pgTool(name: 'pg_dump' | 'pg_restore', args: string[], databaseUrl: string, io?: { stdin?: Readable; stdout?: Writable }): Promise<void>;
// server/src/ops/backup.ts
/** The tables of `core` an account's rows are in, parents before children, each with the condition that picks one account's rows; found from the catalog's foreign keys. */
export async function accountTables(q: Queryable): Promise<{ table: string; where: string }[]>;
/** Tables of `core` a backup leaves out, and why: links and sign-ins that must not be copied, and what is only in passing. */
export const NOT_BACKED_UP: Readonly<Record<string, string>>;
/** Writes one account's backup into `<outDir>/<account id>/<stamp>/` and answers that folder and its manifest. */
export async function backupAccount(o: { pool: Pool; databaseUrl: string; filesDir: string; accountId: string; outDir: string; now?: () => Date }): Promise<{ dir: string; manifest: BackupManifest }>;
/** Backs up every account, each into its own folder, and removes an account's folders older than `keepDays` (14 unless given). Answers how many were made and which failed. */
export async function backupAll(o: { pool: Pool; databaseUrl: string; filesDir: string; outDir: string; keepDays?: number; now?: () => Date }): Promise<{ made: number; failed: string[] }>;
// server/src/ops/restore.ts
export class RestoreRefused extends Error {}
/** Puts one account's backup into the database at `databaseUrl` and its files under `filesDir`: all of it, or nothing. Refuses a database that already holds the account, or is at another version. */
export async function restoreAccount(o: { from: string; databaseUrl: string; filesDir: string | null }): Promise<BackupManifest>;
```

- **A backup is a folder**: `manifest.json` (`BackupManifest`: the account's id and name, when it was made, the names in `public.schema_migrations`, each `core` table with its number of rows, and the number of files); `core.jsonl` (one line a row, `{"t":"<table>","r":{…}}`, tables in the order `accountTables` gives, a row as `row_to_json` wrote it); `schema.dump` (`pg_dump --format=custom --no-owner --no-privileges --schema=acct_<hex>`); and `files/`, the file and the thumbnail of each of the account's `core.files` rows, read from the files directory at the names `fileKey` and `thumbKey` give (a file waiting to be removed has no row and is not copied; one whose bytes are missing is named in the manifest's `missing` and the backup goes on). The rows and the dump are taken one after the other, not under one snapshot: a backup taken while the account is being written can hold a record its count does not, which the next recount corrects; the nightly timer runs when the account is quiet.
- **`accountTables`**: from `pg_constraint` (`contype = 'f'`) and `pg_class`, every table of schema `core` from which a chain of foreign keys reaches `core.accounts`, ordered so that a table comes after every table it refers to. Each table's condition follows one such chain, the shortest: for `core.apps`, `account_id = $1`; for `core.tables`, `app_id in (select id from core.apps where account_id = $1)`; and so on, columns and tables written through `quoteIdent`. A table in `NOT_BACKED_UP` is left out: `sessions` and `email_tokens` (sign-ins and links are never copied), `mail` (it can hold a link), `imports` (kept for a day), `standin` (the stand-in provider's). A table of `core` that reaches no account by a foreign key (`login_failures`, `throttle`, `payment_events`, `file_removals`, stage 6's clock) is not an account's and is not looked at. A name that is not a plain identifier stops the backup with an error that names it.
- **`restoreAccount`**, in order: the manifest is read (`format` 1, or refused); the target's `public.schema_migrations` must hold exactly the manifest's names (`This backup was made at another version of Shortline: …`, naming what differs); the target must hold neither a `core.accounts` row of that id nor a schema `acct_<hex>` (`That account is already in this database. A restore never overwrites.`); no address of the backup's people may already be a person of another account there (`<n> of this account's people already have accounts in this database.`). Then one transaction puts the rows in, a line at a time, with `insert into core.<table> overriding system value select * from json_populate_record(null::core.<table>, $1::json)`, and after them each identity column's sequence is set past its largest value. Then `pg_restore --no-owner --no-privileges --single-transaction --exit-on-error` reads `schema.dump`. If it fails, the account's rows are deleted again (`delete from core.accounts where id = $1`, which takes the rest by their foreign keys) and the schema dropped if any of it was made, and the error is thrown: nothing of the account is left. Last, with a `filesDir`, `files/` is copied to `<filesDir>/acct_<hex>/`.
- **The commands** (`server/src/ops/backup.ts` and `restore.ts`, when run as programs): `npm run backup -- --account <id> --out <dir>`, `npm run backup -- --all --out <dir> [--keep-days 14]`, and `npm run restore -- --from <a backup's folder> --to <database URL> [--files-dir <dir>]`. They read `DATABASE_URL` and `FILES_DIR` as the server does (a backup), print one line a table and a last line saying what was made or why it was refused, and exit 0 or 1. `scripts/backup.sh` and `scripts/restore.sh` are three lines each: `cd` to the repository and run the npm script with their arguments, so a timer and a person type the same thing. The passwords of database URLs go to the tools in `PGPASSWORD`, never on a command line.
- **`pgTool`**: the tool's major version must be the server's or newer (`pg_dump --version` against `show server_version_num`), else it stops with `pg_dump 15 can't back up a PostgreSQL 16 database. Install the PostgreSQL 16 client tools.`; the Docker fallback (`docker compose exec -T db <tool>`, the dump over its standard output) is taken only with `SHORTLINE_DEV=1`, so the suite passes on a machine with only Node and Docker.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/backup.test.ts
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { accountTables, backupAccount, backupAll, NOT_BACKED_UP } from '../src/ops/backup.js';
import { RestoreRefused, restoreAccount } from '../src/ops/restore.js';
import { runMigrations } from '../src/migrate.js';
import { createPool } from '../src/db.js';
import { qualified, schemaName } from '../src/tenant/names.js';
import { upload } from './files.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const temp: string[] = [];
const scratches: { name: string; admin: string }[] = [];
afterEach(async () => {
  for (const dir of temp.splice(0)) await rm(dir, { recursive: true, force: true });
  for (const s of scratches.splice(0)) { const c = new pg.Client({ connectionString: s.admin }); await c.connect(); await c.query(`drop database if exists ${s.name} with (force)`); await c.end(); }
});
const tempDir = async () => { const d = await mkdtemp(join(tmpdir(), 'shortline-backup-')); temp.push(d); return d; };
/** An empty, migrated database beside the harness's own, dropped after the test. */
async function scratch(h: Harness): Promise<{ url: string; pool: pg.Pool }> {
  const admin = process.env.TEST_DATABASE_URL ?? 'postgres://shortline:shortline@localhost:5432/shortline';
  const name = `shortline_test_restore_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await h.pool.query(`create database ${name}`);
  scratches.push({ name, admin });
  const url = new URL(admin); url.pathname = `/${name}`;
  const pool = createPool(url.toString());
  await runMigrations(pool);
  return { url: url.toString(), pool };
}
/** An account with an app, two linked tables, records and a file. */
async function farm(h: Harness, email: string, machines: string[]) {
  const o = await h.signUpVerified(email, `Farm of ${email}`);
  const call = (method: 'POST' | 'GET', url: string, payload?: object) => h.app.inject({ method, url, headers: { cookie: o.cookie }, ...(payload ? { payload } : {}) });
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const equipment = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Equipment' })).json().id as string;
  const jobs = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Jobs' })).json().id as string;
  const name = (await call('POST', `/api/tables/${equipment}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const photos = (await call('POST', `/api/tables/${equipment}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  const machine = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Machine', type: 'link', config: { targetTableId: equipment } })).json().id as string;
  const cost = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Cost', type: 'number' })).json().id as string;
  const fileId = (await upload(h, o.cookie, equipment, photos, { name: 'note.txt', bytes: new TextEncoder().encode(`a note of ${email}`) })).json().id as string;
  for (const [i, m] of machines.entries()) {
    const rec = (await call('POST', `/api/tables/${equipment}/records`, { values: { [name]: m, ...(i === 0 ? { [photos]: [fileId] } : {}) } })).json();
    await call('POST', `/api/tables/${jobs}/records`, { values: { [machine]: rec.id, [cost]: '1250.5' } });
  }
  return { o, call, equipment, jobs };
}
/** Everything of an account in a database, as text that can be compared. */
async function everything(pool: pg.Pool, accountId: string, tables: string[]) {
  const core: Record<string, unknown[]> = {};
  for (const t of await accountTables(pool)) core[t.table] = (await pool.query(`select row_to_json(x)::text as r from core."${t.table}" x where ${t.where} order by 1`, [accountId])).rows.map((r) => r.r);
  const records: Record<string, unknown[]> = {};
  for (const id of tables) records[id] = (await pool.query(`select row_to_json(x)::text as r from ${qualified(accountId, id)} x order by id`)).rows.map((r) => r.r);
  return { core, records };
}

test('which tables hold an account’s rows is read from the database itself: parents first, links and sign-ins left out', async () => {
  const h = await makeHarness();
  const tables = (await accountTables(h.pool)).map((t) => t.table);
  expect(tables[0]).toBe('accounts');
  for (const [child, parent] of [['users', 'accounts'], ['apps', 'accounts'], ['tables', 'apps'], ['fields', 'tables'], ['reports', 'tables'], ['billing', 'accounts'], ['app_members', 'roles']]) {
    expect([child, tables.indexOf(child) > tables.indexOf(parent), tables.includes(child)]).toEqual([child, true, true]);
  }
  expect(Object.keys(NOT_BACKED_UP).sort()).toEqual(['email_tokens', 'imports', 'mail', 'sessions', 'standin']);
  for (const out of [...Object.keys(NOT_BACKED_UP), 'login_failures', 'throttle', 'payment_events']) expect([out, tables.includes(out)]).toEqual([out, false]);
  // Every table of core is either an account's, left out by name, or no account's: a table added later is not forgotten silently.
  const all = (await h.pool.query<{ t: string }>("select table_name as t from information_schema.tables where table_schema = 'core'")).rows.map((r) => r.t);
  const noAccounts = ['login_failures', 'throttle', 'payment_events', 'automation_clock', 'file_removals'];
  expect(all.filter((t) => !tables.includes(t) && !(t in NOT_BACKED_UP) && !noAccounts.includes(t))).toEqual([]);
});

test('one account is restored into a scratch database, the same as it was, and the other is untouched', async () => {
  const h = await makeHarness();
  const [a, b] = [await farm(h, 'a@example.com', ['JD 8245R', 'Kubota M7']), await farm(h, 'b@example.com', ['Case 580'])];
  const out = await tempDir();
  const before = { a: await everything(h.pool, a.o.accountId, [a.equipment, a.jobs]), b: await everything(h.pool, b.o.accountId, [b.equipment, b.jobs]) };
  const made = await backupAll({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, outDir: out });
  expect(made).toEqual({ made: 2, failed: [] });
  const [stamp] = await readdir(join(out, a.o.accountId));
  const dir = join(out, a.o.accountId, stamp!);
  expect((await readdir(dir)).sort()).toEqual(['core.jsonl', 'files', 'manifest.json', 'schema.dump']);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  expect(manifest).toMatchObject({ format: 1, accountId: a.o.accountId, accountName: 'Farm of a@example.com', files: 1 });
  expect(await readFile(join(dir, 'core.jsonl'), 'utf8')).not.toMatch(/token_hash|b@example\.com/);

  const target = await scratch(h);
  const filesTo = await tempDir();
  try {
    expect(await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo })).toMatchObject({ accountId: a.o.accountId });
    // The same rows, records and file; nothing of the other account; and the place it came from as it was.
    expect(await everything(target.pool, a.o.accountId, [a.equipment, a.jobs])).toEqual(before.a);
    expect((await target.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 1 }]);
    expect((await target.pool.query('select count(*)::int as n from pg_namespace where nspname = $1', [schemaName(b.o.accountId)])).rows).toEqual([{ n: 0 }]);
    const kept = await readdir(join(filesTo, schemaName(a.o.accountId)));
    expect(kept.length).toBeGreaterThan(0);
    expect(await readdir(filesTo)).toEqual([schemaName(a.o.accountId)]);
    expect({ a: await everything(h.pool, a.o.accountId, [a.equipment, a.jobs]), b: await everything(h.pool, b.o.accountId, [b.equipment, b.jobs]) }).toEqual(before);
    // A record added there gets a number of its own: the sequences came too.
    const added = await target.pool.query(`insert into ${qualified(a.o.accountId, a.equipment)} (created_by, updated_by) values ($1, $1) returning id::int as id`, [a.o.userId]);
    expect(added.rows[0].id).toBe(3);
    // Restored again, it is refused and changes nothing.
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null })).rejects.toThrow('That account is already in this database. A restore never overwrites.');
  } finally {
    await target.pool.end();
  }
});

test('a restore is refused at another version, and leaves nothing when it fails half way', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const out = await tempDir();
  const { dir } = await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: out });
  const target = await scratch(h);
  try {
    const empty = async () => (await target.pool.query('select (select count(*) from core.accounts)::int as accounts, (select count(*) from core.users)::int as users, (select count(*) from pg_namespace where nspname like $1)::int as schemas', ['acct_%'])).rows[0];
    // Another version: a migration the backup never saw.
    await target.pool.query("insert into public.schema_migrations (name) values ('999_later.sql')");
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null })).rejects.toThrow(/^This backup was made at another version of Shortline: .*999_later\.sql/);
    await target.pool.query("delete from public.schema_migrations where name = '999_later.sql'");
    // Its records' part is damaged: the rows that went in first are taken out again.
    await writeFile(join(dir, 'schema.dump'), 'not a dump');
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null })).rejects.toThrow();
    expect(await empty()).toEqual({ accounts: 0, users: 0, schemas: 0 });
    await expect(restoreAccount({ from: join(out, 'nowhere'), databaseUrl: target.url, filesDir: null })).rejects.toBeInstanceOf(RestoreRefused);
  } finally {
    await target.pool.end();
  }
});
```

(`Harness.databaseUrl`, the URL of the harness's own database, is added to the harness in this task: one line beside `pool`.)

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- backup.test`
Expected: FAIL, cannot find module `../src/ops/backup.js`.

- [ ] **Step 3: Write `pgTools.ts`, `backup.ts`, `restore.ts`, the two scripts and the four npm scripts; `Harness.databaseUrl`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. Then by hand, once, against the development database: `npm run backup -- --all --out /tmp/shortline-backups` and a restore of one of its folders into a database made for it (`createdb`, then the server's migrations), read back with `psql`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: one account is backed up to a folder and restored into a named database, all of it or nothing, without touching another"
```

---

### Task 13 (S): The operator's command

**Files:**
- Create: `server/src/ops/admin.ts`, `server/src/admin.ts`, `server/test/admin.test.ts`
- Modify: `server/package.json` (`"admin": "tsx src/admin.ts"`), `package.json` (`"admin": "npm run admin -w server --"`), `server/src/mail/letters.ts` (`testLetter`)
- Test: `server/test/admin.test.ts`

**Interfaces:**
- Consumes: `billingOf`, `setComp`, `setPaused`, `recount`, `BillingDeps`, `makeBilling` (8a); `productionProblems`, `signUpClosedBecause`, `loadLegal` (Task 2); `SmtpMailer.check`, `Mailer` (8a); `backupAccount` (Task 12); `isPlanId`, `PLANS`; `schemaName`, `quoteIdent`.
- Produces:

```ts
// server/src/ops/admin.ts
export interface AdminDeps { pool: Pool; config: Config; billing: BillingDeps; mailer: Mailer & { check?(): Promise<void> }; env: NodeJS.ProcessEnv; now?: () => Date }
/** Runs one command of the operator's; answers what to print and the exit code. It never throws for something the operator typed. */
export async function admin(deps: AdminDeps, argv: string[]): Promise<{ code: number; out: string }>;
export const ADMIN_HELP: string;
```

- `server/src/admin.ts` is the process: `loadConfig(process.env)`, a pool, `makeBilling` (never started), the mailer `main.ts` would make, `admin(deps, process.argv.slice(2))`, the output printed, the pool ended, the code exited with. It starts no server, opens no port and registers no route: it is reached only by someone who can run a command on the host with the server's environment.
- **The commands.** An account is named by its id or by its owner's email address; one that names none answers `No account matches <what was typed>.` with code 1.

  | Command | What it does |
  | --- | --- |
  | `list [--state <state>]` | One line an account, by name: id, name, owner's address, plan, state, `3,412 of 5,000` records, and the day anyone of it was last seen (`max(last_seen_at)`, `never` when none). A last line counts them by state. |
  | `show <account>` | Everything `list` says, and: the dates of its billing row in words (`trial ends 2027-01-06`, `paid through …`, `failing since …`), whether the payment provider knows it, its apps and people as counts, its files' bytes, mail waiting and given up, and the last five things the payment provider told about it. |
  | `comp <account> <plan> [--cap <n>]` | `setComp`: the plan with nothing to pay, and a cap of its own when given. `uncomp <account>` takes it away. |
  | `pause <account>`, `restore <account>` | `setPaused(true)` and `setPaused(false)`. |
  | `recount <account>` or `recount --all` | `recount`, printing what was kept, what was counted and the difference. |
  | `mail` | The mail given up in the last 30 days: when, what kind, to whom, and the provider's last answer. |
  | `mail-test <address>` | `mailer.check()` when the mailer has one, then one `testLetter` sent straight through the mailer (not the queue), and `Sent. Look for "Shortline mail test" at <address>.` or the provider's refusal. |
  | `check` | Whether this configuration may serve real people: each of `productionProblems`, each of `signUpClosedBecause`, that the database answers, that the files directory can be written, that the mail server takes a sign-in (`mailer.check()`), and that every plan has a price configured. It sends nothing to the payment provider. `Ready.` and code 0 when nothing is against it. |
  | `delete-account <account> --yes "<the account's name>"` | For a request to be forgotten: refuses unless the name typed is the account's; then drops its schema, deletes its `core.accounts` row (the rest follows by foreign keys) and removes its files directory, and says to stop its plan at the payment provider by hand. `docs/deploy.md` says to take a backup first. |
  | anything else, or nothing | `ADMIN_HELP`, with code 0 for `help` and 1 otherwise. |

- Every number of records is the kept count, grouped by thousands; a date is a day in the account's time zone. A plan that is not a plan, a cap that is not a whole number from 0, and a state that is not a state are answered with one line saying what may be typed, and code 1.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/admin.test.ts
import { admin, ADMIN_HELP } from '../src/ops/admin.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const run = (h: Harness, ...argv: string[]) => admin({ pool: h.pool, config: h.config, billing: h.billing.deps, mailer: h.mailer, env: {} }, argv);

test('the operator lists accounts with their plan, records and state, shows one, and gives one a plan by hand', async () => {
  const h = await makeHarness();
  const [a, b] = [await h.signUpVerified('dana@example.com', 'Calaway Farms'), await h.signUpVerified('ben@example.com', 'North Forty')];
  await h.pool.query('update core.billing set record_count = 3412 where account_id = $1', [a.accountId]);
  const list = await run(h, 'list');
  expect(list.code).toBe(0);
  const lines = list.out.split('\n');
  expect(lines.find((l) => l.includes('Calaway Farms'))).toMatch(new RegExp(`^${a.accountId}\\s+Calaway Farms\\s+dana@example\\.com\\s+starter\\s+trial\\s+3,412 of 5,000\\s+\\d{4}-\\d{2}-\\d{2}$`));
  expect(lines.at(-1)).toBe('2 accounts: 2 trial');
  // By hand: a plan with nothing to pay and a cap of its own, by the owner's address.
  expect(await run(h, 'comp', 'dana@example.com', 'farm', '--cap', '40000')).toEqual({ code: 0, out: 'Calaway Farms now has the Farm plan with nothing to pay, and room for 40,000 records.' });
  expect((await run(h, 'list', '--state', 'comp')).out).toMatch(/Calaway Farms\s+dana@example\.com\s+farm\s+comp\s+3,412 of 40,000/);
  const show = await run(h, 'show', a.accountId);
  for (const part of ['Calaway Farms', 'Plan: Farm (comp)', 'Records: 3,412 of 40,000', 'Apps: 0', 'People: 1', 'Mail given up: 0']) expect(show.out).toContain(part);
  // Paused and restored, and the other account never touched.
  expect((await run(h, 'pause', 'ben@example.com')).out).toBe('North Forty is paused.');
  expect((await h.pool.query('select state, paused_why from core.billing where account_id = $1', [b.accountId])).rows).toEqual([{ state: 'paused', paused_why: 'operator' }]);
  expect((await run(h, 'restore', 'ben@example.com')).out).toBe('North Forty is restored: trial.');
  expect((await run(h, 'uncomp', 'dana@example.com')).code).toBe(0);
  expect((await run(h, 'recount', a.accountId)).out).toBe('Calaway Farms: kept 3,412, counted 0, corrected by -3,412.');
});

test('what the operator types wrongly is answered in a line, and changes nothing', async () => {
  const h = await makeHarness();
  await h.signUpVerified('dana@example.com', 'Calaway Farms');
  expect(await run(h, 'show', 'nobody@example.com')).toEqual({ code: 1, out: 'No account matches nobody@example.com.' });
  expect(await run(h, 'comp', 'dana@example.com', 'gold')).toEqual({ code: 1, out: 'A plan is one of: starter, farm, operation.' });
  expect((await run(h, 'comp', 'dana@example.com', 'farm', '--cap', '-5')).code).toBe(1);
  expect((await run(h, 'list', '--state', 'happy')).out).toBe('A state is one of: trial, active, past_due, paused, comp.');
  expect(await run(h, 'dance')).toEqual({ code: 1, out: ADMIN_HELP });
  expect((await run(h, 'help')).code).toBe(0);
  expect((await run(h, 'delete-account', 'dana@example.com', '--yes', 'Some Other Farm')).out).toBe('Type the account\'s name exactly to delete it: --yes "Calaway Farms". Nothing was deleted.');
  expect((await h.pool.query('select state from core.billing')).rows).toEqual([{ state: 'trial' }]);
});

test('mail: what was given up is listed, a test is sent straight through the mailer, and check says what stands against serving real people', async () => {
  const h = await makeHarness();
  await h.pool.query("insert into core.mail (kind, to_address, subject, body, status, attempts, last_error) values ('reset', 'gone@example.com', 'Choose a new Shortline password', '', 'failed', 6, '550 5.1.1 no such user')");
  expect((await run(h, 'mail')).out).toMatch(/reset\s+gone@example\.com\s+550 5\.1\.1 no such user/);
  expect(await run(h, 'mail-test', 'me@example.com')).toEqual({ code: 0, out: 'Sent. Look for "Shortline mail test" at me@example.com.' });
  expect(h.mailer.sent.at(-1)).toMatchObject({ to: 'me@example.com', subject: 'Shortline mail test' });
  h.mailer.refusing.add('me@example.com');
  expect((await run(h, 'mail-test', 'me@example.com')).code).toBe(1);
  // The harness is a development configuration: check says so by what it finds, and the legal text is still to come.
  const check = await run(h, 'check');
  expect(check.out).toContain('The database answers.');
  expect(check.out).toContain('The files directory can be written.');
  expect(check.out).not.toContain('Ready.');
});

test('an account deleted on request is gone from the database and the disk, and nothing of another account is', async () => {
  const h = await makeHarness();
  const [a, b] = [await h.signUpVerified('dana@example.com', 'Calaway Farms'), await h.signUpVerified('ben@example.com', 'North Forty')];
  const res = await run(h, 'delete-account', a.accountId, '--yes', 'Calaway Farms');
  expect(res).toEqual({ code: 0, out: 'Calaway Farms is deleted: its records, its people and its files. If it was paying, stop its plan at the payment provider.' });
  expect((await h.pool.query('select id from core.accounts')).rows).toEqual([{ id: b.accountId }]);
  expect((await h.pool.query("select count(*)::int as n from pg_namespace where nspname like 'acct_%'")).rows).toEqual([{ n: 1 }]);
});
```

(`Harness.config`, the configuration the harness's app was built with, is added to the harness in this task.)

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- admin.test`
Expected: FAIL, cannot find module `../src/ops/admin.js`.

- [ ] **Step 3: Write `ops/admin.ts`, `admin.ts`, `testLetter`, the two npm scripts; `Harness.config`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. Then by hand: `npm run admin -- list` and `npm run admin -- check` against the development database.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an operator's command lists accounts, gives a plan by hand, pauses and restores, tests the mail and says whether the server is ready"
```

---

### Task 14 (S): Running it: the deployment guide, the service and its timer, a Dockerfile, CI

**Files:**
- Create: `docs/deploy.md`, `deploy/shortline.service`, `deploy/shortline-backup.service`, `deploy/shortline-backup.timer`, `deploy/Caddyfile`, `Dockerfile`, `compose.prod.yml`, `.github/workflows/ci.yml`, `server/test/deploy-docs.test.ts`
- Modify: `.env.example` (every variable of `ENV_VARS`, the real server's ones commented out with one line each)
- Test: `server/test/deploy-docs.test.ts`

**Interfaces:**
- Consumes: `ENV_VARS` (Task 2); the commands of Tasks 12 and 13; `web`'s build (`npm run build -w web`, which writes `web/dist/` with the site's pages and `app.html`); what the notes ask of a proxy (`docs/notes/stage-1-carryover.md`, "Stage 8 (account settings)" and "Before real users").
- Produces: the one supported way to run Shortline, written down, and two others provided and said plainly to be unproven.
- **`docs/deploy.md`**, in this order:
  1. **What it needs**: one machine with Node 24, PostgreSQL 16 with its client tools (`pg_dump`, `pg_restore`), a reverse proxy that terminates TLS, a domain name, and a directory for files on a disk that is backed up.
  2. **The variables**: one table, a line for each of `ENV_VARS`: name, what it is for, whether it is a secret, an example. Secrets go in `/etc/shortline/env`, readable by the service's user only.
  3. **First start**: a database and its user made (`createuser`, `createdb -E UTF8`); `npm ci`; `npm run build -w web`; the service file put in place; `npm run admin -- check` until it says `Ready.`; the service started. The server runs its own migrations when it starts.
  4. **The proxy**: it serves `web/dist` (a file when there is one, a folder's `index.html`, and `app.html` for anything else) and passes `/api/` to the server on its port. It must pass request bodies of 25 MB for uploads and 20 MB for imports, must not hold a request body back until it is whole, must let a request last 30 minutes, must pass the header `X-File-Size` and not hold an export's answer back, must end a download that has stalled (a send time limit), and must set `X-Forwarded-For` (the server runs with `TRUST_PROXY=1`). The route `/api/billing/events` is the payment provider's and is passed like any other.
  5. **Where logs go**: the server writes one JSON line a request and a line for every mail given up, record count corrected and provider request refused, to its standard output, which the service keeps in the journal (`journalctl -u shortline`); what to look for after a bad day.
  6. **Backups**: the timer runs `scripts/backup.sh --all --out /var/backups/shortline` every night at 03:15 and keeps 14 days of each account; a copy of that directory must leave the machine (the host's own snapshot or an `rsync` the owner sets up); how to restore one account into a scratch database and look at it (`scripts/restore.sh`), and how to put a deleted account back; that a backup holds no sign-in and no link.
  7. **Updating**: `git pull`, `npm ci`, `npm run build -w web`, restart the service; migrations run under a lock at start; how to go back (the previous commit runs against the newer database only when the update added no migration, so a backup comes first).
  8. **Looking after accounts**: the operator's commands with an example of each; deleting an account on request (a backup, then `delete-account`, then the provider's dashboard).
  9. **What is provided and not proven**: the `Dockerfile` and `compose.prod.yml` were written and not built; the CI workflow was written and not run by a CI service; the `Caddyfile` was written to Caddy's documentation and not run. Each says so in its first comment line too.
- **`deploy/shortline.service`**: a systemd unit that runs `npm run start -w server` in the repository as a user of its own, with `EnvironmentFile=/etc/shortline/env`, `Restart=on-failure`, `TimeoutStopSec=30` (the server's own hard stop is 25 seconds) and the files directory as its only writable path. **The backup units**: a oneshot service running `scripts/backup.sh --all --out /var/backups/shortline` with the same environment file, and a timer `OnCalendar=*-*-* 03:15:00`, `Persistent=true`.
- **`deploy/Caddyfile`**: the site's address, `root * /srv/shortline/web/dist`, the API passed to `localhost:3000` with its buffering off and its time limits as point 4 asks, `try_files {path} {path}/index.html /app.html`, and compression for text. Written against Caddy's documentation when this task is built; every directive it uses is named in a comment with the page it is from.
- **`Dockerfile`** and **`compose.prod.yml`**: a Node 24 image with the PostgreSQL 16 client tools, `npm ci`, the web built, the server started; the compose file with a `postgres:16` service, the server, and two volumes (the database, the files).
- **`.github/workflows/ci.yml`**: on every push and pull request: Node 24, a `postgres:16` service with the development credentials, the PostgreSQL 16 client tools installed, `npm ci`, `npm run typecheck -ws --if-present`, `npm test`, Playwright's Chromium and WebKit installed, `npm run e2e`, and the Playwright report kept when a browser test fails.
- The test keeps the guide and the example file honest against the code: a variable added to `ENV_VARS` and not written into both fails it.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/deploy-docs.test.ts
import { readFileSync } from 'node:fs';
import { ENV_VARS } from '../src/config.js';
import { ADMIN_HELP } from '../src/ops/admin.js';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the deployment guide and the example file name every variable the server reads, and no other', () => {
  const guide = read('docs/deploy.md');
  const example = read('.env.example');
  for (const v of ENV_VARS) {
    expect(guide, v.name).toMatch(new RegExp(`\\| \`${v.name}\` \\|`));
    expect(example, v.name).toMatch(new RegExp(`^#? ?${v.name}=`, 'm'));
  }
  const inGuide = [...guide.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].map((m) => m[1]);
  expect(inGuide.filter((n) => !ENV_VARS.some((v) => v.name === n))).toEqual([]);
  // No real secret is written into either.
  expect(`${guide}\n${example}`).not.toMatch(/sk_live_|whsec_[A-Za-z0-9]{16,}/);
});

test('the guide gives every operator command as it is typed, the backup and restore commands, and says what was not proven', () => {
  const guide = read('docs/deploy.md');
  for (const command of ['list', 'show', 'comp', 'pause', 'restore', 'recount', 'mail-test', 'check', 'delete-account']) {
    expect([command, guide.includes(`npm run admin -- ${command}`), ADMIN_HELP.includes(command)]).toEqual([command, true, true]);
  }
  expect(guide).toContain('scripts/backup.sh --all --out');
  expect(guide).toContain('scripts/restore.sh --from');
  for (const file of ['Dockerfile', 'compose.prod.yml', '.github/workflows/ci.yml', 'deploy/Caddyfile']) {
    expect(guide).toContain(file);
    expect(read(file).split('\n').slice(0, 3).join(' ')).toMatch(/not (been )?(built|run)/);
  }
  expect(read('deploy/shortline-backup.timer')).toContain('OnCalendar=*-*-* 03:15:00');
  expect(read('deploy/shortline.service')).toContain('EnvironmentFile=/etc/shortline/env');
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm test -w server -- deploy-docs.test`
Expected: FAIL: `docs/deploy.md` does not exist.

- [ ] **Step 3: Write the guide, the units, the Caddyfile, the Dockerfile, the compose file, the workflow and the example file**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "docs: one supported way to run Shortline, with its service, nightly backup timer and variables; a Dockerfile, a compose file and a CI workflow provided and said to be unproven"
```

---

### Task 15 (W): Checkpoint C: the launch checklist, README and notes, the whole suite

**Files:**
- Create: `docs/launch-checklist.md`
- Modify: `README.md`, `docs/notes/stage-1-carryover.md`, `e2e/smoke.spec.ts` (one test)
- Test: `e2e/smoke.spec.ts`; the whole suite

**Interfaces:**
- Consumes: everything of 8a and 8b, merged; `docs/deploy.md` and the operator's `check` (Tasks 13, 14); `STRIPE_EVENT_TYPES` (8a); the notes' lists of what is still to check on real devices.
- Produces: the stage's last deliverable. `docs/launch-checklist.md` is written for the owner of the business, not for an engineer: each line is one thing only he can supply or decide, where it goes, and what he runs or opens to see that it worked. Nothing in it is needed for any test to pass.

- [ ] **Step 1: The last browser test**

```ts
// e2e/smoke.spec.ts (added)
test('a server that says sign-up is closed shows it on the sign-up page, and the site says the legal text is to come', async ({ page }, info) => {
  await page.route('**/api/site', (route) => route.fulfill({ json: { signUpOpen: false } }));
  await page.goto('/signup');
  await expect(page.getByRole('status')).toContainText('Sign-up is not open yet.');
  await expect(page.getByRole('button', { name: 'Sign up' })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await page.goto('/terms');
  await expect(page.getByText('The terms are still being written. They will be here before anyone can sign up.')).toBeVisible();
});
```

- [ ] **Step 2: Write `docs/launch-checklist.md`**

Its first lines say what it is: everything between the code as it stands and real customers, each item with **what is needed**, **where it goes** and **what proves it**; and that `npm run admin -- check` on the server must end `Ready.` before the address is given to anyone. Then these sections, in this order, each a table of those three columns:

| Section | What it holds |
| --- | --- |
| **1. The payment provider (Stripe)** | An account, verified to take payments. Three products with one monthly price each, named as the plans are; their price ids into `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_FARM` and `STRIPE_PRICE_OPERATION`. The secret key into `STRIPE_SECRET_KEY`. An event destination for `https://<the domain>/api/billing/events`, with snapshot payloads and exactly the event types of `STRIPE_EVENT_TYPES`; its signing secret into `STRIPE_WEBHOOK_SECRET`. The customer portal configured and saved in the Dashboard, with the three prices as those a customer may move between and stopping a plan at the end of its period. `PAYMENTS=stripe`. **Proof, with test keys on his own machine before any live key is set**: `npm run dev` with `PAYMENTS=stripe` and the sandbox's key and prices; `stripe listen --forward-to localhost:3000/api/billing/events` (its printed secret into `STRIPE_WEBHOOK_SECRET`); sign up, press `Add payment details`, pay with the test card `4242 4242 4242 4242`, and see `Your Starter plan is paid.` on the account page; move the plan up in the portal and see the cap change; `npm run admin -- show <his address>` shows the provider's ids and the last events applied. Then the same once with live keys and a real card, and the plan stopped again. What Stripe's own settings decide and Shortline does not: how often a failed payment is retried, receipts, taxes. |
| **2. The plans: names, prices and caps** | The figures in `shared/src/plans.ts` are stand-ins: `Starter` 5,000 records at $29, `Farm` 25,000 at $59, `Operation` 100,000 at $119, a 30-day trial, 14 days of grace. Each is his to set, in that one file; the prices there must be the prices of the provider's three products. **Proof**: `npm test -w shared` (the test `the plans are three …` is changed with them), then the pricing page, the sign-up page and the account page all show the new figures. |
| **3. The mail provider** | An account with any provider that speaks SMTP; a sending domain with the provider's SPF and DKIM records set at the domain's DNS; `SMTP_URL` and `MAIL_FROM`. **Proof**: `npm run admin -- mail-test <his own address>` says `Sent.`, the mail arrives, is not in spam, and its headers say SPF and DKIM passed; a sign-up with a second address of his receives its verification email. |
| **4. The host** | A machine, a domain name pointed at it, TLS at the proxy, PostgreSQL 16, the files directory on a disk that is backed up, the nightly backup timer and a copy of the backups off the machine: all as `docs/deploy.md` sets out. `PUBLIC_URL`, `DATABASE_URL`, `FILES_DIR`, `TRUST_PROXY=1`. **Proof**: `npm run admin -- check` ends `Ready.`; `https://<the domain>/api/health` answers `{"ok":true}`; the morning after, `/var/backups/shortline` holds a folder for each account, and one of them restores into a scratch database with `scripts/restore.sh`. |
| **5. The legal text** | The terms and the privacy notice, written or approved by someone qualified, as plain text into `shared/legal/terms.txt` and `shared/legal/privacy.txt` (a line starting `# ` is a heading), each without its first line `TO COME`; the web built again. Until both are there a real server takes no sign-up. **Proof**: `/terms` and `/privacy` show the text; `npm run admin -- check` no longer says sign-up is closed. |
| **6. The name and the domain** | The spec's open item: only a web search for same-name software has been done. A trademark search for "Shortline" in software (and a decision on registering it), and the domain bought. The home page names Quickbase to compare a listed price; whoever reviews the legal text is asked whether that comparison and its wording stand. **Proof**: his own record of the search and the registrar's receipt; nothing in the code depends on it but the domain in `PUBLIC_URL`. |
| **7. The other product's listed price** | `SEAT_PRICE` in `shared/src/site.ts` was read on 2026-12-07. Read the source page again in the week of launch; correct the figure and its day there if it changed. **Proof**: the home page's sum and its "as listed … on" date. |
| **8. A support address** | An address that someone reads, into `SUPPORT_EMAIL` in `shared/src/site.ts`; the web built again. Until then a real server takes no sign-up. **Proof**: the foot of every public page; a mail sent to it arrives. |
| **9. Checks on real devices**, carried from earlier stages | On a real iPhone and a real Android phone: the keyboard through `Save and add another`; `Take photo` and a HEIC photo; the sticky Save bar under the keyboard; a negative number from the iPhone's decimal keypad. In real Chrome, Safari and Firefox: a PDF opening in its tab. In Excel, Numbers and Google Sheets: an exported `.xlsx` and CSV. A real printer and AirPrint. VoiceOver and TalkBack on the report page, a chart, the role editor, the account page and the line under the header. And, new with this stage: the public pages and the sign-up on a phone on a slow connection; the payment provider's own page opened from a phone and the way back. Each line names the note in `docs/notes/stage-1-carryover.md` it comes from. **Proof**: his own tick beside each, with the device. |
| **10. Known before launch, and decided** | Not built, each with what it means on day one: uploads are not scanned for viruses (a file is served only to people who may see its record, and nothing that runs in a browser can be attached); one server process (the limits counted in memory are per process); a form save whose answer is lost can be made twice; an account is deleted on request by the operator's command, not from the web; there is no status page. He reads the list and accepts each or asks for it before launch. |

- [ ] **Step 3: README and notes**

- `README.md`: under "What it does", the public pages, sign-up with a trial and no card, password reset, invitations sent again and taken back; a section "Run it for real" of five lines that points to `docs/deploy.md` and `docs/launch-checklist.md`; under "Run it", that `http://localhost:5173/` is now the public home page and the app starts at `/apps`; under "Test", that the backup test needs `pg_dump` (on the path, or Docker); under "Where things are", `web/src/site/`, `shared/legal/`, `shared/src/site.ts`, `server/src/ops/`, `scripts/`, `deploy/`.
- `docs/notes/stage-1-carryover.md`, "Before real users": removed, as built: resend verification email; resend and revoke invitations; password reset and change; purge old `login_failures` rows; throttle sign-up and invitations; an advisory lock around migrations; CI running the tests and type checks; the session that is never renewed; `api()` has no request timeout; the per-account limit on concurrent record reads and the health check's connection (the paragraph that asked for them is rewritten to say what was built: four reads an account, counted per process). Kept, each as it is, with one line added where it bears on launch: tenant table base-shape migrations (not needed until a change to every record table is); an upload still running 25 seconds after a stop; the form save made twice (in the checklist, section 10); virus scanning (section 10); every real-device check (section 9); the measurements. Added: a throttle's limit can be passed by two requests at the same instant; the read gate, the health check's connection and the throttles' network address have been run on one process behind no proxy; the backup's rows and its dump are not of one instant; the backup and the restore have been run against the development database and the tests' own only; the public pages' pictures are made by hand with `SITE_SHOTS=1` when a template's look changes.
- The section "Stage 8 (account settings)" is renamed "After launch (account settings)" and gains: a way to change one's name and the account's name; the time zone and week-start screens stay as they were listed.

- [ ] **Step 4: Run everything, from a clean clone**

Run, in a fresh clone with only Node and Docker: `npm install && npm run db && npm test && npm run typecheck -ws --if-present && npm run e2e && npm run build -w web`
Expected: PASS in `desktop`, `phone` and `phone-webkit`, with the counts per project reported; `web/dist/` holds `index.html`, `pricing/index.html`, `terms/index.html`, `privacy/index.html`, `robots.txt`, `app.html` and `site/` with three pictures. Then `npm run admin -- check` against the development database, whose output is put into the commit's report as it is: in development it lists what a real server would still need, which is the checklist's sections 1, 3, 4, 5 and 8.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "docs: the launch checklist: what only the owner can supply, where each goes and what proves it; README and notes for the site, account keeping, backups and running it"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed, with no Stripe account, no mail provider, no host and no real prices.
- With no script running, on a desktop and a 360 px phone, in Chromium and WebKit: the home page says what Shortline is and who it is for, shows the three templates as the app draws them, and sets `12 × $35 = $420 a month` beside `$29 a month for everyone`, with the other product's listed price, its source and the day it was read; the pricing page lists the plans from their one definition; the terms and the privacy notice say plainly that their text is to come. Each page is one document under 30 KB with no script, and nothing on any of them is made up.
- A stranger goes from the home page to a saved load in the Load sheets template: signs up with no card asked for, verifies from the email, signs in, picks the template, enters a load; her account is a trial of 30 days.
- A forgotten password is chosen again from an emailed link that works once, for an hour, and only if it is the newest; every device of the person is signed out and they are told by email; no route says whether an address has an account. A password is changed from the account page. A verification email and an invitation are sent again with a new link; an invitation is taken back.
- Sign-ups from one connection, verification emails and reset links to one address, and invitations of one account and to one address are each limited, with the limit and when to try again in the refusal's words. Old sign-in failures, counts, ended sessions and spent links are purged hourly. A session in use is renewed and never ends under a person's hands.
- A real server refuses to start with the stand-in payment provider, mail that only goes to the log, an address that is not `https`, the development database password, a test key or no `TRUST_PROXY`, naming every one at once; and with all of that right it serves everyone and takes no sign-up while the terms, the privacy notice or the support address is still to come.
- Two servers starting at once apply each migration once. The health check answers while every connection of the pool is taken. One account runs four record reads at once, and a fifth that waits five seconds is refused in words while other accounts read.
- A backup of one account is a folder of its rows, its records and its files, with no sign-in and no link in it; it is restored into a database that does not hold that account, the same as it was, or not at all, and another account is in neither place it should not be. A nightly timer backs every account up.
- From a command on the host the operator lists accounts with their plan, records, state, owner and last sign-in, shows one, gives one a plan by hand, pauses and restores one, recounts, lists mail that was given up, sends a test mail, and is told whether the server is ready for real people. No route reaches any of it.
- `docs/deploy.md` describes one way to run Shortline that was written to be followed, with every variable the server reads in one table kept in step with the code by a test; the Dockerfile, the compose file, the proxy file and the CI workflow are provided and say they are unproven.
- `docs/launch-checklist.md` names, for the Stripe account, the plans' figures, the mail provider, the host, the legal text, the name and the domain, the other product's price, a support address and the checks on real devices: what is needed, where it goes and what proves it. Nothing else stands between the code and a first customer.

## Decisions made while planning

**Where the code changed what was set out**

- **The public pages are functions that return HTML, served and emitted by a Vite plugin of our own, not extra HTML entry files.** The stage expected static entry pages in the Vite build. An entry file is fixed text: the pricing page must come from `PLANS`, the comparison from `SEAT_PRICE` and the legal pages from two files, and the app's one stylesheet is 45 KB of things those pages do not need. Reason: one definition for every figure, pages a test can read as text, and no framework. Cost if wrong: the plugin (about a hundred lines) is ours to keep working across Vite's versions; Task 6 builds once by hand to see that it does what its account says.
- **The app's list of apps moves from `/` to `/apps`.** The home page a stranger finds must be at the domain's root and must not need the app's script; the app drew `/` itself. Reason: one origin for the site, the app and the API, so cookies, the file routes' same-origin rule and the browser tests stay as they are. Cost if wrong: about a dozen links and three browser-test lines change, and a bookmark of `/` now opens the public page, whose `Sign in` leads on.
- **Sign-up is closed by the server's answer, not by the server refusing to serve a page.** The stage asked that a start-up check refuse to serve the sign-up page while a legal text is a placeholder. The server serves no pages (a proxy does), so it answers `signUpOpen: false`, the page says so in place of its form, and the sign-up route refuses. Cost if wrong: none found; the page and the route both close.
- **The support address closes sign-up as the legal text does.** It is not one of the four things handed over, but the public pages and the checklist need it and an example address must not go live. Cost if wrong: one more line in the checklist before sign-up opens.
- **A backup's `core` tables are found from the catalog, not listed.** Stages 5, 6 and 7 each add tables to `core`, and a list written today would miss the next one silently. Reason: every table that hangs off `core.accounts` by foreign keys is the account's; a test fails for a table that is neither that, nor left out by name, nor known to be no account's. Cost if wrong: a table that holds an account's data without a foreign key path to it (none today but the file removal queue, which is left out on purpose) is not backed up, and the test is what catches the next one.
- **The health check's own connection is one `pg.Client`, not a second pool.** Cost if wrong: none found.

**Choices that were open**

- **Throttles are counted in a table, by what is done and for whom, with a count-then-insert that two requests at the same instant can both pass.** Reason: it survives a restart and works across processes with no new part; the limits are brakes. Cost if wrong: a burst of exactly simultaneous requests gets one or two past a limit.
- **The limits**: ten sign-ups an hour from one network address; three verification emails and three reset links an hour to one address; twenty invitation emails an hour from one account and three a day to one address; sign-in stays at ten failures in fifteen minutes for an address. Reason: generous for a farm office, tight for someone using Shortline to send mail to strangers. Cost if wrong: an office behind one address signing up eleven accounts in an hour waits; the constants are in one file.
- **A visitor's address is read from the proxy only with `TRUST_PROXY=1`, and a real server will not start without it.** Cost if wrong: a deployment with no proxy must still set it; the guide's one supported way has a proxy.
- **A reset proves the address, so it also verifies it; and it starts no session.** The person signs in with the new password. Cost if wrong: one more step after a reset.
- **Asking for a reset or a verification answers the same for every address, and its throttle counts every address.** Cost if wrong: a person who mistypes their address is told a link is on its way; the page's words say "if that address has an account".
- **Taking an invitation back deletes the person**, and with them any place they were given in an app before joining. Cost if wrong: an invitation taken back by mistake is made again by hand, places included.
- **A session is renewed at most once a day, by the request that finds it older than a day.** Cost if wrong: one extra statement a day for each session; a session's end moves, so a stolen cookie that keeps being used keeps working until the password is changed or reset, which ends it.
- **Four reads at once for an account, twenty waiting, five seconds' wait; counted in the process's memory.** Reason: the pool has ten connections, and a home page of eight tiles must not be refused. Cost if wrong: an account with a slow report and an impatient person sees `Try again in a moment`; with more than one process the limit multiplies, which the notes say.
- **Backup and restore use `pg_dump` and `pg_restore` for the account's schema and JSON lines for its `core` rows.** Reason: the schema's tables are made by a year of design changes that no script of ours could replay, and PostgreSQL's own tools copy them exactly; the `core` rows must be picked by account, which the tools cannot do. Cost if wrong: the host needs the client tools of its server's version (the guide says so, and the command says so when they are missing or too old); a backup is not of one instant.
- **A restore never overwrites.** Into a database that holds the account it is refused; to go back in time for a live account the operator restores into a scratch database and copies what is wanted, or deletes the account first. Cost if wrong: "put this account back as it was last night" is two commands and a decision, not one.
- **The operator's command includes deleting an account.** Deletion on request was to be a documented procedure only; a procedure of hand-typed `drop schema` is the riskier thing to document. It asks for the account's name typed exactly. Cost if wrong: a destructive command exists; it is reachable only from the host.
- **Caddy is the proxy the guide shows, with systemd for the service and the timer.** Reason: TLS certificates without a second tool, and one small file. It is written to its documentation and not run. Cost if wrong: the guide's proxy file needs correcting on the first real host; the requirements it must meet are written out in words beside it.
- **The pictures of the templates are made by a browser test run by hand and committed.** Reason: they are then the app as it draws itself, and the suite does not rewrite files of the repository. Cost if wrong: a template whose look changes keeps its old picture until someone runs it.
- **The home page names the product it compares with.** Reason: the spec's whole case is the per-seat price of that product, and a listed price with its source and date is checkable where "a leading product" is not. Cost if wrong: a complaint about the comparison; the checklist asks whoever reviews the legal text, and the name is in one constant.
- **`api()` gives up after thirty seconds, five minutes for an import's check and run.** Cost if wrong: a slow report on a weak signal is told the connection was lost at thirty seconds though the server would have answered at forty; reads are cut off by the server at fifteen.

## What was run while planning

- Nothing of the repository: no test suite, no server, no type check, no build, and neither `pg_dump` nor `vite build`. Every expected failure and every changed expectation of an existing test is worked out from reading the code and the tests as they stand, and the plans of stages 5, 6, 7 and 8a for what they add.
- Read on 2026-12-07: the other product's pricing page, for `SEAT_PRICE` (`Team`, "Starts at $35", "Per user, per month, priced annually", "Cost shown does not include platform minimum").
- Not run and not proven anywhere: the Vite plugin against a real build and development server (Task 6 does both by hand); the backup and restore commands (Task 12's test is their first run); the systemd units, the proxy file, the Dockerfile, the compose file and the CI workflow (the guide says so of each); the public pages with a screen reader; a real mail provider's SPF and DKIM; anything on a real phone.
