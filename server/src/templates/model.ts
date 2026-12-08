// What a template is: data. Tables, fields, forms, reports and example records, each named in words; `applyTemplate`
// turns the names into ids as it makes each thing through the service a person's own request would call.
import type { DateBucket, DateValue, FilterOp, ReportChart, RollupFn, SortDir, TotalFn } from '@shortline/shared';
import type { TemplateId } from '@shortline/shared/templates';

/** An example's value: text, a number as decimal text, yes or no; a day so many days from today; or the example of that key in the linked table. A person field is left empty: a template knows no person. */
export type TemplateValue = string | boolean | { days: number } | { ref: string };
export type TemplateField = { name: string; required?: boolean } & (
  | { type: 'text' | 'number' | 'date' | 'checkbox' | 'attachment' | 'user' }
  | { type: 'choice'; options: string[] }
  | { type: 'link'; to: string }                                                   // a table's key
  | { type: 'lookup'; link: string; field: string }                               // a link field of this table; a field of the table it points at
  | { type: 'rollup'; from: string; link: string; fn: RollupFn; field?: string }  // a table's key, its link field that points here, the field totalled
  | { type: 'formula'; formula: string });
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
export interface TemplateDef {
  id: TemplateId; name: string; about: string; appName: string;
  tables: TemplateTable[]; forms: TemplateForm[]; reports: TemplateReport[];
}
