import { randomUUID } from 'node:crypto';
import type { Condition, Me } from '@shortline/shared';
import { PERSON_CANT } from '@shortline/shared/roles';
import { resolveAppContext } from '../src/access/context.js';
import { addAdmin, deleteApp } from '../src/apps/service.js';
import { cellOf, type ExportRecord } from '../src/export/rows.js';
import { createReport, previewReport, readReport, updateReport } from '../src/reports/service.js';
import { addField, createTable, deleteField, deleteTable, setLabelField } from '../src/schema/service.js';
import { columnName, qualified, quoteIdent, schemaName, tableName, userIndexName } from '../src/tenant/names.js';
import { buildCrew } from './crew.js';
import { trackHarnesses, type Harness } from './harness.js';
import { buildWorkshop, list, summary } from './reporting.js';

const makeHarness = trackHarnesses();
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const PICK = 'Pick a person from the list';

/** The workshop with a person field on Work Orders, the owner named Ben Calaway, and Dana Reyes an App admin. */
async function setup(make: () => Promise<Harness> = makeHarness) {
  const w = await buildWorkshop(make);
  const assigned = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Assigned To', type: 'user' })).id;
  await w.reload();
  const dana = await w.h.invitedMember(w.cookie, 'dana@example.com');
  await w.h.pool.query('update core.users set name = v.name from (values ($1::uuid, $2), ($3::uuid, $4)) as v(id, name) where core.users.id = v.id',
    [w.ctx.userId, 'Ben Calaway', dana.userId, 'Dana Reyes']);
  await addAdmin(w.h.pool, w.appId, dana.userId);
  const me: Me = { userId: dana.userId, email: 'dana@example.com', accountId: w.ctx.accountId, accountName: 'Test Farm', isOwner: false };
  const order = (title: string, who: string | null) => w.store.create(w.ctx, w.workOrders, { [w.f.title]: title, [assigned]: who });
  return { w, assigned, dana, danaCtx: await resolveAppContext(w.h.pool, me, w.appId), order };
}

test('a person field is an indexed uuid column with no reference to the users; deleting the field drops both', async () => {
  const { w, assigned } = await setup();
  const column = async () => (await w.h.pool.query<{ data_type: string }>(
    'select data_type from information_schema.columns where table_schema = $1 and table_name = $2 and column_name = $3',
    [schemaName(w.ctx.accountId), tableName(w.workOrders.id), columnName(assigned)])).rows.map((r) => r.data_type);
  const index = async () => (await w.h.pool.query('select 1 from pg_indexes where indexname = $1', [userIndexName(assigned)])).rowCount;
  const references = async () => (await w.h.pool.query(
    `select 1 from pg_constraint where contype = 'f' and confrelid = 'core.users'::regclass and conrelid = $1::regclass`,
    [qualified(w.ctx.accountId, w.workOrders.id)])).rowCount;
  expect([await column(), await index(), await references()]).toEqual([['uuid'], 1, 0]);
  for (const extra of [{ config: { targetTableId: w.equipment.id } }, { options: ['a'] }]) {
    await expect(addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Who', type: 'user', ...extra } as never)).rejects.toMatchObject({ code: 'invalid' });
  }
  // A person field can't name records.
  await expect(setLabelField(w.h.pool, w.ctx, w.workOrders.id, assigned))
    .rejects.toMatchObject({ code: 'invalid', fields: { labelFieldId: PERSON_CANT.nameRecords } });
  await deleteField(w.h.pool, w.ctx, assigned);
  expect([await column(), await index()]).toEqual([[], 0]);
});

test('adding and deleting a person field, its table and its app wait for no one using the users table', async () => {
  // A statement that waited for a lock would be cut off after this long, and its step answer that the app is changing,
  // rather than hang the test.
  const { w, assigned } = await setup(() => makeHarness({ statementTimeoutMs: 3_000 }));
  const yard = await createTable(w.h.pool, w.ctx, 'Yard');
  await addField(w.h.pool, w.ctx, yard.id, { name: 'Boss', type: 'user' });
  const helper = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Helper', type: 'user' })).id;
  // A sign-up or a change of name in progress: it holds the users table against any change to it.
  const holder = await w.h.pool.connect();
  const outcomes: Record<string, string> = {};
  try {
    await holder.query('begin');
    await holder.query('lock table core.users in row exclusive mode');
    await holder.query('select 1 from core.users limit 1');
    // Each step is tried whatever the one before it did, so every step that would wait (one adding a reference to the
    // users table, say) is named on its own.
    const steps: [string, () => Promise<unknown>][] = [
      ['add a person field', () => addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Second', type: 'user' })],
      ['delete a person field', () => deleteField(w.h.pool, w.ctx, helper)],
      ['delete another', () => deleteField(w.h.pool, w.ctx, assigned)],
      ['delete a table with one', () => deleteTable(w.h.pool, w.ctx, yard.id)],
      ['delete the app', () => deleteApp(w.h.pool, w.appId)],
    ];
    for (const [step, run] of steps) outcomes[step] = await run().then(() => 'done', (err: Error) => err.message);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  expect(outcomes).toEqual({
    'add a person field': 'done', 'delete a person field': 'done', 'delete another': 'done', 'delete a table with one': 'done', 'delete the app': 'done',
  });
  expect((await w.h.pool.query('select 1 from core.apps where id = $1', [w.appId])).rowCount).toBe(0);
});

test('a person is written by id and read by name; only a person of this app can be picked', async () => {
  const { w, assigned, dana, order } = await setup();
  const made = await order('Brakes', dana.userId.toUpperCase());
  expect(made.values[assigned]).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  expect((await w.store.get(w.ctx, w.workOrders, made.id)).values[assigned]).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  const outsider = await w.h.invitedMember(w.cookie, 'temp@example.com');       // of the account, with no place in the app
  const stranger = await w.h.signUpVerified();                                   // of another account
  for (const bad of ['nobody', 7, true, outsider.userId, stranger.userId, randomUUID()]) {
    await expect(order('X', bad as string), String(bad)).rejects.toMatchObject({ code: 'invalid', fields: { [assigned]: PICK } });
    await expect(w.store.update(w.ctx, w.workOrders, made.id, 1, { [assigned]: bad })).rejects.toMatchObject({ code: 'invalid', fields: { [assigned]: PICK } });
  }
  // Every message of a save comes together.
  await expect(w.store.create(w.ctx, w.workOrders, { [assigned]: outsider.userId, [w.f.cost]: 'lots' }))
    .rejects.toMatchObject({ fields: { [assigned]: PICK, [w.f.cost]: 'Enter a number' } });
  for (const none of ['', null]) expect((await w.store.update(w.ctx, w.workOrders, made.id, (await w.store.get(w.ctx, w.workOrders, made.id)).version, { [assigned]: none })).values[assigned]).toBeNull();
  // Someone who has given no name is shown by their email.
  await w.h.pool.query('update core.users set name = null where id = $1', [dana.userId]);
  expect((await order('Tyres', dana.userId)).values[assigned]).toEqual({ id: dana.userId, label: 'dana@example.com' });
});

test('someone who leaves the app keeps the records that name them, by name; someone who no longer exists reads as no one', async () => {
  const { w, assigned, dana, order } = await setup();
  const made = await order('Brakes', dana.userId);
  await w.h.pool.query('delete from core.app_admins where user_id = $1', [dana.userId]);
  expect((await w.store.get(w.ctx, w.workOrders, made.id)).values[assigned]).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  // Still named, but no longer to be picked.
  await expect(w.store.update(w.ctx, w.workOrders, made.id, made.version, { [assigned]: dana.userId }))
    .rejects.toMatchObject({ code: 'invalid', fields: { [assigned]: PICK } });
  await w.h.pool.query('delete from core.users where id = $1', [dana.userId]);
  expect((await w.store.get(w.ctx, w.workOrders, made.id)).values[assigned]).toBeNull();
  const titles = async (conditions: Condition[]) => (await w.store.reportPage(w.ctx, w.workOrders,
    list({ filter: { match: 'all', conditions }, columns: [w.f.title] }), 1)).records.map((r) => r.values[w.f.title]);
  expect([await titles([c(assigned, 'empty')]), await titles([c(assigned, 'is', { id: dana.userId, label: null })])]).toEqual([['Brakes'], []]);
  expect((await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: assigned, bucket: null, dir: 'asc' }] }))).groups
    .map((g) => [g.label, g.value, g.count])).toEqual([['(empty)', null, 1]]);
  // An id of the same shape written straight into another account's name cannot be read back as that person.
  const stranger = await w.h.signUpVerified();
  await w.h.pool.query(`update ${qualified(w.ctx.accountId, w.workOrders.id)} set ${quoteIdent(columnName(assigned))} = $1 where id = $2`, [stranger.userId, made.id]);
  expect((await w.store.get(w.ctx, w.workOrders, made.id)).values[assigned]).toBeNull();
});

test('is me is judged for the person asking; a person field is filtered, sorted and grouped by the name', async () => {
  const { w, assigned, dana, danaCtx, order } = await setup();
  await order('A', w.ctx.userId);
  await order('B', dana.userId);
  await order('C', dana.userId);
  await order('D', null);
  const titles = async (ctx: typeof w.ctx, conditions: Condition[], sort = w.f.title) => (await w.store.reportPage(ctx, w.workOrders,
    list({ filter: { match: 'all', conditions }, columns: [w.f.title, assigned], sort: [{ fieldId: sort, dir: 'asc' }, { fieldId: w.f.title, dir: 'asc' }] }), 1))
    .records.map((r) => r.values[w.f.title]);
  expect(await titles(w.ctx, [c(assigned, 'isMe')])).toEqual(['A']);
  expect(await titles(danaCtx, [c(assigned, 'isMe')])).toEqual(['B', 'C']);
  expect(await titles(danaCtx, [c(assigned, 'isNotMe')])).toEqual(['A', 'D']);
  expect(await titles(w.ctx, [c(assigned, 'is', { id: dana.userId, label: null })])).toEqual(['B', 'C']);
  expect(await titles(w.ctx, [c(assigned, 'isNot', { id: dana.userId, label: null })])).toEqual(['A', 'D']);
  expect([await titles(w.ctx, [c(assigned, 'empty')]), await titles(w.ctx, [c(assigned, 'notEmpty')])]).toEqual([['D'], ['A', 'B', 'C']]);
  // Sorted by the name, no one last: Ben, Dana, Dana, none.
  expect(await titles(w.ctx, [], assigned)).toEqual(['A', 'B', 'C', 'D']);
  expect((await w.store.list(w.ctx, w.workOrders, { sort: assigned, dir: 'desc' })).items.map((r) => r.values[w.f.title]).slice(0, 2).sort()).toEqual(['B', 'C']);
  // Grouped by the person, in the order of the names; a group's value is the person's id.
  const by = { fieldId: assigned, bucket: null, dir: 'asc' as const };
  expect((await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [by], values: [] }))).groups.map((g) => [g.label, g.value, g.count]))
    .toEqual([['Ben Calaway', w.ctx.userId, 1], ['Dana Reyes', dana.userId, 2], ['(empty)', null, 1]]);
  expect((await w.store.reportPage(w.ctx, w.workOrders, list({ columns: [w.f.title], groupBy: by }), 1)).groups!.map((g) => [g.label, g.count]))
    .toEqual([['Ben Calaway', 1], ['Dana Reyes', 2], ['(empty)', 1]]);
  // A summary and a file are judged for the person asking too.
  const mine = { match: 'all' as const, conditions: [c(assigned, 'isMe')] };
  expect((await w.store.summarise(danaCtx, w.workOrders, summary({ filter: mine, groups: [by] }))).groups.map((g) => [g.label, g.count]))
    .toEqual([['Dana Reyes', 2]]);
  const exported = await w.store.reportRecords(danaCtx, w.workOrders, list({ filter: mine, columns: [w.f.title, assigned] }), async (records) => {
    const rows: ExportRecord[] = [];
    for await (const batch of records.batches()) rows.push(...batch);
    return rows.map((r) => records.fields.map((f, i) => cellOf(r.values[f.id] ?? null, records.kinds[i]!)));
  });
  expect(exported).toEqual([[{ t: 'text', v: 'B' }, { t: 'text', v: 'Dana Reyes' }], [{ t: 'text', v: 'C' }, { t: 'text', v: 'Dana Reyes' }]]);
});

test('each record read looks a person up once for its value and name, and a sort by the person once more for its key', async () => {
  const { w, assigned, dana, order } = await setup();
  const helper = (await addField(w.h.pool, w.ctx, w.workOrders.id, { name: 'Helper', type: 'user' })).id;
  await w.reload();
  await w.store.create(w.ctx, w.workOrders, { [w.f.title]: 'A', [assigned]: dana.userId, [helper]: w.ctx.userId });
  await order('B', null);
  const sent = vi.spyOn(w.h.pool, 'query');
  const lookups = () => sent.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes(`r.${quoteIdent(columnName(assigned))}`))
    .map((sql) => sql.split('from core.users').length - 1);
  try {
    const page = await w.store.list(w.ctx, w.workOrders, { sort: assigned });
    expect(page.items.map((r) => [r.values[assigned], r.values[helper]])).toEqual([
      [{ id: dana.userId, label: 'Dana Reyes' }, { id: w.ctx.userId, label: 'Ben Calaway' }], [null, null]]);
    // One statement: one lookup for each of the two person fields, which gives the value and its name, and one more for
    // the sort key. The name of a value is looked up for the page kept, the sort key for every record sorted.
    expect(lookups()).toEqual([3]);
    sent.mockClear();
    await w.store.list(w.ctx, w.workOrders, { sort: w.f.title });
    expect(lookups()).toEqual([2]);
  } finally {
    sent.mockRestore();
  }
});

test('two people of one name are two groups, in the order of their ids', async () => {
  const { w, assigned, dana, order } = await setup();
  await w.h.pool.query('update core.users set name = $2 where id = $1', [w.ctx.userId, 'Dana Reyes']);
  await order('A', w.ctx.userId);
  await order('B', dana.userId);
  await order('C', dana.userId);
  const groups = (await w.store.summarise(w.ctx, w.workOrders, summary({ groups: [{ fieldId: assigned, bucket: null, dir: 'asc' }] }))).groups;
  const ids = [w.ctx.userId, dana.userId].sort();
  expect(groups.map((g) => [g.label, g.value, g.count]))
    .toEqual(ids.map((id) => ['Dana Reyes', id, id === dana.userId ? 2 : 1]));
});

test('a report names the person a condition points at; one who is no longer of the app is refused on save and reads as gone', async () => {
  const { w, assigned, dana } = await setup();
  const body = (id: string) => ({ name: `For ${id.slice(0, 4)}`, ...list({ columns: [w.f.title], filter: { match: 'all', conditions: [c(assigned, 'is', { id, label: 'whatever was sent' })] } }) });
  const made = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body(dana.userId.toUpperCase()));
  expect(made.filter.conditions[0]!.value).toEqual({ id: dana.userId, label: 'Dana Reyes' });
  expect((await w.h.pool.query('select definition from core.reports where id = $1', [made.id])).rows[0].definition.filter.conditions[0].value)
    .toEqual({ id: dana.userId, label: null });
  const outsider = await w.h.invitedMember(w.cookie, 'temp@example.com');
  const gone = { code: 'invalid', fields: { 'filter.0': 'That person is no longer in this app' } };
  await expect(createReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body(outsider.userId))).rejects.toMatchObject(gone);
  await expect(updateReport(w.h.pool, w.store, w.ctx, made.id, { ...body(outsider.userId), version: made.version })).rejects.toMatchObject(gone);
  await expect(previewReport(w.h.pool, w.store, w.ctx, w.workOrders.id, body(randomUUID()), 1)).rejects.toMatchObject(gone);
  await w.h.pool.query('delete from core.app_admins where user_id = $1', [dana.userId]);
  expect((await readReport(w.h.pool, w.store, w.ctx, made.id)).report.filter.conditions[0]!.value).toEqual({ id: dana.userId, label: null });
  // `is me` is kept as itself, never as the person who saved it.
  const mine = await createReport(w.h.pool, w.store, w.ctx, w.workOrders.id,
    { name: 'Mine', ...list({ columns: [w.f.title], filter: { match: 'all', conditions: [c(assigned, 'isMe')] } }) });
  expect((await w.h.pool.query('select definition from core.reports where id = $1', [mine.id])).rows[0].definition.filter.conditions)
    .toEqual([{ fieldId: assigned, op: 'isMe', value: null }]);
});

test("a page of records looks up the names of the people of that page, not of every record the statement passes over", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const t = qualified(w.ctx.accountId, w.workOrders.id);
  await w.h.pool.query(`insert into ${t} (created_by, updated_by, ${quoteIdent(columnName(w.f.title))}, ${quoteIdent(columnName(k.assigned))})
    select $2::uuid, $2::uuid, 'Job ' || g, $1::uuid from generate_series(1, 300) g`, [k.people.dana.userId, w.ctx.userId]);
  // The statement the list sends, run again under explain: how many times the people's names are looked up.
  const lookups = async (sort: string) => {
    const sent: { sql: string; values: unknown[] }[] = [];
    const query = w.h.pool.query.bind(w.h.pool) as (...a: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(w.h.pool, 'query').mockImplementation((async (...a: unknown[]) => {
      sent.push({ sql: String(a[0]), values: (a[1] ?? []) as unknown[] });
      return query(...a);
    }) as never);
    let page;
    try {
      page = await w.store.list(w.ctx, w.workOrders, { limit: 5, sort, dir: 'asc' });
    } finally {
      spy.mockRestore();
    }
    expect(page.items.at(-1)!.values[k.assigned]).toEqual({ id: k.people.dana.userId, label: 'Dana Reyes' });
    const statement = sent.find((s) => s.sql.includes(' limit '))!;
    const plan = (await w.h.pool.query(`explain (analyze, format json) ${statement.sql}`, statement.values)).rows[0]['QUERY PLAN'];
    let loops = 0;
    const walk = (node: { 'Relation Name'?: string; 'Actual Loops': number; Plans?: unknown[] }) => {
      if (node['Relation Name'] === 'users') loops += node['Actual Loops'];
      for (const child of node.Plans ?? []) walk(child as typeof node);
    };
    walk(plan[0].Plan);
    return loops;
  };
  // A page of five, sorted by Title: the names of the six records read (five and one to know there is more).
  expect(await lookups(w.f.title)).toBeLessThanOrEqual(6);
  // Sorted by the person, the name is the sort key, so every record's is looked up.
  expect(await lookups(k.assigned)).toBeGreaterThanOrEqual(300);
});
