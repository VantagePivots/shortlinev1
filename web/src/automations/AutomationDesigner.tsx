import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { AppDef, AutomationAction, AutomationDef, AutomationInput, AutomationView, FilterOp, Filter, TableDef } from '@shortline/shared';
import { AUTOMATION_MESSAGES, RUN_MESSAGES, automationPlace, checkAutomation } from '@shortline/shared/automations';
import { designsApp } from '../access';
import { PausedDesignPage, designsWhenOpen } from '../designGate';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { APPS_KEY } from '../apps/AppListPage';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { AppScope } from '../people/api';
import { FilterBuilder } from '../reports/FilterBuilder';
import { FIX_PARTS } from '../reports/ReportDesigner';
import { holdProps, holdTick } from '../tables/hold';
import { bringIntoView } from '../tables/SaveAlert';
import { failureMessage, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchAppTables, tablesKey } from '../tables/useRecords';
import { LoadingLine, Page, TextField } from '../ui';
import { actionControl, ActionsPart, goneRecords, keyed, openedAction, unchosenFields, unfilledValues, unkeyed, type Keyed } from './ActionsPart';
import { automationKey, createAutomation, fetchAutomation, fetchAutomations, refreshAutomations, updateAutomation } from './api';
import { SAVED_AUTOMATION, SAVED_FIRST_TIME } from './AutomationsSection';
import { draftForTable, draftOf, TriggerPart, triggerOf, type TriggerDraft } from './TriggerPart';

export const LEAVE_AUTOMATION = 'Leave this page? The changes to this automation will be lost.';
/** Why Save is off, beside it. */
export const AUTOMATION_NAME_NEEDED = 'Give the automation a name';
/** Beside Save while a save is out. */
export const SAVING_AUTOMATION = 'Saving the automation...';
/** After a save answered that the automation no longer exists; offered with `Back to the app`. */
export const AUTOMATION_DELETED = "This automation was deleted while you were changing it, so it can't be saved. What you made is still shown here.";
/** The new-automation page of an app with no table. */
export const NO_TABLES = 'This app has no tables yet. Make a table first, then an automation for it.';
/** Under `Table` once the design has a condition or an action. */
export const TABLE_FIXED = 'Remove the conditions and actions to choose another table.';
/** The designer's Conditions with none. */
export const NO_CONDITIONS = 'No conditions: it runs for every record.';

const LOADING = 'Loading automation...';
/** An automation acts for nobody, so a condition on "me" means nothing in it (the check refuses one). */
const NOT_FOR_AUTOMATIONS: readonly FilterOp[] = ['isMe', 'isNotMe'];

// ---------------------------------------------------------------------------------------------------------------
// The design

/** Everything the designer holds: the trigger with every kind's options, the filter as the builder last gave it, the actions keyed. */
interface Design {
  name: string;
  tableId: string;
  enabled: boolean;
  trigger: TriggerDraft;
  /** Whether the date field was chosen (in `Date field`, or by opening a stored date trigger) rather than given by default. */
  dateChosen: boolean;
  filter: Filter;
  actions: Keyed<AutomationAction>[];
}

const NO_FILTER: Filter = { match: 'all', conditions: [] };

function startingDesign(table: TableDef, tables: ReadonlyMap<string, TableDef>, automation: AutomationDef | null): Design {
  if (!automation) return { name: '', tableId: table.id, enabled: true, trigger: draftOf(null, table, tables), dateChosen: false, filter: NO_FILTER, actions: [] };
  return { name: automation.name, tableId: table.id, enabled: automation.enabled, trigger: draftOf(automation.trigger, table, tables),
    dateChosen: automation.trigger?.kind === 'date',
    filter: automation.filter ?? NO_FILTER, actions: (Array.isArray(automation.actions) ? automation.actions : []).map((a) => keyed(openedAction(a))) };
}

/** What the design would check and save: the body as designed, templates as typed. */
function inputOf(d: Design): AutomationInput {
  return { name: d.name, enabled: d.enabled, trigger: triggerOf(d.trigger), filter: d.filter, actions: d.actions.map((a) => unkeyed(a)) };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What leaving would lose: what the design would save, and the table chosen for it. */
const leaving = (d: Design) => ({ tableId: d.tableId, input: inputOf(d) });

const sentence = (text: string) => (text.endsWith('.') ? text : `${text}.`);

/**
 * Whether a failed save may still have been saved: its answer never came, or the server failed while answering. A busy
 * server and a session that ended write nothing.
 */
const mayHaveSaved = (err: unknown) => !(err instanceof ApiFailure) || err.status === 0 || (err.status >= 500 && err.code !== 'busy');

/**
 * An automation as it is compared with what was sent: its actions' ids (given by the server) and a linked record's name
 * left out, and every object's keys in one order, since the stored design comes back with its keys in the database's order.
 */
function comparable(input: AutomationInput): unknown {
  const plain = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(plain);
    if (typeof value !== 'object' || value === null) return value;
    const entries = Object.entries(value);
    // A linked record is named by its id; its name is the server's to give.
    const { id } = value as { id?: unknown };
    if (entries.length === 2 && typeof id === 'string' && 'label' in value) return { id };
    return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, plain(v)]));
  };
  const { name, enabled, trigger, filter, actions } = input;
  return plain({ name: name.trim(), enabled, trigger, filter, actions: actions.map(({ id: _id, ...rest }) => rest) });
}
const sameAutomation = (a: AutomationInput, b: AutomationInput) => sameJson(comparable(a), comparable(b));

// ---------------------------------------------------------------------------------------------------------------
// The pages

/** `/apps/:appId/automations/new` designs a new automation of one of the app's tables; `/automations/:automationId/edit` changes one. */
export function AutomationDesigner(): ReactNode {
  const { appId, automationId } = useParams();
  return automationId !== undefined
    ? <EditAutomationPage key={automationId} automationId={automationId} />
    : <NewAutomationPage key={appId} appId={appId ?? ''} />;
}

const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);

/** The designer for someone who may not design the app: as far as they are concerned there is no such page. */
function NoDesign({ takeFocus = false }: { takeFocus?: boolean }) {
  return <NotFound what="page" backTo="/apps" backLabel="Back to your apps" takeFocus={takeFocus} />;
}

/**
 * Whether `Try again` was pressed on a failed first read, and the failure each read was asked again about. Once it was
 * pressed, what is drawn next takes focus (the loading line, a new failure's `Try again`, the page it leads to), since
 * the button that had focus is gone.
 */
interface Retried {
  retried: boolean;
  asked: Record<string, { message: string; at: number }>;
  retry(name: string, failure: { message: string; at: number }, query: UseQueryResult<unknown>): void;
}

function useRetried(): Retried {
  const [asked, setAsked] = useState<Retried['asked'] | null>(null);
  return {
    retried: asked !== null, asked: asked ?? {},
    retry: (name, failure, query) => { setAsked((now) => ({ ...now, [name]: failure })); void query.refetch(); },
  };
}

/** A heading that takes focus once, as it is drawn, when `take` is set. */
function useHeadingFocus(take: boolean) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (take) heading.current?.focus();
  }, []); // once, as the page is drawn
  return heading;
}

function NoTables({ appId, takeFocus }: { appId: string; takeFocus: boolean }) {
  const heading = useHeadingFocus(takeFocus);
  return (
    <Page title="New automation" headingRef={heading}>
      <p>{NO_TABLES}</p>
      <Link className="button" to={appPage(appId)}>Back to the app</Link>
    </Page>
  );
}

/**
 * What the page shows until a read has come: loading, not found, no access, or a failure to try again. A first read asked
 * again has no data and goes back to loading, so the failure `Try again` asks about stays on screen, its button held and
 * keeping focus, until the read is answered. `fresh` is false while what the query holds was read before the page opened:
 * it is not drawn, and the page waits for its own read as if it held nothing.
 */
function waiting(query: UseQueryResult<unknown>, what: 'app' | 'automation', retried: Retried, name: string, fresh = true): ReactNode {
  if (query.data && fresh) return null;
  const asked = retried.asked[name];
  if (asked && query.isFetching) return <ReadFailure message={asked.message} at={asked.at} fetching retried onRetry={() => undefined} />;
  const code = codeOf(query.error);
  if (code === 'not_found') return <NotFound what={what} backTo="/apps" backLabel="Back to your apps" takeFocus={retried.retried} />;
  if (code === 'forbidden') return <NoDesign takeFocus={retried.retried} />;
  // Still coming, or a session that ended (the sign-in dialog is over the page, and the read goes again once it closes).
  if (!query.error || code === 'unauthenticated') return <LoadingLine text={LOADING} takeFocus={retried.retried} />;
  const failure = { message: query.error.message || UNEXPECTED, at: query.errorUpdatedAt };
  return <ReadFailure message={failure.message} at={failure.at} fetching={query.isFetching} retried={retried.retried}
    onRetry={() => retried.retry(name, failure, query)} />;
}

function ReadFailure({ message, at, fetching, retried, onRetry }: { message: string; at: number; fetching: boolean; retried: boolean; onRetry(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (retried) button.current?.focus();
  }, []); // once, as the failure is drawn in place of something else
  return (
    <Page title="Automation">
      {/* A new alert for each failure, so the same words are said again. */}
      <p key={at} role="alert" className="form-alert">{message}</p>
      <button ref={button} type="button" className="tap" {...holdProps(fetching)} onClick={() => { if (!fetching) onRetry(); }}>Try again</button>
    </Page>
  );
}

const useApps = () => useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });

/** The app's tables, read only once the apps list says the reader designs the app. */
const useTables = (appId: string, design: boolean) =>
  useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId), enabled: design });

/** The app's tables by id; the automation's own table as it was read stands for itself. */
function tablesMap(all: TableDef[], table?: TableDef): ReadonlyMap<string, TableDef> {
  return new Map([...all.map((t) => [t.id, t] as const), ...(table ? [[table.id, table] as const] : [])]);
}

function NewAutomationPage({ appId }: { appId: string }) {
  const apps = useApps();
  const retried = useRetried();
  const design = designsApp(apps.data, appId);
  const tables = useTables(appId, design);
  const waitApps = waiting(apps, 'app', retried, 'apps');
  if (waitApps || !apps.data) return waitApps;
  const frozen = apps.data.find((a) => a.id === appId);
  if (frozen && designsWhenOpen(frozen)) return <PausedDesignPage title="New automation" app={frozen} takeFocus={retried.retried} />;
  if (!design) return <NoDesign takeFocus={retried.retried} />;
  const waitTables = waiting(tables, 'app', retried, 'tables');
  if (waitTables || !tables.data) return waitTables;
  const first = tables.data[0];
  if (!first) return <NoTables appId={appId} takeFocus={retried.retried} />;
  // The account's time zone, as the apps list gives it with each app.
  const timeZone = apps.data.find((a) => a.id === appId)?.timeZone;
  return <Designer appId={appId} table={first} tables={tablesMap(tables.data)} list={tables.data} automation={null} focusHeading={retried.retried} timeZone={timeZone}
    save={(input) => createAutomation(input.tableId, input.body)} readSaved={(name) => readNamed(appId, name)} />;
}

function EditAutomationPage({ automationId }: { automationId: string }) {
  const queryClient = useQueryClient();
  const apps = useApps();
  const retried = useRetried();
  // The server answers only someone who may design the automation's app; anyone else is told there is no such page.
  // The design, its `On` and its version are taken once, from the read drawn first: that read is made for this visit, never
  // one kept from an earlier visit, whatever read of it was made then. Once one has landed the designer stays drawn. Every
  // read of it is dropped as the page is left.
  const view = useQuery({ queryKey: automationKey(automationId), queryFn: () => fetchAutomation(automationId), gcTime: 0 });
  const readThisVisit = useRef(false);
  if (view.isSuccess && view.isFetchedAfterMount) readThisVisit.current = true;
  const appId = view.data?.table.appId ?? '';
  const design = view.data !== undefined && designsApp(apps.data, appId);
  const tables = useTables(appId, design);
  const waitView = waiting(view, 'automation', retried, 'automation', readThisVisit.current);
  if (waitView || !view.data) return waitView;
  const waitApps = waiting(apps, 'app', retried, 'apps');
  if (waitApps || !apps.data) return waitApps;
  const frozen = apps.data.find((a) => a.id === appId);
  if (frozen && designsWhenOpen(frozen)) return <PausedDesignPage title="Edit automation" app={frozen} takeFocus={retried.retried} />;
  if (!design) return <NoDesign takeFocus={retried.retried} />;
  const waitTables = waiting(tables, 'app', retried, 'tables');
  if (waitTables || !tables.data) return waitTables;
  const { automation, table, timeZone } = view.data;
  return <Designer appId={appId} table={table} tables={tablesMap(tables.data, table)} list={tables.data} automation={automation} focusHeading={retried.retried} timeZone={timeZone}
    save={(input, version) => updateAutomation(automationId, { ...input.body, version })}
    readAgain={() => queryClient.fetchQuery({ queryKey: automationKey(automationId), queryFn: () => fetchAutomation(automationId), staleTime: 0, gcTime: 0 })} />;
}

const appPage = (appId: string) => `/apps/${encodeURIComponent(appId)}`;

/** The app's automations named `name` (as the server compares names: trimmed, in any case), each read whole. */
async function readNamed(appId: string, name: string): Promise<AutomationDef[]> {
  const key = name.trim().toLowerCase();
  const named = (await fetchAutomations(appId)).filter((a) => a.name.trim().toLowerCase() === key);
  return Promise.all(named.map(async (a) => (await fetchAutomation(a.id)).automation));
}

// ---------------------------------------------------------------------------------------------------------------
// Failures

/** What the last failed save shows: messages by place, the alert above Save, and what it offers. */
interface Failure {
  fields: Record<string, string>; alert: string | null; tryAgain: boolean; overwrite: boolean;
  /** The automation was deleted while it was being changed: nothing more can be saved from this page. */
  gone: boolean;
}

/** Whether a field message of a refused save is about a place of the automation, which its part shows. */
const isPlace = (key: string) => key === 'name' || automationPlace(key) !== key;

/**
 * Sorts a failed save. One that may go through if sent again says Not saved and offers Try again; another person's save
 * offers to save over it; any other conflict is a taken name, under the name box; a message about a place goes to its
 * part; anything else is the alert. While a saved automation is being changed (`editing`), not found means it was deleted.
 */
function failureOf(err: unknown, editing: boolean): Failure {
  const none: Failure = { fields: {}, alert: null, tryAgain: false, overwrite: false, gone: false };
  if (!(err instanceof ApiFailure) || mayGoThroughAgain(err)) return { ...none, alert: notSaved(failureMessage(err)), tryAgain: true };
  if (editing && err.code === 'not_found') return { ...none, alert: AUTOMATION_DELETED, gone: true };
  if (err.code === 'conflict' && err.message === AUTOMATION_MESSAGES.changed) return { ...none, alert: err.message, overwrite: true };
  if (err.code === 'conflict') return { ...none, fields: { name: err.fields?.name ?? err.message } };
  const fields: Record<string, string> = {};
  const others: string[] = [];
  for (const [key, message] of Object.entries(err.fields ?? {})) {
    if (isPlace(key)) fields[key] = message;
    else others.push(message);
  }
  const alert = others.length > 0 ? others.join(' ') : Object.keys(fields).length > 0 ? null : err.message;
  return { ...none, fields, alert };
}

// ---------------------------------------------------------------------------------------------------------------
// The designer

/** What a save sends: the automation's table (for a new one) and its body as designed. */
interface Sending { tableId: string; body: AutomationInput }

interface DesignerProps {
  appId: string;
  /** The automation's table, or a new automation's first table. */
  table: TableDef;
  tables: ReadonlyMap<string, TableDef>;
  /** The app's tables as listed, by name: a new automation's choice of table. */
  list: TableDef[];
  /** The automation being changed, or null for a new one. */
  automation: AutomationDef | null;
  /** Drawn after `Try again` on a failed first read: the heading takes focus once. */
  focusHeading: boolean;
  /** The account's time zone, when the page's read gave it (a saved automation's does, and the apps list a new one's). */
  timeZone?: string;
  save(input: Sending, version: number): Promise<AutomationDef>;
  /** The automation and its table as now saved, for saving over another person's changes. */
  readAgain?(): Promise<AutomationView>;
  /** The app's automations now saved under `name`, each read whole: a new automation's save whose answer was lost is looked for among them. */
  readSaved?(name: string): Promise<AutomationDef[]>;
}

function Designer({ appId, table: startTable, tables, list, automation, focusHeading, timeZone, save, readAgain, readSaved }: DesignerProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [design, setDesign] = useState(() => startingDesign(startTable, tables, automation));
  // What the page opened with; it asks before leaving only while what it would save (and a new one's table) differs from this.
  const [opened] = useState(() => leaving(startingDesign(startTable, tables, automation)));
  const heading = useHeadingFocus(focusHeading);
  const [version, setVersion] = useState(automation?.version ?? 0);
  // While a save is out the page takes no change: what it shows stays what was sent.
  const [saving, setSaving] = useState(false);
  // Set from the press until the answer, so a second press before the page draws again sends nothing.
  const out = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Set when a save's answer was lost: a refusal of a later save may be the first one having gone through.
  const lost = useRef(false);
  // Each failed save, so the page brings its message to the person once it is drawn, and says repeated words again.
  const [failures, setFailures] = useState(0);
  const alertBox = useRef<HTMLDivElement>(null);
  const bar = useBarPadding();
  const id = useId();

  // A saved automation's table is its own; a new one's is the one chosen.
  const table = automation ? startTable : (tables.get(design.tableId) ?? startTable);
  const input = inputOf(design);
  const checked = checkAutomation(input, table, tables, 'save');
  // The check's problems, and what the page knows the server will refuse or take wrongly that the check cannot: a typed link
  // to a record the automation was read with as gone, and a typed value not yet typed. A field not yet chosen is said in
  // the page's own words.
  const checkedProblems: Record<string, string> = { ...goneRecords(input.actions), ...unfilledValues(input.actions), ...(checked.ok ? {} : checked.problems) };
  const problems: Record<string, string> = { ...checkedProblems, ...unchosenFields(input.actions, checkedProblems) };
  const fits = Object.keys(problems).length === 0;
  // The server's words go where the design's own check has none.
  const shownProblems: Record<string, string> = { ...(failure?.fields ?? {}), ...problems };
  const leave = useLeaveGuard(!sameJson(leaving(design), opened), LEAVE_AUTOMATION);
  const named = design.name.trim() !== '';
  const gone = failure?.gone ?? false;
  // Save is unavailable for these reasons; while a save is out it is held instead, so it keeps focus.
  const canSave = named && fits && !gone;
  const reasons = (gone ? [] : [named ? null : AUTOMATION_NAME_NEEDED, fits ? null : FIX_PARTS]).flatMap((r) => (r ? [sentence(r)] : []));
  const serverSaid = Object.entries(failure?.fields ?? {}).map(([key, message]) => sentence(`${automationPlace(key)}: ${message}`));
  // A new automation's table is fixed once the design has a condition or an action that names its fields.
  const tableFixed = design.filter.conditions.length > 0 || design.actions.length > 0;

  // After a failed save: to the name box when its message is there, else to the first part with one in the page, else to the alert
  // in the bar beside Save. While a dialog is over the page (a session that ended) the dialog keeps focus; when it
  // closes, focus comes here unless it went somewhere of its own.
  useEffect(() => {
    if (failures === 0 || !failure) return;
    const target = (): HTMLElement | null => {
      if (failure.fields.name) return document.querySelector<HTMLInputElement>('.automation-design [data-name] input');
      // The places' controls in page order, by action and then by part, whatever order the answer gave them in.
      const controls = Object.keys(failure.fields).map(placeControl).filter((el): el is HTMLElement => el !== null)
        .sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      return controls[0] ?? alertBox.current;
    };
    const blocked = () => document.querySelector('[aria-modal="true"]') !== null || document.querySelector('.automation-design')?.closest('[inert]') != null;
    if (!blocked()) {
      const el = target();
      if (el) bringIntoView(el);
      return;
    }
    const watch = new MutationObserver(() => {
      if (blocked()) return;
      watch.disconnect();
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const el = target();
      if (el) bringIntoView(el);
    });
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
    return () => watch.disconnect();
  }, [failures]);

  /** Every change to the design goes through here: nothing while a save is out, and the server's words about parts go. */
  function change(next: (d: Design) => Design, nameOnly = false) {
    if (out.current) return;
    setDesign(next);
    if (failure) {
      const fields = Object.fromEntries(Object.entries(failure.fields).filter(([key]) => (nameOnly ? key !== 'name' : key === 'name')));
      if (Object.keys(fields).length !== Object.keys(failure.fields).length) setFailure({ ...failure, fields });
    }
  }

  /** The control to bring into view for a place: the trigger's option it names, or the first control of its part, or the control of an action it is about. */
  function placeControl(key: string): HTMLElement | null {
    const first = (el: Element | null | undefined) => el?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)') ?? null;
    const [part, at] = key.split('.');
    if (part === 'trigger') {
      const trigger = document.querySelector('.automation-design [data-place="trigger"]');
      // An option of a kind not drawn, or one with no control of its own, goes to `Runs when`.
      return (at === undefined ? null : trigger?.querySelector<HTMLElement>(`[data-option="${CSS.escape(at)}"]`)) ?? first(trigger);
    }
    if (part === 'filter') {
      const builder = document.querySelector('.automation-design .filter-builder');
      return at === undefined ? first(builder) : first(builder?.querySelector(`.design-lines > li:nth-child(${Number(at) + 1})`)) ?? first(builder);
    }
    if (part === 'actions' && at !== undefined) {
      const line = design.actions[Number(at)];
      if (!line) return null;
      const box = document.querySelector(`[data-line="actions-${line.key}"]`);
      // The control of the action's editor the message is drawn at, else the line's `Does`.
      return actionControl(box, line.key, key.split('.').slice(2)) ?? box?.querySelector<HTMLElement>('select[data-does]') ?? null;
    }
    return first(document.querySelector(`.automation-design [data-place="${part}"]`));
  }

  function chooseTable(tableId: string) {
    const next = tables.get(tableId);
    if (!next || tableFixed || saving) return;
    // What the person chose of the trigger is kept, and marked where it no longer fits; a date field only given by default follows the table.
    change((d) => ({ ...d, tableId, trigger: draftForTable(d.trigger, d.dateChosen, next, tables) }));
  }

  // ---- Save

  /** After a save answered about a part or by another person's save, the automation and the app's tables are read again. */
  function readTablesAgain() {
    if (automation) void queryClient.invalidateQueries({ queryKey: automationKey(automation.id) });
    void queryClient.invalidateQueries({ queryKey: tablesKey(appId) });
  }

  /**
   * Saves the design as designed: over the saved automation at `overVersion` (its version as now saved) or the version it
   * was opened at, or as a new automation of its table. While it is out every control is held and keeps focus.
   */
  async function submit(overVersion?: number) {
    if (out.current) return;
    // Declined, it leaves nothing held (`Save over their changes` holds the page while it reads).
    if (!canSave) {
      setSaving(false);
      return;
    }
    out.current = true;
    setSaving(true);
    const sent = input;
    try {
      await save({ tableId: table.id, body: sent }, overVersion ?? version);
      await saved(false);
    } catch (err) {
      const next = failureOf(err, automation !== null);
      if (lost.current && err instanceof ApiFailure && err.code === 'conflict' && await savedBefore(sent)) {
        await saved(true);
        return;
      }
      if (mayHaveSaved(err)) lost.current = true;
      failed(next);
      if (next.overwrite || Object.keys(next.fields).some((key) => key !== 'name')) readTablesAgain();
    } finally {
      out.current = false;
    }
  }

  /** On to the app page, as after every save; `firstTime`: a save whose answer was lost went through, and the page says so. */
  async function saved(firstTime: boolean) {
    await refreshAutomations(queryClient, appId);
    leave.allowLeave();
    navigate(appPage(appId), { state: firstTime ? { ...SAVED_AUTOMATION, firstTime: true } : SAVED_AUTOMATION });
  }

  /**
   * After a save whose answer was lost, a refusal of the next one (the name taken, the version moved on) may be that first
   * save, gone through: true when what is stored is exactly what was sent. A read that fails is no proof.
   */
  async function savedBefore(sent: AutomationInput): Promise<boolean> {
    try {
      if (automation && readAgain) return sameAutomation((await readAgain()).automation, sent);
      if (!automation && readSaved) return (await readSaved(sent.name)).some((a) => a.tableId === table.id && sameAutomation(a, sent));
    } catch {
      return false;
    }
    return false;
  }

  function failed(next: Failure) {
    setFailure(next);
    setFailures((n) => n + 1);
    setSaving(false);
  }

  /**
   * Reads the automation and its table as now saved, checks the same design against that table, and saves it over the
   * automation's current version. A design that no longer fits is not sent: its parts are marked as a refused save's are,
   * and the next Save goes over the version just read.
   */
  async function saveOver() {
    if (out.current || !readAgain || !canSave) return;
    out.current = true;
    setSaving(true);
    let now: AutomationView;
    try {
      now = await readAgain();
    } catch (err) {
      const next = failureOf(err, true);
      // A read that may go through if sent again is offered again as it was asked for.
      failed(next.tryAgain ? { ...next, tryAgain: false, overwrite: true } : next);
      out.current = false;
      return;
    }
    out.current = false;
    setVersion(now.automation.version);
    const fresh = checkAutomation(input, now.table, tablesMap([...tables.values()], now.table), 'save');
    if (!fresh.ok) {
      failed({ fields: fresh.problems, alert: null, tryAgain: false, overwrite: false, gone: false });
      return;
    }
    await submit(now.automation.version);
  }

  const alert = failure?.alert ?? null;
  const hold = holdProps(saving);
  const held = saving;
  const turnedOff = automation?.offReason === 'failures' && !design.enabled;

  return (
    // A person condition picks from the people of the app.
    <AppScope.Provider value={appId}>
      <section className="page report-design automation-design">
        <Link className="back" to={appPage(appId)}>Back to the app</Link>
        <h1 ref={heading} tabIndex={-1}>{automation ? `Edit ${automation.name}` : 'New automation'}</h1>
        <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div data-name>
            <TextField label="Automation name" value={design.name} error={failure?.fields.name} readOnly={held} autoComplete="off"
              onChange={(e) => { const name = e.target.value; change((d) => ({ ...d, name }), true); }} />
          </div>
          {automation ? <p className="automation-table">{`Table: ${table.name}`}</p> : (
            <div className="field" data-place="tableId">
              <label htmlFor={`${id}-table`}>Table</label>
              <select id={`${id}-table`} value={design.tableId} {...holdProps(held || tableFixed)}
                aria-describedby={tableFixed ? `${id}-table-fixed` : undefined} onChange={(e) => chooseTable(e.target.value)}>
                {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              {tableFixed ? <p id={`${id}-table-fixed`} className="hint">{TABLE_FIXED}</p> : null}
            </div>
          )}
          <div className="automation-on" data-place="enabled">
            <label className="check">
              <input type="checkbox" checked={design.enabled} {...holdTick(held)}
                aria-describedby={turnedOff || shownProblems.enabled ? `${id}-on-hint` : undefined}
                onChange={(e) => { const enabled = e.target.checked; if (!held) change((d) => ({ ...d, enabled })); }} />
              On
            </label>
            {turnedOff || shownProblems.enabled ? (
              <div id={`${id}-on-hint`}>
                {turnedOff ? <p className="hint">{RUN_MESSAGES.turnedOff}</p> : null}
                {shownProblems.enabled ? <p className="field-error">{shownProblems.enabled}</p> : null}
              </div>
            ) : null}
          </div>
          <TriggerPart table={table} tables={tables} draft={design.trigger} problems={shownProblems} held={held} timeZone={timeZone}
            onChange={(trigger) => change((d) => ({ ...d, trigger, dateChosen: d.dateChosen || trigger.date.fieldId !== d.trigger.date.fieldId }))} />
          <FilterBuilder table={table} tables={tables} filter={design.filter} problems={shownProblems} held={held}
            legend="Conditions" emptyHint={NO_CONDITIONS} without={NOT_FOR_AUTOMATIONS}
            onChange={(filter) => change((d) => ({ ...d, filter }))} />
          <ActionsPart table={table} tables={tables} actions={design.actions} problems={shownProblems} held={held}
            hasRecord={!(input.trigger.kind === 'schedule' && !input.trigger.each)}
            onChange={(actions) => change((d) => ({ ...d, actions }))} />
          <div ref={bar} className="design-actions">
            {/* In the bar, right above Save, so the bar never covers it. */}
            {alert ? (
              <div key={failures} ref={alertBox} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
                <span>{alert}</span>
                {failure?.tryAgain ? <button type="button" {...hold} onClick={() => { if (!saving) void submit(); }}>Try again</button> : null}
                {failure?.overwrite ? <button type="button" disabled={!canSave} {...hold} onClick={() => { if (!saving) void saveOver(); }}>Save over their changes</button> : null}
                {failure?.gone ? <Link className="button" to={appPage(appId)}>Back to the app</Link> : null}
              </div>
            ) : null}
            {/* Says why Save is off as the reason appears or changes, and the server's words about a part after a save; an
                empty region says nothing. */}
            <p role="status" className="field-error list-problem">
              {saving ? SAVING_AUTOMATION : reasons.join(' ')}
              {serverSaid.length > 0 && !saving ? <span key={failures}>{`${reasons.length > 0 ? ' ' : ''}${serverSaid.join(' ')}`}</span> : null}
            </p>
            <button type="submit" className="primary" disabled={!canSave} {...hold}>Save</button>
          </div>
        </form>
        {leave.prompt}
      </section>
    </AppScope.Provider>
  );
}
