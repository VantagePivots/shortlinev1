import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORT_EMAIL, readLegal, type LegalText } from '@tabulary/shared/site';
import type { Config } from './config.js';

/** The two legal texts as read. */
export interface Legal { terms: LegalText; privacy: LegalText }

const LEGAL_DIR = fileURLToPath(new URL('../../shared/legal/', import.meta.url));

/** The two legal texts, read from `shared/legal/` beside the code (or from `dir`). */
export function loadLegal(dir: string = LEGAL_DIR): Legal {
  const read = (name: string) => readLegal(readFileSync(join(dir, name), 'utf8'));
  return { terms: read('terms.txt'), privacy: read('privacy.txt') };
}

/** The development database's password: a real server must not still have it. */
const DEVELOPMENT_PASSWORD = 'tabulary';

/** Whether an address is at a domain that is reserved for examples. */
function isExampleAddress(address: string): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  return domain === 'example.com' || domain === 'example.org' || domain === 'example.net' || domain.endsWith('.example');
}

/** The passwords a database URL gives (in its user part, or as `?password=`), or undefined when the address cannot be read. */
function passwordsOf(databaseUrl: string): string[] | undefined {
  try {
    const url = new URL(databaseUrl);
    return [decodeURIComponent(url.password), ...url.searchParams.getAll('password')].filter((p) => p !== '');
  } catch {
    return undefined;
  }
}

/**
 * Why this configuration must not serve real people, each as one line; none when it may. Never asked in development.
 * No line carries a value of the configuration: only the names of the variables.
 */
export function productionProblems(config: Config, _env: NodeJS.ProcessEnv, legal?: Legal, supportEmail?: string): string[] {
  if (config.devMode) return [];
  const found: string[] = [];
  // Closed testing: only for a server nobody can sign up to, which is what keeps the stand-in payments from strangers.
  const testing = config.closedTesting;
  if (testing && signUpClosedBecause(config, legal ?? loadLegal(), supportEmail).length === 0) {
    found.push('CLOSED_TESTING=1 is only for a server that nobody can sign up to, and sign-up would be open: write the legal text and the support address only when payments and mail are real, and then remove CLOSED_TESTING');
  }
  if (!config.publicUrl.startsWith('https://')) found.push('PUBLIC_URL must start with https://');
  const passwords = passwordsOf(config.databaseUrl);
  if (passwords === undefined) found.push('DATABASE_URL cannot be read as an address');
  else if (passwords.includes(DEVELOPMENT_PASSWORD)) found.push('DATABASE_URL still has the development password');
  if (config.smtpUrl === null && !testing) found.push('SMTP_URL is required: without it mail only goes to the log');
  if (config.mailFrom !== null && isExampleAddress(config.mailFrom)) found.push('MAIL_FROM is an example address');
  if (config.payments === 'standin' && !testing) found.push('PAYMENTS=standin is for development: set PAYMENTS=stripe and its variables');
  if (config.stripe?.secretKey.startsWith('sk_test_')) found.push('STRIPE_SECRET_KEY is a test key');
  if (!config.trustProxy) found.push('TRUST_PROXY must be 1: the server runs behind a reverse proxy, and without it every visitor counts as one');
  return found;
}

/** Why sign-up is closed, each as one line; none when it is open. Always open in development. */
export function signUpClosedBecause(config: Config, legal: Legal, supportEmail: string = SUPPORT_EMAIL): string[] {
  if (config.devMode) return [];
  const found: string[] = [];
  if (legal.terms.toCome) found.push('the terms are still to come');
  if (legal.privacy.toCome) found.push('the privacy notice is still to come');
  if (supportEmail.toLowerCase().endsWith('.example')) found.push('the support address is still the example one');
  return found;
}
