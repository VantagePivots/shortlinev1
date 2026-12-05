// How a table's records are read: the select list, the record label, and the link labels, lookups and rollups that
// read from other tables. Each related table is read under the caller's own `view` decision on it, so a hidden field
// or a record outside its filter never shows through a link.
import type { CellValue, FieldDef, LinkConfig, PlainFieldType, RecordDto, TableDef } from '@shortline/shared';
import type { Decision } from '../access/authorize.js';
import { isPlainType } from '../schema/fieldTypes.js';
import { columnName, labelAlias, qualified, quoteIdent } from '../tenant/names.js';
import type { Params } from './params.js';

export type SortCast = 'text' | 'numeric' | 'date' | 'boolean';
export interface RelatedTable { table: TableDef; decision: Decision }   // the caller's 'view' decision on that table
export type Related = ReadonlyMap<string, RelatedTable>;                // keyed by table id

/** What a field's raw value turns into: a number, a link, or the text or boolean Postgres returns (dates as 'YYYY-MM-DD'). */
type ReadAs = 'number' | 'link' | 'as-is';

export interface ReadPlan {
  fields: FieldDef[];                                       // fields this caller may read, position order
  select: string;                                           // select list over alias r
  label: string;                                            // this table's label expression over alias r
  sort(fieldId: string): SortKey | null;                    // null for a field the caller cannot read
  readAs: ReadonlyMap<string, ReadAs>;                      // keyed by field id, one entry per readable field
}

export interface SortKey { sql: string; cast: SortCast }

const SORT_CAST: Record<PlainFieldType, SortCast> = {
  text: 'text', number: 'numeric', date: 'date', checkbox: 'boolean', choice: 'text',
};

const col = (fieldId: string): string => quoteIdent(columnName(fieldId));

/** Aggregate function names come from these literals only, never from stored settings. */
const MIN_MAX = { min: 'min', max: 'max' } as const;

const linkTarget = (f: FieldDef | undefined): string | null =>
  f?.type === 'link' && f.config?.kind === 'link' ? (f.config as LinkConfig).targetTableId : null;

/** Link targets and rollup child tables, sorted and unique. May include the table itself. */
export function relatedTableIds(table: TableDef): string[] {
  const ids = new Set<string>();
  for (const f of table.fields) {
    if (f.config?.kind === 'link') ids.add(f.config.targetTableId);
    else if (f.config?.kind === 'rollup') ids.add(f.config.childTableId);
  }
  return [...ids].sort();
}

/** The field a record is named by: the one the table's designer chose, if it is still a plain field of the table; otherwise the first by position whose type is plain. */
export function labelField(table: TableDef): FieldDef | null {
  const chosen = table.labelFieldId === null ? undefined : table.fields.find((f) => f.id === table.labelFieldId);
  if (chosen && isPlainType(chosen.type)) return chosen;
  return table.fields.find((f) => isPlainType(f.type)) ?? null;
}

function labelText(alias: string, f: FieldDef): string {
  const c = `${alias}.${col(f.id)}`;
  switch (f.type) {
    case 'number': return `trim_scale(${c})::text`;
    case 'date': return `${c}::text`;
    case 'checkbox': return `case when ${c} then 'Yes' else 'No' end`;
    default: return c;
  }
}

export function labelExpr(alias: string, table: TableDef, decision: Decision): string {
  const fallback = `'Record ' || ${alias}.id::text`;
  const l = labelField(table);
  if (!l || decision.hiddenFieldIds.has(l.id)) return `(${fallback})`;
  return `coalesce(nullif(btrim(${labelText(alias, l)}), ''), ${fallback})`;
}

/** A related table the caller may view, or null. */
function viewable(related: Related, tableId: string | null): RelatedTable | null {
  const r = tableId === null ? undefined : related.get(tableId);
  return r && r.decision.allowed ? r : null;
}

const readableIn = (r: RelatedTable, fieldId: string | null): FieldDef | null => {
  const f = fieldId === null ? undefined : r.table.fields.find((x) => x.id === fieldId);
  return f && !r.decision.hiddenFieldIds.has(f.id) ? f : null;
};

export function buildReadPlan(accountId: string, table: TableDef, decision: Decision, related: Related, p: Params): ReadPlan {
  const filter = (d: Decision): string => (d.recordFilter ? ` and ${p.fragment(d.recordFilter)}` : '');
  const visible = (f: FieldDef | undefined): f is FieldDef => f !== undefined && !decision.hiddenFieldIds.has(f.id);

  const fields: FieldDef[] = [];
  const readAs = new Map<string, ReadAs>();
  const sorts = new Map<string, SortKey>();
  const select = ['r.id::text as id', 'r.version', 'r.created_at', 'r.updated_at', `${labelExpr('r', table, decision)} as _label`];

  for (const f of table.fields) {
    if (!visible(f)) continue;
    const c = col(f.id);
    const config = f.config;

    if (isPlainType(f.type)) {
      select.push(f.type === 'date' ? `r.${c}::text as ${c}` : `r.${c}`);
      readAs.set(f.id, f.type === 'number' ? 'number' : 'as-is');
      sorts.set(f.id, { sql: `r.${c}`, cast: SORT_CAST[f.type] });
    } else if (f.type === 'link' && config?.kind === 'link') {
      const target = viewable(related, config.targetTableId);
      const label = target
        ? `coalesce((select ${labelExpr('t', target.table, target.decision)} from ${qualified(accountId, target.table.id)} as t`
          + ` where t.id = r.${c}${filter(target.decision)}), 'Record ' || r.${c}::text)`
        : `'Record ' || r.${c}::text`;
      const shownLabel = `case when r.${c} is null then null else ${label} end`;
      select.push(`r.${c}::text as ${c}`, `${shownLabel} as ${quoteIdent(labelAlias(f.id))}`);
      readAs.set(f.id, 'link');
      sorts.set(f.id, { sql: shownLabel, cast: 'text' });
    } else if (f.type === 'lookup' && config?.kind === 'lookup') {
      const link = table.fields.find((x) => x.id === config.linkFieldId);
      if (!visible(link)) continue;
      const target = viewable(related, linkTarget(link));
      const shown = target ? readableIn(target, config.targetFieldId) : null;
      if (!target || !shown || !isPlainType(shown.type)) continue;
      const from = ` from ${qualified(accountId, target.table.id)} as t where t.id = r.${col(link.id)}${filter(target.decision)})`;
      const value = `t.${col(shown.id)}`;
      select.push(`(select ${shown.type === 'date' ? `${value}::text` : value}${from} as ${c}`);
      readAs.set(f.id, shown.type === 'number' ? 'number' : 'as-is');
      sorts.set(f.id, { sql: `(select ${value}${from}`, cast: SORT_CAST[shown.type] });
    } else if (f.type === 'rollup' && config?.kind === 'rollup') {
      const child = viewable(related, config.childTableId);
      const link = child ? readableIn(child, config.linkFieldId) : null;
      if (!child || !link || linkTarget(link) !== table.id) continue;
      let agg: string;
      let isDate = false;
      if (config.fn === 'count') {
        agg = 'count(*)::numeric';
      } else {
        const t = readableIn(child, config.targetFieldId);
        if (!t || (t.type !== 'number' && t.type !== 'date')) continue;
        const tc = `c.${col(t.id)}`;
        if (config.fn === 'sum') agg = `coalesce(sum(${tc}), 0)`;
        else if (config.fn === 'avg') agg = `round(avg(${tc}), 6)`;
        else if (config.fn === 'min' || config.fn === 'max') {
          agg = `${MIN_MAX[config.fn]}(${tc})`;
          isDate = t.type === 'date';
        } else continue;
      }
      const from = ` from ${qualified(accountId, child.table.id)} as c where c.${col(link.id)} = r.id${filter(child.decision)})`;
      select.push(`(select ${isDate ? `${agg}::text` : agg}${from} as ${c}`);
      readAs.set(f.id, isDate ? 'as-is' : 'number');
      sorts.set(f.id, { sql: `(select ${agg}${from}`, cast: isDate ? 'date' : 'numeric' });
    } else {
      continue;
    }
    fields.push(f);
  }

  return {
    fields,
    select: select.join(', '),
    label: labelExpr('r', table, decision),
    readAs,
    sort: (fieldId: string) => sorts.get(fieldId) ?? null,
  };
}

export function rowToDto(plan: ReadPlan, row: Record<string, unknown>): RecordDto {
  const values: Record<string, CellValue> = {};
  for (const f of plan.fields) {
    const raw = row[columnName(f.id)];
    const as = plan.readAs.get(f.id) ?? 'as-is';
    if (raw === null || raw === undefined) values[f.id] = null;
    else if (as === 'number') values[f.id] = Number(raw);
    else if (as === 'link') values[f.id] = { id: String(raw), label: String(row[labelAlias(f.id)]) };
    else values[f.id] = raw as string | boolean;
  }
  return {
    id: row.id as string,
    version: row.version as number,
    values,
    label: row._label as string,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}
