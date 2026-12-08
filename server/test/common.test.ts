import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  checkName, fieldColumns, isForeignKeyViolation, isUniqueViolation, isUuid, NUMBER_PATTERN, notFound, toFieldDef, validateName,
} from '../src/lib/common.js';

test('names keep their stage 1 messages', () => {
  expect(checkName('  Crops ', 'Table')).toEqual({ name: 'Crops' });
  expect(checkName('', 'Field')).toEqual({ problem: "Field name can't be blank" });
  expect(checkName('x'.repeat(81), 'App')).toEqual({ problem: 'Keep the name under 80 characters' });
  expect(checkName('a\u0000b', 'Business')).toEqual({ problem: "Business name contains a character that can't be used" });
  expect(() => validateName(42, 'Table')).toThrowError(expect.objectContaining({
    code: 'invalid', message: 'Some fields need attention', fields: { name: "Table name can't be blank" } }));
});
test('a name holding half of a surrogate pair is refused for every kind, in the words a NUL gets; a whole pair is kept', () => {
  for (const kind of ['App', 'Table', 'Field', 'Form', 'Report', 'Business'] as const) {
    for (const bad of ['Shop\ud800', '\udc00Shop', 'Sh\udbffop']) {
      expect(checkName(bad, kind), `${kind} ${JSON.stringify(bad)}`).toEqual({ problem: `${kind} name contains a character that can't be used` });
    }
  }
  expect(checkName('Tractor \ud83d\ude9c', 'Report')).toEqual({ name: 'Tractor \ud83d\ude9c' });
});
test('a name is up to 80 characters, each emoji or accented letter counted once', () => {
  const kinds = ['App', 'Table', 'Field', 'Form', 'Report', 'Business', 'Role', 'Your'] as const;
  for (const kind of kinds) {
    expect(checkName('\u{1F69C}'.repeat(80), kind)).toEqual({ name: '\u{1F69C}'.repeat(80) });
    expect(checkName('\u{1F69C}'.repeat(81), kind)).toEqual({ problem: 'Keep the name under 80 characters' });
    expect(checkName('é'.repeat(80), kind)).toEqual({ name: 'é'.repeat(80) });
  }
});
test('a name that turns its text around, breaks its line or shows nothing is refused in the words of its kind', () => {
  const kinds = ['App', 'Table', 'Field', 'Form', 'Report', 'Business', 'Role'] as const;
  const turning = ['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069', '\u2028', '\u2029'];
  const invisible = ['\u200B', '\u200C', '\u200D', '\u200D\u200D', '\u2060', '\uFEFF', '\u00AD', '\u200B \u00AD\u2060', ' \u200C\t'];
  for (const kind of kinds) {
    for (const c of turning) {
      expect(checkName(`Shop${c}Tractors`, kind), `${kind} ${JSON.stringify(c)}`).toEqual({ problem: `${kind} name contains a character that can't be used` });
    }
    for (const name of invisible) expect(checkName(name, kind), `${kind} ${JSON.stringify(name)}`).toEqual({ problem: `${kind} name can't be blank` });
  }
  // A person may have no name at all, so for them nothing to see, or no text, is a character that can't be used.
  for (const c of turning) expect(checkName(`Dana${c}Reyes`, 'Your')).toEqual({ problem: "Your name contains a character that can't be used" });
  for (const name of invisible) expect(checkName(name, 'Your')).toEqual({ problem: "Your name contains a character that can't be used" });
  for (const raw of [5, true, {}, ['Dana']]) expect(checkName(raw, 'Your')).toEqual({ problem: "Your name contains a character that can't be used" });
  // What joins an emoji, and a soft hyphen or zero-width space inside a name, stay.
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  for (const kind of [...kinds, 'Your'] as const) {
    expect(checkName(`Crew ${family}`, kind)).toEqual({ name: `Crew ${family}` });
    expect(checkName('Re\u00ADpairs\u200B2', kind)).toEqual({ name: 'Re\u00ADpairs\u200B2' });
  }
});
test('uuids, numbers and Postgres error codes', () => {
  expect(isUuid('0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e')).toBe(true);
  expect(isUuid('0B9D2C3E-4F5A-4B6C-8D7E-9F0A1B2C3D4E')).toBe(true);
  expect(isUuid('0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toBe(false);
  expect(isUuid(42)).toBe(false);
  expect(['2019', '-0.5', '123456789012345.123456'].every((s) => NUMBER_PATTERN.test(s))).toBe(true);
  expect(['1e5', '1234567890123456', '1.1234567', ''].some((s) => NUMBER_PATTERN.test(s))).toBe(false);
  expect(isUniqueViolation({ code: '23505' })).toBe(true);
  expect(isForeignKeyViolation({ code: '23503' })).toBe(true);
  expect(isUniqueViolation(null)).toBe(false);
  expect(notFound()).toMatchObject({ code: 'not_found', message: 'Not found' });
});
test('a fields row maps to a FieldDef', () => {
  expect(fieldColumns('f')).toBe('f.id, f.table_id, f.name, f.type, f.required, f.position, f.options, f.config');
  expect(toFieldDef({ id: 'a', table_id: 't', name: 'Year', type: 'number', required: false, position: 2, options: null, config: null }))
    .toEqual({ id: 'a', tableId: 't', name: 'Year', type: 'number', required: false, position: 2, options: null, config: null });
});
test('each helper is defined only in server/src/lib', () => {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.startsWith('lib'));
  const banned = [/'2350[35]'/, /\[0-9a-f\]\{8\}-/, /\\d\{1,15\}/, /new AppError\('not_found', 'Not found'\)/,
    /function (validateName|checkName|isUuid|toFieldDef)\b/, /const (notFound|isUniqueViolation|isForeignKeyViolation|toFieldDef) =/];
  for (const f of files) {
    const text = readFileSync(`${src}/${f}`, 'utf8');
    for (const re of banned) expect(re.test(text), `${f} matches ${re}`).toBe(false);
  }
  expect(readFileSync(`${src}/schema/service.ts`, 'utf8')).not.toContain('../apps/service.js');
});
