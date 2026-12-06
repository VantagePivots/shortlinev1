import { resolve } from 'node:path';

export interface Config {
  databaseUrl: string;
  port: number;
  publicUrl: string;
  cookieSecure: boolean;
  /** True only when SHORTLINE_DEV=1. Turns on development-only routes and allows cookies without Secure. */
  devMode: boolean;
  /** The longest one database statement of the app may run, in milliseconds (STATEMENT_TIMEOUT_MS, 15000 when not set). */
  statementTimeoutMs: number;
  /** Where attached files are kept, as an absolute path (FILES_DIR; ./data/files with SHORTLINE_DEV=1). */
  filesDir: string;
  /** The most bytes of files one account may hold (ACCOUNT_FILE_QUOTA_BYTES, 5 GB when not set). */
  accountFileQuotaBytes: number;
}

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 120000;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_ACCOUNT_FILE_QUOTA_BYTES = 5 * 1024 ** 3;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const port = env.PORT ? Number(env.PORT) : 3000;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid port number');
  const devMode = env.SHORTLINE_DEV === '1';
  // Emailed links are built from this, so a real server must say where it is reached.
  const publicUrl = env.PUBLIC_URL || (devMode ? 'http://localhost:5173' : undefined);
  if (!publicUrl) throw new Error('PUBLIC_URL is required unless SHORTLINE_DEV=1');
  const rawTimeout = env.STATEMENT_TIMEOUT_MS;
  const statementTimeoutMs = rawTimeout ? (/^\d+$/.test(rawTimeout) ? Number(rawTimeout) : NaN) : DEFAULT_TIMEOUT_MS;
  if (!(statementTimeoutMs >= MIN_TIMEOUT_MS && statementTimeoutMs <= MAX_TIMEOUT_MS)) {
    throw new Error(`STATEMENT_TIMEOUT_MS must be a whole number of milliseconds from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`);
  }
  // A real server must say where files are kept: they are backed up together with the database.
  const rawFilesDir = env.FILES_DIR || (devMode ? './data/files' : undefined);
  if (!rawFilesDir) throw new Error('FILES_DIR is required unless SHORTLINE_DEV=1');
  const rawQuota = env.ACCOUNT_FILE_QUOTA_BYTES;
  const accountFileQuotaBytes = !rawQuota ? DEFAULT_ACCOUNT_FILE_QUOTA_BYTES : (/^\d+$/.test(rawQuota) ? Number(rawQuota) : NaN);
  if (!(Number.isSafeInteger(accountFileQuotaBytes) && accountFileQuotaBytes >= 1)) {
    throw new Error('ACCOUNT_FILE_QUOTA_BYTES must be a whole number of bytes, 1 or more');
  }
  return {
    databaseUrl,
    port,
    publicUrl,
    cookieSecure: !devMode,
    devMode,
    statementTimeoutMs,
    filesDir: resolve(rawFilesDir),
    accountFileQuotaBytes,
  };
}
