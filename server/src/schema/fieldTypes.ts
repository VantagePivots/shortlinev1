import type { FieldType, PlainFieldType } from '@shortline/shared';
import { linkConstraintName, qualified, quoteIdent } from '../tenant/names.js';

/** Postgres column definition for each plain field type. Fixed text, never built from customer input. */
export const PG_TYPE: Record<PlainFieldType, string> = {
  text: 'text',
  number: 'numeric(21,6)',
  date: 'date',
  checkbox: 'boolean not null default false',
  choice: 'text',
};

export const PLAIN_TYPES = Object.keys(PG_TYPE) as readonly PlainFieldType[];
export const FIELD_TYPES: readonly FieldType[] = [...PLAIN_TYPES, 'link', 'lookup', 'rollup', 'formula'];

export function isPlainType(v: unknown): v is PlainFieldType {
  return typeof v === 'string' && Object.hasOwn(PG_TYPE, v);
}

export function isFieldType(v: unknown): v is FieldType {
  return typeof v === 'string' && (FIELD_TYPES as readonly string[]).includes(v);
}

/** Lookups, rollups and formulas are worked out when records are read: they have no column and are never written. */
export function isCalculatedType(type: FieldType): boolean {
  return type === 'lookup' || type === 'rollup' || type === 'formula';
}

/** Column definition for a link field: the target record id, refusing deletes of a linked target record. */
export function linkColumnSql(accountId: string, targetTableId: string, fieldId: string): string {
  return `bigint constraint ${quoteIdent(linkConstraintName(fieldId))} references ${qualified(accountId, targetTableId)}(id) on delete restrict`;
}
