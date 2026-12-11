export type PlainFieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup' | 'formula' | 'attachment' | 'user' | 'autonumber';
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
/**
 * An Automatic number field's settings: new records are given `prefix` and then the next number, padded with zeros on
 * the left to at least `digits` digits. `next` is the number the next record gets; it is read from the field's counter,
 * and only ever raised by a designer.
 */
export interface AutoNumberConfig { kind: 'autonumber'; prefix: string; digits: number; next: number }
export type FieldConfig = LinkConfig | LookupConfig | RollupConfig | FormulaConfig | AutoNumberConfig;
export interface FieldDef {
  id: string; tableId: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null; // options: choice only
  config: FieldConfig | null;                                     // null for the five plain types
}
/**
 * What the reader may do with a table and its records. `readOnly`: ids of the fields they receive and may not change.
 * `ruled`: whether the reader's role lets them see only some of the table's records (always sent by the server).
 */
export interface TableRights { design: boolean; add: boolean; change: boolean; delete: boolean; export: boolean; readOnly: string[]; ruled?: boolean }
/** `access`: always sent by the routes that answer a table. */
/**
 * `nameFieldId`: the field the reader's records are named by (the chosen record-name field while it can be worked out,
 * else the first plain field), null when there is none or it is hidden from the reader; sent with `access`.
 */
export interface TableDef { id: string; appId: string; name: string; labelFieldId: string | null; fields: FieldDef[]; access?: TableRights; nameFieldId?: string | null }
export interface LinkValue { id: string; label: string }
/** A person field's value as read: the person's id and name, in the shape of a link's value. Written as the id, or null. */
export type UserValue = LinkValue;
/** A person as others in an app see them: their name, or their email while they have given none. */
export interface Person { userId: string; name: string }
export type AppRole = 'owner' | 'admin' | 'member';
/**
 * `role` and `timeZone` (the account's time zone, the same for every app): always sent by GET /api/apps; a create and a
 * rename answer the app alone. `frozen`: sent only while the account is paused.
 */
export interface AppDef { id: string; name: string; role?: AppRole; timeZone?: string; frozen?: true }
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
 * 'today'; checkbox true or false; link the target record's id as a string; a person field takes none. Calculated
 * fields (lookup, rollup, formula) are entries only as read-only lines: hidden, required and keep false, default null.
 */
export interface FormFieldInput { fieldId: string; hidden: boolean; required: boolean; default: string | boolean | null; keep: boolean }
/** One entry as read: a link default comes with its record's name; a default no longer valid for its field reads null. */
export interface FormField extends Omit<FormFieldInput, 'default'> { default: string | boolean | LinkValue | null }
export interface FormSummary { id: string; tableId: string; name: string }    // id 'default' for the default form
export interface AppFormSummary extends FormSummary { tableName: string }
export interface FormDef extends FormSummary { fields: FormField[] }          // entries in form order
export interface FormView { form: FormDef; table: TableDef; timeZone: string }
export interface FormInput { name: string; fields: FormFieldInput[] }        // POST body; PATCH takes either key

/** What a field holds, for filtering, grouping and totals: a lookup, rollup or formula takes the kind of its result. */
export type ValueKind = 'text' | 'number' | 'date' | 'checkbox' | 'choice' | 'link' | 'attachment' | 'user';
export type FilterOp =
  | 'is' | 'isNot' | 'contains' | 'notContains' | 'startsWith' | 'empty' | 'notEmpty'
  | 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'before' | 'after' | 'onOrBefore' | 'onOrAfter'
  | 'checked' | 'notChecked' | 'anyOf'
  | 'isMe' | 'isNotMe'                                        // a person field's; neither takes a value
  | 'between';                                                // a date field's, for a run only (a report page's filter bar), never saved
export type PeriodName = 'today' | 'yesterday' | 'tomorrow' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth'
  | 'thisYear' | 'lastYear' | 'lastDays' | 'nextDays';
/** A date condition's value: one day, or a named period worked out when the report runs (`days` only for lastDays and nextDays). */
export type DateValue = { date: string } | { period: PeriodName; days?: number };
/** A link condition's record. As read, `label` is the record's name, or null when it no longer exists or can't be seen. */
export interface LinkRef { id: string; label: string | null }
/** A date condition's span for `between`: both days included; either may be null for no limit on that side, not both. */
export interface DateSpan { from: string | null; to: string | null }
export type ConditionValue = string | string[] | DateValue | LinkRef | LinkRef[] | DateSpan | null;
export interface Condition { fieldId: string; op: FilterOp; value: ConditionValue }
export interface Filter { match: 'all' | 'any'; conditions: Condition[] }

export type SortDir = 'asc' | 'desc';
export type DateBucket = 'day' | 'week' | 'month' | 'quarter' | 'year';
export interface SortLevel { fieldId: string; dir: SortDir }
/** A grouping level: `bucket` for a date field (day when not given), null for any other. */
export interface ReportGroup { fieldId: string; bucket: DateBucket | null; dir: SortDir }
export type TotalFn = 'sum' | 'avg' | 'min' | 'max';
export interface ReportTotal { fieldId: string; fn: TotalFn }
export type ReportKind = 'list' | 'summary';
export interface ListParts { kind: 'list'; columns: string[]; sort: SortLevel[]; groupBy: ReportGroup | null; totals: ReportTotal[] }
export type ChartType = 'bar' | 'line' | 'pie';
/** How a summary is drawn: `value` 0 draws the count of records, n (from 1) the summary's nth value. */
export interface ReportChart { type: ChartType; value: number }
export interface SummaryParts { kind: 'summary'; groups: ReportGroup[]; values: ReportTotal[]; chart?: ReportChart }
/** What a report shows, without its name: what the store runs and the designer previews. */
export type ReportBody = { filter: Filter } & (ListParts | SummaryParts);
/** A report as written (POST body; PATCH adds `version`). */
export type ReportInput = { name: string } & ReportBody;
export type ReportDef = { id: string; tableId: string; version: number } & ReportInput;
export interface ReportSummary { id: string; tableId: string; name: string; kind: ReportKind; columns: string[]; uses: string[] }   // columns: [] for a summary; uses: the ids of the fields it filters, sorts, groups or totals by
export interface AppReportSummary extends ReportSummary { tableName: string }
export interface ReportView { report: ReportDef; table: TableDef; timeZone: string }

/** A group's value: text in lower case without the white space around it, a number as decimal text, a date bucket's first day, yes/no, a linked record's id; null for (empty). */
export type GroupValue = string | boolean | null;
/** A total as decimal text; null when there was nothing to total. */
export interface TotalValue { fieldId: string; fn: TotalFn; value: string | null }
export interface ListGroupHead {
  value: GroupValue; label: string; count: number; totals: TotalValue[];
  start: number; size: number;   // which of the page's records are in it
  continued: boolean;            // it began on an earlier page
}
export interface ListResult {
  kind: 'list';
  columns: string[];             // the fields shown, in order: the report's columns that can be read
  records: RecordDto[];
  total: number;                 // records that match
  page: number; pages: number; pageSize: number;
  groups: ListGroupHead[] | null;   // null when the report is not grouped
  totals: TotalValue[];          // for the whole report
  filtered?: string;             // what the page's own filters were, in words (`Filtered: ...`); left out when none were on
}
export interface SummaryLine { count: number; values: (string | null)[] }   // values in the report's order
export interface SummaryGroup extends SummaryLine { value: GroupValue; label: string; groups: SummaryGroup[] | null }
export interface SummaryResult { kind: 'summary'; groups: SummaryGroup[]; total: SummaryLine; truncated: boolean; filtered?: string }
export type ReportResult = ListResult | SummaryResult;

/** The reports an app's home page shows, in order, and the version a change of the list starts from. */
export interface AppHome { reportIds: string[]; version: number }
export type ExportFormat = 'csv' | 'xlsx';

/** How a role treats a field of a table it names; a field not named is shown. */
export type FieldRule = 'readOnly' | 'hidden';
/** What a role allows on one table it names (a table it does not name cannot be viewed). `records`: null for every record. */
export interface TableRule { add: boolean; change: boolean; delete: boolean; export: boolean; fields: Record<string, FieldRule>; records: Filter | null }
/** A role's tables, by table id. */
export interface RoleBody { tables: Record<string, TableRule> }
/** A role as written (POST body; PATCH adds `version`). */
export type RoleInput = { name: string } & RoleBody;
export type RoleDef = { id: string; appId: string; version: number } & RoleInput;
export interface RoleSummary { id: string; name: string; people: number }
/** A member of the account as an app's designers see them. `role`: 'owner', 'admin', a role's id, or null for none. */
export interface AppMember { userId: string; name: string; email: string; pending: boolean; role: string | null }

// Automations: when a record is added or changed, a field reaches a value, a date arrives or a schedule comes round,
// and its conditions hold, an automation changes the record, adds a record or sends an email.
export type TriggerKind = 'added' | 'changed' | 'reaches' | 'date' | 'schedule';
/** How often a schedule runs: every day; on chosen days of the week (0 Sunday to 6 Saturday); or on a day of the month (in a shorter month, its last day). */
export type ScheduleRepeat = { every: 'day' } | { every: 'week'; days: number[] } | { every: 'month'; day: number };
export type AutomationTrigger =
  | { kind: 'added' }
  | { kind: 'changed'; fieldIds: string[] }                          // none: any change
  | { kind: 'reaches' }                                              // the conditions were not met before the write and are met after it
  | { kind: 'date'; fieldId: string; days: number; at: string }      // days: 0 on the day, -2 two days before, 3 three days after; at: 'HH:MM'
  | { kind: 'schedule'; repeat: ScheduleRepeat; at: string; each: boolean };   // each: once for each record that meets the conditions; false: once, with no record
/** Where a field's value comes from when an action writes a record. `field`, `increase` and `decrease` name a field of the record the automation runs for. */
export type ValueSource =
  | { from: 'fixed'; value: string | boolean | LinkRef | null }      // by the target field's kind, as a form's default is; null empties the field
  | { from: 'field'; fieldId: string }
  | { from: 'today' }
  | { from: 'increase' | 'decrease'; fieldId: string };              // a change only: the target number field moved by a number field's value
export interface FieldSetting { fieldId: string; source: ValueSource }   // fieldId: a field of the record written
export type MailTo = { kind: 'address'; address: string } | { kind: 'field'; fieldId: string } | { kind: 'person'; fieldId: string };   // person: a person field's person
export type AutomationAction =
  | { id: string; kind: 'email'; to: MailTo[]; subject: string; body: string }           // subject and body: text with {Field name} placeholders
  | { id: string; kind: 'add'; tableId: string; values: FieldSetting[] }                 // a record in a table of the same app
  | { id: string; kind: 'update'; linkFieldId: string | null; values: FieldSetting[] };  // this record (null), or the record that link field points to
export interface AutomationBody { trigger: AutomationTrigger; filter: Filter; actions: AutomationAction[] }
/** An automation as written (POST body; PATCH adds `version`). */
export type AutomationInput = { name: string; enabled: boolean } & AutomationBody;
export type OffReason = 'failures';
export type AutomationDef = { id: string; appId: string; tableId: string; version: number; offReason: OffReason | null } & AutomationInput;
export interface AutomationSummary {
  id: string; tableId: string; tableName: string; name: string; trigger: TriggerKind;
  enabled: boolean; offReason: OffReason | null; failedInARow: number;
}
export interface AutomationView { automation: AutomationDef; table: TableDef; timeZone: string }
export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
export interface RunOutcome { actionId: string; status: 'done' | 'failed'; text: string }
export interface RunEntry {
  id: string; automationId: string; automationName: string; tableId: string;
  /** The record it ran for; null for a run with none. `label` is null when the record no longer exists or the reader may not see it. */
  record: { id: string; label: string | null } | null;
  event: TriggerKind; status: RunStatus;
  at: string;                        // when it was queued, ISO
  when: string;                      // the same moment as `2026-12-10 06:00`, in the account's time zone
  note: string | null;               // why it was stopped, or what failed before any action ran
  outcomes: RunOutcome[];            // one for each action reached, in the order they ran
  canRunAgain: boolean;              // failed, and its automation is on
  /** 1 when the run is first queued, raised by one in the same step in which `Run again` sets it `queued`. */
  attempt: number;
}
export interface RunPage { runs: RunEntry[]; next: string | null }   // next: the `before` of the page of older runs
