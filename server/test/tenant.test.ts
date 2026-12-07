import { trackHarnesses } from './harness.js';
import { withTransaction } from '../src/db.js';
import {
  schemaName, tableName, columnName, quoteIdent, qualified, linkConstraintName, linkIndexName, labelAlias, fieldIdFromConstraint,
  formulaAlias, formulaStepAlias, userIndexName,
} from '../src/tenant/names.js';
import { createTenantSchema } from '../src/tenant/schema.js';

const makeHarness = trackHarnesses();
const id = '0b9d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';

test('names are built from ids only', () => {
  expect(schemaName(id)).toBe('acct_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(tableName(id)).toBe('t_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(columnName(id)).toBe('f_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(() => tableName('x"; drop schema core; --')).toThrow('not a uuid');
  expect(() => quoteIdent('Robert"); drop')).toThrow();
  expect(quoteIdent('t_abc')).toBe('"t_abc"');
});

test('formula subquery aliases come from the field id', () => {
  expect(formulaAlias(id)).toBe('x_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(() => formulaAlias('x"; drop')).toThrow('not a uuid');
});

test('the steps of a long formula are named from the field id and a whole step number', () => {
  expect(formulaStepAlias(id, 3)).toBe('x_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e_3');
  expect(quoteIdent(formulaStepAlias(id, 9999))).toBe('"x_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e_9999"');
  for (const bad of [-1, 1.5, Number.NaN, Infinity]) expect(() => formulaStepAlias(id, bad)).toThrow('not a step number');
  expect(() => formulaStepAlias('x"; drop', 1)).toThrow('not a uuid');
});

test('upper-case ids are lower-cased and non-canonical forms are rejected', () => {
  expect(schemaName(id.toUpperCase())).toBe('acct_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(() => schemaName('0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toThrow('not a uuid');
  expect(() => schemaName(`${id}\n`)).toThrow('not a uuid');
  expect(() => columnName(`{${id}}`)).toThrow('not a uuid');
  expect(() => columnName(undefined as unknown as string)).toThrow('not a uuid');
});

test('qualified joins quoted schema and table names', () => {
  const t = '11111111-2222-4333-8444-555555555555';
  expect(qualified(id, t)).toBe('"acct_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e"."t_11111111222243338444555555555555"');
});

test('createTenantSchema makes an empty schema', async () => {
  const h = await makeHarness();
  await withTransaction(h.pool, c => createTenantSchema(c, id));
  const { rowCount } = await h.pool.query(
    `select 1 from information_schema.schemata where schema_name = $1`, [schemaName(id)]);
  expect(rowCount).toBe(1);
});

test('a person field\'s index is named from its id', () => {
  expect(userIndexName(id.toUpperCase())).toBe('ui_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(() => userIndexName('x"; drop')).toThrow('not a uuid');
});

test('link constraint, index and label alias names come from the field id', () => {
  expect(linkConstraintName(id)).toBe('k_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(linkIndexName(id)).toBe('i_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(labelAlias(id)).toBe('l_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(fieldIdFromConstraint('k_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toBe(id);
  expect(fieldIdFromConstraint('t_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e')).toBeNull();
  expect(fieldIdFromConstraint('k_xyz')).toBeNull();
  expect(fieldIdFromConstraint(undefined)).toBeNull();
  expect(() => linkConstraintName('x"; drop')).toThrow('not a uuid');
});
