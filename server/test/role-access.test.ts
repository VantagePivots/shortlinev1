import { randomUUID } from 'node:crypto';
import { ReadGate } from '../src/records/readGate.js';
import pg from 'pg';
import type { Condition, Filter } from '@shortline/shared';
import { SEE_AS_HEADER } from '@shortline/shared/roles';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext, resolveTableContext } from '../src/access/context.js';
import { ruleFragment } from '../src/access/roleAccess.js';
import { addAdmin, removeAdmin } from '../src/apps/service.js';
import { createAutomation } from '../src/automations/service.js';
import { holdPlace, setMemberRole } from '../src/accounts/people.js';
import { Params } from '../src/records/params.js';
import { deleteRole, readRole, updateRole } from '../src/roles/service.js';
import { addField, getTable, updateField } from '../src/schema/service.js';
import type { PoolClient } from '../src/db.js';
import { columnName, qualified, quoteIdent } from '../src/tenant/names.js';
import { buildCrew } from './crew.js';
import { storedFile } from './files.js';
import { trackHarnesses } from './harness.js';
import { list, summary, watchConnections } from './reporting.js';

const makeHarness = trackHarnesses();
const c = (fieldId: string, op: Condition['op'], value: unknown = null): Condition => ({ fieldId, op, value }) as Condition;
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found' } };

test('the owner and an App admin are as before; a role holder is a member with what the role gives each table', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  expect(w.ctx).toEqual({ userId: w.ctx.userId, accountId: w.ctx.accountId, appId: w.appId, role: 'owner' });
  const ctx = await k.ctxOf(k.people.miguel);
  expect(ctx).toMatchObject({ userId: k.people.miguel.userId, role: 'member', member: { roleId: k.roles.crew.id, roleName: 'Shop crew', me: k.people.miguel.userId, seeingAs: false } });
  const wo = w.workOrders.id;
  const col = quoteIdent(columnName(k.assigned));
  const decisions = Object.fromEntries(await Promise.all((['view', 'add', 'change', 'delete', 'export', 'design'] as const).map(async (a) => [a, await authorize(ctx, a, wo)])));
  expect(Object.fromEntries(Object.entries(decisions).map(([a, d]) => [a, (d as { allowed: boolean }).allowed])))
    .toEqual({ view: true, add: false, change: true, delete: false, export: true, design: false });
  // Hidden: Cost by the role, Doubled because it reads Cost. The rule is one comparison over the table's own column.
  expect(decisions.change).toEqual({ allowed: true, hiddenFieldIds: new Set([w.f.cost, w.f.doubled]), readOnlyFieldIds: new Set([w.f.due]),
    recordFilter: { sql: `(${col} = ?::uuid)`, params: [k.people.miguel.userId] } });
  expect(decisions.view).toEqual(decisions.change);
  // Equipment: viewed only, and its rollup of Cost goes with Cost.
  const eq = await authorize(ctx, 'view', w.equipment.id);
  expect([eq.allowed, [...eq.hiddenFieldIds], eq.recordFilter, (await authorize(ctx, 'export', w.equipment.id)).allowed]).toEqual([true, [k.totalCost], null, false]);
  // The app can be opened and not designed; a table the role does not name allows nothing.
  expect([(await authorize(ctx, 'view', null)).allowed, (await authorize(ctx, 'design', null)).allowed, (await authorize(ctx, 'add', null)).allowed]).toEqual([true, false, false]);
  const parts = (await k.as(w)('POST', `/api/apps/${w.appId}/tables`, { name: 'Parts' })).json().id as string;
  expect((await authorize(await k.ctxOf(k.people.miguel), 'view', parts)).allowed).toBe(false);
  // A role that adds, with a rule that asks for me, fills the person field.
  const adds = await updateRole(w.h.pool, w.ctx, k.roles.crew.id, { ...k.roles.crew, tables: { ...k.roles.crew.tables, [wo]: { ...k.roles.crew.tables[wo]!, add: true } } }, new ReadGate());
  expect(adds.version).toBe(2);
  expect((await authorize(await k.ctxOf(k.people.miguel), 'add', wo)).fill).toEqual({ fieldIds: [k.assigned], userId: k.people.miguel.userId });
  expect((await authorize(await k.ctxOf(k.people.miguel), 'change', wo)).fill).toBeUndefined();
});

test('a rule as SQL: every condition of every kind has exactly as many placeholders as values, over unqualified columns, and runs', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const table = (await getTable(w.h.pool, w.workOrders.id))!;
  const env = { accountId: w.ctx.accountId, today: '2026-12-08', me: k.people.miguel.userId };
  const each: Condition[] = [
    c(w.f.title, 'is', 'what? $1 ?'), c(w.f.title, 'isNot', 'x'), c(w.f.title, 'contains', '%?_'), c(w.f.title, 'notContains', 'x'), c(w.f.title, 'startsWith', '?'),
    c(w.f.title, 'empty'), c(w.f.title, 'notEmpty'), c(w.f.cost, 'eq', '1'), c(w.f.cost, 'ne', '1'), c(w.f.cost, 'gt', '1'), c(w.f.cost, 'lte', '1'), c(w.f.cost, 'empty'),
    c(w.f.due, 'is', { period: 'thisMonth' }), c(w.f.due, 'before', { date: '2026-12-01' }), c(w.f.due, 'onOrAfter', { period: 'lastDays', days: 30 }), c(w.f.due, 'notEmpty'),
    c(w.f.done, 'checked'), c(w.f.done, 'notChecked'), c(w.f.status, 'is', 'Open'), c(w.f.status, 'isNot', 'Done'), c(w.f.status, 'anyOf', ['Open', 'Waiting']), c(w.f.status, 'empty'),
    c(w.f.machine, 'is', { id: w.m.jd.id, label: null }), c(w.f.machine, 'isNot', { id: w.m.jd.id, label: null }), c(w.f.machine, 'empty'),
    c(k.assigned, 'isMe'), c(k.assigned, 'isNotMe'), c(k.assigned, 'is', { id: k.people.dana.userId, label: null }), c(k.assigned, 'empty'), c(k.assigned, 'notEmpty'),
  ];
  for (const match of ['all', 'any'] as const) {
    for (const rule of [...each.map((one): Filter => ({ match, conditions: [one] })), { match, conditions: each }]) {
      const fragment = ruleFragment(rule, table, env)!;
      expect((fragment.sql.match(/\?/g) ?? []).length, fragment.sql).toBe(fragment.params.length);
      expect(fragment.sql).not.toMatch(/\$\d|\br\.|\bt\.|\bc\./);
      const p = new Params();
      // It stands in a statement with no alias, as a delete has it, and beside another bound value.
      const n = await w.h.pool.query(`select count(*)::int as n from ${qualified(w.ctx.accountId, table.id)} where id > ${p.add(0)}::bigint and ${p.fragment(fragment)}`, p.values);
      expect(n.rows[0]!.n).toBeGreaterThanOrEqual(0);
    }
  }
  expect(ruleFragment({ match: 'all', conditions: [] }, table, env)).toBeNull();
  // One positive condition of an `all` rule is bare; a negation, and any condition of an `any` rule, is not.
  const a = quoteIdent(columnName(k.assigned));
  expect(ruleFragment({ match: 'all', conditions: [c(k.assigned, 'isMe'), c(k.assigned, 'isNotMe')] }, table, env))
    .toEqual({ sql: `(${a} = ?::uuid and not coalesce(${a} = ?::uuid, false))`, params: [env.me, env.me] });
  expect(ruleFragment({ match: 'any', conditions: [c(k.assigned, 'isMe')] }, table, env)!.sql).toBe(`(coalesce(${a} = ?::uuid, false))`);
  // A rule on a field a rule cannot use is a fault, never a rule that matches everything.
  expect(() => ruleFragment({ match: 'all', conditions: [c(w.f.doubled, 'gt', '1')] }, table, env)).toThrow();
});

test('a rule that no longer fits its table hides the table, never shows it whole', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const damage = (records: unknown) => w.h.pool.query(`update core.roles set definition = jsonb_set(definition, $2::text[], $3::jsonb) where id = $1`,
    [k.roles.crew.id, ['tables', wo, 'records'], JSON.stringify(records)]);
  const miguel = k.as(k.people.miguel);
  expect((await miguel('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(2);
  for (const records of [
    { match: 'all', conditions: [c('00000000-0000-4000-8000-000000000000', 'notEmpty')] },   // a field that is gone
    { match: 'all', conditions: [c(w.f.doubled, 'gt', '1')] },                                // a formula
    { match: 'all', conditions: [c(w.f.cost, 'gt', '1')] },                                   // a field the role hides
    { match: 'all', conditions: [c(k.assigned, 'is', 'not a person')] }, 'everything', { match: 'all' },
  ]) {
    await damage(records);
    const res = await miguel('GET', `/api/tables/${wo}/records`);
    expect([JSON.stringify(records), res.statusCode, res.json()]).toEqual([JSON.stringify(records), 404, NOT_FOUND]);
    // The other table of the role is untouched.
    expect((await miguel('GET', `/api/tables/${w.equipment.id}/records`)).statusCode).toBe(200);
  }
  await damage(null);
  expect((await miguel('GET', `/api/tables/${wo}/records`)).json().items).toHaveLength(4);
});

test('a role is read as it fits the app now: what reads a table closed by its rule is hidden, and a damaged entry closes only its table', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const [wo, eq] = [w.workOrders.id, w.equipment.id];
  const miguel = k.as(k.people.miguel);
  const setEntry = (entry: unknown) => w.h.pool.query(`update core.roles set definition = jsonb_set(definition, $2::text[], $3::jsonb) where id = $1`,
    [k.roles.crew.id, ['tables', wo], JSON.stringify(entry)]);
  const entry = { add: false, change: true, delete: false, export: true, fields: {}, records: { match: 'all', conditions: [c(k.assigned, 'isMe')] } };
  const equipmentFields = async () => Object.keys((await miguel('GET', `/api/tables/${eq}/records`)).json().items[0].values as object).sort();
  // With Cost shown, Equipment's Total cost reads only what the role opens, and is received.
  await setEntry(entry);
  expect((await authorize(await k.ctxOf(k.people.miguel), 'view', eq)).hiddenFieldIds).toEqual(new Set());
  expect(await equipmentFields()).toEqual([w.f.make, w.f.name, k.totalCost].sort());
  // Once Work Orders' rule no longer fits, the table is closed, and so is everything that reads it.
  await setEntry({ ...entry, records: { match: 'all', conditions: [c(w.f.doubled, 'gt', '1')] } });
  const closed = await k.ctxOf(k.people.miguel);
  expect([...closed.member!.tables.keys()]).toEqual([eq]);
  expect((await authorize(closed, 'view', eq)).hiddenFieldIds).toEqual(new Set([k.totalCost]));
  expect(await equipmentFields()).toEqual([w.f.make, w.f.name].sort());
  // An entry damaged anywhere closes that table and never fails a request.
  for (const damaged of [{ ...entry, fields: 'everything' }, { ...entry, fields: [] }, { ...entry, fields: { [w.f.cost]: 'shown' } },
    { ...entry, change: 'yes' }, (({ export: _, ...rest }) => rest)(entry), { ...entry, records: { match: 'all', conditions: [null] } }, 'all', null, []]) {
    await setEntry(damaged);
    const res = await miguel('GET', `/api/tables/${wo}/records`);
    expect([JSON.stringify(damaged), res.statusCode, res.json()]).toEqual([JSON.stringify(damaged), 404, NOT_FOUND]);
    expect([JSON.stringify(damaged), (await miguel('GET', `/api/tables/${eq}/records`)).statusCode]).toEqual([JSON.stringify(damaged), 200]);
  }
  // A body damaged as a whole names no table: the app opens, and none of its tables does.
  for (const definition of ['[]', '"x"', '{"tables": []}', '{}']) {
    await w.h.pool.query('update core.roles set definition = $2::jsonb where id = $1', [k.roles.crew.id, definition]);
    expect([definition, (await k.ctxOf(k.people.miguel)).member!.tables.size]).toEqual([definition, 0]);
    for (const table of [wo, eq]) expect([definition, (await miguel('GET', `/api/tables/${table}/records`)).statusCode]).toEqual([definition, 404]);
    expect((await miguel('GET', `/api/apps/${w.appId}/people`)).statusCode).toBe(200);
  }
});

test('a stored rule judged against the fields as they are now: a field whose kind changed or a choice that was removed closes the table', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const miguel = k.as(k.people.miguel);
  const records = `/api/tables/${wo}/records`;
  const titles = async () => {
    const res = await miguel('GET', records);
    return res.statusCode === 200 ? (res.json().items as { values: Record<string, unknown> }[]).map((r) => r.values[w.f.title]).sort() : res.statusCode;
  };
  const withRule = async (conditions: Condition[]) => updateRole(w.h.pool, w.ctx, k.roles.crew.id,
    { ...k.roles.crew, version: (await readRole(w.h.pool, w.ctx, k.roles.crew.id, new ReadGate())).version, tables: { ...k.roles.crew.tables, [wo]: { ...k.roles.crew.tables[wo]!, records: { match: 'all', conditions } } } }, new ReadGate());
  // A choice the rule names is removed from the field: the rule can no longer be judged as it was saved. A field
  // change is refused that (`rolesUseChoice`), so the choice is taken off as a stored field of before could hold it.
  await withRule([c(k.assigned, 'isMe'), c(w.f.status, 'anyOf', ['Open', 'Waiting'])]);
  expect(await titles()).toEqual(['Hydraulic leak', 'Replace filter']);
  await expect(updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Done'] })).rejects.toMatchObject({ code: 'conflict' });
  expect(await titles()).toEqual(['Hydraulic leak', 'Replace filter']);
  await w.h.pool.query(`update core.fields set options = '["Open", "Done"]'::jsonb where id = $1`, [w.f.status]);
  expect(await titles()).toBe(404);
  await updateField(w.h.pool, w.ctx, w.f.status, { options: ['Open', 'Waiting', 'Done'] });
  expect(await titles()).toEqual(['Hydraulic leak', 'Replace filter']);
  // The field a condition names now holds another kind of value, so the condition's test is not one it has.
  await withRule([c(k.assigned, 'isMe'), c(w.f.title, 'contains', 'leak')]);
  expect(await titles()).toEqual(['Hydraulic leak']);
  await w.h.pool.query(`update core.fields set type = 'number' where id = $1`, [w.f.title]);
  expect(await titles()).toBe(404);
  await w.h.pool.query(`update core.fields set type = 'text' where id = $1`, [w.f.title]);
  expect(await titles()).toEqual(['Hydraulic leak']);
});

test("a member's context costs three statements more than an admin's, four with a dated rule, whose today comes from the clock given", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const wo = w.workOrders.id;
  const counted = async <T,>(make: () => Promise<T>) => {
    const spy = vi.spyOn(w.h.pool, 'query');
    try {
      const made = await make();
      return [spy.mock.calls.length, made] as const;
    } finally {
      spy.mockRestore();
    }
  };
  const { dana } = k.people;
  await addAdmin(w.h.pool, w.appId, k.people.rosa.userId);
  await w.h.pool.query('delete from core.app_members where user_id = $1', [k.people.rosa.userId]);
  const ownerMe = { ...k.people.rosa.me, userId: w.ctx.userId, email: 'x@example.com', isOwner: true };
  const [ownerCalls, owner] = await counted(() => resolveAppContext(w.h.pool, ownerMe, w.appId));
  const [adminCalls, admin] = await counted(() => resolveAppContext(w.h.pool, k.people.rosa.me, w.appId));
  const [memberCalls] = await counted(() => resolveAppContext(w.h.pool, dana.me, w.appId));
  expect([owner, admin]).toEqual([{ userId: w.ctx.userId, accountId: w.ctx.accountId, appId: w.appId, role: 'owner' },
    { userId: k.people.rosa.userId, accountId: w.ctx.accountId, appId: w.appId, role: 'admin' }]);
  // The app and the caller's place in it are one statement; a role holder's context reads their role and the app's tables too.
  expect([ownerCalls, adminCalls, memberCalls]).toEqual([1, 1, 4]);
  // Shop crew's rule asks for work orders due from today on, as the clock given says.
  await updateRole(w.h.pool, w.ctx, k.roles.crew.id, { ...k.roles.crew, version: 1, tables: { ...k.roles.crew.tables,
    [wo]: { ...k.roles.crew.tables[wo]!, records: { match: 'all', conditions: [c(k.assigned, 'isMe'), c(w.f.due, 'onOrAfter', { period: 'today' })] } } } }, new ReadGate());
  const at = (iso: string) => resolveAppContext(w.h.pool, k.people.miguel.me, w.appId, { now: () => new Date(iso) });
  const [datedCalls, early] = await counted(() => at('2026-12-01T12:00:00Z'));
  expect(datedCalls).toBe(5);
  const titles = async (ctx: Awaited<ReturnType<typeof at>>) => (await w.store.list(ctx, w.workOrders, {})).items.map((r) => r.values[w.f.title]).sort();
  expect(await titles(early)).toEqual(['Hydraulic leak', 'Replace filter']);
  expect(await titles(await at('2026-12-15T12:00:00Z'))).toEqual(['Replace filter']);
  expect(await titles(await at('2026-12-21T12:00:00Z'))).toEqual([]);
});

test("a records list costs a role holder one statement more than the owner: their role", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const url = `/api/tables/${w.workOrders.id}/records`;
  const statements = async (who: Parameters<typeof k.as>[0]) => {
    const sent = vi.spyOn(pg.Client.prototype, 'query');
    try {
      const res = await k.as(who)('GET', url);
      return [res.statusCode, sent.mock.calls.length, res.json().items.length];
    } finally {
      sent.mockRestore();
    }
  };
  // The session, the app with the caller's place in it, the table (two), the tables it links to (two), the time zone
  // and the records. A role holder's context reads their role and the app's tables (two), and their table is taken
  // from those rather than read again.
  expect(await statements(w)).toEqual([200, 8, 4]);
  expect(await statements(k.people.miguel)).toEqual([200, 9, 2]);
});

test('a database failure while finding who the caller is in the app is answered as the record store answers a clash, and logged', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const records = `/api/tables/${w.workOrders.id}/records`;
  /** The answer to `url` when the first statement matching `match` fails with `code`. */
  const failing = async (who: Parameters<typeof k.as>[0], url: string, match: RegExp, code: string, headers: Record<string, string> = {}) => {
    const query = pg.Client.prototype.query;
    let thrown = false;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: unknown })?.text);
      if (!thrown && match.test(text)) {
        thrown = true;
        const err = Object.assign(new Error('planted'), { code });
        const callback = args[args.length - 1];
        if (typeof callback === 'function') {
          queueMicrotask(() => (callback as (e: Error) => void)(err));
          return undefined;
        }
        return Promise.reject(err);
      }
      return (query as (...a: unknown[]) => unknown).apply(this, args);
    } as never);
    try {
      const res = await w.h.app.inject({ method: 'GET', url, headers: { cookie: (who as { cookie: string }).cookie, ...headers } });
      expect([url, String(match), thrown]).toEqual([url, String(match), true]);
      return [res.statusCode, res.json()];
    } finally {
      spy.mockRestore();
    }
  };
  // What the store answers when its own read of the records meets a clash. A lookup of who the caller is cut off at the
  // time limit was waiting for another change's locks, so it is answered as that clash too, not as a long formula.
  const store = await failing(w, records, /select q\.\*/, '40P01');
  expect(store).toEqual([503, { error: { code: 'busy', message: 'Someone else is changing this app. Try again.' } }]);
  const warn = vi.spyOn(w.h.app.log, 'warn');
  for (const code of ['57014', '40P01']) {
    const place = /select a\.id as app_id, a\.account_id/;
    expect(await failing(w, records, place, code)).toEqual(store);
    expect(await failing(w, `/api/apps/${w.appId}/tables`, place, code)).toEqual(store);
    expect(await failing(k.people.miguel, records, place, code)).toEqual(store);
    // A role holder's context reads their role and the app's tables, and a designer seeing the app as a role reads the role.
    expect(await failing(k.people.miguel, records, /from core\.roles where id = \$1 and app_id = \$2/, code)).toEqual(store);
    expect(await failing(k.people.miguel, records, /from core\.fields f join core\.tables t/, code)).toEqual(store);
    expect(await failing(w, records, /from core\.roles where id = \$1 and app_id = \$2/, code, { [SEE_AS_HEADER]: `${w.appId}/${k.roles.crew.id}` }))
      .toEqual(store);
  }
  // Each of the twelve is in the request's log, by where it happened.
  expect(warn.mock.calls.filter(([, message]) => message === 'access answered busy')).toHaveLength(12);
  warn.mockRestore();
});

test("a role holder's rule is in every statement the store sends over the table, its own and those that reach it through links, lookups and rollups", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const [wo, eq] = [w.workOrders.id, w.equipment.id];
  const add = async (tableId: string, input: object) => (await addField(w.h.pool, w.ctx, tableId, input as Parameters<typeof addField>[3])).id;
  const photos = await add(wo, { name: 'Photos', type: 'attachment' });
  const lastOrder = await add(eq, { name: 'Last order', type: 'link', config: { targetTableId: wo } });
  const lastTitle = await add(eq, { name: 'Last title', type: 'lookup', config: { linkFieldId: lastOrder, targetFieldId: w.f.title } });
  await w.reload();
  await w.store.update(w.ctx, w.equipment, w.m.jd.id, 1, { [lastOrder]: k.o.seat.id });
  const entry = (rights: object) => ({ add: false, change: false, delete: false, export: false, fields: {}, records: null, ...rights });
  await updateRole(w.h.pool, w.ctx, k.roles.crew.id, { name: 'Shop crew', version: 1, tables: {
    [wo]: entry({ change: true, delete: true, export: true, records: { match: 'all', conditions: [c(k.assigned, 'isMe')] } }), [eq]: entry({}),
  } }, new ReadGate());
  const file = await storedFile(w.h, { accountId: w.ctx.accountId, tableId: wo, fieldId: photos, uploadedBy: w.ctx.userId, recordId: k.o.leak.id });
  const ctx = await k.ctxOf(k.people.miguel);
  const miguel = k.people.miguel.userId;
  const table = qualified(w.ctx.accountId, wo);
  const rule = new RegExp(`${quoteIdent(columnName(k.assigned))} = \\$(\\d+)::uuid`, 'g');
  // For each statement that reads or writes Work Orders: how often it names the table, and how often the rule with Miguel bound.
  const sent = async (what: string, run: () => Promise<unknown>) => {
    // Statements sent on the pool, and on each connection it hands out for a transaction.
    const spies = new Set([vi.spyOn(w.h.pool, 'query')]);
    const connect = w.h.pool.connect.bind(w.h.pool) as (...args: unknown[]) => Promise<PoolClient>;
    const checkout = vi.spyOn(w.h.pool, 'connect').mockImplementation((async (...args: unknown[]) => {
      if (args.length > 0) return connect(...args);
      const client = await connect();
      spies.add(vi.spyOn(client, 'query'));
      return client;
    }) as never);
    const calls: unknown[][] = [];
    try {
      await run().catch((err: { code?: string }) => { if (!['not_found', 'conflict'].includes(err.code ?? '')) throw err; });
    } finally {
      checkout.mockRestore();
      for (const spy of spies) {
        calls.push(...spy.mock.calls);
        spy.mockRestore();
      }
    }
    const over = calls.map(([text, values]) => [String(text), (values ?? []) as unknown[]] as const).filter(([text]) => text.includes(table));
    expect([what, over.length > 0]).toEqual([what, true]);
    return over.map(([text, values]) => [what, text.split(table).length - 1, [...text.matchAll(rule)].filter((m) => values[Number(m[1]) - 1] === miguel).length]);
  };
  const named = (rows: unknown[][]) => rows.map(([what, n]) => [what, n, n]);
  const titles = list({ columns: [w.f.title, w.f.status] });
  const machines = list({ columns: [w.f.name, lastOrder, lastTitle, k.totalCost] });
  const seen = [
    ...await sent('list', () => w.store.list(ctx, w.workOrders, {})),
    ...await sent('get', () => w.store.get(ctx, w.workOrders, k.o.seat.id)),
    ...await sent('getMany', () => w.store.getMany(ctx, w.workOrders, [k.o.leak.id, k.o.seat.id])),
    ...await sent('update', () => w.store.update(ctx, w.workOrders, k.o.leak.id, 99, { [w.f.title]: 'X' })),
    ...await sent('delete', () => w.store.delete(ctx, w.workOrders, k.o.seat.id)),
    ...await sent('readableFile', () => w.store.readableFile(ctx, w.workOrders, file)),
    ...await sent('reportPage', () => w.store.reportPage(ctx, w.workOrders, titles, 1)),
    ...await sent('reportRecords', () => w.store.reportRecords(ctx, w.workOrders, titles, async (r) => { for await (const _ of r.batches()) { /* read through */ } })),
    ...await sent('summarise', () => w.store.summarise(ctx, w.workOrders, summary({ groups: [{ fieldId: w.f.status, bucket: null, dir: 'asc' }], values: [] }))),
    ...await sent('links, lookups and rollups', () => w.store.list(ctx, w.equipment, {})),
    ...await sent('a report over them', () => w.store.reportPage(ctx, w.equipment, machines, 1)),
  ];
  expect(seen).toEqual(named(seen));
  // What reaches Equipment through them is what Miguel may see of Work Orders: Dana's seat cushion is not named.
  const jd = (await w.store.get(ctx, w.equipment, w.m.jd.id)).values;
  expect([jd[lastOrder], jd[lastTitle], jd[k.totalCost]]).toEqual([{ id: k.o.seat.id, label: `Record ${k.o.seat.id}` }, null, 1550.5]);
});

test('a member with no role gets the same 404 as another account on every route of the app; a role holder is refused design in the app they can open', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const [wo, eq, app, role] = [w.workOrders.id, w.equipment.id, w.appId, k.roles.crew.id];
  const report = (await k.as(w)('POST', `/api/tables/${wo}/reports`, { name: 'Titles', kind: 'list', filter: { match: 'all', conditions: [] }, columns: [w.f.title], sort: [], groupBy: null, totals: [] })).json().id as string;
  const form = (await k.as(w)('POST', `/api/tables/${wo}/forms`, { name: 'Entry', fields: [{ fieldId: w.f.title }] })).json().id as string;
  const body = { name: 'X', tables: {} };
  const auto = await createAutomation(w.h.pool, w.store, w.ctx, wo, { name: 'Close', enabled: true, trigger: { kind: 'added' }, filter: { match: 'all', conditions: [] },
    actions: [{ id: '', kind: 'update', linkFieldId: null, values: [{ fieldId: w.f.status, source: { from: 'fixed', value: 'Done' } }] }] });
  const run = (await w.h.pool.query(`insert into core.automation_runs (automation_id, app_id, event, status, finished_at) values ($1, $2, 'added', 'failed', now()) returning id::text as id`,
    [auto.id, app])).rows[0].id as string;
  const reads: [string, string][] = [
    ['GET', `/api/apps/${app}/tables`], ['GET', `/api/apps/${app}/forms`], ['GET', `/api/apps/${app}/reports`], ['GET', `/api/apps/${app}/home`], ['GET', `/api/apps/${app}/people`],
    ['GET', `/api/tables/${wo}`], ['GET', `/api/tables/${wo}/records`], ['GET', `/api/tables/${wo}/records/${k.o.leak.id}`], ['GET', `/api/tables/${wo}/forms`],
    ['GET', `/api/tables/${wo}/reports`], ['GET', `/api/forms/${form}`], ['GET', `/api/reports/${report}`], ['GET', `/api/reports/${report}/run`], ['GET', `/api/reports/${report}/export?format=csv`],
  ];
  const designs: [string, string, object?][] = [
    ['PATCH', `/api/apps/${app}`, { name: 'X' }], ['POST', `/api/apps/${app}/tables`, { name: 'X' }], ['PATCH', `/api/tables/${wo}`, { name: 'X' }], ['DELETE', `/api/tables/${wo}`],
    ['GET', `/api/tables/${wo}/files/count`], ['POST', `/api/tables/${wo}/fields`, { name: 'X', type: 'text' }], ['PATCH', `/api/fields/${w.f.title}`, { name: 'X' }], ['DELETE', `/api/fields/${w.f.title}`],
    ['POST', `/api/tables/${wo}/forms`, { name: 'F', fields: [] }], ['PATCH', `/api/forms/${form}`, { name: 'F' }], ['DELETE', `/api/forms/${form}`],
    ['POST', `/api/tables/${wo}/reports`, {}], ['POST', `/api/tables/${wo}/reports/preview`, {}], ['PUT', `/api/tables/${wo}/reports/order`, { ids: [report] }],
    ['PATCH', `/api/reports/${report}`, {}], ['DELETE', `/api/reports/${report}`], ['PUT', `/api/apps/${app}/home`, { reportIds: [], version: 1 }],
    ['GET', `/api/apps/${app}/roles`], ['POST', `/api/apps/${app}/roles`, body], ['GET', `/api/roles/${role}`], ['PATCH', `/api/roles/${role}`, { ...body, version: 1 }], ['DELETE', `/api/roles/${role}`],
    ['GET', `/api/apps/${app}/members`], ['PUT', `/api/apps/${app}/members/${k.people.dana.userId}`, { role: null }], ['GET', `/api/apps/${app}/admins`],
    ['GET', `/api/apps/${app}/automations`], ['POST', `/api/tables/${wo}/automations`, {}], ['GET', `/api/automations/${auto.id}`],
    ['PATCH', `/api/automations/${auto.id}`, {}], ['DELETE', `/api/automations/${auto.id}`], ['PUT', `/api/apps/${app}/automations/order`, { ids: [auto.id] }],
    ['GET', `/api/apps/${app}/automation-runs`],
  ];
  // Routes that address a file or a form's record by its own id.
  const photos = (await addField(w.h.pool, w.ctx, wo, { name: 'Photos', type: 'attachment' })).id;
  const file = await storedFile(w.h, { accountId: w.ctx.accountId, tableId: wo, fieldId: photos, uploadedBy: w.ctx.userId, recordId: k.o.leak.id, thumb: Buffer.from('thumb') });
  const addressed: [string, string, object?][] = [
    ['GET', `/api/files/${file}`], ['GET', `/api/files/${file}/thumb`],
    ['POST', `/api/forms/${form}/records`, { values: { [w.f.title]: 'X' } }],
    ['PATCH', `/api/forms/${form}/records/${k.o.leak.id}`, { version: 1, values: { [w.f.title]: 'X' } }],
    ['GET', `/api/automation-runs/${run}`], ['POST', `/api/automation-runs/${run}/again`],
  ];
  const stranger = k.as({ cookie: (await w.h.signUpVerified()).cookie });
  const nobody = k.as(k.people.nobody);
  for (const [method, url, payload] of [...reads, ...designs, ...addressed] as [never, string, object?][]) {
    const other = await stranger(method, url, payload);
    expect([method, url, other.statusCode, other.json()]).toEqual([method, url, 404, NOT_FOUND]);
    const none = await nobody(method, url, payload);
    expect([method, url, none.statusCode, none.json()]).toEqual([method, url, 404, NOT_FOUND]);
  }
  // A role holder reads what the role names, and every design route says the same plain no.
  const miguel = k.as(k.people.miguel);
  for (const [method, url] of reads as [never, string][]) expect([method, url, (await miguel(method, url)).statusCode]).toEqual([method, url, 200]);
  for (const [method, url, payload] of designs as [never, string, object?][]) {
    const res = await miguel(method, url, payload);
    expect([method, url, res.statusCode, res.json()]).toEqual([method, url, 403, { error: { code: 'forbidden', message: "You don't have access to this app" } }]);
  }
  // A field his role hides, or one hidden because it reads Cost, is to the design routes as an id that names nothing.
  for (const method of ['PATCH', 'DELETE'] as const) {
    const payload = method === 'PATCH' ? { name: 'X' } : undefined;
    const missing = await miguel(method, `/api/fields/${randomUUID()}`, payload);
    expect([missing.statusCode, missing.json()]).toEqual([404, NOT_FOUND]);
    for (const hidden of [w.f.cost, w.f.doubled, k.totalCost, w.f.cost.toUpperCase()]) {
      const res = await miguel(method, `/api/fields/${hidden}`, payload);
      expect([method, hidden, res.statusCode, res.body]).toEqual([method, hidden, 404, missing.body]);
    }
  }
  // One run of the log is never refused, only not found, read or run again, as a run that is not there; nothing above ran it again.
  const answer = async (method: 'GET' | 'POST', url: string) => { const res = await miguel(method as never, url); return [res.statusCode, res.body]; };
  const absent = await answer('GET', '/api/automation-runs/999999999');
  expect(absent).toEqual([404, JSON.stringify(NOT_FOUND)]);
  for (const [method, url] of [['GET', `/api/automation-runs/${run}`], ['POST', `/api/automation-runs/${run}/again`], ['POST', '/api/automation-runs/999999999/again']] as const) {
    expect([method, url, ...(await answer(method, url))]).toEqual([method, url, ...absent]);
  }
  expect((await w.h.pool.query('select status, attempt from core.automation_runs where id = $1', [run])).rows).toEqual([{ status: 'failed', attempt: 1 }]);
  expect((await miguel('GET', '/api/apps')).json()).toEqual([{ id: app, name: 'Shop', role: 'member', timeZone: 'UTC' }]);
  expect((await nobody('GET', '/api/apps')).json()).toEqual([]);
  // The account's people and their emails are the owner's page alone, whoever holds a role or no place at all.
  for (const who of [miguel, nobody]) {
    const res = await who('GET', '/api/account/members');
    expect([res.statusCode, res.json()]).toEqual([403, { error: { code: 'forbidden', message: "You don't have access to this app" } }]);
  }
  // A table the role does not name is as an id that names nothing; so is every table once the role is gone.
  await addField(w.h.pool, w.ctx, eq, { name: 'Notes', type: 'text' });
  const parts = (await k.as(w)('POST', `/api/apps/${app}/tables`, { name: 'Parts' })).json().id as string;
  expect([(await miguel('GET', `/api/tables/${parts}`)).json(), (await miguel('GET', `/api/tables/${parts}/records`)).json()]).toEqual([NOT_FOUND, NOT_FOUND]);
  await deleteRole(w.h.pool, w.ctx, role);
  for (const [method, url] of reads as [never, string][]) expect([method, url, (await miguel(method, url)).json()]).toEqual([method, url, NOT_FOUND]);
  await expect(resolveTableContext(w.h.pool, k.people.miguel.me, wo)).rejects.toMatchObject({ code: 'not_found' });
});

test("a person's role: given, changed and taken away by the app's designers; App admin only by the owner; the next request follows it", async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const members = `/api/apps/${w.appId}/members`;
  const owner = k.as(w);
  const list = (await owner('GET', members)).json() as { userId: string; name: string; role: string | null }[];
  expect(list.map((m) => [m.name, m.role])).toEqual([['Ben Calaway', 'owner'], ['Dana Reyes', k.roles.crew.id], ['Miguel Ortiz', k.roles.crew.id],
    ['nobody@example.com', null], ['Rosa Lind', k.roles.office.id]]);
  const put = (who: ReturnType<typeof k.as>, userId: string, role: unknown) => who('PUT', `${members}/${userId}`, { role });
  const { miguel, dana, rosa, nobody } = k.people;
  // What is stored for a person in the app: whether they are an App admin, and the role they hold.
  const place = async (userId: string) => [
    (await w.h.pool.query('select 1 from core.app_admins where app_id = $1 and user_id = $2', [w.appId, userId])).rowCount,
    (await w.h.pool.query<{ role_id: string }>('select role_id from core.app_members where app_id = $1 and user_id = $2', [w.appId, userId])).rows.map((r) => r.role_id),
  ];
  // The apps each person may open, with their place in it.
  expect([(await k.as(miguel)('GET', '/api/apps')).json(), (await k.as(nobody)('GET', '/api/apps')).json(), (await owner('GET', '/api/apps')).json()])
    .toEqual([[{ id: w.appId, name: 'Shop', role: 'member', timeZone: 'UTC' }], [], [{ id: w.appId, name: 'Shop', role: 'owner', timeZone: 'UTC' }]]);
  // Miguel moves to Office, then holds nothing: his very next read follows each change.
  const records = `/api/tables/${w.workOrders.id}/records`;
  expect(await place(miguel.userId)).toEqual([0, [k.roles.crew.id]]);
  expect((await k.as(miguel)('GET', records)).json().items).toHaveLength(2);
  const moved = await put(owner, miguel.userId, k.roles.office.id);
  expect([moved.statusCode, moved.json()]).toEqual([200, { userId: miguel.userId, name: 'Miguel Ortiz', email: 'miguel@example.com', pending: false, role: k.roles.office.id }]);
  expect(await place(miguel.userId)).toEqual([0, [k.roles.office.id]]);
  expect((await k.as(miguel)('GET', records)).json().items).toHaveLength(4);
  expect((await put(owner, miguel.userId, null)).json().role).toBeNull();
  expect(await place(miguel.userId)).toEqual([0, []]);
  expect((await k.as(miguel)('GET', records)).statusCode).toBe(404);
  expect((await k.as(miguel)('GET', '/api/apps')).json()).toEqual([]);
  // App admin is the owner's to give and take; an admin gives roles to others.
  expect((await put(owner, dana.userId, 'admin')).json().role).toBe('admin');
  expect((await w.h.pool.query('select 1 from core.app_members where user_id = $1', [dana.userId])).rowCount).toBe(0);
  expect(await place(dana.userId)).toEqual([1, []]);
  expect((await k.as(dana)('GET', '/api/apps')).json()).toEqual([{ id: w.appId, name: 'Shop', role: 'admin', timeZone: 'UTC' }]);
  const asDana = k.as(dana);
  expect((await put(asDana, miguel.userId, k.roles.crew.id)).json().role).toBe(k.roles.crew.id);
  expect((await asDana('GET', members)).json().map((m: { name: string; role: string | null }) => [m.name, m.role]))
    .toEqual([['Ben Calaway', 'owner'], ['Dana Reyes', 'admin'], ['Miguel Ortiz', k.roles.crew.id], ['nobody@example.com', null], ['Rosa Lind', k.roles.office.id]]);
  const ownerOnly = { error: { code: 'forbidden', message: 'Only the account owner can give or take away App admin' } };
  for (const res of [await put(asDana, rosa.userId, 'admin'), await put(asDana, dana.userId, null), await put(asDana, dana.userId, k.roles.crew.id)]) expect([res.statusCode, res.json()]).toEqual([403, ownerOnly]);
  expect([await place(rosa.userId), await place(dana.userId)]).toEqual([[0, [k.roles.office.id]], [1, []]]);
  // The owner takes App admin away by giving a role, and a role holder may not see or change anyone's place.
  expect((await put(owner, dana.userId, k.roles.crew.id)).json().role).toBe(k.roles.crew.id);
  expect(await place(dana.userId)).toEqual([0, [k.roles.crew.id]]);
  const noAccess = { error: { code: 'forbidden', message: "You don't have access to this app" } };
  for (const res of [await asDana('GET', members), await put(asDana, nobody.userId, k.roles.crew.id)]) expect([res.statusCode, res.json()]).toEqual([403, noAccess]);
  // What cannot be: the owner's place, a role of another app, anything that is not a role, a person of another account.
  const fields = async (res: ReturnType<typeof put>) => [(await res).statusCode, (await res).json().error.fields];
  expect(await fields(put(owner, w.ctx.userId, null))).toEqual([422, { role: 'The account owner always has full access' }]);
  const yard = (await owner('POST', '/api/apps', { name: 'Yard' })).json().id as string;
  const elsewhere = (await owner('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  for (const role of [elsewhere, '00000000-0000-4000-8000-000000000000', 'boss', 7, undefined, 'ADMIN', '']) {
    expect(await fields(put(owner, nobody.userId, role))).toEqual([422, { role: 'Choose App admin, a role of this app, or no role' }]);
  }
  const stranger = await w.h.signUpVerified();
  for (const id of [stranger.userId, 'nope', '00000000-0000-4000-8000-000000000000']) expect((await put(owner, id, null)).json()).toEqual(NOT_FOUND);
  expect(await place(nobody.userId)).toEqual([0, []]);
  expect((await k.as(nobody)('GET', records)).statusCode).toBe(404);
  // Another account, and no one signed in, are told nothing of the app.
  const other = k.as({ cookie: stranger.cookie });
  for (const [method, url] of [['GET', members], ['PUT', `${members}/${nobody.userId}`]] as const) {
    expect([method, (await other(method, url, { role: null })).json()]).toEqual([method, NOT_FOUND]);
    expect([method, (await k.as(null)(method, url, { role: null })).statusCode]).toEqual([method, 401]);
  }
  // A role id is answered as the database writes it, whatever its capitals.
  expect((await put(owner, nobody.userId, k.roles.office.id.toUpperCase())).json().role).toBe(k.roles.office.id);
  // An invitation not yet accepted is a person of the account, and can be given a place before they join.
  await owner('POST', '/api/account/invites', { email: 'waiting@example.com' });
  const waiting = ((await owner('GET', members)).json() as { userId: string; email: string; pending: boolean }[]).find((m) => m.email === 'waiting@example.com')!;
  expect(waiting.pending).toBe(true);
  expect((await put(owner, waiting.userId, k.roles.crew.id)).json()).toEqual({ userId: waiting.userId, name: 'waiting@example.com', email: 'waiting@example.com', pending: true, role: k.roles.crew.id });
});

test('the apps a person may open come with their place in each, by name ignoring case', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const owner = k.as(w);
  const made = async (name: string) => (await owner('POST', '/api/apps', { name })).json().id as string;
  const [barn, yard, attic] = [await made('barn'), await made('Yard'), await made('Attic')];
  await addAdmin(w.h.pool, barn, k.people.dana.userId);
  const yardRole = (await owner('POST', `/api/apps/${yard}/roles`, { name: 'Yard crew', tables: {} })).json().id as string;
  expect((await owner('PUT', `/api/apps/${yard}/members/${k.people.dana.userId}`, { role: yardRole })).statusCode).toBe(200);
  expect((await k.as(k.people.dana)('GET', '/api/apps')).json()).toEqual([
    { id: barn, name: 'barn', role: 'admin', timeZone: 'UTC' }, { id: w.appId, name: 'Shop', role: 'member', timeZone: 'UTC' }, { id: yard, name: 'Yard', role: 'member', timeZone: 'UTC' },
  ]);
  expect((await owner('GET', '/api/apps')).json()).toEqual([
    { id: attic, name: 'Attic', role: 'owner', timeZone: 'UTC' }, { id: barn, name: 'barn', role: 'owner', timeZone: 'UTC' }, { id: w.appId, name: 'Shop', role: 'owner', timeZone: 'UTC' }, { id: yard, name: 'Yard', role: 'owner', timeZone: 'UTC' },
  ]);
  // Another account's owner lists only the apps of their own account.
  expect((await k.as({ cookie: (await w.h.signUpVerified()).cookie })('GET', '/api/apps')).json()).toEqual([]);
});

test('making a person App admin and giving them a role at once leaves them exactly one place in the app: the later change wins', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const who = k.people.nobody.userId;
  const place = async () => (await w.h.pool.query<{ admin: boolean; roles: string[] }>(
    `select exists (select 1 from core.app_admins where app_id = $1 and user_id = $2) as admin,
            array(select role_id::text from core.app_members where app_id = $1 and user_id = $2) as roles`, [w.appId, who])).rows[0];
  const makeAdmin = () => addAdmin(w.h.pool, w.appId, who);
  const giveRole = () => setMemberRole(w.h.pool, w.ctx, who, { role: k.roles.crew.id });
  for (const [first, second, after] of [
    [makeAdmin, giveRole, { admin: false, roles: [k.roles.crew.id] }],
    [giveRole, makeAdmin, { admin: true, roles: [] }],
  ] as const) {
    await setMemberRole(w.h.pool, w.ctx, who, { role: null });
    // The first change is held just after it has taken the person's row; the second then waits for that row.
    let stage: 'idle' | 'locked' | 'held' = 'idle';
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let reached!: () => void;
    const holding = new Promise<void>((r) => { reached = r; });
    const watch = watchConnections(w, async (sql) => {
      if (stage === 'idle' && sql.startsWith('select 1 from core.users where id = $1')) stage = 'locked';
      else if (stage === 'locked') {
        stage = 'held';
        reached();
        await gate;
      }
    });
    try {
      const one = first();
      await holding;
      const two = second();
      for (;;) {
        const { rows } = await w.h.pool.query<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1`, ['select 1 from core.users where id = $1%']);
        if (rows[0]!.n > 0) break;
        await new Promise((r) => setImmediate(r));
      }
      release();
      await Promise.all([one, two]);
    } finally {
      release();
      watch.restore();
    }
    expect(await place()).toEqual(after);
  }
});

test('taking App admin away waits for a change of the same person\'s place already under way, and comes after it', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const who = k.people.rosa.userId;
  await addAdmin(w.h.pool, w.appId, who);
  const place = async () => (await w.h.pool.query<{ admin: boolean; role: string | null }>(
    `select exists (select 1 from core.app_admins where app_id = $1 and user_id = $2) as admin,
            (select role_id::text from core.app_members where app_id = $1 and user_id = $2) as role`, [w.appId, who])).rows[0];
  // Another change of Rosa's place holds her row, as every such change does first.
  const other = await w.h.pool.connect();
  try {
    await other.query('begin');
    await holdPlace(other, w.appId, who);
    let done = false;
    const removing = removeAdmin(w.h.pool, w.appId, who).finally(() => { done = true; });
    for (;;) {
      const { rows } = await w.h.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like $1`, ['select 1 from core.users where id = $1%']);
      if (rows[0]!.n > 0) break;
      expect(done).toBe(false);
      await new Promise((r) => setImmediate(r));
    }
    expect(await place()).toEqual({ admin: true, role: null });
    await other.query('commit');
    await removing;
  } finally {
    other.release();
  }
  expect(await place()).toEqual({ admin: false, role: null });
  // Someone no longer of the account, or an app that is gone, is not found.
  await expect(removeAdmin(w.h.pool, w.appId, k.people.nobody.userId)).resolves.toBeUndefined();
  await w.h.pool.query('delete from core.users where id = $1', [k.people.nobody.userId]);
  await expect(removeAdmin(w.h.pool, w.appId, k.people.nobody.userId)).rejects.toMatchObject({ code: 'not_found' });
});

test('an app or a person deleted while their place is being changed is not found, never a fault', async () => {
  const k = await buildCrew(makeHarness);
  const { w } = k;
  const owner = k.as(w);
  // `gone` is deleted by another connection just as the change's transaction begins.
  const whileChanging = async (gone: [string, string], change: () => ReturnType<typeof owner>) => {
    let done = false;
    const watch = watchConnections(w, async (sql) => {
      if (done || sql !== 'begin') return;
      done = true;
      await w.h.pool.query(gone[0], [gone[1]]);
    });
    try {
      const res = await change();
      return [res.statusCode, res.json()];
    } finally {
      watch.restore();
    }
  };
  let made = 0;
  const app = async () => (await owner('POST', '/api/apps', { name: `Yard ${++made}` })).json().id as string;
  const person = async (email: string) => (await w.h.invitedMember(w.cookie, email)).userId;
  for (const kind of ['admins', 'members'] as const) {
    const body = kind === 'members' ? { role: 'admin' } : undefined;
    const a = await app();
    const p = await person(`${kind}-app@example.com`);
    expect(await whileChanging(['delete from core.apps where id = $1', a], () => owner('PUT', `/api/apps/${a}/${kind}/${p}`, body)))
      .toEqual([404, NOT_FOUND]);
    const b = await app();
    const q = await person(`${kind}-person@example.com`);
    expect(await whileChanging(['delete from core.users where id = $1', q], () => owner('PUT', `/api/apps/${b}/${kind}/${q}`, body)))
      .toEqual([404, NOT_FOUND]);
  }
});
