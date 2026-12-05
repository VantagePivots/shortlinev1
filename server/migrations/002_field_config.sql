alter table core.fields add column config jsonb;
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup'));
