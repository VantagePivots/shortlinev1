// The operator's command as a process: `npm run admin -- <command>`. It loads the server's configuration, runs one
// command, prints what it answers and exits with its code. It starts no server and opens no port.
import { makeBilling } from './billing/start.js';
import { createPool } from './db.js';
import { mailerFor } from './mail/smtp.js';
import { admin, ADMIN_HELP, loadAdminConfig, needsConfig } from './ops/admin.js';

const argv = process.argv.slice(2);
const finish = (code: number, out: string): void => {
  process.stdout.write(`${out}\n`, () => process.exit(code));
};

if (!needsConfig(argv)) {
  finish(argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h' ? 0 : 1, ADMIN_HELP);
} else {
  const loaded = loadAdminConfig(process.env);
  if ('refusal' in loaded) finish(1, loaded.refusal);
  else {
    const { config } = loaded;
    // Only what the command's own work says is printed, to the error output, with no details of the failure.
    const log = { warn: (_details: object, message: string) => console.error(message), error: (_details: object, message: string) => console.error(message) };
    const pool = createPool(config.databaseUrl, (err) => console.error(`Database connection error: ${err.message}`));
    const mailer = mailerFor(config);
    const billing = makeBilling({ pool, config, mailer, log });
    let result: { code: number; out: string };
    try {
      result = await admin({ pool, config, billing: billing.deps, mailer, env: process.env }, argv);
    } finally {
      await pool.end().catch(() => undefined);
    }
    finish(result.code, result.out);
  }
}
