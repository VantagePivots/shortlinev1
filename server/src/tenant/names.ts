// The only place ids become SQL identifiers. Every piece of dynamic SQL that
// names a schema, table or column must get the name from here.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;

function hex(id: string): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('not a uuid');
  return id.replaceAll('-', '').toLowerCase();
}

export const schemaName = (accountId: string): string => `acct_${hex(accountId)}`;
export const tableName = (tableId: string): string => `t_${hex(tableId)}`;
export const columnName = (fieldId: string): string => `f_${hex(fieldId)}`;

export function quoteIdent(name: string): string {
  if (typeof name !== 'string' || !IDENT_RE.test(name)) throw new Error('invalid identifier');
  return `"${name}"`;
}

export function qualified(accountId: string, tableId: string): string {
  return `${quoteIdent(schemaName(accountId))}.${quoteIdent(tableName(tableId))}`;
}
