import type { FastifyInstance } from 'fastify';
import { resolveAppContext, type Caller } from '../access/context.js';
import type { Pool } from '../db.js';
import type { ReadGate } from '../records/readGate.js';
import { notFound } from '../lib/common.js';
import { appIdOfRole, createRole, deleteRole, listRoles, readRole, updateRole } from './service.js';

// A body that is not an object is treated as an empty one; the service answers what is missing.
const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

export function registerRoleRoutes(app: FastifyInstance, deps: { pool: Pool; reads: ReadGate }): void {
  const { pool, reads } = deps;
  const guard = { preHandler: app.requireUser };

  /** The caller's context for the app a role belongs to; not_found for any id that names no role. */
  async function roleContext(me: Caller, roleId: string) {
    const appId = await appIdOfRole(pool, roleId, app.log);
    if (!appId) throw notFound();
    return resolveAppContext(pool, me, appId);
  }

  app.get<{ Params: { appId: string } }>('/api/apps/:appId/roles', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    return listRoles(pool, ctx, app.log);
  });

  app.post<{ Params: { appId: string } }>('/api/apps/:appId/roles', guard, async (req, reply) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    const role = await createRole(pool, ctx, bodyOf(req.body), app.log, reads);
    return reply.status(201).send(role);
  });

  app.get<{ Params: { roleId: string } }>('/api/roles/:roleId', guard, async (req) => {
    const ctx = await roleContext(req.me, req.params.roleId);
    return readRole(pool, ctx, req.params.roleId, app.log, reads);
  });

  app.patch<{ Params: { roleId: string } }>('/api/roles/:roleId', guard, async (req) => {
    const ctx = await roleContext(req.me, req.params.roleId);
    return updateRole(pool, ctx, req.params.roleId, bodyOf(req.body), app.log, reads);
  });

  app.delete<{ Params: { roleId: string } }>('/api/roles/:roleId', guard, async (req, reply) => {
    const ctx = await roleContext(req.me, req.params.roleId);
    await deleteRole(pool, ctx, req.params.roleId, app.log);
    return reply.status(204).send();
  });
}
