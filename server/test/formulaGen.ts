import type { FieldDef, FormulaType, Me, RecordDto, TableDef } from '@shortline/shared';
import { fieldFormulaType, formulaChainLength, isSimpleFormula } from '@shortline/shared/formula';
import { authorize, type AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { RecordStore } from '../src/records/store.js';
import { getTables } from '../src/schema/load.js';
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
export const TEXTS = [null, '   ', 'a"b', '100%', 'back\\slash', '_%\\', 'x'.repeat(10000), 'Ünïcödé ✓', 'line\nbreak', "it's", 'ß'.repeat(6000), 'ß😀'.repeat(3300)];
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
 * Twelve parents, parent i: Num NUMS[i % 9], Num2 NUMS[(5i + 3) % 9], Txt TEXTS[i % 12], Day DATES[i % 6], Flag i even,
 * Pick PICKS[i % 3]. Twenty-four children, child i: Num NUMS[(i + 4) % 9], Txt TEXTS[(i + 3) % 12], Day DATES[(i + 2) % 6],
 * Flag i % 3 = 0, Pick PICKS[(i + 1) % 3], Parent: none when i % 7 = 0, else parent i % 12.
 */
export async function buildMixed(make: () => Promise<Harness>): Promise<Mixed> {
  const h = await make();
  const owner = await h.signUpVerified();
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const made = await h.app.inject({ method: 'POST', url: '/api/apps', headers: { cookie: owner.cookie }, payload: { name: 'Mixed' } });
  const ctx = await resolveAppContext(h.pool, me, made.json().id as string);
  const store = new RecordStore(h.pool, authorize);
  const parentDef = await createTable(h.pool, ctx, 'Parent');
  const childDef = await createTable(h.pool, ctx, 'Child');
  const add = async (tableId: string, input: object) =>
    (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;

  const p = {
    num: await add(parentDef.id, { name: 'Num', type: 'number' }),
    num2: await add(parentDef.id, { name: 'Num2', type: 'number' }),
    txt: await add(parentDef.id, { name: 'Txt', type: 'text' }),
    day: await add(parentDef.id, { name: 'Day', type: 'date' }),
    flag: await add(parentDef.id, { name: 'Flag', type: 'checkbox' }),
    pick: await add(parentDef.id, { name: 'Pick', type: 'choice', options: ['A', 'B'] }),
  };
  const c = {
    num: await add(childDef.id, { name: 'Num', type: 'number' }),
    txt: await add(childDef.id, { name: 'Txt', type: 'text' }),
    day: await add(childDef.id, { name: 'Day', type: 'date' }),
    flag: await add(childDef.id, { name: 'Flag', type: 'checkbox' }),
    pick: await add(childDef.id, { name: 'Pick', type: 'choice', options: ['A', 'B'] }),
  };
  const linkId = await add(childDef.id, { name: 'Parent', type: 'link', config: { targetTableId: parentDef.id } });
  const rollup = (name: string, fn: string, targetFieldId: string | null) =>
    add(parentDef.id, { name, type: 'rollup', config: { childTableId: childDef.id, linkFieldId: linkId, fn, targetFieldId } });
  await rollup('Kids', 'count', null);
  await rollup('Kid sum', 'sum', c.num);
  await rollup('Kid avg', 'avg', c.num);
  await rollup('Kid max day', 'max', c.day);
  await rollup('Kid min num', 'min', c.num);
  const lookup = (name: string, targetFieldId: string) =>
    add(childDef.id, { name, type: 'lookup', config: { linkFieldId: linkId, targetFieldId } });
  await lookup('P num', p.num);
  await lookup('P txt', p.txt);
  await lookup('P day', p.day);
  await lookup('P flag', p.flag);

  const parent = (await getTable(h.pool, parentDef.id))!;
  const child = (await getTable(h.pool, childDef.id))!;
  const parents: RecordDto[] = [];
  for (let i = 0; i < 12; i++) {
    parents.push(await store.create(ctx, parent, {
      [p.num]: NUMS[i % 9], [p.num2]: NUMS[(5 * i + 3) % 9], [p.txt]: TEXTS[i % TEXTS.length], [p.day]: DATES[i % 6],
      [p.flag]: i % 2 === 0, [p.pick]: PICKS[i % 3],
    }));
  }
  for (let i = 0; i < 24; i++) {
    await store.create(ctx, child, {
      [c.num]: NUMS[(i + 4) % 9], [c.txt]: TEXTS[(i + 3) % TEXTS.length], [c.day]: DATES[(i + 2) % 6], [c.flag]: i % 3 === 0,
      [c.pick]: PICKS[(i + 1) % 3], [linkId]: i % 7 === 0 ? null : parents[i % 12]!.id,
    });
  }

  return {
    h, ctx, store, parent, child, linkId,
    async tables() {
      const all = await getTables(h.pool, [parentDef.id, childDef.id]);
      return { parent: all.get(parentDef.id)!, child: all.get(childDef.id)!, all };
    },
  };
}
