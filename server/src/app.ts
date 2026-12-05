import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { ApiError } from '@shortline/shared';
import type { Config } from './config.js';
import type { Pool } from './db.js';
import { AppError } from './errors.js';
import { registerAuthRoutes, requireUser } from './auth/routes.js';
import { registerAppRoutes } from './apps/routes.js';
import { registerSchemaRoutes } from './schema/routes.js';
import { registerRecordRoutes } from './records/routes.js';
import { registerAccountRoutes } from './accounts/routes.js';
import type { Mailer } from './mail/mailer.js';

export interface AppDeps {
  pool: Pool;
  mailer: Mailer;
  config: Config;
}

declare module 'fastify' {
  interface FastifyInstance {
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  app.register(cookie);
  app.decorateRequest('me');
  app.decorate('requireUser', (req: FastifyRequest, reply: FastifyReply) => requireUser(req, reply, deps.pool));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      const body: ApiError = {
        error: { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) },
      };
      return reply.status(err.status).send(body);
    }
    req.log.error({ err }, 'unhandled error');
    const body: ApiError = { error: { code: 'invalid', message: 'Something went wrong' } };
    return reply.status(500).send(body);
  });

  app.get('/api/health', async () => {
    await deps.pool.query('select 1');
    return { ok: true };
  });

  // Development only: lets the browser check reach the emailed links without a mail server.
  if (process.env.NODE_ENV !== 'production') {
    app.get('/api/dev/last-email', async (req) => {
      const to = (req.query as { to?: unknown }).to;
      const sent = (deps.mailer as { sent?: Array<{ to: string; subject: string; text: string }> }).sent;
      const last = typeof to === 'string' ? sent?.findLast((m) => m.to === to) : undefined;
      if (!last) throw new AppError('not_found', 'No email for that address');
      return { to: last.to, subject: last.subject, text: last.text };
    });
  }

  app.register(async (instance) => registerAuthRoutes(instance, deps));

  app.register(async (instance) => registerAccountRoutes(instance, deps));
  app.register(async (instance) => registerAppRoutes(instance, deps));
  app.register(async (instance) => registerSchemaRoutes(instance, deps));
  app.register(async (instance) => registerRecordRoutes(instance, deps));

  return app;
}
