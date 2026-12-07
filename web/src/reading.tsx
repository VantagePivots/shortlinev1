import { useEffect, useState, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { UseQueryResult } from '@tanstack/react-query';
import { isSessionEnded } from './auth/session';
import { holdProps } from './tables/hold';
import { failureMessage } from './tables/saveFailure';
import { Page } from './ui';

/** The navigation state of arriving at a page from the step before: its heading takes focus, once. */
export const ARRIVED: { readonly arrived: true } = { arrived: true };
/** Whether a page was reached with `ARRIVED`. */
export const arrivedWith = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { arrived?: unknown }).arrived === true;

/**
 * A read the page cannot be drawn without. `failure` is what to show while it has failed (a session that ended shows
 * nothing: the sign-in dialog is over the page, and the read goes again once it closes). `readAgain` reads it again;
 * while that read is out, the failure it asks about stays on screen with its button held, as a read with no data would
 * otherwise go back to loading. `retried` says the page was reached by Try again, so its heading takes focus once drawn.
 */
export function useReadAgain(query: UseQueryResult<unknown>) {
  const [asked, setAsked] = useState<{ error: unknown; at: number } | null>(null);
  const held = asked !== null && query.isFetching;
  const shown = held ? asked : query.isError && !isSessionEnded(query.error) ? { error: query.error, at: query.errorUpdatedAt } : null;
  return {
    retried: asked !== null,
    failure: shown ? { ...shown, held } : null,
    readAgain() {
      if (held || !query.isError) return;
      setAsked({ error: query.error, at: query.errorUpdatedAt });
      void query.refetch();
    },
  };
}

/**
 * A failed read's words in an alert keyed by when it failed, so a failure again is said again, and `Try again`, held while
 * the read is out. The button stays the same element through a second failure, so focus stays on it.
 */
export function ReadFailure({ title, failure, onRetry, headingRef }: {
  title: string; failure: { error: unknown; at: number; held: boolean }; onRetry(): void;
  /** Given when the page may be reached from a step before, so its heading can take focus. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <Page title={title} headingRef={headingRef}>
      <p key={failure.at} role="alert" className="form-alert">{failureMessage(failure.error)}</p>
      <button type="button" {...holdProps(failure.held)} onClick={() => { if (!failure.held) onRetry(); }}>Try again</button>
    </Page>
  );
}

/** Puts focus on `heading` once, when the page is drawn, if `focus`. */
export function useFocusOnce(heading: RefObject<HTMLElement | null>, focus: boolean) {
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, []);
}

/**
 * Whether the page was reached from the step before (with `ARRIVED`), as it was when first drawn: its heading takes focus
 * once. The marker is dropped from the address's state, so Back or a reload is an ordinary arrival.
 */
export function useArrived(): boolean {
  const location = useLocation();
  const navigate = useNavigate();
  const [arrived] = useState(() => arrivedWith(location.state));
  useEffect(() => {
    if (arrivedWith(location.state)) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);
  return arrived;
}
