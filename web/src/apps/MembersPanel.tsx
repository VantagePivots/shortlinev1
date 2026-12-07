import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { api, formErrors } from '../api/client';
import { holdProps } from '../tables/hold';
import { FormAlert, TextField } from '../ui';

interface Member { userId: string; email: string; isOwner: boolean; pending: boolean }

const MEMBERS_KEY = ['members'] as const;

function InviteForm() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [sentTo, setSentTo] = useState<string | null>(null);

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
    invite.mutate({ email, name });
  }

  return (
    <form onSubmit={submit} noValidate className="invite-form">
      <TextField label="Invite by email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
      <TextField label="Name" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} error={errors.fields.name} />
      <FormAlert message={errors.general} />
      {sentTo ? <p role="status">Invitation sent to {sentTo}.</p> : null}
      <button type="submit" {...holdProps(invite.isPending)}>Invite</button>
    </form>
  );
}

/** The account's people, for its owner: who is in it and who is still invited, the way to each app's people, and invitations. */
export function MembersPanel({ apps }: { apps: AppDef[] }) {
  const members = useQuery({ queryKey: MEMBERS_KEY, queryFn: () => api<Member[]>('GET', '/api/account/members') });

  return (
    <section className="panel" aria-labelledby="people-heading">
      <h2 id="people-heading">People</h2>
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
          </li>
        ))}
      </ul>
      {apps.length > 0 ? (
        <div className="actions member-apps">
          {apps.map((app) => <Link key={app.id} className="button" to={`/apps/${encodeURIComponent(app.id)}/people`}>{`People of ${app.name}`}</Link>)}
        </div>
      ) : null}
      <InviteForm />
    </section>
  );
}
