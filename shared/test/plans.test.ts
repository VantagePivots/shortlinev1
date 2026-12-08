import { expect, test } from 'vitest';
import { CAP_CLOSE, CAP_NEAR, GRACE_DAYS, PLANS, PLAN_IDS, TRIAL_DAYS, TRIAL_PLAN, capLevel, daysLeft, isPlanId, nextPlan, planOf, priceText } from '../src/plans.js';

test('the plans are three, smallest first, each with a cap and a price; the trial runs on the smallest', () => {
  expect(PLANS.map((p) => [p.id, p.name, p.records, p.monthlyCents, p.order])).toEqual([
    ['starter', 'Starter', 5000, 2900, 1], ['farm', 'Farm', 25000, 5900, 2], ['operation', 'Operation', 100000, 11900, 3]]);
  expect(PLAN_IDS).toEqual(['starter', 'farm', 'operation']);
  expect([TRIAL_PLAN, TRIAL_DAYS, GRACE_DAYS, CAP_NEAR, CAP_CLOSE]).toEqual(['starter', 30, 14, 80, 95]);
  expect([planOf('farm').records, nextPlan('starter')?.id, nextPlan('farm')?.id, nextPlan('operation')]).toEqual([25000, 'farm', 'operation', null]);
  expect([isPlanId('farm'), isPlanId('Farm'), isPlanId(''), isPlanId(null), isPlanId('constructor')]).toEqual([true, false, false, false, false]);
  expect([priceText(2900), priceText(2950), priceText(11900), priceText(5)]).toEqual(['$29', '$29.50', '$119', '$0.05']);
});

test('how near the cap a count is, to the record', () => {
  const at = (records: number, cap = 5000) => capLevel(records, cap);
  expect([at(0), at(3999), at(4000), at(4749), at(4750), at(4999), at(5000), at(5200)]).toEqual(['ok', 'ok', 'near', 'near', 'close', 'close', 'full', 'full']);
  expect([capLevel(0, 0), capLevel(7, 10), capLevel(8, 10), capLevel(9, 10), capLevel(10, 10), capLevel(0, 1), capLevel(1, 1)]).toEqual(['full', 'ok', 'near', 'near', 'full', 'ok', 'full']);
  // 95% of 3 is 2.85: two of three is near, never close by rounding.
  expect([capLevel(2, 3), capLevel(19, 20), capLevel(16, 20)]).toEqual(['ok', 'close', 'near']);
});

test('days left are whole, rounded up, and never below none', () => {
  const start = new Date('2026-12-07T15:00:00Z');
  const end = new Date(start.getTime() + TRIAL_DAYS * 86_400_000);
  const left = (now: string | number) => daysLeft(end, new Date(typeof now === 'number' ? end.getTime() - now : now));
  expect([left('2026-12-07T15:00:00Z'), left('2026-12-07T15:00:01Z'), left('2026-12-08T15:00:00Z'), left(86_400_000), left(86_400_001), left(1), left(0), left(-5)])
    .toEqual([30, 30, 29, 1, 2, 1, 0, 0]);
});
