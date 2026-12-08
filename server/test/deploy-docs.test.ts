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
