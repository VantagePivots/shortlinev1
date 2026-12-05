import { useState, type FormEvent } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { api, formErrors } from '../api/client';
import { FormAlert, TextField } from '../ui';

interface Member { userId: string; email: string; isOwner: boolean; pending: boolean }

const MEMBERS_KEY = ['members'] as const;
const adminsKey = (appId: string) => ['admins', appId] as const;

function InviteForm() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>({ fields: {}, general: null });
  const [sentTo, setSentTo] = useState<string | null>(null);

  const invite = useMutation({
    mutationFn: (to: string) => api('POST', '/api/account/invites', { email: to }),
    onSuccess: async (_data, to) => {
      setSentTo(to);
      setEmail('');
      await queryClient.invalidateQueries({ queryKey: MEMBERS_KEY });
    },
    onError: (err) => setErrors(formErrors(err, ['email'])),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setErrors({ fields: {}, general: null });
    setSentTo(null);
    invite.mutate(email);
  }

  return (
    <form onSubmit={submit} noValidate>
      <TextField label="Invite by email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.fields.email} />
      <FormAlert message={errors.general} />
      {sentTo ? <p role="status">Invitation sent to {sentTo}.</p> : null}
      <button type="submit" disabled={invite.isPending}>Invite</button>
    </form>
  );
}

export function MembersPanel({ apps }: { apps: AppDef[] }) {
  const queryClient = useQueryClient();
  const members = useQuery({ queryKey: MEMBERS_KEY, queryFn: () => api<Member[]>('GET', '/api/account/members') });
  const adminLists = useQueries({
    queries: apps.map((app) => ({ queryKey: adminsKey(app.id), queryFn: () => api<string[]>('GET', `/api/apps/${app.id}/admins`) })),
  });
  const adminsByApp = new Map(apps.map((app, i) => [app.id, new Set(adminLists[i]?.data ?? [])]));
  const adminsLoaded = new Set(apps.filter((_, i) => adminLists[i]?.isSuccess).map((a) => a.id));
  const adminsFailed = apps.filter((_, i) => adminLists[i]?.isError);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const toggle = useMutation({
    mutationFn: ({ appId, userId, admin }: { appId: string; userId: string; admin: boolean }) =>
      api(admin ? 'PUT' : 'DELETE', `/api/apps/${appId}/admins/${userId}`),
    onMutate: ({ appId, userId }) => {
      setToggleError(null);
      setSaving(`${appId}:${userId}`);
    },
    onError: (err) => setToggleError(formErrors(err, []).general),
    onSettled: async (_data, _err, { appId }) => {
      await queryClient.invalidateQueries({ queryKey: adminsKey(appId) });
      setSaving(null);
    },
  });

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
            {!m.isOwner && apps.length > 0 ? (
              <div className="checks">
                {apps.map((app) => (
                  <label key={app.id} className="check">
                    <input
                      type="checkbox"
                      checked={adminsByApp.get(app.id)?.has(m.userId) ?? false}
                      disabled={!adminsLoaded.has(app.id) || saving === `${app.id}:${m.userId}`}
                      onChange={(e) => toggle.mutate({ appId: app.id, userId: m.userId, admin: e.target.checked })}
                    />
                    <span>Admin of {app.name}</span>
                  </label>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {adminsFailed.map((app) => (
        <FormAlert key={app.id} message={`Couldn't load who administers ${app.name}. Check your connection and try again.`} />
      ))}
      <FormAlert message={toggleError} />
      <InviteForm />
    </section>
  );
}
