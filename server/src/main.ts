import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { runMigrations } from './migrate.js';
import { ConsoleMailer } from './mail/mailer.js';

const config = loadConfig(process.env);
const pool = createPool(config.databaseUrl);
await runMigrations(pool);
const app = buildApp({ pool, mailer: new ConsoleMailer(), config }, { logger: true });

await app.listen({ port: config.port, host: '0.0.0.0' });
