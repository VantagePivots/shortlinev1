// Running PostgreSQL's own tools (pg_dump, pg_restore, psql) for the backup and the restore. The database password goes
// to them in PGPASSWORD only: never on a command line, where anyone on the host can read it, and never in an error.

import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';

export type PgToolName = 'pg_dump' | 'pg_restore' | 'psql';

/** What a tool may say on its standard error before the rest is dropped; an error names the end of it. */
const MAX_STDERR = 64 * 1024;

/**
 * A database URL split for the tools: the URL with no password in it (as `--dbname`), and the password (for
 * PGPASSWORD), from the URL's user part or its `password` setting. The URL itself is never put in an error.
 */
export function connectionFor(databaseUrl: string): { url: string; password: string | null } {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('The database URL could not be read');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') throw new Error('The database URL could not be read');
  const inUser = url.password === '' ? null : decodeURIComponent(url.password);
  const inQuery = url.searchParams.get('password');
  url.password = '';
  url.searchParams.delete('password');
  return { url: url.toString(), password: inUser ?? inQuery };
}

/** Where a tool is run from: PG_BIN when it is set, else the first folder of PATH that has it; null when neither has it. */
async function findTool(name: PgToolName): Promise<string | null> {
  const folders = process.env.PG_BIN ? [process.env.PG_BIN] : (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const folder of folders) {
    const path = join(folder, name);
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      // not here
    }
  }
  return null;
}

interface Command { file: string; args: string[] }

/**
 * How a tool is started: from PG_BIN or the path; or, in development only (TABULARY_DEV=1) and when neither has it,
 * inside the Docker Compose database's own container, where it reaches the database at the container's own port and
 * PGPASSWORD is handed over by name. Everything goes in and out over standard input and output, so the container
 * needs none of this machine's folders.
 */
async function commandFor(name: PgToolName): Promise<(args: string[]) => Command> {
  const local = await findTool(name);
  if (local) return (args) => ({ file: local, args });
  if (process.env.TABULARY_DEV === '1') {
    return (args) => ({ file: 'docker', args: ['compose', 'exec', '-T', '-e', 'PGPASSWORD', '-e', 'PGCLIENTENCODING', 'db', name, ...args] });
  }
  throw new Error(process.env.PG_BIN
    ? `${name} is not in PG_BIN (${process.env.PG_BIN}). Install the PostgreSQL client tools there, or set PG_BIN to the folder that holds them.`
    : `${name} was not found. Install the PostgreSQL client tools, or set PG_BIN to the folder that holds them.`);
}

/** The URL a tool started in the Compose container connects with: the same user and database, at the container's own port. */
function inContainer(url: string): string {
  const u = new URL(url);
  u.hostname = 'localhost';
  u.port = '5432';
  return u.toString();
}

/** Runs a command; resolves with nothing when it exits 0, rejects with what it said on standard error otherwise. */
/** What a tool reads and writes, and settings of its environment to add to this process's own. */
export interface ToolIo { stdin?: Readable; stdout?: Writable; env?: Record<string, string> }

async function run(command: Command, name: string, password: string | null, io: ToolIo): Promise<void> {
  const env = { ...process.env, ...io.env };
  if (password !== null) env.PGPASSWORD = password;
  const child = spawn(command.file, command.args, {
    env,
    stdio: [io.stdin ? 'pipe' : 'ignore', io.stdout ? 'pipe' : 'ignore', 'pipe'],
  });
  let said = '';
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (chunk: string) => {
    said = (said + chunk).slice(-MAX_STDERR);
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  // A tool that stops early closes its input: that is reported by its exit, not by the broken pipe.
  const feeding = io.stdin ? pipeline(io.stdin, child.stdin!).catch((err: unknown) => err) : Promise.resolve(null);
  const draining = io.stdout ? pipeline(child.stdout!, io.stdout).catch((err: unknown) => err) : Promise.resolve(null);
  let ended: { code: number | null; signal: NodeJS.Signals | null };
  try {
    ended = await exited;
  } catch (err) {
    io.stdin?.destroy();
    throw new Error(`${name} could not be started: ${(err as Error).message}`);
  }
  const [fed, drained] = await Promise.all([feeding, draining]);
  if (ended.code !== 0) {
    const words = redact(said.trim(), password) || (ended.signal ? `stopped by ${ended.signal}` : `exit code ${ended.code}`);
    throw new Error(`${name} failed: ${words}`);
  }
  if (drained) throw new Error(`${name}'s output could not be written: ${(drained as Error).message}`);
  // A tool that exited 0 took all the input it wanted: closing its end before the last bytes were handed over is not a failure.
  if (fed && !PIPE_CLOSED.has((fed as NodeJS.ErrnoException).code ?? '')) throw new Error(`${name}'s input could not be read: ${(fed as Error).message}`);
}

/** What a pipe says when the reader at its far end has closed it. */
const PIPE_CLOSED = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'EPIPE']);

export function redact(text: string, password: string | null): string {
  if (!password) return text;
  return [password, encodeURIComponent(password)].reduce((t, p) => t.split(p).join('[password]'), text);
}

/** The major version of the PostgreSQL server at the URL. */
async function serverMajor(databaseUrl: string): Promise<number> {
  const client = new pg.Client({ connectionString: databaseUrl });
  client.on('error', () => undefined);
  await client.connect();
  try {
    const { rows } = await client.query<{ v: string }>("select current_setting('server_version_num') as v");
    return Math.floor(Number(rows[0]!.v) / 10000);
  } finally {
    await client.end();
  }
}

/**
 * The first release of each major version whose pg_restore wraps the statements it writes in `\restrict` and
 * `\unrestrict`, and whose psql obeys them (the releases of August 2025): before them, a line of a backup's statements
 * that begins with a backslash would run as psql's own command. From 18 on every release has it.
 */
export const RESTRICT_SINCE: Readonly<Record<number, number>> = { 13: 22, 14: 19, 15: 14, 16: 10, 17: 6 };

/** Why a pg_restore or psql of this version must not restore a backup; null when it may. */
export function tooOldToRestore(name: PgToolName, major: number, minor: number): string | null {
  if (name === 'pg_dump' || major >= 18) return null;
  const since = RESTRICT_SINCE[major];
  if (since !== undefined && minor >= since) return null;
  const why = since === undefined ? '' : `: ${major}.${since} is the first that keeps a backup's statements from running as psql's own commands`;
  return `${name} ${major}.${minor} is too old to restore a backup safely${why}. Install the newest PostgreSQL ${major} client tools.`;
}

const VERB: Record<PgToolName, string> = { pg_dump: 'back up', pg_restore: 'restore into', psql: 'restore into' };

/**
 * Runs `pg_dump`, `pg_restore` or `psql` with `args`: from `PG_BIN` when it is set, else from the path; in development
 * (TABULARY_DEV=1), when neither has it, inside the Docker Compose database's own container. `pg_dump` and `psql` are
 * given the database as `--dbname` with no password in it; `pg_restore` here only turns an archive into statements and
 * connects to nothing. The tool's major version must be the server's or newer. The password is in PGPASSWORD only.
 */
export async function pgTool(name: PgToolName, args: string[], databaseUrl: string, io: ToolIo = {}): Promise<void> {
  const { url, password } = connectionFor(databaseUrl);
  const commandOf = await commandFor(name);
  const docker = commandOf([]).file === 'docker';
  const toolUrl = docker ? inContainer(url) : url;

  const version = new PassThroughText();
  await run(commandOf(['--version']), name, password, { stdout: version });
  const found = /\(PostgreSQL\) (\d+)(?:\.(\d+))?/.exec(version.text);
  const toolMajor = Number(found?.[1]);
  const toolMinor = Number(found?.[2] ?? 0);
  const server = await serverMajor(databaseUrl);
  if (!(toolMajor >= server)) {
    throw new Error(`${name} ${Number.isFinite(toolMajor) ? toolMajor : '(unknown version)'} can't ${VERB[name]} a PostgreSQL ${server} database. Install the PostgreSQL ${server} client tools.`);
  }
  const tooOld = tooOldToRestore(name, toolMajor, toolMinor);
  if (tooOld) throw new Error(tooOld);
  const connect = name === 'pg_restore' ? [] : [`--dbname=${toolUrl}`];
  await run(commandOf([...connect, ...args]), name, password, io);
}

/** A stream that keeps what is written to it as text. */
class PassThroughText extends Writable {
  text = '';
  override _write(chunk: Buffer, _enc: BufferEncoding, done: (err?: Error | null) => void): void {
    this.text += chunk.toString('utf8');
    done();
  }
}
