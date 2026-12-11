// Putting one account's backup into a database: all of it, or nothing. Run as a program it is the restore command
// (see the end of the file).

import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createPool, type Pool } from '../db.js';
import { isUuid } from '../lib/common.js';
import { quoteIdent, schemaName } from '../tenant/names.js';
import {
  accountLayout, isProgram, linesOf, readArgs, readCoreLines, sumOf, typedPath, UnreadableLine,
  type AccountLayout, type BackupManifest, type CoreLine,
} from './backup.js';
import { connectionFor, pgTool } from './pgTools.js';

/** A restore that was not begun, with why; nothing was written anywhere. */
export class RestoreRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreRefused';
  }
}

const damaged = (why: string) => new RestoreRefused(`This backup is damaged: ${why}`);
// A stored file's name: its id, and `.thumb` for its thumbnail. The id must be lower case: the file store names a file
// by its id's lower-case text, so an upper-case name would be a file on disk that no record points to.
const isFileName = (name: string): boolean => {
  const id = name.replace(/\.thumb$/, '');
  return isUuid(id) && id === id.toLowerCase();
};
const SUM_RE = /^[0-9a-f]{64}$/;
type Line = CoreLine;
interface Backup { manifest: BackupManifest; lines: Line[] }

function isManifest(m: unknown): m is BackupManifest {
  const x = m as Record<string, unknown> | null;
  return typeof x === 'object' && x !== null
    && isUuid(x.accountId) && typeof x.accountName === 'string' && typeof x.madeAt === 'string'
    && Array.isArray(x.migrations) && x.migrations.every((n) => typeof n === 'string')
    && Array.isArray(x.tables) && x.tables.every((t) => typeof t === 'object' && t !== null
      && typeof (t as { table?: unknown }).table === 'string' && Number.isSafeInteger((t as { rows?: unknown }).rows) && (t as { rows: number }).rows >= 0)
    && Number.isSafeInteger(x.files) && Array.isArray(x.missing) && x.missing.every((n) => typeof n === 'string')
    && typeof x.sha256 === 'object' && x.sha256 !== null
    && Object.entries(x.sha256).every(([k, v]) => typeof v === 'string' && SUM_RE.test(v) && (k === 'core.jsonl' || k === 'schema.dump' || (k.startsWith('files/') && isFileName(k.slice(6)))))
    && 'core.jsonl' in x.sha256 && 'schema.dump' in x.sha256;
}

/**
 * Reads a backup folder and checks it whole before anything is written: its manifest; the sum of every part it lists,
 * so a part cut short, edited or gone is refused; that `files/` holds nothing it does not list; and every line of
 * `core.jsonl`, against the manifest's tables and counts.
 */
async function readBackup(from: string): Promise<Backup> {
  try {
    if (!(await stat(from)).isDirectory()) throw new Error();
  } catch {
    throw new RestoreRefused(`There is no backup at ${from}.`);
  }
  let text: string;
  try {
    text = await readFile(join(from, 'manifest.json'), 'utf8');
  } catch {
    throw new RestoreRefused(`There is no backup at ${from}: it has no manifest.json.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RestoreRefused('This is not a backup Tabulary can read: its manifest.json is damaged.');
  }
  const format = (parsed as { format?: unknown } | null)?.format;
  if (format !== 1) throw new RestoreRefused(`This is not a backup Tabulary can read: its format is ${JSON.stringify(format ?? null)}, and only 1 is known.`);
  if (!isManifest(parsed)) throw new RestoreRefused('This is not a backup Tabulary can read: its manifest.json is damaged.');
  const manifest = parsed;

  for (const [part, sum] of Object.entries(manifest.sha256)) {
    let found: string;
    try {
      found = await sumOf(join(from, part));
    } catch {
      throw damaged(`${part} is missing.`);
    }
    if (found !== sum) throw damaged(`${part} is not as it was written.`);
  }
  let inFiles: string[] = [];
  try {
    inFiles = await readdir(join(from, 'files'));
  } catch {
    // no files folder: every file it lists was found missing above
  }
  for (const name of inFiles) if (!(`files/${name}` in manifest.sha256)) throw damaged(`files/${name} is not part of it.`);

  let lines: Line[];
  try {
    lines = readCoreLines(await readFile(join(from, 'core.jsonl'), 'utf8'));
  } catch (err) {
    if (err instanceof UnreadableLine) throw damaged(`${err.message}.`);
    throw err;
  }
  const listed = new Set(manifest.tables.map((t) => t.table));
  if (listed.size !== manifest.tables.length) throw new RestoreRefused('This is not a backup Tabulary can read: its manifest.json is damaged.');
  for (const l of lines) if (!listed.has(l.table)) throw damaged(`core.jsonl has rows of core.${l.table}, which its manifest does not list.`);
  for (const t of manifest.tables) {
    const n = lines.filter((l) => l.table === t.table).length;
    if (n !== t.rows) throw damaged(`it holds ${n} rows of core.${t.table} where its manifest says ${t.rows}.`);
  }
  const accounts = lines.filter((l) => l.table === 'accounts');
  if (accounts.length !== 1 || accounts[0]!.row.id !== manifest.accountId) throw damaged("its account's own row is not the one its manifest names.");
  return { manifest, lines };
}

/** Every row a link of the backup refers to must be in the backup: a row edited to hang off another account's is refused. */
function checkLinks(layout: AccountLayout, lines: Line[]): void {
  const keyOf = (row: Record<string, unknown>, cols: string[]) => JSON.stringify(cols.map((c) => row[c] ?? null));
  for (const link of layout.links) {
    const there = new Set(lines.filter((l) => l.table === link.parent).map((l) => keyOf(l.row, link.refs)));
    for (const l of lines) {
      if (l.table !== link.child || link.columns.some((c) => l.row[c] === null || l.row[c] === undefined)) continue;
      if (!there.has(keyOf(l.row, link.columns))) throw damaged(`a row of core.${link.child} refers to a row of core.${link.parent} that is not in it.`);
    }
  }
}

/** Checks the target before anything is written: its version, that it holds nothing of the account, and that none of the account's people are someone else's there. */
async function checkTarget(client: Pool, backup: Backup, filesDir: string | null): Promise<AccountLayout> {
  const { manifest, lines } = backup;
  let migrations: string[];
  try {
    migrations = (await client.query<{ name: string }>('select name from public.schema_migrations order by name')).rows.map((r) => r.name);
  } catch (err) {
    if ((err as { code?: string }).code === '42P01') throw new RestoreRefused("That database has no Tabulary in it yet: run the server's migrations there first.");
    throw err;
  }
  const extra = migrations.filter((n) => !manifest.migrations.includes(n));
  const lacking = manifest.migrations.filter((n) => !migrations.includes(n));
  if (extra.length > 0 || lacking.length > 0) {
    const said = [
      ...(extra.length > 0 ? [`the database has ${extra.join(', ')}, which the backup does not`] : []),
      ...(lacking.length > 0 ? [`the backup has ${lacking.join(', ')}, which the database does not`] : []),
    ];
    throw new RestoreRefused(`This backup was made at another version of Tabulary: ${said.join('; ')}.`);
  }
  const layout = await accountLayout(client);
  const theirs = new Set(layout.tables.map((t) => t.table));
  const ours = new Set(manifest.tables.map((t) => t.table));
  if (theirs.size !== ours.size || [...ours].some((t) => !theirs.has(t))) {
    throw new RestoreRefused(`This backup was made at another version of Tabulary: its tables of core are ${[...ours].sort().join(', ')}; the database's are ${[...theirs].sort().join(', ')}.`);
  }
  checkLinks(layout, lines);

  const there = await client.query(
    'select 1 from core.accounts where id = $1 union all select 1 from pg_namespace where nspname = $2', [manifest.accountId, schemaName(manifest.accountId)]);
  if (there.rowCount) throw new RestoreRefused('That account is already in this database. A restore never overwrites.');
  const emails = lines.filter((l) => l.table === 'users').map((l) => String(l.row.email));
  const taken = (await client.query<{ n: number }>('select count(*)::int as n from core.users where email = any($1::citext[])', [emails])).rows[0]!.n;
  if (taken > 0) throw new RestoreRefused(`${taken} of this account's people already ${taken === 1 ? 'has an account' : 'have accounts'} in this database.`);
  if (filesDir !== null) {
    const place = join(filesDir, schemaName(manifest.accountId));
    if ((await readdir(place).catch(() => [])).length > 0) {
      throw new RestoreRefused(`The files directory already holds files of that account (${place}). A restore never overwrites. If a restore that did not finish left them there, remove that folder (and any .restore- folder beside it) and run the restore again.`);
    }
  }
  return layout;
}

/** A plain identifier, unquoted: quoteIdent refuses anything else, so it can stand inside an SQL literal. */
const plain = (name: string) => quoteIdent(name).slice(1, -1);
/** A name as an SQL literal. */
const nameLiteral = (name: string) => `'${plain(name)}'`;
/** A line of COPY's text form: a backslash, tab, line feed or carriage return in the row's JSON is written escaped. */
const copyText = (s: string) => s.replace(/[\\\t\n\r]/g, (c) => ({ '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' })[c]!);

/**
 * The statements before the account's schema: the transaction is opened; every line of `core.jsonl` goes into a
 * temporary table by COPY; each table's rows are put in from there, in the layout's order, as
 * `json_populate_record` reads them, each `later` column empty; then each `later` column is set from its line; the
 * account's files are taken off the queue of bytes to remove (where deleting the account put them); then a check that
 * every row put in is the account's, by each table's own condition; and the account's schema is made, for the
 * statements pg_restore writes for what is inside it.
 */
function before(layout: AccountLayout, backup: Backup): string {
  const out: string[] = [
    "set client_encoding = 'UTF8';",
    'begin;',
    'create temp table restore_line (n bigint not null, t text not null, r json not null) on commit drop;',
    'copy restore_line (n, t, r) from stdin;',
    ...backup.lines.map((l) => `${l.n}\t${l.table}\t${copyText(l.raw)}`),
    '\\.',
  ];
  for (const t of layout.tables) {
    const waits = new Set(layout.later.filter((x) => x.table === t.table).map((x) => x.column));
    const cols = t.columns.map(quoteIdent);
    out.push(
      `insert into core.${quoteIdent(t.table)} (${cols.join(', ')})${t.identity ? ' overriding system value' : ''}`
      + ` select ${t.columns.map((c) => (waits.has(c) ? 'null' : `p.${quoteIdent(c)}`)).join(', ')}`
      + ` from restore_line l cross join lateral json_populate_record(null::core.${quoteIdent(t.table)}, l.r) p`
      + ` where l.t = ${nameLiteral(t.table)} order by l.n;`);
  }
  for (const { table, column } of layout.later) {
    const key = layout.tables.find((t) => t.table === table)!.key;
    out.push(
      `update core.${quoteIdent(table)} x set ${quoteIdent(column)} = p.${quoteIdent(column)}`
      + ` from restore_line l cross join lateral json_populate_record(null::core.${quoteIdent(table)}, l.r) p`
      + ` where l.t = ${nameLiteral(table)} and p.${quoteIdent(column)} is not null and ${key.map((k) => `x.${quoteIdent(k)} = p.${quoteIdent(k)}`).join(' and ')};`);
  }
  // The account's files may have been queued for removal here when it was deleted; restored, their bytes must stay.
  out.push("delete from core.file_removals where account_id = :'account' and file_id in (select id from core.files where account_id = :'account');");
  out.push('create function pg_temp.restore_check(uuid) returns void language plpgsql as $check$', 'begin');
  for (const t of backup.manifest.tables) {
    const where = layout.tables.find((x) => x.table === t.table)!.where;
    out.push(`  if (select count(*) from core.${quoteIdent(t.table)} where ${where}) <> ${t.rows} then`
      + ` raise exception 'The restore stopped: rows of core.${t.table} in the backup are not all of its account.'; end if;`);
  }
  out.push('end $check$;', "select pg_temp.restore_check(:'account');", `create schema ${quoteIdent(schemaName(backup.manifest.accountId))};`, '');
  return out.join('\n');
}

/**
 * The statements after the account's schema: each identity's and serial's sequence of `core` set past the largest
 * value now in its column (never back), last because a sequence's value is not undone by a rollback; then the commit.
 */
function after(layout: AccountLayout): string {
  const out: string[] = [''];
  for (const t of layout.tables) {
    for (const c of t.sequenced) {
      const seq = `pg_get_serial_sequence('core.${plain(t.table)}', ${nameLiteral(c)})`;
      out.push(`select setval(${seq}, m) from (select max(${quoteIdent(c)}) as m from core.${quoteIdent(t.table)}) x`
        + ` where m > coalesce(pg_sequence_last_value(${seq}::regclass), 0);`);
    }
  }
  out.push('commit;', '');
  return out.join('\n');
}

/**
 * Puts one account's backup into the database at `databaseUrl` and its files under `filesDir`: all of it, or nothing.
 * Refuses (RestoreRefused, nothing written) a backup that is damaged, a database at another version, one that already
 * holds the account, and one where any of the account's people already has an account.
 *
 * The account's rows of `core` and its own schema go in through one `psql` session, in one transaction that is
 * committed only by its last statement: the rows first, then the statements `pg_restore` writes for the account's
 * schema (`--schema=acct_<hex>`, so nothing outside it is in them), then the sequences of `core`. Whatever fails, psql
 * stops at once and the transaction is undone. The files are put in place first, under a name of their own, and taken
 * away again if the database part fails. Restoring an account into the very database it was deleted from works the
 * same: its files are taken off the queue of bytes to remove in that transaction.
 */
export async function restoreAccount(o: { from: string; databaseUrl: string; filesDir: string | null }): Promise<BackupManifest> {
  const backup = await readBackup(o.from);
  const { manifest } = backup;
  const pool = createPool(o.databaseUrl, () => undefined);
  let layout: AccountLayout;
  try {
    layout = await checkTarget(pool, backup, o.filesDir);
  } finally {
    await pool.end();
  }

  let placed: { place: string; wasThere: boolean } | null = null;
  const work = await mkdtemp(join(tmpdir(), 'tabulary-restore-'));
  try {
    const statements = join(work, 'schema.sql');
    await pgTool('pg_restore', ['--no-owner', '--no-privileges', '--no-tablespaces', `--schema=${schemaName(manifest.accountId)}`, '--file=-'],
      o.databaseUrl, { stdin: createReadStream(join(o.from, 'schema.dump')), stdout: createWriteStream(statements), env: { PGCLIENTENCODING: 'UTF8' } });
    checkStatements(await readFile(statements), schemaName(manifest.accountId));
    if (o.filesDir !== null) placed = await placeFiles(o.from, o.filesDir, manifest);
    const script = Readable.from((async function* () {
      yield before(layout, backup);
      yield* createReadStream(statements);
      yield after(layout);
    })());
    // pg_restore writes, and psql reads, UTF-8 from the first byte, whatever the operator's own environment says (pg_restore
    // would otherwise write `SET client_encoding` to the environment's encoding).
    await pgTool('psql', ['--no-psqlrc', '--quiet', '--set=ON_ERROR_STOP=1', `--set=account=${manifest.accountId}`], o.databaseUrl,
      { stdin: script, env: { PGCLIENTENCODING: 'UTF8' } });
  } catch (err) {
    if (placed) {
      await rm(placed.place, { recursive: true, force: true });
      if (placed.wasThere) await mkdir(placed.place);
    }
    if (err instanceof RestoreRefused) throw err;
    throw new Error(`The restore failed and nothing of it was kept: ${(err as Error).message}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  // A sweep that ran on the old queue between the files being put in place and the commit can have taken some of them
  // away; the queue no longer names them, so they are put back and stay.
  if (placed) {
    for (const part of Object.keys(manifest.sha256).filter((p) => p.startsWith('files/'))) {
      const to = join(placed.place, part.slice(6));
      if (!(await stat(to).then(() => true, () => false))) await copyFile(join(o.from, part), to);
    }
  }
  return manifest;
}

const IDENT = '[a-z_][a-z0-9_]{0,62}';
/** The column types the app makes in an account's tables (`numeric` with its precision and scale, as `numeric(21,6)`). */
export const RECORD_COLUMN_TYPES: readonly string[] = ['bigint', 'integer', 'text', 'uuid', 'date', 'boolean', 'numeric', 'timestamp with time zone'];
const COLUMN_TYPE = `(?:${RECORD_COLUMN_TYPES.map((t) => (t === 'numeric' ? 'numeric\\(\\d{1,4},\\d{1,4}\\)' : t)).join('|')})`;

/**
 * Every statement an account's schema is put back with, as pg_restore writes it: the session settings it begins with,
 * and the tables, identities, rows, sequence values, keys, links and indexes the app makes in an account's schema, each
 * naming only that schema. Anything else is refused: another schema, a role, an extension, a function, a view, a
 * default or an index that calls anything, `COPY … FROM PROGRAM`.
 */
function statementShapes(schema: string): { statement: RegExp[]; copy: RegExp } {
  const t = `${schema}\\.${IDENT}`;
  const column = `    ${IDENT} ${COLUMN_TYPE}(?: DEFAULT (?:1|now\\(\\)|false))?(?: NOT NULL)?`;
  return {
    statement: [
      /^SET (?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout|transaction_timeout) = 0;$/,
      /^SET client_encoding = 'UTF8';$/,
      /^SET standard_conforming_strings = on;$/,
      /^SET check_function_bodies = false;$/,
      /^SET xmloption = content;$/,
      /^SET client_min_messages = warning;$/,
      /^SET row_security = off;$/,
      /^SET default_tablespace = '';$/,
      /^SET default_table_access_method = heap;$/,
      /^SELECT pg_catalog\.set_config\('search_path', '', false\);$/,
      new RegExp(`^CREATE TABLE ${t} \\(\\n${column}(?:,\\n${column})*\\n\\);$`),
      new RegExp(`^ALTER TABLE ${t} ALTER COLUMN ${IDENT} ADD GENERATED (?:ALWAYS|BY DEFAULT) AS IDENTITY \\(\\n    SEQUENCE NAME ${t}\\n`
        + '    START WITH \\d+\\n    INCREMENT BY \\d+\\n    NO MINVALUE\\n    NO MAXVALUE\\n    CACHE \\d+\\n\\);$'),
      new RegExp(`^SELECT pg_catalog\\.setval\\('${t}', \\d+, (?:true|false)\\);$`),
      new RegExp(`^ALTER TABLE ONLY ${t}\\n    ADD CONSTRAINT ${IDENT} PRIMARY KEY \\(${IDENT}\\);$`),
      new RegExp(`^ALTER TABLE ONLY ${t}\\n    ADD CONSTRAINT ${IDENT} FOREIGN KEY \\(${IDENT}\\) REFERENCES ${t}\\(id\\) ON DELETE RESTRICT;$`),
      new RegExp(`^CREATE INDEX ${IDENT} ON ${t} USING btree \\(${IDENT}\\);$`),
      // An Automatic number field's index: the one unique index the app makes.
      new RegExp(`^CREATE UNIQUE INDEX an_[0-9a-f]{32} ON ${t} USING btree \\(${IDENT}\\);$`),
    ],
    copy: new RegExp(`^COPY ${t} \\(${IDENT}(?:, ${IDENT})*\\) FROM stdin;$`),
  };
}

/**
 * Checks the statements pg_restore made from `schema.dump` before any of them is run: a backup is input from outside,
 * and these go to psql. The check reads them exactly as psql and the server will, and refuses what it cannot read so:
 *
 * - The bytes are split into lines at line feeds, as psql reads its input. Each line must be UTF-8 (a byte-order mark
 *   is kept, not dropped, so it is seen), with no NUL and no carriage return anywhere: psql and the server also end a
 *   line, a `--` comment and a COPY's `\.` at a carriage return, so one would let them see a line the check does not.
 *   pg_dump writes a carriage return in a COPY's data as the two characters `\r`, and none anywhere else, so a genuine
 *   backup has none. No other character ends a line or a comment for either of them (form feed, vertical tab, NEL,
 *   U+2028 and U+2029 do not).
 * - They must sit inside pg_restore's own `\restrict` and `\unrestrict` lines (which keep psql from taking a line as a
 *   command of its own), and no other line may begin with a backslash (so no `\encoding`, `\!`, `\i`, `\set`).
 * - Between statements only blank lines and whole-line `--` comments may stand; every statement must be one of
 *   `statementShapes`, matched whole. No shape holds a quote but its fixed `''` and `'UTF8'`, a `$`, `E'`, `/*`, `--`,
 *   `:` or `;` before its end, so no statement can leave a string, a comment or a psql variable open for what follows;
 *   `standard_conforming_strings` and `client_encoding` can only be set to `on` and `UTF8`.
 * - A COPY's rows are data, skipped exactly as psql sends them: every line after the COPY up to the first line that is
 *   `\.` and nothing else (the only end psql and the server know without a carriage return).
 *
 * The first line that does not fit refuses the restore, by its number.
 */
export function checkStatements(bytes: Buffer, schema: string): void {
  const shapes = statementShapes(schema);
  const refuse = (n: number, line: string) =>
    new RestoreRefused(`This backup's records part holds something a restore will not run, at line ${n} of its statements: ${line.slice(0, 160)}`);
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const lines: string[] = [];
  for (let start = 0, n = 1; start <= bytes.length; n += 1) {
    const end = bytes.indexOf(0x0a, start);
    const raw = bytes.subarray(start, end === -1 ? bytes.length : end);
    start = end === -1 ? bytes.length + 1 : end + 1;
    if (raw.includes(0)) throw refuse(n, 'a NUL byte');
    let line: string;
    try {
      line = utf8.decode(raw);
    } catch {
      throw refuse(n, 'bytes that are not UTF-8');
    }
    if (line.includes('\r')) throw refuse(n, 'a carriage return');
    lines.push(line);
  }
  let key: string | null = null;
  let ended = false;
  let inCopy = false;
  let pending: { start: number; lines: string[] } | null = null;
  for (const [i, line] of lines.entries()) {
    const n = i + 1;
    if (inCopy) {
      if (line === '\\.') inCopy = false;
      continue;
    }
    if (pending === null && (line === '' || line.startsWith('--'))) continue;
    if (ended) throw refuse(n, line);
    if (line.startsWith('\\')) {
      const m = /^\\(restrict|unrestrict) ([A-Za-z0-9]{1,128})$/.exec(line);
      if (pending !== null || !m || (m[1] === 'restrict') !== (key === null) || (m[1] === 'unrestrict' && m[2] !== key)) throw refuse(n, line);
      if (m[1] === 'restrict') key = m[2]!;
      else ended = true;
      continue;
    }
    if (key === null) throw refuse(n, line);
    if (pending === null && shapes.copy.test(line)) {
      inCopy = true;
      continue;
    }
    pending = pending === null ? { start: n, lines: [line] } : { start: pending.start, lines: [...pending.lines, line] };
    if (line.endsWith(';')) {
      if (!shapes.statement.some((shape) => shape.test(pending!.lines.join('\n')))) throw refuse(pending.start, pending.lines.join(' '));
      pending = null;
    }
  }
  if (!ended || inCopy || pending !== null) throw refuse(lines.length, 'the statements stop before their end');
}

/** Copies the backup's files to a folder of their own beside the account's place, then renames it into that place. */
async function placeFiles(from: string, filesDir: string, manifest: BackupManifest): Promise<{ place: string; wasThere: boolean }> {
  await mkdir(filesDir, { recursive: true });
  const place = join(filesDir, schemaName(manifest.accountId));
  const staging = await mkdtemp(join(filesDir, '.restore-'));
  try {
    for (const part of Object.keys(manifest.sha256)) {
      if (part.startsWith('files/')) await copyFile(join(from, part), join(staging, part.slice(6)));
    }
    const wasThere = await rmdir(place).then(() => true, () => false);
    await rename(staging, place);
    return { place, wasThere };
  } catch (err) {
    await rm(staging, { recursive: true, force: true });
    throw err;
  }
}

const RESTORE_USAGE = 'Usage: npm run restore -- --from <a backup\'s folder> --to <database URL or name> [--files-dir <dir>]';

/**
 * The database `--to` names: a URL (with no password: that goes in PGPASSWORD, as a command line can be read by
 * anyone on the host), or the name of a database on the server DATABASE_URL names, reached as it is.
 */
function targetOf(to: string): string {
  if (/^postgres(ql)?:\/\//.test(to)) {
    if (connectionFor(to).password !== null) throw new Error('Put the database password in PGPASSWORD, not in --to: a command line can be read by anyone on this machine.');
    return to;
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_$-]{0,62}$/.test(to)) throw new Error('--to must be a database URL or the name of a database');
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('--to names a database by its name only, so DATABASE_URL must say which server it is on');
  const url = new URL(base);
  url.pathname = `/${to}`;
  return url.toString();
}

async function restoreCommand(argv: string[]): Promise<number> {
  let from: string;
  let databaseUrl: string;
  let filesDir: string | null;
  try {
    const args = readArgs(argv, { from: 'value', to: 'value', 'files-dir': 'value' });
    if (typeof args.get('from') !== 'string' || typeof args.get('to') !== 'string') throw new Error('');
    from = typedPath(args.get('from') as string);
    databaseUrl = targetOf(args.get('to') as string);
    filesDir = typeof args.get('files-dir') === 'string' ? typedPath(args.get('files-dir') as string) : null;
  } catch (err) {
    console.error([(err as Error).message, RESTORE_USAGE].filter(Boolean).join('\n'));
    return 1;
  }
  try {
    const manifest = await restoreAccount({ from, databaseUrl, filesDir });
    for (const line of linesOf(manifest)) console.log(line);
    const into = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
    console.log(`Restored ${JSON.stringify(manifest.accountName)} (${manifest.accountId}) into ${into}${filesDir === null ? ', without its files' : `, its files into ${filesDir}`}.`);
    return 0;
  } catch (err) {
    console.error(err instanceof RestoreRefused ? `Nothing was restored: ${err.message}` : (err as Error).message);
    return 1;
  }
}

if (isProgram(import.meta.url)) process.exitCode = await restoreCommand(process.argv.slice(2));
