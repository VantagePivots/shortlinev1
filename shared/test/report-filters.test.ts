import { expect, test } from 'vitest';
import { conditionProblem } from '../src/filter.js';
import {
  checkReportFilters, dateFieldsOf, dayWords, filtersOn, pickFieldsOf, quickPickOf, quickRange, readReportFilters, reportFilterQuery,
  reportFiltersWords, type ReportFilters,
} from '../src/reportFilters.js';
import type { Condition } from '../src/types.js';
import { field, orders, scopeOf } from './scope.js';

const person = field('wo', 'who', 'Assigned', 'user', null, 11);
const table = { ...orders, fields: [...orders.fields.slice(0, 8), person] };
const ID = '123';
const PERSON = '2f0c1d9e-0000-4000-8000-000000000001';

test('the controls a table gets: its plain date fields, and choice, link, person and yes/no fields in its order', () => {
  expect(dateFieldsOf(table).map((f) => f.id)).toEqual(['opened']);
  expect(pickFieldsOf(table).map((f) => f.id)).toEqual(['paid', 'status', 'machine', 'who']);
});

test('filters are read from an address and written back the same way, other names left alone', () => {
  const f = readReportFilters(new URLSearchParams('page=2&date=opened&from=2026-11-01&to=&f.status=Open&f.status=Done%2C+x&f.paid=yes&f.machine='));
  expect(f).toEqual({ date: { fieldId: 'opened', from: '2026-11-01', to: null }, picks: [{ fieldId: 'status', values: ['Open', 'Done, x'] }, { fieldId: 'paid', values: ['yes'] }] });
  expect(reportFilterQuery(f)).toBe('&date=opened&from=2026-11-01&f.status=Open&f.status=Done%2C+x&f.paid=yes');
  expect(reportFilterQuery({ date: null, picks: [] })).toBe('');
  expect(filtersOn(f)).toBe(3);
  expect(filtersOn({ date: { fieldId: 'opened', from: null, to: null }, picks: [] })).toBe(0);
});

test('checking turns filters into conditions the run takes, picks in the table order, and refuses what does not fit', () => {
  const ok = checkReportFilters({ date: { fieldId: 'opened', from: '2026-11-01', to: null },
    picks: [{ fieldId: 'status', values: ['Open', 'Open', 'Done'] }, { fieldId: 'paid', values: ['no'] }, { fieldId: 'machine', values: [ID] }, { fieldId: 'who', values: [PERSON.toUpperCase()] }] }, table);
  expect(ok.ok && ok.filter).toEqual({ match: 'all', conditions: [
    { fieldId: 'opened', op: 'between', value: { from: '2026-11-01', to: null } },
    { fieldId: 'paid', op: 'notChecked', value: null },
    { fieldId: 'status', op: 'anyOf', value: ['Open', 'Done'] },
    { fieldId: 'machine', op: 'anyOf', value: [{ id: ID, label: null }] },
    { fieldId: 'who', op: 'anyOf', value: [{ id: PERSON, label: null }] },
  ] });
  const bad = (f: ReportFilters) => { const r = checkReportFilters(f, table); return r.ok ? null : r.problems; };
  expect(bad({ date: { fieldId: 'hours', from: '2026-11-01', to: null }, picks: [] })).toEqual({ 'filters.0': "Choose a field of this report's table" });
  expect(bad({ date: null, picks: [{ fieldId: 'machine', values: ['x'] }] })).toEqual({ 'filters.0': 'Choose one or more records' });
  expect(bad({ date: null, picks: [{ fieldId: 'status', values: ['a'] }, { fieldId: 'status', values: ['b'] }] })?.['filters.1']).toBe('Each field can be filtered only once');
});

test('the run-only operators fit in a run and are refused in a save, with their values judged', () => {
  const scope = scopeOf(table);
  const c = (fieldId: string, op: string, value: unknown) => ({ fieldId, op, value }) as Condition;
  expect(conditionProblem(c('opened', 'between', { from: null, to: '2026-01-31' }), scope, 'run')).toBeNull();
  expect(conditionProblem(c('opened', 'between', { from: null, to: null }), scope, 'run')).not.toBeNull();
  expect(conditionProblem(c('opened', 'between', { from: '2026-02-01', to: '2026-01-01' }), scope, 'run')).not.toBeNull();
  expect(conditionProblem(c('opened', 'between', { from: null, to: '2026-01-31' }), scope, 'save')).toBe('Choose a condition that fits this field');
  expect(conditionProblem(c('machine', 'anyOf', [{ id: '5', label: null }]), scope, 'run')).toBeNull();
  expect(conditionProblem(c('machine', 'anyOf', []), scope, 'run')).toBe('Choose one or more records');
  expect(conditionProblem(c('machine', 'anyOf', [{ id: '5' }, { id: '5' }]), scope, 'run')).toBe('Choose one or more records');
  expect(conditionProblem(c('who', 'anyOf', [{ id: PERSON, label: null }]), scope, 'run')).toBeNull();
  expect(conditionProblem(c('who', 'anyOf', [{ id: 'x', label: null }]), scope, 'run')).toBe('Choose one or more people');
  expect(conditionProblem(c('machine', 'anyOf', [{ id: '5', label: null }]), scope, 'save')).toBe('Choose a condition that fits this field');
});

test('the words, the days and the quick picks (this month is the account\'s)', () => {
  expect(dayWords('2026-11-01')).toBe('1 Nov 2026');
  const f: ReportFilters = { date: { fieldId: 'opened', from: '2026-11-01', to: '2026-11-30' }, picks: [{ fieldId: 'paid', values: ['yes'] }, { fieldId: 'status', values: ['Open', 'Done'] }, { fieldId: 'machine', values: [ID, '9'] }] };
  expect(reportFiltersWords(f, table, (_id, v) => (v === ID ? 'North 40' : null)))
    .toBe('Filtered: Opened from 1 Nov 2026 to 30 Nov 2026; Paid is yes; Status is Open or Done; Equipment is North 40 or a record that no longer exists');
  expect(reportFiltersWords({ date: null, picks: [] }, table, () => null)).toBe('');
  expect(quickRange('thisMonth', '2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  expect(quickRange('lastMonth', '2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  expect(quickRange('thisYear', '2026-06-01')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  expect(quickRange('all', '2026-06-01')).toEqual({ from: null, to: null });
  expect(quickPickOf('2026-06-01', '2026-06-30', '2026-06-10')).toBe('thisMonth');
  expect(quickPickOf('2026-06-02', null, '2026-06-10')).toBeNull();
});
