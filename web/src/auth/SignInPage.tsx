import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AUTH_MESSAGES } from '@tabulary/shared/auth';
import { api, ApiFailure, UNEXPECTED } from '../api/client';
import { holdProps } from '../tables/hold';
import { Page } from '../ui';
import { useAuth } from './AuthProvider';
import { SignInForm } from './SignInForm';

/**
 * Sends the verification email again to the address a sign-in was refused for as not verified yet. The answer is the
 * same whoever the address is; a refusal (too many asks, a lost connection) is a new alert each time.
 */
function SendAgain({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ n: number; message: string } | null>(null);
  const out = useRef(false);

  async function send() {
    if (out.current) return;
    out.current = true;
    setBusy(true);
    setSaid(null);
    try {
      await api('POST', '/api/auth/resend-verification', { email });
      setFailure(null);
      setSaid(AUTH_MESSAGES.verifyAgain);
    } catch (err) {
      setFailure((f) => ({ n: (f?.n ?? 0) + 1, message: err instanceof ApiFailure ? err.message : UNEXPECTED }));
    } finally {
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      {failure ? <p key={failure.n} role="alert" className="form-alert">{failure.message}</p> : null}
      <button type="button" onClick={() => void send()} {...holdProps(busy)}>Send the email again</button>
      <p role="status">{said}</p>
    </div>
  );
}

export function SignInPage() {
  const { me, loading, signIn } = useAuth();
  // The address a sign-in was refused for as not verified yet; the email goes again to that one, whatever is typed since.
  const [unverified, setUnverified] = useState<string | null>(null);
  // A person sent here from a link that is gone (the verify, reset and forgot pages) has focus nowhere: it goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const form = !loading && !me;
  useEffect(() => {
    if (form) heading.current?.focus();
  }, [form]);
  // Who is signed in is still being read: no form until it is known whether one is needed.
  if (loading) return <p role="status" className="page">Loading...</p>;
  // Someone signed in, already or just now, has nothing to do here: their apps are where they were going, in this
  // page's place in the history, so Back leaves the list for the page before sign-in.
  if (me) return <Navigate to="/apps" replace />;
  return (
    <Page panel title="Sign in" headingRef={heading}>
      <SignInForm onSignIn={async (email, password) => {
        if (unverified !== null) setUnverified(null);
        try {
          await signIn(email, password);
        } catch (err) {
          if (err instanceof ApiFailure && err.code === 'email_unverified') setUnverified(email);
          throw err;
        }
      }} />
      {unverified !== null ? <SendAgain key={unverified} email={unverified} /> : null}
      <p className="aside"><Link className="auth-link" to="/forgot">Forgot your password?</Link></p>
      <p className="aside">New here? <Link to="/signup">Sign up</Link></p>
    </Page>
  );
}
