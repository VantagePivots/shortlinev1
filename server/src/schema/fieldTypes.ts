import type { FieldType, PlainFieldType } from '@shortline/shared';
import { PLAIN_FIELD_TYPES, isCalculatedFieldType, isPlainFieldType } from '@shortline/shared/formula';
import { linkConstraintName, qualified, quoteIdent } from '../tenant/names.js';

/** Postgres column definition for each plain field type. Fixed text, never built from customer input. */
export const PG_TYPE: Record<PlainFieldType, string> = {
  text: 'text',
  number: 'numeric(21,6)',
  date: 'date',
  checkbox: 'boolean not null default false',
  choice: 'text',
};

export const FIELD_TYPES: readonly FieldType[] = [...PLAIN_FIELD_TYPES, 'link', 'lookup', 'rollup', 'formula', 'attachment'];

/** Text, number, date, checkbox and choice: the shared rule. */
export const isPlainType = isPlainFieldType;

export function isFieldType(v: unknown): v is FieldType {
  return typeof v === 'string' && (FIELD_TYPES as readonly string[]).includes(v);
}

/** Lookups, rollups and formulas are worked out when records are read: they have no column and are never written (the shared rule). */
export const isCalculatedType = isCalculatedFieldType;

/**
 * Whether a field of this type has a column in its record table: a plain field or a link. A calculated field is worked
 * out when read, and an attachment field's files are kept in core.files.
 */
export const hasColumn = (type: FieldType): boolean => isPlainType(type) || type === 'link';

/** Column definition for a link field: the target record id, refusing deletes of a linked target record. */
export function linkColumnSql(accountId: string, targetTableId: string, fieldId: string): string {
  return `bigint constraint ${quoteIdent(linkConstraintName(fieldId))} references ${qualified(accountId, targetTableId)}(id) on delete restrict`;
}
