-- date(y, m, d) for formulas: blank for anything that is not a real date in years 1 to 9999. Never raises.
create function core.formula_date(y numeric, m numeric, d numeric) returns date
language plpgsql immutable parallel safe as $$
begin
  if y is null or m is null or d is null or y <> trunc(y) or m <> trunc(m) or d <> trunc(d)
     or y < 1 or y > 9999 or m < 1 or m > 12 or d < 1 or d > 31 then
    return null;
  end if;
  if d > extract(day from make_date(y::int, m::int, 1) + interval '1 month' - interval '1 day') then
    return null;
  end if;
  return make_date(y::int, m::int, d::int);
end $$;
-- today() for formulas: the date in the account's zone; a zone Postgres no longer knows gives UTC instead of failing.
create function core.formula_today(zone text) returns date
language plpgsql stable parallel restricted as $$
begin
  return (now() at time zone zone)::date;
exception when others then
  return (now() at time zone 'UTC')::date;
end $$;
