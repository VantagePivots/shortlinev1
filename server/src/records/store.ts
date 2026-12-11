import type {
  FieldDef, Filter, GroupValue, LinkConfig, ListGroupHead, ListParts, ListResult, Page, RecordDto, ReportBody, ReportGroup, SummaryGroup, SummaryParts, SummaryResult,
  TableDef, TotalValue, ValueKind,
} from '@tabulary/shared';
import type { PlainFieldType } from '@tabulary/shared';
import { isSeeingAs, seeingAsRefusal, type AccessContext, type Action, type Authorize, type Decision } from '../access/authorize.js';
import { automationContext, meOf } from '../access/context.js';
import { AUTOMATION_MESSAGES } from '@tabulary/shared/automations';
import { isDay } from '@tabulary/shared/dates';
import { FILTER_MESSAGES, cleanFilter, filterProblems, fieldValueKind, isRecordId } from '@tabulary/shared/filter';
import { BULK_LIMIT, BULK_MESSAGES, changesInBulk, linkedFromManyText, stoppedAt } from '@tabulary/shared/bulk';
import { IMPORT_LIMITS } from '@tabulary/shared/import';
import { REPORT_FILTER_MESSAGES } from '@tabulary/shared/report-filters';
import { GIVEN_VALUE_BROKEN, RECORD_CHANGED, RECORD_CHANGED_BY_AUTOMATION, UNKNOWN_FIELD, todayIn } from '@tabulary/shared/forms';
import { EMPTY_GROUP, REPORT_LIMITS, REPORT_MESSAGES, checkReport, groupLabel, reportFieldUses } from '@tabulary/shared/reports';
import { PERSON_MESSAGES, ROLE_MESSAGES, linkedFromText } from '@tabulary/shared/roles';
import { peopleOfApp } from '../accounts/people.js';
import { counterOf, release, reserve } from '../billing/counts.js';
import { requireOpen } from '../billing/gate.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import { inTransaction, withTransaction, type Pool, type PoolClient } from '../db.js';
import { AppError } from '../errors.js';
import { deleteRecordFiles, filesOfRecords, findFile, setRecordFiles, type FileRow } from '../files/records.js';
import { NUMBER_PATTERN, appChanging, isForeignKeyViolation, isQueryCanceled, isUniqueViolation, isUuid, notFound, pgCode } from '../lib/common.js';
import { hasColumn } from '../schema/fieldTypes.js';
import { getTables, type Queryable } from '../schema/load.js';
import { columnName, fieldIdFromConstraint, qualified, quoteIdent } from '../tenant/names.js';
import { FORMULA_BUDGET, type FormulaBudget } from './formulaSql.js';
import { SPACE, filterSql, type FilterEnv, type ValueRefs } from './filterSql.js';
import { giveNumbers } from './autoNumber.js';
import { bulkIds } from './bulkIds.js';
import { Params } from './params.js';
import { trimNumber, type ExportRecord } from '../export/rows.js';
import { ValueLevel, foldText, groupSql, totalSql, type GroupSql } from './reportSql.js';
import { buildReadPlan, relatedTableIds, rowToDto, rowToExport, type ReadPlan, type Related, type RelatedTable, type SortCast } from './readPlan.js';
import type { ReadGate } from './readGate.js';
import type { Fired, Watched, WriteCause, WriteWatcher } from './watch.js';
import { FIELD_REQUIRED, checkFileIds, checkValue, isMissingInput, validateRecordInput, type Validated } from './validate.js';

export interface ListOptions {
  limit?: number; cursor?: string; sort?: string; dir?: 'asc' | 'desc';   // sort: field id or 'id'
  search?: unknown; linkField?: unknown; linkedTo?: unknown;              // raw query values; the store checks them
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_VERSION = 2147483647;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Wide enough for any total or average a rollup can return, as well as a number cell. */
const SORT_NUMBER_RE = /^-?\d{1,30}(\.\d{1,6})?$/;
const MAX_SEARCH = 100;

const badCursor = () => new AppError('invalid', 'That page link is no longer valid');

/** What a refused action answers: a read in the words it always had, a write or an export in the role's own. */
const REFUSED: Record<Action, string> = {
  view: "You don't have access to this table",
  design: "You don't have access to this table",
  add: ROLE_MESSAGES.cantAdd,
  change: ROLE_MESSAGES.cantChange,
  delete: ROLE_MESSAGES.cantDelete,
  export: ROLE_MESSAGES.cantExport,
};

/**
 * Left out of a save, or sent as nothing: undefined, null or ''. Narrower than `isMissingInput` on purpose: text of only
 * spaces, or an empty list, is something the writer sent, which the fill must not overwrite.
 */
const leftEmpty = (input: Record<string, unknown>, id: string): boolean =>
  !Object.hasOwn(input, id) || input[id] === undefined || input[id] === null || input[id] === '';

const LINK_GONE = 'That record no longer exists';

/** What a sum an automation adds to a number field answers when it would not fit the field (`numeric(21,6)`). */
export const NUMBER_TOO_LARGE = 'That number is too large for this field';
/** The smallest size a number field cannot hold: its values have at most 15 digits before the point. */
const TOO_LARGE_AT = '1000000000000000';
/** The words `validateRecordInput` gives a value that is not a number, and a value for a field the writer may not change. */
const ENTER_NUMBER = 'Enter a number';
const READ_ONLY = "You can't change this field";

/** What a once-only write answers: the record written and its name; `already` when an earlier delivery of the same action had written it (the name is then not read). */
export interface OnceWrite { id: string; label: string; already: boolean }

/** The most values Postgres takes bound to one statement. */
export const MAX_BOUND_VALUES = 65_535;

/** How large the store lets a read be: the formula budget of each read plan, and the most values bound to one statement. */
export interface StoreLimits { formulas: FormulaBudget; boundValues: number }
const LIMITS: StoreLimits = { formulas: FORMULA_BUDGET, boundValues: MAX_BOUND_VALUES };

/**
 * What a read or write that ran past the statement timeout answers. Long formulas are the usual cause, but a statement
 * can also have waited behind a design change, so the message only suggests them.
 */
const tooSlow = (): AppError =>
  new AppError('busy', 'That took too long. Try again. If this table has long formulas, shortening or removing one will help.');

/** Where the store reports the database errors it turns into plain answers. */
export interface StoreLog { warn(details: { pgCode: string; pgMessage: string }, message: string): void }

/**
 * `now` is the store's clock, read for today in the account's time zone; the real clock when not given. `watch` is told
 * of the records the store adds and changes, so their automations' runs are queued in the write's own transaction; a
 * store without one queues nothing and sends no statement for automations. `reads` bounds how many reads of one account
 * run at once (`ReadGate`); a store without one reads without a limit. Writes, and the reads that follow them, are not gated.
 */
export interface StoreOptions { limits?: StoreLimits; log?: StoreLog; now?: () => Date; watch?: WriteWatcher; reads?: ReadGate }

/**
 * The automations a save may set off, judged for the app: `sound` holds those whose conditions fit the table as it is
 * now (the rest are queued unjudged), and `verdicts` reads, on the write's client, whether the record meets the
 * conditions of each sound automation that has any (one statement; none when no automation has conditions).
 */
interface Judging {
  sound: ReadonlySet<string>;
  verdicts(c: PoolClient, recordId: string): Promise<ReadonlyMap<string, boolean>>;
  /** `verdicts` for many records by one statement, for each of `recordIds`; one the statement does not read meets none. */
  verdictsOf(c: PoolClient, recordIds: readonly string[]): Promise<ReadonlyMap<string, ReadonlyMap<string, boolean>>>;
  /** What judging read that the save's own read-back reads too, so it is read once a save: null when judging read neither. */
  reads: SaveReads | null;
}

/**
 * What a bulk add does for its automations: `names`, those a new record can set off, in the app's order; `after` each
 * batch is written, on its client; `committed` after the commit.
 */
interface AddedWatch { names: readonly string[]; after(c: PoolClient, recordIds: readonly string[]): Promise<void>; committed(): void }

/** The tables a table's links and rollups read from (gone ones left out by the reader), and the account's time zone. */
interface SaveReads { tables: ReadonlyMap<string, TableDef>; timeZone: string }

/**
 * An update as its automations see it: the record, the version the writer read (null for `changeFor`, which asks
 * none and holds the row itself), the record filter of their `change`
 * decision, the fields they send values for, and the attachment fields they send a list of files for.
 */
interface Change { id: string; version: number | null; filter: Decision['recordFilter']; sent: ReadonlySet<string>; files: readonly string[] }

/**
 * The record as an update found it, under its row's lock: `snap`, its stored values and the files of the attachment
 * fields the update sends, as JSON text keyed by column name; `met`, the verdicts before of its sound `reaches`.
 */
interface Before { snap: string; met: ReadonlyMap<string, boolean> }

/**
 * What a save does for its automations. An update first calls `before`, inside its transaction and ahead of its own
 * statement: undefined when the record is not there to change at the version given (the update will match nothing).
 * A change with no version (`changeFor`) holds the row itself and gives `before` the snapshot it read (`held`).
 * `after` runs once the record and its files are written, with what `before` found (null for a new record); `committed`
 * after the commit.
 */
interface Watching {
  /** What judging read before the transaction, for the read-back to use rather than read again. */
  reads: SaveReads | null;
  /** `recordId`: the record held, for a watch made for many records of one change (the first is the change's own). */
  before(c: PoolClient, held?: string, recordId?: string): Promise<Before | undefined>;
  after(c: PoolClient, recordId: string, before: Before | null): Promise<void>;
  committed(): void;
}

/** Whether a filter as stored holds no condition, so judging it needs nothing of the tables it could name. */
const conditionless = (filter: unknown): boolean => {
  const conditions = typeof filter === 'object' && filter !== null ? (filter as { conditions?: unknown }).conditions : undefined;
  return Array.isArray(conditions) && conditions.length === 0;
};

const NO_LOG: StoreLog = { warn: () => undefined };

/**
 * What a record read or write answers for a database error. When a design change made at the same time pulled the
 * ground from under it: the record table is gone (42P01) means the table is not found; a column gone (42703), or a
 * deadlock Postgres broke by rolling this statement back (40P01), is a clash with that change, and a statement
 * cancelled for running past the statement timeout (57014) says it took too long; both are `busy`, which a retry can
 * fix. Each of those is logged with its Postgres code and message only (never the statement or its values). Any other
 * error is returned as it is and not logged. `source` names, in the log line, what met the error; `slow` gives what a
 * statement cut off by the timeout answers, when its caller has words of its own for it.
 */
export function storeError(err: unknown, log: StoreLog, source = 'record store', slow: () => AppError = tooSlow): unknown {
  const answered = (answer: AppError): AppError => {
    log.warn(
      { pgCode: pgCode(err) ?? '', pgMessage: String((err as { message?: unknown }).message ?? '') },
      answer.code === 'busy' ? `${source} answered busy` : `${source} answered not found`,
    );
    return answer;
  };
  if (isQueryCanceled(err)) return answered(slow());
  const code = pgCode(err);
  if (isUniqueViolation(err) && AUTONUMBER_INDEX.test(String((err as { constraint?: unknown }).constraint ?? ''))) return new AppError('conflict', NUMBER_TAKEN);
  switch (code) {
    case '42P01': return answered(notFound());
    // A column gone, a number column left empty (a field added since the design was read), or a deadlock.
    case '42703':
    case '23502':
    case '40P01': return answered(appChanging());
    default: return err;
  }
}

/** The index that keeps an Automatic number field's numbers apart (`autoNumberIndexName`). */
const AUTONUMBER_INDEX = /^an_[0-9a-f]{32}$/;
export const NUMBER_TAKEN = 'The next number of an automatic number field was given to another record already. Ask the person who designs this table to raise the next number.';

type Row = Record<string, unknown>;

/** What a cut-off report read answers. */
const reportTooSlow = (): AppError => new AppError('busy', REPORT_MESSAGES.tooSlow);

/**
 * Whether two records next to each other in a grouped report's order are in one group: their group values, as the
 * database gave them (`GroupSql.text`), are the same. A key that is equal is written the same way (a number's text has
 * no trailing zeros), and records of one group are next to each other because the order starts with the grouping.
 */
export const sameGroup = (a: GroupValue, b: GroupValue): boolean => a === b;

/** The tables a plan's related tables are, for working out the kinds of lookups, rollups and formulas. */
const tablesOf = (related: Related): Map<string, TableDef> => new Map([...related].map(([id, r]) => [id, r.table]));

/**
 * What every report read starts from: the caller's `view` decision and related tables; the report as `checkReport`
 * keeps it; the account's time zone and today there; the full plan, which reads the records a report shows; and the
 * choosing plan, which reads only what the filter, sorts, grouping and totals need (`ReadEnv.only`). Each plan has the
 * values it bound, and the statement built over it binds its own after them.
 */
interface ReportStart {
  decision: Decision; related: Related; tables: ReadonlyMap<string, TableDef>; report: ReportBody; timeZone: string; today: string;
  full: ReadPlan; fullParams: Params;
  choose: ReadPlan; chooseParams: Params;
  /** The conditions a report page's own filters add, all of which must hold besides the report's own filter; none when there are none. */
  extra: Filter;
}

const NO_EXTRA: Filter = { match: 'all', conditions: [] };

/**
 * The records a list is narrowed to: only these of the records it keeps. `inOrder`: they come in the order of `ids`, not
 * the report's. `wide`: shown past the report's column limit, as the table's own fields are (a table is not a report).
 */
export interface ChosenRecords { ids: readonly string[]; inOrder?: boolean; wide?: boolean }

/** The report's own filter and the page's, both of which must hold, as one SQL condition; null when neither has a condition. */
function reportCondition(start: ReportStart, own: Filter, refs: ValueRefs, p: Params, env: FilterEnv): string | null {
  const parts = [filterSql(own, refs, p, env), filterSql(start.extra, refs, p, env)].filter((c): c is string => c !== null);
  return parts.length === 0 ? null : parts.join(' and ');
}

/**
 * The part of a list report's choosing statement a page and a file share: the grouping (`g`, the kind of its field and
 * its SQL), the order (the grouping's order and key in its direction with (empty) last, each sort with blanks last, then
 * record id), the level's references to each total, and `kept`, the `from` clause of the records that pass the record
 * filter and the report's filter, over which every one of those refers by alias. What they bind is in the start's
 * `chooseParams`, in the order the statement refers to them.
 */
interface ListChoice {
  g: ReportGroup | null; kind: ValueKind | null; grouping: GroupSql | null; order: string[]; totalRefs: string[]; kept: string;
}

/**
 * Every record of a list report for a file: the fields shown, in order (the grouped field first when the list does not
 * show it), the kind of value each holds, how many records there are, and the records in the report's order, a batch
 * at a time, all as they were at one instant.
 */
export interface ReportRecords { fields: FieldDef[]; kinds: ValueKind[]; total: number; batches(): AsyncGenerator<ExportRecord[]> }

interface Cursor { s: string; d: 'asc' | 'desc'; v: string | boolean | null; i: string }

function recordId(id: string): string {
  if (!isRecordId(id)) throw notFound();
  return id;
}

/** The search text as an `ilike` pattern matching it anywhere, or null for no search. */
function searchPattern(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') throw new AppError('invalid', 'Search must be text');
  const text = raw.trim();
  if (!text) return null;
  if (text.length > MAX_SEARCH) throw new AppError('invalid', 'Keep the search under 100 characters');
  if (text.includes('\0')) throw new AppError('invalid', "That search contains a character that can't be used");
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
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
  if (typeof c.s !== 'string' || (c.d !== 'asc' && c.d !== 'desc') || !isRecordId(c.i)) {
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
    case 'numeric': return typeof v === 'string' && SORT_NUMBER_RE.test(v);
    case 'date': return typeof v === 'string' && DATE_RE.test(v);
    default: return typeof v === 'string' && !v.includes('\0');
  }
}

/**
 * The most records `BulkAdd.add` takes in one call: the write counterpart of `REPORT_LIMITS.exportBatch`, and the
 * import's own batch (`IMPORT_LIMITS.batch`), so the number is stated once.
 */
export const BULK_BATCH: number = IMPORT_LIMITS.batch;
/**
 * The most values, in UTF-8 bytes of their text, one statement of `BulkAdd` binds: a batch whose values are longer is
 * written by as many statements as keep each within it, so no statement grows with how long a file's cells are.
 */
export const BULK_BYTES = 8 * 1024 * 1024;
export const BULK_NO_FILES = "Files can't be added this way";
export const BULK_NO_PEOPLE = "People can't be set this way";
export const BULK_MATCH_FIELD = 'Choose a text field of the linked table, or its record name';

/** The array each kind of column is bound as, one array a column. Fixed text, never from a table's design. */
const ARRAY_TYPE: Record<PlainFieldType | 'link' | 'user' | 'autonumber', string> = {
  text: 'text[]', number: 'numeric[]', date: 'date[]', checkbox: 'boolean[]', choice: 'text[]', link: 'bigint[]', user: 'uuid[]',
  autonumber: 'text[]',
};

/** What a bulk add checks a record against, with nothing written and no automation read (`RecordStore.bulkCheck`). */
export interface BulkCheck {
  /** The fields a new record may be given here: those the `add` decision does not hide. */
  fields: FieldDef[];
  readOnlyFieldIds: ReadonlySet<string>;
  /** What `create` would refuse this record for before it reads anything, by field id; null when it would take it. Nothing is written or read. */
  problems(input: Record<string, unknown>): Record<string, string> | null;
  /**
   * The places among `inputs` of the records their writer could not see once added (the `view` decision's record rule),
   * judged over the values, the maker filled in, by statements that read no record, one for each `BULK_BYTES` of their
   * values (one for an ordinary batch). [] and no statement when the
   * decision has no rule. Every input must be one `problems` takes. It reads on the store's pool, so a caller that holds
   * a transaction calls it before the transaction opens, never inside it (`add` makes the same judgement on its client).
   */
  unseen(inputs: readonly Record<string, unknown>[]): Promise<number[]>;
}

export interface BulkAdd extends BulkCheck {
  /**
   * The names of the table's automations that are on and that a record added can set off, in the app's order ([] when
   * the store watches no writes, or for a table made here). Read once for this `BulkAdd`, on the store's pool, by the
   * first call of this or of `add`; `add` queues runs of these and no others. A caller that holds its table's row asks
   * once it holds it, so that no automation of the table can be changed between the read and the commit.
   */
  setOff(): Promise<readonly string[]>;
  /**
   * Adds the records on `client`, which must be inside a transaction: all of them or, when one is refused (`invalid`,
   * its place among `inputs` under `fields.record`), none. Their ids, in the order given. At most `BULK_BATCH` a call,
   * written by one statement for each `BULK_BYTES` of their values (one for an ordinary batch). A record that links to one its writer may not see, or that its writer could not see once
   * added, is refused as `create` refuses it, with its place, before anything is written. A refusal by the database (a
   * record linked to deleted meanwhile) gives the place of the first record that links to it. Once written, the runs of
   * the automations the records set off are queued on `client`, as `create` queues one record's (`watchAdded`): one
   * statement more for the batch, and one before it that judges them when an automation has conditions. The records
   * are not counted here: `added` keeps their tally, and the owner of the transaction counts them once, as its last step
   * (`reserve`), so the account's billing row is held only for the moment before the commit.
   */
  add(client: PoolClient, inputs: readonly Record<string, unknown>[]): Promise<string[]>;
  /**
   * How many records `add` has written through this object: what the transaction that holds them counts with `reserve`
   * before it commits. One object counts one transaction's adds: when that transaction rolls back, the adds it kept
   * count stays, so an object is not used for a second transaction.
   */
  readonly added: number;
  /** For the owner of the transaction to call once it has committed: tells the watcher when `add` queued any run. */
  committed(): void;
}

export class RecordStore {
  private readonly limits: StoreLimits;
  private readonly now: () => Date;
  private readonly watch: WriteWatcher | undefined;
  private readonly reads: ReadGate | undefined;
  /** Where mapped database errors are reported; services that read beside the store report theirs here too. */
  readonly log: StoreLog;

  constructor(private readonly pool: Pool, private readonly authorize: Authorize, opts: StoreOptions = {}) {
    this.limits = opts.limits ?? LIMITS;
    this.log = opts.log ?? NO_LOG;
    this.now = opts.now ?? (() => new Date());
    this.watch = opts.watch;
    this.reads = opts.reads;
  }

  /** Runs a read in the account's place in the gate (the whole read, so a place is held for as long as its statements are). Only a public read takes a place: none calls another. */
  private reading<T>(ctx: AccessContext, run: () => Promise<T>): Promise<T> {
    return this.reads ? this.reads.run(ctx.accountId, run) : run();
  }

  /** Runs a query, answering its error as `storeError` says. */
  private async guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      throw storeError(err, this.log);
    }
  }

  /**
   * The values bound to a statement, once it is known there are not too many for Postgres to take. The read plan's
   * formula budget keeps a read far below the limit; should a statement pass it anyway, the read is answered as a clash
   * with a design change, never sent.
   */
  private bound(p: Params): unknown[] {
    if (p.values.length > this.limits.boundValues) throw appChanging();
    return p.values;
  }

  /**
   * `PERSON_MESSAGES.pick` under each person field of `fields` whose value in `input`, as `checkValue` accepts it, is not
   * one of the app's people; a field in `skip` (one that already has a message) is not looked at. The sent people are
   * looked up in one statement, and none when no person is sent. `fields` must be the writer's own fields.
   */
  private async unknownPeople(
    ctx: AccessContext, fields: readonly FieldDef[], input: Record<string, unknown>, skip: ReadonlySet<string>,
  ): Promise<Record<string, string>> {
    const problems: Record<string, string> = {};
    const sent = new Map<string, string>();
    for (const f of fields) {
      if (f.type !== 'user' || skip.has(f.id) || !Object.hasOwn(input, f.id) || input[f.id] === undefined) continue;
      const value = checkValue(f, input[f.id]);
      if ('value' in value && typeof value.value === 'string') sent.set(f.id, value.value);
    }
    if (sent.size > 0) {
      const people = await this.guarded(() => peopleOfApp(this.pool, ctx.accountId, ctx.appId, [...sent.values()]));
      for (const [fieldId, id] of sent) if (!people.has(id)) problems[fieldId] = PERSON_MESSAGES.pick;
    }
    return problems;
  }

  /**
   * The messages a save's sent values earn beyond `validateRecordInput`'s, under the fields `decision` lets its writer
   * receive (any other field in `input` is not looked at): a person who is not one of the app's people, and a link to a
   * record the writer may not see. A field in `skip` (one that already has a message) is not looked at. A caller that
   * refuses a save before the store does (a form) adds these, so every message of the save is told at once.
   */
  async sentProblems(
    ctx: AccessContext, table: TableDef, decision: Decision, input: Record<string, unknown>, skip: ReadonlySet<string> = new Set(),
  ): Promise<Record<string, string>> {
    const fields = this.visibleFields(table, decision);
    const problems = await this.unknownPeople(ctx, fields, input, skip);
    const links = new Map<string, string>();
    for (const f of fields) {
      if (f.type !== 'link' || skip.has(f.id) || Object.hasOwn(problems, f.id) || !Object.hasOwn(input, f.id) || input[f.id] === undefined) continue;
      const value = checkValue(f, input[f.id]);
      if ('value' in value && typeof value.value === 'string') links.set(f.id, value.value);
    }
    return { ...problems, ...(await this.linksInSight(ctx, table, links)) };
  }

  /**
   * A save's messages, told at once even when it has other problems: those `validateRecordInput` found (`checked`),
   * those of `sentProblems`, and `given`, the problems of values the server gives the record under fields the writer
   * receives. With `broken` (a value the server gives does not fit a field the writer does not receive) the answer's own
   * message is `GIVEN_VALUE_BROKEN`, with `fields` only when there are messages under fields they receive. Throws when
   * there is anything to tell; gives the checked values otherwise.
   */
  private async checkedInput(
    ctx: AccessContext, table: TableDef, decision: Decision, input: Record<string, unknown>, checked: Validated,
    given: { problems?: Record<string, string>; broken?: boolean } = {},
  ): Promise<Extract<Validated, { ok: true }>> {
    const problems: Record<string, string> = { ...(checked.ok ? {} : checked.fields), ...given.problems };
    Object.assign(problems, await this.sentProblems(ctx, table, decision, input, new Set(Object.keys(problems))));
    const any = Object.keys(problems).length > 0;
    if (given.broken) throw any ? new AppError('invalid', GIVEN_VALUE_BROKEN, problems) : new AppError('invalid', GIVEN_VALUE_BROKEN);
    if (!checked.ok || any) throw new AppError('invalid', 'Some fields need attention', problems);
    return checked;
  }

  /**
   * The ids among `ids` that name a record of the table, whatever any record rule says: for values the server gives a
   * record itself (a form's hidden defaults), which are the designer's and are saved whatever their writer may see. It
   * tells nothing to a person, and must not be used to answer one: it reads no field and applies no decision.
   */
  async existingIds(ctx: AccessContext, table: TableDef, ids: readonly string[]): Promise<Set<string>> {
    if (table.appId !== ctx.appId) throw notFound();
    const wanted = [...new Set(ids.filter(isRecordId))];
    if (wanted.length === 0) return new Set();
    return this.reading(ctx, async () => {
      const { rows } = await this.guarded(() => this.pool.query<{ id: string }>(
        `select id::text as id from ${qualified(ctx.accountId, table.id)} where id = any($1::bigint[])`, [wanted]));
      return new Set(rows.map((r) => r.id));
    });
  }

  /**
   * Asks `authorize` first, refusing in the action's own words (`REFUSED`), then refuses a table that is not in the
   * caller's app. That is all: it neither applies the decision's record rule nor looks at its hidden or read-only
   * fields. A caller outside the store that uses the decision must apply those itself, or pass the save on to the store.
   */
  async decide(ctx: AccessContext, table: TableDef, action: Action): Promise<Decision> {
    requireOpen(ctx, action);
    // Seeing the app as a role, a change is refused for that, whatever the role allows; a read or an export is decided
    // as the role's would be.
    if (isSeeingAs(ctx) && (action === 'add' || action === 'change' || action === 'delete')) throw seeingAsRefusal();
    const decision = await this.authorize(ctx, action, table.id);
    if (!decision.allowed) throw new AppError('forbidden', REFUSED[action]);
    if (table.appId !== ctx.appId) throw notFound();
    return decision;
  }

  /**
   * Puts into the records the files of every attachment field the plan reads, with one statement for all of them; none
   * when the plan reads no attachment field or there are no records. Errors are the caller's to answer.
   */
  private async fillFiles<R extends { id: string; values: Record<string, unknown> }>(
    q: Queryable, ctx: AccessContext, table: TableDef, plan: ReadPlan, records: R[],
  ): Promise<R[]> {
    const fieldIds = plan.fields.filter((f) => plan.readAs.get(f.id) === 'files').map((f) => f.id);
    if (fieldIds.length === 0 || records.length === 0) return records;
    const found = await filesOfRecords(q, ctx.accountId, table.id, fieldIds, records.map((r) => r.id));
    for (const record of records) {
      for (const [fieldId, list] of found.get(record.id) ?? []) (record.values as Record<string, unknown>)[fieldId] = list;
    }
    return records;
  }

  private visibleFields(table: TableDef, decision: Decision): FieldDef[] {
    return table.fields.filter((f) => !decision.hiddenFieldIds.has(f.id));
  }

  /**
   * The tables this one's links and rollups read from, each with the caller's own `view` decision. Gone tables are left
   * out. `read`: those tables as already read in this save, so they are not read again.
   */
  private async related(ctx: AccessContext, table: TableDef, read?: ReadonlyMap<string, TableDef>): Promise<Related> {
    const tables = read ?? await getTables(this.pool, relatedTableIds(table));
    const out = new Map<string, RelatedTable>();
    for (const [id, t] of tables) {
      if (t.appId !== table.appId) continue;
      out.set(id, { table: t, decision: await this.authorize(ctx, 'view', id) });
    }
    return out;
  }

  /**
   * The read plan; the account's time zone is read only when the table or a table it reads from has a formula. A caller
   * that has the related tables and the time zone already gives them (`given`), with `only` for a plan that chooses
   * records (`ReadEnv.only`).
   */
  private async plan(
    ctx: AccessContext, table: TableDef, decision: Decision, p: Params,
    given?: { related: Related; timeZone: string; only?: ReadonlySet<string>; labels?: ReadonlySet<string> },
  ): Promise<ReadPlan> {
    if (given) {
      const env = {
        timeZone: given.timeZone, budget: this.limits.formulas,
        ...(given.only ? { only: given.only } : {}), ...(given.labels ? { labels: given.labels } : {}),
      };
      return buildReadPlan(ctx.accountId, table, decision, given.related, p, env);
    }
    const related = await this.related(ctx, table);
    const hasFormula = (t: TableDef) => t.fields.some((f) => f.type === 'formula');
    const formulas = hasFormula(table) || [...related.values()].some((r) => hasFormula(r.table));
    const timeZone = formulas ? await accountTimeZone(this.pool, ctx.accountId) : 'UTC';
    return buildReadPlan(ctx.accountId, table, decision, related, p, { timeZone, budget: this.limits.formulas });
  }

  async list(ctx: AccessContext, table: TableDef, opts: ListOptions): Promise<Page<RecordDto>> {
    return this.reading(ctx, () => this.readList(ctx, table, opts));
  }

  private async readList(ctx: AccessContext, table: TableDef, opts: ListOptions): Promise<Page<RecordDto>> {
    const decision = await this.decide(ctx, table, 'view');

    const limit = opts.limit === undefined ? DEFAULT_LIMIT : opts.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
      throw new AppError('invalid', 'Limit must be a positive whole number');
    }
    const pageSize = Math.min(limit, MAX_LIMIT);

    const dir = opts.dir === undefined ? 'asc' : opts.dir;
    if (dir !== 'asc' && dir !== 'desc') throw new AppError('invalid', 'Sort direction must be asc or desc');
    const sortKey = opts.sort === undefined ? 'id' : opts.sort;
    const pattern = searchPattern(opts.search);
    if ((opts.linkField === undefined) !== (opts.linkedTo === undefined)) {
      throw new AppError('invalid', 'Give both linkField and linkedTo');
    }

    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const sort = sortKey === 'id' ? null : plan.sort(sortKey);
    if (sortKey !== 'id' && !sort) throw new AppError('invalid', "Can't sort by that field");

    const cursor = opts.cursor === undefined ? null : decodeCursor(opts.cursor);
    if (cursor && (cursor.s !== sortKey || cursor.d !== dir)) throw badCursor();
    if (cursor && sort && !cursorValueFits(sort.cast, cursor.v)) throw badCursor();

    let linked: { col: string; id: string } | null = null;
    if (opts.linkField !== undefined) {
      const link = plan.fields.find((f) => f.id === opts.linkField && f.type === 'link');
      if (!link) throw new AppError('invalid', "Can't list records by that field");
      if (!isRecordId(opts.linkedTo)) throw new AppError('invalid', 'That record id is not valid');
      linked = { col: quoteIdent(columnName(link.id)), id: opts.linkedTo };
    }

    const where: string[] = [];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    if (pattern !== null) where.push(`(${plan.label}) ilike ${p.add(pattern)} escape '\\'`);
    if (linked) where.push(`r.${linked.col} = ${p.add(linked.id)}::bigint`);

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
        from ${qualified(ctx.accountId, table.id)} as r${plan.from} ${where.length ? `where ${where.join(' and ')}` : ''}) as q
      ${keyset.length ? `where ${keyset.join(' and ')}` : ''}
      order by ${order} limit ${limitParam}`;

    let rows: Row[];
    try {
      rows = (await this.pool.query<Row>(sql, this.bound(p))).rows;
    } catch (err) {
      // A forged cursor value Postgres cannot read (class 22) is the caller's bad link, not a server fault.
      if (cursor && /^22/.test(pgCode(err) ?? '')) throw badCursor();
      throw storeError(err, this.log);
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
    const items = await this.guarded(() => this.fillFiles(this.pool, ctx, table, plan, pageRows.map((r) => rowToDto(plan, r))));
    return { items, nextCursor };
  }

  async get(ctx: AccessContext, table: TableDef, id: string): Promise<RecordDto> {
    return this.reading(ctx, async () => {
      const { plan, row } = await this.readOne(ctx, table, id);
      const [record] = await this.guarded(() => this.fillFiles(this.pool, ctx, table, plan, [rowToDto(plan, row)]));
      return record!;
    });
  }

  /** The record by its id, as the caller's `view` decision and record filter let it be read, with the plan it was read over; `not_found` when none. Its files are not read. */
  private async readOne(ctx: AccessContext, table: TableDef, id: string): Promise<{ plan: ReadPlan; row: Row }> {
    const decision = await this.decide(ctx, table, 'view');
    const rid = recordId(id);
    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const where = [`r.id = ${p.add(rid)}::bigint`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const { rows } = await this.guarded(() => this.pool.query<Row>(
      `select ${plan.select} from ${qualified(ctx.accountId, table.id)} as r${plan.from} where ${where.join(' and ')}`, this.bound(p)));
    if (!rows[0]) throw notFound();
    return { plan, row: rows[0] };
  }

  /**
   * The records with these ids the caller can see, in id order, in one read whatever the number of ids; ids that are
   * malformed, gone or outside the record filter are left out. The ids are bound as one array, so the bound values do not grow with them.
   * Their files are read with one statement more; with `files: false` (a caller that needs only the labels) they are
   * not read, and an attachment field reads [].
   */
  async getMany(ctx: AccessContext, table: TableDef, ids: readonly string[], opts: { files?: boolean } = {}): Promise<RecordDto[]> {
    return this.reading(ctx, () => this.readMany(ctx, table, ids, opts));
  }

  private async readMany(ctx: AccessContext, table: TableDef, ids: readonly string[], opts: { files?: boolean }): Promise<RecordDto[]> {
    const decision = await this.decide(ctx, table, 'view');
    const wanted = [...new Set(ids.filter(isRecordId))];
    if (wanted.length === 0) return [];
    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const where = [`r.id = any(${p.add(wanted)}::bigint[])`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const { rows } = await this.guarded(() => this.pool.query<Row>(
      `select ${plan.select} from ${qualified(ctx.accountId, table.id)} as r${plan.from}
       where ${where.join(' and ')} order by r.id`, this.bound(p)));
    const records = rows.map((row) => rowToDto(plan, row));
    return opts.files === false ? records : this.guarded(() => this.fillFiles(this.pool, ctx, table, plan, records));
  }

  /**
   * Runs a write that returns only the record id, then reads that record back on the same client as a read: with the
   * plan of the writer's `view` decision and under its record filter. A failed read-back leaves nothing written, and a
   * self-link rollup sees the row just written. When the row was written and the read-back finds nothing, the record as
   * saved is one its writer cannot see: the whole write is rolled back and answered `ROLE_MESSAGES.outOfSight`.
   * Resolves to undefined when the write matched nothing. The write may change the record's files after its row (see
   * `saveFiles`); the read-back reads them on the same client. `reads`: the related tables and the time zone as this
   * save already read them (for its automations), so they are not read twice. `last`, when given, runs after the
   * read-back and before the commit, as the transaction's last step: an add counts its record there (`reserve`).
   */
  private async writeAndRead(
    ctx: AccessContext, table: TableDef, view: Decision, write: (c: PoolClient) => Promise<Row | undefined>, reads: SaveReads | null = null,
    last?: (c: PoolClient) => Promise<void>,
  ): Promise<RecordDto | undefined> {
    // Built before the transaction so that no second connection is taken while this one is held.
    const p = new Params();
    const plan = reads
      ? await this.plan(ctx, table, view, p, { related: await this.related(ctx, table, reads.tables), timeZone: reads.timeZone })
      : await this.plan(ctx, table, view, p);
    // Checked before anything is written; the read-back binds the record's id and the record filter's values more.
    if (p.values.length + 1 + (view.recordFilter?.params.length ?? 0) > this.limits.boundValues) throw appChanging();
    try {
      return await withTransaction(this.pool, async (c) => {
        const written = await write(c);
        if (!written) return undefined;
        const where = [`r.id = ${p.add(written.id)}::bigint`];
        if (view.recordFilter) where.push(p.fragment(view.recordFilter));
        const { rows } = await c.query<Row>(
          `select ${plan.select} from ${qualified(ctx.accountId, table.id)} as r${plan.from} where ${where.join(' and ')}`,
          this.bound(p));
        if (!rows[0]) throw new AppError('invalid', ROLE_MESSAGES.outOfSight);
        const [record] = await this.fillFiles(c, ctx, table, plan, [rowToDto(plan, rows[0])]);
        if (last) await last(c);
        return record;
      });
    } catch (err) {
      const fieldId = isForeignKeyViolation(err) ? fieldIdFromConstraint((err as { constraint?: unknown }).constraint) : null;
      if (fieldId !== null && table.fields.some((f) => f.id === fieldId && f.type === 'link')) {
        // Only a value the server gave can be under a link its writer does not receive.
        if (view.hiddenFieldIds.has(fieldId)) throw new AppError('invalid', GIVEN_VALUE_BROKEN);
        throw new AppError('invalid', 'Some fields need attention', { [fieldId]: LINK_GONE });
      }
      throw storeError(err, this.log);
    }
  }

  /**
   * After the record's row is written (and locked) in this transaction: makes its sent attachment fields hold the files
   * wanted. A file that cannot be attached is thrown as its field's message, which rolls the whole save back.
   */
  private async saveFiles(c: PoolClient, ctx: AccessContext, table: TableDef, recordId: string, files: Record<string, string[]> | undefined) {
    if (!files) return;
    const problems = await setRecordFiles(c, ctx, table.id, recordId, files);
    if (Object.keys(problems).length > 0) throw new AppError('invalid', 'Some fields need attention', problems);
  }

  /**
   * What a save does for its table's automations, or null when the store has no watcher or no automation of the table
   * can be set off by it. A new record (`change` null) can set off an `added` or a `reaches`. An update can set off a
   * `changed` that watches any field or a field it sends (a field it does not send cannot change), and a `reaches`
   * whose conditions are sound: one that cannot be judged is never known to have come to meet them.
   *
   * Made after every refusal of the writer's own and before the write's transaction: the automations
   * (`watch.forTable`) and what judging them needs are read here, under `guarded`, and every statement the transaction
   * will send is built and its values counted. Inside the transaction, an update's `before` holds the record's row
   * (`for no key update`, the lock the update itself takes, so a save that links to the record is not made to wait; at
   * the version given and under the writer's record filter, as the update itself matches) and reads it
   * as it was, then the verdicts before when there is a `reaches`. Once the record is written, `after` finds the fields
   * whose stored value differs from before (compared by the database, so 2 and 2.000 are one number), reads the
   * verdicts after, and queues a run for each automation that fires:
   * - `added`: a new record whose conditions are met (or that has none);
   * - `changed`: an update that changed a field it watches (none: any field), whose conditions are met after (or none);
   * - `reaches`: conditions met after and, for an update, not met before;
   * - one whose conditions are not sound fires as if it had none, unjudged.
   * `committed` tells the watcher after the commit, when anything was queued. Nothing of it reaches the writer's
   * answer: the record is read back under their own decision, as without it.
   *
   * A write an automation's run makes (`cause`) queues its runs one deeper than that run, naming it as their cause, and
   * never sets off that automation on the record the run is for: an automation that changes its own record does not set
   * itself off again. A person's write (`cause` null) queues them at depth 1.
   */
  private async watchFor(ctx: AccessContext, table: TableDef, change: Change | null, cause: WriteCause | null = null): Promise<Watching | null> {
    const watch = this.watch;
    if (!watch) return null;
    const found = await this.guarded(() => watch.forTable(table.id));
    const may = (a: Watched) => (change
      ? a.kind === 'reaches' || (a.kind === 'changed' && (a.fieldIds.length === 0 || a.fieldIds.some((id) => change.sent.has(id))))
      : a.kind === 'added' || a.kind === 'reaches');
    const own = (a: Watched, recordId: string): boolean => cause !== null && a.id === cause.automationId
      && cause.forRecord !== null && cause.forRecord.tableId === table.id && cause.forRecord.recordId === recordId;
    let autos = found.filter((a) => may(a) && !(change && own(a, change.id)));
    if (autos.length === 0) return null;
    const judging = await this.guarded(() => this.judging(ctx, table, autos));
    if (change) autos = autos.filter((a) => a.kind === 'changed' || judging.sound.has(a.id));
    if (autos.length === 0) return null;

    const target = qualified(ctx.accountId, table.id);
    // A field's key in the record's JSON is its column's name; an attachment field the update sends is given one too.
    const byKey = new Map(table.fields.filter((f) => hasColumn(f.type) || change?.files.includes(f.id)).map((f) => [columnName(f.id), f.id]));
    const withFiles = (p: Params): string => this.snapshot(ctx, table, change?.files ?? [], p);
    let hold: { sql: string; values: unknown[] } | null = null;
    let differ: { sql: string; values: unknown[]; snapAt: number; idAt: number } | null = null;
    if (change) {
      if (change.version !== null) {
        const p = new Params();
        const where = [`r.id = ${p.add(change.id)}::bigint`, `r.version = ${p.add(change.version)}::integer`];
        if (change.filter) where.push(p.fragment(change.filter));
        hold = { sql: `select ${withFiles(p)}::text as snap from ${target} as r where ${where.join(' and ')} for no key update`, values: this.bound(p) };
      }
      if (autos.some((a) => a.kind === 'changed')) {
        const q = new Params();
        const snapAt = q.values.length;
        const snap = q.add(null);
        const after = withFiles(q);
        const idAt = q.values.length;
        // The record's JSON is made once (`offset 0` keeps it from being folded into the comparison of each key).
        differ = {
          sql: `select array(select b.key from jsonb_each(${snap}::jsonb) as b where b.value is distinct from (a.j -> b.key)) as changed
            from ${target} as r cross join lateral (select ${after} as j offset 0) as a where r.id = ${q.add(null)}::bigint`,
          values: this.bound(q), snapAt, idAt,
        };
      }
    }

    let queued = 0;
    return {
      reads: judging.reads,
      before: async (c, held, recordId = change?.id) => {
        if (!change || recordId === undefined) throw new Error('only an update is held before it is written');
        let snap = held;
        if (snap === undefined) {
          if (!hold) throw new Error('a change with no version holds its record itself');
          const row = (await c.query<{ snap: string }>(hold.sql, hold.values)).rows[0];
          if (!row) return undefined;
          snap = row.snap;
        }
        const met = autos.some((a) => a.kind === 'reaches') ? await judging.verdicts(c, recordId) : new Map<string, boolean>();
        return { snap, met };
      },
      after: async (c, recordId, before) => {
        let changed = new Set<string>();
        if (before && differ) {
          const values = [...differ.values];
          values[differ.snapAt] = before.snap;
          values[differ.idAt] = recordId;
          const keys = (await c.query<{ changed: string[] }>(differ.sql, values)).rows[0]?.changed ?? [];
          changed = new Set(keys.flatMap((key) => byKey.get(key) ?? []));
        }
        const due = autos.filter((a) => (a.kind === 'added' ? before === null
          : a.kind === 'changed' ? before !== null && (a.fieldIds.length === 0 ? changed.size > 0 : a.fieldIds.some((id) => changed.has(id)))
            : true));
        const met = due.some((a) => judging.sound.has(a.id)) ? await judging.verdicts(c, recordId) : new Map<string, boolean>();
        const fired: Fired[] = [];
        for (const a of due) {
          if (own(a, recordId)) continue;
          const judged = judging.sound.has(a.id);
          if (judged && met.get(a.id) === false) continue;
          if (judged && a.kind === 'reaches' && before?.met.get(a.id) === true) continue;
          fired.push({ automationId: a.id, recordId, event: a.kind, judged, depth: cause ? cause.depth + 1 : 1, causeRunId: cause?.runId ?? null });
        }
        queued = await watch.enqueue(c, ctx.appId, fired);
      },
      committed: () => {
        if (queued > 0) watch.queued();
      },
    };
  }

  /**
   * What a bulk add does for its table's automations, or null when the store has no watcher or no automation of the
   * table can be set off by a new record: for each record of a batch, what `watchFor` does for one `create` adds, with
   * a person's write's depth. Made before the batches, with the automations and what judging them needs read here;
   * once a batch is written, `after` judges its records by one statement (`verdictsOf`, none when no automation has
   * conditions) and queues their runs by one, on the batch's client, record by record in the order given and each
   * record's in the app's order. `committed` tells the watcher, once the caller's transaction committed, when anything
   * was queued.
   */
  private async watchAdded(ctx: AccessContext, table: TableDef): Promise<AddedWatch | null> {
    const watch = this.watch;
    if (!watch) return null;
    const found = await this.guarded(() => watch.forTable(table.id));
    const autos = found.filter((a) => a.kind === 'added' || a.kind === 'reaches');
    if (autos.length === 0) return null;
    const judging = await this.guarded(() => this.judging(ctx, table, autos));
    let queued = 0;
    return {
      names: autos.map((a) => a.name),
      after: async (c, recordIds) => {
        const met = autos.some((a) => judging.sound.has(a.id)) ? await judging.verdictsOf(c, recordIds) : new Map<string, ReadonlyMap<string, boolean>>();
        const fired: Fired[] = [];
        for (const recordId of recordIds) {
          for (const a of autos) {
            const judged = judging.sound.has(a.id);
            if (judged && met.get(recordId)?.get(a.id) === false) continue;
            fired.push({ automationId: a.id, recordId, event: a.kind, judged, depth: 1, causeRunId: null });
          }
        }
        queued += await watch.enqueue(c, ctx.appId, fired);
      },
      committed: () => {
        if (queued > 0) watch.queued();
      },
    };
  }

  /**
   * The record's row as JSON, keyed by column name, over the alias `r`; with `files`, each of those attachment fields
   * gains a key of its own holding its files' ids in the order the store keeps them, so a change of files is a change.
   */
  private snapshot(ctx: AccessContext, table: TableDef, files: readonly string[], p: Params): string {
    if (files.length === 0) return 'to_jsonb(r)';
    const lists = files.map((id) => `${p.add(columnName(id))}::text, (select coalesce(jsonb_agg(f.id order by f.attached_at, f.id), '[]'::jsonb)
      from core.files f where f.account_id = ${p.add(ctx.accountId)} and f.table_id = ${p.add(table.id)} and f.record_id = r.id
        and f.field_id = ${p.add(id)}::uuid)`);
    return `(to_jsonb(r) || jsonb_build_object(${lists.join(', ')}))`;
  }

  /**
   * The automations judged for the app (`Judging`), under the context of the first of them (`automationContext`) and
   * its own `view` decision, so nothing the writer's role hides or keeps out of sight changes a verdict. An automation's
   * conditions are sound when `filterProblems` finds nothing in them for the table as it is now, none is `is me` or
   * `is not me` (an automation is no person), a `reaches` has at least one, and the choosing plan has a value for each
   * field they name but a field of files (a formula past the budget or damaged has none). The judging statement reads
   * the record over that plan, behind a fence, with one `_m<k>` for each sound automation that has conditions:
   *
   *   select (<conditions of k>) as _m<k>, … from (select <values> from <table> as r<plan> where r.id = $n offset 0) as q
   *
   * It is built here, before the transaction, with the record's id bound last; only the id differs between runs.
   */
  private async judging(ctx: AccessContext, table: TableDef, autos: readonly Watched[]): Promise<Judging> {
    const actx = automationContext(ctx.accountId, ctx.appId, autos[0]!.id);
    const decision = await this.decide(actx, table, 'view');
    // Conditions name fields of related tables; with none at all, the tables are not read.
    const read = autos.every((a) => conditionless(a.filter)) ? null : await getTables(this.pool, relatedTableIds(table));
    const related: Related = read ? await this.related(actx, table, read) : new Map();
    const tables = tablesOf(related);
    const scope = { fields: table.fields, tables };
    const sound = new Set<string>();
    const filters = new Map<string, Filter>();
    for (const a of autos) {
      if (Object.keys(filterProblems(a.filter, scope, 'run')).length > 0) continue;
      const filter = cleanFilter(a.filter as Filter, scope);
      if (filter.conditions.some((c) => c.op === 'isMe' || c.op === 'isNotMe')) continue;
      if (a.kind === 'reaches' && filter.conditions.length === 0) continue;
      sound.add(a.id);
      if (filter.conditions.length > 0) filters.set(a.id, filter);
    }
    const none: Judging = { sound, verdicts: async () => new Map(), verdictsOf: async () => new Map(), reads: null };
    if (filters.size === 0) return none;

    const timeZone = await accountTimeZone(this.pool, ctx.accountId);
    const p = new Params();
    const named = new Set([...filters.values()].flatMap((f) => f.conditions.map((c) => c.fieldId)));
    const choose = await this.plan(actx, table, decision, p, { related, timeZone, only: named });
    for (const [id, filter] of filters) {
      // A field of files is judged from its files, which the plan reads only when the decision shows the field.
      const unread = filter.conditions.some((c) => choose.readAs.get(c.fieldId) !== 'files' && choose.value(c.fieldId) === null);
      if (unread) {
        filters.delete(id);
        sound.delete(id);
      }
    }
    if (filters.size === 0) return { ...none, reads: { tables: read!, timeZone } };

    const level = new ValueLevel('q');
    const refs = new Map<string, string>();
    for (const fieldId of named) {
      const value = choose.value(fieldId);
      if (value) refs.set(fieldId, level.add(value.sql));
    }
    const today = todayIn(timeZone, this.now());
    const columns: string[] = [];
    const aliases = new Map<string, string>();
    for (const [id, filter] of filters) {
      const alias = `_m${columns.length}`;
      const env = { accountId: ctx.accountId, table, tables, today, recordId: level.recordId, me: meOf(automationContext(ctx.accountId, ctx.appId, id)) };
      columns.push(`${filterSql(filter, refs, p, env)} as ${alias}`);
      aliases.set(id, alias);
    }
    const at = p.values.length;
    const idParam = p.add(null);
    const from = `${qualified(ctx.accountId, table.id)} as r${choose.from}`;
    const sql = `select ${columns.join(', ')}
      from (select ${level.select} from ${from} where r.id = ${idParam}::bigint offset 0) as q`;
    // The same for a batch of records (a bulk add's), each row naming its record; only the bound ids differ.
    const many = `select ${level.recordId}::text as _rid, ${columns.join(', ')}
      from (select ${level.select} from ${from} where r.id = any(${idParam}::bigint[]) offset 0) as q`;
    // Checked before anything is written, so a statement too large is answered before the transaction.
    this.bound(p);
    const met = (row: Row | undefined) => new Map([...aliases].map(([automationId, alias]) => [automationId, row?.[alias] === true]));
    return {
      sound,
      reads: read ? { tables: read, timeZone } : null,
      verdicts: async (c, recordId) => {
        const values = [...p.values];
        values[at] = recordId;
        return met((await c.query<Row>(sql, values)).rows[0]);
      },
      verdictsOf: async (c, recordIds) => {
        const values = [...p.values];
        values[at] = recordIds;
        const found = new Map((await c.query<Row>(many, values)).rows.map((row) => [String(row._rid), row]));
        return new Map(recordIds.map((recordId) => [recordId, met(found.get(recordId))]));
      },
    };
  }

  /**
   * The messages for links to records their writer may not see, from `sent` (link field -> record id). For each table
   * the links point at whose `view` decision has a record filter, one statement finds which of the sent ids pass it; a
   * sent id that does not, or that names nothing, gets the words a link to a deleted record gets. A table the writer
   * may not view at all lets no id through. Made once, before the write, as the people check is: a record changed in
   * the moment between is linked.
   */
  private async linksInSight(ctx: AccessContext, table: TableDef, sent: ReadonlyMap<string, string>): Promise<Record<string, string>> {
    const byTarget = new Map<string, Map<string, string>>();   // target table -> link field -> sent id
    for (const f of table.fields) {
      const id = sent.get(f.id);
      if (f.type !== 'link' || f.config?.kind !== 'link' || id === undefined) continue;
      const target = (f.config as LinkConfig).targetTableId;
      byTarget.set(target, (byTarget.get(target) ?? new Map<string, string>()).set(f.id, id));
    }
    const problems: Record<string, string> = {};
    for (const [target, links] of byTarget) {
      const view = await this.authorize(ctx, 'view', target);
      if (view.allowed && !view.recordFilter) continue;
      let seen = new Set<string>();
      if (view.allowed && view.recordFilter) {
        const p = new Params();
        const ids = p.add([...new Set(links.values())]);
        const filter = p.fragment(view.recordFilter);
        const { rows } = await this.guarded(() => this.pool.query<{ id: string }>(
          `select id::text as id from ${qualified(ctx.accountId, target)} where id = any(${ids}::bigint[]) and ${filter}`, this.bound(p)));
        seen = new Set(rows.map((r) => r.id));
      }
      for (const [fieldId, id] of links) if (!seen.has(id)) problems[fieldId] = LINK_GONE;
    }
    return problems;
  }

  /**
   * The link fields among `links` (link field -> record id) whose record no longer exists, with one statement for each
   * table they point at, whatever the writer may see: for values the server gives a record (a form's hidden defaults).
   * With `lock`, each record found is held (`for key share`) until the transaction of `q` ends, so it cannot go before
   * the insert that links to it.
   */
  private async goneLinks(q: Queryable, ctx: AccessContext, table: TableDef, links: ReadonlyMap<string, string>, lock = false): Promise<string[]> {
    const byTarget = new Map<string, Map<string, string>>();
    for (const f of table.fields) {
      const id = links.get(f.id);
      if (f.type !== 'link' || f.config?.kind !== 'link' || id === undefined) continue;
      const target = (f.config as LinkConfig).targetTableId;
      byTarget.set(target, (byTarget.get(target) ?? new Map<string, string>()).set(f.id, id));
    }
    const gone: string[] = [];
    for (const [target, sent] of byTarget) {
      const ids = [...new Set(sent.values())].sort();
      const { rows } = await q.query<{ id: string }>(
        `select id::text as id from ${qualified(ctx.accountId, target)} where id = any($1::bigint[]) order by id${lock ? ' for key share' : ''}`, [ids]);
      const found = new Set(rows.map((r) => r.id));
      for (const [fieldId, id] of sent) if (!found.has(id)) gone.push(fieldId);
    }
    return gone;
  }

  /**
   * Values the server gives a new record itself (a form's hidden defaults), checked as values against every field of
   * the table that holds one, but not against what their writer may see or change. A required one must have a value.
   * A given person is not checked against the app's people: forms cannot default a person today
   * (`PERSON_CANT.beDefaulted`), and a future caller that gives one must check it first.
   */
  private givenValues(table: TableDef, set: Record<string, unknown>) {
    const values: Record<string, string | boolean | null> = {};
    const files: Record<string, string[]> = {};
    const problems: Record<string, string> = {};
    for (const [id, raw] of Object.entries(set)) {
      if (raw === undefined) continue;
      const field = table.fields.find((f) => f.id === id);
      if (!field) { problems[id] = UNKNOWN_FIELD; continue; }
      if (field.required && isMissingInput(field, raw)) { problems[id] = FIELD_REQUIRED; continue; }
      if (field.type === 'attachment') {
        const ids = raw === null ? { ids: [] } : checkFileIds(raw);
        if ('error' in ids) problems[id] = ids.error;
        else files[id] = ids.ids;
        continue;
      }
      // As the writer's own values: a checkbox given nothing is unticked.
      const checked = raw === null ? { value: field.type === 'checkbox' ? false : null } : checkValue(field, raw);
      if ('error' in checked) problems[id] = checked.error;
      else values[id] = checked.value;
    }
    return { values, files, problems };
  }

  /**
   * A new record. Its writer sends `input`, which is checked against what their `add` decision lets them see and
   * change; `opts.set` holds values the server gives the record itself (a form's hidden defaults), checked as values but
   * not against what their writer may see or change, and merged over the input. A person field the role's rule fills
   * (`Decision.fill`) that neither gives is the maker's: when the writer may change it, before Required is asked, so the
   * fill meets it; when it is read-only, after. The record is read back under the writer's `view` decision, so it must
   * be one they can see.
   *
   * A given link whose record no longer exists is told to those who design the app (the owner and App admins) under its
   * field, as a deleted record always was, and to anyone else as `GIVEN_VALUE_BROKEN`, never under a field: they did
   * not choose it, and the form that gave it may not show it. It is looked for with the writer's own problems, so all
   * are told at once, and again inside the write's transaction just before the insert, holding the records it links
   * to, so one deleted in the moment between is told the same way.
   */
  async create(ctx: AccessContext, table: TableDef, input: Record<string, unknown>, opts: { set?: Record<string, unknown> } = {}): Promise<RecordDto> {
    return this.createRecord(ctx, table, input, opts, null);
  }

  /** `create`, and with `cause` an automation's: its runs queued as `watchFor` says, and the write noted as its last statement. */
  private async createRecord(
    ctx: AccessContext, table: TableDef, input: Record<string, unknown>, opts: { set?: Record<string, unknown> }, cause: WriteCause | null,
  ): Promise<RecordDto> {
    const decision = await this.decide(ctx, table, 'add');
    const view = await this.decide(ctx, table, 'view');
    const fields = this.visibleFields(table, decision);
    const set = opts.set ?? {};
    const given = this.givenValues(table, set);
    const setIds = Object.keys(set).filter((id) => set[id] !== undefined);
    // A field the server gives a value is not the writer's to write: a value they send for it is refused as read-only.
    const fixed = new Set([...decision.readOnlyFieldIds, ...setIds]);

    // The maker goes in now where the writer could have filled it in, so Required is met; where they could not, after.
    const fill = decision.fill;
    const sent: Record<string, unknown> = { ...input };
    const fillLater: string[] = [];
    for (const id of fill?.fieldIds ?? []) {
      if (!leftEmpty(input, id) || setIds.includes(id)) continue;
      if (fields.some((f) => f.id === id) && !fixed.has(id)) sent[id] = fill?.userId;
      // A value sent for a read-only field, even an empty one, is refused by the check below.
      else if (!Object.hasOwn(input, id) || input[id] === undefined) fillLater.push(id);
    }

    // A given value's problem is told under its field only to a writer who receives that field; anyone else is told
    // the app needs mending, never which field. An id that is no field of the table names nothing they cannot see: it
    // is an unknown field under its own id, for everyone.
    const received = new Set(fields.map((f) => f.id));
    const shown: Record<string, string> = {};
    let broken = false;
    for (const [id, message] of Object.entries(given.problems)) {
      if (received.has(id) || !table.fields.some((f) => f.id === id)) shown[id] = message;
      else broken = true;
    }
    const givenLinks = new Map<string, string>();
    for (const [id, value] of Object.entries(given.values)) {
      if (typeof value === 'string' && table.fields.some((f) => f.id === id && f.type === 'link')) givenLinks.set(id, value);
    }
    // Those who design the table are told a given link gone under its field; anyone else that the app needs mending.
    // Asked only when there is a given link to tell of.
    const designs = givenLinks.size > 0 && (await this.authorize(ctx, 'design', table.id)).allowed;
    const linksGone = (gone: readonly string[]): AppError =>
      (designs ? new AppError('invalid', 'Some fields need attention', Object.fromEntries(gone.map((id) => [id, LINK_GONE])))
        : new AppError('invalid', GIVEN_VALUE_BROKEN));
    for (const id of await this.guarded(() => this.goneLinks(this.pool, ctx, table, givenLinks))) {
      if (designs) shown[id] ??= LINK_GONE;
      else broken = true;
    }
    const checked = await this.checkedInput(ctx, table, decision, sent, validateRecordInput(fields, sent, 'create', fixed), { problems: shown, broken });

    const values: Record<string, string | boolean | null> = { ...checked.values };
    if (fill) for (const id of fillLater) values[id] = fill.userId;
    Object.assign(values, given.values);
    const files = checked.files || Object.keys(given.files).length > 0 ? { ...checked.files, ...given.files } : undefined;

    const p = new Params();
    const cols = ['created_by', 'updated_by'];
    const user = p.add(ctx.userId);
    const vals = [user, user];
    for (const [fieldId, value] of Object.entries(values)) {
      cols.push(quoteIdent(columnName(fieldId)));
      vals.push(p.add(value));
    }
    const watching = await this.watchFor(ctx, table, null, cause);
    const made = (await this.writeAndRead(ctx, table, view, async (c) => {
      const gone = await this.goneLinks(c, ctx, table, givenLinks, true);
      if (gone.length > 0) throw linksGone(gone);
      // The record's numbers are taken last before its insert, in its own transaction: a record that is not made gives them back.
      for (const [fieldId, numbers] of await giveNumbers(c, table, 1)) {
        cols.push(quoteIdent(columnName(fieldId)));
        vals.push(p.add(numbers[0]!));
      }
      const sql = `insert into ${qualified(ctx.accountId, table.id)} (${cols.join(', ')}) values (${vals.join(', ')}) returning id::text as id`;
      const row = (await c.query<Row>(sql, this.bound(p))).rows[0]!;
      await this.saveFiles(c, ctx, table, String(row.id), files);
      await watching?.after(c, String(row.id), null);
      if (cause) await this.watch?.noteEffect(c, cause, { tableId: table.id, recordId: String(row.id) });
      return row;
    }, watching?.reads, (c) => reserve(c, counterOf(ctx), 1)))!;
    watching?.committed();
    return made;
  }

  /**
   * What adding many records to a table goes through: the `add` decision and the `view` decision, asked once, and with
   * them the fields a new record may be given, a check of one record that writes nothing (`problems`, the check `create`
   * makes before it reads anything), `unseen`, and `add`, which writes a batch with one statement on the caller's
   * transaction. Nothing is read back. A person field the role's rule fills is the maker's, as in `create`, and a person
   * field sent null or '' is left empty, as `create` leaves it; a file or a person is never taken (`BULK_NO_FILES`,
   * `BULK_NO_PEOPLE`), and a field the writer may not change is refused as read-only whatever its kind. Once the
   * decisions allow it, the add reads the table's automations a new record can set off (`watchAdded`) once, on the
   * store's pool, at its first `setOff` or `add` (see `BulkAdd.setOff`).
   */
  async bulkAdd(ctx: AccessContext, table: TableDef): Promise<BulkAdd> {
    return this.bulk(ctx, table, () => this.watchAdded(ctx, table));
  }

  /** `bulkAdd`'s decisions and checks without its `add`, for a caller that only judges records: no automation is read. */
  async bulkCheck(ctx: AccessContext, table: TableDef): Promise<BulkCheck> {
    const { fields, readOnlyFieldIds, problems, unseen } = await this.bulk(ctx, table, async () => null);
    return { fields, readOnlyFieldIds, problems, unseen };
  }

  /**
   * `bulkAdd` for records added in the transaction that made their table (a template's examples, a new table's first
   * records from a file): there is nothing yet for an automation to be on, so none is read and none is set off. `client`
   * must be that transaction's; a pool is refused. Before anything else, one statement on it checks that the table's
   * row was written by this transaction and that the table has no automation, and anything else is refused as a mistake
   * of the caller's: every other bulk add goes through `bulkAdd`, with everything a write means.
   */
  async bulkAddToTableMadeHere(client: PoolClient, ctx: AccessContext, table: TableDef): Promise<BulkAdd> {
    if (!inTransaction(client)) throw new Error('records are added to a table made here only inside the transaction that made it');
    const { rows } = await client.query<{ here: boolean; automated: boolean }>(
      `select t.xmin = pg_current_xact_id()::xid as here, exists (select 1 from core.automations a where a.table_id = t.id) as automated
         from core.tables t where t.id = $1`, [table.id]);
    if (rows[0]?.here !== true || rows[0].automated) throw new Error('records are added this way only to a table made in this transaction, before it has any automation');
    return this.bulk(ctx, table, async () => null);
  }

  /** What `bulkAdd`, `bulkCheck` and `bulkAddToTableMadeHere` share; `watched` is asked once, at the first `setOff` or `add`. */
  private async bulk(ctx: AccessContext, table: TableDef, watched: () => Promise<AddedWatch | null>): Promise<BulkAdd> {
    const decision = await this.decide(ctx, table, 'add');
    const view = await this.decide(ctx, table, 'view');
    const fields = this.visibleFields(table, decision);
    const fill = decision.fill;
    // A rule names no field hidden from its role (`fittingRule`), so every field it fills is one of the writer's.
    const fillIds = (fill?.fieldIds ?? []).filter((id) => fields.some((f) => f.id === id));
    // Every Automatic number field of the table is written, whether or not the writer may see it: the server gives it.
    const columns = [...fields.filter((f) => hasColumn(f.type) && f.type !== 'autonumber'), ...table.fields.filter((f) => f.type === 'autonumber')];
    // The link fields whose target this writer may not view, or sees only part of, by target table: checked for each
    // batch, as `linksInSight` checks a save.
    const ruled = new Map<string, { seen: Decision; fieldIds: string[] }>();
    for (const f of fields) {
      if (f.type !== 'link' || f.config?.kind !== 'link') continue;
      const tableId = (f.config as LinkConfig).targetTableId;
      const known = ruled.get(tableId);
      if (known) {
        known.fieldIds.push(f.id);
        continue;
      }
      const seen = await this.authorize(ctx, 'view', tableId);
      if (!seen.allowed || seen.recordFilter) ruled.set(tableId, { seen, fieldIds: [f.id] });
    }
    const check = (input: Record<string, unknown>): Validated => {
      // A file, or a person other than none, is refused under its field, told with every other problem of the record;
      // the right comes before the kind, so one sent to a field the writer may not change is left to the read-only check.
      const refused: Record<string, string> = {};
      const sent: Record<string, unknown> = { ...input };
      for (const f of fields) {
        if (!Object.hasOwn(input, f.id) || input[f.id] === undefined || decision.readOnlyFieldIds.has(f.id)) continue;
        if (f.type === 'attachment') refused[f.id] = BULK_NO_FILES;
        else if (f.type === 'user' && !leftEmpty(input, f.id)) refused[f.id] = BULK_NO_PEOPLE;
        if (Object.hasOwn(refused, f.id)) delete sent[f.id];
      }
      // The maker goes in where the writer could have filled it in, so Required is met; where they could not, after (as `create`).
      const later: string[] = [];
      for (const id of fillIds) {
        if (!decision.readOnlyFieldIds.has(id)) {
          if (leftEmpty(input, id)) sent[id] = fill!.userId;
        } else if (!Object.hasOwn(input, id) || input[id] === undefined) later.push(id);
      }
      const checked = validateRecordInput(fields, sent, 'create', decision.readOnlyFieldIds);
      if (Object.keys(refused).length > 0) return { ok: false, fields: { ...(checked.ok ? {} : checked.fields), ...refused } };
      if (checked.ok) for (const id of later) checked.values[id] = fill!.userId;
      return checked;
    };
    let watching: AddedWatch | null = null;
    let reading: Promise<AddedWatch | null> | null = null;
    const watchNow = async (): Promise<AddedWatch | null> => (watching = await (reading ??= watched()));
    const target = qualified(ctx.accountId, table.id);
    const names = columns.map((f) => quoteIdent(columnName(f.id)));
    /** One array for each column, so the values bound do not grow with the number of records. */
    const arrays = (p: Params, rows: readonly Record<string, string | boolean | null>[]): string[] => columns.map((f) =>
      `${p.add(rows.map((values) => values[f.id] ?? (f.type === 'checkbox' ? false : null)))}::${ARRAY_TYPE[f.type as PlainFieldType | 'link' | 'user' | 'autonumber']}`);
    const valuesOf = (inputs: readonly Record<string, unknown>[]) => inputs.map((input, n) => {
      const checked = check(input);
      if (!checked.ok) throw new AppError('invalid', 'Some fields need attention', { ...checked.fields, record: String(n) });
      return checked.values;
    });
    /** The rows in runs of at most `BULK_BYTES` of the values their columns bind, each with the place of its first row; a row is never split. */
    const pieces = (rows: readonly Record<string, string | boolean | null>[]) => {
      const cut: { at: number; rows: Record<string, string | boolean | null>[] }[] = [];
      let bytes = 0;
      rows.forEach((values, n) => {
        const size = columns.reduce((sum, f) => {
          const v = values[f.id];
          return sum + (typeof v === 'string' ? Buffer.byteLength(v) : 1);
        }, 0);
        const last = cut.at(-1);
        if (last && bytes + size <= BULK_BYTES) {
          last.rows.push(values);
          bytes += size;
        } else {
          cut.push({ at: n, rows: [values] });
          bytes = size;
        }
      });
      return cut;
    };
    /** `outOfSight` over every piece of the rows, with places among all of them. */
    const outOfSightAll = async (q: Queryable, rows: readonly Record<string, string | boolean | null>[]): Promise<number[]> => {
      const places: number[] = [];
      for (const piece of pieces(rows)) places.push(...(await outOfSight(q, piece.rows)).map((i) => piece.at + i));
      return places;
    };
    /**
     * The places among `rows` (checked values) of the records the `view` decision's rule would not pass once added, judged
     * over the values by one statement on `q` that reads no record. The rule names only fields the writer is not hidden
     * from that have a column, and the values bound are those the insert stores, so this is what a read-back would find.
     */
    const outOfSight = async (q: Queryable, rows: readonly Record<string, string | boolean | null>[]): Promise<number[]> => {
      if (!view.recordFilter || rows.length === 0) return [];
      const p = new Params();
      // The rule stands as a conjunct of a `where` and nowhere else: the records it passes are read, and the others are the unseen ones.
      const sql = `select r.n::int as n from unnest(${arrays(p, rows).join(', ')}) with ordinality as r(${[...names, 'n'].join(', ')})
                    where ${p.fragment(view.recordFilter)}`;
      const { rows: passed } = await q.query<{ n: number }>(sql, this.bound(p));
      const kept = new Set(passed.map((r) => r.n));
      return rows.flatMap((_, i) => (kept.has(i + 1) ? [] : [i]));
    };
    let added = 0;
    return {
      fields, readOnlyFieldIds: decision.readOnlyFieldIds,
      get added() { return added; },
      problems: (input) => {
        const checked = check(input);
        return checked.ok ? null : checked.fields;
      },
      unseen: async (inputs) => {
        if (!view.recordFilter || inputs.length === 0) return [];
        const rows = valuesOf(inputs);
        return this.guarded(() => outOfSightAll(this.pool, rows));
      },
      setOff: async () => (await watchNow())?.names ?? [],
      add: async (client, inputs) => {
        if (!inTransaction(client)) throw new Error('records are added in bulk inside a transaction');
        if (inputs.length > BULK_BATCH) throw new Error(`at most ${BULK_BATCH} records are added by one statement`);
        if (inputs.length === 0) return [];
        const rows = valuesOf(inputs);
        const watch = await watchNow();
        try {
          // A link to a record its writer may not see is told as a link to a record that is gone, with its record's place.
          for (const [tableId, { seen, fieldIds }] of ruled) {
            const wanted = [...new Set(rows.flatMap((values) => fieldIds.map((id) => values[id])).filter((v): v is string => typeof v === 'string'))];
            if (wanted.length === 0) continue;
            let inSight = new Set<string>();
            if (seen.allowed && seen.recordFilter) {
              const q = new Params();
              const found = await client.query<{ id: string }>(
                `select id::text as id from ${qualified(ctx.accountId, tableId)} where id = any(${q.add(wanted)}::bigint[]) and ${q.fragment(seen.recordFilter)}`, this.bound(q));
              inSight = new Set(found.rows.map((r) => r.id));
            }
            const out = (values: Record<string, string | boolean | null>) =>
              fieldIds.find((id) => typeof values[id] === 'string' && !inSight.has(values[id] as string));
            const n = rows.findIndex((values) => out(values) !== undefined);
            if (n >= 0) throw new AppError('invalid', 'Some fields need attention', { [out(rows[n]!)!]: LINK_GONE, record: String(n) });
          }
          // As `create` reads a record back under its writer's `view` decision, every record added must be one they can
          // see: judged before anything is written, so a refused batch leaves nothing in the caller's transaction.
          const unseen = await outOfSightAll(client, rows);
          if (unseen.length > 0) throw new AppError('invalid', ROLE_MESSAGES.outOfSight, { record: String(unseen[0]) });
          // Each record's numbers, taken in this transaction after everything that could refuse the batch has been judged.
          for (const [fieldId, numbers] of await giveNumbers(client, table, rows.length)) {
            rows.forEach((values, n) => { values[fieldId] = numbers[n]!; });
          }
          const aliases = columns.map((_, i) => `c${i}`);
          const ids: string[] = [];
          for (const piece of pieces(rows)) {
            const p = new Params();
            const user = p.add(ctx.userId);
            const sql = columns.length === 0
              ? `insert into ${target} (created_by, updated_by) select ${user}::uuid, ${user}::uuid from generate_series(1, ${p.add(piece.rows.length)}::int) returning id::text as id`
              : `insert into ${target} (created_by, updated_by, ${names.join(', ')})
                 select ${user}::uuid, ${user}::uuid, ${aliases.map((a) => `u.${a}`).join(', ')}
                   from unnest(${arrays(p, piece.rows).join(', ')}) with ordinality as u(${[...aliases, 'n'].join(', ')}) order by u.n
                 returning id::text as id`;
            const { rows: made } = await client.query<{ id: string }>(sql, this.bound(p));
            // Identity values are given in the order the rows arrive, which the statement fixes; sorted, they are the piece's order.
            ids.push(...made.map((r) => r.id).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)));
          }
          // The runs the batch sets off, queued on `client` as `create` queues a record's in its own transaction.
          await watch?.after(client, ids);
          added += ids.length;
          return ids;
        } catch (err) {
          if (err instanceof AppError) throw err;
          const fieldId = isForeignKeyViolation(err) ? fieldIdFromConstraint((err as { constraint?: unknown }).constraint) : null;
          if (fieldId !== null && table.fields.some((f) => f.id === fieldId && f.type === 'link')) {
            // The record linked to is named in the error's detail (`Key (…)=(<id>) is not present …`): its first record is the place.
            const id = /\)=\((\d+)\)/.exec(String((err as { detail?: unknown }).detail ?? ''))?.[1];
            const n = id === undefined ? -1 : rows.findIndex((values) => values[fieldId] === id);
            throw new AppError('invalid', 'Some fields need attention', { [fieldId]: LINK_GONE, ...(n >= 0 ? { record: String(n) } : {}) });
          }
          throw storeError(err, this.log);
        }
      },
      committed: () => (watching as AddedWatch | null)?.committed(),
    };
  }

  /**
   * For each text, the records of the table it names: those whose `by` field (the record's name when `by` is null)
   * holds the same text. The same text is the one `is` finds in a filter: in small letters (`lower`, so an accented
   * capital is its small letter, but a letter is never the same as itself without its accent) and without white space
   * at either end (`SPACE`); white space inside counts as it is, one space for one space. A text that is empty or only
   * white space names no record, and neither does one Postgres cannot hold (a NUL). A number, date, checkbox, link or
   * person is not text and cannot be `by` (`BULK_MATCH_FIELD`); a choice, a text formula and a text lookup can.
   * Answers, in the order of `texts`, how many records match and the id of the first made (the smallest). Read under
   * the `view` decision and its record filter, so a record the person may not see is neither found nor counted, and a
   * field hidden from them is refused as a field that is not text, in the same words. One statement whatever the number
   * of texts. The plan's whole select list is carried in the statement so that every value the plan bound has its
   * place; nothing reads those columns, and the planner leaves them out. With no texts it answers [] at once and reads
   * nothing, so `by` is not looked at.
   */
  async matchText(ctx: AccessContext, table: TableDef, by: string | null, texts: readonly string[]): Promise<{ matches: number; id: string | null }[]> {
    return this.reading(ctx, () => this.readMatches(ctx, table, by, texts));
  }

  private async readMatches(ctx: AccessContext, table: TableDef, by: string | null, texts: readonly string[]): Promise<{ matches: number; id: string | null }[]> {
    const decision = await this.decide(ctx, table, 'view');
    if (texts.length === 0) return [];
    const p = new Params();
    const plan = await this.plan(ctx, table, decision, p);
    const value = by === null ? null : plan.value(by);
    if (by !== null && (!value || value.cast !== 'text')) throw new AppError('invalid', BULK_MATCH_FIELD);
    const text = value ? value.sql : plan.label;
    const fold = (x: string) => foldText(`regexp_replace(${x}, '^${SPACE}+|${SPACE}+$', '', 'g')`);
    const sent = texts.map((t) => (t.includes('\0') ? null : t));
    const where = decision.recordFilter ? ` where ${p.fragment(decision.recordFilter)}` : '';
    const sql = `select u.n::int as n, count(q._rid)::int as matches, min(q._rid)::text as id
        from (select n, ${fold('t')} as k from unnest(${p.add(sent)}::text[]) with ordinality as t(t, n)) as u
        left join (select r.id as _rid, ${fold(`(${text})`)} as _k, ${plan.select}
                     from ${qualified(ctx.accountId, table.id)} as r${plan.from}${where}) as q
          on q._k = u.k and u.k <> ''
       group by u.n order by u.n`;
    const { rows } = await this.guarded(() => this.pool.query<{ n: number; matches: number; id: string | null }>(sql, this.bound(p)));
    return rows.map((r) => ({ matches: r.matches, id: r.matches > 0 ? r.id : null }));
  }

  /**
   * Deletes the record only while it is at `version`, under the `delete` decision and its record filter: `deleted`. The
   * version is judged by the statement that deletes, so a save that commits first, even while the delete waits on it,
   * keeps the record: `changed`. `gone` when there is no such record in the writer's reach (an id that names nothing, or
   * a record outside the filter, alike); `linked` when other records link to it, and it stays. Its files go with it in
   * the same transaction, as `delete` takes them.
   */
  async deleteUnchanged(ctx: AccessContext, table: TableDef, id: string, version: number): Promise<'deleted' | 'changed' | 'gone' | 'linked'> {
    const decision = await this.decide(ctx, table, 'delete');
    if (!isRecordId(id)) return 'gone';
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > MAX_VERSION) {
      throw new AppError('invalid', 'Reload the record and try again');
    }
    const done = await this.deleteRow(ctx, table, decision, id, version);
    if ('linkedField' in done) return 'linked';
    if (done.deleted) return 'deleted';
    return (await this.inReach(ctx, table, decision, id)) ? 'changed' : 'gone';
  }

  /**
   * A change to a record the writer's `change` decision lets them reach: a record outside its record filter is
   * `not_found` before anything is written. The record is read back under their `view` decision, so a change that would
   * take it out of their sight is refused and writes nothing. A change that sends anything is watched (`watchFor`): its
   * record's row is held from before its statement, and the runs it sets off are queued in its transaction.
   */
  async update(
    ctx: AccessContext, table: TableDef, id: string, version: number, input: Record<string, unknown>,
  ): Promise<RecordDto> {
    const decision = await this.decide(ctx, table, 'change');
    const view = await this.decide(ctx, table, 'view');
    const rid = recordId(id);
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > MAX_VERSION) {
      throw new AppError('invalid', 'Reload the record and try again');
    }
    const fields = this.visibleFields(table, decision);
    const checked = await this.checkedInput(ctx, table, decision, input, validateRecordInput(fields, input, 'update', decision.readOnlyFieldIds));

    const target = qualified(ctx.accountId, table.id);
    const p = new Params();
    const sets: string[] = [];
    const entries = Object.entries(checked.values);
    // A change of files alone is a change of the record: it bumps the version and meets the version check.
    const changes = entries.length > 0 || checked.files !== undefined;
    if (changes) {
      for (const [fieldId, value] of entries) sets.push(`${quoteIdent(columnName(fieldId))} = ${p.add(value)}`);
      sets.push('version = version + 1', 'updated_at = now()', `updated_by = ${p.add(ctx.userId)}`);
    }
    const where = [`r.id = ${p.add(rid)}::bigint`, `r.version = ${p.add(version)}::integer`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));

    const sql = changes
      ? `update ${target} as r set ${sets.join(', ')} where ${where.join(' and ')} returning r.id::text as id`
      : `select r.id::text as id from ${target} as r where ${where.join(' and ')}`;
    const files = Object.keys(checked.files ?? {});
    const watching = changes
      ? await this.watchFor(ctx, table, { id: rid, version, filter: decision.recordFilter, sent: new Set([...entries.map(([fieldId]) => fieldId), ...files]), files })
      : null;
    const written = await this.writeAndRead(ctx, table, view, async (c) => {
      const before = watching ? await watching.before(c) : null;
      // Not there at this version: the update would match nothing, and the answers below say why.
      if (before === undefined) return undefined;
      const row = (await c.query<Row>(sql, this.bound(p))).rows[0];
      if (row) {
        await this.saveFiles(c, ctx, table, rid, checked.files);
        await watching?.after(c, rid, before);
      }
      return row;
    }, watching?.reads);
    if (written) {
      watching?.committed();
      return written;
    }

    // No match: either the record is gone or outside the filter, or someone else got there first: a person, or an
    // automation (whose writes carry its own id as their writer).
    const q = new Params();
    const exists = [`id = ${q.add(rid)}::bigint`];
    if (decision.recordFilter) exists.push(q.fragment(decision.recordFilter));
    const found = await this.guarded(() => this.pool.query<{ by_automation: boolean }>(
      `select exists (select 1 from core.automations a where a.id = r.updated_by) as by_automation from ${target} r where ${exists.join(' and ')}`,
      this.bound(q)));
    const [row] = found.rows;
    if (row) throw new AppError('conflict', row.by_automation ? RECORD_CHANGED_BY_AUTOMATION : RECORD_CHANGED);
    throw notFound();
  }

  /** Whether the record is there and within `decision`'s record filter: what tells a write that matched nothing because the record changed from one that is not in reach. */
  private async inReach(ctx: AccessContext, table: TableDef, decision: Decision, rid: string): Promise<boolean> {
    const q = new Params();
    const exists = [`id = ${q.add(rid)}::bigint`];
    if (decision.recordFilter) exists.push(q.fragment(decision.recordFilter));
    const found = await this.guarded(() =>
      this.pool.query(`select 1 from ${qualified(ctx.accountId, table.id)} where ${exists.join(' and ')}`, this.bound(q)));
    return Boolean(found.rowCount);
  }

  /**
   * The one way a record is deleted, under `decision`'s record filter and, when `version` is given, only while the
   * record is at that version (judged by the deleting statement itself), in a transaction: the delete, the record's files
   * when the table has an attachment field, then the record given back to the account's count (`release`), last. A
   * delete refused because records link here rolls it all back and names the linking field. Any other database error is
   * answered as `storeError` says.
   */
  private async deleteRow(
    ctx: AccessContext, table: TableDef, decision: Decision, rid: string, version?: number,
  ): Promise<{ deleted: boolean } | { linkedField: string }> {
    const p = new Params();
    const where = [`id = ${p.add(rid)}::bigint`];
    if (version !== undefined) where.push(`version = ${p.add(version)}::integer`);
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const sql = `delete from ${qualified(ctx.accountId, table.id)} where ${where.join(' and ')}`;
    const files = table.fields.some((f) => f.type === 'attachment');
    try {
      const count = await withTransaction(this.pool, async (c) => {
        const n = (await c.query(sql, this.bound(p))).rowCount ?? 0;
        if (n && files) await deleteRecordFiles(c, ctx.accountId, table.id, rid);
        await release(c, ctx.accountId, n);
        return n;
      });
      return { deleted: count > 0 };
    } catch (err) {
      const fieldId = isForeignKeyViolation(err) ? fieldIdFromConstraint((err as { constraint?: unknown }).constraint) : null;
      if (fieldId !== null) return { linkedField: fieldId };
      throw storeError(err, this.log);
    }
  }

  /**
   * The watcher a write for an automation's run is made with. Such a write is made under that automation's own context
   * (`automationContext`) and no other, by a store that watches writes; anything else is a mistake of the caller.
   */
  private onceWatch(ctx: AccessContext, cause: WriteCause): WriteWatcher {
    if (!this.watch) throw new Error('A write for an automation was asked of a store that watches no writes');
    if (ctx.member !== undefined || ctx.userId !== cause.automationId) {
      throw new Error("A write for an automation was asked under a context that is not that automation's");
    }
    return this.watch;
  }

  /**
   * What a once-only write whose transaction failed answers. When another delivery of the same action committed first,
   * everything this delivery wrote was rolled back, and the answer is that delivery's record: whether this one then met
   * that delivery's note, or was refused for what it found once that delivery's write was made (a sum it brought near
   * what a number field holds). So the note is asked again on any refusal before it is answered. Any other error is
   * thrown as it is.
   */
  private async lostRace(watch: WriteWatcher, cause: WriteCause, err: unknown): Promise<OnceWrite> {
    if ((isUniqueViolation(err) && (err as { constraint?: unknown }).constraint === 'automation_effects_pkey') || err instanceof AppError) {
      const done = await this.guarded(() => watch.applied(cause));
      if (done) return { id: done.recordId, label: '', already: true };
    }
    throw err;
  }

  /**
   * `create`, made once for the action of `cause`: when an earlier delivery of it wrote a record, that record is answered
   * (`already`) and nothing is written. Otherwise the record is checked, written and read back as `create` does, its runs
   * are queued one deeper than `cause` (`watchFor`), and the transaction's last write notes that the action made it.
   */
  async createFor(ctx: AccessContext, table: TableDef, input: Record<string, unknown>, cause: WriteCause): Promise<OnceWrite> {
    const watch = this.onceWatch(ctx, cause);
    const done = await this.guarded(() => watch.applied(cause));
    if (done) return { id: done.recordId, label: '', already: true };
    try {
      const made = await this.createRecord(ctx, table, input, {}, cause);
      return { id: made.id, label: made.label, already: false };
    } catch (err) {
      return this.lostRace(watch, cause, err);
    }
  }

  /**
   * A change with no version asked of it: `set` gives fields values, checked as `update` checks them; `add` moves number
   * fields by an amount of decimal text (below zero to decrease), an empty field counting as 0. Made once for the action
   * of `cause`, queueing what it sets off one deeper than `cause`.
   *
   * Every message is told at once: those of `set`, and under each field of `add` one that is not a field of the table the
   * caller can see, not a number field, read-only, also in `set`, or whose amount is not a number a number field holds.
   * In the transaction the record's row is held first (`for no key update`, as `update` holds it, under the caller's
   * record filter) and read as it
   * is, with whether each sum would reach 10^15, which a number field cannot hold (`NUMBER_TOO_LARGE`, and nothing is
   * written); so the sum checked is the sum written, and two runs adding to one record add one after the other. A
   * change with nothing to make writes nothing and answers the record as it is.
   */
  async changeFor(
    ctx: AccessContext, table: TableDef, id: string, change: { set: Record<string, unknown>; add: Record<string, string> }, cause: WriteCause,
  ): Promise<OnceWrite> {
    const watch = this.onceWatch(ctx, cause);
    const done = await this.guarded(() => watch.applied(cause));
    if (done) return { id: done.recordId, label: '', already: true };
    const decision = await this.decide(ctx, table, 'change');
    const view = await this.decide(ctx, table, 'view');
    const rid = recordId(id);
    const fields = this.visibleFields(table, decision);
    // An amount is trimmed as a person's number is; what is not text is refused below as it is.
    const adds = Object.entries(change.add).map(([fieldId, amount]) => [fieldId, typeof amount === 'string' ? amount.trim() : amount] as const);
    const addProblems: Record<string, string> = {};
    for (const [fieldId, amount] of adds) {
      const field = fields.find((f) => f.id === fieldId);
      if (!field) addProblems[fieldId] = UNKNOWN_FIELD;
      else if (field.type !== 'number') addProblems[fieldId] = ENTER_NUMBER;
      else if (decision.readOnlyFieldIds.has(fieldId)) addProblems[fieldId] = READ_ONLY;
      else if (Object.hasOwn(change.set, fieldId) && change.set[fieldId] !== undefined) addProblems[fieldId] = AUTOMATION_MESSAGES.valueOnce;
      else if (typeof amount !== 'string' || !NUMBER_PATTERN.test(amount)) addProblems[fieldId] = ENTER_NUMBER;
    }
    const checked = await this.checkedInput(ctx, table, decision, change.set,
      validateRecordInput(fields, change.set, 'update', decision.readOnlyFieldIds), { problems: addProblems });

    const target = qualified(ctx.accountId, table.id);
    const entries = Object.entries(checked.values);
    const files = Object.keys(checked.files ?? {});
    const answer = (record: RecordDto | undefined): OnceWrite => {
      if (!record) throw notFound();
      return { id: record.id, label: record.label, already: false };
    };
    if (entries.length === 0 && checked.files === undefined && adds.length === 0) {
      const q = new Params();
      const where = [`r.id = ${q.add(rid)}::bigint`];
      if (decision.recordFilter) where.push(q.fragment(decision.recordFilter));
      return answer(await this.writeAndRead(ctx, table, view, async (c) =>
        (await c.query<Row>(`select r.id::text as id from ${target} as r where ${where.join(' and ')}`, this.bound(q))).rows[0]));
    }

    const h = new Params();
    const where = [`r.id = ${h.add(rid)}::bigint`];
    const snap = this.snapshot(ctx, table, files, h);
    const sums = adds.map(([fieldId, amount], i) =>
      `, (abs(coalesce(r.${quoteIdent(columnName(fieldId))}, 0) + ${h.add(amount)}::numeric) >= ${TOO_LARGE_AT}) as _o${i}`);
    if (decision.recordFilter) where.push(h.fragment(decision.recordFilter));
    const holdSql = `select ${snap}::text as snap${sums.join('')} from ${target} as r where ${where.join(' and ')} for no key update`;
    const holdValues = this.bound(h);

    const p = new Params();
    const sets = entries.map(([fieldId, value]) => `${quoteIdent(columnName(fieldId))} = ${p.add(value)}`);
    for (const [fieldId, amount] of adds) {
      const column = quoteIdent(columnName(fieldId));
      sets.push(`${column} = coalesce(r.${column}, 0) + ${p.add(amount)}::numeric`);
    }
    sets.push('version = version + 1', 'updated_at = now()', `updated_by = ${p.add(ctx.userId)}`);
    const sql = `update ${target} as r set ${sets.join(', ')} where r.id = ${p.add(rid)}::bigint returning r.id::text as id`;
    const sent = new Set([...entries.map(([fieldId]) => fieldId), ...files, ...adds.map(([fieldId]) => fieldId)]);
    const watching = await this.watchFor(ctx, table, { id: rid, version: null, filter: decision.recordFilter, sent, files }, cause);
    try {
      const written = answer(await this.writeAndRead(ctx, table, view, async (c) => {
        const held = (await c.query<Row>(holdSql, holdValues)).rows[0];
        if (!held) return undefined;
        const past = adds.filter((_, i) => held[`_o${i}`] === true);
        if (past.length > 0) throw new AppError('invalid', 'Some fields need attention', Object.fromEntries(past.map(([fieldId]) => [fieldId, NUMBER_TOO_LARGE])));
        const before = watching ? await watching.before(c, held.snap as string) : null;
        const row = (await c.query<Row>(sql, this.bound(p))).rows[0];
        await this.saveFiles(c, ctx, table, rid, checked.files);
        await watching?.after(c, rid, before ?? null);
        await watch.noteEffect(c, cause, { tableId: table.id, recordId: rid });
        return row;
      }, watching?.reads));
      watching?.committed();
      return written;
    } catch (err) {
      return this.lostRace(watch, cause, err);
    }
  }

  async delete(ctx: AccessContext, table: TableDef, id: string): Promise<void> {
    const decision = await this.decide(ctx, table, 'delete');
    const rid = recordId(id);
    const done = await this.deleteRow(ctx, table, decision, rid);
    if ('linkedField' in done) throw await this.linkedFrom(ctx, done.linkedField, rid);
    if (!done.deleted) throw notFound();
  }

  /**
   * Whether every one of `ids` (sorted record ids) is a record the caller's `view` decision and record filter let them see:
   * one that is not, or that names nothing, makes the request `not_found`, whichever it is, so what exists is not told.
   */
  async requireInSight(ctx: AccessContext, table: TableDef, ids: readonly string[]): Promise<void> {
    const view = await this.decide(ctx, table, 'view');
    const p = new Params();
    const where = [`r.id = any(${p.add(ids)}::bigint[])`];
    if (view.recordFilter) where.push(p.fragment(view.recordFilter));
    const { rows } = await this.guarded(() => this.pool.query<{ n: string }>(
      `select count(*)::text as n from ${qualified(ctx.accountId, table.id)} as r where ${where.join(' and ')}`, this.bound(p)));
    if (Number(rows[0]!.n) !== ids.length) throw notFound();
  }

  /**
   * Deletes the records with these ids (1 to `BULK_LIMIT`, each once) in one transaction, under the same `delete` decision,
   * record filter, files rule and count as deleting one record; all of them or none. An id that names no record, or one
   * the caller may not see, is `not_found` before anything is touched. The records are locked in id order. When other
   * records link to some of them, nothing is deleted and the answer says how many of the ticked ones are in the way, and
   * who links to them as the caller may see.
   */
  async deleteMany(ctx: AccessContext, table: TableDef, raw: unknown): Promise<{ deleted: number }> {
    const decision = await this.decide(ctx, table, 'delete');
    const ids = bulkIds(raw);
    await this.requireInSight(ctx, table, ids);
    const target = qualified(ctx.accountId, table.id);
    const files = table.fields.some((f) => f.type === 'attachment');
    try {
      const deleted = await withTransaction(this.pool, async (c) => {
        const h = new Params();
        const held = [`r.id = any(${h.add(ids)}::bigint[])`];
        if (decision.recordFilter) held.push(h.fragment(decision.recordFilter));
        const locked = await c.query(`select r.id from ${target} as r where ${held.join(' and ')} order by r.id for update`, this.bound(h));
        if (locked.rowCount !== ids.length) throw notFound();
        const n = (await c.query(`delete from ${target} where id = any($1::bigint[])`, [ids])).rowCount ?? 0;
        if (files) for (const id of ids) await deleteRecordFiles(c, ctx.accountId, table.id, id);
        await release(c, ctx.accountId, n);
        return n;
      });
      return { deleted };
    } catch (err) {
      const fieldId = isForeignKeyViolation(err) ? fieldIdFromConstraint((err as { constraint?: unknown }).constraint) : null;
      if (fieldId !== null) throw await this.linkedFromMany(ctx, fieldId, ids);
      throw storeError(err, this.log);
    }
  }

  /** `linkedFrom` for many records: how many of `ids` are in the way, and who links to them as the caller may see. */
  private async linkedFromMany(ctx: AccessContext, fieldId: string, ids: readonly string[]): Promise<AppError> {
    return this.guarded(() => withTransaction(this.pool, async (c) => {
      const child = (await c.query<{ id: string; name: string }>(
        `select id, name from core.tables
         where id = (select table_id from core.fields where id = $1 and type = 'link') and app_id = $2 for key share`,
        [fieldId, ctx.appId],
      )).rows[0];
      if (!child) return appChanging();
      const link = await c.query('select 1 from core.fields where id = $1 and table_id = $2 for key share', [fieldId, child.id]);
      if (!link.rowCount) return appChanging();
      const view = await this.authorize(ctx, 'view', child.id);
      const sees = view.allowed && !view.hiddenFieldIds.has(fieldId);
      const p = new Params();
      const column = quoteIdent(columnName(fieldId));
      const linking = `${column} = any(${p.add(ids)}::bigint[])`;
      const seenSql = !sees ? '0' : view.recordFilter ? `count(*) filter (where ${p.fragment(view.recordFilter)})` : 'count(*)';
      const { rows } = await c.query<{ n: string; blocked: string; seen: string }>(
        `select count(*)::text as n, count(distinct ${column})::text as blocked, (${seenSql})::text as seen
         from ${qualified(ctx.accountId, child.id)} where ${linking}`,
        this.bound(p),
      );
      const n = Number(rows[0]!.n);
      if (n === 0) return appChanging();
      const seen = Number(rows[0]!.seen);
      return new AppError('conflict', linkedFromManyText(Number(rows[0]!.blocked), seen, seen > 0 ? child.name : null, n - seen));
    }));
  }

  /**
   * Gives one field the same value on the records with these ids (1 to `BULK_LIMIT`, each once), in one transaction: all
   * of them or none. The field, the value and the rights are judged exactly as editing one record judges them
   * (`validateRecordInput`, `checkedInput`, the `change` decision's read-only and hidden fields and record filter), plus
   * what one record never has to say: a calculated field or files is refused. A value one record cannot take stops all,
   * naming that record (the first, in id order) and why. An id that names no record, or one the caller may not see, is
   * `not_found` before anything is written. The records are locked in id order, and each record's automations are
   * judged as a change of it alone would judge them: the `before` of every record is taken, then one statement writes
   * the field and every record's version, and each record's runs are queued in the transaction (`watchFor`).
   * The records are read back under the caller's own `view` decision; one the change would take out of their sight stops all.
   */
  async changeMany(ctx: AccessContext, table: TableDef, rawIds: unknown, fieldId: unknown, value: unknown): Promise<{ changed: number }> {
    const decision = await this.decide(ctx, table, 'change');
    const view = await this.decide(ctx, table, 'view');
    const ids = bulkIds(rawIds);
    if (typeof fieldId !== 'string') throw new AppError('invalid', BULK_MESSAGES.noField);
    if (value === undefined) throw new AppError('invalid', BULK_MESSAGES.noValue);
    const fields = this.visibleFields(table, decision);
    const field = fields.find((f) => f.id === fieldId);
    // What no record could take: said under the field without naming a record.
    const refuse = (message: string): AppError => new AppError('invalid', message, { [fieldId]: message });
    if (!field) throw refuse(UNKNOWN_FIELD);
    if (field.type === 'attachment') throw refuse(BULK_MESSAGES.files);
    if (!changesInBulk(field)) throw refuse(field.type === 'autonumber' ? READ_ONLY : 'This field is calculated');
    if (decision.readOnlyFieldIds.has(fieldId)) throw refuse(READ_ONLY);

    // Every record must be one the caller sees; their names are what a refusal names.
    const seen = await this.getMany(ctx, table, ids, { files: false });
    if (seen.length !== ids.length) throw notFound();
    const labelOf = (id: string): string => seen.find((r) => r.id === id)?.label || `Record ${id}`;
    const input = { [fieldId]: value };
    let checked: Extract<Validated, { ok: true }>;
    try {
      checked = await this.checkedInput(ctx, table, decision, input, validateRecordInput(fields, input, 'update', decision.readOnlyFieldIds));
    } catch (err) {
      const why = err instanceof AppError ? err.fields?.[fieldId] : undefined;
      if (why !== undefined) throw new AppError('invalid', stoppedAt(labelOf(ids[0]!), why), { [fieldId]: why });
      throw err;
    }

    const target = qualified(ctx.accountId, table.id);
    const entries = Object.entries(checked.values);
    const watching = await this.watchFor(ctx, table, { id: ids[0]!, version: null, filter: decision.recordFilter, sent: new Set([fieldId]), files: [] });
    try {
      await withTransaction(this.pool, async (c) => {
        // Every record's row is held, in id order, as it is before anything is written.
        const h = new Params();
        const held = [`r.id = any(${h.add(ids)}::bigint[])`];
        if (decision.recordFilter) held.push(h.fragment(decision.recordFilter));
        const rows = (await c.query<{ id: string; snap: string }>(
          `select r.id::text as id, ${watching ? 'to_jsonb(r)::text' : "''"} as snap from ${target} as r where ${held.join(' and ')} order by r.id for no key update`,
          this.bound(h))).rows;
        if (rows.length !== ids.length) throw notFound();
        const before = new Map<string, Before>();
        if (watching) {
          for (const row of rows) {
            const found = await watching.before(c, row.snap, row.id);
            if (found) before.set(row.id, found);
          }
        }
        const p = new Params();
        const sets = entries.map(([id, v]) => `${quoteIdent(columnName(id))} = ${p.add(v)}`);
        sets.push('version = version + 1', 'updated_at = now()', `updated_by = ${p.add(ctx.userId)}`);
        const written = await c.query(
          `update ${target} as r set ${sets.join(', ')} where r.id = any(${p.add(ids)}::bigint[]) returning r.id::text as id`, this.bound(p));
        if (written.rowCount !== ids.length) throw notFound();
        if (watching) for (const id of ids) await watching.after(c, id, before.get(id) ?? null);
        // Read back as the caller sees: a change that takes a record out of their sight stops all of them.
        const r = new Params();
        const back = [`r.id = any(${r.add(ids)}::bigint[])`];
        if (view.recordFilter) back.push(r.fragment(view.recordFilter));
        const still = new Set((await c.query<{ id: string }>(
          `select r.id::text as id from ${target} as r where ${back.join(' and ')}`, this.bound(r))).rows.map((row) => row.id));
        const out = ids.find((id) => !still.has(id));
        if (out !== undefined) throw new AppError('invalid', stoppedAt(labelOf(out), ROLE_MESSAGES.outOfSight), { [fieldId]: ROLE_MESSAGES.outOfSight });
      });
    } catch (err) {
      const linkField = isForeignKeyViolation(err) ? fieldIdFromConstraint((err as { constraint?: unknown }).constraint) : null;
      if (linkField !== null && field.type === 'link' && linkField === fieldId) {
        throw new AppError('invalid', 'Some fields need attention', { [fieldId]: LINK_GONE });
      }
      throw storeError(err, this.log);
    }
    watching?.committed();
    return { changed: ids.length };
  }

  /**
   * The file, when this person may read it: the `view` decision for the table; the file must be one of this account's
   * table, in a field the decision does not hide, and either pending and uploaded by this person, or attached to a
   * record that exists and passes the decision's record filter. Anything else is `not_found`, alike whatever the reason.
   * While a designer sees the app as a role, every pending file is `not_found`: their own uploads are not the role's,
   * and the person they see as cannot be them.
   */
  async readableFile(ctx: AccessContext, table: TableDef, fileId: string): Promise<FileRow> {
    const decision = await this.decide(ctx, table, 'view');
    if (!isUuid(fileId)) throw notFound();
    return this.reading(ctx, async () => {
      const file = await this.guarded(() => findFile(this.pool, ctx.accountId, table.id, fileId));
      const field = file ? table.fields.find((f) => f.id === file.fieldId && f.type === 'attachment') : undefined;
      if (!file || !field || decision.hiddenFieldIds.has(field.id)) throw notFound();
      if (file.recordId === null) {
        if (!isSeeingAs(ctx) && file.uploadedBy !== null && file.uploadedBy === ctx.userId) return file;
        throw notFound();
      }
      const p = new Params();
      const where = [`id = ${p.add(file.recordId)}::bigint`];
      if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
      const found = await this.guarded(() =>
        this.pool.query(`select 1 from ${qualified(ctx.accountId, table.id)} where ${where.join(' and ')}`, this.bound(p)));
      if (!found.rowCount) throw notFound();
      return file;
    });
  }

  /** Runs a report read, answering its error as `storeError` says, with the report's own words for a cut-off statement. */
  private async reportGuarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      throw storeError(err, this.log, 'reports', reportTooSlow);
    }
  }

  /**
   * Everything a report read starts from (`ReportStart`). A report that does not fit its table as it is now, or that
   * needs a field this reader's plan cannot read (hidden from them, or a formula past the budget or damaged), answers
   * `invalid` with each problem under its place; it never runs as something else.
   */
  private async reportStart(ctx: AccessContext, table: TableDef, body: unknown, extra: Filter = NO_EXTRA, wide = false): Promise<ReportStart> {
    const decision = await this.decide(ctx, table, 'view');
    const related = await this.related(ctx, table);
    const tables = tablesOf(related);
    const checked = checkReport(body, table, tables, 'run', wide ? table.fields.length : undefined);
    if (!checked.ok) throw new AppError('invalid', REPORT_MESSAGES.needsFixing, checked.problems);
    const report = checked.report;
    const timeZone = await accountTimeZone(this.pool, ctx.accountId);
    const today = todayIn(timeZone, this.now());
    const fullParams = new Params();
    const full = await this.plan(ctx, table, decision, fullParams, { related, timeZone });
    const chooseParams = new Params();
    // A link is sorted and grouped by its linked record's name, and a person field by the person's, so only those read it.
    const labels = new Set(report.kind === 'list'
      ? [...report.sort.map((s) => s.fieldId), ...(report.groupBy ? [report.groupBy.fieldId] : [])]
      : report.groups.map((g) => g.fieldId));
    const uses = new Set(reportFieldUses(report).uses);
    for (const c of extra.conditions) uses.add(c.fieldId);
    const choose = await this.plan(ctx, table, decision, chooseParams, { related, timeZone, only: uses, labels });

    // A field is read for a report when the full plan reads it and the choosing plan has its value (files have none).
    const reads = new Set(full.fields.filter((f) => full.readAs.get(f.id) === 'files' || choose.value(f.id) !== null).map((f) => f.id));
    const problems: Record<string, string> = {};
    const need = (fieldId: string, place: string, message: string): void => {
      if (!reads.has(fieldId)) problems[place] = message;
    };
    report.filter.conditions.forEach((c, n) => need(c.fieldId, `filter.${n}`, FILTER_MESSAGES.cantFilter));
    if (report.kind === 'list') {
      report.sort.forEach((s, n) => need(s.fieldId, `sort.${n}`, REPORT_MESSAGES.sortField));
      if (report.groupBy) need(report.groupBy.fieldId, 'groupBy', REPORT_MESSAGES.groupField);
      report.totals.forEach((t, n) => need(t.fieldId, `totals.${n}`, REPORT_MESSAGES.totalField));
    } else {
      report.groups.forEach((g, n) => need(g.fieldId, `groups.${n}`, REPORT_MESSAGES.groupField));
      report.values.forEach((v, n) => need(v.fieldId, `values.${n}`, REPORT_MESSAGES.totalField));
    }
    if (Object.keys(problems).length > 0) throw new AppError('invalid', REPORT_MESSAGES.needsFixing, problems);
    // What a page's filters name is judged by the same reading, in the filter bar's words, which say nothing of the field.
    const unread: Record<string, string> = {};
    extra.conditions.forEach((c, n) => {
      if (!reads.has(c.fieldId)) unread[`filters.${n}`] = REPORT_FILTER_MESSAGES.field;
    });
    if (Object.keys(unread).length > 0) throw new AppError('invalid', REPORT_FILTER_MESSAGES.title, unread);
    return { decision, related, tables, report, timeZone, today, full, fullParams, choose, chooseParams, extra };
  }

  /**
   * The records with these ids, read with the full plan under the record filter, in the order of `ids`, with their
   * files. A record deleted since its id was chosen is left out.
   */
  private readInOrder(ctx: AccessContext, table: TableDef, start: ReportStart, ids: readonly string[]): Promise<RecordDto[]> {
    return this.readIdsOn(this.pool, ctx, table, start, ids, rowToDto);
  }

  /**
   * As `readInOrder`, read on `q`, each record made by `make` from its row. `between` is called after the records are
   * read and before their files are: it throws to send nothing more.
   */
  private async readIdsOn<R extends { id: string; values: Record<string, unknown> }>(
    q: Queryable, ctx: AccessContext, table: TableDef, start: ReportStart, ids: readonly string[],
    make: (plan: ReadPlan, row: Row) => R, between: () => void = () => undefined,
  ): Promise<R[]> {
    if (ids.length === 0) return [];
    const { full, decision } = start;
    // A statement of its own each call: the full plan's values, then this read's.
    const p = new Params();
    p.values.push(...start.fullParams.values);
    const where = [`r.id = any(${p.add(ids)}::bigint[])`];
    if (decision.recordFilter) where.push(p.fragment(decision.recordFilter));
    const { rows } = await q.query<Row>(
      `select ${full.select} from ${qualified(ctx.accountId, table.id)} as r${full.from} where ${where.join(' and ')}`, this.bound(p));
    const byId = new Map(rows.map((row) => [String(row.id), make(full, row)]));
    const records = ids.map((id) => byId.get(id)).filter((r): r is R => r !== undefined);
    between();
    return this.fillFiles(q, ctx, table, full, records);
  }

  /**
   * What a list report's choosing statement is built from, for a page and for a file alike (`ListChoice`): a level that
   * works out each value the filter, grouping, sorts and totals need once per record behind an `offset 0` fence
   * (`ValueLevel`); above it, for a grouped report, a level that names the grouping's key `_g`, its order `_go`, a link's
   * name `_gl` and a text's spelling `_gs` (`groupSql`); and the report's filter over those aliases. For text, the
   * spelling is named once, behind a fence of its own, and folded by its alias into the key, so records of one group
   * written in several spellings are one group, in the order of the sorts and then record id whatever their spelling.
   */
  private listChoice(ctx: AccessContext, table: TableDef, start: ReportStart, report: { filter: Filter } & ListParts, chosen?: ChosenRecords): ListChoice {
    const { choose, chooseParams: p, decision } = start;
    const level = new ValueLevel('q');
    const refs = new Map<string, string>();
    for (const c of [...report.filter.conditions, ...start.extra.conditions]) {
      const value = choose.value(c.fieldId);
      if (value && !refs.has(c.fieldId)) refs.set(c.fieldId, level.add(value.sql));
    }
    // `checkReport` keeps a grouping only by a field of this table whose value has a kind.
    const g = report.groupBy;
    const gField = g ? table.fields.find((f) => f.id === g.fieldId)! : null;
    const kind = gField ? fieldValueKind(gField, { fields: table.fields, tables: start.tables })! : null;
    const grouping = g && gField && kind ? groupSql(g, gField, kind, choose, level, p) : null;
    const order = report.sort.map((s) => `${level.add(choose.sort(s.fieldId)!.sql)} ${s.dir} nulls last`);
    const only = chosen ? p.add(chosen.ids) : null;
    if (chosen?.inOrder) order.unshift(`array_position(${only}::bigint[], ${level.recordId})`);
    if (g && grouping) order.unshift(`q._go ${g.dir} nulls last`, `q._g ${g.dir} nulls last`);
    order.push('q._rid asc');
    const totalRefs = report.totals.map((t) => level.add(choose.value(t.fieldId)!.sql));

    let from = `select ${level.select} from ${qualified(ctx.accountId, table.id)} as r${choose.from}`
      + `${decision.recordFilter ? ` where ${p.fragment(decision.recordFilter)}` : ''} offset 0`;
    if (grouping) {
      let { key, order: groupOrder } = grouping;
      if (grouping.spelling) {
        // A text's spelling is worked out once, behind a fence of its own, and its key and order fold it by alias.
        from = `select q.*, ${grouping.spelling} as _gs from (${from}) as q offset 0`;
        key = groupOrder = foldText('q._gs');
      }
      const named = [`${key} as _g`, `${groupOrder} as _go`];
      if (grouping.label) named.push(`${grouping.label} as _gl`);
      from = `select q.*, ${named.join(', ')} from (${from}) as q`;
    }
    const cond = reportCondition(start, report.filter, refs, p, {
      accountId: ctx.accountId, table, tables: start.tables, today: start.today, recordId: level.recordId, me: meOf(ctx),
    });
    // Chosen records: only these of the records the report keeps.
    const keeping = [cond, only ? `${level.recordId} = any(${only}::bigint[])` : null].filter((c): c is string => c !== null);
    return { g, kind, grouping, order, totalRefs, kept: `from (${from}) as q${keeping.length > 0 ? ` where ${keeping.join(' and ')}` : ''}` };
  }

  /**
   * One page of a list report: the records that pass the record filter of the caller's `view` decision and the report's
   * filter, in the report's order (its grouping first, in its own direction with (empty) last, then each sort level
   * with blanks last, then record id), `size` to a page (`REPORT_LIMITS.pageSize` when not given); with how many match
   * and the report's totals over all of them. A grouped page has the groups its records are in, each with the count and
   * totals of the whole group, wherever its records fall, and whether it began on an earlier page. A page past the last
   * answers the last.
   *
   * Two statements. The first chooses the page's record ids, counts and totals over the choosing plan: the records
   * `listChoice` keeps, the same a file is made from, in its order, with the totals and each group's count and totals
   * (windows partitioned by `_g`) over its aliases. For text, the kept records are wrapped once more to count each
   * spelling in its group (`_gn`), and a group is named by its most used spelling. The second reads the chosen records
   * with the full plan. When the page asked for is past the last, a count over the same records finds the last page,
   * which is then chosen.
   */
  async reportPage(
    ctx: AccessContext, table: TableDef, body: { filter: Filter } & ListParts, page: number, size: number = REPORT_LIMITS.pageSize,
    extra?: Filter, only?: ChosenRecords,
  ): Promise<ListResult> {
    if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw new AppError('invalid', REPORT_MESSAGES.page);
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > REPORT_LIMITS.pageSize) {
      throw new AppError('invalid', REPORT_MESSAGES.size);
    }
    return this.reading(ctx, () => this.reportGuarded(async () => {
      const start = await this.reportStart(ctx, table, body, extra, only?.wide);
      const { report, chooseParams: p } = start;
      if (report.kind !== 'list') throw new AppError('invalid', REPORT_MESSAGES.needsFixing, { kind: REPORT_MESSAGES.kind });

      const { g, kind, grouping, order, totalRefs, kept } = this.listChoice(ctx, table, start, report, only);
      const items = [
        'q._rid::text as _rid', 'count(*) over ()::text as _count',
        ...report.totals.map((t, n) => `${totalSql(t, totalRefs[n]!, 'over ()')} as _t${n}`),
      ];
      if (grouping) {
        const whole = 'over (partition by q._g)';
        items.push(
          `${grouping.text('q._g')} as _gv`, `count(*) ${whole}::text as _gcount`,
          `(row_number() over (partition by q._g order by ${order.join(', ')}) > 1) as _gcont`,
          ...report.totals.map((t, n) => `${totalSql(t, totalRefs[n]!, whole)} as _gt${n}`),
        );
        // A text group is named by the spelling most of its kept records use, among equally common ones the first.
        if (grouping.spelling) items.push('first_value(q._gs) over (partition by q._g order by q._gn desc, q._gs) as _gl');
        else if (grouping.label) items.push('q._gl as _gl');
      }
      // How many of the kept records of each group share each spelling, so the page can name the group.
      const chosen = grouping?.spelling ? `from (select q.*, count(*) over (partition by q._g, q._gs) as _gn ${kept}) as q` : kept;
      // The count of the same records binds exactly what `kept` and `chosen` do; the page binds its size and offset as well.
      const counting = [...p.values];
      const limit = p.add(size);
      const offsetAt = p.values.length;
      const offset = p.add(0);
      const sql = `select ${items.join(', ')} ${chosen}
         order by ${order.join(', ')} limit ${limit} offset ${offset}`;
      const values = this.bound(p);
      const choosePage = async (n: number) => {
        const bound = [...values];
        bound[offsetAt] = (n - 1) * size;
        return (await this.pool.query<Row>(sql, bound)).rows;
      };

      let at = page;
      let rows = await choosePage(at);
      if (rows.length === 0 && at > 1) {
        const { rows: counted } = await this.pool.query<{ n: string }>(`select count(*)::text as n ${kept}`, counting);
        const last = Math.max(1, Math.ceil(Number(counted[0]!.n) / size));
        at = last;
        if (counted[0]!.n !== '0') rows = await choosePage(at);
      }
      const first = rows[0];
      const total = first ? Number(first._count) : 0;
      const records = await this.readInOrder(ctx, table, start, rows.map((r) => String(r._rid)));
      const reads = new Set(start.full.fields.map((f) => f.id));
      let groups: ListGroupHead[] | null = null;
      if (g && kind && grouping) {
        // The groups of the records the page shows: one deleted since it was chosen is in none of them.
        const shown = new Set(records.map((r) => r.id));
        const kept = rows.filter((row) => shown.has(String(row._rid)));
        const heads: ListGroupHead[] = [];
        kept.forEach((row, i) => {
          const value = row._gv as GroupValue;
          const head = heads[heads.length - 1];
          if (head && sameGroup(kept[i - 1]!._gv as GroupValue, value)) {
            head.size += 1;
            return;
          }
          heads.push({
            value,
            label: value === null ? EMPTY_GROUP : grouping.label || grouping.spelling ? String(row._gl) : groupLabel(value, kind, g.bucket),
            count: Number(row._gcount),
            totals: report.totals.map((t, n): TotalValue => ({ fieldId: t.fieldId, fn: t.fn, value: row[`_gt${n}`] as string | null })),
            start: i,
            size: 1,
            continued: row._gcont === true,
          });
        });
        groups = heads;
      }
      return {
        kind: 'list',
        columns: report.columns.filter((id) => reads.has(id)),
        records,
        total,
        page: at,
        pages: Math.max(1, Math.ceil(total / size)),
        pageSize: size,
        groups,
        totals: report.totals.map((t, n): TotalValue => ({
          fieldId: t.fieldId, fn: t.fn, value: first ? (first[`_t${n}`] as string | null) : t.fn === 'sum' ? '0' : null,
        })),
      };
    }));
  }

  /**
   * Every record of a list report, for a file, given to `use` as `ReportRecords`; what `use` gives back is the answer.
   * It starts as a page does (`reportStart`), so a report that no longer fits its table, a hidden field and the record
   * filter are judged and applied exactly as for a run, and chooses the records with the statement a page's are chosen
   * by (`listChoice`), in the same order, selecting only their ids.
   *
   * Everything is read on one connection, in one read-only transaction at `repeatable read`: the ids once, then the
   * records `REPORT_LIMITS.exportBatch` at a time as `use` asks for them (`batches`), each batch with the full plan, in
   * the ids' order, with their files. So the file is the report at one instant however long it takes to write, and what
   * is held at once is the ids and one batch. A report of more than `REPORT_LIMITS.maxExportRecords` records is refused
   * before `use` is called. The transaction is committed once `use` returns and rolled back when anything throws; the
   * connection is given back either way (with the rollback's error when that failed, so the pool drops it). The records
   * are `use`'s to read before it settles: `batches()`, or a batch of it, asked for after that throws a plain `Error`,
   * a mistake in the caller, and sends nothing on the connection it no longer holds; a batch whose records were being
   * read when `use` settled sends nothing after them. Once `signal` is aborted (the file's request was abandoned) a batch
   * asked for throws the signal's reason, before each of its statements, and the read ends as any failure does. Each
   * statement runs under the pool's time limit, and errors are answered as a run's are (`reportGuarded`).
   */
  async reportRecords<T>(
    ctx: AccessContext, table: TableDef, body: { filter: Filter } & ListParts, use: (records: ReportRecords) => Promise<T>,
    opts: { signal?: AbortSignal; extra?: Filter; chosen?: ChosenRecords } = {},
  ): Promise<T> {
    const { signal } = opts;
    return this.reading(ctx, () => this.reportGuarded(async () => {
      const start = await this.reportStart(ctx, table, body, opts.extra, opts.chosen?.wide);
      const { report, chooseParams: p } = start;
      if (report.kind !== 'list') throw new AppError('invalid', REPORT_MESSAGES.needsFixing, { kind: REPORT_MESSAGES.kind });

      const { order, kept } = this.listChoice(ctx, table, start, report, opts.chosen);
      const most = REPORT_LIMITS.maxExportRecords;
      // One more than a file holds, to tell whether there are more.
      const limit = p.add(most + 1);
      const sql = `select q._rid::text as _rid ${kept} order by ${order.join(', ')} limit ${limit}`;
      const values = this.bound(p);

      const reads = new Set(start.full.fields.map((f) => f.id));
      const shown = report.columns.filter((id) => reads.has(id));
      const grouped = report.groupBy?.fieldId;
      const ids = grouped !== undefined && !shown.includes(grouped) ? [grouped, ...shown] : shown;
      const fields = ids.map((id) => table.fields.find((f) => f.id === id)!);
      const scope = { fields: table.fields, tables: start.tables };
      const kinds = fields.map((f) => fieldValueKind(f, scope) ?? 'text');

      const client = await this.pool.connect();
      // Set once the transaction is ending: from then on the connection is not this read's, so nothing more is read on it.
      let ended = false;
      const over = (): Error => new Error('The records of a report were asked for after its read had ended');
      // A rollback that fails leaves a connection that may be dead: it is given back with that error, so the pool drops it.
      let broken: Error | undefined;
      try {
        await client.query('begin transaction isolation level repeatable read read only');
        const chosen = (await client.query<{ _rid: string }>(sql, values)).rows.map((r) => r._rid);
        if (chosen.length > most) throw new AppError('invalid', REPORT_MESSAGES.exportTooMany);
        const size = REPORT_LIMITS.exportBatch;
        // Before each statement of a batch: nothing is sent once the read has ended or its request was abandoned.
        const goOn = () => {
          if (ended) throw over();
          signal?.throwIfAborted();
        };
        const read = (batch: readonly string[]) => this.readIdsOn(client, ctx, table, start, batch, rowToExport, goOn);
        async function* batches(): AsyncGenerator<ExportRecord[]> {
          for (let at = 0; at < chosen.length; at += size) {
            goOn();
            yield await read(chosen.slice(at, at + size));
          }
        }
        const result = await use({
          fields, kinds, total: chosen.length,
          batches() {
            if (ended) throw over();
            return batches();
          },
        });
        ended = true;
        await client.query('commit');
        return result;
      } catch (err) {
        ended = true;
        await client.query('rollback').catch((failed: unknown) => {
          broken = failed instanceof Error ? failed : new Error(String(failed));
        });
        throw err;
      } finally {
        client.release(broken);
      }
    }));
  }

  /**
   * A summary report: the records that pass the record filter of the caller's `view` decision and the report's filter,
   * grouped by one or two fields, each group with its count and values, and a grand total of every record. First-level
   * groups come in their own direction with (empty) last, each followed by its own second-level groups in theirs. At
   * most `REPORT_LIMITS.maxGroups` group rows of both levels together come back, in that order, and `truncated` says
   * when there were more; the grand total, and each first-level group's count and values, are always the whole of what
   * they total, worked out by the database, even when not all of a group's second-level groups came back.
   *
   * One statement over the choosing plan. A fenced level (`ValueLevel`) works out each value the filter, the groupings
   * and the values need once per record; the level above it keeps the records that pass the filter and names each
   * grouping's key `_g<i>`, order `_go<i>`, a link's name `_gl<i>` and a text's spelling `_gs<i>`, by position, behind
   * a fence of its own so two groupings with the same key stay two columns; above that, `group by rollup` gives each group, each first-level
   * group's subtotal and the grand total, told apart from an (empty) group by `grouping()`; a text's spelling is named
   * once, behind a fence of its own below the keeping level, and a text group is named by `mode()` of its spellings.
   * A first-level text group is named by its own records' spellings; a second-level one is named once for the whole
   * report, by the spellings of every record the report keeps with its key, so it has one name under every first-level
   * group: the statement then also groups by the second key alone (`grouping sets`), and each second-level group takes
   * the name of its key's line, a line that is not itself returned. The grand total comes first.
   */
  async summarise(ctx: AccessContext, table: TableDef, body: { filter: Filter } & SummaryParts, extra?: Filter): Promise<SummaryResult> {
    return this.reading(ctx, () => this.reportGuarded(async () => {
      const start = await this.reportStart(ctx, table, body, extra);
      const { report, choose, chooseParams: p, decision } = start;
      if (report.kind !== 'summary') throw new AppError('invalid', REPORT_MESSAGES.needsFixing, { kind: REPORT_MESSAGES.kind });

      const level = new ValueLevel('q');
      const refs = new Map<string, string>();
      for (const c of [...report.filter.conditions, ...start.extra.conditions]) {
        const value = choose.value(c.fieldId);
        if (value && !refs.has(c.fieldId)) refs.set(c.fieldId, level.add(value.sql));
      }
      // `checkReport` keeps a grouping only by a field of this table whose value has a kind.
      const levels = report.groups.map((g) => {
        const field = table.fields.find((f) => f.id === g.fieldId)!;
        const kind = fieldValueKind(field, { fields: table.fields, tables: start.tables })!;
        return { g, kind, sql: groupSql(g, field, kind, choose, level, p) };
      });
      const valueRefs = report.values.map((v) => level.add(choose.value(v.fieldId)!.sql));

      const cond = reportCondition(start, report.filter, refs, p, {
        accountId: ctx.accountId, table, tables: start.tables, today: start.today, recordId: level.recordId, me: meOf(ctx),
      });
      const fenced = `select ${level.select} from ${qualified(ctx.accountId, table.id)} as r${choose.from}`
        + `${decision.recordFilter ? ` where ${p.fragment(decision.recordFilter)}` : ''} offset 0`;
      // A text's spelling is worked out once, behind a fence of its own, and its key and order fold it by alias.
      const spelled = levels.flatMap(({ sql }, i) => (sql.spelling ? [`${sql.spelling} as _gs${i}`] : []));
      const below = spelled.length > 0 ? `select q.*, ${spelled.join(', ')} from (${fenced}) as q offset 0` : fenced;
      const named = levels.flatMap(({ sql }, i) => {
        const [key, order] = sql.spelling ? [foldText(`q._gs${i}`), foldText(`q._gs${i}`)] : [sql.key, sql.order];
        return [`${key} as _g${i}`, `${order} as _go${i}`, ...(sql.label ? [`${sql.label} as _gl${i}`] : [])];
      });
      // Fenced so the same field grouped at both levels keeps two keys: flattened, the planner merges the two identical
      // keys and second-level groups come back under the wrong parent.
      const kept = `select q.*, ${named.join(', ')} from (${below}) as q${cond ? ` where ${cond}` : ''} offset 0`;

      const items = [
        ...levels.map((_, i) => `grouping(q._g${i}) as _r${i}`),
        'count(*)::text as _count',
        ...report.values.map((v, n) => `${totalSql(v, valueRefs[n]!)} as _t${n}`),
        // A text group is named by the spelling most of its records use, among equally common ones the first.
        ...levels.flatMap(({ sql }, i) => [
          `${sql.text(`q._g${i}`)} as _gv${i}`,
          ...(sql.label ? [`min(q._gl${i}) as _gl${i}`] : sql.spelling ? [`mode() within group (order by q._gs${i}) as _gl${i}`] : []),
        ]),
      ];
      // The grand total first; then each level's groups in its direction, (empty) last, a group's own row before those
      // of its second-level groups.
      const order = ['grouping(q._g0) desc'];
      levels.forEach(({ g }, i) => {
        if (i > 0) order.push(`grouping(q._g${i}) desc`);
        order.push(`min(q._go${i}) ${g.dir} nulls last`, `q._g${i} ${g.dir} nulls last`);
      });
      const most = REPORT_LIMITS.maxGroups;
      // The grand total, the groups that may come back, and one more to tell whether any were left out.
      const limit = p.add(most + 2);
      const rollup = `group by rollup(${levels.map((_, i) => `q._g${i}`).join(', ')})`;
      // A second-level text group's name is the report's, not its first-level group's: the lines grouped by its key alone
      // (`_r0` 1, `_r1` 0) name it, and are then left out, before the order and the limit.
      const named2 = levels.length > 1 && levels[1]!.sql.spelling !== null;
      const sorted = (i: number, dir: string) => [`_r${i} desc`, `_o${i} ${dir} nulls last`, `_gk${i} ${dir} nulls last`];
      const sql = named2
        ? `select * from (
             select a.*, max(case when a._r0 = 1 and a._r1 = 0 then a._gl1 end) over (partition by a._gk1) as _gn1 from (
               select ${items.join(', ')}, ${levels.map((_, i) => `min(q._go${i}) as _o${i}, q._g${i} as _gk${i}`).join(', ')}
                 from (${kept}) as q group by grouping sets (rollup(${levels.map((_, i) => `q._g${i}`).join(', ')}), (q._g1))
             ) as a
           ) as a where not (a._r0 = 1 and a._r1 = 0)
           order by ${levels.flatMap(({ g }, i) => sorted(i, g.dir)).join(', ')} limit ${limit}`
        : `select ${items.join(', ')} from (${kept}) as q ${rollup} order by ${order.join(', ')} limit ${limit}`;
      const { rows } = await this.pool.query<Row>(sql, this.bound(p));

      const line = (row: Row) => ({ count: Number(row._count), values: report.values.map((_, n) => row[`_t${n}`] as string | null) });
      const [whole, ...groupRows] = rows;
      const groups: SummaryGroup[] = [];
      for (const row of groupRows.slice(0, most)) {
        // A row is a second-level group when it was grouped by the second key (`grouping()` 0), else a first-level one.
        const at = levels.length > 1 && row._r1 === 0 ? 1 : 0;
        const { g, kind, sql: grouping } = levels[at]!;
        const value = row[`_gv${at}`] as GroupValue;
        const spelled = at === 1 && named2 ? row._gn1 : row[`_gl${at}`];
        const group: SummaryGroup = {
          value,
          label: value === null ? EMPTY_GROUP : grouping.label || grouping.spelling ? String(spelled) : groupLabel(value, kind, g.bucket),
          ...line(row),
          groups: at === 0 && levels.length > 1 ? [] : null,
        };
        if (at === 0) groups.push(group);
        else groups[groups.length - 1]!.groups!.push(group);
      }
      return {
        kind: 'summary',
        groups,
        total: whole ? line(whole) : { count: 0, values: report.values.map((v) => (v.fn === 'sum' ? '0' : null)) },
        truncated: groupRows.length > most,
      };
    }));
  }

  /**
   * Why a delete was refused: how many records of the linking table still point at this one through the link field,
   * told as its reader may see them. The linking table's row and then the field's row are held `for key share` (the
   * design lock order: table, then field) so neither can be dropped while the count runs. The reader's `view` decision
   * for the linking table says which they see: none when the table or the link field is hidden from them; otherwise
   * those its record filter lets through, counted beside all in one statement. Those they cannot see are told only as
   * a number, and the table is named only when they see some. If the link or the linking records went away first, the
   * clash is reported as one.
   */
  private async linkedFrom(ctx: AccessContext, fieldId: string, rid: string): Promise<AppError> {
    return this.guarded(() => withTransaction(this.pool, async (c) => {
      const child = (await c.query<{ id: string; name: string }>(
        `select id, name from core.tables
         where id = (select table_id from core.fields where id = $1 and type = 'link') and app_id = $2 for key share`,
        [fieldId, ctx.appId],
      )).rows[0];
      if (!child) return appChanging();
      const link = await c.query('select 1 from core.fields where id = $1 and table_id = $2 for key share', [fieldId, child.id]);
      if (!link.rowCount) return appChanging();
      const view = await this.authorize(ctx, 'view', child.id);
      const sees = view.allowed && !view.hiddenFieldIds.has(fieldId);
      const p = new Params();
      const linking = `${quoteIdent(columnName(fieldId))} = ${p.add(rid)}::bigint`;
      const seenSql = !sees ? '0' : view.recordFilter ? `count(*) filter (where ${p.fragment(view.recordFilter)})` : 'count(*)';
      const { rows } = await c.query<{ n: string; seen: string }>(
        `select count(*)::text as n, (${seenSql})::text as seen from ${qualified(ctx.accountId, child.id)} where ${linking}`,
        this.bound(p),
      );
      const n = Number(rows[0]!.n);
      if (n === 0) return appChanging();
      const seen = Number(rows[0]!.seen);
      return new AppError('conflict', linkedFromText(seen, seen > 0 ? child.name : null, n - seen));
    }));
  }

  // What an automation reads of a table. A run reads under its own context (`automationContext`), through the same
  // decision, plan and record filter as anyone's read.

  /**
   * The record as `get` reads it, under the caller's `view` decision and record filter, with every value as the
   * database gave it (`rowToExport`): a number is its decimal text without the zeros at the end of its fraction
   * (`1000.000000` reads `1000`), a link and a person field read `{ id, label }` (a person no longer in the account
   * reads `null`, as the record page shows it), and an attachment field its files. With the record's name.
   * `not_found` when the record is gone or outside the record filter.
   */
  async readExact(ctx: AccessContext, table: TableDef, id: string): Promise<ExportRecord & { label: string }> {
    return this.reading(ctx, async () => {
      const { plan, row } = await this.readOne(ctx, table, id);
      const exact = rowToExport(plan, row);
      for (const f of plan.fields) {
        const value = exact.values[f.id];
        if (plan.readAs.get(f.id) === 'number' && typeof value === 'string') exact.values[f.id] = trimNumber(value);
      }
      const [record] = await this.guarded(() => this.fillFiles(this.pool, ctx, table, plan, [exact]));
      return { id: record!.id, label: row._label as string, values: record!.values as ExportRecord['values'] };
    });
  }

  /**
   * The ids of the records the caller's `view` decision lets through that pass `filter` and, with `on`, hold the day
   * `on.date` in the date field `on.fieldId`: in id order, at most `limit`. Judged as a report's run is: a filter that
   * does not fit the table as it is now, an `on` field that holds no date, and a field the caller's plan cannot read
   * are each `invalid` `AUTOMATION_MESSAGES.needsFixing` with the problem under its place (`filter.<n>`, or
   * `trigger.fieldId`). One statement over a choosing plan of the fields named, whose values are worked out once per
   * record behind a fence (`ValueLevel`); "today" is the day in the account's time zone at the store's clock. A
   * statement cut off by the time limit is `busy` `AUTOMATION_MESSAGES.tooSlow`. A `limit` that is not a positive whole
   * number, or an `on.date` that is not a day, is a mistake of the caller: a plain `Error`.
   */
  async matching(
    ctx: AccessContext, table: TableDef, body: { filter: Filter; on?: { fieldId: string; date: string } }, limit: number,
  ): Promise<string[]> {
    return this.reading(ctx, () => this.readMatching(ctx, table, body, limit));
  }

  private async readMatching(
    ctx: AccessContext, table: TableDef, body: { filter: Filter; on?: { fieldId: string; date: string } }, limit: number,
  ): Promise<string[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('The records an automation runs for were asked for with a limit that is not a positive whole number');
    const on = body.on;
    if (on && !isDay(on.date)) throw new Error('The records an automation runs for were asked for with a date that is not a day');
    const slow = () => new AppError('busy', AUTOMATION_MESSAGES.tooSlow);
    try {
      const decision = await this.decide(ctx, table, 'view');
      const related = await this.related(ctx, table);
      const tables = tablesOf(related);
      const scope = { fields: table.fields, tables };
      const needsFixing = (problems: Record<string, string>): void => {
        if (Object.keys(problems).length > 0) throw new AppError('invalid', AUTOMATION_MESSAGES.needsFixing, problems);
      };
      const problems = filterProblems(body.filter, scope, 'run');
      const onField = on ? table.fields.find((f) => f.id === on.fieldId) : undefined;
      if (on && (!onField || fieldValueKind(onField, scope) !== 'date')) problems['trigger.fieldId'] = AUTOMATION_MESSAGES.dateField;
      needsFixing(problems);

      const timeZone = await accountTimeZone(this.pool, ctx.accountId);
      const p = new Params();
      const named = new Set([...body.filter.conditions.map((c) => c.fieldId), ...(on ? [on.fieldId] : [])]);
      const choose = await this.plan(ctx, table, decision, p, { related, timeZone, only: named });
      // A field hidden from the caller, or a formula past the budget or damaged, has no value to judge. A field of files
      // is judged from its files, which the plan reads only when the caller's decision shows the field.
      body.filter.conditions.forEach((c, n) => {
        if (choose.readAs.get(c.fieldId) !== 'files' && choose.value(c.fieldId) === null) problems[`filter.${n}`] = FILTER_MESSAGES.cantFilter;
      });
      if (on && choose.value(on.fieldId) === null) problems['trigger.fieldId'] = AUTOMATION_MESSAGES.dateField;
      needsFixing(problems);

      const level = new ValueLevel('q');
      const refs = new Map<string, string>();
      for (const fieldId of named) {
        const value = choose.value(fieldId);
        if (value) refs.set(fieldId, level.add(value.sql));
      }
      const from = `select ${level.select} from ${qualified(ctx.accountId, table.id)} as r${choose.from}`
        + `${decision.recordFilter ? ` where ${p.fragment(decision.recordFilter)}` : ''} offset 0`;
      const env = { accountId: ctx.accountId, table, tables, today: todayIn(timeZone, this.now()), recordId: level.recordId, me: meOf(ctx) };
      // The filter is used as the caller gives it: every caller passes one `checkAutomation` has read and cleaned, and
      // `filterProblems` above has judged it against the table as it is now.
      const conditions = [
        filterSql(body.filter, refs, p, env),
        on ? filterSql({ match: 'all', conditions: [{ fieldId: on.fieldId, op: 'is', value: { date: on.date } }] }, refs, p, env) : null,
      ].filter((c): c is string => c !== null);
      const sql = `select q._rid::text as id from (${from}) as q${conditions.length > 0 ? ` where ${conditions.join(' and ')}` : ''}
        order by q._rid limit ${p.add(limit)}`;
      const { rows } = await this.pool.query<{ id: string }>(sql, this.bound(p));
      return rows.map((r) => r.id);
    } catch (err) {
      throw storeError(err, this.log, 'automations', slow);
    }
  }
}
