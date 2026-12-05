import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, encodingProblem } from './db.js';
import { runMigrations } from './migrate.js';
import { ConsoleMailer } from './mail/mailer.js';

const config = loadConfig(process.env);
let app: ReturnType<typeof buildApp> | undefined;
// Only the message and code are logged: the whole error object can carry connection details.
const pool = createPool(config.databaseUrl, (err) => {
  const code = (err as { code?: unknown }).code;
  if (app) app.log.error({ code }, `Database connection error: ${err.message}`);
  else console.error(`Database connection error: ${err.message}${typeof code === 'string' ? ` (${code})` : ''}`);
});
const encoding = await encodingProblem(pool);
if (encoding) {
  console.error(encoding);
  await pool.end();
  process.exit(1);
}
await runMigrations(pool);
app = buildApp({ pool, mailer: new ConsoleMailer(), config }, { logger: true });

await app.listen({ port: config.port, host: '0.0.0.0' });
