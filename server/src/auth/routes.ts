import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Me } from '@shortline/shared';
import { AUTH_MESSAGES, PASSWORD_MIN_LENGTH, passwordTooShort } from '@shortline/shared/auth';
import { SEE_AS_HEADER } from '@shortline/shared/roles';
import { z } from 'zod';
import { seeAsOf, type Caller } from '../access/context.js';
import { AppError } from '../errors.js';
import { checkName } from '../lib/common.js';
import { isMailAddress } from '../mail/mailer.js';
import {
  changePassword, forgotPassword, getSessionUser, logIn, logOut, resendVerification, resetPassword, signUp, verifyEmail,
  SESSION_DAYS, type AuthDeps,
} from './service.js';
import { THROTTLES, networkOf, throttle } from './throttle.js';

declare module 'fastify' {
  interface FastifyRequest {
    me: Caller;
  }
}

export const SESSION_COOKIE = 'sl_session';

export const MESSAGES = {
  email: 'Enter a valid email address',
  password: passwordTooShort,
  passwordLong: 'Keep the password under 200 characters',
  passwordCharacter: "The password contains a character that can't be used",
  token: 'This verification link is not valid',
} as const;

const MAX_EMAIL = 254;
const MAX_PASSWORD = 200;

/** Trimmed, 1 to 254 characters, no NUL. Enough to look an address up without reaching the database with junk. */
const emailBounds = z.string(MESSAGES.email).trim()
  .min(1, MESSAGES.email).max(MAX_EMAIL, MESSAGES.email)
  .refine((v) => !v.includes('\0'), MESSAGES.email);

/** An address someone can be sent mail at: the bounds above and the mailer's own rule, so every address taken can be mailed. */
export const emailField = emailBounds.refine(isMailAddress, MESSAGES.email);

/** At most 200 characters and no NUL, on every route that takes a password. */
const passwordBounds = (tooShort: string, minLength: number) => z.string(tooShort)
  .min(minLength, tooShort)
  .max(MAX_PASSWORD, MESSAGES.passwordLong)
  .refine((v) => !v.includes('\0'), MESSAGES.passwordCharacter);

export const passwordField = passwordBounds(MESSAGES.password, PASSWORD_MIN_LENGTH);

/** The business (account) name follows the same rules as every other name. */
const accountNameField = z.unknown().transform((raw, ctx) => {
  const checked = checkName(raw, 'Business');
  if ('problem' in checked) {
    ctx.addIssue({ code: 'custom', message: checked.problem });
    return z.NEVER;
  }
  return checked.name;
});

/** Said under `name` when a person's name is too long: the words of every name check. */
export { MSG_NAME } from '../lib/common.js';

/**
 * A person's name as others see it, on sign-up, an invitation and joining. Optional: absent is undefined, and null or
 * blank is no name (null). Otherwise the rules of every name: trimmed, at most 80 characters, no control character.
 */
export const nameField = z.unknown().transform((raw, ctx): string | null => {
  if (raw === null || (typeof raw === 'string' && raw.trim() === '')) return null;
  const checked = checkName(raw, 'Your');
  if ('problem' in checked) {
    ctx.addIssue({ code: 'custom', message: checked.problem });
    return z.NEVER;
  }
  return checked.name;
}).optional();

const signUpBody = z.object({
  email: emailField,
  password: passwordField,
  accountName: accountNameField,
  name: nameField,
  timeZone: z.unknown().optional(),
});
const verifyBody = z.object({ token: z.string(MESSAGES.token).min(1, MESSAGES.token) });
const loginBody = z.object({
  email: emailBounds,
  password: passwordBounds('Enter your password', 1),
});

/** Forgot and resend: an address to look up, which must be one mail can be sent to. */
const addressBody = z.object({ email: emailField });
const resetBody = z.object({ password: passwordField });
const changeBody = z.object({
  current: passwordBounds(AUTH_MESSAGES.currentWrong, 1),
  password: passwordField,
});

export function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? 'body');
    fields[key] ??= issue.message;
  }
  throw new AppError('invalid', 'Some fields need attention', fields);
}

export async function requireUser(request: FastifyRequest, reply: FastifyReply, deps: Pick<AuthDeps, 'pool' | 'config'>): Promise<void> {
  const token = request.cookies[SESSION_COOKIE];
  const me = await getSessionUser(deps.pool, token);
  if (!me) throw new AppError('unauthenticated', 'Sign in to continue');
  // A session just renewed: the browser's copy of the cookie lasts as long.
  if (me.renewed) setSessionCookie(reply, deps.config, token!);
  // What the request asks to see an app as; only the app it names reads it, and only for its designers. The request's
  // log goes with the person, so a failure while finding their place in an app is logged with the request.
  const seeAs = seeAsOf(request.headers[SEE_AS_HEADER]);
  const { renewed: _renewed, ...person } = me;
  request.me = { ...person, ...(seeAs ? { seeAs } : {}), log: request.log };
}

export function setSessionCookie(reply: FastifyReply, config: AuthDeps['config'], token: string): void {
  reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions(config), maxAge: SESSION_DAYS * 24 * 60 * 60 });
}

function cookieOptions(config: AuthDeps['config']) {
  return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.cookieSecure };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isLoopback = (ip: string): boolean => LOOPBACK.has(ip) || networkOf(ip) === '127.0.0.1';

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): void {
  app.post('/api/auth/signup', async (req, reply) => {
    // Before the body is read, so a closed sign-up is never counted.
    if (!deps.signUpOpen) throw new AppError('forbidden', AUTH_MESSAGES.signUpClosed);
    const body = parse(signUpBody, req.body);
    // A visitor on this machine's own address (no proxy in front, as in development) is not counted. With a proxy trusted,
    // that is every visitor behind one that sends no X-Forwarded-For, and the limit is then off without anyone seeing it.
    if (!isLoopback(req.ip)) await throttle(deps.pool, THROTTLES.signUpNet, networkOf(req.ip));
    else if (deps.config.trustProxy) app.log.warn({}, 'a sign-up came from this machine itself with TRUST_PROXY on: the proxy must send X-Forwarded-For, or sign-ups are not limited');
    await throttle(deps.pool, THROTTLES.verifyMail, body.email);
    await signUp(deps, body);
    deps.mail.nudge();
    return reply.status(201).send({ ok: true });
  });

  app.post('/api/auth/verify', async (req, reply) => {
    const { token } = parse(verifyBody, req.body);
    await verifyEmail(deps, token);
    return reply.status(204).send();
  });

  app.post('/api/auth/forgot', async (req, reply) => {
    const { email } = parse(addressBody, req.body);
    // Counted for any address, so the refusal says nothing of who has an account.
    await throttle(deps.pool, THROTTLES.resetMail, email);
    await forgotPassword(deps, email);
    deps.mail.nudge();
    return reply.status(202).send({ ok: true });
  });

  app.post('/api/auth/reset', async (req, reply) => {
    const token = (req.body as { token?: unknown } | undefined)?.token;
    if (typeof token !== 'string' || token === '') throw new AppError('invalid', AUTH_MESSAGES.resetInvalid);
    const { password } = parse(resetBody, req.body);
    await resetPassword(deps, token, password);
    deps.mail.nudge();
    return reply.status(204).send();
  });

  app.post('/api/auth/resend-verification', async (req, reply) => {
    const { email } = parse(addressBody, req.body);
    await throttle(deps.pool, THROTTLES.verifyMail, email);
    await resendVerification(deps, email);
    deps.mail.nudge();
    return reply.status(202).send({ ok: true });
  });

  app.post('/api/account/password', { preHandler: app.requireUser }, async (req, reply) => {
    const { current, password } = parse(changeBody, req.body);
    await changePassword(deps, req.me, req.cookies[SESSION_COOKIE]!, current, password);
    deps.mail.nudge();
    return reply.status(204).send();
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = parse(loginBody, req.body);
    const { token } = await logIn(deps, body.email, body.password);
    setSessionCookie(reply, deps.config, token);
    return reply.status(200).send({ ok: true });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await logOut(deps, token);
    reply.clearCookie(SESSION_COOKIE, cookieOptions(deps.config));
    return reply.status(204).send();
  });

  app.get('/api/me', { preHandler: app.requireUser }, async (req): Promise<Me> => {
    const { userId, email, accountId, accountName, isOwner } = req.me;
    return { userId, email, accountId, accountName, isOwner };
  });
}
