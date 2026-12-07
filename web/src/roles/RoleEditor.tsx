import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { AppDef, AppReportSummary, FieldDef, FieldRule, Filter, RoleBody, RoleDef, RoleInput, TableDef, TableRule } from '@shortline/shared';
import { isCalculatedFieldType } from '@shortline/shared/formula';
import { ROLE_MESSAGES, checkRole, fillsOf, hiddenBy, ruleFields } from '@shortline/shared/roles';
import { designsApp } from '../access';
import { api, ApiFailure } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { APPS_KEY } from '../apps/AppListPage';
import { APPS_UNREAD } from '../apps/AppPage';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { AppScope } from '../people/api';
import { appReportsKey, fetchAppReports } from '../reports/api';
import { FilterBuilder } from '../reports/FilterBuilder';
import { holdProps } from '../tables/hold';
import { bringIntoView } from '../tables/SaveAlert';
import { failureMessage, listNames, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { fetchAppTables, tablesKey } from '../tables/useRecords';
import { Page, TextField } from '../ui';
import { createRole, fetchRole, refreshRoles, roleKey, updateRole } from './api';
import { SAVED_ROLE, rolesPath } from './RolesPage';

export const LEAVE_ROLE = 'Leave this page? The changes to this role will be lost.';
/** Beside Save while a save is out. */
export const SAVING_ROLE = 'Saving the role...';
export const ROLE_HINT = 'A table that is not ticked can\'t be opened by people with this role. A field added later is shown to them until it is hidden here.';
/** Beside `Delete records` when it is ticked and the role hides a field of the table. */
export const DELETE_HINT = 'Deleting a record deletes all of it, with any fields and files this role hides.';
export const RULE_NONE = 'No conditions: every record of this table.';
export const NO_TABLES = 'This app has no tables yet. Make a table first, then say what this role may do with it.';
/** After another person's save, beside `Save over their changes`: what pressing it keeps and what it replaces. */
export const SAVE_OVER_HINT = 'Save over their changes keeps what you chose here and replaces what they saved.';

export const alsoHiddenText = (names: readonly string[]) =>
  `Also hidden, because they read a hidden field or a table this role can't open: ${names.join(', ')}.`;
export const namedByNumberText = (field: string) =>
  `This role hides ${field}, which names this table's records, so its people see them as Record 12, Record 13 and so on.`;
export const reportsLostText = (names: readonly string[]) =>
  `People with this role will not see these reports, which use a hidden field: ${names.join(', ')}.`;
export const fillsText = (name: string) => `A new record is given its maker in ${name} when they set no one.`;
/** A save of a role that is no longer there (deleted while the page was open); the way back to the roles comes with it. */
export const ROLE_GONE = 'Not saved. This role was deleted while you were changing it. Your choices are still here: copy what you need, then go back to the roles.';
/** Over Save when the server finds fields of these tables gone (deleted while the page was open); Reload comes with it. */
export const fieldsChangedText = (tables: readonly string[]) =>
  `The fields of ${listNames(tables)} have changed since this page was opened. Reload to carry on; your choices are kept.`;
/** Said once Reload has read the tables again after `fieldsChangedText`. */
export const fieldsReadText = (tables: readonly string[]) =>
  `The fields of ${listNames(tables)} were read again. Choices for fields no longer there are left out.`;

const LOADING = 'Loading role...';
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** A problem's place in a role: a table's rights, fields or rule, and the field or condition within. */
const PLACE = /^tables\.(.+?)\.(rights|fields|records)(?:\.(.+))?$/;
const byPosition = (a: FieldDef, b: FieldDef) => a.position - b.position;
const byName = (a: TableDef, b: TableDef) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1);

/**
 * One table's choices as the page holds them. What is chosen stays while the table is unticked, so ticking it again
 * restores it. `fields` holds only the role's own read-only and hidden choices; a rule with no conditions is none.
 */
interface Choice { open: boolean; add: boolean; change: boolean; delete: boolean; export: boolean; fields: Record<string, FieldRule>; records: Filter }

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
  if (!opened && role.data && fresh(0, role.dataUpdatedAt)) setOpened(role.data);
  if (opened) return <AppPart appId={opened.appId} role={opened} retried={retried} />;
  // A role of an app the reader may not design is answered forbidden; one that is not there, not found: neither is there.
  const code = codeOf(role.error);
  if (code === 'not_found' || code === 'forbidden') return <NotFound what="page" backTo="/" backLabel="Back to your apps" takeFocus={retried} />;
  if (!role.isError || isSessionEnded(role.error)) return <p role="status" className="page">{LOADING}</p>;
  return <ReadFailure message={failureMessage(role.error)} at={role.errorUpdatedAt} fetching={role.isFetching} onRetry={() => { setRetried(true); void role.refetch(); }} />;
}

/** The app's side of the editor: whether the reader designs it, its tables and its reports, before anything is drawn. */
function AppPart({ appId, role, retried: retriedRole = false }: { appId: string; role: RoleDef | null; retried?: boolean }) {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const tables = useQuery({ queryKey: tablesKey(appId), queryFn: () => fetchAppTables(appId) });
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId) });
  const fresh = useReadBefore([tablesKey(appId), appReportsKey(appId)]);
  const [retried, setRetried] = useState(retriedRole);
  // Once drawn the editor stays drawn: a later read in the background, failed or not, never takes away what is chosen.
  const [drawn, setDrawn] = useState(false);
  const design = designsApp(apps.data, appId);
  const ready = design && tables.data && reports.data && fresh(0, tables.dataUpdatedAt) && fresh(1, reports.dataUpdatedAt);
  if (!drawn && ready) setDrawn(true);
  if ((drawn || ready) && tables.data && reports.data) {
    const reload = async () => {
      const [t, r] = await Promise.all([tables.refetch(), reports.refetch()]);
      if (t.error) throw t.error;
      if (r.error) throw r.error;
    };
    return (
      <AppScope.Provider value={appId}>
        <Editor appId={appId} role={role} tables={tables.data} reports={reports.data} focusHeading={retried} reload={reload} />
      </AppScope.Provider>
    );
  }
  if ([codeOf(tables.error), codeOf(reports.error)].includes('not_found')) return <NotFound what="app" backTo="/" backLabel="Back to your apps" />;
  if (apps.data && !design) {
    const held = apps.data.some((a) => a.id === appId);
    return <NotFound what={held ? 'page' : 'app'} backTo="/" backLabel="Back to your apps" takeFocus={retried} />;
  }
  const failed = [apps, tables, reports].find((q) => q.isError && !isSessionEnded(q.error));
  if (!failed) return <p role="status" className="page">{LOADING}</p>;
  const fetching = apps.isFetching || tables.isFetching || reports.isFetching;
  return (
    <ReadFailure message={failed === apps ? `${APPS_UNREAD} ${failureMessage(failed.error)}` : failureMessage(failed.error)} at={failed.errorUpdatedAt} fetching={fetching}
      onRetry={() => {
        setRetried(true);
        for (const q of [apps, tables, reports]) if (q.isError) void q.refetch();
      }} />
  );
}

/** What the last failed save shows in the bar beside Save, and what it offers. */
interface Failure {
  alert: string | null; tryAgain: boolean; overwrite: boolean; reload: boolean;
  /** The role is no longer there: the way back is offered, and nothing that cannot work. */
  gone: boolean;
  /** Ids of the tables whose fields the server found changed, said again once Reload has read them. */
  changed: string[];
}

const NO_FAILURE: Failure = { alert: null, tryAgain: false, overwrite: false, reload: false, gone: false, changed: [] };
const ROLE_GONE_FAILURE: Failure = { ...NO_FAILURE, alert: ROLE_GONE, gone: true };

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
  if (err.code === 'conflict') {
    if (err.message === ROLE_MESSAGES.changed) return { failure: { ...none, alert: err.message, overwrite: true }, places: {} };
    return { failure: none, places: { name: err.message } };
  }
  if (err.code === 'invalid') {
    const places: Record<string, string> = {};
    const others: string[] = [];
    const changed: string[] = [];
    for (const [place, message] of Object.entries(err.fields ?? {})) {
      const m = PLACE.exec(place);
      const table = m ? tables.find((t) => t.id === m[1]) : undefined;
      if (m && table && m[2] === 'fields' && m[3] === undefined) {
        if (!changed.includes(table.id)) changed.push(table.id);
      } else if (hasPlace(place)) places[place] = message;
      else if (!others.includes(message)) others.push(message);
    }
    const names = changed.map((id) => tables.find((t) => t.id === id)!.name);
    if (changed.length > 0) others.unshift(fieldsChangedText(names));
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
  /** Reads the app's tables and reports again. */
  reload(): Promise<void>;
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
  const bar = useBarPadding();

  const body = bodyOf(choices, tables);
  const input: RoleInput = { name, ...body };
  const hidden = hiddenBy(body, tables);
  const own = checked ? problemsOf(body, tables) : {};
  const problems = { ...placed, ...own };
  const leave = useLeaveGuard(!sameInput(input, opened), LEAVE_ROLE);
  const sorted = [...tables].sort(byName);

  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, []);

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

  function changeTable(tableId: string, next: Choice) {
    if (out.current) return;
    setChoices((all) => ({ ...all, [tableId]: next }));
    setPlaced((all) => Object.fromEntries(Object.entries(all).filter(([place]) => !place.startsWith(`tables.${tableId}.`))));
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
    if (Object.keys(problemsOf(body, tables)).length > 0) {
      setPlaced({});
      setFailure(null);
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
    out.current = true;
    setSaving(true);
    let now: RoleDef;
    try {
      now = await queryClient.fetchQuery({ queryKey: roleKey(role.id), queryFn: () => fetchRole(role.id), staleTime: 0 });
    } catch (err) {
      // A read that may go through if asked again is offered again as it was asked for; a role that is gone, or one the
      // reader may no longer design, offers nothing that cannot work.
      if (mayGoThroughAgain(err)) failed({ ...NO_FAILURE, alert: notSaved(failureMessage(err)), overwrite: true });
      else if (err instanceof ApiFailure && err.code === 'not_found') failed(ROLE_GONE_FAILURE);
      else failed({ ...NO_FAILURE, alert: notSaved(failureMessage(err)) });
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
            failed(ROLE_GONE_FAILURE);
            return;
          }
          throw err;
        }
      }
      await reload();
      setFailure(null);
      const names = changed.flatMap((id) => tables.filter((t) => t.id === id).map((t) => t.name));
      if (names.length > 0) setReadAgain((last) => ({ text: fieldsReadText(names), n: last.n + 1 }));
    } catch (err) {
      setReloadError(failureMessage(err));
      setFailures((n) => n + 1);
    } finally {
      setReloading(false);
    }
  }

  const hold = holdProps(saving);
  const alert = reloadError ?? failure?.alert ?? null;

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
              setPlaced((all) => Object.fromEntries(Object.entries(all).filter(([place]) => place !== 'name')));
            }} />
        </div>
        <p className="hint">{ROLE_HINT}</p>
        {tables.length === 0 ? <p className="hint">{NO_TABLES}</p> : sorted.map((table) => (
          <TablePart key={table.id} table={table} tables={tables} choice={choices[table.id] ?? NEW_CHOICE} hidden={hidden.get(table.id) ?? new Set()}
            problems={problems} reports={reports.filter((r) => r.tableId === table.id)} held={saving} onChange={(next) => changeTable(table.id, next)} />
        ))}
        <div ref={bar} className="design-actions">
          {alert ? (
            // A new element for each failure, so words that repeat the last ones are said again.
            <div key={failures} ref={alertBox} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
              <span>{alert}</span>
              {failure?.overwrite && !reloadError ? <span className="save-over-hint">{SAVE_OVER_HINT}</span> : null}
              {failure?.tryAgain && !reloadError ? <button type="button" {...hold} onClick={() => { if (!saving) void submit(); }}>Try again</button> : null}
              {failure?.overwrite && !reloadError ? <button type="button" {...hold} onClick={() => { if (!saving) void saveOver(); }}>Save over their changes</button> : null}
              {failure?.reload ? <button type="button" {...holdProps(reloading || saving)} onClick={() => void reloadTables()}>Reload</button> : null}
              {failure?.gone && !reloadError ? <Link className="button" to={rolesPath(appId)}>Back to roles</Link> : null}
            </div>
          ) : null}
          <p role="status" className="list-problem">{saving ? SAVING_ROLE : readAgain.text ? <span key={readAgain.n}>{readAgain.text}</span> : ''}</p>
          <button type="submit" className="primary" {...hold}>Save</button>
        </div>
      </form>
      {leave.prompt}
    </section>
  );
}

interface TablePartProps {
  table: TableDef;
  /** Every table of the app, for what lookups and rollups read. */
  tables: readonly TableDef[];
  choice: Choice;
  /** The table's fields the role's people do not receive, by its own choice or following from it. */
  hidden: ReadonlySet<string>;
  /** Every problem of the role, by place. */
  problems: Record<string, string>;
  /** The table's reports. */
  reports: AppReportSummary[];
  held: boolean;
  onChange(next: Choice): void;
}

const RIGHTS = [['add', 'Add records'], ['change', 'Change records'], ['delete', 'Delete records'], ['export', 'Export and print']] as const;

/** One table's part: whether the role opens it, and when it does, what its people may do, each field, and which records. */
function TablePart({ table, tables, choice, hidden, problems, reports, held, onChange }: TablePartProps) {
  const id = useId();
  const at = `tables.${table.id}`;
  const hold = holdProps(held);
  const take = (next: Partial<Choice>) => { if (!held) onChange({ ...choice, ...next }); };
  const fields = [...table.fields].sort(byPosition);
  const ruleIds = new Set(ruleFields(table).map((f) => f.id));
  const alsoHidden = fields.filter((f) => hidden.has(f.id) && choice.fields[f.id] !== 'hidden');
  const label = table.labelFieldId !== null ? fields.find((f) => f.id === table.labelFieldId) : undefined;
  const lost = reports.filter((r) => r.uses.some((f) => hidden.has(f)) || (r.kind === 'list' && r.columns.length > 0 && r.columns.every((f) => hidden.has(f))));
  // A field the role hides is not one its people see filled: the rule can't use it, and says so at Save.
  const fills = fillsOf(choice.records, table).flatMap((fieldId) => fields.filter((f) => f.id === fieldId && !hidden.has(f.id)).map((f) => f.name));
  const byId = new Map(tables.map((t) => [t.id, t]));
  const ruleProblems: Record<string, string> = {};
  for (const [place, message] of Object.entries(problems)) {
    if (place === `${at}.records`) ruleProblems.filter = message;
    else if (place.startsWith(`${at}.records.`)) ruleProblems[`filter.${place.slice(`${at}.records.`.length)}`] = message;
  }
  const rightsProblem = problems[`${at}.rights`];
  const fieldsProblem = problems[`${at}.fields`];
  const alsoId = `${id}-also`;
  const deleteHint = choice.delete && hidden.size > 0;

  return (
    <fieldset className="design-part role-table" data-table={table.id}>
      <legend>{table.name}</legend>
      <label className="check role-open">
        <input type="checkbox" checked={choice.open} {...hold} onChange={(e) => take({ open: e.target.checked })} />
        Can open this table
      </label>
      {choice.open ? (
        <>
          <fieldset className="role-rights" data-part="rights" aria-describedby={rightsProblem ? `${id}-rights` : undefined}>
            <legend>What people may do</legend>
            {RIGHTS.map(([key, text]) => (
              <div key={key}>
                <label className="check">
                  <input type="checkbox" checked={choice[key]} {...hold} aria-describedby={key === 'delete' && deleteHint ? `${id}-delete` : undefined}
                    onChange={(e) => take({ [key]: e.target.checked })} />
                  {text}
                </label>
                {key === 'delete' && deleteHint ? <p id={`${id}-delete`} className="hint role-delete-hint">{DELETE_HINT}</p> : null}
              </div>
            ))}
            {rightsProblem ? <p id={`${id}-rights`} className="field-error">{rightsProblem}</p> : null}
          </fieldset>
          <h3 id={`${id}-fields`} className="role-caption">Fields</h3>
          <ul className="role-fields" data-part="fields" aria-labelledby={`${id}-fields`} aria-describedby={fieldsProblem ? `${id}-fields-problem` : undefined}>
            {fields.map((field) => {
              const ownRule = choice.fields[field.id];
              const calculated = isCalculatedFieldType(field.type);
              const follows = hidden.has(field.id) && ownRule !== 'hidden';
              const value = follows ? 'hidden' : ownRule === 'hidden' ? 'hidden' : ownRule === 'readOnly' && !calculated ? 'readOnly' : 'shown';
              const problem = problems[`${at}.fields.${field.id}`];
              const selectId = `${id}-field-${field.id}`;
              const described = [problem ? `${selectId}-problem` : null, follows ? alsoId : null].filter(Boolean).join(' ');
              return (
                <li key={field.id} data-field={field.id} className="role-field">
                  <label htmlFor={selectId}>{field.name}</label>
                  <select id={selectId} value={value} {...holdProps(held || follows)} aria-invalid={problem ? true : undefined}
                    aria-describedby={described || undefined}
                    onChange={(e) => {
                      if (held || follows) return;
                      const rest = Object.fromEntries(Object.entries(choice.fields).filter(([fid]) => fid !== field.id));
                      const next = e.target.value;
                      take({ fields: next === 'readOnly' || next === 'hidden' ? { ...rest, [field.id]: next } : rest });
                    }}>
                    <option value="shown">Shown</option>
                    {calculated ? null : <option value="readOnly">Read-only</option>}
                    <option value="hidden">Hidden</option>
                  </select>
                  {problem ? <p id={`${selectId}-problem`} className="field-error">{problem}</p> : null}
                </li>
              );
            })}
          </ul>
          {fieldsProblem ? <p id={`${id}-fields-problem`} className="field-error">{fieldsProblem}</p> : null}
          {alsoHidden.length > 0 ? <p id={alsoId} className="hint">{alsoHiddenText(alsoHidden.map((f) => f.name))}</p> : null}
          {label && hidden.has(label.id) ? <p className="hint">{namedByNumberText(label.name)}</p> : null}
          {lost.length > 0 ? <p className="hint">{reportsLostText(lost.map((r) => r.name))}</p> : null}
          <div data-part="rule">
            <FilterBuilder table={table} tables={byId} filter={choice.records} problems={ruleProblems} held={held}
              onChange={(records) => take({ records })} legend="Which records" emptyHint={RULE_NONE}
              offer={(f) => ruleIds.has(f.id) && !hidden.has(f.id)} />
            {fills.map((fieldName) => <p key={fieldName} className="hint">{fillsText(fieldName)}</p>)}
          </div>
        </>
      ) : null}
    </fieldset>
  );
}
