import type { AppFormSummary, FormDef, FormInput, FormSummary, FormView } from '@shortline/shared';
import { api } from '../api/client';

export const formsKey = (tableId: string) => ['forms', tableId] as const;
export const appFormsKey = (appId: string) => ['app-forms', appId] as const;
export const formKey = (formId: string) => ['form', formId] as const;

// The request paths for forms. Ids come from the address (decoded by the router), so each is encoded: an id such as
// `../me` stays one path segment and is answered as a form that does not exist.
const seg = encodeURIComponent;
export const formPath = (formId: string) => `/api/forms/${seg(formId)}`;
export const formRecordsPath = (formId: string) => `${formPath(formId)}/records`;
export const formRecordPath = (formId: string, recordId: string) => `${formRecordsPath(formId)}/${seg(recordId)}`;
export const tableFormsPath = (tableId: string) => `/api/tables/${seg(tableId)}/forms`;
const appFormsPath = (appId: string) => `/api/apps/${seg(appId)}/forms`;

/** A form with its table and the account's time zone: everything the page needs to fill it in. */
export function fetchForm(formId: string): Promise<FormView> {
  return api<FormView>('GET', formPath(formId));
}

/** A table's forms, the default form first. */
export function fetchForms(tableId: string): Promise<FormSummary[]> {
  return api<FormSummary[]>('GET', tableFormsPath(tableId));
}

/** Every form of an app's tables, table by table. */
export function fetchAppForms(appId: string): Promise<AppFormSummary[]> {
  return api<AppFormSummary[]>('GET', appFormsPath(appId));
}

/** Makes a custom form of a table. */
export function createForm(tableId: string, input: FormInput): Promise<FormDef> {
  return api<FormDef>('POST', tableFormsPath(tableId), input);
}

/** Changes a custom form's name and entries. */
export function updateForm(formId: string, input: FormInput): Promise<FormDef> {
  return api<FormDef>('PATCH', formPath(formId), input);
}
