import { DATE_LIMITS, addDays, monthLength, weekdayOf } from './dates.js';
import { FIELD_GONE_NAME } from './filter.js';
import { echoText } from './formula/limits.js';
import { EMPTY_GROUP } from './reports.js';
import type { AutomationTrigger, FieldDef, RunStatus, ScheduleRepeat, TriggerKind } from './types.js';

// Automations: the limits, the words both the server and the web app show, and the small rules both apply — a template
// in an email, an address mail can be sent to, a number rounded as the database rounds it, and the days a trigger falls
// due. Nothing here reads the clock: every function that needs a time is given it.

export const AUTOMATION_LIMITS = {
  maxAutomations: 50, maxActions: 5, maxRecipients: 10, maxSettings: 50, maxSubject: 200, maxBody: 10_000, maxDays: DATE_LIMITS.maxDays,
  maxDepth: 3, failuresToOff: 20, scheduleRecords: 1_000, mailsPerDay: 200,
  logDays: 90, logRuns: 10_000, logPage: 50,
  catchUpHours: 24, claimMinutes: 10, busyTries: 3, busyWaitSeconds: 30, mailTimeoutSeconds: 30,
} as const;

const count = (n: number): string => n.toLocaleString('en-US');
const L = AUTOMATION_LIMITS;

export const TRIGGER_KINDS: readonly TriggerKind[] = ['added', 'changed', 'reaches', 'date', 'schedule'];
export const TRIGGER_NAMES: Record<TriggerKind, string> = {
  added: 'A record is added', changed: 'A record is changed', reaches: 'A record comes to meet the conditions',
  date: 'A date in a record arrives', schedule: 'On a schedule',
};
export const WEEKDAY_NAMES: readonly string[] = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const RESULT_NAMES: Record<RunStatus, string> = {
  queued: 'Waiting to run', running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped',
};

export const AUTOMATION_MESSAGES = {
  trigger: 'Choose what sets the automation off',
  changedFields: 'Choose fields of this table that a person fills in, each once',
  dateField: 'Choose a field of this table that holds a date',
  days: `Enter a whole number of days, up to ${count(L.maxDays)}`,
  at: 'Choose a time of day',
  repeat: 'Choose every day, days of the week or a day of the month',
  weekdays: 'Choose at least one day of the week',
  monthDay: 'Choose a day of the month from 1 to 31',
  each: 'Choose each record or once with no record',
  reachesNeeds: 'Add at least one condition: the automation runs when a record comes to meet them',
  noRecordFilter: 'Conditions are judged on a record. Run it for each record, or remove them.',
  noRecord: "This runs with no record, so it can't use a record's fields",
  actionsNeeded: 'Add at least one action',
  actionsTooMany: `An automation can have up to ${count(L.maxActions)} actions`,
  actionKind: 'Choose what the action does',
  toNeeded: 'Add at least one address to send to',
  toTooMany: `Send to up to ${count(L.maxRecipients)} addresses`,
  address: 'Enter an email address',
  toField: 'Choose a field that holds text',
  subject: 'Give the email a subject',
  subjectLong: `Keep the subject under ${count(L.maxSubject)} characters`,
  body: 'Write what the email says',
  bodyLong: `Keep the message under ${count(L.maxBody)} characters`,
  addTable: 'Choose a table of this app',
  linkField: 'Choose a link field of this table',
  valuesNeeded: 'Set at least one field',
  valuesTooMany: `Set up to ${count(L.maxSettings)} fields`,
  valueField: 'Choose a field that can be given a value',
  valueOnce: 'A field can be set only once',
  source: 'Choose where the value comes from',
  sourceField: 'Choose a field of this table',
  sourceKind: "That field's value doesn't fit this field",
  today: 'Only a date field can be set to today',
  step: 'Only a number field can be increased or decreased, by a field that holds numbers',
  stepOnAdd: 'A new record has nothing to increase or decrease',
  fixed: 'Enter a value that fits this field',
  enabled: 'Choose on or off',
  needsFixing: 'This automation needs changing before it can run.',
  changed: 'Someone else saved this automation while you were changing it.',
  tooMany: `An app can have up to ${count(L.maxAutomations)} automations`,
  order: "Give every one of this app's automations, each once",
  tooSlow: 'Finding the records took too long. Narrow the conditions.',
  toPerson: 'Choose a field that holds a person',
  noMe: 'An automation is not a person, so it has no "me". Choose a person, or is empty.',
  templateField: "A field of files can't be put in an email",
} as const;

const NUMBER_WORDS = ['none', 'one', 'two', 'three', 'four', 'five'];

export const RUN_MESSAGES = {
  tooDeep: `Not run: automations had already set each other off ${NUMBER_WORDS[L.maxDepth] ?? L.maxDepth} deep, and a chain stops there.`,
  off: 'Not run: the automation was turned off before this could run.',
  recordGone: 'Not run: the record it was for no longer exists.',
  changedSince: 'Not run: the automation was changed before this could run.',
  matchedTooMany: `More than ${count(L.scheduleRecords)} records matched, so only the first ${count(L.scheduleRecords)} were run.`,
  alreadyDone: 'Already done on an earlier try.',
  mailLimit: `This account has sent its ${count(L.mailsPerDay)} automation emails for today, so this one was not sent. More can be sent tomorrow.`,
  unexpected: 'Something went wrong running this. Run it again.',
  notFailed: 'Only a failed run can be run again.',
  turnOnFirst: 'Turn the automation on to run this again.',
  filter: 'Choose an automation of this app and a result',
  turnedOff: `Turned off after ${count(L.failuresToOff)} failed runs in a row. The run log says what failed; fix it, then turn the automation on again.`,
} as const;

export const noSuchField = (name: string): string => `There is no field named "${name}" in this table`;
export const requiredMissing = (names: readonly string[]): string => `Give a value to each field the table requires: ${names.join(', ')}`;
export const automationNameTaken = (name: string): string => `An automation named "${name}" already exists`;
export const automationsUseField = (names: readonly string[]): string => `Automations depend on this field: ${names.join(', ')}`;
export const automationsUseTable = (names: readonly string[]): string => `Automations depend on this table: ${names.join(', ')}`;
/** The last line of every email an automation sends, after a blank line. */
export const mailFooter = (app: string, automation: string): string => `Sent by the automation "${automation}" in the ${app} app.`;

/** A field's name and the message about it, as an action's failure lists them. */
type Problem = readonly [field: string, message: string];
const problemsText = (problems: readonly Problem[]): string => problems.map(([field, message]) => `${field}: ${message}.`).join(' ');

/** What a run's actions did, as its outcomes say it. */
export const runWords = {
  changed: (table: string, label: string, what: readonly string[]): string => `Changed ${label} in ${table}: ${what.join('; ')}.`,
  set: (field: string, value: string | null): string => `${field} set to ${value ?? EMPTY_GROUP}`,
  stepped: (field: string, kind: 'increase' | 'decrease', amount: string): string =>
    `${field} ${kind === 'increase' ? 'increased' : 'decreased'} by ${amount}`,
  leftAsIs: (field: string, source: string): string => `${field} left as it is, since ${source} is empty`,
  added: (table: string, label: string): string => `Added ${label} to ${table}.`,
  notAdded: (table: string, problems: readonly Problem[]): string => `Not added to ${table}. ${problemsText(problems)}`,
  notChanged: (table: string, problems: readonly Problem[]): string => `Not changed in ${table}. ${problemsText(problems)}`,
  linkEmpty: (field: string): string => `${field} is empty on this record, so there was no record to change.`,
  targetGone: (): string => 'The record to change no longer exists.',
  sent: (addresses: readonly string[]): string => `Sent to ${addresses.join(', ')}.`,
  mailRefused: (address: string): string => `The email to ${address} could not be sent.`,
  noAddress: (field: string): string => `${field} is empty on this record, so there was no address to send to.`,
  badAddress: (field: string, value: string): string => `${field} holds "${value}", which is not an email address.`,
  noPerson: (field: string): string => `${field} is empty on this record, so there was no one to send to.`,
  personGone: (field: string): string => `${field} names someone who is no longer in this account.`,
  matched: (n: number): string => {
    if (n === 0) return 'No records matched.';
    if (n === 1) return '1 record matched. It has a run of its own.';
    return `${count(n)} records matched. Each has a run of its own.`;
  },
} as const;

// Patterns over text a person typed. Each is linear in the text's length: no two neighbouring quantifiers can match the
// same characters, so the engine never has more than one way to read a character.

/** `HH:MM`, fixed length. */
const TIME_OF_DAY = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/**
 * One plain address in ASCII: dot-separated runs of the characters a mailbox name may hold, `@`, then two or more
 * dot-separated labels of letters, digits and hyphens. No class holds a dot or an `@`, so each run stops at the one
 * character that may follow it. Addresses with accented letters or a non-ASCII domain are refused: a stated limit, since
 * not every mail server takes them.
 */
const ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
/** The longest text `roundPlaces` reads as a number. */
const MAX_NUMBER_TEXT = 40;
/** A decimal number: the digits stop at the point, which is not a digit. */
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;
/** A pair of braces on one line with no brace inside: the quantifier stops at the next brace or line break. */
const PLACEHOLDER = /\{([^{}\n\r\u2028\u2029]*)\}/g;
/** Control characters other than white space and U+0085, and characters of no width: a single class, no quantifier. */
const UNSEEN = /[\x00-\x08\x0e-\x1f\x7f-\x84\x86-\x9f\u200b-\u200d\ufeff]/g;
/** A run of white space or line breaks: one quantifier, and a match always ends where they do. */
const WHITE_SPACE = /[\s\u0085]+/g;

/** A time of day as it is written: `06:00`, `23:59`. */
export const isTimeOfDay = (v: unknown): v is string => typeof v === 'string' && TIME_OF_DAY.test(v);

/**
 * One plain address mail can be sent to, at most 254 characters: a mailbox name of 1 to 64 ASCII letters, digits and
 * ``.!#$%&'*+/=?^_`{|}~-``, not starting or ending with a dot and with no two dots together; one `@`; and a domain of two
 * or more labels of letters, digits and hyphens joined by single dots, no label starting or ending with a hyphen.
 */
export function isEmailAddress(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 254) return false;
  const at = v.indexOf('@');
  if (at < 1 || at > 64 || !ADDRESS.test(v)) return false;
  return v.slice(at + 1).split('.').every((label) => !label.startsWith('-') && !label.endsWith('-'));
}

/**
 * Decimal text rounded to `places` (a whole number from 0 up) decimal places, halves away from zero, as the database
 * rounds a number it stores; text that is not a decimal number is returned as it is, and so is text longer than 40
 * characters, which no number field holds (the store refuses it as too large).
 */
export function roundPlaces(text: string, places = 6): string {
  const m = Number.isInteger(places) && places >= 0 && text.length <= MAX_NUMBER_TEXT ? DECIMAL.exec(text) : null;
  if (!m) return text;
  const [, sign, whole, frac = ''] = m;
  const kept = frac.slice(0, places).padEnd(places, '0');
  const scaled = BigInt(whole! + kept) + (frac.length > places && frac[places]! >= '5' ? 1n : 0n);
  const digits = scaled.toString().padStart(places + 1, '0');
  let cut = digits;
  if (places > 0) {
    let end = digits.length;
    while (end > digits.length - places && digits[end - 1] === '0') end -= 1;
    cut = end === digits.length - places ? digits.slice(0, end) : `${digits.slice(0, -places)}.${digits.slice(-places, end)}`;
  }
  return sign && cut !== '0' ? `-${cut}` : cut;
}

export type TemplatePart = { t: string } | { f: string };

const GONE_LOWER = FIELD_GONE_NAME.toLowerCase();
/** A field's name can be written in braces when it holds no brace. */
const fitsBraces = (name: string): boolean => !name.includes('{') && !name.includes('}');

/**
 * The field a name in braces means: matched exactly once trimmed, then ignoring case. The name a field that is gone is
 * printed with never means a field, even one so named, so a printed template reads back to the same fields or fails.
 */
function fieldNamed(name: string, fields: readonly FieldDef[]): FieldDef | undefined {
  const wanted = name.trim();
  const lower = wanted.toLowerCase();
  if (lower === GONE_LOWER) return undefined;
  return fields.find((f) => f.name.trim() === wanted) ?? fields.find((f) => f.name.trim().toLowerCase() === lower);
}

function pushText(parts: TemplatePart[], text: string): void {
  if (text === '') return;
  const last = parts[parts.length - 1];
  if (last && 't' in last) last.t += text;
  else parts.push({ t: text });
}

/** Text as typed, with each `{Field name}` (ignoring case and the spaces around the name) made the field's id. A name that is no field's is the problem. */
export function parseTemplate(text: string, fields: readonly FieldDef[]): { ok: true; parts: TemplatePart[] } | { ok: false; problem: string } {
  const parts: TemplatePart[] = [];
  let from = 0;
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = m[1]!;
    if (name.trim() === '') continue;
    const field = fieldNamed(name, fields);
    if (!field) return { ok: false, problem: noSuchField(echoText(name.trim())) };
    pushText(parts, text.slice(from, m.index));
    parts.push({ f: field.id });
    from = m.index + m[0].length;
  }
  pushText(parts, text.slice(from));
  return { ok: true, parts };
}

/**
 * The parts as text again, each field by its name as it is now. A field no longer in the table, or one whose name now
 * holds a brace, reads `{A field no longer in this table}`, which never parses as a field.
 */
export function printTemplate(parts: readonly TemplatePart[], fields: readonly FieldDef[]): string {
  const nameOf = (id: string): string => {
    const name = fields.find((f) => f.id === id)?.name;
    return name !== undefined && fitsBraces(name) ? name : FIELD_GONE_NAME;
  };
  return parts.map((p) => ('t' in p ? p.t : `{${nameOf(p.f)}}`)).join('');
}

/** The parts with each field replaced by its text in `values` (by field id; nothing for a field it does not hold). What is put in is never read again. */
export function fillTemplate(parts: readonly TemplatePart[], values: Readonly<Record<string, string>>): string {
  return parts.map((p) => ('t' in p ? p.t : (Object.hasOwn(values, p.f) ? values[p.f]! : ''))).join('');
}

/**
 * A subject as one line of plain text: control characters and characters of no width removed; every run of white
 * space, line breaks included, one space; none at either end; at most 200 characters.
 */
export function subjectLine(text: string): string {
  const line = text.replace(UNSEEN, '').replace(WHITE_SPACE, ' ').trim();
  const chars = Array.from(line);
  return chars.length <= L.maxSubject ? line : chars.slice(0, L.maxSubject).join('').trimEnd();
}

const NO_TIME = { day: '0001-01-01', minutes: 0 } as const;

/**
 * The wall clock of an instant in a time zone: its day, and the minutes since that day's midnight. UTC for a zone the
 * runtime does not know; the first minute of the first day for a date that is no instant (`dueDays` finds nothing due
 * with one).
 */
export function wallClock(timeZone: string, at: Date): { day: string; minutes: number } {
  if (Number.isNaN(at.getTime())) return { ...NO_TIME };
  try {
    if (typeof timeZone !== 'string') throw new TypeError('time zone');
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return { day: `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
  } catch {
    return { day: at.toISOString().slice(0, 10), minutes: at.getUTCHours() * 60 + at.getUTCMinutes() };
  }
}

const minutesOf = (at: string): number => Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5));

function repeats(repeat: ScheduleRepeat, day: string): boolean {
  if (repeat.every === 'day') return true;
  if (repeat.every === 'week') return repeat.days.includes(weekdayOf(day));
  return Number(day.slice(8, 10)) === Math.min(repeat.day, monthLength(day));
}

/**
 * The days on which a date or schedule trigger falls due after `from` and up to `to`: each day whose time of day, on the
 * time zone's wall clock, is later than `from`'s and not later than `to`'s, and on which a schedule repeats. A date
 * trigger is due on every such day: the records it runs for are found by their date when it runs. A time inside the hour
 * the clocks repeat, when one window spans the change, falls due at its second coming; the cap of 400 days is a guard
 * only, since a tick never asks for more than `catchUpHours`.
 */
export function dueDays(trigger: Extract<AutomationTrigger, { kind: 'date' | 'schedule' }>, timeZone: string, from: Date, to: Date): string[] {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return [];
  const start = wallClock(timeZone, from);
  const end = wallClock(timeZone, to);
  const at = minutesOf(trigger.at);
  const after = (clock: { day: string; minutes: number }, day: string) => day > clock.day || (day === clock.day && at > clock.minutes);
  const due: string[] = [];
  // The window is never more than a few days; the count only bounds a clock set far wrong.
  for (let day = start.day, n = 0; day <= end.day && n < 400; n += 1) {
    if (after(start, day) && !after(end, day) && (trigger.kind === 'date' || repeats(trigger.repeat, day))) due.push(day);
    const next = addDays(day, 1);
    if (next === day) break;   // the last day that can be written
    day = next;
  }
  return due;
}
