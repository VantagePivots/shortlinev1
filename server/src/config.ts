import { resolve } from 'node:path';
import { PLAN_IDS, type PlanId } from '@tabulary/shared/plans';
import { smtpOptions } from './mail/smtp.js';

/** Stripe's settings: the secret API key, the webhook endpoint's signing secret (`whsec_…`) and the price of each plan. */
export interface StripeConfig { secretKey: string; webhookSecret: string; prices: Record<PlanId, string> }

export interface Config {
  databaseUrl: string;
  port: number;
  /** The address the server listens on (HOST): this machine only unless given; 0.0.0.0 with TABULARY_DEV=1. */
  host: string;
  publicUrl: string;
  cookieSecure: boolean;
  /** True only when TABULARY_DEV=1. Turns on development-only routes and allows cookies without Secure. */
  devMode: boolean;
  /** The longest one database statement of the app may run, in milliseconds (STATEMENT_TIMEOUT_MS, 15000 when not set). */
  statementTimeoutMs: number;
  /** Where attached files are kept, as an absolute path (FILES_DIR; ./data/files with TABULARY_DEV=1). */
  filesDir: string;
  /** The most bytes of files one account may hold (ACCOUNT_FILE_QUOTA_BYTES, 5 GB when not set). */
  accountFileQuotaBytes: number;
  /** Where mail is handed over (SMTP_URL): `smtp://user:password@host:587` starts in the clear and must be upgraded with STARTTLS; `smtps://user:password@host:465` is TLS from its first byte. Null: mail goes to the log (development). */
  smtpUrl: string | null;
  /** Which payment provider the server uses (PAYMENTS): `stripe` on a real server; `standin` takes no payment and is for development and tests. Required unless TABULARY_DEV=1. */
  payments: 'standin' | 'stripe';
  /** Stripe's settings; null unless `payments` is `stripe`. */
  stripe: StripeConfig | null;
  /** The address every mail is from (MAIL_FROM), such as `hello@example.com`. Required when SMTP_URL is set. */
  mailFrom: string | null;
  /** TRUST_PROXY=1: the server runs behind a reverse proxy, and the visitor's address is read from the proxy's header. */
  trustProxy: boolean;
  /** True only when CLOSED_TESTING=1: a real server that nobody can sign up to may run on the stand-in payments and with mail written to its log. */
  closedTesting: boolean;
  /** The folder of the web app's built files, as an absolute path (WEB_DIR), when this server is to give them itself; null otherwise. */
  webDir: string | null;
}

/** Every variable the server and its commands read, with what it is for: the one list the deployment guide's table and `.env.example` are checked against. */
export const ENV_VARS: readonly { name: string; what: string; secret: boolean }[] = [
  { name: 'DATABASE_URL', what: 'The Postgres connection string, with the database user and its password.', secret: true },
  { name: 'PORT', what: 'The port the server listens on (3000 when not set).', secret: false },
  { name: 'HOST', what: 'The address the server listens on: this machine only (127.0.0.1) when not set, and every address in the container image, whose port is published on this machine only.', secret: false },
  { name: 'PUBLIC_URL', what: 'Where people reach the web app; emailed links and the payment provider\'s return addresses start with it.', secret: false },
  { name: 'TABULARY_DEV', what: 'Set to 1 in development only: turns on the development routes, stand-ins and cookies without Secure.', secret: false },
  { name: 'STATEMENT_TIMEOUT_MS', what: 'The longest one database statement may run, in milliseconds (15000 when not set).', secret: false },
  { name: 'FILES_DIR', what: 'The folder where attached files are kept; it is backed up together with the database.', secret: false },
  { name: 'ACCOUNT_FILE_QUOTA_BYTES', what: 'The most bytes of files one account may hold (5 GB when not set).', secret: false },
  { name: 'SMTP_URL', what: 'Where mail is handed over, such as smtp://user:password@host:587; without it mail only goes to the log.', secret: true },
  { name: 'MAIL_FROM', what: 'The address every mail is from; required when SMTP_URL is set.', secret: false },
  { name: 'PAYMENTS', what: 'Which payment provider is used: stripe on a real server, standin (no payment taken) in development.', secret: false },
  { name: 'STRIPE_SECRET_KEY', what: 'Stripe\'s secret API key; required with PAYMENTS=stripe.', secret: true },
  { name: 'STRIPE_WEBHOOK_SECRET', what: 'The signing secret of Stripe\'s webhook endpoint (starts whsec_); required with PAYMENTS=stripe.', secret: true },
  ...PLAN_IDS.map((id) => ({ name: `STRIPE_PRICE_${id.toUpperCase()}`, what: `The id of the Stripe price of the ${id} plan; required with PAYMENTS=stripe.`, secret: false })),
  { name: 'TRUST_PROXY', what: 'Set to 1 when the server runs behind a reverse proxy, so the visitor\'s address is read from the proxy\'s header.', secret: false },
  { name: 'WEB_DIR', what: 'The folder of the built web app (web/dist). When set, the server gives the app\'s pages and files itself, for a host with no proxy in front that serves them; the container image\'s compose file sets it.', secret: false },
  { name: 'CLOSED_TESTING', what: 'Set to 1 on a server that only the people given accounts by hand use: payments may be the stand-in and mail may go only to the log, and the server refuses to start once sign-up would be open.', secret: false },
  { name: 'PG_BIN', what: 'The folder where pg_dump, pg_restore and psql are, when they are not on the path.', secret: false },
];

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 120000;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_ACCOUNT_FILE_QUOTA_BYTES = 5 * 1024 ** 3;

/** Stripe's secret key, webhook secret and the price of each plan, each named in the error when missing. A plan added to `PLANS` needs its variable and no code. */
function stripeConfig(env: NodeJS.ProcessEnv): StripeConfig {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required when PAYMENTS=stripe`);
    return value;
  };
  const secretKey = need('STRIPE_SECRET_KEY');
  const webhookSecret = need('STRIPE_WEBHOOK_SECRET');
  const prices = Object.fromEntries(PLAN_IDS.map((id) => [id, need(`STRIPE_PRICE_${id.toUpperCase()}`)])) as Record<PlanId, string>;
  if (!webhookSecret.startsWith('whsec_')) throw new Error('STRIPE_WEBHOOK_SECRET must start with whsec_');
  if (new Set(Object.values(prices)).size !== PLAN_IDS.length) throw new Error('Two plans have the same price');
  return { secretKey, webhookSecret, prices };
}

/**
 * Where people reach the app, as every link is built on it: `https://host` with no closing slash, so a link never reads
 * `//verify`. An address with a path, a query, a fragment or a sign-in part is refused, as is one that is not http or https.
 */
function publicUrlOf(raw: string): string {
  const refuse = () => new Error('PUBLIC_URL must be an address such as https://tabulary.example.com, with no path after it');
  let url: URL;
  try { url = new URL(raw); } catch { throw refuse(); }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.pathname !== '/' || url.search !== '' || url.hash !== ''
    || url.username !== '' || url.password !== '' || /[?#]/.test(raw)) throw refuse();
  return url.origin;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const port = env.PORT ? Number(env.PORT) : 3000;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid port number');
  const devMode = env.TABULARY_DEV === '1';
  // Emailed links are built from this, so a real server must say where it is reached.
  const rawPublicUrl = env.PUBLIC_URL || (devMode ? 'http://localhost:5173' : undefined);
  if (!rawPublicUrl) throw new Error('PUBLIC_URL is required unless TABULARY_DEV=1');
  const publicUrl = publicUrlOf(rawPublicUrl);
  const rawTimeout = env.STATEMENT_TIMEOUT_MS;
  const statementTimeoutMs = rawTimeout ? (/^\d+$/.test(rawTimeout) ? Number(rawTimeout) : NaN) : DEFAULT_TIMEOUT_MS;
  if (!(statementTimeoutMs >= MIN_TIMEOUT_MS && statementTimeoutMs <= MAX_TIMEOUT_MS)) {
    throw new Error(`STATEMENT_TIMEOUT_MS must be a whole number of milliseconds from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`);
  }
  // A real server must say where files are kept: they are backed up together with the database.
  const rawFilesDir = env.FILES_DIR || (devMode ? './data/files' : undefined);
  if (!rawFilesDir) throw new Error('FILES_DIR is required unless TABULARY_DEV=1');
  const rawPayments = env.PAYMENTS || (devMode ? 'standin' : undefined);
  if (!rawPayments) throw new Error('PAYMENTS is required unless TABULARY_DEV=1');
  if (rawPayments !== 'standin' && rawPayments !== 'stripe') throw new Error('PAYMENTS must be standin or stripe');
  const payments: 'standin' | 'stripe' = rawPayments;
  const stripe = payments === 'stripe' ? stripeConfig(env) : null;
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
    host: env.HOST || (devMode ? '0.0.0.0' : '127.0.0.1'),
    publicUrl,
    cookieSecure: !devMode,
    devMode,
    statementTimeoutMs,
    filesDir: resolve(rawFilesDir),
    accountFileQuotaBytes,
    payments,
    stripe,
    smtpUrl,
    mailFrom,
    trustProxy: env.TRUST_PROXY === '1',
    closedTesting: env.CLOSED_TESTING === '1',
    webDir: env.WEB_DIR ? resolve(env.WEB_DIR) : null,
  };
}
