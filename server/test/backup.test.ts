import { execFile, execFileSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { accountTables, backupAccount, backupAll, NOT_BACKED_UP } from '../src/ops/backup.js';
import { connectionFor, pgTool, redact, tooOldToRestore } from '../src/ops/pgTools.js';
import { checkStatements, RECORD_COLUMN_TYPES, RestoreRefused, restoreAccount } from '../src/ops/restore.js';
import { runMigrations } from '../src/migrate.js';
import { createPool } from '../src/db.js';
import { sweepOnce } from '../src/files/sweeper.js';
import { readAutoNumberConfig } from '@tabulary/shared/autonumber';
import { withTransaction } from '../src/db.js';
import { giveNumbers } from '../src/records/autoNumber.js';
import { getTable } from '../src/schema/load.js';
import { autoNumberIndexName, columnName, qualified, schemaName } from '../src/tenant/names.js';
import { filesIn, jpeg, upload } from './files.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
const temp: string[] = [];
const scratches: { name: string; admin: string }[] = [];
afterEach(async () => {
  for (const dir of temp.splice(0)) await rm(dir, { recursive: true, force: true });
  for (const s of scratches.splice(0)) { const c = new pg.Client({ connectionString: s.admin }); await c.connect(); await c.query(`drop database if exists ${s.name} with (force)`); await c.end(); }
});
const tempDir = async () => { const d = await mkdtemp(join(tmpdir(), 'tabulary-backup-')); temp.push(d); return d; };
const ADMIN = process.env.TEST_DATABASE_URL ?? 'postgres://tabulary:tabulary@localhost:5432/tabulary';
/** An empty, migrated database beside the harness's own, dropped after the test. */
async function scratch(h: Harness): Promise<{ url: string; pool: pg.Pool }> {
  const name = `tabulary_test_restore_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await h.pool.query(`create database ${name}`);
  scratches.push({ name, admin: ADMIN });
  const url = new URL(ADMIN); url.pathname = `/${name}`;
  const pool = createPool(url.toString());
  await runMigrations(pool);
  return { url: url.toString(), pool };
}
/** An account with an app, two linked tables, a record-name field, records, a file and a picture with its preview. */
async function farm(h: Harness, email: string, machines: string[]) {
  const o = await h.signUpVerified(email, `Farm of ${email}`);
  const call = (method: 'POST' | 'GET' | 'PATCH', url: string, payload?: object) => h.app.inject({ method, url, headers: { cookie: o.cookie }, ...(payload ? { payload } : {}) });
  const appId = (await call('POST', '/api/apps', { name: 'Shop' })).json().id as string;
  const equipment = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Equipment' })).json().id as string;
  const jobs = (await call('POST', `/api/apps/${appId}/tables`, { name: 'Jobs' })).json().id as string;
  const name = (await call('POST', `/api/tables/${equipment}/fields`, { name: 'Name', type: 'text' })).json().id as string;
  await h.app.inject({ method: 'PATCH', url: `/api/tables/${equipment}`, headers: { cookie: o.cookie }, payload: { labelFieldId: name } });
  const photos = (await call('POST', `/api/tables/${equipment}/fields`, { name: 'Photos', type: 'attachment' })).json().id as string;
  // Every machine is numbered as it is added: the counter is part of what a backup holds.
  const assetNo = (await call('POST', `/api/tables/${equipment}/fields`, { name: 'Asset no.', type: 'autonumber', config: { prefix: 'EQ-', digits: 4 } })).json().id as string;
  const machine = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Machine', type: 'link', config: { targetTableId: equipment } })).json().id as string;
  const cost = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Cost', type: 'number' })).json().id as string;
  const due = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Due', type: 'date' })).json().id as string;
  const done = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Done', type: 'checkbox' })).json().id as string;
  const who = (await call('POST', `/api/tables/${jobs}/fields`, { name: 'Who', type: 'user' })).json().id as string;
  const fileId = (await upload(h, o.cookie, equipment, photos, { name: 'note.txt', bytes: new TextEncoder().encode(`a note of ${email}`) })).json().id as string;
  const photoId = (await upload(h, o.cookie, equipment, photos, { name: 'cab.jpg', type: 'image/jpeg', bytes: jpeg() }, jpeg(512))).json().id as string;
  for (const [i, m] of machines.entries()) {
    const rec = (await call('POST', `/api/tables/${equipment}/records`, { values: { [name]: m, ...(i === 0 ? { [photos]: [fileId, photoId] } : {}) } })).json();
    const job = await call('POST', `/api/tables/${jobs}/records`, { values: { [machine]: rec.id, [cost]: '1250.5', [due]: '2026-12-07', [done]: true, [who]: o.userId } });
    if (job.statusCode !== 201) throw new Error(`job not added: ${job.body}`);
  }
  return { o, call, appId, equipment, jobs, name, photos, cost, assetNo };
}
/** Every row of every one of the account's `core` tables, as text. */
async function coreRows(pool: pg.Pool, accountId: string) {
  const core: Record<string, string[]> = {};
  for (const t of (await accountTables(pool)).tables) core[t.table] = (await pool.query(`select row_to_json(x)::text as r from core."${t.table}" x where ${t.where} order by 1`, [accountId])).rows.map((r) => r.r);
  return core;
}
/** Everything of an account in a database, as text that can be compared: its rows of `core`, and its own schema whole (every table's definition, constraints, indexes and records, and every sequence's next value). */
async function everything(pool: pg.Pool, accountId: string) {
  const schema = schemaName(accountId);
  const q = async (sql: string) => (await pool.query(sql, [schema])).rows;
  const relations = await q(`select c.relname as name, c.relkind as kind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 order by 1`);
  const columns = await q(`select c.relname, a.attnum, a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull, a.attidentity, pg_get_expr(d.adbin, d.adrelid) as def
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = $1 and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped order by 1, 2`);
  const constraints = await q(`select c.relname, k.conname, pg_get_constraintdef(k.oid) as def from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 order by 1, 2`);
  const indexes = await q(`select indexname, indexdef from pg_indexes where schemaname = $1 order by 1`);
  const sequences = await q(`select sequencename, last_value, increment_by from pg_sequences where schemaname = $1 order by 1`);
  const records: Record<string, string[]> = {};
  for (const r of relations.filter((x) => x.kind === 'r')) records[r.name] = (await pool.query(`select row_to_json(x)::text as r from "${schema}"."${r.name}" x order by id`)).rows.map((x) => x.r);
  return { core: await coreRows(pool, accountId), relations, columns, constraints, indexes, sequences, records };
}
/** Every table of `core` with its number of rows, every schema, and every sequence's last value: a whole database, as far as an account could have changed it. */
async function wholeDatabase(pool: pg.Pool) {
  const counts: Record<string, number> = {};
  for (const { t } of (await pool.query<{ t: string }>("select table_name as t from information_schema.tables where table_schema = 'core' order by 1")).rows) counts[t] = (await pool.query(`select count(*)::int as n from core."${t}"`)).rows[0].n;
  const schemas = (await pool.query("select nspname from pg_namespace where nspname not like 'pg\\_%' order by 1")).rows.map((r) => r.nspname);
  const sequences = (await pool.query('select schemaname, sequencename, last_value from pg_sequences order by 1, 2')).rows;
  return { counts, schemas, sequences };
}
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
/** Rewrites one part of a backup and its line in the manifest, as someone editing it with care would. */
async function rewrite(dir: string, part: string, text: string) {
  await writeFile(join(dir, part), text);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  manifest.sha256[part] = sha256(text);
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
}

test('which tables hold an account’s rows is read from the database itself: parents first, links and sign-ins left out', async () => {
  const h = await makeHarness();
  const { tables: found, later } = await accountTables(h.pool);
  const tables = found.map((t) => t.table);
  expect(tables[0]).toBe('accounts');
  for (const [child, parent] of [['users', 'accounts'], ['apps', 'accounts'], ['tables', 'apps'], ['fields', 'tables'], ['reports', 'tables'], ['app_members', 'roles'], ['billing', 'accounts'], ['billing_notices', 'accounts']] as [string, string][]) {
    expect([child, tables.indexOf(child) > tables.indexOf(parent), tables.includes(child)]).toEqual([child, true, true]);
  }
  // The one ring: a table's record-name field is put in once every field is in.
  expect(later).toEqual([{ table: 'tables', column: 'label_field_id' }]);
  expect(found.find((t) => t.table === 'apps')!.where).toBe('"account_id" = $1');
  expect(found.find((t) => t.table === 'tables')!.where).toBe('"app_id" in (select "id" from core."apps" where "account_id" = $1)');
  expect(Object.keys(NOT_BACKED_UP).sort()).toEqual(['email_tokens', 'imports', 'mail', 'sessions', 'standin']);
  for (const out of [...Object.keys(NOT_BACKED_UP), 'login_failures', 'throttle', 'payment_events', 'file_removals']) expect([out, tables.includes(out)]).toEqual([out, false]);
  // Every table of core is either an account's, left out by name, or no account's: a table added later is not forgotten silently.
  const all = (await h.pool.query<{ t: string }>("select table_name as t from information_schema.tables where table_schema = 'core'")).rows.map((r) => r.t);
  const noAccounts = ['login_failures', 'throttle', 'payment_events', 'automation_clock', 'file_removals'];
  expect(all.filter((t) => !tables.includes(t) && !(t in NOT_BACKED_UP) && !noAccounts.includes(t))).toEqual([]);
});

test('a core table a later migration adds is backed up without being named, and one that names an account any other way stops the backup', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const notes = 'create table core.zz_notes (id bigint generated always as identity primary key, app_id uuid not null references core.apps on delete cascade, body text not null)';
  await h.pool.query(notes);
  await h.pool.query("insert into core.zz_notes (app_id, body) values ($1, 'first'), ($1, 'second')", [a.appId]);
  expect((await accountTables(h.pool)).tables.find((t) => t.table === 'zz_notes')).toEqual({ table: 'zz_notes', where: '"app_id" in (select "id" from core."apps" where "account_id" = $1)' });
  const out = await tempDir();
  const { dir } = await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: out });
  const target = await scratch(h);
  try {
    await target.pool.query(notes);
    await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null });
    expect((await target.pool.query('select id::int, body from core.zz_notes order by id')).rows).toEqual([{ id: 1, body: 'first' }, { id: 2, body: 'second' }]);
    // The identity's sequence was set past what came in.
    expect((await target.pool.query("insert into core.zz_notes (app_id, body) values ($1, 'third') returning id::int", [a.appId])).rows).toEqual([{ id: 3 }]);
  } finally {
    await target.pool.end();
  }
  // A table that holds an account's id with no foreign key cannot be told apart from one that does not: the backup stops and names it.
  await h.pool.query('create table core.zz_stray (account_id uuid not null, body text)');
  await expect(accountTables(h.pool)).rejects.toThrow(/core\.zz_stray/);
  await expect(backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: out })).rejects.toThrow(/core\.zz_stray/);
  await h.pool.query('drop table core.zz_stray');
  // A table of the account's that refers to one a backup leaves out could never be restored: it stops the backup too.
  await h.pool.query('create table core.zz_signins (id uuid primary key, account_id uuid not null references core.accounts, session_id uuid references core.sessions)');
  await expect(accountTables(h.pool)).rejects.toThrow(/core\.zz_signins refers to core\.sessions/);
  await h.pool.query('drop table core.zz_signins');
  // So does a ring no "on delete set null" key breaks.
  await h.pool.query('create table core.zz_a (id uuid primary key, account_id uuid not null references core.accounts)');
  await h.pool.query('create table core.zz_b (id uuid primary key, a_id uuid not null references core.zz_a)');
  await h.pool.query('alter table core.zz_a add column b_id uuid references core.zz_b');
  await expect(accountTables(h.pool)).rejects.toThrow('The tables core.zz_a, core.zz_b refer to each other in a ring');
  await h.pool.query('drop table core.zz_a, core.zz_b cascade');
  // A row that can't be written as one line of the backup (a json value keeps its own line breaks) is found when the
  // backup reads back what it wrote: it fails, and keeps nothing.
  await h.pool.query('create table core.zz_json (id uuid primary key, app_id uuid not null references core.apps, body json not null)');
  await h.pool.query(`insert into core.zz_json values ('00000000-0000-4000-8000-000000000003', $1, '{"a":\n1}')`, [a.appId]);
  const kept = await tempDir();
  await expect(backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: kept }))
    .rejects.toThrow(/^The backup can't read back what it wrote \(line \d+ of core\.jsonl can't be read\), so it is not kept\.$/);
  expect(await readdir(join(kept, a.o.accountId))).toEqual([]);
  await h.pool.query('drop table core.zz_json');
  // So does a name that is not a plain identifier.
  await h.pool.query('create table core."Odd Name" (id uuid primary key, account_id uuid not null references core.accounts)');
  await expect(accountTables(h.pool)).rejects.toThrow(/Odd Name/);
});

test('one account is restored into a scratch database, the same as it was, and the other is untouched', async () => {
  const h = await makeHarness();
  const [a, b] = [await farm(h, 'a@example.com', ['JD 8245R', 'Kubota M7']), await farm(h, 'b@example.com', ['Case 580'])];
  // Characters a backup line must carry raw or escaped and read back the same: line and paragraph separators, a
  // control character, a lone carriage return and a character outside the basic plane, in a file's name (as uploaded),
  // in a text of core (a person's name) and in a record's value.
  const odd = 'Ledger\u2028Jan\u2029\u0007 end\r 🚜\r\nnext\f\v\u0085 last';
  const invoice = (await upload(h, a.o.cookie, a.equipment, a.photos, { name: 'Invoice\u2028Jan\u2029 🚜.txt', bytes: new TextEncoder().encode('paid') })).json();
  expect(invoice.name).toBe('Invoice\u2028Jan\u2029 🚜.txt');
  await h.pool.query('update core.users set name = $1 where id = $2', [odd, a.o.userId]);
  await h.pool.query(`update ${qualified(a.o.accountId, a.equipment)} set ${columnName(a.name)} = $1 where id = 2`, [odd]);
  const out = await tempDir();
  // A reminder that was sent and a comp's memory: rows of billing_notices that must come back, so the round trip below compares something.
  await h.pool.query("insert into core.billing_notices (account_id, kind, key) values ($1, 'trial7', '2026-12-01'), ($1, 'comp', 'was')", [a.o.accountId]);
  const before = { a: await everything(h.pool, a.o.accountId), b: await everything(h.pool, b.o.accountId) };
  expect(before.a.core.billing_notices!.map((n) => JSON.parse(n).kind).sort()).toEqual(['comp', 'trial7']);
  expect(before.b.core.billing_notices).toEqual([]);
  expect(before.a.core.users!.some((u) => JSON.parse(u).name === odd)).toBe(true);
  // Every column type the app makes is in this account, so every shape the restore's statement check admits is used.
  const types = new Set(before.a.columns.map((c) => String(c.type).replace(/\(.*\)$/, '')));
  expect(RECORD_COLUMN_TYPES.filter((t) => !types.has(t))).toEqual([]);
  expect(before.a.records[`t_${a.equipment.replaceAll('-', '')}`]!.some((r) => Object.values(JSON.parse(r)).includes(odd))).toBe(true);
  expect(before.a.core.tables!.some((t) => JSON.parse(t).label_field_id === a.name)).toBe(true);
  const made = await backupAll({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, outDir: out });
  expect(made).toEqual({ made: 2, failed: [] });
  const [stamp] = await readdir(join(out, a.o.accountId));
  const dir = join(out, a.o.accountId, stamp!);
  expect((await readdir(dir)).sort()).toEqual(['core.jsonl', 'files', 'manifest.json', 'schema.dump']);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  expect(manifest).toMatchObject({ format: 1, accountId: a.o.accountId, accountName: 'Farm of a@example.com', files: 3, missing: [] });
  expect(await readFile(join(dir, 'core.jsonl'), 'utf8')).not.toMatch(/token_hash|b@example\.com/);

  const target = await scratch(h);
  const filesTo = await tempDir();
  try {
    // The other account goes in first, so the target holds someone else's rows and schema while this one is restored.
    const [bStamp] = await readdir(join(out, b.o.accountId));
    await restoreAccount({ from: join(out, b.o.accountId, bStamp!), databaseUrl: target.url, filesDir: filesTo });
    expect(await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo })).toMatchObject({ accountId: a.o.accountId });
    // The same rows, records, schema, sequences and files; and the place it came from as it was.
    expect(await everything(target.pool, a.o.accountId)).toEqual(before.a);
    expect(await everything(target.pool, b.o.accountId)).toEqual(before.b);
    expect((await target.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 2 }]);
    expect((await target.pool.query("select password_hash is not null as has, email_verified_at is not null as verified from core.users where id = $1", [a.o.userId])).rows).toEqual([{ has: true, verified: true }]);
    const aFiles = (await filesIn(h.filesDir)).filter((f) => f.startsWith(schemaName(a.o.accountId)));
    expect(aFiles).toHaveLength(4);
    expect((await filesIn(filesTo)).filter((f) => f.startsWith(schemaName(a.o.accountId)))).toEqual(aFiles);
    for (const f of aFiles) expect(sha256(await readFile(join(filesTo, f)))).toBe(sha256(await readFile(join(h.filesDir, f))));
    expect((await readdir(filesTo)).sort()).toEqual([schemaName(a.o.accountId), schemaName(b.o.accountId)].sort());
    expect({ a: await everything(h.pool, a.o.accountId), b: await everything(h.pool, b.o.accountId) }).toEqual(before);
    // The counter came back with the account: the next record made there is given the number after the last one given.
    const equipmentTable = (await getTable(target.pool, a.equipment))!;
    expect(readAutoNumberConfig(equipmentTable.fields.find((f) => f.id === a.assetNo)!)).toMatchObject({ prefix: 'EQ-', next: 3 });
    expect((await target.pool.query('select count(*)::int as n from pg_indexes where indexname = $1', [autoNumberIndexName(a.assetNo)])).rows[0].n).toBe(1);
    const given = await withTransaction(target.pool, (c) => giveNumbers(c, equipmentTable, 2));
    expect(given.get(a.assetNo)).toEqual(['EQ-0003', 'EQ-0004']);
    // A record added there gets a number of its own: the sequences came too.
    const added = await target.pool.query(`insert into ${qualified(a.o.accountId, a.equipment)} (created_by, updated_by, ${columnName(a.assetNo)}) values ($1, $1, $2) returning id::int as id`, [a.o.userId, given.get(a.assetNo)![0]]);
    expect(added.rows[0].id).toBe(3);
    // Restored again, it is refused and changes nothing.
    const whole = await wholeDatabase(target.pool);
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo })).rejects.toThrow('That account is already in this database. A restore never overwrites.');
    expect(await wholeDatabase(target.pool)).toEqual(whole);
  } finally {
    await target.pool.end();
  }
});

test('an account deleted from its database is restored into it: its files are not removed after all, and the other account is untouched', async () => {
  const h = await makeHarness();
  const [a, b] = [await farm(h, 'a@example.com', ['JD 8245R', 'Kubota M7']), await farm(h, 'b@example.com', ['Case 580'])];
  const before = { a: await everything(h.pool, a.o.accountId), b: await everything(h.pool, b.o.accountId) };
  const aFiles = (await filesIn(h.filesDir)).filter((f) => f.startsWith(schemaName(a.o.accountId)));
  const bytes = new Map(await Promise.all(aFiles.map(async (f) => [f, sha256(await readFile(join(h.filesDir, f)))] as const)));
  const { dir } = await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: await tempDir() });
  // Deleted: its rows, its schema, and (by hand, as a refused restore says) its files' folder; its files are queued for removal.
  await h.pool.query('delete from core.accounts where id = $1', [a.o.accountId]);
  await h.pool.query(`drop schema ${schemaName(a.o.accountId)} cascade`);
  expect((await h.pool.query('select count(*)::int as n from core.file_removals where account_id = $1', [a.o.accountId])).rows).toEqual([{ n: 2 }]);
  await rm(join(h.filesDir, schemaName(a.o.accountId)), { recursive: true });
  // One queued removal of that file id is another account's (as an edited backup could make it): it stays queued.
  const [theirs] = (await h.pool.query<{ id: string }>('select file_id as id from core.file_removals where account_id = $1 order by file_id limit 1', [a.o.accountId])).rows;
  await h.pool.query('update core.file_removals set account_id = $1 where file_id = $2', [b.o.accountId, theirs!.id]);
  await restoreAccount({ from: dir, databaseUrl: h.databaseUrl, filesDir: h.filesDir });
  expect((await h.pool.query('select account_id, count(*)::int as n from core.file_removals group by 1')).rows).toEqual([{ account_id: b.o.accountId, n: 1 }]);
  const quiet = { warn: () => undefined, error: () => undefined };
  // That one removes the other account's key, which holds nothing; the restored account's bytes stay.
  expect(await sweepOnce(h.pool, h.files, quiet)).toEqual({ expired: 0, removed: 1, failed: 0 });
  expect({ a: await everything(h.pool, a.o.accountId), b: await everything(h.pool, b.o.accountId) }).toEqual(before);
  for (const [f, sum] of bytes) expect(sha256(await readFile(join(h.filesDir, f)))).toBe(sum);
  // The owner signs in as before.
  expect((await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@example.com', password: 'correct horse 1' } })).statusCode).toBe(200);
});

test('a backup taken while people are saving is of one moment: a write landing half way through is in none of it', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R', 'Kubota M7']);
  const before = await everything(h.pool, a.o.accountId);
  let landed = false;
  // Once the backup's moment is fixed, a record is added, another changed, and the app renamed, each committed at once.
  const landMidway = async () => {
    landed = true;
    expect((await a.call('POST', `/api/tables/${a.equipment}/records`, { values: { [a.name]: 'Fendt 942' } })).statusCode).toBe(201);
    expect((await h.app.inject({ method: 'PATCH', url: `/api/tables/${a.jobs}/records/1`, headers: { cookie: a.o.cookie }, payload: { values: { [a.cost]: '99' }, version: 1 } })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'PATCH', url: `/api/apps/${a.appId}`, headers: { cookie: a.o.cookie }, payload: { name: 'Shop renamed' } })).statusCode).toBe(200);
  };
  const watched = new Proxy(h.pool, {
    get(pool, prop) {
      if (prop !== 'connect') return Reflect.get(pool, prop, pool);
      return async () => {
        const client = await pool.connect();
        return new Proxy(client, {
          get(c, p) {
            if (p !== 'query') return Reflect.get(c, p, c);
            return async (...args: unknown[]) => {
              const result = await (c.query as (...x: unknown[]) => Promise<unknown>)(...args);
              if (typeof args[0] === 'string' && args[0].includes('pg_export_snapshot')) await landMidway();
              return result;
            };
          },
        });
      };
    },
  });
  const out = await tempDir();
  const { dir } = await backupAccount({ pool: watched, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: out });
  expect(landed).toBe(true);
  expect((await everything(h.pool, a.o.accountId)).records).not.toEqual(before.records);
  const target = await scratch(h);
  try {
    await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null });
    const restored = await everything(target.pool, a.o.accountId);
    expect({ ...restored, sequences: null }).toEqual({ ...before, sequences: null });
    // A sequence is not of any moment (Postgres never rolls one back): it is read as pg_dump reaches it, so it may be
    // past the moment by the numbers taken since. A number can be skipped, never given twice.
    expect(restored.sequences.map((s) => s.sequencename)).toEqual(before.sequences.map((s) => s.sequencename));
    for (const [i, s] of restored.sequences.entries()) expect(Number(s.last_value)).toBeGreaterThanOrEqual(Number(before.sequences[i].last_value));
  } finally {
    await target.pool.end();
  }
});

test('a restore is refused at another version, and leaves nothing when it fails half way', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const out = await tempDir();
  const { dir } = await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: out });
  const target = await scratch(h);
  const filesTo = await tempDir();
  try {
    const empty = await wholeDatabase(target.pool);
    // Another version: a migration the backup never saw.
    await target.pool.query("insert into public.schema_migrations (name) values ('999_later.sql')");
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null })).rejects.toThrow(/^This backup was made at another version of Tabulary: .*999_later\.sql/);
    await target.pool.query("delete from public.schema_migrations where name = '999_later.sql'");
    // Half way: the account's rows and its first table are in when the database refuses its second (pg_restore makes
    // tables in name order, so the one refused is the one whose name sorts last), and says how many it already holds.
    const last = [a.equipment, a.jobs].map((t) => `t_${t.replaceAll('-', '')}`).sort()[1]!;
    await target.pool.query(`create function public.refuse_jobs() returns event_trigger language plpgsql as $$
      begin if exists (select 1 from pg_event_trigger_ddl_commands() where command_tag = 'CREATE TABLE' and object_identity like '%.${last}') then
        raise exception 'no more tables (% in)', (select count(*) from pg_tables where schemaname = '${schemaName(a.o.accountId)}'); end if; end $$`);
    await target.pool.query('create event trigger refuse_jobs on ddl_command_end execute function public.refuse_jobs()');
    const withTrigger = await wholeDatabase(target.pool);
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo })).rejects.toThrow(/no more tables \(2 in\)/);
    expect(await wholeDatabase(target.pool)).toEqual(withTrigger);
    expect(await readdir(filesTo)).toEqual([]);
    await target.pool.query('drop event trigger refuse_jobs');
    await target.pool.query('drop function public.refuse_jobs()');
    expect(await wholeDatabase(target.pool)).toEqual(empty);
    // Its records' part is damaged: refused before anything is written.
    await writeFile(join(dir, 'schema.dump'), 'not a dump');
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null })).rejects.toThrow('This backup is damaged: schema.dump is not as it was written.');
    expect(await wholeDatabase(target.pool)).toEqual(empty);
    await expect(restoreAccount({ from: join(out, 'nowhere'), databaseUrl: target.url, filesDir: null })).rejects.toBeInstanceOf(RestoreRefused);
  } finally {
    await target.pool.end();
  }
});

test('a backup cut short or edited is refused, and so is one whose people already have accounts there', async () => {
  const h = await makeHarness();
  const [a, b] = [await farm(h, 'a@example.com', ['JD 8245R']), await farm(h, 'b@example.com', ['Case 580'])];
  const out = await tempDir();
  const target = await scratch(h);
  try {
    const empty = await wholeDatabase(target.pool);
    const fresh = async () => (await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: await tempDir() })).dir;
    const refused = async (dir: string, words: string | RegExp) => {
      const err = await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: out }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RestoreRefused);
      expect((err as Error).message).toMatch(words);
      expect(await wholeDatabase(target.pool)).toEqual(empty);
      expect(await readdir(out)).toEqual([]);
    };
    // Cut short.
    let dir = await fresh();
    await truncate(join(dir, 'schema.dump'), Math.floor((await stat(join(dir, 'schema.dump'))).size / 2));
    await refused(dir, 'This backup is damaged: schema.dump is not as it was written.');
    dir = await fresh();
    const lines = (await readFile(join(dir, 'core.jsonl'), 'utf8')).split('\n');
    await writeFile(join(dir, 'core.jsonl'), lines.slice(0, 3).join('\n'));
    await refused(dir, 'This backup is damaged: core.jsonl is not as it was written.');
    // A file of the account's gone, or one added.
    dir = await fresh();
    const [first] = await readdir(join(dir, 'files'));
    await rm(join(dir, 'files', first!));
    await refused(dir, `This backup is damaged: files/${first} is missing.`);
    dir = await fresh();
    await writeFile(join(dir, 'files', 'extra'), 'x');
    await refused(dir, 'This backup is damaged: files/extra is not part of it.');
    // Edited with care, the manifest's sums made to fit: rows short of what the manifest counts, and a row of another account.
    dir = await fresh();
    await rewrite(dir, 'core.jsonl', lines.filter((l) => !l.startsWith('{"t":"fields"')).join('\n'));
    await refused(dir, /^This backup is damaged: it holds \d+ rows of core\.fields where its manifest says \d+\.$/);
    dir = await fresh();
    await rewrite(dir, 'core.jsonl', lines.map((l) => l.startsWith('{"t":"apps"') ? l.replace(a.o.accountId, b.o.accountId) : l).join('\n'));
    await refused(dir, 'This backup is damaged: a row of core.apps refers to a row of core.accounts that is not in it.');
    dir = await fresh();
    await writeFile(join(dir, 'manifest.json'), (await readFile(join(dir, 'manifest.json'), 'utf8')).slice(0, 40));
    await refused(dir, 'This is not a backup Tabulary can read: its manifest.json is damaged.');
    // Someone of the account already has an account in the target.
    await target.pool.query("insert into core.accounts (id, name) values ('00000000-0000-4000-8000-000000000001', 'Other')");
    await target.pool.query("insert into core.users (id, account_id, email) values ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'A@example.com')");
    const withOther = await wholeDatabase(target.pool);
    await expect(restoreAccount({ from: await fresh(), databaseUrl: target.url, filesDir: null })).rejects.toThrow("1 of this account's people already has an account in this database.");
    expect(await wholeDatabase(target.pool)).toEqual(withOther);
  } finally {
    await target.pool.end();
  }
});

test('a backup whose manifest names a stored file wrongly is refused, and one that names them rightly is not', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const out = await tempDir();
  const target = await scratch(h);
  try {
    const empty = await wholeDatabase(target.pool);
    const fresh = async () => (await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: await tempDir() })).dir;
    const keysOf = async (dir: string) => Object.keys(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')).sha256 as object);
    const [id] = (await keysOf(await fresh())).filter((k) => /^files\/[0-9a-f-]{36}$/.test(k)).map((k) => k.slice(6));
    const bad: [string, string][] = [
      ['a path out of the folder', 'files/../x'],
      ['an upper-case id', `files/${id!.toUpperCase()}`],
      ['two thumbnail endings', `files/${id}.thumb.thumb`],
      ['a trailing newline', `files/${id}\n`],
      ['an empty name', 'files/'],
    ];
    const said: Record<string, string> = {};
    for (const [why, key] of bad) {
      const dir = await fresh();
      const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
      manifest.sha256[key] = sha256('');
      await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
      const err = await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: out }).catch((e: unknown) => e);
      said[why] = `${err instanceof RestoreRefused ? 'refused' : 'not refused'}: ${(err as Error | undefined)?.message}`;
      expect([why, await wholeDatabase(target.pool), await readdir(out)]).toEqual([why, empty, []]);
    }
    expect(said).toEqual(Object.fromEntries(bad.map(([why]) => [why, 'refused: This is not a backup Tabulary can read: its manifest.json is damaged.'])));
    // The control: a backup whose manifest names a file and its thumbnail by their lower-case ids is read and restored.
    const dir = await fresh();
    const keys = await keysOf(dir);
    expect(keys).toContain(`files/${id}`);
    expect(keys.some((k) => k.endsWith('.thumb'))).toBe(true);
    await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: out });
    expect((await target.pool.query('select count(*)::int as n from core.accounts where id = $1', [a.o.accountId])).rows[0].n).toBe(1);
    expect((await readdir(out)).length).toBeGreaterThan(0);
  } finally {
    await target.pool.end();
  }
});

test('old backups are removed after their days, but never an account’s newest', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const out = await tempDir();
  const gone = '00000000-0000-4000-8000-0000000000aa';
  for (const [account, stamp] of [[a.o.accountId, '20261101T030000000Z'], [a.o.accountId, '20261125T030000000Z'], [gone, '20261001T030000000Z'], [gone, '20261002T030000000Z']] as const) {
    await mkdir(join(out, account, stamp), { recursive: true });
    await writeFile(join(out, account, stamp, 'manifest.json'), '{}');
  }
  const now = () => new Date('2026-12-07T03:00:00Z');
  expect(await backupAll({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, outDir: out, now })).toEqual({ made: 1, failed: [] });
  expect((await readdir(join(out, a.o.accountId))).sort()).toEqual(['20261125T030000000Z', '20261207T030000000Z']);
  // An account that is no longer in the database keeps its last backup.
  expect(await readdir(join(out, gone))).toEqual(['20261002T030000000Z']);
});

test('a tool that exits well before it has been handed all its input has not failed', async () => {
  const h = await makeHarness();
  const bin = await tempDir();
  const real = execFileSync('sh', ['-c', 'command -v pg_restore'], { encoding: 'utf8' }).trim();
  await writeFile(join(bin, 'pg_restore'), `#!/bin/sh\ncase "$1" in --version) exec "${real}" --version;; esac\nexit 0\n`);
  await chmod(join(bin, 'pg_restore'), 0o755);
  const was = process.env.PG_BIN;
  process.env.PG_BIN = bin;
  try {
    const much = Readable.from((function* () { for (let i = 0; i < 400; i += 1) yield Buffer.alloc(64 * 1024, 120); })());
    await expect(pgTool('pg_restore', ['--file=-'], h.databaseUrl, { stdin: much, stdout: createWriteStream(join(bin, 'out.sql')) })).resolves.toBeUndefined();
  } finally {
    if (was === undefined) delete process.env.PG_BIN; else process.env.PG_BIN = was;
  }
});

test('the database password reaches the tools only in their environment, and never an error', async () => {
  expect(connectionFor('postgres://ops:s3cret%21pw@db.example:5433/tabulary?sslmode=require')).toEqual({ url: 'postgres://ops@db.example:5433/tabulary?sslmode=require', password: 's3cret!pw' });
  expect(connectionFor('postgres://ops@db.example/tabulary?password=s3cret')).toEqual({ url: 'postgres://ops@db.example/tabulary', password: 's3cret' });
  expect(connectionFor('postgres://ops@db.example/tabulary')).toEqual({ url: 'postgres://ops@db.example/tabulary', password: null });
  expect(redact('failed for a/b:c, given as a%2Fb%3Ac', 'a/b:c')).toBe('failed for [password], given as [password]');
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const bin = await tempDir();
  const log = join(bin, 'log');
  const real = execFileSync('sh', ['-c', 'command -v pg_dump'], { encoding: 'utf8' }).trim();
  await writeFile(join(bin, 'pg_dump'), `#!/bin/sh\necho "args: $*" >> "${log}"\necho "env: $PGPASSWORD" >> "${log}"\nexec "${real}" "$@"\n`);
  await chmod(join(bin, 'pg_dump'), 0o755);
  // A login of its own, so the password looked for is one the server really asks for and no other text of the command.
  const login = `pw_check_${process.pid}_${Date.now()}`;
  await h.pool.query(`create role ${login} login superuser password 'not-on-a-command-line'`);
  const url = new URL(h.databaseUrl);
  url.username = login;
  url.password = 'not-on-a-command-line';
  const was = process.env.PG_BIN;
  process.env.PG_BIN = bin;
  try {
    const out = await tempDir();
    await backupAccount({ pool: h.pool, databaseUrl: url.toString(), filesDir: h.filesDir, accountId: a.o.accountId, outDir: out });
    const said = await readFile(log, 'utf8');
    expect(said).toMatch(/^args: .*--snapshot=/m);
    expect(said.split('\n').filter((l) => l.startsWith('args:')).join('\n')).not.toContain('not-on-a-command-line');
    expect(said).toContain('env: not-on-a-command-line');
    // A tool that fails, saying the password, has it taken out of the error; nothing of the half-made backup is left.
    await writeFile(join(bin, 'pg_dump'), `#!/bin/sh\ncase "$1" in --version) exec "${real}" --version;; esac\necho "could not connect with $PGPASSWORD" >&2\nexit 1\n`);
    const err = await backupAccount({ pool: h.pool, databaseUrl: url.toString(), filesDir: h.filesDir, accountId: a.o.accountId, outDir: out }).then(() => new Error('made'), (e: unknown) => e as Error);
    expect(err.message).toMatch(/^pg_dump failed: could not connect with \[password\]/);
    expect(err.message).not.toContain('not-on-a-command-line');
    expect((await readdir(join(out, a.o.accountId))).length).toBe(1);
  } finally {
    if (was === undefined) delete process.env.PG_BIN; else process.env.PG_BIN = was;
    await h.pool.query(`drop role if exists ${login}`);
  }
});

/** A backup's `schema.dump` with `extra` written after its first table's statement, as someone editing the archive by hand would (its sum made to fit). */
async function inject(dir: string, extra: string | Buffer) {
  const path = join(dir, 'schema.dump');
  const buf = await readFile(path);
  const at = buf.indexOf('CREATE TABLE acct_');
  expect(buf[at - 5]).toBe(0);
  const length = buf.readInt32LE(at - 4);
  const changed = Buffer.concat([buf.subarray(at, at + length), Buffer.isBuffer(extra) ? extra : Buffer.from(extra, 'utf8')]);
  const head = Buffer.alloc(5);
  head.writeInt32LE(changed.length, 1);
  const edited = Buffer.concat([buf.subarray(0, at - 5), head, changed, buf.subarray(at + length)]);
  await writeFile(path, edited);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  manifest.sha256['schema.dump'] = sha256(edited);
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
}

test('a schema.dump edited to reach outside its account, or to run a command, is refused before anything runs; a genuine one restores', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const fresh = async () => (await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: await tempDir() })).dir;
  const target = await scratch(h);
  const filesTo = await tempDir();
  const flag = join(await tempDir(), 'ran');
  try {
    const empty = await wholeDatabase(target.pool);
    let dir = await fresh();
    await inject(dir, '\ncreate table public.injected_by_backup (x int);\n');
    const outside = await restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo }).then(() => new Error('restored'), (e: unknown) => e as Error);
    expect(outside).toBeInstanceOf(RestoreRefused);
    expect(outside.message).toMatch(/^This backup's records part holds something a restore will not run, at line \d+ of its statements: create table public\.injected_by_backup \(x int\);$/);
    expect((await target.pool.query("select to_regclass('public.injected_by_backup') as t")).rows).toEqual([{ t: null }]);
    dir = await fresh();
    await inject(dir, `\n\\! touch ${flag}\n`);
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo })).rejects.toThrow(/at line \d+ of its statements: \\! touch /);
    await expect(stat(flag)).rejects.toThrow();
    // psql and the server end a line, a `--` comment and a COPY's end mark at a carriage return too: a comment holding
    // one, and a COPY that ends at `\.` and a carriage return, would each run a statement the check never read.
    const schema = schemaName(a.o.accountId);
    // The table whose statement `inject` writes after: made by then, so a COPY into it is accepted.
    const table = /CREATE TABLE acct_[0-9a-f]{32}\.(t_[0-9a-f]{32})/.exec((await readFile(join(await fresh(), 'schema.dump'))).toString('latin1'))![1];
    for (const [extra, words] of [
      ['\n-- note\rcreate table public.injected_by_backup (x int);\n', 'a carriage return'],
      [`\nCOPY ${schema}.${table} (id, created_by, updated_by) FROM stdin;\n999\t${a.o.userId}\t${a.o.userId}\r\n\\.\r\nCREATE TABLE public.injected_by_backup (x int); /*\n\\.\n-- */\n`, 'a carriage return'],
      // Bytes that are not UTF-8 are not what the check would read.
      [Buffer.concat([Buffer.from('\n-- a'), Buffer.from([0xff, 0x0a]), Buffer.from('create table public.injected_by_backup (x int);\n')]), 'bytes that are not UTF-8'],
    ] as const) {
      dir = await fresh();
      await inject(dir, extra);
      await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: filesTo })).rejects.toThrow(new RegExp(`at line \\d+ of its statements: ${words}$`));
      expect((await target.pool.query("select to_regclass('public.injected_by_backup') as t")).rows).toEqual([{ t: null }]);
    }
    // pg_restore itself stops a definition at a NUL (seen with 16.15), so one never reaches the statements from an
    // archive; the check refuses one all the same, as psql would read a line holding one short.
    expect(() => checkStatements(Buffer.from('\\restrict k\n-- a\u0000b\n\\unrestrict k\n'), schema)).toThrow(/at line 2 of its statements: a NUL byte$/);
    expect(() => checkStatements(Buffer.from('\\restrict k\n-- a\n\\unrestrict k\n'), schema)).not.toThrow();
    expect(() => checkStatements(Buffer.from('\ufeff\\restrict k\n\\unrestrict k\n'), schema)).toThrow(/at line 1 of its statements/);
    expect(await wholeDatabase(target.pool)).toEqual(empty);
    expect(await readdir(filesTo)).toEqual([]);
    // Whatever client encoding the operator's environment names when the backup is made and when it is restored, the
    // backup's statements are UTF-8 and it restores.
    const encoding = process.env.PGCLIENTENCODING;
    process.env.PGCLIENTENCODING = 'LATIN1';
    try {
      await restoreAccount({ from: await fresh(), databaseUrl: target.url, filesDir: filesTo });
    } finally {
      if (encoding === undefined) delete process.env.PGCLIENTENCODING; else process.env.PGCLIENTENCODING = encoding;
    }
    expect((await target.pool.query('select count(*)::int as n from core.accounts')).rows).toEqual([{ n: 1 }]);
  } finally {
    await target.pool.end();
  }
});

test('client tools too old to keep a backup from running psql commands are refused', async () => {
  expect(tooOldToRestore('pg_restore', 16, 9)).toBe("pg_restore 16.9 is too old to restore a backup safely: 16.10 is the first that keeps a backup's statements from running as psql's own commands. Install the newest PostgreSQL 16 client tools.");
  expect(tooOldToRestore('psql', 17, 5)).toMatch(/^psql 17\.5 is too old/);
  expect([tooOldToRestore('psql', 16, 10), tooOldToRestore('pg_restore', 17, 6), tooOldToRestore('psql', 18, 0), tooOldToRestore('pg_dump', 16, 1)]).toEqual([null, null, null, null]);
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const { dir } = await backupAccount({ pool: h.pool, databaseUrl: h.databaseUrl, filesDir: h.filesDir, accountId: a.o.accountId, outDir: await tempDir() });
  const bin = await tempDir();
  const real = execFileSync('sh', ['-c', 'command -v pg_restore'], { encoding: 'utf8' }).trim();
  await writeFile(join(bin, 'pg_restore'), `#!/bin/sh\ncase "$1" in --version) echo "pg_restore (PostgreSQL) 16.9";; *) exec "${real}" "$@";; esac\n`);
  await chmod(join(bin, 'pg_restore'), 0o755);
  const target = await scratch(h);
  const was = process.env.PG_BIN;
  process.env.PG_BIN = bin;
  try {
    const empty = await wholeDatabase(target.pool);
    await expect(restoreAccount({ from: dir, databaseUrl: target.url, filesDir: null })).rejects.toThrow(/pg_restore 16\.9 is too old to restore a backup safely/);
    expect(await wholeDatabase(target.pool)).toEqual(empty);
  } finally {
    if (was === undefined) delete process.env.PG_BIN; else process.env.PG_BIN = was;
    await target.pool.end();
  }
});

test('the two commands: one line a table, a last line of what was made, and exit 0 or 1', async () => {
  const h = await makeHarness();
  const a = await farm(h, 'a@example.com', ['JD 8245R']);
  const here = await tempDir();
  const tsx = join(process.cwd(), '..', 'node_modules', '.bin', 'tsx');
  const env = { ...process.env, DATABASE_URL: h.databaseUrl, FILES_DIR: h.filesDir, PUBLIC_URL: 'http://localhost:5173', TABULARY_DEV: '', PAYMENTS: 'standin', INIT_CWD: here };
  const run = (script: string, args: string[]) => new Promise<{ code: number; out: string[]; err: string }>((done) => {
    execFile(tsx, [`src/ops/${script}.ts`, ...args], { env, encoding: 'utf8' }, (error, stdout, stderr) =>
      done({ code: error ? Number(error.code ?? 1) : 0, out: stdout.trim().split('\n'), err: stderr }));
  });
  const id = a.o.accountId;
  const one = await run('backup', ['--account', id, '--out', 'nightly']);
  expect(one.code).toBe(0);
  expect(one.out).toContain(`${id}  core.accounts  1`);
  expect(one.out.at(-1)).toMatch(new RegExp(`^Backed up "Farm of a@example\\.com" \\(${id}\\) to ${here}/nightly/${id}/\\d{8}T\\d{9}Z\\.$`));
  expect(await run('backup', ['--account', id, '--keep-days', '3', '--out', 'nightly'])).toMatchObject({ code: 1, err: expect.stringContaining('Usage: npm run backup') });
  const all = await run('backup', ['--all', '--out', 'nightly']);
  expect([all.code, all.out.at(-1)]).toEqual([0, `Made 1 backup in ${here}/nightly; none failed.`]);
  const [stamp] = (await readdir(join(here, 'nightly', id))).sort();
  const target = await scratch(h);
  try {
    const withPassword = new URL(target.url);
    withPassword.password = 'secret';
    expect(await run('restore', ['--from', `nightly/${id}/${stamp}`, '--to', withPassword.toString()])).toMatchObject({ code: 1, err: expect.stringContaining('Put the database password in PGPASSWORD, not in --to') });
    const name = new URL(target.url).pathname.slice(1);
    const restored = await run('restore', ['--from', `nightly/${id}/${stamp}`, '--to', name]);
    expect([restored.code, restored.out.at(-1)]).toEqual([0, `Restored "Farm of a@example.com" (${id}) into ${name}, without its files.`]);
    expect(await run('restore', ['--from', `nightly/${id}/${stamp}`, '--to', name])).toMatchObject({ code: 1, err: 'Nothing was restored: That account is already in this database. A restore never overwrites.\n' });
  } finally {
    await target.pool.end();
  }
});
