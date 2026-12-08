import { resolve } from 'node:path';
import type { PlanId } from '@shortline/shared/plans';
import { smtpOptions } from './mail/smtp.js';

/** Stripe's settings: the secret API key, the webhook endpoint's signing secret (`whsec_…`) and the price of each plan. */
export interface StripeConfig { secretKey: string; webhookSecret: string; prices: Record<PlanId, string> }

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
  /** Where mail is handed over (SMTP_URL): `smtp://user:password@host:587` starts in the clear and must be upgraded with STARTTLS; `smtps://user:password@host:465` is TLS from its first byte. Null: mail goes to the log (development). */
  smtpUrl: string | null;
  /** The address every mail is from (MAIL_FROM), such as `hello@example.com`. Required when SMTP_URL is set. */
  mailFrom: string | null;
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
  const smtpUrl = env.SMTP_URL || null;
  const mailFrom = env.MAIL_FROM || null;
  if (smtpUrl !== null) {
    if (mailFrom === null) throw new Error('MAIL_FROM is required when SMTP_URL is set');
    // Read now, so a server never starts with a mail server it cannot reach by its own settings.
    smtpOptions(smtpUrl, mailFrom, publicUrl);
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
    smtpUrl,
    mailFrom,
  };
}
