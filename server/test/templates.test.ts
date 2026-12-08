import type { ListResult, Me, RecordDto, SummaryGroup, SummaryResult, TableDef } from '@shortline/shared';
import { authorize } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { createThroughForm } from '../src/forms/records.js';
import { listAppForms } from '../src/forms/service.js';
import { RecordStore } from '../src/records/store.js';
import { listAppReports, runReport } from '../src/reports/service.js';
import { listTables } from '../src/schema/service.js';
import { applyTemplate, summaryOf } from '../src/templates/apply.js';
import { TEMPLATES, templateOf } from '../src/templates/index.js';
import type { TemplateDef } from '../src/templates/model.js';
import { schemaName } from '../src/tenant/names.js';
import { trackHarnesses, type Harness } from './harness.js';

const makeHarness = trackHarnesses();
/** 2026-12-08 in UTC, the zone an account has in these tests. */
const NOW = new Date('2026-12-08T20:30:00Z');

async function make(templateId: string, h?: Harness) {
  const harness = h ?? await makeHarness();
  const owner = await harness.signUpVerified();
  const store = new RecordStore(harness.pool, authorize, { now: () => NOW });
  const template = templateOf(templateId)!;
  const applied = await applyTemplate(harness.pool, store, owner, template, template.appName, { now: () => NOW });
  const me: Me = { userId: owner.userId, email: 'x@example.com', accountId: owner.accountId, accountName: 'Test Farm', isOwner: true };
  const ctx = await resolveAppContext(harness.pool, me, applied.app.id);
  const reports = new Map((await listAppReports(harness.pool, ctx)).map((r) => [r.name, r.id]));
  const forms = new Map((await listAppForms(harness.pool, ctx)).map((f) => [f.name, f.id]));
  const tables = new Map((await listTables(harness.pool, applied.app.id)).map((t) => [t.name, t]));
  const run = (name: string) => runReport(harness.pool, store, ctx, reports.get(name)!, 1);
  const listOf = async (name: string) => {
    const r = await run(name) as ListResult;
    return { total: r.total, totals: r.totals.map((t) => t.value), groups: r.groups?.map((g) => [g.label, g.count, ...g.totals.map((t) => t.value)]) ?? null, records: r.records };
  };
  const groupsOf = (groups: SummaryGroup[]) => groups.map((g) => [g.label, g.count, ...g.values]);
  const summaryOfReport = async (name: string) => {
    const r = await run(name) as SummaryResult;
    return { groups: groupsOf(r.groups), total: [r.total.count, ...r.total.values] };
  };
  const id = (table: TableDef, field: string) => table.fields.find((f) => f.name === field)!.id;
  /** A table's records in id order, each as the values of the named fields. */
  const rows = async (tableName: string, fields: string[]) => {
    const table = tables.get(tableName)!;
    const page = await store.list(ctx, table, { limit: 200 });
    return page.items.map((r: RecordDto) => fields.map((f) => {
      const v = r.values[id(table, f)];
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? v.label : v;
    }));
  };
  return { h: harness, owner, store, template, applied, ctx, reports, forms, tables, run, listOf, summaryOfReport, rows, id };
}

test('Equipment and work orders: service due, overdue and cost by machine are worked out, its reports say what a shop asks, and its form saves a work order', async () => {
  const m = await make('equipment');
  expect(await m.rows('Equipment', ['Name', 'Last service', 'Service due', 'Work orders', 'Total cost'])).toEqual([
    ['JD 8245R', '2026-05-22', '2026-11-18', 2, 1336.9],
    ['Kubota M7', '2026-10-24', '2027-04-22', 2, 2622],
    ['MacDon M155 swather', '2026-08-10', '2027-02-06', 1, 318.75]]);
  // Overdue reads the database's own today, whenever this runs: a machine is overdue exactly when its service due day is before it.
  const today = (await m.h.pool.query<{ d: string }>(`select (now() at time zone 'UTC')::date::text as d`)).rows[0]!.d;
  expect(await m.rows('Equipment', ['Service due', 'Overdue'])).toEqual(['2026-11-18', '2027-04-22', '2027-02-06'].map((due) => [due, due < today]));
  expect((await m.rows('Work Orders', ['Title', 'Equipment', 'Serial number']))[0]).toEqual(['Hydraulic leak at the rear remote', 'JD 8245R', '1RW8245RCJD012345']);
  expect(await m.listOf('Open work orders by machine')).toMatchObject({ total: 4, totals: ['1797.65'],
    groups: [['JD 8245R', 2, '1336.9'], ['Kubota M7', 1, '142'], ['MacDon M155 swather', 1, '318.75']] });
  expect(await m.listOf('Overdue work orders')).toMatchObject({ total: 2, totals: ['1392.5'], groups: [['JD 8245R', 1, '1250.5'], ['Kubota M7', 1, '142']] });
  expect(await m.summaryOfReport('Cost by machine this year')).toEqual({
    groups: [['JD 8245R', 2, '1336.9'], ['Kubota M7', 2, '2622'], ['MacDon M155 swather', 1, '318.75']], total: [5, '4277.65'] });
  expect(await m.summaryOfReport('Open work orders by status')).toEqual({ groups: [['Open', 3], ['Waiting', 1]], total: [4] });

  const orders = m.tables.get('Work Orders')!;
  // A person's own work orders: none is anyone's until it is given to someone, and then it is theirs alone.
  expect(await m.listOf('My open work orders')).toMatchObject({ total: 0 });
  const first = (await m.store.list(m.ctx, orders, { limit: 1 })).items[0]!;
  await m.store.update(m.ctx, orders, first.id, first.version, { [m.id(orders, 'Assigned to')]: m.owner.userId });
  const mine = await m.listOf('My open work orders');
  expect([mine.total, mine.records.map((r) => r.values[m.id(orders, 'Title')])]).toEqual([1, ['Hydraulic leak at the rear remote']]);

  const jd = (await m.store.list(m.ctx, m.tables.get('Equipment')!, { limit: 1 })).items[0]!;
  const saved = await createThroughForm(m.h.pool, m.store, m.ctx, m.forms.get('New work order')!, { [m.id(orders, 'Title')]: 'Oil change', [m.id(orders, 'Equipment')]: jd.id });
  expect([saved.values[m.id(orders, 'Status')], saved.values[m.id(orders, 'Serial number')]]).toEqual(['Open', '1RW8245RCJD012345']);
});

test('a template that fails at its last step leaves nothing behind: no app, no table in the account\'s area, no row of any kind', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const store = new RecordStore(h.pool, authorize, { now: () => NOW });
  for (const template of TEMPLATES) {
    await expect(applyTemplate(h.pool, store, owner, template, 'Mine', { now: () => NOW, after: async (client, ctx, made) => {
      // Everything is there to see inside the transaction, examples and all.
      const seen = await client.query<{ n: number }>('select count(*)::int as n from core.example_records');
      expect([made.examples > 0, seen.rows[0]!.n, ctx.appId]).toEqual([true, made.examples, made.app.id]);
      throw new Error('stop');
    } })).rejects.toThrow('stop');
    const left = await h.pool.query<{ n: string }>(
      `select (select count(*) from core.apps) + (select count(*) from core.tables) + (select count(*) from core.fields) + (select count(*) from core.forms)
            + (select count(*) from core.reports) + (select count(*) from core.app_home_reports) + (select count(*) from core.example_records)
            + (select count(*) from pg_tables where schemaname = $1) as n`, [schemaName(owner.accountId)]);
    expect(left.rows[0]!.n).toBe('0');
  }
});

test('templates over HTTP: the list for anyone signed in; an app from one for the owner only; an unknown template makes nothing; no template is today\'s empty app', async () => {
  const h = await makeHarness();
  const owner = await h.signUpVerified();
  const member = await h.invitedMember(owner.cookie, 'member@example.com');
  const as = (cookie?: string) => (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
  const listed = await as(member.cookie)('GET', '/api/templates');
  expect([listed.statusCode, listed.json()]).toEqual([200, TEMPLATES.map(summaryOf)]);
  expect(listed.json()[0]).toEqual({
    id: 'equipment', name: 'Equipment and work orders', appName: 'Shop',
    about: 'Keep a list of your machines and the work done on each, and see what is due, what is overdue and what each machine has cost.',
    makes: ['Tables: Equipment, Work Orders', 'Form: New work order',
      'Reports: Open work orders by machine, Overdue work orders, Cost by machine this year, Open work orders by status, My open work orders',
      '8 example records you can remove in one step'] });
  expect((await as()('GET', '/api/templates')).statusCode).toBe(401);

  for (const template of ['nope', '', 7, {}, ['equipment'], 'Equipment']) {
    const res = await as(owner.cookie)('POST', '/api/apps', { name: 'Shop', template });
    expect([res.statusCode, res.json()]).toEqual([422, { error: { code: 'invalid', message: 'Some fields need attention', fields: { template: 'Choose one of the templates, or start empty' } } }]);
  }
  const blank = await as(owner.cookie)('POST', '/api/apps', { name: ' ', template: 'equipment' });
  expect(blank.json().error.fields).toEqual({ name: "App name can't be blank" });
  const refused = await as(member.cookie)('POST', '/api/apps', { name: 'Shop', template: 'equipment' });
  expect([refused.statusCode, refused.json().error.message]).toEqual([403, 'Only the account owner can create apps']);
  expect((await h.pool.query('select 1 from core.apps')).rowCount).toBe(0);

  const made = await as(owner.cookie)('POST', '/api/apps', { name: 'Shop', template: 'equipment' });
  expect([made.statusCode, Object.keys(made.json()).sort(), made.json().name]).toEqual([201, ['id', 'name'], 'Shop']);
  const tables = await as(owner.cookie)('GET', `/api/apps/${made.json().id}/tables`);
  expect(tables.json().map((t: TableDef) => t.name)).toEqual(['Equipment', 'Work Orders']);
  for (const body of [{ name: 'Empty' }, { name: 'Empty too', template: null }]) {
    const empty = await as(owner.cookie)('POST', '/api/apps', body);
    expect([empty.statusCode, (await as(owner.cookie)('GET', `/api/apps/${empty.json().id}/tables`)).json()]).toEqual([201, []]);
  }
});

test('no template names a record: no form gives a link a default, and no report filters by a link', () => {
  // What a field holds: a lookup holds what the field it shows holds, so a lookup of a link names a record as the link does.
  const kind = (t: TemplateDef, table: string, field: string): string => {
    const own = t.tables.find((x) => x.key === table)!.fields.find((f) => f.name === field)!;
    if (own.type !== 'lookup') return own.type;
    const link = t.tables.find((x) => x.key === table)!.fields.find((f) => f.name === own.link)!;
    return link.type === 'link' ? kind(t, link.to, own.field) : link.type;
  };
  for (const t of TEMPLATES) {
    for (const form of t.forms) for (const e of form.fields) if (e.default !== undefined) expect([t.id, e.field, kind(t, form.table, e.field)]).not.toContain('link');
    for (const r of t.reports) for (const c of r.conditions ?? []) expect([t.id, r.name, kind(t, r.table, c.field)]).not.toContain('link');
    // Nor a person: a condition on a person field asks only for the reader, or for none.
    for (const r of t.reports) {
      for (const c of r.conditions ?? []) {
        if (kind(t, r.table, c.field) === 'user') expect([t.id, r.name, c.op]).toEqual([t.id, r.name, expect.stringMatching(/^(isMe|isNotMe|empty|notEmpty)$/)]);
      }
    }
    expect(new Set(t.tables.map((x) => x.key)).size).toBe(t.tables.length);
  }
});
