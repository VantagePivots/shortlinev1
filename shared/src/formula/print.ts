import type { FormulaNode, FormulaOp } from '../types.js';

/** A field name as written in a formula: in square brackets, with each ] doubled. */
export function fieldRef(name: string): string {
  return `[${name.replaceAll(']', ']]')}]`;
}

const NOT = 3;
const NEG = 8;
const ATOM = 9;

const OP_LEVEL: Record<FormulaOp, number> = {
  or: 1,
  and: 2,
  '=': 4, '!=': 4, '<': 4, '<=': 4, '>': 4, '>=': 4,
  '&': 5,
  '+': 6, '-': 6,
  '*': 7, '/': 7,
};

function level(n: FormulaNode): number {
  switch (n.k) {
    case 'op': return OP_LEVEL[n.op];
    case 'not': return NOT;
    case 'neg': return NEG;
    default: return ATOM;
  }
}

/**
 * Writes a stored formula back as text, naming each field by its current name.
 * A field `nameOf` answers null for is written as [deleted field].
 */
export function printFormula(ast: FormulaNode, nameOf: (fieldId: string) => string | null): string {
  const print = (n: FormulaNode): string => {
    switch (n.k) {
      case 'num': return n.v;
      case 'str': return `"${n.v.replaceAll('"', '""')}"`;
      case 'bool': return n.v ? 'true' : 'false';
      case 'field': return fieldRef(nameOf(n.id) ?? 'deleted field');
      case 'neg': return `-${wrap(n.x, level(n.x) < NEG)}`;
      case 'not': return `not ${wrap(n.x, level(n.x) < NOT)}`;
      case 'fn': return `${n.fn}(${n.args.map(print).join(', ')})`;
      case 'op': {
        const at = OP_LEVEL[n.op];
        return `${wrap(n.a, level(n.a) < at)} ${n.op} ${wrap(n.b, level(n.b) <= at)}`;
      }
    }
  };
  const wrap = (n: FormulaNode, bracket: boolean): string => (bracket ? `(${print(n)})` : print(n));
  return print(ast);
}
