import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AUTH_MESSAGES, passwordTooShort } from '@tabulary/shared/auth';
import { api, ApiFailure, formErrors } from '../api/client';
import { holdProps } from '../tables/hold';
import { Page, TextField } from '../ui';
import { useAuth } from './AuthProvider';

/** A refusal that is about the link itself (used, too old, replaced, or not one), not about the password typed. */
const linkGone = (err: unknown) => err instanceof ApiFailure && err.code === 'invalid' && err.status === 422 && !err.fields?.password;

/**
 * Chooses a new password from the link of a reset email. The link works once: a link that no longer works, or an address
 * with no link at all, says so and offers to ask for a new one, and sends nothing. The new password is checked by the
 * server by the same rule as at sign-up, and its words are shown under the field.
 */
export function ResetPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const { me, refresh } = useAuth();
  const heading = useRef<HTMLHeadingElement>(null);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [failures, setFailures] = useState(0);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'choosing' | 'done' | 'gone'>(token ? 'choosing' : 'gone');
  const out = useRef(false);

  useEffect(() => {
    heading.current?.focus();
  }, [state]); // on arrival, and when the form (and the button pressed) is gone

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (out.current) return;
    out.current = true;
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      await api('POST', '/api/auth/reset', { token, password });
      setPassword('');
      setState('done');
      // Every session of the person was ended. If this browser was signed in as them, it is signed out here too.
      if (me) await refresh().catch(() => undefined);
    } catch (err) {
      if (linkGone(err)) {
        setState('gone');
      } else {
        setErrors(formErrors(err, ['password']));
        setFailures((n) => n + 1);
      }
    } finally {
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <Page panel title="Choose a new password" headingRef={heading}>
      <div className="auth-page">
        {/* There from the start, so its words are read out when they come. */}
        <p role="status">{state === 'done' ? AUTH_MESSAGES.resetDone : null}</p>
        {state === 'done' ? <Link className="button primary" to="/signin">Sign in</Link> : null}
        {state === 'gone' ? (
          <>
            <p role="alert" className="form-alert">{AUTH_MESSAGES.resetInvalid}</p>
            <Link className="button primary" to="/forgot">Ask for a new link</Link>
          </>
        ) : null}
        {state === 'choosing' ? (
          <form onSubmit={submit} noValidate>
            <TextField label="New password" type="password" autoComplete="new-password" value={password}
              onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
            <p className="hint">{`${passwordTooShort}.`}</p>
            {errors.general ? <p key={failures} role="alert" className="form-alert">{errors.general}</p> : null}
            <button type="submit" className="primary" {...holdProps(busy)}>Choose password</button>
          </form>
        ) : null}
      </div>
    </Page>
  );
}
