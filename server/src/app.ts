import Fastify, { type FastifyInstance } from 'fastify';
import type { ApiError } from '@shortline/shared';
import type { Config } from './config.js';
import type { Pool } from './db.js';
import { AppError } from './errors.js';
import type { Mailer } from './mail/mailer.js';

export interface AppDeps {
  pool: Pool;
  mailer: Mailer;
  config: Config;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: false });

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

  return app;
}
