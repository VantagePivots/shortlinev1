import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutomationSummary } from '@tabulary/shared';
import { RUN_MESSAGES } from '@tabulary/shared/automations';
import { ApiFailure } from '../api/client';
import { ConfirmDialog } from '../tables/Dialogs';
import { failureMessage, notSaved } from '../tables/saveFailure';
import { holdProps } from '../tables/hold';
import { MoveButtons } from '../ui';
import {
  automationsKey, deleteAutomation, editAutomationPage, fetchAutomations, forgetAutomation, newAutomationPage, orderAutomations, refreshAutomations,
  runLogPage,
} from './api';

const LOADING = 'Loading automations...';
/** Said before the failure when the list shown is the one read before. */
export const AUTOMATIONS_STALE = "The automations couldn't be read again, so this list may be out of date.";
export const NO_AUTOMATIONS = 'No automations yet.';
/** After a move refused because the app's automations are no longer the ones the list showed (`ids`). */
export const MOVE_LIST_CHANGED = 'The automations changed since this list was read, so it has been read again. Try the move again.';
/** On a line whose automation was turned off after failing, or whose last runs failed: to the run log, at its failed runs. */
export const SEE_FAILED = 'See what failed';

/** The navigation state of arriving from the designer's Save: the Build page's Automations heading then takes focus, once. */
export const SAVED_AUTOMATION: { readonly savedAutomation: true } = { savedAutomation: true };
export const arrivedFromAutomation = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { savedAutomation?: unknown }).savedAutomation === true;
/** Said on arriving from the designer when a save whose answer was lost turned out to have gone through. */
export const SAVED_FIRST_TIME = 'The automation was saved the first time you pressed Save, though the answer did not come back. It was saved once.';
const arrivedSavedFirstTime = (state: unknown): boolean =>
  arrivedFromAutomation(state) && (state as { firstTime?: unknown }).firstTime === true;

/** Whether an automation is on, off, or turned off after failing, and how many of its last runs failed. */
export function stateText(a: AutomationSummary): string {
  if (a.offReason === 'failures') return RUN_MESSAGES.turnedOff;
  if (!a.enabled) return 'Off';
  if (a.failedInARow === 0) return 'On';
  return a.failedInARow === 1 ? 'On. Its last run failed.' : `On. Its last ${a.failedInARow} runs failed.`;
}

export const automationDeleteQuestion = (name: string) => `Delete "${name}" and its run log? Runs waiting to run will not run. This can't be undone.`;
export const movedText = (name: string, place: number, of: number) => `${name} moved to position ${place} of ${of}`;

const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** What a failed move says: a list the server no longer has is named as such; any other failure in its own words. */
const moveFailureText = (err: unknown) =>
  notSaved(err instanceof ApiFailure && err.code === 'invalid' && err.fields?.ids !== undefined ? MOVE_LIST_CHANGED : failureMessage(err));

/**
 * An app's automations in its order, each with its table and whether it is on, to move, change or delete; then the ways to
 * a new one and to the run log. Drawn only for someone who may design the app: a list the server refuses (or does not
 * find) draws nothing. `arrived`: the page was reached from the designer's Save, so the heading takes focus once the list
 * is drawn. `landing`: where focus goes when the section goes away while focus is in it (the reader's rights were taken away).
 */
export function AutomationsSection({ appId, arrived, landing }: { appId: string; arrived: boolean; landing?: RefObject<HTMLElement | null> }) {
  const queryClient = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useQuery({ queryKey: automationsKey(appId), queryFn: () => fetchAutomations(appId) });
  const [deleting, setDeleting] = useState<AutomationSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [refocus, setRefocus] = useState(0);
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  // Set by Try again: once the list it asked for has come, its button is gone and focus goes to the heading.
  const focusOnList = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const fetching = list.isFetching;
  // Taken when first drawn, so the page clearing its navigation state does not take it away before the list comes.
  const [wantsFocus, setWantsFocus] = useState(arrived);
  // A save whose answer was lost that had gone through: said once the list is drawn, in a line drawn empty first.
  const location = useLocation();
  const [firstTime] = useState(() => arrivedSavedFirstTime(location.state));
  const [savedNote, setSavedNote] = useState('');
  // A move on its way: every move button is held and a press does nothing until it is answered.
  const moving = useRef(false);
  const [held, setHeld] = useState(false);
  const [moved, setMoved] = useState('');
  // A failed move's alert. It stays through the list read again for it (`readFrom`: how many times the list had been read
  // when it failed; `shownWith`: the read it is shown over), and goes once the list changes after that.
  const [moveFailure, setMoveFailure] = useState<{ message: string; n: number; readFrom: number; shownWith: number | null } | null>(null);
  const reads = queryClient.getQueryState(automationsKey(appId))?.dataUpdateCount ?? 0;
  if (moveFailure && moveFailure.shownWith === null && reads !== moveFailure.readFrom) setMoveFailure({ ...moveFailure, shownWith: reads });
  if (moveFailure && moveFailure.shownWith !== null && reads !== moveFailure.shownWith) setMoveFailure(null);
  const sectionBox = useRef<HTMLElement>(null);
  const focusIn = useRef(false);
  const [focusAfterMove, setFocusAfterMove] = useState<{ id: string; dir: 'up' | 'down'; n: number } | null>(null);
  // A refused move's automation and how many times the list had been read when it was refused: if the list read again for
  // it no longer holds it, its buttons have gone from under focus, and focus goes to the heading.
  const refusedMove = useRef<{ id: string; readFrom: number } | null>(null);

  const shown = list.data !== undefined;

  // The section is taken away (it draws nothing, or its page stops drawing it) with focus in it: once it has gone, focus goes
  // to `landing` rather than being left on the page body.
  // `focusIn` is set while focus is in the section; it is cleared only when focus moves to something else, so a removal (which
  // may or may not blur first) leaves it set.
  useLayoutEffect(() => {
    const box = sectionBox.current;
    return () => {
      if (!box || !focusIn.current) return;
      queueMicrotask(() => {
        const active = document.activeElement;
        if (box.isConnected || !(active === null || active === document.body)) return;
        focusIn.current = false;
        landing?.current?.focus();
      });
    };
  });
  useEffect(() => {
    if (!wantsFocus || !shown) return;
    setWantsFocus(false);
    heading.current?.focus();
  }, [wantsFocus, shown]);
  useEffect(() => {
    if (firstTime && shown) setSavedNote(SAVED_FIRST_TIME);
  }, [firstTime, shown]);

  // The deleted automation's buttons are gone, so focus goes to the section's heading once the dialog has closed.
  useEffect(() => {
    if (refocus > 0) heading.current?.focus();
  }, [refocus]);

  // Focus stays on the button pressed, in the moved line's new place, or goes to the other one when that is unavailable.
  useEffect(() => {
    if (!focusAfterMove) return;
    const line = document.getElementById(headingId)?.closest('section')
      ?.querySelector(`[data-automation="${CSS.escape(focusAfterMove.id)}"]`);
    const wanted = line?.querySelector<HTMLButtonElement>(`button[data-move="${focusAfterMove.dir}"]`);
    const other = line?.querySelector<HTMLButtonElement>(`button[data-move="${focusAfterMove.dir === 'up' ? 'down' : 'up'}"]`);
    (wanted && !wanted.disabled ? wanted : other)?.focus();
  }, [focusAfterMove, headingId]);

  useEffect(() => {
    const refused = refusedMove.current;
    if (!refused || !list.data || reads === refused.readFrom) return;
    refusedMove.current = null;
    if (list.data.some((a) => a.id === refused.id)) return;
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  });

  // Only when the retry worked and focus is still where the press left it (the button, or the page once the button has
  // gone): a failure again keeps focus on Try again, and a person who has moved on keeps their place.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusOnList.current && list.data && !list.isError && stayed) heading.current?.focus();
    focusOnList.current = false;
  });

  const remove = useMutation({
    mutationFn: async (automation: AutomationSummary) => {
      try {
        await deleteAutomation(automation.id);
      } catch (err) {
        // Someone else deleted it first: it is gone, which is what was asked.
        if (codeOf(err) !== 'not_found') throw err;
      }
    },
    onSuccess: async (_answer, automation) => {
      forgetAutomation(queryClient, appId, automation.id);
      setMoveFailure(null);
      await refreshAutomations(queryClient, appId);
      setDeleting(null);
      setRefocus((n) => n + 1);
    },
    onError: (err) => setDeleteError(failureMessage(err)),
  });

  function confirm() {
    if (!deleting || remove.isPending) return;
    setDeleteError(null);
    remove.mutate(deleting);
  }

  /** Asks for the list again; while it is asked for, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !list.error) return;
    focusOnList.current = true;
    setRetrying({ error: list.error, at: list.errorUpdatedAt });
    void list.refetch();
  }

  /** Sends the list with one automation moved a place; the list changes only once the server has taken the new order. */
  async function move(index: number, dir: 'up' | 'down') {
    const now = list.data;
    if (moving.current || !now) return;
    const to = dir === 'up' ? index - 1 : index + 1;
    if (to < 0 || to >= now.length) return;
    const ids = now.map((a) => a.id);
    [ids[index], ids[to]] = [ids[to]!, ids[index]!];
    const automation = now[index]!;
    moving.current = true;
    setHeld(true);
    try {
      const answer = await orderAutomations(appId, ids);
      queryClient.setQueryData(automationsKey(appId), answer);
      setMoveFailure(null);
      refusedMove.current = null;
      const place = answer.findIndex((a) => a.id === automation.id);
      setMoved(movedText(automation.name, place + 1, answer.length));
      setFocusAfterMove((last) => ({ id: automation.id, dir, n: (last?.n ?? 0) + 1 }));
    } catch (err) {
      // The order shown is always the server's: whatever the failure (refused, or an answer that never came and may have
      // been applied), the list is read again. It stays drawn until the new one comes.
      const readFrom = queryClient.getQueryState(automationsKey(appId))?.dataUpdateCount ?? 0;
      setMoveFailure((last) => ({ message: moveFailureText(err), n: (last?.n ?? 0) + 1, readFrom, shownWith: null }));
      refusedMove.current = { id: automation.id, readFrom };
      void queryClient.invalidateQueries({ queryKey: automationsKey(appId) });
    } finally {
      moving.current = false;
      setHeld(false);
    }
  }

  const rerunning = retrying !== null && fetching;
  // The last read failed: said whether or not a list is shown. A list already shown stays beneath, said to be out of date.
  const failure = rerunning ? retrying : list.isError ? { error: list.error, at: list.errorUpdatedAt } : null;
  // Nothing until the list has come, and nothing for a person the server says may not design the app.
  const refused = failure !== null && ['forbidden', 'not_found'].includes(codeOf(failure.error) ?? '');
  if (refused || (!list.data && !failure)) return null;
  const automations = list.data;

  return (
    <section ref={sectionBox} className="build-box forms-section automations-section" aria-labelledby={headingId} onFocus={() => { focusIn.current = true; }}
      onBlur={(e) => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) focusIn.current = false; }}>
      <div className="build-head">
        <h2 id={headingId} ref={heading} tabIndex={-1}>Automations</h2>
        {automations ? (
          <div className="build-actions">
            <Link className="button" to={newAutomationPage(appId)}>New automation</Link>
            <Link className="button" to={runLogPage(appId)}>Run log</Link>
          </div>
        ) : null}
      </div>
      <p role="status" className="hint">{rerunning ? LOADING : ''}</p>
      <p role="status" className="sr-only">{moved}</p>
      {firstTime ? <p role="status" className="hint">{savedNote}</p> : null}
      {failure ? (
        <>
          <p key={failure.at} role="alert" className="hint">{automations ? `${AUTOMATIONS_STALE} ${failure.error.message}` : failure.error.message}</p>
          <button ref={retryButton} type="button" {...holdProps(rerunning)} onClick={() => { if (!rerunning) tryAgain(); }}>Try again</button>
        </>
      ) : null}
      {moveFailure ? <p key={moveFailure.n} role="alert" className="form-alert">{moveFailure.message}</p> : null}
      {automations && automations.length === 0 ? <p className="hint">{NO_AUTOMATIONS}</p> : null}
      {automations && automations.length > 0 ? (
        <ol className="form-list">
          {automations.map((a, n) => (
            <li key={a.id} data-automation={a.id}>
              <div role="group" className="automation-line" aria-label={`${a.name}, place ${n + 1} of ${automations.length}`}>
                <span className="automation-text">
                  <span className="form-name">{a.name}</span>
                  <span className="hint">{`${a.tableName}. ${stateText(a)}`}</span>
                </span>
                <MoveButtons first={n === 0} last={n === automations.length - 1} held={held} onMove={(dir) => void move(n, dir)} />
                <span className="form-row-actions">
                  {a.offReason === 'failures' || a.failedInARow > 0 ? (
                    <Link className="button" to={runLogPage(appId, { automation: a.id, result: 'failed' })} aria-label={`${SEE_FAILED} in ${a.name}`}>{SEE_FAILED}</Link>
                  ) : null}
                  <Link className="button" to={editAutomationPage(a.id)} aria-label={`Edit ${a.name}`}>Edit</Link>
                  <button type="button" className="danger" aria-label={`Delete ${a.name}`} onClick={() => { setDeleteError(null); setDeleting(a); }}>Delete</button>
                </span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {deleting ? (
        <ConfirmDialog question={automationDeleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError} onConfirm={confirm}
          onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
