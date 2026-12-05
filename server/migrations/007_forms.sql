create table core.forms (
  id uuid primary key,
  table_id uuid not null references core.tables on delete cascade,
  name text not null,
  position integer not null,
  created_at timestamptz not null default now());
create unique index on core.forms (table_id, lower(name));
create table core.form_fields (
  form_id uuid not null references core.forms on delete cascade,
  field_id uuid not null references core.fields on delete cascade,
  position integer not null,
  required boolean not null default false,
  default_value jsonb,
  keep boolean not null default false,
  hidden boolean not null default false,
  primary key (form_id, field_id));
create index on core.form_fields (field_id);
