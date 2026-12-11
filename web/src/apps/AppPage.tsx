import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { AppDef, AppReportSummary } from '@tabulary/shared';
import { designsApp, rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { appFormsKey, fetchAppForms } from '../forms/api';
import { appReportsKey, fetchAppReports } from '../reports/api';
import { useSeeingAs } from '../roles/seeAs';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { NotFound, tablesKey } from '../tables/TablePage';
import { fetchAppTables } from '../tables/useRecords';
import { APPS_KEY } from './AppListPage';
import { buildPath } from './buildPath';
import { HomeTiles } from './HomeTiles';
import { fetchHome, homeKey } from './homeApi';
import { WrenchIcon } from './icons';
import { MADE_APP } from './templatesApi';

/** The app page of a member whose role opens none of the app's tables. */
export const NO_TABLES_MEMBER = "Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.";
export const NO_TABLES = 'This app has no tables yet.';
/** The primary link of an app with no tables, for someone who may design it. */
export const START_BUILDING = 'Start building';
/** Before the failure, when the apps list (which says whether the reader may change this app) could not be read. */
export const APPS_UNREAD = "Your apps couldn't be read, so the ways to change this app are not shown.";

/** The navigation state of arriving from the chooser's Save: the page then puts focus on its heading, once. */
export const SAVED_HOME: { readonly savedHome: true } = { savedHome: true };
/** Arriving from the chooser's Save (`SAVED_HOME`) or from making the app (`MADE_APP`), whose buttons are gone with their pages. */
const arrivedFromSave = (state: unknown) => typeof state === 'object' && state !== null
  && ((state as { savedHome?: unknown }).savedHome === true || (state as { madeApp?: unknown }).madeApp === MADE_APP.madeApp);

/** How many of the app's reports the list shows before `Show all`. */
const FIRST_REPORTS = 10;

/**
 * The app's reports: the chosen ones as tiles (`tiles`), then a compact list, in the order the server gives, under the name of each one's table: the first 10,
 * then `Show all`, which brings in the rest and puts focus on the first of them.
 */
function ReportLinks({ appId, reports, tiles }: { appId: string; reports: AppReportSummary[] | undefined; tiles: ReactNode }) {
  // The reports that are tiles are not listed again. The list waits for the home page's answer, so it does not shrink once it comes.
  const home = useQuery({ queryKey: homeKey(appId), queryFn: () => fetchHome(appId) });
  const tiled = new Set(home.isError ? [] : home.data?.reportIds ?? []);
  const homeAnswered = !home.isPending || home.isError;
  const [all, setAll] = useState(false);
  const [focusNew, setFocusNew] = useState(false);
  const firstNew = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Each link is described by its table's heading, so two reports of one name under two tables are told apart.
  const groupId = useId();
  const has = reports !== undefined && reports.length > 0;
  const rest = reports === undefined || !homeAnswered ? [] : reports.filter((r) => !tiled.has(r.id));
  const shown = all ? rest : rest.slice(0, FIRST_REPORTS);
  // The reports of each table together, the tables in the order their first report comes.
  const byTable = new Map<string, { name: string; reports: { report: AppReportSummary; n: number }[] }>();
  shown.forEach((report, n) => {
    const entry = byTable.get(report.tableId) ?? { name: report.tableName, reports: [] };
    entry.reports.push({ report, n });
    byTable.set(report.tableId, entry);
  });

  // The button is gone once pressed: focus goes to the first report it brought in, or to the heading if there is none.
  useEffect(() => {
    if (!focusNew) return;
    setFocusNew(false);
    (firstNew.current ?? heading.current)?.focus();
  }, [focusNew]);

  return (
    // Always drawn, so the tiles keep their place (and are not read again) when the list of reports comes after them.
    <section className="app-reports report-links" aria-labelledby={has ? 'app-reports-heading' : undefined}>
      {has ? <h2 id="app-reports-heading" ref={heading} tabIndex={-1}>Reports</h2> : null}
      {tiles}
      {[...byTable].map(([tableId, table], t) => (
        <div key={tableId}>
          <h3 id={`${groupId}-${t}`}>{table.name}</h3>
          <ul>
            {table.reports.map(({ report, n }) => (
              <li key={report.id}>
                <Link ref={n === FIRST_REPORTS ? firstNew : undefined} to={`/reports/${encodeURIComponent(report.id)}`} aria-label={`Open ${report.name}`}
                  aria-describedby={`${groupId}-${t}`}>
                  {report.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!all && rest.length > FIRST_REPORTS ? (
        <button type="button" onClick={() => { setAll(true); setFocusNew(true); }}>{`Show all ${rest.length} reports`}</button>
      ) : null}
    </section>
  );
}

export function AppPage() {
  const { appId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  // The forms are a convenience above the tables: while they load, or if they cannot, the page shows only the tables.
  const forms = useQuery({ queryKey: appFormsKey(appId), queryFn: () => fetchAppForms(appId) });
  // The reports likewise: shown after the forms once they have come, and left out while they load or if they cannot.
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId) });
  const app = apps.data?.find((a) => a.id === appId);
  // No design control is drawn, and no design request sent, until the apps list says the reader may design this app; nor
  // while the tab is seeing this app as a role (the page is drawn again when that changes).
  useSeeingAs();
  const design = designsApp(apps.data, appId);
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [appsRetry, setAppsRetry] = useState<{ error: Error; at: number } | null>(null);
  const appsRetryButton = useRef<HTMLButtonElement>(null);
  const appsFetching = apps.isFetching;

  // Once the list Try again asked for has come, its button is gone: focus goes to the heading, unless the person has
  // moved on. A failure again keeps focus on the button, which is offered again.
  useLayoutEffect(() => {
    if (!appsRetry || appsFetching) return;
    setAppsRetry(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === appsRetryButton.current;
    if (stayed && apps.data && !apps.isError) heading.current?.focus();
  }, [appsRetry, appsFetching, apps.data, apps.isError]);

  /** Reads the apps list again; while it is out, the button is held (focus stays on it) and a press sends nothing. */
  function readAppsAgain() {
    if (appsRetry || appsFetching || !apps.error) return;
    setAppsRetry({ error: apps.error, at: apps.errorUpdatedAt });
    void apps.refetch();
  }
  const appsRerunning = appsRetry !== null && appsFetching;
  // A session that ended says nothing here: the sign-in dialog is up, and the list is read again once the person is back.
  const appsFailure = appsRerunning ? appsRetry
    : apps.isError && !isSessionEnded(apps.error) ? { error: apps.error, at: apps.errorUpdatedAt } : null;

  // Arriving from the chooser's Save, whose button is gone with it: focus goes to the heading. The marker is used once, so
  // coming Back to this page, or loading it again, is an ordinary arrival.
  const savedArrival = arrivedFromSave(location.state);
  useEffect(() => {
    if (!savedArrival) return;
    heading.current?.focus();
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [savedArrival, navigate, location.pathname, location.search]);
  // An app that is gone, or that the reader holds no place in, answers its tables as not found.
  if (tables.error instanceof ApiFailure && tables.error.code === 'not_found') {
    return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" />;
  }

  // Forms are offered to fill in only for tables the reader may add records to.
  const fillable = (forms.data ?? []).filter((f) => {
    const table = tables.data?.find((t) => t.id === f.tableId);
    return table !== undefined && rightsOf(table).add;
  });

  const tiles = <HomeTiles appId={appId} landing={heading} />;

  return (
    <section className="page wide app-page">
      <Link className="back" to="/apps">Back to your apps</Link>
      <div className="title-row">
        <h1 ref={heading} tabIndex={-1}>{app?.name ?? 'App'}</h1>
      </div>
      {appsFailure ? (
        <div className="apps-unread">
          <p key={appsFailure.at} role="alert" className="form-alert">{`${APPS_UNREAD} ${failureMessage(appsFailure.error)}`}</p>
          <button ref={appsRetryButton} type="button" onClick={readAppsAgain} {...holdProps(appsRerunning)}>Try again</button>
        </div>
      ) : null}
      {fillable.length > 0 ? (
        <section className="app-forms" aria-labelledby="app-forms-heading">
          <h2 id="app-forms-heading">Forms</h2>
          <ul className="cards">
            {fillable.map((f) => (
              <li key={f.id}>
                <Link className="card form-card" to={`/forms/${f.id}`} aria-label={`Fill in ${f.name}`} aria-describedby={`form-table-${f.id}`}>
                  <span>{f.name}</span>
                  <span id={`form-table-${f.id}`} className="form-card-table">{f.tableName}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ReportLinks appId={appId} reports={reports.data} tiles={tiles} />
      <section className="app-tables" aria-labelledby="app-tables-heading">
        <h2 id="app-tables-heading">Tables</h2>
        {tables.isPending ? <p role="status">Loading your tables...</p> : null}
        {tables.isError ? <p role="alert" className="form-alert">{tables.error.message}</p> : null}
        {tables.data && tables.data.length === 0 && apps.data ? (
          design ? (
            <>
              <p>{NO_TABLES}</p>
              <Link className="button primary" to={buildPath(appId)}>{START_BUILDING}</Link>
            </>
          ) : <p>{NO_TABLES_MEMBER}</p>
        ) : null}
        {tables.data && tables.data.length > 0 ? (
          <ul className="cards">
            {tables.data.map((t) => (
              <li key={t.id}><Link className="card" to={`/tables/${t.id}`}>{t.name}</Link></li>
            ))}
          </ul>
        ) : null}
      </section>
      {design && apps.data ? (
        <p className="build-link">
          <Link className="quiet-link" to={buildPath(appId)}><WrenchIcon className="link-icon" /><span>Build</span></Link>
        </p>
      ) : null}
    </section>
  );
}
