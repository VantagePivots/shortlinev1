import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createPool, type Pool } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import { MemoryMailer, type MailMessage } from '../src/mail/mailer.js';
import type { MailWorker } from '../src/mail/queue.js';
import { makeBilling, type Billing } from '../src/billing/start.js';
import { StandinProvider } from '../src/billing/standin.js';
import { receiveEvent } from '../src/billing/service.js';
import { DiskFileStore, type FileStore } from '../src/files/store.js';
import { Outbox } from '../src/automations/outbox.js';
import { Worker } from '../src/automations/worker.js';
import { authorize } from '../src/access/authorize.js';
import { RecordStore } from '../src/records/store.js';
import { ReadGate } from '../src/records/readGate.js';
import { HealthCheck } from '../src/health.js';

const DEFAULT_TEST_DATABASE_URL = 'postgres://shortline:shortline@localhost:5432/shortline';

export interface Harness {
  pool: Pool;
  app: FastifyInstance;
  mailer: MemoryMailer;
  /** The store the app was built with (wrapped by `files` when the options gave it). */
  files: FileStore;
  /** The harness's own files directory, removed when it closes. */
  filesDir: string;
  /** Where the app makes reports' files (`<filesDir>-exports`, made by the first export), removed with the files directory. */
  exportDir: string;
  /** Where the app's record writes queue their automations' runs. */
  outbox: Outbox;
  /** Runs the queued runs when a test calls `drain()`: it is never started, and it logs nothing. */
  worker: Worker;
  /**
   * Sends the queued mail through `mailer` when a test calls `drain()`: it is never started, and it logs nothing. It runs
   * on the database's clock, the one a mail's time is written by, whatever `HarnessOptions.now` is.
   */
  mail: MailWorker;
  /**
   * The billing parts of the process, never started: its payment provider is the stand-in, whose deliveries are only
   * stored, so a test decides when events are applied by calling `billing.drainEvents()`.
   */
  billing: Billing;
  /** The harness's own database, as a URL a connection of its own can use. */
  databaseUrl: string;
  /** The configuration the harness's app was built with. */
  config: Config;
  /** The limit on one account's reads at once that the app was built with. */
  reads: ReadGate;
  /** The health check the app was built with; closing it makes `/api/health` answer 503. */
  health: HealthCheck;
  /** The stand-in payment provider the app was built with (`billing.provider`). */
  provider: StandinProvider;
  /** Sends what is waiting, then answers the newest mail sent to the address; throws `no mail for <email>` when there is none. */
  sentTo(email: string): Promise<MailMessage>;
  signUpVerified(email?: string, accountName?: string): Promise<{ userId: string; accountId: string; cookie: string }>;
  invitedMember(ownerCookie: string, email: string): Promise<{ userId: string; cookie: string }>;
  /**
   * From now on every statement of the pool runs under this time limit in milliseconds, or, given null, under none again.
   * The pool's idle connections are closed, and each new one takes the limit as it starts, so a test builds its data with
   * no limit and puts one only on the statements it tests. A connection a test holds keeps the limit it had. Not for a
   * harness made with `statementTimeoutMs`, whose own limit comes first.
   */
  limitStatements(ms: number | null): Promise<void>;
  /** Closes the app, drops the database and removes the files directory. Closing again does nothing more. */
  close(): Promise<void>;
}

/**
 * pg's pool.end() resolves once every client has been told to disconnect, not
 * when the connections are gone. Dropping the database in that gap lets the
 * server kill a backend that is still saying goodbye, and the client reports it
 * as a 57P01 error. Call this right after creating a pool; the function it
 * returns ends the pool and waits until every connection has closed.
 */
function endWhenClosed(pool: Pool): () => Promise<void> {
  const open = new Set<unknown>();
  let notify: (() => void) | undefined;
  pool.on('connect', (client) => open.add(client));
  pool.on('remove', (client) => {
    open.delete(client);
    if (open.size === 0) notify?.();
  });
  return async () => {
    const closed = new Promise<void>((resolve) => { notify = resolve; });
    await pool.end();
    if (open.size > 0) await closed;
  };
}

async function dropDatabase(adminUrl: string, dbName: string): Promise<void> {
  const admin = createPool(adminUrl);
  const endAdmin = endWhenClosed(admin);
  try {
    await admin.query(`drop database if exists ${dbName} with (force)`);
  } finally {
    await endAdmin();
  }
}

/**
 * What a harness is made with: dev mode is on unless `devMode` is false; the app's pool has no statement timeout unless
 * `statementTimeoutMs` gives one (migrations never run under it). The timeout is set on the pool only, so a test may
 * use one far shorter than a server may be started with. `accountFileQuotaBytes` sets ACCOUNT_FILE_QUOTA_BYTES, and
 * `files` wraps the harness's disk store, so a test can watch or break what the app does with it. `uploadIdleMs` is how
 * long an upload may wait for more of its body, and `uploadDeadlineMs` how long it may take in all. `now` is the clock
 * of the harness's worker (the automations'), not of its mail worker.
 */
export interface HarnessOptions {
  devMode?: boolean;
  statementTimeoutMs?: number;
  accountFileQuotaBytes?: number;
  files?: (store: FileStore) => FileStore;
  uploadIdleMs?: number;
  uploadDeadlineMs?: number;
  /** The worker's clock, and its store's: the real clock unless given. */
  now?: () => Date;
  /** Behind the proxy: visitors are told apart by the address the proxy forwards. */
  trustProxy?: boolean;
  /** False to build the app with sign-up closed; open unless given. */
  signUpOpen?: boolean;
  /** The limit on one account's reads at once (the server's own unless given): a test gives one with a short wait. */
  reads?: ReadGate;
}

export async function makeHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  const dbName = `shortline_test_${randomBytes(6).toString('hex')}`;

  const admin = createPool(adminUrl);
  const endAdmin = endWhenClosed(admin);
  // Made only once the pool exists, and inside the cleanup, so a harness that cannot start leaves no folder behind.
  let made: string | undefined;
  try {
    made = await mkdtemp(join(tmpdir(), 'shortline-files-'));
    await admin.query(`create database ${dbName}`);
  } catch (err) {
    if (made) await rm(made, { recursive: true, force: true });
    throw err;
  } finally {
    await endAdmin();
  }
  const filesDir = made;
  const exportDir = `${filesDir}-exports`;
  const removeFiles = async () => {
    await rm(filesDir, { recursive: true, force: true });
    await rm(exportDir, { recursive: true, force: true });
  };

  let pool: Pool | undefined;
  let endPool: (() => Promise<void>) | undefined;
  let app: FastifyInstance | undefined;
  let health: HealthCheck | undefined;
  try {
    const url = new URL(adminUrl);
    url.pathname = `/${dbName}`;
    const migrations = createPool(url.toString());
    const endMigrations = endWhenClosed(migrations);
    try {
      await runMigrations(migrations);
    } finally {
      await endMigrations();
    }
    pool = createPool(url.toString(), undefined,
      opts.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: opts.statementTimeoutMs });
    endPool = endWhenClosed(pool);
    const mailer = new MemoryMailer();
    const config = loadConfig({
      DATABASE_URL: url.toString(), PUBLIC_URL: 'http://localhost:5173', SHORTLINE_DEV: opts.devMode === false ? '' : '1',
      FILES_DIR: filesDir, PAYMENTS: 'standin', ...(opts.trustProxy ? { TRUST_PROXY: '1' } : {}),
      ...(opts.accountFileQuotaBytes === undefined ? {} : { ACCOUNT_FILE_QUOTA_BYTES: String(opts.accountFileQuotaBytes) }),
    });
    const disk = await DiskFileStore.open(filesDir);
    const files = opts.files ? opts.files(disk) : disk;
    const outbox = new Outbox(pool);
    const now = opts.now ?? (() => new Date());
    const quiet = { warn: () => undefined, error: () => undefined };
    const worker = new Worker({ pool, mailer, now, log: quiet, store: new RecordStore(pool, authorize, { watch: outbox, now }) });
    const billing = makeBilling({ pool, config, mailer, log: quiet, now });
    const { mail, provider } = billing;
    if (!(provider instanceof StandinProvider)) throw new Error('the harness is built with the stand-in payment provider');
    // A test decides when events are applied: what the stand-in tells is stored and no more.
    provider.deliver = async (raw, signature) => { await receiveEvent(billing.deps, raw, signature); };
    const sentTo = async (email: string): Promise<MailMessage> => {
      await mail.drain();
      const found = mailer.sent.findLast((m) => m.to === email);
      if (!found) throw new Error(`no mail for ${email}`);
      return found;
    };
    const reads = opts.reads ?? new ReadGate();
    health = new HealthCheck(url.toString());
    app = buildApp({
      pool, mailer, config, files, exportDir, outbox, worker, mail, billing, health, reads, signUpOpen: opts.signUpOpen !== false,
      ...(opts.uploadIdleMs === undefined ? {} : { uploadIdleMs: opts.uploadIdleMs }),
      ...(opts.uploadDeadlineMs === undefined ? {} : { uploadDeadlineMs: opts.uploadDeadlineMs }),
    });
    const openPool = pool;
    const openEndPool = endPool;
    const openApp = app;
    const openHealth = health;
    let closing: Promise<void> | undefined;
    return {
      pool: openPool,
      app: openApp,
      mailer,
      files,
      filesDir,
      exportDir,
      outbox,
      worker,
      mail,
      billing,
      databaseUrl: url.toString(),
      config,
      reads,
      health: openHealth,
      provider,
      sentTo,
      async signUpVerified(email = `owner-${randomBytes(4).toString('hex')}@example.com`, accountName = 'Test Farm') {
        const password = 'correct horse 1';
        const signup = await openApp.inject({ method: 'POST', url: '/api/auth/signup', payload: { email, password, accountName } });
        if (signup.statusCode !== 201) throw new Error(`signup failed: ${signup.body}`);
        const token = new URL((await sentTo(email)).text.match(/https?:\S+/)![0]).searchParams.get('token');
        const verify = await openApp.inject({ method: 'POST', url: '/api/auth/verify', payload: { token } });
        if (verify.statusCode !== 204) throw new Error(`verify failed: ${verify.body}`);
        const login = await openApp.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
        if (login.statusCode !== 200) throw new Error(`login failed: ${login.body}`);
        const cookie = String(login.headers['set-cookie']).split(';')[0]!;
        const me = await openApp.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
        const { userId, accountId } = me.json();
        return { userId, accountId, cookie };
      },
      async invitedMember(ownerCookie: string, email: string) {
        const invite = await openApp.inject({ method: 'POST', url: '/api/account/invites', headers: { cookie: ownerCookie }, payload: { email } });
        if (invite.statusCode !== 201) throw new Error(`invite failed: ${invite.body}`);
        const token = new URL((await sentTo(email)).text.match(/https?:\S+/)![0]).searchParams.get('token');
        const accept = await openApp.inject({ method: 'POST', url: '/api/auth/accept-invite', payload: { token, password: 'member password 1' } });
        if (accept.statusCode !== 200) throw new Error(`accept failed: ${accept.body}`);
        const cookie = String(accept.headers['set-cookie']).split(';')[0]!;
        const me = await openApp.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
        return { userId: me.json().userId as string, cookie };
      },
      async limitStatements(ms: number | null) {
        if (ms !== null && (!Number.isInteger(ms) || ms < 1)) throw new Error('A statement time limit is a positive whole number of milliseconds');
        await openPool.query(ms === null ? `alter database ${dbName} reset statement_timeout` : `alter database ${dbName} set statement_timeout = ${ms}`);
        const idle = await Promise.all(Array.from({ length: openPool.idleCount }, () => openPool.connect()));
        for (const client of idle) client.release(true);
      },
      close() {
        closing ??= (async () => {
          try {
            await worker.stop();
            await billing.stop();
            await openApp.close();
            await openHealth.close();
            await openEndPool();
            await dropDatabase(adminUrl, dbName);
          } finally {
            await removeFiles();
          }
        })();
        return closing;
      },
    };
  } catch (err) {
    await app?.close().catch(() => undefined);
    await health?.close().catch(() => undefined);
    await endPool?.().catch(() => undefined);
    try {
      await dropDatabase(adminUrl, dbName);
    } finally {
      await removeFiles();
    }
    throw err;
  }
}

/**
 * Registers an afterEach hook that closes every harness made through the
 * returned function, so a failing assertion cannot leave a database behind.
 * Call once at the top of a test file.
 */
export function trackHarnesses(): (opts?: HarnessOptions) => Promise<Harness> {
  const open: Harness[] = [];
  afterEach(async () => {
    const toClose = open.splice(0);
    for (const h of toClose) await h.close();
  });
  return async (opts) => {
    const h = await makeHarness(opts);
    open.push(h);
    return h;
  };
}
