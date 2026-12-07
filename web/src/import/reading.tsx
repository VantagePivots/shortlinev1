import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { hashKey, useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import { isSessionEnded } from '../auth/session';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { Page } from '../ui';
import { arrivedWith, saidWith } from './api';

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
 * What is under `queryKey` now, from the moment it is put there. A query's own result is told to its page a moment
 * later, and a page that has already acted on an answer must not be drawn once more with what was there before it.
 * Forgetting what is there (as a page does on its way out) draws nothing again.
 */
export function useDataNow<T>(queryKey: QueryKey): T | undefined {
  const queryClient = useQueryClient();
  const hash = hashKey(queryKey);
  const subscribe = useCallback((changed: () => void) => queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.query.queryHash === hash) changed();
  }), [queryClient, hash]);
  return useSyncExternalStore(subscribe, () => queryClient.getQueryData<T>(queryKey));
}

/** A read that failed over what an earlier one gave, which is still drawn: the failure, and its count among the read's failures. */
export interface Unread { error: unknown; n: number }

/** The failure of a read whose earlier answer is still drawn; null while there is none (a session that ended shows nothing). */
export const unreadOver = (query: UseQueryResult<unknown>): Unread | null =>
  (query.data !== undefined && query.isError && !isSessionEnded(query.error) ? { error: query.error, n: query.errorUpdateCount } : null);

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

/** The words the page was reached with (`arrivedSaying`), as they were when it was first drawn; `useArrived` drops them from the address. */
export function useSaid(): string | null {
  const location = useLocation();
  const [said] = useState(() => saidWith(location.state));
  return said;
}
