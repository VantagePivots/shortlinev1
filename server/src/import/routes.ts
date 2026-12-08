// The import's routes. A file is uploaded for a table or for a new table of an app by the upload receiver every upload
// goes through (files/receive.ts), counted with the person's other uploads: who may import is asked before any byte of
// the body is read, and a file that cannot be kept as an import leaves nothing behind. An import is then read back by
// its uploader alone, read again another way, checked line by line against its table, run (its ready lines added, once),
// or discarded; the file of the lines its last check found not ready is sent to its uploader as a report's export is sent.
import type { ReadGate } from '../records/readGate.js';
import { fileKind } from '@shortline/shared/files';
import { IMPORT_LIMITS, IMPORT_MESSAGES } from '@shortline/shared/import';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authorize } from '../access/authorize.js';
import type { Pool } from '../db.js';
import type { FilesLog } from '../files/meta.js';
import type { ReceiveOptions, UploadReceiver } from '../files/receive.js';
import { contentDisposition } from '../files/routes.js';
import type { FileStore } from '../files/store.js';
import { RecordStore } from '../records/store.js';
import type { WriteWatcher } from '../records/watch.js';
import { FILE_SIZE_HEADER } from '../reports/routes.js';
import {
  checkImport, createImport, discardImport, type ImportDeps, importKind, mayImport, problemFile, ReadSlots, readImport, runImport, setSource,
} from './service.js';

/** An import's file: a CSV file or a workbook up to the import's own limit, answered in the import's own words, with no thumbnail. */
const IMPORT_FILE: ReceiveOptions = {
  maxBytes: IMPORT_LIMITS.maxFileBytes,
  words: { noFile: IMPORT_MESSAGES.noFile, empty: IMPORT_MESSAGES.empty, tooLarge: IMPORT_MESSAGES.tooLarge, notText: IMPORT_MESSAGES.kind },
  kindOf: importKind,
  thumb: false,
};

export function registerImportRoutes(app: FastifyInstance, deps: { pool: Pool; files: FileStore; receiver: UploadReceiver; outbox: WriteWatcher; reads: ReadGate }): void {
  const { pool, files, receiver } = deps;
  const log: FilesLog = app.log;
  const service: ImportDeps = { pool, files, store: new RecordStore(pool, authorize, { log, watch: deps.outbox, reads: deps.reads }), log, reads: new ReadSlots() };

  /** Asks who may import here, then reads the file in and keeps it as an import; a file that cannot be kept is removed. */
  async function upload(req: FastifyRequest, reply: FastifyReply, place: { tableId: string } | { appId: string }) {
    const at = await mayImport(service, req.me, place);
    const release = receiver.takeSlot(at.ctx.userId);
    try {
      const file = await receiver.receive(req, at.ctx.accountId, IMPORT_FILE);
      try {
        return reply.status(201).send(await createImport(service, req.me, at, file));
      } catch (err) {
        await receiver.abandon(at.ctx.accountId, file.id, err);
        throw err;
      }
    } finally {
      release();
    }
  }

  receiver.register(app, IMPORT_FILE.maxBytes, (scope) => {
    scope.post<{ Params: { tableId: string } }>('/api/tables/:tableId/imports', { preHandler: scope.requireUser },
      (req, reply) => upload(req, reply, { tableId: req.params.tableId }));
    scope.post<{ Params: { appId: string } }>('/api/apps/:appId/imports', { preHandler: scope.requireUser },
      (req, reply) => upload(req, reply, { appId: req.params.appId }));
  });

  app.get<{ Params: { importId: string } }>('/api/imports/:importId', { preHandler: app.requireUser },
    (req) => readImport(service, req.me, req.params.importId));
  app.put<{ Params: { importId: string } }>('/api/imports/:importId/source', { preHandler: app.requireUser },
    (req) => setSource(service, req.me, req.params.importId, req.body));
  app.post<{ Params: { importId: string } }>('/api/imports/:importId/check', { preHandler: app.requireUser },
    (req) => checkImport(service, req.me, req.params.importId, req.body));
  app.post<{ Params: { importId: string } }>('/api/imports/:importId/run', { preHandler: app.requireUser },
    (req) => runImport(service, req.me, req.params.importId, req.body));
  app.get<{ Params: { importId: string } }>('/api/imports/:importId/problems', { preHandler: app.requireUser }, async (req, reply) => {
    const { read, name } = await problemFile(service, req.me, req.params.importId);
    const size = String(read.size);
    // A read that fails part way ends the answer short of its size, which the page tells as a file that did not arrive whole.
    return reply.headers({
      'content-type': fileKind('csv').contentType,
      'content-length': size,
      [FILE_SIZE_HEADER]: size,
      'content-disposition': contentDisposition(null, name),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    }).send(read.stream);
  });
  app.delete<{ Params: { importId: string } }>('/api/imports/:importId', { preHandler: app.requireUser }, async (req, reply) => {
    await discardImport(service, req.me, req.params.importId);
    return reply.status(204).send();
  });
}
