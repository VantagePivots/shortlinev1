import type { QueryClient } from '@tanstack/react-query';
import type { AppReportSummary, ExportFormat, ReportBody, ReportDef, ReportInput, ReportResult, ReportSummary, ReportView } from '@tabulary/shared';
import { reportFilterQuery, type ReportFilters } from '@tabulary/shared/report-filters';
import { REPORT_LIMITS } from '@tabulary/shared/reports';
import { ApiFailure, api, download, type Download } from '../api/client';
import { homeKey } from '../apps/homeApi';
import { tablePath } from '../tables/useRecords';

export const reportsKey = (tableId: string) => ['reports', tableId] as const;
export const appReportsKey = (appId: string) => ['app-reports', appId] as const;
/** Every report as read, each under `reportKey`; every run, under `reportRunKey`. */
const reportViewsKey = ['report'] as const;
export const reportKey = (reportId: string) => [...reportViewsKey, reportId] as const;
const reportRunsKey = ['report-run'] as const;
/** A run's page and its size (a full page when not given), so a page of 5 and one of 100 are results of their own. */
export const reportRunKey = (reportId: string, page: number, size: number = REPORT_LIMITS.pageSize, filters = '') =>
  [...reportRunsKey, reportId, page, size, ...(filters === '' ? [] : [filters])] as const;

// The request paths for reports. Ids come from the address (decoded by the router), so each is encoded: an id such as
// `../me` stays one path segment and is answered as a report that does not exist.
const seg = encodeURIComponent;
export const reportPath = (reportId: string) => `/api/reports/${seg(reportId)}`;
export const reportRunPath = (reportId: string, page: number, size?: number, filters?: ReportFilters) =>
  `${reportPath(reportId)}/run?page=${page}${size === undefined ? '' : `&size=${size}`}${filters ? reportFilterQuery(filters) : ''}`;
export const reportExportPath = (reportId: string, format: ExportFormat, filters?: ReportFilters) =>
  `${reportPath(reportId)}/export?format=${format}${filters ? reportFilterQuery(filters) : ''}`;
export const tableReportsPath = (tableId: string) => `${tablePath(tableId)}/reports`;
export const previewPath = (tableId: string) => `${tableReportsPath(tableId)}/preview?page=1`;
const appReportsPath = (appId: string) => `/api/apps/${seg(appId)}/reports`;
/** The page that prints a list whole (`/reports/<id>/print`); an address in the app, not a request path. */
export const reportPrintPath = (reportId: string, filters?: ReportFilters) => {
  const query = filters ? reportFilterQuery(filters).slice(1) : '';
  return `/reports/${seg(reportId)}/print${query === '' ? '' : `?${query}`}`;
};

/** The places a report refused as `invalid` names (a run's, an export's), each with its message; null for any other failure. */
export function placesOf(err: unknown): [string, string][] | null {
  if (!(err instanceof ApiFailure) || err.code !== 'invalid' || !err.fields) return null;
  const places = Object.entries(err.fields);
  return places.length > 0 ? places : null;
}

export const fetchReport = (reportId: string) => api<ReportView>('GET', reportPath(reportId));
export const fetchReports = (tableId: string) => api<ReportSummary[]>('GET', tableReportsPath(tableId));
export const fetchAppReports = (appId: string) => api<AppReportSummary[]>('GET', appReportsPath(appId));
export const runReport = (reportId: string, page: number, size?: number, filters?: ReportFilters) =>
  api<ReportResult>('GET', reportRunPath(reportId, page, size, filters));
/** The whole report as a file, read to its end (see `download`); `signal` stops it. */
export const exportReport = (reportId: string, format: ExportFormat, signal?: AbortSignal, filters?: ReportFilters): Promise<Download> =>
  download(reportExportPath(reportId, format, filters), signal);
/** A page of only the records with these ids, as the report reads them: what its print holds when rows were ticked. */
export const runChosen = (reportId: string, ids: readonly string[], page: number, filters?: ReportFilters) =>
  api<ReportResult>('POST', reportRunPath(reportId, page, undefined, filters), { ids });
export const previewReport = (tableId: string, body: ReportBody) => api<ReportResult>('POST', previewPath(tableId), body);
export const createReport = (tableId: string, input: ReportInput) => api<ReportDef>('POST', tableReportsPath(tableId), input);
export const updateReport = (reportId: string, input: ReportInput & { version: number }) => api<ReportDef>('PATCH', reportPath(reportId), input);
export const deleteReport = (reportId: string) => api<void>('DELETE', reportPath(reportId));

/**
 * After a report is saved or deleted, or its table's design changes: the table's and the app's lists of reports, the
 * app's home list (a deleted report leaves it), every report as read and every run (of any page and size) are fetched
 * again where shown.
 */
export function refreshReports(queryClient: QueryClient, table: { id: string; appId: string }): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: reportsKey(table.id) }),
    queryClient.invalidateQueries({ queryKey: appReportsKey(table.appId) }),
    queryClient.invalidateQueries({ queryKey: homeKey(table.appId) }),
    queryClient.invalidateQueries({ queryKey: reportViewsKey }),
    queryClient.invalidateQueries({ queryKey: reportRunsKey }),
  ]);
}

/** After a report is deleted: what was read of it and its runs are dropped, so its address says it is gone at once. */
export function forgetReport(queryClient: QueryClient, reportId: string): void {
  queryClient.removeQueries({ queryKey: reportKey(reportId) });
  queryClient.removeQueries({ queryKey: [...reportRunsKey, reportId] });
}

/** After a table is deleted: its reports leave the app's list at once (the app page opens without them), then as above. */
export function reportsOfDeletedTable(queryClient: QueryClient, table: { id: string; appId: string }): Promise<unknown> {
  queryClient.setQueryData<AppReportSummary[]>(appReportsKey(table.appId), (cards) => cards?.filter((card) => card.tableId !== table.id));
  return refreshReports(queryClient, table);
}
