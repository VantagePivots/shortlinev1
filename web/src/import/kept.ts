import { hashKey, type QueryClient } from '@tanstack/react-query';
import { ApiFailure } from '../api/client';
import { importKey, type ImportViewWithSeparator } from './api';

/**
 * Calls `over` once what a page keeps about an import outside the query cache no longer belongs there: its query left
 * the cache (`queryClient.clear()` on signing out or in, `removeQueries`, or collected once no page reads it), it says
 * the import was imported, or its read found it gone. Listening to the cache itself, rather than to the places that clear
 * it, means a clear added anywhere later is heard too. Returns what stops listening.
 */
export function whenImportOver(queryClient: QueryClient, importId: string, over: () => void): () => void {
  const hash = hashKey(importKey(importId));
  let stop: (() => void) | null = null;
  stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== hash) return;
    const { data, error } = event.query.state as { data: ImportViewWithSeparator | undefined; error: unknown };
    // Only the step that put it there counts: a read starting over an earlier failure still carries that failure.
    const done = event.type === 'removed'
      || (event.type === 'updated' && event.action.type === 'success' && data?.state === 'imported')
      || (event.type === 'updated' && event.action.type === 'error' && error instanceof ApiFailure && error.code === 'not_found');
    if (!done) return;
    stop?.();
    over();
  });
  return () => stop?.();
}

/** Imports whose run's end is not known, by client: the import's data count when that was found, so a later read settles it. */
const doubts = new WeakMap<QueryClient, Map<string, { count: number; stop(): void }>>();
const listeners = new Set<() => void>();
const told = () => { for (const listener of [...listeners]) listener(); };

/**
 * The run of an import has an end that is not known (its answer was lost and the import could not be read): kept beside
 * the run, outside any page, until a read of the import settles it or the import is over (`whenImportOver`).
 */
export function markRunUnsure(queryClient: QueryClient, importId: string): void {
  let ofClient = doubts.get(queryClient);
  if (!ofClient) {
    ofClient = new Map();
    doubts.set(queryClient, ofClient);
  }
  ofClient.get(importId)?.stop();
  const all = ofClient;
  const count = queryClient.getQueryState(importKey(importId))?.dataUpdateCount ?? 0;
  const stop = whenImportOver(queryClient, importId, () => { if (all.delete(importId)) told(); });
  all.set(importId, { count, stop });
  told();
}

/** The import's data count when its run's end was found not known, or undefined when it is known. */
export const runUnsureSince = (queryClient: QueryClient, importId: string): number | undefined => doubts.get(queryClient)?.get(importId)?.count;

/** The run's end is known again; true when it was not known until now. */
export function settleRunUnsure(queryClient: QueryClient, importId: string): boolean {
  const doubt = doubts.get(queryClient)?.get(importId);
  if (!doubt) return false;
  doubt.stop();
  doubts.get(queryClient)?.delete(importId);
  told();
  return true;
}

export function subscribeRunUnsure(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
