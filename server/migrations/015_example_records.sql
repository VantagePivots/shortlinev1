-- The records a template put in an app as examples: Remove the example records deletes exactly these, while unchanged.
-- A row whose record was deleted by hand names nothing and is passed over; record ids are never given out twice.
create table core.example_records (
  table_id uuid not null references core.tables on delete cascade,
  record_id bigint not null,
  primary key (table_id, record_id));
