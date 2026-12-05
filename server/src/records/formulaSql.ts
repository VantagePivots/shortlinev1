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
import { FORMULA_LIMITS, readFormulaConfig, typeStoredFormula, type TypedFormula } from '@shortline/shared/formula';
import { NUMBER_PATTERN } from '../lib/common.js';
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
 * How much of one read the formulas may take: the values they bind and the characters of SQL they make, counted over
 * every formula the read plan works out, other tables' formulas reached through links, lookups and rollups included
 * (each time it is worked out). Each formula is bounded on its own and a table's formulas together, but a formula is
 * worked out again for every lookup, rollup and link label that reads it, and the record store's statements must stay
 * a size Postgres reads quickly and in modest memory.
 */
export interface FormulaBudget { boundValues: number; sqlLength: number }

/**
 * Measured on a table of 2,000 records whose formulas make about 390,000 characters of SQL: a page in record order in
 * about 0.2 s and a sorted page in about 1.7 s, the Postgres backend peaking under 150 MB. Twice that SQL roughly
 * doubles both and nears 300 MB.
 */
export const FORMULA_BUDGET: FormulaBudget = { boundValues: 10_000, sqlLength: 400_000 };

/**
 * What one read plan has spent of its formula budget. A formula that would take the plan past either bound is not
 * admitted, and from then on no formula is: the formulas the plan reaches first stay readable and the rest do not.
 */
export class FormulaSpend {
  private values = 0;
  private length = 0;
  private over = false;

  constructor(private readonly budget: FormulaBudget) {}

  /** True once a formula has been refused; every later one is refused too. */
  get exhausted(): boolean {
    return this.over;
  }

  /** Counts a formula's SQL and bound values against the budget; false (and exhausted from then on) when they do not fit. */
  admit(sqlLength: number, boundValues: number): boolean {
    if (this.over) return false;
    if (this.values + boundValues > this.budget.boundValues || this.length + sqlLength > this.budget.sqlLength) {
      this.over = true;
      return false;
    }
    this.values += boundValues;
    this.length += sqlLength;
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
      case 'num': return NUMBER_PATTERN.test(n.v) && !n.v.startsWith('-') ? `${n.v}::numeric` : 'null::numeric';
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
