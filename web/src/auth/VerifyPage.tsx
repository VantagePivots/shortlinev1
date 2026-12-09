import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiFailure } from '../api/client';
import { Page } from '../ui';

/** The verify page's line once the email is verified. */
export const VERIFIED_NEXT = 'Your email is verified. Sign in to make your first app.';

type State = { status: 'working' } | { status: 'done' } | { status: 'failed'; message: string };

function failureMessage(err: unknown): string {
  if (!(err instanceof ApiFailure)) return 'Something went wrong. Try again.';
  return err.fields?.token ?? err.message;
}

export function VerifyPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<State>({ status: 'working' });
  const started = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []); // once, on arrival

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api('POST', '/api/auth/verify', { token }).then(
      () => setState({ status: 'done' }),
      (err: unknown) => setState({ status: 'failed', message: failureMessage(err) }),
    );
  }, [token]);

  return (
    <Page panel title="Verify your email" headingRef={heading}>
      {/* One status line from the start, so the outcome arrives in a line already there. */}
      {state.status === 'failed' ? null : <p role="status">{state.status === 'done' ? VERIFIED_NEXT : 'Checking your link...'}</p>}
      {state.status === 'done' ? <Link className="button primary" to="/signin">Sign in</Link> : null}
      {state.status === 'failed' ? (
        <p role="alert" className="form-alert">
          {state.message} If you already verified your email, or want the email sent again, <Link to="/signin">sign in</Link>.
        </p>
      ) : null}
    </Page>
  );
}
