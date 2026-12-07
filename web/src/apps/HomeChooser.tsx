import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef, AppHome, AppReportSummary } from '@shortline/shared';
import { HOME_MESSAGES, REPORT_LIMITS } from '@shortline/shared/reports';
import { designsApp } from '../access';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { useBarPadding } from '../forms/FormEditor';
import { useLeaveGuard } from '../forms/useLeaveGuard';
import { appReportsKey, fetchAppReports } from '../reports/api';
import { holdProps } from '../tables/hold';
import { bringIntoView } from '../tables/SaveAlert';
import { failureMessage, mayGoThroughAgain, notSaved } from '../tables/saveFailure';
import { NotFound } from '../tables/TablePage';
import { MoveButtons, Page } from '../ui';
import { APPS_KEY } from './AppListPage';
import { APPS_UNREAD, SAVED_HOME } from './AppPage';
import { fetchHome, homeKey, saveHome } from './homeApi';

export const LEAVE_HOME = 'Leave this page? The changes to the home page will be lost.';
/** Beside Save while a save is out. */
export const SAVING_HOME = 'Saving the home page...';
export const HOME_HINT = 'The home page shows up to 8 reports, in the order given here.';
/** In `On the home page` while nothing is chosen. */
export const NONE_CHOSEN = 'No reports chosen yet. Tick a report below to show it.';
export const NO_APP_REPORTS = "This app has no reports yet. Make one on a table's page, then choose it here.";
/** After a save answered that the app no longer exists; `Back to your apps` is offered with it. */
export const APP_GONE = "This app no longer exists, so its home page can't be saved.";

const LOADING = 'Loading reports...';
const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
const appPath = (appId: string) => `/apps/${encodeURIComponent(appId)}`;
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, n) => id === b[n]);
/** Said beside Save once a re-read of the app's reports finds chosen ones gone: they leave this page's choice. */
export const goneText = (names: readonly string[]) =>
  names.length === 1 ? `${names[0]} no longer exists, so it was taken off the list.` : `${names.join(', ')} no longer exist, so they were taken off the list.`;
/** Said after a tick adds a report, which joins the chosen list at its end, perhaps out of sight. */
export const addedText = (name: string, place: number, of: number) => `${name} added, place ${place} of ${of}.`;
/** Said after a tick is cleared. */
export const takenOffText = (name: string) => `${name} taken off.`;
/** Said after Move up or Move down. */
export const movedText = (name: string, place: number, of: number) => `${name} moved to position ${place} of ${of}`;

/** `/apps/:appId/home`: the app's reports under their tables, which of them its home page shows, and in what order. */
export function HomeChooser() {
  const { appId = '' } = useParams();
  return <ChooserPage key={appId} appId={appId} />;
}

/** What the page shows until the home list and the app's reports have both come: loading, not found, or a failure. */
function ChooserPage({ appId }: { appId: string }) {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const queryClient = useQueryClient();
  // How many times each list had been read when this page first drew, the reads kept from earlier pages included. A
  // read counts as this visit's only once its data lands after that: a failed read never does.
  const [readBefore] = useState(() => ({
    home: queryClient.getQueryState(homeKey(appId))?.dataUpdateCount ?? 0,
    reports: queryClient.getQueryState(appReportsKey(appId))?.dataUpdateCount ?? 0,
  }));
  const home = useQuery({ queryKey: homeKey(appId), queryFn: () => fetchHome(appId) });
  const reports = useQuery({ queryKey: appReportsKey(appId), queryFn: () => fetchAppReports(appId) });
  // Set by Try again: once the page can be drawn, focus goes to its heading (the button is gone with the failure).
  const [retried, setRetried] = useState(false);
  const appName = apps.data?.find((a) => a.id === appId)?.name ?? null;

  // The starting choice and its version come from reads made for this visit, never from a list kept from an earlier one
  // (it may be older than another person's save). Until both have come, a failed read is shown as a failure, never the
  // kept list. Once drawn the page stays drawn: a later read in the background never takes away what is being chosen.
  // `dataUpdatedAt` is read so the page draws again when a read lands with the same list as before (the same data object).
  const readNow = (key: readonly unknown[], at: number) => (at > 0 ? queryClient.getQueryState(key)?.dataUpdateCount ?? 0 : 0);
  const homeFresh = readNow(homeKey(appId), home.dataUpdatedAt) > readBefore.home;
  const reportsFresh = readNow(appReportsKey(appId), reports.dataUpdatedAt) > readBefore.reports;
  // The choice is drawn, and so can be saved, only once the apps say the reader may design this one.
  const design = designsApp(apps.data, appId);
  // A data count never falls, so once drawn the page stays drawn through a later failed read in the background.
  if (design && home.data && reports.data && homeFresh && reportsFresh) {
    return <Chooser appId={appId} appName={appName} start={home.data} reports={reports.data} focusHeading={retried} />;
  }
  const codes = [codeOf(home.error), codeOf(reports.error)];
  if (codes.includes('not_found')) return <NotFound what="app" backTo="/" backLabel="Back to your apps" />;
  if (apps.data && !design) {
    // An app the reader holds no place in is not there for them; in one they hold a role in, this page is not.
    const held = apps.data.some((a) => a.id === appId);
    // Reached by Try again, whose button it replaces: its heading takes focus.
    return <NotFound what={held ? 'page' : 'app'} backTo="/" backLabel="Back to your apps" takeFocus={retried} />;
  }
  const failed = [apps, home, reports].find((q) => q.isError && codeOf(q.error) !== 'unauthenticated');
  // Still coming, or a session that ended (the sign-in dialog is over the page, and the reads go again once it closes).
  if (!failed) return <p role="status" className="page">{LOADING}</p>;
  const fetching = apps.isFetching || home.isFetching || reports.isFetching;

  /** Reads what failed again; while it is out, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (fetching) return;
    setRetried(true);
    if (apps.isError) void apps.refetch();
    if (home.isError) void home.refetch();
    if (reports.isError) void reports.refetch();
  }

  return (
    <Page title="Home page">
      <p key={failed.errorUpdatedAt} role="alert" className="form-alert">
        {failed === apps ? `${APPS_UNREAD} ${failed.error?.message || UNEXPECTED}` : failed.error?.message || UNEXPECTED}
      </p>
      <button type="button" className="tap" aria-disabled={fetching || undefined} onClick={tryAgain}>Try again</button>
    </Page>
  );
}

/** What the last failed save shows beside Save, and what it offers. */
interface Failure { alert: string; tryAgain: boolean; overwrite: boolean; appGone: boolean }

/**
 * Sorts a failed save. One that may go through if sent again says Not saved and offers Try again; another person's save
 * of the home page offers to save over it; an app that is gone ends the page; any other refusal says the server's words
 * about the list, else about the version, else its own.
 */
function failureOf(err: unknown): Failure {
  const none: Failure = { alert: '', tryAgain: false, overwrite: false, appGone: false };
  if (!(err instanceof ApiFailure) || mayGoThroughAgain(err)) return { ...none, alert: notSaved(failureMessage(err)), tryAgain: true };
  if (err.code === 'not_found') return { ...none, alert: APP_GONE, appGone: true };
  if (err.code === 'conflict') return { ...none, alert: err.message, overwrite: true };
  return { ...none, alert: err.fields?.reportIds ?? err.fields?.version ?? err.message };
}

interface ChooserProps {
  appId: string;
  /** The app's name, once the apps have come. */
  appName: string | null;
  /** The home list as first read. */
  start: AppHome;
  /** The app's reports as last read, in the order the server lists them. */
  reports: AppReportSummary[];
  /** Put focus on the heading once drawn (the page was reached by Try again). */
  focusHeading: boolean;
}

function Chooser({ appId, appName, start, reports, focusHeading }: ChooserProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const limitId = useId();
  const alertTextId = useId();
  const inReports = (list: readonly AppReportSummary[]) => (id: string) => list.some((r) => r.id === id);
  // The chosen reports in order: only reports of the app as last read, so what is shown is what is sent.
  const [chosen, setChosen] = useState(() => start.reportIds.filter(inReports(reports)));
  // What the page opened with; it asks before leaving only while the choice differs from this.
  const [opened] = useState(chosen);
  const [version, setVersion] = useState(start.version);
  // While a save is out the page takes no change: what it shows stays what was sent.
  const [saving, setSaving] = useState(false);
  // Set from the press until the answer, so a second press before the page draws again sends nothing.
  const out = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // Each failed save, so its alert is a new element (said again, even in the same words) and is brought to the person.
  const [failures, setFailures] = useState(0);
  const alertBox = useRef<HTMLDivElement>(null);
  // What the last tick or move did, said in the part's status line; keyed, so the same words are said again.
  const [said, setSaid] = useState({ text: '', n: 0 });
  const say = (text: string) => setSaid((last) => ({ text, n: last.n + 1 }));
  const [focusAfterMove, setFocusAfterMove] = useState<{ id: string; dir: 'up' | 'down'; n: number } | null>(null);
  // Chosen reports a re-read found gone, said beside Save.
  const [gone, setGone] = useState<{ names: string[]; n: number } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const bar = useBarPadding();

  // The app's reports read again: a chosen report that is gone leaves the choice, and the page says so.
  const [seen, setSeen] = useState(reports);
  if (seen !== reports) {
    setSeen(reports);
    const left = chosen.filter((id) => !inReports(reports)(id));
    if (left.length > 0) {
      setChosen(chosen.filter(inReports(reports)));
      const names = left.map((id) => seen.find((r) => r.id === id)?.name ?? '').filter((name) => name !== '');
      if (names.length > 0) setGone((last) => ({ names, n: (last?.n ?? 0) + 1 }));
    }
  }

  // As drawn and as sent: never a report the app's reports as last read do not have.
  const shown = chosen.filter(inReports(reports));
  const appGone = failure?.appGone ?? false;
  const dirty = !sameList(shown, opened.filter(inReports(reports)));
  const leave = useLeaveGuard(dirty && !appGone, LEAVE_HOME);
  const full = shown.length >= REPORT_LIMITS.homeReports;
  const byId = new Map(reports.map((r) => [r.id, r]));

  useEffect(() => {
    if (focusHeading) heading.current?.focus();
  }, []);

  // Focus stays on the button pressed in the moved line's new place, or goes to the other one when that is unavailable.
  useEffect(() => {
    if (!focusAfterMove) return;
    const line = document.querySelector(`.home-chooser [data-chosen="${CSS.escape(focusAfterMove.id)}"]`);
    const wanted = line?.querySelector<HTMLButtonElement>(`button[data-move="${focusAfterMove.dir}"]`);
    const other = line?.querySelector<HTMLButtonElement>(`button[data-move="${focusAfterMove.dir === 'up' ? 'down' : 'up'}"]`);
    (wanted && !wanted.disabled ? wanted : other)?.focus();
  }, [focusAfterMove]);

  // After a failed save: its alert in the bar beside Save. While a dialog is over the page (a session that ended) the
  // dialog keeps focus; once it has gone, focus comes to the alert if it was left on the page body.
  useEffect(() => {
    if (failures === 0) return;
    const blocked = () => document.querySelector('[aria-modal="true"]') !== null || document.querySelector('.home-chooser')?.closest('[inert]') != null;
    if (!blocked()) {
      if (alertBox.current) bringIntoView(alertBox.current);
      return;
    }
    const watch = new MutationObserver(() => {
      if (blocked()) return;
      watch.disconnect();
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (alertBox.current) bringIntoView(alertBox.current);
    });
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
    return () => watch.disconnect();
  }, [failures]);

  /** Ticking adds a report last; unticking takes it off. Nothing while a save is out, or past the most a home page shows. */
  function show(id: string, on: boolean) {
    if (out.current) return;
    if (on ? shown.includes(id) || full : !shown.includes(id)) return;
    const next = on ? [...shown, id] : shown.filter((c) => c !== id);
    setChosen(next);
    const name = byId.get(id)?.name ?? '';
    say(on ? addedText(name, next.length, next.length) : takenOffText(name));
  }

  function move(index: number, dir: 'up' | 'down') {
    if (out.current) return;
    const to = dir === 'up' ? index - 1 : index + 1;
    if (to < 0 || to >= shown.length) return;
    const order = shown.slice();
    [order[index], order[to]] = [order[to]!, order[index]!];
    const id = shown[index]!;
    setChosen(order);
    say(movedText(byId.get(id)?.name ?? '', to + 1, order.length));
    setFocusAfterMove((last) => ({ id, dir, n: (last?.n ?? 0) + 1 }));
  }

  function failed(next: Failure) {
    setFailure(next);
    setFailures((n) => n + 1);
    setSaving(false);
  }

  /**
   * Saves the choice as shown, over `overVersion` (the version just read) or the version the page was read at. While it
   * is out every control is held and keeps focus, and the last failure's alert stays with its buttons held until the
   * answer replaces it.
   */
  async function submit(overVersion?: number) {
    if (out.current || appGone) return;
    out.current = true;
    setSaving(true);
    setGone(null);
    try {
      const saved = await saveHome(appId, { reportIds: shown, version: overVersion ?? version });
      queryClient.setQueryData(homeKey(appId), saved);
      leave.allowLeave();
      navigate(appPath(appId), { state: SAVED_HOME });
    } catch (err) {
      const next = failureOf(err);
      failed(next);
      // A report deleted meanwhile, or another person's save: the app's reports are read again, and one that is gone
      // leaves the page, so the next Save sends the rest.
      if (!next.tryAgain && !next.appGone) void queryClient.invalidateQueries({ queryKey: appReportsKey(appId) });
    } finally {
      out.current = false;
    }
  }

  /** Reads the home list as now saved and sends the same choice over its version. */
  async function saveOver() {
    if (out.current || appGone) return;
    out.current = true;
    setSaving(true);
    let now: AppHome;
    try {
      now = await queryClient.fetchQuery({ queryKey: homeKey(appId), queryFn: () => fetchHome(appId), staleTime: 0 });
    } catch (err) {
      const next = failureOf(err);
      // A read that may go through if asked again is offered again as it was asked for.
      failed(next.tryAgain ? { ...next, tryAgain: false, overwrite: true } : next);
      out.current = false;
      return;
    }
    out.current = false;
    setVersion(now.version);
    await submit(now.version);
  }

  const hold = holdProps(saving);
  // The reports of each table together, the tables in the order their first report comes.
  const byTable = new Map<string, { name: string; reports: AppReportSummary[] }>();
  for (const report of reports) {
    const entry = byTable.get(report.tableId) ?? { name: report.tableName, reports: [] };
    entry.reports.push(report);
    byTable.set(report.tableId, entry);
  }
  const status = saving ? SAVING_HOME : gone ? <span key={gone.n}>{goneText(gone.names)}</span> : '';

  return (
    <section className="page home-chooser">
      <Link className="back" to={appPath(appId)}>{appName ? `Back to ${appName}` : 'Back to the app'}</Link>
      <h1 ref={heading} tabIndex={-1}>Choose reports</h1>
      {reports.length === 0 ? <p className="hint">{NO_APP_REPORTS}</p> : (
        <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <p className="hint">{HOME_HINT}</p>
          <fieldset className="design-part">
            <legend>On the home page</legend>
            <p role="status" className="sr-only">{said.text ? <span key={said.n}>{said.text}</span> : null}</p>
            {shown.length === 0 ? <p className="hint">{NONE_CHOSEN}</p> : (
              <ol className="design-lines">
                {shown.map((id, n) => {
                  const report = byId.get(id)!;
                  return (
                    <li key={id} data-chosen={id}>
                      <div role="group" className="home-line" aria-label={`${report.name}, place ${n + 1} of ${shown.length}`}>
                        <span className="home-line-name">
                          {report.name}
                          <span className="home-line-table">{report.tableName}</span>
                        </span>
                        <MoveButtons first={n === 0} last={n === shown.length - 1} held={saving} onMove={(dir) => move(n, dir)} />
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {/* Says why the ticks not set take nothing more; there, empty, before it has anything to say. */}
            <p id={limitId} role="status" className="hint">{full ? HOME_MESSAGES.tooMany : ''}</p>
          </fieldset>
          {[...byTable].map(([tableId, table]) => (
            <fieldset key={tableId} className="design-part">
              <legend>{table.name}</legend>
              <ul className="design-lines">
                {table.reports.map((report) => {
                  const on = shown.includes(report.id);
                  const unavailable = !on && full;
                  return (
                    <li key={report.id}>
                      <fieldset className="design-line home-tick">
                        <legend>{report.name}</legend>
                        <label className="check">
                          <input type="checkbox" checked={on} {...holdProps(saving || unavailable)}
                            aria-describedby={unavailable ? limitId : undefined}
                            onChange={(e) => { if (!saving && !unavailable) show(report.id, e.target.checked); }} />
                          Show on home page
                        </label>
                      </fieldset>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          ))}
          <div ref={bar} className="design-actions">
            {failure ? (
              <div key={failures} ref={alertBox} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
                <span id={alertTextId}>{failure.alert}</span>
                {failure.tryAgain ? <button type="button" {...hold} onClick={() => { if (!saving) void submit(); }}>Try again</button> : null}
                {failure.overwrite ? <button type="button" {...hold} onClick={() => { if (!saving) void saveOver(); }}>Save over their changes</button> : null}
                {failure.appGone ? <Link className="button" to="/">Back to your apps</Link> : null}
              </div>
            ) : null}
            <p role="status" className="list-problem">{status}</p>
            {/* Unavailable once the app is gone, described by the alert that says why. */}
            <button type="submit" className="primary" disabled={appGone} aria-describedby={appGone ? alertTextId : undefined} {...hold}>Save</button>
          </div>
        </form>
      )}
      {leave.prompt}
    </section>
  );
}
