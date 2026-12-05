import type { FormulaConfig } from '@shortline/shared';
import { addField, createTable, deleteField, getTable, setLabelField, updateField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildYard, seedYard, type Yard } from './yard.js';

const makeHarness = trackHarnesses();
const edit = (y: Yard, fieldId: string, expression: unknown) => updateField(y.h.pool, y.ctx, fieldId, { config: { expression } });
const refused = (p: Promise<unknown>, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { expression: message } });
const configs = async (y: Yard) => (await y.h.pool.query('select id, config from core.fields order by id')).rows;

/** Work Orders gains A = [Hours] * [Rate], B = [A] * 2, C = [B] + 1. */
async function abc(y: Yard) {
  const a = await y.formula(y.workOrders.id, 'A', '[Hours] * [Rate]');
  const b = await y.formula(y.workOrders.id, 'B', '[A] * 2');
  const c = await y.formula(y.workOrders.id, 'C', '[B] + 1');
  return { a: a.id, b: b.id, c: c.id };
}

test('a formula can be changed, and records read the new value', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const changed = await edit(y, y.f.total, '[hours]*[rate]');
  expect(changed.config).toMatchObject({ kind: 'formula', resultType: 'number', expression: '[Hours] * [Rate]' });
  await y.reload();
  expect((await y.store.get(y.ctx, y.workOrders, s.w1.id)).values[y.f.total]).toBe(200);
});

test('a change in the middle of a chain is refused when it would break what comes after, and nothing changes', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const f = await abc(y);
  const before = await configs(y);
  await refused(edit(y, f.a, '[Hours] & " h"'), 'Other fields depend on this formula and would stop working: Work Orders.B, Work Orders.C');
  await refused(edit(y, f.b, 'text([A])'), 'Other fields depend on this formula and would stop working: Work Orders.C');
  await refused(edit(y, f.b, '[A] > 1'), 'Other fields depend on this formula and would stop working: Work Orders.C');
  expect(await configs(y)).toEqual(before);
  await edit(y, f.b, '[A] * 3');
  await y.reload();
  expect((await y.store.get(y.ctx, y.workOrders, s.w1.id)).values[f.c]).toBe(601);
});

test('a change of kind that a rollup cannot take, or that breaks a formula on another table, is refused', async () => {
  const y = await buildYard(makeHarness);
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await refused(edit(y, y.f.total, '[Hours] & ""'), 'Other fields depend on this formula and would stop working: Equipment.Total spent');
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  await y.formula(y.workOrders.id, 'Late', '[Machine due] < today()');
  await refused(edit(y, y.f.serviceDue, '[Name] & ""'),
    'Other fields depend on this formula and would stop working: Equipment.Overdue, Work Orders.Late');
});

test('a formula something needs simple cannot start using a lookup or rollup', async () => {
  const y = await buildYard(makeHarness);
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  await refused(edit(y, y.f.total, '[Hours] * [Rate] + len([Machine name])'),
    'Other fields depend on this formula and would stop working: Equipment.Total spent');
  await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName);
  await addField(y.h.pool, y.ctx, y.loads.id, { name: 'Deliveries', type: 'rollup',
    config: { childTableId: y.deliveries.id, linkFieldId: y.f.load, fn: 'count', targetFieldId: null } });
  await refused(edit(y, y.f.loadName, 'text([Deliveries])'), 'Other fields depend on this formula and would stop working: Loads record name');
  expect(((await edit(y, y.f.loadName, '[Ticket] & " " & text([Date])')).config as FormulaConfig).expression).toBe('[Ticket] & " " & text([Date])');
});

test('a formula cannot be changed to use itself or something that uses it, or to push a chain past 8', async () => {
  const y = await buildYard(makeHarness);
  const f = await abc(y);
  await refused(edit(y, f.a, '[C] + 1'), '"C" uses this formula, so this formula can\'t use it (at character 1)');
  await refused(edit(y, f.a, '[A] + 1'), "A formula can't use itself (at character 1)");
  let prev = 'C';
  for (const name of ['D', 'E', 'F', 'G', 'H']) { await y.formula(y.workOrders.id, name, `[${prev}] + 1`); prev = name; }
  await y.formula(y.workOrders.id, 'X', '[Hours] + 1');
  await refused(edit(y, f.a, '[X] * [Rate]'), 'Other fields depend on this formula and would stop working: Work Orders.H');
});

test("only a formula's text can change; other settings still can't, and a formula still can't be required", async () => {
  const y = await buildYard(makeHarness);
  await expect(updateField(y.h.pool, y.ctx, y.f.machine, { config: { targetTableId: y.loads.id } }))
    .rejects.toMatchObject({ code: 'invalid', message: "A field's settings can't be changed" });
  await expect(updateField(y.h.pool, y.ctx, y.f.total, { config: 'x' }))
    .rejects.toMatchObject({ fields: { expression: 'Write a formula' } });
  await refused(edit(y, y.f.total, ''), 'Write a formula (at character 1)');
  await expect(updateField(y.h.pool, y.ctx, y.f.total, { required: true }))
    .rejects.toMatchObject({ fields: { required: "A calculated field can't be required" } });
  const renamed = await updateField(y.h.pool, y.ctx, y.f.total, { name: 'Job total', config: { expression: '[Hours] * 2' } });
  expect([renamed.name, (renamed.config as FormulaConfig).expression]).toEqual(['Job total', '[Hours] * 2']);
  expect((await getTable(y.h.pool, y.workOrders.id))!.fields.find((x) => x.id === y.f.total)!.name).toBe('Job total');
});

test('the stored settings after a change are the checked tree and kind, with nothing else from the request', async () => {
  const y = await buildYard(makeHarness);
  await updateField(y.h.pool, y.ctx, y.f.total, { config: { expression: '[Hours] > 2', kind: 'lookup', resultType: 'text', extra: 1 } });
  const { rows } = await y.h.pool.query('select config from core.fields where id = $1', [y.f.total]);
  expect(rows[0].config).toEqual({ kind: 'formula', resultType: 'checkbox',
    ast: { k: 'op', op: '>', a: { k: 'field', id: y.f.hours }, b: { k: 'num', v: '2' } } });
});

test('a field that was already broken before the change does not stop it', async () => {
  const y = await buildYard(makeHarness);
  const f = await abc(y);
  // C claims to give text, which [B] + 1 never does, so C was unusable before any change.
  await y.h.pool.query(`update core.fields set config = jsonb_set(config, '{resultType}', '"text"') where id = $1`, [f.c]);
  expect(((await edit(y, f.b, 'text([A])')).config as FormulaConfig).resultType).toBe('text');
});

test('a change that keeps the kind succeeds in the middle of a wide, deep chain with a rollup over it, quickly', async () => {
  const y = await buildYard(makeHarness);
  let prev = 'Hours';
  const ids: string[] = [];
  for (let n = 1; n <= 7; n++) {
    ids.push((await y.formula(y.workOrders.id, `C${n}`, `[${prev}]${`+[${prev}]*0`.repeat(99)}`)).id);
    prev = `C${n}`;
  }
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Chain total', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: ids[6]! } });
  const started = Date.now();
  await edit(y, ids[3]!, `[C3]${'+[C3]*0'.repeat(99)} + 1`);
  expect(Date.now() - started).toBeLessThan(2000);
  const slow = Date.now();
  await refused(edit(y, ids[3]!, 'text([C3])'),
    'Other fields depend on this formula and would stop working: Equipment.Chain total, Work Orders.C5, Work Orders.C6, Work Orders.C7');
  expect(Date.now() - slow).toBeLessThan(2000);
});

test('a refused change names the tables in the same order as a refused delete of the same formula', async () => {
  const y = await buildYard(makeHarness);
  const workers = await createTable(y.h.pool, y.ctx, 'Workers');
  const crew = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Crew', type: 'link', config: { targetTableId: workers.id } });
  await addField(y.h.pool, y.ctx, workers.id, { name: 'Job total', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: crew.id, fn: 'sum', targetFieldId: y.f.total } });
  await y.formula(y.workOrders.id, 'Double', '[Total] * 2');
  const deleting = await deleteField(y.h.pool, y.ctx, y.f.total).catch((e: Error) => e.message);
  expect(deleting).toBe('Other fields depend on this field: Workers.Job total, Work Orders.Double');
  await refused(edit(y, y.f.total, '[Hours] & ""'),
    'Other fields depend on this formula and would stop working: Workers.Job total, Work Orders.Double');
});
