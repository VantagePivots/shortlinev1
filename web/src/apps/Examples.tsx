import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { examplesRemovedText, TEMPLATE_MESSAGES, type ExamplesState } from '@shortline/shared/templates';
import { isSessionEnded } from '../auth/session';
import { ConfirmDialog } from '../tables/Dialogs';
import { failureMessage } from '../tables/saveFailure';
import { examplesKey, fetchExamples, refusedByServer, removeExamples } from './templatesApi';

/** Said when an answer to Remove was lost and the app, read again, holds no example records. */
export const EXAMPLES_NONE_LEFT = 'This app holds no example records now.';

/**
 * Said in the dialog when an answer to Remove was lost: how many example records the server counts now, when that could be
 * read. Pressing Remove again is safe: the server removes only examples still unchanged, and says what it did.
 */
export function examplesUnsureText(left: number | null): string {
  const count = left === null ? '' : ` This app still holds ${left.toLocaleString('en-US')} example ${left === 1 ? 'record' : 'records'}.`;
  return `Shortline couldn't be reached to find out what was removed.${count} Press Remove to try again.`;
}

/** The app page's part for a template's example records: shown only while the app has some. `landing` takes focus when the part goes. */
export function Examples({ appId, landing }: { appId: string; landing: RefObject<HTMLElement | null> }) {
  const queryClient = useQueryClient();
  const examples = useQuery({ queryKey: examplesKey(appId), queryFn: () => fetchExamples(appId) });
  const introId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const out = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  // Where focus goes once the dialog has closed after a removal: the button while the part is still there, else `landing`.
  // The part follows the count read again just before, which can reach it a draw after the dialog has gone.
  const [land, setLand] = useState<'button' | 'landing' | null>(null);
  const count = examples.data?.count ?? 0;

  useEffect(() => {
    if (land === null || (land === 'landing' && count > 0)) return;
    setLand(null);
    ((land === 'button' ? button.current : null) ?? landing.current)?.focus();
  }, [land, count]);

  /** Reads the count again (the part follows it) and every other read of the page, whose records may have changed. */
  async function readAgain(): Promise<ExamplesState | null> {
    const key = examplesKey(appId);
    void queryClient.invalidateQueries({ predicate: (q) => q.queryHash !== hashKey(key) });
    await queryClient.invalidateQueries({ queryKey: key, exact: true });
    const state = queryClient.getQueryState<ExamplesState>(key);
    return state?.status === 'success' ? state.data ?? null : null;
  }

  /** Closes the dialog and says `text`; `left` is the count read again, or null when it could not be read (the part stays). */
  function done(text: string, left: ExamplesState | null) {
    setSaid((s) => ({ text, n: (s?.n ?? 0) + 1 }));
    setAsking(false);
    setLand(left && left.count === 0 ? 'landing' : 'button');
  }

  async function remove() {
    if (out.current) return;
    out.current = true;
    setBusy(true);
    setError(null);
    try {
      const answer = await removeExamples(appId);
      done(examplesRemovedText(answer), await readAgain());
    } catch (err) {
      if (isSessionEnded(err)) {
        // The sign-in dialog says so; Remove can be pressed again once signed in.
      } else if (refusedByServer(err)) {
        setError(failureMessage(err));
      } else {
        // The answer was lost: the server's count says where things stand, and a second Remove removes only what is left.
        const now = await readAgain();
        if (now && now.count === 0) done(EXAMPLES_NONE_LEFT, now);
        else setError(examplesUnsureText(now ? now.count : null));
      }
    } finally {
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="examples">
      {count > 0 ? (
        <section className="examples-part" aria-labelledby={introId}>
          <p id={introId}>{TEMPLATE_MESSAGES.intro}</p>
          <button ref={button} type="button" onClick={() => { setError(null); setAsking(true); }}>Remove the example records</button>
        </section>
      ) : null}
      <p role="status" className="examples-status">{said ? <span key={said.n}>{said.text}</span> : null}</p>
      {asking ? (
        <ConfirmDialog question={TEMPLATE_MESSAGES.question} confirmLabel="Remove" busyText={TEMPLATE_MESSAGES.removing} busy={busy} error={error}
          onConfirm={() => void remove()} onCancel={() => setAsking(false)} />
      ) : null}
    </div>
  );
}
