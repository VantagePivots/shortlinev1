import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { pausedRefusal, type AccountBilling, type CheckoutBack, type Leave, type PlanChoice, type Standing } from '@shortline/shared/billing';
import type { PlanId } from '@shortline/shared/plans';
import { api, onCountChanged, onForbidden, type ApiFailure } from '../api/client';
import { useAuth } from '../auth/AuthProvider';

export const STANDING_KEY = ['standing'] as const;
export const BILLING_KEY = ['billing'] as const;

/** The standing as read, shared by every reader of it; what reads it again is `useStanding`'s, drawn once in the layout. */
function useStandingQuery(): UseQueryResult<Standing, ApiFailure> {
  const { me } = useAuth();
  return useQuery<Standing, ApiFailure>({
    queryKey: STANDING_KEY,
    queryFn: () => api<Standing>('GET', '/api/account/standing'),
    enabled: me !== null,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * The signed-in person's standing: read once signed in, kept for a minute, and read again after any 403, after any save that adds or takes away records, and whenever the
 * address changes after that minute. A read that fails shows nothing and is not tried again: the server refuses what it
 * must whatever the page shows.
 */
export function useStanding(): { standing: Standing | undefined; failure: ApiFailure | null; failedAt: number; fetching: boolean; refetch(): void } {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const query = useStandingQuery();

  // A save refused for a role, the cap or a paused account may mean the standing has changed since it was read.
  useEffect(() => onForbidden(() => void queryClient.invalidateQueries({ queryKey: STANDING_KEY })), [queryClient]);

  // A save that added or took away records changes what the line counts: it is read again at once, not after the minute.
  useEffect(() => onCountChanged(() => void queryClient.invalidateQueries({ queryKey: STANDING_KEY })), [queryClient]);

  // A new address reads again only once the minute has passed; the address the page opened at was just read.
  const seen = useRef(pathname);
  useEffect(() => {
    if (seen.current === pathname) return;
    seen.current = pathname;
    void queryClient.refetchQueries({ queryKey: STANDING_KEY, stale: true }, { cancelRefetch: false });
  }, [pathname, queryClient]);

  const { refetch } = query;
  return { standing: query.data, failure: query.error, failedAt: query.errorUpdatedAt, fetching: query.isFetching, refetch: () => void refetch() };
}

/** The words a page says in place of a form while the account is paused, for whoever is reading; null when it is not paused or not yet known. */
export function usePausedWords(): string | null {
  const { data: standing } = useStandingQuery();
  if (standing?.state !== 'paused') return null;
  return pausedRefusal(standing.isOwner ? { owner: true } : { owner: false, ownerName: standing.ownerName }, standing.pausedWhy);
}

/** Where the browser is sent to the payment provider's page; an object so a test can watch it. */
export const leave = {
  to(url: string): void {
    window.location.assign(url);
  },
};

/** Reads the account page's facts. */
export const readBilling = () => api<AccountBilling>('GET', '/api/account/billing');

/** The account page's facts, for the owner; asked for only while `enabled`. */
export function useBilling(enabled: boolean): UseQueryResult<AccountBilling, ApiFailure> {
  return useQuery<AccountBilling, ApiFailure>({
    queryKey: BILLING_KEY,
    queryFn: readBilling,
    enabled,
    retry: false,
  });
}

/** Opens the provider's page where payment details are given for `plan`. */
export const startCheckout = (plan: PlanId) => api<Leave>('POST', '/api/account/billing/checkout', { plan } satisfies PlanChoice);
/** Opens the provider's own page of payment details, invoices and the plan. */
export const openPortal = () => api<Leave>('POST', '/api/account/billing/portal');
/** Asks the provider about the checkout the browser came back from; answers the account as it is after that. */
export const confirmCheckout = (checkout: string) => api<AccountBilling>('POST', '/api/account/billing/confirm', { checkout } satisfies CheckoutBack);
