import { passwordTooShort } from '@tabulary/shared/auth';
import { useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, formErrors } from '../api/client';
import { holdProps } from '../tables/hold';
import { FormAlert, Page, TextField } from '../ui';
import { useAuth } from './AuthProvider';

/** The words of a link that no longer works (the server's), and what to do then. */
const DEAD_LINK = 'That invitation link is no longer valid';
export const ASK_AGAIN = 'Ask whoever invited you to send the invitation again.';

export function AcceptInvitePage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [busy, setBusy] = useState(false);
  // Each refusal is a new alert, so the same words are read out again.
  const [refusals, setRefusals] = useState(0);
  const out = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (out.current) return;
    out.current = true;
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      // The name is sent only when one was typed.
      await api('POST', '/api/auth/accept-invite', { token, ...(name.trim() ? { name } : {}), password });
      await refresh();
      navigate('/apps');
    } catch (err) {
      setErrors(formErrors(err, ['name', 'password']));
      setRefusals((n) => n + 1);
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <Page panel title="Join your team">
      <p>Choose a password to join.</p>
      <form onSubmit={submit} noValidate>
        <TextField label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
        <TextField label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
        <p className="hint">{`${passwordTooShort}.`}</p>
        <FormAlert message={errors.general} again={refusals} />
        {errors.general === DEAD_LINK ? <p className="hint">{ASK_AGAIN}</p> : null}
        <button type="submit" className="primary" {...holdProps(busy)}>Join</button>
      </form>
    </Page>
  );
}
