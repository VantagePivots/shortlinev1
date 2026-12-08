import { readFileSync } from 'node:fs';
import { ENV_VARS } from '../src/config.js';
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
  for (const command of ['list', 'show', 'comp', 'pause', 'restore', 'recount', 'mail-test', 'check', 'delete-account']) {
    expect([command, guide.includes(`npm run admin -- ${command}`), ADMIN_HELP.includes(command)]).toEqual([command, true, true]);
  }
  expect(guide).toContain('scripts/backup.sh --all --out');
  expect(guide).toContain('scripts/restore.sh --from');
  for (const file of ['Dockerfile', 'compose.prod.yml', '.github/workflows/ci.yml', 'deploy/Caddyfile']) {
    expect(guide).toContain(file);
    expect(read(file).split('\n').slice(0, 3).join(' ')).toMatch(/not (been )?(built|run)/);
  }
  expect(read('deploy/shortline-backup.timer')).toContain('OnCalendar=*-*-* 03:15:00');
  expect(read('deploy/shortline.service')).toContain('EnvironmentFile=/etc/shortline/env');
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
