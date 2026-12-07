import { expect, test } from 'vitest';
import type { FieldDef, FormulaNode, TableDef } from '../src/types.js';
import {
  checkFormula, fieldFormulaType, formulaChainLength, formulaErrorText, formulaNodeCount, formulaRefs, formulaUsesField, isSimpleFormula,
  readFormulaConfig, recordNameField, TABLE_FORMULAS_TOO_LARGE, typeStoredFormula, type FormulaScope,
} from '../src/formula/index.js';
import { FORMULA_FUNCTIONS, lookupTargetProblem, rollupTargetProblem } from '../src/formula/index.js';
import { equipment, formula, orders, scopeOf, withFields } from './scope.js';

function ok(text: string, scope: FormulaScope = scopeOf(orders)) {
  const r = checkFormula(text, scope);
  if (!r.ok) throw new Error(`${text}: ${formulaErrorText(r.error, text)}`);
  return r;
}
function problem(text: string, scope: FormulaScope = scopeOf(orders)): string {
  const r = checkFormula(text, scope);
  if (r.ok) throw new Error(`accepted: ${text}`);
  return formulaErrorText(r.error, text);
}
const typeOf = (table: TableDef) => (id: string) => {
  const f = table.fields.find((x) => x.id === id);
  return f ? fieldFormulaType(f, scopeOf(table)) : null;
};

const KINDS: [string, string][] = [
  ['[Hours] * [Rate] + [Parts cost]', 'number'],
  ['[Opened] + 30', 'date'], ['30 + [Opened]', 'date'], ['[Opened] - 1', 'date'], ['[Opened] - [Opened]', 'number'],
  ['[Notes] & 1 & [Opened] & [Paid]', 'text'],
  ['[Hours] > 8', 'checkbox'], ['[Status] = "Open"', 'checkbox'], ['[Opened] < today()', 'checkbox'], ['[Paid] = false', 'checkbox'],
  ['if([Paid], [Hours], 0)', 'number'], ['if([Hours] > 1, "a", [Notes])', 'text'],
  ['isblank([Notes])', 'checkbox'], ['round([Hours] / 3, 2)', 'number'], ['round([Hours])', 'number'],
  ['abs(-[Hours])', 'number'], ['floor(1.5) + ceil(1.5)', 'number'],
  ['min([Hours], [Rate], 3)', 'number'], ['max([Opened], today())', 'date'],
  ['text([Hours])', 'text'], ['upper([Notes]) & lower("A") & trim(" a ")', 'text'], ['len([Notes])', 'number'],
  ['left([Notes], 2) & right([Notes], 2)', 'text'], ['year([Opened]) + month([Opened]) + day([Opened])', 'number'],
  ['date(2026, 2, 28)', 'date'], ['[Serial] & ""', 'text'], ['[Due] < today()', 'checkbox'],
  ['[Total] * 2', 'number'], ['not [Paid] and true or false', 'checkbox'],
];
test.each(KINDS)('%s is %s', (text, kind) => {
  expect(ok(text).resultType).toBe(kind);
});

test('names are matched ignoring case and surrounding spaces, and the tree holds field ids', () => {
  expect(ok('[hours] * [ RATE ]').ast).toEqual({ k: 'op', op: '*', a: { k: 'field', id: 'hours' }, b: { k: 'field', id: 'rate' } });
  expect(formulaRefs(ok('[Total] + [Hours] * [Total]').ast)).toEqual(['total', 'hours']);
});

const PROBLEMS: [string, string][] = [
  ['[Hrs] * 2', 'There is no field named "Hrs" (at character 1)'],
  ['[Equipment] & ""', '"Equipment" links to another table, so a formula can\'t use it. Add a lookup field and use that (at character 1)'],
  ['[Notes] * 2', '"Notes" is text, so it can\'t be multiplied (at character 1)'],
  ['2 * [Notes]', '"Notes" is text, so it can\'t be multiplied (at character 5)'],
  ['[Hours] / "x"', 'This value is text, so it can\'t be divided (at character 11)'],
  ['[Paid] + 1', '"Paid" is yes/no, so it can\'t be added (at character 1)'],
  ['[Opened] * 2', '"Opened" is a date, so it can\'t be multiplied (at character 1)'],
  ['-[Notes]', '"Notes" is text, so it can\'t be made negative (at character 2)'],
  ['[Opened] + [Opened]', "Two dates can't be added. Subtract them to get the days between (at character 10)"],
  ['1 - [Opened]', "A date can't be subtracted from a number (at character 3)"],
  ['[Opened] + "x"', 'This value is text, so it can\'t be added (at character 12)'],
  ['[Hours] = "8"', 'Only values of the same kind can be compared; this compares a number with text (at character 9)'],
  ['[Opened] < 5', 'Only values of the same kind can be compared; this compares a date with a number (at character 10)'],
  ['[Notes] and true', '"Notes" is text, so it can\'t be used with and (at character 1)'],
  ['not [Hours]', '"Hours" is a number, so it can\'t be used with not (at character 5)'],
  ['if([Hours], 1, 2)', 'The first part of if must be a yes/no value, such as a comparison (at character 4)'],
  ['if([Paid], 1, "a")', 'Both values in if must be the same kind; one is a number and the other is text (at character 15)'],
  ['if([Paid], 1)', 'if needs three parts: a condition, then two values (at character 1)'],
  ['round()', 'round needs a number, and can take the number of decimal places (at character 1)'],
  ['round(1, 2, 3)', 'round needs a number, and can take the number of decimal places (at character 1)'],
  ['round("a")', 'round needs a number, but this value is text (at character 7)'],
  ['min(1)', 'min needs two or more values (at character 1)'],
  ['min(1, [Opened])', 'min needs numbers or dates, all of one kind (at character 8)'],
  ['max("a", "b")', 'max needs numbers or dates, all of one kind (at character 5)'],
  ['today(1)', 'today takes nothing between ( and ) (at character 1)'],
  ['date(2026, 1)', 'date needs three numbers: year, month and day (at character 1)'],
  ['date(2026, "1", 1)', 'date needs a number, but this value is text (at character 12)'],
  ['left([Notes])', 'left needs text and a number of characters (at character 1)'],
  ['left(5, 1)', 'left needs text, but this value is a number (at character 6)'],
  ['upper([Hours])', 'upper needs text, but "Hours" is a number (at character 7)'],
  ['year("2026")', 'year needs a date, but this value is text (at character 6)'],
  ['abs([Notes])', 'abs needs a number, but "Notes" is text (at character 5)'],
  ['isblank()', 'isblank needs one value (at character 1)'],
  ['text(1, 2)', 'text needs one value (at character 1)'],
  ['len(1)', 'len needs text, but this value is a number (at character 5)'],
  ['[Hours] +', 'The formula ends too soon (at character 10)'],
];
test.each(PROBLEMS)('%s is refused: %s', (text, message) => {
  expect(problem(text)).toBe(message);
});

test('no message says column, row, expression or syntax', () => {
  for (const [, message] of PROBLEMS) expect(message).not.toMatch(/\b(columns?|rows?|expressions?|syntax)\b/i);
});

test('a formula cannot use itself, directly or through another formula', () => {
  expect(problem('[Total] + 1', scopeOf(orders, 'total'))).toBe("A formula can't use itself (at character 1)");
  const double = ok('[Total] * 2');
  const t = withFields(orders, formula('wo', 'double', 'Double', double.ast, 'number', '[Total] * 2', 11));
  expect(problem('[Double] + 1', scopeOf(t, 'total'))).toBe('"Double" uses this formula, so this formula can\'t use it (at character 1)');
});

/** Work Orders with F1 = [Hours] + 1 and each F<i> = [F<i-1>] + 1 up to F<n>. */
function chain(n: number): TableDef {
  let t = orders;
  for (let i = 1; i <= n; i++) {
    const text = i === 1 ? '[Hours] + 1' : `[F${i - 1}] + 1`;
    const r = ok(text, scopeOf(t));
    t = withFields(t, formula('wo', `f${i}`, `F${i}`, r.ast, r.resultType, text, 20 + i));
  }
  return t;
}
test('a chain of formulas can be 8 long, not 9', () => {
  const t = chain(8);
  expect(ok('[F7] * 2', scopeOf(t)).resultType).toBe('number');
  expect(problem('[F8] * 2', scopeOf(t))).toBe('Too many formulas use each other here; a chain can be at most 8 long (at character 1)');
  expect(formulaChainLength(t.fields.find((f) => f.id === 'f8')!, t.fields)).toBe(8);
  expect(formulaChainLength(t.fields.find((f) => f.id === 'total')!, t.fields)).toBe(1);
});

test('each kind of field has a kind in a formula; a link has none to give', () => {
  const kinds = Object.fromEntries([orders, equipment].flatMap((t) => t.fields.map((f) => [f.name, fieldFormulaType(f, scopeOf(t))])));
  expect(kinds).toEqual({
    Hours: 'number', Rate: 'number', 'Parts cost': 'number', Notes: 'text', Opened: 'date', Paid: 'checkbox', Status: 'text',
    Equipment: 'link', Serial: 'text', Due: 'date', Total: 'number', Name: 'text', 'Serial number': 'text', 'Last service': 'date',
    'Service due': 'date', 'Work orders': 'number', 'Total spent': 'number', Latest: 'date',
  });
});

test('a formula is simple when it uses only plain fields, directly or through simple formulas', () => {
  const add = (t: TableDef, id: string, text: string): TableDef => {
    const r = ok(text, scopeOf(t));
    return withFields(t, formula(t.id, id, id, r.ast, r.resultType, text, 40));
  };
  let t = add(orders, 'twice', '[Total] * 2');
  t = add(t, 'viaLookup', '[Serial] & ""');
  t = add(t, 'viaBoth', '[twice] & [viaLookup]');
  const byId = (id: string) => t.fields.find((f) => f.id === id)!;
  expect(['total', 'twice', 'viaLookup', 'viaBoth', 'hours'].map((id) => isSimpleFormula(byId(id), t.fields)))
    .toEqual([true, true, false, false, false]);
  const e = add(equipment, 'busy', '[Work orders] > 3');
  expect(isSimpleFormula(e.fields.find((f) => f.id === 'svcdue')!, e.fields)).toBe(true);
  expect(isSimpleFormula(e.fields.find((f) => f.id === 'busy')!, e.fields)).toBe(false);
});

const neg = (depth: number): FormulaNode => (depth === 0 ? { k: 'num', v: '1' } : { k: 'neg', x: neg(depth - 1) });
const sum = (ops: number): FormulaNode => (ops === 0 ? { k: 'num', v: '1' } : { k: 'op', op: '+', a: sum(ops - 1), b: { k: 'num', v: '1' } });

test('a stored formula is checked before it is trusted', () => {
  const good = ok('[Hours] * 2');
  expect(readFormulaConfig({ kind: 'formula', ast: good.ast, resultType: 'number', extra: 1 }))
    .toEqual({ kind: 'formula', ast: good.ast, resultType: 'number' });
  expect(readFormulaConfig({ kind: 'formula', ast: neg(32), resultType: 'number' })).not.toBeNull();
  expect(readFormulaConfig({ kind: 'formula', ast: sum(499), resultType: 'number' })).not.toBeNull();
  for (const bad of [
    null, 'x', [], { kind: 'formula' }, { kind: 'lookup', ast: good.ast, resultType: 'number' },
    { kind: 'formula', ast: good.ast, resultType: 'money' },
    { kind: 'formula', ast: { k: 'num', v: '1e5' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'num', v: '1234567890123456' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'num', v: '1; drop table core.accounts' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'field', id: 42 }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'field', id: 'x'.repeat(65) }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'op', op: '%', a: { k: 'num', v: '1' }, b: { k: 'num', v: '1' } }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'fn', fn: 'pg_sleep', args: [{ k: 'num', v: '10' }] }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'fn', fn: 'if', args: 'x' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'str', v: 'a\u0000b' }, resultType: 'text' },
    { kind: 'formula', ast: { k: 'bool', v: 'true' }, resultType: 'checkbox' },
    { kind: 'formula', ast: neg(33), resultType: 'number' },
    { kind: 'formula', ast: sum(500), resultType: 'number' },                 // 1,001 nodes
  ]) expect(readFormulaConfig(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
});

test('a stored tree types with the current fields, the same way as the text it came from', () => {
  for (const [text, kind] of KINDS) {
    const typed = typeStoredFormula(ok(text).ast, typeOf(orders));
    expect(typed?.type, text).toBe(kind);
  }
  const typed = typeStoredFormula(ok('[Hours] * 2 > 3').ast, typeOf(orders))!;
  expect([...typed.types.values()].sort()).toEqual(['checkbox', 'number', 'number', 'number', 'number']);
  expect(typeStoredFormula({ k: 'op', op: '*', a: { k: 'field', id: 'notes' }, b: { k: 'num', v: '2' } }, typeOf(orders))).toBeNull();
  expect(typeStoredFormula({ k: 'field', id: 'machine' }, typeOf(orders))).toBeNull();
  expect(typeStoredFormula({ k: 'field', id: 'gone' }, typeOf(orders))).toBeNull();
  expect(typeStoredFormula({ k: 'fn', fn: 'if', args: [{ k: 'bool', v: true }] }, typeOf(orders))).toBeNull();
});

// ---------------------------------------------------------------------------------------------------------------

const broken = (id: string, name: string): FieldDef =>
  ({ id, tableId: 'wo', name, type: 'formula', required: false, position: 50, options: null,
    config: { kind: 'formula', ast: { k: 'num', v: '1e5' }, resultType: 'number', expression: '' } as FieldDef['config'] });

test('a name is trimmed the way field names are when saved, so no-break spaces around it are dropped too', () => {
  expect(ok('[ Hours ] + [\tRate ]').ast)
    .toEqual({ k: 'op', op: '+', a: { k: 'field', id: 'hours' }, b: { k: 'field', id: 'rate' } });
  expect(ok('[PARTS COST]').ast).toEqual({ k: 'field', id: 'parts' });
});

test('an exact match is preferred to one that only differs in case', () => {
  const t = withFields(orders, { ...orders.fields[3]!, id: 'NOTES', name: 'NOTES' });
  expect(ok('[NOTES]', scopeOf(t)).ast).toEqual({ k: 'field', id: 'NOTES' });
  expect(ok('[Notes]', scopeOf(t)).ast).toEqual({ k: 'field', id: 'notes' });
});

test('a field with no kind to give is refused by name; a long unknown name is shortened', () => {
  const lost = { ...orders.fields[8]!, id: 'lost', name: 'Lost', config: { kind: 'lookup' as const, linkFieldId: 'machine', targetFieldId: 'gone' } };
  const t = withFields(orders, lost, broken('bad', 'Bad'));
  expect(problem('1 + [Lost]', scopeOf(t))).toBe('"Lost" can\'t be used in a formula (at character 5)');
  expect(problem('[Bad]', scopeOf(t))).toBe('"Bad" can\'t be used in a formula (at character 1)');
  expect(problem(`[${'n'.repeat(200)}]`)).toBe(`There is no field named "${'n'.repeat(40)}…" (at character 1)`);
});

test('the first problem in reading order is the one reported', () => {
  expect(problem('"a" * (1 * "b")')).toBe('This value is text, so it can\'t be multiplied (at character 1)');
  expect(problem('[Notes] * [Hrs]')).toBe('There is no field named "Hrs" (at character 11)');
  expect(problem('round("a", "b")')).toBe('round needs a number, but this value is text (at character 7)');
  expect(problem('1 = "a" & ([Paid] * 2)')).toBe('"Paid" is yes/no, so it can\'t be multiplied (at character 12)');
});

test('a part made of other parts is pointed at where it starts; an operator problem at the operator', () => {
  expect(problem('([Hours] > 1) + 2')).toBe('This value is yes/no, so it can\'t be added (at character 2)');
  expect(problem('abs(1) - [Opened] - 1')).toBe("A date can't be subtracted from a number (at character 8)");
  expect(problem('[Opened] - 1 + ([Opened] + 0)'))
    .toBe("Two dates can't be added. Subtract them to get the days between (at character 14)");
});

test('formulas that already loop are handled: chains are endless, nothing is simple, and nothing can use them', () => {
  const loopA = formula('wo', 'la', 'Loop A', { k: 'op', op: '+', a: { k: 'field', id: 'lb' }, b: { k: 'num', v: '1' } }, 'number', '', 30);
  const loopB = formula('wo', 'lb', 'Loop B', { k: 'field', id: 'la' }, 'number', '', 31);
  const self = formula('wo', 'ls', 'Self', { k: 'field', id: 'ls' }, 'number', '', 32);
  const onLoop = formula('wo', 'lc', 'On loop', { k: 'op', op: '*', a: { k: 'field', id: 'hours' }, b: { k: 'field', id: 'lb' } }, 'number', '', 33);
  const t = withFields(orders, loopA, loopB, self, onLoop);
  for (const f of [loopA, loopB, self, onLoop]) {
    expect(formulaChainLength(f, t.fields), f.name).toBe(Infinity);
    expect(isSimpleFormula(f, t.fields), f.name).toBe(false);
  }
  expect(problem('[On loop] + 1', scopeOf(t))).toBe('Too many formulas use each other here; a chain can be at most 8 long (at character 1)');
  expect(problem('[Loop A]', scopeOf(t, 'lb'))).toBe('"Loop A" uses this formula, so this formula can\'t use it (at character 1)');
  expect(ok('[Hours]', scopeOf(t, 'la')).resultType).toBe('number');
});

test('chains and simple checks walk long chains without running out of stack', () => {
  const n = 5000;
  const fields: FieldDef[] = [...orders.fields];
  for (let i = 1; i <= n; i++) {
    fields.push(formula('wo', `c${i}`, `C${i}`, { k: 'field', id: i === 1 ? 'hours' : `c${i - 1}` }, 'number', '', 100 + i));
  }
  const last = fields[fields.length - 1]!;
  expect(formulaChainLength(last, fields)).toBe(n);
  expect(isSimpleFormula(last, fields)).toBe(true);
  const looped = [...fields.slice(0, -n), formula('wo', 'c1', 'C1', { k: 'field', id: `c${n}` }, 'number', '', 101), ...fields.slice(-n + 1)];
  expect(formulaChainLength(last, looped)).toBe(Infinity);
  expect(isSimpleFormula(last, looped)).toBe(false);
});

test('a formula that uses a missing field or a formula with bad settings is not simple; a bad formula has no chain', () => {
  const gone = formula('wo', 'g', 'G', { k: 'field', id: 'nowhere' }, 'number', '', 30);
  const onBad = formula('wo', 'ob', 'On bad', { k: 'field', id: 'bad' }, 'number', '', 31);
  const t = withFields(orders, gone, onBad, broken('bad', 'Bad'));
  expect(isSimpleFormula(gone, t.fields)).toBe(false);
  expect(isSimpleFormula(onBad, t.fields)).toBe(false);
  expect(isSimpleFormula(broken('bad', 'Bad'), t.fields)).toBe(false);
  expect(formulaChainLength(broken('bad', 'Bad'), t.fields)).toBe(0);
  expect(formulaChainLength(orders.fields[0]!, t.fields)).toBe(0);
  expect(formulaChainLength(onBad, t.fields)).toBe(1);
});

test('what a lookup may show and what a rollup may total', () => {
  const e = withFields(equipment,
    formula('eq', 'busy', 'Busy', { k: 'op', op: '>', a: { k: 'field', id: 'count' }, b: { k: 'num', v: '3' } }, 'checkbox', '', 10),
    formula('eq', 'label', 'Label', { k: 'op', op: '&', a: { k: 'field', id: 'name' }, b: { k: 'field', id: 'sn' } }, 'text', '', 11),
    formula('eq', 'next', 'Next', { k: 'op', op: '+', a: { k: 'field', id: 'svcdue' }, b: { k: 'num', v: '1' } }, 'date', '', 12),
    formula('eq', 'perJob', 'Per job', { k: 'op', op: '/', a: { k: 'field', id: 'spent' }, b: { k: 'num', v: '2' } }, 'number', '', 13));
  const by = (id: string) => e.fields.find((f) => f.id === id);
  const notSimple = "This formula uses a lookup or rollup, so it can't be used here";
  expect(['name', 'last', 'label', 'svcdue', 'busy', 'count', 'missing'].map((id) => lookupTargetProblem(by(id), e.fields)))
    .toEqual([null, null, null, null, notSimple, 'Choose a field in the linked table', 'Choose a field in the linked table']);
  const w = withFields(orders, formula('wo', 'viaLookup', 'Via lookup', { k: 'field', id: 'serial' }, 'text', '', 20));
  const wb = (id: string) => w.fields.find((f) => f.id === id);
  expect(rollupTargetProblem('sum', wb('hours'), w.fields)).toBeNull();
  expect(rollupTargetProblem('avg', wb('total'), w.fields)).toBeNull();
  expect(rollupTargetProblem('sum', wb('opened'), w.fields)).toBe('Choose a number field');
  expect(rollupTargetProblem('sum', wb('notes'), w.fields)).toBe('Choose a number field');
  expect(rollupTargetProblem('sum', undefined, w.fields)).toBe('Choose a number field');
  expect(rollupTargetProblem('max', wb('opened'), w.fields)).toBeNull();
  expect(rollupTargetProblem('min', wb('total'), w.fields)).toBeNull();
  expect(rollupTargetProblem('min', wb('notes'), w.fields)).toBe('Choose a number or date field');
  expect(rollupTargetProblem('max', wb('serial'), w.fields)).toBe('Choose a number or date field');
  expect(rollupTargetProblem('sum', wb('viaLookup'), w.fields)).toBe(notSimple);
  expect(rollupTargetProblem('min', by('next'), e.fields)).toBeNull();
  expect(rollupTargetProblem('sum', by('label'), e.fields)).toBe('Choose a number field');
  expect(rollupTargetProblem('max', by('perJob'), e.fields)).toBe(notSimple);
});

test('a rollup function the rules do not know totals nothing, whatever the target', () => {
  const w = withFields(orders);
  for (const id of ['hours', 'total', 'opened']) {
    expect(rollupTargetProblem('median' as never, w.fields.find((f) => f.id === id), w.fields)).toBe('Choose count, sum, average, smallest or largest');
  }
});

test('lookups and rollups whose link or target is missing, or whose target has the wrong kind, have no kind', () => {
  const s = scopeOf(orders);
  const lookup = (linkFieldId: string, targetFieldId: string): FieldDef =>
    ({ ...orders.fields[8]!, config: { kind: 'lookup', linkFieldId, targetFieldId } });
  expect(fieldFormulaType(lookup('machine', 'gone'), s)).toBeNull();
  expect(fieldFormulaType(lookup('hours', 'sn'), s)).toBeNull();
  expect(fieldFormulaType(lookup('nolink', 'sn'), s)).toBeNull();
  expect(fieldFormulaType(lookup('machine', 'count'), s)).toBeNull();
  const rollup = (fn: 'min' | 'max', targetFieldId: string): FieldDef =>
    ({ ...equipment.fields[4]!, config: { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn, targetFieldId } });
  const es = scopeOf(equipment);
  expect(fieldFormulaType(rollup('min', 'notes'), es)).toBeNull();
  expect(fieldFormulaType(rollup('min', 'paid'), es)).toBeNull();
  expect(fieldFormulaType(rollup('max', 'total'), es)).toBe('number');
  expect(fieldFormulaType(rollup('max', 'due'), es)).toBeNull();
  expect(fieldFormulaType({ ...orders.fields[10]!, config: null }, s)).toBeNull();
});

test('a stored tree is checked part by part, without trusting or keeping anything else', () => {
  const read = (ast: unknown) => readFormulaConfig({ kind: 'formula', ast, resultType: 'number' });
  expect(read({ k: 'op', op: '+', a: { k: 'num', v: '1', at: 3 }, b: { k: 'field', id: 'hours', name: 'x' }, extra: [] })?.ast)
    .toEqual({ k: 'op', op: '+', a: { k: 'num', v: '1' }, b: { k: 'field', id: 'hours' } });
  expect(readFormulaConfig({ kind: 'formula', ast: { k: 'num', v: '1' }, resultType: 'number', expression: '1' }))
    .toEqual({ kind: 'formula', ast: { k: 'num', v: '1' }, resultType: 'number' });
  const num = { k: 'num', v: '1' };
  for (const bad of [
    { k: 'fn', fn: 'if', args: [num, num] }, { k: 'fn', fn: 'today', args: [num] }, { k: 'fn', fn: 'min', args: [num] },
    { k: 'fn', fn: 'round', args: [num, num, num] }, { k: 'fn', fn: 'abs', args: [] }, { k: 'fn', fn: 'abs', args: [null] },
    { k: 'fn', fn: 'IF', args: [num, num, num] }, { k: 'fn', fn: 'toString', args: [] }, { k: 'fn', fn: 'abs', args: { 0: num, length: 1 } },
    { k: 'op', op: '+', a: num }, { k: 'op', op: 'constructor', a: num, b: num }, { k: 'neg' }, { k: 'not', x: 'true' },
    { k: 'num', v: 1 }, { k: 'num', v: '-1' }, { k: 'num', v: '1.' }, { k: 'num', v: '.5' }, { k: 'num', v: '1.1234567' },
    { k: 'num', v: ' 1' }, { k: 'num', v: '1\n' }, { k: 'str', v: 'x'.repeat(1001) }, { k: 'str' }, { k: 'field', id: '' },
    { k: 'field' }, { k: 'ref', name: 'Hours' }, { k: '__proto__' }, [num], 1,
  ]) expect(read(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
  expect(read({ k: 'str', v: 'x'.repeat(1000) })).not.toBeNull();
  expect(read({ k: 'field', id: 'x'.repeat(64) })).not.toBeNull();
  expect(read({ k: 'fn', fn: 'min', args: Array.from({ length: 999 }, () => num) })).not.toBeNull();
  expect(read({ k: 'fn', fn: 'min', args: Array.from({ length: 1000 }, () => num) })).toBeNull();
  const fns = (depth: number): unknown => (depth === 0 ? num : { k: 'fn', fn: 'abs', args: [fns(depth - 1)] });
  expect(read(fns(32))).not.toBeNull();
  expect(read(fns(33))).toBeNull();
  const mixed = (depth: number): unknown => (depth === 0 ? { k: 'bool', v: true }
    : { k: depth % 3 === 0 ? 'not' : 'neg', x: depth % 2 ? mixed(depth - 1) : { k: 'op', op: 'or', a: mixed(depth - 1), b: num } });
  expect(read(mixed(32))).not.toBeNull();
  expect(read(mixed(33))).toBeNull();
});

test('a stored tree of any depth is refused without running out of stack', () => {
  let deep: unknown = { k: 'num', v: '1' };
  for (let i = 0; i < 200000; i++) deep = { k: 'op', op: '+', a: deep, b: { k: 'num', v: '1' } };
  expect(readFormulaConfig({ kind: 'formula', ast: deep, resultType: 'number' })).toBeNull();
  expect(typeStoredFormula(deep as FormulaNode, typeOf(orders))).toBeNull();
  const loop: Record<string, unknown> = { k: 'neg' };
  loop.x = loop;
  expect(readFormulaConfig({ kind: 'formula', ast: loop, resultType: 'number' })).toBeNull();
});

test('a stored tree is typed only when its shape passes, and every node gets a kind', () => {
  expect(typeStoredFormula({ k: 'fn', fn: 'today', args: [{ k: 'num', v: '1' }] }, typeOf(orders))).toBeNull();
  expect(typeStoredFormula({ k: 'num', v: '1e3' }, typeOf(orders))).toBeNull();
  const r = ok('if([Paid], max([Opened], today()), date(2026, 1, 1) + -[Hours])');
  const typed = typeStoredFormula(r.ast, typeOf(orders))!;
  expect(typed.type).toBe('date');
  const all: FormulaNode[] = [];
  const walk = (n: FormulaNode): void => {
    all.push(n);
    if (n.k === 'neg' || n.k === 'not') walk(n.x);
    if (n.k === 'op') { walk(n.a); walk(n.b); }
    if (n.k === 'fn') n.args.forEach(walk);
  };
  walk(typed.ast);
  expect(all.map((n) => typed.types.get(n))).toEqual(
    ['date', 'checkbox', 'date', 'date', 'date', 'date', 'date', 'number', 'number', 'number', 'number', 'number']);
  const asText = (id: string) => (id === 'hours' ? 'text' as const : typeOf(orders)(id));
  expect(typeStoredFormula(ok('[Hours] * 2').ast, asText)).toBeNull();
});

test('a stored tree is typed from a checked copy: extra properties on the input never reach the result', () => {
  const raw = { k: 'op', op: '*', a: { k: 'field', id: 'hours', sql: 'x' }, b: { k: 'num', v: '2', extra: 1 }, evil: true };
  const typed = typeStoredFormula(raw as unknown as FormulaNode, typeOf(orders))!;
  expect(typed.ast).toEqual({ k: 'op', op: '*', a: { k: 'field', id: 'hours' }, b: { k: 'num', v: '2' } });
  expect(typed.ast).not.toBe(raw);
  expect(typed.types.get(typed.ast)).toBe('number');
  expect(typed.types.has(raw as unknown as FormulaNode)).toBe(false);
});

/** Every problem a formula can be refused with, each path driven once. */
function everyProblem(): string[] {
  const lost = { ...orders.fields[8]!, id: 'lost', name: 'Lost', config: { kind: 'lookup' as const, linkFieldId: 'machine', targetFieldId: 'gone' } };
  const t = withFields(orders, lost, formula('wo', 'double', 'Double', ok('[Total] * 2').ast, 'number', '', 11));
  const long = chain(8);
  const texts: [string, FormulaScope][] = [
    ...[
      '', ' \t\r\n', 'x'.repeat(1001), '1 + \u0001', "'a'", '1 # 2', '1 +  ', '"abc', '"a\u0001"', '[Hours', '[a\u0001]', '[ ]',
      '1234567890123456', 'today', 'sum(1)', 'Hours', `${'('.repeat(33)}1${')'.repeat(33)}`, '(1', '1 +', '1 )',
      ...PROBLEMS.map(([text]) => text),
      '[Notes] / 2', '[Notes] - 1', '"a" or true', 'true and 1', '[Opened] = [Hours]',
      ...FORMULA_FUNCTIONS.map((f) => `${f.name}(${'1, '.repeat(f.name === 'min' || f.name === 'max' ? 0 : 4)}1)`),
      'floor("a")', 'ceil("a")', 'trim(1)', 'lower(1)', 'right(1, 1)', 'right("a", "b")', 'month(1)', 'day(1)', 'date(1, 1, "a")',
    ].map((text): [string, FormulaScope] => [text, scopeOf(t)]),
    ['[Total]', scopeOf(t, 'total')], ['[Double]', scopeOf(t, 'total')], ['[Lost]', scopeOf(t)], ['[F8]', scopeOf(long)],
  ];
  return texts.map(([text, scope]) => {
    const r = checkFormula(text, scope);
    if (r.ok) throw new Error(`accepted: ${text}`);
    return r.error.message;
  });
}

test('no message the formula checks give says column, row, expression, syntax, token or parse', () => {
  const messages = new Set(everyProblem());
  expect(messages.size).toBeGreaterThan(60);
  for (const message of messages) expect(message).not.toMatch(/\b(columns?|rows?|expressions?|syntax|tokens?|parse[sd]?)\b/i);
});

/** A stored formula of exactly `nodes` parts (odd, at most 999): 1 + 1 + … + 1. */
function sized(id: string, nodes: number, position: number): FieldDef {
  let ast: FormulaNode = { k: 'num', v: '1' };
  for (let i = 1; i < nodes; i += 2) ast = { k: 'op', op: '+', a: ast, b: { k: 'num', v: '1' } };
  return formula('wo', id, id.toUpperCase(), ast, 'number', '', position);
}
const plusOnes = (nodes: number) => `1${'+1'.repeat((nodes - 1) / 2)}`;
const TOO_LARGE = "This table's formulas are too large together. Shorten a formula or remove one.";
/** Work Orders with Total (5 parts) and stored formulas A to E of 999, 999, 999, 999 and 991 parts: 4,992 together. */
const nearlyFull = withFields(orders, sized('a', 999, 20), sized('b', 999, 21), sized('c', 999, 22), sized('d', 999, 23),
  sized('e', 991, 24));

test('a table\'s formulas may have 5,000 parts together, and a formula that would pass that is refused with no position', () => {
  expect(formulaNodeCount(ok(plusOnes(7), scopeOf(nearlyFull)).ast)).toBe(7);
  const r = checkFormula(plusOnes(9), scopeOf(nearlyFull));
  expect(r.ok ? null : r.error).toEqual({ message: TABLE_FORMULAS_TOO_LARGE, at: null });
  expect(problem(plusOnes(9), scopeOf(nearlyFull))).toBe(TOO_LARGE);
  expect(problem('[Hours] + [Rate] * 2 - [Parts cost] / 4', scopeOf(nearlyFull))).toBe(TOO_LARGE);
});

test('a change is judged by the table as it would be after it: a formula may grow into room and not past it', () => {
  // Total has 5 parts; as 13 it fills the table to exactly 5,000.
  expect(ok(plusOnes(13), scopeOf(nearlyFull, 'total')).resultType).toBe('number');
  expect(problem(plusOnes(15), scopeOf(nearlyFull, 'total'))).toBe(TOO_LARGE);
  expect(ok(plusOnes(999), scopeOf(nearlyFull, 'e')).resultType).toBe('number');
  expect(problem(plusOnes(9), scopeOf(withFields(nearlyFull, sized('f', 3, 25)), 'f'))).toBe(TOO_LARGE);
});

test('a table already over the bound can still have a formula made smaller or kept the same size, and nothing larger', () => {
  const over = withFields(nearlyFull, sized('f', 999, 25));
  expect(problem('1', scopeOf(over))).toBe(TOO_LARGE);
  expect(ok(plusOnes(3), scopeOf(over, 'a')).resultType).toBe('number');
  expect(ok(plusOnes(999), scopeOf(over, 'a')).resultType).toBe('number');
  expect(ok('[Hours] * 2', scopeOf(over, 'total')).resultType).toBe('number');
  expect(problem('[Hours] * [Rate] + [Parts cost] + 1', scopeOf(over, 'total'))).toBe(TOO_LARGE);
});

test('settings that fail the stored check count for nothing toward the bound, and other tables count for nothing', () => {
  const damaged = { ...sized('bad', 999, 30), config: { kind: 'formula', ast: { k: 'nope' }, resultType: 'number' } } as unknown as FieldDef;
  expect(ok(plusOnes(7), scopeOf(withFields(nearlyFull, damaged))).resultType).toBe('number');
  const other = { ...equipment, fields: [...equipment.fields, ...['p', 'q', 'r', 's', 't', 'u'].map((id) => ({ ...sized(id, 999, 9), tableId: 'eq' }))] };
  const scope: FormulaScope = { fields: orders.fields, tables: new Map([[orders.id, orders], [other.id, other]]), selfId: null };
  expect(ok(plusOnes(999), scope).resultType).toBe('number');
});

test('a problem after characters outside the basic plane is placed by characters, not by UTF-16 units', () => {
  expect(problem('"🚜🚜" & [Hrs]')).toBe('There is no field named "Hrs" (at character 8)');
  expect(problem('if([Paid], "🚜", 1)')).toBe('Both values in if must be the same kind; one is text and the other is a number (at character 17)');
});

test('formulaUsesField follows formulas through other formulas, and nothing else', () => {
  const twice = ok('[Total] * 2');
  let t = withFields(orders, formula('wo', 'twice', 'Twice', twice.ast, 'number', '', 20));
  const again = ok('[Twice] + [Hours]', scopeOf(t));
  t = withFields(t, formula('wo', 'again', 'Again', again.ast, 'number', '', 21));
  const byId = (id: string) => t.fields.find((f) => f.id === id)!;
  expect(['twice', 'again', 'total', 'hours'].map((id) => formulaUsesField(byId(id), 'total', t.fields))).toEqual([true, true, false, false]);
  expect(formulaUsesField(byId('again'), 'hours', t.fields)).toBe(true);
  expect(formulaUsesField(byId('twice'), 'again', t.fields)).toBe(false);
});

test('an attachment field cannot be used in a formula, shown by a lookup or totalled by a rollup, and each refusal says so', () => {
  const photos: FieldDef = { id: 'photos', tableId: 'wo', name: 'Photos', type: 'attachment', required: false, position: 20, options: null, config: null };
  const w = withFields(orders, photos);
  expect(problem('[Photos] & ""', scopeOf(w))).toBe('"Photos" holds files, so a formula can\'t use it (at character 1)');
  expect(fieldFormulaType(photos, scopeOf(w))).toBeNull();
  expect(lookupTargetProblem(photos, w.fields)).toBe("An attachment field can't be shown by a lookup");
  for (const fn of ['sum', 'avg', 'min', 'max'] as const) expect(rollupTargetProblem(fn, photos, w.fields)).toBe("An attachment field can't be totalled by a rollup");
  expect(recordNameField([photos, ...orders.fields.map((f) => ({ ...f, position: f.position + 1 }))], 'photos')?.id).toBe('hours');
});

test('a formula can\'t use a person field, and a lookup or rollup can\'t show or total one', () => {
  const assigned: FieldDef = { id: 'assigned', tableId: 'wo', name: 'Assigned To', type: 'user', required: false, position: 20, options: null, config: null };
  const w = withFields(orders, assigned);
  expect(problem('[Assigned To]', scopeOf(w))).toBe('"Assigned To" holds a person, so a formula can\'t use it (at character 1)');
  expect(problem('[Hours] & [assigned to]', scopeOf(w))).toBe('"Assigned To" holds a person, so a formula can\'t use it (at character 11)');
  expect(fieldFormulaType(assigned, scopeOf(w))).toBeNull();
  expect(lookupTargetProblem(assigned, w.fields)).toBe("A person field can't be shown by a lookup");
  for (const fn of ['sum', 'avg', 'min', 'max'] as const) expect(rollupTargetProblem(fn, assigned, w.fields)).toBe("A person field can't be totalled by a rollup");
  expect(recordNameField([assigned, ...orders.fields.map((f) => ({ ...f, position: f.position + 1 }))], 'assigned')?.id).toBe('hours');
});
