import { expect, test } from 'vitest';
import { TRIAL_DAYS, TRIAL_PLAN, planOf } from '../src/plans.js';
import { COMPARE_PEOPLE, SEAT_PRICE, SUPPORT_EMAIL, compareLines, readLegal, seatCost, trialPromise } from '../src/site.js';

test('the comparison is arithmetic a reader can check, from the listed price, its source and its day', () => {
  expect(SEAT_PRICE).toEqual({ product: 'Quickbase', plan: 'Team', centsPerSeat: 3500, basis: 'per user, per month, priced annually',
    note: 'not counting its platform minimum fee', source: 'https://www.quickbase.com/plans-and-pricing', checked: '2026-12-07' });
  expect([COMPARE_PEOPLE, seatCost(12), seatCost(1)]).toEqual([12, 42000, 3500]);
  for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => seatCost(bad)).toThrow();
  expect(compareLines(12)).toEqual({
    listed: "Quickbase's Team plan is listed at $35 per user, per month, priced annually, not counting its platform minimum fee.",
    sum: 'For 12 people that is 12 × $35 = $420 a month.',
    flat: "Shortline's Starter plan is $29 a month for everyone, for up to 5,000 records.",
    source: "Quickbase's price is as listed at quickbase.com/plans-and-pricing on 2026-12-07. Quickbase is a trademark of its owner, which has no connection with Shortline.",
  });
  expect(compareLines(3).sum).toBe('For 3 people that is 3 × $35 = $105 a month.');
  expect(compareLines(1000).sum).toBe('For 1,000 people that is 1,000 × $35 = $35,000 a month.');
  for (const cents of [0, -100, 12.5]) expect(() => seatCost(2, { ...SEAT_PRICE, centsPerSeat: cents })).toThrow();
  // A figure changed in its one place changes every sentence that uses it.
  const other = compareLines(10,
    { product: 'Fieldbase', plan: 'Crew', centsPerSeat: 4050, basis: 'for each person, each month, paid yearly', note: 'before its setup charge', source: 'http://fieldbase.test/prices/', checked: '2027-02-01' },
    { id: 'starter', name: 'Homestead', records: 6000, monthlyCents: 3900, order: 1 });
  expect(other).toEqual({
    listed: "Fieldbase's Crew plan is listed at $40.50 for each person, each month, paid yearly, before its setup charge.",
    sum: 'For 10 people that is 10 × $40.50 = $405 a month.',
    flat: "Shortline's Homestead plan is $39 a month for everyone, for up to 6,000 records.",
    source: "Fieldbase's price is as listed at fieldbase.test/prices on 2027-02-01. Fieldbase is a trademark of its owner, which has no connection with Shortline.",
  });
  expect(trialPromise()).toBe('Free for 30 days on the Starter plan, up to 5,000 records. No card needed.');
  expect(trialPromise()).toBe(trialPromise(TRIAL_DAYS, planOf(TRIAL_PLAN)));
  expect(trialPromise(14, { id: 'starter', name: 'Homestead', records: 12000, monthlyCents: 3900, order: 1 })).toBe('Free for 14 days on the Homestead plan, up to 12,000 records. No card needed.');
  expect(SUPPORT_EMAIL).toMatch(/^[^@\s]+@[^@\s]+$/);
});

test('a legal text is to come until its first line stops saying so; headings and paragraphs are read in order', async () => {
  expect(readLegal('TO COME\nThe terms are still being written.\n')).toEqual({ toCome: true, blocks: [{ kind: 'text', text: 'The terms are still being written.' }] });
  expect(readLegal('\n\n  \nTO COME')).toEqual({ toCome: true, blocks: [] });
  expect([readLegal('').toCome, readLegal(' \n ').toCome]).toEqual([true, true]);
  expect(readLegal('# Terms of use\r\n\r\nYou may use Shortline\r\nfor your business.\r\n\r\n# Payment\nPlans are billed monthly.')).toEqual({ toCome: false, blocks: [
    { kind: 'heading', text: 'Terms of use' }, { kind: 'text', text: 'You may use Shortline for your business.' }, { kind: 'heading', text: 'Payment' }, { kind: 'text', text: 'Plans are billed monthly.' }] });
  // A text that only mentions the words further down is not to come.
  expect(readLegal('These terms are no longer TO COME.\nTO COME').toCome).toBe(false);
  // It fails closed: a placeholder never reads as ready, however it was saved.
  for (const placeholder of ['\uFEFFTO COME\nSoon.\n', 'to come\nSoon.', 'To Come', '  TO COME\nSoon.', 'TO COME: later', 'TO COME\rSoon.', 'TO COME\r\nSoon.\r\n',
    '\u200B', '\u200B\n\u200BTO COME\nSoon.', '#', '# ', '#\n\n#  \n', '\uFEFF', '\u00A0\n\t'])
    expect([placeholder, readLegal(placeholder).toCome]).toEqual([placeholder, true]);
  expect(readLegal('TO COME\r\nSoon.\r\n')).toEqual({ toCome: true, blocks: [{ kind: 'text', text: 'Soon.' }] });
  expect(readLegal('TO COME: later\nSoon.').blocks).toEqual([{ kind: 'text', text: 'Soon.' }]);
  expect(readLegal('Line one\rline two')).toEqual({ toCome: false, blocks: [{ kind: 'text', text: 'Line one line two' }] });
  // A real text that starts with a heading is ready, byte-order mark or not.
  const ready = { toCome: false, blocks: [{ kind: 'heading', text: 'Terms' }, { kind: 'text', text: 'You may use Shortline.' }] };
  expect(readLegal('# Terms\nYou may use Shortline.\n')).toEqual(ready);
  expect(readLegal('\uFEFF# Terms\r\n\r\nYou may use Shortline.')).toEqual(ready);
  // As committed, both are to come.
  const fs = 'node:fs'; const { readFileSync } = await import(fs); for (const name of ['terms', 'privacy']) expect(readLegal(readFileSync(new URL(`../legal/${name}.txt`, import.meta.url), 'utf8')).toCome).toBe(true);
});
