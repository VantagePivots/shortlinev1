import type { FastifyInstance } from 'fastify';
import type { ReadGate } from '../records/readGate.js';
import type { FormView } from '@shortline/shared';
import { accountTimeZone } from '../accounts/timeZone.js';
import { authorize, isSeeingAs, seeingAsRefusal } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext, type Caller } from '../access/context.js';
import type { Pool } from '../db.js';
import { notFound } from '../lib/common.js';
import { valuesOf, versionOf } from '../records/routes.js';
import { RecordStore } from '../records/store.js';
import type { WriteWatcher } from '../records/watch.js';
import { createThroughForm, updateThroughForm } from './records.js';
import { createForm, deleteForm, listAppForms, listForms, readForm, tableIdOfForm, updateForm } from './service.js';

// A body that is not an object is treated as an empty one; the service answers what is missing.
const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

export function registerFormRoutes(app: FastifyInstance, deps: { pool: Pool; outbox: WriteWatcher; reads: ReadGate }): void {
  const { pool } = deps;
  const store = new RecordStore(pool, authorize, { log: app.log, watch: deps.outbox, reads: deps.reads });
  const guard = { preHandler: app.requireUser };

  /** The caller's context for the table a form belongs to; not_found for any id that names no form. */
  async function formContext(me: Caller, formId: string) {
    const tableId = await tableIdOfForm(pool, formId);
    if (!tableId) throw notFound();
    return (await resolveTableContext(pool, me, tableId)).ctx;
  }

  // Viewing a table's forms is authorized as 'view' of the table (inside the service).
  app.get<{ Params: { tableId: string } }>('/api/tables/:tableId/forms', guard, async (req) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    return listForms(pool, ctx, req.params.tableId, app.log);
  });

  // Designing: authorized as 'design' of the table (inside the service), like the field routes.
  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/forms', guard, async (req, reply) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    const form = await createForm(pool, store, ctx, req.params.tableId, bodyOf(req.body));
    return reply.status(201).send(form);
  });

  app.get<{ Params: { appId: string } }>('/api/apps/:appId/forms', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    return listAppForms(pool, ctx, app.log);
  });

  app.get<{ Params: { formId: string } }>('/api/forms/:formId', guard, async (req): Promise<FormView> => {
    const ctx = await formContext(req.me, req.params.formId);
    const { form, table } = await readForm(pool, store, ctx, req.params.formId);
    return { form, table, timeZone: await accountTimeZone(pool, ctx.accountId) };
  });

  app.patch<{ Params: { formId: string } }>('/api/forms/:formId', guard, async (req) => {
    const ctx = await formContext(req.me, req.params.formId);
    return updateForm(pool, store, ctx, req.params.formId, bodyOf(req.body));
  });

  app.delete<{ Params: { formId: string } }>('/api/forms/:formId', guard, async (req, reply) => {
    const ctx = await formContext(req.me, req.params.formId);
    await deleteForm(pool, ctx, req.params.formId, app.log);
    return reply.status(204).send();
  });

  // Records through a custom form. The default form has none of these: it saves through the record routes.
  app.post<{ Params: { formId: string } }>('/api/forms/:formId/records', guard, async (req, reply) => {
    const ctx = await formContext(req.me, req.params.formId);
    // Seeing the app as a role, nothing is changed: told so before anything of the body is looked at.
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    const created = await createThroughForm(pool, store, ctx, req.params.formId, valuesOf(req.body));
    return reply.status(201).send(created);
  });

  app.patch<{ Params: { formId: string; recordId: string } }>('/api/forms/:formId/records/:recordId', guard, async (req) => {
    const ctx = await formContext(req.me, req.params.formId);
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    const values = valuesOf(req.body);
    return updateThroughForm(pool, store, ctx, req.params.formId, req.params.recordId, versionOf(req.body), values);
  });
}
