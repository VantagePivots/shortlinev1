import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { emailField, parse, passwordField, setSessionCookie } from '../auth/routes.js';
import type { AuthDeps } from '../auth/service.js';
import { acceptInvite, inviteMember, listMembers } from './members.js';

const inviteBody = z.object({ email: emailField });
const acceptBody = z.object({
  token: z.string('That invitation link is no longer valid').min(1, 'That invitation link is no longer valid'),
  password: passwordField,
});

export function registerAccountRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const guard = { preHandler: app.requireUser };

  app.get('/api/account/members', guard, async (req) => listMembers(deps.pool, req.me.accountId));

  app.post('/api/account/invites', guard, async (req, reply) => {
    if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can invite people');
    const { email } = parse(inviteBody, req.body);
    await inviteMember(deps, req.me.accountId, req.me.accountName, email);
    return reply.status(201).send({ ok: true });
  });

  app.post('/api/auth/accept-invite', async (req, reply) => {
    const body = parse(acceptBody, req.body);
    const { token } = await acceptInvite(deps, body.token, body.password);
    setSessionCookie(reply, deps.config, token);
    return reply.status(200).send({ ok: true });
  });
}
