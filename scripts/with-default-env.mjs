// Runs a command with settings from .env (if there is one) and the docker-compose database as the default.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
process.env.DATABASE_URL ??= 'postgres://shortline:shortline@localhost:5432/shortline';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: node scripts/with-default-env.mjs <command> [args...]');
  process.exit(2);
}
const child = spawn(command, args, { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
