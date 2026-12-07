import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, formErrors } from '../api/client';
import { FormAlert, Page, TextField } from '../ui';

/** The zone this browser is in, as a body fragment; empty where the browser can't say. */
function browserTimeZone(): { timeZone?: string } {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone ? { timeZone: zone } : {};
  } catch {
    return {};
  }
}

export function SignUpPage() {
  const [accountName, setAccountName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      // The name is sent only when one was typed; without one, others see the email.
      await api('POST', '/api/auth/signup', { accountName, ...(name.trim() ? { name } : {}), email, password, ...browserTimeZone() });
      setDone(true);
    } catch (err) {
      setErrors(formErrors(err, ['accountName', 'name', 'email', 'password']));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Page title="Sign up">
        <p role="status">Check your email for a link to finish signing up.</p>
      </Page>
    );
  }

  return (
    <Page title="Sign up">
      <form onSubmit={submit} noValidate>
        <TextField label="Business name" autoComplete="organization" value={accountName} onChange={(e) => setAccountName(e.target.value)} error={errors.fields.accountName} />
        <TextField label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
        <TextField label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
        <TextField label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
        <p className="hint">Use at least 10 characters.</p>
        <FormAlert message={errors.general} />
        <button type="submit" className="primary" disabled={busy}>Sign up</button>
      </form>
      <p className="aside">Already have an account? <Link to="/signin">Sign in</Link></p>
    </Page>
  );
}
