import { expect, test } from 'vitest';
import {
  FILTER_LIMITS, FILTER_MESSAGES, NEGATED, OPERATORS, OP_NAMES, PERSON_GONE_NAME, cleanFilter, conditionProblem, fieldValueKind, filterLinks,
  filterPeople, filterProblems, conditionText, filterText, takesNoValue,
} from '../src/filter.js';
import type { Condition, FieldDef, Filter } from '../src/types.js';
import { equipment, field, orders, scopeOf, withFields } from './scope.js';

const photos = field('wo', 'photos', 'Photos', 'attachment', null, 11);
const wo = withFields(orders, photos);
const scope = scopeOf(wo);
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const problem = (cond: unknown, mode: 'save' | 'run' = 'save') => conditionProblem(cond, scope, mode);

test('the limits and every message a filter gives are stated once', () => {
  expect(FILTER_LIMITS).toEqual({ maxConditions: 20, maxText: 200, maxChoices: 50 });
  expect(FILTER_MESSAGES).toEqual({
    match: 'Choose whether all or any of the conditions must match',
    notAList: 'Give the conditions as a list',
    tooMany: 'A filter can have up to 20 conditions',
    field: 'Choose a field of this table',
    cantFilter: "Records can't be filtered by this field",
    op: 'Choose a condition that fits this field',
    text: 'Enter the text to look for',
    textLong: 'Keep the text under 200 characters',
    textChar: "The text contains a character that can't be used",
    number: 'Enter a number',
    date: 'Enter a date, or choose a period',
    days: 'Enter a number of days from 1 to 366',
    choice: "Choose one of the field's choices",
    choices: "Choose one or more of the field's choices",
    tooManyChoices: 'Choose up to 50 choices',
    choiceGone: "That choice is no longer one of this field's choices",
    record: 'Choose a record',
    recordGone: 'That record no longer exists',
    person: 'Choose a person',
  });
});

test('each field has the kind of value its operators follow: a lookup, rollup or formula takes its result kind', () => {
  const kinds = Object.fromEntries(wo.fields.map((f) => [f.name, fieldValueKind(f, scope)]));
  expect(kinds).toEqual({ Hours: 'number', Rate: 'number', 'Parts cost': 'number', Notes: 'text', Opened: 'date', Paid: 'checkbox',
    Status: 'choice', Equipment: 'link', Serial: 'text', Due: 'date', Total: 'number', Photos: 'attachment' });
  const eq = scopeOf(equipment);
  expect(equipment.fields.slice(3).map((f) => fieldValueKind(f, eq))).toEqual(['date', 'number', 'number', 'date']);
  const broken: FieldDef = field('wo', 'bad', 'Bad', 'lookup', { kind: 'lookup', linkFieldId: 'gone', targetFieldId: 'sn' }, 12);
  expect(fieldValueKind(broken, scopeOf(withFields(orders, broken)))).toBeNull();
});

test('the operators of each kind, in the order offered, and how each reads', () => {
  expect(Object.fromEntries(Object.entries(OPERATORS).map(([k, ops]) => [k, ops.map((op) => OP_NAMES[op])]))).toEqual({
    text: ['is', 'is not', 'contains', 'does not contain', 'starts with', 'is empty', 'is not empty'],
    number: ['=', '≠', '>', '≥', '<', '≤', 'is empty', 'is not empty'],
    date: ['is', 'is before', 'is after', 'is on or before', 'is on or after', 'is empty', 'is not empty'],
    checkbox: ['is checked', 'is not checked'],
    choice: ['is', 'is not', 'is any of', 'is empty', 'is not empty'],
    link: ['is', 'is not', 'is empty', 'is not empty'],
    attachment: ['is empty', 'is not empty'],
    user: ['is me', 'is not me', 'is', 'is not', 'is empty', 'is not empty'],
  });
  expect(['empty', 'notEmpty', 'checked', 'notChecked', 'isMe', 'isNotMe', 'is', 'anyOf'].map((op) => takesNoValue(op as Condition['op'])))
    .toEqual([true, true, true, true, true, true, false, false]);
  expect(NEGATED).toEqual({ isNot: 'is', notContains: 'contains', ne: 'eq', notEmpty: 'empty', notChecked: 'checked', isNotMe: 'isMe' });
});

test('a condition fits when its field, operator and value fit, and each misfit says what to fix', () => {
  const fits: Condition[] = [
    c('notes', 'contains', '50% off_\\"x"'), c('notes', 'empty'), c('hours', 'gte', '-12.5'), c('hours', 'eq', '999999999999999.999999'),
    c('opened', 'onOrBefore', { period: 'today' }), c('opened', 'is', { date: '2026-02-28' }), c('opened', 'after', { period: 'lastDays', days: 366 }),
    c('paid', 'checked'), c('status', 'isNot', 'Done'), c('status', 'anyOf', ['Open', 'Done']), c('machine', 'is', { id: '17', label: null }),
    c('photos', 'notEmpty'), c('serial', 'startsWith', 'KB'), c('due', 'before', { period: 'nextDays', days: 1 }), c('total', 'lt', '0'),
  ];
  for (const cond of fits) expect(problem(cond), JSON.stringify(cond)).toBeNull();
  const cases: [unknown, string][] = [
    [null, FILTER_MESSAGES.field], [c('gone', 'empty'), FILTER_MESSAGES.field], [c('sn', 'empty'), FILTER_MESSAGES.field],
    [c('hours', 'contains', '1'), FILTER_MESSAGES.op], [c('photos', 'is', 'x'), FILTER_MESSAGES.op], [c('paid', 'is', 'true'), FILTER_MESSAGES.op],
    [c('notes', 'empty', 'x'), FILTER_MESSAGES.op],
    [c('notes', 'is', '   '), FILTER_MESSAGES.text], [c('notes', 'is', 7), FILTER_MESSAGES.text],
    [c('notes', 'is', 'x'.repeat(201)), FILTER_MESSAGES.textLong], [c('notes', 'is', 'a\0b'), FILTER_MESSAGES.textChar],
    [c('notes', 'is', '\ud800'), FILTER_MESSAGES.textChar], [c('notes', 'contains', 'a\udc00b'), FILTER_MESSAGES.textChar],
    [c('hours', 'eq', '1e3'), FILTER_MESSAGES.number], [c('hours', 'eq', 12), FILTER_MESSAGES.number], [c('hours', 'eq', ' 12'), FILTER_MESSAGES.number],
    [c('opened', 'is', { date: '2026-02-30' }), FILTER_MESSAGES.date], [c('opened', 'is', '2026-02-01'), FILTER_MESSAGES.date],
    [c('opened', 'is', { period: 'fortnight' }), FILTER_MESSAGES.date], [c('opened', 'is', { period: 'today', days: 3 }), FILTER_MESSAGES.date],
    [c('opened', 'is', { period: 'lastDays', days: 0 }), FILTER_MESSAGES.days], [c('opened', 'is', { period: 'nextDays', days: 367 }), FILTER_MESSAGES.days],
    [c('opened', 'is', { period: 'lastDays', days: 1.5 }), FILTER_MESSAGES.days],
    [c('status', 'is', 'Waiting'), FILTER_MESSAGES.choiceGone], [c('status', 'is', ''), FILTER_MESSAGES.choice],
    [c('status', 'anyOf', []), FILTER_MESSAGES.choices], [c('status', 'anyOf', ['Open', 'Open']), FILTER_MESSAGES.choices],
    [c('status', 'anyOf', 'Open'), FILTER_MESSAGES.choices],
    [c('machine', 'is', '17'), FILTER_MESSAGES.record], [c('machine', 'is', { id: 'x' }), FILTER_MESSAGES.record],
  ];
  for (const [cond, message] of cases) expect(problem(cond), JSON.stringify(cond)).toBe(message);
});

test('a choice removed from the field is refused on save, and on a run simply matches what still holds it', () => {
  expect(problem(c('status', 'is', 'Waiting'), 'run')).toBeNull();
  expect(problem(c('status', 'anyOf', ['Open', 'Waiting']), 'run')).toBeNull();
  expect(problem(c('status', 'anyOf', ['Open', 'Waiting']), 'save')).toBe(FILTER_MESSAGES.choiceGone);
});

test('is any of takes up to 50 choices', () => {
  const many = Array.from({ length: 51 }, (_, i) => `C${i}`);
  const status: FieldDef = { ...field('wo', 'status', 'Status', 'choice', null, 6), options: many };
  const s = scopeOf({ ...wo, fields: wo.fields.map((f) => (f.id === 'status' ? status : f)) });
  expect(conditionProblem(c('status', 'anyOf', many.slice(0, 50)), s, 'save')).toBeNull();
  expect(conditionProblem(c('status', 'anyOf', many), s, 'save')).toBe('Choose up to 50 choices');
});

test('a formula whose result kind changed no longer fits the operator it was saved with', () => {
  const asText = { ...orders.fields.find((f) => f.id === 'total')!, config: { ...(orders.fields.find((f) => f.id === 'total')!.config as object), resultType: 'text' } } as FieldDef;
  const changed = scopeOf({ ...orders, fields: orders.fields.map((f) => (f.id === 'total' ? asText : f)) });
  expect(conditionProblem(c('total', 'gt', '100'), changed, 'run')).toBe(FILTER_MESSAGES.op);
});

test('a filter has all or any of up to 20 conditions, each problem under its place', () => {
  const twenty = Array.from({ length: 20 }, () => c('notes', 'notEmpty'));
  expect(filterProblems({ match: 'all', conditions: [] }, scope, 'save')).toEqual({});
  expect(filterProblems({ match: 'any', conditions: twenty }, scope, 'save')).toEqual({});
  expect(filterProblems({ match: 'any', conditions: [...twenty, c('notes', 'notEmpty')] }, scope, 'save')).toEqual({ filter: 'A filter can have up to 20 conditions' });
  expect(filterProblems({ match: 'some', conditions: [] }, scope, 'save')).toEqual({ filter: FILTER_MESSAGES.match });
  expect(filterProblems(undefined, scope, 'save')).toEqual({ filter: FILTER_MESSAGES.match });
  expect(filterProblems({ match: 'all', conditions: 'x' }, scope, 'save')).toEqual({ filter: FILTER_MESSAGES.notAList });
  expect(filterProblems({ match: 'all', conditions: [c('notes', 'empty'), c('hours', 'eq', 'x'), c('gone', 'empty')] }, scope, 'save'))
    .toEqual({ 'filter.1': 'Enter a number', 'filter.2': 'Choose a field of this table' });
});

test('a filter is stored with only what each condition needs, and its link records can be listed', () => {
  const sent = { match: 'all', conditions: [
    { fieldId: 'machine', op: 'is', value: { id: '17', label: 'JD 8245R', extra: 1 } }, { fieldId: 'notes', op: 'empty', value: null },
    { fieldId: 'opened', op: 'is', value: { period: 'thisWeek' } }, { fieldId: 'status', op: 'anyOf', value: ['Open'] },
  ] } as unknown as Filter;
  const clean = cleanFilter(sent, scope);
  expect(clean).toEqual({ match: 'all', conditions: [
    { fieldId: 'machine', op: 'is', value: { id: '17', label: null } }, { fieldId: 'notes', op: 'empty', value: null },
    { fieldId: 'opened', op: 'is', value: { period: 'thisWeek' } }, { fieldId: 'status', op: 'anyOf', value: ['Open'] }] });
  expect(filterLinks(clean, scope)).toEqual([{ fieldId: 'machine', id: '17' }]);
});

test('a filter in words', () => {
  const f: Filter = { match: 'all', conditions: [c('status', 'isNot', 'Done'), c('opened', 'onOrBefore', { period: 'today' })] };
  expect(filterText(f, wo.fields)).toBe('Status is not Done and Opened is on or before today');
  expect(filterText({ match: 'any', conditions: [c('notes', 'empty'), c('hours', 'gte', '8'), c('status', 'anyOf', ['Open', 'Done']),
    c('machine', 'is', { id: '1', label: 'JD 8245R' }), c('machine', 'isNot', { id: '2', label: null }),
    c('opened', 'after', { period: 'lastDays', days: 7 }), c('opened', 'is', { date: '2026-12-01' }), c('paid', 'notChecked'), c('gone', 'empty')] }, wo.fields))
    .toBe('Notes is empty or Hours ≥ 8 or Status is any of Open, Done or Equipment is JD 8245R or Equipment is not a record that no longer exists'
      + ' or Opened is after the last 7 days or Opened is 2026-12-01 or Paid is not checked or A field no longer in this table is empty');
  expect(filterText({ match: 'all', conditions: [] }, wo.fields)).toBe('');
});

test('a text value is 1 to 200 characters, counted as characters, and a whole pair of surrogates is one', () => {
  expect(problem(c('notes', 'is', 'x'.repeat(200)))).toBeNull();
  expect(problem(c('notes', 'is', '\u{1F69C}'.repeat(200)))).toBeNull();
  expect(problem(c('notes', 'is', '\u{1F69C}'.repeat(201)))).toBe(FILTER_MESSAGES.textLong);
  expect(problem(c('notes', 'is', 'x'.repeat(1_000_000)))).toBe(FILTER_MESSAGES.textLong);
});

test('a link is the digits of a record number that a record can have', () => {
  expect(problem(c('machine', 'is', { id: '9223372036854775807' }))).toBeNull();
  for (const id of ['9223372036854775808', '0', '01', '-1', '1.5', '', ' 1', 17, null, '9'.repeat(100000)]) {
    expect(problem(c('machine', 'is', { id })), String(id).slice(0, 30)).toBe(FILTER_MESSAGES.record);
  }
});

test('is any of refuses a repeat and a list past 50 whatever the field has', () => {
  expect(problem(c('status', 'anyOf', Array.from({ length: 100000 }, () => 'Open')))).toBe(FILTER_MESSAGES.tooManyChoices);
  expect(problem(c('status', 'anyOf', ['Open', 3]))).toBe(FILTER_MESSAGES.choices);
  expect(problem(c('status', 'is', 'a\0b'), 'run')).toBe(FILTER_MESSAGES.choice);
  expect(problem(c('status', 'anyOf', ['Open', '\ud800']), 'run')).toBe(FILTER_MESSAGES.choices);
});

test('a period takes 1 to 366 days exactly when it takes days', () => {
  for (const days of [1, 366]) expect(problem(c('opened', 'is', { period: 'lastDays', days }))).toBeNull();
  for (const days of [0, 367, -1, 1.5, '7', null, NaN, Infinity]) {
    expect(problem(c('opened', 'is', { period: 'nextDays', days })), String(days)).toBe(FILTER_MESSAGES.days);
  }
  expect(problem(c('opened', 'is', { period: 'lastDays' }))).toBe(FILTER_MESSAGES.days);
  expect(problem(c('opened', 'is', { date: '2026-01-01', period: 'today' }))).toBe(FILTER_MESSAGES.date);
});

test('nothing throws on any input, and keys that are not part of a condition are ignored and dropped by cleanFilter', () => {
  const odd: unknown[] = [undefined, null, 0, 7, NaN, true, '', 'x', [], [1], {}, () => 1, Symbol('s'), 10n,
    { fieldId: 7 }, { fieldId: 'notes' }, { fieldId: 'notes', op: 'is' }, { fieldId: 'notes', op: ['is'], value: 'x' },
    { fieldId: 'notes', op: '__proto__', value: 'x' }, { fieldId: '__proto__', op: 'is', value: 'x' },
    { fieldId: 'opened', op: 'is', value: [] }, { fieldId: 'opened', op: 'is', value: { period: 7 } },
    { fieldId: 'opened', op: 'is', value: { period: '__proto__' } }, { fieldId: 'machine', op: 'is', value: [] },
    { fieldId: 'status', op: 'anyOf', value: [[], {}, null] }, JSON.parse('{"fieldId":"notes","op":"is","value":"x","__proto__":{"a":1}}')];
  for (const cond of odd) {
    expect(() => problem(cond)).not.toThrow();
    expect(() => conditionText(cond as Condition, wo.fields)).not.toThrow();
    expect(() => filterProblems({ match: 'all', conditions: [cond] }, scope, 'run')).not.toThrow();
    expect(() => filterProblems(cond, scope, 'save')).not.toThrow();
  }
  expect(problem({ fieldId: 'notes', op: '__proto__', value: 'x' })).toBe(FILTER_MESSAGES.op);
  expect(problem({ fieldId: 'notes', op: 'constructor', value: 'x' })).toBe(FILTER_MESSAGES.op);
  expect(problem({ fieldId: '__proto__', op: 'empty' })).toBe(FILTER_MESSAGES.field);
  expect(problem({ fieldId: { toString: () => 'notes' }, op: 'empty' })).toBe(FILTER_MESSAGES.field);
  expect(problem(Object.create({ fieldId: 'notes', op: 'empty' }))).toBe(FILTER_MESSAGES.field);
  expect(problem({ fieldId: 'notes', op: 'is', value: 'x', extra: 1 })).toBeNull();
  expect(problem(JSON.parse('{"fieldId":"notes","op":"is","value":"x","__proto__":{"a":1}}'))).toBeNull();
  const sent = { match: 'any', other: 1, conditions: [{ fieldId: 'notes', op: 'is', value: 'x', extra: 1 }] } as unknown as Filter;
  expect(cleanFilter(sent, scope)).toEqual({ match: 'any', conditions: [{ fieldId: 'notes', op: 'is', value: 'x' }] });
  expect(Object.keys(cleanFilter(sent, scope))).toEqual(['match', 'conditions']);
});

test('a condition on a lookup whose link or target is gone, or on another table\'s field, is refused in either mode', () => {
  const broken: FieldDef = field('wo', 'bad', 'Bad', 'lookup', { kind: 'lookup', linkFieldId: 'gone', targetFieldId: 'sn' }, 12);
  const s = scopeOf(withFields(wo, broken));
  const noTarget: FieldDef = field('wo', 'bad2', 'Bad 2', 'lookup', { kind: 'lookup', linkFieldId: 'machine', targetFieldId: 'gone' }, 13);
  const s2 = scopeOf(withFields(wo, noTarget));
  for (const mode of ['save', 'run'] as const) {
    expect(conditionProblem(c('bad', 'empty'), s, mode)).toBe(FILTER_MESSAGES.cantFilter);
    expect(conditionProblem(c('bad2', 'notEmpty'), s2, mode)).toBe(FILTER_MESSAGES.cantFilter);
    expect(conditionProblem(c('sn', 'empty'), scope, mode)).toBe(FILTER_MESSAGES.field);
    expect(conditionProblem(c('last', 'is', { date: '2026-01-01' }), scope, mode)).toBe(FILTER_MESSAGES.field);
  }
});

test('a value is read by its field\'s kind, never by its shape', () => {
  const sent = (...conditions: unknown[]) => ({ match: 'all', conditions }) as unknown as Filter;
  const date = { fieldId: 'opened', op: 'is', value: { date: '2026-01-01', id: '5' } };
  const period = { fieldId: 'opened', op: 'is', value: { period: 'today', id: 5 } };
  const link = { fieldId: 'machine', op: 'is', value: { id: '5', date: '2026-01-01', period: 'today', label: 'x' } };
  const f = sent(date, period, link);
  expect(filterProblems(f, scope, 'save')).toEqual({});
  const clean = cleanFilter(f, scope);
  expect(clean.conditions.map((x) => x.value)).toEqual([{ date: '2026-01-01' }, { period: 'today' }, { id: '5', label: null }]);
  expect(filterLinks(clean, scope)).toEqual([{ fieldId: 'machine', id: '5' }]);
  expect(filterLinks(f, scope)).toEqual([{ fieldId: 'machine', id: '5' }]);
  expect(filterText(sent(date, link), wo.fields)).toBe('Opened is 2026-01-01 and Equipment is x');
});

test('after a filter fits, each cleaned value has exactly the keys and types its kind stores', () => {
  const f = { match: 'any', conditions: [
    { fieldId: 'notes', op: 'is', value: 'x', extra: 1 }, { fieldId: 'hours', op: 'gt', value: '1.5', extra: 1 },
    { fieldId: 'opened', op: 'after', value: { period: 'lastDays', days: 7, id: '1', extra: 1 } }, { fieldId: 'due', op: 'is', value: { date: '2026-02-01', days: 4 } },
    { fieldId: 'status', op: 'is', value: 'Open' }, { fieldId: 'status', op: 'anyOf', value: ['Open', 'Done'] },
    { fieldId: 'machine', op: 'isNot', value: { id: '3', label: 'z', date: '2026-01-01' } },
    { fieldId: 'paid', op: 'checked', value: undefined }, { fieldId: 'photos', op: 'empty', value: undefined },
  ] } as unknown as Filter;
  expect(filterProblems(f, scope, 'save')).toEqual({});
  const clean = cleanFilter(f, scope);
  expect(clean.conditions).toEqual([
    { fieldId: 'notes', op: 'is', value: 'x' }, { fieldId: 'hours', op: 'gt', value: '1.5' },
    { fieldId: 'opened', op: 'after', value: { period: 'lastDays', days: 7 } }, { fieldId: 'due', op: 'is', value: { date: '2026-02-01' } },
    { fieldId: 'status', op: 'is', value: 'Open' }, { fieldId: 'status', op: 'anyOf', value: ['Open', 'Done'] },
    { fieldId: 'machine', op: 'isNot', value: { id: '3', label: null } },
    { fieldId: 'paid', op: 'checked', value: null }, { fieldId: 'photos', op: 'empty', value: null },
  ]);
  for (const x of clean.conditions) expect(Object.keys(x)).toEqual(['fieldId', 'op', 'value']);
  expect(Object.keys(clean.conditions[6]!.value as object)).toEqual(['id', 'label']);
});

test('a text value is judged and stored without the spaces around it', () => {
  expect(problem(c('notes', 'is', '  Done '))).toBeNull();
  expect(problem(c('notes', 'is', ' ' + 'x'.repeat(200) + '  '))).toBeNull();
  expect(problem(c('notes', 'is', ' ' + 'x'.repeat(201)))).toBe(FILTER_MESSAGES.textLong);
  expect(problem(c('notes', 'contains', ' \t '))).toBe(FILTER_MESSAGES.text);
  const f: Filter = { match: 'all', conditions: ['is', 'isNot', 'contains', 'notContains', 'startsWith'].map((op) => c('notes', op as Condition['op'], ' Done ')) };
  expect(cleanFilter(f, scope).conditions.map((x) => x.value)).toEqual(['Done', 'Done', 'Done', 'Done', 'Done']);
  expect(cleanFilter({ match: 'all', conditions: [c('serial', 'is', ' KB1 ')] }, scope).conditions[0]!.value).toBe('KB1');
});

const assigned = field('wo', 'assigned', 'Assigned To', 'user', null, 12);
const withPerson = scopeOf(withFields(wo, assigned));
const DANA = '0b9f6c1e-5d7a-4c1b-9a51-0c2f4d6e8a10';

test('a person field: is me and is not me take no value, is takes a person, and each reads as words', () => {
  expect(fieldValueKind(assigned, withPerson)).toBe('user');
  const p = (op: Condition['op'], value: unknown = null) => conditionProblem(c('assigned', op, value), withPerson, 'save');
  expect([p('isMe'), p('isNotMe'), p('empty'), p('notEmpty'), p('is', { id: DANA }), p('isNot', { id: DANA.toUpperCase(), label: 'Dana' })]).toEqual([null, null, null, null, null, null]);
  expect([p('isMe', 'x'), p('contains', 'x'), p('anyOf', [DANA])]).toEqual([FILTER_MESSAGES.op, FILTER_MESSAGES.op, FILTER_MESSAGES.op]);
  for (const bad of [null, DANA, {}, { id: 7 }, { id: '12' }, { id: `${DANA}x` }]) expect(p('is', bad)).toBe(FILTER_MESSAGES.person);
  const filter: Filter = { match: 'all', conditions: [c('assigned', 'isMe', 'left over'), c('assigned', 'isNot', { id: DANA.toUpperCase(), label: 'Dana', extra: 1 })] };
  expect(cleanFilter(filter, withPerson)).toEqual({ match: 'all', conditions: [c('assigned', 'isMe'), c('assigned', 'isNot', { id: DANA, label: null })] });
  expect(filterPeople(cleanFilter(filter, withPerson), withPerson)).toEqual([{ fieldId: 'assigned', id: DANA }]);
  expect(filterLinks(filter, withPerson)).toEqual([]);
  const fields = withPerson.fields;
  expect(filterText({ match: 'any', conditions: [c('assigned', 'isMe'), c('assigned', 'is', { id: DANA, label: 'Dana Reyes' })] }, fields)).toBe('Assigned To is me or Assigned To is Dana Reyes');
  expect(conditionText(c('assigned', 'isNot', { id: DANA, label: null }), fields)).toBe(`Assigned To is not ${PERSON_GONE_NAME}`);
  expect(PERSON_GONE_NAME).toBe('a person no longer in this app');
});
