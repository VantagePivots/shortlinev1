import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { backupAccount } from '../src/ops/backup.js';
import { trackHarnesses } from './harness.js';

// Every file a backup opens is noted when it is flushed to the disk.
const flushed = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (path: Parameters<typeof real.open>[0], ...rest: unknown[]) => {
      const handle = await (real.open as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof real.open>>>)(path, ...rest);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { flushed.paths.push(String(path)); return sync(); };
      return handle;
    },
  };
});

const makeHarness = trackHarnesses();

test('a backup is on the disk, not only in the machine\'s memory, before it is reported made: every part, the manifest and its folders are flushed', async () => {
  const h = await makeHarness();
  const o = await h.signUpVerified('a@example.com');
  const out = await mkdtemp(join(tmpdir(), 'shortline-backup-sync-'));
  try {
    flushed.paths.length = 0;
    const { dir } = await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: o.accountId, outDir: out });
    const names = new Set(flushed.paths.map((p) => relative(out, p).split('/').slice(1).join('/')));
    // The dump, the rows and the manifest were flushed (a flush in the folder that was then renamed or in the one it ends in).
    for (const part of ['core.jsonl', 'manifest.json', 'schema.dump']) expect([...names].some((n) => n.endsWith(part)), part).toBe(true);
    // And the folders: the backup's own, and the account's, which holds its name.
    const dirs = flushed.paths.map((p) => relative(out, p));
    expect(dirs.some((p) => p === o.accountId), 'the account folder').toBe(true);
    // And the folder that holds the account's folder, whose new entry the first backup of an account makes.
    expect(dirs.includes(''), 'the folder the backups are in').toBe(true);
    expect((await readdir(join(out, o.accountId))).length).toBe(1);
    expect(dir.startsWith(out)).toBe(true);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
