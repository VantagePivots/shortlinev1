export type FieldType = 'text' | 'number' | 'date' | 'checkbox' | 'choice';
export interface FieldDef {
  id: string; tableId: string; name: string; type: FieldType;
  required: boolean; position: number; options: string[] | null; // options: choice only
}
export interface TableDef { id: string; appId: string; name: string; fields: FieldDef[] }
export interface AppDef { id: string; name: string }
export type CellValue = string | number | boolean | null;      // date travels as 'YYYY-MM-DD'
export interface RecordDto {
  id: string; version: number; values: Record<string, CellValue>; // keyed by field id
  createdAt: string; updatedAt: string;
}
export interface Page<T> { items: T[]; nextCursor: string | null }
export type ErrorCode = 'unauthenticated' | 'email_unverified' | 'forbidden'
  | 'not_found' | 'conflict' | 'invalid' | 'rate_limited';
export interface ApiError { error: { code: ErrorCode; message: string; fields?: Record<string, string> } }
export interface Me { userId: string; email: string; accountId: string; accountName: string; isOwner: boolean }
