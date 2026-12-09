import { expect, test } from 'vitest';
import { TRIAL_DAYS, TRIAL_PLAN, planOf } from '../src/plans.js';
import { SUPPORT_EMAIL, readLegal, trialPromise } from '../src/site.js';

test('the trial promise is made from the days and the plan, and the support address is an address', () => {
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
