import type { CellValue, FieldDef, FieldType, Page, PlainFieldType, RecordDto, TableDef } from '@shortline/shared';
import type { AccessContext, Action, Authorize, Decision, SqlFragment } from '../access/authorize.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { NUMBER_PATTERN, notFound } from '../lib/common.js';
import { isPlainType } from '../schema/fieldTypes.js';
import { columnName, qualified, quoteIdent } from '../tenant/names.js';
import { validateRecordInput } from './validate.js';

export interface ListOptions { limit?: number; cursor?: string; sort?: string; dir?: 'asc' | 'desc' } // sort: field id or 'id'

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_BIGINT = 9223372036854775807n;
const MAX_VERSION = 2147483647;
const ID_RE = /^[1-9]\d{0,18}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Cast applied to a bound cursor value so it compares against the column's own type. */
const CURSOR_CAST: Record<PlainFieldType, string> = {
  text: 'text', number: 'numeric', date: 'date', checkbox: 'boolean', choice: 'text',
};

const badCursor = () => new AppError('invalid', 'That page link is no longer valid');

type Raw = string | number | boolean | Date | null;
type Row = Record<string, Raw>;

interface Cursor { s: string; d: 'asc' | 'desc'; v: string | boolean | null; i: string }

/** Collects bound parameters and hands out their `$n` positions. */
class Params {
  readonly values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
  /** Turns a fragment's `?` placeholders into the next `$n` positions. */
  fragment(f: SqlFragment): string {
    let i = 0;
    const sql = f.sql.replace(/\?/g, () => {
      if (i >= f.params.length) throw new Error('record filter has more placeholders than params');
      return this.add(f.params[i++]);
    });
    if (i !== f.params.length) throw new Error('record filter has fewer placeholders than params');
    return `(${sql})`;
  }
}

function recordId(id: string): string {
  if (typeof id !== 'string' || !ID_RE.test(id) || BigInt(id) > MAX_BIGINT) throw notFound();
  return id;
}

function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw badCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) throw badCursor();
  const c = parsed as Record<string, unknown>;
  const v = c.v;
  if (typeof c.s !== 'string' || (c.d !== 'asc' && c.d !== 'desc') || typeof c.i !== 'string' || !ID_RE.test(c.i) || BigInt(c.i) > MAX_BIGINT) {
    throw badCursor();
  }
  if (v !== null && typeof v !== 'string' && typeof v !== 'boolean') throw badCursor();
  return { s: c.s, d: c.d, v, i: c.i };
}

const encodeCursor = (c: Cursor): string => Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');

function cursorValueFits(type: PlainFieldType, v: string | boolean | null): boolean {
  if (v === null) return true;
  switch (type) {
    case 'checkbox': return typeof v === 'boolean';
    case 'number': return typeof v === 'string' && NUMBER_PATTERN.test(v);
    case 'date': return typeof v === 'string' && DATE_RE.test(v);
    default: return typeof v === 'string' && !v.includes('\0');
  }
}

export class RecordStore {
  constructor(private readonly pool: Pool, private readonly authorize: Authorize) {}

  /** Asks `authorize` first, then refuses a table that is not in the caller's app. */
  private async decide(ctx: AccessContext, table: TableDef, action: Action): Promise<Decision> {
    const decision = await this.authorize(ctx, action, table.id);
    if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this table");
    if (table.appId !== ctx.appId) throw notFound();
    return decision;
  }

  private visibleFields(table: TableDef, decision: Decision): FieldDef[] {
    return table.fields.filter((f) => !decision.hiddenFieldIds.has(f.id));
  }

  /** `returning` / `select` list: bookkeeping columns plus each visible field, dates as text. */
  private columns(fields: FieldDef[]): string {
    const cols = ['id::text as id', 'version', 'created_at', 'updated_at'];
    for (const f of fields) {
      const col = quoteIdent(columnName(f.id));
      cols.push(f.type === 'date' ? `${col}::text as ${col}` : col);
    }
    return cols.join(', ');
  }

  private toDto(fields: FieldDef[], row: Row): RecordDto {
    const values: Record<string, CellValue> = {};
    for (const f of fields) {
      const raw = row[columnName(f.id)];
      values[f.id] = raw === null || raw === undefined ? null : f.type === 'number' ? Number(raw) : (raw as string | boolean);
    }
    return {
      id: row.id as string,
      version: row.version as number,
      values,
      createdAt: (row.created_at as Date).toISOString(),
      updatedAt: (row.updated_at as Date).toISOString(),
    };
  }

  async list(ctx: AccessContext, table: TableDef, opts: ListOptions): Promise<Page<RecordDto>> {
    const decision = await this.decide(ctx, table, 'view');
    const fields = this.visibleFields(table, decision);

    const limit = opts.limit === undefined ? DEFAULT_LIMIT : opts.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
      throw new AppError('invalid', 'Limit must be a positive whole number');
    }
    const pageSize = Math.min(limit, MAX_LIMIT);

    const dir = opts.dir === undefined ? 'asc' : opts.dir;
    if (dir !== 'asc' && dir !== 'desc') throw new AppError('invalid', 'Sort direction must be asc or desc');
    const sortKey = opts.sort === undefined ? 'id' : opts.sort;
    const sortField = sortKey === 'id' ? null : fields.find((f) => f.id === sortKey) ?? null;
    if (sortKey !== 'id' && (!sortField || !isPlainType(sortField.type))) throw new AppError('invalid', "Can't sort by that field");

    const sortType = sortField && isPlainType(sortField.type) ? sortField.type : null;

    const cursor = opts.cursor === undefined ? null : decodeCursor(opts.cursor);
    if (cursor && (cursor.s !== sortKey || cursor.d !== dir)) throw badCursor();
    if (cursor && sortType && !cursorValueFits(sortType, cursor.v)) throw badCursor();

    const p = new Params();
    const where: string[] = [];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));

    // Qualified with the table alias: a bare name in ORDER BY would resolve to the output column (id::text, date::text).
    const idCol = 'r.id';
    const sortCol = sortField ? `r.${quoteIdent(columnName(sortField.id))}` : null;
    if (cursor) {
      const lastId = p.add(cursor.i);
      if (!sortCol || !sortType) {
        where.push(`${idCol} ${dir === 'asc' ? '>' : '<'} ${lastId}::bigint`);
      } else if (cursor.v === null) {
        where.push(`(${sortCol} is null and ${idCol} > ${lastId}::bigint)`);
      } else {
        const last = `${p.add(cursor.v)}::${CURSOR_CAST[sortType]}`;
        const past = dir === 'asc' ? '>' : '<';
        where.push(`(${sortCol} ${past} ${last} or (${sortCol} = ${last} and ${idCol} > ${lastId}::bigint) or ${sortCol} is null)`);
      }
    }

    const order = sortCol
      ? `${sortCol} ${dir} nulls last, ${idCol} asc`
      : `${idCol} ${dir}`;
    const limitParam = p.add(pageSize + 1);
    const sql = `select ${this.columns(fields)} from ${qualified(ctx.accountId, table.id)} as r
      ${where.length ? `where ${where.join(' and ')}` : ''} order by ${order} limit ${limitParam}`;

    let rows: Row[];
    try {
      rows = (await this.pool.query<Row>(sql, p.values)).rows;
    } catch (err) {
      // A forged cursor value Postgres cannot read (class 22) is the caller's bad link, not a server fault.
      if (cursor && /^22/.test((err as { code?: string }).code ?? '')) throw badCursor();
      throw err;
    }

    const pageRows = rows.slice(0, pageSize);
    let nextCursor: string | null = null;
    if (rows.length > pageSize) {
      const last = pageRows[pageRows.length - 1]!;
      const lastValue = sortField ? last[columnName(sortField.id)] : null;
      nextCursor = encodeCursor({
        s: sortKey, d: dir, i: last.id as string,
        v: lastValue === null || lastValue === undefined ? null : (lastValue as string | boolean),
      });
    }
    return { items: pageRows.map((r) => this.toDto(fields, r)), nextCursor };
  }

  async get(ctx: AccessContext, table: TableDef, id: string): Promise<RecordDto> {
    const decision = await this.decide(ctx, table, 'view');
    const rid = recordId(id);
    const fields = this.visibleFields(table, decision);
    const p = new Params();
    const where = [`id = ${p.add(rid)}::bigint`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const { rows } = await this.pool.query<Row>(
      `select ${this.columns(fields)} from ${qualified(ctx.accountId, table.id)} where ${where.join(' and ')}`, p.values);
    if (!rows[0]) throw notFound();
    return this.toDto(fields, rows[0]);
  }

  async create(ctx: AccessContext, table: TableDef, input: Record<string, unknown>): Promise<RecordDto> {
    const decision = await this.decide(ctx, table, 'add');
    const fields = this.visibleFields(table, decision);
    const checked = validateRecordInput(fields, input, 'create', decision.readOnlyFieldIds);
    if (!checked.ok) throw new AppError('invalid', 'Some fields need attention', checked.fields);

    const p = new Params();
    const cols = ['created_by', 'updated_by'];
    const user = p.add(ctx.userId);
    const vals = [user, user];
    for (const [fieldId, value] of Object.entries(checked.values)) {
      cols.push(quoteIdent(columnName(fieldId)));
      vals.push(p.add(value));
    }
    const { rows } = await this.pool.query<Row>(
      `insert into ${qualified(ctx.accountId, table.id)} (${cols.join(', ')}) values (${vals.join(', ')})
       returning ${this.columns(fields)}`, p.values);
    return this.toDto(fields, rows[0]!);
  }

  async update(
    ctx: AccessContext, table: TableDef, id: string, version: number, input: Record<string, unknown>,
  ): Promise<RecordDto> {
    const decision = await this.decide(ctx, table, 'change');
    const rid = recordId(id);
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > MAX_VERSION) {
      throw new AppError('invalid', 'Reload the record and try again');
    }
    const fields = this.visibleFields(table, decision);
    const checked = validateRecordInput(fields, input, 'update', decision.readOnlyFieldIds);
    if (!checked.ok) throw new AppError('invalid', 'Some fields need attention', checked.fields);

    const target = qualified(ctx.accountId, table.id);
    const p = new Params();
    const sets: string[] = [];
    const entries = Object.entries(checked.values);
    if (entries.length > 0) {
      for (const [fieldId, value] of entries) sets.push(`${quoteIdent(columnName(fieldId))} = ${p.add(value)}`);
      sets.push('version = version + 1', 'updated_at = now()', `updated_by = ${p.add(ctx.userId)}`);
    }
    const where = [`id = ${p.add(rid)}::bigint`, `version = ${p.add(version)}::integer`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));

    const sql = entries.length > 0
      ? `update ${target} set ${sets.join(', ')} where ${where.join(' and ')} returning ${this.columns(fields)}`
      : `select ${this.columns(fields)} from ${target} where ${where.join(' and ')}`;
    const { rows } = await this.pool.query<Row>(sql, p.values);
    if (rows[0]) return this.toDto(fields, rows[0]);

    // No match: either the record is gone or outside the filter, or someone else got there first.
    const q = new Params();
    const exists = [`id = ${q.add(rid)}::bigint`];
    if (decision.recordFilter) exists.push(q.fragment(decision.recordFilter));
    const found = await this.pool.query(`select 1 from ${target} where ${exists.join(' and ')}`, q.values);
    if (found.rowCount) throw new AppError('conflict', 'Someone else changed this record. Reload to see their changes.');
    throw notFound();
  }

  async delete(ctx: AccessContext, table: TableDef, id: string): Promise<void> {
    const decision = await this.decide(ctx, table, 'delete');
    const rid = recordId(id);
    const p = new Params();
    const where = [`id = ${p.add(rid)}::bigint`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const res = await this.pool.query(`delete from ${qualified(ctx.accountId, table.id)} where ${where.join(' and ')}`, p.values);
    if (!res.rowCount) throw notFound();
  }
}
