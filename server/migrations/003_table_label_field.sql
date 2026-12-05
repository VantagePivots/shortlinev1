alter table core.tables add column label_field_id uuid references core.fields on delete set null;
