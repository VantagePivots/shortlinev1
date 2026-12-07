import { cleanFilter, filterProblems } from './filter.js';
import { formulaRefs, readFormulaConfig } from './formula/check.js';
import { isCalculatedFieldType } from './formula/fields.js';
import type { FieldDef, FieldRule, FieldType, Filter, RoleBody, TableDef, TableRule } from './types.js';

// Roles: what the people of an app who are neither its owner nor an App admin may do. A role names the tables its
// people may open; for each, whether they may add, change, delete and export records, the fields they may not change
// or may not see, and the records they see (a filter, in the one filter model). Everything here is the one statement
// of these rules: the server stores and applies what `checkRole` gives, and the role editor shows its problems.

export const ROLE_LIMITS = { maxRoles: 50 } as const;
/** The built-in role every app has: everything allowed. No role may take its name. */
export const ADMIN_ROLE_NAME = 'App admin';
/** The request header that asks for an app as a role sees it: `<appId>/<roleId>` or `<appId>/<roleId>/<userId>`. */
export const SEE_AS_HEADER = 'x-shortline-see-as';

export const ROLE_MESSAGES = {
  reserved: `${ADMIN_ROLE_NAME} is the built-in role. Choose another name.`,
  tables: 'Choose tables of this app',
  rights: 'Say for each of add, change, delete and export whether it is allowed',
  fields: 'Choose fields of this table',
  fieldRule: 'Choose shown, read-only or hidden',
  requiredField: 'People with this role add records and this field is required, so it must be shown and not read-only',
  ruleField: 'A rule can use a text, number, date, checkbox, choice, link or person field',
  ruleHidden: "This role hides this field, so the rule can't use it. Show the field or change the rule.",
  changed: 'Someone else saved this role while you were changing it.',
  tooMany: `An app can have up to ${ROLE_LIMITS.maxRoles} roles`,
  memberRole: `Choose ${ADMIN_ROLE_NAME}, a role of this app, or no role`,
  ownerOnly: `Only the account owner can give or take away ${ADMIN_ROLE_NAME}`,
  ownerFixed: 'The account owner always has full access',
  cantAdd: "Your role can't add records to this table.",
  cantChange: "Your role can't change records in this table.",
  cantDelete: "Your role can't delete records in this table.",
  cantExport: "Your role can't export or print this table's reports.",
  outOfSight: 'Not saved: with these values this would no longer be a record you can see.',
  seeingAs: 'You are seeing this app as a role, so nothing can be changed.',
  seeAsGone: 'The role or person you were seeing this app as is no longer there.',
} as const;

export const PERSON_MESSAGES = {
  pick: 'Pick a person from the list',
  gone: 'That person is no longer in this app',
} as const;

/** What a person field can't be used for. */
export const PERSON_CANT = {
  nameRecords: "A person field can't name records",
  beLookedUp: "A person field can't be shown by a lookup",
  beRolledUp: "A person field can't be totalled by a rollup",
  beDefaulted: "A person field can't be hidden or given a default",
} as const;

export const personInFormula = (name: string): string => `"${name}" holds a person, so a formula can't use it`;

/** Why a field can't be deleted while roles' rules use it: the roles, by name. */
export const rolesUseField = (names: readonly string[]): string => `Roles depend on this field: ${names.join(', ')}`;

const records = (n: number, other: boolean): string => `${n} ${other ? 'other ' : ''}record${n === 1 ? '' : 's'}`;

/**
 * Why a record can't be deleted while others link to it: `seen` records of `table` the reader may see, `unseen` they
 * may not. `table` is null when the reader may see none of them.
 */
export function linkedFromText(seen: number, table: string | null, unseen: number): string {
  if (seen === 0 || table === null) {
    return `This record is linked from ${records(seen + unseen, true)} you can't see, so it can't be deleted.`;
  }
  if (unseen === 0) return `This record is linked from ${records(seen, false)} in ${table}. Remove those links first.`;
  return `This record is linked from ${records(seen, false)} in ${table} and ${records(unseen, true)} you can't see. `
    + "It can't be deleted until those links are removed.";
}

// ---------------------------------------------------------------------------------------------------------------
// What a rule may use and what it fills

const RULE_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['text', 'number', 'date', 'checkbox', 'choice', 'link', 'user']);

/** The fields of a table a record rule may use: text, number, date, checkbox, choice, link and person fields, in position order. */
export function ruleFields(table: TableDef): FieldDef[] {
  return table.fields.filter((f) => RULE_TYPES.has(f.type)).sort((a, b) => a.position - b.position);
}

/**
 * The person fields a new record is given its maker in: with `all`, every person field the rule requires to be `is me`;
 * with `any`, that field only when it is the rule's one condition (otherwise another condition could let the record in).
 */
export function fillsOf(rule: Filter | null, table: TableDef): string[] {
  if (!rule) return [];
  if (rule.match === 'any' && rule.conditions.length !== 1) return [];
  const people = new Set(table.fields.filter((f) => f.type === 'user').map((f) => f.id));
  const fills: string[] = [];
  for (const c of rule.conditions) {
    if (c.op === 'isMe' && people.has(c.fieldId) && !fills.includes(c.fieldId)) fills.push(c.fieldId);
  }
  return fills;
}

// ---------------------------------------------------------------------------------------------------------------
// What a role hides

/**
 * For each table the role names: the ids of its fields the role's people do not receive. Those the role hides, and
 * everything that reads something hidden, worked to a fixed point over all the app's tables: a link to a table the role
 * does not name; a lookup whose link is hidden, or whose target table is not named or target field is hidden there; a
 * rollup whose child table is not named, or whose link or totalled field is hidden there; a formula that reads a hidden
 * field. A table the role does not name has no entry.
 */
export function hiddenBy(role: RoleBody, tables: readonly TableDef[]): Map<string, Set<string>> {
  const named = tables.filter((t) => Object.hasOwn(role.tables, t.id));
  const out = new Map(named.map((t) => [t.id, new Set(t.fields.filter((f) => role.tables[t.id]!.fields[f.id] === 'hidden').map((f) => f.id))]));
  const gone = (tableId: string | null | undefined, fieldId: string | null | undefined): boolean => {
    const set = tableId ? out.get(tableId) : undefined;
    return !set || !fieldId || set.has(fieldId);          // a table not named, or a field hidden there
  };
  const follows = (t: TableDef, f: FieldDef): boolean => {
    const c = f.config;
    if (c?.kind === 'link') return !out.has(c.targetTableId);
    if (c?.kind === 'lookup') {
      const link = t.fields.find((x) => x.id === c.linkFieldId);
      return gone(t.id, c.linkFieldId) || link?.config?.kind !== 'link' || gone(link.config.targetTableId, c.targetFieldId);
    }
    if (c?.kind === 'rollup') return gone(c.childTableId, c.linkFieldId) || (c.targetFieldId !== null && gone(c.childTableId, c.targetFieldId));
    if (f.type === 'formula') return formulaRefs(readFormulaConfig(c)?.ast ?? { k: 'bool', v: false }).some((id) => gone(t.id, id));
    return false;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const t of named) for (const f of t.fields) {
      const set = out.get(t.id)!;
      if (!set.has(f.id) && follows(t, f)) { set.add(f.id); changed = true; }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Checking a role

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A key the object holds itself: never one inherited, so `__proto__` or `constructor` read as nothing. */
const own = (o: Obj, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined);

const RIGHTS = ['add', 'change', 'delete', 'export'] as const;

/**
 * The one check of a role body; reads anything and never throws. On success the body as it is stored: for each table
 * sent only its rights, the fields it makes read-only or hides (read-only is not kept on a calculated field, which is
 * never written) and its rule as the filter model cleans it, or null for no conditions. Otherwise every problem found,
 * by place: `tables`, `tables.<id>.rights`, `tables.<id>.fields`, `tables.<id>.fields.<fieldId>`, `tables.<id>.records`
 * and `tables.<id>.records.<n>`.
 */
export function checkRole(raw: unknown, tables: readonly TableDef[]): { ok: true; role: RoleBody } | { ok: false; problems: Record<string, string> } {
  const sent = isObject(raw) ? own(raw, 'tables') : undefined;
  if (!isObject(sent)) return { ok: false, problems: { tables: ROLE_MESSAGES.tables } };
  const byId = new Map(tables.map((t) => [t.id, t]));
  const problems: Record<string, string> = {};
  const role: RoleBody = { tables: {} };
  const rules = new Map<string, unknown>();              // each table's rule as sent, judged once every table is read

  for (const tableId of Object.keys(sent)) {
    const table = byId.get(tableId);
    if (!table) { problems.tables = ROLE_MESSAGES.tables; continue; }
    const entry = isObject(sent[tableId]) ? sent[tableId] as Obj : {};
    const at = `tables.${tableId}`;
    const rights = RIGHTS.map((key) => own(entry, key));
    if (rights.some((v) => typeof v !== 'boolean')) problems[`${at}.rights`] = ROLE_MESSAGES.rights;
    const [add, change, del, exp] = rights.map((v) => v === true) as [boolean, boolean, boolean, boolean];

    const fields: Record<string, FieldRule> = {};
    const sentFields = own(entry, 'fields');
    if (!isObject(sentFields)) problems[`${at}.fields`] = ROLE_MESSAGES.fields;
    else for (const fieldId of Object.keys(sentFields)) {
      const field = table.fields.find((f) => f.id === fieldId);
      const rule = sentFields[fieldId];
      if (!field) problems[`${at}.fields`] = ROLE_MESSAGES.fields;
      else if (rule !== 'readOnly' && rule !== 'hidden') problems[`${at}.fields.${fieldId}`] = ROLE_MESSAGES.fieldRule;
      else if (rule === 'hidden' || !isCalculatedFieldType(field.type)) fields[field.id] = rule;
    }
    role.tables[tableId] = { add, change, delete: del, export: exp, fields, records: null };
    rules.set(tableId, own(entry, 'records'));
  }

  const hidden = hiddenBy(role, tables);
  for (const [tableId, sentRule] of rules) {
    const table = byId.get(tableId)!;
    const stored = role.tables[tableId]!;
    const at = `tables.${tableId}`;
    const hiddenHere = hidden.get(tableId)!;
    let sound = true;                                     // the rule as sent, when it has one, has no problem
    if (sentRule !== null && sentRule !== undefined) {
      const scope = { fields: table.fields, tables: byId };
      const found = filterProblems(sentRule, scope, 'save');
      for (const [place, message] of Object.entries(found)) problems[`${at}.records${place.slice('filter'.length)}`] = message;
      sound = Object.keys(found).length === 0;
      if (!Object.hasOwn(found, 'filter')) {
        const rule = sentRule as Filter;
        const usable = new Set(ruleFields(table).map((f) => f.id));
        rule.conditions.forEach((c, n) => {
          if (Object.hasOwn(found, `filter.${n}`)) return;
          if (!usable.has(c.fieldId)) problems[`${at}.records.${n}`] = ROLE_MESSAGES.ruleField;
          else if (hiddenHere.has(c.fieldId)) problems[`${at}.records.${n}`] = ROLE_MESSAGES.ruleHidden;
          else return;
          sound = false;
        });
        if (sound && rule.conditions.length > 0) stored.records = cleanFilter(rule, scope);
      }
    }
    // What a rule fills is known only once the rule is sound; until then the rule's own problems are the ones to fix.
    if (stored.add && sound) {
      const fills = fillsOf(stored.records, table);
      for (const f of table.fields) {
        const place = `${at}.fields.${f.id}`;
        if (f.required && (hiddenHere.has(f.id) || stored.fields[f.id] === 'readOnly') && !fills.includes(f.id) && !Object.hasOwn(problems, place)) {
          problems[place] = ROLE_MESSAGES.requiredField;
        }
      }
    }
  }
  return Object.keys(problems).length > 0 ? { ok: false, problems } : { ok: true, role };
}
