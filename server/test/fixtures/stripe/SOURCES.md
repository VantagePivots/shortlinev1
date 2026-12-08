# Where these fixtures come from

Each file is a shape from Stripe's own documentation, cut down to the keys `server/src/billing/stripe.ts` reads and a few around them. The pages were read on 2026-12-07; every request shown on them names `Stripe-Version: 2026-11-18.endive`, the version the adapter sends.

| File | Taken from | What was changed |
| --- | --- | --- |
| `checkout-session.open.json` | https://docs.stripe.com/api/checkout/sessions/create (the response) and https://docs.stripe.com/api/checkout/sessions/retrieve (the same object) | `mode` is `subscription` (the example is `payment`); `client_reference_id`, `customer_email`, `success_url` and `cancel_url` are the ones the test sends |
| `checkout-session.paid.json` | the same two pages | a second id (66 characters, the documented longest), `status` `complete`, `payment_status` `paid`, `customer` and `subscription` set to the ids of the subscription example, `url` null |
| `portal-session.json` | https://docs.stripe.com/api/customer_portal/sessions/create (the response) | `customer` is the subscription example's customer; `return_url` the test's |
| `subscription.active.json` | https://docs.stripe.com/api/subscriptions/object (the example) | none but cutting: `price_1MowQULkdIwHu7ixraBm864M` and `current_period_end` 1682288167 are on the item, as the page has them |
| `subscription.past-due.json` | the same page | `status` `past_due` (one of the documented values) |
| `subscription.canceled.json` | the same page | `status` `canceled`, `canceled_at` and `ended_at` set |
| `subscription.ending.json` | the same page (`cancel_at_period_end`: "Whether this subscription will … cancel at the end of the current billing period") | `cancel_at_period_end` true, `canceled_at` set |
| `subscription.ending-flexible.json` | the same page (`cancel_at`: "A date in the future at which the subscription will automatically get canceled") | `cancel_at` set, `cancel_at_period_end` false |
| `event.checkout-completed.json` | https://docs.stripe.com/api/events/object (the envelope); https://docs.stripe.com/checkout/fulfillment (the event's name) | `type` `checkout.session.completed`; `data.object` is `checkout-session.paid.json` |
| `event.subscription-updated.json` | https://docs.stripe.com/api/events/object; https://docs.stripe.com/billing/subscriptions/webhooks | `type` `customer.subscription.updated`; `data.object` is `subscription.ending.json` |
| `event.invoice-payment-failed.json` | https://docs.stripe.com/api/events/object; https://docs.stripe.com/billing/subscriptions/webhooks ("For 2025-03-31.basil or later, a non-null `parent` with `parent.type` set to `subscription_details` identifies a subscription invoice. Read the subscription ID from `parent.subscription_details.subscription`.") | an invoice cut to the keys around `parent` |
| `event.invoice-paid.older.json` | the same two pages ("For earlier versions, a non-null `subscription` identifies a subscription invoice and contains the subscription ID.") | `api_version` `2025-02-24.acacia`; the subscription at `subscription` |
| `error.resource-missing.json` | not from a page read that day: the error envelope (`error.type`, `error.code`, `error.message`) as Stripe answers it | the adapter reads only `error.type` and `error.code` |
| `error.invalid-key.json` | as above | a message that repeats part of a key, which the adapter must never log |

## What the adapter relies on, and where it is written

- **Requests:** HTTP Basic with the secret key as the user and no password, `Stripe-Version` named, parameters form-encoded: every curl example on the create and retrieve pages above (`-u "<<YOUR_SECRET_KEY>>:"`, `-H "Stripe-Version: 2026-11-18.endive"`, `-d`).
- **`POST /v1/checkout/sessions`:** `mode` (`subscription` "if the Checkout Session includes at least one recurring item"), `line_items` (required in `subscription` mode), `success_url`, `cancel_url`, `client_reference_id` (at most 200 characters), `customer`, `customer_email`; the answer's `id` and `url`. https://docs.stripe.com/api/checkout/sessions/create.
- **`subscription_data[trial_end]`:** "Unix timestamp representing the end of the trial period the customer will get before being charged for the first time. Has to be at least 48 hours in the future." Read from a listing generated from Stripe's API description (https://hexdocs.pm/tiger_stripe/Stripe.Params.Checkout.SessionCreateParams.SubscriptionData.md), because the nested entry of the create page and the guide https://docs.stripe.com/payments/checkout/free-trials (its full-page variant) could not be opened that day. The create page itself lists `subscription_data` as "A subset of parameters to be passed to subscription creation for Checkout Sessions in `subscription` mode." That a trial's subscription is `trialing`, and that the legacy `trial_end` still exists beside trial offers: https://docs.stripe.com/billing/subscriptions/trials and https://docs.stripe.com/api/subscriptions/object.
- **`GET /v1/checkout/sessions/:id`:** the id is at most 66 characters. https://docs.stripe.com/api/checkout/sessions/retrieve.
- **`POST /v1/billing_portal/sessions`:** `customer`, `return_url`; the answer's `url`. https://docs.stripe.com/api/customer_portal/sessions/create.
- **A subscription:** `status` is one of `incomplete`, `incomplete_expired`, `trialing`, `active`, `past_due`, `canceled`, `unpaid`, `paused`; `cancel_at_period_end`, `cancel_at`, `customer`, and on each item `price.id` and `current_period_end`. https://docs.stripe.com/api/subscriptions/object.
- **Events:** `id`, `type`, `data.object` (https://docs.stripe.com/api/events/object). Ordering is not guaranteed, the same event can arrive more than once and is told apart by its id, and after `invoice.paid` the subscription is read again before access is extended (https://docs.stripe.com/webhooks, https://docs.stripe.com/billing/subscriptions/webhooks).
- **Signatures:** the `Stripe-Signature` header holds `t`, one or more `v1`, and entries to be ignored (`v0` in a sandbox, `secret`, `destination`, `payload`); the signed text is the timestamp, `.`, and the unmodified body; HMAC-SHA256 under the endpoint's `whsec_` secret; a constant-time comparison against every `v1`; the libraries' default tolerance is five minutes; answer `2xx` quickly. https://docs.stripe.com/webhooks.

## Read in no page that day

- `https://docs.stripe.com/checkout/fulfillment` could not be opened on 2026-12-07: the `{CHECKOUT_SESSION_ID}` template in `success_url`, fulfilling when `payment_status` is not `unpaid`, and doing it safely twice rest on the plan's reading of that page.
- `https://docs.stripe.com/customer-management/integrate-customer-portal` was not opened: that the portal's changes arrive as `customer.subscription.updated` or `.deleted` rests on the plan's reading; the events themselves are on the subscription webhooks page.
- The error envelope, the `Idempotency-Key` request header and the `Request-Id` answer header were not read on a page that day.
