import { expect, test } from 'vitest';
import {
  AUTOMATION_LIMITS, AUTOMATION_MESSAGES, RESULT_NAMES, RUN_MESSAGES, TRIGGER_KINDS, TRIGGER_NAMES, WEEKDAY_NAMES, automationNameTaken,
  automationsUseField, automationsUseTable, dueDays, fillTemplate, isEmailAddress, isTimeOfDay, mailFooter, noSuchField, parseTemplate,
  namedInTemplate, printTemplate, requiredMissing, requiredUnfillable, roundPlaces, runWords, subjectLine, wallClock,
} from '../src/automations.js';
import { monthLength, weekdayOf } from '../src/dates.js';
import { FIELD_GONE_NAME } from '../src/filter.js';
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
    toPerson: 'Choose a field that holds a person', noMe: 'An automation is not a person, so it has no "me". Choose a person, or is empty.',
    templateField: "A field of files can't be put in an email",
    comesTrueUnsaved: 'This can become true without the record being saved, so it would be missed. Use a schedule or a date for it.',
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
  expect(requiredUnfillable(['Owner', 'Plan'])).toBe("An automation can't fill in a person or files, and this table requires them: Owner, Plan");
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
  expect(runWords.recordGoneMidRun()).toBe('Stopped: the record this run was for no longer exists. The actions before this one were done.');
  expect(runWords.sent(['foreman@example.com', 'office@example.com'])).toBe('Sent to foreman@example.com, office@example.com.');
  expect(runWords.mailRefused('foreman@example.com')).toBe('The email to foreman@example.com could not be sent.');
  expect(runWords.noAddress('Foreman email')).toBe('Foreman email is empty on this record, so there was no address to send to.');
  expect(runWords.badAddress('Foreman email', 'ask Dave')).toBe('Foreman email holds "ask Dave", which is not an email address.');
  expect([runWords.noPerson('Assigned to'), runWords.personGone('Assigned to')]).toEqual(['Assigned to is empty on this record, so there was no one to send to.', 'Assigned to names someone who is no longer in this app.']);
  expect([0, 1, 3, 1000].map(runWords.matched)).toEqual(['No records matched.', '1 record matched. It has a run of its own.',
    '3 records matched. Each has a run of its own.', '1,000 records matched. Each has a run of its own.']);
});

test('an address, a time of day, and a number rounded as the database rounds it', () => {
  for (const good of ['foreman@example.com', 'a.b+c@farm.co.nz', `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`]) expect(isEmailAddress(good), good).toBe(true);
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

test('a template filled under a limit makes no more than the limit and reads no value past it, and never cuts a character in half', () => {
  const { maxBody } = AUTOMATION_LIMITS;
  const parsed = parseTemplate('{Notes}'.repeat(Math.floor(maxBody / 7)), orders.fields);
  if (!parsed.ok) throw new Error('the template did not parse');
  expect(parsed.parts).toHaveLength(1428);
  // Each value read is counted: filled whole, the template would read all 1,428 values and make 14 million characters.
  let reads = 0;
  const counted = (value: string) => new Proxy({ notes: value }, {
    get: (t, k) => { reads += 1; return Reflect.get(t, k); },
    getOwnPropertyDescriptor: (t, k) => { reads += 1; return Reflect.getOwnPropertyDescriptor(t, k); },
  });
  const filled = fillTemplate(parsed.parts, counted('x'.repeat(10_000)), 100_000);
  expect([filled.length, filled === 'x'.repeat(100_000), reads <= 2 * 11]).toEqual([100_000, true, true]);
  // Characters outside the basic plane count once each, and the last one is whole.
  reads = 0;
  const emoji = fillTemplate([{ t: 'a' }, ...parsed.parts], counted('\u{1F69C}'.repeat(5_000)), 100_000);
  expect([Array.from(emoji).length, emoji.length, /[\ud800-\udbff]$/.test(emoji), emoji.endsWith('\u{1F69C}'), reads <= 2 * 21]).toEqual([100_000, 199_999, false, true, true]);
  // Under the limit nothing is cut; with no limit, the whole.
  expect(fillTemplate(parsed.parts.slice(0, 3), { notes: 'ab' }, 6)).toBe('ababab');
  expect(fillTemplate(parsed.parts.slice(0, 3), { notes: 'ab' }, 5)).toBe('ababa');
  expect(fillTemplate(parsed.parts.slice(0, 3), { notes: 'ab' })).toBe('ababab');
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
  // Text longer than 40 characters is no number a field holds, and is returned as it is, unread.
  for (const text of [`1${'0'.repeat(maxBody)}.0000001`, `${'0'.repeat(maxBody)}.1`, `1${'0'.repeat(maxBody)}x`, `1.${'0'.repeat(maxBody)}1`]) {
    expect(roundPlaces(text)).toBe(text);
  }
  // At 40 characters it is still rounded, zeros not at the end included; at 41 it is not.
  expect(roundPlaces(`-1${'0'.repeat(28)}.000000001`)).toBe(`-1${'0'.repeat(28)}`);
  expect(roundPlaces(`${'0'.repeat(37)}.15`, 1)).toBe('0.2');
  expect(roundPlaces(`1${'0'.repeat(32)}.0000001`)).toBe(`1${'0'.repeat(32)}.0000001`);
});

test('an address is one plain address: no second recipient, no header syntax, nothing outside ASCII', () => {
  for (const good of ['dave@farm.example', 'd.ortiz+loads@mail.farm.example', 'A_B-c@x-y.co', "o'neil!#$%&*/=?^_`{|}~-@b.co",
    `${'a'.repeat(64)}@b.co`, `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(60)}`]) expect(isEmailAddress(good), good).toBe(true);
  const refused = [
    // What a mail header would read as more than one address, or as other syntax.
    'x,y@b.com', 'a@b.com,x', 'x;y@b.com', 'Dave<d@b.com>', '<d@b.com>', 'd@b.com>', '"d"@b.com', 'a(x)@b.com', 'a@b.com:25', 'a@b,c.com',
    'a\\b@c.com',
    // Control and invisible characters.
    'a\u0001b@c.com', 'a@b.com\u007f', 'a@b.com\u0085Bcc', 'a\u0000@b.com', 'a\u200b@b.com',
    // Dots and hyphens out of place, and parts too long.
    '.a@b.com', 'a.@b.com', 'a..b@c.com', 'a@b..com', 'a@b.com.', 'a@.b.com', 'a@-b.com', 'a@b-.com', 'a@b.-com', 'a@b.com-', 'a@com',
    `${'a'.repeat(65)}@b.co`, `a@${'b'.repeat(250)}.co`, `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(61)}`,
    // Already refused, still refused.
    'a\r@b.com', 'a@b.com\n', 'a\u2028@b.com', 'a\u00a0@b.com', '\ufeffa@b.com', 'a b@c.com', 'a@b@c.com', 'Dave Smith <d@b.com>',
    // Outside ASCII: a stated limit.
    'jos\u00e9@b.com', 'a@b\u00fccher.de',
  ];
  for (const bad of refused) expect(isEmailAddress(bad), JSON.stringify(bad)).toBe(false);
});

test('a placeholder reads back to the same field or to an error, never to another field', () => {
  // A field renamed so its name holds a brace is printed as a field that is gone, which no field can take.
  const renamed = orders.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'x}y' } : f.id === 'paid' ? { ...f, name: 'x' } : f));
  const printed = printTemplate([{ t: 'a ' }, { f: 'notes' }, { t: ' ' }, { f: 'paid' }], renamed);
  expect(printed).toBe(`a {${FIELD_GONE_NAME}} {x}`);
  expect(parseTemplate(printed, renamed)).toEqual({ ok: false, problem: noSuchField(FIELD_GONE_NAME) });
  expect(printTemplate([{ f: 'notes' }], orders.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'a{b' } : f)))).toBe(`{${FIELD_GONE_NAME}}`);
  // A field that is itself so named is never bound by that placeholder, in any case.
  const gone = orders.fields.map((f) => (f.id === 'notes' ? { ...f, name: FIELD_GONE_NAME } : f));
  expect(parseTemplate(`{${FIELD_GONE_NAME}}`, gone)).toEqual({ ok: false, problem: noSuchField(FIELD_GONE_NAME) });
  expect(parseTemplate(`{ ${FIELD_GONE_NAME.toUpperCase()} }`, gone)).toEqual({ ok: false, problem: noSuchField(FIELD_GONE_NAME.toUpperCase()) });
  expect(printTemplate([{ f: 'notes' }], gone)).toBe(`{${FIELD_GONE_NAME}}`);
  // A placeholder stays on one line, whichever line break ends it.
  for (const text of ['{Ti\rtle}', '{No\u2028tes}', '{No\u2029tes}', '{No\ntes}']) {
    expect(parseTemplate(text, orders.fields), JSON.stringify(text)).toEqual({ ok: true, parts: [{ t: text }] });
  }
});

test('a subject is one line of plain text', () => {
  expect(subjectLine('x\r\nBcc: e@x.com\u0085y\u0000w\u001fq')).toBe('x Bcc: e@x.com ywq');
  expect(subjectLine('a\u2028b\u2029c\u000bd\u000ce\u00a0f')).toBe('a b c d e f');
  expect(subjectLine('\ufeffO\u200bver\u200cd\u200due\u007f\u0080\u009f \u0001')).toBe('Overdue');
});

test('the edges of the clock, the calendar and rounding', () => {
  const six: Due = { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true };
  // The last day that can be written is due once, not once for each pass the loop could make.
  expect(dueDays(six, 'UTC', at('9999-12-30T12:00:00Z'), at('9999-12-31T23:00:00Z'))).toEqual(['9999-12-31']);
  // An instant that is no time at all reads as the first minute of the first day, and nothing falls due with it.
  const invalid = new Date(Number.NaN);
  expect(wallClock(LA, invalid)).toEqual({ day: '0001-01-01', minutes: 0 });
  expect(wallClock('Nowhere/Zone', invalid)).toEqual({ day: '0001-01-01', minutes: 0 });
  expect(dueDays(six, LA, invalid, at('2026-12-10T14:30:00Z'))).toEqual([]);
  expect(dueDays(six, LA, at('2026-12-08T15:00:00Z'), invalid)).toEqual([]);
  // Places are a whole number from 0 up; anything else leaves the text as it is.
  for (const places of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(roundPlaces('1.55', places), String(places)).toBe('1.55');
  expect([roundPlaces('1.55', 0), roundPlaces('1.55', 1), roundPlaces('1.55', 2)]).toEqual(['2', '1.6', '1.55']);
});

test('a name in braces that is no field\'s is repeated trimmed and cut short', () => {
  expect(parseTemplate(`{  ${'x'.repeat(9_000)}  }`, orders.fields)).toEqual({ ok: false, problem: noSuchField(`${'x'.repeat(40)}…`) });
  expect(parseTemplate('{ Cost }', orders.fields)).toEqual({ ok: false, problem: 'There is no field named "Cost" in this table' });
});

test('one rule says which field can be named in a template, and a reprint reads back to the same field or to a problem', () => {
  for (const name of ['Notes', ' Notes ', 'Cost (USD)', 'a\tb', 'Field no longer in this table']) expect(namedInTemplate(name), JSON.stringify(name)).toBe(true);
  for (const name of ['a{b', 'x}y', '{Title}', 'a\nb', 'a\rb', 'a\u2028b', 'a\u2029b', FIELD_GONE_NAME, ` ${FIELD_GONE_NAME.toUpperCase()} `]) {
    expect(namedInTemplate(name), JSON.stringify(name)).toBe(false);
  }
  // A line or paragraph separator in a field's name prints as a field that is gone, never as text.
  for (const sep of ['\u2028', '\u2029']) {
    const fields = orders.fields.map((f) => (f.id === 'notes' ? { ...f, name: `a${sep}b` } : f));
    expect(printTemplate([{ f: 'notes' }], fields)).toBe(`{${FIELD_GONE_NAME}}`);
    expect(parseTemplate(printTemplate([{ f: 'notes' }], fields), fields)).toEqual({ ok: false, problem: noSuchField(FIELD_GONE_NAME) });
  }
  // Names made of hard pieces, every field renamed at once: each reprint reads back to the same fields or to a problem.
  const pieces = ['a', 'B', ' ', '{', '}', '\n', '\r', '\u2028', '\u2029', '\t', 'notes', 'NOTES', FIELD_GONE_NAME, 'x}y', '{ }'];
  let seed = 7;
  const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % n; };
  const ids = orders.fields.map((f) => f.id);
  let readBack = 0;
  for (let round = 0; round < 400; round++) {
    const used = new Set<string>();
    const fields = orders.fields.map((f) => {
      let name = '';
      for (let k = 1 + next(3); k > 0; k--) name += pieces[next(pieces.length)];
      name = name.trim() || f.name;
      // Names are unique by their lower case, as the database keeps them.
      while (used.has(name.trim().toLowerCase())) name += 'z';
      used.add(name.trim().toLowerCase());
      return { ...f, name };
    });
    const parts = [{ t: 'Hi ' }, { f: ids[next(ids.length)]! }, { t: ' and ' }, { f: ids[next(ids.length)]! }, { t: '.' }];
    const again = parseTemplate(printTemplate(parts, fields), fields);
    if (again.ok) {
      expect(again.parts, JSON.stringify(fields.map((f) => f.name))).toEqual(parts);
      readBack += 1;
    } else expect(again.problem).toBe(noSuchField(FIELD_GONE_NAME));
  }
  expect(readBack).toBeGreaterThan(20);
  expect(readBack).toBeLessThan(400);
});

test('a template is told from its parts by what each part holds itself', () => {
  let shown: unknown[] = [];
  try {
    Object.defineProperty(Object.prototype, 't', { value: 'inherited', configurable: true, writable: true });
    shown = [printTemplate([{ f: 'notes' }], orders.fields), fillTemplate([{ f: 'notes' }], { notes: 'v' }), parseTemplate('{Notes} after', orders.fields)];
  } finally {
    delete (Object.prototype as Record<string, unknown>).t;
  }
  expect(shown).toEqual(['{Notes}', 'v', { ok: true, parts: [{ f: 'notes' }, { t: ' after' }] }]);
});

test('a subject reads as its text, and a domain label is 1 to 63 characters', () => {
  expect(subjectLine('a\u00adb\u2060c\u200ed\u200fe\u202af\u202bg\u202ch\u202di\u202ej\u2066k\u2067l\u2068m\u2069n')).toBe('abcdefghijklmn');
  expect(isEmailAddress(`a@${'b'.repeat(63)}.co`)).toBe(true);
  expect(isEmailAddress(`a@co.${'b'.repeat(63)}`)).toBe(true);
  expect(isEmailAddress(`a@${'b'.repeat(64)}.co`)).toBe(false);
  expect(isEmailAddress(`a@co.${'b'.repeat(64)}`)).toBe(false);
});
