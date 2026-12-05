import type { FieldDef, Page, RecordDto, TableDef } from '@shortline/shared';
import type { AccessContext, Action, Authorize, Decision } from '../access/authorize.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { NUMBER_PATTERN, notFound } from '../lib/common.js';
import { getTables } from '../schema/load.js';
import { columnName, qualified, quoteIdent } from '../tenant/names.js';
import { Params } from './params.js';
import { buildReadPlan, relatedTableIds, rowToDto, type ReadPlan, type Related, type RelatedTable, type SortCast } from './readPlan.js';
import { validateRecordInput } from './validate.js';

export interface ListOptions { limit?: number; cursor?: string; sort?: string; dir?: 'asc' | 'desc' } // sort: field id or 'id'

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_BIGINT = 9223372036854775807n;
const MAX_VERSION = 2147483647;
const ID_RE = /^[1-9]\d{0,18}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const badCursor = () => new AppError('invalid', 'That page link is no longer valid');

type Row = Record<string, unknown>;

interface Cursor { s: string; d: 'asc' | 'desc'; v: string | boolean | null; i: string }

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

function cursorValueFits(cast: SortCast, v: string | boolean | null): boolean {
  if (v === null) return true;
  switch (cast) {
    case 'boolean': return typeof v === 'boolean';
    case 'numeric': return typeof v === 'string' && NUMBER_PATTERN.test(v);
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

  /** The tables this one's links and rollups read from, each with the caller's own `view` decision. Gone tables are left out. */
  private async related(ctx: AccessContext, table: TableDef): Promise<Related> {
    const tables = await getTables(this.pool, relatedTableIds(table));
    const out = new Map<string, RelatedTable>();
    for (const [id, t] of tables) {
      if (t.appId !== table.appId) continue;
      out.set(id, { table: t, decision: await this.authorize(ctx, 'view', id) });
    }
    return out;
  }

  private async plan(ctx: AccessContext, table: TableDef, decision: Decision, p: Params): Promise<ReadPlan> {
    return buildReadPlan(ctx.accountId, table, decision, await this.related(ctx, table), p);
  }

  async list(ctx: AccessContext, table: TableDef, opts: ListOptions): Promise<Page<RecordDto>> {
    const decision = await this.decide(ctx, table, 'view');

    const limit = opts.limit === undefined ? DEFAULT_LIMIT : opts.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
      throw new AppError('invalid', 'Limit must be a positive whole number');
    }
    const pageSize = Math.min(limit, MAX_LIMIT);

    const dir = opts.dir === undefined ? 'asc' : opts.dir;
    if (dir !== 'asc' && dir !== 'desc') throw new AppError('invalid', 'Sort direction must be asc or desc');
    const sortKey = opts.sort === undefined ? 'id' : opts.sort;

    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const sort = sortKey === 'id' ? null : plan.sort(sortKey);
    if (sortKey !== 'id' && !sort) throw new AppError('invalid', "Can't sort by that field");

    const cursor = opts.cursor === undefined ? null : decodeCursor(opts.cursor);
    if (cursor && (cursor.s !== sortKey || cursor.d !== dir)) throw badCursor();
    if (cursor && sort && !cursorValueFits(sort.cast, cursor.v)) throw badCursor();

    const where: string[] = [];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));

    const keyset: string[] = [];
    if (cursor) {
      const lastId = p.add(cursor.i);
      if (!sort) {
        keyset.push(`q._rid ${dir === 'asc' ? '>' : '<'} ${lastId}::bigint`);
      } else if (cursor.v === null) {
        keyset.push(`(q._sort is null and q._rid > ${lastId}::bigint)`);
      } else {
        const last = `${p.add(cursor.v)}::${sort.cast}`;
        const past = dir === 'asc' ? '>' : '<';
        keyset.push(`(q._sort ${past} ${last} or (q._sort = ${last} and q._rid > ${lastId}::bigint) or q._sort is null)`);
      }
    }

    const order = sort ? `q._sort ${dir} nulls last, q._rid asc` : `q._rid ${dir}`;
    const limitParam = p.add(pageSize + 1);
    const sql = `select q.*${sort?.cast === 'date' ? ', q._sort::text as _sortv' : ''}
      from (select r.id as _rid, ${plan.select}${sort ? `, ${sort.sql} as _sort` : ''}
        from ${qualified(ctx.accountId, table.id)} as r ${where.length ? `where ${where.join(' and ')}` : ''}) as q
      ${keyset.length ? `where ${keyset.join(' and ')}` : ''}
      order by ${order} limit ${limitParam}`;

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
      const lastValue = sort ? (sort.cast === 'date' ? last._sortv : last._sort) : null;
      nextCursor = encodeCursor({
        s: sortKey, d: dir, i: String(last._rid),
        v: lastValue === null || lastValue === undefined ? null : (lastValue as string | boolean),
      });
    }
    return { items: pageRows.map((r) => rowToDto(plan, r)), nextCursor };
  }

  async get(ctx: AccessContext, table: TableDef, id: string): Promise<RecordDto> {
    const decision = await this.decide(ctx, table, 'view');
    const rid = recordId(id);
    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const where = [`r.id = ${p.add(rid)}::bigint`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const { rows } = await this.pool.query<Row>(
      `select ${plan.select} from ${qualified(ctx.accountId, table.id)} as r where ${where.join(' and ')}`, p.values);
    if (!rows[0]) throw notFound();
    return rowToDto(plan, rows[0]);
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
    const plan = await this.plan(ctx, table, decision, p);
    const { rows } = await this.pool.query<Row>(
      `insert into ${qualified(ctx.accountId, table.id)} as r (${cols.join(', ')}) values (${vals.join(', ')})
       returning ${plan.select}`, p.values);
    return rowToDto(plan, rows[0]!);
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
    const where = [`r.id = ${p.add(rid)}::bigint`, `r.version = ${p.add(version)}::integer`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const plan = await this.plan(ctx, table, decision, p);

    const sql = entries.length > 0
      ? `update ${target} as r set ${sets.join(', ')} where ${where.join(' and ')} returning ${plan.select}`
      : `select ${plan.select} from ${target} as r where ${where.join(' and ')}`;
    const { rows } = await this.pool.query<Row>(sql, p.values);
    if (rows[0]) return rowToDto(plan, rows[0]);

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
