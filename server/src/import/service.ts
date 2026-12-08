// A kept import: a spreadsheet file one person uploaded, stored under the import's id, with what its first lines hold
// and the match (or the new table) proposed for it, in core.imports. An import is its uploader's alone: every route
// starts from `ownImport`, which reads it by its id, its uploader and their account, and only while it is kept, so
// anyone else's, a malformed id and an id that names nothing answer alike. What a person is told of the fields a column
// can go into is worked out afresh each time from what the record store lets them write, so a field their role hides is
// named nowhere. The file's bytes are kept by the claim its upload made, which falls due when the import stops being
// kept, for the sweep; when its row is deleted (discarded, or pushed out by a sixth upload) the bytes and the claim are
// removed at once, the row always first, so no bytes go while a row that names them can be read. An import a live run is adding is changed,
// discarded, pushed out and swept by nothing, and none of those wait for the run (a change whose statement began just
// before the run's claim committed waits for the row at most `ROW_WAIT_MS`). A run adds the lines its import's check
// called ready, all of them or none, in one transaction (for a new table, with the table and its fields), under its
// uploader's rights as they are when it starts; it keeps its file from the sweep while it reads it. That transaction
// takes the import's row, then the table's `core.tables` row `for share` (the lock order of schema/service.ts, extended:
// an import's row first, then design rows in their order), so the table's design cannot change while its lines go in. A check leaves a
// file of the lines that are not ready (its problem file), stored under an id of its own that is claimed before a byte
// of it is stored: the claim falls due a day after the check, as any upload's does (`FILE_LIMITS.pendingHours`, no
// shorter than `IMPORT_LIMITS.keptHours`); it is removed at once when the next check or a new reading of the file
// replaces it, or the import's row is discarded or pushed out; when the sweep deletes a day-old import its claim (and
// that of the import's own file) falls due in the same statement, and the next sweep removes the bytes. A file the row
// does not name is never sent.
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { FieldDef, LinkConfig, TableDef } from '@shortline/shared';
import { cleanFileName, FILE_UNREADABLE, fileExtension, type FileKind } from '@shortline/shared/files';
import {
  BY_RECORD_NAME, type ColumnMatch, CSV_SEPARATORS, type CsvSeparator, type ImportCheck, type ImportField, type ImportFormat, type ImportResult, type ImportState,
  type ImportProblem, type ImportView, type NewFieldKind, type NewTable, IMPORT_LIMITS, IMPORT_MESSAGES, importableFields, type ImportableType,
  moreProblemsText, PROBLEM_COLUMNS, problemText, tableNameTaken,
} from '@shortline/shared/import';
import { isSeeingAs, seeingAsRefusal, type AccessContext } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext, type Caller } from '../access/context.js';
import { seenTable } from '../access/seen.js';
import { automationsSetOffByAdding, automationsTold } from '../automations/service.js';
import { importFitsText } from '@shortline/shared/billing';
import { CapReached, counterOf, reserve, roomOf, whoIs } from '../billing/counts.js';
import { requireOpen } from '../billing/gate.js';
import { rollbackFailure, transactionOn, withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { csvCell } from '../export/csv.js';
import { type ExportCell, numberCell } from '../export/rows.js';
import { Sink } from '../export/sink.js';
import { abandonUpload, claimUpload, failureDetails, type FilesLog } from '../files/meta.js';
import type { Received } from '../files/receive.js';
import { sniffKind } from '../files/sniff.js';
import { FileMissing, type FileStore, FileTooLarge, type ReadFile } from '../files/store.js';
import { plainly, type PlainWords } from '../forms/service.js';
import { appChanging, isUuid, notFound, pgCode } from '../lib/common.js';
import { labelField } from '../records/readPlan.js';
import { BULK_BATCH, type BulkAdd, type BulkCheck, type RecordStore } from '../records/store.js';
import { validateRecordInput } from '../records/validate.js';
import { getTable, getTables } from '../schema/load.js';
import { addField, createTable, designError, requireDesign } from '../schema/service.js';
import { fileKey } from '../tenant/names.js';
import { cellText, type ImportCell, isBlankLine, plainText, type ReadPace, refuse, type SheetLine } from './cells.js';
import { firstLineIsNames, KindGuess, namedColumns, proposeMatch, proposeNewTable } from './guess.js';
import { checkedMatch, checkedNewTable, type JudgedColumn, judgeLine, LinkFinder, shortText } from './judge.js';
import { openSheet, type OpenSheet } from './sheet.js';

export interface ImportDeps { pool: Pool; files: FileStore; store: RecordStore; log: FilesLog; reads: ReadSlots }

/**
 * The files this server process is reading: at most `IMPORT_LIMITS.readsAtOnce`, and at most
 * `IMPORT_LIMITS.readsPerAccount` for one account, so one account's people cannot keep everyone else's out; one more
 * is `busy`, `IMPORT_MESSAGES.busy`. A slot taken for an import's run remembers that import (`runs`), so a second run of
 * it can be told the import is being added rather than that files are being read. `clock` (milliseconds) times each
 * reading of a file (`ReadTime`); a test gives one it moves.
 */
export class ReadSlots {
  private held = 0;
  private readonly byAccount = new Map<string, number>();
  /** The imports whose run holds a slot, each with how many of its runs do. */
  private readonly running = new Map<string, number>();

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /**
   * Takes a slot for one of the account's reads, for the run of the import `run` when given; the function returned gives
   * it back, once however often it is called.
   */
  take(accountId: string, run?: string): () => void {
    const theirs = this.byAccount.get(accountId) ?? 0;
    if (this.held >= IMPORT_LIMITS.readsAtOnce || theirs >= IMPORT_LIMITS.readsPerAccount) throw new AppError('busy', IMPORT_MESSAGES.busy);
    this.held += 1;
    this.byAccount.set(accountId, theirs + 1);
    if (run !== undefined) this.running.set(run, (this.running.get(run) ?? 0) + 1);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.held -= 1;
      const left = (this.byAccount.get(accountId) ?? 1) - 1;
      if (left > 0) this.byAccount.set(accountId, left);
      else this.byAccount.delete(accountId);
      if (run === undefined) return;
      const runs = (this.running.get(run) ?? 1) - 1;
      if (runs > 0) this.running.set(run, runs);
      else this.running.delete(run);
    };
  }

  /** Whether a run of this import holds a slot: it is reading the import's file or adding its lines. */
  runs(importId: string): boolean {
    return this.running.has(importId);
  }

  /** The time of one reading of a file, from nothing. */
  time(): ReadTime {
    return new ReadTime(this.clock);
  }
}

/**
 * The time one reading of a file has used: the reader's own work while it opens the file and gives each line, and not
 * the time its caller spends between lines (judging them, asking the record store, adding records), nor the time the
 * reader waits away from its work (`pace`): the turns it gives other requests, the stored file being fetched, a piece
 * of a workbook being inflated. Each wait first counts the work before it, so a reader that passes many lines without
 * giving one (blank lines) is counted, and stopped, at each turn it gives. Past `IMPORT_LIMITS.readMs` the reading is
 * stopped and the file refused, `IMPORT_MESSAGES.tooSlow`.
 */
class ReadTime {
  private used = 0;
  /** When the work now being counted began; null while nothing is counted. */
  private since: number | null = null;

  constructor(private readonly clock: () => number) {}

  private start(): void {
    this.since = this.clock();
  }

  /** Counts the work since `start`, and refuses the file once the reading's time is used. */
  private stop(): void {
    if (this.since !== null) this.used += this.clock() - this.since;
    this.since = null;
    if (this.used > IMPORT_LIMITS.readMs) throw tooSlow();
  }

  /** How the reader waits away from its work: the work before the wait counted (and refused when past the limit), the wait not. */
  readonly pace: ReadPace = {
    away: async <T>(wait: () => Promise<T>): Promise<T> => {
      const counting = this.since !== null;
      this.stop();
      try {
        return await wait();
      } finally {
        if (counting) this.start();
      }
    },
  };

  /** `work`'s result, its time counted. */
  async timed<T>(work: () => Promise<T>): Promise<T> {
    this.start();
    const result = await work();
    this.stop();
    return result;
  }

  /** `lines` as they come, the time of getting each counted; once past the limit the reader is stopped and the file refused. */
  async *lines<T>(lines: AsyncGenerator<T>): AsyncGenerator<T> {
    try {
      for (;;) {
        this.start();
        const next = await lines.next();
        this.stop();
        if (next.done) return;
        yield next.value;
      }
    } finally {
      this.since = null;
      await lines.return(undefined);
    }
  }
}

const tooSlow = () => refuse(IMPORT_MESSAGES.tooSlow);
const isTooSlow = (err: unknown): boolean => err instanceof AppError && err.message === IMPORT_MESSAGES.tooSlow;

/**
 * Opens an import's stored file for one reading of it, that reading's time counted (`ReadTime`): the one place an
 * import's file is opened and its lines read. A fault of the reader's own (not a refusal) leaves a line in the log,
 * naming the file, before the file is answered as one that cannot be read.
 */
async function openImport(deps: ImportDeps, accountId: string, fileId: string, format: ImportFormat, separator?: CsvSeparator): Promise<OpenSheet> {
  const time = deps.reads.time();
  const fault = (err: unknown) => deps.log.error(failureDetails(fileId, err), 'import file not read: a fault of the reader');
  const open = await time.timed(() => openSheet(deps.files, fileKey(accountId, fileId), format, separator, fault, time.pace));
  return { ...open, lines: (sheet) => time.lines(open.lines(sheet)) };
}

/** The text an import's advisory lock is keyed on (`hashtextextended(<it>, 0)`), held by its run for the run's whole life. */
export const importLock = (importId: string): string => `import:${importId}`;
/** The text one person's uploads are kept under, one at a time, for the length of the transaction that keeps each. */
const uploaderLock = (userId: string): string => `imports-of:${userId}`;

const WORDS: PlainWords = { source: 'import', refused: () => refuse(IMPORT_MESSAGES.unreadable) };

/** The first bytes of an older Office file: an older Excel workbook (.xls), and also a workbook protected by a password. */
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/**
 * The kind an import's file is taken as: a CSV file or a workbook, by its bytes and name (`sniffKind`). An older Office
 * file under an `.xlsx` name is `protected`: an older Excel workbook renamed and a workbook protected by a password both
 * begin so, and the words name both. Anything else is `kind`. Whether a zip is a workbook at all is known only once it is opened.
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
    sample: kept.map((cells) => across.map((i) => shortText(cellText(cells[i] ?? null)))),
    lines,
    kinds: across.map((i) => guesses[i]?.kind() ?? 'text'),
  };
}

const noLines = (err: unknown): boolean => err instanceof AppError && err.message === IMPORT_MESSAGES.noLines;

/**
 * A file as it is first read: a CSV file's lines, or a workbook's first sheet that has lines (`readSource`), each sheet
 * before it passed over when it has none. A workbook none of whose sheets has a line is `noSheetLines`; a CSV file with
 * none is `noLines`. Any other refusal of a sheet is the file's.
 */
async function firstSource(open: OpenSheet): Promise<StoredSource> {
  const base = { sheets: open.sheets, separator: open.separator };
  if (open.sheets.length === 0) return { ...base, sheet: 0, ...await readSource(open, 0, null) };
  for (let sheet = 0; sheet < open.sheets.length; sheet += 1) {
    try {
      return { ...base, sheet, ...await readSource(open, sheet, null) };
    } catch (err) {
      if (!noLines(err)) throw err;
    }
  }
  throw refuse(IMPORT_MESSAGES.noSheetLines);
}

/**
 * Whether the person can find a table's records by their name: they see the field the records are named by, or the
 * table has none and its records are named alike for everyone. A name made of a field hidden from them is a name they
 * cannot read, so a text that is the name would match nothing.
 */
function namedFor(table: TableDef, seen: TableDef): boolean {
  const named = labelField(table);
  return named === null || seen.fields.some((f) => f.id === named.id);
}

/** What a person is told of a table a file goes into: the fields a column can go into, and why each other field cannot. */
interface TableTarget { kind: 'table'; tableId: string; tableName: string; fields: ImportField[]; cannot: { name: string; why: string }[] }

/** A table of the context's app as stored: a role holder's from the tables their context was read with. Null when it is gone or of another app. */
async function appTable(deps: ImportDeps, ctx: AccessContext, tableId: string): Promise<TableDef | null> {
  const table = ctx.member ? ctx.member.appTables.find((t) => t.id === tableId) ?? null : await getTable(deps.pool, tableId);
  return table && table.appId === ctx.appId ? table : null;
}

/**
 * The fields of the table a column can go into, as the person's `add` decision lets them write them (`bulkCheck`), and
 * why each other field they may see cannot. A link's records are found by their name (unless the person cannot read
 * it, `namedFor`), then by the text and choice fields of its table the person sees, by position; a link with none of
 * these, or whose table is gone, takes no column. A link to a table the person may not view is hidden by their role, so
 * is named nowhere.
 */
async function tableTarget(deps: ImportDeps, ctx: AccessContext, table: TableDef): Promise<TableTarget> {
  return targetOf(deps, ctx, table, await deps.store.bulkCheck(ctx, table));
}

/** `tableTarget` from the `add` decision already asked. */
async function targetOf(deps: ImportDeps, ctx: AccessContext, table: TableDef, bulk: BulkCheck): Promise<TableTarget> {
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
      cannot.push({ name: f.name, why: IMPORT_MESSAGES.notFindable });
      continue;
    }
    let seen: TableDef;
    try {
      seen = await seenTable(ctx, linked);
    } catch (err) {
      if (err instanceof AppError && err.code === 'not_found') continue;
      throw err;
    }
    const by = [
      ...(namedFor(linked, seen) ? [{ fieldId: null, name: BY_RECORD_NAME }] : []),
      ...seen.fields.filter((x) => x.type === 'text' || x.type === 'choice').sort((a, b) => a.position - b.position).map((x) => ({ fieldId: x.id, name: x.name })),
    ];
    if (by.length === 0) cannot.push({ name: f.name, why: IMPORT_MESSAGES.notFindable });
    else fields.push({ ...field, link: { tableName: seen.name, by } });
  }
  const position = new Map(table.fields.map((f: FieldDef) => [f.name, f.position]));
  cannot.sort((a, b) => (position.get(a.name) ?? 0) - (position.get(b.name) ?? 0));
  return { kind: 'table', tableId: table.id, tableName: table.name, fields, cannot };
}

/**
 * A match as it reads against the fields as they are now: a field that is no longer one of them is skipped, and a `by`
 * its link no longer offers is the record's name, or, when that is not offered either, the column is not matched.
 */
function matchNow(match: readonly ColumnMatch[], fields: readonly ImportField[]): ColumnMatch[] {
  return match.map((m) => {
    const field = fields.find((f) => f.id === m.fieldId);
    const offers = (by: string | null) => field?.link?.by.some((b) => b.fieldId === by) ?? false;
    const by = m.by !== null && offers(m.by) ? m.by : null;
    if (!field || (field.link && !offers(by))) return { column: m.column, fieldId: null, by: null };
    return { column: m.column, fieldId: field.id, by };
  });
}

/** A check as stored: the automations it tells of are the table's as the import is answered, never stored. */
type StoredCheck = Omit<ImportCheck, 'automations' | 'automationCount'>;

/** What core.imports holds of an import, as `ownImport` reads it. */
interface ImportRow {
  id: string; app_id: string; table_id: string | null; file_name: string; format: ImportFormat; size: number;
  state: ImportState; source_version: number; source: StoredSource; setup: Setup; checked: (StoredCheck & Record<string, unknown>) | null;
  result: ImportResult | null; problems_file_id: string | null; checks: number; created_at: Date; time_zone: string;
}
const ROW = `id, app_id, table_id, file_name, format, size_bytes::int as size, state, source_version, source, setup, checked, result, problems_file_id, checks,
  created_at, coalesce((select a.time_zone from core.accounts a where a.id = core.imports.account_id), 'UTC') as time_zone`;

/** A moment as the day and time an account reads it, to the minute (`2026-12-09 14:05`; seconds are cut, never rounded up). UTC for a zone the runtime does not know. */
function minuteIn(timeZone: string, at: Date): string {
  const format = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year').padStart(4, '0')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  };
  try {
    return format(timeZone);
  } catch {
    return format('UTC');
  }
}

/** Until when a finished import's problem file can be downloaded: as long as the import is kept, a day after its upload. Null while it is not finished, or when its check left no file. */
function problemsKeptUntil(row: ImportRow): string | null {
  if (row.state !== 'imported' || row.problems_file_id === null) return null;
  return minuteIn(row.time_zone, new Date(row.created_at.getTime() + IMPORT_LIMITS.keptHours * 3_600_000));
}

/** The import as every route answers it, from its row and the target as it is now (null for a new table). */
function viewOf(row: ImportRow, target: TableTarget | null, automations: Automations): ImportView {
  const { sheets, sheet, firstLineNames, columns, sample, lines, separator } = row.source;
  const check = row.checked === null ? null : {
    ready: row.checked.ready, problemLines: row.checked.problemLines, first: row.checked.first, monthFirst: row.checked.monthFirst, rounded: row.checked.rounded,
    automationCount: automations.count, automations: [...automations.names],
    ...(row.checked.room === undefined ? {} : { room: row.checked.room }),
  };
  return {
    id: row.id, appId: row.app_id, state: row.state, sourceVersion: row.source_version,
    target: target ?? { kind: 'new' },
    source: { format: row.format, fileName: row.file_name, size: row.size, sheets, sheet, firstLineNames, columns, sample, lines, separator },
    match: target && 'match' in row.setup ? matchNow(row.setup.match, target.fields) : null,
    newTable: 'newTable' in row.setup ? row.setup.newTable : null,
    check, result: row.result, problemsKeptUntil: problemsKeptUntil(row),
  };
}

/** The automations records added to the table can set off: how many, and their names for a designer (`automationsSetOffByAdding`). */
type Automations = { count: number; names: readonly string[] };
const NO_AUTOMATIONS: Automations = { count: 0, names: [] };

/**
 * `viewOf`, with the automations records added to the table can set off as they are now, once the import is checked:
 * none for a new table, which has none, and no statement before a check.
 */
async function answer(deps: ImportDeps, ctx: AccessContext, row: ImportRow, target: TableTarget | null): Promise<ImportView> {
  return viewOf(row, target, row.checked !== null && target ? await automationsSetOffByAdding(deps.pool, ctx, target.tableId, deps.log) : NO_AUTOMATIONS);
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
 * Removes the bytes of a file no row names any longer, and then its claim (`abandonUpload`): called once the change that
 * dropped it has committed, so no bytes go while a row that names them can be read (a download already under way keeps
 * what it opened). Never throws: should the bytes or the claim stay, the sweep takes them when the claim falls due.
 */
const removeNow = (deps: ImportDeps, accountId: string, fileId: string): Promise<void> => abandonUpload(deps.pool, deps.files, accountId, fileId, deps.log);

/** Removes a deleted import's files at once (`removeNow`): its own file and its problem file. */
async function letFilesGo(deps: ImportDeps, gone: GoneImport): Promise<void> {
  for (const fileId of [gone.id, gone.problems_file_id]) if (fileId !== null) await removeNow(deps, gone.account_id, fileId);
}

const finished = () => new AppError('conflict', IMPORT_MESSAGES.finished);
const beingAdded = () => new AppError('conflict', IMPORT_MESSAGES.importing);
const sourceChanged = () => new AppError('conflict', IMPORT_MESSAGES.sourceChanged);

/** The refusal of a change to an import that is finished or that a run is adding, by the state it was read in. */
function refuseUnlessOpen(state: ImportState): void {
  if (state === 'imported') throw finished();
  if (state === 'importing') throw beingAdded();
}

/** How long a change to an import waits for its row before it reads the row again: far longer than any write to the row but a run's takes. */
const ROW_WAIT_MS = 2000;

/**
 * Sends one statement that writes an import's row, waiting at most `ROW_WAIT_MS` for the row. Its rows, or null when
 * it gave up: the row is held by a run's work, whose claim committed just after the statement began.
 */
async function briefly<R extends object>(pool: Pool, sql: string, params: unknown[]): Promise<R[] | null> {
  try {
    return await withTransaction(pool, async (client) => {
      await client.query(`set local lock_timeout = ${ROW_WAIT_MS}`);
      return (await client.query<R>(sql, params)).rows;
    });
  } catch (err) {
    if (pgCode(err) === '55P03') return null;
    throw err;
  }
}

/** The answer to a write that gave up waiting for its import's row (`briefly`), by the row as it is now. */
async function afterWaiting(deps: ImportDeps, me: Caller, importId: string): Promise<never> {
  const now = await ownRow(deps.pool, me, importId);
  if (!now) throw notFound();
  refuseUnlessOpen(now.state);
  throw appChanging();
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
 * (`bulkCheck`, with its own refusal); a new table, whoever designs the app (`requireDesign`). Nobody while seeing the app
 * as a role.
 */
export async function mayImport(deps: ImportDeps, me: Caller, place: { tableId: string } | { appId: string }): Promise<{ ctx: AccessContext; table: TableDef | null }> {
  return plainly(deps.log, 'read', async () => {
    if ('tableId' in place) {
      const { ctx, table } = await resolveTableContext(deps.pool, me, place.tableId, deps.log);
      if (isSeeingAs(ctx)) throw seeingAsRefusal();
      await deps.store.bulkCheck(ctx, table);
      return { ctx, table };
    }
    const ctx = await resolveAppContext(deps.pool, me, place.appId, { log: deps.log });
    await requireDesign(ctx, null);
    return { ctx, table: null };
  }, WORDS);
}

/**
 * Keeps a received file as an import of its uploader. Who may import, and into what, is asked again first, `at` being
 * what was asked before the body (which may take a long while) was read: a role changed meanwhile is the role as it is
 * now. Then, with a read slot, the file is opened and its first sheet that has lines read once, whole (`firstSource`); then, for a
 * table, the match proposed against the fields the person may write, or for a new table its fields proposed; then the
 * row. Anything that fails is thrown before the row is written, and the caller removes the file.
 */
export async function createImport(deps: ImportDeps, me: Caller, before: { ctx: AccessContext; table: TableDef | null }, file: Received): Promise<ImportView> {
  return plainly(deps.log, 'write', async () => {
    const at = await mayImport(deps, me, before.table ? { tableId: before.table.id } : { appId: before.ctx.appId });
    const format: ImportFormat = file.kind.id === 'xlsx' ? 'xlsx' : 'csv';
    const release = deps.reads.take(at.ctx.accountId);
    let source: StoredSource;
    try {
      const open = await openImport(deps, at.ctx.accountId, file.id, format);
      source = await firstSource(open);
    } finally {
      release();
    }
    const target = at.table ? await tableTarget(deps, at.ctx, at.table) : null;
    const setup: Setup = target
      ? { match: proposeMatch(source.columns, source.kinds, target.fields) }
      : { newTable: proposeNewTable(file.name, source.columns, source.kinds) };
    const { row, pushed } = await withTransaction(deps.pool, async (client) => {
      // One person's uploads are kept one after another, so that two at once cannot each push out the same oldest import.
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [uploaderLock(me.userId)]);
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
    return answer(deps, at.ctx, row, target);
  }, WORDS);
}

/** The caller's import as it stands, with the fields it can go into as they are now. */
export async function readImport(deps: ImportDeps, me: Caller, importId: string): Promise<ImportView> {
  return plainly(deps.log, 'read', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx, table } = await placeOf(deps, me, row, 'read');
    return answer(deps, ctx, row, table ? await tableTarget(deps, ctx, table) : null);
  }, WORDS);
}

/**
 * Reads the import's file again as the body asks (`sourceAsked`), for the reading of it the page holds: the body's
 * `sourceVersion` must be the import's, else nothing is read and the answer is `sourceChanged`. With a read slot the
 * file is opened and read whole; the match (or the new table) is then proposed afresh, the import is `uploaded` with no
 * check, its version is raised, and its problem file, if it had one, is removed at once. Nothing is written unless all of that
 * succeeds, and the one write is a compare-and-set on the version and the state, so of two reads sent for one version
 * only one goes through.
 */
export async function setSource(deps: ImportDeps, me: Caller, importId: string, raw: unknown): Promise<ImportView> {
  return plainly(deps.log, 'write', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx, table } = await placeOf(deps, me, row, 'write');
    // A table's import is held by the store's own decision further on; a new table's has none, so it is asked here.
    if (!table) requireOpen(ctx, 'design');
    refuseUnlessOpen(row.state);
    const body = isObject(raw) ? raw : {};
    if (body.sourceVersion !== row.source_version) throw sourceChanged();
    const asked = sourceAsked(body, row.source, row.format);
    // What the person may write is asked before the file is read: one who may no longer add is refused at once.
    const target = table ? await tableTarget(deps, ctx, table) : null;
    const release = deps.reads.take(ctx.accountId);
    let source: StoredSource;
    try {
      const open = await openImport(deps, ctx.accountId, row.id, row.format, asked.separator);
      source = { sheets: open.sheets, sheet: asked.sheet, separator: open.separator, ...await readSource(open, asked.sheet, asked.firstLineNames) };
    } finally {
      release();
    }
    const setup: Setup = target
      ? { match: proposeMatch(source.columns, source.kinds, target.fields) }
      : { newTable: proposeNewTable(row.file_name, source.columns, source.kinds) };
    // A row a run has claimed is passed over, not waited for.
    const rows = await briefly<ImportRow & { replaced: string | null }>(deps.pool,
      `with old as (select problems_file_id as replaced from core.imports where id = $1 and state in ('uploaded', 'checked') for update)
       update core.imports set source = $2::jsonb, setup = $3::jsonb, state = 'uploaded', checked = null, problems_file_id = null,
         source_version = source_version + 1
       from old where id = $1 and state in ('uploaded', 'checked') and source_version = $4
       returning ${ROW}, old.replaced`,
      [row.id, JSON.stringify(source), JSON.stringify(setup), row.source_version],
    );
    if (rows === null) return afterWaiting(deps, me, row.id);
    const updated = rows[0];
    if (!updated) {
      const now = await ownRow(deps.pool, me, row.id);
      if (!now) throw notFound();
      refuseUnlessOpen(now.state);
      throw sourceChanged();
    }
    if (updated.replaced !== null) await removeNow(deps, ctx.accountId, updated.replaced);
    return answer(deps, ctx, updated, target);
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
    const rows = await briefly<GoneImport>(deps.pool,
      `delete from core.imports where id = $1 and state <> 'importing' returning id, account_id, problems_file_id`, [row.id]);
    if (rows === null) return afterWaiting(deps, me, row.id);
    const gone = rows[0];
    if (!gone) {
      if ((await ownRow(deps.pool, me, row.id))?.state === 'importing') throw beingAdded();
      throw notFound();
    }
    await letFilesGo(deps, gone);
  }, WORDS);
}

/** The linked tables of these link fields, read once: a role holder's from the tables their context was read with. Those gone or of another app are left out. */
async function linkedTables(deps: ImportDeps, ctx: AccessContext, fields: readonly FieldDef[]): Promise<Map<string, TableDef>> {
  const ids = [...new Set(fields.flatMap((f) => (f.type === 'link' ? [(f.config as LinkConfig | null)?.targetTableId ?? ''] : [])))];
  const found = ctx.member
    ? new Map(ctx.member.appTables.filter((t) => ids.includes(t.id)).map((t) => [t.id, t]))
    : await getTables(deps.pool, ids);
  for (const [id, t] of found) if (t.appId !== ctx.appId) found.delete(id);
  return found;
}

/** What a check judges a line against: the columns that go into fields, the fields, and the store's check of a record. */
interface Judging { columns: JudgedColumn[]; fields: FieldDef[]; problems: BulkCheck['problems']; unseen: BulkCheck['unseen'] | null; choices: Map<number, KindGuess> }

/** For a table: the columns as the match sends them into the fields the person may write, and the store's own checks. */
async function judgingTable(deps: ImportDeps, ctx: AccessContext, bulk: BulkCheck, match: readonly ColumnMatch[], names: readonly string[]): Promise<Judging> {
  const fields = [...bulk.fields].sort((a, b) => a.position - b.position);
  const linked = await linkedTables(deps, ctx, fields.filter((f) => match.some((m) => m.fieldId === f.id)));
  const columns: JudgedColumn[] = [];
  const gone: Record<string, string> = {};
  for (const m of match) {
    const field = fields.find((f) => f.id === m.fieldId);
    if (!field) continue;
    const target = field.type === 'link' ? linked.get((field.config as LinkConfig | null)?.targetTableId ?? '') ?? null : null;
    // A link whose table went between the two reads is no field a column can go into, as `checkedMatch` would have said.
    if (field.type === 'link' && !target) gone[`match.${m.column}`] = IMPORT_MESSAGES.matchField;
    columns.push({ index: m.column, name: names[m.column] ?? '', field, target, by: m.by });
  }
  if (Object.keys(gone).length > 0) throw new AppError('invalid', 'Some fields need attention', gone);
  return { columns, fields, problems: bulk.problems, unseen: bulk.unseen, choices: new Map() };
}

/**
 * For a new table: a table of fields made only for the check, each kept column a field of its kind with an id of its
 * own, checked by the validator the store runs; a problem names the file's column. A choice column is read as text, its
 * different values collected.
 */
function judgingNewTable(table: NewTable, names: readonly string[]): Judging {
  const fields: FieldDef[] = table.fields.filter((f) => !f.skip).map((f) => ({
    id: `column-${f.column}`, tableId: '', name: f.name, type: f.kind === 'choice' ? 'text' : f.kind, required: false, position: f.column, options: null, config: null,
  }));
  const columns = fields.map((field) => ({ index: field.position, name: names[field.position] ?? field.name, field, target: null, by: null }));
  const choices = new Map(table.fields.filter((f) => !f.skip && f.kind === 'choice').map((f) => [f.column, new KindGuess()]));
  const problems = (input: Record<string, unknown>) => {
    const checked = validateRecordInput(fields, input, 'create', new Set());
    return checked.ok ? null : checked.fields;
  };
  return { columns, fields, problems, unseen: null, choices };
}

/**
 * A new table's choice columns, each the list of its values: refused at its column when it has none (the designer makes
 * no choice field without a choice), too many, or one too long to be a choice.
 */
function choiceLists(choices: ReadonlyMap<number, KindGuess>): Record<string, string[]> {
  const lists: Record<string, string[]> = {};
  const problems: Record<string, string> = {};
  for (const [column, guess] of choices) {
    const values = guess.choices();
    if (values === null) problems[`fields.${column}`] = IMPORT_MESSAGES.tooManyChoices;
    else if (values.length === 0) problems[`fields.${column}`] = IMPORT_MESSAGES.noChoices;
    else if (values.some((v) => v.length > IMPORT_LIMITS.maxChoiceChars)) problems[`fields.${column}`] = IMPORT_MESSAGES.choiceTooLong;
    else lists[column] = values;
  }
  if (Object.keys(problems).length > 0) throw new AppError('invalid', 'Some fields need attention', problems);
  return lists;
}

/** What a check found, as core.imports.checked holds it: the `ImportCheck` but its automations, which are read as the import is answered, and a new table's choice lists by column. */
type Checked = StoredCheck & { choices?: Record<string, string[]> };

/** Lets the event loop run between batches, so a long file does not hold the server. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The longest text the problem file takes as a negative number: a field holds 15 digits and 6 decimal places, and this
 * is well past that. Longer text is written as text, so a file's cell is never worked on as a number however long it is.
 */
export const PROBLEM_NUMBER_CHARS = 40;

/**
 * The cell a file's cell is written as in the problem file (`csvCell` guards text): a negative number written as text in
 * a CSV file stays a number, when it is no longer than `PROBLEM_NUMBER_CHARS`.
 */
export function problemCell(cell: ImportCell): ExportCell {
  if (cell === null) return { t: 'empty' };
  if (cell.t === 'number') return numberCell(cell.v);
  if (cell.t === 'date') return { t: 'date', v: cell.v };
  const text = cellText(cell);
  if (text === '') return { t: 'empty' };
  if (text.length <= PROBLEM_NUMBER_CHARS && NEGATIVE.test(text)) return numberCell(text);
  return { t: 'text', v: text };
}
/** A plain negative number as text: `-120`, `-0.5`. */
const NEGATIVE = /^-\d+(\.\d+)?$/;

/** A line of the problem file: its number in the file, what to fix (its first `problemsPerLine` problems, then how many more), then its cells as the file had them. */
function problemRow(line: number, said: readonly ImportProblem[], cells: readonly ImportCell[], width: number): ExportCell[] {
  const shown = said.slice(0, IMPORT_LIMITS.problemsPerLine).map(problemText);
  if (said.length > shown.length) shown.push(moreProblemsText(said.length - shown.length));
  return [{ t: 'number', v: String(line) }, { t: 'text', v: shown.join('; ') }, ...Array.from({ length: width }, (_, i) => problemCell(cells[i] ?? null))];
}

/** The import's lines of records, `BULK_BATCH` (`IMPORT_LIMITS.batch`) at a time: its names line and its blank lines left out, as `readSource` counts them. */
async function* batchesOf(deps: ImportDeps, accountId: string, row: ImportRow): AsyncGenerator<SheetLine[]> {
  const open = await openImport(deps, accountId, row.id, row.format, row.source.separator ?? undefined);
  let names = row.source.firstLineNames;
  let batch: SheetLine[] = [];
  for await (const line of open.lines(row.source.sheet)) {
    if (isBlankLine(line.cells)) continue;
    if (names) {
      names = false;
      continue;
    }
    batch.push(line);
    if (batch.length >= BULK_BATCH) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

/** How the import's file writes numbers: a semicolon file's comma is no thousands separator. */
const numbersOf = (row: ImportRow) => ({ commaGroups: row.source.separator !== ';' });

/**
 * Judges every line of the import's sheet, a batch at a time, into `out`: counted ready, or kept among the first
 * problems; each line with a problem is given as a line of the problem file as it is judged. The caller holds a read slot.
 */
async function* judgeFile(deps: ImportDeps, ctx: AccessContext, row: ImportRow, judging: Judging, out: Checked): AsyncGenerator<ExportCell[]> {
  const { columns, fields, problems, unseen } = judging;
  const finder = new LinkFinder(deps.store, ctx);
  const numbers = numbersOf(row);
  const width = row.source.columns.length;
  async function* judgeBatch(lines: SheetLine[]): AsyncGenerator<ExportCell[]> {
    await finder.learn(lines, columns);
    const judged = lines.map((line) => judgeLine(line, columns, problems, fields, finder, numbers));
    const ready = judged.filter((j) => j.input !== null);
    const away = unseen && ready.length > 0 ? new Set((await unseen(ready.map((j) => j.input!))).map((n) => ready[n]!.line)) : new Set<number>();
    for (const j of judged) {
      out.monthFirst ||= j.monthFirst;
      out.rounded += j.rounded;
      for (const [column, guess] of judging.choices) {
        const cell = j.cells[column] ?? null;
        if (cell !== null) guess.add(cell);
      }
      const said = away.has(j.line) ? [{ line: j.line, column: null, text: null, message: IMPORT_MESSAGES.outOfSight }] : j.problems;
      if (said.length === 0) {
        out.ready += 1;
        continue;
      }
      out.problemLines += 1;
      for (const p of said) if (out.first.length < IMPORT_LIMITS.problemsShown) out.first.push(p);
      yield problemRow(j.line, said, j.cells, width);
    }
    await breathe();
  }
  for await (const batch of batchesOf(deps, ctx.accountId, row)) yield* judgeBatch(batch);
  if (judging.choices.size > 0) out.choices = choiceLists(judging.choices);
}

/** The most a problem file may hold: four times the largest file that can be imported. */
const PROBLEM_FILE_BYTES = 4 * IMPORT_LIMITS.maxFileBytes;

/** A line of the problem file: each cell as the export writes it (`csvCell`, guard and all), quoted too when it holds the separator, then CRLF. */
function separatedLine(cells: readonly ExportCell[], separator: CsvSeparator): string {
  return `${cells.map((cell) => {
    const text = csvCell(cell);
    return separator !== ',' && text.includes(separator) && !text.startsWith('"') ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(separator)}\r\n`;
}

/**
 * The problem file's text, as the export writes a CSV file (UTF-8 with a byte-order mark, CRLF after every line) but
 * with the import's own separator between cells, so that the file read again is read by the rule its lines were judged
 * by: a semicolon file's `1,250` is no number there, and must be none when its problem file comes back.
 */
async function writeProblemLines(header: string[], rows: AsyncIterable<ExportCell[]>, separator: CsvSeparator, out: PassThrough): Promise<void> {
  const sink = new Sink(out);
  await sink.write(`\uFEFF${separatedLine(header.map((v): ExportCell => ({ t: 'text', v })), separator)}`);
  let chunk = '';
  for await (const row of rows) {
    chunk += separatedLine(row, separator);
    if (chunk.length >= 65_536) {
      await sink.write(chunk);
      chunk = '';
    }
  }
  if (chunk !== '') await sink.write(chunk);
  await sink.end();
}

/**
 * Writes the problem file's lines, as `rows` gives them, to the file store under `key`, separated by `separator`
 * (`writeProblemLines`) through a `PassThrough`. A file that would pass `PROBLEM_FILE_BYTES` is `problemsTooLarge`; when the
 * lines fail, the store is stopped and their failure is thrown.
 */
async function writeProblemFile(files: FileStore, key: string, header: string[], rows: AsyncIterable<ExportCell[]>, separator: CsvSeparator): Promise<void> {
  const pass = new PassThrough();
  const written = writeProblemLines(header, rows, separator, pass).catch((err: unknown) => {
    pass.destroy(err instanceof Error ? err : new Error(String(err)));
    throw err;
  });
  const [wrote, stored] = await Promise.allSettled([written, files.put(key, pass, PROBLEM_FILE_BYTES)]);
  // The store's own failure, rather than the writer's, when the store stopped first.
  if (stored.status === 'rejected' && (wrote.status === 'fulfilled' || wrote.reason !== stored.reason)) {
    if (stored.reason instanceof FileTooLarge) throw refuse(IMPORT_MESSAGES.problemsTooLarge);
    throw stored.reason;
  }
  if (wrote.status === 'rejected') throw wrote.reason;
}

/**
 * Checks every line of the import's file against its table, or against the new table it would make, and adds nothing.
 * Refused, in this order: an import that is not the caller's (`not_found`); the app's context; seeing the app as a role;
 * one that is imported or being imported; a body made for another reading of the file (`sourceVersion`); the right to
 * add (for a new table, the field messages of the body come first, then the right to design); the body's field
 * messages against the fields the person may write; a new table's name already taken; the read slots (`busy`); then
 * the file. As it begins, the check takes the import's next check number (`checks`); its answer is written by a
 * compare-and-set on the version, the state and that number in the statement that reads the import, so a check made
 * for a reading of the file that has since changed, of an import a run has since claimed, or overtaken by a check that
 * began after it (`checkedSince`), is refused and writes nothing. The lines with a problem are written, as they are judged, to a new problem file (a
 * file larger than `PROBLEM_FILE_BYTES` refuses the check, `problemsTooLarge`); the row then names it, and the one it named
 * before is removed at once. A check that finds no problem line, or that throws or is refused once the file was begun, removes
 * the file it began.
 */
export async function checkImport(deps: ImportDeps, me: Caller, importId: string, raw: unknown): Promise<ImportView> {
  return plainly(deps.log, 'write', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx, table } = await placeOf(deps, me, row, 'write');
    refuseUnlessOpen(row.state);
    const body = isObject(raw) ? raw : {};
    if (body.sourceVersion !== row.source_version) throw sourceChanged();
    const names = row.source.columns;
    let setup: Setup;
    let judging: Judging;
    let target: TableTarget | null = null;
    if (table) {
      const bulk = await deps.store.bulkCheck(ctx, table);
      target = await targetOf(deps, ctx, table, bulk);
      if (!('match' in body)) throw new AppError('invalid', 'Some fields need attention', { match: IMPORT_MESSAGES.match });
      const match = checkedMatch(body.match, names, target.fields);
      setup = { match };
      judging = await judgingTable(deps, ctx, bulk, match, names);
    } else {
      if (!('newTable' in body)) throw new AppError('invalid', 'Some fields need attention', { fields: IMPORT_MESSAGES.match });
      const newTable = checkedNewTable(body.newTable, names);
      await requireDesign(ctx, null);
      const taken = await deps.pool.query('select 1 from core.tables where app_id = $1 and lower(name) = lower($2)', [ctx.appId, newTable.name]);
      if ((taken.rowCount ?? 0) > 0) throw new AppError('invalid', 'Some fields need attention', { name: tableNameTaken(newTable.name) });
      setup = { newTable };
      judging = judgingNewTable(newTable, names);
    }
    const release = deps.reads.take(ctx.accountId);
    const fileId = randomUUID();
    let updated: (ImportRow & { replaced: string | null }) | undefined;
    let waited = false;
    let kept: string | null = null;
    /** The number this check took as it began; null when the import could not be checked for this reading of its file. */
    let mine: number | null = null;
    try {
      const begun = await briefly<{ checks: number }>(deps.pool,
        `update core.imports set checks = checks + 1 where id = $1 and state in ('uploaded', 'checked') and source_version = $2 returning checks`,
        [row.id, row.source_version]);
      if (begun === null) waited = true;
      else mine = begun[0]?.checks ?? null;
    } catch (err) {
      release();
      throw err;
    }
    if (mine === null) {
      release();
      if (waited) return afterWaiting(deps, me, row.id);
      return refuseAsNow(deps, me, row);
    }
    try {
      // The problem file is claimed before a byte of it is stored, so whatever happens to this check, the sweep finds it.
      await claimUpload(deps.pool, ctx.accountId, fileId, deps.log);
      try {
        const checked: Checked = { ready: 0, problemLines: 0, first: [], monthFirst: false, rounded: 0 };
        await writeProblemFile(deps.files, fileKey(ctx.accountId, fileId), [PROBLEM_COLUMNS.line, PROBLEM_COLUMNS.problem, ...names],
          judgeFile(deps, ctx, row, judging, checked), row.source.separator ?? ',');
        kept = checked.problemLines > 0 ? fileId : null;
        const { room } = await roomOf(deps.pool, ctx.accountId);
        if (checked.ready > room) checked.room = room;
        const rows = await briefly<ImportRow & { replaced: string | null }>(deps.pool,
          `with old as (select problems_file_id as replaced from core.imports where id = $1 and state in ('uploaded', 'checked') for update)
           update core.imports set setup = $2::jsonb, state = 'checked', checked = $3::jsonb, problems_file_id = $5
           from old where id = $1 and state in ('uploaded', 'checked') and source_version = $4 and checks = $6
           returning ${ROW}, old.replaced`,
          [row.id, JSON.stringify(setup), JSON.stringify(checked), row.source_version, kept, mine],
        );
        if (rows === null) waited = true;
        else updated = rows[0];
      } finally {
        if (!updated || kept === null) await abandonUpload(deps.pool, deps.files, ctx.accountId, fileId, deps.log);
      }
    } finally {
      release();
    }
    if (waited) return afterWaiting(deps, me, row.id);
    if (!updated) return refuseAsNow(deps, me, row);
    if (updated.replaced !== null) await removeNow(deps, ctx.accountId, updated.replaced);
    return answer(deps, ctx, updated, target);
  }, WORDS);
}

/**
 * Why a check of `row` wrote nothing, by the import as it is now: gone, finished or being added, read again since, or
 * (for the same reading of the file) checked again by a check that began after this one.
 */
async function refuseAsNow(deps: ImportDeps, me: Caller, row: ImportRow): Promise<never> {
  const now = await ownRow(deps.pool, me, row.id);
  if (!now) throw notFound();
  refuseUnlessOpen(now.state);
  if (now.source_version === row.source_version) throw new AppError('conflict', IMPORT_MESSAGES.checkedSince);
  throw sourceChanged();
}

/**
 * The problem file of the caller's import's last check, and the name it is sent under: `<file name> problems.csv`.
 * Asked as the import itself is read (its uploader, in their place in the app, not while seeing it as a role); no right
 * to export, since it holds only the uploader's own lines. An import with none is `not_found`; one whose file's bytes
 * are gone is `not_found` in words that say so.
 */
export async function problemFile(deps: ImportDeps, me: Caller, importId: string): Promise<{ read: ReadFile; name: string }> {
  return plainly(deps.log, 'read', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx } = await placeOf(deps, me, row, 'read');
    if (row.problems_file_id === null) throw notFound();
    let read: ReadFile;
    try {
      read = await deps.files.get(fileKey(ctx.accountId, row.problems_file_id));
    } catch (err) {
      if (err instanceof FileMissing) throw new AppError('not_found', IMPORT_MESSAGES.gone);
      deps.log.error(failureDetails(row.problems_file_id, err), 'file not read');
      throw new AppError('busy', FILE_UNREADABLE);
    }
    const dot = row.file_name.lastIndexOf('.');
    return { read, name: cleanFileName(`${dot > 0 ? row.file_name.slice(0, dot) : row.file_name} problems.csv`) };
  }, WORDS);
}

/** How long a run keeps its file from the sweep, from the moment it is asked for: far longer than a run of the largest file takes. */
const RUN_FILE_HOURS = 1;

const notChecked = () => new AppError('conflict', IMPORT_MESSAGES.notChecked);
const noneReady = () => new AppError('conflict', IMPORT_MESSAGES.noneReady);
const changed = () => new AppError('conflict', IMPORT_MESSAGES.changed);

/** The most a stored count or version can be (Postgres's `integer`). */
const MAX_INT = 2_147_483_647;
/** A whole number as a body sent it, from 0 to `MAX_INT`, or null: anything else is a number that matches nothing. */
const wholeNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_INT ? v : null);

/**
 * Why a run of an import in this state, sent for this reading of its file with this number of ready lines, cannot go
 * on; null when it can. A check that found no ready line is one there is nothing to import from.
 */
function runRefusal(row: ImportRow, sourceVersion: number | null, ready: number | null): AppError | null {
  if (row.state === 'imported') return finished();
  if (row.state === 'importing') return null;
  if (sourceVersion !== row.source_version) return sourceChanged();
  if (row.state === 'uploaded' || row.checked === null) return notChecked();
  if (row.checked.ready === 0) return noneReady();
  return ready === row.checked.ready ? null : changed();
}

/** Whether every column the saved match sends into a field still goes there, and a link's text still names what it named. */
function matchHolds(match: readonly ColumnMatch[], fields: readonly ImportField[]): boolean {
  const now = matchNow(match, fields);
  return match.every((m, i) => now[i]!.fieldId === m.fieldId && now[i]!.by === m.by);
}

/** A table's fields as a run compares them: each field's id, kind, requirement and choices. */
const designOf = (fields: readonly FieldDef[]): string => JSON.stringify(
  [...fields].sort((a, b) => (a.id < b.id ? -1 : 1)).map((f) => [f.id, f.type, f.required, f.options ?? null]));

/**
 * In the run's transaction, after the import's row: the table's `core.tables` row, `for share`, so that no design call
 * (each takes the row `for update`) can change the table until the run commits; then its fields, read on the run's
 * connection, compared with those the run was built from. A table gone, or whose fields are no longer those (one gone or
 * added, or of another kind, requirement or choices), is a change since the check.
 */
async function holdDesign(client: PoolClient, table: TableDef): Promise<void> {
  const held = await client.query('select 1 from core.tables where id = $1 for share', [table.id]);
  const now = held.rowCount === 0 ? null : await getTable(client, table.id);
  if (now === null || designOf(now.fields) !== designOf(table.fields)) throw changed();
}

/**
 * Adds the ready lines of a checked import, all of them or none, as the person and under their rights. Sent again, it
 * answers what the first one did.
 *
 * In this order: the caller's own import and its place (`ownImport`, `placeOf`); by its state, a finished import is
 * answered as it stands, and one not checked, checked for another reading of the file (`sourceVersion`) or with another
 * number of ready lines (`ready`) is refused, and one whose check found no ready line; for a table, the right to add
 * (`bulkAdd`) and the saved match against the fields the person may write now; for a new table, the right to design the
 * app (`requireDesign`) and a choice list stored for each of its choice columns; a read slot for the whole run, taken in the
 * import's name (another run of it, sent while this one holds the slot, is told the import is being added); when a
 * column is a link, or a role's record rule may leave a line out of the person's sight, the file read once before
 * anything is taken, to learn every text the links hold and which lines would be out of sight. Then on one connection
 * held to the end: the import's advisory lock (`importLock`), taken or the run is another's that is alive; the claim, a
 * statement of its own that commits, moving the import to `importing` only while it is checked for that reading with
 * that number, by the check whose match the run was built from (no check began since it was read); and the work, one
 * transaction that takes the import's row first, then for a table holds the table's row and compares its design
 * (`holdDesign`) and then reads, once, the table's automations its records can set off (`setOff`), or for a new table makes it with its fields on the same connection (`makeTable`), reads the file
 * again, adds each batch's ready lines (`bulk.add`), refuses a number added that is not the check's, and sets the
 * import `imported` with its result. Should the work fail,
 * the import is set back to `checked` on the same connection and nothing was added, nor a table made; a run that dies
 * leaves it `importing`, which the next read sets back (`ownImport`). The lock goes when the connection is given back.
 */
export async function runImport(deps: ImportDeps, me: Caller, importId: string, raw: unknown): Promise<ImportView> {
  return plainly(deps.log, 'write', async () => {
    const row = await ownImport(deps, me, importId);
    const { ctx, table } = await placeOf(deps, me, row, 'write');
    const body = isObject(raw) ? raw : {};
    const sourceVersion = wholeNumber(body.sourceVersion);
    const ready = wholeNumber(body.ready);
    /** The answer by the import as it now stands, once the run can go no further: a finished import's view, or why not. */
    const settled = async (now: ImportRow): Promise<ImportView> => {
      if (now.state === 'imported') return answer(deps, ctx, now, table ? await tableTarget(deps, ctx, table) : null);
      throw runRefusal(now, sourceVersion, ready) ?? (now.state === 'importing' ? beingAdded() : changed());
    };
    if (row.state !== 'checked' && row.state !== 'importing') return settled(row);
    const refused = runRefusal(row, sourceVersion, ready);
    if (refused) throw refused;
    let into: Into | null = null;
    let target: TableTarget | null = null;
    /** The automations the run's records can set off, as the run read them once it held the table: what it queued runs of. */
    let setOff: readonly string[] = [];
    let newTable: { table: NewTable; choices: Record<string, string[]> } | null = null;
    if (table && 'match' in row.setup) {
      const bulk = await deps.store.bulkAdd(ctx, table);
      target = await targetOf(deps, ctx, table, bulk);
      const match = row.setup.match;
      if (!matchHolds(match, target.fields)) throw changed();
      let judging: Judging;
      try {
        judging = await judgingTable(deps, ctx, bulk, match, row.source.columns);
      } catch (err) {
        throw err instanceof AppError && err.code === 'invalid' ? changed() : err;
      }
      into = { table, bulk, columns: judging.columns, fields: judging.fields };
    } else if (!table && 'newTable' in row.setup) {
      await requireDesign(ctx, null);
      // Every choice column of the table has the list its check collected, never an empty one.
      const lists = isObject(row.checked?.choices) ? row.checked.choices : {};
      const listed = (column: number) => Array.isArray(lists[column]) && (lists[column] as unknown[]).length > 0;
      if (!row.setup.newTable.fields.every((f) => f.skip || f.kind !== 'choice' || listed(f.column))) throw changed();
      newTable = { table: row.setup.newTable, choices: lists as Record<string, string[]> };
    } else {
      throw changed();
    }
    // Refused whole, before anything is read or taken, when the account has no room for every ready line.
    const noFit = await noRoomNow(deps, ctx, ready!);
    if (noFit) {
      // The first send of this run may have added the file since this one began: that is what it answers, not a refusal.
      const now = await ownRow(deps.pool, me, row.id);
      if (!now) throw notFound();
      if (now.state !== 'checked') return settled(now);
      throw noFit;
    }
    const numbers = numbersOf(row);
    const finder = new LinkFinder(deps.store, ctx);
    const judged = (line: SheetLine, made: Into) => judgeLine(line, made.columns, made.bulk.problems, made.fields, finder, numbers);
    let release: () => void;
    try {
      release = deps.reads.take(ctx.accountId, row.id);
    } catch (err) {
      // The account is reading a file already: perhaps this import's own run, sent before this one, which is being added
      // (claimed or not yet) or has just finished. Any other reading is waited for.
      if (!(err instanceof AppError && err.code === 'busy')) throw err;
      const now = await ownRow(deps.pool, me, row.id);
      // Gone since it was read (discarded, pushed out or swept): as every read of an import that is gone answers.
      if (!now) throw notFound();
      if (now.state === 'importing' || now.state === 'imported') return settled(now);
      if (deps.reads.runs(row.id)) throw beingAdded();
      throw err;
    }
    /** The lines whose records the person could not see once added: problem lines, as the check counted them. */
    const away = new Set<number>();
    let done: { row: ImportRow; made: Into };
    try {
      // The file's claim falls due no sooner than the run could end, so the sweep never takes the bytes it reads.
      await deps.pool.query(
        `update core.file_removals set not_before = greatest(not_before, now() + make_interval(hours => $3::int)) where file_id = $1 and account_id = $2`,
        [row.id, ctx.accountId, RUN_FILE_HOURS]);
      // A record rule is a role's alone: for anyone else no line is out of sight, and no statement asks. A new table has
      // no link and no rule, and is read nowhere but on the run's connection.
      const ruled = Boolean(ctx.member);
      const tableInto = into;
      if (tableInto && (ruled || tableInto.columns.some((c) => c.target !== null))) {
        for await (const batch of batchesOf(deps, ctx.accountId, row)) {
          await finder.learn(batch, tableInto.columns);
          if (ruled) {
            const inSight = batch.map((line) => judged(line, tableInto)).filter((j) => j.input !== null);
            if (inSight.length > 0) for (const n of await tableInto.bulk.unseen(inSight.map((j) => j.input!))) away.add(inSight[n]!.line);
          }
          await breathe();
        }
      }
      const client = await deps.pool.connect();
      let locked = false;
      let releaseWith: Error | undefined;
      try {
        const lock = await client.query<{ got: boolean }>('select pg_try_advisory_lock(hashtextextended($1, 0)) as got', [importLock(row.id)]);
        locked = lock.rows[0]?.got === true;
        if (!locked) throw beingAdded();
        // The run's compare-and-set: an import being added here is one whose run died, since a live one holds the lock.
        const claimed = await client.query(
          `update core.imports set state = 'importing'
           where id = $1 and user_id = $2 and state in ('checked', 'importing') and source_version = $3::int
             and (checked->>'ready')::int = $4::int and $4::int > 0 and checks = $5
           returning id`, [row.id, me.userId, sourceVersion, ready, row.checks]);
        if (claimed.rowCount === 0) {
          const now = await ownRow(deps.pool, me, row.id);
          if (!now) throw notFound();
          return await settled(now);
        }
        try {
          done = await transactionOn(client, async (c) => {
            // The import's own row, first in the lock order; then, for a table, the table's row (`holdDesign`). A new table's
            // row is the run's own, made in this transaction.
            const held = await c.query(`select 1 from core.imports where id = $1 and state = 'importing' for update`, [row.id]);
            if (held.rowCount === 0) throw changed();
            if (into) {
              await holdDesign(c, into.table);
              // Read once the table is held, so no automation of it can be saved until the run commits.
              setOff = await into.bulk.setOff();
            }
            const made = into ?? await makeTable(deps, c, ctx, newTable!.table, newTable!.choices, row.source.columns);
            let added = 0;
            for await (const batch of batchesOf(deps, ctx.accountId, row)) {
              const inputs = batch.map((line) => judged(line, made)).filter((j) => j.input !== null && !away.has(j.line)).map((j) => j.input!);
              added += (await made.bulk.add(c, inputs)).length;
              await breathe();
            }
            if (added !== ready) throw changed();
            // Counted once, as the run's last step before it marks the import: the account's billing row is the last row it takes.
            await reserve(c, counterOf(ctx), made.bulk.added);
            const result: ImportResult = { added, tableId: made.table.id, tableName: made.table.name };
            const { rows } = await c.query<ImportRow>(
              `update core.imports set state = 'imported', result = $2::jsonb where id = $1 returning ${ROW}`, [row.id, JSON.stringify(result)]);
            return { row: rows[0]!, made };
          });
        } catch (err) {
          releaseWith = rollbackFailure(client);
          if (!releaseWith) {
            // Nothing was added: the import is checked again. Should this fail, the next read of it sets it back.
            await client.query(`update core.imports set state = 'checked' where id = $1 and state = 'importing'`, [row.id]).catch(() => undefined);
          }
          // Another add took the room since the run looked: refused as before, from the room there is now.
          if (err instanceof CapReached) throw await noRoom(deps, ctx, ready!);
          // The new table refused as the designer refuses it: its name taken since the check, or a field it can't have.
          if (err instanceof Unmade) throw err.answer;
          // The file took too long to read: said so, not as a change since the check.
          if (isTooSlow(err)) throw err;
          const answer = designError(err);
          // A record the check passed that the store now refuses: things have changed. (The table's design cannot have moved
          // once `holdDesign` held its row.)
          if (answer instanceof AppError && answer.code === 'invalid') throw changed();
          throw answer;
        }
      } finally {
        if (locked && !releaseWith) {
          try {
            await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [importLock(row.id)]);
          } catch (err) {
            // Given back with the error, the connection is closed, and the lock with it.
            releaseWith = err instanceof Error ? err : new Error('the import\'s lock was not let go');
          }
        }
        client.release(releaseWith);
      }
    } finally {
      release();
    }
    done.made.bulk.committed();
    return viewOf(done.row, target, await automationsTold(ctx, setOff, deps.log));
  }, WORDS);
}

/** Why a file of `ready` lines is refused, in words for whoever ran it, from the room the account has now. */
async function noRoom(deps: ImportDeps, ctx: AccessContext, ready: number): Promise<AppError> {
  const { records, cap, room } = await roomOf(deps.pool, ctx.accountId);
  return new AppError('forbidden', importFitsText({ ready, room, records, cap }, await whoIs(deps.pool, counterOf(ctx))));
}

/** `noRoom` when the account has less room than the file has ready lines; null when it fits. */
async function noRoomNow(deps: ImportDeps, ctx: AccessContext, ready: number): Promise<AppError | null> {
  const { room } = await roomOf(deps.pool, ctx.accountId);
  return ready > room ? noRoom(deps, ctx, ready) : null;
}

/** What a run adds into once its transaction is open: the table, the store's add for it, and the columns that go into its fields. */
interface Into { table: TableDef; bulk: BulkAdd; columns: JudgedColumn[]; fields: FieldDef[] }

/** A new table refused as the designer refuses one, in the answer the person is given: not a change since the check. */
class Unmade extends Error {
  constructor(readonly answer: AppError) {
    super(answer.message);
  }
}

/**
 * Makes a checked new table on the run's connection, inside its transaction: the table (`createTable`), then a field for
 * each kept column in the file's order (`addField`), a choice column's with the choices its check collected, then the
 * table as made, read on the same connection, and the store's add for it. Every rule a person making the table meets
 * holds: the right to design, the table's name unique in the app, and the designer's limits on fields and choices. A
 * name taken since the check is the field message `name`; a field the designer will not make is its column's
 * (`fields.<column>`).
 */
async function makeTable(
  deps: ImportDeps, client: PoolClient, ctx: AccessContext, newTable: NewTable, choices: Record<string, string[]>, names: readonly string[],
): Promise<Into> {
  const refused = (fields: Record<string, string>) => new Unmade(new AppError('invalid', 'Some fields need attention', fields));
  let made: TableDef;
  try {
    made = await createTable(client, ctx, newTable.name);
  } catch (err) {
    if (err instanceof AppError && err.code === 'conflict') throw refused({ name: err.message });
    if (err instanceof AppError && err.code === 'invalid') throw new Unmade(err);
    throw err;
  }
  const columnOf = new Map<string, number>();
  for (const f of newTable.fields) {
    if (f.skip) continue;
    try {
      const field = await addField(client, ctx, made.id, { name: f.name, type: f.kind, ...(f.kind === 'choice' ? { options: choices[f.column] } : {}) });
      columnOf.set(field.id, f.column);
    } catch (err) {
      if (err instanceof AppError && (err.code === 'invalid' || err.code === 'conflict')) {
        throw refused({ [`fields.${f.column}`]: Object.values(err.fields ?? {})[0] ?? err.message });
      }
      throw err;
    }
  }
  const table = await getTable(client, made.id);
  if (!table) throw notFound();
  // A table made in this transaction has no automation yet to set off.
  const bulk = await deps.store.bulkAddToTableMadeHere(client, ctx, table);
  const fields = [...bulk.fields].sort((a, b) => a.position - b.position);
  const columns = fields.filter((f) => columnOf.has(f.id)).map((field) => {
    const index = columnOf.get(field.id)!;
    return { index, name: names[index] ?? field.name, field, target: null, by: null };
  });
  return { table, bulk, columns, fields };
}
