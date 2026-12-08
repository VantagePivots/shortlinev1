import { useQuery } from '@tanstack/react-query';
import type { SiteState } from '@shortline/shared/site';
import { api } from './api/client';

export const SITE_KEY = ['site'] as const;

/**
 * What the server tells a page before anyone types (`GET /api/site`), read once and kept for the page's life. `failed`
 * when it could not be read; `site` is undefined until it is.
 */
export function useSite(): { site: SiteState | undefined; failed: boolean } {
  const site = useQuery({ queryKey: SITE_KEY, queryFn: () => api<SiteState>('GET', '/api/site'), staleTime: Infinity, retry: false });
  return { site: site.data, failed: site.isError };
}
