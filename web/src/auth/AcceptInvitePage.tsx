import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, formErrors } from '../api/client';
import { FormAlert, Page, TextField } from '../ui';
import { useAuth } from './AuthProvider';

export function AcceptInvitePage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      // The name is sent only when one was typed.
      await api('POST', '/api/auth/accept-invite', { token, ...(name.trim() ? { name } : {}), password });
      await refresh();
      navigate('/apps');
    } catch (err) {
      setErrors(formErrors(err, ['name', 'password']));
      setBusy(false);
    }
  }

  return (
    <Page title="Join your team">
      <p>Choose a password to join.</p>
      <form onSubmit={submit} noValidate>
        <TextField label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
        <TextField label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
        <p className="hint">Use at least 10 characters.</p>
        <FormAlert message={errors.general} />
        <button type="submit" className="primary" disabled={busy}>Join</button>
      </form>
    </Page>
  );
}
