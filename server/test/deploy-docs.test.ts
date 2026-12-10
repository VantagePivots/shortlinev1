import { readFileSync } from 'node:fs';
import { ENV_VARS, loadConfig } from '../src/config.js';
import { ConsoleMailer } from '../src/mail/mailer.js';
import { mailerFor } from '../src/mail/smtp.js';
import { ADMIN_HELP } from '../src/ops/admin.js';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the deployment guide and the example file name every variable the server reads, and no other', () => {
  const guide = read('docs/deploy.md');
  const example = read('.env.example');
  for (const v of ENV_VARS) {
    expect(guide, v.name).toMatch(new RegExp(`\\| \`${v.name}\` \\|`));
    expect(example, v.name).toMatch(new RegExp(`^#? ?${v.name}=`, 'm'));
  }
  const inGuide = [...guide.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].map((m) => m[1]);
  expect(inGuide.filter((n) => !ENV_VARS.some((v) => v.name === n))).toEqual([]);
  // No real secret is written into either.
  expect(`${guide}\n${example}`).not.toMatch(/sk_live_|whsec_[A-Za-z0-9]{16,}/);
});

test('the guide gives every operator command as it is typed, the backup and restore commands, and says what was not proven', () => {
  const guide = read('docs/deploy.md');
  for (const command of ['add-account', 'password-link', 'list', 'show', 'comp', 'pause', 'restore', 'recount', 'mail-test', 'check', 'delete-account']) {
    expect([command, guide.includes(`npm run admin -- ${command}`), ADMIN_HELP.includes(command)]).toEqual([command, true, true]);
  }
  expect(guide).toContain('scripts/backup.sh --all --out');
  expect(guide).toContain('scripts/restore.sh --from');
  for (const file of ['Dockerfile', 'compose.prod.yml', '.github/workflows/ci.yml', 'deploy/Caddyfile']) {
    expect(guide).toContain(file);
    expect(read(file).split('\n').slice(0, 3).join(' ')).toMatch(/not (been )?(built|run)/);
  }
  expect(read('deploy/tabulary-backup.timer')).toContain('OnCalendar=*-*-* 03:15:00');
  expect(read('deploy/tabulary.service')).toContain('EnvironmentFile=/etc/tabulary/env');
});

test('the lines the guide quotes from the operator\'s command are the ones the command writes', () => {
  const guide = read('docs/deploy.md');
  const source = read('server/src/ops/admin.ts');
  for (const line of [
    "Type the account's name exactly to delete it",
    'A backup is made first: add --backup-to <folder>',
    'Stop its plan at the payment provider',
    'It had no plan at the payment provider.',
    'Remove that folder by hand.',
    "The test mail was only printed to the server's log",
  ]) expect([line, guide.includes(line), source.includes(line)]).toEqual([line, true, true]);
  expect(source).toContain('is left paused: restore it with "restore ${a.id}"');
  expect(guide).toContain('is left paused: restore it with "restore <account id>"');
});

test('the helper the guide gives for looking at a customer\'s copy leaves nothing live: no mail, no payment provider, this machine only, other database and files', () => {
  const guide = read('docs/deploy.md');
  const helper = /^slscratch\(\) \{ slrun sh -c '([^']+)' sh "\$@"; \}$/m.exec(guide);
  expect(helper, 'the guide defines slscratch').not.toBeNull();
  const live = {
    DATABASE_URL: 'postgres://tabulary:a-long-real-password@db.internal:5432/tabulary', PUBLIC_URL: 'https://app.tabulary.farm', FILES_DIR: '/var/lib/tabulary/files',
    SMTP_URL: 'smtp://user:pass@smtp.mailer.net:587', MAIL_FROM: 'hello@tabulary.farm', TRUST_PROXY: '1', PAYMENTS: 'stripe',
    STRIPE_SECRET_KEY: 'sk_live_1', STRIPE_WEBHOOK_SECRET: 'whsec_1', STRIPE_PRICE_STARTER: 'price_s', STRIPE_PRICE_FARM: 'price_f', STRIPE_PRICE_OPERATION: 'price_o',
  };
  // What the shell does with the helper's assignments, in order, over the environment file's.
  const before = helper![1]!.split(' exec ')[0]!;
  const env: Record<string, string> = { ...live };
  for (const m of before.matchAll(/([A-Z_]+)=("[^"]*"|\S*)/g)) {
    env[m[1]!] = m[2]!.replace(/^"|"$/g, '').replace('${DATABASE_URL%/*}', live.DATABASE_URL.slice(0, live.DATABASE_URL.lastIndexOf('/')));
  }
  const config = loadConfig(env);
  expect(config).toMatchObject({ devMode: true, payments: 'standin', stripe: null, smtpUrl: null, mailFrom: null, host: '127.0.0.1', port: 3001, publicUrl: 'http://localhost:3001' });
  // Mail is printed, never handed to a server.
  expect(mailerFor(config)).toBeInstanceOf(ConsoleMailer);
  expect(config.databaseUrl).toBe('postgres://tabulary:a-long-real-password@db.internal:5432/tabulary_scratch');
  expect(config.filesDir).not.toBe(loadConfig(live).filesDir);
  // Without the development setting a server would not even start on these (the standin provider and no mail are refused), which is why it is there.
  expect(loadConfig({ ...env, TABULARY_DEV: '' }).devMode).toBe(false);
  // And what the guide says it does is what the guide's other lines say of it.
  expect(guide).toContain('slscratch npm run start -w server');
  const part = guide.slice(guide.indexOf('### Looking at one account'), guide.indexOf('### Putting a deleted account back'));
  expect(part).not.toMatch(/--to tabulary(\s|$)/);
  expect([...part.matchAll(/npm run start/g)]).toHaveLength(2);
  expect(part.match(/^\s*(slrun|sudo)[^\n]*npm run start/gm)).toBeNull();
});

test('the log lines the guide tells the owner to look for are the ones the server writes, and the container listens beyond its own address', () => {
  const guide = read('docs/deploy.md');
  const source = `${read('server/src/billing/service.ts')}\n${read('server/src/billing/clock.ts')}\n${read('server/src/billing/routes.ts')}\n${read('server/src/mail/queue.ts')}`;
  for (const line of [
    'one active subscription replaced another; the old one may still be billing',
    'a subscription has a price that is no plan of ours',
    'the billing clock could not see to an account',
    'a delivery from the payment provider found no account and was given up',
    'a delivery from the payment provider could not be applied and was given up',
    'an account that was to be paused was left as it is: the payment provider could not be asked first',
    'a checkout that was not handed out could not be ended',
    'a checkout that was left could not be ended',
    'mail given up',
  ]) expect([line, guide.includes(line), source.includes(line)]).toEqual([line, true, true]);
  expect(read('Dockerfile')).toMatch(/^ENV .*\bHOST=0\.0\.0\.0\b/m);
  expect(read('compose.prod.yml')).toContain('"127.0.0.1:3000:3000"');
  expect(read('deploy/Caddyfile')).toMatch(/Strict-Transport-Security[\s\S]*X-Content-Type-Options[\s\S]*X-Frame-Options/);
});

test('the Windows kit: its example settings are a configuration a closed-testing server starts on, every script is named in the walk-through, and the compose file takes its env file from a variable', async () => {
  const { readdirSync } = await import('node:fs');
  const { productionProblems, loadLegal } = await import('../src/startup.js');
  const example = read('deploy/windows/tabulary.env.example');
  const env: Record<string, string> = { FILES_DIR: '/data/files', WEB_DIR: '/app/web/dist' };
  for (const m of example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)) env[m[1]!] = m[2]!;
  // What the example asks the person to replace, replaced as the walk-through says.
  const password = 'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677aa';
  env.POSTGRES_PASSWORD = password;
  env.DATABASE_URL = env.DATABASE_URL!.replace('REPLACE_WITH_THE_SAME_48_HEX_DIGITS', password);
  env.PUBLIC_URL = 'https://my-pc.my-tailnet.ts.net';
  const unwritten = new URL('./fixtures/legal-to-come/', import.meta.url);
  const config = loadConfig(env);
  expect(config).toMatchObject({ devMode: false, payments: 'standin', closedTesting: true, trustProxy: true, smtpUrl: null });
  expect(productionProblems(config, env, loadLegal(unwritten.pathname))).toEqual([]);
  // Every variable it sets is one the server reads (or the compose file's own password).
  for (const name of Object.keys(env)) expect([name, ENV_VARS.some((v) => v.name === name) || name === 'POSTGRES_PASSWORD']).toEqual([name, true]);
  const guide = read('docs/host-on-windows.md');
  for (const file of readdirSync(new URL('../../deploy/windows/', import.meta.url)).filter((f) => f.endsWith('.ps1') && !f.startsWith('_'))) {
    expect([file, guide.includes(`.\\${file}`)]).toEqual([file, true]);
  }
  const compose = read('compose.prod.yml');
  expect(compose.match(/\$\{TABULARY_ENV:-\/etc\/tabulary\/env\}/g)).toHaveLength(1);
  expect(compose).not.toMatch(/env_file: \/etc\/tabulary\/env/);
  expect(read('README.md')).toMatch(/docs\/host-on-windows\.md[^\n]*Windows PC[^\n]*docs\/deploy\.md[^\n]*Linux server/);
  expect(read('docs/launch-checklist.md')).toContain('`docs/host-on-windows.md`');
  // Nothing in the kit asks for a quote mark inside a value, and every script is plain ASCII, which Windows PowerShell 5.1 reads without a byte-order mark.
  for (const f of readdirSync(new URL('../../deploy/windows/', import.meta.url))) expect([f, /^[\x00-\x7f]*$/.test(read(`deploy/windows/${f}`))]).toEqual([f, true]);
});
