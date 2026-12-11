import { describe, expect, test } from 'vitest';
import { AUTONUMBER_DEFAULTS, AUTONUMBER_MESSAGES as M, autoNumberExample, checkAutoNumberSettings, formatAutoNumber, readAutoNumberConfig } from '../src/autonumber.js';
import { fieldValueKind } from '../src/filter.js';
import { isCalculatedFieldType, isPlainFieldType, isReadAsPlainFieldType, plainFieldKind } from '../src/formula/fields.js';
import type { FieldDef } from '../src/types.js';

const ok = (raw: unknown) => {
  const r = checkAutoNumberSettings(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.problems));
  return r.settings;
};
const problems = (raw: unknown) => {
  const r = checkAutoNumberSettings(raw);
  if (r.ok) throw new Error('accepted');
  return r.problems;
};

describe('the formatter', () => {
  test('pads with zeros on the left to the least number of digits and never cuts a longer number', () => {
    expect(formatAutoNumber('WO-', 4, 1)).toBe('WO-0001');
    expect(formatAutoNumber('WO-', 4, 9999)).toBe('WO-9999');
    expect(formatAutoNumber('WO-', 4, 10000)).toBe('WO-10000');
    expect(formatAutoNumber('', 1, 7)).toBe('7');
    expect(formatAutoNumber('PO-', 4, 1001)).toBe('PO-1001');
    expect(formatAutoNumber('N ', 10, 9_999_999_999)).toBe('N 9999999999');
    expect(formatAutoNumber('#', 10, 42)).toBe('#0000000042');
  });

  test('the example the designer shows is the next number as it will be given', () => {
    expect(autoNumberExample({ prefix: 'PO-', digits: 4, next: 1001 })).toBe('PO-1001');
    expect(autoNumberExample({ prefix: '', digits: 4, next: 1 })).toBe('0001');
  });
});

describe('the settings check', () => {
  test('nothing sent takes the defaults: no prefix, 4 digits, from 1', () => {
    expect(AUTONUMBER_DEFAULTS).toEqual({ prefix: '', digits: 4, next: 1 });
    for (const raw of [undefined, null, {}, { prefix: null, digits: null, next: null }]) expect(ok(raw)).toEqual({ prefix: '', digits: 4, next: 1 });
  });

  test('the prefix is up to 12 characters of letters, digits, space and - _ . # /', () => {
    for (const prefix of ['', 'PO-', 'WO_', 'A.B#C/D', 'Order 2026-', 'a'.repeat(12), 'Pedido-ñ', ' ']) expect(ok({ prefix }).prefix).toBe(prefix);
    expect(problems({ prefix: 'a'.repeat(13) })).toEqual({ prefix: M.prefixLength });
    for (const prefix of ['PO:', 'PO*', 'a,b', 'a\tb', 'a\nb', 'PO\\', '€', '😀', '(x)', "o'"]) expect(problems({ prefix })).toEqual({ prefix: M.prefixChars });
    for (const prefix of [5, true, ['PO'], {}]) expect(problems({ prefix })).toEqual({ prefix: M.prefixType });
  });

  test('digits are a whole number from 1 to 10', () => {
    for (const digits of [1, 4, 10, '6']) expect(ok({ digits }).digits).toBe(Number(digits));
    for (const digits of [0, -1, 11, 2.5, 'x', '', NaN, Infinity, true, [4], '1e1']) expect(problems({ digits })).toEqual({ digits: M.digits });
  });

  test('the next number is a whole number from 1 to 9,999,999,999', () => {
    for (const next of [1, 1001, 9_999_999_999, '250']) expect(ok({ next }).next).toBe(Number(next));
    for (const next of [0, -5, 10_000_000_000, 1.5, 'x', '', NaN, Infinity, false, '99999999999', '0x10']) expect(problems({ next })).toEqual({ next: M.next });
  });

  test('every problem is told at once, and settings that are not an object are refused', () => {
    expect(problems({ prefix: '!', digits: 0, next: 0 })).toEqual({ prefix: M.prefixChars, digits: M.digits, next: M.next });
    for (const raw of ['PO-', 5, [], true]) expect(problems(raw)).toEqual({ prefix: M.settings });
  });
});

describe('what an Automatic number is to the rest of the product', () => {
  const field = (config: unknown): FieldDef => ({ id: 'f', tableId: 't', name: 'PO no.', type: 'autonumber', required: false, position: 0, options: null, config: config as FieldDef['config'] });

  test('it is given by the server, so it is never written; it reads as text; it is no plain field', () => {
    expect(isCalculatedFieldType('autonumber')).toBe(true);
    expect(isPlainFieldType('autonumber')).toBe(false);
    expect(isReadAsPlainFieldType('autonumber')).toBe(true);
    expect(isReadAsPlainFieldType('link')).toBe(false);
    expect(plainFieldKind('autonumber')).toBe('text');
    expect(fieldValueKind(field(null), { fields: [], tables: new Map() })).toBe('text');
  });

  test('its stored settings are read back with the same check', () => {
    expect(readAutoNumberConfig(field({ kind: 'autonumber', prefix: 'PO-', digits: 4, next: 1001 }))).toEqual({ kind: 'autonumber', prefix: 'PO-', digits: 4, next: 1001 });
    expect(readAutoNumberConfig(field({ kind: 'autonumber', prefix: 'PO:', digits: 4, next: 1 }))).toBeNull();
    expect(readAutoNumberConfig(field(null))).toBeNull();
    expect(readAutoNumberConfig({ type: 'text', config: null })).toBeNull();
  });
});
