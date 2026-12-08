import type { FastifyInstance } from 'fastify';
import type { ReadGate } from '../records/readGate.js';
import { TEMPLATE_MESSAGES } from '@shortline/shared/templates';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { authorize, isSeeingAs, seeingAsRefusal } from '../access/authorize.js';
import { resolveAppContext, type Caller } from '../access/context.js';
import { requireOpenAccount } from '../billing/gate.js';
import { appMembers, appPeople, setMemberRole } from '../accounts/people.js';
import { isUuid, notFound, validateName } from '../lib/common.js';
import { RecordStore, storeError } from '../records/store.js';
import type { WriteWatcher } from '../records/watch.js';
import { requireDesign } from '../schema/service.js';
import { applyTemplate, summaryOf } from '../templates/apply.js';
import { examplesState, removeExamples } from '../templates/examples.js';
import { TEMPLATES, templateOf } from '../templates/index.js';
import { readHome, saveHome } from './home.js';
import {
  addAdmin, createApp, deleteApp, listAdmins, listApps, removeAdmin, renameApp,
} from './service.js';

const nameOf = (body: unknown): unknown => (body as { name?: unknown } | null | undefined)?.name;
const templateIn = (body: unknown): unknown => (body as { template?: unknown } | null | undefined)?.template;

export function registerAppRoutes(app: FastifyInstance, deps: { pool: Pool; outbox: WriteWatcher; reads: ReadGate }): void {
  const { pool } = deps;
  const store = new RecordStore(pool, authorize, { log: app.log, watch: deps.outbox, reads: deps.reads });
  const guard = { preHandler: app.requireUser };

  app.get('/api/templates', guard, async () => TEMPLATES.map(summaryOf));

  app.get('/api/apps', guard, async (req) => {
    try {
      return await listApps(pool, req.me);
    } catch (err) {
      throw storeError(err, app.log, 'apps');
    }
  });

  app.post('/api/apps', guard, async (req, reply) => {
    if (!req.me.isOwner) throw new AppError('forbidden', 'Only the account owner can create apps');
    await requireOpenAccount(pool, req.me);
    const name = validateName(nameOf(req.body), 'App');
    const sent = templateIn(req.body);
    if (sent === undefined || sent === null) return reply.status(201).send(await createApp(pool, req.me.accountId, name));
    const template = templateOf(sent);
    if (!template) throw new AppError('invalid', 'Some fields need attention', { template: TEMPLATE_MESSAGES.unknown });
    const { app: created } = await applyTemplate(pool, store, req.me, template, name);
    return reply.status(201).send(created);
  });

  // The example records a template made: how many this person can see, and their removal by the app's designers.
  app.get<{ Params: { appId: string } }>('/api/apps/:appId/examples', guard, async (req) =>
    examplesState(pool, store, await resolveAppContext(pool, req.me, req.params.appId)));

  app.post<{ Params: { appId: string } }>('/api/apps/:appId/examples/remove', guard, async (req) =>
    removeExamples(pool, store, await resolveAppContext(pool, req.me, req.params.appId)));

  app.patch<{ Params: { appId: string } }>('/api/apps/:appId', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    await requireDesign(ctx, null);
    return renameApp(pool, ctx.appId, validateName(nameOf(req.body), 'App'));
  });

  app.delete<{ Params: { appId: string } }>('/api/apps/:appId', guard, async (req, reply) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    await requireDesign(ctx, null);
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    if (ctx.role !== 'owner') throw new AppError('forbidden', 'Only the account owner can delete apps');
    await deleteApp(pool, ctx.appId);
    return reply.status(204).send();
  });

  // The people of the app, for anyone who can open it: whom a person field may name.
  app.get<{ Params: { appId: string } }>('/api/apps/:appId/people', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    const decision = await authorize(ctx, 'view', null);
    if (!decision.allowed) throw new AppError('forbidden', "You don't have access to this app");
    try {
      return await appPeople(pool, ctx.accountId, ctx.appId);
    } catch (err) {
      throw storeError(err, app.log, 'people');
    }
  });

  // Every person of the account with their place in the app, for its designers; and a change of one person's place.
  app.get<{ Params: { appId: string } }>('/api/apps/:appId/members', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    try {
      return await appMembers(pool, ctx);
    } catch (err) {
      throw storeError(err, app.log, 'members');
    }
  });

  app.put<{ Params: { appId: string; userId: string } }>('/api/apps/:appId/members/:userId', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    try {
      return await setMemberRole(pool, ctx, req.params.userId, req.body);
    } catch (err) {
      throw storeError(err, app.log, 'members');
    }
  });

  // The reports the app's home page shows: read by anyone who can open the app, changed by its designers.
  app.get<{ Params: { appId: string } }>('/api/apps/:appId/home', guard, async (req) =>
    readHome(pool, await resolveAppContext(pool, req.me, req.params.appId), app.log));

  app.put<{ Params: { appId: string } }>('/api/apps/:appId/home', guard, async (req) =>
    saveHome(pool, await resolveAppContext(pool, req.me, req.params.appId), req.body, app.log));

  // The App admins, for the owner's page. A role holder, or a designer seeing the app as a role, is refused as for any
  // design read; an App admin is told who changes them.
  app.get<{ Params: { appId: string } }>('/api/apps/:appId/admins', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    if (ctx.member) throw new AppError('forbidden', "You don't have access to this app");
    if (ctx.role !== 'owner') throw new AppError('forbidden', 'Only the account owner can change app admins');
    return listAdmins(pool, ctx.appId);
  });

  async function ownerAdminTarget(req: { me: Caller; params: { appId: string; userId: string } }) {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    if (ctx.role !== 'owner') throw new AppError('forbidden', 'Only the account owner can change app admins');
    const { userId } = req.params;
    if (!isUuid(userId)) throw notFound();
    const found = await pool.query('select 1 from core.users where id = $1 and account_id = $2', [userId, ctx.accountId]);
    if (!found.rowCount) throw notFound();
    return { appId: ctx.appId, userId };
  }

  app.put<{ Params: { appId: string; userId: string } }>('/api/apps/:appId/admins/:userId', guard, async (req, reply) => {
    const t = await ownerAdminTarget(req);
    await addAdmin(pool, t.appId, t.userId);
    return reply.status(204).send();
  });

  app.delete<{ Params: { appId: string; userId: string } }>('/api/apps/:appId/admins/:userId', guard, async (req, reply) => {
    const t = await ownerAdminTarget(req);
    await removeAdmin(pool, t.appId, t.userId);
    return reply.status(204).send();
  });
}
