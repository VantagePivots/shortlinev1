alter table core.apps add column home_version integer not null default 1;   -- raised by every change of the home list
create table core.app_home_reports (
  app_id uuid not null references core.apps on delete cascade,
  report_id uuid not null references core.reports on delete cascade,   -- a deleted report leaves the home page with it
  position integer not null,
  primary key (app_id, report_id));
create index on core.app_home_reports (report_id);                   -- a deleted report's place on a home page
