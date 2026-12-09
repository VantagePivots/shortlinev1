import { useRef, useState, type FormEvent } from 'react';
import { formErrors } from '../api/client';
import { holdProps } from '../tables/hold';
import { FormAlert, TextField } from '../ui';

/**
 * Email, password and `Sign in`, with the server's messages under each input and above the button. The sign-in page and
 * the dialog over a page whose session ended both use it. `onSignIn` makes the request and whatever follows; while it is
 * out, and after it went through, the button is held (it says so and keeps focus, and a press sends nothing), unless it answers `'again'` (the page it was to leave is still here).
 */
export function SignInForm({ initialEmail = '', focusPassword = false, disabled = false, onSignIn }: {
  initialEmail?: string;
  /** Puts the cursor in the password box at once (the email is already filled in). */
  focusPassword?: boolean;
  /** Takes no sign-in while something else (a sign-out) is under way. */
  disabled?: boolean;
  onSignIn(email: string, password: string): Promise<void | 'again'>;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [busy, setBusy] = useState(false);
  // Each refusal is a new alert, so the same words are read out again.
  const [refusals, setRefusals] = useState(0);
  // Set in the moment of a press, before the state reaches the page, so a second press in that moment sends nothing.
  const out = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (out.current || disabled) return;
    out.current = true;
    setBusy(true);
    setErrors({ fields: {}, general: null });
    try {
      if ((await onSignIn(email, password)) === 'again') {
        out.current = false;
        setBusy(false);
      }
    } catch (err) {
      setErrors(formErrors(err, ['email', 'password']));
      setRefusals((n) => n + 1);
      out.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <TextField label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
      <TextField label="Password" type="password" autoComplete="current-password" autoFocus={focusPassword} value={password}
        onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
      <FormAlert message={errors.general} again={refusals} />
      <button type="submit" className="primary" {...holdProps(busy || disabled)}>Sign in</button>
    </form>
  );
}
