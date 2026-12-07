import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const DEFAULT_ADMIN_URL = 'postgres://shortline:shortline@localhost:5432/shortline';
const DEFAULT_DATABASE = 'shortline_e2e';

/** A port from the environment, or `fallback` when it is not set. */
function portOf(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  const port = Number(raw);
  if (!/^\d{1,5}$/.test(raw) || port < 1 || port > 65535) throw new Error(`${name} must be a port number`);
  return port;
}

/**
 * The ports the browser tests start the API and the web app on: `E2E_API_PORT` (3000) and `E2E_WEB_PORT` (5173), so two
 * runs on one machine can each have their own.
 */
export function e2ePorts(env: NodeJS.ProcessEnv = process.env): { api: number; web: number } {
  return { api: portOf(env.E2E_API_PORT, 3000, 'E2E_API_PORT'), web: portOf(env.E2E_WEB_PORT, 5173, 'E2E_WEB_PORT') };
}

/**
 * The server the e2e database lives on, and the database's own name (`E2E_DATABASE`, `shortline_e2e` when not set) and
 * URL. The name starts with `shortline_e2e`, so no other database can be named, and is a plain lower-case identifier,
 * since it is written into the statements that drop and create it. Any other name is refused before anything is dropped.
 */
export function databaseUrls(env: NodeJS.ProcessEnv = process.env): { admin: string; name: string; url: string } {
  const admin = env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_URL;
  const name = env.E2E_DATABASE || DEFAULT_DATABASE;
  if (!/^shortline_e2e[a-z0-9_]{0,50}$/.test(name)) {
    throw new Error('E2E_DATABASE must start with shortline_e2e and hold only lower-case letters, digits and underscores');
  }
  const url = new URL(admin);
  url.pathname = `/${name}`;
  return { admin, name, url: url.toString() };
}

/**
 * Where the API started for the browser tests keeps attached files: outside the repository, emptied before each run, and
 * named for the run's database when it is not the usual one. Absolute whatever `TMPDIR` holds, so the reset script (run
 * in `e2e/`) and the API (run in `server/`) mean one folder.
 */
export function filesDir(env: NodeJS.ProcessEnv = process.env): string {
  const { name } = databaseUrls(env);
  return resolve(tmpdir(), name === DEFAULT_DATABASE ? 'shortline-e2e-files' : `shortline-e2e-files-${name}`);
}
