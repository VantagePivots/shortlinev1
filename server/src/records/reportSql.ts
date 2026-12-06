// The SQL pieces a report is built from beyond the read plan's own: the level that works out each value a report
// needs once per record, and its totals. Aggregate names come from the literals here, never from a stored report.
import type { ReportTotal, TotalFn } from '@shortline/shared';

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
