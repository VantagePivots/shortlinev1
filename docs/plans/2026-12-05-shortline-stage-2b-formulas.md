# Shortline Stage 2b (Formula Fields) Implementation Plan

**Goal:** A customer can add a formula field that works out a value from other fields of the same record: a work order's total from hours, rate and parts, a load's net weight and a name built from its date and ticket, a machine's next service date and whether it is overdue. They see the result kind or a plain message as they type, from a phone or a desktop, and no formula, however it is written or whatever the records hold, can make a table fail to read.

**Architecture:** The formula language (tokenizer, parser, printer, type checker and function list) is hand-written TypeScript in the `shared` workspace, so the web app checks a formula as it is typed with exactly the server's rules. The server checks again on save and stores the parsed tree with field ids, never the text; the text is rebuilt from the tree with the fields' current names on every read. Formula fields have no column: the record store compiles each stored tree, after checking its shape and re-deriving its types from the current design, into SQL that cannot raise for any stored value, and evaluates it once per record in a `lateral` subquery inside the existing read plan, so sorting, paging, search, labels, lookups and rollups work as they do for other computed fields and every field a formula uses is read under the caller's access decision.

**Tech Stack:** Node.js, TypeScript (strict), Fastify, `pg`, Vitest, React, Vite, React Router, TanStack Query, Testing Library, Playwright. No new dependencies.

**Spec:** `docs/specs/2026-12-04-shortline-design.md`

**Stage 2b scope against the spec:** build-order item 2's formula fields ("Formulas cover arithmetic, dates and text. Matching Quickbase's formula language is not a goal."), the account's time zone that `today()` needs, and the record name built from two fields that `docs/notes/stage-1-carryover.md` lists under "Stage 3 (forms)". Nothing from that file's "Stage 3, grid save path" section belongs here. Number and date display formats, functions over linked records, references to other tables' fields, a time-of-day type, text-to-number conversion and a time zone settings screen are out of scope and are written into the carry-over notes in Task 13.

## Global Constraints

- Node.js 24 or newer; PostgreSQL 16 or newer; TypeScript `strict: true` in every workspace. No ORM. No new dependencies; the lockfile stays committed. The `shared` workspace runs its tests with the `vitest` the other workspaces already use, so the lockfile changes only by that workspace's entry.
- Each account's data lives in its own Postgres schema. Customer tables are real tables. Plain fields and link fields are real columns; lookup, rollup and formula fields have no column.
- Physical names come only from ids, through `server/src/tenant/names.ts`: schemas `acct_<hex>`, tables `t_<hex>`, columns and output aliases `f_<hex>`, link label aliases `l_<hex>`, link constraints `k_<hex>`, link indexes `i_<hex>`, formula subquery aliases `x_<hex>`, and the step subqueries of a long formula `x_<hex>_<n>` through `formulaStepAlias`. No customer-typed text is ever placed in SQL text. All values are bound parameters; record filter fragments go through `Params.fragment`.
- The formula compiler works only from the stored tree. Field references become SQL only through the read plan's own expressions for that field (built from `names.ts`); text literals and the account's time zone are bound parameters through `Params`; number literals are digits that passed `^\d{1,15}(\.\d{1,6})?$`; function and operator names in SQL come from literals in code. Nothing from a formula's text is ever concatenated into SQL.
- A formula cannot make a read fail in a way the person cannot recover from: a read either succeeds or is cut off at the time limit with a message, and the formula can always be changed or deleted, because loading a table's design computes nothing. Every construct compiles to SQL that cannot raise for any stored value, and a stored formula that fails its shape or type check is unreadable (absent from `values`), never an error.
- The formula language lives only in `shared/src/formula/`; the server and the web app import it from `@shortline/shared/formula`. The SQL compiler lives only in `server/src/records/formulaSql.ts`.
- The server enforces access on every read and write. The browser never decides access. Every record read and write goes through `RecordStore` and the `Decision` from `authorize`; labels, lookups, rollups and formulas apply the `view` decision of every table they read, and a formula is unreadable when any field it uses, directly or through other fields, is unreadable.
- An id in a request path that belongs to another account answers `not_found`, never `forbidden`. An id inside a request body that is not in this app gets the same field message whether it is missing, in another app, or in another account.
- Online only: no service worker, no offline cache.
- One responsive web app. Every screen works at 360 px wide and the page never scrolls sideways; only the grid's own box may. Under 640 px the grid is read-only and a tap on a row opens its record.
- Interface copy says "table", "field", "record" and "formula". It never says "schema", "column", "row", "expression" or "syntax". (`expression` is a request and response key, never shown.)
- No limit on the number of users in an account anywhere in code or copy.
- Lock order for design changes is app row, then table rows in id order, then field row. A field operation that touches two tables locks both `core.tables` rows in id order. A design change that alters a linking table first locks the linked (target) record table `in share row exclusive mode`. Changing a formula's text locks every `core.tables` row of its app in id order, then the field row.
- Development-only behavior exists only when `SHORTLINE_DEV=1`.
- A failed cell save stays marked `Not saved` until it is saved or the grid reloads.
- Calculated values (lookup, rollup and formula) are never written: any value sent for one answers `This field is calculated`. A link is read as `{ id, label }` and written as the target record id in a string, or `null`.
- Commit messages are one line with a `feat:`, `fix:`, `docs:`, `test:` or `chore:` prefix and nothing after.

## Review Focus

1. **A stored formula that would make every read of its table fail** (the one failure that locks a customer out of their data): division by zero, numeric overflow, runaway decimal places, impossible dates, date arithmetic past year 9999, giant texts from chained `&`, a 1,000-character chain of `+`, 32 levels of nesting, a chain of 8 formulas each multiplying the last by itself, and a stored tree that was damaged or forged. Pinned in Task 5 (`listing a table never fails, whatever the formulas and the stored values`, `formulas at the limits of size and depth read without failing`, `a damaged stored formula makes only that field unreadable`) and Task 7 (`lookups, rollups and record names built on generated formulas never make a read fail`).
2. **Very large and very small numbers and dates at the edges** (`999999999999999 * 999999999999999`, `0.000001 / 1000000`, `round(1, 999999999)`, `date(2026, 2, 31)`, `[Day] + 999999999999999`, `date(9999, 12, 31) + 1`, `left("abc", -1)`): each gives the stated value or a blank, never an error. Pinned in Task 5 (`numbers and dates at the edges give blanks, never errors`).
3. **A reader who may not see a field a formula uses** (directly, through another formula, through the record name, or through a lookup or rollup of a formula): the formula is absent, it cannot be sorted by, the record name is `Record <id>`, and search never matches the hidden text. Pinned in Task 7 (`a reader who may not see a field a formula uses does not get the formula, its sort, or a record name built from it`).
4. **A chain of formulas edited in the middle** (a type change or a new lookup in the middle of A → B → C, a rollup summing it, a record name built from it, a chain pushed past 8): refused with a message naming every field it would break, and nothing changes. Pinned in Task 9 (`a change in the middle of a chain is refused when it would break what comes after, and nothing changes`).
5. **Field names with brackets, quotes and spaces, written in another case, or renamed later**: references resolve, the rebuilt text reads back to the same tree, and renaming never breaks or stales a formula. Pinned in Task 1 (`field names with brackets, quotes and spaces survive printing and reading back`) and Task 3 (`names are matched ignoring case and surrounding spaces`, `renaming a field it uses changes the formula text and nothing else`).

---

## File Structure

```
shared/src/types.ts                         + formula field type, tree, settings
shared/src/formula/limits.ts                limits, FormulaError, message text, result names
shared/src/formula/functions.ts             the function list with signatures, descriptions and usage messages
shared/src/formula/parse.ts                 tokenizer and parser: text to Expr, with positions
shared/src/formula/print.ts                 tree to text with the fields' current names
shared/src/formula/check.ts                 field kinds, type checking, stored-tree checks, simple formulas, chains
shared/src/formula/index.ts                 everything above, as @shortline/shared/formula
shared/vitest.config.ts, shared/test/       the language's own tests
server/migrations/004_formula_fields.sql    'formula' field type
server/migrations/005_account_time_zone.sql core.accounts.time_zone
server/migrations/006_formula_functions.sql core.formula_date, core.formula_today
server/src/accounts/timeZone.ts             known time zones; an account's zone
server/src/schema/fieldTypes.ts             + formula, calculated types
server/src/schema/fieldConfig.ts            + formula settings; simple formulas behind lookups and rollups
server/src/schema/load.ts                   + formula text rebuilt on load
server/src/schema/formulaDesign.ts          what a formula change would break across the app
server/src/schema/dependents.ts             + formulas that use a field
server/src/schema/service.ts                add, change, name records by, and delete formula fields
server/src/records/formulaSql.ts            stored tree to SQL that cannot raise
server/src/records/readPlan.ts              formula subqueries, values, sorts, labels, lookups and rollups of formulas
server/src/records/store.ts                 time zone, formula subqueries in every read
server/test/yard.ts, calc.ts, formulaGen.ts test fixtures and the formula generator
web/src/auth/SignUpPage.tsx                 + browser time zone
web/src/tables/FormulaEditor.tsx            formula box, field list, function list, live result or message
web/src/tables/AddFieldDialog.tsx           + Formula; simple formulas in lookup and rollup pickers
web/src/tables/FieldMenu.tsx                + Edit formula; record name and Required rules for formulas
web/src/tables/values.ts                    formulas are calculated; simple values; record name rule
e2e/smoke.spec.ts                           + the three formula examples
```

## Shared Types (after this stage)

```ts
// shared/src/types.ts — Task 1 makes every change here.
export type PlainFieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup' | 'formula';
export type RollupFn = 'count' | 'sum' | 'avg' | 'min' | 'max';
export type FormulaType = 'number' | 'text' | 'date' | 'checkbox';          // checkbox = yes/no
export type FormulaOp = 'or' | 'and' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '&' | '+' | '-' | '*' | '/';
export type FormulaFn = 'if' | 'isblank' | 'round' | 'abs' | 'floor' | 'ceil' | 'min' | 'max' | 'text' | 'upper'
  | 'lower' | 'trim' | 'len' | 'left' | 'right' | 'today' | 'year' | 'month' | 'day' | 'date';
export type FormulaNode =
  | { k: 'num'; v: string }                                   // digits: up to 15 before the point and 6 after, no sign
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'field'; id: string }                                // a field of the formula's own table
  | { k: 'neg'; x: FormulaNode }
  | { k: 'not'; x: FormulaNode }
  | { k: 'op'; op: FormulaOp; a: FormulaNode; b: FormulaNode }
  | { k: 'fn'; fn: FormulaFn; args: FormulaNode[] };
export interface LinkConfig { kind: 'link'; targetTableId: string }
export interface LookupConfig { kind: 'lookup'; linkFieldId: string; targetFieldId: string }
export interface RollupConfig {
  kind: 'rollup'; childTableId: string; linkFieldId: string; fn: RollupFn; targetFieldId: string | null;
}
export interface FormulaConfig {
  kind: 'formula'; ast: FormulaNode; resultType: FormulaType;
  expression: string;   // rebuilt from ast with the fields' current names on every read; never stored
}
export type FieldConfig = LinkConfig | LookupConfig | RollupConfig | FormulaConfig;
// FieldDef, TableDef, LinkValue, CellValue, RecordDto, AppDef, Page<T>, ErrorCode, ApiError and Me are unchanged.
```

`core.fields.config` holds `{ kind: 'formula', ast, resultType }` for a formula field. A formula field's `config` in any API response carries `expression` as well; a formula whose stored settings fail the shape check is returned with `config: null`. Formula values travel like other values: a number, text, `YYYY-MM-DD` text, `true`/`false`, or `null` for blank.

HTTP status per code is unchanged. "Field message" below means `invalid`, message `Some fields need attention`, with the message under `fields[<key>]`. A formula problem is a field message under `expression` whose text is the problem followed by its position, as `formulaErrorText` makes it: `There is no field named "Hrs" (at character 1)`.

---

### Task 1: Formula text: reading it and writing it back

**Files:**
- Create: `shared/src/formula/limits.ts`, `shared/src/formula/functions.ts`, `shared/src/formula/parse.ts`, `shared/src/formula/print.ts`, `shared/src/formula/index.ts`, `shared/vitest.config.ts`
- Modify: `shared/src/types.ts` (Shared Types above), `shared/package.json` (export `./formula`; script `test`; dev dependency `vitest` `^5.1.2`), `shared/tsconfig.json` (`include: ["src", "test"]`), `package.json` (root `test`: `npm test -w shared && npm test -w server && npm test -w web`), `package-lock.json` (by `npm install`, workspace entry only)
- Test: `shared/test/parse.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:

```ts
// limits.ts
export const FORMULA_LIMITS: { maxLength: 1000; maxNesting: 32; maxChain: 8; maxNodes: 1000; maxText: 10000 };
export interface FormulaError { message: string; at: number }        // at: 0-based offset into the text
export function formulaErrorText(e: FormulaError): string;          // `${message} (at character ${at + 1})`
export const FORMULA_RESULT_NAMES: Record<FormulaType, string>;     // number, text, date, 'yes/no'
// functions.ts
export interface FormulaFunction { name: FormulaFn; signature: string; describe: string; usage: string }
export const FORMULA_FUNCTIONS: readonly FormulaFunction[];          // the table below, in its order
export function isFormulaFn(name: string): name is FormulaFn;       // lower-case names only
// parse.ts
export type Expr =
  | { k: 'num'; v: string; at: number }
  | { k: 'str'; v: string; at: number }
  | { k: 'bool'; v: boolean; at: number }
  | { k: 'ref'; name: string; at: number }                          // name trimmed, ]] already turned into ]
  | { k: 'neg'; x: Expr; at: number }
  | { k: 'not'; x: Expr; at: number }
  | { k: 'op'; op: FormulaOp; a: Expr; b: Expr; at: number; opAt: number }   // at = a.at; opAt = the operator
  | { k: 'fn'; fn: FormulaFn; args: Expr[]; at: number };           // at = the function name
export type ParseResult = { ok: true; expr: Expr } | { ok: false; error: FormulaError };
export function parseFormula(text: string): ParseResult;
// print.ts
export function fieldRef(name: string): string;                     // '[' + name with each ] doubled + ']'
export function printFormula(ast: FormulaNode, nameOf: (fieldId: string) => string | null): string;
//   a field nameOf answers null for prints as [deleted field]
// index.ts re-exports all of the above (Task 2 adds check.ts).
```

- The language, as the parser reads it (lowest precedence first; every binary level is left-associative):

```
or      := and ('or' and)*
and     := not ('and' not)*
not     := 'not' not | compare
compare := join (('=' | '!=' | '<' | '<=' | '>' | '>=') join)*
join    := add ('&' add)*
add     := mul (('+' | '-') mul)*
mul     := unary (('*' | '/') unary)*
unary   := '-' unary | primary
primary := number | text | 'true' | 'false' | field | name '(' [or (',' or)*] ')' | '(' or ')'
```

  - Whitespace is space, tab, CR and LF. `true`, `false`, `and`, `or`, `not` and function names are matched ignoring case. A number is `\d+(\.\d+)?`. Text is `"…"` with `""` for a quote; nothing else is an escape. A field is `[…]`; inside it `]]` is a `]`; the name is trimmed.
  - Nesting: each `(`, each function call, each unary `-` and each `not` opens one level while its contents are read; a 33rd open level is refused at the token that opens it (for a function, its name).
- Messages, each with the offset it is reported at:

| Problem | Message | At |
| --- | --- | --- |
| empty or only spaces | `Write a formula` | 0 |
| over 1,000 characters | `Keep the formula under 1,000 characters` | 1000 |
| control character other than tab, CR, LF | `The formula contains a character that can't be used` | the character |
| `'` | `Put text in double quotes, like "this"` | the character |
| any other character that starts no token | `"<c>" can't be used in a formula` | the character |
| text with no closing quote | `Close the text with "` | the opening quote |
| field with no closing `]` | `Close the field name with ]` | the `[` |
| blank field name | `Write a field name between [ and ]` | the `[` |
| more than 15 digits before or 6 after the point | `Numbers in a formula can have up to 15 digits before the point and 6 after` | the number |
| word not followed by `(` that is no keyword | `"<word>" isn't something a formula knows. Put field names in square brackets, like [<word>]` | the word |
| word followed by `(` that is no function | `There is no function named "<word>"` | the word |
| function name not followed by `(` | `Write <fn> with ( ) after it` | the word |
| text ends where a value or `)` is needed | `The formula ends too soon` | `text.length` |
| `(` never closed | `Close the ( with )` | the `(` |
| any other token where it can't go | `"<token as written>" doesn't belong here` | the token |
| 33rd level | `Too many levels inside each other; the most is 32` | the opening token |

- The function list (`FORMULA_FUNCTIONS`), in this order:

| name | signature | describe | usage |
| --- | --- | --- | --- |
| if | `if(condition, then, else)` | Gives the second value when the condition is yes, otherwise the third | `if needs three parts: a condition, then two values` |
| isblank | `isblank(value)` | Yes when the value is blank | `isblank needs one value` |
| round | `round(number, places)` | Rounds to that many decimal places, or to a whole number when places is left out | `round needs a number, and can take the number of decimal places` |
| abs | `abs(number)` | The number without its minus sign | `abs needs one number` |
| floor | `floor(number)` | Rounds down to a whole number | `floor needs one number` |
| ceil | `ceil(number)` | Rounds up to a whole number | `ceil needs one number` |
| min | `min(a, b, …)` | The smallest of the numbers or dates, skipping blanks | `min needs two or more values` |
| max | `max(a, b, …)` | The largest of the numbers or dates, skipping blanks | `max needs two or more values` |
| text | `text(value)` | The value as text: dates as YYYY-MM-DD, yes/no as Yes or No | `text needs one value` |
| upper | `upper(text)` | The text in capital letters | `upper needs one piece of text` |
| lower | `lower(text)` | The text in small letters | `lower needs one piece of text` |
| trim | `trim(text)` | The text without spaces at either end | `trim needs one piece of text` |
| len | `len(text)` | How many characters the text has | `len needs one piece of text` |
| left | `left(text, count)` | The first count characters of the text | `left needs text and a number of characters` |
| right | `right(text, count)` | The last count characters of the text | `right needs text and a number of characters` |
| today | `today()` | Today's date where your business is | `today takes nothing between ( and )` |
| year | `year(date)` | The year of the date | `year needs one date` |
| month | `month(date)` | The month of the date, 1 to 12 | `month needs one date` |
| day | `day(date)` | The day of the month, 1 to 31 | `day needs one date` |
| date | `date(year, month, day)` | The date with that year, month and day, or blank when there is no such date | `date needs three numbers: year, month and day` |

- `printFormula`: single spaces around binary operators; `and`, `or`, `not`, `true`, `false` and function names in lower case; arguments joined by `, `; numbers as stored; text with each `"` doubled; fields through `fieldRef`; unary minus written straight before its operand; brackets only where precedence needs them: an operand of lower precedence than its operator, the right operand of a binary operator at the same level, the operand of `-` when it is a binary operation, and the operand of `not` when it is `and` or `or`. Printing then parsing gives the same tree.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/parse.test.ts
import { expect, test } from 'vitest';
import type { FormulaNode } from '../src/types.js';
import { FORMULA_FUNCTIONS, fieldRef, formulaErrorText, parseFormula, printFormula, type Expr } from '../src/formula/index.js';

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
  if (!r.ok) throw new Error(formulaErrorText(r.error));
  return lisp(r.expr);
}
function problem(text: string): string {
  const r = parseFormula(text);
  if (r.ok) throw new Error(`parsed: ${text}`);
  return formulaErrorText(r.error);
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
  ['Hours * 2', '"Hours" isn\'t something a formula knows. Put field names in square brackets, like [Hours] (at character 1)'],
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
```

`shared/vitest.config.ts` sets `test: { include: ['test/**/*.test.ts'], environment: 'node' }`. Relative imports inside `shared/src/formula/` end in `.js` (the server's `NodeNext` resolution needs it; the web app's Vite and the shared workspace's own `Bundler` resolution accept it).

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm install && npm test -w shared`
Expected: FAIL, cannot find module `../src/formula/index.js`.

- [ ] **Step 3: Write the types, the limits, the function list, the parser and the printer**

- [ ] **Step 4: Run every suite and the type check**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS: the shared tests, and every server and web test unchanged (`formula` is in `FieldType`, but no part of the server accepts it yet).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: formula text: tokenizer, parser, printer and function list"
```

---

### Task 2: Formula rules: types, fields and stored trees

**Files:**
- Create: `shared/src/formula/check.ts`, `shared/test/scope.ts`
- Modify: `shared/src/formula/index.ts` (re-export `check.ts`)
- Test: `shared/test/check.test.ts`

**Interfaces:**
- Consumes: `parseFormula`, `Expr`, `FormulaError`, `formulaErrorText`, `FORMULA_LIMITS`, `FORMULA_FUNCTIONS` (Task 1); `FieldDef`, `TableDef`, `FormulaNode`, `FormulaConfig`, `FormulaType`.
- Produces (all exported from `@shortline/shared/formula`; Tasks 3 to 12 use them):

```ts
export interface FormulaScope {
  fields: readonly FieldDef[];                     // the formula's own table
  tables: ReadonlyMap<string, TableDef>;           // the app's tables by id, for the kinds of lookups and rollups
  selfId: string | null;                           // the formula being changed; null when adding
}
export type FormulaCheck =
  | { ok: true; ast: FormulaNode; resultType: FormulaType }
  | { ok: false; error: FormulaError };
export function checkFormula(text: string, scope: FormulaScope): FormulaCheck;
export type StoredFormula = Omit<FormulaConfig, 'expression'>;
export function readFormulaConfig(raw: unknown): StoredFormula | null;   // shape check; a fresh copy of known keys only
export interface TypedFormula { ast: FormulaNode; type: FormulaType; types: ReadonlyMap<FormulaNode, FormulaType> }
export function typeStoredFormula(ast: FormulaNode, typeOf: (fieldId: string) => FormulaType | 'link' | null): TypedFormula | null;
//   the rules below applied to a stored tree with ids; null for any refusal; `types` gives every node of `ast` its kind
export function fieldFormulaType(field: FieldDef, scope: Pick<FormulaScope, 'fields' | 'tables'>): FormulaType | 'link' | null;
export function formulaRefs(ast: FormulaNode): string[];                // field ids, each once, in order of first use
export function isSimpleFormula(field: FieldDef, fields: readonly FieldDef[]): boolean;
export function formulaChainLength(field: FieldDef, fields: readonly FieldDef[]): number;  // Infinity when it loops back
```

- Field kinds (`fieldFormulaType`): text and choice → `text`; number → `number`; date → `date`; checkbox → `checkbox`; link → `'link'`; formula → its stored `resultType` (null when `readFormulaConfig` refuses it); lookup → the kind of its target field (a plain field by the rule above, or a formula's `resultType`), null when its link or target is missing; rollup → `number` for count, sum and average; for smallest and largest the kind of its target field when that is `number` or `date`; null otherwise.
- Field references: the name is matched against the formula's own table: first a field whose name equals it exactly, then one whose name is equal ignoring case (`toLowerCase`); names are unique ignoring case in a table. Then, in this order: no field, `There is no field named "<name as written>"`; the field is `selfId`, `A formula can't use itself`; a link, `"<name>" links to another table, so a formula can't use it. Add a lookup field and use that`; kind null, `"<name>" can't be used in a formula`; a formula that uses `selfId` directly or through other formulas, `"<name>" uses this formula, so this formula can't use it`; a formula whose chain is already 8, `Too many formulas use each other here; a chain can be at most 8 long`. Each is reported at the reference.
- Kinds (subject is `"<field name>"` for a field reference, as stored, and `This value` / `this value` otherwise; words: `a number`, `text`, `a date`, `yes/no`):
  - `*` and `/`: both numbers → number; else, at the first operand that is not: `<Subject> is <word>, so it can't be multiplied` (or `divided`).
  - `+`: number + number → number; date + number and number + date → date; date + date: `Two dates can't be added. Subtract them to get the days between` at the operator; else at the first operand that is not a number or date: `… so it can't be added`.
  - `-`: number − number → number; date − number → date; date − date → number; number − date: `A date can't be subtracted from a number` at the operator; else `… so it can't be subtracted` at the first operand that is not a number or date.
  - unary `-`: a number, else `… so it can't be made negative` at the operand.
  - `&`: any kinds → text.
  - comparisons: two values of the same kind → yes/no; else `Only values of the same kind can be compared; this compares <word a> with <word b>` at the operator.
  - `and`, `or`, `not`: yes/no operands → yes/no; else `<Subject> is <word>, so it can't be used with <and|or|not>` at the operand.
  - functions: the arity is checked first (if 3; isblank, abs, floor, ceil, text, upper, lower, trim, len, year, month, day 1; round 1 or 2; min and max 2 or more; left, right 2; today 0; date 3), refused with the function's `usage` at its name; then the arguments left to right: `if` needs a yes/no first part (`The first part of if must be a yes/no value, such as a comparison` at it) and two values of one kind (`Both values in if must be the same kind; one is <word> and the other is <word>` at the third part) and gives that kind; `min` and `max` need numbers or dates all of one kind (`<fn> needs numbers or dates, all of one kind` at the first argument that breaks it) and give that kind; every other argument has a fixed kind (round: number, number; abs, floor, ceil: number; upper, lower, trim, len: text; left, right: text, number; year, month, day: date; date: number ×3), refused with `<fn> needs <word>, but <subject> is <word>` at the argument; `isblank` and `text` take any kind. Results: isblank yes/no; round, abs, floor, ceil, len, year, month, day number; text, upper, lower, trim, left, right text; today and date date.
- `checkFormula`: parse (Task 1's errors), resolve references, check kinds; on success the tree uses field ids. `typeStoredFormula` applies the same kind rules to a tree with ids, through `typeOf`, so it accepts exactly the trees `checkFormula` makes.
- `readFormulaConfig(raw)` accepts only an object with `kind: 'formula'`, a `resultType` of the four, and an `ast` whose every node has a known `k` and only valid parts: `num.v` matching `^\d{1,15}(\.\d{1,6})?$`; `str.v` a string of at most 1,000 characters without NUL; `bool.v` a boolean; `field.id` a string of 1 to 64 characters; `op.op` one of the thirteen; `fn.fn` one of the twenty with `args` an array; at most 1,000 nodes in all; at most 32 nested `fn`, `neg` and `not` nodes on any path.
- A formula is simple when every field it uses, directly or through formulas, is a plain field (text, number, date, checkbox, choice); a loop or a field whose settings fail the check makes it not simple. A formula's chain length is 1 when it uses no formula, else 1 more than the longest chain among the formulas it uses.

- [ ] **Step 1: Write the failing tests**

```ts
// shared/test/scope.ts
import type { FieldConfig, FieldDef, FieldType, FormulaNode, FormulaType, TableDef } from '../src/types.js';
import type { FormulaScope } from '../src/formula/index.js';

export const field = (tableId: string, id: string, name: string, type: FieldType, config: FieldConfig | null = null, position = 0): FieldDef =>
  ({ id, tableId, name, type, required: false, position, options: type === 'choice' ? ['Open', 'Done'] : null, config });
export const ref = (id: string): FormulaNode => ({ k: 'field', id });
export const formula = (tableId: string, id: string, name: string, ast: FormulaNode, resultType: FormulaType, expression: string, position: number): FieldDef =>
  field(tableId, id, name, 'formula', { kind: 'formula', ast, resultType, expression }, position);

export const orders: TableDef = { id: 'wo', appId: 'app', name: 'Work Orders', labelFieldId: null, fields: [
  field('wo', 'hours', 'Hours', 'number', null, 0),
  field('wo', 'rate', 'Rate', 'number', null, 1),
  field('wo', 'parts', 'Parts cost', 'number', null, 2),
  field('wo', 'notes', 'Notes', 'text', null, 3),
  field('wo', 'opened', 'Opened', 'date', null, 4),
  field('wo', 'paid', 'Paid', 'checkbox', null, 5),
  field('wo', 'status', 'Status', 'choice', null, 6),
  field('wo', 'machine', 'Equipment', 'link', { kind: 'link', targetTableId: 'eq' }, 7),
  field('wo', 'serial', 'Serial', 'lookup', { kind: 'lookup', linkFieldId: 'machine', targetFieldId: 'sn' }, 8),
  field('wo', 'due', 'Due', 'lookup', { kind: 'lookup', linkFieldId: 'machine', targetFieldId: 'svcdue' }, 9),
  formula('wo', 'total', 'Total', { k: 'op', op: '+', a: { k: 'op', op: '*', a: ref('hours'), b: ref('rate') }, b: ref('parts') },
    'number', '[Hours] * [Rate] + [Parts cost]', 10),
] };
export const equipment: TableDef = { id: 'eq', appId: 'app', name: 'Equipment', labelFieldId: null, fields: [
  field('eq', 'name', 'Name', 'text', null, 0),
  field('eq', 'sn', 'Serial number', 'text', null, 1),
  field('eq', 'last', 'Last service', 'date', null, 2),
  formula('eq', 'svcdue', 'Service due', { k: 'op', op: '+', a: ref('last'), b: { k: 'num', v: '180' } }, 'date', '[Last service] + 180', 3),
  field('eq', 'count', 'Work orders', 'rollup', { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn: 'count', targetFieldId: null }, 4),
  field('eq', 'spent', 'Total spent', 'rollup', { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn: 'sum', targetFieldId: 'total' }, 5),
  field('eq', 'latest', 'Latest', 'rollup', { kind: 'rollup', childTableId: 'wo', linkFieldId: 'machine', fn: 'max', targetFieldId: 'opened' }, 6),
] };
export const tables: ReadonlyMap<string, TableDef> = new Map([[orders.id, orders], [equipment.id, equipment]]);
export const scopeOf = (table: TableDef, selfId: string | null = null): FormulaScope => ({ fields: table.fields, tables, selfId });
export const withFields = (table: TableDef, ...extra: FieldDef[]): TableDef => ({ ...table, fields: [...table.fields, ...extra] });
```

```ts
// shared/test/check.test.ts
import { expect, test } from 'vitest';
import type { FieldDef, FormulaNode, TableDef } from '../src/types.js';
import {
  checkFormula, fieldFormulaType, formulaChainLength, formulaErrorText, formulaRefs, isSimpleFormula, readFormulaConfig,
  typeStoredFormula, type FormulaScope,
} from '../src/formula/index.js';
import { equipment, formula, orders, scopeOf, withFields } from './scope.js';

function ok(text: string, scope: FormulaScope = scopeOf(orders)) {
  const r = checkFormula(text, scope);
  if (!r.ok) throw new Error(`${text}: ${formulaErrorText(r.error)}`);
  return r;
}
function problem(text: string, scope: FormulaScope = scopeOf(orders)): string {
  const r = checkFormula(text, scope);
  if (r.ok) throw new Error(`accepted: ${text}`);
  return formulaErrorText(r.error);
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
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w shared -- check`
Expected: FAIL, `checkFormula` is not exported.

- [ ] **Step 3: Write `check.ts` with the signatures and rules above**

`checkFormula` and `typeStoredFormula` share one set of kind rules; the first reports messages with positions, the second answers null.

- [ ] **Step 4: Run the shared suite and the type checks**

Run: `npm test -w shared && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: formula rules: kinds, fields, stored trees, simple formulas and chains"
```

---

### Task 3: Storing formula fields

**Files:**
- Create: `server/migrations/004_formula_fields.sql`
- Modify: `server/src/schema/fieldTypes.ts`, `server/src/schema/fieldConfig.ts`, `server/src/schema/load.ts`, `server/src/schema/service.ts` (`addField`, `updateField`'s return, `listTables`, the local `isCalculated`), `server/src/records/validate.ts` (the local `isCalculated`), `server/test/migrate.test.ts` (the 002 test inserts `'attachment'` where it inserted `'formula'`), `server/test/link-fields.test.ts` (line 136 uses `type: 'attachment'`; the plain-field settings message below)
- Test: `server/test/formula-fields.test.ts`, `server/test/migrate.test.ts`, `server/test/validate.test.ts`

**Interfaces:**
- Consumes: `checkFormula`, `printFormula`, `readFormulaConfig`, `formulaErrorText` (Tasks 1, 2); `lockTables`, `designTransaction`, `getTables` (stage 2).
- Produces:
  - Migration:

```sql
alter table core.fields drop constraint fields_type_check;
alter table core.fields add constraint fields_type_check
  check (type in ('text','number','date','checkbox','choice','link','lookup','rollup','formula'));
```

  - `fieldTypes.ts`: `FIELD_TYPES` has all nine; `isFieldType` accepts all nine; `isCalculatedType(type: FieldType): boolean` is true for lookup, rollup and formula. `service.ts` and `validate.ts` use it in place of their local `isCalculated`.
  - `load.ts`: `withFormulaText(table: TableDef): TableDef`. Each formula field's `config` becomes `{ ...readFormulaConfig(config), expression: printFormula(ast, <name of that id among this table's fields>) }`, or `null` when `readFormulaConfig` refuses it. `getTable`, `getTables` and `listTables` return tables through it.
  - `addField` with `type: 'formula'` and `config: { expression: string }`: `required: true` is the field message `required`: `A calculated field can't be required`; `tablesToLock` gives `[tableId]`; `checkFieldConfig`, for a formula: `config` not an object or `expression` not a string is the field message `expression`: `Write a formula`; then it loads every table of the app (`select id from core.tables where app_id = $1`, then `getTables`) and runs `checkFormula(expression, { fields: <own table's fields>, tables, selfId: null })`; a problem is the field message `expression`: `formulaErrorText(error)`. The row stores `{ kind: 'formula', ast, resultType }` (no `expression`); no column is added; the returned `FieldDef` carries the rebuilt `expression`.
  - The plain-field settings message becomes `Only link, lookup, rollup and formula fields have settings`.
  - Record writes: any value present for a formula field, `null` included, is `This field is calculated`.
  - Until Task 5, record reads leave formula fields out of `values`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formula-fields.test.ts
import type { FieldDef, FormulaConfig } from '@shortline/shared';
import { addField, getTable, updateField } from '../src/schema/service.js';
import { schemaName, tableName } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { buildShop, type Shop } from './shop.js';

const makeHarness = trackHarnesses();
const formula = (s: Shop, tableId: string, name: string, expression: unknown, extra: object = {}) =>
  addField(s.h.pool, s.ctx, tableId, { name, type: 'formula', config: { expression }, ...extra } as Parameters<typeof addField>[3]);
const refused = (p: Promise<unknown>, key: string, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [key]: message } });
const columnsOf = async (s: Shop, tableId: string) => (await s.h.pool.query(
  'select column_name from information_schema.columns where table_schema = $1 and table_name = $2 order by 1',
  [schemaName(s.ctx.accountId), tableName(tableId)])).rows.map((r) => r.column_name as string);
const configOf = async (s: Shop, tableId: string, id: string) =>
  (await getTable(s.h.pool, tableId))!.fields.find((f: FieldDef) => f.id === id)!.config as FormulaConfig;

test('a formula field stores its tree and result kind, has no column, and reads back its text', async () => {
  const s = await buildShop(makeHarness);
  const before = await columnsOf(s, s.workOrders.id);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[cost]*2');
  expect(f).toMatchObject({ type: 'formula', required: false, options: null });
  expect(f.config).toEqual({ kind: 'formula', resultType: 'number', expression: '[Cost] * 2',
    ast: { k: 'op', op: '*', a: { k: 'field', id: s.f.cost }, b: { k: 'num', v: '2' } } });
  expect(await columnsOf(s, s.workOrders.id)).toEqual(before);
  const stored = (await s.h.pool.query('select config from core.fields where id = $1', [f.id])).rows[0].config;
  expect(stored).toEqual({ kind: 'formula', resultType: 'number', ast: (f.config as FormulaConfig).ast });
  expect(await configOf(s, s.workOrders.id, f.id)).toEqual(f.config);
});

test('problems come back under expression with their position, and nothing is added', async () => {
  const s = await buildShop(makeHarness);
  const wo = s.workOrders.id;
  await refused(formula(s, wo, 'X', '[Hrs] * 2'), 'expression', 'There is no field named "Hrs" (at character 1)');
  await refused(formula(s, wo, 'X', '[Title] * 2'), 'expression', '"Title" is text, so it can\'t be multiplied (at character 1)');
  await refused(formula(s, wo, 'X', '[Equipment] & ""'), 'expression',
    '"Equipment" links to another table, so a formula can\'t use it. Add a lookup field and use that (at character 1)');
  await refused(formula(s, wo, 'X', ''), 'expression', 'Write a formula (at character 1)');
  await refused(formula(s, wo, 'X', 42), 'expression', 'Write a formula');
  await refused(addField(s.h.pool, s.ctx, wo, { name: 'X', type: 'formula' }), 'expression', 'Write a formula');
  await refused(formula(s, wo, 'X', '[Cost]', { required: true }), 'required', "A calculated field can't be required");
  await refused(formula(s, s.equipment.id, 'X', '[Cost] * 2'), 'expression', 'There is no field named "Cost" (at character 1)');
  await refused(addField(s.h.pool, s.ctx, wo, { name: 'N', type: 'text', config: { expression: '1' } }),
    'config', 'Only link, lookup, rollup and formula fields have settings');
  expect((await getTable(s.h.pool, wo))!.fields).toHaveLength(5);
});

test('names are matched ignoring case and surrounding spaces', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Twice', '[ COST ] + [cost]');
  expect((f.config as FormulaConfig).expression).toBe('[Cost] + [Cost]');
});

test('lookups, rollups and other formulas can be used, and the result kind follows them', async () => {
  const s = await buildShop(makeHarness);
  const kind = async (tableId: string, name: string, text: string) => ((await formula(s, tableId, name, text)).config as FormulaConfig).resultType;
  expect(await kind(s.workOrders.id, 'Serial text', 'upper([Serial number])')).toBe('text');
  expect(await kind(s.workOrders.id, 'Due', '[Opened] + 30')).toBe('date');
  expect(await kind(s.workOrders.id, 'Late', '[due] < today()')).toBe('checkbox');
  expect(await kind(s.equipment.id, 'Per order', 'if([Work orders] > 0, [Total cost] / [Work orders], 0)')).toBe('number');
  expect(await kind(s.equipment.id, 'Since', 'today() - [Last opened]')).toBe('number');
});

test('renaming a field it uses changes the formula text and nothing else', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await updateField(s.h.pool, s.ctx, s.f.cost, { name: 'Cost [usd] "net"' });
  const after = await configOf(s, s.workOrders.id, f.id);
  expect(after.expression).toBe('[Cost [usd]] "net"] * 2');
  expect(after.ast).toEqual((f.config as FormulaConfig).ast);
  expect(((await formula(s, s.workOrders.id, 'Again', after.expression)).config as FormulaConfig).ast).toEqual(after.ast);
});

test('a formula is never written', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await s.reload();
  for (const value of [5, null, '5']) {
    await expect(s.store.create(s.ctx, s.workOrders, { [s.f.title]: 'Leak', [f.id]: value }))
      .rejects.toMatchObject({ code: 'invalid', fields: { [f.id]: 'This field is calculated' } });
  }
});

test('damaged formula settings load as no settings instead of failing', async () => {
  const s = await buildShop(makeHarness);
  const f = await formula(s, s.workOrders.id, 'Double cost', '[Cost] * 2');
  await s.h.pool.query(`update core.fields set config = '{"kind":"formula","ast":{"k":"num","v":"1e9"},"resultType":"number"}' where id = $1`, [f.id]);
  expect((await getTable(s.h.pool, s.workOrders.id))!.fields.find((x) => x.id === f.id)!.config).toBeNull();
});
```

```ts
// server/test/migrate.test.ts (added)
test('004 allows formula fields', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const app = (await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: o.cookie }, payload: { name: 'Shop' } })).json();
  const t = (await h.app.inject({ method: 'POST', url: `/api/apps/${app.id}/tables`, headers: { cookie: o.cookie }, payload: { name: 'Parts' } })).json();
  await expect(h.pool.query(
    `insert into core.fields (id, table_id, name, type, position) values (gen_random_uuid(), $1, 'F', 'formula', 0)`, [t.id])).resolves.toBeDefined();
});
```

```ts
// server/test/validate.test.ts (added)
test('a formula is calculated: any value for it is refused', () => {
  const fields = [F('x', 'text'), F('t', 'formula', { config: { kind: 'formula', ast: { k: 'num', v: '1' }, resultType: 'number', expression: '1' } })];
  expect(validateRecordInput(fields, { x: 'a', t: null }, 'create', new Set())).toEqual({ ok: false, fields: { t: 'This field is calculated' } });
  expect(validateRecordInput(fields, { x: 'a' }, 'create', new Set())).toEqual({ ok: true, values: { x: 'a' } });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formula-fields migrate validate`
Expected: FAIL, `type: 'formula'` is refused with `Choose a field type`; the 004 insert fails with `23514`.

- [ ] **Step 3: Write the migration and the changes above**

- [ ] **Step 4: Run the server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, including the two updated stage 2 lines.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: add formula fields, checked on the server and stored as a tree"
```

---

### Task 4: The account's time zone

**Files:**
- Create: `server/migrations/005_account_time_zone.sql`, `server/src/accounts/timeZone.ts`, `web/src/auth/SignUpPage.test.tsx`
- Modify: `server/src/auth/routes.ts` (`signUpBody` gains `timeZone: z.unknown().optional()`), `server/src/auth/service.ts` (`signUp` stores the zone), `web/src/auth/SignUpPage.tsx`
- Test: `server/test/auth.test.ts`, `server/test/migrate.test.ts`, `web/src/auth/SignUpPage.test.tsx`

**Interfaces:**
- Consumes: `Queryable` (stage 2).
- Produces:

```sql
alter table core.accounts add column time_zone text not null default 'UTC';
```

```ts
// server/src/accounts/timeZone.ts
export function knownTimeZone(q: Queryable, raw: unknown): Promise<string>;
//   raw when it is a string of 1 to 64 characters without NUL and `select 1 from pg_timezone_names where name = $1`
//   finds it; 'UTC' for anything else. Sign-up never fails because of the zone.
export function accountTimeZone(q: Queryable, accountId: string): Promise<string>;
//   `select time_zone from core.accounts where id = $1`; 'UTC' when there is no row.
```

  - `signUp(deps, input: { email; password; accountName; timeZone?: unknown })` inserts `core.accounts (id, name, time_zone)` with `await knownTimeZone(client, input.timeZone)`.
  - The sign-up page sends `timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone` with the other fields, and leaves the key out if that throws or gives no string. No screen shows or changes the zone in this stage.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/auth.test.ts (added)
test('sign-up keeps a time zone Postgres knows and stores UTC for anything else', async () => {
  const h = await makeHarness();
  const zoneOf = async (email: string) => (await h.pool.query(
    'select a.time_zone from core.accounts a join core.users u on u.account_id = a.id where u.email = $1', [email])).rows[0].time_zone;
  const cases: [unknown, string][] = [
    ['America/Los_Angeles', 'America/Los_Angeles'], ['Pacific/Kiritimati', 'Pacific/Kiritimati'], ['Mars/Olympus_Mons', 'UTC'],
    ["UTC'; drop table core.accounts; --", 'UTC'], [42, 'UTC'], [undefined, 'UTC'], ['x'.repeat(500), 'UTC'], ['', 'UTC'], ['UTC\u0000', 'UTC'],
  ];
  for (const [i, [timeZone, stored]] of cases.entries()) {
    const email = `tz-${i}@example.com`;
    const res = await h.app.inject({ method: 'POST', url: '/api/auth/signup',
      payload: { email, password: 'correct horse 1', accountName: 'Farm', ...(timeZone === undefined ? {} : { timeZone }) } });
    expect(res.statusCode, String(timeZone)).toBe(201);
    expect(await zoneOf(email)).toBe(stored);
  }
});
```

```ts
// server/test/migrate.test.ts (added)
test('005 gives every account a time zone, UTC unless one is chosen', async () => {
  const h = await makeHarness();
  const col = await h.pool.query(`select is_nullable, column_default from information_schema.columns
    where table_schema = 'core' and table_name = 'accounts' and column_name = 'time_zone'`);
  expect(col.rows).toEqual([{ is_nullable: 'NO', column_default: "'UTC'::text" }]);
});
```

```tsx
// web/src/auth/SignUpPage.test.tsx
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../App';
import { mockApi, renderApp } from '../test-utils';

test('sign-up sends the time zone the browser is in', async () => {
  mockApi({ 'GET /api/me': { status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to continue' } } },
    'POST /api/auth/signup': { status: 201, body: { ok: true } } });
  renderApp(<App />, '/signup');
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Business name'), 'Calaway Farms');
  await user.type(screen.getByLabelText('Email'), 'ben@example.com');
  await user.type(screen.getByLabelText('Password'), 'correct horse 1');
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Check your email');
  const body = JSON.parse(String(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body));
  expect(body).toEqual({ accountName: 'Calaway Farms', email: 'ben@example.com', password: 'correct horse 1',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- auth migrate && npm test -w web -- SignUpPage`
Expected: FAIL, column `time_zone` does not exist; the body has no `timeZone`.

- [ ] **Step 3: Write the migration, `timeZone.ts`, the sign-up change and the page change**

- [ ] **Step 4: Run every suite**

Run: `npm test && npm run typecheck -ws --if-present`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: keep each account's time zone from sign-up"
```

---

### Task 5: Computing formulas when records are read

**Files:**
- Create: `server/migrations/006_formula_functions.sql`, `server/src/records/formulaSql.ts`, `server/test/yard.ts`, `server/test/calc.ts`, `server/test/formulaGen.ts`
- Modify: `server/src/tenant/names.ts` (`formulaAlias`), `server/src/records/readPlan.ts`, `server/src/records/store.ts`
- Test: `server/test/formula-reads.test.ts`, `server/test/formula-safety.test.ts`, `server/test/tenant.test.ts`, `server/test/migrate.test.ts`

**Interfaces:**
- Consumes: `readFormulaConfig`, `typeStoredFormula`, `formulaChainLength`, `fieldFormulaType` (Task 2); formula fields (Task 3); `accountTimeZone` (Task 4); `Params`, `buildReadPlan`, `rowToDto`, `pageAll` (stage 2).
- Produces:

```sql
-- 006_formula_functions.sql
-- date(y, m, d) for formulas: blank for anything that is not a real date in years 1 to 9999. Never raises.
create function core.formula_date(y numeric, m numeric, d numeric) returns date
language plpgsql immutable parallel safe as $$
begin
  if y is null or m is null or d is null or y <> trunc(y) or m <> trunc(m) or d <> trunc(d)
     or y < 1 or y > 9999 or m < 1 or m > 12 or d < 1 or d > 31 then
    return null;
  end if;
  if d > extract(day from make_date(y::int, m::int, 1) + interval '1 month' - interval '1 day') then
    return null;
  end if;
  return make_date(y::int, m::int, d::int);
end $$;
-- today() for formulas: the date in the account's zone; a zone Postgres no longer knows gives UTC instead of failing.
create function core.formula_today(zone text) returns date
language plpgsql stable parallel restricted as $$
begin
  return (now() at time zone zone)::date;
exception when others then
  return (now() at time zone 'UTC')::date;
end $$;
```

```ts
// names.ts
export const formulaAlias: (fieldId: string) => string;            // x_<hex>; throws 'not a uuid' like the others
// formulaSql.ts
export interface FormulaValue { sql: string; type: FormulaType }
export interface FormulaInputs {
  field(fieldId: string): FormulaValue | null;   // a used field's value over the current record; null when unreadable or unusable
  today: string;                                // SQL for today's date (todaySql)
}
export function compileFormula(config: unknown, inputs: FormulaInputs, p: Params): FormulaValue | null;
//   null when readFormulaConfig refuses the settings, typeStoredFormula (with inputs' kinds) refuses the tree,
//   or the kind it gives is not the stored resultType
export function boundNumber(sql: string): string;   // nullif(nullif(least(greatest(round(<sql>, 10), -1e15), 1e15), 1e15), -1e15)
export function formulaText(v: FormulaValue): string;     // the value as text, as & and text() and record names show it
export function formulaOutput(v: FormulaValue): string;   // the value as read and sorted: numbers round(<sql>, 6), text nullif(<sql>, '')
export function todaySql(p: Params, timeZone: string): string;   // (select core.formula_today($n::text))
// readPlan.ts
export interface ReadEnv { timeZone: string }
export interface ReadPlan {
  fields: FieldDef[]; select: string; label: string; sort(fieldId: string): SortKey | null; readAs: ReadonlyMap<string, ReadAs>;
  from: string;                                  // the formula subqueries that follow '<T> as r'; '' when there are none
}
export function buildReadPlan(accountId: string, table: TableDef, decision: Decision, related: Related, p: Params, env: ReadEnv): ReadPlan;
// server/test/yard.ts
export interface Yard {
  h: Harness; ctx: AccessContext; store: RecordStore;
  equipment: TableDef; workOrders: TableDef; loads: TableDef; deliveries: TableDef;     // reloaded by reload() and formula()
  f: { name: string; lastService: string; serviceDue: string; overdue: string; hours: string; rate: string; parts: string;
       machine: string; total: string; date: string; ticket: string; gross: string; tare: string; net: string; loadName: string;
       note: string; load: string };
  reload(): Promise<void>;
  formula(tableId: string, name: string, expression: string): Promise<FieldDef>;   // adds it, then reloads
}
export async function buildYard(make: () => Promise<Harness>, authorize?: Authorize): Promise<Yard>;
//   Equipment: Name (text), Last service (date), Service due = [Last service] + 180, Overdue = [Service due] < today().
//   Work Orders: Hours, Rate, Parts cost (number), Machine (link to Equipment), Total = [Hours] * [Rate] + [Parts cost].
//   Loads: Date (date), Ticket (text), Gross, Tare (number), Net weight = [Gross] - [Tare], Name = text([Date]) & " " & [Ticket].
//   Deliveries: Note (text), Load (link to Loads). Fields are added in the order listed.
export function seedYard(y: Yard): Promise<{ jd: RecordDto; kubota: RecordDto; w1: RecordDto; w2: RecordDto; l1: RecordDto; l2: RecordDto; d1: RecordDto }>;
//   jd 'JD 8245R' last service 2020-01-01; kubota 'Kubota M7' last service 2099-01-01;
//   w1 Hours 2.5, Rate 80, Parts cost 120.75, Machine jd; w2 Hours 1, Rate 80, Parts cost 0, Machine jd;
//   l1 2026-10-01, T-100, Gross 80000, Tare 30000; l2 2026-10-02, T-101, Gross 61000.5, Tare 20000; d1 'First', Load l1.
// server/test/calc.ts
export interface CalcRecord { num?: unknown; other?: unknown; txt?: unknown; day?: unknown; later?: unknown; flag?: unknown; pick?: unknown }
export interface Calc { h: Harness; ctx: AccessContext; store: RecordStore;
  values(expressions: string[], record: CalcRecord): Promise<Record<string, CellValue | 'unreadable'>> }
export async function buildCalc(make: () => Promise<Harness>): Promise<Calc>;
//   values() makes a new table 'Calc <n>' with Num, Other (number), Txt (text), Day, Later (date), Flag (checkbox),
//   Pick (choice A, B); adds each expression as formula 'E<i>' (each must be accepted); creates one record from `record`
//   (keys left out are not sent); returns, keyed by expression, the value `get` reads for each formula, or 'unreadable'.
// server/test/formulaGen.ts — written out in Step 1.
```

- SQL for each construct (`p` is the plan's `Params`; `N(x)` is `boundNumber(x)`; `T(v)` is `formulaText`):
  - number literal: `<digits>::numeric`; text literal: `<p.add(text)>::text`; `true`, `false`.
  - field: `inputs.field(id).sql`.
  - `-x`: `(-(x))`; `not x`: `(not (x))`; `a and b`, `a or b`: `(a and b)` (Postgres's three-valued logic).
  - numbers `a + b`, `a - b`, `a * b`: `N(a op b)`; `a / b`: `N(a / nullif(b, 0))`.
  - date ± number: `(date '0001-01-01' + nullif(nullif(least(greatest((d - date '0001-01-01') ± trunc(n), -1), 3652059), -1), 3652059)::int)`; number + date the same. Date − date: `(a - b)::numeric`.
  - comparisons: `(a op b)`, `!=` written `<>`.
  - `a & b`: `left(coalesce(T(a), '') || coalesce(T(b), ''), 10000)`.
  - `T(v)`: number `trim_scale(round(v, 6))::text`; date `(v)::text`; yes/no `case (v) when true then 'Yes' when false then 'No' end`; text `v`.
  - `if(c, a, b)`: `case when c then a else b end`. `isblank(x)`: text `(coalesce(x, '') = '')`, else `(x is null)`.
  - `round(n)`: `N(round(n))`; `round(n, k)`: `N(round(n, least(greatest(trunc(k), -14), 10)::int))`; `abs(n)`; `floor(n)`, `ceil(n)`: `N(floor(n))`.
  - `min`, `max`: `least(…)`, `greatest(…)`. `text(x)`: `T(x)`. `upper`, `lower`: `left(upper(x), 10000)`; `trim`: `btrim(x)`; `len`: `length(x)::numeric`.
  - `left(t, n)`, `right(t, n)`: `left(t, least(greatest(trunc(n), 0), 10000)::int)`.
  - `today()`: `inputs.today`. `year`, `month`, `day`: `extract(year from x)`. `date(y, m, d)`: `core.formula_date(y, m, d)`.
  - Every input and every subexpression appears exactly once in the SQL it is part of, so the SQL grows in step with the formula.
- Field inputs on the read plan's own table (alias `r`), each only for a field in `plan.fields`: plain fields `r.<col>` (text and choice text); lookups their value subquery without `::text`, of the target field's kind; rollups their aggregate subquery without `::text`, `N(…)` around a number; formulas `"x_<hex>".v` of their `resultType`.
- Formulas in the read plan: each readable formula field, taken in an order where a formula comes after every formula it uses, compiles through `compileFormula` and adds ` cross join lateral (select <sql> as v offset 0) as "x_<hex>"` to `plan.from`. A formula that does not compile, or uses a formula that did not, is not readable (absent from `values`, `plan.sort` answers null). Its select item is `formulaOutput("x_<hex>".v)`, cast `::text` for a date, aliased `"f_<hex>"`; `readAs` is number for a number formula, else as-is; `plan.sort` is `formulaOutput` without `::text`, cast `numeric`, `text`, `date` or `boolean` by kind. `offset 0` stops Postgres folding the subquery back into the formulas that use it.
- Store: `list`, `get` and the write read-back put `plan.from` straight after `<T> as r`. The store reads `accountTimeZone` once per call when the table or a related table has a formula field (else `'UTC'`) and passes it as `env`; `todaySql` binds it once per plan.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formula-reads.test.ts
import { addField } from '../src/schema/service.js';
import { RecordStore } from '../src/records/store.js';
import { columnName, quoteIdent } from '../src/tenant/names.js';
import { buildCalc } from './calc.js';
import { trackHarnesses, type Harness } from './harness.js';
import { byTable, pageAll } from './shop.js';
import { buildYard, seedYard } from './yard.js';

const makeHarness = trackHarnesses();

test('the three examples read their values', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const get = async (t: keyof Pick<typeof y, 'equipment' | 'workOrders' | 'loads'>, id: string) => (await y.store.get(y.ctx, y[t], id)).values;
  expect((await get('workOrders', s.w1.id))[y.f.total]).toBe(320.75);
  expect((await get('workOrders', s.w2.id))[y.f.total]).toBe(80);
  const l1 = await get('loads', s.l1.id);
  expect([l1[y.f.net], l1[y.f.loadName]]).toEqual([50000, '2026-10-01 T-100']);
  expect((await get('loads', s.l2.id))[y.f.net]).toBe(41000.5);
  const jd = await get('equipment', s.jd.id);
  expect([jd[y.f.serviceDue], jd[y.f.overdue]]).toEqual(['2020-06-29', true]);
  const kubota = await get('equipment', s.kubota.id);
  expect([kubota[y.f.serviceDue], kubota[y.f.overdue]]).toEqual(['2099-06-30', false]);
  expect(s.w1.values[y.f.total]).toBe(320.75);                       // the write read-back computes it too
});

test('numbers and dates at the edges give blanks, never errors', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    '[Num] / 0': null, '[Num] / [Other]': null, '999999999999999 * 999999999999999': null, '999999999999999 + 1': null,
    '-999999999999999 - 1': null, '0.000001 / 1000000': 0, '[Num] * 0.000001 * 1000000': 3, '1 / 3': 0.333333,
    'text(1 / 3)': '0.333333', 'text(0.1 + 0.2)': '0.3', '2 / 3 * 3': 2,
    'round(2.5)': 3, 'round(-2.5)': -3, 'round(1.2345, 2)': 1.23, 'round(1234.5, -2)': 1200, 'round(1, 999999999)': 1,
    'round(123, -999999999)': 0,
    'date(2026, 2, 31)': null, 'date(2024, 2, 29)': '2024-02-29', 'date(2026.5, 1, 1)': null, 'date(0, 1, 1)': null,
    'date(10000, 1, 1)': null, 'date(-1, -1, -1)': null,
    '[Day] + 999999999999999': null, 'date(1, 1, 1) - 1': null, 'date(9999, 12, 31) + 1': null,
    'date(9999, 12, 31) - date(1, 1, 1)': 3652058, '[Day] - 1.9': '2026-02-28', '[Day] + 180': '2026-08-28',
    'left("abc", -1)': null, 'right("abc", 99)': 'abc', 'left([Txt], 999999999999999)': 'x'.repeat(10000), 'len([Txt] & [Txt])': 10000,
  };
  expect(await c.values(Object.keys(expected), { num: 3, other: null, day: '2026-03-01', txt: 'x'.repeat(10000) })).toEqual(expected);
});

test('blanks: arithmetic and comparison give blank, & reads blank as empty text, if reads a blank condition as no', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    '[Num] + 1': null, '[Num] > 1': null, '[Txt] & "-" & [Num] & "-" & [Day]': '--', 'if([Num] > 1, "big", "small")': 'small',
    'isblank([Num])': true, 'isblank([Txt])': true, 'isblank("")': true, 'isblank([Flag])': false, 'not ([Num] > 1)': null,
    'min([Num], 4)': 4, 'max([Day], [Later])': '2026-01-02', 'len([Txt])': null, 'upper([Txt])': null,
    '[Flag] & ""': 'No', 'text([Flag])': 'No', '[Pick] = "A"': null, 'isblank([Pick])': true,
    '[Num] > 1 and false': false, '[Num] > 1 or true': true, '[Num] > 1 and true': null,
  };
  expect(await c.values(Object.keys(expected), { num: null, txt: null, day: null, later: '2026-01-02', flag: false, pick: null })).toEqual(expected);
});

test('text: numbers without trailing zeros, dates as YYYY-MM-DD, yes/no as Yes or No, quotes and backslashes as typed', async () => {
  const c = await buildCalc(makeHarness);
  const expected: Record<string, unknown> = {
    '[Num] & ""': '12.5', '[Other] & ""': '12', 'text([Day])': '2026-10-01', '"say ""hi"""': 'say "hi"', '"100% \\ done"': '100% \\ done',
    '[Txt] & "!"': 'a"b%c\\d!', 'upper([Txt])': 'A"B%C\\D', 'trim("  a b  ")': 'a b', 'left([Txt], 2) & right([Txt], 2)': 'a"\\d',
    'year([Day]) * 10000 + month([Day]) * 100 + day([Day])': 20261001, '[Flag] & ""': 'Yes', '[Pick] & [Pick]': 'BB', '""': null,
  };
  expect(await c.values(Object.keys(expected), { num: 12.5, other: 12, day: '2026-10-01', txt: 'a"b%c\\d', flag: true, pick: 'B' })).toEqual(expected);
});

test('sorting by a formula puts blanks last both ways, and paging through ties returns every record once', async () => {
  const y = await buildYard(makeHarness);
  for (let i = 0; i < 30; i++) {
    await y.store.create(y.ctx, y.workOrders, { [y.f.hours]: i % 4 === 3 ? null : i % 3, [y.f.rate]: 10, [y.f.parts]: 0 });
  }
  for (const dir of ['asc', 'desc'] as const) {
    const all = (await y.store.list(y.ctx, y.workOrders, { limit: 200, sort: y.f.total, dir })).items;
    const keys = all.map((r) => r.values[y.f.total] as number | null);
    const filled = keys.filter((k): k is number => k !== null);
    expect(filled).toEqual([...filled].sort((a, b) => (dir === 'asc' ? a - b : b - a)));
    expect(keys.slice(filled.length).every((k) => k === null)).toBe(true);
    const paged = (await pageAll(y.store, y.ctx, y.workOrders, { limit: 4, sort: y.f.total, dir })).flat();
    expect(paged).toEqual(all.map((r) => r.id));
  }
});

test('the record filter applies to records read with formulas', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const store = new RecordStore(y.h.pool, byTable({ [y.workOrders.id]: { recordFilter: { sql: `${quoteIdent(columnName(y.f.hours))} > ?`, params: [2] } } }));
  expect((await store.list(y.ctx, y.workOrders, { sort: y.f.total })).items.map((r) => [r.id, r.values[y.f.total]])).toEqual([[s.w1.id, 320.75]]);
});

const zoneDate = async (h: Harness, zone: string) =>
  (await h.pool.query('select (now() at time zone $1)::date::text as d', [zone])).rows[0].d as string;

test("today() is the date in the account's time zone, and a zone Postgres doesn't know reads as UTC", async () => {
  const y = await buildYard(makeHarness);
  const today = await y.formula(y.equipment.id, 'Today', 'today()');
  const rec = await y.store.create(y.ctx, y.equipment, { [y.f.name]: 'X' });
  const read = async () => (await y.store.get(y.ctx, y.equipment, rec.id)).values[today.id];
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
    await y.h.pool.query('update core.accounts set time_zone = $1 where id = $2', [zone, y.ctx.accountId]);
    const before = await zoneDate(y.h, zone);
    const got = await read();
    expect([before, await zoneDate(y.h, zone)], zone).toContain(got);
  }
  await y.h.pool.query("update core.accounts set time_zone = 'Nope/Zone' where id = $1", [y.ctx.accountId]);
  const before = await zoneDate(y.h, 'UTC');
  expect([before, await zoneDate(y.h, 'UTC')]).toContain(await read());
});

/** 1 + 1 + … with `ops` additions, as a stored tree. */
const chainOf = (ops: number): object => (ops === 0 ? { k: 'num', v: '1' } : { k: 'op', op: '+', a: chainOf(ops - 1), b: { k: 'num', v: '1' } });

test('a damaged stored formula makes only that field unreadable', async () => {
  const y = await buildYard(makeHarness);
  await seedYard(y);
  const late = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const bad: unknown[] = [
    null, 'garbage', { kind: 'formula', ast: { k: 'field', id: 'not-a-field' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'op', op: '+', a: { k: 'field', id: y.f.hours }, b: { k: 'num', v: '1' } }, resultType: 'text' },
    { kind: 'formula', ast: { k: 'num', v: '1; drop table core.accounts' }, resultType: 'number' },
    { kind: 'formula', ast: { k: 'fn', fn: 'pg_sleep', args: [{ k: 'num', v: '10' }] }, resultType: 'number' },
    { kind: 'formula', ast: chainOf(600), resultType: 'number' },
    { kind: 'formula', ast: { k: 'field', id: y.f.total }, resultType: 'number' },                   // uses itself
    { kind: 'formula', ast: { k: 'field', id: y.f.machine }, resultType: 'number' },                  // a link
  ];
  for (const config of bad) {
    await y.h.pool.query('update core.fields set config = $2::jsonb where id = $1', [y.f.total, JSON.stringify(config)]);
    await y.reload();
    const items = (await y.store.list(y.ctx, y.workOrders, { sort: y.f.hours })).items;
    expect(items.map((r) => r.values[y.f.hours]), JSON.stringify(config)).toEqual([1, 2.5]);
    expect(Object.keys(items[0]!.values)).not.toContain(y.f.total);
    expect(Object.keys(items[0]!.values)).not.toContain(late.id);
    await expect(y.store.list(y.ctx, y.workOrders, { sort: y.f.total })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  }
});

test('a formula added to a table that has records has values for them at once', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const hours = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Days', type: 'formula', config: { expression: '[Hours] / 8' } });
  await y.reload();
  expect((await y.store.get(y.ctx, y.workOrders, s.w2.id)).values[hours.id]).toBe(0.125);
});
```

```ts
// server/test/formulaGen.ts
import type { FieldDef, FormulaType, Me, RecordDto, TableDef } from '@shortline/shared';
import { fieldFormulaType, formulaChainLength, isSimpleFormula } from '@shortline/shared/formula';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, getTable } from '../src/schema/service.js';
import type { Harness } from './harness.js';

/** A small seeded random source, so a failing run can be repeated from its seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GenField { name: string; type: FormulaType }
export const TYPES: readonly FormulaType[] = ['number', 'text', 'date', 'checkbox'];
const LITERALS: Record<FormulaType, readonly string[]> = {
  number: ['0', '1', '0.5', '3', '180', '0.000001', '999999999999999.999999'],
  text: ['""', '"a"', '" "', '"say ""hi"""', '"100%"', '"back\\slash"', '"_%"'],
  date: ['today()', 'date(2026, 2, 31)', 'date(1, 1, 1)', 'date(9999, 12, 31)', 'date(2024, 2, 29)'],
  checkbox: ['true', 'false'],
};
const ref = (name: string) => `[${name.replaceAll(']', ']]')}]`;

/** A formula of the given kind, at most `depth` levels deep, drawing on every operator and function and on the fields given. */
export function genFormula(type: FormulaType, depth: number, pick: () => number, fields: readonly GenField[]): string {
  const one = <T>(xs: readonly T[]): T => xs[Math.floor(pick() * xs.length)]!;
  const g = (t: FormulaType) => genFormula(t, depth - 1, pick, fields);
  const own = fields.filter((f) => f.type === type);
  if (depth <= 0 || pick() < 0.25) return own.length > 0 && pick() < 0.6 ? ref(one(own).name) : one(LITERALS[type]);
  const forms: Record<FormulaType, (() => string)[]> = {
    number: [
      () => `(${g('number')} ${one(['+', '-', '*', '/'])} ${g('number')})`,
      () => `(-${g('number')})`,
      () => `(${g('date')} - ${g('date')})`,
      () => `round(${g('number')}, ${g('number')})`,
      () => `round(${g('number')})`,
      () => `${one(['abs', 'floor', 'ceil'])}(${g('number')})`,
      () => `${one(['min', 'max'])}(${g('number')}, ${g('number')}, ${g('number')})`,
      () => `len(${g('text')})`,
      () => `${one(['year', 'month', 'day'])}(${g('date')})`,
      () => `if(${g('checkbox')}, ${g('number')}, ${g('number')})`,
    ],
    text: [
      () => `(${g(one(TYPES))} & ${g(one(TYPES))})`,
      () => `text(${g(one(TYPES))})`,
      () => `${one(['upper', 'lower', 'trim'])}(${g('text')})`,
      () => `${one(['left', 'right'])}(${g('text')}, ${g('number')})`,
      () => `if(${g('checkbox')}, ${g('text')}, ${g('text')})`,
    ],
    date: [
      () => `(${g('date')} ${one(['+', '-'])} ${g('number')})`,
      () => `(${g('number')} + ${g('date')})`,
      () => `date(${g('number')}, ${g('number')}, ${g('number')})`,
      () => `${one(['min', 'max'])}(${g('date')}, ${g('date')})`,
      () => 'today()',
      () => `if(${g('checkbox')}, ${g('date')}, ${g('date')})`,
    ],
    checkbox: [
      () => { const t = one(TYPES); return `(${g(t)} ${one(['=', '!=', '<', '<=', '>', '>='])} ${g(t)})`; },
      () => `(${g('checkbox')} ${one(['and', 'or'])} ${g('checkbox')})`,
      () => `(not ${g('checkbox')})`,
      () => `isblank(${g(one(TYPES))})`,
      () => `if(${g('checkbox')}, ${g('checkbox')}, ${g('checkbox')})`,
    ],
  };
  return one(forms[type])();
}

/** A formula of the given kind that fits in 1,000 characters. */
export function genFitting(type: FormulaType, pick: () => number, fields: readonly GenField[]): string {
  let text = genFormula(type, 4, pick, fields);
  while (text.length > 1000) text = genFormula(type, 3, pick, fields);
  return text;
}

/** The fields a new formula may use: not links, and formulas only while their chain is under 8; simpleOnly keeps plain fields and simple formulas. */
export function usable(table: TableDef, all: ReadonlyMap<string, TableDef>, opts: { simpleOnly?: boolean } = {}): GenField[] {
  const out: GenField[] = [];
  for (const f of table.fields) {
    const type = fieldFormulaType(f, { fields: table.fields, tables: all });
    if (type === null || type === 'link') continue;
    if (f.type === 'formula' && formulaChainLength(f, table.fields) >= 8) continue;
    if (opts.simpleOnly && !(f.type === 'formula' ? isSimpleFormula(f, table.fields) : ['text', 'number', 'date', 'checkbox', 'choice'].includes(f.type))) continue;
    out.push({ name: f.name, type });
  }
  return out;
}

export const NUMS = [null, '0', '-0.000001', '0.000001', '1', '-1', '999999999999999.999999', '-999999999999999.999999', '123456.5'];
export const TEXTS = [null, '   ', 'a"b', '100%', 'back\\slash', '_%\\', 'x'.repeat(10000), 'Ünïcödé ✓', 'line\nbreak', "it's"];
export const DATES = [null, '0001-01-01', '9999-12-31', '2024-02-29', '2026-12-31', '1970-01-01'];
export const PICKS = [null, 'A', 'B'];

export interface Mixed {
  h: Harness; ctx: AccessContext; store: RecordStore;
  parent: TableDef; child: TableDef;       // as built; tables() gives them reloaded
  linkId: string;                          // Child.Parent
  tables(): Promise<{ parent: TableDef; child: TableDef; all: ReadonlyMap<string, TableDef> }>;
}

/**
 * Parent: Num, Num2 (number), Txt (text), Day (date), Flag (checkbox), Pick (choice A, B), then rollups over Child through
 * Parent: Kids (count), Kid sum (sum Num), Kid avg (average Num), Kid max day (largest Day), Kid min num (smallest Num).
 * Child: Num (number), Txt (text), Day (date), Flag (checkbox), Pick (choice A, B), Parent (link to Parent), then lookups
 * through Parent: P num, P txt, P day, P flag.
 * Twelve parents, parent i: Num NUMS[i % 9], Num2 NUMS[(5i + 3) % 9], Txt TEXTS[i % 10], Day DATES[i % 6], Flag i even,
 * Pick PICKS[i % 3]. Twenty-four children, child i: Num NUMS[(i + 4) % 9], Txt TEXTS[(i + 3) % 10], Day DATES[(i + 2) % 6],
 * Flag i % 3 = 0, Pick PICKS[(i + 1) % 3], Parent: none when i % 7 = 0, else parent i % 12.
 */
export async function buildMixed(make: () => Promise<Harness>): Promise<Mixed> {
  // Signs up through the harness, makes app 'Mixed' over HTTP, resolves its context as buildShop does, then builds
  // the two tables and their records exactly as described above through createTable, addField and RecordStore.create.
}
```

Write `buildMixed`'s body as its comment says, following `buildShop` in `server/test/shop.ts`.

```ts
// server/test/formula-safety.test.ts
import type { FieldDef, FormulaConfig, FormulaType, TableDef } from '@shortline/shared';
import { addField } from '../src/schema/service.js';
import { buildMixed, genFitting, rng, TYPES, usable, type Mixed } from './formulaGen.js';
import { trackHarnesses } from './harness.js';
import { pageAll } from './shop.js';

const makeHarness = trackHarnesses();
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function fits(type: FormulaType, v: unknown): boolean {
  if (v === null) return true;
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e15;   // 999999999999999.999999 reads as 1e15 in JSON
  if (type === 'checkbox') return typeof v === 'boolean';
  if (type === 'date') return typeof v === 'string' && DATE.test(v);
  return typeof v === 'string' && v.length <= 10000;
}

/** Reads the table every way the record store can, each of which must succeed, and checks each field is there with a value of its kind. */
async function readEveryWay(m: Mixed, table: TableDef, fields: FieldDef[]): Promise<void> {
  const all = (await m.store.list(m.ctx, table, { limit: 200 })).items;
  for (const r of all) {
    for (const f of fields) {
      const config = f.config as FormulaConfig | null;
      expect(Object.keys(r.values), `${f.name}: ${config?.expression}`).toContain(f.id);
      if (f.type === 'formula') expect(fits(config!.resultType, r.values[f.id]), `${f.name}: ${config!.expression}`).toBe(true);
    }
    await m.store.get(m.ctx, table, r.id);
  }
  for (const [i, f] of fields.entries()) {
    const page = await m.store.list(m.ctx, table, { limit: 200, sort: f.id, dir: i % 2 ? 'desc' : 'asc' });
    expect(page.items).toHaveLength(all.length);
  }
  for (const f of fields.slice(0, 3)) {
    const ids = (await pageAll(m.store, m.ctx, table, { limit: 5, sort: f.id })).flat();
    expect(ids).toHaveLength(all.length);
    expect(new Set(ids).size).toBe(all.length);
  }
  await m.store.list(m.ctx, table, { search: 'a' });
}

async function addFormula(m: Mixed, tableId: string, name: string, expression: string): Promise<FieldDef> {
  try {
    return await addField(m.h.pool, m.ctx, tableId, { name, type: 'formula', config: { expression } });
  } catch (err) {
    throw new Error(`${expression}: ${JSON.stringify((err as { fields?: unknown }).fields ?? String(err))}`);
  }
}

test('listing a table never fails, whatever the formulas and the stored values', async () => {
  const m = await buildMixed(makeHarness);
  for (let round = 1; round <= 3; round++) {
    const pick = rng(round);
    for (const which of ['parent', 'child'] as const) {
      const added: FieldDef[] = [];
      for (let i = 0; i < 40; i++) {
        const { all, [which]: table } = await m.tables();
        const type = TYPES[i % 4]!;
        const f = await addFormula(m, table.id, `R${round} ${type} ${i}`, genFitting(type, pick, usable(table, all)));
        expect((f.config as FormulaConfig).resultType).toBe(type);
        added.push(f);
      }
      const { [which]: table } = await m.tables();
      await readEveryWay(m, table, table.fields.filter((f) => added.some((a) => a.id === f.id)));
    }
  }
}, 300_000);

const EXTREMES = [
  `${'1+'.repeat(499)}1`,
  `${'1*'.repeat(499)}1`,
  Array(166).fill('[Txt]').join('&'),
  `${'-'.repeat(31)}(${'1+'.repeat(480)}1)`,
  `${'abs('.repeat(32)}[Num]${')'.repeat(32)}`,
  `${'not '.repeat(31)}[Flag]`,
  '999999999999999.999999 * 999999999999999.999999 * 999999999999999.999999',
  '[Num] / ([Num] - [Num])',
  'date([Num], [Num], [Num])',
  'date(year([Day]) + 999999999999999, 1, 1)',
  '[Day] + [Num] * 999999999999999',
  '[Day] - date(1, 1, 1) + [Num]',
  'left([Txt], [Num]) & right([Txt], -[Num])',
  'round([Num], [Num] * 999999999999999)',
  'today() + 999999999999999',
  'min([Day], today(), date(1, 1, 1))',
  'text([Kid sum] * [Kid sum] * [Kid sum])',
  '[Kid avg] / [Kids]',
  'if(isblank([Pick]), [Kid max day], today())',
  `upper(${Array(100).fill('[Txt]').join(' & ')})`,
];

test('formulas at the limits of size and depth read without failing', async () => {
  const m = await buildMixed(makeHarness);
  for (const [i, text] of EXTREMES.entries()) {
    expect(text.length).toBeLessThanOrEqual(1000);
    await addFormula(m, m.parent.id, `X${i}`, text);
  }
  // A chain of 8 formulas, each multiplying the one before by itself as often as 1,000 characters allow.
  await addFormula(m, m.parent.id, 'C1', Array(166).fill('[Num]').join('*'));
  for (let i = 2; i <= 8; i++) await addFormula(m, m.parent.id, `C${i}`, Array(199).fill(`[C${i - 1}]`).join('*'));
  const { parent } = await m.tables();
  await readEveryWay(m, parent, parent.fields.filter((f) => f.type === 'formula'));
}, 120_000);
```

```ts
// server/test/tenant.test.ts (added)
test('formula subquery aliases come from the field id', () => {
  expect(formulaAlias(id)).toBe('x_0b9d2c3e4f5a4b6c8d7e9f0a1b2c3d4e');
  expect(() => formulaAlias('x"; drop')).toThrow('not a uuid');
});
```

```ts
// server/test/migrate.test.ts (added)
test('006 adds date and today functions that never raise', async () => {
  const h = await makeHarness();
  const { rows } = await h.pool.query(`select core.formula_date(2026, 2, 31)::text as a, core.formula_date(2024, 2, 29)::text as b,
    core.formula_date(1e300, 1, 1)::text as c, core.formula_today('Nope/Zone') = (now() at time zone 'UTC')::date as d`);
  expect(rows).toEqual([{ a: null, b: '2024-02-29', c: null, d: true }]);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formula-reads formula-safety tenant migrate`
Expected: FAIL, formula values are missing from `values`; `formulaAlias` is not exported; `core.formula_date` does not exist.

- [ ] **Step 3: Write the migration, `formulaAlias`, `formulaSql.ts`, the read plan and store changes, and the fixtures**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, including every stage 2 read test unchanged.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: compute formula values at read time, safely, in each record's own subquery"
```

---

### Task 6: Formulas as record names and as lookup and rollup fields

**Files:**
- Modify: `server/src/schema/service.ts` (`changeTable`), `server/src/schema/fieldConfig.ts` (lookup and rollup targets), `server/test/label-field.test.ts` (`FIELD_MESSAGE` becomes the new text below)
- Test: `server/test/formula-uses.test.ts`

**Interfaces:**
- Consumes: `isSimpleFormula`, `readFormulaConfig` (Task 2); `buildYard`, `seedYard` (Task 5).
- Produces (signatures unchanged; these rules replace stage 2's "plain field only"):
  - `setLabelField` / `updateTable`: the field must be a plain field or a simple formula of this table. A link, lookup or rollup, or any id that is not a field of this table: field message `labelFieldId`: `Choose a field of this table that is not a link, lookup or rollup`. A formula that is not simple: `labelFieldId`: `This formula uses a lookup or rollup, so it can't name records`. `changeTable` reads the table's fields with `getTable` on its client after locking the table row, then locks the field row as before.
  - Lookup `targetFieldId`: a plain field or a simple formula of the link's target table; a formula that is not simple: `targetFieldId`: `This formula uses a lookup or rollup, so it can't be used here`; anything else keeps `Choose a field in the linked table`.
  - Rollup `targetFieldId`: for sum and average a number field or a simple formula whose `resultType` is number; for smallest and largest also a date field or a simple date formula. A formula that is not simple: `This formula uses a lookup or rollup, so it can't be used here`, checked before its kind; otherwise the stage 2 messages (`Choose a number field`, `Choose a number or date field`).

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formula-uses.test.ts
import type { FormulaConfig } from '@shortline/shared';
import { addField, setLabelField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildYard } from './yard.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, key: string, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { [key]: message } });

test('a simple formula can name records; one that uses a lookup cannot, nor can a link', async () => {
  const y = await buildYard(makeHarness);
  expect((await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName)).labelFieldId).toBe(y.f.loadName);
  const machineName = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  const job = await y.formula(y.workOrders.id, 'Job', '[Machine name] & " " & [Hours]');
  await refused(setLabelField(y.h.pool, y.ctx, y.workOrders.id, job.id), 'labelFieldId', "This formula uses a lookup or rollup, so it can't name records");
  for (const id of [y.f.machine, machineName.id]) {
    await refused(setLabelField(y.h.pool, y.ctx, y.workOrders.id, id), 'labelFieldId', 'Choose a field of this table that is not a link, lookup or rollup');
  }
  expect((await setLabelField(y.h.pool, y.ctx, y.workOrders.id, y.f.total)).labelFieldId).toBe(y.f.total);
});

test('lookups and rollups can use simple formulas of the right kind', async () => {
  const y = await buildYard(makeHarness);
  const look = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  expect(look.config).toEqual({ kind: 'lookup', linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue });
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine overdue', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: y.f.overdue } });
  const rollup = (name: string, fn: string, targetFieldId: string) => addField(y.h.pool, y.ctx, y.equipment.id, { name, type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn, targetFieldId } });
  expect((await rollup('Total spent', 'sum', y.f.total)).config).toMatchObject({ fn: 'sum', targetFieldId: y.f.total });
  expect((await rollup('Largest job', 'max', y.f.total)).config).toMatchObject({ fn: 'max', targetFieldId: y.f.total });
  const days = await y.formula(y.workOrders.id, 'Done by', 'today() + [Hours]');
  expect((days.config as FormulaConfig).resultType).toBe('date');
  expect((await rollup('Last done by', 'max', days.id)).config).toMatchObject({ fn: 'max' });
  const label = await y.formula(y.workOrders.id, 'Hours text', '[Hours] & " h"');
  await refused(rollup('Text sum', 'sum', label.id), 'targetFieldId', 'Choose a number field');
  await refused(rollup('Text max', 'max', label.id), 'targetFieldId', 'Choose a number or date field');
  await refused(rollup('Date sum', 'avg', days.id), 'targetFieldId', 'Choose a number field');
});

test('a formula that uses a lookup or rollup cannot be shown or totalled elsewhere', async () => {
  const y = await buildYard(makeHarness);
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Jobs', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'count', targetFieldId: null } });
  const busy = await y.formula(y.equipment.id, 'Busy', '[Jobs] > 3');
  await refused(addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine busy', type: 'lookup',
    config: { linkFieldId: y.f.machine, targetFieldId: busy.id } }), 'targetFieldId', "This formula uses a lookup or rollup, so it can't be used here");
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  const size = await y.formula(y.workOrders.id, 'Name length', 'len([Machine name])');
  await refused(addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Longest', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'max', targetFieldId: size.id } }),
    'targetFieldId', "This formula uses a lookup or rollup, so it can't be used here");
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formula-uses label-field`
Expected: FAIL, a formula record name is refused with the stage 2 message.

- [ ] **Step 3: Change `changeTable` and the lookup and rollup checks**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS. (Reading a lookup or rollup of a formula, or a formula record name, still leaves it out until Task 7.)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: simple formulas can name records and feed lookups and rollups"
```

---

### Task 7: Reading formulas through access, record names, lookups and rollups

**Files:**
- Modify: `server/src/records/readPlan.ts` (`labelField`, labels, lookups and rollups of formulas)
- Test: `server/test/formula-access.test.ts`, `server/test/formula-safety.test.ts`

**Interfaces:**
- Consumes: `compileFormula`, `formulaOutput`, `formulaText`, `boundNumber`, `ReadPlan.from` (Task 5); `isSimpleFormula` (Task 2); `buildYard`, `seedYard`, `buildMixed`, `genFitting`, `usable`, `rng`, `TYPES` (Task 5); `byTable`, `hide`, `pageAll` (stage 2).
- Produces (rules; signatures unchanged):
  - `labelField(table)`: the chosen field while it is a plain field or a simple formula of the table; otherwise the first plain field by position.
  - Label of a formula record name: `coalesce(nullif(btrim(<formulaText of its value>), ''), 'Record ' || <alias>.id::text)`; `Record <id>` when the formula does not compile for this reader (a field it uses is hidden in the decision that applies, or its settings fail the check). Search and the link-label sort match and sort this text.
  - Any table read under another alias (a link target `t`, a rollup child `c`) gets the same formula subqueries over that alias, built from that table's own decision and only for the formulas needed: a link label subquery is `(select <label over t> from <T target> as t <subqueries over t> where t.id = r.<col><F(td)>)`.
  - A lookup of a simple formula is readable when its link is readable, its target table is viewable and the formula compiles under the target's decision; its value is `(select formulaOutput(<value over t>) from <T target> as t <subqueries over t> where t.id = r.<link col><F(td)>)` (`::text` for a date in the select list); its kind is the formula's.
  - A rollup over a simple formula is readable when the child table is viewable, its link is readable and the formula compiles under the child's decision; its aggregate runs over `formulaOutput(<value over c>)` in `(select <agg> from <T child> as c <subqueries over c> where c.<link col> = r.id<F(cd)>)`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formula-access.test.ts
import { RecordStore } from '../src/records/store.js';
import { addField, setLabelField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { trackHarnesses } from './harness.js';
import { byTable, hide, pageAll } from './shop.js';
import { buildYard, seedYard, type Yard } from './yard.js';

const makeHarness = trackHarnesses();
const named = async (y: Yard) => { await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName); await y.reload(); };

test('a formula record name names records, link labels, search and the link sort', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  await named(y);
  const d2 = await y.store.create(y.ctx, y.deliveries, { [y.f.note]: 'Second', [y.f.load]: s.l2.id });
  expect((await y.store.get(y.ctx, y.loads, s.l1.id)).label).toBe('2026-10-01 T-100');
  expect((await y.store.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load]).toEqual({ id: s.l1.id, label: '2026-10-01 T-100' });
  expect((await y.store.list(y.ctx, y.loads, { search: 'T-101' })).items.map((r) => r.id)).toEqual([s.l2.id]);
  expect((await y.store.list(y.ctx, y.loads, { search: '2026-10-01 t' })).items.map((r) => r.id)).toEqual([s.l1.id]);
  expect((await y.store.list(y.ctx, y.deliveries, { sort: y.f.load, dir: 'desc' })).items.map((r) => r.id)).toEqual([d2.id, s.d1.id]);
});

test('lookups of a formula and rollups over one read their values', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const due = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  const late = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine overdue', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.overdue } });
  const spent = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await y.reload();
  const w1 = (await y.store.get(y.ctx, y.workOrders, s.w1.id)).values;
  expect([w1[due.id], w1[late.id]]).toEqual(['2020-06-29', true]);
  const machines = (await y.store.list(y.ctx, y.equipment, { sort: spent.id, dir: 'desc' })).items;
  expect(machines.map((r) => [r.id, r.values[spent.id]])).toEqual([[s.jd.id, 400.75], [s.kubota.id, 0]]);
});

test('a reader who may not see a field a formula uses does not get the formula, its sort, or a record name built from it', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const twice = await y.formula(y.workOrders.id, 'Twice', '[Total] * 2');
  const due = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  const spent = await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await named(y);
  const as = (rules: Parameters<typeof byTable>[0]) => new RecordStore(y.h.pool, byTable(rules));

  // Directly and through another formula.
  const noRate = as({ [y.workOrders.id]: hide([y.f.rate]) });
  const wo = await noRate.get(y.ctx, y.workOrders, s.w1.id);
  expect(Object.keys(wo.values)).not.toContain(y.f.total);
  expect(Object.keys(wo.values)).not.toContain(twice.id);
  expect(wo.values[y.f.hours]).toBe(2.5);
  for (const sort of [y.f.total, twice.id]) {
    await expect(noRate.list(y.ctx, y.workOrders, { sort })).rejects.toMatchObject({ code: 'invalid', message: "Can't sort by that field" });
  }
  // Through a rollup of the formula, and a lookup of a formula whose input is hidden.
  expect(Object.keys((await noRate.get(y.ctx, y.equipment, s.jd.id)).values)).not.toContain(spent.id);
  const noLast = as({ [y.equipment.id]: hide([y.f.lastService]) });
  expect(Object.keys((await noLast.get(y.ctx, y.workOrders, s.w1.id)).values)).not.toContain(due.id);
  expect(Object.keys((await noLast.get(y.ctx, y.equipment, s.jd.id)).values)).not.toContain(y.f.overdue);

  // Through the record name, here and in links from another table, and in search.
  const noTicket = as({ [y.loads.id]: hide([y.f.ticket]) });
  expect((await noTicket.get(y.ctx, y.loads, s.l1.id)).label).toBe(`Record ${s.l1.id}`);
  expect((await noTicket.get(y.ctx, y.deliveries, s.d1.id)).values[y.f.load]).toEqual({ id: s.l1.id, label: `Record ${s.l1.id}` });
  expect((await noTicket.list(y.ctx, y.loads, { search: 'T-100' })).items).toHaveLength(0);
});

test('a formula record name over 3,000 records: search finds one, and paging by it returns each once', async () => {
  const y = await buildYard(makeHarness);
  await named(y);
  await y.h.pool.query(
    `insert into ${qualified(y.ctx.accountId, y.loads.id)} (created_by, updated_by, ${quoteIdent(columnName(y.f.date))}, ${quoteIdent(columnName(y.f.ticket))})
     select $1, $1, date '2026-01-01' + (g % 365), 'T-' || g from generate_series(1, 3000) g`, [y.ctx.userId]);
  expect((await y.store.list(y.ctx, y.loads, { search: 'T-2999' })).items.map((r) => r.label)).toEqual(['2026-03-21 T-2999']);
  const ids = (await pageAll(y.store, y.ctx, y.loads, { limit: 200, sort: y.f.loadName })).flat();
  expect(ids).toHaveLength(3000);
  expect(new Set(ids).size).toBe(3000);
}, 60_000);
```

```ts
// server/test/formula-safety.test.ts (added)
import { setLabelField } from '../src/schema/service.js';

test('lookups, rollups and record names built on generated formulas never make a read fail', async () => {
  const m = await buildMixed(makeHarness);
  const pick = rng(7);
  const simple = async (which: 'parent' | 'child', n: number): Promise<FieldDef[]> => {
    const out: FieldDef[] = [];
    for (let i = 0; i < n; i++) {
      const { all, [which]: table } = await m.tables();
      out.push(await addFormula(m, table.id, `S ${which} ${i}`, genFitting(TYPES[i % 4]!, pick, usable(table, all, { simpleOnly: true }))));
    }
    return out;
  };
  const onParent = await simple('parent', 16);
  const onChild = await simple('child', 16);
  for (const f of onParent) {
    await addField(m.h.pool, m.ctx, m.child.id, { name: `L ${f.name}`, type: 'lookup', config: { linkFieldId: m.linkId, targetFieldId: f.id } });
  }
  for (const f of onChild) {
    const kind = (f.config as FormulaConfig).resultType;
    const fns = kind === 'number' ? ['sum', 'avg', 'min', 'max'] : kind === 'date' ? ['min', 'max'] : [];
    for (const fn of fns) {
      await addField(m.h.pool, m.ctx, m.parent.id, { name: `${fn} ${f.name}`, type: 'rollup',
        config: { childTableId: m.child.id, linkFieldId: m.linkId, fn, targetFieldId: f.id } });
    }
  }
  const firstText = (fs: FieldDef[]) => fs.find((f) => (f.config as FormulaConfig).resultType === 'text')!.id;
  await setLabelField(m.h.pool, m.ctx, m.parent.id, firstText(onParent));
  await setLabelField(m.h.pool, m.ctx, m.child.id, firstText(onChild));
  const { parent, child } = await m.tables();
  await readEveryWay(m, child, child.fields.filter((f) => f.type === 'lookup' || f.type === 'formula' || f.id === m.linkId));
  await readEveryWay(m, parent, parent.fields.filter((f) => f.type === 'rollup' || f.type === 'formula'));
}, 300_000);
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formula-access formula-safety`
Expected: FAIL, the Loads label is the date alone; the lookup of Service due is missing from `values`.

- [ ] **Step 3: Extend `labelField`, labels, lookups and rollups to formulas**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: formula record names, lookups and rollups of formulas, under each table's access"
```

---

### Task 8: Deleting what formulas use

**Files:**
- Modify: `server/src/schema/dependents.ts` (`dependentsOfField`)
- Test: `server/test/formula-guards.test.ts`

**Interfaces:**
- Consumes: `dependentsOfField`, `dependentsOfTable`, `deleteField`, `deleteTable` (stage 2); `buildYard`, `seedYard` (Task 5).
- Produces: `dependentsOfField(q, fieldId)` also lists formula fields whose stored tree uses the field: `f.type = 'formula' and jsonb_path_exists(f.config -> 'ast', 'lax $.** ? (@.k == "field" && @.id == $id)', jsonb_build_object('id', $1::uuid::text), true)`, in the same order and form (`<Table name>.<Field name>`). `deleteField` and `deleteTable` are unchanged: deleting a field a formula uses is refused with stage 2's `Other fields depend on this field: …`; deleting a formula that names records clears the choice (the existing `on delete set null`); deleting a table removes its own formulas with it; deleting a table whose formula another table looks up or rolls up is refused by `dependentsOfTable` as before.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formula-guards.test.ts
import { addField, deleteField, deleteTable, getTable, setLabelField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildYard, seedYard } from './yard.js';

const makeHarness = trackHarnesses();
const refused = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ code: 'conflict', message });

test('a field a formula uses cannot be deleted; only direct users are named', async () => {
  const y = await buildYard(makeHarness);
  await refused(deleteField(y.h.pool, y.ctx, y.f.hours), 'Other fields depend on this field: Work Orders.Total');
  await refused(deleteField(y.h.pool, y.ctx, y.f.lastService), 'Other fields depend on this field: Equipment.Service due');
  await refused(deleteField(y.h.pool, y.ctx, y.f.serviceDue), 'Other fields depend on this field: Equipment.Overdue');
  expect((await getTable(y.h.pool, y.workOrders.id))!.fields.map((f) => f.name)).toContain('Hours');
});

test('a formula used by another formula, a lookup or a rollup cannot be deleted', async () => {
  const y = await buildYard(makeHarness);
  await y.formula(y.workOrders.id, 'Double', '[Total] * 2');
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await refused(deleteField(y.h.pool, y.ctx, y.f.total), 'Other fields depend on this field: Equipment.Total spent, Work Orders.Double');
  const name = await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  await y.formula(y.workOrders.id, 'Job', '[Machine name] & ""');
  await refused(deleteField(y.h.pool, y.ctx, name.id), 'Other fields depend on this field: Work Orders.Job');
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  await refused(deleteTable(y.h.pool, y.ctx, y.equipment.id),
    'Other fields depend on this table: Work Orders.Machine, Work Orders.Machine name, Work Orders.Machine due');
});

test('a formula naming records can be deleted, and records go back to the first plain field', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName);
  await deleteField(y.h.pool, y.ctx, y.f.loadName);
  await y.reload();
  expect(y.loads.labelFieldId).toBeNull();
  expect((await y.store.get(y.ctx, y.loads, s.l1.id)).label).toBe('2026-10-01');
});

test('deleting a table removes its formulas', async () => {
  const y = await buildYard(makeHarness);
  await deleteTable(y.h.pool, y.ctx, y.deliveries.id);
  await deleteTable(y.h.pool, y.ctx, y.loads.id);
  const left = await y.h.pool.query('select 1 from core.fields where id = any($1::uuid[])', [[y.f.net, y.f.loadName]]);
  expect(left.rowCount).toBe(0);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formula-guards`
Expected: FAIL, deleting Hours succeeds.

- [ ] **Step 3: Extend `dependentsOfField`**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: refuse deleting fields that formulas use"
```

---

### Task 9: Changing a formula

**Files:**
- Create: `server/src/schema/formulaDesign.ts`
- Modify: `server/src/schema/service.ts` (`updateField`)
- Test: `server/test/formula-edits.test.ts`, `server/test/concurrency.test.ts`

**Interfaces:**
- Consumes: `checkFormula`, `typeStoredFormula`, `readFormulaConfig`, `fieldFormulaType`, `isSimpleFormula`, `formulaChainLength`, `formulaErrorText` (Task 2); `withFormulaText` (Task 3); `lockTables`, `designTransaction`, `getTables` (stage 2); `buildYard`, `seedYard` (Task 5).
- Produces:

```ts
// formulaDesign.ts
export interface FieldState { ok: boolean; type: FormulaType | 'link' | null }
export function fieldStates(tables: readonly TableDef[]): Map<string, FieldState>;
//   plain and link fields: ok. Formula: ok when readFormulaConfig accepts it, typeStoredFormula (kinds from fieldFormulaType
//   over the given tables) gives its stored resultType, its chain is at most 8, and every field it uses is ok; type = resultType.
//   Lookup: ok when its link and target exist and the target is a plain field or an ok simple formula; type = the target's.
//   Rollup: ok when its child, link and target fit its function as Task 6 checks them, with formula targets ok and simple.
//   So a formula that stops working takes every formula, lookup and rollup built on it with it.
export function brokenDependents(before: readonly TableDef[], after: readonly TableDef[], changedFieldId: string): string[];
//   every field other than changedFieldId that is ok before and, after, is not ok, or is a formula whose type changed;
//   and every table whose record name is a formula that is simple before and not after. Entries '<Table>.<Field>' and
//   '<Table> record name', ordered by lower(table name), table id, then fields by position, then the record name.
// service.ts
export async function updateField(pool: Pool, ctx: AccessContext, fieldId: string,
  patch: { name?: string; required?: boolean; options?: string[]; config?: unknown }): Promise<FieldDef>;
```

- `updateField` with `config` in the patch: a field that is not a formula keeps stage 2's `A field's settings can't be changed`. For a formula: `config` not an object, or `expression` not a string, is the field message `expression`: `Write a formula`. In one `designTransaction`: read the field's table without a lock; lock every `core.tables` row of the app with `lockTables` (id order); lock the field row `for update` and re-check its table; load every table of the app with `getTables` on the client; `checkFormula(expression, { fields: <own fields>, tables, selfId: fieldId })` (a problem is the field message `expression`: `formulaErrorText(error)`); build the app's tables with this field's settings replaced; `brokenDependents(before, after, fieldId)`, when not empty, is the field message `expression`: `Other fields depend on this formula and would stop working: <entries joined with ', '>`; else `update core.fields set config = $2::jsonb` (no `expression` stored) together with any `name` and `required` in the same patch. Returns the field with its rebuilt `expression`. `required: true` on a formula is `A calculated field can't be required`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formula-edits.test.ts
import type { FormulaConfig } from '@shortline/shared';
import { addField, getTable, setLabelField, updateField } from '../src/schema/service.js';
import { trackHarnesses } from './harness.js';
import { buildYard, seedYard, type Yard } from './yard.js';

const makeHarness = trackHarnesses();
const edit = (y: Yard, fieldId: string, expression: unknown) => updateField(y.h.pool, y.ctx, fieldId, { config: { expression } });
const refused = (p: Promise<unknown>, message: string) =>
  expect(p).rejects.toMatchObject({ code: 'invalid', message: 'Some fields need attention', fields: { expression: message } });
const configs = async (y: Yard) => (await y.h.pool.query('select id, config from core.fields order by id')).rows;

/** Work Orders gains A = [Hours] * [Rate], B = [A] * 2, C = [B] + 1. */
async function abc(y: Yard) {
  const a = await y.formula(y.workOrders.id, 'A', '[Hours] * [Rate]');
  const b = await y.formula(y.workOrders.id, 'B', '[A] * 2');
  const c = await y.formula(y.workOrders.id, 'C', '[B] + 1');
  return { a: a.id, b: b.id, c: c.id };
}

test('a formula can be changed, and records read the new value', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const changed = await edit(y, y.f.total, '[hours]*[rate]');
  expect(changed.config).toMatchObject({ kind: 'formula', resultType: 'number', expression: '[Hours] * [Rate]' });
  expect((await y.store.get(y.ctx, y.workOrders, s.w1.id)).values[y.f.total]).toBe(200);
});

test('a change in the middle of a chain is refused when it would break what comes after, and nothing changes', async () => {
  const y = await buildYard(makeHarness);
  const s = await seedYard(y);
  const f = await abc(y);
  const before = await configs(y);
  await refused(edit(y, f.a, '[Hours] & " h"'), 'Other fields depend on this formula and would stop working: Work Orders.B, Work Orders.C');
  await refused(edit(y, f.b, 'text([A])'), 'Other fields depend on this formula and would stop working: Work Orders.C');
  await refused(edit(y, f.b, '[A] > 1'), 'Other fields depend on this formula and would stop working: Work Orders.C');
  expect(await configs(y)).toEqual(before);
  await edit(y, f.b, '[A] * 3');
  await y.reload();
  expect((await y.store.get(y.ctx, y.workOrders, s.w1.id)).values[f.c]).toBe(601);
});

test('a change of kind that a rollup cannot take, or that breaks a formula on another table, is refused', async () => {
  const y = await buildYard(makeHarness);
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await refused(edit(y, y.f.total, '[Hours] & ""'), 'Other fields depend on this formula and would stop working: Equipment.Total spent');
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine due', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.serviceDue } });
  await y.formula(y.workOrders.id, 'Late', '[Machine due] < today()');
  await refused(edit(y, y.f.serviceDue, '[Name] & ""'),
    'Other fields depend on this formula and would stop working: Equipment.Overdue, Work Orders.Late');
});

test('a formula something needs simple cannot start using a lookup or rollup', async () => {
  const y = await buildYard(makeHarness);
  await addField(y.h.pool, y.ctx, y.equipment.id, { name: 'Total spent', type: 'rollup',
    config: { childTableId: y.workOrders.id, linkFieldId: y.f.machine, fn: 'sum', targetFieldId: y.f.total } });
  await addField(y.h.pool, y.ctx, y.workOrders.id, { name: 'Machine name', type: 'lookup', config: { linkFieldId: y.f.machine, targetFieldId: y.f.name } });
  await refused(edit(y, y.f.total, '[Hours] * [Rate] + len([Machine name])'),
    'Other fields depend on this formula and would stop working: Equipment.Total spent');
  await setLabelField(y.h.pool, y.ctx, y.loads.id, y.f.loadName);
  await addField(y.h.pool, y.ctx, y.loads.id, { name: 'Deliveries', type: 'rollup',
    config: { childTableId: y.deliveries.id, linkFieldId: y.f.load, fn: 'count', targetFieldId: null } });
  await refused(edit(y, y.f.loadName, 'text([Deliveries])'), 'Other fields depend on this formula and would stop working: Loads record name');
  expect(((await edit(y, y.f.loadName, '[Ticket] & " " & text([Date])')).config as FormulaConfig).expression).toBe('[Ticket] & " " & text([Date])');
});

test('a formula cannot be changed to use itself or something that uses it, or to push a chain past 8', async () => {
  const y = await buildYard(makeHarness);
  const f = await abc(y);
  await refused(edit(y, f.a, '[C] + 1'), '"C" uses this formula, so this formula can\'t use it (at character 1)');
  await refused(edit(y, f.a, '[A] + 1'), "A formula can't use itself (at character 1)");
  let prev = 'C';
  for (const name of ['D', 'E', 'F', 'G', 'H']) { await y.formula(y.workOrders.id, name, `[${prev}] + 1`); prev = name; }
  await y.formula(y.workOrders.id, 'X', '[Hours] + 1');
  await refused(edit(y, f.a, '[X] * [Rate]'), 'Other fields depend on this formula and would stop working: Work Orders.H');
});

test("only a formula's text can change; other settings still can't, and a formula still can't be required", async () => {
  const y = await buildYard(makeHarness);
  await expect(updateField(y.h.pool, y.ctx, y.f.machine, { config: { targetTableId: y.loads.id } }))
    .rejects.toMatchObject({ code: 'invalid', message: "A field's settings can't be changed" });
  await expect(updateField(y.h.pool, y.ctx, y.f.total, { config: 'x' }))
    .rejects.toMatchObject({ fields: { expression: 'Write a formula' } });
  await refused(edit(y, y.f.total, ''), 'Write a formula (at character 1)');
  await expect(updateField(y.h.pool, y.ctx, y.f.total, { required: true }))
    .rejects.toMatchObject({ fields: { required: "A calculated field can't be required" } });
  const renamed = await updateField(y.h.pool, y.ctx, y.f.total, { name: 'Job total', config: { expression: '[Hours] * 2' } });
  expect([renamed.name, (renamed.config as FormulaConfig).expression]).toEqual(['Job total', '[Hours] * 2']);
  expect((await getTable(y.h.pool, y.workOrders.id))!.fields.find((x) => x.id === y.f.total)!.name).toBe('Job total');
});
```

```ts
// server/test/concurrency.test.ts (added)
test(`changing a formula racing adding a formula that uses it ${ROUNDS} times leaves no broken formula`, async () => {
  // buildYard; A = [Hours] * 2 on Work Orders. Each round, all at once:
  //   updateField(A, { config: { expression: i % 2 ? '[Hours] & ""' : '[Hours] * 3' } }),
  //   addField(workOrders, { name: `Use ${i}`, type: 'formula', config: { expression: '[A] * 2' } }).
  // Every rejection is an AppError with code 'invalid' or 'conflict'. Afterwards, every field of fieldStates(<the app's
  // tables, reloaded>) is ok.
});
```

Write the commented test out in full with the outcomes in its comment; it imports `buildYard` from `./yard.js` and `fieldStates` from `../src/schema/formulaDesign.js`.

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formula-edits concurrency`
Expected: FAIL, every change answers `A field's settings can't be changed`.

- [ ] **Step 3: Write `formulaDesign.ts` and the `updateField` changes**

- [ ] **Step 4: Run the server suite**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: change a formula, refused when it would break what depends on it"
```

---

### Task 10: Formula routes over HTTP

**Files:**
- Modify: `server/src/schema/routes.ts` (only if a test below shows a gap: `POST /api/tables/:tableId/fields` already passes `config`, and `PATCH /api/fields/:fieldId` passes the body)
- Test: `server/test/formulas.routes.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 9.
- Produces:
  - `POST /api/tables/:tableId/fields { name, type: 'formula', config: { expression } }` → 201 `FieldDef` whose `config` carries `expression`; problems 422 under `fields.expression`.
  - `PATCH /api/fields/:fieldId { config: { expression }, name? }` → 200 `FieldDef`; refusals 422 under `fields.expression`; settings of other kinds 422 `A field's settings can't be changed`.
  - `GET /api/tables/:tableId` and `GET /api/apps/:appId/tables` carry each formula's current `expression`.
  - `PATCH /api/tables/:tableId { labelFieldId: <formula id> }` → 200.
  - Record routes: a formula value in a write is 422 `This field is calculated`; reads carry formula values; `sort=<formula id>` works.

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/formulas.routes.test.ts
import type { FieldDef, RecordDto } from '@shortline/shared';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

/** App Shop with table Work Orders and number fields Hours and Rate, over HTTP with the owner's cookie. */
async function setup() {
  const h = await makeHarness();
  const o = await h.signUpVerified();
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: { cookie: o.cookie }, ...(payload ? { payload } : {}) });
  const app = (await call('POST', '/api/apps', { name: 'Shop' })).json();
  const wo = (await call('POST', `/api/apps/${app.id}/tables`, { name: 'Work Orders' })).json().id as string;
  const hours = (await call('POST', `/api/tables/${wo}/fields`, { name: 'Hours', type: 'number' })).json().id as string;
  const rate = (await call('POST', `/api/tables/${wo}/fields`, { name: 'Rate', type: 'number' })).json().id as string;
  return { call, appId: app.id as string, wo, hours, rate };
}
const formulaOf = (fields: FieldDef[], id: string) => fields.find((f) => f.id === id)!.config;

test('formula fields over HTTP: add, read the text back, change it, rename what it uses', async () => {
  const s = await setup();
  const added = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[hours]*[rate]' } });
  expect(added.statusCode).toBe(201);
  const total = added.json().id as string;
  expect(added.json().config).toEqual({ kind: 'formula', resultType: 'number', expression: '[Hours] * [Rate]',
    ast: { k: 'op', op: '*', a: { k: 'field', id: s.hours }, b: { k: 'field', id: s.rate } } });
  expect(formulaOf((await s.call('GET', `/api/tables/${s.wo}`)).json().fields, total)).toMatchObject({ expression: '[Hours] * [Rate]' });
  const changed = await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '[Hours] * [Rate] * 2' } });
  expect([changed.statusCode, changed.json().config.expression]).toEqual([200, '[Hours] * [Rate] * 2']);
  await s.call('PATCH', `/api/fields/${s.hours}`, { name: 'Hours worked' });
  const tables = (await s.call('GET', `/api/apps/${s.appId}/tables`)).json() as { fields: FieldDef[] }[];
  expect(formulaOf(tables[0]!.fields, total)).toMatchObject({ expression: '[Hours worked] * [Rate] * 2' });
});

test('formula problems answer 422 under expression with their position', async () => {
  const s = await setup();
  const res = await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hrs] * 2' } });
  expect([res.statusCode, res.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention',
    fields: { expression: 'There is no field named "Hrs" (at character 1)' } } }]);
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours]' } })).json().id;
  await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Twice', type: 'formula', config: { expression: '[Total] * 2' } });
  const bad = await s.call('PATCH', `/api/fields/${total}`, { config: { expression: '"x"' } });
  expect([bad.statusCode, bad.json().error.fields]).toEqual([422,
    { expression: 'Other fields depend on this formula and would stop working: Work Orders.Twice' }]);
  const hoursSettings = await s.call('PATCH', `/api/fields/${s.hours}`, { config: { expression: '1' } });
  expect([hoursSettings.statusCode, hoursSettings.json().error.message]).toEqual([422, "A field's settings can't be changed"]);
});

test('records over HTTP: formulas are read, sorted and name records, and are never written', async () => {
  const s = await setup();
  const total = (await s.call('POST', `/api/tables/${s.wo}/fields`, { name: 'Total', type: 'formula', config: { expression: '[Hours] * [Rate]' } })).json().id as string;
  const write = await s.call('POST', `/api/tables/${s.wo}/records`, { values: { [total]: 5 } });
  expect([write.statusCode, write.json().error.fields]).toEqual([422, { [total]: 'This field is calculated' }]);
  for (const [h, r] of [[2, 3], [1, 1]]) await s.call('POST', `/api/tables/${s.wo}/records`, { values: { [s.hours]: h, [s.rate]: r } });
  expect((await s.call('PATCH', `/api/tables/${s.wo}`, { labelFieldId: total })).json().labelFieldId).toBe(total);
  const page = (await s.call('GET', `/api/tables/${s.wo}/records?sort=${total}&dir=desc`)).json() as { items: RecordDto[] };
  expect(page.items.map((r) => [r.values[total], r.label])).toEqual([[6, '6'], [1, '1']]);
  const del = await s.call('DELETE', `/api/fields/${s.hours}`);
  expect([del.statusCode, del.json().error.message]).toEqual([409, 'Other fields depend on this field: Work Orders.Total']);
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w server -- formulas.routes`
Expected: PASS is possible if Tasks 3 to 9 already carry everything through; if any check fails, it names the gap to close in the routes.

- [ ] **Step 3: Close any gap the tests show in `server/src/schema/routes.ts`**

- [ ] **Step 4: Run the whole server suite and the type check**

Run: `npm test -w server && npm run typecheck -w server`
Expected: PASS, every test file.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: formula fields over HTTP"
```

---

### Task 11: The formula editor in the web app

**Files:**
- Create: `web/src/tables/FormulaEditor.tsx`
- Modify: `web/src/tables/AddFieldDialog.tsx` (kind `Formula`), `web/src/tables/FieldMenu.tsx` (`Edit formula`), `web/src/tables/fixtures.ts` (`formula`, `orders`, `machines`, `order`), `web/src/styles.css`, `web/src/tables/AddFieldDialog.test.tsx` (the load-failure hint text below)
- Test: `web/src/tables/FormulaEditor.test.tsx`, `web/src/tables/AddFieldDialog.test.tsx`, `web/src/tables/FieldMenu.test.tsx`

**Interfaces:**
- Consumes: `checkFormula`, `formulaErrorText`, `fieldRef`, `FORMULA_FUNCTIONS`, `FORMULA_RESULT_NAMES`, `fieldFormulaType`, `FormulaCheck` from `@shortline/shared/formula`; `POST /api/tables/:tableId/fields` and `PATCH /api/fields/:fieldId` with `config: { expression }` (Task 10); `tablesKey`, `fetchAppTables`, `tableKey`, `recordsKey` (stage 2).
- Produces:

```tsx
// FormulaEditor.tsx
export function checkFormulaIn(text: string, table: TableDef, tables: readonly TableDef[], fieldId: string | null): FormulaCheck;
export function FormulaEditor(props: {
  table: TableDef; tables: readonly TableDef[]; fieldId: string | null;   // null when adding
  value: string; onChange(value: string): void;
  serverError?: string | undefined;                                       // shown in place of the result line until the text changes
}): JSX.Element;
// fixtures.ts (used again by Task 12)
export function formula(id: string, tableId: string, name: string, ast: FormulaNode, resultType: FormulaType, expression: string, position: number): FieldDef;
export const orders: TableDef;    // id 't5', app 'app1', 'Work Orders': f_hours Hours, f_rate Rate, f_parts 'Parts cost' (number),
                                  // f_notes Notes (text), f_machine Machine (link → t6), f_total Total = [Hours] * [Rate] + [Parts cost],
                                  // f_mname 'Machine name' (lookup f_machine → f_name6), f_job Job = [Machine name] & [Notes] (text, not simple)
export const machines: TableDef;  // id 't6', app 'app1', 'Machines': f_name6 Name (text), f_last 'Last service' (date),
                                  // f_due 'Service due' = [Last service] + 180 (date), f_overdue Overdue = [Service due] < today() (yes/no)
export function order(n: number, values: RecordDto['values']): RecordDto;   // id `o<n>`, label `Order <n>`
```

- `FormulaEditor`:
  - A `<textarea>` labelled `Formula`, four rows, full width, monospace, `spellCheck={false}`, `aria-describedby` the line under it and `aria-invalid` while there is a problem.
  - Under it one line, `aria-live="polite"`: nothing while the box is empty; `serverError` when given; else `Result: <FORMULA_RESULT_NAMES[resultType]>` or `formulaErrorText(error)` from `checkFormulaIn`, worked out on each change.
  - `<div role="group" aria-label="Fields">` with one button per field of `table` that a formula can use (every field but links and the field being changed), labelled with the field's name; a tap inserts `fieldRef(name)` at the box's cursor, replacing any selection, calls `onChange`, and puts the cursor after it.
  - `<details><summary>Functions</summary>` with one item per `FORMULA_FUNCTIONS` entry: the signature in `<code>` and its description.
  - At 360 px nothing makes the page scroll sideways: the box is `width: 100%`, field buttons wrap and are at least 44 px tall, long names break anywhere.
- `AddFieldDialog`: the kinds end with `Formula` once the app's tables have loaded. For a formula it shows `FormulaEditor` (no `Required`); `Save` is enabled only when the name is filled and `checkFormulaIn` is ok; the body is `{ name, type: 'formula', config: { expression } }`; a server message under `expression` goes to `serverError`. The load-failure hint becomes `Other tables couldn't be loaded, so links, lookups, rollups and formulas aren't offered.`
- `FieldMenu`: for a formula field, a button `Edit formula` opens a dialog titled `Edit formula for <name>` holding `FormulaEditor` with the field's current `expression`, `Save` (enabled when the check is ok and the text has changed) and `Cancel`. It loads the app's tables with `useQuery(tablesKey(appId), fetchAppTables)` and shows `Loading...` until they arrive. `Save` sends `PATCH /api/fields/<id> { config: { expression } }`; success invalidates `tableKey`, `tablesKey` and every `['records']` query and closes; a message under `expression` shows under the box, any other in the dialog's alert.

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/tables/FormulaEditor.test.tsx
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TableDef } from '@shortline/shared';
import { FormulaEditor } from './FormulaEditor';
import { field, machines, orders } from './fixtures';

/** user-event reads [ and { as key names; doubling them types them as they are. */
const typeText = (user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) => user.type(el, text.replace(/[[{]/g, '$&$&'));

function Harness({ table = orders, fieldId = null, initial = '' }: { table?: TableDef; fieldId?: string | null; initial?: string }) {
  const [value, setValue] = useState(initial);
  return <FormulaEditor table={table} tables={[table, machines]} fieldId={fieldId} value={value} onChange={setValue} />;
}

test('the line under the box shows the result kind or the problem as the person types', async () => {
  render(<Harness />);
  const user = userEvent.setup();
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Hours] * [Rate]');
  expect(box).toHaveAccessibleDescription('Result: number');
  await user.clear(box);
  await typeText(user, box, '[Hrs]');
  expect(box).toHaveAccessibleDescription('There is no field named "Hrs" (at character 1)');
  expect(box).toHaveAttribute('aria-invalid', 'true');
  await user.clear(box);
  await typeText(user, box, '[Notes] * 2');
  expect(box).toHaveAccessibleDescription('"Notes" is text, so it can\'t be multiplied (at character 1)');
  await user.clear(box);
  await typeText(user, box, '[Machine name] = "JD"');
  expect(box).toHaveAccessibleDescription('Result: yes/no');
});

test('tapping a field puts it in at the cursor', async () => {
  render(<Harness />);
  const user = userEvent.setup();
  const box = screen.getByLabelText<HTMLTextAreaElement>('Formula');
  const fields = screen.getByRole('group', { name: 'Fields' });
  expect(within(fields).getAllByRole('button').map((b) => b.textContent))
    .toEqual(['Hours', 'Rate', 'Parts cost', 'Notes', 'Total', 'Machine name', 'Job']);
  await typeText(user, box, '[Hours] * ');
  await user.click(within(fields).getByRole('button', { name: 'Rate' }));
  expect(box).toHaveValue('[Hours] * [Rate]');
  box.setSelectionRange(0, 0);
  await user.click(within(fields).getByRole('button', { name: 'Parts cost' }));
  expect(box).toHaveValue('[Parts cost][Hours] * [Rate]');
});

test('a field being changed is not offered to itself, and a name with ] is written with ]]', async () => {
  const sized = { ...orders, fields: [...orders.fields, field('f_size', 't5', 'Size [in]', 'number', null, 9)] };
  render(<Harness table={sized} fieldId="f_total" />);
  const fields = screen.getByRole('group', { name: 'Fields' });
  expect(within(fields).queryByRole('button', { name: 'Total' })).not.toBeInTheDocument();
  await userEvent.setup().click(within(fields).getByRole('button', { name: 'Size [in]' }));
  expect(screen.getByLabelText('Formula')).toHaveValue('[Size [in]]]');
});

test('the functions are listed, one line each', () => {
  render(<Harness />);
  expect(screen.getByText('Functions')).toBeInTheDocument();
  expect(screen.getByText('round(number, places)').closest('li')).toHaveTextContent(
    'round(number, places) Rounds to that many decimal places, or to a whole number when places is left out');
  expect(screen.getAllByRole('listitem', { hidden: true })).toHaveLength(20);   // inside a closed <details>, so hidden: true
});
```

```tsx
// web/src/tables/AddFieldDialog.test.tsx (added; machines, orders from ./fixtures)
function openOrders() {
  renderApp(<AddFieldDialog tableId="t5" appId="app1" onClose={() => undefined} />);
}
const typeText = (user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) => user.type(el, text.replace(/[[{]/g, '$&$&'));

test('Formula: Save waits for a formula with no problems, and sends the text', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'POST /api/tables/t5/fields': { status: 201, body: {} } });
  openOrders();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Total cost');
  await screen.findByRole('option', { name: 'Formula' });
  expect(options('Kind')).toEqual(['Text', 'Number', 'Date', 'Checkbox', 'Choice list', 'Link to another table', 'Lookup', 'Formula']);
  await user.selectOptions(screen.getByLabelText('Kind'), 'Formula');
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  expect(screen.queryByLabelText('Required')).not.toBeInTheDocument();
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Hours] * 2 +');
  expect(box).toHaveAccessibleDescription('The formula ends too soon (at character 14)');
  expect(save).toBeDisabled();
  await user.type(box, ' 1');
  expect(box).toHaveAccessibleDescription('Result: number');
  await user.click(save);
  await vi.waitFor(() => expect(body()).toEqual({ name: 'Total cost', type: 'formula', config: { expression: '[Hours] * 2 + 1' } }));
});

test('a server message about the formula shows under the box until the text changes', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'POST /api/tables/t5/fields': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention',
      fields: { expression: 'There is no field named "Hours" (at character 1)' } } } } });
  openOrders();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Total cost');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Formula');
  const box = screen.getByLabelText('Formula');
  await typeText(user, box, '[Hours]');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(box).toHaveAccessibleDescription('There is no field named "Hours" (at character 1)'));
  expect(screen.getByRole('dialog', { name: 'Add field' })).toBeInTheDocument();
  await user.type(box, ' ');
  expect(box).toHaveAccessibleDescription('Result: number');
});
```

`options` and `body` are the helpers stage 2 added to this file.

```tsx
// web/src/tables/FieldMenu.test.tsx (added; formula, machines, orders from ./fixtures)
const total = orders.fields.find((f) => f.id === 'f_total')!;
const typeText = (user: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) => user.type(el, text.replace(/[[{]/g, '$&$&'));

test('Edit formula opens the current formula and saves the new text', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'PATCH /api/fields/f_total': { body: total } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={total} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  await user.click(screen.getByRole('button', { name: 'Edit formula' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit formula for Total' });
  const box = await within(dialog).findByLabelText('Formula');
  expect(box).toHaveValue('[Hours] * [Rate] + [Parts cost]');
  expect(box).toHaveAccessibleDescription('Result: number');
  expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
  await user.clear(box);
  await typeText(user, box, '[Hours] * [Rate]');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit formula for Total' })).not.toBeInTheDocument());
  expect(patchBodies()).toEqual([{ config: { expression: '[Hours] * [Rate]' } }]);
});

test('a refusal naming what depends on the formula shows under the box', async () => {
  const message = 'Other fields depend on this formula and would stop working: Machines.Total spent';
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'PATCH /api/fields/f_total': { status: 422, body: { error: { code: 'invalid', message: 'Some fields need attention', fields: { expression: message } } } } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={total} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  await user.click(screen.getByRole('button', { name: 'Edit formula' }));
  const box = await screen.findByLabelText('Formula');
  await user.clear(box);
  await typeText(user, box, '[Notes] & ""');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(box).toHaveAccessibleDescription(message));
});

test('Edit formula is offered only for formula fields', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  renderApp(<FieldMenu field={orders.fields[0]!} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Hours' }));
  expect(screen.queryByRole('button', { name: 'Edit formula' })).not.toBeInTheDocument();
});
```

Also change the expected hint in stage 2's `the new kinds are not offered while the tables load or when they fail to load` to `Other tables couldn't be loaded, so links, lookups, rollups and formulas aren't offered.`

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- FormulaEditor AddFieldDialog FieldMenu`
Expected: FAIL, `./FormulaEditor` does not exist.

- [ ] **Step 3: Build `FormulaEditor`, the `Formula` kind, `Edit formula` and the fixtures**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: write and change formulas in the web app, checked as they are typed"
```

---

### Task 12: Formula values, record names and pickers in the web app

**Files:**
- Modify: `web/src/tables/values.ts`, `web/src/tables/FieldMenu.tsx` (record name and Required), `web/src/tables/AddFieldDialog.tsx` (lookup and rollup pickers)
- Test: `web/src/tables/values.test.ts`, `web/src/tables/FieldMenu.test.tsx`, `web/src/tables/AddFieldDialog.test.tsx`, `web/src/tables/RecordGrid.test.tsx`, `web/src/tables/RecordPage.test.tsx`

**Interfaces:**
- Consumes: `isSimpleFormula`, `readFormulaConfig` from `@shortline/shared/formula`; `orders`, `machines`, `order`, `formula` fixtures (Task 11).
- Produces:

```ts
// values.ts
export const isCalculated: (field: FieldDef) => boolean;            // lookup, rollup or formula
export function isSimpleValue(field: FieldDef, table: TableDef): boolean;
//   a plain field, or a formula that uses only plain fields: what a lookup can show, a rollup can total and records can be named by
export function valueKind(field: FieldDef): FieldType | FormulaType; // a formula's resultType ('checkbox' for yes/no); other fields their type
export function recordNameField(table: TableDef): FieldDef | null;  // the chosen field while isSimpleValue, else the first plain field
```

- Formula values show read-only wherever lookups and rollups do, through `displayText` (a yes/no formula shows `Yes`/`No`; a blank shows nothing); the grid, the phone's pinned record-name cell, and the record page's `<output>`; they are never sent in a record write.
- `FieldMenu`: `Use as record name` and `Records are named by this field` follow `isSimpleValue`; `Required` is not offered for a formula.
- `AddFieldDialog`: `Lookup` is offered when one of this table's links points at a table with a field for which `isSimpleValue` holds; `Field to show` lists those fields. `Field to total` lists the child's fields for which `isSimpleValue` holds and `valueKind` is number (Sum, Average) or number or date (Smallest, Largest); `Sum`, `Average`, `Smallest`, `Largest` are offered by the same test.

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/tables/values.test.ts
import { displayText, isSimpleValue, recordNameField, valueKind } from './values';
import { machines, orders } from './fixtures';

const byId = (id: string) => [...orders.fields, ...machines.fields].find((f) => f.id === id)!;

test('records can be named by a simple formula, not by one that uses a lookup', () => {
  expect(recordNameField({ ...orders, labelFieldId: 'f_total' })?.id).toBe('f_total');
  expect(recordNameField({ ...orders, labelFieldId: 'f_job' })?.id).toBe('f_hours');
  expect(recordNameField({ ...machines, labelFieldId: 'f_due' })?.id).toBe('f_due');
  expect(['f_hours', 'f_total', 'f_job', 'f_mname', 'f_machine'].map((id) => isSimpleValue(byId(id), orders))).toEqual([true, true, false, false, false]);
  expect(['f_due', 'f_overdue'].map((id) => isSimpleValue(byId(id), machines))).toEqual([true, true]);
});

test('a formula reads as its result kind, and shows Yes/No or nothing for blank', () => {
  expect([valueKind(byId('f_total')), valueKind(byId('f_due')), valueKind(byId('f_overdue')), valueKind(byId('f_hours'))])
    .toEqual(['number', 'date', 'checkbox', 'number']);
  expect([displayText(true, byId('f_overdue')), displayText(false, byId('f_overdue')), displayText(null, byId('f_overdue'))]).toEqual(['Yes', 'No', '']);
  expect(displayText(320.75, byId('f_total'))).toBe('320.75');
});
```

```tsx
// web/src/tables/FieldMenu.test.tsx (added)
test('a simple formula can name records; one that uses a lookup cannot; neither is offered Required', async () => {
  mockApi({ 'GET /api/me': { body: owner } });
  const user = userEvent.setup();
  const { unmount } = renderApp(<FieldMenu field={orders.fields.find((f) => f.id === 'f_total')!} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Total' }));
  expect(screen.getByRole('button', { name: 'Use as record name' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Required' })).not.toBeInTheDocument();
  unmount();
  renderApp(<FieldMenu field={orders.fields.find((f) => f.id === 'f_job')!} table={orders} />);
  await user.click(await screen.findByRole('button', { name: 'Field options for Job' }));
  expect(screen.queryByRole('button', { name: 'Use as record name' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Edit formula' })).toBeInTheDocument();
});
```

```tsx
// web/src/tables/AddFieldDialog.test.tsx (added)
test('lookup and rollup pickers offer simple formulas of the right kind', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] } });
  openOrders();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Due');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Lookup');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Machine');
  expect(options('Field to show')).toEqual(['', 'Name', 'Last service', 'Service due', 'Overdue']);
});

test('a rollup totals simple number formulas but not formulas that use a lookup', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/apps/app1/tables': { body: [orders, machines] } });
  renderApp(<AddFieldDialog tableId="t6" appId="app1" onClose={() => undefined} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Field name'), 'Spent');
  await user.selectOptions(await screen.findByLabelText('Kind'), 'Rollup');
  await user.selectOptions(screen.getByLabelText('Table that links here'), 'Work Orders');
  await user.selectOptions(screen.getByLabelText('Link field'), 'Machine');
  await user.selectOptions(screen.getByLabelText('Function'), 'Sum');
  expect(options('Field to total')).toEqual(['', 'Hours', 'Rate', 'Parts cost', 'Total']);
});
```

```tsx
// web/src/tables/RecordGrid.test.tsx (added; machines, order from ./fixtures)
test('formula cells are read-only text: numbers, Yes/No, and nothing for blank', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6/records': { body: { items: [
    order(1, { f_name6: 'JD 8245R', f_last: '2020-01-01', f_due: '2020-06-29', f_overdue: true }),
    order(2, { f_name6: 'Kubota M7', f_last: null, f_due: null, f_overdue: null }),
  ], nextCursor: null } } });
  renderApp(<RecordGrid table={machines} />);
  expect(await screen.findByRole('cell', { name: '2020-06-29' })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: 'Yes' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Service due for record 1')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Overdue for record 2')).not.toBeInTheDocument();
});

// inside describe('on a phone') (added)
test('the pinned cell shows a formula record name', async () => {
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6/records': { body: { items: [
    order(1, { f_name6: 'JD 8245R', f_last: '2020-01-01', f_due: '2020-06-29', f_overdue: true })], nextCursor: null } } });
  renderApp(<RecordGrid table={{ ...machines, labelFieldId: 'f_due' }} />);
  expect(await screen.findByRole('link', { name: 'Open record 1' })).toHaveTextContent(/^2020-06-29$/);
});
```

```tsx
// web/src/tables/RecordPage.test.tsx (added; machines, order from ./fixtures)
test('the record form shows formulas as text and never sends them', async () => {
  const saved = order(1, { f_name6: 'JD 8245R', f_last: '2020-01-01', f_due: '2020-06-29', f_overdue: true });
  mockApi({ 'GET /api/me': { body: owner }, 'GET /api/tables/t6': { body: machines }, 'GET /api/tables/t6/records/o1': { body: saved },
    'GET /api/tables/t6/records': { body: { items: [], nextCursor: null } }, 'GET /api/apps/app1/tables': { body: [orders, machines] },
    'GET /api/tables/t5/records': { body: { items: [], nextCursor: null } },                 // the linked Work Orders section
    'PATCH /api/tables/t6/records/o1': { body: { ...saved, version: 2 } } });
  renderApp(<App />, '/tables/t6/records/o1');
  const user = userEvent.setup();
  const name = await screen.findByLabelText('Name');
  const due = screen.getByLabelText('Service due');
  expect([due.tagName, due.textContent]).toEqual(['OUTPUT', '2020-06-29']);
  expect(screen.getByLabelText('Overdue')).toHaveTextContent('Yes');
  await user.type(name, ' 2');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await vi.waitFor(() => expect(calls('PATCH')).toHaveLength(1));
  expect(JSON.parse(String(calls('PATCH')[0]?.[1]?.body))).toEqual({ version: 1, values: { f_name6: 'JD 8245R 2' } });
});
```

- [ ] **Step 2: Run them to confirm they fail**

Run: `npm test -w web -- values FieldMenu AddFieldDialog RecordGrid RecordPage`
Expected: FAIL, `isSimpleValue` is not exported; a formula is offered `Required` and shows an input in the grid.

- [ ] **Step 3: Change `values.ts`, the menu and the pickers**

- [ ] **Step 4: Run the web suite**

Run: `npm test -w web && npm run typecheck -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: formula values, record names and lookup and rollup pickers in the web app"
```

---

### Task 13: End to end, README and notes

**Files:**
- Modify: `e2e/smoke.spec.ts`, `README.md` (one paragraph on formula fields under what Shortline does), `docs/notes/stage-1-carryover.md`
- Test: `e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: every label and route from Tasks 4 to 12.
- Produces:
  - `addField` in `smoke.spec.ts` takes `formula?: string` and `result?: string`: it fills `Formula` and waits for `Result: <result>` before `Save`.
  - `docs/notes/stage-1-carryover.md`: remove the "Stage 3 (forms)" item about a record name being one field (a formula now builds it), and the heading if it is left empty. Add a heading "Stage 8 (account settings)" with: the account's time zone (set from the browser at sign-up, UTC when unknown) has no screen to see or change it. Add a heading "Formulas, later" with: number and date display formats (currency, thousands separators); functions over linked records inside a formula (use a rollup field, then use it); referencing fields of other tables directly (use a lookup field, then use it); a time-of-day type; text-to-number conversion. Under "Stage 5 (permission rules)" add: the formula editor checks against every field of the table, hidden ones included, and formula refusals name fields whatever the caller's hidden fields. Under "Known limits" add: inside a formula any number of 1,000,000,000,000,000 or more in size is blank and steps keep 10 decimal places; a formula's text value is at most 10,000 characters; dates are years 1 to 9999; renaming fields can make a formula's shown text longer than 1,000 characters, after which saving it again needs it shortened. Under "Before real users" add: a formula's value is computed on every read; sorting or searching a large table by one runs it for every record of the table.

- [ ] **Step 1: Write the failing test**

```ts
test('formulas: service due dates, work order totals, and loads named by date and ticket', async ({ page, request }, info) => {
  await signUpAndOpenShop(page, request, info);

  // Equipment: when service is due, and whether that is past.
  await newTable(page, info, 'Equipment');
  await addField(page, info, { name: 'Name', kind: 'Text', required: true });
  await addField(page, info, { name: 'Last service', kind: 'Date' });
  await addField(page, info, { name: 'Service due', kind: 'Formula', formula: '[Last service] + 180', result: 'date' });
  await addField(page, info, { name: 'Overdue', kind: 'Formula', formula: '[Service due] < today()', result: 'yes/no' });
  for (const [name, last] of [['JD 8245R', '2020-01-01'], ['Kubota M7', '2099-01-01']] as const) {
    await page.getByRole('button', { name: 'New record' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Last service', { exact: true }).fill(last);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }
  await openRecord(page, info, 1);
  await expect(page.getByLabel('Service due', { exact: true })).toHaveText('2020-06-29');
  await expect(page.getByLabel('Overdue', { exact: true })).toHaveText('Yes');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-service-due');
  await page.getByRole('link', { name: 'Back to Equipment' }).click();
  await page.getByRole('link', { name: 'Back to tables' }).click();

  // Work Orders: the total, written partly by typing and partly by tapping a field; a mistake shows where it is.
  await newTable(page, info, 'Work Orders');
  for (const name of ['Hours', 'Rate', 'Parts cost']) await addField(page, info, { name, kind: 'Number' });
  await addField(page, info, { name: 'Machine', kind: 'Link to another table', selects: { 'Table to link to': 'Equipment' } });
  await page.getByRole('button', { name: 'Add field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add field' });
  await dialog.getByLabel('Field name').fill('Total');
  await dialog.getByLabel('Kind').selectOption({ label: 'Formula' });
  const box = dialog.getByLabel('Formula', { exact: true });
  await box.fill('[Hrs] * 2');
  await expect(dialog.getByText('There is no field named "Hrs" (at character 1)')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await box.fill('[Hours] * [Rate] + ');
  await dialog.getByRole('group', { name: 'Fields' }).getByRole('button', { name: 'Parts cost' }).click();
  await expect(box).toHaveValue('[Hours] * [Rate] + [Parts cost]');
  await expect(dialog.getByText('Result: number')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-editor');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  // Equipment totals its work orders' formula.
  await page.getByRole('link', { name: 'Back to tables' }).click();
  await page.getByRole('link', { name: 'Equipment', exact: true }).click();
  await addField(page, info, { name: 'Total spent', kind: 'Rollup',
    selects: { 'Table that links here': 'Work Orders', 'Link field': 'Machine', Function: 'Sum', 'Field to total': 'Total' } });
  await openRecord(page, info, 1);
  const orders = page.getByRole('region', { name: 'Work Orders' });
  for (const [hours, rate, parts] of [['2.5', '80', '120.75'], ['1', '80', '0']]) {
    await orders.getByRole('button', { name: 'Add Work Orders record' }).click();
    await page.getByLabel('Hours', { exact: true }).fill(hours);
    await page.getByLabel('Rate', { exact: true }).fill(rate);
    await page.getByLabel('Parts cost', { exact: true }).fill(parts);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: 'Record' })).toBeVisible();
  }
  await expect(page.getByLabel('Total spent', { exact: true })).toHaveText('400.75');
  await orders.getByRole('link').first().click();
  await expect(page.getByLabel('Total', { exact: true })).toHaveText('320.75');
  await expectNoSidewaysScroll(page, info);
  await shot(page, info, 'formula-work-order');

  // Loads: net weight, and a name from date and ticket that links show.
  // Back to tables; new table Loads; Date (Date), Ticket (Text), Gross and Tare (Number);
  // Net weight = [Gross] - [Tare] (number); Name = text([Date]) & " " & [Ticket] (text).
  // Field options for Name → Use as record name. New record 2026-10-01, T-100, 80000, 30000; Save.
  // Phone: the pinned link 'Open record 1' reads '2026-10-01 T-100'. Open record 1: Net weight reads 50000.
  // Field options for Net weight → Edit formula → '[Gross] - [Tare] - 100' → Save; the record page reads 49900.
  // Back to tables; new table Deliveries; Note (Text), Load (Link to another table, Loads). New record: type 'T-100'
  // into 'Search for Load'; the result button is '2026-10-01 T-100'; pick it; the group 'Load' has the link
  // '2026-10-01 T-100'. expectNoSidewaysScroll and shot 'formula-load-name' on the Deliveries record.
});
```

Write the commented steps out in full with the labels in them; `openRecord`, `newTable`, `shot` and `expectNoSidewaysScroll` are the existing helpers.

- [ ] **Step 2: Run it to confirm it fails**

Run: `npm run e2e`
Expected: FAIL in all three projects, `addField` does not fill a formula, so `Save` stays disabled.

- [ ] **Step 3: Extend `addField`, write the steps, and update the README and the carry-over notes**

- [ ] **Step 4: Run everything**

Run: `npm test && npm run typecheck -ws --if-present && npm run e2e`
Expected: PASS: every shared, server and web test; every smoke test in `desktop`, `phone` and `phone-webkit`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "test: formula fields end to end, with README and carry-over notes"
```

---

## Done When

- `npm test && npm run typecheck -ws --if-present && npm run e2e` passes from a clean clone with only Node and Docker installed.
- On a 360 px screen a person can add `Total`, `Net weight`, a load name from date and ticket, `Service due` and `Overdue`, sees the result kind or a plain message with its position while typing, and sees the values in the grid, on the record page and through links, lookups and rollups.
- No stored formula, generated or damaged, makes a read of its table fail in a way the person cannot recover from: a read either succeeds or is cut off at the time limit with a message, and the formula can always be changed or deleted, because loading a table's design computes nothing.
- A hidden field cannot be read through a formula, its sort, a record name built from it, or a lookup or rollup of it.
- A formula change that would break anything depending on it is refused with a message naming every field it would break, and nothing changes.

## Decisions made while planning

- A read is bounded by a statement time limit (15 seconds by default, `STATEMENT_TIMEOUT_MS`) rather than by a limit on the work each record can cause. Measured: one 10,000-character text cell and ten formulas of 250 joins each (within the table's 5,000 parts), 300 records: a page of 50 in record order succeeds in about 11 seconds; a page of 100 or a sorted page is cut off at the limit with a message.

- Long formulas are compiled in steps of 40 levels, each step its own subquery placed just before the formula, so the deepest formula allowed reads well inside Postgres's default stack (it failed at 1.5 MB without steps; with them it reads at 200 kB).
- Every date a formula reads is bounded to years 1 to 9999; anything else (infinity, -infinity, dates before year 1 or after 9999) reads as blank inside the formula.
- Formula values are computed in one `cross join lateral (select <sql> as v offset 0) as "x_<hex>"` subquery per formula, which formulas that use it refer to by alias, instead of pasting a used formula's SQL into each formula that uses it. Pasting grows with the product of the references along a chain of 8 formulas, and Postgres 16's parser stops with "memory exhausted" at about 4,000 nested function calls (checked: 4,000 parse, 5,000 fail). `offset 0` keeps Postgres from folding the subquery back in. This keeps the brief's "computed in SQL at read time inside the existing ReadPlan"; `ReadPlan` gains `from`.
- Numbers inside a formula: every arithmetic step whose result is 10^15 or more in size is blank and keeps 10 decimal places (`boundNumber`); values read through a rollup are bounded the same way; a formula's number value is rounded to 6 places when read, sorted, totalled or turned into text, matching number fields. This prevents Postgres's "value overflows numeric format" (more than 131,072 digits, or 16,383 decimals from repeated multiplication) and keeps sort keys inside the stage 2 page-link pattern.
- Text inside a formula is at most 10,000 characters, the text field limit: `&`, `upper` and `lower` cut there, so a chain of formulas cannot build a text Postgres refuses.
- `date(y, m, d)` and `today()` are two small functions in `core` (migration 006) instead of inline SQL. Postgres folds constant arguments while planning, even in a `case` branch that would not run, so `make_date(2026, 2, 31)` inline fails the read; `core.formula_date` checks first. `core.formula_today` falls back to UTC if the stored zone is ever unknown to Postgres (for example after a time zone data change), so a zone can't make reads fail; it runs once per statement as `(select core.formula_today($n))`, with the zone bound.
- Date arithmetic uses whole days (a fraction is dropped toward zero, so `[Day] - 1.9` is one day earlier) and any result outside years 1 to 9999 is blank. `number + date` is accepted as well as `date + number`.
- `min` and `max` skip blanks (Postgres `least`/`greatest`) and need at least two values; blank only when all are blank. The brief's "arithmetic with a blank gives blank" is read as covering the operators, not these functions.
- `and`, `or` and `not` follow Postgres's three-valued logic: `false and blank` is no, `true or blank` is yes, otherwise blank; `if` reads blank as no, as the brief says.
- A text value is blank when it is blank or empty: `isblank("")` is yes, and a formula whose text result is empty reads as blank.
- Text comparisons are exact (case matters) and `<`/`>` use the database's ordering.
- Unary `-` and `not` count toward the 32-level nesting limit along with brackets and functions, so the SQL a formula makes stays shallow; a stored tree may have at most 1,000 nodes (the most 1,000 characters can make) and 32 nested `fn`, `neg` and `not` nodes, so a forged tree can't exceed what a typed one can.
- A stored field id need only be a string of 1 to 64 characters: it becomes SQL only by matching a field of the table, whose column name comes from `names.ts`, so an unknown id makes the formula unreadable, and the web app's test fixtures can use short ids.
- Positions are shown as `(at character n)` after the message, counting from 1, in both the editor and the server's `expression` field message, through one function, `formulaErrorText`. The message for a missing or non-text `expression` in a request is `Write a formula` without a position.
- Field names are matched on the trimmed name, exactly first and then ignoring case (`toLowerCase`); names are unique ignoring case within a table already.
- A type error names the field (`"Notes" is text, so it can't be multiplied`) when the wrong value is a field, and says `This value` otherwise; it is reported at the wrong value, comparisons and date-only rules at the operator.
- The canonical text (`expression`) is printed with single spaces around operators, lower-case keywords and function names, and brackets only where needed, so what a person typed may come back tidied.
- The 1,000-character limit applies to the text sent. A rename can make a formula's shown text longer; the formula keeps working, and saving it again needs it shortened (noted in the carry-over).
- A record name may be a formula only when it is simple. Labels are computed inside other tables' link subqueries and searches, where only that table's own fields are in reach, and the brief already lists the record name among the dependents a formula change must keep simple. The setLabelField message for links, lookups and rollups becomes `Choose a field of this table that is not a link, lookup or rollup` (it said "calculated field", which formulas now are); a non-simple formula gets `This formula uses a lookup or rollup, so it can't name records`, and lookups and rollups get `This formula uses a lookup or rollup, so it can't be used here`.
- Changing a formula locks every `core.tables` row of the app in id order (then the field row), because what depends on a formula can sit in other tables through lookups and rollups, and each of those, when added, locks the formula's table row; the order stays app, tables by id, field. A change is refused when, across the whole app, a field that worked would stop working, a formula's result kind would change (its stored `resultType` would be stale), a lookup or rollup would no longer fit, or a record name would stop being simple; changes of kind are refused rather than carried down the chain. The refusal is a 422 field message under `expression`, `Other fields depend on this formula and would stop working: …`, so the editor shows it under the box; deletes keep their 409.
- Only a formula's text can change after creation; links, lookups and rollups keep stage 2's `A field's settings can't be changed`.
- The plain-field settings message becomes `Only link, lookup, rollup and formula fields have settings`; two stage 2 tests that used `formula` as the example of an unknown type use `attachment` instead.
- A formula field whose stored settings fail the shape check comes back from the API with `config: null`, rather than failing the table load.
- The account's time zone is read from `core.accounts` once per record-store call, only when the table or a related table has a formula field, and bound as a parameter. An unknown or malformed zone at sign-up is stored as `UTC` silently; sign-up never fails because of it.
- `formulaSql.ts` re-derives every node's kind from the current design through the shared `typeStoredFormula` and refuses a tree whose kind differs from the stored `resultType`, so the checker and the compiler cannot disagree about kinds.
- Lookups and rollups of a formula use its value as read (numbers rounded to 6 places), so a total matches the values shown.
- The `shared` workspace gets its own `vitest` run and test folder, using the `vitest` already in the lockfile; its relative imports end in `.js` so the server's `NodeNext` resolution, Vite and the shared `Bundler` resolution all accept them (checked).
- `Formula` is offered in Add field only once the app's tables have loaded, because the kinds of lookups and rollups come from other tables; the load-failure hint names formulas too. The function list is shown but not tappable; the brief asks for a list with descriptions.
- Tests of the language itself live in `shared/test`; the server's tests cover only how it is used there (stored shape, messages under `expression`, renames, reads).
