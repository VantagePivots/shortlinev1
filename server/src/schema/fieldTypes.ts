import type { PlainFieldType } from '@shortline/shared';

/** Postgres column definition for each plain field type. Fixed text, never built from customer input. */
export const PG_TYPE: Record<PlainFieldType, string> = {
  text: 'text',
  number: 'numeric(21,6)',
  date: 'date',
  checkbox: 'boolean not null default false',
  choice: 'text',
};

export const PLAIN_TYPES = Object.keys(PG_TYPE) as readonly PlainFieldType[];
export const FIELD_TYPES = PLAIN_TYPES;

export function isPlainType(v: unknown): v is PlainFieldType {
  return typeof v === 'string' && Object.hasOwn(PG_TYPE, v);
}

export function isFieldType(v: unknown): v is PlainFieldType {
  return isPlainType(v);
}
