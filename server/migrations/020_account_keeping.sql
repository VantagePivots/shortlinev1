-- Account keeping: a link to choose a new password, when a person was last seen, and what was asked for, by whom, when.
alter table core.email_tokens drop constraint email_tokens_purpose_check;
alter table core.email_tokens add constraint email_tokens_purpose_check check (purpose in ('verify', 'invite', 'reset'));
create index on core.email_tokens (user_id, purpose) where used_at is null;      -- a person's open links, to close them
alter table core.users add column last_seen_at timestamptz;                      -- when the person last signed in or had a session renewed
create table core.throttle (                                                     -- something done, for someone, at a time
  what text not null, key text not null, at timestamptz not null default now());
create index on core.throttle (what, key, at);
