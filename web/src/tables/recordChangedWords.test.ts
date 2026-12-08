import { RECORD_CHANGED as SERVER_RECORD_CHANGED, RECORD_CHANGED_BY_AUTOMATION } from '@shortline/shared/forms';
import { RECORD_CHANGED, recordChanged } from './saveFailure';

// The server's two sentences, given other words here: the page must tell them apart by the shared constants, not a copy.
vi.mock('@shortline/shared/forms', async (original) => ({
  ...(await original<typeof import('@shortline/shared/forms')>()),
  RECORD_CHANGED: 'A person saved this record first.',
  RECORD_CHANGED_BY_AUTOMATION: 'An automation saved this record first.',
}));

test("a form tells a person's change from an automation's by the shared sentences alone", () => {
  expect(SERVER_RECORD_CHANGED).toBe('A person saved this record first.');
  expect(recordChanged(SERVER_RECORD_CHANGED)).toBe(RECORD_CHANGED);
  expect(recordChanged(RECORD_CHANGED_BY_AUTOMATION)).toBe(
    'An automation saved this record first. Reload shows the saved record; what you typed or added will be replaced.',
  );
  // The words the page once kept its own copy of are no longer the person's sentence.
  expect(recordChanged('Someone else changed this record. Reload to see their changes.')).not.toBe(RECORD_CHANGED);
});
