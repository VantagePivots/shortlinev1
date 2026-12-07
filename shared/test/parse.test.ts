import { expect, test } from 'vitest';
import type { FormulaNode } from '../src/types.js';
import {
  FORMULA_FUNCTIONS, echoText, fieldRef, formulaErrorText, isBlankFormula, parseFormula, printFormula, type Expr,
} from '../src/formula/index.js';

/** The parsed tree, fully bracketed so precedence shows: (+ 1 (* 2 3)). */
function lisp(e: Expr): string {
  switch (e.k) {
    case 'num': return e.v;
    case 'str': return JSON.stringify(e.v);
    case 'bool': return String(e.v);
    case 'ref': return `[${e.name}]`;
    case 'neg': case 'not': return `(${e.k} ${lisp(e.x)})`;
    case 'op': return `(${e.op} ${lisp(e.a)} ${lisp(e.b)})`;
    case 'fn': return `(${e.fn}${e.args.map((a) => ` ${lisp(a)}`).join('')})`;
  }
}
function tree(text: string): string {
  const r = parseFormula(text);
  if (!r.ok) throw new Error(formulaErrorText(r.error, text));
  return lisp(r.expr);
}
function problem(text: string): string {
  const r = parseFormula(text);
  if (r.ok) throw new Error(`parsed: ${text}`);
  return formulaErrorText(r.error, text);
}
/** The parsed tree with each field name standing in for its id, so it can be printed. */
function node(e: Expr): FormulaNode {
  switch (e.k) {
    case 'ref': return { k: 'field', id: e.name };
    case 'neg': return { k: 'neg', x: node(e.x) };
    case 'not': return { k: 'not', x: node(e.x) };
    case 'op': return { k: 'op', op: e.op, a: node(e.a), b: node(e.b) };
    case 'fn': return { k: 'fn', fn: e.fn, args: e.args.map(node) };
    default: { const { at: _at, ...rest } = e; return rest as FormulaNode; }
  }
}
const reprint = (text: string) => { const r = parseFormula(text); if (!r.ok) throw new Error(text); return printFormula(node(r.expr), (id) => id); };

const PARSES: [string, string][] = [
  ['[Hours] * [Rate] + [Parts cost]', '(+ (* [Hours] [Rate]) [Parts cost])'],
  ['1 + 2 * 3 - 4 / 2', '(- (+ 1 (* 2 3)) (/ 4 2))'],
  ['(1 + 2) * 3', '(* (+ 1 2) 3)'],
  ['10 - 4 - 3', '(- (- 10 4) 3)'],
  ['-[Tare] * 2', '(* (neg [Tare]) 2)'],
  ['text([Date]) & " " & [Ticket]', '(& (& (text [Date]) " ") [Ticket])'],
  ['[A] & 1 + 2', '(& [A] (+ 1 2))'],
  ['[A] + 1 > 2 & "x"', '(> (+ [A] 1) (& 2 "x"))'],
  ['not [Paid] or [Due] < today() and [Open]', '(or (not [Paid]) (and (< [Due] (today)) [Open]))'],
  ['not [A] = 1', '(not (= [A] 1))'],
  ['[A] != 1 and [A] <= 2 and [A] >= 0', '(and (and (!= [A] 1) (<= [A] 2)) (>= [A] 0))'],
  ['IF([Hours] > 8, "long", "short")', '(if (> [Hours] 8) "long" "short")'],
  ['Round( [x] , 2 )', '(round [x] 2)'],
  ['TRUE and False', '(and true false)'],
  ['"say ""hi"""', '"say \\"hi\\""'],
  ['[Parts ]] cost]', '[Parts ] cost]'],
  ['[  Hours  ]', '[Hours]'],
  ['0.5 + 12', '(+ 0.5 12)'],
  ['min(1, 2, 3)', '(min 1 2 3)'],
  ['--1', '(neg (neg 1))'],
  ['2 - -3', '(- 2 (neg 3))'],
  ['[a]\n*\t[b]', '(* [a] [b])'],
  ['"100% \\ done"', '"100% \\\\ done"'],
];
test.each(PARSES)('%s parses as %s', (text, expected) => {
  expect(tree(text)).toBe(expected);
});

test.each([
  ['', 'Write a formula (at character 1)'],
  ['   ', 'Write a formula (at character 1)'],
  ['x'.repeat(1001), 'Keep the formula under 1,000 characters (at character 1001)'],
  ['[Hours] * ', 'The formula ends too soon (at character 11)'],
  ['(1 + 2', 'Close the ( with ) (at character 1)'],
  ['1 + 2)', '")" doesn\'t belong here (at character 6)'],
  ['[Hours', 'Close the field name with ] (at character 1)'],
  ['[ ]', 'Write a field name between [ and ] (at character 1)'],
  ['"abc', 'Close the text with " (at character 1)'],
  ["'abc'", 'Put text in double quotes, like "this" (at character 1)'],
  ['1 # 2', '"#" can\'t be used in a formula (at character 3)'],
  ['1 ! 2', '"!" can\'t be used in a formula (at character 3)'],
  ['1.', '"." can\'t be used in a formula (at character 2)'],
  ['1 + \u0001', 'The formula contains a character that can\'t be used (at character 5)'],
  ['Hours * 2', 'Put field names in square brackets, like [Hours], and text in double quotes, like "Open" (at character 1)'],
  ['sum(1, 2)', 'There is no function named "sum" (at character 1)'],
  ['today', 'Write today with ( ) after it (at character 1)'],
  ['1234567890123456', 'Numbers in a formula can have up to 15 digits before the point and 6 after (at character 1)'],
  ['1.1234567', 'Numbers in a formula can have up to 15 digits before the point and 6 after (at character 1)'],
  ['[A] [B]', '"[B]" doesn\'t belong here (at character 5)'],
  ['1 +, 2', '"," doesn\'t belong here (at character 4)'],
  ['1 = = 2', '"=" doesn\'t belong here (at character 5)'],
  ['and 1', '"and" doesn\'t belong here (at character 1)'],
])('%j is refused: %s', (text, message) => {
  expect(problem(text)).toBe(message);
});

test('nesting up to 32 levels is fine; the 33rd is refused where it opens', () => {
  expect(tree(`${'('.repeat(32)}1${')'.repeat(32)}`)).toBe('1');
  expect(problem(`${'('.repeat(33)}1${')'.repeat(33)}`)).toBe('Too many levels inside each other; the most is 32 (at character 33)');
  expect(parseFormula(`${'abs('.repeat(32)}1${')'.repeat(32)}`).ok).toBe(true);
  expect(problem(`${'abs('.repeat(33)}1${')'.repeat(33)}`)).toBe('Too many levels inside each other; the most is 32 (at character 129)');
  expect(parseFormula(`${'-'.repeat(32)}1`).ok).toBe(true);
  expect(problem(`${'-'.repeat(33)}1`)).toBe('Too many levels inside each other; the most is 32 (at character 33)');
  expect(problem(`${'not '.repeat(33)}true`)).toBe('Too many levels inside each other; the most is 32 (at character 129)');
});

test('a formula of exactly 1,000 characters is read', () => {
  const text = `${'1+'.repeat(499)}11`;
  expect(text).toHaveLength(1000);
  expect(parseFormula(text).ok).toBe(true);
});

test.each([
  ['[Hours]*[Rate]+[Parts cost]', '[Hours] * [Rate] + [Parts cost]'],
  ['(1 + 2) * 3', '(1 + 2) * 3'],
  ['1 + (2 * 3)', '1 + 2 * 3'],
  ['10 - (4 - 3)', '10 - (4 - 3)'],
  ['(10 - 4) - 3', '10 - 4 - 3'],
  ['-(1 + 2)', '-(1 + 2)'],
  ['NOT ([a] AND [b])', 'not ([a] and [b])'],
  ['not ([a] = 1)', 'not [a] = 1'],
  ['IF(TRUE,"a ""b""","c")', 'if(true, "a ""b""", "c")'],
  ['[a] & ([b] & [c])', '[a] & ([b] & [c])'],
  ['--1', '--1'],
  ['2 - -3', '2 - -3'],
  ['ROUND([x]/3,2)', 'round([x] / 3, 2)'],
  ['today()', 'today()'],
])('%s prints as %s', (text, printed) => {
  expect(reprint(text)).toBe(printed);
});

test('printing then reading gives the same tree for every formula above', () => {
  for (const [text] of PARSES) expect(tree(reprint(text))).toBe(tree(text));
});

test('field names with brackets, quotes and spaces survive printing and reading back', () => {
  for (const name of ['Parts ] cost', 'Size [in]', 'Say "hi"', ']]', 'a]]b', 'Ünïcödé', '[x]']) {
    const text = printFormula({ k: 'op', op: '&', a: { k: 'field', id: 'f1' }, b: { k: 'str', v: 'a "q" ]' } }, () => name);
    expect(tree(text)).toBe(`(& [${name}] ${JSON.stringify('a "q" ]')})`);
  }
  expect(fieldRef('Size [in]')).toBe('[Size [in]]]');
  expect(printFormula({ k: 'field', id: 'gone' }, () => null)).toBe('[deleted field]');
});

test('the function list names every function with a one-line description', () => {
  expect(FORMULA_FUNCTIONS.map((f) => f.name)).toEqual(['if', 'isblank', 'round', 'abs', 'floor', 'ceil', 'min', 'max', 'text',
    'upper', 'lower', 'trim', 'len', 'left', 'right', 'today', 'year', 'month', 'day', 'date']);
  for (const f of FORMULA_FUNCTIONS) {
    expect(f.signature.startsWith(`${f.name}(`)).toBe(true);
    expect(f.describe).not.toMatch(/\n/);
    expect(`${f.describe} ${f.usage}`).not.toMatch(/\b(columns?|rows?|expressions?|syntax)\b/i);
  }
  expect(FORMULA_FUNCTIONS.find((f) => f.name === 'round')).toEqual({ name: 'round', signature: 'round(number, places)',
    describe: 'Rounds to that many decimal places, or to a whole number when places is left out',
    usage: 'round needs a number, and can take the number of decimal places' });
});

test.each([
  ['# + 1', '"#" can\'t be used in a formula (at character 1)'],
  ['[Parts ]] cost] # 1', '"#" can\'t be used in a formula (at character 17)'],
  ['"say ""hi""" # 1', '"#" can\'t be used in a formula (at character 14)'],
  ['[a]]] [b]', '"[b]" doesn\'t belong here (at character 7)'],
  ['"a""b" "c"', '""c"" doesn\'t belong here (at character 8)'],
  ['1 <= >= 2', '">=" doesn\'t belong here (at character 6)'],
  ['123456 + Hours', 'Put field names in square brackets, like [Hours], and text in double quotes, like "Open" (at character 10)'],
  ['1 + 2 #', '"#" can\'t be used in a formula (at character 7)'],
  ['1 + 2 +', 'The formula ends too soon (at character 8)'],
  ['1 + 2 +   ', 'The formula ends too soon (at character 11)'],
  ['abs(1', 'Close the ( with ) (at character 4)'],
  ['1 + abs  (1', 'Close the ( with ) (at character 10)'],
  ['if(1,', 'The formula ends too soon (at character 6)'],
  ['today(', 'The formula ends too soon (at character 7)'],
  ['(1 2)', '"2" doesn\'t belong here (at character 4)'],
  ['abs(1 2)', '"2" doesn\'t belong here (at character 7)'],
  ['1 + "x\u0001"', 'The formula contains a character that can\'t be used (at character 7)'],
  ['[a\u007f]', 'The formula contains a character that can\'t be used (at character 3)'],
  ['1 + 2 Ünï', 'Put field names in square brackets, like [Hours], and text in double quotes, like "Open" (at character 7)'],
  ['1 + 😀', '"😀" can\'t be used in a formula (at character 5)'],
  ['TODAY', 'Write today with ( ) after it (at character 1)'],
  ['Sum (1)', 'There is no function named "Sum" (at character 1)'],
  ['true(1)', '"(" doesn\'t belong here (at character 5)'],
  ['123456789012345.1234567', 'Numbers in a formula can have up to 15 digits before the point and 6 after (at character 1)'],
])('positions: %j is refused: %s', (text, message) => {
  expect(problem(text)).toBe(message);
});

test('the longest numbers are read and kept exactly as written', () => {
  expect(tree('123456789012345.123456')).toBe('123456789012345.123456');
  expect(tree('007 + 1.500')).toBe('(+ 007 1.500)');
  expect(reprint('007 + 1.500')).toBe('007 + 1.500');
});

test('offsets of each part of the tree', () => {
  const r = parseFormula(' [a]]b] * -"x""y" & abs( 12.5 ) or not true');
  if (!r.ok) throw new Error(r.error.message);
  expect(r.expr).toEqual({
    k: 'op', op: 'or', at: 1, opAt: 32,
    a: { k: 'op', op: '&', at: 1, opAt: 18,
      a: { k: 'op', op: '*', at: 1, opAt: 8,
        a: { k: 'ref', name: 'a]b', at: 1 },
        b: { k: 'neg', at: 10, x: { k: 'str', v: 'x"y', at: 11 } } },
      b: { k: 'fn', fn: 'abs', at: 20, args: [{ k: 'num', v: '12.5', at: 25 }] } },
    b: { k: 'not', at: 35, x: { k: 'bool', v: true, at: 39 } },
  });
});

test('a long run of openers is refused without running out of stack', () => {
  for (const unit of ['(', '-', 'not ', 'abs(']) {
    const text = unit.repeat(Math.floor(1000 / unit.length));
    expect(problem(text)).toBe(`Too many levels inside each other; the most is 32 (at character ${unit.length * 32 + 1})`);
  }
});

test.each([
  ['a - (b - c)', '[a] - ([b] - [c])'],
  ['(a & b) = c', '[a] & [b] = [c]'],
  ['a & (b = c)', '[a] & ([b] = [c])'],
  ['-(not a)', '-(not [a])'],
  ['(not a) = 1', '(not [a]) = 1'],
  ['1 = (not a)', '1 = (not [a])'],
  ['a and not b', '[a] and not [b]'],
  ['(a or b) and c', '([a] or [b]) and [c]'],
  ['a / (b * c)', '[a] / ([b] * [c])'],
  ['-(a * b)', '-([a] * [b])'],
  ['- -a * b', '--[a] * [b]'],
  ['not not a', 'not not [a]'],
  ['(a = b) = c', '[a] = [b] = [c]'],
  ['a = (b = c)', '[a] = ([b] = [c])'],
])('%s keeps its meaning when printed: %s', (text, printed) => {
  const bracketed = text.replace(/\b([abc])\b/g, '[$1]');
  expect(reprint(bracketed)).toBe(printed);
  expect(tree(printed)).toBe(tree(bracketed));
});

test('printing then reading gives the same tree for many generated formulas', () => {
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ops = ['or', 'and', '=', '!=', '<', '<=', '>', '>=', '&', '+', '-', '*', '/'] as const;
  const gen = (d: number): FormulaNode => {
    const pick = d >= 6 ? rand(4) : rand(9);
    switch (pick) {
      case 0: return { k: 'num', v: String(rand(1000)) };
      case 1: return { k: 'str', v: ['', 'a "b"', ']', 'x'][rand(4)]! };
      case 2: return { k: 'bool', v: rand(2) === 0 };
      case 3: return { k: 'field', id: ['A', 'b ]] c', 'Ü'][rand(3)]! };
      case 4: return { k: 'neg', x: gen(d + 1) };
      case 5: return { k: 'not', x: gen(d + 1) };
      case 6: return { k: 'fn', fn: (['if', 'min', 'today', 'abs'] as const)[rand(4)]!, args: Array.from({ length: rand(4) }, () => gen(d + 1)) };
      default: return { k: 'op', op: ops[rand(ops.length)]!, a: gen(d + 1), b: gen(d + 1) };
    }
  };
  for (let i = 0; i < 2000; i++) {
    const ast = gen(0);
    const text = printFormula(ast, (id) => id);
    const r = parseFormula(text);
    if (!r.ok) throw new Error(`${text}: ${formulaErrorText(r.error, text)}`);
    expect(node(r.expr)).toEqual(ast);
  }
});

test('any space, the byte-order mark, tabs and line breaks are spaces between parts; only those is nothing typed', () => {
  for (const blank of [' \t\r\n ', '\u00a0', '\u00a0 \u2003\u3000', '\ufeff', '\u202f\u205f\u2009']) {
    expect(problem(blank)).toBe('Write a formula (at character 1)');
    expect(isBlankFormula(blank)).toBe(true);
  }
  expect(isBlankFormula('\u00a01')).toBe(false);
  expect(tree('1\u00a0+\u20032')).toBe('(+ 1 2)');
  expect(tree('\ufeff[Hours]\u00a0*\u00a02')).toBe('(* [Hours] 2)');
  expect(tree('abs\u00a0(1)')).toBe('(abs 1)');
});
test('a message repeats at most 40 characters of what was typed', () => {
  const word = `a${'b'.repeat(200)}`;
  const cut = `a${'b'.repeat(39)}…`;
  expect(problem(`${word}(1)`)).toBe(`There is no function named "${cut}" (at character 1)`);
  expect(problem(`1 "${'x'.repeat(100)}"`)).toBe(`""${'x'.repeat(39)}…" doesn't belong here (at character 3)`);
  expect(problem(`1 [${'y'.repeat(100)}]`)).toBe(`"[${'y'.repeat(39)}…" doesn't belong here (at character 3)`);
});

test('text is shortened by whole characters, never inside one', () => {
  expect(echoText('😀'.repeat(41))).toBe(`${'😀'.repeat(40)}…`);
  expect(echoText('😀'.repeat(40))).toBe('😀'.repeat(40));
  expect(echoText('')).toBe('');
});

const BARE_WORD = 'Put field names in square brackets, like [Hours], and text in double quotes, like "Open"';

/**
 * Common ways a formula is first typed (curly quotes, a no-break space, a leading `=`, a decimal point with no digit
 * before it, `<>`): what was typed, and what it reads as.
 */
test.each([
  ['\u201cabc\u201d', '"abc"'],
  ['[Hours]\u00a0* 2', '(* [Hours] 2)'],
  ['=[Hours]*[Rate]', '(* [Hours] [Rate])'],
  ['[Hours] * .5', '(* [Hours] 0.5)'],
  ['[Hours] <> 2', '(!= [Hours] 2)'],
])('%j reads as %s', (text, expected) => {
  expect(tree(text)).toBe(expected);
});

test('[Status] = Open says to bracket field names and quote text, at the word', () => {
  expect(problem('[Status] = Open')).toBe(`${BARE_WORD} (at character 12)`);
  expect(problem('Open')).toBe(`${BARE_WORD} (at character 1)`);
  // A function name, a keyword, or a word followed by ( is not a bare word.
  expect(problem('Open(1)')).toBe('There is no function named "Open" (at character 1)');
  expect(problem('today')).toBe('Write today with ( ) after it (at character 1)');
  expect(tree('[a] = true and not false or true')).toBe('(or (and (= [a] true) (not false)) true)');
});

test('a curly double quote opens text, and any curly double quote closes it', () => {
  for (const [open, close] of [['\u201c', '\u201d'], ['\u201e', '\u201c'], ['\u201f', '\u201d'], ['\u201c', '\u201c'], ['\u201e', '\u201f']]) {
    expect(tree(`${open}Open${close}`)).toBe('"Open"');
  }
  expect(tree('[Status] = \u201cOpen\u201d')).toBe('(= [Status] "Open")');
  expect(problem('\u201cabc')).toBe('Close the text with " (at character 1)');
});

test('a closing curly quote may open text too, as Swedish and Finnish text is written', () => {
  expect(tree('\u201dOpen\u201d')).toBe('"Open"');
  expect(reprint('\u201dOpen\u201d')).toBe('"Open"');
  expect(tree('[S] = \u201dOpen\u201d')).toBe('(= [S] "Open")');
  // Inside straight-quoted text it is still an ordinary character.
  expect(tree('"6\u201d pipe"')).toBe(JSON.stringify('6\u201d pipe'));
  expect(problem('\u201dabc')).toBe('Close the text with " (at character 1)');
});

test('text closes only at the kind of quote that opened it', () => {
  const same = (text: string, value: string) => {
    expect(tree(text)).toBe(JSON.stringify(value));
    expect(tree(reprint(text))).toBe(tree(text));
  };
  // Opened straight: a curly quote inside is an ordinary character, and two straight quotes are one.
  same('"6\u201d pipe"', '6\u201d pipe');
  same('"a \u201cb\u201d c"', 'a \u201cb\u201d c');
  same('"say ""hi"" \u201dthere\u201c"', 'say "hi" \u201dthere\u201c');
  expect(tree('[Notes] = "6\u201d pipe"')).toBe('(= [Notes] "6\u201d pipe")');
  // Opened curly: a straight quote inside is an ordinary character, doubled or not.
  same('\u201cOpen\u201d', 'Open');
  same('\u201csay "hi"\u201d', 'say "hi"');
  same('\u201ca ""b""\u201d', 'a ""b""');
  expect(reprint('\u201csay "hi"\u201d')).toBe('"say ""hi"""');
  expect(reprint('"6\u201d pipe"')).toBe('"6\u201d pipe"');
  expect(tree('"a" & \u201cb\u201d & "c"')).toBe('(& (& "a" "b") "c")');
});

test('text opened by a straight quote and never closed by one is unclosed, at the opening quote', () => {
  expect(problem('"abc\u201d')).toBe('Close the text with " (at character 1)');
  expect(problem('[a] & "abc\u201d & [b]')).toBe('Close the text with " (at character 7)');
  expect(problem('\u201cabc"')).toBe('Close the text with " (at character 1)');
});

test('curly and straight single quotes used as text quotes say to use double quotes, at the quote', () => {
  for (const q of ["'", '\u2018', '\u2019', '\u201a', '\u201b']) {
    expect(problem(`1 & ${q}abc${q}`)).toBe('Put text in double quotes, like "this" (at character 5)');
  }
  // Inside text they are just characters.
  expect(tree('"it\u2019s" & "\u2018a\u2019"')).toBe('(& "it\u2019s" "\u2018a\u2019")');
});

test('one = at the very start is left out; a second is not, and positions still count from the start of what was typed', () => {
  expect(tree('=1')).toBe('1');
  expect(tree('  = [a] + 1')).toBe('(+ [a] 1)');
  expect(problem('==1')).toBe('"=" doesn\'t belong here (at character 2)');
  expect(problem('=[Hours] * ')).toBe('The formula ends too soon (at character 12)');
  expect(problem('= 1 # 2')).toBe('"#" can\'t be used in a formula (at character 5)');
  expect(problem('=')).toBe('The formula ends too soon (at character 2)');
  expect(tree('1 = 1')).toBe('(= 1 1)');
});

test('<> is read as !=, and both print as !=', () => {
  expect(tree('[a] <> 1')).toBe(tree('[a] != 1'));
  expect(reprint('[a]<>1')).toBe('[a] != 1');
  expect(problem('1 <> <> 2')).toBe('"<>" doesn\'t belong here (at character 6)');
  expect(tree('1 < -2')).toBe('(< 1 (neg 2))');
});

test('a number may start with a point and is kept with a 0 in front', () => {
  expect(tree('.5')).toBe('0.5');
  expect(tree('-.25 + .123456')).toBe('(+ (neg 0.25) 0.123456)');
  expect(reprint('.5 * [a]')).toBe('0.5 * [a]');
  expect(problem('.1234567')).toBe('Numbers in a formula can have up to 15 digits before the point and 6 after (at character 1)');
  expect(problem('1 + .')).toBe('"." can\'t be used in a formula (at character 5)');
  expect(problem('1.')).toBe('"." can\'t be used in a formula (at character 2)');
});

test('positions stay right after spaces of any kind and a left-out =', () => {
  expect(problem('\u00a0\u2003\u3000[Hours] #')).toBe('"#" can\'t be used in a formula (at character 12)');
  expect(problem('\ufeff=\u00a0Open')).toBe(`${BARE_WORD} (at character 4)`);
  expect(problem('=\u2003\u201cabc')).toBe('Close the text with " (at character 3)');
});

test('every new form reads, prints in the usual way, and reads back to the same tree', () => {
  for (const text of ['\u201cabc\u201d', '[Hours]\u00a0* 2', '=[Hours]*[Rate]', '[Hours] * .5', '[Hours] <> 2', '\u201ea ""b""\u201f',
    '\ufeff= .5 <> [x]\u3000and\u00a0\u201cy\u201d = "z"']) {
    const printed = reprint(text);
    expect(printed).not.toMatch(/[\u201c-\u201f\u00a0\u2003\u3000\ufeff]|<>|^=/);
    expect(tree(printed)).toBe(tree(text));
  }
});

test('half of a surrogate pair anywhere in a formula is a character that can\'t be used, at its place', () => {
  const cant = "The formula contains a character that can't be used";
  expect(problem('1 + \ud800')).toBe(`${cant} (at character 5)`);
  expect(problem('1 + \udc00 + 2')).toBe(`${cant} (at character 5)`);
  expect(problem('"ab\ud83d" & 1')).toBe(`${cant} (at character 4)`);
  expect(problem('"ab\ude00"')).toBe(`${cant} (at character 4)`);
  expect(problem('[Ho\ud83durs]')).toBe(`${cant} (at character 4)`);
  expect(problem('[Hours\ude00]')).toBe(`${cant} (at character 7)`);
  expect(problem('abc\ud800')).toBe(`${cant} (at character 4)`);
  // A whole pair is one character, in text and in names.
  expect(tree('"🚜" & [🚜]')).toBe('(& "🚜" [🚜])');
});

test('positions count characters as a person does: a character outside the basic plane is one', () => {
  expect(problem('"🚜🚜" & [Hrs] #')).toBe('"#" can\'t be used in a formula (at character 14)');
  expect(problem('"🚜🚜" & #')).toBe('"#" can\'t be used in a formula (at character 8)');
  expect(problem('[🚜] + 😀')).toBe('"😀" can\'t be used in a formula (at character 7)');
  expect(problem('"🚜')).toBe('Close the text with " (at character 1)');
  // The length limit counts UTF-16 units; its place falls inside the 500th tractor, the 501st character.
  expect(problem(`"${'🚜'.repeat(500)}"`)).toBe('Keep the formula under 1,000 characters (at character 501)');
  // Offsets inside the tree stay in UTF-16 units, as the text box counts them.
  const r = parseFormula('"🚜" & 1');
  expect(r.ok && r.expr.k === 'op' ? r.expr.opAt : null).toBe(5);
  expect(formulaErrorText({ message: 'Whole', at: null }, '🚜')).toBe('Whole');
});
