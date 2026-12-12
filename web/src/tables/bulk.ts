import type { QueryClient } from '@tanstack/react-query';
import type { ExportFormat, ListResult } from '@tabulary/shared';
import { reportFilterQuery, type ReportFilters } from '@tabulary/shared/report-filters';
import { api, download, type Download } from '../api/client';
import { recordsKey, recordsPath, tablePath } from './useRecords';
import type { WireValue } from './values';

// Doing one thing to the records ticked on a page. Each request names the records by their ids in its body (up to 500,
// too many for an address).

const seg = encodeURIComponent;

export const deleteRecords = (tableId: string, ids: readonly string[]) =>
  api<{ deleted: number }>('POST', `${recordsPath(tableId)}/delete`, { ids });

export const changeRecords = (tableId: string, ids: readonly string[], fieldId: string, value: WireValue) =>
  api<{ changed: number }>('POST', `${recordsPath(tableId)}/change`, { ids, fieldId, value });

/** The ticked records of a table as a file: the fields shown, in order, and the records in the order given. */
export const exportTableRecords = (tableId: string, format: ExportFormat, ids: readonly string[], columns: readonly string[], signal?: AbortSignal): Promise<Download> =>
  download(`${recordsPath(tableId)}/export?format=${format}`, signal, { ids, columns });

/** The ticked records of a report as a file: the report's own columns and order, narrowed as its page was. */
export const exportReportRecords = (reportId: string, format: ExportFormat, ids: readonly string[], filters?: ReportFilters, signal?: AbortSignal): Promise<Download> =>
  download(`/api/reports/${seg(reportId)}/export?format=${format}${filters ? reportFilterQuery(filters) : ''}`, signal, { ids });

/** A page of a table's ticked records, for its print view; `timeZone` is the account's, for the stamp. */
export type ChosenPage = ListResult & { timeZone: string };
export const readChosen = (tableId: string, ids: readonly string[], columns: readonly string[], page: number) =>
  api<ChosenPage>('POST', `${tablePath(tableId)}/records/chosen?page=${page}`, { ids, columns });

/** The address of a table's print of its ticked records; the ids go in the navigation's state, never in the address. */
export const tablePrintPath = (tableId: string) => `/tables/${seg(tableId)}/print`;

/** What a print view that was opened for ticked records is given in the navigation's state. */
export interface PrintState { ids: string[]; columns?: string[] }
export function printStateOf(state: unknown): PrintState | null {
  if (typeof state !== 'object' || state === null) return null;
  const { ids, columns } = state as { ids?: unknown; columns?: unknown };
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string') || ids.length === 0) return null;
  return { ids: ids as string[], ...(Array.isArray(columns) && columns.every((c) => typeof c === 'string') ? { columns: columns as string[] } : {}) };
}

/** After records were deleted or changed in bulk: every list of the table, and each record read of it, is read again. */
export function recordsChanged(queryClient: QueryClient, tableId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: recordsKey(tableId) }),
    queryClient.invalidateQueries({ queryKey: ['record', tableId] }),
  ]);
}
