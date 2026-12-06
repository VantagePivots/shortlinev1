alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup','formula','attachment'));
create table core.files (
  id uuid primary key,
  account_id uuid not null references core.accounts on delete cascade,
  table_id uuid not null references core.tables on delete cascade,
  field_id uuid not null references core.fields on delete cascade,
  record_id bigint,                            -- null while pending
  name text not null,                          -- cleaned, as shown
  content_type text not null,                  -- as the server found it
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null,
  has_thumb boolean not null default false,
  uploaded_by uuid references core.users on delete set null,
  created_at timestamptz not null default now(),
  attached_at timestamptz,
  check ((record_id is null) = (attached_at is null)));
create index on core.files (table_id, record_id);                    -- a page of records' files
create index on core.files (field_id);                               -- a field's files
create index on core.files (account_id) include (size_bytes);        -- an account's total size
create index on core.files (created_at) where record_id is null;     -- pending files by age
create index on core.files (uploaded_by);                            -- a removed member's files, set to no one
create table core.file_removals (
  file_id uuid primary key,
  account_id uuid not null,                    -- no foreign key: the blob must still be found after its account is gone
  not_before timestamptz not null default now());
create index on core.file_removals (not_before, file_id);              -- the sweep walks the queue in this order
-- Every row that leaves core.files, by whatever statement, puts its blob on the removal queue in the same transaction.
create function core.queue_file_removal() returns trigger language plpgsql as $$
begin
  insert into core.file_removals (file_id, account_id) values (old.id, old.account_id)
    on conflict (file_id) do update set not_before = now();
  return null;
end $$;
create trigger files_queue_removal after delete on core.files
  for each row execute function core.queue_file_removal();
