import { Link } from 'react-router-dom';
import { standingLine } from '@shortline/shared/billing';
import { useAuth } from '../auth/AuthProvider';
import { useStanding } from './api';

/**
 * Where the account stands, under the header of every page of a signed-in person: a trial ending, the cap near or
 * reached, a payment due, a paused account. The region stays in place, empty while there is nothing to say, so its words
 * are announced when they arrive or change and not on every page turn. The words and the link are the shared
 * `standingLine`'s, which knows whether the reader is the owner.
 */
export function AccountLine() {
  const { me } = useAuth();
  const { standing } = useStanding();
  if (!me) return null;
  const line = standing ? standingLine(standing) : null;
  return (
    <aside className="account-line" aria-label="Account" role="status" data-tone={line?.tone}>
      {line ? <p>{line.text}</p> : null}
      {line?.link ? <Link to={line.link.to}>{line.link.label}</Link> : null}
    </aside>
  );
}
