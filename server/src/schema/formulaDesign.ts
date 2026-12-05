// Whether each field of an app works with the app's design as given, so a change to a formula can be judged by the
// design it would leave behind: every field is worked out again against the changed design, not taken from what it
// stored when it was added.
import type { FieldDef, FormulaType, TableDef } from '@shortline/shared';
import {
  FORMULA_LIMITS, fieldFormulaType, formulaRefs, isSimpleFormula, lookupTargetProblem, readFormulaConfig, rollupTargetProblem,
  typeStoredFormula,
} from '@shortline/shared/formula';

/** Whether a field works, and the kind of value it gives a formula ('link' for a link; null when it gives none). */
export interface FieldState { ok: boolean; type: FormulaType | 'link' | null }

const BROKEN: FieldState = { ok: false, type: null };

/**
 * Every field of these tables, by id: plain and link fields work; a formula works when its stored settings pass the
 * shape check, its tree types to the kind it stores, its chain is at most 8 long and every field it uses works; a
 * lookup works when its link and target exist and the target is a plain field or a working simple formula; a rollup
 * works when its child table, link and target fit its function, a formula target working and simple. So a formula
 * that stops working takes every formula, lookup and rollup built on it with it. Each field is worked out once, and a
 * field met again while it is being worked out is in a loop and does not work.
 */
export function fieldStates(tables: readonly TableDef[]): Map<string, FieldState> {
  const byTable = new Map(tables.map((t) => [t.id, t]));
  const states = new Map<string, FieldState>();
  // How many formulas long the longest chain from each working formula is; a formula using none is 1.
  const chains = new Map<string, number>();

  const stateOf = (field: FieldDef, table: TableDef): FieldState => {
    const known = states.get(field.id);
    if (known) return known;
    states.set(field.id, BROKEN);
    const state = work(field, table);
    states.set(field.id, state);
    return state;
  };
  const stateById = (id: string | null | undefined, table: TableDef | undefined): FieldState => {
    const field = id ? table?.fields.find((f) => f.id === id) : undefined;
    return field && table ? stateOf(field, table) : BROKEN;
  };

  const work = (field: FieldDef, table: TableDef): FieldState => {
    const scope = { fields: table.fields, tables: byTable };
    switch (field.type) {
      case 'formula': {
        const stored = readFormulaConfig(field.config);
        if (!stored) return BROKEN;
        let longest = 0;
        for (const id of formulaRefs(stored.ast)) {
          if (!stateById(id, table).ok) return BROKEN;
          longest = Math.max(longest, chains.get(id) ?? 0);
        }
        if (longest + 1 > FORMULA_LIMITS.maxChain) return BROKEN;
        const byId = new Map(table.fields.map((f) => [f.id, f]));
        const typed = typeStoredFormula(stored.ast, (id) => {
          const used = byId.get(id);
          return used ? fieldFormulaType(used, scope) : null;
        });
        if (typed?.type !== stored.resultType) return BROKEN;
        chains.set(field.id, longest + 1);
        return { ok: true, type: stored.resultType };
      }
      case 'lookup': {
        const c = field.config;
        if (c?.kind !== 'lookup') return BROKEN;
        const link = table.fields.find((f) => f.id === c.linkFieldId);
        if (link?.type !== 'link' || link.config?.kind !== 'link') return BROKEN;
        const target = byTable.get(link.config.targetTableId);
        const targetField = target?.fields.find((f) => f.id === c.targetFieldId);
        if (!target || !targetField || lookupTargetProblem(targetField, target.fields) !== null) return BROKEN;
        const shown = stateOf(targetField, target);
        return shown.ok ? { ok: true, type: shown.type } : BROKEN;
      }
      case 'rollup': {
        const c = field.config;
        if (c?.kind !== 'rollup') return BROKEN;
        const child = byTable.get(c.childTableId);
        const link = child?.fields.find((f) => f.id === c.linkFieldId);
        if (!child || link?.type !== 'link' || link.config?.kind !== 'link' || link.config.targetTableId !== table.id) return BROKEN;
        if (c.fn === 'count') return c.targetFieldId === null ? { ok: true, type: 'number' } : BROKEN;
        const target = child.fields.find((f) => f.id === c.targetFieldId);
        if (!target || rollupTargetProblem(c.fn, target, child.fields) !== null) return BROKEN;
        const totalled = stateOf(target, child);
        if (!totalled.ok) return BROKEN;
        return { ok: true, type: c.fn === 'min' || c.fn === 'max' ? totalled.type : 'number' };
      }
      default:
        return { ok: true, type: fieldFormulaType(field, scope) };
    }
  };

  for (const t of tables) for (const f of t.fields) stateOf(f, t);
  return states;
}

const collator = new Intl.Collator('en-US');

/**
 * What a change to one formula would stop working: every other field that works before and, after, does not or (a
 * formula) gives another kind; and every table whose record name is a formula that is simple before and not after.
 * Entries are '<Table>.<Field>' and '<Table> record name', ordered by table name ignoring case, table id, then each
 * table's fields by position and its record name last.
 */
export function brokenDependents(before: readonly TableDef[], after: readonly TableDef[], changedFieldId: string): string[] {
  const was = fieldStates(before);
  const now = fieldStates(after);
  const beforeById = new Map(before.map((t) => [t.id, t]));
  const ordered = [...after].sort((x, y) =>
    collator.compare(x.name.toLowerCase(), y.name.toLowerCase()) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const entries: string[] = [];
  for (const table of ordered) {
    const fields = [...table.fields].sort((x, y) => x.position - y.position || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    for (const f of fields) {
      if (f.id === changedFieldId || !was.get(f.id)?.ok) continue;
      const state = now.get(f.id);
      if (!state?.ok || (f.type === 'formula' && state.type !== was.get(f.id)!.type)) entries.push(`${table.name}.${f.name}`);
    }
    const old = beforeById.get(table.id);
    if (old && namedBySimpleFormula(old) && !namedBySimpleFormula(table)) entries.push(`${table.name} record name`);
  }
  return entries;
}

/** True when the table's records are named by a formula and that formula is simple. */
function namedBySimpleFormula(table: TableDef): boolean {
  const named = table.fields.find((f) => f.id === table.labelFieldId);
  return named?.type === 'formula' && isSimpleFormula(named, table.fields);
}
