import type { AppFormSummary, FormSummary, FormView } from '@shortline/shared';
import { api } from '../api/client';

export const formsKey = (tableId: string) => ['forms', tableId] as const;
export const appFormsKey = (appId: string) => ['app-forms', appId] as const;
export const formKey = (formId: string) => ['form', formId] as const;

/** A form with its table and the account's time zone: everything the page needs to fill it in. */
export function fetchForm(formId: string): Promise<FormView> {
  return api<FormView>('GET', `/api/forms/${formId}`);
}

/** A table's forms, the default form first. */
export function fetchForms(tableId: string): Promise<FormSummary[]> {
  return api<FormSummary[]>('GET', `/api/tables/${tableId}/forms`);
}

/** Every form of an app's tables, table by table. */
export function fetchAppForms(appId: string): Promise<AppFormSummary[]> {
  return api<AppFormSummary[]>('GET', `/api/apps/${appId}/forms`);
}
