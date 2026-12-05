// Development launcher: runs a command with settings from .env (if there is one), the docker-compose database as the
// default, and SHORTLINE_DEV=1 (dev email route, non-Secure cookies).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
process.env.SHORTLINE_DEV ??= '1';
process.env.DATABASE_URL ??= 'postgres://shortline:shortline@localhost:5432/shortline';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: node scripts/with-default-env.mjs <command> [args...]');
  process.exit(2);
}
const child = spawn(command, args, { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
