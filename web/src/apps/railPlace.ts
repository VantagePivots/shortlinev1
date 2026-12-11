import { matchPath } from 'react-router-dom';

/** How a page tells which app it belongs to: by the app in its address, or by the item it loads (whose answer names the app). */
export type RailVia = { via: 'app' | 'table' | 'form' | 'report' | 'import' | 'automation' | 'role'; id: string };
/** What the rail marks as the page a person is on. `none`: the page belongs to the app but is no entry of the rail. */
export type RailCurrent =
  | { kind: 'app' | 'table' | 'form' | 'report'; id: string }
  | { kind: 'build' | 'none' };
export interface RailPlace { via: RailVia; current: RailCurrent }

type Rule = [pattern: string, via: RailVia['via'], current: (id: string) => RailCurrent, param: string];
const none = (): RailCurrent => ({ kind: 'none' });
const build = (): RailCurrent => ({ kind: 'build' });
const rule = (pattern: string, via: RailVia['via'], param: string, current: (id: string) => RailCurrent): Rule => [pattern, via, current, param];

// The pages that belong to an app, with the part of the address that names the app or the item that leads to it.
const RULES: Rule[] = [
  rule('/apps/:appId', 'app', 'appId', (id) => ({ kind: 'app', id })),
  // Build, and every page that changes how the app is made, is the Build link's page.
  ...['/apps/:appId/build', '/apps/:appId/home', '/apps/:appId/import', '/apps/:appId/automations/new', '/apps/:appId/automations/runs',
    '/apps/:appId/roles', '/apps/:appId/roles/new', '/apps/:appId/people'].map((p) => rule(p, 'app', 'appId', build)),
  rule('/roles/:roleId/edit', 'role', 'roleId', build),
  rule('/tables/:tableId', 'table', 'tableId', (id) => ({ kind: 'table', id })),
  ...['/tables/:tableId/records/new', '/tables/:tableId/records/:id', '/tables/:tableId/import'].map((p) => rule(p, 'table', 'tableId', (id) => ({ kind: 'table', id }))),
  ...['/tables/:tableId/forms/new', '/tables/:tableId/reports/new'].map((p) => rule(p, 'table', 'tableId', build)),
  ...['/forms/:formId', '/forms/:formId/records/:recordId'].map((p) => rule(p, 'form', 'formId', (id) => ({ kind: 'form', id }))),
  rule('/forms/:formId/edit', 'form', 'formId', build),
  rule('/reports/:reportId', 'report', 'reportId', (id) => ({ kind: 'report', id })),
  rule('/reports/:reportId/edit', 'report', 'reportId', build),
  ...['/imports/:importId', '/imports/:importId/check', '/imports/:importId/done'].map((p) => rule(p, 'import', 'importId', none)),
  rule('/automations/:automationId/edit', 'automation', 'automationId', build),
];

/** A part of the address as the router's own params give it: decoded, and left as it is when it is not valid encoding. */
function decoded(part: string | undefined): string | undefined {
  if (part === undefined) return undefined;
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Where a path sits among an app's pages, or null for a page that is not one of them: the account, the list of apps, the
 * sign-in pages, a new app, the print view of a report. `search` is the query of the address: a table with `?fields=1` is
 * Build's. The new-app page (`/apps/new`) is not an app.
 */
export function railPlace(pathname: string, search = ''): RailPlace | null {
  if (matchPath({ path: '/apps/new', end: true }, pathname)) return null;
  for (const [pattern, via, current, param] of RULES) {
    const match = matchPath({ path: pattern, end: true }, pathname);
    const id = decoded(match?.params[param]);
    if (!id) continue;
    // A table opened to change its fields is a page of Build, not of the table.
    const fields = pattern === '/tables/:tableId' && new URLSearchParams(search).get('fields') === '1';
    return { via: { via, id }, current: fields ? build() : current(id) };
  }
  return null;
}
