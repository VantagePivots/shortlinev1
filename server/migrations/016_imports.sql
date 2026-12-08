-- A kept import: a spreadsheet file one person uploaded, being matched, checked and imported by that person. Its file
-- is stored under its id, and removed by the claim its upload made on core.file_removals.
create table core.imports (
  id uuid primary key,
  account_id uuid not null references core.accounts on delete cascade,
  user_id uuid not null references core.users on delete cascade,
  app_id uuid not null,                        -- no foreign key, nor on table_id: see the lock order in schema/service.ts
  table_id uuid,                               -- null: a new table is made from the file
  file_name text not null,
  format text not null check (format in ('csv', 'xlsx')),
  size_bytes bigint not null check (size_bytes > 0),
  state text not null default 'uploaded' check (state in ('uploaded', 'checked', 'importing', 'imported')),
  source_version integer not null default 1,   -- raised each time the file is read again: a check and a run are made for one version
  source jsonb not null,                       -- the sheets, the sheet read, whether its first line is names, the columns, the first lines, the line count, each column's guessed kind, a CSV file's separator
  setup jsonb not null,                        -- { match } or { newTable }: as proposed, then as last checked
  checked jsonb,                               -- the check's answer
  problems_file_id uuid,                       -- the stored problem file, when the check found problems
  result jsonb,                                -- what was added
  created_at timestamptz not null default now());
create index on core.imports (user_id, created_at);                  -- a person's imports, oldest first
create index on core.imports (created_at);                           -- the sweep
