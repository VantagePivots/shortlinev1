export type PlainFieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup' | 'formula' | 'attachment';
export type RollupFn = 'count' | 'sum' | 'avg' | 'min' | 'max';
export type FormulaType = 'number' | 'text' | 'date' | 'checkbox';          // checkbox = yes/no
export type FormulaOp = 'or' | 'and' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '&' | '+' | '-' | '*' | '/';
export type FormulaFn = 'if' | 'isblank' | 'round' | 'abs' | 'floor' | 'ceil' | 'min' | 'max' | 'text' | 'upper'
  | 'lower' | 'trim' | 'len' | 'left' | 'right' | 'today' | 'year' | 'month' | 'day' | 'date';
export type FormulaNode =
  | { k: 'num'; v: string }                                   // digits: up to 15 before the point and 6 after, no sign
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'field'; id: string }                                // a field of the formula's own table
  | { k: 'neg'; x: FormulaNode }
  | { k: 'not'; x: FormulaNode }
  | { k: 'op'; op: FormulaOp; a: FormulaNode; b: FormulaNode }
  | { k: 'fn'; fn: FormulaFn; args: FormulaNode[] };
export interface LinkConfig { kind: 'link'; targetTableId: string }
export interface LookupConfig { kind: 'lookup'; linkFieldId: string; targetFieldId: string }
export interface RollupConfig {
  kind: 'rollup'; childTableId: string; linkFieldId: string; fn: RollupFn; targetFieldId: string | null;
}
export interface FormulaConfig {
  kind: 'formula'; ast: FormulaNode; resultType: FormulaType;
  expression: string;   // rebuilt from ast with the fields' current names on every read; never stored
}
export type FieldConfig = LinkConfig | LookupConfig | RollupConfig | FormulaConfig;
export interface FieldDef {
  id: string; tableId: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null; // options: choice only
  config: FieldConfig | null;                                     // null for the five plain types
}
export interface TableDef { id: string; appId: string; name: string; labelFieldId: string | null; fields: FieldDef[] }
export interface LinkValue { id: string; label: string }
export interface AppDef { id: string; name: string }
/** One file of an attachment field as a record carries it. `contentType` is what the server found the file to be. */
export interface AttachmentValue { id: string; name: string; size: number; contentType: string; hasThumb: boolean }
export type CellValue = string | number | boolean | LinkValue | AttachmentValue[] | null; // date travels as 'YYYY-MM-DD'
/** How many attached files a table holds, and in which fields; fields holding none are left out. */
export interface FileCounts { total: number; byField: Record<string, number> }
export interface RecordDto {
  id: string; version: number; values: Record<string, CellValue>; // keyed by field id
  label: string;
  createdAt: string; updatedAt: string;
}
export interface Page<T> { items: T[]; nextCursor: string | null }
export type ErrorCode = 'unauthenticated' | 'email_unverified' | 'forbidden'
  | 'not_found' | 'conflict' | 'invalid' | 'rate_limited' | 'busy';
export interface ApiError { error: { code: ErrorCode; message: string; fields?: Record<string, string> } }
export interface Me { userId: string; email: string; accountId: string; accountName: string; isOwner: boolean }
/**
 * One entry of a form as it is written and stored. `default` by the field's kind: text and choice a string; number a
 * decimal string (a number is accepted on write and stored as its decimal string); date `YYYY-MM-DD` or the keyword
 * 'today'; checkbox true or false; link the target record's id as a string. Calculated fields (lookup, rollup, formula)
 * are entries only as read-only lines: hidden, required and keep false, default null.
 */
export interface FormFieldInput { fieldId: string; hidden: boolean; required: boolean; default: string | boolean | null; keep: boolean }
/** One entry as read: a link default comes with its record's name; a default no longer valid for its field reads null. */
export interface FormField extends Omit<FormFieldInput, 'default'> { default: string | boolean | LinkValue | null }
export interface FormSummary { id: string; tableId: string; name: string }    // id 'default' for the default form
export interface AppFormSummary extends FormSummary { tableName: string }
export interface FormDef extends FormSummary { fields: FormField[] }          // entries in form order
export interface FormView { form: FormDef; table: TableDef; timeZone: string }
export interface FormInput { name: string; fields: FormFieldInput[] }        // POST body; PATCH takes either key
