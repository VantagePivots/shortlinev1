import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, TableDef } from '@tabulary/shared';
import { api, ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { arrivedFromAutomation, AutomationsSection } from '../automations/AutomationsSection';
import { useDesignGate } from '../designGate';
import { importStartPage } from '../import/api';
import { rolesPath } from '../roles/RolesPage';
import { ConfirmDialog, deleteQuestion } from '../tables/Dialogs';
import { failureMessage } from '../tables/saveFailure';
import { NotFound, tablesKey } from '../tables/TablePage';
import { fetchAppTables } from '../tables/useRecords';
import { FormAlert, TextField } from '../ui';
import { APPS_KEY } from './AppListPage';
import { BuildBox } from './BuildBox';
import { BuildForms, BuildReports } from './BuildLists';
import { editFieldsPath } from './buildPath';
import { Examples } from './Examples';

export const NO_TABLES_BUILD = 'This app has no tables yet.';
export const ROLES_LINE = 'What each kind of person may open and change in this app.';
export const PEOPLE_LINE = 'Who has a place in this app, and the role each person holds.';
const LOADING = 'Loading...';

/** Arriving from the chooser's Save: the page puts focus on its heading, once. */
const arrivedFromSave = (state: unknown) => typeof state === 'object' && state !== null && (state as { savedHome?: unknown }).savedHome === true;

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
    <form onSubmit={submit} noValidate className="build-form">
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
    <form onSubmit={submit} noValidate className="build-form">
      <TextField label="App name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError} autoFocus />
      <FormAlert message={general} />
      <div className="actions">
        <button type="submit" className="primary" disabled={rename.isPending}>Save</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

/** Every table of the app, each to open in its fields, and the ways to make a table. */
function BuildTables({ appId, tables }: { appId: string; tables: TableDef[] | undefined }) {
  const [creating, setCreating] = useState(false);
  const actions = creating ? null : (
    <>
      <button type="button" className="primary" onClick={() => setCreating(true)}>New table</button>
      <Link className="button" to={importStartPage({ appId })}>New table from a file</Link>
    </>
  );
  return (
    <BuildBox title="Tables" actions={actions}>
      {creating ? <NewTableForm appId={appId} onDone={() => setCreating(false)} /> : null}
      {tables === undefined ? <p role="status" className="hint">Loading your tables...</p> : null}
      {tables && tables.length === 0 ? <p className="hint">{NO_TABLES_BUILD}</p> : null}
      {tables && tables.length > 0 ? (
        <ul className="form-list">
          {tables.map((t) => (
            <li key={t.id}>
              <span id={`build-table-${t.id}`} className="form-name">{t.name}</span>
              <span className="form-row-actions">
                <Link className="button" to={editFieldsPath(t.id)} aria-describedby={`build-table-${t.id}`}>Edit fields</Link>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </BuildBox>
  );
}

/** Roles and People: what each page is for. */
function BuildPeople({ appId }: { appId: string }) {
  const seg = encodeURIComponent(appId);
  return (
    <BuildBox title="People and roles">
      <ul className="form-list">
        <li>
          <span className="build-line-text"><span className="form-name">Roles</span><span className="hint">{ROLES_LINE}</span></span>
          <span className="form-row-actions"><Link className="button" to={rolesPath(appId)}>Roles</Link></span>
        </li>
        <li>
          <span className="build-line-text"><span className="form-name">People</span><span className="hint">{PEOPLE_LINE}</span></span>
          <span className="form-row-actions"><Link className="button" to={`/apps/${seg}/people`}>People</Link></span>
        </li>
      </ul>
    </BuildBox>
  );
}

/** The app itself: its name, and for the account's owner, its deletion. */
function BuildApp({ app, owner }: { app: AppDef; owner: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => api<void>('DELETE', `/api/apps/${app.id}`),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: tablesKey(app.id) });
      await queryClient.invalidateQueries({ queryKey: APPS_KEY });
      navigate('/apps', { replace: true });
    },
    onError: (err) => setDeleteError(err instanceof ApiFailure ? err.message : 'Something went wrong. Try again.'),
  });
  const actions = renaming ? null : (
    <>
      <button type="button" aria-label={`Rename app ${app.name}`} onClick={() => setRenaming(true)}>Rename app</button>
      {owner ? <button type="button" className="danger" onClick={() => { setDeleteError(null); setDeleting(true); }}>Delete app</button> : null}
    </>
  );
  return (
    <BuildBox title="This app" actions={actions}>
      {renaming ? <RenameAppForm app={app} onDone={() => setRenaming(false)} /> : <p className="hint">{app.name}</p>}
      {deleting ? (
        <ConfirmDialog question={deleteQuestion(app.name)} busy={remove.isPending} error={deleteError} onConfirm={() => remove.mutate()} onCancel={() => setDeleting(false)} />
      ) : null}
    </BuildBox>
  );
}

function BuildBody({ app, heading, fromAutomation }: { app: AppDef; heading: RefObject<HTMLHeadingElement | null>; fromAutomation: boolean }) {
  const { me } = useAuth();
  const appId = app.id;
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  if (tables.error instanceof ApiFailure && tables.error.code === 'not_found') {
    return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" />;
  }
  return (
    <>
      {tables.isError ? <p role="alert" className="form-alert">{failureMessage(tables.error)}</p> : null}
      <BuildTables appId={appId} tables={tables.data} />
      <BuildForms appId={appId} tables={tables.data} />
      <BuildReports appId={appId} tables={tables.data} />
      <AutomationsSection appId={appId} arrived={fromAutomation} landing={heading} />
      <BuildPeople appId={appId} />
      <Examples appId={appId} landing={heading} />
      <BuildApp app={app} owner={me?.isOwner === true} />
    </>
  );
}

/**
 * `/apps/:appId/build`: everything that changes how the app is made, in boxes: its tables, forms, reports, automations,
 * people and roles, and its example records while it holds some. Only for someone who may design the app; anyone else is
 * given the answer the design pages give.
 */
export function BuildPage() {
  const { appId = '' } = useParams();
  return <Build key={appId} appId={appId} />;
}

function Build({ appId }: { appId: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const heading = useRef<HTMLHeadingElement>(null);
  // Arriving with focus to go to the heading: until the gate has said whether the page is there, so that the not-found page
  // drawn in its place takes it instead.
  const [focusGate] = useState(() => arrivedFromSave(location.state));
  const savedArrival = arrivedFromSave(location.state);
  const gate = useDesignGate(appId, { title: 'Build', focus: focusGate });
  const { app, design } = gate;
  // The automation designer's Save lands here: the Automations heading takes focus once its list is drawn. Read when first
  // drawn, as the list may come after the state has been cleared from the entry, and used once.
  const [fromAutomation] = useState(() => arrivedFromAutomation(location.state));
  const automationArrival = arrivedFromAutomation(location.state);

  useEffect(() => {
    if (!design || !savedArrival) return;
    heading.current?.focus();
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [design, savedArrival, navigate, location.pathname, location.search]);
  useEffect(() => {
    if (automationArrival) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [automationArrival, navigate, location.pathname, location.search]);

  if (gate.element) return gate.element;
  if (!design || !app) return <p role="status" className="page">{LOADING}</p>;

  return (
    <section className="page wide build-page">
      <Link className="back" to={`/apps/${encodeURIComponent(appId)}`}>{`Back to ${app.name}`}</Link>
      <h1 ref={heading} tabIndex={-1}>Build</h1>
      <p className="build-of">{app.name}</p>
      <BuildBody app={app} heading={heading} fromAutomation={fromAutomation} />
    </section>
  );
}

