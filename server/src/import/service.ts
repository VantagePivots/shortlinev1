// A kept import: a spreadsheet file one person uploaded, stored under the import's id, with what its first lines hold
// and the match (or the new table) proposed for it, in core.imports. An import is its uploader's alone: every route
// starts from `ownImport`, which reads it by its id, its uploader and their account, and only while it is kept, so
// anyone else's, a malformed id and an id that names nothing answer alike. What a person is told of the fields a column
// can go into is worked out afresh each time from what the record store lets them write, so a field their role hides is
// named nowhere. The file's bytes are removed only by the sweep, by the claim its upload made: the claim falls due when
// the import stops being kept, or at once when its row is deleted (discarded, or pushed out by a sixth upload), the row
// always first, so no bytes go while a row that names them can be read. An import a live run is adding is changed,
// discarded, pushed out and swept by nothing, and none of those wait for the run.
import type { FieldDef, LinkConfig, TableDef } from '@shortline/shared';
import { fileExtension, type FileKind } from '@shortline/shared/files';
import {
  BY_RECORD_NAME, type ColumnMatch, CSV_SEPARATORS, type CsvSeparator, type ImportCheck, type ImportField, type ImportFormat, type ImportResult, type ImportState,
  type ImportView, type NewFieldKind, type NewTable, IMPORT_LIMITS, IMPORT_MESSAGES, importableFields, type ImportableType,
} from '@shortline/shared/import';
import { isSeeingAs, seeingAsRefusal, type AccessContext } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext, type Caller } from '../access/context.js';
import { seenTable } from '../access/seen.js';
import { withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { type FilesLog, queueRemoval } from '../files/meta.js';
import type { Received } from '../files/receive.js';
import { sniffKind } from '../files/sniff.js';
import type { FileStore } from '../files/store.js';
import { plainly, type PlainWords } from '../forms/service.js';
import { isUuid, notFound } from '../lib/common.js';
import type { RecordStore } from '../records/store.js';
import { getTable } from '../schema/load.js';
import { requireDesign } from '../schema/service.js';
import { fileKey } from '../tenant/names.js';
import { cellText, type ImportCell, isBlankLine, plainText, refuse } from './cells.js';
import { firstLineIsNames, KindGuess, namedColumns, proposeMatch, proposeNewTable } from './guess.js';
import { openSheet, type OpenSheet } from './sheet.js';

export interface ImportDeps { pool: Pool; files: FileStore; store: RecordStore; log: FilesLog; reads: ReadSlots }

/** The files this server process is reading: at most `IMPORT_LIMITS.readsAtOnce`; one more is `busy`, `IMPORT_MESSAGES.busy`. */
export class ReadSlots {
  private held = 0;

  /** Takes a slot; the function returned gives it back, once however often it is called. */
  take(): () => void {
    if (this.held >= IMPORT_LIMITS.readsAtOnce) throw new AppError('busy', IMPORT_MESSAGES.busy);
    this.held += 1;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.held -= 1;
    };
  }
}

/** The text an import's advisory lock is keyed on (`hashtextextended(<it>, 0)`), held by its run for the run's whole life. */
export const importLock = (importId: string): string => `import:${importId}`;

const WORDS: PlainWords = { source: 'import', refused: () => refuse(IMPORT_MESSAGES.unreadable) };

/** The first bytes of an older Office file, which is also what a workbook protected by a password is. */
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/**
 * The kind an import's file is taken as: a CSV file or a workbook, by its bytes and name (`sniffKind`). A workbook
 * protected by a password is no zip but an older Office file under an `.xlsx` name: `protected`. Anything else is
 * `kind`. Whether a zip is a workbook at all is known only once it is opened.
 */
export function importKind(head: Uint8Array, name: string): FileKind {
  const kind = sniffKind(head, name);
  if (kind?.id === 'csv' || kind?.id === 'xlsx') return kind;
  if (fileExtension(name) === 'xlsx' && OLE.every((b, i) => head[i] === b)) throw refuse(IMPORT_MESSAGES.protected);
  throw refuse(IMPORT_MESSAGES.kind);
}

/** What `readSource` found in a sheet: `ImportSource`'s parts read from the lines, and each column's guessed kind. */
export interface SourceRead { firstLineNames: boolean; columns: string[]; sample: string[][]; lines: number; kinds: NewFieldKind[] }

/** What core.imports.source holds. */
interface StoredSource extends SourceRead { sheets: string[]; sheet: number; separator: CsvSeparator | null }
type Setup = { match: ColumnMatch[] } | { newTable: NewTable };

/** The longest a cell of the first lines is shown, before `…`. */
const SAMPLE_CHARS = 200;

/** A cell's text for the first lines: at most `SAMPLE_CHARS` UTF-16 units, never half of a pair, then `…` when it was longer. */
function sampleText(cell: ImportCell): string {
  const text = cellText(cell);
  if (text.length <= SAMPLE_CHARS) return text;
  const end = /[\uD800-\uDBFF]/.test(text[SAMPLE_CHARS - 1] ?? '') ? SAMPLE_CHARS - 1 : SAMPLE_CHARS;
  return `${text.slice(0, end)}…`;
}

/** How many columns a line fills: up to its last cell that holds more than white space. */
const filled = (cells: readonly ImportCell[]): number => {
  for (let i = cells.length - 1; i >= 0; i -= 1) if (plainText(cells[i] ?? null) !== '') return i + 1;
  return 0;
};

/**
 * Reads every line of the sheet once. The first line that is not blank is the names when `firstLineNames` is true, or
 * when it is null and `firstLineIsNames` says so. The width is the widest line's (to its last cell with text); more
 * than `maxColumns` is `tooManyColumns`; more than `maxLines` lines of records is `tooManyLines`, as soon as the count
 * passes it; none is `noLines`. The first `sampleLines` lines are kept as text, each as wide as the widest line.
 */
export async function readSource(open: OpenSheet, sheet: number, firstLineNames: boolean | null): Promise<SourceRead> {
  const numbers = { commaGroups: open.separator !== ';' };
  let names = firstLineNames;
  let first: ImportCell[] | null = null;
  let seenFirst = false;
  let width = 0;
  let lines = 0;
  const kept: ImportCell[][] = [];
  const guesses: KindGuess[] = [];
  for await (const { cells } of open.lines(sheet)) {
    if (isBlankLine(cells)) continue;
    width = Math.max(width, filled(cells));
    if (width > IMPORT_LIMITS.maxColumns) throw refuse(IMPORT_MESSAGES.tooManyColumns);
    if (!seenFirst) {
      seenFirst = true;
      names ??= firstLineIsNames(cells, numbers);
      if (names) {
        first = cells;
        continue;
      }
    }
    lines += 1;
    if (lines > IMPORT_LIMITS.maxLines) throw refuse(IMPORT_MESSAGES.tooManyLines);
    if (kept.length < IMPORT_LIMITS.sampleLines) kept.push(cells);
    cells.forEach((cell, i) => {
      if (cell !== null) (guesses[i] ??= new KindGuess(numbers)).add(cell);
    });
  }
  if (lines === 0) throw refuse(IMPORT_MESSAGES.noLines);
  const across = Array.from({ length: width }, (_, i) => i);
  return {
    firstLineNames: names === true,
    columns: namedColumns(first, width),
    sample: kept.map((cells) => across.map((i) => sampleText(cells[i] ?? null))),
    lines,
    kinds: across.map((i) => guesses[i]?.kind() ?? 'text'),
  };
}

/** What a person is told of a table a file goes into: the fields a column can go into, and why each other field cannot. */
interface TableTarget { kind: 'table'; tableId: string; tableName: string; fields: ImportField[]; cannot: { name: string; why: string }[] }

/** A table of the context's app as stored: a role holder's from the tables their context was read with. Null when it is gone or of another app. */
async function appTable(deps: ImportDeps, ctx: AccessContext, tableId: string): Promise<TableDef | null> {
  const table = ctx.member ? ctx.member.appTables.find((t) => t.id === tableId) ?? null : await getTable(deps.pool, tableId);
  return table && table.appId === ctx.appId ? table : null;
}

/**
 * The fields of the table a column can go into, as the person's `add` decision lets them write them (`bulkAdd`), and
 * why each other field they may see cannot. A link's records are found by their name, then by the text and choice
 * fields of its table the person sees, by position; a link whose table is gone takes no column. A link to a table the
 * person may not view is hidden by their role, so is named nowhere.
 */
async function tableTarget(deps: ImportDeps, ctx: AccessContext, table: TableDef): Promise<TableTarget> {
  const bulk = await deps.store.bulkAdd(ctx, table);
  const split = importableFields(bulk.fields, new Set(), bulk.readOnlyFieldIds);
  const cannot = [...split.cannot];
  const fields: ImportField[] = [];
  for (const f of split.can) {
    const field: ImportField = {
      id: f.id, name: f.name, type: f.type as ImportableType, required: f.required, options: f.type === 'choice' ? [...(f.options ?? [])] : null, link: null,
    };
    if (f.type !== 'link') {
      fields.push(field);
      continue;
    }
    const linked = await appTable(deps, ctx, (f.config as LinkConfig | null)?.targetTableId ?? '');
    if (!linked) {
      cannot.push({ name: f.name, why: IMPORT_MESSAGES.readOnly });
      continue;
    }
    let seen: TableDef;
    try {
      seen = await seenTable(ctx, linked);
    } catch (err) {
      if (err instanceof AppError && err.code === 'not_found') continue;
      throw err;
    }
    const by = seen.fields.filter((x) => x.type === 'text' || x.type === 'choice').sort((a, b) => a.position - b.position);
    fields.push({ ...field, link: { tableName: seen.name, by: [{ fieldId: null, name: BY_RECORD_NAME }, ...by.map((x) => ({ fieldId: x.id, name: x.name }))] } });
  }
  const position = new Map(table.fields.map((f: FieldDef) => [f.name, f.position]));
  cannot.sort((a, b) => (position.get(a.name) ?? 0) - (position.get(b.name) ?? 0));
  return { kind: 'table', tableId: table.id, tableName: table.name, fields, cannot };
}

/** A match as it reads against the fields as they are now: a field that is no longer one of them is skipped, and a `by` its link no longer offers is the record's name. */
function matchNow(match: readonly ColumnMatch[], fields: readonly ImportField[]): ColumnMatch[] {
  return match.map((m) => {
    const field = fields.find((f) => f.id === m.fieldId);
    if (!field) return { column: m.column, fieldId: null, by: null };
    const by = m.by !== null && field.link?.by.some((b) => b.fieldId === m.by) ? m.by : null;
    return { column: m.column, fieldId: field.id, by };
  });
}

/** What core.imports holds of an import, as `ownImport` reads it. */
interface ImportRow {
  id: string; app_id: string; table_id: string | null; file_name: string; format: ImportFormat; size: number;
  state: ImportState; source_version: number; source: StoredSource; setup: Setup; checked: (ImportCheck & Record<string, unknown>) | null;
  result: ImportResult | null;
}
const ROW = 'id, app_id, table_id, file_name, format, size_bytes::int as size, state, source_version, source, setup, checked, result';

/** The import as every route answers it, from its row and the target as it is now (null for a new table). */
function viewOf(row: ImportRow, target: TableTarget | null): ImportView {
  const { sheets, sheet, firstLineNames, columns, sample, lines, separator } = row.source;
  const check = row.checked === null ? null : {
    ready: row.checked.ready, problemLines: row.checked.problemLines, first: row.checked.first, monthFirst: row.checked.monthFirst, rounded: row.checked.rounded,
  };
  return {
    id: row.id, appId: row.app_id, state: row.state, sourceVersion: row.source_version,
    target: target ?? { kind: 'new' },
    source: { format: row.format, fileName: row.file_name, size: row.size, sheets, sheet, firstLineNames, columns, sample, lines, separator },
    match: target && 'match' in row.setup ? matchNow(row.setup.match, target.fields) : null,
    newTable: 'newTable' in row.setup ? row.setup.newTable : null,
    check, result: row.result,
  };
}

const ownRow = async (q: Pool | PoolClient, me: Caller, importId: string): Promise<ImportRow | undefined> => (await q.query<ImportRow>(
  `select ${ROW} from core.imports
   where id = $1 and user_id = $2 and account_id = $3 and created_at > now() - make_interval(hours => $4::int)`,
  [importId, me.userId, me.accountId, IMPORT_LIMITS.keptHours])).rows[0];

/**
 * The caller's own import, while it is kept; `not_found` for anyone else's, a malformed id and an id that names
 * nothing, with one body. One that is `importing` is answered so only while its run is alive: in a transaction of its
 * own, when the run's lock can be taken the run is gone, and the import is set back to `checked`. Neither statement
 * waits: a run that is gone holds no lock.
 */
async function ownImport(deps: ImportDeps, me: Caller, importId: string): Promise<ImportRow> {
  if (!isUuid(importId)) throw notFound();
  const row = await ownRow(deps.pool, me, importId);
  if (!row) throw notFound();
  if (row.state !== 'importing') return row;
  const now = await withTransaction(deps.pool, async (client) => {
    const { rows } = await client.query<{ got: boolean }>('select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as got', [importLock(row.id)]);
    if (!rows[0]?.got) return row;
    await client.query(`update core.imports set state = 'checked' where id = $1 and state = 'importing'`, [row.id]);
    return ownRow(client, me, row.id);
  });
  if (!now) throw notFound();
  return now;
}

/**
 * Where the import goes, for its uploader as they are now: the app's context (an app that is gone or no longer theirs is
 * `not_found`), and for a table, the table, which must still be one of that app that they may see. While they see the
 * app as a role the import is not theirs: a read is `not_found`, anything else the seeing refusal.
 */
async function placeOf(deps: ImportDeps, me: Caller, row: ImportRow, use: 'read' | 'write'): Promise<{ ctx: AccessContext; table: TableDef | null }> {
  let ctx: AccessContext;
  let table: TableDef | null = null;
  if (row.table_id === null) {
    ctx = await resolveAppContext(deps.pool, me, row.app_id, { log: deps.log });
  } else {
    ({ ctx, table } = await resolveTableContext(deps.pool, me, row.table_id, deps.log));
    if (ctx.appId !== row.app_id) throw notFound();
  }
  if (isSeeingAs(ctx)) throw use === 'read' ? notFound() : seeingAsRefusal();
  return { ctx, table };
}

/** An import's row as it is deleted: whose files to let go. */
interface GoneImport { id: string; account_id: string; problems_file_id: string | null }

/**
 * Makes the claims of a deleted import's files due now, for the next sweep: its own file and its problem file. Called
 * once the row's delete has committed, so no bytes go while a row names them; should this fail, the claims fall due when
 * the import would have stopped being kept, and the sweep takes the files then.
 */
async function letFilesGo(deps: ImportDeps, gone: GoneImport): Promise<void> {
  for (const fileId of [gone.id, gone.problems_file_id]) if (fileId !== null) await queueRemoval(deps.pool, gone.account_id, fileId, deps.log);
}

const finished = () => new AppError('conflict', IMPORT_MESSAGES.finished);
const beingAdded = () => new AppError('conflict', IMPORT_MESSAGES.importing);
const sourceChanged = () => new AppError('conflict', IMPORT_MESSAGES.sourceChanged);

/** The refusal of a change to an import that is finished or that a run is adding, by the state it was read in. */
function refuseUnlessOpen(state: ImportState): void {
  if (state === 'imported') throw finished();
  if (state === 'importing') throw beingAdded();
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSeparator = (v: unknown): v is CsvSeparator => (CSV_SEPARATORS as readonly unknown[]).includes(v);

/**
 * How a body asks the file to be read: a sheet of the file (0 for a CSV file), whether the first line holds names
 * (anything but a boolean reads as true), and for a CSV file a separator, the one the import holds when left out. A
 * sheet that names none of the file's, or a separator that is none of the three or is sent for a workbook, is refused
 * with every field message at once.
 */
function sourceAsked(body: Record<string, unknown>, source: StoredSource, format: ImportFormat): { sheet: number; firstLineNames: boolean; separator?: CsvSeparator } {
  const fields: Record<string, string> = {};
  const { sheet, separator } = body;
  if (typeof sheet !== 'number' || !Number.isInteger(sheet) || sheet < 0 || sheet >= Math.max(1, source.sheets.length)) fields.sheet = IMPORT_MESSAGES.sheet;
  if (separator !== undefined && (format !== 'csv' || !isSeparator(separator))) fields.separator = IMPORT_MESSAGES.separator;
  if (Object.keys(fields).length > 0) throw new AppError('invalid', 'Some fields need attention', fields);
  const using = isSeparator(separator) ? separator : source.separator;
  return { sheet: sheet as number, firstLineNames: typeof body.firstLineNames === 'boolean' ? body.firstLineNames : true, ...(using === null ? {} : { separator: using }) };
}

/**
 * Who may import here, asked before any byte of a file is read: into a table, whoever the record store lets add to it
 * (`bulkAdd`, with its own refusal); a new table, whoever designs the app (`requireDesign`). Nobody while seeing the app
 * as a role.
 */
export async function mayImport(deps: ImportDeps, me: Caller, place: { tableId: string } | { appId: string }): Promise<{ ctx: AccessContext; table: TableDef | null }> {
  return plainly(deps.log, 'read', async () => {
    if ('tableId' in place) {
      const { ctx, table } = await resolveTableContext(deps.pool, me, place.tableId, deps.log);
      if (isSeeingAs(ctx)) throw seeingAsRefusal();
      await deps.store.bulkAdd(ctx, table);
      return { ctx, table };
    }
    const ctx = await resolveAppContext(deps.pool, me, place.appId, { log: deps.log });
    await requireDesign(ctx, null);
    return { ctx, table: null };
  }, WORDS);
}

/**
 * Keeps a received file as an import of its uploader: with a read slot, the file is opened and its first sheet read
 * once, whole (`readSource`); then, for a table, the match proposed against the fields the person may write, or for a
 * new table its fields proposed; then the row. Anything that fails is thrown before the row is written, and the caller
 * removes the file.
 */
export async function createImport(deps: ImportDeps, me: Caller, at: { ctx: AccessContext; table: TableDef | null }, file: Received): Promise<ImportView> {
  return plainly(deps.log, 'write', async () => {
    const format: ImportFormat = file.kind.id === 'xlsx' ? 'xlsx' : 'csv';
    const release = deps.reads.take();
    let source: StoredSource;
    try {
      const open = await openSheet(deps.files, fileKey(at.ctx.accountId, file.id), format);
      source = { sheets: open.sheets, sheet: 0, separator: open.separator, ...await readSource(open, 0, null) };
    } finally {
      release();
    }
    const target = at.table ? await tableTarget(deps, at.ctx, at.table) : null;
    const setup: Setup = target
      ? { match: proposeMatch(source.columns, source.kinds, target.fields) }
      : { newTable: proposeNewTable(file.name, source.columns, source.kinds) };
    const { row, pushed } = await withTransaction(deps.pool, async (client) => {
      const { rows } = await client.query<ImportRow>(
        `insert into core.imports (id, account_id, user_id, app_id, table_id, file_name, format, size_bytes, source, setup)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)
         returning ${ROW}`,
        [file.id, at.ctx.accountId, me.userId, at.ctx.appId, at.table?.id ?? null, file.name, format, file.size, JSON.stringify(source), JSON.stringify(setup)],
      );
      // The file's claim falls due when the import stops being kept, not sooner: the upload began before this row.
      await client.query(
        `insert into core.file_removals (file_id, account_id, not_before) values ($1, $2, now() + make_interval(hours => $3::int))
         on conflict (file_id) do update set not_before = greatest(core.file_removals.not_before, excluded.not_before)`,
        [file.id, at.ctx.accountId, IMPORT_LIMITS.keptHours],
      );
      // The person's imports beyond the newest `keptPerPerson`, but for one a run is adding.
      const out = await client.query<GoneImport>(
        `delete from core.imports
         where user_id = $1 and state <> 'importing' and id in (
           select id from core.imports where user_id = $1 and state <> 'importing' order by created_at desc, id desc offset $2)
         returning id, account_id, problems_file_id`,
        [me.userId, IMPORT_LIMITS.keptPerPerson],
      );
      return { row: rows[0]!, pushed: out.rows };
    });
    for (const gone of pushed) await letFilesGo(deps, gone);
    return viewOf(row, target);
  }, WORDS);
}

/** The caller's import as it stands, with the fields it can go into as they are now. */
export async function readImport(deps: ImportDeps, me: Caller, importId: string): Promise<ImportView> {
  return plainly(deps.log, 'read', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx, table } = await placeOf(deps, me, row, 'read');
    return viewOf(row, table ? await tableTarget(deps, ctx, table) : null);
  }, WORDS);
}

/**
 * Reads the import's file again as the body asks (`sourceAsked`), for the reading of it the page holds: the body's
 * `sourceVersion` must be the import's, else nothing is read and the answer is `sourceChanged`. With a read slot the
 * file is opened and read whole; the match (or the new table) is then proposed afresh, the import is `uploaded` with no
 * check, its version is raised, and its problem file, if it had one, is let go. Nothing is written unless all of that
 * succeeds, and the one write is a compare-and-set on the version and the state, so of two reads sent for one version
 * only one goes through.
 */
export async function setSource(deps: ImportDeps, me: Caller, importId: string, raw: unknown): Promise<ImportView> {
  return plainly(deps.log, 'write', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx, table } = await placeOf(deps, me, row, 'write');
    refuseUnlessOpen(row.state);
    const body = isObject(raw) ? raw : {};
    if (body.sourceVersion !== row.source_version) throw sourceChanged();
    const asked = sourceAsked(body, row.source, row.format);
    // What the person may write is asked before the file is read: one who may no longer add is refused at once.
    const target = table ? await tableTarget(deps, ctx, table) : null;
    const release = deps.reads.take();
    let source: StoredSource;
    try {
      const open = await openSheet(deps.files, fileKey(ctx.accountId, row.id), row.format, asked.separator);
      source = { sheets: open.sheets, sheet: asked.sheet, separator: open.separator, ...await readSource(open, asked.sheet, asked.firstLineNames) };
    } finally {
      release();
    }
    const setup: Setup = target
      ? { match: proposeMatch(source.columns, source.kinds, target.fields) }
      : { newTable: proposeNewTable(row.file_name, source.columns, source.kinds) };
    // A row a run has claimed is passed over, not waited for.
    const { rows } = await deps.pool.query<ImportRow & { replaced: string | null }>(
      `with old as (select problems_file_id from core.imports where id = $1 and state in ('uploaded', 'checked') for update)
       update core.imports set source = $2::jsonb, setup = $3::jsonb, state = 'uploaded', checked = null, problems_file_id = null,
         source_version = source_version + 1
       from old where id = $1 and state in ('uploaded', 'checked') and source_version = $4
       returning ${ROW}, old.problems_file_id as replaced`,
      [row.id, JSON.stringify(source), JSON.stringify(setup), row.source_version],
    );
    const updated = rows[0];
    if (!updated) {
      const now = await ownRow(deps.pool, me, row.id);
      if (!now) throw notFound();
      refuseUnlessOpen(now.state);
      throw sourceChanged();
    }
    if (updated.replaced !== null) await queueRemoval(deps.pool, ctx.accountId, updated.replaced, deps.log);
    return viewOf(updated, target);
  }, WORDS);
}

/**
 * Deletes the caller's import and lets its files go (`letFilesGo`), the row first. One a run is adding is not deleted:
 * the delete passes it over rather than waiting for the run, and the answer is `importing`.
 */
export async function discardImport(deps: ImportDeps, me: Caller, importId: string): Promise<void> {
  return plainly(deps.log, 'write', async () => {
    const row = await ownImport(deps, me, importId);
    await placeOf(deps, me, row, 'write');
    if (row.state === 'importing') throw beingAdded();
    const { rows } = await deps.pool.query<GoneImport>(
      `delete from core.imports where id = $1 and state <> 'importing' returning id, account_id, problems_file_id`, [row.id]);
    const gone = rows[0];
    if (!gone) {
      if ((await ownRow(deps.pool, me, row.id))?.state === 'importing') throw beingAdded();
      throw notFound();
    }
    await letFilesGo(deps, gone);
  }, WORDS);
}
