import type { AutomationInput } from '@shortline/shared';
import { resolveAppContext } from '../src/access/context.js';
import { createAutomation, deleteAutomation } from '../src/automations/service.js';
import { addField, createTable, deleteField, deleteTable } from '../src/schema/service.js';
import { addNet, buildFarm, closeDone, none, overdue } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test('a field an automation names in any of its parts cannot be deleted, and the refusal names the automations in the app\'s order', async () => {
  const m = await buildFarm(makeHarness);
  await m.automate(m.loads, 'Add net', addNet(m));
  await m.automate(m.orders, 'Close finished', closeDone(m));
  const toForeman: AutomationInput['actions'] = [{ id: '', kind: 'email', to: [{ kind: 'field', fieldId: m.f.foreman }], subject: 'Overdue: {Title}', body: 'Machine: {Machine}\nDue: {Due}' }];
  await m.automate(m.orders, 'Overdue', { ...overdue(m), actions: toForeman });
  await m.automate(m.orders, 'Due soon', { ...overdue(m), trigger: { kind: 'date', fieldId: m.f.due, days: -2, at: '06:00' } });
  await m.automate(m.orders, 'Due watched', { trigger: { kind: 'changed', fieldIds: [m.f.due] }, actions: closeDone(m).actions.slice(0, 1) });
  // (Hours, Gross and Tare are left out: a formula uses each, and that refusal comes first, as before.)
  const blocked: [string, string][] = [
    [m.f.unit, 'Add net'],                                       // the link an action follows
    [m.f.inventory, 'Add net'],                                  // a field of another table an action sets
    [m.f.net, 'Add net'],                                        // the field an amount comes from
    [m.f.status, 'Close finished, Overdue, Due soon'],           // a condition's field
    [m.f.closedOn, 'Close finished, Due watched'],               // a field an action sets
    [m.f.hMachine, 'Close finished'], [m.f.total, 'Close finished'],   // a copy's target in another table, and a copy's source
    [m.f.machine, 'Close finished, Overdue, Due soon'],          // a copy's source and a placeholder
    [m.f.title, 'Overdue, Due soon'], [m.f.foreman, 'Overdue'],  // a placeholder; the field an address is held in
    [m.f.due, 'Overdue, Due soon, Due watched'],                 // a date trigger's field, and a field a change is watched on
  ];
  for (const [fieldId, names] of blocked) {
    await expect(deleteField(m.h.pool, m.ctx, fieldId), names).rejects.toMatchObject({ code: 'conflict', message: `Automations depend on this field: ${names}` });
  }
  // A field no automation names goes as before.
  await deleteField(m.h.pool, m.ctx, m.f.ticket);
  // A table an automation is tied to, or adds records to, stays; without the automations it goes.
  await expect(deleteTable(m.h.pool, m.ctx, m.history.id)).rejects.toMatchObject({ code: 'conflict', message: 'Automations depend on this table: Close finished' });
  await expect(deleteTable(m.h.pool, m.ctx, m.orders.id)).rejects.toMatchObject({ code: 'conflict',
    message: 'Automations depend on this table: Close finished, Overdue, Due soon, Due watched' });
  for (const { id } of (await m.h.pool.query('select id from core.automations where table_id = $1', [m.orders.id])).rows) await deleteAutomation(m.h.pool, m.ctx, id);
  await deleteTable(m.h.pool, m.ctx, m.history.id);
  await deleteTable(m.h.pool, m.ctx, m.orders.id);
});

test('a save that names a field racing that field\'s delete, 20 times: never an automation naming a field that is gone', async () => {
  const m = await buildFarm(makeHarness);
  for (let round = 0; round < 20; round++) {
    const extra = (await addField(m.h.pool, m.ctx, m.loads.id, { name: `Extra ${round}`, type: 'number' })).id;
    const body = { trigger: { kind: 'changed' as const, fieldIds: [extra] }, actions: addNet(m).actions };
    const [saved, deleted] = await Promise.allSettled([m.automate(m.loads, `Watch ${round}`, body), deleteField(m.h.pool, m.ctx, extra)]);
    const naming = (await m.h.pool.query('select 1 from core.automations where $1::uuid = any(uses_fields)', [extra])).rowCount;
    const exists = (await m.h.pool.query('select 1 from core.fields where id = $1', [extra])).rowCount;
    if (saved.status === 'fulfilled') {
      // The save landed first: the delete was refused, naming it.
      expect([deleted.status, (deleted as PromiseRejectedResult).reason.message, exists, naming]).toEqual(['rejected', `Automations depend on this field: Watch ${round}`, 1, 1]);
    } else {
      expect([deleted.status, saved.reason.code, saved.reason.fields, exists, naming]).toEqual(['fulfilled', 'invalid',
        { 'trigger.fieldIds': 'Choose fields of this table that a person fills in, each once' }, 0, 0]);
    }
  }
});

test('a save of an automation that adds records to a table racing that table\'s delete, 20 times: never an automation writing to a table that is gone', async () => {
  const m = await buildFarm(makeHarness);
  for (let round = 0; round < 20; round++) {
    const extra = await createTable(m.h.pool, m.ctx, `Extra ${round}`);
    const note = (await addField(m.h.pool, m.ctx, extra.id, { name: 'Note', type: 'text' })).id;
    const body = { trigger: { kind: 'added' as const }, actions: [{ id: '', kind: 'add' as const, tableId: extra.id, values: [{ fieldId: note, source: { from: 'fixed' as const, value: 'x' } }] }] };
    const [saved, deleted] = await Promise.allSettled([m.automate(m.orders, `Log ${round}`, body), deleteTable(m.h.pool, m.ctx, extra.id)]);
    const naming = (await m.h.pool.query('select 1 from core.automations where $1::uuid = any(uses_tables)', [extra.id])).rowCount;
    const exists = (await m.h.pool.query('select 1 from core.tables where id = $1', [extra.id])).rowCount;
    if (saved.status === 'fulfilled') {
      expect([deleted.status, (deleted as PromiseRejectedResult).reason.message, exists, naming]).toEqual(['rejected', `Automations depend on this table: Log ${round}`, 1, 1]);
    } else {
      // The check reads the tables, then their fields, in two queries: it can see the table and miss its field, so either refusal is right.
      expect([deleted.status, saved.reason.code, exists, naming]).toEqual(['fulfilled', 'invalid', 0, 0]);
      expect([{ 'actions.0.tableId': 'Choose a table of this app' }, { 'actions.0.values.0': 'Choose a field that can be given a value' }]).toContainEqual(saved.reason.fields);
    }
  }
});

test('a table delete asks only its own app\'s automations whether they depend on it', async () => {
  const m = await buildFarm(makeHarness);
  const shop = (await m.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: m.cookie }, payload: { name: 'Shop' } })).json().id as string;
  const there = await resolveAppContext(m.h.pool, m.me, shop);
  const bench = await createTable(m.h.pool, there, 'Bench');
  const tool = (await addField(m.h.pool, there, bench.id, { name: 'Tool', type: 'text' })).id;
  const theirs = await createAutomation(m.h.pool, m.store, there, bench.id, { name: 'Shop rule', enabled: true, filter: none, trigger: { kind: 'added' },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: tool, source: { from: 'fixed', value: 'x' } }] }] });
  // A row of another app that names this app's table, as no save would write it: it is not this app's to answer for.
  await m.h.pool.query('update core.automations set uses_tables = uses_tables || $2::uuid where id = $1', [theirs.id, m.history.id]);
  await deleteTable(m.h.pool, m.ctx, m.history.id);
  expect((await m.h.pool.query('select 1 from core.tables where id = $1', [m.history.id])).rowCount).toBe(0);
});
