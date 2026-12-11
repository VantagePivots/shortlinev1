// How a table's records are read: the select list, the record label, the link labels, lookups and rollups that
// read from other tables, and the formulas worked out over each record. Each related table is read under the caller's
// own `view` decision on it, so a hidden field or a record outside its filter never shows through a link, and a
// formula is read only when every field it uses, directly or through other fields, can be read.
import type { CellValue, FieldDef, FormulaType, LinkConfig, PlainFieldType, RecordDto, TableDef } from '@tabulary/shared';
import { formulaRefs, plainFieldKind, readFormulaConfig, recordNameField, rollupTargetProblem } from '@tabulary/shared/formula';
import type { Decision } from '../access/authorize.js';
import { personNameSql } from '../accounts/people.js';
import { isPlainType } from '../schema/fieldTypes.js';

/** The plain type a field is read as: its own, or text for an Automatic number; null for any other field. */
const readAsPlain = (type: FieldDef['type']): PlainFieldType | null => (isPlainType(type) ? type : type === 'autonumber' ? 'text' : null);
import { columnName, formulaAlias, formulaStepAlias, labelAlias, qualified, quoteIdent } from '../tenant/names.js';
import {
  addCost, boundDate, boundNumber, compileFormula, FORMULA_BUDGET, formulaCost, formulaOutput, formulaText, FormulaSpend,
  NO_COST, todaySql, type FormulaBudget, type FormulaCost, type FormulaInputs, type FormulaValue,
} from './formulaSql.js';
import { Params } from './params.js';

export type SortCast = 'text' | 'numeric' | 'date' | 'boolean';
export interface RelatedTable { table: TableDef; decision: Decision }   // the caller's 'view' decision on that table
export type Related = ReadonlyMap<string, RelatedTable>;                // keyed by table id

/**
 * What a field's raw value turns into: a number, a link (a person too: `{ id, label }`), or the text or boolean
 * Postgres returns (dates as 'YYYY-MM-DD'); or, for an attachment field, its files, which are not in the select list and
 * are read apart (`filesOfRecords`).
 */
/** How a value is read from its row: a person is a link whose value is empty when the name is (someone no longer in the account). */
export type ReadAs = 'number' | 'link' | 'person' | 'as-is' | 'files';

/**
 * What the records are read for: the account's time zone, for today(); the formula budget, FORMULA_BUDGET when not
 * given; and, for a plan that chooses records without naming them, the fields it needs (`only`, see `buildReadPlan`)
 * and the link and person fields among them whose name it reads, to sort or group by (`labels`; none when not given).
 */
export interface ReadEnv { timeZone: string; budget?: FormulaBudget; only?: ReadonlySet<string>; labels?: ReadonlySet<string> }

export interface ReadPlan {
  fields: FieldDef[];                                       // fields this caller may read, position order
  select: string;                                           // select list over alias r
  label: string;                                            // this table's label over alias r; may read the subqueries in `from`, so use it only with them
  sort(fieldId: string): SortKey | null;                    // null for a field the caller cannot read
  value(fieldId: string): ValueSql | null;                  // a link's record id, a person's id, else exactly `sort`; null for a field the caller cannot read or files
  readAs: ReadonlyMap<string, ReadAs>;                      // keyed by field id, one entry per readable field
  from: string;                                             // the formula subqueries that follow '<T> as r'; '' when there are none
  formulaCost: FormulaCost;                                 // the most formula SQL and data one statement of this plan carries
}

export interface SortKey { sql: string; cast: SortCast }
/**
 * A field's value over alias r, as a filter, a grouping or a total reads it: a link reads as its record's id, and a person
 * field as the id stored, whether or not that person is still in the account (the filter and the grouping ask).
 */
export interface ValueSql { sql: string; cast: SortCast | 'link' }

const SORT_CAST: Record<PlainFieldType, SortCast> = {
  text: 'text', number: 'numeric', date: 'date', checkbox: 'boolean', choice: 'text',
};

const FORMULA_CAST: Record<FormulaType, SortCast> = { number: 'numeric', text: 'text', date: 'date', checkbox: 'boolean' };

const col = (fieldId: string): string => quoteIdent(columnName(fieldId));

/** Aggregate function names come from these literals only, never from stored settings. */
const MIN_MAX = { min: 'min', max: 'max' } as const;

const linkTarget = (f: FieldDef | undefined): string | null =>
  f?.type === 'link' && f.config?.kind === 'link' ? (f.config as LinkConfig).targetTableId : null;

/** Link targets and rollup child tables, sorted and unique. May include the table itself. */
export function relatedTableIds(table: TableDef): string[] {
  const ids = new Set<string>();
  for (const f of table.fields) {
    if (f.config?.kind === 'link') ids.add(f.config.targetTableId);
    else if (f.config?.kind === 'rollup') ids.add(f.config.childTableId);
  }
  return [...ids].sort();
}

/**
 * The fields of `table` a plan reading `only` needs: those, and every field a formula among them uses, directly or
 * through other formulas. A field that is not in the table is left out.
 */
export function neededFields(table: TableDef, only: ReadonlySet<string>): Set<string> {
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const needed = new Set<string>();
  const visit = (id: string): void => {
    const f = byId.get(id);
    if (!f || needed.has(id)) return;
    needed.add(id);
    if (f.type !== 'formula') return;
    const config = readFormulaConfig(f.config);
    if (config) for (const ref of formulaRefs(config.ast)) visit(ref);
  };
  for (const id of only) visit(id);
  return needed;
}

const OPEN: Decision = { allowed: true, hiddenFieldIds: new Set(), readOnlyFieldIds: new Set(), recordFilter: null };

/**
 * The field a record is named by: the shared rule (`recordNameField`), with one more condition for a chosen formula: it
 * must be one that can be worked out from the table's design as it is now. A chosen formula that can no longer be
 * worked out (a field it uses gone, damaged settings, a kind that no longer matches) counts as no choice.
 */
export function labelField(table: TableDef): FieldDef | null {
  const named = recordNameField(table.fields, table.labelFieldId);
  if (named?.type !== 'formula') return named;
  if (formulaScope(table, OPEN, plainInputs('t', table, OPEN), new Params(), { timeZone: 'UTC' }, null).formula(named)) return named;
  return recordNameField(table.fields, null);
}

function labelText(alias: string, f: FieldDef): string {
  const c = `${alias}.${col(f.id)}`;
  switch (f.type) {
    case 'number': return `trim_scale(${c})::text`;
    case 'date': return `${c}::text`;
    case 'checkbox': return `case when ${c} then 'Yes' else 'No' end`;
    default: return c;
  }
}

/**
 * A record named by its number: what a reader is told of a record whose name they may not read (one out of their sight,
 * one whose record-name field is hidden from them or blank). Stated once; `byNumberSql` is the same words in SQL.
 */
export const recordByNumber = (id: string): string => `Record ${id}`;
const byNumberSql = (idSql: string): string => `'${recordByNumber('')}' || ${idSql}::text`;

/**
 * A record's label over `alias`: the text of its record-name field `l`, or `Record <id>` when that is blank, when there
 * is none, when the reader may not see it, or when it is a formula this reader cannot have (`value` gives null).
 */
function labelOver(alias: string, l: FieldDef | null, decision: Decision, value: (f: FieldDef) => FormulaValue | null): string {
  const fallback = byNumberSql(`${alias}.id`);
  if (!l || decision.hiddenFieldIds.has(l.id)) return `(${fallback})`;
  let text: string;
  if (l.type === 'formula') {
    const v = value(l);
    if (!v) return `(${fallback})`;
    text = formulaText(v);
  } else {
    text = labelText(alias, l);
  }
  return `coalesce(nullif(btrim(${text}), ''), ${fallback})`;
}

/** A related table the caller may view, or null. */
function viewable(related: Related, tableId: string | null): RelatedTable | null {
  const r = tableId === null ? undefined : related.get(tableId);
  return r && r.decision.allowed ? r : null;
}

const readableIn = (r: RelatedTable, fieldId: string | null): FieldDef | null => {
  const f = fieldId === null ? undefined : r.table.fields.find((x) => x.id === fieldId);
  return f && !r.decision.hiddenFieldIds.has(f.id) ? f : null;
};

/**
 * What a field gives a formula. `subquery` marks a lookup or rollup: a formula reads it from a subquery of its own in
 * `from`, so it is worked out once per record however often it is used. `cost` is what the formulas inside that
 * subquery carry, counted again when a formula copies the subquery into `from`.
 */
type FormulaInput = FormulaValue & { subquery?: true; cost?: FormulaCost };

/** What the plain fields of a table the reader may see give a formula over `alias`; a date outside years 1 to 9999 reads as blank. */
function plainInputs(alias: string, table: TableDef, decision: Decision): Map<string, FormulaInput> {
  const inputs = new Map<string, FormulaInput>();
  for (const f of table.fields) {
    const as = readAsPlain(f.type);
    if (as === null || decision.hiddenFieldIds.has(f.id)) continue;
    const c = `${alias}.${col(f.id)}`;
    inputs.set(f.id, { sql: as === 'date' ? boundDate(c) : c, type: plainFieldKind(as)! });
  }
  return inputs;
}

interface FormulaScope {
  formula(f: FieldDef): FormulaValue | null;   // the formula's value, or null when it is unreadable here
  readonly from: string[];                     // the subqueries the formulas worked out so far need, in order
}

/** Where a scope's formulas are counted: each formula's cost is offered once it is compiled, and refused ones are unreadable. */
interface FormulaCounter {
  readonly exhausted: boolean;
  admit(cost: FormulaCost): boolean;
}

/**
 * Adds up the formulas of a related table worked out for one field, so the field can be counted as a whole once it is
 * known how often the statement copies it. Admits everything while the plan's budget is not spent.
 */
class FieldTally implements FormulaCounter {
  cost: FormulaCost = NO_COST;
  constructor(private readonly spend: FormulaSpend) {}
  get exhausted(): boolean {
    return this.spend.exhausted;
  }
  admit(cost: FormulaCost): boolean {
    this.cost = addCost(this.cost, cost);
    return true;
  }
}

/**
 * The formulas of one table worked out over one alias under one decision. Each formula is compiled at most once; a
 * formula met again while it is being compiled is in a loop. Each compiled formula is worked out in its own
 * `cross join lateral (… offset 0)` subquery, after the lookups and rollups it uses and its own steps. With a counter,
 * each formula's cost is offered to it: the formula's SQL (its steps included) with the values that SQL refers to, and
 * the formulas inside each lookup or rollup subquery it is the first to copy into `from`. One the counter refuses is
 * unreadable, as is every formula after it; null counts nothing.
 */
function formulaScope(
  table: TableDef, decision: Decision, inputs: ReadonlyMap<string, FormulaInput>, p: Params, env: ReadEnv,
  counter: FormulaCounter | null,
): FormulaScope {
  const visible = (f: FieldDef | undefined): f is FieldDef => f !== undefined && !decision.hiddenFieldIds.has(f.id);
  const from: string[] = [];
  const lifted = new Set<string>();
  const formulas = new Map<string, FormulaValue | null | 'compiling'>();
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  let today: string | null = null;
  /** Where today's bound value is in `p`, so a formula refused after binding it can take it back. */
  let todayAt = 0;
  /** The steps of the formula being compiled: subqueries that go into `from` just before it, if it compiles. */
  let steps: { fieldId: string; sql: string[] } | null = null;
  const lateral = (alias: string, sql: string): string => {
    from.push(` cross join lateral (select ${sql} as v offset 0) as ${quoteIdent(alias)}`);
    return `${quoteIdent(alias)}.v`;
  };
  const formulaInputs: FormulaInputs = {
    field(fieldId) {
      const f = byId.get(fieldId);
      if (!visible(f)) return null;
      if (f.type !== 'formula') {
        const input = inputs.get(f.id);
        return input ? { sql: input.subquery ? `${quoteIdent(formulaAlias(f.id))}.v` : input.sql, type: input.type } : null;
      }
      return formula(f);
    },
    get today() {
      if (today === null) {
        todayAt = p.values.length;
        today = todaySql(p, env.timeZone);
      }
      return today;
    },
    step(sql) {
      const own = steps!;
      own.sql.push(sql);
      return `${quoteIdent(formulaStepAlias(own.fieldId, own.sql.length))}.v`;
    },
  };
  /** The lookups and rollups this formula uses that no formula before it has put into `from`, in the order it uses them. */
  const liftedBy = (f: FieldDef): string[] =>
    formulaRefs(readFormulaConfig(f.config)!.ast).filter((id) => inputs.get(id)?.subquery === true && !lifted.has(id));
  const formula = (f: FieldDef): FormulaValue | null => {
    const known = formulas.get(f.id);
    if (known === 'compiling') return null;
    if (known !== undefined) return known;
    if (counter?.exhausted) {
      formulas.set(f.id, null);
      return null;
    }
    formulas.set(f.id, 'compiling');
    const outer = steps;
    const own = { fieldId: f.id, sql: [] as string[] };
    steps = own;
    const admit = (sql: string, mark: number): boolean => {
      if (!counter) return true;
      let cost = own.sql.reduce((sum, step) => addCost(sum, formulaCost(step, p)), formulaCost(sql, p));
      for (const id of liftedBy(f)) cost = addCost(cost, inputs.get(id)!.cost ?? NO_COST);
      if (counter.admit(cost)) return true;
      // The values this formula bound are taken back; today's is among them when this formula bound it first.
      if (today !== null && todayAt >= mark) today = null;
      return false;
    };
    let compiled: FormulaValue | null;
    try {
      compiled = compileFormula(f.config, formulaInputs, p, admit);
    } finally {
      steps = outer;
    }
    let value: FormulaValue | null = null;
    if (compiled) {
      // The lookups and rollups it uses are read once per record, ahead of it, then its steps in the order made.
      for (const id of liftedBy(f)) {
        lifted.add(id);
        lateral(formulaAlias(id), inputs.get(id)!.sql);
      }
      own.sql.forEach((sql, i) => lateral(formulaStepAlias(f.id, i + 1), sql));
      value = { sql: lateral(formulaAlias(f.id), compiled.sql), type: compiled.type };
    }
    formulas.set(f.id, value);
    return value;
  };
  return { formula, from };
}

/**
 * Runs an attempt that may bind values in `p`. When it gives null, the SQL it built is not used, so every value it
 * bound is taken back: a bound value no SQL refers to makes Postgres refuse the whole query. `Params` hands out
 * positions in order and keeps nothing else, so dropping the values bound since the attempt began is enough.
 */
function keepingParamsOnlyIfUsed<T>(p: Params, attempt: () => T | null): T | null {
  const mark = p.values.length;
  const result = attempt();
  if (result === null) p.values.length = mark;
  return result;
}

/**
 * The plan for reading a table's records as this caller. A formula is compiled from its stored tree over the inputs
 * the plan itself reads, so it sees exactly what the caller may see; it is unreadable (left out of `fields`, `select`
 * and sorting) when its settings fail their check, it uses a field that is gone, hidden or unreadable, it is part of a
 * loop, or the kind it works out to is not the one stored. Each readable formula is worked out once per record in its
 * own `cross join lateral (… offset 0)` subquery, which `from` holds in an order where a formula follows every formula
 * it uses; a lookup or rollup a formula uses is read once per record the same way, and a formula too long for one SQL
 * expression is worked out in steps of its own just before it. A formula that is not readable (one in a loop, one that
 * uses a field that no longer exists, …) adds nothing to `from`. A person field whose name is read looks it up in the
 * select list (a person field is never a formula's input), so a statement that keeps a page looks names up for that
 * page only, unless it sorts by the name. A table with no readable formula has `from` ''.
 *
 * A related table read under another alias (a link's target as `t`, a rollup's child table as `c`) gets the same
 * subqueries over that alias inside the subquery that reads it, built under the caller's decision on that table and
 * only for the formulas that subquery needs: a formula record name, a looked-up formula, a totalled formula.
 *
 * The formulas one plan works out, those of related tables included, share one budget (`env.budget`, FORMULA_BUDGET
 * when not given) of SQL, bound values and their text, counted for every copy the statement carries (`formulaCost`).
 * A lookup, rollup or link label is counted as a whole with the formulas it reads: once for the select list, and once
 * more as the possible sort key (only the largest such copy counts, as a statement has one sort key). A lookup or
 * rollup a formula uses is counted again with the first formula that copies it into `from`. Formulas are worked out in
 * a fixed order: the lookups, rollups and link labels of the table's fields in position order (with the formulas each
 * reads), then the table's own formulas in position order, each after the formulas it uses. The first that does not
 * fit is unreadable, as is every formula after it and everything that needs one of them, exactly as for a damaged
 * formula. A plan within the budget is the same as it would be with no budget at all.
 *
 * With `env.only`, the plan chooses records and names none of them: it reads only the fields `neededFields` gives,
 * compiles only the formulas among them (so `from` holds only their subqueries), and has no record label (`label` is
 * '' and the select list has no `_label`). A link or person field of `only` reads its name only when it is in
 * `env.labels`; any other has just its id (in `select` and `value`) and no `sort`, so nothing is bound for a name no
 * statement reads. It spends the budget in the same order over fewer formulas, so it reads every field of
 * `only` that the plan without it reads. Without `only` nothing here changes.
 */
export function buildReadPlan(
  accountId: string, table: TableDef, decision: Decision, related: Related, p: Params, env: ReadEnv,
): ReadPlan {
  const spend = new FormulaSpend(env.budget ?? FORMULA_BUDGET);
  const needed = env.only ? neededFields(table, env.only) : null;
  const filter = (d: Decision): string => (d.recordFilter ? ` and ${p.fragment(d.recordFilter)}` : '');
  const visible = (f: FieldDef | undefined): f is FieldDef => f !== undefined && !decision.hiddenFieldIds.has(f.id);
  /** A field this plan reads, as far as `only` goes: every visible field without it. */
  const wanted = (f: FieldDef): boolean => visible(f) && (needed === null || needed.has(f.id));
  /**
   * A formula of a related table worked out over `alias`, with the subqueries it needs and what they cost; null when it
   * is unreadable there or does not fit. The field that reads it carries that subquery in the select list, and again
   * when it is the sort key.
   */
  const relatedFormula = (r: RelatedTable, alias: string, f: FieldDef) => keepingParamsOnlyIfUsed(p, () => {
    const tally = new FieldTally(spend);
    const scope = formulaScope(r.table, r.decision, plainInputs(alias, r.table, r.decision), p, env, tally);
    const value = scope.formula(f);
    if (!value || !spend.admit(tally.cost, tally.cost)) return null;
    return { value, from: scope.from.join(''), cost: tally.cost };
  });

  /** How a field other than a formula is read, and what it gives a formula; null when this caller cannot read it. */
  const readField = (f: FieldDef): { select: string[]; readAs: ReadAs; sort: SortKey | null; input?: FormulaInput } | null => {
    const c = col(f.id);
    const config = f.config;

    // Files are read apart from the record row, and a record cannot be sorted by them.
    if (f.type === 'attachment') return { select: [], readAs: 'files', sort: null };
    const plain = readAsPlain(f.type);
    if (plain !== null) {
      return {
        select: [plain === 'date' ? `r.${c}::text as ${c}` : `r.${c}`],
        readAs: plain === 'number' ? 'number' : 'as-is',
        sort: { sql: `r.${c}`, cast: SORT_CAST[plain] },
      };
    }
    if (f.type === 'link' && config?.kind === 'link') {
      // A plan that chooses records reads a link's name only when asked to: its name may bind values.
      if (needed !== null && !env.labels?.has(f.id)) return { select: [`r.${c}::text as ${c}`], readAs: 'link', sort: null };
      const target = viewable(related, config.targetTableId);
      let label = byNumberSql(`r.${c}`);
      if (target) {
        const l = labelField(target.table);
        const named = l?.type === 'formula' && !target.decision.hiddenFieldIds.has(l.id) ? relatedFormula(target, 't', l) : null;
        label = `coalesce((select ${labelOver('t', l, target.decision, () => named?.value ?? null)} from ${qualified(accountId, target.table.id)} as t`
          + `${named?.from ?? ''} where t.id = r.${c}${filter(target.decision)}), ${byNumberSql(`r.${c}`)})`;
      }
      const shownLabel = `case when r.${c} is null then null else ${label} end`;
      return {
        select: [`r.${c}::text as ${c}`, `${shownLabel} as ${quoteIdent(labelAlias(f.id))}`],
        readAs: 'link',
        sort: { sql: shownLabel, cast: 'text' },
      };
    }
    if (f.type === 'user') {
      // A plan that chooses records reads a person's name only when asked to, as for a link.
      if (needed !== null && !env.labels?.has(f.id)) return { select: [`r.${c}::text as ${c}`], readAs: 'link', sort: null };
      // The name is looked up in this account only, so an id of anyone else's reads as no one; and so does the id of a
      // person no longer in it, whose value then reads as empty too (`rowToDto`). The name is one expression of the
      // select list, so a statement that sorts by something else and keeps a page looks it up for the records it keeps
      // alone; a sort by it looks it up for every record, as the sort needs.
      const name = `(select ${personNameSql('u')} from core.users as u where u.id = r.${c} and u.account_id = ${p.add(accountId)}::uuid)`;
      return {
        select: [`r.${c}::text as ${c}`, `${name} as ${quoteIdent(labelAlias(f.id))}`],
        readAs: 'person',
        sort: { sql: name, cast: 'text' },
      };
    }
    if (f.type === 'lookup' && config?.kind === 'lookup') {
      const link = table.fields.find((x) => x.id === config.linkFieldId);
      if (!visible(link)) return null;
      const target = viewable(related, linkTarget(link));
      const shown = target ? readableIn(target, config.targetFieldId) : null;
      if (!target || !shown) return null;
      let value: string;
      let kind: FormulaType;
      let inner = '';
      let cost = NO_COST;
      const shownPlain = readAsPlain(shown.type);
      if (shownPlain !== null) {
        value = `t.${col(shown.id)}`;
        kind = plainFieldKind(shownPlain)!;
      } else if (shown.type === 'formula') {
        // Its kind is the one its tree works out to over the target table as it is now.
        const made = relatedFormula(target, 't', shown);
        if (!made) return null;
        value = formulaOutput(made.value);
        kind = made.value.type;
        inner = made.from;
        cost = made.cost;
      } else {
        return null;
      }
      const from = ` from ${qualified(accountId, target.table.id)} as t${inner} where t.id = r.${col(link.id)}${filter(target.decision)})`;
      const looked = `(select ${value}${from}`;
      const input = kind === 'date' ? boundDate(looked) : shown.type === 'formula' && kind === 'number' ? boundNumber(looked) : looked;
      return {
        select: [`(select ${kind === 'date' ? `${value}::text` : value}${from} as ${c}`],
        readAs: kind === 'number' ? 'number' : 'as-is',
        sort: { sql: looked, cast: FORMULA_CAST[kind] },
        input: { sql: input, type: kind, subquery: true, cost },
      };
    }
    if (f.type === 'rollup' && config?.kind === 'rollup') {
      const child = viewable(related, config.childTableId);
      const link = child ? readableIn(child, config.linkFieldId) : null;
      if (!child || !link || linkTarget(link) !== table.id) return null;
      let agg: string;
      let isDate = false;
      let inner = '';
      let cost = NO_COST;
      if (config.fn === 'count') {
        agg = 'count(*)::numeric';
      } else {
        // What may be totalled, and by which functions, is the shared rule; a formula's compiled kind is its stored one.
        const t = readableIn(child, config.targetFieldId);
        if (!t || rollupTargetProblem(config.fn, t, child.table.fields) !== null) return null;
        let tc: string;
        if (t.type === 'formula') {
          // Totals the formula's value as it reads, so a total matches the values shown.
          const made = relatedFormula(child, 'c', t);
          if (!made) return null;
          tc = formulaOutput(made.value);
          isDate = made.value.type === 'date';
          inner = made.from;
          cost = made.cost;
        } else {
          tc = `c.${col(t.id)}`;
          isDate = t.type === 'date';
        }
        if (config.fn === 'sum') agg = `coalesce(sum(${tc}), 0)`;
        else if (config.fn === 'avg') agg = `round(avg(${tc}), 6)`;
        else agg = `${MIN_MAX[config.fn]}(${tc})`;
      }
      const from = ` from ${qualified(accountId, child.table.id)} as c${inner} where c.${col(link.id)} = r.id${filter(child.decision)})`;
      const value = `(select ${agg}${from}`;
      return {
        select: [`(select ${isDate ? `${agg}::text` : agg}${from} as ${c}`],
        readAs: isDate ? 'as-is' : 'number',
        sort: { sql: value, cast: isDate ? 'date' : 'numeric' },
        input: { sql: isDate ? boundDate(value) : boundNumber(value), type: isDate ? 'date' : 'number', subquery: true, cost },
      };
    }
    return null;
  };

  const readAs = new Map<string, ReadAs>();
  const sorts = new Map<string, SortKey>();
  const linkIds = new Map<string, ValueSql>();
  const selects = new Map<string, string[]>();
  /**
   * What each readable field other than a link and a formula gives a formula, with numbers and dates bounded the way
   * a formula's own are (so a date outside years 1 to 9999 reads as blank).
   */
  const inputs = plainInputs('r', table, decision);
  const select = ['r.id::text as id', 'r.version', 'r.created_at', 'r.updated_at', ''];   // the label goes last, once formulas are known

  for (const f of table.fields) {
    if (!wanted(f) || f.type === 'formula') continue;
    // Whatever binds values for a field that turns out unreadable gives them back, so none is left without SQL using it.
    const read = keepingParamsOnlyIfUsed(p, () => readField(f));
    if (!read) continue;
    selects.set(f.id, read.select);
    readAs.set(f.id, read.readAs);
    if (read.sort) sorts.set(f.id, read.sort);
    if (read.readAs === 'link' || read.readAs === 'person') linkIds.set(f.id, { sql: `r.${col(f.id)}`, cast: 'link' });
    if (read.input) inputs.set(f.id, read.input);
  }

  const scope = formulaScope(table, decision, inputs, p, env, spend);
  const fields: FieldDef[] = [];
  for (const f of table.fields) {
    if (!wanted(f)) continue;
    if (f.type === 'formula') {
      const value = scope.formula(f);
      if (!value) continue;
      const out = formulaOutput(value);
      selects.set(f.id, [`${value.type === 'date' ? `${out}::text` : out} as ${col(f.id)}`]);
      readAs.set(f.id, value.type === 'number' ? 'number' : 'as-is');
      sorts.set(f.id, { sql: out, cast: FORMULA_CAST[value.type] });
    }
    const items = selects.get(f.id);
    if (!items) continue;
    select.push(...items);
    fields.push(f);
  }

  let label = '';
  if (needed === null) {
    label = labelOver('r', labelField(table), decision, scope.formula);
    select[4] = `${label} as _label`;
  } else {
    select.splice(4, 1);
  }
  return {
    fields,
    select: select.join(', '),
    label,
    readAs,
    sort: (fieldId: string) => sorts.get(fieldId) ?? null,
    value: (fieldId: string) => linkIds.get(fieldId) ?? sorts.get(fieldId) ?? null,
    from: scope.from.join(''),
    formulaCost: spend.total,
  };
}

/** A person field's value from its id and name: empty when no name was found, as for someone no longer in the account. */
const personValue = (id: unknown, name: unknown): { id: string; label: string } | null =>
  (name === null || name === undefined ? null : { id: String(id), label: String(name) });

export function rowToDto(plan: ReadPlan, row: Record<string, unknown>): RecordDto {
  const values: Record<string, CellValue> = {};
  for (const f of plan.fields) {
    const raw = row[columnName(f.id)];
    const as = plan.readAs.get(f.id) ?? 'as-is';
    // Filled in by the store from the files statement; a record holding none reads [].
    if (as === 'files') values[f.id] = [];
    else if (raw === null || raw === undefined) values[f.id] = null;
    else if (as === 'number') values[f.id] = Number(raw);
    else if (as === 'link') values[f.id] = { id: String(raw), label: String(row[labelAlias(f.id)]) };
    else if (as === 'person') values[f.id] = personValue(raw, row[labelAlias(f.id)]);
    else values[f.id] = raw as string | boolean;
  }
  return {
    id: row.id as string,
    version: row.version as number,
    values,
    label: row._label as string,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

/** A row with every value as the database gave it: a number is its decimal text (`rowToDto` makes it a JavaScript number). Files are filled in by the store. */
export function rowToExport(
  plan: ReadPlan, row: Record<string, unknown>,
): { id: string; values: Record<string, string | boolean | { id: string; label: string } | [] | null> } {
  const values: Record<string, string | boolean | { id: string; label: string } | [] | null> = {};
  for (const f of plan.fields) {
    const raw = row[columnName(f.id)];
    const as = plan.readAs.get(f.id) ?? 'as-is';
    if (as === 'files') values[f.id] = [];
    else if (raw === null || raw === undefined) values[f.id] = null;
    else if (as === 'link') values[f.id] = { id: String(raw), label: String(row[labelAlias(f.id)]) };
    else if (as === 'person') values[f.id] = personValue(raw, row[labelAlias(f.id)]);
    else if (as === 'number') values[f.id] = String(raw);
    else values[f.id] = raw as string | boolean;
  }
  return { id: row.id as string, values };
}
