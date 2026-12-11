import type { FieldType, PlainFieldType } from '@tabulary/shared';
import { PLAIN_FIELD_TYPES, isCalculatedFieldType, isPlainFieldType } from '@tabulary/shared/formula';
import { linkConstraintName, qualified, quoteIdent } from '../tenant/names.js';

/** Postgres column definition for each plain field type. Fixed text, never built from customer input. */
export const PG_TYPE: Record<PlainFieldType, string> = {
  text: 'text',
  number: 'numeric(21,6)',
  date: 'date',
  checkbox: 'boolean not null default false',
  choice: 'text',
};

export const FIELD_TYPES: readonly FieldType[] = [...PLAIN_FIELD_TYPES, 'link', 'lookup', 'rollup', 'formula', 'attachment', 'user', 'autonumber'];

/** Text, number, date, checkbox and choice: the shared rule. */
export const isPlainType = isPlainFieldType;

export function isFieldType(v: unknown): v is FieldType {
  return typeof v === 'string' && (FIELD_TYPES as readonly string[]).includes(v);
}

/**
 * Lookups, rollups and formulas are worked out when records are read and have no column; an Automatic number has one,
 * but the server alone writes it, when the record is made. None is ever written by a person (the shared rule).
 */
export const isCalculatedType = isCalculatedFieldType;

/**
 * Whether a field of this type has a column in its record table: a plain field, a link, a person field or an
 * Automatic number. A lookup, rollup or formula is worked out when read, and an attachment field's files are kept in
 * core.files.
 */
export const hasColumn = (type: FieldType): boolean => isPlainType(type) || type === 'link' || type === 'user' || type === 'autonumber';

/** Column definition for a link field: the target record id, refusing deletes of a linked target record. */
export function linkColumnSql(accountId: string, targetTableId: string, fieldId: string): string {
  return `bigint constraint ${quoteIdent(linkConstraintName(fieldId))} references ${qualified(accountId, targetTableId)}(id) on delete restrict`;
}

/**
 * Column definition for a person field: the person's id, with no reference to core.users. A reference would make
 * adding the column, and dropping it with its field, table or app, lock the users table that every signed-in request of
 * every account reads. Who may be written is checked against the app's people on every save instead, and an id whose
 * person is no longer in the account reads as no one.
 */
export const userColumnSql = (): string => 'uuid';
