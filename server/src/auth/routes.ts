import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Me } from '@shortline/shared';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { getSessionUser, logIn, logOut, signUp, verifyEmail, SESSION_DAYS, type AuthDeps } from './service.js';

declare module 'fastify' {
  interface FastifyRequest {
    me: Me;
  }
}

export const SESSION_COOKIE = 'sl_session';

const MESSAGES = {
  email: 'Enter a valid email address',
  password: 'Use at least 10 characters',
  accountName: 'Enter a name for your account',
  token: 'This verification link is not valid',
} as const;

const email = z.string().trim().refine((v) => v.includes('@') && !/\s/.test(v), MESSAGES.email);

const signUpBody = z.object({
  email,
  password: z.string(MESSAGES.password).min(10, MESSAGES.password),
  accountName: z.string(MESSAGES.accountName).trim().min(1, MESSAGES.accountName),
});
const verifyBody = z.object({ token: z.string(MESSAGES.token).min(1, MESSAGES.token) });
const loginBody = z.object({
  email: z.string(MESSAGES.email).trim().min(1, MESSAGES.email),
  password: z.string('Enter your password').min(1, 'Enter your password'),
});

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? 'body');
    fields[key] ??= issue.message;
  }
  throw new AppError('invalid', 'Some fields need attention', fields);
}

export async function requireUser(request: FastifyRequest, _reply: FastifyReply, pool: AuthDeps['pool']): Promise<void> {
  const me = await getSessionUser(pool, request.cookies[SESSION_COOKIE]);
  if (!me) throw new AppError('unauthenticated', 'Sign in to continue');
  request.me = me;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: deps.config.cookieSecure,
  };

  app.post('/api/auth/signup', async (req, reply) => {
    const body = parse(signUpBody, req.body);
    await signUp(deps, body);
    return reply.status(201).send({ ok: true });
  });

  app.post('/api/auth/verify', async (req, reply) => {
    const { token } = parse(verifyBody, req.body);
    await verifyEmail(deps, token);
    return reply.status(204).send();
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(loginBody, req.body);
    const { token } = await logIn(deps, body.email, body.password);
    reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_DAYS * 24 * 60 * 60 });
    return reply.status(200).send({ ok: true });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await logOut(deps, token);
    reply.clearCookie(SESSION_COOKIE, cookieOptions);
    return reply.status(204).send();
  });

  app.get('/api/me', { preHandler: app.requireUser }, async (req) => req.me);
}
