import { DATE_LIMITS, addDays, isDay, monthLength, weekdayOf } from './dates.js';
import { LONE_SURROGATE } from './files.js';
import { FIELD_GONE_NAME, FILTER_MESSAGES, cleanFilter, fieldValueKind, filterProblems, isRecordId } from './filter.js';
import type { CheckMode } from './filter.js';
import type { FormulaScope } from './formula/check.js';
import { formulaRefs, readFormulaConfig } from './formula/check.js';
import { isPlainFieldType } from './formula/fields.js';
import { NUMBER_TEXT, echoText } from './formula/limits.js';
import { EMPTY_GROUP } from './reports.js';
import type {
  AutomationAction, AutomationBody, AutomationTrigger, FieldDef, FieldSetting, Filter, FormulaNode, LinkRef, MailTo, RunStatus, ScheduleRepeat, TableDef,
  TriggerKind, ValueSource,
} from './types.js';

// Automations: the limits, the words both the server and the web app show, and the rules both apply — what an
// automation may be (`checkAutomation`) and what it uses, a template in an email, an address mail can be sent to, a number
// rounded as the database rounds it, and the days a trigger falls due. Nothing here reads the clock: every function that
// needs a time is given it.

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
  comesTrueUnsaved: 'This can become true without the record being saved, so it would be missed. Use a schedule or a date for it.',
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
/** The fields a table requires that no action can give a value (a person, files), so no record can be added to it by an automation. */
export const requiredUnfillable = (names: readonly string[]): string =>
  `An automation can't fill in a person or files, and this table requires them: ${names.join(', ')}`;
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
  /** A run's record deleted after some of its actions were done, before the next could read it. */
  recordGoneMidRun: (): string => 'Stopped: the record this run was for no longer exists. The actions before this one were done.',
  sent: (addresses: readonly string[]): string => `Sent to ${addresses.join(', ')}.`,
  mailRefused: (address: string): string => `The email to ${address} could not be sent.`,
  noAddress: (field: string): string => `${field} is empty on this record, so there was no address to send to.`,
  badAddress: (field: string, value: string): string => `${field} holds "${value}", which is not an email address.`,
  noPerson: (field: string): string => `${field} is empty on this record, so there was no one to send to.`,
  personGone: (field: string): string => `${field} names someone who is no longer in this app.`,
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
/**
 * Control characters other than white space and U+0085, characters of no width, and the marks that change which way
 * text reads or where it breaks (U+00AD, U+200E, U+200F, U+202A-U+202E, U+2060, U+2066-U+2069): a single class, no
 * quantifier.
 */
const UNSEEN = /[\x00-\x08\x0e-\x1f\x7f-\x84\x86-\x9f\xad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
/** A run of white space or line breaks: one quantifier, and a match always ends where they do. */
const WHITE_SPACE = /[\s\u0085]+/g;

/** A time of day as it is written: `06:00`, `23:59`. */
export const isTimeOfDay = (v: unknown): v is string => typeof v === 'string' && TIME_OF_DAY.test(v);

/**
 * One plain address mail can be sent to, at most 254 characters: a mailbox name of 1 to 64 ASCII letters, digits and
 * ``.!#$%&'*+/=?^_`{|}~-``, not starting or ending with a dot and with no two dots together; one `@`; and a domain of two
 * or more labels of 1 to 63 letters, digits and hyphens joined by single dots, no label starting or ending with a hyphen.
 */
export function isEmailAddress(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 254) return false;
  const at = v.indexOf('@');
  if (at < 1 || at > 64 || !ADDRESS.test(v)) return false;
  return v.slice(at + 1).split('.').every((label) => label.length <= 63 && !label.startsWith('-') && !label.endsWith('-'));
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
/** What a placeholder's name cannot hold: the characters `PLACEHOLDER`'s class leaves out. */
const NOT_IN_PLACEHOLDER = ['{', '}', '\n', '\r', '\u2028', '\u2029'];
/**
 * Whether a field of this name can be named in a template and read back as that field: its name holds no brace and no
 * line or paragraph break, and is not the name a field that is gone is printed with. Every place that prints a field
 * into a template, or offers one for it, asks this.
 */
export function namedInTemplate(name: string): boolean {
  return !NOT_IN_PLACEHOLDER.some((c) => name.includes(c)) && name.trim().toLowerCase() !== GONE_LOWER;
}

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

/** A text part, told by what the part holds itself, never by what it inherits. */
const isText = (p: TemplatePart): p is { t: string } => Object.hasOwn(p, 't');

function pushText(parts: TemplatePart[], text: string): void {
  if (text === '') return;
  const last = parts[parts.length - 1];
  if (last && isText(last)) last.t += text;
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
 * The parts as text again, each field by its name as it is now. A field no longer in the table, or one whose name cannot
 * be named in a template (`namedInTemplate`), reads `{A field no longer in this table}`, which never parses as a field.
 */
export function printTemplate(parts: readonly TemplatePart[], fields: readonly FieldDef[]): string {
  const nameOf = (id: string): string => {
    const name = fields.find((f) => f.id === id)?.name;
    return name !== undefined && namedInTemplate(name) ? name : FIELD_GONE_NAME;
  };
  return parts.map((p) => (isText(p) ? p.t : `{${nameOf(p.f)}}`)).join('');
}

/** The first `max` characters of `text` and how many they are; a character outside the basic plane counts once and is never cut in half. */
function headOf(text: string, max: number): { head: string; count: number } {
  let i = 0;
  let count = 0;
  while (i < text.length && count < max) {
    const c = text.charCodeAt(i);
    const pair = c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
    i += pair ? 2 : 1;
    count += 1;
  }
  return { head: i === text.length ? text : text.slice(0, i), count };
}

/**
 * The parts with each field replaced by its text in `values` (by field id; nothing for a field it does not hold). What
 * is put in is never read again. Given `max`, the text is cut at `max` characters as it is made (a character outside the
 * basic plane counts once and is never cut in half), and no part past the cut is read: the work grows with `max` and the
 * number of parts, however long the values are.
 */
export function fillTemplate(parts: readonly TemplatePart[], values: Readonly<Record<string, string>>, max = Infinity): string {
  const made: string[] = [];
  let left = max;
  for (const p of parts) {
    if (left <= 0) break;
    const text = isText(p) ? p.t : (Object.hasOwn(values, p.f) ? values[p.f]! : '');
    if (left === Infinity) {
      made.push(text);
      continue;
    }
    const { head, count } = headOf(text, left);
    made.push(head);
    left -= count;
  }
  return made.join('');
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

// ---------------------------------------------------------------------------------------------------------------
// The one check of an automation

/** An action as stored: an email's subject and body as parts, a fixed link as `{ id, label: null }`; everything else as written. */
export type StoredAction =
  | { id: string; kind: 'email'; to: MailTo[]; subject: TemplatePart[]; body: TemplatePart[] }
  | Exclude<AutomationAction, { kind: 'email' }>;
export interface StoredAutomation { trigger: AutomationTrigger; filter: Filter; actions: StoredAction[] }

type Scope = Pick<FormulaScope, 'fields' | 'tables'>;
type Problems = Record<string, string>;
type Obj = Record<string, unknown>;

const M = AUTOMATION_MESSAGES;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The value of a data property the object holds itself: never one inherited, and never a getter, which is not called. */
function dataOf(o: object, key: string | number): unknown {
  const d = Object.getOwnPropertyDescriptor(o, key);
  return d !== undefined && Object.hasOwn(d, 'value') ? d.value : undefined;
}
/** A key the value holds itself: `__proto__` or `constructor` read as nothing, and nothing is read from what is not an object. */
const own = (v: unknown, key: string): unknown => (isObject(v) ? dataOf(v, key) : undefined);
/** An item of a list, read only where the list holds one: a hole reads as nothing. */
const item = (list: readonly unknown[], i: number): unknown => dataOf(list, i);
const fieldOf = (fields: readonly FieldDef[], id: unknown): FieldDef | undefined =>
  (typeof id === 'string' ? fields.find((f) => f.id === id) : undefined);

/** Half of a surrogate pair, without the `g` flag so `test` keeps no position between calls. A single class each side: linear. */
const HALF_PAIR = new RegExp(LONE_SURROGATE.source);
/** Text the database can hold: no NUL and no half of a surrogate pair. */
const canStore = (text: string): boolean => !text.includes('\0') && !HALF_PAIR.test(text);
/**
 * True when the text has more than `limit` characters, a surrogate pair counting once (as `subjectLine` cuts). The length
 * alone decides when the text is short, or more than twice the limit; otherwise each character is counted once, stopping
 * past the limit.
 */
function longerThan(text: string, limit: number): boolean {
  if (text.length <= limit) return false;
  if (text.length > limit * 2) return true;
  let n = 0;
  for (const _ of text) if (++n > limit) return true;
  return false;
}

/** An action's id as kept: 1 to 64 letters, digits or hyphens. The quantifier is bounded, so a long text fails at its 65th character. */
const ACTION_ID = /^[A-Za-z0-9-]{1,64}$/;
/**
 * The longest typed text value, in UTF-16 code units: the record store's own limit, counted as it counts
 * (`server/src/records/validate.ts`, `MAX_TEXT`, `value.length`), so the check never takes text the store refuses.
 */
export const FIXED_TEXT_UNITS = 10_000;
const NO_CONDITIONS: Filter = { match: 'all', conditions: [] };
const isWhole = (v: unknown, low: number, high: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= low && v <= high;

/** The fields of a table an action can give a value: its plain fields and its links, in position order. A person field is not one. */
export function settableFields(table: TableDef): FieldDef[] {
  return table.fields.filter((f) => isPlainFieldType(f.type) || f.type === 'link').sort((a, b) => a.position - b.position);
}

/** The fields a change of which can set off a `changed` trigger: those a person fills in, and the person fields, in position order. */
export function watchableFields(table: TableDef): FieldDef[] {
  return [...settableFields(table), ...table.fields.filter((f) => f.type === 'user')].sort((a, b) => a.position - b.position);
}

/**
 * Whether the value of `source`, a field of the automation's table (`scope`), fits `target`, a field an action sets: text
 * takes text, a choice, a number, a date, a link (the linked record's name) and a person (their name); a number a number;
 * a date a date; a checkbox a checkbox; a choice a choice or text; a link a link to the same table.
 */
export function sourceFits(source: FieldDef, target: FieldDef, scope: Scope): boolean {
  const kind = fieldValueKind(source, scope);
  switch (target.type) {
    case 'text': return kind === 'text' || kind === 'choice' || kind === 'number' || kind === 'date' || kind === 'link' || kind === 'user';
    case 'number': case 'date': case 'checkbox': return kind === target.type;
    case 'choice': return kind === 'choice' || kind === 'text';
    case 'link':
      return source.type === 'link' && source.config?.kind === 'link' && target.config?.kind === 'link'
        && source.config.targetTableId === target.config.targetTableId;
    default: return false;
  }
}

/** What one check reads against: the automation's table, the app's tables, the mode, and whether it runs with no record. */
interface Context { table: TableDef; tables: ReadonlyMap<string, TableDef>; scope: Scope; mode: CheckMode; noRecord: boolean }

function readTrigger(raw: unknown, ctx: Context, problems: Problems): AutomationTrigger | null {
  const kind = own(raw, 'kind');
  if (typeof kind !== 'string' || !(TRIGGER_KINDS as readonly string[]).includes(kind)) {
    problems.trigger = M.trigger;
    return null;
  }
  if (kind === 'added' || kind === 'reaches') return { kind };
  if (kind === 'changed') {
    const ids = own(raw, 'fieldIds');
    if (ids === undefined) return { kind, fieldIds: [] };
    const watched = watchableFields(ctx.table);
    const fieldIds: string[] = [];
    // At most as many as an action can set: every watched field could be one an action sets, and no table needs more.
    if (Array.isArray(ids) && ids.length <= L.maxSettings) {
      for (let i = 0; i < ids.length; i++) {
        const field = fieldOf(watched, item(ids, i));
        if (!field || fieldIds.includes(field.id)) break;
        fieldIds.push(field.id);
      }
    }
    if (!Array.isArray(ids) || fieldIds.length !== ids.length) {
      problems['trigger.fieldIds'] = M.changedFields;
      return null;
    }
    return { kind, fieldIds };
  }
  const at = own(raw, 'at');
  if (kind === 'date') {
    const field = fieldOf(ctx.table.fields, own(raw, 'fieldId'));
    const days = own(raw, 'days');
    const sound = [
      ['trigger.fieldId', field !== undefined && fieldValueKind(field, ctx.scope) === 'date', M.dateField],
      ['trigger.days', isWhole(days, -L.maxDays, L.maxDays), M.days],
      ['trigger.at', isTimeOfDay(at), M.at],
    ] as const;
    for (const [place, fits, message] of sound) if (!fits) problems[place] = message;
    // `days || 0`: minus zero is stored as zero.
    return sound.every(([, fits]) => fits) ? { kind, fieldId: field!.id, days: (days as number) || 0, at: at as string } : null;
  }
  const repeat = readRepeat(own(raw, 'repeat'), problems);
  if (!isTimeOfDay(at)) problems['trigger.at'] = M.at;
  const given = own(raw, 'each');
  const each = given === undefined ? true : given;
  if (typeof each !== 'boolean') problems['trigger.each'] = M.each;
  return repeat && isTimeOfDay(at) && typeof each === 'boolean' ? { kind: 'schedule', repeat, at, each } : null;
}

function readRepeat(raw: unknown, problems: Problems): ScheduleRepeat | null {
  const every = own(raw, 'every');
  if (every === 'day') return { every };
  if (every === 'week') {
    const days = own(raw, 'days');
    const chosen: number[] = [];
    if (Array.isArray(days) && days.length >= 1 && days.length <= 7) {
      for (let i = 0; i < days.length; i++) {
        const day = item(days, i);
        if (!isWhole(day, 0, 6) || chosen.includes(day)) break;
        chosen.push(day);
      }
    }
    if (Array.isArray(days) && days.length >= 1 && chosen.length === days.length) return { every, days: chosen.sort((a, b) => a - b) };
    problems['trigger.repeat'] = M.weekdays;
    return null;
  }
  if (every === 'month') {
    const day = own(raw, 'day');
    if (isWhole(day, 1, 31)) return { every, day };
    problems['trigger.repeat'] = M.monthDay;
    return null;
  }
  problems['trigger.repeat'] = M.repeat;
  return null;
}

/** Whether a formula's tree calls `today()`. */
function readsToday(ast: FormulaNode): boolean {
  const stack: FormulaNode[] = [ast];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.k === 'fn') {
      if (n.fn === 'today') return true;
      stack.push(...n.args);
    } else if (n.k === 'op') stack.push(n.a, n.b);
    else if (n.k === 'neg' || n.k === 'not') stack.push(n.x);
  }
  return false;
}

/**
 * Whether a field's value can change without its record being saved: a lookup or a rollup (another record changes it),
 * or a formula that reads one, or reads today, directly or through other formulas of the table. Each field is looked at
 * once, so a loop ends.
 */
function changesUnsaved(field: FieldDef, fields: readonly FieldDef[]): boolean {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const stack = [field.id];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const f = byId.get(id);
    if (f?.type === 'lookup' || f?.type === 'rollup') return true;
    const stored = f?.type === 'formula' ? readFormulaConfig(f.config) : null;
    if (!stored) continue;
    if (readsToday(stored.ast)) return true;
    stack.push(...formulaRefs(stored.ast));
  }
  return false;
}

/**
 * Whether a condition can come to hold without its record being saved: one on a field whose value can
 * (`changesUnsaved`), or one that compares with today (a period). `reaches` sees a record only as a save changes it, so
 * it would never see such a condition come to hold.
 */
function comesTrueUnsaved(condition: unknown, fields: readonly FieldDef[]): boolean {
  const field = fieldOf(fields, own(condition, 'fieldId'));
  const value = own(condition, 'value');
  return (field !== undefined && changesUnsaved(field, fields)) || own(value, 'period') !== undefined;
}

/**
 * The conditions: none when absent; otherwise `filterProblems`, then `is me` and `is not me`, which an automation cannot
 * judge (it is no person). A run with no record takes no condition; `reaches` needs one, and takes none that can come
 * true without a save (`comesTrueUnsaved`).
 */
function readFilter(raw: unknown, reaches: boolean, ctx: Context, problems: Problems): Filter | null {
  if (raw === undefined) {
    if (reaches) problems.filter = M.reachesNeeds;
    return reaches ? null : { ...NO_CONDITIONS, conditions: [] };
  }
  const found = filterProblems(raw, ctx.scope, ctx.mode);
  if (Object.hasOwn(found, 'filter')) {
    problems.filter = found.filter!;
    return null;
  }
  const conditions = own(raw, 'conditions') as unknown[];
  if (ctx.noRecord && conditions.length > 0) {
    problems.filter = M.noRecordFilter;
    return null;
  }
  let sound = true;
  for (let n = 0; n < conditions.length; n++) {
    const place = `filter.${n}`;
    const op = own(item(conditions, n), 'op');
    const problem = !Object.hasOwn(conditions, n) ? FILTER_MESSAGES.field
      : Object.hasOwn(found, place) ? found[place]! : op === 'isMe' || op === 'isNotMe' ? M.noMe
        : reaches && comesTrueUnsaved(item(conditions, n), ctx.table.fields) ? M.comesTrueUnsaved : null;
    if (problem) {
      problems[place] = problem;
      sound = false;
    }
  }
  if (sound && conditions.length === 0 && reaches) {
    problems.filter = M.reachesNeeds;
    return null;
  }
  return sound ? cleanFilter(raw as Filter, ctx.scope) : null;
}

/** Whether a field's value can be put in an email as text: any kind but files, and not a field with no kind (a lookup of files, or one whose link is gone). */
function readsAsText(field: FieldDef | undefined, scope: Scope): boolean {
  const kind = field ? fieldValueKind(field, scope) : null;
  return kind !== null && kind !== 'attachment';
}

/**
 * Whether a field can be named in a subject or message: its name can be written in braces and read back
 * (`namedInTemplate`), and its value reads as text. `Insert a field` offers exactly these; `scope` is the automation's table.
 */
export function mayNameInTemplate(field: FieldDef, scope: Scope): boolean {
  return namedInTemplate(field.name) && readsAsText(field, scope);
}

/** The field ids of a template's field parts, in order. */
const fieldIdsOf = (parts: readonly TemplatePart[]): string[] => parts.flatMap((p) => (isText(p) ? [] : [p.f]));

/**
 * A subject or message, typed as text or stored as parts. Stored parts are printed with the fields' names now and the
 * printed text is judged as typed text is, so a stored template passes exactly when it reads back to the same fields: a
 * part that is neither text nor a field's id, or a field that is gone or cannot be named in a template
 * (`namedInTemplate`, through `printTemplate`), is no field's name.
 * Text over its limit is refused for its length and not read further.
 */
function readTemplate(raw: unknown, place: string, which: 'subject' | 'body', ctx: Context, problems: Problems): TemplatePart[] | null {
  const [empty, long, limit] = which === 'subject' ? [M.subject, M.subjectLong, L.maxSubject] : [M.body, M.bodyLong, L.maxBody];
  const refuse = (message: string): null => {
    problems[place] = message;
    return null;
  };
  let text = '';
  let stored: TemplatePart[] | null = null;
  if (typeof raw === 'string') text = raw;
  else if (Array.isArray(raw)) {
    if (raw.length > limit) return refuse(long);
    stored = [];
    let units = 0;
    for (let i = 0; i < raw.length; i++) {
      const part = item(raw, i);
      const t = own(part, 't');
      const f = own(part, 'f');
      // Read in its one form: neighbouring text joined, empty text dropped, as `parseTemplate` gives it.
      if (typeof t === 'string' && f === undefined) {
        pushText(stored, t);
        units += t.length;
      } else if (typeof f === 'string' && t === undefined) stored.push({ f });
      else return refuse(noSuchField(FIELD_GONE_NAME));
      if (units > limit * 2) return refuse(long);
    }
    text = printTemplate(stored, ctx.table.fields);
  }
  // A subject is empty when nothing of it is left to send (`subjectLine`); a message when it is only white space.
  if ((which === 'subject' ? subjectLine(text) : text.trim()) === '') return refuse(empty);
  if (longerThan(text, limit)) return refuse(long);
  if (!canStore(text)) return refuse(FILTER_MESSAGES.textChar);
  const parsed = parseTemplate(text, ctx.table.fields);
  if (!parsed.ok) return refuse(parsed.problem);
  const ids = fieldIdsOf(parsed.parts);
  if (stored && fieldIdsOf(stored).join('\n') !== ids.join('\n')) return refuse(noSuchField(FIELD_GONE_NAME));
  if (ctx.noRecord && ids.length > 0) return refuse(M.noRecord);
  if (ids.some((id) => !readsAsText(fieldOf(ctx.table.fields, id), ctx.scope))) return refuse(M.templateField);
  return stored ?? parsed.parts;
}

function readRecipient(raw: unknown, ctx: Context): MailTo | string {
  const kind = own(raw, 'kind');
  if (kind === 'field' || kind === 'person') {
    if (ctx.noRecord) return M.noRecord;
    const field = fieldOf(ctx.table.fields, own(raw, 'fieldId'));
    if (kind === 'field') return field && fieldValueKind(field, ctx.scope) === 'text' ? { kind, fieldId: field.id } : M.toField;
    return field?.type === 'user' ? { kind, fieldId: field.id } : M.toPerson;
  }
  const given = own(raw, 'address');
  if (kind !== 'address' || typeof given !== 'string') return M.address;
  const address = given.trim();
  if (!canStore(address)) return FILTER_MESSAGES.textChar;
  return isEmailAddress(address) ? { kind, address } : M.address;
}

function readRecipients(raw: unknown, place: string, ctx: Context, problems: Problems): MailTo[] | null {
  if (!Array.isArray(raw) || raw.length === 0) problems[place] = M.toNeeded;
  else if (raw.length > L.maxRecipients) problems[place] = M.toTooMany;
  if (!Array.isArray(raw) || Object.hasOwn(problems, place)) return null;
  const to: MailTo[] = [];
  for (let m = 0; m < raw.length; m++) {
    const read = readRecipient(item(raw, m), ctx);
    if (typeof read === 'string') problems[`${place}.${m}`] = read;
    else to.push(read);
  }
  return to.length === raw.length ? to : null;
}

/** A typed value, by the type of the field it is given to; its problem when it does not fit. */
function readFixed(value: unknown, target: FieldDef, mode: CheckMode): { value: string | boolean | LinkRef | null } | string {
  if (value === null) return { value };
  switch (target.type) {
    case 'text':
      if (typeof value !== 'string' || value.length > FIXED_TEXT_UNITS) return M.fixed;
      return canStore(value) ? { value } : FILTER_MESSAGES.textChar;
    case 'number': return typeof value === 'string' && NUMBER_TEXT.test(value) ? { value } : M.fixed;
    case 'date': return isDay(value) ? { value } : M.fixed;
    case 'checkbox': return typeof value === 'boolean' ? { value } : M.fixed;
    case 'choice':
      // A choice since removed is the store's to refuse as the automation runs, in its own words.
      if (typeof value !== 'string' || value === '') return M.fixed;
      if (!canStore(value)) return FILTER_MESSAGES.textChar;
      return mode === 'run' || (target.options ?? []).includes(value) ? { value } : M.fixed;
    case 'link': {
      const id = own(value, 'id');
      return isRecordId(id) ? { value: { id, label: null } } : M.fixed;
    }
    default: return M.fixed;
  }
}

/** Where a value comes from, judged against the field it is given to; its problem when it does not fit. */
function readSource(raw: unknown, target: FieldDef, adding: boolean, ctx: Context): ValueSource | string {
  const from = own(raw, 'from');
  if (from === 'fixed') {
    const read = readFixed(own(raw, 'value'), target, ctx.mode);
    return typeof read === 'string' ? read : { from, value: read.value };
  }
  if (from === 'today') return target.type === 'date' ? { from } : M.today;
  if (from === 'field') {
    if (ctx.noRecord) return M.noRecord;
    const source = fieldOf(ctx.table.fields, own(raw, 'fieldId'));
    if (!source || !fieldValueKind(source, ctx.scope)) return M.sourceField;
    return sourceFits(source, target, ctx.scope) ? { from, fieldId: source.id } : M.sourceKind;
  }
  if (from === 'increase' || from === 'decrease') {
    if (adding) return M.stepOnAdd;
    if (ctx.noRecord) return M.noRecord;
    const source = fieldOf(ctx.table.fields, own(raw, 'fieldId'));
    return target.type === 'number' && source && fieldValueKind(source, ctx.scope) === 'number' ? { from, fieldId: source.id } : M.step;
  }
  return M.source;
}

/**
 * The fields an action sets on its target table. The list's own problem (none, too many, a field twice, a required field
 * left out of a new record) comes before its lines' problems; a list too long or too short has only that problem.
 */
function readValues(raw: unknown, place: string, target: TableDef, adding: boolean, ctx: Context, problems: Problems): FieldSetting[] | null {
  if (!Array.isArray(raw) || raw.length === 0) problems[place] = M.valuesNeeded;
  else if (raw.length > L.maxSettings) problems[place] = M.valuesTooMany;
  if (!Array.isArray(raw) || Object.hasOwn(problems, place)) return null;
  const settable = settableFields(target);
  const lines: Problems = {};
  const values: FieldSetting[] = [];
  const named = new Set<string>();
  /** The fields given a value: a typed empty value, or blank text, is none. */
  const given = new Set<string>();
  let twice = false;
  for (let m = 0; m < raw.length; m++) {
    const setting = item(raw, m);
    const field = fieldOf(settable, own(setting, 'fieldId'));
    if (!field) {
      lines[`${place}.${m}`] = M.valueField;
      continue;
    }
    if (named.has(field.id)) twice = true;
    named.add(field.id);
    const source = readSource(own(setting, 'source'), field, adding, ctx);
    if (typeof source === 'string') lines[`${place}.${m}`] = source;
    else values.push({ fieldId: field.id, source });
    const empty = typeof source !== 'string' && source.from === 'fixed' && (source.value === null || (typeof source.value === 'string' && source.value.trim() === ''));
    if (!empty) given.add(field.id);
  }
  // A new record must have each field its table requires (a checkbox is always yes or no). One no action can set makes
  // every run fail, so it is said first.
  const required = adding ? [...target.fields].sort((a, b) => a.position - b.position).filter((f) => f.required && f.type !== 'checkbox') : [];
  const unfillable = required.filter((f) => !settable.includes(f));
  const missing = required.filter((f) => settable.includes(f) && !given.has(f.id));
  if (twice) problems[place] = M.valueOnce;
  else if (unfillable.length > 0) problems[place] = requiredUnfillable(unfillable.map((f) => f.name));
  else if (missing.length > 0) problems[place] = requiredMissing(missing.map((f) => f.name));
  Object.assign(problems, lines);
  return values.length === raw.length && !Object.hasOwn(problems, place) ? values : null;
}

function readAction(raw: unknown, place: string, id: string, ctx: Context, problems: Problems): StoredAction | null {
  const kind = own(raw, 'kind');
  if (kind === 'email') {
    const to = readRecipients(own(raw, 'to'), `${place}.to`, ctx, problems);
    const subject = readTemplate(own(raw, 'subject'), `${place}.subject`, 'subject', ctx, problems);
    const body = readTemplate(own(raw, 'body'), `${place}.body`, 'body', ctx, problems);
    return to && subject && body ? { id, kind, to, subject, body } : null;
  }
  if (kind === 'add') {
    const tableId = own(raw, 'tableId');
    const target = typeof tableId === 'string' ? ctx.tables.get(tableId) : undefined;
    if (!target || target.id !== tableId || target.appId !== ctx.table.appId) {
      problems[`${place}.tableId`] = M.addTable;
      return null;
    }
    const values = readValues(own(raw, 'values'), `${place}.values`, target, true, ctx, problems);
    return values ? { id, kind, tableId, values } : null;
  }
  if (kind === 'update') {
    if (ctx.noRecord) {
      problems[place] = M.noRecord;
      return null;
    }
    const linkFieldId = own(raw, 'linkFieldId');
    let target: TableDef | undefined = ctx.table;
    if (linkFieldId !== null) {
      const link = fieldOf(ctx.table.fields, linkFieldId);
      target = link?.type === 'link' && link.config?.kind === 'link' ? ctx.tables.get(link.config.targetTableId) : undefined;
      if (target && target.appId !== ctx.table.appId) target = undefined;
    }
    if (!target) {
      problems[`${place}.linkFieldId`] = M.linkField;
      return null;
    }
    const values = readValues(own(raw, 'values'), `${place}.values`, target, false, ctx, problems);
    return values ? { id, kind, linkFieldId: linkFieldId as string | null, values } : null;
  }
  problems[place] = M.actionKind;
  return null;
}

/**
 * What an automation may be: the one check of a save (`mode` 'save') and of a stored automation before it runs ('run').
 * It reads any value at all, never throws, and reads only the keys an object holds itself. It gives every problem that
 * can be judged, keyed by place in the order of the automation (trigger, conditions, then each action), or the automation
 * as it is stored: only its own keys; templates as parts; an address trimmed; a week's days in order; a fixed link as
 * `{ id, label: null }`; an action's id kept when it is 1 to 64 letters, digits or hyphens and no earlier action kept it,
 * else `''`.
 */
export function checkAutomation(raw: unknown, table: TableDef, tables: ReadonlyMap<string, TableDef>, mode: CheckMode):
  { ok: true; automation: StoredAutomation } | { ok: false; problems: Record<string, string> } {
  const problems: Problems = {};
  const rawTrigger = own(raw, 'trigger');
  const ctx: Context = {
    table, tables, mode, scope: { fields: table.fields, tables },
    noRecord: own(rawTrigger, 'kind') === 'schedule' && own(rawTrigger, 'each') === false,
  };
  const trigger = readTrigger(rawTrigger, ctx, problems);
  const filter = readFilter(own(raw, 'filter'), own(rawTrigger, 'kind') === 'reaches', ctx, problems);
  const rawActions = own(raw, 'actions');
  const actions: StoredAction[] = [];
  if (!Array.isArray(rawActions) || rawActions.length === 0) problems.actions = M.actionsNeeded;
  else if (rawActions.length > L.maxActions) problems.actions = M.actionsTooMany;
  else {
    const kept = new Set<string>();
    for (let n = 0; n < rawActions.length; n++) {
      const action = item(rawActions, n);
      const given = own(action, 'id');
      const id = typeof given === 'string' && ACTION_ID.test(given) && !kept.has(given) ? given : '';
      if (id) kept.add(id);
      const read = readAction(action, `actions.${n}`, id, ctx, problems);
      if (read) actions.push(read);
    }
  }
  if (Object.keys(problems).length > 0 || !trigger || !filter) return { ok: false, problems };
  return { ok: true, automation: { trigger, filter, actions } };
}

/** The stored automation as the designer shows it: each email's subject and message printed with the fields' names now; nothing else changed. */
export function shownAutomation(stored: StoredAutomation, table: TableDef): AutomationBody {
  const print = (parts: TemplatePart[] | string): string => (Array.isArray(parts) ? printTemplate(parts, table.fields) : parts);
  return {
    trigger: stored.trigger,
    filter: stored.filter,
    actions: stored.actions.map((a) => (a.kind === 'email' ? { ...a, subject: print(a.subject), body: print(a.body) } : a)),
  };
}

/**
 * Every field an automation names (the trigger's, each condition's, each recipient's, each template's, each change's link,
 * each set field and each field a value comes from) and every table it reads or writes: its own, each added to and each
 * changed. `tables` is the app's tables, as `checkAutomation` takes them.
 */
export function automationUses(a: StoredAutomation, table: TableDef, _tables: ReadonlyMap<string, TableDef>): { fields: Set<string>; tables: Set<string> } {
  const fields = new Set<string>();
  const used = new Set<string>([table.id]);
  if (a.trigger.kind === 'changed') for (const id of a.trigger.fieldIds) fields.add(id);
  if (a.trigger.kind === 'date') fields.add(a.trigger.fieldId);
  for (const c of a.filter.conditions) fields.add(c.fieldId);
  const settings = (values: readonly FieldSetting[]) => {
    for (const { fieldId, source } of values) {
      fields.add(fieldId);
      if (source.from === 'field' || source.from === 'increase' || source.from === 'decrease') fields.add(source.fieldId);
    }
  };
  for (const action of a.actions) {
    if (action.kind === 'email') {
      for (const to of action.to) if (to.kind !== 'address') fields.add(to.fieldId);
      for (const id of [...fieldIdsOf(action.subject), ...fieldIdsOf(action.body)]) fields.add(id);
    } else if (action.kind === 'add') {
      used.add(action.tableId);
      settings(action.values);
    } else {
      if (action.linkFieldId === null) used.add(table.id);
      else {
        fields.add(action.linkFieldId);
        const link = table.fields.find((f) => f.id === action.linkFieldId);
        if (link?.config?.kind === 'link') used.add(link.config.targetTableId);
      }
      settings(action.values);
    }
  }
  return { fields, tables: used };
}

// ---------------------------------------------------------------------------------------------------------------
// In words

const TRIGGER_PARTS = new Set(['fieldIds', 'fieldId', 'days', 'at', 'repeat', 'each']);
const ACTION_PARTS: Readonly<Record<string, string>> = {
  to: 'To', subject: 'Subject', body: 'Message', tableId: 'Table', linkFieldId: 'Record', values: 'Fields',
};
/** A position in a list as people count it, from 1; null for what is not a position. */
const counted = (part: string | undefined): number | null => (part !== undefined && /^(?:0|[1-9]\d{0,5})$/.test(part) ? Number(part) + 1 : null);

/** Where a problem is, as people read it (`Action 2, field 3`); a key that is not a place is returned as it is. */
export function automationPlace(key: string): string {
  const parts = key.split('.');
  const [head, second, third, fourth] = parts;
  if (key === 'name') return 'Automation name';
  if (key === 'enabled') return 'On';
  if (head === 'trigger' && (parts.length === 1 || (parts.length === 2 && TRIGGER_PARTS.has(second!)))) return 'Trigger';
  if (head === 'filter') {
    if (parts.length === 1) return 'Conditions';
    const n = counted(second);
    if (parts.length === 2 && n !== null) return `Condition ${n}`;
  }
  if (head === 'actions') {
    if (parts.length === 1) return 'Actions';
    const n = counted(second);
    if (n === null) return key;
    if (parts.length === 2) return `Action ${n}`;
    if (!Object.hasOwn(ACTION_PARTS, third!)) return key;
    if (parts.length === 3) return `Action ${n}, ${ACTION_PARTS[third!]}`;
    const m = counted(fourth);
    if (parts.length === 4 && m !== null && third === 'to') return `Action ${n}, To`;
    if (parts.length === 4 && m !== null && third === 'values') return `Action ${n}, field ${m}`;
  }
  return key;
}

/** Names as a list in words: `A`, `A or B`, `A, B or C`. */
const listed = (names: readonly string[], last: 'or' | 'and'): string =>
  (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} ${last} ${names[names.length - 1]}`);

/** The trigger in words: `When Status or Opened is changed`, `2 days before Opened, at 06:00`; a field no longer in the table reads as `A field no longer in this table`. */
export function triggerText(trigger: AutomationTrigger, table: TableDef): string {
  const nameOf = (id: string): string => table.fields.find((f) => f.id === id)?.name ?? FIELD_GONE_NAME;
  switch (trigger.kind) {
    case 'added': return 'When a record is added';
    case 'reaches': return 'When a record comes to meet the conditions';
    case 'changed':
      return trigger.fieldIds.length === 0 ? 'When a record is changed' : `When ${listed(trigger.fieldIds.map(nameOf), 'or')} is changed`;
    case 'date': {
      const name = nameOf(trigger.fieldId);
      if (trigger.days === 0) return `On ${name}, at ${trigger.at}`;
      const days = Math.abs(trigger.days);
      return `${count(days)} ${days === 1 ? 'day' : 'days'} ${trigger.days < 0 ? 'before' : 'after'} ${name}, at ${trigger.at}`;
    }
    case 'schedule': {
      const { repeat, at } = trigger;
      if (repeat.every === 'day') return `Every day at ${at}`;
      if (repeat.every === 'week') return `On ${listed(repeat.days.map((d) => WEEKDAY_NAMES[d] ?? String(d)), 'and')} at ${at}`;
      return `On day ${repeat.day} of each month at ${at}`;
    }
    default: return '';
  }
}
