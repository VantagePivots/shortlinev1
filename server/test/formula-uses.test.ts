import type { FormulaConfig } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { addField, createTable, setLabelField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildYard, seedYard } from './yard.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, key: string, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [key]: message } });

test('a simple formula can name records; one that uses a lookup cannot, nor can a link', async () => {
  const y = await buildYard(makeHarness);
  expect((await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName)).labelFieldId).toBe(y.f.loadName);
  const machineName = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  const job = await y.formula(y.workOrders.id, 'Job', '[Machine name] & " " & [Hours]');
  await refused(setLabelField(y.h.pool, y.ctx, y.workOrders.id, job.id), 'labelFieldId', "This formula uses a lookup or rollup, so it can't name records");
  for (const id of [y.f.machine, machineName.id]) {
    await refused(setLabelField(y.h.pool, y.ctx, y.workOrders.id, id), 'labelFieldId', 'Choose a field of this table that is not a link, lookup or rollup');
  }
  expect((await setLabelField(y.h.pool, y.ctx, y.workOrders.id, y.f.total)).labelFieldId).toBe(y.f.total);
});

test('lookups and rollups can use simple formulas of the right kind', async () => {
  const y = await buildYard(makeHarness);
  const look = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  expect(look.config).toEqual({ kind: 'lookup', linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue });
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine overdue', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.overdue } });
  const rollup = (name: string, fn: string, targetFieldId: string) => addField(y.h.pool, y.ctx, y.equipment.id, { name, type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId } });
  expect((await rollup('Total spent', 'sum', y.f.total)).config).toMatchObject({ fn: 'sum', targetFieldId: y.f.total });
  expect((await rollup('Largest job', 'max', y.f.total)).config).toMatchObject({ fn: 'max', targetFieldId: y.f.total });
  const days = await y.formula(y.workOrders.id, 'Done by', 'today() + [Hours]');
  expect((days.config as FormulaConfig).resultType).toBe('date');
  expect((await rollup('Last done by', 'max', days.id)).config).toMatchObject({ fn: 'max' });
  const label = await y.formula(y.workOrders.id, 'Hours text', '[Hours] & " h"');
  await refused(rollup('Text sum', 'sum', label.id), 'targetFieldId', 'Choose a number field');
  await refused(rollup('Text max', 'max', label.id), 'targetFieldId', 'Choose a number or date field');
  await refused(rollup('Date sum', 'avg', days.id), 'targetFieldId', 'Choose a number field');
});

test('a formula that uses a lookup or rollup cannot be shown or totalled elsewhere', async () => {
  const y = await buildYard(makeHarness);
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Jobs', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'count', targetFieldId: null } });
  const busy = await y.formula(y.equipment.id, 'Busy', '[Jobs] > 3');
  await refused(addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine busy', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: busy.id } }), 'targetFieldId', "This formula uses a lookup or rollup, so it can't be used here");
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  const size = await y.formula(y.workOrders.id, 'Name length', 'len([Machine name])');
  await refused(addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Longest', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'max', targetFieldId: size.id } }),
    'targetFieldId', "This formula uses a lookup or rollup, so it can't be used here");
});

test('a formula target is judged by the kind it works out to now, not the kind stored with it', async () => {
  const y = await buildYard(makeHarness);
  const rollup = (name: string, fn: string, targetFieldId: string) => addField(y.h.pool, y.ctx, y.equipment.id, { name, type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId } });
  const stored = async (id: string, resultType: string) => {
    await y.h.pool.query(`update core.fields set config = jsonb_set(config, '{resultType}', to_jsonb($2::text)) where id = $1`, [id, resultType]);
  };
  await stored(y.f.total, 'text');
  expect((await rollup('Total spent', 'sum', y.f.total)).config).toMatchObject({ fn: 'sum', targetFieldId: y.f.total });
  const label = await y.formula(y.workOrders.id, 'Hours text', '[Hours] & " h"');
  await stored(label.id, 'number');
  await refused(rollup('Text sum', 'sum', label.id), 'targetFieldId', 'Choose a number field');
});

test('a target in another app or account, or one that does not exist, gets the stage 2 message', async () => {
  const y = await buildYard(makeHarness);
  const other = await y.h.signUpVerified(`other-${Date.now()}@example.com`, 'Other Farm');
  const made = await y.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: other.cookie }, payload: { name: 'Else' } });
  const me = { userId: other.userId, email: 'x@example.com', accountId: other.accountId, accountName: 'Other Farm', isOwner: true };
  const ctx = await resolveAppContext(y.h.pool, me, made.json().id as string);
  const table = await createTable(y.h.pool, ctx, 'Theirs');
  const theirs = await addField(y.h.pool, ctx, table.id, { name: 'Size', type: 'number' });
  const theirFormula = await addField(y.h.pool, ctx, table.id, { name: 'Double', type: 'formula', config: { expression: '[Size] * 2' } });
  const missing = '00000000-0000-4000-8000-000000000000';
  for (const id of [theirs.id, theirFormula.id, missing, 'nope']) {
    await refused(addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine x', type: 'lookup',
      config: { linkFieldId: y.f.machine, targetFieldId: id } }), 'targetFieldId', 'Choose a field in the linked table');
    await refused(addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Sum x', type: 'rollup',
      config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: id } }), 'targetFieldId', 'Choose a number field');
  }
});

test('until reads honour them: a lookup or rollup of a formula is absent and a formula record name falls back', async () => {
  const y = await buildYard(makeHarness);
  const rollup = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  const look = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName);
  await y.reload();
  const { jd, w1, l1 } = await seedYard(y);

  const machines = await y.store.list(y.ctx, y.equipment, { sort: 'id' });
  expect(machines.items.find((r) => r.id === jd.id)!.values).not.toHaveProperty(rollup.id);
  const orders = await y.store.list(y.ctx, y.workOrders, { sort: 'id' });
  expect(orders.items.find((r) => r.id === w1.id)!.values).not.toHaveProperty(look.id);
  expect(orders.items.find((r) => r.id === w1.id)!.values[y.f.total]).toBe(320.75);
  const loads = await y.store.list(y.ctx, y.loads, { sort: 'id' });
  expect(loads.items.find((r) => r.id === l1.id)!.label).toBe('2026-10-01');
});

/** Seven formulas, each using the one before it 100 times (the most that fits in 1,000 characters is a little over 100). */
async function wideChain(y: Awaited<ReturnType<typeof buildYard>>): Promise<string> {
  let prev = 'Hours';
  let id = '';
  for (let n = 1; n <= 7; n++) {
    const text = `[${prev}]${`+[${prev}]*0`.repeat(99)}`;
    expect(text.length).toBeLessThan(1000);
    id = (await y.formula(y.workOrders.id, `C${n}`, text)).id;
    prev = `C${n}`;
  }
  return id;
}

test('a wide, deep chain of formulas is typed once each when a rollup is added over it', async () => {
  const y = await buildYard(makeHarness);
  const last = await wideChain(y);
  const started = Date.now();
  const added = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Chain total', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: last } });
  expect(Date.now() - started).toBeLessThan(2000);
  expect(added.config).toMatchObject({ fn: 'sum', targetFieldId: last });
  const text = await y.formula(y.workOrders.id, 'Ctext', `text([C7]) & "x"`);
  const slow = Date.now();
  await refused(addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Chain text sum', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: text.id } }), 'targetFieldId', 'Choose a number field');
  expect(Date.now() - slow).toBeLessThan(2000);
});

test('the same chain is read through the record store in well under two seconds', async () => {
  const y = await buildYard(makeHarness);
  const last = await wideChain(y);
  for (let n = 1; n <= 5; n++) await y.store.create(y.ctx, y.workOrders, { [y.f.hours]: n });
  const started = Date.now();
  const list = await y.store.list(y.ctx, y.workOrders, { sort: 'id' });
  expect(Date.now() - started).toBeLessThan(2000);
  expect(list.items.map((r) => r.values[last])).toEqual([1, 2, 3, 4, 5]);
});

test('a loop planted in stored settings makes a formula target unusable instead of recursing', async () => {
  const y = await buildYard(makeHarness);
  const a = await y.formula(y.workOrders.id, 'A', '[Hours] + 1');
  const b = await y.formula(y.workOrders.id, 'B', '[A] + 1');
  await y.h.pool.query(`update core.fields set config = jsonb_set(config, '{ast}', $2::jsonb) where id = $1`,
    [a.id, JSON.stringify({ k: 'field', id: b.id })]);
  await refused(addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Loop sum', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: b.id } }),
  'targetFieldId', "This formula uses a lookup or rollup, so it can't be used here");
});

test('sum, smallest and largest over a yes/no formula are refused; a formula that reaches its fields through another is accepted', async () => {
  const y = await buildYard(makeHarness);
  const rollup = (name: string, fn: string, targetFieldId: string) => addField(y.h.pool, y.ctx, y.equipment.id, { name, type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId } });
  const flag = await y.formula(y.workOrders.id, 'Long job', '[Hours] > 2');
  await refused(rollup('Flag sum', 'sum', flag.id), 'targetFieldId', 'Choose a number field');
  await refused(rollup('Flag min', 'min', flag.id), 'targetFieldId', 'Choose a number or date field');
  await refused(rollup('Flag max', 'max', flag.id), 'targetFieldId', 'Choose a number or date field');
  const double = await y.formula(y.workOrders.id, 'Double total', '[Total] * 2');
  expect((await rollup('Double sum', 'sum', double.id)).config).toMatchObject({ fn: 'sum', targetFieldId: double.id });
});
