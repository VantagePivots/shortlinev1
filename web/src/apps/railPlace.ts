import { matchPath } from 'react-router-dom';

/** How a page tells which app it belongs to: by the app in its address, or by the item it loads (whose answer names the app). */
export type RailVia = { via: 'app' | 'table' | 'form' | 'report' | 'import' | 'automation' | 'role'; id: string };
/** What the rail marks as the page a person is on. `none`: the page belongs to the app but is no entry of the rail. */
export type RailCurrent =
  | { kind: 'app' | 'table' | 'form' | 'report' | 'automation'; id: string }
  | { kind: 'runs' | 'roles' | 'people' | 'none' };
export interface RailPlace { via: RailVia; current: RailCurrent }

type Rule = [pattern: string, via: RailVia['via'], current: (id: string) => RailCurrent, param: string];
const none = (): RailCurrent => ({ kind: 'none' });
const rule = (pattern: string, via: RailVia['via'], param: string, current: (id: string) => RailCurrent): Rule => [pattern, via, current, param];

// The pages that belong to an app, with the part of the address that names the app or the item that leads to it.
const RULES: Rule[] = [
  rule('/apps/:appId', 'app', 'appId', (id) => ({ kind: 'app', id })),
  rule('/apps/:appId/home', 'app', 'appId', none),
  rule('/apps/:appId/import', 'app', 'appId', none),
  rule('/apps/:appId/automations/new', 'app', 'appId', none),
  rule('/apps/:appId/automations/runs', 'app', 'appId', () => ({ kind: 'runs' })),
  rule('/apps/:appId/roles', 'app', 'appId', () => ({ kind: 'roles' })),
  rule('/apps/:appId/roles/new', 'app', 'appId', () => ({ kind: 'roles' })),
  rule('/apps/:appId/people', 'app', 'appId', () => ({ kind: 'people' })),
  rule('/roles/:roleId/edit', 'role', 'roleId', () => ({ kind: 'roles' })),
  ...['/tables/:tableId', '/tables/:tableId/records/new', '/tables/:tableId/records/:id', '/tables/:tableId/forms/new',
    '/tables/:tableId/reports/new', '/tables/:tableId/import'].map((p) => rule(p, 'table', 'tableId', (id) => ({ kind: 'table', id }))),
  ...['/forms/:formId', '/forms/:formId/records/:recordId', '/forms/:formId/edit'].map((p) => rule(p, 'form', 'formId', (id) => ({ kind: 'form', id }))),
  ...['/reports/:reportId', '/reports/:reportId/edit'].map((p) => rule(p, 'report', 'reportId', (id) => ({ kind: 'report', id }))),
  ...['/imports/:importId', '/imports/:importId/check', '/imports/:importId/done'].map((p) => rule(p, 'import', 'importId', none)),
  rule('/automations/:automationId/edit', 'automation', 'automationId', (id) => ({ kind: 'automation', id })),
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
 * sign-in pages, a new app, the print view of a report. The new-app page (`/apps/new`) is not an app.
 */
export function railPlace(pathname: string): RailPlace | null {
  if (matchPath({ path: '/apps/new', end: true }, pathname)) return null;
  for (const [pattern, via, current, param] of RULES) {
    const match = matchPath({ path: pattern, end: true }, pathname);
    const id = decoded(match?.params[param]);
    if (id) return { via: { via, id }, current: current(id) };
  }
  return null;
}
