import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Me } from '@shortline/shared';
import { api, ApiFailure } from '../api/client';

interface Auth {
  me: Me | null;
  loading: boolean;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** Re-reads who is signed in; used after a call that starts a session (accepting an invite). */
  refresh(): Promise<void>;
}

const AuthContext = createContext<Auth | null>(null);

async function loadMe(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/api/me');
  } catch (err) {
    // 401 simply means nobody is signed in. A lost connection leaves the sign-in screen, which says so on submit.
    if (err instanceof ApiFailure) return null;
    throw err;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  useEffect(() => {
    let current = true;
    void loadMe().then((found) => {
      if (!current) return;
      setMe(found);
      setLoading(false);
    });
    return () => {
      current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    // A new session may belong to someone else; nothing cached for the last person may show.
    queryClient.clear();
    setMe(await loadMe());
  }, [queryClient]);

  const signIn = useCallback(async (email: string, password: string) => {
    await api('POST', '/api/auth/login', { email, password });
    queryClient.clear();
    setMe(await loadMe());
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
  }, [queryClient]);

  const value = useMemo(() => ({ me, loading, signIn, signOut, refresh }), [me, loading, signIn, signOut, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used inside AuthProvider');
  return auth;
}
