import type { QueryClient } from '@tanstack/react-query';
import type { AutomationDef, AutomationInput, AutomationSummary, AutomationView, RunEntry, RunPage } from '@shortline/shared';
import { api } from '../api/client';
import { tablePath } from '../tables/useRecords';

export const automationsKey = (appId: string) => ['automations', appId] as const;
/** Every automation as read, each under `automationKey`. */
const automationViewsKey = ['automation'] as const;
export const automationKey = (automationId: string) => [...automationViewsKey, automationId] as const;
/** A run log's result filter: '' for every result; `waiting` for runs queued or running. */
export type ResultFilter = '' | 'done' | 'failed' | 'stopped' | 'waiting';
/** The run log's filters: '' for all. */
export interface RunFilters { automation: string; result: ResultFilter }
const runPagesKey = ['automation-runs'] as const;
export const runsKey = (appId: string, filters: RunFilters) => [...runPagesKey, appId, filters.automation, filters.result] as const;

// Ids come from the address (decoded by the router), so each is encoded: an id such as `../me` stays one path segment and
// is answered as an automation that does not exist.
const seg = encodeURIComponent;
/** `?a=1&b=2` of the values that are set, or nothing when none is. */
function query(values: Record<string, string | undefined>): string {
  const set = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value) set.append(name, value);
  const text = set.toString();
  return text === '' ? '' : `?${text}`;
}

// Request paths.
export const appAutomationsPath = (appId: string) => `/api/apps/${seg(appId)}/automations`;
export const automationPath = (automationId: string) => `/api/automations/${seg(automationId)}`;
export const runsPath = (appId: string, filters: RunFilters, before?: string) =>
  `/api/apps/${seg(appId)}/automation-runs${query({ automation: filters.automation, result: filters.result, before })}`;
const tableAutomationsPath = (tableId: string) => `${tablePath(tableId)}/automations`;
const orderPath = (appId: string) => `${appAutomationsPath(appId)}/order`;
const runAgainPath = (runId: string) => `/api/automation-runs/${seg(runId)}/again`;

// Addresses in the app.
export const newAutomationPage = (appId: string) => `/apps/${seg(appId)}/automations/new`;
export const editAutomationPage = (automationId: string) => `/automations/${seg(automationId)}/edit`;
export const runLogPage = (appId: string, filters: Partial<RunFilters> = {}) =>
  `/apps/${seg(appId)}/automations/runs${query({ automation: filters.automation, result: filters.result })}`;

export const fetchAutomations = (appId: string) => api<AutomationSummary[]>('GET', appAutomationsPath(appId));
export const fetchAutomation = (automationId: string) => api<AutomationView>('GET', automationPath(automationId));
export const createAutomation = (tableId: string, input: AutomationInput) => api<AutomationDef>('POST', tableAutomationsPath(tableId), input);
export const updateAutomation = (automationId: string, input: AutomationInput & { version: number }) =>
  api<AutomationDef>('PATCH', automationPath(automationId), input);
export const deleteAutomation = (automationId: string) => api<void>('DELETE', automationPath(automationId));
/** Puts the app's automations in the order of `ids` (every one of them, once); answers the list in its new order. */
export const orderAutomations = (appId: string, ids: string[]) => api<AutomationSummary[]>('PUT', orderPath(appId), { ids });
export const fetchRuns = (appId: string, filters: RunFilters, before?: string) => api<RunPage>('GET', runsPath(appId, filters, before));
export const runAgain = (runId: string) => api<RunEntry>('POST', runAgainPath(runId));

/** After an automation is saved, deleted or reordered: the app's list, every automation as read and every page of the run log are fetched again where shown. */
export function refreshAutomations(queryClient: QueryClient, appId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: automationsKey(appId) }),
    queryClient.invalidateQueries({ queryKey: automationViewsKey }),
    queryClient.invalidateQueries({ queryKey: [...runPagesKey, appId] }),
  ]);
}

/** After an automation is deleted: what was read of it and its run log's pages for it alone are dropped, so its address says it is gone at once. */
export function forgetAutomation(queryClient: QueryClient, appId: string, automationId: string): void {
  queryClient.removeQueries({ queryKey: automationKey(automationId) });
  queryClient.removeQueries({ queryKey: [...runPagesKey, appId, automationId] });
}
