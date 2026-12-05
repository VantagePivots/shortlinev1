import type { FieldType } from '@shortline/shared';

/** Postgres column definition for each field type. Fixed text, never built from customer input. */
export const PG_TYPE: Record<FieldType, string> = {
  text: 'text',
  number: 'numeric(21,6)',
  date: 'date',
  checkbox: 'boolean not null default false',
  choice: 'text',
};

export const FIELD_TYPES = Object.keys(PG_TYPE) as FieldType[];

export function isFieldType(v: unknown): v is FieldType {
  return typeof v === 'string' && Object.hasOwn(PG_TYPE, v);
}
