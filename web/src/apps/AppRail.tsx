import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, AutomationView, FormView, ReportView, RoleDef, TableDef } from '@tabulary/shared';
import type { ImportView } from '@tabulary/shared/import';
import { designsApp, rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { automationKey } from '../automations/api';
import { appFormsKey, fetchAppForms, formKey } from '../forms/api';
import { importKey } from '../import/api';
import { appReportsKey, fetchAppReports, reportKey } from '../reports/api';
import { roleKey } from '../roles/api';
import { useSeeingAs } from '../roles/seeAs';
import { fetchAppTables, tableKey, tablesKey } from '../tables/useRecords';
import { APPS_KEY } from './AppListPage';
import { AppsIcon, WrenchIcon } from './icons';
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
      // A new table made from a file is made in Build.
      return { appId: view.appId, current: view.target.kind === 'table' ? { kind: 'table', id: view.target.tableId } : { kind: 'build' } };
    }
    default: return null;
  }
}

const RAIL_KEY = 'tabulary.rail';
type RailMode = 'open' | 'closed';

/** The choice of this browser, `open` where nothing is kept or storage is not there. */
function readMode(): RailMode {
  try {
    return window.localStorage.getItem(RAIL_KEY) === 'closed' ? 'closed' : 'open';
  } catch {
    return 'open';
  }
}

function writeMode(mode: RailMode): void {
  try {
    window.localStorage.setItem(RAIL_KEY, mode);
  } catch {
    // The choice then holds for this visit only.
  }
}

type GroupKind = 'forms' | 'reports' | 'tables';
const GROUP_OF: Record<string, GroupKind | undefined> = { table: 'tables', form: 'forms', report: 'reports' };

const ICON = { width: 18, height: 18, viewBox: '0 0 18 18', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false, className: 'rail-icon' } as const;

function GroupIcon({ kind }: { kind: GroupKind }) {
  switch (kind) {
    case 'tables': return <svg {...ICON}><rect x="2" y="3" width="14" height="12" rx="1.5" /><path d="M2 7.5h14M2 11.5h14M7 3v12" /></svg>;
    case 'forms': return <svg {...ICON}><path d="M4 2.5h8l3 3v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1z" /><path d="M6 8h6M6 11h6M6 14h3" /></svg>;
    case 'reports': return <svg {...ICON}><path d="M2.5 15.5h13" /><path d="M4.5 15.5v-5M9 15.5v-9M13.5 15.5v-7" /></svg>;
  }
}

function Chevron({ mode }: { mode: RailMode }) {
  return (
    <svg {...ICON} className="rail-icon rail-chevron">
      <path d={mode === 'open' ? 'M11 4l-5 5 5 5' : 'M7 4l5 5-5 5'} />
    </svg>
  );
}

function Group({ kind, title, children }: { kind: GroupKind; title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="rail-section">
      <p id={id} className="rail-group"><GroupIcon kind={kind} /><span>{title}</span></p>
      <ul aria-labelledby={id}>{children}</ul>
    </div>
  );
}

function Item({ to, current, children }: { to: string; current: boolean; children: ReactNode }) {
  return <li><Link to={to} className="rail-link" aria-current={current ? 'page' : undefined}>{children}</Link></li>;
}

/** One group of the narrow strip: an icon button that opens the group's links beside the strip. */
function StripGroup({ kind, title, open, here, onOpen, onClose, children }: {
  kind: GroupKind; title: string; open: boolean; here: boolean; onOpen: () => void; onClose: () => void; children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) onClose();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open, onClose]);
  return (
    <div
      ref={box}
      className="rail-pop-box"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          onClose();
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className="rail-icon-button"
        aria-label={title}
        title={title}
        aria-expanded={open}
        aria-controls={panelId}
        data-here={here ? 'true' : undefined}
        onClick={() => (open ? onClose() : onOpen())}
      >
        <GroupIcon kind={kind} />
      </button>
      {open ? (
        <div id={panelId} className="rail-pop" onClick={(event) => { if ((event.target as HTMLElement).closest('a')) onClose(); }}>
          <p id={titleId} className="rail-pop-title">{title}</p>
          <ul aria-labelledby={titleId}>{children}</ul>
        </div>
      ) : (
        <span id={panelId} hidden />
      )}
    </div>
  );
}

function Rail({ place, mode, setMode }: { place: RailPlace; mode: RailMode; setMode: (mode: RailMode) => void }) {
  const bodyId = useId();
  const [popped, setPopped] = useState<GroupKind | null>(null);
  const closePop = useCallback(() => setPopped(null), []);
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
  const closed = mode === 'closed';
  const heldGroup = GROUP_OF[current.kind];
  const tableLinks = tables.data?.map((t) => <Item key={t.id} to={`/tables/${t.id}`} current={here('table', t.id)}>{t.name}</Item>) ?? [];
  const formLinks = fillable.map((f) => <Item key={f.id} to={`/forms/${f.id}`} current={here('form', f.id)}>{f.name}</Item>);
  const reportLinks = reports.data?.map((r) => <Item key={r.id} to={`/reports/${encodeURIComponent(r.id)}`} current={here('report', r.id)}>{r.name}</Item>) ?? [];
  const groups: { kind: GroupKind; title: string; links: ReactNode[] }[] = [
    { kind: 'forms', title: 'Forms', links: formLinks },
    { kind: 'reports', title: 'Reports', links: reportLinks },
    { kind: 'tables', title: 'Tables', links: tableLinks },
  ];
  const shown = groups.filter((g) => g.links.length > 0);
  const showBuild = design && apps.data !== undefined;
  const toggle = (
    <div className="rail-top">
      <button
        type="button"
        className="rail-toggle"
        aria-label={closed ? 'Open the menu' : 'Collapse the menu'}
        aria-expanded={!closed}
        aria-controls={bodyId}
        onClick={() => { setPopped(null); setMode(closed ? 'open' : 'closed'); }}
      >
        <Chevron mode={closed ? 'closed' : 'open'} />
      </button>
    </div>
  );
  if (closed) {
    return (
      <nav className="rail" data-rail="closed" aria-label="This app" aria-busy={busy ? true : undefined}>
        {toggle}
        <div id={bodyId} className="rail-strip">
          {known && apps.data ? (
            <Link
              to={appPath}
              className="rail-tile"
              title={app?.name ?? 'App'}
              aria-label={app?.name ?? 'App'}
              aria-current={here('app') ? 'page' : undefined}
            >
              {(app?.name ?? 'A').trim().charAt(0).toUpperCase() || 'A'}
            </Link>
          ) : null}
          {shown.map((g) => (
            <StripGroup
              key={g.kind}
              kind={g.kind}
              title={g.title}
              open={popped === g.kind}
              here={heldGroup === g.kind}
              onOpen={() => setPopped(g.kind)}
              onClose={closePop}
            >
              {g.links}
            </StripGroup>
          ))}
          {/* The way out of the app and, for those who design it, into Build, at the foot of the strip. */}
          <div className="rail-strip-end">
            {showBuild ? (
              <Link to={`${appPath}/build`} className="rail-icon-link" aria-label="Build" title="Build" aria-current={here('build') ? 'page' : undefined}>
                <WrenchIcon className="rail-icon" />
              </Link>
            ) : null}
            {known && tables.data ? (
              <Link to="/apps" className="rail-icon-link" aria-label="All apps" title="All apps">
                <AppsIcon className="rail-icon" />
              </Link>
            ) : null}
          </div>
        </div>
      </nav>
    );
  }
  return (
    <nav className="rail" data-rail="open" aria-label="This app" aria-busy={busy ? true : undefined}>
      {toggle}
      <div id={bodyId} className="rail-in">
        {known && apps.data ? (
          <Link to={appPath} className="rail-app" aria-current={here('app') ? 'page' : undefined}>{app?.name ?? 'App'}</Link>
        ) : null}
        {shown.map((g) => <Group key={g.kind} kind={g.kind} title={g.title}>{g.links}</Group>)}
        {known && tables.data ? (
          <ul className="rail-end">
            {showBuild ? (
              <li>
                <Link to={`${appPath}/build`} className="rail-link rail-build" aria-current={here('build') ? 'page' : undefined}>
                  <WrenchIcon className="rail-icon" /><span>Build</span>
                </Link>
              </li>
            ) : null}
            <Item to="/apps" current={false}>All apps</Item>
          </ul>
        ) : null}
      </div>
    </nav>
  );
}

/**
 * The rail down the left of an app's pages at a desk: its forms, reports and tables and, for those who design it, the way
 * to Build, with the page a person is on marked. Drawn by the layout only at desk width. It holds its
 * place, empty, while the page finds out its app, and is gone when the page's item is not there.
 */
export function AppRail() {
  const { pathname, search } = useLocation();
  const place = railPlace(pathname, search);
  const [mode, setModeState] = useState<RailMode>(readMode);
  const setMode = useCallback((next: RailMode) => {
    setModeState(next);
    writeMode(next);
  }, []);
  return place ? <Rail key={`${place.via.via}:${place.via.id}`} place={place} mode={mode} setMode={setMode} /> : null;
}
