import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker, useLocation } from 'react-router-dom';
import type { CellValue } from '@shortline/shared';
import { Modal } from '../tables/Dialogs';
import { sameValue } from '../tables/values';

export const LEAVE_QUESTION = 'Leave this form? What you typed or added will be lost.';

/** An input left empty reads the same whether it holds null or ''. */
const emptyAsNull = (value: CellValue | undefined): CellValue => (value === undefined || value === '' ? null : value);

/** True when any of `inputIds` holds a value other than the one it started with. */
export function changedSince(inputIds: readonly string[], values: Record<string, CellValue>, start: Record<string, CellValue>): boolean {
  return inputIds.some((id) => !sameValue(emptyAsNull(values[id]), emptyAsNull(start[id])));
}

/** A page that may have something typed: whether it has, and how to ask it before a leave the router does not see. */
interface Guard { dirty(): boolean; ask(leave: () => void): void; allow(on: boolean): void }

/** Every open page's guard. One app shows one page, so at most one has something typed. */
const guards = new Set<Guard>();

/**
 * For a leave that is not a move inside the app (signing out): the open page with something typed asks its leave question
 * first, and `leave` runs only on `Leave`; with nothing typed it runs at once.
 */
export function askBeforeLeaving(leave: () => void): void {
  const guard = [...guards].find((g) => g.dirty());
  if (guard) guard.ask(leave);
  else leave();
}

/**
 * Switches every open page's guard off: its next leave, and the browser's prompt on a reload, go through unasked. For a
 * reload that discards what was typed by design (a different person signed in over the page).
 */
export function allowEveryLeave(): void {
  switchedOff = true;
  for (const guard of guards) guard.allow(true);
}

/** Set by `allowEveryLeave`, so `askEveryLeaveAgain` touches nothing when nothing was switched off. */
let switchedOff = false;

/** Switches the guards `allowEveryLeave` turned off back on, for a page that stays after all. */
export function askEveryLeaveAgain(): void {
  if (!switchedOff) return;
  switchedOff = false;
  for (const guard of guards) guard.allow(false);
}

/**
 * Asks before a form with typed values is left. While `dirty`, closing or reloading the tab gets the browser's own prompt,
 * and a move inside the app (a link, `navigate()`, the back button) is held while the returned `prompt` asks: `Leave` goes
 * on, `Stay` (or Escape) stays where it was. `allowLeave` lets the next move through unasked, for a page that leaves on
 * its own once its save went through. `question` is what the prompt asks (`LEAVE_QUESTION` unless given). Signing out
 * (`askBeforeLeaving`) asks the same question.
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

  // A leave asked about through `askBeforeLeaving`, waiting for an answer.
  const [asked, setAsked] = useState<{ leave(): void } | null>(null);
  useEffect(() => {
    const guard: Guard = { dirty: shouldBlock, ask: (leave) => setAsked({ leave }), allow: (on) => { allowed.current = on; } };
    guards.add(guard);
    return () => {
      guards.delete(guard);
    };
  }, [shouldBlock]);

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

  let prompt = null;
  if (blocker.state === 'blocked') {
    prompt = <LeavePrompt key="move" question={question} onLeave={() => blocker.proceed()} onStay={() => blocker.reset()} />;
  } else if (asked) {
    prompt = <LeavePrompt key="asked" question={question} onLeave={() => { setAsked(null); asked.leave(); }} onStay={() => setAsked(null)} />;
  }

  return {
    allowLeave() {
      allowed.current = true;
    },
    /**
     * For a leave the router does not see (a page's own button): asks first while `dirty`, or whenever `always` says
     * there is something to lose that `dirty` does not see, and `leave` runs on `Leave`.
     */
    ask(leave: () => void, always = false) {
      if (always || shouldBlock()) setAsked({ leave });
      else leave();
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
        <button type="button" className="danger tap" onClick={answer(onLeave)}>Leave</button>
        <button type="button" className="tap" autoFocus onClick={stay}>Stay</button>
      </div>
    </Modal>
  );
}
