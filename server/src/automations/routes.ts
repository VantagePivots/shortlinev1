import type { FastifyInstance } from 'fastify';
import type { AutomationView, Me } from '@shortline/shared';
import { accountTimeZone } from '../accounts/timeZone.js';
import { authorize } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext } from '../access/context.js';
import type { Pool } from '../db.js';
import { notFound } from '../lib/common.js';
import { RecordStore } from '../records/store.js';
import {
  appIdOfAutomation, createAutomation, deleteAutomation, listAutomations, readAutomation, reorderAutomations, updateAutomation,
} from './service.js';

// A body that is not an object is treated as an empty one; the service answers what is missing.
const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

/**
 * The automation routes. Each resolves the caller's context as its path names it (the app, the table, or the app the
 * automation belongs to) and leaves to the service whether they may design the app.
 */
export function registerAutomationRoutes(app: FastifyInstance, deps: { pool: Pool }): void {
  const { pool } = deps;
  const store = new RecordStore(pool, authorize, { log: app.log });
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
}
