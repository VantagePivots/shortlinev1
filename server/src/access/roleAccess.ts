// What a role gives its people, worked out from the role as stored and the app's tables as they are now. Every request
// of a role holder reads both afresh (`resolveAppContext`), so a role or a table changed under an open page takes effect
// at the next request.
import type { Filter, RoleBody, TableDef } from '@shortline/shared';
import { filterProblems } from '@shortline/shared/filter';
import { isCalculatedFieldType } from '@shortline/shared/formula';
import { fillsOf, hiddenBy, ruleFields } from '@shortline/shared/roles';
import { filterSql } from '../records/filterSql.js';
import { Marks } from '../records/params.js';
import { columnName, quoteIdent } from '../tenant/names.js';
import type { SqlFragment } from './authorize.js';
import type { TableAccess } from './context.js';

/** What a rule is written for: the account (for the people it names), today in its time zone (for periods), and who `is me` is. */
export interface RuleEnv { accountId: string; today: string; me: string }

/**
 * A record rule as a condition over the table's own columns, unqualified, or null for no conditions. Unqualified, it
 * stands in the table's own statement (`… as r where`), in a delete (`where id = $1 and`), and inside a lookup's,
 * rollup's or link label's subquery over the other table, where the innermost table is the one it reads. Every value
 * is bound and each is marked `?`. It does not run the filter model's checks, which `roleAccess` runs first; it throws
 * when `filterSql` cannot write the rule (a condition on a field that is not one of `ruleFields`).
 */
export function ruleFragment(rule: Filter, table: TableDef, env: RuleEnv): SqlFragment | null {
  const refs = new Map(ruleFields(table).map((f) => [f.id, quoteIdent(columnName(f.id))]));
  const marks = new Marks();
  const sql = filterSql(rule, refs, marks, {
    accountId: env.accountId, table, tables: new Map(), today: env.today, recordId: 'id', me: env.me, bare: true,
  });
  return sql === null ? null : { sql, params: marks.values };
}

/** How a table's record rule fits the table as it is now: no rule (every record), the rule as SQL, or a rule that no longer fits. */
type RuleFit = { kind: 'all' } | { kind: 'rule'; fragment: SqlFragment } | { kind: 'unfit' };

/**
 * The rule as SQL when it still fits the table as it is now, with nothing hidden from the role that it names. It is
 * judged as a save of the role would judge it (`filterProblems` in `save` mode), so a choice that has been removed from
 * its field, or a test the field's kind no longer has, does not fit. A rule with no conditions is every record.
 */
function fittingRule(rule: Filter | null, table: TableDef, hidden: ReadonlySet<string>, tables: ReadonlyMap<string, TableDef>, env: RuleEnv): RuleFit {
  if (rule === null) return { kind: 'all' };
  if (Object.keys(filterProblems(rule, { fields: table.fields, tables }, 'save')).length > 0) return { kind: 'unfit' };
  const usable = new Set(ruleFields(table).map((f) => f.id));
  if (rule.conditions.some((c) => !usable.has(c.fieldId) || hidden.has(c.fieldId))) return { kind: 'unfit' };
  let fragment: SqlFragment | null;
  try {
    fragment = ruleFragment(rule, table, env);
  } catch {
    return { kind: 'unfit' };
  }
  return fragment === null ? { kind: 'all' } : { kind: 'rule', fragment };
}

/**
 * What a role gives each table it names that still exists; a table whose rule does not fit it as it is now is left out,
 * so the role cannot open it until the rule is mended. It works to a fixed point: what the role hides is worked out
 * over the tables still open (`hiddenBy`), each table whose rule does not fit against that is left out, and again,
 * until nothing more is left out; so a field that reads a table left out (a link to it, a rollup over it) is hidden.
 * `role` is the body as `readStoredRole` read it.
 */
export function roleAccess(role: RoleBody, tables: readonly TableDef[], env: RuleEnv): Map<string, TableAccess> {
  const byId = new Map(tables.map((t) => [t.id, t]));
  const open: RoleBody = { tables: Object.fromEntries(Object.entries(role.tables).filter(([id]) => byId.has(id))) };
  for (;;) {
    const hidden = hiddenBy(open, tables);
    const filters = new Map<string, SqlFragment | null>();
    const misfits: string[] = [];
    for (const [id, entry] of Object.entries(open.tables)) {
      const fit = fittingRule(entry.records, byId.get(id)!, hidden.get(id)!, byId, env);
      if (fit.kind === 'unfit') misfits.push(id);
      else filters.set(id, fit.kind === 'rule' ? fit.fragment : null);
    }
    if (misfits.length > 0) {
      for (const id of misfits) delete open.tables[id];
      continue;
    }
    const out = new Map<string, TableAccess>();
    for (const [id, entry] of Object.entries(open.tables)) {
      const table = byId.get(id)!;
      const hiddenHere = hidden.get(id)!;
      const readOnly = table.fields
        .filter((f) => entry.fields[f.id] === 'readOnly' && !isCalculatedFieldType(f.type) && !hiddenHere.has(f.id))
        .map((f) => f.id);
      out.set(id, {
        add: entry.add, change: entry.change, delete: entry.delete, export: entry.export,
        hidden: hiddenHere, readOnly: new Set(readOnly), recordFilter: filters.get(id) ?? null, fills: fillsOf(entry.records, table),
      });
    }
    return out;
  }
}
