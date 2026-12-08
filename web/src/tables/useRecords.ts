import { useRef } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import type { Page, RecordDto, TableDef } from '@shortline/shared';
import { api } from '../api/client';
import type { WireValue } from './values';

export const PAGE_SIZE = 50;

export type Sort = { fieldId: string | 'id'; dir: 'asc' | 'desc' };
type Values = Record<string, WireValue>;
type RecordPages = InfiniteData<Page<RecordDto>, string | null>;

export const tableKey = (tableId: string) => ['table', tableId] as const;
export const tablesKey = (appId: string) => ['tables', appId] as const;
export const recordsKey = (tableId: string) => ['records', tableId] as const;
export const recordKey = (tableId: string, id: string) => ['record', tableId, id] as const;

// The request paths for tables and their records. Ids may come from the address (decoded by the router), so each is
// encoded: an id such as `../me` stays one path segment and is answered as a record or table that does not exist.
const seg = encodeURIComponent;
export const tablePath = (tableId: string) => `/api/tables/${seg(tableId)}`;
export const recordsPath = (tableId: string) => `${tablePath(tableId)}/records`;
export const recordPath = (tableId: string, id: string) => `${recordsPath(tableId)}/${seg(id)}`;

export async function fetchTable(tableId: string): Promise<TableDef> {
  return api<TableDef>('GET', tablePath(tableId));
}

/** One record as the server holds it now. */
export async function fetchRecord(tableId: string, id: string): Promise<RecordDto> {
  return api<RecordDto>('GET', recordPath(tableId, id));
}

export async function fetchAppTables(appId: string): Promise<TableDef[]> {
  return api<TableDef[]>('GET', `/api/apps/${seg(appId)}/tables`);
}

function listPath(tableId: string, sort: Sort, cursor: string | null): string {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), sort: sort.fieldId, dir: sort.dir });
  if (cursor) query.set('cursor', cursor);
  return `${recordsPath(tableId)}?${query.toString()}`;
}

/** Create, update and delete for a table's records, keeping every cached list in step. */
export function useRecordMutations(tableId: string) {
  const queryClient: QueryClient = useQueryClient();

  function changeLists(change: (items: RecordDto[]) => RecordDto[]) {
    queryClient.setQueriesData<RecordPages>({ queryKey: recordsKey(tableId) }, (data) =>
      data ? { ...data, pages: data.pages.map((page) => ({ ...page, items: change(page.items) })) } : data);
  }

  return {
    async create(values: Values): Promise<RecordDto> {
      const created = await api<RecordDto>('POST', recordsPath(tableId), { values });
      await queryClient.invalidateQueries({ queryKey: recordsKey(tableId) });
      return created;
    },
    /** Sends only the given values with the version they were edited from; the returned record replaces the cached one. */
    async update(id: string, version: number, values: Values): Promise<RecordDto> {
      const saved = await api<RecordDto>('PATCH', recordPath(tableId, id), { version, values });
      changeLists((items) => items.map((r) => (r.id === id ? saved : r)));
      queryClient.setQueryData(recordKey(tableId, id), saved);
      return saved;
    },
    async remove(id: string): Promise<void> {
      await api<void>('DELETE', recordPath(tableId, id));
      changeLists((items) => items.filter((r) => r.id !== id));
      queryClient.removeQueries({ queryKey: recordKey(tableId, id) });
    },
  };
}

/**
 * The one rule for a list that is fetched while saves are out: a fetch never replaces a record with an older version of it.
 * A fetch that read the table before a save was applied can answer after the save; the saved record, whose version is
 * higher, is shown instead of what the fetch brought.
 */
function newest(fetched: RecordDto, saved: ReadonlyMap<string, RecordDto>): RecordDto {
  const mine = saved.get(fetched.id);
  return mine && mine.version > fetched.version ? mine : fetched;
}

/** A table's records, 50 at a time in the given order. Changing the order starts again from the first page. */
export function useRecords(tableId: string, sort: Sort) {
  const queryClient = useQueryClient();
  const mutations = useRecordMutations(tableId);
  // What each save made through this list returned, by record id; every read of the list goes through `newest`. Record ids
  // are only unique within a table, so what was kept for one table is dropped when the list moves to another.
  const kept = useRef({ tableId, records: new Map<string, RecordDto>() });
  if (kept.current.tableId !== tableId) kept.current = { tableId, records: new Map() };
  const saved = kept.current.records;
  const query = useInfiniteQuery({
    queryKey: [...recordsKey(tableId), sort.fieldId, sort.dir],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<Page<RecordDto>>('GET', listPath(tableId, sort, pageParam)),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  return {
    records: query.data?.pages.flatMap((p) => p.items.map((r) => newest(r, saved))) ?? [],
    isPending: query.isPending,
    isLoadingMore: query.isFetchingNextPage,
    error: query.error,
    hasMore: query.hasNextPage,
    loadMore: () => void query.fetchNextPage(),
    /** Forgets what was loaded and fetches the first page again; the table, and so the reader's rights, is read again too. */
    reload: () => {
      void queryClient.invalidateQueries({ queryKey: tableKey(tableId) });
      return queryClient.resetQueries({ queryKey: recordsKey(tableId) });
    },
    /**
     * Fetches every loaded page again, keeping what is shown until the answers are in; throws when that fails. The table,
     * and so the reader's rights, is read again with them. Resolves to the ids of the records the fresh pages hold.
     */
    refresh: async (): Promise<Set<string>> => {
      void queryClient.invalidateQueries({ queryKey: tableKey(tableId) });
      const result = await query.refetch({ throwOnError: true });
      return new Set(result.data?.pages.flatMap((p) => p.items.map((r) => r.id)) ?? []);
    },
    ...mutations,
    async update(id: string, version: number, values: Values): Promise<RecordDto> {
      const record = await mutations.update(id, version, values);
      if (record.version > (saved.get(id)?.version ?? 0)) saved.set(id, record);
      return record;
    },
  };
}

/** The records of a child table whose link field points at the given record, 50 at a time. Under `recordsKey(child)`, so creating a child record refreshes it. */
export function useLinkedRecords(childTableId: string, linkFieldId: string, recordId: string) {
  const query = useInfiniteQuery({
    queryKey: [...recordsKey(childTableId), 'linked', linkFieldId, recordId],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), sort: 'id', dir: 'asc', linkField: linkFieldId, linkedTo: recordId });
      if (pageParam) params.set('cursor', pageParam);
      return api<Page<RecordDto>>('GET', `${recordsPath(childTableId)}?${params.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  return {
    records: query.data?.pages.flatMap((p) => p.items) ?? [],
    isPending: query.isPending,
    isLoadingMore: query.isFetchingNextPage,
    error: query.error,
    hasMore: query.hasNextPage,
    loadMore: () => void query.fetchNextPage(),
    retry: () => void query.refetch(),
  };
}
