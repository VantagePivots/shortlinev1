// One account's backup: its rows of every `core` table that hangs off `core.accounts`, its own schema as pg_dump wrote
// it, and its files, all of one moment. Run as a program it is the nightly backup command (see the end of the file).

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../config.js';
import { createPool, type Pool } from '../db.js';
import { isUuid } from '../lib/common.js';
import type { Queryable } from '../schema/load.js';
import { fileKey, quoteIdent, schemaName, thumbKey } from '../tenant/names.js';
import { pgTool } from './pgTools.js';

/** What a backup folder's `manifest.json` holds. `sha256` has a sum for every other file of the folder, by its path in it. */
export interface BackupManifest {
  format: 1;
  accountId: string;
  accountName: string;
  /** When the backup's moment was, as an ISO instant. */
  madeAt: string;
  /** The names in `public.schema_migrations` of the database it came from: a restore needs exactly these. */
  migrations: string[];
  /** Each `core` table, in the order its rows are in `core.jsonl`, with its number of rows. */
  tables: { table: string; rows: number }[];
  /** How many of the account's files are in `files/`. */
  files: number;
  /**
   * Files (and pictures' previews) whose bytes were not in the files directory, by their name in `files/`. The bytes are
   * copied after the backup's moment, so this can also be a file taken off its record while the backup ran (the sweep
   * removes such bytes at once); its row is in the backup without them.
   */
  missing: string[];
  sha256: Record<string, string>;
}

/** Tables of `core` a backup leaves out, and why: links and sign-ins that must not be copied, and what is only in passing. */
export const NOT_BACKED_UP: Readonly<Record<string, string>> = {
  sessions: 'sign-ins are never copied: a restored account is signed into afresh',
  email_tokens: 'emailed links are never copied: a copy would make them work twice',
  mail: 'a mail waiting to be sent can hold a link in the clear',
  imports: 'an import is kept for a day while it is checked and run',
  standin: "the stand-in payment provider's own records, for development",
};

/**
 * Tables of `core` that hold nobody's account, and why. A table of `core` that reaches `core.accounts` by no foreign key
 * must be named here or in NOT_BACKED_UP, or the backup stops: a table that names an account some other way is never
 * left out without someone having said so.
 */
export const NO_ACCOUNT: Readonly<Record<string, string>> = {
  login_failures: 'failed sign-ins, by address, kept for a while to slow down guessing',
  throttle: 'counts of requests, by what was asked and for whom, kept for an hour or a day',
  payment_events: "the payment provider's deliveries, as they came",
  automation_clock: "when the automations' timer last ran",
  file_removals: "files' bytes waiting to be removed; the rows are gone already, so nothing of them is restored",
};

/** A foreign key between two tables of `core`. */
export interface CoreLink {
  name: string;
  child: string;
  columns: string[];
  parent: string;
  refs: string[];
  /** `on delete set null`, with every column of it nullable: it can be left empty while its rows go in. */
  canWait: boolean;
  notNull: boolean;
}

export interface AccountTable {
  table: string;
  /** The condition that picks one account's rows, the account's id being `$1`. */
  where: string;
  /** The columns a row is written with, in order (stored generated columns are left out). */
  columns: string[];
  /** The primary key's columns. */
  key: string[];
  /** Columns that are an identity or take their value from a sequence. */
  sequenced: string[];
  identity: boolean;
}

/** Everything a backup and a restore need to know about `core`: the account's tables in order, the links set later, and every link among them. */
export interface AccountLayout {
  tables: AccountTable[];
  later: { table: string; column: string }[];
  links: CoreLink[];
}

/** A name of the catalog, quoted; one that is not a plain identifier stops the backup, naming it. */
function ident(name: string, what: string): string {
  try {
    return quoteIdent(name);
  } catch {
    throw new Error(`${what}${JSON.stringify(name)} has a name a backup can't write safely, so the backup stops.`);
  }
}
const coreName = (table: string) => `core.${ident(table, 'The table core.')}`;

/**
 * The account's tables of `core` and how they hang together, read from the catalog: every table from which a chain of
 * foreign keys whose columns are all `not null` reaches `core.accounts` without passing through a table of
 * NOT_BACKED_UP. Each table's condition follows the shortest such chain. They are ordered so that a table comes after
 * every table it refers to; a foreign key that is `on delete set null` and closes a ring (today only
 * `core.tables.label_field_id`) is left out of the ordering and answered in `later`. A table of `core` that is none of
 * the account's, NOT_BACKED_UP's or NO_ACCOUNT's, a ring no such key breaks, a reference from an account's table to one
 * a backup leaves out, and a name that is not a plain identifier each stop it with an error that names them.
 */
export async function accountLayout(q: Queryable): Promise<AccountLayout> {
  const names = (await q.query<{ t: string }>(
    `select c.relname as t from pg_class c
      where c.relnamespace = 'core'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition order by 1`)).rows.map((r) => r.t);
  for (const t of names) ident(t, 'The table core.');
  const columns = (await q.query<{ t: string; c: string; generated: boolean; sequenced: boolean; identity: boolean }>(
    `select c.relname as t, a.attname as c, a.attgenerated <> '' as generated, a.attidentity <> '' as identity,
            pg_get_serial_sequence(format('core.%I', c.relname), a.attname) is not null as sequenced
       from pg_attribute a join pg_class c on c.oid = a.attrelid
      where c.relnamespace = 'core'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
        and a.attnum > 0 and not a.attisdropped
      order by c.relname, a.attnum`)).rows;
  for (const col of columns) ident(col.c, `The column core.${col.t}.`);
  const keys = new Map((await q.query<{ t: string; cols: string[] }>(
    `select c.relname as t,
            array(select a.attname::text from unnest(i.indkey::int2[]) with ordinality k(n, o)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n order by k.o) as cols
       from pg_index i join pg_class c on c.oid = i.indrelid
      where c.relnamespace = 'core'::regnamespace and i.indisprimary`)).rows.map((r) => [r.t, r.cols]));
  const allLinks = (await q.query<{ name: string; child: string; parent: string; parent_schema: string; set_null: boolean; columns: string[]; refs: string[]; not_null: boolean }>(
    `select k.conname::text as name, c.relname::text as child, p.relname::text as parent, pn.nspname::text as parent_schema,
            k.confdeltype = 'n' as set_null,
            array(select a.attname::text from unnest(k.conkey) with ordinality x(n, o)
                    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = x.n order by x.o) as columns,
            array(select a.attname::text from unnest(k.confkey) with ordinality x(n, o)
                    join pg_attribute a on a.attrelid = k.confrelid and a.attnum = x.n order by x.o) as refs,
            (select bool_and(a.attnotnull) from unnest(k.conkey) x(n)
                    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = x.n) as not_null
       from pg_constraint k join pg_class c on c.oid = k.conrelid
       join pg_class p on p.oid = k.confrelid join pg_namespace pn on pn.oid = p.relnamespace
      where k.contype = 'f' and c.relnamespace = 'core'::regnamespace
      order by 2, 1`)).rows;
  if (!names.includes('accounts')) throw new Error('This database has no core.accounts, so it holds no Shortline accounts.');

  // Which tables are an account's, and the chain each condition follows: shortest first, ties by name.
  const via = new Map<string, CoreLink | null>([['accounts', null]]);
  const links: CoreLink[] = allLinks.filter((l) => l.parent_schema === 'core').map((l) => ({
    name: l.name, child: l.child, columns: l.columns, parent: l.parent, refs: l.refs,
    canWait: l.set_null && !l.not_null, notNull: l.not_null,
  }));
  let level = ['accounts'];
  while (level.length > 0) {
    const next: string[] = [];
    for (const parent of level) {
      for (const link of links) {
        if (link.parent !== parent || !link.notNull || via.has(link.child) || link.child in NOT_BACKED_UP) continue;
        via.set(link.child, link);
        next.push(link.child);
      }
    }
    level = next.sort();
  }
  for (const t of names) {
    if (via.has(t) && t in NO_ACCOUNT) {
      throw new Error(`core.${t} is named in NO_ACCOUNT (server/src/ops/backup.ts) but its foreign keys reach core.accounts: say whether it is an account's, and the backup goes on.`);
    }
    if (!via.has(t) && !(t in NOT_BACKED_UP) && !(t in NO_ACCOUNT)) {
      throw new Error(`core.${t} reaches core.accounts by no foreign key and is not named in NOT_BACKED_UP or NO_ACCOUNT (server/src/ops/backup.ts), so a backup can't tell whose rows it holds and stops.`);
    }
  }
  for (const l of allLinks) {
    if (l.parent_schema !== 'core' && via.has(l.child)) throw new Error(`core.${l.child} refers to ${l.parent_schema}.${l.parent}, outside core, so a backup can't carry it and stops.`);
  }
  for (const link of links) {
    if (via.has(link.child) && link.parent in NOT_BACKED_UP) {
      throw new Error(`core.${link.child} refers to core.${link.parent}, which a backup leaves out, so its rows could not be restored and the backup stops.`);
    }
  }
  const mine = links.filter((l) => via.has(l.child) && via.has(l.parent));

  const whereOf = new Map<string, string>();
  const conditionOf = (t: string): string => {
    const known = whereOf.get(t);
    if (known) return known;
    const link = via.get(t)!;
    let where: string;
    if (link === null) where = '"id" = $1';
    else if (link.parent === 'accounts' && link.refs.length === 1 && link.refs[0] === 'id') where = `${quoteIdent(link.columns[0]!)} = $1`;
    else {
      const list = (cols: string[]) => (cols.length === 1 ? quoteIdent(cols[0]!) : `(${cols.map(quoteIdent).join(', ')})`);
      where = `${list(link.columns)} in (select ${link.refs.map(quoteIdent).join(', ')} from ${coreName(link.parent)} where ${conditionOf(link.parent)})`;
    }
    whereOf.set(t, where);
    return where;
  };

  // Rings: a key inside a strongly connected set of tables that can wait is set later; any other ring stops it.
  const ring = ringsOf([...via.keys()], mine);
  const later = mine.filter((l) => ring.get(l.child) === ring.get(l.parent) && l.canWait);
  const held = mine.filter((l) => !later.includes(l));
  const placed: string[] = [];
  const waiting = new Set(via.keys());
  while (waiting.size > 0) {
    const ready = [...waiting].filter((t) => held.every((l) => l.child !== t || (l.parent !== t && !waiting.has(l.parent)))).sort();
    if (ready.length === 0) {
      throw new Error(`The tables ${[...waiting].sort().map((t) => `core.${t}`).join(', ')} refer to each other in a ring no foreign key "on delete set null" breaks, so their rows can't be put back in any order and the backup stops.`);
    }
    placed.push(ready[0]!);
    waiting.delete(ready[0]!);
  }

  const laterColumns = later.flatMap((l) => l.columns.map((column) => ({ table: l.child, column })))
    .filter((x, i, all) => all.findIndex((y) => y.table === x.table && y.column === x.column) === i);
  for (const { table } of laterColumns) {
    if (!keys.get(table)?.length) throw new Error(`core.${table} has no primary key, so the column set after its rows go in can't be found again; the backup stops.`);
  }
  return {
    tables: placed.map((table) => {
      const own = columns.filter((c) => c.t === table);
      return {
        table,
        where: conditionOf(table),
        columns: own.filter((c) => !c.generated).map((c) => c.c),
        key: keys.get(table) ?? [],
        sequenced: own.filter((c) => c.sequenced).map((c) => c.c),
        identity: own.some((c) => c.identity),
      };
    }),
    later: laterColumns,
    links: mine,
  };
}

/** Which tables are in a ring with which: each table's strongly connected set, by a number. */
function ringsOf(tables: string[], links: CoreLink[]): Map<string, number> {
  const out = new Map<string, number>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  let counter = 0;
  const visit = (t: string) => {
    index.set(t, counter);
    low.set(t, counter);
    counter += 1;
    stack.push(t);
    for (const l of links.filter((x) => x.child === t)) {
      if (!index.has(l.parent)) {
        visit(l.parent);
        low.set(t, Math.min(low.get(t)!, low.get(l.parent)!));
      } else if (stack.includes(l.parent)) {
        low.set(t, Math.min(low.get(t)!, index.get(l.parent)!));
      }
    }
    if (low.get(t) === index.get(t)) {
      let member: string;
      do {
        member = stack.pop()!;
        out.set(member, index.get(t)!);
      } while (member !== t);
    }
  };
  for (const t of tables) if (!index.has(t)) visit(t);
  return out;
}

/** The tables of `core` an account's rows are in, parents before children, each with the condition that picks one account's rows; found from the catalog's foreign keys. */
export async function accountTables(q: Queryable): Promise<{ tables: { table: string; where: string }[]; later: { table: string; column: string }[] }> {
  const layout = await accountLayout(q);
  return { tables: layout.tables.map(({ table, where }) => ({ table, where })), later: layout.later };
}

const STAMP_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/;
const PARTIAL_RE = /^\.(\d{8}T\d{9}Z)\.partial-[0-9a-f]+$/;

/** A backup folder's name: its moment in UTC, to the millisecond, in an order that sorts as time does. */
function stampOf(at: Date): string {
  return at.toISOString().replace(/[-:.]/g, '');
}
function timeOfStamp(stamp: string): number | null {
  const m = STAMP_RE.exec(stamp);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, +m[7]!) : null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The sha256 of a file's bytes, as hex. */
export async function sumOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** Copies a file and answers the sha256 of what was copied. */
async function copySummed(from: string, to: string): Promise<string> {
  const hash = createHash('sha256');
  const summing = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(createReadStream(from), summing, createWriteStream(to, { flags: 'wx' }));
  return hash.digest('hex');
}

interface BackupOptions { pool: Pool; databaseUrl: string; filesDir: string; accountId: string; outDir: string; now?: () => Date }

/** Flushes a file or a folder to the disk. A folder cannot be opened for it on every system: that is not a failure. */
async function syncPath(path: string): Promise<void> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (err) {
    if (['EISDIR', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) return;
    throw err;
  }
  try {
    await handle.sync();
  } catch (err) {
    if (!['EINVAL', 'EPERM', 'EISDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
  } finally {
    await handle.close();
  }
}

/** Flushes every file under `dir` and then every folder, `dir` last. */
async function syncTree(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await syncTree(join(dir, entry.name));
    else await syncPath(join(dir, entry.name));
  }
  await syncPath(dir);
}

/**
 * Writes one account's backup into `<outDir>/<account id>/<stamp>/` and answers that folder and its manifest.
 *
 * It is of one moment, however the account is being written meanwhile: one read-only `repeatable read` transaction
 * takes an access share lock on each of the account's record tables (so none is dropped or altered under it), then
 * fixes its snapshot and exports it; the rows of `core` are read in that transaction and `pg_dump --snapshot` reads
 * the account's schema in the very same snapshot, before the transaction ends. A file's bytes never change once
 * written, so the files of the rows read are copied after it. The folder is written under a hidden name and given its
 * stamp only when whole, its manifest last: a backup cut off half way never looks like one.
 */
export async function backupAccount(o: BackupOptions): Promise<{ dir: string; manifest: BackupManifest }> {
  if (!isUuid(o.accountId)) throw new Error(`${JSON.stringify(o.accountId)} is not an account id.`);
  const accountId = o.accountId.toLowerCase();
  const at = (o.now ?? (() => new Date()))();
  const stamp = stampOf(at);
  const accountDir = join(o.outDir, accountId);
  const dir = join(accountDir, stamp);
  if (await exists(dir)) throw new Error(`There is a backup of that account at that moment already: ${dir}`);
  const partial = join(accountDir, `.${stamp}.partial-${randomBytes(4).toString('hex')}`);
  await mkdir(join(partial, 'files'), { recursive: true });
  try {
    const manifest = await writeBackup(o, accountId, at, partial);
    // On the disk before the backup is reported made: a delete that follows must not outlive a backup a power cut loses.
    await syncTree(partial);
    await rename(partial, dir);
    await syncPath(accountDir);
    // The folder that holds the account's folder gains an entry when this is the account's first backup.
    await syncPath(o.outDir);
    return { dir, manifest };
  } catch (err) {
    await rm(partial, { recursive: true, force: true });
    throw err;
  }
}

/** A backup that could not be restored is no backup: what was written is read back as a restore reads it, or the backup fails. */
async function readBack(path: string, tables: { table: string; rows: number }[]): Promise<void> {
  let lines: CoreLine[];
  try {
    lines = readCoreLines(await readFile(path, 'utf8'));
  } catch (err) {
    throw new Error(`The backup can't read back what it wrote (${(err as Error).message}), so it is not kept.`);
  }
  const written = tables.map((t) => `${t.table} ${t.rows}`).join(', ');
  const read = tables.map((t) => `${t.table} ${lines.filter((l) => l.table === t.table).length}`).join(', ');
  if (lines.length !== tables.reduce((n, t) => n + t.rows, 0) || read !== written) {
    throw new Error(`The backup can't read back what it wrote (it wrote ${written}; it read ${read}), so it is not kept.`);
  }
}

async function writeBackup(o: BackupOptions, accountId: string, at: Date, into: string): Promise<BackupManifest> {
  const schema = schemaName(accountId);
  const sha256: Record<string, string> = {};
  const client = await o.pool.connect();
  let inTransaction = false;
  let fileRows: { id: string; has_thumb: boolean }[];
  let accountName: string;
  let migrations: string[];
  const tables: { table: string; rows: number }[] = [];
  try {
    // Listed before the transaction, so their locks can be taken before its snapshot. A table dropped in between makes
    // the lock fail and the backup with it (the next night's is whole); one made in between is not locked here, and
    // pg_dump locks it itself.
    const recordTables = (await client.query<{ t: string }>(
      `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relkind in ('r', 'p') order by 1`, [schema])).rows.map((r) => r.t);
    await client.query('begin isolation level repeatable read read only');
    inTransaction = true;
    // Neither statement takes the snapshot: the locks are held before the moment is fixed.
    await client.query("set local lock_timeout = '60s'");
    if (recordTables.length > 0) {
      await client.query(`lock table ${recordTables.map((t) => `${quoteIdent(schema)}.${ident(t, `The table ${schema}.`)}`).join(', ')} in access share mode`);
    }
    const snapshot = (await client.query<{ id: string }>('select pg_export_snapshot() as id')).rows[0]!.id;

    const account = (await client.query<{ name: string }>('select name from core.accounts where id = $1', [accountId])).rows[0];
    if (!account) throw new Error(`There is no account ${accountId} in this database.`);
    accountName = account.name;
    const hasSchema = (await client.query('select 1 from pg_namespace where nspname = $1', [schema])).rowCount;
    if (!hasSchema) throw new Error(`The records of account ${accountId} are missing from this database (there is no ${schema}).`);
    migrations = (await client.query<{ name: string }>('select name from public.schema_migrations order by name')).rows.map((r) => r.name);
    const layout = await accountLayout(client);

    const hash = createHash('sha256');
    const out = await open(join(into, 'core.jsonl'), 'wx');
    try {
      for (const t of layout.tables) {
        const order = t.key.length > 0 ? ` order by ${t.key.map(quoteIdent).join(', ')}` : '';
        const rows = (await client.query<{ r: string }>(`select row_to_json(x)::text as r from ${coreName(t.table)} x where ${t.where}${order}`, [accountId])).rows;
        let text = '';
        for (const { r } of rows) text += `{"t":${JSON.stringify(t.table)},"r":${r}}\n`;
        hash.update(text);
        await out.write(text);
        tables.push({ table: t.table, rows: rows.length });
      }
    } finally {
      await out.close();
    }
    sha256['core.jsonl'] = hash.digest('hex');
    await readBack(join(into, 'core.jsonl'), tables);
    fileRows = (await client.query<{ id: string; has_thumb: boolean }>('select id, has_thumb from core.files where account_id = $1 order by id', [accountId])).rows;

    // pg_dump takes its own locks too. Were a design change to queue for one of these tables, it would wait on this
    // transaction's lock and pg_dump would queue behind it: a wait Postgres cannot see as a deadlock, ended here.
    // Its text is UTF-8 whatever the environment's PGCLIENTENCODING says: a restore reads nothing else.
    await pgTool('pg_dump', ['--format=custom', '--encoding=UTF8', '--no-owner', '--no-privileges', '--lock-wait-timeout=60s', `--snapshot=${snapshot}`, `--schema=${schema}`],
      o.databaseUrl, { stdout: createWriteStream(join(into, 'schema.dump'), { flags: 'wx' }) });
    await client.query('commit');
    inTransaction = false;
  } finally {
    if (inTransaction) await client.query('rollback').catch(() => undefined);
    client.release();
  }
  sha256['schema.dump'] = await sumOf(join(into, 'schema.dump'));

  const missing: string[] = [];
  let files = 0;
  for (const row of fileRows) {
    const id = row.id.toLowerCase();
    const parts: [string, string][] = [[id, fileKey(accountId, id)]];
    if (row.has_thumb) parts.push([`${id}.thumb`, thumbKey(accountId, id)]);
    for (const [name, key] of parts) {
      try {
        sha256[`files/${name}`] = await copySummed(join(o.filesDir, key), join(into, 'files', name));
        if (name === id) files += 1;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        await rm(join(into, 'files', name), { force: true });
        missing.push(name);
      }
    }
  }

  const manifest: BackupManifest = { format: 1, accountId, accountName, madeAt: at.toISOString(), migrations, tables, files, missing, sha256 };
  await writeFile(join(into, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  return manifest;
}

/**
 * Backs up every account, each into its own folder, and removes an account's folders older than `keepDays` (14 unless
 * given), but never its newest, so an account whose backups have been failing, or that has been deleted, keeps its last
 * one. Answers how many were made and which failed; a failure does not stop the others. `log` is told one line a table
 * and each failure.
 */
export async function backupAll(o: { pool: Pool; databaseUrl: string; filesDir: string; outDir: string; keepDays?: number; now?: () => Date; log?: (line: string) => void }): Promise<{ made: number; failed: string[] }> {
  const keepDays = o.keepDays ?? 14;
  if (!Number.isInteger(keepDays) || keepDays < 1) throw new Error('keepDays must be a whole number of days, 1 or more');
  const now = o.now ?? (() => new Date());
  await mkdir(o.outDir, { recursive: true });
  const ids = (await o.pool.query<{ id: string }>('select id from core.accounts order by id')).rows.map((r) => r.id);
  let made = 0;
  const failed: string[] = [];
  for (const accountId of ids) {
    try {
      const { manifest } = await backupAccount({ pool: o.pool, databaseUrl: o.databaseUrl, filesDir: o.filesDir, accountId, outDir: o.outDir, now });
      for (const line of linesOf(manifest)) o.log?.(line);
      made += 1;
    } catch (err) {
      failed.push(accountId);
      o.log?.(`${accountId}  the backup failed: ${(err as Error).message}`);
    }
  }
  await removeOld(o.outDir, now().getTime() - keepDays * 86_400_000);
  return { made, failed };
}

/** A line of `core.jsonl`: its place (from 1), its table, the row's JSON as it was written, and the row read from it. */
export interface CoreLine { n: number; table: string; raw: string; row: Record<string, unknown> }

/** A line of `core.jsonl` that can't be read, with its number. */
export class UnreadableLine extends Error {
  constructor(readonly line: number) {
    super(`line ${line} of core.jsonl can't be read`);
  }
}

const TABLE_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const LINE_HEAD = '{"t":"';

/**
 * Reads `core.jsonl`, as both the restore and the backup itself (reading back what it wrote) do. Lines are split at
 * line feeds only: a row's JSON can hold any other character raw, U+2028 and U+2029 among them, and nothing here reads
 * it with a pattern whose `.` would stop at one. Each line must be exactly `{"t":"<table>","r":<row object>}`.
 */
export function readCoreLines(text: string): CoreLine[] {
  const out: CoreLine[] = [];
  const all = text.split('\n');
  if (all.at(-1) === '') all.pop();
  for (const [i, line] of all.entries()) {
    const end = line.indexOf('"', LINE_HEAD.length);
    const table = line.startsWith(LINE_HEAD) && end > 0 ? line.slice(LINE_HEAD.length, end) : '';
    const rest = line.slice(end + 1);
    if (!TABLE_NAME_RE.test(table) || !rest.startsWith(',"r":{') || !line.endsWith('}')) throw new UnreadableLine(i + 1);
    const raw = rest.slice(5, -1);
    let whole: unknown;
    let row: unknown;
    try {
      whole = JSON.parse(line);
      row = JSON.parse(raw);
    } catch {
      throw new UnreadableLine(i + 1);
    }
    const keys = typeof whole === 'object' && whole !== null ? Object.keys(whole) : [];
    if (keys.join() !== 't,r' || (whole as { t: unknown }).t !== table || typeof row !== 'object' || row === null || Array.isArray(row)) {
      throw new UnreadableLine(i + 1);
    }
    out.push({ n: out.length + 1, table, raw, row: row as Record<string, unknown> });
  }
  return out;
}

/** One line a table, and one a missing file, as the commands print them. */
export function linesOf(m: BackupManifest): string[] {
  return [
    ...m.tables.map((t) => `${m.accountId}  core.${t.table}  ${t.rows}`),
    `${m.accountId}  files  ${m.files}`,
    ...m.missing.map((name) => `${m.accountId}  missing file  ${name}`),
  ];
}

async function removeOld(outDir: string, before: number): Promise<void> {
  for (const account of await readdir(outDir, { withFileTypes: true })) {
    if (!account.isDirectory() || !isUuid(account.name)) continue;
    const folder = join(outDir, account.name);
    const names = await readdir(folder);
    const whole = names.filter((n) => timeOfStamp(n) !== null).sort();
    const newest = whole.at(-1);
    for (const name of whole) {
      if (name !== newest && timeOfStamp(name)! < before) await rm(join(folder, name), { recursive: true, force: true });
    }
    for (const name of names) {
      const m = PARTIAL_RE.exec(name);
      if (m && timeOfStamp(m[1]!)! < before) await rm(join(folder, name), { recursive: true, force: true });
    }
  }
}

/** Reads `--name value` and `--flag` arguments; anything else is a mistake. */
export function readArgs(argv: string[], known: Record<string, 'flag' | 'value'>): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i]!.replace(/^--/, '');
    const kind = argv[i]!.startsWith('--') ? known[name] : undefined;
    if (!kind || out.has(name)) throw new Error(`${argv[i]} is not something this command takes`);
    if (kind === 'flag') out.set(name, true);
    else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argv[i]} needs a value`);
      out.set(name, value);
      i += 1;
    }
  }
  return out;
}

/** A path as the person typed it: from the folder they ran npm in, not the server's own. */
export const typedPath = (path: string): string => resolve(process.env.INIT_CWD ?? process.cwd(), path);

export const isProgram = (moduleUrl: string): boolean =>
  process.argv[1] !== undefined && moduleUrl === pathToFileURL(resolve(process.argv[1])).href;

const BACKUP_USAGE = 'Usage: npm run backup -- --account <id> --out <dir>\n       npm run backup -- --all --out <dir> [--keep-days 14]';

async function backupCommand(argv: string[]): Promise<number> {
  let args: Map<string, string | true>;
  try {
    args = readArgs(argv, { account: 'value', all: 'flag', out: 'value', 'keep-days': 'value' });
    if (typeof args.get('out') !== 'string' || args.has('account') === args.has('all') || (args.has('keep-days') && !args.has('all'))) throw new Error('');
  } catch (err) {
    console.error([(err as Error).message, BACKUP_USAGE].filter(Boolean).join('\n'));
    return 1;
  }
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    console.error(`No backup was made: ${(err as Error).message}`);
    return 1;
  }
  const outDir = typedPath(args.get('out') as string);
  const pool = createPool(config.databaseUrl);
  try {
    if (args.has('all')) {
      const raw = args.get('keep-days');
      const keepDays = typeof raw === 'string' ? (/^\d+$/.test(raw) ? Number(raw) : NaN) : undefined;
      const { made, failed } = await backupAll({ pool, databaseUrl: config.databaseUrl, filesDir: config.filesDir, outDir, ...(keepDays === undefined ? {} : { keepDays }), log: (line) => console.log(line) });
      console.log(`Made ${made} ${made === 1 ? 'backup' : 'backups'} in ${outDir}; ${failed.length === 0 ? 'none failed' : `${failed.length} failed: ${failed.join(', ')}`}.`);
      return failed.length === 0 ? 0 : 1;
    }
    const { dir, manifest } = await backupAccount({ pool, databaseUrl: config.databaseUrl, filesDir: config.filesDir, accountId: args.get('account') as string, outDir });
    for (const line of linesOf(manifest)) console.log(line);
    console.log(`Backed up ${JSON.stringify(manifest.accountName)} (${manifest.accountId}) to ${dir}.`);
    return 0;
  } catch (err) {
    console.error(`No backup was made: ${(err as Error).message}`);
    return 1;
  } finally {
    await pool.end();
  }
}

if (isProgram(import.meta.url)) process.exitCode = await backupCommand(process.argv.slice(2));
