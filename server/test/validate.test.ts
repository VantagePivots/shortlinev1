import type { FieldDef, FieldType } from '@shortline/shared';
import { checkFileIds, checkValue, isMissingInput, validateRecordInput } from '../src/records/validate.js';

const F = (id: string, type: FieldType, extra: Partial<FieldDef> = {}): FieldDef =>
  ({ id, tableId: 't', name: id, type, required: false, position: 0, options: null, config: null, ...extra });
const fields = [F('n', 'number'), F('d', 'date'), F('c', 'choice', { options: ['Active', 'Sold'] }),
  F('x', 'text', { required: true }), F('b', 'checkbox')];

const create = (input: Record<string, unknown>, ro: string[] = []) =>
  validateRecordInput(fields, input, 'create', new Set(ro));
const update = (input: Record<string, unknown>, ro: string[] = []) =>
  validateRecordInput(fields, input, 'update', new Set(ro));

test.each([
  [{ x: 'a', n: 'abc' }, { n: 'Enter a number' }],
  [{ x: 'a', n: 1e16 }, { n: 'Enter a number' }],
  [{ x: 'a', d: '2026-02-30' }, { d: 'Enter a real date' }],
  [{ x: 'a', d: '02/03/2026' }, { d: 'Enter a real date' }],
  [{ x: 'a', c: 'active' }, { c: 'Pick one of the listed choices' }],
  [{ x: 'a', b: 'yes' }, { b: 'Choose yes or no' }],
  [{ x: '' }, { x: 'This field is required' }],
  [{}, { x: 'This field is required' }],
  [{ x: 'a', zz: 1 }, { zz: 'Unknown field' }],
  [{ x: 'a', n: 'abc', d: 'nope' }, { n: 'Enter a number', d: 'Enter a real date' }],
])('create %j is refused with %j', (input, expected) => {
  expect(validateRecordInput(fields, input, 'create', new Set())).toEqual({ ok: false, fields: expected });
});
test('good values come back ready to store', () => {
  expect(validateRecordInput(fields, { x: 'JD 8245R', n: 2019, d: '2024-02-29', c: 'Sold', b: true }, 'create', new Set()))
    .toEqual({ ok: true, values: { x: 'JD 8245R', n: '2019', d: '2024-02-29', c: 'Sold', b: true } });
});
test('update checks only the fields sent', () => {
  expect(validateRecordInput(fields, { n: 5 }, 'update', new Set())).toEqual({ ok: true, values: { n: '5' } });
});
test('update cannot blank a required field', () => {
  expect(validateRecordInput(fields, { x: null }, 'update', new Set()))
    .toEqual({ ok: false, fields: { x: 'This field is required' } });
});
test('read-only fields are refused', () => {
  expect(validateRecordInput(fields, { n: 5 }, 'update', new Set(['n'])))
    .toEqual({ ok: false, fields: { n: "You can't change this field" } });
});
test('required is not asked of a field the writer may not change', () => {
  const requiredText = F('r', 'text', { required: true });
  expect(validateRecordInput([requiredText], {}, 'create', new Set([requiredText.id]))).toEqual({ ok: true, values: {} });
  expect(validateRecordInput([requiredText], {}, 'create', new Set())).toEqual({ ok: false, fields: { [requiredText.id]: 'This field is required' } });
});

describe('number conversion', () => {
  test.each([
    [1e-7, '0'],
    [0.1 + 0.2, '0.3'],
    [2019, '2019'],
    [-0, '0'],
    [-1e-7, '0'],
    [1.5, '1.5'],
    [-12.25, '-12.25'],
    [1.0000004, '1'],
    [1.0000005, '1.000001'],
    [100, '100'],
    [999999999999999, '999999999999999'],
  ])('JSON number %j is stored as %j', (n, expected) => {
    expect(create({ x: 'a', n })).toEqual({ ok: true, values: { b: false, x: 'a', n: expected } });
  });
  test.each([1e15, -1e15, NaN, Infinity, -Infinity, 1e21])('JSON number %j is refused', (n) => {
    expect(create({ x: 'a', n })).toEqual({ ok: false, fields: { n: 'Enter a number' } });
  });
  test.each([true, [], {}, '1e5', '1.1234567', '1.', '.5', '1,5', '+5', '1234567890123456'])('%j is not a number', (n) => {
    expect(create({ x: 'a', n })).toEqual({ ok: false, fields: { n: 'Enter a number' } });
  });
  test.each([
    ['5.50', '5.50'],
    ['  42  ', '42'],
    ['-0.000001', '-0.000001'],
    ['123456789012345.123456', '123456789012345.123456'],
  ])('numeric string %j is stored as typed after trimming: %j', (n, expected) => {
    expect(create({ x: 'a', n })).toEqual({ ok: true, values: { b: false, x: 'a', n: expected } });
  });
  test.each(['', '   '])('blank number string %j is null', (n) => {
    expect(create({ x: 'a', n })).toEqual({ ok: true, values: { b: false, x: 'a', n: null } });
  });
});

describe('blank values', () => {
  test.each(['', '  '])('blank %j is null for date and choice', (v) => {
    expect(create({ x: 'a', d: v, c: v })).toEqual({ ok: true, values: { b: false, x: 'a', d: null, c: null } });
  });
  test('null is accepted for non-required fields', () => {
    expect(create({ x: 'a', n: null, d: null, c: null })).toEqual({ ok: true, values: { b: false, x: 'a', n: null, d: null, c: null } });
  });
  test('blank required number, date and choice count as missing', () => {
    const req = [F('n', 'number', { required: true }), F('d', 'date', { required: true }), F('c', 'choice', { required: true, options: ['A'] })];
    expect(validateRecordInput(req, { n: ' ', d: '', c: '  ' }, 'create', new Set())).toEqual({
      ok: false,
      fields: { n: 'This field is required', d: 'This field is required', c: 'This field is required' },
    });
  });
});

describe('text', () => {
  test('is stored exactly as typed, without trimming', () => {
    expect(create({ x: '  hi  ' })).toEqual({ ok: true, values: { b: false, x: '  hi  ' } });
  });
  test('spaces only does not satisfy a required text field', () => {
    expect(create({ x: '   ' })).toEqual({ ok: false, fields: { x: 'This field is required' } });
    expect(update({ x: ' \t\n ' })).toEqual({ ok: false, fields: { x: 'This field is required' } });
  });
  test('spaces only in a text field that is not required is stored exactly as typed', () => {
    const notes = [F('t', 'text')];
    expect(validateRecordInput(notes, { t: '   ' }, 'create', new Set())).toEqual({ ok: true, values: { t: '   ' } });
    expect(validateRecordInput(notes, { t: ' a ' }, 'update', new Set())).toEqual({ ok: true, values: { t: ' a ' } });
  });
  test('10,000 characters is accepted and 10,001 is refused', () => {
    expect(create({ x: 'a'.repeat(10000) })).toEqual({ ok: true, values: { b: false, x: 'a'.repeat(10000) } });
    expect(create({ x: 'a'.repeat(10001) })).toEqual({ ok: false, fields: { x: 'Keep this under 10,000 characters' } });
  });
  test('the limit counts JavaScript string length, not code points', () => {
    expect(create({ x: '😀'.repeat(5000) })).toEqual({ ok: true, values: { b: false, x: '😀'.repeat(5000) } });
    expect(create({ x: '😀'.repeat(5001) })).toEqual({ ok: false, fields: { x: 'Keep this under 10,000 characters' } });
  });
  test('text containing a NUL character is refused', () => {
    expect(create({ x: 'a\u0000b' })).toEqual({ ok: false, fields: { x: 'Enter text' } });
  });
  test.each([5, true, {}, []])('non-string %j is refused', (x) => {
    expect(create({ x })).toEqual({ ok: false, fields: { x: 'Enter text' } });
  });
});

describe('dates', () => {
  test.each(['2024-02-29', '2000-02-29', '2026-12-31', '0001-01-01'])('%s is accepted', (d) => {
    expect(create({ x: 'a', d })).toEqual({ ok: true, values: { b: false, x: 'a', d } });
  });
  test.each(['0000-01-01', '0000-02-29', '2023-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-01-00', '2026-1-1', ' 2026-01-01', '2026-01-01T00:00', 20260101])('%j is refused', (d) => {
    expect(create({ x: 'a', d })).toEqual({ ok: false, fields: { d: 'Enter a real date' } });
  });
});

describe('checkbox and choice', () => {
  test('missing checkbox is stored as false on create', () => {
    expect(create({ x: 'a' })).toEqual({ ok: true, values: { x: 'a', b: false } });
  });
  test('null checkbox becomes false on create and update', () => {
    expect(create({ x: 'a', b: null })).toEqual({ ok: true, values: { x: 'a', b: false } });
    expect(update({ b: null })).toEqual({ ok: true, values: { b: false } });
  });
  test('missing checkbox is not added on update', () => {
    expect(update({})).toEqual({ ok: true, values: {} });
  });
  test('a required checkbox accepts null and a missing key', () => {
    const req = [F('b', 'checkbox', { required: true })];
    expect(validateRecordInput(req, {}, 'create', new Set())).toEqual({ ok: true, values: { b: false } });
    expect(validateRecordInput(req, { b: null }, 'create', new Set())).toEqual({ ok: true, values: { b: false } });
  });
  test.each(['Active', 'Sold'])('choice %s is accepted', (c) => {
    expect(create({ x: 'a', c })).toEqual({ ok: true, values: { b: false, x: 'a', c } });
  });
  test('choice with a padded value is refused', () => {
    expect(create({ x: 'a', c: ' Sold' })).toEqual({ ok: false, fields: { c: 'Pick one of the listed choices' } });
  });
  test('non-string choice is refused', () => {
    expect(create({ x: 'a', c: 1 })).toEqual({ ok: false, fields: { c: 'Pick one of the listed choices' } });
  });
});

describe('undefined values', () => {
  test('undefined is treated like a missing key on create', () => {
    expect(create({ x: undefined })).toEqual({ ok: false, fields: { x: 'This field is required' } });
    expect(create({ x: 'a', n: undefined, b: undefined })).toEqual({ ok: true, values: { x: 'a', b: false } });
  });
  test('undefined is skipped on update', () => {
    expect(update({ x: undefined, n: 3 })).toEqual({ ok: true, values: { n: '3' } });
  });
});

describe('unknown and read-only keys', () => {
  test('unknown field is reported on update too', () => {
    expect(update({ zz: 1 })).toEqual({ ok: false, fields: { zz: 'Unknown field' } });
  });
  test('inherited property names are unknown', () => {
    expect(create({ x: 'a', constructor: 1, toString: 1 })).toEqual({
      ok: false, fields: { constructor: 'Unknown field', toString: 'Unknown field' },
    });
  });
  test('unknown wins when the key is also read-only', () => {
    expect(update({ zz: 1 }, ['zz'])).toEqual({ ok: false, fields: { zz: 'Unknown field' } });
  });
  test('read-only wins over an invalid value', () => {
    expect(update({ n: 'abc' }, ['n'])).toEqual({ ok: false, fields: { n: "You can't change this field" } });
  });
  test('read-only wins over required', () => {
    expect(update({ x: null }, ['x'])).toEqual({ ok: false, fields: { x: "You can't change this field" } });
  });
  test('read-only wins even when the value is valid, on create', () => {
    expect(create({ x: 'a', n: 5 }, ['n'])).toEqual({ ok: false, fields: { n: "You can't change this field" } });
  });
  test('all problems are reported together', () => {
    expect(create({ n: 'abc', zz: 1, d: '2026-01-01' }, ['d'])).toEqual({
      ok: false,
      fields: { x: 'This field is required', n: 'Enter a number', zz: 'Unknown field', d: "You can't change this field" },
    });
  });
});

const linkFields = [F('x', 'text', { required: true }), F('l', 'link', { config: { kind: 'link', targetTableId: 't2' } }),
  F('r', 'link', { required: true, config: { kind: 'link', targetTableId: 't2' } }),
  F('k', 'lookup', { config: { kind: 'lookup', linkFieldId: 'l', targetFieldId: 'n2' } }),
  F('u', 'rollup', { config: { kind: 'rollup', childTableId: 't3', linkFieldId: 'z', fn: 'count', targetFieldId: null } })];
test.each([
  [{ l: 12 }], [{ l: '0' }], [{ l: '-3' }], [{ l: 'abc' }], [{ l: '1.5' }], [{ l: '9223372036854775808' }], [{ l: { id: '3', label: 'x' } }],
])('link values that are not a record id are refused: %j', (input) => {
  expect(validateRecordInput(linkFields, input, 'update', new Set())).toEqual({ ok: false, fields: { l: 'Pick a record from the list' } });
});
test('a link takes a record id as text, and blank clears it', () => {
  expect(validateRecordInput(linkFields, { l: '12', r: '9223372036854775807' }, 'update', new Set()))
    .toEqual({ ok: true, values: { l: '12', r: '9223372036854775807' } });
  expect(validateRecordInput(linkFields, { l: '' }, 'update', new Set())).toEqual({ ok: true, values: { l: null } });
});
test('a person field takes a person\'s id, in any capitals, or nothing', () => {
  const person = F('p', 'user');
  const PICK = 'Pick a person from the list';
  expect([checkValue(person, ''), checkValue(person, '0B9D2C3E-4F5A-4B6C-8D7E-9F0A1B2C3D4E'), checkValue(person, 'x'), checkValue(person, 7)])
    .toEqual([{ value: null }, { value: '0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e' }, { error: PICK }, { error: PICK }]);
});
test('a required link must be given on create', () => {
  expect(validateRecordInput(linkFields, { x: 'a' }, 'create', new Set())).toEqual({ ok: false, fields: { r: 'This field is required' } });
});
test('calculated fields are refused even when null or read-only', () => {
  expect(validateRecordInput(linkFields, { x: 'a', r: '1', k: 'x', u: null }, 'create', new Set(['k'])))
    .toEqual({ ok: false, fields: { k: 'This field is calculated', u: 'This field is calculated' } });
});

test('a formula is calculated: any value for it is refused', () => {
  const fields = [F('x', 'text'), F('t', 'formula', { config: { kind: 'formula', ast: { k: 'num', v: '1' }, resultType: 'number', expression: '1' } })];
  expect(validateRecordInput(fields, { x: 'a', t: null }, 'create', new Set())).toEqual({ ok: false, fields: { t: 'This field is calculated' } });
  expect(validateRecordInput(fields, { x: 'a' }, 'create', new Set())).toEqual({ ok: true, values: { x: 'a' } });
});

test('isMissingInput is the one rule for Required: nothing, null, blank text and a blank pick are missing', () => {
  const text = F('t', 'text');
  const num = F('n', 'number');
  const check = F('c', 'checkbox');
  expect([undefined, null, '', '   '].map((v) => isMissingInput(text, v))).toEqual([true, true, true, true]);
  expect([isMissingInput(text, 'x'), isMissingInput(num, 0), isMissingInput(num, ' '), isMissingInput(check, false)]).toEqual([false, false, true, false]);
  expect([isMissingInput(F('l', 'link'), ''), isMissingInput(F('l', 'link'), '7')]).toEqual([true, false]);
});

test('a list of file ids is a value of its own: a list, of ids, at most 20, each once', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  expect(checkFileIds([A, B.toUpperCase(), A])).toEqual({ ids: [A, B] });
  expect(checkFileIds([])).toEqual({ ids: [] });
  expect([checkFileIds('x'), checkFileIds({ 0: A }), checkFileIds(undefined)]).toEqual(Array(3).fill({ error: 'Give the files as a list' }));
  expect([checkFileIds([A, 'ticket.jpg']), checkFileIds([7]), checkFileIds([null])])
    .toEqual(Array(3).fill({ error: 'That file is no longer available. Add it again.' }));
  const many = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  expect(checkFileIds(many(20))).toEqual({ ids: many(20) });
  expect(checkFileIds(many(21))).toEqual({ error: 'A field can hold up to 20 files' });
  const photos = F('p', 'attachment');
  const needed = F('q', 'attachment', { required: true });
  expect(validateRecordInput([photos], { p: [A] }, 'create', new Set())).toEqual({ ok: true, values: {}, files: { p: [A] } });
  expect(validateRecordInput([photos], { p: null }, 'update', new Set())).toEqual({ ok: true, values: {}, files: { p: [] } });
  expect(validateRecordInput([photos], {}, 'create', new Set())).toEqual({ ok: true, values: {} });
  expect(validateRecordInput([photos], { p: [A] }, 'update', new Set(['p']))).toEqual({ ok: false, fields: { p: "You can't change this field" } });
  expect(validateRecordInput([needed], {}, 'create', new Set())).toEqual({ ok: false, fields: { q: 'This field is required' } });
  expect(validateRecordInput([needed], { q: [] }, 'update', new Set())).toEqual({ ok: false, fields: { q: 'This field is required' } });
  expect(validateRecordInput([needed], {}, 'update', new Set())).toEqual({ ok: true, values: {} });
  expect([isMissingInput(photos, []), isMissingInput(photos, [A]), isMissingInput(photos, null), isMissingInput(photos, undefined)])
    .toEqual([true, false, true, true]);
});

test('an attachment field is checked beside the other fields, and a calculated field is still refused', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const both = [F('x', 'text'), F('p', 'attachment'), F('f', 'formula')];
  expect(validateRecordInput(both, { x: 'a', p: [A] }, 'update', new Set())).toEqual({ ok: true, values: { x: 'a' }, files: { p: [A] } });
  expect(validateRecordInput(both, { x: 7, p: 'x', f: 1 }, 'create', new Set()))
    .toEqual({ ok: false, fields: { x: 'Enter text', p: 'Give the files as a list', f: 'This field is calculated' } });
  // A required attachment field sent with something that is not a list is told what is wrong, not that it is required.
  expect(validateRecordInput([F('q', 'attachment', { required: true })], { q: 'x' }, 'create', new Set()))
    .toEqual({ ok: false, fields: { q: 'Give the files as a list' } });
  expect(isMissingInput(F('p', 'attachment'), 'x')).toBe(false);
});
