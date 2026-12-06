// A report's filter as a SQL condition. It is written over the values of a level below it that worked each field's
// value out once per record (see `reportSql.ts`), so a field used by several conditions is still worked out once.
// Every value a person typed, and every date worked out from a period, is a bound parameter; SQL names come from the
// level's own aliases and `names.ts`.
import type { Condition, DateValue, FieldDef, Filter, FilterOp, LinkRef, TableDef, ValueKind } from '@shortline/shared';
import { dateRange } from '@shortline/shared/dates';
import { NEGATED, fieldValueKind } from '@shortline/shared/filter';
import type { Params } from './params.js';

/**
 * What a filter is written for: the table and the tables its lookups, rollups and formulas read from (for each field's
 * kind); today in the account's time zone, for periods; and the SQL of the record's id in the level the filter is
 * written in, for a field of files.
 */
export interface FilterEnv { accountId: string; table: TableDef; tables: ReadonlyMap<string, TableDef>; today: string; recordId: string }

/** For each field the level above refers to, the SQL that refers to its value (`ReadPlan.value`) in the level below. */
export type ValueRefs = ReadonlyMap<string, string>;

/** Text taken as typed in a `like` pattern: `%`, `_` and the backslash lose their meaning. Use with `escape '\'`. */
export const likeEscape = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

const COMPARE: Partial<Record<FilterOp, string>> = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' };

/** The condition an operator that is not negated states over `v`; it may be null where `v` is, which `filterSql` reads as false. */
function positive(kind: ValueKind, op: FilterOp, value: Condition['value'], v: string, p: Params, field: FieldDef, env: FilterEnv): string {
  if (kind === 'attachment') {
    // Only `empty` reaches here; `notEmpty` is its negation.
    return `not exists (select 1 from core.files where account_id = ${p.add(env.accountId)}::uuid and table_id = ${p.add(env.table.id)}::uuid`
      + ` and field_id = ${p.add(field.id)}::uuid and record_id = ${env.recordId})`;
  }
  if (op === 'empty') return kind === 'text' || kind === 'choice' ? `(${v} is null or ${v} !~ '\\S')` : `${v} is null`;
  switch (kind) {
    case 'text': {
      const text = value as string;
      if (op === 'is') return `lower(${v}) = lower(${p.add(text)}::text)`;
      if (op === 'contains') return `${v} ilike ${p.add(`%${likeEscape(text)}%`)}::text escape '\\'`;
      if (op === 'startsWith') return `${v} ilike ${p.add(`${likeEscape(text)}%`)}::text escape '\\'`;
      break;
    }
    case 'number': {
      const sign = COMPARE[op];
      if (sign) return `${v} ${sign} ${p.add(value as string)}::numeric`;
      break;
    }
    case 'date': {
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
      break;
  }
  throw new Error(`no condition ${op} for a ${kind} field`);
}

/**
 * The filter as one SQL condition over `refs`, or null when it has no conditions. Each condition is
 * `coalesce(<it>, false)`, and a negated one `not coalesce(<its opposite>, false)`, so a negated operator also matches
 * the records with no value. The filter must be one `checkReport` found sound for `env.table`, and `refs` must hold
 * every field it names but a field of files; anything else is a fault of the caller and throws.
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
    return opposite
      ? `not coalesce(${positive(kind, opposite, c.value, v ?? '', p, field, env)}, false)`
      : `coalesce(${positive(kind, c.op, c.value, v ?? '', p, field, env)}, false)`;
  });
  return `(${parts.join(filter.match === 'any' ? ' or ' : ' and ')})`;
}
