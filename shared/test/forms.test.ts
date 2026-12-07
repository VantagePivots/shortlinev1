import { expect, test } from 'vitest';
import type { FormFieldInput, TableDef } from '../src/types.js';
import {
  DEFAULT_FORM_ID, DEFAULT_FORM_NAME, NOTHING_TO_FILL, defaultForm, formDesignProblems, formInputs, formShows, isFormInputField, isRequiredOn, todayIn,
} from '../src/forms.js';
import { field, formula, ref } from './scope.js';

const required = <T extends { required: boolean }>(f: T): T => ({ ...f, required: true });
const loads: TableDef = { id: 'lo', appId: 'app', name: 'Loads', labelFieldId: null, fields: [
  field('lo', 'ticket', 'Ticket', 'text', null, 0),
  field('lo', 'date', 'Date', 'date', null, 1),
  required(field('lo', 'unit', 'Farm unit', 'link', { kind: 'link', targetTableId: 'fu' }, 2)),
  required(field('lo', 'truck', 'Truck', 'link', { kind: 'link', targetTableId: 'tr' }, 3)),
  field('lo', 'gross', 'Gross', 'number', null, 4),
  field('lo', 'tare', 'Tare', 'number', null, 5),
  formula('lo', 'net', 'Net weight', { k: 'op', op: '-', a: ref('gross'), b: ref('tare') }, 'number', '[Gross] - [Tare]', 6),
  field('lo', 'wet', 'Wet', 'checkbox', null, 7),
  field('lo', 'status', 'Status', 'choice', null, 8),
  field('lo', 'uname', 'Unit name', 'lookup', { kind: 'lookup', linkFieldId: 'unit', targetFieldId: 'name' }, 9),
] };
const entry = (fieldId: string, extra: Partial<FormFieldInput> = {}): FormFieldInput =>
  ({ fieldId, hidden: false, required: false, default: null, keep: false, ...extra });
const ids = (list: { field: { id: string } }[]) => list.map((x) => x.field.id);

test('the default form is every field a form can take, in field order, required as the table says', () => {
  const form = defaultForm(loads);
  expect([form.id, form.name, form.tableId]).toEqual([DEFAULT_FORM_ID, DEFAULT_FORM_NAME, 'lo']);
  expect(form.fields).toEqual(['ticket', 'date', 'unit', 'truck', 'gross', 'tare', 'wet', 'status'].map((id) =>
    entry(id, { required: id === 'unit' || id === 'truck' })));
  expect(loads.fields.filter(isFormInputField).map((f) => f.id)).toEqual(['ticket', 'date', 'unit', 'truck', 'gross', 'tare', 'wet', 'status']);
});

test('the default form follows field position, not the order the fields are listed in', () => {
  const shuffled: TableDef = { ...loads, fields: [...loads.fields].reverse() };
  expect(defaultForm(shuffled).fields.map((f) => f.fieldId)).toEqual(['ticket', 'date', 'unit', 'truck', 'gross', 'tare', 'wet', 'status']);
});

test('inputs are shown entries and hidden ones whose default was dropped; calculated entries are shown lines', () => {
  const entries = [entry('unit'), entry('net'), entry('date', { hidden: true, default: 'today' }), entry('truck', { hidden: true }),
    entry('gone'), entry('gross'), entry('uname')];
  expect(ids(formInputs(entries, loads))).toEqual(['unit', 'truck', 'gross']);
  expect(ids(formShows(entries, loads))).toEqual(['net', 'uname']);
  const gross = loads.fields.find((f) => f.id === 'gross')!;
  const unit = loads.fields.find((f) => f.id === 'unit')!;
  expect([isRequiredOn(entry('gross'), gross), isRequiredOn(entry('gross', { required: true }), gross), isRequiredOn(entry('unit'), unit)])
    .toEqual([false, true, true]);
});

test('a form must hold the fields the table requires, give hidden fields a default, and only show calculated ones', () => {
  const good = [entry('unit', { keep: true }), entry('truck', { hidden: true, default: '5' }), entry('net'), entry('date', { hidden: true, default: 'today' })];
  expect(formDesignProblems(good, loads)).toEqual({});
  expect(formDesignProblems([entry('ticket')], loads)).toEqual({ fields: 'Fields the table requires must be on the form: Farm unit, Truck' });
  expect(formDesignProblems([entry('unit'), entry('truck'), entry('net', { required: true }), entry('uname', { default: 'x' }),
    entry('gross', { hidden: true }), entry('wet', { hidden: true, default: false })], loads)).toEqual({
    net: 'A calculated field can only be shown',
    uname: 'A calculated field can only be shown',
    gross: 'A field that is not shown needs a default',
  });
});

test('a calculated entry that is hidden or kept is refused, and a number default may be a string or a number', () => {
  expect(formDesignProblems([entry('unit'), entry('truck'), entry('net', { hidden: true }), entry('uname', { keep: true })], loads)).toEqual({
    net: 'A calculated field can only be shown',
    uname: 'A calculated field can only be shown',
  });
  expect(formDesignProblems([entry('unit'), entry('truck'), entry('gross', { hidden: true, default: '30000' }),
    entry('tare', { hidden: true, default: 30000 as unknown as string })], loads)).toEqual({});
});

test('a form needs at least one field that takes a value, shown or filled with a default', () => {
  const noRequired: TableDef = { ...loads, fields: loads.fields.map((f) => ({ ...f, required: false })) };
  expect(NOTHING_TO_FILL).toBe('Put at least one field on the form that takes a value');
  expect(formDesignProblems([], noRequired)).toEqual({ fields: NOTHING_TO_FILL });
  expect(formDesignProblems([entry('net'), entry('uname')], noRequired)).toEqual({ fields: NOTHING_TO_FILL });
  expect(formDesignProblems([entry('gross', { hidden: true })], noRequired))
    .toEqual({ gross: 'A field that is not shown needs a default', fields: NOTHING_TO_FILL });
  expect(formDesignProblems([entry('date', { hidden: true, default: 'today' }), entry('wet', { hidden: true, default: false })], noRequired)).toEqual({});
  expect(formDesignProblems([entry('net'), entry('ticket')], noRequired)).toEqual({});
  // A table that requires fields says which are missing first: putting them on also gives the form a value to take.
  expect(formDesignProblems([], loads)).toEqual({ fields: 'Fields the table requires must be on the form: Farm unit, Truck' });
});

test('todayIn gives the date in the zone at that instant, either side of midnight, and UTC for an unknown zone', () => {
  expect(todayIn('Pacific/Kiritimati', new Date('2026-12-05T09:59:00Z'))).toBe('2026-12-05');
  expect(todayIn('Pacific/Kiritimati', new Date('2026-12-05T10:00:00Z'))).toBe('2026-12-06');
  expect(todayIn('America/Los_Angeles', new Date('2026-12-05T07:59:00Z'))).toBe('2026-12-04');
  expect(todayIn('America/Los_Angeles', new Date('2026-12-05T08:00:00Z'))).toBe('2026-12-05');
  expect(todayIn('Mars/Olympus_Mons', new Date('2026-12-05T23:59:00Z'))).toBe('2026-12-05');
});

test('todayIn handles half-hour zones, daylight-saving changes, the date line and bad zone names without throwing', () => {
  const instant = new Date('2026-12-05T20:00:00Z');
  expect([todayIn('Pacific/Kiritimati', instant), todayIn('Pacific/Pago_Pago', instant), todayIn('UTC', instant)])
    .toEqual(['2026-12-06', '2026-12-05', '2026-12-05']);
  // India is UTC+5:30: midnight there is 18:30 UTC.
  expect(todayIn('Asia/Kolkata', new Date('2026-12-05T18:29:00Z'))).toBe('2026-12-05');
  expect(todayIn('Asia/Kolkata', new Date('2026-12-05T18:30:00Z'))).toBe('2026-12-06');
  // Spring forward 2026-03-08 in Los Angeles (PST to PDT at 10:00 UTC): midnight is 08:00 UTC before, 07:00 UTC after.
  expect(todayIn('America/Los_Angeles', new Date('2026-03-08T07:59:00Z'))).toBe('2026-03-07');
  expect(todayIn('America/Los_Angeles', new Date('2026-03-08T08:00:00Z'))).toBe('2026-03-08');
  expect(todayIn('America/Los_Angeles', new Date('2026-03-09T06:59:00Z'))).toBe('2026-03-08');
  expect(todayIn('America/Los_Angeles', new Date('2026-03-09T07:00:00Z'))).toBe('2026-03-09');
  // Fall back 2026-11-01: midnight on the 2nd is 08:00 UTC.
  expect(todayIn('America/Los_Angeles', new Date('2026-11-02T07:59:00Z'))).toBe('2026-11-01');
  expect(todayIn('America/Los_Angeles', new Date('2026-11-02T08:00:00Z'))).toBe('2026-11-02');
  const odd = ['', ' ', 'not a zone', 'America/', '../etc', 'a'.repeat(500), '\u0000', 'Europe/Londn'];
  for (const zone of odd) expect(todayIn(zone, instant)).toBe('2026-12-05');
  for (const zone of [null, undefined, 5, {}, [], Symbol('x')]) expect(todayIn(zone as unknown as string, instant)).toBe('2026-12-05');
});

test('an attachment field is a form input that can be shown and required, never hidden, kept or given a default', () => {
  const photos = field('lo', 'photos', 'Photos', 'attachment', null, 10);
  const table: TableDef = { ...loads, fields: [...loads.fields, photos] };
  expect(isFormInputField(photos)).toBe(true);
  expect(defaultForm(table).fields.at(-1)).toEqual(entry('photos'));
  const base = [entry('unit'), entry('truck')];
  expect(formDesignProblems([...base, entry('photos', { required: true })], table)).toEqual({});
  expect(ids(formInputs([...base, entry('photos', { required: true })], table))).toEqual(['unit', 'truck', 'photos']);
  for (const extra of [{ hidden: true }, { keep: true }, { default: 'x' }, { hidden: true, default: 'x' }]) {
    expect(formDesignProblems([...base, entry('photos', extra)], table)).toEqual({ photos: "An attachment field can't be hidden, kept or given a default" });
  }
});

test('a person field is a form\'s input; it may be required or kept but not hidden or given a default', () => {
  const who = field('lo', 'who', 'Driver', 'user', null, 10);
  const table: TableDef = { ...loads, fields: [...loads.fields, who] };
  expect(isFormInputField(who)).toBe(true);
  expect(defaultForm(table).fields.at(-1)).toEqual(entry('who'));
  const base = [entry('unit'), entry('truck')];
  expect(formDesignProblems([...base, entry('who', { required: true, keep: true })], table)).toEqual({});
  expect(ids(formInputs([...base, entry('who', { required: true, keep: true })], table))).toEqual(['unit', 'truck', 'who']);
  for (const extra of [{ hidden: true, default: null }, { default: '0b9f6c1e-5d7a-4c1b-9a51-0c2f4d6e8a10' }, { hidden: true, default: '0b9f6c1e-5d7a-4c1b-9a51-0c2f4d6e8a10' }]) {
    expect(formDesignProblems([...base, entry('who', extra)], table)).toEqual({ who: "A person field can't be hidden or given a default" });
  }
});
