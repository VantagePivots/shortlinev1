import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutomationSummary } from '@shortline/shared';
import { RUN_MESSAGES } from '@shortline/shared/automations';
import { ApiFailure } from '../api/client';
import { ConfirmDialog } from '../tables/Dialogs';
import { failureMessage, notSaved } from '../tables/saveFailure';
import { MoveButtons } from '../ui';
import {
  automationsKey, deleteAutomation, editAutomationPage, fetchAutomations, newAutomationPage, orderAutomations, refreshAutomations, runLogPage,
} from './api';

const LOADING = 'Loading automations...';
/** Said before the failure when the list shown is the one read before. */
export const AUTOMATIONS_STALE = "The automations couldn't be read again, so this list may be out of date.";
export const NO_AUTOMATIONS = 'No automations yet.';

/** The navigation state of arriving from the designer's Save: the app page's Automations heading then takes focus, once. */
export const SAVED_AUTOMATION: { readonly savedAutomation: true } = { savedAutomation: true };
export const arrivedFromAutomation = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { savedAutomation?: unknown }).savedAutomation === true;

/** Whether an automation is on, off, or turned off after failing, and how many of its last runs failed. */
export function stateText(a: AutomationSummary): string {
  if (a.offReason === 'failures') return RUN_MESSAGES.turnedOff;
  if (!a.enabled) return 'Off';
  if (a.failedInARow === 0) return 'On';
  return a.failedInARow === 1 ? 'On. Its last run failed.' : `On. Its last ${a.failedInARow} runs failed.`;
}

export const automationDeleteQuestion = (name: string) => `Delete "${name}" and its run log? This can't be undone.`;
export const movedText = (name: string, place: number, of: number) => `${name} moved to position ${place} of ${of}`;

const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);

/**
 * An app's automations in its order, each with its table and whether it is on, to move, change or delete; then the ways to
 * a new one and to the run log. Drawn only for someone who may design the app: a list the server refuses (or does not
 * find) draws nothing. `arrived`: the page was reached from the designer's Save, so the heading takes focus once the list
 * is drawn.
 */
export function AutomationsSection({ appId, arrived }: { appId: string; arrived: boolean }) {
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
  // A move on its way: every move button is held and a press does nothing until it is answered.
  const moving = useRef(false);
  const [held, setHeld] = useState(false);
  const [moved, setMoved] = useState('');
  const [moveFailure, setMoveFailure] = useState<{ message: string; n: number } | null>(null);
  const [focusAfterMove, setFocusAfterMove] = useState<{ id: string; dir: 'up' | 'down'; n: number } | null>(null);

  const shown = list.data !== undefined;
  useEffect(() => {
    if (!wantsFocus || !shown) return;
    setWantsFocus(false);
    heading.current?.focus();
  }, [wantsFocus, shown]);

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
    onSuccess: async () => {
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
      const place = answer.findIndex((a) => a.id === automation.id);
      setMoved(movedText(automation.name, place + 1, answer.length));
      setFocusAfterMove((last) => ({ id: automation.id, dir, n: (last?.n ?? 0) + 1 }));
    } catch (err) {
      setMoveFailure((last) => ({ message: notSaved(failureMessage(err)), n: (last?.n ?? 0) + 1 }));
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
    <section className="forms-section automations-section" aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>Automations</h2>
      <p role="status" className="hint">{rerunning ? LOADING : ''}</p>
      <p role="status" className="sr-only">{moved}</p>
      {failure ? (
        <>
          <p key={failure.at} role="alert" className="hint">{automations ? `${AUTOMATIONS_STALE} ${failure.error.message}` : failure.error.message}</p>
          <button ref={retryButton} type="button" aria-disabled={rerunning || undefined} onClick={tryAgain}>Try again</button>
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
                  <Link className="button" to={editAutomationPage(a.id)} aria-label={`Edit ${a.name}`}>Edit</Link>
                  <button type="button" className="danger" aria-label={`Delete ${a.name}`} onClick={() => { setDeleteError(null); setDeleting(a); }}>Delete</button>
                </span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {automations ? (
        <div className="actions">
          <Link className="button" to={newAutomationPage(appId)}>New automation</Link>
          <Link className="button" to={runLogPage(appId)}>Run log</Link>
        </div>
      ) : null}

      {deleting ? (
        <ConfirmDialog question={automationDeleteQuestion(deleting.name)} busy={remove.isPending} error={deleteError} onConfirm={confirm}
          onCancel={() => setDeleting(null)} />
      ) : null}
    </section>
  );
}
