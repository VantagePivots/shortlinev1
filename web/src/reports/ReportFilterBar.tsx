import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FieldDef, Page, RecordDto, ReportBody, TableDef } from '@tabulary/shared';
import { todayIn } from '@tabulary/shared/forms';
import {
  QUICK_PICKS, REPORT_FILTER_LIMITS, dateFieldsOf, filtersOn, pickFieldsOf, pickKindOf, quickPickOf, quickRange,
  type ReportFilters,
} from '@tabulary/shared/report-filters';
import { api } from '../api/client';
import { PEOPLE_KEPT_FOR } from '../people/PersonPicker';
import { fetchPeople, peopleKey } from '../people/api';
import { recordsPath } from '../tables/useRecords';
import { usePhone } from '../usePhone';

/** The text on the phone's disclosure: `Filters`, with how many controls are on in brackets when any are. */
export const filtersButtonText = (on: number): string => (on > 0 ? `Filters (${on})` : 'Filters');

/** The date field a report's range is on until another is chosen: the one it groups or sorts by, else the table's first. */
export function defaultDateField(body: ReportBody, dates: readonly FieldDef[]): FieldDef | null {
  const named = body.kind === 'list'
    ? [...(body.groupBy ? [body.groupBy.fieldId] : []), ...body.sort.map((s) => s.fieldId)]
    : body.groups.map((g) => g.fieldId);
  for (const id of named) {
    const found = dates.find((f) => f.id === id);
    if (found) return found;
  }
  return dates[0] ?? null;
}

interface BarProps {
  table: TableDef;
  report: ReportBody;
  timeZone: string;
  filters: ReportFilters;
  onChange(next: ReportFilters): void;
}

/**
 * The filter bar above a report's result: a date range and a pick-list for each choice, link, person and yes/no field
 * the viewer may read (the table they are told of has no other). A desk shows it as one row that wraps; a phone, as a
 * disclosure called Filters, closed until it is opened. What is on lives in the address, which the page keeps; the bar
 * only says what changed (`onChange`).
 */
export function ReportFilterBar({ table, report, timeZone, filters, onChange }: BarProps) {
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const id = useId();
  const dates = dateFieldsOf(table);
  const picks = pickFieldsOf(table);
  const on = filtersOn(filters);
  if (dates.length === 0 && picks.length === 0) return null;
  const inBar = picks.slice(0, REPORT_FILTER_LIMITS.inBar);
  const rest = picks.slice(REPORT_FILTER_LIMITS.inBar);
  const showBody = !phone || open;

  const setPick = (fieldId: string, values: string[]) => {
    const others = filters.picks.filter((p) => p.fieldId !== fieldId);
    onChange({ ...filters, picks: values.length === 0 ? others : [...others, { fieldId, values }] });
  };
  const valuesOf = (fieldId: string): string[] => filters.picks.find((p) => p.fieldId === fieldId)?.values ?? [];

  return (
    <section aria-label="Filters" className="report-filters">
      {phone ? (
        <button type="button" className="filters-toggle" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen((o) => !o)}>
          {filtersButtonText(on)}
        </button>
      ) : null}
      {showBody ? (
        <div id={`${id}-body`} className="filters-body">
          {dates.length > 0 ? <DateRange dates={dates} report={report} timeZone={timeZone} filters={filters} onChange={onChange} /> : null}
          {inBar.map((f) => <PickControl key={f.id} table={table} field={f} values={valuesOf(f.id)} onPick={(v) => setPick(f.id, v)} />)}
          {rest.length > 0 ? (
            <div className="filters-more">
              <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)}>More filters</button>
              {more ? (
                <div className="filters-more-body">
                  {rest.map((f) => <PickControl key={f.id} table={table} field={f} values={valuesOf(f.id)} onPick={(v) => setPick(f.id, v)} />)}
                </div>
              ) : null}
            </div>
          ) : null}
          {on > 0 || (filters.date !== null) ? <button type="button" className="filters-clear" onClick={() => onChange({ date: null, picks: [] })}>Clear filters</button> : null}
        </div>
      ) : null}
    </section>
  );
}

function DateRange({ dates, report, timeZone, filters, onChange }: Pick<BarProps, 'report' | 'timeZone' | 'filters' | 'onChange'> & { dates: FieldDef[] }) {
  const id = useId();
  const fallback = defaultDateField(report, dates)!;
  const chosen = dates.find((f) => f.id === filters.date?.fieldId) ?? fallback;
  const from = filters.date?.from ?? null;
  const to = filters.date?.to ?? null;
  const today = todayIn(timeZone, new Date());
  const quick = quickPickOf(from, to, today);
  const set = (fieldId: string, nextFrom: string | null, nextTo: string | null) => {
    const plain = nextFrom === null && nextTo === null && fieldId === fallback.id;
    onChange({ ...filters, date: plain ? null : { fieldId, from: nextFrom, to: nextTo } });
  };
  return (
    <fieldset className="filters-dates">
      <legend>{dates.length > 1 ? 'Dates' : chosen.name}</legend>
      {dates.length > 1 ? (
        <label className="filters-field" htmlFor={`${id}-field`}>
          <span>Date field</span>
          <select id={`${id}-field`} value={chosen.id} onChange={(e) => set(e.target.value, from, to)}>
            {dates.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      ) : null}
      <label className="filters-field" htmlFor={`${id}-from`}>
        <span>From</span>
        <input id={`${id}-from`} type="date" value={from ?? ''} onChange={(e) => set(chosen.id, e.target.value || null, to)} />
      </label>
      <label className="filters-field" htmlFor={`${id}-to`}>
        <span>To</span>
        <input id={`${id}-to`} type="date" value={to ?? ''} onChange={(e) => set(chosen.id, from, e.target.value || null)} />
      </label>
      <div className="filters-quick">
        {QUICK_PICKS.map(({ pick, label }) => {
          const range = quickRange(pick, today);
          return <button key={pick} type="button" aria-pressed={quick === pick} onClick={() => set(chosen.id, range.from, range.to)}>{label}</button>;
        })}
      </div>
    </fieldset>
  );
}

interface Option { value: string; label: string }

const SEARCH_WAIT = 250;
/** A link field's records by name: the first 50, or those a search finds, from the linked table. */
function useRecordOptions(field: FieldDef, search: string, enabled: boolean) {
  const target = field.config?.kind === 'link' ? field.config.targetTableId : '';
  const [asked, setAsked] = useState(search);
  useEffect(() => {
    const t = setTimeout(() => setAsked(search), search === '' ? 0 : SEARCH_WAIT);
    return () => clearTimeout(t);
  }, [search]);
  return useQuery({
    queryKey: ['report-filter-records', target, asked.trim()],
    enabled: enabled && target !== '',
    queryFn: async (): Promise<Option[]> => {
      const query = new URLSearchParams({ limit: String(REPORT_FILTER_LIMITS.listRecords), sort: 'id', dir: 'asc' });
      if (asked.trim() !== '') query.set('search', asked.trim());
      const page = await api<Page<RecordDto>>('GET', `${recordsPath(target)}?${query.toString()}`);
      return page.items.map((r) => ({ value: r.id, label: r.label }));
    },
  });
}

function PickControl({ table, field, values, onPick }: { table: TableDef; field: FieldDef; values: string[]; onPick(values: string[]): void }) {
  const kind = pickKindOf(field)!;
  if (kind === 'yesno') return <YesNo field={field} value={values[0] ?? ''} onPick={onPick} />;
  return <PickList table={table} field={field} kind={kind} values={values} onPick={onPick} />;
}

function YesNo({ field, value, onPick }: { field: FieldDef; value: string; onPick(values: string[]): void }) {
  const id = useId();
  return (
    <label className="filters-field" htmlFor={id}>
      <span>{field.name}</span>
      <select id={id} value={value} onChange={(e) => onPick(e.target.value === '' ? [] : [e.target.value])}>
        <option value="">Any</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    </label>
  );
}

function PickList({ table, field, kind, values, onPick }: { table: TableDef; field: FieldDef; kind: 'choice' | 'link' | 'user'; values: string[]; onPick(values: string[]): void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // The people of the app are read only once a list of them is opened.
  const people = useQuery({ queryKey: peopleKey(table.appId), queryFn: () => fetchPeople(table.appId), staleTime: PEOPLE_KEPT_FOR, enabled: open && kind === 'user' });
  const records = useRecordOptions(field, search, open && kind === 'link');
  // Records seen in any list so far keep their names while picked, though a later search no longer lists them.
  const [known, setKnown] = useState<Record<string, string>>({});
  useEffect(() => {
    if (records.data) setKnown((k) => ({ ...k, ...Object.fromEntries(records.data.map((o) => [o.value, o.label])) }));
  }, [records.data]);

  let options: Option[] = [];
  let note = '';
  if (kind === 'choice') options = (field.options ?? []).map((o) => ({ value: o, label: o }));
  else if (kind === 'user') {
    options = (people.data ?? []).map((p) => ({ value: p.userId.toLowerCase(), label: p.name }));
    if (people.isPending && open) note = 'Loading people...';
    else if (people.isError) note = "The people couldn't be read.";
  } else {
    options = records.data ?? [];
    if (records.isPending && open) note = 'Loading records...';
    else if (records.isError) note = "The records couldn't be read.";
    else if (records.data && records.data.length === 0) note = 'No records found.';
    // A picked record the list does not hold stays in it, so it can be taken off.
    const listed = new Set(options.map((o) => o.value));
    options = [...values.filter((v) => !listed.has(v)).map((v) => ({ value: v, label: known[v] ?? `Record ${v}` })), ...options];
  }
  const toggle = (value: string) => onPick(values.includes(value) ? values.filter((v) => v !== value) : [...values, value]);
  const close = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="filters-pick" onKeyDown={close}>
      <button type="button" aria-expanded={open} aria-controls={`${id}-list`} onClick={() => setOpen((o) => !o)}>
        {values.length > 0 ? `${field.name} (${values.length})` : field.name}
      </button>
      {open ? (
        <div id={`${id}-list`} className="filters-list" role="group" aria-label={field.name}>
          {kind === 'link' ? (
            <input type="search" aria-label={`Search ${field.name}`} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          ) : null}
          {note ? <p role="status" className="filters-note">{note}</p> : null}
          {options.map((o) => (
            <label key={o.value} className="filters-option">
              <input type="checkbox" checked={values.includes(o.value)} onChange={() => toggle(o.value)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
