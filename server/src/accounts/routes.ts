import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SiteState } from '@shortline/shared/site';
import { AppError } from '../errors.js';
import { emailField, nameField, parse, passwordField, setSessionCookie } from '../auth/routes.js';
import type { AuthDeps } from '../auth/service.js';
import { acceptInvite, inviteMember, listMembers, resendInvite, revokeInvite } from './members.js';

const inviteBody = z.object({ email: emailField, name: nameField });
const acceptBody = z.object({
  token: z.string('That invitation link is no longer valid').min(1, 'That invitation link is no longer valid'),
  password: passwordField,
  name: nameField,
});

export function registerAccountRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const guard = { preHandler: app.requireUser };

  // What the sign-up page needs before anyone types: no session.
  app.get('/api/site', async (): Promise<SiteState> => ({ signUpOpen: deps.signUpOpen }));

  // The account's people, their emails and pending invitations: for the owner's page alone.
  app.get('/api/account/members', guard, async (req) => {
    if (!req.me.isOwner) throw new AppError('forbidden', "You don't have access to this app");
    return listMembers(deps.pool, req.me.accountId);
  });

  app.post('/api/account/invites', guard, async (req, reply) => {
    if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can invite people');
    const { email, name } = parse(inviteBody, req.body);
    await inviteMember(deps, req.me.accountId, req.me.accountName, email, name ?? null);
    deps.mail.nudge();
    return reply.status(201).send({ ok: true });
  });

  app.post<{ Params: { userId: string } }>('/api/account/invites/:userId/resend', guard, async (req, reply) => {
    if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can invite people');
    await resendInvite(deps, req.me.accountId, req.me.accountName, req.params.userId);
    deps.mail.nudge();
    return reply.status(204).send();
  });

  app.delete<{ Params: { userId: string } }>('/api/account/invites/:userId', guard, async (req, reply) => {
    if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can invite people');
    await revokeInvite(deps, req.me.accountId, req.params.userId);
    return reply.status(204).send();
  });

  app.post('/api/auth/accept-invite', async (req, reply) => {
    const body = parse(acceptBody, req.body);
    const { token } = await acceptInvite(deps, body.token, body.password, body.name ?? null);
    setSessionCookie(reply, deps.config, token);
    return reply.status(200).send({ ok: true });
  });
}
