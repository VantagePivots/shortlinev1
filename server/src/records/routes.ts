import type { FastifyInstance } from 'fastify';
import type { ReadGate } from './readGate.js';
import type { Pool } from '../db.js';
import { AppError } from '../errors.js';
import { authorize, isSeeingAs, seeingAsRefusal } from '../access/authorize.js';
import { resolveTableContext } from '../access/context.js';
import { seenTable } from '../access/seen.js';
import { RecordStore, type ListOptions } from './store.js';
import type { WriteWatcher } from './watch.js';

const invalidBody = () => new AppError('invalid', 'Some fields need attention');
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A record body's `values`; a body without an object there is refused as a whole. */
export function valuesOf(body: unknown): Record<string, unknown> {
  if (!isObject(body) || !isObject(body.values)) throw invalidBody();
  return body.values;
}

/** A change body's `version`; one that is not a number is refused as a whole. The store checks the number itself. */
export function versionOf(body: unknown): number {
  const version = isObject(body) ? body.version : undefined;
  if (typeof version !== 'number') throw invalidBody();
  return version;
}

function listOptions(query: Record<string, unknown>): ListOptions {
  const opts: ListOptions = {};
  const { limit, cursor, sort, dir, search, linkField, linkedTo } = query;
  // All-digit text becomes a number; anything else goes to the store as-is so its own check refuses it.
  if (limit !== undefined) opts.limit = typeof limit === 'string' && /^\d+$/.test(limit) ? Number(limit) : (limit as number);
  if (cursor !== undefined) opts.cursor = cursor as string;
  if (sort !== undefined) opts.sort = sort as string;
  // Handed over exactly as parsed (a repeated parameter arrives as an array); the store checks them.
  if (search !== undefined) opts.search = search;
  if (linkField !== undefined) opts.linkField = linkField;
  if (linkedTo !== undefined) opts.linkedTo = linkedTo;
  if (dir !== undefined) {
    if (dir !== 'asc' && dir !== 'desc') throw new AppError('invalid', 'Sort direction must be asc or desc');
    opts.dir = dir;
  }
  return opts;
}

export function registerRecordRoutes(app: FastifyInstance, deps: { pool: Pool; outbox: WriteWatcher; reads: ReadGate }): void {
  const { pool } = deps;
  const store = new RecordStore(pool, authorize, { log: app.log, watch: deps.outbox, reads: deps.reads });
  const guard = { preHandler: app.requireUser };

  app.get<{ Params: { tableId: string } }>('/api/tables/:tableId', guard, async (req) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    return seenTable(ctx, table);
  });

  app.get<{ Params: { tableId: string }; Querystring: Record<string, unknown> }>(
    '/api/tables/:tableId/records', guard, async (req) => {
      const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
      return store.list(ctx, table, listOptions(req.query));
    });

  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/records', guard, async (req, reply) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    // Seeing the app as a role, nothing is changed: told so before anything of the body is looked at.
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    const created = await store.create(ctx, table, valuesOf(req.body));
    return reply.status(201).send(created);
  });

  app.get<{ Params: { tableId: string; id: string } }>('/api/tables/:tableId/records/:id', guard, async (req) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    return store.get(ctx, table, req.params.id);
  });

  app.patch<{ Params: { tableId: string; id: string } }>('/api/tables/:tableId/records/:id', guard, async (req) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    const values = valuesOf(req.body);
    return store.update(ctx, table, req.params.id, versionOf(req.body), values);
  });

  // Many records at once, named by their ids in the body (at most 500): one transaction, all or none.
  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/records/delete', guard, async (req) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    return store.deleteMany(ctx, table, isObject(req.body) ? req.body.ids : undefined);
  });

  // One field given one value on all of the records.
  app.post<{ Params: { tableId: string } }>('/api/tables/:tableId/records/change', guard, async (req) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    if (isSeeingAs(ctx)) throw seeingAsRefusal();
    const body = isObject(req.body) ? req.body : {};
    return store.changeMany(ctx, table, body.ids, body.fieldId, body.value);
  });

  app.delete<{ Params: { tableId: string; id: string } }>('/api/tables/:tableId/records/:id', guard, async (req, reply) => {
    const { ctx, table } = await resolveTableContext(pool, req.me, req.params.tableId);
    await store.delete(ctx, table, req.params.id);
    return reply.status(204).send();
  });
}
