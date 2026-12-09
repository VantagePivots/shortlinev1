import { useId, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, AutomationView, FormView, ReportView, RoleDef, TableDef } from '@tabulary/shared';
import type { ImportView } from '@tabulary/shared/import';
import { designsApp, rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { automationKey, automationsKey, fetchAutomations } from '../automations/api';
import { appFormsKey, fetchAppForms, formKey } from '../forms/api';
import { importKey } from '../import/api';
import { appReportsKey, fetchAppReports, reportKey } from '../reports/api';
import { roleKey } from '../roles/api';
import { useSeeingAs } from '../roles/seeAs';
import { fetchAppTables, tableKey, tablesKey } from '../tables/useRecords';
import { APPS_KEY } from './AppListPage';
import { railPlace, type RailCurrent, type RailPlace } from './railPlace';

/** The key under which a page that does not have its app in its address loads the item that leads to it. */
function loadedBy(via: RailPlace['via']): readonly unknown[] | null {
  switch (via.via) {
    case 'table': return tableKey(via.id);
    case 'form': return formKey(via.id);
    case 'report': return reportKey(via.id);
    case 'import': return importKey(via.id);
    case 'role': return roleKey(via.id);
    case 'automation': return automationKey(via.id);
    case 'app': return null;
  }
}

/**
 * What the cache holds under `key`, followed as it changes. The rail only watches: the page asks for the item, with its
 * own options (how long it is kept, when it is read again), and the rail never changes those.
 */
function useCached(key: readonly unknown[] | null): { data: unknown; isError: boolean } {
  const cache = useQueryClient().getQueryCache();
  const state = useSyncExternalStore(
    // A query is also made while some other component draws, so the news is passed on once that is done.
    (notify) => cache.subscribe(() => queueMicrotask(notify)),
    () => (key === null ? undefined : cache.find({ queryKey: key, exact: true })?.state),
  );
  return { data: state?.data, isError: state?.status === 'error' };
}

/** The app a page belongs to and the page's own mark, once the item it loads has said; `null` while it has not, `false` when it cannot (the item is not there). */
function useAppOf(place: RailPlace): { appId: string; current: RailCurrent } | null | false {
  const item = useCached(loadedBy(place.via));
  if (place.via.via === 'app') return { appId: place.via.id, current: place.current };
  if (item.data === undefined) return item.isError ? false : null;
  switch (place.via.via) {
    case 'table': return { appId: (item.data as TableDef).appId, current: place.current };
    case 'form': return { appId: (item.data as FormView).table.appId, current: place.current };
    case 'report': return { appId: (item.data as ReportView).table.appId, current: place.current };
    case 'automation': return { appId: (item.data as AutomationView).table.appId, current: place.current };
    case 'role': return { appId: (item.data as RoleDef).appId, current: place.current };
    case 'import': {
      const view = item.data as ImportView;
      // A file imported into a table is of that table.
      return { appId: view.appId, current: view.target.kind === 'table' ? { kind: 'table', id: view.target.tableId } : place.current };
    }
    default: return null;
  }
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <p id={id} className="rail-group">{title}</p>
      <ul>{children}</ul>
    </section>
  );
}

function Item({ to, current, children }: { to: string; current: boolean; children: ReactNode }) {
  return <li><Link to={to} className="rail-link" aria-current={current ? 'page' : undefined}>{children}</Link></li>;
}

function Rail({ place }: { place: RailPlace }) {
  const found = useAppOf(place);
  const appId = found ? found.appId : '';
  const current: RailCurrent = found ? found.current : { kind: 'none' };
  const known = appId !== '';
  // As the app's page asks, through the same keys, so a request the page makes is the rail's too.
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps'), enabled: known });
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId), enabled: known });
  const forms = useQuery({ queryKey: appFormsKey(appId), queryFn: () => fetchAppForms(appId), enabled: known });
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId), enabled: known });
  // The ways to change the app are the page's too: offered only where the apps list says the reader designs it.
  useSeeingAs();
  const design = designsApp(apps.data, appId);
  const automations = useQuery({ queryKey: automationsKey(appId), queryFn: () => fetchAutomations(appId), enabled: known && design });
  const app = apps.data?.find((a) => a.id === appId);
  const here = (kind: RailCurrent['kind'], id?: string) => current.kind === kind && (id === undefined || ('id' in current && current.id === id));
  // An item or an app that is not there has no rail.
  if (found === false || (tables.error instanceof ApiFailure && tables.error.code === 'not_found')) return null;

  const fillable = (forms.data ?? []).filter((f) => {
    const table = tables.data?.find((t) => t.id === f.tableId);
    return table !== undefined && rightsOf(table).add;
  });
  const appPath = `/apps/${encodeURIComponent(appId)}`;
  const busy = !known || apps.isPending || tables.isPending;
  return (
    <nav className="rail" aria-label="This app" aria-busy={busy ? true : undefined}>
      <div className="rail-in">
        {known && apps.data ? (
          <Link to={appPath} className="rail-app" aria-current={here('app') ? 'page' : undefined}>{app?.name ?? 'App'}</Link>
        ) : null}
        {tables.data && tables.data.length > 0 ? (
          <Group title="Tables">{tables.data.map((t) => <Item key={t.id} to={`/tables/${t.id}`} current={here('table', t.id)}>{t.name}</Item>)}</Group>
        ) : null}
        {fillable.length > 0 ? (
          <Group title="Forms">{fillable.map((f) => <Item key={f.id} to={`/forms/${f.id}`} current={here('form', f.id)}>{f.name}</Item>)}</Group>
        ) : null}
        {reports.data && reports.data.length > 0 ? (
          <Group title="Reports">
            {reports.data.map((r) => <Item key={r.id} to={`/reports/${encodeURIComponent(r.id)}`} current={here('report', r.id)}>{r.name}</Item>)}
          </Group>
        ) : null}
        {design && apps.data ? (
          <>
            <Group title="Automations">
              {(automations.data ?? []).map((a) => <Item key={a.id} to={`/automations/${encodeURIComponent(a.id)}/edit`} current={here('automation', a.id)}>{a.name}</Item>)}
              <Item to={`${appPath}/automations/runs`} current={here('runs')}>Run log</Item>
            </Group>
            <ul className="rail-pair">
              <Item to={`${appPath}/roles`} current={here('roles')}>Roles</Item>
              <Item to={`${appPath}/people`} current={here('people')}>People</Item>
            </ul>
          </>
        ) : null}
        {known && tables.data ? <ul className="rail-end"><Item to="/apps" current={false}>All apps</Item></ul> : null}
      </div>
    </nav>
  );
}

/**
 * The rail down the left of an app's pages at a desk: its tables, forms, reports and, for those who design it, its
 * automations, roles and people, with the page a person is on marked. Drawn by the layout only at desk width. It holds its
 * place, empty, while the page finds out its app, and is gone when the page's item is not there.
 */
export function AppRail() {
  const place = railPlace(useLocation().pathname);
  return place ? <Rail key={`${place.via.via}:${place.via.id}`} place={place} /> : null;
}
