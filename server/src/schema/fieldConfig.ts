// Settings of link, lookup and rollup fields. Ids arriving in a request body are checked for shape before any query
// uses them, and a table or field outside the caller's app gets the same message as a missing one.
import type { AutoNumberConfig, FieldConfig, FieldDef, FieldType, FormulaConfig, FormulaType, RollupFn, TableDef } from '@tabulary/shared';
import { checkAutoNumberSettings } from '@tabulary/shared/autonumber';
import {
  checkFormula, fieldFormulaType, formulaErrorText, formulaLengthProblem, isSimpleFormula, lookupTargetProblem, readFormulaConfig,
  rollupTargetProblem, typeStoredFormula, type StoredFormula,
} from '@tabulary/shared/formula';
import { AppError } from '../errors.js';
import { isUuid, notFound } from '../lib/common.js';
import { isPlainType } from './fieldTypes.js';
import { getTables, type Queryable } from './load.js';

const ROLLUP_FNS: readonly RollupFn[] = ['count', 'sum', 'avg', 'min', 'max'];

/** Settings as they are stored: a formula keeps its tree and result kind, and its text is rebuilt whenever it is read. */
export type StoredConfig = Exclude<FieldConfig, FormulaConfig> | StoredFormula;

/**
 * An Automatic number's settings from a request body: the prefix, the digits and the number to start from, each checked
 * as a field message. Of these the field's own row keeps the first two; the third starts its counter (core.field_counters).
 */
export function checkAutoNumberConfig(raw: unknown): AutoNumberConfig {
  const checked = checkAutoNumberSettings(raw);
  if (!checked.ok) throw new AppError('invalid', 'Some fields need attention', checked.problems);
  return { kind: 'autonumber', ...checked.settings };
}

const invalid = (key: string, message: string) => new AppError('invalid', 'Some fields need attention', { [key]: message });

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A uuid in the lowercase form Postgres returns, or null for anything that is not one. */
function uuidOf(v: unknown): string | null {
  return isUuid(v) ? v.toLowerCase() : null;
}

/** The table a link field points at. Read without a lock: the caller re-checks after locking. */
async function linkTargetOf(q: Queryable, linkFieldId: string): Promise<string | null> {
  const { rows } = await q.query<{ target: string | null }>(
    `select config->>'targetTableId' as target from core.fields where id = $1 and type = 'link'`, [linkFieldId],
  );
  return rows[0]?.target ?? null;
}

/**
 * The core.tables rows a new field of this type touches, in the order they must be locked: the field's own table and
 * the table its settings name. Malformed ids are dropped.
 */
export async function tablesToLock(q: Queryable, tableId: string, type: FieldType, raw: unknown): Promise<string[]> {
  const ids: unknown[] = [tableId];
  const c = isObject(raw) ? raw : {};
  if (type === 'link') {
    ids.push(c.targetTableId);
  } else if (type === 'lookup') {
    const linkFieldId = uuidOf(c.linkFieldId);
    if (linkFieldId) ids.push(await linkTargetOf(q, linkFieldId));
  } else if (type === 'rollup') {
    ids.push(c.childTableId);
  }
  // A formula reads only its own table's fields, which the table's lock already holds steady.
  const valid = ids.map(uuidOf).filter((id): id is string => id !== null);
  return [...new Set(valid)].sort();
}

/** A table of this app with its fields, or null when the id is malformed, unknown or belongs elsewhere. */
async function appTable(q: Queryable, appId: string, id: unknown): Promise<TableDef | null> {
  const tableId = uuidOf(id);
  if (!tableId) return null;
  const table = (await getTables(q, [tableId])).get(tableId);
  return table && table.appId === appId ? table : null;
}

function fieldIn(table: TableDef, id: unknown): FieldDef | undefined {
  const fieldId = uuidOf(id);
  return fieldId ? table.fields.find((f) => f.id === fieldId) : undefined;
}

/**
 * The kind a simple formula works out to now, from its tree and the kinds of its plain fields, not from the result
 * kind stored with it; null when it works out to none. Each formula is typed once however often it is used: kinds are
 * kept by field id for this one call. A formula met again while it is being typed is in a loop and has no kind.
 */
function currentKind(formula: FieldDef, fields: readonly FieldDef[]): FormulaType | null {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const known = new Map<string, FormulaType | null>();
  const kindOf = (f: FieldDef): FormulaType | null => {
    if (f.type !== 'formula') {
      const kind = fieldFormulaType(f, { fields, tables: new Map() });
      return kind === 'link' ? null : kind;
    }
    if (known.has(f.id)) return known.get(f.id)!;
    known.set(f.id, null);
    const stored = readFormulaConfig(f.config);
    const kind = stored
      ? typeStoredFormula(stored.ast, (id) => {
        const used = byId.get(id);
        return used ? kindOf(used) : null;
      })?.type ?? null
      : null;
    known.set(f.id, kind);
    return kind;
  };
  return kindOf(formula);
}

/** The target as a rollup should judge it: a simple formula carries the kind it works out to now; one that works out to none is no target. */
function withCurrentKind(target: FieldDef | undefined, fields: readonly FieldDef[]): FieldDef | undefined {
  if (target?.type !== 'formula' || !isSimpleFormula(target, fields)) return target;
  const kind = currentKind(target, fields);
  return kind === null ? undefined : { ...target, config: { ...(target.config as FormulaConfig), resultType: kind } };
}

const linkTargetTableId = (f: FieldDef | undefined): string | null =>
  f?.type === 'link' && f.config?.kind === 'link' ? f.config.targetTableId : null;

/**
 * The text of a formula's settings from a request body, before anything is read or parsed: settings that are not an
 * object or hold no text, and text over the length limit, are refused as field messages.
 */
export function formulaTextOf(raw: unknown): string {
  const text = isObject(raw) ? raw.expression : undefined;
  if (typeof text !== 'string') throw invalid('expression', 'Write a formula');
  const tooLong = formulaLengthProblem(text);
  if (tooLong) throw invalid('expression', formulaErrorText(tooLong, text));
  return text;
}

/**
 * A new formula's settings: its text read against the fields of its own table (and the app's tables, for the kinds of
 * lookups and rollups). The length is checked before anything is read or parsed.
 */
async function checkFormulaConfig(q: Queryable, appId: string, tableId: string, raw: unknown): Promise<StoredFormula> {
  const text = formulaTextOf(raw);
  const { rows } = await q.query<{ id: string }>('select id from core.tables where app_id = $1', [appId]);
  const tables = await getTables(q, rows.map((r) => r.id));
  const own = tables.get(tableId.toLowerCase());
  if (!own) throw notFound();
  const checked = checkFormula(text, { fields: own.fields, tables, selfId: null });
  if (!checked.ok) throw invalid('expression', formulaErrorText(checked.error, text));
  return { kind: 'formula', ast: checked.ast, resultType: checked.resultType };
}

/**
 * Checks a new field's settings against the current design and returns them in stored form; null for a plain field,
 * an attachment field and a person field, which have none.
 * The first failing check is reported as a field message.
 */
export async function checkFieldConfig(
  q: Queryable, appId: string, tableId: string, type: FieldType, raw: unknown,
): Promise<StoredConfig | null> {
  if (isPlainType(type) || type === 'attachment' || type === 'user') {
    if (raw !== undefined && raw !== null) throw invalid('config', 'Only link, lookup, rollup and formula fields have settings');
    return null;
  }
  if (type === 'formula') return checkFormulaConfig(q, appId, tableId, raw);
  if (type === 'autonumber') return checkAutoNumberConfig(raw);
  if (!isObject(raw)) throw invalid('config', 'Choose what this field connects to');

  if (type === 'link') {
    const target = await appTable(q, appId, raw.targetTableId);
    if (!target) throw invalid('targetTableId', 'Choose a table in this app');
    return { kind: 'link', targetTableId: target.id };
  }

  const own = await appTable(q, appId, tableId);
  if (!own) throw notFound();

  if (type === 'lookup') {
    const link = fieldIn(own, raw.linkFieldId);
    const targetTableId = linkTargetTableId(link);
    if (!link || !targetTableId) throw invalid('linkFieldId', 'Choose a link field in this table');
    const target = await appTable(q, appId, targetTableId);
    const field = target ? fieldIn(target, raw.targetFieldId) : undefined;
    const problem = lookupTargetProblem(field, target?.fields ?? []);
    if (problem !== null || !field) throw invalid('targetFieldId', problem ?? 'Choose a field in the linked table');
    return { kind: 'lookup', linkFieldId: link.id, targetFieldId: field.id };
  }

  const child = await appTable(q, appId, raw.childTableId);
  if (!child) throw invalid('childTableId', 'Choose a table in this app');
  const link = fieldIn(child, raw.linkFieldId);
  if (!link || linkTargetTableId(link) !== own.id) {
    throw invalid('linkFieldId', 'Choose a link field in that table that points here');
  }
  const fn = raw.fn;
  if (typeof fn !== 'string' || !(ROLLUP_FNS as readonly string[]).includes(fn)) {
    throw invalid('fn', 'Choose count, sum, average, smallest or largest');
  }
  const rollupFn = fn as RollupFn;
  if (rollupFn === 'count') {
    if (raw.targetFieldId !== undefined && raw.targetFieldId !== null) throw invalid('targetFieldId', "Count doesn't use a field");
    return { kind: 'rollup', childTableId: child.id, linkFieldId: link.id, fn: rollupFn, targetFieldId: null };
  }
  const field = fieldIn(child, raw.targetFieldId);
  const problem = rollupTargetProblem(rollupFn, withCurrentKind(field, child.fields), child.fields);
  if (problem !== null || !field) throw invalid('targetFieldId', problem ?? 'Choose a number or date field');
  return { kind: 'rollup', childTableId: child.id, linkFieldId: link.id, fn: rollupFn, targetFieldId: field.id };
}
