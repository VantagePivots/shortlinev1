create extension if not exists citext;
create schema core;
create table core.accounts (
  id uuid primary key, name text not null, created_at timestamptz not null default now());
create table core.users (
  id uuid primary key, account_id uuid not null references core.accounts on delete cascade,
  email citext not null unique, password_hash text, is_owner boolean not null default false,
  email_verified_at timestamptz, created_at timestamptz not null default now());
create table core.sessions (
  id uuid primary key, user_id uuid not null references core.users on delete cascade,
  token_hash text not null unique, expires_at timestamptz not null);
create table core.email_tokens (
  id uuid primary key, user_id uuid not null references core.users on delete cascade,
  purpose text not null check (purpose in ('verify', 'invite')),
  token_hash text not null unique, expires_at timestamptz not null, used_at timestamptz);
create table core.login_failures (email citext not null, failed_at timestamptz not null default now());
create index on core.login_failures (email, failed_at);
create table core.apps (
  id uuid primary key, account_id uuid not null references core.accounts on delete cascade,
  name text not null, created_at timestamptz not null default now());
create unique index on core.apps (account_id, lower(name));
create table core.app_admins (
  app_id uuid not null references core.apps on delete cascade,
  user_id uuid not null references core.users on delete cascade, primary key (app_id, user_id));
create table core.tables (
  id uuid primary key, app_id uuid not null references core.apps on delete cascade,
  name text not null, created_at timestamptz not null default now());
create unique index on core.tables (app_id, lower(name));
create table core.fields (
  id uuid primary key, table_id uuid not null references core.tables on delete cascade,
  name text not null, type text not null check (type in ('text','number','date','checkbox','choice')),
  required boolean not null default false, position integer not null, options jsonb);
create unique index on core.fields (table_id, lower(name));
