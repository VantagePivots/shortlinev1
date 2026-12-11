import type {
  FieldDef, FormulaConfig, FormulaFn, FormulaNode, FormulaOp, FormulaType, RollupFn, TableDef,
} from '../types.js';
import { ATTACHMENT_CANT, attachmentInFormula } from '../files.js';
import { PERSON_CANT, personInFormula } from '../people.js';
import { isPlainFieldType, isReadAsPlainFieldType, plainFieldKind } from './fields.js';
import { FORMULA_FUNCTIONS, isFormulaFn } from './functions.js';
import { FORMULA_LIMITS, NUMBER_LITERAL, echoText, type FormulaError } from './limits.js';
import { parseFormula, type Expr } from './parse.js';

/** What a formula can see: its own table's fields, the app's tables, and which formula is being changed. */
export interface FormulaScope {
  fields: readonly FieldDef[];                     // the formula's own table
  tables: ReadonlyMap<string, TableDef>;           // the app's tables by id, for the kinds of lookups and rollups
  selfId: string | null;                           // the formula being changed; null when adding
}

export type FormulaCheck =
  | { ok: true; ast: FormulaNode; resultType: FormulaType }
  | { ok: false; error: FormulaError };

/** A formula's settings as stored: the text is rebuilt from the tree on every read. */
export type StoredFormula = Omit<FormulaConfig, 'expression'>;

export interface TypedFormula { ast: FormulaNode; type: FormulaType; types: ReadonlyMap<FormulaNode, FormulaType> }

const RESULT_TYPES: ReadonlySet<string> = new Set<FormulaType>(['number', 'text', 'date', 'checkbox']);
const OPS: ReadonlySet<string> = new Set<FormulaOp>(['or', 'and', '=', '!=', '<', '<=', '>', '>=', '&', '+', '-', '*', '/']);
const COMPARE: ReadonlySet<FormulaOp> = new Set<FormulaOp>(['=', '!=', '<', '<=', '>', '>=']);
const MAX_ID = 64;

/** How many parts each function takes: the fewest and the most. */
const ARITY: Record<FormulaFn, readonly [number, number]> = {
  if: [3, 3], isblank: [1, 1], round: [1, 2], abs: [1, 1], floor: [1, 1], ceil: [1, 1], min: [2, Infinity],
  max: [2, Infinity], text: [1, 1], upper: [1, 1], lower: [1, 1], trim: [1, 1], len: [1, 1], left: [2, 2],
  right: [2, 2], today: [0, 0], year: [1, 1], month: [1, 1], day: [1, 1], date: [3, 3],
};

/** The kind each part must be, for the functions whose parts have a fixed kind. */
const PARTS: Partial<Record<FormulaFn, readonly FormulaType[]>> = {
  round: ['number', 'number'], abs: ['number'], floor: ['number'], ceil: ['number'],
  upper: ['text'], lower: ['text'], trim: ['text'], len: ['text'], left: ['text', 'number'], right: ['text', 'number'],
  year: ['date'], month: ['date'], day: ['date'], date: ['number', 'number', 'number'],
};

/** The kind of result, for the functions whose result does not depend on their parts. */
const RESULTS: Partial<Record<FormulaFn, FormulaType>> = {
  isblank: 'checkbox', round: 'number', abs: 'number', floor: 'number', ceil: 'number', len: 'number', year: 'number',
  month: 'number', day: 'number', text: 'text', upper: 'text', lower: 'text', trim: 'text', left: 'text', right: 'text',
  today: 'date', date: 'date',
};

const USAGE = new Map(FORMULA_FUNCTIONS.map((f) => [f.name, f.usage]));

/** Each kind as it reads in a sentence. */
const WORD: Record<FormulaType, string> = { number: 'a number', text: 'text', date: 'a date', checkbox: 'yes/no' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ---------------------------------------------------------------------------------------------------------------
// Stored trees

/**
 * A fresh copy of a stored tree with only the parts each node may have, or null when anything in it could not have come
 * from a typed formula. `count` bounds the work on any input; `nest` counts the functions, minus signs and nots above.
 */
function copyNode(raw: unknown, count: { n: number }, nest: number): FormulaNode | null {
  if (++count.n > FORMULA_LIMITS.maxNodes || !isRecord(raw)) return null;
  switch (raw.k) {
    case 'num':
      return typeof raw.v === 'string' && NUMBER_LITERAL.test(raw.v) ? { k: 'num', v: raw.v } : null;
    case 'str':
      return typeof raw.v === 'string' && raw.v.length <= FORMULA_LIMITS.maxLength && !raw.v.includes('\0') ? { k: 'str', v: raw.v } : null;
    case 'bool':
      return typeof raw.v === 'boolean' ? { k: 'bool', v: raw.v } : null;
    case 'field':
      return typeof raw.id === 'string' && raw.id.length >= 1 && raw.id.length <= MAX_ID ? { k: 'field', id: raw.id } : null;
    case 'neg':
    case 'not': {
      if (nest >= FORMULA_LIMITS.maxNesting) return null;
      const x = copyNode(raw.x, count, nest + 1);
      return x && { k: raw.k, x };
    }
    case 'op': {
      if (typeof raw.op !== 'string' || !OPS.has(raw.op)) return null;
      const a = copyNode(raw.a, count, nest);
      if (!a) return null;
      const b = copyNode(raw.b, count, nest);
      return b && { k: 'op', op: raw.op as FormulaOp, a, b };
    }
    case 'fn': {
      if (nest >= FORMULA_LIMITS.maxNesting || typeof raw.fn !== 'string' || !isFormulaFn(raw.fn)) return null;
      const fn = raw.fn;
      const raws = raw.args;
      if (!Array.isArray(raws)) return null;
      const [least, most] = ARITY[fn];
      if (raws.length < least || raws.length > most || raws.length > FORMULA_LIMITS.maxNodes) return null;
      const args: FormulaNode[] = [];
      for (let i = 0; i < raws.length; i++) {
        const arg = copyNode(raws[i], count, nest + 1);
        if (!arg) return null;
        args.push(arg);
      }
      return { k: 'fn', fn, args };
    }
    default:
      return null;
  }
}

/**
 * Checks a formula's stored settings before they are trusted. Accepts only `kind: 'formula'`, one of the four result
 * kinds and a tree a typed formula could have produced; returns a fresh copy of those keys only, or null.
 */
export function readFormulaConfig(raw: unknown): StoredFormula | null {
  if (!isRecord(raw) || raw.kind !== 'formula') return null;
  if (typeof raw.resultType !== 'string' || !RESULT_TYPES.has(raw.resultType)) return null;
  const ast = copyNode(raw.ast, { n: 0 }, 0);
  return ast && { kind: 'formula', ast, resultType: raw.resultType as FormulaType };
}

/** The field ids a tree uses, each once, in order of first use. */
export function formulaRefs(ast: FormulaNode): string[] {
  const seen = new Set<string>();
  const stack: FormulaNode[] = [ast];
  while (stack.length > 0) {
    const n = stack.pop()!;
    switch (n.k) {
      case 'field': seen.add(n.id); break;
      case 'neg': case 'not': stack.push(n.x); break;
      case 'op': stack.push(n.b, n.a); break;
      case 'fn': for (let i = n.args.length - 1; i >= 0; i--) stack.push(n.args[i]!); break;
      default: break;
    }
  }
  return [...seen];
}

/** How many parts a tree has: every value, operator and function counts one. */
export function formulaNodeCount(ast: FormulaNode): number {
  let n = 0;
  const stack: FormulaNode[] = [ast];
  while (stack.length > 0) {
    const node = stack.pop()!;
    n++;
    switch (node.k) {
      case 'neg': case 'not': stack.push(node.x); break;
      case 'op': stack.push(node.a, node.b); break;
      case 'fn': stack.push(...node.args); break;
      default: break;
    }
  }
  return n;
}

/** The parts of a field's formula as stored; 0 for a field that is not a formula or whose settings fail the stored check. */
function storedNodeCount(field: FieldDef): number {
  const stored = field.type === 'formula' ? readFormulaConfig(field.config) : null;
  return stored ? formulaNodeCount(stored.ast) : 0;
}

export const TABLE_FORMULAS_TOO_LARGE = "This table's formulas are too large together. Shorten a formula or remove one.";

/**
 * Whether a table's formulas stay within `maxTableNodes` together once this tree is added (selfId null) or replaces the
 * formula `selfId`. A table already over the bound may still have a formula made no larger.
 */
function tableBudgetProblem(ast: FormulaNode, fields: readonly FieldDef[], selfId: string | null): FormulaError | null {
  let others = 0;
  let old = 0;
  for (const f of fields) {
    if (f.id === selfId) old = storedNodeCount(f);
    else others += storedNodeCount(f);
  }
  const size = formulaNodeCount(ast);
  if (others + size <= FORMULA_LIMITS.maxTableNodes) return null;
  if (selfId !== null && size <= old) return null;
  return { message: TABLE_FORMULAS_TOO_LARGE, at: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Kinds

class Untyped extends Error {
  constructor(readonly message: string, readonly node: FormulaNode, readonly atOperator: boolean) {
    super(message);
  }
}

/**
 * The kind rules, shared by typed and stored formulas. `typeOf` gives a field's kind (null when it has none to give),
 * `nameOf` its name for messages. A refusal throws `Untyped` naming the node, and whether it is at the operator.
 */
function typeTree(
  root: FormulaNode, typeOf: (id: string) => FormulaType | null, nameOf: (id: string) => string,
): Map<FormulaNode, FormulaType> {
  const types = new Map<FormulaNode, FormulaType>();
  const fail = (message: string, node: FormulaNode, atOperator = false): never => {
    throw new Untyped(message, node, atOperator);
  };
  const subject = (n: FormulaNode, start: boolean): string =>
    n.k === 'field' ? `"${nameOf(n.id)}"` : start ? 'This value' : 'this value';
  const mustBe = (n: FormulaNode, t: FormulaType, kinds: readonly FormulaType[], what: string): void => {
    if (!kinds.includes(t)) fail(`${subject(n, true)} is ${WORD[t]}, so it can't be ${what}`, n);
  };

  const visit = (n: FormulaNode): FormulaType => {
    const t = kindOf(n);
    types.set(n, t);
    return t;
  };

  const kindOf = (n: FormulaNode): FormulaType => {
    switch (n.k) {
      case 'num': return 'number';
      case 'str': return 'text';
      case 'bool': return 'checkbox';
      case 'field': {
        const t = typeOf(n.id);
        return t ?? fail(`"${nameOf(n.id)}" can't be used in a formula`, n);
      }
      case 'neg':
        mustBe(n.x, visit(n.x), ['number'], 'made negative');
        return 'number';
      case 'not':
        mustBe(n.x, visit(n.x), ['checkbox'], 'used with not');
        return 'checkbox';
      case 'op': return operator(n);
      case 'fn': return call(n);
    }
  };

  const operator = (n: Extract<FormulaNode, { k: 'op' }>): FormulaType => {
    switch (n.op) {
      case 'and':
      case 'or':
        mustBe(n.a, visit(n.a), ['checkbox'], `used with ${n.op}`);
        mustBe(n.b, visit(n.b), ['checkbox'], `used with ${n.op}`);
        return 'checkbox';
      case '&':
        visit(n.a);
        visit(n.b);
        return 'text';
      case '*':
      case '/': {
        const what = n.op === '*' ? 'multiplied' : 'divided';
        mustBe(n.a, visit(n.a), ['number'], what);
        mustBe(n.b, visit(n.b), ['number'], what);
        return 'number';
      }
      case '+': {
        const a = visit(n.a);
        mustBe(n.a, a, ['number', 'date'], 'added');
        const b = visit(n.b);
        mustBe(n.b, b, ['number', 'date'], 'added');
        if (a === 'date' && b === 'date') fail("Two dates can't be added. Subtract them to get the days between", n, true);
        return a === 'date' || b === 'date' ? 'date' : 'number';
      }
      case '-': {
        const a = visit(n.a);
        mustBe(n.a, a, ['number', 'date'], 'subtracted');
        const b = visit(n.b);
        mustBe(n.b, b, ['number', 'date'], 'subtracted');
        if (a === 'number' && b === 'date') fail("A date can't be subtracted from a number", n, true);
        return a === 'date' && b === 'number' ? 'date' : 'number';
      }
      default: {
        const a = visit(n.a);
        const b = visit(n.b);
        if (COMPARE.has(n.op) && a !== b) {
          fail(`Only values of the same kind can be compared; this compares ${WORD[a]} with ${WORD[b]}`, n, true);
        }
        return 'checkbox';
      }
    }
  };

  const call = (n: Extract<FormulaNode, { k: 'fn' }>): FormulaType => {
    const [least, most] = ARITY[n.fn];
    if (n.args.length < least || n.args.length > most) fail(USAGE.get(n.fn)!, n);
    switch (n.fn) {
      case 'if': {
        const [cond, then, otherwise] = n.args as [FormulaNode, FormulaNode, FormulaNode];
        if (visit(cond) !== 'checkbox') fail('The first part of if must be a yes/no value, such as a comparison', cond);
        const a = visit(then);
        const b = visit(otherwise);
        if (a !== b) fail(`Both values in if must be the same kind; one is ${WORD[a]} and the other is ${WORD[b]}`, otherwise);
        return a;
      }
      case 'min':
      case 'max': {
        let kind: FormulaType | null = null;
        for (const arg of n.args) {
          const t = visit(arg);
          kind ??= t;
          if (t !== kind || (t !== 'number' && t !== 'date')) fail(`${n.fn} needs numbers or dates, all of one kind`, arg);
        }
        return kind!;
      }
      default: {
        const parts = PARTS[n.fn];
        n.args.forEach((arg, i) => {
          const t = visit(arg);
          const want = parts?.[i];
          if (want && t !== want) fail(`${n.fn} needs ${WORD[want]}, but ${subject(arg, false)} is ${WORD[t]}`, arg);
        });
        return RESULTS[n.fn]!;
      }
    }
  };

  visit(root);
  return types;
}

/**
 * Applies the kind rules to a stored tree with field ids, taking each field's kind from `typeOf`. Null when the tree
 * fails the stored shape check or any rule, or uses a field with no kind to give; otherwise the checked copy of the
 * tree, which has only the parts each node may have, and every node's kind in that copy.
 */
export function typeStoredFormula(
  raw: FormulaNode, typeOf: (fieldId: string) => FormulaType | 'link' | null,
): TypedFormula | null {
  const ast = copyNode(raw, { n: 0 }, 0);
  if (!ast) return null;
  const kindOf = (id: string): FormulaType | null => {
    const t = typeOf(id);
    return t === 'link' ? null : t;
  };
  try {
    const types = typeTree(ast, kindOf, () => '');
    return { ast, type: types.get(ast)!, types };
  } catch (e) {
    if (e instanceof Untyped) return null;
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Fields

/** The kind of a plain field or a formula, for what a lookup or rollup shows; null for any other field or none. */
function targetKind(field: FieldDef | undefined): FormulaType | null {
  if (!field) return null;
  if (field.type === 'formula') return readFormulaConfig(field.config)?.resultType ?? null;
  return plainFieldKind(field.type);
}

/** The kind of value a field gives a formula: 'link' for a link, which has none to give, and null when it can't be used. */
export function fieldFormulaType(
  field: FieldDef, scope: Pick<FormulaScope, 'fields' | 'tables'>,
): FormulaType | 'link' | null {
  switch (field.type) {
    case 'link': return 'link';
    case 'formula': return readFormulaConfig(field.config)?.resultType ?? null;
    case 'lookup': {
      const c = field.config;
      if (c?.kind !== 'lookup') return null;
      const link = scope.fields.find((f) => f.id === c.linkFieldId);
      if (link?.type !== 'link' || link.config?.kind !== 'link') return null;
      const target = scope.tables.get(link.config.targetTableId);
      return targetKind(target?.fields.find((f) => f.id === c.targetFieldId));
    }
    case 'rollup': {
      const c = field.config;
      if (c?.kind !== 'rollup') return null;
      if (c.fn === 'count' || c.fn === 'sum' || c.fn === 'avg') return 'number';
      if (c.fn !== 'min' && c.fn !== 'max') return null;
      const kind = targetKind(scope.tables.get(c.childTableId)?.fields.find((f) => f.id === c.targetFieldId));
      return kind === 'number' || kind === 'date' ? kind : null;
    }
    default: return plainFieldKind(field.type);
  }
}

/** The formulas of a table as a graph: the field ids each one uses, or null for a field that is not a readable formula. */
function formulaGraph(fields: readonly FieldDef[]): (id: string) => string[] | null {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const refs = new Map<string, string[] | null>();
  return (id) => {
    if (!refs.has(id)) {
      const f = byId.get(id);
      const stored = f?.type === 'formula' ? readFormulaConfig(f.config) : null;
      refs.set(id, stored ? formulaRefs(stored.ast) : null);
    }
    return refs.get(id)!;
  };
}

/**
 * How many formulas long the longest chain from this formula is: 1 when it uses no formula, else 1 more than the
 * longest among the formulas it uses; Infinity when a loop can be reached; 0 for a field that is not a readable formula.
 * Each field is walked once, so this ends on any set of fields.
 */
export function formulaChainLength(field: FieldDef, fields: readonly FieldDef[]): number {
  const stored = field.type === 'formula' ? readFormulaConfig(field.config) : null;
  if (!stored) return 0;
  const refsOf = formulaGraph(fields);
  const done = new Map<string, number>();
  const open = new Set<string>([field.id]);
  const stack: { id: string; refs: string[]; next: number; longest: number }[] = [
    { id: field.id, refs: formulaRefs(stored.ast), next: 0, longest: 0 },
  ];
  for (;;) {
    const top = stack[stack.length - 1]!;
    if (top.next < top.refs.length) {
      const id = top.refs[top.next++]!;
      const refs = refsOf(id);
      if (!refs) continue;
      if (open.has(id)) top.longest = Infinity;
      else if (done.has(id)) top.longest = Math.max(top.longest, done.get(id)!);
      else {
        open.add(id);
        stack.push({ id, refs, next: 0, longest: 0 });
      }
      continue;
    }
    stack.pop();
    open.delete(top.id);
    const length = top.longest + 1;
    done.set(top.id, length);
    const parent = stack[stack.length - 1];
    if (!parent) return length;
    parent.longest = Math.max(parent.longest, length);
  }
}

/** Every field id reachable from these ids through formulas, the ids themselves included. */
function reachable(start: readonly string[], refsOf: (id: string) => string[] | null): Set<string> {
  const seen = new Set<string>(start);
  const stack = [...start];
  while (stack.length > 0) {
    for (const id of refsOf(stack.pop()!) ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        stack.push(id);
      }
    }
  }
  return seen;
}

/**
 * True for a formula whose every field, used directly or through other formulas, is a plain field (text, number,
 * date, checkbox or choice). A loop, a missing field or settings that fail the stored check make it not simple.
 */
export function isSimpleFormula(field: FieldDef, fields: readonly FieldDef[]): boolean {
  const stored = field.type === 'formula' ? readFormulaConfig(field.config) : null;
  if (!stored || formulaChainLength(field, fields) === Infinity) return false;
  const byId = new Map(fields.map((f) => [f.id, f]));
  const refsOf = formulaGraph(fields);
  for (const id of reachable(formulaRefs(stored.ast), refsOf)) {
    const f = byId.get(id);
    if (!f) return false;
    if (f.type === 'formula' ? !refsOf(id) : !isReadAsPlainFieldType(f.type)) return false;
  }
  return true;
}

/**
 * The field a table's records are named by: the one chosen (`labelFieldId`) while it is a plain field of the table, an
 * Automatic number or a simple formula of it; otherwise the first plain field by position; null when there is none.
 */
export function recordNameField(fields: readonly FieldDef[], labelFieldId: string | null): FieldDef | null {
  const chosen = labelFieldId === null ? undefined : fields.find((f) => f.id === labelFieldId);
  if (chosen && (chosen.type === 'formula' ? isSimpleFormula(chosen, fields) : isReadAsPlainFieldType(chosen.type))) return chosen;
  return [...fields].sort((a, b) => a.position - b.position).find((f) => isPlainFieldType(f.type)) ?? null;
}

const NOT_SIMPLE = "This formula uses a lookup or rollup, so it can't be used here";

/**
 * Whether a lookup may show this field of its link's target table: a plain field or a simple formula. Null when it
 * may; otherwise the problem, as shown under the lookup's target.
 */
export function lookupTargetProblem(target: FieldDef | undefined, targetFields: readonly FieldDef[]): string | null {
  if (target?.type === 'attachment') return ATTACHMENT_CANT.beLookedUp;
  if (target?.type === 'user') return PERSON_CANT.beLookedUp;
  if (target?.type === 'formula') return isSimpleFormula(target, targetFields) ? null : NOT_SIMPLE;
  return target && isReadAsPlainFieldType(target.type) ? null : 'Choose a field in the linked table';
}

/**
 * Whether a rollup with this function may total this field of its child table: for sum and average a number field or
 * a simple number formula; for smallest and largest also a date field or a simple date formula. A function other than
 * those totals nothing (a stored setting can hold one). A formula that is not simple is reported before its kind. Null
 * when it may; otherwise the problem. Count uses no field.
 */
export function rollupTargetProblem(
  fn: Exclude<RollupFn, 'count'>, target: FieldDef | undefined, childFields: readonly FieldDef[],
): string | null {
  if (fn !== 'sum' && fn !== 'avg' && fn !== 'min' && fn !== 'max') return 'Choose count, sum, average, smallest or largest';
  if (target?.type === 'attachment') return ATTACHMENT_CANT.beRolledUp;
  if (target?.type === 'user') return PERSON_CANT.beRolledUp;
  if (target?.type === 'formula' && !isSimpleFormula(target, childFields)) return NOT_SIMPLE;
  const numeric = fn === 'sum' || fn === 'avg';
  const kind = target?.type === 'formula' || target?.type === 'number' || target?.type === 'date' ? targetKind(target) : null;
  if (kind === 'number' || (!numeric && kind === 'date')) return null;
  return numeric ? 'Choose a number field' : 'Choose a number or date field';
}

// ---------------------------------------------------------------------------------------------------------------
// Typed formulas

class Refused extends Error {
  constructor(readonly error: FormulaError) {
    super(error.message);
  }
}

/**
 * The field a name in square brackets means: the name is trimmed the way field names are when they are saved, then
 * matched exactly, then ignoring case.
 */
function findField(name: string, fields: readonly FieldDef[]): FieldDef | undefined {
  const wanted = name.trim();
  const lower = wanted.toLowerCase();
  return fields.find((f) => f.name.trim() === wanted) ?? fields.find((f) => f.name.trim().toLowerCase() === lower);
}

/**
 * True when this field is a formula that uses the field `id`, directly or through other formulas of `fields`: the walk
 * the loop check makes, so a formula being changed can't be given a field built on it.
 */
export function formulaUsesField(field: FieldDef, id: string, fields: readonly FieldDef[]): boolean {
  const refsOf = formulaGraph(fields);
  return reachable(refsOf(field.id) ?? [], refsOf).has(id);
}

/** Where each part of a typed formula starts, and where its operator is. */
interface Place { at: number; opAt: number }

/** The typed tree with names replaced by field ids, recording each node's place. Refuses a name it can't use. */
function resolve(e: Expr, scope: FormulaScope, places: Map<FormulaNode, Place>): FormulaNode {
  const own = (n: FormulaNode, opAt = e.at): FormulaNode => {
    places.set(n, { at: e.at, opAt });
    return n;
  };
  switch (e.k) {
    case 'num': return own({ k: 'num', v: e.v });
    case 'str': return own({ k: 'str', v: e.v });
    case 'bool': return own({ k: 'bool', v: e.v });
    case 'ref': return own({ k: 'field', id: useField(e.name, e.at, scope) });
    case 'neg': case 'not': return own({ k: e.k, x: resolve(e.x, scope, places) });
    case 'op': {
      const a = resolve(e.a, scope, places);
      return own({ k: 'op', op: e.op, a, b: resolve(e.b, scope, places) }, e.opAt);
    }
    case 'fn': return own({ k: 'fn', fn: e.fn, args: e.args.map((x) => resolve(x, scope, places)) });
  }
}

/** The id of the field a reference names, once it is known the formula may use it. */
function useField(name: string, at: number, scope: FormulaScope): string {
  const refuse = (message: string): never => {
    throw new Refused({ message, at });
  };
  const field = findField(name, scope.fields) ?? refuse(`There is no field named "${echoText(name)}"`);
  if (field.id === scope.selfId) refuse("A formula can't use itself");
  if (field.type === 'attachment') refuse(attachmentInFormula(field.name));
  if (field.type === 'user') refuse(personInFormula(field.name));
  const kind = fieldFormulaType(field, scope);
  if (kind === 'link') {
    refuse(`"${field.name}" links to another table, so a formula can't use it. Add a lookup field and use that`);
  }
  if (kind === null) refuse(`"${field.name}" can't be used in a formula`);
  if (field.type === 'formula') {
    if (scope.selfId !== null && formulaUsesField(field, scope.selfId, scope.fields)) {
      refuse(`"${field.name}" uses this formula, so this formula can't use it`);
    }
    if (formulaChainLength(field, scope.fields) >= FORMULA_LIMITS.maxChain) {
      refuse(`Too many formulas use each other here; a chain can be at most ${FORMULA_LIMITS.maxChain} long`);
    }
  }
  return field.id;
}

/**
 * Reads a formula's text and checks it against its table: every name must be a field it may use, every part must be of
 * a kind its place allows, and the table's formulas must stay within their bound together. On success the tree names
 * fields by id; otherwise the first problem and where it is.
 */
export function checkFormula(text: string, scope: FormulaScope): FormulaCheck {
  const parsed = parseFormula(text);
  if (!parsed.ok) return parsed;
  const places = new Map<FormulaNode, Place>();
  let ast: FormulaNode;
  try {
    ast = resolve(parsed.expr, scope, places);
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.error };
    throw e;
  }
  const byId = new Map(scope.fields.map((f) => [f.id, f]));
  const kindOf = (id: string): FormulaType | null => {
    const t = fieldFormulaType(byId.get(id)!, scope);
    return t === 'link' ? null : t;
  };
  try {
    const types = typeTree(ast, kindOf, (id) => byId.get(id)!.name);
    const tooLarge = tableBudgetProblem(ast, scope.fields, scope.selfId);
    if (tooLarge) return { ok: false, error: tooLarge };
    return { ok: true, ast, resultType: types.get(ast)! };
  } catch (e) {
    if (!(e instanceof Untyped)) throw e;
    const place = places.get(e.node)!;
    return { ok: false, error: { message: e.message, at: e.atOperator ? place.opAt : place.at } };
  }
}
