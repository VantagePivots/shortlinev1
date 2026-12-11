import { LONE_SURROGATE } from './files.js';
import { DATE_LIMITS, PERIODS, dateValueText, isDay, takesDays } from './dates.js';
import { NUMBER_TEXT } from './formula/limits.js';
import { fieldFormulaType } from './formula/check.js';
import type { FormulaScope } from './formula/check.js';
import type { Condition, ConditionValue, DateValue, FieldDef, Filter, FilterOp, PeriodName, ValueKind } from './types.js';

// The one filter model. Every check here takes `unknown`, because what it reads is a request body or a report stored
// before the table's fields last changed; none of them throws. Keys that are not part of a filter or a condition are
// ignored by the checks (an older or newer client may send more) and left out by `cleanFilter`, so what is stored
// holds only what the report uses.

export const FILTER_LIMITS = { maxConditions: 20, maxText: 200, maxChoices: 50 } as const;

type Scope = Pick<FormulaScope, 'fields' | 'tables'>;

export const FILTER_MESSAGES = {
  match: 'Choose whether all or any of the conditions must match',
  notAList: 'Give the conditions as a list',
  tooMany: `A filter can have up to ${FILTER_LIMITS.maxConditions} conditions`,
  field: 'Choose a field of this table',
  cantFilter: "Records can't be filtered by this field",
  op: 'Choose a condition that fits this field',
  text: 'Enter the text to look for',
  textLong: `Keep the text under ${FILTER_LIMITS.maxText} characters`,
  textChar: "The text contains a character that can't be used",
  number: 'Enter a number',
  date: 'Enter a date, or choose a period',
  days: `Enter a number of days from 1 to ${DATE_LIMITS.maxDays}`,
  choice: "Choose one of the field's choices",
  choices: "Choose one or more of the field's choices",
  tooManyChoices: `Choose up to ${FILTER_LIMITS.maxChoices} choices`,
  choiceGone: "That choice is no longer one of this field's choices",
  record: 'Choose a record',
  recordGone: 'That record no longer exists',
  person: 'Choose a person',
} as const;

/** What a condition on a field that is no longer in the table, and a link to a record that is gone, read as. */
export const FIELD_GONE_NAME = 'A field no longer in this table';
export const RECORD_GONE_NAME = 'a record that no longer exists';
/** What a condition on a person who is no longer a person of the app reads as. */
export const PERSON_GONE_NAME = 'a person no longer in this app';

export type CheckMode = 'save' | 'run';

// ---------------------------------------------------------------------------------------------------------------
// Kinds and operators

/** The kind of value a field is filtered by; null for a field that has none (a lookup whose link or target is gone). */
export function fieldValueKind(field: FieldDef, scope: Scope): ValueKind | null {
  switch (field.type) {
    case 'text': case 'number': case 'date': case 'checkbox': case 'choice': case 'link': case 'attachment':
      return field.type;
    case 'user': return 'user';
    case 'autonumber': return 'text';
    case 'lookup': case 'rollup': case 'formula': {
      const kind = fieldFormulaType(field, scope);
      return kind === 'text' || kind === 'number' || kind === 'date' || kind === 'checkbox' ? kind : null;
    }
    default: return null;
  }
}

export const OPERATORS: Readonly<Record<ValueKind, readonly FilterOp[]>> = {
  text: ['is', 'isNot', 'contains', 'notContains', 'startsWith', 'empty', 'notEmpty'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'empty', 'notEmpty'],
  date: ['is', 'before', 'after', 'onOrBefore', 'onOrAfter', 'empty', 'notEmpty'],
  checkbox: ['checked', 'notChecked'],
  choice: ['is', 'isNot', 'anyOf', 'empty', 'notEmpty'],
  link: ['is', 'isNot', 'empty', 'notEmpty'],
  attachment: ['empty', 'notEmpty'],
  user: ['isMe', 'isNotMe', 'is', 'isNot', 'empty', 'notEmpty'],
};

/**
 * The operators a run takes besides `OPERATORS`: what a report page's filter bar asks for (any of several records or
 * people, dates between two days). They are never saved in a report or a record rule, and no builder offers them.
 */
export const RUN_ONLY_OPERATORS: Readonly<Partial<Record<ValueKind, readonly FilterOp[]>>> = {
  date: ['between'],
  link: ['anyOf'],
  user: ['anyOf'],
};

/** What is said of a run-only operator's value that does not fit. */
export const RUN_ONLY_MESSAGES = {
  span: 'Enter real dates, the start no later than the end',
  people: 'Choose one or more people',
  records: 'Choose one or more records',
} as const;

export const OP_NAMES: Record<FilterOp, string> = {
  is: 'is', isNot: 'is not', contains: 'contains', notContains: 'does not contain', startsWith: 'starts with',
  empty: 'is empty', notEmpty: 'is not empty', eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤',
  before: 'is before', after: 'is after', onOrBefore: 'is on or before', onOrAfter: 'is on or after',
  checked: 'is checked', notChecked: 'is not checked', anyOf: 'is any of', isMe: 'is me', isNotMe: 'is not me',
  between: 'is between',
};

const NO_VALUE: ReadonlySet<FilterOp> = new Set<FilterOp>(['empty', 'notEmpty', 'checked', 'notChecked', 'isMe', 'isNotMe']);
/** The six operators that are the whole condition and take no value. */
export const takesNoValue = (op: FilterOp): boolean => NO_VALUE.has(op);

/**
 * An operator and the one it is the opposite of. Each of these matches exactly the records its opposite leaves out,
 * records with no value included: `Status is not Done` lists work orders with no status.
 */
export const NEGATED: Partial<Record<FilterOp, FilterOp>> = {
  isNot: 'is', notContains: 'contains', ne: 'eq', notEmpty: 'empty', notChecked: 'checked', isNotMe: 'isMe',
};

// ---------------------------------------------------------------------------------------------------------------
// Reading values

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A key the object holds itself: never one inherited, so `__proto__` or `constructor` read as nothing. */
const own = (o: Obj, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined);

const MAX_RECORD_ID = 9223372036854775807n;
const RECORD_ID = /^[1-9]\d{0,18}$/;
/** True for the id of a record: digits with no leading zero, no more than the database's largest whole number. */
export const isRecordId = (v: unknown): v is string => typeof v === 'string' && RECORD_ID.test(v) && BigInt(v) <= MAX_RECORD_ID;

/** A person's id: a uuid, in any capitals. */
const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPersonId = (v: unknown): v is string => typeof v === 'string' && PERSON_ID.test(v);

/** Text the database can hold: no NUL and no half of a surrogate pair. */
const HALF_PAIR = new RegExp(LONE_SURROGATE.source);   // without the `g` flag, so `test` keeps no position between calls
const canStore = (text: string): boolean => !text.includes('\0') && !HALF_PAIR.test(text);
/** The characters in the text, a whole surrogate pair counting once; stops counting well past the limit. */
function characters(text: string): number {
  if (text.length > FILTER_LIMITS.maxText * 2) return text.length;
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** What is wrong with a date condition's value, as the message that says so; null when it fits. */
function dateProblem(raw: unknown): string | null {
  if (!isObject(raw)) return FILTER_MESSAGES.date;
  const date = own(raw, 'date');
  const period = own(raw, 'period');
  if (date !== undefined) return period === undefined && isDay(date) ? null : FILTER_MESSAGES.date;
  if (typeof period !== 'string' || !(PERIODS as readonly string[]).includes(period)) return FILTER_MESSAGES.date;
  const days = own(raw, 'days');
  if (!takesDays(period as PeriodName)) return days === undefined ? null : FILTER_MESSAGES.date;
  return typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= DATE_LIMITS.maxDays ? null : FILTER_MESSAGES.days;
}

/** A date condition's value as it is kept (nothing but its date, or its period and days), or null when it does not fit. */
export function readDateValue(raw: unknown): DateValue | null {
  if (dateProblem(raw) !== null) return null;
  const o = raw as Obj;
  if (own(o, 'date') !== undefined) return { date: o.date as string };
  const period = o.period as PeriodName;
  return takesDays(period) ? { period, days: o.days as number } : { period };
}

/** Text is judged, and stored, without the spaces around it: a phone keyboard leaves one after a finished word. */
function textProblem(v: unknown): string | null {
  const text = typeof v === 'string' ? v.trim() : '';
  if (text === '') return FILTER_MESSAGES.text;
  if (characters(text) > FILTER_LIMITS.maxText) return FILTER_MESSAGES.textLong;
  return canStore(text) ? null : FILTER_MESSAGES.textChar;
}

/** One choice: refused when it is not one of the field's choices on a save; a run takes any text a record could hold. */
function choiceProblem(v: unknown, field: FieldDef, mode: CheckMode, message: string): string | null {
  if (typeof v !== 'string' || v === '' || characters(v) > FILTER_LIMITS.maxText || !canStore(v)) return message;
  return mode === 'save' && !(field.options ?? []).includes(v) ? FILTER_MESSAGES.choiceGone : null;
}

function choicesProblem(v: unknown, field: FieldDef, mode: CheckMode): string | null {
  if (!Array.isArray(v) || v.length === 0) return FILTER_MESSAGES.choices;
  if (v.length > FILTER_LIMITS.maxChoices) return FILTER_MESSAGES.tooManyChoices;
  if (v.some((x) => typeof x !== 'string' || x === '' || characters(x) > FILTER_LIMITS.maxText || !canStore(x))) return FILTER_MESSAGES.choices;
  if (new Set(v).size !== v.length) return FILTER_MESSAGES.choices;
  return mode === 'save' && v.some((x: string) => !(field.options ?? []).includes(x)) ? FILTER_MESSAGES.choiceGone : null;
}

/** A span of days: each end a real day or null, at least one of them a day, and the start no later than the end. */
function spanProblem(raw: unknown): string | null {
  if (!isObject(raw)) return RUN_ONLY_MESSAGES.span;
  const from = own(raw, 'from') ?? null;
  const to = own(raw, 'to') ?? null;
  if ((from !== null && !isDay(from)) || (to !== null && !isDay(to)) || (from === null && to === null)) return RUN_ONLY_MESSAGES.span;
  return from !== null && to !== null && from > to ? RUN_ONLY_MESSAGES.span : null;
}

/** Records or people, one or more, each named by an id of its kind, none twice. */
function refsProblem(raw: unknown, isId: (v: unknown) => boolean, message: string): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return message;
  if (raw.length > FILTER_LIMITS.maxChoices) return FILTER_MESSAGES.tooManyChoices;
  const ids = raw.map((r) => (isObject(r) ? own(r, 'id') : undefined));
  if (!ids.every(isId)) return message;
  return new Set(ids.map((id) => String(id).toLowerCase())).size === ids.length ? null : message;
}

function valueProblem(kind: ValueKind, op: FilterOp, value: unknown, field: FieldDef, mode: CheckMode): string | null {
  if (kind === 'date' && op === 'between') return spanProblem(value);
  if (kind === 'link' && op === 'anyOf') return refsProblem(value, isRecordId, RUN_ONLY_MESSAGES.records);
  if (kind === 'user' && op === 'anyOf') return refsProblem(value, isPersonId, RUN_ONLY_MESSAGES.people);
  switch (kind) {
    case 'text': return textProblem(value);
    case 'number': return typeof value === 'string' && NUMBER_TEXT.test(value) ? null : FILTER_MESSAGES.number;
    case 'date': return dateProblem(value);
    case 'choice': return op === 'anyOf' ? choicesProblem(value, field, mode) : choiceProblem(value, field, mode, FILTER_MESSAGES.choice);
    case 'link': return isObject(value) && isRecordId(own(value, 'id')) ? null : FILTER_MESSAGES.record;
    case 'user': return isObject(value) && isPersonId(own(value, 'id')) ? null : FILTER_MESSAGES.person;
    default: return null;   // checkbox and attachment have only operators that take no value
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Checking

/** The message saying what is wrong with a condition, or null when it fits the table. Checks field, kind, operator, then value. */
export function conditionProblem(raw: unknown, scope: Scope, mode: CheckMode): string | null {
  if (!isObject(raw)) return FILTER_MESSAGES.field;
  const fieldId = own(raw, 'fieldId');
  const field = typeof fieldId === 'string' ? scope.fields.find((f) => f.id === fieldId) : undefined;
  if (!field) return FILTER_MESSAGES.field;
  const kind = fieldValueKind(field, scope);
  if (!kind) return FILTER_MESSAGES.cantFilter;
  const op = own(raw, 'op');
  const runOnly = mode === 'run' && typeof op === 'string' && ((RUN_ONLY_OPERATORS[kind] ?? []) as readonly string[]).includes(op);
  if (typeof op !== 'string' || !((OPERATORS[kind] as readonly string[]).includes(op) || runOnly)) return FILTER_MESSAGES.op;
  const value = own(raw, 'value');
  if (takesNoValue(op as FilterOp)) return value === null || value === undefined ? null : FILTER_MESSAGES.op;
  return valueProblem(kind, op as FilterOp, value, field, mode);
}

/** The problems of a filter by place: `filter` for the whole, `filter.<n>` for a condition; `{}` when it fits. */
export function filterProblems(raw: unknown, scope: Scope, mode: CheckMode): Record<string, string> {
  if (!isObject(raw)) return { filter: FILTER_MESSAGES.match };
  const match = own(raw, 'match');
  if (match !== 'all' && match !== 'any') return { filter: FILTER_MESSAGES.match };
  const conditions = own(raw, 'conditions');
  if (!Array.isArray(conditions)) return { filter: FILTER_MESSAGES.notAList };
  if (conditions.length > FILTER_LIMITS.maxConditions) return { filter: FILTER_MESSAGES.tooMany };
  const problems: Record<string, string> = {};
  conditions.forEach((c, n) => {
    const problem = conditionProblem(c, scope, mode);
    if (problem) problems[`filter.${n}`] = problem;
  });
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Storing and reading

/** The value as its field's kind stores it, whatever else the value carried; null for an operator that takes none. */
function cleanValue(kind: ValueKind | null, op: FilterOp, value: unknown): ConditionValue {
  if (takesNoValue(op)) return null;
  switch (kind) {
    case 'text': return typeof value === 'string' ? value.trim() : null;
    case 'number': return typeof value === 'string' ? value : null;
    case 'choice': return Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value : null;
    case 'date': return readDateValue(value);
    case 'link': return isObject(value) ? { id: String(own(value, 'id')), label: null } : null;
    case 'user': return isObject(value) ? { id: String(own(value, 'id')).toLowerCase(), label: null } : null;
    default: return null;
  }
}

const kindOf = (fieldId: string, scope: Scope): ValueKind | null => {
  const field = scope.fields.find((f) => f.id === fieldId);
  return field ? fieldValueKind(field, scope) : null;
};

/**
 * The filter as it is stored, once `filterProblems` found nothing: only `match`, and for each condition only its field,
 * operator and value, the value built from its field's kind alone (a link or a person as `{ id, label: null }`, a person's
 * id in lower case, text trimmed).
 */
export function cleanFilter(filter: Filter, scope: Scope): Filter {
  return {
    match: filter.match,
    conditions: filter.conditions.map((c) => ({ fieldId: c.fieldId, op: c.op, value: cleanValue(kindOf(c.fieldId, scope), c.op, c.value) }) as Condition),
  };
}

const isLinkValue = (v: unknown): v is { id: string; label?: string | null } => isObject(v) && typeof own(v, 'id') === 'string';

/** The values of a filter's conditions on fields of one kind that name something by id, with the field each is named under. */
function namedBy(kind: 'link' | 'user', filter: Filter, scope: Scope): { fieldId: string; id: string }[] {
  const named: { fieldId: string; id: string }[] = [];
  for (const c of filter.conditions) {
    if (!takesNoValue(c.op) && kindOf(c.fieldId, scope) === kind && isLinkValue(c.value)) named.push({ fieldId: c.fieldId, id: c.value.id });
  }
  return named;
}

/** Each record a filter's link conditions name, with the field it is named under; only a condition on a link field names one. */
export function filterLinks(filter: Filter, scope: Scope): { fieldId: string; id: string }[] {
  return namedBy('link', filter, scope);
}

/** Each person a filter's person conditions name, with the field they are named under; only a condition on a person field names one. */
export function filterPeople(filter: Filter, scope: Scope): { fieldId: string; id: string }[] {
  return namedBy('user', filter, scope);
}

// ---------------------------------------------------------------------------------------------------------------
// In words

/**
 * A value in words. A date, link or person field reads its own kind; for the rest (a lookup can be either) a date is
 * tried first.
 */
function valueText(value: unknown, field: FieldDef | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(String).join(', ');
  const named = (gone: string): string => (isLinkValue(value) ? (typeof value.label === 'string' ? value.label : gone) : '');
  const link = (): string => named(RECORD_GONE_NAME);
  if (field?.type === 'user') return named(PERSON_GONE_NAME);
  if (field?.type === 'link') return link();
  const date = readDateValue(value);
  if (date) return dateValueText(date);
  return field?.type === 'date' ? '' : link();
}

/** One condition as people read it: `Status is not Done`; a field no longer in the table reads as `A field no longer in this table`. */
export function conditionText(c: Condition, fields: readonly FieldDef[]): string {
  const field = fields.find((f) => f.id === c?.fieldId);
  const name = field?.name ?? FIELD_GONE_NAME;
  const op = typeof c?.op === 'string' && Object.hasOwn(OP_NAMES, c.op) ? OP_NAMES[c.op] : '';
  const value = takesNoValue(c?.op) ? '' : valueText(c?.value, field);
  return [name, op, value].filter((part) => part !== '').join(' ');
}

/** A filter in plain words, its conditions joined by `and` (all) or `or` (any); empty for no conditions. */
export function filterText(filter: Filter, fields: readonly FieldDef[]): string {
  return filter.conditions.map((c) => conditionText(c, fields)).join(filter.match === 'any' ? ' or ' : ' and ');
}
