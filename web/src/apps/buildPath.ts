/** The way to the Build page of an app. */
export const buildPath = (appId: string) => `/apps/${encodeURIComponent(appId)}/build`;
/** The way to a table's fields: the table's page, opened to change them. */
export const editFieldsPath = (tableId: string) => `/tables/${encodeURIComponent(tableId)}?fields=1`;
