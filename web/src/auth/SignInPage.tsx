import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { formErrors } from '../api/client';
import { FormAlert, Page, TextField } from '../ui';
import { useAuth } from './AuthProvider';

export function SignInPage() {
  const { signIn, notice } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      await signIn(email, password);
      navigate('/');
    } catch (err) {
      setErrors(formErrors(err, ['email', 'password']));
      setBusy(false);
    }
  }

  return (
    <Page title="Sign in">
      {notice ? <p role="status">{notice}</p> : null}
      <form onSubmit={submit} noValidate>
        <TextField label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
        <TextField label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
        <FormAlert message={errors.general} />
        <button type="submit" className="primary" disabled={busy}>Sign in</button>
      </form>
      <p className="aside">New here? <Link to="/signup">Sign up</Link></p>
    </Page>
  );
}
