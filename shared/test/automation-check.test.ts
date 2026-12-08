// shared/test/automation-check.test.ts
import { expect, test } from 'vitest';
import {
  AUTOMATION_MESSAGES as M, FIXED_TEXT_UNITS, automationPlace, automationUses, checkAutomation, mayNameInTemplate, noSuchField, requiredMissing, requiredUnfillable,
  settableFields, shownAutomation, sourceFits, triggerText, watchableFields,
} from '../src/automations.js';
import type { StoredAutomation } from '../src/automations.js';
import { FIELD_GONE_NAME, FILTER_MESSAGES } from '../src/filter.js';
import type { FieldDef, FormulaNode, TableDef } from '../src/types.js';
import { equipment, field, formula, orders, ref, tables, withFields } from './scope.js';

const table = (id: string, name: string, fields: FieldDef[]): TableDef => ({ id, appId: 'app', name, labelFieldId: null, fields });
const units = table('fu', 'Farm Units', [field('fu', 'uname', 'Name', 'text', null, 0), field('fu', 'inv', 'Inventory', 'number', null, 1)]);
const loads = table('lo', 'Loads', [
  field('lo', 'ticket', 'Ticket', 'text', null, 0), field('lo', 'unit', 'Farm unit', 'link', { kind: 'link', targetTableId: 'fu' }, 1),
  field('lo', 'gross', 'Gross', 'number', null, 2), field('lo', 'tare', 'Tare', 'number', null, 3),
  formula('lo', 'net', 'Net', { k: 'op', op: '-', a: ref('gross'), b: ref('tare') }, 'number', '[Gross] - [Tare]', 4)]);
const history = table('sh', 'Service History', [
  { ...field('sh', 'hm', 'Machine', 'link', { kind: 'link', targetTableId: 'eq' }, 0), required: true },
  field('sh', 'hcost', 'Cost', 'number', null, 1), field('sh', 'hday', 'Day', 'date', null, 2), field('sh', 'hnote', 'Note', 'text', null, 3)]);
const wo = withFields(orders, field('wo', 'closed', 'Closed on', 'date', null, 11), field('wo', 'email', 'Foreman email', 'text', null, 12),
  field('wo', 'photos', 'Photos', 'attachment', null, 13));
const elsewhere: TableDef = { ...units, id: 'xx', appId: 'other', name: 'Elsewhere' };
const all = new Map([...tables, [units.id, units], [loads.id, loads], [history.id, history], [wo.id, wo], [elsewhere.id, elsewhere]]);
const none = { match: 'all', conditions: [] };

// The three automations of this stage, as a person saves them.
const addNet = { trigger: { kind: 'added' }, filter: none,
  actions: [{ id: 'a1', kind: 'update', linkFieldId: 'unit', values: [{ fieldId: 'inv', source: { from: 'increase', fieldId: 'net' } }] }] };
const closeDone = { trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'is', value: 'Done' }] }, actions: [
  { id: 'a1', kind: 'update', linkFieldId: null, values: [{ fieldId: 'closed', source: { from: 'today' } }] },
  { id: 'a2', kind: 'add', tableId: 'sh', values: [{ fieldId: 'hm', source: { from: 'field', fieldId: 'machine' } }, { fieldId: 'hcost', source: { from: 'field', fieldId: 'total' } }] }] };
const overdue = { trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
  filter: { match: 'all', conditions: [{ fieldId: 'opened', op: 'before', value: { period: 'today' } }, { fieldId: 'status', op: 'isNot', value: 'Done' }] },
  actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: ' foreman@example.com ' }], subject: 'Overdue: {Notes}', body: 'Machine: {Equipment}\nOpened: {opened}' }] };

test('the three automations of this stage are sound, and are stored with their templates by field id', () => {
  expect(checkAutomation(addNet, loads, all, 'save')).toEqual({ ok: true, automation: addNet });
  expect(checkAutomation(closeDone, wo, all, 'save')).toEqual({ ok: true, automation: closeDone });
  const stored = checkAutomation(overdue, wo, all, 'save');
  expect(stored).toEqual({ ok: true, automation: { ...overdue, actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'foreman@example.com' }],
    subject: [{ t: 'Overdue: ' }, { f: 'notes' }], body: [{ t: 'Machine: ' }, { f: 'machine' }, { t: '\nOpened: ' }, { f: 'opened' }] }] } });
  if (!stored.ok) throw new Error('the automation was refused');
  // What is stored passes the same check when it runs, and reads back as text with the fields' names now.
  expect(checkAutomation(stored.automation, wo, all, 'run')).toEqual(stored);
  expect(shownAutomation(stored.automation, wo).actions[0]).toMatchObject({ subject: 'Overdue: {Notes}', body: 'Machine: {Equipment}\nOpened: {Opened}' });
  // Only an automation's own keys are stored; an action's id is kept only when it can be one, once.
  const extra = checkAutomation({ ...addNet, colour: 'red', actions: [{ ...addNet.actions[0], id: 'not an id!', note: 'x' }, { ...addNet.actions[0], id: 'a1' }, { ...addNet.actions[0], id: 'a1' }] }, loads, all, 'save');
  expect(extra.ok && [Object.keys(extra.automation), extra.automation.actions.map((a) => [a.id, Object.keys(a)])])
    .toEqual([['trigger', 'filter', 'actions'], [['', ['id', 'kind', 'linkFieldId', 'values']], ['a1', ['id', 'kind', 'linkFieldId', 'values']], ['', ['id', 'kind', 'linkFieldId', 'values']]]]);
});

/** One change to a sound automation, and the one problem it makes. */
type Case = [what: string, body: unknown, on: TableDef, problems: Record<string, string>];
const change = (n: number, patch: object) => ({ ...closeDone, actions: closeDone.actions.map((a, i) => (i === n ? { ...a, ...patch } : a)) });
const setting = (fieldId: string, source: unknown) => change(0, { values: [{ fieldId, source }] });
const mail = (patch: object) => ({ ...overdue, actions: [{ ...overdue.actions[0], ...patch }] });

test('each part that does not fit is refused under its own place', () => {
  const cases: Case[] = [
    ['no trigger', { ...addNet, trigger: undefined }, loads, { trigger: M.trigger }],
    ['an unknown trigger', { ...addNet, trigger: { kind: 'deleted' } }, loads, { trigger: M.trigger }],
    ['changed: a calculated field', { ...addNet, trigger: { kind: 'changed', fieldIds: ['net'] } }, loads, { 'trigger.fieldIds': M.changedFields }],
    ['changed: a field twice', { ...addNet, trigger: { kind: 'changed', fieldIds: ['gross', 'gross'] } }, loads, { 'trigger.fieldIds': M.changedFields }],
    ['date: not a date field', { ...closeDone, trigger: { kind: 'date', fieldId: 'status', days: 0, at: '06:00' } }, wo, { 'trigger.fieldId': M.dateField }],
    ['date: too many days', { ...closeDone, trigger: { kind: 'date', fieldId: 'opened', days: 367, at: '06:00' } }, wo, { 'trigger.days': M.days }],
    ['date: half a day', { ...closeDone, trigger: { kind: 'date', fieldId: 'opened', days: 0.5, at: '06:00' } }, wo, { 'trigger.days': M.days }],
    ['date: no time', { ...closeDone, trigger: { kind: 'date', fieldId: 'opened', days: 0, at: '6am' } }, wo, { 'trigger.at': M.at }],
    ['schedule: no repeat', { ...overdue, trigger: { kind: 'schedule', at: '06:00' } }, wo, { 'trigger.repeat': M.repeat }],
    ['schedule: no weekday', { ...overdue, trigger: { kind: 'schedule', repeat: { every: 'week', days: [] }, at: '06:00' } }, wo, { 'trigger.repeat': M.weekdays }],
    ['schedule: day 8 of the week', { ...overdue, trigger: { kind: 'schedule', repeat: { every: 'week', days: [8] }, at: '06:00' } }, wo, { 'trigger.repeat': M.weekdays }],
    ['schedule: day 32', { ...overdue, trigger: { kind: 'schedule', repeat: { every: 'month', day: 32 }, at: '06:00' } }, wo, { 'trigger.repeat': M.monthDay }],
    ['schedule: each is not yes or no', { ...overdue, trigger: { ...overdue.trigger, each: 'yes' } }, wo, { 'trigger.each': M.each }],
    ['reaches with no condition', { ...closeDone, filter: none }, wo, { filter: M.reachesNeeds }],
    ['a condition on a field that is gone', { ...addNet, filter: { match: 'all', conditions: [{ fieldId: 'nope', op: 'is', value: 'x' }] } }, loads, { 'filter.0': FILTER_MESSAGES.field }],
    ['no actions', { ...addNet, actions: [] }, loads, { actions: M.actionsNeeded }],
    ['six actions', { ...addNet, actions: Array.from({ length: 6 }, () => addNet.actions[0]) }, loads, { actions: M.actionsTooMany }],
    ['an unknown action', { ...addNet, actions: [{ id: '', kind: 'webhook' }] }, loads, { 'actions.0': M.actionKind }],
    ['add: a table of another app', change(1, { tableId: 'xx' }), wo, { 'actions.1.tableId': M.addTable }],
    ['add: no such table', change(1, { tableId: 'nope' }), wo, { 'actions.1.tableId': M.addTable }],
    ['add: a required field not set', change(1, { values: [{ fieldId: 'hcost', source: { from: 'field', fieldId: 'total' } }] }), wo, { 'actions.1.values': requiredMissing(['Machine']) }],
    ['add: nothing to increase', change(1, { values: [...closeDone.actions[1]!.values, { fieldId: 'hday', source: { from: 'today' } }, { fieldId: 'hnote', source: { from: 'increase', fieldId: 'total' } }] }), wo,
      { 'actions.1.values.3': M.stepOnAdd }],
    ['update: not a link field', { ...addNet, actions: [{ ...addNet.actions[0], linkFieldId: 'ticket' }] }, loads, { 'actions.0.linkFieldId': M.linkField }],
    ['no field set', change(0, { values: [] }), wo, { 'actions.0.values': M.valuesNeeded }],
    ['a field set twice', change(0, { values: [{ fieldId: 'closed', source: { from: 'today' } }, { fieldId: 'closed', source: { from: 'today' } }] }), wo, { 'actions.0.values': M.valueOnce }],
    ['a calculated field set', setting('total', { from: 'fixed', value: '1' }), wo, { 'actions.0.values.0': M.valueField }],
    ['files set', setting('photos', { from: 'fixed', value: null }), wo, { 'actions.0.values.0': M.valueField }],
    ['no source', setting('closed', { from: 'yesterday' }), wo, { 'actions.0.values.0': M.source }],
    ['today into text', setting('notes', { from: 'today' }), wo, { 'actions.0.values.0': M.today }],
    ['a date into a number', setting('hours', { from: 'field', fieldId: 'opened' }), wo, { 'actions.0.values.0': M.sourceKind }],
    ['a source that is gone', setting('hours', { from: 'field', fieldId: 'nope' }), wo, { 'actions.0.values.0': M.sourceField }],
    ['text increased', setting('notes', { from: 'increase', fieldId: 'hours' }), wo, { 'actions.0.values.0': M.step }],
    ['a number increased by a date', setting('hours', { from: 'decrease', fieldId: 'opened' }), wo, { 'actions.0.values.0': M.step }],
    ['a typed number that is not one', setting('hours', { from: 'fixed', value: '1,250' }), wo, { 'actions.0.values.0': M.fixed }],
    ['a typed number as a number', setting('hours', { from: 'fixed', value: 5 }), wo, { 'actions.0.values.0': M.fixed }],
    ['a typed day that is not one', setting('closed', { from: 'fixed', value: '2026-02-30' }), wo, { 'actions.0.values.0': M.fixed }],
    ['a choice the field does not have', setting('status', { from: 'fixed', value: 'Waiting' }), wo, { 'actions.0.values.0': M.fixed }],
    ['a link that names no record', setting('machine', { from: 'fixed', value: { id: 'abc' } }), wo, { 'actions.0.values.0': M.fixed }],
    ['email: nobody', mail({ to: [] }), wo, { 'actions.0.to': M.toNeeded }],
    ['email: eleven', mail({ to: Array.from({ length: 11 }, (_, i) => ({ kind: 'address', address: `a${i}@example.com` })) }), wo, { 'actions.0.to': M.toTooMany }],
    ['email: not an address', mail({ to: [{ kind: 'address', address: 'ask Dave' }] }), wo, { 'actions.0.to.0': M.address }],
    ['email: a number field', mail({ to: [{ kind: 'field', fieldId: 'hours' }] }), wo, { 'actions.0.to.0': M.toField }],
    ['email: no subject', mail({ subject: '   ' }), wo, { 'actions.0.subject': M.subject }],
    ['email: a long subject', mail({ subject: 'x'.repeat(201) }), wo, { 'actions.0.subject': M.subjectLong }],
    ['email: nothing said', mail({ body: '' }), wo, { 'actions.0.body': M.body }],
    ['email: a long message', mail({ body: 'x'.repeat(10_001) }), wo, { 'actions.0.body': M.bodyLong }],
    ['email: a field that is not there', mail({ body: 'See {Machine}' }), wo, { 'actions.0.body': noSuchField('Machine') }],
  ];
  for (const [what, body, on, problems] of cases) {
    expect(checkAutomation(body, on, all, 'save'), what).toEqual({ ok: false, problems });
  }
  // Every problem that can be judged is given at once.
  expect(checkAutomation({ trigger: { kind: 'date', fieldId: 'x', days: 'two', at: '' }, filter: { match: 'some' }, actions: [{ kind: 'email' }] }, wo, all, 'save')).toEqual({ ok: false,
    problems: { 'trigger.fieldId': M.dateField, 'trigger.days': M.days, 'trigger.at': M.at, filter: FILTER_MESSAGES.match, 'actions.0.to': M.toNeeded, 'actions.0.subject': M.subject, 'actions.0.body': M.body } });
  for (const junk of [null, 'x', [], 7]) expect(checkAutomation(junk, wo, all, 'save')).toEqual({ ok: false, problems: { trigger: M.trigger, actions: M.actionsNeeded } });
});

test('a schedule that runs with no record can use nothing of a record', () => {
  const once = { kind: 'schedule', repeat: { every: 'month', day: 1 }, at: '07:00', each: false };
  const sound = { trigger: once, filter: none, actions: [
    { id: '', kind: 'email', to: [{ kind: 'address', address: 'office@example.com' }], subject: 'First of the month', body: 'Read the meters.' },
    { id: '', kind: 'add', tableId: 'sh', values: [{ fieldId: 'hm', source: { from: 'fixed', value: { id: '7', label: 'JD 8245R' } } }, { fieldId: 'hday', source: { from: 'today' } }] }] };
  const stored = checkAutomation(sound, wo, all, 'save');
  expect(stored.ok && stored.automation.actions[1]).toEqual({ id: '', kind: 'add', tableId: 'sh',
    values: [{ fieldId: 'hm', source: { from: 'fixed', value: { id: '7', label: null } } }, { fieldId: 'hday', source: { from: 'today' } }] });
  expect(checkAutomation({ ...overdue, trigger: once }, wo, all, 'save')).toEqual({ ok: false, problems: {
    filter: M.noRecordFilter, 'actions.0.subject': M.noRecord, 'actions.0.body': M.noRecord } });
  expect(checkAutomation({ ...closeDone, trigger: once, filter: none }, wo, all, 'save')).toEqual({ ok: false, problems: {
    'actions.0': M.noRecord, 'actions.1.values.0': M.noRecord, 'actions.1.values.1': M.noRecord } });
  expect(checkAutomation({ ...sound, actions: [{ ...sound.actions[0], to: [{ kind: 'field', fieldId: 'email' }] }] }, wo, all, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.to.0': M.noRecord } });
});

test('a stored automation is judged again as it runs: a choice since removed still runs, a field since gone does not', () => {
  const waiting = { ...closeDone, filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'is', value: 'Waiting' }] } };
  expect(checkAutomation(waiting, wo, all, 'save')).toEqual({ ok: false, problems: { 'filter.0': FILTER_MESSAGES.choiceGone } });
  expect(checkAutomation(waiting, wo, all, 'run').ok).toBe(true);
  const without = { ...wo, fields: wo.fields.filter((f) => f.id !== 'closed') };
  expect(checkAutomation(closeDone, without, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.valueField } });
  // A formula that now gives text can no longer be added to a number.
  const textNet = { ...loads, fields: loads.fields.map((f) => (f.id === 'net' ? field('lo', 'net', 'Net', 'text', null, 4) : f)) };
  expect(checkAutomation(addNet, textNet, new Map([...all, [textNet.id, textNet]]), 'run')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.step } });
});

test('what an automation uses, the fields an action can set, and its parts in words', () => {
  const stored = checkAutomation({ ...overdue, trigger: { kind: 'date', fieldId: 'opened', days: -2, at: '06:00' },
    actions: [{ ...overdue.actions[0], to: [{ kind: 'field', fieldId: 'email' }] }, ...closeDone.actions] }, wo, all, 'save');
  if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
  const uses = automationUses(stored.automation, wo, all);
  expect([[...uses.fields].sort(), [...uses.tables].sort()]).toEqual([
    ['closed', 'email', 'hcost', 'hm', 'machine', 'notes', 'opened', 'status', 'total'].sort(), ['sh', 'wo']]);
  const net = checkAutomation(addNet, loads, all, 'save');
  const netUses = net.ok ? automationUses(net.automation, loads, all) : null;
  expect([[...netUses!.fields].sort(), [...netUses!.tables].sort()]).toEqual([['inv', 'net', 'unit'], ['fu', 'lo']]);
  expect(settableFields(wo).map((f) => f.name)).toEqual(['Hours', 'Rate', 'Parts cost', 'Notes', 'Opened', 'Paid', 'Status', 'Equipment', 'Closed on', 'Foreman email']);
  expect(['name', 'trigger', 'trigger.at', 'filter', 'filter.1', 'actions', 'actions.0', 'actions.0.to', 'actions.0.to.2', 'actions.0.subject', 'actions.0.body',
    'actions.1.tableId', 'actions.1.linkFieldId', 'actions.1.values', 'actions.1.values.2', 'version'].map(automationPlace)).toEqual([
    'Automation name', 'Trigger', 'Trigger', 'Conditions', 'Condition 2', 'Actions', 'Action 1', 'Action 1, To', 'Action 1, To', 'Action 1, Subject', 'Action 1, Message',
    'Action 2, Table', 'Action 2, Record', 'Action 2, Fields', 'Action 2, field 3', 'version']);
  const at = '06:00';
  expect([{ kind: 'added' }, { kind: 'changed', fieldIds: [] }, { kind: 'changed', fieldIds: ['status', 'opened'] }, { kind: 'changed', fieldIds: ['gone'] }, { kind: 'reaches' },
    { kind: 'date', fieldId: 'opened', days: 0, at }, { kind: 'date', fieldId: 'opened', days: -2, at }, { kind: 'date', fieldId: 'opened', days: -1, at },
    { kind: 'date', fieldId: 'opened', days: 3, at }, { kind: 'schedule', repeat: { every: 'day' }, at, each: true },
    { kind: 'schedule', repeat: { every: 'week', days: [1, 4] }, at, each: true }, { kind: 'schedule', repeat: { every: 'month', day: 31 }, at, each: false },
  ].map((trigger) => triggerText(trigger as Parameters<typeof triggerText>[0], wo))).toEqual([
    'When a record is added', 'When a record is changed', 'When Status or Opened is changed', 'When A field no longer in this table is changed',
    'When a record comes to meet the conditions', 'On Opened, at 06:00', '2 days before Opened, at 06:00', '1 day before Opened, at 06:00', '3 days after Opened, at 06:00',
    'Every day at 06:00', 'On Monday and Thursday at 06:00', 'On day 31 of each month at 06:00']);
});

const person = 'b1d4c0de-0000-4000-8000-000000000001';
const crew = withFields(wo, field('wo', 'who', 'Assigned to', 'user', null, 14));
const withCrew = new Map([...all, [crew.id, crew]]);

test('a person field: its person can be emailed, and "is me" is no condition of an automation', () => {
  const toWho = { trigger: { kind: 'changed', fieldIds: ['who'] },
    filter: { match: 'all', conditions: [{ fieldId: 'who', op: 'is', value: { id: person, label: 'Dave' } }] },
    actions: [{ id: '', kind: 'email', to: [{ kind: 'person', fieldId: 'who' }], subject: 'For {Assigned to}', body: 'Hello' },
      { id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: 'notes', source: { from: 'field', fieldId: 'who' } }] }] };
  const stored = checkAutomation(toWho, crew, withCrew, 'save');
  expect(stored).toEqual({ ok: true, automation: { ...toWho,
    filter: { match: 'all', conditions: [{ fieldId: 'who', op: 'is', value: { id: person, label: null } }] },
    actions: [{ ...toWho.actions[0], subject: [{ t: 'For ' }, { f: 'who' }], body: [{ t: 'Hello' }] }, toWho.actions[1]] } });
  if (!stored.ok) throw new Error('the automation was refused');
  expect([...automationUses(stored.automation, crew, withCrew).fields].sort()).toEqual(['notes', 'who']);
  expect(triggerText({ kind: 'changed', fieldIds: ['who'] }, crew)).toBe('When Assigned to is changed');
  expect(settableFields(crew).map((f) => f.id)).not.toContain('who');
  // An automation has no "me": in either mode.
  for (const op of ['isMe', 'isNotMe']) {
    for (const mode of ['save', 'run'] as const) {
      expect(checkAutomation({ ...toWho, filter: { match: 'any', conditions: [{ fieldId: 'status', op: 'empty' }, { fieldId: 'who', op, value: null }] } }, crew, withCrew, mode))
        .toEqual({ ok: false, problems: { 'filter.1': M.noMe } });
    }
  }
  const once = { kind: 'schedule', repeat: { every: 'day' }, at: '07:00', each: false };
  const cases: Case[] = [
    ['a person sent to from a text field', { ...toWho, actions: [{ ...toWho.actions[0], to: [{ kind: 'person', fieldId: 'notes' }] }] }, crew, { 'actions.0.to.0': M.toPerson }],
    ['a person sent to from a field that is gone', { ...toWho, actions: [{ ...toWho.actions[0], to: [{ kind: 'person', fieldId: 'gone' }] }] }, crew, { 'actions.0.to.0': M.toPerson }],
    ['an address held in a person field', { ...toWho, actions: [{ ...toWho.actions[0], to: [{ kind: 'field', fieldId: 'who' }] }] }, crew, { 'actions.0.to.0': M.toField }],
    ['a person with no record', { trigger: once, actions: [{ ...toWho.actions[0], subject: 'Hello', to: [{ kind: 'person', fieldId: 'who' }] }] }, crew, { 'actions.0.to.0': M.noRecord }],
    ['a person field set', { ...toWho, actions: [{ ...toWho.actions[1], values: [{ fieldId: 'who', source: { from: 'fixed', value: null } }] }] }, crew, { 'actions.0.values.0': M.valueField }],
    ['a person into a number', { ...toWho, actions: [{ ...toWho.actions[1], values: [{ fieldId: 'hours', source: { from: 'field', fieldId: 'who' } }] }] }, crew, { 'actions.0.values.0': M.sourceKind }],
    ['a person into a choice', { ...toWho, actions: [{ ...toWho.actions[1], values: [{ fieldId: 'status', source: { from: 'field', fieldId: 'who' } }] }] }, crew, { 'actions.0.values.0': M.sourceKind }],
  ];
  for (const [what, body, on, problems] of cases) expect(checkAutomation(body, on, withCrew, 'save'), what).toEqual({ ok: false, problems });
});

test('"a record comes to meet the conditions" refuses a condition that can come true without the record being saved; the other triggers take it', () => {
  const day = (n: number): FormulaNode => ({ k: 'num', v: String(n) });
  const later = withFields(wo,
    formula('wo', 'duelater', 'Due later', { k: 'op', op: '+', a: ref('due'), b: day(7) }, 'date', '[Due] + 7', 20),
    formula('wo', 'duelatest', 'Due latest', { k: 'op', op: '+', a: ref('duelater'), b: day(7) }, 'date', '[Due later] + 7', 21),
    formula('wo', 'age', 'Age', { k: 'op', op: '-', a: { k: 'fn', fn: 'today', args: [] }, b: ref('opened') }, 'number', 'today() - [Opened]', 22),
    formula('wo', 'aged', 'Aged', { k: 'op', op: '*', a: ref('age'), b: day(2) }, 'number', '[Age] * 2', 23));
  const withLater = new Map([...all, [later.id, later]]);
  const reaching = (condition: object) => ({ ...closeDone, filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'is', value: 'Done' }, condition] } });
  const unseen: [string, object, TableDef][] = [
    ['a lookup', { fieldId: 'serial', op: 'is', value: 'X1' }, later],
    ['a formula that reads a lookup', { fieldId: 'duelater', op: 'is', value: { date: '2026-12-10' } }, later],
    ['a formula that reads one through another formula', { fieldId: 'duelatest', op: 'is', value: { date: '2026-12-10' } }, later],
    ['a formula that reads today', { fieldId: 'age', op: 'gt', value: '30' }, later],
    ['a formula that reads today through another formula', { fieldId: 'aged', op: 'gt', value: '30' }, later],
    ['a comparison with today', { fieldId: 'opened', op: 'before', value: { period: 'today' } }, later],
    ['a comparison with a period from today', { fieldId: 'opened', op: 'onOrAfter', value: { period: 'lastDays', days: 3 } }, later],
  ];
  for (const [what, condition, on] of unseen) {
    for (const mode of ['save', 'run'] as const) {
      expect(checkAutomation(reaching(condition), on, withLater, mode), `${what} (${mode})`).toEqual({ ok: false, problems: { 'filter.1': M.comesTrueUnsaved } });
    }
    // Saved or on a schedule, the record is judged as it is when the trigger comes: any condition will do.
    for (const trigger of [{ kind: 'changed', fieldIds: [] }, { kind: 'added' }, { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true }]) {
      expect(checkAutomation({ ...reaching(condition), trigger }, on, withLater, 'save').ok, `${what} (${trigger.kind})`).toBe(true);
    }
  }
  // A rollup, on the table that rolls up.
  const fixUp = { trigger: { kind: 'reaches' }, filter: { match: 'all', conditions: [{ fieldId: 'count', op: 'gte', value: '10' }] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: 'name', source: { from: 'fixed', value: 'Busy' } }] }] };
  expect(checkAutomation(fixUp, equipment, all, 'save')).toEqual({ ok: false, problems: { 'filter.0': M.comesTrueUnsaved } });
  // What only a save of the record changes still does: plain fields, a fixed day, and a formula over plain fields alone.
  for (const condition of [{ fieldId: 'opened', op: 'before', value: { date: '2026-12-10' } }, { fieldId: 'total', op: 'gt', value: '100' }, { fieldId: 'machine', op: 'notEmpty' }]) {
    expect(checkAutomation(reaching(condition), later, withLater, 'save').ok, JSON.stringify(condition)).toBe(true);
  }
  expect(M.comesTrueUnsaved).toBe('This can become true without the record being saved, so it would be missed. Use a schedule or a date for it.');
});

test('text the database cannot hold is refused where it was typed', () => {
  const cases: Case[] = [
    ['a NUL in the message', mail({ body: 'a\u0000b' }), wo, { 'actions.0.body': FILTER_MESSAGES.textChar }],
    ['half a pair in the subject', mail({ subject: 'Overdue \ud800' }), wo, { 'actions.0.subject': FILTER_MESSAGES.textChar }],
    ['half a pair typed for text', setting('notes', { from: 'fixed', value: 'x\ud800' }), wo, { 'actions.0.values.0': FILTER_MESSAGES.textChar }],
    ['a NUL typed for text', setting('notes', { from: 'fixed', value: 'x\u0000' }), wo, { 'actions.0.values.0': FILTER_MESSAGES.textChar }],
    ['a NUL in a choice', setting('status', { from: 'fixed', value: 'Done\u0000' }), wo, { 'actions.0.values.0': FILTER_MESSAGES.textChar }],
    ['a NUL in an address', mail({ to: [{ kind: 'address', address: 'a@b.com\u0000' }] }), wo, { 'actions.0.to.0': FILTER_MESSAGES.textChar }],
    ['half a pair in an address', mail({ to: [{ kind: 'address', address: '\udc00a@b.com' }] }), wo, { 'actions.0.to.0': FILTER_MESSAGES.textChar }],
    ['half a pair in a stored subject', mail({ subject: [{ t: 'x\udc00' }] }), wo, { 'actions.0.subject': FILTER_MESSAGES.textChar }],
  ];
  for (const [what, body, on, problems] of cases) expect(checkAutomation(body, on, all, 'save'), what).toEqual({ ok: false, problems });
  // A whole pair is one character, and is kept.
  const pair = '🚜';
  const tractor = checkAutomation(mail({ subject: pair.repeat(200), body: `${pair} {Notes}` }), wo, all, 'save');
  expect(tractor.ok && tractor.automation.actions[0]).toMatchObject({ subject: [{ t: pair.repeat(200) }], body: [{ t: `${pair} ` }, { f: 'notes' }] });
  expect(checkAutomation(mail({ subject: pair.repeat(201) }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.subject': M.subjectLong } });
});

test('a template names any field but one of files, and one too long is refused for its length alone', () => {
  // A field whose kind is text, however it is worked out, can hold the address; any field but files can be in the message.
  const serial = checkAutomation(mail({ to: [{ kind: 'field', fieldId: 'serial' }], body: '{Serial} {Total} {Paid} {Due} {Status}' }), wo, all, 'save');
  expect(serial.ok && serial.automation.actions[0]).toMatchObject({ to: [{ kind: 'field', fieldId: 'serial' }],
    body: [{ f: 'serial' }, { t: ' ' }, { f: 'total' }, { t: ' ' }, { f: 'paid' }, { t: ' ' }, { f: 'due' }, { t: ' ' }, { f: 'status' }] });
  expect(checkAutomation(mail({ to: [{ kind: 'field', fieldId: 'total' }] }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.to.0': M.toField } });
  expect(checkAutomation(mail({ body: 'See {photos}' }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.body': M.templateField } });
  expect(checkAutomation(mail({ subject: [{ f: 'photos' }] }), wo, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.subject': M.templateField } });
  // Over its limit, a message is not read for its fields.
  expect(checkAutomation(mail({ body: `{Machine} ${'x'.repeat(10_000)}` }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.body': M.bodyLong } });
  expect(checkAutomation(mail({ subject: `{Machine}${' '.repeat(200)}` }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.subject': M.subjectLong } });
  // A message of exactly the limit is sound, and the length of a stored one is that of its parts printed.
  expect(checkAutomation(mail({ body: 'x'.repeat(10_000) }), wo, all, 'save').ok).toBe(true);
  expect(checkAutomation(mail({ body: [{ t: 'x'.repeat(9_993) }, { f: 'notes' }] }), wo, all, 'run').ok).toBe(true);
  expect(checkAutomation(mail({ body: [{ t: 'x'.repeat(9_994) }, { f: 'notes' }] }), wo, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.body': M.bodyLong } });
});

test('a stored template reads back to the same fields, or the check says what is wrong with it', () => {
  const braced = { ...wo, fields: wo.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'Notes {old}' } : f)) };
  const parts = [{ t: 'See ' }, { f: 'notes' }];
  for (const [what, on, body] of [
    ['a field since gone', { ...wo, fields: wo.fields.filter((f) => f.id !== 'notes') }, parts],
    ['a field whose name now holds a brace', braced, parts],
    ['a field whose name now holds a line separator', { ...wo, fields: wo.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'Notes\u2028old' } : f)) }, parts],
    ['a field whose name now holds a paragraph separator', { ...wo, fields: wo.fields.map((f) => (f.id === 'notes' ? { ...f, name: 'Notes\u2029old' } : f)) }, parts],
    ['a part that is neither text nor a field', wo, [{ t: 'See ' }, { x: 'notes' }]],
    ['a part that is both', wo, [{ t: 'See ', f: 'notes' }]],
    ['a part that is not an object', wo, ['See']],
    ['a field part that is not an id', wo, [{ f: 7 }]],
  ] as const) {
    const stored = checkAutomation(mail({ subject: 'Overdue', body }), on, new Map([...all, [on.id, on]]), 'run');
    expect(stored, what).toEqual({ ok: false, problems: { 'actions.0.body': noSuchField(FIELD_GONE_NAME) } });
  }
  // Shown again, the same template is refused with the same words.
  const shown = shownAutomation({ ...(checkAutomation(overdue, wo, all, 'save') as { automation: StoredAutomation }).automation }, braced);
  expect(shown.actions[0]).toMatchObject({ subject: `Overdue: {${FIELD_GONE_NAME}}` });
  expect(checkAutomation(shown, braced, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.subject': noSuchField(FIELD_GONE_NAME) } });
  // Text that only looks like a field's name in braces, once a field takes that name, is no longer what it was stored as.
  const later = withFields(wo, field('wo', 'later', 'Later', 'text', null, 20));
  expect(checkAutomation(mail({ body: [{ t: 'Mind {Later}' }] }), later, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.body': noSuchField(FIELD_GONE_NAME) } });
});

test('a list too long or too short has only that problem, and its items are not judged', () => {
  const junk = { kind: 'nonsense' };
  expect(checkAutomation({ ...addNet, actions: Array.from({ length: 6 }, () => junk) }, loads, all, 'save')).toEqual({ ok: false, problems: { actions: M.actionsTooMany } });
  expect(checkAutomation(mail({ to: Array.from({ length: 11 }, () => junk) }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.to': M.toTooMany } });
  expect(checkAutomation(change(0, { values: Array.from({ length: 51 }, () => junk) }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values': M.valuesTooMany } });
  expect(checkAutomation({ ...addNet, trigger: { kind: 'changed', fieldIds: Array.from({ length: 51 }, () => 'gross') } }, loads, all, 'save'))
    .toEqual({ ok: false, problems: { 'trigger.fieldIds': M.changedFields } });
  // A choice since removed is the check's own words on a save, and is left to the store as it runs.
  expect(checkAutomation(setting('status', { from: 'fixed', value: 'Waiting' }), wo, all, 'run').ok).toBe(true);
});

test('every place the check reports is a place people can read, in the order of the automation', () => {
  const body = { trigger: { kind: 'schedule', repeat: { every: 'week', days: [3, 1, 3] }, at: '25:00', each: 'no' },
    filter: { match: 'all', conditions: [{ fieldId: 'status', op: 'is', value: 'Done' }, { fieldId: 'nope', op: 'is', value: 'x' }] },
    actions: [
      { id: '', kind: 'email', to: [{ kind: 'address', address: 'x' }, { kind: 'field', fieldId: 'hours' }], subject: '', body: '{Nope}' },
      { id: '', kind: 'add', tableId: 'sh', values: [{ fieldId: 'hcost', source: { from: 'increase', fieldId: 'hours' } }] },
      { id: '', kind: 'update', linkFieldId: 'notes', values: [] },
      { id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: 'hours', source: { from: 'fixed', value: 'x' } }, { fieldId: 'hours', source: { from: 'today' } }] },
      { id: '', kind: 'nothing' }] };
  const checked = checkAutomation(body, wo, all, 'save');
  const problems = checked.ok ? {} : checked.problems;
  expect(Object.entries(problems)).toEqual([
    ['trigger.repeat', M.weekdays], ['trigger.at', M.at], ['trigger.each', M.each], ['filter.1', FILTER_MESSAGES.field],
    ['actions.0.to.0', M.address], ['actions.0.to.1', M.toField], ['actions.0.subject', M.subject], ['actions.0.body', noSuchField('Nope')],
    ['actions.1.values', requiredMissing(['Machine'])], ['actions.1.values.0', M.stepOnAdd],
    ['actions.2.linkFieldId', M.linkField],
    ['actions.3.values', M.valueOnce], ['actions.3.values.0', M.fixed], ['actions.3.values.1', M.today],
    ['actions.4', M.actionKind]]);
  expect(Object.keys(problems).map(automationPlace)).toEqual(['Trigger', 'Trigger', 'Trigger', 'Condition 2', 'Action 1, To', 'Action 1, To', 'Action 1, Subject',
    'Action 1, Message', 'Action 2, Fields', 'Action 2, field 1', 'Action 3, Record', 'Action 4, Fields', 'Action 4, field 1', 'Action 4, field 2', 'Action 5']);
  expect(automationPlace('enabled')).toBe('On');
  for (const key of ['actions.01', 'actions.x.to', 'trigger.nope', 'filter.1.2', 'actions.0.values.1.source', '']) expect(automationPlace(key)).toBe(key);
});

test('what is read and stored: the schedule\'s days in order, the field a value comes from, each source as its own shape', () => {
  const week = checkAutomation({ ...overdue, trigger: { kind: 'schedule', repeat: { every: 'week', days: [6, 0, 3], extra: 1 }, at: '23:59' } }, wo, all, 'save');
  expect(week.ok && week.automation.trigger).toEqual({ kind: 'schedule', repeat: { every: 'week', days: [0, 3, 6] }, at: '23:59', each: true });
  const date = checkAutomation({ ...overdue, trigger: { kind: 'date', fieldId: 'due', days: -0, at: '00:00', note: 'x' } }, wo, all, 'save');
  expect(date.ok && date.automation.trigger).toEqual({ kind: 'date', fieldId: 'due', days: 0, at: '00:00' });
  expect(date.ok && Object.is((date.automation.trigger as { days: number }).days, 0)).toBe(true);
  const sources = checkAutomation(change(0, { values: [
    { fieldId: 'notes', source: { from: 'field', fieldId: 'machine', also: 1 } }, { fieldId: 'status', source: { from: 'field', fieldId: 'notes' } },
    { fieldId: 'paid', source: { from: 'fixed', value: false } }, { fieldId: 'machine', source: { from: 'field', fieldId: 'machine' } },
    { fieldId: 'hours', source: { from: 'decrease', fieldId: 'total', value: '3' } }, { fieldId: 'closed', source: { from: 'today', fieldId: 'opened' } },
    { fieldId: 'rate', source: { from: 'fixed', value: '-12.5' } }, { fieldId: 'opened', source: { from: 'fixed', value: '2028-02-29' } }] }), wo, all, 'save');
  expect(sources.ok && sources.automation.actions[0]).toMatchObject({ values: [
    { fieldId: 'notes', source: { from: 'field', fieldId: 'machine' } }, { fieldId: 'status', source: { from: 'field', fieldId: 'notes' } },
    { fieldId: 'paid', source: { from: 'fixed', value: false } }, { fieldId: 'machine', source: { from: 'field', fieldId: 'machine' } },
    { fieldId: 'hours', source: { from: 'decrease', fieldId: 'total' } }, { fieldId: 'closed', source: { from: 'today' } },
    { fieldId: 'rate', source: { from: 'fixed', value: '-12.5' } }, { fieldId: 'opened', source: { from: 'fixed', value: '2028-02-29' } }] });
  // A link is set from a link to the same table only; a checkbox from a checkbox.
  expect(checkAutomation(setting('machine', { from: 'field', fieldId: 'notes' }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.sourceKind } });
  expect(checkAutomation({ ...addNet, actions: [{ ...addNet.actions[0], linkFieldId: null, values: [{ fieldId: 'unit', source: { from: 'field', fieldId: 'ticket' } }] }] }, loads, all, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.values.0': M.sourceKind } });
  expect(checkAutomation(setting('paid', { from: 'field', fieldId: 'photos' }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.sourceKind } });
  expect(checkAutomation(setting('paid', { from: 'fixed', value: 'yes' }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.fixed } });
  expect(checkAutomation(setting('notes', { from: 'fixed' }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.fixed } });
  expect(checkAutomation(setting('notes', { from: 'fixed', value: 'x'.repeat(FIXED_TEXT_UNITS + 1) }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.fixed } });
  expect(checkAutomation(setting('notes', { from: 'fixed', value: 'x'.repeat(FIXED_TEXT_UNITS) }), wo, all, 'save').ok).toBe(true);
  // A typed text is a record's value, counted as the record store counts it: each half of a pair once.
  const tractor = '\ud83d\ude9c';
  expect(checkAutomation(setting('notes', { from: 'fixed', value: tractor.repeat(FIXED_TEXT_UNITS / 2 + 1) }), wo, all, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.values.0': M.fixed } });
  expect(checkAutomation(setting('notes', { from: 'fixed', value: tractor.repeat(FIXED_TEXT_UNITS / 2) }), wo, all, 'save').ok).toBe(true);
  // An update needs a link field, or null for this record: a missing one is not this record.
  const { linkFieldId: _, ...noLink } = closeDone.actions[0]!;
  expect(checkAutomation({ ...closeDone, actions: [noLink] }, wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.linkFieldId': M.linkField } });
  // A link whose table is not one of this app's cannot be followed.
  const away = withFields(wo, field('wo', 'away', 'Away', 'link', { kind: 'link', targetTableId: 'xx' }, 20));
  expect(checkAutomation({ ...closeDone, actions: [{ ...closeDone.actions[0], linkFieldId: 'away' }] }, away, all, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.linkFieldId': M.linkField } });
  expect(sourceFits(wo.fields.find((f) => f.id === 'total')!, history.fields.find((f) => f.id === 'hcost')!, { fields: wo.fields, tables: all })).toBe(true);
});

test('what a person typed is read in time that grows with its length, at each limit', () => {
  const placeholders = '{Notes}'.repeat(Math.floor(10_000 / 7));
  for (const body of ['{'.repeat(10_000), '{a'.repeat(5_000), '{}'.repeat(5_000), placeholders, `${'{ '.repeat(4_999)}}`, '🚜'.repeat(10_000)]) {
    expect(checkAutomation(mail({ body }), wo, all, 'save').ok, body.slice(0, 10)).toBe(true);
  }
  const many = checkAutomation(mail({ body: placeholders }), wo, all, 'save');
  expect(many.ok && many.automation.actions[0]!.kind === 'email' && many.automation.actions[0]!.body.length).toBe(Math.floor(10_000 / 7));
  // Text far past every limit is refused by its length, before it is read.
  const huge = 'x'.repeat(1_000_000);
  expect(checkAutomation(mail({ subject: `{${huge}}`, body: `{${huge}}`, to: [{ kind: 'address', address: `${huge}@b.com` }] }), wo, all, 'save')).toEqual({ ok: false,
    problems: { 'actions.0.to.0': M.address, 'actions.0.subject': M.subjectLong, 'actions.0.body': M.bodyLong } });
  expect(checkAutomation(setting('notes', { from: 'fixed', value: huge }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.values.0': M.fixed } });
  expect(checkAutomation(setting('status', { from: 'fixed', value: huge }), wo, all, 'run').ok).toBe(true);
  expect(checkAutomation(mail({ body: Array.from({ length: 10_001 }, () => ({ f: 'notes' })) }), wo, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.body': M.bodyLong } });
  expect(checkAutomation(mail({ body: [{ t: huge }, { t: huge }] }), wo, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.body': M.bodyLong } });
});

/** A small, fixed sequence of numbers, so the shapes below are the same on every run. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

const deep = (depth: number, key: string): unknown => {
  let v: unknown = {};
  for (let i = 0; i < depth; i++) v = { [key]: v, kind: 'email', 0: [v] };
  return v;
};

test('any value at all is answered with problems or the automation as stored, and never read through what an object inherits', () => {
  const odd: unknown[] = [null, true, false, 0, -1, 1.5, 7, 1e308, '', ' ', 'x', 'added', 'schedule', 'email', 'update', 'fixed', 'notes', 'eq', '__proto__',
    'constructor', 'toString', '06:00', [], [null], [{}], {}, { kind: 'added' }, JSON.parse('{"__proto__": {"kind": "added"}}'),
    JSON.parse('{"constructor": {"prototype": {"kind": "added"}}}'), Array.from({ length: 10_000 }, () => ({ kind: 'email' })), deep(5_000, 'trigger'), deep(5_000, 'values')];
  const sound = [addNet, closeDone, overdue, { trigger: { kind: 'date', fieldId: 'opened', days: 3, at: '06:00' }, actions: [{ id: '', kind: 'email',
    to: [{ kind: 'address', address: 'a@b.co' }, { kind: 'field', fieldId: 'email' }], subject: [{ t: 'x' }, { f: 'notes' }], body: 'See {Notes}' }] }];
  const next = numbers(20_261_211);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  /** Every path to a value within an object or a list, as keys. */
  const paths = (v: unknown, at: (string | number)[] = []): (string | number)[][] => {
    if (typeof v !== 'object' || v === null) return [at];
    return [at, ...Object.keys(v).flatMap((k) => paths((v as Record<string, unknown>)[k], [...at, Array.isArray(v) ? Number(k) : k]))];
  };
  const replaced = (v: unknown, path: (string | number)[], value: unknown): unknown => {
    if (path.length === 0) return value;
    const [head, ...rest] = path;
    if (Array.isArray(v)) return v.map((x, i) => (i === head ? replaced(x, rest, value) : x));
    return { ...(v as object), [head!]: replaced((v as Record<string, unknown>)[head!], rest, value) };
  };
  const tried: unknown[] = [...odd];
  let passed = 0;
  for (let i = 0; i < 400; i++) {
    const base = pick(sound);
    tried.push(replaced(base, pick(paths(base)), pick(odd)));
  }
  for (const shape of tried) {
    for (const mode of ['save', 'run'] as const) {
      for (const on of [wo, loads]) {
        const checked = checkAutomation(shape, on, all, mode);
        if (checked.ok) {
          passed += 1;
          // What is stored passes again as it is, and as it is shown it is stored again the same.
          expect(checkAutomation(checked.automation, on, all, mode)).toEqual(checked);
          expect(checkAutomation(shownAutomation(checked.automation, on), on, all, mode)).toEqual(checked);
          expect(automationUses(checked.automation, on, all).tables.has(on.id)).toBe(true);
        } else {
          const entries = Object.entries(checked.problems);
          expect(entries.length).toBeGreaterThan(0);
          for (const [key, message] of entries) {
            expect(automationPlace(key), key).not.toBe(key);
            expect(typeof message === 'string' && message.length > 0).toBe(true);
          }
        }
      }
    }
  }
  // Both answers were given many times over.
  expect(passed).toBeGreaterThan(50);
  // An object's own keys are read, never those it inherits.
  const keys = ['trigger', 'kind', 'fieldIds', 'fieldId', 'days', 'at', 'repeat', 'every', 'each', 'filter', 'match', 'conditions', 'op', 'value', 'actions', 'id',
    'to', 'address', 'subject', 'body', 'tableId', 'linkFieldId', 'values', 'source', 'from', 't', 'f'];
  const inherited = { kind: 'added', every: 'day', at: '06:00', match: 'all', conditions: [], actions: [addNet.actions[0]], to: [{ kind: 'address', address: 'a@b.co' }],
    address: 'a@b.co', subject: 'x', body: 'x', tableId: 'lo', linkFieldId: null, values: addNet.actions[0]!.values, source: { from: 'today' }, from: 'today',
    fieldId: 'gross', fieldIds: [], days: 0, id: 'a1', each: true, op: 'empty', value: null, trigger: { kind: 'added' }, filter: none, repeat: { every: 'day' },
    t: 'inherited', f: 'ticket' };
  let results: unknown[] = [];
  try {
    for (const key of keys) Object.defineProperty(Object.prototype, key, { value: (inherited as Record<string, unknown>)[key], configurable: true, writable: true });
    results = [checkAutomation({}, loads, all, 'save'), checkAutomation({ trigger: {}, actions: [{}] }, loads, all, 'save'),
      checkAutomation({ trigger: { kind: 'date' }, actions: [{ kind: 'update', values: [{}] }] }, loads, all, 'save'),
      checkAutomation({ trigger: { kind: 'added' }, actions: [{ kind: 'email', to: [{ kind: 'address', address: 'a@b.co' }], subject: [{}], body: [{ f: 'ticket' }] }] },
        loads, all, 'save'),
      checkAutomation({ trigger: { kind: 'added' }, actions: [{ id: 'm1', kind: 'email', to: [{ kind: 'address', address: 'a@b.co' }], subject: 'Load {Ticket} in',
        body: [{ t: 'Ticket ' }, { f: 'ticket' }] }] }, loads, all, 'save')];
  } finally {
    for (const key of keys) delete (Object.prototype as Record<string, unknown>)[key];
  }
  expect(results).toEqual([
    { ok: false, problems: { trigger: M.trigger, actions: M.actionsNeeded } },
    { ok: false, problems: { trigger: M.trigger, 'actions.0': M.actionKind } },
    { ok: false, problems: { 'trigger.fieldId': M.dateField, 'trigger.days': M.days, 'trigger.at': M.at, 'actions.0.linkFieldId': M.linkField } },
    { ok: false, problems: { 'actions.0.subject': noSuchField(FIELD_GONE_NAME) } },
    { ok: true, automation: { trigger: { kind: 'added' }, filter: none, actions: [{ id: 'm1', kind: 'email', to: [{ kind: 'address', address: 'a@b.co' }],
      subject: [{ t: 'Load ' }, { f: 'ticket' }, { t: ' in' }], body: [{ t: 'Ticket ' }, { f: 'ticket' }] }] } }]);
});

test('review round 1: what each part may hold, so the check is never looser than what an automation can do', () => {
  // `each` is true only when it is not given.
  for (const each of [null, 'yes', 0]) {
    expect(checkAutomation({ ...overdue, trigger: { ...overdue.trigger, each } }, wo, all, 'save'), String(each)).toEqual({ ok: false, problems: { 'trigger.each': M.each } });
  }
  // A subject that reads as nothing once sent is no subject.
  expect(checkAutomation(mail({ subject: '\u0001​\u0085 ­' }), wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0.subject': M.subject } });
  // Stored parts are read in their one form: neighbouring text joined, empty text dropped.
  const joined = checkAutomation(mail({ body: [{ t: 'a' }, { t: 'b' }, { t: '' }], subject: [{ t: '' }, { f: 'notes' }, { t: '' }, { t: '!' }] }), wo, all, 'run');
  expect(joined.ok && joined.automation.actions[0]).toMatchObject({ subject: [{ f: 'notes' }, { t: '!' }], body: [{ t: 'ab' }] });
  if (!joined.ok) throw new Error('refused');
  expect(checkAutomation(shownAutomation(joined.automation, wo), wo, all, 'run')).toEqual(joined);
  expect(checkAutomation(mail({ body: [{ t: '' }] }), wo, all, 'run')).toEqual({ ok: false, problems: { 'actions.0.body': M.body } });
});

test('review round 1: a template names only a field whose value is text a person can read', () => {
  const mapped: TableDef = { ...units, fields: [...units.fields, field('fu', 'map', 'Map', 'attachment', null, 2)] };
  const loadsMap = withFields(loads, field('lo', 'umap', 'Unit map', 'lookup', { kind: 'lookup', linkFieldId: 'unit', targetFieldId: 'map' }, 5),
    field('lo', 'lost', 'Lost', 'lookup', { kind: 'lookup', linkFieldId: 'gone', targetFieldId: 'inv' }, 6),
    field('lo', 'odd', 'Odd {x}', 'text', null, 7));
  const scoped = new Map([...all, [mapped.id, mapped], [loadsMap.id, loadsMap]]);
  const email = (body: unknown) => ({ trigger: { kind: 'added' }, actions: [{ id: '', kind: 'email', to: [{ kind: 'address', address: 'a@b.co' }], subject: 'Load', body }] });
  expect(checkAutomation(email('{Unit map}'), loadsMap, scoped, 'save')).toEqual({ ok: false, problems: { 'actions.0.body': M.templateField } });
  expect(checkAutomation(email('{Lost}'), loadsMap, scoped, 'save')).toEqual({ ok: false, problems: { 'actions.0.body': M.templateField } });
  expect(checkAutomation(email([{ f: 'umap' }]), loadsMap, scoped, 'run')).toEqual({ ok: false, problems: { 'actions.0.body': M.templateField } });
  expect(checkAutomation(email('{Net} from {Farm unit}'), loadsMap, scoped, 'save').ok).toBe(true);
  // The one rule the designer offers fields by: a name that can be written in braces, and a value that reads as text.
  const scope = { fields: loadsMap.fields, tables: scoped };
  expect(loadsMap.fields.filter((f) => mayNameInTemplate(f, scope)).map((f) => f.name)).toEqual(['Ticket', 'Farm unit', 'Gross', 'Tare', 'Net']);
  expect(mayNameInTemplate(wo.fields.find((f) => f.id === 'machine')!, { fields: wo.fields, tables: all })).toBe(true);
});

test('review round 1: an action that adds a record is refused when it can never succeed', () => {
  const owned = table('ow', 'Owned', [{ ...field('ow', 'oname', 'Name', 'text', null, 0), required: true },
    { ...field('ow', 'owner', 'Owner', 'user', null, 1), required: true }, { ...field('ow', 'plan', 'Plan', 'attachment', null, 2), required: true },
    { ...field('ow', 'done', 'Done', 'checkbox', null, 3), required: true }, field('ow', 'onote', 'Note', 'text', null, 4)]);
  const simple = table('sp', 'Simple', [{ ...field('sp', 'sname', 'Name', 'text', null, 0), required: true },
    { ...field('sp', 'sday', 'Day', 'date', null, 1), required: true }, { ...field('sp', 'sunit', 'Unit', 'link', { kind: 'link', targetTableId: 'eq' }, 2), required: true }]);
  const scoped = new Map([...all, [owned.id, owned], [simple.id, simple]]);
  const add = (tableId: string, values: unknown[]) => ({ ...closeDone, actions: [{ id: '', kind: 'add', tableId, values }] });
  // A person or files the table requires: no automation can fill them in, whatever it sets.
  expect(checkAutomation(add('ow', [{ fieldId: 'oname', source: { from: 'field', fieldId: 'notes' } }]), wo, scoped, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.values': requiredUnfillable(['Owner', 'Plan']) } });
  expect(checkAutomation(add('ow', [{ fieldId: 'onote', source: { from: 'today' } }]), wo, scoped, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.values': requiredUnfillable(['Owner', 'Plan']), 'actions.0.values.0': M.today } });
  // A typed empty value, or blank text, is no value for a field the table requires.
  expect(checkAutomation(add('sp', [{ fieldId: 'sname', source: { from: 'fixed', value: '  ' } }, { fieldId: 'sday', source: { from: 'fixed', value: null } },
    { fieldId: 'sunit', source: { from: 'fixed', value: null } }]), wo, scoped, 'save'))
    .toEqual({ ok: false, problems: { 'actions.0.values': requiredMissing(['Name', 'Day', 'Unit']) } });
  expect(checkAutomation(add('sp', [{ fieldId: 'sname', source: { from: 'fixed', value: 'x' } }, { fieldId: 'sday', source: { from: 'today' } },
    { fieldId: 'sunit', source: { from: 'field', fieldId: 'machine' } }]), wo, scoped, 'save').ok).toBe(true);
  // A change may empty a required field: the store says so when it runs, as it would to a person.
  expect(checkAutomation(change(0, { values: [{ fieldId: 'closed', source: { from: 'fixed', value: null } }] }), wo, all, 'save').ok).toBe(true);
});

test('review round 1: only data an object holds is read; a getter is never called', () => {
  const trap = Object.defineProperty({}, 'kind', { get() { throw new Error('read'); }, enumerable: true });
  const list: unknown[] = [];
  Object.defineProperty(list, 0, { get() { throw new Error('read'); }, enumerable: true });
  Object.defineProperty(list, 'length', { value: 1 });
  expect(checkAutomation({ trigger: trap, actions: [trap] }, wo, all, 'save')).toEqual({ ok: false, problems: { trigger: M.trigger, 'actions.0': M.actionKind } });
  expect(checkAutomation({ trigger: { kind: 'added' }, actions: list }, wo, all, 'save')).toEqual({ ok: false, problems: { 'actions.0': M.actionKind } });
});

test('the fields a change may be watched for: those a person fills in and the person fields, in position order; never a lookup, rollup, formula or files', () => {
  const watched = watchableFields(withFields(crew, field('wo', 'early', 'Early', 'user', null, -1)));
  expect(watched.map((f) => [f.name, f.type])).toEqual([
    ['Early', 'user'], ['Hours', 'number'], ['Rate', 'number'], ['Parts cost', 'number'], ['Notes', 'text'], ['Opened', 'date'], ['Paid', 'checkbox'],
    ['Status', 'choice'], ['Equipment', 'link'], ['Closed on', 'date'], ['Foreman email', 'text'], ['Assigned to', 'user']]);
  expect(watchableFields(equipment).map((f) => f.type)).not.toContain('rollup');
  // The check takes exactly these.
  for (const f of crew.fields) {
    const checked = checkAutomation({ ...addNet, trigger: { kind: 'changed', fieldIds: [f.id] } }, crew, withCrew, 'save');
    expect([f.id, checked.ok || !('trigger.fieldIds' in checked.problems)]).toEqual([f.id, watchableFields(crew).includes(f)]);
  }
});
