import type { FileCounts } from '@shortline/shared';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { tablePath } from '../tables/useRecords';

// The request paths for files. Ids may come from a record or the address, so each is encoded and stays one path segment.
const seg = encodeURIComponent;
export const uploadPath = (tableId: string, fieldId: string) => `${tablePath(tableId)}/fields/${seg(fieldId)}/files`;
export const filePath = (fileId: string) => `/api/files/${seg(fileId)}`;
export const thumbPath = (fileId: string) => `${filePath(fileId)}/thumb`;

export const fileCountsKey = (tableId: string) => ['file-counts', tableId] as const;

/** How many files a table's attachment fields hold, in all and by field. */
export function fetchFileCounts(tableId: string): Promise<FileCounts> {
  return api<FileCounts>('GET', `${tablePath(tableId)}/files/count`);
}

/** Drops every count of a table's files held so far, so the next one asked for is fetched afresh. */
export function forgetFileCounts(client: QueryClient, tableId: string): void {
  client.removeQueries({ queryKey: fileCountsKey(tableId) });
}
