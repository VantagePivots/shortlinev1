alter table core.tables add column label_field_id uuid references core.fields on delete set null;
create index on core.tables (label_field_id);
