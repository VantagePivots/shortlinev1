import type { FieldDef, FormulaConfig, FormulaType, RecordDto, TableDef } from '@shortline/shared';
import { addField, createTable, getTable, setLabelField } from '../src/schema/service.js';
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
  for (const [i, text] of MORE_EXTREMES.entries()) {
    expect(text.length).toBeLessThanOrEqual(1000);
    await addFormula(m, m.parent.id, `Y${i}`, text);
  }
  await m.h.pool.query("update core.accounts set time_zone = 'Nope/Zone' where id = $1", [m.ctx.accountId]);
  const { parent } = await m.tables();
  await readEveryWay(m, parent, parent.fields.filter((f) => f.type === 'formula'));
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
