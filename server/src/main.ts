import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { runMigrations } from './migrate.js';
import { ConsoleMailer } from './mail/mailer.js';

const config = loadConfig(process.env);
let app: ReturnType<typeof buildApp> | undefined;
const pool = createPool(config.databaseUrl, (err) => {
  if (app) app.log.error({ err }, `Database connection error: ${err.message}`);
  else console.error(`Database connection error: ${err.message}`);
});
await runMigrations(pool);
app = buildApp({ pool, mailer: new ConsoleMailer(), config }, { logger: true });

await app.listen({ port: config.port, host: '0.0.0.0' });
