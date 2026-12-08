import { tmpdir } from 'node:os';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, encodingProblem } from './db.js';
import { runMigrations } from './migrate.js';
import { recountMissing } from './billing/counts.js';
import { ConsoleMailer } from './mail/mailer.js';
import { makeBilling } from './billing/start.js';
import { SmtpMailer, smtpOptions } from './mail/smtp.js';
import { DiskFileStore } from './files/store.js';
import { clearExports } from './reports/export.js';
import { SWEEP_EVERY_MS, startSweeper, sweepOnce } from './files/sweeper.js';
import { purgeOld } from './auth/purge.js';
import { stopOnSignals } from './shutdown.js';
import { makeAutomations } from './automations/start.js';
import { HealthCheck } from './health.js';
import { ReadGate } from './records/readGate.js';
import { loadLegal, productionProblems, signUpClosedBecause } from './startup.js';

const config = loadConfig(process.env);
// A real server that still has a development setting does not start: every problem is named, before any connection is made.
const problems = productionProblems(config, process.env);
if (problems.length > 0) {
  console.error(['Shortline will not start:', ...problems.map((line) => `  ${line}`)].join('\n'));
  process.exit(1);
}
// While the legal text is still to come, nobody new can sign up; everyone who has an account is served.
const closedBecause = signUpClosedBecause(config, loadLegal());
for (const why of closedBecause) console.warn(`Sign-up is closed: ${why}`);
let app: ReturnType<typeof buildApp> | undefined;
// Only the message and code are logged: the whole error object can carry connection details.
const onError = (err: Error) => {
  const code = (err as { code?: unknown }).code;
  if (app) app.log.error({ code }, `Database connection error: ${err.message}`);
  else console.error(`Database connection error: ${err.message}${typeof code === 'string' ? ` (${code})` : ''}`);
};

// Start-up checks and migrations run on a pool of their own with no statement timeout: a migration may take longer.
const startup = createPool(config.databaseUrl, onError);
const encoding = await encodingProblem(startup);
if (encoding) {
  console.error(encoding);
  await startup.end();
  process.exit(1);
}
let files: DiskFileStore;
try {
  files = await DiskFileStore.open(config.filesDir);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  await startup.end();
  process.exit(1);
}
await runMigrations(startup);
// Every account never yet counted afresh is counted, so one made before counting began has its true count before any
// request can add to it.
await recountMissing(startup, { warn: (details, message) => console.warn(message, details) });
await startup.end();

const pool = createPool(config.databaseUrl, onError, { statementTimeoutMs: config.statementTimeoutMs });
// The one mailer, for the automations and the mail worker alike.
const mailer = config.smtpUrl ? new SmtpMailer(smtpOptions(config.smtpUrl, config.mailFrom!, config.publicUrl)) : new ConsoleMailer();
// What the workers log goes to the server's log once there is one, as connection errors do.
const log = {
  warn: (details: object, message: string) => (app ? app.log.warn(details, message) : console.warn(message, details)),
  error: (details: object, message: string) => (app ? app.log.error(details, message) : console.error(message, details)),
};
const automations = makeAutomations({ pool, mailer, log });
// The payment provider, the mail worker and the pass that applies the provider's deliveries, started together.
const billing = makeBilling({ pool, config, mailer, log });
// The health check keeps a connection of its own, so it answers while the pool's are all taken.
const health = new HealthCheck(config.databaseUrl);
const reads = new ReadGate();
const server = buildApp({ pool, mailer, config, files, outbox: automations.outbox, worker: automations.worker, mail: billing.mail, billing, health, reads, signUpOpen: closedBecause.length === 0 }, { logger: true });
app = server;
// Folders an export left in the temporary directory when a server stopped while making it: those more than an hour
// old are removed (a live export, this server's or another's, is seconds old). One that cannot be is logged, and the server
// starts all the same.
await clearExports(tmpdir(), { log: (code, name) => server.log.warn({ code, name }, 'export folder not cleared') });

await server.listen({ port: config.port, host: '0.0.0.0' });
const sweeper = startSweeper((signal) => sweepOnce(pool, files, server.log, { signal }), SWEEP_EVERY_MS);
// Old sign-in failures, throttle counts, sessions and links are removed at start and every hour.
const purge = startSweeper(async () => {
  try {
    await purgeOld(pool);
  } catch (err) {
    server.log.error({ code: (err as { code?: unknown }).code }, `The purge of old rows failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}, 3_600_000);
automations.start();
billing.start();
stopOnSignals(process, {
  sweeper, server, pool, exit: (code) => process.exit(code),
  log: { info: (message) => server.log.info(message), error: (message) => server.log.error(message) },
  others: [{ what: 'the automations', stop: () => automations.stop() }, { what: 'billing and mail', stop: () => billing.stop() }, { what: 'the purge of old rows', stop: () => purge.stop() }, { what: 'the health check', stop: () => health.close() }],
});
