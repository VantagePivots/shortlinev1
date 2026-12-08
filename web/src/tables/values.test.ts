import {
  displayText, filesOf, isCalculated, isFilesValue, isLinkValue, isSimpleValue, nameFieldOf, offersRequired, recordNameField, sameValue, toWire, valueKind,
} from './values';
import type { FieldDef, TableDef } from '@shortline/shared';
import { field, formula, machines, orders } from './fixtures';

const byId = (id: string) => [...orders.fields, ...machines.fields].find((f) => f.id === id)!;

test('records can be named by a simple formula, not by one that uses a lookup', () => {
  expect(recordNameField({ ...orders, labelFieldId: 'f_total' })?.id).toBe('f_total');
  expect(recordNameField({ ...orders, labelFieldId: 'f_job' })?.id).toBe('f_hours');
  expect(recordNameField({ ...machines, labelFieldId: 'f_due' })?.id).toBe('f_due');
  expect(['f_hours', 'f_total', 'f_job', 'f_mname', 'f_machine'].map((id) => isSimpleValue(byId(id), orders))).toEqual([true, true, false, false, false]);
  expect(['f_due', 'f_overdue'].map((id) => isSimpleValue(byId(id), machines))).toEqual([true, true]);
});

test('the field records are named by is the one the server names, or by the shared rule when the table was read without it', () => {
  expect(nameFieldOf({ ...orders, labelFieldId: 'f_job', nameFieldId: null })).toBeNull();
  expect(nameFieldOf({ ...orders, labelFieldId: 'f_job', nameFieldId: 'f_total' })).toBe('f_total');
  expect(nameFieldOf({ ...orders, labelFieldId: 'f_job' })).toBe('f_hours');
});

describe('record name rule', () => {
  const plainName = field('f_pn', 't9', 'Name', 'text', null, 1);
  const simple = formula('f_s', 't9', 'Soon', { k: 'op', op: '+', a: { k: 'field', id: 'f_d' }, b: { k: 'num', v: '1' } }, 'date', '[Day] + 1', 0);
  const day = field('f_d', 't9', 'Day', 'date', null, 2);
  const simple2 = formula('f_s2', 't9', 'Later', { k: 'op', op: '+', a: { k: 'field', id: 'f_d' }, b: { k: 'num', v: '2' } }, 'date', '[Day] + 2', 3);
  const lookupF = field('f_lk', 't9', 'Look', 'lookup', { kind: 'lookup', linkFieldId: 'f_ln', targetFieldId: 'f_x' }, 4);
  const viaLookup = formula('f_nl', 't9', 'Via', { k: 'op', op: '&', a: { k: 'field', id: 'f_lk' }, b: { k: 'str', v: 'x' } }, 'text', '[Look] & "x"', 0);
  const make = (fields: FieldDef[], labelFieldId: string | null): TableDef => ({ id: 't9', appId: 'app1', name: 'T', labelFieldId, fields });

  test('a formula at the lowest position never names records unless chosen; the next plain field does', () => {
    const t = make([simple, plainName, day, simple2], null);
    expect(recordNameField(t)?.id).toBe('f_pn');
    expect(recordNameField(make(t.fields, 'f_gone'))?.id).toBe('f_pn');
  });

  test('a chosen field that is not in the table falls back to the first plain field by position', () => {
    expect(recordNameField(make([plainName, day], 'f_gone'))?.id).toBe('f_pn');
  });

  test('a table of only simple formulas is named by the chosen one, and by nothing when none is chosen', () => {
    const constant = (id: string, position: number) => formula(id, 't9', id, { k: 'num', v: '5' }, 'number', '5', position);
    const only = [constant('f_c1', 0), constant('f_c2', 1)];
    expect(recordNameField(make(only, null))).toBeNull();
    expect(recordNameField(make(only, 'f_c2'))?.id).toBe('f_c2');
  });

  test('a chosen formula that uses a lookup falls back to the first plain field', () => {
    const t = make([viaLookup, plainName, lookupF], 'f_nl');
    expect(recordNameField(t)?.id).toBe('f_pn');
  });
});

test('a formula is calculated, so it is never editable or written', () => {
  expect(['f_total', 'f_mname', 'f_hours', 'f_machine'].map((id) => isCalculated(byId(id)))).toEqual([true, true, false, false]);
});

test('a formula reads as its result kind, and shows Yes/No or nothing for blank', () => {
  expect([valueKind(byId('f_total')), valueKind(byId('f_due')), valueKind(byId('f_overdue')), valueKind(byId('f_hours'))])
    .toEqual(['number', 'date', 'checkbox', 'number']);
  expect([displayText(true, byId('f_overdue')), displayText(false, byId('f_overdue')), displayText(null, byId('f_overdue'))]).toEqual(['Yes', 'No', '']);
  expect(displayText(320.75, byId('f_total'))).toBe('320.75');
});

test('with no usable choice, records are named by the first plain field by position, not by the order the fields are listed in', () => {
  const listedBackwards: TableDef = { ...orders, labelFieldId: null, fields: [...orders.fields].reverse() };
  expect(listedBackwards.fields[0]!.id).not.toBe('f_hours');
  expect(recordNameField(listedBackwards)?.id).toBe('f_hours');
  const shuffled: TableDef = { ...orders, labelFieldId: 'f_job', fields: [orders.fields[3]!, ...orders.fields.slice(0, 3), ...orders.fields.slice(4)] };
  expect(recordNameField(shuffled)?.id).toBe('f_hours');
});

test('a list of files is a value of its own: shown as a count, sent as ids, compared by ids in order', () => {
  const photos = field('f_photos', 't5', 'Photos', 'attachment', null, 9);
  const a = { id: 'file1', name: 'a.jpg', size: 10, contentType: 'image/jpeg', hasThumb: true };
  const b = { ...a, id: 'file2', name: 'b.pdf' };
  expect([isLinkValue([a]), isFilesValue([a]), isFilesValue({ id: '1', label: 'x' }), isFilesValue(null)]).toEqual([false, true, false, false]);
  expect([displayText([], photos), displayText([a], photos), displayText([a, b], photos)]).toEqual(['', '1 file', '2 files']);
  expect([toWire([a, b]), toWire([])]).toEqual([['file1', 'file2'], []]);
  expect([sameValue([a, b], [{ ...a }, { ...b }]), sameValue([a, b], [b, a]), sameValue([a], [a, b]), sameValue([], null), sameValue(null, [a]), sameValue([a], 'file1')])
    .toEqual([true, false, false, true, false, false]);
  expect([filesOf([a]), filesOf(null), filesOf(undefined), filesOf('x')]).toEqual([[a], [], [], []]);
  expect([isCalculated(photos), isSimpleValue(photos, orders), offersRequired('attachment')]).toEqual([false, false, true]);
});

test('a number the server sent and the decimal text a box commits are the same value when the text is the same', () => {
  expect(sameValue(2020, '2020')).toBe(true);
  expect(sameValue('-1.5', -1.5)).toBe(true);
  expect(sameValue(2020, '2021')).toBe(false);
  expect(sameValue(2020, null)).toBe(false);
});
