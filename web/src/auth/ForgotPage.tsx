import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AUTH_MESSAGES } from '@tabulary/shared/auth';
import { api, formErrors } from '../api/client';
import { holdProps } from '../tables/hold';
import { Page, TextField } from '../ui';

export const FORGOT_HINT = "Enter the address you sign in with, and we'll email you a link to choose a new password.";

/**
 * Asks for a link to choose a new password. Whatever the server answers short of a failure, the page says the one same
 * thing and puts focus in the same place, so it never tells whether the address has an account.
 */
export function ForgotPage() {
  const heading = useRef<HTMLHeadingElement>(null);
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  // Each failure is a new alert, so the same words are read out again.
  const [failures, setFailures] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const out = useRef(false);

  useEffect(() => {
    heading.current?.focus();
  }, [sent]); // on arrival, and when the form (and the button pressed) is gone

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (out.current) return;
    out.current = true;
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      await api('POST', '/api/auth/forgot', { email });
      setSent(true);
    } catch (err) {
      setErrors(formErrors(err, ['email']));
      setFailures((n) => n + 1);
    } finally {
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <Page panel title="Forgot your password" headingRef={heading}>
      <div className="auth-page">
        {/* There from the start, so its words are read out when they come. */}
        <p role="status">{sent ? AUTH_MESSAGES.forgotSent : null}</p>
        {sent ? (
          <>
            <Link className="button primary" to="/signin">Sign in</Link>
            {/* A mistyped address is put right here: the form comes back with what was typed. */}
            <button type="button" onClick={() => setSent(false)}>Use a different address</button>
          </>
        ) : (
          <>
            <p className="hint">{FORGOT_HINT}</p>
            <form onSubmit={submit} noValidate>
              <TextField label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
              {errors.general ? <p key={failures} role="alert" className="form-alert">{errors.general}</p> : null}
              <button type="submit" className="primary" {...holdProps(busy)}>Email me a link</button>
            </form>
          </>
        )}
      </div>
    </Page>
  );
}
