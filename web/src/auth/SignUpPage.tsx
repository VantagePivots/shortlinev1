import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AUTH_MESSAGES, passwordTooShort } from '@tabulary/shared/auth';
import { SUPPORT_EMAIL, trialPromise } from '@tabulary/shared/site';
import { api, formErrors } from '../api/client';
import { useSite } from '../siteApi';
import { holdProps } from '../tables/hold';
import { FormAlert, Page, TextField } from '../ui';

/** The line under `Sign up`. The two names in it are links to the site's own pages. */
export const SIGNUP_LEGAL = 'By signing up you agree to the Terms and the Privacy notice.';

/** `SIGNUP_LEGAL` with its two names as links to the site's pages (documents of the site, so plain links). */
function LegalLine() {
  const [before, rest = ''] = SIGNUP_LEGAL.split('Terms');
  const [middle, after] = rest.split('Privacy notice');
  return <p className="hint">{before}<a href="/terms">Terms</a>{middle}<a href="/privacy">Privacy notice</a>{after}</p>;
}

/** What is said once the link has been sent: where it went, so a mistyped address can be noticed. */
const checkEmail = (to: string) => `Check your email for a link to finish signing up. It was sent to ${to}.`;

/** The zone this browser is in, as a body fragment; empty where the browser can't say. */
function browserTimeZone(): { timeZone?: string } {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone ? { timeZone: zone } : {};
  } catch {
    return {};
  }
}

/**
 * Signing up, carried on from the site: the trial as the site says it, the form, and the terms agreed to. While the
 * server says sign-up is not open the form is not offered; while that is still being read, or could not be, it is (the
 * server refuses a sign-up it must, and the refusal is shown). Everything typed stays through every refusal.
 */
export function SignUpPage() {
  const { site } = useSite();
  const closed = site?.signUpOpen === false;
  const [accountName, setAccountName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  // Counts refusals: each one draws a fresh alert and puts focus on the first input it names.
  const [refusals, setRefusals] = useState(0);
  const [busy, setBusy] = useState(false);
  // Set at the first press, so the status line is on the page before its words arrive.
  const [sent, setSent] = useState(false);
  const [done, setDone] = useState(false);
  // The address the link went to, as it was typed when the button was pressed.
  const [sentTo, setSentTo] = useState('');
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []); // once, on arrival

  // The form went away (sign-up closed, or done) with focus in it: the heading takes focus, never the page.
  useEffect(() => {
    if ((closed || done) && (document.activeElement === null || document.activeElement === document.body)) heading.current?.focus();
  }, [closed, done]);

  useEffect(() => {
    if (refusals === 0) return;
    form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
  }, [refusals]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setSent(true);
    setErrors({ fields: {}, general: null });
    try {
      // The name is sent only when one was typed; without one, others see the email.
      await api('POST', '/api/auth/signup', { accountName, ...(name.trim() ? { name } : {}), email, password, ...browserTimeZone() });
      setSentTo(email.trim());
      setDone(true);
    } catch (err) {
      setErrors(formErrors(err, ['accountName', 'name', 'email', 'password']));
      setRefusals((n) => n + 1);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const shut = closed && !done;
  const open = !closed && !done;
  return (
    <Page panel title="Sign up" headingRef={heading}>
      {shut ? <p role="status">{`${AUTH_MESSAGES.signUpClosed} To ask about it, write to ${SUPPORT_EMAIL}.`}</p> : null}
      {open ? <p>{trialPromise()}</p> : null}
      {sent && !shut ? <p role="status">{done ? checkEmail(sentTo) : ''}</p> : null}
      {open ? (
        <form ref={form} onSubmit={submit} noValidate>
          <TextField label="Business name" autoComplete="organization" value={accountName} onChange={(e) => setAccountName(e.target.value)} error={errors.fields.accountName} />
          <TextField label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
          <TextField label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
          <TextField label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.fields.password} />
          <p className="hint">{`${passwordTooShort}.`}</p>
          <FormAlert key={refusals} message={errors.general} />
          <button type="submit" className="primary" {...holdProps(busy)}>Sign up</button>
          <LegalLine />
        </form>
      ) : null}
      {done ? null : <p className="aside">Already have an account? <Link to="/signin">Sign in</Link></p>}
    </Page>
  );
}
