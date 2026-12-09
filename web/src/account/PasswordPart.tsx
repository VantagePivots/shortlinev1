import { useId, useRef, useState, type FormEvent } from 'react';
import { AUTH_MESSAGES, passwordTooShort } from '@shortline/shared/auth';
import { api, formErrors } from '../api/client';
import { holdProps } from '../tables/hold';
import { TextField } from '../ui';

/**
 * The account page's `Password` part, for everyone signed in: the current password and a new one. The new one is checked
 * by the server by the same rule as at sign-up, and its words are shown under the field. Once changed, both boxes are
 * emptied and the status line says the other devices were signed out; on a refusal what was typed is kept.
 */
export function PasswordPart() {
  const heading = useId();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  // Each failure is a new alert, so the same words are read out again.
  const [failures, setFailures] = useState(0);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const out = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (out.current) return;
    out.current = true;
    setBusy(true);
    setErrors({ fields: {}, general: null });
    setSaid(null);
    try {
      await api('POST', '/api/account/password', { current, password });
      setCurrent('');
      setPassword('');
      setSaid(AUTH_MESSAGES.passwordChanged);
    } catch (err) {
      setErrors(formErrors(err, ['current', 'password']));
      setFailures((n) => n + 1);
    } finally {
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={heading}>
      <h2 id={heading}>Password</h2>
      {/* There from the start, so its words are read out when they come. */}
      <p role="status" aria-label="Password" className="account-status">{said}</p>
      <form onSubmit={submit} noValidate>
        <TextField label="Current password" type="password" autoComplete="current-password" value={current}
          onChange={(e) => setCurrent(e.target.value)} error={errors.fields.current} />
        <TextField label="New password" type="password" autoComplete="new-password" value={password}
          onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
        <p className="hint">{`${passwordTooShort}.`}</p>
        {errors.general ? <p key={failures} role="alert" className="form-alert">{errors.general}</p> : null}
        <button type="submit" {...holdProps(busy)}>Change password</button>
      </form>
    </section>
  );
}
