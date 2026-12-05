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
