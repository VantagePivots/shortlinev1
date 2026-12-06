import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Me } from '@shortline/shared';
import { api, ApiFailure, onUnauthenticated, UNEXPECTED } from '../api/client';
import { SessionDialog } from './SessionDialog';

interface Auth {
  me: Me | null;
  loading: boolean;
  /** Why who-is-signed-in could not be read (not the same as nobody being signed in). */
  loadError: string | null;
  /**
   * The server answered a signed-in person as signed out: the page stays as it is, with what was typed, under a dialog
   * that signs in again (`resume`) or leaves (`forget`).
   */
  sessionEnded: boolean;
  retry(): void;
  signIn(email: string, password: string): Promise<void>;
  /**
   * Signs in again after the session ended. The same person carries on where they were, and what failed is fetched
   * again; someone else gets the app afresh at `/`, so nothing of the last person's stays on screen.
   */
  resume(email: string, password: string): Promise<void>;
  /** Leaves an ended session without signing in again: nobody is signed in, and the sign-in page shows. */
  forget(): void;
  signOut(): Promise<void>;
  /** Re-reads who is signed in; used after a call that starts a session (accepting an invite). */
  refresh(): Promise<void>;
}

const AuthContext = createContext<Auth | null>(null);

/** Loads the app afresh at an address. A property of an object so a test can stand in for the browser's reload. */
export const appReload = {
  to(path: string): void {
    window.location.assign(path);
  },
};

/** The one sign-in request, for the sign-in page and the dialog over an ended session. */
const logIn = (email: string, password: string) => api('POST', '/api/auth/login', { email, password });

/** Null means nobody is signed in (a 401); any other failure throws. */
async function loadMe(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/api/me');
  } catch (err) {
    if (err instanceof ApiFailure && err.status === 401) return null;
    throw err;
  }
}

const samePerson = (a: Me | null, b: Me | null) => a !== null && b !== null && a.userId === b.userId && a.accountId === b.accountId;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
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

  // A 401 while nobody is signed in (the first read of who is) changes nothing; while someone is, the page stays and the
  // dialog asks them to sign in again. Any number of 401s make one dialog.
  useEffect(
    () =>
      onUnauthenticated(() => {
        if (meRef.current) setSessionEnded(true);
      }),
    [],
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
    setSessionEnded(false);
  }, [queryClient]);

  const signIn = useCallback(async (email: string, password: string) => {
    await logIn(email, password);
    queryClient.clear();
    setMe(await loadMe());
    setLoadError(null);
    setSessionEnded(false);
  }, [queryClient]);

  const resume = useCallback(async (email: string, password: string) => {
    await logIn(email, password);
    const found = await loadMe();
    if (!samePerson(found, meRef.current)) {
      // The dialog stays until the page is gone.
      appReload.to('/');
      return;
    }
    setMe(found);
    setSessionEnded(false);
    // What failed while signed out is fetched again; what loaded before stays as it is, so no open edit is replaced.
    void queryClient.invalidateQueries({ predicate: (query) => query.state.status === 'error' });
  }, [queryClient]);

  const forget = useCallback(() => {
    queryClient.clear();
    setMe(null);
    setSessionEnded(false);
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
    setSessionEnded(false);
  }, [queryClient]);

  const value = useMemo(
    () => ({ me, loading, loadError, sessionEnded, retry, signIn, resume, forget, signOut, refresh }),
    [me, loading, loadError, sessionEnded, retry, signIn, resume, forget, signOut, refresh],
  );
  return (
    <AuthContext.Provider value={value}>
      {children}
      {sessionEnded && me ? <SessionDialog email={me.email} resume={resume} forget={forget} /> : null}
    </AuthContext.Provider>
  );
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used inside AuthProvider');
  return auth;
}
