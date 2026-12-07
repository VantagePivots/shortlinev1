import { expect, test } from 'vitest';
import { TEMPLATE_IDS, examplesRemovedText } from '../src/templates.js';

test('three templates, and what a removal says for every mix of removed and kept', () => {
  expect(TEMPLATE_IDS).toEqual(['equipment', 'farm-units', 'load-sheets']);
  expect(examplesRemovedText({ removed: 8, changed: 0, linked: 0 })).toBe('Removed 8 example records.');
  expect(examplesRemovedText({ removed: 1, changed: 0, linked: 0 })).toBe('Removed 1 example record.');
  expect(examplesRemovedText({ removed: 6, changed: 1, linked: 1 }))
    .toBe('Removed 6 example records. 1 was kept because it was changed. 1 was kept because other records link to it.');
  expect(examplesRemovedText({ removed: 0, changed: 2, linked: 2 }))
    .toBe('No example records were removed. 2 were kept because they were changed. 2 were kept because other records link to them.');
  expect(examplesRemovedText({ removed: 1234, changed: 0, linked: 0 })).toBe('Removed 1,234 example records.');
});
