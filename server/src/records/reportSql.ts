// The SQL pieces a report is built from beyond the read plan's own: the level that works out each value a report
// needs once per record, its groups and its totals. Bucket and aggregate names come from the literals here, never from
// a stored report.
import type { DateBucket, FieldDef, ReportGroup, ReportTotal, TotalFn, ValueKind } from '@shortline/shared';
import { boundDate } from './formulaSql.js';
import { NOT_SPACE, SPACE } from './filterSql.js';
import type { Params } from './params.js';
import type { ReadPlan } from './readPlan.js';

const AGGREGATES: Record<TotalFn, string> = { sum: 'sum', avg: 'avg', min: 'min', max: 'max' };

/**
 * A total of `x` as decimal text: a sum of nothing is 0, an average is rounded to 4 places, and the smallest, the
 * largest and the average of nothing are null. `over` is a window clause (`over ()`, `over (partition by …)`) when the
 * total is worked out beside each record rather than once for a group.
 */
export function totalSql(t: ReportTotal, x: string, over?: string): string {
  const agg = `${AGGREGATES[t.fn]}(${x})${over ? ` ${over}` : ''}`;
  switch (t.fn) {
    case 'sum': return `trim_scale(coalesce(${agg}, 0))::text`;
    case 'avg': return `trim_scale(round(${agg}, 4))::text`;
    default: return `trim_scale(${agg})::text`;
  }
}

/**
 * The values a report's choosing level works out, each once per record. `add` takes the SQL of a value over alias r
 * (`ReadPlan.value(…).sql` or `ReadPlan.sort(…).sql`) and gives what the level above refers to it by; the same SQL
 * added twice is one column. The level is written as
 * `select r.id as _rid, <columns> from <table> as r<plan.from> where … offset 0`, and the `offset 0` is the fence: the
 * planner cannot flatten that level into the one above or push the filter into it, so each value is worked out once
 * per record however often the filter, the order, the grouping and the totals refer to it.
 */
export class ValueLevel {
  private readonly refs = new Map<string, string>();
  private readonly items: string[] = [];

  /** `outer` is the alias the level above gives this level. */
  constructor(private readonly outer: string) {}

  add(sql: string): string {
    let ref = this.refs.get(sql);
    if (ref === undefined) {
      const alias = `_v${this.items.length}`;
      this.items.push(`${sql} as ${alias}`);
      ref = `${this.outer}.${alias}`;
      this.refs.set(sql, ref);
    }
    return ref;
  }

  /** The record id as the level above refers to it. */
  get recordId(): string {
    return `${this.outer}._rid`;
  }

  /** The select list of the level: the record id, then each value. */
  get select(): string {
    return ['r.id as _rid', ...this.items].join(', ');
  }
}

const TRUNCATED: Record<'month' | 'quarter' | 'year', string> = { month: 'month', quarter: 'quarter', year: 'year' };

/**
 * The first day of the bucket `date` (SQL of a date) falls in, as `bucketStart` in shared/src/dates.ts says: weeks start
 * on Sunday, and the week of the calendar's first days starts on 0001-01-01. Truncated over a `timestamp`, never a
 * `timestamptz`, so the session's time zone never moves a day. `date` is written more than once: give it a column.
 */
export function bucketSql(date: string, bucket: DateBucket): string {
  const d = `(${date})`;
  switch (bucket) {
    case 'day': return d;
    case 'week': return `(${d} - least(extract(dow from ${d})::int, ${d} - date '0001-01-01'))`;
    default: return `date_trunc('${TRUNCATED[bucket]}', ${d}::timestamp)::date`;
  }
}

/** Text as a group's key: in lower case, the folding text `is` uses. */
export const foldText = (spelling: string): string => `lower(${spelling})`;

/**
 * A grouping as SQL over the level above a `ValueLevel`: `key` is what records are grouped by (null for (empty)),
 * `order` what the groups are put in order by before the key itself, `text(key)` the group's value as it travels
 * (`GroupValue`: lower-case text, decimal text, a day, a record id; true or false for a checkbox) given SQL that refers
 * to the key, `label` a linked record's or a person's name (null for any other kind, which is named by `groupLabel`), and `spelling`
 * is, for text, the SQL of the value as it is written, without white space at either end; null for every other kind.
 * For text, `key` and `order` are both `foldText(spelling)`, so a statement that names the spelling once may fold it by
 * its alias instead.
 */
export interface GroupSql { key: string; order: string; text: (key: string) => string; label: string | null; spelling: string | null }

/**
 * The grouping `g` of `field` (whose value is of `kind`), written over the aliases of `level`: the value it needs, and
 * for a link the linked record's name (`plan.sort`, the grid's own label expression), are added to the level, so a
 * field that is also a condition, a sort or a total is still worked out once per record. Text groups by its value
 * without white space at either end (`SPACE`) in lower case, the folding text `is` uses, so `is X` matches exactly the
 * records of the group X falls in; the group is named from its `spelling` by the statement that groups; a choice by its
 * value exactly, in the field's own order with a choice no longer offered after the others; text or a choice of only
 * white space is empty, as the filter's `empty` says;
 * a number by its exact value; a checkbox by yes or no; a date by the start of its bucket, a date outside years 1 to
 * 9999 as empty; a link by the linked record, in the order of its name; a person field by the person, in the order of
 * their name (two people of one name are two groups, in the order of their ids), with an id whose person is no longer in
 * the account as empty, as the record reads it. The key and order refer to the value more than
 * once, so they are written above the level rather than added to it, where the value would be worked out again.
 */
export function groupSql(g: ReportGroup, field: FieldDef, kind: ValueKind, plan: ReadPlan, level: ValueLevel, p: Params): GroupSql {
  const value = plan.value(g.fieldId);
  if (!value) throw new Error('a grouping field the report does not read');
  const v = level.add(value.sql);
  switch (kind) {
    case 'text': {
      const spelling = `nullif(regexp_replace(${v}, '^${SPACE}+|${SPACE}+$', '', 'g'), '')`;
      const key = foldText(spelling);
      return { key, order: key, text: (k) => k, label: null, spelling };
    }
    case 'choice': {
      const key = `(case when ${v} ~ '${NOT_SPACE}' then ${v} end)`;
      return { key, order: `array_position(${p.add(field.options ?? [])}::text[], ${key})`, text: (k) => k, label: null, spelling: null };
    }
    case 'number': return { key: v, order: v, text: (k) => `trim_scale(${k})::text`, label: null, spelling: null };
    case 'checkbox': return { key: v, order: `(${v})::int`, text: (k) => k, label: null, spelling: null };
    case 'date': {
      const key = bucketSql(boundDate(v), g.bucket ?? 'day');
      return { key, order: key, text: (k) => `(${k})::text`, label: null, spelling: null };
    }
    case 'link': {
      const name = plan.sort(g.fieldId);
      if (!name) throw new Error('a link grouped by without its record name');
      const label = level.add(name.sql);
      return { key: v, order: label, text: (k) => `(${k})::text`, label, spelling: null };
    }
    case 'user': {
      const name = plan.sort(g.fieldId);
      if (!name) throw new Error('a person field grouped by without its name');
      const label = level.add(name.sql);
      const key = `(case when ${label} is null then null else ${v} end)`;
      return { key, order: label, text: (k) => `(${k})::text`, label, spelling: null };
    }
    default: throw new Error(`no grouping by a ${kind} field`);
  }
}
