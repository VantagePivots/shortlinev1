import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import type { Standing } from '@shortline/shared/billing';
import { api, onForbidden } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

export const STANDING_KEY = ['standing'] as const;
export const BILLING_KEY = ['billing'] as const;

/**
 * The signed-in person's standing: read once signed in, kept for a minute, and read again after any 403 and whenever the
 * address changes after that minute. A read that fails shows nothing and is not tried again: the server refuses what it
 * must whatever the page shows.
 */
export function useStanding(): { standing: Standing | undefined; refetch(): void } {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const query = useQuery({
    queryKey: STANDING_KEY,
    queryFn: () => api<Standing>('GET', '/api/account/standing'),
    enabled: me !== null,
    staleTime: 60_000,
    retry: false,
  });

  // A save refused for a role, the cap or a paused account may mean the standing has changed since it was read.
  useEffect(() => onForbidden(() => void queryClient.invalidateQueries({ queryKey: STANDING_KEY })), [queryClient]);

  // A new address reads again only once the minute has passed; the address the page opened at was just read.
  const seen = useRef(pathname);
  useEffect(() => {
    if (seen.current === pathname) return;
    seen.current = pathname;
    void queryClient.refetchQueries({ queryKey: STANDING_KEY, stale: true }, { cancelRefetch: false });
  }, [pathname, queryClient]);

  const { refetch } = query;
  return { standing: query.data, refetch: () => void refetch() };
}
