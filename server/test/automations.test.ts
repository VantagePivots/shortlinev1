import { randomUUID } from 'node:crypto';
import type { AutomationDef, AutomationInput } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { automationContext, resolveAppContext } from '../src/access/context.js';
import { createAutomation, deleteAutomation, listAutomations, readAutomation, reorderAutomations, updateAutomation } from '../src/automations/service.js';
import { deleteApp } from '../src/apps/service.js';
import { addField, createTable, updateField } from '../src/schema/service.js';
import { addNet, buildFarm, closeDone, none, overdue, type Farm } from './farm.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();
const CHANGED = 'Someone else saved this automation while you were changing it.';
const refused = (p: Promise<unknown>, fields: Record<string, string>) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields });
const input = (a: AutomationDef): AutomationInput => ({ name: a.name, enabled: a.enabled, trigger: a.trigger, filter: a.filter, actions: a.actions });
const row = async (m: Farm, id: string) => (await m.h.pool.query('select * from core.automations where id = $1', [id])).rows[0];

test('an automation is made last in its app, read back as it was written, changed from its version, reordered and deleted', async () => {
  const m = await buildFarm(makeHarness);
  const net = await m.automate(m.loads, 'Add net to inventory', addNet(m));
  expect(net).toMatchObject({ appId: m.appId, tableId: m.loads.id, version: 1, name: 'Add net to inventory', enabled: true, offReason: null, trigger: { kind: 'added' }, filter: none });
  // Each action was given an id of its own, which every later save keeps.
  expect(net.actions[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
  // The context it runs under is the app's own, past every role's rules.
  expect(await authorize(automationContext(m.ctx.accountId, m.appId, net.id), 'change', m.loads.id))
    .toEqual({ allowed: true, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null });
  const mail = await m.automate(m.orders, 'Overdue work orders', overdue(m));
  expect(mail.actions[0]).toMatchObject({ subject: 'Overdue: {Title}', body: 'Machine: {Machine}\nDue: {Due}' });
  // Stored by field id: the definition holds no field name, and a renamed field is read back by its new name.
  const stored = await row(m, mail.id);
  expect(stored.definition.actions[0].subject).toEqual([{ t: 'Overdue: ' }, { f: m.f.title }]);
  expect([stored.trigger_kind, stored.uses_tables, [...stored.uses_fields].sort()]).toEqual(['schedule', [m.orders.id], [m.f.title, m.f.machine, m.f.due, m.f.status].sort()]);
  await updateField(m.h.pool, m.ctx, m.f.title, { name: 'Job' });
  expect((await readAutomation(m.h.pool, m.store, m.ctx, mail.id)).automation.actions[0]).toMatchObject({ subject: 'Overdue: {Job}' });

  expect((await listAutomations(m.h.pool, m.ctx)).map((a) => [a.name, a.tableName, a.trigger, a.enabled, a.offReason, a.failedInARow])).toEqual([
    ['Add net to inventory', 'Loads', 'added', true, null, 0], ['Overdue work orders', 'Work Orders', 'schedule', true, null, 0]]);
  const off = await updateAutomation(m.h.pool, m.store, m.ctx, net.id, { ...input(net), name: 'Net to inventory', enabled: false, version: 1 });
  expect([off.version, off.name, off.enabled, off.actions[0]!.id]).toEqual([2, 'Net to inventory', false, net.actions[0]!.id]);
  await expect(updateAutomation(m.h.pool, m.store, m.ctx, net.id, { ...input(net), version: 1 })).rejects.toMatchObject({ code: 'conflict', message: CHANGED });
  for (const version of [undefined, 0, 1.5, '2', null]) await refused(updateAutomation(m.h.pool, m.store, m.ctx, net.id, { ...input(net), version }), { version: CHANGED });
  expect((await reorderAutomations(m.h.pool, m.ctx, { ids: [mail.id, net.id] })).map((a) => a.name)).toEqual(['Overdue work orders', 'Net to inventory']);
  for (const ids of [[net.id], [net.id, net.id], [net.id, mail.id, m.loads.id], 'x', undefined]) {
    await refused(reorderAutomations(m.h.pool, m.ctx, { ids }), { ids: "Give every one of this app's automations, each once" });
  }
  await deleteAutomation(m.h.pool, m.ctx, net.id);
  await expect(readAutomation(m.h.pool, m.store, m.ctx, net.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await listAutomations(m.h.pool, m.ctx)).map((a) => a.name)).toEqual(['Overdue work orders']);
});

test('two saves of one automation from the same version at once, 20 times: one is written, the other is told someone else saved it', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  for (let round = 0; round < 20; round++) {
    const version = round + 1;
    const save = (name: string) => updateAutomation(m.h.pool, m.store, m.ctx, a.id, { ...input(a), name, version });
    const racing = await Promise.allSettled([save(`Net ${round} A`), save(`Net ${round} B`)]);
    expect([round, racing.map((r) => r.status).sort()]).toEqual([round, ['fulfilled', 'rejected']]);
    expect(racing.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'conflict', message: CHANGED } });
    const won = (racing.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<AutomationDef>).value;
    expect([won.version, (await row(m, a.id)).version, (await row(m, a.id)).name]).toEqual([version + 1, version + 1, won.name]);
  }
});

test('saving an automation on again starts its count of failed runs afresh; turning it off by hand forgets why it was off', async () => {
  const m = await buildFarm(makeHarness);
  const a = await m.automate(m.loads, 'Add net', addNet(m));
  await m.h.pool.query(`update core.automations set enabled = false, off_reason = 'failures', failed_in_a_row = 20 where id = $1`, [a.id]);
  const read = (await readAutomation(m.h.pool, m.store, m.ctx, a.id)).automation;
  // Turned off by its failures, its version is as it was: a designer open on it saves over nothing.
  expect([read.enabled, read.offReason, read.version]).toEqual([false, 'failures', 1]);
  expect((await listAutomations(m.h.pool, m.ctx))[0]).toMatchObject({ enabled: false, offReason: 'failures', failedInARow: 20 });
  const on = await updateAutomation(m.h.pool, m.store, m.ctx, a.id, { ...input(read), enabled: true, version: 1 });
  expect([on.enabled, on.offReason, (await row(m, a.id)).failed_in_a_row]).toEqual([true, null, 0]);
});

test('"a record comes to meet the conditions" is refused, under the condition, for one that comes true without a save: a rollup, and Due before today', async () => {
  const m = await buildFarm(makeHarness);
  const gross = (await addField(m.h.pool, m.ctx, m.units.id, { name: 'Total gross', type: 'rollup',
    config: { childTableId: m.loads.id, linkFieldId: m.f.unit, fn: 'sum', targetFieldId: m.f.gross } })).id;
  await m.reload();
  const UNSAVED = 'This can become true without the record being saved, so it would be missed. Use a schedule or a date for it.';
  const reaching = (fieldId: string, op: string, value: unknown) => ({ name: 'Reaches', enabled: true, trigger: { kind: 'reaches' },
    filter: { match: 'all', conditions: [{ fieldId, op, value }] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: m.f.unitName, source: { from: 'fixed', value: 'Full' } }] }] });
  const post = (tableId: string, payload: object) => m.h.app.inject({ method: 'POST', url: `/api/tables/${tableId}/automations`, headers: { cookie: m.cookie }, payload });
  const tons = await post(m.units.id, reaching(gross, 'gte', '100000'));
  expect([tons.statusCode, tons.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { 'filter.0': UNSAVED } } }]);
  const late = await post(m.orders.id, { ...closeDone(m), name: 'Late', enabled: true,
    filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'isNot', value: 'Done' }, { fieldId: m.f.due, op: 'before', value: { period: 'today' } }] } });
  expect([late.statusCode, late.json().error.fields]).toEqual([422, { 'filter.1': UNSAVED }]);
  expect((await m.h.pool.query('select count(*)::int as n from core.automations')).rows[0].n).toBe(0);
  // The same conditions on a schedule are judged when it comes round, and are taken.
  expect((await post(m.orders.id, { ...overdue(m), name: 'Overdue', enabled: true })).statusCode).toBe(201);
});

test('every problem of a save is answered in the page\'s order, from the shared check and the server\'s own lookups alike', async () => {
  const m = await buildFarm(makeHarness);
  const gone = { id: '999999', label: null };
  const setMachine = { id: '', kind: 'update' as const, linkFieldId: null, values: [{ fieldId: m.f.title, source: { from: 'fixed' as const, value: 'x' } },
    { fieldId: m.f.machine, source: { from: 'fixed' as const, value: gone } }] };
  const fromLookups = await m.automate(m.orders, ' ', { trigger: { kind: 'added' }, actions: [setMachine, setMachine],
    filter: { match: 'all', conditions: [{ fieldId: m.f.status, op: 'is', value: 'Open' }, { fieldId: m.f.machine, op: 'is', value: gone }] } }).catch((err: unknown) => err);
  expect(Object.keys((fromLookups as { fields: object }).fields)).toEqual(['name', 'filter.1', 'actions.0.values.1', 'actions.1.values.1']);
  const fromCheck = await createAutomation(m.h.pool, m.store, m.ctx, m.orders.id, { name: ' ', enabled: 'yes', trigger: { kind: 'date', fieldId: m.f.title, days: 1, at: '6' },
    filter: { match: 'all', conditions: [{ fieldId: 'nope', op: 'is', value: 'x' }] }, actions: [{ id: '', kind: 'update', linkFieldId: null, values: [] }, { id: '', kind: 'nothing' }] }).catch((err: unknown) => err);
  expect(Object.keys((fromCheck as { fields: object }).fields)).toEqual(['name', 'enabled', 'trigger.fieldId', 'trigger.at', 'filter.0', 'actions.0.values', 'actions.1']);
});

test('a body that does not fit is refused by place and writes nothing; names are unique in an app ignoring case; an app holds 50', async () => {
  const m = await buildFarm(makeHarness);
  const net = await m.automate(m.loads, 'Add net', addNet(m));
  await expect(m.automate(m.orders, 'ADD NET', closeDone(m))).rejects.toMatchObject({ code: 'conflict', message: 'An automation named "ADD NET" already exists' });
  await refused(m.automate(m.loads, ' ', addNet(m)), { name: "Automation name can't be blank" });
  await refused(createAutomation(m.h.pool, m.store, m.ctx, m.loads.id, { name: 'X', enabled: 'yes', filter: none, ...addNet(m) }), { enabled: 'Choose on or off' });
  await refused(m.automate(m.loads, 'X', { ...addNet(m), trigger: { kind: 'reaches' } }), { filter: 'Add at least one condition: the automation runs when a record comes to meet them' });
  // A typed value is judged as the record store judges a person's, and a typed link must name a record that exists.
  const set = (fieldId: string, value: unknown) => ({ trigger: { kind: 'added' as const },
    actions: [{ id: '', kind: 'update' as const, linkFieldId: null, values: [{ fieldId, source: { from: 'fixed' as const, value: value as string } }] }] });
  await refused(m.automate(m.orders, 'X', set(m.f.machine, { id: '999999' })), { 'actions.0.values.0': 'That record no longer exists' });
  await refused(m.automate(m.orders, 'X', { trigger: { kind: 'added' }, actions: set(m.f.status, 'Open').actions,
    filter: { match: 'all', conditions: [{ fieldId: m.f.machine, op: 'is', value: { id: '999999', label: null } }] } }), { 'filter.0': 'That record no longer exists' });
  // Every problem together, in the page's order: the name, then the conditions, then the actions.
  const all = await m.automate(m.orders, ' ', { trigger: { kind: 'added' }, actions: set(m.f.machine, { id: '999999' }).actions,
    filter: { match: 'all', conditions: [{ fieldId: m.f.machine, op: 'is', value: { id: '999999', label: null } }] } }).catch((err: unknown) => err);
  expect([(all as { code: string }).code, Object.keys((all as { fields: object }).fields)]).toEqual(['invalid', ['name', 'filter.0', 'actions.0.values.0']]);
  const named = await m.automate(m.orders, 'Set machine', set(m.f.machine, { id: m.r.jd.id }));
  expect(named.actions[0]).toMatchObject({ values: [{ fieldId: m.f.machine, source: { from: 'fixed', value: { id: m.r.jd.id, label: 'JD 8245R' } } }] });
  // A person condition names one of the app's people, and is read back with their name; anyone else is refused.
  const assigned = (await addField(m.h.pool, m.ctx, m.orders.id, { name: 'Assigned to', type: 'user' })).id;
  await m.reload();
  await m.h.pool.query(`update core.users set name = 'Pat Calloway' where id = $1`, [m.me.userId]);
  const assignedTo = (id: string) => ({ trigger: { kind: 'added' as const }, actions: set(m.f.status, 'Open').actions,
    filter: { match: 'all' as const, conditions: [{ fieldId: assigned, op: 'is' as const, value: { id, label: null } }] } });
  await refused(m.automate(m.orders, 'X', assignedTo(randomUUID())), { 'filter.0': 'That person is no longer in this app' });
  const mine = await m.automate(m.orders, 'Mine', assignedTo(m.me.userId));
  const pat = { fieldId: assigned, op: 'is', value: { id: m.me.userId, label: 'Pat Calloway' } };
  expect(mine.filter.conditions).toEqual([pat]);
  expect((await readAutomation(m.h.pool, m.store, m.ctx, mine.id)).automation.filter.conditions).toEqual([pat]);
  await deleteAutomation(m.h.pool, m.ctx, mine.id);
  // Another app's table, and another account's, are not tables of this app.
  const otherApp = (await m.h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: m.cookie }, payload: { name: 'Other' } })).json().id as string;
  const otherCtx = await resolveAppContext(m.h.pool, m.me, otherApp);
  const jobs = await createTable(m.h.pool, otherCtx, 'Jobs');
  await refused(m.automate(m.orders, 'X', { trigger: { kind: 'added' }, actions: [{ id: '', kind: 'add', tableId: jobs.id, values: [] }] }), { 'actions.0.tableId': 'Choose a table of this app' });
  await expect(createAutomation(m.h.pool, m.store, m.ctx, jobs.id, { name: 'X', enabled: true, filter: none, ...addNet(m) })).rejects.toMatchObject({ code: 'not_found' });
  await expect(readAutomation(m.h.pool, m.store, otherCtx, net.id)).rejects.toMatchObject({ code: 'not_found' });
  expect((await m.h.pool.query('select name from core.automations order by position')).rows.map((r) => r.name)).toEqual(['Add net', 'Set machine']);
  // The 51st is refused; two creates racing for the 50th place: one gets it.
  for (let n = 3; n <= 49; n++) await m.automate(m.loads, `Rule ${n}`, addNet(m));
  for (let round = 0; round < 20; round++) {
    const racing = await Promise.allSettled([m.automate(m.loads, `Fifty A ${round}`, addNet(m)), m.automate(m.loads, `Fifty B ${round}`, addNet(m))]);
    expect([round, racing.map((r) => r.status).sort()]).toEqual([round, ['fulfilled', 'rejected']]);
    expect(racing.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'invalid', message: 'An app can have up to 50 automations' } });
    expect((await m.h.pool.query('select count(*)::int as n from core.automations where app_id = $1', [m.appId])).rows[0].n).toBe(50);
    // The winner goes, so the next round races for the 50th place again.
    await deleteAutomation(m.h.pool, m.ctx, (racing.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<AutomationDef>).value.id);
  }
  await deleteApp(m.h.pool, m.appId);
  expect((await m.h.pool.query('select 1 from core.automations where app_id = $1', [m.appId])).rowCount).toBe(0);
});
