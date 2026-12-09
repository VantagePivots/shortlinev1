# Shortline Stage 8 (Billing and launch) Implementation Plans

Stage 8 is built as two plans, one after the other, because it does not fit one plan at the depth the earlier stages were planned at (thirty-one tasks against a limit of eighteen):

- **Stage 8a: plans, the record cap, account states, payments and mail.** What an account pays for and what happens at its edges: the three plans as data, an exact count of records, the cap, the trial, a failed payment and a paused account, the payment provider behind an interface with a stand-in and a Stripe adapter, the account page, and every email Shortline sends through one queue and an SMTP mailer.
- **Stage 8b: the site, the items left "before real users", backups, running it, and the launch checklist.** What a stranger meets and what the owner of Shortline needs to run it: the public pages, password reset and the other account-keeping left over from stage 1, the production start-up checks, backup and restore of one account, the operator's command, the deployment guide, and the checklist of what only the owner of the business can supply.

8a is built first and 8b starts from its end. Each plan has its own task table, constraints, contract, messages, decisions and "Done When". Neither needs a Stripe account, a mail provider, a host or the real prices to pass its tests: each is built up to the place where one of those goes in, and `docs/launch-checklist.md` (8b, Task 15) says for each what is supplied, where it goes and what proves it.

---

# Shortline Stage 8a (Plans, the record cap, account states, payments and mail) Implementation Plan

**Goal:** An account has a plan, and Shortline holds it to that plan fairly. The office manager of Calaway Farms signs up and has 30 days on the **Starter** plan with no card asked for. Her account page says `Starter`, `3,412 of 5,000 records`, `23 days left in your trial` and `Add payment details`. She presses it, gives a card on the payment provider's own page, comes back, and the page says `Waiting for the payment provider to confirm...` until the provider has confirmed, then `Your Starter plan is paid. The next payment, $29, is on 2027-01-06.` Later she moves up to **Farm** from the same page. As the account nears its cap the owner and the App admins see a line on every page (`You have used 4,600 of your 5,000 records.` with `See plans`), and the owner gets one email at 80%, one at 95% and one when the last record is used. At the cap a new record is refused everywhere a record can be added (the grid, a form on a phone, an import, an automation) in words that say why and what to do; an import says how many of its lines would fit; reading, changing, deleting, exporting and printing go on as before, and deleting records or moving up a plan lets records be added again at once. When a card fails the owner is emailed, the account page says so with `Update payment details`, and for 14 days nothing else changes. After that the account is paused: everyone can still sign in, read, export and print everything; nothing can be added or changed, every page says so before anyone types, and paying restores it at once. Nothing is ever deleted for not paying.

**Architecture:** The plans are data in one file, `shared/src/plans.ts`, read by the server, the account page and (in 8b) the site. Each account has one row of `core.billing`: its plan, its state (`trial`, `active`, `past_due`, `paused`, `comp`), the dates that state runs on, the payment provider's ids for it, and `record_count`. The count is kept by the record store itself: every statement of `RecordStore` that adds records ends its transaction with `reserve` (the account's billing row is taken `for no key update`, the count is compared with the cap, and it is raised or the write is refused), and every statement that deletes records calls `release`; a table or an app that is dropped gives its records back in the dropping transaction. So the count is exact when an add is refused, two adds at the last free record cannot both be let through, and a nightly recount, taken under one snapshot and applied as a difference, corrects and reports any drift. A paused account is refused by one function, `requireOpen`, at the two places every write already passes (`RecordStore.decide` and `requireDesign`), from a fact the request's context was given when it was resolved; the same fact narrows the rights every table is sent with, so the pages built in stage 5 already draw no control a paused account cannot use. Payments go through a `PaymentProvider` interface with two implementations: a stand-in that keeps its subscriptions in the database and serves pages of its own in place of the provider's hosted pages, used in development and in every test, and a Stripe adapter over `fetch` and `node:crypto` (Checkout to start a subscription, the Billing Portal for everything after). Shortline never sees a card. Whatever the provider says happened (an event delivered to `POST /api/billing/events`, or a person coming back from the provider's page) is stored by its id and then applied by reading the subscription again from the provider, so a delivery that is repeated, late or out of order changes nothing wrongly. One writer, `applySubscription`, turns a subscription's present condition into the account's state. A clock that runs every ten minutes under an advisory lock does what only time does: trial and grace reminders, pausing at their end, and the nightly recount. Every email is a row of `core.mail` written in the transaction of its cause and sent by a worker with retries; the mailer behind it is a small SMTP client of our own, configured by one URL.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No dependency is added to any workspace: the Stripe adapter is `fetch` and `node:crypto`, the SMTP client is `node:net` and `node:tls`, and the timers are `startSweeper` (`server/src/files/sweeper.ts`).

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 8a scope against the spec:** "Plans and billing" whole ("A plan is a flat monthly price with unlimited users and a cap on total records in the account. Shortline counts records per account, warns as the cap nears, and offers the next plan up. It never deletes or locks existing data when a cap is reached; it stops new records only."), the assumption "Stripe handles card payments and subscriptions", and of `docs/notes/stage-1-carryover.md`, "Before real users", the line "A mail provider implementing `Mailer` (links currently go to the server log)". Out of scope, and written into the notes in Task 16: annual billing, coupons, taxes beyond what the provider's hosted pages do themselves, invoices drawn by Shortline, more than one owner, text messages, usage analytics, per-plan storage tiers. The public site, password reset, throttles, backups, the operator's command and the launch checklist are stage 8b.

## Tasks

Two lanes are built side by side in separate checkouts: **S** touches `shared/` and `server/` only (and `.env.example`), **W** touches `web/` and `e2e/` only (and, in a checkpoint, `README.md` and `docs/notes/`). Task 1 is the contract both start from: every type, route, answer and sentence the lanes share. Between checkpoints a W task needs nothing of an S task but Task 1: it is built and tested against mocked answers in the shapes of "Shared Types and API contract". At a checkpoint both lanes are merged and the whole browser suite runs. Within a lane the tasks are in the order they are built: S builds 1, 2, 3, 4, 5, 8, 9, 10, 11, 15; W builds 6, 7, 12, 13, 14, 16.

| # | Lane | Task | Depends on | Checkpoint |
| --- | --- | --- | --- | --- |
| 1 | S | Shared: the plans, account states, standing and their words; the API contract | | both lanes start here |
| 2 | S | The mail queue: mail written with its cause, sent by a worker, tried again, given up | 1 | |
| 3 | S | The SMTP mailer | 2 | |
| 4 | S | The account's billing row and an exact count of records | 1 | |
| 5 | S | The cap: an add refused, an import refused whole, the thresholds and their emails, a person's standing | 2, 4 | |
| 6 | W | The account line on every page, an add refused at the cap, and an import that would not fit | 1 | |
| 7 | W | Checkpoint A: nearing the cap and reaching it, on a desktop and two phones | 5, 6 | **A** |
| 8 | S | Account states: the gate of a paused account, what it is told, automations stopped | 5 | |
| 9 | S | The payment provider: the interface, the stand-in and its pages | 8 | |
| 10 | S | The billing service: checkout, the portal, coming back, events applied once; its routes | 9 | |
| 11 | S | The billing clock: the trial and the grace run out, their emails, the nightly recount | 10 | |
| 12 | W | The account page | 1, 6 | |
| 13 | W | A paused account on every page, and forms that say so before they are filled in | 6, 12 | |
| 14 | W | Checkpoint B: trial to paid, a plan moved up, a card that fails, paused and restored | 11, 12, 13 | **B** |
| 15 | S | The Stripe adapter | 10 | |
| 16 | W | Checkpoint C: the cap in an import and an automation, every email, README and notes | 14, 15 | **C** (end to end) |

Browser tests are written in Tasks 7, 14 and 16 only.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No dependency is added and the lockfile does not change.
- One path for records, and the count is part of it. Every read and write of a record table goes through `RecordStore` (`server/src/records/store.ts`). Every statement there that inserts into a record table (`create`, `createFor`, `BulkAdd.add`) calls `reserve` in the same transaction, and every statement that deletes from one (`delete`, `deleteUnchanged`) calls `release` in the same transaction; `dropTableInTransaction` (`server/src/schema/service.ts`) is the only other place records leave, and it releases what it drops. Nothing else changes `core.billing.record_count` but `recount`. Task 4's test `the count is exact after every kind of write` fails for a write path that forgets.
- One writer of an account's state. `core.billing.state` is changed only in `server/src/billing/service.ts` (`applySubscription`, `setComp`, `setPaused`) and `server/src/billing/clock.ts` (the trial's and the grace's end). No route, and nothing in `server/src/records/`, `server/src/schema/` or `server/src/auth/` writes it; `signUp` inserts the row and that is all.
- One gate. Whether an account may be changed is asked by `requireOpen` (`server/src/billing/gate.ts`), called where a write is decided and nowhere else: `RecordStore.decide`, `requireDesign` (`server/src/schema/service.ts`), the upload route's own decision (`server/src/files/routes.ts`, beside its `authorize(ctx, 'change', table.id)`), and, as `requireOpenAccount`, `POST /api/apps`, which has no app context yet. Renaming and deleting an app go through `requireDesign` from this stage on.
- SQL names come only from `server/src/tenant/names.ts`; every value is a bound parameter: a plan's id and cap, a date, a provider's id, an address. An id in a path or body that belongs to another account, a malformed id and an id that names nothing answer alike: `not_found` with the body of `notFound()`. A checkout id or subscription id that belongs to another account is `not_found` too.
- Errors are `unauthenticated` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `invalid` 422, `busy` 503, in the `ApiError` shape, in words a farm office can act on. An add refused at the cap and any write to a paused account are `forbidden`: the person can see the thing and may not do that to it now, and the words say why and who can change it. Every new statement runs under `storeError`, `plainly` (`server/src/forms/service.ts`, with `BILLING_WORDS`) or `designTransaction`; no database error and no provider error surfaces raw. A provider that cannot be reached answers `busy` with `BILLING_MESSAGES.providerDown`; its own error text goes to the log only, and never a key or a signature.
- The design lock order (`server/src/schema/service.ts`, the comment at its top) is extended, never reordered: app row, `core.tables` rows in id order, `core.forms` rows, the field row, `core.reports` rows in id order, `core.roles` rows in id order, `core.app_members` and `core.app_admins` rows, `core.app_home_reports` rows, `core.automations` rows in id order, `core.automation_runs` rows, `core.automation_effects` rows, **then the account's `core.billing` row, then `core.billing_notices` and `core.mail` rows**. The billing row is the last row any transaction takes that also takes another: a record write reaches it after its record, its automations' rows and its effect row; a table or app delete after everything it drops; `applySubscription` and the clock take it alone. Nothing is taken after it but a notice row and a mail row, which nothing else locks. The comment at the top of `server/src/schema/service.ts` says so.
- Every rule is stated once and called: a plan and its cap (`PLANS`, `planOf`, `capOf`), how near the cap is (`capLevel`), the trial's and the grace's length (`TRIAL_DAYS`, `GRACE_DAYS`), the days left (`daysLeft`), what a person is told (`capLine`, `capRefusal`, `pausedRefusal`, `importFitsText`, `stateWords`), what a subscription means for an account (`applySubscription`), what an email says (`server/src/mail/letters.ts`). Words both sides show are constants and functions in `shared/src/billing.ts`; the Messages table says where each is seen.
- The clock is never read inside a rule. `RecordStore` keeps its `now`; the billing service, the clock, the mail worker and the stand-in provider take `now` in their options (the real clock when not given). A date a person reads is a day in the account's time zone (`todayIn(timeZone, instant)`), written `YYYY-MM-DD`. Tests pass a fixed `now`.
- Nothing a person reads as a number is worked out in the browser: the count, the cap, how near it is (`level`), the days left in a trial, the date of the next payment and the day a failed payment must be put right by all arrive from the server; the browser only groups digits (`toLocaleString('en-US')`) and chooses words.
- Sending mail never blocks or fails the request that caused it. Mail is written by `queueMail` in the transaction of its cause and sent by the mail worker; no route and no service calls `Mailer.send` but the worker and stage 6's email action (which is already outside a person's request and reports a refusal in its run). The workers and the clock are started by `server/src/main.ts` and by nothing else: `buildApp` never starts them, and a test runs them by calling `drain()` or the tick itself with its own clock.
- No card number, no card's last digits and no provider's secret is ever in a Shortline table, log line, answer or email. `core.billing` holds the provider's customer id and subscription id only.
- One responsive web app, phone first. Every screen works at 360 px wide and the page never scrolls sideways; every control is at least `var(--tap)` (48 px) tall; every input has a visible label. A button held while its request is out uses `aria-disabled` through `holdProps` (`web/src/tables/hold.ts`) with a guarded handler, never `disabled`, and keeps focus. Focus is never left on the page body; a failure is a fresh keyed alert each time; a status line exists before its words; a page that reads again after a failure says so over what it still shows; a page reached after a save, or on coming back from the payment provider, puts focus on its heading once.
- Words people see are app, table, field, record, form, report, list, summary, chart, role, automation, template, and for this stage plan, trial, payment details, account and paused. They are never column, row, query, widget, dashboard, entity or schema, and for this stage never subscription, webhook, checkout, portal, tier, quota, seat, customer or invoice id.
- Tests are real code that can fail. Shared: Vitest. Server: Vitest against real Postgres, harnesses closed with `trackHarnesses()`; no test waits on a clock (mail is sent by `h.mail.drain()`, events applied by `h.billing.drainEvents()`, the clock run by calling `billingTick` with a time); a race is run 20 times. Web: Testing Library through `renderApp`, `mockApi`, `mockApiHolding` and `mockApiGated` (`web/src/test-utils.tsx`); no sleeps; a focus assertion after an effect waits (`await vi.waitFor(() => expect(x).toHaveFocus())`); a replaced global (`window.location`, timers) is put back in `finally` or `afterEach`. Browser tests: Playwright in `desktop`, `phone` (360 x 740) and `phone-webkit`, written in the three checkpoint tasks only, with the helpers of `e2e/smoke.spec.ts`; `e2e/guard.ts` is not changed. Every behaviour has a test that fails without it.
- A task lists every existing test file whose expectations it changes. After every S task `npm test -w shared && npm test -w server && npm run typecheck -ws --if-present` passes; after every W task `npm test -w web && npm run typecheck -ws --if-present`; a checkpoint task runs `npm test && npm run typecheck -ws --if-present && npm run e2e` and reports the counts per project.
- Components are written as the code base writes them: a function with typed props and no declared return type.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after. Nothing in the repository says or hints how the code was produced.

## Review Focus

1. **Two people adding the last record at once, and a count that must still be right afterwards.** Twenty rounds of two adds racing at one free record: exactly one is let through each round and the count equals a fresh count of the tables. The same holds after a save that failed its read-back, a save refused for a file, an import that was undone, a table and an app that were deleted, and example records taken away (Task 4, `the count is exact after every kind of write`; Task 5, `two adds at the last free record: one is refused, 20 times`).
2. **The provider telling Shortline the same thing twice, late, in the wrong order, or not at all; and someone else pretending to be the provider.** An event delivered twice is applied once; `paid` delivered after `failed` for a subscription that is in fact failing leaves the account `past_due`, because the subscription is read again; an event for a subscription no account has yet waits and is applied once the checkout is known; a delivery with a wrong signature, a signature older than five minutes or a changed body is refused and stores nothing; an account whose renewal was never delivered is read again by the clock (Task 10, `an event is stored once and applied by reading the subscription again …`; Task 11, `an active account past its paid day is read again from the provider`; Task 15, `a delivery is the provider's only with a v1 signature over its raw body, no older than five minutes`).
3. **Coming back from the provider's page.** With the provider not yet sure, the page says it is waiting and claims nothing; with the address of someone else's checkout it is told nothing exists; pressed back and forth, it confirms once; and a person who never comes back is still marked paid by the event (Task 10, `coming back confirms from the provider, never from the address`; Task 12, `back from the provider: waiting, then paid, with focus on the heading`).
4. **A mail provider that is down.** Sign-up, an invitation and a write that crosses a threshold all succeed while it is down; their mail waits and is sent when it is back; after six tries over nine hours a mail is given up and the operator can see it; a server that stops between sending and noting sends that one mail once more and never loses one; a reply that is not the provider's cannot put a line into a header (Task 2, `a refused mail waits and is tried again …`; Task 3, `an address or a subject with a line break is never sent`).
5. **An account that is paused while people are working.** A form open when the account pauses shows the paused words and keeps what was typed; a page opened afterwards offers no way to add or change; an automation that falls due is in the run log as stopped with the reason; an import, an upload and a design change are refused in the same words; export and print work; and the first confirmed payment lets the next save through with no restart and no wait (Task 8, `a paused account: every write and design change is refused in words, every read works`; Task 13; Task 14).

---

## File Structure

```
shared/src/plans.ts                          PlanId, Plan, PLANS, planOf, nextPlan, priceText, TRIAL_DAYS, TRIAL_PLAN, GRACE_DAYS, capLevel
shared/src/billing.ts                        AccountState, Standing, AccountBilling, BILLING_MESSAGES, capLine, capRefusal, pausedRefusal, importFitsText, stateWords, standingLine
shared/src/types.ts                          AppDef.frozen
shared/src/import.ts                         ImportCheck.room (the type stage 7 made)
shared/package.json                          the exports "./plans" and "./billing"
shared/test/plans.test.ts, billing.test.ts
server/migrations/020_mail.sql               core.mail
server/migrations/021_billing.sql            core.billing, core.billing_notices, core.payment_events, core.standin_subscriptions
server/src/mail/mailer.ts                    MailMessage (as stage 6 left it), SmtpRefused
server/src/mail/queue.ts                     queueMail, MailWorker, MAIL_TRIES
server/src/mail/letters.ts                   every email of the account's own: its subject and text
server/src/mail/smtp.ts                      SmtpMailer, smtpOptions, mimeMessage
server/src/billing/counts.ts                 reserve, release, roomOf, recount, CapReached
server/src/billing/gate.ts                   Paused, pausedOf, requireOpen, requireOpenAccount
server/src/billing/standing.ts               standingOf, billingOf
server/src/billing/provider.ts               PaymentProvider and its types; BadDelivery, ProviderDown
server/src/billing/standin.ts                StandinProvider and its pages
server/src/billing/stripe.ts                 StripeProvider
server/src/billing/service.ts                startCheckout, openPortal, confirmCheckout, receiveEvent, applyEvents, applySubscription, setComp, setPaused
server/src/billing/clock.ts                  billingTick, BILLING_LOCK
server/src/billing/routes.ts                 the account's billing routes, the provider's event route, the stand-in's pages, the dev routes
server/src/billing/start.ts                  makeBilling: the provider, the mail worker, the event pass and the clock of one server process
server/src/records/store.ts                  reserve and release in every add and delete; the paused gate in decide
server/src/schema/service.ts                 requireDesign's gate; dropTableInTransaction releases; the lock-order comment
server/src/access/context.ts, seen.ts        AccessContext.paused; rights narrowed for a paused account
server/src/apps/service.ts, routes.ts        AppDef.frozen; POST /api/apps behind requireOpenAccount
server/src/auth/service.ts, accounts/members.ts   the billing row at sign-up; verification and invitation mail through the queue
server/src/automations/run.ts                a run of a paused account is stopped with its reason
server/src/import/service.ts                 the check's room; a run that would not fit
server/src/config.ts, app.ts, main.ts, shutdown.ts
server/test/harness.ts                       Harness.mail, sentTo, billing, provider
server/test/mail-queue.test.ts, smtp.test.ts, counts.test.ts, cap.test.ts, standing.test.ts, pause.test.ts, standin.test.ts, billing-service.test.ts, billing-routes.test.ts, billing-clock.test.ts, stripe.test.ts
server/test/fixtures/stripe/*.json           the documented shapes the adapter reads
server/test/fixtures/smtp/localhost.key, localhost.crt   a self-signed pair for the fake SMTP server
server/test/ (expectations change)           auth, members, people, dev-route, migrate, shutdown, and the import and automation tests named in Tasks 5 and 8
web/src/account/api.ts                       useStanding, useBilling, the keys, leave
web/src/account/AccountLine.tsx              the line under the header
web/src/account/AccountPage.tsx              /account
web/src/account/fixtures.ts
web/src/access.ts                            mayDesign reads AppDef.frozen
web/src/App.tsx                              the line in the layout; the Account link; /account
web/src/tables/RecordPage.tsx, web/src/forms/FormPage.tsx     the paused words in place of the role's
web/src/import/ImportCheck.tsx               lines that would not fit
web/src/styles.css
web tests                                    account/AccountLine.test.tsx, AccountPage.test.tsx; additions to App.test.tsx, RecordPage.test.tsx, FormPage's tests, ImportCheck.test.tsx
e2e/smoke.spec.ts                            three tests, one a checkpoint
.env.example, README.md, docs/notes/stage-1-carryover.md
```

The two migrations are written here as `020_mail.sql` and `021_billing.sql`; they take the two numbers after the last migration in `server/migrations/` when Task 2 starts (stages 5, 6 and 7 each add theirs), and every mention below follows.

## Shared Types and API contract (after this stage)

Task 1 writes `shared/src/plans.ts` and `shared/src/billing.ts` whole, as declared here, and both lanes build against them.

```ts
// shared/src/plans.ts
export type PlanId = 'starter' | 'farm' | 'operation';
/** One plan. `records` is its cap on the records of an account; `monthlyCents` its price for a month in US cents; `order` its place, smallest first. */
export interface Plan { id: PlanId; name: string; records: number; monthlyCents: number; order: number }
/**
 * The plans. The names, caps and prices here are stand-ins until the owner of Shortline sets them (docs/launch-checklist.md):
 * this is the one place they are written. The payment provider's own price ids are configuration, never code.
 */
export const PLANS: readonly Plan[] = [
  { id: 'starter', name: 'Starter', records: 5_000, monthlyCents: 2_900, order: 1 },
  { id: 'farm', name: 'Farm', records: 25_000, monthlyCents: 5_900, order: 2 },
  { id: 'operation', name: 'Operation', records: 100_000, monthlyCents: 11_900, order: 3 },
];
export const PLAN_IDS: readonly PlanId[];                       // in `order`
export const isPlanId: (v: unknown) => v is PlanId;
export function planOf(id: PlanId): Plan;
/** The plan after this one in `order`; null for the largest. */
export function nextPlan(id: PlanId): Plan | null;
/** `$29`, `$29.50`: dollars, with cents only when there are some. */
export function priceText(cents: number): string;
export const TRIAL_DAYS = 30;                                   // a new account's days with no card
export const TRIAL_PLAN: PlanId = 'starter';                    // the cap a trial runs on
export const GRACE_DAYS = 14;                                   // days a failed payment changes nothing
export const DUE_REMINDER_DAYS: readonly number[] = [7, 13];    // days after a failed payment the owner is emailed again
export const TRIAL_REMINDER_DAYS: readonly number[] = [7, 1];   // days left in a trial the owner is emailed at
export const CAP_NEAR = 80;                                     // per cent of the cap from which the line is shown
export const CAP_CLOSE = 95;                                    // per cent from which it is stronger
export type CapLevel = 'ok' | 'near' | 'close' | 'full';
/** How near the cap a count is: full at or over it; close from 95%; near from 80%. Whole-number arithmetic. A cap of 0 is full. */
export function capLevel(records: number, cap: number): CapLevel;
/** Whole days from `now` until `until`, rounded up, never below 0: 30 at the moment a 30-day trial starts, 1 through its last 24 hours, 0 once it is over. */
export function daysLeft(until: Date, now: Date): number;

// shared/src/billing.ts
import type { CapLevel, PlanId } from './plans.js';
export type AccountState = 'trial' | 'active' | 'past_due' | 'paused' | 'comp';
/** Why an account is paused: its trial ended unpaid; a failed payment was not put right in time; its plan was cancelled and its paid time is over; the operator paused it. */
export type PausedWhy = 'trial' | 'unpaid' | 'ended' | 'operator';
export interface Usage { records: number; cap: number; level: CapLevel }
/** Whom a sentence is for: the owner, or someone who is told the owner's name. */
export type Who = { owner: true } | { owner: false; ownerName: string };
/** What every signed-in person is told about their account. */
export interface Standing {
  state: AccountState;
  isOwner: boolean;
  ownerName: string;                 // the owner's name, or their email while they have given none
  usage: Usage | null;               // for the owner and for an App admin of any app; null for everyone else
  trialDaysLeft: number | null;      // for the owner, in a trial
  payBy: string | null;              // for the owner, while a payment is failing: the last day to put it right, YYYY-MM-DD
}
/** The account page's facts, for the owner. Every date is a day in the account's time zone, YYYY-MM-DD. */
export interface AccountBilling {
  state: AccountState; pausedWhy: PausedWhy | null;
  plan: PlanId; usage: Usage;
  trialDaysLeft: number | null;      // trial only
  nextPaymentOn: string | null;      // active and renewing
  endsOn: string | null;             // active, cancelled: the last day paid for
  payBy: string | null;              // past_due
  hasPaymentDetails: boolean;        // the provider knows this account, so its own page of payment details can be opened
  waiting: boolean;                  // payment details were being added and the provider has not confirmed them yet
}
export interface PlanChoice { plan: PlanId }                        // POST /api/account/billing/checkout
export interface CheckoutBack { checkout: string }                  // POST /api/account/billing/confirm
export interface Leave { url: string }                              // where the browser goes: the provider's page

export const BILLING_MESSAGES: { /* every text of the Messages table that starts BILLING_MESSAGES. */ };
export const RUN_PAUSED: string;
export function usedText(u: { records: number; cap: number }): string;            // 3,412 of 5,000 records
export function capLine(u: Usage): string | null;                                 // null when level is ok
export function capRefusal(c: { records: number; cap: number; adding: number }, who: Who): string;
export function importRoomText(ready: number, room: number): string;
export function importFitsText(c: { ready: number; room: number; records: number; cap: number }, who: Who): string;
export function pausedRefusal(who: Who): string;
export function pausedLine(who: Who): string;
export function trialLine(days: number): string;
export function dueLine(payBy: string): string;
export function stateWords(b: AccountBilling): string;
export function nextPlanText(plan: PlanId): string;
export function planLine(plan: PlanId): string;
export function ownerOnly(ownerName: string): string;
/** The line a page shows under its header, or null: the worst of paused, a failing payment, the cap and a trial's last week, in that order. `link` is where its one link goes and what it says. */
export function standingLine(s: Standing): { tone: 'note' | 'warn' | 'stop'; text: string; link: { to: '/account'; label: string } | null } | null;

// shared/src/types.ts — one line changes.
export interface AppDef { id: string; name: string; role?: AppRole; frozen?: true }   // frozen: sent only while the account is paused

// shared/src/import.ts — one line changes (the type is stage 7's).
export interface ImportCheck { ready: number; problemLines: number; first: ImportProblem[]; monthFirst: boolean; rounded: number; room?: number }
// room: how many more records the account can hold, sent only when `ready` is more than that
```

Types more than one task uses, each made by the task named:

```ts
// server/src/mail/mailer.ts (as stage 6 leaves it; Task 2 adds SmtpRefused)
export interface MailMessage { to: string; subject: string; text: string; fromName?: string }
export interface Mailer { send(msg: MailMessage): Promise<void> }
/** What a mailer throws when the provider refused a mail. `permanent`: trying again will not help (the address was refused). */
export class SmtpRefused extends Error { readonly permanent: boolean; readonly reply: string }
// server/src/mail/queue.ts (Task 2)
export type MailKind = 'verify' | 'invite' | 'cap' | 'trial' | 'payment' | 'paused' | 'reset' | 'notice' | 'test';
export interface QueuedMail { kind: MailKind; accountId: string | null; to: string; subject: string; text: string; fromName?: string }
export async function queueMail(q: Queryable, mail: QueuedMail): Promise<void>;
// server/src/billing/counts.ts (Task 4)
export interface Counter { accountId: string; userId: string; isOwner: boolean }
export class CapReached extends AppError { readonly records: number; readonly cap: number; readonly room: number }
// server/src/billing/gate.ts (Task 8)
export interface Paused { ownerName: string }
// server/src/access/context.ts (Task 8; the rest is as stage 5 left it)
export interface AccessContext { userId: string; accountId: string; appId: string; role: Role; member?: MemberAccess; paused?: Paused }
// server/src/billing/provider.ts (Task 9)
export type SubStatus = 'active' | 'past_due' | 'ended' | 'pending';
export interface ProviderSubscription { id: string; customerId: string; status: SubStatus; plan: PlanId | null; periodEnd: Date | null; ends: boolean }
export interface ProviderCheckout { id: string; accountId: string | null; paid: boolean; customerId: string | null; subscriptionId: string | null }
export interface ProviderEvent { id: string; type: string; subscriptionId: string | null; checkoutId: string | null }
export interface PaymentProvider { /* Task 9 */ }
// web/src/account/api.ts (Task 6)
export const STANDING_KEY: readonly ['standing'];
export const BILLING_KEY: readonly ['billing'];
export function useStanding(): { standing: Standing | undefined; refetch(): void };
```

"Field message" means `invalid`, message `Some fields need attention`, with the message under `fields[<place>]`.

### Routes

| Method and path | Body | Answer | Needs |
| --- | --- | --- | --- |
| `GET /api/account/standing` | | `Standing` | signed in |
| `GET /api/account/billing` | | `AccountBilling`. For a trial with no plan at the provider yet it says when a card given now would first be charged: `firstPaymentOn`, the day after the trial's last day, or today with `firstPaymentAtOnce` when the trial ends too soon for the provider to wait for (under 49 hours before that day begins); the checkout asks the provider by the same rule | the account's owner |
| `POST /api/account/billing/checkout` | `PlanChoice` | `Leave`: the provider's page where payment details are given for that plan. The page can be paid for 35 minutes; one begun before is asked about at the provider first, and is applied if it was paid, or ended there if its 45 minutes of waiting are over | the owner; no plan being paid for; no page of the account's that can still be paid |
| `POST /api/account/billing/portal` | | `Leave`: the provider's page of payment details, invoices and the plan | the owner; `hasPaymentDetails` |
| `POST /api/account/billing/confirm` | `CheckoutBack` | `AccountBilling`, read after the provider was asked about that checkout: paid, it is applied; still open, it is ended there and the account is no longer `waiting` | the owner |
| `GET /api/account/billing/left` | | 303 to `<PUBLIC_URL>/account?left=1`, always. It is where the provider sends a person who leaves its page without paying: for the owner, signed in, the checkout the account was waiting for is ended at the provider first (or applied, if it was paid after all), so the account is no longer `waiting` | nothing: anyone but the signed-in owner is sent on and changes nothing |
| `POST /api/billing/events` | the provider's delivery, as bytes | 200 `{ received: true }` once it is stored | the provider's signature; no session |
| `GET /api/standin/checkout/:id`, `POST` the same | a form | a page of the stand-in provider; the `POST` goes back to the account page | `PAYMENTS=standin` only |
| `GET /api/standin/portal/:id`, `POST` the same | a form | a page of the stand-in provider | `PAYMENTS=standin` only |
| `PUT /api/dev/billing/:accountId` | `{ cap: number \| null }` (a whole number from 0 to 2,147,483,647, the most the operator's command takes too), `{ trialEndsOn }`, or both | 204; the account's own cap in place of its plan's (null: the plan's again), the last day of its trial | `SHORTLINE_DEV=1` only |
| `POST /api/dev/billing/tick` | `{ accountId, now }` (an ISO instant) | `{ changed }`: the clock run for that one account as if it were `now` | `SHORTLINE_DEV=1` only |
| `GET /api/dev/last-email?to=` | | as today, after the mail waiting has been sent | `SHORTLINE_DEV=1` only |

Error cases, each with its words in the Messages table:

| Route | Case | Answer |
| --- | --- | --- |
| `billing`, `checkout`, `portal`, `confirm` | not the owner | 403 `forbidden` `ownerOnly(<owner's name>)` |
| `checkout` | `plan` is not a plan's id | field message `plan`: `BILLING_MESSAGES.plan` |
| | a plan is being paid for (a subscription the provider has not ended) | 409 `conflict` `BILLING_MESSAGES.usePortal` |
| | the account is `comp` | 409 `conflict` `BILLING_MESSAGES.comp` |
| | Shortline paused the account | 403 `forbidden` `pausedRefusal(owner, 'operator')` |
| | a page begun before can still be paid, or the provider is still being asked for one, or a payment given on one is still on its way | 409 `conflict` `BILLING_MESSAGES.notYet` |
| | a page begun before turns out to be paid, when the provider is asked or while it answered | 409 `conflict` with the account's own sentence, `stateWords(b)`: `Your Starter plan is paid. It renews on 2027-01-06 for $29.` or `Your Starter plan starts on 2027-01-06. You will not be charged before then.`; no second page is made |
| `portal` | the provider does not know the account | 409 `conflict` `BILLING_MESSAGES.noDetails` |
| `checkout`, `portal`, `confirm` | the provider cannot be reached or answers an error | 503 `busy` `BILLING_MESSAGES.providerDown` |
| `confirm` | `checkout` is not text of 1 to 200 characters | field message `checkout`: `BILLING_MESSAGES.back` |
| | the provider knows no such checkout, or it is another account's | 404 `not_found` |
| `events` | no signature, a signature that does not fit the bytes, one older than five minutes, or bytes that are not an event | 400 `invalid` `BILLING_MESSAGES.delivery`; nothing is stored |
| every record add (`POST /api/tables/:id/records`, a form's save, an import's run, a template's examples) | the account has no room for it | 403 `forbidden` `capRefusal(…)`; for an import `importFitsText(…)`; nothing is added |
| every record add, change, delete, upload and design route | the account is paused | 403 `forbidden` `pausedRefusal(…)` |
| every record add | the account was paused after the request began (the count is where it is seen) | 403 `forbidden` `pausedRefusal(…)`; nothing is added |

Every other route is unchanged but for two answers: a table (`GET /api/tables/:tableId` and every route that answers a table) carries `access` with `design`, `add`, `change` and `delete` false while its account is paused, and `GET /api/apps` carries `frozen: true` on each app then; and `POST /api/imports/:importId/check` answers `check.room` when not every ready line would fit. Pages: `/account`.

### What this plan needs of stages 5, 6 and 7

Each line is something those stages make that this plan builds on, by the name their plans give it. Each is read again against the code before the task that names it is built.

| From | What | Where this plan uses it |
| --- | --- | --- |
| Stage 5 | `core.users.name` and `personNameSql(alias)` (`server/src/accounts/people.ts`) | the owner's name in every refusal, in `Standing.ownerName` and in emails (Tasks 5, 8) |
| Stage 5 | `AccessContext` with `member?`, `Caller`, and `resolveAppContext(pool, me, appId, opts?)` reading `core.apps` first | `AccessContext.paused`, read in that first statement (Task 8) |
| Stage 5 | `RecordStore.decide` answering in the action's words, and `requireDesign` and `decide` refusing a context that is `seeingAs` | the paused gate stands before both in the same two places (Task 8) |
| Stage 5 | `seenTable` and `seenTables` (`server/src/access/seen.ts`) making `TableDef.access`; `listApps(pool, me)` answering `role` | rights narrowed and `frozen` sent for a paused account (Task 8) |
| Stage 5 | `web/src/access.ts` (`rightsOf`, `mayDesign`), pages that draw a control only for someone who may use it, `ROLE_MESSAGES.cantAdd` and `cantChange` on `RecordPage` and `FormPage`, and `saveFailure` sorting `forbidden` as `refused` (the server's words as they are, what was typed kept; only a retry or an ended session gets `Not saved. `) | a paused account and a refused add need no new page logic beyond Tasks 6 and 13 |
| Stage 5 | `core.app_admins` as the App admins of an app | who is shown `Standing.usage` (Task 5) |
| Stage 6 | `RecordStore.createFor` and `changeFor`, `StoreOptions.watch`, and `writeAndRead` running the write, the watcher's `enqueue` and the read-back in one transaction | `reserve` as that transaction's last statement (Task 4) |
| Stage 6 | `runClaimed` (`server/src/automations/run.ts`) reading the automation with its account in its first statement and ending a run `stopped` with a note; an action's `AppError` message becoming its outcome's text | a paused account's runs stopped with `RUN_PAUSED`; an add at the cap failing in the cap's words (Tasks 5, 8) |
| Stage 6 | `MailMessage.fromName`, `MemoryMailer.refusing`, `ShutdownParts.others`, `makeAutomations` and its `start`/`stop`, `Harness.worker`, `HarnessOptions.now`, `server/test/farm.ts` (`buildFarm`) | the mail worker, the event pass and the clock are started and stopped the same way (Tasks 2, 10, 11); tests of automations at the cap and paused (Tasks 5, 8) |
| Stage 6 | the email action sending through `Mailer` from the worker, counted per account and day | left as it is; its email is listed under Messages |
| Stage 7 | `Db`, `withTransaction` joining a transaction it is given, `inTransaction` (`server/src/db.ts`) | `reserve`, `release` and `queueMail` take the caller's client (Tasks 2, 4) |
| Stage 7 | `RecordStore.bulkAdd` (`BulkAdd.add` on the caller's transaction), `deleteUnchanged`, `BULK_BATCH` | counted in Task 4 |
| Stage 7 | `applyTemplate` adding example records through `bulkAdd` inside one design transaction, and `POST /api/apps` with `template` | a template whose examples do not fit is refused whole (Task 5) |
| Stage 7 | `checkImport`, `runImport` (its steps as numbered in its plan), `ImportCheck`, `ImportView`, `IMPORT_MESSAGES`, `server/test/importing.ts`, `web/src/import/ImportCheck.tsx` | the check's `room` and the run refused whole (Tasks 5, 6) |
| Stage 7 | `e2e/smoke.spec.ts` helpers `signUp` and `newApp`, and `e2e/sheets.ts` | Tasks 7, 14, 16 |
| Stages 5 to 7 | their migrations' numbers | this plan's two take the next two |

## Messages (each written here once; `shared/src/billing.ts` when no file is named)

| Constant | Text | Where it is seen |
| --- | --- | --- |
| `usedText(u)` | `3,412 of 5,000 records` | the account page |
| `capLine(u)`, near | `You have used 4,600 of your 5,000 records.` | the line on every page, for the owner and App admins, with `See plans` |
| `capLine(u)`, close | `You have used 4,800 of your 5,000 records. When they are used up, no more can be added.` | the same |
| `capLine(u)`, full | `You have used all 5,000 of your records, so no more can be added. Deleting records or moving up a plan makes room.` (with more records than the cap: `You have 5,200 records and your plan holds 5,000, so no more can be added. Deleting records or moving up a plan makes room.`) | the same; the account page |
| `capRefusal(c, who)` | `This account has used all 5,000 of its records, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.`; for anyone but the owner it ends `…or ask Dana Reyes, the account's owner, to move up a plan.`; adding several with some room left: `This account has room for 3 more records (it has used 4,997 of its 5,000), so these 14 were not added. …` | every record add, 403 `forbidden`; on a form or record page as the server's words, as they are, with what was typed kept; an automation's run log |
| `importRoomText(ready, room)` | `Only 1,588 of these 3,988 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.` (`None of these 3,988 lines would fit…` when there is no room) | the import's check page, in place of `Import` |
| `importFitsText(c, who)` | `This file has 3,988 lines ready and the account has room for 1,588 more records (it has used 3,412 of its 5,000), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.` (for anyone but the owner: `…or ask Dana Reyes, the account's owner, to move up a plan.`) | an import's run, 403 `forbidden` |
| `pausedRefusal(who)` | `This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.`; for anyone but the owner: `This account is paused, so nothing can be added or changed. Dana Reyes, the account's owner, can restore it; everything is still here.` | every add, change, delete, upload and design route of a paused account, 403 `forbidden`; `RecordPage` and `FormPage` in place of a form |
| `pausedLine(who)` | `This account is paused: nothing can be added or changed until it is paid for. Everything can still be read, exported and printed.` (the owner, with `Restore the account`); `This account is paused: nothing can be added or changed. Dana Reyes, the account's owner, can restore it. Everything can still be read, exported and printed.` | the line on every page, for everyone |
| `trialLine(days)` | `Your trial ends in 5 days.`; `Your trial ends tomorrow.`; `Your trial ends today.` | the line on every page, for the owner in the trial's last 7 days, with `Add payment details` |
| `dueLine(payBy)` | `A payment for this account failed. Update the payment details by 2026-12-21.` | the line on every page, for the owner, with `Update payment details` |
| `stateWords(b)`, trial | `23 days left in your trial`; `1 day left in your trial`; `Your trial ends today` | the account page |
| `stateWords(b)`, active | `Your Starter plan is paid. The next payment, $29, is on 2027-01-06.` | the account page |
| `stateWords(b)`, active and ending | `Your Starter plan is paid until 2027-01-06 and will not renew. After that day the account is paused until payment details are added.` | the account page |
| `stateWords(b)`, past_due | `A payment failed. Update the payment details by 2026-12-21; after that day the account is paused until it is paid.` | the account page |
| `stateWords(b)`, paused | `Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.` (`trial`); `The account is paused because a payment failed and was not put right. Update the payment details to carry on; everything is still here.` (`unpaid`); `Your plan has ended, so the account is paused. Add payment details to carry on; everything is still here.` (`ended`); `Shortline has paused this account. Everything is still here.` (`operator`) | the account page |
| `stateWords(b)`, comp | `Your Farm plan was set for you by Shortline. There is nothing to pay.` | the account page |
| `planLine(plan)` | `Starter: 5,000 records, $29 a month` | each plan on the account page |
| `nextPlanText(plan)` | `The next plan up, Farm, holds 25,000 records for $59 a month.`; `This is the largest plan.` | the account page |
| `ownerOnly(name)` | `Only Dana Reyes, the account's owner, can see the plan and payments.` | the billing routes for anyone else, 403; the account page for anyone else |
| `BILLING_MESSAGES.plan` | `Choose one of the plans` | `checkout`: `plan` |
| `BILLING_MESSAGES.usePortal` | `This account already has payment details. Use Change plan.` | `checkout`, 409 |
| `BILLING_MESSAGES.noDetails` | `This account has no payment details yet. Use Add payment details.` | `portal`, 409 |
| `BILLING_MESSAGES.comp` | `This account's plan was set for it by Shortline, so there is nothing to pay or change here.` | `checkout`, 409 |
| `BILLING_MESSAGES.providerDown` | `The payment provider can't be reached right now. Try again in a moment.` | `checkout`, `portal`, `confirm`: 503 |
| `BILLING_MESSAGES.back` | `That is not a page this account came back from` | `confirm`: `checkout` |
| `BILLING_MESSAGES.delivery` | `That delivery could not be read` | `events`, 400 |
| `BILLING_MESSAGES.waiting` | `Waiting for the payment provider to confirm...` | the account page's status line on coming back |
| `BILLING_MESSAGES.notYet` | `The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.` | the account page, after `WAIT_ASKS` asks; `checkout`, 409, while a page begun before can still be paid |
| `BILLING_MESSAGES.left` | `No payment details were added.` | the account page on coming back with `?left=1`, where `GET /api/account/billing/left` sends a person who left the provider's page unpaid, its checkout ended |
| `BILLING_MESSAGES.leaving` | `Opening the payment provider's page...` | the account page's status line once a button was pressed |
| `RUN_PAUSED` | `This account is paused, so the automation did not run.` | the run log: a stopped run's note |
| `ACCOUNT_NOT_OWNER` (`web/src/account/AccountPage.tsx`) | `The plan and payments of this account are looked after by Dana Reyes, its owner.` | the account page for anyone else |
| `ACCOUNT_UNREAD` (`web/src/account/AccountPage.tsx`) | `The account couldn't be read. <server message>` | the account page, with `Try again` |
| (`server/src/billing/standin.ts`) | `Stand-in payment page`, `This page stands in for the payment provider while Shortline is being developed and tested. No card is asked for and nothing is charged.`, `Pay for <plan>, <price> a month`, `Go back without paying`; `Move to <plan>`, `The card fails`, `The card is put right`, `Stop the plan at the end of what is paid`, `Stop the plan now`, `Back to Shortline`; a checkout that was ended or whose time ran out: `This payment page has closed. Nothing was charged.` with `Back to Shortline` only | the stand-in's two pages |

Emails. Each is plain text, from `Shortline` at the address `MAIL_FROM` gives, and ends with a blank line, `--` and `whyLine`: `Shortline (<PUBLIC_URL>) sent this to <address> because <why>.` Dates are days in the account's time zone. (`server/src/mail/letters.ts`; `<url>` is `PUBLIC_URL`.)

| Letter | Subject | Text, and its `why` |
| --- | --- | --- |
| `verifyLetter` | `Verify your email address` | `Welcome to Shortline. Verify your email address to finish setting up Calaway Farms:` / the link `<url>/verify?token=…` / `This link works for 24 hours.` Why: `this address was used to sign up for Shortline`. |
| `inviteLetter` | `You're invited to Calaway Farms on Shortline` | `You've been invited to join Calaway Farms on Shortline. Choose a password to accept:` / the link `<url>/accept-invite?token=…` / `This link works for 7 days.` Why: `the owner of Calaway Farms invited this address`. |
| `capLetter`, 80 | `Calaway Farms has used 80% of its records` | `Calaway Farms has used 4,000 of the 5,000 records its Starter plan holds.` (an account with a cap of its own: `Calaway Farms has used 16 of the 20 records it is set to hold.`) / `Nothing changes yet. When all 5,000 are used, new records can't be added until some are deleted or the plan is moved up. Nothing already there is ever deleted or locked.` / `The next plan up, Farm, holds 25,000 records for $59 a month. See the plans: <url>/account` (the largest plan, a plan given by Shortline and an account with a cap of its own, none of which can move up a plan for more room: `…until some are deleted.` and the last line `See the account: <url>/account`). Why: `you are the owner of the Calaway Farms account`. Each of the three is sent once in a climb: after the letter at the cap another is sent only once the count has fallen below 95% of the cap and risen again; after the one at 95%, below 80%; after the one at 80%, below 70% (`CAP_CLEAR`). A full account that deletes one record and adds one is sent nothing. |
| `capLetter`, 95 | `Calaway Farms has used 95% of its records` | as 80, its first line `Calaway Farms has used 4,750 of the 5,000 records its Starter plan holds, so 250 are left.` |
| `capLetter`, 100 | `Calaway Farms has used all of its records` | `Calaway Farms has used all 5,000 records its Starter plan holds, so new records can't be added now. Everything already there can still be read, changed, exported and printed.` / `To add records again, delete records you no longer need or move up a plan: <url>/account` / the next plan's line as above (the largest plan: `To add records again, delete records you no longer need: <url>/account` / `This is the largest plan.`; a plan given by Shortline and an account with a cap of its own: the same line and no line about plans). |
| `trialLetter`, 7 | `Your Shortline trial ends in 7 days` | `The trial of Calaway Farms ends on 2027-01-06. To carry on after that day, add payment details: <url>/account` / `The Starter plan is $29 a month for up to 5,000 records, with as many people as you like.` / `If you do nothing, the account is paused after that day: everything stays where it is and can still be read, exported and printed, and adding payment details brings it back.` Why: owner, as above. |
| `trialLetter`, 1 | `Your Shortline trial ends tomorrow` | as 7. |
| `trialLetter`, 0 (a reminder that is late, on the trial's last day) | `Your Shortline trial ends today` | as 7, its first line `The trial of Calaway Farms ends today. To carry on after today, add payment details: <url>/account` and its last paragraph `If you do nothing, the account is paused after today: …` |
| `paymentLetter`, at once | `A payment for Calaway Farms failed` | `The payment for the Starter plan of Calaway Farms did not go through.` / `Nothing changes for now. Update the payment details by 2026-12-21: <url>/account` / `If it is still unpaid after that day, the account is paused: everything stays where it is and can still be read, exported and printed, but nothing can be added or changed until it is paid.` Why: owner. |
| `paymentLetter`, day 7 | `A payment for Calaway Farms is still unpaid` | as at once, its first line `The payment for the Starter plan of Calaway Farms is still unpaid.` |
| `paymentLetter`, day 13 | `Tomorrow is the last day to pay for Calaway Farms` | as at once, its first line `The payment for the Starter plan of Calaway Farms is still unpaid, and tomorrow is the last day.` |
| `paymentLetter`, last (a reminder that is late, on the last day to pay) | `Today is the last day to pay for Calaway Farms` | as at once, its first line `The payment for the Starter plan of Calaway Farms is still unpaid, and today is the last day.` |
| `pausedLetter` | `Calaway Farms is paused` | first line by why: `The trial of Calaway Farms has ended.` / `The payment for Calaway Farms was not put right in time.` / `The plan of Calaway Farms has ended.` / `Shortline has paused Calaway Farms.`; then `The account is paused: everyone can still sign in and read, export and print everything, but nothing can be added or changed. Nothing has been deleted and nothing will be.` / `To carry on, add or update the payment details: <url>/account` (not for `operator`). Why: owner. Not sent for the pause that the operator's `delete-account` makes before it backs an account up: an account about to be deleted is not told that nothing will be. |
| stage 6's email action | the automation's own subject (`subjectLine`) | the automation's own text, then `Sent by the automation "Overdue work orders" in the Shop app.` (`mailFooter`); from the account's name. It is sent by the automations' worker, not through `core.mail`. |

Words used exactly so: the header link `Account`; the page heading `Account`; the buttons `Add payment details`, `Change plan`, `Payment details and invoices`, `Update payment details`, `Try again`, `Check again`; the link words `See plans`, `Restore the account`; the account page's parts `Plan`, `Records`, `Plans`; the label `Plan to pay for` over the list of plans, each a choice named by `planLine`, the present one followed by `(your plan)`. Messages that already exist and are used as they are: `Not saved. <message>` (`notSaved`), `Some fields need attention`, `Not found`, `Can't reach Shortline. Check your connection and try again.`, `Your session ended. Sign in, then try again.`, `Your role can't add records to this table.` and `Your role can't change records in this table.` (stage 5, where the account is not paused).

---

### Task 1 (S): Shared: the plans, account states, standing and their words; the API contract

**Files:**
- Create: `shared/src/plans.ts`, `shared/src/billing.ts`, `shared/test/plans.test.ts`, `shared/test/billing.test.ts`
- Modify: `shared/package.json` (the exports `"./plans": "./src/plans.ts"` and `"./billing": "./src/billing.ts"`), `shared/src/types.ts` (`AppDef.frozen`), `shared/src/import.ts` (`ImportCheck.room`)
- Test: `shared/test/plans.test.ts`, `shared/test/billing.test.ts`

**Interfaces:**
- Consumes: nothing of the server. `AppRole`, `AppDef` (`shared/src/types.ts`, as stage 5 left them: `export interface AppDef { id: string; name: string; role?: AppRole }`); `ImportCheck` (`shared/src/import.ts`, stage 7).
- Produces: everything declared under "Shared Types and API contract" for `shared/src/plans.ts` and `shared/src/billing.ts`, with every text of the Messages table that names a constant or function of `shared/src/billing.ts`. No server or web code changes in this task; the two optional keys are added to their types and read by nobody yet.
- Rules the functions keep:
  - `capLevel` uses whole numbers only: `records >= cap` is `full`; `records * 100 >= cap * CAP_CLOSE` is `close`; `records * 100 >= cap * CAP_NEAR` is `near`. A cap of 0 is `full` whatever the count.
  - `daysLeft(until, now)` is `Math.max(0, Math.ceil((until - now) / 86_400_000))`.
  - Counts are written with `toLocaleString('en-US')`; `record` and `records`, `line` and `lines`, `day` and `days` agree with their number; a price is `priceText`.
  - `standingLine` answers, in this order of importance, the first that applies: paused (`stop`, for everyone; the owner's has the link `Restore the account`); a failing payment (`warn`, `payBy` set; link `Update payment details`); the cap, when `usage` is there and its level is not `ok` (`full` is `stop`, `close` is `warn`, `near` is `note`; link `See plans`); a trial with `trialDaysLeft` of 7 or fewer (`note`; link `Add payment details`). Otherwise null. Every link goes to `/account`.
  - `stateWords` reads `state`, `pausedWhy`, `trialDaysLeft`, `nextPaymentOn`, `endsOn`, `payBy` and `plan` only; an `active` account with neither date (the provider has not said yet) reads `Your Starter plan is paid.`

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/plans.test.ts
import { CAP_CLOSE, CAP_NEAR, GRACE_DAYS, PLANS, PLAN_IDS, TRIAL_DAYS, TRIAL_PLAN, capLevel, daysLeft, isPlanId, nextPlan, planOf, priceText } from '../src/plans.js';

test('the plans are three, smallest first, each with a cap and a price; the trial runs on the smallest', () => {
  expect(PLANS.map((p) => [p.id, p.name, p.records, p.monthlyCents, p.order])).toEqual([
    ['starter', 'Starter', 5000, 2900, 1], ['farm', 'Farm', 25000, 5900, 2], ['operation', 'Operation', 100000, 11900, 3]]);
  expect(PLAN_IDS).toEqual(['starter', 'farm', 'operation']);
  expect([TRIAL_PLAN, TRIAL_DAYS, GRACE_DAYS, CAP_NEAR, CAP_CLOSE]).toEqual(['starter', 30, 14, 80, 95]);
  expect([planOf('farm').records, nextPlan('starter')?.id, nextPlan('farm')?.id, nextPlan('operation')]).toEqual([25000, 'farm', 'operation', null]);
  expect([isPlanId('farm'), isPlanId('Farm'), isPlanId(''), isPlanId(null), isPlanId('constructor')]).toEqual([true, false, false, false, false]);
  expect([priceText(2900), priceText(2950), priceText(11900), priceText(5)]).toEqual(['$29', '$29.50', '$119', '$0.05']);
});

test('how near the cap a count is, to the record', () => {
  const at = (records: number, cap = 5000) => capLevel(records, cap);
  expect([at(0), at(3999), at(4000), at(4749), at(4750), at(4999), at(5000), at(5200)]).toEqual(['ok', 'ok', 'near', 'near', 'close', 'close', 'full', 'full']);
  expect([capLevel(0, 0), capLevel(7, 10), capLevel(8, 10), capLevel(9, 10), capLevel(10, 10), capLevel(0, 1), capLevel(1, 1)]).toEqual(['full', 'ok', 'near', 'near', 'full', 'ok', 'full']);
  // 95% of 3 is 2.85: two of three is near, never close by rounding.
  expect([capLevel(2, 3), capLevel(19, 20), capLevel(16, 20)]).toEqual(['ok', 'close', 'near']);
});

test('days left are whole, rounded up, and never below none', () => {
  const start = new Date('2026-12-07T15:00:00Z');
  const end = new Date(start.getTime() + TRIAL_DAYS * 86_400_000);
  const left = (now: string | number) => daysLeft(end, new Date(typeof now === 'number' ? end.getTime() - now : now));
  expect([left('2026-12-07T15:00:00Z'), left('2026-12-07T15:00:01Z'), left('2026-12-08T15:00:00Z'), left(86_400_000), left(86_400_001), left(1), left(0), left(-5)])
    .toEqual([30, 30, 29, 1, 2, 1, 0, 0]);
});
```

```ts
// shared/test/billing.test.ts
import {
  BILLING_MESSAGES, RUN_PAUSED, capLine, capRefusal, dueLine, importFitsText, importRoomText, nextPlanText, ownerOnly, pausedLine, pausedRefusal, planLine,
  standingLine, stateWords, trialLine, usedText, type AccountBilling, type Standing, type Who,
} from '../src/billing.js';

const OWNER: Who = { owner: true };
const OTHER: Who = { owner: false, ownerName: 'Dana Reyes' };
const usage = (records: number, cap = 5000) => ({ records, cap, level: records >= cap ? 'full' : records * 100 >= cap * 95 ? 'close' : records * 100 >= cap * 80 ? 'near' : 'ok' }) as const;
const billing = (over: Partial<AccountBilling>): AccountBilling => ({
  state: 'trial', pausedWhy: null, plan: 'starter', usage: usage(3412), trialDaysLeft: 23, nextPaymentOn: null, endsOn: null, payBy: null, hasPaymentDetails: false, waiting: false, ...over });
const standing = (over: Partial<Standing>): Standing => ({ state: 'active', isOwner: true, ownerName: 'Dana Reyes', usage: usage(100), trialDaysLeft: null, payBy: null, ...over });

test('the count and the cap in words, as the cap nears and at it', () => {
  expect(usedText({ records: 3412, cap: 5000 })).toBe('3,412 of 5,000 records');
  expect(capLine(usage(3999))).toBeNull();
  expect(capLine(usage(4600))).toBe('You have used 4,600 of your 5,000 records.');
  expect(capLine(usage(4800))).toBe('You have used 4,800 of your 5,000 records. When they are used up, no more can be added.');
  expect(capLine(usage(5000))).toBe('You have used all 5,000 of your records, so no more can be added. Deleting records or moving up a plan makes room.');
  expect(capLine(usage(5200))).toBe('You have 5,200 records and your plan holds 5,000, so no more can be added. Deleting records or moving up a plan makes room.');
});

test('an add refused at the cap says why and what to do, to the owner and to anyone else', () => {
  expect(capRefusal({ records: 5000, cap: 5000, adding: 1 }, OWNER))
    .toBe('This account has used all 5,000 of its records, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(capRefusal({ records: 5000, cap: 5000, adding: 1 }, OTHER))
    .toBe("This account has used all 5,000 of its records, so this one was not added. Delete records you no longer need, or ask Dana Reyes, the account's owner, to move up a plan.");
  expect(capRefusal({ records: 4997, cap: 5000, adding: 14 }, OWNER))
    .toBe('This account has room for 3 more records (it has used 4,997 of its 5,000), so these 14 were not added. Delete records you no longer need, or move up a plan on the Account page.');
  expect(capRefusal({ records: 4999, cap: 5000, adding: 2 }, OTHER)).toContain('room for 1 more record (it has used 4,999 of its 5,000), so these 2 were not added.');
  expect(capRefusal({ records: 5000, cap: 5000, adding: 3 }, OWNER)).toContain('has used all 5,000 of its records, so these 3 were not added.');
});

test('an import that would not fit says how many of its lines would', () => {
  expect(importRoomText(3988, 1588))
    .toBe("Only 1,588 of these 3,988 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.");
  expect(importRoomText(3988, 0)).toMatch(/^None of these 3,988 lines would fit in the account's plan, so none can be imported yet\./);
  expect(importRoomText(2, 1)).toMatch(/^Only 1 of these 2 lines would fit/);
  expect(importFitsText({ ready: 3988, room: 1588, records: 3412, cap: 5000 }, OWNER))
    .toBe('This file has 3,988 lines ready and the account has room for 1,588 more records (it has used 3,412 of its 5,000), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.');
  expect(importFitsText({ ready: 5, room: 1, records: 4, cap: 5 }, OTHER))
    .toBe("This file has 5 lines ready and the account has room for 1 more record (it has used 4 of its 5), so nothing was added. Import a smaller file, delete records you no longer need, or ask Dana Reyes, the account's owner, to move up a plan.");
});

test('a paused account in words, for the owner and for anyone else', () => {
  expect(pausedRefusal(OWNER)).toBe('This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.');
  expect(pausedRefusal(OTHER)).toBe("This account is paused, so nothing can be added or changed. Dana Reyes, the account's owner, can restore it; everything is still here.");
  expect(pausedLine(OWNER)).toBe('This account is paused: nothing can be added or changed until it is paid for. Everything can still be read, exported and printed.');
  expect(pausedLine(OTHER)).toBe("This account is paused: nothing can be added or changed. Dana Reyes, the account's owner, can restore it. Everything can still be read, exported and printed.");
  expect(RUN_PAUSED).toBe('This account is paused, so the automation did not run.');
  expect(ownerOnly('Dana Reyes')).toBe("Only Dana Reyes, the account's owner, can see the plan and payments.");
});

test('the account page says each state in words', () => {
  expect([stateWords(billing({})), stateWords(billing({ trialDaysLeft: 1 })), stateWords(billing({ trialDaysLeft: 0 }))])
    .toEqual(['23 days left in your trial', '1 day left in your trial', 'Your trial ends today']);
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null, nextPaymentOn: '2027-01-06' }))).toBe('Your Starter plan is paid. The next payment, $29, is on 2027-01-06.');
  expect(stateWords(billing({ state: 'active', trialDaysLeft: null }))).toBe('Your Starter plan is paid.');
  expect(stateWords(billing({ state: 'active', plan: 'farm', trialDaysLeft: null, endsOn: '2027-01-06' })))
    .toBe('Your Farm plan is paid until 2027-01-06 and will not renew. After that day the account is paused until payment details are added.');
  expect(stateWords(billing({ state: 'past_due', trialDaysLeft: null, payBy: '2026-12-21' })))
    .toBe('A payment failed. Update the payment details by 2026-12-21; after that day the account is paused until it is paid.');
  const paused = (pausedWhy: AccountBilling['pausedWhy']) => stateWords(billing({ state: 'paused', pausedWhy, trialDaysLeft: null }));
  expect(paused('trial')).toBe('Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.');
  expect(paused('unpaid')).toBe('The account is paused because a payment failed and was not put right. Update the payment details to carry on; everything is still here.');
  expect(paused('ended')).toBe('Your plan has ended, so the account is paused. Add payment details to carry on; everything is still here.');
  expect(paused('operator')).toBe('Shortline has paused this account. Everything is still here.');
  expect(stateWords(billing({ state: 'comp', plan: 'farm', trialDaysLeft: null }))).toBe('Your Farm plan was set for you by Shortline. There is nothing to pay.');
  expect([planLine('starter'), planLine('operation')]).toEqual(['Starter: 5,000 records, $29 a month', 'Operation: 100,000 records, $119 a month']);
  expect([nextPlanText('starter'), nextPlanText('operation')]).toEqual(['The next plan up, Farm, holds 25,000 records for $59 a month.', 'This is the largest plan.']);
});

test('the line under the header is the worst thing true of the account, with one link', () => {
  expect(standingLine(standing({}))).toBeNull();
  expect(standingLine(standing({ usage: usage(4600) }))).toEqual({ tone: 'note', text: 'You have used 4,600 of your 5,000 records.', link: { to: '/account', label: 'See plans' } });
  expect(standingLine(standing({ usage: usage(4800) }))?.tone).toBe('warn');
  expect(standingLine(standing({ usage: usage(5000) }))?.tone).toBe('stop');
  // Someone who is told no count is shown no line for it.
  expect(standingLine(standing({ isOwner: false, usage: null }))).toBeNull();
  expect([trialLine(5), trialLine(1), trialLine(0)]).toEqual(['Your trial ends in 5 days.', 'Your trial ends tomorrow.', 'Your trial ends today.']);
  expect(standingLine(standing({ state: 'trial', trialDaysLeft: 8 }))).toBeNull();
  expect(standingLine(standing({ state: 'trial', trialDaysLeft: 7 }))).toEqual({ tone: 'note', text: 'Your trial ends in 7 days.', link: { to: '/account', label: 'Add payment details' } });
  expect(dueLine('2026-12-21')).toBe('A payment for this account failed. Update the payment details by 2026-12-21.');
  // A failing payment comes before the cap; paused before everything.
  expect(standingLine(standing({ state: 'past_due', payBy: '2026-12-21', usage: usage(5000) })))
    .toEqual({ tone: 'warn', text: dueLine('2026-12-21'), link: { to: '/account', label: 'Update payment details' } });
  expect(standingLine(standing({ state: 'paused', usage: usage(5000) }))).toEqual({ tone: 'stop', text: pausedLine(OWNER), link: { to: '/account', label: 'Restore the account' } });
  expect(standingLine(standing({ state: 'paused', isOwner: false, usage: null }))).toEqual({ tone: 'stop', text: pausedLine(OTHER), link: null });
});

test('the words of the routes are the ones the plan lists', () => {
  expect(BILLING_MESSAGES).toEqual({
    plan: 'Choose one of the plans',
    usePortal: 'This account already has payment details. Use Change plan.',
    noDetails: 'This account has no payment details yet. Use Add payment details.',
    comp: "This account's plan was set for it by Shortline, so there is nothing to pay or change here.",
    providerDown: "The payment provider can't be reached right now. Try again in a moment.",
    back: 'That is not a page this account came back from',
    delivery: 'That delivery could not be read',
    waiting: 'Waiting for the payment provider to confirm...',
    notYet: 'The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.',
    left: 'No payment details were added.',
    leaving: "Opening the payment provider's page...",
  });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- plans.test billing.test`
Expected: FAIL, cannot find module `../src/plans.js` (and `../src/billing.js`).

- [ ] **Step 3: Write `shared/src/plans.ts` and `shared/src/billing.ts`; add the two exports and the two optional keys**

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. (`frozen` and `room` are optional, so no fixture of an earlier stage changes.)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the plans, an account's states and standing, and their words"
```

---

### Task 2 (S): The mail queue: mail written with its cause, sent by a worker, tried again, given up

**Files:**
- Create: `server/migrations/020_mail.sql`, `server/src/mail/queue.ts`, `server/src/mail/letters.ts`, `server/test/mail-queue.test.ts`
- Modify: `server/src/mail/mailer.ts` (`SmtpRefused`), `server/src/auth/service.ts` (`signUp` queues its mail in its transaction), `server/src/accounts/members.ts` (`inviteMember` the same; `MSG_INVITE_NOT_SENT` goes), `server/src/app.ts` (`AppDeps.mail`; the dev route sends what is waiting first), `server/src/main.ts`, `server/test/harness.ts` (`Harness.mail`, `Harness.sentTo`; `signUpVerified` and `invitedMember` read their mail through `sentTo`)
- Modify (expectations change), each because a mail is now sent by the worker and not inside the request:
  - `server/test/auth.test.ts`: the two lines `const token = new URL(h.mailer.sent[0]!.text.match(/https?:\S+/)![0]).searchParams.get('token');` become `const token = new URL((await h.sentTo('ben@example.com')).text.match(/https?:\S+/)![0]).searchParams.get('token');`, and `expect(h.mailer.sent.at(-1)!.to).toBe(at254);` becomes `expect((await h.sentTo(at254)).to).toBe(at254);`.
  - `server/test/members.test.ts`: `const mail = h.mailer.sent.find((m) => m.to === 'sam@example.com')!;` (twice, once inside `new URL(…)`) and `const mail = [...h.mailer.sent].reverse().find((m) => m.to === 'sam@example.com')!;` become `await h.sentTo('sam@example.com')`. The test `a failed invitation email leaves nothing behind and the address can be invited again` is replaced by `an invitation is kept when its mail cannot be sent, and the mail is sent when the provider is back` (below): the invitation now answers 201 and the person stays invited.
  - `server/test/people.test.ts`: `tokenFor` becomes `const tokenFor = async (h: Harness, email: string) => new URL((await h.sentTo(email)).text.match(/https?:\S+/)![0]).searchParams.get('token');` and its two callers await it.
  - `server/test/dev-route.test.ts`: in `the dev email route is absent unless dev mode is on, and cookies are Secure`, `const mail = [...h.mailer.sent].reverse().find((m) => m.to === email)!;` becomes `const mail = await h.sentTo(email);`. One test is added: `the dev email route sends what is waiting before it answers`.
  - `server/test/migrate.test.ts`: in `migrations create the core tables and are safe to rerun` the list gains `'mail'` in its alphabetical place.
- Test: `server/test/mail-queue.test.ts`

**Interfaces:**
- Consumes: `Mailer`, `MailMessage`, `MemoryMailer` with `refusing` (stage 6); `Queryable` (`server/src/schema/load.ts`); `withTransaction`; `startSweeper` is not used here (the worker keeps its own timer, as stage 6's does).
- How mail is sent today: `signUp` commits its transaction and then awaits `deps.mailer.send({ to: input.email, subject: 'Verify your email address', … })` (`server/src/auth/service.ts`), so a mail provider that is down fails the sign-up after the account was made; `inviteMember` does the same and, when the send throws, deletes the invited person again and answers `We couldn't send the invitation email. Try again.` (`server/src/accounts/members.ts`).
- Produces:

```sql
-- server/migrations/020_mail.sql
create table core.mail (
  id bigint generated always as identity primary key,
  account_id uuid references core.accounts on delete cascade,     -- whose mail it is; null for none
  kind text not null,                                             -- verify, invite, cap, trial, payment, paused, reset, notice, test
  to_address text not null,
  subject text not null,
  body text not null,                                             -- emptied once the mail is sent or given up: it can hold a link
  from_name text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  attempts integer not null default 0,
  send_after timestamptz not null default now(),
  claimed_at timestamptz, sent_at timestamptz, last_error text,
  created_at timestamptz not null default now());
create index on core.mail (send_after) where status in ('queued', 'sending');   -- what the worker looks for
create index on core.mail (created_at) where status = 'failed';                 -- what the operator lists
```

```ts
// server/src/mail/mailer.ts (added)
export class SmtpRefused extends Error {
  constructor(readonly reply: string, readonly permanent: boolean) { super(reply); this.name = 'SmtpRefused'; }
}

// server/src/mail/queue.ts
/** Seconds a mail waits after its first, second … fifth failed try; the sixth failure gives it up. */
export const MAIL_WAITS: readonly number[] = [60, 300, 1_800, 7_200, 21_600];
export const MAIL_CLAIM_MINUTES = 10;
export interface MailLog { warn(details: object, message: string): void; error(details: object, message: string): void }
export interface MailWorkerDeps { pool: Pool; mailer: Mailer; log: MailLog; now?: () => Date; sendTimeoutMs?: number }
/** Writes a mail to be sent. Given a transaction's client, the mail exists exactly when that transaction commits. */
export async function queueMail(q: Queryable, mail: QueuedMail): Promise<void>;
export class MailWorker {
  constructor(deps: MailWorkerDeps);
  /** Sends what is waiting and due, one mail after another, until none is left; answers how many it sent. A call while a pass is going joins that pass. */
  drain(): Promise<number>;
  /** Mail was queued in this process: a pass starts now, unless one is going or the worker is not started. */
  nudge(): void;
  /** A pass every `pollMs` (15,000 unless given). The timer never keeps the process up. */
  start(pollMs?: number): void;
  /** No pass starts by itself any more; resolves once the mail being sent, if any, is noted. */
  stop(): Promise<void>;
}

// server/src/mail/letters.ts
export interface Letter { subject: string; text: string }
/** The last lines of every letter: who sent it and why this address got it. */
export function whyLine(publicUrl: string, to: string, why: string): string;
export function verifyLetter(a: { publicUrl: string; to: string; accountName: string; token: string }): Letter;
export function inviteLetter(a: { publicUrl: string; to: string; accountName: string; token: string; days: number }): Letter;
```

- `queueMail` is one insert. `to` is trimmed; `subject` has every run of white space made one space and is cut to 200 characters; a `to` or a `fromName` that holds a line break or a NUL throws (`Error('a mail address or name with a line break')`), so nothing a person typed can add a header.
- **Claiming** is one statement in a transaction of its own, with `$1` the worker's `now()`:

```sql
update core.mail set status = 'sending', claimed_at = $1, attempts = attempts + 1
 where id = (select id from core.mail
              where (status = 'queued' and send_after <= $1)
                 or (status = 'sending' and claimed_at < $1 - make_interval(mins => $2))
              order by id limit 1 for update skip locked)
returning id::text as id, kind, to_address, subject, body, from_name, attempts
```

- **Sending** one claimed mail: `mailer.send({ to, subject, text: body, fromName })`, raced against `sendTimeoutMs` (30,000 unless given). Sent: `update core.mail set status = 'sent', sent_at = $2, body = '', last_error = null where id = $1`. Refused, thrown or not answered in time: with `attempts` at most `MAIL_WAITS.length` and the refusal not `SmtpRefused` with `permanent`, `status = 'queued', send_after = $2 + the wait for this attempt, last_error = <the error's message, cut to 300 characters>` and `log.warn({ mailId, kind, attempts }, 'mail not sent, will try again')`; otherwise `status = 'failed', body = '', last_error = …` and `log.error({ mailId, kind, attempts }, 'mail given up')`. No log line holds an address, a subject or a body.
- A mail is noted only after it is sent, so a server that stops between the send and the note sends that one mail once more, ten minutes after it was claimed: a mail may arrive twice, and is never lost unseen.
- `signUp` writes `queueMail(c, { kind: 'verify', accountId, to: input.email, ...verifyLetter(…) })` as the last statement of its transaction and sends nothing itself; `inviteMember` the same with `inviteLetter`, and no longer deletes anyone. Their routes call `deps.mail.nudge()` after the service resolves. The letters' words are those of the Messages table; the token and the link are made as today.
- `AppDeps` gains `mail: { nudge(): void; drain(): Promise<number> }`. The dev route `GET /api/dev/last-email` awaits `deps.mail.drain()` before it reads `sent`.
- `server/src/main.ts`: `const mail = new MailWorker({ pool, mailer, log })` before `buildApp`, given to it; `mail.start()` after `server.listen`; `stopOnSignals` gets `{ what: 'the mail', stop: () => mail.stop() }` among `others`.
- `server/test/harness.ts`: `Harness.mail` is a `MailWorker` over the harness's pool and mailer with the harness's clock (`HarnessOptions.now`), never started; `sentTo(email)` awaits `mail.drain()` and answers the newest mail in `mailer.sent` to that address, throwing `no mail for <email>` when there is none.
- Lock order: nothing here takes a design lock. A `core.mail` row is inserted after every other row its transaction takes and is locked by nobody but the worker's claim.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/mail-queue.test.ts
import { MAIL_WAITS, MailWorker, queueMail } from '../src/mail/queue.js';
import { SmtpRefused, type Mailer } from '../src/mail/mailer.js';
import { withTransaction } from '../src/db.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined, error: () => undefined };
const rows = async (h: Harness) => (await h.pool.query<{ kind: string; status: string; attempts: number; body: string; last_error: string | null }>(
  'select kind, status, attempts, body, last_error from core.mail order by id')).rows;
const signup = (h: Harness, email: string) => h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password: 'correct horse 1', accountName: 'Calaway Farms' } });
const letter = { kind: 'notice' as const, accountId: null, to: 'dana@example.com', subject: 'Hello', text: 'A line.' };

test('mail is written with its cause and sent only by the worker; a cause that is undone leaves no mail', async () => {
  const h = await makeHarness();
  expect((await signup(h, 'ben@example.com')).statusCode).toBe(201);
  expect(h.mailer.sent).toEqual([]);
  expect(await rows(h)).toMatchObject([{ kind: 'verify', status: 'queued', attempts: 0 }]);
  // The same address again is refused, and its transaction's mail goes with it.
  expect((await signup(h, 'ben@example.com')).statusCode).toBe(409);
  await expect(withTransaction(h.pool, async (c) => { await queueMail(c, letter); throw new Error('undone'); })).rejects.toThrow('undone');
  expect(await rows(h)).toHaveLength(1);
  expect(await h.mail.drain()).toBe(1);
  expect(h.mailer.sent).toMatchObject([{ to: 'ben@example.com', subject: 'Verify your email address' }]);
  expect(h.mailer.sent[0]!.text).toMatch(/^Welcome to Shortline\. Verify your email address to finish setting up Calaway Farms:\n\nhttp:\/\/localhost:5173\/verify\?token=\S+\n\nThis link works for 24 hours\.\n\n--\nShortline \(http:\/\/localhost:5173\) sent this to ben@example\.com because this address was used to sign up for Shortline\.$/);
  // Sent, the row keeps no link.
  expect(await rows(h)).toMatchObject([{ status: 'sent', attempts: 1, body: '' }]);
  expect(await h.mail.drain()).toBe(0);
});

test('a refused mail waits and is tried again after 1, 5 and 30 minutes, 2 and 6 hours, then is given up where the operator can see it', async () => {
  let now = new Date('2026-12-07T12:00:00Z');
  const h = await makeHarness();
  const worker = new MailWorker({ pool: h.pool, mailer: h.mailer, log: quiet, now: () => now });
  h.mailer.refusing.add('dana@example.com');
  await queueMail(h.pool, letter);
  const due = async () => (await h.pool.query<{ at: Date }>('select send_after as at from core.mail')).rows[0]!.at.getTime();
  for (const [i, wait] of MAIL_WAITS.entries()) {
    expect(await worker.drain()).toBe(0);
    expect(await rows(h)).toMatchObject([{ status: 'queued', attempts: i + 1 }]);
    expect(await due() - now.getTime()).toBe(wait * 1000);
    // A pass before it is due takes nothing.
    now = new Date(now.getTime() + wait * 1000 - 1);
    expect(await worker.drain()).toBe(0);
    expect((await rows(h))[0]!.attempts).toBe(i + 1);
    now = new Date(now.getTime() + 1);
  }
  expect(MAIL_WAITS).toEqual([60, 300, 1800, 7200, 21600]);
  expect(await worker.drain()).toBe(0);
  expect(await rows(h)).toMatchObject([{ status: 'failed', attempts: 6, body: '' }]);
  expect((await rows(h))[0]!.last_error).toEqual(expect.any(String));
  // Given up, it is not sent when the provider is back.
  h.mailer.refusing.clear();
  now = new Date(now.getTime() + 86_400_000);
  expect(await worker.drain()).toBe(0);
  expect(h.mailer.sent).toEqual([]);
});

test('an address the provider refuses for good is given up at once', async () => {
  const h = await makeHarness();
  const gone: Mailer = { send: async () => { throw new SmtpRefused('550 5.1.1 no such user', true); } };
  const worker = new MailWorker({ pool: h.pool, mailer: gone, log: quiet });
  await queueMail(h.pool, letter);
  expect(await worker.drain()).toBe(0);
  expect(await rows(h)).toMatchObject([{ status: 'failed', attempts: 1, last_error: '550 5.1.1 no such user' }]);
});

test('a mail left half sent by a server that stopped is sent again ten minutes later, once; two workers never send one mail', async () => {
  let now = new Date('2026-12-07T12:00:00Z');
  const h = await makeHarness();
  await queueMail(h.pool, letter);
  await h.pool.query("update core.mail set status = 'sending', claimed_at = $1, attempts = 1", [now]);
  const worker = new MailWorker({ pool: h.pool, mailer: h.mailer, log: quiet, now: () => now });
  now = new Date(now.getTime() + 599_000);
  expect(await worker.drain()).toBe(0);
  now = new Date(now.getTime() + 2_000);
  expect(await worker.drain()).toBe(1);
  for (let i = 0; i < 20; i += 1) await queueMail(h.pool, { ...letter, subject: `Mail ${i}` });
  const other = new MailWorker({ pool: h.pool, mailer: h.mailer, log: quiet, now: () => now });
  expect((await Promise.all([worker.drain(), other.drain()])).reduce((a, b) => a + b)).toBe(20);
  expect(h.mailer.sent.map((m) => m.subject).sort()).toEqual(['Hello', ...Array.from({ length: 20 }, (_, i) => `Mail ${i}`)].sort());
});

test('a line break in an address or a name is never queued; a subject is one line', async () => {
  const h = await makeHarness();
  await expect(queueMail(h.pool, { ...letter, to: 'dana@example.com\r\nBcc: x@example.com' })).rejects.toThrow('line break');
  await expect(queueMail(h.pool, { ...letter, fromName: 'Farm\nBcc: x@example.com' })).rejects.toThrow('line break');
  await queueMail(h.pool, { ...letter, subject: '  Overdue:\r\n leak  ' });
  expect((await h.pool.query('select subject from core.mail')).rows).toEqual([{ subject: 'Overdue: leak' }]);
});
```

```ts
// server/test/members.test.ts (replaces `a failed invitation email leaves nothing behind and the address can be invited again`)
test('an invitation is kept when its mail cannot be sent, and the mail is sent when the provider is back', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified('owner@example.com');
  h.mailer.refusing.add('sam@example.com');
  const invited = await h.app.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: owner.cookie }, payload: { email: 'sam@example.com' } });
  expect(invited.statusCode).toBe(201);
  expect(await h.mail.drain()).toBe(0);
  const members = await h.app.inject({ method: 'GET', url: '/api/account/members', headers: { cookie: owner.cookie } });
  expect(members.json().map((m: { email: string; pending: boolean }) => [m.email, m.pending])).toEqual([['owner@example.com', false], ['sam@example.com', true]]);
  h.mailer.refusing.clear();
  await h.pool.query('update core.mail set send_after = now()');
  expect((await h.sentTo('sam@example.com')).text).toContain('/accept-invite?token=');
});
```

```ts
// server/test/dev-route.test.ts (added)
test('the dev email route sends what is waiting before it answers', async () => {
  const h = await makeHarness();
  await h.app.inject({ method: 'POST', url: '/api/auth/signup', payload: { email: 'ben@example.com', password: 'correct horse 1', accountName: 'Farm' } });
  const res = await get(h, 'ben@example.com');
  expect([res.statusCode, (res.json() as { subject: string }).subject]).toEqual([200, 'Verify your email address']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- mail-queue.test`
Expected: FAIL, cannot find module `../src/mail/queue.js`.

- [ ] **Step 3: Write the migration, `queue.ts`, `letters.ts`, `SmtpRefused`; move the two mails into their transactions; `AppDeps.mail`, the dev route, `main.ts`, the harness; change the listed expectations**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: mail is written with its cause and sent by a worker that tries again and gives up in the open"
```

---

### Task 3 (S): The SMTP mailer

**Files:**
- Create: `server/src/mail/smtp.ts`, `server/test/smtp.test.ts`, `server/test/fakeSmtp.ts`, `server/test/fixtures/smtp/localhost.key`, `server/test/fixtures/smtp/localhost.crt`
- Modify: `server/src/config.ts` (`smtpUrl`, `mailFrom`), `server/src/main.ts` (the mailer is `SmtpMailer` when `SMTP_URL` is set, `ConsoleMailer` otherwise), `.env.example` (the two variables, commented out)
- Test: `server/test/smtp.test.ts`

**Interfaces:**
- Consumes: `Mailer`, `MailMessage`, `SmtpRefused` (Task 2); `node:net`, `node:tls`, `node:crypto` (`randomUUID`).
- Produces:

```ts
// server/src/config.ts — two keys added
export interface Config {
  // … as it is, and:
  /** Where mail is handed over (SMTP_URL): `smtp://user:password@host:587` starts in the clear and must be upgraded with STARTTLS; `smtps://user:password@host:465` is TLS from its first byte. Null: mail goes to the log (development). */
  smtpUrl: string | null;
  /** The address every mail is from (MAIL_FROM), such as `hello@example.com`. Required when SMTP_URL is set. */
  mailFrom: string | null;
}

// server/src/mail/smtp.ts
export interface SmtpOptions {
  host: string; port: number; secure: boolean; user: string | null; password: string | null;
  from: string;                 // the envelope sender and the From address
  helo: string;                 // the name this server gives: the host of PUBLIC_URL
  timeoutMs?: number;           // for each reply, 30,000 unless given
  ca?: string | Buffer;         // trusted in place of the system's authorities (tests)
  now?: () => Date;
}
/** Reads SMTP_URL. Throws for a scheme other than smtp or smtps, a missing host, or a user without a password; the error never repeats the URL. */
export function smtpOptions(url: string, from: string, publicUrl: string): SmtpOptions;
/** One mail as it is handed over: headers, a blank line, the text as base64 in lines of 76. Lines end CRLF. */
export function mimeMessage(msg: MailMessage, from: string, at: Date, id: string): string;
export class SmtpMailer implements Mailer {
  constructor(options: SmtpOptions);
  /** Hands one mail over on a connection of its own. Throws `SmtpRefused` for anything but the provider taking it. */
  send(msg: MailMessage): Promise<void>;
  /** Connects, upgrades and signs in, and sends nothing: what the operator's check runs (8b). */
  check(): Promise<void>;
}
```

- **The conversation**, each step waiting for its reply (a reply may be several lines, `250-…` then `250 …`; its code is the last line's):
  1. Connect (`tls.connect` when `secure`, `net.connect` otherwise); expect `220`.
  2. `EHLO <helo>`; expect `250`; keep the words it offers.
  3. Not `secure`: the offer must hold `STARTTLS`, or the mail is refused before anything else is said: `SmtpRefused('The mail server offers no STARTTLS, so nothing was sent in the clear', false)`. `STARTTLS`; expect `220`; the socket is wrapped with `tls.connect({ socket, servername: host, ca })`; `EHLO` again.
  4. With a user: `AUTH PLAIN <base64 of \0user\0password>` when the offer's `AUTH` line holds `PLAIN`, else `AUTH LOGIN` and the two base64 answers to its two `334`s; expect `235`. A server that offers neither is refused (`…offers no way to sign in that Shortline has`).
  5. `MAIL FROM:<from>`; expect `250`. `RCPT TO:<to>`; expect `250` or `251`. `DATA`; expect `354`. The message, then `.` on a line of its own; expect `250`. `QUIT`, and the socket is ended whatever it answers.
- A reply of `4xx` at any step is `SmtpRefused(<the reply's last line>, false)`; `5xx` to `RCPT TO` or to the message is `SmtpRefused(…, true)`; any other `5xx`, a certificate that does not verify, a connection that cannot be made or closes early, and a reply that does not come within `timeoutMs` are `SmtpRefused(…, false)`. The socket is destroyed on every failure. No error text holds the password or the mail's text.
- **`mimeMessage`**: `From: Shortline <from>` (the message's `fromName` in place of `Shortline` when it has one), `To: <to>`, `Subject:`, `Date:` (RFC 5322, UTC), `Message-ID: <id@domain of from>`, `MIME-Version: 1.0`, `Content-Type: text/plain; charset=utf-8`, `Content-Transfer-Encoding: base64`, `Auto-Submitted: auto-generated`. A name or subject with a character outside printable ASCII is written as encoded words (`=?UTF-8?B?…?=`), each at most 75 characters, folded with CRLF and a space; a name with `"` or `\` inside ASCII is quoted and escaped. A `to`, `from`, `fromName` or `subject` holding CR, LF or NUL, and a `to` that is not `local@domain` without spaces or angle brackets, throw before any connection is made. The body is base64, so no line of the text can end the message or be read as a command.
- `loadConfig`: `SMTP_URL` empty or absent is `smtpUrl: null`; when it is set, `MAIL_FROM` is required (`MAIL_FROM is required when SMTP_URL is set`) and both are checked by `smtpOptions` at start, so a server never starts with a URL it cannot read. `.env.example` gains, commented out, `# SMTP_URL=smtp://user:password@smtp.example.com:587` and `# MAIL_FROM=hello@example.com` with one line each saying what they are.
- The fixture pair is made once with `openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout localhost.key -out localhost.crt` and committed; a comment at the top of `server/test/fakeSmtp.ts` says so and that it protects nothing.
- `server/test/fakeSmtp.ts`: `fakeSmtp(opts: { secure?: boolean; offers?: string[]; replies?: Record<string, string>; silentAt?: string }): Promise<{ port: number; said: string[]; data: string | null; close(): Promise<void> }>`: a server on a port of its own that answers each command with the usual reply unless `replies` gives one for the command's first word, upgrades on `STARTTLS` with the fixture pair, records every line it was sent in `said` and the message in `data`, and stops answering at the command `silentAt` names.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/smtp.test.ts
import { readFileSync } from 'node:fs';
import { SmtpRefused } from '../src/mail/mailer.js';
import { SmtpMailer, mimeMessage, smtpOptions } from '../src/mail/smtp.js';
import { fakeSmtp } from './fakeSmtp.js';

const ca = readFileSync(new URL('./fixtures/smtp/localhost.crt', import.meta.url));
const mail = { to: 'dana@example.com', subject: 'Calaway Farms is paused', text: 'First line.\n.\nA line after a dot.\n' };
const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });
const server = async (opts: Parameters<typeof fakeSmtp>[0] = {}) => { const s = await fakeSmtp(opts); open.push(s); return s; };
const mailer = (port: number, over: Partial<Parameters<typeof smtpOptions>[0] extends never ? never : object> = {}) =>
  new SmtpMailer({ ...smtpOptions(`smtp://shortline:s3cret@localhost:${port}`, 'hello@shortline.test', 'https://app.shortline.test'), ca, ...over });
const bodyOf = (data: string) => Buffer.from(data.split('\r\n\r\n')[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8');

test('the URL says where and how; one that cannot be read says so without repeating itself', () => {
  expect(smtpOptions('smtp://u%40x:p%3Aw@mail.example.com', 'hello@example.com', 'https://app.example.com/'))
    .toMatchObject({ host: 'mail.example.com', port: 587, secure: false, user: 'u@x', password: 'p:w', from: 'hello@example.com', helo: 'app.example.com' });
  expect(smtpOptions('smtps://mail.example.com', 'hello@example.com', 'https://app.example.com')).toMatchObject({ port: 465, secure: true, user: null, password: null });
  for (const bad of ['http://mail.example.com', 'smtp://', 'smtp://user@mail.example.com', 'not a url']) {
    expect(() => smtpOptions(bad, 'hello@example.com', 'https://app.example.com')).toThrow(/^SMTP_URL /);
  }
  expect(() => smtpOptions('smtp://user:hunter2@', 'hello@example.com', 'https://app.example.com')).not.toThrow(/hunter2/);
});

test('a mail is handed over under STARTTLS after signing in: what the server was told, line by line', async () => {
  const s = await server();
  await mailer(s.port).send(mail);
  expect(s.said).toEqual(['EHLO app.shortline.test', 'STARTTLS', 'EHLO app.shortline.test', `AUTH PLAIN ${Buffer.from('\0shortline\0s3cret').toString('base64')}`,
    'MAIL FROM:<hello@shortline.test>', 'RCPT TO:<dana@example.com>', 'DATA', 'QUIT']);
  expect(s.data).toMatch(/^From: Shortline <hello@shortline\.test>\r\nTo: dana@example\.com\r\nSubject: Calaway Farms is paused\r\nDate: .+ \+0000\r\nMessage-ID: <[0-9a-f-]{36}@shortline\.test>\r\n/);
  expect(s.data).toContain('Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\nAuto-Submitted: auto-generated\r\n\r\n');
  // The text arrives whole, a line that is only a dot included.
  expect(bodyOf(s.data!)).toBe(mail.text);
});

test('smtps is TLS from the first byte, and LOGIN is used where PLAIN is not offered', async () => {
  const s = await server({ secure: true, offers: ['AUTH LOGIN'] });
  await new SmtpMailer({ ...smtpOptions(`smtps://shortline:s3cret@localhost:${s.port}`, 'hello@shortline.test', 'https://app.shortline.test'), ca }).send(mail);
  expect(s.said.slice(0, 4)).toEqual(['EHLO app.shortline.test', 'AUTH LOGIN', Buffer.from('shortline').toString('base64'), Buffer.from('s3cret').toString('base64')]);
  expect(s.said).not.toContain('STARTTLS');
});

test('a server that offers no STARTTLS is told neither the password nor the mail', async () => {
  const s = await server({ offers: ['AUTH PLAIN'] });
  await expect(mailer(s.port).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false, reply: 'The mail server offers no STARTTLS, so nothing was sent in the clear' });
  expect(s.said).toEqual(['EHLO app.shortline.test']);
});

test('a refusal for now can be tried again; an address refused for good cannot; no error holds the password', async () => {
  const busy = await server({ replies: { MAIL: '451 4.3.2 try again later' } });
  const err = await mailer(busy.port).send(mail).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(SmtpRefused);
  expect(err).toMatchObject({ permanent: false, reply: '451 4.3.2 try again later' });
  const gone = await server({ replies: { RCPT: '550 5.1.1 no such user' } });
  await expect(mailer(gone.port).send(mail)).rejects.toMatchObject({ permanent: true, reply: '550 5.1.1 no such user' });
  const locked = await server({ replies: { AUTH: '535 5.7.8 bad credentials' } });
  const refused = (await mailer(locked.port).send(mail).catch((e: unknown) => e)) as SmtpRefused;
  expect([refused.permanent, refused.message.includes('s3cret'), String(refused.stack).includes('s3cret')]).toEqual([false, false, false]);
  // A certificate nobody vouches for is not talked to.
  const s = await server();
  await expect(new SmtpMailer(smtpOptions(`smtp://shortline:s3cret@localhost:${s.port}`, 'hello@shortline.test', 'https://app.shortline.test')).send(mail)).rejects.toBeInstanceOf(SmtpRefused);
  expect(s.said).not.toContain('MAIL FROM:<hello@shortline.test>');
});

test('an address or a subject with a line break is never sent, and no connection is made for it', async () => {
  const s = await server();
  for (const bad of [{ ...mail, to: 'dana@example.com\r\nRCPT TO:<x@example.com>' }, { ...mail, subject: 'Hi\r\nBcc: x@example.com' }, { ...mail, fromName: 'Farm\nX: 1' }, { ...mail, to: 'no address' },
    { ...mail, to: 'a@b.com> <x@y.com' }]) {
    await expect(mailer(s.port).send(bad)).rejects.toThrow();
  }
  expect(s.said).toEqual([]);
});

test('a name and a subject beyond ASCII are written as encoded words; the message is one the mail standards read', () => {
  const at = new Date('2026-12-07T15:04:05Z');
  const m = mimeMessage({ to: 'dana@example.com', subject: `Überfällig: ${'é'.repeat(80)}`, text: 'ä', fromName: 'Calaway Farms "North" Ünit' }, 'hello@shortline.test', at, 'id-1');
  const head = m.split('\r\n\r\n')[0]!;
  expect(head.split('\r\n').every((line) => line.length <= 78 && /^[\x20-\x7e]*$/.test(line))).toBe(true);
  const unfolded = head.replace(/\r\n /g, ' ');
  const decoded = (name: string) => [...unfolded.split('\r\n').find((l) => l.startsWith(`${name}: `))!.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((w) => Buffer.from(w[1]!, 'base64').toString('utf8')).join('');
  expect(decoded('Subject')).toBe(`Überfällig: ${'é'.repeat(80)}`);
  expect(decoded('From')).toBe('Calaway Farms "North" Ünit');
  expect(head).toContain('Date: Mon, 07 Dec 2026 15:04:05 +0000');
  expect(head).toContain('Message-ID: <id-1@shortline.test>');
  expect(m.endsWith('\r\n')).toBe(true);
  expect(mimeMessage({ to: 'dana@example.com', subject: 'Plain', text: 'x'.repeat(200) }, 'hello@shortline.test', at, 'id-2').split('\r\n\r\n')[1]!.split('\r\n').every((l) => l.length <= 76)).toBe(true);
});

// One of the few tests that waits on a clock: the mailer's own time limit, set to a tenth of a second.
test('a server that stops answering is given up on, and the wait is the time limit', async () => {
  const s = await server({ silentAt: 'DATA' });
  const started = Date.now();
  await expect(mailer(s.port, { timeoutMs: 100 }).send(mail)).rejects.toMatchObject({ name: 'SmtpRefused', permanent: false });
  expect(Date.now() - started).toBeLessThan(5_000);
});

test('check signs in and sends nothing', async () => {
  const s = await server();
  await mailer(s.port).check();
  expect(s.said.at(-1)).toBe('QUIT');
  expect(s.said.some((l) => l.startsWith('MAIL FROM'))).toBe(false);
});
```

(`mailer`'s second parameter is typed `Partial<SmtpOptions>` in the file; the conditional type above stands for it only so this listing needs no extra import.)

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- smtp.test`
Expected: FAIL, cannot find module `../src/mail/smtp.js`.

- [ ] **Step 3: Write `smtp.ts`, the fake server and its fixture pair, the two config keys, the mailer's choice in `main.ts`, `.env.example`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: an SMTP mailer of our own, configured by one URL, that never sends in the clear"
```

---

### Task 4 (S): The account's billing row and an exact count of records

**Files:**
- Create: `server/migrations/021_billing.sql`, `server/src/billing/counts.ts`, `server/test/counts.test.ts`
- Modify: `server/src/records/store.ts` (`writeAndRead` takes a last step; `create`, `createFor`, `BulkAdd.add`, `delete`, `deleteUnchanged`), `server/src/schema/service.ts` (`dropTableInTransaction`; the lock-order comment), `server/src/auth/service.ts` (`signUp` inserts the billing row), `server/src/main.ts` (accounts never counted are counted before the server listens)
- Modify (expectations change): `server/test/migrate.test.ts`, in `migrations create the core tables and are safe to rerun` the list gains `'billing'`, `'billing_notices'`, `'payment_events'` and `'standin'` in their alphabetical places.
- Test: `server/test/counts.test.ts`, `server/test/migrate.test.ts` (one test added)

**Interfaces:**
- Consumes: `planOf`, `TRIAL_PLAN`, `TRIAL_DAYS`, `capLevel`; `Db`, `withTransaction`, `inTransaction` (stage 7); `qualified`, `schemaName`, `tableName`; `storeError`; `deleteRecordFiles`.
- How records are added and deleted today, each quoted so it can be found: `create` builds one `insert into ${qualified(ctx.accountId, table.id)} (${cols.join(', ')}) values (${vals.join(', ')}) returning id::text as id` and runs it through `writeAndRead`, whose transaction is `const written = await write(c); if (!written) return undefined;` and then the read-back; `delete` runs `delete from ${qualified(ctx.accountId, table.id)} where …` in a transaction only when the table has an attachment field (`? await withTransaction(this.pool, async (c) => {`) and on the pool otherwise; `dropTableInTransaction` runs `drop table if exists ${qualified(accountId, tableId)}${opts.cascade ? ' cascade' : ''}`. Stage 6 adds `createFor` (a `create` whose transaction's last statement is `watch.noteEffect`) and stage 7 `BulkAdd.add` (one `insert … select … from unnest(…)` on the caller's client) and `deleteUnchanged`. Nothing counts records anywhere.
- Produces:

```sql
-- server/migrations/021_billing.sql
create table core.billing (
  account_id uuid primary key references core.accounts on delete cascade,
  plan text not null default 'starter',
  state text not null default 'trial' check (state in ('trial', 'active', 'past_due', 'paused', 'comp')),
  paused_why text check (paused_why in ('trial', 'unpaid', 'ended', 'operator')),
  record_count bigint not null default 0 check (record_count >= 0),
  record_cap integer check (record_cap >= 0),          -- this account's own cap in place of its plan's; null: the plan's
  cap_level smallint not null default 0 check (cap_level in (0, 80, 95, 100)),   -- the highest threshold of this climb the owner was emailed for
  trial_ends_at timestamptz,
  past_due_since timestamptz,
  paid_through timestamptz,                            -- the end of the time paid for: the next payment, or a stopped plan's last moment
  ends boolean not null default false,                 -- the plan stops at paid_through
  customer_id text, subscription_id text,              -- the payment provider's names for this account and its plan
  checkout_id text, checkout_at timestamptz,           -- payment details being added, not yet confirmed
  recounted_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((state = 'paused') = (paused_why is not null)));
create unique index on core.billing (customer_id) where customer_id is not null;
create unique index on core.billing (subscription_id) where subscription_id is not null;
create index on core.billing (state);
-- Every account already here starts its trial now. Their records are counted by the server before it first listens.
insert into core.billing (account_id, trial_ends_at) select id, now() + interval '30 days' from core.accounts;
create table core.billing_notices (               -- a reminder sent once: (account, what, of which occasion)
  account_id uuid not null references core.accounts on delete cascade,
  kind text not null, key text not null, sent_at timestamptz not null default now(),
  primary key (account_id, kind, key));
create table core.payment_events (                -- what the payment provider told us, each once
  id text primary key, type text not null,
  subscription_id text, checkout_id text,
  received_at timestamptz not null default now(), applied_at timestamptz, note text);
create index on core.payment_events (received_at) where applied_at is null;
create table core.standin (                       -- the stand-in provider's own records; empty on a real server
  id text primary key, kind text not null check (kind in ('checkout', 'subscription', 'portal')),
  account_id uuid references core.accounts on delete cascade, body jsonb not null,
  created_at timestamptz not null default now());
```

```ts
// server/src/billing/counts.ts
/** Who an add is counted for: the account, and whether its refusal is worded for the owner. */
export interface Counter { accountId: string; userId: string; isOwner: boolean }
export const counterOf = (ctx: AccessContext): Counter => ({ accountId: ctx.accountId, userId: ctx.userId, isOwner: ctx.role === 'owner' });
/** The cap of a billing row: its own when it has one, else its plan's. */
export const capOf = (row: { plan: string; record_cap: number | null }): number;
/**
 * Counts `n` records added in `c`'s transaction, as that transaction's last statement before it commits: the account's
 * billing row is taken, and the count is raised by `n`. Task 5 makes it refuse when there is no room.
 */
export async function reserve(c: PoolClient, who: Counter, n: number): Promise<void>;
/** Gives back `n` records deleted in `c`'s transaction. The count never goes below none. */
export async function release(c: PoolClient, accountId: string, n: number): Promise<void>;
/** The account's count, cap and room, read without taking anything. */
export async function roomOf(q: Queryable, accountId: string): Promise<{ records: number; cap: number; room: number }>;
/**
 * Counts every record of every table of the account under one snapshot and applies the difference to the kept count.
 * Answers what it counted and the difference it applied; null when a table went while it counted (the next recount does it).
 */
export async function recount(pool: Pool, accountId: string, log: StoreLog, now?: () => Date): Promise<{ counted: number; drift: number } | null>;
/** Recounts every account whose count was never taken. Called once by `main.ts` after the migrations. */
export async function recountMissing(pool: Pool, log: StoreLog): Promise<number>;
```

- **`reserve`** is two statements on `c`, which must be inside a transaction (`inTransaction(c)`, else it throws): `select plan, record_cap, record_count::text as records, cap_level, state from core.billing where account_id = $1 for no key update`, then `update core.billing set record_count = record_count + $2, updated_at = now() where account_id = $1`. An account with no billing row (none can be made without one after this task) throws `notFound()`. `n` of 0 does nothing.
- **`release`** is `update core.billing set record_count = greatest(record_count - $2, 0), updated_at = now() where account_id = $1` (Task 5 makes it lower `cap_level` too).
- **The store.** `writeAndRead` gains a last parameter, `last?: (c: PoolClient) => Promise<void>`, run after the read-back and before the commit; `create` passes `(c) => reserve(c, counterOf(ctx), 1)`. `createFor` calls `reserve` after `watch.noteEffect`, and not at all when the record was `already` there. `BulkAdd.add` calls `reserve(client, counterOf(ctx), made.length)` after its insert. `delete` always runs in a transaction now: the delete, the files when the table has an attachment field, then `release(c, ctx.accountId, count)` when `count` is not 0. `deleteUnchanged` calls `release` in its transaction when it deleted. `update` and `changeFor` count nothing.
- **`dropTableInTransaction`**, before its `drop`: when `select to_regclass($1) is not null as there` (with `$1` the text `"<schema>"."<table>"` from `qualified`) says the record table is there, `lock table <qualified> in access exclusive mode`, `select count(*)::text as n from <qualified>`, the `drop`, and `release(client, accountId, n)`. The lock is the one the `drop` would take; taken first, no add can commit between the count and the drop. `deleteTable` and `deleteApp` need no change of their own.
- **`recount`**: on one client, `begin isolation level repeatable read read only`; the kept count (`select record_count::text from core.billing where account_id = $1`); the account's tables (`select t.id from core.tables t join core.apps a on a.id = t.app_id where a.account_id = $1`); `select count(*)::text as n from <qualified>` for each; `commit`. A count and its record commit together, so in one snapshot the kept count equals the sum unless it has drifted; the difference is then applied as a difference, `update core.billing set record_count = greatest(record_count + $2, 0), recounted_at = $3 where account_id = $1`, which is right whatever was added or deleted meanwhile. A table gone while it counted (`42P01`) rolls back and answers null. A difference that is not 0 is logged: `log.warn({ pgCode: '', pgMessage: 'account <id>: kept <kept>, counted <counted>' }, 'record count corrected')`.
- `signUp` inserts, after the account's row and in the same transaction, `insert into core.billing (account_id, plan, trial_ends_at) values ($1, $2, now() + make_interval(days => $3))` with `TRIAL_PLAN` and `TRIAL_DAYS`.
- `main.ts`, after `runMigrations(startup)` and before `startup.end()`: `await recountMissing(startup, …)`, which recounts each account `where recounted_at is null`, so an account that existed before this stage has its true count before any request can add to it.
- Lock order: the billing row is taken after everything else a record write or a design change takes, and nothing but a `core.billing_notices` or `core.mail` row is taken after it (Task 5). The comment at the top of `server/src/schema/service.ts` gains: `The account's core.billing row is the last row any call takes: a record write reaches it once its record, its automations' rows and its effect row are written, and a table or app delete once everything it drops is dropped (dropTableInTransaction). No call takes a billing row and then an app, table, form, field, report, role, member, home, automation or record row.`

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/counts.test.ts
import { randomUUID } from 'node:crypto';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { recount, roomOf } from '../src/billing/counts.js';
import { withTransaction } from '../src/db.js';
import { RecordStore } from '../src/records/store.js';
import { getTable } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const quiet = { warn: () => undefined };
type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => Promise<{ statusCode: number; json(): any }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const kept = async (h: Harness, accountId: string) => Number((await h.pool.query<{ n: string }>('select record_count::text as n from core.billing where account_id = $1', [accountId])).rows[0]!.n);
/** Every record of every table of the account, counted afresh. */
async function counted(h: Harness, accountId: string): Promise<number> {
  const tables = await h.pool.query<{ id: string }>('select t.id from core.tables t join core.apps a on a.id = t.app_id where a.account_id = $1', [accountId]);
  let n = 0;
  for (const t of tables.rows) n += Number((await h.pool.query<{ n: string }>(`select count(*)::text as n from ${qualified(accountId, t.id)}`)).rows[0]!.n);
  return n;
}
const expectExact = async (h: Harness, accountId: string, n: number) => expect([await kept(h, accountId), await counted(h, accountId)]).toEqual([n, n]);
/** An app with Machines (Name) and Jobs (Title, required; Machine, a link to Machines). */
async function shop(h: Harness) {
  const o = await h.signUpVerified('owner@example.com');
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const machines = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  const jobs = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Jobs' })).json().id as string;
  const name = (await call('POST', `/api/tables/${machines}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const title = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Title', type: 'text', required: true })).json().id as string;
  const machine = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Machine', type: 'link', config: { targetTableId: machines } })).json().id as string;
  return { o, call, appId, machines, jobs, name, title, machine };
}

test('a new account has a billing row: a trial of 30 days on the Starter plan, with no records', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const { rows } = await h.pool.query(`select plan, state, record_count::text as records, record_cap, cap_level,
    round(extract(epoch from trial_ends_at - now()) / 86400) as days, customer_id from core.billing where account_id = $1`, [o.accountId]);
  expect(rows).toEqual([{ plan: 'starter', state: 'trial', records: '0', record_cap: null, cap_level: 0, days: '30', customer_id: null }]);
  expect(await roomOf(h.pool, o.accountId)).toEqual({ records: 0, cap: 5000, room: 5000 });
});

test('the count is exact after every kind of write', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  const id = s.o.accountId;
  const jd = (await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: 'JD 8245R' } })).json();
  const add = (title: unknown, machine: string | null = jd.id) => s.call('POST', `/api/tables/${s.jobs}/records`, { values: { [s.title]: title, [s.machine]: machine } });
  const [a, b] = [(await add('Leak')).json(), (await add('Filter')).json()];
  await expectExact(h, id, 3);
  // A change adds nothing; a save refused for a value, and one undone by its link's record being gone, add nothing.
  expect((await s.call('PATCH', `/api/tables/${s.jobs}/records/${a.id}`, { version: a.version, values: { [s.title]: 'Hydraulic leak' } })).statusCode).toBe(200);
  expect((await add('')).statusCode).toBe(422);
  expect((await add('Ghost', '999999')).statusCode).toBe(422);
  await expectExact(h, id, 3);
  // A record others link to is not deleted; one that is deleted is given back.
  expect((await s.call('DELETE', `/api/tables/${s.machines}/records/${jd.id}`)).statusCode).toBe(409);
  expect((await s.call('DELETE', `/api/tables/${s.jobs}/records/${b.id}`)).statusCode).toBe(204);
  expect((await s.call('DELETE', `/api/tables/${s.jobs}/records/${b.id}`)).statusCode).toBe(404);
  await expectExact(h, id, 2);
  // Many at once, kept and undone; and a record taken away only if it is unchanged.
  const store = new RecordStore(h.pool, authorize);
  const ctx = await resolveAppContext(h.pool, { userId: s.o.userId, email: 'owner@example.com', accountId: id, accountName: 'Test Farm', isOwner: true }, s.appId);
  const jobs = (await getTable(h.pool, s.jobs))!;
  const bulk = await store.bulkAdd(ctx, jobs);
  const five = Array.from({ length: 5 }, (_, i) => ({ [s.title]: `Job ${i}` }));
  const made = await withTransaction(h.pool, (c) => bulk.add(c, five));
  await expect(withTransaction(h.pool, async (c) => { await bulk.add(c, five); throw new Error('undone'); })).rejects.toThrow('undone');
  await expectExact(h, id, 7);
  expect(await store.deleteUnchanged(ctx, jobs, made[0]!, 1)).toBe('deleted');
  expect(await store.deleteUnchanged(ctx, jobs, made[0]!, 1)).toBe('gone');
  expect(await store.deleteUnchanged(ctx, jobs, a.id, 1)).toBe('changed');
  await expectExact(h, id, 6);
  // A table and an app give their records back when they are dropped; another account's count never moves.
  const other = await h.signUpVerified('other@example.com');
  expect((await s.call('DELETE', `/api/tables/${s.jobs}`)).statusCode).toBe(204);
  await expectExact(h, id, 1);
  expect((await s.call('DELETE', `/api/apps/${s.appId}`)).statusCode).toBe(204);
  await expectExact(h, id, 0);
  expect(await kept(h, other.accountId)).toBe(0);
});

test('an add and a delete at the same moment keep the count exact, 20 times', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  let last = (await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: 'M0' } })).json();
  for (let round = 1; round <= 20; round += 1) {
    const [made, gone] = await Promise.all([
      s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: `M${round}` } }),
      s.call('DELETE', `/api/tables/${s.machines}/records/${last.id}`),
    ]);
    expect([made.statusCode, gone.statusCode]).toEqual([201, 204]);
    last = made.json();
    await expectExact(h, s.o.accountId, 1);
  }
});

test('a recount corrects a count that drifted and says by how much; one that is right is left as it is', async () => {
  const h = await makeHarness();
  const s = await shop(h);
  for (const n of ['A', 'B', 'C']) await s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: n } });
  const said: string[] = [];
  const log = { warn: (d: { pgMessage: string }, m: string) => { said.push(`${m}: ${d.pgMessage}`); } };
  expect(await recount(h.pool, s.o.accountId, log)).toEqual({ counted: 3, drift: 0 });
  expect(said).toEqual([]);
  await h.pool.query('update core.billing set record_count = 99 where account_id = $1', [s.o.accountId]);
  expect(await recount(h.pool, s.o.accountId, log)).toEqual({ counted: 3, drift: -96 });
  expect(said).toEqual([`record count corrected: account ${s.o.accountId}: kept 99, counted 3`]);
  await expectExact(h, s.o.accountId, 3);
  expect((await h.pool.query('select recounted_at is not null as done from core.billing where account_id = $1', [s.o.accountId])).rows).toEqual([{ done: true }]);
  // Records added while it counts are neither lost nor counted twice.
  await h.pool.query('update core.billing set record_count = 1 where account_id = $1', [s.o.accountId]);
  await Promise.all([recount(h.pool, s.o.accountId, quiet),
    ...Array.from({ length: 12 }, (_, i) => s.call('POST', `/api/tables/${s.machines}/records`, { values: { [s.name]: `N${i}` } }))]);
  await expectExact(h, s.o.accountId, 15);
  expect(await recount(h.pool, randomUUID(), quiet)).toBeNull();
});
```

```ts
// server/test/migrate.test.ts (added)
test('021 gives every account a billing row that starts a trial, and holds a paused account to a reason', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  expect((await h.pool.query('select count(*)::int as n from core.billing')).rows).toEqual([{ n: 1 }]);
  await expect(h.pool.query("update core.billing set state = 'paused' where account_id = $1", [o.accountId])).rejects.toMatchObject({ code: '23514' });
  await h.pool.query("update core.billing set state = 'paused', paused_why = 'trial' where account_id = $1", [o.accountId]);
  await expect(h.pool.query('update core.billing set record_count = -1')).rejects.toMatchObject({ code: '23514' });
  await h.pool.query('delete from core.accounts where id = $1', [o.accountId]);
  expect((await h.pool.query('select count(*)::int as n from core.billing')).rows).toEqual([{ n: 0 }]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- counts.test`
Expected: FAIL, cannot find module `../src/billing/counts.js`.

- [ ] **Step 3: Write the migration and `counts.ts`; count in the store's adds and deletes and in `dropTableInTransaction`; the billing row at sign-up; `recountMissing` in `main.ts`; the lock-order comment; `migrate.test.ts`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. No other existing expectation changes: nothing is refused yet, and a count of its own changes no answer.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: every account has a billing row, and its records are counted in the transaction that adds or deletes them"
```

---

### Task 5 (S): The cap: an add refused, an import refused whole, the thresholds and their emails, a person's standing

**Files:**
- Create: `server/src/billing/standing.ts`, `server/src/billing/routes.ts`, `server/test/cap.test.ts`, `server/test/standing.test.ts`
- Modify: `server/src/billing/counts.ts` (`reserve` refuses and notes a threshold; `release` lowers it; `CapReached`), `server/src/mail/letters.ts` (`capLetter`), `server/src/import/service.ts` (`checkImport` answers `room`; `runImport` refuses a file that does not fit), `server/src/apps/routes.ts` (`POST /api/apps` with a template answers the cap's words), `server/src/app.ts` (`registerBillingRoutes`)
- Test: `server/test/cap.test.ts`, `server/test/standing.test.ts`; `server/test/import-run.test.ts` and `server/test/automation-writes.test.ts` (stages 7 and 6) each gain one test and change no expectation

**Interfaces:**
- Consumes: Task 4 (`reserve`, `release`, `roomOf`, `capOf`, `Counter`); Task 2 (`queueMail`, `whyLine`); `capLevel`, `capRefusal`, `importFitsText`, `nextPlan`, `planOf`; `personNameSql` (stage 5); `checkImport` and `runImport` (stage 7); `applyTemplate` (stage 7); `buildFarm` (stage 6).
- Produces:

```ts
// server/src/billing/counts.ts
/** An add the account has no room for: `forbidden`, worded for whoever tried. `room` is how many records would still fit. */
export class CapReached extends AppError { readonly records: number; readonly cap: number; readonly room: number }
// server/src/billing/standing.ts
/** What `me` is told about their account: one statement. */
export async function standingOf(q: Queryable, me: Me, now?: () => Date): Promise<Standing>;
// server/src/billing/routes.ts
export interface BillingRouteDeps { pool: Pool; config: Config; mail: { nudge(): void } }
export function registerBillingRoutes(app: FastifyInstance, deps: BillingRouteDeps): void;
// server/src/mail/letters.ts
export function capLetter(a: { publicUrl: string; to: string; accountName: string; plan: PlanId; records: number; cap: number; level: 80 | 95 | 100 }): Letter;
```

- **`reserve`**, after its `select … for no key update` and before its `update`: with `cap = capOf(row)` and `after = records + n`, when `after > cap` it throws `CapReached` and writes nothing. The words are `capRefusal({ records, cap, adding: n }, who)`; for anyone but the owner the owner's name is read then, and only then, on the same client (`select ${personNameSql('u')} as name from core.users u where u.account_id = $1 and u.is_owner`). Otherwise the `update` also sets `cap_level` to the higher of the row's and the level `after` reaches (0 below 80%, then 80, 95, 100, by `capLevel`), and when that is higher than the row's it queues one `capLetter` for the new level to the owner's address (`select email::text, … from core.users where account_id = $1 and is_owner`, the account's name and plan read with it) in the same transaction: `queueMail(c, { kind: 'cap', accountId, to, ...capLetter(…) })`. So a count that jumps over two thresholds at once sends the higher one's letter only, and an add by an App admin or an automation emails the owner.
- **`release`** becomes the same two statements: the row `for no key update`, then `record_count = greatest(record_count - n, 0)` and `cap_level` set to the lower of the row's and the level the new count is at. So a threshold's letter is sent again only after the count has fallen below it and risen back.
- An account that is `paused` is refused by the gate before any add reaches `reserve` (Task 8); `reserve` itself does not read `state`.
- The store needs no change: `CapReached` is an `AppError` thrown inside the write's transaction, which rolls it back, and `storeError` returns an `AppError` as it is. A refused add leaves nothing written; its record number is skipped, as after any save that failed.
- **`standingOf`**: `select b.state, b.plan, b.record_cap, b.record_count::text as records, b.trial_ends_at, b.past_due_since, a.time_zone, (select ${personNameSql('o')} from core.users o where o.account_id = a.id and o.is_owner) as owner, exists (select 1 from core.app_admins d join core.apps p on p.id = d.app_id where d.user_id = $2 and p.account_id = a.id) as admin from core.accounts a join core.billing b on b.account_id = a.id where a.id = $1`. `usage` is given to the owner and to an App admin of any app; `trialDaysLeft` (`daysLeft(trial_ends_at, now())`) to the owner in a trial; `payBy` to the owner while `past_due`: the day, in the account's time zone, of `past_due_since + GRACE_DAYS` days.
- **Routes** (`server/src/billing/routes.ts`): `GET /api/account/standing` behind `app.requireUser`, answering `standingOf(pool, req.me)` under `plainly(app.log, 'read', …, BILLING_WORDS)` (`BILLING_WORDS: PlainWords = { source: 'billing', refused: () => new AppError('invalid', 'Some fields need attention') }`). With `config.devMode`: `PUT /api/dev/billing/:accountId` with `{ cap }`, a whole number from 0 to 10,000,000 or null (anything else `invalid`, `That request could not be read`; an id that is no account's `not_found`), which sets `record_cap` and answers 204.
- **Imports.** `checkImport`, once it has its count of ready lines: `const { room } = await roomOf(pool, ctx.accountId)`; when `ready > room` the stored and answered check carries `room`. `runImport`, as its step 2 ends and before its read slot: `roomOf` again, and when `ready > room` it throws `forbidden` with `importFitsText({ ready, room, records, cap }, who)` (the owner's name read as `reserve` reads it). Inside its transaction a `CapReached` from a batch (another add took the room meanwhile) is caught outside the transaction, which has rolled everything back, and answered the same way from a fresh `roomOf`. Either way nothing was added, no table was made, and the import is still `checked`.
- **Templates.** `POST /api/apps` with a `template` whose example records do not fit answers the `CapReached` that `applyTemplate`'s `bulkAdd` threw: 403, `capRefusal` for the number of that batch, and no app, table or record was made (the design transaction rolled back). An empty app can always be made: a design change is never refused for the cap.
- **Automations** need no change: an `add` action at the cap throws `CapReached` inside `createFor`, and the run's outcome for that action is `failed` with the refusal's words (the automation's context is not the owner's, so they name the owner).
- Lock order: after the billing row, a `core.mail` row; nothing else.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/cap.test.ts
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object) => Promise<{ statusCode: number; json(): any }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const setCap = (h: Harness, accountId: string, cap: number | null) => h.pool.query('update core.billing set record_cap = $2 where account_id = $1', [accountId, cap]);
const capMail = async (h: Harness) => { await h.mail.drain(); return h.mailer.sent.filter((m) => /has used/.test(m.subject)).map((m) => [m.to, m.subject]); };
const FULL = 'This account has used all 3 of its records, so this one was not added. Delete records you no longer need, ';

/** An account named Calaway Farms whose owner is Dana Reyes, an app Shop with a table Machines (Name), and an App admin. */
async function farm(h: Harness) {
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [o.userId]);
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  const name = (await call('POST', `/api/tables/${table}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const admin = await h.invitedMember(o.cookie, 'sam@example.com');
  await addAdmin(h.pool, appId, admin.userId);
  const add = (who: Call, n: string) => who('POST', `/api/tables/${table}/records`, { values: { [name]: n } });
  return { o, call, appId, table, name, admin: as(h, admin.cookie), add };
}

test('an add at the cap is refused in words, for the owner and for anyone else, and nothing but adding is', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 3);
  const made = [];
  for (const n of ['A', 'B', 'C']) made.push((await f.add(f.call, n)).json());
  const mine = await f.add(f.call, 'D');
  expect([mine.statusCode, mine.json()]).toEqual([403, { error: { code: 'forbidden', message: `${FULL}or move up a plan on the Account page.` } }]);
  expect((await f.add(f.admin, 'D')).json().error.message).toBe(`${FULL}or ask Dana Reyes, the account's owner, to move up a plan.`);
  // Reading, changing and deleting go on; so does every design change.
  expect((await f.call('GET', `/api/tables/${f.table}/records`)).json().items).toHaveLength(3);
  expect((await f.call('PATCH', `/api/tables/${f.table}/records/${made[0].id}`, { version: 1, values: { [f.name]: 'A2' } })).statusCode).toBe(200);
  expect((await f.call('POST', `/api/tables/${f.table}/fields`, { name: 'Year', type: 'number' })).statusCode).toBe(201);
  expect((await f.call('POST', `/api/apps/${f.appId}/tables`, { name: 'Jobs' })).statusCode).toBe(201);
  // A record deleted, or a larger cap, makes room at once.
  expect((await f.call('DELETE', `/api/tables/${f.table}/records/${made[1].id}`)).statusCode).toBe(204);
  expect((await f.add(f.admin, 'D')).statusCode).toBe(201);
  expect((await f.add(f.call, 'E')).statusCode).toBe(403);
  await setCap(h, f.o.accountId, 4);
  expect((await f.add(f.call, 'E')).statusCode).toBe(201);
  expect((await h.pool.query('select record_count::int as n from core.billing where account_id = $1', [f.o.accountId])).rows).toEqual([{ n: 4 }]);
});

test('two adds at the last free record: one is refused, 20 times', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  for (let round = 1; round <= 20; round += 1) {
    await setCap(h, f.o.accountId, round);
    const both = await Promise.all([f.add(f.call, `x${round}`), f.add(f.admin, `y${round}`)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 403]);
  }
  expect((await f.call('GET', `/api/tables/${f.table}/records?limit=100`)).json().items).toHaveLength(20);
});

test('one email at each threshold of a climb, to the owner, and again only after the count fell below it and rose back', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 20);
  const ids: string[] = [];
  const addN = async (n: number, who = f.call) => { for (let i = 0; i < n; i += 1) ids.push((await f.add(who, `m${ids.length}`)).json().id); };
  const drop = async (n: number) => { for (let i = 0; i < n; i += 1) await f.call('DELETE', `/api/tables/${f.table}/records/${ids.pop()}`); };
  await addN(15);
  expect(await capMail(h)).toEqual([]);
  await addN(1, f.admin);                                    // 16 of 20: 80%, and the owner is told though an admin added it
  expect(await capMail(h)).toEqual([['dana@example.com', 'Calaway Farms has used 80% of its records']]);
  await addN(2);                                             // 18: nothing new
  await addN(1);                                             // 19: 95%
  await addN(1);                                             // 20: all of them
  expect((await capMail(h)).map((m) => m[1])).toEqual(['Calaway Farms has used 80% of its records', 'Calaway Farms has used 95% of its records', 'Calaway Farms has used all of its records']);
  const last = h.mailer.sent.at(-1)!.text;
  expect(last).toMatch(/^Calaway Farms has used all 20 records its Starter plan holds, so new records can't be added now\. Everything already there can still be read, changed, exported and printed\.\n\nTo add records again, delete records you no longer need or move up a plan: http:\/\/localhost:5173\/account\n\nThe next plan up, Farm, holds 25,000 records for \$59 a month\.\n\n--\nShortline \(http:\/\/localhost:5173\) sent this to dana@example\.com because you are the owner of the Calaway Farms account\.$/);
  await drop(2);                                             // 18: below 95, still over 80
  await addN(1);                                             // 19: 95% again, a new climb to it
  expect((await capMail(h)).map((m) => m[1]).slice(3)).toEqual(['Calaway Farms has used 95% of its records']);
  await drop(5);                                             // 14: below 80
  await addN(2);                                             // 16
  expect((await capMail(h)).map((m) => m[1]).slice(4)).toEqual(['Calaway Farms has used 80% of its records']);
  // A refused add writes no mail and moves nothing.
  await addN(4);
  const before = (await capMail(h)).length;
  expect((await f.add(f.call, 'over')).statusCode).toBe(403);
  expect((await capMail(h)).length).toBe(before);
});

test('a template whose example records do not fit makes nothing; an empty app can always be made', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setCap(h, f.o.accountId, 0);
  const res = await f.call('POST', '/api/apps', { name: 'Loads', template: 'load-sheets' });
  expect([res.statusCode, res.json().error.code]).toEqual([403, 'forbidden']);
  expect(res.json().error.message).toMatch(/^This account has used all 0 of its records, so (this one was|these \d+ were) not added\. /);
  expect((await f.call('GET', '/api/apps')).json().map((a: { name: string }) => a.name)).toEqual(['Shop']);
  expect((await f.call('POST', '/api/apps', { name: 'Loads' })).statusCode).toBe(201);
});
```

```ts
// server/test/standing.test.ts
import { randomUUID } from 'node:crypto';
import { addAdmin } from '../src/apps/service.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a person is told their account’s standing: the owner and an App admin the count, a role holder not', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [o.userId]);
  const get = async (cookie?: string) => { const r = await h.app.inject({ method: 'GET', url: '/api/account/standing', ...(cookie ? { headers: { cookie } } : {}) }); return [r.statusCode, r.json()]; };
  await h.pool.query('update core.billing set record_count = 4600 where account_id = $1', [o.accountId]);
  expect(await get(o.cookie)).toEqual([200, { state: 'trial', isOwner: true, ownerName: 'Dana Reyes', usage: { records: 4600, cap: 5000, level: 'near' }, trialDaysLeft: 30, payBy: null }]);
  const appId = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json().id as string;
  const [admin, crew] = [await h.invitedMember(o.cookie, 'sam@example.com'), await h.invitedMember(o.cookie, 'miguel@example.com')];
  await addAdmin(h.pool, appId, admin.userId);
  const roleId = randomUUID();
  await h.pool.query(`insert into core.roles (id, app_id, name, definition) values ($1, $2, 'Crew', '{"tables":{}}')`, [roleId, appId]);
  await h.pool.query('insert into core.app_members (app_id, user_id, role_id) values ($1, $2, $3)', [appId, crew.userId, roleId]);
  expect(await get(admin.cookie)).toEqual([200, { state: 'trial', isOwner: false, ownerName: 'Dana Reyes', usage: { records: 4600, cap: 5000, level: 'near' }, trialDaysLeft: null, payBy: null }]);
  expect(await get(crew.cookie)).toEqual([200, { state: 'trial', isOwner: false, ownerName: 'Dana Reyes', usage: null, trialDaysLeft: null, payBy: null }]);
  // An account's own cap stands in for its plan's; a failing payment says its last day, in the account's time zone.
  await h.pool.query("update core.accounts set time_zone = 'America/Los_Angeles' where id = $1", [o.accountId]);
  await h.pool.query("update core.billing set record_cap = 4600, state = 'past_due', past_due_since = '2026-12-07T07:30:00Z' where account_id = $1", [o.accountId]);
  expect((await get(o.cookie))[1]).toMatchObject({ state: 'past_due', usage: { records: 4600, cap: 4600, level: 'full' }, trialDaysLeft: null, payBy: '2026-12-20' });
  expect((await get())[0]).toBe(401);
  // The dev route that sets an account's own cap.
  const put = (id: string, payload: object) => h.app.inject({ method: 'PUT', url: `/api/dev/billing/${id}`, payload });
  expect([(await put(o.accountId, { cap: 5 })).statusCode, (await put(o.accountId, { cap: -1 })).statusCode, (await put(randomUUID(), { cap: 5 })).statusCode, (await put('nope', { cap: 5 })).statusCode]).toEqual([204, 422, 404, 404]);
  expect((await get(o.cookie))[1].usage.cap).toBe(5);
  const real = await makeHarness({ devMode: false });
  expect((await real.app.inject({ method: 'PUT', url: `/api/dev/billing/${o.accountId}`, payload: { cap: 5 } })).statusCode).toBe(404);
});
```

```ts
// server/test/import-run.test.ts (added; `importing`, `csvOf` and `NAMES` are that file's own helpers)
test('a file that does not fit is told so at the check and refused whole at the run; with room it is added', async () => {
  const s = await importing(makeHarness);
  await s.h.pool.query('update core.billing set record_cap = record_count + 2 where account_id = $1', [s.ctx.accountId]);
  const view = await s.checked(csvOf([NAMES, ...Array.from({ length: 5 }, (_, i) => [`Unit ${i}`])]));
  expect(view.check).toMatchObject({ ready: 5, room: 2 });
  const before = (await s.h.pool.query('select record_count::int as n from core.billing where account_id = $1', [s.ctx.accountId])).rows[0].n as number;
  await expect(runImport(s.deps, s.me, view.id, { ready: 5 })).rejects.toMatchObject({ code: 'forbidden',
    message: `This file has 5 lines ready and the account has room for 2 more records (it has used ${before} of its ${before + 2}), so nothing was added. Import a smaller file, delete records you no longer need, or move up a plan on the Account page.` });
  expect((await s.h.pool.query('select record_count::int as n, (select state from core.imports where id = $2) as state from core.billing where account_id = $1', [s.ctx.accountId, view.id])).rows)
    .toEqual([{ n: before, state: 'checked' }]);
  await s.h.pool.query('update core.billing set record_cap = null where account_id = $1', [s.ctx.accountId]);
  expect((await runImport(s.deps, s.me, view.id, { ready: 5 })).result).toMatchObject({ added: 5 });
  expect((await s.h.pool.query('select record_count::int as n from core.billing where account_id = $1', [s.ctx.accountId])).rows).toEqual([{ n: before + 5 }]);
});
```

```ts
// server/test/automation-writes.test.ts (added; `buildFarm`, `running` and the fixture's names are that file's own)
test('an automation that adds a record at the cap fails in the cap’s words, and adds nothing', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automation({ trigger: { kind: 'added' }, actions: [{ id: 'a1', kind: 'add', tableId: m.history.id, values: [] }] });
  await m.h.pool.query('update core.billing set record_cap = record_count where account_id = $1', [m.ctx.accountId]);
  const auto = automationContext(m.ctx.accountId, m.ctx.appId, a.id);
  await expect(m.store.createFor(auto, m.units, { [m.f.unitName]: 'West 20' }, await running(m, a.id))).rejects.toMatchObject({
    code: 'forbidden', message: expect.stringMatching(/so this one was not added\. Delete records you no longer need, or ask .+, the account's owner, to move up a plan\.$/) });
});
```

(The two added tests use their files' fixtures as stages 7 and 6 name them; where a helper there has another name when this task is built, the test is written with that one and asserts the same things.)

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- cap.test standing.test`
Expected: FAIL: the fourth add answers 201 where 403 is expected, and `GET /api/account/standing` answers 404.

- [ ] **Step 3: Make `reserve` refuse and note thresholds and `release` lower them; `capLetter`; `standing.ts` and the routes; the import's room and its refusal; the two added tests**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. No existing expectation changes: every earlier test's account is under 5,000 records.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: adds are refused at the cap in words, an import that does not fit is refused whole, and the owner is emailed once at each threshold"
```

---

### Task 6 (W): The account line on every page, an add refused at the cap, and an import that would not fit

**Files:**
- Create: `web/src/account/api.ts`, `web/src/account/fixtures.ts`, `web/src/account/AccountLine.tsx`, `web/src/account/AccountLine.test.tsx`
- Modify: `web/src/api/client.ts` (`onForbidden`), `web/src/App.tsx` (the line in `Layout`, under the header and its sign-out alert), `web/src/import/ImportCheck.tsx` (lines that would not fit), `web/src/styles.css` (`.account-line` and its three tones)
- Test: `web/src/account/AccountLine.test.tsx`, `web/src/api/client.test.ts` (one test added), `web/src/import/ImportCheck.test.tsx` (one test added)

**Interfaces:**
- Consumes: `Standing`, `standingLine`, `importRoomText` (Task 1); `api`, `answerFailure` (`web/src/api/client.ts`); `useAuth` (`web/src/auth/AuthProvider.tsx`); `ImportCheck` as stage 7 built it (its `Import` button and `NOTHING_READY`).
- Produces:

```ts
// web/src/api/client.ts (added, beside onUnauthenticated)
/** Hears every 403 the API answers (a save a role, the cap or a paused account refused); returns a function that stops listening. */
export function onForbidden(listener: () => void): () => void;
// web/src/account/api.ts
export const STANDING_KEY = ['standing'] as const;
export const BILLING_KEY = ['billing'] as const;
/** The signed-in person's standing: read once signed in, kept for a minute, and read again after any 403 and whenever the address changes after that minute. */
export function useStanding(): { standing: Standing | undefined; refetch(): void };
// web/src/account/fixtures.ts
export const usage: (records: number, cap?: number) => Usage;
export const standing: (over?: Partial<Standing>) => Standing;       // an owner of an active account with 100 of 5,000 records
export const billing: (over?: Partial<AccountBilling>) => AccountBilling;   // a trial with 23 days left and 3,412 of 5,000 records
// web/src/account/AccountLine.tsx
export function AccountLine();
```

- `answerFailure` calls every `onForbidden` listener when `status === 403`, as it calls the `onUnauthenticated` ones on a 401; nothing else about it changes.
- `useStanding`: `useQuery({ queryKey: STANDING_KEY, queryFn: () => api<Standing>('GET', '/api/account/standing'), enabled: me !== null, staleTime: 60_000 })`; an effect subscribes `onForbidden` to `invalidateQueries({ queryKey: STANDING_KEY })`; another invalidates it when `useLocation().pathname` changes (TanStack Query then reads again only if the minute has passed). A failed read shows nothing and is not retried: the line is extra, and the server refuses what it must whatever the page shows.
- **`AccountLine`** draws `<aside className="account-line" aria-label="Account" role="status" data-tone={tone}>` under the header on every page of a signed-in person, always there and empty when `standingLine(standing)` is null (so its words are announced when they arrive or change, and not on every page turn, since the element persists across pages). Inside: the text, then the link as a `Link` to `/account` when there is one. It is not drawn at all for someone who is not signed in. At 360 px the text wraps and the link sits under it, 48 px tall. In print it is hidden with the header (`.account-line` joins the list in the print rule of `web/src/styles.css` that starts `.topbar, .banner, .back,`).
- **A refused add** needs no page change: the store's 403 arrives as every refused save does (the cap's words as they are, what was typed kept, on the record page and a form alike), and the 403 makes the line read again, so a line that said `near` a minute ago says what is true now.
- **`ImportCheck`**: when `view.check.room !== undefined` the `Import` button is not drawn; in its place `<p role="alert" className="form-alert">` with `importRoomText(check.ready, check.room)`, and `Check again` stays. Everything else on the page is as stage 7 built it.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/account/AccountLine.test.tsx
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { pausedLine } from '@shortline/shared/billing';
import { App } from '../App';
import { api } from '../api/client';
import { mockApi, owner, renderApp } from '../test-utils';
import { standing, usage } from './fixtures';

const base = (s: object) => ({ 'GET /api/me': { body: owner }, 'GET /api/apps': { body: [] }, 'GET /api/account/members': { body: [] }, 'GET /api/account/standing': { body: s } });
const line = () => screen.findByRole('status', { name: 'Account' });

test('nothing is said while there is nothing to say, and the line is there for its words to arrive in', async () => {
  mockApi(base(standing()));
  renderApp(<App />, '/');
  expect(await line()).toBeEmptyDOMElement();
});

test.each([
  [usage(4600), 'note', 'You have used 4,600 of your 5,000 records.'],
  [usage(4800), 'warn', 'You have used 4,800 of your 5,000 records. When they are used up, no more can be added.'],
  [usage(5000), 'stop', 'You have used all 5,000 of your records, so no more can be added. Deleting records or moving up a plan makes room.'],
])('as the cap nears the owner sees a line on every page with See plans (%#)', async (u, tone, text) => {
  mockApi(base(standing({ usage: u })));
  renderApp(<App />, '/');
  const el = await line();
  await within(el).findByText(text);
  expect(el).toHaveAttribute('data-tone', tone);
  expect(within(el).getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/account');
});

test('a role holder is shown no count; a paused account is said to everyone, with a way on for the owner only', async () => {
  mockApi(base(standing({ isOwner: false, usage: null })));
  const first = renderApp(<App />, '/');
  expect(await line()).toBeEmptyDOMElement();
  first.unmount();
  mockApi(base(standing({ state: 'paused', isOwner: false, usage: null })));
  const second = renderApp(<App />, '/');
  expect(await within(await line()).findByText(pausedLine({ owner: false, ownerName: 'Dana Reyes' }))).toBeVisible();
  expect(within(await line()).queryByRole('link')).toBeNull();
  second.unmount();
  mockApi(base(standing({ state: 'paused' })));
  renderApp(<App />, '/');
  expect(await within(await line()).findByRole('link', { name: 'Restore the account' })).toHaveAttribute('href', '/account');
});

test('a failing payment and the last week of a trial are said to the owner', async () => {
  mockApi(base(standing({ state: 'past_due', payBy: '2026-12-21' })));
  const first = renderApp(<App />, '/');
  expect(await within(await line()).findByText('A payment for this account failed. Update the payment details by 2026-12-21.')).toBeVisible();
  expect(within(await line()).getByRole('link', { name: 'Update payment details' })).toHaveAttribute('href', '/account');
  first.unmount();
  mockApi(base(standing({ state: 'trial', trialDaysLeft: 1 })));
  renderApp(<App />, '/');
  expect(await within(await line()).findByText('Your trial ends tomorrow.')).toBeVisible();
});

test('a refused save reads the standing again, so the line says what is true now', async () => {
  const routes = { ...base(standing({ usage: usage(4999) })), 'POST /api/tables/t1/records': { status: 403, body: { error: { code: 'forbidden', message: 'refused' } } } };
  mockApi(routes);
  renderApp(<App />, '/');
  await within(await line()).findByText(/You have used 4,999 of your 5,000 records\./);
  mockApi({ ...routes, 'GET /api/account/standing': { body: standing({ usage: usage(5000) }) } });
  await expect(api('POST', '/api/tables/t1/records', { values: {} })).rejects.toMatchObject({ code: 'forbidden' });
  await within(await line()).findByText(/^You have used all 5,000 of your records/);
});

test('someone not signed in is shown no line and asked nothing about an account', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } } });
  renderApp(<App />, '/signin');
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(screen.queryByRole('status', { name: 'Account' })).toBeNull();
  expect(fetchMock.mock.calls.map((c) => String(c[0] instanceof Request ? c[0].url : c[0])).some((u) => u.includes('/api/account/standing'))).toBe(false);
});
```

```ts
// web/src/api/client.test.ts (added)
test('a 403 is told to its listeners, and to none once they stop listening', async () => {
  let heard = 0;
  const stop = onForbidden(() => { heard += 1; });
  fetchMock.mockResponse(JSON.stringify({ error: { code: 'forbidden', message: 'No' } }), { status: 403 });
  await expect(api('POST', '/api/tables/t1/records', {})).rejects.toMatchObject({ code: 'forbidden', message: 'No' });
  expect(heard).toBe(1);
  stop();
  await expect(api('GET', '/api/tables/t1')).rejects.toMatchObject({ code: 'forbidden' });
  expect(heard).toBe(1);
});
```

```tsx
// web/src/import/ImportCheck.test.tsx (added; `checkedView` and `renderCheck` are that file's own)
test('a file that would not fit says how many of its lines would, and offers no Import', async () => {
  renderCheck(checkedView({ ready: 3988, problemLines: 12, room: 1588 }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "Only 1,588 of these 3,988 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.");
  expect(screen.queryByRole('button', { name: /^Import/ })).toBeNull();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- AccountLine.test`
Expected: FAIL, cannot find module `./fixtures`.

- [ ] **Step 3: Write `api.ts`, the fixtures and `AccountLine`; `onForbidden`; the line in the layout; the import page's alert; the styles**

Existing web tests that render `<App />` answer `GET /api/account/standing` with the mock's 404, which the hook shows nothing for; none changes.

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a line on every page as the cap nears, and an import that would not fit says how many lines would"
```

---

### Task 7 (W): Checkpoint A: nearing the cap and reaching it, on a desktop and two phones

**Files:**
- Modify: `e2e/smoke.spec.ts` (one test; the helper `accountId`)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: Tasks 1 to 6 merged; `signUp`, `newApp`, `newTable`, `addField`, `expectNoSidewaysScroll`, `shot` (`e2e/smoke.spec.ts`, as stage 7 left them); the dev routes `PUT /api/dev/billing/:accountId` and `GET /api/dev/last-email`.
- Produces: `async function accountId(page: Page): Promise<string>` (`(await (await page.request.get('/api/me')).json()).accountId`), used by every browser test of this stage, and the test below. It adds real records through the pages, so the count it reads is the server's.

- [ ] **Step 1: Write the test**

```ts
// e2e/smoke.spec.ts (added)
test('the cap: a line as it nears, an add refused in the grid and in a form with nothing lost, room again after a delete', async ({ page, request }, info) => {
  const { email } = await signUp(page, request, info, 'Calaway Farms');
  await newApp(page, info, 'Shop');
  await newTable(page, info, 'Machines');
  await addField(page, info, { name: 'Name', kind: 'Text' });
  expect((await request.put(`/api/dev/billing/${await accountId(page)}`, { data: { cap: 5 } })).status()).toBe(204);
  const line = page.getByRole('status', { name: 'Account' });
  const addInGrid = async (name: string) => {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
  };
  for (const name of ['JD 8245R', 'Kubota M7', 'Case 580']) {
    await addInGrid(name);
    await expect(page.getByRole('heading', { name: 'Machines' })).toBeVisible();
  }
  await expect(line).toBeEmpty();
  await addInGrid('Fendt 724');                              // 4 of 5: 80%
  await page.reload();
  await expect(line).toContainText('You have used 4 of your 5 records.');
  await expect(line.getByRole('link', { name: 'See plans' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await addInGrid('Deere S780');                             // 5 of 5
  await page.reload();
  await expect(line).toContainText('You have used all 5 of your records, so no more can be added.');
  await shot(page, info, 'cap-full-table');
  // A sixth, through the default form: refused in words, and what was typed is still there.
  await page.getByRole('link', { name: 'Fill in' }).first().click();
  await page.getByLabel('Name', { exact: true }).fill('One too many');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('This account has used all 5 of its records, so this one was not added. Delete records you no longer need, or move up a plan on the Account page.');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('One too many');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'cap-refused-form');
  // The owner was emailed once at each threshold.
  const mail = await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json();
  expect(mail.subject).toBe('Calaway Farms has used all of its records');
  // Everything else still works: a record is changed, and one deleted makes room at once.
  await page.goBack();
  await page.getByRole('link', { name: 'Case 580' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Machines' })).toBeVisible();
  await addInGrid('One that fits');
  await expect(page.getByRole('link', { name: 'One that fits' })).toBeVisible();
});
```

The steps that open a record, start a new one and delete one are written with the controls' names as the pages have them when this task is built (`New record`, `Fill in`, the record's name as its link, the delete dialog); where stage 5 to 7 changed one, the test follows the page and asserts the same things.

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS in `desktop`, `phone` and `phone-webkit`, with the counts per project reported and the screenshots `cap-full-table` and `cap-refused-form` looked at in each: the line wraps inside 360 px, its link is 48 px tall, and nothing scrolls sideways.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "test: the cap in a browser: the line as it nears, an add refused with nothing lost, room again after a delete"
```

---

### Task 8 (S): Account states: the gate of a paused account, what it is told, automations stopped

**Files:**
- Create: `server/src/billing/gate.ts`, `server/test/pause.test.ts`
- Modify: `server/src/access/context.ts` (`AccessContext.paused`; `resolveAppContext`'s first statement), `server/src/access/seen.ts` (`seenTable` narrows the rights of a paused account), `server/src/records/store.ts` (`decide`), `server/src/schema/service.ts` (`requireDesign`), `server/src/files/routes.ts` (the upload's decision), `server/src/apps/routes.ts` (`POST /api/apps` behind `requireOpenAccount`; `PATCH` and `DELETE /api/apps/:appId` behind `requireDesign`), `server/src/apps/service.ts` (`listApps` answers `frozen`), `server/src/automations/run.ts` (a paused account's run is stopped)
- Test: `server/test/pause.test.ts`; `server/test/automation-runs.test.ts` (stage 6) gains one test

**Interfaces:**
- Consumes: `pausedRefusal`, `RUN_PAUSED` (Task 1); `core.billing` (Task 4); `personNameSql`, `AccessContext`, `Action`, `seenTable`, `listApps(pool, me)` (stage 5); `runClaimed` (stage 6).
- What decides a write today (after stage 5), each quoted so it can be found: `RecordStore.decide` starts `const decision = await this.authorize(ctx, action, table.id);`; `requireDesign` is `const decision = await authorize(ctx, 'design', tableId); if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this app");` and stage 5 puts its `seeingAs` refusal before both; the upload route asks `const decision = await authorize(ctx, 'change', table.id);` itself; `POST /api/apps` checks `if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can create apps');` and has no context; `PATCH /api/apps/:appId` asks `authorize(ctx, 'design', null)` itself and `DELETE` only `ctx.role !== 'owner'`.
- Produces:

```ts
// server/src/billing/gate.ts
/** A paused account, as a request's context carries it: whose name a refusal gives. */
export interface Paused { ownerName: string }
/** Whether the account is paused: one statement, null when it is not. */
export async function pausedOf(q: Queryable, accountId: string): Promise<Paused | null>;
/** Refuses a write or a design change of a paused account (`forbidden`, `pausedRefusal`); `view` and `export` pass. */
export function requireOpen(ctx: AccessContext, action: Action): void;
/** The same for a route with no app context: making an app. */
export async function requireOpenAccount(pool: Pool, me: Me): Promise<void>;
```

- `resolveAppContext`'s first statement becomes `select a.account_id, case when b.state = 'paused' then coalesce((select ${personNameSql('o')} from core.users o where o.account_id = a.account_id and o.is_owner), '') end as paused_owner from core.apps a left join core.billing b on b.account_id = a.account_id where a.id = $1`; every context it answers (owner, App admin, member, seeing as a role) gains `paused: { ownerName }` exactly when `paused_owner` is not null. A context of an account that is not paused has the keys it had, so stage 5's `toEqual` on the owner's four keys holds. No statement is added to a request.
- `requireOpen(ctx, action)`: for `add`, `change`, `delete` and `design` with `ctx.paused`, throws `new AppError('forbidden', pausedRefusal(ctx.role === 'owner' ? { owner: true } : { owner: false, ownerName: ctx.paused.ownerName }))`. It is the first line of `RecordStore.decide` (`requireOpen(ctx, action)`), the first line of `requireDesign` (`requireOpen(ctx, 'design')`), and stands before the upload route's `authorize`. So it comes before a role's own refusal and before seeing-as: a paused account says it is paused, whoever asks.
- `PATCH /api/apps/:appId` calls `await requireDesign(ctx, null)` in place of its own `authorize`; `DELETE /api/apps/:appId` calls it before its owner check; `POST /api/apps` calls `await requireOpenAccount(pool, req.me)` after its owner check. Invitations, the App admin ticks of the owner and every route under `/api/auth/` and `/api/account/` are not gated: people can still be let in and out of a paused account.
- `seenTable(ctx, table)`: the `access` it sends has `design`, `add`, `change` and `delete` false when `ctx.paused`; `export` and `readOnly` are as they were. `listApps(pool, me)`: its statement joins `core.billing` and each app carries `frozen: true` when the state is `paused`, and no `frozen` otherwise.
- `runClaimed`: its first statement (the automation with its app and account) also reads `(select state from core.billing where account_id = p.account_id) as account_state`; `paused` ends the run `stopped` with the note `RUN_PAUSED` before anything else is read or done. The minute tick is unchanged, so a schedule that falls due while the account is paused is in the run log as stopped, with the reason, once for each day it was due.
- Nothing here changes `core.billing.state`; the tests set it with a statement of their own, and Tasks 10 and 11 are what change it for real.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/pause.test.ts
import { addAdmin } from '../src/apps/service.js';
import { upload } from './files.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
type Call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object) => Promise<{ statusCode: number; json(): any; body: string }>;
const as = (h: Harness, cookie: string): Call => (method, url, payload) => h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const setState = (h: Harness, accountId: string, state: string, why: string | null = null) =>
  h.pool.query('update core.billing set state = $2, paused_why = $3 where account_id = $1', [accountId, state, why]);
const MINE = 'This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.';
const THEIRS = "This account is paused, so nothing can be added or changed. Dana Reyes, the account's owner, can restore it; everything is still here.";

async function farm(h: Harness) {
  const o = await h.signUpVerified('dana@example.com', 'Calaway Farms');
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [o.userId]);
  const call = as(h, o.cookie);
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const table = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Machines' })).json().id as string;
  const name = (await call('POST', `/api/tables/${table}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  const rec = (await call('POST', `/api/tables/${table}/records`, { values: { [name]: 'JD 8245R' } })).json();
  const report = (await call('POST', `/api/tables/${table}/reports`, { name: 'All machines', kind: 'list', filter: { match: 'all', conditions: [] }, columns: [name], sort: [], groupBy: null, totals: [] })).json();
  const photos = (await call('POST', `/api/tables/${table}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  const admin = await h.invitedMember(o.cookie, 'sam@example.com');
  await addAdmin(h.pool, appId, admin.userId);
  return { o, call, admin: as(h, admin.cookie), appId, table, name, photos, rec, report };
}

test('a paused account: every write and design change is refused in words, and every read works', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setState(h, f.o.accountId, 'paused', 'trial');
  const writes: [Parameters<Call>[0], string, object?][] = [
    ['POST', `/api/tables/${f.table}/records`, { values: { [f.name]: 'New' } }],
    ['PATCH', `/api/tables/${f.table}/records/${f.rec.id}`, { version: 1, values: { [f.name]: 'Changed' } }],
    ['DELETE', `/api/tables/${f.table}/records/${f.rec.id}`],
    ['POST', `/api/tables/${f.table}/fields`, { name: 'Year', type: 'number' }],
    ['PATCH', `/api/tables/${f.table}`, { name: 'Tractors' }],
    ['DELETE', `/api/tables/${f.table}`],
    ['POST', `/api/apps/${f.appId}/tables`, { name: 'Jobs' }],
    ['POST', `/api/tables/${f.table}/forms`, { name: 'Entry', fields: [] }],
    ['DELETE', `/api/reports/${f.report.id}`],
    ['PUT', `/api/apps/${f.appId}/home`, { reportIds: [], version: 1 }],
    ['PATCH', `/api/apps/${f.appId}`, { name: 'Yard' }],
  ];
  for (const [method, url, payload] of writes) {
    for (const [who, words] of [[f.call, MINE], [f.admin, THEIRS]] as const) {
      const res = await who(method, url, payload);
      expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, { error: { code: 'forbidden', message: words } }]);
    }
  }
  expect((await f.call('POST', '/api/apps', { name: 'Yard' })).json()).toEqual({ error: { code: 'forbidden', message: MINE } });
  expect((await f.call('DELETE', `/api/apps/${f.appId}`)).json()).toEqual({ error: { code: 'forbidden', message: MINE } });
  // A file is refused before a byte of it is kept.
  const sent = await upload(h, f.o.cookie, f.table, f.photos, { name: 'note.txt', bytes: new TextEncoder().encode('a note') });
  expect([sent.statusCode, sent.json().error.message]).toEqual([403, MINE]);
  expect((await h.pool.query('select count(*)::int as n from core.files')).rows).toEqual([{ n: 0 }]);
  // Nothing was changed, and everything can be read, run and exported; the rights say so before anyone tries.
  expect((await f.call('GET', `/api/tables/${f.table}/records/${f.rec.id}`)).json().values[f.name]).toBe('JD 8245R');
  expect((await f.call('GET', `/api/tables/${f.table}/records`)).json().items).toHaveLength(1);
  expect((await f.call('GET', `/api/reports/${f.report.id}/run`)).statusCode).toBe(200);
  expect((await f.call('GET', `/api/reports/${f.report.id}/export?format=csv`)).statusCode).toBe(200);
  expect((await f.call('GET', `/api/tables/${f.table}`)).json().access).toMatchObject({ design: false, add: false, change: false, delete: false, export: true });
  expect((await f.call('GET', '/api/apps')).json()).toEqual([{ id: f.appId, name: 'Shop', role: 'owner', frozen: true }]);
});

test('restored, the very next write goes through; another account was never touched', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  const other = await h.signUpVerified('other@example.com');
  await setState(h, f.o.accountId, 'paused', 'unpaid');
  expect((await f.call('POST', `/api/tables/${f.table}/records`, { values: { [f.name]: 'New' } })).statusCode).toBe(403);
  expect((await as(h, other.cookie)('POST', '/api/apps', { name: 'Theirs' })).statusCode).toBe(201);
  await setState(h, f.o.accountId, 'active');
  expect((await f.call('POST', `/api/tables/${f.table}/records`, { values: { [f.name]: 'New' } })).statusCode).toBe(201);
  expect((await f.call('GET', `/api/tables/${f.table}`)).json().access).toMatchObject({ design: true, add: true });
  expect((await f.call('GET', '/api/apps')).json()).toEqual([{ id: f.appId, name: 'Shop', role: 'owner' }]);
  // Every other state lets writes through.
  for (const state of ['trial', 'past_due', 'comp']) {
    await setState(h, f.o.accountId, state);
    expect([state, (await f.call('POST', `/api/tables/${f.table}/records`, { values: { [f.name]: state } })).statusCode]).toEqual([state, 201]);
  }
});

test('signing in, the people of the account and an invitation still work while it is paused', async () => {
  const h = await makeHarness();
  const f = await farm(h);
  await setState(h, f.o.accountId, 'paused', 'trial');
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'dana@example.com', password: 'correct horse 1' } })).statusCode).toBe(200);
  expect((await f.call('GET', '/api/account/members')).json()).toHaveLength(2);
  expect((await f.call('POST', '/api/account/invites', { email: 'new@example.com' })).statusCode).toBe(201);
});
```

```ts
// server/test/automation-runs.test.ts (added; `buildFarm` and the fixture's names are that file's own)
test('a run of a paused account is stopped and says why: no record is written and no email sent', async () => {
  const m = await buildFarm(makeHarness);
  await m.automation({ name: 'Add net to inventory', trigger: { kind: 'added' }, actions: [m.addNetAction] });
  await m.addLoad({ unit: m.r.north.id, net: '1200' });
  await m.h.pool.query("update core.billing set state = 'paused', paused_why = 'unpaid' where account_id = $1", [m.ctx.accountId]);
  expect(await m.h.worker.drain()).toBe(1);
  const { rows } = await m.h.pool.query('select status, note, outcomes from core.automation_runs');
  expect(rows).toEqual([{ status: 'stopped', note: 'This account is paused, so the automation did not run.', outcomes: [] }]);
  expect((await m.store.readExact(m.ctx, m.units, m.r.north.id)).values[m.f.inventory]).toBe(m.r.north.inventory);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- pause.test`
Expected: FAIL: the first write answers 201 where 403 is expected.

- [ ] **Step 3: Write `gate.ts`; the context's `paused`; the gate in `decide`, `requireDesign` and the upload; the three app routes; `seenTable` and `listApps`; the stopped run**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. One existing expectation may change and is listed if it does: a test that deletes an app as an App admin and expects `Only the account owner can delete apps` keeps that answer, since `requireDesign` lets an App admin through to the owner check.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a paused account can be read, exported and printed but not changed, and says so in words wherever a write is decided"
```

---

### Task 9 (S): The payment provider: the interface, the stand-in and its pages

**Files:**
- Create: `server/src/billing/provider.ts`, `server/src/billing/standin.ts`, `server/test/standin.test.ts`
- Modify: `server/src/config.ts` (`payments`), `server/src/billing/routes.ts` (the stand-in's four routes), `.env.example` (`PAYMENTS`)
- Test: `server/test/standin.test.ts`

**Interfaces:**
- Consumes: `PlanId`, `planOf`, `priceText`, `isPlanId` (Task 1); `core.standin` (Task 4); `node:crypto` (`createHmac`, `timingSafeEqual`, `randomUUID`).
- Produces:

```ts
// server/src/billing/provider.ts
/** The provider could not be reached, or answered an error. The service answers `busy`; the cause goes to the log. */
export class ProviderDown extends Error {}
/** A delivery that is not the provider's: no signature, a wrong one, an old one, or bytes that are not an event. */
export class BadDelivery extends Error {}
/** Where the provider puts its own id of a checkout in the address it sends a person back to. */
export const CHECKOUT_MARK = '{CHECKOUT_ID}';
export const DELIVERY_TOLERANCE_SECONDS = 300;
export interface CheckoutRequest { accountId: string; plan: PlanId; email: string; customerId: string | null; successUrl: string; cancelUrl: string }
export interface PaymentProvider {
  readonly name: 'standin' | 'stripe';
  /** Starts the adding of payment details for a plan. `successUrl` holds `CHECKOUT_MARK` where the checkout's id goes. */
  startCheckout(r: CheckoutRequest): Promise<{ id: string; url: string }>;
  /** A page of the provider where the person changes payment details, sees invoices, changes or stops the plan. */
  openPortal(r: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** A checkout as the provider has it now; null when it knows none of that id. */
  checkout(id: string): Promise<ProviderCheckout | null>;
  /** A subscription as the provider has it now; null when it knows none of that id. */
  subscription(id: string): Promise<ProviderSubscription | null>;
  /** Reads a delivery: its signature over the bytes as they came, its age against `now`, then what it is about. Throws `BadDelivery`. */
  readEvent(raw: Buffer, signature: string | undefined, now: Date): ProviderEvent;
}
/**
 * Whether `header` (`t=<seconds>,v1=<hex>[,v1=<hex>…]`, other entries ignored) holds a `v1` that is the HMAC-SHA256 of
 * `<t>.<raw>` under `secret`, compared in constant time, with `t` no further than `toleranceSeconds` from `now`.
 */
export function signedBy(raw: Buffer, header: string | undefined, secret: string, now: Date, toleranceSeconds?: number): boolean;
/** The header `signedBy` accepts, for `raw` at `now`. */
export function signatureFor(raw: Buffer, secret: string, now: Date): string;

// server/src/billing/standin.ts
export interface StandinDeps { pool: Pool; publicUrl: string; secret?: string; now?: () => Date }
export class StandinProvider implements PaymentProvider {
  readonly name: 'standin';
  constructor(deps: StandinDeps);
  /** Where each thing it does is told, as the provider's deliveries are: the bytes and their signature. Nothing is told while `silent`. */
  deliver: (raw: Buffer, signature: string) => Promise<void>;
  silent: boolean;
  // What its pages do, and what a test does in their place. Each answers where the person goes next, when it has a page to go back to.
  pay(checkoutId: string): Promise<string>;                               // a customer and a subscription that renews a month on; tells `checkout.completed`
  leave(checkoutId: string): Promise<string>;                             // nothing is made
  move(subscriptionId: string, plan: PlanId): Promise<void>;              // tells `subscription.updated`
  fail(subscriptionId: string): Promise<void>;                            // the payment fails: past_due; tells `payment.failed`
  fix(subscriptionId: string): Promise<void>;                             // paid again: active; tells `payment.paid`
  renew(subscriptionId: string): Promise<void>;                           // the paid time moves on a month; tells `payment.paid`
  stop(subscriptionId: string, when: 'period' | 'now'): Promise<void>;    // ends with what is paid, or now; tells `subscription.updated` or `subscription.ended`
  /** The stand-in's page for a checkout or a portal, as HTML; null when it has none of that id. */
  page(kind: 'checkout' | 'portal', id: string): Promise<string | null>;
}
```

- `Config.payments: 'standin' | 'stripe'` from `PAYMENTS`: `standin` when it is not set and `SHORTLINE_DEV=1`; without dev mode it must be set (`PAYMENTS is required unless SHORTLINE_DEV=1`); any other value is refused at start. (`stripe` and its own variables are Task 15's.)
- **The stand-in keeps everything in `core.standin`**, one row a thing, its `body` JSON: a checkout `{ plan, email, customerId, successUrl, cancelUrl, paid, subscriptionId }` with an id `sc_<uuid>`; a subscription `{ customerId, plan, status, periodEnd, ends }` with an id `ss_<uuid>`; a portal `{ customerId, returnUrl }` with an id `sp_<uuid>`. A customer is `sk_<uuid>`, made by the first paid checkout of an account and reused after.
- `startCheckout` answers the address `<publicUrl>/api/standin/checkout/<id>`; `openPortal` `<publicUrl>/api/standin/portal/<id>`. `pay` marks the checkout paid, makes the subscription (`status: 'active'`, `periodEnd` the same day and time of the next month in UTC, a day past the month's end clipped to its last day; `ends: false`) and answers the checkout's `successUrl` with `CHECKOUT_MARK` replaced by the checkout's id; paid twice it answers the same and makes nothing more. `leave` answers `cancelUrl`.
- Each thing told is an event `{ id: 'se_<uuid>', type, subscriptionId, checkoutId }` as JSON bytes, signed with `signatureFor(raw, secret, now())` and handed to `deliver`. `readEvent` is `signedBy` (or `BadDelivery`), then `JSON.parse` and the four keys checked to be text or null (or `BadDelivery`). The secret is `standin-secret` unless given; it protects nothing and is said so in a comment.
- `subscription(id)` maps the row: `status` `active`, `past_due` or `ended` as kept; `plan`; `periodEnd`; `ends`.
- **Its pages** are whole HTML documents made by `page`, with no script: `<!doctype html>`, `lang="en"`, a viewport, an empty icon (`<link rel="icon" href="data:,">`), their own few lines of style (buttons 48 px tall, one column, at most 360 px of content), the heading `Stand-in payment page`, the paragraph of the Messages table, and one form whose buttons are named as there. The checkout's form posts `do=pay` or `do=leave`; the portal's posts `do=move:<plan>` (one button for each other plan), `do=fail`, `do=fix`, `do=stop:period`, `do=stop:now` or `do=back`. Every text that came from outside (an email, a plan) is escaped.
- **Routes**, registered by `registerBillingRoutes` only when its provider is a `StandinProvider` (Task 10 gives it one), in a plugin of their own whose content-type parser reads `application/x-www-form-urlencoded` as text into an object (`Object.fromEntries(new URLSearchParams(body))`): `GET /api/standin/checkout/:id` and `GET /api/standin/portal/:id` answer the page as `text/html; charset=utf-8` with `Cache-Control: no-store`, or 404 with a one-line page `This page is no longer here.`; the two `POST`s do what `do` names and answer `303` to where the person goes next (after a portal action other than `back`, the portal's own page again; after `back`, its `returnUrl`). A `do` it does not know is `invalid`, `That request could not be read`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/standin.test.ts
import { BadDelivery, CHECKOUT_MARK, signatureFor, signedBy } from '../src/billing/provider.js';
import { StandinProvider } from '../src/billing/standin.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const NOW = new Date('2026-12-07T15:00:00Z');
async function standin() {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const told: { type: string; subscriptionId: string | null; checkoutId: string | null }[] = [];
  const p = new StandinProvider({ pool: h.pool, publicUrl: 'http://localhost:5173', now: () => NOW });
  p.deliver = async (raw, signature) => { told.push(p.readEvent(raw, signature, NOW)); };
  const start = (plan: 'starter' | 'farm' = 'starter', customerId: string | null = null) => p.startCheckout({ accountId: o.accountId, plan, email: 'dana@example.com', customerId,
    successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1' });
  return { h, o, p, told, start };
}

test('a checkout that is paid makes a subscription that renews a month on; one that is left makes none', async () => {
  const s = await standin();
  const left = await s.start();
  expect(left.url).toBe(`http://localhost:5173/api/standin/checkout/${left.id}`);
  expect(await s.p.leave(left.id)).toBe('http://localhost:5173/account?left=1');
  expect(await s.p.checkout(left.id)).toEqual({ id: left.id, accountId: s.o.accountId, paid: false, customerId: null, subscriptionId: null });
  const c = await s.start('farm');
  expect(await s.p.pay(c.id)).toBe(`http://localhost:5173/account?checkout=${c.id}`);
  const paid = (await s.p.checkout(c.id))!;
  expect(paid).toMatchObject({ accountId: s.o.accountId, paid: true, customerId: expect.stringMatching(/^sk_/), subscriptionId: expect.stringMatching(/^ss_/) });
  expect(await s.p.subscription(paid.subscriptionId!)).toEqual({ id: paid.subscriptionId, customerId: paid.customerId, status: 'active', plan: 'farm', periodEnd: new Date('2027-01-07T15:00:00Z'), ends: false });
  expect(s.told).toEqual([{ id: expect.stringMatching(/^se_/), type: 'checkout.completed', subscriptionId: paid.subscriptionId, checkoutId: c.id }]);
  // Paid twice, nothing more is made or told.
  await s.p.pay(c.id);
  expect(s.told).toHaveLength(1);
  expect([await s.p.checkout('sc_nope'), await s.p.subscription('ss_nope')]).toEqual([null, null]);
});

test('what its portal does: the plan moved, the card failing and put right, the plan stopped at the end of what is paid and at once', async () => {
  const s = await standin();
  const c = await s.start();
  await s.p.pay(c.id);
  const id = (await s.p.checkout(c.id))!.subscriptionId!;
  const sub = async () => { const x = (await s.p.subscription(id))!; return [x.status, x.plan, x.periodEnd?.toISOString(), x.ends]; };
  await s.p.move(id, 'farm');
  expect(await sub()).toEqual(['active', 'farm', '2027-01-07T15:00:00.000Z', false]);
  await s.p.fail(id);
  expect((await sub())[0]).toBe('past_due');
  await s.p.fix(id);
  await s.p.renew(id);
  expect(await sub()).toEqual(['active', 'farm', '2027-02-07T15:00:00.000Z', false]);
  await s.p.stop(id, 'period');
  expect(await sub()).toEqual(['active', 'farm', '2027-02-07T15:00:00.000Z', true]);
  await s.p.stop(id, 'now');
  expect((await sub())[0]).toBe('ended');
  expect(s.told.map((e) => e.type)).toEqual(['checkout.completed', 'subscription.updated', 'payment.failed', 'payment.paid', 'payment.paid', 'subscription.updated', 'subscription.ended']);
  s.p.silent = true;
  await s.p.fix(id);
  expect(s.told).toHaveLength(7);
});

test('a delivery is the stand-in’s only with its signature over the bytes as they came, no older than five minutes', async () => {
  const raw = Buffer.from('{"id":"se_1","type":"payment.paid","subscriptionId":"ss_1","checkoutId":null}');
  const good = signatureFor(raw, 'k', NOW);
  expect(good).toMatch(/^t=1796655600,v1=[0-9a-f]{64}$/);
  const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
  expect([signedBy(raw, good, 'k', NOW), signedBy(raw, good, 'k', at(300)), signedBy(raw, good, 'k', at(301)), signedBy(raw, good, 'k', at(-301))]).toEqual([true, true, false, false]);
  expect([signedBy(raw, good, 'other', NOW), signedBy(Buffer.from(`${raw} `), good, 'k', NOW), signedBy(raw, undefined, 'k', NOW), signedBy(raw, '', 'k', NOW), signedBy(raw, 'v1=abc', 'k', NOW),
    signedBy(raw, `t=x,${good.split(',')[1]}`, 'k', NOW)]).toEqual([false, false, false, false, false, false]);
  // Entries it does not know are passed over; any one v1 that fits is enough; a v0 never is.
  const v1 = good.split(',')[1]!;
  expect(signedBy(raw, `t=1796655600,v1=${'0'.repeat(64)},${v1},v0=${'1'.repeat(64)},secret=x,payload=y`, 'k', NOW)).toBe(true);
  expect(signedBy(raw, `t=1796655600,${v1.replace('v1=', 'v0=')}`, 'k', NOW)).toBe(false);
  const s = await standin();
  expect(() => s.p.readEvent(raw, good, NOW)).toThrow(BadDelivery);
  expect(() => s.p.readEvent(Buffer.from('not json'), signatureFor(Buffer.from('not json'), 'standin-secret', NOW), NOW)).toThrow(BadDelivery);
  expect(s.p.readEvent(raw, signatureFor(raw, 'standin-secret', NOW), NOW)).toEqual({ id: 'se_1', type: 'payment.paid', subscriptionId: 'ss_1', checkoutId: null });
});

test('its pages work with no script, at a thumb’s size, and escape what they are given', async () => {
  const s = await standin();
  const c = await s.p.startCheckout({ accountId: s.o.accountId, plan: 'starter', email: '<b>@example.com', customerId: null, successUrl: `http://localhost:5173/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'http://localhost:5173/account?left=1' });
  const page = (await s.p.page('checkout', c.id))!;
  expect(page).toMatch(/^<!doctype html>\n<html lang="en">/);
  expect(page).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
  expect(page).toContain('<h1>Stand-in payment page</h1>');
  expect(page).toContain('This page stands in for the payment provider while Shortline is being developed and tested. No card is asked for and nothing is charged.');
  expect(page).toContain('<button type="submit" name="do" value="pay">Pay for Starter, $29 a month</button>');
  expect(page).toContain('<button type="submit" name="do" value="leave">Go back without paying</button>');
  expect([page.includes('<script'), page.includes('<b>@example.com'), page.includes('min-height: 48px')]).toEqual([false, false, true]);
  await s.p.pay(c.id);
  const portal = await s.p.openPortal({ customerId: (await s.p.checkout(c.id))!.customerId!, returnUrl: 'http://localhost:5173/account' });
  const html = (await s.p.page('portal', portal.url.split('/').at(-1)!))!;
  for (const name of ['Move to Farm', 'Move to Operation', 'The card fails', 'The card is put right', 'Stop the plan at the end of what is paid', 'Stop the plan now', 'Back to Shortline']) expect(html).toContain(`>${name}</button>`);
  expect(html).not.toContain('Move to Starter');
  expect(await s.p.page('checkout', 'sc_nope')).toBeNull();
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- standin.test`
Expected: FAIL, cannot find module `../src/billing/provider.js`.

- [ ] **Step 3: Write `provider.ts` and `standin.ts`; `Config.payments`; the stand-in's routes; `.env.example`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. (The routes are reached through a browser in Task 14; `billing-routes.test.ts` of Task 10 posts to them.)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the payment provider behind an interface, with a stand-in that keeps its own subscriptions and serves its own pages"
```

---

### Task 10 (S): The billing service: checkout, the portal, coming back, events applied once; its routes

**Files:**
- Create: `server/src/billing/service.ts`, `server/src/billing/start.ts`, `server/test/billing-service.test.ts`, `server/test/billing-routes.test.ts`
- Modify: `server/src/billing/standing.ts` (`billingOf`), `server/src/billing/routes.ts` (the five routes; the stand-in's pages given their provider), `server/src/mail/letters.ts` (`paymentLetter`, `pausedLetter`), `server/src/app.ts` (`AppDeps.billing`), `server/src/main.ts`, `server/test/harness.ts` (`Harness.provider`, `Harness.billing`)
- Test: `server/test/billing-service.test.ts`, `server/test/billing-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4, 5, 8, 9; `todayIn` (`@shortline/shared/forms`), `accountTimeZone`; `GRACE_DAYS`, `isPlanId`, `ownerOnly`, `BILLING_MESSAGES`; `plainly`; `startSweeper`.
- Produces:

```ts
// server/src/billing/service.ts
export interface BillingLog extends StoreLog { error(details: object, message: string): void }
export interface BillingDeps { pool: Pool; provider: PaymentProvider; publicUrl: string; log: BillingLog; mail: { nudge(): void }; now?: () => Date }
/** Starts the adding of payment details for the plan chosen: where the browser goes. The owner only; not while a plan is being paid for. */
export async function startCheckout(deps: BillingDeps, me: Me, raw: unknown): Promise<Leave>;
/** The provider's own page for this account. The owner only; the provider must know the account. */
export async function openPortal(deps: BillingDeps, me: Me): Promise<Leave>;
/** A person is back from the provider's page: asks the provider about that checkout and applies what it says. Never trusts the address. */
export async function confirmCheckout(deps: BillingDeps, me: Me, raw: unknown): Promise<AccountBilling>;
/** Stores a delivery of the provider's by its id, once. Throws `BadDelivery` for one that is not the provider's. */
export async function receiveEvent(deps: BillingDeps, raw: Buffer, signature: string | undefined): Promise<void>;
/** Applies every stored event not yet applied, oldest first, each by reading its subscription again from the provider. Answers how many it applied. */
export async function applyEvents(deps: BillingDeps): Promise<number>;
/** The one place a subscription's condition becomes an account's state. Answers the state the account is left in. */
export async function applySubscription(deps: BillingDeps, accountId: string, sub: ProviderSubscription): Promise<AccountState>;
/** The operator gives the account a plan with nothing to pay (`cap`: a cap of its own, or null for the plan's), or takes that away (`plan` null: the account is a trial that has ended, until it pays). */
export async function setComp(deps: BillingDeps, accountId: string, plan: PlanId | null, cap?: number | null): Promise<void>;
/** The operator pauses an account, or restores one that was paused, to the state its dates and its provider give it. */
export async function setPaused(deps: BillingDeps, accountId: string, paused: boolean): Promise<void>;
// server/src/billing/standing.ts
export async function billingOf(q: Queryable, accountId: string, now?: () => Date): Promise<AccountBilling>;
// server/src/billing/start.ts
export interface Billing { deps: BillingDeps; provider: PaymentProvider; mail: MailWorker; drainEvents(): Promise<number>; start(): void; stop(): Promise<void> }
/** The billing parts of one server process, tied together: the provider the configuration names, the mail worker, and the pass that applies events. */
export function makeBilling(d: { pool: Pool; config: Config; mailer: Mailer; log: BillingLog & MailLog; now?: () => Date }): Billing;
// server/src/mail/letters.ts
export function paymentLetter(a: { publicUrl: string; to: string; accountName: string; plan: PlanId; payBy: string; when: 'now' | 'day7' | 'day13' }): Letter;
export function pausedLetter(a: { publicUrl: string; to: string; accountName: string; why: PausedWhy }): Letter;
```

- **`applySubscription`** runs in one transaction: the account's row `for no key update`, then, by the row's `state` and the subscription's `status`:

  | Subscription | The account becomes |
  | --- | --- |
  | `pending` | nothing changes |
  | `active` | `active`: `plan` the subscription's (one whose price is no plan of ours leaves the plan as it is and is logged as an error), `paid_through` its `periodEnd`, `ends` its `ends`, `past_due_since` and `paused_why` null, `customer_id` and `subscription_id` its ids, `checkout_id` null. A `comp` account keeps its state and plan and only the ids are kept. |
  | `past_due` | from `active`: `past_due`, `past_due_since` now, and `paymentLetter` (`now`) to the owner in the same transaction. From anything else: nothing. |
  | `ended` | `subscription_id` null and `ends` true. From `active` with `paid_through` still ahead: stays `active` (the clock pauses it when that time is over). From `active` with none ahead: `paused` (`ended`) and `pausedLetter`. From `past_due`: stays, and its grace runs on. From anything else: nothing more. |

  A subscription that is not the account's present one (`subscription_id` is set and is another id) is applied only when it is `active`: an old subscription ending never undoes a new one. Every state change sets `updated_at`. This table and `setComp`, `setPaused` and the clock (Task 11) are everything that writes `state`.
- **`startCheckout`**: `me.isOwner` or `forbidden` `ownerOnly(<owner's name>)`; `raw.plan` a plan's id or the field message `plan`; a `comp` account is `conflict` `comp`; a row with a `subscription_id` is `conflict` `usePortal`. Then `provider.startCheckout({ accountId, plan, email: me.email, customerId: row.customer_id, successUrl: `${publicUrl}/account?checkout=${CHECKOUT_MARK}`, cancelUrl: `${publicUrl}/account?left=1` })`, and `update core.billing set checkout_id = $2, checkout_at = $3`. `ProviderDown` anywhere in this file is answered `busy` `providerDown` and logged with the provider's name and the error's message only.
- **`openPortal`**: the owner; a row with no `customer_id` is `conflict` `noDetails`; `provider.openPortal({ customerId, returnUrl: `${publicUrl}/account` })`.
- **`confirmCheckout`**: the owner; `raw.checkout` text of 1 to 200 characters or the field message `checkout`; `provider.checkout(id)`; none, or one whose `accountId` is not `me.accountId`, is `notFound()`. Paid with a subscription: `provider.subscription(...)` and `applySubscription`. Not paid: nothing changes. It answers `billingOf`.
- **`billingOf`**: one statement over `core.billing` and `core.accounts`. `usage` as in `standingOf`; `trialDaysLeft` in a trial; `nextPaymentOn` the day of `paid_through` when `active` and not `ends`; `endsOn` that day when `active` and `ends`; `payBy` when `past_due`; `hasPaymentDetails` is `customer_id is not null`; `waiting` is `checkout_id is not null and checkout_at > now - 1 hour`.
- **`receiveEvent`**: `provider.readEvent(raw, signature, now())`, then `insert into core.payment_events (id, type, subscription_id, checkout_id) values ($1, $2, $3, $4) on conflict (id) do nothing`. Nothing else: the route answers as soon as the row is in.
- **`applyEvents`**: `select id, type, subscription_id, checkout_id, received_at from core.payment_events where applied_at is null order by received_at, id limit 100`; for each, in order:
  - with a `checkout_id`: `provider.checkout(id)`; none or no `accountId` is noted `no account` and done; paid with a subscription, the subscription is read and applied to that account.
  - else with a `subscription_id`: `provider.subscription(id)`; none is noted `gone` and done. Its account is the row `where subscription_id = $1 or customer_id = $2`; when there is none yet (the checkout's own event has not been applied) the event is left unapplied with the note `waiting for its account`, and after 24 hours is noted `given up`, done, and logged as an error.
  - anything else is noted `nothing to apply` and done.
  - `ProviderDown` ends the pass with everything from that event on still unapplied; the next pass takes them.

  "Done" is `update core.payment_events set applied_at = $2, note = $3 where id = $1`. Because each event is applied by reading what is true now, the same event twice, two events in the wrong order, and an event that says less than the provider knows all leave the account as the provider has it.
- **`setComp`**: with a plan, `state = 'comp'`, `plan`, `record_cap = cap ?? null`, `paused_why` null. With null: back to `paused` with why `trial` when the row has no `subscription_id`, else the subscription is read and applied. **`setPaused(true)`**: `paused` with why `operator` and `pausedLetter`. **`setPaused(false)`**: with a `subscription_id` the subscription is read and applied from `active`; without, `trial` when `trial_ends_at` is ahead, else `paused` with why `trial` stays.
- **Routes** (`server/src/billing/routes.ts`; its deps gain `billing: Billing`): `GET /api/account/billing` (the owner, else 403 `ownerOnly`; `billingOf`), `POST /api/account/billing/checkout`, `POST /api/account/billing/portal`, `POST /api/account/billing/confirm`, each behind `app.requireUser`. `POST /api/billing/events` is registered in a plugin of its own whose content-type parser hands `application/json` over as a `Buffer` (`{ parseAs: 'buffer' }`, body limit 1 MB), so the signature is checked over the bytes as they came; `BadDelivery` is 400 `invalid` `BILLING_MESSAGES.delivery`; otherwise `{ received: true }`, and `billing.drainEvents()` is started without being waited for. The stand-in's routes of Task 9 are registered when `billing.provider` is a `StandinProvider`.
- **`makeBilling`**: the provider is `new StandinProvider({ pool, publicUrl, now })` for `payments: 'standin'` (`stripe` is Task 15's); its `deliver` is `receiveEvent` followed by a nudge of the event pass. `drainEvents()` is `applyEvents`, one pass at a time (a call while one is going joins it). `start()` starts the mail worker and a pass of events every minute (`startSweeper(() => drainEvents(), 60_000)`); `stop()` stops both and waits. `server/src/main.ts` makes it in place of Task 2's own `MailWorker` (`const billing = makeBilling({ pool, config, mailer, log })`), gives `buildApp` `mail: billing.mail` and `billing`, calls `billing.start()` after `server.listen`, and `stopOnSignals` gets `{ what: 'billing and mail', stop: () => billing.stop() }`.
- `server/test/harness.ts`: the harness makes a `Billing` with its pool, mailer and clock, never started; `Harness.mail` is its mail worker, `Harness.provider` its `StandinProvider`, whose `deliver` only stores (`receiveEvent`), so a test decides when events are applied with `h.billing.drainEvents()`.
- Lock order: `applySubscription` takes the billing row alone, then a `core.mail` row.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/billing-service.test.ts
import { applyEvents, applySubscription, confirmCheckout, openPortal, receiveEvent, setComp, setPaused, startCheckout } from '../src/billing/service.js';
import { billingOf } from '../src/billing/standing.js';
import { ProviderDown, signatureFor } from '../src/billing/provider.js';
import type { StandinProvider } from '../src/billing/standin.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const NOW = new Date('2026-12-07T15:00:00Z');
async function account(h: Harness, email = 'dana@example.com') {
  const o = await h.signUpVerified(email, 'Calaway Farms');
  const me = { userId: o.userId, email, accountId: o.accountId, accountName: 'Calaway Farms', isOwner: true };
  const state = async () => (await h.pool.query<{ state: string; plan: string; why: string | null }>('select state, plan, paused_why as why from core.billing where account_id = $1', [o.accountId])).rows[0]!;
  return { o, me, state };
}
const idOf = (url: string) => url.split('/').at(-1)!;
/** Pays for a plan the way a person does: leaves, pays on the stand-in, comes back. Answers the subscription's id. */
async function subscribe(h: Harness, me: Parameters<typeof startCheckout>[1], plan = 'starter') {
  const leave = await startCheckout(h.billing.deps, me, { plan });
  await (h.provider as StandinProvider).pay(idOf(leave.url));
  await confirmCheckout(h.billing.deps, me, { checkout: idOf(leave.url) });
  return (await h.pool.query<{ id: string }>('select subscription_id as id from core.billing where account_id = $1', [me.accountId])).rows[0]!.id;
}
const mails = async (h: Harness) => { await h.mail.drain(); return h.mailer.sent.map((m) => m.subject).filter((s) => s !== 'Verify your email address'); };

test('adding payment details: leave, pay, come back, and the account is active with the day of its next payment', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const leave = await startCheckout(h.billing.deps, a.me, { plan: 'starter' });
  expect(leave.url).toMatch(/^http:\/\/localhost:5173\/api\/standin\/checkout\/sc_/);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'trial', waiting: true, hasPaymentDetails: false });
  await h.provider.pay(idOf(leave.url));
  const back = await confirmCheckout(h.billing.deps, a.me, { checkout: idOf(leave.url) });
  expect(back).toEqual({ state: 'active', pausedWhy: null, plan: 'starter', usage: { records: 0, cap: 5000, level: 'ok' }, trialDaysLeft: null,
    nextPaymentOn: '2027-01-07', endsOn: null, payBy: null, hasPaymentDetails: true, waiting: false });
  // Confirmed again, by the page or by the event, nothing changes.
  await confirmCheckout(h.billing.deps, a.me, { checkout: idOf(leave.url) });
  expect(await h.billing.drainEvents()).toBe(1);
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
});

test('coming back confirms from the provider, never from the address', async () => {
  const h = await makeHarness({ now: () => NOW });
  const [a, b] = [await account(h), await account(h, 'other@example.com')];
  const mine = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'farm' })).url);
  // Not paid: still waiting, still a trial.
  expect(await confirmCheckout(h.billing.deps, a.me, { checkout: mine })).toMatchObject({ state: 'trial', waiting: true });
  // Someone else's checkout, paid or not, is nothing to this account; nor is an id nobody has.
  const theirs = idOf((await startCheckout(h.billing.deps, b.me, { plan: 'farm' })).url);
  await h.provider.pay(theirs);
  for (const checkout of [theirs, 'sc_nope']) await expect(confirmCheckout(h.billing.deps, a.me, { checkout })).rejects.toMatchObject({ code: 'not_found' });
  for (const checkout of ['', 'x'.repeat(201), 7, null]) {
    await expect(confirmCheckout(h.billing.deps, a.me, { checkout })).rejects.toMatchObject({ code: 'invalid', fields: { checkout: 'That is not a page this account came back from' } });
  }
  expect((await a.state()).state).toBe('trial');
  // A person who never comes back is still marked paid, by the event.
  await h.provider.pay(mine);
  expect(await h.billing.drainEvents()).toBe(2);
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
});

test('an event is stored once and applied by reading the subscription again, so a repeat and a wrong order change nothing wrongly', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.billing.drainEvents();
  const deliver = async (id: string, type: string) => {
    const raw = Buffer.from(JSON.stringify({ id, type, subscriptionId: sub, checkoutId: null }));
    await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', NOW));
  };
  // The card fails at the provider, and nothing is delivered; then an older "paid" arrives, twice, before the "failed".
  h.provider.silent = true;
  await h.provider.fail(sub);
  await deliver('se_old', 'payment.paid');
  await deliver('se_old', 'payment.paid');
  expect((await h.pool.query('select count(*)::int as n from core.payment_events where id = $1', ['se_old'])).rows).toEqual([{ n: 1 }]);
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await a.state()).state).toBe('past_due');
  await deliver('se_new', 'payment.failed');
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await a.state()).state).toBe('past_due');
  expect(await mails(h)).toEqual(['A payment for Calaway Farms failed']);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'past_due', payBy: '2026-12-21', hasPaymentDetails: true });
  // Put right at the provider: the next thing it tells, whatever it is, makes the account active again.
  await h.provider.fix(sub);
  await deliver('se_any', 'subscription.updated');
  await h.billing.drainEvents();
  expect((await a.state()).state).toBe('active');
  // A delivery that is not the provider's stores nothing.
  await expect(receiveEvent(h.billing.deps, Buffer.from('{}'), 't=1,v1=00')).rejects.toThrow();
  expect((await h.pool.query('select count(*)::int as n from core.payment_events')).rows[0].n).toBe(4);
});

test('an event for a subscription no account has yet waits, and is applied once its checkout is known', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const checkout = idOf((await startCheckout(h.billing.deps, a.me, { plan: 'starter' })).url);
  h.provider.silent = true;
  await h.provider.pay(checkout);
  const sub = (await h.provider.checkout(checkout))!.subscriptionId!;
  const send = async (id: string, body: object) => { const raw = Buffer.from(JSON.stringify({ id, ...body })); await receiveEvent(h.billing.deps, raw, signatureFor(raw, 'standin-secret', now)); };
  await send('se_1', { type: 'subscription.updated', subscriptionId: sub, checkoutId: null });
  expect(await h.billing.drainEvents()).toBe(0);
  expect((await h.pool.query('select note, applied_at from core.payment_events')).rows).toEqual([{ note: 'waiting for its account', applied_at: null }]);
  expect((await a.state()).state).toBe('trial');
  await send('se_2', { type: 'checkout.completed', subscriptionId: sub, checkoutId: checkout });
  // The checkout's event is applied, and the one that waited is applied by the pass after it.
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await a.state()).state).toBe('active');
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await h.pool.query('select count(*)::int as n from core.payment_events where applied_at is null')).rows).toEqual([{ n: 0 }]);
  // One that never finds an account is given up after a day, in the open.
  await send('se_3', { type: 'subscription.updated', subscriptionId: (await subscribeElsewhere(h)), checkoutId: null });
  now = new Date(NOW.getTime() + 86_400_001);
  expect(await h.billing.drainEvents()).toBe(1);
  expect((await h.pool.query("select note from core.payment_events where id = 'se_3'")).rows).toEqual([{ note: 'given up' }]);
});

test('a plan moved up takes effect when the provider says so, and records can be added at once', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.pool.query('update core.billing set record_count = 5000 where account_id = $1', [a.o.accountId]);
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage).toEqual({ records: 5000, cap: 5000, level: 'full' });
  await h.provider.move(sub, 'farm');
  expect((await a.state()).plan).toBe('starter');            // not until it is told and applied
  await h.billing.drainEvents();
  expect(await a.state()).toMatchObject({ state: 'active', plan: 'farm' });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).usage).toEqual({ records: 5000, cap: 25000, level: 'ok' });
});

test('a plan stopped with time paid for stays active until then; with none, the account is paused and the owner told', async () => {
  let now = NOW;
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.provider.stop(sub, 'period');
  await h.billing.drainEvents();
  expect(await billingOf(h.pool, a.o.accountId, () => now)).toMatchObject({ state: 'active', nextPaymentOn: null, endsOn: '2027-01-07' });
  await h.provider.stop(sub, 'now');
  await h.billing.drainEvents();
  expect(await billingOf(h.pool, a.o.accountId, () => now)).toMatchObject({ state: 'active', endsOn: '2027-01-07' });
  // A new plan can be paid for now; the old one ending later does not undo it.
  const again = await subscribe(h, a.me, 'farm');
  expect(again).not.toBe(sub);
  expect(await applySubscription(h.billing.deps, a.o.accountId, (await h.provider.subscription(sub))!)).toBe('active');
  expect(await a.state()).toEqual({ state: 'active', plan: 'farm', why: null });
  // Ended with nothing paid ahead: paused, with one letter.
  now = new Date('2027-03-01T00:00:00Z');
  await h.provider.stop(again, 'now');
  await h.billing.drainEvents();
  expect(await a.state()).toEqual({ state: 'paused', plan: 'farm', why: 'ended' });
  expect(await mails(h)).toEqual(['Calaway Farms is paused']);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The plan of Calaway Farms has ended\.\n\nThe account is paused: everyone can still sign in and read, export and print everything, but nothing can be added or changed\. Nothing has been deleted and nothing will be\.\n\nTo carry on, add or update the payment details: http:\/\/localhost:5173\/account\n\n--\n/);
  // Paying again restores it at once.
  await subscribe(h, a.me, 'starter');
  expect(await a.state()).toEqual({ state: 'active', plan: 'starter', why: null });
});

test('a card that fails and is never put right leaves the grace running even when the provider gives up', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  const sub = await subscribe(h, a.me);
  await h.provider.fail(sub);
  await h.billing.drainEvents();
  await h.provider.stop(sub, 'now');
  await h.billing.drainEvents();
  expect(await a.state()).toEqual({ state: 'past_due', plan: 'starter', why: null });
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ payBy: '2026-12-21' });
});

test('only the owner; what each state refuses; a provider that is down changes nothing', async () => {
  const h = await makeHarness({ now: () => NOW });
  const a = await account(h);
  await h.pool.query("update core.users set name = 'Dana Reyes' where id = $1", [a.o.userId]);
  const member = { ...a.me, userId: (await h.invitedMember(a.o.cookie, 'sam@example.com')).userId, email: 'sam@example.com', isOwner: false };
  const only = { code: 'forbidden', message: "Only Dana Reyes, the account's owner, can see the plan and payments." };
  await expect(startCheckout(h.billing.deps, member, { plan: 'starter' })).rejects.toMatchObject(only);
  await expect(openPortal(h.billing.deps, member)).rejects.toMatchObject(only);
  await expect(confirmCheckout(h.billing.deps, member, { checkout: 'sc_1' })).rejects.toMatchObject(only);
  for (const plan of ['gold', '', null, 5]) await expect(startCheckout(h.billing.deps, a.me, { plan })).rejects.toMatchObject({ code: 'invalid', fields: { plan: 'Choose one of the plans' } });
  await expect(openPortal(h.billing.deps, a.me)).rejects.toMatchObject({ code: 'conflict', message: 'This account has no payment details yet. Use Add payment details.' });
  const down = { ...h.billing.deps, provider: { ...h.provider, startCheckout: async () => { throw new ProviderDown('secret detail'); } } as never };
  await expect(startCheckout(down, a.me, { plan: 'starter' })).rejects.toMatchObject({ code: 'busy', message: "The payment provider can't be reached right now. Try again in a moment." });
  expect((await billingOf(h.pool, a.o.accountId, () => NOW)).waiting).toBe(false);
  await subscribe(h, a.me);
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'conflict', message: 'This account already has payment details. Use Change plan.' });
  expect((await openPortal(h.billing.deps, a.me)).url).toMatch(/\/api\/standin\/portal\/sp_/);
  // The operator's hand: a plan with nothing to pay, a cap of its own, and a pause.
  await setComp(h.billing.deps, a.o.accountId, 'operation', 250_000);
  expect(await billingOf(h.pool, a.o.accountId, () => NOW)).toMatchObject({ state: 'comp', plan: 'operation', usage: { cap: 250000 } });
  await expect(startCheckout(h.billing.deps, a.me, { plan: 'farm' })).rejects.toMatchObject({ code: 'conflict', message: "This account's plan was set for it by Shortline, so there is nothing to pay or change here." });
  await setPaused(h.billing.deps, a.o.accountId, true);
  expect(await a.state()).toMatchObject({ state: 'paused', why: 'operator' });
  await setPaused(h.billing.deps, a.o.accountId, false);
  expect((await a.state()).state).toBe('active');
});
```

(`subscribeElsewhere` makes a subscription at the stand-in for an account id that is no account's: three lines in the test file, a `startCheckout` on the provider itself with a random uuid and a `pay`.)

```ts
// server/test/billing-routes.test.ts
import { signatureFor } from '../src/billing/provider.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('the account’s billing over HTTP: the owner’s only, a plan paid for through the stand-in’s page, and back', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('dana@example.com');
  const member = await h.invitedMember(o.cookie, 'sam@example.com');
  const call = (cookie: string | null, method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  expect((await call(o.cookie, 'GET', '/api/account/billing')).json()).toMatchObject({ state: 'trial', plan: 'starter', trialDaysLeft: 30, waiting: false });
  for (const [method, url] of [['GET', '/api/account/billing'], ['POST', '/api/account/billing/checkout'], ['POST', '/api/account/billing/portal'], ['POST', '/api/account/billing/confirm']] as const) {
    expect([url, (await call(member.cookie, method, url, method === 'POST' ? {} : undefined)).statusCode, (await call(null, method, url)).statusCode]).toEqual([url, 403, 401]);
  }
  const { url } = (await call(o.cookie, 'POST', '/api/account/billing/checkout', { plan: 'starter' })).json();
  const path = new URL(url).pathname;
  const page = await h.app.inject({ method: 'GET', url: path });
  expect([page.statusCode, page.headers['content-type'], page.headers['cache-control']]).toEqual([200, 'text/html; charset=utf-8', 'no-store']);
  const paid = await h.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'do=pay' });
  expect(paid.statusCode).toBe(303);
  const back = new URL(String(paid.headers.location));
  expect([back.pathname, back.searchParams.get('checkout')]).toEqual(['/account', path.split('/').at(-1)]);
  expect((await call(o.cookie, 'POST', '/api/account/billing/confirm', { checkout: back.searchParams.get('checkout') })).json()).toMatchObject({ state: 'active', hasPaymentDetails: true });
  expect((await h.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'do=dance' })).statusCode).toBe(422);
  expect((await h.app.inject({ method: 'GET', url: '/api/standin/checkout/sc_nope' })).statusCode).toBe(404);
});

test('the provider’s deliveries: read from the bytes as they came, stored once, answered at once, refused when they are not its', async () => {
  const h = await makeHarness();
  const body = JSON.stringify({ id: 'se_1', type: 'payment.paid', subscriptionId: 'ss_none', checkoutId: null });
  const post = (payload: string, signature?: string) => h.app.inject({ method: 'POST', url: '/api/billing/events', payload,
    headers: { 'content-type': 'application/json', ...(signature ? { 'stripe-signature': signature } : {}) } });
  const good = signatureFor(Buffer.from(body), 'standin-secret', new Date());
  expect([(await post(body, good)).statusCode, (await post(body, good)).json()]).toEqual([200, { received: true }]);
  expect((await h.pool.query('select id, type from core.payment_events')).rows).toEqual([{ id: 'se_1', type: 'payment.paid' }]);
  // The same event with its spaces changed is not what was signed.
  for (const res of [await post(body), await post(body.replace('":"', '": "'), good), await post('not json', good), await post(body, 't=1,v1=00')]) {
    expect([res.statusCode, res.json()]).toEqual([400, { error: { code: 'invalid', message: 'That delivery could not be read' } }]);
  }
  expect((await h.pool.query('select count(*)::int as n from core.payment_events')).rows).toEqual([{ n: 1 }]);
  // Every other route still reads JSON as JSON.
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@example.com', password: 'y' } })).statusCode).toBe(401);
});
```

The signature travels in the header `stripe-signature` for both providers, so one route serves both and the reverse proxy needs one rule.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- billing-service.test billing-routes.test`
Expected: FAIL, cannot find module `../src/billing/service.js`.

- [ ] **Step 3: Write `service.ts`, `billingOf`, the two letters, the routes, `start.ts`; `main.ts` and the harness**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line. `server/test/shutdown.test.ts` changes no expectation: `others` is as stage 6 made it.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: payment details are added and changed on the provider's pages, and what the provider says is stored once and applied by reading it again"
```

---

### Task 11 (S): The billing clock: the trial and the grace run out, their emails, the nightly recount

**Files:**
- Create: `server/src/billing/clock.ts`, `server/test/billing-clock.test.ts`
- Modify: `server/src/billing/start.ts` (the clock started and stopped with the rest; `Billing.tick`), `server/src/billing/routes.ts` (the dev route `POST /api/dev/billing/tick`), `server/src/mail/letters.ts` (`trialLetter`), `server/test/harness.ts` (`Harness.billing.tick`)
- Test: `server/test/billing-clock.test.ts`

**Interfaces:**
- Consumes: Task 10 (`BillingDeps`, `applySubscription`, the letters); Task 4 (`recount`); `TRIAL_REMINDER_DAYS`, `DUE_REMINDER_DAYS`, `GRACE_DAYS`, `daysLeft`; `startSweeper`.
- Produces:

```ts
// server/src/billing/clock.ts
/** The key of the advisory lock a tick holds, so two server processes never both send a reminder or pause an account. */
export const BILLING_LOCK = 8_081_301;
export const TICK_EVERY_MS = 600_000;                 // ten minutes
export const RECOUNTS_PER_TICK = 25;
export interface TickResult { reminded: number; paused: number; reread: number; recounted: number; drift: number }
/**
 * One tick. For every account, or for the one named: reminds a trial that is ending and a payment that is still failing,
 * pauses what has run out, reads again from the provider an active account whose paid day has passed, and recounts the
 * accounts not counted for a day. Answers what it did, or null when another process holds the lock. A tick for one
 * named account takes no lock (tests and the dev route).
 */
export async function billingTick(deps: BillingDeps, opts?: { accountId?: string }): Promise<TickResult | null>;
// server/src/mail/letters.ts
export function trialLetter(a: { publicUrl: string; to: string; accountName: string; endsOn: string; days: 7 | 1 }): Letter;
```

- **The lock** is a session lock on a connection of the tick's own: `select pg_try_advisory_lock($1)`, the work, `select pg_advisory_unlock($1)` in `finally`. No transaction is held across accounts or across a call to the provider.
- **What a tick does**, each account's part in a transaction of its own that takes the billing row `for no key update` first and reads its state again there:
  1. **A trial** (`state = 'trial'`): with `left = daysLeft(trial_ends_at, now)`: `left` of 0 pauses it, why `trial`. Otherwise the smallest `d` of `TRIAL_REMINDER_DAYS` with `left <= d`, if there is one: `insert into core.billing_notices (account_id, kind, key) values ($1, 'trial' || d, <trial_ends_at as text>) on conflict do nothing`, and when a row went in, `trialLetter` to the owner in the same transaction. So each reminder is sent once however often the clock runs, and a server that was down over day 7 sends the day's reminder that is due now, never two.
  2. **A failing payment** (`state = 'past_due'`): with `days` the whole days since `past_due_since`: `days >= GRACE_DAYS` pauses it, why `unpaid`. Otherwise the largest `r` of `DUE_REMINDER_DAYS` with `days >= r`: a notice `due<r>` keyed by `past_due_since`, and `paymentLetter` (`day7`, `day13`).
  3. **A plan that was stopped** (`state = 'active'`, `ends`, `paid_through <= now`): paused, why `ended`.
  4. **An active account past its paid day** (`state = 'active'`, not `ends`, `paid_through < now - 1 day`, a `subscription_id`): outside any transaction, `provider.subscription(id)`; none is applied as `ended`; `applySubscription`. `ProviderDown` is logged and the account is left for the next tick.
  5. **The recount**: up to `RECOUNTS_PER_TICK` accounts `where recounted_at is null or recounted_at < now - 1 day order by recounted_at nulls first`, each by `recount`; `drift` is the sum of the differences' sizes.
  6. **What is no longer needed**: sent mail older than 30 days, applied events older than 90 days and notices older than 400 days are deleted.

  Pausing is `update core.billing set state = 'paused', paused_why = $2, updated_at = $3 where account_id = $1 and state not in ('paused', 'comp')` and, when a row changed, `pausedLetter` in the same transaction. A `comp` account is never reminded, paused or read again.
- `Billing` gains `tick(accountId?: string): Promise<TickResult | null>`; `start()` also runs it every `TICK_EVERY_MS` (`startSweeper`), and `stop()` waits for the one in progress. The dev route `POST /api/dev/billing/tick` (`config.devMode` only) takes `{ accountId, now }`, a uuid of an account and an ISO instant (anything else `invalid`, `That request could not be read`), runs `billingTick({ ...deps, now: () => new Date(now) }, { accountId })` and answers `{ changed }`, the sum of `reminded`, `paused` and `reread`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/billing-clock.test.ts
import { BILLING_LOCK, billingTick } from '../src/billing/clock.js';
import { confirmCheckout, setComp, startCheckout } from '../src/billing/service.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const DAY = 86_400_000;
async function account(h: Harness, email = 'dana@example.com') {
  const o = await h.signUpVerified(email, 'Calaway Farms');
  const me = { userId: o.userId, email, accountId: o.accountId, accountName: 'Calaway Farms', isOwner: true };
  const row = async () => (await h.pool.query<{ state: string; why: string | null; ends_at: Date; since: Date | null; paid: Date | null }>(
    'select state, paused_why as why, trial_ends_at as ends_at, past_due_since as since, paid_through as paid from core.billing where account_id = $1', [o.accountId])).rows[0]!;
  return { o, me, row };
}
const tickAt = (h: Harness, at: Date, accountId?: string) => billingTick({ ...h.billing.deps, now: () => at }, accountId ? { accountId } : undefined);
const subjects = async (h: Harness) => { await h.mail.drain(); return h.mailer.sent.map((m) => m.subject).filter((s) => s !== 'Verify your email address'); };
async function subscribe(h: Harness, me: Parameters<typeof startCheckout>[1]) {
  const id = (await startCheckout(h.billing.deps, me, { plan: 'starter' })).url.split('/').at(-1)!;
  await h.provider.pay(id);
  await confirmCheckout(h.billing.deps, me, { checkout: id });
  return (await h.provider.checkout(id))!.subscriptionId!;
}

test('a trial: one email at 7 days left and one at 1, however often the clock runs, then paused at its end with one more', async () => {
  const h = await makeHarness();
  const a = await account(h);
  const end = (await a.row()).ends_at.getTime();
  const at = (daysBefore: number, ms = 0) => new Date(end - daysBefore * DAY + ms);
  expect(await tickAt(h, at(8))).toMatchObject({ reminded: 0, paused: 0 });
  expect(await tickAt(h, at(7))).toMatchObject({ reminded: 1 });
  expect(await tickAt(h, at(7, 60_000))).toMatchObject({ reminded: 0 });
  expect(await tickAt(h, at(3))).toMatchObject({ reminded: 0 });
  expect(await tickAt(h, at(1))).toMatchObject({ reminded: 1 });
  expect(await tickAt(h, at(0, -1))).toMatchObject({ reminded: 0, paused: 0 });
  expect((await a.row()).state).toBe('trial');
  expect(await tickAt(h, at(0))).toMatchObject({ paused: 1 });
  expect(await tickAt(h, at(-5))).toMatchObject({ paused: 0 });
  expect(await a.row()).toMatchObject({ state: 'paused', why: 'trial' });
  expect(await subjects(h)).toEqual(['Your Shortline trial ends in 7 days', 'Your Shortline trial ends tomorrow', 'Calaway Farms is paused']);
  const first = h.mailer.sent.find((m) => m.subject === 'Your Shortline trial ends in 7 days')!.text;
  expect(first).toMatch(/^The trial of Calaway Farms ends on \d{4}-\d{2}-\d{2}\. To carry on after that day, add payment details: http:\/\/localhost:5173\/account\n\nThe Starter plan is \$29 a month for up to 5,000 records, with as many people as you like\.\n\nIf you do nothing, the account is paused after that day: everything stays where it is and can still be read, exported and printed, and adding payment details brings it back\.\n\n--\n/);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The trial of Calaway Farms has ended\./);
});

test('a server that was down over day 7 sends the reminder that is due now, never two', async () => {
  const h = await makeHarness();
  const a = await account(h);
  const end = (await a.row()).ends_at.getTime();
  expect(await tickAt(h, new Date(end - DAY / 2))).toMatchObject({ reminded: 1 });
  expect(await subjects(h)).toEqual(['Your Shortline trial ends tomorrow']);
});

test('a failing payment: reminders on day 7 and day 13, paused after day 14; put right on day 10, it is active and reminded no more', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h), await account(h, 'paid@example.com')];
  const subs = [await subscribe(h, a.me), await subscribe(h, b.me)];
  for (const s of subs) await h.provider.fail(s);
  await h.billing.drainEvents();
  const since = (await a.row()).since!.getTime();
  const on = async (day: number, ms = 0) => { now = new Date(since + day * DAY + ms); return tickAt(h, now); };
  expect(await on(6)).toMatchObject({ reminded: 0 });
  expect(await on(7)).toMatchObject({ reminded: 2 });
  expect(await on(8)).toMatchObject({ reminded: 0 });
  await on(10);
  await h.provider.fix(subs[1]!);
  await h.billing.drainEvents();
  expect((await b.row()).state).toBe('active');
  expect(await on(13)).toMatchObject({ reminded: 1 });
  expect(await on(14, -1)).toMatchObject({ paused: 0 });
  expect(await on(14)).toMatchObject({ paused: 1 });
  expect([await a.row(), (await b.row()).state]).toEqual([expect.objectContaining({ state: 'paused', why: 'unpaid' }), 'active']);
  await h.mail.drain();
  const mine = h.mailer.sent.filter((m) => m.to === 'dana@example.com' && m.subject !== 'Verify your email address').map((m) => m.subject);
  expect(mine).toEqual(['A payment for Calaway Farms failed', 'A payment for Calaway Farms is still unpaid', 'Tomorrow is the last day to pay for Calaway Farms', 'Calaway Farms is paused']);
  expect(h.mailer.sent.at(-1)!.text).toMatch(/^The payment for Calaway Farms was not put right in time\./);
  // Paid after all, it is restored at once.
  await h.provider.fix(subs[0]!);
  await h.billing.drainEvents();
  expect((await a.row()).state).toBe('active');
});

test('a plan that was stopped is paused once its paid time is over, and not a moment before', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const a = await account(h);
  await h.provider.stop(await subscribe(h, a.me), 'period');
  await h.billing.drainEvents();
  const paid = (await a.row()).paid!.getTime();
  now = new Date(paid - 1);
  expect(await tickAt(h, now)).toMatchObject({ paused: 0 });
  now = new Date(paid);
  expect(await tickAt(h, now)).toMatchObject({ paused: 1 });
  expect(await a.row()).toMatchObject({ state: 'paused', why: 'ended' });
});

test('an active account past its paid day is read again from the provider: a renewal never told is found, and so is an end', async () => {
  let now = new Date('2026-12-07T15:00:00Z');
  const h = await makeHarness({ now: () => now });
  const [a, b] = [await account(h), await account(h, 'gone@example.com')];
  const [renewed, ended] = [await subscribe(h, a.me), await subscribe(h, b.me)];
  h.provider.silent = true;
  await h.provider.renew(renewed);
  await h.provider.stop(ended, 'now');
  now = new Date('2027-01-08T15:00:01Z');                     // a day and a second past the paid day
  expect(await tickAt(h, now)).toMatchObject({ reread: 2 });
  expect((await a.row()).paid!.toISOString()).toBe('2027-02-07T15:00:00.000Z');
  expect(await b.row()).toMatchObject({ state: 'paused', why: 'ended' });
  expect(await tickAt(h, now)).toMatchObject({ reread: 0 });
});

test('the nightly recount takes each account once a day, corrects drift and reports it', async () => {
  const h = await makeHarness();
  const a = await account(h);
  await h.pool.query('update core.billing set record_count = 7 where account_id = $1', [a.o.accountId]);
  const at = new Date();
  expect(await tickAt(h, at)).toMatchObject({ recounted: 1, drift: 7 });
  expect(await tickAt(h, new Date(at.getTime() + DAY - 1))).toMatchObject({ recounted: 0 });
  expect(await tickAt(h, new Date(at.getTime() + DAY + 1))).toMatchObject({ recounted: 1, drift: 0 });
  expect((await h.pool.query('select record_count::int as n from core.billing')).rows).toEqual([{ n: 0 }]);
});

test('two clocks at once: one does the work; a comp account is left alone; a tick for one account touches no other', async () => {
  const h = await makeHarness();
  const [a, b] = [await account(h), await account(h, 'comp@example.com')];
  await setComp(h.billing.deps, b.o.accountId, 'farm');
  const late = new Date((await a.row()).ends_at.getTime() + DAY);
  const holder = await h.pool.connect();
  try {
    await holder.query('select pg_advisory_lock($1)', [BILLING_LOCK]);
    expect(await tickAt(h, late)).toBeNull();
    // Named, it runs without the lock and for that account only.
    expect(await tickAt(h, late, b.o.accountId)).toMatchObject({ paused: 0, reminded: 0 });
    expect((await a.row()).state).toBe('trial');
  } finally {
    await holder.query('select pg_advisory_unlock($1)', [BILLING_LOCK]);
    holder.release();
  }
  expect(await tickAt(h, late)).toMatchObject({ paused: 1 });
  expect([(await a.row()).state, (await b.row()).state]).toEqual(['paused', 'comp']);
  const dev = await h.app.inject({ method: 'POST', url: '/api/dev/billing/tick', payload: { accountId: a.o.accountId, now: late.toISOString() } });
  expect([dev.statusCode, dev.json()]).toEqual([200, { changed: 0 }]);
  expect((await h.app.inject({ method: 'POST', url: '/api/dev/billing/tick', payload: { accountId: 'x', now: 'soon' } })).statusCode).toBe(422);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- billing-clock.test`
Expected: FAIL, cannot find module `../src/billing/clock.js`.

- [ ] **Step 3: Write `clock.ts` and `trialLetter`; the clock in `start.ts`; the dev route; `Harness.billing.tick`**

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a clock reminds a trial that is ending and a payment that is failing, pauses what has run out, and recounts every account nightly"
```

---

### Task 12 (W): The account page

**Files:**
- Create: `web/src/account/AccountPage.tsx`, `web/src/account/AccountPage.test.tsx`
- Modify: `web/src/account/api.ts` (`useBilling`, `leave`, the three requests), `web/src/App.tsx` (the route `/account`; the header's `Account` link, before `Sign out`), `web/src/styles.css`
- Modify (expectations change): `web/src/App.test.tsx`, wherever a test lists the header's controls for a signed-in person: the link `Account` now stands before `Sign out`.
- Test: `web/src/account/AccountPage.test.tsx`

**Interfaces:**
- Consumes: `AccountBilling`, `Standing`, `Leave`, `PLANS`, `planLine`, `nextPlanText`, `stateWords`, `usedText`, `capLine`, `BILLING_MESSAGES` (Task 1); `useStanding`, `BILLING_KEY`, the fixtures (Task 6); `api`, `ApiFailure`; `Page` (`web/src/ui.tsx`); `holdProps` (`web/src/tables/hold.ts`); `appReload` (`web/src/auth/AuthProvider.tsx`) as the model for `leave`.
- Produces:

```ts
// web/src/account/api.ts (added)
/** Where the browser is sent to the payment provider's page; an object so a test can watch it. */
export const leave = { to(url: string): void { window.location.assign(url); } };
export function useBilling(enabled: boolean): UseQueryResult<AccountBilling, ApiFailure>;
// web/src/account/AccountPage.tsx
export const ACCOUNT_NOT_OWNER: (ownerName: string) => string;
export const ACCOUNT_UNREAD: (message: string) => string;
export const WAIT_EVERY_MS = 3_000;      // how often a page that is waiting asks again
export const WAIT_ASKS = 20;             // how often it asks before it stops and says so
export function AccountPage();
```

- **What the page shows**, for the owner, under the heading `Account` (focusable, as `Page`'s `headingRef` makes it):
  - a status line (`role="status"`, always there) that says `BILLING_MESSAGES.leaving`, `waiting`, `notYet` or `left`, or nothing;
  - **Plan**: `planLine(plan)`, then `stateWords(billing)`, then the buttons the state calls for:

    | State | Buttons |
    | --- | --- |
    | `trial`; `paused` for `trial` or `ended`; `active` and ending with no payment details being paid for | `Add payment details`, which pays for the plan chosen under **Plans** |
    | `active` | `Change plan` and `Payment details and invoices` |
    | `past_due`; `paused` for `unpaid` | `Update payment details` |
    | `comp`; `paused` for `operator` | none |

    `Add payment details` posts `POST /api/account/billing/checkout` with the chosen plan; the other three post `POST /api/account/billing/portal`; each then calls `leave.to(url)`. While a request is out every button is held (`holdProps`, a guarded handler) and keeps focus, and the status line says `Opening the payment provider's page...`. A failure is a fresh keyed alert above the buttons (`<the server's words>`), the buttons are let go, and focus stays where it was.
  - **Records**: `usedText(usage)`, and `capLine(usage)` when it has one.
  - **Plans**: the three plans, each `planLine`, the present one followed by `(your plan)`. Where `Add payment details` is offered they are radio buttons under the legend `Plan to pay for`, the chosen one at first the present plan; elsewhere a plain list, followed by `nextPlanText(plan)`.
- **Coming back.** With `?checkout=<id>` in the address the page posts `POST /api/account/billing/confirm` once, takes the id out of the address (`replace`), and puts focus on its heading once the answer is drawn. While the answer has `waiting` the status line says `Waiting for the payment provider to confirm...`, a button `Check again` is offered, and the page asks again every `WAIT_EVERY_MS` on its own, at most `WAIT_ASKS` times, after which the line says `BILLING_MESSAGES.notYet` and only `Check again` asks. It never says the plan is paid until an answer says `active`. A 404 from `confirm` is shown as the alert `That is not a page this account came back from`. With `?left=1` the line says `No payment details were added.` and the mark is taken out of the address.
- **Anyone else** (`standing.isOwner` false): the page asks for no billing and shows `ACCOUNT_NOT_OWNER(standing.ownerName)`: `The plan and payments of this account are looked after by Dana Reyes, its owner.`
- **Unread**: `ACCOUNT_UNREAD(message)` as an alert with `Try again`, which keeps focus while the read is out and shows the page when it works.
- The page reads `GET /api/account/billing` under `BILLING_KEY` and, after a `confirm` that changed the state, invalidates `STANDING_KEY`, so the line under the header follows.
- At 360 px everything is one column; the buttons are as wide as the page and 48 px tall.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/account/AccountPage.test.tsx
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, mockApiGated, owner, renderApp } from '../test-utils';
import { WAIT_ASKS, WAIT_EVERY_MS } from './AccountPage';
import { leave } from './api';
import { billing, standing, usage } from './fixtures';

const routes = (b: object, s: object = standing({ state: 'trial', trialDaysLeft: 23, usage: usage(3412) })) => ({
  'GET /api/me': { body: owner }, 'GET /api/account/standing': { body: s }, 'GET /api/account/billing': { body: b } });
const paid = billing({ state: 'active', trialDaysLeft: null, nextPaymentOn: '2027-01-06', hasPaymentDetails: true });
let went: string[];
beforeEach(() => { went = []; vi.spyOn(leave, 'to').mockImplementation((url) => { went.push(url); }); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

test('a trial: the plan, the records used, the days left, the next plan up, and one button', async () => {
  mockApi(routes(billing()));
  renderApp(<App />, '/account');
  expect(await screen.findByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  const plan = within(screen.getByRole('region', { name: 'Plan' }));
  expect(plan.getByText('Starter: 5,000 records, $29 a month')).toBeVisible();
  expect(plan.getByText('23 days left in your trial')).toBeVisible();
  expect(plan.getAllByRole('button').map((b) => b.textContent)).toEqual(['Add payment details']);
  expect(within(screen.getByRole('region', { name: 'Records' })).getByText('3,412 of 5,000 records')).toBeVisible();
  const plans = within(screen.getByRole('group', { name: 'Plan to pay for' }));
  expect(plans.getAllByRole('radio').map((r) => [(r as HTMLInputElement).checked, r.closest('label')!.textContent])).toEqual([
    [true, 'Starter: 5,000 records, $29 a month (your plan)'], [false, 'Farm: 25,000 records, $59 a month'], [false, 'Operation: 100,000 records, $119 a month']]);
  expect(screen.getByRole('link', { name: 'Account' })).toHaveAttribute('href', '/account');
});

test('Add payment details pays for the plan chosen and leaves for the provider’s page; while it is out the button is held and keeps focus', async () => {
  const gate = mockApiGated({ ...routes(billing()), 'POST /api/account/billing/checkout': { body: { url: 'https://pay.example/c/1' } } }, ['POST /api/account/billing/checkout']);
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  await user.click(await screen.findByRole('radio', { name: /^Farm:/ }));
  const button = screen.getByRole('button', { name: 'Add payment details' });
  await user.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveFocus();
  expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent("Opening the payment provider's page...");
  await user.click(button);                                 // held: a second press sends nothing
  gate('POST /api/account/billing/checkout').release();
  await waitFor(() => expect(went).toEqual(['https://pay.example/c/1']));
  const sent = fetchMock.mock.calls.map((c) => c[0] as Request).filter((r) => r.method === 'POST');
  expect(sent).toHaveLength(1);
  expect(await sent[0]!.clone().json()).toEqual({ plan: 'farm' });
});

test('a provider that cannot be reached says so, lets the button go and keeps focus on it', async () => {
  mockApi({ ...routes(billing()), 'POST /api/account/billing/checkout': { status: 503, body: { error: { code: 'busy', message: "The payment provider can't be reached right now. Try again in a moment." } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  const button = await screen.findByRole('button', { name: 'Add payment details' });
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent("The payment provider can't be reached right now. Try again in a moment.");
  expect(button).not.toHaveAttribute('aria-disabled');
  expect(button).toHaveFocus();
  expect(went).toEqual([]);
});

test('back from the provider: waiting, then paid, with focus on the heading and the address cleaned', async () => {
  const waiting = billing({ waiting: true });
  mockApi({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } });
  const user = userEvent.setup();
  const { container } = renderApp(<App />, '/account?checkout=sc_1');
  const status = await screen.findByRole('status', { name: 'Payment' });
  await waitFor(() => expect(status).toHaveTextContent('Waiting for the payment provider to confirm...'));
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
  expect(screen.queryByText(/is paid/)).toBeNull();
  expect(container.ownerDocument.location.search).toBe('');
  mockApi({ ...routes(paid, standing()), 'POST /api/account/billing/confirm': { body: paid } });
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('Your Starter plan is paid. The next payment, $29, is on 2027-01-06.')).toBeVisible();
  expect(status).toBeEmptyDOMElement();
  expect(within(screen.getByRole('region', { name: 'Plan' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Change plan', 'Payment details and invoices']);
  const confirms = fetchMock.mock.calls.map((c) => c[0] as Request).filter((r) => r.url.endsWith('/confirm'));
  expect(await confirms[0]!.clone().json()).toEqual({ checkout: 'sc_1' });
});

test('a page that is waiting asks again by itself every three seconds, and after twenty asks says so and stops', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const waiting = billing({ waiting: true });
  mockApi({ ...routes(waiting), 'POST /api/account/billing/confirm': { body: waiting } });
  renderApp(<App />, '/account?checkout=sc_1');
  const asks = () => fetchMock.mock.calls.filter((c) => (c[0] as Request).url.endsWith('/confirm')).length;
  await vi.waitFor(() => expect(asks()).toBe(1));
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS);
  await vi.waitFor(() => expect(asks()).toBe(2));
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * WAIT_ASKS);
  await vi.waitFor(() => expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent(
    'The payment provider has not confirmed yet. If you gave payment details, this page will say so once it has; nothing is charged twice.'));
  const stopped = asks();
  expect(stopped).toBe(WAIT_ASKS);
  await vi.advanceTimersByTimeAsync(WAIT_EVERY_MS * 3);
  expect(asks()).toBe(stopped);
});

test('someone else’s page, and coming back having given nothing', async () => {
  mockApi({ ...routes(billing()), 'POST /api/account/billing/confirm': { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } } });
  const first = renderApp(<App />, '/account?checkout=sc_theirs');
  expect(await screen.findByRole('alert')).toHaveTextContent('That is not a page this account came back from');
  expect(screen.getByText('23 days left in your trial')).toBeVisible();
  first.unmount();
  mockApi(routes(billing()));
  const { container } = renderApp(<App />, '/account?left=1');
  await waitFor(() => expect(screen.getByRole('status', { name: 'Payment' })).toHaveTextContent('No payment details were added.'));
  expect(container.ownerDocument.location.search).toBe('');
});

test.each([
  [billing({ state: 'past_due', trialDaysLeft: null, payBy: '2026-12-21', hasPaymentDetails: true }), 'A payment failed. Update the payment details by 2026-12-21; after that day the account is paused until it is paid.', ['Update payment details']],
  [billing({ state: 'paused', pausedWhy: 'unpaid', trialDaysLeft: null, hasPaymentDetails: true }), 'The account is paused because a payment failed and was not put right. Update the payment details to carry on; everything is still here.', ['Update payment details']],
  [billing({ state: 'paused', pausedWhy: 'trial', trialDaysLeft: null }), 'Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.', ['Add payment details']],
  [billing({ state: 'paused', pausedWhy: 'operator', trialDaysLeft: null }), 'Shortline has paused this account. Everything is still here.', []],
  [billing({ state: 'comp', plan: 'farm', trialDaysLeft: null }), 'Your Farm plan was set for you by Shortline. There is nothing to pay.', []],
  [billing({ state: 'active', trialDaysLeft: null, endsOn: '2027-01-06', hasPaymentDetails: true }), 'Your Starter plan is paid until 2027-01-06 and will not renew. After that day the account is paused until payment details are added.', ['Add payment details']],
])('each state in words, with the buttons it calls for (%#)', async (b, words, buttons) => {
  mockApi({ ...routes(b), 'POST /api/account/billing/portal': { body: { url: 'https://pay.example/p/1' } } });
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  expect(await screen.findByText(words)).toBeVisible();
  const plan = within(screen.getByRole('region', { name: 'Plan' }));
  expect(plan.queryAllByRole('button').map((x) => x.textContent)).toEqual(buttons);
  if (buttons[0] === 'Update payment details') {
    await user.click(plan.getByRole('button', { name: 'Update payment details' }));
    await waitFor(() => expect(went).toEqual(['https://pay.example/p/1']));
  }
});

test('the cap is said on the page too; anyone but the owner is told who looks after it, and asked nothing more', async () => {
  mockApi(routes(billing({ usage: usage(5000) })));
  const first = renderApp(<App />, '/account');
  expect(await within(await screen.findByRole('region', { name: 'Records' })).findByText(/^You have used all 5,000 of your records, so no more can be added\./)).toBeVisible();
  first.unmount();
  mockApi({ 'GET /api/me': { body: { ...owner, isOwner: false } }, 'GET /api/account/standing': { body: standing({ isOwner: false, usage: null }) } });
  renderApp(<App />, '/account');
  expect(await screen.findByText('The plan and payments of this account are looked after by Dana Reyes, its owner.')).toBeVisible();
  expect(screen.queryByRole('button', { name: /payment/i })).toBeNull();
  expect(fetchMock.mock.calls.some((c) => (c[0] as Request).url.endsWith('/api/account/billing'))).toBe(false);
});

test('an account that could not be read says so; Try again keeps focus and shows it when it works', async () => {
  const gate = mockApiGated({ 'GET /api/me': { body: owner }, 'GET /api/account/standing': { body: standing() },
    'GET /api/account/billing': { status: 503, body: { error: { code: 'busy', message: 'That took too long. Try again.' } } } }, ['GET /api/account/billing']);
  const user = userEvent.setup();
  renderApp(<App />, '/account');
  gate('GET /api/account/billing').release();
  expect(await screen.findByRole('alert')).toHaveTextContent("The account couldn't be read. That took too long. Try again.");
  gate('GET /api/account/billing').after = { body: billing() };
  const again = screen.getByRole('button', { name: 'Try again' });
  await user.click(again);
  expect(again).toHaveFocus();
  gate('GET /api/account/billing').release();
  expect(await screen.findByText('23 days left in your trial')).toBeVisible();
  await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Account', level: 1 })).toHaveFocus());
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- AccountPage.test`
Expected: FAIL, cannot find module `./AccountPage`.

- [ ] **Step 3: Write the page, `useBilling`, `leave`; the route and the header's link; the styles; the header expectation in `App.test.tsx`**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: the account page: the plan, the records used, the state in words, and the way to the payment provider's page and back"
```

---

### Task 13 (W): A paused account on every page, and forms that say so before they are filled in

**Files:**
- Modify: `web/src/access.ts` (`mayDesign` reads `frozen`), `web/src/account/api.ts` (`usePausedWords`), `web/src/tables/RecordPage.tsx` and `web/src/forms/FormPage.tsx` (the paused words where the role's stood), `web/src/apps/AppListPage.tsx` (`New app` only for an account that is not paused)
- Test: `web/src/access.test.ts`, `web/src/tables/RecordPage.test.tsx`, `web/src/forms/FormPage.test.tsx` (or the file stage 5 put `FormPage`'s tests in), `web/src/apps/AppListPage.test.tsx`: tests added, no expectation changed

**Interfaces:**
- Consumes: `AppDef.frozen`, `pausedRefusal`, `Standing` (Task 1); `useStanding` (Task 6); `rightsOf`, `mayDesign`, `ROLE_MESSAGES.cantAdd` and `cantChange` on `RecordPage` and `FormPage` (stage 5).
- What stage 5 built that this stands on: every page draws a control only for someone who may use it, from `rightsOf(table)` (the table's `access`) and `mayDesign(app)` (`true unless role is 'member'`); `/tables/:tableId/records/new` without `add` shows `ROLE_MESSAGES.cantAdd` and a link back and sends nothing; a form's page without `add` or `change` says `cantAdd` or `cantChange` in place of the form. The server now sends `access` with `design`, `add`, `change` and `delete` false for a paused account (Task 8), so the grid has no `New record`, a record page no `Save` and no `Delete`, a table page no `Add field`, and no upload control is drawn, with nothing changed in those pages.
- Produces:

```ts
// web/src/access.ts
export function mayDesign(app: AppDef | undefined): boolean;          // true unless role is 'member' or the app is frozen
// web/src/account/api.ts
/** The words a page says in place of a form while the account is paused, for whoever is reading; null when it is not paused or not yet known. */
export function usePausedWords(): string | null;
```

- `usePausedWords` is `pausedRefusal` for the reader (`{ owner: true }`, or `{ owner: false, ownerName }`) when `standing.state === 'paused'`.
- `RecordPage` (a new record without `add`) and `FormPage` (a new entry without `add`, a change without `change`) show `usePausedWords() ?? <the role's words>`: a paused account says it is paused, and who can restore it, before anyone types; a role that cannot add says what it said. The link back is as it was.
- `AppListPage`: the owner's `New app` is drawn only when the standing is not `paused`. The members panel is unchanged: people can still be invited.
- A page that was open when the account paused needs nothing new: its save is answered 403 with the paused words, shown as the words as they are, with what was typed kept; the 403 makes the line under the header read again (Task 6), and after a second refusal the page offers the `Reload` that reads the table and its rights again.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/access.test.ts (added)
test('a frozen app is designed by nobody', () => {
  expect([mayDesign({ id: 'a', name: 'Shop', role: 'owner', frozen: true }), mayDesign({ id: 'a', name: 'Shop', role: 'admin', frozen: true }), mayDesign({ id: 'a', name: 'Shop', role: 'owner' })]).toEqual([false, false, true]);
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added; `base` and `table` are that file's own)
const FROZEN = { design: false, add: false, change: false, delete: false, export: true, readOnly: [] };
const pausedBase = (isOwner: boolean) => ({ ...base, 'GET /api/me': { body: { ...owner, isOwner } }, 'GET /api/tables/t1': { body: { ...table, access: FROZEN } },
  'GET /api/account/standing': { body: standing({ state: 'paused', isOwner, usage: null }) } });

test('a new record in a paused account: the page says it is paused, and who can restore it, before anything is typed', async () => {
  mockApi(pausedBase(false));
  const first = renderApp(<App />, '/tables/t1/records/new');
  expect(await screen.findByText("This account is paused, so nothing can be added or changed. Dana Reyes, the account's owner, can restore it; everything is still here.")).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  first.unmount();
  mockApi(pausedBase(true));
  renderApp(<App />, '/tables/t1/records/new');
  expect(await screen.findByText('This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.')).toBeVisible();
  expect(fetchMock.mock.calls.some((c) => (c[0] as Request).method === 'POST')).toBe(false);
});

test('a role that cannot add still says what it said', async () => {
  mockApi({ ...base, 'GET /api/tables/t1': { body: { ...table, access: { ...FROZEN, change: true } } }, 'GET /api/account/standing': { body: standing() } });
  renderApp(<App />, '/tables/t1/records/new');
  expect(await screen.findByText("Your role can't add records to this table.")).toBeVisible();
});

test('a save refused because the account was paused meanwhile keeps what was typed', async () => {
  mockApi({ ...base, 'GET /api/account/standing': { body: standing() },
    'POST /api/tables/t1/records': { status: 403, body: { error: { code: 'forbidden', message: 'This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.' } } } });
  const user = userEvent.setup();
  renderApp(<App />, '/tables/t1/records/new');
  await user.type(await screen.findByLabelText('Name'), 'Fendt 724');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This account is paused, so nothing can be added or changed.');
  expect(screen.getByLabelText('Name')).toHaveValue('Fendt 724');
});
```

`FormPage` gets the same first test for `/forms/f1` (a new entry) and `/forms/f1/records/1` (a change), and `AppListPage` one: `the owner of a paused account is offered no New app, and still sees the people of the account`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- access.test RecordPage.test`
Expected: FAIL: `mayDesign` of a frozen app is true, and the new-record page says the role's words.

- [ ] **Step 3: Change `mayDesign`; write `usePausedWords`; use it in the two pages; hold `New app`**

- [ ] **Step 4: Run the web suite and the type checks**

Run: `npm test -w web && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a paused account offers nothing it would refuse, and a form says so before it is filled in"
```

---

### Task 14 (W): Checkpoint B: trial to paid, a plan moved up, a card that fails, paused and restored

**Files:**
- Modify: `e2e/smoke.spec.ts` (two tests; the helper `tick`)
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: Tasks 1 to 13 merged; `signUp`, `newApp`, `newTable`, `addField`, `accountId`, `expectNoSidewaysScroll`, `shot`; the stand-in's pages; the dev routes `POST /api/dev/billing/tick` and `GET /api/dev/last-email`.
- Produces: `async function tick(request: APIRequestContext, account: string, daysFromNow: number)`, which posts `{ accountId, now }` with `now` that many days ahead and expects 200; and the two tests. The browser tests' server is started with no `PAYMENTS`, so with `SHORTLINE_DEV=1` it runs the stand-in; nothing in `e2e/playwright.config.ts` changes.

- [ ] **Step 1: Write the tests**

```ts
// e2e/smoke.spec.ts (added)
test('an account from trial to paid: payment details on the provider’s page, a plan moved up, a card that fails, paused, and restored by paying', async ({ page, request }, info) => {
  test.setTimeout(90_000);   // four trips to the stand-in's page and back; WebKit takes about a minute
  const { email } = await signUp(page, request, info, 'Calaway Farms');
  await newApp(page, info, 'Shop');
  await newTable(page, info, 'Machines');
  await addField(page, info, { name: 'Name', kind: 'Text' });
  const account = await accountId(page);
  const plan = page.getByRole('region', { name: 'Plan' });
  const status = page.getByRole('status', { name: 'Payment' });

  // The trial, with no card asked for.
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  await expect(plan).toContainText('Starter: 5,000 records, $29 a month');
  await expect(plan).toContainText('30 days left in your trial');
  await expect(page.getByRole('region', { name: 'Records' })).toContainText('0 of 5,000 records');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'account-trial');

  // Payment details, on the provider's own page; back, and the page says so only once the provider has.
  await plan.getByRole('button', { name: 'Add payment details' }).click();
  await expect(page.getByRole('heading', { name: 'Stand-in payment page' })).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'standin-checkout');
  await page.getByRole('button', { name: 'Pay for Starter, $29 a month' }).click();
  await expect(plan).toContainText(/Your Starter plan is paid\. The next payment, \$29, is on \d{4}-\d{2}-\d{2}\./);
  await expect(page.getByRole('heading', { name: 'Account', level: 1 })).toBeFocused();
  expect(new URL(page.url()).search).toBe('');
  await shot(page, info, 'account-paid');

  // Up a plan, from the same page.
  await plan.getByRole('button', { name: 'Change plan' }).click();
  await page.getByRole('button', { name: 'Move to Farm' }).click();
  await page.getByRole('button', { name: 'Back to Shortline' }).click();
  await expect(plan).toContainText('Farm: 25,000 records, $59 a month');
  await expect(page.getByRole('region', { name: 'Records' })).toContainText('0 of 25,000 records');

  // The card fails: the owner is emailed, the page says so, and nothing else changes.
  await plan.getByRole('button', { name: 'Payment details and invoices' }).click();
  await page.getByRole('button', { name: 'The card fails' }).click();
  await page.getByRole('button', { name: 'Back to Shortline' }).click();
  await expect(plan).toContainText(/A payment failed\. Update the payment details by \d{4}-\d{2}-\d{2}; after that day the account is paused until it is paid\./);
  await expect(plan.getByRole('button', { name: 'Update payment details' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Account' })).toContainText('A payment for this account failed.');
  expect((await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()).subject).toBe('A payment for Calaway Farms failed');
  await page.goto('/');
  await page.getByRole('link', { name: 'Shop' }).click();
  await page.getByRole('link', { name: 'Machines', exact: true }).click();
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Name', { exact: true }).fill('JD 8245R');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('link', { name: 'JD 8245R' })).toBeVisible();

  // Fifteen days on it is paused: read, export and print work; nothing can be added, and the page says so before anyone types.
  await tick(request, account, 15);
  await page.reload();
  await expect(page.getByRole('status', { name: 'Account' })).toContainText('This account is paused: nothing can be added or changed until it is paid for. Everything can still be read, exported and printed.');
  await expect(page.getByRole('link', { name: 'JD 8245R' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New record' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add field' })).toHaveCount(0);
  await page.goto(`${new URL(page.url()).pathname}/records/new`);
  await expect(page.getByText('This account is paused, so nothing can be added or changed. Add payment details on the Account page to carry on; everything is still here.')).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'paused-new-record');
  expect((await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()).subject).toBe('Calaway Farms is paused');

  // Paying restores it at once.
  await page.getByRole('status', { name: 'Account' }).getByRole('link', { name: 'Restore the account' }).click();
  await expect(plan).toContainText('The account is paused because a payment failed and was not put right.');
  await plan.getByRole('button', { name: 'Update payment details' }).click();
  await page.getByRole('button', { name: 'The card is put right' }).click();
  await page.getByRole('button', { name: 'Back to Shortline' }).click();
  await expect(plan).toContainText(/Your Farm plan is paid\./);
  await expect(page.getByRole('status', { name: 'Account' })).toBeEmpty();
  await page.goto('/');
  await page.getByRole('link', { name: 'Shop' }).click();
  await page.getByRole('link', { name: 'Machines', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New record' })).toBeVisible();
});

test('a trial that ends unpaid is paused, says so to the owner, and paying brings it back', async ({ page, request }, info) => {
  const { email } = await signUp(page, request, info, 'North Forty');
  const account = await accountId(page);
  // Twenty-four days on, six are left: the reminder for the trial's last week goes out, once.
  await tick(request, account, 24);
  await tick(request, account, 24);
  expect((await (await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`)).json()).subject).toBe('Your Shortline trial ends in 7 days');
  await tick(request, account, 31);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  const plan = page.getByRole('region', { name: 'Plan' });
  await expect(plan).toContainText('Your trial has ended, so the account is paused. Add payment details to carry on; everything is still here.');
  await expect(page.getByRole('link', { name: 'New app' })).toHaveCount(0);
  await page.getByRole('radio', { name: /^Farm:/ }).check();
  await plan.getByRole('button', { name: 'Add payment details' }).click();
  await page.getByRole('button', { name: 'Pay for Farm, $59 a month' }).click();
  await expect(plan).toContainText(/Your Farm plan is paid\. The next payment, \$59, is on \d{4}-\d{2}-\d{2}\./);
  // Someone who goes back without paying is told nothing was added.
  await page.goto('/account?left=1');
  await expect(page.getByRole('status', { name: 'Payment' })).toContainText('No payment details were added.');
});
```

The dev tick moves only the clock's own `now`: which reminders are due and what has run out. The days a page shows are counted from the real day, so on the day of sign-up no test asserts a trial's last-week line in a browser; Task 6's and Task 12's tests do that with mocked answers.

The steps that open the app, the table and a new record use the controls' names as the pages have them when this task is built; where `/` is no longer the list of apps (8b, Task 5 moves it to `/apps`) this test is changed there.

- [ ] **Step 2: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS in `desktop`, `phone` and `phone-webkit`, with the counts per project reported, and the screenshots `account-trial`, `standin-checkout`, `account-paid` and `paused-new-record` looked at in each for a page that fits 360 px with every button 48 px tall.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "test: an account from trial to paid, up a plan, through a failed card, paused and restored, in three browsers"
```

---

### Task 15 (S): The Stripe adapter

**Files:**
- Create: `server/src/billing/stripe.ts`, `server/test/stripe.test.ts`, `server/test/fixtures/stripe/` (the files named below and `SOURCES.md`)
- Modify: `server/src/config.ts` (`stripe`), `server/src/billing/start.ts` (`payments: 'stripe'`), `.env.example` (the Stripe variables, commented out)
- Test: `server/test/stripe.test.ts`

**Interfaces:**
- Consumes: `PaymentProvider`, `ProviderDown`, `BadDelivery`, `signedBy`, `CHECKOUT_MARK`, `DELIVERY_TOLERANCE_SECONDS` (Task 9); `PLAN_IDS`, `PlanId`; the global `fetch` of Node 24.
- Written to Stripe's documentation as it read on 2026-12-07, each call and event against its page. The adapter uses nothing that is not on these pages:

  | What the adapter does | The page it is written to |
  | --- | --- |
  | `POST /v1/checkout/sessions` with `mode=subscription`, `line_items[0][price]`, `line_items[0][quantity]=1`, `success_url`, `cancel_url`, `client_reference_id`, and `customer` or `customer_email`; reads `id` and `url` | https://docs.stripe.com/api/checkout/sessions/create |
  | `GET /v1/checkout/sessions/:id`; reads `mode`, `client_reference_id`, `payment_status`, `customer`, `subscription` | https://docs.stripe.com/api/checkout/sessions/retrieve |
  | `success_url` carrying `{CHECKOUT_SESSION_ID}`; a session is fulfilled when its `payment_status` is not `unpaid`; the landing page and the event both trigger it, and it must be safe to do twice | https://docs.stripe.com/checkout/fulfillment |
  | `POST /v1/billing_portal/sessions` with `customer` and `return_url`; reads `url` | https://docs.stripe.com/api/customer_portal/sessions/create |
  | `GET /v1/subscriptions/:id` | https://docs.stripe.com/api/subscriptions/retrieve |
  | A subscription's `status` (`incomplete`, `incomplete_expired`, `trialing`, `active`, `past_due`, `canceled`, `unpaid`, `paused`), `customer`, `items.data[0].price.id`, `items.data[0].current_period_end` (the period's end is on the item, not on the subscription), `cancel_at_period_end`, `cancel_at` | https://docs.stripe.com/api/subscriptions/object |
  | The header `Stripe-Signature`: `t` and one or more `v1` entries among others to be ignored; the signed text `<t>.<the body as it came>`; HMAC-SHA256 under the endpoint's secret (`whsec_…`); a constant-time comparison; a tolerance of five minutes; answer 2xx quickly; the same event may come twice and events may come out of order | https://docs.stripe.com/webhooks |
  | An event's `id`, `type` and `data.object` | https://docs.stripe.com/api/events/object |
  | The events listened for: `customer.subscription.created`, `.updated`, `.deleted`, `invoice.paid`, `invoice.payment_failed`; an invoice names its subscription at `parent.subscription_details.subscription` (before API version 2025-03-31, at `subscription`); after `invoice.paid` the subscription is read again before access is extended | https://docs.stripe.com/billing/subscriptions/webhooks |
  | `checkout.session.completed` | https://docs.stripe.com/checkout/fulfillment |
  | What a person does in the portal arrives as `customer.subscription.updated` or `.deleted`; a plan stopped at its period's end has `cancel_at_period_end` true or, in the newer billing mode, `cancel_at` set; the portal is configured in the Dashboard before it is used, with the prices a person may move between | https://docs.stripe.com/customer-management/integrate-customer-portal |

  Every request in those pages is authenticated with HTTP Basic, the secret key as the user and no password, sends its parameters form-encoded, and names the API version in the header `Stripe-Version`; the version the pages showed is `2026-11-18.endive`.
- Produces:

```ts
// server/src/config.ts
export interface StripeConfig { secretKey: string; webhookSecret: string; prices: Record<PlanId, string> }
export interface Config { /* … */ stripe: StripeConfig | null }      // set exactly when payments is 'stripe'
// server/src/billing/stripe.ts
/** The API version every request names, so an answer's shape is the one this file was written to. */
export const STRIPE_API_VERSION = '2026-11-18.endive';
export const STRIPE_EVENT_TYPES: readonly string[];                    // the six the endpoint is registered for; the launch checklist lists them from here
export interface StripeDeps { config: StripeConfig; log: BillingLog; fetch?: typeof fetch; timeoutMs?: number }
export class StripeProvider implements PaymentProvider { readonly name: 'stripe'; constructor(deps: StripeDeps); /* the interface */ }
```

- `loadConfig`: with `PAYMENTS=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_<ID>` for each of `PLAN_IDS` in capitals (`STRIPE_PRICE_STARTER`, `STRIPE_PRICE_FARM`, `STRIPE_PRICE_OPERATION`) are each required and named in the error when missing; the webhook secret must start `whsec_`; two plans may not share a price. A plan added to `PLANS` needs its variable and no code.
- **The four calls.** `request(method, path, form?)`: `fetch('https://api.stripe.com' + path, { method, headers: { Authorization: 'Basic ' + base64(secretKey + ':'), 'Stripe-Version': STRIPE_API_VERSION, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(timeoutMs ?? 10_000) })`. A 2xx answer is its JSON. A 404 on a `GET` is null. Anything else, a body that is not JSON, and a request that fails or times out throw `ProviderDown`, after `log.error({ status, type: body?.error?.type, code: body?.error?.code }, 'the payment provider refused a request')`: never the provider's message (it can repeat part of a key), never the key, never the form.
  - `startCheckout`: the form of the table above; `success_url` is `r.successUrl` with `CHECKOUT_MARK` replaced by `{CHECKOUT_SESSION_ID}`; `customer` when `r.customerId` is set, else `customer_email`. Answers `{ id, url }`; an answer without a text `url` is `ProviderDown`.
  - `checkout(id)`: an id that is not 1 to 66 characters of letters, digits and `_` is null without a request. The session's `mode` must be `subscription`, else null. `{ id, accountId: client_reference_id (when it is a uuid, else null), paid: payment_status is 'paid' or 'no_payment_required', customerId, subscriptionId }`, each id the text it is or null.
  - `openPortal`, `subscription(id)` (the same check of the id's shape).
- **A subscription's condition**: `active` and `trialing` are `active`; `past_due`, `unpaid` and `paused` are `past_due`; `canceled` and `incomplete_expired` are `ended`; `incomplete` is `pending`, and so is any status this file does not know, which is also logged. `plan` is the plan whose configured price is `items.data[0].price.id`, or null. `periodEnd` is `items.data[0].current_period_end` seconds as a date, or null. `ends` is `cancel_at_period_end === true || cancel_at != null`.
- **`readEvent`**: `signedBy(raw, signature, webhookSecret, now, DELIVERY_TOLERANCE_SECONDS)` or `BadDelivery`; `JSON.parse` of the bytes; `id` and `type` must be text, `data.object` an object, or `BadDelivery`. Then by `type`: `customer.subscription.*` names the subscription `data.object.id`; `invoice.*` names it at `data.object.parent.subscription_details.subscription`, else `data.object.subscription`, each as text or as an object's `id`; `checkout.session.*` names the checkout `data.object.id` and the subscription `data.object.subscription`. Any other type is an event with neither, which the service stores and notes `nothing to apply`. Nothing else of an event is read: what is true is read from the provider when the event is applied (Task 10).
- `makeBilling`: `payments: 'stripe'` builds `new StripeProvider({ config: config.stripe!, log })`.
- **The fixtures** are the documented shapes, cut down to the keys this file reads and a few around them, in `server/test/fixtures/stripe/`: `checkout-session.open.json`, `checkout-session.paid.json`, `portal-session.json`, `subscription.active.json` (the reference's own example: `price_1MowQULkdIwHu7ixraBm864M`, `current_period_end` 1682288167 on its item), `subscription.past-due.json`, `subscription.canceled.json`, `subscription.ending.json` (`cancel_at_period_end` true), `subscription.ending-flexible.json` (`cancel_at` set), `event.checkout-completed.json`, `event.subscription-updated.json`, `event.invoice-payment-failed.json` (the subscription under `parent.subscription_details`), `event.invoice-paid.older.json` (the subscription at `subscription`), `error.resource-missing.json`, `error.invalid-key.json`. `SOURCES.md` beside them names, for each file, the page of the table above it was taken from and the day it was read.
- What this task cannot prove, and who does: that Stripe's servers answer as its documentation says. `docs/launch-checklist.md` (8b) has the owner run one payment with test keys and the Stripe CLI (`stripe listen --forward-to localhost:3000/api/billing/events`, the test card `4242 4242 4242 4242`) before any live key is set.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/stripe.test.ts
import { readFileSync } from 'node:fs';
import { BadDelivery, CHECKOUT_MARK, ProviderDown, signatureFor } from '../src/billing/provider.js';
import { STRIPE_API_VERSION, STRIPE_EVENT_TYPES, StripeProvider } from '../src/billing/stripe.js';
import { loadConfig } from '../src/config.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/stripe/${name}.json`, import.meta.url), 'utf8'));
const ACCOUNT = '0b6f6c1e-3d5a-4f0e-9d53-3b1f0e8a7c11';
const config = { secretKey: 'sk_test_abc123', webhookSecret: 'whsec_test', prices: { starter: 'price_1MowQULkdIwHu7ixraBm864M', farm: 'price_farm', operation: 'price_operation' } };
const NOW = new Date('2026-12-07T15:00:00Z');
/** A provider whose requests are answered from `answers` ("METHOD /path" to a status and a body) and recorded. */
function stripe(answers: Record<string, { status?: number; body: unknown } | Error>) {
  const sent: { key: string; headers: Record<string, string>; form: Record<string, string> }[] = [];
  const logged: object[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method} ${new URL(String(url)).pathname}`;
    sent.push({ key, headers: Object.fromEntries(new Headers(init?.headers).entries()), form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ''))) });
    expect(new URL(String(url)).origin).toBe('https://api.stripe.com');
    const hit = answers[key];
    if (hit instanceof Error) throw hit;
    if (!hit) return new Response('<html>bad gateway</html>', { status: 502 });
    return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 });
  }) as typeof fetch;
  const log = { warn: () => undefined, error: (d: object) => { logged.push(d); } };
  return { p: new StripeProvider({ config, log, fetch: fake }), sent, logged };
}

test('starting a checkout asks what the documentation asks, with the key as the user of Basic auth and the version named', async () => {
  const s = stripe({ 'POST /v1/checkout/sessions': { body: fixture('checkout-session.open') } });
  const made = await s.p.startCheckout({ accountId: ACCOUNT, plan: 'starter', email: 'dana@example.com', customerId: null,
    successUrl: `https://app.example.com/account?checkout=${CHECKOUT_MARK}`, cancelUrl: 'https://app.example.com/account?left=1' });
  expect(made).toEqual({ id: fixture('checkout-session.open').id, url: fixture('checkout-session.open').url });
  expect(s.sent).toEqual([{ key: 'POST /v1/checkout/sessions',
    headers: expect.objectContaining({ authorization: `Basic ${Buffer.from('sk_test_abc123:').toString('base64')}`, 'stripe-version': '2026-11-18.endive', 'content-type': 'application/x-www-form-urlencoded' }),
    form: { mode: 'subscription', 'line_items[0][price]': 'price_1MowQULkdIwHu7ixraBm864M', 'line_items[0][quantity]': '1', client_reference_id: ACCOUNT, customer_email: 'dana@example.com',
      success_url: 'https://app.example.com/account?checkout={CHECKOUT_SESSION_ID}', cancel_url: 'https://app.example.com/account?left=1' } }]);
  expect(STRIPE_API_VERSION).toBe('2026-11-18.endive');
  // A customer the provider already knows is named, and no email is sent with it.
  await s.p.startCheckout({ accountId: ACCOUNT, plan: 'farm', email: 'dana@example.com', customerId: 'cus_Na6dX7aXxi11N4', successUrl: 'https://a.example/x', cancelUrl: 'https://a.example/y' });
  expect(s.sent[1]!.form).toMatchObject({ customer: 'cus_Na6dX7aXxi11N4', 'line_items[0][price]': 'price_farm' });
  expect(s.sent[1]!.form).not.toHaveProperty('customer_email');
});

test('a checkout, a portal and a subscription are read as the documentation writes them', async () => {
  const paid = fixture('checkout-session.paid');
  const s = stripe({
    [`GET /v1/checkout/sessions/${paid.id}`]: { body: paid }, 'GET /v1/checkout/sessions/cs_open': { body: fixture('checkout-session.open') },
    'GET /v1/checkout/sessions/cs_gone': { status: 404, body: fixture('error.resource-missing') },
    'POST /v1/billing_portal/sessions': { body: fixture('portal-session') },
    'GET /v1/subscriptions/sub_1MowQVLkdIwHu7ixeRlqHVzs': { body: fixture('subscription.active') },
    'GET /v1/subscriptions/sub_due': { body: fixture('subscription.past-due') }, 'GET /v1/subscriptions/sub_over': { body: fixture('subscription.canceled') },
    'GET /v1/subscriptions/sub_ending': { body: fixture('subscription.ending') }, 'GET /v1/subscriptions/sub_flex': { body: fixture('subscription.ending-flexible') },
    'GET /v1/subscriptions/sub_gone': { status: 404, body: fixture('error.resource-missing') },
  });
  expect(await s.p.checkout(paid.id)).toEqual({ id: paid.id, accountId: ACCOUNT, paid: true, customerId: 'cus_Na6dX7aXxi11N4', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs' });
  expect(await s.p.checkout('cs_open')).toMatchObject({ paid: false, customerId: null, subscriptionId: null });
  expect([await s.p.checkout('cs_gone'), await s.p.checkout('../v1/customers'), await s.p.checkout('x'.repeat(67)), await s.p.subscription('sub_gone'), await s.p.subscription('a b')]).toEqual([null, null, null, null, null]);
  expect(s.sent.map((r) => r.key)).not.toContain('GET /v1/customers');
  expect(await s.p.openPortal({ customerId: 'cus_Na6dX7aXxi11N4', returnUrl: 'https://app.example.com/account' })).toEqual({ url: fixture('portal-session').url });
  expect(s.sent.at(-1)!.form).toEqual({ customer: 'cus_Na6dX7aXxi11N4', return_url: 'https://app.example.com/account' });
  // The period's end is the item's; the plan is the one whose price it is.
  expect(await s.p.subscription('sub_1MowQVLkdIwHu7ixeRlqHVzs')).toEqual({ id: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', customerId: 'cus_Na6dX7aXxi11N4', status: 'active', plan: 'starter',
    periodEnd: new Date(1682288167 * 1000), ends: false });
  expect((await s.p.subscription('sub_due'))!.status).toBe('past_due');
  expect(await s.p.subscription('sub_over')).toMatchObject({ status: 'ended' });
  expect([(await s.p.subscription('sub_ending'))!.ends, (await s.p.subscription('sub_flex'))!.ends]).toEqual([true, true]);
});

test.each([['active', 'active'], ['trialing', 'active'], ['past_due', 'past_due'], ['unpaid', 'past_due'], ['paused', 'past_due'], ['canceled', 'ended'], ['incomplete_expired', 'ended'],
  ['incomplete', 'pending'], ['something_new', 'pending']])('a subscription that is %s is %s to Shortline', async (status, ours) => {
  const s = stripe({ 'GET /v1/subscriptions/sub_1': { body: { ...fixture('subscription.active'), status } } });
  expect((await s.p.subscription('sub_1'))!.status).toBe(ours);
  expect(s.logged.length).toBe(status === 'something_new' ? 1 : 0);
});

test('a price that is no plan of ours leaves the plan unsaid', async () => {
  const sub = fixture('subscription.active');
  sub.items.data[0].price.id = 'price_someone_elses';
  const s = stripe({ 'GET /v1/subscriptions/sub_1': { body: sub } });
  expect((await s.p.subscription('sub_1'))!.plan).toBeNull();
});

test('a delivery is the provider’s only with a v1 signature over its raw body, no older than five minutes', () => {
  const { p } = stripe({});
  const raw = Buffer.from(JSON.stringify(fixture('event.subscription-updated')));
  const good = signatureFor(raw, 'whsec_test', NOW);
  expect(p.readEvent(raw, good, NOW)).toEqual({ id: fixture('event.subscription-updated').id, type: 'customer.subscription.updated', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', checkoutId: null });
  // As the header really arrives: more than one v1 while a secret is rolled, a v0 and entries to be passed over.
  const [t, v1] = good.split(',');
  expect(p.readEvent(raw, `${t},v1=${'a'.repeat(64)},${v1},v0=${'b'.repeat(64)},secret=whsec_****PzVt,destination=we_1,payload=a25aefc6`, NOW).type).toBe('customer.subscription.updated');
  const later = (s: number) => new Date(NOW.getTime() + s * 1000);
  for (const [body, sig, at] of [[raw, undefined, NOW], [raw, '', NOW], [raw, signatureFor(raw, 'whsec_other', NOW), NOW], [Buffer.from(`${raw}\n`), good, NOW], [raw, good, later(301)], [raw, good, later(-301)],
    [raw, `${t},${v1!.replace('v1=', 'v0=')}`, NOW]] as const) {
    expect(() => p.readEvent(body, sig, at)).toThrow(BadDelivery);
  }
  const junk = Buffer.from('{"id":7}');
  expect(() => p.readEvent(junk, signatureFor(junk, 'whsec_test', NOW), NOW)).toThrow(BadDelivery);
});

test('an event names its subscription wherever the documentation puts it, and nothing else of it is believed', () => {
  const { p } = stripe({});
  const read = (name: string) => { const raw = Buffer.from(JSON.stringify(fixture(name))); return p.readEvent(raw, signatureFor(raw, 'whsec_test', NOW), NOW); };
  expect(read('event.checkout-completed')).toEqual({ id: expect.stringMatching(/^evt_/), type: 'checkout.session.completed', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', checkoutId: expect.stringMatching(/^cs_/) });
  expect(read('event.invoice-payment-failed')).toMatchObject({ type: 'invoice.payment_failed', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs', checkoutId: null });
  expect(read('event.invoice-paid.older')).toMatchObject({ type: 'invoice.paid', subscriptionId: 'sub_1MowQVLkdIwHu7ixeRlqHVzs' });
  const other = Buffer.from(JSON.stringify({ id: 'evt_x', type: 'charge.refunded', data: { object: { id: 'ch_1' } } }));
  expect(p.readEvent(other, signatureFor(other, 'whsec_test', NOW), NOW)).toEqual({ id: 'evt_x', type: 'charge.refunded', subscriptionId: null, checkoutId: null });
  expect(STRIPE_EVENT_TYPES).toEqual(['checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed']);
});

test('an error answer, an answer that is not JSON and no answer are each the provider being down, and the key is in no error and no log line', async () => {
  const s = stripe({ 'POST /v1/checkout/sessions': { status: 401, body: fixture('error.invalid-key') }, 'GET /v1/subscriptions/sub_net': new TypeError('fetch failed') });
  const start = s.p.startCheckout({ accountId: ACCOUNT, plan: 'starter', email: 'd@example.com', customerId: null, successUrl: 'https://a.example/x', cancelUrl: 'https://a.example/y' });
  const err = (await start.catch((e: unknown) => e)) as Error;
  expect(err).toBeInstanceOf(ProviderDown);
  await expect(s.p.subscription('sub_net')).rejects.toBeInstanceOf(ProviderDown);
  await expect(s.p.openPortal({ customerId: 'cus_1', returnUrl: 'https://a.example' })).rejects.toBeInstanceOf(ProviderDown);   // a 502 page
  expect(s.logged[0]).toEqual({ status: 401, type: 'invalid_request_error', code: undefined });
  expect(JSON.stringify([err.message, String(err.stack), s.logged])).not.toMatch(/sk_test|abc123|Invalid API Key/);
});

test('the configuration: every variable of PAYMENTS=stripe is asked for by name, a plan added needs its price and no code', () => {
  const env = { DATABASE_URL: 'postgres://u:p@localhost/db', SHORTLINE_DEV: '1', PAYMENTS: 'stripe', STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o' };
  expect(loadConfig(env)).toMatchObject({ payments: 'stripe', stripe: { secretKey: 'sk_test_1', webhookSecret: 'whsec_1', prices: { starter: 'price_s', farm: 'price_f', operation: 'price_o' } } });
  expect(loadConfig({ ...env, PAYMENTS: '' })).toMatchObject({ payments: 'standin', stripe: null });
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_FARM']) expect(() => loadConfig({ ...env, [name]: '' })).toThrow(`${name} is required when PAYMENTS=stripe`);
  expect(() => loadConfig({ ...env, STRIPE_WEBHOOK_SECRET: 'secret' })).toThrow('STRIPE_WEBHOOK_SECRET must start with whsec_');
  expect(() => loadConfig({ ...env, STRIPE_PRICE_FARM: 'price_s' })).toThrow('Two plans have the same price');
  expect(() => loadConfig({ ...env, PAYMENTS: 'paypal' })).toThrow('PAYMENTS must be standin or stripe');
  expect(() => loadConfig({ DATABASE_URL: env.DATABASE_URL, PUBLIC_URL: 'https://a.example', FILES_DIR: '/tmp/x' })).toThrow('PAYMENTS is required unless SHORTLINE_DEV=1');
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- stripe.test`
Expected: FAIL, cannot find module `../src/billing/stripe.js`.

- [ ] **Step 3: Write the fixtures and `SOURCES.md`, `stripe.ts`, the configuration, the provider's choice in `makeBilling`, `.env.example`**

Existing tests that call `loadConfig` without `SHORTLINE_DEV=1` (`server/test/harness.ts` with `devMode: false`, and any test of `config.ts`) now also pass `PAYMENTS: 'standin'`; the harness is changed in this step and each such test is listed in the commit's report.

- [ ] **Step 4: Run the server suite and the type checks**

Run: `npm test -w server && npm run typecheck -ws --if-present`
Expected: PASS, with no `Errors` line.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: a Stripe adapter over fetch and crypto, written to the documented calls and events and tested against their shapes"
```

---

### Task 16 (W): Checkpoint C: the cap in an import and an automation, every email, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts` (two tests), `README.md`, `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: everything of this plan, merged; stage 7's `e2e/sheets.ts` and its import helpers in `e2e/smoke.spec.ts`; stage 6's dev route `POST /api/dev/automations/settle`.
- Produces: two browser tests, the README's account of this stage, and the notes.

- [ ] **Step 1: Write the tests**

```ts
// e2e/smoke.spec.ts (added)
test('an import that would not fit says how many lines would, adds nothing, and goes in once there is room', async ({ page, request }, info) => {
  await signUp(page, request, info, 'Calaway Farms');
  await newApp(page, info, 'Shop');
  await newTable(page, info, 'Machines');
  await addField(page, info, { name: 'Name', kind: 'Text' });
  const account = await accountId(page);
  await request.put(`/api/dev/billing/${account}`, { data: { cap: 3 } });
  // Five lines for a table with room for three: uploaded and matched with stage 7's steps.
  await importFile(page, info, csvFile('machines.csv', [['Name'], ['JD 8245R'], ['Kubota M7'], ['Case 580'], ['Fendt 724'], ['Deere S780']]));
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText("Only 3 of these 5 lines would fit in the account's plan, so none can be imported yet. Import a smaller file, delete records you no longer need, or move up a plan.");
  await expect(page.getByRole('button', { name: /^Import/ })).toHaveCount(0);
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'import-would-not-fit');
  await request.put(`/api/dev/billing/${account}`, { data: { cap: null } });
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByRole('button', { name: /^Import 5/ }).click();
  await expect(page.getByText(/5 records were added/)).toBeVisible();
});

test('an automation that would add a record at the cap fails in the run log in words, and runs again once there is room', async ({ page, request }, info) => {
  await signUp(page, request, info, 'Calaway Farms');
  const appId = await newApp(page, info, 'Shop');
  const account = await accountId(page);
  // Loads, and a Service History the automation adds to: made through the API, as stage 6's own browser tests make theirs.
  const made = await automationAddingARecord(request, appId);
  await request.put(`/api/dev/billing/${account}`, { data: { cap: 1 } });
  await page.goto(`/tables/${made.loads}`);
  await page.getByRole('button', { name: 'New record' }).click();
  await page.getByLabel('Ticket', { exact: true }).fill('T-1');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await request.post('/api/dev/automations/settle', { data: { appId } })).ok()).toBe(true);
  await page.goto(`/apps/${appId}/automations/runs`);
  await expect(page.getByText(/This account has used all 1 of its records, so this one was not added\./)).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'run-log-cap');
  await request.put(`/api/dev/billing/${account}`, { data: { cap: null } });
  await page.getByRole('button', { name: 'Run again' }).click();
  expect((await request.post('/api/dev/automations/settle', { data: { appId } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByText(/Added a record to Service History/)).toBeVisible();
});
```

`importFile`, `csvFile` and the run log's words are stage 7's and stage 6's; the tests are written with the helpers and the words those stages have when this task is built, and assert what is asserted here. `automationAddingARecord` is twenty lines of `request.post` in this file: two tables, a text field each, and one automation (`added`, one `add` action) through `POST /api/tables/:tableId/automations`.

- [ ] **Step 2: Every email, read once**

Each letter of the Messages table is sent once on the development server and read as it arrives in the server's log (`npm run dev`, with no `SMTP_URL`): the verification, an invitation, the three cap letters (a cap of 20 set with the dev route), the two trial letters and the paused one (the dev tick), the three payment letters (the stand-in's `The card fails`, then the tick), and one automation email. For each: the subject and text are the table's, the last lines say who sent it and why, no line is longer than a phone shows without wrapping badly, and no link is broken across lines. What differs from the table is fixed in `server/src/mail/letters.ts` or in the table, and said in the commit's report.

- [ ] **Step 3: README and notes**

- `README.md`: under "What it does", a paragraph for plans, the record cap, the trial, a failed payment and a paused account, and the account page; under "Run it", the settings table gains `PAYMENTS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_FARM`, `STRIPE_PRICE_OPERATION`, `SMTP_URL` and `MAIL_FROM` with their defaults, and two sentences on the stand-in provider and on mail going to the log without `SMTP_URL`; under "Where things are", `shared/src/plans.ts` (the one place a plan's name, cap and price are written), `server/src/billing/` and `server/src/mail/`.
- `docs/notes/stage-1-carryover.md`:
  - Under "Before real users": the line `A mail provider implementing Mailer (links currently go to the server log).` is removed (built). Added: a mail that fails six times is given up and is only in `core.mail` and the log until 8b's operator command lists it; a queued mail holds its link in the clear until it is sent; the SMTP client has been run against a server of our own only (the launch checklist proves it against the real provider); the Stripe adapter has been run against the documented shapes only; each server process runs its own mail worker, event pass and clock (the clock's advisory lock keeps two from reminding twice, `skip locked` two from sending one mail), but a second process has not been run; the count of an account is taken `for no key update` by every add, so one account's adds queue behind an import of that account for as long as it runs.
  - A new section "Billing, later": annual billing; coupons; taxes beyond what the provider's pages do; invoices drawn by Shortline; more than one owner; a plan chosen at sign-up; a trial extended from the account page (the operator sets `comp` meanwhile); the cap's emails to App admins as well; a storage cap per plan (`ACCOUNT_FILE_QUOTA_BYTES` is still one number); telling a person their plan was moved by email; the stand-in provider's tables are in every database and empty on a real server.
  - Under "Known limits": a record's number is skipped when its add is refused at the cap; the line under the header is up to a minute old; a paused account's people can still be invited and removed; a plan moved down below the count already used refuses adds and deletes nothing.
- Measurements, taken on the finished build and written under "Before real users": the time of one record add through `POST /api/tables/:id/records` with the count (the middle of 200 adds, one at a time and ten at a time, against the same on the commit before Task 4), and of an import of 5,000 lines.

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS in `desktop`, `phone` and `phone-webkit`, with the counts per project reported.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: the cap in an import and an automation in a browser; docs: README and notes for plans, payments and mail"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed, with no Stripe account, no mail provider and no host: the payment provider is the stand-in and mail goes to the log.
- A new account has 30 days on the Starter cap with no card asked for. Its owner's account page shows the plan and its price, `3,412 of 5,000 records` as the server counted them, the days left, what the next plan up holds and costs, and `Add payment details`.
- On a desktop and on a 360 px phone, in Chromium and WebKit: the owner adds payment details on the provider's own page, comes back, and the page says the plan is paid and when the next payment is, only once the provider has confirmed it and never from the address alone; she moves up a plan from the same page and the larger cap holds at once.
- The count of an account's records is exact after every kind of write (an add, a change, a delete, many at once, an undone transaction, a deleted table and app), two adds at the last free record never both succeed, and a nightly recount corrects and reports any drift.
- From 80% of the cap the owner and the App admins see a line on every page with `See plans`, stronger from 95%; the owner gets one email at 80%, 95% and 100% of each climb. At the cap an add is refused in the grid, in a form, in an import (which says how many of its lines would fit and adds none) and in an automation (whose run log says why), in words that name the owner to anyone else; reading, changing, deleting, exporting, printing and every design change go on; a delete or a larger plan makes room at once.
- A card that fails emails the owner at once and again on days 7 and 13, shows on the account page and under the header with `Update payment details`, and changes nothing else for 14 days. Then, and when a trial ends unpaid or a stopped plan's paid time is over, the account is paused: everyone signs in, reads, exports and prints; every add, change, delete, upload and design change is refused in words that say who can restore it; no page offers what would be refused and a form says so before it is filled in; automations do not run and their log says so; and the first confirmed payment restores it with no restart. Nothing is deleted for not paying.
- What the payment provider tells is checked by its signature over the bytes as they came, stored once by its id, and applied by reading the subscription again, so a repeat, a late delivery and a wrong order change nothing wrongly; an account whose renewal was never told is read again by the clock.
- No request waits for or fails on a mail: each mail is written with its cause and sent by a worker that tries six times over nine hours and then gives up where the operator can see. Mail leaves through an SMTP client that never sends in the clear.
- A plan's name, cap and price are written in `shared/src/plans.ts` and nowhere else; the provider's price ids are configuration.

## Decisions made while planning

Each is a place where the code as built changed what the stage set out to do, or a choice that was open, with its reason and what it costs if it is wrong.

**Where the code changed what was set out**

- **Stage 8 is two plans.** It was set out as one of at most eighteen tasks; at the depth of the earlier plans it is thirty-one. The split is the one that was foreseen: 8a what an account pays for, 8b what a stranger and the operator meet. Cost if wrong: none to the product; 8b cannot start before 8a ends.
- **The paused check is one function at the places a write is decided, not inside the design transaction.** It was set out as "used by the single write path and the design transaction". `designTransaction(pool, fn)` is given no account (`server/src/schema/service.ts`), and every design change already passes `requireDesign(ctx, tableId)` first, which stage 5 uses for the very same kind of refusal (seeing as a role). So `requireOpen` stands at `RecordStore.decide`, `requireDesign`, the upload's own decision and `POST /api/apps`. Cost if wrong: a design service that some later stage writes without `requireDesign` is not gated; Task 8's test walks the design routes there are today.
- **Whether an account is paused is read with the request's context, not inside the write's transaction.** The context's first statement already reads the app's account. Cost if wrong: a write whose context was resolved in the instant before the account paused goes through, once.
- **Stage 6 has no mail queue to reuse.** Its email action sends through `Mailer` from the automations' worker and reports a refusal in its run, with its own count per day. That is already outside a person's request and already tried again, so it is left as it is, and `core.mail` carries the account's own mail only. Cost if wrong: two paths to the mailer to reason about; an automation email is not in the operator's list of given-up mail, but its run is failed in the app's run log.
- **A failed invitation no longer takes the invitation back.** Today `inviteMember` deletes the person when the send throws (`MSG_INVITE_NOT_SENT`); with mail sent after the request there is nothing to wait for. The person stays invited, the mail is tried for nine hours, and 8b adds `Send again`. Cost if wrong: an owner who mistyped an address sees the person as invited until they revoke them.
- **The rights a paused account is sent are narrowed on the server.** The stage asked that forms say they are paused before a person fills one in. Stage 5's pages draw a control only for someone who may use it, from `TableDef.access` and `AppDef.role`, so sending `access` with the four rights off and `frozen` on each app makes every page right with two pages' words changed. Cost if wrong: a page that ignores `access` shows a control the server then refuses, in words.
- **A subscription starts when payment details are added; the rest of a trial is not carried into it.** The example the stage must make work says the page then "says the plan is paid and when it renews". Stripe Checkout can also start a subscription with a trial of its own; the page that documents it could not be read on the day this was written, so nothing of it is used. Cost if wrong: a customer who adds a card on day 3 pays 27 days sooner than they had to, which invites adding it on the last day; giving the remaining days as a provider-side trial is a change to `startCheckout` in the adapter and to `stateWords`.

**Choices that were open**

- **The count is a column of the account's billing row, raised and lowered in the write's own transaction, with the row taken `for no key update` last.** Reason: exact at the moment of refusal, two round trips an add, and one lock order (the billing row after everything) that no design change can cross. Cost if wrong: every add of one account waits for any other add of that account that is between its count and its commit, which is a moment for a save and the whole run for an import (up to the statement time limit, then `busy`); a reservation taken and committed before a long import is the change.
- **A recount reads under one snapshot and applies a difference.** Reason: it takes no lock an add or a design change waits for, and is right whatever is written while it counts. Cost if wrong: none found; a table dropped while it counts skips that account until the next night.
- **A refused add is found at the end of its transaction, not before it.** Reason: one place, exact, no extra read on every add. Cost if wrong: a refused save has done its insert and its read-back before it is undone, and its record number is skipped.
- **An account can have a cap of its own (`record_cap`).** Reason: the operator can give a `comp` account room no plan has, and tests and the browser tests can reach a cap with five records. Cost if wrong: one nullable column.
- **A jump over two thresholds sends the higher letter only; a letter is sent again after the count fell below its threshold and rose back.** `cap_level` is the highest threshold of the present climb. Cost if wrong: an import that takes an account from 70% to 96% never sends the 80% letter.
- **A template whose example records do not fit is refused whole; an empty app is always made.** Reason: its examples are records, and half a template is worse than none. Cost if wrong: an account at its cap cannot start from a template until it makes room.
- **An add at the cap and a write to a paused account are `forbidden`.** Reason: it is the code for "you can see this and may not do that now", which stage 5's pages already show as the server's words, as they are, with what was typed kept. Cost if wrong: a client cannot tell the three refusals apart but by their words; a field on the error would do it.
- **The Stripe adapter is `fetch` and `node:crypto`, not the `stripe` package.** Reason: four calls and one HMAC, each written against its page of the documentation with the API version pinned in a header; no runtime dependency, and nothing of the package's own (retries, telemetry, its own version pin) to learn. Cost if wrong: every later Stripe feature is written by hand, and a change of Stripe's API is found by reading its changelog, not by a compiler.
- **Every event is applied by reading the subscription again.** Reason: the documentation says events repeat and arrive out of order; the present truth is one `GET` away, and then neither matters. Cost if wrong: one request to the provider for each event; at the first of a month that is one for each paying account, a minute apart at worst.
- **Coming back from the provider's page asks the provider, and waits in the open while it is not sure.** Reason: the documentation's own advice for the landing page, and no claim from an address. Cost if wrong: none found.
- **Shortline's own grace, not the provider's.** A failed payment starts 14 days by Shortline's clock, whatever the provider's retry schedule does (give up early, or keep trying for a month). Cost if wrong: an account can be paused while the provider is still retrying, or stay active a few days after the provider gave up; both end when a payment succeeds.
- **The SMTP client is our own, over `node:net` and `node:tls`.** Reason: plain text to one address at a time needs a dozen commands; the alternative is one dependency for what earlier stages (the zip writer, the workbook reader) also wrote themselves. Cost if wrong: a provider's quirk (an unusual sign-in, a reply shape) stops mail at launch; the launch checklist's test mail finds it before anyone signs up, and `Mailer` is one interface behind which a library can be put.
- **A queued mail holds its link in the clear until it is sent.** Tokens are otherwise kept hashed. The body is emptied when the mail is sent or given up. Cost if wrong: a copy of the database taken in those seconds (or while the mail provider is down) holds working links; 8b's backup leaves `core.mail` out.
- **Mail is delivered at least once.** A server that stops between a send and its note sends that mail again. Cost if wrong: a person gets a reminder twice.
- **The stand-in provider lives in the database and serves its own pages from the API.** Reason: the whole journey runs in a browser test with nothing outside the repository, and its events take the route real ones take. Cost if wrong: three tables' worth of rows in one table that a real server never fills; its routes exist only when it is the configured provider.
- **The line under the header is read once a minute, and again after any refused save.** Cost if wrong: an App admin sees `4,600` for up to a minute after it became `4,650`.
- **Trial reminders at 7 days and 1 day; payment reminders at once, day 7 and day 13; a trial counted in whole days rounded up.** As set out; the constants are in `shared/src/plans.ts`.
- **Who is told the count: the owner and anyone who is App admin of any app.** A role holder sees no count and no cap line, only the paused line. Cost if wrong: a role holder whose add is refused at the cap learns the reason from the refusal alone, which names the owner.
- **Invitations and the owner's App admin ticks work while paused.** Reason: who is in an account is not its data, and an owner may need to remove someone. Cost if wrong: none to data.

## What was run while planning

- Nothing of the repository: no test suite, no server, no type check, no build. Every expected failure ("confirm it fails") and every changed expectation of an existing test is worked out from reading the code and the tests as they stand, and the plans of stages 5, 6 and 7 for what they add; the line of each existing expectation that changes is quoted where its task lists it.
- Read on 2026-12-07, for the Stripe adapter: the pages named in Task 15's table. Not read, because they could not be fetched that day, and therefore not relied on: the nested parameters of `subscription_data` on the Checkout Session reference, the guide to free trials with Checkout, and the step-by-step guide to subscriptions with Checkout. The adapter uses no parameter and no behaviour from those three.
- Not measured: what the count adds to a record add, how long an import of 50,000 lines holds the account's count, and the clock's tick over many accounts. Task 16 measures the first two on the finished build.
- Not checked anywhere: the account page and the line under the header with VoiceOver or TalkBack; a real mail provider; Stripe's own servers.

---

