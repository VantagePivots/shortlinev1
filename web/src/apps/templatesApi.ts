import type { AppDef } from '@shortline/shared';
import type { ExamplesRemoved, ExamplesState, TemplateId, TemplateSummary } from '@shortline/shared/templates';
import { api } from '../api/client';

export const templatesKey = ['templates'] as const;
export const examplesKey = (appId: string) => ['examples', appId] as const;
export const fetchTemplates = () => api<TemplateSummary[]>('GET', '/api/templates');
export const createApp = (name: string, template: TemplateId | null) => api<AppDef>('POST', '/api/apps', template ? { name, template } : { name });
export const fetchExamples = (appId: string) => api<ExamplesState>('GET', `/api/apps/${encodeURIComponent(appId)}/examples`);
export const removeExamples = (appId: string) => api<ExamplesRemoved>('POST', `/api/apps/${encodeURIComponent(appId)}/examples/remove`);
/** The navigation state of arriving at an app just made: its page then puts focus on its heading, once. */
export const MADE_APP: { readonly madeApp: true } = { madeApp: true };

/** The one test of a refusal in the server's own words lives beside `ApiFailure`; the app pages take it from here. */
export { refusedByServer } from '../api/client';
