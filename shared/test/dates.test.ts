import { expect, test } from 'vitest';
import { BUCKETS, BUCKET_NAMES, PERIODS, PERIOD_NAMES, addDays, bucketLabel, bucketStart, dateRange, dateValueText, isDay, weekStart } from '../src/dates.js';
import type { PeriodName } from '../src/types.js';

const range = (period: PeriodName, today: string, days?: number) => {
  const r = dateRange(days === undefined ? { period } : { period, days }, today);
  return `${r.from}..${r.to}`;
};

test('days are real calendar days in years 1 to 9999, and move by whole days', () => {
  expect(['2024-02-29', '0001-01-01', '9999-12-31'].map(isDay)).toEqual([true, true, true]);
  expect(['2026-02-29', '0000-12-31', '2026-13-01', '2026-1-01', 20260101, null].map(isDay)).toEqual([false, false, false, false, false, false]);
  expect([addDays('2026-12-31', 1), addDays('2024-03-01', -1), addDays('0001-01-02', -1), addDays('0099-12-31', 1)])
    .toEqual(['2027-01-01', '2024-02-29', '0001-01-01', '0100-01-01']);
});

test('weeks start on Sunday', () => {
  // 2026-12-06 is a Sunday.
  expect(['2026-12-06', '2026-12-07', '2026-12-12', '2026-12-13', '2027-01-01'].map(weekStart))
    .toEqual(['2026-12-06', '2026-12-06', '2026-12-06', '2026-12-13', '2026-12-27']);
});

test('every named period, worked out from the day given as today', () => {
  expect(PERIODS.map((p) => PERIOD_NAMES[p])).toEqual(['today', 'yesterday', 'tomorrow', 'this week', 'last week', 'this month', 'last month',
    'this year', 'last year', 'the last N days', 'the next N days']);
  const today = '2026-12-08';   // a Tuesday
  expect(PERIODS.map((p) => range(p, today, p === 'lastDays' || p === 'nextDays' ? 7 : undefined))).toEqual([
    '2026-12-08..2026-12-08', '2026-12-07..2026-12-07', '2026-12-09..2026-12-09', '2026-12-06..2026-12-12', '2026-11-29..2026-12-05',
    '2026-12-01..2026-12-31', '2026-11-01..2026-11-30', '2026-01-01..2026-12-31', '2025-01-01..2025-12-31',
    '2026-12-02..2026-12-08', '2026-12-08..2026-12-14']);
});

test('periods on the last day of a month and of a year, in a leap year, and the shortest and longest runs of days', () => {
  expect(range('tomorrow', '2026-12-31')).toBe('2027-01-01..2027-01-01');
  expect(range('thisMonth', '2024-02-29')).toBe('2024-02-01..2024-02-29');
  expect(range('lastMonth', '2026-03-31')).toBe('2026-02-01..2026-02-28');
  expect(range('lastMonth', '2026-01-15')).toBe('2025-12-01..2025-12-31');
  expect(range('thisWeek', '2026-12-31')).toBe('2026-12-27..2027-01-02');
  expect(range('lastWeek', '2027-01-02')).toBe('2026-12-20..2026-12-26');
  expect(range('lastYear', '2027-01-01')).toBe('2026-01-01..2026-12-31');
  expect(range('lastDays', '2026-03-01', 1)).toBe('2026-03-01..2026-03-01');
  expect(range('nextDays', '2026-03-01', 366)).toBe('2026-03-01..2027-03-01');
  expect(dateRange({ date: '2026-07-04' }, '2026-12-08')).toEqual({ from: '2026-07-04', to: '2026-07-04' });
});

test('a date value in words', () => {
  expect([dateValueText({ date: '2026-07-04' }), dateValueText({ period: 'thisMonth' }), dateValueText({ period: 'lastDays', days: 30 })])
    .toEqual(['2026-07-04', 'this month', 'the last 30 days']);
});

test('dates fall into day, week, month, quarter and year buckets, each named by its first day', () => {
  expect(BUCKETS.map((b) => BUCKET_NAMES[b])).toEqual(['Day', 'Week', 'Month', 'Quarter', 'Year']);
  expect(BUCKETS.map((b) => bucketStart('2026-11-30', b))).toEqual(['2026-11-30', '2026-11-29', '2026-11-01', '2026-10-01', '2026-01-01']);
  expect(BUCKETS.map((b) => bucketLabel(bucketStart('2026-11-30', b), b)))
    .toEqual(['2026-11-30', 'Week of 2026-11-29', 'November 2026', '2026 Q4', '2026']);
  expect(['2026-01-01', '2026-03-31', '2026-04-01', '2026-09-30', '2026-12-31'].map((d) => bucketStart(d, 'quarter')))
    .toEqual(['2026-01-01', '2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01']);
  expect(bucketLabel('0042-01-01', 'year')).toBe('42');
});

test('isDay refuses anything that is not exactly a real day', () => {
  const refused = ['2026-02-30', '2025-02-29', '1900-02-29', '2026-04-31', '2026-00-10', '2026-12-00', '2026-12-32', '2026-12-08T10:00:00Z',
    '2026-12-08 ', ' 2026-12-08', '2026-12-08\n', '2026-12- 8', '', 'today', '٢٠٢٦-١٢-٠٨', undefined, {}, [], true, new Date(0)];
  expect(refused.map(isDay)).toEqual(refused.map(() => false));
  expect(['2000-02-29', '2026-12-31', '0400-02-29'].map(isDay)).toEqual([true, true, true]);
});

test('day arithmetic stops at the first and last day that can be written', () => {
  expect([addDays('0001-01-01', -1), addDays('9999-12-31', 1), addDays('2026-12-08', 0), addDays('2026-12-08', 366)])
    .toEqual(['0001-01-01', '9999-12-31', '2026-12-08', '2027-12-09']);
});
