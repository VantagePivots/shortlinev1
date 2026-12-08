import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, AppReportSummary, TableDef } from '@shortline/shared';
import { designsApp, rightsOf } from '../access';
import { api, ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { isSessionEnded } from '../auth/session';
import { arrivedFromAutomation, AutomationsSection } from '../automations/AutomationsSection';
import { appFormsKey, fetchAppForms } from '../forms/api';
import { importStartPage } from '../import/api';
import { appReportsKey, fetchAppReports } from '../reports/api';
import { useSeeingAs } from '../roles/seeAs';
import { FormAlert, TextField } from '../ui';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { NotFound, tablesKey } from '../tables/TablePage';
import { fetchAppTables } from '../tables/useRecords';
import { APPS_KEY } from './AppListPage';
import { Examples } from './Examples';
import { HomeTiles } from './HomeTiles';
import { MADE_APP } from './templatesApi';

function NewTableForm({ appId, onDone }: { appId: string; onDone(): void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api<TableDef>('POST', `/api/apps/${appId}/tables`, { name }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: tablesKey(appId) });
      onDone();
    },
    onError: (err) => {
      const failure = err instanceof ApiFailure ? err : null;
      const forName = failure?.fields?.name ?? (failure?.code === 'conflict' ? failure.message : undefined);
      setFieldError(forName);
      setGeneral(forName ? null : (failure?.message ?? 'Something went wrong. Try again.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFieldError(undefined);
    setGeneral(null);
    create.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="panel">
      <TextField label="Table name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending}>Create</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function RenameAppForm({ app, onDone }: { app: AppDef; onDone(): void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(app.name);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);

  const rename = useMutation({
    mutationFn: () => api<AppDef>('PATCH', `/api/apps/${app.id}`, { name }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: APPS_KEY });
      onDone();
    },
    onError: (err) => {
      const failure = err instanceof ApiFailure ? err : null;
      const forName = failure?.fields?.name ?? (failure?.code === 'conflict' ? failure.message : undefined);
      setFieldError(forName);
      setGeneral(forName ? null : (failure?.message ?? 'Something went wrong. Try again.'));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFieldError(undefined);
    setGeneral(null);
    rename.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="panel">
      <TextField label="App name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={rename.isPending}>Save</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

/** The app page of a member whose role opens none of the app's tables. */
export const NO_TABLES_MEMBER = "Your role doesn't open any table of this app yet. Ask the account owner or an app's admin.";
export const NO_TABLES = 'This app has no tables yet. Use New table to make the first one.';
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
 * The app's reports as a compact list, in the order the server gives, under the name of each one's table: the first 10,
 * then `Show all`, which brings in the rest and puts focus on the first of them.
 */
function ReportLinks({ reports }: { reports: AppReportSummary[] }) {
  const [all, setAll] = useState(false);
  const [focusNew, setFocusNew] = useState(false);
  const firstNew = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Each link is described by its table's heading, so two reports of one name under two tables are told apart.
  const groupId = useId();
  const shown = all ? reports : reports.slice(0, FIRST_REPORTS);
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
    <section className="app-reports report-links" aria-labelledby="app-reports-heading">
      <h2 id="app-reports-heading" ref={heading} tabIndex={-1}>Reports</h2>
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
      {!all && reports.length > FIRST_REPORTS ? (
        <button type="button" onClick={() => { setAll(true); setFocusNew(true); }}>{`Show all ${reports.length} reports`}</button>
      ) : null}
    </section>
  );
}

export function AppPage() {
  const { appId = '' } = useParams();
  const { me } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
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
  // Arriving from the automation designer's Save: the Automations heading takes focus once its list is drawn. The marker is
  // read when the page is first drawn, as the list may come after it has been cleared from the entry, and used once.
  const [fromAutomation] = useState(() => arrivedFromAutomation(location.state));
  const automationArrival = arrivedFromAutomation(location.state);
  useEffect(() => {
    if (automationArrival) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [automationArrival, navigate, location.pathname, location.search]);

  const remove = useMutation({
    mutationFn: () => api<void>('DELETE', `/api/apps/${appId}`),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: tablesKey(appId) });
      await queryClient.invalidateQueries({ queryKey: APPS_KEY });
      navigate('/apps', { replace: true });
    },
    onError: (err) => setDeleteError(err instanceof ApiFailure ? err.message : 'Something went wrong. Try again.'),
  });

  // An app that is gone, or that the reader holds no place in, answers its tables as not found.
  if (tables.error instanceof ApiFailure && tables.error.code === 'not_found') {
    return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" />;
  }

  // Forms are offered to fill in only for tables the reader may add records to.
  const fillable = (forms.data ?? []).filter((f) => {
    const table = tables.data?.find((t) => t.id === f.tableId);
    return table !== undefined && rightsOf(table).add;
  });

  return (
    <section className="page wide app-page">
      <Link className="back" to="/apps">Back to your apps</Link>
      {app && design && renaming ? (
        <RenameAppForm app={app} onDone={() => setRenaming(false)} />
      ) : (
        <div className="title-row">
          <h1 ref={heading} tabIndex={-1}>
            {app && design ? (
              <button type="button" className="title-button" aria-label={`Rename app ${app.name}`} onClick={() => setRenaming(true)}>{app.name}</button>
            ) : (app?.name ?? 'App')}
          </h1>
          {design ? (
            <div className="actions title-links">
              <Link className="button" to={`/apps/${encodeURIComponent(appId)}/roles`}>Roles</Link>
              <Link className="button" to={`/apps/${encodeURIComponent(appId)}/people`}>People</Link>
            </div>
          ) : null}
        </div>
      )}
      {appsFailure ? (
        <div className="apps-unread">
          <p key={appsFailure.at} role="alert" className="form-alert">{`${APPS_UNREAD} ${failureMessage(appsFailure.error)}`}</p>
          <button ref={appsRetryButton} type="button" onClick={readAppsAgain} {...holdProps(appsRerunning)}>Try again</button>
        </div>
      ) : null}
      {design ? <Examples appId={appId} landing={heading} /> : null}
      <HomeTiles appId={appId} reports={reports.data?.length} design={design} landing={heading} />
      {fillable.length > 0 ? (
        <section aria-labelledby="app-forms-heading">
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
      {reports.data && reports.data.length > 0 ? <ReportLinks reports={reports.data} /> : null}
      <h2>Tables</h2>
      {tables.isPending ? <p role="status">Loading your tables...</p> : null}
      {tables.isError ? <p role="alert" className="form-alert">{tables.error.message}</p> : null}
      {tables.data && tables.data.length === 0 && apps.data ? <p>{design ? NO_TABLES : NO_TABLES_MEMBER}</p> : null}
      {tables.data && tables.data.length > 0 ? (
        <ul className="cards">
          {tables.data.map((t) => (
            <li key={t.id}><Link className="card" to={`/tables/${t.id}`}>{t.name}</Link></li>
          ))}
        </ul>
      ) : null}
      {design && !creating ? <button type="button" className="primary" onClick={() => setCreating(true)}>New table</button> : null}
      {design && !creating ? <Link className="button" to={importStartPage({ appId })}>New table from a file</Link> : null}
      {design && creating ? <NewTableForm appId={appId} onDone={() => setCreating(false)} /> : null}
      {design ? <AutomationsSection appId={appId} arrived={fromAutomation} landing={heading} /> : null}
      {app && design && me?.isOwner ? (
        <div className="danger-zone">
          <button type="button" className="danger" onClick={() => { setDeleteError(null); setDeleting(true); }}>Delete app</button>
        </div>
      ) : null}

      {app && design && deleting ? (
        <ConfirmDialog question={deleteQuestion(app.name)} busy={remove.isPending} error={deleteError} onConfirm={() => remove.mutate()} onCancel={() => setDeleting(false)} />
      ) : null}
    </section>
  );
}
