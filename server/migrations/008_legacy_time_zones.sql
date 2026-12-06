-- Zone names that Postgres lists but reads differently from the browser's runtime are no longer accepted at sign-up;
-- an account that stored one before then is moved to UTC, as sign-up now does.
update core.accounts set time_zone = 'UTC' where time_zone in ('CET', 'EET', 'WET', 'MET', 'posixrules');
