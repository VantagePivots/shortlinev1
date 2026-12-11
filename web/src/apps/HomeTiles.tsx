import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiFailure } from '../api/client';
import { ReportTile } from '../reports/ReportTile';
import { failureMessage } from '../tables/saveFailure';
import { fetchHome, homeKey } from './homeApi';

export const HOME_UNREAD = "The reports for this page couldn't be read.";

const codeOf = (err: unknown) => (err instanceof ApiFailure ? err.code : null);
/** Failures the home page says nothing about: an app that is gone or not this person's, and a session that ended (the sign-in dialog is up). */
const SILENT = ['not_found', 'forbidden', 'unauthenticated'];

/**
 * The reports an app's home page shows, at the top of the app page: each a tile, in the order chosen. Nothing until the list
 * has come, or for an app that is gone, or with none chosen (the choice is made on the Build page). A list that could not be
 * read says so, over the app's own lists, with Try again; if Try again finds the app gone, focus goes to `landing` (the page's
 * heading), as it does when a tile that held focus goes away on a read in the background.
 */
export function HomeTiles({ appId, landing }: { appId: string; landing?: RefObject<HTMLElement | null> }) {
  const headingId = useId();
  const home = useQuery({ queryKey: homeKey(appId), queryFn: () => fetchHome(appId) });
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  // Set by Try again: once the list it asked for has come, its button is gone and focus goes to the page's heading.
  const focusLanding = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  // Whether focus is inside the tiles: a tile that goes away with it (a report deleted elsewhere, found on a read in the
  // background) takes it nowhere, and it then goes to the page's heading.
  const focusInside = useRef(false);
  const fetching = home.isFetching;
  const landIfLost = () => {
    const active = document.activeElement;
    if (!focusInside.current || (active !== null && active !== document.body)) return;
    focusInside.current = false;
    landing?.current?.focus();
  };

  // Only when the retry worked and focus is still where the press left it (the button, or the page once the button has
  // gone): a failure again keeps focus on Try again, and a person who has moved on keeps their place.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (focusLanding.current && stayed && ((home.data && !home.isError) || (home.isError && SILENT.includes(codeOf(home.error) ?? '')))) {
      landing?.current?.focus();
    }
    focusLanding.current = false;
  });
  // A tile left out of the list read again, after Try again has put focus where it goes.
  useLayoutEffect(landIfLost);

  /** Asks for the list again; while it is asked for, the button is held (focus stays on it) and a press sends nothing. */
  function tryAgain() {
    if (retrying || fetching || !home.error) return;
    focusLanding.current = true;
    setRetrying({ error: home.error, at: home.errorUpdatedAt });
    void home.refetch();
  }

  const rerunning = retrying !== null && fetching;
  const failedNow = home.isError && !SILENT.includes(codeOf(home.error) ?? '');
  const failure = rerunning ? retrying : failedNow ? { error: home.error, at: home.errorUpdatedAt } : null;
  // A list read before is not drawn under a failure to read it again: it may no longer be the one chosen.
  const ids = failure === null && !home.isError ? home.data?.reportIds : undefined;
  if (failure === null && (ids === undefined || ids.length === 0)) return null;

  return (
    <section className="home-tiles" aria-labelledby={ids && ids.length > 0 ? headingId : undefined}
      onFocus={() => { focusInside.current = true; }}
      onBlur={(e) => { focusInside.current = e.currentTarget.contains(e.relatedTarget as Node | null); }}>
      {failure ? (
        <>
          <p key={failure.at} role="alert" className="form-alert">{`${HOME_UNREAD} ${failureMessage(failure.error)}`}</p>
          <button ref={retryButton} type="button" aria-disabled={rerunning || undefined} onClick={tryAgain}>Try again</button>
        </>
      ) : null}
      {ids && ids.length > 0 ? (
        <>
          <h2 id={headingId} className="sr-only">Chosen reports</h2>
          <ul className="tiles">
            {ids.map((id) => <ReportTile key={id} reportId={id} onGone={landIfLost} />)}
          </ul>
        </>
      ) : null}
    </section>
  );
}
