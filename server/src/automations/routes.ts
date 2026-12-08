import { setTimeout as sleep } from 'node:timers/promises';
import type { ReadGate } from '../records/readGate.js';
import type { FastifyInstance } from 'fastify';
import type { AutomationView, Me, RunEntry, RunPage } from '@shortline/shared';
import { isDay } from '@shortline/shared/dates';
import { accountTimeZone } from '../accounts/timeZone.js';
import { authorize } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext } from '../access/context.js';
import type { Config } from '../config.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { MSG_UNREADABLE, isUuid, notFound } from '../lib/common.js';
import { RecordStore } from '../records/store.js';
import { appIdOfRun, listRuns, readRun, runAgain } from './log.js';
import type { Outbox } from './outbox.js';
import {
  appIdOfAutomation, createAutomation, deleteAutomation, listAutomations, readAutomation, reorderAutomations, updateAutomation,
} from './service.js';
import { tickWindow } from './tick.js';
import type { Worker } from './worker.js';

/** How long `settle` waits for an app's runs, and how often it looks. */
const SETTLE_MS = 10_000;
const SETTLE_EVERY_MS = 50;
const STILL_GOING = 'Runs are still going. Try again.';

/** An instant as ISO 8601 writes it, with its offset: `2026-12-11T13:59:00Z`; a day the calendar has, and a time a clock shows. */
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const instantOf = (v: unknown): Date | null => {
  const parts = typeof v === 'string' ? INSTANT.exec(v) : null;
  if (!parts || !isDay(parts[1])) return null;
  const at = new Date(v as string);
  return Number.isNaN(at.getTime()) ? null : at;
};
/** The field message of a body with no app's id where one is needed. */
const APP_ID = 'Choose an app';

// A body that is not an object is treated as an empty one; the service answers what is missing.
const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

/**
 * The automation routes and the run log's. Each resolves the caller's context as its path names it (the app, the table,
 * or the app the automation or run belongs to) and leaves to the service whether they may design the app. `outbox` is
 * told of a run queued again, so `worker`, when it is this process's, takes it at once; `worker` is otherwise only
 * drained or nudged by the dev routes.
 */
export function registerAutomationRoutes(
  app: FastifyInstance, deps: { pool: Pool; outbox: Outbox; worker?: Worker; config: Pick<Config, 'devMode'>; reads: ReadGate },
): void {
  const { pool, outbox, worker } = deps;
  const store = new RecordStore(pool, authorize, { log: app.log, reads: deps.reads });
  const guard = { preHandler: app.requireUser };

  /** The caller's context for the app an automation belongs to; not_found for any id that names no automation. */
  async function contextOfAutomation(me: Me, automationId: string) {
    const appId = await appIdOfAutomation(pool, automationId, app.log);
    if (!appId) throw notFound();
    return resolveAppContext(pool, me, appId);
  }

  app.get<{ Params: { appId: string } }>('/api/apps/:appId/automations', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    return listAutomations(pool, ctx, app.log);
  });

  app.put<{ Params: { appId: string } }>('/api/apps/:appId/automations/order', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    return reorderAutomations(pool, ctx, bodyOf(req.body), app.log);
  });

  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/automations', guard, async (req, reply) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    const automation = await createAutomation(pool, store, ctx, req.params.tableId, bodyOf(req.body));
    return reply.status(201).send(automation);
  });

  app.get<{ Params: { automationId: string } }>('/api/automations/:automationId', guard, async (req): Promise<AutomationView> => {
    const ctx = await contextOfAutomation(req.me, req.params.automationId);
    const { automation, table } = await readAutomation(pool, store, ctx, req.params.automationId);
    return { automation, table, timeZone: await accountTimeZone(pool, ctx.accountId) };
  });

  app.patch<{ Params: { automationId: string } }>('/api/automations/:automationId', guard, async (req) => {
    const ctx = await contextOfAutomation(req.me, req.params.automationId);
    return updateAutomation(pool, store, ctx, req.params.automationId, bodyOf(req.body));
  });

  app.delete<{ Params: { automationId: string } }>('/api/automations/:automationId', guard, async (req, reply) => {
    const ctx = await contextOfAutomation(req.me, req.params.automationId);
    await deleteAutomation(pool, ctx, req.params.automationId, app.log);
    return reply.status(204).send();
  });

  /** The caller's context for the app a run belongs to; not_found for any id that names no run. */
  async function contextOfRun(me: Me, runId: string) {
    const appId = await appIdOfRun(pool, runId, app.log);
    if (!appId) throw notFound();
    return resolveAppContext(pool, me, appId);
  }

  app.get<{ Params: { appId: string } }>('/api/apps/:appId/automation-runs', guard, async (req): Promise<RunPage> => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    return listRuns(pool, store, ctx, req.query as Record<string, unknown>);
  });

  app.get<{ Params: { runId: string } }>('/api/automation-runs/:runId', guard, async (req): Promise<RunEntry> => {
    const ctx = await contextOfRun(req.me, req.params.runId);
    return readRun(pool, store, ctx, req.params.runId);
  });

  app.post<{ Params: { runId: string } }>('/api/automation-runs/:runId/again', guard, async (req): Promise<RunEntry> => {
    const ctx = await contextOfRun(req.me, req.params.runId);
    return runAgain(pool, store, ctx, req.params.runId, outbox);
  });

  // Only with SHORTLINE_DEV=1: lets the browser checks wait until what an app's saves set off has run. It runs what is
  // waiting with this process's worker, then looks again until no run of the app is going or due, for ten seconds at most.
  if (deps.config.devMode && worker) {
    const going = worker;
    app.post('/api/dev/automations/settle', async (req): Promise<{ ran: number }> => {
      const appId = bodyOf(req.body).appId;
      if (!isUuid(appId)) throw new AppError('invalid', MSG_UNREADABLE, { appId: APP_ID });
      const until = Date.now() + SETTLE_MS;
      let ran = 0;
      for (;;) {
        ran += await going.drain();
        const { rows } = await pool.query<{ n: number }>(
          `select count(*)::int as n from core.automation_runs
            where app_id = $1 and (status = 'running' or (status = 'queued' and run_after <= now()))`,
          [appId],
        );
        if (rows[0]!.n === 0) return { ran };
        if (Date.now() >= until) throw new AppError('busy', STILL_GOING);
        await sleep(SETTLE_EVERY_MS);
      }
    });

    // Lets the browser checks bring a morning round without waiting for it: queues what fell due for one app after `from`
    // and up to `to`, as a tick would, each automation and day once, and tells this process's worker.
    app.post('/api/dev/automations/tick', async (req): Promise<{ queued: number }> => {
      const body = bodyOf(req.body);
      const from = instantOf(body.from);
      const to = instantOf(body.to);
      // A window that ends before it starts is a mistake of the caller's, not an empty one.
      if (!isUuid(body.appId) || !from || !to || from > to) throw new AppError('invalid', MSG_UNREADABLE);
      const queued = await tickWindow(pool, app.log, from, to, body.appId);
      going.nudge();
      return { queued };
    });
  }
}
