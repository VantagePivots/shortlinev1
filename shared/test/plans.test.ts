import { expect, test } from 'vitest';
import { CAP_CLOSE, CAP_NEAR, DUE_REMINDER_DAYS, GRACE_DAYS, PLANS, PLAN_IDS, TRIAL_DAYS, TRIAL_PLAN, TRIAL_REMINDER_DAYS, capLevel, daysLeft, isPlanId, nextPlan, planOf, priceText } from '../src/plans.js';

test('the plans are three, smallest first, each with a cap and a price; the trial runs on the smallest', () => {
  expect(PLANS.map((p) => [p.id, p.name, p.records, p.monthlyCents, p.order])).toEqual([
    ['starter', 'Starter', 5000, 2900, 1], ['farm', 'Farm', 25000, 5900, 2], ['operation', 'Operation', 100000, 11900, 3]]);
  expect(PLAN_IDS).toEqual(['starter', 'farm', 'operation']);
  expect([TRIAL_PLAN, TRIAL_DAYS, GRACE_DAYS, CAP_NEAR, CAP_CLOSE]).toEqual(['starter', 30, 14, 80, 95]);
  expect([DUE_REMINDER_DAYS, TRIAL_REMINDER_DAYS]).toEqual([[7, 13], [7, 1]]);
  expect([planOf('farm').records, nextPlan('starter')?.id, nextPlan('farm')?.id, nextPlan('operation')]).toEqual([25000, 'farm', 'operation', null]);
  // An id that names no plan has no next plan; it is never taken for the smallest.
  expect(nextPlan('bogus' as never)).toBeNull();
  expect([isPlanId('farm'), isPlanId('Farm'), isPlanId(''), isPlanId(null), isPlanId('constructor')]).toEqual([true, false, false, false, false]);
  expect([priceText(2900), priceText(2950), priceText(11900), priceText(5)]).toEqual(['$29', '$29.50', '$119', '$0.05']);
  expect([priceText(105_000), priceText(105_050), priceText(123_456_789), priceText(0)]).toEqual(['$1,050', '$1,050.50', '$1,234,567.89', '$0']);
});

test('how near the cap a count is, to the record', () => {
  const at = (records: number, cap = 5000) => capLevel(records, cap);
  expect([at(0), at(3999), at(4000), at(4749), at(4750), at(4999), at(5000), at(5200)]).toEqual(['ok', 'ok', 'near', 'near', 'close', 'close', 'full', 'full']);
  expect([capLevel(0, 0), capLevel(7, 10), capLevel(8, 10), capLevel(9, 10), capLevel(10, 10), capLevel(0, 1), capLevel(1, 1)]).toEqual(['full', 'ok', 'near', 'near', 'full', 'ok', 'full']);
  // 95% of 3 is 2.85: two of three is near, never close by rounding.
  expect([capLevel(2, 3), capLevel(19, 20), capLevel(16, 20)]).toEqual(['ok', 'close', 'near']);
});

test('days left are calendar days between two dates, 0 on the last day itself, never below none', () => {
  // A trial begun on 2026-12-07 has 2027-01-06 as its last day: 30 days left on the day it starts.
  expect([daysLeft('2027-01-06', '2026-12-07'), daysLeft('2027-01-06', '2026-12-08'), daysLeft('2027-01-06', '2027-01-05'), daysLeft('2027-01-06', '2027-01-06'), daysLeft('2027-01-06', '2027-01-07')])
    .toEqual([TRIAL_DAYS, 29, 1, 0, 0]);
  // Across a month end, a leap day and a year end.
  expect([daysLeft('2026-02-01', '2026-01-31'), daysLeft('2026-03-01', '2026-02-28'), daysLeft('2028-03-01', '2028-02-28'), daysLeft('2028-02-29', '2028-02-28')])
    .toEqual([1, 1, 2, 1]);
  expect([daysLeft('2027-01-01', '2026-12-31'), daysLeft('2027-01-13', '2026-12-30'), daysLeft('2026-12-31', '2027-01-01')]).toEqual([1, 14, 0]);
  // A leap year has 366 days, another 365.
  expect([daysLeft('2029-01-01', '2028-01-01'), daysLeft('2028-01-01', '2027-01-01')]).toEqual([366, 365]);
  // Anything that is not a day is refused, never counted as a guess.
  for (const bad of ['2027-02-29', '2027-13-01', '2027-1-6', '2027-01-06T00:00:00Z', '']) expect(() => daysLeft(bad, '2027-01-01')).toThrow();
});
