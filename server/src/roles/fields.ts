// A role's stored body as it is read back, and what a field change or delete, or a table delete, does to an app's roles. Kept apart from
// the role service, which needs the schema service, so that the schema service can call this without the two
// importing each other (as reports/fields.ts is).
import type { Condition, FieldRule, Filter, RoleBody, TableDef, TableRule } from '@shortline/shared';
import { filterProblems } from '@shortline/shared/filter';
import { rolesUseChoice, rolesUseField } from '@shortline/shared/roles';
import type { PoolClient } from '../db.js';
import { AppError } from '../errors.js';

export type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * The value of a key `o` holds itself: never one inherited, so `__proto__` or `constructor` read as nothing; undefined
 * too when `o` is not an object.
 */
export const own = (o: unknown, key: string): unknown => (isObject(o) && Object.hasOwn(o, key) ? o[key] : undefined);

/** A stored rule in the filter model's shape (how all or any match, and conditions each naming a field and a test), or undefined. */
function storedRule(raw: unknown): Filter | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw)) return undefined;
  const match = own(raw, 'match');
  const conditions = own(raw, 'conditions');
  if ((match !== 'all' && match !== 'any') || !Array.isArray(conditions)) return undefined;
  const shaped = conditions.every((c) => isObject(c) && typeof own(c, 'fieldId') === 'string' && typeof own(c, 'op') === 'string');
  return shaped ? { match, conditions: conditions as Condition[] } : undefined;
}

/** A stored table entry in `TableRule`'s shape, or undefined when it is not one. */
function storedEntry(raw: unknown): TableRule | undefined {
  if (!isObject(raw)) return undefined;
  const [add, change, del, exp] = (['add', 'change', 'delete', 'export'] as const).map((k) => own(raw, k));
  if (typeof add !== 'boolean' || typeof change !== 'boolean' || typeof del !== 'boolean' || typeof exp !== 'boolean') return undefined;
  const sentFields = own(raw, 'fields');
  if (!isObject(sentFields)) return undefined;
  const fields: Record<string, FieldRule> = {};
  for (const [id, rule] of Object.entries(sentFields)) {
    if (rule !== 'readOnly' && rule !== 'hidden') return undefined;
    fields[id] = rule;
  }
  const records = storedRule(own(raw, 'records'));
  if (records === undefined) return undefined;
  return { add, change, delete: del, export: exp, fields, records };
}

/**
 * A role body as stored, read so that nothing in it can make a request fail: every body is written as `checkRole`
 * gave it, so this only matters for one damaged since. A table entry that is not in `TableRule`'s shape (rights that
 * are not true or false, `fields` that is not an object of read-only and hidden, a rule that is not a filter) is left
 * out, which closes that table to the role and never opens it wider; a `tables` that is not an object names none.
 * Whether a rule still fits its table is not judged here.
 */
export function readStoredRole(definition: unknown): RoleBody {
  const tables = isObject(definition) ? own(definition, 'tables') : undefined;
  const role: RoleBody = { tables: {} };
  if (!isObject(tables)) return role;
  for (const [tableId, raw] of Object.entries(tables)) {
    const entry = storedEntry(raw);
    if (entry) role.tables[tableId] = entry;
  }
  return role;
}

interface Row { id: string; name: string; definition: unknown }

/** Every role row of the app, taken in id order (the design lock order: after table, field and report rows). */
async function lockRoles(client: PoolClient, appId: string): Promise<Row[]> {
  const { rows } = await client.query<Row>(
    'select id, name, definition from core.roles where app_id = $1 order by id for update', [appId],
  );
  return rows;
}

async function writeBack(client: PoolClient, appId: string, id: string, definition: unknown): Promise<void> {
  await client.query(
    'update core.roles set definition = $2::jsonb, version = version + 1, updated_at = now() where id = $1 and app_id = $3',
    [id, JSON.stringify(definition), appId],
  );
}

/**
 * Inside a field delete's transaction, once the table's row, the field's row and the table's report rows are held:
 * takes every role row of the app in id order and refuses the delete, naming the roles by name ignoring case, when any
 * role's record rule for the field's table has a condition on the field. Otherwise each role that makes the field
 * read-only or hidden is written back without it, its version raised by one, so a designer open on the old role is
 * told someone else saved it. A rule names only its own table's fields, so other tables' entries are not read.
 */
export async function rolesWithoutField(client: PoolClient, appId: string, tableId: string, fieldId: string): Promise<void> {
  const rows = await lockRoles(client, appId);
  const entryOf = (r: Row): Obj | undefined => {
    const tables = isObject(r.definition) ? own(r.definition, 'tables') : undefined;
    const entry = isObject(tables) ? own(tables, tableId) : undefined;
    return isObject(entry) ? entry : undefined;
  };
  const using = rows.filter((r) => {
    const entry = entryOf(r);
    const rule = entry ? own(entry, 'records') : undefined;
    const conditions = isObject(rule) ? own(rule, 'conditions') : undefined;
    return Array.isArray(conditions) && conditions.some((c) => isObject(c) && own(c, 'fieldId') === fieldId);
  });
  if (using.length > 0) {
    const { rows: named } = await client.query<{ name: string }>(
      'select name from core.roles where id = any($1::uuid[]) and app_id = $2 order by lower(name), id', [using.map((r) => r.id), appId],
    );
    throw new AppError('conflict', rolesUseField(named.map((r) => r.name)));
  }
  for (const r of rows) {
    const entry = entryOf(r);
    const fields = entry ? own(entry, 'fields') : undefined;
    if (!isObject(fields) || !Object.hasOwn(fields, fieldId)) continue;
    const kept = { ...fields };
    delete kept[fieldId];
    const tables = own(r.definition as Obj, 'tables') as Obj;
    await writeBack(client, appId, r.id, { ...(r.definition as Obj), tables: { ...tables, [tableId]: { ...entry, fields: kept } } });
  }
}

/**
 * Inside a field change's transaction, once the table's row and the field's row are held and the field is written:
 * takes every role row of the app in id order (as a field delete does) and refuses the change, naming the roles by name
 * ignoring case, when a role's record rule for the table fitted it as it was (`before`) and does not fit it as it now
 * is (`after`), judged as a role's save judges it (`filterProblems` in save mode). Taking off a choice a rule names is
 * the known case; any other change a rule cannot stand is refused the same way.
 */
export async function rolesKeepFitting(client: PoolClient, appId: string, before: TableDef, after: TableDef): Promise<void> {
  const rows = await lockRoles(client, appId);
  const fits = (rule: Filter, table: TableDef) => Object.keys(filterProblems(rule, { fields: table.fields, tables: new Map() }, 'save')).length === 0;
  const broken = rows.filter((r) => {
    const rule = readStoredRole(r.definition).tables[after.id]?.records;
    return rule !== null && rule !== undefined && fits(rule, before) && !fits(rule, after);
  });
  if (broken.length === 0) return;
  const { rows: named } = await client.query<{ name: string }>(
    'select name from core.roles where id = any($1::uuid[]) and app_id = $2 order by lower(name), id', [broken.map((r) => r.id), appId],
  );
  throw new AppError('conflict', rolesUseChoice(named.map((r) => r.name)));
}

/**
 * Inside a table delete's transaction, once the table's row (and its link targets' rows) are held and before the table
 * is dropped: takes every role row of the app in id order, and writes each role that names the table back without it,
 * its version raised by one. It refuses nothing: a field of another table a rule could use that reads this one (a link
 * to it) stops the table's delete before this is called.
 */
export async function rolesWithoutTable(client: PoolClient, appId: string, tableId: string): Promise<void> {
  for (const r of await lockRoles(client, appId)) {
    const tables = isObject(r.definition) ? own(r.definition, 'tables') : undefined;
    if (!isObject(tables) || !Object.hasOwn(tables, tableId)) continue;
    const kept = { ...tables };
    delete kept[tableId];
    await writeBack(client, appId, r.id, { ...(r.definition as Obj), tables: kept });
  }
}
