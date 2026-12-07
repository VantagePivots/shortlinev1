import type { AppHome } from '@shortline/shared';
import { api } from '../api/client';

/** The reports an app's home page shows, in order, as read. */
export const homeKey = (appId: string) => ['app-home', appId] as const;

const homePath = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/home`;

export const fetchHome = (appId: string) => api<AppHome>('GET', homePath(appId));
export const saveHome = (appId: string, home: AppHome) => api<AppHome>('PUT', homePath(appId), home);
/** The page where the reports an app's home page shows are chosen. */
export const chooseHomePath = (appId: string) => `/apps/${encodeURIComponent(appId)}/home`;
