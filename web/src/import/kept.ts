import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type { ImportView } from '@shortline/shared/import';
import { ApiFailure } from '../api/client';
import { importKey } from './api';

/**
 * Calls `over` once what a page keeps about an import outside the query cache no longer belongs there: its query left
 * the cache (`queryClient.clear()` on signing out or in, `removeQueries`, or collected once no page reads it), it says
 * the import was imported, or its read found it gone. Listening to the cache itself, rather than to the places that clear
 * it, means a clear added anywhere later is heard too. `read`, when given, hears every read that put the import there.
 * Returns what stops listening.
 */
export function whenImportOver(queryClient: QueryClient, importId: string, over: () => void, read?: () => void): () => void {
  const hash = hashKey(importKey(importId));
  let stop: (() => void) | null = null;
  stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== hash) return;
    const { data, error } = event.query.state as { data: ImportView | undefined; error: unknown };
    // Only the step that put it there counts: a read starting over an earlier failure still carries that failure.
    const done = event.type === 'removed'
      || (event.type === 'updated' && event.action.type === 'success' && data?.state === 'imported')
      || (event.type === 'updated' && event.action.type === 'error' && error instanceof ApiFailure && error.code === 'not_found');
    if (done) {
      stop?.();
      over();
    } else if (event.type === 'updated' && event.action.type === 'success') {
      read?.();
    }
  });
  return () => stop?.();
}

/**
 * Whether the cache still holds what a request was sent from: true while the query under `queryKey` is the very one that
 * was there when this was called. A clear (someone signed out or in) removes it, and a later read makes another, so an
 * answer that lands after writes nothing, reads nothing and marks nothing. Every write of an answer into the cache from
 * the import's pages goes through it.
 */
export function sameCache(queryClient: QueryClient, queryKey: QueryKey): () => boolean {
  const find = () => queryClient.getQueryCache().find({ queryKey, exact: true });
  const sent = find();
  return () => sent !== undefined && find() === sent;
}
export const sameImport = (queryClient: QueryClient, importId: string) => sameCache(queryClient, importKey(importId));

/**
 * Imports whose run's end is not known, by client. `read` turns true once a read of the import put it in the cache since:
 * the page drawn then settles it (`settleRunUnsure`) by what that read says.
 */
const doubts = new WeakMap<QueryClient, Map<string, { read: boolean; stop(): void }>>();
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
  const entry = {
    read: false,
    stop: whenImportOver(queryClient, importId, () => { if (all.delete(importId)) told(); }, () => {
      if (all.get(importId) !== entry || entry.read) return;
      entry.read = true;
      told();
    }),
  };
  all.set(importId, entry);
  told();
}

/** Where the run's end stands: not known (`unsure`), not known but read since (`read`), or known (undefined). */
export function runUnsureState(queryClient: QueryClient, importId: string): 'unsure' | 'read' | undefined {
  const doubt = doubts.get(queryClient)?.get(importId);
  return doubt === undefined ? undefined : doubt.read ? 'read' : 'unsure';
}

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
