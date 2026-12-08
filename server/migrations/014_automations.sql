create table core.automations (
  id uuid primary key,
  app_id uuid not null references core.apps on delete cascade,
  table_id uuid not null references core.tables on delete cascade,     -- the table whose records set it off
  name text not null,
  enabled boolean not null default true,
  off_reason text check (off_reason in ('failures')),                  -- why it is off, when no person turned it off
  failed_in_a_row integer not null default 0,
  trigger_kind text not null check (trigger_kind in ('added', 'changed', 'reaches', 'date', 'schedule')),
  definition jsonb not null,                   -- trigger, filter and actions as checkAutomation stored them
  uses_tables uuid[] not null,                 -- every table it reads or writes, its own included: what a save locks
  uses_fields uuid[] not null,                 -- every field it names: what stops a field's delete
  version integer not null default 1,
  position integer not null,
  created_by uuid references core.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
create unique index on core.automations (app_id, lower(name));
create index on core.automations (app_id, position);                  -- an app's automations in their order
create index on core.automations (table_id) where enabled;            -- the automations a record write may set off
create index on core.automations (trigger_kind) where enabled;        -- the automations a tick looks at
create index on core.automations (created_by);
create table core.automation_runs (
  id bigint generated always as identity primary key,
  automation_id uuid not null references core.automations on delete cascade,
  app_id uuid not null,                        -- the automation's app, so a page of the log reads one index
  record_id bigint,                            -- the record it runs for; null for a run with none
  event text not null check (event in ('added', 'changed', 'reaches', 'date', 'schedule')),
  due_key text,                                -- for a date or schedule run: the day it fell due, so each due run is queued once
  depth smallint not null default 1,           -- 1 for a person's write or a tick; one more for each run whose write set it off
  cause_run_id bigint,                         -- the run whose write, or whose finding of records, queued this one
  status text not null check (status in ('queued', 'running', 'done', 'failed', 'stopped')),
  judged boolean not null default true,        -- false: queued without its conditions judged, since its definition did not fit
  tries integer not null default 0,            -- how often the worker has taken it since it was last queued: what the busy limit counts
  attempt integer not null default 1,          -- 1 when first queued; Run again raises it by one in the statement that queues it again
  run_after timestamptz not null default now(),
  claimed_at timestamptz,
  note text,
  outcomes jsonb not null default '[]',
  created_at timestamptz not null default now(),
  finished_at timestamptz);
create unique index on core.automation_runs (automation_id, coalesce(record_id, 0), due_key) where due_key is not null;
create index on core.automation_runs (id) where status in ('queued', 'running');   -- the worker's next run
create index on core.automation_runs (app_id, id desc);                            -- a page of an app's log
create index on core.automation_runs (automation_id, id desc);                     -- one automation's runs, and its delete
create index on core.automation_runs (finished_at);                                -- the log's sweep
create table core.automation_effects (
  run_id bigint not null references core.automation_runs on delete cascade,
  action_id text not null,
  part smallint not null default 0,            -- 0 for a write; an email's recipients by their place
  table_id uuid, record_id bigint,             -- the record a write added or changed
  primary key (run_id, action_id, part));
create table core.automation_mail (
  account_id uuid not null references core.accounts on delete cascade,
  day date not null, sent integer not null,
  primary key (account_id, day));
create table core.automation_clock (only_row boolean primary key default true check (only_row), ticked_at timestamptz);
insert into core.automation_clock default values;
