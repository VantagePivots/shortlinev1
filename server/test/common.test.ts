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
