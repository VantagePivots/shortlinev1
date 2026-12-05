import { displayText, isCalculated, isSimpleValue, recordNameField, valueKind } from './values';
import { machines, orders } from './fixtures';

const byId = (id: string) => [...orders.fields, ...machines.fields].find((f) => f.id === id)!;

test('records can be named by a simple formula, not by one that uses a lookup', () => {
  expect(recordNameField({ ...orders, labelFieldId: 'f_total' })?.id).toBe('f_total');
  expect(recordNameField({ ...orders, labelFieldId: 'f_job' })?.id).toBe('f_hours');
  expect(recordNameField({ ...machines, labelFieldId: 'f_due' })?.id).toBe('f_due');
  expect(['f_hours', 'f_total', 'f_job', 'f_mname', 'f_machine'].map((id) => isSimpleValue(byId(id), orders))).toEqual([true, true, false, false, false]);
  expect(['f_due', 'f_overdue'].map((id) => isSimpleValue(byId(id), machines))).toEqual([true, true]);
});

test('with no formula chosen, the first plain field names records, never a formula', () => {
  const formulaFirst = { ...machines, fields: machines.fields.map((f) => (f.id === 'f_name6' ? { ...f, position: 9 } : f)) };
  expect(recordNameField(formulaFirst)?.id).toBe('f_last');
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
