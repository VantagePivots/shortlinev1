// A report's filter as a SQL condition. It is written over the values of a level below it that worked each field's
// value out once per record (see `reportSql.ts`), so a field used by several conditions is still worked out once.
// Every value a person typed, and every date worked out from a period, is a bound parameter; SQL names come from the
// level's own aliases and `names.ts`.
import type { Condition, DateSpan, DateValue, FieldDef, Filter, FilterOp, LinkRef, TableDef, ValueKind } from '@tabulary/shared';
import { dateRange } from '@tabulary/shared/dates';
import { NEGATED, fieldValueKind } from '@tabulary/shared/filter';
import type { Params } from './params.js';

/**
 * What a filter is written for: the table and the tables its lookups, rollups and formulas read from (for each field's
 * kind); today in the account's time zone, for periods; the SQL of the record's id in the level the filter is written
 * in, for a field of files; and who `is me` means, the person the records are read for. With `bare`, the filter is to
 * stand only as a condition of a `where` (a record rule): see `filterSql`.
 */
export interface FilterEnv {
  accountId: string; table: TableDef; tables: ReadonlyMap<string, TableDef>; today: string; recordId: string; me: string; bare?: boolean;
}

/** For each field the level above refers to, the SQL that refers to its value (`ReadPlan.value`) in the level below. */
export type ValueRefs = ReadonlyMap<string, string>;

/**
 * White space as a regular-expression bracket class: exactly the characters JavaScript's `trim()` removes (tab to
 * carriage return, the space, the no-break space, the other Unicode space separators, the line and paragraph
 * separators and the zero-width no-break space). Required and a condition's text are trimmed by `trim()`, so text that
 * is only these is empty in a filter (`empty`) and in a group, and a text group's key is its value without them at
 * either end. Postgres's own `\s` leaves out the no-break spaces.
 */
export const SPACE = '[\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]';
/** Any character that is not white space (`SPACE`). */
export const NOT_SPACE = `[^${SPACE.slice(1)}`;

/** Text taken as typed in a `like` pattern: `%`, `_` and the backslash lose their meaning. Use with `escape '\'`. */
export const likeEscape = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

const COMPARE: Partial<Record<FilterOp, string>> = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' };

/** Whether the person whose id is the SQL `id` is one of the account's. */
const personExists = (id: string, p: Params, env: FilterEnv): string =>
  `exists (select 1 from core.users as u where u.id = ${id} and u.account_id = ${p.add(env.accountId)}::uuid)`;

/**
 * A person field's condition over `v`, the id it holds. An id whose person is no longer in the account reads as no one,
 * as the record does: it is empty, and no condition names it. `is me` and `is` compare the id held, so a rule over the
 * field's own column can use its index; the person `is` names is looked up once, not for each record.
 */
function personCondition(op: FilterOp, value: Condition['value'], v: string, p: Params, env: FilterEnv): string | null {
  if (op === 'empty') return `(${v} is null or not ${personExists(v, p, env)})`;
  if (op === 'isMe') return `${v} = ${p.add(env.me)}::uuid`;
  if (op === 'is') {
    // The id is bound once for each place it is used: a `SqlFragment` marks each value with a `?` of its own.
    const id = (value as LinkRef).id;
    return `(${v} = ${p.add(id)}::uuid and ${personExists(`${p.add(id)}::uuid`, p, env)})`;
  }
  if (op === 'anyOf') return `(${v} = any(${p.add((value as LinkRef[]).map((r) => r.id))}::uuid[]) and ${personExists(v, p, env)})`;
  return null;
}

/** The condition an operator that is not negated states over `v`; it may be null where `v` is, which `filterSql` reads as false. */
function positive(kind: ValueKind, op: FilterOp, value: Condition['value'], v: string, p: Params, field: FieldDef, env: FilterEnv): string {
  if (kind === 'user') {
    const sql = personCondition(op, value, v, p, env);
    if (sql !== null) return sql;
    throw new Error(`no condition ${op} for a ${kind} field`);
  }
  if (kind === 'attachment') {
    // Only `empty` reaches here; `notEmpty` is its negation.
    return `not exists (select 1 from core.files where account_id = ${p.add(env.accountId)}::uuid and table_id = ${p.add(env.table.id)}::uuid`
      + ` and field_id = ${p.add(field.id)}::uuid and record_id = ${env.recordId})`;
  }
  if (op === 'empty') return kind === 'text' || kind === 'choice' ? `(${v} is null or ${v} !~ '${NOT_SPACE}')` : `${v} is null`;
  switch (kind) {
    case 'text': {
      // A condition's text is trimmed when it is saved; the record's is read without white space at either end (`is`)
      // or at its start (`startsWith`), as a text group's key is, so `is X` finds exactly the records of group X.
      const text = value as string;
      if (op === 'is') return `lower(regexp_replace(${v}, '^${SPACE}+|${SPACE}+$', '', 'g')) = lower(${p.add(text)}::text)`;
      if (op === 'contains') return `${v} ilike ${p.add(`%${likeEscape(text)}%`)}::text escape '\\'`;
      if (op === 'startsWith') return `regexp_replace(${v}, '^${SPACE}+', '') ilike ${p.add(`${likeEscape(text)}%`)}::text escape '\\'`;
      break;
    }
    case 'number': {
      const sign = COMPARE[op];
      if (sign) return `${v} ${sign} ${p.add(value as string)}::numeric`;
      break;
    }
    case 'date': {
      if (op === 'between') {
        // A run's span: either end may be open.
        const { from, to } = value as DateSpan;
        const ends = [...(from !== null ? [`${v} >= ${p.add(from)}::date`] : []), ...(to !== null ? [`${v} <= ${p.add(to)}::date`] : [])];
        return ends.join(' and ');
      }
      const { from, to } = dateRange(value as DateValue, env.today);
      if (op === 'is') return `${v} between ${p.add(from)}::date and ${p.add(to)}::date`;
      if (op === 'before') return `${v} < ${p.add(from)}::date`;
      if (op === 'after') return `${v} > ${p.add(to)}::date`;
      if (op === 'onOrBefore') return `${v} <= ${p.add(to)}::date`;
      if (op === 'onOrAfter') return `${v} >= ${p.add(from)}::date`;
      break;
    }
    case 'checkbox':
      if (op === 'checked') return `${v} is true`;
      break;
    case 'choice':
      if (op === 'is') return `${v} = ${p.add(value as string)}::text`;
      if (op === 'anyOf') return `${v} = any(${p.add(value as string[])}::text[])`;
      break;
    case 'link':
      if (op === 'is') return `${v} = ${p.add((value as LinkRef).id)}::bigint`;
      if (op === 'anyOf') return `${v} = any(${p.add((value as LinkRef[]).map((r) => r.id))}::bigint[])`;
      break;
  }
  throw new Error(`no condition ${op} for a ${kind} field`);
}

/**
 * The filter as one SQL condition over `refs`, or null when it has no conditions. Each condition is
 * `coalesce(<it>, false)`, and a negated one `not coalesce(<its opposite>, false)`, so a negated operator also matches
 * the records with no value. The filter must be one `checkReport` found sound for `env.table`, and `refs` must hold
 * every field it names but a field of files; anything else is a fault of the caller and throws.
 *
 * With `env.bare` and `match: 'all'`, a condition that is not negated is written as it is, without the `coalesce`: in a
 * `where` whose conditions are joined by `and`, a null there drops the record exactly as false does, and the planner
 * can then estimate the condition and use an index on its column. A negated condition, and every condition of an
 * `any` filter, keeps its `coalesce`, since there a null is not the same as false.
 */
export function filterSql(filter: Filter, refs: ValueRefs, p: Params, env: FilterEnv): string | null {
  if (filter.conditions.length === 0) return null;
  const scope = { fields: env.table.fields, tables: env.tables };
  const parts = filter.conditions.map((c) => {
    const field = env.table.fields.find((f) => f.id === c.fieldId);
    const kind = field ? fieldValueKind(field, scope) : null;
    const v = refs.get(c.fieldId);
    if (!field || !kind || (v === undefined && kind !== 'attachment')) throw new Error('a filter field the report does not read');
    const opposite = NEGATED[c.op];
    if (!opposite && env.bare && filter.match === 'all') return positive(kind, c.op, c.value, v ?? '', p, field, env);
    return opposite
      ? `not coalesce(${positive(kind, opposite, c.value, v ?? '', p, field, env)}, false)`
      : `coalesce(${positive(kind, c.op, c.value, v ?? '', p, field, env)}, false)`;
  });
  return `(${parts.join(filter.match === 'any' ? ' or ' : ' and ')})`;
}
