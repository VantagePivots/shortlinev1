import type { DateBucket, DateValue, PeriodName } from './types.js';

// Days are `YYYY-MM-DD` text. Nothing here reads the clock or a time zone: every function is given its day,
// and all arithmetic goes through UTC dates so it is the same on every machine.

export const DATE_LIMITS = { maxDays: 366 } as const;

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;
const FIRST_DAY = '0001-01-01';
const LAST_DAY = '9999-12-31';

/** A UTC date at midnight; `setUTCFullYear` so a year under 100 is not read as 19xx. */
function utcDate(year: number, month: number, day: number): Date {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  return d;
}

function daysInMonth(year: number, month: number): number {
  return utcDate(year, month + 1, 0).getUTCDate();
}

function formatDay(d: Date): string {
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** The parts of a day already known to be real. */
function parts(day: string): { year: number; month: number; date: number } {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)), date: Number(day.slice(8, 10)) };
}

/** True for a real calendar day written `YYYY-MM-DD`, in years 1 to 9999. */
export function isDay(text: unknown): text is string {
  if (typeof text !== 'string' || !DAY_TEXT.test(text)) return false;
  const { year, month, date } = parts(text);
  return year >= 1 && month >= 1 && month <= 12 && date >= 1 && date <= daysInMonth(year, month);
}

/** The day `n` whole days after `day` (before it when `n` is negative). Stops at the first and last day that can be written. */
export function addDays(day: string, n: number): string {
  const { year, month, date } = parts(day);
  const moved = new Date(utcDate(year, month, date).getTime() + n * MS_PER_DAY);
  const year0 = moved.getUTCFullYear();
  if (year0 < 1) return FIRST_DAY;
  if (year0 > 9999) return LAST_DAY;
  return formatDay(moved);
}

/** The day of the week of a day: 0 Sunday to 6 Saturday. */
export function weekdayOf(day: string): number {
  const { year, month, date } = parts(day);
  return utcDate(year, month, date).getUTCDay();
}

/** How many days the day's month has. */
export function monthLength(day: string): number {
  const { year, month } = parts(day);
  return daysInMonth(year, month);
}

/** The Sunday on or before the day. */
export function weekStart(day: string): string {
  const { year, month, date } = parts(day);
  return addDays(day, -utcDate(year, month, date).getUTCDay());
}

export const BUCKETS: readonly DateBucket[] = ['day', 'week', 'month', 'quarter', 'year'];
export const BUCKET_NAMES: Record<DateBucket, string> = { day: 'Day', week: 'Week', month: 'Month', quarter: 'Quarter', year: 'Year' };

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The first day of the bucket the day falls in (weeks start on Sunday). */
export function bucketStart(day: string, bucket: DateBucket): string {
  const { year, month } = parts(day);
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  switch (bucket) {
    case 'day': return day;
    case 'week': return weekStart(day);
    case 'month': return `${pad(year, 4)}-${pad(month, 2)}-01`;
    case 'quarter': return `${pad(year, 4)}-${pad(Math.floor((month - 1) / 3) * 3 + 1, 2)}-01`;
    case 'year': return `${pad(year, 4)}-01-01`;
  }
}

/** The name of the bucket that starts on `start`. */
export function bucketLabel(start: string, bucket: DateBucket): string {
  const { year, month } = parts(start);
  switch (bucket) {
    case 'day': return start;
    case 'week': return `Week of ${start}`;
    case 'month': return `${MONTH_NAMES[month - 1]} ${year}`;
    case 'quarter': return `${year} Q${Math.floor((month - 1) / 3) + 1}`;
    case 'year': return String(year);
  }
}

export const PERIODS: readonly PeriodName[] = ['today', 'yesterday', 'tomorrow', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth',
  'thisYear', 'lastYear', 'lastDays', 'nextDays'];
export const PERIOD_NAMES: Record<PeriodName, string> = {
  today: 'today', yesterday: 'yesterday', tomorrow: 'tomorrow', thisWeek: 'this week', lastWeek: 'last week',
  thisMonth: 'this month', lastMonth: 'last month', thisYear: 'this year', lastYear: 'last year',
  lastDays: 'the last N days', nextDays: 'the next N days',
};

/** Whether the period needs a number of days. */
export const takesDays = (period: PeriodName): boolean => period === 'lastDays' || period === 'nextDays';

/** The day, or the period in words (`the last 30 days`). */
export function dateValueText(value: DateValue): string {
  if ('date' in value) return value.date;
  const name = PERIOD_NAMES[value.period];
  return takesDays(value.period) && value.days !== undefined ? name.replace('N', String(value.days)) : name;
}

function monthRange(year: number, month: number): { from: string; to: string } {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(daysInMonth(year, month)).padStart(2, '0')}` };
}

/** The first and last day (both included) a date value covers when the report runs on `today`. */
export function dateRange(value: DateValue, today: string): { from: string; to: string } {
  if ('date' in value) return { from: value.date, to: value.date };
  const { year, month } = parts(today);
  const days = value.days;
  switch (value.period) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const d = addDays(today, -1); return { from: d, to: d }; }
    case 'tomorrow': { const d = addDays(today, 1); return { from: d, to: d }; }
    case 'thisWeek': { const from = weekStart(today); return { from, to: addDays(from, 6) }; }
    case 'lastWeek': { const from = addDays(weekStart(today), -7); return { from, to: addDays(from, 6) }; }
    case 'thisMonth': return monthRange(year, month);
    case 'lastMonth': return month === 1 ? monthRange(year - 1, 12) : monthRange(year, month - 1);
    case 'thisYear': return yearRange(year);
    case 'lastYear': return yearRange(year - 1);
    case 'lastDays': return { from: addDays(today, 1 - wholeDays(days)), to: today };
    case 'nextDays': return { from: today, to: addDays(today, wholeDays(days) - 1) };
  }
}

function yearRange(year: number): { from: string; to: string } {
  const y = String(year).padStart(4, '0');
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

function wholeDays(days: number | undefined): number {
  if (days === undefined || !Number.isInteger(days) || days < 1 || days > DATE_LIMITS.maxDays) {
    throw new RangeError(`days must be a whole number from 1 to ${DATE_LIMITS.maxDays}`);
  }
  return days;
}
