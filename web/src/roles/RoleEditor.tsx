import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { AppDef, AppReportSummary, FieldRule, Filter, RoleBody, RoleDef, RoleInput, TableDef, TableRule } from '@shortline/shared';
import { isCalculatedFieldType } from '@shortline/shared/formula';
import { ROLE_MESSAGES, checkRole, hiddenBy } from '@shortline/shared/roles';
import { designsApp } from '../access';
import { api, ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { AppScope } from '../people/api';
import { appReportsKey, fetchAppReports } from '../reports/api';
import { holdProps } from '../tables/hold';
import { bringIntoView } from '../tables/SaveAlert';
import { failureMessage, listNames, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { useDesignGate } from '../designGate';
import { APPS_KEY } from '../apps/AppListPage';
import { fetchAppTables, tablesKey } from '../tables/useRecords';
import { LoadingLine, Page, TextField } from '../ui';
import { createRole, fetchRole, refreshRoles, roleKey, updateRole } from './api';
import { SAVED_ROLE, rolesPath } from './RolesPage';
import { TablePart, byPosition, limitsOf, type Choice } from './TablePart';

export { DELETE_HINT, RULE_NONE, alsoHiddenText, fieldsSummaryText, fillsText, namedByNumberText, reportsLostText } from './TablePart';

export const LEAVE_ROLE = 'Leave this page? The changes to this role will be lost.';
/** Beside Save while a save is out. */
export const SAVING_ROLE = 'Saving the role...';
export const ROLE_HINT = 'A table that is not ticked can\'t be opened by people with this role. A field added later is shown to them until it is hidden here.';
export const NO_TABLES = 'This app has no tables yet. Make a table first, then say what this role may do with it.';
/** After another person's save, beside `Save over their changes`: what pressing it keeps and what it replaces. */
export const SAVE_OVER_HINT = 'Save over their changes keeps what you chose here and replaces what they saved.';

/** A save of a role that is no longer there (deleted while the page was open); the way back to the roles comes with it. */
export const ROLE_GONE = 'Not saved. This role was deleted while you were changing it. Your choices are still here: copy what you need, then go back to the roles.';
/**
 * A save answered as if the role were not there, when the apps list read again says the reader no longer designs the app
 * (their place in it was taken away while the page was open); the way back to their apps comes with it.
 */
export const PLACE_LOST = 'Not saved. You no longer have a place in this app that lets you change its roles. Your choices are still here: copy what you need, then go back to your apps.';
/** Over Save when the server finds fields of these tables gone (deleted while the page was open); Reload comes with it. */
export const fieldsChangedText = (tables: readonly string[]) =>
  `The fields of ${listNames(tables)} have changed since this page was opened. Reload to carry on; your choices are kept.`;
/** Said once Reload has read the tables again after `fieldsChangedText`. */
export const fieldsReadText = (tables: readonly string[]) =>
  `The fields of ${listNames(tables)} were read again. Choices for fields no longer there are left out.`;
/** Said once Reload has read the tables again, for a table whose record rule names a field that is gone. */
export const ruleFieldGoneText = (table: string) =>
  `The rule for ${table} names a field that is no longer there. Change it before saving.`;

const LOADING = 'Loading role...';
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** A problem's place in a role: a table's rights, fields or rule, and the field or condition within. */
const PLACE = /^tables\.(.+?)\.(rights|fields|records)(?:\.(.+))?$/;
const byName = (a: TableDef, b: TableDef) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1);


const NO_CONDITIONS: Filter = { match: 'all', conditions: [] };
/** A table not ticked yet: once ticked, its people may open it and export and print its reports, and nothing more. */
const NEW_CHOICE: Choice = { open: false, add: false, change: false, delete: false, export: true, fields: {}, records: NO_CONDITIONS };

const choiceOf = (rule: TableRule): Choice =>
  ({ open: true, add: rule.add, change: rule.change, delete: rule.delete, export: rule.export, fields: { ...rule.fields }, records: rule.records ?? NO_CONDITIONS });

const startingChoices = (role: RoleDef | null): Record<string, Choice> =>
  Object.fromEntries(Object.entries(role?.tables ?? {}).map(([tableId, rule]) => [tableId, choiceOf(rule)]));

/** What the page would save: only ticked tables of the app, each field's own choice only if it limits the field. */
function bodyOf(choices: Record<string, Choice>, tables: readonly TableDef[]): RoleBody {
  const body: RoleBody = { tables: {} };
  for (const table of tables) {
    const c = choices[table.id];
    if (!c?.open) continue;
    const fields: Record<string, FieldRule> = {};
    for (const f of [...table.fields].sort(byPosition)) {
      const rule = c.fields[f.id];
      if (rule === 'hidden' || (rule === 'readOnly' && !isCalculatedFieldType(f.type))) fields[f.id] = rule;
    }
    body.tables[table.id] = { add: c.add, change: c.change, delete: c.delete, export: c.export, fields, records: c.records.conditions.length > 0 ? c.records : null };
  }
  return body;
}

/**
 * Every problem of the role as it stands, by place, from the one check of a role. That check holds back a required
 * field's problem while the table's rule has problems of its own (what a rule fills is known only once it is sound); a
 * required field no rule could fill (any field but a person field the role shows) is told now, by checking again with a
 * rule that fills every such person field.
 */
function problemsOf(body: RoleBody, tables: readonly TableDef[]): Record<string, string> {
  const first = checkRole(body, tables);
  if (first.ok) return {};
  const problems = { ...first.problems };
  const unsound = Object.keys(body.tables).filter((id) => Object.keys(problems).some((place) => place.startsWith(`tables.${id}.records`)));
  if (unsound.length === 0) return problems;
  const hidden = hiddenBy(body, tables);
  const trial: RoleBody = { tables: { ...body.tables } };
  for (const id of unsound) {
    const table = tables.find((t) => t.id === id)!;
    const people = table.fields.filter((f) => f.type === 'user' && !hidden.get(id)?.has(f.id));
    trial.tables[id] = { ...body.tables[id]!, records: people.length > 0 ? { match: 'all', conditions: people.map((f) => ({ fieldId: f.id, op: 'isMe', value: null })) } : null };
  }
  const second = checkRole(trial, tables);
  if (second.ok) return problems;
  for (const [place, message] of Object.entries(second.problems)) {
    if (message === ROLE_MESSAGES.requiredField && unsound.some((id) => place.startsWith(`tables.${id}.fields.`)) && !Object.hasOwn(problems, place)) {
      problems[place] = message;
    }
  }
  return problems;
}

/**
 * Which ticked tables show their fields when first drawn: one whose fields the role limits, and the only ticked table.
 * The others fold their fields behind their summary line.
 */
function firstUnfolded(choices: Record<string, Choice>, tables: readonly TableDef[]): Record<string, boolean> {
  const hidden = hiddenBy(bodyOf(choices, tables), tables);
  const ticked = tables.filter((t) => choices[t.id]?.open);
  return Object.fromEntries(ticked.map((t) => {
    const limits = limitsOf(t, choices[t.id]!, hidden.get(t.id) ?? new Set());
    return [t.id, ticked.length === 1 || limits.readOnly + limits.hidden > 0];
  }));
}

const sameInput = (a: RoleInput, b: RoleInput) => JSON.stringify(a) === JSON.stringify(b);

/** `/apps/:appId/roles/new` makes a role of the app; `/roles/:roleId/edit` changes one. */
export function RoleEditor() {
  const { appId, roleId } = useParams();
  return roleId !== undefined ? <EditRolePage key={roleId} roleId={roleId} /> : <AppPart key={appId} appId={appId ?? ''} role={null} />;
}

/** How many times a query had been read when the page first drew: a read counts as this visit's only once it lands after. */
function useReadBefore(keys: QueryKey[]) {
  const queryClient = useQueryClient();
  const [before] = useState(() => keys.map((key) => queryClient.getQueryState(key)?.dataUpdateCount ?? 0));
  return (n: number, at: number) => at > 0 && (queryClient.getQueryState(keys[n]!)?.dataUpdateCount ?? 0) > before[n]!;
}

/** Retries what failed; while it is out the button is held and keeps focus. */
function ReadFailure({ message, at, fetching, onRetry }: { message: string; at: number; fetching: boolean; onRetry(): void }) {
  return (
    <Page title="Role">
      {/* A new alert for each failure, so the same words are said again. */}
      <p key={at} role="alert" className="form-alert">{message}</p>
      <button type="button" {...holdProps(fetching)} onClick={() => { if (!fetching) onRetry(); }}>Try again</button>
    </Page>
  );
}

function EditRolePage({ roleId }: { roleId: string }) {
  const role = useQuery({ queryKey: roleKey(roleId), queryFn: () => fetchRole(roleId) });
  const fresh = useReadBefore([roleKey(roleId)]);
  // The role the page opened with, read for this visit; kept once had, so a later read (another person's save looked
  // up by Save over their changes, or a role deleted meanwhile) never takes the page away.
  const [opened, setOpened] = useState<RoleDef | null>(null);
  const [retried, setRetried] = useState(false);
  // The failure Try again is asking about again: a first read asked again has no data and goes back to loading, so the
  // failure stays on screen, its button held and keeping focus, until the read is answered.
  const [retrying, setRetrying] = useState<{ message: string; at: number } | null>(null);
  if (!opened && role.data && fresh(0, role.dataUpdatedAt)) setOpened(role.data);
  if (opened) return <AppPart appId={opened.appId} role={opened} retried={retried} />;
  // A role of an app the reader may not design is answered forbidden; one that is not there, not found: neither is there.
  const code = codeOf(role.error);
  if (code === 'not_found' || code === 'forbidden') return <NotFound what="page" backTo="/apps" backLabel="Back to your apps" takeFocus={retried} />;
  if (retrying && role.isFetching) return <ReadFailure message={retrying.message} at={retrying.at} fetching onRetry={() => undefined} />;
  if (!role.isError || isSessionEnded(role.error)) return <LoadingLine text={LOADING} takeFocus={retried} />;
  const failed = { message: failureMessage(role.error), at: role.errorUpdatedAt };
  return <ReadFailure message={failed.message} at={failed.at} fetching={role.isFetching} onRetry={() => { setRetried(true); setRetrying(failed); void role.refetch(); }} />;
}

/** The app's side of the editor: whether the reader designs it, its tables and its reports, before anything is drawn. */
function AppPart({ appId, role, retried: retriedRole = false }: { appId: string; role: RoleDef | null; retried?: boolean }) {
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId) });
  const fresh = useReadBefore([tablesKey(appId), appReportsKey(appId)]);
  // As on the role's own read: the failure Try again asks about again stays on screen, held, until it is answered.
  const [retrying, setRetrying] = useState<{ message: string; at: number } | null>(null);
  const retryOthers = () => {
    for (const q of [tables, reports]) if (q.isError) void q.refetch();
  };
  const gate = useDesignGate(appId, { title: 'Role', retried: retriedRole, busy: tables.isFetching || reports.isFetching, alsoRetry: retryOthers });
  // Once drawn the editor stays drawn: a later read in the background, failed or not, never takes away what is chosen.
  const [drawn, setDrawn] = useState(false);
  const ready = gate.design && tables.data && reports.data && fresh(0, tables.dataUpdatedAt) && fresh(1, reports.dataUpdatedAt);
  if (!drawn && ready) setDrawn(true);
  if ((drawn || ready) && tables.data && reports.data) {
    const reload = async () => {
      const [t, r] = await Promise.all([tables.refetch(), reports.refetch()]);
      if (t.error) throw t.error;
      if (r.error) throw r.error;
      return t.data ?? [];
    };
    return (
      <AppScope.Provider value={appId}>
        <Editor appId={appId} role={role} tables={tables.data} reports={reports.data} focusHeading={gate.retried} reload={reload} />
      </AppScope.Provider>
    );
  }
  if ([codeOf(tables.error), codeOf(reports.error)].includes('not_found')) return <NotFound what="app" backTo="/apps" backLabel="Back to your apps" />;
  if (gate.element) return gate.element;
  const failed = [tables, reports].find((q) => q.isError && !isSessionEnded(q.error));
  const fetching = gate.apps.isFetching || tables.isFetching || reports.isFetching;
  if (retrying && fetching) return <ReadFailure message={retrying.message} at={retrying.at} fetching onRetry={() => undefined} />;
  if (!failed) return <LoadingLine text={LOADING} takeFocus={gate.retried} />;
  const shown = { message: failureMessage(failed.error), at: failed.errorUpdatedAt };
  return (
    <ReadFailure message={shown.message} at={shown.at} fetching={fetching}
      onRetry={() => {
        gate.markRetried();
        setRetrying(shown);
        if (gate.apps.isError) void gate.apps.refetch();
        retryOthers();
      }} />
  );
}

/** What the last failed save shows in the bar beside Save, and what it offers. */
interface Failure {
  alert: string | null; tryAgain: boolean; overwrite: boolean; reload: boolean;
  /**
   * The role is no longer there (`role`), or the reader's place in the app is not (`place`): the way back (to the roles,
   * or to their apps) is offered, and nothing that cannot work.
   */
  gone: false | 'role' | 'place';
  /** Ids of the tables whose fields the server found changed, said again once Reload has read them. */
  changed: string[];
}

const NO_FAILURE: Failure = { alert: null, tryAgain: false, overwrite: false, reload: false, gone: false, changed: [] };
const ROLE_GONE_FAILURE: Failure = { ...NO_FAILURE, alert: ROLE_GONE, gone: 'role' };
const PLACE_LOST_FAILURE: Failure = { ...NO_FAILURE, alert: PLACE_LOST, gone: 'place' };

/**
 * Sorts a failed save. One that may go through if sent again says Not saved and offers Try again; another person's save
 * of the role offers to save over it; a taken name goes under the name. Messages the page has a place for go there; any
 * other (the app's tables as a whole, the version, the most roles an app can have, a table or field the page does not
 * show) is said over Save with Reload, which reads the app's tables again. A message about a table's fields as a whole
 * can only mean a field of it is gone (the page never sends anything else there): it names the table, with Reload. A
 * role that is no longer there says so (`not_found` on a role being changed).
 */
function failureOf(err: unknown, hasPlace: (place: string) => boolean, tables: readonly TableDef[], changing: boolean): { failure: Failure; places: Record<string, string> } {
  const none = NO_FAILURE;
  if (!(err instanceof ApiFailure) || mayGoThroughAgain(err)) return { failure: { ...none, alert: notSaved(failureMessage(err)), tryAgain: true }, places: {} };
  if (err.code === 'not_found' && changing) return { failure: ROLE_GONE_FAILURE, places: {} };
  // The reader may no longer design the app: saying it again could not work, so only the words are offered.
  if (err.code === 'forbidden') return { failure: { ...none, alert: notSaved(err.message) }, places: {} };
  if (err.code === 'conflict') {
    if (err.message === ROLE_MESSAGES.changed) return { failure: { ...none, alert: err.message, overwrite: true }, places: {} };
    return { failure: none, places: { name: err.message } };
  }
  if (err.code === 'invalid') {
    const places: Record<string, string> = {};
    let others: string[] = [];
    const changed: string[] = [];
    // The server's word about the app's tables as a whole, left out when the fields sentence says what to do (Reload).
    let ofTables: string | null = null;
    for (const [place, message] of Object.entries(err.fields ?? {})) {
      const m = PLACE.exec(place);
      const table = m ? tables.find((t) => t.id === m[1]) : undefined;
      if (m && table && m[2] === 'fields' && m[3] === undefined) {
        if (!changed.includes(table.id)) changed.push(table.id);
      } else if (hasPlace(place)) places[place] = message;
      else if (!others.includes(message)) {
        others.push(message);
        if (place === 'tables') ofTables = message;
      }
    }
    const names = changed.map((id) => tables.find((t) => t.id === id)!.name);
    if (changed.length > 0) others = [fieldsChangedText(names), ...others.filter((m) => m !== ofTables)];
    if (others.length > 0) return { failure: { ...none, alert: notSaved(others.join(' ')), reload: true, changed }, places };
    if (Object.keys(places).length > 0) return { failure: none, places };
    if (err.message === ROLE_MESSAGES.tooMany) return { failure: { ...none, alert: notSaved(err.message), reload: true }, places };
  }
  return { failure: { ...none, alert: notSaved(err.message), tryAgain: true }, places: {} };
}

/** The control a problem's place is about, for focus: the first control of its part. */
function controlFor(place: string): HTMLElement | null {
  const q = (selector: string) => document.querySelector<HTMLElement>(`.role-editor ${selector}`);
  if (place === 'name') return q('[data-role-name] input');
  const m = PLACE.exec(place);
  if (!m) return null;
  const table = `[data-table="${CSS.escape(m[1]!)}"]`;
  const [, , part, rest] = m;
  if (part === 'rights') return q(`${table} [data-part="rights"] input`);
  if (part === 'fields') return rest ? q(`${table} [data-field="${CSS.escape(rest)}"] select`) : q(`${table} [data-part="fields"] select`);
  const n = rest !== undefined ? Number(rest) : NaN;
  const line = Number.isInteger(n) ? q(`${table} [data-part="rule"] ol.design-lines > li:nth-child(${n + 1}) select`) : null;
  return line ?? q(`${table} [data-part="rule"] select`);
}

interface EditorProps {
  appId: string;
  /** The role being changed, as read when the page opened, or null for a new one. */
  role: RoleDef | null;
  tables: TableDef[];
  reports: AppReportSummary[];
  /** Put focus on the heading once drawn (the page was reached by Try again). */
  focusHeading: boolean;
  /** Reads the app's tables and reports again; answers the tables as now read. */
  reload(): Promise<TableDef[]>;
}

function Editor({ appId, role, tables, reports, focusHeading, reload }: EditorProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [name, setName] = useState(role?.name ?? '');
  const [choices, setChoices] = useState(() => startingChoices(role));
  const [version, setVersion] = useState(role?.version ?? 0);
  // What the page opened with; it asks before leaving only while what it would save differs from this.
  const [opened] = useState<RoleInput>(() => ({ name: role?.name ?? '', ...bodyOf(startingChoices(role), tables) }));
  // While a save is out the page takes no change: what it shows stays what was sent.
  const [saving, setSaving] = useState(false);
  // Set from the press until the answer, so a second press before the page draws again sends nothing.
  const out = useRef(false);
  // Set by the first Save: from then on the page's own check of the role is shown as it changes.
  const [checked, setChecked] = useState(false);
  // The server's messages for places the page shows; each goes once what it is about changes.
  const [placed, setPlaced] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  // Each failed save, so its alert is a new element (said again, even in the same words).
  const [failures, setFailures] = useState(0);
  // Each time problems are to be brought to the person: focus goes to the first control with one, else to the alert.
  const [toProblems, setToProblems] = useState(0);
  const alertBox = useRef<HTMLDivElement>(null);
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  // What the last Reload read again, said in the bar's status line; keyed, so the same words are said again.
  const [readAgain, setReadAgain] = useState({ text: '', n: 0 });
  // Which ticked tables show their fields; the others fold them behind a line saying what the role limits of them.
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>(() => firstUnfolded(startingChoices(role), tables));
  // Set when a read of Reload answered that the reader may no longer design this app: the page is not there for them.
  const [refused, setRefused] = useState(false);
  const bar = useBarPadding();

  const body = bodyOf(choices, tables);
  const input: RoleInput = { name, ...body };
  const hidden = hiddenBy(body, tables);
  const own = checked ? problemsOf(body, tables) : {};
  const problems = { ...placed, ...own };
  const leave = useLeaveGuard(!refused && !sameInput(input, opened), LEAVE_ROLE);
  const sorted = [...tables].sort(byName);

  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, []);

  // A problem that comes to sit in a table's fields opens them, also one the page's own check finds as choices change.
  // A part folded again while its problem stands stays folded; its summary line says how many need attention.
  const fieldProblems = Object.keys(problems).filter((place) => PLACE.exec(place)?.[2] === 'fields').sort().join('\n');
  const seenProblems = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const places = fieldProblems === '' ? [] : fieldProblems.split('\n');
    const fresh = places.filter((place) => !seenProblems.current.has(place));
    seenProblems.current = new Set(places);
    unfoldFor(fresh);
  }, [fieldProblems]);

  useEffect(() => {
    if (toProblems === 0) return;
    const controls = Object.keys(problems).map(controlFor).filter((el): el is HTMLElement => el !== null);
    controls.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const target = controls[0] ?? alertBox.current;
    if (target) bringIntoView(target);
  }, [toProblems]);

  /** True when the page shows a place for a problem: the name, a part of a ticked table, a field of it, a condition of its rule. */
  function hasPlace(place: string): boolean {
    if (place === 'name') return true;
    const m = PLACE.exec(place);
    if (!m) return false;
    const table = tables.find((t) => t.id === m[1]);
    const c = table ? choices[table.id] : undefined;
    if (!table || !c?.open) return false;
    if (m[3] === undefined) return true;
    if (m[2] === 'fields') return table.fields.some((f) => f.id === m[3]);
    return m[2] === 'records' && /^\d+$/.test(m[3]) && Number(m[3]) < c.records.conditions.length;
  }

  /** What the last Reload said is no longer news once the person changes something or saves. */
  const clearReadAgain = () => setReadAgain((last) => (last.text === '' ? last : { text: '', n: last.n }));

  function changeTable(tableId: string, next: Choice) {
    if (out.current) return;
    setChoices((now) => ({ ...now, [tableId]: next }));
    setPlaced((placedNow) => Object.fromEntries(Object.entries(placedNow).filter(([place]) => !place.startsWith(`tables.${tableId}.`))));
    clearReadAgain();
    // A table just ticked shows its fields on the same terms as at the page's first draw.
    if (next.open && !choices[tableId]?.open) {
      setUnfolded((now) => ({ ...now, [tableId]: firstUnfolded({ ...choices, [tableId]: next }, tables)[tableId] ?? false }));
    }
  }

  /** Unfolds the tables a problem sits in the fields of, so focus can reach it. */
  function unfoldFor(places: readonly string[]) {
    const ids = places.flatMap((place) => {
      const m = PLACE.exec(place);
      return m && m[2] === 'fields' ? [m[1]!] : [];
    });
    if (ids.length > 0) setUnfolded((now) => ({ ...now, ...Object.fromEntries(ids.map((id) => [id, true])) }));
  }

  /**
   * A role answered as not there may have been deleted, or the reader may have lost their place in the app: the apps list
   * is read again to say which (and so the app's other pages read it afresh). A list that cannot be read says so, with
   * Try again.
   */
  async function goneOrLost(): Promise<Failure> {
    try {
      const apps = await api<AppDef[]>('GET', '/api/apps');
      void queryClient.invalidateQueries({ queryKey: APPS_KEY, refetchType: 'none' });
      return designsApp(apps, appId) ? ROLE_GONE_FAILURE : PLACE_LOST_FAILURE;
    } catch (err) {
      return { ...NO_FAILURE, alert: notSaved(failureMessage(err)), tryAgain: true };
    }
  }

  function failed(next: Failure) {
    setFailure(next);
    setFailures((n) => n + 1);
    setSaving(false);
  }

  /** Saves the role as shown, over `overVersion` (the version just read) or the version the page was read at. */
  async function submit(overVersion?: number) {
    if (out.current) return;
    setChecked(true);
    setReloadError(null);
    clearReadAgain();
    const found = problemsOf(body, tables);
    if (Object.keys(found).length > 0) {
      unfoldFor(Object.keys(found));
      setPlaced({});
      setFailure(null);
      setSaving(false);
      setToProblems((n) => n + 1);
      return;
    }
    out.current = true;
    setSaving(true);
    try {
      const saved = role ? await updateRole(role.id, { ...input, version: overVersion ?? version }) : await createRole(appId, input);
      queryClient.setQueryData(roleKey(saved.id), saved);
      void refreshRoles(queryClient, appId);
      leave.allowLeave();
      navigate(rolesPath(appId), { state: SAVED_ROLE });
    } catch (err) {
      const answer = failureOf(err, hasPlace, tables, role !== null);
      if (answer.failure === ROLE_GONE_FAILURE) answer.failure = await goneOrLost();
      // Whether the page is still theirs is the apps list's to say: it is read again.
      if (codeOf(err) === 'forbidden') void queryClient.invalidateQueries({ queryKey: APPS_KEY });
      unfoldFor(Object.keys(answer.places));
      setPlaced(answer.places);
      failed(answer.failure);
      setToProblems((n) => n + 1);
    } finally {
      out.current = false;
    }
  }

  /** Reads the role's version as now saved and sends the same choices over it; the page's choices stay as they are. */
  async function saveOver() {
    if (out.current || !role) return;
    // A role the page's own check refuses is not sent over theirs: its problems are shown as Save shows them.
    if (Object.keys(problemsOf(body, tables)).length > 0) {
      void submit();
      return;
    }
    out.current = true;
    setSaving(true);
    let now: RoleDef;
    try {
      now = await queryClient.fetchQuery({ queryKey: roleKey(role.id), queryFn: () => fetchRole(role.id), staleTime: 0 });
    } catch (err) {
      // A read that may go through if asked again is offered again as it was asked for; a role that is gone, or one the
      // reader may no longer design, offers nothing that cannot work.
      if (mayGoThroughAgain(err)) failed({ ...NO_FAILURE, alert: notSaved(failureMessage(err)), overwrite: true });
      else if (err instanceof ApiFailure && err.code === 'not_found') failed(await goneOrLost());
      else failed({ ...NO_FAILURE, alert: notSaved(failureMessage(err)) });
      if (codeOf(err) === 'forbidden') void queryClient.invalidateQueries({ queryKey: APPS_KEY });
      out.current = false;
      setToProblems((n) => n + 1);
      return;
    }
    out.current = false;
    setVersion(now.version);
    await submit(now.version);
  }

  /**
   * Reads the role and the app's tables again; every choice is kept, and those of a table or field now gone are not sent.
   * The tables whose fields had changed are named once they are read.
   */
  async function reloadTables() {
    if (reloading || saving) return;
    setReloading(true);
    setReloadError(null);
    const changed = failure?.changed ?? [];
    try {
      if (role) {
        try {
          await queryClient.fetchQuery({ queryKey: roleKey(role.id), queryFn: () => fetchRole(role.id), staleTime: 0 });
        } catch (err) {
          if (err instanceof ApiFailure && err.code === 'not_found') {
            failed(await goneOrLost());
            return;
          }
          throw err;
        }
      }
      const now = await reload();
      setFailure(null);
      // A rule that names a field now gone must be changed by hand: that is said for its table. Choices for fields gone
      // are left out of what is sent, and that is said for every other table that changed, and for a ruled one whose
      // own field choices were dropped.
      const ruled: string[] = [];
      const dropped: string[] = [];
      for (const id of changed) {
        const was = tables.find((t) => t.id === id);
        const is = now.find((t) => t.id === id);
        if (!was) continue;
        const has = (fieldId: string) => is?.fields.some((f) => f.id === fieldId) ?? false;
        const c = choices[id];
        const ruleGone = c?.open === true && c.records.conditions.some((cond) => !has(cond.fieldId));
        if (ruleGone) ruled.push(was.name);
        if (!ruleGone || Object.keys(c!.fields).some((fieldId) => !has(fieldId))) dropped.push(was.name);
      }
      const said = [...ruled.map(ruleFieldGoneText), ...(dropped.length > 0 ? [fieldsReadText(dropped)] : [])].join(' ');
      // The alert and its Reload are gone: focus goes to the heading, and what was read is said after that.
      heading.current?.focus();
      if (said !== '') setReadAgain((last) => ({ text: said, n: last.n + 1 }));
    } catch (err) {
      // A reader who may no longer design the app is shown what the gate shows them: the page is not there.
      if (codeOf(err) === 'forbidden') {
        setRefused(true);
        return;
      }
      setReloadError(failureMessage(err));
      setFailures((n) => n + 1);
    } finally {
      setReloading(false);
    }
  }

  const hold = holdProps(saving);
  const alert = reloadError ?? failure?.alert ?? null;
  if (refused) return <NotFound what="page" backTo="/apps" backLabel="Back to your apps" takeFocus />;

  return (
    <section className="page role-editor">
      <Link className="back" to={rolesPath(appId)}>Back to roles</Link>
      <h1 ref={heading} tabIndex={-1}>{role ? role.name : 'New role'}</h1>
      <form noValidate onSubmit={(e) => { e.preventDefault(); if (!saving) void submit(); }}>
        <div data-role-name>
          <TextField label="Role name" value={name} error={problems.name} readOnly={saving}
            onChange={(e) => {
              if (out.current) return;
              setName(e.target.value);
              clearReadAgain();
              setPlaced((all) => Object.fromEntries(Object.entries(all).filter(([place]) => place !== 'name')));
            }} />
        </div>
        <p className="hint">{ROLE_HINT}</p>
        {tables.length === 0 ? <p className="hint">{NO_TABLES}</p> : sorted.map((table) => (
          <TablePart key={table.id} table={table} tables={tables} choice={choices[table.id] ?? NEW_CHOICE} hidden={hidden.get(table.id) ?? new Set()}
            problems={problems} reports={reports.filter((r) => r.tableId === table.id)} held={saving} unfolded={unfolded[table.id] === true}
            onFold={() => setUnfolded((now) => ({ ...now, [table.id]: now[table.id] !== true }))} onChange={(next) => changeTable(table.id, next)} />
        ))}
        {/* In the page, above the bar: the bar itself keeps only Save and its one-line status, so it stays small on a phone. */}
        {alert ? (
          // A new element for each failure, so words that repeat the last ones are said again.
          <div key={failures} ref={alertBox} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
              <span>{alert}</span>
              {failure?.overwrite && !reloadError ? <span className="save-over-hint">{SAVE_OVER_HINT}</span> : null}
              {failure?.tryAgain && !reloadError ? <button type="button" {...hold} onClick={() => { if (!saving) void submit(); }}>Try again</button> : null}
              {failure?.overwrite && !reloadError ? <button type="button" {...hold} onClick={() => { if (!saving) void saveOver(); }}>Save over their changes</button> : null}
              {failure?.reload ? <button type="button" {...holdProps(reloading || saving)} onClick={() => void reloadTables()}>Reload</button> : null}
              {failure?.gone === 'role' && !reloadError ? <Link className="button" to={rolesPath(appId)}>Back to roles</Link> : null}
              {failure?.gone === 'place' && !reloadError ? <Link className="button" to="/apps">Back to your apps</Link> : null}
          </div>
        ) : null}
        <div ref={bar} className="design-actions">
          <p role="status" className="list-problem">{saving ? SAVING_ROLE : readAgain.text ? <span key={readAgain.n}>{readAgain.text}</span> : ''}</p>
          <button type="submit" className="primary" {...hold}>Save</button>
        </div>
      </form>
      {leave.prompt}
    </section>
  );
}
