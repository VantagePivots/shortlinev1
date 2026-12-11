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

/** Where a file's bytes are kept: '<account schema>/<file id, lower case>'. Only an id the server made goes in. */
export function fileKey(accountId: string, fileId: string): string {
  if (!isUuid(fileId)) throw new Error('not a uuid');
  return `${schemaName(accountId)}/${fileId.toLowerCase()}`;
}
/** Where a picture's small preview is kept, beside the file itself. */
export const thumbKey = (accountId: string, fileId: string): string => `${fileKey(accountId, fileId)}.thumb`;

const FILE_KEY_RE = /^acct_[0-9a-f]{32}\/([^/]+?)(?:\.thumb)?$/;

/** True for a key fileKey or thumbKey could have made, and for nothing else. */
export function isFileKey(key: unknown): key is string {
  const m = typeof key === 'string' ? FILE_KEY_RE.exec(key) : null;
  return m !== null && isUuid(m[1]) && m[1] === m[1]!.toLowerCase();
}

export const linkConstraintName = (fieldId: string): string => `k_${hex(fieldId)}`;
export const linkIndexName = (fieldId: string): string => `i_${hex(fieldId)}`;
/** The index of a person field's column, which `is me` and a rule naming a person read through. */
export const userIndexName = (fieldId: string): string => `ui_${hex(fieldId)}`;
/** The unique index of an Automatic number field's column: no two records of a table are ever given one number. */
export const autoNumberIndexName = (fieldId: string): string => `an_${hex(fieldId)}`;
export const labelAlias = (fieldId: string): string => `l_${hex(fieldId)}`;
export const formulaAlias = (fieldId: string): string => `x_${hex(fieldId)}`;

/** The alias of one step of a long formula, worked out in its own subquery: x_<hex>_<step>. */
export function formulaStepAlias(fieldId: string, step: number): string {
  if (!Number.isSafeInteger(step) || step < 0) throw new Error('not a step number');
  return `x_${hex(fieldId)}_${step}`;
}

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
