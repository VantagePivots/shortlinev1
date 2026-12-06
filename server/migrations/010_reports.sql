create table core.reports (
  id uuid primary key,
  table_id uuid not null references core.tables on delete cascade,
  name text not null,
  kind text not null check (kind in ('list', 'summary')),
  definition jsonb not null,                   -- the report body as checkReport stored it, kind included
  version integer not null default 1,
  position integer not null,
  created_by uuid references core.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
create unique index on core.reports (table_id, lower(name));
create index on core.reports (table_id, position);                   -- a table's reports in their order
create index on core.reports (created_by);                           -- a removed member's reports, set to no one
