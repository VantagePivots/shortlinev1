import { randomUUID } from 'node:crypto';
import type { FieldDef, FormulaConfig, FormulaType, RecordDto, TableDef } from '@shortline/shared';
import { checkFormula } from '@shortline/shared/formula';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { addField, createTable, deleteField, getTable, setLabelField, updateField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { buildCalc } from './calc.js';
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
  return typeof v === 'string' && [...v].length <= 10000;                                              // characters, not UTF-16 units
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

/**
 * Adds the formulas to Parent four at a time, reads Parent every way with each four, then deletes them: a table's
 * formulas together, and a read's, have bounds of their own (tested below), and each formula here is near its own.
 */
async function readInFours(m: Mixed, prefix: string, texts: readonly string[]): Promise<void> {
  for (let start = 0; start < texts.length; start += 4) {
    const added: FieldDef[] = [];
    for (const [i, text] of texts.slice(start, start + 4).entries()) {
      expect(text.length).toBeLessThanOrEqual(1000);
      added.push(await addFormula(m, m.parent.id, `${prefix}${start + i}`, text));
    }
    const { parent } = await m.tables();
    await readEveryWay(m, parent, parent.fields.filter((f) => added.some((a) => a.id === f.id)));
    for (const f of added) await deleteField(m.h.pool, m.ctx, f.id);
  }
}

test('formulas at the limits of size and depth read without failing', async () => {
  const m = await buildMixed(makeHarness);
  await readInFours(m, 'X', EXTREMES);
  // A chain of 8 formulas, each multiplying the one before by itself as often as 1,000 characters allow.
  await addFormula(m, m.parent.id, 'C1', Array(166).fill('[Num]').join('*'));
  for (let i = 2; i <= 8; i++) await addFormula(m, m.parent.id, `C${i}`, Array(199).fill(`[C${i - 1}]`).join('*'));
  const { parent } = await m.tables();
  await readEveryWay(m, parent, parent.fields.filter((f) => f.type === 'formula'));
}, 120_000);

/** The deepest SQL a formula can make, per character: long chains of date arithmetic, text and nesting. */
const MORE_EXTREMES = [
  `[Day]${' + 1'.repeat(248)}`,
  `[Day]${'+1'.repeat(497)}`,
  `[Day]${'-[Num]'.repeat(165)}`,
  `1+[Day]${'+1'.repeat(496)}`,
  `${'1+'.repeat(497)}[Day]`,
  `([Day]${'+1'.repeat(480)}) - date(1, 1, 1)`,
  `${'round('.repeat(31)}${'[Num]*'.repeat(80)}[Num]${', [Num])'.repeat(31)}`,
  `${'if([Flag], '.repeat(31)}[Day]${'+1'.repeat(150)}${', today())'.repeat(31)}`,
  `${'left('.repeat(31)}${'[Txt]&'.repeat(60)}[Txt]${', [Num])'.repeat(31)}`,
  `${'1&'.repeat(499)}1`,
  `[Flag]${'=[Flag]'.repeat(140)}`,
  `min(${Array(166).fill('[Day]').join(',')})`,
  `len(${Array(166).fill('[Txt]').join('&')})`,
  'date(year(today()) + 7973, 12, 31) + 1',
];

test('formulas built to make the deepest SQL read without failing, also in a time zone Postgres does not know', async () => {
  const m = await buildMixed(makeHarness);
  await m.h.pool.query("update core.accounts set time_zone = 'Nope/Zone' where id = $1", [m.ctx.accountId]);
  await readInFours(m, 'Y', MORE_EXTREMES);
}, 120_000);

/** Dates a date column can hold but the app cannot write: each reads as blank inside a formula. */
const PLANTED = ['infinity', '-infinity', '0044-03-15 BC', '20000-01-01'];

test('a stored date outside years 1 to 9999 reads as blank in every formula, directly, through a lookup and through a rollup', async () => {
  const c = await buildCalc(makeHarness);
  const { h, ctx, store } = c;
  const add = async (tableId: string, input: object) => (await addField(h.pool, ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const own = await createTable(h.pool, ctx, 'Planted');
  const kids = await createTable(h.pool, ctx, 'Kids');
  const day = await add(own.id, { name: 'Day', type: 'date' });
  const later = await add(own.id, { name: 'Later', type: 'date' });
  const kidDay = await add(kids.id, { name: 'Day', type: 'date' });
  const link = await add(kids.id, { name: 'Parent', type: 'link', config: { targetTableId: own.id } });
  const rollup = (name: string, fn: string) =>
    add(own.id, { name, type: 'rollup', config: { childTableId: kids.id, linkFieldId: link, fn, targetFieldId: kidDay } });
  await rollup('First', 'min');
  await rollup('Last', 'max');
  await add(kids.id, { name: 'P day', type: 'lookup', config: { linkFieldId: link, targetFieldId: day } });
  const uses = (name: string) => [`${name} + 1`, `${name} - 1`, `1 + ${name}`, `${name} - [Later]`, `text(${name})`,
    `min(${name}, today())`, `year(${name})`, `${name} < today()`];
  const ownFormulas = [...uses('[Day]'), ...uses('[First]'), ...uses('[Last]')];
  const kidFormulas = uses('[P day]').filter((t) => !t.includes('[Later]'));
  const formula = async (tableId: string, expression: string, i: number) =>
    add(tableId, { name: `F${i}`, type: 'formula', config: { expression } });
  const ownIds = new Map<string, string>();
  for (const [i, t] of ownFormulas.entries()) ownIds.set(await formula(own.id, t, i), t);
  const kidIds = new Map<string, string>();
  for (const [i, t] of kidFormulas.entries()) kidIds.set(await formula(kids.id, t, i), t);
  const parentTable = (await getTable(h.pool, own.id))!;
  const kidTable = (await getTable(h.pool, kids.id))!;

  // One record per planted value, with a child holding the same value; one ordinary record of each to show the formulas read.
  const plant = async (table: TableDef, fieldId: string, rec: RecordDto, value: string) => {
    await h.pool.query(`update ${qualified(ctx.accountId, table.id)} set ${quoteIdent(columnName(fieldId))} = $1::date where id = $2`, [value, rec.id]);
  };
  const plantedParents: string[] = [];
  const plantedKids: string[] = [];
  for (const value of PLANTED) {
    const p = await store.create(ctx, parentTable, { [later]: '2026-01-01' });
    const k = await store.create(ctx, kidTable, { [link]: p.id });
    await plant(parentTable, day, p, value);
    await plant(kidTable, kidDay, k, value);
    plantedParents.push(p.id);
    plantedKids.push(k.id);
  }
  const ordinary = await store.create(ctx, parentTable, { [day]: '2026-03-01', [later]: '2026-01-01' });
  await store.create(ctx, kidTable, { [kidDay]: '2026-03-01', [link]: ordinary.id });
  // A planted value in Later only blanks the formulas that use Later.
  const laterOnly = await store.create(ctx, parentTable, { [day]: '2026-03-01', [later]: '2026-01-01' });
  await plant(parentTable, later, laterOnly, 'infinity');

  const check = async (table: TableDef, formulas: Map<string, string>, planted: string[]) => {
    const all = (await store.list(ctx, table, { limit: 200 })).items;
    for (const r of all) {
      const got = await store.get(ctx, table, r.id);
      for (const [id, text] of formulas) {
        expect(Object.keys(got.values), text).toContain(id);
        if (r.id === laterOnly.id) {
          if (text.includes('[Later]')) expect(got.values[id], `${text} with Later planted`).toBeNull();
        } else if (planted.includes(r.id)) {
          // min skips blanks, so a planted date leaves today's date; everything else is blank.
          if (text.startsWith('min(')) expect(got.values[id], `${text} on a planted date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          else expect(got.values[id], `${text} on a planted date`).toBeNull();
        } else {
          expect(got.values[id], `${text} on an ordinary date`).not.toBeNull();
        }
      }
    }
    for (const id of formulas.keys()) {
      for (const dir of ['asc', 'desc'] as const) {
        expect((await store.list(ctx, table, { limit: 200, sort: id, dir })).items).toHaveLength(all.length);
        expect((await pageAll(store, ctx, table, { limit: 2, sort: id, dir })).flat()).toHaveLength(all.length);
      }
    }
  };
  await check(parentTable, ownIds, plantedParents);
  await check(kidTable, kidIds, plantedKids);
}, 120_000);

test('text of characters outside the basic plane, and letters that grow in capitals, is cut at 10,000 characters', async () => {
  const c = await buildCalc(makeHarness);
  const chars = (v: unknown) => [...(v as string)].length;
  for (const txt of ['ß'.repeat(6000), 'ß😀'.repeat(3300)]) {
    const got = await c.values(['[Txt] & [Txt]', 'upper([Txt])', 'upper([Txt] & [Txt])', 'len([Txt] & [Txt])'], { txt });
    expect(chars(got['[Txt] & [Txt]'])).toBe(10000);
    expect(chars(got['upper([Txt] & [Txt])'])).toBe(10000);
    expect(chars(got['upper([Txt])'])).toBeLessThanOrEqual(10000);
    expect(got['len([Txt] & [Txt])']).toBe(10000);
  }
});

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

// ---------------------------------------------------------------------------------------------------------------
// A table's formulas together, and a read's

const TOO_LARGE = "This table's formulas are too large together. Shorten a formula or remove one.";
const plusOnes = (nodes: number) => `1${'+1'.repeat((nodes - 1) / 2)}`;

interface Planted { c: Awaited<ReturnType<typeof buildCalc>>; table: TableDef; num: string; txt: string }

/** A table with N (number) and Txt (text) and three records, N 1 to 3. */
async function plantedTable(name = 'Big'): Promise<Planted> {
  const c = await buildCalc(makeHarness);
  const t = await createTable(c.h.pool, c.ctx, name);
  const num = (await addField(c.h.pool, c.ctx, t.id, { name: 'N', type: 'number' })).id;
  const txt = (await addField(c.h.pool, c.ctx, t.id, { name: 'Txt', type: 'text' })).id;
  const table = (await getTable(c.h.pool, t.id))!;
  for (let i = 1; i <= 3; i++) await c.store.create(c.ctx, table, { [num]: i, [txt]: `r${i}` });
  return { c, table, num, txt };
}

/** Puts `count` formulas of this text straight into the table's design, as only a damaged or old design could hold them. */
async function plant(pl: Planted, text: string, count: number, prefix = 'P'): Promise<TableDef> {
  const { c, table } = pl;
  const checked = checkFormula(text, { fields: table.fields.filter((f) => f.type !== 'formula'), tables: new Map(), selfId: null });
  if (!checked.ok) throw new Error(checked.error.message);
  const base = Math.max(...table.fields.map((f) => f.position)) + 1;
  for (let i = 0; i < count; i++) {
    await c.h.pool.query(
      `insert into core.fields (id, table_id, name, type, required, position, options, config)
       values ($1, $2, $3, 'formula', false, $4, null, $5::jsonb)`,
      [randomUUID(), table.id, `${prefix}${i}`, base + i, JSON.stringify({ kind: 'formula', ast: checked.ast, resultType: checked.resultType })]);
  }
  pl.table = (await getTable(c.h.pool, table.id))!;
  return pl.table;
}

const formulaIds = (t: TableDef) => [...t.fields].sort((a, b) => a.position - b.position).filter((f) => f.type === 'formula').map((f) => f.id);

/** The formulas a record carries are the first ones in position order, at least one of them and not all. */
function expectFirstFormulasOnly(t: TableDef, r: RecordDto): number {
  const ids = formulaIds(t);
  const shown = ids.filter((id) => Object.hasOwn(r.values, id));
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(ids.length);
  expect(shown).toEqual(ids.slice(0, shown.length));
  return shown.length;
}

/** Lists, lists sorted by a plain field, creates and reads back, gets: every way must succeed with the same formulas readable. */
async function readsPastTheGuard(pl: Planted): Promise<number> {
  const { c, table, num, txt } = pl;
  const listed = await c.store.list(c.ctx, table, {});
  expect(listed.items).toHaveLength(3);
  const shown = expectFirstFormulasOnly(table, listed.items[0]!);
  const sorted = await c.store.list(c.ctx, table, { sort: num, dir: 'desc' });
  expect(sorted.items.map((r) => r.values[num])).toEqual([3, 2, 1]);
  const made = await c.store.create(c.ctx, table, { [num]: 4, [txt]: 'new' });
  expect(expectFirstFormulasOnly(table, made)).toBe(shown);
  const got = await c.store.get(c.ctx, table, made.id);
  expect(got.values[num]).toBe(4);
  expect(expectFirstFormulasOnly(table, got)).toBe(shown);
  const firstFormula = formulaIds(table)[0]!;
  await c.store.list(c.ctx, table, { sort: firstFormula });
  await expect(c.store.list(c.ctx, table, { sort: formulaIds(table).at(-1)! })).rejects.toMatchObject({ message: "Can't sort by that field" });
  return shown;
}

test('a formula that would take its table past 5,000 parts is refused on add and on change; a smaller one and a delete are not', async () => {
  const pl = await plantedTable();
  const { c } = pl;
  await plant(pl, plusOnes(999), 5);                                   // 4,995 parts
  const refused = { code: 'invalid', fields: { expression: TOO_LARGE } };
  const small = await addField(c.h.pool, c.ctx, pl.table.id, { name: 'Small', type: 'formula', config: { expression: '1+1' } });
  await expect(addField(c.h.pool, c.ctx, pl.table.id, { name: 'More', type: 'formula', config: { expression: '1+1' } }))
    .rejects.toMatchObject(refused);
  await updateField(c.h.pool, c.ctx, small.id, { config: { expression: plusOnes(5) } });   // exactly 5,000
  await expect(updateField(c.h.pool, c.ctx, small.id, { config: { expression: plusOnes(7) } })).rejects.toMatchObject(refused);

  await plant(pl, plusOnes(999), 1, 'Q');                              // 6,000 parts: over, as only a planted design can be
  const big = pl.table.fields.find((f) => f.name === 'P0')!;
  await expect(addField(c.h.pool, c.ctx, pl.table.id, { name: 'More', type: 'formula', config: { expression: '1' } }))
    .rejects.toMatchObject(refused);
  await expect(updateField(c.h.pool, c.ctx, small.id, { config: { expression: plusOnes(7) } })).rejects.toMatchObject(refused);
  await updateField(c.h.pool, c.ctx, big.id, { config: { expression: plusOnes(999) } });
  await updateField(c.h.pool, c.ctx, big.id, { config: { expression: '[N] * 2' } });
  await deleteField(c.h.pool, c.ctx, small.id);
  expect((await getTable(c.h.pool, pl.table.id))!.fields.some((f) => f.id === small.id)).toBe(false);
});

test('a table planted with 199 formulas of text literals reads, sorts, creates and gets, with the formulas past the guard left out', async () => {
  const started = performance.now();
  const pl = await plantedTable();
  await plant(pl, Array(333).fill('""').join('&'), 199);
  const shown = await readsPastTheGuard(pl);
  // Each binds 333 values, so at most 30 could fit in 10,000; the SQL they make runs out first.
  expect(shown).toBeLessThanOrEqual(30);
  expect(performance.now() - started).toBeLessThan(15_000);
}, 60_000);

test('a table planted with 60 formulas of 1,000 characters of arithmetic reads, sorts, creates and gets, with the formulas past the guard left out', async () => {
  const started = performance.now();
  const pl = await plantedTable();
  await plant(pl, `[N]${'+1'.repeat(498)}`, 60);
  const shown = await readsPastTheGuard(pl);
  expect(shown).toBeGreaterThanOrEqual(5);
  expect(shown).toBeLessThan(20);
  expect(performance.now() - started).toBeLessThan(15_000);
}, 60_000);

test('lookups, a rollup and record names over a planted oversized table read without error, those past the guard left out', async () => {
  const pl = await plantedTable();
  const { c } = pl;
  const add = async (tableId: string, input: object) => (await addField(c.h.pool, c.ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const totals = await createTable(c.h.pool, c.ctx, 'Totals');
  const totalName = await add(totals.id, { name: 'Name', type: 'text' });
  const kids = await createTable(c.h.pool, c.ctx, 'Kids');
  const kidName = await add(kids.id, { name: 'Name', type: 'text' });
  const toTotals = await add(pl.table.id, { name: 'Total', type: 'link', config: { targetTableId: totals.id } });
  const toBig = await add(kids.id, { name: 'Big', type: 'link', config: { targetTableId: pl.table.id } });
  const big = await plant(pl, `[N]${'+1'.repeat(498)}`, 60);
  const formulas = formulaIds(big);
  await setLabelField(c.h.pool, c.ctx, big.id, formulas[0]!);
  const lookups: string[] = [];
  for (let i = 0; i < 20; i++) {
    lookups.push(await add(kids.id, { name: `L${i}`, type: 'lookup', config: { linkFieldId: toBig, targetFieldId: formulas[i % 2 ? 59 : 0] } }));
  }
  const sum = await add(totals.id, { name: 'Sum', type: 'rollup', config: { childTableId: big.id, linkFieldId: toTotals, fn: 'sum', targetFieldId: formulas[59] } });
  const totalsTable = (await getTable(c.h.pool, totals.id))!;
  const kidsTable = (await getTable(c.h.pool, kids.id))!;
  const bigTable = (await getTable(c.h.pool, big.id))!;
  const t1 = await c.store.create(c.ctx, totalsTable, { [totalName]: 'All' });
  const rows = (await c.store.list(c.ctx, bigTable, {})).items;
  for (const r of rows) await c.store.update(c.ctx, bigTable, r.id, r.version, { [toTotals]: t1.id });
  const k = await c.store.create(c.ctx, kidsTable, { [kidName]: 'Kid', [toBig]: rows[0]!.id });

  // Each lookup works its formula out again: the first ones fit, the rest are left out, in position order.
  const kid = await c.store.get(c.ctx, kidsTable, k.id);
  const shown = lookups.filter((id) => Object.hasOwn(kid.values, id));
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(lookups.length);
  expect(shown).toEqual(lookups.slice(0, shown.length));
  expect(kid.values[lookups[0]!]).toBe(1 + 498);
  expect(kid.values[toBig]).toEqual({ id: rows[0]!.id, label: '499' });
  await c.store.list(c.ctx, kidsTable, { sort: kidName });
  await c.store.list(c.ctx, kidsTable, { sort: toBig });
  await c.store.list(c.ctx, kidsTable, { search: '4' });

  const total = await c.store.get(c.ctx, totalsTable, t1.id);
  expect(total.values[sum]).toBe(499 + 500 + 501);
  await c.store.list(c.ctx, totalsTable, { sort: sum });
});

test('the guard leaves formulas out in position order once the budget is spent, and everything built on them', async () => {
  const pl = await plantedTable();
  const { c } = pl;
  const add = async (name: string, expression: string) =>
    (await addField(c.h.pool, c.ctx, pl.table.id, { name, type: 'formula', config: { expression } })).id;
  const a = await add('A', '[Txt] & "a" & "b"');          // two bound values
  const b = await add('B', '[A] & "c"');                  // one
  const d = await add('D', 'text(today()) & "d"');        // two: the time zone and "d"
  const e = await add('E', '[N] + 1');                    // none
  const kids = await createTable(c.h.pool, c.ctx, 'Kids');
  const toBig = (await addField(c.h.pool, c.ctx, kids.id, { name: 'Big', type: 'link', config: { targetTableId: pl.table.id } })).id;
  const la = (await addField(c.h.pool, c.ctx, kids.id, { name: 'LA', type: 'lookup', config: { linkFieldId: toBig, targetFieldId: e } })).id;
  const table = (await getTable(c.h.pool, pl.table.id))!;
  const kidsTable = (await getTable(c.h.pool, kids.id))!;
  const readWith = async (t: TableDef, budget: { boundValues: number; sqlLength: number }) => {
    const store = new RecordStore(c.h.pool, authorize, { formulas: budget, boundValues: 65_535 });
    const listed = await store.list(c.ctx, t, { sort: t.fields.find((f) => f.type !== 'formula' && f.type !== 'lookup')!.id });
    const one = await store.get(c.ctx, t, listed.items[0]!.id);
    expect(Object.keys(one.values)).toEqual(Object.keys(listed.items[0]!.values));
    return { listed, one, store };
  };
  const has = (r: RecordDto) => [a, b, d, e].map((id) => Object.hasOwn(r.values, id));

  expect(has((await readWith(table, { boundValues: 5, sqlLength: 1e9 })).one)).toEqual([true, true, true, true]);
  // Four values: A and B fit; D would make six, so D is out and so is E, which binds none.
  const four = await readWith(table, { boundValues: 4, sqlLength: 1e9 });
  expect(has(four.one)).toEqual([true, true, false, false]);
  expect(four.one.values[b]).toBe('r1abc');
  await expect(four.store.list(c.ctx, table, { sort: d })).rejects.toMatchObject({ message: "Can't sort by that field" });
  // Two values: A fits; B needs one more, so B is out and everything after it.
  expect(has((await readWith(table, { boundValues: 2, sqlLength: 1e9 })).one)).toEqual([true, false, false, false]);
  // No room at all: no formula, and the read still succeeds.
  expect(has((await readWith(table, { boundValues: 0, sqlLength: 1e9 })).one)).toEqual([false, false, false, false]);
  expect(has((await readWith(table, { boundValues: 1e9, sqlLength: 1 })).one)).toEqual([false, false, false, false]);

  // A lookup of a formula the guard leaves out is left out too; the link itself still reads.
  await c.store.create(c.ctx, kidsTable, { [toBig]: four.listed.items[0]!.id });
  const kid = (await readWith(kidsTable, { boundValues: 1e9, sqlLength: 1 })).one;
  expect(Object.hasOwn(kid.values, la)).toBe(false);
  expect(Object.hasOwn(kid.values, toBig)).toBe(true);
});

test('a statement that would bind more values than allowed is never sent: the read answers that the app is changing', async () => {
  const pl = await plantedTable();
  const { c } = pl;
  const f = (await addField(c.h.pool, c.ctx, pl.table.id, { name: 'Many', type: 'formula',
    config: { expression: Array(12).fill('"x"').join(' & ') } })).id;
  const table = (await getTable(c.h.pool, pl.table.id))!;
  const tight = new RecordStore(c.h.pool, authorize, { formulas: { boundValues: 1e9, sqlLength: 1e9 }, boundValues: 10 });
  const changing = { code: 'conflict', message: 'Someone else is changing this app. Try again.' };
  const before = (await c.store.list(c.ctx, table, {})).items;
  expect(before[0]!.values[f]).toBe('x'.repeat(12));
  await expect(tight.list(c.ctx, table, {})).rejects.toMatchObject(changing);
  await expect(tight.get(c.ctx, table, before[0]!.id)).rejects.toMatchObject(changing);
  await expect(tight.create(c.ctx, table, { [pl.num]: 9 })).rejects.toMatchObject(changing);
  await expect(tight.update(c.ctx, table, before[0]!.id, before[0]!.version, { [pl.num]: 9 })).rejects.toMatchObject(changing);
  const after = (await c.store.list(c.ctx, table, {})).items;
  expect(after.map((r) => [r.id, r.version, r.values[pl.num]])).toEqual(before.map((r) => [r.id, r.version, r.values[pl.num]]));
  // The same table reads under the ordinary limits, and a plain table reads under the tight one.
  const plain = await createTable(c.h.pool, c.ctx, 'Plain');
  await addField(c.h.pool, c.ctx, plain.id, { name: 'Name', type: 'text' });
  expect((await tight.list(c.ctx, (await getTable(c.h.pool, plain.id))!, {})).items).toEqual([]);
});

test('a planted sum or average over a date field or a date formula is left out, and the read succeeds', async () => {
  const pl = await plantedTable();
  const { c } = pl;
  const add = async (tableId: string, input: object) => (await addField(c.h.pool, c.ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const totals = await createTable(c.h.pool, c.ctx, 'Totals');
  await add(totals.id, { name: 'Name', type: 'text' });
  const day = await add(pl.table.id, { name: 'Day', type: 'date' });
  const later = await add(pl.table.id, { name: 'Later', type: 'formula', config: { expression: '[Day] + 1' } });
  const link = await add(pl.table.id, { name: 'Total', type: 'link', config: { targetTableId: totals.id } });
  const count = await add(totals.id, { name: 'Count', type: 'rollup', config: { childTableId: pl.table.id, linkFieldId: link, fn: 'count', targetFieldId: null } });
  const latest = await add(totals.id, { name: 'Latest', type: 'rollup', config: { childTableId: pl.table.id, linkFieldId: link, fn: 'max', targetFieldId: later } });
  const planted: string[] = [];
  for (const [i, [fn, target]] of ([['sum', day], ['avg', day], ['sum', later], ['avg', later]] as const).entries()) {
    const id = randomUUID();
    planted.push(id);
    await c.h.pool.query(
      `insert into core.fields (id, table_id, name, type, required, position, options, config)
       values ($1, $2, $3, 'rollup', false, $4, null, $5::jsonb)`,
      [id, totals.id, `Planted ${i}`, 50 + i, JSON.stringify({ kind: 'rollup', childTableId: pl.table.id, linkFieldId: link, fn, targetFieldId: target })]);
  }
  const totalsTable = (await getTable(c.h.pool, totals.id))!;
  const big = (await getTable(c.h.pool, pl.table.id))!;
  const t = await c.store.create(c.ctx, totalsTable, {});
  const rows = (await c.store.list(c.ctx, big, {})).items;
  for (const r of rows) await c.store.update(c.ctx, big, r.id, r.version, { [day]: '2026-03-01', [link]: t.id });
  const read = await c.store.get(c.ctx, totalsTable, t.id);
  expect(read.values[count]).toBe(3);
  expect(read.values[latest]).toBe('2026-03-02');
  for (const id of planted) expect(Object.hasOwn(read.values, id)).toBe(false);
  expect((await c.store.list(c.ctx, totalsTable, { sort: latest })).items).toHaveLength(1);
  for (const id of planted) {
    await expect(c.store.list(c.ctx, totalsTable, { sort: id })).rejects.toMatchObject({ message: "Can't sort by that field" });
  }
});
