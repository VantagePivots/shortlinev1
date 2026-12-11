// A table's saved reports: their definitions in core.reports, locked and checked like forms. Every call confines a
// report or table id to the caller's app before anything else, so another app's or account's report answers exactly as
// a missing one does. A definition is stored as `checkReport` returns it (a link condition's record as `{ id, label:
// null }`, a person condition's the same way) and is checked again, against the table as it is then, every time it
// runs; a read fills in the names of the records its link conditions name and of the people its person conditions name
// (null for one no longer of the app). Writes hold the table's core.tables row and then the report rows they change (the
// design lock order), check the body against the table as it is under that lock, and answer from what they wrote.
// The records a body's link conditions name are looked up through the record store before the transaction, so no
// write waits for a second connection while holding the first. Database errors a person can meet are answered plainly
// (`busy`, `not_found`, or a field message) and logged as the reports'.
import { randomUUID } from 'node:crypto';
import type { AppReportSummary, Condition, Filter, ListResult, ReportBody, ReportDef, ReportKind, ReportResult, ReportSummary, TableDef } from '@tabulary/shared';
import { FILTER_MESSAGES, filterLinks, filterPeople } from '@tabulary/shared/filter';
import { REPORT_FILTER_MESSAGES, checkReportFilters, pickKindOf, reportFiltersWords, type ReportFilters } from '@tabulary/shared/report-filters';
import { REPORT_LIMITS, REPORT_MESSAGES, checkReport, reportFieldUses, reportNameTaken } from '@tabulary/shared/reports';
import { PERSON_MESSAGES } from '@tabulary/shared/roles';
import { authorize, type AccessContext } from '../access/authorize.js';
import { columnsOf, mayRun, seenReport, seenTable } from '../access/seen.js';
import { namesInApp } from '../accounts/people.js';
import type { Db, Pool, PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { plainly, recordNames, type Names, type PlainWords } from '../forms/service.js';
import { checkName, isUniqueViolation, isUuid, notFound } from '../lib/common.js';
import { relatedTableIds } from '../records/readPlan.js';
import type { ChosenRecords, RecordStore, StoreLog } from '../records/store.js';
import { getTable, getTables, type Queryable } from '../schema/load.js';
import { designTransaction, lockTables, requireDesign } from '../schema/service.js';

const invalid = (fields: Record<string, string>) => new AppError('invalid', 'Some fields need attention', fields);
const NO_LOG: StoreLog = { warn: () => undefined };

/**
 * The reports' own words for `plainly`. The only text a person types into a report is its name and its conditions'
 * text, and both are checked before anything is written (`checked`), so a value the database still cannot read can
 * only be text in the filter.
 */
const REPORT_WORDS: PlainWords = { source: 'reports', refused: () => invalid({ filter: FILTER_MESSAGES.textChar }) };

/** Runs a report read or write with database errors answered plainly in the reports' words (`plainly`). */
export const plainlyReports = <T>(log: StoreLog, mode: 'read' | 'write', run: () => Promise<T>): Promise<T> => plainly(log, mode, run, REPORT_WORDS);

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: unknown, key: string): unknown => (isObject(o) && Object.hasOwn(o, key) ? o[key] : undefined);

interface ReportRow { id: string; table_id: string; name: string; kind: ReportKind; definition: ReportBody; version: number }
const REPORT_COLUMNS = 'r.id, r.table_id, r.name, r.kind, r.definition, r.version';

/** The tables a table's links, lookups and rollups read from, those of its own app only, as the record store reads them. */
export async function scopeOf(q: Queryable, table: TableDef): Promise<Map<string, TableDef>> {
  const tables = await getTables(q, relatedTableIds(table));
  return new Map([...tables].filter(([, t]) => t.appId === table.appId));
}

// ---------------------------------------------------------------------------------------------------------------
// Link conditions

/** The record a condition names and the table it is in, when the condition is on a link field; null otherwise. */
function linkOf(c: Condition, table: TableDef, tables: ReadonlyMap<string, TableDef>): { target: string; id: string } | null {
  const link = filterLinks({ match: 'all', conditions: [c] }, { fields: table.fields, tables })[0];
  if (!link) return null;
  const field = table.fields.find((f) => f.id === link.fieldId);
  return field?.config?.kind === 'link' ? { target: field.config.targetTableId, id: link.id } : null;
}

/** The person a condition names, when the condition is on a person field; null otherwise. */
function personOf(c: Condition, table: TableDef, tables: ReadonlyMap<string, TableDef>): string | null {
  return filterPeople({ match: 'all', conditions: [c] }, { fields: table.fields, tables })[0]?.id.toLowerCase() ?? null;
}

/** A definition's conditions, or none when what is stored is not a list of them. */
const conditionsOf = (body: ReportBody): Condition[] => {
  const conditions = own(own(body, 'filter'), 'conditions');
  return Array.isArray(conditions) ? conditions.filter(isObject) as unknown as Condition[] : [];
};

/** The records a body's link conditions name, by target table. */
function wantedOf(body: ReportBody, table: TableDef, tables: ReadonlyMap<string, TableDef>): Map<string, Set<string>> {
  const wanted = new Map<string, Set<string>>();
  for (const c of conditionsOf(body)) {
    const link = linkOf(c, table, tables);
    if (link) wanted.set(link.target, (wanted.get(link.target) ?? new Set()).add(link.id));
  }
  return wanted;
}

/** The names of people of the app, by user id (`namesInApp`). */
type People = Map<string, string>;
/** What a body's conditions name, as looked up: their records, by target table, and their people. */
interface Named { names: Names; people: People }

/** The people a body's person conditions name. */
function peopleWanted(body: ReportBody, table: TableDef, tables: ReadonlyMap<string, TableDef>): string[] {
  return conditionsOf(body).map((c) => personOf(c, table, tables)).filter((id): id is string => id !== null);
}

/** The names of the people a body's person conditions name who are people of the app now; one who is not is left out. */
const peopleNames = (q: Queryable, ctx: AccessContext, body: ReportBody, table: TableDef, tables: ReadonlyMap<string, TableDef>) =>
  namesInApp(q, ctx.accountId, ctx.appId, peopleWanted(body, table, tables));

/**
 * The body with each link condition's record named as `names` found it, and each person condition's person as `people`
 * did, or null when they did not. Nothing else changes.
 */
function labelled(body: ReportBody, table: TableDef, tables: ReadonlyMap<string, TableDef>, names: Names, people: People): ReportBody {
  const filter = own(body, 'filter');
  if (!isObject(filter) || !Array.isArray(filter.conditions)) return body;
  const conditions = (filter.conditions as unknown[]).map((c) => {
    if (!isObject(c)) return c;
    const link = linkOf(c as unknown as Condition, table, tables);
    if (link) return { ...c, value: { id: link.id, label: names.get(link.target)?.get(link.id) ?? null } };
    const person = personOf(c as unknown as Condition, table, tables);
    return person ? { ...c, value: { id: person, label: people.get(person) ?? null } } : c;
  });
  return { ...body, filter: { ...filter, conditions } } as ReportBody;
}

/**
 * A filter of `table` (a role's record rule) with the records and people its conditions name filled in as a report's
 * read fills them (`labelled`): each record by its name as the caller sees it, each person by their name in the app;
 * null for a record that is gone or a person no longer of the app.
 */
export async function namedFilter(pool: Pool, store: RecordStore, ctx: AccessContext, filter: Filter, table: TableDef): Promise<Filter> {
  const body = { filter } as unknown as ReportBody;
  const tables = await scopeOf(pool, table);
  const names = await recordNames(pool, store, ctx, wantedOf(body, table, tables));
  const people = await peopleNames(pool, ctx, body, table, tables);
  return (labelled(body, table, tables, names, people) as unknown as { filter: Filter }).filter;
}

// ---------------------------------------------------------------------------------------------------------------
// The one save check

/** What a check asks for besides the body: the name, which a preview does not have. */
interface Wants { name: boolean }
const SAVE: Wants = { name: true };
const PREVIEW: Wants = { name: false };

interface Checked { problems: Record<string, string>; name: string; report: ReportBody | null }

/**
 * Every problem of a sent report, by place: its name (`checkName`), its body (`checkReport` in save mode against the
 * table and the tables it reads from) and, once the body fits and `named` is given, each link condition whose record
 * was not found and each person condition whose person is not one of the app's. `report` is the body as it is stored,
 * null when it does not fit.
 */
function checked(raw: unknown, table: TableDef, tables: ReadonlyMap<string, TableDef>, named: Named | null, wants: Wants): Checked {
  const problems: Record<string, string> = {};
  let name = '';
  if (wants.name) {
    const n = checkName(own(raw, 'name'), 'Report');
    if ('problem' in n) problems.name = n.problem;
    else name = n.name;
  }
  const body = checkReport(raw, table, tables, 'save');
  if (!body.ok) return { problems: { ...problems, ...body.problems }, name, report: null };
  if (named) {
    conditionsOf(body.report).forEach((c, n) => {
      const link = linkOf(c, table, tables);
      if (link && !named.names.get(link.target)?.has(link.id)) problems[`filter.${n}`] = FILTER_MESSAGES.recordGone;
      const person = personOf(c, table, tables);
      if (person && !named.people.has(person)) problems[`filter.${n}`] = PERSON_MESSAGES.gone;
    });
  }
  return { problems, name, report: body.report };
}

const refuseIf = (c: Checked): void => {
  if (Object.keys(c.problems).length > 0) throw invalid(c.problems);
};

/**
 * Checks a sent report against the table as read before any lock, and looks up the records its link conditions name,
 * one read per target table through the record store, and the people its person conditions name, with every problem
 * together. What was found serves the check under the lock and the answer.
 */
async function prepare(
  pool: Db, store: RecordStore, ctx: AccessContext, table: TableDef, raw: unknown, wants: Wants,
): Promise<{ named: Named; report: ReportBody }> {
  const tables = await scopeOf(pool, table);
  const first = checked(raw, table, tables, null, wants);
  if (!first.report) throw invalid(first.problems);
  const named = {
    names: await recordNames(pool, store, ctx, wantedOf(first.report, table, tables)),
    people: await peopleNames(pool, ctx, first.report, table, tables),
  };
  const second = checked(raw, table, tables, named, wants);
  refuseIf(second);
  return { named, report: second.report! };
}

/** The same check again inside the transaction, once the table's row is held, against the table as it is now. */
async function checkUnderLock(client: PoolClient, tableId: string, raw: unknown, named: Named, wants: Wants) {
  const table = (await getTable(client, tableId))!;
  const tables = await scopeOf(client, table);
  const c = checked(raw, table, tables, named, wants);
  refuseIf(c);
  return { table, tables, name: c.name, report: c.report! };
}

// ---------------------------------------------------------------------------------------------------------------
// Confinement and answers

/** The table, when it is one of the caller's app; not_found otherwise, a malformed id included. */
async function ownTable(pool: Db, ctx: AccessContext, tableId: string): Promise<TableDef> {
  const table = isUuid(tableId) ? await getTable(pool, tableId) : null;
  if (!table || table.appId !== ctx.appId) throw notFound();
  return table;
}

/** The table's id, when it is one of the caller's app; not_found otherwise. Reads only the table's row. */
async function ownTableId(pool: Pool, ctx: AccessContext, tableId: string): Promise<string> {
  if (!isUuid(tableId)) throw notFound();
  const { rows } = await pool.query<{ id: string }>('select id from core.tables where id = $1 and app_id = $2', [tableId, ctx.appId]);
  if (!rows[0]) throw notFound();
  return rows[0].id;
}

/** The report, when it is one of a table of the caller's app; not_found otherwise, a malformed id before any query. */
async function ownReport(pool: Pool, ctx: AccessContext, reportId: string): Promise<ReportRow> {
  if (!isUuid(reportId)) throw notFound();
  const { rows } = await pool.query<ReportRow>(
    `select ${REPORT_COLUMNS} from core.reports r join core.tables t on t.id = r.table_id where r.id = $1 and t.app_id = $2`,
    [reportId, ctx.appId],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

async function requireView(ctx: AccessContext, tableId: string): Promise<void> {
  const decision = await authorize(ctx, 'view', tableId);
  if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this table");
}

/**
 * The report, once found in the caller's app and its table is theirs to view, when they may run it (`mayRun`);
 * otherwise not found, exactly as a report that does not exist, before anything else of it is read.
 */
async function runnable(pool: Pool, ctx: AccessContext, reportId: string): Promise<ReportRow> {
  const row = await ownReport(pool, ctx, reportId);
  await requireView(ctx, row.table_id);
  if (!(await mayRun(ctx, row.table_id, row.definition))) throw notFound();
  return row;
}

/** The report as answered: its stored body (named records filled in by the caller), its name, table and version. */
const toDef = (row: { id: string; table_id: string; name: string; version: number }, body: ReportBody): ReportDef =>
  ({ ...body, id: row.id, tableId: row.table_id, version: row.version, name: row.name });

/** A report in a list: a list's shown fields, and the fields it filters, sorts, groups or totals by. */
function toSummary(row: Pick<ReportRow, 'id' | 'table_id' | 'name' | 'kind' | 'definition'>): ReportSummary {
  const columns = [...(columnsOf(row.definition) ?? [])];
  return { id: row.id, tableId: row.table_id, name: row.name, kind: row.kind, columns, uses: [...reportFieldUses(row.definition).uses] };
}

async function reportRows(q: Queryable, tableId: string): Promise<ReportRow[]> {
  const { rows } = await q.query<ReportRow>(
    `select ${REPORT_COLUMNS} from core.reports r where r.table_id = $1 order by r.position, r.id`, [tableId]);
  return rows;
}

async function summaries(q: Queryable, tableId: string): Promise<ReportSummary[]> {
  return (await reportRows(q, tableId)).map(toSummary);
}

/** The rows this person may run (`mayRun`), in their order, each with the definition they are told of (`seenReport`). */
async function seenRows<R extends Pick<ReportRow, 'table_id' | 'definition'>>(ctx: AccessContext, rows: readonly R[]): Promise<R[]> {
  const out: R[] = [];
  for (const row of rows) {
    if (await mayRun(ctx, row.table_id, row.definition)) out.push({ ...row, definition: await seenReport(ctx, row.table_id, row.definition) });
  }
  return out;
}

/** What a page's own filters come to: the conditions to add to the report's, and the words that say what is on (empty when none are). */
export interface PageFilters { extra: Filter; words: string }
const NO_PAGE_FILTERS: PageFilters = { extra: { match: 'all', conditions: [] }, words: '' };

/**
 * A report page's own filters (a date range and pick-lists) as conditions on the table, judged against the table as
 * this person is told of it (`seenTable`), so a field they may not read is refused in the words for a field that is not
 * there. Each record or person picked is named as the asker sees them, for the words. A refusal is `invalid` with
 * `REPORT_FILTER_MESSAGES.title` and each problem under `filters.<n>`.
 */
export async function pageFilters(pool: Pool, store: RecordStore, ctx: AccessContext, table: TableDef, raw: ReportFilters): Promise<PageFilters> {
  if (raw.picks.length === 0 && raw.date === null) return NO_PAGE_FILTERS;
  const seen = await seenTable(ctx, table);
  const checked = checkReportFilters(raw, seen);
  if (!checked.ok) throw new AppError('invalid', REPORT_FILTER_MESSAGES.title, checked.problems);
  if (checked.filter.conditions.length === 0) return NO_PAGE_FILTERS;
  const wanted = new Map<string, Set<string>>();
  const people: string[] = [];
  const targets = new Map<string, string>();
  for (const p of checked.filters.picks) {
    const field = seen.fields.find((f) => f.id === p.fieldId)!;
    const kind = pickKindOf(field);
    if (kind === 'link' && field.config?.kind === 'link') {
      targets.set(field.id, field.config.targetTableId);
      wanted.set(field.config.targetTableId, new Set([...(wanted.get(field.config.targetTableId) ?? []), ...p.values]));
    } else if (kind === 'user') people.push(...p.values);
  }
  const names = await recordNames(pool, store, ctx, wanted);
  const peopleBy = await namesInApp(pool, ctx.accountId, ctx.appId, people);
  const words = reportFiltersWords(checked.filters, seen, (fieldId, value) => {
    const target = targets.get(fieldId);
    return target ? names.get(target)?.get(value) ?? null : peopleBy.get(value) ?? null;
  });
  return { extra: checked.filter, words };
}

/** Runs a body through the record store, which checks it again against the table as it is now; the page's filters add to its own. */
async function runBody(
  store: RecordStore, ctx: AccessContext, table: TableDef, body: ReportBody, page: number, size?: number, filters?: PageFilters,
  only?: ChosenRecords,
): Promise<ReportResult> {
  const extra = filters?.extra;
  const result = body.kind === 'summary' ? await store.summarise(ctx, table, body, extra) : await store.reportPage(ctx, table, body, page, size, extra, only);
  return filters && filters.words !== '' ? { ...result, filtered: filters.words } : result;
}

/** A reorder's ids, lower case, or null when they are not a list of report ids no longer than a table's reports can be. */
function sentIds(raw: unknown): string[] | null {
  const ids = own(raw, 'ids');
  if (!Array.isArray(ids) || ids.length > REPORT_LIMITS.maxReports || !ids.every(isUuid)) return null;
  return ids.map((id) => id.toLowerCase());
}

// ---------------------------------------------------------------------------------------------------------------
// Calls

/** The table a report belongs to, so a route can resolve access from a report id. Null when malformed or unknown. */
export async function tableIdOfReport(pool: Pool, reportId: string, log: StoreLog = NO_LOG): Promise<string | null> {
  return plainlyReports(log, 'read', async () => {
    if (!isUuid(reportId)) return null;
    const { rows } = await pool.query<{ table_id: string }>('select table_id from core.reports where id = $1', [reportId]);
    return rows[0]?.table_id ?? null;
  });
}

/** The table's reports this person may run, by position, then id, each as they are told of it. */
export async function listReports(pool: Pool, ctx: AccessContext, tableId: string, log: StoreLog = NO_LOG): Promise<ReportSummary[]> {
  return plainlyReports(log, 'read', async () => {
    const id = await ownTableId(pool, ctx, tableId);
    await requireView(ctx, id);
    return (await seenRows(ctx, await reportRows(pool, id))).map(toSummary);
  });
}

/**
 * The reports of every table of the app this person may run, each as they are told of it, in one query: tables by
 * lower(name), then id; each table's reports by position, then id.
 */
export async function listAppReports(pool: Pool, ctx: AccessContext, log: StoreLog = NO_LOG): Promise<AppReportSummary[]> {
  return plainlyReports(log, 'read', async () => {
    const decision = await authorize(ctx, 'view', null);
    if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this app");
    const { rows } = await pool.query<ReportRow & { table_name: string }>(
      `select ${REPORT_COLUMNS}, t.name as table_name
         from core.reports r join core.tables t on t.id = r.table_id
        where t.app_id = $1
        order by lower(t.name), t.id, r.position, r.id`, [ctx.appId],
    );
    return (await seenRows(ctx, rows)).map((r) => ({ ...toSummary(r), tableName: r.table_name }));
  });
}

/**
 * A report with its table, as this person is told of them (`seenReport`, `seenTable`); a report they may not run
 * (`mayRun`) is not found, as one that does not exist. The definition is answered as it is stored, even when it no
 * longer fits the table (the designer opens it to fix it); each link condition's record is named, or null when it is
 * gone or out of sight.
 */
export async function readReport(
  pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string,
): Promise<{ report: ReportDef; table: TableDef }> {
  return plainlyReports(store.log, 'read', async () => {
    const row = await runnable(pool, ctx, reportId);
    const table = await getTable(pool, row.table_id);
    if (!table) throw notFound();
    const tables = await scopeOf(pool, table);
    const names = await recordNames(pool, store, ctx, wantedOf(row.definition, table, tables));
    const people = await peopleNames(pool, ctx, row.definition, table, tables);
    const body = await seenReport(ctx, table.id, labelled(row.definition, table, tables, names, people));
    return { report: toDef(row, body), table: await seenTable(ctx, table) };
  });
}

/**
 * Makes a report, last in the table's order. Under the table's row: the check against the table as it is then, the
 * count (at most `REPORT_LIMITS.maxReports`; two creates at once count one after the other), then the insert.
 */
export async function createReport(pool: Db, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown): Promise<ReportDef> {
  return plainlyReports(store.log, 'write', async () => {
    const before = await ownTable(pool, ctx, tableId);
    await requireDesign(ctx, before.id);
    const { named } = await prepare(pool, store, ctx, before, raw, SAVE);
    const id = randomUUID();
    return designTransaction(pool, async (client) => {
      if (!(await lockTables(client, ctx.appId, [before.id])).has(before.id)) throw notFound();
      const now = await checkUnderLock(client, before.id, raw, named, SAVE);
      const { rows } = await client.query<{ n: number; next: number }>(
        'select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from core.reports where table_id = $1', [before.id],
      );
      if (rows[0]!.n >= REPORT_LIMITS.maxReports) throw new AppError('invalid', REPORT_MESSAGES.tooManyReports);
      try {
        await client.query(
          `insert into core.reports (id, table_id, name, kind, definition, position, created_by)
           values ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
          [id, before.id, now.name, now.report.kind, JSON.stringify(now.report), rows[0]!.next, ctx.userId],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('conflict', reportNameTaken(now.name));
        throw err;
      }
      const row = { id, table_id: before.id, name: now.name, version: 1 };
      return toDef(row, labelled(now.report, now.table, now.tables, named.names, named.people));
    });
  });
}

/** The version an update says it started from: a whole number from 1, else its field message. */
function sentVersion(raw: unknown): number {
  const v = own(raw, 'version');
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) return v;
  throw invalid({ version: REPORT_MESSAGES.changed });
}

/**
 * Replaces a report's name and body, from the version the caller started from. A stale save is told so before
 * anything about its body: the version is compared with the stored one first, as read before any lock, and again under
 * the table's row and then the report's, where it is the real guard. Only then is the body checked (before the
 * transaction, and again under the lock against the table as it is then), and written with the version raised by one.
 * A refused update leaves the report as it was.
 */
export async function updateReport(pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, raw: unknown): Promise<ReportDef> {
  return plainlyReports(store.log, 'write', async () => {
    const own = await ownReport(pool, ctx, reportId);
    await requireDesign(ctx, own.table_id);
    const version = sentVersion(raw);
    if (own.version !== version) throw new AppError('conflict', REPORT_MESSAGES.changed);
    const before = await ownTable(pool, ctx, own.table_id);
    const { named } = await prepare(pool, store, ctx, before, raw, SAVE);
    return designTransaction(pool, async (client) => {
      if (!(await lockTables(client, ctx.appId, [own.table_id])).has(own.table_id)) throw notFound();
      const { rows } = await client.query<{ version: number }>(
        'select version from core.reports where id = $1 and table_id = $2 for update', [own.id, own.table_id],
      );
      if (!rows[0]) throw notFound();
      if (rows[0].version !== version) throw new AppError('conflict', REPORT_MESSAGES.changed);
      const now = await checkUnderLock(client, own.table_id, raw, named, SAVE);
      try {
        await client.query(
          `update core.reports set name = $2, kind = $3, definition = $4::jsonb, version = version + 1, updated_at = now()
            where id = $1`,
          [own.id, now.name, now.report.kind, JSON.stringify(now.report)],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('conflict', reportNameTaken(now.name));
        throw err;
      }
      const row = { id: own.id, table_id: own.table_id, name: now.name, version: version + 1 };
      return toDef(row, labelled(now.report, now.table, now.tables, named.names, named.people));
    });
  });
}

/** Deletes a report, under its table's row and then its own. */
export async function deleteReport(pool: Pool, ctx: AccessContext, reportId: string, log: StoreLog = NO_LOG): Promise<void> {
  await plainlyReports(log, 'write', async () => {
    const own = await ownReport(pool, ctx, reportId);
    await requireDesign(ctx, own.table_id);
    await designTransaction(pool, async (client) => {
      if (!(await lockTables(client, ctx.appId, [own.table_id])).has(own.table_id)) throw notFound();
      const { rowCount } = await client.query(
        'select 1 from core.reports where id = $1 and table_id = $2 for update', [own.id, own.table_id],
      );
      if (!rowCount) throw notFound();
      await client.query('delete from core.reports where id = $1', [own.id]);
    });
  });
}

/**
 * Puts the table's reports in the order of `ids`, which must name each of them once, and answers the list in its new
 * order. Under the table's row and then every report row of the table, in id order: the check, then one update.
 */
export async function reorderReports(pool: Pool, ctx: AccessContext, tableId: string, raw: unknown, log: StoreLog = NO_LOG): Promise<ReportSummary[]> {
  return plainlyReports(log, 'write', async () => {
    const id = await ownTableId(pool, ctx, tableId);
    await requireDesign(ctx, id);
    const ids = sentIds(raw);
    if (!ids) throw invalid({ ids: REPORT_MESSAGES.order });
    return designTransaction(pool, async (client) => {
      if (!(await lockTables(client, ctx.appId, [id])).has(id)) throw notFound();
      const { rows } = await client.query<{ id: string }>(
        'select id from core.reports where table_id = $1 order by id for update', [id],
      );
      const have = new Set(rows.map((r) => r.id));
      if (ids.length !== have.size || new Set(ids).size !== ids.length || ids.some((r) => !have.has(r))) {
        throw invalid({ ids: REPORT_MESSAGES.order });
      }
      await client.query(
        `update core.reports r set position = u.position
           from unnest($2::uuid[], $3::int[]) as u(id, position)
          where r.id = u.id and r.table_id = $1`,
        [id, ids, ids.map((_, i) => i)],
      );
      return summaries(client, id);
    });
  });
}

/**
 * Runs a saved report: a list's page `page` of `size` records (the full page when not given), or a summary. The stored
 * definition is checked again by the record store against the table as it is now; one that no longer fits answers
 * `invalid` with `REPORT_MESSAGES.needsFixing` and each problem under its place. The page's own `filters` narrow it
 * further, all of them together with the report's filter (`pageFilters`).
 */
export async function runReport(
  pool: Pool, store: RecordStore, ctx: AccessContext, reportId: string, page: number, size?: number, filters: ReportFilters = { date: null, picks: [] },
  chosen?: readonly string[],
): Promise<ReportResult> {
  return plainlyReports(store.log, 'read', async () => {
    const { body, table } = await storedReport(pool, ctx, reportId);
    // A run of chosen records only: a list's (a summary has no records to choose), and each must be one the caller sees.
    if (chosen !== undefined) {
      if (body.kind !== 'list') throw new AppError('invalid', REPORT_MESSAGES.kind);
      await store.requireInSight(ctx, table, chosen);
    }
    return runBody(store, ctx, table, body, page, size, await pageFilters(pool, store, ctx, table, filters), chosen && { ids: chosen });
  });
}

/**
 * A table's own records as a list, one page of the records with these ids (each one the caller sees), the fields as given
 * (every readable field, in the table's order, when not), in the order of `ids`: what a table's print is read from. Page
 * and size are a report's. Judged and read as a report's run is; it needs the right to export, as a file does.
 */
export async function chosenRecords(
  store: RecordStore, ctx: AccessContext, table: TableDef, ids: readonly string[], columns: unknown, page: number, size?: number,
): Promise<ListResult> {
  return plainlyReports(store.log, 'read', async () => {
    await store.decide(ctx, table, 'export');
    await store.requireInSight(ctx, table, ids);
    const result = await store.reportPage(ctx, table, tableList(table, columns), page, size, undefined, { ids, inOrder: true, wide: true });
    return result;
  });
}

/** A table's records as a list report that is not saved: the given fields (all of them, in the table's order, when none is given), no filter, no sort. */
export function tableList(table: TableDef, columns: unknown): ReportBody & { kind: 'list' } {
  const shown = columns === undefined ? [...table.fields].sort((a, b) => a.position - b.position).map((f) => f.id) : columns;
  return { filter: { match: 'all', conditions: [] }, kind: 'list', columns: shown as string[], sort: [], groupBy: null, totals: [] };
}

/**
 * A saved report as it is run: its name, its stored definition and its table, once the caller is known to be allowed to
 * view it and to run it. Another app's or account's report, a malformed id, one that names nothing and one the caller
 * may not run (`mayRun`) are not found; a caller without `view` on the table is forbidden. The definition is as stored:
 * the record store checks it against the table as it runs, and reads only what the caller may see. The caller answers
 * database errors (`plainlyReports`).
 */
export async function storedReport(pool: Pool, ctx: AccessContext, reportId: string): Promise<{ name: string; body: ReportBody; table: TableDef }> {
  const row = await runnable(pool, ctx, reportId);
  const table = await getTable(pool, row.table_id);
  if (!table) throw notFound();
  return { name: row.name, body: row.definition, table };
}

/** Runs a body as it stands in the designer, checked as a save is but for its name; nothing is stored. */
export async function previewReport(
  pool: Pool, store: RecordStore, ctx: AccessContext, tableId: string, raw: unknown, page: number,
): Promise<ReportResult> {
  return plainlyReports(store.log, 'read', async () => {
    const table = await ownTable(pool, ctx, tableId);
    await requireDesign(ctx, table.id, 'read');
    const { report } = await prepare(pool, store, ctx, table, raw, PREVIEW);
    return runBody(store, ctx, table, report, page);
  });
}
