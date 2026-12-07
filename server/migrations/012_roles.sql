alter table core.users add column name text;                          -- as others see them; null until given, and the email is shown then
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup','formula','attachment','user'));
create table core.roles (
  id uuid primary key,
  app_id uuid not null references core.apps on delete cascade,
  name text not null,
  definition jsonb not null,                   -- the role body as checkRole stored it
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (app_id, id));                        -- so a member's role can be held to its own app
create unique index on core.roles (app_id, lower(name));
create table core.app_members (
  app_id uuid not null references core.apps on delete cascade,
  user_id uuid not null references core.users on delete cascade,
  role_id uuid not null,
  primary key (app_id, user_id),               -- one role per person per app
  foreign key (app_id, role_id) references core.roles (app_id, id) on delete cascade);   -- a deleted role leaves its people with none
create index on core.app_members (role_id);                          -- a role's people, and its delete
create index on core.app_members (user_id);                          -- a removed member's rows
