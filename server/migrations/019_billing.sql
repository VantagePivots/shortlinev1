-- What every account pays for and holds: its plan, its state, its trial, what the payment provider calls it, and the
-- count of its records, kept exact by the transaction that adds or deletes them.
create table core.billing (
  account_id uuid primary key references core.accounts on delete cascade,
  plan text not null default 'starter',
  state text not null default 'trial' check (state in ('trial', 'active', 'past_due', 'paused', 'comp')),
  paused_why text check (paused_why in ('trial', 'unpaid', 'ended', 'operator')),
  record_count bigint not null default 0 check (record_count >= 0),
  record_cap integer check (record_cap >= 0),          -- this account's own cap in place of its plan's; null: the plan's
  cap_level smallint not null default 0 check (cap_level in (0, 80, 95, 100)),   -- the highest threshold of this climb the owner was emailed for
  trial_ends_on date,                                  -- the trial's last day, in the account's time zone
  past_due_since timestamptz,
  paid_through timestamptz,                            -- the end of the time paid for: the next payment, or a stopped plan's last moment
  trialing boolean not null default false,             -- the plan's first payment is still to come, at paid_through
  ends boolean not null default false,                 -- the plan stops at paid_through
  customer_id text, subscription_id text,              -- the payment provider's names for this account and its plan
  checkout_id text, checkout_at timestamptz,           -- payment details being added, not yet confirmed: the provider's checkout, and when it was begun
  was_comp boolean not null default false,             -- paused while its plan was one Shortline gave: a restore gives that plan back
  recounted_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((state = 'paused') = (paused_why is not null)),
  check (not was_comp or state = 'paused'));
create unique index on core.billing (customer_id) where customer_id is not null;
create unique index on core.billing (subscription_id) where subscription_id is not null;
create index on core.billing (state);
-- Every account already here starts its trial today, by its own date. Their records are counted by the server before it
-- first listens (recountMissing).
insert into core.billing (account_id, trial_ends_on) select id, (now() at time zone time_zone)::date + 30 from core.accounts;
create table core.billing_notices (               -- a reminder sent once: (account, what, of which occasion)
  account_id uuid not null references core.accounts on delete cascade,
  kind text not null, key text not null, sent_at timestamptz not null default now(),
  primary key (account_id, kind, key));
create table core.payment_events (                -- what the payment provider told us, each once
  id text primary key, type text not null,
  subscription_id text, checkout_id text,
  received_at timestamptz not null default now(), applied_at timestamptz, note text,
  tried_at timestamptz);                          -- when it was last tried and left: the one tried longest ago is tried first
create index on core.payment_events (received_at) where applied_at is null;
create table core.standin (                       -- the stand-in provider's own records; empty on a real server
  id text primary key, kind text not null check (kind in ('checkout', 'subscription', 'portal')),
  account_id uuid references core.accounts on delete cascade, body jsonb not null,
  created_at timestamptz not null default now());
