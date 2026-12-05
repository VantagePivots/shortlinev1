import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Me } from '@shortline/shared';
import { api, ApiFailure, onUnauthenticated } from '../api/client';

interface Auth {
  me: Me | null;
  loading: boolean;
  /** Why who-is-signed-in could not be read (not the same as nobody being signed in). */
  loadError: string | null;
  /** Shown on the sign-in page after a session ended while the app was open. */
  notice: string | null;
  retry(): void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** Re-reads who is signed in; used after a call that starts a session (accepting an invite). */
  refresh(): Promise<void>;
}

const AuthContext = createContext<Auth | null>(null);

const SESSION_ENDED = 'Your session ended. Sign in to continue.';
const UNEXPECTED = 'Something went wrong. Try again.';

/** Null means nobody is signed in (a 401); any other failure throws. */
async function loadMe(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/api/me');
  } catch (err) {
    if (err instanceof ApiFailure && err.status === 401) return null;
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const queryClient = useQueryClient();
  const meRef = useRef<Me | null>(null);
  meRef.current = me;

  useEffect(() => {
    let current = true;
    loadMe().then(
      (found) => {
        if (!current) return;
        setMe(found);
        setLoading(false);
      },
      (err: unknown) => {
        if (!current) return;
        setLoadError(err instanceof ApiFailure ? err.message : UNEXPECTED);
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);

  useEffect(
    () =>
      onUnauthenticated(() => {
        if (!meRef.current) return;
        queryClient.clear();
        setMe(null);
        setNotice(SESSION_ENDED);
      }),
    [queryClient],
  );

  const retry = useCallback(() => {
    setLoadError(null);
    setLoading(true);
    setAttempt((n) => n + 1);
  }, []);

  const refresh = useCallback(async () => {
    // A new session may belong to someone else; nothing cached for the last person may show.
    queryClient.clear();
    setMe(await loadMe());
    setLoadError(null);
    setNotice(null);
  }, [queryClient]);

  const signIn = useCallback(async (email: string, password: string) => {
    await api('POST', '/api/auth/login', { email, password });
    queryClient.clear();
    setMe(await loadMe());
    setLoadError(null);
    setNotice(null);
  }, [queryClient]);

  const signOut = useCallback(async () => {
    try {
      await api('POST', '/api/auth/logout');
    } catch (err) {
      // An already-expired session is as good as signed out; anything else means the server may still hold the session.
      if (!(err instanceof ApiFailure && err.code === 'unauthenticated')) throw err;
    }
    queryClient.clear();
    setMe(null);
    setNotice(null);
  }, [queryClient]);

  const value = useMemo(() => ({ me, loading, loadError, notice, retry, signIn, signOut, refresh }), [me, loading, loadError, notice, retry, signIn, signOut, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used inside AuthProvider');
  return auth;
}
