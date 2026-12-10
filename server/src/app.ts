import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { ApiError } from '@tabulary/shared';
import type { Config } from './config.js';
import type { Pool } from './db.js';
import { AppError } from './errors.js';
import { registerAuthRoutes, requireUser } from './auth/routes.js';
import { registerAppRoutes } from './apps/routes.js';
import { registerSchemaRoutes } from './schema/routes.js';
import { registerRecordRoutes } from './records/routes.js';
import { registerFormRoutes } from './forms/routes.js';
import { registerAccountRoutes } from './accounts/routes.js';
import { registerFileRoutes } from './files/routes.js';
import { uploadReceiver } from './files/receive.js';
import { registerImportRoutes } from './import/routes.js';
import { registerReportRoutes } from './reports/routes.js';
import { registerRoleRoutes } from './roles/routes.js';
import { registerAutomationRoutes } from './automations/routes.js';
import { setPublicUrl } from './billing/counts.js';
import { registerBillingRoutes } from './billing/routes.js';
import type { Billing } from './billing/start.js';
import { Outbox } from './automations/outbox.js';
import type { Worker } from './automations/worker.js';
import { MSG_UNREADABLE } from './lib/common.js';
import { MemoryMailer, type Mailer } from './mail/mailer.js';
import type { FileStore } from './files/store.js';
import type { HealthCheck } from './health.js';
import type { ReadGate } from './records/readGate.js';
import { webFiles } from './webfiles.js';

export interface AppDeps {
  pool: Pool;
  mailer: Mailer;
  config: Config;
  /** Where attached files' bytes are kept. */
  files: FileStore;
  /** How long an upload may wait for more of its body (UPLOAD_IDLE_MS in files/receive.ts unless given). */
  uploadIdleMs?: number;
  /** How long an upload may take in all (UPLOAD_DEADLINE_MS in files/receive.ts unless given). */
  uploadDeadlineMs?: number;
  /** Where a report's file is made before it is sent (the system's temporary directory unless given). */
  exportDir?: string;
  /** Where a record write queues its automations' runs (one for the pool unless given). */
  outbox?: Outbox;
  /** The process's worker: never started here; only the dev route `settle` drains it. */
  worker?: Worker;
  /** The process's mail worker: never started here. A route that queued mail nudges it; the dev email route drains it. */
  mail: { nudge(): void; drain(): Promise<number> };
  /** The process's billing: its payment provider and the pass that applies what the provider tells. Never started here. */
  billing: Billing;
  /** Asks the database, on a connection kept for nothing else, whether it answers. */
  health: HealthCheck;
  /** Limits how many record reads one account runs at once. */
  reads: ReadGate;
  /** False while sign-up is closed (see `signUpClosedBecause`): the server still serves everyone who has an account. */
  signUpOpen: boolean;
}

declare module 'fastify' {
  interface FastifyInstance {
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export interface BuildOptions {
  /** Log requests and unexpected errors. On in main.ts, off in tests. */
  logger?: boolean;
}

const MSG_TOO_LARGE = 'That request is too large';

/** A client-side error raised by Fastify itself (bad JSON, empty body, too large, wrong content type). */
function clientStatus(err: unknown): number | null {
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status <= 499 ? status : null;
}

export function buildApp(deps: AppDeps, opts: BuildOptions = {}): FastifyInstance {
  // One hop: the proxy's own entry (the last of X-Forwarded-For) is the visitor; what a client wrote before it is not believed.
  const trustProxy = deps.config.trustProxy ? (_address: string, hop: number) => hop < 1 : false;
  const app = Fastify({ logger: opts.logger ?? false, trustProxy });

  app.register(cookie);
  app.decorateRequest('me');
  app.decorate('requireUser', (req: FastifyRequest, reply: FastifyReply) => requireUser(req, reply, deps));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      const body: ApiError = {
        error: { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) },
      };
      return reply.status(err.status).send(body);
    }
    const status = clientStatus(err);
    if (status !== null) {
      const body: ApiError = { error: { code: 'invalid', message: status === 413 ? MSG_TOO_LARGE : MSG_UNREADABLE } };
      return reply.status(status).send(body);
    }
    // The cause goes to the log only; the answer never carries it.
    req.log.error({ err }, 'unhandled error');
    const body: ApiError = { error: { code: 'invalid', message: 'Something went wrong' } };
    return reply.status(500).send(body);
  });

  // The web app's files when this server gives them (WEB_DIR); every other address that is not a route is a plain not found.
  const webFile = deps.config.webDir === null ? null : webFiles(deps.config.webDir, deps.config.publicUrl.startsWith('https://'));
  app.setNotFoundHandler(async (req, reply) => {
    if (webFile !== null && (await webFile(req, reply))) return reply;
    const body: ApiError = { error: { code: 'not_found', message: 'Not found' } };
    return reply.status(404).send(body);
  });

  app.get('/api/health', async () => {
    if (!(await deps.health.ok())) throw new AppError('busy', "The database can't be reached right now.");
    return { ok: true };
  });

  // Only with TABULARY_DEV=1: lets the browser check reach the emailed links without a mail server.
  if (deps.config.devMode) {
    app.get('/api/dev/last-email', async (req) => {
      const to = (req.query as { to?: unknown }).to;
      // What is waiting is sent first, so a mail queued a moment ago is there to read.
      await deps.mail.drain();
      const sent = deps.mailer instanceof MemoryMailer ? deps.mailer.sent : undefined;
      const last = typeof to === 'string' ? sent?.findLast((m) => m.to === to) : undefined;
      if (!last) throw new AppError('not_found', 'No email for that address');
      return { to: last.to, subject: last.subject, text: last.text, ...(last.fromName === undefined ? {} : { fromName: last.fromName }) };
    });
    // Lets the browser check have an address's mail refused, as a provider refuses one, and accepted again.
    app.put('/api/dev/mail-refused', async (req, reply) => {
      const { to, refused } = (req.body ?? {}) as { to?: unknown; refused?: unknown };
      if (typeof to !== 'string' || typeof refused !== 'boolean') throw new AppError('invalid', MSG_UNREADABLE);
      if (deps.mailer instanceof MemoryMailer) {
        const { refusing } = deps.mailer;
        if (refused) refusing.add(to);
        else for (const address of refusing) if (address.toLowerCase() === to.toLowerCase()) refusing.delete(address);
      }
      return reply.status(204).send();
    });
  }

  setPublicUrl(deps.config.publicUrl);
  app.register(async (instance) => registerAuthRoutes(instance, deps));
  app.register(async (instance) => registerBillingRoutes(instance, deps));

  app.register(async (instance) => registerAccountRoutes(instance, deps));
  // Every route that writes records queues the runs of the automations they set off here.
  const outbox = deps.outbox ?? new Outbox(deps.pool);
  app.register(async (instance) => registerAppRoutes(instance, { ...deps, outbox }));
  app.register(async (instance) => registerSchemaRoutes(instance, deps));
  app.register(async (instance) => registerRecordRoutes(instance, { ...deps, outbox }));
  app.register(async (instance) => registerFormRoutes(instance, { ...deps, outbox }));
  // One receiver for every upload, so a person's uploads at once are counted together, whatever they are sent for.
  const receiver = uploadReceiver({ pool: deps.pool, files: deps.files, log: app.log, idleMs: deps.uploadIdleMs, deadlineMs: deps.uploadDeadlineMs });
  app.register(async (instance) => registerFileRoutes(instance, { ...deps, receiver }));
  app.register(async (instance) => registerImportRoutes(instance, { ...deps, receiver, outbox }));
  app.register(async (instance) => registerReportRoutes(instance, deps));
  app.register(async (instance) => registerRoleRoutes(instance, deps));
  app.register(async (instance) => registerAutomationRoutes(instance, { ...deps, outbox }));

  return app;
}
