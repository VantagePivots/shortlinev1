import { useCallback, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { hashKey, useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import { isSessionEnded } from '../auth/session';
import { saidWith } from './api';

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

/** The words the page was reached with (`arrivedSaying`), as they were when it was first drawn; `useArrived` drops them from the address. */
export function useSaid(): string | null {
  const location = useLocation();
  const [said] = useState(() => saidWith(location.state));
  return said;
}
