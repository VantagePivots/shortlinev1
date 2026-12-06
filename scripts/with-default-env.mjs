// Development launcher: runs a command with settings from .env (if there is one), the docker-compose database as the
// default, SHORTLINE_DEV=1 (dev email route, non-Secure cookies), and attached files kept in data/files under the
// repository root.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

if (existsSync('.env')) process.loadEnvFile('.env');
process.env.SHORTLINE_DEV ??= '1';
process.env.DATABASE_URL ??= 'postgres://shortline:shortline@localhost:5432/shortline';
// Made absolute here: the server runs from its own workspace folder, but a relative FILES_DIR in .env means the root.
process.env.FILES_DIR = resolve(import.meta.dirname, '..', process.env.FILES_DIR || 'data/files');

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: node scripts/with-default-env.mjs <command> [args...]');
  process.exit(2);
}
const child = spawn(command, args, { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
