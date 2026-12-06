import { useCallback, useEffect, useRef } from 'react';
import { useBlocker, useLocation } from 'react-router-dom';
import type { CellValue } from '@shortline/shared';
import { Modal } from '../tables/Dialogs';
import { sameValue } from '../tables/values';

export const LEAVE_QUESTION = 'Leave this form? What you typed will be lost.';

/** An input left empty reads the same whether it holds null or ''. */
const emptyAsNull = (value: CellValue | undefined): CellValue => (value === undefined || value === '' ? null : value);

/** True when any of `inputIds` holds a value other than the one it started with. */
export function changedSince(inputIds: readonly string[], values: Record<string, CellValue>, start: Record<string, CellValue>): boolean {
  return inputIds.some((id) => !sameValue(emptyAsNull(values[id]), emptyAsNull(start[id])));
}

/**
 * Asks before a form with typed values is left. While `dirty`, closing or reloading the tab gets the browser's own prompt,
 * and a move inside the app (a link, `navigate()`, the back button) is held while the returned `prompt` asks: `Leave` goes
 * on, `Stay` (or Escape) stays where it was. `allowLeave` lets the next move through unasked, for a page that leaves on
 * its own once its save went through. `question` is what the prompt asks (`LEAVE_QUESTION` unless given).
 */
export function useLeaveGuard(dirty: boolean, question: string = LEAVE_QUESTION) {
  // Read when a move starts, which can be before the page draws again (a save that navigates as soon as it is answered).
  const asking = useRef(dirty);
  asking.current = dirty;
  const allowed = useRef(false);
  const location = useLocation();
  // A move went through: the next one is asked about again.
  useEffect(() => {
    allowed.current = false;
  }, [location.key]);

  const shouldBlock = useCallback(() => asking.current && !allowed.current, []);
  const blocker = useBlocker(shouldBlock);

  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (allowed.current) return;
      event.preventDefault();
      // Older browsers show their prompt only when returnValue is set.
      event.returnValue = true;
    }
    // Added only while there is something to lose: a page that listens for unload cannot be kept for the back button.
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const prompt = blocker.state === 'blocked'
    ? <LeavePrompt question={question} onLeave={() => blocker.proceed()} onStay={() => blocker.reset()} />
    : null;

  return {
    allowLeave() {
      allowed.current = true;
    },
    prompt,
  };
}

/** The question asked before a held move; it answers once, whichever way. */
function LeavePrompt({ question, onLeave, onStay }: { question: string; onLeave(): void; onStay(): void }) {
  const answered = useRef(false);
  const answer = (choice: () => void) => () => {
    if (answered.current) return;
    answered.current = true;
    choice();
  };
  const stay = answer(onStay);
  return (
    <Modal title={question} role="alertdialog" onClose={stay}>
      <div className="actions">
        <button type="button" className="danger" onClick={answer(onLeave)}>Leave</button>
        <button type="button" autoFocus onClick={stay}>Stay</button>
      </div>
    </Modal>
  );
}
