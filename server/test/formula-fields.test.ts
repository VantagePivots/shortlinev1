import type { FieldDef, FormulaConfig } from '@shortline/shared';
import { addField, createTable, getTable, listTables, renameTable, updateField } from '../src/schema/service.js';
import { validateName } from '../src/lib/common.js';
import { schemaName, tableName } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildShop, type Shop } from './shop.js';

const makeHarness = trackHarnesses();
const formula = (s: Shop, tableId: string, name: string, expression: unknown, extra: object = {}) =>
  addField(s.h.pool, s.ctx, tableId, { name, type: 'formula', config: { expression }, ...extra } as Parameters<typeof addField>[3]);
const refused = (p: Promise<unknown>, key: string, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [key]: message } });
const columnsOf = async (s: Shop, tableId: string) => (await s.h.pool.query(
  'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by 1',
  [schemaName(s.ctx.accountId), tableName(tableId)])).rows.map((r) => r.column_name as string);
const configOf = async (s: Shop, tableId: string, id: string) =>
  (await getTable(s.h.pool, tableId))!.fields.find((f: FieldDef) => f.id === id)!.config as FormulaConfig;

test('a formula field stores its tree and result kind, has no column, and reads back its text', async () => {
  const s = await buildShop(makeHarness);
  const before = await columnsOf(s, s.workOrders.id);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[cost]*2');
  expect(f).toMatchObject({ type: 'formula', required: false, options: null });
  expect(f.config).toEqual({ kind: 'formula', resultType: 'number', expression: '[Cost] * 2',
    ast: { k: 'op', op: '*', a: { k: 'field', id: s.f.cost }, b: { k: 'num', v: '2' } } });
  expect(await columnsOf(s, s.workOrders.id)).toEqual(before);
  const stored = (await s.h.pool.query('select config from core.fields where id = $1', [f.id])).rows[0].config;
  expect(stored).toEqual({ kind: 'formula', resultType: 'number', ast: (f.config as FormulaConfig).ast });
  expect(await configOf(s, s.workOrders.id, f.id)).toEqual(f.config);
  const listed = (await listTables(s.h.pool, s.ctx.appId)).find((t) => t.id === s.workOrders.id)!;
  expect(listed.fields.find((x) => x.id === f.id)!.config).toEqual(f.config);
});

test('problems come back under expression with their position, and nothing is added', async () => {
  const s = await buildShop(makeHarness);
  const wo = s.workOrders.id;
  await refused(formula(s, wo, 'X', '[Hrs] * 2'), 'expression', 'There is no field named "Hrs" (at character 1)');
  await refused(formula(s, wo, 'X', '[Title] * 2'), 'expression', '"Title" is text, so it can\'t be multiplied (at character 1)');
  await refused(formula(s, wo, 'X', '[Equipment] & ""'), 'expression',
    '"Equipment" links to another table, so a formula can\'t use it. Add a lookup field and use that (at character 1)');
  await refused(formula(s, wo, 'X', ''), 'expression', 'Write a formula (at character 1)');
  await refused(formula(s, wo, 'X', 42), 'expression', 'Write a formula');
  await refused(addField(s.h.pool, s.ctx, wo, { name: 'X', type: 'formula' }), 'expression', 'Write a formula');
  await refused(formula(s, wo, 'X', '[Cost]', { required: true }), 'required', "A calculated field can't be required");
  await refused(formula(s, s.equipment.id, 'X', '[Cost] * 2'), 'expression', 'There is no field named "Cost" (at character 1)');
  await refused(addField(s.h.pool, s.ctx, wo, { name: 'N', type: 'text', config: { expression: '1' } }),
    'config', 'Only link, lookup, rollup and formula fields have settings');
  expect((await getTable(s.h.pool, wo))!.fields).toHaveLength(5);
});

test('a formula that is too long is refused before it is read', async () => {
  const s = await buildShop(makeHarness);
  await refused(formula(s, s.workOrders.id, 'X', `[Cost]${' '.repeat(2000)}`), 'expression',
    'Keep the formula under 1,000 characters (at character 1001)');
  await refused(formula(s, s.workOrders.id, 'X', '['.repeat(2_000_000)), 'expression',
    'Keep the formula under 1,000 characters (at character 1001)');
});

test('names are matched ignoring case and surrounding spaces', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Twice', '[ COST ] + [cost]');
  expect((f.config as FormulaConfig).expression).toBe('[Cost] + [Cost]');
});

test('lookups, rollups and other formulas can be used, and the result kind follows them', async () => {
  const s = await buildShop(makeHarness);
  const kind = async (tableId: string, name: string, text: string) => ((await formula(s, tableId, name, text)).config as FormulaConfig).resultType;
  expect(await kind(s.workOrders.id, 'Serial text', 'upper([Serial number])')).toBe('text');
  expect(await kind(s.workOrders.id, 'Due', '[Opened] + 30')).toBe('date');
  expect(await kind(s.workOrders.id, 'Late', '[due] < today()')).toBe('checkbox');
  expect(await kind(s.equipment.id, 'Per order', 'if([Work orders] > 0, [Total cost] / [Work orders], 0)')).toBe('number');
  expect(await kind(s.equipment.id, 'Since', 'today() - [Last opened]')).toBe('number');
});

test('renaming a field it uses changes the formula text and nothing else', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await updateField(s.h.pool, s.ctx, s.f.cost, { name: 'Cost [usd] "net"' });
  const after = await configOf(s, s.workOrders.id, f.id);
  expect(after.expression).toBe('[Cost [usd]] "net"] * 2');
  expect(after.ast).toEqual((f.config as FormulaConfig).ast);
  expect(((await formula(s, s.workOrders.id, 'Again', after.expression)).config as FormulaConfig).ast).toEqual(after.ast);
});

test('changing a formula field itself returns its text', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  const renamed = await updateField(s.h.pool, s.ctx, f.id, { name: 'Twice cost' });
  expect(renamed).toMatchObject({ name: 'Twice cost', config: { expression: '[Cost] * 2' } });
});

test('a formula is never written', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await s.reload();
  for (const value of [5, null, '5']) {
    await expect(s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [f.id]: value }))
      .rejects.toMatchObject({ code: 'invalid', fields: { [f.id]: 'This field is calculated' } });
  }
});

test('records of a table with a formula still read, without the formula in values', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await s.reload();
  const made = await s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Fix', [s.f.cost]: 4 });
  expect(made.values).not.toHaveProperty(f.id);
  const page = await s.store.list(s.ctx, s.workOrders, {});
  expect(page.items[0]!.values).toMatchObject({ [s.f.cost]: 4 });
  expect(page.items[0]!.values).not.toHaveProperty(f.id);
});

test('damaged formula settings load as no settings instead of failing', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await s.h.pool.query(`update core.fields set config = '{"kind":"formula","ast":{"k":"num","v":"1e9"},"resultType":"number"}' where id = $1`, [f.id]);
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields.find((x) => x.id === f.id)!.config).toBeNull();
  const listed = (await listTables(s.h.pool, s.ctx.appId)).find((t) => t.id === s.workOrders.id)!;
  expect(listed.fields.find((x) => x.id === f.id)!.config).toBeNull();
  expect(listed.fields).toHaveLength(6);
});

test('a field or table name with a control character is refused', async () => {
  const s = await buildShop(makeHarness);
  for (const bad of ['a\tb', 'a\nb', 'a\u0000b', 'a\u0085b']) {
    await refused(addField(s.h.pool, s.ctx, s.workOrders.id, { name: bad, type: 'text' }), 'name',
      "Field name contains a character that can't be used");
    await refused(createTable(s.h.pool, s.ctx, bad), 'name', "Table name contains a character that can't be used");
    await refused(updateField(s.h.pool, s.ctx, s.f.cost, { name: bad }), 'name', "Field name contains a character that can't be used");
    await refused(renameTable(s.h.pool, s.ctx, s.workOrders.id, bad), 'name', "Table name contains a character that can't be used");
    expect(() => validateName(bad, 'Field')).toThrow();
  }
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields).toHaveLength(5);
});
