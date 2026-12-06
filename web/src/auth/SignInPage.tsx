import { Link, useNavigate } from 'react-router-dom';
import { Page } from '../ui';
import { useAuth } from './AuthProvider';
import { SignInForm } from './SignInForm';

export function SignInPage() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  return (
    <Page title="Sign in">
      <SignInForm onSignIn={async (email, password) => {
        await signIn(email, password);
        navigate('/');
      }} />
      <p className="aside">New here? <Link to="/signup">Sign up</Link></p>
    </Page>
  );
}
