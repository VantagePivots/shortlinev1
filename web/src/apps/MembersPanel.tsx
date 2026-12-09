import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { inviteSentAgain, inviteTakenBack } from '@shortline/shared/auth';
import { api, ApiFailure, formErrors, UNEXPECTED } from '../api/client';
import { ConfirmDialog } from '../tables/Dialogs';
import { holdProps } from '../tables/hold';
import { FormAlert, TextField } from '../ui';

interface Member { userId: string; email: string; isOwner: boolean; pending: boolean }

const MEMBERS_KEY = ['members'] as const;

/**
 * The invitation form. `onSending` is told when an invitation is sent from it, and a change of `quiet` takes its own
 * status line away: the panel keeps one thing said at a time.
 */
function InviteForm({ onSending, quiet }: { onSending(): void; quiet: number }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [sentTo, setSentTo] = useState<string | null>(null);
  useEffect(() => setSentTo(null), [quiet]);

  const invite = useMutation({
    // The name goes with the invitation only when one was typed; the person can still give it when they join.
    mutationFn: (to: { email: string; name: string }) =>
      api('POST', '/api/account/invites', to.name.trim() ? { email: to.email, name: to.name } : { email: to.email }),
    onSuccess: async (_data, to) => {
      setSentTo(to.email);
      setEmail('');
      setName('');
      await queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });
    },
    onError: (err) => setErrors(formErrors(err, ['email', 'name'])),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (invite.isPending) return;
    setErrors({ fields: {}, general: null });
    setSentTo(null);
    onSending();
    invite.mutate({ email, name });
  }

  return (
    <form onSubmit={submit} noValidate className="invite-form">
      <TextField label="Invite by email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
      <TextField label="Name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
      <FormAlert message={errors.general} />
      {/* There from the start, so its words are read out when they come. */}
      <p role="status" aria-label="Invitation" className="members-status">{sentTo ? `Invitation sent to ${sentTo}.` : ''}</p>
      <button type="submit" {...holdProps(invite.isPending)}>Invite</button>
    </form>
  );
}

/**
 * The account's people, for its owner: who is in it and who is still invited, the way to each app's people, and
 * invitations. Beside a person who has not joined, `Send again` sends the invitation again and `Take back` (after a
 * question) takes it back with everything it gave; the two are never out at once. A refusal is said in a new alert each
 * time, and the people are read again.
 */
/** What taking back an invitation does, said with the question. */
export const TAKE_BACK_DOES = 'The link stops working and any role they were given in an app is removed.';

export function MembersPanel({ apps }: { apps: AppDef[] }) {
  const queryClient = useQueryClient();
  const members = useQuery({ queryKey: MEMBERS_KEY, queryFn: () => api<Member[]>('GET', '/api/account/members') });
  const heading = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState<string | null>(null);
  // Bumped when an invitation is sent again, so the form's own line goes: one thing is said at a time.
  const [quiet, setQuiet] = useState(0);
  const [refusal, setRefusal] = useState<{ n: number; message: string } | null>(null);
  // True while an invitation is being sent again or taken back: every button of the panel's people is held.
  const [sending, setSending] = useState(false);
  // The person whose invitation the question is about, and whether its answer is out.
  const [asking, setAsking] = useState<Member | null>(null);
  const out = useRef(false);
  const pressed = useRef<HTMLElement | null>(null);

  async function sendAgain(m: Member, button: HTMLElement) {
    if (out.current) return;
    out.current = true;
    pressed.current = button;
    setSending(true);
    setSaid(null);
    setRefusal(null);
    setQuiet((n) => n + 1);
    try {
      await api('POST', `/api/account/invites/${encodeURIComponent(m.userId)}/resend`);
      setSaid(inviteSentAgain(m.email));
    } catch (err) {
      setRefusal((r) => ({ n: (r?.n ?? 0) + 1, message: err instanceof ApiFailure ? err.message : UNEXPECTED }));
      // The person may have joined, or gone, meanwhile.
      void queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });
    } finally {
      out.current = false;
      setSending(false);
    }
  }

  async function takeBack(m: Member) {
    if (out.current) return;
    out.current = true;
    setSending(true);
    setSaid(null);
    setRefusal(null);
    setQuiet((n) => n + 1);
    try {
      await api('DELETE', `/api/account/invites/${encodeURIComponent(m.userId)}`);
      setSaid(inviteTakenBack(m.email));
    } catch (err) {
      setRefusal((r) => ({ n: (r?.n ?? 0) + 1, message: err instanceof ApiFailure ? err.message : UNEXPECTED }));
    } finally {
      // Taken back or refused, the person may be gone, or have joined: the people are read again.
      void queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });
      setAsking(null);
      out.current = false;
      setSending(false);
    }
  }

  // A button pressed that the people read again took away leaves focus nowhere: it goes to the panel's heading.
  useEffect(() => {
    const button = pressed.current;
    if (!button || button.isConnected) return;
    pressed.current = null;
    if (document.activeElement === null || document.activeElement === document.body) heading.current?.focus();
  }, [members.data]);

  return (
    <section className="panel" aria-labelledby="people-heading">
      <h2 id="people-heading" ref={heading} tabIndex={-1}>People</h2>
      {members.isPending ? <p role="status">Loading people...</p> : null}
      {members.isError ? <p role="alert" className="form-alert">{members.error.message}</p> : null}
      <ul className="members">
        {(members.data ?? []).map((m) => (
          <li key={m.userId}>
            <p className="member-email">
              {m.email}
              {m.isOwner ? <span className="badge">Owner</span> : null}
              {m.pending ? <span className="badge">Invited</span> : null}
            </p>
            {m.pending && !m.isOwner ? (
              <div className="actions member-actions">
                <button type="button" aria-label={`Send again: the invitation to ${m.email}`}
                  onClick={(e) => void sendAgain(m, e.currentTarget)} {...holdProps(sending)}>Send again</button>
                <button type="button" className="danger" aria-label={`Take back: the invitation to ${m.email}`}
                  onClick={(e) => { if (out.current) return; pressed.current = e.currentTarget; setAsking(m); }} {...holdProps(sending)}>Take back</button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {refusal ? <p key={refusal.n} role="alert" className="form-alert">{refusal.message}</p> : null}
      {/* There from the start, so its words are read out when they come. */}
      <p role="status" aria-label="Invitations" className="members-status">{said}</p>
      {apps.length > 0 ? (
        <div className="actions member-apps">
          {apps.map((app) => <Link key={app.id} className="button" to={`/apps/${encodeURIComponent(app.id)}/people`}>{`People of ${app.name}`}</Link>)}
        </div>
      ) : null}
      <InviteForm quiet={quiet} onSending={() => { setSaid(null); setRefusal(null); }} />
      {asking ? (
        <ConfirmDialog question={`Take back the invitation of ${asking.email}? ${TAKE_BACK_DOES}`} confirmLabel="Take back" busy={sending}
          onConfirm={() => void takeBack(asking)} onCancel={() => setAsking(null)} />
      ) : null}
    </section>
  );
}
