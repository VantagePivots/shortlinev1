// Lock order for design changes, everywhere: app row, then table row, then field row (core.apps, core.tables,
// core.fields). A record table's own lock is only taken while holding its core.tables row. Taking them in any other
// order lets two design calls deadlock. Each call re-checks, after taking its locks, that the table or field still
// belongs to the caller's app; one that finds its app or table gone answers not_found.
import { randomUUID } from 'node:crypto';
import type { FieldDef, FieldType, TableDef } from '@shortline/shared';
import { authorize, type AccessContext } from '../access/authorize.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { validateName } from '../apps/service.js';
import { columnName, qualified, quoteIdent } from '../tenant/names.js';
import { PG_TYPE, isFieldType } from './fieldTypes.js';
import { getTable, isUuid } from './load.js';

export { getTable };

const MAX_FIELDS = 200;
const MAX_OPTIONS = 100;
const MAX_OPTION_LENGTH = 80;

const notFound = () => new AppError('not_found', 'Not found');
const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === '23505';
const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);

const isForeignKeyViolation = (err: unknown) => (err as { code?: string }).code === '23503';

/**
 * A transaction for a design change. An insert that finds its app or table deleted by a call that got there first
 * fails its foreign key; that is the same as the app or table not being there.
 */
export async function designTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
    return await withTransaction(pool, fn);
  } catch (err) {
    if (isForeignKeyViolation(err)) throw notFound();
    throw err;
  }
}

async function requireDesign(ctx: AccessContext, tableId: string | null): Promise<void> {
  const decision = await authorize(ctx, 'design', tableId);
  if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this app");
}

/** Locks the table's metadata row for the rest of the transaction; refuses a table outside the context's app. */
async function lockTable(client: PoolClient, ctx: AccessContext, tableId: string): Promise<void> {
  if (!isUuid(tableId)) throw notFound();
  const { rows } = await client.query<{ app_id: string }>('select app_id from core.tables where id = $1 for update', [tableId]);
  if (!rows[0] || rows[0].app_id !== ctx.appId) throw notFound();
}

/** Drops the record table and its definition. Shared by deleteTable and deleteApp so both stay in one transaction. */
export async function dropTableInTransaction(client: PoolClient, accountId: string, tableId: string): Promise<void> {
  await client.query(`drop table if exists ${qualified(accountId, tableId)}`);
  await client.query('delete from core.tables where id = $1', [tableId]);
}

export async function createTable(pool: Pool, ctx: AccessContext, rawName: string): Promise<TableDef> {
  await requireDesign(ctx, null);
  const name = validateName(rawName, 'Table');
  const id = randomUUID();
  await designTransaction(pool, async (client) => {
    try {
      await client.query('insert into core.tables (id, app_id, name) values ($1, $2, $3)', [id, ctx.appId, name]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('conflict', `A table named "${name}" already exists`);
      throw err;
    }
    await client.query(
      `create table ${qualified(ctx.accountId, id)} (
        id bigint generated always as identity primary key,
        version integer not null default 1,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
        created_by uuid not null, updated_by uuid not null)`,
    );
  });
  return { id, appId: ctx.appId, name, fields: [] };
}

export async function renameTable(pool: Pool, ctx: AccessContext, tableId: string, rawName: string): Promise<TableDef> {
  await requireDesign(ctx, tableId);
  const name = validateName(rawName, 'Table');
  await designTransaction(pool, async (client) => {
    await lockTable(client, ctx, tableId);
    try {
      await client.query('update core.tables set name = $2 where id = $1', [tableId, name]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('conflict', `A table named "${name}" already exists`);
      throw err;
    }
  });
  const table = await getTable(pool, tableId);
  if (!table) throw notFound();
  return table;
}

export async function deleteTable(pool: Pool, ctx: AccessContext, tableId: string): Promise<void> {
  await requireDesign(ctx, tableId);
  await designTransaction(pool, async (client) => {
    await lockTable(client, ctx, tableId);
    await dropTableInTransaction(client, ctx.accountId, tableId);
  });
}

export async function listTables(pool: Pool, appId: string): Promise<TableDef[]> {
  if (!isUuid(appId)) return [];
  const tables = await pool.query<{ id: string; name: string }>(
    'select id, name from core.tables where app_id = $1 order by lower(name), id', [appId],
  );
  const fields = await pool.query<{
    id: string; table_id: string; name: string; type: FieldType; required: boolean; position: number; options: string[] | null;
  }>(
    `select f.id, f.table_id, f.name, f.type, f.required, f.position, f.options
     from core.fields f join core.tables t on t.id = f.table_id
     where t.app_id = $1 order by f.position, f.id`, [appId],
  );
  const byTable = new Map<string, FieldDef[]>();
  for (const r of fields.rows) {
    const list = byTable.get(r.table_id) ?? [];
    list.push({ id: r.id, tableId: r.table_id, name: r.name, type: r.type, required: r.required, position: r.position, options: r.options ?? null });
    byTable.set(r.table_id, list);
  }
  return tables.rows.map((t) => ({ id: t.id, appId, name: t.name, fields: byTable.get(t.id) ?? [] }));
}

/** Trims and checks a choice list: 1 to 100 options, each 1 to 80 characters, unique ignoring case. */
function validateOptions(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.some((o) => typeof o !== 'string')) {
    throw invalid({ options: 'Give the choices as a list of text' });
  }
  const options = (raw as string[]).map((o) => o.trim());
  if (options.length < 1) throw invalid({ options: 'Add at least one choice' });
  if (options.length > MAX_OPTIONS) throw invalid({ options: 'A choice field can have up to 100 choices' });
  if (options.some((o) => o.length < 1)) throw invalid({ options: "Choices can't be blank" });
  if (options.some((o) => o.length > MAX_OPTION_LENGTH)) throw invalid({ options: 'Keep each choice under 80 characters' });
  if (options.some((o) => o.includes('\0'))) throw invalid({ options: "A choice contains a character that can't be used" });
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) {
    throw invalid({ options: "Choices can't repeat" });
  }
  return options;
}

function validateRequired(raw: unknown): boolean {
  if (raw === undefined) return false;
  if (typeof raw !== 'boolean') throw invalid({ required: 'Required must be true or false' });
  return raw;
}

const duplicateField = (name: string) => new AppError('conflict', `A field named "${name}" already exists`);

export async function addField(
  pool: Pool, ctx: AccessContext, tableId: string,
  input: { name: string; type: FieldType; required?: boolean; options?: string[] },
): Promise<FieldDef> {
  await requireDesign(ctx, tableId);
  const name = validateName(input?.name, 'Field');
  if (!isFieldType(input.type)) throw invalid({ type: 'Choose a field type' });
  const type = input.type;
  const required = validateRequired(input.required);
  let options: string[] | null = null;
  if (type === 'choice') {
    options = validateOptions(input.options);
  } else if (input.options !== undefined) {
    throw invalid({ options: 'Only choice fields have choices' });
  }

  const id = randomUUID();
  const position = await designTransaction(pool, async (client) => {
    await lockTable(client, ctx, tableId);
    const { rows } = await client.query<{ n: number; next: number }>(
      'select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.fields where table_id = $1', [tableId],
    );
    if (rows[0]!.n >= MAX_FIELDS) throw new AppError('invalid', 'A table can have up to 200 fields');
    const next = rows[0]!.next;
    try {
      await client.query(
        'insert into core.fields (id, table_id, name, type, required, position, options) values ($1, $2, $3, $4, $5, $6, $7::jsonb)',
        [id, tableId, name, type, required, next, options === null ? null : JSON.stringify(options)],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateField(name);
      throw err;
    }
    await client.query(`alter table ${qualified(ctx.accountId, tableId)} add column ${quoteIdent(columnName(id))} ${PG_TYPE[type]}`);
    return next;
  });
  return { id, tableId, name, type, required, position, options };
}

interface FieldRow {
  id: string; table_id: string; name: string; type: FieldType; required: boolean; position: number; options: string[] | null;
}

const toFieldDef = (r: FieldRow): FieldDef => ({
  id: r.id, tableId: r.table_id, name: r.name, type: r.type, required: r.required, position: r.position, options: r.options ?? null,
});

/**
 * Locks the field's table row, then the field row (the documented lock order), and refuses a field outside the
 * context's app or one that left its table between the read and the lock.
 */
async function lockField(client: PoolClient, ctx: AccessContext, fieldId: string): Promise<FieldRow> {
  if (!isUuid(fieldId)) throw notFound();
  const owner = await client.query<{ table_id: string }>('select table_id from core.fields where id = $1', [fieldId]);
  const tableId = owner.rows[0]?.table_id;
  if (!tableId) throw notFound();
  await lockTable(client, ctx, tableId);
  const { rows } = await client.query<FieldRow>(
    `select id, table_id, name, type, required, position, options
     from core.fields where id = $1 and table_id = $2 for update`, [fieldId, tableId],
  );
  const row = rows[0];
  if (!row) throw notFound();
  return row;
}

/** The table a field belongs to, so a route can resolve access from a field id. Null when malformed or unknown. */
export async function tableIdOfField(pool: Pool, fieldId: string): Promise<string | null> {
  if (!isUuid(fieldId)) return null;
  const { rows } = await pool.query<{ table_id: string }>('select table_id from core.fields where id = $1', [fieldId]);
  return rows[0]?.table_id ?? null;
}

export async function updateField(
  pool: Pool, ctx: AccessContext, fieldId: string,
  patch: { name?: string; required?: boolean; options?: string[] },
): Promise<FieldDef> {
  await requireDesign(ctx, null);
  if (patch && typeof patch === 'object' && 'type' in patch) throw new AppError('invalid', "A field's type can't be changed");
  return designTransaction(pool, async (client) => {
    const current = await lockField(client, ctx, fieldId);
    const name = patch.name === undefined ? current.name : validateName(patch.name, 'Field');
    let required = current.required;
    if (patch.required !== undefined) required = validateRequired(patch.required);
    let options = current.options ?? null;
    if (patch.options !== undefined) {
      if (current.type !== 'choice') throw invalid({ options: 'Only choice fields have choices' });
      options = validateOptions(patch.options);
    }
    try {
      await client.query(
        'update core.fields set name = $2, required = $3, options = $4::jsonb where id = $1',
        [fieldId, name, required, options === null ? null : JSON.stringify(options)],
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateField(name);
      throw err;
    }
    return toFieldDef({ ...current, name, required, options });
  });
}

export async function deleteField(pool: Pool, ctx: AccessContext, fieldId: string): Promise<void> {
  await requireDesign(ctx, null);
  await designTransaction(pool, async (client) => {
    const current = await lockField(client, ctx, fieldId);
    await client.query(`alter table ${qualified(ctx.accountId, current.table_id)} drop column ${quoteIdent(columnName(fieldId))}`);
    await client.query('delete from core.fields where id = $1', [fieldId]);
  });
}
