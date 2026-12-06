import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { askBeforeLeaving } from '../forms/useLeaveGuard';
import { Modal } from '../tables/Dialogs';
import { SESSION_ENDED_TEXT, SESSION_ENDED_TITLE } from './session';
import { SignInForm } from './SignInForm';

/** Escape and a press outside leave the dialog open: the page under it takes nothing until the person signs in or out. */
const stayOpen = () => undefined;

/**
 * Over a page whose session ended: sign in again and carry on with everything as it was, or `Sign out`, which asks first
 * when something is typed. Everything else on the page is out of reach (inert) while it is open.
 */
export function SessionDialog({ email, resume, signOut }: {
  email: string;
  resume(email: string, password: string): Promise<void | 'again'>;
  /** Tells the server and leaves; the sign-in page shows whatever the server answers. */
  signOut(): Promise<void>;
}) {
  const inside = useRef<HTMLParagraphElement>(null);
  // From the press of `Sign out` until the page is gone: a second press sends nothing, and nobody can sign in meanwhile.
  const [leaving, setLeaving] = useState(false);
  const leavingNow = useRef(false);

  useEffect(() => {
    const backdrop = inside.current?.closest('.modal-backdrop');
    const others = [...document.body.children].filter((el) => el !== backdrop && !el.hasAttribute('inert'));
    for (const el of others) el.setAttribute('inert', '');
    return () => {
      for (const el of others) el.removeAttribute('inert');
    };
  }, []);

  return (
    <Modal title={SESSION_ENDED_TITLE} onClose={stayOpen}>
      <p ref={inside}>{SESSION_ENDED_TEXT}</p>
      <SignInForm initialEmail={email} focusPassword disabled={leaving} onSignIn={resume} />
      <p className="aside">
        <Link to="/signin" onClick={(e) => {
          e.preventDefault();
          askBeforeLeaving(() => {
            if (leavingNow.current) return;
            leavingNow.current = true;
            setLeaving(true);
            void signOut();
          });
        }}>Sign out</Link>
      </p>
    </Modal>
  );
}
