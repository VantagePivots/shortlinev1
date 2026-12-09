-- Every email Shortline sends of its own: written in the transaction of what caused it, so a mail exists exactly when its
-- cause does, and sent by the mail worker, which tries again and in the end gives up where the operator can see it.
create table core.mail (
  id bigint generated always as identity primary key,
  account_id uuid references core.accounts on delete cascade,     -- whose mail it is; null for none
  kind text not null,                                             -- verify, invite, signup-exists, invite-exists, cap, trial, payment, paused, reset, notice, test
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
