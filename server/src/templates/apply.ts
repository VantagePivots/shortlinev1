// Making an app from a template: every table, field, form, report, the home list, the automations and the example
// records, through the same design services and record store a person's own requests go through, all on one
// connection in one transaction.
// What is made is seen by nobody else until it commits, and a failure anywhere leaves nothing at all.
import type { AppDef, AutomationAction, AutomationInput, FieldType, ReportGroup, ReportInput, TableDef } from '@tabulary/shared';
import { addDays, isDay } from '@tabulary/shared/dates';
import { todayIn } from '@tabulary/shared/forms';
import type { TemplateSummary } from '@tabulary/shared/templates';
import type { AccessContext } from '../access/authorize.js';
import { accountTimeZone } from '../accounts/timeZone.js';
import { saveHome } from '../apps/home.js';
import { createApp } from '../apps/service.js';
import { createAutomation } from '../automations/service.js';
import { counterOf, reserve } from '../billing/counts.js';
import type { Pool, PoolClient } from '../db.js';
import { createForm, plainly } from '../forms/service.js';
import { appChanging } from '../lib/common.js';
import type { RecordStore } from '../records/store.js';
import { createReport } from '../reports/service.js';
import { getTable } from '../schema/load.js';
import { addField, createTable, designTransaction, updateTable } from '../schema/service.js';
import type {
  TemplateAutomation, TemplateCondition, TemplateDay, TemplateDef, TemplateField, TemplateGroup, TemplateReport, TemplateTable, TemplateValue,
} from './model.js';

const names = (xs: readonly { name: string }[]): string => xs.map((x) => x.name).join(', ');
const exampleCount = (t: TemplateDef): number => t.tables.reduce((n, table) => n + table.examples.length, 0);

/** A template as the new-app page shows it: what it is, and one line for each kind of thing it makes. */
export function summaryOf(t: TemplateDef): TemplateSummary {
  return {
    id: t.id, name: t.name, about: t.about, appName: t.appName,
    makes: [
      `Tables: ${names(t.tables)}`,
      `${t.forms.length === 1 ? 'Form' : 'Forms'}: ${names(t.forms)}`,
      `Reports: ${names(t.reports)}`,
      ...(t.automations?.length ? [`${t.automations.length === 1 ? 'Automation' : 'Automations'}: ${names(t.automations)}`] : []),
      `${exampleCount(t)} example records you can remove in one step`,
    ],
  };
}

export interface Applied { app: AppDef; tables: Map<string, TableDef>; examples: number }   // tables by their template key

/** The names a template gives, turned into the ids of what was made from them, or a failure naming the template and the name. */
class Made {
  readonly tableIds = new Map<string, string>();                   // by table key
  readonly fieldIds = new Map<string, Map<string, string>>();      // by table key, then field name
  readonly exampleIds = new Map<string, Map<string, string>>();    // by table key, then example key

  constructor(readonly template: TemplateDef) {}

  fail(what: string): never {
    throw new Error(`Template "${this.template.id}": ${what}`);
  }

  table(key: string): TemplateTable {
    return this.template.tables.find((t) => t.key === key) ?? this.fail(`no table "${key}"`);
  }

  tableId(key: string): string {
    return this.tableIds.get(key) ?? this.fail(`no table "${key}"`);
  }

  /** The field of that name in the table's definition. */
  field(tableKey: string, name: string): TemplateField {
    return this.table(tableKey).fields.find((f) => f.name === name) ?? this.fail(`no field "${name}" in table "${tableKey}"`);
  }

  fieldId(tableKey: string, name: string): string {
    this.field(tableKey, name);
    return this.fieldIds.get(tableKey)?.get(name) ?? this.fail(`field "${name}" of table "${tableKey}" is not made yet`);
  }

  isMade(tableKey: string, name: string): boolean {
    this.field(tableKey, name);
    return this.fieldIds.get(tableKey)?.has(name) ?? false;
  }

  /** The link field of that name in the table's definition, with the key of the table it points at. */
  link(tableKey: string, name: string): { to: string } {
    const f = this.field(tableKey, name);
    return f.type === 'link' ? { to: f.to } : this.fail(`field "${name}" of table "${tableKey}" is not a link`);
  }
}

/** The fields of the table's own that a formula's text names in square brackets. */
const namedInFormula = (formula: string): string[] => [...formula.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]!);

/** Whether everything the field reads is made already: a lookup's link and the field it shows, a rollup's link and the field it totals, a formula's fields. */
function ready(made: Made, tableKey: string, f: TemplateField): boolean {
  switch (f.type) {
    case 'lookup':
      return made.isMade(tableKey, f.link) && made.isMade(made.link(tableKey, f.link).to, f.field);
    case 'rollup':
      if (made.link(f.from, f.link).to !== tableKey) made.fail(`field "${f.link}" of table "${f.from}" does not point at "${tableKey}"`);
      return made.isMade(f.from, f.link) && (f.field === undefined || made.isMade(f.from, f.field));
    case 'formula':
      return namedInFormula(f.formula).every((name) => made.isMade(tableKey, name));
    case 'link':
      made.table(f.to);
      return true;
    default:
      return true;
  }
}

/** What `addField` is given for a field whose reads are all made. */
function fieldInput(made: Made, tableKey: string, f: TemplateField) {
  const base = { name: f.name, type: f.type as FieldType, required: f.required ?? false };
  switch (f.type) {
    case 'choice': return { ...base, options: f.options };
    case 'link': return { ...base, config: { targetTableId: made.tableId(f.to) } };
    case 'lookup': return { ...base, config: { linkFieldId: made.fieldId(tableKey, f.link), targetFieldId: made.fieldId(made.link(tableKey, f.link).to, f.field) } };
    case 'rollup': return { ...base, config: {
      childTableId: made.tableId(f.from), linkFieldId: made.fieldId(f.from, f.link), fn: f.fn,
      ...(f.field === undefined ? {} : { targetFieldId: made.fieldId(f.from, f.field) }) } };
    case 'formula': return { ...base, config: { expression: f.formula } };
    case 'autonumber': return { ...base, config: { prefix: f.prefix, digits: f.digits, next: f.next } };
    default: return base;
  }
}

/**
 * Adds every field, each table's in the order written, so a field's position is its place in the definition. The
 * tables are gone over in order, each adding fields until it reaches one whose reads are not made yet, again and again;
 * a pass that adds none is a template whose fields wait on each other in a circle.
 */
async function addFields(client: PoolClient, ctx: AccessContext, made: Made): Promise<void> {
  const waiting = new Map(made.template.tables.map((t) => [t.key, [...t.fields]]));
  for (const t of made.template.tables) made.fieldIds.set(t.key, new Map());
  while ([...waiting.values()].some((fields) => fields.length > 0)) {
    let added = 0;
    for (const t of made.template.tables) {
      const fields = waiting.get(t.key)!;
      while (fields.length > 0 && ready(made, t.key, fields[0]!)) {
        const f = fields.shift()!;
        const field = await addField(client, ctx, made.tableId(t.key), fieldInput(made, t.key, f));
        made.fieldIds.get(t.key)!.set(f.name, field.id);
        added += 1;
      }
    }
    if (added === 0) made.fail(`these fields wait on each other: ${[...waiting.values()].flat().map((f) => f.name).join(', ')}`);
  }
}

/** A report's or an automation's conditions, by field id. */
const filterOf = (made: Made, table: string, match: 'all' | 'any' | undefined, conditions: TemplateCondition[] | undefined) =>
  ({ match: match ?? 'all', conditions: (conditions ?? []).map((c) => ({ fieldId: made.fieldId(table, c.field), op: c.op, value: c.value })) });

function reportInput(made: Made, r: TemplateReport): ReportInput {
  const id = (field: string) => made.fieldId(r.table, field);
  const group = (g: TemplateGroup): ReportGroup => ({ fieldId: id(g.field), bucket: g.bucket ?? null, dir: g.dir ?? 'asc' });
  const filter = filterOf(made, r.table, r.match, r.conditions);
  if (r.kind === 'list') {
    return {
      name: r.name, filter, kind: 'list', columns: r.columns.map(id),
      sort: (r.sort ?? []).map((s) => ({ fieldId: id(s.field), dir: s.dir })),
      groupBy: r.groupBy ? group(r.groupBy) : null,
      totals: (r.totals ?? []).map((t) => ({ fieldId: id(t.field), fn: t.fn })),
    };
  }
  return {
    name: r.name, filter, kind: 'summary', groups: r.groups.map(group),
    values: (r.values ?? []).map((v) => ({ fieldId: id(v.field), fn: v.fn })),
    ...(r.chart ? { chart: r.chart } : {}),
  };
}

/** What the automations' create service is given for a template's automation: each field by id, a new action's id left for the service to give. */
function automationInput(made: Made, a: TemplateAutomation): AutomationInput {
  const actions = a.actions.map((action): AutomationAction => {
    if (action.kind === 'email') {
      return { id: '', kind: 'email', to: action.to.map((field) => ({ kind: 'person', fieldId: made.fieldId(a.table, field) })), subject: action.subject, body: action.body };
    }
    const { to } = made.link(a.table, action.link);
    return {
      id: '', kind: 'update', linkFieldId: made.fieldId(a.table, action.link),
      values: action.values.map((v) => ({ fieldId: made.fieldId(to, v.field), source: { from: v.source.from, fieldId: made.fieldId(a.table, v.source.field) } })),
    };
  });
  return { name: a.name, enabled: a.enabled, trigger: a.trigger, filter: filterOf(made, a.table, a.match, a.conditions), actions };
}

const YEARLY = /^(\d{2})-(\d{2})$/;

/** The day an example's day names, worked out from `today` (`YYYY-MM-DD`). A `day` past 28 or a `yearly` that is no day of every year is the template's mistake. */
export function exampleDay(day: TemplateDay, today: string, fail: (why: string) => never): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if ('days' in day) return addDays(today, day.days);
  if ('months' in day) {
    if (!Number.isInteger(day.day) || day.day < 1 || day.day > 28 || !Number.isInteger(day.months)) fail(`day ${day.day} of ${day.months} months is not in every month`);
    const counted = year * 12 + (month - 1) + day.months;
    return `${String(Math.floor(counted / 12)).padStart(4, '0')}-${String((counted % 12) + 1).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;
  }
  const parts = YEARLY.exec(day.yearly);
  const inYear = (y: number) => `${String(y).padStart(4, '0')}-${day.yearly}`;
  if (!parts || day.yearly === '02-29' || !isDay(inYear(2025))) fail(`"${day.yearly}" is not a day of every year`);
  return inYear(year) <= today ? inYear(year) : inYear(year - 1);
}

/** An example's values by field id: a day as `exampleDay` works it out, a link as the id of the example of that key. */
function exampleInput(made: Made, t: TemplateTable, values: Record<string, TemplateValue>, today: string): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(values)) {
    const id = made.fieldId(t.key, name);
    if (typeof value === 'object' && !('ref' in value)) input[id] = exampleDay(value, today, (why) => made.fail(`${t.key}.${name}: ${why}`));
    else if (typeof value === 'object') {
      const { to } = made.link(t.key, name);
      input[id] = made.exampleIds.get(to)?.get(value.ref) ?? made.fail(`no example "${value.ref}" in table "${to}" before table "${t.key}"`);
    } else input[id] = value;
  }
  return input;
}

/**
 * Makes an app named `name` from the template, all of it or none. `after`, when given, runs last inside the same
 * transaction, with what was made; what it throws undoes everything.
 */
export async function applyTemplate(
  pool: Pool, store: RecordStore, who: { userId: string; accountId: string }, template: TemplateDef, name: string,
  opts: { now?: () => Date; after?: (client: PoolClient, ctx: AccessContext, made: Applied) => Promise<void> } = {},
): Promise<Applied> {
  const now = opts.now ?? (() => new Date());
  return plainly(store.log, 'write', async () => {
    const today = todayIn(await accountTimeZone(pool, who.accountId), now());
    const applied = await designTransaction(pool, async (client) => {
      const app = await createApp(client, who.accountId, name);
      // The app was made by the account's owner in this very transaction, and no other connection can see it yet.
      const ctx: AccessContext = { userId: who.userId, accountId: who.accountId, appId: app.id, role: 'owner' };
      const made = new Made(template);
      for (const t of template.tables) made.tableIds.set(t.key, (await createTable(client, ctx, t.name)).id);
      await addFields(client, ctx, made);
      for (const t of template.tables) {
        if (t.nameField !== undefined) await updateTable(client, ctx, made.tableId(t.key), { labelFieldId: made.fieldId(t.key, t.nameField) });
      }
      for (const form of template.forms) {
        await createForm(client, store, ctx, made.tableId(form.table), {
          name: form.name,
          fields: form.fields.map((e) => ({
            fieldId: made.fieldId(form.table, e.field), hidden: e.hidden ?? false, required: e.required ?? false, default: e.default ?? null, keep: e.keep ?? false,
          })),
        });
      }
      const home: string[] = [];
      for (const r of template.reports) {
        const report = await createReport(client, store, ctx, made.tableId(r.table), reportInput(made, r));
        if (r.home) home.push(report.id);
      }
      await saveHome(client, ctx, { reportIds: home, version: 1 }, store.log);
      // The examples, table by table: a table's examples link only to examples of tables before it. Their tables were
      // made here and have no automation yet, so they set none off.
      const tables = new Map<string, TableDef>();
      let examples = 0;
      for (const t of template.tables) {
        const table = (await getTable(client, made.tableId(t.key)))!;
        tables.set(t.key, table);
        made.exampleIds.set(t.key, new Map());
        if (t.examples.length === 0) continue;
        const bulk = await store.bulkAddToTableMadeHere(client, ctx, table);
        const ids = await bulk.add(client, t.examples.map((e) => exampleInput(made, t, e.values, today)));
        t.examples.forEach((e, n) => {
          if (e.key !== undefined) made.exampleIds.get(t.key)!.set(e.key, ids[n]!);
        });
        await client.query(
          'insert into core.example_records (table_id, record_id) select $1, u.id from unnest($2::bigint[]) as u(id)', [table.id, ids],
        );
        examples += ids.length;
      }
      // The automations last, through the service their designer's save calls: a new app's inventory starts from
      // nothing, not from its examples.
      for (const a of template.automations ?? []) await createAutomation(client, store, ctx, made.tableId(a.table), automationInput(made, a));
      // The examples counted once, after every row of the app is made: the account's billing row is the last row this takes.
      await reserve(client, counterOf(ctx), examples);
      const result: Applied = { app, tables, examples };
      if (opts.after) await opts.after(client, ctx, result);
      return result;
    });
    return applied;
  }, { source: 'templates', refused: appChanging });
}
