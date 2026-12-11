-- Automatic number fields: each keeps its counter here, apart from the field's own row, so that a record being made
-- locks only the counter (never the field, which design changes lock), and so that a backup and a restore carry it.
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup','formula','attachment','user','autonumber'));
create table core.field_counters (
  field_id uuid primary key references core.fields on delete cascade,
  next bigint not null check (next between 1 and 10000000000));    -- the number the next record gets; one past the last given out
