import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiFailure } from '../api/client';
import { Page } from '../ui';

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

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api('POST', '/api/auth/verify', { token }).then(
      () => setState({ status: 'done' }),
      (err: unknown) => setState({ status: 'failed', message: failureMessage(err) }),
    );
  }, [token]);

  return (
    <Page title="Verify your email">
      {state.status === 'working' ? <p role="status">Checking your link...</p> : null}
      {state.status === 'done' ? (
        <>
          <p role="status">Your email is verified. You can sign in now.</p>
          <Link className="button primary" to="/signin">Sign in</Link>
        </>
      ) : null}
      {state.status === 'failed' ? (
        <p role="alert" className="form-alert">
          {state.message} If you already verified your email, <Link to="/signin">sign in</Link>.
        </p>
      ) : null}
    </Page>
  );
}
