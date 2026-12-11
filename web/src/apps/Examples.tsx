import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { examplesRemovedText, TEMPLATE_MESSAGES, type ExamplesState } from '@tabulary/shared/templates';
import { refusedByServer } from '../api/client';
import { isSessionEnded } from '../auth/session';
import { ConfirmDialog } from '../tables/Dialogs';
import { failureMessage } from '../tables/saveFailure';
import { examplesKey, fetchExamples, removeExamples } from './templatesApi';

/** Said when an answer to Remove was lost and the app, read again, holds no example records. */
export const EXAMPLES_NONE_LEFT = 'This app holds no example records now.';
/** Said in the dialog when an answer to Remove was lost and the count could not be read either; Try again reads the count. */
export const EXAMPLES_UNCOUNTED = "The answer to Remove didn't arrive, and the example records couldn't be counted. Press Try again to count them.";

/**
 * Said in the dialog when an answer to Remove was lost: how many example records the server counts now. Pressing Remove
 * again is safe: the server removes only examples still unchanged, and says what it did.
 */
export function examplesUnsureText(left: number): string {
  const one = left === 1;
  return `The answer to Remove didn't arrive. This app still holds ${left.toLocaleString('en-US')} example ${one ? 'record' : 'records'}.`
    + ` Press Remove to remove ${one ? 'it' : 'them'}.`;
}

/** The Build page's box for a template's example records: shown only while the app has some. `landing` takes focus when the part goes. */
export function Examples({ appId, landing }: { appId: string; landing: RefObject<HTMLElement | null> }) {
  const queryClient = useQueryClient();
  const examples = useQuery({ queryKey: examplesKey(appId), queryFn: () => fetchExamples(appId) });
  const headingId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; n: number; recount: boolean } | null>(null);
  // The count is being read again through the dialog's Try again.
  const [counting, setCounting] = useState(false);
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  // Where focus goes once the dialog has closed after a removal: the button while the part is still there, else `landing`.
  // The part follows the count read again just before, which can reach it a draw after the dialog has gone.
  const [land, setLand] = useState<'button' | 'landing' | null>(null);
  // Try again counted the examples: it is gone, and the words now say to press Remove, which takes focus.
  const [toConfirm, setToConfirm] = useState(0);
  const count = examples.data?.count ?? 0;

  useEffect(() => {
    if (land === null || (land === 'landing' && count > 0)) return;
    setLand(null);
    ((land === 'button' ? button.current : null) ?? landing.current)?.focus();
  }, [land, count]);

  useEffect(() => {
    if (toConfirm > 0) confirm.current?.focus();
  }, [toConfirm]);

  function fail(text: string, recount = false) {
    setError((e) => ({ text, n: (e?.n ?? 0) + 1, recount }));
  }

  /** Reads the count again (the part follows it) and every other read of the page, whose records may have changed. */
  async function readAgain(): Promise<ExamplesState | null | 'ended'> {
    const key = examplesKey(appId);
    void queryClient.invalidateQueries({ predicate: (q) => q.queryHash !== hashKey(key) });
    await queryClient.invalidateQueries({ queryKey: key, exact: true });
    const state = queryClient.getQueryState<ExamplesState>(key);
    if (state?.status === 'success') return state.data ?? null;
    return isSessionEnded(state?.error) ? 'ended' : null;
  }

  /** Closes the dialog and says `text`; `left` is the count read again, or null when it could not be read (the part stays). */
  function done(text: string, left: ExamplesState | null) {
    setSaid((s) => ({ text, n: (s?.n ?? 0) + 1 }));
    setError(null);
    setAsking(false);
    setLand(left && left.count === 0 ? 'landing' : 'button');
  }

  /**
   * After a lost answer: what the server's count, read again, says. Returns whether the words now point to Remove. A
   * session that ended while counting says nothing (the sign-in dialog does); Try again is offered for after it.
   */
  function settle(now: ExamplesState | null | 'ended'): boolean {
    if (now === 'ended') setError((e) => ({ text: '', n: (e?.n ?? 0) + 1, recount: true }));
    else if (now && now.count === 0) done(EXAMPLES_NONE_LEFT, now);
    else if (now) fail(examplesUnsureText(now.count));
    else fail(EXAMPLES_UNCOUNTED, true);
    return now !== null && now !== 'ended' && now.count > 0;
  }

  // Sent once: while it is out the dialog's buttons are held and Escape does nothing (`ConfirmDialog`'s `busy`).
  async function remove() {
    setBusy(true);
    try {
      const answer = await removeExamples(appId);
      const now = await readAgain();
      done(examplesRemovedText(answer), now === 'ended' ? null : now);
    } catch (err) {
      if (isSessionEnded(err)) {
        // The sign-in dialog says so; Remove can be pressed again once signed in.
        setError(null);
      } else if (refusedByServer(err)) {
        fail(failureMessage(err));
      } else {
        // The answer was lost: the server's count says where things stand, and a second Remove removes only what is left.
        settle(await readAgain());
      }
    } finally {
      setBusy(false);
    }
  }

  /** The dialog's Try again: reads the count, never the removal. */
  async function countAgain() {
    setCounting(true);
    try {
      if (settle(await readAgain())) setToConfirm((n) => n + 1);
    } finally {
      setCounting(false);
    }
  }

  return (
    <div className="examples">
      {count > 0 ? (
        <section className="build-box examples-part" aria-labelledby={headingId}>
          <div className="build-head">
            <h2 id={headingId}>Example records</h2>
            <div className="build-actions">
              <button ref={button} type="button" onClick={() => { setError(null); setAsking(true); }}>Remove the example records</button>
            </div>
          </div>
          <p>{TEMPLATE_MESSAGES.intro}</p>
        </section>
      ) : null}
      <p role="status" className="examples-status">{said ? <span key={said.n}>{said.text}</span> : null}</p>
      {asking ? (
        <ConfirmDialog question={TEMPLATE_MESSAGES.question} confirmLabel="Remove" busyText={TEMPLATE_MESSAGES.removing} busy={busy}
          error={error?.text || null} errorKey={error?.n} confirmRef={confirm}
          retry={error?.recount ? { held: counting, onRetry: () => void countAgain() } : undefined}
          onConfirm={() => void remove()} onCancel={() => setAsking(false)} />
      ) : null}
    </div>
  );
}
