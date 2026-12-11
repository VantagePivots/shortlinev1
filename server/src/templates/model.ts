// What a template is: data. Tables, fields, forms, reports, automations and example records, each named in words;
// `applyTemplate` turns the names into ids as it makes each thing through the service a person's own request would call.
import type { DateBucket, DateValue, FilterOp, ReportChart, RollupFn, ScheduleRepeat, SortDir, TotalFn } from '@tabulary/shared';
import type { TemplateId } from '@tabulary/shared/templates';

/**
 * An example's value: text, a number as decimal text, yes or no; a day, worked out from today; or the example of that
 * key in the linked table. A person field is left empty: a template knows no person.
 * A day is one of: so many days from today (`days`); day `day` (1 to 28, so every month has it) of the month so many
 * months from this one (`months`, 0 this month, -1 last month); or the last day on or before today that falls on
 * `MM-DD` (`yearly`, never 02-29), so a harvest is dated in its own season and within the last year.
 */
export type TemplateDay = { days: number } | { months: number; day: number } | { yearly: string };
export type TemplateValue = string | boolean | TemplateDay | { ref: string };
export type TemplateField = { name: string; required?: boolean } & (
  | { type: 'text' | 'number' | 'date' | 'checkbox' | 'attachment' | 'user' }
  | { type: 'choice'; options: string[] }
  | { type: 'link'; to: string }                                                   // a table's key
  | { type: 'lookup'; link: string; field: string }                               // a link field of this table; a field of the table it points at
  | { type: 'rollup'; from: string; link: string; fn: RollupFn; field?: string }  // a table's key, its link field that points here, the field totalled
  | { type: 'formula'; formula: string }
  | { type: 'autonumber'; prefix?: string; digits?: number; next?: number });   // numbers the table's records; the counter starts at `next` (1)
export interface TemplateExample { key?: string; values: Record<string, TemplateValue> }   // values by field name
/** `nameField` only when records are named by a field other than the table's first plain one. */
export interface TemplateTable { key: string; name: string; nameField?: string; fields: TemplateField[]; examples: TemplateExample[] }
/** A form entry. A link field takes no default: a template names no record. */
export interface TemplateFormField { field: string; hidden?: boolean; required?: boolean; keep?: boolean; default?: string | boolean }
export interface TemplateForm { table: string; name: string; fields: TemplateFormField[] }
/** A condition on a field that is not a link: a template names no record. On a person field, only one that names nobody (`isMe`, `empty`). */
export interface TemplateCondition { field: string; op: FilterOp; value: string | string[] | DateValue | null }
export interface TemplateGroup { field: string; bucket?: DateBucket; dir?: SortDir }
export type TemplateReport = { table: string; name: string; home?: boolean; match?: 'all' | 'any'; conditions?: TemplateCondition[] } & (
  | { kind: 'list'; columns: string[]; sort?: { field: string; dir: SortDir }[]; groupBy?: TemplateGroup; totals?: { field: string; fn: TotalFn }[] }
  | { kind: 'summary'; groups: TemplateGroup[]; values?: { field: string; fn: TotalFn }[]; chart?: ReportChart });
/** What sets an automation off: a record added to its table, or a schedule (for each record that meets its conditions, or once). */
export type TemplateTrigger = { kind: 'added' } | { kind: 'schedule'; repeat: ScheduleRepeat; at: string; each: boolean };
/**
 * What an automation does. `update`: changes the record its table's link field `link` points to, each of that table's
 * fields named in `values` moved by a number field of its own table (`source.field`). `email`: to the person each of its own table's
 * person fields `to` holds; the subject and body name its fields as `{Field name}`. A template knows no address.
 */
export type TemplateAction =
  | { kind: 'update'; link: string; values: { field: string; source: { from: 'increase' | 'decrease'; field: string } }[] }
  | { kind: 'email'; to: string[]; subject: string; body: string };
/** An automation of a table's: a condition names no record and no person (an automation is no person), as a report's names no record. */
export interface TemplateAutomation {
  table: string; name: string; enabled: boolean; trigger: TemplateTrigger;
  match?: 'all' | 'any'; conditions?: TemplateCondition[]; actions: TemplateAction[];
}
export interface TemplateDef {
  id: TemplateId; name: string; about: string; appName: string;
  tables: TemplateTable[]; forms: TemplateForm[]; reports: TemplateReport[]; automations?: TemplateAutomation[];
}
