import type { AppDef } from '@shortline/shared';
import type { ExamplesRemoved, ExamplesState, TemplateId, TemplateSummary } from '@shortline/shared/templates';
import { api, ApiFailure } from '../api/client';

export const templatesKey = ['templates'] as const;
export const examplesKey = (appId: string) => ['examples', appId] as const;
export const fetchTemplates = () => api<TemplateSummary[]>('GET', '/api/templates');
export const createApp = (name: string, template: TemplateId | null) => api<AppDef>('POST', '/api/apps', template ? { name, template } : { name });
export const fetchExamples = (appId: string) => api<ExamplesState>('GET', `/api/apps/${encodeURIComponent(appId)}/examples`);
export const removeExamples = (appId: string) => api<ExamplesRemoved>('POST', `/api/apps/${encodeURIComponent(appId)}/examples/remove`);
/** The navigation state of arriving at an app just made: its page then puts focus on its heading, once. */
export const MADE_APP: { readonly madeApp: true } = { madeApp: true };

/**
 * True when the server's own error body said it refused, so nothing was done: a 4xx, or its 503 `busy`. Any other failure
 * (a lost answer, a proxy's page, a body cut short) leaves it unknown whether the request went through.
 */
export const refusedByServer = (err: unknown): err is ApiFailure =>
  err instanceof ApiFailure && err.fromServer && ((err.status >= 400 && err.status < 500) || err.code === 'busy');
