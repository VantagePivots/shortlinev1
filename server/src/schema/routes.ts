import type { FastifyInstance } from 'fastify';
import type { FieldType } from '@shortline/shared';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { notFound } from '../lib/common.js';
import { authorize } from '../access/authorize.js';
import { resolveAppContext, resolveTableContext, type Caller } from '../access/context.js';
import { seenTables } from '../access/seen.js';
import { fileCounts } from '../files/meta.js';
import { storeError } from '../records/store.js';
import {
  addField, createTable, deleteField, deleteTable, renameTable, requireDesign, tableIdOfField, updateField, updateTable,
} from './service.js';

type Body = Record<string, unknown>;
const bodyOf = (body: unknown): Body => (body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : {});

export function registerSchemaRoutes(app: FastifyInstance, deps: { pool: Pool }): void {
  const { pool } = deps;
  const guard = { preHandler: app.requireUser };

  app.get<{ Params: { appId: string } }>('/api/apps/:appId/tables', guard, async (req) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    if (!(await authorize(ctx, 'view', null)).allowed) throw new AppError('forbidden', "You don't have access to this app");
    return seenTables(pool, ctx);
  });

  app.post<{ Params: { appId: string } }>('/api/apps/:appId/tables', guard, async (req, reply) => {
    const ctx = await resolveAppContext(pool, req.me, req.params.appId);
    const table = await createTable(pool, ctx, bodyOf(req.body).name as string);
    return reply.status(201).send(table);
  });

  app.patch<{ Params: { tableId: string } }>('/api/tables/:tableId', guard, async (req) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    const b = bodyOf(req.body);
    if (b.labelFieldId !== undefined) return updateTable(pool, ctx, req.params.tableId, { name: b.name, labelFieldId: b.labelFieldId });
    return renameTable(pool, ctx, req.params.tableId, b.name as string);
  });

  app.delete<{ Params: { tableId: string } }>('/api/tables/:tableId', guard, async (req, reply) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    await deleteTable(pool, ctx, req.params.tableId);
    return reply.status(204).send();
  });

  // What a delete would take with it: the table's attached files, in all and by field. It serves only the delete
  // questions, so it is authorized as those deletes are ('design'); a person who may only view is not told.
  app.get<{ Params: { tableId: string } }>('/api/tables/:tableId/files/count', guard, async (req) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    await requireDesign(ctx, table.id, 'read');
    try {
      return await fileCounts(pool, ctx.accountId, table.id);
    } catch (err) {
      throw storeError(err, app.log, 'files');
    }
  });

  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/fields', guard, async (req, reply) => {
    const { ctx } = await resolveTableContext(pool, req.me, req.params.tableId);
    const b = bodyOf(req.body);
    const field = await addField(pool, ctx, req.params.tableId, {
      name: b.name as string,
      type: b.type as FieldType,
      ...(b.required !== undefined ? { required: b.required as boolean } : {}),
      ...(b.options !== undefined ? { options: b.options as string[] } : {}),
      ...(b.config !== undefined ? { config: b.config } : {}),
    });
    return reply.status(201).send(field);
  });

  /**
   * The caller's context for the table a field belongs to; not_found for any id that names no field, and for a field
   * the caller's role hides, which is as an id that names nothing to them.
   */
  async function fieldContext(req: { me: Caller }, fieldId: string) {
    const tableId = await tableIdOfField(pool, fieldId);
    if (!tableId) throw notFound();
    const { ctx, table } = await resolveTableContext(pool, req.me, tableId);
    if ((await authorize(ctx, 'view', table.id)).hiddenFieldIds.has(fieldId.toLowerCase())) throw notFound();
    return ctx;
  }

  app.patch<{ Params: { fieldId: string } }>('/api/fields/:fieldId', guard, async (req) => {
    const ctx = await fieldContext(req, req.params.fieldId);
    return updateField(pool, ctx, req.params.fieldId, bodyOf(req.body));
  });

  app.delete<{ Params: { fieldId: string } }>('/api/fields/:fieldId', guard, async (req, reply) => {
    const ctx = await fieldContext(req, req.params.fieldId);
    await deleteField(pool, ctx, req.params.fieldId);
    return reply.status(204).send();
  });
}
