-- How many checks of an import have begun. A check takes the next number as it begins and writes its answer only while
-- that number is still the last one taken, so a check that a later one overtook writes nothing; a run claims the import
-- only for the check it was sent after.
alter table core.imports add column checks integer not null default 0;
