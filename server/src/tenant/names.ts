// The only place ids become SQL identifiers. Every piece of dynamic SQL that
// names a schema, table or column must get the name from here.

import { isUuid } from '../lib/common.js';

const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;

function hex(id: string): string {
  if (!isUuid(id)) throw new Error('not a uuid');
  return id.replaceAll('-', '').toLowerCase();
}

export const schemaName = (accountId: string): string => `acct_${hex(accountId)}`;
export const tableName = (tableId: string): string => `t_${hex(tableId)}`;
export const columnName = (fieldId: string): string => `f_${hex(fieldId)}`;

export const linkConstraintName = (fieldId: string): string => `k_${hex(fieldId)}`;
export const linkIndexName = (fieldId: string): string => `i_${hex(fieldId)}`;
export const labelAlias = (fieldId: string): string => `l_${hex(fieldId)}`;

const CONSTRAINT_RE = /^k_([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/;

/** The field id a link constraint name was made from; null for any other name. */
export function fieldIdFromConstraint(name: unknown): string | null {
  const m = typeof name === 'string' ? CONSTRAINT_RE.exec(name) : null;
  return m ? m.slice(1).join('-') : null;
}

export function quoteIdent(name: string): string {
  if (typeof name !== 'string' || !IDENT_RE.test(name)) throw new Error('invalid identifier');
  return `"${name}"`;
}

export function qualified(accountId: string, tableId: string): string {
  return `${quoteIdent(schemaName(accountId))}.${quoteIdent(tableName(tableId))}`;
}
