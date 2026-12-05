// Turns a stored formula tree into a SQL value expression. Every form below is chosen so that it cannot raise for any
// value its inputs can hold: numbers are rounded to 10 places and kept inside ±10^15 (blank outside), division by zero
// is blank, every date read or made stays in years 1 to 9999 (blank outside; boundDate for stored dates), counts given
// to left, right and round are clamped, and text is cut to 10,000 characters wherever it can grow. Each input and each
// part of the tree appears exactly once in the SQL it is part of, so the SQL grows in step with the formula.
//
// Nothing from the formula's text reaches the SQL: field references become the read plan's own expressions for that
// field, text literals and the time zone are bound parameters, number literals are digits checked again here, and
// function and operator names are literals in this file.
import type { FormulaFn, FormulaNode, FormulaOp, FormulaType } from '@shortline/shared';
import { FORMULA_LIMITS, NUMBER_LITERAL, readFormulaConfig, typeStoredFormula, type TypedFormula } from '@shortline/shared/formula';
import type { Params } from './params.js';

export interface FormulaValue { sql: string; type: FormulaType }

export interface FormulaInputs {
  field(fieldId: string): FormulaValue | null;   // a used field's value over the current record; null when unreadable or unusable
  today: string;                                // SQL for today's date (todaySql)
  /**
   * Works out part of a long formula in a subquery of its own and gives back the SQL that reads its value. When given,
   * the compiler hands it every part STEP_HEIGHT levels above the bottom of the tree (and every STEP_HEIGHT levels
   * after that), so no single SQL expression nests deeper than that many levels of the formula, however long it is:
   * Postgres refuses an expression nested deeper than its stack allows, and a formula must never make a read fail.
   */
  step?(sql: string): string;
}

/** How many levels of a formula one SQL expression holds before the rest is worked out in a step of its own. */
export const STEP_HEIGHT = 40;

/**
 * What formulas put into one statement: the characters of their SQL, the bound values that SQL refers to, and the
 * characters of text in those values. Each copy of a formula's SQL the statement carries counts again.
 */
export interface FormulaCost { sqlLength: number; boundValues: number; valueSize: number }

/**
 * How much formula SQL and data one read may send: every formula the read plan works out, other tables' formulas
 * reached through links, lookups and rollups included, counted once for every copy the statement carries. A formula is
 * bounded on its own and a table's formulas together, but a formula is copied into the statement for every lookup,
 * rollup and link label that reads it, and again where a lookup or rollup is used by a formula or is the sort key; the
 * record store's statements must stay a size Postgres reads quickly and in modest memory.
 */
export type FormulaBudget = FormulaCost;

/**
 * Measured with JIT off on 2,000 records, with statements carrying 330,000 to 400,000 characters of formula SQL (long
 * date formulas of the table's own, looked up, used through lookups and naming linked records): a page in record order
 * in 0.15 to 0.3 s, a sorted page in 0.2 to 1.4 s, the Postgres backend peaking under 180 MB. 1,000,000 characters of
 * bound text took 0.6 s sorted and under 90 MB.
 */
export const FORMULA_BUDGET: FormulaBudget = { boundValues: 10_000, sqlLength: 400_000, valueSize: 1_000_000 };

export const NO_COST: FormulaCost = { sqlLength: 0, boundValues: 0, valueSize: 0 };

export const addCost = (a: FormulaCost, b: FormulaCost): FormulaCost =>
  ({ sqlLength: a.sqlLength + b.sqlLength, boundValues: a.boundValues + b.boundValues, valueSize: a.valueSize + b.valueSize });

const largerCost = (a: FormulaCost, b: FormulaCost): FormulaCost => ({
  sqlLength: Math.max(a.sqlLength, b.sqlLength), boundValues: Math.max(a.boundValues, b.boundValues),
  valueSize: Math.max(a.valueSize, b.valueSize),
});

/**
 * What one copy of this formula SQL carries: its length, and each bound value it refers to with the characters of that
 * value. Formula SQL holds `$` only in the positions of bound values.
 */
export function formulaCost(sql: string, p: Params): FormulaCost {
  let boundValues = 0;
  let valueSize = 0;
  for (const m of sql.matchAll(/\$(\d+)/g)) {
    const v = p.values[Number(m[1]) - 1];
    boundValues++;
    valueSize += typeof v === 'string' ? v.length : String(v).length;
  }
  return { sqlLength: sql.length, boundValues, valueSize };
}

/**
 * What one read plan has spent of its formula budget. A formula that would take the plan past any bound is not
 * admitted, and from then on no formula is: the formulas the plan reaches first stay readable and the rest do not.
 * A statement has at most one sort key, so of the copies a sort key may carry only the largest counts.
 */
export class FormulaSpend {
  private counted: FormulaCost = NO_COST;
  private sortKey: FormulaCost = NO_COST;
  private over = false;

  constructor(private readonly budget: FormulaBudget) {}

  /** True once a formula has been refused; every later one is refused too. */
  get exhausted(): boolean {
    return this.over;
  }

  /** The most formula SQL and data a statement of this plan carries: every copy counted, and the largest sort key. */
  get total(): FormulaCost {
    return addCost(this.counted, this.sortKey);
  }

  /**
   * Counts `cost` against the budget, and `sortCopy` as the copy the statement carries when it is sorted by the field
   * being worked out; false (and exhausted from then on) when they do not fit.
   */
  admit(cost: FormulaCost, sortCopy: FormulaCost = NO_COST): boolean {
    if (this.over) return false;
    const counted = addCost(this.counted, cost);
    const sortKey = largerCost(this.sortKey, sortCopy);
    const total = addCost(counted, sortKey);
    const b = this.budget;
    if (total.boundValues > b.boundValues || total.sqlLength > b.sqlLength || total.valueSize > b.valueSize) {
      this.over = true;
      return false;
    }
    this.counted = counted;
    this.sortKey = sortKey;
    return true;
  }
}

const MAX_TEXT = FORMULA_LIMITS.maxText;
/** Days from 0001-01-01 to 10000-01-01: the first day past the last date a formula may give. */
const PAST_LAST_DAY = 3652059;
const FIRST_DAY = "date '0001-01-01'";

/** Comparison operators as SQL writes them; the names come from here, never from the stored tree. */
const COMPARE: Partial<Record<FormulaOp, string>> = { '=': '=', '!=': '<>', '<': '<', '<=': '<=', '>': '>', '>=': '>=' };
const NUMBER_FNS: Partial<Record<FormulaFn, string>> = { abs: 'abs', floor: 'floor', ceil: 'ceil' };
const CASE_FNS: Partial<Record<FormulaFn, string>> = { upper: 'upper', lower: 'lower' };
const PART_FNS: Partial<Record<FormulaFn, string>> = { left: 'left', right: 'right' };
const DATE_PARTS: Partial<Record<FormulaFn, string>> = { year: 'year', month: 'month', day: 'day' };
const MIN_MAX: Partial<Record<FormulaFn, string>> = { min: 'least', max: 'greatest' };

/** A number rounded to 10 places, blank unless strictly between -10^15 and 10^15. */
export function boundNumber(sql: string): string {
  return `nullif(nullif(least(greatest(round(${sql}, 10), -1e15), 1e15), 1e15), -1e15)`;
}

/** The day before the first date a formula may read, and the day after the last. */
const BEFORE_FIRST = "date '0001-12-31 BC'";
const AFTER_LAST = "date '10000-01-01'";

/**
 * A stored date as a formula reads it: blank unless it is in years 1 to 9999. A date column can hold infinity,
 * -infinity and dates far outside that range, and date arithmetic on them raises.
 */
export function boundDate(sql: string): string {
  return `nullif(nullif(least(greatest(${sql}, ${BEFORE_FIRST}), ${AFTER_LAST}), ${BEFORE_FIRST}), ${AFTER_LAST})`;
}

/** The value as text, as & and text() and record names show it: numbers without trailing zeros, Yes or No. */
export function formulaText(v: FormulaValue): string {
  switch (v.type) {
    case 'number': return `trim_scale(round(${v.sql}, 6))::text`;
    case 'date': return `(${v.sql})::text`;
    case 'checkbox': return `case (${v.sql}) when true then 'Yes' when false then 'No' end`;
    case 'text': return v.sql;
  }
}

/** The value as read and sorted: numbers to 6 places, empty text as blank. */
export function formulaOutput(v: FormulaValue): string {
  switch (v.type) {
    case 'number': return `round(${v.sql}, 6)`;
    case 'text': return `nullif(${v.sql}, '')`;
    default: return v.sql;
  }
}

/** Today's date in the given zone, bound once; a zone Postgres no longer knows gives UTC. */
export function todaySql(p: Params, timeZone: string): string {
  return `(select core.formula_today(${p.add(timeZone)}::text))`;
}

/** A date moved by a whole number of days, blank when that leaves years 1 to 9999. */
function shiftDate(date: string, sign: '+' | '-', days: string): string {
  const offset = `least(greatest((${date} - ${FIRST_DAY}) ${sign} trunc(${days}), -1), ${PAST_LAST_DAY})`;
  return `(${FIRST_DAY} + nullif(nullif(${offset}, -1), ${PAST_LAST_DAY})::int)`;
}

/** A count for left, right and round's places, made whole and kept between `low` and `high`. */
const clampedInt = (sql: string, low: number, high: number): string => `least(greatest(trunc(${sql}), ${low}), ${high})::int`;

/** How far each node is above the bottom of its part of the tree: 0 for a value with no parts. */
function treeHeights(root: FormulaNode): Map<FormulaNode, number> {
  const heights = new Map<FormulaNode, number>();
  const parts = (n: FormulaNode): FormulaNode[] => {
    switch (n.k) {
      case 'neg': case 'not': return [n.x];
      case 'op': return [n.a, n.b];
      case 'fn': return n.args;
      default: return [];
    }
  };
  const stack: { n: FormulaNode; seen: boolean }[] = [{ n: root, seen: false }];
  while (stack.length > 0) {
    const top = stack.pop()!;
    if (!top.seen) {
      stack.push({ n: top.n, seen: true });
      for (const part of parts(top.n)) stack.push({ n: part, seen: false });
    } else {
      heights.set(top.n, parts(top.n).reduce((h, part) => Math.max(h, heights.get(part)! + 1), 0));
    }
  }
  return heights;
}

/** The SQL for a tree that has been typed; every field it uses has an input. */
function emit(typed: TypedFormula, inputs: FormulaInputs, p: Params): string {
  const kind = (n: FormulaNode): FormulaType => typed.types.get(n)!;
  const text = (n: FormulaNode): string => formulaText({ sql: sql(n), type: kind(n) });
  const heights = treeHeights(typed.ast);

  const sql = (n: FormulaNode): string => {
    const own = nodeSql(n);
    const height = heights.get(n)!;
    return inputs.step && n !== typed.ast && height > 0 && height % STEP_HEIGHT === 0 ? inputs.step(own) : own;
  };

  const nodeSql = (n: FormulaNode): string => {
    switch (n.k) {
      // The stored check already holds a literal to digits with at most one point; checked again before it is SQL.
      case 'num': return NUMBER_LITERAL.test(n.v) ? `${n.v}::numeric` : 'null::numeric';
      case 'str': return `${p.add(n.v)}::text`;
      case 'bool': return n.v ? 'true' : 'false';
      case 'field': return inputs.field(n.id)!.sql;
      case 'neg': return `(-(${sql(n.x)}))`;
      case 'not': return `(not (${sql(n.x)}))`;
      case 'op': return operator(n);
      case 'fn': return call(n);
    }
  };

  const operator = (n: Extract<FormulaNode, { k: 'op' }>): string => {
    switch (n.op) {
      case 'and': return `(${sql(n.a)} and ${sql(n.b)})`;
      case 'or': return `(${sql(n.a)} or ${sql(n.b)})`;
      case '&': return `left(coalesce(${text(n.a)}, '') || coalesce(${text(n.b)}, ''), ${MAX_TEXT})`;
      case '*': return boundNumber(`${sql(n.a)} * ${sql(n.b)}`);
      case '/': return boundNumber(`${sql(n.a)} / nullif(${sql(n.b)}, 0)`);
      case '+':
      case '-': {
        const a = kind(n.a);
        const b = kind(n.b);
        if (a === 'number' && b === 'number') return boundNumber(`${sql(n.a)} ${n.op === '+' ? '+' : '-'} ${sql(n.b)}`);
        if (a === 'date' && b === 'date') return `(${sql(n.a)} - ${sql(n.b)})::numeric`;
        if (a === 'date') return shiftDate(sql(n.a), n.op === '+' ? '+' : '-', sql(n.b));
        return shiftDate(sql(n.b), '+', sql(n.a));                 // number + date
      }
      default: return `(${sql(n.a)} ${COMPARE[n.op]!} ${sql(n.b)})`;
    }
  };

  const call = (n: Extract<FormulaNode, { k: 'fn' }>): string => {
    const [x, y, z] = n.args;
    switch (n.fn) {
      case 'if': return `case when ${sql(x!)} then ${sql(y!)} else ${sql(z!)} end`;
      case 'isblank': return kind(x!) === 'text' ? `(coalesce(${sql(x!)}, '') = '')` : `(${sql(x!)} is null)`;
      case 'round':
        return boundNumber(y ? `round(${sql(x!)}, ${clampedInt(sql(y), -14, 10)})` : `round(${sql(x!)})`);
      case 'abs':
      case 'floor':
      case 'ceil': return boundNumber(`${NUMBER_FNS[n.fn]!}(${sql(x!)})`);
      case 'min':
      case 'max': return `${MIN_MAX[n.fn]!}(${n.args.map(sql).join(', ')})`;
      case 'text': return text(x!);
      case 'upper':
      case 'lower': return `left(${CASE_FNS[n.fn]!}(${sql(x!)}), ${MAX_TEXT})`;
      case 'trim': return `btrim(${sql(x!)})`;
      case 'len': return `length(${sql(x!)})::numeric`;
      case 'left':
      case 'right': return `${PART_FNS[n.fn]!}(${sql(x!)}, ${clampedInt(sql(y!), 0, MAX_TEXT)})`;
      case 'today': return inputs.today;
      case 'year':
      case 'month':
      case 'day': return `extract(${DATE_PARTS[n.fn]!} from ${sql(x!)})`;
      case 'date': return `core.formula_date(${sql(x!)}, ${sql(y!)}, ${sql(z!)})`;
    }
  };

  return sql(typed.ast);
}

/**
 * The SQL for a formula field's stored settings over the inputs given. Null when the settings fail the stored check,
 * the tree fails the kind rules with the kinds the inputs have now (a field gone, unreadable or of another kind), the
 * kind it works out to is not the one stored, or `admit` refuses the SQL made. Every field the formula uses is worked
 * out while it is typed, before any of its own SQL is made, so `admit` is given the SQL and the position in `p` from
 * which the values this formula bound itself begin; when it refuses, those values are taken back. Parameters are left
 * in `p` only for a formula that compiles.
 */
export function compileFormula(
  config: unknown, inputs: FormulaInputs, p: Params, admit?: (sql: string, mark: number) => boolean,
): FormulaValue | null {
  const stored = readFormulaConfig(config);
  if (!stored) return null;
  const typed = typeStoredFormula(stored.ast, (id) => inputs.field(id)?.type ?? null);
  if (!typed || typed.type !== stored.resultType) return null;
  const mark = p.values.length;
  const sql = emit(typed, inputs, p);
  if (admit && !admit(sql, mark)) {
    p.values.length = mark;
    return null;
  }
  return { sql, type: typed.type };
}
