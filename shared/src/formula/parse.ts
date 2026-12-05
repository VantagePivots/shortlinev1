import type { FormulaFn, FormulaOp } from '../types.js';
import { isFormulaFn } from './functions.js';
import { FORMULA_LIMITS, NUMBER_LITERAL, echoText, formulaLengthProblem, type FormulaError } from './limits.js';

/** A formula as read from its text, with the offset each part starts at. */
export type Expr =
  | { k: 'num'; v: string; at: number }
  | { k: 'str'; v: string; at: number }
  | { k: 'bool'; v: boolean; at: number }
  | { k: 'ref'; name: string; at: number }
  | { k: 'neg'; x: Expr; at: number }
  | { k: 'not'; x: Expr; at: number }
  | { k: 'op'; op: FormulaOp; a: Expr; b: Expr; at: number; opAt: number }
  | { k: 'fn'; fn: FormulaFn; args: Expr[]; at: number };

export type ParseResult = { ok: true; expr: Expr } | { ok: false; error: FormulaError };

type Keyword = 'true' | 'false' | 'and' | 'or' | 'not';
type Punct = '(' | ')' | ',' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '&' | '+' | '-' | '*' | '/';

type Token =
  | { t: 'num'; v: string; at: number; end: number }
  | { t: 'str'; v: string; at: number; end: number }
  | { t: 'ref'; name: string; at: number; end: number }
  | { t: 'kw'; kw: Keyword; at: number; end: number }
  | { t: 'fn'; fn: FormulaFn; at: number; end: number }
  | { t: 'punct'; p: Punct; at: number; end: number }
  | { t: 'end'; at: number; end: number };

class Refused extends Error {
  constructor(readonly error: FormulaError) {
    super(error.message);
  }
}

function refuse(message: string, at: number): never {
  throw new Refused({ message, at });
}

const KEYWORDS: ReadonlySet<string> = new Set<Keyword>(['true', 'false', 'and', 'or', 'not']);
/** Spaces between parts: tabs, line breaks, every Unicode space separator (the non-breaking space among them) and the byte-order mark. */
const SPACE = /[\t\r\n\p{Zs}\ufeff]/u;
const ONLY_SPACE = /^[\t\r\n\p{Zs}\ufeff]*$/u;
const CONTROL = /\p{Cc}/u;
const WORD_START = /[\p{L}_]/u;
const WORD_REST = /[\p{L}\p{M}\p{N}_]/u;
const DIGIT = /[0-9]/;
/**
 * Curly double quotes that open text. Text opened by one closes at the next curly double quote of any kind, and a
 * straight quote inside it is an ordinary character; text opened by a straight quote closes only at a straight quote.
 */
const CURLY_OPEN: ReadonlySet<string> = new Set(['\u201c', '\u201e', '\u201f']);
const CURLY_CLOSE: ReadonlySet<string> = new Set(['\u201c', '\u201d', '\u201e', '\u201f']);
/** Straight and curly single quotes, which people use for text by mistake. */
const SINGLE_QUOTES: ReadonlySet<string> = new Set(["'", '\u2018', '\u2019', '\u201a', '\u201b']);
/** Two-character operators, and what each is read as: <> is the spreadsheet way of writing !=. */
const TWO_CHAR: ReadonlyMap<string, Punct> = new Map<string, Punct>([['!=', '!='], ['<=', '<='], ['>=', '>='], ['<>', '!=']]);
const ONE_CHAR: ReadonlySet<string> = new Set(['(', ')', ',', '=', '<', '>', '&', '+', '-', '*', '/']);
const COMPARE: ReadonlySet<string> = new Set(['=', '!=', '<', '<=', '>', '>=']);

function isControl(c: string): boolean {
  return c !== '\t' && c !== '\r' && c !== '\n' && CONTROL.test(c);
}

/**
 * True when the UTF-16 unit at `i` is half of a surrogate pair with its other half missing: text that is not a whole
 * character, which nothing can store.
 */
function isLoneSurrogate(text: string, i: number): boolean {
  const unit = text.charCodeAt(i);
  if (unit >= 0xd800 && unit <= 0xdbff) {
    const next = text.charCodeAt(i + 1);
    return !(next >= 0xdc00 && next <= 0xdfff);
  }
  if (unit >= 0xdc00 && unit <= 0xdfff) {
    const before = i > 0 ? text.charCodeAt(i - 1) : 0;
    return !(before >= 0xd800 && before <= 0xdbff);
  }
  return false;
}

/** True when the text has nothing in it but spaces of any kind, so there is no formula yet. */
export function isBlankFormula(text: string): boolean {
  return ONLY_SPACE.test(text);
}

/** Reads tokens one at a time, only as far as the parser has asked. */
class Lexer {
  private pos = 0;
  private current: Token | null = null;

  /** Half of a surrogate pair is refused wherever it is, before anything else is read: nothing can store it. */
  constructor(private readonly text: string) {
    for (let i = 0; i < text.length; i++) {
      if (isLoneSurrogate(text, i)) refuse("The formula contains a character that can't be used", i);
    }
  }

  peek(): Token {
    this.current ??= this.read();
    return this.current;
  }

  next(): Token {
    const tok = this.peek();
    this.current = null;
    return tok;
  }

  /** The token exactly as it was typed. */
  written(tok: Token): string {
    return this.text.slice(tok.at, tok.end);
  }

  private read(): Token {
    const text = this.text;
    while (this.pos < text.length && SPACE.test(text[this.pos]!)) this.pos++;
    const at = this.pos;
    if (at >= text.length) return { t: 'end', at: text.length, end: text.length };
    const c = String.fromCodePoint(text.codePointAt(at)!);

    if (isControl(c)) refuse("The formula contains a character that can't be used", at);
    if (SINGLE_QUOTES.has(c)) refuse('Put text in double quotes, like "this"', at);
    if (c === '"' || CURLY_OPEN.has(c)) return this.readText(at);
    if (c === '[') return this.readField(at);
    if (DIGIT.test(c) || (c === '.' && DIGIT.test(text[at + 1] ?? ''))) return this.readNumber(at);
    if (WORD_START.test(c)) return this.readWord(at);

    const two = TWO_CHAR.get(text.slice(at, at + 2));
    if (two) {
      this.pos = at + 2;
      return { t: 'punct', p: two, at, end: this.pos };
    }
    if (ONE_CHAR.has(c)) {
      this.pos = at + 1;
      return { t: 'punct', p: c as Punct, at, end: this.pos };
    }
    refuse(`"${echoText(c)}" can't be used in a formula`, at);
  }

  /**
   * Text, closed by the kind of quote that opened it: a straight quote by a straight quote (two together inside it are
   * one), a curly quote by any curly quote. A quote of the other kind inside it is an ordinary character.
   */
  private readText(at: number): Token {
    const text = this.text;
    const straight = text[at] === '"';
    let v = '';
    let i = at + 1;
    for (;;) {
      if (i >= text.length) refuse('Close the text with "', at);
      const c = text[i]!;
      if (straight && c === '"' && text[i + 1] === '"') {
        v += '"';
        i += 2;
        continue;
      }
      if (straight ? c === '"' : CURLY_CLOSE.has(c)) {
        this.pos = i + 1;
        return { t: 'str', v, at, end: this.pos };
      }
      if (isControl(c)) refuse("The formula contains a character that can't be used", i);
      v += c;
      i++;
    }
  }

  private readField(at: number): Token {
    const text = this.text;
    let name = '';
    let i = at + 1;
    for (;;) {
      if (i >= text.length) refuse('Close the field name with ]', at);
      const c = text[i]!;
      if (c === ']') {
        if (text[i + 1] === ']') {
          name += ']';
          i += 2;
          continue;
        }
        break;
      }
      if (isControl(c)) refuse("The formula contains a character that can't be used", i);
      name += c;
      i++;
    }
    this.pos = i + 1;
    name = name.trim();
    if (name === '') refuse('Write a field name between [ and ]', at);
    return { t: 'ref', name, at, end: this.pos };
  }

  /** A number as written, or one written from its point (.5), which is kept as 0.5. */
  private readNumber(at: number): Token {
    const written = /^\d*(?:\.\d+)?/.exec(this.text.slice(at))![0];
    const v = written.startsWith('.') ? `0${written}` : written;
    if (!NUMBER_LITERAL.test(v)) refuse('Numbers in a formula can have up to 15 digits before the point and 6 after', at);
    this.pos = at + written.length;
    return { t: 'num', v, at, end: this.pos };
  }

  private readWord(at: number): Token {
    const text = this.text;
    let i = at;
    while (i < text.length) {
      const c = String.fromCodePoint(text.codePointAt(i)!);
      if (!(i === at ? WORD_START : WORD_REST).test(c)) break;
      i += c.length;
    }
    const word = text.slice(at, i);
    this.pos = i;
    const lower = word.toLowerCase();
    if (KEYWORDS.has(lower)) return { t: 'kw', kw: lower as Keyword, at, end: i };

    let j = i;
    while (j < text.length && SPACE.test(text[j]!)) j++;
    const called = text[j] === '(';
    if (isFormulaFn(lower)) {
      if (!called) refuse(`Write ${lower} with ( ) after it`, at);
      return { t: 'fn', fn: lower, at, end: i };
    }
    if (called) refuse(`There is no function named "${echoText(word)}"`, at);
    refuse('Put field names in square brackets, like [Hours], and text in double quotes, like "Open"', at);
  }
}

/** Reads a formula's text into a tree, or says what is wrong and where. */
export function parseFormula(text: string): ParseResult {
  if (isBlankFormula(text)) return { ok: false, error: { message: 'Write a formula', at: 0 } };
  const tooLong = formulaLengthProblem(text);
  if (tooLong) return { ok: false, error: tooLong };
  try {
    return { ok: true, expr: new Parser(text).formula() };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.error };
    throw e;
  }
}

class Parser {
  private readonly lex: Lexer;
  private depth = 0;

  constructor(private readonly text: string) {
    this.lex = new Lexer(text);
  }

  /** The whole formula. One = at the very start, as spreadsheets write formulas, is left out. */
  formula(): Expr {
    const first = this.lex.peek();
    if (first.t === 'punct' && first.p === '=') this.lex.next();
    const expr = this.or();
    const tok = this.lex.peek();
    if (tok.t !== 'end') this.misplaced(tok);
    return expr;
  }

  private misplaced(tok: Token): never {
    if (tok.t === 'end') refuse('The formula ends too soon', this.text.length);
    refuse(`"${echoText(this.lex.written(tok))}" doesn't belong here`, tok.at);
  }

  /** Opens one level of nesting for the token at `at`, refusing one too many. */
  private enter(at: number): void {
    if (this.depth >= FORMULA_LIMITS.maxNesting) {
      refuse(`Too many levels inside each other; the most is ${FORMULA_LIMITS.maxNesting}`, at);
    }
    this.depth++;
  }

  private leave(): void {
    this.depth--;
  }

  private binary(op: FormulaOp, a: Expr, b: Expr, opAt: number): Expr {
    return { k: 'op', op, a, b, at: a.at, opAt };
  }

  private or(): Expr {
    let a = this.and();
    for (let tok = this.lex.peek(); tok.t === 'kw' && tok.kw === 'or'; tok = this.lex.peek()) {
      this.lex.next();
      a = this.binary('or', a, this.and(), tok.at);
    }
    return a;
  }

  private and(): Expr {
    let a = this.not();
    for (let tok = this.lex.peek(); tok.t === 'kw' && tok.kw === 'and'; tok = this.lex.peek()) {
      this.lex.next();
      a = this.binary('and', a, this.not(), tok.at);
    }
    return a;
  }

  private not(): Expr {
    const tok = this.lex.peek();
    if (tok.t === 'kw' && tok.kw === 'not') {
      this.lex.next();
      this.enter(tok.at);
      const x = this.not();
      this.leave();
      return { k: 'not', x, at: tok.at };
    }
    return this.compare();
  }

  private compare(): Expr {
    let a = this.join();
    for (let tok = this.lex.peek(); tok.t === 'punct' && COMPARE.has(tok.p); tok = this.lex.peek()) {
      this.lex.next();
      a = this.binary(tok.p as FormulaOp, a, this.join(), tok.at);
    }
    return a;
  }

  private join(): Expr {
    let a = this.add();
    for (let tok = this.lex.peek(); tok.t === 'punct' && tok.p === '&'; tok = this.lex.peek()) {
      this.lex.next();
      a = this.binary('&', a, this.add(), tok.at);
    }
    return a;
  }

  private add(): Expr {
    let a = this.mul();
    for (let tok = this.lex.peek(); tok.t === 'punct' && (tok.p === '+' || tok.p === '-'); tok = this.lex.peek()) {
      this.lex.next();
      a = this.binary(tok.p, a, this.mul(), tok.at);
    }
    return a;
  }

  private mul(): Expr {
    let a = this.unary();
    for (let tok = this.lex.peek(); tok.t === 'punct' && (tok.p === '*' || tok.p === '/'); tok = this.lex.peek()) {
      this.lex.next();
      a = this.binary(tok.p, a, this.unary(), tok.at);
    }
    return a;
  }

  private unary(): Expr {
    const tok = this.lex.peek();
    if (tok.t === 'punct' && tok.p === '-') {
      this.lex.next();
      this.enter(tok.at);
      const x = this.unary();
      this.leave();
      return { k: 'neg', x, at: tok.at };
    }
    return this.primary();
  }

  private primary(): Expr {
    const tok = this.lex.next();
    switch (tok.t) {
      case 'num': return { k: 'num', v: tok.v, at: tok.at };
      case 'str': return { k: 'str', v: tok.v, at: tok.at };
      case 'ref': return { k: 'ref', name: tok.name, at: tok.at };
      case 'kw':
        if (tok.kw === 'true' || tok.kw === 'false') return { k: 'bool', v: tok.kw === 'true', at: tok.at };
        return this.misplaced(tok);
      case 'fn': return this.call(tok.fn, tok.at);
      case 'punct':
        if (tok.p === '(') {
          this.enter(tok.at);
          const inner = this.or();
          this.close(tok.at);
          this.leave();
          return inner;
        }
        return this.misplaced(tok);
      case 'end': return this.misplaced(tok);
    }
  }

  private call(fn: FormulaFn, at: number): Expr {
    this.enter(at);
    const open = this.lex.next();               // the lexer only makes a function token when ( follows
    const args: Expr[] = [];
    const first = this.lex.peek();
    if (first.t === 'punct' && first.p === ')') {
      this.lex.next();
    } else {
      args.push(this.or());
      for (let tok = this.lex.peek(); tok.t === 'punct' && tok.p === ','; tok = this.lex.peek()) {
        this.lex.next();
        args.push(this.or());
      }
      this.close(open.at);
    }
    this.leave();
    return { k: 'fn', fn, args, at };
  }

  /** Reads the ) that closes the ( at `openAt`. */
  private close(openAt: number): void {
    const tok = this.lex.next();
    if (tok.t === 'punct' && tok.p === ')') return;
    if (tok.t === 'end') refuse('Close the ( with )', openAt);
    this.misplaced(tok);
  }
}
