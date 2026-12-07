import { createContext } from 'react';
import type { Person } from '@shortline/shared';
import { api } from '../api/client';

/** The app the fields on screen belong to; a person picker reads its people. Set by each page that draws fields. */
export const AppScope = createContext<string | null>(null);

export const peopleKey = (appId: string) => ['people', appId] as const;
export const fetchPeople = (appId: string) => api<Person[]>('GET', `/api/apps/${encodeURIComponent(appId)}/people`);
