import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, encodingProblem } from './db.js';
import { runMigrations } from './migrate.js';
import { ConsoleMailer } from './mail/mailer.js';
import { DiskFileStore } from './files/store.js';

const config = loadConfig(process.env);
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
await startup.end();

const pool = createPool(config.databaseUrl, onError, { statementTimeoutMs: config.statementTimeoutMs });
app = buildApp({ pool, mailer: new ConsoleMailer(), config, files }, { logger: true });

await app.listen({ port: config.port, host: '0.0.0.0' });
