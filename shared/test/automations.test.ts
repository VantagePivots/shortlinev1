import { expect, test } from 'vitest';
import {
  AUTOMATION_LIMITS, AUTOMATION_MESSAGES, RESULT_NAMES, RUN_MESSAGES, TRIGGER_KINDS, TRIGGER_NAMES, WEEKDAY_NAMES, automationNameTaken,
  automationsUseField, automationsUseTable, dueDays, fillTemplate, isEmailAddress, isTimeOfDay, mailFooter, noSuchField, parseTemplate,
  printTemplate, requiredMissing, roundPlaces, runWords, subjectLine, wallClock,
} from '../src/automations.js';
import { monthLength, weekdayOf } from '../src/dates.js';
import type { AutomationTrigger } from '../src/types.js';
import { orders } from './scope.js';

type Due = Extract<AutomationTrigger, { kind: 'date' | 'schedule' }>;
const at = (iso: string) => new Date(iso);
const LA = 'America/Los_Angeles';

test('the limits and words of automations are stated once', () => {
  expect(AUTOMATION_LIMITS).toEqual({
    maxAutomations: 50, maxActions: 5, maxRecipients: 10, maxSettings: 50, maxSubject: 200, maxBody: 10_000, maxDays: 366,
    maxDepth: 3, failuresToOff: 20, scheduleRecords: 1_000, mailsPerDay: 200, logDays: 90, logRuns: 10_000, logPage: 50,
    catchUpHours: 24, claimMinutes: 10, busyTries: 3, busyWaitSeconds: 30, mailTimeoutSeconds: 30,
  });
  expect(TRIGGER_KINDS.map((k) => TRIGGER_NAMES[k])).toEqual([
    'A record is added', 'A record is changed', 'A record comes to meet the conditions', 'A date in a record arrives', 'On a schedule']);
  expect(WEEKDAY_NAMES).toEqual(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
  expect(RESULT_NAMES).toEqual({ queued: 'Waiting to run', running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' });
  // Every text of the Messages table that starts AUTOMATION_MESSAGES. or RUN_MESSAGES. is pinned here, key by key.
  expect(AUTOMATION_MESSAGES).toEqual({
    trigger: 'Choose what sets the automation off', changedFields: 'Choose fields of this table that a person fills in, each once',
    dateField: 'Choose a field of this table that holds a date', days: 'Enter a whole number of days, up to 366', at: 'Choose a time of day',
    repeat: 'Choose every day, days of the week or a day of the month', weekdays: 'Choose at least one day of the week',
    monthDay: 'Choose a day of the month from 1 to 31', each: 'Choose each record or once with no record',
    reachesNeeds: 'Add at least one condition: the automation runs when a record comes to meet them',
    noRecordFilter: 'Conditions are judged on a record. Run it for each record, or remove them.',
    noRecord: "This runs with no record, so it can't use a record's fields",
    actionsNeeded: 'Add at least one action', actionsTooMany: 'An automation can have up to 5 actions', actionKind: 'Choose what the action does',
    toNeeded: 'Add at least one address to send to', toTooMany: 'Send to up to 10 addresses', address: 'Enter an email address',
    toField: 'Choose a field that holds text', subject: 'Give the email a subject', subjectLong: 'Keep the subject under 200 characters',
    body: 'Write what the email says', bodyLong: 'Keep the message under 10,000 characters', addTable: 'Choose a table of this app',
    linkField: 'Choose a link field of this table', valuesNeeded: 'Set at least one field', valuesTooMany: 'Set up to 50 fields',
    valueField: 'Choose a field that can be given a value', valueOnce: 'A field can be set only once', source: 'Choose where the value comes from',
    sourceField: 'Choose a field of this table', sourceKind: "That field's value doesn't fit this field", today: 'Only a date field can be set to today',
    step: 'Only a number field can be increased or decreased, by a field that holds numbers', stepOnAdd: 'A new record has nothing to increase or decrease',
    fixed: 'Enter a value that fits this field', enabled: 'Choose on or off', needsFixing: 'This automation needs changing before it can run.',
    changed: 'Someone else saved this automation while you were changing it.', tooMany: 'An app can have up to 50 automations',
    order: "Give every one of this app's automations, each once", tooSlow: 'Finding the records took too long. Narrow the conditions.',
  });
  expect(RUN_MESSAGES).toEqual({
    tooDeep: 'Not run: automations had already set each other off three deep, and a chain stops there.',
    off: 'Not run: the automation was turned off before this could run.', recordGone: 'Not run: the record it was for no longer exists.',
    changedSince: 'Not run: the automation was changed before this could run.',
    matchedTooMany: 'More than 1,000 records matched, so only the first 1,000 were run.', alreadyDone: 'Already done on an earlier try.',
    mailLimit: 'This account has sent its 200 automation emails for today, so this one was not sent. More can be sent tomorrow.',
    unexpected: 'Something went wrong running this. Run it again.', notFailed: 'Only a failed run can be run again.',
    turnOnFirst: 'Turn the automation on to run this again.', filter: 'Choose an automation of this app and a result',
    turnedOff: 'Turned off after 20 failed runs in a row. The run log says what failed; fix it, then turn the automation on again.',
  });
  expect([noSuchField('Machine'), requiredMissing(['Title', 'Machine']), automationNameTaken('Add net'), automationsUseField(['A', 'B']), automationsUseTable(['A']),
    mailFooter('Shop', 'Overdue work orders')]).toEqual([
    'There is no field named "Machine" in this table', 'Give a value to each field the table requires: Title, Machine',
    'An automation named "Add net" already exists', 'Automations depend on this field: A, B', 'Automations depend on this table: A',
    'Sent by the automation "Overdue work orders" in the Shop app.']);
});

test('what a run did, in words', () => {
  expect(runWords.changed('Farm Units', 'North 40', ['Inventory increased by 50000.1'])).toBe('Changed North 40 in Farm Units: Inventory increased by 50000.1.');
  expect(runWords.changed('Work Orders', 'Hydraulic leak', [runWords.set('Closed on', '2026-12-10'), runWords.set('Notes', null)]))
    .toBe('Changed Hydraulic leak in Work Orders: Closed on set to 2026-12-10; Notes set to (empty).');
  expect([runWords.stepped('Inventory', 'increase', '50000.1'), runWords.stepped('Inventory', 'decrease', '2'), runWords.leftAsIs('Inventory', 'Net')])
    .toEqual(['Inventory increased by 50000.1', 'Inventory decreased by 2', 'Inventory left as it is, since Net is empty']);
  expect(runWords.added('Service History', 'JD 8245R')).toBe('Added JD 8245R to Service History.');
  expect(runWords.notAdded('Service History', [['Machine', 'This field is required'], ['Cost', 'Enter a number']]))
    .toBe('Not added to Service History. Machine: This field is required. Cost: Enter a number.');
  expect(runWords.notChanged('Farm Units', [['Inventory', 'That number is too large for this field']]))
    .toBe('Not changed in Farm Units. Inventory: That number is too large for this field.');
  expect(runWords.linkEmpty('Farm unit')).toBe('Farm unit is empty on this record, so there was no record to change.');
  expect(runWords.targetGone()).toBe('The record to change no longer exists.');
  expect(runWords.sent(['foreman@example.com', 'office@example.com'])).toBe('Sent to foreman@example.com, office@example.com.');
  expect(runWords.mailRefused('foreman@example.com')).toBe('The email to foreman@example.com could not be sent.');
  expect(runWords.noAddress('Foreman email')).toBe('Foreman email is empty on this record, so there was no address to send to.');
  expect(runWords.badAddress('Foreman email', 'ask Dave')).toBe('Foreman email holds "ask Dave", which is not an email address.');
  expect([0, 1, 3, 1000].map(runWords.matched)).toEqual(['No records matched.', '1 record matched. It has a run of its own.',
    '3 records matched. Each has a run of its own.', '1,000 records matched. Each has a run of its own.']);
});

test('an address, a time of day, and a number rounded as the database rounds it', () => {
  for (const good of ['foreman@example.com', 'a.b+c@farm.co.nz', `${'a'.repeat(242)}@example.com`]) expect(isEmailAddress(good), good).toBe(true);
  for (const bad of ['', 'ask Dave', 'a@b', '@b.com', 'a@.com', 'a @b.com', 'a@b.com ', 'a@b@c.com', `${'a'.repeat(243)}@example.com`, null, 7]) {
    expect(isEmailAddress(bad), String(bad)).toBe(false);
  }
  for (const good of ['00:00', '06:00', '23:59']) expect(isTimeOfDay(good), good).toBe(true);
  for (const bad of ['6:00', '24:00', '06:60', '06:00:00', ' 06:00', '', null, 600]) expect(isTimeOfDay(bad), String(bad)).toBe(false);
  expect(['1', '1.5', '12.340000', '1.1234564', '1.1234565', '0.9999995', '-0.0000004', '-1.9999995', '43333.2666666667', '999999999999999.9999995', 'abc']
    .map((text) => roundPlaces(text))).toEqual(['1', '1.5', '12.34', '1.123456', '1.123457', '1', '0', '-2', '43333.266667', '1000000000000000', 'abc']);
  expect(roundPlaces('2.5', 0)).toBe('3');
});

test('a template is typed with field names in braces, kept by field id, and filled once', () => {
  const parsed = parseTemplate('Overdue: {Notes} on { equipment }, opened {OPENED}', orders.fields);
  expect(parsed).toEqual({ ok: true, parts: [{ t: 'Overdue: ' }, { f: 'notes' }, { t: ' on ' }, { f: 'machine' }, { t: ', opened ' }, { f: 'opened' }] });
  if (!parsed.ok) throw new Error('the template did not parse');
  // Shown again with the fields' names as they are now.
  const renamed = orders.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'Title' } : f));
  expect(printTemplate(parsed.parts, renamed)).toBe('Overdue: {Title} on {Equipment}, opened {Opened}');
  expect(parseTemplate(printTemplate(parsed.parts, renamed), renamed)).toEqual(parsed);
  // Filled from a record's shown values; a value that itself holds braces is text and is not filled again.
  expect(fillTemplate(parsed.parts, { notes: '{Opened} {Notes}', machine: 'JD 8245R' })).toBe('Overdue: {Opened} {Notes} on JD 8245R, opened ');
  expect(parseTemplate('Cost {Cost}', orders.fields)).toEqual({ ok: false, problem: 'There is no field named "Cost" in this table' });
  // Braces that hold nothing, or have no partner on their line, are text as typed.
  for (const text of ['{}', '{ }', 'a { b', 'a } b', '{\n}', 'plain']) expect(parseTemplate(text, orders.fields), text).toEqual({ ok: true, parts: [{ t: text }] });
  expect(parseTemplate('', orders.fields)).toEqual({ ok: true, parts: [] });
  expect(printTemplate([{ t: 'x ' }, { f: 'gone' }], orders.fields)).toBe('x {A field no longer in this table}');
  expect(subjectLine('  Overdue:\r\n Hydraulic\tleak  ')).toBe('Overdue: Hydraulic leak');
  expect(Array.from(subjectLine('é'.repeat(300)))).toHaveLength(200);
});

test('a trigger falls due by the wall clock of the account\'s time zone, once for each day, whatever the clocks do', () => {
  const six: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true };
  // 06:00 on 10 December in Los Angeles is 14:00 UTC.
  expect(wallClock(LA, at('2026-12-10T14:00:00Z'))).toEqual({ day: '2026-12-10', minutes: 360 });
  expect(dueDays(six, LA, at('2026-12-10T13:59:00Z'), at('2026-12-10T14:00:00Z'))).toEqual(['2026-12-10']);
  expect(dueDays(six, LA, at('2026-12-10T14:00:00Z'), at('2026-12-10T14:01:00Z'))).toEqual([]);
  expect(dueDays(six, 'UTC', at('2026-12-10T13:59:00Z'), at('2026-12-10T14:00:00Z'))).toEqual([]);
  // A server that was down from the 8th: every day whose 06:00 passed meanwhile.
  expect(dueDays(six, LA, at('2026-12-08T15:00:00Z'), at('2026-12-10T14:30:00Z'))).toEqual(['2026-12-09', '2026-12-10']);
  // The clocks go forward on 14 March 2027: 02:30 never comes, and is due at the first minute after the gap.
  const halfPastTwo: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '02:30', each: false };
  expect(dueDays(halfPastTwo, LA, at('2027-03-14T09:59:00Z'), at('2027-03-14T10:00:00Z'))).toEqual(['2027-03-14']);
  // They go back on 1 November 2026: 01:30 comes twice and is due both times (one run, by its key), and the minute the hour repeats nothing is.
  const halfPastOne: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '01:30', each: false };
  expect(dueDays(halfPastOne, LA, at('2026-11-01T08:29:00Z'), at('2026-11-01T08:30:00Z'))).toEqual(['2026-11-01']);
  expect(dueDays(halfPastOne, LA, at('2026-11-01T09:29:00Z'), at('2026-11-01T09:30:00Z'))).toEqual(['2026-11-01']);
  expect(dueDays(halfPastOne, LA, at('2026-11-01T08:59:00Z'), at('2026-11-01T09:00:00Z'))).toEqual([]);
  // Days of the week, and a day of the month that a shorter month does not have.
  const twice: Due = { kind: 'schedule', repeat: { every: 'week', days: [1, 4] }, at: '06:00', each: true };
  expect(dueDays(twice, 'UTC', at('2026-12-06T00:00:00Z'), at('2026-12-13T00:00:00Z'))).toEqual(['2026-12-07', '2026-12-10']);
  const last: Due = { kind: 'schedule', repeat: { every: 'month', day: 31 }, at: '06:00', each: true };
  expect(dueDays(last, 'UTC', at('2027-02-27T00:00:00Z'), at('2027-03-01T23:00:00Z'))).toEqual(['2027-02-28']);
  expect(dueDays(last, 'UTC', at('2026-12-30T00:00:00Z'), at('2026-12-31T23:00:00Z'))).toEqual(['2026-12-31']);
  // A date trigger is due every day at its time; Auckland is already on the 10th when it is 17:00 UTC on the 9th.
  expect(dueDays({ kind: 'date', fieldId: 'due', days: -2, at: '06:00' }, 'Pacific/Auckland', at('2026-12-09T16:59:00Z'), at('2026-12-09T17:00:00Z'))).toEqual(['2026-12-10']);
  // A zone the runtime does not know is read as UTC; a window that runs backwards holds nothing.
  expect(wallClock('Nowhere/Zone', at('2026-12-10T14:05:00Z'))).toEqual({ day: '2026-12-10', minutes: 845 });
  expect(dueDays(six, LA, at('2026-12-10T14:01:00Z'), at('2026-12-10T14:00:00Z'))).toEqual([]);
  expect([weekdayOf('2026-12-10'), monthLength('2027-02-10'), monthLength('2028-02-10')]).toEqual([4, 28, 29]);
});

test('what a person typed is read in time that grows with its length, however it is made', () => {
  const { maxBody } = AUTOMATION_LIMITS;
  // A template at the length of a message: braces with no partner, a partner only at the end, and many placeholders.
  for (const text of ['{'.repeat(maxBody), `${'{ '.repeat(maxBody / 2 - 1)}}`, `{${' '.repeat(maxBody - 2)}}`, `{${' '.repeat(maxBody - 1)}`, '}{'.repeat(maxBody / 2)]) {
    const parsed = parseTemplate(text, orders.fields);
    expect(parsed.ok, text.slice(0, 20)).toBe(true);
  }
  const many = '{Notes} '.repeat(maxBody / 8);
  const parsed = parseTemplate(many, orders.fields);
  if (!parsed.ok) throw new Error('the template did not parse');
  expect(parsed.parts).toHaveLength(maxBody / 4);
  expect(fillTemplate(parsed.parts, { notes: 'x' })).toBe('x '.repeat(maxBody / 8));
  expect(subjectLine(' \t'.repeat(maxBody / 2))).toBe('');
  expect(subjectLine(`${'a \n'.repeat(maxBody / 3)}`)).toBe('a '.repeat(100).trimEnd());
  // An address at its limit, and longer text that only nearly is one.
  for (const text of [`a@${'b.'.repeat(125)}b `, `a@${'.'.repeat(251)}`, `${'a'.repeat(253)}@`, `a@b${'.'.repeat(250)} `]) {
    expect(isEmailAddress(text), text.slice(0, 20)).toBe(false);
  }
  expect(isEmailAddress(`a@${'b.'.repeat(125)}bc`)).toBe(true);
  for (const text of [`a@${'b.'.repeat(maxBody)}`, `${'a'.repeat(maxBody)}@b.c`]) expect(isEmailAddress(text)).toBe(false);
  // Numbers with many digits, and zeros that are not at the end.
  expect(roundPlaces(`1${'0'.repeat(maxBody)}.0000001`)).toBe(`1${'0'.repeat(maxBody)}`);
  expect(roundPlaces(`${'0'.repeat(maxBody)}.1`)).toBe('0.1');
  expect(roundPlaces(`1${'0'.repeat(maxBody)}x`)).toBe(`1${'0'.repeat(maxBody)}x`);
  expect(roundPlaces(`1.${'0'.repeat(maxBody)}1`)).toBe('1');
});
