import { expect, test } from 'vitest';
import { ADMIN_ROLE_NAME, ROLE_LIMITS, ROLE_MESSAGES, SEE_AS_HEADER, checkRole, fillsOf, hiddenBy, linkedFromText, rolesUseField, ruleFields } from '../src/roles.js';
import type { Condition, Filter, RoleBody, TableDef, TableRule } from '../src/types.js';
import { equipment, field, orders, withFields } from './scope.js';

// Work Orders with a person field, a required title and photos; Equipment as it is. See scope.ts for what reads what.
const wo: TableDef = withFields(orders,
  field('wo', 'assigned', 'Assigned To', 'user', null, 11), { ...field('wo', 'title', 'Title', 'text', null, 12), required: true },
  field('wo', 'photos', 'Photos', 'attachment', null, 13));
const all = [wo, equipment];
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const rule = (...conditions: Condition[]): Filter => ({ match: 'all', conditions });
const open: TableRule = { add: false, change: false, delete: false, export: true, fields: {}, records: null };
const role = (tables: Record<string, Partial<TableRule>>): RoleBody =>
  ({ tables: Object.fromEntries(Object.entries(tables).map(([id, t]) => [id, { ...open, ...t }])) });
const hidden = (r: RoleBody) => Object.fromEntries([...hiddenBy(r, all)].map(([id, set]) => [id, [...set].sort()]));

test('the limits and names of roles are stated once', () => {
  expect([ROLE_LIMITS, ADMIN_ROLE_NAME, SEE_AS_HEADER]).toEqual([{ maxRoles: 50 }, 'App admin', 'x-shortline-see-as']);
  expect(rolesUseField(['Shop crew', 'Office'])).toBe('Roles depend on this field: Shop crew, Office');
  expect([linkedFromText(1, 'Work Orders', 0), linkedFromText(3, 'Work Orders', 0)]).toEqual([
    'This record is linked from 1 record in Work Orders. Remove those links first.',
    'This record is linked from 3 records in Work Orders. Remove those links first.']);
  expect(linkedFromText(2, 'Work Orders', 1)).toBe("This record is linked from 2 records in Work Orders and 1 other record you can't see. It can't be deleted until those links are removed.");
  expect([linkedFromText(0, null, 1), linkedFromText(0, 'Work Orders', 3)]).toEqual([
    "This record is linked from 1 other record you can't see, so it can't be deleted.",
    "This record is linked from 3 other records you can't see, so it can't be deleted."]);
});

test('what a role hides takes with it everything that reads it, on its own table and on the others', () => {
  // Nothing hidden: nothing follows.
  expect(hidden(role({ wo: {}, eq: {} }))).toEqual({ wo: [], eq: [] });
  // Rate is hidden: Total reads it, and Equipment's Total spent sums Total.
  expect(hidden(role({ wo: { fields: { rate: 'hidden' } }, eq: {} }))).toEqual({ wo: ['rate', 'total'], eq: ['spent'] });
  // A read-only field hides nothing.
  expect(hidden(role({ wo: { fields: { rate: 'readOnly' } }, eq: {} }))).toEqual({ wo: [], eq: [] });
  // Equipment is not named: the link to it, and both lookups through the link, are hidden; Equipment has no entry.
  expect(hidden(role({ wo: {} }))).toEqual({ wo: ['due', 'machine', 'serial'] });
  // Work Orders is not named: every rollup over it is hidden.
  expect(hidden(role({ eq: {} }))).toEqual({ eq: ['count', 'latest', 'spent'] });
  // Last service is hidden on Equipment: Service due reads it, and Work Orders' lookup of Service due goes with it.
  expect(hidden(role({ wo: {}, eq: { fields: { last: 'hidden' } } }))).toEqual({ wo: ['due'], eq: ['last', 'svcdue'] });
  // The link itself is hidden: the lookups through it, and every rollup that reaches Work Orders by it.
  expect(hidden(role({ wo: { fields: { machine: 'hidden' } }, eq: {} }))).toEqual({ wo: ['due', 'machine', 'serial'], eq: ['count', 'latest', 'spent'] });
  // A table that is gone, and a field that is gone, hide nothing and break nothing.
  expect(hidden(role({ wo: { fields: { nothing: 'hidden' } }, eq: {}, gone: {} }))).toEqual({ wo: [], eq: [] });
});

test('a rule may use the fields a record holds itself, and fills the person fields it requires to be me', () => {
  expect(ruleFields(wo).map((f) => f.id)).toEqual(['hours', 'rate', 'parts', 'notes', 'opened', 'paid', 'status', 'machine', 'assigned', 'title']);
  expect(fillsOf(rule(c('assigned', 'isMe'), c('status', 'isNot', 'Done')), wo)).toEqual(['assigned']);
  expect(fillsOf({ match: 'any', conditions: [c('assigned', 'isMe')] }, wo)).toEqual(['assigned']);
  expect(fillsOf({ match: 'any', conditions: [c('assigned', 'isMe'), c('status', 'is', 'Open')] }, wo)).toEqual([]);
  expect([fillsOf(rule(c('assigned', 'isNotMe')), wo), fillsOf(rule(c('assigned', 'empty')), wo), fillsOf(null, wo)]).toEqual([[], [], []]);
});

test('a role is stored as the tables it names, each with its rights, the fields it limits and its rule', () => {
  const crew = { tables: {
    wo: { add: false, change: true, delete: false, export: true, colour: 'red',
      fields: { parts: 'hidden', opened: 'readOnly', total: 'readOnly' },
      records: { match: 'all', conditions: [{ fieldId: 'assigned', op: 'isMe', value: null, note: 'not kept' }] } },
    eq: { add: false, change: false, delete: false, export: false, fields: {}, records: { match: 'all', conditions: [] } },
  } };
  expect(checkRole(crew, all)).toEqual({ ok: true, role: { tables: {
    // Only a role's own keys; read-only on a formula is not kept; a rule with no conditions is every record.
    wo: { add: false, change: true, delete: false, export: true, fields: { parts: 'hidden', opened: 'readOnly' }, records: rule(c('assigned', 'isMe')) },
    eq: { add: false, change: false, delete: false, export: false, fields: {}, records: null },
  } } });
  expect(checkRole({ tables: {} }, all)).toEqual({ ok: true, role: { tables: {} } });
});

test('a role nobody could use is refused, each problem at its part', () => {
  const problems = (tables: unknown) => {
    const out = checkRole({ tables }, all);
    return out.ok ? {} : out.problems;
  };
  const t = (over: object) => ({ wo: { ...open, ...over }, eq: open });
  for (const bad of [undefined, null, [], 'x']) expect(problems(bad)).toEqual({ tables: ROLE_MESSAGES.tables });
  expect(problems({ nowhere: open })).toEqual({ tables: ROLE_MESSAGES.tables });
  expect(problems({ __proto__: open })).toEqual({});     // an inherited key names no table
  expect(problems(t({ change: 'yes' }))).toEqual({ 'tables.wo.rights': ROLE_MESSAGES.rights });
  expect(problems({ wo: { fields: {}, records: null } })).toEqual({ 'tables.wo.rights': ROLE_MESSAGES.rights });
  expect(problems(t({ fields: [] }))).toEqual({ 'tables.wo.fields': ROLE_MESSAGES.fields });
  expect(problems(t({ fields: { name: 'hidden' } }))).toEqual({ 'tables.wo.fields': ROLE_MESSAGES.fields });   // Equipment's field
  expect(problems(t({ fields: { rate: 'secret' } }))).toEqual({ 'tables.wo.fields.rate': ROLE_MESSAGES.fieldRule });
  // People who add records must be able to fill what the table requires, unless the rule fills it for them.
  for (const how of ['hidden', 'readOnly']) {
    expect(problems(t({ add: true, fields: { title: how } }))).toEqual({ 'tables.wo.fields.title': ROLE_MESSAGES.requiredField });
    expect(problems(t({ add: false, fields: { title: how } }))).toEqual({});
  }
  const person = withFields(orders, { ...field('wo', 'assigned', 'Assigned To', 'user', null, 11), required: true });
  const forPerson = (records: Filter | null) => checkRole({ tables: { wo: { ...open, add: true, fields: { assigned: 'readOnly' }, records } } }, [person, equipment]);
  expect(forPerson(rule(c('assigned', 'isMe'))).ok).toBe(true);
  expect(forPerson(null)).toEqual({ ok: false, problems: { 'tables.wo.fields.assigned': ROLE_MESSAGES.requiredField } });
  // A required field hidden by what follows counts as hidden: a required link to a table the role does not name.
  const needsMachine = { ...orders, fields: orders.fields.map((f) => (f.id === 'machine' ? { ...f, required: true } : f)) };
  const machineRole = (add: boolean) => checkRole({ tables: { wo: { ...open, add } } }, [needsMachine, equipment]);
  expect(machineRole(true)).toEqual({ ok: false, problems: { 'tables.wo.fields.machine': ROLE_MESSAGES.requiredField } });
  expect(machineRole(false).ok).toBe(true);
  // What the rule fills is known only once the rule is sound: until then only the rule's own problem is given.
  const broken = rule(c('status', 'is', 'Lost'), c('assigned', 'isMe'));
  expect(problems(t({ add: true, fields: { title: 'readOnly' }, records: broken }))).toEqual({ 'tables.wo.records.0': "That choice is no longer one of this field's choices" });
  expect(problems(t({ add: true, fields: { title: 'readOnly' }, records: rule(c('status', 'is', 'Done'), c('assigned', 'isMe')) })))
    .toEqual({ 'tables.wo.fields.title': ROLE_MESSAGES.requiredField });
  // The rule: the filter model's own problems, then a field a rule cannot use, then one the role hides (itself or by what follows).
  expect(problems(t({ records: { match: 'some', conditions: [] } }))).toEqual({ 'tables.wo.records': 'Choose whether all or any of the conditions must match' });
  expect(problems(t({ records: rule(c('status', 'is', 'Lost'), c('assigned', 'is', { id: 'x' })) }))).toEqual({
    'tables.wo.records.0': "That choice is no longer one of this field's choices", 'tables.wo.records.1': 'Choose a person' });
  for (const id of ['total', 'serial', 'photos']) expect(problems(t({ records: rule(c(id, 'notEmpty')) }))).toEqual({ 'tables.wo.records.0': ROLE_MESSAGES.ruleField });
  expect(problems(t({ fields: { assigned: 'hidden' }, records: rule(c('status', 'is', 'Open'), c('assigned', 'isMe')) })))
    .toEqual({ 'tables.wo.records.1': ROLE_MESSAGES.ruleHidden });
  // Equipment is not named, so the link to it is hidden, and a rule on the link is refused.
  expect(problems({ wo: { ...open, records: rule(c('machine', 'notEmpty')) } })).toEqual({ 'tables.wo.records.0': ROLE_MESSAGES.ruleHidden });
});
