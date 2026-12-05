export type PlainFieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export type FieldType = PlainFieldType | 'link' | 'lookup' | 'rollup';
export type RollupFn = 'count' | 'sum' | 'avg' | 'min' | 'max';
export interface LinkConfig { kind: 'link'; targetTableId: string }
export interface LookupConfig { kind: 'lookup'; linkFieldId: string; targetFieldId: string }
export interface RollupConfig {
  kind: 'rollup'; childTableId: string; linkFieldId: string; fn: RollupFn; targetFieldId: string | null;
}
export type FieldConfig = LinkConfig | LookupConfig | RollupConfig;
export interface FieldDef {
  id: string; tableId: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null; // options: choice only
  config: FieldConfig | null;                                     // null for the five plain types
}
export interface TableDef { id: string; appId: string; name: string; labelFieldId: string | null; fields: FieldDef[] }
export interface LinkValue { id: string; label: string }
export interface AppDef { id: string; name: string }
export type CellValue = string | number | boolean | LinkValue | null; // date travels as 'YYYY-MM-DD'
export interface RecordDto {
  id: string; version: number; values: Record<string, CellValue>; // keyed by field id
  label: string;
  createdAt: string; updatedAt: string;
}
export interface Page<T> { items: T[]; nextCursor: string | null }
export type ErrorCode = 'unauthenticated' | 'email_unverified' | 'forbidden'
  | 'not_found' | 'conflict' | 'invalid' | 'rate_limited';
export interface ApiError { error: { code: ErrorCode; message: string; fields?: Record<string, string> } }
export interface Me { userId: string; email: string; accountId: string; accountName: string; isOwner: boolean }
