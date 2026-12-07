import { useEffect, useRef, useState } from 'react';
import { saveDownload, type Download } from '../api/client';
import { isSessionEnded } from '../auth/session';

export const EXPORT_PREPARING = 'Preparing the file...';
export const EXPORT_STARTED = 'The download has started.';

/**
 * A file fetched whole and handed to the browser, as a page's download button does it. `start(...args)` fetches it with
 * `fetcher` (stopped when the page is left) and hands it over with `saveDownload` only once every byte has arrived.
 * - `out` is true while it is fetched: the button is held (it keeps focus) and a press sends nothing.
 * - `said` is the status line's words (`EXPORT_PREPARING`, then `EXPORT_STARTED`), each a new piece of text (`n`).
 * - `failure` is the last failure, each a new one (`n`), so the same words are said again; a session that ended has none
 *   (the sign-in dialog is over the page, and the person presses again once signed in).
 * The address of the last file handed over is given up when the next one is handed over and when the page is left.
 */
export function useFileDownload<A extends unknown[]>(fetcher: (signal: AbortSignal, ...args: A) => Promise<Download>) {
  const [out, setOut] = useState(false);
  // Set at once, so a second press in the same moment (before the button is drawn held) sends nothing either.
  const outNow = useRef(false);
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  const [failure, setFailure] = useState<{ error: unknown; n: number } | null>(null);
  const count = useRef(0);
  const address = useRef<string | null>(null);
  // Stops the file being fetched when the page is left, so the rest of it is not pulled down only to be thrown away.
  const leaving = useRef<AbortController | null>(null);

  useEffect(() => {
    const left = new AbortController();
    leaving.current = left;
    return () => {
      left.abort();
      if (address.current) URL.revokeObjectURL(address.current);
      address.current = null;
    };
  }, []);

  async function start(...args: A) {
    const left = leaving.current;
    if (outNow.current || !left || left.signal.aborted) return;
    outNow.current = true;
    setOut(true);
    setFailure(null);
    setSaid({ text: EXPORT_PREPARING, n: ++count.current });
    try {
      const file = await fetcher(left.signal, ...args);
      if (left.signal.aborted) return;
      if (address.current) URL.revokeObjectURL(address.current);
      address.current = saveDownload(file);
      setSaid({ text: EXPORT_STARTED, n: ++count.current });
    } catch (error) {
      // Left while it was fetched: the page is gone, so nothing is said and nothing is set.
      if (left.signal.aborted) return;
      setSaid(null);
      if (!isSessionEnded(error)) setFailure({ error, n: ++count.current });
    } finally {
      outNow.current = false;
      if (!left.signal.aborted) setOut(false);
    }
  }

  return { out, said, failure, start };
}
